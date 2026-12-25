import { Worker } from 'node:worker_threads';
import type { ExtractedSheet, SheetSummary } from '@dataflow/etl-engine';
import type { SheetOps } from './sheetWorker';
import { HttpError } from './core';

/**
 * Spreadsheet work (parse, extract, profile, rule preview) runs in one long-lived worker thread
 * that also holds the parsed-workbook cache (see sheetWorker.ts). The API event loop never blocks
 * on a large file, and a file that exhausts the thread's memory limit fails that request with 413
 * instead of crashing the API process. The thread is restarted on the next call.
 *
 * SHEET_WORKER_MAX_MB   heap limit of the thread (default 3072)
 * SHEET_TASK_TIMEOUT_MS a task running longer than this restarts the thread (default 180000)
 */
const envNumber = (v: string | undefined, fallback: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : fallback);
const MAX_MB = envNumber(process.env.SHEET_WORKER_MAX_MB, 3072);
const TIMEOUT_MS = envNumber(process.env.SHEET_TASK_TIMEOUT_MS, 180000);

type Pending = { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };
let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

function failAll(err: Error) {
  for (const p of pending.values()) {
    clearTimeout(p.timer);
    p.reject(err);
  }
  pending.clear();
}

function getWorker(): Worker {
  if (worker) return worker;
  // The .mjs entry registers tsx inside the thread, then loads sheetWorker.ts.
  const w = new Worker(new URL('./sheetWorker.boot.mjs', import.meta.url), {
    // Node flags pass through except those workers reject, such as --env-file.
    execArgv: process.execArgv.filter((a) => !a.startsWith('--env-file') && !a.startsWith('--watch')),
    resourceLimits: { maxOldGenerationSizeMb: MAX_MB },
  });
  w.on('message', (m: { id: number; ok: boolean; result?: unknown; error?: string }) => {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    clearTimeout(p.timer);
    if (m.ok) p.resolve(m.result);
    else p.reject(new Error(m.error));
  });
  w.on('error', (e: Error & { code?: string }) => {
    if (worker === w) worker = null;
    failAll(
      e.code === 'ERR_WORKER_OUT_OF_MEMORY'
        ? new HttpError(413, 'This file is too large to process. Split it into smaller files or sheets and try again.')
        : e,
    );
  });
  w.on('exit', (code) => {
    if (worker === w) worker = null;
    if (pending.size) failAll(new HttpError(503, `Spreadsheet processor stopped (exit ${code}). Please try again.`));
  });
  w.unref();
  worker = w;
  return w;
}

function run<K extends keyof SheetOps>(op: K, args: Parameters<SheetOps[K]>[0]): Promise<Awaited<ReturnType<SheetOps[K]>>> {
  const w = getWorker();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      // A stuck parse would block every later request in the queue: restart the thread.
      pending.delete(id);
      reject(new HttpError(503, 'Reading the spreadsheet took too long. Split it into smaller files or sheets and try again.'));
      if (worker === w) worker = null;
      void w.terminate();
    }, TIMEOUT_MS);
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
    w.postMessage({ id, op, args });
  });
}

export function getSummary(fileId: string, path: string, ext: string, maxRows: number): Promise<SheetSummary[]> {
  return run('summary', { key: fileId, path, ext, maxRows });
}

/** Extracted rows cross to the main thread: pass `limit` unless every row is needed. */
export function getSheet(fileId: string, path: string, ext: string, maxRows: number, sheet: string, headerRow?: number, limit?: number): Promise<ExtractedSheet> {
  return run('extract', { key: fileId, path, ext, maxRows, sheet, headerRow, limit });
}

export function previewSheet(fileId: string, path: string, ext: string, maxRows: number, sheet: string, headerRow: number | undefined, limit: number) {
  return run('preview', { key: fileId, path, ext, maxRows, sheet, headerRow, limit });
}

export function analyzeSheet(fileId: string, path: string, ext: string, maxRows: number, sheet: string, headerRow?: number, always = false) {
  return run('analyze', { key: fileId, path, ext, maxRows, sheet, headerRow, always });
}

export function previewRules(fileId: string, path: string, ext: string, maxRows: number, args: Omit<Parameters<SheetOps['rulePreview']>[0], 'key' | 'path' | 'ext' | 'maxRows'>) {
  return run('rulePreview', { key: fileId, path, ext, maxRows, ...args });
}

export function evictWorkbook(fileId: string): Promise<null> {
  return run('evict', { key: fileId });
}
