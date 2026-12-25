import { create } from 'zustand';
import { cx } from './format';

export type AppLang = 'en' | 'km';

const STORAGE_KEY = 'nexora-lang';
const LANG_EVENT = 'nexora-lang-change';

function readInitialLang(): AppLang {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'km' ? 'km' : 'en';
  } catch {
    return 'en';
  }
}

function applyDocumentLang(lang: AppLang) {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = lang;
  document.body.classList.toggle('font-khmer', lang === 'km');
}

interface LangStore {
  lang: AppLang;
  setLang: (lang: AppLang) => void;
  toggleLang: () => void;
}

const initialLang = readInitialLang();
applyDocumentLang(initialLang);

export const useLangStore = create<LangStore>((set, get) => ({
  lang: initialLang,
  setLang: (lang) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, lang);
    } catch {
      /* ignore */
    }
    applyDocumentLang(lang);
    set({ lang });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent<AppLang>(LANG_EVENT, { detail: lang }));
    }
  },
  toggleLang: () => {
    get().setLang(get().lang === 'km' ? 'en' : 'km');
  },
}));

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) {
      const next: AppLang = e.newValue === 'km' ? 'km' : 'en';
      applyDocumentLang(next);
      useLangStore.setState({ lang: next });
    }
  });
}

/** System-wide Khmer / English hook. */
export function useI18n() {
  const lang = useLangStore((s) => s.lang);
  const setLang = useLangStore((s) => s.setLang);
  const toggleLang = useLangStore((s) => s.toggleLang);
  const km = lang === 'km';
  const t = (en: string, kmText: string) => (km ? kmText : en);
  return { lang, km, setLang, toggleLang, t };
}

/** Compact EN / ខ្មែរ pill switcher for headers and toolbars. */
export function LanguageSwitcher({ tone = 'light', className }: { tone?: 'light' | 'dark'; className?: string }) {
  const { lang, setLang } = useI18n();
  const isDark = tone === 'dark';
  return (
    <div
      role="group"
      aria-label="Language"
      className={cx(
        'inline-flex h-9 items-center rounded-xl p-0.5 text-xs font-semibold',
        isDark ? 'bg-white/10' : 'border border-slate-200 bg-slate-50',
        className,
      )}
    >
      <button
        type="button"
        aria-pressed={lang === 'en'}
        onClick={() => setLang('en')}
        className={cx(
          'inline-flex h-8 items-center rounded-lg px-2.5 text-xs font-semibold transition-colors',
          lang === 'en'
            ? isDark
              ? 'bg-white text-slate-900'
              : 'bg-blue-600 text-white'
            : isDark
              ? 'text-white/75 hover:text-white'
              : 'text-slate-600 hover:text-slate-900',
        )}
      >
        EN
      </button>
      <button
        type="button"
        aria-pressed={lang === 'km'}
        onClick={() => setLang('km')}
        style={{ fontFamily: "'Kantumruy Pro', sans-serif" }}
        className={cx(
          'inline-flex h-8 items-center rounded-lg px-2.5 text-xs font-semibold transition-colors',
          lang === 'km'
            ? isDark
              ? 'bg-white text-slate-900'
              : 'bg-blue-600 text-white'
            : isDark
              ? 'text-white/75 hover:text-white'
              : 'text-slate-600 hover:text-slate-900',
        )}
      >
        ខ្មែរ
      </button>
    </div>
  );
}

/** Khmer translations for sidebar groups, nav items, and common breadcrumbs. */
export const GROUP_KM: Record<string, string> = {
  'Employee Portal': 'ផតថលបុគ្គលិក',
  'Sales & Commerce': 'ការលក់ និងពាណិជ្ជកម្ម',
  CRM: 'គ្រប់គ្រងទំនាក់ទំនងអតិថិជន (CRM)',
  'Customers & Billing': 'អតិថិជន & វិក្កយបត្រ',
  'Stock Management': 'គ្រប់គ្រងស្តុក',
  Education: 'ការអប់រំ និងវគ្គសិក្សា',
  'Accounting & Finance': 'គណនេយ្យ និងហិរញ្ញវត្ថុ',
  'Payroll & HR': 'ប្រាក់បៀវត្ស និងធនធានមនុស្ស',
  'Data & Analytics': 'ទិន្នន័យ និងការវិភាគ',
  Meetings: 'កិច្ចប្រជុំ',
  Documents: 'ឯកសារ និងបោះពុម្ព',
  Workspace: 'ការកំណត់កន្លែងធ្វើការ',
  Tools: 'ឧបករណ៍ប្រព័ន្ធ',
};

