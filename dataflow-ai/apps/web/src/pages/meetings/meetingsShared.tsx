import { useEffect, useState, type CSSProperties } from 'react';
import { Icon } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';

/** Shared pieces of Meetings: types, API helpers, details fields, speakers and transcript lines. */

export type Direction = 'en' | 'km' | 'auto';
export interface MeetingStatus {
  whisperReady: boolean;
  khmerWhisperReady: boolean;
  translationReady: boolean;
  pythonReady: boolean;
  ffmpegReady: boolean;
  maxUploadMb: number;
  serverBusy: boolean;
  activeSessionId: string | null;
  activeSource: 'live' | 'file' | null;
  activeProgress: Progress | null;
  activeMeetingId: string | null;
  activeTranscriptId: string | null;
  canApprove: boolean;
}
export interface Details {
  title: string;
  /** Local date and time as typed, e.g. 2026-12-03T09:30. */
  startedAt: string;
  location: string;
  participants: string[];
}
export interface Line {
  index: number;
  start: number;
  end: number;
  text: string;
  /** The language this sentence was spoken in. */
  language: 'en' | 'km';
  translation: string;
  translationStatus: 'translating' | 'done' | 'rejected' | 'off';
  translationNote?: string;
  speaker: string;
  edited?: boolean;
}
export interface Session {
  id: string;
  status: 'loading' | 'listening' | 'stopping' | 'stopped' | 'error';
  message: string;
  device: string;
  loadSeconds: number;
  translate: boolean;
  language: Direction;
  lines: Line[];
  partial: string;
  partialLanguage?: 'en' | 'km';
  hint?: string;
  stopReason: string;
  currentSpeaker: string;
  meetingId: string;
  transcriptId: string;
}
export interface Progress {
  doneSeconds: number;
  totalSeconds: number;
  percent: number | null;
}
export type TranscriptSource = 'LIVE' | 'AUDIO_UPLOAD' | 'SUBTITLE_IMPORT';
export interface Folder {
  id: string;
  parentId: string | null;
  name: string;
  createdById: string | null;
}
export interface TranscriptSummary {
  id: string;
  meetingId: string;
  title: string;
  startedAt: string;
  status: 'LIVE' | 'ENDED';
  language: Direction;
  translate: boolean;
  durationSeconds: number;
  lineCount: number;
  source: TranscriptSource;
  sourceFileName: string | null;
  createdById: string | null;
  createdByName: string | null;
}
export interface TranscriptRecord extends TranscriptSummary {
  lines: Line[];
  liveSessionId: string | null;
  /** Uploaded recordings while they are transcribed. */
  progress?: Progress | null;
}
export interface Meeting extends Details {
  id: string;
  folderId: string | null;
  status: 'LIVE' | 'ENDED';
  durationSeconds: number;
  transcripts: TranscriptSummary[];
  createdById: string | null;
  createdByName: string | null;
  updatedAt: string;
}
export interface Tree {
  folders: Folder[];
  meetings: Meeting[];
}
export interface Suggestions {
  speakers: string[];
  locations: string[];
  titles: string[];
}

/** What the main area shows. */
export type View =
  | { kind: 'folder'; id: string | null }
  | { kind: 'meeting'; id: string }
  | { kind: 'transcript'; meetingId: string; id: string }
  /** The setup form: a new meeting (in a folder) or another transcript of a meeting. */
  | { kind: 'record'; meetingId?: string; folderId: string | null }
  | { kind: 'live' }
  /** Upload a recording (audio/video) or a subtitle file (SRT/VTT), optionally into an existing meeting. */
  | { kind: 'upload'; meetingId?: string; folderId?: string | null };

/** Which sidebar page a view belongs to: /app/meetings, /app/meetings/live or /app/meetings/upload. */
export const pathForView = (v: View) =>
  v.kind === 'upload' ? '/app/meetings/upload' : v.kind === 'record' || v.kind === 'live' ? '/app/meetings/live' : '/app/meetings';
export const viewForSection = (section: string | undefined): View =>
  section === 'upload' ? { kind: 'upload' } : section === 'live' ? { kind: 'record', folderId: null } : { kind: 'folder', id: null };

