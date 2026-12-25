import type { FixedAsset, MemorizedTransaction, Prisma } from '@prisma/client';
import { prisma, HttpError, logger } from './core';
import { ensureWorkspaceAccountingSetup, postJournalEntry } from './accountingEngine';

/**
 * QuickBooks-style Lists that AutoBooks did not have: the Fixed Asset Item List (with automatic monthly
 * depreciation), the Memorized Transaction List, Billing Rate Levels and the Customer & Vendor Profile Lists,
 * plus the setup checklist that follows QuickBooks' setup order.
 */

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const dec = (v: Prisma.Decimal | number | string | null | undefined) => Number(v ?? 0);
export interface ListsActor {
  id: string | null;
  name: string;
}

// ───────────────────────── Accounts the lists post to ─────────────────────────

const LIST_ACCOUNTS = [
  { code: '1690', name: 'Accumulated Depreciation', nameKm: 'រំលោះបង្គរ', accountType: 'ASSET', subType: 'ACCUM_DEPRECIATION', normalBalance: 'CREDIT' },
  { code: '6850', name: 'Depreciation Expense', nameKm: 'ចំណាយរំលោះ', accountType: 'EXPENSE', subType: 'OPEX', normalBalance: 'DEBIT' },
  { code: '4930', name: 'Gain on Disposal of Fixed Assets', nameKm: 'ចំណេញពីការលក់ទ្រព្យសកម្មថេរ', accountType: 'REVENUE', subType: 'GENERAL', normalBalance: 'CREDIT' },
  { code: '6840', name: 'Loss on Disposal of Fixed Assets', nameKm: 'ខាតពីការលក់ទ្រព្យសកម្មថេរ', accountType: 'EXPENSE', subType: 'OPEX', normalBalance: 'DEBIT' },
];
export async function ensureListAccounts(companyId: string) {
  await ensureWorkspaceAccountingSetup(companyId);
  await prisma.chartOfAccount.createMany({ data: LIST_ACCOUNTS.map((a) => ({ companyId, ...a, isSystem: true })), skipDuplicates: true });
}

// ───────────────────────── Months ─────────────────────────

const monthKey = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
const monthStart = (key: string) => new Date(`${key}-01T00:00:00Z`);
const nextMonth = (key: string) => {
  const d = monthStart(key);
  d.setUTCMonth(d.getUTCMonth() + 1);
  return monthKey(d);
};
const monthEnd = (key: string) => {
  const d = monthStart(nextMonth(key));
  d.setUTCDate(0);
  d.setUTCHours(12, 0, 0, 0);
  return d;
};
/** The last month that has ended (depreciation for it can be posted). */
const lastCompletedMonth = () => {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return monthKey(d);
};

// ───────────────────────── Fixed assets ─────────────────────────

export const ASSET_CATEGORIES = ['EQUIPMENT', 'COMPUTER', 'FURNITURE', 'VEHICLE', 'BUILDING', 'OTHER'] as const;

/** Straight-line: (cost − salvage) / useful life each month; the last month takes what is left (rounding). */
export function monthlyDepreciation(a: Pick<FixedAsset, 'cost' | 'salvageValue' | 'usefulLifeMonths'>) {
  const base = Math.max(0, dec(a.cost) - dec(a.salvageValue));
  return a.usefulLifeMonths > 0 ? r2(base / a.usefulLifeMonths) : 0;
}
const depreciableOf = (a: Pick<FixedAsset, 'cost' | 'salvageValue'>) => r2(Math.max(0, dec(a.cost) - dec(a.salvageValue)));

/** What one month should take for this asset, or 0 (not started, fully depreciated, disposed before the month). */
function amountFor(a: FixedAsset, key: string, accumulated: number) {
  if (a.status === 'DISPOSED' && a.disposedAt && monthKey(a.disposedAt) <= key) return 0;
  if (monthKey(a.depreciationStart) > key) return 0;
  const left = r2(depreciableOf(a) - accumulated);
  if (left <= 0) return 0;
  return r2(Math.min(left, monthlyDepreciation(a)));
}

export async function listFixedAssets(companyId: string) {
  await ensureListAccounts(companyId);
  const assets = await prisma.fixedAsset.findMany({ where: { companyId }, orderBy: [{ status: 'asc' }, { assetNumber: 'asc' }] });
  return assets.map((a) => {
    const accumulated = dec(a.accumulatedDepreciation);
    return {
      ...a,
      cost: dec(a.cost),
      salvageValue: dec(a.salvageValue),
      accumulatedDepreciation: accumulated,
      disposalAmount: a.disposalAmount === null ? null : dec(a.disposalAmount),
      bookValue: r2(dec(a.cost) - accumulated),
      monthlyDepreciation: monthlyDepreciation(a),
      monthsLeft: Math.max(0, Math.ceil((depreciableOf(a) - accumulated) / Math.max(0.01, monthlyDepreciation(a)))),
    };
  });
}

