import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Response } from 'express';
import { config } from '../../config';
import { logger } from '../core';
import { applyLineEdit, englishDraftProblem, khmerDraftProblem, type LineEdit, type MeetingLine, type SpokenLanguage } from './meetingText';
import { RATE, SpeechSegmenter, type SegmentCut } from './speechSegmenter';

/**
 * Live meeting transcription on this server (ported from VideoLab): English speech with Whisper-large-v3-turbo,
 * Khmer speech with the Khmer fine-tuned Whisper, and NLLB-200 translation English ↔ Khmer. With language "auto"
 * each sentence is classified as English or Khmer. One Python worker keeps the models loaded for the whole session;
 * audio is only held in memory while a sentence is recognised and is never written anywhere.
 *
 * Sessions live in this API process (the browser posts audio to the process that holds the worker), so run a single
 * API instance — or sticky sessions — when this module is enabled.
 */

export const MODEL_DIRS = {
  whisper: 'Whisper-large-v3-turbo',
  khmerWhisper: 'Khmer_Whisper_Final',
  nllb: 'NLLB-200-distilled-600M',
} as const;

const modelReady = (dir: string) =>
  existsSync(join(dir, 'config.json')) && (existsSync(join(dir, 'model.safetensors')) || existsSync(join(dir, 'pytorch_model.bin')));

/** Which local models are installed (files present; they are loaded only when a session starts). */
export function meetingModelsStatus() {
  const root = config.meetings.modelsDir;
  const dirs = {
    whisper: join(root, MODEL_DIRS.whisper),
    khmerWhisper: join(root, MODEL_DIRS.khmerWhisper),
    nllb: join(root, MODEL_DIRS.nllb),
  };
  const pythonReady = !config.meetings.python.includes('/') || existsSync(config.meetings.python);
  return {
    dirs,
    pythonReady,
    whisperReady: pythonReady && modelReady(dirs.whisper),
    khmerWhisperReady: pythonReady && modelReady(dirs.khmerWhisper),
    translationReady: pythonReady && modelReady(dirs.nllb),
  };
}

export interface LiveSessionOptions {
  companyId: string;
  userId: string;
  translate: boolean;
  language: SpokenLanguage;
  meetingId: string;
  transcriptId: string;
  /** live: a microphone/tab stream. file: an uploaded recording, pushed as fast as the models keep up. */
  source?: 'live' | 'file';
  /** Called (debounced) whenever lines change, to keep the saved transcript current. */
  onChanged?: (session: LiveSession) => Promise<void>;
  /** Called once when the session ends or fails. */
  onStopped?: (session: LiveSession) => Promise<void>;
}

type Task = { kind: 'final'; cut: SegmentCut } | { kind: 'translate'; line: MeetingLine } | { kind: 'partial'; cut: SegmentCut };
export type LiveStatus = 'loading' | 'listening' | 'stopping' | 'stopped' | 'error';

const sessions = new Map<string, LiveSession>();
const IDLE_MS = 2 * 60 * 1000;
const MAX_MS = 4 * 60 * 60 * 1000;
/** No answer from the worker for this long while requests are pending: it is hung. */
const HUNG_MS = 60 * 1000;
/** Sessions currently holding a worker (loading, listening or finishing). */
let running = 0;

export class LiveBusyError extends Error {}

export class LiveSession {
  readonly id = randomUUID();
  readonly createdAt = Date.now();
  status: LiveStatus = 'loading';
  message = 'Loading the speech models on the server…';
  device = '';
  loadSeconds = 0;
  lines: MeetingLine[] = [];
  partial = '';
  /** Who is talking now, as chosen by the person running the meeting. */
  currentSpeaker = '';
  /** Set once when English mode keeps hearing Khmer. */
  hint = '';
  stopReason = '';
  readonly companyId: string;
  readonly userId: string;
  readonly translate: boolean;
  readonly language: SpokenLanguage;
  readonly meetingId: string;
  readonly transcriptId: string;
  readonly source: 'live' | 'file';
  /** Uploaded files: total length (from the decoder) and how far the text has got, in seconds. */
  totalSeconds = 0;
  doneSeconds = 0;

