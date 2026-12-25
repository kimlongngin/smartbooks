import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Icon } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast } from '@/stores';

// ───────────────────────── Shared types (AI Sales Agent) ─────────────────────────

export interface OrderDraft {
  items: { productId: string; name: string; quantity: number; unitPrice: number }[];
  currency: string;
  discountPct: number;
  subtotal: number;
  discount: number;
  total: number;
  customerName: string;
  customerPhone: string | null;
  deliveryAddress: string | null;
}
export interface ProductCardItem {
  productId: string;
  sku?: string | null;
  name: string;
  nameKm?: string | null;
  category?: string | null;
  description?: string | null;
  price: number;
  regularPrice?: number | null;
  discountAmount?: number;
  unit?: string | null;
  currency: string;
  stock: number | null;
  url: string;
  images?: string[];
}
export type AgentAction =
  | { type: 'CREATE_ORDER'; status: 'PROPOSED' | 'DONE' | 'FAILED' | 'SIMULATED'; draft: OrderDraft; result?: { orderNumber: string; total: number; currency: string }; error?: string }
  | { type: 'PAY_LINK'; status: 'PROPOSED' | 'DONE' | 'FAILED' | 'SIMULATED'; result?: { url: string; orderNumber: string; balance: number; currency: string }; error?: string }
  | { type: 'PRODUCTS'; status: 'DONE'; kind: 'list' | 'cards'; items: ProductCardItem[]; more: number };
export interface ToolLogEntry {
  tool: string;
  args: Record<string, unknown>;
  result: Record<string, unknown>;
  ms: number;
}
export interface AiTurn {
  id: string;
  conversationId: string | null;
  trigger: 'INBOUND' | 'MANUAL' | 'TEST';
  mode: 'SUGGEST' | 'AUTO' | 'TEST';
  status: 'PENDING' | 'DRAFT' | 'SENT' | 'DISCARDED' | 'SUPERSEDED' | 'HANDOFF' | 'FAILED';
  customerText: string;
  replyText: string;
  sentText: string | null;
  actions: AgentAction[];
  toolLog: ToolLogEntry[];
  handoffReason: string | null;
  orderId: string | null;
  model: string;
  latencyMs: number;
  error: string | null;
  decidedByName: string | null;
  createdAt: string;
}
interface Memory {
  id: string;
  kind: string;
  fact: string;
  createdAt: string;
}
interface ConversationAi {
  enabled: boolean;
  mode: 'SUGGEST' | 'AUTO';
  agentName: string;
  aiPaused: boolean;
  aiHandoffReason: string | null;
  draft: AiTurn | null;
  pending: boolean;
  turns: AiTurn[];
  memories: Memory[];
  canUpdate: boolean;
}

export const money = (n: number, currency: string) => (currency === 'KHR' ? `${Math.round(n).toLocaleString('en-US')}៛` : `$${n.toFixed(2)}`);

const IMAGE_URL = /(?:\.(?:jpe?g|png|gif|webp|avif)(?:\?\S*)?$|\/public\/commerce\/media\/)/i;

/** Chat text with its web links clickable (product pages, KHQR pay links) and product photos shown as pictures. */
export function LinkedText({ text, linkClassName }: { text: string; linkClassName?: string }) {
  const parts = text.split(/(https?:\/\/[^\s]+)/g);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 && IMAGE_URL.test(part) ? (
          <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="mr-1 mt-1 inline-block align-top">
            <img src={part} alt="" loading="lazy" className="h-24 w-24 rounded-lg bg-white object-cover ring-1 ring-black/10" />
          </a>
        ) : i % 2 === 1 ? (
          <a key={i} href={part} target="_blank" rel="noopener noreferrer" className={cx('break-all underline underline-offset-2', linkClassName)}>
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </>
  );
}

export const TOOL_LABEL: Record<string, string> = {
  search_products: 'Searched products',
  list_products: 'Product list',
  knowledge_search: 'Retrieved company knowledge',
  product_check: 'Product check',
  get_product: 'Read product details',
  quote: 'Worked out a price',
  create_order: 'Order',
  send_payment_link: 'Payment link',
  check_payment: 'Checked payment',
  remember_customer: 'Remembered',
  handoff_to_human: 'Asked for a colleague',
  price_check: 'Price check',
  reply_check: 'Reply check',
  payment_check: 'Payment check',
  order_check: 'Order check',
};

