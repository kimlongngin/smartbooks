import type { Prisma as P } from '@dataflow/database';
import { getAccountMap } from './accountMap';
import { accountsFor, productLedgerAccounts, splitByWeight } from './productAccounts';
import { prisma, HttpError } from './core';
import { nextDocumentNumber } from './documentStudioEngine';

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const dec = (v: unknown) => r2(Number(v ?? 0));

export interface CoaSeed {
  code: string;
  name: string;
  nameKm: string;
  accountType: 'ASSET' | 'LIABILITY' | 'EQUITY' | 'REVENUE' | 'EXPENSE';
  subType: string;
  normalBalance: 'DEBIT' | 'CREDIT';
  taxTag?: string;
}

export const CAMBODIA_CIFRS_SME_COA: CoaSeed[] = [
  // Assets (1xxx)
  { code: '1010', name: 'Cash on Hand', nameKm: 'សាច់ប្រាក់ក្នុងដៃ', accountType: 'ASSET', subType: 'CASH', normalBalance: 'DEBIT' },
  { code: '1020', name: 'Bank Account (USD/KHR)', nameKm: 'គណនីធនាគារ', accountType: 'ASSET', subType: 'BANK', normalBalance: 'DEBIT' },
  { code: '1030', name: 'Bakong KHQR Clearing', nameKm: 'គណនីទូទាត់ KHQR', accountType: 'ASSET', subType: 'BANK', normalBalance: 'DEBIT' },
  { code: '1200', name: 'Accounts Receivable', nameKm: 'គណនីត្រូវទទួល (អតិថិជន)', accountType: 'ASSET', subType: 'AR', normalBalance: 'DEBIT' },
  { code: '1300', name: 'Merchandise Inventory', nameKm: 'ស្តុកទំនិញ', accountType: 'ASSET', subType: 'INVENTORY', normalBalance: 'DEBIT' },
  { code: '1400', name: 'Input VAT Receivable', nameKm: 'អាករលើតម្លៃបន្ថែមធាតុចូល', accountType: 'ASSET', subType: 'VAT_RECEIVABLE', normalBalance: 'DEBIT', taxTag: 'INPUT_VAT' },
  { code: '1500', name: 'Prepaid Expenses', nameKm: 'ចំណាយបង់ជាមុន', accountType: 'ASSET', subType: 'GENERAL', normalBalance: 'DEBIT' },
  { code: '1600', name: 'Property & Equipment', nameKm: 'អចលនទ្រព្យ និងឧបករណ៍', accountType: 'ASSET', subType: 'FIXED_ASSET', normalBalance: 'DEBIT' },
  // Liabilities (2xxx)
  { code: '2100', name: 'Accounts Payable', nameKm: 'គណនីត្រូវសង (អ្នកផ្គត់ផ្គង់)', accountType: 'LIABILITY', subType: 'AP', normalBalance: 'CREDIT' },
  { code: '2200', name: 'Output VAT Payable (10%)', nameKm: 'អាករលើតម្លៃបន្ថែមធាតុចេញ', accountType: 'LIABILITY', subType: 'VAT_PAYABLE', normalBalance: 'CREDIT', taxTag: 'OUTPUT_VAT' },
  { code: '2300', name: 'Deferred Tuition Revenue', nameKm: 'ចំណូលថ្លៃសិក្សាទទួលជាមុន', accountType: 'LIABILITY', subType: 'DEFERRED_REVENUE', normalBalance: 'CREDIT' },
  { code: '2400', name: 'Accrued Expenses & Payroll Payable', nameKm: 'ចំណាយជំពាក់ និងប្រាក់ខែត្រូវបង់', accountType: 'LIABILITY', subType: 'GENERAL', normalBalance: 'CREDIT' },
  // Equity (3xxx)
  { code: '3100', name: "Owner's Capital", nameKm: 'ដើមទុនម្ចាស់អាជីវកម្ម', accountType: 'EQUITY', subType: 'EQUITY', normalBalance: 'CREDIT' },
  { code: '3200', name: 'Retained Earnings', nameKm: 'ប្រាក់ចំណេញរក្សាទុក', accountType: 'EQUITY', subType: 'EQUITY', normalBalance: 'CREDIT' },
  // Revenue (4xxx)
  { code: '4100', name: 'Sales Revenue', nameKm: 'ចំណូលពីការលក់ទំនិញ', accountType: 'REVENUE', subType: 'SALES', normalBalance: 'CREDIT', taxTag: 'TAXABLE_SALES' },
  { code: '4200', name: 'Short Course & Tuition Revenue', nameKm: 'ចំណូលថ្លៃសិក្សាវគ្គខ្លី', accountType: 'REVENUE', subType: 'TUITION', normalBalance: 'CREDIT', taxTag: 'EDUCATION_EXEMPT' },
  { code: '4300', name: 'Other Operating Income', nameKm: 'ចំណូលប្រតិបត្តិការផ្សេងៗ', accountType: 'REVENUE', subType: 'GENERAL', normalBalance: 'CREDIT' },
  // Expenses (5xxx-6xxx)
  { code: '5100', name: 'Cost of Goods Sold (COGS)', nameKm: 'ថ្លៃដើមទំនិញលក់', accountType: 'EXPENSE', subType: 'COGS', normalBalance: 'DEBIT' },
  { code: '6100', name: 'Salaries & Wages', nameKm: 'ប្រាក់បៀវត្សរ៍បុគ្គលិក', accountType: 'EXPENSE', subType: 'OPEX', normalBalance: 'DEBIT', taxTag: 'PAYROLL_TOS' },
  { code: '6200', name: 'Rent & Utilities', nameKm: 'ថ្លៃជួល និងទឹកភ្លើង', accountType: 'EXPENSE', subType: 'OPEX', normalBalance: 'DEBIT' },
  { code: '6300', name: 'Marketing & Social Ads', nameKm: 'ចំណាយផ្សព្វផ្សាយ និងទីផ្សារ', accountType: 'EXPENSE', subType: 'OPEX', normalBalance: 'DEBIT' },
  { code: '6400', name: 'Office & General Expenses', nameKm: 'ចំណាយការិយាល័យ និងទូទៅ', accountType: 'EXPENSE', subType: 'OPEX', normalBalance: 'DEBIT' },
];

const DEFAULT_JOURNALS = [
  { code: 'SJ', name: 'Sales Journal', nameKm: 'ទិនានុប្បវត្តិលក់', journalType: 'SALES' },
  { code: 'PJ', name: 'Purchase & Expense Journal', nameKm: 'ទិនានុប្បវត្តិទិញ និងចំណាយ', journalType: 'PURCHASE' },
  { code: 'BNK', name: 'Bank & KHQR Journal', nameKm: 'ទិនានុប្បវត្តិធនាគារ', journalType: 'BANK' },
  { code: 'CSH', name: 'Cash Journal', nameKm: 'ទិនានុប្បវត្តិសាច់ប្រាក់', journalType: 'CASH' },
  { code: 'INV', name: 'Inventory & COGS Journal', nameKm: 'ទិនានុប្បវត្តិស្តុក និងថ្លៃដើម', journalType: 'INVENTORY' },
  { code: 'GJ', name: 'General Journal', nameKm: 'ទិនានុប្បវត្តិទូទៅ', journalType: 'GENERAL' },
];

