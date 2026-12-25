import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Icon, Modal } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { PLATFORM_META, PlatformBadge } from '@/pages/commerce/SocialSellPanel';

// ───────────────────────── Shared types ─────────────────────────

export type SocialTarget = 'TIKTOK' | 'FACEBOOK_PAGE' | 'TELEGRAM_CHANNEL';

export interface VideoTemplate {
  key: string;
  name: string;
  nameKm: string;
  description: string;
  descriptionKm: string;
  category: string;
  icon: string;
  aspectRatio: '9:16' | '16:9';
  platforms: SocialTarget[];
  productSlots: number;
  productSlotLabels: string[];
}

export interface StockProduct {
  id: string;
  sku: string;
  name: string;
  nameKm: string | null;
  sellingPrice: number;
  discountAmount: number;
  currency: string;
  imageUrl: string | null;
  stockQty: number;
  reservedQty: number;
  trackInventory: boolean;
  unit: string;
  status: string;
}

const money = (n: number, c: string) => (c === 'KHR' ? `${Math.round(n).toLocaleString('en-US')}៛` : `$${n.toFixed(2)}`);

export function stockLabel(p: StockProduct, km: boolean) {
  if (!p.trackInventory) return km ? 'មិនតាមដានស្តុក' : 'Not stock-tracked';
  const left = Math.max(0, p.stockQty - p.reservedQty);
  return left <= 0 ? (km ? 'អស់ស្តុក' : 'Out of stock') : km ? `នៅសល់ ${left} ${p.unit}` : `${left} ${p.unit} in stock`;
}

function PlatformIcons({ platforms }: { platforms: string[] }) {
  return (
    <span className="flex items-center gap-1">
      {platforms.map((p) => (
        <PlatformBadge key={p} platform={p} small />
      ))}
    </span>
  );
}

// ───────────────────────── Stock product picker ─────────────────────────

function useStockProducts(q: string, enabled: boolean) {
  const company = useActiveCompany();
  const [debounced, setDebounced] = useState(q);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 250);
    return () => clearTimeout(t);
  }, [q]);
  return useQuery({
    queryKey: ['video-flow', 'stock-products', company?.id, debounced],
    queryFn: () => api<{ items: StockProduct[] }>(`/sales/video-flow/catalog-products${debounced ? `?q=${encodeURIComponent(debounced)}` : ''}`),
    enabled,
  });
}

