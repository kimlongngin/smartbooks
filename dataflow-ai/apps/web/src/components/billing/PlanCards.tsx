import { Icon } from '@/components/ui';
import { cx } from '@/lib/format';

/** AutoBooks plan as GET /public/plans returns it. */
export interface PublicPlan {
  id: string;
  code: string;
  name: string;
  nameKm: string | null;
  description: string | null;
  descriptionKm?: string | null;
  targetCustomer?: string;
  targetCustomerKm?: string;
  recommended?: boolean;
  monthlyPriceCents: number;
  annualPriceCents: number;
  isCustomPrice: boolean;
  trialDays: number;
  includedModules?: { code: string; name: string; nameKm: string | null }[];
  entitlements: Record<string, unknown>;
}

export interface PlanAddon {
  code: string;
  name: string;
  nameKm: string;
  monthlyPriceCents?: number;
  unit?: string;
  unitKm?: string;
  oneTimeFromCents?: number;
  tiersCents?: number[];
  note?: string;
  noteKm?: string;
}

/** Launch offer from GET /public/plans (business plan "Launch phase"). */
export interface LaunchInfo {
  active: boolean;
  freeProducts?: number;
  trialDays?: number;
  starterFirstYearCents?: number;
  starterSlots?: number;
  starterSlotsLeft?: number;
  setupFreeShops?: number;
}

export type Cycle = 'MONTHLY' | 'ANNUAL';

const num = (e: Record<string, unknown>, k: string, fallback = -1) => (typeof e[k] === 'number' ? (e[k] as number) : fallback);
const flag = (e: Record<string, unknown>, k: string, fallback = true) => (typeof e[k] === 'boolean' ? (e[k] as boolean) : fallback);
const hasModule = (p: PublicPlan, code: string) => (p.includedModules ?? []).some((m) => m.code === code);
const fmtN = (n: number) => n.toLocaleString('en-US');

/** US-dollar cents shown in riel at the plan rate (the same rate KHQR uses when paying in riel). */
export function khrText(usdCents: number, khrPerUsd: number) {
  return `${Math.round((usdCents * khrPerUsd) / 100).toLocaleString('en-US')} ៛`;
}

export function limitText(v: number, km: boolean) {
  if (v < 0) return km ? 'មិនកំណត់' : 'Unlimited';
  return fmtN(v);
}

/** Price shown on a card: a monthly figure (annual = per month equivalent) and the yearly total. */
export function planPrice(p: PublicPlan, cycle: Cycle) {
  if (p.isCustomPrice) return { main: null as number | null, yearly: null as number | null, from: Math.round(p.monthlyPriceCents / 100) };
  if (cycle === 'ANNUAL') return { main: Math.round(p.annualPriceCents / 1200), yearly: Math.round(p.annualPriceCents / 100), from: null };
  return { main: Math.round(p.monthlyPriceCents / 100), yearly: null, from: null };
}

type Row = { en: string; km: string; value: (p: PublicPlan, km: boolean) => string | boolean };

