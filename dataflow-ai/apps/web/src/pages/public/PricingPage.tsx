import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Icon, Skeleton } from '@/components/ui';
import { api } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { AddonsGrid, PlanCards, PlanCompareTable, PlanRules, type Cycle, type LaunchInfo, type PlanAddon, type PublicPlan } from '@/components/billing/PlanCards';

/** Public AutoBooks pricing, in Khmer and English. No sign-in needed. */
export default function PricingPage() {
  const { lang, setLang } = useI18n();
  const km = lang === 'km';
  const [cycle, setCycle] = useState<Cycle>('MONTHLY');
  const plansQ = useQuery({
    queryKey: ['public', 'plans'],
    queryFn: () => api<{ items: PublicPlan[]; trialDays: number; addons: PlanAddon[]; khrPerUsd?: number; launch?: LaunchInfo }>('/public/plans'),
  });
  const plans = plansQ.data?.items ?? [];
  const trialDays = plansQ.data?.trialDays ?? 14;
  const khrRate = plansQ.data?.khrPerUsd ?? 4100;

  const switchLang = (next: 'en' | 'km') => {
    setLang(next);
    window.localStorage.setItem('nexora-lang', next);
  };

  return (
    <div className={cx('min-h-screen bg-surface', km && 'font-khmer')}>
      <header className="sticky top-0 z-20 border-b border-outline-variant/20 bg-surface/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-5 py-3">
          <Link to="/autobooks" className="flex items-center gap-2 text-lg font-black text-primary">
            <Icon name="menu_book" className="text-[24px]" /> AutoBooks
          </Link>
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-full bg-surface-container-low p-0.5 text-xs font-bold">
              {(['km', 'en'] as const).map((l) => (
                <button
                  key={l}
                  type="button"
                  onClick={() => switchLang(l)}
                  className={cx('rounded-full px-3 py-1', lang === l ? 'bg-primary text-white' : 'text-on-surface-variant')}
                >
                  {l === 'km' ? 'ខ្មែរ' : 'English'}
                </button>
              ))}
            </div>
            <Link to="/login" className="hidden h-9 items-center rounded-full px-4 text-xs font-bold text-on-surface hover:bg-surface-container sm:inline-flex">
              {km ? 'ចូល' : 'Log in'}
            </Link>
            <Link to="/register" className="inline-flex h-9 items-center rounded-full bg-primary px-4 text-xs font-bold text-white shadow-sm hover:bg-primary/90">
              {km ? `សាកល្បង ${trialDays} ថ្ងៃ` : `Try ${trialDays} days free`}
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto flex max-w-7xl flex-col gap-10 px-5 py-10">
        <section className="text-center">
          <h1 className="text-3xl font-black text-on-surface md:text-4xl">
            {km ? 'គម្រោងសាមញ្ញ សម្រាប់អាជីវកម្មគ្រប់ទំហំ' : 'Simple plans for every size of business'}
          </h1>
          <p className="mx-auto mt-3 max-w-2xl text-sm text-on-surface-variant">
            {km
              ? `ចាប់ផ្តើមឥតគិតថ្លៃ ឬសាកល្បងមុខងារអាជីវកម្មទាំងអស់ ${trialDays} ថ្ងៃ។ លក់ ស្តុក គណនេយ្យ ពន្ធ GDT ប្រាក់ខែ និង AI នៅកន្លែងតែមួយ។`
              : `Start free, or try every Business feature for ${trialDays} days. Selling, stock, accounting, GDT tax, payroll and AI in one place.`}
          </p>
          <div className="mt-6 inline-flex rounded-full bg-surface-container-low p-1">
            {(['MONTHLY', 'ANNUAL'] as const).map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => setCycle(c)}
                className={cx('rounded-full px-5 py-2 text-sm font-semibold transition-colors', cycle === c ? 'bg-primary text-white shadow-sm' : 'text-on-surface-variant')}
              >
                {c === 'MONTHLY' ? (km ? 'ប្រចាំខែ' : 'Monthly') : km ? 'ប្រចាំឆ្នាំ (បង់ ១០ ខែ)' : 'Yearly (pay 10 months)'}
              </button>
            ))}
          </div>
        </section>

        <section className="pt-3">
          {plansQ.isLoading ? (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
              {Array.from({ length: 5 }).map((_, i) => (
                <Skeleton key={i} className="h-96 rounded-3xl" />
              ))}
            </div>
          ) : (
            <PlanCards
              plans={plans}
              cycle={cycle}
              km={km}
              khrPerUsd={khrRate}
              launch={plansQ.data?.launch}
              renderAction={(p) =>
                p.isCustomPrice ? (
                  <a href="/autobooks#contact" className="inline-flex h-10 w-full items-center justify-center rounded-full bg-surface-container text-xs font-bold text-on-surface hover:bg-surface-container-high">
                    {km ? 'ទាក់ទងយើង' : 'Contact us'}
                  </a>
                ) : (
                  <Link
                    to="/register"
                    className={cx(
                      'inline-flex h-10 w-full items-center justify-center rounded-full text-xs font-bold shadow-sm',
                      p.recommended ? 'bg-primary text-white hover:bg-primary/90' : 'bg-surface-container text-on-surface hover:bg-surface-container-high',
                    )}
                  >
                    {p.monthlyPriceCents === 0 ? (km ? 'ចាប់ផ្តើមឥតគិតថ្លៃ' : 'Start free') : km ? `សាកល្បង ${trialDays} ថ្ងៃ` : `Try ${trialDays} days free`}
                  </Link>
                )
              }
            />
          )}
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-bold text-on-surface">{km ? 'ប្រៀបធៀបគម្រោង' : 'Compare plans'}</h2>
          <PlanCompareTable plans={plans} km={km} cycle={cycle} khrPerUsd={khrRate} />
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-bold text-on-surface">{km ? 'បន្ថែម' : 'Add-ons'}</h2>
          <AddonsGrid addons={plansQ.data?.addons ?? []} km={km} khrPerUsd={khrRate} />
        </section>

        <section className="space-y-3">
          <h2 className="text-xl font-bold text-on-surface">{km ? 'របៀបដែលគម្រោងដំណើរការ' : 'How plans work'}</h2>
          <PlanRules km={km} trialDays={trialDays} />
        </section>
      </main>

      <footer className="border-t border-outline-variant/20 py-6 text-center text-xs text-outline">
        © {new Date().getFullYear()} AutoBooks · {km ? `តម្លៃជាដុល្លារ និងរៀល (១ ដុល្លារ = ${khrRate.toLocaleString('en-US')} ៛)` : `Prices in US dollars and riel ($1 = ${khrRate.toLocaleString('en-US')} ៛)`} ·{' '}
        <Link to="/privacy" className="font-semibold text-primary hover:underline">
          {km ? 'ឯកជនភាព' : 'Privacy'}
        </Link>
      </footer>
    </div>
  );
}
