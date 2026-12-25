import { Router } from 'express';
import { z } from 'zod';
import type { Prisma as P } from '@dataflow/database';
import { prisma, ah, parse, HttpError, notFound } from '../lib/core';
import { BUILTIN_ACCOUNTS, balanceOf, codesFor, getAccountMap } from '../lib/accountMap';
import { requireAuth } from '../middleware/auth';
import { resolveActiveCompany, assertCompanyRole } from '../middleware/company';
import { nextDocumentNumber, renderDocumentPdfBuffer, type DocumentReportStyle } from '../lib/documentStudioEngine';
import {
  computeArApAging,
  computeBalanceSheet,
  computeCashFlowSummary,
  computeProfitAndLoss,
  computeTrialBalance,
  ensurePeriod,
  ensureWorkspaceAccountingSetup,
  postJournalEntry,
  reverseJournalEntry,
} from '../lib/accountingEngine';
import { assertPeriodHasEnded, findPostingGaps, postMissingEntries } from '../lib/postingGaps';
import { approveSupplierBill, billJson, createSupplierBill, paySupplierBill, rejectSupplierBill } from '../lib/supplierBills';

export const accountingRouter = Router();
accountingRouter.use(requireAuth);

// ───────────────────────── Financial Overview ─────────────────────────

accountingRouter.get(
  '/overview',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    await ensureWorkspaceAccountingSetup(company!.id);

    const [tb, pnl, bs, cf, aging, setting, periods, recentEntries, unmatchedBankCount] = await Promise.all([
      computeTrialBalance(company!.id),
      computeProfitAndLoss(company!.id),
      computeBalanceSheet(company!.id),
      computeCashFlowSummary(company!.id),
      computeArApAging(company!.id),
      prisma.accountingSetting.findUnique({ where: { companyId: company!.id } }),
      prisma.accountingPeriod.findMany({ where: { companyId: company!.id }, orderBy: { periodKey: 'desc' }, take: 6 }),
      prisma.journalEntry.findMany({
        where: { companyId: company!.id },
        orderBy: [{ entryDate: 'desc' }, { createdAt: 'desc' }],
        take: 10,
        include: { journal: { select: { code: true, name: true } }, _count: { select: { lines: true } } },
      }),
      prisma.bankTransaction.count({ where: { companyId: company!.id, status: 'UNMATCHED' } }),
    ]);

    const amap = await getAccountMap(company!.id);
    const arAcc = { balance: balanceOf(tb.rows, codesFor(amap, '1200')) };
    const apAcc = { balance: balanceOf(tb.rows, codesFor(amap, '2100')) };
    const vatPayableAcc = { balance: balanceOf(tb.rows, codesFor(amap, '2200')) };

    res.json({
      kpis: {
        cashAndBankBalance: cf.netCashBalance,
        accountsReceivable: arAcc?.balance ?? 0,
        accountsPayable: apAcc?.balance ?? 0,
        vatPayable: vatPayableAcc?.balance ?? 0,
        totalRevenue: pnl.totalRevenue,
        grossProfit: pnl.grossProfit,
        netIncome: pnl.netIncome,
        totalAssets: bs.totalAssets,
        isTrialBalanceBalanced: tb.isBalanced,
        isBalanceSheetBalanced: bs.isBalanced,
        unmatchedBankTransactions: unmatchedBankCount,
        arOverdueCount: aging.arItems.length,
        apOpenCount: aging.apItems.length,
      },
      setting,
      currentPeriod: periods[0] ?? null,
      recentEntries: recentEntries.map((e) => ({
        ...e,
        totalDebit: Number(e.totalDebit),
        totalCredit: Number(e.totalCredit),
      })),
    });
  }),
);

// ───────────────────────── Chart of Accounts ─────────────────────────

accountingRouter.get(
  '/accounts',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const tb = await computeTrialBalance(company!.id);
    const all = await prisma.chartOfAccount.findMany({ where: { companyId: company!.id }, orderBy: { code: 'asc' } });
    const balMap = new Map(tb.rows.map((r) => [r.accountId, r]));
    res.json({
      items: all.map((a) => ({
        ...a,
        totalDebit: balMap.get(a.id)?.totalDebit ?? 0,
        totalCredit: balMap.get(a.id)?.totalCredit ?? 0,
        balance: balMap.get(a.id)?.balance ?? 0,
      })),
    });
  }),
);