/** What each plan gives, in the order of the plan design. */
export const PLAN_ROWS: { group: { en: string; km: string }; rows: Row[] }[] = [
  {
    group: { en: 'Limits', km: 'ដែនកំណត់' },
    rows: [
      { en: 'Users', km: 'អ្នកប្រើ', value: (p, km) => limitText(num(p.entitlements, 'maxMembers'), km) },
      {
        en: 'Branches / warehouses',
        km: 'សាខា / ឃ្លាំង',
        value: (p, km) => `${limitText(num(p.entitlements, 'maxBranches'), km)} / ${limitText(num(p.entitlements, 'maxWarehouses'), km)}`,
      },
      { en: 'Products', km: 'ទំនិញ', value: (p, km) => limitText(num(p.entitlements, 'maxProducts'), km) },
      { en: 'Sales a month', km: 'ការលក់ក្នុងមួយខែ', value: (p, km) => limitText(num(p.entitlements, 'maxSalesPerMonth'), km) },
      { en: 'Staff on payroll', km: 'បុគ្គលិកបើកប្រាក់ខែ', value: (p, km) => limitText(num(p.entitlements, 'maxPayrollEmployees'), km) },
      {
        en: 'AI replies a month',
        km: 'ការឆ្លើយតប AI ក្នុងមួយខែ',
        value: (p, km) => (p.code === 'enterprise' ? (km ? 'តាមកិច្ចសន្យា' : 'By contract') : limitText(num(p.entitlements, 'maxAiRequestsPerMonth'), km)),
      },
    ],
  },
  {
    group: { en: 'Selling', km: 'ការលក់' },
    rows: [
      { en: 'POS, receipts and stock', km: 'POS វិក្កយបត្រ និងស្តុក', value: () => true },
      { en: 'Selling with no internet', km: 'លក់ពេលគ្មានអ៊ីនធឺណិត', value: (p) => flag(p.entitlements, 'offlinePos', flag(p.entitlements, 'posAdvanced')) },
      { en: 'Customer screen, split pay', km: 'អេក្រង់អតិថិជន បង់ច្រើនវិធី', value: (p) => flag(p.entitlements, 'posAdvanced') },
      { en: 'Table ordering (QR)', km: 'កុម្ម៉ង់តាមតុ (QR)', value: (p) => flag(p.entitlements, 'tableOrdering') },
      { en: 'Stock transfers', km: 'ផ្ទេរស្តុក', value: (p) => flag(p.entitlements, 'stockTransfers') },
      {
        en: 'Social channels',
        km: 'បណ្ដាញសង្គម',
        value: (p, km) => {
          const n = num(p.entitlements, 'maxSocialAccounts');
          if (!hasModule(p, 'social_commerce') || n === 0) return false;
          return n < 0 ? (km ? 'ទាំងអស់' : 'All') : String(n);
        },
      },
    ],
  },
  {
    group: { en: 'Money and staff', km: 'ហិរញ្ញវត្ថុ និងបុគ្គលិក' },
    rows: [
      { en: 'Accounting, GDT tax, month-end close', km: 'គណនេយ្យ ពន្ធ GDT បិទបញ្ជីចុងខែ', value: (p) => hasModule(p, 'accounting_finance') },
      { en: 'Payroll and HR', km: 'ប្រាក់ខែ និងធនធានមនុស្ស', value: (p) => hasModule(p, 'payroll_hr') },
      { en: 'CRM, forms, meetings, courses', km: 'CRM ទម្រង់ ការប្រជុំ វគ្គសិក្សា', value: (p) => hasModule(p, 'crm') },
    ],
  },
  {
    group: { en: 'AI', km: 'AI' },
    rows: [
      {
        en: 'AI sales agent',
        km: 'ភ្នាក់ងារលក់ AI',
        value: (p, km) =>
          flag(p.entitlements, 'aiAgentAuto') ? (km ? 'ស្នើ + ស្វ័យប្រវត្តិ' : 'Suggest + Auto') : flag(p.entitlements, 'aiSalesAgent') ? (km ? 'ស្នើចម្លើយ' : 'Suggest') : false,
      },
      { en: 'Voice messages in the inbox', km: 'សារសំឡេងក្នុងប្រអប់សារ', value: (p) => flag(p.entitlements, 'voiceInbox') },
    ],
  },
  {
    group: { en: 'Reports and links', km: 'របាយការណ៍ និងការភ្ជាប់' },
    rows: [
      { en: 'Scheduled report email', km: 'ផ្ញើរបាយការណ៍តាមកាលវិភាគ', value: (p) => flag(p.entitlements, 'scheduledReports') },
      { en: 'Custom reports', km: 'របាយការណ៍ផ្ទាល់ខ្លួន', value: (p) => flag(p.entitlements, 'customReports') },
      { en: 'API, webhooks, advanced permissions', km: 'API webhook សិទ្ធិកម្រិតខ្ពស់', value: (p) => flag(p.entitlements, 'apiConnections', false) },
      { en: '"Powered by AutoBooks" on receipts', km: '"Powered by AutoBooks" លើវិក្កយបត្រ', value: (p) => flag(p.entitlements, 'poweredByBranding', false) },
    ],
  },
];

