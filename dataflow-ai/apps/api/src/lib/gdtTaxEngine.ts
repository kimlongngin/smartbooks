import { prisma } from './core';
import { getTaxMode, type TaxMode } from './taxMode';

export interface GdtOfficialService {
  id: string;
  category: 'FILING' | 'PAYMENT' | 'PREFILING' | 'CERTIFICATE' | 'ANNOUNCEMENTS';
  title: string;
  titleKm: string;
  description: string;
  descriptionKm: string;
  url: string;
  domain: string;
  isOfficialGovernmentSite: true;
  icon: string;
}

export const GDT_OFFICIAL_SERVICES: GdtOfficialService[] = [
  {
    id: 'monthly-efiling',
    category: 'FILING',
    title: 'Monthly Tax e-Filing (GDT Portal Login)',
    titleKm: 'ប្រព័ន្ធប្រកាសពន្ធប្រចាំខែ (e-Filing)',
    description: 'Sign in directly to the official GDT Online Portal for Monthly Tax e-Filing (VAT, 1% PToI, WHT, Tax on Salary).',
    descriptionKm: 'ចូលផ្ទាល់ទៅប្រព័ន្ធប្រកាសពន្ធប្រចាំខែផ្លូវការរបស់ពន្ធដារ (អតប ប្រាក់រំដោះពន្ធ ១% ពន្ធកាត់ទុក និងពន្ធលើប្រាក់បៀវត្ស)។',
    url: 'https://owp.tax.gov.kh/gdtowpcoreweb/login',
    domain: 'owp.tax.gov.kh/gdtowpcoreweb/login',
    isOfficialGovernmentSite: true,
    icon: 'upload_file',
  },
  {
    id: 'annual-toi-efiling',
    category: 'FILING',
    title: 'Annual Tax on Income (ToI) e-Filing',
    titleKm: 'ប្រព័ន្ធប្រកាសពន្ធលើប្រាក់ចំណូលប្រចាំឆ្នាំ (ToI)',
    description: 'Sign in to the official GDT Online Portal to file Annual Tax on Income (ToI) declarations (due March 31).',
    descriptionKm: 'ចូលប្រព័ន្ធផ្លូវការដើម្បីដាក់លិខិតប្រកាសពន្ធលើប្រាក់ចំណូលប្រចាំឆ្នាំ (ផុតកំណត់ថ្ងៃទី ៣១ មីនា)។',
    url: 'https://owp.tax.gov.kh/gdtowpcoreweb/login',
    domain: 'owp.tax.gov.kh/gdtowpcoreweb/login',
    isOfficialGovernmentSite: true,
    icon: 'account_balance',
  },
  {
    id: 'gdt-epayment',
    category: 'PAYMENT',
    title: 'GDT e-Services & e-Payment',
    titleKm: 'សេវាអេឡិចត្រូនិក និងការបង់ពន្ធ (e-Payment)',
    description: 'Official GDT e-Services hub for e-Payment, HomeTax, Tax Prefiling, and desktop filing tools.',
    descriptionKm: 'មជ្ឈមណ្ឌលសេវាអេឡិចត្រូនិកផ្លូវការរបស់ពន្ធដារ (e-Payment, HomeTax, Tax Prefiling)។',
    url: 'https://www.tax.gov.kh/en/e-service',
    domain: 'www.tax.gov.kh/en/e-service',
    isOfficialGovernmentSite: true,
    icon: 'payments',
  },
  {
    id: 'gdt-ecommerce',
    category: 'PREFILING',
    title: 'GDT e-Commerce Tax Portal',
    titleKm: 'ប្រព័ន្ធពន្ធពាណិជ្ជកម្មអេឡិចត្រូនិក (e-Commerce)',
    description: 'Official GDT e-Commerce VAT registration and filing portal.',
    descriptionKm: 'ប្រព័ន្ធចុះបញ្ជី និងប្រកាសអតប ពាណិជ្ជកម្មអេឡិចត្រូនិកផ្លូវការ។',
    url: 'https://ec.tax.gov.kh/',
    domain: 'ec.tax.gov.kh',
    isOfficialGovernmentSite: true,
    icon: 'shopping_bag',
  },
  {
    id: 'gdt-exchange-rate',
    category: 'CERTIFICATE',
    title: 'Official GDT / NBC Exchange Rates',
    titleKm: 'អត្រាប្តូរប្រាក់ផ្លូវការ (GDT / NBC)',
    description: 'Check official monthly and daily KHR/USD exchange rates published by GDT for tax declarations.',
    descriptionKm: 'ពិនិត្យអត្រាប្តូរប្រាក់ប្រចាំថ្ងៃ និងប្រចាំខែផ្លូវការរបស់ពន្ធដារសម្រាប់ការប្រកាសពន្ធ។',
    url: 'https://www.tax.gov.kh/en/exchange-rate',
    domain: 'www.tax.gov.kh/en/exchange-rate',
    isOfficialGovernmentSite: true,
    icon: 'currency_exchange',
  },
  {
    id: 'gdt-announcements',
    category: 'ANNOUNCEMENTS',
    title: 'Official GDT Instructions & Announcements',
    titleKm: 'សេចក្តីជូនដំណឹង និងសេចក្តីណែនាំផ្លូវការ',
    description: 'Read official Prakas, tax regulations, and GDT compliance announcements.',
    descriptionKm: 'អានប្រកាស សេចក្តីណែនាំ និងសេចក្តីជូនដំណឹងផ្លូវការពីអគ្គនាយកដ្ឋានពន្ធដារ។',
    url: 'https://www.tax.gov.kh/en/categories/announcements',
    domain: 'www.tax.gov.kh/en/categories/announcements',
    isOfficialGovernmentSite: true,
    icon: 'campaign',
  },
];

