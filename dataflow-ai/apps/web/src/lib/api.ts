/** Thin fetch wrapper: same-origin cookies, CSRF header, typed errors. */
/** Plan upgrade errors carry the message in both languages: show the one the user reads. */
function localMessage(message: string, details: unknown): string {
  const d = details as { messageEn?: unknown; messageKm?: unknown } | null | undefined;
  if (!d || typeof d !== 'object' || typeof d.messageEn !== 'string') return message;
  let lang = 'en';
  try {
    lang = window.localStorage.getItem('nexora-lang') ?? 'en';
  } catch {
    /* no storage */
  }
  return lang === 'km' && typeof d.messageKm === 'string' ? d.messageKm : d.messageEn;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
    public issues?: { path: string; message: string }[],
  ) {
    super(localMessage(message, details));
  }
  /** The plan does not allow this; Billing & Plan can fix it. */
  get upgradeRequired(): boolean {
    return Boolean((this.details as { upgrade?: unknown } | null | undefined)?.upgrade);
  }
}

function readCookie(name: string): string | null {
  const m = document.cookie.match(new RegExp(`(?:^|; )${name.replace(/[.$?*|{}()[\]\\/+^]/g, '\\$&')}=([^;]*)`));
  return m ? decodeURIComponent(m[1]) : null;
}

let csrfToken: string | null = null;
export function setCsrfToken(t: string | null) {
  csrfToken = t;
}
let activeCompanyId: string | null = null;
export function setActiveCompanyId(id: string | null) {
  activeCompanyId = id;
}
export function getActiveCompanyId(): string | null {
  return activeCompanyId;
}
let onUnauthorized: (() => void) | null = null;
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | undefined | null>;
  form?: FormData;
  signal?: AbortSignal;
}

export function buildUrl(path: string, query?: RequestOptions['query']) {
  const url = new URL(`/api/v1${path}`, window.location.origin);
  if (query) for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  return url.pathname + url.search;
}

export async function api<T = unknown>(path: string, opts: RequestOptions = {}): Promise<T> {
  const method = opts.method ?? (opts.body !== undefined || opts.form ? 'POST' : 'GET');
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (activeCompanyId) headers['X-Company-Id'] = activeCompanyId;
  if (method !== 'GET') {
    const t = csrfToken ?? readCookie('df_csrf');
    if (t) headers['X-CSRF-Token'] = t;
  }
  if (opts.body !== undefined && !opts.form) headers['Content-Type'] = 'application/json';
  const res = await fetch(buildUrl(path, opts.query), {
    method,
    headers,
    credentials: 'same-origin',
    body: opts.form ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    signal: opts.signal,
  });
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/')) onUnauthorized?.();
    throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`, data?.details, data?.issues);
  }
  return data as T;
}

/** Upload with progress (XHR, since fetch has no upload progress events). */
export function uploadFile<T>(path: string, file: File, onProgress?: (pct: number) => void, fields?: Record<string, string>): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/v1${path}`);
    xhr.withCredentials = true;
    const t = csrfToken ?? readCookie('df_csrf');
    if (t) xhr.setRequestHeader('X-CSRF-Token', t);
    if (activeCompanyId) xhr.setRequestHeader('X-Company-Id', activeCompanyId);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      let data: any = null;
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* ignore */
      }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as T);
      else reject(new ApiError(xhr.status, data?.error ?? `Upload failed (${xhr.status})`, data?.details));
    };
    xhr.onerror = () => reject(new ApiError(0, 'Network error during upload'));
    const form = new FormData();
    // Fields first: the server reads them before the (possibly large) file.
    for (const [k, v] of Object.entries(fields ?? {})) form.append(k, v);
    form.append('file', file);
    xhr.send(form);
  });
}

/** CSRF + active-company headers for callers that must use fetch directly (e.g. streaming binary bodies). */
export function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const t = csrfToken ?? readCookie('df_csrf');
  if (t) headers['X-CSRF-Token'] = t;
  if (activeCompanyId) headers['X-Company-Id'] = activeCompanyId;
  return headers;
}

/** Triggers a browser download of an authorized API resource (cookie-authenticated GET). */
export function downloadUrl(path: string, query?: RequestOptions['query']) {
  const q = activeCompanyId && !query?.companyId ? { ...query, companyId: activeCompanyId } : query;
  const a = document.createElement('a');
  a.href = buildUrl(path, q);
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.issues?.length) return `${e.message}: ${e.issues.map((i) => `${i.path} ${i.message}`).join('; ')}`;
    if (Array.isArray(e.details)) return `${e.message}: ${(e.details as string[]).join('; ')}`;
    return e.message;
  }
  return e instanceof Error ? e.message : String(e);
}