async function nextAssetNumber(companyId: string) {
  const last = await prisma.fixedAsset.findMany({ where: { companyId }, select: { assetNumber: true } });
  const n = last.map((x) => Number(x.assetNumber.replace(/\D/g, ''))).filter(Number.isFinite);
  return `FA-${String((n.length ? Math.max(...n) : 0) + 1).padStart(4, '0')}`;
}

export interface FixedAssetInput {
  name: string;
  nameKm?: string | null;
  category?: string;
  serialNumber?: string | null;
  location?: string | null;
  description?: string | null;
  purchaseDate: string;
  cost: number;
  salvageValue?: number;
  usefulLifeMonths: number;
  /** YYYY-MM; default: the month after purchase. */
  depreciationStartMonth?: string | null;
  assetAccountCode?: string;
  supplierBillId?: string | null;
}

/**
 * Adds an asset to the register. The purchase is recorded where money moves (Enter Bills / Write Checks to 1600):
 * the register only tracks the asset and posts its depreciation, so the cost is never booked twice.
 */
export async function createFixedAsset(companyId: string, actor: ListsActor, input: FixedAssetInput) {
  await ensureListAccounts(companyId);
  const purchase = new Date(`${input.purchaseDate.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(purchase.getTime())) throw new HttpError(422, 'Purchase date is not a date');
  const cost = r2(input.cost);
  const salvage = r2(input.salvageValue ?? 0);
  if (cost <= 0) throw new HttpError(422, 'Cost must be more than 0');
  if (salvage < 0 || salvage >= cost) throw new HttpError(422, 'Salvage value must be less than the cost');
  if (!Number.isInteger(input.usefulLifeMonths) || input.usefulLifeMonths < 1 || input.usefulLifeMonths > 600) {
    throw new HttpError(422, 'Useful life is 1 to 600 months');
  }
  const startKey = input.depreciationStartMonth?.match(/^\d{4}-\d{2}$/) ? input.depreciationStartMonth : nextMonth(monthKey(purchase));
  const assetAccountCode = input.assetAccountCode?.trim() || '1600';
  const coa = await prisma.chartOfAccount.findUnique({ where: { companyId_code: { companyId, code: assetAccountCode } } });
  if (!coa || coa.accountType !== 'ASSET') throw new HttpError(422, `Asset account ${assetAccountCode} is not an asset account in the chart of accounts`);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await prisma.fixedAsset.create({
        data: {
          companyId,
          assetNumber: await nextAssetNumber(companyId),
          name: input.name.trim(),
          nameKm: input.nameKm?.trim() || null,
          category: (ASSET_CATEGORIES as readonly string[]).includes(input.category ?? '') ? input.category! : 'EQUIPMENT',
          serialNumber: input.serialNumber?.trim() || null,
          location: input.location?.trim() || null,
          description: input.description?.trim() || null,
          purchaseDate: purchase,
          cost,
          salvageValue: salvage,
          usefulLifeMonths: input.usefulLifeMonths,
          depreciationStart: monthStart(startKey),
          assetAccountCode,
          supplierBillId: input.supplierBillId ?? null,
          createdByName: actor.name,
        },
      });
    } catch (e) {
      if ((e as { code?: string }).code !== 'P2002') throw e; // two at once took the same number: next one
    }
  }
  throw new HttpError(409, 'Could not number the asset; please try again');
}

/** Details may change; cost, life and start only while no depreciation has been posted. */
export async function updateFixedAsset(companyId: string, id: string, input: Partial<FixedAssetInput>) {
  const a = await prisma.fixedAsset.findFirst({ where: { id, companyId } });
  if (!a) throw new HttpError(404, 'Asset not found');
  const posted = dec(a.accumulatedDepreciation) > 0;
  if (posted && (input.cost !== undefined || input.salvageValue !== undefined || input.usefulLifeMonths !== undefined || input.depreciationStartMonth !== undefined || input.purchaseDate !== undefined)) {
    throw new HttpError(409, 'Depreciation has been posted for this asset: cost, life and dates can no longer change');
  }
  return prisma.fixedAsset.update({
    where: { id },
    data: {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.nameKm !== undefined ? { nameKm: input.nameKm?.trim() || null } : {}),
      ...(input.category !== undefined && (ASSET_CATEGORIES as readonly string[]).includes(input.category) ? { category: input.category } : {}),
      ...(input.serialNumber !== undefined ? { serialNumber: input.serialNumber?.trim() || null } : {}),
      ...(input.location !== undefined ? { location: input.location?.trim() || null } : {}),
      ...(input.description !== undefined ? { description: input.description?.trim() || null } : {}),
      ...(!posted && input.cost !== undefined ? { cost: r2(input.cost) } : {}),
      ...(!posted && input.salvageValue !== undefined ? { salvageValue: r2(input.salvageValue) } : {}),
      ...(!posted && input.usefulLifeMonths !== undefined ? { usefulLifeMonths: input.usefulLifeMonths } : {}),
      ...(!posted && input.depreciationStartMonth?.match(/^\d{4}-\d{2}$/) ? { depreciationStart: monthStart(input.depreciationStartMonth) } : {}),
    },
  });
}

/**
 * Posts depreciation month by month up to `throughMonth` (default: the last month that has ended): one journal
 * entry per month for all assets due (Dr Depreciation Expense / Cr Accumulated Depreciation). Each asset-month is
 * posted once. A closed month is skipped and reported (reopen it, or its amount is taken in the asset's last month).
 */
export async function runDepreciation(companyId: string, actor: ListsActor, throughMonth = lastCompletedMonth()) {
  await ensureListAccounts(companyId);
  const assets = await prisma.fixedAsset.findMany({ where: { companyId, status: { in: ['ACTIVE', 'DISPOSED'] } }, include: { depreciations: { select: { periodKey: true } } } });
  const posted: { month: string; amount: number; assets: number; entryNumber: string }[] = [];
  const skipped: { month: string; reason: string }[] = [];
  if (!assets.length) return { posted, skipped };
  const done = new Map(assets.map((a) => [a.id, new Set(a.depreciations.map((d) => d.periodKey))]));
  const accumulated = new Map(assets.map((a) => [a.id, dec(a.accumulatedDepreciation)]));
  let key = assets.map((a) => monthKey(a.depreciationStart)).sort()[0];
  for (let guard = 0; key <= throughMonth && guard < 720; guard++, key = nextMonth(key)) {
    const due = assets
      .filter((a) => !done.get(a.id)!.has(key))
      .map((a) => ({ a, amount: amountFor(a, key, accumulated.get(a.id)!) }))
      .filter((x) => x.amount > 0);
    if (!due.length) continue;
    const total = r2(due.reduce((s, x) => s + x.amount, 0));
    let je: { id: string; entryNumber: string };
    try {
      je = await postJournalEntry({
        companyId,
        journalCode: 'GJ',
        entryDate: monthEnd(key),
        description: `Depreciation ${key} (${due.length} asset${due.length > 1 ? 's' : ''})`,
        reference: `DEP-${key}`,
        sourceType: 'FIXED_ASSET_DEPRECIATION',
        sourceId: null,
        idempotencyKey: `fa-dep-${key}-${due.map((x) => x.a.id).sort().join('.').slice(0, 180)}`,
        actorId: actor.id,
        actorName: actor.name,
        lines: due.flatMap(({ a, amount }) => [
          { accountCode: a.expenseAccountCode, debit: amount, credit: 0, description: `Depreciation ${a.assetNumber} ${a.name}` },
          { accountCode: a.accumulatedAccountCode, debit: 0, credit: amount, description: `Depreciation ${a.assetNumber} ${a.name}` },
        ]),
      });
    } catch (e) {
      skipped.push({ month: key, reason: e instanceof Error ? e.message : String(e) });
      continue;
    }
    await prisma.$transaction(async (tx) => {
      for (const { a, amount } of due) {
        const created = await tx.fixedAssetDepreciation.createMany({ data: [{ companyId, assetId: a.id, periodKey: key, amount, journalEntryId: je.id }], skipDuplicates: true });
        if (!created.count) continue;
        const acc = r2(accumulated.get(a.id)! + amount);
        accumulated.set(a.id, acc);
        await tx.fixedAsset.update({
          where: { id: a.id },
          data: {
            accumulatedDepreciation: acc,
            lastDepreciatedPeriod: key,
            ...(a.status === 'ACTIVE' && acc >= depreciableOf(a) - 0.005 ? { status: 'FULLY_DEPRECIATED' } : {}),
          },
        });
      }
    });
    for (const { a } of due) done.get(a.id)!.add(key);
    posted.push({ month: key, amount: total, assets: due.length, entryNumber: je.entryNumber });
  }
  return { posted, skipped };
}

/**
 * Sold or thrown away: removes cost and accumulated depreciation; the money received (if any) into the chosen cash or
 * bank account; the difference is a gain (4930) or loss (6840). Post depreciation up to the month before first.
 */
export async function disposeFixedAsset(companyId: string, actor: ListsActor, id: string, input: { date: string; saleAmount?: number; moneyAccountCode?: string | null; note?: string | null }) {
  await ensureListAccounts(companyId);
  const a = await prisma.fixedAsset.findFirst({ where: { id, companyId } });
  if (!a) throw new HttpError(404, 'Asset not found');
  if (a.status === 'DISPOSED') throw new HttpError(409, 'This asset is already disposed');
  const date = new Date(`${input.date.slice(0, 10)}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) throw new HttpError(422, 'Disposal date is not a date');
  const sale = r2(input.saleAmount ?? 0);
  if (sale < 0) throw new HttpError(422, 'Sale amount cannot be negative');
  if (sale > 0 && !input.moneyAccountCode) throw new HttpError(422, 'Choose the cash or bank account the money went into');
  const cost = dec(a.cost);
  const acc = dec(a.accumulatedDepreciation);
  const result = r2(sale + acc - cost);
  const lines = [
    ...(acc > 0 ? [{ accountCode: a.accumulatedAccountCode, debit: acc, credit: 0, description: `Remove depreciation ${a.assetNumber}` }] : []),
    ...(sale > 0 ? [{ accountCode: input.moneyAccountCode!, debit: sale, credit: 0, description: `Sale of ${a.assetNumber} ${a.name}` }] : []),
    { accountCode: a.assetAccountCode, debit: 0, credit: cost, description: `Remove cost ${a.assetNumber} ${a.name}` },
    ...(result > 0 ? [{ accountCode: '4930', debit: 0, credit: result, description: `Gain on disposal ${a.assetNumber}` }] : []),
    ...(result < 0 ? [{ accountCode: '6840', debit: -result, credit: 0, description: `Loss on disposal ${a.assetNumber}` }] : []),
  ];
  const je = await postJournalEntry({
    companyId,
    journalCode: 'GJ',
    entryDate: date,
    description: `Disposal of ${a.assetNumber} ${a.name}${input.note ? ` — ${input.note}` : ''}`,
    reference: a.assetNumber,
    sourceType: 'FIXED_ASSET_DISPOSAL',
    sourceId: a.id,
    idempotencyKey: `fa-dispose-${a.id}`,
    actorId: actor.id,
    actorName: actor.name,
    lines,
  });
  return prisma.fixedAsset.update({ where: { id }, data: { status: 'DISPOSED', disposedAt: date, disposalAmount: sale, disposalJournalEntryId: je.id } });
}

