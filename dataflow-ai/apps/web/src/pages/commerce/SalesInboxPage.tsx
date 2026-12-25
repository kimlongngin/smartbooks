import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { EmptyState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, buildUrl, errorMessage, getActiveCompanyId } from '@/lib/api';
import { cx, fmtDateTime, fmtInt } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany, useAuth } from '@/stores';
import { GiveDiscountModal, type DiscountableOrder } from '@/components/commerce/discounts';
import { PaymentProofsModal } from '@/components/commerce/paymentProofs';
import { AiAssist, LinkedText } from '@/components/commerce/AiAssist';
import { VoicePlayer, VoiceRecordButton } from '@/components/commerce/VoiceNote';

// ───────────────────────── Types & labels ─────────────────────────

const CHANNELS = ['FACEBOOK_COMMENT', 'FACEBOOK_MESSENGER', 'TELEGRAM', 'TIKTOK_COMMENT', 'WEB_CHAT'] as const;
type Channel = (typeof CHANNELS)[number];
const CHANNEL_META: Record<string, { label: string; icon: string; cls: string }> = {
  FACEBOOK_COMMENT: { label: 'Facebook comment', icon: 'comment', cls: 'bg-blue-50 text-blue-700' },
  FACEBOOK_MESSENGER: { label: 'Facebook Messenger', icon: 'chat', cls: 'bg-blue-50 text-blue-700' },
  TELEGRAM: { label: 'Telegram', icon: 'send', cls: 'bg-sky-50 text-sky-700' },
  TIKTOK_COMMENT: { label: 'TikTok comment', icon: 'comment', cls: 'bg-slate-100 text-slate-800' },
  WEB_CHAT: { label: 'Web chat link', icon: 'forum', cls: 'bg-indigo-50 text-indigo-700' },
};
const STATUS_META: Record<string, { label: string; cls: string }> = {
  NEW: { label: 'Needs reply', cls: 'bg-rose-50 text-rose-700 ring-rose-200' },
  REPLIED: { label: 'Replied', cls: 'bg-sky-50 text-sky-700 ring-sky-200' },
  WAITING: { label: 'Waiting on customer', cls: 'bg-amber-50 text-amber-800 ring-amber-200' },
  WON: { label: 'Won', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  LOST: { label: 'Lost', cls: 'bg-slate-100 text-slate-600 ring-slate-200' },
};
const REASON_LABEL: Record<string, string> = {
  STICKY: 'returning customer',
  ROUND_ROBIN: 'round-robin',
  LEAST_BUSY: 'least busy',
  MANUAL: 'assigned manually',
  CLAIM: 'claimed',
  REPLY: 'first to reply',
};
const ROUTING_LABEL: Record<string, { label: string; help: string }> = {
  ROUND_ROBIN: { label: 'Round-robin', help: 'Leads take turns between sellers' },
  LEAST_BUSY: { label: 'Least busy', help: 'Each lead goes to the seller with the fewest open leads' },
  MANUAL: { label: 'Manual', help: 'Leads wait unassigned; sellers claim or a lead assigns' },
};
const ROLE_LABEL: Record<string, string> = { SELLER: 'Seller', LEAD: 'Team lead', MANAGER: 'Manager' };

interface Conversation {
  id: string;
  channel: Channel;
  threadKey: string;
  customerName: string;
  customerHandle: string | null;
  customerPhone: string | null;
  status: string;
  team: { id: string; name: string } | null;
  teamId: string | null;
  assignedUserId: string | null;
  assignedUserName: string | null;
  assignmentReason: string | null;
  firstInboundAt: string;
  firstResponseAt: string | null;
  lastMessageAt: string;
  lastPreview: string;
  lastDirection: string;
  linkedOrderId: string | null;
  lostReason: string | null;
  aiPaused: boolean;
  aiHandoffReason: string | null;
  canReassign: boolean;
  canUpdate: boolean;
}
interface InboxTeam {
  id: string;
  name: string;
  members: { userId: string; userName: string; role: string }[];
}
interface InboxResponse {
  items: Conversation[];
  counts: { mine: number; unassigned: number; open: number; won: number; lost: number };
  teams: InboxTeam[];
  me: { userId: string; seesEverything: boolean; teamsEnabled: boolean; myTeams: Record<string, string> };
}
interface TimelineEntry {
  id: string;
  direction: 'INBOUND' | 'OUTBOUND';
  text: string;
  at: string;
  by: string | null;
  /** A voice message: its length in seconds; the text is what was said. */
  voiceSeconds?: number | null;
}
interface TeamRow {
  id: string;
  name: string;
  description: string | null;
  routingMode: string;
  channels: Channel[];
  isActive: boolean;
  members: { id: string; userId: string; userName: string; role: string; isActive: boolean }[];
}
interface TeamsResponse {
  teams: TeamRow[];
  candidates: { userId: string; name: string; email: string; companyRole: string }[];
  openLoadByUser: Record<string, number>;
  canManage: boolean;
}

const cardCls = 'rounded-3xl bg-white shadow-sm ring-1 ring-slate-200/70';
const btnPrimary = 'inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-indigo-600 px-4 text-xs font-bold text-white shadow-sm transition hover:bg-indigo-700 disabled:opacity-50';
const btnSecondary = 'inline-flex h-9 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-white px-4 text-xs font-bold text-slate-700 ring-1 ring-slate-200 transition hover:bg-slate-50 disabled:opacity-50';
const pillInput = 'h-9 rounded-full border border-slate-200 bg-white px-3.5 text-xs font-semibold text-slate-700 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100';
const fieldCls = 'h-9 w-full rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-800 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100';

const minutesBetween = (a: string, b: string) => Math.max(0, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 60000));
const fmtDuration = (mins: number) => (mins < 60 ? `${mins}m` : mins < 1440 ? `${Math.floor(mins / 60)}h ${mins % 60}m` : `${Math.floor(mins / 1440)}d`);
const fmtAgo = (iso: string) => fmtDuration(minutesBetween(iso, new Date().toISOString()));

function ChannelChip({ channel }: { channel: Channel }) {
  const m = CHANNEL_META[channel] ?? { label: channel, icon: 'chat', cls: 'bg-slate-100 text-slate-700' };
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold', m.cls)}>
      <Icon name={m.icon} className="text-[12px]" /> {m.label}
    </span>
  );
}
function StatusChip({ status }: { status: string }) {
  const m = STATUS_META[status] ?? { label: status, cls: 'bg-slate-100 text-slate-600 ring-slate-200' };
  return <span className={cx('inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-bold ring-1', m.cls)}>{m.label}</span>;
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] font-semibold text-slate-500">{label}</span>
      {children}
    </label>
  );
}