/** Search stock and pick one or more products (photo, price and units left shown). */
function ProductGrid({ picked, max, onToggle }: { picked: StockProduct[]; max: number; onToggle: (p: StockProduct) => void }) {
  const { t, lang } = useI18n();
  const km = lang === 'km';
  const [q, setQ] = useState('');
  const productsQ = useStockProducts(q, true);
  const items = productsQ.data?.items ?? [];
  return (
    <div className="space-y-3">
      <label className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3">
        <Icon name="search" className="text-[18px] text-slate-400" />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t('Search stock by name, SKU or barcode…', 'ស្វែងរកតាមឈ្មោះ SKU ឬបាកូដ…')}
          className="h-10 flex-1 bg-transparent text-sm outline-none"
        />
      </label>
      <div className="grid max-h-[46vh] grid-cols-2 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-3">
        {productsQ.isLoading && <div className="col-span-full py-8 text-center text-xs text-slate-400">{t('Loading…', 'កំពុងផ្ទុក…')}</div>}
        {!productsQ.isLoading && items.length === 0 && (
          <div className="col-span-full py-8 text-center text-xs text-slate-400">{t('No product found.', 'រកមិនឃើញទំនិញ។')}</div>
        )}
        {items.map((p) => {
          const idx = picked.findIndex((x) => x.id === p.id);
          const full = idx < 0 && picked.length >= max && max > 1;
          return (
            <button
              key={p.id}
              type="button"
              disabled={full}
              onClick={() => onToggle(p)}
              className={cx(
                'relative flex flex-col overflow-hidden rounded-xl border bg-white text-left transition disabled:opacity-40',
                idx >= 0 ? 'border-indigo-500 ring-2 ring-indigo-500/30' : 'border-slate-200 hover:border-indigo-300',
              )}
            >
              {idx >= 0 && (
                <span className="absolute left-2 top-2 z-10 flex h-6 w-6 items-center justify-center rounded-full bg-indigo-600 text-xs font-bold text-white">{idx + 1}</span>
              )}
              {p.imageUrl ? (
                <img src={p.imageUrl} alt={p.name} className="h-24 w-full object-cover" />
              ) : (
                <div className="flex h-24 w-full flex-col items-center justify-center gap-1 bg-slate-100 text-[11px] text-slate-400">
                  <Icon name="hide_image" className="text-[22px]" />
                  {t('No photo yet', 'មិនទាន់មានរូប')}
                </div>
              )}
              <div className="p-2">
                <div className="truncate text-xs font-bold text-slate-900">{km && p.nameKm ? p.nameKm : p.name}</div>
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-bold text-indigo-600">{money(p.sellingPrice - p.discountAmount, p.currency)}</span>
                  <span className={cx('truncate text-[10px]', p.trackInventory && p.stockQty - p.reservedQty <= 0 ? 'text-rose-600' : 'text-slate-500')}>{stockLabel(p, km)}</span>
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function ProductPicker({
  open,
  onClose,
  title,
  max,
  initial,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  max: number;
  initial?: StockProduct[];
  onDone: (picked: StockProduct[]) => void;
}) {
  const { t } = useI18n();
  const [picked, setPicked] = useState<StockProduct[]>(initial ?? []);
  useEffect(() => {
    if (open) setPicked(initial ?? []);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = (p: StockProduct) => {
    if (max === 1) {
      onDone([p]);
      return;
    }
    setPicked((l) => (l.some((x) => x.id === p.id) ? l.filter((x) => x.id !== p.id) : l.length < max ? [...l, p] : l));
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      wide
      footer={
        max > 1 ? (
          <div className="flex w-full items-center justify-between gap-2">
            <span className="text-xs text-slate-500">{t(`${picked.length} of ${max} picked`, `បានជ្រើស ${picked.length} / ${max}`)}</span>
            <Button onClick={() => onDone(picked)}>{t('Use these products', 'ប្រើទំនិញទាំងនេះ')}</Button>
          </div>
        ) : undefined
      }
    >
      <ProductGrid picked={picked} max={max} onToggle={toggle} />
    </Modal>
  );
}

// ───────────────────────── Template wizard ─────────────────────────

export function TemplateWizard({
  open,
  onClose,
  templates,
  initialKey,
  creating,
  onCreate,
}: {
  open: boolean;
  onClose: () => void;
  templates: VideoTemplate[];
  initialKey?: string | null;
  creating: boolean;
  onCreate: (templateKey: string, productIds: string[]) => void;
}) {
  const { t, lang } = useI18n();
  const km = lang === 'km';
  const [step, setStep] = useState<1 | 2>(1);
  const [key, setKey] = useState<string | null>(null);
  const [category, setCategory] = useState('ALL');
  const [platform, setPlatform] = useState<'ALL' | SocialTarget>('ALL');
  const [picked, setPicked] = useState<StockProduct[]>([]);

  useEffect(() => {
    if (!open) return;
    setKey(initialKey ?? null);
    setStep(initialKey ? 2 : 1);
    setPicked([]);
  }, [open, initialKey]);

  const tpl = templates.find((x) => x.key === key) ?? null;
  const categories = useMemo(() => ['ALL', ...new Set(templates.map((x) => x.category))], [templates]);
  const shown = templates.filter((x) => (category === 'ALL' || x.category === category) && (platform === 'ALL' || x.platforms.includes(platform)));
  const toggle = (p: StockProduct) =>
    setPicked((l) => (l.some((x) => x.id === p.id) ? l.filter((x) => x.id !== p.id) : l.length < (tpl?.productSlots ?? 1) ? [...l, p] : tpl?.productSlots === 1 ? [p] : l));

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={step === 1 ? t('Choose a template', 'ជ្រើសគំរូ') : t('Pick the products to promote', 'ជ្រើសទំនិញដែលចង់ផ្សព្វផ្សាយ')}
      footer={
        step === 2 && tpl ? (
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <Button variant="secondary" onClick={() => setStep(1)} icon="arrow_back">
              {t('Templates', 'គំរូ')}
            </Button>
            <div className="flex items-center gap-2">
              <Button variant="secondary" disabled={creating} onClick={() => onCreate(tpl.key, [])}>
                {t('Skip, upload my own', 'រំលង ផ្ទុករូបផ្ទាល់')}
              </Button>
              <Button loading={creating} disabled={!picked.length} onClick={() => onCreate(tpl.key, picked.map((p) => p.id))} icon="auto_awesome">
                {t('Create video flow', 'បង្កើត Video Flow')}
              </Button>
            </div>
          </div>
        ) : undefined
      }
    >
      {step === 1 ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {categories.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCategory(c)}
                className={cx('rounded-full px-3 py-1 text-xs font-bold', category === c ? 'bg-indigo-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200')}
              >
                {c === 'ALL' ? t('All', 'ទាំងអស់') : c}
              </button>
            ))}
            <span className="mx-1 h-5 w-px bg-slate-200" />
            {(['ALL', 'TIKTOK', 'FACEBOOK_PAGE', 'TELEGRAM_CHANNEL'] as const).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setPlatform(p)}
                className={cx('rounded-full px-3 py-1 text-xs font-bold', platform === p ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200')}
              >
                {p === 'ALL' ? t('Any platform', 'គ្រប់វេទិកា') : PLATFORM_META[p].label}
              </button>
            ))}
          </div>
          <div className="grid max-h-[60vh] gap-2.5 overflow-y-auto pr-1 sm:grid-cols-2">
            {shown.map((x) => (
              <button
                key={x.key}
                type="button"
                onClick={() => {
                  setKey(x.key);
                  setPicked([]);
                  setStep(2);
                }}
                className="flex gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 text-left transition hover:border-indigo-400 hover:bg-indigo-50/40"
              >
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white">
                  <Icon name={x.icon} className="text-[22px]" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-bold text-slate-900">{km ? x.nameKm : x.name}</span>
                    <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">{x.aspectRatio}</span>
                  </span>
                  <span className="mt-0.5 line-clamp-2 block text-xs text-slate-500">{km ? x.descriptionKm : x.description}</span>
                  <span className="mt-2 flex items-center justify-between">
                    <PlatformIcons platforms={x.platforms} />
                    <span className="text-[11px] font-semibold text-indigo-600">
                      {x.productSlots === 1 ? t('1 product', 'ទំនិញ ១') : t(`${x.productSlots} products`, `ទំនិញ ${x.productSlots}`)}
                    </span>
                  </span>
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : tpl ? (
        <div className="space-y-3">
          <div className="flex items-center gap-3 rounded-2xl bg-indigo-50 p-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white">
              <Icon name={tpl.icon} className="text-[20px]" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-bold text-indigo-950">{km ? tpl.nameKm : tpl.name}</div>
              <div className="text-xs text-indigo-900/70">
                {t('Pick in order: ', 'ជ្រើសតាមលំដាប់៖ ')}
                {tpl.productSlotLabels.map((l, i) => (
                  <span key={l} className={cx('font-semibold', picked[i] ? 'text-emerald-700' : '')}>
                    {i > 0 ? ' · ' : ''}
                    {i + 1}. {picked[i] ? picked[i].name : l}
                  </span>
                ))}
              </div>
            </div>
            <PlatformIcons platforms={tpl.platforms} />
          </div>
          {picked.some((p) => !p.imageUrl) && (
            <p className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-900">
              {t(
                'A product without a photo still works (its name and price go into the prompt), but upload a photo in its node for a much better video.',
                'ទំនិញគ្មានរូបនៅតែប្រើបាន (ឈ្មោះ និងតម្លៃនៅក្នុង Prompt) ប៉ុន្តែផ្ទុករូបក្នុង Node ដើម្បីបានវីដេអូល្អជាងនេះ។',
              )}
            </p>
          )}
          <ProductGrid picked={picked} max={tpl.productSlots} onToggle={toggle} />
        </div>
      ) : null}
    </Modal>
  );
}

// ───────────────────────── Post to social ─────────────────────────

interface Channel {
  id: string;
  platform: SocialTarget;
  pageName: string;
  publishMode: 'API' | 'ASSISTED';
  status: string;
}

interface PostResult {
  id: string;
  status: string;
  errorLog: string | null;
  externalPostUrl: string | null;
  orderLink: string | null;
  socialAccount: { platform: string; pageName: string; publishMode: string };
}

const STATUS_TEXT: Record<string, [string, string, string]> = {
  PUBLISHED: ['Posted', 'បានបង្ហោះ', 'bg-emerald-100 text-emerald-800'],
  SCHEDULED: ['Scheduled', 'បានកំណត់ពេល', 'bg-sky-100 text-sky-800'],
  PROCESSING: ['TikTok is processing', 'TikTok កំពុងដំណើរការ', 'bg-sky-100 text-sky-800'],
  READY_TO_POST: ['Ready: finish in the TikTok app', 'រួចរាល់៖ បញ្ចប់ក្នុង TikTok', 'bg-amber-100 text-amber-900'],
  PUBLISHING: ['Posting…', 'កំពុងបង្ហោះ…', 'bg-slate-100 text-slate-700'],
  FAILED: ['Failed', 'បរាជ័យ', 'bg-rose-100 text-rose-800'],
};

export function PostVideoModal({
  open,
  onClose,
  videoUrl,
  products,
  campaignName,
}: {
  open: boolean;
  onClose: () => void;
  videoUrl: string | null;
  products: StockProduct[];
  campaignName: string;
}) {
  const { t, lang } = useI18n();
  const km = lang === 'km';
  const qc = useQueryClient();
  const company = useActiveCompany();
  const channelsQ = useQuery({
    queryKey: ['social-channels', company?.id],
    queryFn: () => api<{ items: Channel[] }>('/commerce/social/channels'),
    enabled: open,
  });
  const channels = (channelsQ.data?.items ?? []).filter((c) => c.status === 'CONNECTED');
  const [targets, setTargets] = useState<string[]>([]);
  const [captions, setCaptions] = useState<Record<string, string>>({});
  const [tab, setTab] = useState<SocialTarget>('FACEBOOK_PAGE');
  const [capLang, setCapLang] = useState<'km' | 'en' | 'both'>('both');
  const [scheduleAt, setScheduleAt] = useState('');
  const [results, setResults] = useState<PostResult[] | null>(null);
  const productIds = products.map((p) => p.id);

  const platforms = [...new Set(channels.filter((c) => targets.includes(c.id)).map((c) => c.platform))];

  useEffect(() => {
    if (open && channels.length && !targets.length) setTargets(channels.map((c) => c.id));
  }, [open, channels.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (platforms.length && !platforms.includes(tab)) setTab(platforms[0]);
  }, [platforms.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps

  const aiMut = useMutation({
    mutationFn: () =>
      api<{ captions: Record<string, string>; source: 'AI' | 'TEMPLATE' }>('/commerce/social/ai-captions', {
        method: 'POST',
        body: { productIds, lang: capLang, platforms: ['TELEGRAM_CHANNEL', 'FACEBOOK_PAGE', 'TIKTOK'], note: 'This post is a short promo video of the product.' },
      }),
    onSuccess: (r) => {
      setCaptions(r.captions);
      toast.success(r.source === 'AI' ? t('Captions written for each platform', 'បានសរសេរ caption សម្រាប់វេទិកានីមួយៗ') : t('AI offline: used a ready caption', 'AI បិទ៖ ប្រើ caption គំរូ'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  useEffect(() => {
    if (!open) return;
    setResults(null);
    setScheduleAt('');
    setCaptions({});
    // Write captions from the linked products each time the window opens.
    if (productIds.length) aiMut.mutate();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const postMut = useMutation({
    mutationFn: () =>
      api<{ posts: PostResult[] }>('/commerce/social/campaigns', {
        method: 'POST',
        body: {
          name: campaignName.slice(0, 120),
          accountIds: targets,
          caption: captions[platforms[0]] || Object.values(captions).find(Boolean) || '',
          captions: Object.fromEntries(Object.entries(captions).filter(([p, v]) => v.trim() && platforms.includes(p as SocialTarget))),
          imageUrls: [],
          videoUrl,
          productIds,
          scheduledAt: scheduleAt ? new Date(scheduleAt).toISOString() : null,
          publishNow: !scheduleAt,
        },
      }),
    onSuccess: (r) => {
      setResults(r.posts);
      void qc.invalidateQueries({ queryKey: ['video-flow', 'list'] });
      void qc.invalidateQueries({ queryKey: ['social-campaigns'] });
      const failed = r.posts.filter((p) => p.status === 'FAILED').length;
      if (failed) toast.error(t(`${failed} channel(s) failed — see below`, `${failed} ឆានែលបរាជ័យ — មើលខាងក្រោម`));
      else toast.success(scheduleAt ? t('Scheduled', 'បានកំណត់ពេល') : t('Sent to your channels', 'បានផ្ញើទៅឆានែល'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const captionMissing = platforms.some((p) => !(captions[p] ?? '').trim());
  const ready = Boolean(videoUrl) && targets.length > 0 && !captionMissing;

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={t('Post this video to social media', 'បង្ហោះវីដេអូនេះទៅបណ្តាញសង្គម')}
      footer={
        results ? (
          <div className="flex w-full justify-between">
            <Link to="/app/social" className="text-xs font-bold text-indigo-600 hover:underline">
              {t('Open Social Selling to see all posts', 'បើក Social Selling មើលការបង្ហោះទាំងអស់')} →
            </Link>
            <Button onClick={onClose}>{t('Done', 'រួចរាល់')}</Button>
          </div>
        ) : (
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-xs text-slate-600">
              <Icon name="schedule" className="text-[16px]" />
              <input type="datetime-local" value={scheduleAt} onChange={(e) => setScheduleAt(e.target.value)} className="h-9 rounded-lg border border-slate-200 px-2 text-xs" />
              {scheduleAt && (
                <button type="button" className="text-slate-400 hover:text-rose-500" onClick={() => setScheduleAt('')}>
                  ×
                </button>
              )}
            </label>
            <Button loading={postMut.isPending} disabled={!ready} onClick={() => postMut.mutate()} icon={scheduleAt ? 'event' : 'send'}>
              {scheduleAt ? t('Schedule post', 'កំណត់ពេលបង្ហោះ') : t(`Post now to ${targets.length} channel(s)`, `បង្ហោះឥឡូវ ទៅ ${targets.length} ឆានែល`)}
            </Button>
          </div>
        )
      }
    >
      {results ? (
        <div className="space-y-2">
          {results.map((p) => {
            const st = STATUS_TEXT[p.status] ?? [p.status, p.status, 'bg-slate-100 text-slate-700'];
            return (
              <div key={p.id} className="flex items-center gap-3 rounded-xl border border-slate-200 p-3">
                <PlatformBadge platform={p.socialAccount.platform} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-bold text-slate-900">{p.socialAccount.pageName}</div>
                  {p.errorLog && <div className="text-xs text-rose-600">{p.errorLog}</div>}
                  {p.status === 'READY_TO_POST' && (
                    <div className="text-xs text-amber-800">
                      {t('TikTok needs the last step in its app: open Social Selling to download the video and caption.', 'TikTok ត្រូវការជំហានចុងក្រោយក្នុងកម្មវិធី៖ បើក Social Selling ដើម្បីទាញយកវីដេអូ និង caption។')}
                    </div>
                  )}
                </div>
                <span className={cx('rounded-full px-2.5 py-1 text-[11px] font-bold', st[2])}>{km ? st[1] : st[0]}</span>
                {p.externalPostUrl && (
                  <a href={p.externalPostUrl} target="_blank" rel="noreferrer" className="text-indigo-600 hover:text-indigo-800" title={t('Open post', 'បើកការបង្ហោះ')}>
                    <Icon name="open_in_new" className="text-[18px]" />
                  </a>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="grid gap-4 md:grid-cols-[220px_1fr]">
          <div className="space-y-3">
            {videoUrl ? (
              <video src={videoUrl} controls className="aspect-[9/16] max-h-[340px] w-full rounded-xl bg-black object-contain" />
            ) : (
              <div className="rounded-xl bg-slate-100 p-6 text-center text-xs text-slate-500">{t('Generate the video first.', 'បង្កើតវីដេអូជាមុនសិន។')}</div>
            )}
            {products.length > 0 ? (
              <div className="space-y-1.5">
                <div className="text-[11px] font-bold uppercase text-slate-400">{t('Order link for', 'តំណបញ្ជាទិញសម្រាប់')}</div>
                {products.map((p) => (
                  <div key={p.id} className="flex items-center gap-2 rounded-lg bg-slate-50 p-1.5">
                    {p.imageUrl ? <img src={p.imageUrl} alt="" className="h-8 w-8 rounded object-cover" /> : <Icon name="inventory_2" className="text-[20px] text-slate-400" />}
                    <div className="min-w-0 text-xs">
                      <div className="truncate font-semibold">{p.name}</div>
                      <div className="text-slate-500">{money(p.sellingPrice - p.discountAmount, p.currency)}</div>
                    </div>
                  </div>
                ))}
                <p className="text-[11px] text-slate-500">{t('Each post gets its own tracked link, so you see which channel sells.', 'ការបង្ហោះនីមួយៗមានតំណតាមដាន ដើម្បីដឹងឆានែលណាលក់ដាច់។')}</p>
              </div>
            ) : (
              <p className="rounded-lg bg-amber-50 p-2 text-[11px] text-amber-900">
                {t('No product linked: the post has no order link. Link a product in the studio header for captions and an order link.', 'មិនទាន់ភ្ជាប់ទំនិញ៖ គ្មានតំណបញ្ជាទិញ។ ភ្ជាប់ទំនិញនៅខាងលើដើម្បីបាន caption និងតំណ។')}
              </p>
            )}
          </div>

          <div className="space-y-3">
            <div>
              <div className="mb-1.5 text-xs font-bold text-slate-700">{t('1. Channels', '១. ឆានែល')}</div>
              {channelsQ.isLoading ? (
                <div className="text-xs text-slate-400">{t('Loading…', 'កំពុងផ្ទុក…')}</div>
              ) : channels.length === 0 ? (
                <div className="rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
                  {t('No channel connected yet.', 'មិនទាន់ភ្ជាប់ឆានែល។')}{' '}
                  <Link to="/app/social" className="font-bold text-indigo-600 hover:underline">
                    {t('Connect Facebook, Telegram or TikTok', 'ភ្ជាប់ Facebook, Telegram ឬ TikTok')} →
                  </Link>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {channels.map((c) => {
                    const on = targets.includes(c.id);
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => setTargets((l) => (on ? l.filter((x) => x !== c.id) : [...l, c.id]))}
                        className={cx(
                          'flex items-center gap-2 rounded-xl border px-2.5 py-1.5 text-xs font-semibold transition',
                          on ? 'border-indigo-500 bg-indigo-50 text-indigo-900' : 'border-slate-200 text-slate-500 hover:border-slate-300',
                        )}
                      >
                        <PlatformBadge platform={c.platform} small />
                        <span className="max-w-[140px] truncate">{c.pageName}</span>
                        {c.platform === 'TIKTOK' && c.publishMode === 'ASSISTED' && <span className="text-[10px] text-amber-700">{t('assisted', 'ជំនួយ')}</span>}
                        <Icon name={on ? 'check_circle' : 'radio_button_unchecked'} className={cx('text-[16px]', on ? 'text-indigo-600' : 'text-slate-300')} />
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div>
              <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-slate-700">{t('2. Caption for each platform', '២. Caption សម្រាប់វេទិកានីមួយៗ')}</span>
                <span className="flex items-center gap-1.5">
                  <select value={capLang} onChange={(e) => setCapLang(e.target.value as 'km' | 'en' | 'both')} className="h-8 rounded-lg border border-slate-200 px-2 text-xs">
                    <option value="both">ខ្មែរ + English</option>
                    <option value="km">ខ្មែរ</option>
                    <option value="en">English</option>
                  </select>
                  <Button size="sm" variant="secondary" icon="auto_awesome" loading={aiMut.isPending} disabled={!productIds.length} onClick={() => aiMut.mutate()}>
                    {t('Write with AI', 'សរសេរដោយ AI')}
                  </Button>
                </span>
              </div>
              {platforms.length > 0 && (
                <>
                  <div className="mb-1.5 flex gap-1">
                    {platforms.map((p) => (
                      <button
                        key={p}
                        type="button"
                        onClick={() => setTab(p)}
                        className={cx(
                          'flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-bold',
                          tab === p ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600',
                        )}
                      >
                        {PLATFORM_META[p].label}
                        {!(captions[p] ?? '').trim() && <span className="h-1.5 w-1.5 rounded-full bg-rose-500" />}
                      </button>
                    ))}
                  </div>
                  <textarea
                    rows={8}
                    value={captions[tab] ?? ''}
                    onChange={(e) => setCaptions((c) => ({ ...c, [tab]: e.target.value }))}
                    placeholder={aiMut.isPending ? t('Writing…', 'កំពុងសរសេរ…') : t('Write the caption…', 'សរសេរ caption…')}
                    className="w-full rounded-xl border border-slate-200 p-3 text-sm leading-relaxed focus:border-indigo-400 focus:outline-none"
                  />
                  <div className="flex justify-between text-[11px] text-slate-500">
                    <span>{t('The order link is added automatically.', 'តំណបញ្ជាទិញនឹងបន្ថែមដោយស្វ័យប្រវត្តិ។')}</span>
                    <span>{(captions[tab] ?? '').length}</span>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}

// ───────────────────────── Save a generated image as a product photo ─────────────────────────

export function SavePhotoModal({
  open,
  onClose,
  imageUrl,
  candidates,
  defaultProductId,
  saving,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  imageUrl: string | null;
  candidates: StockProduct[];
  defaultProductId: string | null;
  saving: boolean;
  onSave: (product: StockProduct, as: 'MAIN' | 'GALLERY') => void;
}) {
  const { t, km } = useI18n();
  const [chosen, setChosen] = useState<StockProduct | null>(null);
  const [as, setAs] = useState<'MAIN' | 'GALLERY'>('MAIN');
  const [browse, setBrowse] = useState(false);

  useEffect(() => {
    if (!open) return;
    const first = candidates.find((p) => p.id === defaultProductId) ?? candidates[0] ?? null;
    setChosen(first);
    // A product with no photo gets it as the main photo; one that has a photo keeps it unless the owner says so.
    setAs(first && first.imageUrl ? 'GALLERY' : 'MAIN');
    setBrowse(candidates.length === 0);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = chosen && !candidates.some((c) => c.id === chosen.id) ? [chosen, ...candidates] : candidates;

  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title={t('Save as product photo', 'រក្សាទុកជារូបទំនិញ')}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <span className="text-xs text-slate-500">
            {chosen ? t(`Shown in POS, the online shop, labels and AI chat for ${chosen.name}.`, `បង្ហាញក្នុង POS ហាងអនឡាញ ស្លាក និង AI សម្រាប់ ${chosen.name}។`) : ''}
          </span>
          <Button loading={saving} disabled={!chosen} icon="add_photo_alternate" onClick={() => chosen && onSave(chosen, as)}>
            {t('Save photo', 'រក្សាទុករូប')}
          </Button>
        </div>
      }
    >
      <div className="grid gap-4 md:grid-cols-[200px_1fr]">
        {imageUrl && <img src={imageUrl} alt="" className="max-h-[320px] w-full rounded-xl bg-slate-100 object-contain" />}
        <div className="space-y-3">
          <div className="text-xs font-bold text-slate-700">{t('1. Which product?', '១. ទំនិញណា?')}</div>
          {list.length > 0 && (
            <div className="space-y-1.5">
              {list.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setChosen(p);
                    setAs(p.imageUrl ? 'GALLERY' : 'MAIN');
                  }}
                  className={cx(
                    'flex w-full items-center gap-2.5 rounded-xl border p-2 text-left',
                    chosen?.id === p.id ? 'border-indigo-500 bg-indigo-50 ring-2 ring-indigo-500/20' : 'border-slate-200 hover:border-slate-300',
                  )}
                >
                  {p.imageUrl ? (
                    <img src={p.imageUrl} alt="" className="h-10 w-10 rounded-lg object-cover" />
                  ) : (
                    <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-slate-400">
                      <Icon name="hide_image" className="text-[18px]" />
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-bold text-slate-900">{km && p.nameKm ? p.nameKm : p.name}</span>
                    <span className={cx('text-[11px]', p.imageUrl ? 'text-slate-500' : 'font-semibold text-amber-700')}>
                      {p.imageUrl ? t('Has a photo', 'មានរូបរួចហើយ') : t('No photo yet', 'មិនទាន់មានរូប')} · SKU {p.sku}
                    </span>
                  </span>
                  <Icon name={chosen?.id === p.id ? 'radio_button_checked' : 'radio_button_unchecked'} className={cx('text-[18px]', chosen?.id === p.id ? 'text-indigo-600' : 'text-slate-300')} />
                </button>
              ))}
            </div>
          )}
          {browse ? (
            <ProductGrid
              picked={chosen ? [chosen] : []}
              max={1}
              onToggle={(p) => {
                setChosen(p);
                setAs(p.imageUrl ? 'GALLERY' : 'MAIN');
                setBrowse(false);
              }}
            />
          ) : (
            <button type="button" onClick={() => setBrowse(true)} className="text-xs font-bold text-indigo-600 hover:underline">
              {t('Choose another product from stock…', 'ជ្រើសទំនិញផ្សេងពីស្តុក…')}
            </button>
          )}

          {chosen && (
            <>
              <div className="pt-1 text-xs font-bold text-slate-700">{t('2. How?', '២. របៀប?')}</div>
              <div className="grid gap-2 sm:grid-cols-2">
                {(
                  [
                    ['MAIN', 'star', t('Main photo', 'រូបមេ'), chosen.imageUrl ? t('Replaces the current main photo (it moves to the gallery).', 'ជំនួសរូបមេបច្ចុប្បន្ន (រូបចាស់ទៅវិចិត្រសាល)។') : t('This product has no photo yet.', 'ទំនិញនេះមិនទាន់មានរូប។')],
                    ['GALLERY', 'collections', t('Extra photo', 'រូបបន្ថែម'), t('Added to the gallery; the main photo stays.', 'បន្ថែមក្នុងវិចិត្រសាល រូបមេនៅដដែល។')],
                  ] as const
                ).map(([key, icon, label, hint]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setAs(key)}
                    className={cx('flex gap-2 rounded-xl border p-2.5 text-left', as === key ? 'border-indigo-500 bg-indigo-50' : 'border-slate-200 hover:border-slate-300')}
                  >
                    <Icon name={icon} className={cx('text-[20px]', as === key ? 'text-indigo-600' : 'text-slate-400')} />
                    <span>
                      <span className="block text-sm font-bold text-slate-900">{label}</span>
                      <span className="block text-[11px] text-slate-500">{hint}</span>
                    </span>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}
