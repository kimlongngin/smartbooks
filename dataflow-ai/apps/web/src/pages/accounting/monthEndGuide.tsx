import { Icon, Modal } from '@/components/ui';
import { cx } from '@/lib/format';

type L = { en: string; km: string };

/** The A → Z walkthrough: what AutoBooks does for you, what you do, and a practical tip — for each step. */
export const GUIDE_STEPS: { n: number; icon: string; title: L; auto: L; you: L; tip: L }[] = [
  {
    n: 1,
    icon: 'point_of_sale',
    title: { en: 'Sales & invoices', km: 'ការលក់ និងវិក្កយបត្រ' },
    auto: {
      en: 'Issues an invoice for every confirmed order that has none, and posts revenue, VAT and the cost of goods. Customer payments go into Cash & Bank.',
      km: 'ចេញវិក្កយបត្រសម្រាប់ការបញ្ជាទិញដែលបានបញ្ជាក់ ហើយកត់ត្រាចំណូល អាករ និងថ្លៃដើមទំនិញ។ ការទូទាត់ចូលសាច់ប្រាក់ និងធនាគារ។',
    },
    you: { en: 'Confirm or cancel orders that are still pending before closing.', km: 'បញ្ជាក់ ឬលុបចោលការបញ្ជាទិញដែលនៅរង់ចាំ មុនបិទខែ។' },
    tip: {
      en: 'Enter the purchase cost on every product — without it, profit looks bigger than it really is.',
      km: 'បញ្ចូលថ្លៃដើមលើផលិតផលនីមួយៗ — បើគ្មាន ប្រាក់ចំណេញនឹងមើលទៅធំជាងការពិត។',
    },
  },
  {
    n: 2,
    icon: 'payments',
    title: { en: 'Collections & bank', km: 'ការប្រមូលប្រាក់ និងធនាគារ' },
    auto: { en: 'Lists customers who owe you for more than 30 days and bank lines not matched yet.', km: 'បង្ហាញអតិថិជនដែលជំពាក់លើស ៣០ ថ្ងៃ និងប្រតិបត្តិការធនាគារមិនទាន់ផ្គូផ្គង។' },
    you: { en: 'Follow up overdue customers. Import your bank statement and match each line.', km: 'តាមដានអតិថិជនហួសកាលកំណត់។ នាំចូលរបាយការណ៍ធនាគារ ហើយផ្គូផ្គងប្រតិបត្តិការ។' },
    tip: { en: 'Send a KHQR pay link with the reminder — customers pay faster when it is one tap.', km: 'ផ្ញើតំណបង់ KHQR ជាមួយការរំលឹក — អតិថិជនបង់លឿនជាងពេលចុចតែម្តង។' },
  },
  {
    n: 3,
    icon: 'receipt_long',
    title: { en: 'Purchases & expenses', km: 'ការទិញ និងចំណាយ' },
    auto: { en: 'Warns about bills still in draft (missing from profit) and bills past due.', km: 'ព្រមានអំពីវិក្កយបត្រព្រាង (មិនទាន់ក្នុងប្រាក់ចំណេញ) និងវិក្កយបត្រហួសកាលកំណត់។' },
    you: { en: 'Record every rent, utility and supplier bill of the month, with the VAT shown on the invoice.', km: 'កត់ត្រាថ្លៃជួល ទឹកភ្លើង និងវិក្កយបត្រអ្នកផ្គត់ផ្គង់ទាំងអស់ ជាមួយអាករលើវិក្កយបត្រ។' },
    tip: {
      en: 'Only VAT invoices with the supplier’s VAT TIN can be claimed as input VAT — keep a photo of each one.',
      km: 'មានតែវិក្កយបត្រអាករដែលមាន TIN របស់អ្នកផ្គត់ផ្គង់ ទើបអាចទាមទារអាករធាតុចូលបាន — រក្សារូបថតនីមួយៗ។',
    },
  },
  {
    n: 4,
    icon: 'inventory_2',
    title: { en: 'Inventory', km: 'ស្តុកទំនិញ' },
    auto: {
      en: 'Compares the stock value in the books with the stock you actually hold, and explains timing differences (shipped not invoiced, invoiced not shipped).',
      km: 'ប្រៀបធៀបតម្លៃស្តុកក្នុងបញ្ជី និងស្តុកជាក់ស្តែង ហើយពន្យល់ភាពខុសគ្នាតាមពេលវេលា។',
    },
    you: { en: 'Do a stock count at month-end. If a real difference remains, review and post the adjustment.', km: 'រាប់ស្តុកនៅចុងខែ។ បើនៅមានភាពខុសគ្នាពិតប្រាកដ ពិនិត្យ និងកត់ត្រាការកែតម្រូវ។' },
    tip: { en: 'Count the 20% of products that make 80% of your sales every month; the rest once a quarter.', km: 'រាប់ផលិតផល ២០% ដែលលក់ច្រើនជាងគេរៀងរាល់ខែ ហើយផ្សេងទៀតរៀងរាល់ត្រីមាស។' },
  },
  {
    n: 5,
    icon: 'badge',
    title: { en: 'Payroll', km: 'ប្រាក់បៀវត្សរ៍' },
    auto: { en: 'Checks that every approved or paid payroll run has its salary expense and payment in the books.', km: 'ពិនិត្យថាបញ្ជីប្រាក់ខែដែលបានអនុម័ត ឬបង់ មានចំណាយ និងការទូទាត់ក្នុងបញ្ជី។' },
    you: { en: 'Approve payroll before month-end. If a run is flagged, choose Re-post or Accept as is (e.g. a duplicate run).', km: 'អនុម័តប្រាក់ខែមុនចុងខែ។ បើមានការព្រមាន ជ្រើស “កត់ត្រាឡើងវិញ” ឬ “ទទួលយក”។' },
    tip: {
      en: 'Don’t reverse payroll entries from Journal Entries — reverse the payroll run itself so both sides stay in step.',
      km: 'កុំដកបញ្ជីប្រាក់ខែពីទំព័រទិនានុប្បវត្តិ — ដកពីបញ្ជីប្រាក់ខែផ្ទាល់ ដើម្បីឱ្យទាំងពីរត្រូវគ្នា។',
    },
  },
  {
    n: 6,
    icon: 'school',
    title: { en: 'Tuition', km: 'ថ្លៃសិក្សា' },
    auto: { en: 'Moves tuition from “deferred” to income day by day as each class is taught.', km: 'ផ្ទេរថ្លៃសិក្សាពី “ពន្យារ” ទៅជាចំណូល តាមថ្ងៃដែលបានបង្រៀន។' },
    you: { en: 'Give every class a start and end date.', km: 'កំណត់ថ្ងៃចាប់ផ្តើម និងបញ្ចប់សម្រាប់ថ្នាក់នីមួយៗ។' },
    tip: { en: 'Fees paid for next month’s class are not this month’s income — that is why they wait.', km: 'ថ្លៃសិក្សាសម្រាប់ថ្នាក់ខែក្រោយ មិនមែនជាចំណូលខែនេះទេ — ហេតុនេះហើយបានជារង់ចាំ។' },
  },
  {
    n: 7,
    icon: 'balance',
    title: { en: 'Books check', km: 'ពិនិត្យបញ្ជី' },
    auto: { en: 'Confirms debits equal credits and flags accounts with impossible balances.', km: 'បញ្ជាក់ថាឥណពន្ធស្មើឥណទាន និងព្រមានពីគណនីដែលមានសមតុល្យមិនប្រក្រតី។' },
    you: { en: 'Nothing, unless something is flagged — then open the General Ledger for that account.', km: 'គ្មានអ្វីត្រូវធ្វើ លុះត្រាមានការព្រមាន — បើកសៀវភៅធំសម្រាប់គណនីនោះ។' },
    tip: { en: 'A negative bank or payable balance almost always means one side of a transaction is missing.', km: 'សមតុល្យធនាគារ ឬត្រូវសងអវិជ្ជមាន ស្ទើរតែជានិច្ចមានន័យថាផ្នែកមួយនៃប្រតិបត្តិការបាត់។' },
  },
  {
    n: 8,
    icon: 'account_balance',
    title: { en: 'Tax (GDT)', km: 'ពន្ធ (អពដ)' },
    auto: {
      en: 'Prepares the monthly return from the books: VAT (sales minus purchases), 1% prepayment of Tax on Profit, and Tax on Salary — in USD and KHR.',
      km: 'រៀបចំលិខិតប្រកាសប្រចាំខែពីបញ្ជី៖ អាករ ប្រាក់រំដោះពន្ធ 1% និងពន្ធលើប្រាក់បៀវត្សរ៍ — ជាដុល្លារ និងរៀល។',
    },
    you: {
      en: 'File and pay on tax.gov.kh before the deadline, then press “Record tax payment” with the references.',
      km: 'ដាក់ និងបង់នៅ tax.gov.kh មុនថ្ងៃផុតកំណត់ រួចចុច “កត់ត្រាការបង់ពន្ធ” ជាមួយលេខយោង។',
    },
    tip: {
      en: 'Add your TIN in Company Profile first. Late filing or payment adds penalties and interest every month.',
      km: 'បញ្ចូល TIN ក្នុងប្រវត្តិក្រុមហ៊ុនជាមុន។ ការដាក់ ឬបង់យឺត នាំឱ្យមានការពិន័យ និងការប្រាក់រៀងរាល់ខែ។',
    },
  },
  {
    n: 9,
    icon: 'lock',
    title: { en: 'Close & lock', km: 'បិទ និងចាក់សោ' },
    auto: { en: 'Locks the month once it has ended and nothing blocking is left, so nobody changes last month by mistake.', km: 'ចាក់សោខែនៅពេលបញ្ចប់ និងគ្មានបញ្ហាធំ ដើម្បីកុំឱ្យនរណាម្នាក់កែខែមុនដោយអចេតនា។' },
    you: { en: 'Print the month report pack for your records, accountant or bank.', km: 'បោះពុម្ពរបាយការណ៍ខែ សម្រាប់ឯកសារ គណនេយ្យករ ឬធនាគារ។' },
    tip: { en: 'Need to change a closed month? Reopen it in Period Closing — the reason is kept in the audit log.', km: 'ត្រូវកែខែដែលបានបិទ? បើកឡើងវិញក្នុង “បិទបញ្ជី” — ហេតុផលត្រូវរក្សាក្នុងកំណត់ហេតុ។' },
  },
];

