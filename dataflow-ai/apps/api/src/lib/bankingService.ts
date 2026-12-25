import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import type { Prisma as P } from '@dataflow/database';
import { prisma, HttpError, logger } from './core';
import {
  ensureWorkspaceAccountingSetup,
  postJournalEntry,
  computeTrialBalance,
  type CoaSeed,
} from './accountingEngine';
import { nextDocumentNumber } from './documentStudioEngine';

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

export interface BankingActor {
  id: string;
  name: string;
}

export const BANKING_COA_SEEDS: CoaSeed[] = [
  { code: '1015', name: 'Petty Cash', nameKm: 'សាច់ប្រាក់បន្ទាប់បន្សំ', accountType: 'ASSET', subType: 'CASH', normalBalance: 'DEBIT' },
  { code: '1040', name: 'Undeposited Funds', nameKm: 'ប្រាក់មិនទាន់ដាក់ចូលធនាគារ', accountType: 'ASSET', subType: 'UNDEPOSITED_FUNDS', normalBalance: 'DEBIT' },
  { code: '2150', name: 'Corporate Credit Card Payable', nameKm: 'ប័ណ្ណឥណទានក្រុមហ៊ុនត្រូវសង', accountType: 'LIABILITY', subType: 'CREDIT_CARD', normalBalance: 'CREDIT' },
  { code: '2500', name: 'Bank & Business Loans Payable', nameKm: 'ប្រាក់កម្ចីធនាគារត្រូវសង', accountType: 'LIABILITY', subType: 'LOAN', normalBalance: 'CREDIT' },
  { code: '3300', name: 'Owner Drawings & Distributions', nameKm: 'ការដកប្រាក់របស់ម្ចាស់អាជីវកម្ម', accountType: 'EQUITY', subType: 'EQUITY', normalBalance: 'DEBIT' },
  { code: '4910', name: 'Bank Interest Income', nameKm: 'ចំណូលការប្រាក់ធនាគារ', accountType: 'REVENUE', subType: 'GENERAL', normalBalance: 'CREDIT' },
  { code: '4920', name: 'Foreign Exchange Gain', nameKm: 'ចំណេញពីអត្រាប្តូរប្រាក់', accountType: 'REVENUE', subType: 'GENERAL', normalBalance: 'CREDIT' },
  { code: '6810', name: 'Bank Charges & Payment Fees', nameKm: 'កម្រៃសេវាធនាគារ និងការទូទាត់', accountType: 'EXPENSE', subType: 'OPEX', normalBalance: 'DEBIT' },
  { code: '6820', name: 'Loan & Financing Interest Expense', nameKm: 'ចំណាយការប្រាក់កម្ចី', accountType: 'EXPENSE', subType: 'OPEX', normalBalance: 'DEBIT' },
  { code: '6830', name: 'Foreign Exchange Loss', nameKm: 'ខាតពីអត្រាប្តូរប្រាក់', accountType: 'EXPENSE', subType: 'OPEX', normalBalance: 'DEBIT' },
];

export type BankAccountKind =
  | 'BANK'
  | 'CASH'
  | 'PETTY_CASH'
  | 'DIGITAL_WALLET'
  | 'CREDIT_CARD'
  | 'UNDEPOSITED_FUNDS'
  | 'CLEARING';

let schemaInitPromise: Promise<void> | null = null;

/** Idempotently applies packages/database/sql/banking_treasury.sql once per process. */
export async function ensureBankingSchema(): Promise<void> {
  if (!schemaInitPromise) {
    schemaInitPromise = (async () => {
      const candidates = [
        path.resolve(process.cwd(), 'packages/database/sql/banking_treasury.sql'),
        path.resolve(process.cwd(), '../../packages/database/sql/banking_treasury.sql'),
        // The API is an ES module: there is no __dirname (it crashed every banking screen with a 500).
        path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../packages/database/sql/banking_treasury.sql'),
      ];
      const sqlPath = candidates.find((p) => fs.existsSync(p));
      if (!sqlPath) return;
      const sql = fs.readFileSync(sqlPath, 'utf8');
      const statements = sql
        .replace(/--[^\n]*/g, '')
        .split(';')
        .map((s) => s.trim())
        .filter((s) => s.length > 0 && !/^SET\s+search_path/i.test(s));
      for (const stmt of statements) {
        await prisma.$executeRawUnsafe(stmt);
      }
    })().catch((err) => {
      schemaInitPromise = null;
      throw err;
    });
  }
  return schemaInitPromise;
}

