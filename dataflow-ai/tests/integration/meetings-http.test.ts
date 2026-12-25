import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readdirSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../../apps/api/src/app';
import { prisma } from '../../apps/api/src/lib/core';
import { config } from '../../apps/api/src/config';
import { stopAllLiveSessions } from '../../apps/api/src/lib/meetings/liveMeetingEngine';
import { meetingText, parseSubtitles, SubtitleError, transcriptSrt, transcriptText } from '../../apps/api/src/lib/meetings/meetingText';

/**
 * Meetings (ported from VideoLab) through the HTTP API: company isolation, module permissions, folders, meetings,
 * transcripts, line edits, TXT/SRT downloads, and a whole live session driven through a stand-in speech worker
 * (tests/fixtures/fake_meeting_worker.py speaks the same protocol as scripts/meeting/live_meeting.py, without models).
 */
const app = createApp();
const stamp = Date.now();

const csrfFrom = (headers: Record<string, unknown>) => {
  const rc = headers['set-cookie'];
  const cs = Array.isArray(rc) ? rc.map((c: string) => c.split(';')[0]).join('; ') : String(rc ?? '');
  return (headers['x-csrf-token'] as string) ?? cs.match(/df_csrf=([^;]+)/)?.[1] ?? '';
};
type Agent = ReturnType<typeof request.agent>;
interface User {
  agent: Agent;
  csrf: string;
  id: string;
}
async function register(label: string): Promise<User> {
  const agent = request.agent(app);
  const reg = await agent.post('/api/v1/auth/register').send({ email: `meet-${label.toLowerCase()}-${stamp}@nexora.test`, password: 'Password123!', name: `Meet ${label}` });
  expect(reg.status).toBe(201);
  return { agent, csrf: csrfFrom(reg.headers), id: reg.body.user.id };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 8000) {
  const end = Date.now() + ms;
  let v = await fn();
  while (!ok(v) && Date.now() < end) {
    await wait(100);
    v = await fn();
  }
  return v;
}
/** 16 kHz mono int16 PCM: a loud tone (speech) then silence (the pause that ends a sentence). */
function pcm(toneSeconds: number, silenceSeconds: number) {
  const n = Math.round(16000 * (toneSeconds + silenceSeconds));
  const buf = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const v = i < 16000 * toneSeconds ? Math.round(Math.sin((2 * Math.PI * 220 * i) / 16000) * 0.3 * 32767) : 0;
    buf.writeInt16LE(v, i * 2);
  }
  return buf;
}

/** A WAV file holding the given PCM, as a phone or recorder would save it. */
function wav(data: Buffer) {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); // PCM
  head.writeUInt16LE(1, 22); // mono
  head.writeUInt32LE(16000, 24);
  head.writeUInt32LE(32000, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}
const hasFfmpeg = spawnSync(process.env.MEETING_FFMPEG ?? 'ffmpeg', ['-version']).status === 0;