accountingRouter.post(
  '/accounts',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    await ensureWorkspaceAccountingSetup(company!.id);
    const body = parse(
      z.object({
        code: z.string().trim().min(2).max(20),
        name: z.string().trim().min(2).max(160),
        nameKm: z.string().trim().max(160).optional().nullable(),
        nameZh: z.string().trim().max(160).optional().nullable(),
        accountType: z.enum(['ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE']),
        subType: z.string().trim().max(40).default('GENERAL'),
        taxTag: z.string().trim().max(40).optional().nullable(),
        description: z.string().trim().max(400).optional().nullable(),
      }),
      req.body,
    );
    const normalBalance = body.accountType === 'ASSET' || body.accountType === 'EXPENSE' ? 'DEBIT' : 'CREDIT';
    const account = await prisma.chartOfAccount.create({
      data: {
        companyId: company!.id,
        code: body.code,
        name: body.name,
        nameKm: body.nameKm ?? null,
        nameZh: body.nameZh ?? null,
        accountType: body.accountType,
        subType: body.subType,
        normalBalance,
        taxTag: body.taxTag ?? null,
        description: body.description ?? null,
        isSystem: false,
      },
    });
    res.status(201).json({ account });
  }),
);

/** Rename an account (English / Khmer / Chinese) or switch it on/off. The code and type stay, so history is unchanged. */
accountingRouter.patch(
  '/accounts/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const existing = await prisma.chartOfAccount.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Account');
    const body = parse(
      z.object({
        name: z.string().trim().min(2).max(160).optional(),
        nameKm: z.string().trim().max(160).optional().nullable(),
        nameZh: z.string().trim().max(160).optional().nullable(),
        description: z.string().trim().max(400).optional().nullable(),
        isActive: z.boolean().optional(),
      }),
      req.body,
    );
    if (body.isActive === false && existing.isSystem) throw new HttpError(409, 'Built-in accounts cannot be switched off; map them to your own account in Accounting Settings instead.');
    const account = await prisma.chartOfAccount.update({
      where: { id: existing.id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.nameKm !== undefined ? { nameKm: body.nameKm || null } : {}),
        ...(body.nameZh !== undefined ? { nameZh: body.nameZh || null } : {}),
        ...(body.description !== undefined ? { description: body.description || null } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
      },
    });
    res.json({ account });
  }),
);

/** Which of the company's own accounts each automatic posting uses (built-in code -> company code). */
accountingRouter.get(
  '/account-map',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    await ensureWorkspaceAccountingSetup(company!.id);
    const [map, accounts] = await Promise.all([
      getAccountMap(company!.id),
      prisma.chartOfAccount.findMany({ where: { companyId: company!.id, isActive: true }, orderBy: { code: 'asc' }, select: { code: true, name: true, nameKm: true, nameZh: true, accountType: true } }),
    ]);
    const typeOf = new Map(accounts.map((a) => [a.code, a.accountType]));
    res.json({
      items: BUILTIN_ACCOUNTS.map((b) => ({ ...b, accountType: typeOf.get(b.code) ?? null, mappedTo: map[b.code] ?? null })),
      accounts,
    });
  }),
);

