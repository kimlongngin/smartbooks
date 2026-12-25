import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Icon } from '@/components/ui';
import { api } from '@/lib/api';
import { cx } from '@/lib/format';
import { useActiveCompany } from '@/stores';

// ───────────────────────── Types (mirror apps/api/src/routes/crm.ts) ─────────────────────────

export interface Stage {
  id: string;
  name: string;
  nameKm: string | null;
  sortOrder: number;
  probabilityPct: number;
  kind: 'OPEN' | 'WON' | 'LOST';
  requirement: 'NONE' | 'QUOTATION' | 'OUTCOME' | 'LOSS_REASON';
}
export interface CrmMe {
  viewer: { userId: string; level: string; seesAll: boolean; ledTeamIds: string[]; canSeeFinancials: boolean; canExport: boolean; canConfigure: boolean; canWrite: boolean };
  stages: Stage[];
  teams: { id: string; name: string; routingMode: string }[];
  assignable: { userId: string; name: string }[];
  constants: { leadStatuses: string[]; leadSources: string[]; taskTypes: string[]; taskPriorities: string[]; activityTypes: string[] };
}
export interface LeadInterestItem {
  id: string;
  productId: string | null;
  variantLabel: string | null;
  customDescription: string | null;
  quantity: number;
  uomCode: string;
  conversionFactor: number;
  estimatedUnitPrice: number;
  lineTotal: number;
  currency: string;
  notes: string | null;
  product?: {
    id: string;
    sku: string;
    name: string;
    nameKm: string | null;
    unit: string;
    sellingPrice: number;
    currency: string;
  } | null;
}

export interface Lead {
  id: string;
  name: string;
  nameKm: string | null;
  companyName: string | null;
  phone: string | null;
  email: string | null;
  source: string;
  sourceCampaign: string | null;
  status: string;
  disqualifyReason: string | null;
  interest: string | null;
  interestItems?: LeadInterestItem[];
  estimatedValue: number | null;
  manualEstimate?: boolean;
  currency: string;
  ownerUserId: string | null;
  ownerUserName: string | null;
  teamId: string | null;
  customerId: string | null;
  opportunityId: string | null;
  conversationId: string | null;
  consentMarketing: boolean;
  notes: string | null;
  firstContactedAt: string | null;
  createdAt: string;
}
export interface Opportunity {
  id: string;
  title: string;
  customerId: string | null;
  leadId: string | null;
  stageId: string;
  stage?: Stage;
  value: number;
  currency: string;
  probabilityPct: number;
  expectedCloseDate: string | null;
  ownerUserId: string | null;
  ownerUserName: string | null;
  teamId: string | null;
  products: { productId?: string | null; name: string; quantity: number; unitPrice: number }[];
  source: string | null;
  nextFollowUpAt: string | null;
  lossReason: string | null;
  outcomeNote: string | null;
  orderId: string | null;
  wonAt: string | null;
  lostAt: string | null;
  createdAt: string;
  updatedAt: string;
  customer?: { id: string; name: string; nameKm: string | null } | null;
  canReassign?: boolean;
}
export interface Quotation {
  id: string;
  quoteNumber: string;
  opportunityId: string;
  status: string;
  currency: string;
  items: { productId?: string | null; name: string; quantity: number; unitPrice: number; lineTotal?: number }[];
  subtotal: number | null;
  taxRatePct: number;
  taxAmount: number | null;
  grandTotal: number | null;
  validUntil: string | null;
  documentId: string | null;
  orderId: string | null;
  createdAt: string;
}
export interface Activity {
  id: string;
  type: string;
  body: string;
  actorName: string | null;
  occurredAt: string;
}
export interface Task {
  id: string;
  type: string;
  title: string;
  description: string | null;
  dueAt: string | null;
  priority: string;
  status: string;
  ownerUserId: string | null;
  ownerUserName: string | null;
  customerId: string | null;
  customerName?: string | null;
  leadId: string | null;
  opportunityId: string | null;
  orderId: string | null;
  isOverdue?: boolean;
  completedAt: string | null;
}

