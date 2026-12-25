import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  COMPANY_INDUSTRIES,
  COMPANY_TYPES,
  DATE_FORMATS,
  NUMBER_FORMATS,
  PREFERRED_LANGUAGES,
  SUPPORTED_CURRENCIES,
  SUPPORTED_TIMEZONES,
} from '@dataflow/shared';
import { UserShell } from '@/components/shells';
import { CompanyAvatar } from '@/components/CompanySelector';
import { ErrorState, Icon, Skeleton, StatusPill } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { toast, useCompany } from '@/stores';
import { CompanySubNav } from './CompanyOverviewPage';

interface CompanyProfile {
  id: string;
  name: string;
  displayName: string | null;
  slug: string;
  logoUrl: string | null;
  description: string | null;
  industry: string | null;
  companyType: string | null;
  registrationNumber: string | null;
  taxIdentifier: string | null;
  sensitiveMasked?: boolean;
  email: string | null;
  phone: string | null;
  website: string | null;
  address: string | null;
  city: string | null;
  province: string | null;
  postalCode: string | null;
  country: string | null;
  baseCurrency: string;
  timezone: string;
  dateFormat: string;
  numberFormat: string;
  fiscalYearStart: string;
  preferredLanguage: string;
  status: string;
  createdAt: string;
  updatedAt: string;
  createdBy?: { id: string; name: string; email: string };
}

