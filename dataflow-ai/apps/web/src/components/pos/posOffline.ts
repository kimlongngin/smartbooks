/**
 * POS offline support: know when the internet is gone, keep the catalog on this device, and queue sales rung up
 * with no internet so they are sent (same idempotency key, so never twice) when the connection comes back.
 */
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { ApiError, authHeaders } from '@/lib/api';

// ── online / offline ───────────────────────────────────────────────────────────────────────────────────────────

let reachable = typeof navigator === 'undefined' ? true : navigator.onLine;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const setReachable = (v: boolean) => {
  if (v === reachable) return;
  reachable = v;
  emit();
};

/** A failed fetch (no connection) or the proxy saying the server cannot be reached. */
export function isNetworkError(e: unknown): boolean {
  if (e instanceof TypeError) return true;
  if (e instanceof ApiError) return e.status === 0 || e.status === 502 || e.status === 503 || e.status === 504;
  return false;
}

/** Tell the detector a request failed for network reasons (or worked), so the light changes at once. */
export function reportNetwork(ok: boolean) {
  setReachable(ok);
}

async function ping(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return false;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 5000);
    const r = await fetch('/api/v1/health', { cache: 'no-store', signal: ctl.signal });
    clearTimeout(t);
    return r.status < 500;
  } catch {
    return false;
  }
}

let started = false;
function start() {
  if (started || typeof window === 'undefined') return;
  started = true;
  window.addEventListener('online', () => void ping().then(setReachable));
  window.addEventListener('offline', () => setReachable(false));
  // A heartbeat catches "connected to Wi-Fi but no internet", which the browser events miss.
  setInterval(() => {
    if (document.visibilityState === 'visible' || !reachable) void ping().then(setReachable);
  }, 15000);
}

export function useOnline(): boolean {
  start();
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => reachable,
    () => true,
  );
}

// ── catalog cache (products, categories, customers, warehouses, discount policy) ───────────────────────────────

const cacheKey = (companyId: string, name: string) => `autobooks.pos.cache.${companyId}.${name}`;

export function saveCache<T>(companyId: string | undefined, name: string, data: T) {
  if (!companyId) return;
  try {
    localStorage.setItem(cacheKey(companyId, name), JSON.stringify({ at: Date.now(), data }));
  } catch {
    /* storage full: the live copy still works */
  }
}

export function loadCache<T>(companyId: string | undefined, name: string): { at: number; data: T } | null {
  if (!companyId) return null;
  try {
    const raw = localStorage.getItem(cacheKey(companyId, name));
    return raw ? (JSON.parse(raw) as { at: number; data: T }) : null;
  } catch {
    return null;
  }
}

/** Fetch, keep a copy on the device, and fall back to that copy when there is no internet. */
export async function cachedFetch<T>(companyId: string | undefined, name: string, fn: () => Promise<T>): Promise<T> {
  try {
    const data = await fn();
    reportNetwork(true);
    saveCache(companyId, name, data);
    return data;
  } catch (e) {
    if (isNetworkError(e)) {
      reportNetwork(false);
      const c = loadCache<T>(companyId, name);
      if (c) return c.data;
    }
    throw e;
  }
}

// ── offline sales queue ────────────────────────────────────────────────────────────────────────────────────────

export interface OfflineSale {
  /** The checkout idempotency key: the server makes one sale per key, however often it is sent. */
  id: string;
  companyId: string;
  createdAt: string;
  body: Record<string, unknown>;
  display: {
    number: string;
    customerName: string;
    total: number;
    totalKhr: number;
    items: Array<{ name: string; qty: number; price: number; total: number }>;
    payments: Array<{ method: string; amount: number }>;
    change: number;
  };
  status: 'WAITING' | 'SENDING' | 'FAILED' | 'SENT';
  error?: string;
  orderNumber?: string;
  sentAt?: string;
}

const queueKey = (companyId: string) => `autobooks.pos.offline.${companyId}`;
const queueListeners = new Set<() => void>();