accountingRouter.put(
  '/account-map',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(z.object({ map: z.record(z.string().max(20).nullable()) }), req.body);
    const builtIns = new Set(BUILTIN_ACCOUNTS.map((b) => b.code));
    const accounts = await prisma.chartOfAccount.findMany({ where: { companyId: company!.id }, select: { code: true, accountType: true, isActive: true } });
    const byCode = new Map(accounts.map((a) => [a.code, a]));
    const clean: Record<string, string> = {};
    for (const [from, to] of Object.entries(body.map)) {
      if (!builtIns.has(from)) throw new HttpError(400, `${from} is not a built-in posting account.`);
      if (!to || to === from) continue;
      const target = byCode.get(to);
      const source = byCode.get(from);
      if (!target) throw new HttpError(400, `Account ${to} is not in the Chart of Accounts.`);
      if (!target.isActive) throw new HttpError(400, `Account ${to} is switched off.`);
      if (source && source.accountType !== target.accountType) throw new HttpError(400, `${from} is ${source.accountType.toLowerCase()} but ${to} is ${target.accountType.toLowerCase()}: choose an account of the same type.`);
      clean[from] = to;
    }
    await prisma.accountingSetting.upsert({
      where: { companyId: company!.id },
      create: { companyId: company!.id, accountMap: clean as P.InputJsonValue },
      update: { accountMap: clean as P.InputJsonValue },
    });
    await prisma.accountingAuditEvent.create({
      data: { companyId: company!.id, action: 'ACCOUNT_MAP_UPDATED', entityType: 'accounting_setting', entityId: company!.id, actorId: req.user!.id, actorName: req.user!.name, details: clean as P.InputJsonValue },
    });
    res.json({ map: clean });
  }),
);

// ───────────────────────── Journal Entries & Reversals ─────────────────────────

accountingRouter.get(
  '/journals',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    await ensureWorkspaceAccountingSetup(company!.id);
    const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
    const [entries, journals] = await Promise.all([
      prisma.journalEntry.findMany({
        where: { companyId: company!.id, ...(status ? { status } : {}) },
        orderBy: [{ entryDate: 'desc' }, { createdAt: 'desc' }],
        take: 150,
        include: {
          journal: { select: { id: true, code: true, name: true } },
          lines: {
            orderBy: { lineNo: 'asc' },
            include: { account: { select: { id: true, code: true, name: true, nameKm: true, accountType: true } } },
          },
        },
      }),
      prisma.accountingJournal.findMany({ where: { companyId: company!.id, isActive: true }, orderBy: { code: 'asc' } }),
    ]);

    res.json({
      journals,
      items: entries.map((e) => ({
        ...e,
        totalDebit: Number(e.totalDebit),
        totalCredit: Number(e.totalCredit),
        lines: e.lines.map((l) => ({
          ...l,
          debit: Number(l.debit),
          credit: Number(l.credit),
          originalAmount: Number(l.originalAmount),
        })),
      })),
    });
  }),
);

accountingRouter.post(
  '/journals',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        journalCode: z.string().trim().default('GJ'),
        entryDate: z.string().optional(),
        description: z.string().trim().min(2).max(400),
        reference: z.string().trim().max(120).optional().nullable(),
        sourceType: z.string().trim().default('MANUAL'),
        currency: z.enum(['USD', 'KHR']).default('USD'),
        exchangeRate: z.number().min(1000).max(10000).default(4100),
        idempotencyKey: z.string().trim().max(120).optional().nullable(),
        lines: z
          .array(
            z.object({
              accountCode: z.string().trim().optional(),
              accountId: z.string().uuid().optional(),
              description: z.string().trim().max(300).optional(),
              debit: z.number().min(0).default(0),
              credit: z.number().min(0).default(0),
              partnerName: z.string().trim().max(160).optional().nullable(),
            }),
          )
          .min(2),
      }),
      req.body,
    );

    const entry = await postJournalEntry({
      companyId: company!.id,
      journalCode: body.journalCode,
      entryDate: body.entryDate ? new Date(body.entryDate) : new Date(),
      description: body.description,
      reference: body.reference ?? null,
      sourceType: body.sourceType,
      currency: body.currency,
      exchangeRate: body.exchangeRate,
      idempotencyKey: body.idempotencyKey ?? null,
      actorId: req.user!.id,
      actorName: req.user!.name,
      lines: body.lines,
    });

    res.status(201).json({
      entry: {
        ...entry,
        totalDebit: Number(entry.totalDebit),
        totalCredit: Number(entry.totalCredit),
        lines: entry.lines.map((l) => ({ ...l, debit: Number(l.debit), credit: Number(l.credit) })),
      },
    });
  }),
);