// ───────────────────────── Real-time SSE hook ─────────────────────────

type LiveStatus = 'connecting' | 'connected' | 'reconnecting';
interface TypingUser {
  userId: string;
  userName: string;
  expiresAt: number;
}

function useSalesInboxRealtime(companyId: string | undefined, currentUserId: string | undefined) {
  const qc = useQueryClient();
  const [liveStatus, setLiveStatus] = useState<LiveStatus>('connecting');
  const [typingByConv, setTypingByConv] = useState<Record<string, TypingUser[]>>({});

  useEffect(() => {
    if (!companyId) return;
    setLiveStatus('connecting');
    const url = `/api/v1/sales/inbox/stream?companyId=${encodeURIComponent(companyId)}`;
    const es = new EventSource(url, { withCredentials: true });

    es.addEventListener('connected', () => setLiveStatus('connected'));
    es.onopen = () => setLiveStatus('connected');
    es.onerror = () => setLiveStatus('reconnecting');

    es.addEventListener('message.created', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as {
          conversationId: string;
          direction: 'INBOUND' | 'OUTBOUND';
          customerName?: string;
          preview?: string;
        };
        void qc.invalidateQueries({ queryKey: ['sales-inbox'] });
        void qc.invalidateQueries({ queryKey: ['sales-thread', data.conversationId] });
        if (data.direction === 'INBOUND') {
          toast.info(`New message from ${data.customerName || 'Customer'}${data.preview ? `: ${data.preview.slice(0, 60)}` : ''}`);
        }
      } catch {
        void qc.invalidateQueries({ queryKey: ['sales-inbox'] });
      }
    });

    es.addEventListener('conversation.updated', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as { conversationId: string };
        void qc.invalidateQueries({ queryKey: ['sales-inbox'] });
        void qc.invalidateQueries({ queryKey: ['sales-thread', data.conversationId] });
        void qc.invalidateQueries({ queryKey: ['ai-conv', data.conversationId] });
      } catch {
        void qc.invalidateQueries({ queryKey: ['sales-inbox'] });
      }
    });

    es.addEventListener('ai.turn', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as { conversationId: string };
        void qc.invalidateQueries({ queryKey: ['ai-conv', data.conversationId] });
      } catch {
        /* ignore */
      }
    });

    es.addEventListener('typing', (ev) => {
      try {
        const data = JSON.parse((ev as MessageEvent).data) as {
          conversationId: string;
          userId: string;
          userName: string;
          isTyping: boolean;
        };
        if (data.userId === currentUserId) return;
        setTypingByConv((prev) => {
          const list = (prev[data.conversationId] ?? []).filter((t) => t.userId !== data.userId && t.expiresAt > Date.now());
          if (data.isTyping) {
            list.push({ userId: data.userId, userName: data.userName, expiresAt: Date.now() + 4500 });
          }
          return { ...prev, [data.conversationId]: list };
        });
      } catch {
        /* ignore */
      }
    });

    const prune = setInterval(() => {
      const now = Date.now();
      setTypingByConv((prev) => {
        let changed = false;
        const next: Record<string, TypingUser[]> = {};
        for (const [cid, list] of Object.entries(prev)) {
          const kept = list.filter((t) => t.expiresAt > now);
          if (kept.length !== list.length) changed = true;
          if (kept.length) next[cid] = kept;
        }
        return changed ? next : prev;
      });
    }, 2000);

    return () => {
      clearInterval(prune);
      es.close();
    };
  }, [companyId, currentUserId, qc]);

  return { liveStatus, typingByConv };
}

// ───────────────────────── Page ─────────────────────────

export default function SalesInboxPage() {
  const { t } = useI18n();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab: 'inbox' | 'teams' = searchParams.get('tab') === 'teams' ? 'teams' : 'inbox';
  const setTab = (next: 'inbox' | 'teams') => {
    const p = new URLSearchParams(searchParams);
    if (next === 'inbox') p.delete('tab');
    else p.set('tab', next);
    setSearchParams(p, { replace: true });
  };
  const activeCompany = useActiveCompany();
  const currentUser = useAuth((s) => s.user);
  const [view, setView] = useState<'mine' | 'unassigned' | 'all'>('all');
  // A link to one conversation (notifications, AI activity) shows it whatever its status.
  const linkedConversation = searchParams.get('c');
  const [status, setStatus] = useState(linkedConversation ? 'all' : 'open');
  const [channel, setChannel] = useState('');
  const [search, setSearch] = useState('');

  const { liveStatus, typingByConv } = useSalesInboxRealtime(activeCompany?.id, currentUser?.id);

  const inboxQ = useQuery({
    queryKey: ['sales-inbox', activeCompany?.id, view, status, channel, search],
    queryFn: () =>
      api<InboxResponse>('/sales/inbox', { query: { view, status, channel: channel || undefined, q: search.trim() || undefined } }),
    refetchInterval: liveStatus === 'connected' ? 60_000 : 15_000,
  });
  const counts = inboxQ.data?.counts;

  return (
    <UserShell breadcrumb={t('Sales Inbox', 'ប្រអប់សារលក់')}>
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-5 px-space-lg py-space-lg">
        <AdminHero
          icon="forum"
          title={t('Sales Inbox', 'ប្រអប់សារលក់')}
          badge={
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-white/15 px-2.5 py-0.5 text-[11px] font-semibold text-white/90">{t('Comments & chats → orders', 'មតិយោបល់ និងសារ → ការបញ្ជាទិញ')}</span>
              <span
                className={cx(
                  'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold',
                  liveStatus === 'connected' ? 'bg-emerald-400/20 text-emerald-100 ring-1 ring-emerald-300/40' : 'bg-amber-400/20 text-amber-100 ring-1 ring-amber-300/40',
                )}
                title="Real-time chat updates via Server-Sent Events"
              >
                <span className={cx('h-2 w-2 rounded-full', liveStatus === 'connected' ? 'animate-pulse bg-emerald-300' : 'bg-amber-300')} />
                {liveStatus === 'connected' ? t('Live', 'ផ្ទាល់') : liveStatus === 'connecting' ? t('Connecting…', 'កំពុងភ្ជាប់…') : t('Reconnecting…', 'កំពុងភ្ជាប់ឡើងវិញ…')}
              </span>
            </div>
          }
          stats={
            counts
              ? [
                  { icon: 'person', label: t('My open leads', 'ការជជែករបស់ខ្ញុំ'), value: fmtInt(counts.mine) },
                  { icon: 'inbox', label: t('Unassigned', 'មិនទាន់ចាត់ចែង'), value: fmtInt(counts.unassigned) },
                  { icon: 'forum', label: t('Open total', 'កំពុងបើកសរុប'), value: fmtInt(counts.open) },
                  { icon: 'emoji_events', label: t('Won', 'ជោគជ័យ'), value: fmtInt(counts.won) },
                ]
              : undefined
          }
        />

        <nav className="flex items-center gap-1 self-start rounded-full bg-white p-1.5 shadow-sm ring-1 ring-slate-200/70" aria-label="Sales inbox sections">
          {(
            [
              ['inbox', t('Inbox', 'ប្រអប់សារ'), 'forum'],
              ['teams', t('Sales teams', 'ក្រុមលក់'), 'groups'],
            ] as const
          ).map(([k, label, icon]) => (
            <button
              key={k}
              type="button"
              aria-current={tab === k ? 'page' : undefined}
              onClick={() => setTab(k)}
              className={cx('inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-xs font-bold transition', tab === k ? 'bg-indigo-600 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100')}
            >
              <Icon name={icon} className="text-[16px]" /> {label}
            </button>
          ))}
        </nav>

        {tab === 'inbox' ? (
          <InboxTab
            q={inboxQ}
            view={view}
            setView={setView}
            status={status}
            setStatus={setStatus}
            channel={channel}
            setChannel={setChannel}
            search={search}
            setSearch={setSearch}
            typingByConv={typingByConv}
            initialSelected={linkedConversation}
          />
        ) : (
          <TeamsTab />
        )}
      </div>
    </UserShell>
  );
}

