import express, { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import type { Prisma as P } from '@dataflow/database';
import { prisma, ah, parse, HttpError, audit, notFound, forbidden } from '../lib/core';
import { requireAuth } from '../middleware/auth';
import { resolveActiveCompany, type ActiveCompanyContext } from '../middleware/company';
import { assertUserModuleAccess } from '../lib/entitlements';
import {
  applyLineEdit,
  asLines,
  asNames,
  folderCreateSchema,
  folderUpdateSchema,
  lineEditSchema,
  meetingDetailsSchema,
  meetingText,
  meetingUpdateSchema,
  nextPartTitle,
  parseSubtitles,
  SubtitleError,
  localTime,
  transcriptTitle,
  speakerName,
  transcriptFileName,
  transcriptSrt,
  transcriptStartSchema,
  transcriptText,
  transcriptUpdateSchema,
  type MeetingLine,
} from '../lib/meetings/meetingText';
import {
  activeLiveSession,
  LiveBusyError,
  liveSession,
  LiveSession,
  liveSessionsRunning,
  meetingModelsStatus,
  sessionForTranscript,
} from '../lib/meetings/liveMeetingEngine';
import { config } from '../config';

/**
 * Meetings & live transcripts (ported from VideoLab). Folders (which nest) hold meetings (name, date and time,
 * location, participants); a meeting holds any number of transcripts, one per recording. Live speech-to-text runs on
 * this server with local models; the browser streams 16 kHz mono PCM and audio is never stored.
 *
 * Mounted behind requireModuleGuard('meetings'): subscription + member permission (READ on GET, WRITE otherwise).
 * Everything is scoped to the active company. Deleting needs the creator or module APPROVE.
 */
export const meetingsRouter = Router();
meetingsRouter.use(requireAuth);

const uuid = z.string().uuid();
const MAX_FOLDER_DEPTH = 8;
const json = (v: unknown) => v as P.InputJsonValue;

async function ctx(req: Request) {
  const company = (await resolveActiveCompany(req, { required: true }))!;
  return { company, user: { id: req.user!.id, name: req.user!.name } };
}

async function hasApprove(req: Request, company: ActiveCompanyContext) {
  try {
    await assertUserModuleAccess(req, company, 'meetings', 'APPROVE');
    return true;
  } catch {
    return false;
  }
}
async function assertCanDelete(req: Request, company: ActiveCompanyContext, createdById: string | null) {
  if (createdById === req.user!.id || (await hasApprove(req, company))) return;
  throw forbidden('Only the person who created it, or someone with Meetings approve permission, can delete it.');
}

const startLimit = rateLimit({
  windowMs: 15 * 60_000,
  limit: 20,
  keyGenerator: (req) => req.user?.id ?? req.ip ?? 'anon',
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many live sessions started. Try again later.' },
});

// ───────── Loading & views ─────────

const transcriptSummarySelect = {
  id: true,
  meetingId: true,
  title: true,
  startedAt: true,
  status: true,
  language: true,
  translate: true,
  durationSeconds: true,
  lineCount: true,
  source: true,
  sourceFileName: true,
  createdById: true,
  createdByName: true,
  createdAt: true,
  updatedAt: true,
} satisfies P.MeetingTranscriptSelect;
type TranscriptSummaryRow = P.MeetingTranscriptGetPayload<{ select: typeof transcriptSummarySelect }>;
type TranscriptRow = P.MeetingTranscriptGetPayload<object>;
type MeetingRow = P.MeetingGetPayload<object>;

/** A transcript left LIVE by a server restart is shown as ended; a live one shows its newest lines. */
function liveAware<T extends { id: string; status: string }>(t: T) {
  const session = sessionForTranscript(t.id);
  const status = session ? 'LIVE' : 'ENDED';
  return { ...t, status, live: session };
}

function transcriptSummary(t: TranscriptSummaryRow) {
  const { live, ...rest } = liveAware(t);
  return live ? { ...rest, lineCount: live.lines.length, durationSeconds: live.seconds } : rest;
}

function transcriptView(t: TranscriptRow) {
  const { live, lines, ...rest } = liveAware(t);
  return live
    ? { ...rest, lines: live.lines, lineCount: live.lines.length, durationSeconds: live.seconds, liveSessionId: live.id, progress: live.progress() }
    : { ...rest, lines: asLines(lines), liveSessionId: null };
}

function meetingView(m: MeetingRow & { transcripts: TranscriptSummaryRow[] }) {
  const transcripts = m.transcripts.map(transcriptSummary);
  return {
    id: m.id,
    folderId: m.folderId,
    title: m.title,
    startedAt: m.startedAt,
    location: m.location,
    participants: asNames(m.participants),
    createdById: m.createdById,
    createdByName: m.createdByName,
    createdAt: m.createdAt,
    updatedAt: m.updatedAt,
    status: transcripts.some((t) => t.status === 'LIVE') ? 'LIVE' : 'ENDED',
    durationSeconds: transcripts.reduce((n, t) => n + t.durationSeconds, 0),
    transcripts,
  };
}

async function loadMeeting(companyId: string, id: string) {
  const m = await prisma.meeting.findFirst({
    where: { id: uuid.parse(id), companyId },
    include: { transcripts: { select: transcriptSummarySelect, orderBy: [{ startedAt: 'asc' }, { createdAt: 'asc' }] } },
  });
  if (!m) throw notFound('Meeting');
  return m;
}
async function loadTranscript(companyId: string, meetingId: string, id: string) {
  const t = await prisma.meetingTranscript.findFirst({ where: { id: uuid.parse(id), meetingId: uuid.parse(meetingId), companyId } });
  if (!t) throw notFound('Transcript');
  return t;
}

/** Adds names to the meeting's participants (people named live or on a line), keeping the order of the speaker keys. */
async function addParticipants(companyId: string, meetingId: string, names: string[]) {
  const wanted = names.map((n) => n.trim()).filter(Boolean);
  if (!wanted.length) return;
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM app.meetings WHERE id = ${meetingId}::uuid AND company_id = ${companyId}::uuid FOR UPDATE`;
    const m = await tx.meeting.findFirst({ where: { id: meetingId, companyId }, select: { participants: true } });
    if (!m) return;
    const list = asNames(m.participants);
    let changed = false;
    for (const n of wanted)
      if (list.length < 40 && !list.some((x) => x.toLowerCase() === n.toLowerCase())) {
        list.push(n);
        changed = true;
      }
    if (changed) await tx.meeting.update({ where: { id: meetingId }, data: { participants: json(list) } });
  });
}

// ───────── Folder rules ─────────

type FolderLite = { id: string; parentId: string | null };
const folderDepth = (folders: FolderLite[], id: string) => {
  let n = 0;
  for (let at: string | null = id; at && n <= MAX_FOLDER_DEPTH + 1; at = folders.find((f) => f.id === at)?.parentId ?? null) n++;
  return n;
};
const folderHeight = (folders: FolderLite[], id: string): number => 1 + Math.max(0, ...folders.filter((f) => f.parentId === id).map((f) => folderHeight(folders, f.id)));
const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === 'P2002' || /meeting_folders_unique_name|23505/.test(String((e as Error)?.message));

async function assertFolder(companyId: string, folderId: string | null) {
  if (!folderId) return;
  const f = await prisma.meetingFolder.findFirst({ where: { id: folderId, companyId }, select: { id: true } });
  if (!f) throw notFound('Folder');
}

// ───────── Status ─────────

let ffmpegChecked: boolean | null = null;
/** Whether the server can decode uploaded recordings (checked once). */
function ffmpegReady() {
  if (ffmpegChecked === null) {
    const r = spawnSync(config.meetings.ffmpeg, ['-version'], { stdio: 'ignore', timeout: 5000 });
    ffmpegChecked = r.status === 0;
  }
  return ffmpegChecked;
}

meetingsRouter.get(
  '/status',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    const models = meetingModelsStatus();
    const active = activeLiveSession(company.id, req.user!.id);
    res.json({
      whisperReady: models.whisperReady,
      khmerWhisperReady: models.khmerWhisperReady,
      translationReady: models.translationReady,
      pythonReady: models.pythonReady,
      ffmpegReady: ffmpegReady(),
      maxUploadMb: config.meetings.maxUploadMb,
      serverBusy: !active && liveSessionsRunning() >= config.meetings.maxLiveSessions,
      activeSessionId: active?.id ?? null,
      activeSource: active?.source ?? null,
      activeMeetingId: active?.meetingId ?? null,
      activeTranscriptId: active?.transcriptId ?? null,
      activeProgress: active?.progress() ?? null,
      canApprove: await hasApprove(req, company),
    });
  }),
);

// ───────── Shared: where a new transcript goes, and the speech engine ─────────

const targetSchema = {
  /** Add the transcript to this meeting… */
  meetingId: uuid.optional(),
  /** …or create a new meeting with these details, in this folder. */
  meeting: meetingDetailsSchema.optional(),
  folderId: uuid.nullable().default(null),
};
const exactlyOneTarget = (v: { meetingId?: string; meeting?: unknown }) => !!v.meetingId !== !!v.meeting;
const TARGET_MESSAGE = 'Choose a meeting, or give the details of a new one';
type Target = { meetingId?: string; meeting?: z.infer<typeof meetingDetailsSchema>; folderId: string | null };

/** Checks the target before any work starts (an unknown meeting or folder is a 404). */
async function resolveTarget(companyId: string, target: Target) {
  const existing = target.meetingId ? await loadMeeting(companyId, target.meetingId) : null;
  if (!existing) await assertFolder(companyId, target.folderId);
  return existing;
}

/** Creates the meeting (when new) and its transcript in one transaction. */
async function createTranscript(
  company: ActiveCompanyContext,
  user: { id: string; name: string },
  target: Target,
  existing: Awaited<ReturnType<typeof resolveTarget>>,
  data: { title?: string; startedAt: string; status: 'LIVE' | 'ENDED'; language: string; translate: boolean; source: string; sourceFileName?: string; lines?: MeetingLine[]; durationSeconds?: number },
) {
  return prisma.$transaction(async (tx) => {
    const meeting =
      existing ??
      (await tx.meeting.create({
        data: {
          companyId: company.id,
          folderId: target.folderId,
          title: target.meeting!.title,
          startedAt: target.meeting!.startedAt,
          location: target.meeting!.location,
          participants: json(target.meeting!.participants),
          createdById: user.id,
          createdByName: user.name,
        },
      }));
    const transcript = await tx.meetingTranscript.create({
      data: {
        companyId: company.id,
        meetingId: meeting.id,
        title: data.title ?? nextPartTitle(existing ? existing.transcripts : []),
        startedAt: data.startedAt,
        status: data.status,
        language: data.language,
        translate: data.translate,
        source: data.source,
        sourceFileName: data.sourceFileName ?? null,
        lines: json(data.lines ?? []),
        lineCount: data.lines?.length ?? 0,
        durationSeconds: data.durationSeconds ?? 0,
        createdById: user.id,
        createdByName: user.name,
      },
    });
    return { meeting, transcript };
  });
}

/** Refuses (409) when the speech engine cannot take this job now. */
function assertEngineAvailable(companyId: string, userId: string, language: string, translate: boolean) {
  if (activeLiveSession(companyId, userId)) throw new HttpError(409, 'You already have a live session or file transcription running. Stop it first.');
  const models = meetingModelsStatus();
  if (!models.pythonReady) throw new HttpError(409, 'The speech engine (Python environment for meetings) is not installed on this server.');
  // English speech (and telling English from Khmer) needs the multilingual model; Khmer speech the Khmer one.
  if (!models.whisperReady) throw new HttpError(409, `The Whisper model (model_AI/Whisper-large-v3-turbo) is not installed on this server.`);
  if (language !== 'en' && !models.khmerWhisperReady)
    throw new HttpError(409, 'The Khmer Whisper model (model_AI/Khmer_Whisper_Final) is not installed on this server.');
  if (translate && !models.translationReady) throw new HttpError(409, 'The NLLB translation model is not installed on this server. Start without translation.');
  if (liveSessionsRunning() >= config.meetings.maxLiveSessions)
    throw new HttpError(409, 'The speech models are busy with another meeting on this server. Try again when it ends.');
}

/** Starts a session writing into a new transcript; removes the transcript (and new meeting) if the engine is taken meanwhile. */
async function startSession(opts: {
  company: ActiveCompanyContext;
  user: { id: string };
  created: { meeting: { id: string }; transcript: { id: string } };
  newMeeting: boolean;
  language: 'en' | 'km' | 'auto';
  translate: boolean;
  source: 'live' | 'file';
  onEnded?: () => void;
}) {
  const session = new LiveSession({
    companyId: opts.company.id,
    userId: opts.user.id,
    translate: opts.translate,
    language: opts.language,
    meetingId: opts.created.meeting.id,
    transcriptId: opts.created.transcript.id,
    source: opts.source,
    onChanged: async (s) => {
      await prisma.meetingTranscript.update({
        where: { id: s.transcriptId },
        data: { lines: json(s.lines), lineCount: s.lines.length, durationSeconds: s.seconds },
      });
      await addParticipants(s.companyId, s.meetingId, s.lines.map((l) => l.speaker));
    },
    onStopped: async (s) => {
      opts.onEnded?.();
      await prisma.meetingTranscript.update({
        where: { id: s.transcriptId },
        data: { status: 'ENDED', lines: json(s.lines), lineCount: s.lines.length, durationSeconds: s.seconds, liveSessionId: null },
      });
    },
  });
  try {
    session.start();
  } catch (error) {
    // Lost the race for the worker slot: leave nothing behind.
    await prisma.meetingTranscript.delete({ where: { id: opts.created.transcript.id } }).catch(() => {});
    if (opts.newMeeting) await prisma.meeting.delete({ where: { id: opts.created.meeting.id } }).catch(() => {});
    if (error instanceof LiveBusyError) throw new HttpError(409, error.message);
    throw error;
  }
  await prisma.meetingTranscript.update({ where: { id: opts.created.transcript.id }, data: { liveSessionId: session.id } });
  return session;
}

// ───────── Live sessions ─────────

const startSchema = z
  .object({
    translate: z.boolean().default(true),
    /** en: English → Khmer, km: Khmer → English, auto: both, decided per sentence. */
    language: z.enum(['en', 'km', 'auto']).default('en'),
    ...targetSchema,
    transcript: transcriptStartSchema,
  })
  .refine(exactlyOneTarget, TARGET_MESSAGE);

meetingsRouter.post(
  '/live-sessions',
  startLimit,
  ah(async (req, res) => {
    const { company, user } = await ctx(req);
    const input = parse(startSchema, req.body ?? {});
    // Check where the transcript goes and what the server can do before loading any model.
    const existing = await resolveTarget(company.id, input);
    assertEngineAvailable(company.id, user.id, input.language, input.translate);
    const created = await createTranscript(company, user, input, existing, {
      title: input.transcript.title,
      startedAt: input.transcript.startedAt,
      status: 'LIVE',
      language: input.language,
      translate: input.translate,
      source: 'LIVE',
    });
    const session = await startSession({ company, user, created, newMeeting: !existing, language: input.language, translate: input.translate, source: 'live' });
    await audit(req, 'meeting.live.start', 'MeetingTranscript', created.transcript.id, {
      meetingId: created.meeting.id,
      language: input.language,
      translate: input.translate,
      newMeeting: !existing,
    });
    res.status(201).json(session.view());
  }),
);

// ───────── Uploads: subtitle files and recordings ─────────

/** Multipart uploads carry the options as one JSON field, "meta". */
function metaField<T extends z.ZodTypeAny>(req: Request, schema: T): z.infer<T> {
  let raw: unknown = {};
  try {
    raw = JSON.parse(typeof req.body?.meta === 'string' ? req.body.meta : '{}');
  } catch {
    throw new HttpError(400, 'The "meta" field must be JSON');
  }
  return parse(schema, raw);
}
function runUpload(req: Request, res: Response, handler: express.RequestHandler) {
  return new Promise<void>((resolve, reject) =>
    handler(req, res, (err: unknown) => {
      if (!err) return resolve();
      const e = err as { code?: string; message?: string };
      if (e.code === 'LIMIT_FILE_SIZE') return reject(new HttpError(413, 'The file is too large.'));
      reject(err instanceof HttpError ? err : new HttpError(400, e.message ?? 'Upload failed'));
    }),
  );
}
const uploadName = (name: string) => Buffer.from(name, 'latin1').toString('utf8').replace(/[\u0000-\u001f]/g, '').slice(0, 200);

const subtitleUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1, fields: 5 } }).single('file');
const subtitleMetaSchema = z.object({ ...targetSchema, title: transcriptTitle.optional(), startedAt: localTime.optional() }).refine(exactlyOneTarget, TARGET_MESSAGE);

/** Import an .srt / .vtt file as a transcript (bilingual cues keep their translation; "Name: …" keeps the speaker). */
meetingsRouter.post(
  '/import/subtitles',
  ah(async (req, res) => {
    const { company, user } = await ctx(req);
    await runUpload(req, res, subtitleUpload);
    if (!req.file) throw new HttpError(400, 'Choose an .srt or .vtt file (multipart field "file")');
    const fileName = uploadName(req.file.originalname);
    if (!/\.(srt|vtt)$/i.test(fileName)) throw new HttpError(400, 'Only .srt and .vtt subtitle files can be imported');
    const meta = metaField(req, subtitleMetaSchema);
    let parsed: ReturnType<typeof parseSubtitles>;
    try {
      parsed = parseSubtitles(req.file.buffer.toString('utf8'));
    } catch (e) {
      if (e instanceof SubtitleError) throw new HttpError(422, e.message);
      throw e;
    }
    const existing = await resolveTarget(company.id, meta);
    const created = await createTranscript(company, user, meta, existing, {
      title: meta.title ?? fileName.replace(/\.(srt|vtt)$/i, '').slice(0, 120),
      startedAt: meta.startedAt ?? existing?.startedAt ?? meta.meeting!.startedAt,
      status: 'ENDED',
      language: parsed.language,
      translate: parsed.translated,
      source: 'SUBTITLE_IMPORT',
      sourceFileName: fileName,
      lines: parsed.lines,
      durationSeconds: Math.round(parsed.lines.at(-1)?.end ?? 0),
    });
    await addParticipants(company.id, created.meeting.id, parsed.lines.map((l) => l.speaker));
    await audit(req, 'meeting.import.subtitles', 'MeetingTranscript', created.transcript.id, { meetingId: created.meeting.id, fileName, lines: parsed.lines.length });
    res.status(201).json({ meetingId: created.meeting.id, transcriptId: created.transcript.id, lines: parsed.lines.length });
  }),
);

const audioUpload = multer({
  storage: multer.diskStorage({
    destination: (_r, _f, cb) => {
      mkdirSync(config.meetings.uploadTmpDir, { recursive: true });
      cb(null, config.meetings.uploadTmpDir);
    },
    filename: (_r, _f, cb) => cb(null, `${randomUUID()}.upload`),
  }),
  limits: { fileSize: config.meetings.maxUploadMb * 1024 * 1024, files: 1, fields: 5 },
}).single('file');
const audioMetaSchema = z
  .object({
    ...targetSchema,
    title: transcriptTitle.optional(),
    startedAt: localTime.optional(),
    language: z.enum(['en', 'km', 'auto']).default('en'),
    translate: z.boolean().default(true),
  })
  .refine(exactlyOneTarget, TARGET_MESSAGE);
const AUDIO_EXT = /\.(mp3|m4a|aac|wav|ogg|oga|opus|flac|wma|amr|webm|mp4|m4v|mov|mkv|avi|3gp|mpeg|mpg)$/i;

/**
 * Transcribe an uploaded recording (audio or video). ffmpeg decodes it to 16 kHz PCM, which goes through the same
 * sentence splitter, Whisper and NLLB as a live meeting, as fast as the models keep up. Answers at once with the new
 * transcript; its lines and progress appear while it runs. The uploaded file is deleted when decoding ends.
 */
meetingsRouter.post(
  '/import/audio',
  startLimit,
  ah(async (req, res) => {
    const { company, user } = await ctx(req);
    await runUpload(req, res, audioUpload);
    const file = req.file;
    const removeFile = () => file && rm(file.path, { force: true }).catch(() => {});
    try {
      if (!file) throw new HttpError(400, 'Choose an audio or video file (multipart field "file")');
      const fileName = uploadName(file.originalname);
      if (!AUDIO_EXT.test(fileName) && !/^(audio|video)\//.test(file.mimetype)) throw new HttpError(400, 'Upload an audio or video recording (MP3, M4A, WAV, OGG, MP4, …)');
      const meta = metaField(req, audioMetaSchema);
      if (!ffmpegReady()) throw new HttpError(409, 'The server cannot decode recordings: ffmpeg is not installed.');
      const existing = await resolveTarget(company.id, meta);
      assertEngineAvailable(company.id, user.id, meta.language, meta.translate);
      const created = await createTranscript(company, user, meta, existing, {
        title: meta.title ?? fileName.replace(/\.[^.]+$/, '').slice(0, 120),
        startedAt: meta.startedAt ?? existing?.startedAt ?? meta.meeting!.startedAt,
        status: 'LIVE',
        language: meta.language,
        translate: meta.translate,
        source: 'AUDIO_UPLOAD',
        sourceFileName: fileName,
      });
      let decoder: ReturnType<typeof spawn> | undefined;
      const session = await startSession({
        company,
        user,
        created,
        newMeeting: !existing,
        language: meta.language,
        translate: meta.translate,
        source: 'file',
        onEnded: () => decoder?.exitCode === null && decoder.kill('SIGKILL'),
      });
      decoder = decodeInto(session, file.path, removeFile);
      await audit(req, 'meeting.import.audio', 'MeetingTranscript', created.transcript.id, {
        meetingId: created.meeting.id,
        fileName,
        bytes: file.size,
        language: meta.language,
        translate: meta.translate,
      });
      res.status(201).json({ meetingId: created.meeting.id, transcriptId: created.transcript.id, sessionId: session.id });
    } catch (error) {
      await removeFile();
      throw error;
    }
  }),
);

/** Streams the recording through ffmpeg into the session, pausing whenever the models fall behind. */
function decodeInto(session: LiveSession, path: string, cleanup: () => unknown) {
  const ff = spawn(config.meetings.ffmpeg, ['-hide_banner', '-nostdin', '-i', path, '-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', '-acodec', 'pcm_s16le', 'pipe:1'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  let carry: Buffer | null = null; // an odd byte left over: samples are 2 bytes
  ff.stderr.on('data', (b: Buffer) => {
    stderr = (stderr + b.toString()).slice(-4000);
    const d = stderr.match(/Duration: (\d+):(\d{2}):(\d{2}(?:\.\d+)?)/);
    if (d && !session.totalSeconds) session.totalSeconds = Number(d[1]) * 3600 + Number(d[2]) * 60 + Number(d[3]);
  });
  const throttle = setInterval(() => {
    if (ff.stdout.isPaused() && session.backlog() <= 2) ff.stdout.resume();
  }, 200);
  ff.stdout.on('data', (chunk: Buffer) => {
    let data = carry ? Buffer.concat([carry, chunk]) : chunk;
    carry = data.length % 2 ? data.subarray(data.length - 1) : null;
    if (carry) data = data.subarray(0, data.length - 1);
    if (data.length) session.pushAudio(data);
    // Do not read far ahead of the models: audio waiting for recognition is kept in memory.
    if (session.backlog() > 2) ff.stdout.pause();
    if (!session.live) ff.kill('SIGKILL');
  });
  ff.on('error', (e) => void session.stop(`Could not start the decoder: ${e.message}`));
  ff.on('close', (code, signal) => {
    clearInterval(throttle);
    void cleanup();
    if (!session.live) return; // cancelled
    if (code === 0) void session.finishInput();
    else {
      const why = stderr.split('\n').map((l) => l.trim()).filter(Boolean).slice(-1)[0] ?? `exit ${code ?? signal}`;
      void session.stop(`Could not read the recording (${why.slice(0, 200)})`);
    }
  });
  return ff;
}

function ownedSession(req: Request, companyId: string) {
  const s = liveSession(uuid.parse(req.params.id), companyId, req.user!.id);
  if (!s) throw new HttpError(404, 'Live session not found or expired');
  return s;
}

meetingsRouter.get(
  '/live-sessions/:id',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    res.json(ownedSession(req, company.id).view());
  }),
);

meetingsRouter.post(
  '/live-sessions/:id/audio',
  express.raw({ type: 'application/octet-stream', limit: '512kb' }),
  ah(async (req, res) => {
    const { company } = await ctx(req);
    const session = ownedSession(req, company.id);
    if (!Buffer.isBuffer(req.body) || req.body.length < 2) throw new HttpError(400, 'Send 16 kHz mono 16-bit PCM as application/octet-stream');
    if (!session.live) throw new HttpError(409, `The session is ${session.status}`);
    session.pushAudio(req.body);
    res.status(204).end();
  }),
);

meetingsRouter.post(
  '/live-sessions/:id/speaker',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    const session = ownedSession(req, company.id);
    const { name } = parse(z.object({ name: z.union([speakerName, z.literal('')]) }), req.body ?? {});
    if (!session.live) throw new HttpError(409, `The session is ${session.status}`);
    session.setSpeaker(name);
    if (name) await addParticipants(company.id, session.meetingId, [name]);
    res.json({ currentSpeaker: name });
  }),
);

meetingsRouter.get(
  '/live-sessions/:id/events',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    const session = ownedSession(req, company.id);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const heartbeat = setInterval(() => res.write(': keep-alive\n\n'), 15_000);
    res.on('close', () => clearInterval(heartbeat));
    session.subscribe(res);
    if (session.status === 'stopped' || session.status === 'error') {
      clearInterval(heartbeat);
      res.end();
    }
  }),
);

meetingsRouter.post(
  '/live-sessions/:id/stop',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    const session = ownedSession(req, company.id);
    await session.stop('Stopped by you');
    await audit(req, 'meeting.live.stop', 'MeetingTranscript', session.transcriptId, {
      meetingId: session.meetingId,
      lines: session.lines.length,
      seconds: session.seconds,
    });
    res.json(session.view());
  }),
);

// ───────── Tree, suggestions ─────────

meetingsRouter.get(
  '/tree',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    const [folders, meetings] = await Promise.all([
      prisma.meetingFolder.findMany({ where: { companyId: company.id }, orderBy: { name: 'asc' }, select: { id: true, parentId: true, name: true, createdById: true, updatedAt: true } }),
      prisma.meeting.findMany({
        where: { companyId: company.id },
        orderBy: [{ startedAt: 'desc' }, { createdAt: 'desc' }],
        take: 2000,
        include: { transcripts: { select: transcriptSummarySelect, orderBy: [{ startedAt: 'asc' }, { createdAt: 'asc' }] } },
      }),
    ]);
    res.json({ folders, meetings: meetings.map(meetingView) });
  }),
);

meetingsRouter.get(
  '/suggestions',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    const recent = await prisma.meeting.findMany({
      where: { companyId: company.id },
      orderBy: { updatedAt: 'desc' },
      take: 200,
      select: { title: true, location: true, participants: true },
    });
    const uniq = (values: string[], max: number) => {
      const seen = new Set<string>();
      return values.filter((v) => v && !seen.has(v.toLowerCase()) && seen.add(v.toLowerCase())).slice(0, max);
    };
    res.json({
      speakers: uniq(recent.flatMap((m) => asNames(m.participants)), 60),
      locations: uniq(recent.map((m) => m.location), 30),
      titles: uniq(recent.map((m) => m.title), 30),
    });
  }),
);

// ───────── Folders ─────────

meetingsRouter.post(
  '/folders',
  ah(async (req, res) => {
    const { company, user } = await ctx(req);
    const input = parse(folderCreateSchema, req.body ?? {});
    if (input.parentId) {
      const folders = await prisma.meetingFolder.findMany({ where: { companyId: company.id }, select: { id: true, parentId: true } });
      if (!folders.some((f) => f.id === input.parentId)) throw notFound('Parent folder');
      if (folderDepth(folders, input.parentId) >= MAX_FOLDER_DEPTH) throw new HttpError(400, `Folders can be at most ${MAX_FOLDER_DEPTH} levels deep`);
    }
    try {
      const folder = await prisma.meetingFolder.create({ data: { companyId: company.id, parentId: input.parentId, name: input.name, createdById: user.id } });
      await audit(req, 'meeting.folder.create', 'MeetingFolder', folder.id, { name: folder.name });
      res.status(201).json(folder);
    } catch (e) {
      if (isUniqueViolation(e)) throw new HttpError(409, `There is already a folder called “${input.name}” here`);
      throw e;
    }
  }),
);

meetingsRouter.patch(
  '/folders/:id',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    const id = uuid.parse(req.params.id);
    const change = parse(folderUpdateSchema, req.body ?? {});
    const folders = await prisma.meetingFolder.findMany({ where: { companyId: company.id }, select: { id: true, parentId: true, name: true } });
    const folder = folders.find((f) => f.id === id);
    if (!folder) throw notFound('Folder');
    const parentId = change.parentId === undefined ? folder.parentId : change.parentId;
    if (parentId !== folder.parentId && parentId) {
      if (!folders.some((f) => f.id === parentId)) throw notFound('Folder');
      // Walking up from the new parent must never reach the folder itself.
      for (let at: string | null = parentId; at; at = folders.find((f) => f.id === at)?.parentId ?? null)
        if (at === id) throw new HttpError(400, 'A folder cannot go inside itself');
      if (folderDepth(folders, parentId) + folderHeight(folders, id) > MAX_FOLDER_DEPTH)
        throw new HttpError(400, `Folders can be at most ${MAX_FOLDER_DEPTH} levels deep`);
    }
    try {
      const updated = await prisma.meetingFolder.update({ where: { id }, data: { name: change.name ?? folder.name, parentId } });
      await audit(req, 'meeting.folder.update', 'MeetingFolder', id, { name: updated.name, parentId });
      res.json(updated);
    } catch (e) {
      if (isUniqueViolation(e)) throw new HttpError(409, `There is already a folder called “${change.name ?? folder.name}” here`);
      throw e;
    }
  }),
);

/** Only empty folders are deleted, so nothing is lost by a wrong click. */
meetingsRouter.delete(
  '/folders/:id',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    const id = uuid.parse(req.params.id);
    const folder = await prisma.meetingFolder.findFirst({ where: { id, companyId: company.id } });
    if (!folder) throw notFound('Folder');
    await assertCanDelete(req, company, folder.createdById);
    const [children, meetings] = await Promise.all([
      prisma.meetingFolder.count({ where: { companyId: company.id, parentId: id } }),
      prisma.meeting.count({ where: { companyId: company.id, folderId: id } }),
    ]);
    if (children) throw new HttpError(409, 'The folder has sub-folders. Move or delete them first.');
    if (meetings) throw new HttpError(409, 'The folder has meetings. Move or delete them first.');
    await prisma.meetingFolder.delete({ where: { id } });
    await audit(req, 'meeting.folder.delete', 'MeetingFolder', id, { name: folder.name });
    res.json({ deleted: true });
  }),
);

// ───────── Meetings ─────────

/** A meeting without a recording yet (record its transcripts later). */
meetingsRouter.post(
  '/',
  ah(async (req, res) => {
    const { company, user } = await ctx(req);
    const input = parse(meetingDetailsSchema.extend({ folderId: uuid.nullable().default(null) }), req.body ?? {});
    await assertFolder(company.id, input.folderId);
    const m = await prisma.meeting.create({
      data: {
        companyId: company.id,
        folderId: input.folderId,
        title: input.title,
        startedAt: input.startedAt,
        location: input.location,
        participants: json(input.participants),
        createdById: user.id,
        createdByName: user.name,
      },
    });
    await audit(req, 'meeting.create', 'Meeting', m.id, { title: m.title });
    res.status(201).json(meetingView(await loadMeeting(company.id, m.id)));
  }),
);

meetingsRouter.get(
  '/:id',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    res.json(meetingView(await loadMeeting(company.id, req.params.id)));
  }),
);

/** Edit the details, or move the meeting to another folder (folderId null: top level). */
meetingsRouter.patch(
  '/:id',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    const m = await loadMeeting(company.id, req.params.id);
    const change = parse(meetingUpdateSchema, req.body ?? {});
    if (change.folderId !== undefined) await assertFolder(company.id, change.folderId);
    await prisma.meeting.update({
      where: { id: m.id },
      data: {
        ...(change.title !== undefined && { title: change.title }),
        ...(change.startedAt !== undefined && { startedAt: change.startedAt }),
        ...(change.location !== undefined && { location: change.location }),
        ...(change.participants !== undefined && { participants: json(change.participants) }),
        ...(change.folderId !== undefined && { folderId: change.folderId }),
      },
    });
    await audit(req, 'meeting.update', 'Meeting', m.id, { fields: Object.keys(change) });
    res.json(meetingView(await loadMeeting(company.id, m.id)));
  }),
);

meetingsRouter.delete(
  '/:id',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    const m = await loadMeeting(company.id, req.params.id);
    await assertCanDelete(req, company, m.createdById);
    if (m.transcripts.some((t) => sessionForTranscript(t.id))) throw new HttpError(409, 'Stop the live session before deleting this meeting');
    await prisma.meeting.delete({ where: { id: m.id } });
    await audit(req, 'meeting.delete', 'Meeting', m.id, { title: m.title, transcripts: m.transcripts.length });
    res.json({ deleted: true });
  }),
);

const sendFile = (res: Response, name: string, format: 'txt' | 'srt', body: string) => {
  res.setHeader('Content-Type', format === 'srt' ? 'application/x-subrip; charset=utf-8' : 'text/plain; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="meeting.${format}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.setHeader('Cache-Control', 'no-store');
  res.send(body);
};
const detailsOf = (m: MeetingRow) => ({ title: m.title, startedAt: m.startedAt, location: m.location, participants: asNames(m.participants) });

/** All transcripts of the meeting in one text file. */
meetingsRouter.get(
  '/:id/download',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    const m = await loadMeeting(company.id, req.params.id);
    const transcripts = await prisma.meetingTranscript.findMany({
      where: { companyId: company.id, meetingId: m.id },
      orderBy: [{ startedAt: 'asc' }, { createdAt: 'asc' }],
    });
    const parts = transcripts.map((t) => transcriptView(t));
    await audit(req, 'meeting.download', 'Meeting', m.id, { format: 'txt', transcripts: parts.length });
    sendFile(res, transcriptFileName(m, 'txt'), 'txt', meetingText(detailsOf(m), parts));
  }),
);

// ───────── Transcripts ─────────

meetingsRouter.get(
  '/:id/transcripts/:transcriptId',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    res.json(transcriptView(await loadTranscript(company.id, req.params.id, req.params.transcriptId)));
  }),
);

meetingsRouter.patch(
  '/:id/transcripts/:transcriptId',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    const t = await loadTranscript(company.id, req.params.id, req.params.transcriptId);
    const change = parse(transcriptUpdateSchema, req.body ?? {});
    const updated = await prisma.meetingTranscript.update({
      where: { id: t.id },
      data: { ...(change.title !== undefined && { title: change.title }), ...(change.startedAt !== undefined && { startedAt: change.startedAt }) },
    });
    await audit(req, 'meeting.transcript.update', 'MeetingTranscript', t.id, { fields: Object.keys(change) });
    res.json(transcriptView(updated));
  }),
);

meetingsRouter.delete(
  '/:id/transcripts/:transcriptId',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    const t = await loadTranscript(company.id, req.params.id, req.params.transcriptId);
    await assertCanDelete(req, company, t.createdById);
    if (sessionForTranscript(t.id)) throw new HttpError(409, 'Stop the live session before deleting this transcript');
    await prisma.meetingTranscript.delete({ where: { id: t.id } });
    await audit(req, 'meeting.transcript.delete', 'MeetingTranscript', t.id, { meetingId: t.meetingId, title: t.title, lines: t.lineCount });
    res.json({ deleted: true });
  }),
);

/** Correct one line: speaker, what was said, or its translation. While recording, the live session owns the lines. */
meetingsRouter.patch(
  '/:id/transcripts/:transcriptId/lines/:index',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    const t = await loadTranscript(company.id, req.params.id, req.params.transcriptId);
    const index = z.coerce.number().int().min(1).parse(req.params.index);
    const edit = parse(lineEditSchema, req.body ?? {});
    const session = sessionForTranscript(t.id);
    let found: MeetingLine | null = null;
    if (session) {
      found = session.editLine(index, edit);
    } else {
      found = await prisma.$transaction(async (tx) => {
        // Row lock: two people correcting different lines at once must not overwrite each other.
        await tx.$queryRaw`SELECT id FROM app.meeting_transcripts WHERE id = ${t.id}::uuid FOR UPDATE`;
        const fresh = await tx.meetingTranscript.findUnique({ where: { id: t.id }, select: { lines: true } });
        const lines = asLines(fresh?.lines);
        const line = lines.find((l) => l.index === index);
        if (!line) return null;
        applyLineEdit(line, edit);
        await tx.meetingTranscript.update({ where: { id: t.id }, data: { lines: json(lines) } });
        return line;
      });
    }
    if (!found) throw notFound('Line');
    if (edit.speaker) await addParticipants(company.id, t.meetingId, [edit.speaker]);
    await audit(req, 'meeting.transcript.line_edit', 'MeetingTranscript', t.id, { index, fields: Object.keys(edit) });
    res.json(found);
  }),
);

meetingsRouter.get(
  '/:id/transcripts/:transcriptId/download',
  ah(async (req, res) => {
    const { company } = await ctx(req);
    const m = await loadMeeting(company.id, req.params.id);
    const t = transcriptView(await loadTranscript(company.id, m.id, req.params.transcriptId));
    const format = z.enum(['txt', 'srt']).default('txt').parse(req.query.format);
    await audit(req, 'meeting.download', 'MeetingTranscript', t.id, { format, lines: t.lines.length });
    sendFile(res, transcriptFileName(m, format, t), format, format === 'srt' ? transcriptSrt(t.lines) : transcriptText(t.lines, detailsOf(m), t));
  }),
);