const DEFAULT_POSTING_RULES = [
  { triggerEvent: 'SALES_INVOICE_ISSUED', name: 'Customer Invoice Issued', nameKm: 'ចេញវិក្កយបត្រលក់', debitAccountCode: '1200', creditAccountCode: '4100' },
  { triggerEvent: 'CUSTOMER_PAYMENT_VERIFIED', name: 'Customer Payment Verified (Bank/KHQR)', nameKm: 'ទទួលប្រាក់ពីអតិថិជន', debitAccountCode: '1020', creditAccountCode: '1200' },
  { triggerEvent: 'CUSTOMER_CASH_PAYMENT', name: 'Customer Cash Payment', nameKm: 'ទទួលសាច់ប្រាក់ពីអតិថិជន', debitAccountCode: '1010', creditAccountCode: '1200' },
  { triggerEvent: 'INVENTORY_COGS_DISPATCHED', name: 'Inventory Dispatched (COGS)', nameKm: 'កត់ត្រាថ្លៃដើមទំនិញលក់', debitAccountCode: '5100', creditAccountCode: '1300' },
  { triggerEvent: 'TUITION_INVOICE_ISSUED', name: 'Short Course Enrollment / Tuition', nameKm: 'ចុះឈ្មោះវគ្គសិក្សាខ្លី', debitAccountCode: '1200', creditAccountCode: '4200' },
  { triggerEvent: 'SUPPLIER_BILL_APPROVED', name: 'Supplier Bill Approved', nameKm: 'អនុម័តវិក្កយបត្រអ្នកផ្គត់ផ្គង់', debitAccountCode: '6400', creditAccountCode: '2100' },
  { triggerEvent: 'SUPPLIER_PAYMENT_CONFIRMED', name: 'Supplier Payment Confirmed', nameKm: 'ទូទាត់ប្រាក់ជូនអ្នកផ្គត់ផ្គង់', debitAccountCode: '2100', creditAccountCode: '1020' },
];

