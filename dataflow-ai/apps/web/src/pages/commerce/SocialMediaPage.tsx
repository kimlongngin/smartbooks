import { useEffect, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { EmptyState, Icon, Modal, StatusPill } from '@/components/ui';
import { FacebookImageUploader } from '@/components/FacebookImageUploader';
import { api, downloadUrl, errorMessage } from '@/lib/api';
import { cx, fmtDateTime, fmtInt } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';
import { SocialSellPanel } from './SocialSellPanel';

type SocialTab = 'sell' | 'buyers' | 'posts' | 'comments' | 'messages' | 'accounts';

interface CapturedBuyerDTO {
  id: string;
  sourceType: 'COMMENT' | 'MESSAGE';
  sourceId: string;
  threadKey?: string;
  platform: string;
  customerName: string;
  customerPhone: string | null;
  message: string;
  status: string;
  createdAt: string;
  linkedOrderId: string | null;
  orderNumber: string | null;
  invoiceDocumentId: string | null;
  payUrl: string | null;
  parsed: {
    hasBuyIntent: boolean;
    productId: string | null;
    productName: string | null;
    productSku: string | null;
    unitPrice: number | null;
    currency: string;
    quantity: number;
    estimatedTotal: number | null;
    phone: string | null;
    address: string | null;
    readiness: 'READY' | 'NEEDS_PRODUCT' | 'CONVERTED';
  };
}

interface CatalogProduct {
  id: string;
  sku: string;
  name: string;
  nameKm: string | null;
  description: string | null;
  imageUrl: string | null;
  sellingPrice: number;
  stockQty: number;
}

interface SocialCommentDTO {
  id: string;
  platform: string;
  authorName: string;
  authorHandle: string | null;
  authorPhone: string | null;
  message: string;
  replyText: string | null;
  repliedAt: string | null;
  repliedByName: string | null;
  status: string;
  orderIntent: boolean;
  linkedOrderId: string | null;
  productId: string | null;
  createdAt: string;
  socialPost: { id: string; caption: string; socialAccount: { pageName: string } } | null;
}

interface MessageThreadDTO {
  threadKey: string;
  channel: string;
  customerName: string;
  customerPhone: string | null;
  productId: string | null;
  status: string;
  linkedOrderId: string | null;
  lastMessageAt: string;
  lastBody: string;
  messages: {
    id: string;
    direction: string;
    body: string;
    sentByName: string | null;
    createdAt: string;
  }[];
}

export default function SocialMediaPage() {
  const qc = useQueryClient();
  const activeCompany = useActiveCompany();
  const { lang, setLang } = useI18n();
  const km = lang === 'km';
  const [tab, setTab] = useState<SocialTab>('sell');
  // Back from TikTok's sign-in page (?tiktok=connected|error).
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('tiktok');
    if (!q) return;
    if (q === 'connected') toast.success(km ? 'បានភ្ជាប់ TikTok' : 'TikTok connected');
    else toast.error(km ? 'ភ្ជាប់ TikTok មិនបាន' : 'TikTok connection failed — try again');
    window.history.replaceState(null, '', window.location.pathname);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Post Composer state
  const [postAccountId, setPostAccountId] = useState('');
  const [selectedProdId, setSelectedProdId] = useState('');
  const [postCaption, setPostCaption] = useState('');
  const [postImage, setPostImage] = useState('');
  const [postLink, setPostLink] = useState('');
  const [scheduledAt, setScheduledAt] = useState('');

  // Comments state
  const [commentModal, setCommentModal] = useState(false);
  const [cPlatform, setCPlatform] = useState<'FACEBOOK' | 'TIKTOK'>('FACEBOOK');
  const [cAuthor, setCAuthor] = useState('');
  const [cPhone, setCPhone] = useState('');
  const [cPostId, setCPostId] = useState('');
  const [cProdId, setCProdId] = useState('');
  const [cMsg, setCMsg] = useState('');
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [convertComment, setConvertComment] = useState<SocialCommentDTO | null>(null);
  const [convProdId, setConvProdId] = useState('');
  const [convQty, setConvQty] = useState('1');
  const [convPhone, setConvPhone] = useState('');

  // Client Inbox / Messages state
  const [activeThreadKey, setActiveThreadKey] = useState<string>('');
  const [replyBody, setReplyBody] = useState('');
  const [newMsgModal, setNewMsgModal] = useState(false);
  const [mChannel, setMChannel] = useState<'FACEBOOK_MESSENGER' | 'TELEGRAM'>('FACEBOOK_MESSENGER');
  const [mCustName, setMCustName] = useState('');
  const [mCustPhone, setMCustPhone] = useState('');
  const [mProdId, setMProdId] = useState('');
  const [mBody, setMBody] = useState('');
  const [convertThread, setConvertThread] = useState<MessageThreadDTO | null>(null);

  // Connected Pages state
  const [fbPageName, setFbPageName] = useState('');
  const [fbPageId, setFbPageId] = useState('');
  const [fbToken, setFbToken] = useState('');

  // Captured Buyers List & Comment Control state
  const [buyerFilter, setBuyerFilter] = useState<'ALL' | 'READY' | 'NEEDS_PRODUCT' | 'CONVERTED'>('ALL');
  const [buyerSearch, setBuyerSearch] = useState('');
  const [selectedBuyers, setSelectedBuyers] = useState<Record<string, boolean>>({});
  const [buyerOverrides, setBuyerOverrides] = useState<Record<string, { productId?: string; quantity?: number }>>({});
  const [commentFilter, setCommentFilter] = useState<'ALL' | 'INTENT' | 'NEW' | 'CONVERTED' | 'HIDDEN'>('ALL');

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['commerce'] });
    void qc.invalidateQueries({ queryKey: ['ai-agent'] });
  };

  const aiStatusQ = useQuery({
    queryKey: ['ai-agent', 'status', activeCompany?.id],
    queryFn: () =>
      api<{
        settings: { enabled: boolean; mode: 'SUGGEST' | 'AUTO'; allowOrders: boolean; allowPayLinks: boolean };
        canManage: boolean;
      }>('/sales/ai/status'),
  });

  const buyersQ = useQuery({
    queryKey: ['commerce', 'buying-list', activeCompany?.id],
    queryFn: () =>
      api<{ items: CapturedBuyerDTO[]; counts: { total: number; ready: number; needsProduct: number; converted: number } }>('/commerce/social/buying-list'),
  });

  const productsQ = useQuery({
    queryKey: ['commerce', 'products', activeCompany?.id, 'social-hub'],
    queryFn: () => api<{ items: CatalogProduct[] }>('/commerce/products'),
  });

  const accountsQ = useQuery({
    queryKey: ['commerce', 'social', activeCompany?.id],
    queryFn: () => api<{ metaConfigured: boolean; oauthUrl: string | null; items: { id: string; platform: string; pageId: string; pageName: string; status: string }[] }>('/commerce/social/accounts'),
  });

  const postsQ = useQuery({
    queryKey: ['commerce', 'posts', activeCompany?.id],
    queryFn: () => api<{ items: { id: string; caption: string; imageUrls: string[]; productIds: string[]; productLink: string | null; status: string; scheduledAt: string | null; externalPostUrl: string | null; errorLog: string | null; createdAt: string; socialAccount: { pageName: string; platform: string } }[] }>('/commerce/social/posts'),
  });

  const commentsQ = useQuery({
    queryKey: ['commerce', 'social-comments', activeCompany?.id],
    queryFn: () => api<{ items: SocialCommentDTO[]; counts: { total: number; newCount: number; intentCount: number; convertedCount: number } }>('/commerce/social/comments'),
  });

  const messagesQ = useQuery({
    queryKey: ['commerce', 'social-messages', activeCompany?.id],
    queryFn: () => api<{ threads: MessageThreadDTO[]; counts: { totalThreads: number; openCount: number } }>('/commerce/social/messages'),
  });

  const products = productsQ.data?.items ?? [];
  const accounts = accountsQ.data?.items ?? [];
  const posts = postsQ.data?.items ?? [];
  const comments = commentsQ.data?.items ?? [];
  const threads = messagesQ.data?.threads ?? [];
  const activeThread = threads.find((t) => t.threadKey === activeThreadKey) ?? threads[0] ?? null;

  const pickProductForPost = (prodId: string) => {
    setSelectedProdId(prodId);
    const prod = products.find((p) => p.id === prodId);
    if (!prod) return;
    const url = `${window.location.origin}/p/${prod.id}`;
    setPostLink(url);
    if (prod.imageUrl) setPostImage(prod.imageUrl);
    setPostCaption(
      `🔥 ${prod.name}${prod.nameKm ? ` (${prod.nameKm})` : ''}\n💵 Price / តម្លៃ: $${prod.sellingPrice.toFixed(2)}\n${prod.description ? `\n${prod.description}\n` : ''}\n🛒 Order now / កម្ម៉ង់ឥឡូវនេះ: ${url}`,
    );
  };

  const createPostMut = useMutation({
    mutationFn: (publishNow: boolean) =>
      api('/commerce/social/posts', {
        method: 'POST',
        body: {
          socialAccountId: postAccountId,
          caption: postCaption.trim(),
          imageUrls: postImage.trim() ? [postImage.trim()] : [],
          productIds: selectedProdId ? [selectedProdId] : [],
          productLink: postLink.trim() || null,
          scheduledAt: scheduledAt ? new Date(scheduledAt).toISOString() : null,
          publishNow,
        },
      }),
    onSuccess: (_res, publishNow) => {
      toast.success(publishNow ? 'Post published via Meta Graph API!' : 'Post saved / scheduled!');
      setPostCaption('');
      setScheduledAt('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const addCommentMut = useMutation({
    mutationFn: () =>
      api('/commerce/social/comments', {
        method: 'POST',
        body: {
          platform: cPlatform,
          authorName: cAuthor.trim(),
          authorPhone: cPhone.trim() || null,
          socialPostId: cPostId || null,
          productId: cProdId || null,
          message: cMsg.trim(),
        },
      }),
    onSuccess: () => {
      toast.success('Customer comment logged');
      setCommentModal(false);
      setCAuthor('');
      setCPhone('');
      setCMsg('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const replyCommentMut = useMutation({
    mutationFn: ({ id, replyText }: { id: string; replyText: string }) =>
      api(`/commerce/social/comments/${id}/reply`, { method: 'POST', body: { replyText } }),
    onSuccess: (_r, vars) => {
      toast.success('Reply saved');
      setReplyDrafts((p) => ({ ...p, [vars.id]: '' }));
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const convertCommentMut = useMutation({
    mutationFn: () =>
      api<{ orderNumber: string; invoiceDocumentId: string | null }>(`/commerce/social/comments/${convertComment!.id}/convert-order`, {
        method: 'POST',
        body: { productId: convProdId, quantity: Number(convQty) || 1, customerPhone: convPhone.trim() || null },
      }),
    onSuccess: (res) => {
      toast.success(`Order ${res.orderNumber} created & A4 Invoice issued!`);
      setConvertComment(null);
      if (res.invoiceDocumentId) downloadUrl(`/documents/documents/${res.invoiceDocumentId}/pdf`);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const sendMsgMut = useMutation({
    mutationFn: (payload: { channel: typeof mChannel; threadKey?: string; customerName: string; customerPhone?: string | null; productId?: string | null; direction: 'INBOUND' | 'OUTBOUND'; body: string }) =>
      api('/commerce/social/messages', { method: 'POST', body: payload }),
    onSuccess: () => {
      toast.success('Message saved');
      setReplyBody('');
      setNewMsgModal(false);
      setMCustName('');
      setMCustPhone('');
      setMBody('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const convertThreadMut = useMutation({
    mutationFn: () =>
      api<{ orderNumber: string; invoiceDocumentId: string | null }>('/commerce/social/messages/convert-order', {
        method: 'POST',
        body: {
          threadKey: convertThread!.threadKey,
          productId: convProdId,
          quantity: Number(convQty) || 1,
          customerName: convertThread!.customerName,
          customerPhone: convPhone.trim() || convertThread!.customerPhone || null,
          channel: convertThread!.channel,
        },
      }),
    onSuccess: (res) => {
      toast.success(`Order ${res.orderNumber} created from Inbox & A4 Invoice issued!`);
      setConvertThread(null);
      if (res.invoiceDocumentId) downloadUrl(`/documents/documents/${res.invoiceDocumentId}/pdf`);
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const connectSocialMut = useMutation({
    mutationFn: () =>
      api('/commerce/social/accounts/connect-oauth', {
        method: 'POST',
        body: { platform: 'FACEBOOK_PAGE', pageId: fbPageId.trim(), pageName: fbPageName.trim(), pageAccessToken: fbToken.trim() },
      }),
    onSuccess: () => {
      toast.success('Facebook Page connected (token encrypted)');
      setFbPageId('');
      setFbPageName('');
      setFbToken('');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const disconnectAccMut = useMutation({
    mutationFn: (id: string) => api(`/commerce/social/accounts/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.info('Page disconnected');
      invalidate();
    },
  });

  const verifyTokenMut = useMutation({
    mutationFn: () => api<{ pageId: string; pageName: string; fanCount: number | null }>('/commerce/social/accounts/verify-token', { method: 'POST', body: { pageAccessToken: fbToken.trim() } }),
    onSuccess: (r) => {
      setFbPageId(r.pageId);
      setFbPageName(r.pageName);
      toast.success(`Verified Facebook Page: ${r.pageName} (${r.pageId})`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const testAccMut = useMutation({
    mutationFn: (id: string) => api<{ ok: boolean; pageName: string; pageId: string }>(`/commerce/social/accounts/${id}/test`, { method: 'POST' }),
    onSuccess: (r) => toast.success(`Connection OK · ${r.pageName}`),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const updateAiModeMut = useMutation({
    mutationFn: (body: { enabled?: boolean; mode?: 'AUTO' | 'SUGGEST'; allowOrders?: boolean; allowPayLinks?: boolean }) =>
      api('/sales/ai/settings', { method: 'PUT', body }),
    onSuccess: () => {
      toast.success(km ? 'បានធ្វើបច្ចុប្បន្នភាព AI Auto-Sale' : 'AI Auto-Sale settings updated');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const commentStatusMut = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'NEW' | 'REPLIED' | 'HIDDEN' | 'SPAM' }) =>
      api(`/commerce/social/comments/${id}`, { method: 'PATCH', body: { status } }),
    onSuccess: () => {
      toast.success(km ? 'បានធ្វើបច្ចុប្បន្នភាពមតិយោបល់' : 'Comment updated');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const aiReplyCommentMut = useMutation({
    mutationFn: (id: string) => api<{ replyText: string }>(`/commerce/social/comments/${id}/ai-reply`, { method: 'POST' }),
    onSuccess: () => {
      toast.success(km ? 'AI បានឆ្លើយតបមតិយោបល់រួចរាល់' : 'AI replied to comment');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const aiReplyMsgMut = useMutation({
    mutationFn: (threadKey: string) => api<{ replyText: string }>('/commerce/social/messages/ai-reply', { method: 'POST', body: { threadKey } }),
    onSuccess: () => {
      toast.success(km ? 'AI បានឆ្លើយតបសារអតិថិជនរួចរាល់' : 'AI replied to customer message');
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const autoSellMut = useMutation({
    mutationFn: (items: { sourceType: 'COMMENT' | 'MESSAGE'; sourceId: string; threadKey?: string; productId?: string; quantity?: number; customerPhone?: string | null }[]) =>
      api<{ succeeded: number; failed: number; results: { ok: boolean; orderNumber?: string; error?: string }[] }>('/commerce/social/buying-list/auto-sell', {
        method: 'POST',
        body: { items },
      }),
    onSuccess: (r) => {
      if (r.succeeded > 0) {
        const ordNums = r.results.filter((x) => x.ok && x.orderNumber).map((x) => x.orderNumber).join(', ');
        toast.success(km ? `បង្កើតការបញ្ជាទិញ & វិក្កយបត្រជោគជ័យ (${ordNums})` : `AI Auto-Sale created ${r.succeeded} order(s) & invoice(s): ${ordNums}`);
      }
      if (r.failed > 0) {
        const firstErr = r.results.find((x) => !x.ok)?.error;
        toast.error(firstErr || `${r.failed} item(s) need a product selected`);
      }
      setSelectedBuyers({});
      invalidate();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const buyers = buyersQ.data?.items ?? [];
  const filteredBuyers = buyers.filter((b) => {
    if (buyerFilter !== 'ALL' && b.parsed.readiness !== buyerFilter) return false;
    if (!buyerSearch.trim()) return true;
    const q = buyerSearch.toLowerCase();
    return b.customerName.toLowerCase().includes(q) || (b.customerPhone ?? '').includes(q) || b.message.toLowerCase().includes(q) || (b.parsed.productName ?? '').toLowerCase().includes(q);
  });
  const filteredComments = comments.filter((c) => {
    if (commentFilter === 'INTENT') return c.orderIntent && c.status !== 'CONVERTED' && c.status !== 'HIDDEN' && c.status !== 'SPAM';
    if (commentFilter === 'NEW') return c.status === 'NEW';
    if (commentFilter === 'CONVERTED') return c.status === 'CONVERTED';
    if (commentFilter === 'HIDDEN') return c.status === 'HIDDEN' || c.status === 'SPAM';
    return c.status !== 'HIDDEN' && c.status !== 'SPAM';
  });

  return (
    <UserShell breadcrumb={km ? 'គ្រប់គ្រងការបង្ហោះបណ្តាញសង្គម' : 'Social Media Post Management'}>
      <div className={cx('mx-auto flex w-full max-w-[1440px] flex-col gap-5 px-space-lg py-space-lg', km && 'font-khmer')}>
        <AdminHero
          icon="campaign"
          title={km ? 'គ្រប់គ្រងការបង្ហោះបណ្តាញសង្គម និងសារអតិថិជន' : 'Social Media Post Management'}
          badge={<span className="rounded-full bg-blue-400/25 px-3 py-0.5 font-code-mono text-xs font-bold text-blue-100">Posts · Products · Comments · Client Inbox</span>}
          actions={
            <>
              <button type="button" onClick={() => setNewMsgModal(true)} className="inline-flex h-10 items-center gap-2 rounded-xl bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700">
                <Icon name="chat" className="text-[18px]" /> {km ? '+ សារអតិថិជន' : '+ Log Message'}
              </button>
              <button type="button" onClick={() => setCommentModal(true)} className="inline-flex h-10 items-center gap-2 rounded-xl bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700">
                <Icon name="add_comment" className="text-[18px]" /> {km ? '+ មតិយោបល់អតិថិជន' : '+ Log Comment'}
              </button>
            </>
          }
          stats={[
            { icon: 'campaign', label: km ? 'ការបង្ហោះ' : 'Posts', value: fmtInt(posts.length), color: 'bg-sky-500/20 text-sky-300' },
            { icon: 'forum', label: km ? 'មតិថ្មី' : 'New Comments', value: fmtInt(commentsQ.data?.counts.newCount ?? 0), color: 'bg-amber-500/20 text-amber-300' },
            { icon: 'mark_chat_unread', label: km ? 'សាររង់ចាំ' : 'Open Inbox', value: fmtInt(messagesQ.data?.counts.openCount ?? 0), color: 'bg-rose-500/20 text-rose-300' },
            { icon: 'shopping_bag', label: km ? 'បម្លែងជាការទិញ' : 'Converted Orders', value: fmtInt(commentsQ.data?.counts.convertedCount ?? 0), color: 'bg-emerald-500/20 text-emerald-300' },
          ]}
        />

        {/* AI Auto-Sale & Facebook Automation Control Bar */}
        {aiStatusQ.data && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-200/80 bg-gradient-to-r from-indigo-50/90 via-white to-emerald-50/70 px-4 py-3 text-xs shadow-sm">
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
                <Icon name="smart_toy" className="text-[20px]" />
              </span>
              <div>
                <div className="font-bold text-slate-900">
                  {km ? 'AI លក់ស្វ័យប្រវត្តិ និងចេញវិក្កយបត្រលើ Facebook' : 'Facebook AI Auto-Sale & Invoice Automation'}
                </div>
                <div className="text-[11px] text-slate-600">
                  {km
                    ? 'ចាប់យកអតិថិជនចង់ទិញពី Comment & Messenger ដោយស្វ័យប្រវត្តិ · ឆ្លើយតប AI · បង្កើតការបញ្ជាទិញ & វិក្កយបត្រ KHQR'
                    : 'Automatically captures buyers from Comments & Messenger, drafts/sends AI replies, and issues Invoices + KHQR links.'}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-full bg-white px-3 py-1.5 font-bold text-slate-800 ring-1 ring-slate-200">
                <input
                  type="checkbox"
                  className="h-4 w-4 accent-indigo-600"
                  disabled={!aiStatusQ.data.canManage || updateAiModeMut.isPending}
                  checked={aiStatusQ.data.settings.enabled}
                  onChange={(e) => updateAiModeMut.mutate({ enabled: e.target.checked })}
                />
                {aiStatusQ.data.settings.enabled ? (km ? 'AI បើក' : 'AI Auto-Reply ON') : km ? 'AI បិទ' : 'AI Auto-Reply OFF'}
              </label>
              <button
                type="button"
                disabled={!aiStatusQ.data.canManage || updateAiModeMut.isPending}
                onClick={() => updateAiModeMut.mutate({ mode: aiStatusQ.data!.settings.mode === 'AUTO' ? 'SUGGEST' : 'AUTO' })}
                className={cx(
                  'h-8 rounded-full px-3 text-[11px] font-bold transition',
                  aiStatusQ.data.settings.mode === 'AUTO' ? 'bg-emerald-600 text-white' : 'bg-amber-100 text-amber-900',
                )}
              >
                {aiStatusQ.data.settings.mode === 'AUTO' ? 'Mode: Full Auto-Sale' : 'Mode: Draft for Staff'}
              </button>
              <Link to="/app/sales/ai-agent" className="inline-flex h-8 items-center gap-1 rounded-full border border-indigo-200 bg-white px-3 text-[11px] font-bold text-indigo-700 hover:bg-indigo-50">
                <Icon name="tune" className="text-[14px]" /> AI Studio
              </Link>
            </div>
          </div>
        )}

        {/* Navigation Tabs */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-3xl bg-surface-container-lowest p-2.5 shadow-sm ring-1 ring-outline-variant/15">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['sell', 'rocket_launch', km ? 'លក់គ្រប់ទំព័រ' : 'Sell on all channels'],
                ['buyers', 'shopping_cart_checkout', `${km ? 'បញ្ជីអតិថិជនចង់ទិញ' : 'Captured Buyers'} (${buyersQ.data?.counts.ready ?? 0}/${buyers.length})`],
                ['comments', 'forum', `${km ? 'គ្រប់គ្រងមតិយោបល់' : 'Comments'} (${comments.length})`],
                ['messages', 'chat', `${km ? 'គ្រប់គ្រងសារ Messenger' : 'Messages'} (${threads.length})`],
                ['posts', 'campaign', km ? 'បង្ហោះផលិតផល' : 'Posts & Composer'],
                ['accounts', 'public', `${km ? 'ភ្ជាប់ទំព័រ Facebook' : 'Facebook Pages'} (${accounts.length})`],
              ] as [SocialTab, string, string][]
            ).map(([k, icon, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setTab(k)}
                className={cx('inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-xs font-bold transition-colors', tab === k ? 'bg-primary text-white shadow-xs' : 'bg-surface-container-low/70 text-on-surface-variant hover:bg-surface-container')}
              >
                <Icon name={icon} className="text-[16px]" /> {lbl}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <Link to="/app/commerce" className="inline-flex h-8 items-center gap-1 rounded-full bg-rose-50 px-3 text-[11px] font-bold text-rose-700 hover:bg-rose-100">
              <Icon name="inventory_2" className="text-[15px]" /> Products
            </Link>
            <Link to="/app/sales-invoices" className="inline-flex h-8 items-center gap-1 rounded-full bg-emerald-50 px-3 text-[11px] font-bold text-emerald-700 hover:bg-emerald-100">
              <Icon name="point_of_sale" className="text-[15px]" /> Sales &amp; POS
            </Link>
          </div>
        </div>

        {tab === 'sell' && <SocialSellPanel km={km} onOpenFacebookSetup={() => setTab('accounts')} />}

        {/* ═══════════════ TAB 0: CAPTURED BUYERS LIST & AI AUTO-SALE ═══════════════ */}
        {tab === 'buyers' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    ['ALL', km ? 'ទាំងអស់' : 'All Captured', buyersQ.data?.counts.total ?? 0],
                    ['READY', km ? 'រួចរាល់សម្រាប់លក់' : 'Ready for Auto-Sale', buyersQ.data?.counts.ready ?? 0],
                    ['NEEDS_PRODUCT', km ? 'ត្រូវការជ្រើសផលិតផល' : 'Needs Product', buyersQ.data?.counts.needsProduct ?? 0],
                    ['CONVERTED', km ? 'ចេញវិក្កយបត្ររួច' : 'Invoiced', buyersQ.data?.counts.converted ?? 0],
                  ] as const
                ).map(([fk, flbl, cnt]) => (
                  <button
                    key={fk}
                    type="button"
                    onClick={() => setBuyerFilter(fk)}
                    className={cx('h-8 rounded-full px-3 font-bold', buyerFilter === fk ? 'bg-slate-900 text-white' : 'bg-surface-container-low text-on-surface-variant')}
                  >
                    {flbl} ({cnt})
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={buyerSearch}
                  onChange={(e) => setBuyerSearch(e.target.value)}
                  placeholder={km ? 'ស្វែងរកឈ្មោះ លេខទូរស័ព្ទ ឬផលិតផល…' : 'Search buyer, phone or product…'}
                  className="h-8 w-56 rounded-full border border-slate-200 bg-white px-3 text-xs"
                />
                {Object.values(selectedBuyers).some(Boolean) && (
                  <button
                    type="button"
                    disabled={autoSellMut.isPending}
                    onClick={() => {
                      const batch = filteredBuyers
                        .filter((b) => selectedBuyers[b.id] && b.parsed.readiness !== 'CONVERTED')
                        .map((b) => ({
                          sourceType: b.sourceType,
                          sourceId: b.sourceId,
                          threadKey: b.threadKey,
                          productId: buyerOverrides[b.id]?.productId || b.parsed.productId || undefined,
                          quantity: buyerOverrides[b.id]?.quantity || b.parsed.quantity || 1,
                          customerPhone: b.customerPhone,
                        }));
                      if (batch.length) autoSellMut.mutate(batch);
                    }}
                    className="inline-flex h-8 items-center gap-1.5 rounded-full bg-emerald-600 px-4 text-xs font-bold text-white hover:bg-emerald-700"
                  >
                    <Icon name="bolt" className="text-[15px]" /> AI Auto-Sale Selected ({Object.values(selectedBuyers).filter(Boolean).length})
                  </button>
                )}
              </div>
            </div>

            {filteredBuyers.length === 0 ? (
              <EmptyState
                icon="shopping_cart_checkout"
                title={km ? 'មិនទាន់មានអតិថិជនចង់ទិញត្រូវបានចាប់យកទេ' : 'No buying intent captured yet'}
                description={km ? 'រាល់ Comment ឬសារ Messenger ដែលមានពាក្យទិញ/កម្ម៉ង់ ឬលេខទូរស័ព្ទ នឹងត្រូវចាប់យកមកបញ្ជីនេះដោយស្វ័យប្រវត្តិ។' : 'Any Facebook comment or Messenger message containing buying intent (e.g. "យក 2 ប្រអប់ 012345678", "buy 1") is automatically captured here ready for 1-click AI Order & Invoice.'}
              />
            ) : (
              <div className="overflow-x-auto rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-slate-200 bg-slate-50 text-[10px] font-extrabold uppercase tracking-wider text-slate-500">
                    <tr>
                      <th className="w-10 px-4 py-3" />
                      <th className="px-3 py-3">{km ? 'អតិថិជន & ប៉ុស្តិ៍' : 'Buyer & Channel'}</th>
                      <th className="px-3 py-3">{km ? 'សារ / Comment' : 'Captured Message'}</th>
                      <th className="px-3 py-3">{km ? 'ផលិតផល & ចំនួន (AI ចាប់យក)' : 'Detected Product & Qty'}</th>
                      <th className="px-3 py-3 text-right">{km ? 'សរុបប៉ាន់ស្មាន' : 'Est. Total'}</th>
                      <th className="px-4 py-3 text-right">{km ? 'សកម្មភាព AI លក់' : 'AI Auto-Sale & Invoice'}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredBuyers.map((b) => {
                      const ov = buyerOverrides[b.id] ?? {};
                      const chosenProdId = ov.productId ?? b.parsed.productId ?? '';
                      const chosenQty = ov.quantity ?? b.parsed.quantity ?? 1;
                      const chosenProd = products.find((p) => p.id === chosenProdId);
                      const estTotal = chosenProd ? chosenProd.sellingPrice * chosenQty : b.parsed.estimatedTotal;
                      const isDone = b.parsed.readiness === 'CONVERTED';
                      return (
                        <tr key={b.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-3">
                            {!isDone && (
                              <input
                                type="checkbox"
                                className="h-4 w-4 accent-indigo-600"
                                checked={Boolean(selectedBuyers[b.id])}
                                onChange={(e) => setSelectedBuyers((p) => ({ ...p, [b.id]: e.target.checked }))}
                              />
                            )}
                          </td>
                          <td className="px-3 py-3">
                            <div className="font-bold text-slate-900">{b.customerName}</div>
                            <div className="font-code-mono text-[10px] text-slate-500">{b.customerPhone || 'No phone yet'}</div>
                            <span className="mt-1 inline-block rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-bold text-blue-700">
                              {b.sourceType === 'COMMENT' ? 'FB Comment' : b.platform.replace(/_/g, ' ')}
                            </span>
                          </td>
                          <td className="max-w-xs px-3 py-3">
                            <p className="line-clamp-2 text-slate-700">{b.message}</p>
                            <div className="mt-0.5 text-[10px] text-slate-400">{fmtDateTime(b.createdAt)}</div>
                          </td>
                          <td className="px-3 py-3">
                            {isDone ? (
                              <div className="font-bold text-emerald-800">{b.parsed.productName || 'Order Created'} × {b.parsed.quantity}</div>
                            ) : (
                              <div className="flex items-center gap-1.5">
                                <select
                                  value={chosenProdId}
                                  onChange={(e) => setBuyerOverrides((p) => ({ ...p, [b.id]: { ...p[b.id], productId: e.target.value } }))}
                                  className="h-8 max-w-[180px] rounded-lg border border-slate-200 bg-white px-2 text-xs font-semibold"
                                >
                                  <option value="">Select product…</option>
                                  {products.map((pr) => (
                                    <option key={pr.id} value={pr.id}>
                                      {pr.name} (${pr.sellingPrice})
                                    </option>
                                  ))}
                                </select>
                                <input
                                  type="number"
                                  min={1}
                                  max={500}
                                  value={chosenQty}
                                  onChange={(e) => setBuyerOverrides((p) => ({ ...p, [b.id]: { ...p[b.id], quantity: Math.max(1, Number(e.target.value) || 1) } }))}
                                  className="h-8 w-14 rounded-lg border border-slate-200 bg-white px-2 text-center font-code-mono text-xs font-bold"
                                />
                              </div>
                            )}
                          </td>
                          <td className="px-3 py-3 text-right font-code-mono font-bold text-slate-900">
                            {estTotal !== null ? `$${estTotal.toFixed(2)}` : '—'}
                          </td>
                          <td className="px-4 py-3 text-right">
                            {isDone ? (
                              <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                <span className="rounded-full bg-emerald-100 px-2.5 py-1 font-code-mono text-[10px] font-bold text-emerald-800">
                                  ✓ {b.orderNumber || 'Invoiced'}
                                </span>
                                {b.invoiceDocumentId && (
                                  <button
                                    type="button"
                                    onClick={() => void downloadUrl(`/documents/${b.invoiceDocumentId}/pdf`)}
                                    className="inline-flex h-7 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
                                  >
                                    <Icon name="picture_as_pdf" className="text-[14px] text-rose-600" /> Invoice
                                  </button>
                                )}
                                {b.payUrl && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      void navigator.clipboard?.writeText(b.payUrl!);
                                      toast.success('Copied KHQR payment link');
                                    }}
                                    className="inline-flex h-7 items-center gap-1 rounded-lg bg-indigo-50 px-2 text-[11px] font-bold text-indigo-700 hover:bg-indigo-100"
                                  >
                                    <Icon name="qr_code_2" className="text-[14px]" /> KHQR
                                  </button>
                                )}
                              </div>
                            ) : (
                              <button
                                type="button"
                                disabled={!chosenProdId || autoSellMut.isPending}
                                onClick={() =>
                                  autoSellMut.mutate([
                                    {
                                      sourceType: b.sourceType,
                                      sourceId: b.sourceId,
                                      threadKey: b.threadKey,
                                      productId: chosenProdId,
                                      quantity: chosenQty,
                                      customerPhone: b.customerPhone,
                                    },
                                  ])
                                }
                                className="inline-flex h-8 items-center gap-1.5 rounded-full bg-gradient-to-r from-emerald-600 to-teal-600 px-3.5 text-[11px] font-bold text-white shadow-sm hover:from-emerald-700 hover:to-teal-700 disabled:opacity-40"
                              >
                                <Icon name="bolt" className="text-[15px]" /> AI Auto-Sale + Invoice
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ═══════════════ TAB 1: POSTS & COMPOSER ═══════════════ */}
        {tab === 'posts' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="space-y-4 rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-6">
              <h3 className="text-sm font-bold text-on-surface">{km ? 'បង្កើតការបង្ហោះផលិតផលថ្មី' : 'Create Product Social Post'}</h3>
              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="font-bold">{km ? 'ជ្រើសទំព័រ Facebook / IG *' : 'Connected Page *'}</label>
                    <select value={postAccountId} onChange={(e) => setPostAccountId(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3">
                      <option value="">Select Facebook Page…</option>
                      {accounts.map((a) => <option key={a.id} value={a.id}>{a.pageName} ({a.platform})</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="font-bold">{km ? 'ភ្ជាប់ផលិតផល (Auto-fill)' : 'Link Product (Auto-fill)'}</label>
                    <select value={selectedProdId} onChange={(e) => pickProductForPost(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3">
                      <option value="">Choose product from catalog…</option>
                      {products.map((p) => <option key={p.id} value={p.id}>{p.sku} — {p.name} (${p.sellingPrice.toFixed(2)})</option>)}
                    </select>
                  </div>
                </div>

                <div>
                  <label className="font-bold">{km ? 'ខ្លឹមសារបង្ហោះ (Caption)' : 'Post Caption (Khmer / English)'}</label>
                  <textarea rows={4} value={postCaption} onChange={(e) => setPostCaption(e.target.value)} placeholder="Write promotion text, price, and order link…" className="mt-1 w-full rounded-xl bg-surface-container-low p-3" />
                </div>

                <FacebookImageUploader
                  value={postImage}
                  onChange={setPostImage}
                  defaultLayout="fb_square"
                  km={km}
                  label={km ? 'រូបភាពបង្ហោះ (ទំហំស្តង់ដារ Facebook Post)' : 'Post Image (Facebook Post Fixed Size)'}
                />

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="font-bold">Product Order URL</label>
                    <input value={postLink} onChange={(e) => setPostLink(e.target.value)} placeholder="/p/..." className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
                  </div>
                  <div>
                    <label className="font-bold">{km ? 'កំណត់ម៉ោងបង្ហោះ (ជម្រើស)' : 'Schedule Time (Optional)'}</label>
                    <input type="datetime-local" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} className="mt-1 h-9 w-full rounded-xl bg-surface-container-low px-3" />
                  </div>
                </div>

                <div className="flex flex-wrap justify-end gap-2 pt-2">
                  <button type="button" disabled={!postAccountId || !postCaption.trim() || createPostMut.isPending} onClick={() => createPostMut.mutate(false)} className="h-9 rounded-full bg-surface-container px-4 font-bold">
                    {scheduledAt ? 'Schedule Post' : 'Save Draft'}
                  </button>
                  <button type="button" disabled={!postAccountId || !postCaption.trim() || createPostMut.isPending} onClick={() => createPostMut.mutate(true)} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#1877F2] px-5 font-bold text-white shadow-xs hover:opacity-95 disabled:opacity-45">
                    <Icon name="send" className="text-[16px]" /> Publish to Facebook
                  </button>
                </div>
              </div>
            </div>

            <div className="space-y-3 lg:col-span-6">
              <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
                <h3 className="mb-3 text-sm font-bold">{km ? 'បញ្ជីការបង្ហោះ និងស្ថានភាព' : 'Published & Scheduled Posts'}</h3>
                {posts.length === 0 ? (
                  <EmptyState icon="campaign" title="No social posts yet" description="Link a product on the left and publish or save your first Facebook promotion post." />
                ) : (
                  <div className="space-y-3">
                    {posts.map((p) => {
                      const img = Array.isArray(p.imageUrls) && p.imageUrls.length > 0 ? p.imageUrls[0] : null;
                      return (
                        <div key={p.id} className="rounded-2xl border border-outline-variant/15 bg-surface-container-low/50 p-3.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <div className="font-bold text-on-surface">{p.socialAccount.pageName} <span className="font-code-mono text-[10px] text-outline">· {fmtDateTime(p.createdAt)}</span></div>
                            <StatusPill status={p.status === 'PUBLISHED' ? 'READY' : p.status === 'FAILED' ? 'FAILED' : 'QUEUED'} label={p.status} />
                          </div>
                          <div className="mt-2 flex gap-3">
                            {img && <img src={img} alt="Post" className="h-16 w-16 shrink-0 rounded-xl object-cover ring-1 ring-outline-variant/20" />}
                            <p className="line-clamp-3 flex-1 whitespace-pre-line text-on-surface-variant">{p.caption}</p>
                          </div>
                          {p.errorLog && <div className="mt-2 rounded-lg bg-rose-50 px-2.5 py-1 font-code-mono text-[10px] text-error">{p.errorLog}</div>}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* ═══════════════ TAB 2: CUSTOMER COMMENTS ═══════════════ */}
        {tab === 'comments' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-1.5 rounded-2xl bg-white p-2.5 shadow-sm ring-1 ring-slate-200/80 text-xs">
              {(
                [
                  ['ALL', km ? 'សកម្មទាំងអស់' : 'Active'],
                  ['INTENT', km ? '🔥 ចង់ទិញ' : '🔥 Buying Intent'],
                  ['NEW', km ? 'ថ្មី' : 'New'],
                  ['CONVERTED', km ? 'បម្លែងរួច' : 'Converted'],
                  ['HIDDEN', km ? 'បានលាក់ / Spam' : 'Hidden / Spam'],
                ] as const
              ).map(([ck, clbl]) => (
                <button
                  key={ck}
                  type="button"
                  onClick={() => setCommentFilter(ck)}
                  className={cx('h-8 rounded-full px-3 font-bold', commentFilter === ck ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600')}
                >
                  {clbl}
                </button>
              ))}
            </div>
            {filteredComments.length === 0 ? (
              <EmptyState
                icon="forum"
                title={km ? 'មិនទាន់មានមតិយោបល់អតិថិជនទេ' : 'No comments in this view'}
                description="Log incoming Facebook or TikTok comments here to reply with AI, hide spam, and auto-sell with invoices."
                action={<button type="button" onClick={() => setCommentModal(true)} className="h-9 rounded-full bg-primary px-5 text-xs font-bold text-white">+ Log First Comment</button>}
              />
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {filteredComments.map((cm) => (
                  <div key={cm.id} className="flex flex-col justify-between gap-3 rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15 text-xs">
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span className="flex h-8 w-8 items-center justify-center rounded-full bg-blue-100 font-bold text-blue-700">{cm.authorName.slice(0, 1).toUpperCase()}</span>
                          <div>
                            <div className="font-bold text-on-surface">{cm.authorName} {cm.authorPhone && <span className="font-code-mono text-[10px] text-outline">· {cm.authorPhone}</span>}</div>
                            <div className="font-code-mono text-[10px] text-outline">{cm.platform} · {fmtDateTime(cm.createdAt)}</div>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {cm.orderIntent && cm.status !== 'CONVERTED' && (
                            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-bold text-amber-900">🔥 Buy Intent</span>
                          )}
                          <StatusPill status={cm.status === 'CONVERTED' ? 'READY' : cm.status === 'REPLIED' ? 'QUEUED' : 'FAILED'} label={cm.status} />
                        </div>
                      </div>
                      <p className="rounded-2xl bg-surface-container-low/70 p-3 text-on-surface">{cm.message}</p>
                      {cm.replyText && (
                        <div className="rounded-xl bg-indigo-50/70 px-3 py-2 text-[11px] text-indigo-950">
                          <strong>Reply ({cm.repliedByName || 'Staff'}):</strong> {cm.replyText}
                        </div>
                      )}
                    </div>

                    <div className="space-y-2 border-t border-outline-variant/15 pt-2.5">
                      <div className="flex flex-wrap gap-1.5">
                        <input
                          value={replyDrafts[cm.id] ?? ''}
                          onChange={(e) => setReplyDrafts((p) => ({ ...p, [cm.id]: e.target.value }))}
                          placeholder={km ? 'សរសេរការឆ្លើយតប…' : 'Write a reply to customer…'}
                          className="h-8 min-w-[140px] flex-1 rounded-full bg-surface-container-low px-3 text-xs"
                        />
                        <button
                          type="button"
                          disabled={!(replyDrafts[cm.id] ?? '').trim() || replyCommentMut.isPending}
                          onClick={() => replyCommentMut.mutate({ id: cm.id, replyText: (replyDrafts[cm.id] ?? '').trim() })}
                          className="h-8 rounded-full bg-surface-container px-3 text-[11px] font-bold hover:bg-surface-container-high"
                        >
                          Reply
                        </button>
                        <button
                          type="button"
                          disabled={aiReplyCommentMut.isPending}
                          onClick={() => aiReplyCommentMut.mutate(cm.id)}
                          className="inline-flex h-8 items-center gap-1 rounded-full bg-indigo-600 px-3 text-[11px] font-bold text-white hover:bg-indigo-700"
                        >
                          <Icon name="smart_toy" className="text-[14px]" /> AI Reply
                        </button>
                        {cm.status !== 'CONVERTED' && (
                          <button
                            type="button"
                            onClick={() => {
                              setConvertComment(cm);
                              setConvProdId(cm.productId || products[0]?.id || '');
                              setConvPhone(cm.authorPhone || '');
                              setConvQty('1');
                            }}
                            className="inline-flex h-8 items-center gap-1 rounded-full bg-emerald-600 px-3 text-[11px] font-bold text-white hover:bg-emerald-700"
                          >
                            <Icon name="shopping_cart_checkout" className="text-[14px]" /> Auto-Sale
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => commentStatusMut.mutate({ id: cm.id, status: cm.status === 'HIDDEN' || cm.status === 'SPAM' ? 'NEW' : 'HIDDEN' })}
                          className="inline-flex h-8 items-center gap-1 rounded-full border border-slate-200 px-2.5 text-[11px] font-bold text-slate-600 hover:bg-slate-100"
                          title={cm.status === 'HIDDEN' ? 'Restore comment' : 'Hide comment'}
                        >
                          <Icon name={cm.status === 'HIDDEN' || cm.status === 'SPAM' ? 'visibility' : 'visibility_off'} className="text-[14px]" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ═══════════════ TAB 3: CLIENT MESSAGES / INBOX ═══════════════ */}
        {tab === 'messages' && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="rounded-3xl bg-surface-container-lowest p-4 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-bold">{km ? 'សារអតិថិជន' : 'Client Conversations'}</h3>
                <button type="button" onClick={() => setNewMsgModal(true)} className="rounded-full bg-primary/10 px-3 py-1 text-[11px] font-bold text-primary">+ New</button>
              </div>
              {threads.length === 0 ? (
                <p className="py-8 text-center text-xs text-outline">No client messages yet.</p>
              ) : (
                <div className="space-y-2">
                  {threads.map((t) => {
                    const selected = activeThread?.threadKey === t.threadKey;
                    return (
                      <button
                        key={t.threadKey}
                        type="button"
                        onClick={() => setActiveThreadKey(t.threadKey)}
                        className={cx('flex w-full flex-col gap-1 rounded-2xl p-3 text-left text-xs transition-colors', selected ? 'bg-primary/10 ring-1 ring-primary/30' : 'bg-surface-container-low/60 hover:bg-surface-container-low')}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-on-surface">{t.customerName}</span>
                          <StatusPill status={t.status === 'CONVERTED' ? 'READY' : t.status === 'OPEN' ? 'FAILED' : 'QUEUED'} label={t.status} />
                        </div>
                        <p className="line-clamp-1 text-on-surface-variant">{t.lastBody}</p>
                        <div className="font-code-mono text-[10px] text-outline">{t.channel.replace('_', ' ')} · {fmtDateTime(t.lastMessageAt)}</div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex flex-col justify-between rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-8">
              {!activeThread ? (
                <EmptyState icon="chat" title="Select a conversation" description="Choose a client message thread on the left or log a new customer message." />
              ) : (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-outline-variant/15 pb-3">
                    <div>
                      <div className="text-sm font-bold text-on-surface">{activeThread.customerName} {activeThread.customerPhone && <span className="font-code-mono text-xs text-outline">· {activeThread.customerPhone}</span>}</div>
                      <div className="font-code-mono text-[10px] text-outline">{activeThread.channel.replace('_', ' ')} · {activeThread.messages.length} messages</div>
                    </div>
                    {activeThread.status !== 'CONVERTED' && (
                      <button
                        type="button"
                        onClick={() => {
                          setConvertThread(activeThread);
                          setConvProdId(activeThread.productId || products[0]?.id || '');
                          setConvPhone(activeThread.customerPhone || '');
                          setConvQty('1');
                        }}
                        className="inline-flex h-9 items-center gap-1.5 rounded-full bg-emerald-600 px-4 text-xs font-bold text-white hover:bg-emerald-700"
                      >
                        <Icon name="receipt_long" className="text-[16px]" /> Create Order &amp; Invoice
                      </button>
                    )}
                  </div>

                  <div className="my-4 max-h-80 space-y-2.5 overflow-y-auto px-1 text-xs">
                    {activeThread.messages.map((m) => (
                      <div key={m.id} className={cx('flex flex-col', m.direction === 'OUTBOUND' ? 'items-end' : 'items-start')}>
                        <div className={cx('max-w-[78%] rounded-2xl px-3.5 py-2.5', m.direction === 'OUTBOUND' ? 'bg-primary text-white' : 'bg-surface-container-low text-on-surface')}>
                          {m.body}
                        </div>
                        <span className="mt-0.5 font-code-mono text-[9px] text-outline">{m.sentByName || m.direction} · {fmtDateTime(m.createdAt)}</span>
                      </div>
                    ))}
                  </div>

                  <div className="flex gap-2 border-t border-outline-variant/15 pt-3">
                    <input
                      value={replyBody}
                      onChange={(e) => setReplyBody(e.target.value)}
                      placeholder={km ? 'សរសេរសារឆ្លើយតបទៅអតិថិជន…' : 'Type reply to customer…'}
                      className="h-10 flex-1 rounded-full bg-surface-container-low px-4 text-xs"
                    />
                    <button
                      type="button"
                      disabled={aiReplyMsgMut.isPending}
                      onClick={() => aiReplyMsgMut.mutate(activeThread.threadKey)}
                      className="inline-flex h-10 items-center gap-1.5 rounded-full bg-indigo-600 px-4 text-xs font-bold text-white hover:bg-indigo-700"
                    >
                      <Icon name="smart_toy" className="text-[16px]" /> AI Reply
                    </button>
                    <button
                      type="button"
                      disabled={!replyBody.trim() || sendMsgMut.isPending}
                      onClick={() =>
                        sendMsgMut.mutate({
                          channel: activeThread.channel as typeof mChannel,
                          threadKey: activeThread.threadKey,
                          customerName: activeThread.customerName,
                          customerPhone: activeThread.customerPhone,
                          productId: activeThread.productId,
                          direction: 'OUTBOUND',
                          body: replyBody.trim(),
                        })
                      }
                      className="inline-flex h-10 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-bold text-white"
                    >
                      <Icon name="send" className="text-[16px]" /> Send
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* ═══════════════ TAB 4: CONNECTED PAGES ═══════════════ */}
        {tab === 'accounts' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-5">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-bold">Connect Meta Facebook / IG Page</h3>
                <span className={cx('rounded-full px-2.5 py-0.5 text-[10px] font-bold', accountsQ.data?.metaConfigured ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-800')}>
                  {accountsQ.data?.metaConfigured ? 'OAuth Ready' : 'Set META_APP_ID'}
                </span>
              </div>
              {accountsQ.data?.oauthUrl && (
                <a href={accountsQ.data.oauthUrl} className="mb-3 inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-full bg-[#1877F2] text-xs font-bold text-white">
                  <Icon name="public" className="text-[16px]" /> Connect with Meta OAuth
                </a>
              )}
              <div className="space-y-2.5 text-xs">
                <div className="flex gap-1.5">
                  <input
                    type="password"
                    value={fbToken}
                    onChange={(e) => setFbToken(e.target.value)}
                    placeholder="Paste Meta Page Access Token (encrypted)"
                    className="h-9 flex-1 rounded-xl bg-surface-container-low px-3 font-code-mono"
                  />
                  <button
                    type="button"
                    disabled={fbToken.trim().length < 20 || verifyTokenMut.isPending}
                    onClick={() => verifyTokenMut.mutate()}
                    className="h-9 shrink-0 rounded-xl bg-indigo-600 px-3 font-bold text-white hover:bg-indigo-700 disabled:opacity-40"
                  >
                    {verifyTokenMut.isPending ? 'Checking…' : 'Auto-Detect'}
                  </button>
                </div>
                <input value={fbPageName} onChange={(e) => setFbPageName(e.target.value)} placeholder="Facebook Page Name (auto-filled on verify)" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
                <input value={fbPageId} onChange={(e) => setFbPageId(e.target.value)} placeholder="Facebook Page ID (auto-filled on verify)" className="h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
                <button type="button" disabled={!fbPageId || !fbPageName || !fbToken || connectSocialMut.isPending} onClick={() => connectSocialMut.mutate()} className="h-9 w-full rounded-full bg-primary font-bold text-white">
                  Save Authorized Page
                </button>
              </div>
            </div>
            <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 lg:col-span-7">
              <h3 className="mb-3 text-sm font-bold">Connected Workspace Pages</h3>
              {accounts.length === 0 ? (
                <EmptyState icon="public" title="No pages connected yet" description="Paste your Page Access Token and click Auto-Detect, or use Meta OAuth above." />
              ) : (
                <div className="space-y-2 text-xs">
                  {accounts.map((acc) => (
                    <div key={acc.id} className="flex items-center justify-between gap-2 rounded-2xl bg-emerald-50/70 px-4 py-3 text-emerald-950">
                      <div>
                        <div className="font-bold">{acc.pageName}</div>
                        <div className="font-code-mono text-[10px] text-emerald-700">{acc.platform} · Page ID: {acc.pageId}</div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button type="button" disabled={testAccMut.isPending} onClick={() => testAccMut.mutate(acc.id)} className="rounded-full bg-white px-3 py-1 text-[11px] font-bold text-indigo-700 shadow-2xs hover:bg-indigo-50">
                          Test
                        </button>
                        <button type="button" onClick={() => disconnectAccMut.mutate(acc.id)} className="rounded-full bg-white px-3 py-1 text-[11px] font-bold text-rose-700 shadow-2xs hover:bg-rose-50">
                          Disconnect
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Log Customer Comment Modal */}
      <Modal open={commentModal} onClose={() => setCommentModal(false)} title="Log Customer Social Comment">
        <div className="space-y-3 text-xs">
          <select value={cPlatform} onChange={(e) => setCPlatform(e.target.value as typeof cPlatform)} className="h-9 w-full rounded-xl bg-surface-container-low px-3">
            <option value="FACEBOOK">Facebook Comment</option>
            <option value="TIKTOK">TikTok Comment</option>
          </select>
          <input value={cAuthor} onChange={(e) => setCAuthor(e.target.value)} placeholder="Customer Name *" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
          <input value={cPhone} onChange={(e) => setCPhone(e.target.value)} placeholder="Customer Phone (if provided)" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
          <select value={cProdId} onChange={(e) => setCProdId(e.target.value)} className="h-9 w-full rounded-xl bg-surface-container-low px-3">
            <option value="">Link to product (optional)…</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.sku} — {p.name}</option>)}
          </select>
          <select value={cPostId} onChange={(e) => setCPostId(e.target.value)} className="h-9 w-full rounded-xl bg-surface-container-low px-3">
            <option value="">Link to post (optional)…</option>
            {posts.map((p) => <option key={p.id} value={p.id}>{p.socialAccount.pageName}: {p.caption.slice(0, 45)}…</option>)}
          </select>
          <textarea rows={3} value={cMsg} onChange={(e) => setCMsg(e.target.value)} placeholder="Customer comment (e.g. 'យក 2 កំប៉ុង លេខ 012 345 678') *" className="w-full rounded-xl bg-surface-container-low p-3" />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setCommentModal(false)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
            <button type="button" disabled={!cAuthor.trim() || !cMsg.trim() || addCommentMut.isPending} onClick={() => addCommentMut.mutate()} className="h-9 rounded-full bg-primary px-5 font-bold text-white">Save Comment</button>
          </div>
        </div>
      </Modal>

      {/* Log Incoming Client Message Modal */}
      <Modal open={newMsgModal} onClose={() => setNewMsgModal(false)} title="Log Client Message (Inbox)">
        <div className="space-y-3 text-xs">
          <select value={mChannel} onChange={(e) => setMChannel(e.target.value as typeof mChannel)} className="h-9 w-full rounded-xl bg-surface-container-low px-3">
            <option value="FACEBOOK_MESSENGER">Facebook Messenger</option>
            <option value="TELEGRAM">Telegram</option>
          </select>
          <input value={mCustName} onChange={(e) => setMCustName(e.target.value)} placeholder="Client Name *" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
          <input value={mCustPhone} onChange={(e) => setMCustPhone(e.target.value)} placeholder="Phone / Handle" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
          <select value={mProdId} onChange={(e) => setMProdId(e.target.value)} className="h-9 w-full rounded-xl bg-surface-container-low px-3">
            <option value="">Inquired product (optional)…</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.sku} — {p.name}</option>)}
          </select>
          <textarea rows={3} value={mBody} onChange={(e) => setMBody(e.target.value)} placeholder="Client message *" className="w-full rounded-xl bg-surface-container-low p-3" />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setNewMsgModal(false)} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
            <button
              type="button"
              disabled={!mCustName.trim() || !mBody.trim() || sendMsgMut.isPending}
              onClick={() =>
                sendMsgMut.mutate({
                  channel: mChannel,
                  customerName: mCustName.trim(),
                  customerPhone: mCustPhone.trim() || null,
                  productId: mProdId || null,
                  direction: 'INBOUND',
                  body: mBody.trim(),
                })
              }
              className="h-9 rounded-full bg-primary px-5 font-bold text-white"
            >
              Save to Inbox
            </button>
          </div>
        </div>
      </Modal>

      {/* Convert Comment or Message to Order & Invoice Modal */}
      <Modal
        open={Boolean(convertComment || convertThread)}
        onClose={() => (setConvertComment(null), setConvertThread(null))}
        title="Convert to Sales Order & Auto-Invoice"
      >
        <div className="space-y-3 text-xs">
          <p className="text-outline">
            Customer: <strong>{convertComment?.authorName ?? convertThread?.customerName}</strong> — This will confirm the order, deduct inventory stock, and generate an A4 Tax Invoice.
          </p>
          <select value={convProdId} onChange={(e) => setConvProdId(e.target.value)} className="h-9 w-full rounded-xl bg-surface-container-low px-3">
            <option value="">Select product *</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.sku} — {p.name} (${p.sellingPrice.toFixed(2)} · {p.stockQty} left)</option>)}
          </select>
          <div className="grid grid-cols-2 gap-2">
            <input type="number" min={1} value={convQty} onChange={(e) => setConvQty(e.target.value)} placeholder="Quantity" className="h-9 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
            <input value={convPhone} onChange={(e) => setConvPhone(e.target.value)} placeholder="Customer Phone" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => (setConvertComment(null), setConvertThread(null))} className="h-9 rounded-full bg-surface-container px-4 font-bold">Cancel</button>
            <button
              type="button"
              disabled={!convProdId || convertCommentMut.isPending || convertThreadMut.isPending}
              onClick={() => (convertComment ? convertCommentMut.mutate() : convertThreadMut.mutate())}
              className="h-9 rounded-full bg-emerald-600 px-5 font-bold text-white"
            >
              Confirm Order &amp; Download Invoice
            </button>
          </div>
        </div>
      </Modal>
    </UserShell>
  );
}