// ───────────────────────── Inbox tab ─────────────────────────

function InboxTab(props: {
  q: UseQueryResult<InboxResponse>;
  view: 'mine' | 'unassigned' | 'all';
  setView: (v: 'mine' | 'unassigned' | 'all') => void;
  status: string;
  setStatus: (s: string) => void;
  channel: string;
  setChannel: (c: string) => void;
  search: string;
  setSearch: (s: string) => void;
  typingByConv: Record<string, TypingUser[]>;
  initialSelected?: string | null;
}) {
  const { q } = props;
  const [selectedId, setSelectedId] = useState<string | null>(props.initialSelected ?? null);
  const items = q.data?.items ?? [];
  useEffect(() => {
    if (items.length && (!selectedId || (q.isFetched && !items.some((c) => c.id === selectedId) && selectedId === props.initialSelected))) setSelectedId(items[0].id);
  }, [items, selectedId, q.isFetched, props.initialSelected]);
  const selected = items.find((c) => c.id === selectedId) ?? null;

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[380px_1fr]">
      {/* List */}
      <section className={cx(cardCls, 'flex min-h-[560px] flex-col overflow-hidden')}>
        <div className="space-y-2 border-b border-slate-100 p-4">
          <div className="inline-flex h-9 w-full items-center rounded-full bg-slate-100 p-1" role="group" aria-label="Whose leads">
            {(
              [
                ['mine', 'Mine', 'person', q.data?.counts.mine],
                ['unassigned', 'Unassigned', 'mark_chat_unread', q.data?.counts.unassigned],
                ['all', 'All', 'all_inbox', undefined],
              ] as const
            ).map(([k, label, icon, n]) => (
              <button
                key={k}
                type="button"
                aria-pressed={props.view === k}
                onClick={() => props.setView(k)}
                className={cx('inline-flex h-7 flex-1 items-center justify-center gap-1 rounded-full text-xs font-bold transition', props.view === k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-800')}
              >
                <Icon name={icon} className="text-[14px]" />
                {label}
                {n ? <span className="ml-0.5 rounded-full bg-rose-100 px-1.5 text-[10px] text-rose-700">{n}</span> : null}
              </button>
            ))}
          </div>
          <div className="flex gap-2">
            <select aria-label="Status" value={props.status} onChange={(e) => props.setStatus(e.target.value)} className={cx(pillInput, 'flex-1')}>
              <option value="open">Open</option>
              <option value="NEW">Needs reply</option>
              <option value="WAITING">Waiting on customer</option>
              <option value="WON">Won</option>
              <option value="LOST">Lost</option>
              <option value="all">All statuses</option>
            </select>
            <select aria-label="Channel" value={props.channel} onChange={(e) => props.setChannel(e.target.value)} className={cx(pillInput, 'flex-1')}>
              <option value="">All channels</option>
              {CHANNELS.map((c) => (
                <option key={c} value={c}>
                  {CHANNEL_META[c].label}
                </option>
              ))}
            </select>
          </div>
          <input aria-label="Search" value={props.search} onChange={(e) => props.setSearch(e.target.value)} placeholder="Search name, phone or message…" className={cx(pillInput, 'w-full font-normal')} />
        </div>

        <div className="flex-1 overflow-y-auto">
          {q.isLoading ? (
            <div className="space-y-2 p-4">
              {[0, 1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-16 w-full rounded-2xl" />
              ))}
            </div>
          ) : items.length === 0 ? (
            <div className="p-6">
              <EmptyState icon="inbox" title="Nothing here" description="New comments and chats from customers appear here, already routed to a seller." />
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {items.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(c.id)}
                    className={cx('block w-full px-4 py-3 text-left transition', c.id === selectedId ? 'bg-indigo-50/70' : 'hover:bg-slate-50')}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className={cx('truncate text-sm text-slate-900', c.status === 'NEW' ? 'font-black' : 'font-semibold')}>{c.customerName}</span>
                      <span className="shrink-0 text-[10px] text-slate-400">{fmtAgo(c.lastMessageAt)}</span>
                    </div>
                    <div className="mt-0.5 truncate text-xs text-slate-500">
                      {c.lastDirection === 'OUTBOUND' && <span className="text-slate-400">You: </span>}
                      {c.lastPreview || '—'}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1">
                      <ChannelChip channel={c.channel} />
                      <StatusChip status={c.status} />
                      {c.aiPaused && c.status !== 'WON' && c.status !== 'LOST' && (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800" title={c.aiHandoffReason ?? undefined}>
                          <Icon name="support_agent" className="text-[12px]" /> AI needs you
                        </span>
                      )}
                      <span className={cx('rounded-full px-2 py-0.5 text-[10px] font-bold', c.assignedUserId ? 'bg-slate-100 text-slate-600' : 'bg-rose-100 text-rose-700')}>
                        {c.assignedUserName ?? 'Unassigned'}
                      </span>
                    </div>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* Detail */}
      {selected ? (
        <ConversationPanel key={selected.id} conv={selected} data={q.data!} typingUsers={props.typingByConv[selected.id] ?? []} />
      ) : (
        <section className={cx(cardCls, 'flex items-center justify-center p-10')}>
          <EmptyState icon="forum" title="Pick a conversation" description="Select a customer on the left to see the thread, reply, or turn it into an order." />
        </section>
      )}
    </div>
  );
}

const QUICK_REPLIES = [
  { icon: 'waving_hand', label: 'Greeting', text: 'Hello! Thanks for reaching out. How can we help you today?' },
  { icon: 'inventory_2', label: 'In stock', text: 'Yes, this item is currently in stock and ready to ship!' },
  { icon: 'payments', label: 'Payment link', text: 'I am sending your payment link right now. Let me know once you have completed payment.' },
];

function ConversationPanel({ conv, data, typingUsers }: { conv: Conversation; data: InboxResponse; typingUsers: TypingUser[] }) {
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['sales-inbox'] });
    void qc.invalidateQueries({ queryKey: ['sales-thread', conv.id] });
  };
  const [reply, setReply] = useState('');
  const [orderOpen, setOrderOpen] = useState(false);
  const [lostOpen, setLostOpen] = useState(false);
  const [lostReason, setLostReason] = useState('');
  const [discountOrder, setDiscountOrder] = useState<DiscountableOrder | null>(null);
  const [proofOpen, setProofOpen] = useState(false);
  const timelineEndRef = useRef<HTMLDivElement>(null);
  const lastTypingPingRef = useRef<number>(0);

  const sendTyping = (isTyping: boolean) => {
    if (isTyping && Date.now() - lastTypingPingRef.current < 2200) return;
    lastTypingPingRef.current = isTyping ? Date.now() : 0;
    void api(`/sales/inbox/${conv.id}/typing`, { method: 'POST', body: { isTyping } }).catch(() => undefined);
  };

  // The order made from this conversation: bargaining in chat → give a discount right here
  const orderQ = useQuery({
    queryKey: ['commerce', 'order', conv.linkedOrderId],
    queryFn: () =>
      api<{
        order: DiscountableOrder & { status: string; paymentStatus: string; discountRequestStatus: string | null; paymentClaimedAt: string | null; paymentClaimNote: string | null };
      }>(`/commerce/orders/${conv.linkedOrderId}`),
    enabled: Boolean(conv.linkedOrderId),
  });
  const linkedOrder = orderQ.data?.order;
  const copyPayLink = useMutation({
    mutationFn: (orderId: string) => api<{ path: string }>(`/sales/orders/${orderId}/payment-link`, { method: 'POST' }),
    onSuccess: async (r) => {
      await navigator.clipboard.writeText(`${window.location.origin}${r.path}`).catch(() => undefined);
      toast.success('Pay link copied — paste it in the chat');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const threadQ = useQuery({
    queryKey: ['sales-thread', conv.id, conv.lastMessageAt],
    queryFn: () => api<{ timeline: TimelineEntry[] }>(`/sales/inbox/${conv.id}`),
  });
  const timeline = threadQ.data?.timeline ?? [];
  useEffect(() => {
    timelineEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [timeline.length, typingUsers.length]);
  const isComment = conv.channel.endsWith('_COMMENT');
  const latestInbound = [...timeline].reverse().find((t) => t.direction === 'INBOUND');

  const assignees = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of data.teams) for (const mem of t.members) if (mem.role !== 'MANAGER') m.set(mem.userId, mem.userName);
    if (conv.assignedUserId && conv.assignedUserName) m.set(conv.assignedUserId, conv.assignedUserName);
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [data.teams, conv.assignedUserId, conv.assignedUserName]);

  const onErr = (e: unknown) => toast.error(errorMessage(e));
  const claimMut = useMutation({ mutationFn: () => api(`/sales/inbox/${conv.id}/claim`, { method: 'POST' }), onSuccess: () => (toast.success('This lead is yours'), refresh()), onError: onErr });
  // Web chat: stop this customer's chat link (e.g. it was shared or misused); they can still start a new chat.
  const endWebChat = useMutation({
    mutationFn: () => api<{ ended: boolean }>(`/sales/ai/conversations/${conv.id}/web-chat/end`, { method: 'POST', body: {} }),
    onSuccess: (r) => toast.success(r.ended ? 'Chat link ended. The customer can no longer open this chat.' : 'This chat link was already ended.'),
    onError: onErr,
  });
  const assignMut = useMutation({
    mutationFn: (userId: string | null) => api(`/sales/inbox/${conv.id}/assign`, { method: 'POST', body: { userId } }),
    onSuccess: () => (toast.success('Assignment updated'), refresh()),
    onError: onErr,
  });
  const statusMut = useMutation({
    mutationFn: (body: { status: string; lostReason?: string }) => api(`/sales/inbox/${conv.id}/status`, { method: 'POST', body }),
    onSuccess: () => (setLostOpen(false), refresh()),
    onError: onErr,
  });
  const replyMut = useMutation({
    mutationFn: () =>
      isComment
        ? api(`/commerce/social/comments/${latestInbound!.id}/reply`, { method: 'POST', body: { replyText: reply.trim() } })
        : api('/commerce/social/messages', {
            method: 'POST',
            body: { channel: conv.channel, threadKey: conv.threadKey, customerName: conv.customerName, direction: 'OUTBOUND', body: reply.trim() },
          }),
    onSuccess: () => (setReply(''), refresh()),
    onError: onErr,
  });

  // The seller's own voice: goes to the customer as a voice note (Telegram, Messenger, web chat); its text is in the inbox.
  const voiceMut = useMutation({
    mutationFn: (audio: Blob) => {
      const form = new FormData();
      form.append('audio', audio, audio.type.includes('mp4') ? 'voice.m4a' : 'voice.webm');
      return api(`/sales/inbox/${conv.id}/voice`, { method: 'POST', form });
    },
    onSuccess: () => (toast.success('Voice message sent'), refresh()),
    onError: onErr,
  });

  const isMine = conv.assignedUserId === data.me.userId;
  const canClaim = !isMine && (!conv.assignedUserId || conv.canReassign) && conv.status !== 'WON';
  const responseMins = conv.firstResponseAt ? minutesBetween(conv.firstInboundAt, conv.firstResponseAt) : null;

  return (
    <section className={cx(cardCls, 'flex min-h-[560px] flex-col overflow-hidden')}>
      {/* Header */}
      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 p-5">
        <div className="min-w-0">
          <h2 className="truncate text-lg font-bold text-slate-900">{conv.customerName}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
            <ChannelChip channel={conv.channel} />
            <StatusChip status={conv.status} />
            {conv.customerPhone && (
              <a href={`tel:${conv.customerPhone}`} className="inline-flex items-center gap-1 font-semibold text-indigo-700 hover:underline">
                <Icon name="call" className="text-[13px]" /> {conv.customerPhone}
              </a>
            )}
          </div>
          <div className="mt-1.5 text-[11px] text-slate-500">
            {conv.assignedUserName ? (
              <>
                Owner <b className="text-slate-800">{conv.assignedUserName}</b>
                {conv.assignmentReason && ` · ${REASON_LABEL[conv.assignmentReason] ?? conv.assignmentReason}`}
              </>
            ) : (
              <b className="text-rose-700">Unassigned</b>
            )}
            {conv.team && ` · ${conv.team.name}`}
            {responseMins !== null ? ` · first reply in ${fmtDuration(responseMins)}` : conv.status === 'NEW' ? ` · waiting ${fmtAgo(conv.firstInboundAt)}` : ''}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {conv.channel === 'WEB_CHAT' && conv.canUpdate && (
            <button
              type="button"
              disabled={endWebChat.isPending}
              onClick={() => window.confirm('End this chat link? The customer can no longer open this chat (they can start a new one).') && endWebChat.mutate()}
              className={btnSecondary}
              title="Stop this customer's chat link"
            >
              <Icon name="link_off" className="text-[15px]" /> End chat link
            </button>
          )}
          {canClaim && (
            <button type="button" disabled={claimMut.isPending} onClick={() => claimMut.mutate()} className={btnPrimary}>
              <Icon name="pan_tool" className="text-[15px]" /> {conv.assignedUserId ? 'Take over' : 'Claim'}
            </button>
          )}
          {conv.canReassign && (
            <select
              aria-label="Assign to"
              value={conv.assignedUserId ?? ''}
              disabled={assignMut.isPending}
              onChange={(e) => assignMut.mutate(e.target.value || null)}
              className={pillInput}
            >
              <option value="">Unassigned</option>
              {assignees.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          )}
          {conv.canUpdate && conv.status !== 'WON' && (
            <>
              {conv.status !== 'WAITING' && conv.status !== 'LOST' && (
                <button type="button" onClick={() => statusMut.mutate({ status: 'WAITING' })} className={btnSecondary} title="Waiting for the customer to answer">
                  <Icon name="hourglass_top" className="text-[15px]" /> Waiting
                </button>
              )}
              {conv.status === 'LOST' || conv.status === 'WAITING' ? (
                <button type="button" onClick={() => statusMut.mutate({ status: 'NEW' })} className={btnSecondary}>
                  <Icon name="restart_alt" className="text-[15px]" /> Reopen
                </button>
              ) : (
                <button type="button" onClick={() => setLostOpen(true)} className={btnSecondary}>
                  <Icon name="block" className="text-[15px]" /> Lost
                </button>
              )}
            </>
          )}
        </div>
      </header>

      {linkedOrder && (
        <div className="mx-4 mt-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-surface-container-low/70 px-3 py-2 text-xs ring-1 ring-outline-variant/20">
          <div className="min-w-0">
            <span className="font-code-mono font-bold text-primary">{linkedOrder.orderNumber}</span> · ${linkedOrder.grandTotal.toFixed(2)} ·{' '}
            <span className={linkedOrder.paymentStatus === 'PAID' ? 'font-semibold text-emerald-700' : 'text-outline'}>{linkedOrder.paymentStatus}</span>
            {linkedOrder.discountRequestStatus === 'PENDING' && <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800">Discount waiting approval</span>}
            {linkedOrder.paymentClaimedAt && linkedOrder.paymentStatus !== 'PAID' && (
              <button type="button" onClick={() => setProofOpen(true)} className="ml-2 inline-flex items-center gap-1 rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-bold text-amber-800 hover:bg-amber-200">
                <Icon name="receipt_long" className="text-[12px]" /> Customer says paid · View proof
              </button>
            )}
          </div>
          {linkedOrder.status !== 'CANCELLED' && linkedOrder.paymentStatus !== 'PAID' && (
            <div className="flex shrink-0 gap-1.5">
              <button type="button" onClick={() => setDiscountOrder(linkedOrder)} className="inline-flex items-center gap-1 rounded-full bg-rose-50 px-2.5 py-1 font-bold text-rose-700">
                <Icon name="sell" className="text-[13px]" /> Give discount
              </button>
              <button type="button" disabled={copyPayLink.isPending} onClick={() => copyPayLink.mutate(linkedOrder.id)} className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2.5 py-1 font-bold text-sky-800">
                <Icon name="link" className="text-[13px]" /> Pay link
              </button>
            </div>
          )}
        </div>
      )}
      <GiveDiscountModal order={discountOrder} onClose={() => (setDiscountOrder(null), void orderQ.refetch())} />
      <PaymentProofsModal order={proofOpen && linkedOrder ? linkedOrder : null} onClose={() => setProofOpen(false)} />

      {/* Timeline */}
      <div className="flex-1 space-y-3 overflow-y-auto bg-slate-50/60 p-5">
        {threadQ.isLoading ? (
          <Skeleton className="h-24 w-2/3 rounded-2xl" />
        ) : timeline.length === 0 ? (
          <p className="text-center text-xs text-slate-400">No messages recorded yet.</p>
        ) : (
          timeline.map((t) => {
            const byAi = t.direction === 'OUTBOUND' && Boolean(t.by?.endsWith('(AI)'));
            return (
              <div key={t.id} className={cx('flex', t.direction === 'OUTBOUND' ? 'justify-end' : 'justify-start')}>
                <div
                  className={cx(
                    'max-w-[75%] rounded-2xl px-3.5 py-2 text-sm shadow-sm',
                    t.direction === 'INBOUND' ? 'rounded-bl-md bg-white text-slate-800 ring-1 ring-slate-200' : byAi ? 'rounded-br-md bg-fuchsia-600 text-white' : 'rounded-br-md bg-indigo-600 text-white',
                  )}
                >
                  {t.voiceSeconds != null && (
                    <VoicePlayer src={buildUrl(`/sales/inbox/messages/${t.id}/audio`, { companyId: getActiveCompanyId() })} seconds={t.voiceSeconds} tone={t.direction === 'OUTBOUND' ? 'dark' : 'light'} />
                  )}
                  <div className={cx('whitespace-pre-wrap break-words', t.voiceSeconds != null && 'text-[13px] italic opacity-90')}>
                    <LinkedText text={t.voiceSeconds != null && t.text === '🎤' ? 'Voice message' : t.text} />
                  </div>
                  <div className={cx('mt-1 flex items-center gap-1 text-[10px]', t.direction === 'OUTBOUND' ? (byAi ? 'text-fuchsia-100' : 'text-indigo-100') : 'text-slate-400')}>
                    {byAi && <Icon name="smart_toy" className="text-[12px]" />}
                    {t.by ? `${t.by} · ` : ''}
                    {fmtDateTime(t.at)}
                  </div>
                </div>
              </div>
            );
          })
        )}
        {typingUsers.length > 0 && (
          <div className="flex items-center gap-2 text-xs text-slate-500">
            <span className="inline-flex items-center gap-1 rounded-full bg-white px-3 py-1.5 shadow-sm ring-1 ring-slate-200">
              <span className="typing-dot h-1.5 w-1.5 rounded-full bg-indigo-500" />
              <span className="typing-dot h-1.5 w-1.5 rounded-full bg-indigo-500" />
              <span className="typing-dot h-1.5 w-1.5 rounded-full bg-indigo-500" />
              <span className="ml-1 font-medium">{typingUsers.map((t) => t.userName).join(', ')} typing…</span>
            </span>
          </div>
        )}
        {conv.status === 'LOST' && conv.lostReason && <p className="text-center text-xs text-slate-500">Marked lost: {conv.lostReason}</p>}
        <div ref={timelineEndRef} />
      </div>

      {/* Footer: reply + order */}
      <footer className="border-t border-slate-100 p-4">
        <div className="mb-3">
          <AiAssist conversationId={conv.id} closed={conv.status === 'LOST' || (isComment && !latestInbound)} />
        </div>
        {conv.status === 'WON' ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-emerald-50 px-4 py-3 text-xs text-emerald-900 ring-1 ring-emerald-200">
            <span className="inline-flex items-center gap-1.5 font-semibold">
              <Icon name="emoji_events" className="text-[16px]" /> This conversation became an order
              {conv.assignedUserName ? ` — credited to ${conv.assignedUserName}` : ''}.
            </span>
            <Link to="/app/commerce" className="inline-flex items-center gap-1 font-bold text-emerald-800 hover:underline">
              <Icon name="open_in_new" className="text-[15px]" /> Open orders
            </Link>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {QUICK_REPLIES.map((qr) => (
                <button
                  key={qr.label}
                  type="button"
                  disabled={isComment && !latestInbound}
                  onClick={() => {
                    setReply(qr.text);
                    sendTyping(true);
                  }}
                  className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700 transition hover:bg-indigo-50 hover:text-indigo-700 disabled:opacity-40"
                >
                  <Icon name={qr.icon} className="text-[13px]" /> {qr.label}
                </button>
              ))}
            </div>
            <form
              className="flex flex-wrap items-end justify-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (reply.trim()) {
                  sendTyping(false);
                  replyMut.mutate();
                }
              }}
            >
              <textarea
                aria-label="Reply"
                rows={2}
                value={reply}
                onChange={(e) => {
                  setReply(e.target.value);
                  sendTyping(e.target.value.trim().length > 0);
                }}
                onBlur={() => sendTyping(false)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && reply.trim()) {
                    e.preventDefault();
                    sendTyping(false);
                    replyMut.mutate();
                  }
                }}
                disabled={isComment && !latestInbound}
                placeholder={isComment ? 'Reply to their latest comment…' : 'Type a reply… (Enter to send)'}
                className="min-h-[44px] min-w-0 flex-1 basis-full resize-none rounded-2xl xl:basis-auto border border-slate-200 px-3.5 py-2.5 text-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100"
              />
              {!isComment && (
                <VoiceRecordButton
                  busy={voiceMut.isPending}
                  onRecorded={(audio) => voiceMut.mutate(audio)}
                  label={{ start: 'Record a voice reply', stop: 'Stop and send the voice reply', denied: 'Allow the microphone to record a voice reply' }}
                />
              )}
              <button type="submit" disabled={replyMut.isPending || !reply.trim()} className={btnPrimary}>
                <Icon name="send" className="text-[15px]" /> Send
              </button>
              <button type="button" onClick={() => setOrderOpen(true)} className={cx(btnSecondary, 'text-emerald-700')} disabled={isComment && !latestInbound}>
                <Icon name="add_shopping_cart" className="text-[15px]" /> Create order
              </button>
            </form>
          </div>
        )}
        <p className="mt-2 text-[10px] text-slate-400">Replies sync in real time across your team; send them on {CHANNEL_META[conv.channel]?.label ?? 'the channel'} too until the live channel connection is switched on.</p>
      </footer>

      <CreateOrderModal open={orderOpen} onClose={() => setOrderOpen(false)} conv={conv} commentId={isComment ? (latestInbound?.id ?? null) : null} onDone={refresh} />

      <Modal open={lostOpen} onClose={() => setLostOpen(false)} title="Mark as lost">
        <form
          className="space-y-3 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            statusMut.mutate({ status: 'LOST', lostReason: lostReason.trim() || undefined });
          }}
        >
          <Field label="Why was it lost? (optional — helps spot patterns)">
            <select value={lostReason} onChange={(e) => setLostReason(e.target.value)} className={fieldCls}>
              <option value="">No reason</option>
              <option value="Price too high">Price too high</option>
              <option value="Out of stock">Out of stock</option>
              <option value="No reply from customer">No reply from customer</option>
              <option value="Delivery not possible">Delivery not possible</option>
              <option value="Just asking">Just asking</option>
            </select>
          </Field>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setLostOpen(false)} className={btnSecondary}>
              <Icon name="close" className="text-[15px]" /> Cancel
            </button>
            <button type="submit" disabled={statusMut.isPending} className={btnPrimary}>
              <Icon name="block" className="text-[15px]" /> Mark lost
            </button>
          </div>
        </form>
      </Modal>
    </section>
  );
}

