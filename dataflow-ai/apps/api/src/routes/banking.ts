import { Router } from 'express';
import multer from 'multer';
import { tmpdir } from 'node:os';
import { unlink } from 'node:fs/promises';
import { z } from 'zod';
import { ah, parse, audit, prisma } from '../lib/core';
import { resolveActiveCompany, assertCompanyRole } from '../middleware/company';
import {
  getBankingDashboard,
  listBankAccounts,
  createBankAccount,
  getBankRegister,
  writeCheckOrDirectPayment,
  recordUndepositedReceipt,
  listUndepositedReceipts,
  makeDeposit,
  transferFunds,
  reconcileAccount,
  listReconciliations,
  importBankFeedLines,
  listLoans,
  createLoan,
  recordLoanRepayment,
  listOtherNames,
  createOtherName,
  archiveOtherName,
  cashGoesToUndeposited,
  setCashToUndeposited,
} from '../lib/bankingService';
import {
  readStatementFile,
  summarize,
  suggestFeedMatches,
  acceptFeedMatch,
  unmatchFeedLine,
  recordFeedLine,
  statementForReconcile,
  guessAccountFor,
} from '../lib/bankStatements';

export const bankingRouter = Router();

// ───────────────────────── Dashboard & Reference Accounts ─────────────────────────

bankingRouter.get(
  '/dashboard',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const data = await getBankingDashboard(company!.id);
    const coa = await prisma.chartOfAccount.findMany({
      where: { companyId: company!.id, isActive: true },
      orderBy: { code: 'asc' },
      select: { id: true, code: true, name: true, nameKm: true, accountType: true, subType: true },
    });
    res.json({ ...data, chartOfAccounts: coa, settings: { cashToUndeposited: await cashGoesToUndeposited(company!.id) } });
  }),
);

/** "Use Undeposited Funds": cash sales wait in Undeposited Funds until deposited (an accounting choice: admins only). */
bankingRouter.put(
  '/settings',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const { cashToUndeposited } = parse(z.object({ cashToUndeposited: z.boolean() }), req.body ?? {});
    const out = await setCashToUndeposited(company!.id, cashToUndeposited);
    await audit(req, 'banking.settings_update', 'accounting_settings', company!.id, { companyId: company!.id, cashToUndeposited });
    res.json(out);
  }),
);

// ───────────────────────── Bank Accounts ─────────────────────────

bankingRouter.get(
  '/accounts',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const accounts = await listBankAccounts(company!.id);
    res.json({ accounts });
  }),
);

bankingRouter.post(
  '/accounts',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        name: z.string().trim().min(2).max(120),
        bankName: z.string().trim().min(2).max(120),
        accountNumber: z.string().trim().max(80).optional().nullable(),
        currency: z.enum(['USD', 'KHR', 'THB', 'VND', 'CNY']).default('USD'),
        accountType: z
          .enum(['BANK', 'CASH', 'PETTY_CASH', 'DIGITAL_WALLET', 'CREDIT_CARD', 'UNDEPOSITED_FUNDS', 'CLEARING'])
          .default('BANK'),
        branchName: z.string().trim().max(120).optional().nullable(),
        ledgerAccountCode: z.string().trim().max(20).optional().nullable(),
        openingBalance: z.number().min(0).default(0),
        creditLimit: z.number().min(0).default(0),
        notes: z.string().trim().max(500).optional().nullable(),
      }),
      req.body,
    );
    const result = await createBankAccount(company!.id, { id: req.user!.id, name: req.user!.name }, body);
    await audit(req, 'banking.account.created', 'bank_account', result.account.id, {
      name: body.name,
      accountType: body.accountType,
      openingBalance: body.openingBalance,
    });
    res.status(201).json(result);
  }),
);

// ───────────────────────── Bank Register (Ctrl+R) ─────────────────────────

