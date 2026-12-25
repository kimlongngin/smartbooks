import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const num = (v: string | undefined, d: number) => (v && !Number.isNaN(Number(v)) ? Number(v) : d);

export const config = {
  env: process.env.NODE_ENV ?? 'development',
  port: num(process.env.API_PORT, 4000),
  webOrigins: (process.env.WEB_ORIGINS ?? 'http://localhost:5173').split(',').map((s) => s.trim()).filter(Boolean),
  sessionTtlHours: num(process.env.SESSION_TTL_HOURS, 12),
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  uploadDir: resolve(repoRoot, process.env.UPLOAD_DIR ?? join('storage', 'uploads')),
  /** Hard limit from environment; the admin setting can only lower it. */
  maxUploadMbHard: num(process.env.MAX_UPLOAD_MB, 50),
  maxSheetRows: num(process.env.MAX_SHEET_ROWS, 500000),
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  queueName: process.env.ETL_QUEUE_NAME ?? 'dataflow-etl',
  aiProvider: process.env.AI_PROVIDER ?? 'auto',
  geminiApiKey: process.env.GEMINI_API_KEY ?? '',
  geminiModel: process.env.GEMINI_MODEL ?? 'gemini-2.5-flash',
  anthropicApiKey: process.env.ANTHROPIC_API_KEY ?? '',
  anthropicModel: process.env.ANTHROPIC_MODEL ?? 'claude-sonnet-4-20250514',
  logLevel: process.env.LOG_LEVEL ?? 'info',
  migrationSandboxConfigured: Boolean(process.env.MIGRATION_SANDBOX_DATABASE_URL),
  /** Live meeting transcription: local Whisper + Khmer Whisper + NLLB-200, run by a Python worker on this server. */
  meetings: {
    modelsDir: resolve(repoRoot, process.env.MEETING_MODELS_DIR ?? 'model_AI'),
    /** A path (relative to the repo) or a command on PATH. */
    python: (() => {
      const p = process.env.MEETING_PYTHON ?? join('.local', 'meeting-venv', 'bin', 'python');
      return p.includes('/') ? resolve(repoRoot, p) : p;
    })(),
    script: resolve(repoRoot, 'scripts', 'meeting', 'live_meeting.py'),
    /** auto | mps | cpu (CUDA is picked by "auto" when present). */
    device: process.env.MEETING_DEVICE ?? 'auto',
    /** Each live session keeps its own copy of the models in memory (~6 GB): keep this at 1 on a single machine. */
    maxLiveSessions: num(process.env.MEETING_MAX_LIVE_SESSIONS, 1),
    /** Decodes uploaded recordings (any audio/video format ffmpeg reads) to 16 kHz mono PCM. */
    ffmpeg: process.env.MEETING_FFMPEG ?? 'ffmpeg',
    /** Largest recording that may be uploaded for transcription; it is deleted once decoded. */
    maxUploadMb: num(process.env.MEETING_MAX_UPLOAD_MB, 500),
    uploadTmpDir: resolve(repoRoot, process.env.UPLOAD_DIR ?? join('storage', 'uploads'), 'meeting-tmp'),
  },
  /** Voice messages in the Sales Inbox: stored as MP3, transcribed by the local Whisper, AI replies spoken by VoxCPM2. */
  voice: {
    dir: resolve(repoRoot, process.env.UPLOAD_DIR ?? join('storage', 'uploads'), 'voice'),
    ttsScript: resolve(repoRoot, 'scripts', 'meeting', 'voice_tts_worker.py'),
    ttsModelDir: resolve(repoRoot, process.env.MEETING_MODELS_DIR ?? 'model_AI', 'VoxCPM2-TTS'),
    /** "off" turns spoken AI replies off on this server (voice notes are still received and transcribed). */
    tts: process.env.VOICE_TTS ?? 'voxcpm2',
    /** The voice the AI speaks with (VoxCPM2 voice design: a description in brackets). */
    ttsVoiceDesign: process.env.VOICE_TTS_DESIGN ?? '(A warm, friendly young Cambodian woman, clear voice, natural pace)',
    /** Free the TTS model's memory (~5 GB) after this long without a reply to speak. */
    ttsIdleMs: num(process.env.VOICE_TTS_IDLE_MS, 5 * 60_000),
    maxSeconds: num(process.env.VOICE_MAX_SECONDS, 300),
  },
  /** AI Sales Agent: a local LLM (Ollama) answering Sales Inbox customers with tools over products, stock, orders and payments. */
  aiAgent: {
    ollamaUrl: (process.env.AI_AGENT_OLLAMA_URL ?? 'http://127.0.0.1:11434').replace(/\/+$/, ''),
    /**
     * Any Ollama model with tool calling; a company may override it. qwen3:8b (2026-12-17 test): honest about what the
     * shop's data does not say and uses the quote tool, where qwen2.5:7b invented delivery and product names. Khmer
     * customers are answered through NLLB translation (AI_AGENT_KHMER), since neither model writes clear Khmer.
     */
    model: process.env.AI_AGENT_MODEL ?? 'qwen3:8b',
    /** One answer (all tool rounds) must finish within this time. */
    timeoutMs: num(process.env.AI_AGENT_TIMEOUT_MS, 120_000),
    /** Answers generated at the same time on this server (one GPU: keep 1). */
    concurrency: num(process.env.AI_AGENT_CONCURRENCY, 1),
    contextTokens: num(process.env.AI_AGENT_CONTEXT_TOKENS, 8192),
  },
  repoRoot,
};