export const GDT_API_STATUS = {
  mode: 'MANUAL_ASSISTED_OFFICIAL_LINKS' as const,
  officialThirdPartyFilingApiAvailable: false,
  officialWebsite: 'https://www.tax.gov.kh',
  officialEServiceDirectory: 'https://www.tax.gov.kh/en/e-service',
  summary:
    'Cambodia GDT does not currently offer a public third-party API for direct e-Filing submission. AutoBooks prepares validated GDT-ready tax reports, tracks accountant approval, opens official tax.gov.kh portals in a new tab without collecting GDT passwords, and stores official filing confirmations & receipts.',
  summaryKm:
    'អគ្គនាយកដ្ឋានពន្ធដារកម្ពុជាមិនទាន់ផ្តល់ API សាធារណៈសម្រាប់ដាក់លិខិតប្រកាសពន្ធដោយស្វ័យប្រវត្តិទេ។ AutoBooks ជួយរៀបចំរបាយការណ៍ពន្ធ ផ្ទៀងផ្ទាត់ទិន្នន័យ បើកគេហទំព័រផ្លូវការ tax.gov.kh ក្នុងផ្ទាំងថ្មីដោយមិនស្នើសុំពាក្យសម្ងាត់ និងរក្សាទុកបង្កាន់ដៃបញ្ជាក់ផ្លូវការ។',
};

export interface CambodiaTaxRuleSet {
  code: string;
  label: string;
  effectiveFrom: string;
  vatRate: number;
  prepaymentToiRate: number;
  annualToiRate: number;
  minimumTaxRate: number;
  defaultWhtRate: number;
  defaultNbcExchangeRate: number;
  monthlyEfilingDeadlineDay: number;
  annualToiDeadlineMonthDay: string;
}

export const KH_TAX_RULES: Record<string, CambodiaTaxRuleSet> = {
  KH_TAX_2026_V1: {
    code: 'KH_TAX_2026_V1',
    label: 'Cambodia Tax Rules 2026 (Law on Taxation — VAT 10%, PToI 1%, ToI 20%)',
    effectiveFrom: '2026-01-01',
    vatRate: 0.1,
    prepaymentToiRate: 0.01,
    annualToiRate: 0.2,
    minimumTaxRate: 0.01,
    defaultWhtRate: 0.1,
    defaultNbcExchangeRate: 4100,
    monthlyEfilingDeadlineDay: 25,
    annualToiDeadlineMonthDay: '03-31',
  },
};

export function computeDueDate(returnType: string, periodKey: string, rule: CambodiaTaxRuleSet): Date {
  if (returnType === 'ANNUAL_TOI') {
    const yr = Number(periodKey.slice(0, 4)) || new Date().getUTCFullYear();
    return new Date(`${yr + 1}-${rule.annualToiDeadlineMonthDay}T17:00:00Z`);
  }
  const [yStr, mStr] = periodKey.split('-');
  const y = Number(yStr) || new Date().getUTCFullYear();
  const m = Number(mStr) || new Date().getUTCMonth() + 1;
  const nextMonth = m === 12 ? 1 : m + 1;
  const nextYear = m === 12 ? y + 1 : y;
  return new Date(`${nextYear}-${String(nextMonth).padStart(2, '0')}-${String(rule.monthlyEfilingDeadlineDay).padStart(2, '0')}T17:00:00Z`);
}