// ───────────────────────── Memorized transactions ─────────────────────────

export const FREQUENCIES = ['WEEKLY', 'MONTHLY', 'QUARTERLY', 'YEARLY'] as const;
export interface MemorizedLine {
  accountCode: string;
  debit: number;
  credit: number;
  description?: string | null;
}
export function advance(date: Date, frequency: string) {
  const d = new Date(date);
  if (frequency === 'WEEKLY') d.setUTCDate(d.getUTCDate() + 7);
  else {
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + (frequency === 'YEARLY' ? 12 : frequency === 'QUARTERLY' ? 3 : 1));
    // The 31st in a 30-day month is the month's last day.
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last));
  }
  return d;
}

async function checkLines(companyId: string, lines: MemorizedLine[]) {
  const clean = lines
    .map((l) => ({ accountCode: String(l.accountCode ?? '').trim(), debit: r2(l.debit), credit: r2(l.credit), description: l.description?.trim() || null }))
    .filter((l) => l.accountCode && (l.debit > 0 || l.credit > 0));
  if (clean.length < 2) throw new HttpError(422, 'A journal entry needs at least two lines (debit and credit)');
  if (clean.some((l) => l.debit > 0 && l.credit > 0)) throw new HttpError(422, 'A line is a debit or a credit, not both');
  const dr = r2(clean.reduce((s, l) => s + l.debit, 0));
  const cr = r2(clean.reduce((s, l) => s + l.credit, 0));
  if (Math.abs(dr - cr) > 0.005) throw new HttpError(422, `Debits (${dr.toFixed(2)}) and credits (${cr.toFixed(2)}) must be equal`);
  const codes = [...new Set(clean.map((l) => l.accountCode))];
  const found = await prisma.chartOfAccount.findMany({ where: { companyId, code: { in: codes } }, select: { code: true } });
  const missing = codes.filter((c) => !found.some((f) => f.code === c));
  if (missing.length) throw new HttpError(422, `Not in the chart of accounts: ${missing.join(', ')}`);
  return clean;
}