  /** Speaker changes by audio position, so each sentence gets the right name. */
  private speakerChanges: { at: number; name: string }[] = [];
  private saveTimer?: ReturnType<typeof setTimeout>;
  private saving: Promise<void> = Promise.resolve();
  private clients = new Set<Response>();
  private child?: ChildProcessWithoutNullStreams;
  private stdout = '';
  private nextRequest = 1;
  private waiting = new Map<number, (reply: Record<string, unknown>) => void>();
  private queue: Task[] = [];
  private speechBusy = false;
  private translating = 0;
  private ready = false;
  private holdsSlot = false;
  private segmenter = new SpeechSegmenter();
  private lastAudioAt = Date.now();
  private lastPartialAt = 0;
  /** Last time the worker answered (or was first asked something after being idle): detects a hung worker. */
  private lastProgressAt = Date.now();
  private khmerHeardInEnglishMode = 0;
  private timer?: ReturnType<typeof setInterval>;
  private onChanged?: LiveSessionOptions['onChanged'];
  private onStopped?: LiveSessionOptions['onStopped'];

  constructor(options: LiveSessionOptions) {
    this.companyId = options.companyId;
    this.userId = options.userId;
    this.translate = options.translate;
    this.language = options.language;
    this.meetingId = options.meetingId;
    this.transcriptId = options.transcriptId;
    this.source = options.source ?? 'live';
    this.onChanged = options.onChanged;
    this.onStopped = options.onStopped;
  }

  get seconds() {
    return Math.round(this.segmenter.position / RATE);
  }
  get live() {
    return this.status === 'loading' || this.status === 'listening';
  }

  /** Lines spoken from now on belong to `name` ("" for unknown). */
  setSpeaker(name: string) {
    this.currentSpeaker = name;
    this.speakerChanges.push({ at: this.segmenter.position, name });
    this.emit('speaker', { name });
  }

  /** The speaker chosen at the middle of a sentence (people press the button a moment after someone starts). */
  private speakerAt(sample: number) {
    let name = '';
    for (const change of this.speakerChanges) if (change.at <= sample) name = change.name;
    return name;
  }

  /** A correction by hand: speaker, text or translation of one line. */
  editLine(index: number, edit: LineEdit) {
    const line = this.lines.find((l) => l.index === index);
    if (!line) return null;
    const before = line.text;
    applyLineEdit(line, edit);
    if (this.live && this.translate && edit.text !== undefined && line.text !== before && edit.translation === undefined) {
      // Corrected during the meeting: translate it again.
      line.translation = '';
      line.translationStatus = 'translating';
      delete line.translationNote;
      this.enqueue({ kind: 'translate', line });
    }
    this.emit('line', line);
    this.scheduleSave();
    return line;
  }

  view() {
    return {
      id: this.id,
      status: this.status,
      message: this.message,
      device: this.device,
      loadSeconds: this.loadSeconds,
      translate: this.translate,
      language: this.language,
      hint: this.hint,
      createdAt: new Date(this.createdAt).toISOString(),
      seconds: this.seconds,
      lines: this.lines,
      currentSpeaker: this.currentSpeaker,
      meetingId: this.meetingId,
      transcriptId: this.transcriptId,
      partial: this.partial,
      stopReason: this.stopReason,
      source: this.source,
      progress: this.progress(),
    };
  }

  /** Uploaded files: how far the transcription has got (null for live meetings). */
  progress() {
    if (this.source !== 'file') return null;
    const total = this.totalSeconds;
    return { doneSeconds: Math.round(this.doneSeconds), totalSeconds: Math.round(total), percent: total ? Math.min(100, Math.round((this.doneSeconds / total) * 100)) : null };
  }

  /** Finished sentences still waiting for speech recognition (files are pushed only as fast as this drains). */
  backlog() {
    return this.queue.filter((t) => t.kind === 'final').length + (this.speechBusy ? 1 : 0);
  }

  /** Uploaded files: the decoder reached the end. Writes the last sentence, waits for every line, then stops. */
  async finishInput() {
    if (!this.live) return;
    const last = this.segmenter.flush();
    if (last) this.enqueue({ kind: 'final', cut: last });
    // The hung-worker watchdog keeps running while this waits (status stays "listening" or "loading").
    while (this.live && (!this.ready || this.speechBusy || this.translating > 0 || this.queue.some((t) => t.kind !== 'partial')))
      await new Promise((r) => setTimeout(r, 250));
    this.doneSeconds = Math.max(this.doneSeconds, this.totalSeconds);
    await this.stop('Transcribed from the uploaded file');
  }

