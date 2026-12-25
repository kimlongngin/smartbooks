import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { config } from '../config';
import { logger, prisma } from './core';
import { isLocalVoiceAsrAvailable, transcribeLocalAudio } from './localVoiceAsr';
import { PythonWorker } from './pythonWorker';

/**
 * Voice messages in the Sales Inbox.
 * - Every voice note (customer's Telegram/Messenger/web chat note, a seller's recording, the AI's spoken reply) is kept
 *   as one MP3 under UPLOAD_DIR/voice/<company>/, which browsers, Messenger and the inbox all play.
 * - What was said is transcribed by the local Whisper (Khmer fine-tuned model for Khmer) and kept as the message text,
 *   so the AI agent and the seller read it like any message.
 * - The AI's replies are spoken by VoxCPM2 on this machine (Khmer, English, Chinese) when the customer sent voice.
 */

const run = (cmd: string, args: string[], input?: Buffer) =>
  new Promise<Buffer>((res, rej) => {
    const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let err = '';
    p.stdout.on('data', (d: Buffer) => out.push(d));
    p.stderr.on('data', (d: Buffer) => (err = (err + d.toString()).slice(-800)));
    p.on('error', rej);
    p.on('close', (code) => (code === 0 ? res(Buffer.concat(out)) : rej(new Error(`${cmd} failed (${code}): ${err.trim().slice(-300)}`))));
    if (input) p.stdin.end(input);
    else p.stdin.end();
  });
const ffprobe = () => (config.meetings.ffmpeg.includes('/') ? config.meetings.ffmpeg.replace(/ffmpeg$/, 'ffprobe') : 'ffprobe');

export interface StoredVoice {
  audioPath: string;
  audioMime: 'audio/mpeg';
  audioSeconds: number;
}

/** Any audio a customer, seller or the TTS produced → one mono MP3 kept for the company. */
export async function storeVoice(companyId: string, audio: Buffer): Promise<StoredVoice> {
  if (audio.length < 100) throw new Error('The voice message is empty');
  if (audio.length > 25 * 1024 * 1024) throw new Error('The voice message is too large');
  const id = randomUUID();
  const input = join(tmpdir(), `autobooks-voice-${id}`);
  const rel = `${companyId}/${id}.mp3`;
  const out = join(config.voice.dir, rel);
  await mkdir(join(config.voice.dir, companyId), { recursive: true });
  await writeFile(input, audio);
  try {
    await run(config.meetings.ffmpeg, ['-y', '-v', 'error', '-i', input, '-vn', '-ac', '1', '-ar', '48000', '-t', String(config.voice.maxSeconds), '-c:a', 'libmp3lame', '-b:a', '64k', out]);
  } finally {
    unlink(input).catch(() => {});
  }
  const seconds = Number((await run(ffprobe(), ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', out]).catch(() => Buffer.from('0'))).toString().trim()) || 0;
  return { audioPath: rel, audioMime: 'audio/mpeg', audioSeconds: Math.round(seconds * 10) / 10 };
}

/** The file of a stored voice message (only paths storeVoice made: company/uuid.mp3). */
export function voiceFile(audioPath: string): string | null {
  if (!/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.mp3$/.test(audioPath)) return null;
  const abs = resolve(config.voice.dir, audioPath);
  return abs.startsWith(config.voice.dir + sep) && existsSync(abs) ? abs : null;
}

/** Telegram plays a voice note only as OGG/Opus. */
export async function telegramVoice(audioPath: string): Promise<Buffer> {
  const file = voiceFile(audioPath);
  if (!file) throw new Error('The voice file is missing');
  return run(config.meetings.ffmpeg, ['-v', 'error', '-i', file, '-ac', '1', '-c:a', 'libopus', '-b:a', '32k', '-f', 'ogg', 'pipe:1']);
}

/**
 * The language to listen for: the shop's chat language. "auto" misjudged Khmer speech as English in testing (a Khmer
 * question came back as "So stay born, come something for let the poll"); "km" uses the Khmer fine-tuned Whisper.
 */
export async function voiceLanguage(companyId: string): Promise<'auto' | 'km' | 'en' | 'zh'> {
  const s = await prisma.aiSalesAgentSettings.findUnique({ where: { companyId }, select: { defaultLanguage: true } }).catch(() => null);
  const lang = s?.defaultLanguage ?? 'km';
  return lang === 'km' || lang === 'en' || lang === 'zh' ? lang : 'auto';
}

/** What was said in a stored voice message, or null when speech recognition is not set up or hears nothing. */
export async function transcribeVoice(audioPath: string, hint: 'auto' | 'km' | 'en' | 'zh' = 'auto'): Promise<{ text: string; language: 'km' | 'en' | 'zh' } | null> {
  const file = voiceFile(audioPath);
  if (!file || !isLocalVoiceAsrAvailable()) return null;
  try {
    const r = await transcribeLocalAudio({ audioBase64: (await readFile(file)).toString('base64'), mimeType: 'audio/mpeg', hint });
    return r.text.trim() ? r : null;
  } catch (err) {
    logger.warn({ err: (err as Error).message }, '[voice] transcription failed');
    return null;
  }
}

/** The words of a reply worth speaking: no product lines, order numbers, links or emoji markers. */
export function spokenText(reply: string) {
  return reply
    .split('\n')
    .filter((line) => !/^\s*(?:[•●]|🛍|🧾|💳|https?:\/\/)/u.test(line))
    .join(' ')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[\p{Extended_Pictographic}️]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400);
}

// ───────────────────────── VoxCPM2 text-to-speech worker ─────────────────────────

export function voiceRepliesAvailable() {
  return config.voice.tts !== 'off' && existsSync(config.voice.ttsScript) && existsSync(join(config.voice.ttsModelDir, 'model.safetensors')) && existsSync(config.meetings.python);
}

// Loading ~5 GB from disk is slow on a busy laptop; a sentence takes ~7-9 s on an M2 GPU.
const tts = new PythonWorker('voice-tts', () => [config.voice.ttsScript, '--model', config.voice.ttsModelDir], {
  loadMs: 240_000,
  requestMs: 180_000,
  idleMs: config.voice.ttsIdleMs,
});

/** Speaks the text with VoxCPM2 and keeps it as the company's voice message. One at a time (one GPU). */
export async function speak(companyId: string, text: string): Promise<StoredVoice> {
  if (!voiceRepliesAvailable()) throw new Error('Voice replies are not set up on this server');
  const words = text.trim();
  if (!words) throw new Error('Nothing to say');
  const wav = join(tmpdir(), `autobooks-tts-${randomUUID()}.wav`);
  try {
    await tts.request({ text: words, out_path: wav, voice: config.voice.ttsVoiceDesign });
    return await storeVoice(companyId, await readFile(wav));
  } finally {
    unlink(wav).catch(() => {});
  }
}