/** Short highlights for a plan card. */
function highlights(p: PublicPlan, km: boolean): string[] {
  const e = p.entitlements;
  const out: string[] = [];
  const users = num(e, 'maxMembers');
  out.push(users < 0 ? (km ? 'អ្នកប្រើមិនកំណត់' : 'Unlimited users') : km ? `អ្នកប្រើ ${users} នាក់` : `${users} user${users === 1 ? '' : 's'}`);
  const branches = num(e, 'maxBranches');
  const wh = num(e, 'maxWarehouses');
  out.push(
    branches < 0
      ? km ? 'សាខា និងឃ្លាំងមិនកំណត់' : 'Unlimited branches and warehouses'
      : km ? `សាខា ${branches} · ឃ្លាំង ${wh}` : `${branches} branch${branches === 1 ? '' : 'es'} · ${wh} warehouse${wh === 1 ? '' : 's'}`,
  );
  const products = num(e, 'maxProducts');
  const sales = num(e, 'maxSalesPerMonth');
  out.push(
    products < 0 && sales < 0
      ? km ? 'ទំនិញ និងការលក់មិនកំណត់' : 'Unlimited products and sales'
      : km ? `ទំនិញ ${limitText(products, km)} · លក់ ${limitText(sales, km)}/ខែ` : `${limitText(products, km)} products · ${limitText(sales, km)} sales a month`,
  );
  const offline = flag(e, 'offlinePos', flag(e, 'posAdvanced'));
  if (offline && flag(e, 'posAdvanced')) out.push(km ? 'POS គ្មានអ៊ីនធឺណិត អេក្រង់អតិថិជន' : 'Offline POS and customer screen');
  else if (offline) out.push(km ? 'លក់បានពេលគ្មានអ៊ីនធឺណិត' : 'Sell with no internet');
  if (flag(e, 'tableOrdering') && p.code === 'ab_starter') out.push(km ? 'កុម្ម៉ង់តាមតុ QR' : 'Table ordering (QR)');
  if (hasModule(p, 'accounting_finance')) out.push(km ? 'គណនេយ្យ ពន្ធ GDT បិទបញ្ជីចុងខែ' : 'Accounting, GDT tax, month-end close');
  const payroll = num(e, 'maxPayrollEmployees');
  if (payroll !== 0 && hasModule(p, 'payroll_hr')) out.push(payroll < 0 ? (km ? 'ប្រាក់ខែមិនកំណត់' : 'Payroll, any number of staff') : km ? `ប្រាក់ខែបុគ្គលិក ${payroll} នាក់` : `Payroll for ${payroll} staff`);
  if (flag(e, 'aiAgentAuto')) out.push(km ? 'AI ឆ្លើយអតិថិជនដោយខ្លួនឯង + សារសំឡេង' : 'AI answers customers itself + voice');
  else if (flag(e, 'aiSalesAgent')) out.push(km ? 'AI ស្នើចម្លើយក្នុងប្រអប់សារ' : 'AI suggests replies in the inbox');
  const ai = num(e, 'maxAiRequestsPerMonth');
  if (p.code !== 'enterprise') out.push(km ? `ការឆ្លើយតប AI ${limitText(ai, km)}/ខែ` : `${limitText(ai, km)} AI replies a month`);
  if (flag(e, 'apiConnections', false) && p.code !== 'enterprise') out.push(km ? 'API webhook របាយការណ៍ផ្ទាល់ខ្លួន' : 'API, webhooks, custom reports');
  if (p.code === 'enterprise') out.push(km ? 'ការរៀបចំ និងជំនួយផ្ទាល់' : 'Own setup and support');
  if (flag(e, 'poweredByBranding', false)) out.push(km ? 'មាន "Powered by AutoBooks" លើវិក្កយបត្រ' : '"Powered by AutoBooks" on receipts');
  return out;
}