// ───────────────────────── Language (shares the AutoBooks EN / ខ្មែរ toggle) ─────────────────────────

const KM: Record<string, string> = {
  'CRM & Customers': 'CRM និងអតិថិជន',
  Overview: 'ទិដ្ឋភាពទូទៅ',
  Leads: 'អតិថិជនសក្តានុពល',
  'Sales Pipeline': 'បំពង់លក់',
  Customers: 'អតិថិជន',
  'Tasks & Follow-ups': 'ការងារ និងការតាមដាន',
  Settings: 'ការកំណត់',
  'New lead': 'អតិថិជនសក្តានុពលថ្មី',
  'New customer': 'អតិថិជនថ្មី',
  'New task': 'ការងារថ្មី',
  'New opportunity': 'ឱកាសលក់ថ្មី',
  'Import CSV': 'នាំចូល CSV',
  Search: 'ស្វែងរក',
  Name: 'ឈ្មោះ',
  'Name (Khmer)': 'ឈ្មោះ (ខ្មែរ)',
  Phone: 'ទូរស័ព្ទ',
  Email: 'អ៊ីមែល',
  Business: 'ក្រុមហ៊ុន',
  Source: 'ប្រភព',
  Status: 'ស្ថានភាព',
  Owner: 'អ្នកទទួលខុសត្រូវ',
  Interest: 'ចំណាប់អារម្មណ៍',
  'Estimated value': 'តម្លៃប៉ាន់ស្មាន',
  Save: 'រក្សាទុក',
  Cancel: 'បោះបង់',
  Convert: 'បំលែងទៅឱកាសលក់',
  Assign: 'ចាត់តាំង',
  'Log activity': 'កត់ត្រាសកម្មភាព',
  Timeline: 'ប្រវត្តិទំនាក់ទំនង',
  'Lifetime purchases': 'ការទិញសរុប',
  'Total orders': 'ការបញ្ជាទិញសរុប',
  'Outstanding balance': 'សមតុល្យមិនទាន់បង់',
  'Last purchase': 'ការទិញចុងក្រោយ',
  Quotation: 'សម្រង់តម្លៃ',
  Quotations: 'សម្រង់តម្លៃ',
  'New quotation': 'សម្រង់តម្លៃថ្មី',
  'Customer accepted': 'អតិថិជនបានយល់ព្រម',
  'Due': 'ថ្ងៃកំណត់',
  Overdue: 'ហួសកំណត់',
  'Due today': 'ដល់កំណត់ថ្ងៃនេះ',
  Mine: 'របស់ខ្ញុំ',
  All: 'ទាំងអស់',
  Done: 'រួចរាល់',
  Contacts: 'អ្នកទំនាក់ទំនង',
  'Open pipeline': 'បំពង់លក់បើកចំហ',
  'Weighted pipeline': 'បំពង់លក់ថ្លឹងទម្ងន់',
  'Win rate': 'អត្រាឈ្នះ',
  'Lead conversion': 'អត្រាបំលែង',
  'New leads': 'អតិថិជនសក្តានុពលថ្មី',
  'Won deals': 'កិច្ចព្រមព្រៀងទទួលបាន',
  'Lead sources': 'ប្រភពអតិថិជន',
  'Salesperson performance': 'លទ្ធផលអ្នកលក់',
  'Pipeline by stage': 'បំពង់លក់តាមដំណាក់កាល',
  Duplicates: 'ទិន្នន័យស្ទួន',
  Merge: 'បញ្ចូលគ្នា',
  Export: 'នាំចេញ',
  Unassigned: 'មិនទាន់ចាត់តាំង',
  'Marketing consent': 'ការយល់ព្រមទទួលព័ត៌មាន',
};
const NexoraLang = createContext<'en' | 'km'>('en');
export const LangProvider = NexoraLang.Provider;
export function useT() {
  const lang = useContext(NexoraLang);
  return (s: string) => (lang === 'km' ? (KM[s] ?? s) : s);
}
export function useLang() {
  return useContext(NexoraLang);
}
export const stageLabel = (s: Pick<Stage, 'name' | 'nameKm'>, lang: 'en' | 'km') => (lang === 'km' && s.nameKm ? s.nameKm : s.name);

