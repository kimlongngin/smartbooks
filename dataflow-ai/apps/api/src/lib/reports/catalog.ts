/** The report catalog: categories (as in the Reports menu), every report, industry groups and contributed templates. */
import { prisma, HttpError } from '../core';
import { buildCtx, normalizeBody, type ReportDef, type ReportParams, type ReportResult } from './core';
import { LEDGER_REPORTS } from './ledger';
import { TRADE_REPORTS } from './trade';
import { OPS_REPORTS } from './ops';
import { customDetail, customSummary } from './custom';

export type ModuleCode = 'accounting_finance' | 'sales_commerce' | 'payroll_hr';

export interface ReportCategory {
  key: string;
  title: string;
  titleKm: string;
  hint: string;
  hintKm: string;
  icon: string;
  module: ModuleCode;
}

export const CATEGORIES: ReportCategory[] = [
  { key: 'company', title: 'Company & Financial', titleKm: 'ក្រុមហ៊ុន និងហិរញ្ញវត្ថុ', hint: 'P&L, balance sheet, cash flows', hintKm: 'ចំណេញខាត តារាងតុល្យការ លំហូរសាច់ប្រាក់', icon: 'account_balance', module: 'accounting_finance' },
  { key: 'customers', title: 'Customers & Receivables', titleKm: 'អតិថិជន និងបំណុលត្រូវទារ', hint: 'A/R aging, customer balance, open invoices', hintKm: 'អាយុបំណុល សមតុល្យអតិថិជន វិក្កយបត្រនៅជំពាក់', icon: 'groups', module: 'sales_commerce' },
  { key: 'sales', title: 'Sales', titleKm: 'ការលក់', hint: 'By customer, item, sales rep', hintKm: 'តាមអតិថិជន ទំនិញ អ្នកលក់', icon: 'point_of_sale', module: 'sales_commerce' },
  { key: 'jobs', title: 'Jobs, Time & Mileage', titleKm: 'ការងារ ម៉ោង និងចម្ងាយ', hint: 'Job profitability, estimates vs. actuals, time', hintKm: 'ចំណេញការងារ សម្រង់តម្លៃធៀបជាក់ស្តែង ម៉ោង', icon: 'work_history', module: 'sales_commerce' },
  { key: 'vendors', title: 'Vendors & Payables', titleKm: 'អ្នកផ្គត់ផ្គង់ និងបំណុលត្រូវសង', hint: 'A/P aging, vendor balance, unpaid bills', hintKm: 'អាយុបំណុល សមតុល្យ វិក្កយបត្រមិនទាន់បង់', icon: 'local_shipping', module: 'accounting_finance' },
  { key: 'purchases', title: 'Purchases', titleKm: 'ការទិញ', hint: 'By vendor, item, open POs', hintKm: 'តាមអ្នកផ្គត់ផ្គង់ ទំនិញ ការបញ្ជាទិញនៅចំហ', icon: 'shopping_cart', module: 'accounting_finance' },
  { key: 'inventory', title: 'Inventory', titleKm: 'ស្តុកទំនិញ', hint: 'Valuation, stock status, physical count sheet', hintKm: 'តម្លៃស្តុក ស្ថានភាព សន្លឹករាប់', icon: 'inventory_2', module: 'sales_commerce' },
  { key: 'payroll', title: 'Employees & Payroll', titleKm: 'បុគ្គលិក និងប្រាក់បៀវត្ស', hint: 'Payroll summary, employee earnings, liabilities', hintKm: 'សង្ខេបប្រាក់ខែ ចំណូលបុគ្គលិក បំណុល', icon: 'badge', module: 'payroll_hr' },
  { key: 'banking', title: 'Banking', titleKm: 'ធនាគារ', hint: 'Deposit detail, check detail, reconciliation', hintKm: 'ការដាក់ប្រាក់ មូលប្បទានបត្រ ការផ្ទៀងផ្ទាត់', icon: 'account_balance_wallet', module: 'accounting_finance' },
  { key: 'accountant', title: 'Accountant & Taxes', titleKm: 'គណនេយ្យករ និងពន្ធ', hint: 'Trial balance, GL, journal, audit trail', hintKm: 'តុល្យភាពសាកល្បង សៀវភៅធំ ទិនានុប្បវត្តិ ដានសវនកម្ម', icon: 'calculate', module: 'accounting_finance' },
  { key: 'budgets', title: 'Budgets & Forecasts', titleKm: 'ថវិកា និងការព្យាករ', hint: 'Budget overview, budget vs. actual, forecast', hintKm: 'ថវិកា ធៀបជាក់ស្តែង ការព្យាករ', icon: 'savings', module: 'accounting_finance' },
  { key: 'lists', title: 'List', titleKm: 'បញ្ជី', hint: 'Account listing, item prices, contact lists', hintKm: 'បញ្ជីគណនី តម្លៃទំនិញ ទំនាក់ទំនង', icon: 'list_alt', module: 'accounting_finance' },
  { key: 'industry', title: 'Industry Specific', titleKm: 'តាមប្រភេទអាជីវកម្ម', hint: 'Contractor, manufacturing, retail, nonprofit and more', hintKm: 'សំណង់ ផលិតកម្ម លក់រាយ អង្គការ និងផ្សេងៗ', icon: 'factory', module: 'accounting_finance' },
];

