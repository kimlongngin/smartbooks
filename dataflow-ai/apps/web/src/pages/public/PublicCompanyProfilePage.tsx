import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Icon, PageLoader } from '@/components/ui';
import { api } from '@/lib/api';
import { cx } from '@/lib/format';
import { COPY, type SiteLang } from './nexoraI18n';
import { PublicAutoBooksAiWidget } from '@/components/PublicAutoBooksAiWidget';

interface PublicCompany {
  id: string;
  name: string;
  displayName: string | null;
  slug: string;
  publicLogoUrl: string | null;
  description: string | null;
  industry: string | null;
  companyType: string | null;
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
  fiscalYearStart: string;
  preferredLanguage: string;
  status: string;
}

export default function PublicCompanyProfilePage({ defaultSlug }: { defaultSlug?: string }) {
  const params = useParams();
  const slug = (params.slug ?? defaultSlug ?? 'autobooks').toLowerCase();

  const [lang, setLang] = useState<SiteLang>(() => {
    const saved = typeof window !== 'undefined' ? window.localStorage.getItem('nexora-lang') : null;
    return saved === 'km' ? 'km' : 'en';
  });
  const [activePreview, setActivePreview] = useState<'companies' | 'merge' | 'dashboards' | 'api'>('companies');
  const [billingCycle, setBillingCycle] = useState<'MONTHLY' | 'ANNUAL'>('MONTHLY');
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [contactForm, setContactForm] = useState({ name: '', email: '', company: '', message: '' });
  const [sent, setSent] = useState(false);

  useEffect(() => {
    window.localStorage.setItem('nexora-lang', lang);
    document.documentElement.lang = lang;
  }, [lang]);

  const q = useQuery({
    queryKey: ['public', 'company', slug],
    queryFn: () => api<{ company: PublicCompany }>(`/public/companies/${slug}`),
  });
  const plansQ = useQuery({
    queryKey: ['public', 'plans'],
    queryFn: () =>
      api<{
        items: {
          id: string;
          code: string;
          name: string;
          nameKm: string | null;
          description: string | null;
          descriptionKm: string | null;
          monthlyPriceCents: number;
          annualPriceCents: number;
          isCustomPrice: boolean;
          trialDays: number;
          entitlements: {
            maxWorkspaces: number;
            maxMembers: number;
            maxUploadsPerMonth: number;
            maxEtlRunsPerMonth: number;
            maxAiRequestsPerMonth: number;
            apiConnections: boolean;
            customDashboardEditing: boolean;
            exportFormats: string[];
          };
        }[];
        trialDays?: number;
      }>('/public/plans'),
  });

  if (q.isLoading) return <PageLoader label="Loading AutoBooks…" />;

  const c: PublicCompany = q.data?.company ?? {
    id: 'autobooks',
    name: 'AutoBooks Co., Ltd.',
    displayName: 'AutoBooks',
    slug: 'autobooks',
    publicLogoUrl: '/api/v1/public/companies/autobooks/logo',
    description:
      'AutoBooks is a modern SAP-grade Enterprise ERP & AI platform empowering businesses across Cambodia and ASEAN with FI/CO double-entry accounting, 3-mode tax, MM smart procurement & multi-warehouse inventory, SD customer center & POS, HCM payroll, multilingual Voice AI, and native iPhone/iPad apps.',
    industry: 'Enterprise ERP & AI (SAP-Style)',
    companyType: 'Private Limited (LLC / Co., Ltd.)',
    email: 'nginkimlong@gmail.com',
    phone: '+855 93 524 860',
    website: 'https://autobooks.com.kh',
    address: 'Building 18, Norodom Boulevard, Sangkat Tonle Bassac',
    city: 'Phnom Penh',
    province: 'Phnom Penh',
    postalCode: '120101',
    country: 'Cambodia',
    baseCurrency: 'USD',
    timezone: 'Asia/Phnom_Penh',
    dateFormat: 'DD/MM/YYYY',
    fiscalYearStart: '01-01',
    preferredLanguage: 'en',
    status: 'ACTIVE',
  };

  const t = COPY[lang];
  const display = c.displayName || c.name;
  const locationLine = [c.city, c.province, c.country].filter(Boolean).join(', ');
  const fullAddress = [c.address, c.city, c.province, c.postalCode, c.country].filter(Boolean).join(', ');
  const currentTab = t.previewTabs.find((x) => x.key === activePreview) ?? t.previewTabs[0];

  return (
    <div className={cx('min-h-screen scroll-smooth bg-surface text-on-surface', lang === 'km' && 'font-khmer')}>
      {/* ── Top Navbar (LocalizeBook-style clean SaaS header with EN / ខ្មែរ switcher) ── */}
      <header className="sticky top-0 z-30 border-b border-outline-variant/20 bg-surface-container-lowest/95 backdrop-blur-xl">
        <div className="mx-auto flex h-20 max-w-6xl items-center justify-between gap-space-md px-space-lg">
          <a href="#top" className="flex items-center gap-space-sm">
            {c.publicLogoUrl ? (
              <img src={c.publicLogoUrl} alt={`${display} logo`} className="h-10 w-10 rounded-lg object-cover ring-1 ring-outline-variant/30" />
            ) : (
              <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary text-base font-bold text-on-primary">
                {display.slice(0, 2).toUpperCase()}
              </span>
            )}
            <span className="text-xl font-bold tracking-tight text-on-surface">{display}</span>
          </a>

          <nav className="hidden items-center gap-7 text-base font-medium text-on-surface-variant lg:flex" aria-label="Primary navigation">
            <a href="#features" className="transition-colors hover:text-primary">{t.nav.features}</a>
            <a href="#solutions" className="transition-colors hover:text-primary">{t.nav.solutions}</a>
            <a href="#pricing" className="transition-colors hover:text-primary">{t.nav.pricing}</a>
            <a href="#faq" className="transition-colors hover:text-primary">{t.nav.faq}</a>
            <a href="#contact" className="transition-colors hover:text-primary">{t.nav.contact}</a>
          </nav>

          <div className="flex items-center gap-2.5 sm:gap-3">
            {/* Bilingual EN / ខ្មែរ Switcher */}
            <div className="inline-flex rounded-full bg-surface-container p-1 ring-1 ring-outline-variant/30" role="group" aria-label="Language switcher">
              <button
                type="button"
                onClick={() => setLang('en')}
                className={cx(
                  'rounded-full px-3 py-1 text-sm font-semibold transition-colors',
                  lang === 'en' ? 'bg-surface-container-lowest text-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface',
                )}
              >
                EN
              </button>
              <button
                type="button"
                onClick={() => setLang('km')}
                className={cx(
                  'rounded-full px-3 py-1 text-sm font-semibold transition-colors',
                  lang === 'km' ? 'bg-surface-container-lowest text-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface',
                )}
                style={{ fontFamily: "'Kantumruy Pro', sans-serif" }}
              >
                ខ្មែរ
              </button>
            </div>

            <Link to="/login" className="hidden rounded-lg px-3.5 py-2.5 text-base font-semibold text-on-surface hover:bg-surface-container sm:inline-block">
              {t.nav.signIn}
            </Link>
            <Link
              to="/register"
              className="inline-flex items-center gap-1 rounded-lg bg-primary px-5 py-2.5 text-base font-semibold text-on-primary shadow-sm transition-colors hover:bg-primary-container"
            >
              {t.nav.startFree}
            </Link>
          </div>
        </div>
      </header>

      {/* ── Centered Hero + Interactive Product Preview Frame (LocalizeBook layout rhythm) ── */}
      <section id="top" className="relative overflow-hidden bg-gradient-to-b from-surface-container-lowest via-primary-fixed/15 to-surface pb-20 pt-16 lg:pt-24">
        <div className="pointer-events-none absolute left-1/2 top-0 h-[420px] w-[720px] -translate-x-1/2 rounded-full bg-primary/10 blur-3xl" />

        <div className="relative mx-auto max-w-5xl px-space-lg text-center">
          <span className="inline-flex items-center gap-2 rounded-full bg-primary-fixed px-4 py-1.5 text-sm font-semibold text-on-primary-fixed-variant shadow-sm">
            <Icon name="verified" className="text-[18px]" />
            {t.hero.badge}
          </span>

          <h1 className={cx('mx-auto mt-6 max-w-4xl font-bold tracking-tight text-on-surface', lang === 'km' ? 'text-4xl leading-[1.45] sm:text-6xl' : 'text-4xl leading-tight sm:text-6xl')}>
            {t.hero.titleStart}
            <span className="text-primary">{t.hero.titleHighlight}</span>
            {t.hero.titleEnd}
          </h1>

          <div className="mt-9 flex flex-wrap items-center justify-center gap-3.5">
            <Link
              to="/register"
              className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-primary to-primary-container px-8 py-4 text-lg font-semibold text-on-primary shadow-md transition-all hover:-translate-y-0.5 hover:shadow-lg"
            >
              {t.hero.ctaPrimary} <Icon name="arrow_forward" className="text-[22px]" />
            </Link>
            <a
              href="#contact"
              className="inline-flex items-center gap-2 rounded-xl bg-surface-container-lowest px-8 py-4 text-lg font-semibold text-on-surface shadow-sm ring-1 ring-outline-variant/40 hover:bg-surface-container-low"
            >
              {t.hero.ctaSecondary}
            </a>
          </div>

          <div className="mt-8 flex flex-wrap items-center justify-center gap-x-7 gap-y-2.5 text-sm font-medium text-on-surface-variant sm:text-base">
            {t.hero.trust.map((item) => (
              <span key={item} className="inline-flex items-center gap-2">
                <Icon name="check_circle" className="text-[20px] text-secondary" />
                {item}
              </span>
            ))}
          </div>

          {/* Interactive Browser-Window Product Showcase */}
          <div className="mx-auto mt-14 max-w-5xl overflow-hidden rounded-2xl bg-surface-container-lowest text-left shadow-tier2 ring-1 ring-outline-variant/30">
            {/* Window chrome + interactive tabs */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-outline-variant/20 bg-surface-container-low px-5 py-3.5">
              <div className="flex items-center gap-1.5">
                <span className="h-3 w-3 rounded-full bg-error/70" />
                <span className="h-3 w-3 rounded-full bg-warning/70" />
                <span className="h-3 w-3 rounded-full bg-secondary/70" />
                <span className="ml-2 font-code-mono text-sm text-outline">{display.toLowerCase()}.app/workspace</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {t.previewTabs.map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    onClick={() => setActivePreview(tab.key)}
                    className={cx(
                      'rounded-lg px-3.5 py-2 text-sm font-semibold transition-colors',
                      activePreview === tab.key ? 'bg-primary text-on-primary shadow-sm' : 'text-on-surface-variant hover:bg-surface-container',
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Active Preview Body */}
            <div className="grid grid-cols-1 gap-6 p-7 md:grid-cols-12 md:p-9">
              <div className="flex flex-col justify-center gap-3.5 md:col-span-7">
                <span className="w-fit rounded-full bg-secondary-fixed px-3 py-1 font-code-mono text-xs font-semibold text-on-secondary-fixed">
                  {currentTab.badge}
                </span>
                <h2 className="text-2xl font-bold text-on-surface sm:text-3xl">{currentTab.title}</h2>
                <p className="text-base leading-relaxed text-on-surface-variant">{currentTab.desc}</p>
                <ul className="mt-1 space-y-2.5 text-base text-on-surface">
                  {currentTab.bullets.map((b) => (
                    <li key={b} className="flex items-start gap-2.5">
                      <Icon name="check_circle" className="mt-0.5 shrink-0 text-[20px] text-primary" />
                      <span>{b}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="flex flex-col justify-between rounded-xl bg-inverse-surface p-6 text-surface-container-lowest md:col-span-5">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    {c.publicLogoUrl && <img src={c.publicLogoUrl} alt={display} className="h-9 w-9 rounded-lg bg-white object-cover p-0.5" />}
                    <span className="text-lg font-semibold">{display}</span>
                  </div>
                  <span className="rounded bg-secondary-fixed/20 px-2.5 py-1 font-code-mono text-xs text-secondary-fixed">ACTIVE</span>
                </div>
                <div className="my-6 grid grid-cols-2 gap-3">
                  {[
                    [lang === 'km' ? 'ប្រព័ន្ធ ERP' : 'ERP Core', 'FI / MM / SD / HR'],
                    [lang === 'km' ? 'របាយការណ៍' : 'Auto Reports', lang === 'km' ? 'ចុច ១ ដង → PDF' : '1-Click P&L / PDF'],
                    [lang === 'km' ? 'សំឡេង AI' : 'Voice AI', 'ខ្មែរ / EN / 中文'],
                    [lang === 'km' ? 'សុវត្ថិភាព' : 'Security', 'AES-256 + RBAC'],
                  ].map(([k, v]) => (
                    <div key={k} className="rounded-lg bg-white/5 p-3.5 ring-1 ring-white/10">
                      <div className="font-code-mono text-xs uppercase text-white/60">{k}</div>
                      <div className="mt-1 text-sm font-semibold text-white">{v}</div>
                    </div>
                  ))}
                </div>
                <Link
                  to="/register"
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-on-primary hover:bg-primary-container"
                >
                  {t.hero.ctaPrimary} <Icon name="arrow_forward" className="text-[18px]" />
                </Link>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── Alternating Feature Highlights (LocalizeBook 2-column rhythm) ── */}
      <section id="features" className="mx-auto max-w-6xl px-space-lg py-20">
        <div className="mx-auto max-w-3xl text-center">
          <h2 className="text-3xl font-bold text-on-surface sm:text-5xl">{t.highlightsTitle}</h2>
          <p className="mt-4 text-lg text-on-surface-variant sm:text-xl">{t.highlightsSubtitle}</p>
        </div>

        <div className="mt-16 space-y-20">
          {t.highlights.map((h, idx) => (
            <div key={h.title} className="grid grid-cols-1 items-center gap-10 lg:grid-cols-12">
              <div className={cx('flex flex-col gap-4 lg:col-span-6', idx % 2 === 1 && 'lg:order-2')}>
                <span className="w-fit rounded-full bg-primary-fixed px-3.5 py-1 text-sm font-semibold text-on-primary-fixed-variant">{h.tag}</span>
                <h3 className="text-2xl font-bold text-on-surface sm:text-4xl">{h.title}</h3>
                <p className="text-lg leading-relaxed text-on-surface-variant">{h.desc}</p>
                <ul className="space-y-3 pt-1 text-base text-on-surface">
                  {h.points.map((pt) => (
                    <li key={pt} className="flex items-start gap-2.5">
                      <Icon name="check_circle" className="mt-0.5 shrink-0 text-[20px] text-secondary" />
                      <span>{pt}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div className={cx('lg:col-span-6', idx % 2 === 1 && 'lg:order-1')}>
                <div className="rounded-2xl bg-gradient-to-br from-surface-container-low to-primary-fixed/30 p-8 shadow-sm ring-1 ring-outline-variant/25">
                  <div className="flex items-center gap-4">
                    <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary text-on-primary shadow-md">
                      <Icon name={h.icon} className="text-[30px]" />
                    </span>
                    <div>
                      <div className="font-code-mono text-sm uppercase tracking-wider text-primary">0{idx + 1} · {display}</div>
                      <div className="text-xl font-bold text-on-surface">{h.tag}</div>
                    </div>
                  </div>
                  <div className="mt-6 space-y-3">
                    {h.points.map((pt, pi) => (
                      <div key={pi} className="flex items-center gap-3.5 rounded-xl bg-surface-container-lowest px-4 py-3.5 text-base font-medium text-on-surface shadow-sm">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-secondary-fixed font-code-mono text-sm font-bold text-on-secondary-fixed">
                          {pi + 1}
                        </span>
                        <span>{pt}</span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* ── All-in-One Solutions Grid ── */}
      <section id="solutions" className="bg-surface-container-low py-20">
        <div className="mx-auto max-w-6xl px-space-lg">
          <div className="mx-auto max-w-3xl text-center">
            <span className="font-code-mono text-sm font-semibold uppercase tracking-wider text-primary">{t.solutionsEyebrow}</span>
            <h2 className="mt-2 text-3xl font-bold text-on-surface sm:text-5xl">{t.solutionsTitle}</h2>
            <p className="mt-3 text-lg text-on-surface-variant sm:text-xl">{t.solutionsSubtitle}</p>
          </div>
          <div className="mt-12 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
            {t.solutions.map((s) => (
              <div key={s.title} className="flex flex-col gap-3 rounded-2xl bg-surface-container-lowest p-5 shadow-sm ring-1 ring-outline-variant/20 transition-all hover:-translate-y-0.5 hover:shadow-md">
                <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-primary-fixed text-primary">
                  <Icon name={s.icon} className="text-[24px]" />
                </span>
                <h3 className="text-[17px] font-bold leading-snug text-on-surface">{s.title}</h3>
                <p className="text-[14px] leading-relaxed text-on-surface-variant">{s.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── Pricing Plans (4 DB-Configurable Offerings + Monthly/Annual Toggle) ── */}
      <section id="pricing" className="mx-auto max-w-6xl px-space-lg py-20">
        <div className="mx-auto max-w-3xl text-center">
          <span className="font-code-mono text-sm font-semibold uppercase tracking-wider text-secondary">{t.pricingEyebrow}</span>
          <h2 className="mt-2 text-3xl font-bold text-on-surface sm:text-5xl">{t.pricingTitle}</h2>
          <p className="mt-3 text-lg text-on-surface-variant sm:text-xl">{t.pricingSubtitle}</p>
          <div className="mt-6 inline-flex rounded-full bg-surface-container p-1 ring-1 ring-outline-variant/30" role="group" aria-label="Billing cycle">
            <button
              type="button"
              onClick={() => setBillingCycle('MONTHLY')}
              className={cx('rounded-full px-5 py-2 text-sm font-semibold transition-colors', billingCycle === 'MONTHLY' ? 'bg-primary text-on-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface')}
            >
              {lang === 'km' ? 'ប្រចាំខែ' : 'Monthly'}
            </button>
            <button
              type="button"
              onClick={() => setBillingCycle('ANNUAL')}
              className={cx('rounded-full px-5 py-2 text-sm font-semibold transition-colors', billingCycle === 'ANNUAL' ? 'bg-primary text-on-primary shadow-sm' : 'text-on-surface-variant hover:text-on-surface')}
            >
              {lang === 'km' ? 'ប្រចាំឆ្នាំ (សន្សំ 17%)' : 'Annual (Save 17%)'}
            </button>
          </div>
        </div>

        <div className="mt-12 grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-4">
          {(plansQ.data?.items ?? []).map((p) => {
            const featured = p.code === 'ab_business' || Boolean((p as { recommended?: boolean }).recommended);
            const isTrial = p.code === 'free_trial';
            const title = lang === 'km' && p.nameKm ? p.nameKm : p.name;
            const desc = lang === 'km' && p.descriptionKm ? p.descriptionKm : p.description;
            const priceLabel = p.isCustomPrice
              ? lang === 'km'
                ? 'ទាក់ទង'
                : 'Custom'
              : isTrial
                ? '$0'
                : billingCycle === 'ANNUAL'
                  ? `$${Math.round(p.annualPriceCents / 1200)}`
                  : `$${Math.round(p.monthlyPriceCents / 100)}`;
            const periodLabel = p.isCustomPrice ? '' : isTrial ? (lang === 'km' ? `/ ${plansQ.data?.trialDays ?? 14} ថ្ងៃ` : `/ ${plansQ.data?.trialDays ?? 14} days`) : lang === 'km' ? '/ ខែ' : '/ month';
            const e = p.entitlements;
            const features = [
              `${e.maxWorkspaces < 0 ? (lang === 'km' ? 'គ្មានដែនកំណត់' : 'Unlimited') : e.maxWorkspaces} ${lang === 'km' ? 'ក្រុមហ៊ុន' : 'Workspaces'}`,
              `${e.maxUploadsPerMonth < 0 ? '∞' : e.maxUploadsPerMonth} ${lang === 'km' ? 'បង្ហោះ/ខែ' : 'Uploads / mo'}`,
              `${e.maxEtlRunsPerMonth < 0 ? '∞' : e.maxEtlRunsPerMonth} ${lang === 'km' ? 'របាយការណ៍ស្វ័យប្រវត្តិ/ខែ' : 'Auto Reports / mo'}`,
              `${e.maxAiRequestsPerMonth < 0 ? '∞' : e.maxAiRequestsPerMonth} ${lang === 'km' ? 'ការឆ្លើយតប AI/ខែ' : 'AI replies / mo'}`,
              `${(e.exportFormats ?? ['csv']).map((x) => x.toUpperCase()).join(', ')} ${lang === 'km' ? 'នាំចេញ' : 'Exports'}`,
              ...(e.apiConnections ? [lang === 'km' ? 'ភ្ជាប់ REST API និងគំរូផ្ទាល់ខ្លួន' : 'REST API & Custom Studio'] : []),
            ];

            return (
              <div
                key={p.id}
                className={cx(
                  'flex flex-col justify-between rounded-2xl p-7 shadow-sm',
                  featured
                    ? 'bg-inverse-surface text-surface-container-lowest ring-2 ring-primary shadow-tier2'
                    : isTrial
                      ? 'bg-gradient-to-b from-primary-fixed/30 to-surface-container-lowest text-on-surface ring-2 ring-primary/40'
                      : 'bg-surface-container-lowest text-on-surface ring-1 ring-outline-variant/30',
                )}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-xl font-bold">{title}</h3>
                    {isTrial && <span className="rounded-full bg-primary px-2.5 py-0.5 text-xs font-bold text-on-primary">30d</span>}
                  </div>
                  {desc && <p className={cx('mt-2 text-sm', featured ? 'text-white/80' : 'text-on-surface-variant')}>{desc}</p>}
                  <div className="mt-5 flex items-baseline gap-1.5">
                    <span className="text-4xl font-bold">{priceLabel}</span>
                    {periodLabel && <span className={cx('text-sm', featured ? 'text-white/70' : 'text-outline')}>{periodLabel}</span>}
                  </div>
                  <ul className="mt-6 space-y-2.5 text-sm">
                    {features.map((f) => (
                      <li key={f} className="flex items-start gap-2">
                        <Icon name="check_circle" className={cx('mt-0.5 shrink-0 text-[18px]', featured ? 'text-secondary-fixed' : 'text-secondary')} />
                        <span>{f}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <Link
                  to={p.isCustomPrice ? '#contact' : '/register'}
                  onClick={(ev) => {
                    if (p.isCustomPrice) {
                      ev.preventDefault();
                      document.getElementById('contact')?.scrollIntoView({ behavior: 'smooth' });
                    }
                  }}
                  className={cx(
                    'mt-7 inline-flex w-full items-center justify-center rounded-xl px-4 py-3 text-sm font-bold transition-colors',
                    featured || isTrial
                      ? 'bg-primary text-on-primary hover:bg-primary-container'
                      : 'bg-surface-container text-on-surface hover:bg-surface-container-high',
                  )}
                >
                  {p.isCustomPrice
                    ? lang === 'km'
                      ? 'ទាក់ទងផ្នែកលក់'
                      : 'Contact Sales'
                    : isTrial
                      ? lang === 'km'
                        ? `សាកល្បងឥតគិតថ្លៃ ${plansQ.data?.trialDays ?? 14} ថ្ងៃ`
                        : `Start ${plansQ.data?.trialDays ?? 14}-Day Free Trial`
                      : lang === 'km'
                        ? 'ជ្រើសរើសកញ្ចប់'
                        : 'Choose Plan'}
                </Link>
              </div>
            );
          })}
        </div>
      </section>

      {/* ── FAQ Accordion ── */}
      <section id="faq" className="bg-surface-container-low py-20">
        <div className="mx-auto max-w-4xl px-space-lg">
          <div className="text-center">
            <span className="font-code-mono text-sm font-semibold uppercase tracking-wider text-primary">{t.faqEyebrow}</span>
            <h2 className="mt-2 text-3xl font-bold text-on-surface sm:text-4xl">{t.faqTitle}</h2>
          </div>
          <div className="mt-10 space-y-3.5">
            {t.faqs.map((item, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={item.q} className="overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/25">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                    className="flex w-full items-center justify-between gap-4 px-6 py-5 text-left text-lg font-semibold text-on-surface hover:bg-surface-container-low/50"
                  >
                    <span>{item.q}</span>
                    <Icon name={isOpen ? 'expand_less' : 'expand_more'} className="shrink-0 text-[24px] text-primary" />
                  </button>
                  {isOpen && <div className="border-t border-outline-variant/15 px-6 py-5 text-base leading-relaxed text-on-surface-variant">{item.a}</div>}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* ── About AutoBooks (Live Company Profile Data) ── */}
      <section id="about" className="mx-auto max-w-6xl px-space-lg py-20">
        <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-12">
          <div className="lg:col-span-5">
            <span className="font-code-mono text-sm font-semibold uppercase tracking-wider text-primary">{t.about.eyebrow}</span>
            <h2 className="mt-2 text-3xl font-bold text-on-surface sm:text-4xl">
              {t.about.title} {display}
            </h2>
            <p className="mt-4 text-lg leading-relaxed text-on-surface-variant">{c.description}</p>
            <div className="mt-7 flex flex-wrap gap-3">
              <Link to="/register" className="inline-flex items-center gap-2 rounded-lg bg-primary px-5 py-3 text-base font-semibold text-on-primary shadow-sm hover:bg-primary-container">
                {t.about.ctaStart}
              </Link>
              {c.website && (
                <a
                  href={c.website}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-2 rounded-lg bg-surface-container px-5 py-3 text-base font-semibold text-on-surface hover:bg-surface-container-high"
                >
                  {t.about.ctaSite} <Icon name="open_in_new" className="text-[18px]" />
                </a>
              )}
            </div>
          </div>

          <div className="lg:col-span-7">
            <dl className="grid grid-cols-1 gap-3.5 rounded-2xl bg-surface-container-lowest p-6 shadow-sm ring-1 ring-outline-variant/25 sm:grid-cols-2">
              {[
                [t.about.labels.legal, c.name],
                [t.about.labels.industry, c.industry ?? '—'],
                [t.about.labels.type, c.companyType ?? '—'],
                [t.about.labels.hq, locationLine || '—'],
                [t.about.labels.currency, c.baseCurrency],
                [t.about.labels.timezone, c.timezone],
                [t.about.labels.fiscal, c.fiscalYearStart],
                [t.about.labels.language, lang === 'km' ? 'ភាសាខ្មែរ / English' : 'English / Khmer'],
              ].map(([label, val]) => (
                <div key={label} className="rounded-xl bg-surface-container-low p-4">
                  <dt className="text-sm font-medium uppercase tracking-wider text-outline">{label}</dt>
                  <dd className="mt-1 text-base font-semibold text-on-surface">{val}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </section>

      {/* ── Contact Section ── */}
      <section id="contact" className="bg-surface-container-low py-20">
        <div className="mx-auto grid max-w-6xl grid-cols-1 gap-8 px-space-lg lg:grid-cols-12">
          <div className="flex flex-col justify-between rounded-2xl bg-inverse-surface p-8 text-surface-container-lowest lg:col-span-5">
            <div>
              <span className="font-code-mono text-sm font-semibold uppercase tracking-wider text-secondary-fixed">{t.contact.eyebrow}</span>
              <h2 className="mt-2 text-3xl font-bold">{t.contact.title}</h2>
              <p className="mt-3 text-base text-white/80">{t.contact.subtitle}</p>
              <ul className="mt-8 space-y-4 text-base">
                {c.email && (
                  <li className="flex items-center gap-3">
                    <Icon name="mail" className="text-[22px] text-secondary-fixed" />
                    <a href={`mailto:${c.email}`} className="hover:underline">{c.email}</a>
                  </li>
                )}
                {c.phone && (
                  <li className="flex items-center gap-3">
                    <Icon name="call" className="text-[22px] text-secondary-fixed" />
                    <a href={`tel:${c.phone.replace(/\s+/g, '')}`} className="hover:underline">{c.phone} (Ngin Kimlong)</a>
                  </li>
                )}
                <li className="flex items-center gap-3">
                  <Icon name="mail" className="text-[22px] text-secondary-fixed" />
                  <a href="mailto:bansethy@bansethy.com" className="hover:underline">bansethy@bansethy.com</a>
                </li>
                <li className="flex items-center gap-3">
                  <Icon name="call" className="text-[22px] text-secondary-fixed" />
                  <a href="tel:+85589886691" className="hover:underline">+855 89 886 691 (Ban Sethy)</a>
                </li>
                {c.website && (
                  <li className="flex items-center gap-3">
                    <Icon name="language" className="text-[22px] text-secondary-fixed" />
                    <a href={c.website} target="_blank" rel="noreferrer" className="hover:underline">{c.website}</a>
                  </li>
                )}
                {fullAddress && (
                  <li className="flex items-start gap-3">
                    <Icon name="location_on" className="mt-0.5 text-[22px] text-secondary-fixed" />
                    <span>{fullAddress}</span>
                  </li>
                )}
              </ul>
            </div>
            <div className="mt-8 border-t border-white/10 pt-4 font-code-mono text-sm text-white/65">
              {c.timezone} · {t.contact.hours}
            </div>
          </div>

          <div className="rounded-2xl bg-surface-container-lowest p-8 shadow-sm ring-1 ring-outline-variant/25 lg:col-span-7">
            <h3 className="text-2xl font-bold text-on-surface">{t.contact.formTitle}</h3>
            {sent ? (
              <div className="mt-6 rounded-xl bg-secondary-fixed/40 p-6 text-on-secondary-fixed">
                <div className="flex items-center gap-2 text-xl font-semibold">
                  <Icon name="check_circle" className="text-[24px]" /> {t.contact.thanksTitle}
                </div>
                <p className="mt-2 text-base">
                  {t.contact.thanksBody} <strong>{contactForm.email}</strong>.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSent(false);
                    setContactForm({ name: '', email: '', company: '', message: '' });
                  }}
                  className="mt-4 rounded-lg bg-surface-container-lowest px-5 py-2.5 text-sm font-semibold text-primary shadow-sm"
                >
                  {t.contact.sendAnother}
                </button>
              </div>
            ) : (
              <form
                className="mt-6 grid grid-cols-1 gap-5 sm:grid-cols-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  setSent(true);
                }}
              >
                <div>
                  <label className="text-sm font-semibold text-on-surface" htmlFor="wf-name">{t.contact.nameLabel}</label>
                  <input
                    id="wf-name"
                    required
                    value={contactForm.name}
                    onChange={(e) => setContactForm({ ...contactForm, name: e.target.value })}
                    placeholder={t.contact.namePlaceholder}
                    className="mt-1.5 h-12 w-full rounded-lg bg-surface-container-low px-4 text-base text-on-surface ring-1 ring-outline-variant/40 focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                </div>
                <div>
                  <label className="text-sm font-semibold text-on-surface" htmlFor="wf-email">{t.contact.emailLabel}</label>
                  <input
                    id="wf-email"
                    type="email"
                    required
                    value={contactForm.email}
                    onChange={(e) => setContactForm({ ...contactForm, email: e.target.value })}
                    placeholder={t.contact.emailPlaceholder}
                    className="mt-1.5 h-12 w-full rounded-lg bg-surface-container-low px-4 text-base text-on-surface ring-1 ring-outline-variant/40 focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="text-sm font-semibold text-on-surface" htmlFor="wf-co">{t.contact.companyLabel}</label>
                  <input
                    id="wf-co"
                    value={contactForm.company}
                    onChange={(e) => setContactForm({ ...contactForm, company: e.target.value })}
                    placeholder={t.contact.companyPlaceholder}
                    className="mt-1.5 h-12 w-full rounded-lg bg-surface-container-low px-4 text-base text-on-surface ring-1 ring-outline-variant/40 focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="text-sm font-semibold text-on-surface" htmlFor="wf-msg">{t.contact.messageLabel}</label>
                  <textarea
                    id="wf-msg"
                    required
                    rows={4}
                    value={contactForm.message}
                    onChange={(e) => setContactForm({ ...contactForm, message: e.target.value })}
                    placeholder={t.contact.messagePlaceholder}
                    className="mt-1.5 w-full rounded-lg bg-surface-container-low p-4 text-base text-on-surface ring-1 ring-outline-variant/40 focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                </div>
                <div className="sm:col-span-2">
                  <button
                    type="submit"
                    className="inline-flex items-center gap-2 rounded-lg bg-primary px-7 py-3 text-base font-semibold text-on-primary shadow-sm hover:bg-primary-container"
                  >
                    <Icon name="send" className="text-[20px]" /> {t.contact.submit}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      </section>

      {/* ── Footer ── */}
      <footer className="border-t border-outline-variant/20 bg-surface-container-lowest py-12">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-space-lg sm:flex-row">
          <div className="flex items-center gap-2.5">
            {c.publicLogoUrl && <img src={c.publicLogoUrl} alt={display} className="h-8 w-8 rounded-md object-cover" />}
            <span className="text-base font-semibold text-on-surface">{c.name}</span>
            <span className="text-sm text-outline">· © {new Date().getFullYear()} {t.footer.rights}</span>
          </div>
          <div className="flex flex-wrap items-center gap-6 text-base text-on-surface-variant">
            <a href="#features" className="hover:text-primary">{t.nav.features}</a>
            <a href="#solutions" className="hover:text-primary">{t.nav.solutions}</a>
            <a href="#pricing" className="hover:text-primary">{t.nav.pricing}</a>
            <a href="#faq" className="hover:text-primary">{t.nav.faq}</a>
            <a href="#contact" className="hover:text-primary">{t.nav.contact}</a>
          </div>
        </div>
      </footer>
      <PublicAutoBooksAiWidget lang={lang} />
    </div>
  );
}