export interface MemorizedInput {
  name: string;
  groupName?: string | null;
  description?: string | null;
  reference?: string | null;
  currency?: string;
  lines?: MemorizedLine[];
  /** Copy the lines of an existing journal entry ("Memorize" it). */
  fromJournalEntryId?: string | null;
  frequency: string;
  nextDate: string;
  endDate?: string | null;
  remaining?: number | null;
  mode: string;
}

export async function createMemorized(companyId: string, actor: ListsActor, input: MemorizedInput) {
  let lines = input.lines ?? [];
  let description = input.description ?? null;
  if (input.fromJournalEntryId) {
    const je = await prisma.journalEntry.findFirst({ where: { id: input.fromJournalEntryId, companyId }, include: { lines: { include: { account: { select: { code: true } } }, orderBy: { lineNo: 'asc' } } } });
    if (!je) throw new HttpError(404, 'Journal entry not found');
    lines = je.lines.map((l) => ({ accountCode: l.account.code, debit: dec(l.debit), credit: dec(l.credit), description: l.description }));
    description = description ?? je.description;
  }
  const clean = await checkLines(companyId, lines);
  const next = new Date(`${input.nextDate.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(next.getTime())) throw new HttpError(422, 'Next date is not a date');
  return prisma.memorizedTransaction.create({
    data: {
      companyId,
      name: input.name.trim(),
      groupName: input.groupName?.trim() || null,
      description: description?.trim() || null,
      reference: input.reference?.trim() || null,
      currency: input.currency ?? 'USD',
      lines: clean as unknown as Prisma.InputJsonValue,
      frequency: (FREQUENCIES as readonly string[]).includes(input.frequency) ? input.frequency : 'MONTHLY',
      nextDate: next,
      endDate: input.endDate ? new Date(`${input.endDate.slice(0, 10)}T00:00:00Z`) : null,
      remaining: input.remaining ?? null,
      mode: ['AUTOMATIC', 'REMIND', 'NEVER'].includes(input.mode) ? input.mode : 'REMIND',
      createdByName: actor.name,
    },
  });
}

export async function updateMemorized(companyId: string, id: string, input: Partial<MemorizedInput> & { active?: boolean }) {
  const m = await prisma.memorizedTransaction.findFirst({ where: { id, companyId } });
  if (!m) throw new HttpError(404, 'Memorized transaction not found');
  return prisma.memorizedTransaction.update({
    where: { id },
    data: {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.groupName !== undefined ? { groupName: input.groupName?.trim() || null } : {}),
      ...(input.description !== undefined ? { description: input.description?.trim() || null } : {}),
      ...(input.reference !== undefined ? { reference: input.reference?.trim() || null } : {}),
      ...(input.lines ? { lines: (await checkLines(companyId, input.lines)) as unknown as Prisma.InputJsonValue } : {}),
      ...(input.frequency && (FREQUENCIES as readonly string[]).includes(input.frequency) ? { frequency: input.frequency } : {}),
      ...(input.nextDate ? { nextDate: new Date(`${input.nextDate.slice(0, 10)}T00:00:00Z`) } : {}),
      ...(input.endDate !== undefined ? { endDate: input.endDate ? new Date(`${input.endDate.slice(0, 10)}T00:00:00Z`) : null } : {}),
      ...(input.remaining !== undefined ? { remaining: input.remaining } : {}),
      ...(input.mode && ['AUTOMATIC', 'REMIND', 'NEVER'].includes(input.mode) ? { mode: input.mode } : {}),
      ...(input.active !== undefined ? { active: input.active } : {}),
    },
  });
}

const isDue = (m: MemorizedTransaction, now = new Date()) =>
  m.active && m.nextDate <= now && (m.remaining === null || m.remaining > 0) && (!m.endDate || m.nextDate <= m.endDate);

/** Posts one occurrence (its date = the due date) and moves the schedule on. Safe to call twice: the same date posts once. */
export async function enterMemorized(companyId: string, actor: ListsActor, id: string) {
  const m = await prisma.memorizedTransaction.findFirst({ where: { id, companyId } });
  if (!m) throw new HttpError(404, 'Memorized transaction not found');
  if (!m.active) throw new HttpError(409, 'This memorized transaction is switched off');
  if (m.remaining !== null && m.remaining <= 0) throw new HttpError(409, 'All the planned times have been entered');
  const due = m.nextDate;
  try {
    const je = await postJournalEntry({
      companyId,
      journalCode: 'GJ',
      entryDate: due,
      description: m.description || m.name,
      reference: m.reference,
      sourceType: 'MEMORIZED_TRANSACTION',
      sourceId: m.id,
      idempotencyKey: `memorized-${m.id}-${due.toISOString().slice(0, 10)}`,
      currency: m.currency,
      actorId: actor.id,
      actorName: actor.name,
      lines: (m.lines as unknown as MemorizedLine[]).map((l) => ({ accountCode: l.accountCode, debit: l.debit, credit: l.credit, description: l.description ?? m.name })),
    });
    // Moved on only if still at that date (two runs at once advance it once).
    await prisma.memorizedTransaction.updateMany({
      where: { id: m.id, nextDate: due },
      data: { nextDate: advance(due, m.frequency), lastPostedAt: new Date(), lastJournalEntryId: je.id, lastError: null, ...(m.remaining !== null ? { remaining: m.remaining - 1 } : {}) },
    });
    return { journalEntryId: je.id, entryNumber: je.entryNumber, date: due.toISOString().slice(0, 10) };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await prisma.memorizedTransaction.update({ where: { id: m.id }, data: { lastError: msg.slice(0, 300) } });
    throw e;
  }
}

export async function listMemorized(companyId: string) {
  const [items, bills] = await Promise.all([
    prisma.memorizedTransaction.findMany({ where: { companyId }, orderBy: [{ groupName: 'asc' }, { name: 'asc' }] }),
    // Recurring supplier bills are memorized too (set on Enter Bills): shown here, managed there.
    prisma.supplierBill.findMany({ where: { companyId, isRecurring: true, status: { not: 'VOIDED' } }, select: { id: true, billNumber: true, supplierName: true, totalAmount: true, recurringFreq: true, billDate: true }, orderBy: { billDate: 'desc' }, take: 50 }),
  ]);
  const now = new Date();
  return {
    items: items.map((m) => ({ ...m, due: isDue(m, now), amount: r2((m.lines as unknown as MemorizedLine[]).reduce((s, l) => s + (l.debit || 0), 0)) })),
    recurringBills: bills.map((b) => ({ ...b, totalAmount: dec(b.totalAmount) })),
  };
}

/** Background: posts AUTOMATIC ones that are due (each date once), catching up missed dates up to 12 per run. */
export async function runDueMemorized() {
  const due = await prisma.memorizedTransaction.findMany({ where: { active: true, mode: 'AUTOMATIC', nextDate: { lte: new Date() } }, take: 200 });
  let posted = 0;
  for (const m of due) {
    for (let i = 0; i < 12; i++) {
      const fresh = await prisma.memorizedTransaction.findUnique({ where: { id: m.id } });
      if (!fresh || !isDue(fresh)) break;
      try {
        await enterMemorized(fresh.companyId, { id: null, name: 'AutoBooks (memorized)' }, fresh.id);
        posted++;
      } catch (err) {
        logger.warn({ memorizedId: m.id, err: (err as Error).message }, '[lists] memorized transaction not posted');
        break;
      }
    }
  }
  return posted;
}

// ───────────────────────── Billing rate levels ─────────────────────────

export async function listBillingRates(companyId: string) {
  const rows = await prisma.billingRate.findMany({ where: { companyId }, orderBy: { name: 'asc' } });
  return rows.map((r) => ({ ...r, hourlyRate: dec(r.hourlyRate), workers: Array.isArray(r.workers) ? (r.workers as unknown[]).map(String) : [] }));
}

/** The hourly rate of the rate level this worker is in (null = none: the rate is typed on the time entry). */
export async function rateForWorker(companyId: string, worker: string) {
  const w = worker.trim().toLowerCase();
  if (!w) return null;
  const rates = await listBillingRates(companyId);
  const hit = rates.find((r) => r.active && r.workers.some((x) => x.trim().toLowerCase() === w));
  return hit ? { rateId: hit.id, name: hit.name, hourlyRate: hit.hourlyRate } : null;
}

/** People who can be on a rate level: active employees and active vendors (as their names appear on time entries). */
export async function billableWorkers(companyId: string) {
  const [emps, vendors] = await Promise.all([
    prisma.employee.findMany({ where: { companyId, status: { not: 'TERMINATED' } }, select: { firstName: true, lastName: true }, take: 500 }).catch(() => []),
    prisma.vendor.findMany({ where: { companyId, status: 'ACTIVE' }, select: { companyName: true }, take: 500 }),
  ]);
  return {
    employees: emps.map((e) => `${e.firstName} ${e.lastName}`.trim()).filter(Boolean),
    vendors: vendors.map((v) => v.companyName),
  };
}

// ───────────────────────── Customer & vendor profile lists ─────────────────────────

export const PROFILE_LISTS = ['CUSTOMER_TYPE', 'VENDOR_TYPE', 'PAYMENT_TERM', 'SHIP_VIA'] as const;
export type ProfileList = (typeof PROFILE_LISTS)[number];
const DEFAULT_PROFILE: Record<ProfileList, { code: string; name: string; nameKm: string; days?: number; isDefault?: boolean }[]> = {
  // The three types price rules used before (kept as codes so existing customers and rules still match).
  CUSTOMER_TYPE: [
    { code: 'RETAIL', name: 'Retail', nameKm: 'លក់រាយ', isDefault: true },
    { code: 'WHOLESALE', name: 'Wholesale', nameKm: 'លក់ដុំ' },
    { code: 'CORPORATE', name: 'Corporate', nameKm: 'ក្រុមហ៊ុន' },
  ],
  VENDOR_TYPE: [
    { code: 'SUPPLIER', name: 'Goods supplier', nameKm: 'អ្នកផ្គត់ផ្គង់ទំនិញ', isDefault: true },
    { code: 'SERVICE', name: 'Service provider', nameKm: 'អ្នកផ្តល់សេវា' },
    { code: 'UTILITY', name: 'Utility', nameKm: 'ទឹកភ្លើង អ៊ីនធឺណិត' },
    { code: 'LANDLORD', name: 'Landlord', nameKm: 'ម្ចាស់ផ្ទះជួល' },
    { code: 'GOVERNMENT', name: 'Tax & government', nameKm: 'ពន្ធ និងរដ្ឋ' },
  ],
  PAYMENT_TERM: [
    { code: 'DUE_ON_RECEIPT', name: 'Due on receipt', nameKm: 'បង់ភ្លាមៗ', days: 0, isDefault: true },
    { code: 'NET_7', name: 'Net 7', nameKm: 'ក្នុងរយៈពេល ៧ ថ្ងៃ', days: 7 },
    { code: 'NET_15', name: 'Net 15', nameKm: 'ក្នុងរយៈពេល ១៥ ថ្ងៃ', days: 15 },
    { code: 'NET_30', name: 'Net 30', nameKm: 'ក្នុងរយៈពេល ៣០ ថ្ងៃ', days: 30 },
  ],
  SHIP_VIA: [
    { code: 'PICKUP', name: 'Customer pickup', nameKm: 'អតិថិជនមកយក', isDefault: true },
    { code: 'OWN_DELIVERY', name: 'Own delivery', nameKm: 'ដឹកជញ្ជូនដោយខ្លួនឯង' },
    { code: 'COURIER', name: 'Courier / delivery company', nameKm: 'ក្រុមហ៊ុនដឹកជញ្ជូន' },
  ],
};

/** The list, seeded with the usual entries the first time it is opened. */
export async function profileList(companyId: string, listType: ProfileList) {
  if (!(await prisma.profileListItem.count({ where: { companyId, listType } }))) {
    await prisma.profileListItem.createMany({
      data: DEFAULT_PROFILE[listType].map((x, i) => ({ companyId, listType, code: x.code, name: x.name, nameKm: x.nameKm, days: x.days ?? null, isDefault: Boolean(x.isDefault), sortOrder: i })),
      skipDuplicates: true,
    });
  }
  return prisma.profileListItem.findMany({ where: { companyId, listType }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }] });
}

export const codeFrom = (name: string) =>
  name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 30) || `ITEM_${Date.now().toString(36).toUpperCase()}`;

export async function saveProfileItem(companyId: string, listType: ProfileList, input: { id?: string | null; name: string; nameKm?: string | null; days?: number | null; isDefault?: boolean; active?: boolean }) {
  await profileList(companyId, listType);
  if (listType === 'PAYMENT_TERM' && (input.days === undefined || input.days === null || input.days < 0 || input.days > 365)) {
    throw new HttpError(422, 'A payment term needs its number of days (0–365)');
  }
  const data = {
    name: input.name.trim(),
    nameKm: input.nameKm?.trim() || null,
    days: listType === 'PAYMENT_TERM' ? input.days ?? 0 : null,
    ...(input.active !== undefined ? { active: input.active } : {}),
    ...(input.isDefault !== undefined ? { isDefault: input.isDefault } : {}),
  };
  const saved = input.id
    ? await prisma.profileListItem.update({ where: { id: (await prisma.profileListItem.findFirstOrThrow({ where: { id: input.id, companyId, listType } })).id }, data })
    : await prisma.profileListItem.create({ data: { companyId, listType, code: codeFrom(input.name), sortOrder: 100, ...data } }).catch((e) => {
        if ((e as { code?: string }).code === 'P2002') throw new HttpError(409, `"${input.name}" is already in this list`);
        throw e;
      });
  if (input.isDefault) await prisma.profileListItem.updateMany({ where: { companyId, listType, id: { not: saved.id } }, data: { isDefault: false } });
  return saved;
}

/** The customer types this company uses (codes), for price rules and customers. */
export async function customerTypeCodes(companyId: string) {
  return (await profileList(companyId, 'CUSTOMER_TYPE')).filter((x) => x.active).map((x) => x.code);
}

// ───────────────────────── Setup checklist (QuickBooks setup order) ─────────────────────────

export async function listsOverview(companyId: string) {
  await ensureListAccounts(companyId);
  // The usual entries exist from the start (as in QuickBooks), so the checklist counts real lists.
  for (const l of PROFILE_LISTS) await profileList(companyId, l);
  const [coa, items, taxSetting, terms, types, assets, priceRules, rates, otherNames, templates, memorized, customers, vendors, employees] = await Promise.all([
    prisma.chartOfAccount.count({ where: { companyId, isActive: true } }),
    prisma.product.count({ where: { companyId, status: { not: 'ARCHIVED' } } }),
    prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT COUNT(*)::int AS n FROM accounting_settings WHERE company_id = $1::uuid`, companyId).then((r) => r[0]?.n ?? 0).catch(() => 0),
    prisma.profileListItem.count({ where: { companyId, listType: 'PAYMENT_TERM', active: true } }),
    prisma.profileListItem.count({ where: { companyId, listType: { in: ['CUSTOMER_TYPE', 'VENDOR_TYPE'] }, active: true } }),
    prisma.fixedAsset.count({ where: { companyId, status: { not: 'DISPOSED' } } }),
    prisma.priceRule.count({ where: { companyId, active: true } }).catch(() => 0),
    prisma.billingRate.count({ where: { companyId, active: true } }),
    prisma.$queryRawUnsafe<{ n: number }[]>(`SELECT COUNT(*)::int AS n FROM banking_other_names WHERE company_id = $1::uuid AND is_active`, companyId).then((r) => r[0]?.n ?? 0).catch(() => 0),
    prisma.documentTemplate.count({ where: { companyId } }).catch(() => 0),
    prisma.memorizedTransaction.count({ where: { companyId, active: true } }),
    prisma.customer.count({ where: { companyId } }),
    prisma.vendor.count({ where: { companyId } }),
    prisma.employee.count({ where: { companyId } }).catch(() => 0),
  ]);
  return { coa, items, taxSetting, terms, types, assets, priceRules, rates, otherNames, templates, memorized, customers, vendors, employees };
}

