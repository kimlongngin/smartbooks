import crypto from 'node:crypto';
import * as XLSX from 'xlsx';
import { readWorkbook, type SupportedExtension } from '@dataflow/etl-engine';
import { prisma, HttpError } from './core';
import { postJournalEntry } from './accountingEngine';
import type { BankingActor } from './bankingService';

/**
 * Bank statements: read the file the bank gives (ABA, ACLEDA, Wing… Excel or CSV, with their own column names and
 * a few title lines above the table), then match every statement line with what the books already have, so the
 * accountant confirms matches instead of ticking line by line. Matched entries are ticked for them in Reconcile.
 */

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

// ───────────────────────── Reading the file ─────────────────────────

export type StatementField = 'date' | 'description' | 'reference' | 'moneyIn' | 'moneyOut' | 'amount' | 'balance';
export type ColumnMapping = Partial<Record<StatementField, number>>;

/** Words banks use in their column headings (English and Khmer). Checked in this order, first match wins. */
const HEADINGS: [StatementField, RegExp][] = [
  ['balance', /balance|សមតុល្យ/i],
  ['moneyOut', /debit|withdraw|money\s*out|paid\s*out|\bdr\b|ដកប្រាក់|ដក|ចំណាយ/i],
  ['moneyIn', /credit|deposit|money\s*in|paid\s*in|\bcr\b|ដាក់ប្រាក់|ដាក់|ចំណូល/i],
  ['amount', /amount|ចំនួនទឹកប្រាក់|ទឹកប្រាក់/i],
  ['date', /date|ថ្ងៃ|កាលបរិច្ឆេទ/i],
  ['reference', /ref|transaction\s*(id|no)|txn\s*(id|no)|trx|cheque|លេខយោង|លេខប្រតិបត្តិការ/i],
  ['description', /desc|detail|narrat|remark|particular|memo|purpose|ពិពណ៌នា|ព័ត៌មាន|ខ្លឹមសារ/i],
];

/** The row holding the column headings: the first of the top rows that names at least a date and a money column. */
function findHeader(rows: unknown[][]): { index: number; mapping: ColumnMapping } | null {
  let best: { index: number; mapping: ColumnMapping; score: number } | null = null;
  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const mapping: ColumnMapping = {};
    (rows[i] ?? []).forEach((cell, col) => {
      const text = String(cell ?? '').trim();
      if (!text || text.length > 60) return;
      const field = HEADINGS.find(([f, re]) => mapping[f] === undefined && re.test(text))?.[0];
      if (field) mapping[field] = col;
    });
    const hasMoney = mapping.amount !== undefined || mapping.moneyIn !== undefined || mapping.moneyOut !== undefined;
    const score = Object.keys(mapping).length;
    if (mapping.date !== undefined && hasMoney && (!best || score > best.score)) best = { index: i, mapping, score };
  }
  return best ? { index: best.index, mapping: best.mapping } : null;
}