export function PlanCards({
  plans,
  cycle,
  km,
  currentCode,
  renderAction,
  khrPerUsd = 4100,
  launch,
}: {
  plans: PublicPlan[];
  cycle: Cycle;
  km: boolean;
  currentCode?: string | null;
  khrPerUsd?: number;
  launch?: LaunchInfo | null;
  renderAction: (p: PublicPlan, isCurrent: boolean) => React.ReactNode;
}) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
      {plans.map((p) => {
        const isCurrent = p.code === currentCode;
        const price = planPrice(p, cycle);
        return (
          <div
            key={p.id}
            className={cx(
              'relative flex flex-col gap-4 rounded-3xl border bg-surface-container-lowest p-5 shadow-sm',
              isCurrent ? 'border-primary ring-2 ring-primary/25' : p.recommended ? 'border-primary/50 ring-2 ring-primary/15' : 'border-outline-variant/25',
            )}
          >
            {p.recommended && !isCurrent && (
              <span className="absolute -top-3 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-primary px-3 py-0.5 text-[10px] font-bold text-white shadow">
                {km ? 'ណែនាំ' : 'Recommended'}
              </span>
            )}
            {isCurrent && (
              <span className="absolute -top-3 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-emerald-600 px-3 py-0.5 text-[10px] font-bold text-white shadow">
                {km ? 'គម្រោងបច្ចុប្បន្ន' : 'Your plan'}
              </span>
            )}
            <div>
              <div className="text-base font-bold text-on-surface">{km && p.nameKm ? p.nameKm : p.name}</div>
              <div className="text-[11px] text-outline">{km ? p.name : p.nameKm}</div>
              <p className="mt-1.5 min-h-[2.5rem] text-[11px] leading-snug text-on-surface-variant">
                {km ? p.targetCustomerKm || p.descriptionKm || p.description : p.targetCustomer || p.description}
              </p>
            </div>
            <div>
              {price.main === null ? (
                <div className="flex items-baseline gap-1">
                  <span className="text-xs text-outline">{km ? 'ចាប់ពី' : 'From'}</span>
                  <span className="text-3xl font-black text-on-surface">${price.from}</span>
                  <span className="text-xs text-outline">/{km ? 'ខែ' : 'mo'}</span>
                </div>
              ) : (
                <div className="flex items-baseline gap-1">
                  <span className="text-3xl font-black text-on-surface">${price.main}</span>
                  <span className="text-xs text-outline">/{km ? 'ខែ' : 'mo'}</span>
                </div>
              )}
              {p.monthlyPriceCents > 0 && (
                <div className="mt-0.5 font-code-mono text-[12px] font-bold text-on-surface-variant">
                  ≈ {khrText(!p.isCustomPrice && cycle === 'ANNUAL' ? p.annualPriceCents / 12 : p.monthlyPriceCents, khrPerUsd)} /{km ? 'ខែ' : 'mo'}
                </div>
              )}
              <div className="mt-0.5 h-4 text-[11px] font-semibold text-emerald-700">
                {p.isCustomPrice
                  ? km ? 'តម្លៃតាមកិច្ចព្រមព្រៀង' : 'Price by agreement'
                  : p.monthlyPriceCents === 0
                    ? km ? 'ឥតគិតថ្លៃជានិច្ច' : 'Free for ever'
                    : price.yearly !== null
                      ? km ? `$${price.yearly} (${khrText(p.annualPriceCents, khrPerUsd)}) ក្នុងមួយឆ្នាំ` : `$${price.yearly} (${khrText(p.annualPriceCents, khrPerUsd)}) a year`
                      : km ? `ឬ $${Math.round(p.annualPriceCents / 100)} ក្នុងមួយឆ្នាំ` : `or $${Math.round(p.annualPriceCents / 100)} a year`}
              </div>
            </div>
            {launch?.active && p.code === 'ab_starter' && (launch.starterSlotsLeft ?? 0) > 0 && launch.starterFirstYearCents ? (
              <div className="rounded-2xl bg-amber-50 px-3 py-2 text-[11px] leading-snug text-amber-950 ring-1 ring-amber-300">
                <div className="font-bold">
                  {km ? 'ការផ្តល់ជូនពេលបើកដំណើរការ' : 'Launch offer'}: ${launch.starterFirstYearCents / 100} {km ? 'សម្រាប់ឆ្នាំដំបូង' : 'for the first year'}
                </div>
                <div className="text-amber-900/90">
                  ≈ {khrText(launch.starterFirstYearCents, khrPerUsd)} ·{' '}
                  {km
                    ? `បង់ប្រចាំឆ្នាំ · នៅសល់ ${launch.starterSlotsLeft} កន្លែង ក្នុងចំណោម ${launch.starterSlots}`
                    : `pay yearly · ${launch.starterSlotsLeft} of ${launch.starterSlots} places left`}
                </div>
              </div>
            ) : null}
            {launch?.active && p.code === 'free' && (
              <div className="rounded-2xl bg-emerald-50 px-3 py-2 text-[11px] font-semibold leading-snug text-emerald-900 ring-1 ring-emerald-200">
                {km ? 'ការផ្តល់ជូនពេលបើកដំណើរការ: លក់មិនកំណត់ ទំនិញ ១,០០០ និងលក់ពេលគ្មានអ៊ីនធឺណិត' : 'Launch offer: unlimited sales, 1,000 products and selling with no internet'}
              </div>
            )}
            <ul className="flex-1 space-y-1.5 border-t border-outline-variant/15 pt-3 text-xs text-on-surface-variant">
              {highlights(p, km).map((h) => (
                <li key={h} className="flex items-start gap-1.5">
                  <Icon name="check" className="mt-px text-[15px] text-primary" />
                  <span>{h}</span>
                </li>
              ))}
            </ul>
            <div>{renderAction(p, isCurrent)}</div>
          </div>
        );
      })}
    </div>
  );
}

