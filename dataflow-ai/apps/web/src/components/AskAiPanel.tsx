import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { create } from 'zustand';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { useActiveCompany, useAuth, useCompany } from '@/stores';
import { Icon } from './ui';

/**
 * "Ask Suosdey" (the AI assistant) for the web dashboard: a side panel where owners/admins, HR, accountants, sellers and employees ask
 * about their own data. The server decides what each person may see; this panel only shows the answer.
 */

type Persona = 'OWNER' | 'HR' | 'ACCOUNTANT' | 'SALES' | 'EMPLOYEE';
type Block =
  | { type: 'table'; title: string; columns: string[]; align?: ('left' | 'right' | 'center')[]; rows: string[][]; footer?: string }
  | { type: 'products'; title: string; items: { id: string; name: string; nameKm: string | null; sku: string; imageUrl: string | null; price: number; currency: string; available: number; trackInventory: boolean; lowStock: boolean }[] }
  | { type: 'links'; items: { label: string; route: string; icon: string }[] }
  | { type: 'notice'; tone: 'info' | 'warning'; text: string };
interface Turn {
  role: 'user' | 'assistant';
  content: string;
  blocks?: Block[];
  followUps?: string[];
  source?: string;
  error?: boolean;
}
interface Context {
  personas: { code: Persona; label: { en: string; km: string }; suggestions: { en: string[]; km: string[] } }[];
  defaultPersona: Persona | null;
}

const PERSONA_ICON: Record<Persona, string> = { OWNER: 'domain', HR: 'groups', ACCOUNTANT: 'account_balance', SALES: 'storefront', EMPLOYEE: 'badge' };

const STORAGE_KEY = 'nexora_ask_ai_state_v1';

interface AskAiStore {
  open: boolean;
  wide: boolean;
  persona: Persona | null;
  input: string;
  turnsByCompany: Record<string, Turn[]>;
  setOpen: (v: boolean | ((o: boolean) => boolean)) => void;
  setWide: (v: boolean | ((w: boolean) => boolean)) => void;
  setPersona: (p: Persona | null) => void;
  setInput: (s: string) => void;
  setTurns: (companyKey: string, updater: Turn[] | ((prev: Turn[]) => Turn[])) => void;
}