/** "1,250.00", "(85.50)", "-85.50", "USD 1,250.00", "85.50 DR", "៛ 45,000" → number (null when empty). */
export function parseMoney(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  let s = String(v ?? '').trim();
  if (!s || s === '-') return null;
  s = s.replace(/[០-៩]/g, (d) => String(d.charCodeAt(0) - 0x17e0));
  const negative = /^\(.*\)$/.test(s) || /\bDR\b/i.test(s) || /^-/.test(s) || /-$/.test(s);
  const digits = s.replace(/[^0-9.,]/g, '');
  if (!digits) return null;
  // "1.250,00" (comma decimals) vs "1,250.00"
  const normalized = /,\d{1,2}$/.test(digits) && !/\.\d{1,2}$/.test(digits) ? digits.replace(/\./g, '').replace(',', '.') : digits.replace(/,/g, '');
  const n = Number(normalized);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
/**
 * Excel date numbers, "2026-12-20", "20/12/2026", "20-12-2026 14:22", "20-Dec-2026", "Dec 20, 2026". Cambodian
 * banks write the day first, so "05/12/2026" is 5 December.
 */
export function parseStatementDate(v: unknown): string | null {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    const d = XLSX.SSF.parse_date_code(v);
    return d ? `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}` : null;
  }
  const s = String(v ?? '').trim();
  if (!s) return null;
  const iso = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  const dmy = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  const dMonY = s.match(/^(\d{1,2})[-\s/]([A-Za-z]{3})[A-Za-z]*[-\s/,]+(\d{2,4})/);
  const monDY = s.match(/^([A-Za-z]{3})[A-Za-z]*\.?\s+(\d{1,2}),?\s+(\d{4})/);
  let y: number, m: number, d: number;
  if (iso) [y, m, d] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
  else if (dmy) {
    const a = Number(dmy[1]);
    const b = Number(dmy[2]);
    // Day first, unless that cannot be a date ("12/31/2026").
    [d, m] = a > 12 || b <= 12 ? [a, b] : [b, a];
    y = Number(dmy[3]);
  } else if (dMonY) [d, m, y] = [Number(dMonY[1]), MONTHS[dMonY[2].toLowerCase()] ?? 0, Number(dMonY[3])];
  else if (monDY) [m, d, y] = [MONTHS[monDY[1].toLowerCase()] ?? 0, Number(monDY[2]), Number(monDY[3])];
  else return null;
  if (y < 100) y += 2000;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (!m || Number.isNaN(date.getTime()) || date.getUTCDate() !== d) return null;
  return date.toISOString().slice(0, 10);
}

export interface StatementLine {
  txDate: string;
  description: string;
  reference: string | null;
  amount: number;
  balance: number | null;
}

/**
 * Reads a statement file. `mapping` (column numbers) overrides the columns found from the headings, for a file whose
 * headings the reader did not recognise.
 */
export function readStatementFile(path: string, ext: SupportedExtension, mapping?: ColumnMapping) {
  const wb = readWorkbook(path, ext, { maxRows: 20_000 });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  if (!sheet) throw new HttpError(422, 'The file has no sheet to read.');
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: true, defval: null, blankrows: false });
  const found = findHeader(rows);
  const headerIndex = found?.index ?? 0;
  const map: ColumnMapping = mapping && Object.keys(mapping).length ? mapping : (found?.mapping ?? {});
  const headings = (rows[headerIndex] ?? []).map((c, i) => String(c ?? '').trim() || `Column ${i + 1}`);
  if (map.date === undefined || (map.amount === undefined && map.moneyIn === undefined && map.moneyOut === undefined)) {
    return { headings, mapping: map, headerRow: headerIndex + 1, lines: [] as StatementLine[], skipped: 0, recognised: false };
  }
  const lines: StatementLine[] = [];
  let skipped = 0;
  const cell = (row: unknown[], f: StatementField) => (map[f] === undefined ? null : row[map[f]!]);
  for (const row of rows.slice(headerIndex + 1)) {
    const txDate = parseStatementDate(cell(row, 'date'));
    let amount: number | null = null;
    if (map.amount !== undefined) amount = parseMoney(cell(row, 'amount'));
    if (amount === null || map.moneyIn !== undefined || map.moneyOut !== undefined) {
      const inn = Math.abs(parseMoney(cell(row, 'moneyIn')) ?? 0);
      const out = Math.abs(parseMoney(cell(row, 'moneyOut')) ?? 0);
      if (inn || out) amount = r2(inn - out);
    }
    // Opening/closing balance rows, totals and blank lines have no date or no amount.
    if (!txDate || !amount) {
      if (row.some((c) => c !== null && String(c).trim() !== '')) skipped++;
      continue;
    }
    const description = String(cell(row, 'description') ?? '').replace(/\s+/g, ' ').trim() || String(cell(row, 'reference') ?? '').trim() || 'Bank statement line';
    lines.push({
      txDate,
      description: description.slice(0, 500),
      reference: String(cell(row, 'reference') ?? '').trim().slice(0, 120) || null,
      amount: r2(amount),
      balance: parseMoney(cell(row, 'balance')),
    });
  }
  return { headings, mapping: map, headerRow: headerIndex + 1, lines, skipped, recognised: true };
}