export function useSourceLabel() {
  const { t } = useI18n();
  return (source: TranscriptSource, fileName?: string | null) =>
    source === 'AUDIO_UPLOAD'
      ? `${t('From recording', 'ពីការថតសំឡេង')}${fileName ? `: ${fileName}` : ''}`
      : source === 'SUBTITLE_IMPORT'
        ? `${t('Imported subtitles', 'ចំណងជើងរងដែលបាននាំចូល')}${fileName ? `: ${fileName}` : ''}`
        : t('Live recording', 'ការថតផ្ទាល់');
}
export const sourceIcon = (source: TranscriptSource) => (source === 'AUDIO_UPLOAD' ? 'audio_file' : source === 'SUBTITLE_IMPORT' ? 'subtitles' : 'mic');

export const stamp = (s: number) => {
  const h = Math.floor(s / 3600);
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const ss = String(Math.floor(s % 60)).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};
export const nowLocal = () => {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
export const when = (local: string) => local.replace('T', ' ');
export const minutes = (seconds: number) => (seconds < 60 ? `${seconds}s` : `${Math.round(seconds / 60)} min`);
/** NLLB spaces every Khmer word; written Khmer does not (the SRT keeps them for wrapping). */
export const readableKhmer = (text: string) => text.replace(/([ក-៿᧠-᧿])\s+(?=[ក-៿᧠-᧿])/g, '$1');
export const shown = (text: string, language: 'en' | 'km') => (language === 'km' ? readableKhmer(text) : text);
/** A steady colour per name so speakers are easy to tell apart. */
export const hue = (name: string) => [...name.toLowerCase()].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
export const speakerStyle = (name: string): CSSProperties =>
  name ? { backgroundColor: `hsl(${hue(name)} 85% 94%)`, color: `hsl(${hue(name)} 60% 28%)`, borderColor: `hsl(${hue(name)} 60% 80%)` } : {};
export const emptyDetails = (): Details => ({ title: '', startedAt: nowLocal(), location: '', participants: [] });

export function useDirectionLabel() {
  const { t } = useI18n();
  return (language: Direction) =>
    language === 'km' ? t('Khmer → English', 'ខ្មែរ → អង់គ្លេស') : language === 'auto' ? t('Both: English ↔ Khmer', 'ទាំងពីរ៖ អង់គ្លេស ↔ ខ្មែរ') : t('English → Khmer', 'អង់គ្លេស → ខ្មែរ');
}

export const transcriptUrl = (meetingId: string, transcriptId: string) => `/meetings/${meetingId}/transcripts/${transcriptId}`;
export const editTranscriptLine = (meetingId: string, transcriptId: string, index: number, body: LineEdit) =>
  api<Line>(`${transcriptUrl(meetingId, transcriptId)}/lines/${index}`, { method: 'PATCH', body });

/** Folders from the top down to `id`. */
export function folderPath(folders: Folder[], id: string | null) {
  const path: Folder[] = [];
  for (let at = id; at; ) {
    const folder = folders.find((f) => f.id === at);
    if (!folder || path.includes(folder)) break;
    path.unshift(folder);
    at = folder.parentId;
  }
  return path;
}
/** `id` and every folder inside it. */
export function folderAndBelow(folders: Folder[], id: string) {
  const ids = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const f of folders)
      if (f.parentId && ids.has(f.parentId) && !ids.has(f.id)) {
        ids.add(f.id);
        grew = true;
      }
  }
  return ids;
}

export const inputCls = 'h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:border-blue-400 focus:outline-none focus:ring-2 focus:ring-blue-100';
export const labelCls = 'flex flex-col gap-1 text-xs font-semibold text-slate-600';

/** A folder picker, indented like the tree. */
export function FolderSelect({ folders, value, onChange, exclude, label }: { folders: Folder[]; value: string | null; onChange: (id: string | null) => void; exclude?: Set<string>; label: string }) {
  const { t } = useI18n();
  const options: { id: string; name: string; depth: number }[] = [];
  const add = (parentId: string | null, depth: number) => {
    for (const f of folders.filter((f) => f.parentId === parentId && !exclude?.has(f.id)).sort((a, b) => a.name.localeCompare(b.name))) {
      options.push({ id: f.id, name: f.name, depth });
      add(f.id, depth + 1);
    }
  };
  add(null, 0);
  return (
    <label className={labelCls}>
      {label}
      <select className={inputCls} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">{t('— Top level (no folder)', '— កម្រិតខាងលើ (គ្មានថត)')}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {'  '.repeat(o.depth + 1)}
            {o.name}
          </option>
        ))}
      </select>
    </label>
  );
}