/**
 * Progressive Cambodia Tax on Salary (ToS) estimate for aggregate monthly payroll in USD
 * (converts to KHR using NBC exchange rate; exempt below 1,500,000 KHR).
 */
function estimateTosUsd(payrollUsd: number, nbcRate: number): number {
  if (payrollUsd <= 0) return 0;
  const khr = payrollUsd * nbcRate;
  let taxKhr = 0;
  if (khr <= 1_500_000) taxKhr = 0;
  else if (khr <= 2_000_000) taxKhr = (khr - 1_500_000) * 0.05;
  else if (khr <= 8_500_000) taxKhr = 25_000 + (khr - 2_000_000) * 0.1;
  else if (khr <= 12_500_000) taxKhr = 675_000 + (khr - 8_500_000) * 0.15;
  else taxKhr = 1_275_000 + (khr - 12_500_000) * 0.2;
  return Math.round((taxKhr / nbcRate) * 100) / 100;
}

export interface TaxValidationIssue {
  severity: 'ERROR' | 'WARNING';
  code: string;
  field: string;
  message: string;
}

export function calculateCambodiaTaxEstimate(params: {
  returnType: 'MONTHLY_TAX' | 'ANNUAL_TOI' | 'VAT_RETURN' | 'WHT_RETURN' | 'TOS_PAYROLL';
  ruleVersionCode?: string;
  nbcExchangeRate?: number;
  grossSalesUsd: number;
  taxablePurchasesUsd: number;
  payrollExpenseUsd: number;
  whtBaseUsd: number;
  companyTin?: string | null;
  /** NO_VAT: not VAT-registered (no output / input VAT). BOTH: VAT only on the sales that charged it. */
  taxMode?: TaxMode;
  /** Sales that carry VAT (used when taxMode is BOTH). Defaults to all sales. */
  vatableSalesUsd?: number;
}) {
  const rule = KH_TAX_RULES[params.ruleVersionCode ?? 'KH_TAX_2026_V1'] ?? KH_TAX_RULES.KH_TAX_2026_V1;
  const nbcRate = params.nbcExchangeRate && params.nbcExchangeRate > 0 ? Math.round(params.nbcExchangeRate) : rule.defaultNbcExchangeRate;
  const round2 = (n: number) => Math.round(n * 100) / 100;

  const grossSales = Math.max(0, Number(params.grossSalesUsd || 0));
  const purchases = Math.max(0, Number(params.taxablePurchasesUsd || 0));
  const payroll = Math.max(0, Number(params.payrollExpenseUsd || 0));
  const whtBase = Math.max(0, Number(params.whtBaseUsd || 0));

  const vatRegistered = params.taxMode !== 'NO_VAT';
  const vatBase = params.taxMode === 'BOTH' && params.vatableSalesUsd !== undefined ? Math.max(0, Math.min(grossSales, params.vatableSalesUsd)) : grossSales;
  const outputVatUsd = vatRegistered ? round2(vatBase * rule.vatRate) : 0;
  const inputVatUsd = vatRegistered ? round2(purchases * rule.vatRate) : 0;
  const netVatPayableUsd = round2(Math.max(0, outputVatUsd - inputVatUsd));

  let prepaymentToiUsd = 0;
  let whtPayableUsd = 0;
  let tosPayableUsd = 0;
  let estimatedTotalTaxUsd = 0;

  if (params.returnType === 'ANNUAL_TOI') {
    const netProfit = Math.max(0, grossSales - purchases - payroll);
    const toiAt20 = round2(netProfit * rule.annualToiRate);
    const minTaxAt1 = round2(grossSales * rule.minimumTaxRate);
    prepaymentToiUsd = Math.max(toiAt20, minTaxAt1);
    estimatedTotalTaxUsd = prepaymentToiUsd;
  } else if (params.returnType === 'VAT_RETURN') {
    estimatedTotalTaxUsd = netVatPayableUsd;
  } else if (params.returnType === 'WHT_RETURN') {
    whtPayableUsd = round2(whtBase * rule.defaultWhtRate);
    estimatedTotalTaxUsd = whtPayableUsd;
  } else if (params.returnType === 'TOS_PAYROLL') {
    tosPayableUsd = estimateTosUsd(payroll, nbcRate);
    estimatedTotalTaxUsd = tosPayableUsd;
  } else {
    // MONTHLY_TAX combined declaration (VAT + 1% PToI + WHT + ToS)
    prepaymentToiUsd = round2(grossSales * rule.prepaymentToiRate);
    whtPayableUsd = round2(whtBase * rule.defaultWhtRate);
    tosPayableUsd = estimateTosUsd(payroll, nbcRate);
    estimatedTotalTaxUsd = round2(netVatPayableUsd + prepaymentToiUsd + whtPayableUsd + tosPayableUsd);
  }

  const estimatedTotalTaxKhr = BigInt(Math.round(estimatedTotalTaxUsd * nbcRate));

  const validationIssues: TaxValidationIssue[] = [];
  if (!params.companyTin || !params.companyTin.trim()) {
    validationIssues.push({
      severity: 'ERROR',
      code: 'MISSING_TIN',
      field: 'taxIdentifier',
      message: vatRegistered
        ? 'Company GDT Tax Identification Number (TIN / VAT TIN) is missing in Company Profile.'
        : 'Company GDT Tax Identification Number (TIN) is missing in Company Profile.',
    });
  }
  if (nbcRate < 3500 || nbcRate > 4500) {
    validationIssues.push({
      severity: 'WARNING',
      code: 'UNUSUAL_NBC_RATE',
      field: 'nbcExchangeRate',
      message: `NBC exchange rate (${nbcRate} KHR/USD) is outside typical range (3,500–4,500). Verify official GDT monthly rate.`,
    });
  }
  if (params.grossSalesUsd < 0 || params.taxablePurchasesUsd < 0 || params.payrollExpenseUsd < 0 || params.whtBaseUsd < 0) {
    validationIssues.push({
      severity: 'ERROR',
      code: 'NEGATIVE_AMOUNT',
      field: 'amounts',
      message: 'Taxable base amounts cannot be negative.',
    });
  }
  if (inputVatUsd > outputVatUsd && (params.returnType === 'MONTHLY_TAX' || params.returnType === 'VAT_RETURN')) {
    validationIssues.push({
      severity: 'WARNING',
      code: 'VAT_CREDIT_CARRYFORWARD',
      field: 'inputVatUsd',
      message: `Input VAT ($${inputVatUsd.toFixed(2)}) exceeds Output VAT ($${outputVatUsd.toFixed(2)}). Excess VAT credit carries forward.`,
    });
  }
  if (grossSales === 0 && purchases === 0 && payroll === 0 && whtBase === 0) {
    validationIssues.push({
      severity: 'WARNING',
      code: 'NIL_RETURN',
      field: 'grossSalesUsd',
      message: 'All taxable bases are $0.00 — confirm if filing a Nil Return on GDT e-Filing.',
    });
  }

  return {
    ruleVersionCode: rule.code,
    nbcExchangeRate: nbcRate,
    grossSalesUsd: grossSales,
    taxablePurchasesUsd: purchases,
    payrollExpenseUsd: payroll,
    whtBaseUsd: whtBase,
    outputVatUsd,
    inputVatUsd,
    netVatPayableUsd,
    prepaymentToiUsd,
    whtPayableUsd,
    tosPayableUsd,
    estimatedTotalTaxUsd,
    estimatedTotalTaxKhr,
    validationIssues,
    taxMode: params.taxMode ?? 'VAT',
    vatableSalesUsd: round2(vatBase),
  };
}