function CreateOrderModal({ open, onClose, conv, commentId, onDone }: { open: boolean; onClose: () => void; conv: Conversation; commentId: string | null; onDone: () => void }) {
  const [productId, setProductId] = useState('');
  const [qty, setQty] = useState('1');
  const [phone, setPhone] = useState(conv.customerPhone ?? '');
  const productsQ = useQuery({
    queryKey: ['commerce-products-min'],
    queryFn: () => api<{ items: { id: string; name: string; sku: string; sellingPrice: number; discountAmount: number; currency: string; status: string }[] }>('/commerce/products'),
    enabled: open,
  });
  const products = (productsQ.data?.items ?? []).filter((p) => p.status !== 'ARCHIVED');
  const mut = useMutation({
    mutationFn: () => {
      const body = { productId, quantity: Math.max(1, Number(qty) || 1), customerPhone: phone.trim() || null };
      return commentId
        ? api<{ orderNumber: string }>(`/commerce/social/comments/${commentId}/convert-order`, { method: 'POST', body })
        : api<{ orderNumber: string }>('/commerce/social/messages/convert-order', {
            method: 'POST',
            body: { ...body, threadKey: conv.threadKey, customerName: conv.customerName, channel: conv.channel },
          });
    },
    onSuccess: (r) => {
      toast.success(`Order ${r.orderNumber} created${conv.assignedUserName ? ` and credited to ${conv.assignedUserName}` : ''}`);
      onClose();
      onDone();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Modal open={open} onClose={onClose} title={`Create order for ${conv.customerName}`}>
      <form
        className="space-y-3 text-xs"
        onSubmit={(e) => {
          e.preventDefault();
          if (productId) mut.mutate();
        }}
      >
        <Field label="Product">
          <select required value={productId} onChange={(e) => setProductId(e.target.value)} className={fieldCls}>
            <option value="">Choose a product…</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {p.currency === 'KHR' ? `${Math.round(p.sellingPrice - p.discountAmount)} ៛` : `$${(p.sellingPrice - p.discountAmount).toFixed(2)}`}
              </option>
            ))}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Quantity">
            <input type="number" min={1} max={500} value={qty} onChange={(e) => setQty(e.target.value)} className={fieldCls} />
          </Field>
          <Field label="Customer phone">
            <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="012 345 678" className={fieldCls} />
          </Field>
        </div>
        <p className="text-[11px] text-slate-500">The order is credited to the lead's owner, so commission goes to the right seller. Send the customer a pay link from Orders.</p>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={btnSecondary}>
            <Icon name="close" className="text-[15px]" /> Cancel
          </button>
          <button type="submit" disabled={!productId || mut.isPending} className={btnPrimary}>
            <Icon name="add_shopping_cart" className="text-[15px]" /> Create order
          </button>
        </div>
      </form>
    </Modal>
  );
}

