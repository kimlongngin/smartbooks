import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { Icon } from '@/components/ui';
import { api } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { useActiveCompany } from '@/stores';
import { FixedAssetsSection } from './FixedAssetsSection';
import { MemorizedSection } from './MemorizedSection';
import { BulkSection } from './BulkSection';
import { BillingRatesSection, ProfileListsSection } from './RatesProfilesSection';

/**
 * Lists (QuickBooks "Lists" menu): master data first, transactions only pick from it. The setup checklist follows
 * QuickBooks' setup order; the lists AutoBooks already had open their own pages, the new ones live here.
 */

type Section = 'setup' | 'fixed-assets' | 'memorized' | 'bulk' | 'billing-rates' | 'profiles';
const SECTIONS: { key: Section; en: string; km: string; icon: string }[] = [
  { key: 'setup', en: 'Setup checklist', km: 'បញ្ជីត្រួតពិនិត្យ', icon: 'checklist' },
  { key: 'fixed-assets', en: 'Fixed assets', km: 'ទ្រព្យសកម្មថេរ', icon: 'domain' },
  { key: 'memorized', en: 'Memorized transactions', km: 'ប្រតិបត្តិការចងចាំ', icon: 'event_repeat' },
  { key: 'bulk', en: 'Add/Edit Multiple', km: 'បន្ថែម/កែច្រើន', icon: 'table_rows' },
  { key: 'billing-rates', en: 'Billing rates', km: 'អត្រាគិតថ្លៃ', icon: 'schedule' },
  { key: 'profiles', en: 'Profile lists', km: 'បញ្ជីប្រវត្តិរូប', icon: 'badge' },
];

interface Overview {
  coa: number;
  items: number;
  taxSetting: number;
  terms: number;
  types: number;
  assets: number;
  priceRules: number;
  rates: number;
  otherNames: number;
  templates: number;
  memorized: number;
  customers: number;
  vendors: number;
  employees: number;
}

export default function ListsPage() {
  const { section } = useParams<{ section?: string }>();
  const navigate = useNavigate();
  const { km, t } = useI18n();
  const active: Section = (SECTIONS.some((s) => s.key === section) ? section : 'setup') as Section;
  return (
    <UserShell>
      <div className="mb-4">
        <h1 className="text-2xl font-extrabold tracking-tight text-slate-900">{t('Lists', 'បញ្ជី')}</h1>
      </div>
      <div className="mb-5 flex flex-wrap gap-1.5">
        {SECTIONS.map((s) => (
          <button
            key={s.key}
            type="button"
            onClick={() => navigate(s.key === 'setup' ? '/app/lists' : `/app/lists/${s.key}`)}
            className={cx('inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[13px] font-bold transition', active === s.key ? 'bg-slate-800 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50')}
          >
            <Icon name={s.icon} className="text-[17px]" />
            {km ? s.km : s.en}
          </button>
        ))}
      </div>
      {active === 'setup' && <SetupChecklist />}
      {active === 'fixed-assets' && <FixedAssetsSection />}
      {active === 'memorized' && <MemorizedSection />}
      {active === 'bulk' && <BulkSection />}
      {active === 'billing-rates' && <BillingRatesSection />}
      {active === 'profiles' && <ProfileListsSection />}
    </UserShell>
  );
}