/**
 * Automatically aggregates workspace business records from approved Smart Forms
 * and uploaded Excel/CSV Datasets for a given tax reporting period (YYYY-MM or YYYY).
 */
export async function aggregateWorkspaceTaxSources(companyId: string, periodKey: string) {
  const isAnnual = /^\d{4}$/.test(periodKey);
  const start = isAnnual ? new Date(`${periodKey}-01-01T00:00:00Z`) : new Date(`${periodKey}-01T00:00:00Z`);
  const end = isAnnual
    ? new Date(`${periodKey}-12-31T23:59:59.999Z`)
    : new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0, 23, 59, 59, 999));

  const [formRows, datasetsCount, salesOrders, courseDocs] = await Promise.all([
    prisma.smartFormAnalyticalRow.findMany({
      where: { companyId, recordDate: { gte: start, lte: end } },
      include: { form: { select: { id: true, name: true, category: true } } },
      take: 5000,
    }),
    prisma.dataset.count({ where: { companyId } }),
    prisma.salesOrder.findMany({
      where: { companyId, status: { notIn: ['CANCELLED', 'REFUNDED'] }, orderDate: { gte: start, lte: end } },
      include: { items: { select: { quantity: true, unitCost: true } } },
      take: 5000,
    }),
    prisma.generatedDocument.findMany({
      where: {
        companyId,
        docType: { in: ['SCHOOL_REGISTRATION', 'TUITION_RECEIPT'] },
        status: { not: 'VOIDED' },
        createdAt: { gte: start, lte: end },
      },
      take: 5000,
    }),
  ]);

  let smartFormSalesUsd = 0;
  let taxablePurchasesUsd = 0;
  let payrollExpenseUsd = 0;
  const formSources = new Map<string, { id: string; name: string; category: string; rows: number }>();

  for (const row of formRows) {
    const cat = row.form.category.toLowerCase();
    const m = (row.measures ?? {}) as Record<string, number>;
    const amount =
      Number(m.total_sales ?? m.amount_usd ?? m.amount ?? m.revenue ?? m.total ?? 0) || 0;

    if (cat.includes('sale') || cat.includes('retail') || cat.includes('revenue')) {
      smartFormSalesUsd += amount;
    } else if (cat.includes('finance') || cat.includes('expense') || cat.includes('procurement') || cat.includes('purchase')) {
      taxablePurchasesUsd += amount;
    } else if (cat.includes('hr') || cat.includes('payroll')) {
      payrollExpenseUsd += amount;
    }

    const cur = formSources.get(row.form.id) ?? { id: row.form.id, name: row.form.name, category: row.form.category, rows: 0 };
    cur.rows += 1;
    formSources.set(row.form.id, cur);
  }

  // Aggregate Sales & Social Commerce orders
  let commerceSalesUsd = 0;
  let commerceVatUsd = 0;
  let commerceCollectedUsd = 0;
  let commerceCogsUsd = 0;
  let commerceNoVatSalesUsd = 0;
  for (const ord of salesOrders) {
    commerceSalesUsd += Math.max(0, ord.subtotal - ord.discountAmount);
    if (!(ord.taxAmount > 0)) commerceNoVatSalesUsd += Math.max(0, ord.subtotal - ord.discountAmount);
    commerceVatUsd += ord.taxAmount;
    commerceCollectedUsd += ord.paidAmount;
    for (const it of ord.items) {
      if (it.unitCost !== null && it.unitCost !== undefined) {
        commerceCogsUsd += it.quantity * it.unitCost;
      }
    }
  }
  taxablePurchasesUsd += commerceCogsUsd;

  // Aggregate Short Courses & Tuition enrollments / receipts (avoid double-counting linked receipts)
  let shortCourseTuitionUsd = 0;
  let shortCourseCollectedUsd = 0;
  let shortCourseEnrollmentsCount = 0;
  for (const doc of courseDocs) {
    if (doc.docType === 'SCHOOL_REGISTRATION') {
      shortCourseEnrollmentsCount += 1;
      shortCourseTuitionUsd += doc.totalAmount;
      shortCourseCollectedUsd += doc.paidAmount;
    } else if (doc.docType === 'TUITION_RECEIPT' && !doc.title.startsWith('Payment Receipt for')) {
      shortCourseTuitionUsd += doc.totalAmount;
      shortCourseCollectedUsd += doc.paidAmount;
    }
  }

  const grossSalesUsd = smartFormSalesUsd + commerceSalesUsd + shortCourseTuitionUsd;
  const r2 = (n: number) => Math.round(n * 100) / 100;

  return {
    periodKey,
    smartFormRowsCount: formRows.length,
    datasetsCount,
    smartForms: [...formSources.values()],
    grossSalesUsd: r2(grossSalesUsd),
    // Sales that charged VAT (orders sold "no VAT" are left out)
    vatableSalesUsd: r2(grossSalesUsd - commerceNoVatSalesUsd),
    noVatSalesUsd: r2(commerceNoVatSalesUsd),
    taxablePurchasesUsd: r2(taxablePurchasesUsd),
    payrollExpenseUsd: r2(payrollExpenseUsd),
    operationalBreakdown: {
      smartFormSalesUsd: r2(smartFormSalesUsd),
      commerceSalesUsd: r2(commerceSalesUsd),
      commerceVatUsd: r2(commerceVatUsd),
      commerceCollectedUsd: r2(commerceCollectedUsd),
      commerceOrdersCount: salesOrders.length,
      shortCourseTuitionUsd: r2(shortCourseTuitionUsd),
      shortCourseCollectedUsd: r2(shortCourseCollectedUsd),
      shortCourseEnrollmentsCount,
    },
  };
}