// ───────────────────────── Background ─────────────────────────

let timer: NodeJS.Timeout | null = null;
/** Memorized transactions every 15 minutes; depreciation for months that have ended, a few times a day. */
export function startListsScheduler() {
  if (timer || process.env.NODE_ENV === 'test' || process.env.LISTS_SCHEDULER === 'off') return;
  let ticks = 0;
  const tick = async () => {
    try {
      const n = await runDueMemorized();
      if (n) logger.info({ posted: n }, '[lists] memorized transactions posted');
      if (ticks++ % 24 === 0) {
        const companies = await prisma.fixedAsset.findMany({ where: { status: 'ACTIVE' }, distinct: ['companyId'], select: { companyId: true } });
        for (const { companyId } of companies) {
          const r = await runDepreciation(companyId, { id: null, name: 'AutoBooks (depreciation)' }).catch((err) => {
            logger.warn({ companyId, err: (err as Error).message }, '[lists] depreciation failed');
            return null;
          });
          if (r?.posted.length) logger.info({ companyId, months: r.posted.map((p) => p.month) }, '[lists] depreciation posted');
        }
      }
    } catch (err) {
      logger.warn({ err: (err as Error).message }, '[lists] scheduler tick failed');
    }
  };
  setTimeout(() => void tick(), 60_000).unref();
  timer = setInterval(() => void tick(), 15 * 60_000);
  timer.unref();
}