/** What the preview shows: totals, period and the last balance the bank printed (the statement ending balance). */
export function summarize(lines: StatementLine[]) {
  const sorted = [...lines].sort((a, b) => a.txDate.localeCompare(b.txDate));
  const withBalance = sorted.filter((l) => l.balance !== null);
  return {
    count: lines.length,
    from: sorted[0]?.txDate ?? null,
    to: sorted.at(-1)?.txDate ?? null,
    moneyIn: r2(lines.filter((l) => l.amount > 0).reduce((s, l) => s + l.amount, 0)),
    moneyOut: r2(lines.filter((l) => l.amount < 0).reduce((s, l) => s - l.amount, 0)),
    endingBalance: withBalance.length ? withBalance.at(-1)!.balance : null,
  };
}

// ───────────────────────── Matching ─────────────────────────

interface Row {
  id: string;
  tx_date: Date;
  description: string;
  reference: string | null;
  amount: string;
  tx_type: string;
  payee_name: string | null;
}
const day = 86_400_000;
const daysApart = (a: Date, b: Date) => Math.abs(a.getTime() - b.getTime()) / day;
/** Order numbers, invoice and transaction references written in a text: "ORD-202612-0012", "INV-1001", "ABA-8821". */
const refsIn = (text: string) =>
  new Set((text.toUpperCase().match(/[A-Z]{2,}[-/]?\d[\dA-Z-]{2,}|\b\d{6,}\b/g) ?? []).map((t) => t.replace(/[^A-Z0-9]/g, '')));

export type MatchRule = 'REFERENCE' | 'AMOUNT_DATE' | 'GROUPED' | 'WITH_FEE';
export interface MatchSuggestion {
  feedId: string;
  bookIds: string[];
  rule: MatchRule;
  confidence: 'HIGH' | 'MEDIUM';
  /** Bank fee taken from a deposit (statement amount = entries − fee). */
  fee: number;
  reason: string;
}

/** Several entries that add up to the statement amount (a day's receipts deposited together), at most 6 of them. */
function subsetSum(target: number, pool: { id: string; amt: number }[]): string[] | null {
  const cents = Math.round(target * 100);
  const items = pool.map((p) => ({ id: p.id, c: Math.round(p.amt * 100) })).filter((p) => Math.abs(p.c) <= Math.abs(cents)).slice(0, 24);
  let steps = 0;
  const pick: string[] = [];
  const walk = (from: number, left: number): boolean => {
    if (left === 0 && pick.length >= 2) return true;
    if (pick.length >= 6 || ++steps > 20_000) return false;
    for (let i = from; i < items.length; i++) {
      if (Math.sign(items[i].c) !== Math.sign(cents) || Math.abs(items[i].c) > Math.abs(left)) continue;
      pick.push(items[i].id);
      if (walk(i + 1, left - items[i].c)) return true;
      pick.pop();
    }
    return false;
  };
  return walk(0, cents) ? [...pick] : null;
}

/**
 * Suggestions for the account's unmatched statement lines, surest first. Each book entry is used once.
 * Rules: same amount and a shared reference (sure) · same amount within 3 days (likely) · several entries adding up
 * to one deposit · a deposit less a small bank fee. A line with no suggestion is for the user to record.
 */