accountingRouter.post(
  '/journals/:id/reverse',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);
    const reversal = await reverseJournalEntry(company!.id, req.params.id, body.reason, req.user!.id, req.user!.name);
    res.status(201).json({
      reversal: { ...reversal, totalDebit: Number(reversal.totalDebit), totalCredit: Number(reversal.totalCredit) },
    });
  }),
);

// ───────────────────────── General Ledger ─────────────────────────

accountingRouter.get(
  '/ledger',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    await ensureWorkspaceAccountingSetup(company!.id);
    const accountId = typeof req.query.accountId === 'string' && req.query.accountId ? req.query.accountId : undefined;

    const lines = await prisma.journalEntryLine.findMany({
      where: {
        companyId: company!.id,
        ...(accountId ? { accountId } : {}),
        journalEntry: { status: { in: ['POSTED', 'REVERSED'] } },
      },
      orderBy: [{ journalEntry: { entryDate: 'asc' } }, { lineNo: 'asc' }],
      include: {
        account: { select: { id: true, code: true, name: true, nameKm: true, normalBalance: true } },
        journalEntry: { select: { id: true, entryNumber: true, entryDate: true, description: true, reference: true, status: true, sourceType: true } },
      },
      take: 500,
    });

    const runningMap = new Map<string, number>();
    const items = lines.map((l) => {
      const d = Number(l.debit);
      const c = Number(l.credit);
      const prev = runningMap.get(l.accountId) ?? 0;
      const next = Math.round((prev + (l.account.normalBalance === 'DEBIT' ? d - c : c - d)) * 100) / 100;
      runningMap.set(l.accountId, next);
      return {
        id: l.id,
        entryId: l.journalEntry.id,
        entryNumber: l.journalEntry.entryNumber,
        entryDate: l.journalEntry.entryDate,
        status: l.journalEntry.status,
        sourceType: l.journalEntry.sourceType,
        reference: l.journalEntry.reference,
        accountCode: l.account.code,
        accountName: l.account.name,
        description: l.description || l.journalEntry.description,
        partnerName: l.partnerName,
        debit: d,
        credit: c,
        runningBalance: next,
      };
    });

    res.json({ items: items.reverse() });
  }),
);

// ───────────────────────── Financial Reports & PDF Export ─────────────────────────

