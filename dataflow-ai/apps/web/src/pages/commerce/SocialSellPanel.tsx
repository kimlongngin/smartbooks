import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Icon, Modal } from '@/components/ui';
import { FacebookImageUploader } from '@/components/FacebookImageUploader';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtDateTime } from '@/lib/format';
import { toast } from '@/stores';

type Platform = 'TELEGRAM_CHANNEL' | 'FACEBOOK_PAGE' | 'TIKTOK';

interface Channel {
  id: string;
  platform: Platform;
  pageId: string;
  pageName: string;
  publishMode: 'API' | 'ASSISTED';
  status: string;
}

interface Post {
  id: string;
  caption: string;
  imageUrls: string[];
  videoUrl: string | null;
  status: string;
  errorLog: string | null;
  externalPostUrl: string | null;
  trackingCode: string | null;
  orderLink: string | null;
  campaignId: string | null;
  campaignName: string | null;
  clicks: number;
  scheduledAt: string | null;
  createdAt: string;
  socialAccount: { id: string; platform: string; pageName: string; pageId: string; publishMode: string };
  _count?: { orders: number };
}

interface Perf {
  days: number;
  best: string | null;
  channels: { platform: string; posts: number; published: number; clicks: number; orders: number; revenue: number; collected: number; conversionPct: number | null }[];
}

interface Product {
  id: string;
  sku: string;
  name: string;
  imageUrl: string | null;
  sellingPrice: number;
}

export const PLATFORM_META: Record<string, { label: string; icon: string; color: string; ring: string }> = {
  TELEGRAM_CHANNEL: { label: 'Telegram', icon: 'send', color: 'bg-[#229ED9] text-white', ring: 'ring-[#229ED9]/30' },
  FACEBOOK_PAGE: { label: 'Facebook', icon: 'thumb_up', color: 'bg-[#1877F2] text-white', ring: 'ring-[#1877F2]/30' },
  TIKTOK: { label: 'TikTok', icon: 'music_note', color: 'bg-black text-white', ring: 'ring-black/20' },
  INSTAGRAM: { label: 'Instagram', icon: 'photo_camera', color: 'bg-pink-600 text-white', ring: 'ring-pink-200' },
};

const STATUS_META: Record<string, { en: string; km: string; tone: string }> = {
  PUBLISHED: { en: 'Posted', km: 'បានបង្ហោះ', tone: 'bg-emerald-100 text-emerald-800' },
  READY_TO_POST: { en: 'Ready — post in TikTok app', km: 'រួចរាល់ — បង្ហោះក្នុង TikTok', tone: 'bg-amber-100 text-amber-900' },
  PROCESSING: { en: 'TikTok processing', km: 'TikTok កំពុងដំណើរការ', tone: 'bg-sky-100 text-sky-800' },
  PUBLISHING: { en: 'Posting…', km: 'កំពុងបង្ហោះ…', tone: 'bg-sky-100 text-sky-800' },
  SCHEDULED: { en: 'Scheduled', km: 'កំណត់ពេល', tone: 'bg-indigo-100 text-indigo-800' },
  DRAFT: { en: 'Draft', km: 'ព្រាង', tone: 'bg-slate-100 text-slate-700' },
  FAILED: { en: 'Failed', km: 'បរាជ័យ', tone: 'bg-rose-100 text-rose-800' },
};

const money = (n: number) => `$${n.toFixed(2)}`;

export function PlatformBadge({ platform, small }: { platform: string; small?: boolean }) {
  const m = PLATFORM_META[platform] ?? { label: platform, icon: 'public', color: 'bg-slate-500 text-white' };
  return (
    <span className={cx('inline-flex items-center justify-center rounded-lg', m.color, small ? 'h-6 w-6' : 'h-8 w-8')}>
      <Icon name={m.icon} className={small ? 'text-[14px]' : 'text-[18px]'} />
    </span>
  );
}

async function copy(text: string, km: boolean) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(km ? 'បានចម្លង' : 'Copied');
  } catch {
    toast.error(km ? 'ចម្លងមិនបាន' : 'Could not copy');
  }
}

