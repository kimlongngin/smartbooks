import type { Cell } from './parse';
import { excelSerialToIso } from './parse';

export const NULL_TOKENS = new Set(['', 'null', 'n/a', 'na', 'none', '-', '--', '#n/a']);

export function isNullLike(v: Cell): boolean {
  if (v === null || v === undefined) return true;
  if (typeof v === 'string') return NULL_TOKENS.has(v.trim().toLowerCase());
  return false;
}

/** Plain, unformatted decimal numeral — converting it to a number is lossless. */
export const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

export interface ParsedNumber {
  value: number;
  /** true when the source had currency symbols, thousands separators, %, or parentheses */
  formatted: boolean;
}

export function parseNumber(v: Cell): ParsedNumber | null {
  if (typeof v === 'number') return Number.isFinite(v) ? { value: v, formatted: false } : null;
  if (typeof v !== 'string') return null;
  let s = v.trim();
  if (s === '') return null;
  if (PLAIN_NUMBER.test(s)) return { value: Number(s), formatted: false };
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1).trim();
  }
  if (s.startsWith('-')) {
    neg = !neg;
    s = s.slice(1).trim();
  } else if (s.startsWith('+')) s = s.slice(1).trim();
  s = s.replace(/^[$€£¥]\s?/, '');
  let percent = false;
  if (s.endsWith('%')) {
    percent = true;
    s = s.slice(0, -1).trim();
  }
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) s = s.replace(/,/g, '');
  if (!/^\d*\.?\d+$/.test(s)) return null;
  let n = Number(s);
  if (!Number.isFinite(n)) return null;
  if (percent) n = n / 100;
  if (neg) n = -n;
  return { value: n, formatted: true };
}

export type DateFormat = 'iso' | 'excel_serial' | 'mdy' | 'dmy' | 'ambiguous_slash';

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/;
const SLASH_DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/;

function validYmd(y: number, m: number, d: number) {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function detectDateFormat(v: Cell, allowSerial: boolean): DateFormat | null {
  if (typeof v === 'number') return allowSerial && v >= 20000 && v <= 80000 ? 'excel_serial' : null;
  if (typeof v !== 'string') return null;
  const s = v.trim();
  const iso = ISO_DATE.exec(s);
  if (iso) return validYmd(+iso[1], +iso[2], +iso[3]) ? 'iso' : null;
  const sl = SLASH_DATE.exec(s);
  if (sl) {
    const a = +sl[1];
    const b = +sl[2];
    const y = +sl[3];
    if (a > 12 && validYmd(y, b, a)) return 'dmy';
    if (b > 12 && validYmd(y, a, b)) return 'mdy';
    if (validYmd(y, a, b) || validYmd(y, b, a)) return 'ambiguous_slash';
    return null;
  }
  if (allowSerial && PLAIN_NUMBER.test(s)) {
    const n = Number(s);
    if (n >= 20000 && n <= 80000) return 'excel_serial';
  }
  return null;
}

/** Converts a value to ISO 'YYYY-MM-DD' using an explicit input format. Returns null if invalid. */
export function toIsoDate(v: Cell, format: 'auto' | 'excel_serial' | 'iso' | 'mdy' | 'dmy'): string | null {
  if (v === null) return null;
  if (typeof v === 'number') {
    if (format === 'auto' || format === 'excel_serial') return excelSerialToIso(v)?.slice(0, 10) ?? null;
    return null;
  }
  if (typeof v !== 'string') return null;
  const s = v.trim();
  const iso = ISO_DATE.exec(s);
  if (iso && (format === 'auto' || format === 'iso')) return validYmd(+iso[1], +iso[2], +iso[3]) ? s.slice(0, 10) : null;
  const sl = SLASH_DATE.exec(s);
  if (sl) {
    const a = +sl[1];
    const b = +sl[2];
    const y = +sl[3];
    let fmt = format;
    if (fmt === 'auto') fmt = a > 12 ? 'dmy' : 'mdy';
    if (fmt === 'mdy' && validYmd(y, a, b)) return `${y}-${String(a).padStart(2, '0')}-${String(b).padStart(2, '0')}`;
    if (fmt === 'dmy' && validYmd(y, b, a)) return `${y}-${String(b).padStart(2, '0')}-${String(a).padStart(2, '0')}`;
    return null;
  }
  if ((format === 'auto' || format === 'excel_serial') && PLAIN_NUMBER.test(s)) {
    return excelSerialToIso(Number(s))?.slice(0, 10) ?? null;
  }
  return null;
}

export function parseBoolean(v: Cell): boolean | null {
  if (typeof v === 'boolean') return v;
  if (typeof v !== 'string') return null;
  const s = v.trim().toLowerCase();
  if (['true', 'yes', 'y'].includes(s)) return true;
  if (['false', 'no', 'n'].includes(s)) return false;
  return null;
}

/** snake_case identifier safe for JSON keys / display; never used as raw SQL. */
export function normalizeName(name: string): string {
  const n = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60);
  return n === '' ? 'column' : /^[0-9]/.test(n) ? `c_${n}` : n;
}

export function titleCase(s: string): string {
  return s.toLowerCase().replace(/(^|[\s\-/])([a-z])/g, (_m, p, c) => p + c.toUpperCase());
}