export async function suggestFeedMatches(companyId: string, bankAccountId: string): Promise<{ suggestions: MatchSuggestion[]; unmatched: Row[]; candidates: Row[] }> {
  const [feeds, books] = await Promise.all([
    prisma.$queryRawUnsafe<Row[]>(
      `SELECT bt.id, bt.tx_date, bt.description, bt.reference, bt.amount::text, bt.tx_type, bt.payee_name
         FROM bank_transactions bt
        WHERE bt.company_id = $1::uuid AND bt.bank_account_id = $2::uuid AND bt.tx_type = 'BANK_FEED'
          AND bt.status = 'UNMATCHED' AND NOT bt.reconciled
        ORDER BY bt.tx_date, bt.created_at`,
      companyId,
      bankAccountId,
    ),
    prisma.$queryRawUnsafe<Row[]>(
      `SELECT bt.id, bt.tx_date, bt.description, bt.reference, bt.amount::text, bt.tx_type, bt.payee_name
         FROM bank_transactions bt
        WHERE bt.company_id = $1::uuid AND bt.bank_account_id = $2::uuid AND bt.tx_type <> 'BANK_FEED'
          AND NOT bt.reconciled
          AND NOT EXISTS (SELECT 1 FROM banking_feed_matches m WHERE m.book_tx_id = bt.id)
        ORDER BY bt.tx_date, bt.created_at`,
      companyId,
      bankAccountId,
    ),
  ]);
  const used = new Set<string>();
  const suggestions: MatchSuggestion[] = [];
  const free = (b: Row) => !used.has(b.id);
  const amt = (r: Row) => r2(Number(r.amount));

  // Pass 1: same amount and a reference both sides mention.
  for (const f of feeds) {
    const fRefs = refsIn(`${f.description} ${f.reference ?? ''}`);
    if (!fRefs.size) continue;
    const hit = books.find(
      (b) => free(b) && amt(b) === amt(f) && daysApart(b.tx_date, f.tx_date) <= 10 && [...refsIn(`${b.description} ${b.reference ?? ''}`)].some((r) => fRefs.has(r)),
    );
    if (hit) {
      used.add(hit.id);
      suggestions.push({ feedId: f.id, bookIds: [hit.id], rule: 'REFERENCE', confidence: 'HIGH', fee: 0, reason: `Same amount and reference ${hit.reference ?? ''}`.trim() });
    }
  }
  const open = () => feeds.filter((f) => !suggestions.some((s) => s.feedId === f.id));
  // Pass 2: same amount, closest date within 3 days.
  for (const f of open()) {
    const same = books.filter((b) => free(b) && amt(b) === amt(f) && daysApart(b.tx_date, f.tx_date) <= 3).sort((a, b) => daysApart(a.tx_date, f.tx_date) - daysApart(b.tx_date, f.tx_date));
    if (!same.length) continue;
    used.add(same[0].id);
    const sameDay = daysApart(same[0].tx_date, f.tx_date) < 1;
    suggestions.push({
      feedId: f.id,
      bookIds: [same[0].id],
      rule: 'AMOUNT_DATE',
      confidence: sameDay && same.length === 1 ? 'HIGH' : 'MEDIUM',
      fee: 0,
      reason: same.length > 1 ? `Same amount, nearest of ${same.length} entries` : sameDay ? 'Same amount, same day' : 'Same amount, within 3 days',
    });
  }
  // Pass 3: several entries adding up to one statement line (receipts deposited together).
  for (const f of open()) {
    const pool = books.filter((b) => free(b) && daysApart(b.tx_date, f.tx_date) <= 3).map((b) => ({ id: b.id, amt: amt(b) }));
    const ids = subsetSum(amt(f), pool);
    if (!ids) continue;
    ids.forEach((id) => used.add(id));
    suggestions.push({ feedId: f.id, bookIds: ids, rule: 'GROUPED', confidence: 'MEDIUM', fee: 0, reason: `${ids.length} entries add up to this amount` });
  }
  // Pass 4: a deposit the bank paid less a small fee (card or wallet settlement): fee up to 3% and $20.
  for (const f of open()) {
    const a = amt(f);
    if (a <= 0) continue;
    const hit = books
      .filter((b) => free(b) && amt(b) > a && daysApart(b.tx_date, f.tx_date) <= 5)
      .map((b) => ({ b, fee: r2(amt(b) - a) }))
      .filter(({ b, fee }) => fee <= Math.min(20, amt(b) * 0.03))
      .sort((x, y) => x.fee - y.fee)[0];
    if (!hit) continue;
    used.add(hit.b.id);
    suggestions.push({ feedId: f.id, bookIds: [hit.b.id], rule: 'WITH_FEE', confidence: 'MEDIUM', fee: hit.fee, reason: `Deposit of ${amt(hit.b).toFixed(2)} less a ${hit.fee.toFixed(2)} bank fee` });
  }
  const suggested = new Set(suggestions.map((s) => s.feedId));
  return { suggestions, unmatched: feeds.filter((f) => !suggested.has(f.id)), candidates: books };
}

