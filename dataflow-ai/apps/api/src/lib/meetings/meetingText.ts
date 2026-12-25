import { z } from 'zod';

/**
 * Meeting transcripts (ported from VideoLab's Live Meeting): input schemas, line edits, translation quality gates
 * and the TXT / bilingual SRT exports. Storage is PostgreSQL (meeting_folders, meetings, meeting_transcripts),
 * always scoped to one company.
 */

/** Names and places end up in SRT/TXT files: one line, no control characters. */
const oneLine = (max: number) =>
  z
    .string()
    // eslint-disable-next-line no-control-regex -- removing control characters is the point
    .transform((s) => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim())
    .pipe(z.string().max(max));
export const speakerName = oneLine(60).pipe(z.string().min(1));
/** As entered in the browser (local wall-clock time), e.g. 2026-12-03T09:30. */
export const localTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, 'Use a date and time');
const meetingTitle = oneLine(200).pipe(z.string().min(1, 'Give the meeting a name'));
const place = oneLine(200);
const participants = z
  .array(speakerName)
  .max(40)
  .transform((names) => names.filter((n, i) => names.findIndex((m) => m.toLowerCase() === n.toLowerCase()) === i));
export const folderName = oneLine(120).pipe(z.string().min(1, 'Give the folder a name'));
export const transcriptTitle = oneLine(120).pipe(z.string().min(1, 'Give the transcript a name'));

export const meetingDetailsSchema = z.object({
  title: meetingTitle,
  startedAt: localTime,
  location: place.default(''),
  participants: participants.default([]),
});
export type MeetingDetails = z.infer<typeof meetingDetailsSchema>;

