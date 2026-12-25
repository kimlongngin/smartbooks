import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Icon, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';

interface SalesBranding {
  brandName: string | null;
  brandNameKm: string | null;
  logoUrl: string | null;
  qrImageUrl: string | null;
  bakongAccountId: string | null;
  bankName: string | null;
  accountName: string | null;
  contactName: string | null;
  contactPhone: string | null;
  contactEmail: string | null;
  telegramGroupUrl: string | null;
  telegramContactUrl: string | null;
  facebookPageUrl: string | null;
  facebookGroupUrl: string | null;
  messengerUrl: string | null;
  whatsappUrl: string | null;
  tiktokUrl: string | null;
  websiteUrl: string | null;
  paymentNote: string | null;
}

interface BrandingResponse {
  branding: SalesBranding | null;
  companyFallback: { name: string; phone: string | null; logoUrl: string | null };
}

const fieldCls =
  'h-9 w-full rounded-xl border border-slate-200 bg-white px-3 text-xs text-slate-800 focus:border-primary/60 focus:outline-none focus:ring-2 focus:ring-primary/15';

export function SalesBrandingPanel() {
  const { t } = useI18n();
  const activeCompany = useActiveCompany();
  const qc = useQueryClient();

  const q = useQuery({
    queryKey: ['commerce', 'payment-branding', activeCompany?.id],
    queryFn: () => api<BrandingResponse>('/commerce/payment-branding'),
  });

  const [form, setForm] = useState({
    brandName: '',
    brandNameKm: '',
    logoUrl: '',
    qrImageUrl: '',
    bakongAccountId: '',
    bankName: '',
    accountName: '',
    contactName: '',
    contactPhone: '',
    contactEmail: '',
    telegramGroupUrl: '',
    telegramContactUrl: '',
    facebookPageUrl: '',
    facebookGroupUrl: '',
    messengerUrl: '',
    whatsappUrl: '',
    tiktokUrl: '',
    websiteUrl: '',
    paymentNote: '',
  });

  useEffect(() => {
    const b = q.data?.branding;
    if (!b) return;
    setForm({
      brandName: b.brandName ?? '',
      brandNameKm: b.brandNameKm ?? '',
      logoUrl: b.logoUrl ?? '',
      qrImageUrl: b.qrImageUrl ?? '',
      bakongAccountId: b.bakongAccountId ?? '',
      bankName: b.bankName ?? '',
      accountName: b.accountName ?? '',
      contactName: b.contactName ?? '',
      contactPhone: b.contactPhone ?? '',
      contactEmail: b.contactEmail ?? '',
      telegramGroupUrl: b.telegramGroupUrl ?? '',
      telegramContactUrl: b.telegramContactUrl ?? '',
      facebookPageUrl: b.facebookPageUrl ?? '',
      facebookGroupUrl: b.facebookGroupUrl ?? '',
      messengerUrl: b.messengerUrl ?? '',
      whatsappUrl: b.whatsappUrl ?? '',
      tiktokUrl: b.tiktokUrl ?? '',
      websiteUrl: b.websiteUrl ?? '',
      paymentNote: b.paymentNote ?? '',
    });
  }, [q.data]);

  const setField = (k: keyof typeof form, v: string) => setForm((cur) => ({ ...cur, [k]: v }));

  const saveMut = useMutation({
    mutationFn: () => api('/commerce/payment-branding', { method: 'PUT', body: form }),
    onSuccess: () => {
      toast.success(t('Online sales shop & payment settings saved', 'បានរក្សាទុកការកំណត់ហាង និងការទូទាត់អនឡាញ'));
      void qc.invalidateQueries({ queryKey: ['commerce', 'payment-branding'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const uploadMut = useMutation({
    mutationFn: ({ kind, file }: { kind: 'logo' | 'qr'; file: File }) => {
      const fd = new FormData();
      fd.append('kind', kind);
      fd.append('file', file);
      return api<{ url: string; kind: 'logo' | 'qr' }>('/commerce/payment-branding/upload', { method: 'POST', form: fd });
    },
    onSuccess: (res) => {
      setField(res.kind === 'qr' ? 'qrImageUrl' : 'logoUrl', res.url);
      toast.success(res.kind === 'qr' ? t('Payment QR uploaded', 'បានផ្ទុកឡើង QR កូដទូទាត់') : t('Shop logo uploaded', 'បានផ្ទុកឡើងរូបសញ្ញាហាង'));
      void qc.invalidateQueries({ queryKey: ['commerce', 'payment-branding'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isLoading) {
    return <Skeleton className="h-96 rounded-3xl" />;
  }

  const fallbackName = q.data?.companyFallback.name || 'Your Shop';
  const previewName = form.brandName.trim() || fallbackName;
  const previewPhone = form.contactPhone.trim() || q.data?.companyFallback.phone || '';
  const socialLinks = [
    { url: form.telegramGroupUrl, label: t('Join Telegram Group', 'ចូលរួមក្រុម Telegram'), icon: 'groups', cls: 'bg-sky-50 text-sky-700 ring-sky-200' },
    { url: form.telegramContactUrl, label: t('Chat on Telegram', 'ជជែកតាម Telegram'), icon: 'send', cls: 'bg-sky-50 text-sky-700 ring-sky-200' },
    { url: form.facebookGroupUrl, label: t('Join Facebook Group', 'ចូលរួមក្រុម Facebook'), icon: 'diversity_3', cls: 'bg-blue-50 text-blue-700 ring-blue-200' },
    { url: form.facebookPageUrl, label: t('Facebook Page', 'ទំព័រ Facebook'), icon: 'public', cls: 'bg-blue-50 text-blue-700 ring-blue-200' },
    { url: form.messengerUrl, label: t('Messenger', 'Messenger'), icon: 'chat', cls: 'bg-indigo-50 text-indigo-700 ring-indigo-200' },
    { url: form.whatsappUrl, label: t('WhatsApp', 'WhatsApp'), icon: 'call', cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
    { url: form.tiktokUrl, label: t('TikTok', 'TikTok'), icon: 'play_circle', cls: 'bg-slate-100 text-slate-800 ring-slate-200' },
    { url: form.websiteUrl, label: t('Website', 'គេហទំព័រ'), icon: 'language', cls: 'bg-violet-50 text-violet-700 ring-violet-200' },
  ].filter((s) => s.url.trim());

  return (
    <div className="space-y-5">
      {/* Isolation Notice */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-3xl bg-indigo-50/70 px-5 py-4 ring-1 ring-indigo-200/70">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-indigo-600 text-white shadow-sm">
            <Icon name="storefront" className="text-[20px]" />
          </span>
          <div>
            <h3 className="text-sm font-bold text-indigo-950">
              {t('Online Sales Shop & Payment Branding', 'ការកំណត់ហាង និងការទូទាត់អនឡាញ')}
            </h3>
          </div>
        </div>
        <button
          type="button"
          disabled={saveMut.isPending}
          onClick={() => saveMut.mutate()}
          className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full bg-primary px-5 text-xs font-bold text-white shadow-sm transition hover:opacity-95 disabled:opacity-50"
        >
          <Icon name="save" className="text-[17px]" /> {saveMut.isPending ? t('Saving…', 'កំពុងរក្សាទុក…') : t('Save Shop Settings', 'រក្សាទុកការកំណត់')}
        </button>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left: Form */}
        <div className="space-y-5 lg:col-span-7">
          {/* 1. Brand Name & Logo */}
          <section className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 space-y-3 text-xs">
            <h4 className="flex items-center gap-1.5 text-sm font-bold text-on-surface">
              <Icon name="badge" className="text-[18px] text-primary" /> {t('Sales Brand Identity', 'អត្តសញ្ញាណហាងលក់')}
            </h4>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block font-semibold text-slate-600">{t('Sales Shop / Brand Name (EN)', 'ឈ្មោះហាងលក់ (អង់គ្លេស)')}</span>
                <input value={form.brandName} onChange={(e) => setField('brandName', e.target.value)} placeholder={fallbackName} className={fieldCls} />
              </label>
              <label className="block">
                <span className="mb-1 block font-semibold text-slate-600">{t('Sales Shop Name (Khmer)', 'ឈ្មោះហាងលក់ (ខ្មែរ)')}</span>
                <input value={form.brandNameKm} onChange={(e) => setField('brandNameKm', e.target.value)} placeholder="ឧ. ហាងកាហ្វេ..." className={fieldCls} />
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-slate-50 p-3 ring-1 ring-slate-200/70">
              {form.logoUrl ? (
                <img src={form.logoUrl} alt="Shop logo" className="h-14 w-14 rounded-xl bg-white object-contain p-1 ring-1 ring-slate-200" />
              ) : (
                <div className="flex h-14 w-14 items-center justify-center rounded-xl bg-indigo-50 text-indigo-500">
                  <Icon name="image" className="text-[24px]" />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="font-bold text-slate-800">{t('Sales Shop Logo', 'រូបសញ្ញាហាងលក់')}</div>
                <div className="text-[11px] text-slate-500">{t('Shown at the top of online payment checkout links (PNG, JPG, WEBP).', 'បង្ហាញនៅផ្នែកខាងលើនៃទំព័រទូទាត់អនឡាញ។')}</div>
              </div>
              <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full bg-white px-4 text-xs font-bold text-primary ring-1 ring-slate-200 hover:bg-slate-50">
                <Icon name="upload" className="text-[16px]" /> {t('Upload Logo', 'ផ្ទុកឡើងរូបសញ្ញា')}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="sr-only"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) uploadMut.mutate({ kind: 'logo', file: f });
                  }}
                />
              </label>
            </div>
          </section>

          {/* 2. Payment QR Code */}
          <section className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 space-y-3 text-xs">
            <h4 className="flex items-center gap-1.5 text-sm font-bold text-on-surface">
              <Icon name="qr_code_2" className="text-[18px] text-emerald-600" /> {t('Online Payment QR Code', 'QR កូដសម្រាប់ទូទាត់អនឡាញ')}
            </h4>
            <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-slate-50 p-3 ring-1 ring-slate-200/70">
              {form.qrImageUrl ? (
                <img src={form.qrImageUrl} alt="Sales QR" className="h-20 w-20 rounded-xl bg-white object-contain p-1 ring-1 ring-slate-200" />
              ) : (
                <div className="flex h-20 w-20 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600">
                  <Icon name="qr_code_2" className="text-[32px]" />
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="font-bold text-slate-800">{t('Upload Bank / KHQR Image', 'ផ្ទុកឡើងរូបភាព QR ធនាគារ / KHQR')}</div>
                <div className="text-[11px] text-slate-500">{t('Dedicated QR for online sales. Leave blank to fall back to Company Setup QR.', 'QR ដាច់ដោយឡែកសម្រាប់ការលក់អនឡាញ។')}</div>
              </div>
              <label className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full bg-white px-4 text-xs font-bold text-emerald-700 ring-1 ring-slate-200 hover:bg-slate-50">
                <Icon name="upload_file" className="text-[16px]" /> {t('Upload QR', 'ផ្ទុកឡើង QR')}
                <input
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="sr-only"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) uploadMut.mutate({ kind: 'qr', file: f });
                  }}
                />
              </label>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="block">
                <span className="mb-1 block font-semibold text-slate-600">{t('Bank / Provider Name', 'ឈ្មោះធនាគារ')}</span>
                <input value={form.bankName} onChange={(e) => setField('bankName', e.target.value)} placeholder="ABA Bank / ACLEDA" className={fieldCls} />
              </label>
              <label className="block">
                <span className="mb-1 block font-semibold text-slate-600">{t('Account Holder Name', 'ឈ្មោះម្ចាស់គណនី')}</span>
                <input value={form.accountName} onChange={(e) => setField('accountName', e.target.value)} placeholder="Shop Account Name" className={fieldCls} />
              </label>
              <label className="block">
                <span className="mb-1 block font-semibold text-slate-600">{t('Bakong ID (optional dynamic QR)', 'លេខគណនី Bakong (ស្រេចចិត្ត)')}</span>
                <input value={form.bakongAccountId} onChange={(e) => setField('bakongAccountId', e.target.value)} placeholder="shop@abaa" className={fieldCls} />
              </label>
            </div>
            <label className="block">
              <span className="mb-1 block font-semibold text-slate-600">{t('Payment Instruction Note for Customers', 'កំណត់ចំណាំណែនាំការទូទាត់សម្រាប់អតិថិជន')}</span>
              <input value={form.paymentNote} onChange={(e) => setField('paymentNote', e.target.value)} placeholder={t('e.g. Send your transfer slip to our Telegram after paying.', 'ឧ. សូមផ្ញើវិក្កយបត្រផ្ទេរប្រាក់មក Telegram ក្រោយពេលបង់រួច។')} className={fieldCls} />
            </label>
          </section>

          {/* 3. Sales Contact & Community Links */}
          <section className="rounded-3xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/15 space-y-3 text-xs">
            <h4 className="flex items-center gap-1.5 text-sm font-bold text-on-surface">
              <Icon name="support_agent" className="text-[18px] text-sky-600" /> {t('Sales Contact & Client Group Links', 'ទំនាក់ទំនងផ្នែកលក់ និងតំណភ្ជាប់ក្រុមអតិថិជន')}
            </h4>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <label className="block">
                <span className="mb-1 block font-semibold text-slate-600">{t('Sales Contact Name', 'ឈ្មោះផ្នែកលក់')}</span>
                <input value={form.contactName} onChange={(e) => setField('contactName', e.target.value)} placeholder="Sales Team" className={fieldCls} />
              </label>
              <label className="block">
                <span className="mb-1 block font-semibold text-slate-600">{t('Sales Phone', 'លេខទូរស័ព្ទផ្នែកលក់')}</span>
                <input value={form.contactPhone} onChange={(e) => setField('contactPhone', e.target.value)} placeholder="012 345 678" className={fieldCls} />
              </label>
              <label className="block">
                <span className="mb-1 block font-semibold text-slate-600">{t('Sales Email', 'អ៊ីមែលផ្នែកលក់')}</span>
                <input value={form.contactEmail} onChange={(e) => setField('contactEmail', e.target.value)} placeholder="sales@shop.com" className={fieldCls} />
              </label>
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="block">
                <span className="mb-1 block font-semibold text-slate-600">{t('Telegram Group / Channel Link', 'តំណភ្ជាប់ក្រុម Telegram')}</span>
                <input value={form.telegramGroupUrl} onChange={(e) => setField('telegramGroupUrl', e.target.value)} placeholder="https://t.me/+yourgroup" className={fieldCls} />
              </label>
              <label className="block">
                <span className="mb-1 block font-semibold text-slate-600">{t('Telegram Direct Sales Contact', 'តំណភ្ជាប់ជជែក Telegram ផ្ទាល់')}</span>
                <input value={form.telegramContactUrl} onChange={(e) => setField('telegramContactUrl', e.target.value)} placeholder="https://t.me/yoursales" className={fieldCls} />
              </label>
              <label className="block">
                <span className="mb-1 block font-semibold text-slate-600">{t('Facebook Page Link', 'តំណភ្ជាប់ទំព័រ Facebook')}</span>
                <input value={form.facebookPageUrl} onChange={(e) => setField('facebookPageUrl', e.target.value)} placeholder="https://facebook.com/yourpage" className={fieldCls} />
              </label>
              <label className="block">
                <span className="mb-1 block font-semibold text-slate-600">{t('Facebook Group Link', 'តំណភ្ជាប់ក្រុម Facebook')}</span>
                <input value={form.facebookGroupUrl} onChange={(e) => setField('facebookGroupUrl', e.target.value)} placeholder="https://facebook.com/groups/..." className={fieldCls} />
              </label>
              <label className="block">
                <span className="mb-1 block font-semibold text-slate-600">{t('Messenger Link', 'តំណភ្ជាប់ Messenger')}</span>
                <input value={form.messengerUrl} onChange={(e) => setField('messengerUrl', e.target.value)} placeholder="https://m.me/yourpage" className={fieldCls} />
              </label>
              <label className="block">
                <span className="mb-1 block font-semibold text-slate-600">{t('WhatsApp Link', 'តំណភ្ជាប់ WhatsApp')}</span>
                <input value={form.whatsappUrl} onChange={(e) => setField('whatsappUrl', e.target.value)} placeholder="https://wa.me/85512345678" className={fieldCls} />
              </label>
              <label className="block">
                <span className="mb-1 block font-semibold text-slate-600">{t('TikTok Link', 'តំណភ្ជាប់ TikTok')}</span>
                <input value={form.tiktokUrl} onChange={(e) => setField('tiktokUrl', e.target.value)} placeholder="https://tiktok.com/@yourshop" className={fieldCls} />
              </label>
              <label className="block">
                <span className="mb-1 block font-semibold text-slate-600">{t('Website Link', 'គេហទំព័រ')}</span>
                <input value={form.websiteUrl} onChange={(e) => setField('websiteUrl', e.target.value)} placeholder="https://yourshop.com" className={fieldCls} />
              </label>
            </div>
          </section>
        </div>

        {/* Right: Live Checkout Page Preview */}
        <div className="lg:col-span-5">
          <div className="sticky top-20 rounded-3xl bg-slate-100/80 p-4 ring-1 ring-slate-200/80">
            <div className="mb-3 flex items-center justify-between px-1">
              <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700">
                <Icon name="visibility" className="text-[16px] text-primary" /> {t('Live Customer Pay Page Preview', 'ការមើលជាមុនទំព័រទូទាត់អតិថិជន')}
              </span>
              <span className="rounded-full bg-white px-2.5 py-0.5 font-code-mono text-[10px] text-slate-500">/pay/:token</span>
            </div>

            <div className="space-y-3 rounded-3xl bg-white p-5 shadow-md ring-1 ring-slate-200/70">
              <div className="flex items-start justify-between gap-2 border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2.5">
                  {form.logoUrl ? (
                    <img src={form.logoUrl} alt="" className="h-10 w-10 rounded-xl object-contain ring-1 ring-slate-200" />
                  ) : (
                    <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-white">
                      <Icon name="storefront" className="text-[20px]" />
                    </span>
                  )}
                  <div>
                    <div className="text-sm font-black text-slate-900">{previewName}</div>
                    {form.brandNameKm && <div className="font-khmer text-[11px] font-semibold text-primary">{form.brandNameKm}</div>}
                    <div className="text-[10px] text-slate-400">Order ORD-202611-0001</div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-[10px] uppercase text-slate-400">{t('To pay', 'ត្រូវបង់')}</div>
                  <div className="font-metric-display text-xl font-black text-primary">$25.00</div>
                </div>
              </div>

              <div className="text-center">
                {form.qrImageUrl ? (
                  <img src={form.qrImageUrl} alt="QR preview" className="mx-auto h-40 w-40 rounded-2xl object-contain ring-1 ring-slate-200" />
                ) : (
                  <div className="mx-auto flex h-36 w-36 flex-col items-center justify-center rounded-2xl bg-slate-50 text-slate-400 ring-1 ring-dashed ring-slate-300">
                    <Icon name="qr_code_2" className="text-[36px]" />
                    <span className="mt-1 text-[10px] font-semibold">{form.bakongAccountId ? 'Dynamic KHQR' : t('Upload QR image', 'ផ្ទុកឡើង QR')}</span>
                  </div>
                )}
                {(form.accountName || form.bankName) && (
                  <div className="mt-2 text-xs font-bold text-slate-700">
                    {[form.accountName, form.bankName].filter(Boolean).join(' · ')}
                  </div>
                )}
                {form.paymentNote && <p className="mt-1 text-[11px] text-slate-500">{form.paymentNote}</p>}
              </div>

              {(previewPhone || form.contactName || socialLinks.length > 0) && (
                <div className="border-t border-slate-100 pt-3">
                  <div className="mb-2 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    {t('Contact Sales & Join Group', 'ទំនាក់ទំនងផ្នែកលក់ និងចូលរួមក្រុម')}
                  </div>
                  {(form.contactName || previewPhone) && (
                    <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold text-slate-700">
                      <Icon name="call" className="text-[14px] text-primary" />
                      {[form.contactName, previewPhone].filter(Boolean).join(' · ')}
                    </div>
                  )}
                  <div className="flex flex-wrap gap-1.5">
                    {socialLinks.map((s) => (
                      <span key={s.label} className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-bold ring-1 ${s.cls}`}>
                        <Icon name={s.icon} className="text-[13px]" /> {s.label}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
