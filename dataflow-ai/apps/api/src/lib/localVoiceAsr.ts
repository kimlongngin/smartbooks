import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import { randomUUID } from 'crypto';
import { existsSync } from 'fs';
import { writeFile, unlink } from 'fs/promises';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { config } from '../config';
import { logger } from './core';
import { meetingModelsStatus } from './meetings/liveMeetingEngine';

type Pending = {
  resolve: (v: { text: string; language: 'km' | 'en' | 'zh' }) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
};

let worker: ChildProcessWithoutNullStreams | null = null;
let readyPromise: Promise<void> | null = null;
let buf = '';
const pending = new Map<string, Pending>();
let idleTimer: NodeJS.Timeout | null = null;

const SCRIPT = resolve(config.meetings.script, '..', 'voice_asr_worker.py');
const IDLE_MS = 10 * 60_000;

export function isLocalVoiceAsrAvailable(): boolean {
  const m = meetingModelsStatus();
  return m.pythonReady && m.whisperReady && m.khmerWhisperReady && existsSync(SCRIPT);
}

function resetIdle() {
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (pending.size === 0 && worker) {
      logger.info('[voice-asr] unloading idle local Whisper worker');
      worker.kill('SIGTERM');
      worker = null;
      readyPromise = null;
    }
  }, IDLE_MS);
}

function ensureWorker(): Promise<void> {
  if (worker && readyPromise) {
    resetIdle();
    return readyPromise;
  }
  const m = meetingModelsStatus();
  const args = [SCRIPT, '--whisper', m.dirs.whisper, '--khmer-whisper', m.dirs.khmerWhisper, '--device', config.meetings.device];
  const child = spawn(config.meetings.python, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', PYTORCH_ENABLE_MPS_FALLBACK: '1', TOKENIZERS_PARALLELISM: 'false' },
  });
  worker = child;
  buf = '';

  readyPromise = new Promise<void>((res, rej) => {
    const startTimeout = setTimeout(() => rej(new Error('Voice ASR worker startup timeout')), 30_000);
    child.stdout.on('data', (chunk: Buffer) => {
      buf += chunk.toString();
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line) as { ready?: boolean; id?: string; ok?: boolean; text?: string; language?: string; error?: string };
          if (msg.ready) {
            clearTimeout(startTimeout);
            res();
            continue;
          }
          if (msg.id && pending.has(msg.id)) {
            const p = pending.get(msg.id)!;
            pending.delete(msg.id);
            clearTimeout(p.timer);
            if (msg.ok) {
              const lang = msg.language === 'km' || msg.language === 'zh' ? msg.language : 'en';
              p.resolve({ text: (msg.text ?? '').trim(), language: lang });
            } else {
              p.reject(new Error(msg.error || 'Local ASR failed'));
            }
          }
        } catch {
          // ignore non-JSON log lines
        }
      }
    });
    child.stderr.on('data', (d: Buffer) => {
      const s = d.toString().trim();
      if (s && s.includes('Error')) logger.warn({ msg: s.slice(-300) }, '[voice-asr]');
    });
    child.on('exit', () => {
      clearTimeout(startTimeout);
      if (worker === child) {
        worker = null;
        readyPromise = null;
      }
      for (const [, p] of pending) {
        clearTimeout(p.timer);
        p.reject(new Error('Voice ASR worker exited'));
      }
      pending.clear();
    });
  });

  resetIdle();
  return readyPromise;
}

function decodeToPcm16k(inPath: string, outPath: string): Promise<void> {
  return new Promise((res, rej) => {
    const ff = spawn(
      config.meetings.ffmpeg,
      ['-y', '-err_detect', 'ignore_err', '-i', inPath, '-vn', '-ac', '1', '-ar', '16000', '-f', 's16le', outPath],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    let errBuf = '';
    ff.stderr.on('data', (d: Buffer) => (errBuf = (errBuf + d.toString()).slice(-600)));
    ff.on('error', rej);
    ff.on('close', (code) => (code === 0 ? res() : rej(new Error(`ffmpeg exited with code ${code}: ${errBuf.trim()}`))));
  });
}

function isPcm16kMonoWav(buf: Buffer): number {
  if (buf.length < 44) return -1;
  if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return -1;
  const audioFmt = buf.readUInt16LE(20);
  const channels = buf.readUInt16LE(22);
  const sampleRate = buf.readUInt32LE(24);
  const bits = buf.readUInt16LE(34);
  if (audioFmt !== 1 || channels !== 1 || sampleRate !== 16000 || bits !== 16) return -1;
  // Find 'data' chunk offset (usually 36, header ends at 44, but iOS AVAudioRecorder may include a FLLR chunk)
  let off = 12;
  while (off + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', off, off + 4);
    const chunkSize = buf.readUInt32LE(off + 4);
    if (chunkId === 'data') return off + 8;
    off += 8 + chunkSize + (chunkSize % 2);
  }
  return -1;
}

export async function transcribeLocalAudio(params: {
  audioBase64: string;
  mimeType: string;
  hint: 'auto' | 'km' | 'en' | 'zh';
}): Promise<{ text: string; language: 'km' | 'en' | 'zh' }> {
  const rawBuf = Buffer.from(params.audioBase64, 'base64');
  if (rawBuf.length < 128) {
    return { text: '', language: params.hint === 'auto' ? 'en' : params.hint };
  }

  await ensureWorker();
  const id = randomUUID();
  const ext = params.mimeType.includes('wav')
    ? 'wav'
    : params.mimeType.includes('mp4') || params.mimeType.includes('m4a')
      ? 'm4a'
      : params.mimeType.includes('ogg')
        ? 'ogg'
        : 'webm';
  const inPath = join(tmpdir(), `autobooks-asr-${id}.${ext}`);
  const pcmPath = join(tmpdir(), `autobooks-asr-${id}.pcm`);

  try {
    const wavDataOff = isPcm16kMonoWav(rawBuf);
    if (wavDataOff > 0) {
      await writeFile(pcmPath, rawBuf.subarray(wavDataOff));
    } else {
      await writeFile(inPath, rawBuf);
      await decodeToPcm16k(inPath, pcmPath);
    }

    return await new Promise((res, rej) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        rej(new Error('Local ASR transcription timed out'));
      }, 60_000);
      pending.set(id, { resolve: res, reject: rej, timer });
      worker!.stdin.write(`${JSON.stringify({ id, pcm_path: pcmPath, hint: params.hint })}\n`);
    });
  } finally {
    unlink(inPath).catch(() => {});
    unlink(pcmPath).catch(() => {});
    resetIdle();
  }
}