/** Ensures core accounting + banking COA accounts + default Undeposited Funds account exist for the company. */
export async function ensureBankingSetup(companyId: string): Promise<void> {
  await ensureBankingSchema();
  await ensureWorkspaceAccountingSetup(companyId);

  await prisma.chartOfAccount.createMany({
    data: BANKING_COA_SEEDS.map((a) => ({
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

  // Backfill account_type on legacy seeded Cash / Bank accounts
  await prisma.$executeRawUnsafe(
    `UPDATE bank_accounts ba
       SET account_type = CASE
         WHEN coa.code = '1010' THEN 'CASH'
         WHEN coa.code = '1015' THEN 'PETTY_CASH'
         WHEN coa.code = '1030' THEN 'CLEARING'
         WHEN coa.code = '1040' THEN 'UNDEPOSITED_FUNDS'
         WHEN coa.code = '2150' THEN 'CREDIT_CARD'
         ELSE COALESCE(NULLIF(ba.account_type, ''), 'BANK')
       END
      FROM chart_of_accounts coa
     WHERE ba.ledger_account_id = coa.id
       AND ba.company_id = $1::uuid
       AND ba.account_type = 'BANK'
       AND coa.code IN ('1010', '1015', '1030', '1040', '2150')`,
    companyId,
  );

  // Ensure default Undeposited Funds holding account exists
  const undepositedCoa = await prisma.chartOfAccount.findUnique({
    where: { companyId_code: { companyId, code: '1040' } },
  });
  if (undepositedCoa) {
    const exists = async (db: Pick<typeof prisma, '$queryRawUnsafe'>) =>
      (
        await db.$queryRawUnsafe<{ id: string }[]>(
          `SELECT id FROM bank_accounts WHERE company_id = $1::uuid AND account_type = 'UNDEPOSITED_FUNDS' LIMIT 1`,
          companyId,
        )
      ).length > 0;
    // Under a per-company lock: two first requests at once must not create it twice.
    if (!(await exists(prisma))) await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${'undeposited-funds-account:' + companyId}))`;
      if (await exists(tx)) return;
      await tx.$executeRawUnsafe(
        `INSERT INTO bank_accounts (id, company_id, name, bank_name, currency, ledger_account_id, opening_balance, is_active, account_type)
         VALUES ($1::uuid, $2::uuid, 'Undeposited Funds', 'Holding Account', 'USD', $3::uuid, 0, TRUE, 'UNDEPOSITED_FUNDS')`,
        crypto.randomUUID(),
        companyId,
        undepositedCoa.id,
      );
    });
  }
  // A failed sync must not take Banking down: the screens still work with what is already there.
  await syncLedgerIntoBanking(companyId).catch((err) => logger.warn({ companyId, err: (err as Error).message }, '[banking] ledger sync failed'));
}

// ───────────────────────── Ledger → banking (one truth: the general ledger) ─────────────────────────

/** Entries younger than this are left to the banking screen that is posting them (it writes its own register row). */
const MIRROR_AFTER = "interval '30 seconds'";
const lastSync = new Map<string, number>();

/**
 * Brings what the rest of AutoBooks posted into Banking, so banking matches the books:
 * 1. every journal movement on a bank account's own ledger line (sales receipts, supplier payments, payroll, tax…)
 *    becomes a row in that account's register, once per journal entry (tx_type LEDGER);
 * 2. money that reached Undeposited Funds from a sale becomes a held receipt for Make Deposits;
 * 3. a held receipt whose payment entry was reversed is reversed too.
 * Accounts that share one ledger line with another bank account are skipped: the ledger cannot tell them apart.
 */
export async function syncLedgerIntoBanking(companyId: string, force = false) {
  const now = Date.now();
  if (!force && now - (lastSync.get(companyId) ?? 0) < 5_000) return;
  lastSync.set(companyId, now);

  await prisma.$executeRawUnsafe(
    `WITH own_line AS (
       SELECT ba.id, ba.ledger_account_id, ba.currency
         FROM bank_accounts ba
        WHERE ba.company_id = $1::uuid AND ba.is_active
          AND NOT EXISTS (SELECT 1 FROM bank_accounts o
                           WHERE o.company_id = ba.company_id AND o.ledger_account_id = ba.ledger_account_id AND o.id <> ba.id AND o.is_active)
     ), moves AS (
       SELECT a.id AS bank_account_id, a.currency AS bank_currency, je.id AS je_id, je.entry_date, je.entry_number,
              je.reference, je.description AS je_description, je.source_type, je.source_id,
              SUM(jel.debit - jel.credit) AS amount,
              SUM(CASE WHEN jel.currency = a.currency THEN SIGN(jel.debit - jel.credit) * jel.original_amount ELSE jel.debit - jel.credit END) AS original_amount,
              MAX(jel.partner_name) AS partner_name,
              MAX(jel.description) AS line_description
         FROM own_line a
         JOIN journal_entry_lines jel ON jel.account_id = a.ledger_account_id AND jel.company_id = $1::uuid
         JOIN journal_entries je ON je.id = jel.journal_entry_id
        WHERE je.company_id = $1::uuid
          AND je.status IN ('POSTED', 'REVERSED')
          AND je.created_at < NOW() - ${MIRROR_AFTER}
          AND NOT EXISTS (SELECT 1 FROM bank_transactions bt WHERE bt.bank_account_id = a.id AND bt.matched_journal_entry_id = je.id)
        GROUP BY a.id, a.currency, je.id
       HAVING SUM(jel.debit - jel.credit) <> 0
     )
     INSERT INTO bank_transactions
       (id, company_id, bank_account_id, tx_date, description, reference, amount, status, matched_journal_entry_id, matched_at,
        matched_by_name, tx_type, payee_type, payee_name, source_module, source_id, currency, original_amount)
     SELECT gen_random_uuid(), $1::uuid, m.bank_account_id, m.entry_date, LEFT(COALESCE(m.line_description, m.je_description, m.entry_number), 500),
            COALESCE(m.reference, m.entry_number), m.amount, 'MATCHED', m.je_id, NOW(), 'AutoBooks ledger', 'LEDGER',
            CASE WHEN m.partner_name IS NULL THEN NULL ELSE 'OTHER_NAME' END, m.partner_name, m.source_type,
            CASE WHEN m.source_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN m.source_id::uuid ELSE NULL END,
            m.bank_currency, m.original_amount
       FROM moves m
     ON CONFLICT DO NOTHING`,
    companyId,
  );

  // Sales cash that went to Undeposited Funds: held receipts, ready to be grouped into a deposit.
  await prisma.$executeRawUnsafe(
    `WITH uf AS (
       SELECT ledger_account_id FROM bank_accounts
        WHERE company_id = $1::uuid AND account_type = 'UNDEPOSITED_FUNDS' AND is_active
        ORDER BY created_at LIMIT 1
     ), received AS (
       SELECT je.id AS je_id, je.entry_date, je.entry_number, je.reference, je.description, je.currency, je.source_type, je.source_id,
              SUM(jel.debit - jel.credit) AS amount, MAX(jel.partner_name) AS payer
         FROM uf
         JOIN journal_entry_lines jel ON jel.account_id = uf.ledger_account_id AND jel.company_id = $1::uuid
         JOIN journal_entries je ON je.id = jel.journal_entry_id
        WHERE je.company_id = $1::uuid
          AND je.status = 'POSTED'
          AND je.source_type NOT IN ('UNDEPOSITED_RECEIPT', 'BANK_DEPOSIT')
          AND je.created_at < NOW() - ${MIRROR_AFTER}
          AND NOT EXISTS (SELECT 1 FROM banking_undeposited_receipts r WHERE r.company_id = $1::uuid AND r.journal_entry_id = je.id)
        GROUP BY je.id
       HAVING SUM(jel.debit - jel.credit) > 0
     )
     INSERT INTO banking_undeposited_receipts
       (id, company_id, receipt_number, receipt_date, source_type, source_id, payer_type, payer_name, payment_method, reference,
        memo, currency, amount, credit_account_code, status, journal_entry_id, idempotency_key, created_by_name)
     SELECT gen_random_uuid(), $1::uuid, COALESCE(r.reference, r.entry_number), r.entry_date,
            CASE WHEN r.source_type = 'COMMERCE_PAYMENT' THEN 'CUSTOMER_PAYMENT' ELSE 'OTHER' END,
            CASE WHEN r.source_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN r.source_id::uuid ELSE NULL END,
            'CUSTOMER', COALESCE(r.payer, 'Customer'),
            COALESCE((SELECT cp.method FROM commerce_payments cp WHERE r.source_type = 'COMMERCE_PAYMENT' AND cp.id::text = r.source_id), 'CASH'),
            r.reference, LEFT(r.description, 500), r.currency, r.amount,
            COALESCE((SELECT coa.code FROM journal_entry_lines l JOIN chart_of_accounts coa ON coa.id = l.account_id
                       WHERE l.journal_entry_id = r.je_id AND l.credit > 0 ORDER BY l.line_no LIMIT 1), '1200'),
            'HELD', r.je_id, 'ledger-' || r.je_id::text, 'AutoBooks ledger'
       FROM received r
     ON CONFLICT (company_id, idempotency_key) DO NOTHING`,
    companyId,
  );

  // A payment reversed after it reached Undeposited Funds is no longer waiting to be deposited.
  await prisma.$executeRawUnsafe(
    `UPDATE banking_undeposited_receipts r SET status = 'REVERSED'
       FROM journal_entries je
      WHERE r.company_id = $1::uuid AND r.status = 'HELD' AND r.journal_entry_id = je.id AND je.status = 'REVERSED'`,
    companyId,
  );
}

/** QuickBooks "Use Undeposited Funds": this company's cash sales wait in Undeposited Funds until deposited. */
export async function cashGoesToUndeposited(companyId: string) {
  const s = await prisma.accountingSetting.findUnique({ where: { companyId }, select: { cashToUndeposited: true } }).catch(() => null);
  return Boolean(s?.cashToUndeposited);
}

export async function setCashToUndeposited(companyId: string, on: boolean) {
  await prisma.accountingSetting.upsert({ where: { companyId }, create: { companyId, cashToUndeposited: on }, update: { cashToUndeposited: on } });
  return { cashToUndeposited: on };
}

/**
 * A free ledger line for a new bank account in the same family as `baseCode` (1020 → 1021, 1022…): each bank account
 * needs its own line, or its sales receipts and payments cannot be told apart from another account's.
 */
async function ownLedgerLineFor(companyId: string, baseCode: string, name: string) {
  const base = await prisma.chartOfAccount.findUnique({ where: { companyId_code: { companyId, code: baseCode } } });
  if (!base) return null;
  const taken = new Set((await prisma.chartOfAccount.findMany({ where: { companyId, code: { startsWith: baseCode.slice(0, -1) } }, select: { code: true } })).map((c) => c.code));
  const n = Number(baseCode);
  const candidates = Number.isInteger(n) ? [...Array.from({ length: 9 }, (_, i) => String(n + 1 + i)), ...Array.from({ length: 98 }, (_, i) => `${baseCode}-${String(i + 2).padStart(2, '0')}`)] : [];
  const code = candidates.find((c) => !taken.has(c));
  if (!code) return null;
  return prisma.chartOfAccount.create({
    data: {
      companyId,
      code,
      name: name.slice(0, 120),
      nameKm: base.nameKm ? `${base.nameKm} — ${name}`.slice(0, 120) : null,
      accountType: base.accountType,
      subType: base.subType,
      normalBalance: base.normalBalance,
      parentId: base.parentId ?? null,
    },
  });
}

export interface BankAccountRow {
  id: string;
  companyId: string;
  name: string;
  bankName: string;
  accountNumber: string | null;
  currency: string;
  accountType: BankAccountKind;
  branchName: string | null;
  ledgerAccountId: string;
  ledgerAccountCode: string;
  ledgerAccountName: string;
  openingBalance: number;
  creditLimit: number;
  bookBalance: number;
  clearedBalance: number;
  unreconciledCount: number;
  lastReconciledAt: string | null;
  lastReconciledBalance: number;
  isActive: boolean;
  notes: string | null;
  /** Other bank accounts on the same ledger line: sales and payments posted there cannot be split between them. */
  sharesLedgerWith: string[];
}

export async function listBankAccounts(companyId: string): Promise<BankAccountRow[]> {
  await ensureBankingSetup(companyId);

  const [rows, tb] = await Promise.all([
    prisma.$queryRawUnsafe<
      Array<{
        id: string;
        company_id: string;
        name: string;
        bank_name: string;
        account_number: string | null;
        currency: string;
        account_type: string;
        branch_name: string | null;
        ledger_account_id: string;
        ledger_code: string;
        ledger_name: string;
        opening_balance: string;
        credit_limit: string;
        last_reconciled_at: Date | null;
        last_reconciled_balance: string;
        is_active: boolean;
        notes: string | null;
        tx_sum: string;
        cleared_sum: string;
        unreconciled_count: string;
      }>
    >(
      `SELECT ba.id, ba.company_id, ba.name, ba.bank_name, ba.account_number, ba.currency,
              ba.account_type, ba.branch_name, ba.ledger_account_id,
              coa.code AS ledger_code, coa.name AS ledger_name,
              ba.opening_balance::text, ba.credit_limit::text,
              ba.last_reconciled_at, ba.last_reconciled_balance::text,
              ba.is_active, ba.notes,
              COALESCE(tx.tx_sum, 0)::text AS tx_sum,
              COALESCE(tx.cleared_sum, 0)::text AS cleared_sum,
              COALESCE(tx.unreconciled_count, 0)::text AS unreconciled_count
         FROM bank_accounts ba
         JOIN chart_of_accounts coa ON coa.id = ba.ledger_account_id
         LEFT JOIN (
           SELECT bank_account_id,
                  SUM(amount) AS tx_sum,
                  SUM(CASE WHEN reconciled = TRUE THEN amount ELSE 0 END) AS cleared_sum,
                  COUNT(*) FILTER (WHERE reconciled = FALSE) AS unreconciled_count
             FROM bank_transactions
            WHERE company_id = $1::uuid
              -- Bank statement lines are the bank's view, to match against; they are not book entries.
              AND tx_type <> 'BANK_FEED'
            GROUP BY bank_account_id
         ) tx ON tx.bank_account_id = ba.id
        WHERE ba.company_id = $1::uuid
        ORDER BY ba.is_active DESC,
                 CASE ba.account_type
                   WHEN 'BANK' THEN 1
                   WHEN 'CASH' THEN 2
                   WHEN 'PETTY_CASH' THEN 3
                   WHEN 'DIGITAL_WALLET' THEN 4
                   WHEN 'UNDEPOSITED_FUNDS' THEN 5
                   WHEN 'CREDIT_CARD' THEN 6
                   ELSE 7
                 END,
                 ba.name ASC`,
      companyId,
    ),
    computeTrialBalance(companyId),
  ]);

  const glByAccountId = new Map(tb.rows.map((r) => [r.accountId, r.balance]));
  // Lines with at least one entry (the trial balance also lists every unused account, at 0).
  const hasEntries = new Set(tb.activeRows.map((r) => r.accountId));
  // Count how many bank accounts share the same COA ledger account
  const coaUsage = new Map<string, number>();
  for (const r of rows) if (r.is_active) coaUsage.set(r.ledger_account_id, (coaUsage.get(r.ledger_account_id) ?? 0) + 1);

  return rows.map((r) => {
    const txSum = r2(Number(r.tx_sum));
    const opening = r2(Number(r.opening_balance));
    const sharedCoa = (coaUsage.get(r.ledger_account_id) ?? 1) > 1;
    const glBal = r2(glByAccountId.get(r.ledger_account_id) ?? 0);
    // When multiple bank accounts map to the same COA (e.g. 1020), use account-specific register balance;
    // when 1-to-1 and register has transactions, use register balance (or GL if GL has activity from other modules).
    const registerBal = r2(txSum);
    // The books decide: once the account's ledger line has entries its balance is the ledger balance, also when that
    // is exactly 0 (a deposit emptied Undeposited Funds). Only a line shared by several bank accounts cannot be split.
    const bookBalance = sharedCoa ? registerBal : hasEntries.has(r.ledger_account_id) ? glBal : registerBal !== 0 ? registerBal : opening;

    return {
      id: r.id,
      companyId: r.company_id,
      name: r.name,
      bankName: r.bank_name,
      accountNumber: r.account_number,
      currency: r.currency,
      accountType: r.account_type as BankAccountKind,
      branchName: r.branch_name,
      ledgerAccountId: r.ledger_account_id,
      ledgerAccountCode: r.ledger_code,
      ledgerAccountName: r.ledger_name,
      openingBalance: opening,
      creditLimit: r2(Number(r.credit_limit)),
      bookBalance,
      clearedBalance: r2(Number(r.cleared_sum)),
      unreconciledCount: Number(r.unreconciled_count),
      lastReconciledAt: r.last_reconciled_at ? r.last_reconciled_at.toISOString() : null,
      lastReconciledBalance: r2(Number(r.last_reconciled_balance)),
      isActive: r.is_active,
      notes: r.notes,
      sharesLedgerWith: sharedCoa && r.is_active ? rows.filter((o) => o.is_active && o.ledger_account_id === r.ledger_account_id && o.id !== r.id).map((o) => o.name) : [],
    };
  });
}

function defaultCoaCodeForAccountType(accountType: BankAccountKind): string {
  switch (accountType) {
    case 'CASH':
      return '1010';
    case 'PETTY_CASH':
      return '1015';
    case 'UNDEPOSITED_FUNDS':
      return '1040';
    case 'CLEARING':
      return '1030';
    case 'CREDIT_CARD':
      return '2150';
    case 'DIGITAL_WALLET':
    case 'BANK':
    default:
      return '1020';
  }
}

export async function createBankAccount(
  companyId: string,
  actor: BankingActor,
  input: {
    name: string;
    bankName: string;
    accountNumber?: string | null;
    currency?: string;
    accountType?: BankAccountKind;
    branchName?: string | null;
    ledgerAccountCode?: string | null;
    openingBalance?: number;
    creditLimit?: number;
    notes?: string | null;
  },
) {
  await ensureBankingSetup(companyId);

  const accountType: BankAccountKind = input.accountType ?? 'BANK';
  const currency = (input.currency ?? 'USD').toUpperCase();
  const coaCode = input.ledgerAccountCode?.trim() || defaultCoaCodeForAccountType(accountType);
  let coa = await prisma.chartOfAccount.findUnique({
    where: { companyId_code: { companyId, code: coaCode } },
  });
  if (!coa) throw new HttpError(422, `Chart of account "${coaCode}" not found.`);
  // Two bank accounts on one ledger line cannot be told apart (whose sale went into which bank?): unless the user
  // picked a line, a new account gets its own (1020 taken → 1021 "ABA Bank").
  if (!input.ledgerAccountCode?.trim() && accountType !== 'UNDEPOSITED_FUNDS' && accountType !== 'CLEARING') {
    const used = await prisma.$queryRawUnsafe<{ n: number }[]>(
      `SELECT COUNT(*)::int AS n FROM bank_accounts WHERE company_id = $1::uuid AND ledger_account_id = $2::uuid`,
      companyId,
      coa.id,
    );
    if ((used[0]?.n ?? 0) > 0) coa = (await ownLedgerLineFor(companyId, coa.code, input.name.trim())) ?? coa;
  }

  const id = crypto.randomUUID();
  const openingBalance = r2(input.openingBalance ?? 0);
  const creditLimit = r2(input.creditLimit ?? 0);

  await prisma.$executeRawUnsafe(
    `INSERT INTO bank_accounts
      (id, company_id, name, bank_name, account_number, currency, ledger_account_id, opening_balance, is_active, account_type, branch_name, credit_limit, notes)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7::uuid, $8::numeric, TRUE, $9, $10, $11::numeric, $12)`,
    id,
    companyId,
    input.name.trim(),
    input.bankName.trim(),
    input.accountNumber?.trim() || null,
    currency,
    coa.id,
    openingBalance,
    accountType,
    input.branchName?.trim() || null,
    creditLimit,
    input.notes?.trim() || null,
  );

  let openingJournalId: string | null = null;
  if (openingBalance > 0) {
    const isCard = accountType === 'CREDIT_CARD';
    const je = await postJournalEntry({
      companyId,
      journalCode: accountType === 'CASH' || accountType === 'PETTY_CASH' ? 'CSH' : 'BNK',
      description: `Opening balance — ${input.name.trim()}`,
      reference: `OPEN-${id.slice(0, 8).toUpperCase()}`,
      sourceType: 'BANK_OPENING_BALANCE',
      sourceId: id,
      idempotencyKey: `bank-opening-${id}`,
      currency,
      actorId: actor.id,
      actorName: actor.name,
      lines: isCard
        ? [
            { accountCode: '3200', debit: openingBalance, credit: 0, description: `Opening card balance: ${input.name.trim()}` },
            { accountId: coa.id, debit: 0, credit: openingBalance, description: `Opening card liability: ${input.name.trim()}` },
          ]
        : [
            { accountId: coa.id, debit: openingBalance, credit: 0, description: `Opening balance: ${input.name.trim()}` },
            { accountCode: '3100', debit: 0, credit: openingBalance, description: `Owner's opening equity for ${input.name.trim()}` },
          ],
    });
    openingJournalId = je.id;

    await prisma.$executeRawUnsafe(
      `UPDATE bank_accounts SET opening_balance_journal_id = $2::uuid WHERE id = $1::uuid`,
      id,
      je.id,
    );

    const signedAmt = isCard ? -openingBalance : openingBalance;
    await prisma.$executeRawUnsafe(
      `INSERT INTO bank_transactions
        (id, company_id, bank_account_id, tx_date, description, reference, amount, status, matched_journal_entry_id, matched_at, matched_by_name, tx_type, payee_type, payee_name, source_module, source_id, currency, original_amount)
       VALUES ($1::uuid, $2::uuid, $3::uuid, NOW(), $4, $5, $6::numeric, 'MATCHED', $7::uuid, NOW(), $8, 'OPENING_BALANCE', 'OTHER_NAME', 'Opening Balance', 'BANKING', $3::uuid, $9, $6::numeric)`,
      crypto.randomUUID(),
      companyId,
      id,
      `Opening balance — ${input.name.trim()}`,
      `OPEN-${id.slice(0, 8).toUpperCase()}`,
      signedAmt,
      je.id,
      actor.name,
      currency,
    );
  }

  const accounts = await listBankAccounts(companyId);
  return { account: accounts.find((a) => a.id === id)!, openingJournalId };
}