// ───────────────────────── Data ─────────────────────────

export function useCrmMe() {
  const company = useActiveCompany();
  return useQuery({ queryKey: ['crm', 'me', company?.id], queryFn: () => api<CrmMe>('/crm/me'), staleTime: 30_000 });
}

// ───────────────────────── Labels & formatting ─────────────────────────

export const LEAD_STATUS_META: Record<string, { label: string; km: string; cls: string }> = {
  NEW: { label: 'New', km: 'ថ្មី', cls: 'bg-sky-50 text-sky-700 ring-sky-200' },
  CONTACTED: { label: 'Contacted', km: 'បានទាក់ទង', cls: 'bg-amber-50 text-amber-800 ring-amber-200' },
  QUALIFIED: { label: 'Qualified', km: 'មានសក្តានុពល', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  DISQUALIFIED: { label: 'Disqualified', km: 'មិនសមស្រប', cls: 'bg-slate-100 text-slate-600 ring-slate-200' },
};
export const SOURCE_LABEL: Record<string, string> = {
  MANUAL: 'Manual',
  FACEBOOK: 'Facebook',
  MESSENGER: 'Messenger',
  WEBSITE: 'Website',
  SMART_FORM: 'Smart Form',
  REFERRAL: 'Referral',
  IMPORT: 'Import',
  SALES_INBOX: 'Sales Inbox',
  WALK_IN: 'Walk-in',
  PHONE: 'Phone',
};
export const TASK_TYPE_LABEL: Record<string, string> = {
  FOLLOW_UP: 'Follow-up',
  CALL: 'Call',
  QUOTATION_FOLLOW_UP: 'Quotation follow-up',
  PAYMENT_COLLECTION: 'Payment collection',
  SERVICE_FOLLOW_UP: 'Service follow-up',
  OTHER: 'Other',
};
export const QUOTE_STATUS_CLS: Record<string, string> = {
  DRAFT: 'bg-slate-100 text-slate-700',
  SENT: 'bg-sky-50 text-sky-700',
  ACCEPTING: 'bg-amber-50 text-amber-800',
  ACCEPTED: 'bg-emerald-50 text-emerald-700',
  REJECTED: 'bg-rose-50 text-rose-700',
  EXPIRED: 'bg-slate-100 text-slate-500',
};

export const money = (n: number | null | undefined, currency = 'USD') =>
  n === null || n === undefined
    ? '—'
    : currency === 'KHR'
      ? `៛${Math.round(n).toLocaleString('en-US')}`
      : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(n);

// ───────────────────────── Small UI pieces (Sales Inbox visual language) ─────────────────────────

export const cardCls = 'rounded-2xl border border-slate-200 bg-white';
export const btnPrimary = 'inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-50';
export const btnSecondary = 'inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-blue-200 bg-blue-50 px-4 text-sm font-semibold text-blue-700 transition-colors hover:bg-blue-100 disabled:opacity-50';
export const btnGhost = 'inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2.5 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50';
export const pillInput = 'h-10 rounded-xl border border-slate-200 bg-white px-3.5 text-sm font-medium text-slate-700 focus:border-blue-400 focus:outline-none';
export const fieldCls = 'h-10 w-full rounded-xl border border-slate-200 bg-white px-3.5 text-sm text-slate-800 focus:border-blue-400 focus:outline-none';
export const areaCls = 'w-full rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-800 focus:border-blue-400 focus:outline-none';

export function Field({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <label className={cx('block', className)}>
      <span className="mb-1 block text-[11px] font-semibold text-slate-500">{label}</span>
      {children}
    </label>
  );
}

export function Chip({ children, cls }: { children: ReactNode; cls?: string }) {
  return <span className={cx('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold ring-1 ring-transparent', cls ?? 'bg-slate-100 text-slate-700')}>{children}</span>;
}

export function LeadStatusChip({ status }: { status: string }) {
  const lang = useLang();
  const m = LEAD_STATUS_META[status] ?? { label: status, km: status, cls: 'bg-slate-100 text-slate-600 ring-slate-200' };
  return <span className={cx('inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold ring-1', m.cls)}>{lang === 'km' ? m.km : m.label}</span>;
}

export function Stat({ icon, label, value, hint, tone = 'indigo' }: { icon: string; label: string; value: ReactNode; hint?: ReactNode; tone?: 'indigo' | 'emerald' | 'amber' | 'rose' | 'sky' | 'slate' }) {
  const toneCls = { indigo: 'bg-indigo-50 text-indigo-600', emerald: 'bg-emerald-50 text-emerald-600', amber: 'bg-amber-50 text-amber-700', rose: 'bg-rose-50 text-rose-600', sky: 'bg-sky-50 text-sky-600', slate: 'bg-slate-100 text-slate-600' }[tone];
  return (
    <div className={cx(cardCls, 'flex items-start gap-3 p-4')}>
      <span className={cx('flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl', toneCls)}>
        <Icon name={icon} className="text-[20px]" />
      </span>
      <div className="min-w-0">
        <div className="text-[11px] font-semibold text-slate-500">{label}</div>
        <div className="mt-0.5 text-xl font-bold text-slate-900">{value}</div>
        {hint && <div className="mt-0.5 text-[11px] text-slate-500">{hint}</div>}
      </div>
    </div>
  );
}

export function SectionTitle({ icon, title, right }: { icon: string; title: string; right?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-5 py-3.5">
      <h2 className="flex items-center gap-2 text-sm font-bold text-slate-900">
        <Icon name={icon} className="text-[18px] text-indigo-600" /> {title}
      </h2>
      {right}
    </div>
  );
}

/** Right-hand slide-over panel used for lead / opportunity detail. */
export function Drawer({ open, onClose, title, children }: { open: boolean; onClose: () => void; title: string; children: ReactNode }) {
  useEffect(() => {
    if (!open) return;
    // Escape closes the drawer unless a modal on top of it is handling the key
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('[role="dialog"][aria-modal="true"]:not(aside)') && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[90] flex justify-end bg-slate-900/30" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside role="dialog" aria-modal="true" aria-label={title} className="flex h-full w-full max-w-xl flex-col overflow-hidden bg-slate-50 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 bg-white px-5 py-3.5">
          <h2 className="truncate text-sm font-bold text-slate-900">{title}</h2>
          <button type="button" onClick={onClose} className="rounded-full p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Close">
            <Icon name="close" className="text-[18px]" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5">{children}</div>
      </aside>
    </div>
  );
}

export function ActivityList({ items }: { items: Activity[] }) {
  if (!items.length) return <p className="py-4 text-center text-xs text-slate-500">No activity yet.</p>;
  const icon: Record<string, string> = { NOTE: 'sticky_note_2', CALL: 'call', MEETING: 'groups', EMAIL: 'mail', MESSAGE: 'chat', STAGE_CHANGE: 'swap_horiz', STATUS_CHANGE: 'flag', ASSIGNMENT: 'person_add', QUOTATION: 'request_quote', ORDER: 'shopping_cart', MERGE: 'merge', SYSTEM: 'info' };
  return (
    <ol className="space-y-2.5">
      {items.map((a) => (
        <li key={a.id} className="flex gap-2.5">
          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white text-slate-500 ring-1 ring-slate-200">
            <Icon name={icon[a.type] ?? 'info'} className="text-[15px]" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-xs text-slate-800">{a.body || a.type}</div>
            <div className="text-[10px] text-slate-500">
              {a.type.replace(/_/g, ' ').toLowerCase()} · {new Date(a.occurredAt).toLocaleString()}
              {a.actorName ? ` · ${a.actorName}` : ''}
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}
