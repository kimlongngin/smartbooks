import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { config } from '../config';
import { logger } from './core';

/**
 * A local model in a long-running Python process, spoken to in JSON lines: started on first use, one request at a
 * time (one GPU), and stopped after a quiet spell so its memory goes back to the LLM and the other models.
 * The script prints {"ready": true} once loaded, then answers each {"id", ...} with {"id", "ok", ...}.
 */
export class PythonWorker {
  private child: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<void> | null = null;
  private idle: NodeJS.Timeout | null = null;
  private buffer = '';
  private jobs = new Map<string, { resolve: (v: Record<string, unknown>) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly name: string,
    private readonly args: () => string[],
    private readonly opts: { loadMs: number; requestMs: number; idleMs: number; env?: Record<string, string> },
  ) {}

  /** Sends one request; requests wait for each other. Rejects with the worker's error. */
  request(payload: Record<string, unknown>, timeoutMs = this.opts.requestMs): Promise<Record<string, unknown>> {
    const job = this.queue.then(async () => {
      await this.start();
      const id = randomUUID();
      try {
        return await new Promise<Record<string, unknown>>((resolve, reject) => {
          const timer = setTimeout(() => {
            this.jobs.delete(id);
            reject(new Error(`${this.name} took too long`));
          }, timeoutMs);
          this.jobs.set(id, { resolve, reject, timer });
          this.child!.stdin.write(`${JSON.stringify({ ...payload, id })}\n`);
        });
      } finally {
        this.touch();
      }
    });
    this.queue = job.catch(() => null);
    return job;
  }

  stop() {
    this.child?.kill('SIGTERM');
    this.child = null;
    this.ready = null;
  }

  private touch() {
    if (this.idle) clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (!this.jobs.size && this.child) {
        logger.info(`[${this.name}] unloading idle worker`);
        this.stop();
      }
    }, this.opts.idleMs);
    this.idle.unref();
  }

  private start(): Promise<void> {
    this.touch();
    if (this.child && this.ready) return this.ready;
    const child = spawn(config.meetings.python, this.args(), {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', PYTORCH_ENABLE_MPS_FALLBACK: '1', TOKENIZERS_PARALLELISM: 'false', ...this.opts.env },
    });
    this.child = child;
    this.buffer = '';
    child.stdin.on('error', () => {}); // a write to a worker that just died: its jobs are rejected on exit
    const ready = new Promise<void>((res, rej) => {
      const loading = setTimeout(() => rej(new Error(`${this.name} took too long to load`)), this.opts.loadMs);
      child.stdout.on('data', (chunk: Buffer) => {
        this.buffer += chunk.toString();
        let nl: number;
        while ((nl = this.buffer.indexOf('\n')) >= 0) {
          const line = this.buffer.slice(0, nl).trim();
          this.buffer = this.buffer.slice(nl + 1);
          if (!line.startsWith('{')) continue;
          try {
            const msg = JSON.parse(line) as Record<string, unknown> & { ready?: boolean; id?: string; ok?: boolean; error?: string };
            if (msg.ready) {
              clearTimeout(loading);
              res();
            } else if (msg.id && this.jobs.has(msg.id)) {
              const job = this.jobs.get(msg.id)!;
              this.jobs.delete(msg.id);
              clearTimeout(job.timer);
              if (msg.ok) job.resolve(msg);
              else job.reject(new Error(msg.error || `${this.name} failed`));
            }
          } catch {
            /* a log line */
          }
        }
      });
      child.stderr.on('data', (d: Buffer) => {
        const s = d.toString();
        if (/Error|Traceback/.test(s)) logger.warn({ msg: s.trim().slice(-300) }, `[${this.name}]`);
      });
      child.on('exit', (code) => {
        clearTimeout(loading);
        if (this.child === child) {
          this.child = null;
          this.ready = null;
        }
        rej(new Error(`${this.name} stopped (${code})`));
        for (const [, job] of this.jobs) {
          clearTimeout(job.timer);
          job.reject(new Error(`${this.name} stopped`));
        }
        this.jobs.clear();
      });
    });
    ready.catch(() => this.stop());
    this.ready = ready;
    return ready;
  }
}