export async function getBankingDashboard(companyId: string) {
  await ensureBankingSetup(companyId);
  const accounts = await listBankAccounts(companyId);

  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);

  const [flowRows, undepositedRows, loanRows, apBills, recentTx] = await Promise.all([
    prisma.$queryRawUnsafe<Array<{ inflows: string; outflows: string }>>(
      `SELECT
         COALESCE(SUM(CASE WHEN amount > 0 THEN amount ELSE 0 END), 0)::text AS inflows,
         COALESCE(SUM(CASE WHEN amount < 0 THEN ABS(amount) ELSE 0 END), 0)::text AS outflows
       FROM bank_transactions
      WHERE company_id = $1::uuid
        AND tx_date >= $2::timestamptz
        AND tx_type NOT IN ('TRANSFER_IN', 'TRANSFER_OUT', 'OPENING_BALANCE', 'BANK_FEED', 'DEPOSIT')
        -- Money moved between two of the company's own accounts (a transfer, or Undeposited Funds → bank on a
        -- deposit) is not money in or out: the sale was already counted when the cash came in.
        AND COALESCE(source_module, '') NOT IN ('BANK_TRANSFER', 'BANK_DEPOSIT', 'BANK_OPENING_BALANCE')
        AND bank_account_id IN (SELECT id FROM bank_accounts WHERE company_id = $1::uuid AND account_type <> 'CREDIT_CARD')`,
      companyId,
      monthStart,
    ),
    prisma.$queryRawUnsafe<Array<{ cnt: string; total: string }>>(
      `SELECT COUNT(*)::text AS cnt, COALESCE(SUM(amount), 0)::text AS total
         FROM banking_undeposited_receipts
        WHERE company_id = $1::uuid AND status = 'HELD'`,
      companyId,
    ),
    prisma.$queryRawUnsafe<Array<{ cnt: string; remaining: string }>>(
      `SELECT COUNT(*)::text AS cnt, COALESCE(SUM(remaining_principal), 0)::text AS remaining
         FROM banking_loans
        WHERE company_id = $1::uuid AND status = 'ACTIVE'`,
      companyId,
    ),
    prisma.supplierBill.aggregate({
      where: { companyId, status: { in: ['APPROVED', 'PARTIALLY_PAID', 'OVERDUE'] } },
      _sum: { totalAmount: true, paidAmount: true },
      _count: { id: true },
    }),
    prisma.$queryRawUnsafe<
      Array<{
        id: string;
        bank_account_id: string;
        account_name: string;
        tx_date: Date;
        description: string;
        reference: string | null;
        amount: string;
        tx_type: string;
        payee_name: string | null;
        reconciled: boolean;
        status: string;
        currency: string;
        entry_number: string | null;
      }>
    >(
      `SELECT bt.id, bt.bank_account_id, ba.name AS account_name, bt.tx_date, bt.description,
              bt.reference, bt.amount::text, bt.tx_type, bt.payee_name, bt.reconciled,
              bt.status, bt.currency, je.entry_number
         FROM bank_transactions bt
         JOIN bank_accounts ba ON ba.id = bt.bank_account_id
         LEFT JOIN journal_entries je ON je.id = bt.matched_journal_entry_id
        WHERE bt.company_id = $1::uuid
        ORDER BY bt.tx_date DESC, bt.created_at DESC
        LIMIT 20`,
      companyId,
    ),
  ]);

  let cashOnHand = 0;
  let bankBalance = 0;
  let digitalWalletBalance = 0;
  let creditCardLiability = 0;
  let clearedBalance = 0;
  let unreconciledCount = 0;

  for (const a of accounts.filter((x) => x.isActive)) {
    unreconciledCount += a.unreconciledCount;
    if (a.accountType === 'CREDIT_CARD') {
      creditCardLiability = r2(creditCardLiability + Math.abs(a.bookBalance));
    } else if (a.accountType === 'CASH' || a.accountType === 'PETTY_CASH') {
      cashOnHand = r2(cashOnHand + a.bookBalance);
      clearedBalance = r2(clearedBalance + a.clearedBalance);
    } else if (a.accountType === 'DIGITAL_WALLET' || a.accountType === 'CLEARING') {
      digitalWalletBalance = r2(digitalWalletBalance + a.bookBalance);
      clearedBalance = r2(clearedBalance + a.clearedBalance);
    } else if (a.accountType === 'BANK') {
      bankBalance = r2(bankBalance + a.bookBalance);
      clearedBalance = r2(clearedBalance + a.clearedBalance);
    }
  }

  const undepositedFundsBalance = r2(Number(undepositedRows[0]?.total ?? 0));
  const undepositedCount = Number(undepositedRows[0]?.cnt ?? 0);
  const totalBookBalance = r2(cashOnHand + bankBalance + digitalWalletBalance);
  const upcomingVendorPayables = r2(
    Number(apBills._sum.totalAmount ?? 0) - Number(apBills._sum.paidAmount ?? 0),
  );

  return {
    kpis: {
      totalBookBalance,
      clearedBalance,
      availableCash: r2(cashOnHand + bankBalance + digitalWalletBalance),
      cashOnHand,
      bankBalance,
      digitalWalletBalance,
      creditCardLiability,
      undepositedFundsBalance,
      undepositedCount,
      unreconciledCount,
      monthlyInflows: r2(Number(flowRows[0]?.inflows ?? 0)),
      monthlyOutflows: r2(Number(flowRows[0]?.outflows ?? 0)),
      upcomingVendorPayables: Math.max(0, upcomingVendorPayables),
      upcomingVendorBillsCount: apBills._count.id,
      activeLoanBalance: r2(Number(loanRows[0]?.remaining ?? 0)),
      activeLoansCount: Number(loanRows[0]?.cnt ?? 0),
    },
    accounts,
    recentTransactions: recentTx.map((t) => ({
      id: t.id,
      bankAccountId: t.bank_account_id,
      accountName: t.account_name,
      txDate: t.tx_date.toISOString(),
      description: t.description,
      reference: t.reference,
      amount: r2(Number(t.amount)),
      txType: t.tx_type,
      payeeName: t.payee_name,
      reconciled: t.reconciled,
      status: t.status,
      currency: t.currency,
      journalEntryNumber: t.entry_number,
    })),
  };
}