/** How to fix each check by hand (shown under a check that isn't green). */
export const CHECK_TIPS: Record<string, L> = {
  SALES_NOT_POSTED: {
    en: 'Press the green button, or open the order and click “Issue invoice”. Orders that shouldn’t count — cancel them.',
    km: 'ចុចប៊ូតុងពណ៌បៃតង ឬបើកការបញ្ជាទិញ ហើយចុច “ចេញវិក្កយបត្រ”។ ការបញ្ជាទិញដែលមិនគួររាប់ — លុបចោល។',
  },
  PAYMENTS_NOT_POSTED: { en: 'Press the green button — each payment is posted to Cash or Bank on the day it was received.', km: 'ចុចប៊ូតុងពណ៌បៃតង — ការទូទាត់នីមួយៗត្រូវកត់ត្រានៅថ្ងៃដែលបានទទួល។' },
  SALES_BELOW_COST: {
    en: 'Check the product’s selling price, any discount, and its purchase cost. If it was a planned clearance, press “Accept as is”.',
    km: 'ពិនិត្យតម្លៃលក់ បញ្ចុះតម្លៃ និងថ្លៃដើម។ បើជាការលក់ជម្រះស្តុកដែលបានគ្រោង ចុច “ទទួលយក”។',
  },
  AR_OVERDUE: { en: 'Call or message the customer with a KHQR pay link. Record the payment on the order when it arrives.', km: 'ទាក់ទងអតិថិជនជាមួយតំណ KHQR។ កត់ត្រាការទូទាត់លើការបញ្ជាទិញពេលទទួលបាន។' },
  BANK_UNMATCHED: { en: 'Open Cash & Bank and match each line to a sale, bill or transfer.', km: 'បើកសាច់ប្រាក់ និងធនាគារ ហើយផ្គូផ្គងប្រតិបត្តិការនីមួយៗ។' },
  BILLS_DRAFT: { en: 'Open Payables and approve the bills — expenses and input VAT count only after approval.', km: 'បើកត្រូវសង ហើយអនុម័តវិក្កយបត្រ — ចំណាយ និងអាករធាតុចូលរាប់តែក្រោយអនុម័ត។' },
  BILLS_OVERDUE: { en: 'Pay the supplier and record it on the bill, or agree a new due date.', km: 'បង់អ្នកផ្គត់ផ្គង់ ហើយកត់ត្រាលើវិក្កយបត្រ ឬព្រមព្រៀងថ្ងៃថ្មី។' },
  INVENTORY_GL_GAP: {
    en: 'Count the stock first. If the count is right, post the adjustment. If it is only “timing”, it clears by itself.',
    km: 'រាប់ស្តុកជាមុន។ បើត្រឹមត្រូវ កត់ត្រាការកែតម្រូវ។ បើជា “ពេលវេលា” វានឹងជម្រះដោយខ្លួនឯង។',
  },
  INVENTORY_MISSING_COST: { en: 'Open each product and enter its purchase cost (what you pay the supplier per unit).', km: 'បើកផលិតផលនីមួយៗ ហើយបញ្ចូលថ្លៃដើម (តម្លៃដែលអ្នកបង់ក្នុងមួយឯកតា)។' },
  PAYROLL_NOT_POSTED: {
    en: 'Was the salary really paid? Yes → “Re-post”. Duplicate or never paid → “Accept as is” and give the reason.',
    km: 'តើប្រាក់ខែបានបង់ពិតមែនទេ? បាទ/ចាស → “កត់ត្រាឡើងវិញ”។ ស្ទួន ឬមិនបានបង់ → “ទទួលយក” ហើយផ្តល់ហេតុផល។',
  },
  TUITION_TO_RECOGNIZE: { en: 'Press the green button. Classes without start/end dates can’t be recognised — add the dates.', km: 'ចុចប៊ូតុងពណ៌បៃតង។ ថ្នាក់ដែលគ្មានថ្ងៃចាប់ផ្តើម/បញ្ចប់ — បន្ថែមថ្ងៃ។' },
  TRIAL_BALANCE: { en: 'This should never happen — contact support with the month.', km: 'នេះមិនគួរកើតឡើងទេ — ទាក់ទងផ្នែកជំនួយ។' },
  ODD_BALANCES: { en: 'Open the account in the General Ledger and look for a payment without its invoice (or the reverse).', km: 'បើកគណនីក្នុងសៀវភៅធំ ហើយរកមើលការទូទាត់ដែលគ្មានវិក្កយបត្រ (ឬផ្ទុយមកវិញ)។' },
  TAX_PROFILE: { en: 'Company → Profile → enter the TIN from your GDT patent / VAT certificate.', km: 'ក្រុមហ៊ុន → ប្រវត្តិ → បញ្ចូល TIN ពីប័ណ្ណប៉ាតង់ / វិញ្ញាបនបត្រអាករ។' },
  TAX_RETURN: { en: 'Press the green button whenever the books change — the return is always rebuilt from the ledger.', km: 'ចុចប៊ូតុងពណ៌បៃតងពេលបញ្ជីផ្លាស់ប្តូរ — លិខិតប្រកាសត្រូវបង្កើតឡើងវិញពីបញ្ជី។' },
  TAX_PAYMENT: {
    en: 'Pay on tax.gov.kh (or at ABA/ACLEDA/Canadia with the GDT payment slip), then “Record tax payment”.',
    km: 'បង់នៅ tax.gov.kh (ឬនៅធនាគារជាមួយប័ណ្ណបង់ពន្ធ) រួចចុច “កត់ត្រាការបង់ពន្ធ”។',
  },
  PERIOD_LOCKED: { en: 'Press “Close the month” after the last day; it locks automatically when nothing blocking is left.', km: 'ចុច “បិទខែ” បន្ទាប់ពីថ្ងៃចុងក្រោយ វានឹងចាក់សោដោយស្វ័យប្រវត្តិ។' },
};