// ───────────────────────── Teams tab ─────────────────────────

function TeamsTab() {
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const q = useQuery({ queryKey: ['sales-teams', activeCompany?.id], queryFn: () => api<TeamsResponse>('/sales/teams') });
  const [editing, setEditing] = useState<TeamRow | 'new' | null>(null);
  const [membersFor, setMembersFor] = useState<TeamRow | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['sales-teams'] });
    void qc.invalidateQueries({ queryKey: ['sales-inbox'] });
  };
  const delMut = useMutation({
    mutationFn: (id: string) => api(`/sales/teams/${id}`, { method: 'DELETE' }),
    onSuccess: () => (toast.success('Team deleted — its leads keep their owners'), refresh()),
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isLoading || !q.data) return <Skeleton className="h-64 w-full rounded-3xl" />;
  const { teams, canManage, openLoadByUser } = q.data;

  return (
    <div className="space-y-5">
      <section className={cx(cardCls, 'flex flex-wrap items-center justify-between gap-3 p-5')}>
        <div className="min-w-0">
          <h2 className="text-base font-bold text-slate-900">Sales teams</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            New leads go to the first active team that handles their channel. A returning customer always goes back to their previous seller.
          </p>
        </div>
        {canManage && (
          <button type="button" onClick={() => setEditing('new')} className={btnPrimary}>
            <Icon name="group_add" className="text-[16px]" /> New team
          </button>
        )}
      </section>

      {teams.length === 0 ? (
        <section className={cx(cardCls, 'p-8')}>
          <EmptyState
            icon="groups"
            title="No sales teams yet"
            description={canManage ? 'Create a team, add sellers, and new comments and chats will be assigned automatically. Until then everyone sees every lead.' : 'Ask a company admin to set up sales teams.'}
          />
        </section>
      ) : (
        <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-2">
          {teams.map((t) => (
            <section key={t.id} className={cx(cardCls, 'p-5', !t.isActive && 'opacity-60')}>
              <header className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h3 className="truncate text-base font-bold text-slate-900">
                    {t.name} {!t.isActive && <span className="text-xs font-semibold text-slate-400">(paused)</span>}
                  </h3>
                  {t.description && <p className="mt-0.5 text-xs text-slate-500">{t.description}</p>}
                </div>
                {canManage && (
                  <div className="flex gap-1.5">
                    <button type="button" onClick={() => setMembersFor(t)} className={btnSecondary}>
                      <Icon name="manage_accounts" className="text-[15px]" /> Members
                    </button>
                    <button type="button" onClick={() => setEditing(t)} className={btnSecondary} aria-label={`Edit ${t.name}`}>
                      <Icon name="edit" className="text-[15px]" />
                    </button>
                    <button
                      type="button"
                      onClick={() => window.confirm(`Delete "${t.name}"? Its leads keep their owners.`) && delMut.mutate(t.id)}
                      className={cx(btnSecondary, 'text-rose-700')}
                      aria-label={`Delete ${t.name}`}
                    >
                      <Icon name="delete" className="text-[15px]" />
                    </button>
                  </div>
                )}
              </header>
              <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 font-bold text-indigo-700" title={ROUTING_LABEL[t.routingMode]?.help}>
                  {ROUTING_LABEL[t.routingMode]?.label ?? t.routingMode}
                </span>
                {t.channels.length === 0 ? (
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-semibold text-slate-600">All channels</span>
                ) : (
                  t.channels.map((c) => <ChannelChip key={c} channel={c} />)
                )}
              </div>
              <ul className="mt-4 divide-y divide-slate-100 text-xs">
                {t.members.length === 0 ? (
                  <li className="py-2 text-slate-400">No members yet{canManage ? ' — add sellers with "Members".' : '.'}</li>
                ) : (
                  t.members.map((m) => (
                    <li key={m.id} className="flex items-center justify-between gap-3 py-2">
                      <span className="flex min-w-0 items-center gap-2">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-[10px] font-bold text-indigo-700">{m.userName.slice(0, 2).toUpperCase()}</span>
                        <span className="truncate font-semibold text-slate-800">{m.userName}</span>
                        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">{ROLE_LABEL[m.role] ?? m.role}</span>
                      </span>
                      <span className="shrink-0 text-slate-500">{m.role === 'MANAGER' ? 'oversees' : `${openLoadByUser[m.userId] ?? 0} open`}</span>
                    </li>
                  ))
                )}
              </ul>
            </section>
          ))}
        </div>
      )}

      {editing && <TeamModal team={editing === 'new' ? null : editing} onClose={() => setEditing(null)} onSaved={refresh} />}
      {membersFor && <MembersModal team={membersFor} candidates={q.data.candidates} onClose={() => setMembersFor(null)} onSaved={refresh} />}
    </div>
  );
}