function SetupChecklist() {
  const { t } = useI18n();
  const company = useActiveCompany();
  const q = useQuery({ queryKey: ['lists', 'overview', company?.id], queryFn: () => api<Overview>('/lists/overview'), enabled: Boolean(company?.id) });
  const o = q.data;
  const steps: { n: number; en: string; km: string; doneWhen: boolean; detail: string; links: { to: string; en: string; km: string }[] }[] = o
    ? [
        { n: 1, en: 'Chart of Accounts', km: 'តារាងគណនី', doneWhen: o.coa > 0, detail: t(`${o.coa} accounts`, `${o.coa} គណនី`), links: [{ to: '/app/accounting/coa', en: 'Open', km: 'បើក' }] },
        { n: 2, en: 'Sales tax codes (VAT)', km: 'កូដពន្ធលើការលក់ (អាករ)', doneWhen: o.taxSetting > 0, detail: t('VAT / no VAT / both, and each item’s tax class', 'មាន/គ្មានអាករ និងប្រភេទពន្ធរបស់ទំនិញនីមួយៗ'), links: [{ to: '/app/tax', en: 'Open', km: 'បើក' }] },
        { n: 3, en: 'Profile lists: terms, types, payment methods', km: 'បញ្ជីប្រវត្តិរូប៖ លក្ខខណ្ឌ ប្រភេទ វិធីបង់ប្រាក់', doneWhen: o.terms > 0 && o.types > 0, detail: t(`${o.terms} payment terms · ${o.types} customer/vendor types`, `${o.terms} លក្ខខណ្ឌបង់ប្រាក់ · ${o.types} ប្រភេទ`), links: [{ to: '/app/lists/profiles', en: 'Open', km: 'បើក' }] },
        { n: 4, en: 'Item List and Fixed Asset Items', km: 'បញ្ជីទំនិញ និងទ្រព្យសកម្មថេរ', doneWhen: o.items > 0, detail: t(`${o.items} items · ${o.assets} fixed assets`, `${o.items} ទំនិញ · ${o.assets} ទ្រព្យ`), links: [{ to: '/app/stock/products', en: 'Items', km: 'ទំនិញ' }, { to: '/app/lists/fixed-assets', en: 'Fixed assets', km: 'ទ្រព្យសកម្មថេរ' }] },
        { n: 5, en: 'Customers, vendors and employees', km: 'អតិថិជន អ្នកផ្គត់ផ្គង់ និងបុគ្គលិក', doneWhen: o.customers > 0 && o.vendors > 0, detail: t(`${o.customers} customers · ${o.vendors} vendors · ${o.employees} employees`, `${o.customers} អតិថិជន · ${o.vendors} អ្នកផ្គត់ផ្គង់ · ${o.employees} បុគ្គលិក`), links: [{ to: '/app/lists/bulk', en: 'Add/Edit Multiple', km: 'បន្ថែម/កែច្រើន' }, { to: '/app/crm/customers', en: 'Customer Center', km: 'អតិថិជន' }, { to: '/app/vendors/center', en: 'Vendor Center', km: 'អ្នកផ្គត់ផ្គង់' }] },
        { n: 6, en: 'Price levels, billing rates and templates', km: 'កម្រិតតម្លៃ អត្រាគិតថ្លៃ និងគំរូឯកសារ', doneWhen: o.templates > 0, detail: t(`${o.priceRules} price rules · ${o.rates} rate levels · ${o.templates} templates`, `${o.priceRules} ច្បាប់តម្លៃ · ${o.rates} អត្រា · ${o.templates} គំរូ`), links: [{ to: '/app/customers/pricing', en: 'Price levels', km: 'តម្លៃ' }, { to: '/app/lists/billing-rates', en: 'Billing rates', km: 'អត្រា' }, { to: '/app/templates', en: 'Templates', km: 'គំរូ' }] },
        { n: 7, en: 'Post transactions, then memorize the recurring ones', km: 'កត់ត្រាប្រតិបត្តិការ រួចចងចាំអ្វីដែលកើតឡើងដដែលៗ', doneWhen: o.memorized > 0, detail: t(`${o.memorized} memorized`, `${o.memorized} បានចងចាំ`), links: [{ to: '/app/lists/memorized', en: 'Memorized transactions', km: 'ប្រតិបត្តិការចងចាំ' }] },
      ]
    : [];
  const done = steps.filter((s) => s.doneWhen).length;
  return (
    <div className="grid gap-5 lg:grid-cols-3">
      <div className="space-y-2 lg:col-span-2">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900">{t('Recommended setup order', 'លំដាប់រៀបចំដែលណែនាំ')}</h2>
          {o && <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-bold text-slate-700">{t(`${done} of ${steps.length} done`, `រួច ${done} ក្នុងចំណោម ${steps.length}`)}</span>}
        </div>
        {q.isLoading && <p className="text-sm text-slate-400">…</p>}
        {steps.map((s) => (
          <div key={s.n} className={cx('flex flex-wrap items-center gap-3 rounded-2xl border bg-white p-4', s.doneWhen ? 'border-emerald-200' : 'border-slate-200')}>
            <span className={cx('flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-extrabold', s.doneWhen ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-600')}>
              {s.doneWhen ? <Icon name="check" className="text-[18px]" /> : s.n}
            </span>
            <div className="min-w-0 flex-1">
              <div className="font-bold text-slate-900">{t(s.en, s.km)}</div>
              <div className="text-xs text-slate-500">{s.detail}</div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {s.links.map((l) => (
                <Link key={l.to} to={l.to} className="rounded-lg bg-slate-100 px-2.5 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-200">
                  {t(l.en, l.km)}
                </Link>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className="space-y-3 rounded-2xl border border-amber-200 bg-amber-50/60 p-4 text-sm">
        <h2 className="font-bold text-amber-900">{t('Common mistakes', 'កំហុសញឹកញាប់')}</h2>
        <ul className="list-disc space-y-1.5 pl-4 text-[13px] text-amber-900">
          <li>{t('Items without the right income, stock and COGS accounts: every sale then posts to the general accounts.', 'ទំនិញគ្មានគណនីចំណូល ស្តុក និងថ្លៃដើមត្រឹមត្រូវ៖ ការលក់នីមួយៗចូលគណនីទូទៅ។')}</li>
          <li>{t('Buying an asset as an expense: use Enter Bills with the purchase type "Fixed asset", then add it to the Fixed Asset list.', 'ទិញទ្រព្យជាការចំណាយ៖ ប្រើ Enter Bills ប្រភេទ “ទ្រព្យសកម្មថេរ” រួចបន្ថែមក្នុងបញ្ជីទ្រព្យ។')}</li>
          <li>{t('Using Other Names for suppliers or staff: bills and payables cannot be tracked against them.', 'ប្រើឈ្មោះផ្សេងៗសម្រាប់អ្នកផ្គត់ផ្គង់ ឬបុគ្គលិក៖ មិនអាចតាមដានបំណុលបាន។')}</li>
          <li>{t('Creating customers before the payment terms and types exist: fix the profile lists first.', 'បង្កើតអតិថិជនមុនពេលមានលក្ខខណ្ឌបង់ប្រាក់ និងប្រភេទ៖ រៀបចំបញ្ជីប្រវត្តិរូបមុន។')}</li>
          <li>{t('Typing the same monthly entry by hand: memorize it once instead.', 'វាយការកត់ត្រាប្រចាំខែដដែលៗដោយដៃ៖ ចងចាំវាម្តងជំនួសវិញ។')}</li>
        </ul>
      </div>
    </div>
  );
}