export function MeetingHeader({ details }: { details: Details | null }) {
  if (!details) return null;
  return (
    <div className="flex flex-col gap-1">
      <h2 className="text-lg font-bold text-slate-900">{details.title}</h2>
      <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-slate-500">
        <span className="inline-flex items-center gap-1">
          <Icon name="event" className="text-[16px]" /> {when(details.startedAt)}
        </span>
        {details.location && (
          <span className="inline-flex items-center gap-1">
            <Icon name="location_on" className="text-[16px]" /> {details.location}
          </span>
        )}
        {details.participants.length > 0 && (
          <span className="inline-flex items-center gap-1">
            <Icon name="groups" className="text-[16px]" /> {details.participants.join(', ')}
          </span>
        )}
      </p>
    </div>
  );
}

export function DetailsFields({ details, onChange, suggestions }: { details: Details; onChange: (d: Details) => void; suggestions: Suggestions }) {
  const { t } = useI18n();
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <label className={labelCls}>
        {t('Meeting name', 'ឈ្មោះកិច្ចប្រជុំ')}
        <input
          className={inputCls}
          value={details.title}
          maxLength={200}
          list="meeting-titles"
          placeholder={t('e.g. Weekly sales meeting', 'ឧ. កិច្ចប្រជុំលក់ប្រចាំសប្តាហ៍')}
          onChange={(e) => onChange({ ...details, title: e.target.value })}
        />
        <datalist id="meeting-titles">
          {suggestions.titles.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </label>
      <label className={labelCls}>
        {t('Date and time', 'កាលបរិច្ឆេទ និងម៉ោង')}
        <input className={inputCls} type="datetime-local" value={details.startedAt} onChange={(e) => onChange({ ...details, startedAt: e.target.value || nowLocal() })} />
      </label>
      <label className={cx(labelCls, 'md:col-span-2')}>
        {t('Location', 'ទីតាំង')}
        <input
          className={inputCls}
          value={details.location}
          maxLength={200}
          list="meeting-locations"
          placeholder={t('e.g. Phnom Penh office, room 2, or Zoom', 'ឧ. ការិយាល័យភ្នំពេញ បន្ទប់ ២ ឬ Zoom')}
          onChange={(e) => onChange({ ...details, location: e.target.value })}
        />
        <datalist id="meeting-locations">
          {suggestions.locations.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </label>
      <div className="md:col-span-2">
        <Participants names={details.participants} suggestions={suggestions.speakers} onChange={(participants) => onChange({ ...details, participants })} />
      </div>
    </div>
  );
}

export function Participants({ names, suggestions, onChange }: { names: string[]; suggestions: string[]; onChange: (names: string[]) => void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState('');
  const has = (n: string) => names.some((m) => m.toLowerCase() === n.trim().toLowerCase());
  const add = (n: string) => {
    const name = n.replace(/\s+/g, ' ').trim().slice(0, 60);
    if (name && !has(name)) onChange([...names, name]);
    setDraft('');
  };
  const recent = suggestions.filter((s) => !has(s)).slice(0, 10);
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-xs font-semibold text-slate-600">{t('Participants (speakers)', 'អ្នកចូលរួម (អ្នកនិយាយ)')}</span>
      <div className="flex min-h-10 flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2 py-1.5">
        {names.map((n, i) => (
          <span key={n} className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-semibold" style={speakerStyle(n)}>
            {i < 9 && <kbd className="font-mono text-[10px] opacity-70">{i + 1}</kbd>} {n}
            <button type="button" aria-label={`${t('Remove', 'ដកចេញ')} ${n}`} onClick={() => onChange(names.filter((m) => m !== n))} className="opacity-60 hover:opacity-100">
              <Icon name="close" className="text-[14px]" />
            </button>
          </span>
        ))}
        <input
          className="min-w-[10rem] flex-1 border-0 bg-transparent px-1 text-sm focus:outline-none"
          value={draft}
          list="meeting-speakers"
          maxLength={60}
          placeholder={t('Add a name, then Enter', 'បញ្ចូលឈ្មោះ រួចចុច Enter')}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault();
              add(draft);
            }
          }}
          onBlur={() => draft.trim() && add(draft)}
        />
        <datalist id="meeting-speakers">
          {recent.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </div>
      {recent.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-slate-500">{t('People from earlier meetings:', 'មនុស្សពីកិច្ចប្រជុំមុនៗ៖')}</span>
          {recent.map((s) => (
            <button type="button" key={s} onClick={() => add(s)} className="inline-flex items-center gap-0.5 rounded-full border border-dashed border-slate-300 px-2 py-0.5 text-slate-600 hover:border-blue-300 hover:text-blue-700">
              <Icon name="add" className="text-[14px]" /> {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function SpeakerBar({ speakers, current, suggestions, onPick }: { speakers: string[]; current: string; suggestions: string[]; onPick: (name: string) => void }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState('');
  return (
    <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-2" role="group" aria-label={t('Who is speaking now', 'អ្នកណាកំពុងនិយាយ')}>
      <span className="mr-1 text-xs font-semibold text-slate-600">{t('Who is speaking now?', 'អ្នកណាកំពុងនិយាយ?')}</span>
      {speakers.map((n, i) => (
        <button
          key={n}
          type="button"
          onClick={() => onPick(n)}
          title={i < 9 ? `${t('Key', 'គ្រាប់ចុច')} ${i + 1}` : undefined}
          aria-pressed={current === n}
          className={cx('inline-flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-semibold transition', current === n ? 'ring-2 ring-blue-500 ring-offset-1' : 'opacity-80 hover:opacity-100')}
          style={speakerStyle(n)}
        >
          {i < 9 && <kbd className="font-mono text-[10px] opacity-70">{i + 1}</kbd>} {n}
        </button>
      ))}
      <button
        type="button"
        onClick={() => onPick('')}
        title={`${t('Key', 'គ្រាប់ចុច')} 0`}
        aria-pressed={current === ''}
        className={cx('inline-flex items-center gap-1 rounded-full border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-600', current === '' && 'ring-2 ring-blue-500 ring-offset-1')}
      >
        <kbd className="font-mono text-[10px] opacity-70">0</kbd> {t('Unknown', 'មិនស្គាល់')}
      </button>
      <input
        className="h-8 w-40 rounded-full border border-slate-200 bg-white px-3 text-xs focus:border-blue-400 focus:outline-none"
        value={draft}
        list="meeting-speakers-live"
        maxLength={60}
        placeholder={t('+ New speaker', '+ អ្នកនិយាយថ្មី')}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && draft.trim()) {
            onPick(draft.replace(/\s+/g, ' ').trim());
            setDraft('');
          }
        }}
      />
      <datalist id="meeting-speakers-live">
        {suggestions.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
    </div>
  );
}

export type LineEdit = { speaker?: string; text?: string; translation?: string };
const other = (l: 'en' | 'km') => (l === 'km' ? 'en' : 'km');

export function TranscriptLines({
  lines,
  partial = '',
  partialLanguage = 'en',
  speakers,
  onEdit,
  readOnly,
}: {
  lines: Line[];
  partial?: string;
  partialLanguage?: 'en' | 'km';
  speakers: string[];
  onEdit: (index: number, body: LineEdit) => Promise<Line>;
  readOnly?: boolean;
}) {
  return (
    <ol className="flex flex-col divide-y divide-slate-100">
      {lines.map((line) => (
        <TranscriptLine key={line.index} line={line} speakers={speakers} onEdit={onEdit} readOnly={readOnly} />
      ))}
      {partial && (
        <li className="grid grid-cols-[3.5rem_9rem_1fr] items-start gap-2 py-2 text-slate-400 italic">
          <span className="pt-1 font-mono text-xs">…</span>
          <span />
          <p lang={partialLanguage}>{partialLanguage === 'km' ? readableKhmer(partial) : partial}</p>
        </li>
      )}
    </ol>
  );
}

export function TranscriptLine({ line: initial, speakers, onEdit, readOnly }: { line: Line; speakers: string[]; onEdit: (index: number, body: LineEdit) => Promise<Line>; readOnly?: boolean }) {
  const { t } = useI18n();
  const [line, setLine] = useState(initial);
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(initial.text);
  const [translation, setTranslation] = useState(initial.translation);
  const [error, setError] = useState('');
  useEffect(() => setLine(initial), [initial]);
  const spoken = line.language === 'km' ? 'km' : 'en';
  const target = other(spoken);
  const langName = (l: 'en' | 'km') => (l === 'km' ? t('Khmer', 'ខ្មែរ') : t('English', 'អង់គ្លេស'));

  const save = async (body: LineEdit) => {
    setError('');
    try {
      setLine(await onEdit(line.index, body));
      return true;
    } catch (e) {
      setError(errorMessage(e));
      return false;
    }
  };
  const names = [...speakers];
  if (line.speaker && !names.includes(line.speaker)) names.push(line.speaker);
  return (
    <li className={cx('grid grid-cols-[3.5rem_9rem_1fr] items-start gap-2 py-2', line.edited && 'bg-amber-50/40')}>
      <span className="pt-1.5 font-mono text-xs text-slate-400">{stamp(line.start)}</span>
      <select
        className="h-8 w-full truncate rounded-lg border px-1.5 text-xs font-semibold disabled:opacity-100"
        style={line.speaker ? speakerStyle(line.speaker) : undefined}
        value={line.speaker}
        disabled={readOnly}
        aria-label={t('Speaker', 'អ្នកនិយាយ')}
        onChange={(e) => {
          let value = e.target.value;
          if (value === '\u0000new') {
            value = window.prompt(t('Speaker name', 'ឈ្មោះអ្នកនិយាយ'))?.replace(/\s+/g, ' ').trim() ?? '';
            if (!value) return;
          }
          void save({ speaker: value });
        }}
      >
        <option value="">{t('— Speaker', '— អ្នកនិយាយ')}</option>
        {names.map((n) => (
          <option key={n} value={n}>
            {n}
          </option>
        ))}
        <option value={'\u0000new'}>{t('+ Another name…', '+ ឈ្មោះផ្សេងទៀត…')}</option>
      </select>
      <div className="min-w-0">
        {editing ? (
          <div className="flex flex-col gap-2">
            <label className={labelCls}>
              {t('Said in', 'និយាយជា')} {langName(spoken)}
              <textarea className={cx(inputCls, 'h-auto py-2')} value={text} rows={2} lang={spoken} maxLength={2000} onChange={(e) => setText(e.target.value)} />
            </label>
            <label className={labelCls}>
              {langName(target)}
              <textarea className={cx(inputCls, 'h-auto py-2')} value={translation} rows={2} lang={target} maxLength={2000} onChange={(e) => setTranslation(e.target.value)} />
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-blue-600 px-3 text-xs font-semibold text-white disabled:opacity-50"
                disabled={!text.trim()}
                onClick={async () => {
                  const body: LineEdit = {};
                  if (text.trim() !== shown(line.text, spoken)) body.text = text;
                  if (translation.trim() !== shown(line.translation, target)) body.translation = translation;
                  if (!Object.keys(body).length || (await save(body))) setEditing(false);
                }}
              >
                <Icon name="check" className="text-[16px]" /> {t('Save', 'រក្សាទុក')}
              </button>
              <button type="button" className="h-8 rounded-lg px-3 text-xs font-semibold text-slate-600 hover:bg-slate-100" onClick={() => setEditing(false)}>
                {t('Cancel', 'បោះបង់')}
              </button>
            </div>
          </div>
        ) : (
          <>
            <p className="text-[15px] leading-relaxed text-slate-900" lang={spoken}>
              {shown(line.text, spoken)}{' '}
              {line.edited && (
                <span className="text-xs text-amber-600" title={t('Corrected by hand', 'បានកែដោយដៃ')}>
                  ✎
                </span>
              )}
              {!readOnly && (
                <button
                  type="button"
                  className="ml-1 inline-flex align-middle text-slate-300 hover:text-blue-600"
                  aria-label={t('Edit text', 'កែអត្ថបទ')}
                  title={t('Edit text', 'កែអត្ថបទ')}
                  onClick={() => {
                    setText(shown(line.text, spoken));
                    setTranslation(shown(line.translation, target));
                    setEditing(true);
                  }}
                >
                  <Icon name="edit" className="text-[15px]" />
                </button>
              )}
            </p>
            {line.translationStatus === 'done' && (
              <p className="mt-0.5 text-[14px] leading-relaxed text-blue-800/90" lang={target}>
                {shown(line.translation, target)}
              </p>
            )}
            {line.translationStatus === 'translating' && <p className="mt-0.5 text-xs text-slate-400">{t('Translating…', 'កំពុងបកប្រែ…')}</p>}
            {line.translationStatus === 'rejected' && (
              <p className="mt-0.5 text-xs text-slate-400" title={line.translationNote}>
                {t('No reliable translation for this sentence', 'គ្មានការបកប្រែដែលអាចទុកចិត្តបានសម្រាប់ប្រយោគនេះ')}
              </p>
            )}
          </>
        )}
        {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
      </div>
    </li>
  );
}