/** Idempotently initializes CIFRS-for-SMEs Chart of Accounts, Journals, Settings, Periods & Bank Accounts. */
export async function ensureWorkspaceAccountingSetup(companyId: string) {
  const existingSetting = await prisma.accountingSetting.findUnique({ where: { companyId } });
  const existingCoaCount = await prisma.chartOfAccount.count({ where: { companyId } });

  if (!existingSetting) {
    await prisma.accountingSetting.create({ data: { companyId } }).catch(() => {});
  }

  if (existingCoaCount === 0) {
    await prisma.chartOfAccount.createMany({
      data: CAMBODIA_CIFRS_SME_COA.map((a) => ({
        companyId,
        code: a.code,
        name: a.name,
        nameKm: a.nameKm,
        accountType: a.accountType,
        subType: a.subType,
        normalBalance: a.normalBalance,
        taxTag: a.taxTag ?? null,
        isSystem: true,
      })),
      skipDuplicates: true,
    });
  }

  const journalCount = await prisma.accountingJournal.count({ where: { companyId } });
  if (journalCount === 0) {
    await prisma.accountingJournal.createMany({
      data: DEFAULT_JOURNALS.map((j) => ({ companyId, ...j })),
      skipDuplicates: true,
    });
  }

  const rulesCount = await prisma.postingRule.count({ where: { companyId } });
  if (rulesCount === 0) {
    await prisma.postingRule.createMany({
      data: DEFAULT_POSTING_RULES.map((r) => ({ companyId, ...r })),
      skipDuplicates: true,
    });
  }

  if ((await prisma.bankAccount.count({ where: { companyId } })) === 0) {
    // Counted again under a per-company lock: two first requests at once used to create the defaults twice
    // ("Main Cash Register" ×2 on one ledger line), and Banking could then not tell their entries apart.
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'default-bank-accounts:' + companyId}))`;
      if ((await tx.bankAccount.count({ where: { companyId } })) > 0) return;
      const [cashAcc, bankAcc] = await Promise.all([
        tx.chartOfAccount.findUnique({ where: { companyId_code: { companyId, code: '1010' } } }),
        tx.chartOfAccount.findUnique({ where: { companyId_code: { companyId, code: '1020' } } }),
      ]);
      if (cashAcc && bankAcc) {
        await tx.bankAccount.createMany({
          data: [
            { companyId, name: 'Main Cash Register', bankName: 'Cash on Hand', currency: 'USD', ledgerAccountId: cashAcc.id },
            { companyId, name: 'Primary Business Bank / KHQR', bankName: 'ABA / Bakong KHQR', currency: 'USD', ledgerAccountId: bankAcc.id },
          ],
        });
      }
    });
  }

  // Ensure current month period exists
  const now = new Date();
  const periodKey = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  await ensurePeriod(companyId, periodKey);
}

export async function ensurePeriod(companyId: string, periodKey: string) {
  const existing = await prisma.accountingPeriod.findUnique({ where: { companyId_periodKey: { companyId, periodKey } } });
  if (existing) return existing;
  const [y, m] = periodKey.split('-').map(Number);
  const startDate = new Date(Date.UTC(y, m - 1, 1, 0, 0, 0));
  const endDate = new Date(Date.UTC(y, m, 0, 23, 59, 59, 999));
  return prisma.accountingPeriod.create({
    data: { companyId, periodKey, startDate, endDate, status: 'OPEN' },
  });
}

export interface JournalLineInput {
  accountCode?: string;
  accountId?: string;
  description?: string;
  debit: number;
  credit: number;
  partnerType?: string | null;
  partnerName?: string | null;
  taxCode?: string | null;
}

export interface PostJournalInput {
  companyId: string;
  journalCode?: string;
  entryDate?: Date;
  description: string;
  reference?: string | null;
  sourceType?: string;
  sourceId?: string | null;
  idempotencyKey?: string | null;
  currency?: string;
  exchangeRate?: number;
  status?: 'DRAFT' | 'POSTED';
  actorId?: string | null;
  actorName?: string | null;
  lines: JournalLineInput[];
}

/**
 * Atomic, balanced, period-checked, idempotent double-entry journal posting engine.
 */
export async function postJournalEntry(input: PostJournalInput) {
  await ensureWorkspaceAccountingSetup(input.companyId);

  // 1. Idempotency check
  if (input.idempotencyKey) {
    const existing = await prisma.journalEntry.findUnique({
      where: { companyId_idempotencyKey: { companyId: input.companyId, idempotencyKey: input.idempotencyKey } },
      include: { lines: { include: { account: true }, orderBy: { lineNo: 'asc' } }, journal: true },
    });
    if (existing) return existing;
  }

  // 2. The books are kept in dollars. Riel amounts are turned into dollars at the entry's rate (the riel figure is
  //    kept on each line as originalAmount); a rounding cent is put on the largest line so the entry still balances.
  if (!input.lines || input.lines.length < 2) {
    throw new HttpError(422, 'A journal entry must have at least 2 lines (debit and credit).');
  }
  const isKhr = (input.currency ?? 'USD') === 'KHR';
  const rate = input.exchangeRate && input.exchangeRate > 0 ? input.exchangeRate : 4100;
  const originals = new Map<JournalLineInput, number>();
  if (isKhr) {
    for (const l of input.lines) originals.set(l, r2(dec(l.debit) || dec(l.credit)));
    const converted = input.lines.map((l) => ({ ...l, debit: r2(dec(l.debit) / rate), credit: r2(dec(l.credit) / rate) }));
    const diff = r2(converted.reduce((a, l) => a + l.debit - l.credit, 0));
    if (diff !== 0 && Math.abs(diff) <= 0.05 * converted.length) {
      const side = diff > 0 ? 'credit' : 'debit';
      const target = converted.filter((l) => l[side] > 0).sort((a, b) => b[side] - a[side])[0];
      if (target) target[side] = r2(target[side] + Math.abs(diff));
    }
    const kept = converted.filter((l) => l.debit > 0 || l.credit > 0);
    kept.forEach((l) => originals.set(l, originals.get(input.lines[converted.indexOf(l)]) ?? 0));
    input = { ...input, lines: kept };
    if (input.lines.length < 2) throw new HttpError(422, 'This riel amount is too small to record in dollars.');
  }
  let totalDebit = 0;
  let totalCredit = 0;
  for (const l of input.lines) {
    const d = r2(l.debit);
    const c = r2(l.credit);
    if (d < 0 || c < 0) throw new HttpError(422, 'Debit and credit amounts cannot be negative.');
    if (d > 0 && c > 0) throw new HttpError(422, 'A single journal line cannot have both debit and credit.');
    if (d === 0 && c === 0) throw new HttpError(422, 'Journal line must have a non-zero debit or credit.');
    totalDebit = r2(totalDebit + d);
    totalCredit = r2(totalCredit + c);
  }
  if (totalDebit <= 0 || Math.abs(totalDebit - totalCredit) >= 0.01) {
    throw new HttpError(422, `Unbalanced journal entry: Total Debits ($${totalDebit.toFixed(2)}) must equal Total Credits ($${totalCredit.toFixed(2)}).`);
  }

  // 3. Check Accounting Period lock
  const entryDate = input.entryDate ?? new Date();
  const periodKey = `${entryDate.getUTCFullYear()}-${String(entryDate.getUTCMonth() + 1).padStart(2, '0')}`;
  const period = await ensurePeriod(input.companyId, periodKey);
  if (period.status === 'CLOSED' || period.status === 'LOCKED') {
    throw new HttpError(409, `Accounting period ${periodKey} is ${period.status}. Reopen the period before posting entries dated ${entryDate.toISOString().slice(0, 10)}.`);
  }

  // 4. Resolve Journal & Accounts
  const journal = await prisma.accountingJournal.findFirst({
    where: { companyId: input.companyId, code: input.journalCode ?? 'GJ' },
  });
  if (!journal) throw new HttpError(404, `Journal "${input.journalCode ?? 'GJ'}" not found`);

  const allAccounts = await prisma.chartOfAccount.findMany({ where: { companyId: input.companyId, isActive: true } });
  const byCode = new Map(allAccounts.map((a) => [a.code, a]));
  const byId = new Map(allAccounts.map((a) => [a.id, a]));
  // The company's own codes for built-in accounts (falls back to the built-in account if the mapped one is missing/off)
  const accountMap = await getAccountMap(input.companyId);

  const resolvedLines = input.lines.map((l, idx) => {
    const acc = l.accountId
      ? byId.get(l.accountId)
      : l.accountCode
        ? ((accountMap[l.accountCode] ? byCode.get(accountMap[l.accountCode]) : undefined) ?? byCode.get(l.accountCode))
        : undefined;
    if (!acc) throw new HttpError(422, `Account "${l.accountCode ?? l.accountId}" not found or inactive.`);
    const d = r2(l.debit);
    const c = r2(l.credit);
    return {
      companyId: input.companyId,
      accountId: acc.id,
      lineNo: idx + 1,
      description: l.description ?? input.description,
      debit: d,
      credit: c,
      currency: input.currency ?? 'USD',
      originalAmount: isKhr ? (originals.get(l) ?? (d > 0 ? d : c)) : d > 0 ? d : c,
      exchangeRate: input.exchangeRate ?? 4100,
      partnerType: l.partnerType ?? null,
      partnerName: l.partnerName ?? null,
      taxCode: l.taxCode ?? acc.taxTag ?? null,
    };
  });

  const entryNumber = await nextDocumentNumber(input.companyId, 'JOURNAL_ENTRY', 'JE');
  const status = input.status ?? 'POSTED';

  return prisma.$transaction(async (tx) => {
    const entry = await tx.journalEntry.create({
      data: {
        companyId: input.companyId,
        entryNumber,
        journalId: journal.id,
        periodId: period.id,
        entryDate,
        description: input.description,
        reference: input.reference ?? null,
        status,
        sourceType: input.sourceType ?? 'MANUAL',
        sourceId: input.sourceId ?? null,
        idempotencyKey: input.idempotencyKey ?? null,
        currency: input.currency ?? 'USD',
        exchangeRate: input.exchangeRate ?? 4100,
        totalDebit,
        totalCredit,
        postedById: status === 'POSTED' ? (input.actorId ?? null) : null,
        postedByName: status === 'POSTED' ? (input.actorName ?? 'System') : null,
        postedAt: status === 'POSTED' ? new Date() : null,
        createdById: input.actorId ?? null,
        createdByName: input.actorName ?? 'System',
        lines: { create: resolvedLines },
      },
      include: { lines: { include: { account: true }, orderBy: { lineNo: 'asc' } }, journal: true },
    });

    await tx.accountingAuditEvent.create({
      data: {
        companyId: input.companyId,
        action: status === 'POSTED' ? 'JOURNAL_POSTED' : 'JOURNAL_DRAFTED',
        entityType: 'journal_entry',
        entityId: entry.id,
        actorId: input.actorId ?? null,
        actorName: input.actorName ?? 'System',
        details: { entryNumber, totalDebit, totalCredit, sourceType: entry.sourceType, sourceId: entry.sourceId } as P.InputJsonValue,
      },
    });

    return entry;
  });
}

/** Creates an immutable mirror reversal entry (never mutates or deletes posted journals). */
export async function reverseJournalEntry(companyId: string, entryId: string, reason: string, actorId?: string | null, actorName?: string | null) {
  const original = await prisma.journalEntry.findFirst({
    where: { id: entryId, companyId },
    include: { lines: { include: { account: true } }, journal: true },
  });
  if (!original) throw new HttpError(404, 'Journal entry not found');
  if (original.status !== 'POSTED') {
    throw new HttpError(409, `Only POSTED journal entries can be reversed (current status: ${original.status}).`);
  }
  if (original.sourceType === 'REVERSAL' || original.reversedEntryId) {
    throw new HttpError(409, 'A reversal entry cannot be reversed again. Create a new journal entry if you need to re-post.');
  }

  const reversal = await postJournalEntry({
    companyId,
    journalCode: original.journal.code,
    entryDate: new Date(),
    description: `Reversal of ${original.entryNumber}: ${reason}`,
    reference: original.reference ?? original.entryNumber,
    sourceType: 'REVERSAL',
    sourceId: original.id,
    idempotencyKey: `reversal:${original.id}`,
    currency: original.currency,
    exchangeRate: original.exchangeRate,
    actorId,
    actorName,
    lines: original.lines.map((l) => ({
      accountId: l.accountId,
      description: `Reversal: ${l.description ?? original.description}`,
      debit: dec(l.credit),
      credit: dec(l.debit),
      partnerType: l.partnerType,
      partnerName: l.partnerName,
      taxCode: l.taxCode,
    })),
  });

  await prisma.$transaction([
    prisma.journalEntry.update({ where: { id: original.id }, data: { status: 'REVERSED' } }),
    prisma.journalEntry.update({ where: { id: reversal.id }, data: { reversedEntryId: original.id } }),
    prisma.accountingAuditEvent.create({
      data: {
        companyId,
        action: 'JOURNAL_REVERSED',
        entityType: 'journal_entry',
        entityId: original.id,
        actorId: actorId ?? null,
        actorName: actorName ?? 'System',
        details: { originalEntry: original.entryNumber, reversalEntry: reversal.entryNumber, reason } as P.InputJsonValue,
      },
    }),
  ]);

  return reversal;
}

// ───────────────────────── Automatic Business Event Hooks ─────────────────────────

/** Automatically posts Sales Order Invoice (AR + Revenue + Output VAT) & COGS (COGS + Inventory). */
export async function postSalesOrderInvoiceToLedger(companyId: string, orderId: string, actorId?: string | null, actorName?: string | null) {
  await ensureWorkspaceAccountingSetup(companyId);
  const setting = await prisma.accountingSetting.findUnique({ where: { companyId } });
  if (setting && !setting.autoPostSales) return null;

  const order = await prisma.salesOrder.findFirst({
    where: { id: orderId, companyId },
    include: { items: true },
  });
  if (!order || order.grandTotal <= 0) return null;

  const netSales = r2(Math.max(0, order.subtotal - order.discountAmount));
  const tax = r2(order.taxAmount);
  const total = r2(order.grandTotal);

  // Each product's sales income goes to its own account (general 4100 when not set), in proportion to its lines.
  const acct = await productLedgerAccounts(companyId, order.items.map((i) => i.productId));
  const netRevenue = r2(total - tax) > 0 ? r2(total - tax) : netSales;
  const revenueByCode = order.items.length
    ? splitByWeight(netRevenue, order.items.map((it) => ({ key: accountsFor(acct, it.productId).sales, weight: it.lineTotal })))
    : new Map([['4100', netRevenue]]);
  const lines: JournalLineInput[] = [
    { accountCode: '1200', debit: total, credit: 0, description: `Invoice ${order.orderNumber} — ${order.customerName}`, partnerType: 'CUSTOMER', partnerName: order.customerName },
  ];
  for (const [code, amt] of revenueByCode) {
    if (amt >= 0.005) lines.push({ accountCode: code, debit: 0, credit: r2(amt), description: `Sales Revenue — ${order.orderNumber}`, partnerType: 'CUSTOMER', partnerName: order.customerName });
  }
  if (tax > 0) {
    lines.push({ accountCode: '2200', debit: 0, credit: tax, description: `Output VAT (10%) — ${order.orderNumber}`, taxCode: 'OUTPUT_VAT' });
  }

  const salesEntry = await postJournalEntry({
    companyId,
    journalCode: 'SJ',
    entryDate: order.orderDate,
    description: `Sales Invoice ${order.orderNumber} — ${order.customerName}`,
    reference: order.orderNumber,
    sourceType: 'SALES_ORDER',
    sourceId: order.id,
    idempotencyKey: `acct:sales-order:${order.id}`,
    currency: order.currency,
    exchangeRate: setting?.defaultExchangeRateKhr ?? 4100,
    actorId,
    actorName,
    lines,
  });

  // Post COGS if unitCost is known on items
  if (!setting || setting.autoPostCogs) {
    // An order line without its own cost uses the product's cost price.
    const costOf = new Map(
      (await prisma.product.findMany({ where: { companyId, id: { in: order.items.map((i) => i.productId).filter((x): x is string => !!x) } }, select: { id: true, purchaseCost: true } })).map((p) => [p.id, p.purchaseCost]),
    );
    for (const it of order.items) if ((it.unitCost === null || it.unitCost === undefined) && it.productId) it.unitCost = costOf.get(it.productId) ?? null;
    const totalCogs = r2(order.items.reduce((s, it) => s + (it.unitCost !== null && it.unitCost !== undefined ? it.quantity * it.unitCost : 0), 0));
    // Cost of goods by each product's cost / inventory accounts
    const cogsByPair = new Map<string, number>();
    for (const it of order.items) {
      if (it.unitCost === null || it.unitCost === undefined) continue;
      const a = accountsFor(acct, it.productId);
      const k = `${a.cogs}|${a.inventory}`;
      cogsByPair.set(k, (cogsByPair.get(k) ?? 0) + it.quantity * it.unitCost);
    }
    const cogsLines: JournalLineInput[] = [];
    for (const [k, v] of cogsByPair) {
      const [cogsCode, invCode] = k.split('|');
      if (r2(v) <= 0) continue;
      cogsLines.push({ accountCode: cogsCode, debit: r2(v), credit: 0, description: `COGS — ${order.orderNumber}` });
      cogsLines.push({ accountCode: invCode, debit: 0, credit: r2(v), description: `Inventory Issue — ${order.orderNumber}` });
    }
    if (totalCogs > 0 && cogsLines.length) {
      await postJournalEntry({
        companyId,
        journalCode: 'INV',
        entryDate: order.orderDate,
        description: `Cost of Goods Sold — ${order.orderNumber}`,
        reference: order.orderNumber,
        sourceType: 'COGS_ISSUE',
        sourceId: order.id,
        idempotencyKey: `acct:cogs:${order.id}`,
        currency: order.currency,
        exchangeRate: setting?.defaultExchangeRateKhr ?? 4100,
        actorId,
        actorName,
        lines: cogsLines,
      });
      await import('./integrationEngine')
        .then(({ emitIntegrationEvent }) =>
          emitIntegrationEvent({
            companyId,
            eventType: 'INVENTORY_COGS_POSTED',
            idempotencyKey: `evt:cogs:${order.id}`,
            sourceModule: 'INVENTORY',
            sourceEntityType: 'sales_order',
            sourceEntityId: order.id,
            targetModule: 'ANALYTICS',
            payload: { orderNumber: order.orderNumber, totalCogsUsd: totalCogs, currency: order.currency },
          }),
        )
        .catch(() => {});
    }
  }

  await import('./integrationEngine')
    .then(({ emitIntegrationEvent }) =>
      emitIntegrationEvent({
        companyId,
        eventType: 'SALES_INVOICE_ISSUED',
        idempotencyKey: `evt:sale-inv:${order.id}`,
        sourceModule: 'SALES_COMMERCE',
        sourceEntityType: 'sales_order',
        sourceEntityId: order.id,
        targetModule: 'ANALYTICS',
        payload: { orderNumber: order.orderNumber, subtotalUsd: r2(order.subtotal), grandTotalUsd: r2(order.grandTotal), currency: order.currency },
      }),
    )
    .catch(() => {});

  return salesEntry;
}

/** Automatically posts Customer Payment (Dr Cash/Bank, Cr Accounts Receivable). */
export async function postCommercePaymentToLedger(
  companyId: string,
  order: { id: string; orderNumber: string; customerName: string; currency: string },
  payment: { id: string; amount: number; method: string; reference: string | null; paidAt?: Date; ledgerAccountCode?: string | null },
  actorId?: string | null,
  actorName?: string | null,
) {
  await ensureWorkspaceAccountingSetup(companyId);
  const setting = await prisma.accountingSetting.findUnique({ where: { companyId } });
  if (setting && !setting.autoPostPayments) return null;
  if (payment.amount <= 0) return null;

  const isCash = payment.method === 'CASH';
  // The Cash / Bank account the seller chose (e.g. 10120 ACLEDA), else the general cash or bank account. With
  // "Use Undeposited Funds" on, cash nobody put in a particular account waits in Undeposited Funds (1040) until it
  // is deposited (Banking → Make Deposits).
  const debitCode = payment.ledgerAccountCode || (isCash ? (setting?.cashToUndeposited ? '1040' : '1010') : '1020');

  const payEntry = await postJournalEntry({
    companyId,
    journalCode: isCash ? 'CSH' : 'BNK',
    entryDate: payment.paidAt ?? new Date(),
    description: `Payment Received (${payment.method}) — ${order.orderNumber}`,
    reference: payment.reference ?? order.orderNumber,
    sourceType: 'COMMERCE_PAYMENT',
    sourceId: payment.id,
    idempotencyKey: `acct:payment:${payment.id}`,
    currency: order.currency,
    exchangeRate: setting?.defaultExchangeRateKhr ?? 4100,
    actorId,
    actorName,
    lines: [
      { accountCode: debitCode, debit: r2(payment.amount), credit: 0, description: `${payment.method} Receipt — ${order.orderNumber}`, partnerType: 'CUSTOMER', partnerName: order.customerName },
      { accountCode: '1200', debit: 0, credit: r2(payment.amount), description: `AR Settlement — ${order.orderNumber}`, partnerType: 'CUSTOMER', partnerName: order.customerName },
    ],
  });

  await import('./integrationEngine')
    .then(({ emitIntegrationEvent }) =>
      emitIntegrationEvent({
        companyId,
        eventType: 'CUSTOMER_PAYMENT_VERIFIED',
        idempotencyKey: `evt:cust-pay:${payment.id}`,
        sourceModule: 'SALES_COMMERCE',
        sourceEntityType: 'commerce_payment',
        sourceEntityId: payment.id,
        targetModule: 'ANALYTICS',
        payload: { orderId: order.id, orderNumber: order.orderNumber, amountUsd: r2(payment.amount), method: payment.method, currency: order.currency },
      }),
    )
    .catch(() => {});

  return payEntry;
}

/**
 * Posts a refund paid back to a customer (Cr Cash/Bank). If the sale is still in the books, the refund comes out of
 * revenue and output VAT in the sale's proportions; if the sale was cancelled (already reversed) or never booked,
 * it settles what the customer was owed (Dr Accounts Receivable).
 */
export async function postCustomerRefundToLedger(
  companyId: string,
  order: { id: string; orderNumber: string; customerName: string; currency: string; grandTotal: number; taxAmount: number },
  refund: { id: string; amount: number; method: string; reference: string | null; ledgerAccountCode?: string | null },
  actorId?: string | null,
  actorName?: string | null,
) {
  await ensureWorkspaceAccountingSetup(companyId);
  const setting = await prisma.accountingSetting.findUnique({ where: { companyId } });
  if (setting && !setting.autoPostPayments) return null;
  const amount = r2(Math.abs(refund.amount));
  if (amount <= 0) return null;

  const sale = await prisma.journalEntry.findFirst({ where: { companyId, sourceId: order.id, sourceType: 'SALES_ORDER' }, select: { status: true } });
  const isCash = refund.method === 'CASH';
  const party = { partnerType: 'CUSTOMER', partnerName: order.customerName };
  const lines: JournalLineInput[] = [];
  if (sale?.status === 'POSTED') {
    const vat = order.grandTotal > 0 ? r2((amount * order.taxAmount) / order.grandTotal) : 0;
    // Out of the same income accounts the sale went to, in the same proportions.
    const saleRevenue = await prisma.journalEntryLine.findMany({
      where: { companyId, journalEntry: { sourceId: order.id, sourceType: 'SALES_ORDER', status: 'POSTED' }, account: { accountType: 'REVENUE' } },
      select: { credit: true, account: { select: { code: true } } },
    });
    const byCode = splitByWeight(
      r2(amount - vat),
      saleRevenue.length ? saleRevenue.map((l) => ({ key: l.account.code, weight: Number(l.credit) })) : [{ key: '4100', weight: 1 }],
    );
    for (const [code, amt] of byCode) if (amt >= 0.005) lines.push({ accountCode: code, debit: r2(amt), credit: 0, description: `Sales refund — ${order.orderNumber}`, ...party });
    if (vat > 0) lines.push({ accountCode: '2200', debit: vat, credit: 0, description: `Output VAT on refund — ${order.orderNumber}`, taxCode: 'OUTPUT_VAT' });
  } else {
    lines.push({ accountCode: '1200', debit: amount, credit: 0, description: `Refund owed — ${order.orderNumber}`, ...party });
  }
  lines.push({ accountCode: refund.ledgerAccountCode || (isCash ? '1010' : '1020'), debit: 0, credit: amount, description: `${refund.method} refund — ${order.orderNumber}`, ...party });

  return postJournalEntry({
    companyId,
    journalCode: isCash ? 'CSH' : 'BNK',
    entryDate: new Date(),
    description: `Customer refund (${refund.method}) — ${order.orderNumber}`,
    reference: refund.reference ?? order.orderNumber,
    sourceType: 'CUSTOMER_REFUND',
    sourceId: refund.id,
    idempotencyKey: `acct:refund:${refund.id}`,
    currency: order.currency,
    exchangeRate: setting?.defaultExchangeRateKhr ?? 4100,
    actorId,
    actorName,
    lines,
  });
}

/**
 * A return on a sale the customer has not paid for (or not fully): no money goes back, what they owe goes down.
 * Dr Sales (the sale's own income accounts, same proportions) + Dr Output VAT, Cr Accounts Receivable.
 */
export async function postCreditNoteToLedger(
  companyId: string,
  order: { id: string; orderNumber: string; customerName: string; currency: string; grandTotal: number; taxAmount: number },
  note: { id: string; amount: number; reference: string | null },
  actorId?: string | null,
  actorName?: string | null,
) {
  await ensureWorkspaceAccountingSetup(companyId);
  const setting = await prisma.accountingSetting.findUnique({ where: { companyId } });
  const amount = r2(Math.abs(note.amount));
  if (amount <= 0) return null;
  const sale = await prisma.journalEntry.findFirst({ where: { companyId, sourceId: order.id, sourceType: 'SALES_ORDER', status: 'POSTED' }, select: { id: true } });
  if (!sale) return null; // nothing was owed in the books
  const party = { partnerType: 'CUSTOMER', partnerName: order.customerName };
  const vat = order.grandTotal > 0 ? r2((amount * order.taxAmount) / order.grandTotal) : 0;
  const saleRevenue = await prisma.journalEntryLine.findMany({
    where: { companyId, journalEntryId: sale.id, account: { accountType: 'REVENUE' } },
    select: { credit: true, account: { select: { code: true } } },
  });
  const lines: JournalLineInput[] = [];
  const byCode = splitByWeight(
    r2(amount - vat),
    saleRevenue.length ? saleRevenue.map((l) => ({ key: l.account.code, weight: Number(l.credit) })) : [{ key: '4100', weight: 1 }],
  );
  for (const [code, amt] of byCode) if (amt >= 0.005) lines.push({ accountCode: code, debit: r2(amt), credit: 0, description: `Sales return — ${order.orderNumber}`, ...party });
  if (vat > 0) lines.push({ accountCode: '2200', debit: vat, credit: 0, description: `Output VAT on return — ${order.orderNumber}`, taxCode: 'OUTPUT_VAT' });
  lines.push({ accountCode: '1200', debit: 0, credit: amount, description: `Credit note — ${order.orderNumber}`, ...party });
  return postJournalEntry({
    companyId,
    journalCode: 'SJ',
    entryDate: new Date(),
    description: `Credit note (sales return) — ${order.orderNumber}`,
    reference: note.reference ?? order.orderNumber,
    sourceType: 'CREDIT_NOTE',
    sourceId: note.id,
    idempotencyKey: `acct:credit-note:${note.id}`,
    currency: order.currency,
    exchangeRate: setting?.defaultExchangeRateKhr ?? 4100,
    actorId,
    actorName,
    lines,
  });
}

/** Reverses posted sales & COGS journals when a Sales Order is cancelled. */
export async function reverseSalesOrderInLedger(companyId: string, orderId: string, reason: string, actorId?: string | null, actorName?: string | null) {
  const posted = await prisma.journalEntry.findMany({
    where: { companyId, sourceId: orderId, status: 'POSTED', sourceType: { in: ['SALES_ORDER', 'COGS_ISSUE'] } },
  });
  for (const entry of posted) {
    await reverseJournalEntry(companyId, entry.id, reason, actorId, actorName).catch(() => {});
  }
  await import('./integrationEngine')
    .then(({ emitIntegrationEvent }) =>
      emitIntegrationEvent({
        companyId,
        eventType: 'CUSTOMER_PAYMENT_REVERSED',
        idempotencyKey: `evt:sale-rev:${orderId}`,
        sourceModule: 'SALES_COMMERCE',
        sourceEntityType: 'sales_order',
        sourceEntityId: orderId,
        targetModule: 'ANALYTICS',
        payload: { orderId, reason, reversedJournalCount: posted.length },
      }),
    )
    .catch(() => {});
}

/**
 * Posts balanced, idempotent inventory valuation journals for non-sale stock movements
 * (Opening Stock, Purchase Receipts, Supplier Returns, Damaged Stock, Adjustments, Customer Returns).
 * Never duplicates COGS for SALE_ISSUE (handled idempotently by postSalesOrderInvoiceToLedger).
 */
export async function postInventoryMovementToLedger(
  companyId: string,
  mv: { id: string; productId?: string; movementType: string; quantityDelta: number; totalCost: number | null; referenceType: string | null; notes: string | null; reason: string | null },
  productName: string,
  actorId?: string | null,
  actorName?: string | null,
) {
  const amount = r2(Math.abs(mv.totalCost ?? 0));
  if (amount <= 0) return null;
  if (mv.movementType === 'SALE_ISSUE' || mv.movementType === 'TRANSFER') return null;
  if (mv.movementType === 'RETURN' && mv.referenceType === 'ORDER_CANCEL') return null;

  await ensureWorkspaceAccountingSetup(companyId);
  const setting = await prisma.accountingSetting.findUnique({ where: { companyId } });
  const rate = setting?.defaultExchangeRateKhr ?? 4100;
  // Costs are in the product's own currency (a riel-priced product has riel costs).
  const product = mv.productId ? await prisma.product.findFirst({ where: { id: mv.productId, companyId }, select: { currency: true } }) : null;
  const currency = product?.currency === 'KHR' ? 'KHR' : 'USD';
  // The product's own inventory / cost accounts (general 1300 / 5100 when not set)
  const pa = accountsFor(await productLedgerAccounts(companyId, [mv.productId]), mv.productId);
  const INV = pa.inventory;

  let debitCode = INV;
  let creditCode = '3100';
  let desc = `Inventory ${mv.movementType} — ${productName}`;

  if (mv.movementType === 'OPENING') {
    debitCode = INV;
    creditCode = '3100';
    desc = `Opening Inventory Valuation — ${productName}`;
  } else if (mv.movementType === 'RECEIPT') {
    debitCode = INV;
    creditCode = '2100';
    desc = `Purchase Receipt — ${productName}`;
  } else if (mv.movementType === 'SUPPLIER_RETURN') {
    debitCode = '2100';
    creditCode = INV;
    desc = `Supplier Return — ${productName}`;
  } else if (mv.movementType === 'DAMAGED' || (mv.movementType === 'ADJUSTMENT' && mv.quantityDelta < 0)) {
    debitCode = '6400';
    creditCode = INV;
    desc = `Inventory Shrinkage / Damage — ${productName}`;
  } else if (mv.movementType === 'ADJUSTMENT' && mv.quantityDelta > 0) {
    debitCode = INV;
    creditCode = '4300';
    desc = `Inventory Positive Adjustment — ${productName}`;
  } else if (mv.movementType === 'RETURN') {
    debitCode = INV;
    creditCode = pa.cogs;
    desc = `Customer Return Stock Restored — ${productName}`;
  }

  return postJournalEntry({
    companyId,
    journalCode: 'INV',
    entryDate: new Date(),
    description: mv.reason ? `${desc} (${mv.reason})` : desc,
    reference: mv.id.slice(0, 8).toUpperCase(),
    sourceType: `INV_${mv.movementType}`,
    sourceId: mv.id,
    idempotencyKey: `acct:inv:${mv.id}`,
    currency,
    exchangeRate: rate,
    actorId,
    actorName,
    lines: [
      { accountCode: debitCode, debit: amount, credit: 0, description: desc },
      { accountCode: creditCode, debit: 0, credit: amount, description: desc },
    ],
  });
}

/** Automatically posts Short Course Tuition Enrollment / Receipt. */
export async function postTuitionDocumentToLedger(
  companyId: string,
  doc: { id: string; documentNumber: string; docType: string; counterpartyName: string | null; totalAmount: number; paidAmount: number; paymentMethod: string | null; currency: string },
  actorId?: string | null,
  actorName?: string | null,
) {
  await ensureWorkspaceAccountingSetup(companyId);
  const setting = await prisma.accountingSetting.findUnique({ where: { companyId } });
  if (setting && !setting.autoPostTuition) return null;
  if (doc.totalAmount <= 0) return null;

  const creditCode = setting?.tuitionRecognition === 'DEFERRED_REVENUE' ? '2300' : '4200';
  const entry = await postJournalEntry({
    companyId,
    journalCode: 'SJ',
    entryDate: new Date(),
    description: `Short Course Tuition ${doc.documentNumber} — ${doc.counterpartyName ?? 'Trainee'}`,
    reference: doc.documentNumber,
    sourceType: 'TUITION_DOC',
    sourceId: doc.id,
    idempotencyKey: `acct:tuition:${doc.id}`,
    currency: doc.currency,
    exchangeRate: setting?.defaultExchangeRateKhr ?? 4100,
    actorId,
    actorName,
    lines: [
      { accountCode: '1200', debit: r2(doc.totalAmount), credit: 0, partnerType: 'STUDENT', partnerName: doc.counterpartyName ?? 'Trainee' },
      { accountCode: creditCode, debit: 0, credit: r2(doc.totalAmount), partnerType: 'STUDENT', partnerName: doc.counterpartyName ?? 'Trainee' },
    ],
  });

  if (doc.paidAmount > 0) {
    const isCash = (doc.paymentMethod ?? '').toLowerCase().includes('cash');
    await postJournalEntry({
      companyId,
      journalCode: isCash ? 'CSH' : 'BNK',
      entryDate: new Date(),
      description: `Tuition Payment (${doc.paymentMethod ?? 'KHQR'}) — ${doc.documentNumber}`,
      reference: doc.documentNumber,
      sourceType: 'TUITION_PAYMENT',
      sourceId: doc.id,
      idempotencyKey: `acct:tuition-pay:${doc.id}:${r2(doc.paidAmount)}`,
      currency: doc.currency,
      exchangeRate: setting?.defaultExchangeRateKhr ?? 4100,
      actorId,
      actorName,
      lines: [
        { accountCode: isCash ? '1010' : '1020', debit: r2(doc.paidAmount), credit: 0, partnerType: 'STUDENT', partnerName: doc.counterpartyName ?? 'Trainee' },
        { accountCode: '1200', debit: 0, credit: r2(doc.paidAmount), partnerType: 'STUDENT', partnerName: doc.counterpartyName ?? 'Trainee' },
      ],
    });
    await import('./integrationEngine')
      .then(({ emitIntegrationEvent }) =>
        emitIntegrationEvent({
          companyId,
          eventType: 'TUITION_PAYMENT_VERIFIED',
          idempotencyKey: `evt:tuition-pay:${doc.id}:${r2(doc.paidAmount)}`,
          sourceModule: 'TUITION',
          sourceEntityType: 'document_record',
          sourceEntityId: doc.id,
          targetModule: 'ANALYTICS',
          payload: { documentNumber: doc.documentNumber, paidAmountUsd: r2(doc.paidAmount), currency: doc.currency },
        }),
      )
      .catch(() => {});
  }

  await import('./integrationEngine')
    .then(({ emitIntegrationEvent }) =>
      emitIntegrationEvent({
        companyId,
        eventType: 'TUITION_INVOICE_ISSUED',
        idempotencyKey: `evt:tuition-inv:${doc.id}`,
        sourceModule: 'TUITION',
        sourceEntityType: 'document_record',
        sourceEntityId: doc.id,
        targetModule: 'ANALYTICS',
        payload: { documentNumber: doc.documentNumber, totalAmountUsd: r2(doc.totalAmount), currency: doc.currency },
      }),
    )
    .catch(() => {});

  return entry;
}

// ───────────────────────── Ledger-Based Financial Statements ─────────────────────────

export async function computeTrialBalance(companyId: string, opts?: { from?: Date; to?: Date }) {
  await ensureWorkspaceAccountingSetup(companyId);
  const [accounts, lines] = await Promise.all([
    prisma.chartOfAccount.findMany({ where: { companyId }, orderBy: { code: 'asc' } }),
    prisma.journalEntryLine.findMany({
      where: {
        companyId,
        journalEntry: {
          status: { in: ['POSTED', 'REVERSED'] },
          ...(opts?.from || opts?.to
            ? { entryDate: { ...(opts.from ? { gte: opts.from } : {}), ...(opts.to ? { lte: opts.to } : {}) } }
            : {}),
        },
      },
      select: { accountId: true, debit: true, credit: true },
    }),
  ]);

  const agg = new Map<string, { debit: number; credit: number }>();
  for (const l of lines) {
    const cur = agg.get(l.accountId) ?? { debit: 0, credit: 0 };
    cur.debit = r2(cur.debit + dec(l.debit));
    cur.credit = r2(cur.credit + dec(l.credit));
    agg.set(l.accountId, cur);
  }

  const rows = accounts.map((a) => {
    const t = agg.get(a.id) ?? { debit: 0, credit: 0 };
    const net = a.normalBalance === 'DEBIT' ? r2(t.debit - t.credit) : r2(t.credit - t.debit);
    return {
      accountId: a.id,
      code: a.code,
      name: a.name,
      nameKm: a.nameKm,
      accountType: a.accountType,
      subType: a.subType,
      normalBalance: a.normalBalance,
      totalDebit: t.debit,
      totalCredit: t.credit,
      balance: net,
    };
  });

  const totalDebits = r2(rows.reduce((s, r) => s + r.totalDebit, 0));
  const totalCredits = r2(rows.reduce((s, r) => s + r.totalCredit, 0));
  const isBalanced = Math.abs(totalDebits - totalCredits) < 0.01;

  return { rows, activeRows: rows.filter((r) => r.totalDebit !== 0 || r.totalCredit !== 0), totalDebits, totalCredits, isBalanced };
}

const TAX_ON_PROFIT_RATE = 0.2;

export async function computeProfitAndLoss(companyId: string, opts?: { from?: Date; to?: Date }) {
  const tb = await computeTrialBalance(companyId, opts);
  const revenues = tb.rows.filter((r) => r.accountType === 'REVENUE' && r.balance !== 0);
  const cogs = tb.rows.filter((r) => r.accountType === 'EXPENSE' && r.subType === 'COGS' && r.balance !== 0);
  const operatingExpenses = tb.rows.filter((r) => r.accountType === 'EXPENSE' && r.subType !== 'COGS' && r.balance !== 0);

  const totalRevenue = r2(revenues.reduce((s, r) => s + r.balance, 0));
  const totalCogs = r2(cogs.reduce((s, r) => s + r.balance, 0));
  const grossProfit = r2(totalRevenue - totalCogs);
  const totalOperatingExpenses = r2(operatingExpenses.reduce((s, r) => s + r.balance, 0));
  const netIncome = r2(grossProfit - totalOperatingExpenses);
  const grossMarginPct = totalRevenue > 0 ? Math.round((grossProfit / totalRevenue) * 100) : 0;
  // Cambodia Tax on Profit (20%) is settled annually; this is an estimate so owners see profit after tax.
  // Monthly 1% prepayments are an asset (1510) credited against it, so they don't change this figure.
  const profitBeforeTax = netIncome;
  const estimatedTaxOnProfit = profitBeforeTax > 0 ? r2(profitBeforeTax * TAX_ON_PROFIT_RATE) : 0;
  const profitAfterTax = r2(profitBeforeTax - estimatedTaxOnProfit);
  const netMarginPct = totalRevenue > 0 ? Math.round((profitAfterTax / totalRevenue) * 100) : 0;

  return {
    revenues,
    cogs,
    operatingExpenses,
    totalRevenue,
    totalCogs,
    grossProfit,
    totalOperatingExpenses,
    netIncome,
    grossMarginPct,
    profitBeforeTax,
    taxOnProfitRate: TAX_ON_PROFIT_RATE,
    estimatedTaxOnProfit,
    profitAfterTax,
    netMarginPct,
  };
}

export async function computeBalanceSheet(companyId: string, opts?: { to?: Date }) {
  const [tb, pnl] = await Promise.all([computeTrialBalance(companyId, { to: opts?.to }), computeProfitAndLoss(companyId, { to: opts?.to })]);
  const assets = tb.rows.filter((r) => r.accountType === 'ASSET' && r.balance !== 0);
  const liabilities = tb.rows.filter((r) => r.accountType === 'LIABILITY' && r.balance !== 0);
  const equity = tb.rows.filter((r) => r.accountType === 'EQUITY' && r.balance !== 0);

  const totalAssets = r2(assets.reduce((s, r) => s + r.balance, 0));
  const totalLiabilities = r2(liabilities.reduce((s, r) => s + r.balance, 0));
  const totalEquityBase = r2(equity.reduce((s, r) => s + r.balance, 0));
  const totalEquity = r2(totalEquityBase + pnl.netIncome);
  const totalLiabilitiesAndEquity = r2(totalLiabilities + totalEquity);
  const isBalanced = Math.abs(totalAssets - totalLiabilitiesAndEquity) < 0.01;

  return {
    assets,
    liabilities,
    equity,
    currentPeriodNetIncome: pnl.netIncome,
    totalAssets,
    totalLiabilities,
    totalEquity,
    totalLiabilitiesAndEquity,
    isBalanced,
  };
}

export async function computeCashFlowSummary(companyId: string) {
  const tb = await computeTrialBalance(companyId);
  const cashAccounts = tb.rows.filter((r) => r.subType === 'CASH' || r.subType === 'BANK');
  const totalInflows = r2(cashAccounts.reduce((s, r) => s + r.totalDebit, 0));
  const totalOutflows = r2(cashAccounts.reduce((s, r) => s + r.totalCredit, 0));
  const netCashBalance = r2(cashAccounts.reduce((s, r) => s + r.balance, 0));
  return { cashAccounts, totalInflows, totalOutflows, netCashBalance };
}

export async function computeArApAging(companyId: string) {
  const now = Date.now();
  const [orders, bills] = await Promise.all([
    prisma.salesOrder.findMany({
      where: { companyId, status: { notIn: ['CANCELLED', 'REFUNDED'] } },
      orderBy: { orderDate: 'desc' },
      select: { id: true, orderNumber: true, customerId: true, customerName: true, customerPhone: true, orderDate: true, dueDate: true, isFinanceCharge: true, grandTotal: true, paidAmount: true, paymentStatus: true, currency: true, status: true, invoiceDocumentId: true, taxAmount: true, stockDeducted: true },
    }),
    prisma.supplierBill.findMany({
      where: { companyId, status: { notIn: ['VOIDED', 'DRAFT'] } },
      orderBy: { billDate: 'desc' },
      include: { expenseAccount: { select: { code: true, name: true } } },
    }),
  ]);

  const bucketOf = (dt: Date) => {
    const days = Math.max(0, Math.floor((now - dt.getTime()) / 86400_000));
    if (days <= 30) return '0-30';
    if (days <= 60) return '31-60';
    if (days <= 90) return '61-90';
    return '90+';
  };

  const owedOrders = orders.filter((o) => o.grandTotal - o.paidAmount > 0.004);
  const owedIds = owedOrders.map((o) => o.id);
  const [fromQuotes, credits, openQuotes] = await Promise.all([
    owedIds.length ? prisma.crmQuotation.findMany({ where: { companyId, orderId: { in: owedIds } }, select: { orderId: true, quoteNumber: true } }) : [],
    owedIds.length
      ? prisma.commercePayment.groupBy({ by: ['orderId'], where: { companyId, orderId: { in: owedIds }, status: 'CREDIT_NOTE' }, _sum: { amount: true } })
      : [],
    // Quotations not sold yet (no sale order): nothing is in the books, but the whole amount is still to collect.
    prisma.crmQuotation.findMany({
      where: { companyId, orderId: null, status: { in: ['DRAFT', 'SENT', 'ACCEPTED', 'ACCEPTING'] } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, quoteNumber: true, customerId: true, status: true, grandTotal: true, currency: true, createdAt: true, validUntil: true },
    }),
  ]);
  const quoteOf = new Map(fromQuotes.map((q) => [q.orderId!, q.quoteNumber]));
  const creditOf = new Map(credits.map((c) => [c.orderId, c._sum.amount ?? 0]));

  // OWED (ជំពាក់) = nothing paid yet; DEPOSIT = part paid (the deposit), the rest still owed.
  const arItems = owedOrders.map((o) => {
    const balance = r2(Math.max(0, o.grandTotal - o.paidAmount));
    const credited = r2(creditOf.get(o.id) ?? 0);
    const deposit = r2(Math.max(0, o.paidAmount - credited));
    // Overdue = past the due date (payment terms); no due date = due on the order day
    const dueAt = (o.dueDate ?? o.orderDate).getTime();
    const todayStart = new Date(new Date(now + 7 * 3600_000).toISOString().slice(0, 10) + 'T00:00:00Z').getTime() - 7 * 3600_000;
    const daysOverdue = dueAt < todayStart ? Math.floor((todayStart - dueAt) / 86400_000) + 1 : 0;
    return {
      ...o,
      balance,
      daysOverdue,
      overdue: daysOverdue > 0,
      bucket: bucketOf(o.orderDate),
      deposit,
      credited,
      payState: deposit > 0 ? ('DEPOSIT' as const) : ('OWED' as const),
      invoiced: Boolean(o.invoiceDocumentId),
      quoteNumber: quoteOf.get(o.id) ?? null,
    };
  });

  const customerIds = [...new Set(openQuotes.map((q) => q.customerId).filter((x): x is string => !!x))];
  const customers = customerIds.length ? await prisma.customer.findMany({ where: { companyId, id: { in: customerIds } }, select: { id: true, name: true } }) : [];
  const customerName = new Map(customers.map((c) => [c.id, c.name]));
  const quoteItems = openQuotes
    .filter((q) => q.grandTotal > 0)
    .map((q) => ({
      id: q.id,
      quoteNumber: q.quoteNumber,
      customerName: (q.customerId && customerName.get(q.customerId)) || '—',
      status: q.status,
      currency: q.currency,
      createdAt: q.createdAt,
      validUntil: q.validUntil,
      expired: Boolean(q.validUntil && q.validUntil.getTime() < now - 86400_000),
      grandTotal: r2(q.grandTotal),
      deposit: 0,
      balance: r2(q.grandTotal),
      payState: 'OWED' as const,
    }));

  const apItems = bills
    .map((b) => {
      const total = dec(b.totalAmount);
      const paid = dec(b.paidAmount);
      const balance = r2(Math.max(0, total - paid));
      return {
        id: b.id,
        billNumber: b.billNumber,
        supplierName: b.supplierName,
        billDate: b.billDate,
        dueDate: b.dueDate,
        totalAmount: total,
        paidAmount: paid,
        balance,
        status: b.status,
        account: `${b.expenseAccount.code} ${b.expenseAccount.name}`,
        bucket: bucketOf(b.dueDate ?? b.billDate),
      };
    })
    .filter((b) => b.balance > 0);

  return {
    arTotal: r2(arItems.reduce((s, i) => s + i.balance, 0)),
    arItems,
    arDepositTotal: r2(arItems.reduce((s, i) => s + i.deposit, 0)),
    quoteTotal: r2(quoteItems.filter((q) => !q.expired).reduce((s, q) => s + q.balance, 0)),
    quoteItems,
    apTotal: r2(apItems.reduce((s, i) => s + i.balance, 0)),
    apItems,
  };
}