export default function CompanyProfilePage() {
  const { companyId = '' } = useParams();
  const qc = useQueryClient();
  const loadCompanies = useCompany((s) => s.loadCompanies);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState<Partial<CompanyProfile>>({});
  const logoInputRef = useRef<HTMLInputElement>(null);

  const q = useQuery({
    queryKey: ['company', companyId, 'profile'],
    queryFn: () => api<{ company: CompanyProfile; myRole: string | null; canEdit: boolean }>(`/companies/${companyId}`),
    enabled: Boolean(companyId),
  });

  useEffect(() => {
    if (q.data?.company) setForm(q.data.company);
  }, [q.data?.company]);

  const save = useMutation({
    mutationFn: () =>
      api<{ company: CompanyProfile }>(`/companies/${companyId}`, {
        method: 'PATCH',
        body: {
          name: form.name,
          displayName: form.displayName,
          description: form.description,
          industry: form.industry,
          companyType: form.companyType,
          registrationNumber: form.registrationNumber,
          taxIdentifier: form.taxIdentifier,
          email: form.email,
          phone: form.phone,
          website: form.website,
          address: form.address,
          city: form.city,
          province: form.province,
          postalCode: form.postalCode,
          country: form.country,
          baseCurrency: form.baseCurrency,
          timezone: form.timezone,
          dateFormat: form.dateFormat,
          numberFormat: form.numberFormat,
          fiscalYearStart: form.fiscalYearStart,
          preferredLanguage: form.preferredLanguage,
        },
      }),
    onSuccess: async () => {
      toast.success('Company profile saved');
      setEditing(false);
      await qc.invalidateQueries({ queryKey: ['company', companyId] });
      await loadCompanies();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const uploadLogo = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append('logo', file);
      return api<{ logoUrl: string }>(`/companies/${companyId}/logo`, { method: 'POST', form: fd });
    },
    onSuccess: async () => {
      toast.success('Company logo updated');
      await qc.invalidateQueries({ queryKey: ['company', companyId] });
      await loadCompanies();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const c = q.data?.company;
  const canEdit = Boolean(q.data?.canEdit);
  const inputCls =
    'mt-1 w-full rounded-lg bg-surface-container-low px-space-md py-2 font-body-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40 focus:bg-surface-container-lowest focus:outline-none focus:ring-2 focus:ring-primary disabled:opacity-70';

  return (
    <UserShell breadcrumb="Company Profile">
      <div className="mx-auto flex max-w-5xl flex-col gap-space-xl p-space-lg lg:p-space-xl">
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : q.isLoading || !c ? (
          <Skeleton className="h-96" />
        ) : (
          <>
            <div className="flex flex-col justify-between gap-space-md sm:flex-row sm:items-center">
              <div className="flex items-center gap-space-md">
                <div className="relative">
                  <CompanyAvatar company={c} size="lg" />
                  {canEdit && (
                    <>
                      <input
                        ref={logoInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) uploadLogo.mutate(f);
                          e.target.value = '';
                        }}
                      />
                      <button
                        type="button"
                        title="Upload company logo"
                        disabled={uploadLogo.isPending}
                        onClick={() => logoInputRef.current?.click()}
                        className="absolute -bottom-1 -right-1 flex h-6 w-6 items-center justify-center rounded-full bg-primary text-on-primary shadow hover:bg-primary-container"
                      >
                        <Icon name="photo_camera" className="text-[14px]" />
                      </button>
                    </>
                  )}
                </div>
                <div>
                  <div className="flex items-center gap-space-sm">
                    <h1 className="font-headline-lg text-headline-lg font-bold text-on-surface">{c.displayName || c.name}</h1>
                    <StatusPill status={c.status === 'ACTIVE' ? 'SUCCEEDED' : 'FAILED'} label={c.status} />
                  </div>
                  <p className="font-code-mono text-label-sm text-outline">UUID: {c.id}</p>
                </div>
              </div>
              {canEdit && (
                <div className="flex items-center gap-space-sm">
                  {editing ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setForm(c);
                          setEditing(false);
                        }}
                        className="rounded-lg bg-surface-container px-space-md py-2 font-label-md text-label-md font-semibold text-on-surface hover:bg-surface-container-high"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={save.isPending}
                        onClick={() => save.mutate()}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-space-lg py-2 font-label-md text-label-md font-semibold text-on-primary shadow-sm hover:bg-primary-container disabled:opacity-60"
                      >
                        <Icon name="save" className="text-[18px]" /> {save.isPending ? 'Saving…' : 'Save Changes'}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setEditing(true)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-space-lg py-2 font-label-md text-label-md font-semibold text-on-primary shadow-sm hover:bg-primary-container"
                    >
                      <Icon name="edit" className="text-[18px]" /> Edit Profile
                    </button>
                  )}
                </div>
              )}
            </div>

            <CompanySubNav companyId={companyId} active="profile" />

            {c.sensitiveMasked && (
              <div className="flex items-center gap-space-sm rounded-xl bg-surface-container-low px-space-md py-space-sm text-body-sm text-on-surface-variant">
                <Icon name="lock" className="text-[18px] text-primary" />
                Registration and tax identification numbers are restricted to company Owners and Administrators.
              </div>
            )}

            {/* General Information */}
            <section className="rounded-xl bg-surface-container-lowest p-space-xl shadow-sm">
              <h2 className="mb-space-md font-headline-md text-headline-md font-semibold text-on-surface">General Information</h2>
              <div className="grid grid-cols-1 gap-space-md md:grid-cols-2">
                <Field label="Company Name" editing={editing} value={form.name ?? ''} onChange={(v) => setForm({ ...form, name: v })} inputCls={inputCls} />
                <Field label="Display Name" editing={editing} value={form.displayName ?? ''} onChange={(v) => setForm({ ...form, displayName: v })} inputCls={inputCls} />
                <div>
                  <label className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Business Industry</label>
                  {editing ? (
                    <select value={form.industry ?? ''} onChange={(e) => setForm({ ...form, industry: e.target.value })} className={inputCls}>
                      <option value="">Select industry…</option>
                      {COMPANY_INDUSTRIES.map((i) => (
                        <option key={i} value={i}>{i}</option>
                      ))}
                    </select>
                  ) : (
                    <p className="mt-1 font-body-md text-body-md text-on-surface">{c.industry || '—'}</p>
                  )}
                </div>
                <div>
                  <label className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Company Type</label>
                  {editing ? (
                    <select value={form.companyType ?? ''} onChange={(e) => setForm({ ...form, companyType: e.target.value })} className={inputCls}>
                      <option value="">Select type…</option>
                      {COMPANY_TYPES.map((t) => (
                        <option key={t} value={t}>{t}</option>
                      ))}
                    </select>
                  ) : (
                    <p className="mt-1 font-body-md text-body-md text-on-surface">{c.companyType || '—'}</p>
                  )}
                </div>
                {!c.sensitiveMasked && (
                  <>
                    <Field label="Registration Number" editing={editing} value={form.registrationNumber ?? ''} onChange={(v) => setForm({ ...form, registrationNumber: v })} inputCls={inputCls} />
                    <Field label="Tax Identification Number" editing={editing} value={form.taxIdentifier ?? ''} onChange={(v) => setForm({ ...form, taxIdentifier: v })} inputCls={inputCls} />
                  </>
                )}
                <div className="md:col-span-2">
                  <label className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Description</label>
                  {editing ? (
                    <textarea rows={3} value={form.description ?? ''} onChange={(e) => setForm({ ...form, description: e.target.value })} className={inputCls} />
                  ) : (
                    <p className="mt-1 font-body-md text-body-md text-on-surface">{c.description || '—'}</p>
                  )}
                </div>
              </div>
            </section>

            {/* Contact Information */}
            <section className="rounded-xl bg-surface-container-lowest p-space-xl shadow-sm">
              <h2 className="mb-space-md font-headline-md text-headline-md font-semibold text-on-surface">Contact Information</h2>
              <div className="grid grid-cols-1 gap-space-md md:grid-cols-2">
                <Field label="Company Email" editing={editing} value={form.email ?? ''} onChange={(v) => setForm({ ...form, email: v })} inputCls={inputCls} />
                <Field label="Phone Number" editing={editing} value={form.phone ?? ''} onChange={(v) => setForm({ ...form, phone: v })} inputCls={inputCls} />
                <Field label="Website" editing={editing} value={form.website ?? ''} onChange={(v) => setForm({ ...form, website: v })} inputCls={inputCls} />
                <Field label="Street Address" editing={editing} value={form.address ?? ''} onChange={(v) => setForm({ ...form, address: v })} inputCls={inputCls} />
                <Field label="City" editing={editing} value={form.city ?? ''} onChange={(v) => setForm({ ...form, city: v })} inputCls={inputCls} />
                <Field label="Province / State" editing={editing} value={form.province ?? ''} onChange={(v) => setForm({ ...form, province: v })} inputCls={inputCls} />
                <Field label="Postal Code" editing={editing} value={form.postalCode ?? ''} onChange={(v) => setForm({ ...form, postalCode: v })} inputCls={inputCls} />
                <Field label="Country" editing={editing} value={form.country ?? ''} onChange={(v) => setForm({ ...form, country: v })} inputCls={inputCls} />
              </div>
            </section>

            {/* Business Preferences */}
            <section className="rounded-xl bg-surface-container-lowest p-space-xl shadow-sm">
              <h2 className="mb-space-md font-headline-md text-headline-md font-semibold text-on-surface">Business Preferences</h2>
              <div className="grid grid-cols-1 gap-space-md md:grid-cols-3">
                <div>
                  <label className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Base Currency</label>
                  {editing ? (
                    <select value={form.baseCurrency ?? 'USD'} onChange={(e) => setForm({ ...form, baseCurrency: e.target.value })} className={inputCls}>
                      {SUPPORTED_CURRENCIES.map((cur) => (
                        <option key={cur.code} value={cur.code}>{cur.label}</option>
                      ))}
                    </select>
                  ) : (
                    <p className="mt-1 font-code-mono text-body-md text-on-surface">{c.baseCurrency}</p>
                  )}
                </div>
                <div>
                  <label className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Time Zone</label>
                  {editing ? (
                    <select value={form.timezone ?? 'Asia/Phnom_Penh'} onChange={(e) => setForm({ ...form, timezone: e.target.value })} className={inputCls}>
                      {SUPPORTED_TIMEZONES.map((tz) => (
                        <option key={tz} value={tz}>{tz}</option>
                      ))}
                    </select>
                  ) : (
                    <p className="mt-1 font-code-mono text-body-md text-on-surface">{c.timezone}</p>
                  )}
                </div>
                <div>
                  <label className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Preferred Language</label>
                  {editing ? (
                    <select value={form.preferredLanguage ?? 'en'} onChange={(e) => setForm({ ...form, preferredLanguage: e.target.value })} className={inputCls}>
                      {PREFERRED_LANGUAGES.map((l) => (
                        <option key={l.code} value={l.code}>{l.label}</option>
                      ))}
                    </select>
                  ) : (
                    <p className="mt-1 font-body-md text-body-md text-on-surface">{c.preferredLanguage === 'km' ? 'Khmer (ភាសាខ្មែរ)' : 'English'}</p>
                  )}
                </div>
                <div>
                  <label className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Date Format</label>
                  {editing ? (
                    <select value={form.dateFormat ?? 'YYYY-MM-DD'} onChange={(e) => setForm({ ...form, dateFormat: e.target.value })} className={inputCls}>
                      {DATE_FORMATS.map((df) => (
                        <option key={df} value={df}>{df}</option>
                      ))}
                    </select>
                  ) : (
                    <p className="mt-1 font-code-mono text-body-md text-on-surface">{c.dateFormat}</p>
                  )}
                </div>
                <div>
                  <label className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Number Format</label>
                  {editing ? (
                    <select value={form.numberFormat ?? 'en-US'} onChange={(e) => setForm({ ...form, numberFormat: e.target.value })} className={inputCls}>
                      {NUMBER_FORMATS.map((nf) => (
                        <option key={nf} value={nf}>{nf}</option>
                      ))}
                    </select>
                  ) : (
                    <p className="mt-1 font-code-mono text-body-md text-on-surface">{c.numberFormat}</p>
                  )}
                </div>
                <Field label="Fiscal Year Start (MM-DD)" editing={editing} value={form.fiscalYearStart ?? '01-01'} onChange={(v) => setForm({ ...form, fiscalYearStart: v })} inputCls={inputCls} />
              </div>
            </section>

            {/* Metadata */}
            <section className="rounded-xl bg-surface-container-low p-space-lg">
              <h2 className="mb-space-sm font-label-md text-label-md font-semibold uppercase tracking-wider text-outline">Company Metadata</h2>
              <div className="grid grid-cols-1 gap-space-md font-code-mono text-body-sm sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <div className="text-label-sm text-outline">Company UUID</div>
                  <div className="truncate text-on-surface">{c.id}</div>
                </div>
                <div>
                  <div className="text-label-sm text-outline">Created By</div>
                  <div className="truncate text-on-surface">{c.createdBy?.name ?? '—'}</div>
                </div>
                <div>
                  <div className="text-label-sm text-outline">Created</div>
                  <div className="text-on-surface">{fmtDateTime(c.createdAt)}</div>
                </div>
                <div>
                  <div className="text-label-sm text-outline">Last Updated</div>
                  <div className="text-on-surface">{fmtDateTime(c.updatedAt)}</div>
                </div>
              </div>
            </section>
          </>
        )}
      </div>
    </UserShell>
  );
}

function Field({
  label,
  editing,
  value,
  onChange,
  inputCls,
}: {
  label: string;
  editing: boolean;
  value: string;
  onChange: (v: string) => void;
  inputCls: string;
}) {
  return (
    <div>
      <label className="font-label-sm text-label-sm uppercase tracking-wider text-outline">{label}</label>
      {editing ? (
        <input value={value} onChange={(e) => onChange(e.target.value)} className={inputCls} />
      ) : (
        <p className="mt-1 font-body-md text-body-md text-on-surface">{value || '—'}</p>
      )}
    </div>
  );
}