describe('Meetings & live transcripts (HTTP)', () => {
  let owner: User;
  let writer: User;
  let reader: User;
  let outsider: User;
  let companyId = '';
  let otherCompanyId = '';
  let folderId = '';
  let meetingId = '';
  let transcriptId = '';
  const saved = { ...config.meetings };
  let fakeModels = '';

  const call = (u: User, method: 'get' | 'post' | 'patch' | 'delete', path: string, body?: object, cid = companyId) => {
    const r = u.agent[method](`/api/v1${path}`).set('X-Company-Id', cid);
    return method === 'get' ? r : r.set('X-CSRF-Token', u.csrf).send(body ?? {});
  };

  beforeAll(async () => {
    owner = await register('Owner');
    writer = await register('Writer');
    reader = await register('Reader');
    outsider = await register('Outsider');
    const c = await owner.agent.post('/api/v1/companies').set('X-CSRF-Token', owner.csrf).send({ name: `Meeting Co ${stamp}`, baseCurrency: 'USD' });
    expect(c.status).toBe(201);
    companyId = c.body.company.id;
    await prisma.companyMember.createMany({
      data: [
        { companyId, userId: writer.id, role: 'MEMBER', modulePermissions: { modules: { meetings: 'WRITE' } } },
        { companyId, userId: reader.id, role: 'MEMBER', modulePermissions: { modules: { meetings: 'READ' } } },
      ],
    });
    const other = await outsider.agent.post('/api/v1/companies').set('X-CSRF-Token', outsider.csrf).send({ name: `Other Meeting Co ${stamp}`, baseCurrency: 'USD' });
    otherCompanyId = other.body.company.id;

    // Stand-in models and worker: the files the readiness check looks for, and a worker without models.
    fakeModels = mkdtempSync(join(tmpdir(), 'nexora-meeting-models-'));
    for (const dir of ['Whisper-large-v3-turbo', 'Khmer_Whisper_Final', 'NLLB-200-distilled-600M']) {
      mkdirSync(join(fakeModels, dir));
      writeFileSync(join(fakeModels, dir, 'config.json'), '{}');
      writeFileSync(join(fakeModels, dir, 'model.safetensors'), '');
    }
    Object.assign(config.meetings, { modelsDir: fakeModels, python: 'python3', script: fileURLToPath(new URL('../fixtures/fake_meeting_worker.py', import.meta.url)), maxLiveSessions: 1 });
  });

  afterAll(async () => {
    await stopAllLiveSessions('test finished');
    Object.assign(config.meetings, saved);
    if (fakeModels) rmSync(fakeModels, { recursive: true, force: true });
  });

  it('organises meetings in nested folders with unique names and no cycles', async () => {
    const f = await call(writer, 'post', '/meetings/folders', { name: 'Ministry of Commerce' });
    expect(f.status).toBe(201);
    folderId = f.body.id;
    const sub = await call(writer, 'post', '/meetings/folders', { name: 'Trade policy 2026', parentId: folderId });
    expect(sub.status).toBe(201);
    // Same name in the same place (case-insensitive) is refused; elsewhere it is fine.
    expect((await call(writer, 'post', '/meetings/folders', { name: 'ministry of commerce' })).status).toBe(409);
    expect((await call(writer, 'post', '/meetings/folders', { name: 'Ministry of Commerce', parentId: sub.body.id })).status).toBe(201);
    // A folder cannot go inside its own sub-folder.
    expect((await call(writer, 'patch', `/meetings/folders/${folderId}`, { parentId: sub.body.id })).status).toBe(400);
    // Readers cannot create; other companies cannot see or use the folder.
    expect((await call(reader, 'post', '/meetings/folders', { name: 'Nope' })).status).toBe(403);
    expect((await call(outsider, 'post', '/meetings/folders', { name: 'X', parentId: folderId }, otherCompanyId)).status).toBe(404);
    // Only empty folders are deleted, and only by their creator or an approver.
    expect((await call(owner, 'delete', `/meetings/folders/${folderId}`)).status).toBe(409);
    const ownersFolder = await call(owner, 'post', '/meetings/folders', { name: `Owner only ${stamp}` });
    expect((await call(writer, 'delete', `/meetings/folders/${ownersFolder.body.id}`)).status).toBe(403);
    expect((await call(owner, 'delete', `/meetings/folders/${ownersFolder.body.id}`)).status).toBe(200);
  });

  it('creates meetings, keeps them per company, and enforces module permissions', async () => {
    const m = await call(writer, 'post', '/meetings', {
      title: 'Weekly sales\u0007 meeting',
      startedAt: '2026-12-03T09:30',
      location: 'Phnom Penh office',
      participants: ['Dara', 'Sokha', 'dara'],
      folderId,
    });
    expect(m.status).toBe(201);
    meetingId = m.body.id;
    expect(m.body.title).toBe('Weekly sales meeting'); // control characters removed
    expect(m.body.participants).toEqual(['Dara', 'Sokha']); // duplicates removed, case-insensitively
    expect((await call(reader, 'post', '/meetings', { title: 'R', startedAt: '2026-12-03T10:00' })).status).toBe(403);
    expect((await call(writer, 'post', '/meetings', { title: 'Bad date', startedAt: 'tomorrow' })).status).toBe(400);

    const tree = await call(reader, 'get', '/meetings/tree');
    expect(tree.status).toBe(200);
    expect(tree.body.meetings.map((x: { id: string }) => x.id)).toContain(meetingId);
    const otherTree = await call(outsider, 'get', '/meetings/tree', undefined, otherCompanyId);
    expect(otherTree.body.meetings).toEqual([]);
    expect((await call(outsider, 'get', `/meetings/${meetingId}`, undefined, otherCompanyId)).status).toBe(404);
    expect([403, 404]).toContain((await call(outsider, 'get', `/meetings/${meetingId}`)).status);

    const sug = await call(writer, 'get', '/meetings/suggestions');
    expect(sug.body.speakers).toEqual(expect.arrayContaining(['Dara', 'Sokha']));
    expect(sug.body.locations).toContain('Phnom Penh office');

    // Move out of the folder, then back.
    expect((await call(writer, 'patch', `/meetings/${meetingId}`, { folderId: null })).body.folderId).toBeNull();
    expect((await call(writer, 'patch', `/meetings/${meetingId}`, { folderId })).body.folderId).toBe(folderId);
    expect((await call(writer, 'patch', `/meetings/${meetingId}`, { folderId: '00000000-0000-4000-8000-000000000000' })).status).toBe(404);
  });

  it('records a live transcript: audio → sentence → translation → speaker → stop, with one session at a time', async () => {
    const status = await call(writer, 'get', '/meetings/status');
    expect(status.body).toMatchObject({ whisperReady: true, khmerWhisperReady: true, translationReady: true, activeSessionId: null });
    expect((await call(reader, 'post', '/meetings/live-sessions', { meetingId, transcript: { startedAt: '2026-12-03T09:31' } })).status).toBe(403);

    const start = await call(writer, 'post', '/meetings/live-sessions', { meetingId, language: 'en', translate: true, transcript: { startedAt: '2026-12-03T09:31' } });
    expect(start.status).toBe(201);
    const sessionId = start.body.id;
    transcriptId = start.body.transcriptId;
    expect(start.body.meetingId).toBe(meetingId);

    // The models (here: the stand-in) are busy for everyone else; the same person cannot start twice.
    expect((await call(writer, 'post', '/meetings/live-sessions', { meetingId, transcript: { startedAt: '2026-12-03T09:32' } })).status).toBe(409);
    expect((await call(owner, 'post', '/meetings/live-sessions', { meetingId, transcript: { startedAt: '2026-12-03T09:32' } })).status).toBe(409);
    // Only the person recording can send audio to the session.
    const foreign = await owner.agent.post(`/api/v1/meetings/live-sessions/${sessionId}/audio`).set('X-Company-Id', companyId).set('X-CSRF-Token', owner.csrf).set('Content-Type', 'application/octet-stream').send(pcm(0.1, 0));
    expect(foreign.status).toBe(404);

    const listening = await until(() => call(writer, 'get', `/meetings/live-sessions/${sessionId}`), (r) => r.body.status === 'listening');
    expect(listening.body.status).toBe('listening');
    expect((await call(writer, 'post', `/meetings/live-sessions/${sessionId}/speaker`, { name: 'Dara' })).status).toBe(200);
    const audio = await writer.agent
      .post(`/api/v1/meetings/live-sessions/${sessionId}/audio`)
      .set('X-Company-Id', companyId)
      .set('X-CSRF-Token', writer.csrf)
      .set('Content-Type', 'application/octet-stream')
      .send(pcm(1.2, 1));
    expect(audio.status).toBe(204);

    const withLine = await until(
      () => call(writer, 'get', `/meetings/live-sessions/${sessionId}`),
      (r) => r.body.lines?.[0]?.translationStatus === 'done',
    );
    expect(withLine.body.lines[0]).toMatchObject({ index: 1, text: 'Good morning everyone', language: 'en', speaker: 'Dara', translationStatus: 'done' });
    expect(withLine.body.lines[0].translation).toMatch(/[ក-៿]/);

    // Others in the company see the transcript as live while it is recorded.
    const liveView = await call(reader, 'get', `/meetings/${meetingId}/transcripts/${transcriptId}`);
    expect(liveView.body.status).toBe('LIVE');
    // A correction during the meeting goes through the session and is translated again.
    const edit = await call(writer, 'patch', `/meetings/${meetingId}/transcripts/${transcriptId}/lines/1`, { text: 'Good morning, everyone!' });
    expect(edit.status).toBe(200);
    expect(edit.body.edited).toBe(true);
    // A transcript being recorded cannot be deleted.
    expect((await call(owner, 'delete', `/meetings/${meetingId}/transcripts/${transcriptId}`)).status).toBe(409);

    const stopped = await call(writer, 'post', `/meetings/live-sessions/${sessionId}/stop`);
    expect(stopped.status).toBe(200);
    expect(stopped.body.status).toBe('stopped');

    const saved = await prisma.meetingTranscript.findUniqueOrThrow({ where: { id: transcriptId } });
    expect(saved.status).toBe('ENDED');
    expect(saved.lineCount).toBe(1);
    expect(saved.liveSessionId).toBeNull();
    const lines = saved.lines as { text: string; translationStatus: string; speaker: string }[];
    expect(lines[0]).toMatchObject({ text: 'Good morning, everyone!', speaker: 'Dara', translationStatus: 'done' });
    // The slot is free again.
    expect((await call(owner, 'get', '/meetings/status')).body.serverBusy).toBe(false);
    const audit = await prisma.auditLog.findMany({ where: { companyId, action: { in: ['meeting.live.start', 'meeting.live.stop'] } } });
    expect(audit.map((a) => a.action).sort()).toEqual(['meeting.live.start', 'meeting.live.stop']);
  });

  it('corrects saved lines, names new speakers, and downloads TXT / bilingual SRT', async () => {
    const reading = await call(reader, 'patch', `/meetings/${meetingId}/transcripts/${transcriptId}/lines/1`, { speaker: 'Sokha' });
    expect(reading.status).toBe(403);
    const sp = await call(writer, 'patch', `/meetings/${meetingId}/transcripts/${transcriptId}/lines/1`, { speaker: 'Visal', translation: 'អរុណ សួស្តី' });
    expect(sp.status).toBe(200);
    expect(sp.body).toMatchObject({ speaker: 'Visal', translation: 'អរុណ សួស្តី', translationStatus: 'done', edited: true });
    expect((await call(writer, 'patch', `/meetings/${meetingId}/transcripts/${transcriptId}/lines/99`, { speaker: 'X' })).status).toBe(404);
    // A speaker named on a line joins the meeting's participants (and the speaker keys).
    expect((await call(reader, 'get', `/meetings/${meetingId}`)).body.participants).toEqual(['Dara', 'Sokha', 'Visal']);

    const txt = await call(reader, 'get', `/meetings/${meetingId}/transcripts/${transcriptId}/download?format=txt`);
    expect(txt.status).toBe(200);
    expect(txt.headers['content-disposition']).toContain('2026-12-03%20Weekly%20sales%20meeting');
    expect(txt.text).toContain('Meeting: Weekly sales meeting');
    expect(txt.text).toContain('Visal: Good morning, everyone!');
    expect(txt.text).toContain('អរុណសួស្តី'); // NLLB's word spaces removed for reading
    const srt = await call(reader, 'get', `/meetings/${meetingId}/transcripts/${transcriptId}/download?format=srt`);
    expect(srt.headers['content-type']).toContain('application/x-subrip');
    expect(srt.text).toMatch(/^1\n00:00:00,\d{3} --> 00:00:0\d,\d{3}\nVisal: Good morning, everyone!\nអរុណ សួស្តី\n/);
    const all = await call(reader, 'get', `/meetings/${meetingId}/download`);
    expect(all.text).toContain('== Part 1 ·');
    expect((await call(outsider, 'get', `/meetings/${meetingId}/download`, undefined, otherCompanyId)).status).toBe(404);
  });

  it('imports an SRT / VTT file as a transcript, keeping speakers and translations', async () => {
    const upload = (u: User, name: string, body: string, meta: object, cid = companyId) =>
      u.agent.post('/api/v1/meetings/import/subtitles').set('X-Company-Id', cid).set('X-CSRF-Token', u.csrf).field('meta', JSON.stringify(meta)).attach('file', Buffer.from(body, 'utf8'), name);
    const srt = '\uFEFF1\r\n00:00:01,000 --> 00:00:03,500\r\nDara: Good morning everyone\r\nអរុណសួស្តី អ្នកទាំងអស់គ្នា\r\n\r\n2\r\n00:00:04,000 --> 00:00:06,250\r\n<i>Let us start.</i>\r\n';
    const r = await upload(writer, 'Board sync.srt', srt, { meetingId });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ meetingId, lines: 2 });
    const tr = await call(reader, 'get', `/meetings/${meetingId}/transcripts/${r.body.transcriptId}`);
    expect(tr.body).toMatchObject({ title: 'Board sync', status: 'ENDED', source: 'SUBTITLE_IMPORT', sourceFileName: 'Board sync.srt', language: 'en', translate: true, durationSeconds: 6 });
    expect(tr.body.lines[0]).toMatchObject({ index: 1, start: 1, end: 3.5, speaker: 'Dara', text: 'Good morning everyone', translation: 'អរុណសួស្តី អ្នកទាំងអស់គ្នា', translationStatus: 'done' });
    expect(tr.body.lines[1]).toMatchObject({ index: 2, text: 'Let us start.', translation: '', translationStatus: 'off', speaker: '' });

    // A new meeting from a WebVTT file; Khmer speech.
    const vtt = 'WEBVTT\n\n00:00.500 --> 00:02.000\n<v Sokha>សួស្តី\n';
    const nm = await upload(writer, 'call.vtt', vtt, { meeting: { title: 'Phone call', startedAt: '2026-12-04T08:00' }, folderId, title: 'Recorded call' });
    expect(nm.status).toBe(201);
    const created = await call(reader, 'get', `/meetings/${nm.body.meetingId}`);
    expect(created.body).toMatchObject({ title: 'Phone call', folderId, participants: ['Sokha'] });
    expect(created.body.transcripts[0]).toMatchObject({ title: 'Recorded call', language: 'km', translate: false, source: 'SUBTITLE_IMPORT' });

    expect((await upload(writer, 'notes.txt', srt, { meetingId })).status).toBe(400);
    expect((await upload(writer, 'empty.srt', 'just some words', { meetingId })).status).toBe(422);
    expect((await upload(writer, 'both.srt', srt, { meetingId, meeting: { title: 'X', startedAt: '2026-12-04T08:00' } })).status).toBe(400);
    expect((await upload(reader, 'r.srt', srt, { meetingId })).status).toBe(403);
    expect((await upload(outsider, 'o.srt', srt, { meetingId }, otherCompanyId)).status).toBe(404);
    expect(await prisma.auditLog.count({ where: { companyId, action: 'meeting.import.subtitles' } })).toBe(2);
  });

  it.skipIf(!hasFfmpeg)('transcribes an uploaded recording through the speech models, then deletes the file', async () => {
    const upload = (u: User, name: string, data: Buffer, meta: object) =>
      u.agent.post('/api/v1/meetings/import/audio').set('X-Company-Id', companyId).set('X-CSRF-Token', u.csrf).field('meta', JSON.stringify(meta)).attach('file', data, name);
    const recording = wav(Buffer.concat([pcm(1.2, 1), pcm(1.2, 1)]));
    expect((await upload(reader, 'a.wav', recording, { meetingId })).status).toBe(403);
    expect((await upload(writer, 'a.pdf', Buffer.from('%PDF'), { meetingId })).status).toBe(400);

    const r = await upload(writer, 'Site visit.wav', recording, { meetingId, language: 'en', translate: true });
    expect(r.status).toBe(201);
    const url = `/meetings/${meetingId}/transcripts/${r.body.transcriptId}`;
    // One engine slot: a live meeting cannot start while the upload is transcribed.
    const during = await call(owner, 'get', '/meetings/status');
    if (during.body.activeSessionId) expect((await call(owner, 'post', '/meetings/live-sessions', { meetingId, transcript: { startedAt: '2026-12-04T09:00' } })).status).toBe(409);

    const done = await until(() => call(reader, 'get', url), (x) => x.body.status === 'ENDED', 20000);
    expect(done.body).toMatchObject({ status: 'ENDED', source: 'AUDIO_UPLOAD', sourceFileName: 'Site visit.wav', title: 'Site visit', liveSessionId: null });
    expect(done.body.lines.length).toBe(2);
    expect(done.body.lines[0]).toMatchObject({ text: 'Good morning everyone', translationStatus: 'done' });
    expect(done.body.lines[1].start).toBeGreaterThan(done.body.lines[0].start);
    expect(done.body.durationSeconds).toBeGreaterThanOrEqual(4);
    expect((await call(owner, 'get', '/meetings/status')).body.serverBusy).toBe(false);
    // Audio is never kept.
    const tmp = config.meetings.uploadTmpDir;
    expect(existsSync(tmp) ? readdirSync(tmp) : []).toEqual([]);

    // A long recording can be stopped; the lines so far are kept and the slot frees.
    const long = await upload(writer, 'Long.wav', wav(Buffer.concat(Array.from({ length: 40 }, () => pcm(1.2, 1)))), { meetingId, language: 'en', translate: false });
    expect(long.status).toBe(201);
    expect([200, 404]).toContain((await call(writer, 'post', `/meetings/live-sessions/${long.body.sessionId}/stop`)).status);
    const stopped = await until(() => call(reader, 'get', `/meetings/${meetingId}/transcripts/${long.body.transcriptId}`), (x) => x.body.status === 'ENDED', 20000);
    expect(stopped.body.status).toBe('ENDED');
    expect((await until(() => call(owner, 'get', '/meetings/status'), (x) => !x.body.serverBusy)).body.serverBusy).toBe(false);
  });

  it('lets only the creator or an approver delete', async () => {
    const own = await call(owner, 'post', '/meetings', { title: 'Board review', startedAt: '2026-12-04T14:00' });
    expect((await call(writer, 'delete', `/meetings/${own.body.id}`)).status).toBe(403);
    expect((await call(owner, 'delete', `/meetings/${own.body.id}`)).status).toBe(200);
    // The owner (APPROVE) may delete the writer's transcript; the writer may delete their own meeting.
    expect((await call(owner, 'delete', `/meetings/${meetingId}/transcripts/${transcriptId}`)).status).toBe(200);
    expect((await call(writer, 'delete', `/meetings/${meetingId}`)).status).toBe(200);
    expect(await prisma.meetingTranscript.count({ where: { meetingId } })).toBe(0);
  });

  it('an expired subscription keeps meetings readable but blocks recording', async () => {
    const m = await call(outsider, 'post', '/meetings', { title: 'Before expiry', startedAt: '2026-12-01T08:00' }, otherCompanyId);
    expect(m.status).toBe(201);
    await prisma.workspaceSubscription.update({ where: { companyId: otherCompanyId }, data: { status: 'EXPIRED', gracePeriodEndsAt: new Date(Date.now() + 10 * 86400_000) } });
    expect((await call(outsider, 'get', `/meetings/${m.body.id}`, undefined, otherCompanyId)).status).toBe(200);
    const rec = await call(outsider, 'post', '/meetings/live-sessions', { meetingId: m.body.id, transcript: { startedAt: '2026-12-01T08:01' } }, otherCompanyId);
    expect(rec.status).toBe(402);
  });
});