/** Only the fields sent are changed, so moving a meeting does not clear its details. */
export const meetingUpdateSchema = z
  .object({
    title: meetingTitle.optional(),
    startedAt: localTime.optional(),
    location: place.optional(),
    participants: participants.optional(),
    /** null moves the meeting out of every folder. */
    folderId: z.string().uuid().nullable().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');

export const folderCreateSchema = z.object({ parentId: z.string().uuid().nullable().default(null), name: folderName });
export const folderUpdateSchema = z
  .object({ name: folderName.optional(), parentId: z.string().uuid().nullable().optional() })
  .refine((v) => v.name !== undefined || v.parentId !== undefined, 'Nothing to change');

export const transcriptStartSchema = z.object({ title: transcriptTitle.optional(), startedAt: localTime });
export const transcriptUpdateSchema = z
  .object({ title: transcriptTitle.optional(), startedAt: localTime.optional() })
  .refine((v) => v.title !== undefined || v.startedAt !== undefined, 'Nothing to change');

export const lineEditSchema = z
  .object({
    /** "" clears the speaker. */
    speaker: z.union([speakerName, z.literal('')]).optional(),
    /** What was said, in the language it was said in. */
    text: z.string().trim().min(1).max(2000).optional(),
    /** The other language ("" clears it). */
    translation: z.string().trim().max(2000).optional(),
  })
  .refine((v) => v.speaker !== undefined || v.text !== undefined || v.translation !== undefined, 'Nothing to change');
export type LineEdit = z.infer<typeof lineEditSchema>;

/** What people speak in a recording: English, Khmer, or both (decided per sentence). */
export type SpokenLanguage = 'en' | 'km' | 'auto';

export interface MeetingLine {
  index: number;
  start: number;
  end: number;
  /** The language this sentence was spoken in. */
  language: 'en' | 'km';
  text: string;
  /** The sentence in the other language (English ↔ Khmer). */
  translation: string;
  /** translating | done | rejected | off */
  translationStatus: string;
  translationNote?: string;
  speaker: string;
  /** Changed by hand after the machine wrote it. */
  edited?: boolean;
}

export function applyLineEdit(line: MeetingLine, edit: LineEdit) {
  if (edit.speaker !== undefined) line.speaker = edit.speaker;
  if (edit.text !== undefined && edit.text !== line.text) {
    line.text = edit.text;
    line.edited = true;
  }
  if (edit.translation !== undefined && edit.translation !== line.translation) {
    line.translation = edit.translation;
    line.translationStatus = edit.translation ? 'done' : line.translationStatus === 'translating' ? 'translating' : 'off';
    delete line.translationNote;
    line.edited = true;
  }
  return line;
}

/** Lines read back from the database (JSON): anything malformed is dropped rather than trusted. */
export function asLines(value: unknown): MeetingLine[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((l): l is Record<string, unknown> => !!l && typeof l === 'object')
    .map((l) => {
      const line: MeetingLine = {
        index: Number(l.index) || 0,
        start: Number(l.start) || 0,
        end: Number(l.end) || 0,
        language: l.language === 'km' ? 'km' : 'en',
        text: String(l.text ?? ''),
        translation: String(l.translation ?? ''),
        translationStatus: String(l.translationStatus ?? 'off'),
        speaker: String(l.speaker ?? ''),
      };
      if (l.translationNote) line.translationNote = String(l.translationNote);
      if (l.edited) line.edited = true;
      return line;
    });
}
export const asNames = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

// ───────── Translation quality gates (machine drafts that must not be shown as a translation) ─────────

/** A 1–5-word phrase said 3+ times that makes up half the text ("I don't know. I don't know. …"). */
export function phraseLoop(text: string) {
  const words = text.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(Boolean);
  if (words.length < 6) return false;
  for (let n = 1; n <= 5; n++) {
    const counts = new Map<string, number>();
    for (let i = 0; i + n <= words.length; i++) {
      const key = words.slice(i, i + n).join(' ');
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const top = Math.max(...counts.values());
    // Single words must repeat more: English reuses "the", "a", "to".
    if (top >= (n === 1 ? 5 : 3) && (top * n) / words.length >= 0.5) return true;
  }
  return false;
}

/**
 * A Khmer draft of an English sentence that must not be shown. NLLB was trained on web text and, on unclear input,
 * sometimes emits web boilerplate, Cambodian names the speaker never said, or loops.
 */
export function khmerDraftProblem(source: string, khmer: string): string | null {
  const text = khmer.trim();
  if (!text) return 'empty';
  if (/អត្ថបទ\s*(មុន|ក្រោយ|បន្ទាប់)|ចុច\s*(ទីនេះ|អាន)|https?:|www\.|\.com\b|Facebook|YouTube/i.test(text)) return 'web boilerplate';
  const sourceMentionsCambodia = /Cambodia|Khmer|Phnom\s*Penh|Siem\s*Reap|Angkor|Hun\s*Sen|Samdech|Techo/i.test(source);
  if (!sourceMentionsCambodia && /ខ្មែរ|កម្ពុជា|សម្ដេច|សម្តេច|តេជោ|ហ៊ុន\s*សែន|ភ្នំពេញ/.test(text)) return 'Cambodian name not in the source';
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length >= 6) {
    const counts = new Map<string, number>();
    for (const w of words) counts.set(w, (counts.get(w) ?? 0) + 1);
    const top = Math.max(...counts.values());
    const stutter = words.some((w, i) => i >= 2 && w === words[i - 1] && w === words[i - 2]);
    if (stutter || top / words.length > 0.25) return 'repetition loop';
  }
  const sourceWords = source.split(/\s+/).filter(Boolean).length;
  if (sourceWords && words.length > Math.max(12, sourceWords * 3)) return 'much longer than the source';
  return null;
}

/** An English draft of a Khmer sentence that must not be shown. */
export function englishDraftProblem(english: string): string | null {
  const text = english.trim();
  if (!text) return 'empty';
  const letters = text.replace(/[\s\p{P}\p{N}]/gu, '');
  const khmer = (letters.match(/[ក-៿]/g) ?? []).length;
  if (letters && khmer / [...letters].length > 0.3) return 'not translated';
  if (phraseLoop(text)) return 'repetition loop';
  return null;
}

// ───────── Exports ─────────

/**
 * NLLB puts a space between every Khmer word; written Khmer does not. Spaces between two Khmer characters are
 * removed for reading (text file). The SRT keeps them because subtitle players only wrap lines at spaces.
 */
export const readableKhmer = (text: string) => text.replace(/([ក-៿᧠-᧿])\s+(?=[ក-៿᧠-᧿])/g, '$1');

const stamp = (seconds: number, comma = false) => {
  const ms = Math.round(seconds * 1000);
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  const base = `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)}`;
  return comma ? `${base},${p(ms % 1000, 3)}` : base;
};

type TextLine = Pick<MeetingLine, 'start' | 'end' | 'text' | 'translation'> & { speaker?: string };
type Part = { title: string; startedAt: string };

const detailsHeader = (d: MeetingDetails) =>
  [
    `Meeting: ${d.title}`,
    `Date: ${d.startedAt.replace('T', ' ')}`,
    d.location ? `Location: ${d.location}` : '',
    d.participants.length ? `Participants: ${d.participants.join(', ')}` : '',
  ]
    .filter(Boolean)
    .join('\n');

const textLines = (lines: TextLine[]) =>
  lines
    .map(
      (l) =>
        `[${stamp(l.start)}] ${l.speaker ? `${l.speaker}: ` : ''}${readableKhmer(l.text)}${l.translation ? `\n           ${readableKhmer(l.translation)}` : ''}`,
    )
    .join('\n');

/** One recording as text, with the meeting's details (and the recording's name) on top. */
export function transcriptText(lines: TextLine[], details: MeetingDetails, part: Part) {
  return `${detailsHeader(details)}\nTranscript: ${part.title} (${part.startedAt.replace('T', ' ')})\n\n${textLines(lines)}\n`;
}

/** Every recording of a meeting in one text file, in order. */
export function meetingText(details: MeetingDetails, transcripts: (Part & { lines: TextLine[] })[]) {
  return (
    `${detailsHeader(details)}\n` +
    transcripts
      .map((t) => `\n== ${t.title} · ${t.startedAt.replace('T', ' ')} ==\n` + (t.lines.length ? textLines(t.lines) : '(nothing was said)') + '\n')
      .join('')
  );
}

/** Bilingual SRT: what was said, then its translation, under each timestamp. */
export function transcriptSrt(lines: TextLine[]) {
  return (
    lines
      .map(
        (l, i) =>
          `${i + 1}\n${stamp(l.start, true)} --> ${stamp(l.end, true)}\n${l.speaker ? `${l.speaker}: ` : ''}${l.text}${l.translation ? `\n${l.translation}` : ''}`,
      )
      .join('\n\n') + '\n'
  );
}

/** A file name from the meeting (and recording) name, safe on every OS. */
export const transcriptFileName = (m: { title: string; startedAt: string }, ext: string, part?: { title: string }) =>
  `${
    `${m.startedAt.slice(0, 10)} ${m.title}${part ? ` - ${part.title}` : ''}`
      .replace(/[^\p{L}\p{N}\p{M} ._-]+/gu, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 100) || 'meeting'
  }.${ext}`;

/** "Part N" after the highest number used (or the count, if higher). */
export function nextPartTitle(existing: { title: string }[]) {
  const used = existing.map((t) => Number(/^Part (\d+)$/.exec(t.title)?.[1] ?? 0));
  return `Part ${Math.max(existing.length, ...used) + 1}`;
}

// ───────── Importing subtitle files (SRT / WebVTT) ─────────

const khmerShare = (text: string) => {
  const letters = [...text].filter((c) => /[\p{L}\p{M}]/u.test(c));
  return letters.length ? letters.filter((c) => /[ក-៿᧠-᧿]/.test(c)).length / letters.length : 0;
};
const isKhmer = (text: string) => khmerShare(text) >= 0.5;
const SUBTITLE_TIME = /(?:(\d{1,2}):)?(\d{1,2}):(\d{2})[,.](\d{1,3})/;
const toSeconds = (m: RegExpMatchArray) => Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number(m[4].padEnd(3, '0')) / 1000;

export class SubtitleError extends Error {}

/**
 * Reads an SRT (or WebVTT) file into transcript lines. A cue with lines in both scripts becomes text + translation
 * (as AutoBooks's bilingual SRT writes them); "Name: text" or a VTT <v Name> tag on the first line becomes the speaker.
 */
export function parseSubtitles(raw: string, maxLines = 5000): { lines: MeetingLine[]; language: SpokenLanguage; translated: boolean } {
  const text = raw.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
  const blocks = text.split(/\n{2,}/);
  const lines: MeetingLine[] = [];
  for (const block of blocks) {
    const rows = block.split('\n').map((r) => r.trim()).filter(Boolean);
    const timingAt = rows.findIndex((r) => r.includes('-->'));
    if (timingAt < 0) continue; // WEBVTT header, NOTE, STYLE, index-only garbage
    const [from, to] = rows[timingAt].split('-->');
    const a = from.match(SUBTITLE_TIME);
    const b = to?.match(SUBTITLE_TIME);
    if (!a || !b) throw new SubtitleError(`Cannot read the time "${rows[timingAt]}"`);
    let speaker = '';
    let body = rows.slice(timingAt + 1);
    const voice = body[0]?.match(/^<v(?:\.[^ >]*)?\s+([^>]{1,60})>/i);
    if (voice) speaker = voice[1].trim();
    // Formatting tags (<i>, <b>, <font>, <v …>, {\an8}) are not part of what was said.
    body = body.map((r) => r.replace(/<[^>]{0,200}>/g, '').replace(/\{\\[^}]{0,40}\}/g, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
    if (!body.length) continue;
    const named = body[0].match(/^([^:：\d]{1,40}?)\s*[:：]\s+(.+)$/);
    if (!speaker && named && named[1].trim().split(/\s+/).length <= 4 && !/https?$/i.test(named[1])) {
      speaker = named[1].trim();
      body[0] = named[2];
    }
    const first = isKhmer(body[0]);
    const spoken = body.filter((r) => isKhmer(r) === first);
    const other = body.filter((r) => isKhmer(r) !== first);
    const line: MeetingLine = {
      index: lines.length + 1,
      start: Math.round(toSeconds(a) * 100) / 100,
      end: Math.round(Math.max(toSeconds(b), toSeconds(a)) * 100) / 100,
      language: first ? 'km' : 'en',
      text: spoken.join(' ').slice(0, 2000),
      translation: other.join(' ').slice(0, 2000),
      translationStatus: other.length ? 'done' : 'off',
      speaker: speaker.replace(/\s+/g, ' ').slice(0, 60),
    };
    lines.push(line);
    if (lines.length > maxLines) throw new SubtitleError(`The file has more than ${maxLines} subtitles`);
  }
  if (!lines.length) throw new SubtitleError('No subtitles found. Upload an .srt or .vtt file with timed lines.');
  lines.sort((x, y) => x.start - y.start).forEach((l, i) => (l.index = i + 1));
  const languages = new Set(lines.map((l) => l.language));
  return { lines, language: languages.size > 1 ? 'auto' : lines[0].language, translated: lines.some((l) => l.translation) };
}