bankingRouter.get(
  '/register/:accountId',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const search = typeof req.query.search === 'string' ? req.query.search : undefined;
    const reconciled =
      req.query.reconciled === 'yes' || req.query.reconciled === 'no' ? req.query.reconciled : 'all';
    const txType = typeof req.query.txType === 'string' ? req.query.txType : undefined;
    const limit = req.query.limit ? Number(req.query.limit) : 200;
    const data = await getBankRegister(company!.id, req.params.accountId, { search, reconciled, txType, limit });
    res.json(data);
  }),
);

// ───────────────────────── Write Checks (Ctrl+W) / Credit Card Charges / Smart Payments ─────────────────────────

bankingRouter.post(
  '/checks',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        paymentKind: z
          .enum([
            'WRITE_CHECK',
            'CREDIT_CARD_CHARGE',
            'CREDIT_CARD_PAYMENT',
            'DIRECT_EXPENSE',
            'OWNER_DRAWING',
            'TAX_PAYMENT',
            'REIMBURSEMENT',
            'ASSET_PURCHASE',
          ])
          .default('WRITE_CHECK'),
        bankAccountId: z.string().uuid(),
        paymentDate: z.string().optional(),
        payeeType: z.enum(['VENDOR', 'EMPLOYEE', 'CUSTOMER', 'OTHER_NAME']).default('OTHER_NAME'),
        payeeId: z.string().uuid().optional().nullable(),
        payeeName: z.string().trim().min(1).max(160),
        debitAccountCode: z.string().trim().min(2).max(20),
        paymentMethod: z.string().trim().max(40).optional(),
        checkNumber: z.string().trim().max(60).optional().nullable(),
        reference: z.string().trim().max(120).optional().nullable(),
        memo: z.string().trim().max(400).optional().nullable(),
        currency: z.enum(['USD', 'KHR']).optional(),
        exchangeRate: z.number().positive().optional(),
        amount: z.number().positive(),
        idempotencyKey: z.string().trim().max(120).optional().nullable(),
      }),
      req.body,
    );
    const result = await writeCheckOrDirectPayment(company!.id, { id: req.user!.id, name: req.user!.name }, body);
    await audit(req, 'banking.payment.posted', 'banking_checks_payment', result.id, {
      paymentKind: body.paymentKind,
      payeeName: body.payeeName,
      amount: body.amount,
    });
    res.status(201).json(result);
  }),
);

// ───────────────────────── Undeposited Funds & Make Deposits ─────────────────────────

bankingRouter.get(
  '/undeposited-funds',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const status = req.query.status === 'DEPOSITED' || req.query.status === 'ALL' ? req.query.status : 'HELD';
    const receipts = await listUndepositedReceipts(company!.id, status);
    res.json({ receipts });
  }),
);

bankingRouter.post(
  '/undeposited-funds',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        payerName: z.string().trim().min(1).max(160),
        payerType: z.enum(['CUSTOMER', 'VENDOR', 'OTHER_NAME']).default('CUSTOMER'),
        sourceType: z.enum(['CUSTOMER_PAYMENT', 'SALES_RECEIPT', 'POS', 'ONLINE', 'OTHER']).default('CUSTOMER_PAYMENT'),
        paymentMethod: z.string().trim().max(40).default('CASH'),
        creditAccountCode: z.string().trim().max(20).optional(),
        receiptDate: z.string().optional(),
        reference: z.string().trim().max(120).optional().nullable(),
        memo: z.string().trim().max(400).optional().nullable(),
        currency: z.enum(['USD', 'KHR']).default('USD'),
        exchangeRate: z.number().positive().optional(),
        amount: z.number().positive(),
        idempotencyKey: z.string().trim().max(120).optional().nullable(),
      }),
      req.body,
    );
    const result = await recordUndepositedReceipt(company!.id, { id: req.user!.id, name: req.user!.name }, body);
    await audit(req, 'banking.undeposited.recorded', 'banking_undeposited_receipt', result.id, {
      payerName: body.payerName,
      amount: body.amount,
    });
    res.status(201).json(result);
  }),
);