export const MONTH_CALENDAR: { when: L; what: L }[] = [
  { when: { en: 'Every day', km: 'រៀងរាល់ថ្ងៃ' }, what: { en: 'Confirm orders, record payments and bills as they happen.', km: 'បញ្ជាក់ការបញ្ជាទិញ កត់ត្រាការទូទាត់ និងវិក្កយបត្រ។' } },
  { when: { en: 'Last day', km: 'ថ្ងៃចុងខែ' }, what: { en: 'Count stock, approve payroll, approve all bills.', km: 'រាប់ស្តុក អនុម័តប្រាក់ខែ និងវិក្កយបត្រ។' } },
  { when: { en: '1st – 10th', km: 'ថ្ងៃ ១ – ១០' }, what: { en: 'Press “Close the month”, review the amber items, print the report pack.', km: 'ចុច “បិទខែ” ពិនិត្យធាតុពណ៌លឿង បោះពុម្ពរបាយការណ៍។' } },
  { when: { en: 'By the 25th', km: 'មុនថ្ងៃ ២៥' }, what: { en: 'File & pay the monthly tax on tax.gov.kh, then record the payment.', km: 'ដាក់ និងបង់ពន្ធប្រចាំខែនៅ tax.gov.kh រួចកត់ត្រាការបង់។' } },
];