export function readQueue(companyId: string | undefined): OfflineSale[] {
  if (!companyId) return [];
  try {
    return JSON.parse(localStorage.getItem(queueKey(companyId)) ?? '[]') as OfflineSale[];
  } catch {
    return [];
  }
}

function writeQueue(companyId: string, list: OfflineSale[]) {
  // Sent sales stay 2 days for the cashier's reference, then drop off.
  const keep = list.filter((s) => s.status !== 'SENT' || Date.now() - new Date(s.sentAt ?? s.createdAt).getTime() < 2 * 86400_000);
  localStorage.setItem(queueKey(companyId), JSON.stringify(keep));
  queueListeners.forEach((l) => l());
}

export function enqueueSale(sale: OfflineSale) {
  writeQueue(sale.companyId, [...readQueue(sale.companyId).filter((s) => s.id !== sale.id), sale]);
}

export function updateSale(companyId: string, id: string, patch: Partial<OfflineSale>) {
  writeQueue(
    companyId,
    readQueue(companyId).map((s) => (s.id === id ? { ...s, ...patch } : s)),
  );
}

export function removeSale(companyId: string, id: string) {
  writeQueue(
    companyId,
    readQueue(companyId).filter((s) => s.id !== id),
  );
}

/** A short receipt number for a sale made offline, e.g. OFF-1225-0931-07. */
export function offlineNumber(d = new Date()) {
  const p = (n: number) => String(n).padStart(2, '0');
  return `OFF-${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

let syncing = false;
/** Send every waiting sale of a company. Network trouble stops the run (retried later); a refusal marks the sale FAILED. */
export async function syncQueue(companyId: string): Promise<{ sent: number; failed: number }> {
  if (syncing) return { sent: 0, failed: 0 };
  syncing = true;
  let sent = 0;
  let failed = 0;
  try {
    for (const s of readQueue(companyId).filter((x) => x.status === 'WAITING' || x.status === 'SENDING')) {
      updateSale(companyId, s.id, { status: 'SENDING' });
      try {
        const res = await fetch('/api/v1/commerce/pos/checkout', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...authHeaders(), 'X-Company-Id': companyId },
          body: JSON.stringify(s.body),
        });
        const data = (await res.json().catch(() => ({}))) as { order?: { orderNumber?: string }; error?: string };
        if (res.ok) {
          updateSale(companyId, s.id, { status: 'SENT', orderNumber: data.order?.orderNumber, sentAt: new Date().toISOString(), error: undefined });
          sent++;
          reportNetwork(true);
        } else if (res.status >= 502 && res.status <= 504) {
          updateSale(companyId, s.id, { status: 'WAITING' });
          reportNetwork(false);
          break;
        } else {
          updateSale(companyId, s.id, { status: 'FAILED', error: data.error ?? `Refused (${res.status})` });
          failed++;
        }
      } catch {
        updateSale(companyId, s.id, { status: 'WAITING' });
        reportNetwork(false);
        break;
      }
    }
  } finally {
    syncing = false;
  }
  return { sent, failed };
}

/** The company's queue, live: re-renders when a sale is added, sent or fails. */
export function useOfflineQueue(companyId: string | undefined) {
  const [list, setList] = useState<OfflineSale[]>(() => readQueue(companyId));
  useEffect(() => {
    const on = () => setList(readQueue(companyId));
    on();
    queueListeners.add(on);
    const onStorage = (e: StorageEvent) => e.key === (companyId ? queueKey(companyId) : '') && on();
    window.addEventListener('storage', onStorage);
    return () => {
      queueListeners.delete(on);
      window.removeEventListener('storage', onStorage);
    };
  }, [companyId]);
  const retry = useCallback((id: string) => companyId && updateSale(companyId, id, { status: 'WAITING', error: undefined }), [companyId]);
  const discard = useCallback((id: string) => companyId && removeSale(companyId, id), [companyId]);
  return { list, waiting: list.filter((s) => s.status === 'WAITING' || s.status === 'SENDING').length, failed: list.filter((s) => s.status === 'FAILED').length, retry, discard };
}
