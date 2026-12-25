import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Icon } from '@/components/ui';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';

interface GuideStep {
  id: string;
  stepNum: number;
  icon: string;
  color: string;
  titleEn: string;
  titleKm: string;
  descEn: string;
  descKm: string;
  ctaEn: string;
  ctaKm: string;
  to: string;
  autoDone?: boolean;
}

export function SystemGuideCard({
  companyId,
  hasCompany,
  hasProducts,
  hasOrders,
  hasCollectedCash,
  hasDashboards,
}: {
  companyId?: string;
  hasCompany: boolean;
  hasProducts: boolean;
  hasOrders: boolean;
  hasCollectedCash: boolean;
  hasDashboards: boolean;
}) {
  const { t } = useI18n();
  const storageKey = `nexora_az_guide_${companyId || 'default'}`;
  const collapseKey = `nexora_az_guide_open_${companyId || 'default'}`;

  const [open, setOpen] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(collapseKey);
      return saved === null ? true : saved === '1';
    } catch {
      return true;
    }
  });

  const [manualDone, setManualDone] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(storageKey);
      return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });

  const toggleOpen = () => {
    setOpen((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(collapseKey, next ? '1' : '0');
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const toggleStep = (id: string) => {
    setManualDone((prev) => {
      const next = { ...prev, [id]: !prev[id] };
      try {
        localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  };

  const steps: GuideStep[] = [
    {
      id: 'company',
      stepNum: 1,
      icon: 'business',
      color: 'bg-blue-50 text-blue-600',
      titleEn: 'Company Profile & KHQR Setup',
      titleKm: 'រៀបចំក្រុមហ៊ុន និង KHQR',
      descEn: 'Add company logo, contact info, currency (USD/KHR), and Bakong KHQR payment account.',
      descKm: 'បន្ថែមឡូហ្គោ លេខទូរស័ព្ទ រូបិយប័ណ្ណ (USD/KHR) និងគណនីទទួលប្រាក់ Bakong KHQR។',
      ctaEn: 'Company Settings',
      ctaKm: 'ការកំណត់ក្រុមហ៊ុន',
      to: companyId ? `/app/companies/${companyId}/overview` : '/app/overview',
      autoDone: hasCompany,
    },
    {
      id: 'products',
      stepNum: 2,
      icon: 'inventory_2',
      color: 'bg-indigo-50 text-indigo-600',
      titleEn: 'Add Products, Units & Stock',
      titleKm: 'បញ្ចូលផលិតផល ឯកតា និងស្តុក',
      descEn: 'Create products with prices, Khmer units, barcode/QR labels, or bulk import from Excel.',
      descKm: 'បង្កើតផលិតផល តម្លៃ ឯកតាខ្មែរ/អង់គ្លេស ស្លាក Barcode/QR ឬនាំចូលពី Excel។',
      ctaEn: 'Manage Products',
      ctaKm: 'គ្រប់គ្រងផលិតផល',
      to: '/app/commerce?tab=products',
      autoDone: hasProducts,
    },
    {
      id: 'crm',
      stepNum: 3,
      icon: 'groups',
      color: 'bg-purple-50 text-purple-600',
      titleEn: 'Track CRM Leads & Quotations',
      titleKm: 'គ្រប់គ្រង Leads និងសម្រង់តម្លៃ',
      descEn: 'Log customer inquiries with multi-product interest, manage your pipeline, and send Quotations.',
      descKm: 'កត់ត្រាអតិថិជនសក្តានុពល ផលិតផលចាប់អារម្មណ៍ តាមដានការលក់ និងផ្ញើសម្រង់តម្លៃ។',
      ctaEn: 'Open Smart CRM',
      ctaKm: 'បើក Smart CRM',
      to: '/app/crm/leads',
    },
    {
      id: 'social-ai',
      stepNum: 4,
      icon: 'smart_toy',
      color: 'bg-fuchsia-50 text-fuchsia-600',
      titleEn: 'Connect Facebook, Telegram & AI Sales',
      titleKm: 'ភ្ជាប់ Facebook, Telegram និង AI លក់',
      descEn: 'Connect social channels, capture buying comments/messages into a list, and enable AI Auto-Sale.',
      descKm: 'ភ្ជាប់ Facebook/Telegram/TikTok ចាប់យកអ្នកចង់ទិញ និងបើក AI លក់ស្វ័យប្រវត្តិ។',
      ctaEn: 'Social & AI Studio',
      ctaKm: 'បណ្តាញសង្គម & AI',
      to: '/app/social-media',
    },
    {
      id: 'pos',
      stepNum: 5,
      icon: 'point_of_sale',
      color: 'bg-emerald-50 text-emerald-600',
      titleEn: 'Sell via POS & Issue Invoices',
      titleKm: 'លក់តាម POS និងចេញវិក្កយបត្រ',
      descEn: 'Create fast walk-in or online orders, apply discounts, deduct stock automatically, and print invoices.',
      descKm: 'បង្កើតការលក់រហ័ស បញ្ចុះតម្លៃ កាត់ស្តុកស្វ័យប្រវត្តិ និងបោះពុម្ពវិក្កយបត្រ។',
      ctaEn: 'Open POS & Invoices',
      ctaKm: 'បើក POS និងវិក្កយបត្រ',
      to: '/app/sales-invoices',
      autoDone: hasOrders,
    },
    {
      id: 'payments',
      stepNum: 6,
      icon: 'qr_code_2',
      color: 'bg-teal-50 text-teal-600',
      titleEn: 'Collect & Verify Payments (KHQR)',
      titleKm: 'ទទួល និងផ្ទៀងផ្ទាត់ការបង់ប្រាក់',
      descEn: 'Share dynamic Bakong KHQR links — payments auto-confirm with the bank and unlock PDF receipts.',
      descKm: 'ផ្ញើតំណ Bakong KHQR ឱ្យអតិថិជនស្កេន — ផ្ទៀងផ្ទាត់ស្វ័យប្រវត្តិ និងទាញយកវិក្កយបត្រ PDF។',
      ctaEn: 'View Payments',
      ctaKm: 'មើលការបង់ប្រាក់',
      to: '/app/commerce?tab=payments',
      autoDone: hasCollectedCash,
    },
    {
      id: 'accounting',
      stepNum: 7,
      icon: 'account_balance',
      color: 'bg-amber-50 text-amber-700',
      titleEn: 'Review P&L, Balance Sheet & Close',
      titleKm: 'ពិនិត្យ P&L តារាងតុល្យការ និងបិទខែ',
      descEn: 'Check automated journal entries, Profit & Loss, Balance Sheet, Trial Balance, and Month-End Close.',
      descKm: 'ពិនិត្យកំណត់ត្រាគណនេយ្យ របាយការណ៍ចំណេញខាត តារាងតុល្យការ និងការបិទបញ្ជីខែ។',
      ctaEn: 'Financial Reports',
      ctaKm: 'របាយការណ៍ហិរញ្ញវត្ថុ',
      to: '/app/accounting/reports',
    },
    {
      id: 'bi',
      stepNum: 8,
      icon: 'analytics',
      color: 'bg-sky-50 text-sky-600',
      titleEn: 'Upload Spreadsheets & BI Dashboards',
      titleKm: 'ផ្ទុកទិន្នន័យ និងផ្ទាំងវិភាគ BI',
      descEn: 'Upload Excel/CSV files or monitor real-time sales, profit, and inventory KPIs in BI Dashboards.',
      descKm: 'ផ្ទុកឯកសារ Excel/CSV ឬតាមដាន KPI លក់ ចំណេញ និងស្តុកលើផ្ទាំង BI។',
      ctaEn: 'Open BI Dashboards',
      ctaKm: 'បើកផ្ទាំង BI',
      to: '/app/dashboards',
      autoDone: hasDashboards,
    },
  ];

  const completedCount = steps.filter((s) => s.autoDone || manualDone[s.id]).length;
  const pct = Math.round((completedCount / steps.length) * 100);

  return (
    <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-gradient-to-r from-indigo-50/70 via-white to-emerald-50/50 px-5 py-3.5">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-sm">
            <Icon name="route" className="text-[20px]" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-extrabold text-slate-900">
                {t('Quick Start Guide (A–Z)', 'មគ្គុទ្ទេសក៍ប្រើប្រាស់ប្រព័ន្ធពី A–Z')}
              </h2>
              <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-[11px] font-bold text-indigo-700">
                {completedCount}/{steps.length} {t('completed', 'បានបញ្ចប់')} ({pct}%)
              </span>
            </div>
            <p className="text-xs text-slate-500">
              {t('Follow these 8 steps in order to set up your business, sell with POS/AI, and generate financial reports.', 'អនុវត្តតាម ៨ ជំហាននេះតាមលំដាប់ ដើម្បីរៀបចំអាជីវកម្ម លក់តាម POS/AI និងចេញរបាយការណ៍ហិរញ្ញវត្ថុ។')}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <div className="hidden w-32 overflow-hidden rounded-full bg-slate-200/80 sm:block">
            <div className="h-2 rounded-full bg-gradient-to-r from-indigo-600 to-emerald-500 transition-all" style={{ width: `${pct}%` }} />
          </div>
          <button
            type="button"
            onClick={toggleOpen}
            className="inline-flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 text-xs font-bold text-slate-700 hover:bg-slate-50"
          >
            <Icon name={open ? 'expand_less' : 'expand_more'} className="text-[16px]" />
            {open ? t('Hide Guide', 'លាក់ការណែនាំ') : t('Show A–Z Guide', 'បង្ហាញការណែនាំ A–Z')}
          </button>
        </div>
      </div>

      {/* 8-Step Roadmap Grid */}
      {open && (
        <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-2 xl:grid-cols-4">
          {steps.map((s) => {
            const done = Boolean(s.autoDone || manualDone[s.id]);
            return (
              <div
                key={s.id}
                className={cx(
                  'group flex flex-col justify-between rounded-xl border p-3.5 transition',
                  done ? 'border-emerald-200 bg-emerald-50/30' : 'border-slate-200 bg-white hover:border-indigo-300 hover:shadow-sm',
                )}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={cx(
                          'flex h-6 w-6 items-center justify-center rounded-full text-[11px] font-black',
                          done ? 'bg-emerald-600 text-white' : 'bg-slate-900 text-white',
                        )}
                      >
                        {done ? '✓' : s.stepNum}
                      </span>
                      <span className={cx('flex h-7 w-7 items-center justify-center rounded-lg', s.color)}>
                        <Icon name={s.icon} className="text-[16px]" />
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => toggleStep(s.id)}
                      title={done ? t('Mark incomplete', 'សម្គាល់ថាមិនទាន់រួច') : t('Mark step done', 'សម្គាល់ថារួចរាល់')}
                      className={cx(
                        'rounded-full px-2 py-0.5 text-[10px] font-bold transition',
                        done ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-500 hover:bg-indigo-50 hover:text-indigo-700',
                      )}
                    >
                      {s.autoDone ? t('Active ✓', 'សកម្ម ✓') : done ? t('Done', 'រួចរាល់') : t('Mark done', 'សម្គាល់រួច')}
                    </button>
                  </div>

                  <h3 className="mt-2.5 text-xs font-extrabold text-slate-900">
                    {t(s.titleEn, s.titleKm)}
                  </h3>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                    {t(s.descEn, s.descKm)}
                  </p>
                </div>

                <div className="mt-3 pt-2 border-t border-slate-100">
                  <Link
                    to={s.to}
                    className="inline-flex items-center gap-1 text-[11px] font-bold text-indigo-600 hover:text-indigo-800 hover:underline"
                  >
                    {t(s.ctaEn, s.ctaKm)} <Icon name="arrow_forward" className="text-[13px]" />
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