function TeamModal({ team, onClose, onSaved }: { team: TeamRow | null; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState(team?.name ?? '');
  const [description, setDescription] = useState(team?.description ?? '');
  const [routingMode, setRoutingMode] = useState(team?.routingMode ?? 'ROUND_ROBIN');
  const [channels, setChannels] = useState<Channel[]>(team?.channels ?? []);
  const [isActive, setIsActive] = useState(team?.isActive ?? true);
  const mut = useMutation({
    mutationFn: () => {
      const body = { name: name.trim(), description: description.trim() || null, routingMode, channels, isActive };
      return team ? api(`/sales/teams/${team.id}`, { method: 'PATCH', body }) : api('/sales/teams', { method: 'POST', body });
    },
    onSuccess: () => (toast.success(team ? 'Team updated' : 'Team created — now add its members'), onSaved(), onClose()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const toggle = (c: Channel) => setChannels((cur) => (cur.includes(c) ? cur.filter((x) => x !== c) : [...cur, c]));

  return (
    <Modal open onClose={onClose} title={team ? `Edit ${team.name}` : 'New sales team'}>
      <form
        className="space-y-4 text-xs"
        onSubmit={(e) => {
          e.preventDefault();
          mut.mutate();
        }}
      >
        <Field label="Team name">
          <input required minLength={2} maxLength={80} value={name} onChange={(e) => setName(e.target.value)} placeholder="Facebook page team" className={fieldCls} />
        </Field>
        <Field label="Description (optional)">
          <input maxLength={300} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Handles the main page and Messenger" className={fieldCls} />
        </Field>
        <fieldset>
          <legend className="mb-1 text-[11px] font-semibold text-slate-500">How are new leads shared?</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {Object.entries(ROUTING_LABEL).map(([k, v]) => (
              <label key={k} className={cx('cursor-pointer rounded-2xl p-3 ring-1 transition', routingMode === k ? 'bg-indigo-50 ring-indigo-300' : 'ring-slate-200 hover:bg-slate-50')}>
                <input type="radio" name="routing" value={k} checked={routingMode === k} onChange={() => setRoutingMode(k)} className="sr-only" />
                <div className="font-bold text-slate-900">{v.label}</div>
                <div className="mt-0.5 text-[11px] text-slate-500">{v.help}</div>
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="mb-1 text-[11px] font-semibold text-slate-500">Channels this team handles (none ticked = all channels)</legend>
          <div className="flex flex-wrap gap-1.5">
            {CHANNELS.map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={channels.includes(c)}
                onClick={() => toggle(c)}
                className={cx('inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-[11px] font-bold ring-1 transition', channels.includes(c) ? 'bg-indigo-600 text-white ring-indigo-600' : 'bg-white text-slate-600 ring-slate-200 hover:bg-slate-50')}
              >
                <Icon name={CHANNEL_META[c].icon} className="text-[13px]" /> {CHANNEL_META[c].label}
              </button>
            ))}
          </div>
        </fieldset>
        {team && (
          <label className="flex items-center gap-2 font-semibold text-slate-700">
            <input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} className="rounded" /> Active (paused teams receive no new leads)
          </label>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={btnSecondary}>
            <Icon name="close" className="text-[15px]" /> Cancel
          </button>
          <button type="submit" disabled={mut.isPending} className={btnPrimary}>
            <Icon name={team ? 'save' : 'group_add'} className="text-[15px]" /> {team ? 'Save team' : 'Create team'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function MembersModal({ team, candidates, onClose, onSaved }: { team: TeamRow; candidates: TeamsResponse['candidates']; onClose: () => void; onSaved: () => void }) {
  const [roles, setRoles] = useState<Record<string, string>>(() => Object.fromEntries(team.members.map((m) => [m.userId, m.role])));
  const mut = useMutation({
    mutationFn: () => api(`/sales/teams/${team.id}/members`, { method: 'PUT', body: { members: Object.entries(roles).map(([userId, role]) => ({ userId, role })) } }),
    onSuccess: () => (toast.success('Team members saved'), onSaved(), onClose()),
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <Modal open onClose={onClose} title={`Members of ${team.name}`}>
      <div className="space-y-3 text-xs">
        <p className="text-slate-500">Sellers and team leads receive new leads. Managers see the whole team but are not in the rotation.</p>
        <ul className="max-h-[50vh] divide-y divide-slate-100 overflow-y-auto rounded-2xl ring-1 ring-slate-200">
          {candidates.map((c) => {
            const on = c.userId in roles;
            return (
              <li key={c.userId} className="flex items-center justify-between gap-3 px-3 py-2.5">
                <label className="flex min-w-0 cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={(e) =>
                      setRoles((cur) => {
                        const next = { ...cur };
                        if (e.target.checked) next[c.userId] = 'SELLER';
                        else delete next[c.userId];
                        return next;
                      })
                    }
                    className="rounded"
                  />
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-slate-800">{c.name}</span>
                    <span className="block truncate text-[11px] text-slate-400">{c.email}</span>
                  </span>
                </label>
                <select
                  aria-label={`Role for ${c.name}`}
                  disabled={!on}
                  value={roles[c.userId] ?? 'SELLER'}
                  onChange={(e) => setRoles((cur) => ({ ...cur, [c.userId]: e.target.value }))}
                  className={cx(pillInput, 'h-8 disabled:opacity-40')}
                >
                  {Object.entries(ROLE_LABEL).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </li>
            );
          })}
        </ul>
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className={btnSecondary}>
            <Icon name="close" className="text-[15px]" /> Cancel
          </button>
          <button type="button" disabled={mut.isPending} onClick={() => mut.mutate()} className={btnPrimary}>
            <Icon name="check" className="text-[15px]" /> Save members ({Object.keys(roles).length})
          </button>
        </div>
      </div>
    </Modal>
  );
}