  /** Takes a worker slot and starts loading the models. Throws LiveBusyError when the server is busy. */
  start() {
    if (running >= config.meetings.maxLiveSessions)
      throw new LiveBusyError('The speech models are busy with another live meeting on this server. Try again when it ends.');
    running++;
    this.holdsSlot = true;
    const models = meetingModelsStatus();
    const args = [config.meetings.script, '--whisper', models.dirs.whisper, '--language', this.language];
    if (this.language !== 'en') args.push('--khmer-whisper', models.dirs.khmerWhisper);
    if (this.translate) args.push('--nllb', models.dirs.nllb);
    if (['auto', 'mps', 'cpu'].includes(config.meetings.device)) args.push('--device', config.meetings.device);
    this.child = spawn(config.meetings.python, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', PYTORCH_ENABLE_MPS_FALLBACK: '1', TOKENIZERS_PARALLELISM: 'false' },
    });
    let stderr = '';
    this.child.stderr.on('data', (b: Buffer) => (stderr = (stderr + b.toString()).slice(-3000)));
    this.child.stdout.on('data', (b: Buffer) => this.onStdout(b.toString()));
    this.child.stdin.on('error', () => {}); // the worker exited; 'close' reports it
    this.child.on('error', (e) => void this.fail(`Could not start the speech engine: ${e.message}`));
    this.child.on('close', (code) => {
      if (this.live)
        void this.fail(
          `The speech engine stopped unexpectedly (${code}). ${stderr
            .split('\n')
            .filter((l) => l && !l.startsWith('[transformers]'))
            .slice(-2)
            .join(' ')}`.trim(),
        );
    });
    this.timer = setInterval(() => {
      if (this.status !== 'listening') return;
      if (this.waiting.size && Date.now() - this.lastProgressAt > HUNG_MS)
        void this.fail('The speech engine stopped responding. What was written so far is saved; start a new transcript to continue.');
      else if (this.source === 'file') return;
      else if (Date.now() - this.lastAudioAt > IDLE_MS) void this.stop('No audio for 2 minutes');
      else if (Date.now() - this.createdAt > MAX_MS) void this.stop('Reached the 4-hour session limit');
    }, 10_000);
    this.timer.unref?.();
    sessions.set(this.id, this);
  }

  /** 16 kHz mono signed 16-bit little-endian PCM from the browser. */
  pushAudio(pcm: Buffer) {
    if (!this.live) return;
    this.lastAudioAt = Date.now();
    // While the models load, audio is still segmented so nothing said is lost.
    const samples = new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + (pcm.length & ~1)));
    for (const cut of this.segmenter.push(samples)) this.enqueue({ kind: 'final', cut });
    if (
      this.status === 'listening' &&
      this.source === 'live' &&
      this.segmenter.hasSpeech &&
      Date.now() - this.lastPartialAt > 1000 &&
      !this.speechBusy &&
      !this.queue.length &&
      // The preview shares the GPU with translation: skip it while lines wait for theirs.
      this.translating === 0
    ) {
      this.lastPartialAt = Date.now();
      this.enqueue({ kind: 'partial', cut: this.segmenter.current() });
    }
  }

  async stop(reason = 'Stopped') {
    if (this.status === 'stopped' || this.status === 'stopping' || this.status === 'error') return;
    this.status = 'stopping';
    this.message = 'Finishing the last sentence…';
    this.stopReason = reason;
    this.emitState();
    // Cancelling a file: do not transcribe the rest of it, only finish what the models are working on.
    if (this.source === 'file' && reason !== 'Transcribed from the uploaded file') this.queue = this.queue.filter((t) => t.kind === 'translate');
    const last = this.source === 'file' ? null : this.segmenter.flush();
    if (last) this.enqueue({ kind: 'final', cut: last });
    const deadline = Date.now() + 90_000;
    while (
      (this.speechBusy || this.translating > 0 || this.queue.some((t) => t.kind !== 'partial')) &&
      Date.now() < deadline &&
      this.child &&
      !this.child.killed &&
      this.child.exitCode === null
    )
      await new Promise((r) => setTimeout(r, 200));
    this.shutdown();
    this.status = 'stopped';
    await this.finish();
    this.message = reason;
    this.partial = '';
    this.emitState();
    this.closeClients();
  }

  subscribe(res: Response) {
    this.clients.add(res);
    res.write(`event: snapshot\ndata: ${JSON.stringify(this.view())}\n\n`);
    res.on('close', () => this.clients.delete(res));
  }

  private emit(event: string, data: unknown) {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of this.clients) client.write(payload);
  }
  private emitState() {
    this.emit('state', { status: this.status, message: this.message, device: this.device, loadSeconds: this.loadSeconds, stopReason: this.stopReason });
  }
  private closeClients() {
    for (const client of this.clients) client.end();
    this.clients.clear();
    // Keep the finished session briefly so a reconnecting page sees how it ended.
    setTimeout(() => sessions.delete(this.id), 10 * 60 * 1000).unref?.();
  }

  private async fail(message: string) {
    if (this.status === 'error' || this.status === 'stopped') return;
    this.status = 'error';
    this.message = message;
    logger.warn({ sessionId: this.id, companyId: this.companyId }, `[meetings] live session failed: ${message}`);
    this.emitState();
    this.shutdown();
    // Keep what was already written.
    await this.finish();
    this.emitState();
    this.closeClients();
  }

  private scheduleSave() {
    if (!this.onChanged || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined;
      this.saving = this.saving
        .then(() => this.onChanged!(this))
        .catch((e: Error) => logger.error({ err: e.message, sessionId: this.id }, '[meetings] saving the transcript failed'));
    }, 1500);
  }

  private async finish() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    await this.saving;
    if (this.onStopped)
      await this.onStopped(this).catch((e: Error) => logger.error({ err: e.message, sessionId: this.id }, '[meetings] saving the finished transcript failed'));
  }

  private shutdown() {
    if (this.timer) clearInterval(this.timer);
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      try {
        this.child.stdin.write(JSON.stringify({ op: 'quit' }) + '\n');
      } catch {
        /* already gone */
      }
      const child = this.child;
      setTimeout(() => child.exitCode === null && child.kill('SIGKILL'), 3000).unref?.();
    }
    for (const resolve of this.waiting.values()) resolve({ error: 'stopped' });
    this.waiting.clear();
    this.queue = [];
    if (this.holdsSlot) {
      this.holdsSlot = false;
      running = Math.max(0, running - 1);
    }
  }

  private onStdout(chunk: string) {
    this.stdout += chunk;
    let newline;
    while ((newline = this.stdout.indexOf('\n')) >= 0) {
      const line = this.stdout.slice(0, newline);
      this.stdout = this.stdout.slice(newline + 1);
      if (!line.startsWith('@@')) continue;
      let reply: Record<string, unknown>;
      try {
        reply = JSON.parse(line.slice(2));
      } catch {
        continue;
      }
      if (reply.op === 'ready') {
        this.ready = true;
        this.device = String(reply.device ?? '');
        this.loadSeconds = Number(reply.loadSeconds ?? 0);
        // Stopped while loading: keep "stopping", just let the queue drain.
        if (this.status === 'loading') {
          this.status = 'listening';
          this.message = 'Listening';
          this.lastAudioAt = Date.now();
        }
        this.emitState();
        this.pump();
        continue;
      }
      this.lastProgressAt = Date.now();
      const resolve = this.waiting.get(Number(reply.id));
      if (resolve) {
        this.waiting.delete(Number(reply.id));
        resolve(reply);
      }
    }
  }

  private request(message: Record<string, unknown>) {
    const id = this.nextRequest++;
    if (!this.waiting.size) this.lastProgressAt = Date.now();
    return new Promise<Record<string, unknown>>((resolve) => {
      this.waiting.set(id, resolve);
      this.child!.stdin.write(JSON.stringify({ ...message, id }) + '\n');
    });
  }

  private enqueue(task: Task) {
    if (task.kind === 'partial') this.queue = this.queue.filter((t) => t.kind !== 'partial');
    this.queue.push(task);
    this.pump();
  }

  /**
   * Two lanes, so translation never waits behind speech or the other way round: speech (finished sentences first,
   * then the live preview) one at a time, and translation of every waiting line at once (the worker batches them).
   */
  private pump() {
    if (!this.ready || !this.child || this.child.killed || this.child.exitCode !== null) return;
    if (!this.speechBusy) {
      const task =
        this.queue.find((t): t is Extract<Task, { kind: 'final' }> => t.kind === 'final') ??
        this.queue.find((t): t is Extract<Task, { kind: 'partial' }> => t.kind === 'partial');
      if (task) {
        this.queue.splice(this.queue.indexOf(task), 1);
        this.speechBusy = true;
        void this.runAsr(task)
          .catch((e: Error) => logger.error({ err: e.message }, '[meetings] speech request failed'))
          .finally(() => {
            this.speechBusy = false;
            this.pump();
          });
      }
    }
    const waiting = this.queue.filter((t): t is Extract<Task, { kind: 'translate' }> => t.kind === 'translate');
    if (waiting.length && this.translating < 8) {
      const now = waiting.slice(0, 8 - this.translating);
      this.queue = this.queue.filter((t) => !now.includes(t as Extract<Task, { kind: 'translate' }>));
      for (const task of now) {
        this.translating++;
        void this.runTranslate(task.line)
          .catch((e: Error) => logger.error({ err: e.message }, '[meetings] translation request failed'))
          .finally(() => {
            this.translating--;
            this.pump();
          });
      }
    }
  }

  private async runAsr(task: Extract<Task, { kind: 'final' | 'partial' }>) {
    const pcm = Buffer.from(task.cut.audio.buffer, task.cut.audio.byteOffset, task.cut.audio.byteLength).toString('base64');
    const previous = this.lines.at(-1)?.language;
    const reply = await this.request({ op: 'asr', pcm, final: task.kind === 'final', previous });
    const text = typeof reply.text === 'string' ? reply.text.trim() : '';
    const language = reply.language === 'km' ? 'km' : 'en';
    if (task.kind === 'partial') {
      // A sentence may have finished while the preview ran; then it is stale.
      if (!this.queue.some((t) => t.kind === 'final')) {
        this.partial = text;
        this.emit('partial', { text, language });
      }
      return;
    }
    this.partial = '';
    this.emit('partial', { text: '' });
    this.doneSeconds = Math.max(this.doneSeconds, task.cut.end / RATE);
    this.watchLanguage(reply);
    if (!text) return;
    const line: MeetingLine = {
      index: this.lines.length + 1,
      start: Math.round((task.cut.start / RATE) * 100) / 100,
      end: Math.round((task.cut.end / RATE) * 100) / 100,
      language,
      text,
      translation: '',
      translationStatus: this.translate ? 'translating' : 'off',
      speaker: this.speakerAt((task.cut.start + task.cut.end) / 2),
    };
    this.lines.push(line);
    this.emit('line', line);
    this.scheduleSave();
    if (this.translate) this.enqueue({ kind: 'translate', line });
  }

  /** English mode cannot write Khmer: say so when people clearly speak Khmer. */
  private watchLanguage(reply: Record<string, unknown>) {
    if (this.language !== 'en' || this.hint) return;
    const khmer = reply.detected === 'km' && Number(reply.confidence) >= 0.8;
    this.khmerHeardInEnglishMode = khmer ? this.khmerHeardInEnglishMode + 1 : 0;
    if (this.khmerHeardInEnglishMode >= 2) {
      this.hint =
        'This sounds like Khmer, but the meeting is set to English, so the text will be wrong. Stop, choose “Khmer → English” or “Both”, and start again.';
      this.emit('hint', { hint: this.hint });
    }
  }

  private async runTranslate(line: MeetingLine) {
    const reply = await this.request({ op: 'translate', text: line.text, source: line.language });
    const translation = typeof reply.translation === 'string' ? reply.translation.trim() : '';
    const problem = reply.error ? String(reply.error) : line.language === 'en' ? khmerDraftProblem(line.text, translation) : englishDraftProblem(translation);
    if (line.translationStatus !== 'translating') return; // typed by hand meanwhile
    if (problem) {
      line.translation = '';
      line.translationStatus = 'rejected';
      line.translationNote = problem;
    } else {
      line.translation = translation;
      line.translationStatus = 'done';
    }
    this.emit('line', line);
    this.scheduleSave();
  }
}

/** A session of this company started by this user (sessions are private to the person recording). */
export const liveSession = (id: string, companyId: string, userId: string) => {
  const s = sessions.get(id);
  return s && s.companyId === companyId && s.userId === userId ? s : undefined;
};
/** The session writing this transcript while it is still recording or finishing. */
export const sessionForTranscript = (transcriptId: string) =>
  [...sessions.values()].find((s) => s.transcriptId === transcriptId && (s.live || s.status === 'stopping'));
export const activeLiveSession = (companyId: string, userId: string) =>
  [...sessions.values()].find((s) => s.companyId === companyId && s.userId === userId && s.live);
export const liveSessionsRunning = () => running;
/** For graceful shutdown and tests: stop everything still recording. */
export async function stopAllLiveSessions(reason = 'The server is shutting down') {
  await Promise.all([...sessions.values()].map((s) => s.stop(reason)));
}