export function PlanCompareTable({ plans, km, cycle, khrPerUsd = 4100 }: { plans: PublicPlan[]; km: boolean; cycle: Cycle; khrPerUsd?: number }) {
  return (
    <div className="overflow-x-auto rounded-3xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
      <table className="w-full min-w-[760px] text-left text-xs">
        <thead className="border-b border-outline-variant/20 bg-surface-container-low/60">
          <tr>
            <th className="px-4 py-3 font-bold text-outline">{km ? 'មុខងារ' : 'Feature'}</th>
            {plans.map((p) => {
              const price = planPrice(p, cycle);
              return (
                <th key={p.id} className={cx('px-3 py-3 text-center font-bold text-on-surface', p.recommended && 'bg-primary/[0.06]')}>
                  <div>{km && p.nameKm ? p.nameKm : p.name}</div>
                  <div className="font-code-mono text-[11px] text-primary">
                    {price.main === null ? `${km ? 'ចាប់ពី' : 'from'} $${price.from}` : `$${price.main}/${km ? 'ខែ' : 'mo'}`}
                  </div>
                  {p.monthlyPriceCents > 0 && (
                    <div className="font-code-mono text-[10px] font-semibold text-outline">
                      ≈ {khrText(p.isCustomPrice || cycle !== 'ANNUAL' ? p.monthlyPriceCents : p.annualPriceCents / 12, khrPerUsd)}
                    </div>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {PLAN_ROWS.map((g) => (
            <FragmentRows key={g.group.en} label={km ? g.group.km : g.group.en} span={plans.length + 1}>
              {g.rows.map((r) => (
                <tr key={r.en} className="border-t border-outline-variant/10">
                  <td className="px-4 py-2.5 font-semibold text-on-surface">{km ? r.km : r.en}</td>
                  {plans.map((p) => {
                    const v = r.value(p, km);
                    return (
                      <td key={p.id} className={cx('px-3 py-2.5 text-center', p.recommended && 'bg-primary/[0.04]')}>
                        {v === true ? (
                          <Icon name="check_circle" className="text-[18px] text-emerald-600" />
                        ) : v === false ? (
                          <span className="text-outline">—</span>
                        ) : (
                          <span className="font-code-mono font-bold">{v}</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </FragmentRows>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FragmentRows({ label, span, children }: { label: string; span: number; children: React.ReactNode }) {
  return (
    <>
      <tr className="bg-surface-container-low/40">
        <td colSpan={span} className="px-4 py-2 text-[10px] font-bold uppercase tracking-wider text-outline">
          {label}
        </td>
      </tr>
      {children}
    </>
  );
}

export function AddonsGrid({ addons, km, khrPerUsd = 4100 }: { addons: PlanAddon[]; km: boolean; khrPerUsd?: number }) {
  return (
    <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
      {addons.map((a) => (
        <div key={a.code} className="flex items-center justify-between gap-2 rounded-2xl bg-surface-container-lowest px-4 py-3 text-xs shadow-sm ring-1 ring-outline-variant/15">
          <span className="font-semibold text-on-surface">
            {km ? a.nameKm : a.name}
            {(km ? a.noteKm : a.note) && <span className="block text-[10px] font-semibold text-emerald-700">{km ? a.noteKm : a.note}</span>}
          </span>
          <span className="shrink-0 text-right font-code-mono font-bold text-primary">
            {a.tiersCents
              ? a.tiersCents.map((c) => `$${c / 100}`).join(' / ')
              : `$${(a.monthlyPriceCents ?? 0) / 100}/${km ? 'ខែ' : 'mo'}`}
            <span className="block text-[10px] font-semibold text-outline">
              ≈ {a.tiersCents ? `${khrText(a.tiersCents[0], khrPerUsd)}+` : khrText(a.monthlyPriceCents ?? 0, khrPerUsd)}
            </span>
          </span>
        </div>
      ))}
    </div>
  );
}

/** The plan rules in one short list (trial, upgrade, downgrade, late payment). */
export function PlanRules({ km, trialDays }: { km: boolean; trialDays: number }) {
  const rules = km
    ? [
        `សាកល្បង ${trialDays} ថ្ងៃ ជាមួយមុខងារអាជីវកម្មទាំងអស់ — មិនត្រូវការកាត។ សាកល្បងម្ដងក្នុងមួយអាជីវកម្ម។`,
        'ដំឡើងគម្រោង ប្រើបានភ្លាម។ បន្ថយ ឬបោះបង់ មានប្រសិទ្ធភាពនៅចុងរយៈពេលដែលបានបង់។',
        'បើមិនទាន់បង់ អ្នកនៅប្រើបានធម្មតា ៧ ថ្ងៃ។ បន្ទាប់មកក្រុមហ៊ុនប្តូរទៅគម្រោងឥតគិតថ្លៃ ហើយនៅលក់បាន។',
        'ទិន្នន័យពីមុខងារបង់ប្រាក់ នៅអាចមើល និងនាំចេញបាន។ គ្មានទិន្នន័យណាត្រូវលុបទេ។',
        'បង់ប្រចាំឆ្នាំ = បង់តែ ១០ ខែ។ បង់ដោយ KHQR (Bakong) ជាដុល្លារ ឬជារៀល។',
        'តម្លៃរួមបញ្ចូលអាករលើតម្លៃបន្ថែម (VAT) ១០% រួចហើយ — អ្នកបង់តាមតម្លៃដែលបង្ហាញ។',
      ]
    : [
        `${trialDays}-day trial with every Business feature — no card needed. One trial per business.`,
        'Upgrades work at once. A downgrade or cancel takes effect at the end of the paid period.',
        'If a payment is late you keep normal use for 7 days. After that the company moves to Free and keeps selling.',
        'Records from paid features stay readable and exportable. Nothing is deleted.',
        'Yearly = pay for 10 months. Pay with KHQR (Bakong) in US dollars or riel.',
        'Prices include 10% VAT — you pay the price shown.',
      ];
  return (
    <ul className="grid grid-cols-1 gap-2 text-xs text-on-surface-variant md:grid-cols-2">
      {rules.map((r) => (
        <li key={r} className="flex items-start gap-2 rounded-2xl bg-surface-container-lowest px-4 py-3 shadow-sm ring-1 ring-outline-variant/15">
          <Icon name="info" className="mt-px text-[16px] text-primary" />
          <span>{r}</span>
        </li>
      ))}
    </ul>
  );
}
