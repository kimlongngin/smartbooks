import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, EmptyState, Icon, Skeleton } from '@/components/ui';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtDateTime } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { ToolTrail, money, type AgentAction, type AiTurn, type ToolLogEntry } from './AiAssist';
import { ProductCardGrid } from './AiStudioWidgets';

const card = 'rounded-2xl border border-slate-200 bg-white shadow-sm';
const field = 'h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-800 focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100';

// ───────────────────────── 1. Live Inbox Tab ─────────────────────────

interface InboxFeedItem {
  id: string;
  customerKey: string;
  customerName: string;
  customerPhone: string | null;
  channel: string;
  status: string;
  aiPaused: boolean;
  aiHandoffReason: string | null;
  lastMessageText: string;
  lastMessageAt: string;
  unreadCount: number;
  assignedUserName: string | null;
  latestTurn: AiTurn | null;
  order: { id: string; orderNumber: string; grandTotal: number; paidAmount: number; paymentStatus: string; status: string; currency: string } | null;
}

export function LiveInboxTab() {
  const { t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const [channel, setChannel] = useState('');
  const [search, setSearch] = useState('');
  const q = useQuery({
    queryKey: ['ai-studio', 'inbox-feed', company?.id, channel],
    queryFn: () => api<{ items: InboxFeedItem[] }>('/sales/ai/inbox-feed', { query: { channel: channel || undefined } }),
    refetchInterval: 15_000,
  });
  const toggleAi = useMutation({
    mutationFn: ({ id, paused }: { id: string; paused: boolean }) => api(`/sales/ai/conversations/${id}/pause`, { method: 'POST', body: { paused } }),
    onSuccess: () => {
      toast.success(t('Updated AI control mode', 'បានប្តូរការគ្រប់គ្រង AI'));
      void qc.invalidateQueries({ queryKey: ['ai-studio', 'inbox-feed'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const items = (q.data?.items ?? []).filter((c) => {
    if (!search.trim()) return true;
    const s = search.toLowerCase();
    return c.customerName.toLowerCase().includes(s) || (c.customerPhone ?? '').includes(s) || c.lastMessageText.toLowerCase().includes(s);
  });

  return (
    <section className={cx(card, 'overflow-hidden')}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-4">
        <div>
          <h2 className="text-base font-bold text-slate-900">{t('Unified Live Inbox', 'ប្រអប់សារផ្ទាល់រួម')}</h2>
          <p className="text-xs text-slate-500">
            {t('Monitor Facebook, Telegram & TikTok conversations. Take over or resume AI in one click.', 'តាមដានការសន្ទនា Facebook, Telegram និង TikTok។ ប្តូររវាង AI និងបុគ្គលិកដោយចុចតែម្តង។')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('Search customer…', 'ស្វែងរកអតិថិជន…')}
            className={cx(field, 'h-9 w-48')}
          />
          <select value={channel} onChange={(e) => setChannel(e.target.value)} className={cx(field, 'h-9 w-44')}>
            <option value="">{t('All channels', 'គ្រប់ប៉ុស្តិ៍')}</option>
            <option value="FACEBOOK_MESSENGER">Facebook Messenger</option>
            <option value="FACEBOOK_COMMENT">Facebook Comments</option>
            <option value="TELEGRAM">Telegram</option>
            <option value="TIKTOK_COMMENT">TikTok Comments</option>
          </select>
          <Link to="/app/sales-inbox" className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 text-xs font-bold text-white hover:bg-indigo-700">
            <Icon name="forum" className="text-[16px]" /> {t('Open Full Inbox', 'បើកប្រអប់សារពេញ')}
          </Link>
        </div>
      </div>

      {q.isLoading ? (
        <Skeleton className="m-4 h-48 rounded-xl" />
      ) : !items.length ? (
        <div className="p-10">
          <EmptyState icon="inbox" title={t('No live conversations yet', 'មិនទាន់មានការសន្ទនាផ្ទាល់')} description={t('Connect Facebook, Telegram or TikTok in Sales Inbox to let AutoBooks AI respond to live customers.', 'ភ្ជាប់ Facebook, Telegram ឬ TikTok ក្នុងប្រអប់សារលក់ ដើម្បីឱ្យ AutoBooks AI ឆ្លើយអតិថិជនផ្ទាល់។')} />
        </div>
      ) : (
        <div className="divide-y divide-slate-100">
          {items.map((c) => (
            <div key={c.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 hover:bg-slate-50/70">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-slate-900">{c.customerName}</span>
                  {c.customerPhone && <span className="text-xs text-slate-500">{c.customerPhone}</span>}
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">{c.channel.replace(/_/g, ' ')}</span>
                  <span className={cx('rounded-full px-2 py-0.5 text-[10px] font-bold', c.aiPaused ? 'bg-amber-50 text-amber-800 ring-1 ring-amber-200' : 'bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200')}>
                    {c.aiPaused ? t('Human Controlled', 'បុគ្គលិកគ្រប់គ្រង') : t('AI Active', 'AI កំពុងឆ្លើយ')}
                  </span>
                  {c.order && (
                    <span className={cx('rounded-full px-2 py-0.5 text-[10px] font-bold', c.order.paymentStatus === 'PAID' ? 'bg-emerald-50 text-emerald-700' : 'bg-sky-50 text-sky-700')}>
                      {c.order.orderNumber} · {money(c.order.grandTotal, c.order.currency)} ({c.order.paymentStatus})
                    </span>
                  )}
                </div>
                <p className="mt-1 truncate text-xs text-slate-600">{c.lastMessageText || t('(No preview)', '(គ្មានសារ)')}</p>
                <div className="mt-1 flex items-center gap-3 text-[11px] text-slate-400">
                  <span>{fmtDateTime(c.lastMessageAt)}</span>
                  {c.aiHandoffReason && <span className="font-semibold text-amber-700">Handoff: {c.aiHandoffReason}</span>}
                  {c.latestTurn && <span>AI: {c.latestTurn.status} ({(c.latestTurn.latencyMs / 1000).toFixed(1)}s)</span>}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant={c.aiPaused ? 'primary' : 'secondary'}
                  icon={c.aiPaused ? 'smart_toy' : 'support_agent'}
                  loading={toggleAi.isPending}
                  onClick={() => toggleAi.mutate({ id: c.id, paused: !c.aiPaused })}
                >
                  {c.aiPaused ? t('Resume AI', 'បើក AI វិញ') : t('Take Over', 'បុគ្គលិកទទួល')}
                </Button>
                <Link to={`/app/sales-inbox?c=${c.id}`} className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100">
                  <Icon name="open_in_new" className="text-[14px]" /> {t('Chat', 'ជជែក')}
                </Link>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ───────────────────────── 2. Knowledge Base (RAG) Tab ─────────────────────────

interface KnowledgeEntry {
  id: string;
  category: string;
  title: string;
  content: string;
  tags: string[];
  sourceName: string | null;
  isActive: boolean;
  chunkCount: number;
  indexedAt: string | null;
  createdByName: string | null;
  updatedAt: string;
}

const KB_CATEGORIES = [
  ['FAQ', 'FAQ / Q&A'],
  ['DELIVERY', 'Delivery Policy'],
  ['RETURN', 'Return & Refund'],
  ['DISCOUNT', 'Discount & Promo'],
  ['POLICY', 'Sales Policy'],
  ['COMPANY', 'Company Profile'],
  ['PRODUCT_GUIDE', 'Product Guide'],
  ['DOCUMENT', 'Uploaded Document'],
] as const;

export function KnowledgeBaseTab({ canManage }: { canManage: boolean }) {
  const { t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const [catFilter, setCatFilter] = useState('');
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<string>('FAQ');
  const [content, setContent] = useState('');
  const [tags, setTags] = useState('');
  const [previewQuery, setPreviewQuery] = useState('');
  const [previewHits, setPreviewHits] = useState<{ id: string; category: string; title: string; content: string; score: number }[] | null>(null);

  const q = useQuery({
    queryKey: ['ai-studio', 'knowledge', company?.id, catFilter],
    queryFn: () => api<{ items: KnowledgeEntry[]; productsCount: number }>('/sales/ai/knowledge', { query: { category: catFilter || undefined } }),
  });

  const add = useMutation({
    mutationFn: () =>
      api('/sales/ai/knowledge', {
        method: 'POST',
        body: {
          category,
          title: title.trim(),
          content: content.trim(),
          tags: tags.split(',').map((s) => s.trim()).filter(Boolean),
        },
      }),
    onSuccess: () => {
      toast.success(t('Knowledge entry indexed for AI', 'បានបញ្ចូលចំណេះដឹងសម្រាប់ AI'));
      setTitle('');
      setContent('');
      setTags('');
      void qc.invalidateQueries({ queryKey: ['ai-studio', 'knowledge'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const remove = useMutation({
    mutationFn: (id: string) => api(`/sales/ai/knowledge/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success(t('Removed entry', 'បានលុប'));
      void qc.invalidateQueries({ queryKey: ['ai-studio', 'knowledge'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const toggleActive = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) => api(`/sales/ai/knowledge/${id}`, { method: 'PUT', body: { isActive } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['ai-studio', 'knowledge'] }),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const testSearch = useMutation({
    mutationFn: (query: string) => api<{ hits: { id: string; category: string; title: string; content: string; score: number }[] }>('/sales/ai/knowledge/search-preview', { method: 'POST', body: { query } }),
    onSuccess: (r) => setPreviewHits(r.hits),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const items = q.data?.items ?? [];

  return (
    <div className="grid gap-5 xl:grid-cols-[1fr_380px]">
      <div className="flex flex-col gap-5">
        {/* Live Catalog Sync Banner */}
        <section className={cx(card, 'flex flex-wrap items-center justify-between gap-3 bg-gradient-to-r from-indigo-50/80 to-purple-50/70 p-4')}>
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 text-white">
              <Icon name="inventory_2" className="text-[20px]" />
            </div>
            <div>
              <div className="text-sm font-bold text-slate-900">
                {t('Live Product Catalog Connected', 'ភ្ជាប់កាតាឡុកផលិតផលផ្ទាល់')} ({q.data?.productsCount ?? 0} {t('published products', 'ផលិតផល')})
              </div>
              <p className="text-xs text-slate-600">
                {t('Prices, discounts and stock quantities are always queried live from your PostgreSQL Product & Inventory tables — never stale embeddings.', 'តម្លៃ ការបញ្ចុះតម្លៃ និងស្តុក តែងតែទាញផ្ទាល់ពីមូលដ្ឋានទិន្នន័យផលិតផល និងស្តុក។')}
              </p>
            </div>
          </div>
          <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-800">
            ● {t('Company Isolated', 'ដាច់ដោយឡែកតាមក្រុមហ៊ុន')}
          </span>
        </section>

        {/* Entries list */}
        <section className={cx(card, 'overflow-hidden')}>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 p-4">
            <h2 className="text-base font-bold text-slate-900">
              {t('Company Knowledge Entries', 'ចំណេះដឹង និងគោលការណ៍ក្រុមហ៊ុន')} ({items.length})
            </h2>
            <select value={catFilter} onChange={(e) => setCatFilter(e.target.value)} className={cx(field, 'h-9 w-48')}>
              <option value="">{t('All categories', 'គ្រប់ប្រភេទ')}</option>
              {KB_CATEGORIES.map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          {q.isLoading ? (
            <Skeleton className="m-4 h-40 rounded-xl" />
          ) : !items.length ? (
            <div className="p-8">
              <EmptyState icon="menu_book" title={t('No knowledge entries yet', 'មិនទាន់មានចំណេះដឹង')} description={t('Add FAQs, delivery fees, warranty and return policies on the right so AutoBooks AI answers accurately.', 'បន្ថែមសំណួរញឹកញាប់ ថ្លៃដឹកជញ្ជូន ការធានា និងគោលការណ៍នៅខាងស្តាំ។')} />
            </div>
          ) : (
            <ul className="divide-y divide-slate-100">
              {items.map((entry) => (
                <li key={entry.id} className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-[10px] font-bold text-indigo-700">{entry.category}</span>
                        <h3 className="text-sm font-bold text-slate-900">{entry.title}</h3>
                        <span className="text-[11px] text-slate-400">
                          {entry.chunkCount} {t('chunks', 'ផ្នែក')} · {entry.indexedAt ? fmtDateTime(entry.indexedAt) : '—'}
                        </span>
                      </div>
                      <p className="mt-1.5 whitespace-pre-wrap text-xs leading-relaxed text-slate-600">{entry.content}</p>
                      {Array.isArray(entry.tags) && entry.tags.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {entry.tags.map((tag) => (
                            <span key={tag} className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                              #{tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                    {canManage && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => toggleActive.mutate({ id: entry.id, isActive: !entry.isActive })}
                          className={cx('rounded-lg px-2.5 py-1 text-xs font-bold', entry.isActive ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500')}
                        >
                          {entry.isActive ? t('Active', 'សកម្ម') : t('Paused', 'ផ្អាក')}
                        </button>
                        <button type="button" onClick={() => remove.mutate(entry.id)} className="text-slate-400 hover:text-rose-600">
                          <Icon name="delete" className="text-[18px]" />
                        </button>
                      </div>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {/* Right column: Add Entry + Retrieval Test */}
      <aside className="flex flex-col gap-5">
        <form
          className={cx(card, 'flex flex-col gap-3 p-4')}
          onSubmit={(e) => {
            e.preventDefault();
            if (title.trim() && content.trim()) add.mutate();
          }}
        >
          <h3 className="text-sm font-bold text-slate-900">{t('Add Knowledge / Policy / FAQ', 'បន្ថែមចំណេះដឹង / គោលការណ៍ / FAQ')}</h3>
          <select value={category} onChange={(e) => setCategory(e.target.value)} disabled={!canManage} className={field}>
            {KB_CATEGORIES.map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            disabled={!canManage}
            placeholder={t('Title (e.g. Phnom Penh & Province Delivery)', 'ចំណងជើង (ឧ. ការដឹកជញ្ជូនភ្នំពេញ និងខេត្ត)')}
            className={field}
          />
          <textarea
            rows={5}
            value={content}
            onChange={(e) => setContent(e.target.value)}
            disabled={!canManage}
            placeholder={t('Write clear facts in Khmer and/or English…', 'សរសេរព័ត៌មានច្បាស់លាស់ជាភាសាខ្មែរ ឬអង់គ្លេស…')}
            className={cx(field, 'h-32 py-2')}
          />
          <input
            value={tags}
            onChange={(e) => setTags(e.target.value)}
            disabled={!canManage}
            placeholder={t('Tags (comma-separated, e.g. delivery, ដឹកជញ្ជូន, warranty)', 'ស្លាក (ឧ. delivery, ដឹកជញ្ជូន, ធានា)')}
            className={field}
          />
          <Button type="submit" icon="add_circle" loading={add.isPending} disabled={!canManage || !title.trim() || !content.trim()}>
            {t('Index into Knowledge Base', 'បញ្ចូលទៅ Knowledge Base')}
          </Button>
        </form>

        <section className={cx(card, 'flex flex-col gap-3 p-4')}>
          <h3 className="text-sm font-bold text-slate-900">{t('Test RAG Retrieval', 'សាកល្បងស្វែងរកចំណេះដឹង (RAG)')}</h3>
          <div className="flex gap-2">
            <input
              value={previewQuery}
              onChange={(e) => setPreviewQuery(e.target.value)}
              placeholder={t('Ask a customer question…', 'សួរសំណួរអតិថិជន…')}
              className={field}
            />
            <Button size="sm" icon="search" loading={testSearch.isPending} disabled={!previewQuery.trim()} onClick={() => testSearch.mutate(previewQuery.trim())}>
              {t('Test', 'សាក')}
            </Button>
          </div>
          {previewHits && (
            <div className="space-y-2 text-xs">
              {previewHits.length === 0 ? (
                <p className="text-slate-500">{t('No matching knowledge entries found.', 'រកមិនឃើញចំណេះដឹងត្រូវគ្នាទេ។')}</p>
              ) : (
                previewHits.map((h) => (
                  <div key={h.id} className="rounded-xl border border-indigo-100 bg-indigo-50/40 p-2.5">
                    <div className="flex items-center justify-between font-bold text-indigo-900">
                      <span>[{h.category}] {h.title}</span>
                      <span className="text-[10px] text-indigo-600">score {h.score}</span>
                    </div>
                    <p className="mt-1 line-clamp-3 text-slate-600">{h.content}</p>
                  </div>
                ))
              )}
            </div>
          )}
        </section>
      </aside>
    </div>
  );
}

// ───────────────────────── 3. Customer Intelligence Tab ─────────────────────────

interface CustomerIntelRow {
  customerKey: string;
  customerName: string;
  customerPhone: string | null;
  channel: string;
  status: string;
  conversationId: string | null;
  lastMessageAt: string | null;
  memories: { id: string; kind: string; fact: string; confirmed: boolean; createdAt: string }[];
}

export function CustomerIntelligenceTab() {
  const { t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [addingFor, setAddingFor] = useState<string | null>(null);
  const [newKind, setNewKind] = useState<'PREFERENCE' | 'BUDGET' | 'INTEREST' | 'NOTE'>('PREFERENCE');
  const [newFact, setNewFact] = useState('');

  const q = useQuery({
    queryKey: ['ai-studio', 'customers', company?.id],
    queryFn: () => api<{ items: CustomerIntelRow[] }>('/sales/ai/customers'),
  });

  const addMem = useMutation({
    mutationFn: (customerKey: string) =>
      api('/sales/ai/customers/memories', { method: 'POST', body: { customerKey, kind: newKind, fact: newFact.trim(), confirmed: true } }),
    onSuccess: () => {
      toast.success(t('Customer memory saved', 'បានរក្សាទុកព័ត៌មានអតិថិជន'));
      setAddingFor(null);
      setNewFact('');
      void qc.invalidateQueries({ queryKey: ['ai-studio', 'customers'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const confirmMem = useMutation({
    mutationFn: ({ id, confirmed }: { id: string; confirmed: boolean }) => api(`/sales/ai/customers/memories/${id}`, { method: 'PATCH', body: { confirmed } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['ai-studio', 'customers'] }),
  });

  const delMem = useMutation({
    mutationFn: (id: string) => api(`/sales/ai/customers/memories/${id}`, { method: 'DELETE' }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['ai-studio', 'customers'] }),
  });

  const items = (q.data?.items ?? []).filter((c) => {
    if (!search.trim()) return true;
    const s = search.toLowerCase();
    return c.customerName.toLowerCase().includes(s) || (c.customerPhone ?? '').includes(s) || c.memories.some((m) => m.fact.toLowerCase().includes(s));
  });

  return (
    <section className={cx(card, 'overflow-hidden')}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-4">
        <div>
          <h2 className="text-base font-bold text-slate-900">{t('Customer Intelligence & Long-Term Memory', 'ព័ត៌មាន និងការចងចាំអតិថិជន')}</h2>
          <p className="text-xs text-slate-500">
            {t('Review AI-inferred preferences vs confirmed customer facts. Staff can verify, add or remove memories anytime.', 'ពិនិត្យចំណង់ចំណូលចិត្តដែល AI ចងចាំ ធៀបនឹងការពិតដែលបានបញ្ជាក់។')}
          </p>
        </div>
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('Search customer or memory…', 'ស្វែងរកអតិថិជន ឬការចងចាំ…')} className={cx(field, 'h-9 w-64')} />
      </div>

      {q.isLoading ? (
        <Skeleton className="m-4 h-48 rounded-xl" />
      ) : !items.length ? (
        <div className="p-10">
          <EmptyState icon="psychology" title={t('No customer memories yet', 'មិនទាន់មានការចងចាំអតិថិជន')} description={t('As AutoBooks AI chats with customers, it remembers budgets, product interests and preferences here.', 'ពេល AutoBooks AI ជជែកជាមួយអតិថិជន វានឹងចងចាំថវិកា និងចំណាប់អារម្មណ៍នៅទីនេះ។')} />
        </div>
      ) : (
        <div className="grid gap-4 p-4 md:grid-cols-2">
          {items.map((c) => (
            <div key={c.customerKey} className="rounded-2xl border border-slate-200 bg-slate-50/40 p-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">{c.customerName}</h3>
                  <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                    {c.customerPhone && <span>{c.customerPhone}</span>}
                    <span className="rounded-full bg-white px-2 py-0.5 font-semibold ring-1 ring-slate-200">{c.channel.replace(/_/g, ' ')}</span>
                    {c.lastMessageAt && <span>{fmtDateTime(c.lastMessageAt)}</span>}
                  </div>
                </div>
                <Button size="sm" variant="secondary" icon="add" onClick={() => setAddingFor(addingFor === c.customerKey ? null : c.customerKey)}>
                  {t('Add fact', 'បន្ថែម')}
                </Button>
              </div>

              {addingFor === c.customerKey && (
                <div className="mt-3 flex flex-wrap gap-2 rounded-xl border border-indigo-200 bg-white p-2.5">
                  <select value={newKind} onChange={(e) => setNewKind(e.target.value as typeof newKind)} className="h-8 rounded-lg border border-slate-200 px-2 text-xs">
                    <option value="PREFERENCE">Preference</option>
                    <option value="BUDGET">Budget</option>
                    <option value="INTEREST">Interest</option>
                    <option value="NOTE">Note</option>
                  </select>
                  <input value={newFact} onChange={(e) => setNewFact(e.target.value)} placeholder={t('e.g. Prefers Khmer, budget $400-$500', 'ឧ. ចូលចិត្តភាសាខ្មែរ ថវិកា $400-$500')} className="h-8 flex-1 rounded-lg border border-slate-200 px-2.5 text-xs" />
                  <Button size="sm" loading={addMem.isPending} disabled={!newFact.trim()} onClick={() => addMem.mutate(c.customerKey)}>
                    {t('Save', 'រក្សាទុក')}
                  </Button>
                </div>
              )}

              <ul className="mt-3 space-y-1.5">
                {c.memories.length === 0 ? (
                  <li className="text-xs text-slate-400">{t('No saved memories yet.', 'មិនទាន់មានការចងចាំ។')}</li>
                ) : (
                  c.memories.map((m) => (
                    <li key={m.id} className="flex items-center justify-between gap-2 rounded-xl bg-white px-3 py-2 text-xs ring-1 ring-slate-200/70">
                      <div className="min-w-0">
                        <span className="mr-1.5 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-indigo-700">{m.kind}</span>
                        <span className="text-slate-800">{m.fact}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => confirmMem.mutate({ id: m.id, confirmed: !m.confirmed })}
                          className={cx('rounded-full px-2 py-0.5 text-[10px] font-bold', m.confirmed ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700')}
                          title={t('Toggle Confirmed vs AI-Inferred', 'ប្តូររវាង បានបញ្ជាក់ និង AI សន្និដ្ឋាន')}
                        >
                          {m.confirmed ? t('Confirmed', 'បានបញ្ជាក់') : t('AI-inferred', 'AI សន្និដ្ឋាន')}
                        </button>
                        <button type="button" onClick={() => delMem.mutate(m.id)} className="text-slate-300 hover:text-rose-600">
                          <Icon name="close" className="text-[15px]" />
                        </button>
                      </div>
                    </li>
                  ))
                )}
              </ul>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// ───────────────────────── 4. Sales Automation Tab ─────────────────────────

const PIPELINE_STAGES = [
  { key: 'NEW_LEAD', label: 'New Lead', km: 'អតិថិជនថ្មី', icon: 'person_add' },
  { key: 'QUALIFIED', label: 'Qualified Lead', km: 'បញ្ជាក់តម្រូវការ', icon: 'fact_check' },
  { key: 'RECOMMENDED', label: 'Product Recommendation', km: 'ណែនាំផលិតផល', icon: 'auto_awesome' },
  { key: 'SELECTED', label: 'Product Selected', km: 'ជ្រើសរើសផលិតផល', icon: 'shopping_cart' },
  { key: 'DRAFT_ORDER', label: 'Draft Order', km: 'ការបញ្ជាទិញព្រាង', icon: 'receipt_long' },
  { key: 'CONFIRMATION', label: 'Customer Confirmation', km: 'អតិថិជនបញ្ជាក់', icon: 'thumb_up' },
  { key: 'AWAITING_PAYMENT', label: 'Awaiting Payment (KHQR)', km: 'រង់ចាំបង់ប្រាក់', icon: 'qr_code_2' },
  { key: 'PAYMENT_VERIFIED', label: 'Payment Verified (Bank)', km: 'ធនាគារបញ្ជាក់បង់រួច', icon: 'verified' },
  { key: 'INVOICE', label: 'Invoice Generated', km: 'ចេញវិក្កយបត្រ', icon: 'description' },
  { key: 'DELIVERY', label: 'Delivery', km: 'ដឹកជញ្ជូន', icon: 'local_shipping' },
  { key: 'COMPLETED', label: 'Completed', km: 'បានបញ្ចប់', icon: 'task_alt' },
];

const WORKFLOW_ACTIONS = [
  { key: 'recommend_products', label: 'Recommend products from catalog', km: 'ណែនាំផលិតផលពីកាតាឡុក' },
  { key: 'apply_discount', label: 'Apply approved company discount', km: 'ផ្តល់ការបញ្ចុះតម្លៃតាមច្បាប់' },
  { key: 'create_draft_order', label: 'Create sales order after confirmation', km: 'បង្កើតការបញ្ជាទិញក្រោយអតិថិជនបញ្ជាក់' },
  { key: 'generate_payment_request', label: 'Generate dynamic Bakong KHQR link', km: 'បង្កើតតំណបង់ប្រាក់ Bakong KHQR' },
  { key: 'send_invoice', label: 'Send invoice PDF after bank verification', km: 'ផ្ញើវិក្កយបត្រ PDF ក្រោយធនាគារបញ្ជាក់' },
  { key: 'follow_up', label: 'Follow up with consenting customers', km: 'តាមដានអតិថិជនដែលបានយល់ព្រម' },
];

export function SalesAutomationTab({
  workflowRules,
  canManage,
  onSaveRules,
  saving,
}: {
  workflowRules: Record<string, 'AUTO' | 'APPROVAL' | 'MANUAL'>;
  canManage: boolean;
  onSaveRules: (rules: Record<string, 'AUTO' | 'APPROVAL' | 'MANUAL'>) => void;
  saving?: boolean;
}) {
  const { t } = useI18n();
  const [rules, setRules] = useState(workflowRules);

  return (
    <div className="flex flex-col gap-5">
      <section className={cx(card, 'p-5')}>
        <h2 className="text-base font-bold text-slate-900">{t('End-to-End AI Sales Pipeline', 'ដំណើរការលក់ស្វ័យប្រវត្តិរបស់ AI')}</h2>
        <p className="mt-0.5 text-xs text-slate-500">
          {t('Every transition is validated on the backend using your existing AutoBooks Inventory, Orders, Bakong KHQR, Invoices & Accounting services.', 'គ្រប់ជំហានត្រូវបានផ្ទៀងផ្ទាត់លើ Backend ដោយប្រើប្រព័ន្ធស្តុក ការបញ្ជាទិញ KHQR វិក្កយបត្រ និងគណនេយ្យដែលមានស្រាប់។')}
        </p>
        <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
          {PIPELINE_STAGES.map((st, idx) => (
            <div key={st.key} className="relative flex flex-col gap-1.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
              <div className="flex items-center justify-between">
                <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-indigo-100 text-[11px] font-extrabold text-indigo-700">{idx + 1}</span>
                <Icon name={st.icon} className="text-[18px] text-indigo-600" />
              </div>
              <div className="text-xs font-bold text-slate-900">{t(st.label, st.km)}</div>
            </div>
          ))}
        </div>
      </section>

      <section className={cx(card, 'p-5')}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900">{t('Automation Permissions Matrix', 'ការកំណត់សិទ្ធិស្វ័យប្រវត្តិកម្ម AI')}</h2>
            <p className="text-xs text-slate-500">{t('Choose which actions AutoBooks AI can run automatically vs requiring human approval.', 'ជ្រើសរើសសកម្មភាពណាដែល AI អាចធ្វើស្វ័យប្រវត្តិ ឬត្រូវការការអនុម័តពីបុគ្គលិក។')}</p>
          </div>
          {canManage && (
            <Button size="sm" icon="save" loading={saving} onClick={() => onSaveRules(rules)}>
              {t('Save Workflow Rules', 'រក្សាទុកច្បាប់ដំណើរការ')}
            </Button>
          )}
        </div>
        <div className="divide-y divide-slate-100">
          {WORKFLOW_ACTIONS.map((a) => {
            const val = rules[a.key] ?? 'APPROVAL';
            return (
              <div key={a.key} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <span className="text-sm font-semibold text-slate-800">{t(a.label, a.km)}</span>
                <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1">
                  {(['AUTO', 'APPROVAL', 'MANUAL'] as const).map((opt) => (
                    <button
                      key={opt}
                      type="button"
                      disabled={!canManage}
                      onClick={() => setRules((r) => ({ ...r, [a.key]: opt }))}
                      className={cx(
                        'rounded-lg px-3 py-1 text-xs font-bold transition disabled:cursor-not-allowed',
                        val === opt
                          ? opt === 'AUTO'
                            ? 'bg-emerald-600 text-white shadow-sm'
                            : opt === 'APPROVAL'
                              ? 'bg-indigo-600 text-white shadow-sm'
                              : 'bg-slate-700 text-white shadow-sm'
                          : 'text-slate-600 hover:bg-white',
                      )}
                    >
                      {opt === 'AUTO' ? t('Auto', 'ស្វ័យប្រវត្តិ') : opt === 'APPROVAL' ? t('Human Approval', 'បុគ្គលិកអនុម័ត') : t('Manual Only', 'ដោយដៃ')}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}

// ───────────────────────── 5. AI Training & JSONL Dataset Tab ─────────────────────────

interface TrainingItem {
  id: string;
  turnId: string;
  rating: 'UP' | 'DOWN';
  reason: string | null;
  customerPrompt: string;
  originalReply: string;
  correctedReply: string | null;
  approvedForTraining: boolean;
  datasetName: string;
  reviewedByName: string | null;
  updatedAt: string;
}

export function AiTrainingTab({ canManage }: { canManage: boolean }) {
  const { t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftReply, setDraftReply] = useState('');

  const q = useQuery({
    queryKey: ['ai-studio', 'training', company?.id],
    queryFn: () => api<{ items: TrainingItem[]; summary: { total: number; up: number; down: number; approved: number } }>('/sales/ai/training'),
  });

  const patch = useMutation({
    mutationFn: ({ id, body }: { id: string; body: { correctedReply?: string; approvedForTraining?: boolean } }) =>
      api(`/sales/ai/training/${id}`, { method: 'PATCH', body }),
    onSuccess: () => {
      toast.success(t('Training example updated', 'បានធ្វើបច្ចុប្បន្នភាពទិន្នន័យបណ្តុះបណ្តាល'));
      setEditingId(null);
      void qc.invalidateQueries({ queryKey: ['ai-studio', 'training'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const summary = q.data?.summary ?? { total: 0, up: 0, down: 0, approved: 0 };
  const items = q.data?.items ?? [];

  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          ['reviews', t('Reviewed Examples', 'ឧទាហរណ៍បានពិនិត្យ'), summary.total, 'text-indigo-600'],
          ['thumb_up', t('Positive Feedback', 'ចម្លើយល្អ'), summary.up, 'text-emerald-600'],
          ['thumb_down', t('Needs Correction', 'ត្រូវការកែលម្អ'), summary.down, 'text-rose-600'],
          ['dataset', t('Approved for JSONL', 'អនុម័តសម្រាប់ JSONL'), summary.approved, 'text-purple-600'],
        ].map(([icon, label, val, color]) => (
          <div key={String(label)} className={cx(card, 'p-4')}>
            <Icon name={String(icon)} className={cx('text-[20px]', String(color))} />
            <div className="mt-1 text-2xl font-extrabold text-slate-900">{val}</div>
            <div className="text-xs font-medium text-slate-500">{label}</div>
          </div>
        ))}
      </div>

      <section className={cx(card, 'overflow-hidden')}>
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-4">
          <div>
            <h2 className="text-base font-bold text-slate-900">{t('Reviewed Training Dataset (LoRA / QLoRA Ready)', 'ទិន្នន័យបណ្តុះបណ្តាលដែលបានត្រួតពិនិត្យ (LoRA / QLoRA)')}</h2>
            <p className="text-xs text-slate-500">
              {t('Raw conversations are never auto-trained. Only staff-reviewed and approved examples are exported to JSONL.', 'ការសន្ទនាឆៅមិនត្រូវបានបណ្តុះបណ្តាលដោយស្វ័យប្រវត្តិទេ។ មានតែឧទាហរណ៍ដែលបានអនុម័តប៉ុណ្ណោះដែលនាំចេញជា JSONL។')}
            </p>
          </div>
          {canManage && (
            <button
              type="button"
              disabled={summary.approved === 0}
              onClick={() => void downloadUrl('/sales/ai/training/export.jsonl')}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-gradient-to-r from-indigo-600 to-purple-600 px-4 text-xs font-bold text-white shadow-sm hover:from-indigo-700 hover:to-purple-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Icon name="download" className="text-[16px]" />
              {t(`Export Approved JSONL (${summary.approved})`, `នាំចេញ JSONL (${summary.approved})`)}
            </button>
          )}
        </div>

        {q.isLoading ? (
          <Skeleton className="m-4 h-48 rounded-xl" />
        ) : !items.length ? (
          <div className="p-10">
            <EmptyState icon="model_training" title={t('No feedback recorded yet', 'មិនទាន់មានមតិកែលម្អ')} description={t('Use Thumbs Up or Thumbs Down on any AI reply in Try Agent to build your company Khmer & sales training dataset.', 'ចុច Thumbs Up ឬ Thumbs Down លើចម្លើយ AI ក្នុងផ្ទាំង Try Agent ដើម្បីបង្កើតទិន្នន័យបណ្តុះបណ្តាល។')} />
          </div>
        ) : (
          <ul className="divide-y divide-slate-100">
            {items.map((item) => (
              <li key={item.id} className="p-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className={cx('rounded-full px-2 py-0.5 text-[10px] font-bold', item.rating === 'UP' ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700')}>
                      {item.rating === 'UP' ? '👍 Good' : '👎 Needs Fix'}
                    </span>
                    {item.reason && <span className="font-semibold text-amber-700">{item.reason}</span>}
                    <span className="text-slate-400">{item.reviewedByName} · {fmtDateTime(item.updatedAt)}</span>
                  </div>
                  {canManage && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(editingId === item.id ? null : item.id);
                          setDraftReply(item.correctedReply || item.originalReply);
                        }}
                        className="rounded-lg border border-slate-200 px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        {t('Edit Ideal Reply', 'កែចម្លើយគំរូ')}
                      </button>
                      <button
                        type="button"
                        onClick={() => patch.mutate({ id: item.id, body: { approvedForTraining: !item.approvedForTraining } })}
                        className={cx('rounded-lg px-2.5 py-1 font-bold', item.approvedForTraining ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200')}
                      >
                        {item.approvedForTraining ? t('Approved ✓', 'បានអនុម័ត ✓') : t('Approve for Training', 'អនុម័ត')}
                      </button>
                    </div>
                  )}
                </div>
                <div className="mt-2 grid gap-2 md:grid-cols-2">
                  <div className="rounded-xl bg-slate-50 p-2.5">
                    <div className="mb-1 text-[10px] font-bold uppercase text-slate-400">{t('Customer Prompt', 'សំណួរអតិថិជន')}</div>
                    <p className="whitespace-pre-wrap text-slate-800">{item.customerPrompt}</p>
                  </div>
                  <div className="rounded-xl bg-indigo-50/40 p-2.5">
                    <div className="mb-1 text-[10px] font-bold uppercase text-indigo-600">
                      {item.correctedReply ? t('Corrected Ideal Reply', 'ចម្លើយកែលម្អគំរូ') : t('AI Original Reply', 'ចម្លើយដើមរបស់ AI')}
                    </div>
                    <p className="whitespace-pre-wrap text-slate-800">{item.correctedReply || item.originalReply}</p>
                  </div>
                </div>
                {editingId === item.id && (
                  <div className="mt-2 flex flex-col gap-2 rounded-xl border border-indigo-200 bg-white p-3">
                    <textarea rows={3} value={draftReply} onChange={(e) => setDraftReply(e.target.value)} className={cx(field, 'h-24 py-2')} />
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="secondary" onClick={() => setEditingId(null)}>
                        {t('Cancel', 'បោះបង់')}
                      </Button>
                      <Button size="sm" loading={patch.isPending} onClick={() => patch.mutate({ id: item.id, body: { correctedReply: draftReply.trim(), approvedForTraining: true } })}>
                        {t('Save & Approve', 'រក្សាទុក និងអនុម័ត')}
                      </Button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

// ───────────────────────── 6. AI Playground (Model Comparison) Tab ─────────────────────────

interface CompareResult {
  model: string;
  reply: string | null;
  actions: AgentAction[];
  toolLog: ToolLogEntry[];
  latencyMs: number;
  tokensPerSec: number | null;
  handoffReason: string | null;
  error: string | null;
}

const PLAYGROUND_PROMPTS = [
  'បងមាន Laptop ក្រោម $500 អត់?',
  'សួស្តីបង មានផលិតផលអ្វីខ្លះលក់? ហើយដឹកជញ្ជូនប៉ុន្មាន?',
  'Do you have any discount if I order 2 items today?',
  '你好，请问有哪些产品有现货？',
];

export function AiPlaygroundTab({ installedModels, defaultModel }: { installedModels: string[]; defaultModel: string }) {
  const { t } = useI18n();
  const [prompt, setPrompt] = useState(PLAYGROUND_PROMPTS[0]);
  const [selected, setSelected] = useState<string[]>(() => {
    const base = installedModels.length ? installedModels.slice(0, 2) : [defaultModel];
    return [...new Set(base)];
  });
  const [customModel, setCustomModel] = useState('');
  const [temperature, setTemperature] = useState(0.3);
  const [results, setResults] = useState<CompareResult[] | null>(null);

  const compare = useMutation({
    mutationFn: () =>
      api<{ results: CompareResult[] }>('/sales/ai/playground/compare', {
        method: 'POST',
        body: { prompt: prompt.trim(), models: selected, temperature },
      }),
    onSuccess: (r) => setResults(r.results),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const toggleModel = (m: string) => {
    setSelected((prev) => (prev.includes(m) ? prev.filter((x) => x !== m) : prev.length < 3 ? [...prev, m] : prev));
  };

  const allChoices = [...new Set([...installedModels, defaultModel, 'qwen2.5:7b', 'qwen3:8b'])];

  return (
    <div className="flex flex-col gap-5">
      <section className={cx(card, 'flex flex-col gap-4 p-5')}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900">{t('AI Model Comparison Playground', 'កន្លែងប្រៀបធៀបម៉ូដែល AI')}</h2>
            <p className="text-xs text-slate-500">
              {t('Compare up to 3 models side-by-side on the exact same customer question using your real company catalog and knowledge base.', 'ប្រៀបធៀបម៉ូដែល AI រហូតដល់ ៣ ទន្ទឹមគ្នា លើសំណួរអតិថិជនដូចគ្នា ដោយប្រើកាតាឡុក និងចំណេះដឹងពិតរបស់ក្រុមហ៊ុន។')}
            </p>
          </div>
          <label className="flex items-center gap-2 text-xs font-semibold text-slate-600">
            Temperature:
            <input type="number" min={0} max={1.5} step={0.1} value={temperature} onChange={(e) => setTemperature(Number(e.target.value))} className="h-8 w-16 rounded-lg border border-slate-200 px-2 text-xs" />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold text-slate-600">{t('Models (select 1–3):', 'ម៉ូដែល (ជ្រើស ១–៣)៖')}</span>
          {allChoices.map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => toggleModel(m)}
              className={cx(
                'rounded-full px-3 py-1 text-xs font-bold ring-1 transition',
                selected.includes(m) ? 'bg-indigo-600 text-white ring-indigo-600' : 'bg-white text-slate-700 ring-slate-200 hover:ring-indigo-300',
              )}
            >
              {m} {installedModels.includes(m) ? '●' : ''}
            </button>
          ))}
          <div className="flex items-center gap-1">
            <input
              value={customModel}
              onChange={(e) => setCustomModel(e.target.value)}
              placeholder="e.g. qwen3:14b"
              className="h-7 w-32 rounded-full border border-slate-200 px-2.5 text-xs"
            />
            <button
              type="button"
              onClick={() => {
                if (customModel.trim() && !selected.includes(customModel.trim()) && selected.length < 3) {
                  setSelected((p) => [...p, customModel.trim()]);
                  setCustomModel('');
                }
              }}
              className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700 hover:bg-slate-200"
            >
              +
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {PLAYGROUND_PROMPTS.map((p) => (
            <button key={p} type="button" onClick={() => setPrompt(p)} className="rounded-full bg-slate-50 px-3 py-1 text-xs text-slate-600 ring-1 ring-slate-200 hover:ring-indigo-300">
              {p}
            </button>
          ))}
        </div>

        <div className="flex gap-2">
          <textarea
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={t('Enter a real customer question in Khmer, English or Chinese…', 'បញ្ចូលសំណួរអតិថិជនជាភាសាខ្មែរ អង់គ្លេស ឬចិន…')}
            className="flex-1 rounded-xl border border-slate-200 p-3 text-sm focus:border-indigo-400 focus:outline-none focus:ring-2 focus:ring-indigo-100"
          />
          <Button icon="compare" loading={compare.isPending} disabled={!prompt.trim() || selected.length === 0} onClick={() => compare.mutate()}>
            {t('Run Comparison', 'ប្រៀបធៀប')}
          </Button>
        </div>
      </section>

      {results && (
        <div className={cx('grid gap-4', results.length === 1 ? 'grid-cols-1' : results.length === 2 ? 'lg:grid-cols-2' : 'lg:grid-cols-3')}>
          {results.map((r) => {
            const productItems = r.actions.flatMap((a) => (a.type === 'PRODUCTS' ? a.items : []));
            return (
              <div key={r.model} className={cx(card, 'flex flex-col gap-3 p-4')}>
                <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                  <span className="inline-flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
                    <Icon name="memory" className="text-[18px] text-indigo-600" /> {r.model}
                  </span>
                  <div className="flex items-center gap-2 text-[11px] font-bold">
                    <span className="rounded-full bg-sky-50 px-2 py-0.5 text-sky-700">{(r.latencyMs / 1000).toFixed(2)}s</span>
                    {r.tokensPerSec !== null && <span className="rounded-full bg-purple-50 px-2 py-0.5 text-purple-700">{r.tokensPerSec} tok/s</span>}
                  </div>
                </div>
                {r.error ? (
                  <div className="rounded-xl bg-rose-50 p-3 text-xs font-semibold text-rose-700">{r.error}</div>
                ) : (
                  <>
                    <div className="whitespace-pre-wrap rounded-xl bg-slate-50 p-3 text-sm leading-relaxed text-slate-800">{r.reply || '(empty)'}</div>
                    {productItems.length > 0 && <ProductCardGrid items={productItems} />}
                    {r.handoffReason && <div className="text-xs font-semibold text-amber-700">Handoff: {r.handoffReason}</div>}
                    {r.toolLog.length > 0 && (
                      <div className="rounded-xl border border-slate-100 bg-white p-2.5">
                        <div className="mb-1 text-[10px] font-bold uppercase text-slate-400">{t('Executed Tools & RAG', 'ឧបករណ៍ និង RAG')}</div>
                        <ToolTrail log={r.toolLog} />
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