/** ?period=YYYY-MM | ?from=YYYY-MM-DD&to=YYYY-MM-DD → a date range for P&L / trial balance (none = all time). */
function reportRange(q: Record<string, unknown>): { from?: Date; to?: Date; label: string } {
  const period = typeof q.period === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(q.period) ? q.period : null;
  if (period) {
    const [y, m] = period.split('-').map(Number);
    return { from: new Date(Date.UTC(y, m - 1, 1)), to: new Date(Date.UTC(y, m, 0, 23, 59, 59, 999)), label: period };
  }
  const d = (v: unknown, end: boolean) =>
    typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T${end ? '23:59:59.999' : '00:00:00.000'}Z`) : undefined;
  const from = d(q.from, false);
  const to = d(q.to, true);
  return { from, to, label: from || to ? `${q.from ?? '…'} → ${q.to ?? '…'}` : 'All time' };
}

/**
 * Customer payments received (cash, bank, KHQR, card) for the accountant, who may not have Sales access.
 * Read-only; ?period=YYYY-MM narrows to one month.
 */
accountingRouter.get(
  '/payments-received',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const range = reportRange(req.query);
    const items = await prisma.commercePayment.findMany({
      where: { companyId: company!.id, ...(range.from || range.to ? { createdAt: { ...(range.from ? { gte: range.from } : {}), ...(range.to ? { lte: range.to } : {}) } } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 200,
      select: {
        id: true, amount: true, currency: true, method: true, reference: true, ledgerAccountCode: true, status: true, recordedByName: true, createdAt: true,
        order: { select: { id: true, orderNumber: true, customerName: true, grandTotal: true } },
      },
    });
    const byMethod: Record<string, number> = {};
    for (const p of items) if (p.status !== 'REFUNDED' && p.status !== 'CREDIT_NOTE' && p.currency !== 'KHR') byMethod[p.method] = Math.round(((byMethod[p.method] ?? 0) + p.amount) * 100) / 100;
    res.json({ items, byMethod, total: Math.round(Object.values(byMethod).reduce((a, b) => a + b, 0) * 100) / 100, range: range.label });
  }),
);

accountingRouter.get(
  '/reports/:type',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const type = req.params.type;
    const range = reportRange(req.query);
    if (type === 'trial-balance') return res.json(await computeTrialBalance(company!.id, range.to ? { to: range.to } : undefined));
    if (type === 'pnl') return res.json({ ...(await computeProfitAndLoss(company!.id, range)), range: range.label });
    if (type === 'balance-sheet') return res.json(await computeBalanceSheet(company!.id));
    if (type === 'cash-flow') return res.json(await computeCashFlowSummary(company!.id));
    if (type === 'aging') return res.json(await computeArApAging(company!.id));
    throw new HttpError(400, `Unsupported report type "${type}"`);
  }),
);

accountingRouter.get(
  '/reports/:type/pdf',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const comp = await prisma.company.findUnique({ where: { id: company!.id }, select: { name: true, displayName: true, taxIdentifier: true } });
    const type = req.params.type;
    const rawStyle = typeof req.query.style === 'string' ? req.query.style : 'modern';
    const style = (['modern', 'classic', 'corporate', 'minimal'].includes(rawStyle) ? rawStyle : 'modern') as DocumentReportStyle;

    let title = 'Financial Report';
    let items: Record<string, unknown>[] = [];
    let totalAmount = 0;

    if (type === 'pnl') {
      const range = reportRange(req.query);
      const pnl = await computeProfitAndLoss(company!.id, range);
      title = `PROFIT & LOSS STATEMENT / របាយការណ៍លទ្ធផល — ${range.label}`;
      items = [
        ...pnl.revenues.map((r) => ({ name: `${r.code} ${r.name}`, quantity: 'Revenue', total: r.balance })),
        ...pnl.cogs.map((r) => ({ name: `${r.code} ${r.name}`, quantity: 'COGS', total: -r.balance })),
        ...pnl.operatingExpenses.map((r) => ({ name: `${r.code} ${r.name}`, quantity: 'Expense', total: -r.balance })),
        { name: 'Profit before tax', quantity: 'Subtotal', total: pnl.profitBeforeTax },
        { name: `Estimated Tax on Profit (${Math.round(pnl.taxOnProfitRate * 100)}%)`, quantity: 'Tax', total: -pnl.estimatedTaxOnProfit },
      ];
      totalAmount = pnl.profitAfterTax;
    } else if (type === 'balance-sheet') {
      const bs = await computeBalanceSheet(company!.id);
      title = 'BALANCE SHEET / តារាងតុល្យការ';
      items = [
        ...bs.assets.map((r) => ({ name: `${r.code} ${r.name}`, quantity: 'Asset', total: r.balance })),
        ...bs.liabilities.map((r) => ({ name: `${r.code} ${r.name}`, quantity: 'Liability', total: r.balance })),
        ...bs.equity.map((r) => ({ name: `${r.code} ${r.name}`, quantity: 'Equity', total: r.balance })),
        { name: 'Current Period Net Income', quantity: 'Equity', total: bs.currentPeriodNetIncome },
      ];
      totalAmount = bs.totalAssets;
    } else {
      const tb = await computeTrialBalance(company!.id);
      title = 'TRIAL BALANCE / តារាងតុល្យភាពសាកល្បង';
      items = tb.activeRows.map((r) => ({ name: `${r.code} ${r.name}`, quantity: r.totalDebit, unit_price: r.totalCredit, total: r.balance }));
      totalAmount = tb.totalDebits;
    }

    const pdfBuf = await renderDocumentPdfBuffer(
      {
        documentNumber: `FIN-${type.toUpperCase()}-${new Date().toISOString().slice(0, 10)}`,
        docType: 'FINANCIAL_REPORT',
        title,
        status: 'ISSUED',
        paymentStatus: 'VERIFIED',
        paperSize: 'A4',
        orientation: 'PORTRAIT',
        currency: 'USD',
        subtotal: totalAmount,
        discountAmount: 0,
        taxAmount: 0,
        totalAmount,
        paidAmount: 0,
        paymentMethod: null,
        snapshotData: {
          company: { name: comp?.displayName || comp?.name || 'Workspace', tin: comp?.taxIdentifier || 'Not Set', exchangeRateKhr: 4100 },
          invoice: { number: `FIN-${type.toUpperCase()}`, date: new Date().toISOString().slice(0, 10) },
          items,
        },
        snapshotLayout: {
          marginMm: 14,
          accentColor: '#4F46E5',
          showPageNumbers: true,
          blocks: [
            { id: 'h1', type: 'HEADER', title, content: `${comp?.displayName || comp?.name || 'Workspace'} · As of ${new Date().toISOString().slice(0, 10)} · CIFRS for SMEs` },
            {
              id: 't1',
              type: 'ITEMS_TABLE',
              title: 'Ledger Account Summary / សង្ខេបគណនី',
              columns:
                type === 'trial-balance'
                  ? [
                      { key: 'name', label: 'Account / គណនី', align: 'left' },
                      { key: 'quantity', label: 'Debit ($)', align: 'right' },
                      { key: 'unit_price', label: 'Credit ($)', align: 'right' },
                      { key: 'total', label: 'Balance ($)', align: 'right' },
                    ]
                  : [
                      { key: 'name', label: 'Account / គណនី', align: 'left' },
                      { key: 'quantity', label: 'Section', align: 'right' },
                      { key: 'total', label: 'Amount ($)', align: 'right' },
                    ],
            },
            { id: 'tot', type: 'TOTALS_BOX' },
            { id: 'sig', type: 'SIGNATURE_ROW', signatures: ['Prepared By (Accountant)', 'Approved By (Director)'] },
            { id: 'ft', type: 'FOOTER', content: 'Generated from AutoBooks Smart Accounting General Ledger · Review with qualified Cambodian accountant', align: 'center' },
          ],
        },
      },
      style,
    );

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="AutoBooks-${type}-${new Date().toISOString().slice(0, 10)}.pdf"`);
    res.send(pdfBuf);
  }),
);

