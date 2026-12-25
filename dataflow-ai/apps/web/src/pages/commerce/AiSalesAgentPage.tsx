import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { Button, EmptyState, ErrorState, Icon, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtDateTime, fmtInt } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { useOrderAttention } from '@/lib/orderAlerts';
import { LinkedText, ToolTrail, money, type AiTurn, type ProductCardItem } from '@/components/commerce/AiAssist';
import { ProductCardGrid, SimulatedKhqrModal, TurnFeedbackBar, VoiceMicButton } from '@/components/commerce/AiStudioWidgets';
import { AiPlaygroundTab, AiTrainingTab, CustomerIntelligenceTab, KnowledgeBaseTab, LiveInboxTab, SalesAutomationTab } from '@/components/commerce/AiStudioTabs';

// ───────────────────────── Types ─────────────────────────

type Mode = 'SUGGEST' | 'AUTO';
type Tone = 'FRIENDLY' | 'FORMAL' | 'SHORT' | 'SALES';
type VoiceMode = 'TEXT_ONLY' | 'VOICE_ONLY' | 'TEXT_AND_VOICE';

interface Settings {
  enabled: boolean;
  mode: Mode;
  agentName: string;
  tone: Tone;
  defaultLanguage: 'km' | 'en' | 'zh';
  welcomeMessage: string;
  fallbackMessage: string;
  customInstructions: string;
  businessHours: string;
  businessInfo: string;
  maxDiscountPct: number;
  allowOrders: boolean;
  allowPayLinks: boolean;
  defaultWarehouseId: string | null;
  handoffKeywords: string[];
  model: string | null;
  temperature: number;
  maxOutputTokens: number;
  keepAlive: string;
  voiceMode: VoiceMode;
  asrProvider: string;
  ttsProvider: string;
  ttsVoice: string;
  ttsRate: number;
  workflowRules: Record<string, 'AUTO' | 'APPROVAL' | 'MANUAL'>;
  webChatEnabled: boolean;
  webChatSlug: string | null;
  webChatHoldMinutes: number;
  webChatMaxOrderTotal: number;
  webChatMaxDiscountPct: number;
  webChatMaxUnpaid: number;
  webChatMessageLimit: number;
  updatedByName: string | null;
  updatedAt: string | null;
}

interface Stats {
  days: number;
  answers: number;
  autoSent: number;
  draftsSent: number;
  draftsWaiting: number;
  draftsDiscarded: number;
  handoffs: number;
  failed: number;
  orders: number;
  ordersPaid: number;
  salesTotal: number;
  paidTotal: number;
  avgSeconds: number | null;
  handoffsOpen: number;
  draftsOpen: number;
}

interface Status {
  settings: Settings;
  model: string;
  defaultModel: string;
  llm: { reachable: boolean; installed: boolean; models: string[]; url: string };
  discountCapPct: number;
  sellerMaxPct: number;
  queue: number;
  webChatUrl: string | null;
  stats: Stats;
  canManage: boolean;
}

interface StudioAnalytics {
  days: number;
  kpis: {
    totalConversations: number;
    activeConversations: number;
    newLeads: number;
    qualifiedLeads: number;
    convertedOrders: number;
    aiRevenue: number;
    avgOrderValue: number;
    conversionRate: number;
    avgResponseSec: number | null;
    satisfactionPct: number | null;
    feedbackTotal: number;
    handoffRatePct: number;
    failedRequests: number;
    pendingPayments: number;
    completedPayments: number;
    knowledgeCount: number;
    trainingApprovedCount: number;
    productsCount: number;
  };
  dailyTrend: { date: string; conversations: number; answers: number; orders: number }[];
  languageDistribution: { km: number; en: number; zh: number };
  channelBreakdown: { name: string; count: number }[];
  funnel: { stage: string; count: number }[];
}

interface ChatMessage {
  role: 'customer' | 'agent';
  text: string;
  at: string;
  turnId?: string;
}

interface TestCartItem {
  productId: string;
  sku?: string | null;
  name: string;
  price: number;
  currency: string;
  quantity: number;
  imageUrl?: string | null;
}

interface TestChat {
  id: string;
  customerName: string;
  channel: string;
  preferredLang: 'km' | 'en' | 'zh';
  budget: string;
  interests: string[];
  pipelineStage: 'NEW_LEAD' | 'QUALIFIED' | 'PRODUCT_SELECTED' | 'AWAITING_PAYMENT' | 'COMPLETED';
  cartItems: TestCartItem[];
  paymentStatus: 'UNPAID' | 'AWAITING_PAYMENT' | 'SIMULATED_PAID';
  customerSummary: string;
  messages: ChatMessage[];
  updatedAt: string;
}

interface MemoryRow {
  id: string;
  kind: string;
  fact: string;
  confirmed?: boolean;
  createdAt: string;
}

interface FeedbackRow {
  id: string;
  turnId: string;
  rating: 'UP' | 'DOWN';
  correctedReply: string | null;
}

type ActivityItem = AiTurn & {
  conversation: { id: string; customerName: string; channel: string };
  order: { id: string; orderNumber: string; grandTotal: number; currency: string; paymentStatus: string } | null;
};

const TABS = ['overview', 'inbox', 'try', 'knowledge', 'customers', 'automation', 'training', 'playground', 'settings', 'activity'] as const;
type Tab = (typeof TABS)[number];

const card = 'rounded-2xl border border-slate-200 bg-white shadow-sm';
const field = 'h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100';
const STATUS_CHIP: Record<string, string> = {
  SENT: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  DRAFT: 'bg-purple-50 text-purple-700 ring-purple-200',
  PENDING: 'bg-sky-50 text-sky-700 ring-sky-200',
  HANDOFF: 'bg-amber-50 text-amber-800 ring-amber-200',
  DISCARDED: 'bg-slate-100 text-slate-500 ring-slate-200',
  SUPERSEDED: 'bg-slate-100 text-slate-500 ring-slate-200',
  FAILED: 'bg-rose-50 text-rose-700 ring-rose-200',
};

const STUDIO_STAGES = [
  { key: 'NEW_LEAD', label: 'New lead', km: 'អតិថិជនថ្មី' },
  { key: 'QUALIFIED', label: 'Qualified', km: 'បញ្ជាក់តម្រូវការ' },
  { key: 'PRODUCT_SELECTED', label: 'Product selected', km: 'ជ្រើសផលិតផល' },
  { key: 'AWAITING_PAYMENT', label: 'Awaiting payment', km: 'រង់ចាំបង់ប្រាក់' },
  { key: 'COMPLETED', label: 'Completed', km: 'បានបញ្ចប់' },
] as const;

// ───────────────────────── Main Studio Page ─────────────────────────

