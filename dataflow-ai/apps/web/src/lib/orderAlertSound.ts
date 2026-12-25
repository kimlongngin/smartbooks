/**
 * The "new order" alert: a recorded chime + Khmer + English clip (the browser's voices only as a fallback).
 * On or off per browser. Browsers only play sound after the person has clicked somewhere on the page once.
 */
const KEY = 'nexora_order_sound';
export const ORDER_SOUND_EVENT = 'nexora:order-sound';

export const orderSoundOn = () => {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
};

export function setOrderSoundOn(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? 'on' : 'off');
  } catch {
    /* private mode */
  }
  window.dispatchEvent(new Event(ORDER_SOUND_EVENT));
}

export type OrderAlertKind = 'ORDER' | 'TABLE' | 'AI';

/** /me/nav-counts → orders: what the red badges count (see orderAttention on the server). */
export interface OrderAttention {
  online: number;
  ai: number;
  table: number;
  quotes: number;
  orders: number;
  total: number;
  latest: { at: string; kind: OrderAlertKind; table: string | null; round: number | null; orderNumber: string } | null;
}

function speak(kind: OrderAlertKind, table?: string | null, round?: number | null) {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  const synth = window.speechSynthesis;
  const voices = synth.getVoices();
  const km = voices.find((v) => v.lang.toLowerCase().startsWith('km'));
  const en = voices.find((v) => /^en[-_]/i.test(v.lang) && /samantha|google us|aria|jenny|zira/i.test(v.name)) ?? voices.find((v) => /^en[-_]/i.test(v.lang));
  const addOn = kind === 'TABLE' && (round ?? 1) > 1;
  const kmText =
    kind === 'TABLE'
      ? `${addOn ? 'មានការកម្ម៉ង់បន្ថែម' : 'មានការកម្ម៉ង់ថ្មី'}ពីតុ ${table ?? ''}`
      : kind === 'AI'
        ? 'មានការបញ្ជាទិញថ្មី ពីការជជែក AI'
        : 'មានការបញ្ជាទិញថ្មី';
  const enText =
    kind === 'TABLE' ? `${addOn ? 'More food ordered' : 'New order'} from table ${table ?? ''}` : kind === 'AI' ? 'New order from the AI chat' : 'You have a new order';
  synth.cancel();
  if (km) {
    const u = new SpeechSynthesisUtterance(kmText);
    u.voice = km;
    u.lang = km.lang;
    synth.speak(u);
  }
  const u = new SpeechSynthesisUtterance(enText);
  if (en) u.voice = en;
  u.lang = en?.lang ?? 'en-US';
  synth.speak(u);
}

/** Recorded clips: chime, then the words in Khmer (Sreymom voice) and English (Ava voice). */
function clipFor(kind: OrderAlertKind, round?: number | null) {
  if (kind === 'TABLE') return (round ?? 1) > 1 ? '/sounds/new-table-addon.m4a' : '/sounds/new-table-order.m4a';
  return kind === 'AI' ? '/sounds/new-ai-order.m4a' : '/sounds/new-order.m4a';
}

/** After a table clip, the browser's own voice says which table (the clip cannot know it). */
function sayTable(table?: string | null) {
  if (!table || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  const u = new SpeechSynthesisUtterance(`Table ${table}`);
  u.lang = 'en-US';
  window.speechSynthesis.speak(u);
}

export function playOrderAlert(kind: OrderAlertKind, table?: string | null, round?: number | null) {
  const audio = new Audio(clipFor(kind, round));
  audio.volume = 1;
  audio.onended = () => kind === 'TABLE' && sayTable(table);
  // Clip missing or blocked: fall back to the browser's voices.
  audio.play().catch(() => speak(kind, table, round));
}