describe('Subtitle import parser', () => {
  it('reads SRT and VTT timing, speakers, formatting and bilingual cues', () => {
    const r = parseSubtitles('2\n00:00:05,000 --> 00:00:06,000\nSecond\n\n1\n00:00:01,200 --> 00:00:02,000\n{\\an8}<b>Speaker One</b>: First\nទីមួយ\n');
    expect(r.lines.map((l) => [l.index, l.start, l.text, l.speaker, l.translation])).toEqual([
      [1, 1.2, 'First', 'Speaker One', 'ទីមួយ'],
      [2, 5, 'Second', '', ''],
    ]);
    expect(r).toMatchObject({ language: 'en', translated: true });
    const v = parseSubtitles('WEBVTT\n\nNOTE hi\n\n01:02:03.500 --> 01:02:04.000\n<v.loud Dara>ជំរាបសួរ\nHello\n\n00:01.000 --> 00:02.000\nGood\n');
    expect(v.lines[1]).toMatchObject({ start: 3723.5, speaker: 'Dara', language: 'km', text: 'ជំរាបសួរ', translation: 'Hello' });
    expect(v.language).toBe('auto');
    // A URL scheme is not a speaker.
    expect(parseSubtitles('1\n00:00:01,000 --> 00:00:02,000\nhttps: example\n').lines[0].speaker).toBe('');
  });
  it('refuses files without timed cues or with too many', () => {
    expect(() => parseSubtitles('hello world')).toThrow(SubtitleError);
    expect(() => parseSubtitles('1\nabc --> def\nHi\n')).toThrow(SubtitleError);
    const many = Array.from({ length: 4 }, (_, i) => `${i + 1}\n00:00:0${i},000 --> 00:00:0${i},500\nx`).join('\n\n');
    expect(() => parseSubtitles(many, 3)).toThrow(/more than 3/);
  });
});

describe('Meeting transcript exports', () => {
  const details = { title: 'Sync', startedAt: '2026-12-03T09:30', location: '', participants: ['A'] };
  const lines = [{ start: 0, end: 2.5, text: 'Hello', translation: 'សួស្តី បង', speaker: 'A' }];
  it('writes TXT with readable Khmer and SRT with wrap-friendly Khmer', () => {
    expect(transcriptText(lines, details, { title: 'Part 1', startedAt: '2026-12-03T09:30' })).toContain('[00:00:00] A: Hello\n           សួស្តីបង');
    expect(transcriptSrt(lines)).toBe('1\n00:00:00,000 --> 00:00:02,500\nA: Hello\nសួស្តី បង\n');
    expect(meetingText(details, [{ title: 'Part 1', startedAt: '2026-12-03T09:30', lines: [] }])).toContain('(nothing was said)');
  });
});