export default function AiSalesAgentPage() {
  const { t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const tab: Tab = (TABS as readonly string[]).includes(params.get('tab') ?? '') ? (params.get('tab') as Tab) : 'overview';
  const setTab = (next: Tab) => setParams(next === 'overview' ? {} : { tab: next }, { replace: true });
  const statusQ = useQuery({ queryKey: ['ai-agent', 'status', company?.id], queryFn: () => api<Status>('/sales/ai/status'), refetchInterval: 30_000 });
  const s = statusQ.data;
  const attention = useOrderAttention();

  const saveWorkflowRules = useMutation({
    mutationFn: (workflowRules: Record<string, 'AUTO' | 'APPROVAL' | 'MANUAL'>) => api('/sales/ai/settings', { method: 'PUT', body: { workflowRules } }),
    onSuccess: () => {
      toast.success(t('Workflow automation rules saved', 'បានរក្សាទុកច្បាប់ស្វ័យប្រវត្តិកម្ម'));
      void qc.invalidateQueries({ queryKey: ['ai-agent'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const tabs: [Tab, string, string][] = [
    ['overview', t('Overview', 'ទិដ្ឋភាពទូទៅ'), 'space_dashboard'],
    ['inbox', t('Live Inbox', 'ប្រអប់សារផ្ទាល់'), 'forum'],
    ['try', t('Try Agent', 'សាកល្បង AI'), 'chat'],
    ['knowledge', t('Knowledge', 'ចំណេះដឹង'), 'menu_book'],
    ['customers', t('Customers', 'អតិថិជន'), 'psychology'],
    ['automation', t('Automation', 'ស្វ័យប្រវត្តិកម្ម'), 'account_tree'],
    ['training', t('Training', 'បណ្តុះបណ្តាល'), 'model_training'],
    ['playground', t('Playground', 'ប្រៀបធៀបម៉ូដែល'), 'science'],
    ['settings', t('Settings', 'ការកំណត់'), 'tune'],
    ['activity', t('Activity', 'សកម្មភាព'), 'history'],
  ];

  return (
    <UserShell breadcrumb={t('AutoBooks AI Sales Studio', 'AutoBooks AI Sales Studio')}>
      <div className="mx-auto flex w-full max-w-[1520px] flex-col gap-5 px-space-lg py-space-lg">
        <AdminHero
          icon="smart_toy"
          title={t('AutoBooks AI Sales Studio', 'AutoBooks AI Sales Studio')}
          badge={s && <AgentBadge status={s} />}
          stats={
            s
              ? [
                  { icon: 'forum', label: t('AI Conversations (30d)', 'ការសន្ទនា AI (៣០ថ្ងៃ)'), value: fmtInt(s.stats.answers) },
                  { icon: 'shopping_bag', label: t('Converted Orders', 'ការបញ្ជាទិញដោយ AI'), value: fmtInt(s.stats.orders) },
                  { icon: 'paid', label: t('AI Sales Revenue', 'ចំណូលលក់ពី AI'), value: `$${fmtInt(s.stats.salesTotal)}` },
                  { icon: 'support_agent', label: t('Needs Human', 'ត្រូវការបុគ្គលិក'), value: fmtInt(s.stats.handoffsOpen) },
                ]
              : undefined
          }
        />

        <nav
          className="flex flex-wrap items-center gap-1 rounded-2xl bg-white p-1.5 shadow-sm ring-1 ring-slate-200/80"
          aria-label={t('AI Sales Studio navigation', 'ផ្នែក AutoBooks AI Sales Studio')}
        >
          {tabs.map(([k, label, icon]) => (
            <button
              key={k}
              type="button"
              aria-current={tab === k ? 'page' : undefined}
              onClick={() => setTab(k)}
              className={cx(
                'inline-flex h-9 items-center gap-1.5 rounded-xl px-3.5 text-xs font-bold transition',
                tab === k
                  ? 'bg-gradient-to-r from-indigo-600 to-purple-600 text-white shadow-sm'
                  : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900',
              )}
            >
              <Icon name={icon} className="text-[16px]" /> {label}
            </button>
          ))}
          {Boolean(attention?.ai) && (
            <Link
              to="/app/commerce?tab=orders"
              className="ml-auto inline-flex h-9 items-center gap-1.5 rounded-xl bg-red-600 px-3.5 text-xs font-bold text-white shadow-sm hover:bg-red-700"
            >
              <Icon name="shopping_bag" className="text-[16px]" />
              {t(`${attention!.ai} new order${attention!.ai === 1 ? '' : 's'} from AI chat`, `ការបញ្ជាទិញថ្មី ${attention!.ai} ពី AI`)}
            </Link>
          )}
        </nav>

        {statusQ.isLoading ? (
          <Skeleton className="h-72 rounded-2xl" />
        ) : statusQ.isError || !s ? (
          <ErrorState error={statusQ.error} onRetry={() => statusQ.refetch()} />
        ) : tab === 'overview' ? (
          <Overview status={s} onTab={setTab} />
        ) : tab === 'inbox' ? (
          <LiveInboxTab />
        ) : tab === 'try' ? (
          <TryAgentStudio status={s} />
        ) : tab === 'knowledge' ? (
          <KnowledgeBaseTab canManage={s.canManage} />
        ) : tab === 'customers' ? (
          <CustomerIntelligenceTab />
        ) : tab === 'automation' ? (
          <SalesAutomationTab
            workflowRules={s.settings.workflowRules}
            canManage={s.canManage}
            saving={saveWorkflowRules.isPending}
            onSaveRules={(rules) => saveWorkflowRules.mutate(rules)}
          />
        ) : tab === 'training' ? (
          <AiTrainingTab canManage={s.canManage} />
        ) : tab === 'playground' ? (
          <AiPlaygroundTab installedModels={s.llm.models} defaultModel={s.model} />
        ) : tab === 'settings' ? (
          <SettingsForm status={s} />
        ) : (
          <Activity />
        )}
      </div>
    </UserShell>
  );
}

function AgentBadge({ status: s }: { status: Status }) {
  const { t } = useI18n();
  const ok = s.llm.reachable && s.llm.installed;
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span
        className={cx(
          'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold ring-1',
          s.settings.enabled ? 'bg-emerald-50 text-emerald-700 ring-emerald-200' : 'bg-slate-100 text-slate-600 ring-slate-200',
        )}
      >
        <span className={cx('h-2 w-2 rounded-full', s.settings.enabled ? 'animate-pulse bg-emerald-500' : 'bg-slate-400')} />
        {s.settings.enabled
          ? s.settings.mode === 'AUTO'
            ? t('Online · Auto', 'អនឡាញ · ស្វ័យប្រវត្តិ')
            : t('Online · Suggest', 'អនឡាញ · ស្នើសារព្រាង')
          : t('Offline', 'បិទ')}
      </span>
      <span
        className={cx(
          'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-bold ring-1',
          ok ? 'bg-indigo-50 text-indigo-700 ring-indigo-200' : 'bg-rose-50 text-rose-700 ring-rose-200',
        )}
      >
        <Icon name="memory" className="text-[13px]" /> {s.model}
        {ok ? '' : ` · ${!s.llm.reachable ? t('offline', 'បិទ') : t('not installed', 'មិនទាន់ដំឡើង')}`}
      </span>
    </span>
  );
}

// ───────────────────────── 1. Overview Dashboard ─────────────────────────

function Overview({ status: s, onTab }: { status: Status; onTab: (t: Tab) => void }) {
  const { t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const [days, setDays] = useState(30);
  const [channel, setChannel] = useState('');

  const analyticsQ = useQuery({
    queryKey: ['ai-studio', 'analytics', company?.id, days, channel],
    queryFn: () => api<StudioAnalytics>('/sales/ai/analytics/studio', { query: { days, channel: channel || undefined } }),
  });

  const save = useMutation({
    mutationFn: (body: Partial<Settings>) => api('/sales/ai/settings', { method: 'PUT', body }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['ai-agent'] }),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const preload = useMutation({
    mutationFn: () => api<{ model: string; ms: number }>('/sales/ai/models/preload', { method: 'POST', body: { model: s.model } }),
    onSuccess: (r) => toast.success(t(`Preloaded ${r.model} into memory in ${(r.ms / 1000).toFixed(1)}s`, `បានផ្ទុក ${r.model} ក្នុងអង្គចងចាំ (${(r.ms / 1000).toFixed(1)}s)`)),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const a = analyticsQ.data;
  const k = a?.kpis;
  const ok = s.llm.reachable && s.llm.installed;

  const kpiCards: [string, string, string | number, string?][] = [
    ['forum', t('Total Conversations', 'ការសន្ទនាសរុប'), k ? fmtInt(k.totalConversations) : '—', k ? `${k.activeConversations} ${t('active', 'សកម្ម')}` : undefined],
    ['person_add', t('Leads & Qualified', 'អតិថិជនថ្មី & បញ្ជាក់'), k ? `${k.newLeads} / ${k.qualifiedLeads}` : '—'],
    ['shopping_bag', t('Converted Orders', 'ការបញ្ជាទិញបានបម្លែង'), k ? fmtInt(k.convertedOrders) : '—', k ? `${k.conversionRate}% ${t('conv.', 'បម្លែង')}` : undefined],
    ['paid', t('AI-Generated Revenue', 'ចំណូលពី AI'), k ? `$${k.aiRevenue.toFixed(2)}` : '—', k ? `AOV $${k.avgOrderValue.toFixed(2)}` : undefined],
    ['timer', t('Avg Response Time', 'ពេលឆ្លើយជាមធ្យម'), k?.avgResponseSec != null ? `${k.avgResponseSec}s` : '—'],
    ['thumb_up', t('Satisfaction Score', 'ភាពពេញចិត្ត'), k?.satisfactionPct != null ? `${k.satisfactionPct}%` : '—', k ? `${k.feedbackTotal} ${t('rated', 'វាយតម្លៃ')}` : undefined],
    ['support_agent', t('Human Takeover Rate', 'អត្រាបញ្ជូនទៅបុគ្គលិក'), k ? `${k.handoffRatePct}%` : '—', k?.failedRequests ? `${k.failedRequests} ${t('failed', 'បរាជ័យ')}` : undefined],
    ['verified', t('Payments (Paid / Pending)', 'ការបង់ប្រាក់ (បង់រួច / រង់ចាំ)'), k ? `${k.completedPayments} / ${k.pendingPayments}` : '—'],
  ];

  const maxTrend = Math.max(1, ...(a?.dailyTrend.map((d) => Math.max(d.conversations, d.answers, d.orders)) ?? [1]));
  const totalLang = (a?.languageDistribution.km ?? 0) + (a?.languageDistribution.en ?? 0) + (a?.languageDistribution.zh ?? 0);

  return (
    <div className="flex flex-col gap-5">
      {/* Filters & Quick Launch Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {([7, 30, 90] as const).map((d) => (
            <button
              key={d}
              type="button"
              onClick={() => setDays(d)}
              className={cx('h-8 rounded-full px-3 text-xs font-bold transition', days === d ? 'bg-indigo-600 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50')}
            >
              {t(`Last ${d}d`, `${d} ថ្ងៃចុងក្រោយ`)}
            </button>
          ))}
          <select value={channel} onChange={(e) => setChannel(e.target.value)} className={cx(field, 'h-8 w-44 text-xs')}>
            <option value="">{t('All channels', 'គ្រប់ប៉ុស្តិ៍')}</option>
            <option value="FACEBOOK_MESSENGER">Facebook Messenger</option>
            <option value="FACEBOOK_COMMENT">Facebook Comments</option>
            <option value="TELEGRAM">Telegram</option>
            <option value="TIKTOK_COMMENT">TikTok Comments</option>
          </select>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" icon="chat" onClick={() => onTab('try')}>
            {t('Open Try Agent Studio', 'បើកសាកល្បង AI Studio')}
          </Button>
          <Button size="sm" variant="secondary" icon="science" onClick={() => onTab('playground')}>
            {t('Compare Models', 'ប្រៀបធៀបម៉ូដែល')}
          </Button>
          <Button size="sm" variant="secondary" icon="menu_book" onClick={() => onTab('knowledge')}>
            {t(`Knowledge (${k?.knowledgeCount ?? 0})`, `ចំណេះដឹង (${k?.knowledgeCount ?? 0})`)}
          </Button>
        </div>
      </div>

      {/* Real DB KPI Grid */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {kpiCards.map(([icon, label, value, sub]) => (
          <div key={label} className={cx(card, 'p-4')}>
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-500">{label}</span>
              <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                <Icon name={icon} className="text-[18px]" />
              </span>
            </div>
            <div className="mt-2 text-2xl font-extrabold text-slate-900">{value}</div>
            {sub && <div className="mt-0.5 text-[11px] font-semibold text-slate-400">{sub}</div>}
          </div>
        ))}
      </div>

      <div className="grid gap-5 xl:grid-cols-[1fr_380px]">
        <div className="flex flex-col gap-5">
          {/* Trend & Conversion Funnel */}
          <div className="grid gap-5 lg:grid-cols-2">
            <section className={cx(card, 'p-5')}>
              <h3 className="text-sm font-bold text-slate-900">{t('14-Day Activity Trend (Conversations & AI Replies)', 'និន្នាការ ១៤ ថ្ងៃចុងក្រោយ')}</h3>
              <div className="mt-4 flex h-36 items-end gap-1.5">
                {(a?.dailyTrend ?? []).map((d) => {
                  const hConv = Math.max(4, Math.round((d.conversations / maxTrend) * 100));
                  const hAns = Math.max(4, Math.round((d.answers / maxTrend) * 100));
                  return (
                    <div key={d.date} className="group flex flex-1 flex-col items-center gap-1" title={`${d.date}: ${d.conversations} convs, ${d.answers} AI replies, ${d.orders} orders`}>
                      <div className="flex h-28 w-full items-end justify-center gap-0.5">
                        <div className="w-2 rounded-t bg-indigo-200 transition group-hover:bg-indigo-400" style={{ height: `${hConv}%` }} />
                        <div className="w-2 rounded-t bg-purple-600 transition group-hover:bg-purple-700" style={{ height: `${hAns}%` }} />
                      </div>
                      <span className="text-[9px] text-slate-400">{d.date.slice(8)}</span>
                    </div>
                  );
                })}
              </div>
              <div className="mt-2 flex items-center gap-4 text-[11px] text-slate-500">
                <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-indigo-200" /> {t('Conversations', 'ការសន្ទនា')}</span>
                <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-purple-600" /> {t('AI Replies', 'ចម្លើយ AI')}</span>
              </div>
            </section>

            <section className={cx(card, 'p-5')}>
              <h3 className="text-sm font-bold text-slate-900">{t('Sales Conversion Funnel & Languages', 'ជំហានបម្លែងការលក់ និងភាសា')}</h3>
              <div className="mt-3 space-y-2.5">
                {(a?.funnel ?? []).map((f, idx) => {
                  const top = Math.max(1, a?.funnel?.[0]?.count ?? 1);
                  const pct = Math.round((f.count / top) * 100);
                  return (
                    <div key={f.stage}>
                      <div className="flex justify-between text-xs font-semibold text-slate-700">
                        <span>{f.stage}</span>
                        <span>{f.count} ({pct}%)</span>
                      </div>
                      <div className="mt-1 h-2 overflow-hidden rounded-full bg-slate-100">
                        <div
                          className={cx('h-full rounded-full', idx === 0 ? 'bg-indigo-500' : idx === 1 ? 'bg-purple-500' : idx === 2 ? 'bg-sky-500' : 'bg-emerald-500')}
                          style={{ width: `${Math.max(f.count > 0 ? 6 : 0, pct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-3 text-xs">
                {[
                  ['Khmer (ខ្មែរ)', a?.languageDistribution.km ?? 0, 'bg-indigo-50 text-indigo-700'],
                  ['English', a?.languageDistribution.en ?? 0, 'bg-sky-50 text-sky-700'],
                  ['中文', a?.languageDistribution.zh ?? 0, 'bg-purple-50 text-purple-700'],
                ].map(([label, cnt, cls]) => (
                  <span key={String(label)} className={cx('rounded-full px-2.5 py-1 font-bold', String(cls))}>
                    {label}: {cnt} {totalLang > 0 ? `(${Math.round((Number(cnt) / totalLang) * 100)}%)` : ''}
                  </span>
                ))}
              </div>
            </section>
          </div>

          {/* Agent Control Switch */}
          <section className={cx(card, 'flex flex-col gap-4 p-5')}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-slate-900">{t('AI Salesperson Control', 'ការគ្រប់គ្រងភ្នាក់ងារលក់ AI')}</h2>
                <p className="text-xs text-slate-500">
                  {t('Works across Facebook, Telegram, TikTok and Sales Inbox using live catalog, stock and Bakong KHQR.', 'ដំណើរការលើ Facebook, Telegram, TikTok និងប្រអប់សារលក់ ដោយប្រើកាតាឡុក ស្តុក និង Bakong KHQR ពិត។')}
                </p>
              </div>
              <label className={cx('inline-flex items-center gap-2 text-sm font-bold', !s.canManage && 'opacity-60')}>
                <input
                  type="checkbox"
                  className="h-5 w-5 accent-indigo-600"
                  disabled={!s.canManage || save.isPending}
                  checked={s.settings.enabled}
                  onChange={(e) => save.mutate({ enabled: e.target.checked })}
                />
                {s.settings.enabled ? t('Agent Online', 'AI កំពុងបើក') : t('Agent Offline', 'AI កំពុងបិទ')}
              </label>
            </div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              {(
                [
                  ['SUGGEST', 'edit_note', t('Suggest Mode (Human-in-the-loop)', 'របៀបស្នើ (បុគ្គលិកពិនិត្យ)'), t('AI drafts replies, product cards and orders; staff approve before sending.', 'AI រៀបចំសារ និងការបញ្ជាទិញ ហើយបុគ្គលិកពិនិត្យមុនផ្ញើ។')],
                  ['AUTO', 'bolt', t('Auto Sales Mode', 'របៀបលក់ស្វ័យប្រវត្តិ'), t('AI replies naturally, recommends real products, creates confirmed orders and sends KHQR.', 'AI ឆ្លើយ ណែនាំផលិតផល បង្កើតការបញ្ជាទិញ និងផ្ញើ KHQR ដោយស្វ័យប្រវត្តិ។')],
                ] as const
              ).map(([mode, icon, label, help]) => (
                <button
                  key={mode}
                  type="button"
                  disabled={!s.canManage || save.isPending}
                  onClick={() => save.mutate({ mode })}
                  className={cx(
                    'flex items-start gap-3 rounded-xl border p-3 text-left transition disabled:cursor-not-allowed',
                    s.settings.mode === mode ? 'border-indigo-500 bg-indigo-50/60 ring-2 ring-indigo-100' : 'border-slate-200 hover:border-indigo-300',
                  )}
                >
                  <Icon name={icon} className="mt-0.5 text-[20px] text-indigo-600" />
                  <span>
                    <strong className="block text-sm text-slate-900">{label}</strong>
                    <span className="text-xs text-slate-500">{help}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        </div>

        {/* Right Aside: Model Residency & Safety */}
        <aside className="flex flex-col gap-5">
          <section className={cx(card, 'p-5 text-sm')}>
            <h2 className="mb-3 flex items-center gap-2 text-base font-bold text-slate-900">
              <Icon name="memory" className="text-[20px] text-indigo-600" /> {t('Local AI Inference Engine', 'ម៉ាស៊ីន AI ក្នុងស្រុក')}
            </h2>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
              <dt className="text-slate-500">{t('Active Model', 'ម៉ូដែលសកម្ម')}</dt>
              <dd className="font-bold text-slate-900">{s.model}</dd>
              <dt className="text-slate-500">{t('Status', 'ស្ថានភាព')}</dt>
              <dd className={cx('font-bold', ok ? 'text-emerald-700' : 'text-rose-700')}>
                {ok ? t('Online (Ollama Local)', 'អនឡាញ (Ollama)') : !s.llm.reachable ? t('Server offline', 'ម៉ាស៊ីនបិទ') : t('Model not installed', 'មិនទាន់ដំឡើង')}
              </dd>
              <dt className="text-slate-500">{t('Keep-Alive', 'រក្សាក្នុង VRAM')}</dt>
              <dd className="font-semibold text-slate-800">{s.settings.keepAlive}</dd>
              <dt className="text-slate-500">{t('Queue', 'ជួររង់ចាំ')}</dt>
              <dd className="font-semibold text-slate-800">{s.queue}</dd>
            </dl>
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" icon="bolt" loading={preload.isPending} disabled={!ok} onClick={() => preload.mutate()}>
                {t('Preload Model into VRAM', 'ផ្ទុកម៉ូដែលទុកជាមុន')}
              </Button>
            </div>
            <p className="mt-2.5 text-[11px] leading-relaxed text-slate-500">
              {t('Preloading keeps weights warm in GPU/RAM to eliminate 6–11s cold-start delays. Test Qwen2.5-7B vs Qwen3-8B in AI Playground.', 'ការផ្ទុកទុកជាមុនជួយកាត់បន្ថយពេលរង់ចាំ។ សាកល្បងប្រៀបធៀប Qwen2.5-7B ជាមួយ Qwen3-8B ក្នុង Playground។')}
            </p>
          </section>

          <section className={cx(card, 'p-5')}>
            <h2 className="mb-2.5 flex items-center gap-2 text-base font-bold text-slate-900">
              <Icon name="verified_user" className="text-[20px] text-emerald-600" /> {t('Enterprise Guardrails', 'ប្រព័ន្ធការពារសុវត្ថិភាព AI')}
            </h2>
            <ul className="space-y-2 text-xs text-slate-600">
              {[
                t('Zero invented products or prices — grounded strictly in your PostgreSQL catalog.', 'មិនបង្កើតផលិតផល ឬតម្លៃដោយខ្លួនឯង — ផ្អែកលើមូលដ្ឋានទិន្នន័យពិត។'),
                t(`Discount capped at ${s.discountCapPct}% (never exceeds seller limit ${s.sellerMaxPct}%).`, `ការបញ្ចុះតម្លៃកំណត់ត្រឹម ${s.discountCapPct}%។`),
                t('Payments are verified only via Bakong/bank API — never from customer screenshots.', 'ការបង់ប្រាក់ផ្ទៀងផ្ទាត់តាមធនាគារ Bakong ប៉ុណ្ណោះ។'),
                t('Test Studio simulates KHQR and orders without touching real accounting.', 'Test Studio គ្រាន់តែសាកល្បង មិនប៉ះពាល់គណនេយ្យពិតទេ។'),
              ].map((line) => (
                <li key={line} className="flex gap-1.5">
                  <Icon name="check_circle" className="mt-px shrink-0 text-[15px] text-emerald-600" /> {line}
                </li>
              ))}
            </ul>
          </section>
        </aside>
      </div>
    </div>
  );
}

// ───────────────────────── 3. Try Agent (3-Panel Sales Studio) ─────────────────────────

const SAMPLES = [
  'បងមាន Laptop ក្រោម $500 អត់?',
  'សួស្តីបង មានផលិតផលអ្វីខ្លះលក់?',
  'Do you have this in stock? Can I get a discount?',
  '你好，请问有什么推荐的产品吗？',
];

function TryAgentStudio({ status: s }: { status: Status }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const company = useActiveCompany();
  const chatsQ = useQuery({ queryKey: ['ai-agent', 'chats', company?.id], queryFn: () => api<{ items: TestChat[] }>('/sales/ai/test-chats') });
  const [chatId, setChatId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [showRightPanel, setShowRightPanel] = useState(true);

  const chats = chatsQ.data?.items ?? [];
  const filteredChats = chats.filter((c) => {
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return c.customerName.toLowerCase().includes(q) || c.messages.some((m) => m.text.toLowerCase().includes(q));
  });

  useEffect(() => {
    if (!chatId && chats.length) setChatId(chats[0].id);
  }, [chats, chatId]);

  const create = useMutation({
    mutationFn: () =>
      api<{ chat: TestChat }>('/sales/ai/test-chats', {
        method: 'POST',
        body: { customerName: `Customer ${String(chats.length + 1).padStart(3, '0')}` },
      }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ['ai-agent', 'chats'] });
      setChatId(r.chat.id);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api(`/sales/ai/test-chats/${id}`, { method: 'DELETE' }),
    onSuccess: async () => {
      setChatId(null);
      await qc.invalidateQueries({ queryKey: ['ai-agent', 'chats'] });
    },
  });

  const ok = s.llm.reachable && s.llm.installed;

  return (
    <div className={cx('grid gap-4', showRightPanel ? 'xl:grid-cols-[260px_1fr_320px] lg:grid-cols-[240px_1fr]' : 'lg:grid-cols-[260px_1fr]')}>
      {/* LEFT PANEL: Conversation Management */}
      <section className={cx(card, 'flex max-h-[700px] flex-col gap-2.5 p-3')}>
        <Button size="sm" icon="add_comment" loading={create.isPending} onClick={() => create.mutate()} className="w-full justify-center">
          {t('+ New chat', '+ ការជជែកថ្មី')}
        </Button>
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('Search conversations…', 'ស្វែងរកការសន្ទនា…')}
          className="h-9 w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs focus:border-indigo-400 focus:bg-white focus:outline-none"
        />
        <div className="text-[11px] font-bold uppercase tracking-wide text-slate-400 px-1">
          {t('Conversations', 'ការសន្ទនា')} ({filteredChats.length})
        </div>
        {filteredChats.length === 0 && !chatsQ.isLoading && (
          <p className="p-2 text-xs text-slate-500">{t('Click + New chat to test your AI salesperson.', 'ចុច + ការជជែកថ្មី ដើម្បីសាកល្បង AI។')}</p>
        )}
        <ul className="flex-1 space-y-1 overflow-y-auto pr-0.5">
          {filteredChats.map((c) => {
            const lastMsg = [...c.messages].reverse().find((m) => m.role === 'customer')?.text ?? t('New conversation', 'ការសន្ទនាថ្មី');
            const active = c.id === chatId;
            return (
              <li
                key={c.id}
                className={cx(
                  'group flex items-center gap-1 rounded-xl border transition',
                  active ? 'border-indigo-200 bg-indigo-50/80' : 'border-transparent hover:bg-slate-50',
                )}
              >
                <button type="button" onClick={() => setChatId(c.id)} className="min-w-0 flex-1 px-2.5 py-2 text-left">
                  <div className="flex items-center justify-between gap-1">
                    <span className="truncate text-xs font-bold text-slate-900">{c.customerName}</span>
                    {c.cartItems.length > 0 && (
                      <span className="shrink-0 rounded-full bg-purple-100 px-1.5 py-0.5 text-[9px] font-bold text-purple-700">
                        {c.cartItems.reduce((sum, i) => sum + i.quantity, 0)} 🛍
                      </span>
                    )}
                  </div>
                  <span className="mt-0.5 block truncate text-[11px] text-slate-500">{lastMsg}</span>
                  <span className="mt-0.5 block text-[10px] text-slate-400">{fmtDateTime(c.updatedAt)}</span>
                </button>
                <button
                  type="button"
                  aria-label={t('Delete chat', 'លុបការជជែក')}
                  onClick={() => remove.mutate(c.id)}
                  className="px-1.5 text-slate-300 opacity-0 transition hover:text-rose-600 group-hover:opacity-100"
                >
                  <Icon name="delete" className="text-[16px]" />
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      {/* CENTER + RIGHT PANELS */}
      {chatId ? (
        <StudioChatWorkspace
          key={chatId}
          chatId={chatId}
          ready={ok}
          settings={s.settings}
          showRightPanel={showRightPanel}
          onToggleRightPanel={() => setShowRightPanel((v) => !v)}
        />
      ) : (
        <section className={cx(card, 'p-12 lg:col-span-2')}>
          <EmptyState
            icon="smart_toy"
            title={t('AutoBooks AI Sales Studio', 'AutoBooks AI Sales Studio')}
            description={t('Start a new test conversation to experience interactive product cards, Khmer voice, customer intelligence, shopping cart and simulated KHQR.', 'ចាប់ផ្តើមការជជែកថ្មី ដើម្បីសាកល្បងកាតផលិតផល សំឡេងខ្មែរ ព័ត៌មានអតិថិជន កន្ត្រក និង KHQR សាកល្បង។')}
          />
        </section>
      )}
    </div>
  );
}

function StudioChatWorkspace({
  chatId,
  ready,
  settings,
  showRightPanel,
  onToggleRightPanel,
}: {
  chatId: string;
  ready: boolean;
  settings: Settings;
  showRightPanel: boolean;
  onToggleRightPanel: () => void;
}) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['ai-agent', 'chat', chatId],
    queryFn: () => api<{ chat: TestChat; turns: AiTurn[]; memories: MemoryRow[]; feedbackByTurn: Record<string, FeedbackRow> }>(`/sales/ai/test-chats/${chatId}`),
  });

  const [text, setText] = useState('');
  const [optimistic, setOptimistic] = useState<string | null>(null);
  const [openTrace, setOpenTrace] = useState<string | null>(null);
  const [addingProductId, setAddingProductId] = useState<string | null>(null);
  const [khqrModal, setKhqrModal] = useState<{ open: boolean; reference: string; amount: number; currency: string }>({
    open: false,
    reference: '',
    amount: 0,
    currency: 'USD',
  });
  const end = useRef<HTMLDivElement>(null);

  const send = useMutation({
    mutationFn: (message: string) => api<{ chat: TestChat; error: string | null }>(`/sales/ai/test-chats/${chatId}/messages`, { method: 'POST', body: { text: message } }),
    onMutate: (message) => {
      setOptimistic(message);
      setText('');
    },
    onSuccess: async (r) => {
      if (r.error) toast.error(r.error);
      await qc.invalidateQueries({ queryKey: ['ai-agent', 'chat', chatId] });
      void qc.invalidateQueries({ queryKey: ['ai-agent', 'chats'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
    onSettled: () => setOptimistic(null),
  });

  const updateCart = useMutation({
    mutationFn: (items: { productId: string; quantity: number }[]) => api<{ chat: TestChat }>(`/sales/ai/test-chats/${chatId}/cart`, { method: 'PUT', body: { items } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['ai-agent', 'chat', chatId] });
      void qc.invalidateQueries({ queryKey: ['ai-agent', 'chats'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
    onSettled: () => setAddingProductId(null),
  });

  const updateProfile = useMutation({
    mutationFn: (body: Partial<Pick<TestChat, 'customerName' | 'preferredLang' | 'budget' | 'pipelineStage' | 'customerSummary'>>) =>
      api<{ chat: TestChat }>(`/sales/ai/test-chats/${chatId}/profile`, { method: 'PATCH', body }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['ai-agent', 'chat', chatId] });
      void qc.invalidateQueries({ queryKey: ['ai-agent', 'chats'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const simKhqr = useMutation({
    mutationFn: (action: 'generate' | 'mark_paid' | 'reset') =>
      api<{ chat: TestChat; khqr: { reference: string; amount: number; currency: string } }>(`/sales/ai/test-chats/${chatId}/simulate-khqr`, {
        method: 'POST',
        body: { action },
      }),
    onSuccess: async (r, action) => {
      await qc.invalidateQueries({ queryKey: ['ai-agent', 'chat', chatId] });
      if (action === 'generate') {
        setKhqrModal({ open: true, reference: r.khqr.reference, amount: r.khqr.amount, currency: r.khqr.currency });
      } else if (action === 'mark_paid') {
        toast.success(t('Simulated payment verified! Pipeline moved to Completed.', 'បានផ្ទៀងផ្ទាត់ការបង់ប្រាក់សាកល្បង!'));
      }
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const feedback = useMutation({
    mutationFn: (p: { turnId: string; rating: 'UP' | 'DOWN'; correctedReply?: string; reason?: string }) =>
      api(`/sales/ai/turns/${p.turnId}/feedback`, { method: 'POST', body: { rating: p.rating, correctedReply: p.correctedReply, reason: p.reason } }),
    onSuccess: async (_, vars) => {
      toast.success(vars.rating === 'UP' ? t('Saved positive example to AI Training', 'បានរក្សាទុកឧទាហរណ៍ល្អ') : t('Correction saved to AI Training dataset', 'បានរក្សាទុកការកែលម្អ'));
      await qc.invalidateQueries({ queryKey: ['ai-agent', 'chat', chatId] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const chat = q.data?.chat;
  const messages = chat?.messages ?? [];
  const turns = new Map((q.data?.turns ?? []).map((x) => [x.id, x]));
  const feedbackByTurn = q.data?.feedbackByTurn ?? {};
  const memories = q.data?.memories ?? [];

  useEffect(() => {
    end.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, optimistic]);

  const submit = (message: string) => message.trim() && !send.isPending && send.mutate(message.trim());

  const handleAddProduct = (p: ProductCardItem) => {
    if (!chat) return;
    setAddingProductId(p.productId);
    const existing = chat.cartItems.find((i) => i.productId === p.productId);
    const next = existing
      ? chat.cartItems.map((i) => (i.productId === p.productId ? { productId: i.productId, quantity: Math.min(99, i.quantity + 1) } : { productId: i.productId, quantity: i.quantity }))
      : [...chat.cartItems.map((i) => ({ productId: i.productId, quantity: i.quantity })), { productId: p.productId, quantity: 1 }];
    updateCart.mutate(next);
    toast.success(t(`Added ${p.name} to order`, `បានបន្ថែម ${p.name} ទៅការបញ្ជាទិញ`));
  };

  const adjustCartQty = (productId: string, delta: number) => {
    if (!chat) return;
    const next = chat.cartItems
      .map((i) => ({ productId: i.productId, quantity: i.productId === productId ? i.quantity + delta : i.quantity }))
      .filter((i) => i.quantity > 0);
    updateCart.mutate(next);
  };

  const cartTotal = (chat?.cartItems ?? []).reduce((sum, i) => sum + i.price * i.quantity, 0);
  const cartCurrency = chat?.cartItems?.[0]?.currency ?? 'USD';
  const ttsLang = chat?.preferredLang === 'zh' ? 'zh-CN' : chat?.preferredLang === 'en' ? 'en-US' : 'km-KH';

  return (
    <>
      {/* CENTER PANEL: AI Sales Chat */}
      <section className={cx(card, 'flex h-[700px] flex-col overflow-hidden')}>
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-600 to-purple-600 text-white shadow-sm">
              <Icon name="smart_toy" className="text-[20px]" />
            </div>
            <div>
              <div className="text-sm font-bold text-slate-900">{settings.agentName}</div>
              <div className="text-[11px] text-slate-500">
                {t('Grounded in real catalog, stock & Knowledge Base', 'ផ្អែកលើកាតាឡុក ស្តុក និងចំណេះដឹងពិត')}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[11px] font-bold text-amber-800 ring-1 ring-amber-200">
              {t('Test mode', 'របៀបសាកល្បង')}
            </span>
            <button
              type="button"
              onClick={onToggleRightPanel}
              title={t('Toggle Customer Intelligence panel', 'បើក/បិទផ្ទាំងព័ត៌មានអតិថិជន')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50"
            >
              <Icon name={showRightPanel ? 'right_panel_close' : 'right_panel_open'} className="text-[18px]" />
            </button>
          </div>
        </header>

        <div className="flex-1 space-y-4 overflow-y-auto bg-slate-50/70 p-4">
          {q.isLoading ? (
            <Skeleton className="h-24 w-2/3 rounded-2xl" />
          ) : (
            messages.length === 0 &&
            !optimistic && (
              <div className="flex flex-col items-center gap-3 py-10 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600">
                  <Icon name="auto_awesome" className="text-[26px]" />
                </div>
                <p className="max-w-md text-sm text-slate-600">
                  {t('Ask as a real customer in Khmer, English or Chinese — products appear as interactive cards you can add directly to the order.', 'សួរដូចអតិថិជនពិតជាភាសាខ្មែរ អង់គ្លេស ឬចិន — ផលិតផលនឹងបង្ហាញជាកាតដែលអាចចុចបន្ថែមទៅការបញ្ជាទិញ។')}
                </p>
                <div className="flex flex-wrap justify-center gap-2">
                  {SAMPLES.map((x) => (
                    <button
                      key={x}
                      type="button"
                      disabled={!ready}
                      onClick={() => submit(x)}
                      className="rounded-full bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 shadow-sm ring-1 ring-slate-200 transition hover:ring-indigo-400 disabled:opacity-50"
                    >
                      {x}
                    </button>
                  ))}
                </div>
              </div>
            )
          )}

          {messages.map((m, i) => {
            const turn = m.turnId ? turns.get(m.turnId) : undefined;
            const productItems = turn ? turn.actions.flatMap((a) => (a.type === 'PRODUCTS' ? a.items : [])) : [];
            // When interactive Product Cards are rendered, show the clean conversational replyText so we don't duplicate raw URL bullets!
            const displayText = m.role === 'agent' && turn && productItems.length > 0 && turn.replyText ? turn.replyText : m.text;
            const fb = turn ? feedbackByTurn[turn.id] : undefined;

            return (
              <div key={i} className={cx('flex flex-col', m.role === 'customer' ? 'items-end' : 'items-start')}>
                <div
                  className={cx(
                    'max-w-[85%] whitespace-pre-wrap break-words rounded-2xl px-4 py-2.5 text-sm leading-relaxed shadow-sm',
                    m.role === 'customer'
                      ? 'rounded-br-sm bg-gradient-to-r from-indigo-600 to-purple-600 text-white'
                      : 'rounded-bl-sm bg-white text-slate-800 ring-1 ring-slate-200/80',
                  )}
                >
                  <LinkedText text={displayText} linkClassName={m.role === 'customer' ? 'text-white' : 'text-indigo-700'} />
                </div>

                {/* Interactive Product Cards grounded in PostgreSQL */}
                {m.role === 'agent' && productItems.length > 0 && (
                  <div className="w-full max-w-[92%]">
                    <ProductCardGrid items={productItems} onAddToOrder={handleAddProduct} addingId={addingProductId} />
                  </div>
                )}

                {turn && (
                  <div className="mt-1 max-w-[92%]">
                    <TurnFeedbackBar
                      replyText={displayText}
                      turnId={turn.id}
                      existingRating={fb?.rating ?? null}
                      existingCorrection={fb?.correctedReply ?? null}
                      ttsLang={ttsLang}
                      ttsRate={settings.ttsRate}
                      submitting={feedback.isPending}
                      onSubmitFeedback={(payload) => feedback.mutate(payload)}
                    />
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
                      <span>{(turn.latencyMs / 1000).toFixed(1)}s · {turn.model}</span>
                      {turn.handoffReason && <span className="font-semibold text-amber-700">· {t('Handoff', 'បញ្ជូនទៅបុគ្គលិក')}: {turn.handoffReason}</span>}
                      {turn.toolLog.length > 0 && (
                        <button type="button" onClick={() => setOpenTrace(openTrace === turn.id ? null : turn.id)} className="font-semibold text-indigo-600 hover:underline">
                          · {openTrace === turn.id ? t('Hide tools', 'លាក់ជំហាន') : t(`${turn.toolLog.length} tools & RAG`, `${turn.toolLog.length} ជំហាន`)}
                        </button>
                      )}
                    </div>
                    {openTrace === turn.id && <ToolTrail log={turn.toolLog} className="mt-1.5 rounded-xl bg-white p-2.5 ring-1 ring-slate-200" />}
                  </div>
                )}
              </div>
            );
          })}

          {optimistic && (
            <>
              <div className="flex justify-end">
                <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-gradient-to-r from-indigo-600 to-purple-600 px-4 py-2.5 text-sm text-white">
                  {optimistic}
                </div>
              </div>
              <div className="inline-flex items-center gap-2 rounded-full bg-white px-3.5 py-2 text-xs font-semibold text-indigo-700 shadow-sm ring-1 ring-indigo-100">
                <span className="h-2 w-2 animate-bounce rounded-full bg-indigo-500" />
                <span className="h-2 w-2 animate-bounce rounded-full bg-purple-500 [animation-delay:120ms]" />
                <span className="h-2 w-2 animate-bounce rounded-full bg-indigo-500 [animation-delay:240ms]" />
                {t(`${settings.agentName} is checking catalog & knowledge…`, `${settings.agentName} កំពុងពិនិត្យផលិតផល និងចំណេះដឹង…`)}
              </div>
            </>
          )}
          <div ref={end} />
        </div>

        <form
          className="flex items-end gap-2 border-t border-slate-100 bg-white p-3.5"
          onSubmit={(e) => {
            e.preventDefault();
            submit(text);
          }}
        >
          <VoiceMicButton langCode={ttsLang} disabled={!ready || send.isPending} onTranscript={(spoken) => setText((prev) => (prev ? `${prev} ${spoken}` : spoken))} />
          <textarea
            aria-label={t('Type a message', 'វាយសារ')}
            rows={1}
            value={text}
            disabled={!ready}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submit(text);
              }
            }}
            placeholder={ready ? t('Type a message in Khmer, English or Chinese…', 'វាយសារជាភាសាខ្មែរ អង់គ្លេស ឬចិន…') : t('Start Ollama model first (see Overview)', 'សូមចាប់ផ្តើមម៉ូដែល AI ជាមុន')}
            className="min-h-[40px] max-h-28 flex-1 resize-none rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100"
          />
          <Button icon="send" loading={send.isPending} disabled={!ready || !text.trim()} type="submit">
            {t('Send', 'ផ្ញើ')}
          </Button>
        </form>
      </section>

      {/* RIGHT PANEL: Collapsible Customer Intelligence, Pipeline & Order Cart */}
      {showRightPanel && chat && (
        <aside className="flex h-[700px] flex-col gap-3 overflow-y-auto pr-0.5">
          {/* Customer Profile */}
          <section className={cx(card, 'p-4')}>
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-indigo-100 to-purple-100 text-sm font-extrabold text-indigo-700">
                {chat.customerName.slice(0, 2).toUpperCase()}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-bold text-slate-900">{chat.customerName}</div>
                <div className="text-[11px] font-semibold text-indigo-600">{t('Test Studio Customer', 'អតិថិជនសាកល្បង')}</div>
              </div>
            </div>
            <dl className="mt-3 space-y-2 border-t border-slate-100 pt-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <dt className="text-slate-500">{t('Preferred language', 'ភាសាពេញចិត្ត')}</dt>
                <dd>
                  <select
                    value={chat.preferredLang}
                    onChange={(e) => updateProfile.mutate({ preferredLang: e.target.value as 'km' | 'en' | 'zh' })}
                    className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-0.5 text-xs font-bold text-slate-800"
                  >
                    <option value="km">Khmer (ខ្មែរ)</option>
                    <option value="en">English</option>
                    <option value="zh">Chinese (中文)</option>
                  </select>
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2">
                <dt className="text-slate-500">{t('Budget', 'ថវិកា')}</dt>
                <dd className="font-bold text-slate-900">{chat.budget || '—'}</dd>
              </div>
              <div>
                <dt className="text-slate-500">{t('Interest', 'ចំណាប់អារម្មណ៍')}</dt>
                <dd className="mt-1 flex flex-wrap gap-1">
                  {chat.interests.length ? (
                    chat.interests.map((tag) => (
                      <span key={tag} className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-indigo-700">
                        {tag}
                      </span>
                    ))
                  ) : (
                    <span className="text-slate-400">—</span>
                  )}
                </dd>
              </div>
            </dl>
          </section>

          {/* Sales Pipeline */}
          <section className={cx(card, 'p-4')}>
            <h3 className="mb-2.5 text-xs font-extrabold uppercase tracking-wide text-slate-500">{t('Sales pipeline', 'ដំណើរការលក់')}</h3>
            <ol className="space-y-1.5">
              {STUDIO_STAGES.map((st, idx) => {
                const currentIdx = STUDIO_STAGES.findIndex((x) => x.key === chat.pipelineStage);
                const done = idx < currentIdx;
                const active = idx === currentIdx;
                return (
                  <li key={st.key}>
                    <button
                      type="button"
                      onClick={() => updateProfile.mutate({ pipelineStage: st.key })}
                      className={cx(
                        'flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-xs font-semibold transition',
                        active ? 'bg-indigo-600 text-white shadow-sm' : done ? 'bg-emerald-50 text-emerald-800' : 'text-slate-500 hover:bg-slate-50',
                      )}
                    >
                      <Icon name={done ? 'check_circle' : active ? 'radio_button_checked' : 'radio_button_unchecked'} className="text-[15px]" />
                      {t(st.label, st.km)}
                    </button>
                  </li>
                );
              })}
            </ol>
          </section>

          {/* Current Order & Simulated KHQR */}
          <section className={cx(card, 'p-4')}>
            <div className="mb-2.5 flex items-center justify-between">
              <h3 className="text-xs font-extrabold uppercase tracking-wide text-slate-500">{t('Current order', 'ការបញ្ជាទិញបច្ចុប្បន្ន')}</h3>
              {chat.paymentStatus === 'SIMULATED_PAID' && (
                <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800">PAID (SIM)</span>
              )}
            </div>
            {chat.cartItems.length === 0 ? (
              <p className="text-xs text-slate-400">
                {t('Click "Add to order" on any product card in the chat to build an order.', 'ចុច «បន្ថែមទៅការបញ្ជាទិញ» លើកាតផលិតផលណាមួយក្នុងការជជែក។')}
              </p>
            ) : (
              <div className="space-y-2">
                {chat.cartItems.map((item) => (
                  <div key={item.productId} className="flex items-center justify-between gap-2 rounded-xl bg-slate-50 px-2.5 py-2 text-xs">
                    <div className="min-w-0">
                      <div className="truncate font-bold text-slate-900">{item.name}</div>
                      <div className="text-[11px] text-slate-500">{money(item.price, item.currency)} × {item.quantity}</div>
                    </div>
                    <div className="flex items-center gap-1">
                      <button type="button" onClick={() => adjustCartQty(item.productId, -1)} className="flex h-6 w-6 items-center justify-center rounded-lg bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100">
                        −
                      </button>
                      <span className="w-5 text-center font-bold">{item.quantity}</span>
                      <button type="button" onClick={() => adjustCartQty(item.productId, 1)} className="flex h-6 w-6 items-center justify-center rounded-lg bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-100">
                        +
                      </button>
                    </div>
                  </div>
                ))}
                <div className="flex items-center justify-between border-t border-slate-100 pt-2 text-sm font-extrabold text-slate-900">
                  <span>{t('Total', 'សរុប')}</span>
                  <span className="text-indigo-700">{money(cartTotal, cartCurrency)}</span>
                </div>
                <Button
                  size="sm"
                  icon="qr_code_2"
                  className="w-full justify-center"
                  loading={simKhqr.isPending}
                  onClick={() => simKhqr.mutate('generate')}
                >
                  {t('Generate KHQR', 'បង្កើត KHQR')}
                </Button>
              </div>
            )}
          </section>

          {/* AI Memories */}
          {memories.length > 0 && (
            <section className={cx(card, 'p-4')}>
              <h3 className="mb-2 text-xs font-extrabold uppercase tracking-wide text-slate-500">{t('AI Memory', 'ការចងចាំ AI')}</h3>
              <ul className="space-y-1.5 text-xs">
                {memories.map((m) => (
                  <li key={m.id} className="rounded-lg bg-slate-50 px-2.5 py-1.5 text-slate-700">
                    <span className="mr-1 font-bold text-indigo-600">[{m.kind}]</span> {m.fact}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      )}

      <SimulatedKhqrModal
        open={khqrModal.open}
        onClose={() => setKhqrModal((m) => ({ ...m, open: false }))}
        reference={khqrModal.reference}
        amount={khqrModal.amount}
        currency={khqrModal.currency}
        paymentStatus={chat?.paymentStatus ?? 'UNPAID'}
        loading={simKhqr.isPending}
        onMarkPaid={() => simKhqr.mutate('mark_paid')}
      />
    </>
  );
}

// ───────────────────────── 9. Enterprise Settings Form ─────────────────────────

function Row({ label, help, children }: { label: string; help?: ReactNode; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-sm font-semibold text-slate-700">
      {label}
      {children}
      {help && <span className="text-xs font-normal text-slate-500">{help}</span>}
    </label>
  );
}

function SettingsForm({ status: s }: { status: Status }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const [form, setForm] = useState<Settings>(s.settings);
  const [keywords, setKeywords] = useState(s.settings.handoffKeywords.join(', '));
  const warehousesQ = useQuery({
    queryKey: ['commerce', 'warehouses', 'ai-settings'],
    queryFn: () => api<{ items: { id: string; code: string; name: string; isDefault: boolean }[] }>('/commerce/warehouses'),
  });
  const warehouses = warehousesQ.data?.items ?? [];

  useEffect(() => {
    setForm(s.settings);
    setKeywords(s.settings.handoffKeywords.join(', '));
  }, [s.settings]);

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setForm((f) => ({ ...f, [k]: v }));

  const save = useMutation({
    mutationFn: () =>
      api('/sales/ai/settings', {
        method: 'PUT',
        body: {
          enabled: form.enabled,
          mode: form.mode,
          agentName: form.agentName,
          tone: form.tone,
          defaultLanguage: form.defaultLanguage,
          welcomeMessage: form.welcomeMessage,
          fallbackMessage: form.fallbackMessage,
          customInstructions: form.customInstructions,
          businessHours: form.businessHours,
          businessInfo: form.businessInfo,
          maxDiscountPct: Number(form.maxDiscountPct) || 0,
          allowOrders: form.allowOrders,
          allowPayLinks: form.allowPayLinks,
          defaultWarehouseId: form.defaultWarehouseId || null,
          handoffKeywords: [...new Set(keywords.split(/[,\n]/).map((k) => k.trim()).filter((k) => k.length >= 2))].slice(0, 40),
          model: form.model?.trim() || null,
          temperature: Number(form.temperature),
          maxOutputTokens: Number(form.maxOutputTokens) || 512,
          keepAlive: form.keepAlive || '30m',
          voiceMode: form.voiceMode,
          asrProvider: form.asrProvider,
          ttsProvider: form.ttsProvider,
          ttsVoice: form.ttsVoice,
          ttsRate: Number(form.ttsRate) || 1.0,
          webChatEnabled: form.webChatEnabled,
          webChatHoldMinutes: Math.round(Number(form.webChatHoldMinutes)) || 30,
          webChatMaxOrderTotal: Number(form.webChatMaxOrderTotal) || 200,
          webChatMaxDiscountPct: Number(form.webChatMaxDiscountPct) || 0,
          webChatMaxUnpaid: Math.round(Number(form.webChatMaxUnpaid)) || 1,
          webChatMessageLimit: Math.round(Number(form.webChatMessageLimit)) || 40,
        },
      }),
    onSuccess: async () => {
      toast.success(t('AI Sales Studio settings saved', 'បានរក្សាទុកការកំណត់ AI Sales Studio'));
      await qc.invalidateQueries({ queryKey: ['ai-agent'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const disabled = !s.canManage;

  return (
    <form
      className={cx(card, 'grid gap-6 p-6 lg:grid-cols-2')}
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <fieldset disabled={disabled} className="contents">
        {/* Column 1: General & Personality */}
        <div className="flex flex-col gap-4">
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
            <Icon name="badge" className="text-[19px] text-indigo-600" /> {t('General & Personality', 'ទូទៅ និងបុគ្គលិកលក្ខណៈ')}
          </h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Row label={t('Agent Name', 'ឈ្មោះ AI')}>
              <input className={field} value={form.agentName} maxLength={60} onChange={(e) => set('agentName', e.target.value)} />
            </Row>
            <Row label={t('Default Language', 'ភាសាលំនាំដើម')}>
              <select className={field} value={form.defaultLanguage} onChange={(e) => set('defaultLanguage', e.target.value as 'km' | 'en' | 'zh')}>
                <option value="km">Khmer (ខ្មែរ)</option>
                <option value="en">English</option>
                <option value="zh">Chinese (中文)</option>
              </select>
            </Row>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Row label={t('Personality / Tone', 'សម្លេងលក់')}>
              <select className={field} value={form.tone} onChange={(e) => set('tone', e.target.value as Tone)}>
                <option value="FRIENDLY">{t('Friendly Cambodian Consultant', 'កក់ក្តៅ និងរួសរាយ')}</option>
                <option value="SALES">{t('Proactive Sales-Oriented', 'ជំនាញលក់ និងណែនាំ')}</option>
                <option value="FORMAL">{t('Polite & Formal', 'គួរសម និងផ្លូវការ')}</option>
                <option value="SHORT">{t('Short & Direct', 'ខ្លី និងចំចំណុច')}</option>
              </select>
            </Row>
            <Row label={t('Business Hours', 'ម៉ោងធ្វើការ')}>
              <input className={field} value={form.businessHours} placeholder="8:00 AM – 8:00 PM Daily" onChange={(e) => set('businessHours', e.target.value)} />
            </Row>
          </div>
          <Row label={t('Custom Sales Instructions', 'ការណែនាំលក់បន្ថែម')}>
            <textarea
              className={cx(field, 'h-24 py-2')}
              maxLength={2000}
              value={form.customInstructions}
              placeholder={t('e.g. Always greet politely with "ចាសបង!", ask for budget before recommending laptops…', 'ឧ. តែងតែសួរសុខទុក្ខដោយ "ចាសបង!" និងសួរថវិកាអតិថិជន…')}
              onChange={(e) => set('customInstructions', e.target.value)}
            />
          </Row>
          <Row
            label={t('Company Quick Facts & Policies', 'ព័ត៌មានរហ័សរបស់ហាង')}
            help={t('Used together with Knowledge Base entries for delivery, warranty, address and returns.', 'ប្រើរួមជាមួយ Knowledge Base សម្រាប់ការដឹកជញ្ជូន ការធានា និងអាសយដ្ឋាន។')}
          >
            <textarea
              className={cx(field, 'h-32 py-2')}
              maxLength={6000}
              value={form.businessInfo}
              placeholder={'Delivery: Free in Phnom Penh; provinces $2.\nWarranty: 1 year.\nAddress: #12 St 271, Phnom Penh.'}
              onChange={(e) => set('businessInfo', e.target.value)}
            />
          </Row>
        </div>

        {/* Column 2: Model, Voice & Sales Permissions */}
        <div className="flex flex-col gap-4">
          <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
            <Icon name="memory" className="text-[19px] text-indigo-600" /> {t('Model, Voice & Permissions', 'ម៉ូដែល សំឡេង និងសិទ្ធិលក់')}
          </h2>
          <div className="grid gap-3 sm:grid-cols-2">
            <Row label={t('Ollama Model', 'ម៉ូដែល Ollama')} help={`Default: ${s.defaultModel}`}>
              <input className={field} value={form.model ?? ''} placeholder={s.defaultModel} onChange={(e) => set('model', e.target.value)} list="studio-ai-models" />
              <datalist id="studio-ai-models">
                {s.llm.models.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </Row>
            <Row label={t('Model Keep-Alive (VRAM)', 'រក្សាក្នុង VRAM')}>
              <select className={field} value={form.keepAlive} onChange={(e) => set('keepAlive', e.target.value)}>
                <option value="15m">15 minutes</option>
                <option value="30m">30 minutes (Recommended)</option>
                <option value="2h">2 hours</option>
                <option value="24h">24 hours (Always Warm)</option>
              </select>
            </Row>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Row label={t('Temperature', 'Temperature')}>
              <input className={field} type="number" min={0} max={1.5} step={0.1} value={form.temperature} onChange={(e) => set('temperature', Number(e.target.value))} />
            </Row>
            <Row label={t('Max Tokens', 'Max Tokens')}>
              <input className={field} type="number" min={64} max={2048} step={64} value={form.maxOutputTokens} onChange={(e) => set('maxOutputTokens', Number(e.target.value))} />
            </Row>
            <Row label={t('Max Discount (%)', 'បញ្ចុះតម្លៃអតិបរមា (%)')}>
              <input className={field} type="number" min={0} max={100} step={0.5} value={form.maxDiscountPct} onChange={(e) => set('maxDiscountPct', Number(e.target.value))} />
            </Row>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
            <div className="mb-2 text-xs font-extrabold uppercase text-slate-500">{t('Voice AI Configuration (ASR & TTS)', 'ការកំណត់សំឡេង AI (ASR & TTS)')}</div>
            <div className="grid gap-2.5 sm:grid-cols-2">
              <Row label={t('Voice Mode', 'របៀបសំឡេង')}>
                <select className={field} value={form.voiceMode} onChange={(e) => set('voiceMode', e.target.value as VoiceMode)}>
                  <option value="TEXT_AND_VOICE">{t('Text & Voice', 'អក្សរ និងសំឡេង')}</option>
                  <option value="TEXT_ONLY">{t('Text Only', 'តែអក្សរ')}</option>
                  <option value="VOICE_ONLY">{t('Voice Priority', 'អាទិភាពសំឡេង')}</option>
                </select>
              </Row>
              <Row label={t('Speaking Speed', 'ល្បឿននិយាយ')}>
                <input className={field} type="number" min={0.5} max={2.0} step={0.1} value={form.ttsRate} onChange={(e) => set('ttsRate', Number(e.target.value))} />
              </Row>
              <Row label={t('ASR Provider', 'អ្នកផ្តល់ ASR')}>
                <select className={field} value={form.asrProvider} onChange={(e) => set('asrProvider', e.target.value)}>
                  <option value="BROWSER_SPEECH">Web Speech (Instant)</option>
                  <option value="FASTER_WHISPER">Faster-Whisper (Local GPU)</option>
                  <option value="WHISPER">OpenAI Whisper</option>
                  <option value="CUSTOM_KHMER">Custom Khmer ASR</option>
                </select>
              </Row>
              <Row label={t('TTS Provider', 'អ្នកផ្តល់ TTS')}>
                <select className={field} value={form.ttsProvider} onChange={(e) => set('ttsProvider', e.target.value)}>
                  <option value="BROWSER_TTS">Browser Speech Synthesis</option>
                  <option value="VOXCPM2">VoxCPM2 (Local GPU)</option>
                  <option value="CUSTOM_KHMER_TTS">Custom Khmer TTS</option>
                </select>
              </Row>
            </div>
          </div>

          <div className="space-y-2 pt-1 text-sm text-slate-700">
            <label className="flex items-center gap-2">
              <input type="checkbox" className="h-4 w-4 accent-indigo-600" checked={form.allowOrders} onChange={(e) => set('allowOrders', e.target.checked)} />
              {t('Allow AI to create confirmed sales orders', 'អនុញ្ញាតឱ្យ AI បង្កើតការបញ្ជាទិញក្រោយអតិថិជនបញ្ជាក់')}
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" className="h-4 w-4 accent-indigo-600" checked={form.allowPayLinks} onChange={(e) => set('allowPayLinks', e.target.checked)} />
              {t('Allow AI to send dynamic Bakong KHQR payment links', 'អនុញ្ញាតឱ្យ AI ផ្ញើតំណបង់ប្រាក់ Bakong KHQR')}
            </label>
          </div>

          {warehouses.length > 0 && (
            <Row
              label={t('Sell from Warehouse (AI Orders)', 'លក់ចេញពីឃ្លាំង (ការបញ្ជាទិញ AI)')}
              help={t(
                'Orders created by the AI agent (inbox & web chat) deduct stock from this warehouse.',
                'ការបញ្ជាទិញដែលបង្កើតដោយ AI (ប្រអប់សារ និងជជែកវេប) នឹងកាត់ស្តុកពីឃ្លាំងនេះ។',
              )}
            >
              <select
                className={field}
                value={form.defaultWarehouseId ?? ''}
                onChange={(e) => set('defaultWarehouseId', e.target.value || null)}
              >
                <option value="">{t('Company default warehouse (automatic)', 'ឃ្លាំងលំនាំដើមរបស់ក្រុមហ៊ុន (ស្វ័យប្រវត្តិ)')}</option>
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name} ({w.code}){w.isDefault ? ` · ${t('Default', 'លំនាំដើម')}` : ''}
                  </option>
                ))}
              </select>
            </Row>
          )}

          <Row label={t('Extra Human-Handoff Keywords', 'ពាក្យគន្លឹះបញ្ជូនទៅបុគ្គលិក')}>
            <input className={field} value={keywords} placeholder="wholesale, ដុំ, invoice VAT" onChange={(e) => setKeywords(e.target.value)} />
          </Row>
        </div>

        <WebChatSettings status={s} form={form} set={set} />
      </fieldset>

      <div className="flex items-center justify-between gap-3 border-t border-slate-100 pt-4 lg:col-span-2">
        <span className="text-xs text-slate-400">
          {s.settings.updatedByName ? t(`Last saved by ${s.settings.updatedByName} · ${fmtDateTime(s.settings.updatedAt)}`, `រក្សាទុកចុងក្រោយដោយ ${s.settings.updatedByName}`) : ''}
        </span>
        {disabled ? (
          <span className="text-xs text-slate-500">{t('Only company admins can change AI Studio settings.', 'មានតែអ្នកគ្រប់គ្រងក្រុមហ៊ុនទេដែលអាចកែការកំណត់។')}</span>
        ) : (
          <Button type="submit" icon="save" loading={save.isPending}>
            {t('Save Studio Settings', 'រក្សាទុកការកំណត់ Studio')}
          </Button>
        )}
      </div>
    </form>
  );
}

/**
 * The public chat link: customers chat with the agent without an app or account. Buying there is pay-first:
 * they confirm the order summary with name and phone, pay by KHQR, and unpaid orders are cancelled when the hold ends.
 */
function WebChatSettings({ status: s, form, set }: { status: Status; form: Settings; set: <K extends keyof Settings>(k: K, v: Settings[K]) => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const newLink = useMutation({
    mutationFn: () => api<{ webChatUrl: string }>('/sales/ai/web-chat/new-link', { method: 'POST', body: {} }),
    onSuccess: async () => {
      toast.success(t('New link made. The old link no longer works.', 'បានបង្កើតតំណថ្មី។ តំណចាស់លែងដំណើរការហើយ។'));
      await qc.invalidateQueries({ queryKey: ['ai-agent'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const url = s.webChatUrl;
  const live = s.settings.enabled && s.settings.webChatEnabled && url;
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-indigo-100 bg-indigo-50/40 p-4 lg:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">
          <Icon name="forum" className="text-[19px] text-indigo-600" /> {t('Web chat link', 'តំណឆាតតាមវេប')}
        </h2>
        <label className="flex items-center gap-2 text-sm font-semibold text-slate-700">
          <input type="checkbox" className="h-4 w-4 accent-indigo-600" checked={form.webChatEnabled} onChange={(e) => set('webChatEnabled', e.target.checked)} />
          {t('Customers can chat by link (no app, no account)', 'អតិថិជនអាចឆាតតាមតំណ (គ្មានកម្មវិធី គ្មានគណនី)')}
        </label>
      </div>
      <p className="text-xs text-slate-600">
        {t(
          'Share the link in posts, your Telegram bio or a QR at the shop. Chatting is free. To buy, the customer confirms the order summary with their name and phone and pays by KHQR straight away; the items are held while they pay, and an unpaid order is cancelled when the time is up. Cash on delivery is not offered in this chat. The agent answers this chat by itself, even when other channels are in Suggest mode.',
          'ចែករំលែកតំណក្នុងការបង្ហោះ Telegram ឬ QR នៅហាង។ ការឆាតគឺឥតគិតថ្លៃ។ ដើម្បីទិញ អតិថិជនបញ្ជាក់ការបញ្ជាទិញដោយឈ្មោះ និងលេខទូរស័ព្ទ ហើយបង់តាម KHQR ភ្លាមៗ។ ទំនិញត្រូវបានរក្សាទុកពេលកំពុងបង់ ហើយការបញ្ជាទិញមិនបានបង់នឹងត្រូវលុបចោលពេលផុតម៉ោង។ មិនមានការបង់ប្រាក់ពេលទទួលទំនិញក្នុងឆាតនេះទេ។ AI ឆ្លើយឆាតនេះដោយខ្លួនឯង ទោះបីឆានែលផ្សេងទៀតស្ថិតក្នុងរបៀបស្នើក៏ដោយ។',
        )}
      </p>
      {url ? (
        <div className="flex flex-wrap items-center gap-2">
          <code className={cx('rounded-lg bg-white px-3 py-2 text-xs ring-1 ring-slate-200', live ? 'text-slate-800' : 'text-slate-400 line-through')}>{url}</code>
          <Button
            type="button"
            variant="secondary"
            icon="content_copy"
            onClick={() => {
              void navigator.clipboard.writeText(url);
              toast.success(t('Link copied', 'បានចម្លងតំណ'));
            }}
          >
            {t('Copy', 'ចម្លង')}
          </Button>
          {live && (
            <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm font-semibold text-indigo-700 hover:underline">
              <Icon name="open_in_new" className="text-[16px]" /> {t('Open', 'បើក')}
            </a>
          )}
          <Button
            type="button"
            variant="secondary"
            icon="autorenew"
            loading={newLink.isPending}
            onClick={() => {
              if (window.confirm(t('Make a new link? The current link (and any QR printed with it) stops working at once.', 'បង្កើតតំណថ្មី? តំណបច្ចុប្បន្ន (និង QR ដែលបានបោះពុម្ព) នឹងឈប់ដំណើរការភ្លាមៗ។'))) newLink.mutate();
            }}
          >
            {t('New link', 'តំណថ្មី')}
          </Button>
          {!live && <span className="text-xs font-semibold text-amber-700">{t('Off: turn on the agent and the web chat, then save.', 'បិទ៖ បើក AI និងឆាតវេប រួចរក្សាទុក។')}</span>}
        </div>
      ) : (
        <p className="text-xs font-semibold text-slate-500">{t('Turn on the web chat and save to get the link.', 'បើកឆាតវេប ហើយរក្សាទុក ដើម្បីទទួលបានតំណ។')}</p>
      )}
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <Row label={t('Hold items while paying (minutes)', 'រក្សាទំនិញពេលបង់ (នាទី)')}>
          <input className={field} type="number" min={5} max={1440} value={form.webChatHoldMinutes} onChange={(e) => set('webChatHoldMinutes', Number(e.target.value))} />
        </Row>
        <Row label={t('Highest order total ($)', 'សរុបអតិបរមា ($)')} help={t('Larger orders go to staff.', 'ការបញ្ជាទិញធំជាងនេះ ទៅបុគ្គលិក។')}>
          <input className={field} type="number" min={1} step={1} value={form.webChatMaxOrderTotal} onChange={(e) => set('webChatMaxOrderTotal', Number(e.target.value))} />
        </Row>
        <Row label={t('Max discount in chat (%)', 'បញ្ចុះតម្លៃអតិបរមាក្នុងឆាត (%)')} help={t(`Never above ${s.discountCapPct}%.`, `មិនលើស ${s.discountCapPct}%។`)}>
          <input className={field} type="number" min={0} max={100} step={0.5} value={form.webChatMaxDiscountPct} onChange={(e) => set('webChatMaxDiscountPct', Number(e.target.value))} />
        </Row>
        <Row label={t('Unpaid orders per phone', 'ការបញ្ជាទិញមិនទាន់បង់ក្នុងមួយលេខ')}>
          <input className={field} type="number" min={1} max={10} value={form.webChatMaxUnpaid} onChange={(e) => set('webChatMaxUnpaid', Number(e.target.value))} />
        </Row>
        <Row label={t('Messages per chat', 'សារក្នុងមួយឆាត')} help={t('Then a person takes over.', 'បន្ទាប់មកបុគ្គលិកបន្ត។')}>
          <input className={field} type="number" min={5} max={500} value={form.webChatMessageLimit} onChange={(e) => set('webChatMessageLimit', Number(e.target.value))} />
        </Row>
      </div>
    </div>
  );
}

// ───────────────────────── 10. Activity & Audit Log ─────────────────────────

function Activity() {
  const { t } = useI18n();
  const company = useActiveCompany();
  const [status, setStatus] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['ai-agent', 'activity', company?.id, status],
    queryFn: () => api<{ items: ActivityItem[] }>('/sales/ai/activity', { query: { status: status || undefined, take: 100 } }),
    refetchInterval: 20_000,
  });
  const label: Record<string, string> = {
    SENT: t('Sent', 'បានផ្ញើ'),
    DRAFT: t('Draft waiting', 'សារព្រាងរង់ចាំ'),
    PENDING: t('Writing', 'កំពុងសរសេរ'),
    HANDOFF: t('Handed over', 'បានបញ្ជូន'),
    DISCARDED: t('Discarded', 'បានបោះបង់'),
    SUPERSEDED: t('Replaced', 'បានជំនួស'),
    FAILED: t('Failed', 'បរាជ័យ'),
  };
  return (
    <section className={cx(card, 'flex flex-col')}>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 p-4">
        <h2 className="text-base font-bold text-slate-900">{t('AI Activity & Audit Trail', 'សកម្មភាព និងកំណត់ត្រាត្រួតពិនិត្យ AI')}</h2>
        <select aria-label={t('Status', 'ស្ថានភាព')} value={status} onChange={(e) => setStatus(e.target.value)} className={cx(field, 'h-9 w-48')}>
          <option value="">{t('All statuses', 'គ្រប់ស្ថានភាព')}</option>
          {Object.entries(label).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </div>
      {q.isLoading ? (
        <Skeleton className="m-4 h-40 rounded-xl" />
      ) : !q.data?.items.length ? (
        <div className="p-8">
          <EmptyState icon="history" title={t('No activity yet', 'មិនទាន់មានសកម្មភាព')} description={t('Live customer conversations, tool executions, orders and errors will appear here.', 'ការសន្ទនាផ្ទាល់ ឧបករណ៍ ការបញ្ជាទិញ និងកំហុសនឹងបង្ហាញនៅទីនេះ។')} />
        </div>
      ) : (
        <ul className="divide-y divide-slate-100">
          {q.data.items.map((a) => (
            <li key={a.id} className="flex flex-col gap-1.5 px-4 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className={cx('rounded-full px-2 py-0.5 text-[10px] font-bold ring-1', STATUS_CHIP[a.status])}>{label[a.status] ?? a.status}</span>
                <b className="text-slate-900">{a.conversation.customerName}</b>
                <span className="text-xs text-slate-400">
                  {a.conversation.channel.replace(/_/g, ' ').toLowerCase()} · {fmtDateTime(a.createdAt)} · {a.mode === 'AUTO' ? t('auto', 'ស្វ័យប្រវត្តិ') : t('draft', 'សារព្រាង')}
                  {a.decidedByName ? ` · ${a.decidedByName}` : ''} · {(a.latencyMs / 1000).toFixed(1)}s · {a.model}
                </span>
                {a.order && (
                  <span className={cx('rounded-full px-2 py-0.5 text-[10px] font-bold', a.order.paymentStatus === 'PAID' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-700')}>
                    {a.order.orderNumber} · {money(a.order.grandTotal, a.order.currency)} · {a.order.paymentStatus}
                  </span>
                )}
                <Link to={`/app/sales-inbox?c=${a.conversation.id}`} className="ml-auto inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 hover:underline">
                  <Icon name="open_in_new" className="text-[14px]" /> {t('Open', 'បើក')}
                </Link>
              </div>
              <p className="text-xs text-slate-500">
                <Icon name="person" className="mr-1 align-[-3px] text-[14px]" />
                {a.customerText}
              </p>
              {(a.sentText || a.replyText) && (
                <p className="whitespace-pre-wrap text-xs text-slate-800">
                  <Icon name="smart_toy" className="mr-1 align-[-3px] text-[14px] text-indigo-600" />
                  {a.sentText || a.replyText}
                </p>
              )}
              {a.handoffReason && <p className="text-xs font-semibold text-amber-700">{a.handoffReason}</p>}
              {a.error && <p className="text-xs text-rose-700">{a.error}</p>}
              {a.toolLog.length > 0 && (
                <button type="button" onClick={() => setOpen(open === a.id ? null : a.id)} className="self-start text-[11px] font-semibold text-indigo-600 hover:underline">
                  {open === a.id ? t('Hide tools & RAG', 'លាក់ជំហាន') : t(`${a.toolLog.length} tools & RAG`, `${a.toolLog.length} ជំហាន`)}
                </button>
              )}
              {open === a.id && <ToolTrail log={a.toolLog} className="rounded-xl bg-slate-50 p-2" />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