export function MonthEndGuideModal({ open, onClose, km }: { open: boolean; onClose: () => void; km: boolean }) {
  const t = (l: L) => (km ? l.km : l.en);
  return (
    <Modal open={open} onClose={onClose} title={km ? 'មគ្គុទ្ទេសក៍បិទខែ A → Z' : 'Month-end guide — from sale to tax payment'} wide>
      <div className="space-y-5 text-sm">
        <p className="text-slate-600">
          {km
            ? 'AutoBooks ធ្វើការងារគណនេយ្យភាគច្រើនដោយស្វ័យប្រវត្តិ។ ខាងក្រោមនេះជាអ្វីដែលវាធ្វើ និងអ្វីដែលអ្នកត្រូវធ្វើ នៅជំហាននីមួយៗ។ អ្នកនឹងទទួលបានការជូនដំណឹងនៅជំហាននីមួយៗ។'
            : 'AutoBooks does most of the bookkeeping for you. Here is what it does and what is left for you at each step. You get a notification (bell) at every step that finishes or needs you.'}
        </p>

        <div>
          <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">{km ? 'ប្រតិទិនប្រចាំខែ' : 'Your monthly rhythm'}</h4>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            {MONTH_CALENDAR.map((c) => (
              <div key={c.when.en} className="rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
                <div className="text-xs font-black text-blue-700">{t(c.when)}</div>
                <div className="mt-1 text-xs text-slate-700">{t(c.what)}</div>
              </div>
            ))}
          </div>
        </div>

        <ol className="space-y-2">
          {GUIDE_STEPS.map((s) => (
            <li key={s.n} className="rounded-2xl border border-slate-100 p-3">
              <div className="flex items-center gap-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-full bg-blue-600 text-xs font-black text-white">{s.n}</span>
                <Icon name={s.icon} className="text-[18px] text-slate-500" />
                <span className="font-bold">{t(s.title)}</span>
              </div>
              <div className="mt-2 grid grid-cols-1 gap-2 text-xs md:grid-cols-3">
                <div>
                  <div className="mb-0.5 font-bold text-emerald-700">{km ? 'AutoBooks ធ្វើ' : 'AutoBooks does'}</div>
                  <div className="text-slate-700">{t(s.auto)}</div>
                </div>
                <div>
                  <div className="mb-0.5 font-bold text-blue-700">{km ? 'អ្នកធ្វើ' : 'You do'}</div>
                  <div className="text-slate-700">{t(s.you)}</div>
                </div>
                <div className="rounded-lg bg-amber-50 p-2">
                  <div className="mb-0.5 flex items-center gap-1 font-bold text-amber-800">
                    <Icon name="lightbulb" className="text-[14px]" /> {km ? 'គន្លឹះ' : 'Tip'}
                  </div>
                  <div className="text-amber-900">{t(s.tip)}</div>
                </div>
              </div>
            </li>
          ))}
        </ol>

        <div className="rounded-2xl bg-slate-50 p-3 text-xs text-slate-700">
          <div className="mb-1 font-bold">{km ? 'ពណ៌មានន័យថា' : 'What the colours mean'}</div>
          <div className="flex flex-wrap gap-4">
            <span className="inline-flex items-center gap-1"><Icon name="check_circle" className="text-[16px] text-emerald-600" /> {km ? 'ល្អ' : 'All good'}</span>
            <span className="inline-flex items-center gap-1"><Icon name="error" className="text-[16px] text-amber-600" /> {km ? 'គួរពិនិត្យ' : 'Worth a look — does not stop closing'}</span>
            <span className="inline-flex items-center gap-1"><Icon name="cancel" className="text-[16px] text-rose-600" /> {km ? 'ត្រូវកែ' : 'Must fix'}</span>
            <span className="inline-flex items-center gap-1"><span className="rounded bg-emerald-600 px-1.5 text-[10px] font-bold text-white">{km ? 'បៃតង' : 'Green'}</span> {km ? 'កែដោយសុវត្ថិភាព' : 'safe automatic fix'}</span>
            <span className="inline-flex items-center gap-1"><span className="rounded bg-amber-500 px-1.5 text-[10px] font-bold text-white">{km ? 'លឿង' : 'Amber'}</span> {km ? 'ប៉ះពាល់ប្រាក់ — សួរអ្នកជាមុន' : 'changes money — asks you first'}</span>
          </div>
        </div>
      </div>
    </Modal>
  );
}