export const NAV_KM: Record<string, { label: string; hint?: string }> = {
  '/app/accounting/close': { label: 'បិទខែ (A→Z)', hint: 'ចុចម្តង៖ ការលក់ → បញ្ជី → បង់ពន្ធ' },
  // User portal
  '/app/overview': { label: 'ទិដ្ឋភាពទូទៅ', hint: 'ទំព័រដើម និងសកម្មភាពរហ័ស' },
  '/app/ess': { label: 'ផតថលបុគ្គលិករបស់ខ្ញុំ', hint: 'ចុះវត្តមាន និងសន្លឹកប្រាក់ខែ' },
  '/app/ess/checkin': { label: 'ចុះវត្តមាន និង QR', hint: 'ស្កេន QR ចូល/ចេញធ្វើការ' },
  '/app/ess/attendance': { label: 'វត្តមានរបស់ខ្ញុំ', hint: 'ប្រវត្តិម៉ោងធ្វើការប្រចាំថ្ងៃ' },
  '/app/ess/schedule': { label: 'កាលវិភាគរបស់ខ្ញុំ', hint: 'វេនធ្វើការនាពេលខាងមុខ' },
  '/app/ess/overtime': { label: 'សំណើថែមម៉ោង', hint: 'ដាក់ស្នើ និងតាមដានម៉ោង OT' },
  '/app/ess/leave': { label: 'សំណើច្បាប់ឈប់សម្រាក', hint: 'ស្នើសុំឈប់សម្រាក និងសមតុល្យ' },
  '/app/ess/payslips': { label: 'សន្លឹកប្រាក់ខែរបស់ខ្ញុំ', hint: 'មើល និងទាញយកសន្លឹកប្រាក់ខែ' },
  '/app/ess/team': { label: 'ការអនុម័តក្រុម', hint: 'អនុម័តច្បាប់ និងថែមម៉ោងក្រុម' },
  '/app/ess/profile': { label: 'ប្រវត្តិរូបរបស់ខ្ញុំ', hint: 'ព័ត៌មានផ្ទាល់ខ្លួន និងទំនាក់ទំនង' },

  // Sales & Commerce
  '/app/commerce': { label: 'ការលក់ និងពាណិជ្ជកម្ម', hint: 'ផលិតផល ស្តុក និងការបញ្ជាទិញ' },
  '/app/customers/income-tracker': { label: 'តាមដានចំណូល', hint: 'មិនទាន់ចេញវិក្កយបត្រ មិនទាន់បង់ ហួសកំណត់ និងបានបង់' },
  '/app/customers/statements': { label: 'របាយការណ៍គណនីអតិថិជន', hint: 'សង្ខេបគណនីសម្រាប់បោះពុម្ព ឬផ្ញើ' },
  '/app/customers/batch-invoices': { label: 'វិក្កយបត្រច្រើន', hint: 'គិតថ្លៃដូចគ្នាទៅអតិថិជនច្រើន' },
  '/app/customers/finance-charges': { label: 'លក្ខខណ្ឌ & ការប្រាក់', hint: 'ថ្ងៃកំណត់ & ការប្រាក់លើប្រាក់យឺត' },
  '/app/customers/pricing': { label: 'តម្លៃ & ប្រូម៉ូសិន', hint: 'កម្រិតតម្លៃ ប្រូម៉ូសិន & ប្តូរតម្លៃច្រើន' },
  '/app/sales/fulfillment': { label: 'តារាងរៀបចំដឹកជញ្ជូន', hint: 'ការបញ្ជាទិញណាអាចដឹកបានជាមួយស្តុក' },
  '/app/sales/deliveries': { label: 'ការដឹកជញ្ជូន', hint: 'ផ្ញើ តាមដាន និងបញ្ជាក់ការដឹកដល់អតិថិជន' },
  '/app/reports/sales': { label: 'របាយការណ៍លក់', hint: 'ការលក់ ប្រាក់ចំណេញ ផលិតផល អតិថិជន និងអ្នកលក់' },
  '/app/stock': { label: 'ទិដ្ឋភាពស្តុក', hint: 'ស្តុកតាមឃ្លាំង ទាប និងអស់' },
  '/app/stock/products': { label: 'ផលិតផល', hint: 'បន្ថែម និងកែផលិតផល តម្លៃ និងថ្លៃដើម' },
  '/app/stock/inventory': { label: 'ស្តុក និងរាប់ស្តុក', hint: 'កម្រិតស្តុក បញ្ជាទិញបន្ថែម រាប់ស្តុក និងប្រវត្តិចលនា' },
  '/app/stock/transfers': { label: 'ផ្ទេរស្តុក', hint: 'ផ្លាស់ទីស្តុករវាងឃ្លាំង' },
  '/app/stock/approvals': { label: 'អនុម័តការផ្ទេរ', hint: 'អនុម័ត ឬបដិសេធសំណើ' },
  '/app/stock/reports': { label: 'របាយការណ៍ស្តុក', hint: 'បោះពុម្ព និងនាំចេញ Excel / CSV' },
  '/app/stock/settings': { label: 'ឃ្លាំង និងគោលការណ៍', hint: 'ឃ្លាំង សាខា និងច្បាប់អនុម័ត' },
  '/app/sales-inbox': { label: 'ប្រអប់សារលក់', hint: 'ជជែកផ្ទាល់ជាមួយអតិថិជន' },
  '/app/sales/ai-agent': { label: 'ភ្នាក់ងារលក់ AI', hint: 'ឆ្លើយស្វ័យប្រវត្តិ ការបញ្ជាទិញ និង KHQR' },
  '/app/crm/overview': { label: 'ទិដ្ឋភាព CRM', hint: 'សន្ទស្សន៍លក់ និងឱកាសអតិថិជន' },
  '/app/crm/leads': { label: 'អតិថិជនសក្តានុពល', hint: 'កត់ត្រា និងតាមដានអតិថិជនថ្មី' },
  '/app/crm/pipeline': { label: 'ដំណើរការលក់', hint: 'តាមដានដំណាក់កាលកិច្ចព្រមព្រៀង' },
  '/app/crm/customers': { label: 'អតិថិជន 360°', hint: 'ប្រវត្តិ និងការទិញរបស់អតិថិជន' },
  '/app/crm/tasks': { label: 'ការងារ និងការតាមដាន', hint: 'កំណត់ត្រា និងការរំលឹកទំនាក់ទំនង' },
  '/app/sales-invoices': { label: 'វិក្កយបត្រលក់ / POS', hint: 'បង្កើត និងបោះពុម្ពវិក្កយបត្រ' },
  '/app/social': { label: 'ការផ្សព្វផ្សាយសង្គម', hint: 'បង្ហោះ និងតាមដានមតិយោបល់' },

  // Education
  '/app/tuition': { label: 'វគ្គសិក្សាខ្លី', hint: 'ថ្នាក់រៀន សិស្ស និងថ្លៃសិក្សា' },

  // Accounting & Finance
  '/app/accounting': { label: 'ទិដ្ឋភាពហិរញ្ញវត្ថុ', hint: 'លំហូរសាច់ប្រាក់ ចំណេញខាត' },
  '/app/accounting/coa': { label: 'តារាងគណនី (COA)', hint: 'គ្រប់គ្រងលេខកូដគណនី' },
  '/app/accounting/journals': { label: 'កំណត់ហេតុគណនេយ្យ', hint: 'បញ្ចូលប្រតិបត្តិការទ្វេភាគី' },
  '/app/accounting/ar': { label: 'គណនីត្រូវទទួល (AR)', hint: 'វិក្កយបត្រអតិថិជនជំពាក់' },
  '/app/accounting/ap': { label: 'គណនីត្រូវសង (AP)', hint: 'វិក្កយបត្រអ្នកផ្គត់ផ្គង់' },
  '/app/accounting/bank': { label: 'សាច់ប្រាក់ និងធនាគារ', hint: 'គណនីធនាគារ និងផ្ទៀងផ្ទាត់' },
  '/app/accounting/expenses': { label: 'ការគ្រប់គ្រងចំណាយ', hint: 'កត់ត្រា និងចាត់ថ្នាក់ចំណាយ' },
  '/app/accounting/ledger': { label: 'សៀវភៅធំ (GL)', hint: 'ប្រវត្តិចលនាគណនីលម្អិត' },
  '/app/accounting/reports': { label: 'របាយការណ៍ហិរញ្ញវត្ថុ', hint: 'តារាងតុល្យការ និងចំណេញខាត' },
  '/app/tax': { label: 'មជ្ឈមណ្ឌលពន្ធ (GDT)', hint: 'ប្រកាសពន្ធប្រចាំខែ VAT/WHT' },
  '/app/accounting/periods': { label: 'ការបិទបញ្ជីប្រចាំខែ', hint: 'ចាក់សោខែគណនេយ្យដែលបានបិទ' },
  '/app/accounting/settings': { label: 'ការកំណត់គណនេយ្យ', hint: 'ឆ្នាំសារពើពន្ធ និងគណនីលំនាំដើម' },

  // Payroll & HR
  '/app/payroll': { label: 'ទិដ្ឋភាពប្រាក់បៀវត្ស', hint: 'ចំនួនបុគ្គលិក និងប្រាក់ខែប្រចាំខែ' },
  '/app/hr-config': { label: 'ការកំណត់ធនធានមនុស្ស', hint: 'នាយកដ្ឋាន សាខា និងវេនធ្វើការ' },
  '/app/payroll/employees': { label: 'បញ្ជីបុគ្គលិក', hint: 'កំណត់ត្រា និងកិច្ចសន្យាបុគ្គលិក' },
  '/app/attendance': { label: 'វត្តមាន និងថែមម៉ោង', hint: 'កំណត់ត្រាវត្តមាន QR និង OT' },
  '/app/payroll/leave': { label: 'ការគ្រប់គ្រងច្បាប់ឈប់', hint: 'សំណើច្បាប់ និងសមតុល្យឈប់' },
  '/app/payroll/components': { label: 'ការកំណត់ប្រាក់ខែ', hint: 'ប្រាក់ឧបត្ថម្ភ និងការកាត់ប្រាក់' },
  '/app/payroll/runs': { label: 'ការគណនាប្រាក់បៀវត្ស', hint: 'ដំណើរការគណនាប្រាក់ខែប្រចាំខែ' },
  '/app/payroll/approvals': { label: 'ការអនុម័តប្រាក់បៀវត្ស', hint: 'ពិនិត្យ និងអនុម័តបញ្ជីប្រាក់ខែ' },
  '/app/payroll/payments': { label: 'ការទូទាត់ប្រាក់ខែ', hint: 'ការផ្ទេរប្រាក់ និងនាំចេញធនាគារ' },
  '/app/payroll/payslips': { label: 'សន្លឹកប្រាក់ខែ (PDF)', hint: 'បង្កើត និងចែករំលែកសន្លឹកប្រាក់ខែ' },
  '/app/payroll/tax-nssf': { label: 'ពន្ធប្រាក់ខែ និង ប.ស.ស', hint: 'របាយការណ៍ TOS និង NSSF' },
  '/app/payroll/analytics': { label: 'ការវិភាគប្រាក់បៀវត្ស', hint: 'និន្នាការចំណាយបុគ្គលិក' },
  '/app/automation': { label: 'ស្វ័យប្រវត្តិកម្ម និងរបាយការណ៍', hint: 'ការជូនដំណឹង និងរបាយការណ៍ស្វ័យប្រវត្តិ' },
  '/app/payroll/settings': { label: 'ការកំណត់ប្រាក់បៀវត្ស', hint: 'វដ្តបើកប្រាក់ខែ និងច្បាប់ពន្ធ' },

  // Data & BI Analytics
  '/app/dashboards': { label: 'ផ្ទាំងគ្រប់គ្រង (BI)', hint: 'ផ្ទាំងសន្ទស្សន៍ KPI អន្តរកម្ម' },
  '/app/datasets': { label: 'សំណុំទិន្នន័យ', hint: 'រុករក និងសួរតារាងទិន្នន័យ' },
  '/app/upload': { label: 'ផ្ទុកឡើងទិន្នន័យ', hint: 'នាំចូលឯកសារ Excel ឬ CSV' },
  '/app/merge': { label: 'បញ្ចូលឯកសារ Excel', hint: 'បង្រួមសៀវភៅ Excel ច្រើនចូលគ្នា' },
  '/app/forms': { label: 'ទម្រង់ឆ្លាតវៃ', hint: 'បង្កើតទម្រង់ និងការអនុម័ត' },
  '/app/ai-studio': { label: 'AI Studio', hint: 'វិភាគទិន្នន័យស្វ័យប្រវត្តិដោយ AI' },
  '/app/templates': { label: 'គំរូផ្ទាំងគ្រប់គ្រង', hint: 'គំរូផ្ទាំងគ្រប់គ្រងស្រាប់' },
  '/app/history': { label: 'ប្រវត្តិផ្ទុកឡើង', hint: 'ប្រវត្តិការនាំចូល និង ETL' },

  // Documents
  '/app/documents': { label: 'ស្ទូឌីយោឯកសារ', hint: 'រចនា និងបោះពុម្ពឯកសារ' },
  '/app/meetings': { label: 'កិច្ចប្រជុំទាំងអស់', hint: 'ថត កិច្ចប្រជុំ និងកំណត់ត្រា' },
  '/app/meetings/live': { label: 'កត់ត្រាផ្ទាល់', hint: 'ថត និងបំលែងសំឡេងពេលកំពុងនិយាយ' },
  '/app/meetings/upload': { label: 'ផ្ទុក SRT / សំឡេង', hint: 'បំលែងការថតសំឡេង ឬចំណងជើងរងទៅជាអត្ថបទ' },

  // Workspace
  '/app/company-setup': { label: 'ការកំណត់ក្រុមហ៊ុន', hint: 'ស្លាកសញ្ញា លេខពន្ធ និងព័ត៌មាន' },
  '/app/companies': { label: 'ក្រុមហ៊ុនទាំងអស់', hint: 'ប្តូរ ឬបង្កើតក្រុមហ៊ុនថ្មី' },
  '/app/billing': { label: 'ការទូទាត់ និងគម្រោង', hint: 'គម្រោង ម៉ូឌុល និងវិក្កយបត្រ' },
  '/app/settings': { label: 'គណនីរបស់ខ្ញុំ', hint: 'ប្រវត្តិរូប និងសុវត្ថិភាព' },

  // Admin portal
  '/admin/overview': { label: 'ទិដ្ឋភាពទូទៅ' },
  '/admin/users': { label: 'អ្នកប្រើប្រាស់' },
  '/admin/upload-staging': { label: 'សំណុំទិន្នន័យ' },
  '/admin/pipelines': { label: 'ដំណើរការ ETL' },
  '/admin/schema': { label: 'រចនាសម្ព័ន្ធ DB' },
  '/admin/dashboard-builder': { label: 'ផ្ទាំងគ្រប់គ្រង' },
  '/admin/templates': { label: 'គំរូ' },
  '/admin/forms': { label: 'ទម្រង់ឆ្លាតវៃ' },
  '/admin/subscriptions': { label: 'ការជាវ និង MRR' },
  '/admin/settings?tab=logs': { label: 'កំណត់ហេតុប្រព័ន្ធ' },
  '/admin/settings': { label: 'ការកំណត់' },
  '/admin/catalog': { label: 'កាតាឡុក' },
  '/admin/schema-migrations': { label: 'ការផ្លាស់ប្តូរ DB' },
  '/admin/widget-patches': { label: 'Widget Patches' },
  '/admin/materialized-views/sales.mv_monthly_sales': { label: 'ទិដ្ឋភាពទិន្នន័យ' },
};