/** One line per tool the agent used, so staff can see why it answered as it did. */
export function ToolTrail({ log, className }: { log: ToolLogEntry[]; className?: string }) {
  if (!log.length) return null;
  return (
    <ul className={cx('space-y-0.5 text-[11px] text-slate-500', className)}>
      {log.map((t, i) => {
        const r = t.result ?? {};
        const products = Array.isArray(r.products) ? (r.products as { name: string; price: number; currency: string; stock: number | string }[]) : null;
        const detail =
          typeof r.error === 'string'
            ? `✗ ${r.error}`
            : products
              ? products.length
                ? products.map((p) => `${p.name} ${money(p.price, p.currency)} (stock ${p.stock})`).join(' · ')
                : 'nothing found'
              : t.tool === 'search_products'
                ? ''
                : typeof r.status === 'string'
                  ? r.status
                  : typeof r.total === 'number'
                    ? `total ${money(r.total, String(r.currency ?? 'USD'))}`
                    : typeof r.payment_status === 'string'
                      ? String(r.payment_status)
                      : '';
        const arg = t.tool === 'search_products' ? `“${String(t.args.query ?? '')}”` : t.tool === 'remember_customer' ? `“${String(t.args.fact ?? '')}”` : t.tool === 'handoff_to_human' ? String(t.args.reason ?? '') : '';
        return (
          <li key={i} className="flex gap-1.5">
            <Icon name={typeof r.error === 'string' ? 'error' : 'check_circle'} className={cx('mt-px text-[13px]', typeof r.error === 'string' ? 'text-rose-500' : 'text-emerald-500')} />
            <span className="min-w-0">
              <b className="font-semibold text-slate-600">{TOOL_LABEL[t.tool] ?? t.tool}</b> {arg} {detail && <span className="text-slate-500">— {detail}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function ActionChips({ actions }: { actions: AgentAction[] }) {
  if (!actions.length) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {actions.map((a, i) =>
        a.type === 'CREATE_ORDER' ? (
          <span key={i} className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold', a.status === 'FAILED' ? 'bg-rose-100 text-rose-700' : 'bg-emerald-100 text-emerald-800')}>
            <Icon name="add_shopping_cart" className="text-[13px]" />
            {a.status === 'PROPOSED' ? 'Will create order: ' : a.status === 'DONE' ? `Order ${a.result?.orderNumber}: ` : 'Order failed: '}
            {a.draft.items.map((it) => `${it.quantity}× ${it.name}`).join(', ')} · {money(a.draft.total, a.draft.currency)}
            {a.draft.discountPct > 0 ? ` (−${a.draft.discountPct}%)` : ''}
          </span>
        ) : a.type === 'PRODUCTS' ? (
          <span key={i} className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-bold text-amber-800" title={a.items.map((it) => `${it.name} — ${money(it.price, it.currency)}`).join('\n')}>
            <Icon name="storefront" className="text-[13px]" />
            {a.kind === 'list' ? 'Adds the product list' : 'Adds product links'}: {a.items.map((it) => it.name).join(', ')}
          </span>
        ) : (
          <span key={i} className={cx('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-bold', a.status === 'FAILED' ? 'bg-rose-100 text-rose-700' : 'bg-sky-100 text-sky-800')}>
            <Icon name="qr_code_2" className="text-[13px]" /> {a.status === 'PROPOSED' ? 'Will add KHQR pay link' : 'KHQR pay link added'}
          </span>
        ),
      )}
    </div>
  );
}

/**
 * The AI Sales Agent inside one Sales Inbox conversation: its draft to send or discard, "Ask AI",
 * hand-over state, and what it remembers about the customer.
 */
export function AiAssist({ conversationId, closed }: { conversationId: string; closed: boolean }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['ai-conv', conversationId],
    queryFn: () => api<ConversationAi>(`/sales/ai/conversations/${conversationId}`),
    refetchInterval: (query) => (query.state.data?.pending ? 3000 : false),
  });
  const data = q.data;
  const [text, setText] = useState('');
  const [showMemory, setShowMemory] = useState(false);
  const [showTrail, setShowTrail] = useState(false);
  const draftId = data?.draft?.id;
  useEffect(() => {
    setText(data?.draft?.replyText ?? '');
  }, [draftId]); // eslint-disable-line react-hooks/exhaustive-deps -- a new draft resets the editor, edits are kept otherwise

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['ai-conv', conversationId] });
    void qc.invalidateQueries({ queryKey: ['sales-inbox'] });
    void qc.invalidateQueries({ queryKey: ['sales-thread', conversationId] });
  };
  const onErr = (e: unknown) => (toast.error(errorMessage(e)), refresh());
  const ask = useMutation({ mutationFn: () => api(`/sales/ai/conversations/${conversationId}/ask`, { method: 'POST' }), onSuccess: refresh, onError: onErr });
  const send = useMutation({
    mutationFn: (id: string) => api(`/sales/ai/turns/${id}/send`, { method: 'POST', body: text.trim() && text.trim() !== data?.draft?.replyText ? { text: text.trim() } : {} }),
    onSuccess: () => (toast.success(t('Sent', 'បានផ្ញើ')), refresh()),
    onError: onErr,
  });
  const discard = useMutation({ mutationFn: (id: string) => api(`/sales/ai/turns/${id}/discard`, { method: 'POST' }), onSuccess: refresh, onError: onErr });
  const pause = useMutation({ mutationFn: (paused: boolean) => api(`/sales/ai/conversations/${conversationId}/pause`, { method: 'POST', body: { paused } }), onSuccess: refresh, onError: onErr });
  const forget = useMutation({ mutationFn: (id: string) => api(`/sales/ai/conversations/${conversationId}/memories/${id}`, { method: 'DELETE' }), onSuccess: refresh, onError: onErr });

  if (!data) return null;
  const draft = data.draft;
  const lastFailed = data.turns[0]?.status === 'FAILED' ? data.turns[0] : null;
  const name = data.agentName;

  return (
    <div className="space-y-2">
      {data.aiPaused ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-amber-50 px-3 py-2 text-xs text-amber-900 ring-1 ring-amber-200">
          <span className="inline-flex items-center gap-1.5">
            <Icon name="support_agent" className="text-[16px]" />
            <b>{t(`${name} handed this customer to you`, `${name} បានបញ្ជូនអតិថិជននេះមកអ្នក`)}</b>
            {data.aiHandoffReason ? ` — ${data.aiHandoffReason}` : ''}
          </span>
          {data.canUpdate && data.enabled && (
            <button type="button" disabled={pause.isPending} onClick={() => pause.mutate(false)} className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 font-bold text-amber-900 ring-1 ring-amber-300 hover:bg-amber-100">
              <Icon name="smart_toy" className="text-[14px]" /> {t('Let AI answer again', 'ឱ្យ AI ឆ្លើយវិញ')}
            </button>
          )}
        </div>
      ) : (
        data.enabled &&
        !closed && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-fuchsia-800">
            <span className="inline-flex items-center gap-1 font-semibold">
              <Icon name="smart_toy" className="text-[14px]" />
              {data.mode === 'AUTO' ? t(`${name} answers this customer automatically`, `${name} ឆ្លើយអតិថិជននេះដោយស្វ័យប្រវត្តិ`) : t(`${name} drafts replies for you to send`, `${name} រៀបចំសារឱ្យអ្នកផ្ញើ`)}
            </span>
            {data.canUpdate && (
              <button type="button" disabled={pause.isPending} onClick={() => pause.mutate(true)} className="font-bold text-slate-500 hover:text-slate-800">
                {t('Pause AI for this customer', 'ផ្អាក AI សម្រាប់អតិថិជននេះ')}
              </button>
            )}
          </div>
        )
      )}

      {data.pending && (
        <div className="inline-flex items-center gap-2 rounded-full bg-fuchsia-50 px-3 py-1.5 text-xs font-semibold text-fuchsia-800 ring-1 ring-fuchsia-200">
          <span className="typing-dot h-1.5 w-1.5 rounded-full bg-fuchsia-500" />
          <span className="typing-dot h-1.5 w-1.5 rounded-full bg-fuchsia-500" />
          <span className="typing-dot h-1.5 w-1.5 rounded-full bg-fuchsia-500" />
          {t(`${name} is writing…`, `${name} កំពុងសរសេរ…`)}
        </div>
      )}

      {lastFailed && !data.pending && !draft && (
        <p className="rounded-2xl bg-rose-50 px-3 py-2 text-xs text-rose-800 ring-1 ring-rose-200">
          <Icon name="error" className="mr-1 align-[-3px] text-[15px]" />
          {t('The AI could not answer', 'AI មិនអាចឆ្លើយបាន')}: {lastFailed.error}
        </p>
      )}

      {draft && (
        <div className="space-y-2 rounded-2xl bg-fuchsia-50/70 p-3 ring-1 ring-fuchsia-200">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold text-fuchsia-900">
              <Icon name="auto_awesome" className="text-[15px]" /> {t(`${name} suggests`, `${name} ស្នើ`)}
              <span className="font-normal text-fuchsia-700">· {(draft.latencyMs / 1000).toFixed(1)}s</span>
            </span>
            <button type="button" onClick={() => setShowTrail((v) => !v)} className="text-[11px] font-semibold text-fuchsia-800 hover:underline">
              {showTrail ? t('Hide steps', 'លាក់ជំហាន') : t(`What it checked (${draft.toolLog.length})`, `អ្វីដែលវាបានពិនិត្យ (${draft.toolLog.length})`)}
            </button>
          </div>
          {draft.handoffReason && (
            <p className="text-[11px] font-semibold text-amber-800">
              <Icon name="support_agent" className="mr-1 align-[-3px] text-[14px]" />
              {t('It wants a colleague to take over', 'វាចង់ឱ្យបុគ្គលិកជួយបន្ត')}: {draft.handoffReason}
            </p>
          )}
          {showTrail && <ToolTrail log={draft.toolLog} className="rounded-xl bg-white/70 p-2" />}
          <textarea
            aria-label={t('AI suggestion', 'សំណើ AI')}
            rows={Math.min(6, Math.max(2, text.split('\n').length))}
            value={text}
            onChange={(e) => setText(e.target.value)}
            className="w-full resize-none rounded-xl border border-fuchsia-200 bg-white px-3 py-2 text-sm focus:border-fuchsia-400 focus:outline-none focus:ring-2 focus:ring-fuchsia-100"
          />
          <ActionChips actions={draft.actions} />
          {draft.error && <p className="text-[11px] text-rose-700">{draft.error}</p>}
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" disabled={discard.isPending} onClick={() => discard.mutate(draft.id)} className="inline-flex h-8 items-center gap-1 rounded-full bg-white px-3 text-xs font-bold text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50">
              <Icon name="close" className="text-[14px]" /> {t('Discard', 'បោះបង់')}
            </button>
            <button
              type="button"
              disabled={send.isPending || !text.trim()}
              onClick={() => send.mutate(draft.id)}
              className="inline-flex h-8 items-center gap-1 rounded-full bg-fuchsia-600 px-3.5 text-xs font-bold text-white shadow-sm hover:bg-fuchsia-700 disabled:opacity-50"
            >
              <Icon name="send" className="text-[14px]" />
              {draft.actions.some((a) => a.status === 'PROPOSED') ? t('Send & create order', 'ផ្ញើ និងបង្កើតការបញ្ជាទិញ') : t('Send', 'ផ្ញើ')}
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        {!draft && !data.pending && !closed && (
          <button
            type="button"
            disabled={ask.isPending}
            onClick={() => ask.mutate()}
            className="inline-flex items-center gap-1 rounded-full bg-fuchsia-50 px-2.5 py-1 text-[11px] font-bold text-fuchsia-800 ring-1 ring-fuchsia-200 transition hover:bg-fuchsia-100 disabled:opacity-50"
          >
            <Icon name="auto_awesome" className="text-[13px]" /> {t('Ask AI for a reply', 'សុំ AI ជួយឆ្លើយ')}
          </button>
        )}
        {data.memories.length > 0 && (
          <button type="button" onClick={() => setShowMemory((v) => !v)} className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-200">
            <Icon name="psychology" className="text-[13px]" /> {t(`AI remembers ${data.memories.length}`, `AI ចងចាំ ${data.memories.length}`)}
          </button>
        )}
        <Link to="/app/sales/ai-agent" className="ml-auto text-[11px] font-semibold text-slate-400 hover:text-fuchsia-700">
          {t('AI agent settings', 'ការកំណត់ AI')}
        </Link>
      </div>
      {showMemory && (
        <ul className="flex flex-wrap gap-1.5">
          {data.memories.map((m) => (
            <li key={m.id} className="inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[11px] text-slate-700 ring-1 ring-slate-200">
              <span className="font-bold text-slate-400">{m.kind.toLowerCase()}</span> {m.fact}
              {data.canUpdate && (
                <button type="button" aria-label={t('Forget', 'បំភ្លេច')} onClick={() => forget.mutate(m.id)} className="text-slate-300 hover:text-rose-600">
                  <Icon name="close" className="text-[13px]" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