/** What a line with no match probably is, from its words: the account to record it to. */
export function guessAccountFor(description: string, amount: number): { code: string; label: string } | null {
  const d = description.toLowerCase();
  if (/fee|charge|commission|service|ថ្លៃសេវា|កម្រៃ/.test(d)) return { code: '6810', label: 'Bank charges' };
  if (/interest|ការប្រាក់/.test(d)) return amount > 0 ? { code: '4910', label: 'Bank interest income' } : { code: '6820', label: 'Interest expense' };
  return null;
}

async function bankAccountOf(companyId: string, bankAccountId: string) {
  const rows = await prisma.$queryRawUnsafe<{ id: string; ledger_account_id: string; currency: string; name: string }[]>(
    `SELECT id, ledger_account_id, currency, name FROM bank_accounts WHERE id = $1::uuid AND company_id = $2::uuid AND is_active`,
    bankAccountId,
    companyId,
  );
  if (!rows[0]) throw new HttpError(404, 'Bank account not found');
  return rows[0];
}

/** Posts a book entry for money the bank moved (a fee, interest, a payment not recorded yet) and its register row. */
async function postBankLine(
  companyId: string,
  actor: BankingActor,
  account: { id: string; ledger_account_id: string; currency: string },
  p: { amount: number; accountCode: string; date: Date; description: string; reference: string | null; idempotencyKey: string },
) {
  const amount = r2(p.amount);
  const je = await postJournalEntry({
    companyId,
    journalCode: 'BNK',
    entryDate: p.date,
    description: p.description.slice(0, 300),
    reference: p.reference ?? undefined,
    sourceType: 'BANK_STATEMENT_ENTRY',
    sourceId: account.id,
    idempotencyKey: p.idempotencyKey,
    currency: account.currency,
    actorId: actor.id,
    actorName: actor.name,
    lines:
      amount > 0
        ? [
            { accountId: account.ledger_account_id, debit: amount, credit: 0, description: p.description.slice(0, 200) },
            { accountCode: p.accountCode, debit: 0, credit: amount, description: p.description.slice(0, 200) },
          ]
        : [
            { accountCode: p.accountCode, debit: -amount, credit: 0, description: p.description.slice(0, 200) },
            { accountId: account.ledger_account_id, debit: 0, credit: -amount, description: p.description.slice(0, 200) },
          ],
  });
  const id = crypto.randomUUID();
  await prisma.$executeRawUnsafe(
    `INSERT INTO bank_transactions
       (id, company_id, bank_account_id, tx_date, description, reference, amount, status, matched_journal_entry_id, matched_at,
        matched_by_name, tx_type, source_module, currency, original_amount)
     VALUES ($1::uuid, $2::uuid, $3::uuid, $4::timestamptz, $5, $6, $7::numeric, 'MATCHED', $8::uuid, NOW(), $9, 'STATEMENT_ENTRY', 'BANK_STATEMENT_ENTRY', $10, $7::numeric)
     ON CONFLICT DO NOTHING`,
    id,
    companyId,
    account.id,
    p.date,
    p.description.slice(0, 500),
    p.reference,
    amount,
    je.id,
    actor.name,
    account.currency,
  );
  return id;
}