export async function getBankRegister(
  companyId: string,
  bankAccountId: string,
  filters: { search?: string; reconciled?: 'all' | 'yes' | 'no'; txType?: string; limit?: number } = {},
) {
  await ensureBankingSetup(companyId);
  const accounts = await listBankAccounts(companyId);
  const account = accounts.find((a) => a.id === bankAccountId);
  if (!account) throw new HttpError(404, 'Bank account not found');

  const rawRows = await prisma.$queryRawUnsafe<
    Array<{
      id: string;
      tx_date: Date;
      created_at: Date;
      description: string;
      reference: string | null;
      amount: string;
      tx_type: string;
      payee_type: string | null;
      payee_name: string | null;
      reconciled: boolean;
      reconciliation_id: string | null;
      status: string;
      source_module: string;
      currency: string;
      matched_journal_entry_id: string | null;
      entry_number: string | null;
    }>
  >(
    `SELECT bt.id, bt.tx_date, bt.created_at, bt.description, bt.reference, bt.amount::text,
            bt.tx_type, bt.payee_type, bt.payee_name, bt.reconciled, bt.reconciliation_id,
            bt.status, bt.source_module, bt.currency, bt.matched_journal_entry_id, je.entry_number
       FROM bank_transactions bt
       LEFT JOIN journal_entries je ON je.id = bt.matched_journal_entry_id
      WHERE bt.company_id = $1::uuid AND bt.bank_account_id = $2::uuid
      ORDER BY bt.tx_date ASC, bt.created_at ASC`,
    companyId,
    bankAccountId,
  );

  // Compute running balance chronologically
  let running = 0;
  const withRunning = rawRows.map((row) => {
    const amt = r2(Number(row.amount));
    // A bank statement line is shown for matching but is not a book entry: it does not move the book balance.
    if (row.tx_type !== 'BANK_FEED') running = r2(running + amt);
    return {
      id: row.id,
      txDate: row.tx_date.toISOString(),
      description: row.description,
      reference: row.reference,
      moneyIn: amt > 0 ? amt : 0,
      moneyOut: amt < 0 ? Math.abs(amt) : 0,
      amount: amt,
      runningBalance: running,
      txType: row.tx_type,
      payeeType: row.payee_type,
      payeeName: row.payee_name,
      reconciled: row.reconciled,
      reconciliationId: row.reconciliation_id,
      status: row.status,
      sourceModule: row.source_module,
      currency: row.currency,
      journalEntryId: row.matched_journal_entry_id,
      journalEntryNumber: row.entry_number,
    };
  });

  // Apply display filters after computing true running balance, then reverse (newest first)
  const q = filters.search?.trim().toLowerCase();
  const filtered = withRunning
    .filter((row) => {
      if (filters.reconciled === 'yes' && !row.reconciled) return false;
      if (filters.reconciled === 'no' && row.reconciled) return false;
      if (filters.txType && filters.txType !== 'ALL' && row.txType !== filters.txType) return false;
      if (q) {
        const hay = `${row.description} ${row.reference ?? ''} ${row.payeeName ?? ''} ${row.journalEntryNumber ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .reverse()
    .slice(0, Math.min(Math.max(filters.limit ?? 200, 1), 1000));

  return {
    account,
    endingBalance: running,
    totalCount: withRunning.length,
    entries: filtered,
  };
}

/**
 * Write Checks (Ctrl+W), Enter Credit Card Charges, and Smart Direct Payments.
 * Posts balanced double-entry journal and writes bank_transactions row.
 */
export async function writeCheckOrDirectPayment(
  companyId: string,
  actor: BankingActor,
  input: {
    paymentKind:
      | 'WRITE_CHECK'
      | 'CREDIT_CARD_CHARGE'
      | 'CREDIT_CARD_PAYMENT'
      | 'DIRECT_EXPENSE'
      | 'OWNER_DRAWING'
      | 'TAX_PAYMENT'
      | 'REIMBURSEMENT'
      | 'ASSET_PURCHASE';
    bankAccountId: string;
    paymentDate?: string;
    payeeType?: 'VENDOR' | 'EMPLOYEE' | 'CUSTOMER' | 'OTHER_NAME';
    payeeId?: string | null;
    payeeName: string;
    debitAccountCode: string;
    paymentMethod?: string;
    checkNumber?: string | null;
    reference?: string | null;
    memo?: string | null;
    currency?: string;
    exchangeRate?: number;
    amount: number;
    idempotencyKey?: string | null;
  },
) {
  await ensureBankingSetup(companyId);

  const amount = r2(input.amount);
  if (amount <= 0) throw new HttpError(422, 'Payment amount must be greater than zero.');

  if (input.idempotencyKey) {
    const dup = await prisma.$queryRawUnsafe<Array<{ id: string; journal_entry_id: string; voucher_number: string }>>(
      `SELECT id, journal_entry_id, voucher_number FROM banking_checks_payments WHERE company_id = $1::uuid AND idempotency_key = $2 LIMIT 1`,
      companyId,
      input.idempotencyKey,
    );
    if (dup.length > 0) {
      return { id: dup[0].id, voucherNumber: dup[0].voucher_number, journalEntryId: dup[0].journal_entry_id, deduplicated: true };
    }
  }

  const bankAcc = await prisma.bankAccount.findFirst({
    where: { id: input.bankAccountId, companyId, isActive: true },
    include: { ledgerAccount: true },
  });
  if (!bankAcc) throw new HttpError(404, 'Selected bank or card account not found.');

  const debitCoa = await prisma.chartOfAccount.findUnique({
    where: { companyId_code: { companyId, code: input.debitAccountCode.trim() } },
  });
  if (!debitCoa) throw new HttpError(422, `Expense/Asset/Liability account "${input.debitAccountCode}" not found.`);

  const paymentDate = input.paymentDate ? new Date(input.paymentDate) : new Date();
  const currency = (input.currency ?? bankAcc.currency ?? 'USD').toUpperCase();
  const exchangeRate = input.exchangeRate && input.exchangeRate > 0 ? input.exchangeRate : 4100;
  const prefix = input.paymentKind === 'CREDIT_CARD_CHARGE' ? 'CC' : 'CHK';
  const voucherNumber = await nextDocumentNumber(companyId, `BANK_${prefix}`, prefix);
  const id = crypto.randomUUID();
  const idempotencyKey = input.idempotencyKey ?? `bank-pay-${id}`;

  const journalCode =
    input.paymentKind === 'CREDIT_CARD_CHARGE'
      ? 'PJ'
      : bankAcc.ledgerAccount.code === '1010' || bankAcc.ledgerAccount.code === '1015'
        ? 'CSH'
        : 'BNK';

  const desc = `${input.paymentKind === 'CREDIT_CARD_CHARGE' ? 'Credit Card Charge' : 'Direct Payment'} (${voucherNumber}) — ${input.payeeName.trim()}${input.memo ? `: ${input.memo.trim()}` : ''}`;

  const je = await postJournalEntry({
    companyId,
    journalCode,
    entryDate: paymentDate,
    description: desc,
    reference: input.checkNumber?.trim() || input.reference?.trim() || voucherNumber,
    sourceType: input.paymentKind,
    sourceId: id,
    idempotencyKey,
    currency,
    exchangeRate,
    actorId: actor.id,
    actorName: actor.name,
    lines: [
      {
        accountId: debitCoa.id,
        debit: amount,
        credit: 0,
        description: input.memo?.trim() || desc,
        partnerType: input.payeeType ?? 'OTHER_NAME',
        partnerName: input.payeeName.trim(),
      },
      {
        accountId: bankAcc.ledgerAccountId,
        debit: 0,
        credit: amount,
        description: `Paid from ${bankAcc.name}`,
        partnerType: input.payeeType ?? 'OTHER_NAME',
        partnerName: input.payeeName.trim(),
      },
    ],
  });

  const bankTxId = crypto.randomUUID();
  await prisma.$executeRawUnsafe(
    `INSERT INTO bank_transactions
      (id, company_id, bank_account_id, tx_date, description, reference, amount, status, matched_journal_entry_id, matched_at, matched_by_name, tx_type, payee_type, payee_name, category_account_id, source_module, source_id, currency, exchange_rate, original_amount)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::timestamptz, $5, $6, $7::numeric, 'MATCHED', $8::uuid, NOW(), $9, $10, $11, $12, $13::uuid, 'BANKING', $14::uuid, $15, $16::numeric, $7::numeric)`,
    bankTxId,
    companyId,
    bankAcc.id,
    paymentDate,
    desc,
    input.checkNumber?.trim() || input.reference?.trim() || voucherNumber,
    -amount,
    je.id,
    actor.name,
    input.paymentKind,
    input.payeeType ?? 'OTHER_NAME',
    input.payeeName.trim(),
    debitCoa.id,
    id,
    currency,
    exchangeRate,
  );

  await prisma.$executeRawUnsafe(
    `INSERT INTO banking_checks_payments
      (id, company_id, voucher_number, payment_kind, bank_account_id, payment_date, payee_type, payee_id, payee_name, debit_account_code, payment_method, check_number, reference, memo, currency, exchange_rate, amount, status, journal_entry_id, bank_transaction_id, idempotency_key, created_by_id, created_by_name)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5::uuid, $6::timestamptz, $7, $8::uuid, $9, $10, $11, $12, $13, $14, $15, $16::numeric, $17::numeric, 'POSTED', $18::uuid, $19::uuid, $20, $21::uuid, $22)`,
    id,
    companyId,
    voucherNumber,
    input.paymentKind,
    bankAcc.id,
    paymentDate,
    input.payeeType ?? 'OTHER_NAME',
    input.payeeId || null,
    input.payeeName.trim(),
    debitCoa.code,
    input.paymentMethod ?? (input.paymentKind === 'CREDIT_CARD_CHARGE' ? 'CREDIT_CARD' : 'CHECK'),
    input.checkNumber?.trim() || null,
    input.reference?.trim() || null,
    input.memo?.trim() || null,
    currency,
    exchangeRate,
    amount,
    je.id,
    bankTxId,
    idempotencyKey,
    actor.id,
    actor.name,
  );

  return {
    id,
    voucherNumber,
    journalEntryId: je.id,
    journalEntryNumber: je.entryNumber,
    bankTransactionId: bankTxId,
    deduplicated: false,
  };
}

/**
 * Step 1 of Two-Step Money In: Receive Payment / Sales Receipt into Undeposited Funds (1040).
 * Posts Dr 1040 Undeposited Funds · Cr 1200 (A/R) or 4100 (Sales Revenue).
 */
export async function recordUndepositedReceipt(
  companyId: string,
  actor: BankingActor,
  input: {
    payerName: string;
    payerType?: 'CUSTOMER' | 'VENDOR' | 'OTHER_NAME';
    sourceType?: 'CUSTOMER_PAYMENT' | 'SALES_RECEIPT' | 'POS' | 'ONLINE' | 'OTHER';
    paymentMethod?: string;
    creditAccountCode?: string;
    receiptDate?: string;
    reference?: string | null;
    memo?: string | null;
    currency?: string;
    exchangeRate?: number;
    amount: number;
    idempotencyKey?: string | null;
  },
) {
  await ensureBankingSetup(companyId);
  const amount = r2(input.amount);
  if (amount <= 0) throw new HttpError(422, 'Receipt amount must be greater than zero.');

  if (input.idempotencyKey) {
    const dup = await prisma.$queryRawUnsafe<Array<{ id: string; receipt_number: string; journal_entry_id: string }>>(
      `SELECT id, receipt_number, journal_entry_id FROM banking_undeposited_receipts WHERE company_id = $1::uuid AND idempotency_key = $2 LIMIT 1`,
      companyId,
      input.idempotencyKey,
    );
    if (dup.length > 0) {
      return { id: dup[0].id, receiptNumber: dup[0].receipt_number, journalEntryId: dup[0].journal_entry_id, deduplicated: true };
    }
  }

  const creditCode = input.creditAccountCode?.trim() || (input.sourceType === 'SALES_RECEIPT' ? '4100' : '1200');
  const creditCoa = await prisma.chartOfAccount.findUnique({ where: { companyId_code: { companyId, code: creditCode } } });
  if (!creditCoa) throw new HttpError(422, `Credit account "${creditCode}" not found.`);

  const receiptDate = input.receiptDate ? new Date(input.receiptDate) : new Date();
  const currency = (input.currency ?? 'USD').toUpperCase();
  const exchangeRate = input.exchangeRate && input.exchangeRate > 0 ? input.exchangeRate : 4100;
  const receiptNumber = await nextDocumentNumber(companyId, 'BANK_RCPT', 'RCP');
  const id = crypto.randomUUID();
  const idempotencyKey = input.idempotencyKey ?? `bank-undep-${id}`;

  const je = await postJournalEntry({
    companyId,
    journalCode: 'CSH',
    entryDate: receiptDate,
    description: `Receipt into Undeposited Funds (${receiptNumber}) — ${input.payerName.trim()}`,
    reference: input.reference?.trim() || receiptNumber,
    sourceType: 'UNDEPOSITED_RECEIPT',
    sourceId: id,
    idempotencyKey,
    currency,
    exchangeRate,
    actorId: actor.id,
    actorName: actor.name,
    lines: [
      {
        accountCode: '1040',
        debit: amount,
        credit: 0,
        description: `Held in Undeposited Funds (${input.paymentMethod ?? 'CASH'})`,
        partnerType: input.payerType ?? 'CUSTOMER',
        partnerName: input.payerName.trim(),
      },
      {
        accountId: creditCoa.id,
        debit: 0,
        credit: amount,
        description: input.memo?.trim() || `Received from ${input.payerName.trim()}`,
        partnerType: input.payerType ?? 'CUSTOMER',
        partnerName: input.payerName.trim(),
      },
    ],
  });

  await prisma.$executeRawUnsafe(
    `INSERT INTO banking_undeposited_receipts
      (id, company_id, receipt_number, receipt_date, source_type, payer_type, payer_name, payment_method, reference, memo, currency, exchange_rate, amount, credit_account_code, status, journal_entry_id, idempotency_key, created_by_id, created_by_name)
     VALUES ($1::uuid, $2::uuid, $3, $4::timestamptz, $5, $6, $7, $8, $9, $10, $11, $12::numeric, $13::numeric, $14, 'HELD', $15::uuid, $16, $17::uuid, $18)`,
    id,
    companyId,
    receiptNumber,
    receiptDate,
    input.sourceType ?? 'CUSTOMER_PAYMENT',
    input.payerType ?? 'CUSTOMER',
    input.payerName.trim(),
    input.paymentMethod ?? 'CASH',
    input.reference?.trim() || null,
    input.memo?.trim() || null,
    currency,
    exchangeRate,
    amount,
    creditCoa.code,
    je.id,
    idempotencyKey,
    actor.id,
    actor.name,
  );

  return { id, receiptNumber, journalEntryId: je.id, journalEntryNumber: je.entryNumber, deduplicated: false };
}

export async function listUndepositedReceipts(companyId: string, status: 'HELD' | 'DEPOSITED' | 'ALL' = 'HELD') {
  await ensureBankingSetup(companyId);
  const whereStatus = status === 'ALL' ? '' : `AND r.status = '${status}'`;
  const rows = await prisma.$queryRawUnsafe<
    Array<{
      id: string;
      receipt_number: string;
      receipt_date: Date;
      source_type: string;
      payer_type: string;
      payer_name: string;
      payment_method: string;
      reference: string | null;
      memo: string | null;
      currency: string;
      amount: string;
      credit_account_code: string;
      status: string;
      deposit_id: string | null;
      deposited_at: Date | null;
      entry_number: string | null;
    }>
  >(
    `SELECT r.id, r.receipt_number, r.receipt_date, r.source_type, r.payer_type, r.payer_name,
            r.payment_method, r.reference, r.memo, r.currency, r.amount::text, r.credit_account_code,
            r.status, r.deposit_id, r.deposited_at, je.entry_number
       FROM banking_undeposited_receipts r
       LEFT JOIN journal_entries je ON je.id = r.journal_entry_id
      WHERE r.company_id = $1::uuid ${whereStatus}
      ORDER BY r.receipt_date DESC, r.created_at DESC
      LIMIT 200`,
    companyId,
  );
  return rows.map((r) => ({
    id: r.id,
    receiptNumber: r.receipt_number,
    receiptDate: r.receipt_date.toISOString(),
    sourceType: r.source_type,
    payerType: r.payer_type,
    payerName: r.payer_name,
    paymentMethod: r.payment_method,
    reference: r.reference,
    memo: r.memo,
    currency: r.currency,
    amount: r2(Number(r.amount)),
    creditAccountCode: r.credit_account_code,
    status: r.status,
    depositId: r.deposit_id,
    depositedAt: r.deposited_at ? r.deposited_at.toISOString() : null,
    journalEntryNumber: r.entry_number,
  }));
}

/**
 * Step 2 of Two-Step Money In: Make Deposits.
 * Groups held Undeposited Funds receipts (+ optional direct receipts like Loan/Capital/Income)
 * into a single bank deposit slip so one bank line matches during reconciliation.
 * Prevents double-depositing via HELD status check + unique constraint on undeposited_receipt_id.
 */
export async function makeDeposit(
  companyId: string,
  actor: BankingActor,
  input: {
    bankAccountId: string;
    depositDate?: string;
    reference?: string | null;
    memo?: string | null;
    providerFee?: number;
    receiptIds?: string[];
    extraLines?: Array<{
      receivedFrom: string;
      creditAccountCode: string;
      paymentMethod?: string;
      reference?: string | null;
      memo?: string | null;
      amount: number;
    }>;
    idempotencyKey?: string | null;
  },
) {
  await ensureBankingSetup(companyId);

  const receiptIds = Array.from(new Set(input.receiptIds ?? []));
  const extraLines = (input.extraLines ?? []).filter((l) => r2(l.amount) > 0);
  if (receiptIds.length === 0 && extraLines.length === 0) {
    throw new HttpError(422, 'Select at least one undeposited receipt or add a direct deposit line.');
  }

  if (input.idempotencyKey) {
    const dup = await prisma.$queryRawUnsafe<Array<{ id: string; deposit_number: string; journal_entry_id: string }>>(
      `SELECT id, deposit_number, journal_entry_id FROM banking_deposits WHERE company_id = $1::uuid AND idempotency_key = $2 LIMIT 1`,
      companyId,
      input.idempotencyKey,
    );
    if (dup.length > 0) {
      return { id: dup[0].id, depositNumber: dup[0].deposit_number, journalEntryId: dup[0].journal_entry_id, deduplicated: true };
    }
  }

  const bankAcc = await prisma.bankAccount.findFirst({
    where: { id: input.bankAccountId, companyId, isActive: true },
    include: { ledgerAccount: true },
  });
  if (!bankAcc) throw new HttpError(404, 'Destination bank account not found.');

  // Load and validate held receipts
  let heldReceipts: Array<{
    id: string;
    receipt_number: string;
    payer_name: string;
    payment_method: string;
    reference: string | null;
    memo: string | null;
    amount: string;
    status: string;
  }> = [];
  if (receiptIds.length > 0) {
    heldReceipts = await prisma.$queryRawUnsafe(
      `SELECT id, receipt_number, payer_name, payment_method, reference, memo, amount::text, status
         FROM banking_undeposited_receipts
        WHERE company_id = $1::uuid AND id = ANY($2::uuid[])`,
      companyId,
      receiptIds,
    );
    if (heldReceipts.length !== receiptIds.length) {
      throw new HttpError(404, 'One or more selected receipts were not found.');
    }
    const alreadyDeposited = heldReceipts.find((r) => r.status !== 'HELD');
    if (alreadyDeposited) {
      throw new HttpError(409, `Receipt ${alreadyDeposited.receipt_number} has already been deposited and cannot be deposited twice.`);
    }
  }

  const undepositedTotal = r2(heldReceipts.reduce((s, r) => s + Number(r.amount), 0));
  const extraTotal = r2(extraLines.reduce((s, l) => s + r2(l.amount), 0));
  const grossAmount = r2(undepositedTotal + extraTotal);
  const providerFee = r2(input.providerFee ?? 0);
  if (providerFee < 0 || providerFee >= grossAmount) {
    throw new HttpError(422, 'Provider fee must be non-negative and less than the gross deposit amount.');
  }
  const netAmount = r2(grossAmount - providerFee);

  const depositDate = input.depositDate ? new Date(input.depositDate) : new Date();
  const depositNumber = await nextDocumentNumber(companyId, 'BANK_DEP', 'DEP');
  const id = crypto.randomUUID();
  const idempotencyKey = input.idempotencyKey ?? `bank-dep-${id}`;

  const journalLines: Array<{
    accountCode?: string;
    accountId?: string;
    debit: number;
    credit: number;
    description: string;
    partnerName?: string | null;
  }> = [
    {
      accountId: bankAcc.ledgerAccountId,
      debit: netAmount,
      credit: 0,
      description: `Bank Deposit ${depositNumber} into ${bankAcc.name}`,
    },
  ];

  if (providerFee > 0) {
    journalLines.push({
      accountCode: '6810',
      debit: providerFee,
      credit: 0,
      description: `Deposit / payment provider fee (${depositNumber})`,
    });
  }

  if (undepositedTotal > 0) {
    journalLines.push({
      accountCode: '1040',
      debit: 0,
      credit: undepositedTotal,
      description: `Clear ${heldReceipts.length} receipt(s) from Undeposited Funds`,
    });
  }

  for (const extra of extraLines) {
    journalLines.push({
      accountCode: extra.creditAccountCode.trim(),
      debit: 0,
      credit: r2(extra.amount),
      description: extra.memo?.trim() || `Direct deposit from ${extra.receivedFrom.trim()}`,
      partnerName: extra.receivedFrom.trim(),
    });
  }

  const desc = `Bank Deposit (${depositNumber})${input.memo ? ` — ${input.memo.trim()}` : ''}`;
  const je = await postJournalEntry({
    companyId,
    journalCode: 'BNK',
    entryDate: depositDate,
    description: desc,
    reference: input.reference?.trim() || depositNumber,
    sourceType: 'BANK_DEPOSIT',
    sourceId: id,
    idempotencyKey,
    currency: bankAcc.currency,
    actorId: actor.id,
    actorName: actor.name,
    lines: journalLines,
  });

  const bankTxId = crypto.randomUUID();
  await prisma.$executeRawUnsafe(
    `INSERT INTO bank_transactions
      (id, company_id, bank_account_id, tx_date, description, reference, amount, status, matched_journal_entry_id, matched_at, matched_by_name, tx_type, payee_type, payee_name, source_module, source_id, currency, original_amount)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::timestamptz, $5, $6, $7::numeric, 'MATCHED', $8::uuid, NOW(), $9, 'DEPOSIT', 'CUSTOMER', $10, 'BANKING', $11::uuid, $12, $7::numeric)`,
    bankTxId,
    companyId,
    bankAcc.id,
    depositDate,
    desc,
    input.reference?.trim() || depositNumber,
    netAmount,
    je.id,
    actor.name,
    heldReceipts.length > 0 ? `Deposit Slip (${heldReceipts.length} receipts)` : extraLines[0]?.receivedFrom ?? 'Bank Deposit',
    id,
    bankAcc.currency,
  );

  await prisma.$executeRawUnsafe(
    `INSERT INTO banking_deposits
      (id, company_id, deposit_number, bank_account_id, deposit_date, reference, memo, currency, gross_amount, provider_fee, net_amount, status, journal_entry_id, bank_transaction_id, idempotency_key, created_by_id, created_by_name)
     VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::timestamptz, $6, $7, $8, $9::numeric, $10::numeric, $11::numeric, 'POSTED', $12::uuid, $13::uuid, $14, $15::uuid, $16)`,
    id,
    companyId,
    depositNumber,
    bankAcc.id,
    depositDate,
    input.reference?.trim() || null,
    input.memo?.trim() || null,
    bankAcc.currency,
    grossAmount,
    providerFee,
    netAmount,
    je.id,
    bankTxId,
    idempotencyKey,
    actor.id,
    actor.name,
  );

  for (const r of heldReceipts) {
    await prisma.$executeRawUnsafe(
      `INSERT INTO banking_deposit_lines
        (id, company_id, deposit_id, line_type, undeposited_receipt_id, received_from, credit_account_code, payment_method, reference, memo, amount)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'UNDEPOSITED_RECEIPT', $4::uuid, $5, '1040', $6, $7, $8, $9::numeric)`,
      crypto.randomUUID(),
      companyId,
      id,
      r.id,
      r.payer_name,
      r.payment_method,
      r.reference,
      r.memo,
      r2(Number(r.amount)),
    );
    await prisma.$executeRawUnsafe(
      `UPDATE banking_undeposited_receipts SET status = 'DEPOSITED', deposit_id = $2::uuid, deposited_at = NOW() WHERE id = $1::uuid`,
      r.id,
      id,
    );
  }

  for (const extra of extraLines) {
    await prisma.$executeRawUnsafe(
      `INSERT INTO banking_deposit_lines
        (id, company_id, deposit_id, line_type, received_from, credit_account_code, payment_method, reference, memo, amount)
       VALUES ($1::uuid, $2::uuid, $3::uuid, 'DIRECT_RECEIPT', $4, $5, $6, $7, $8, $9::numeric)`,
      crypto.randomUUID(),
      companyId,
      id,
      extra.receivedFrom.trim(),
      extra.creditAccountCode.trim(),
      extra.paymentMethod ?? 'BANK_TRANSFER',
      extra.reference?.trim() || null,
      extra.memo?.trim() || null,
      r2(extra.amount),
    );
  }

  return {
    id,
    depositNumber,
    grossAmount,
    providerFee,
    netAmount,
    receiptsCleared: heldReceipts.length,
    journalEntryId: je.id,
    journalEntryNumber: je.entryNumber,
    bankTransactionId: bankTxId,
    deduplicated: false,
  };
}

/**
 * Internal Fund Transfers: Dr Bank B · Cr Bank A (strictly Balance Sheet, never Revenue/Expense except transfer fee).
 */
export async function transferFunds(
  companyId: string,
  actor: BankingActor,
  input: {
    fromAccountId: string;
    toAccountId: string;
    transferDate?: string;
    amount: number;
    exchangeRate?: number;
    transferFee?: number;
    reference?: string | null;
    memo?: string | null;
    idempotencyKey?: string | null;
  },
) {
  await ensureBankingSetup(companyId);

  if (input.fromAccountId === input.toAccountId) {
    throw new HttpError(422, 'Source and destination accounts must be different.');
  }
  const amount = r2(input.amount);
  const transferFee = r2(input.transferFee ?? 0);
  if (amount <= 0) throw new HttpError(422, 'Transfer amount must be greater than zero.');
  if (transferFee < 0) throw new HttpError(422, 'Transfer fee cannot be negative.');

  if (input.idempotencyKey) {
    const dup = await prisma.$queryRawUnsafe<Array<{ id: string; transfer_number: string; journal_entry_id: string }>>(
      `SELECT id, transfer_number, journal_entry_id FROM banking_transfers WHERE company_id = $1::uuid AND idempotency_key = $2 LIMIT 1`,
      companyId,
      input.idempotencyKey,
    );
    if (dup.length > 0) {
      return { id: dup[0].id, transferNumber: dup[0].transfer_number, journalEntryId: dup[0].journal_entry_id, deduplicated: true };
    }
  }

  const [fromAcc, toAcc] = await Promise.all([
    prisma.bankAccount.findFirst({ where: { id: input.fromAccountId, companyId, isActive: true }, include: { ledgerAccount: true } }),
    prisma.bankAccount.findFirst({ where: { id: input.toAccountId, companyId, isActive: true }, include: { ledgerAccount: true } }),
  ]);
  if (!fromAcc) throw new HttpError(404, 'Source bank/cash account not found.');
  if (!toAcc) throw new HttpError(404, 'Destination bank/cash account not found.');

  const exchangeRate = input.exchangeRate && input.exchangeRate > 0 ? input.exchangeRate : 1;
  const convertedAmount = fromAcc.currency === toAcc.currency ? amount : r2(amount * exchangeRate);
  const transferDate = input.transferDate ? new Date(input.transferDate) : new Date();
  const transferNumber = await nextDocumentNumber(companyId, 'BANK_XFR', 'XFR');
  const id = crypto.randomUUID();
  const idempotencyKey = input.idempotencyKey ?? `bank-xfr-${id}`;

  const desc = `Fund Transfer (${transferNumber}): ${fromAcc.name} → ${toAcc.name}${input.memo ? ` — ${input.memo.trim()}` : ''}`;

  const lines: Array<{ accountId?: string; accountCode?: string; debit: number; credit: number; description: string }> = [
    { accountId: toAcc.ledgerAccountId, debit: amount, credit: 0, description: `Transfer in from ${fromAcc.name}` },
    { accountId: fromAcc.ledgerAccountId, debit: 0, credit: r2(amount + transferFee), description: `Transfer out to ${toAcc.name}` },
  ];
  if (transferFee > 0) {
    lines.push({ accountCode: '6810', debit: transferFee, credit: 0, description: `Transfer fee (${transferNumber})` });
  }

  const je = await postJournalEntry({
    companyId,
    journalCode: 'BNK',
    entryDate: transferDate,
    description: desc,
    reference: input.reference?.trim() || transferNumber,
    sourceType: 'BANK_TRANSFER',
    sourceId: id,
    idempotencyKey,
    currency: fromAcc.currency,
    exchangeRate: fromAcc.currency === 'KHR' ? 4100 : exchangeRate,
    actorId: actor.id,
    actorName: actor.name,
    lines,
  });

  const fromTxId = crypto.randomUUID();
  const toTxId = crypto.randomUUID();

  await prisma.$executeRawUnsafe(
    `INSERT INTO bank_transactions
      (id, company_id, bank_account_id, tx_date, description, reference, amount, status, matched_journal_entry_id, matched_at, matched_by_name, tx_type, payee_type, payee_name, source_module, source_id, currency, exchange_rate, original_amount)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::timestamptz, $5, $6, $7::numeric, 'MATCHED', $8::uuid, NOW(), $9, 'TRANSFER_OUT', 'OTHER_NAME', $10, 'BANKING', $11::uuid, $12, $13::numeric, $7::numeric)`,
    fromTxId,
    companyId,
    fromAcc.id,
    transferDate,
    `Transfer to ${toAcc.name} (${transferNumber})`,
    input.reference?.trim() || transferNumber,
    -r2(amount + transferFee),
    je.id,
    actor.name,
    toAcc.name,
    id,
    fromAcc.currency,
    exchangeRate,
  );

  await prisma.$executeRawUnsafe(
    `INSERT INTO bank_transactions
      (id, company_id, bank_account_id, tx_date, description, reference, amount, status, matched_journal_entry_id, matched_at, matched_by_name, tx_type, payee_type, payee_name, source_module, source_id, currency, exchange_rate, original_amount)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::timestamptz, $5, $6, $7::numeric, 'MATCHED', $8::uuid, NOW(), $9, 'TRANSFER_IN', 'OTHER_NAME', $10, 'BANKING', $11::uuid, $12, $13::numeric, $7::numeric)`,
    toTxId,
    companyId,
    toAcc.id,
    transferDate,
    `Transfer from ${fromAcc.name} (${transferNumber})`,
    input.reference?.trim() || transferNumber,
    convertedAmount,
    je.id,
    actor.name,
    fromAcc.name,
    id,
    toAcc.currency,
    exchangeRate,
  );

  await prisma.$executeRawUnsafe(
    `INSERT INTO banking_transfers
      (id, company_id, transfer_number, from_account_id, to_account_id, transfer_date, amount, from_currency, to_currency, exchange_rate, converted_amount, transfer_fee, reference, memo, status, journal_entry_id, from_bank_tx_id, to_bank_tx_id, idempotency_key, created_by_id, created_by_name)
     VALUES ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6::timestamptz, $7::numeric, $8, $9, $10::numeric, $11::numeric, $12::numeric, $13, $14, 'POSTED', $15::uuid, $16::uuid, $17::uuid, $18, $19::uuid, $20)`,
    id,
    companyId,
    transferNumber,
    fromAcc.id,
    toAcc.id,
    transferDate,
    amount,
    fromAcc.currency,
    toAcc.currency,
    exchangeRate,
    convertedAmount,
    transferFee,
    input.reference?.trim() || null,
    input.memo?.trim() || null,
    je.id,
    fromTxId,
    toTxId,
    idempotencyKey,
    actor.id,
    actor.name,
  );

  return {
    id,
    transferNumber,
    amount,
    convertedAmount,
    transferFee,
    journalEntryId: je.id,
    journalEntryNumber: je.entryNumber,
    deduplicated: false,
  };
}

/**
 * Smart Bank Reconciliation:
 * Beginning Balance + Cleared Deposits - Cleared Payments - Service Charge + Interest Earned == Statement Ending Balance (Difference = 0.00).
 */
export async function reconcileAccount(
  companyId: string,
  actor: BankingActor,
  input: {
    bankAccountId: string;
    statementDate: string;
    statementEndingBalance: number;
    clearedTransactionIds: string[];
    serviceCharge?: number;
    interestEarned?: number;
    notes?: string | null;
  },
) {
  await ensureBankingSetup(companyId);

  const bankAcc = await prisma.bankAccount.findFirst({
    where: { id: input.bankAccountId, companyId, isActive: true },
    include: { ledgerAccount: true },
  });
  if (!bankAcc) throw new HttpError(404, 'Bank account not found.');

  const lastRecRows = await prisma.$queryRawUnsafe<Array<{ last_reconciled_balance: string }>>(
    `SELECT last_reconciled_balance::text FROM bank_accounts WHERE id = $1::uuid`,
    bankAcc.id,
  );
  const beginningBalance = r2(Number(lastRecRows[0]?.last_reconciled_balance ?? 0));

  const txIds = Array.from(new Set(input.clearedTransactionIds));
  let clearedRows: Array<{ id: string; amount: string; reconciled: boolean }> = [];
  if (txIds.length > 0) {
    clearedRows = await prisma.$queryRawUnsafe(
      `SELECT id, amount::text, reconciled FROM bank_transactions
        WHERE company_id = $1::uuid AND bank_account_id = $2::uuid AND id = ANY($3::uuid[]) AND tx_type <> 'BANK_FEED'`,
      companyId,
      bankAcc.id,
      txIds,
    );
    if (clearedRows.length !== txIds.length) {
      throw new HttpError(404, 'One or more transactions do not belong to this bank account.');
    }
    if (clearedRows.some((r) => r.reconciled)) {
      throw new HttpError(409, 'One or more selected transactions are already reconciled.');
    }
  }

  let clearedDeposits = 0;
  let clearedPayments = 0;
  for (const r of clearedRows) {
    const amt = r2(Number(r.amount));
    if (amt >= 0) clearedDeposits = r2(clearedDeposits + amt);
    else clearedPayments = r2(clearedPayments + Math.abs(amt));
  }

  const serviceCharge = r2(input.serviceCharge ?? 0);
  const interestEarned = r2(input.interestEarned ?? 0);
  if (serviceCharge < 0 || interestEarned < 0) {
    throw new HttpError(422, 'Service charge and interest earned cannot be negative.');
  }

  const clearedEndingBalance = r2(
    beginningBalance + clearedDeposits - clearedPayments - serviceCharge + interestEarned,
  );
  const statementEndingBalance = r2(input.statementEndingBalance);
  const difference = r2(statementEndingBalance - clearedEndingBalance);

  if (Math.abs(difference) >= 0.01) {
    throw new HttpError(
      422,
      `Reconciliation difference must be $0.00 before finalizing. Current difference: $${difference.toFixed(2)} (Cleared: $${clearedEndingBalance.toFixed(2)}, Statement: $${statementEndingBalance.toFixed(2)}).`,
    );
  }

  const recId = crypto.randomUUID();
  const stmtDate = new Date(input.statementDate);
  let chargeJournalId: string | null = null;
  let interestJournalId: string | null = null;

  if (serviceCharge > 0) {
    const je = await postJournalEntry({
      companyId,
      journalCode: 'BNK',
      entryDate: stmtDate,
      description: `Bank service charges — ${bankAcc.name} (${input.statementDate})`,
      reference: `REC-CHG-${recId.slice(0, 8).toUpperCase()}`,
      sourceType: 'BANK_RECONCILE_CHARGE',
      sourceId: recId,
      idempotencyKey: `bank-rec-chg-${recId}`,
      currency: bankAcc.currency,
      actorId: actor.id,
      actorName: actor.name,
      lines: [
        { accountCode: '6810', debit: serviceCharge, credit: 0, description: 'Bank service charges' },
        { accountId: bankAcc.ledgerAccountId, debit: 0, credit: serviceCharge, description: `Deducted from ${bankAcc.name}` },
      ],
    });
    chargeJournalId = je.id;
    await prisma.$executeRawUnsafe(
      `INSERT INTO bank_transactions
        (id, company_id, bank_account_id, tx_date, description, reference, amount, status, matched_journal_entry_id, matched_at, matched_by_name, tx_type, reconciled, reconciliation_id, source_module, source_id, currency, original_amount)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::timestamptz, 'Bank Service Charge', $5, $6::numeric, 'MATCHED', $7::uuid, NOW(), $8, 'BANK_CHARGE', TRUE, $9::uuid, 'BANKING', $9::uuid, $10, $6::numeric)`,
      crypto.randomUUID(),
      companyId,
      bankAcc.id,
      stmtDate,
      `REC-CHG-${recId.slice(0, 8).toUpperCase()}`,
      -serviceCharge,
      je.id,
      actor.name,
      recId,
      bankAcc.currency,
    );
  }

  if (interestEarned > 0) {
    const je = await postJournalEntry({
      companyId,
      journalCode: 'BNK',
      entryDate: stmtDate,
      description: `Bank interest income — ${bankAcc.name} (${input.statementDate})`,
      reference: `REC-INT-${recId.slice(0, 8).toUpperCase()}`,
      sourceType: 'BANK_RECONCILE_INTEREST',
      sourceId: recId,
      idempotencyKey: `bank-rec-int-${recId}`,
      currency: bankAcc.currency,
      actorId: actor.id,
      actorName: actor.name,
      lines: [
        { accountId: bankAcc.ledgerAccountId, debit: interestEarned, credit: 0, description: `Interest credited to ${bankAcc.name}` },
        { accountCode: '4910', debit: 0, credit: interestEarned, description: 'Bank interest income' },
      ],
    });
    interestJournalId = je.id;
    await prisma.$executeRawUnsafe(
      `INSERT INTO bank_transactions
        (id, company_id, bank_account_id, tx_date, description, reference, amount, status, matched_journal_entry_id, matched_at, matched_by_name, tx_type, reconciled, reconciliation_id, source_module, source_id, currency, original_amount)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::timestamptz, 'Bank Interest Earned', $5, $6::numeric, 'MATCHED', $7::uuid, NOW(), $8, 'BANK_INTEREST', TRUE, $9::uuid, 'BANKING', $9::uuid, $10, $6::numeric)`,
      crypto.randomUUID(),
      companyId,
      bankAcc.id,
      stmtDate,
      `REC-INT-${recId.slice(0, 8).toUpperCase()}`,
      interestEarned,
      je.id,
      actor.name,
      recId,
      bankAcc.currency,
    );
  }

  await prisma.$executeRawUnsafe(
    `INSERT INTO banking_reconciliations
      (id, company_id, bank_account_id, statement_date, beginning_balance, statement_ending_balance, cleared_deposits, cleared_payments, service_charge, interest_earned, cleared_ending_balance, difference, cleared_count, status, charge_journal_id, interest_journal_id, notes, reconciled_by_id, reconciled_by_name)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::timestamptz, $5::numeric, $6::numeric, $7::numeric, $8::numeric, $9::numeric, $10::numeric, $11::numeric, 0, $12, 'COMPLETED', $13::uuid, $14::uuid, $15, $16::uuid, $17)`,
    recId,
    companyId,
    bankAcc.id,
    stmtDate,
    beginningBalance,
    statementEndingBalance,
    clearedDeposits,
    clearedPayments,
    serviceCharge,
    interestEarned,
    clearedEndingBalance,
    clearedRows.length,
    chargeJournalId,
    interestJournalId,
    input.notes?.trim() || null,
    actor.id,
    actor.name,
  );

  if (txIds.length > 0) {
    await prisma.$executeRawUnsafe(
      `UPDATE bank_transactions
          SET reconciled = TRUE, reconciliation_id = $3::uuid
        WHERE company_id = $1::uuid AND bank_account_id = $2::uuid AND id = ANY($4::uuid[])`,
      companyId,
      bankAcc.id,
      recId,
      txIds,
    );
  }
  // Statement lines whose matched entries are all reconciled now are done too (they leave the matching list).
  await prisma.$executeRawUnsafe(
    `UPDATE bank_transactions f
        SET reconciled = TRUE, reconciliation_id = $3::uuid
      WHERE f.company_id = $1::uuid AND f.bank_account_id = $2::uuid AND f.tx_type = 'BANK_FEED' AND NOT f.reconciled
        AND EXISTS (SELECT 1 FROM banking_feed_matches m WHERE m.feed_tx_id = f.id)
        AND NOT EXISTS (SELECT 1 FROM banking_feed_matches m JOIN bank_transactions b ON b.id = m.book_tx_id
                         WHERE m.feed_tx_id = f.id AND NOT b.reconciled)`,
    companyId,
    bankAcc.id,
    recId,
  );

  await prisma.$executeRawUnsafe(
    `UPDATE bank_accounts
        SET last_reconciled_at = $2::timestamptz, last_reconciled_balance = $3::numeric, updated_at = NOW()
      WHERE id = $1::uuid`,
    bankAcc.id,
    stmtDate,
    statementEndingBalance,
  );

  await prisma.accountingAuditEvent.create({
    data: {
      companyId,
      action: 'BANK_RECONCILIATION_COMPLETED',
      entityType: 'banking_reconciliation',
      entityId: recId,
      actorId: actor.id,
      actorName: actor.name,
      details: {
        bankAccountId: bankAcc.id,
        statementDate: input.statementDate,
        beginningBalance,
        statementEndingBalance,
        clearedCount: clearedRows.length,
        serviceCharge,
        interestEarned,
      } as P.InputJsonValue,
    },
  });

  return {
    id: recId,
    beginningBalance,
    statementEndingBalance,
    clearedDeposits,
    clearedPayments,
    serviceCharge,
    interestEarned,
    clearedEndingBalance,
    difference: 0,
    clearedCount: clearedRows.length,
    chargeJournalId,
    interestJournalId,
  };
}

export async function listReconciliations(companyId: string, bankAccountId?: string) {
  await ensureBankingSetup(companyId);
  const filterAcc = bankAccountId ? `AND r.bank_account_id = $2::uuid` : '';
  const params: unknown[] = bankAccountId ? [companyId, bankAccountId] : [companyId];
  const rows = await prisma.$queryRawUnsafe<
    Array<{
      id: string;
      bank_account_id: string;
      account_name: string;
      statement_date: Date;
      beginning_balance: string;
      statement_ending_balance: string;
      cleared_deposits: string;
      cleared_payments: string;
      service_charge: string;
      interest_earned: string;
      cleared_count: number;
      status: string;
      reconciled_by_name: string | null;
      reconciled_at: Date;
    }>
  >(
    `SELECT r.id, r.bank_account_id, ba.name AS account_name, r.statement_date,
            r.beginning_balance::text, r.statement_ending_balance::text,
            r.cleared_deposits::text, r.cleared_payments::text,
            r.service_charge::text, r.interest_earned::text,
            r.cleared_count, r.status, r.reconciled_by_name, r.reconciled_at
       FROM banking_reconciliations r
       JOIN bank_accounts ba ON ba.id = r.bank_account_id
      WHERE r.company_id = $1::uuid ${filterAcc}
      ORDER BY r.statement_date DESC, r.created_at DESC
      LIMIT 50`,
    ...params,
  );
  return rows.map((r) => ({
    id: r.id,
    bankAccountId: r.bank_account_id,
    accountName: r.account_name,
    statementDate: r.statement_date.toISOString(),
    beginningBalance: r2(Number(r.beginning_balance)),
    statementEndingBalance: r2(Number(r.statement_ending_balance)),
    clearedDeposits: r2(Number(r.cleared_deposits)),
    clearedPayments: r2(Number(r.cleared_payments)),
    serviceCharge: r2(Number(r.service_charge)),
    interestEarned: r2(Number(r.interest_earned)),
    clearedCount: r.cleared_count,
    status: r.status,
    reconciledByName: r.reconciled_by_name,
    reconciledAt: r.reconciled_at.toISOString(),
  }));
}

/**
 * Bank Feeds CSV/statement import with automatic duplicate skip & journal match suggestions.
 */
export async function importBankFeedLines(
  companyId: string,
  input: {
    bankAccountId: string;
    lines: Array<{ txDate: string; description: string; reference?: string | null; amount: number; balance?: number | null }>;
  },
) {
  await ensureBankingSetup(companyId);
  const bankAcc = await prisma.bankAccount.findFirst({ where: { id: input.bankAccountId, companyId } });
  if (!bankAcc) throw new HttpError(404, 'Bank account not found.');

  let imported = 0;
  let skippedDuplicates = 0;

  for (const line of input.lines) {
    const amt = r2(line.amount);
    if (amt === 0) continue;
    const d = new Date(line.txDate);
    if (Number.isNaN(d.getTime())) continue;

    // Duplicate check: same account + date + amount, and the same bank reference (or description when there is none)
    const dup = await prisma.$queryRawUnsafe<Array<{ id: string }>>(
      `SELECT id FROM bank_transactions
        WHERE company_id = $1::uuid AND bank_account_id = $2::uuid
          AND DATE(tx_date) = DATE($3::timestamptz)
          AND amount = $4::numeric
          -- With a bank reference, the reference decides (two KHQR receipts of 27.50 the same day are two lines);
          -- without one, the same description is the same line.
          AND (CASE WHEN $6::text IS NOT NULL THEN reference = $6::text ELSE description = $5 END)
        LIMIT 1`,
      companyId,
      bankAcc.id,
      d,
      amt,
      line.description.trim(),
      line.reference?.trim() || null,
    );
    if (dup.length > 0) {
      skippedDuplicates += 1;
      continue;
    }

    await prisma.$executeRawUnsafe(
      `INSERT INTO bank_transactions
        (id, company_id, bank_account_id, tx_date, description, reference, amount, status, tx_type, source_module, currency, original_amount)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::timestamptz, $5, $6, $7::numeric, 'UNMATCHED', 'BANK_FEED', 'BANK_FEED', $8, $7::numeric)`,
      crypto.randomUUID(),
      companyId,
      bankAcc.id,
      d,
      line.description.trim(),
      line.reference?.trim() || null,
      amt,
      bankAcc.currency,
    );
    if (line.balance != null && Number.isFinite(Number(line.balance))) {
      // The bank's own running balance: its last one is the statement ending balance in Reconcile.
      await prisma.$executeRawUnsafe(
        `UPDATE bank_transactions SET statement_balance = $3::numeric
          WHERE company_id = $1::uuid AND bank_account_id = $2::uuid AND tx_type = 'BANK_FEED' AND statement_balance IS NULL
            AND DATE(tx_date) = DATE($4::timestamptz) AND amount = $5::numeric AND description = $6`,
        companyId,
        bankAcc.id,
        r2(Number(line.balance)),
        d,
        amt,
        line.description.trim(),
      );
    }
    imported += 1;
  }

  return { imported, skippedDuplicates };
}

/**
 * Loan Manager: creates a loan (+ optional disbursement journal Dr Bank / Cr 2500 Loan Payable)
 * and computes reducing-balance amortization schedule.
 */
export function computeAmortizationSchedule(principal: number, annualRatePct: number, termMonths: number, startDate: Date) {
  const monthlyRate = annualRatePct / 100 / 12;
  const monthlyPayment =
    monthlyRate > 0
      ? r2((principal * monthlyRate) / (1 - Math.pow(1 + monthlyRate, -termMonths)))
      : r2(principal / termMonths);

  let balance = r2(principal);
  const schedule: Array<{
    installmentNo: number;
    dueDate: string;
    payment: number;
    principal: number;
    interest: number;
    remainingBalance: number;
  }> = [];

  for (let i = 1; i <= termMonths && balance > 0.009; i++) {
    const due = new Date(startDate);
    due.setUTCMonth(due.getUTCMonth() + i);
    const interest = r2(balance * monthlyRate);
    let princ = r2(monthlyPayment - interest);
    if (i === termMonths || princ > balance) princ = balance;
    const payment = r2(princ + interest);
    balance = r2(Math.max(0, balance - princ));
    schedule.push({
      installmentNo: i,
      dueDate: due.toISOString().slice(0, 10),
      payment,
      principal: princ,
      interest,
      remainingBalance: balance,
    });
  }
  return { monthlyPayment, schedule };
}

export async function listLoans(companyId: string) {
  await ensureBankingSetup(companyId);
  const rows = await prisma.$queryRawUnsafe<
    Array<{
      id: string;
      loan_number: string;
      lender_name: string;
      loan_type: string;
      deposit_account_id: string | null;
      currency: string;
      principal_amount: string;
      remaining_principal: string;
      annual_interest_rate: string;
      term_months: number;
      start_date: Date;
      monthly_payment: string;
      status: string;
      notes: string | null;
    }>
  >(
    `SELECT id, loan_number, lender_name, loan_type, deposit_account_id, currency,
            principal_amount::text, remaining_principal::text, annual_interest_rate::text,
            term_months, start_date, monthly_payment::text, status, notes
       FROM banking_loans
      WHERE company_id = $1::uuid
      ORDER BY status ASC, start_date DESC`,
    companyId,
  );

  return rows.map((l) => {
    const principal = r2(Number(l.principal_amount));
    const rate = Number(l.annual_interest_rate);
    const { schedule } = computeAmortizationSchedule(principal, rate, l.term_months, l.start_date);
    return {
      id: l.id,
      loanNumber: l.loan_number,
      lenderName: l.lender_name,
      loanType: l.loan_type,
      depositAccountId: l.deposit_account_id,
      currency: l.currency,
      principalAmount: principal,
      remainingPrincipal: r2(Number(l.remaining_principal)),
      annualInterestRate: rate,
      termMonths: l.term_months,
      startDate: l.start_date.toISOString().slice(0, 10),
      monthlyPayment: r2(Number(l.monthly_payment)),
      status: l.status,
      notes: l.notes,
      schedule: schedule.slice(0, 24),
    };
  });
}

export async function createLoan(
  companyId: string,
  actor: BankingActor,
  input: {
    lenderName: string;
    loanType?: 'BANK_LOAN' | 'BUSINESS_LOAN' | 'SHAREHOLDER_LOAN' | 'INSTALLMENT';
    depositAccountId?: string | null;
    principalAmount: number;
    annualInterestRate: number;
    termMonths: number;
    startDate?: string;
    recordDisbursement?: boolean;
    notes?: string | null;
  },
) {
  await ensureBankingSetup(companyId);
  const principal = r2(input.principalAmount);
  if (principal <= 0) throw new HttpError(422, 'Loan principal must be greater than zero.');

  const startDate = input.startDate ? new Date(input.startDate) : new Date();
  const { monthlyPayment } = computeAmortizationSchedule(principal, input.annualInterestRate, input.termMonths, startDate);
  const loanNumber = await nextDocumentNumber(companyId, 'BANK_LOAN', 'LN');
  const id = crypto.randomUUID();
  let disbursementJournalId: string | null = null;

  if (input.recordDisbursement && input.depositAccountId) {
    const bankAcc = await prisma.bankAccount.findFirst({
      where: { id: input.depositAccountId, companyId, isActive: true },
      include: { ledgerAccount: true },
    });
    if (!bankAcc) throw new HttpError(404, 'Deposit bank account not found.');

    const je = await postJournalEntry({
      companyId,
      journalCode: 'BNK',
      entryDate: startDate,
      description: `Loan Disbursement (${loanNumber}) — ${input.lenderName.trim()}`,
      reference: loanNumber,
      sourceType: 'LOAN_DISBURSEMENT',
      sourceId: id,
      idempotencyKey: `loan-disb-${id}`,
      currency: bankAcc.currency,
      actorId: actor.id,
      actorName: actor.name,
      lines: [
        { accountId: bankAcc.ledgerAccountId, debit: principal, credit: 0, description: `Loan proceeds received into ${bankAcc.name}` },
        { accountCode: '2500', debit: 0, credit: principal, description: `Loan payable to ${input.lenderName.trim()}` },
      ],
    });
    disbursementJournalId = je.id;

    await prisma.$executeRawUnsafe(
      `INSERT INTO bank_transactions
        (id, company_id, bank_account_id, tx_date, description, reference, amount, status, matched_journal_entry_id, matched_at, matched_by_name, tx_type, payee_type, payee_name, source_module, source_id, currency, original_amount)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::timestamptz, $5, $6, $7::numeric, 'MATCHED', $8::uuid, NOW(), $9, 'LOAN_RECEIPT', 'OTHER_NAME', $10, 'BANKING', $11::uuid, $12, $7::numeric)`,
      crypto.randomUUID(),
      companyId,
      bankAcc.id,
      startDate,
      `Loan Proceeds — ${input.lenderName.trim()} (${loanNumber})`,
      loanNumber,
      principal,
      je.id,
      actor.name,
      input.lenderName.trim(),
      id,
      bankAcc.currency,
    );
  }

  await prisma.$executeRawUnsafe(
    `INSERT INTO banking_loans
      (id, company_id, loan_number, lender_name, loan_type, deposit_account_id, principal_amount, remaining_principal, annual_interest_rate, term_months, start_date, monthly_payment, status, disbursement_journal_id, notes, created_by_id, created_by_name)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6::uuid, $7::numeric, $7::numeric, $8::numeric, $9, $10::timestamptz, $11::numeric, 'ACTIVE', $12::uuid, $13, $14::uuid, $15)`,
    id,
    companyId,
    loanNumber,
    input.lenderName.trim(),
    input.loanType ?? 'BANK_LOAN',
    input.depositAccountId || null,
    principal,
    input.annualInterestRate,
    input.termMonths,
    startDate,
    monthlyPayment,
    disbursementJournalId,
    input.notes?.trim() || null,
    actor.id,
    actor.name,
  );

  return { id, loanNumber, monthlyPayment, disbursementJournalId };
}

/**
 * Loan Repayment: splits each payment into Dr 2500 Loan Payable + Dr 6820 Interest Expense (+ Dr 6810 Fee) · Cr Bank.
 */
export async function recordLoanRepayment(
  companyId: string,
  actor: BankingActor,
  loanId: string,
  input: {
    bankAccountId: string;
    paymentDate?: string;
    principalPaid: number;
    interestPaid: number;
    feePaid?: number;
    reference?: string | null;
    memo?: string | null;
    idempotencyKey?: string | null;
  },
) {
  await ensureBankingSetup(companyId);

  const principalPaid = r2(input.principalPaid);
  const interestPaid = r2(input.interestPaid);
  const feePaid = r2(input.feePaid ?? 0);
  const totalPaid = r2(principalPaid + interestPaid + feePaid);
  if (totalPaid <= 0) throw new HttpError(422, 'Loan repayment total must be greater than zero.');

  const loanRows = await prisma.$queryRawUnsafe<
    Array<{ id: string; loan_number: string; lender_name: string; remaining_principal: string; liability_account_code: string; interest_account_code: string }>
  >(
    `SELECT id, loan_number, lender_name, remaining_principal::text, liability_account_code, interest_account_code
       FROM banking_loans WHERE company_id = $1::uuid AND id = $2::uuid LIMIT 1`,
    companyId,
    loanId,
  );
  if (loanRows.length === 0) throw new HttpError(404, 'Loan not found.');
  const loan = loanRows[0];
  const remaining = r2(Number(loan.remaining_principal));
  if (principalPaid > remaining + 0.01) {
    throw new HttpError(422, `Principal payment ($${principalPaid.toFixed(2)}) exceeds remaining principal ($${remaining.toFixed(2)}).`);
  }

  const bankAcc = await prisma.bankAccount.findFirst({
    where: { id: input.bankAccountId, companyId, isActive: true },
    include: { ledgerAccount: true },
  });
  if (!bankAcc) throw new HttpError(404, 'Payment bank account not found.');

  const id = crypto.randomUUID();
  const paymentDate = input.paymentDate ? new Date(input.paymentDate) : new Date();
  const idempotencyKey = input.idempotencyKey ?? `loan-repay-${id}`;

  const lines: Array<{ accountCode?: string; accountId?: string; debit: number; credit: number; description: string }> = [];
  if (principalPaid > 0) {
    lines.push({ accountCode: loan.liability_account_code || '2500', debit: principalPaid, credit: 0, description: `Principal repayment — ${loan.loan_number}` });
  }
  if (interestPaid > 0) {
    lines.push({ accountCode: loan.interest_account_code || '6820', debit: interestPaid, credit: 0, description: `Loan interest — ${loan.loan_number}` });
  }
  if (feePaid > 0) {
    lines.push({ accountCode: '6810', debit: feePaid, credit: 0, description: `Loan fee — ${loan.loan_number}` });
  }
  lines.push({ accountId: bankAcc.ledgerAccountId, debit: 0, credit: totalPaid, description: `Loan payment from ${bankAcc.name}` });

  const je = await postJournalEntry({
    companyId,
    journalCode: 'BNK',
    entryDate: paymentDate,
    description: `Loan Repayment (${loan.loan_number}) — ${loan.lender_name}`,
    reference: input.reference?.trim() || loan.loan_number,
    sourceType: 'LOAN_REPAYMENT',
    sourceId: id,
    idempotencyKey,
    currency: bankAcc.currency,
    actorId: actor.id,
    actorName: actor.name,
    lines,
  });

  const bankTxId = crypto.randomUUID();
  await prisma.$executeRawUnsafe(
    `INSERT INTO bank_transactions
      (id, company_id, bank_account_id, tx_date, description, reference, amount, status, matched_journal_entry_id, matched_at, matched_by_name, tx_type, payee_type, payee_name, source_module, source_id, currency, original_amount)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::timestamptz, $5, $6, $7::numeric, 'MATCHED', $8::uuid, NOW(), $9, 'LOAN_REPAYMENT', 'OTHER_NAME', $10, 'BANKING', $11::uuid, $12, $7::numeric)`,
    bankTxId,
    companyId,
    bankAcc.id,
    paymentDate,
    `Loan Payment (${loan.loan_number}) — Principal $${principalPaid.toFixed(2)} + Interest $${interestPaid.toFixed(2)}`,
    input.reference?.trim() || loan.loan_number,
    -totalPaid,
    je.id,
    actor.name,
    loan.lender_name,
    id,
    bankAcc.currency,
  );

  await prisma.$executeRawUnsafe(
    `INSERT INTO banking_loan_repayments
      (id, company_id, loan_id, bank_account_id, payment_date, principal_paid, interest_paid, fee_paid, total_paid, reference, memo, journal_entry_id, bank_transaction_id, idempotency_key, created_by_id, created_by_name)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::timestamptz, $6::numeric, $7::numeric, $8::numeric, $9::numeric, $10, $11, $12::uuid, $13::uuid, $14, $15::uuid, $16)`,
    id,
    companyId,
    loan.id,
    bankAcc.id,
    paymentDate,
    principalPaid,
    interestPaid,
    feePaid,
    totalPaid,
    input.reference?.trim() || null,
    input.memo?.trim() || null,
    je.id,
    bankTxId,
    idempotencyKey,
    actor.id,
    actor.name,
  );

  const newRemaining = r2(Math.max(0, remaining - principalPaid));
  await prisma.$executeRawUnsafe(
    `UPDATE banking_loans SET remaining_principal = $2::numeric, status = CASE WHEN $2::numeric <= 0.009 THEN 'PAID_OFF' ELSE status END, updated_at = NOW() WHERE id = $1::uuid`,
    loan.id,
    newRemaining,
  );

  return {
    id,
    loanNumber: loan.loan_number,
    principalPaid,
    interestPaid,
    feePaid,
    totalPaid,
    remainingPrincipal: newRemaining,
    journalEntryId: je.id,
    journalEntryNumber: je.entryNumber,
  };
}

/**
 * Other Names List (non-posting master data for owners, partners, tax authorities, one-off payees).
 */
export async function listOtherNames(companyId: string) {
  await ensureBankingSetup(companyId);
  const rows = await prisma.$queryRawUnsafe<
    Array<{
      id: string;
      name: string;
      category: string;
      phone: string | null;
      email: string | null;
      address: string | null;
      tax_id: string | null;
      bank_info: string | null;
      notes: string | null;
      is_active: boolean;
      created_at: Date;
    }>
  >(
    `SELECT id, name, category, phone, email, address, tax_id, bank_info, notes, is_active, created_at
       FROM banking_other_names
      WHERE company_id = $1::uuid AND is_active = TRUE
      ORDER BY name ASC`,
    companyId,
  );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    category: r.category,
    phone: r.phone,
    email: r.email,
    address: r.address,
    taxId: r.tax_id,
    bankInfo: r.bank_info,
    notes: r.notes,
    createdAt: r.created_at.toISOString(),
  }));
}

export async function createOtherName(
  companyId: string,
  actor: BankingActor,
  input: {
    name: string;
    category?: string;
    phone?: string | null;
    email?: string | null;
    address?: string | null;
    taxId?: string | null;
    bankInfo?: string | null;
    notes?: string | null;
  },
) {
  await ensureBankingSetup(companyId);
  const id = crypto.randomUUID();
  await prisma.$executeRawUnsafe(
    `INSERT INTO banking_other_names (id, company_id, name, category, phone, email, address, tax_id, bank_info, notes, created_by_id)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9, $10, $11::uuid)`,
    id,
    companyId,
    input.name.trim(),
    input.category ?? 'OTHER',
    input.phone?.trim() || null,
    input.email?.trim() || null,
    input.address?.trim() || null,
    input.taxId?.trim() || null,
    input.bankInfo?.trim() || null,
    input.notes?.trim() || null,
    actor.id,
  );
  return { id, name: input.name.trim(), category: input.category ?? 'OTHER' };
}

export async function archiveOtherName(companyId: string, id: string) {
  await ensureBankingSetup(companyId);
  await prisma.$executeRawUnsafe(
    `UPDATE banking_other_names SET is_active = FALSE, updated_at = NOW() WHERE company_id = $1::uuid AND id = $2::uuid`,
    companyId,
    id,
  );
}