bankingRouter.post(
  '/deposits',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        bankAccountId: z.string().uuid(),
        depositDate: z.string().optional(),
        reference: z.string().trim().max(120).optional().nullable(),
        memo: z.string().trim().max(400).optional().nullable(),
        providerFee: z.number().min(0).default(0),
        receiptIds: z.array(z.string().uuid()).optional(),
        extraLines: z
          .array(
            z.object({
              receivedFrom: z.string().trim().min(1).max(160),
              creditAccountCode: z.string().trim().min(2).max(20),
              paymentMethod: z.string().trim().max(40).optional(),
              reference: z.string().trim().max(120).optional().nullable(),
              memo: z.string().trim().max(300).optional().nullable(),
              amount: z.number().positive(),
            }),
          )
          .optional(),
        idempotencyKey: z.string().trim().max(120).optional().nullable(),
      }),
      req.body,
    );
    const result = await makeDeposit(company!.id, { id: req.user!.id, name: req.user!.name }, body);
    await audit(req, 'banking.deposit.posted', 'banking_deposit', result.id, {
      bankAccountId: body.bankAccountId,
      receiptIdsCount: body.receiptIds?.length ?? 0,
    });
    res.status(201).json(result);
  }),
);

// ───────────────────────── Transfer Funds ─────────────────────────

bankingRouter.post(
  '/transfers',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        fromAccountId: z.string().uuid(),
        toAccountId: z.string().uuid(),
        transferDate: z.string().optional(),
        amount: z.number().positive(),
        exchangeRate: z.number().positive().optional(),
        transferFee: z.number().min(0).default(0),
        reference: z.string().trim().max(120).optional().nullable(),
        memo: z.string().trim().max(400).optional().nullable(),
        idempotencyKey: z.string().trim().max(120).optional().nullable(),
      }),
      req.body,
    );
    const result = await transferFunds(company!.id, { id: req.user!.id, name: req.user!.name }, body);
    await audit(req, 'banking.transfer.posted', 'banking_transfer', result.id, {
      fromAccountId: body.fromAccountId,
      toAccountId: body.toAccountId,
      amount: body.amount,
    });
    res.status(201).json(result);
  }),
);

// ───────────────────────── Bank Reconciliation ─────────────────────────

bankingRouter.get(
  '/reconciliations',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const bankAccountId = typeof req.query.bankAccountId === 'string' ? req.query.bankAccountId : undefined;
    const reconciliations = await listReconciliations(company!.id, bankAccountId);
    res.json({ reconciliations });
  }),
);

bankingRouter.post(
  '/reconciliations',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        bankAccountId: z.string().uuid(),
        statementDate: z.string().min(8),
        statementEndingBalance: z.number(),
        clearedTransactionIds: z.array(z.string().uuid()).default([]),
        serviceCharge: z.number().min(0).default(0),
        interestEarned: z.number().min(0).default(0),
        notes: z.string().trim().max(400).optional().nullable(),
      }),
      req.body,
    );
    const result = await reconcileAccount(company!.id, { id: req.user!.id, name: req.user!.name }, body);
    res.status(201).json(result);
  }),
);

// ───────────────────────── Bank Feeds Import ─────────────────────────

bankingRouter.post(
  '/feeds/import',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        bankAccountId: z.string().uuid(),
        lines: z
          .array(
            z.object({
              txDate: z.string().min(8),
              description: z.string().trim().min(1).max(500),
              reference: z.string().trim().max(120).optional().nullable(),
              amount: z.number(),
              balance: z.number().optional().nullable(),
            }),
          )
          .min(1)
          .max(2000),
      }),
      req.body,
    );
    const result = await importBankFeedLines(company!.id, body);
    res.status(201).json(result);
  }),
);

// ───────────────────────── Bank statements: read the file, match with the books ─────────────────────────