/**
 * Confirms a match: the statement line is these book entries. With `fee`, the bank's fee is booked (Dr 6810 Bank
 * charges, Cr Bank) and joins the match, so the line and the entries add up exactly.
 */
export async function acceptFeedMatch(companyId: string, actor: BankingActor, input: { feedId: string; bookIds: string[]; fee?: number; rule?: string }) {
  const feed = (
    await prisma.$queryRawUnsafe<{ id: string; bank_account_id: string; amount: string; tx_date: Date; description: string; reference: string | null; status: string }[]>(
      `SELECT id, bank_account_id, amount::text, tx_date, description, reference, status FROM bank_transactions
        WHERE id = $1::uuid AND company_id = $2::uuid AND tx_type = 'BANK_FEED'`,
      input.feedId,
      companyId,
    )
  )[0];
  if (!feed) throw new HttpError(404, 'Statement line not found');
  if (feed.status !== 'UNMATCHED') throw new HttpError(409, 'This statement line is already matched');
  const ids = [...new Set(input.bookIds)];
  if (!ids.length) throw new HttpError(422, 'Choose the book entries this line is');
  const books = await prisma.$queryRawUnsafe<{ id: string; amount: string; reconciled: boolean; taken: boolean }[]>(
    `SELECT bt.id, bt.amount::text, bt.reconciled, EXISTS (SELECT 1 FROM banking_feed_matches m WHERE m.book_tx_id = bt.id) AS taken
       FROM bank_transactions bt
      WHERE bt.company_id = $1::uuid AND bt.bank_account_id = $2::uuid AND bt.id = ANY($3::uuid[]) AND bt.tx_type <> 'BANK_FEED'`,
    companyId,
    feed.bank_account_id,
    ids,
  );
  if (books.length !== ids.length) throw new HttpError(422, 'Some entries are not in this bank account');
  if (books.some((b) => b.taken)) throw new HttpError(409, 'An entry is already matched to another statement line');
  const fee = r2(Math.max(0, input.fee ?? 0));
  const total = r2(books.reduce((s, b) => s + Number(b.amount), 0) - fee);
  if (Math.abs(total - r2(Number(feed.amount))) > 0.005) {
    throw new HttpError(422, `These entries come to ${total.toFixed(2)}, the statement line is ${Number(feed.amount).toFixed(2)}.`);
  }
  const all = [...ids];
  if (fee > 0) {
    const account = await bankAccountOf(companyId, feed.bank_account_id);
    all.push(
      await postBankLine(companyId, actor, account, {
        amount: -fee,
        accountCode: '6810',
        date: feed.tx_date,
        description: `Bank fee — ${feed.description}`,
        reference: feed.reference,
        idempotencyKey: `statement-fee-${feed.id}`,
      }),
    );
  }
  await prisma.$transaction(async (tx) => {
    for (const bookId of all) {
      await tx.$executeRawUnsafe(
        `INSERT INTO banking_feed_matches (company_id, feed_tx_id, book_tx_id, match_rule, matched_by_name) VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5)`,
        companyId,
        feed.id,
        bookId,
        (input.rule ?? 'MANUAL').slice(0, 20),
        actor.name,
      );
    }
    await tx.$executeRawUnsafe(
      `UPDATE bank_transactions SET status = 'MATCHED', matched_at = NOW(), matched_by_name = $3 WHERE id = $1::uuid AND company_id = $2::uuid`,
      feed.id,
      companyId,
      actor.name,
    );
  });
  return { matched: all.length };
}