const CUSTOM_REPORTS: ReportDef[] = [
  { key: 'custom-summary', category: 'custom', title: 'Custom Summary Report', titleKm: 'របាយការណ៍សង្ខេបផ្ទាល់ខ្លួន', description: 'Pick what goes down the rows and across the columns.', descriptionKm: 'ជ្រើសជួរដេក និងជួរឈរ', dateMode: 'range', run: customSummary },
  { key: 'custom-detail', category: 'custom', title: 'Custom Transaction Detail Report', titleKm: 'របាយការណ៍ប្រតិបត្តិការផ្ទាល់ខ្លួន', description: 'Pick the columns and filters for a list of transactions.', descriptionKm: 'ជ្រើសជួរឈរ និងតម្រង', dateMode: 'range', filters: ['account'], run: customDetail },
];

export const REPORTS: ReportDef[] = [...LEDGER_REPORTS, ...TRADE_REPORTS, ...OPS_REPORTS, ...CUSTOM_REPORTS];
const BY_KEY = new Map(REPORTS.map((r) => [r.key, r]));

/** Industry groups point to reports in other categories, like QuickBooks' industry-specific menus. */
export const INDUSTRY_GROUPS: Array<{ key: string; title: string; titleKm: string; reports: string[] }> = [
  { key: 'retail', title: 'Retail', titleKm: 'លក់រាយ', reports: ['daily-sales-summary', 'sales-by-channel', 'sales-by-item-summary', 'sales-by-rep-summary', 'inventory-valuation-summary', 'stock-status-by-item'] },
  { key: 'contractor', title: 'Contractor', titleKm: 'អ្នកម៉ៅការ', reports: ['job-profitability', 'estimates-vs-actuals', 'unbilled-time', 'time-by-customer', 'open-invoices', 'unpaid-bills'] },
  { key: 'manufacturing', title: 'Manufacturing & Wholesale', titleKm: 'ផលិតកម្ម និងលក់ដុំ', reports: ['stock-status-by-site', 'open-purchase-orders', 'purchases-by-item-summary', 'inventory-valuation-detail', 'sales-by-customer-summary', 'open-sales-orders'] },
  { key: 'nonprofit', title: 'Nonprofit', titleKm: 'អង្គការមិនរកប្រាក់ចំណេញ', reports: ['income-by-customer', 'expenses-by-vendor', 'budget-vs-actual', 'pnl-prev-year', 'cash-flows'] },
  { key: 'professional', title: 'Professional Services', titleKm: 'សេវាកម្មវិជ្ជាជីវៈ', reports: ['time-by-name', 'unbilled-time', 'ar-aging-summary', 'income-by-customer', 'sales-by-rep-summary', 'collections'] },
];