const statementUpload = multer({ dest: tmpdir(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
const actorOf = (req: { user?: { id: string; name: string } }) => ({ id: req.user!.id, name: req.user!.name });

/**
 * Reads a statement file (Excel or CSV as the bank exports it) and shows what it found: the columns, the lines and
 * their totals. Nothing is saved yet. `mapping` (JSON of column numbers) fixes columns the reader did not recognise.
 */
bankingRouter.post(
  '/feeds/preview',
  statementUpload.single('file'),
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'Choose the statement file (Excel or CSV).' });
    try {
      const ext = (file.originalname.split('.').pop() ?? '').toLowerCase();
      if (!['xlsx', 'xls', 'csv'].includes(ext)) return res.status(422).json({ error: 'Use the Excel (.xlsx, .xls) or CSV file from the bank.' });
      let mapping: Record<string, number> | undefined;
      if (typeof req.body?.mapping === 'string' && req.body.mapping.trim()) {
        mapping = parse(z.record(z.enum(['date', 'description', 'reference', 'moneyIn', 'moneyOut', 'amount', 'balance']), z.number().int().min(0).max(200)), JSON.parse(req.body.mapping));
      }
      const read = readStatementFile(file.path, ext as 'xlsx' | 'xls' | 'csv', mapping);
      res.json({ ...read, summary: summarize(read.lines) });
    } finally {
      await unlink(file.path).catch(() => null);
    }
  }),
);

/** Statement lines not matched yet, each with the book entries it most likely is. */
bankingRouter.get(
  '/feeds/matches/:accountId',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const r = await suggestFeedMatches(company!.id, req.params.accountId);
    const view = (x: { id: string; tx_date: Date; description: string; reference: string | null; amount: string; tx_type: string; payee_name: string | null }) => ({
      id: x.id,
      txDate: x.tx_date.toISOString().slice(0, 10),
      description: x.description,
      reference: x.reference,
      amount: Number(x.amount),
      txType: x.tx_type,
      payeeName: x.payee_name,
    });
    const feedsById = new Map([...r.unmatched].map((f) => [f.id, f]));
    const booksById = new Map(r.candidates.map((b) => [b.id, view(b)]));
    res.json({
      suggestions: r.suggestions.map((sg) => ({ ...sg, books: sg.bookIds.map((id) => booksById.get(id)).filter(Boolean) })),
      feedLines: await (async () => {
        // All open statement lines (suggested or not), so the screen can show each one once.
        const all = await prisma.$queryRawUnsafe<{ id: string; tx_date: Date; description: string; reference: string | null; amount: string; tx_type: string; payee_name: string | null }[]>(
          `SELECT id, tx_date, description, reference, amount::text, tx_type, payee_name FROM bank_transactions
            WHERE company_id = $1::uuid AND bank_account_id = $2::uuid AND tx_type = 'BANK_FEED' AND status = 'UNMATCHED' AND NOT reconciled
            ORDER BY tx_date, created_at`,
          company!.id,
          req.params.accountId,
        );
        return all.map((f) => ({ ...view(f), guess: feedsById.has(f.id) ? guessAccountFor(f.description, Number(f.amount)) : null }));
      })(),
      candidates: r.candidates.map(view),
    });
  }),
);

bankingRouter.post(
  '/feeds/matches/accept',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(z.object({ feedId: z.string().uuid(), bookIds: z.array(z.string().uuid()).min(1).max(20), fee: z.number().min(0).max(100000).optional(), rule: z.string().max(20).optional() }), req.body);
    res.json(await acceptFeedMatch(company!.id, actorOf(req), body));
  }),
);

/** "Match all the sure ones": every suggestion with high confidence, in one go. */
bankingRouter.post(
  '/feeds/matches/accept-sure',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const { bankAccountId } = parse(z.object({ bankAccountId: z.string().uuid() }), req.body);
    const { suggestions } = await suggestFeedMatches(company!.id, bankAccountId);
    let matched = 0;
    for (const sg of suggestions.filter((x) => x.confidence === 'HIGH')) {
      await acceptFeedMatch(company!.id, actorOf(req), { feedId: sg.feedId, bookIds: sg.bookIds, fee: sg.fee, rule: sg.rule });
      matched++;
    }
    res.json({ matched });
  }),
);