/** Undo a match that was wrong (not after the line was reconciled). A fee booked with it stays; reverse it if needed. */
export async function unmatchFeedLine(companyId: string, feedId: string) {
  const r = await prisma.$queryRawUnsafe<{ reconciled: boolean }[]>(
    `SELECT reconciled FROM bank_transactions WHERE id = $1::uuid AND company_id = $2::uuid AND tx_type = 'BANK_FEED'`,
    feedId,
    companyId,
  );
  if (!r[0]) throw new HttpError(404, 'Statement line not found');
  if (r[0].reconciled) throw new HttpError(409, 'This line is already reconciled');
  await prisma.$transaction([
    prisma.$executeRawUnsafe(`DELETE FROM banking_feed_matches WHERE company_id = $1::uuid AND feed_tx_id = $2::uuid`, companyId, feedId),
    prisma.$executeRawUnsafe(`UPDATE bank_transactions SET status = 'UNMATCHED', matched_at = NULL, matched_by_name = NULL WHERE id = $1::uuid`, feedId),
  ]);
  return { unmatched: true };
}

/** A line the books do not have yet (a fee, interest…): books it to the chosen account and matches it. */
export async function recordFeedLine(companyId: string, actor: BankingActor, input: { feedId: string; accountCode: string; memo?: string | null }) {
  const feed = (
    await prisma.$queryRawUnsafe<{ id: string; bank_account_id: string; amount: string; tx_date: Date; description: string; reference: string | null; status: string }[]>(
      `SELECT id, bank_account_id, amount::text, tx_date, description, reference, status FROM bank_transactions
        WHERE id = $1::uuid AND company_id = $2::uuid AND tx_type = 'BANK_FEED'`,
      input.feedId,
      companyId,
    )
  )[0];
  if (!feed) throw new HttpError(404, 'Statement line not found');
  if (feed.status !== 'UNMATCHED') throw new HttpError(409, 'This statement line is already matched');
  const code = input.accountCode.trim();
  const coa = await prisma.chartOfAccount.findUnique({ where: { companyId_code: { companyId, code } } });
  if (!coa) throw new HttpError(422, `Account ${code} is not in the chart of accounts`);
  const account = await bankAccountOf(companyId, feed.bank_account_id);
  if (coa.id === account.ledger_account_id) throw new HttpError(422, 'Choose the other side of this money, not the bank account itself');
  const bookId = await postBankLine(companyId, actor, account, {
    amount: Number(feed.amount),
    accountCode: code,
    date: feed.tx_date,
    description: input.memo?.trim() || feed.description,
    reference: feed.reference,
    idempotencyKey: `statement-line-${feed.id}`,
  });
  return acceptFeedMatch(companyId, actor, { feedId: feed.id, bookIds: [bookId], rule: 'RECORDED' });
}

/** Reconcile: the entries the statement confirmed (to tick), and the bank's last printed balance. */
export async function statementForReconcile(companyId: string, bankAccountId: string) {
  const [matched, last] = await Promise.all([
    prisma.$queryRawUnsafe<{ book_tx_id: string }[]>(
      `SELECT m.book_tx_id FROM banking_feed_matches m
         JOIN bank_transactions b ON b.id = m.book_tx_id
        WHERE m.company_id = $1::uuid AND b.bank_account_id = $2::uuid AND NOT b.reconciled`,
      companyId,
      bankAccountId,
    ),
    prisma.$queryRawUnsafe<{ statement_balance: string | null; tx_date: Date }[]>(
      `SELECT statement_balance::text, tx_date FROM bank_transactions
        WHERE company_id = $1::uuid AND bank_account_id = $2::uuid AND tx_type = 'BANK_FEED' AND statement_balance IS NOT NULL
        ORDER BY tx_date DESC, created_at DESC LIMIT 1`,
      companyId,
      bankAccountId,
    ),
  ]);
  return {
    matchedEntryIds: matched.map((m) => m.book_tx_id),
    statementEndingBalance: last[0]?.statement_balance != null ? Number(last[0].statement_balance) : null,
    statementDate: last[0] ? last[0].tx_date.toISOString().slice(0, 10) : null,
  };
}