/** Ready-made report settings shared by AutoBooks (users can add their own by memorizing into the "Contributed" group). */
export const CONTRIBUTED: Array<{ key: string; title: string; titleKm: string; description: string; descriptionKm: string; reportKey: string; params: ReportParams; author: string }> = [
  { key: 'top-items-quarter', title: 'Best-selling items this quarter', titleKm: 'ទំនិញលក់ដាច់ត្រីមាសនេះ', description: 'Sales by item for this quarter with margin.', descriptionKm: 'ការលក់តាមទំនិញ ត្រីមាសនេះ', reportKey: 'sales-by-item-summary', params: { range: 'thisQuarter' }, author: 'AutoBooks' },
  { key: 'top-customers-year', title: 'Top customers this year', titleKm: 'អតិថិជនកំពូលឆ្នាំនេះ', description: 'Sales by customer from 1 January to today.', descriptionKm: 'ការលក់តាមអតិថិជន ពីដើមឆ្នាំ', reportKey: 'sales-by-customer-summary', params: { range: 'thisYearToDate' }, author: 'AutoBooks' },
  { key: 'vat-last-month', title: 'VAT for last month (GDT return)', titleKm: 'អាករខែមុន (ប្រកាសពន្ធ)', description: 'Output and input VAT for the monthly return.', descriptionKm: 'អាករលក់ និងទិញ សម្រាប់ប្រកាសប្រចាំខែ', reportKey: 'vat-summary', params: { range: 'lastMonth' }, author: 'AutoBooks' },
  { key: 'pnl-monthly-year', title: 'Monthly P&L this year', titleKm: 'ចំណេញខាតប្រចាំខែ ឆ្នាំនេះ', description: 'Profit & loss month by month since January.', descriptionKm: 'ចំណេញខាតតាមខែ ពីខែមករា', reportKey: 'pnl-by-month', params: { range: 'thisYearToDate' }, author: 'AutoBooks' },
  { key: 'expense-by-month', title: 'Expenses by account by month', titleKm: 'ចំណាយតាមគណនី តាមខែ', description: 'Every expense account across the months of this year.', descriptionKm: 'គណនីចំណាយ តាមខែ ឆ្នាំនេះ', reportKey: 'custom-summary', params: { range: 'thisYearToDate', options: { rowsBy: 'account', columnsBy: 'month', accountTypes: ['EXPENSE'] } }, author: 'AutoBooks' },
  { key: 'cash-movements', title: 'Cash and bank movements last 30 days', titleKm: 'ចលនាសាច់ប្រាក់ ៣០ ថ្ងៃ', description: 'Register of every cash and bank account.', descriptionKm: 'បញ្ជីគណនីសាច់ប្រាក់ និងធនាគារ', reportKey: 'bank-register', params: { range: 'last30' }, author: 'AutoBooks' },
  { key: 'overdue-customers', title: 'Customers to call today', titleKm: 'អតិថិជនដែលត្រូវទាក់ទងថ្ងៃនេះ', description: 'Overdue invoices with phone numbers.', descriptionKm: 'វិក្កយបត្រហួសកំណត់ ជាមួយលេខទូរស័ព្ទ', reportKey: 'collections', params: { range: 'today' }, author: 'AutoBooks' },
  { key: 'bills-due', title: 'Bills to pay', titleKm: 'វិក្កយបត្រត្រូវបង់', description: 'Unpaid bills by vendor with aging.', descriptionKm: 'វិក្កយបត្រមិនទាន់បង់ តាមអ្នកផ្គត់ផ្គង់', reportKey: 'unpaid-bills', params: { range: 'today' }, author: 'AutoBooks' },
  { key: 'reorder', title: 'Items to reorder', titleKm: 'ទំនិញត្រូវបញ្ជាទិញ', description: 'Stock status with the reorder flag.', descriptionKm: 'ស្ថានភាពស្តុក និងសញ្ញាបញ្ជាទិញ', reportKey: 'stock-status-by-item', params: {}, author: 'AutoBooks' },
  { key: 'payroll-cost-year', title: 'Payroll cost this year', titleKm: 'ចំណាយប្រាក់បៀវត្សឆ្នាំនេះ', description: 'Gross, tax, NSSF and employer cost per employee.', descriptionKm: 'ប្រាក់ដុល ពន្ធ ប.ស.ស តាមបុគ្គលិក', reportKey: 'payroll-summary', params: { range: 'thisYearToDate' }, author: 'AutoBooks' },
  { key: 'manual-journals', title: 'Manual journal entries this month', titleKm: 'ការកត់ត្រាដោយដៃ ខែនេះ', description: 'General journal lines entered by hand, for review.', descriptionKm: 'ការកត់ត្រាដោយដៃ សម្រាប់ពិនិត្យ', reportKey: 'custom-detail', params: { range: 'thisMonthToDate', options: { sourceTypes: ['MANUAL'], fields: ['date', 'num', 'account', 'memo', 'debit', 'credit', 'enteredBy'] } }, author: 'AutoBooks' },
  { key: 'income-by-channel', title: 'Sales by channel by month', titleKm: 'ការលក់តាមឆានែល តាមខែ', description: 'Shop, social and web sales across the months.', descriptionKm: 'ការលក់តាមឆានែល តាមខែ', reportKey: 'custom-summary', params: { range: 'thisYearToDate', options: { rowsBy: 'channel', columnsBy: 'month' } }, author: 'AutoBooks' },
];

export const reportDef = (key: string) => BY_KEY.get(key);
export const categoryOf = (key: string) => CATEGORIES.find((c) => c.key === key);
export function moduleForReport(def: ReportDef): ModuleCode {
  if (def.category === 'custom') return 'accounting_finance';
  if (def.key === 'sales-by-channel' || def.key === 'daily-sales-summary') return 'sales_commerce';
  return categoryOf(def.category)?.module ?? 'accounting_finance';
}

export function catalog() {
  return {
    categories: CATEGORIES.map((c) => ({
      ...c,
      reports: REPORTS.filter((r) => r.category === c.key).map(({ run: _run, ...r }) => ({ ...r, module: moduleForReport(r as ReportDef) })),
    })),
    custom: CUSTOM_REPORTS.map(({ run: _run, ...r }) => r),
    industryGroups: INDUSTRY_GROUPS,
    contributed: CONTRIBUTED,
  };
}

export async function runReport(companyId: string, key: string, params: ReportParams = {}): Promise<ReportResult> {
  const def = BY_KEY.get(key);
  if (!def) throw new HttpError(404, `Unknown report "${key}"`);
  const ctx = buildCtx(companyId, def, params);
  const [body, co] = await Promise.all([def.run(ctx).then(normalizeBody), prisma.company.findUnique({ where: { id: companyId }, select: { name: true, displayName: true } })]);
  const custom = typeof params.options?.title === 'string' && params.options.title.trim() ? String(params.options.title).slice(0, 120) : null;
  return {
    key,
    title: custom ?? def.title,
    titleKm: custom ?? def.titleKm,
    subtitle: body.subtitle ?? '',
    companyName: co?.displayName || co?.name || '',
    generatedAt: new Date().toISOString(),
    basis: 'Accrual Basis',
    params: { ...params, from: ctx.fromYmd ?? undefined, to: ctx.toYmd },
    columns: body.columns,
    rows: body.rows,
    notes: body.notes,
  };
}