interface NextState {
  period: { status: string; ended: boolean };
  health: { blockers: number };
  checks: { code: string; status: 'PASS' | 'WARN' | 'FAIL'; blocking: boolean; title: string; titleKm: string }[];
  tax: { estimatedTotalTaxUsd: number; dueDate: string; returnId: string | null; paymentStatus: string | null };
}

/** One clear "do this next" line, so the owner never wonders what's left. */
export function NextStepBanner({ s, km, isAdmin, onGuide }: { s: NextState; km: boolean; isAdmin: boolean; onGuide: () => void }) {
  const closed = s.period.status === 'CLOSED' || s.period.status === 'LOCKED';
  const blocker = s.checks.find((c) => c.blocking && c.status === 'FAIL');
  const taxDue = s.tax.estimatedTotalTaxUsd > 0 && s.tax.paymentStatus !== 'PAID';
  const due = s.tax.dueDate.slice(0, 10);
  const amount = `$${s.tax.estimatedTotalTaxUsd.toFixed(2)}`;
  let tone = 'bg-blue-50 text-blue-900 ring-blue-100';
  let icon = 'arrow_forward';
  let text: string;
  if (blocker) {
    tone = 'bg-rose-50 text-rose-900 ring-rose-100';
    icon = 'priority_high';
    text = km ? `បន្ទាប់៖ ${blocker.titleKm} (ពណ៌ក្រហមខាងក្រោម)` : `Next: ${blocker.title.toLowerCase()} — see the red item below.`;
  } else if (!s.tax.returnId && s.period.ended) {
    text = km ? 'បន្ទាប់៖ ចុច “បិទខែ” ដើម្បីរៀបចំលិខិតប្រកាសពន្ធ។' : 'Next: press “Close the month” to prepare the tax return.';
  } else if (!closed && s.period.ended) {
    text = km ? 'បន្ទាប់៖ ចុច “បិទខែ” ដើម្បីចាក់សោខែ។' : 'Next: press “Close the month” to lock it.';
  } else if (taxDue && s.period.ended) {
    icon = 'account_balance';
    text = km
      ? `បន្ទាប់៖ ដាក់ និងបង់ពន្ធ ${amount} នៅ tax.gov.kh មុន ${due} រួចចុច “កត់ត្រាការបង់ពន្ធ”។`
      : `Next: file & pay ${amount} on tax.gov.kh by ${due}, then press “Record tax payment”.`;
  } else if (!s.period.ended) {
    tone = 'bg-slate-50 text-slate-800 ring-slate-200';
    icon = 'schedule';
    text = km
      ? 'ខែកំពុងដំណើរការ — អ្នកអាចចុច “បិទខែ” នៅពេលណាក៏បាន ដើម្បីពិនិត្យ។ វានឹងមិនចាក់សោមុនថ្ងៃចុងខែទេ។'
      : 'Month still running — press “Close the month” any time to check progress; it won’t lock before the last day.';
  } else {
    return null;
  }
  return (
    <div className={cx('flex flex-wrap items-center gap-3 rounded-2xl px-4 py-3 text-sm font-semibold ring-1', tone)}>
      <Icon name={icon} className="text-[20px]" />
      <span className="min-w-0 flex-1">{text}</span>
      {!isAdmin && <span className="text-xs font-normal opacity-80">{km ? 'ត្រូវការសិទ្ធិអ្នកគ្រប់គ្រង' : 'Owner/admin can run the fixes.'}</span>}
      <button type="button" onClick={onGuide} className="inline-flex items-center gap-1 rounded-lg bg-white/70 px-2.5 py-1 text-xs font-bold ring-1 ring-black/5 hover:bg-white">
        <Icon name="menu_book" className="text-[15px]" /> {km ? 'មគ្គុទ្ទេសក៍ A→Z' : 'A→Z guide'}
      </button>
    </div>
  );
}