function loadSavedTurns(): Record<string, Turn[]> {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Turn[]>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveTurns(turnsByCompany: Record<string, Turn[]>) {
  try {
    // Keep up to the latest 40 messages per company so sessionStorage stays small.
    const trimmed: Record<string, Turn[]> = {};
    for (const [k, v] of Object.entries(turnsByCompany)) {
      if (Array.isArray(v) && v.length) trimmed[k] = v.slice(-40);
    }
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    // Ignore storage quota errors.
  }
}

const useAskAiStore = create<AskAiStore>((set) => ({
  open: false,
  wide: false,
  persona: null,
  input: '',
  turnsByCompany: loadSavedTurns(),
  setOpen: (v) => set((s) => ({ open: typeof v === 'function' ? v(s.open) : v })),
  setWide: (v) => set((s) => ({ wide: typeof v === 'function' ? v(s.wide) : v })),
  setPersona: (persona) => set({ persona }),
  setInput: (input) => set({ input }),
  setTurns: (companyKey, updater) =>
    set((s) => {
      const prev = s.turnsByCompany[companyKey] ?? [];
      const next = typeof updater === 'function' ? updater(prev) : updater;
      const turnsByCompany = { ...s.turnsByCompany, [companyKey]: next };
      saveTurns(turnsByCompany);
      return { turnsByCompany };
    }),
}));

/** **bold** and "- " bullets, nothing else (the model is told to write only these). */
function RichText({ text }: { text: string }) {
  const inline = (s: string) => s.split(/(\*\*[^*]+\*\*)/g).map((p, i) => (p.startsWith('**') && p.endsWith('**') ? <strong key={i}>{p.slice(2, -2)}</strong> : <span key={i}>{p}</span>));
  const out: ReactNode[] = [];
  let bullets: string[] = [];
  const flush = () => {
    if (bullets.length) out.push(<ul key={`u${out.length}`} className="my-1 list-disc space-y-0.5 pl-5">{bullets.map((b, i) => <li key={i}>{inline(b)}</li>)}</ul>);
    bullets = [];
  };
  for (const line of text.split('\n')) {
    const m = /^\s*(?:[-*•])\s+(.*)$/.exec(line);
    if (m) bullets.push(m[1]);
    else {
      flush();
      if (line.trim()) out.push(<p key={`p${out.length}`} className="my-1">{inline(line)}</p>);
    }
  }
  flush();
  return <>{out}</>;
}

function BlockView({ block, onNavigate }: { block: Block; onNavigate: () => void }) {
  if (block.type === 'table') {
    return (
      <div className="mt-2 overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-100 bg-slate-50 px-3 py-1.5 text-xs font-bold text-slate-700">{block.title}</div>
        <div className="max-h-72 overflow-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-slate-500">
                {block.columns.map((c, i) => (
                  <th key={i} className={cx('whitespace-nowrap px-3 py-1.5 font-semibold', block.align?.[i] === 'right' ? 'text-right' : block.align?.[i] === 'center' ? 'text-center' : 'text-left')}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((r, ri) => (
                <tr key={ri} className="border-t border-slate-100">
                  {r.map((v, i) => (
                    <td key={i} className={cx('px-3 py-1.5 text-slate-800', block.align?.[i] === 'right' ? 'text-right tabular-nums' : block.align?.[i] === 'center' ? 'text-center tabular-nums' : 'text-left')}>{v}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {block.footer && <div className="border-t border-slate-100 px-3 py-1.5 text-[11px] font-semibold text-slate-500">{block.footer}</div>}
      </div>
    );
  }
  if (block.type === 'products') {
    return (
      <div className="mt-2 rounded-xl border border-slate-200 bg-white p-2">
        <div className="px-1 pb-1.5 text-xs font-bold text-slate-700">{block.title}</div>
        <div className="grid grid-cols-2 gap-2">
          {block.items.slice(0, 8).map((p) => (
            <div key={p.id} className="flex gap-2 rounded-lg border border-slate-100 p-1.5">
              {p.imageUrl ? <img src={p.imageUrl} alt="" className="h-10 w-10 shrink-0 rounded-md object-cover" /> : <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-slate-100"><Icon name="inventory_2" className="text-[18px] text-slate-400" /></div>}
              <div className="min-w-0 text-[11px] leading-tight">
                <div className="truncate font-semibold text-slate-800">{p.name}</div>
                <div className="text-slate-500">{p.currency === 'KHR' ? `${Math.round(p.price).toLocaleString()}៛` : `$${p.price.toFixed(2)}`}</div>
                {p.trackInventory && <div className={cx('font-semibold', p.lowStock ? 'text-rose-600' : 'text-emerald-600')}>{p.available}</div>}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }
  if (block.type === 'links') {
    return (
      <div className="mt-2 flex flex-wrap gap-1.5">
        {block.items.map((l) => (
          <Link key={l.route} to={l.route} onClick={onNavigate} className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100">
            <Icon name={l.icon} className="text-[14px]" />
            {l.label}
          </Link>
        ))}
      </div>
    );
  }
  return (
    <div className={cx('mt-2 flex gap-2 rounded-xl px-3 py-2 text-xs', block.tone === 'warning' ? 'bg-amber-50 text-amber-800' : 'bg-sky-50 text-sky-800')}>
      <Icon name="info" className="text-[16px]" />
      <span>{block.text}</span>
    </div>
  );
}

/**
 * "Ask Suosdey" launcher placed cleanly in the top header bar (never covers page content).
 * ⌘J / Ctrl+J opens and closes the chat panel from anywhere.
 */
export function AskAiButton() {
  const { t } = useI18n();
  const open = useAskAiStore((s) => s.open);
  const setOpen = useAskAiStore((s) => s.setOpen);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        title={t('Ask Suosdey about your data (⌘J)', 'សួរ សួស្តី អំពីទិន្នន័យរបស់អ្នក (⌘J)')}
        aria-expanded={open}
        className={cx(
          'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-3 text-xs font-bold text-white shadow-sm transition-all',
          open
            ? 'bg-slate-900 ring-2 ring-indigo-300'
            : 'bg-gradient-to-r from-indigo-600 to-violet-600 hover:brightness-105',
        )}
      >
        <span className="relative flex h-5 w-5 items-center justify-center">
          <Icon name={open ? 'close' : 'auto_awesome'} className="text-[17px]" />
          {!open && <span className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-emerald-400 ring-1 ring-indigo-600" aria-hidden="true" />}
        </span>
        <span className="hidden sm:inline">{open ? t('Close AI', 'បិទ AI') : t('Ask Suosdey', 'សួរ សួស្តី')}</span>
      </button>
      {open && <AskAiPanel onClose={() => setOpen(false)} />}
    </>
  );
}

const SUGGESTION_ICONS = ['trending_up', 'payments', 'inventory_2', 'groups', 'receipt_long', 'insights'];

type ErpModuleKey = 'SD' | 'MM' | 'FI' | 'CRM' | 'HCM';

const SAP_ERP_PROMPTS: {
  key: ErpModuleKey;
  code: string;
  en: string;
  km: string;
  icon: string;
  questions: { en: string; km: string }[];
}[] = [
  {
    key: 'SD',
    code: 'SD',
    en: 'Sales & Delivery',
    km: 'ការលក់ & ដឹកជញ្ជូន',
    icon: 'storefront',
    questions: [
      { en: 'Sales summary: today vs this month vs last month', km: 'សង្ខេបការលក់៖ ថ្ងៃនេះ ខែនេះ និងខែមុន' },
      { en: 'Compare sales & products sold by warehouse', km: 'ប្រៀបធៀបការលក់ និងផលិតផលតាមឃ្លាំង' },
      { en: 'Sales by channel & salesperson leaderboard', km: 'ការលក់តាមឆានែល និងអ្នកលក់' },
      { en: 'Show active deliveries, late orders & COD', km: 'មើលការដឹកជញ្ជូនកំពុងដំណើរការ យឺត និង COD' },
      { en: 'Show recent quotations & recent orders', km: 'មើលសម្រង់តម្លៃថ្មីៗ និងការបញ្ជាទិញ' },
    ],
  },
  {
    key: 'MM',
    code: 'MM',
    en: 'Inventory & Stock',
    km: 'ស្តុក & ទិញចូល',
    icon: 'warehouse',
    questions: [
      { en: 'Stock on hand & stock value by warehouse', km: 'ស្តុកនៅសល់ និងតម្លៃស្តុកតាមឃ្លាំង' },
      { en: 'What products are running low on stock?', km: 'ផលិតផលណាខ្លះជិតអស់ស្តុក?' },
      { en: 'What sells best this month?', km: 'ផលិតផលណាលក់ដាច់ជាងគេខែនេះ?' },
      { en: 'Which vendor bills are unpaid or overdue?', km: 'វិក្កយបត្រអ្នកផ្គត់ផ្គង់ណាខ្លះមិនទាន់បង់?' },
    ],
  },
  {
    key: 'FI',
    code: 'FI',
    en: 'Finance & Tax',
    km: 'គណនេយ្យ & ពន្ធ',
    icon: 'account_balance',
    questions: [
      { en: 'Show monthly expenses & staff spending', km: 'មើលការចំណាយប្រចាំខែ និងចំណាយបុគ្គលិក' },
      { en: 'Show tax payable report (VAT, 1% PToI, Salary Tax)', km: 'សូមមើលរបាយការណ៍ពន្ធដែលត្រូវបង់' },
      { en: 'What is our profit & gross margin this month?', km: 'ប្រាក់ចំណេញ និងអត្រាចំណេញខែនេះប៉ុន្មាន?' },
      { en: 'Who owes us the most (A/R aging)?', km: 'អតិថិជនណាជំពាក់យើងច្រើនជាងគេ?' },
      { en: 'Payments received this month by method', km: 'ប្រាក់ទទួលបានខែនេះតាមវិធីបង់' },
    ],
  },
  {
    key: 'CRM',
    code: 'CRM',
    en: 'Customers & Leads',
    km: 'អតិថិជន & លីដ',
    icon: 'groups',
    questions: [
      { en: 'Who bought the most (Top customers)?', km: 'អ្នកណាគេទិញច្រើនជាងគេ?' },
      { en: 'Show new & active CRM leads', km: 'បង្ហាញលីដថ្មី និងលីដកំពុងដំណើរការ' },
      { en: 'Which customers have unpaid balances?', km: 'អតិថិជនណាខ្លះនៅជំពាក់?' },
    ],
  },
  {
    key: 'HCM',
    code: 'HCM',
    en: 'HR & Payroll',
    km: 'បុគ្គលិក & ប្រាក់ខែ',
    icon: 'badge',
    questions: [
      { en: 'Who is late or absent today?', km: 'ថ្ងៃនេះមានអ្នកណាគេមកយឺត ឬអវត្តមាន?' },
      { en: 'Leave & overtime requests waiting for approval', km: 'សំណើច្បាប់ និងថែមម៉ោងរង់ចាំអនុម័ត' },
      { en: 'Employees by department', km: 'បុគ្គលិកតាមនាយកដ្ឋាន' },
      { en: 'Payroll summary by month', km: 'សង្ខេបប្រាក់ខែតាមខែ' },
    ],
  },
];

function Avatar({ size = 'sm' }: { size?: 'sm' | 'lg' }) {
  return (
    <div
      className={cx(
        'flex shrink-0 items-center justify-center bg-gradient-to-br from-indigo-500 to-violet-600 text-white',
        size === 'lg' ? 'h-16 w-16 rounded-3xl shadow-lg shadow-indigo-200' : 'h-8 w-8 rounded-xl',
      )}
    >
      <Icon name="auto_awesome" className={size === 'lg' ? 'text-[32px]' : 'text-[17px]'} />
    </div>
  );
}

function AskAiPanel({ onClose }: { onClose: () => void }) {
  const { km, t } = useI18n();
  const user = useAuth((st) => st.user);
  const company = useActiveCompany();
  const companies = useCompany((st) => st.companies);
  const companiesLoaded = useCompany((st) => st.loaded);
  const loadCompanies = useCompany((st) => st.loadCompanies);
  const switchCompany = useCompany((st) => st.switchCompany);
  // The admin console does not load the company list itself.
  useEffect(() => {
    if (!companiesLoaded) void loadCompanies();
  }, [companiesLoaded, loadCompanies]);
  const companyKey = company?.id ?? '__default__';
  const persona = useAskAiStore((s) => s.persona);
  const setPersona = useAskAiStore((s) => s.setPersona);
  const turns = useAskAiStore((s) => s.turnsByCompany[companyKey]) ?? [];
  const setTurnsInStore = useAskAiStore((s) => s.setTurns);
  const setTurns = (updater: Turn[] | ((prev: Turn[]) => Turn[])) => setTurnsInStore(companyKey, updater);
  const input = useAskAiStore((s) => s.input);
  const setInput = useAskAiStore((s) => s.setInput);
  const wide = useAskAiStore((s) => s.wide);
  const setWide = useAskAiStore((s) => s.setWide);
  const [erpTab, setErpTab] = useState<ErpModuleKey>('SD');
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const ctxQ = useQuery({
    queryKey: ['assistant', 'context', company?.id],
    queryFn: () => api<Context>('/assistant/context'),
    enabled: Boolean(company?.id),
    staleTime: 60_000,
  });
  const views = ctxQ.data?.personas ?? [];
  const active = persona ?? ctxQ.data?.defaultPersona ?? null;
  const view = views.find((v) => v.code === active);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    inputRef.current?.focus();
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  // Braces: new Chrome returns a Promise from scrollIntoView, and an effect that returns it crashes React (white screen).
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns]);
  // Grow the box with what is typed (up to ~5 lines).
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, [input]);

  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [voiceLang, setVoiceLang] = useState<'auto' | 'en-US' | 'km-KH' | 'zh-CN'>('auto');
  const [detectedLang, setDetectedLang] = useState<'km' | 'en' | 'zh' | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [speakingIdx, setSpeakingIdx] = useState<number | null>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);

  useEffect(() => {
    return () => {
      try { recognitionRef.current?.stop(); } catch { /* ignore */ }
      try { recorderRef.current?.stop(); } catch { /* ignore */ }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
    };
  }, []);

  const detectLangFromText = (text: string): 'km' | 'zh' | 'en' => {
    if (/[ក-៿]/.test(text)) return 'km';
    if (/[\u4E00-\u9FFF]/.test(text)) return 'zh';
    return 'en';
  };

  const stopSpeaking = () => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    setSpeakingIdx(null);
  };

  const speakReply = (idx: number, raw: string) => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    if (speakingIdx === idx) {
      stopSpeaking();
      return;
    }
    window.speechSynthesis.cancel();
    const clean = raw.replace(/\*\*/g, '').replace(/[#*_`>|]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!clean) return;
    const utt = new SpeechSynthesisUtterance(clean);
    const lang = detectLangFromText(clean);
    utt.lang = lang === 'km' ? 'km-KH' : lang === 'zh' ? 'zh-CN' : 'en-US';
    utt.rate = 1.0;
    utt.onend = () => setSpeakingIdx(null);
    utt.onerror = () => setSpeakingIdx(null);
    setSpeakingIdx(idx);
    window.speechSynthesis.speak(utt);
  };

  const startBrowserSpeech = (langCode: 'en-US' | 'km-KH' | 'zh-CN') => {
    const w = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        continuous: boolean;
        interimResults: boolean;
        onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void) | null;
        onerror: ((e: { error: string }) => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        continuous: boolean;
        interimResults: boolean;
        onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }> }) => void) | null;
        onerror: ((e: { error: string }) => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
    };
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) {
      setVoiceError(t('Voice input requires Chrome, Edge, or Safari.', 'ការនិយាយសួរ AI ត្រូវការប្រើ Chrome, Edge ឬ Safari។'));
      return;
    }
    const rec = new SR();
    rec.lang = langCode;
    rec.continuous = false;
    rec.interimResults = true;
    let finalTranscript = '';
    rec.onresult = (e) => {
      let text = '';
      for (let i = 0; i < e.results.length; i++) {
        text += e.results[i][0]?.transcript ?? '';
        if (e.results[i].isFinal) finalTranscript = text;
      }
      const trimmed = text.trim();
      setInput(trimmed);
      if (trimmed) setDetectedLang(detectLangFromText(trimmed));
    };
    rec.onerror = (e) => {
      setListening(false);
      if (e.error === 'not-allowed') {
        setVoiceError(t('Microphone permission denied. Please allow mic access.', 'មិនបានអនុញ្ញាតមីក្រូហ្វូនទេ។ សូមអនុញ្ញាតមីក្រូហ្វូន។'));
      } else if (e.error !== 'no-speech' && e.error !== 'aborted') {
        setVoiceError(t(`Voice error: ${e.error}`, `កំហុសសំឡេង៖ ${e.error}`));
      }
    };
    rec.onend = () => {
      setListening(false);
      const spoken = finalTranscript.trim();
      if (spoken) {
        setDetectedLang(detectLangFromText(spoken));
        send(spoken);
      }
    };
    recognitionRef.current = rec;
    setListening(true);
    try {
      rec.start();
    } catch {
      setListening(false);
    }
  };

  const toggleVoiceInput = async () => {
    setVoiceError(null);
    if (listening) {
      try { recognitionRef.current?.stop(); } catch { /* ignore */ }
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      }
      setListening(false);
      return;
    }
    stopSpeaking();

    // Explicit EN or ZH selected: use fast live browser SpeechRecognition directly
    if (voiceLang === 'en-US' || voiceLang === 'zh-CN') {
      startBrowserSpeech(voiceLang);
      return;
    }

    // Auto or Khmer (km-KH): record audio -> local Khmer_Whisper_Final / Whisper-large-v3-turbo (/assistant/transcribe)
    // so Khmer works accurately in Safari, Chrome, Edge, and Firefox!
    if (typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined') {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const mime = MediaRecorder.isTypeSupported('audio/webm') ? 'audio/webm' : 'audio/mp4';
        const recorder = new MediaRecorder(stream, { mimeType: mime });
        const chunks: Blob[] = [];
        recorder.ondataavailable = (ev) => {
          if (ev.data.size > 0) chunks.push(ev.data);
        };
        recorder.onstop = async () => {
          stream.getTracks().forEach((tr) => tr.stop());
          setListening(false);
          if (!chunks.length) return;
          const blob = new Blob(chunks, { type: mime });
          const reader = new FileReader();
          reader.onloadend = async () => {
            const b64 = String(reader.result ?? '').split(',')[1] ?? '';
            if (!b64) return;
            setTranscribing(true);
            try {
              const out = await api<{ text: string; language: 'km' | 'en' | 'zh' }>('/assistant/transcribe', {
                body: { audioBase64: b64, mimeType: mime, languageHint: voiceLang === 'km-KH' ? 'km' : 'auto' },
              });
              if (out.text?.trim()) {
                setDetectedLang(out.language);
                send(out.text.trim());
              } else {
                setVoiceError(t('No speech detected. Please speak closer to the mic.', 'មិនឮសំឡេងទេ។ សូមនិយាយជិតមីក្រូហ្វូនបន្តិច។'));
              }
            } catch {
              // Fallback to browser SpeechRecognition if server Whisper is unavailable
              const fallback = voiceLang === 'km-KH' ? 'km-KH' : km ? 'km-KH' : 'en-US';
              startBrowserSpeech(fallback);
            } finally {
              setTranscribing(false);
            }
          };
          reader.readAsDataURL(blob);
        };
        recorderRef.current = recorder;
        setListening(true);
        recorder.start();
        return;
      } catch {
        // Fallback to browser SpeechRecognition
      }
    }
    startBrowserSpeech(voiceLang === 'km-KH' ? 'km-KH' : km ? 'km-KH' : 'en-US');
  };

  const [queued, setQueued] = useState<string[]>([]);
  const processingRef = useRef(false);

  const ask = useMutation({
    mutationFn: (q: string) =>
      api<{ reply: string; source: string; blocks: Block[]; followUps: string[] }>('/assistant/chat', {
        body: { message: q, persona: active, history: turns.filter((x) => !x.error).slice(-6).map((x) => ({ role: x.role, content: x.content })) },
      }),
    onSuccess: (r) => setTurns((ts) => [...ts, { role: 'assistant', content: r.reply, blocks: r.blocks, followUps: r.followUps, source: r.source }]),
    onError: (e) => setTurns((ts) => [...ts, { role: 'assistant', content: errorMessage(e), error: true }]),
    onSettled: () => {
      processingRef.current = false;
    },
  });

  // Auto-dequeue the next queued question as soon as the current request finishes.
  useEffect(() => {
    if (!ask.isPending && !processingRef.current && queued.length > 0) {
      const [next, ...rest] = queued;
      setQueued(rest);
      processingRef.current = true;
      setTurns((ts) => [...ts, { role: 'user', content: next }]);
      ask.mutate(next);
    }
  }, [ask.isPending, queued, ask, setTurns]);

  const send = (text?: string) => {
    const q = (text ?? input).trim();
    if (!q) return;
    setInput('');
    if (ask.isPending || processingRef.current) {
      setQueued((prev) => [...prev, q]);
      return;
    }
    processingRef.current = true;
    setTurns((ts) => [...ts, { role: 'user', content: q }]);
    ask.mutate(q);
  };

  const switchView = (p: Persona) => {
    if (p === active) return;
    setPersona(p);
    setTurns([]);
  };

  const firstName = (user?.name ?? '').trim().split(/\s+/)[0];

  return (
    <div
      role="dialog"
      aria-label={t('Ask Suosdey', 'សួរ សួស្តី')}
      className={cx(
        'fixed z-[150] flex flex-col overflow-hidden bg-white shadow-[0_24px_60px_-12px_rgba(15,23,42,0.35)] ring-1 ring-slate-200',
        // Phones: full screen. Bigger screens: a chat window above the launcher.
        'inset-0 sm:inset-auto sm:bottom-24 sm:right-5 sm:h-[min(720px,calc(100vh-120px))] sm:rounded-3xl',
        wide ? 'sm:w-[min(760px,calc(100vw-40px))]' : 'sm:w-[440px]',
      )}
    >
      {/* Header */}
      <div className="relative shrink-0 bg-gradient-to-br from-indigo-600 via-indigo-600 to-violet-600 px-4 pb-3 pt-4 text-white">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-white/15 ring-1 ring-white/25">
            <Icon name="auto_awesome" className="text-[24px]" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[17px] font-bold leading-tight">
              {t('Ask Suosdey', 'សួរ សួស្តី')}
              <span className="inline-flex items-center gap-1 rounded-full bg-white/15 px-2 py-0.5 text-[11px] font-semibold">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-300" /> {t('Online', 'អនឡាញ')}
              </span>
            </div>
            <div className="truncate text-[12px] text-indigo-100">{t('Answers from your company data, only what you may see', 'ឆ្លើយពីទិន្នន័យក្រុមហ៊ុន តាមសិទ្ធិរបស់អ្នក')}</div>
          </div>
          <div className="flex items-center gap-0.5">
            {turns.length > 0 && (
              <button type="button" onClick={() => setTurns([])} title={t('New chat', 'ឆាតថ្មី')} className="flex h-9 w-9 items-center justify-center rounded-xl text-white/85 hover:bg-white/15 hover:text-white">
                <Icon name="edit_square" className="text-[20px]" />
              </button>
            )}
            <button type="button" onClick={() => setWide((w) => !w)} title={wide ? t('Smaller window', 'បង្រួម') : t('Bigger window', 'ពង្រីក')} className="hidden h-9 w-9 items-center justify-center rounded-xl text-white/85 hover:bg-white/15 hover:text-white sm:flex">
              <Icon name={wide ? 'close_fullscreen' : 'open_in_full'} className="text-[19px]" />
            </button>
            <button type="button" onClick={onClose} aria-label={t('Close', 'បិទ')} className="flex h-9 w-9 items-center justify-center rounded-xl text-white/85 hover:bg-white/15 hover:text-white">
              <Icon name="close" className="text-[22px]" />
            </button>
          </div>
        </div>

        {(companies.length > 1 || views.length > 1) && (
          <div className="mt-3 flex items-center gap-2">
            {companies.length > 1 && (
              <label className="relative flex min-w-0 shrink items-center">
                <Icon name="domain" className="pointer-events-none absolute left-2.5 text-[16px] text-indigo-100" />
                <select
                  value={company?.id ?? ''}
                  onChange={(e) => {
                    setPersona(null);
                    void switchCompany(e.target.value);
                  }}
                  aria-label={t('Company', 'ក្រុមហ៊ុន')}
                  className="h-8 max-w-[180px] truncate rounded-full border-0 bg-white/15 pl-8 pr-7 text-[12px] font-semibold text-white focus:outline-none focus:ring-2 focus:ring-white/40 [&>option]:text-slate-800"
                >
                  {!company && <option value="">{t('Choose a company…', 'ជ្រើសក្រុមហ៊ុន…')}</option>}
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.displayName || c.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {views.length > 1 && (
              <div className="scroll-thin flex min-w-0 flex-1 gap-1 overflow-x-auto">
                {views.map((v) => (
                  <button
                    key={v.code}
                    type="button"
                    onClick={() => switchView(v.code)}
                    title={t('Ask as', 'សួរជា') + ' ' + (km ? v.label.km : v.label.en)}
                    className={cx(
                      'inline-flex h-8 shrink-0 items-center gap-1 rounded-full px-3 text-[12px] font-bold transition',
                      v.code === active ? 'bg-white text-indigo-700 shadow-sm' : 'bg-white/10 text-white/90 hover:bg-white/20',
                    )}
                  >
                    <Icon name={PERSONA_ICON[v.code]} className="text-[15px]" />
                    {km ? v.label.km : v.label.en}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Conversation */}
      <div className="flex-1 overflow-y-auto bg-slate-50 px-4 py-4">
        {companiesLoaded && !company && (
          <div className="rounded-2xl bg-amber-50 px-4 py-3 text-[14px] text-amber-800">
            {companies.length
              ? t('Choose the company you want to ask about.', 'សូមជ្រើសក្រុមហ៊ុនដែលអ្នកចង់សួរ។')
              : t('There is no company workspace yet. Create or join one first.', 'មិនទាន់មានក្រុមហ៊ុនទេ។ សូមបង្កើត ឬចូលរួមមួយជាមុនសិន។')}
          </div>
        )}
        {ctxQ.isLoading && company && (
          <div className="flex items-center gap-2 text-[14px] text-slate-500">
            <Icon name="progress_activity" className="animate-spin text-[18px]" /> {t('Loading…', 'កំពុងផ្ទុក…')}
          </div>
        )}
        {ctxQ.isError && <div className="rounded-2xl bg-rose-50 px-4 py-3 text-[14px] text-rose-700">{errorMessage(ctxQ.error)}</div>}
        {ctxQ.data && !views.length && (
          <div className="rounded-2xl bg-amber-50 px-4 py-3 text-[14px] text-amber-800">{t('Your account has no access in this company yet. Ask your admin.', 'គណនីរបស់អ្នកមិនទាន់មានសិទ្ធិក្នុងក្រុមហ៊ុននេះទេ។ សូមសួរអ្នកគ្រប់គ្រង។')}</div>
        )}

        {turns.length === 0 && view && (
          <div className="flex flex-col items-center pt-3 text-center">
            <Avatar size="lg" />
            <div className="mt-3 text-[19px] font-bold text-slate-900">
              {firstName ? t(`Hi ${firstName}, how can I help?`, `សួស្តី ${firstName} តើខ្ញុំអាចជួយអ្វីបាន?`) : t('How can I help?', 'តើខ្ញុំអាចជួយអ្វីបាន?')}
            </div>
            <div className="mt-1 max-w-sm text-[12.5px] text-slate-500">
              {t('Pick an ERP quick query below or ask anything in English or Khmer.', 'ជ្រើសសំណួររហ័សតាមផ្នែក ERP ខាងក្រោម ឬសួរអ្វីក៏បានជាភាសាខ្មែរ ឬអង់គ្លេស។')}
            </div>
            {active === 'OWNER' ? (
              <div className="mt-4 w-full text-left">
                <div className="scroll-thin mb-2.5 flex gap-1.5 overflow-x-auto pb-1">
                  {SAP_ERP_PROMPTS.map((m) => (
                    <button
                      key={m.key}
                      type="button"
                      onClick={() => setErpTab(m.key)}
                      className={cx(
                        'inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-bold transition',
                        erpTab === m.key
                          ? 'bg-indigo-600 text-white shadow-sm'
                          : 'border border-slate-200 bg-white text-slate-600 hover:border-indigo-200 hover:text-indigo-700',
                      )}
                    >
                      <span className={cx('rounded px-1 py-0.2 font-code-mono text-[10px]', erpTab === m.key ? 'bg-white/20 text-white' : 'bg-indigo-50 text-indigo-700')}>
                        {m.code}
                      </span>
                      {km ? m.km : m.en}
                    </button>
                  ))}
                </div>
                <div className={cx('grid w-full gap-2', wide ? 'sm:grid-cols-2' : 'grid-cols-1')}>
                  {(SAP_ERP_PROMPTS.find((m) => m.key === erpTab) ?? SAP_ERP_PROMPTS[0]).questions.map((q) => {
                    const label = km ? q.km : q.en;
                    const mod = SAP_ERP_PROMPTS.find((m) => m.key === erpTab) ?? SAP_ERP_PROMPTS[0];
                    return (
                      <button
                        key={q.en}
                        type="button"
                        onClick={() => send(label)}
                        className="group flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-3 py-2.5 text-left text-[13.5px] text-slate-700 shadow-sm transition hover:border-indigo-300 hover:bg-indigo-50/60"
                      >
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 group-hover:bg-indigo-100">
                          <Icon name={mod.icon} className="text-[18px]" />
                        </span>
                        <span className="min-w-0 flex-1">{label}</span>
                        <Icon name="arrow_forward" className="text-[18px] text-slate-300 group-hover:text-indigo-500" />
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className={cx('mt-5 grid w-full gap-2 text-left', wide ? 'sm:grid-cols-2' : 'grid-cols-1')}>
                {(km ? view.suggestions.km : view.suggestions.en).map((s, i) => (
                  <button
                    key={s}
                    type="button"
                    onClick={() => send(s)}
                    className="group flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-3 py-2.5 text-[14px] text-slate-700 shadow-sm transition hover:border-indigo-300 hover:bg-indigo-50/60"
                  >
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600 group-hover:bg-indigo-100">
                      <Icon name={SUGGESTION_ICONS[i % SUGGESTION_ICONS.length]} className="text-[18px]" />
                    </span>
                    <span className="min-w-0 flex-1">{s}</span>
                    <Icon name="arrow_forward" className="text-[18px] text-slate-300 group-hover:text-indigo-500" />
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="flex flex-col gap-4">
          {turns.map((m, i) =>
            m.role === 'user' ? (
              <div key={i} className="ml-12 self-end whitespace-pre-wrap rounded-2xl rounded-br-md bg-indigo-600 px-4 py-2.5 text-[14px] leading-relaxed text-white shadow-sm">
                {m.content}
              </div>
            ) : (
              <div key={i} className="flex gap-2.5">
                <Avatar />
                <div className="min-w-0 flex-1">
                  <div className={cx('rounded-2xl rounded-tl-md px-4 py-2.5 text-[14px] leading-relaxed', m.error ? 'bg-rose-50 text-rose-700' : 'bg-white text-slate-800 shadow-sm ring-1 ring-slate-200/70')}>
                    <RichText text={m.content} />
                    <div className="mt-1.5 flex items-center justify-between gap-2">
                      {m.source === 'summary' ? (
                        <div className="text-[11px] text-slate-400">{t('AI model offline: showing the facts only', 'AI មិនដំណើរការ៖ បង្ហាញតែទិន្នន័យ')}</div>
                      ) : (
                        <span />
                      )}
                      {!m.error && typeof window !== 'undefined' && 'speechSynthesis' in window && (
                        <button
                          type="button"
                          onClick={() => speakReply(i, m.content)}
                          title={speakingIdx === i ? t('Stop reading', 'ឈប់អាន') : t('Listen to answer', 'ស្តាប់ចម្លើយ')}
                          className={cx(
                            'inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[11.5px] font-medium transition',
                            speakingIdx === i ? 'bg-indigo-100 text-indigo-700' : 'text-slate-400 hover:bg-slate-100 hover:text-slate-700',
                          )}
                        >
                          <Icon name={speakingIdx === i ? 'stop_circle' : 'volume_up'} className="text-[15px]" />
                          {speakingIdx === i ? t('Stop', 'ឈប់') : t('Listen', 'ស្តាប់')}
                        </button>
                      )}
                    </div>
                  </div>
                  {m.blocks?.map((b, bi) => <BlockView key={bi} block={b} onNavigate={onClose} />)}
                  {i === turns.length - 1 && m.followUps && m.followUps.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {m.followUps.map((f) => (
                        <button key={f} type="button" onClick={() => send(f)} className="rounded-full border border-indigo-200 bg-white px-3 py-1.5 text-[12px] font-semibold text-indigo-700 hover:bg-indigo-50">
                          {f}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            ),
          )}
          {ask.isPending && (
            <div className="flex gap-2.5">
              <Avatar />
              <div className="inline-flex items-center gap-2 rounded-2xl rounded-tl-md bg-white px-4 py-2.5 text-[14px] text-slate-500 shadow-sm ring-1 ring-slate-200/70">
                <span className="flex gap-1" aria-hidden="true">
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-indigo-400 [animation-delay:-0.3s]" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-indigo-400 [animation-delay:-0.15s]" />
                  <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-indigo-400" />
                </span>
                {t('Looking at your data…', 'កំពុងពិនិត្យទិន្នន័យ…')}
              </div>
            </div>
          )}
        </div>
        <div ref={endRef} />
      </div>

      {/* Composer */}
      <form
        className="shrink-0 border-t border-slate-200 bg-white px-3 pb-3 pt-3"
        onSubmit={(e) => {
          e.preventDefault();
          send();
        }}
      >
        {queued.length > 0 && (
          <div className="mb-2 rounded-xl border border-indigo-200 bg-indigo-50/70 px-3 py-2">
            <div className="mb-1 flex items-center justify-between text-[11px] font-bold text-indigo-700">
              <span>{t(`Queued (${queued.length}) — will run in order`, `កំពុងរង់ចាំ (${queued.length}) — នឹងឆ្លើយតាមលំដាប់`)}</span>
              <button type="button" onClick={() => setQueued([])} className="text-indigo-500 hover:text-indigo-800">
                {t('Clear', 'លុបទាំងអស់')}
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {queued.map((q, idx) => (
                <span key={`${idx}-${q}`} className="inline-flex max-w-full items-center gap-1 rounded-full bg-white px-2.5 py-0.5 text-[11.5px] text-slate-700 ring-1 ring-indigo-200">
                  <span className="font-bold text-indigo-600">{idx + 1}.</span>
                  <span className="max-w-[200px] truncate">{q}</span>
                  <button
                    type="button"
                    onClick={() => setQueued((prev) => prev.filter((_, i) => i !== idx))}
                    className="ml-0.5 text-slate-400 hover:text-rose-600"
                    aria-label={t('Remove', 'ដកចេញ')}
                  >
                    <Icon name="close" className="text-[13px]" />
                  </button>
                </span>
              ))}
            </div>
          </div>
        )}
        {/* Voice language selector (Auto / EN / ខ្មែរ / 中文) */}
        <div className="mb-2 flex items-center justify-between gap-2 px-1">
          <div className="flex items-center gap-1">
            <span className="text-[11px] font-semibold text-slate-400">{t('Voice:', 'សំឡេង៖')}</span>
            {([
              ['auto', 'Auto'],
              ['en-US', 'EN'],
              ['km-KH', 'ខ្មែរ'],
              ['zh-CN', '中文'],
            ] as const).map(([code, label]) => (
              <button
                key={code}
                type="button"
                onClick={() => setVoiceLang(code)}
                className={cx(
                  'rounded-md px-2 py-0.5 text-[11px] font-bold transition',
                  voiceLang === code ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200',
                )}
              >
                {label}
              </button>
            ))}
          </div>
          {detectedLang && (
            <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10.5px] font-bold text-emerald-700 ring-1 ring-emerald-200">
              {detectedLang === 'km' ? 'ខ្មែរ' : detectedLang === 'zh' ? '中文' : 'EN'}
            </span>
          )}
        </div>
        {transcribing && (
          <div className="mb-2 flex items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-[12px] font-semibold text-indigo-700">
            <span className="h-2 w-2 animate-bounce rounded-full bg-indigo-500" />
            {t('Transcribing with Khmer / Multilingual Whisper…', 'កំពុងបម្លែងសំឡេងជាអក្សរ (Khmer Whisper)…')}
          </div>
        )}
        {listening && (
          <div className="mb-2 flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-[12px] font-semibold text-rose-700">
            <span className="inline-flex items-center gap-2">
              <span className="h-2 w-2 animate-ping rounded-full bg-rose-500" />
              {voiceLang === 'auto'
                ? t('Listening (Auto: KM / EN / 中文)… tap mic when done', 'កំពុងស្តាប់ (Auto: ខ្មែរ / EN / 中文)… ចុចមីក្រូហ្វូនពេលនិយាយចប់')
                : t('Listening… speak your question now', 'កំពុងស្តាប់… សូមនិយាយសំណួររបស់អ្នក')}
            </span>
            <button
              type="button"
              onClick={toggleVoiceInput}
              className="rounded-md bg-rose-600 px-2 py-0.5 text-[11px] font-bold text-white"
            >
              {t('Done', 'រួចរាល់')}
            </button>
          </div>
        )}
        {voiceError && (
          <div className="mb-2 flex items-center justify-between rounded-xl border border-amber-200 bg-amber-50 px-3 py-1.5 text-[12px] text-amber-800">
            <span>{voiceError}</span>
            <button type="button" onClick={() => setVoiceError(null)} className="ml-2 text-amber-600 hover:text-amber-900">
              <Icon name="close" className="text-[15px]" />
            </button>
          </div>
        )}
        <div className="flex items-end gap-2 rounded-2xl border border-slate-200 bg-slate-50 p-1.5 pl-3 transition focus-within:border-indigo-400 focus-within:bg-white focus-within:ring-4 focus-within:ring-indigo-100">
          <textarea
            ref={inputRef}
            value={input}
            rows={1}
            maxLength={1000}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send();
              }
            }}
            placeholder={t('Ask or click mic to speak…', 'សួរ ឬចុចមីក្រូហ្វូនដើម្បីនិយាយ…')}
            className="max-h-[140px] min-h-[40px] flex-1 resize-none bg-transparent py-2 text-[14px] text-slate-800 placeholder:text-slate-400 focus:outline-none disabled:cursor-not-allowed"
            disabled={!views.length}
          />
          <button
            type="button"
            onClick={toggleVoiceInput}
            disabled={!views.length}
            title={listening ? t('Stop listening', 'ឈប់ស្តាប់') : t(`Speak to Ask AI (${voiceLang === 'km-KH' ? 'Khmer' : 'English'})`, `និយាយសួរ AI (${voiceLang === 'km-KH' ? 'ខ្មែរ' : 'អង់គ្លេស'})`)}
            aria-label={listening ? t('Stop listening', 'ឈប់ស្តាប់') : t('Speak to Ask AI', 'និយាយសួរ AI')}
            className={cx(
              'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition',
              listening
                ? 'animate-pulse bg-rose-600 text-white shadow-sm'
                : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-indigo-50 hover:text-indigo-600 disabled:opacity-40',
            )}
          >
            <Icon name={listening ? 'mic_off' : 'mic'} className="text-[20px]" />
          </button>
          <button
            type="submit"
            disabled={!input.trim() || !views.length}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-white shadow-sm transition hover:brightness-110 disabled:from-slate-300 disabled:to-slate-300 disabled:shadow-none"
            aria-label={ask.isPending ? t('Queue question', 'ដាក់ក្នុងជួររង់ចាំ') : t('Send', 'ផ្ញើ')}
          >
            <Icon name={ask.isPending ? 'playlist_add' : 'arrow_upward'} className="text-[20px]" />
          </button>
        </div>
        <div className="mt-1.5 px-1 text-center text-[11px] text-slate-400">
          {t('Enter to send · Shift+Enter for a new line · ⌘J to open or close', 'Enter ផ្ញើ · Shift+Enter ចុះបន្ទាត់ · ⌘J បើក/បិទ')}
        </div>
      </form>
    </div>
  );
}