/**
 * Builds a complete, beginner-friendly Cambodia SME Tax Status & Regulation Snapshot
 * so SME owners immediately see their current period deadline, taxpayer tier (Small/Medium/Large),
 * live estimated monthly tax breakdown, Patent Tax obligation, and readiness checklist.
 */
export async function buildSmeTaxSnapshot(companyId: string) {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  // Monthly tax filed in the current month is for the previous calendar month (due 25th)
  const filingMonth = month === 1 ? 12 : month - 1;
  const filingYear = month === 1 ? year - 1 : year;
  const activePeriodKey = `${filingYear}-${String(filingMonth).padStart(2, '0')}`;
  const currentPeriodKey = `${year}-${String(month).padStart(2, '0')}`;

  const rule = KH_TAX_RULES.KH_TAX_2026_V1;
  const monthlyDueDate = computeDueDate('MONTHLY_TAX', activePeriodKey, rule);
  const annualDueDate = new Date(`${year + (month > 3 ? 1 : 0)}-03-31T17:00:00Z`);
  const daysUntilMonthlyDue = Math.ceil((monthlyDueDate.getTime() - now.getTime()) / 86400_000);
  const daysUntilAnnualDue = Math.ceil((annualDueDate.getTime() - now.getTime()) / 86400_000);

  const [taxMode, company, ytdSources, activeSources, currentSources, datasetsCount, activeReturn, totalFiled] = await Promise.all([
    getTaxMode(companyId),
    prisma.company.findUnique({ where: { id: companyId }, select: { taxIdentifier: true, registrationNumber: true, name: true } }),
    aggregateWorkspaceTaxSources(companyId, String(year)),
    aggregateWorkspaceTaxSources(companyId, activePeriodKey),
    aggregateWorkspaceTaxSources(companyId, currentPeriodKey),
    prisma.dataset.count({ where: { companyId } }),
    prisma.taxReturn.findUnique({
      where: { companyId_returnType_periodKey: { companyId, returnType: 'MONTHLY_TAX', periodKey: activePeriodKey } },
      include: { attachments: { select: { id: true } } },
    }),
    prisma.taxReturn.count({ where: { companyId, status: { in: ['FILED_CONFIRMED', 'PAID_CONFIRMED'] } } }),
  ]);

  // Use active filing period data; if empty, fall back to current month data so SME sees live numbers immediately
  const liveBase = activeSources.grossSalesUsd > 0 || activeSources.taxablePurchasesUsd > 0 ? activeSources : currentSources;
  const liveEstimate = calculateCambodiaTaxEstimate({
    returnType: 'MONTHLY_TAX',
    nbcExchangeRate: rule.defaultNbcExchangeRate,
    grossSalesUsd: activeReturn ? activeReturn.grossSalesUsd : liveBase.grossSalesUsd,
    taxablePurchasesUsd: activeReturn ? activeReturn.taxablePurchasesUsd : liveBase.taxablePurchasesUsd,
    payrollExpenseUsd: activeReturn ? activeReturn.payrollExpenseUsd : liveBase.payrollExpenseUsd,
    whtBaseUsd: activeReturn ? activeReturn.whtBaseUsd : 0,
    companyTin: company?.taxIdentifier,
    taxMode,
    vatableSalesUsd: activeReturn ? undefined : liveBase.vatableSalesUsd,
  });

  // Cambodia Prakas 009 MEF.Prk Taxpayer Classification (approximate USD equivalents at 4,100 KHR/USD)
  const ytdKhr = Math.round(ytdSources.grossSalesUsd * rule.defaultNbcExchangeRate);
  const taxpayerTier =
    ytdKhr > 4_000_000_000
      ? {
          code: 'LARGE',
          label: 'Large Taxpayer',
          labelKm: 'អ្នកជាប់ពន្ធធំ',
          turnoverRange: '> 4,000M KHR (~$975k+/yr)',
          patentTaxKhr: 3_000_000,
          filingChannel: 'Monthly GDT e-Filing + Annual Audited ToI',
        }
      : ytdKhr > 1_000_000_000
        ? {
            code: 'MEDIUM',
            label: 'Medium Taxpayer',
            labelKm: 'អ្នកជាប់ពន្ធមធ្យម',
            turnoverRange: '1,000M – 4,000M KHR (~$244k – $975k/yr)',
            patentTaxKhr: 1_200_000,
            filingChannel: 'Monthly GDT e-Filing + Annual ToI',
          }
        : {
            code: 'SMALL',
            label: 'Small Taxpayer (SME)',
            labelKm: 'អ្នកជាប់ពន្ធតូច (SME)',
            turnoverRange: '250M – 1,000M KHR (~$61k – $244k/yr)',
            patentTaxKhr: 400_000,
            filingChannel: 'GDT Tax Prefiling App or Monthly e-Filing',
          };

  const checklist = [
    {
      key: 'tin',
      done: Boolean(company?.taxIdentifier?.trim()),
      title: taxMode === 'NO_VAT' ? 'Register GDT Tax ID (TIN)' : 'Register GDT Tax ID (TIN / VAT TIN)',
      titleKm: 'បញ្ចូលលេខអត្តសញ្ញាណកម្មសារពើពន្ធ (TIN)',
      detail: company?.taxIdentifier ? `TIN: ${company.taxIdentifier}` : 'Add your GDT TIN in Company Profile',
    },
    {
      key: 'data',
      done:
        datasetsCount > 0 ||
        ytdSources.smartFormRowsCount > 0 ||
        ytdSources.operationalBreakdown.commerceOrdersCount > 0 ||
        ytdSources.operationalBreakdown.shortCourseEnrollmentsCount > 0,
      title: 'Connect Sales, Courses & Expense Records',
      titleKm: 'ភ្ជាប់ទិន្នន័យលក់ វគ្គសិក្សា និងចំណាយ',
      detail: `${ytdSources.operationalBreakdown.commerceOrdersCount} sales order(s) · ${ytdSources.operationalBreakdown.shortCourseEnrollmentsCount} course enrollment(s) · ${datasetsCount} dataset(s)`,
    },
    {
      key: 'prepared',
      done: Boolean(activeReturn),
      title: `Prepare ${activePeriodKey} Monthly Tax Draft`,
      titleKm: `រៀបចំសេចក្តីព្រាងពន្ធខែ ${activePeriodKey}`,
      detail: activeReturn ? `Status: ${activeReturn.status}` : `Due ${monthlyDueDate.toISOString().slice(0, 10)}`,
    },
    {
      key: 'approved',
      done: Boolean(activeReturn && ['APPROVED_FOR_FILING', 'FILED_CONFIRMED', 'PAID_CONFIRMED'].includes(activeReturn.status)),
      title: 'Accountant Review & Approval',
      titleKm: 'ការត្រួតពិនិត្យ និងអនុម័តដោយគណនេយ្យករ',
      detail: activeReturn?.reviewedByName
        ? `Approved by ${activeReturn.reviewedByName}`
        : taxMode === 'NO_VAT'
          ? 'Verify 1% PToI, WHT & ToS before filing'
          : 'Verify VAT, 1% PToI, WHT & ToS before filing',
    },
    {
      key: 'filed',
      done: Boolean(activeReturn && ['FILED_CONFIRMED', 'PAID_CONFIRMED'].includes(activeReturn.status)),
      title: 'File on tax.gov.kh & Upload Official Receipt',
      titleKm: 'ប្រកាសពន្ធលើ tax.gov.kh និងបញ្ចូលបង្កាន់ដៃ',
      detail: activeReturn?.officialFilingRef ? `Ref: ${activeReturn.officialFilingRef}` : 'Open GDT e-Service & record confirmation #',
    },
  ];

  const readinessScore = Math.round((checklist.filter((c) => c.done).length / checklist.length) * 100);

  return {
    taxMode,
    vatableSalesUsd: liveEstimate.vatableSalesUsd,
    noVatSalesUsd: Math.round((liveEstimate.grossSalesUsd - liveEstimate.vatableSalesUsd) * 100) / 100,
    activePeriodKey,
    currentPeriodKey,
    monthlyDueDate: monthlyDueDate.toISOString(),
    daysUntilMonthlyDue,
    annualDueDate: annualDueDate.toISOString(),
    daysUntilAnnualDue,
    readinessScore,
    checklist,
    taxpayerTier,
    ytdRevenueUsd: ytdSources.grossSalesUsd,
    ytdRevenueKhr: ytdKhr,
    totalFiledReturns: totalFiled,
    activePeriodStatus: activeReturn?.status ?? 'NOT_PREPARED',
    activeReturnId: activeReturn?.id ?? null,
    operationalSources: liveBase.operationalBreakdown,
    ytdOperationalSources: ytdSources.operationalBreakdown,
    liveBreakdown: {
      nbcExchangeRate: liveEstimate.nbcExchangeRate,
      grossSalesUsd: liveEstimate.grossSalesUsd,
      taxablePurchasesUsd: liveEstimate.taxablePurchasesUsd,
      outputVatUsd: liveEstimate.outputVatUsd,
      inputVatUsd: liveEstimate.inputVatUsd,
      netVatPayableUsd: liveEstimate.netVatPayableUsd,
      prepaymentToiUsd: liveEstimate.prepaymentToiUsd,
      whtPayableUsd: liveEstimate.whtPayableUsd,
      tosPayableUsd: liveEstimate.tosPayableUsd,
      estimatedTotalTaxUsd: liveEstimate.estimatedTotalTaxUsd,
      estimatedTotalTaxKhr: Number(liveEstimate.estimatedTotalTaxKhr),
    },
    smeObligations: [
      {
        code: 'VAT',
        applies: taxMode !== 'NO_VAT',
        name: 'Value Added Tax (VAT)',
        nameKm: 'អាករលើតម្លៃបន្ថែម (អតប)',
        rate: '10%',
        frequency: 'Monthly (by 25th)',
        estimatedUsd: liveEstimate.netVatPayableUsd,
        whatSmeShouldKnow:
          taxMode === 'NO_VAT'
            ? 'Your company is set as not VAT-registered: sales carry no VAT and VAT paid on bills is part of the cost.'
            : taxMode === 'BOTH'
              ? 'Only sales marked "with VAT" charge 10% (Output VAT). Sales marked "no VAT" are left out. Deduct 10% paid on valid VAT purchase invoices (Input VAT).'
              : 'Charge 10% on taxable sales (Output VAT) and deduct 10% paid on valid VAT purchase invoices (Input VAT).',
        whatSmeShouldKnowKm:
          taxMode === 'NO_VAT'
            ? 'ក្រុមហ៊ុនមិនបានចុះបញ្ជីអតប៖ ការលក់មិនគិតអតប ហើយអតបលើវិក្កយបត្រទិញរាប់បញ្ចូលក្នុងថ្លៃដើម។'
            : taxMode === 'BOTH'
              ? 'គិត ១០% តែលើការលក់ដែលមានអតប ហើយដក ១០% លើវិក្កយបត្រទិញអតបត្រឹមត្រូវ។'
              : 'គិត ១០% លើការលក់ និងដក ១០% លើវិក្កយបត្រទិញអតបត្រឹមត្រូវ។',
      },
      {
        code: 'PTOI',
        name: 'Prepayment of Tax on Income',
        nameKm: 'ប្រាក់រំដោះពន្ធលើប្រាក់ចំណូល',
        rate: '1% of sales',
        frequency: 'Monthly (by 25th)',
        estimatedUsd: liveEstimate.prepaymentToiUsd,
        whatSmeShouldKnow: '1% of monthly gross turnover. Credited directly against your Annual Tax on Income at year-end.',
        whatSmeShouldKnowKm: '១% នៃផលរបរប្រចាំខែ ហើយត្រូវបានកាត់កងជាមួយពន្ធលើប្រាក់ចំណូលប្រចាំឆ្នាំ។',
      },
      {
        code: 'WHT',
        name: 'Withholding Tax (WHT)',
        nameKm: 'ពន្ធកាត់ទុក',
        rate: '10% rent / 15% services',
        frequency: 'Monthly (by 25th)',
        estimatedUsd: liveEstimate.whtPayableUsd,
        whatSmeShouldKnow: 'Deduct 10% when paying office/shop rent to individuals, or 15% for unregistered local services.',
        whatSmeShouldKnowKm: 'កាត់ទុក ១០% លើការជួលទីតាំងពីរូបវន្តបុគ្គល ឬ ១៥% លើសេវាកម្មមិនចុះបញ្ជីពន្ធ។',
      },
      {
        code: 'TOS',
        name: 'Tax on Salary (Payroll)',
        nameKm: 'ពន្ធលើប្រាក់បៀវត្ស',
        rate: '0% – 20%',
        frequency: 'Monthly (by 25th)',
        estimatedUsd: liveEstimate.tosPayableUsd,
        whatSmeShouldKnow: 'Salaries up to 1,500,000 KHR (~$365/mo) per employee are 0% tax-exempt; progressive 5%–20% above.',
        whatSmeShouldKnowKm: 'ប្រាក់ខែក្រោម ១,៥០០,០០០ រៀល/ខែ រួចពន្ធ (០%) និងគិតតាមកម្រិត ៥%–២០% លើសពីនេះ។',
      },
      {
        code: 'PATENT',
        name: 'Annual Patent Tax',
        nameKm: 'ពន្ធប៉ាតង់ប្រចាំឆ្នាំ',
        rate: `${taxpayerTier.patentTaxKhr.toLocaleString()} ៛/yr`,
        frequency: 'Annual (by Mar 31)',
        estimatedUsd: Math.round((taxpayerTier.patentTaxKhr / rule.defaultNbcExchangeRate) * 100) / 100,
        whatSmeShouldKnow: 'Fixed annual business license tax based on your taxpayer tier (Small 400k, Medium 1.2M, Large 3M–5M KHR).',
        whatSmeShouldKnowKm: 'ពន្ធប្រចាំឆ្នាំតាមកម្រិតអ្នកជាប់ពន្ធ (តូច ៤០ម៉ឺន មធ្យម ១.២លាន ធំ ៣-៥លានរៀល)។',
      },
    ],
  };
}