// ───────────────────────── Accounts Payable & Expenses (Supplier Bills) ─────────────────────────

accountingRouter.get(
  '/bills',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    await ensureWorkspaceAccountingSetup(company!.id);
    const items = await prisma.supplierBill.findMany({
      where: { companyId: company!.id },
      orderBy: { createdAt: 'desc' },
      include: { expenseAccount: { select: { id: true, code: true, name: true, nameKm: true } } },
    });
    res.json({
      items: items.map((b) => ({
        ...b,
        subtotal: Number(b.subtotal),
        taxAmount: Number(b.taxAmount),
        totalAmount: Number(b.totalAmount),
        paidAmount: Number(b.paidAmount),
      })),
    });
  }),
);

accountingRouter.post(
  '/bills',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        supplierName: z.string().trim().min(1).max(160),
        supplierPhone: z.string().trim().max(60).optional().nullable(),
        billDate: z.string().optional(),
        dueDate: z.string().optional().nullable(),
        category: z.enum(['EXPENSE', 'INVENTORY', 'UTILITY', 'RENT', 'SERVICE']).default('EXPENSE'),
        expenseAccountId: z.string().uuid(),
        subtotal: z.number().positive(),
        taxAmount: z.number().min(0).default(0),
        notes: z.string().trim().max(500).optional().nullable(),
        approveImmediately: z.boolean().default(true),
      }),
      req.body,
    );
    const bill = await createSupplierBill(company!.id, { id: req.user!.id, name: req.user!.name }, { ...body, approve: body.approveImmediately });
    res.status(201).json({ bill: billJson(bill) });
  }),
);

accountingRouter.post(
  '/bills/:id/approve',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const bill = await approveSupplierBill(company!.id, req.params.id, { id: req.user!.id, name: req.user!.name });
    res.json({ bill: billJson(bill) });
  }),
);

accountingRouter.post(
  '/bills/:id/reject',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(z.object({ reason: z.string().trim().max(300).optional().nullable() }), req.body ?? {});
    const bill = await rejectSupplierBill(company!.id, req.params.id, { id: req.user!.id, name: req.user!.name }, body.reason);
    res.json({ bill: billJson(bill) });
  }),
);

