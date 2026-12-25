import { useEffect, useState } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Icon, PageLoader } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

interface PublicProduct {
  id: string;
  sku: string;
  name: string;
  nameKm: string | null;
  description: string | null;
  unit?: string | null;
  imageUrl: string | null;
  galleryUrls?: string[] | null;
  sellingPrice: number;
  discountAmount: number;
  currency: string;
  inStock: boolean;
  stockQty: number | null;
  category?: { id: string; name: string } | null;
  company: {
    slug?: string | null;
    name: string;
    nameKm?: string | null;
    logoUrl?: string | null;
    description?: string | null;
    industry?: string | null;
    contactName?: string | null;
    phone: string | null;
    email?: string | null;
    website?: string | null;
    address: string | null;
    socials?: {
      telegramContactUrl?: string | null;
      telegramGroupUrl?: string | null;
      facebookPageUrl?: string | null;
      facebookGroupUrl?: string | null;
      messengerUrl?: string | null;
      whatsappUrl?: string | null;
      tiktokUrl?: string | null;
      websiteUrl?: string | null;
    };
  };
}

export default function PublicProductOrderPage() {
  const { productId } = useParams<{ productId: string }>();
  // ?src=CODE — the social post (Telegram / Facebook / TikTok) whose link brought this visitor.
  const [params] = useSearchParams();
  const src = /^[A-Za-z0-9]{4,20}$/.test(params.get('src') ?? '') ? params.get('src')! : null;
  useEffect(() => {
    if (!src) return;
    const key = `nexora.track.${src}`;
    try {
      if (sessionStorage.getItem(key)) return;
      sessionStorage.setItem(key, '1');
    } catch {
      /* private mode: still count once per load */
    }
    void api(`/public/commerce/track/${src}`, { method: 'POST', body: {} }).catch(() => null);
  }, [src]);
  const [activePhotoIdx, setActivePhotoIdx] = useState(0);
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerAddress, setCustomerAddress] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [notes, setNotes] = useState('');
  const [submittedOrder, setSubmittedOrder] = useState<{ orderNumber: string; grandTotal: number } | null>(null);

  const q = useQuery({
    queryKey: ['public-product', productId],
    queryFn: () => api<{ product: PublicProduct }>(`/public/commerce/products/${productId}`),
    enabled: Boolean(productId),
  });

  const orderMut = useMutation({
    mutationFn: () =>
      api<{ orderNumber: string; grandTotal: number }>(`/public/commerce/products/${productId}/order`, {
        method: 'POST',
        body: { customerName, customerPhone, customerAddress: customerAddress || null, quantity, notes: notes || null, src, website: '' },
      }),
    onSuccess: (res) => setSubmittedOrder(res),
  });

  if (q.isPending) return <div className="flex min-h-screen items-center justify-center bg-[#f5f7fc]"><PageLoader label="Loading product…" /></div>;
  if (q.isError || !q.data?.product) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#f5f7fc] p-6 text-center">
        <div className="max-w-md rounded-3xl bg-white p-8 shadow-md">
          <Icon name="inventory_2" className="text-[40px] text-outline" />
          <h1 className="mt-3 text-lg font-bold">Product Not Available</h1>
          <p className="mt-1 text-xs text-outline">This product link is invalid or no longer published.</p>
        </div>
      </div>
    );
  }

  const p = q.data.product;
  const unitPrice = Math.max(0, p.sellingPrice - p.discountAmount);
  const total = unitPrice * quantity;
  const allPhotos = [
    ...(p.imageUrl ? [p.imageUrl] : []),
    ...(Array.isArray(p.galleryUrls) ? p.galleryUrls.filter((u): u is string => typeof u === 'string' && Boolean(u) && u !== p.imageUrl) : []),
  ];
  const safePhotoIdx = Math.min(activePhotoIdx, Math.max(0, allPhotos.length - 1));
  const currentPhoto = allPhotos[safePhotoIdx] ?? null;

  const companyInitials = (p.company.name || 'CO')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? '')
    .join('');

  const s = p.company.socials;
  const socialLinks = [
    { url: s?.telegramContactUrl, label: 'Chat on Telegram', icon: 'send', cls: 'bg-sky-50 text-sky-700 border-sky-200 hover:bg-sky-100' },
    { url: s?.telegramGroupUrl, label: 'Telegram Group', icon: 'groups', cls: 'bg-sky-50 text-sky-700 border-sky-200 hover:bg-sky-100' },
    { url: s?.messengerUrl, label: 'Messenger', icon: 'chat', cls: 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100' },
    { url: s?.whatsappUrl, label: 'WhatsApp', icon: 'call', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100' },
    { url: s?.facebookPageUrl, label: 'Facebook Page', icon: 'public', cls: 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100' },
    { url: s?.facebookGroupUrl, label: 'Facebook Group', icon: 'diversity_3', cls: 'bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100' },
    { url: s?.tiktokUrl, label: 'TikTok', icon: 'play_circle', cls: 'bg-slate-100 text-slate-800 border-slate-200 hover:bg-slate-200' },
    { url: s?.websiteUrl || p.company.website, label: 'Website', icon: 'language', cls: 'bg-violet-50 text-violet-700 border-violet-200 hover:bg-violet-100' },
  ].filter((l): l is { url: string; label: string; icon: string; cls: string } => Boolean(l.url));

  const hasContactDetails = Boolean(
    p.company.contactName ||
    p.company.phone ||
    p.company.email ||
    p.company.address ||
    p.company.description ||
    socialLinks.length > 0,
  );

  return (
    <div className="min-h-screen bg-[#f5f7fc] px-4 py-8 sm:py-10">
      <div className="mx-auto max-w-xl space-y-4">
        <div className="rounded-3xl bg-white p-6 shadow-lg ring-1 ring-outline-variant/15">
          {/* Company Brand Header */}
          <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-4">
            <div className="flex min-w-0 items-center gap-3">
              {p.company.logoUrl ? (
                <img
                  src={p.company.logoUrl}
                  alt={p.company.name}
                  className="h-12 w-12 shrink-0 rounded-2xl border border-slate-200 bg-white object-contain p-1"
                />
              ) : (
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-blue-600 text-sm font-black text-white">
                  {companyInitials}
                </div>
              )}
              <div className="min-w-0">
                <div className="truncate text-sm font-black uppercase tracking-wide text-slate-900">
                  {p.company.name}
                </div>
                {p.company.nameKm && (
                  <div className="truncate font-khmer text-xs font-semibold text-slate-600">{p.company.nameKm}</div>
                )}
                {(p.company.industry || p.company.phone) && (
                  <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-500">
                    {p.company.industry && <span>{p.company.industry}</span>}
                    {p.company.phone && (
                      <a href={`tel:${p.company.phone}`} className="inline-flex items-center gap-1 font-semibold text-blue-600 hover:underline">
                        <Icon name="call" className="text-[13px]" />
                        {p.company.phone}
                      </a>
                    )}
                  </div>
                )}
              </div>
            </div>
            {p.company.phone && (
              <a
                href={`tel:${p.company.phone}`}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-blue-50 px-3.5 text-xs font-bold text-blue-700 hover:bg-blue-100"
              >
                <Icon name="call" className="text-[15px]" />
                <span className="hidden sm:inline">Call Sales</span>
              </a>
            )}
          </div>

          {/* Product Title & Price */}
          <div className="mt-4 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                {p.category?.name && (
                  <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-600">
                    {p.category.name}
                  </span>
                )}
                <span
                  className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                    p.inStock ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                  }`}
                >
                  {p.inStock
                    ? p.stockQty !== null
                      ? `In Stock (${p.stockQty}${p.unit ? ` ${p.unit}` : ''})`
                      : 'In Stock'
                    : 'Out of Stock'}
                </span>
              </div>
              <h1 className="mt-1.5 text-xl font-black text-on-surface">{p.name}</h1>
              {p.nameKm && <div className="font-khmer text-sm text-outline">{p.nameKm}</div>}
            </div>
            <div className="shrink-0 text-right">
              <div className="font-metric-display text-2xl font-black text-primary">${unitPrice.toFixed(2)}</div>
              {p.discountAmount > 0 && (
                <div className="font-code-mono text-xs text-slate-400 line-through">${p.sellingPrice.toFixed(2)}</div>
              )}
              <div className="font-code-mono text-[10px] text-outline">SKU: {p.sku}</div>
            </div>
          </div>

          {currentPhoto && (
            <div className="mt-4 space-y-2.5">
              <div className="relative overflow-hidden rounded-2xl border border-slate-200 bg-slate-50">
                <img src={currentPhoto} alt={p.name} className="max-h-[420px] w-full object-contain" />
                {allPhotos.length > 1 && (
                  <>
                    <button
                      type="button"
                      aria-label="Previous photo"
                      onClick={() => setActivePhotoIdx((i) => (i - 1 + allPhotos.length) % allPhotos.length)}
                      className="absolute left-2.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-slate-800 shadow-sm hover:bg-white"
                    >
                      <Icon name="chevron_left" className="text-[22px]" />
                    </button>
                    <button
                      type="button"
                      aria-label="Next photo"
                      onClick={() => setActivePhotoIdx((i) => (i + 1) % allPhotos.length)}
                      className="absolute right-2.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-slate-800 shadow-sm hover:bg-white"
                    >
                      <Icon name="chevron_right" className="text-[22px]" />
                    </button>
                    <span className="absolute bottom-2.5 right-2.5 rounded-full bg-slate-900/75 px-2.5 py-0.5 font-code-mono text-[11px] font-bold text-white">
                      {safePhotoIdx + 1} / {allPhotos.length}
                    </span>
                  </>
                )}
              </div>
              {allPhotos.length > 1 && (
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {allPhotos.map((url, idx) => (
                    <button
                      key={`${url}-${idx}`}
                      type="button"
                      onClick={() => setActivePhotoIdx(idx)}
                      className={`h-16 w-16 shrink-0 overflow-hidden rounded-xl border-2 bg-white transition-all ${
                        idx === safePhotoIdx ? 'border-blue-600 ring-2 ring-blue-200' : 'border-slate-200 opacity-75 hover:opacity-100'
                      }`}
                    >
                      <img src={url} alt={`${p.name} ${idx + 1}`} className="h-full w-full object-cover" />
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {p.description && <p className="mt-3 text-xs leading-relaxed text-on-surface-variant">{p.description}</p>}

          {submittedOrder ? (
            <div className="mt-6 rounded-2xl bg-emerald-50 p-5 text-center text-emerald-950 ring-1 ring-emerald-200">
              <Icon name="check_circle" className="text-[36px] text-emerald-600" />
              <h2 className="mt-2 text-base font-bold">Order Submitted!</h2>
              <p className="mt-1 text-xs">
                Order <strong>{submittedOrder.orderNumber}</strong> (${submittedOrder.grandTotal.toFixed(2)}) has been sent to <strong>{p.company.name}</strong> for staff confirmation.
              </p>
            </div>
          ) : (
            <form
              className="mt-6 space-y-3 text-xs"
              onSubmit={(e) => {
                e.preventDefault();
                orderMut.mutate();
              }}
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="font-bold">Your Name *</label>
                  <input required value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="Full name" className="mt-1 h-10 w-full rounded-xl bg-surface-container-low px-3" />
                </div>
                <div>
                  <label className="font-bold">Phone / Telegram *</label>
                  <input required value={customerPhone} onChange={(e) => setCustomerPhone(e.target.value)} placeholder="+855 12 345 678" className="mt-1 h-10 w-full rounded-xl bg-surface-container-low px-3" />
                </div>
              </div>
              <div>
                <label className="font-bold">Delivery Address</label>
                <input value={customerAddress} onChange={(e) => setCustomerAddress(e.target.value)} placeholder="Street, Khan, Phnom Penh" className="mt-1 h-10 w-full rounded-xl bg-surface-container-low px-3" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="font-bold">Quantity</label>
                  <input type="number" min={1} max={100} value={quantity} onChange={(e) => setQuantity(Math.max(1, Number(e.target.value) || 1))} className="mt-1 h-10 w-full rounded-xl bg-surface-container-low px-3 font-code-mono" />
                </div>
                <div className="flex items-end">
                  <div className="flex h-10 w-full items-center justify-between rounded-xl bg-indigo-50 px-3 font-bold text-indigo-900">
                    <span>Total:</span>
                    <span className="font-code-mono text-base">${total.toFixed(2)}</span>
                  </div>
                </div>
              </div>
              <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional delivery note…" className="h-10 w-full rounded-xl bg-surface-container-low px-3" />
              {orderMut.isError && <p className="text-error">{errorMessage(orderMut.error)}</p>}
              <button type="submit" disabled={orderMut.isPending || !p.inStock} className="inline-flex h-11 w-full items-center justify-center gap-1.5 rounded-full bg-primary text-sm font-bold text-white shadow-sm hover:bg-primary-container disabled:opacity-50">
                <Icon name="shopping_bag" className="text-[18px]" />
                {orderMut.isPending ? 'Submitting…' : p.inStock ? `Place Order ($${total.toFixed(2)})` : 'Out of Stock'}
              </button>
            </form>
          )}
        </div>

        {/* Sales Contact & Company Information Card */}
        <div className="rounded-3xl bg-white p-6 shadow-sm ring-1 ring-outline-variant/15">
          <div className="flex items-center gap-3">
            {p.company.logoUrl ? (
              <img
                src={p.company.logoUrl}
                alt={p.company.name}
                className="h-11 w-11 shrink-0 rounded-2xl border border-slate-200 bg-white object-contain p-1"
              />
            ) : (
              <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-slate-900 text-xs font-black text-white">
                {companyInitials}
              </div>
            )}
            <div className="min-w-0">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                Sales Contact & Company Info
              </div>
              <div className="truncate text-sm font-black text-slate-900">
                {p.company.name}
                {p.company.nameKm ? <span className="ml-1.5 font-khmer font-semibold text-slate-600">· {p.company.nameKm}</span> : null}
              </div>
            </div>
          </div>

          {p.company.description && (
            <p className="mt-3 text-xs leading-relaxed text-slate-600">{p.company.description}</p>
          )}

          {hasContactDetails ? (
            <div className="mt-4 space-y-2.5 text-xs text-slate-700">
              {p.company.contactName && (
                <div className="flex items-center gap-2.5">
                  <Icon name="support_agent" className="text-[17px] text-blue-600" />
                  <span className="font-semibold text-slate-900">{p.company.contactName}</span>
                  <span className="text-slate-400">(Sales Contact)</span>
                </div>
              )}
              {p.company.phone && (
                <div className="flex items-center gap-2.5">
                  <Icon name="call" className="text-[17px] text-blue-600" />
                  <a href={`tel:${p.company.phone}`} className="font-semibold text-blue-700 hover:underline">
                    {p.company.phone}
                  </a>
                </div>
              )}
              {p.company.email && (
                <div className="flex items-center gap-2.5">
                  <Icon name="mail" className="text-[17px] text-blue-600" />
                  <a href={`mailto:${p.company.email}`} className="font-medium text-slate-700 hover:text-blue-700 hover:underline">
                    {p.company.email}
                  </a>
                </div>
              )}
              {p.company.address && (
                <div className="flex items-start gap-2.5">
                  <Icon name="location_on" className="mt-0.5 shrink-0 text-[17px] text-blue-600" />
                  <span className="leading-relaxed text-slate-600">{p.company.address}</span>
                </div>
              )}

              {socialLinks.length > 0 && (
                <div className="flex flex-wrap gap-2 pt-2">
                  {socialLinks.map((item) => (
                    <a
                      key={item.label}
                      href={item.url}
                      target="_blank"
                      rel="noreferrer"
                      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[11px] font-bold transition-colors ${item.cls}`}
                    >
                      <Icon name={item.icon} className="text-[15px]" />
                      {item.label}
                    </a>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <p className="mt-3 text-xs text-slate-500">
              Submit the order form above and the {p.company.name} sales team will contact you shortly.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
