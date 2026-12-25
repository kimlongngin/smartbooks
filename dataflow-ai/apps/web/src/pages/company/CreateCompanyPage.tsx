import { useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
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
import { Icon } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { toast, useCompany } from '@/stores';

const STEPS = [
  { id: 1, title: 'Company Information', icon: 'business', subtitle: 'Identity & legal profile' },
  { id: 2, title: 'Contact Information', icon: 'location_on', subtitle: 'Address & reachability' },
  { id: 3, title: 'Business Preferences', icon: 'tune', subtitle: 'Currency, locale & fiscal year' },
  { id: 4, title: 'Review & Create', icon: 'check_circle', subtitle: 'Confirm and launch workspace' },
] as const;

interface WizardForm {
  name: string;
  displayName: string;
  description: string;
  industry: string;
  companyType: string;
  registrationNumber: string;
  taxIdentifier: string;
  email: string;
  phone: string;
  website: string;
  address: string;
  city: string;
  province: string;
  postalCode: string;
  country: string;
  baseCurrency: string;
  timezone: string;
  dateFormat: string;
  numberFormat: string;
  fiscalYearStart: string;
  preferredLanguage: string;
}

const INITIAL: WizardForm = {
  name: '',
  displayName: '',
  description: '',
  industry: 'Trading & Distribution',
  companyType: 'Private Limited (LLC / Co., Ltd.)',
  registrationNumber: '',
  taxIdentifier: '',
  email: '',
  phone: '',
  website: '',
  address: '',
  city: '',
  province: '',
  postalCode: '',
  country: 'Cambodia',
  baseCurrency: 'USD',
  timezone: 'Asia/Phnom_Penh',
  dateFormat: 'YYYY-MM-DD',
  numberFormat: 'en-US',
  fiscalYearStart: '01-01',
  preferredLanguage: 'en',
};

export default function CreateCompanyPage() {
  const nav = useNavigate();
  const loadCompanies = useCompany((s) => s.loadCompanies);
  const switchCompany = useCompany((s) => s.switchCompany);
  const [step, setStep] = useState(1);
  const [form, setForm] = useState<WizardForm>(INITIAL);
  const [errors, setErrors] = useState<Record<string, string>>({});
  // Stable idempotency key per wizard mount prevents duplicate company creation on retry
  const idempotencyKeyRef = useRef(`co-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);

  const set = (k: keyof WizardForm, v: string) => {
    setForm((f) => ({ ...f, [k]: v }));
    if (errors[k]) setErrors((e) => ({ ...e, [k]: '' }));
  };

  const validateStep = (s: number): boolean => {
    const next: Record<string, string> = {};
    if (s === 1) {
      if (form.name.trim().length < 2) next.name = 'Company name must be at least 2 characters.';
    }
    if (s === 2) {
      if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) next.email = 'Enter a valid email address.';
      if (form.website.trim() && !/^https?:\/\/.+/i.test(form.website.trim())) next.website = 'Website must start with http:// or https://';
    }
    if (s === 3) {
      if (!/^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(form.fiscalYearStart.trim())) {
        next.fiscalYearStart = 'Use MM-DD format (e.g. 01-01).';
      }
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const nextStep = () => {
    if (validateStep(step)) setStep((s) => Math.min(4, s + 1));
  };

  const create = useMutation({
    mutationFn: () =>
      api<{ company: { id: string; name: string } }>('/companies', {
        method: 'POST',
        body: {
          ...form,
          displayName: form.displayName.trim() || form.name.trim(),
          idempotencyKey: idempotencyKeyRef.current,
        },
      }),
    onSuccess: async (res) => {
      await loadCompanies(res.company.id);
      await switchCompany(res.company.id, false);
      toast.success(`Created company "${res.company.name}"`);
      nav(`/app/companies/${res.company.id}/overview`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const inputCls =
    'mt-1 w-full rounded-lg bg-surface-container-low px-space-md py-2.5 font-body-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40 focus:bg-surface-container-lowest focus:outline-none focus:ring-2 focus:ring-primary';

  return (
    <UserShell breadcrumb="Create Company">
      <div className="mx-auto flex max-w-4xl flex-col gap-space-xl p-space-lg lg:p-space-xl">
        <div className="flex items-center justify-between">
          <div>
            <Link to="/app/companies" className="inline-flex items-center gap-1 font-label-md text-label-md text-on-surface-variant hover:text-primary">
              <Icon name="arrow_back" className="text-[16px]" /> Back to Companies
            </Link>
            <h1 className="mt-space-xs font-headline-xl text-headline-xl tracking-tight text-on-surface">Create New Company</h1>
            <p className="font-body-md text-body-md text-on-surface-variant">
              Set up an isolated workspace with its own datasets, ETL pipelines, dashboards, and team permissions.
            </p>
          </div>
        </div>

        {/* Stepper */}
        <ol className="grid grid-cols-2 gap-space-sm sm:grid-cols-4" aria-label="Onboarding steps">
          {STEPS.map((st) => {
            const done = step > st.id;
            const active = step === st.id;
            return (
              <li
                key={st.id}
                className={cx(
                  'flex items-center gap-space-sm rounded-xl p-space-md transition-colors',
                  active
                    ? 'bg-primary text-on-primary shadow-sm'
                    : done
                      ? 'bg-secondary-fixed/40 text-on-surface'
                      : 'bg-surface-container-lowest text-on-surface-variant ring-1 ring-outline-variant/30',
                )}
              >
                <span
                  className={cx(
                    'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg',
                    active ? 'bg-on-primary/20 text-on-primary' : done ? 'bg-secondary text-on-secondary' : 'bg-surface-container text-outline',
                  )}
                >
                  <Icon name={done ? 'check' : st.icon} className="text-[18px]" />
                </span>
                <div className="min-w-0">
                  <div className={cx('font-label-sm text-[10px] uppercase tracking-wider', active ? 'text-on-primary/80' : 'text-outline')}>
                    Step {st.id}
                  </div>
                  <div className="truncate font-body-sm text-body-sm font-semibold">{st.title}</div>
                </div>
              </li>
            );
          })}
        </ol>

        {/* Form card */}
        <div className="rounded-xl bg-surface-container-lowest p-space-xl shadow-sm">
          {step === 1 && (
            <div className="flex flex-col gap-space-lg">
              <div>
                <h2 className="font-headline-md text-headline-md font-semibold text-on-surface">Step 1: Company Information</h2>
                <p className="font-body-sm text-body-sm text-on-surface-variant">Basic legal and business details used across workspaces and exported reports.</p>
              </div>
              <div className="grid grid-cols-1 gap-space-md md:grid-cols-2">
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-name">
                    Company Name <span className="text-error">*</span>
                  </label>
                  <input id="co-name" value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. ABC Trading Co., Ltd." className={inputCls} required />
                  {errors.name && <p className="mt-1 text-label-sm text-error">{errors.name}</p>}
                </div>
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-display">
                    Display Name
                  </label>
                  <input id="co-display" value={form.displayName} onChange={(e) => set('displayName', e.target.value)} placeholder="Short name shown in navigation (optional)" className={inputCls} />
                </div>
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-industry">
                    Business Industry
                  </label>
                  <select id="co-industry" value={form.industry} onChange={(e) => set('industry', e.target.value)} className={inputCls}>
                    {COMPANY_INDUSTRIES.map((ind) => (
                      <option key={ind} value={ind}>
                        {ind}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-type">
                    Company Type
                  </label>
                  <select id="co-type" value={form.companyType} onChange={(e) => set('companyType', e.target.value)} className={inputCls}>
                    {COMPANY_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-reg">
                    Registration Number
                  </label>
                  <input id="co-reg" value={form.registrationNumber} onChange={(e) => set('registrationNumber', e.target.value)} placeholder="Optional · visible only to company admins" className={inputCls} />
                </div>
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-tax">
                    Tax Identification Number (TIN / VAT)
                  </label>
                  <input id="co-tax" value={form.taxIdentifier} onChange={(e) => set('taxIdentifier', e.target.value)} placeholder="Optional · visible only to company admins" className={inputCls} />
                </div>
              </div>
              <div>
                <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-desc">
                  Company Description
                </label>
                <textarea id="co-desc" rows={3} value={form.description} onChange={(e) => set('description', e.target.value)} placeholder="Brief overview of your business operations..." className={inputCls} />
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="flex flex-col gap-space-lg">
              <div>
                <h2 className="font-headline-md text-headline-md font-semibold text-on-surface">Step 2: Contact Information</h2>
                <p className="font-body-sm text-body-sm text-on-surface-variant">Business contact channels and registered address.</p>
              </div>
              <div className="grid grid-cols-1 gap-space-md md:grid-cols-2">
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-email">Company Email</label>
                  <input id="co-email" type="email" value={form.email} onChange={(e) => set('email', e.target.value)} placeholder="info@company.com" className={inputCls} />
                  {errors.email && <p className="mt-1 text-label-sm text-error">{errors.email}</p>}
                </div>
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-phone">Phone Number</label>
                  <input id="co-phone" value={form.phone} onChange={(e) => set('phone', e.target.value)} placeholder="+855 23 123 456" className={inputCls} />
                </div>
                <div className="md:col-span-2">
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-web">Website</label>
                  <input id="co-web" value={form.website} onChange={(e) => set('website', e.target.value)} placeholder="https://example.com" className={inputCls} />
                  {errors.website && <p className="mt-1 text-label-sm text-error">{errors.website}</p>}
                </div>
                <div className="md:col-span-2">
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-addr">Street Address</label>
                  <input id="co-addr" value={form.address} onChange={(e) => set('address', e.target.value)} placeholder="Street / Building / Floor" className={inputCls} />
                </div>
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-city">City</label>
                  <input id="co-city" value={form.city} onChange={(e) => set('city', e.target.value)} placeholder="Phnom Penh" className={inputCls} />
                </div>
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-prov">Province / State</label>
                  <input id="co-prov" value={form.province} onChange={(e) => set('province', e.target.value)} placeholder="Phnom Penh" className={inputCls} />
                </div>
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-zip">Postal Code</label>
                  <input id="co-zip" value={form.postalCode} onChange={(e) => set('postalCode', e.target.value)} placeholder="120101" className={inputCls} />
                </div>
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-country">Country</label>
                  <input id="co-country" value={form.country} onChange={(e) => set('country', e.target.value)} placeholder="Cambodia" className={inputCls} />
                </div>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="flex flex-col gap-space-lg">
              <div>
                <h2 className="font-headline-md text-headline-md font-semibold text-on-surface">Step 3: Business Preferences</h2>
                <p className="font-body-sm text-body-sm text-on-surface-variant">Regional formatting, base reporting currency, and fiscal calendar.</p>
              </div>
              <div className="grid grid-cols-1 gap-space-md md:grid-cols-2">
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-cur">Base Currency</label>
                  <select id="co-cur" value={form.baseCurrency} onChange={(e) => set('baseCurrency', e.target.value)} className={inputCls}>
                    {SUPPORTED_CURRENCIES.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-tz">Time Zone</label>
                  <select id="co-tz" value={form.timezone} onChange={(e) => set('timezone', e.target.value)} className={inputCls}>
                    {SUPPORTED_TIMEZONES.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-df">Date Format</label>
                  <select id="co-df" value={form.dateFormat} onChange={(e) => set('dateFormat', e.target.value)} className={inputCls}>
                    {DATE_FORMATS.map((df) => (
                      <option key={df} value={df}>
                        {df}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-nf">Number Format</label>
                  <select id="co-nf" value={form.numberFormat} onChange={(e) => set('numberFormat', e.target.value)} className={inputCls}>
                    {NUMBER_FORMATS.map((nf) => (
                      <option key={nf} value={nf}>
                        {nf}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-fy">Fiscal Year Start (MM-DD)</label>
                  <input id="co-fy" value={form.fiscalYearStart} onChange={(e) => set('fiscalYearStart', e.target.value)} placeholder="01-01" className={inputCls} />
                  {errors.fiscalYearStart && <p className="mt-1 text-label-sm text-error">{errors.fiscalYearStart}</p>}
                </div>
                <div>
                  <label className="font-label-md text-label-md font-semibold text-on-surface" htmlFor="co-lang">Preferred Language</label>
                  <select id="co-lang" value={form.preferredLanguage} onChange={(e) => set('preferredLanguage', e.target.value)} className={inputCls}>
                    {PREFERRED_LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="flex flex-col gap-space-lg">
              <div>
                <h2 className="font-headline-md text-headline-md font-semibold text-on-surface">Step 4: Review &amp; Create</h2>
                <p className="font-body-sm text-body-sm text-on-surface-variant">
                  Review your company profile. You will be assigned as <strong>Owner</strong> and switched directly into the new workspace.
                </p>
              </div>
              <div className="grid grid-cols-1 gap-space-md md:grid-cols-3">
                <SummaryBlock
                  title="Company"
                  rows={[
                    ['Name', form.name],
                    ['Display Name', form.displayName || form.name],
                    ['Industry', form.industry || '—'],
                    ['Type', form.companyType || '—'],
                    ['Registration', form.registrationNumber || '—'],
                    ['Tax ID', form.taxIdentifier || '—'],
                  ]}
                />
                <SummaryBlock
                  title="Contact"
                  rows={[
                    ['Email', form.email || '—'],
                    ['Phone', form.phone || '—'],
                    ['Website', form.website || '—'],
                    ['Location', [form.city, form.province, form.country].filter(Boolean).join(', ') || '—'],
                    ['Address', form.address || '—'],
                  ]}
                />
                <SummaryBlock
                  title="Preferences"
                  rows={[
                    ['Currency', form.baseCurrency],
                    ['Time Zone', form.timezone],
                    ['Date Format', form.dateFormat],
                    ['Number Format', form.numberFormat],
                    ['Fiscal Start', form.fiscalYearStart],
                    ['Language', form.preferredLanguage === 'km' ? 'Khmer' : 'English'],
                  ]}
                />
              </div>
            </div>
          )}

          {/* Footer actions */}
          <div className="mt-space-xl flex items-center justify-between border-t border-outline-variant/20 pt-space-lg">
            <button
              type="button"
              onClick={() => (step === 1 ? nav('/app/companies') : setStep((s) => s - 1))}
              className="rounded-lg bg-surface-container px-space-lg py-2.5 font-label-md text-label-md font-semibold text-on-surface hover:bg-surface-container-high"
            >
              {step === 1 ? 'Cancel' : 'Previous'}
            </button>
            {step < 4 ? (
              <button
                type="button"
                data-testid="wizard-next-btn"
                onClick={nextStep}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-space-xl py-2.5 font-label-md text-label-md font-semibold text-on-primary shadow-sm hover:bg-primary-container"
              >
                Continue <Icon name="arrow_forward" className="text-[18px]" />
              </button>
            ) : (
              <button
                type="button"
                data-testid="wizard-submit-btn"
                disabled={create.isPending}
                onClick={() => create.mutate()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-primary to-primary-container px-space-xl py-2.5 font-label-md text-label-md font-semibold text-on-primary shadow-md hover:shadow-lg disabled:opacity-60"
              >
                <Icon name="check_circle" className="text-[18px]" />
                {create.isPending ? 'Creating Workspace…' : 'Create Company'}
              </button>
            )}
          </div>
        </div>
      </div>
    </UserShell>
  );
}

function SummaryBlock({ title, rows }: { title: string; rows: [string, string][] }) {
  return (
    <div className="rounded-xl bg-surface-container-low p-space-md">
      <h3 className="font-label-md text-label-md font-semibold uppercase tracking-wider text-primary">{title}</h3>
      <dl className="mt-space-sm space-y-1.5">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between gap-2 text-body-sm">
            <dt className="text-outline">{k}</dt>
            <dd className="truncate font-medium text-on-surface">{v}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