accountingRouter.post(
  '/bills/:id/pay',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        amount: z.number().positive(),
        method: z.enum(['BANK_TRANSFER', 'CASH', 'KHQR']).default('BANK_TRANSFER'),
        reference: z.string().trim().max(120).optional().nullable(),
        ledgerAccountCode: z.string().trim().max(20).optional().nullable(),
        paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
      }),
      req.body,
    );
    const { bill, journalEntryId } = await paySupplierBill(company!.id, req.params.id, { id: req.user!.id, name: req.user!.name }, body);
    res.json({ bill: { ...bill, totalAmount: Number(bill.totalAmount), paidAmount: Number(bill.paidAmount) }, journalEntryId });
  }),
);

// ───────────────────────── Cash & Bank Reconciliation ─────────────────────────

accountingRouter.get(
  '/bank-accounts',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    await ensureWorkspaceAccountingSetup(company!.id);
    const [accounts, transactions, tb] = await Promise.all([
      prisma.bankAccount.findMany({
        where: { companyId: company!.id, isActive: true },
        include: { ledgerAccount: { select: { id: true, code: true, name: true } } },
      }),
      prisma.bankTransaction.findMany({
        where: { companyId: company!.id },
        orderBy: { txDate: 'desc' },
        take: 100,
        include: { bankAccount: { select: { id: true, name: true, bankName: true } } },
      }),
      computeTrialBalance(company!.id),
    ]);
    const balMap = new Map(tb.rows.map((r) => [r.accountId, r.balance]));
    res.json({
      accounts: accounts.map((a) => ({ ...a, openingBalance: Number(a.openingBalance), ledgerBalance: balMap.get(a.ledgerAccountId) ?? 0 })),
      transactions: transactions.map((t) => ({ ...t, amount: Number(t.amount) })),
    });
  }),
);

accountingRouter.post(
  '/bank-transactions',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        bankAccountId: z.string().uuid(),
        txDate: z.string().optional(),
        description: z.string().trim().min(2).max(300),
        reference: z.string().trim().max(120).optional().nullable(),
        amount: z.number(),
      }),
      req.body,
    );
    const tx = await prisma.bankTransaction.create({
      data: {
        companyId: company!.id,
        bankAccountId: body.bankAccountId,
        txDate: body.txDate ? new Date(body.txDate) : new Date(),
        description: body.description,
        reference: body.reference ?? null,
        amount: body.amount,
      },
    });
    res.status(201).json({ transaction: { ...tx, amount: Number(tx.amount) } });
  }),
);

accountingRouter.post(
  '/bank-transactions/:id/match',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const tx = await prisma.bankTransaction.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!tx) throw notFound('Bank transaction');
    const body = parse(z.object({ journalEntryId: z.string().uuid() }), req.body);
    const je = await prisma.journalEntry.findFirst({ where: { id: body.journalEntryId, companyId: company!.id, status: 'POSTED' } });
    if (!je) throw notFound('Posted journal entry');

    const updated = await prisma.bankTransaction.update({
      where: { id: tx.id },
      data: { status: 'MATCHED', matchedJournalEntryId: je.id, matchedAt: new Date(), matchedByName: req.user!.name },
    });
    await prisma.accountingAuditEvent.create({
      data: {
        companyId: company!.id,
        action: 'BANK_RECONCILED',
        entityType: 'bank_transaction',
        entityId: tx.id,
        actorId: req.user!.id,
        actorName: req.user!.name,
        details: { journalEntryNumber: je.entryNumber, amount: Number(tx.amount) } as P.InputJsonValue,
      },
    });
    res.json({ transaction: { ...updated, amount: Number(updated.amount) } });
  }),
);

// ───────────────────────── Accounting Periods & Closing ─────────────────────────

accountingRouter.get(
  '/periods',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    await ensureWorkspaceAccountingSetup(company!.id);
    const items = await prisma.accountingPeriod.findMany({
      where: { companyId: company!.id },
      orderBy: { periodKey: 'desc' },
      include: { _count: { select: { entries: true } } },
    });
    res.json({ items });
  }),
);