bankingRouter.post(
  '/feeds/:feedId/unmatch',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    res.json(await unmatchFeedLine(company!.id, req.params.feedId));
  }),
);

/** A statement line the books do not have yet (bank fee, interest…): book it to an account and match it. */
bankingRouter.post(
  '/feeds/:feedId/record',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(z.object({ accountCode: z.string().trim().min(1).max(30), memo: z.string().trim().max(300).optional().nullable() }), req.body);
    const out = await recordFeedLine(company!.id, actorOf(req), { feedId: req.params.feedId, ...body });
    await audit(req, 'banking.statement_line_recorded', 'bank_transaction', req.params.feedId, { companyId: company!.id, accountCode: body.accountCode });
    res.json(out);
  }),
);

/** For Reconcile: the entries the statement confirmed (to tick) and the bank's last balance. */
bankingRouter.get(
  '/feeds/reconcile-help/:accountId',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    res.json(await statementForReconcile(company!.id, req.params.accountId));
  }),
);

// ───────────────────────── Loan Manager ─────────────────────────

bankingRouter.get(
  '/loans',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const loans = await listLoans(company!.id);
    res.json({ loans });
  }),
);

bankingRouter.post(
  '/loans',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        lenderName: z.string().trim().min(2).max(160),
        loanType: z.enum(['BANK_LOAN', 'BUSINESS_LOAN', 'SHAREHOLDER_LOAN', 'INSTALLMENT']).default('BANK_LOAN'),
        depositAccountId: z.string().uuid().optional().nullable(),
        principalAmount: z.number().positive(),
        annualInterestRate: z.number().min(0).max(100),
        termMonths: z.number().int().min(1).max(360),
        startDate: z.string().optional(),
        recordDisbursement: z.boolean().default(true),
        notes: z.string().trim().max(400).optional().nullable(),
      }),
      req.body,
    );
    const result = await createLoan(company!.id, { id: req.user!.id, name: req.user!.name }, body);
    res.status(201).json(result);
  }),
);

bankingRouter.post(
  '/loans/:id/repayments',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        bankAccountId: z.string().uuid(),
        paymentDate: z.string().optional(),
        principalPaid: z.number().min(0),
        interestPaid: z.number().min(0),
        feePaid: z.number().min(0).default(0),
        reference: z.string().trim().max(120).optional().nullable(),
        memo: z.string().trim().max(400).optional().nullable(),
        idempotencyKey: z.string().trim().max(120).optional().nullable(),
      }),
      req.body,
    );
    const result = await recordLoanRepayment(company!.id, { id: req.user!.id, name: req.user!.name }, req.params.id, body);
    res.status(201).json(result);
  }),
);

// ───────────────────────── Other Names List ─────────────────────────

bankingRouter.get(
  '/other-names',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const items = await listOtherNames(company!.id);
    res.json({ items });
  }),
);

bankingRouter.post(
  '/other-names',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        name: z.string().trim().min(2).max(160),
        category: z.enum(['OWNER', 'PARTNER', 'GOVERNMENT', 'LENDER', 'UTILITY', 'OTHER']).default('OTHER'),
        phone: z.string().trim().max(60).optional().nullable(),
        email: z.string().trim().max(120).optional().nullable(),
        address: z.string().trim().max(300).optional().nullable(),
        taxId: z.string().trim().max(80).optional().nullable(),
        bankInfo: z.string().trim().max(240).optional().nullable(),
        notes: z.string().trim().max(400).optional().nullable(),
      }),
      req.body,
    );
    const item = await createOtherName(company!.id, { id: req.user!.id, name: req.user!.name }, body);
    res.status(201).json({ item });
  }),
);

bankingRouter.delete(
  '/other-names/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    await archiveOtherName(company!.id, req.params.id);
    res.json({ ok: true });
  }),
);