export function SocialSellPanel({ km, onOpenFacebookSetup }: { km: boolean; onOpenFacebookSetup: () => void }) {
  const qc = useQueryClient();
  const channelsQ = useQuery({ queryKey: ['social-channels'], queryFn: () => api<{ items: Channel[]; tiktok: { apiConfigured: boolean } }>('/commerce/social/channels') });
  const productsQ = useQuery({ queryKey: ['commerce-products-lite'], queryFn: () => api<{ items: Product[] }>('/commerce/products') });
  const videosQ = useQuery({
    queryKey: ['video-flow-finals'],
    queryFn: () => api<{ items: { id: string; name: string; finalVideoUrl: string | null }[] }>('/sales/video-flow/workflows').catch(() => ({ items: [] })),
  });
  const postsQ = useQuery({
    queryKey: ['social-campaigns'],
    queryFn: () => api<{ items: Post[] }>('/commerce/social/campaigns'),
    refetchInterval: (q) => (q.state.data?.items.some((p) => ['SCHEDULED', 'PUBLISHING', 'PROCESSING'].includes(p.status)) ? 15_000 : false),
  });
  const [days, setDays] = useState(30);
  const perfQ = useQuery({ queryKey: ['social-performance', days], queryFn: () => api<Perf>('/commerce/social/performance', { query: { days } }) });

  const channels = channelsQ.data?.items ?? [];
  const products = productsQ.data?.items ?? [];
  const videos = (videosQ.data?.items ?? []).filter((v) => v.finalVideoUrl);

  // ── Composer state
  const [picked, setPicked] = useState<string[]>([]);
  const [targets, setTargets] = useState<string[]>([]);
  const [caption, setCaption] = useState('');
  const [perPlatform, setPerPlatform] = useState<Partial<Record<Platform, string>>>({});
  const [captionTab, setCaptionTab] = useState<'ALL' | Platform>('ALL');
  const [lang, setLang] = useState<'km' | 'en' | 'both'>('both');
  const [images, setImages] = useState<string[]>([]);
  const [uploaderValue, setUploaderValue] = useState('');
  const [videoUrl, setVideoUrl] = useState('');
  const [campaignName, setCampaignName] = useState('');
  const [scheduleAt, setScheduleAt] = useState('');
  const [results, setResults] = useState<Post[] | null>(null);
  const [connect, setConnect] = useState<null | 'TELEGRAM' | 'TIKTOK'>(null);
  const [kit, setKit] = useState<Post | null>(null);

  // Tick every connected channel by default.
  useEffect(() => {
    if (channels.length && !targets.length) setTargets(channels.map((c) => c.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channels.length]);
  // A finished upload joins the photo list at once; a pasted URL waits for the "Add" button (the field changes per keystroke).
  const addImage = (u: string) => {
    if (u && !images.includes(u)) setImages((l) => [...l, u].slice(0, 10));
    setUploaderValue('');
  };
  useEffect(() => {
    if (/^\/api\/v1\/public\/commerce\/media\/[^/]+\/[^/]+$/.test(uploaderValue)) addImage(uploaderValue);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uploaderValue]);
  const pastedUrlOk = /^https?:\/\/\S+\.\S+/.test(uploaderValue);

  const selectedPlatforms = useMemo(() => Array.from(new Set(channels.filter((c) => targets.includes(c.id)).map((c) => c.platform))), [channels, targets]);
  const hasMedia = images.length > 0 || Boolean(videoUrl);
  const tiktokNeedsMedia = selectedPlatforms.includes('TIKTOK') && !hasMedia;

  const togglePick = (id: string) => {
    setPicked((l) => {
      const next = l.includes(id) ? l.filter((x) => x !== id) : [...l, id].slice(0, 10);
      // First product with a photo pre-fills the media.
      const p = products.find((x) => x.id === id);
      if (!l.includes(id) && p?.imageUrl && !images.length) setImages([p.imageUrl]);
      return next;
    });
  };

  const aiMut = useMutation({
    mutationFn: () =>
      api<{ captions: Partial<Record<Platform, string>>; source: 'AI' | 'TEMPLATE' }>('/commerce/social/ai-captions', {
        method: 'POST',
        body: { productIds: picked, lang, platforms: selectedPlatforms.length ? selectedPlatforms : ['TELEGRAM_CHANNEL', 'FACEBOOK_PAGE', 'TIKTOK'] },
      }),
    onSuccess: (r) => {
      const first = r.captions.FACEBOOK_PAGE ?? r.captions.TELEGRAM_CHANNEL ?? Object.values(r.captions)[0] ?? '';
      setCaption(first);
      setPerPlatform(r.captions);
      setCaptionTab(selectedPlatforms[0] ?? 'ALL');
      toast.success(r.source === 'AI' ? (km ? 'AI បានសរសេរ caption សម្រាប់ទំព័រនីមួយៗ' : 'AI wrote a caption for each channel') : km ? 'AI មិនដំណើរការ — ប្រើគំរូ' : 'AI model offline — used a template');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const postMut = useMutation({
    mutationFn: () =>
      api<{ campaignId: string; posts: Post[] }>('/commerce/social/campaigns', {
        method: 'POST',
        body: {
          name: campaignName || null,
          accountIds: targets,
          caption: caption || Object.values(perPlatform)[0] || '',
          captions: Object.fromEntries(Object.entries(perPlatform).filter(([p, v]) => v && selectedPlatforms.includes(p as Platform))),
          imageUrls: videoUrl ? [] : images,
          videoUrl: videoUrl || null,
          productIds: picked,
          scheduledAt: scheduleAt ? new Date(scheduleAt).toISOString() : null,
          publishNow: !scheduleAt,
        },
      }),
    onSuccess: (r) => {
      setResults(r.posts);
      void qc.invalidateQueries({ queryKey: ['social-campaigns'] });
      void qc.invalidateQueries({ queryKey: ['social-performance'] });
      const n = (st: string) => r.posts.filter((p) => p.status === st).length;
      const failed = n('FAILED');
      const done = n('PUBLISHED');
      const ready = n('READY_TO_POST');
      if (failed) toast.error(km ? `${failed} ទំព័របរាជ័យ — មើលខាងក្រោម` : `${failed} channel(s) failed — see below`);
      else if (scheduleAt) toast.success(km ? 'បានកំណត់ពេល' : 'Scheduled');
      else if (ready && !done) toast.success(km ? 'រួចរាល់ — បង្ហោះក្នុងកម្មវិធី TikTok' : 'Ready — finish posting in the TikTok app');
      else toast.success(km ? `បានបង្ហោះទៅ ${done} ទំព័រ${ready ? ' · TikTok រង់ចាំអ្នក' : ''}` : `Posted to ${done} channel(s)${ready ? ' · TikTok is waiting for you' : ''}`);
      const tt = r.posts.find((p) => p.status === 'READY_TO_POST');
      if (tt) setKit(tt);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const retryMut = useMutation({
    mutationFn: (id: string) => api<{ post: Post }>(`/commerce/social/posts/${id}/publish`, { method: 'POST', body: {} }),
    onSuccess: (r) => {
      setResults((l) => (l ? l.map((p) => (p.id === r.post.id ? r.post : p)) : l));
      void qc.invalidateQueries({ queryKey: ['social-campaigns'] });
      if (r.post.status === 'FAILED') toast.error(r.post.errorLog ?? 'Failed');
      else toast.success(km ? 'បានបង្ហោះ' : 'Posted');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const captionFor = (p: Platform | 'ALL') => (p === 'ALL' ? caption : perPlatform[p] ?? caption);
  const setCaptionFor = (p: Platform | 'ALL', v: string) => (p === 'ALL' ? setCaption(v) : setPerPlatform((m) => ({ ...m, [p]: v })));
  const canPost = targets.length > 0 && (caption.trim().length >= 2 || Object.values(perPlatform).some((v) => v && v.trim().length >= 2)) && !tiktokNeedsMedia;
  const perf = perfQ.data;
  const posts = postsQ.data?.items ?? [];

  return (
    <div className="space-y-5">
      {/* ── Channels */}
      <div className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold">{km ? 'ទំព័រលក់របស់អ្នក' : 'Your selling channels'}</h3>
            <p className="text-xs text-slate-500">{km ? 'បង្ហោះម្តង — ចេញទៅគ្រប់ទំព័រ។ តំណកម្មង់នីមួយៗតាមដានថាទំព័រណាលក់ដាច់។' : 'Post once — it goes out everywhere. Each post gets its own order link, so you see which channel sells.'}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setConnect('TELEGRAM')} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#229ED9] px-3 text-xs font-bold text-white">
              <Icon name="send" className="text-[15px]" /> {km ? 'ភ្ជាប់ Telegram' : 'Connect Telegram'}
            </button>
            <button type="button" onClick={onOpenFacebookSetup} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-[#1877F2] px-3 text-xs font-bold text-white">
              <Icon name="thumb_up" className="text-[15px]" /> {km ? 'ភ្ជាប់ Facebook' : 'Connect Facebook Page'}
            </button>
            <button type="button" onClick={() => setConnect('TIKTOK')} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-black px-3 text-xs font-bold text-white">
              <Icon name="music_note" className="text-[15px]" /> {km ? 'ភ្ជាប់ TikTok' : 'Connect TikTok'}
            </button>
          </div>
        </div>
        {channels.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 p-4 text-center text-xs text-slate-500">
            {km ? 'មិនទាន់ភ្ជាប់ទំព័រណាមួយទេ — ចាប់ផ្តើមជាមួយ Telegram (ឥតគិតថ្លៃ ៥ នាទី)។' : 'No channels yet — start with Telegram (free, about 5 minutes).'}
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
                  className={cx('flex items-center gap-2 rounded-2xl px-3 py-2 text-left text-xs ring-1 transition', on ? 'bg-white shadow-sm ring-2 ring-primary' : 'bg-slate-50 opacity-60 ring-slate-200')}
                >
                  <input type="checkbox" readOnly checked={on} className="h-4 w-4 accent-primary" />
                  <PlatformBadge platform={c.platform} small />
                  <span>
                    <span className="block font-bold">{c.pageName}</span>
                    <span className="block text-[10px] text-slate-500">
                      {PLATFORM_META[c.platform]?.label}
                      {c.platform === 'TIKTOK' && (c.publishMode === 'ASSISTED' ? (km ? ' · ជំនួយ' : ' · assisted') : ' · API')}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* ── Composer */}
        <div className="space-y-4 rounded-3xl bg-surface-container-lowest p-5 text-xs shadow-sm ring-1 ring-outline-variant/15 lg:col-span-7">
          <h3 className="text-sm font-bold">{km ? '១. ជ្រើសផលិតផល' : '1. Pick products'}</h3>
          <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
            {products.slice(0, 80).map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => togglePick(p.id)}
                className={cx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 ring-1', picked.includes(p.id) ? 'bg-primary text-white ring-primary' : 'bg-white ring-slate-200 hover:bg-slate-50')}
              >
                {p.imageUrl && <img src={p.imageUrl} alt="" className="h-5 w-5 rounded-full object-cover" />}
                {p.name} · {money(p.sellingPrice)}
              </button>
            ))}
            {!products.length && <span className="text-slate-500">{km ? 'មិនទាន់មានផលិតផល' : 'No products yet'}</span>}
          </div>
          {picked.length > 0 && (
            <p className="flex items-center gap-1 text-[11px] text-emerald-700">
              <Icon name="link" className="text-[14px]" />
              {km ? 'ការបង្ហោះនីមួយៗនឹងមានតំណកម្មង់ផ្ទាល់ខ្លួនទៅកាន់ផលិតផលដំបូង។' : 'Each post gets its own order link to the first product — customers order and pay there.'}
            </p>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold">{km ? '២. សរសេរ Caption' : '2. Caption'}</h3>
            <div className="flex items-center gap-1.5">
              <select value={lang} onChange={(e) => setLang(e.target.value as typeof lang)} className="h-8 rounded-lg bg-surface-container-low px-2">
                <option value="both">ខ្មែរ + English</option>
                <option value="km">ខ្មែរ</option>
                <option value="en">English</option>
              </select>
              <button
                type="button"
                disabled={!picked.length || aiMut.isPending}
                onClick={() => aiMut.mutate()}
                className="inline-flex h-8 items-center gap-1 rounded-lg bg-indigo-600 px-3 font-bold text-white disabled:opacity-50"
                title={!picked.length ? (km ? 'ជ្រើសផលិតផលជាមុន' : 'Pick a product first') : ''}
              >
                <Icon name="auto_awesome" className="text-[15px]" /> {aiMut.isPending ? (km ? 'កំពុងសរសេរ…' : 'Writing…') : km ? 'AI សរសេរ' : 'Write with AI'}
              </button>
            </div>
          </div>
          <div className="flex flex-wrap gap-1">
            {(['ALL', ...selectedPlatforms] as ('ALL' | Platform)[]).map((p) => (
              <button
                key={p}
                type="button"
                onClick={() => setCaptionTab(p)}
                className={cx('inline-flex h-7 items-center gap-1 rounded-full px-3 font-bold', captionTab === p ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700')}
              >
                {p === 'ALL' ? (km ? 'ដូចគ្នាទាំងអស់' : 'Same for all') : PLATFORM_META[p].label}
                {p !== 'ALL' && perPlatform[p] && <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />}
              </button>
            ))}
          </div>
          <textarea
            rows={7}
            value={captionFor(captionTab)}
            onChange={(e) => setCaptionFor(captionTab, e.target.value)}
            placeholder={km ? 'សរសេរការផ្សព្វផ្សាយ តម្លៃ… (តំណកម្មង់ត្រូវបន្ថែមដោយស្វ័យប្រវត្តិ)' : 'Promotion text, prices… (the order link is added automatically)'}
            className="w-full rounded-xl bg-surface-container-low p-3"
          />
          <div className="flex justify-between text-[10px] text-slate-500">
            <span>
              {captionTab === 'TIKTOK'
                ? km ? 'TikTok មិនអាចចុចតំណបានទេ — សរសេរ “តំណក្នុង Bio”' : 'TikTok captions can’t hold clickable links — say “link in bio”.'
                : captionTab === 'ALL' && Object.keys(perPlatform).length
                  ? km ? 'ទំព័រដែលមានចំណុចបៃតង ប្រើ caption ផ្ទាល់ខ្លួន' : 'Channels with a green dot use their own caption.'
                  : ''}
            </span>
            <span>{captionFor(captionTab).length} / {captionTab === 'TIKTOK' ? 2200 : 4000}</span>
          </div>

          <h3 className="text-sm font-bold">{km ? '៣. រូបភាព ឬវីដេអូ' : '3. Photos or video'}</h3>
          {images.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {images.map((u) => (
                <div key={u} className="relative">
                  <img src={u} alt="" className="h-16 w-16 rounded-lg object-cover ring-1 ring-slate-200" />
                  <button type="button" onClick={() => setImages((l) => l.filter((x) => x !== u))} className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-rose-600 text-white">
                    <Icon name="close" className="text-[12px]" />
                  </button>
                </div>
              ))}
            </div>
          )}
          {images.length < 10 && !videoUrl && (
            <>
              <FacebookImageUploader value={uploaderValue} onChange={setUploaderValue} km={km} label={km ? 'បន្ថែមរូបភាព' : 'Add a photo'} />
              {pastedUrlOk && (
                <button type="button" onClick={() => addImage(uploaderValue)} className="inline-flex h-8 items-center gap-1 rounded-lg bg-primary px-3 font-bold text-white">
                  <Icon name="add_photo_alternate" className="text-[15px]" /> {km ? 'បន្ថែមរូបនេះ' : 'Add this photo'}
                </button>
              )}
            </>
          )}
          <div>
            <label className="font-bold">{km ? 'ឬវីដេអូ (ល្អបំផុតសម្រាប់ TikTok)' : 'Or a video (best for TikTok)'}</label>
            <div className="mt-1 flex gap-2">
              <select value={videos.some((v) => v.finalVideoUrl === videoUrl) ? videoUrl : ''} onChange={(e) => setVideoUrl(e.target.value)} className="h-9 flex-1 rounded-xl bg-surface-container-low px-3">
                <option value="">{km ? '— គ្មានវីដេអូ —' : '— No video —'}</option>
                {videos.map((v) => (
                  <option key={v.id} value={v.finalVideoUrl!}>
                    🎬 {v.name} (AI Video Flow)
                  </option>
                ))}
              </select>
              <input value={videoUrl} onChange={(e) => setVideoUrl(e.target.value.trim())} placeholder="https://…mp4" className="h-9 flex-1 rounded-xl bg-surface-container-low px-3" />
            </div>
            {videoUrl && <p className="mt-1 text-[11px] text-slate-500">{km ? 'ពេលមានវីដេអូ រូបភាពនឹងមិនត្រូវបានផ្ញើទេ។' : 'With a video, photos are not sent.'}</p>}
          </div>

          <h3 className="text-sm font-bold">{km ? '៤. បង្ហោះ' : '4. Publish'}</h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input value={campaignName} onChange={(e) => setCampaignName(e.target.value)} placeholder={km ? 'ឈ្មោះយុទ្ធនាការ (ស្រេចចិត្ត)' : 'Campaign name (optional)'} className="h-9 rounded-xl bg-surface-container-low px-3" />
            <div className="flex items-center gap-1.5">
              <span className="shrink-0 font-bold">{km ? 'កំណត់ពេល' : 'Schedule'}</span>
              <input type="datetime-local" value={scheduleAt} onChange={(e) => setScheduleAt(e.target.value)} className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
              {scheduleAt && (
                <button
                  type="button"
                  onClick={() => setScheduleAt('')}
                  title={km ? 'លុបពេលកំណត់ដើម្បីបង្ហោះភ្លាម' : 'Clear schedule to post immediately'}
                  className="h-9 shrink-0 rounded-xl border border-slate-200 bg-white px-2.5 text-[11px] font-bold text-slate-600 hover:bg-slate-100"
                >
                  {km ? 'បង្ហោះភ្លាម' : 'Clear'}
                </button>
              )}
            </div>
          </div>
          {tiktokNeedsMedia && <p className="rounded-lg bg-amber-50 px-3 py-2 text-amber-900">{km ? 'TikTok ត្រូវការវីដេអូ ឬរូបភាព។' : 'TikTok needs a video or photos — add media or untick TikTok.'}</p>}
          <button
            type="button"
            disabled={!canPost || postMut.isPending}
            onClick={() => postMut.mutate()}
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-[#229ED9] via-[#1877F2] to-black text-sm font-bold text-white shadow disabled:opacity-50"
          >
            <Icon name={scheduleAt ? 'schedule_send' : 'rocket_launch'} className="text-[20px]" />
            {postMut.isPending
              ? km ? 'កំពុងបង្ហោះ…' : 'Posting…'
              : scheduleAt
                ? km ? `កំណត់ពេលទៅ ${targets.length} ទំព័រ` : `Schedule to ${targets.length} channel(s)`
                : km ? `បង្ហោះទៅ ${targets.length} ទំព័រ` : `Post to ${targets.length} channel(s)`}
          </button>

          {results && (
            <div className="space-y-2 rounded-2xl bg-slate-50 p-3">
              <div className="font-bold">{km ? 'លទ្ធផល' : 'Result per channel'}</div>
              {results.map((p) => (
                <ResultRow key={p.id} p={p} km={km} onRetry={() => retryMut.mutate(p.id)} retrying={retryMut.isPending} onKit={() => setKit(p)} />
              ))}
            </div>
          )}
        </div>

        {/* ── Performance */}
        <div className="space-y-4 lg:col-span-5">
          <div className="rounded-3xl bg-surface-container-lowest p-5 text-xs shadow-sm ring-1 ring-outline-variant/15">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-sm font-bold">{km ? 'ទំព័រណាលក់ដាច់?' : 'Which channel sells?'}</h3>
              <select value={days} onChange={(e) => setDays(Number(e.target.value))} className="h-8 rounded-lg bg-surface-container-low px-2">
                <option value={7}>7 {km ? 'ថ្ងៃ' : 'days'}</option>
                <option value={30}>30 {km ? 'ថ្ងៃ' : 'days'}</option>
                <option value={90}>90 {km ? 'ថ្ងៃ' : 'days'}</option>
              </select>
            </div>
            {!perf?.channels.length ? (
              <p className="text-slate-500">{km ? 'បង្ហោះជាមុនសិន — ការចុច និងការកម្មង់នឹងបង្ហាញនៅទីនេះ។' : 'Post something first — clicks and orders will show here.'}</p>
            ) : (
              <table className="w-full">
                <thead>
                  <tr className="text-left text-[10px] uppercase text-slate-500">
                    <th className="pb-1">{km ? 'ទំព័រ' : 'Channel'}</th>
                    <th className="pb-1 text-right">{km ? 'ចុច' : 'Clicks'}</th>
                    <th className="pb-1 text-right">{km ? 'កម្មង់' : 'Orders'}</th>
                    <th className="pb-1 text-right">{km ? 'លក់បាន' : 'Sales'}</th>
                    <th className="pb-1 text-right">%</th>
                  </tr>
                </thead>
                <tbody>
                  {perf.channels.map((c) => (
                    <tr key={c.platform} className={cx('border-t border-slate-100', perf.best === c.platform && 'bg-emerald-50')}>
                      <td className="py-1.5">
                        <span className="inline-flex items-center gap-1.5 font-bold">
                          <PlatformBadge platform={c.platform} small /> {PLATFORM_META[c.platform]?.label ?? c.platform}
                          {perf.best === c.platform && <Icon name="emoji_events" className="text-[14px] text-amber-500" />}
                        </span>
                        <span className="block pl-7 text-[10px] text-slate-500">
                          {c.published}/{c.posts} {km ? 'បង្ហោះ' : 'posted'}
                        </span>
                      </td>
                      <td className="text-right font-mono">{c.clicks}</td>
                      <td className="text-right font-mono">{c.orders}</td>
                      <td className="text-right font-mono">{money(c.revenue)}</td>
                      <td className="text-right font-mono">{c.conversionPct ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="mt-2 text-[10px] text-slate-500">{km ? '% = កម្មង់ ÷ ចុចតំណ' : '% = orders ÷ link clicks'}</p>
          </div>

          <div className="rounded-3xl bg-surface-container-lowest p-5 text-xs shadow-sm ring-1 ring-outline-variant/15">
            <h3 className="mb-2 text-sm font-bold">{km ? 'ការបង្ហោះថ្មីៗ' : 'Recent posts'}</h3>
            <div className="max-h-[420px] space-y-2 overflow-y-auto">
              {posts.slice(0, 40).map((p) => (
                <ResultRow key={p.id} p={p} km={km} onRetry={() => retryMut.mutate(p.id)} retrying={retryMut.isPending} onKit={() => setKit(p)} showStats />
              ))}
              {!posts.length && <p className="text-slate-500">{km ? 'មិនទាន់មាន' : 'Nothing yet'}</p>}
            </div>
          </div>
        </div>
      </div>

      <ConnectTelegramModal open={connect === 'TELEGRAM'} onClose={() => setConnect(null)} km={km} />
      <ConnectTiktokModal open={connect === 'TIKTOK'} onClose={() => setConnect(null)} km={km} apiConfigured={channelsQ.data?.tiktok.apiConfigured ?? false} />
      {kit && <TiktokKitModal post={kit} km={km} onClose={() => setKit(null)} onDone={(p) => setResults((l) => (l ? l.map((x) => (x.id === p.id ? p : x)) : l))} />}
    </div>
  );
}

function ResultRow({ p, km, onRetry, retrying, onKit, showStats }: { p: Post; km: boolean; onRetry: () => void; retrying: boolean; onKit: () => void; showStats?: boolean }) {
  const st = STATUS_META[p.status] ?? { en: p.status, km: p.status, tone: 'bg-slate-100 text-slate-700' };
  return (
    <div className="flex items-start gap-2 rounded-xl bg-white p-2 ring-1 ring-slate-100">
      <PlatformBadge platform={p.socialAccount.platform} small />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-bold">{p.socialAccount.pageName}</span>
          <span className={cx('rounded-full px-2 py-0.5 text-[10px] font-bold', st.tone)}>{km ? st.km : st.en}</span>
          {p.campaignName && <span className="text-[10px] text-slate-500">· {p.campaignName}</span>}
        </div>
        <div className="truncate text-[11px] text-slate-600">{p.caption}</div>
        {p.status === 'FAILED' && p.errorLog && <div className="mt-0.5 text-[11px] text-rose-700">{p.errorLog}</div>}
        {p.status === 'SCHEDULED' && p.scheduledAt && <div className="text-[10px] text-indigo-700">{fmtDateTime(p.scheduledAt)}</div>}
        {showStats && (
          <div className="mt-0.5 text-[10px] text-slate-500">
            {fmtDateTime(p.createdAt)} · {p.clicks} {km ? 'ចុច' : 'clicks'} · {p._count?.orders ?? 0} {km ? 'កម្មង់' : 'orders'}
          </div>
        )}
      </div>
      <div className="flex shrink-0 gap-1">
        {p.externalPostUrl && (
          <a href={p.externalPostUrl} target="_blank" rel="noreferrer" className="inline-flex h-7 items-center rounded-lg bg-slate-100 px-2 text-[11px] font-bold hover:bg-slate-200" title={km ? 'បើក' : 'Open'}>
            <Icon name="open_in_new" className="text-[14px]" />
          </a>
        )}
        {p.orderLink && (
          <button type="button" onClick={() => void copy(p.orderLink!, km)} className="inline-flex h-7 items-center rounded-lg bg-slate-100 px-2 hover:bg-slate-200" title={km ? 'ចម្លងតំណកម្មង់' : 'Copy order link'}>
            <Icon name="link" className="text-[14px]" />
          </button>
        )}
        {p.status === 'READY_TO_POST' && (
          <button type="button" onClick={onKit} className="inline-flex h-7 items-center gap-1 rounded-lg bg-black px-2 text-[11px] font-bold text-white">
            <Icon name="music_note" className="text-[14px]" /> {km ? 'បង្ហោះ' : 'Post'}
          </button>
        )}
        {(p.status === 'FAILED' || p.status === 'DRAFT' || p.status === 'SCHEDULED') && (
          <button type="button" disabled={retrying} onClick={onRetry} className="inline-flex h-7 items-center gap-1 rounded-lg bg-primary px-2.5 text-[11px] font-bold text-white disabled:opacity-50">
            <Icon name={p.status === 'SCHEDULED' ? 'rocket_launch' : 'refresh'} className="text-[14px]" />
            {p.status === 'SCHEDULED' ? (km ? 'បង្ហោះឥឡូវ' : 'Post Now') : km ? 'ម្តងទៀត' : 'Retry'}
          </button>
        )}
      </div>
    </div>
  );
}

function ConnectTelegramModal({ open, onClose, km }: { open: boolean; onClose: () => void; km: boolean }) {
  const qc = useQueryClient();
  const [botToken, setBotToken] = useState('');
  const [chat, setChat] = useState('');
  const mut = useMutation({
    mutationFn: () => api<{ account: Channel; bot: string }>('/commerce/social/channels/telegram', { method: 'POST', body: { botToken, chat } }),
    onSuccess: (r) => {
      toast.success(km ? `បានភ្ជាប់ ${r.account.pageName}` : `Connected ${r.account.pageName} via ${r.bot}`);
      setBotToken('');
      setChat('');
      void qc.invalidateQueries({ queryKey: ['social-channels'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={km ? 'ភ្ជាប់ឆានែល Telegram' : 'Connect a Telegram channel'}
      footer={
        <button type="button" disabled={mut.isPending || !botToken || !chat} onClick={() => mut.mutate()} className="h-10 rounded-xl bg-[#229ED9] px-5 text-sm font-bold text-white disabled:opacity-50">
          {mut.isPending ? (km ? 'កំពុងពិនិត្យ…' : 'Checking…') : km ? 'ភ្ជាប់' : 'Connect'}
        </button>
      }
    >
      <ol className="mb-4 list-decimal space-y-1.5 pl-5 text-xs text-slate-700">
        <li>{km ? 'នៅ Telegram បើក @BotFather → ផ្ញើ /newbot → ដាក់ឈ្មោះ → ចម្លង token។' : 'In Telegram open @BotFather → send /newbot → give it a name → copy the token.'}</li>
        <li>{km ? 'បើកឆានែលរបស់អ្នក → Administrators → Add admin → ជ្រើស bot → បើក “Post messages”។' : 'Open your channel → Administrators → Add admin → pick the bot → allow “Post messages”.'}</li>
        <li>{km ? 'បិទភ្ជាប់ token និងឈ្មោះឆានែល (@myshop ឬ t.me/myshop) ខាងក្រោម។' : 'Paste the token and the channel (@myshop or t.me/myshop) below.'}</li>
      </ol>
      <div className="space-y-3 text-xs">
        <label className="block">
          <span className="font-bold">Bot token</span>
          <input value={botToken} onChange={(e) => setBotToken(e.target.value.trim())} type="password" autoComplete="off" placeholder="123456789:AA…" className="mt-1 h-10 w-full rounded-xl bg-surface-container-low px-3 font-mono" />
        </label>
        <label className="block">
          <span className="font-bold">{km ? 'ឆានែល ឬក្រុម' : 'Channel or group'}</span>
          <input value={chat} onChange={(e) => setChat(e.target.value.trim())} placeholder="@myshop" className="mt-1 h-10 w-full rounded-xl bg-surface-container-low px-3" />
        </label>
        <p className="text-[11px] text-slate-500">{km ? 'Token ត្រូវបានអ៊ិនគ្រីប និងមិនបង្ហាញម្តងទៀតទេ។' : 'The token is stored encrypted and never shown again.'}</p>
      </div>
    </Modal>
  );
}

function ConnectTiktokModal({ open, onClose, km, apiConfigured }: { open: boolean; onClose: () => void; km: boolean; apiConfigured: boolean }) {
  const qc = useQueryClient();
  const [username, setUsername] = useState('');
  const mut = useMutation({
    mutationFn: () => api<{ account: Channel }>('/commerce/social/channels/tiktok', { method: 'POST', body: { username } }),
    onSuccess: (r) => {
      toast.success(km ? `បានភ្ជាប់ ${r.account.pageName}` : `Added ${r.account.pageName}`);
      setUsername('');
      void qc.invalidateQueries({ queryKey: ['social-channels'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const apiMut = useMutation({
    mutationFn: () => api<{ url: string }>('/commerce/social/tiktok/connect'),
    onSuccess: (r) => {
      window.location.href = r.url;
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal open={open} onClose={onClose} title={km ? 'ភ្ជាប់ TikTok' : 'Connect TikTok'}>
      <div className="space-y-4 text-xs">
        <div className="rounded-2xl bg-slate-50 p-3">
          <div className="mb-1 font-bold">{km ? 'ជំនួយ (ប្រើបានឥឡូវ)' : 'Assisted (works today)'}</div>
          <p className="mb-2 text-slate-600">
            {km
              ? 'AutoBooks រៀបចំវីដេអូ/រូបភាព caption និងតំណ។ អ្នកចុចទាញយក ហើយបង្ហោះក្នុងកម្មវិធី TikTok (១ នាទី) រួចចុច “បានបង្ហោះ”។'
              : 'AutoBooks prepares the video/photos, caption and order link. You download and post in the TikTok app (about a minute), then press “I posted it”.'}
          </p>
          <div className="flex gap-2">
            <input value={username} onChange={(e) => setUsername(e.target.value.trim())} placeholder="@myshop" className="h-10 flex-1 rounded-xl bg-white px-3 ring-1 ring-slate-200" />
            <button type="button" disabled={mut.isPending || username.length < 2} onClick={() => mut.mutate()} className="h-10 rounded-xl bg-black px-4 font-bold text-white disabled:opacity-50">
              {km ? 'បន្ថែម' : 'Add'}
            </button>
          </div>
        </div>
        <div className="rounded-2xl bg-slate-50 p-3">
          <div className="mb-1 flex items-center gap-2 font-bold">
            {km ? 'បង្ហោះដោយស្វ័យប្រវត្តិ (TikTok API)' : 'Automatic posting (TikTok API)'}
            <span className={cx('rounded-full px-2 py-0.5 text-[10px]', apiConfigured ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900')}>
              {apiConfigured ? (km ? 'រួចរាល់' : 'Ready') : km ? 'មិនទាន់កំណត់' : 'Not set up'}
            </span>
          </div>
          <p className="mb-2 text-slate-600">
            {apiConfigured
              ? km
                ? 'ចូល TikTok ហើយអនុញ្ញាត AutoBooks។ រហូតដល់ TikTok អនុម័តកម្មវិធី វីដេអូនឹងជាឯកជន។'
                : 'Sign in to TikTok and allow AutoBooks. Until TikTok approves the app, videos are posted as private.'
              : km
                ? 'ត្រូវការកម្មវិធីអ្នកអភិវឌ្ឍន៍ TikTok ដែលបានអនុម័ត (TIKTOK_CLIENT_KEY / SECRET / REDIRECT_URI)។'
                : 'Needs an approved TikTok developer app on the server (TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET, TIKTOK_REDIRECT_URI).'}
          </p>
          <button type="button" disabled={!apiConfigured || apiMut.isPending} onClick={() => apiMut.mutate()} className="h-9 rounded-xl bg-black px-4 font-bold text-white disabled:opacity-40">
            {km ? 'ចូលជាមួយ TikTok' : 'Continue with TikTok'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/** Everything needed to post on TikTok by hand, then record it. */
function TiktokKitModal({ post, km, onClose, onDone }: { post: Post; km: boolean; onClose: () => void; onDone: (p: Post) => void }) {
  const qc = useQueryClient();
  const [url, setUrl] = useState('');
  const media = post.videoUrl ? [post.videoUrl] : post.imageUrls;
  const fullCaption = post.orderLink ? `${post.caption}\n\n🛒 ${post.orderLink}` : post.caption;
  const mut = useMutation({
    mutationFn: () => api<{ post: Post }>(`/commerce/social/posts/${post.id}/mark-posted`, { method: 'POST', body: { externalPostUrl: url || null } }),
    onSuccess: (r) => {
      onDone(r.post);
      void qc.invalidateQueries({ queryKey: ['social-campaigns'] });
      void qc.invalidateQueries({ queryKey: ['social-performance'] });
      toast.success(km ? 'បានកត់ត្រា' : 'Recorded as posted');
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Modal
      open
      onClose={onClose}
      title={km ? `បង្ហោះលើ TikTok — ${post.socialAccount.pageName}` : `Post on TikTok — ${post.socialAccount.pageName}`}
      footer={
        <button type="button" disabled={mut.isPending} onClick={() => mut.mutate()} className="h-10 rounded-xl bg-black px-5 text-sm font-bold text-white disabled:opacity-50">
          {km ? 'ខ្ញុំបានបង្ហោះហើយ' : 'I posted it'}
        </button>
      }
    >
      <ol className="space-y-3 text-xs">
        <li>
          <div className="mb-1 font-bold">1. {km ? 'ទាញយកមេឌៀ' : 'Download the media'}</div>
          <div className="flex flex-wrap gap-2">
            {media.map((m, i) => (
              <a key={m} href={m} download className="inline-flex h-8 items-center gap-1 rounded-lg bg-slate-100 px-3 font-bold hover:bg-slate-200">
                <Icon name="download" className="text-[15px]" /> {post.videoUrl ? (km ? 'វីដេអូ' : 'Video') : `${km ? 'រូប' : 'Photo'} ${i + 1}`}
              </a>
            ))}
          </div>
        </li>
        <li>
          <div className="mb-1 flex items-center justify-between font-bold">
            2. {km ? 'ចម្លង caption' : 'Copy the caption'}
            <button type="button" onClick={() => void copy(post.caption, km)} className="inline-flex h-7 items-center gap-1 rounded-lg bg-slate-900 px-2 text-white">
              <Icon name="content_copy" className="text-[14px]" /> {km ? 'ចម្លង' : 'Copy'}
            </button>
          </div>
          <pre className="max-h-32 overflow-y-auto whitespace-pre-wrap rounded-lg bg-slate-50 p-2 font-sans">{post.caption}</pre>
        </li>
        {post.orderLink && (
          <li>
            <div className="mb-1 flex items-center justify-between font-bold">
              3. {km ? 'ដាក់តំណកម្មង់ក្នុង Bio' : 'Put the order link in your bio'}
              <button type="button" onClick={() => void copy(post.orderLink!, km)} className="inline-flex h-7 items-center gap-1 rounded-lg bg-slate-900 px-2 text-white">
                <Icon name="link" className="text-[14px]" /> {km ? 'ចម្លងតំណ' : 'Copy link'}
              </button>
            </div>
            <p className="text-slate-600">
              {km ? 'TikTok មិនអាចចុចតំណក្នុង caption ទេ។ តំណនេះរាប់ការកម្មង់ពី TikTok។' : 'TikTok doesn’t make caption links clickable. This link counts TikTok’s orders.'}{' '}
              <code className="break-all text-[10px]">{post.orderLink}</code>
            </p>
          </li>
        )}
        <li>
          <div className="mb-1 font-bold">{post.orderLink ? 4 : 3}. {km ? 'បើក TikTok ហើយបង្ហោះ' : 'Open TikTok and post'}</div>
          <a href="https://www.tiktok.com/upload" target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-1 rounded-lg bg-black px-3 font-bold text-white">
            <Icon name="open_in_new" className="text-[15px]" /> tiktok.com/upload
          </a>
          <span className="ml-2 text-slate-500">{km ? 'ឬប្រើកម្មវិធីទូរស័ព្ទ' : 'or use the phone app'}</span>
        </li>
        <li>
          <div className="mb-1 font-bold">{post.orderLink ? 5 : 4}. {km ? 'បិទភ្ជាប់តំណវីដេអូ (ស្រេចចិត្ត)' : 'Paste the video link (optional)'}</div>
          <input value={url} onChange={(e) => setUrl(e.target.value.trim())} placeholder="https://www.tiktok.com/@myshop/video/…" className="h-9 w-full rounded-xl bg-surface-container-low px-3" />
        </li>
      </ol>
      <details className="mt-3 text-[11px] text-slate-500">
        <summary className="cursor-pointer">{km ? 'Caption ពេញ (ជាមួយតំណ)' : 'Full caption with link'}</summary>
        <pre className="whitespace-pre-wrap font-sans">{fullCaption}</pre>
      </details>
    </Modal>
  );
}