accountingRouter.post(
  '/periods',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(z.object({ periodKey: z.string().regex(/^\d{4}-\d{2}$/, 'Use YYYY-MM') }), req.body);
    const period = await ensurePeriod(company!.id, body.periodKey);
    res.status(201).json({ period });
  }),
);

accountingRouter.post(
  '/periods/:id/close',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const existing = await prisma.accountingPeriod.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Accounting period');
    assertPeriodHasEnded(existing.periodKey);
    const period = await prisma.accountingPeriod.update({
      where: { id: existing.id },
      data: { status: 'CLOSED', closedById: req.user!.id, closedByName: req.user!.name, closedAt: new Date() },
    });
    await prisma.accountingAuditEvent.create({
      data: {
        companyId: company!.id,
        action: 'PERIOD_CLOSED',
        entityType: 'accounting_period',
        entityId: period.id,
        actorId: req.user!.id,
        actorName: req.user!.name,
        details: { periodKey: period.periodKey } as P.InputJsonValue,
      },
    });
    res.json({ period });
  }),
);

accountingRouter.post(
  '/periods/:id/reopen',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const existing = await prisma.accountingPeriod.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Accounting period');
    const body = parse(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);
    const period = await prisma.accountingPeriod.update({
      where: { id: existing.id },
      data: { status: 'OPEN', reopenReason: body.reason },
    });
    await prisma.accountingAuditEvent.create({
      data: {
        companyId: company!.id,
        action: 'PERIOD_REOPENED',
        entityType: 'accounting_period',
        entityId: period.id,
        actorId: req.user!.id,
        actorName: req.user!.name,
        details: { periodKey: period.periodKey, reason: body.reason } as P.InputJsonValue,
      },
    });
    res.json({ period });
  }),
);

// ───────────────────────── Sales & payments missing from the books ─────────────────────────

accountingRouter.get(
  '/posting-gaps',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    res.json(await findPostingGaps(company!.id));
  }),
);

accountingRouter.post(
  '/posting-gaps/post',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const result = await postMissingEntries(company!.id, { id: req.user!.id, name: req.user!.name });
    res.json({ ...result, remaining: await findPostingGaps(company!.id) });
  }),
);

// ───────────────────────── Settings, Posting Rules & Audit ─────────────────────────

accountingRouter.get(
  '/settings',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    await ensureWorkspaceAccountingSetup(company!.id);
    const [setting, rules, auditEvents] = await Promise.all([
      prisma.accountingSetting.findUnique({ where: { companyId: company!.id } }),
      prisma.postingRule.findMany({ where: { companyId: company!.id }, orderBy: { triggerEvent: 'asc' } }),
      prisma.accountingAuditEvent.findMany({ where: { companyId: company!.id }, orderBy: { createdAt: 'desc' }, take: 40 }),
    ]);
    res.json({ setting, rules, auditEvents });
  }),
);

accountingRouter.put(
  '/settings',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    await ensureWorkspaceAccountingSetup(company!.id);
    const body = parse(
      z.object({
        framework: z.enum(['CIFRS_SME', 'CIFRS', 'CASH_BASIS']).optional(),
        functionalCurrency: z.enum(['USD', 'KHR']).optional(),
        defaultExchangeRateKhr: z.number().int().min(1000).max(10000).optional(),
        fiscalYearStartMonth: z.number().int().min(1).max(12).optional(),
        autoPostSales: z.boolean().optional(),
        autoPostPayments: z.boolean().optional(),
        autoPostCogs: z.boolean().optional(),
        autoPostTuition: z.boolean().optional(),
        tuitionRecognition: z.enum(['EARNED_IMMEDIATELY', 'DEFERRED_REVENUE']).optional(),
        accountantReviewed: z.boolean().optional(),
        taxMode: z.enum(['VAT', 'NO_VAT', 'BOTH']).optional(),
      }),
      req.body,
    );
    const setting = await prisma.accountingSetting.update({ where: { companyId: company!.id }, data: body });
    res.json({ setting });
  }),
);
