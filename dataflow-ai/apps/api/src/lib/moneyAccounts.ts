import { prisma, HttpError } from './core';
import { BUILTIN_ACCOUNTS, getAccountMap } from './accountMap';

/**
 * The Cash / Bank accounts money can go into (a sale paid now) or come out of (a refund): the company's own
 * ASSET accounts with sub-type CASH or BANK, e.g. "10110 Cash On Hand", "10120 ACLEDA", "10130 ABA".
 */
export async function listMoneyAccounts(companyId: string) {
  const [rows, map] = await Promise.all([
    prisma.chartOfAccount.findMany({
      where: { companyId, isActive: true, accountType: 'ASSET', subType: { in: ['CASH', 'BANK'] } },
      orderBy: { code: 'asc' },
      select: { id: true, code: true, name: true, nameKm: true, nameZh: true, subType: true, parentId: true },
    }),
    getAccountMap(companyId),
  ]);
  const builtIn = new Set(BUILTIN_ACCOUNTS.map((b) => b.code));
  const parents = new Set(rows.map((r) => r.parentId).filter(Boolean));
  // A built-in account the company has mapped to its own is hidden (its postings go to the mapped one); a heading
  // account (one with sub-accounts, like "10100 Bank") is not picked directly.
  const accounts = rows
    .filter((r) => !(builtIn.has(r.code) && map[r.code]) && !parents.has(r.id))
    .map(({ id: _i, parentId: _p, ...r }) => r);
  const resolve = (code: string) => map[code] ?? code;
  return { accounts, defaults: { CASH: resolve('1010'), BANK: resolve('1020') } };
}

/** The account a payment / refund posts to: the chosen one (checked), else the general cash or bank account. */
export async function moneyAccountFor(companyId: string, method: string, chosen?: string | null): Promise<string | null> {
  if (!chosen) return null;
  const a = await prisma.chartOfAccount.findFirst({
    where: { companyId, code: chosen },
    select: { code: true, name: true, accountType: true, subType: true, isActive: true },
  });
  if (!a) throw new HttpError(400, `Account ${chosen} is not in the Chart of Accounts.`);
  if (!a.isActive) throw new HttpError(400, `Account ${a.code} ${a.name} is switched off.`);
  if (a.accountType !== 'ASSET' || !['CASH', 'BANK'].includes(a.subType)) {
    throw new HttpError(400, `${a.code} ${a.name} is not a cash or bank account.`);
  }
  if (method === 'CASH' && a.subType !== 'CASH') throw new HttpError(400, `Cash goes into a cash account, not ${a.code} ${a.name}.`);
  return a.code;
}

export const defaultMoneyCode = (method: string) => (method === 'CASH' ? '1010' : '1020');

/** Invoice payment-method labels ("Bakong KHQR", "Bank Transfer", "Cash" …) → the sale-order payment method. */
export function paymentMethodFromLabel(label: string | null | undefined): 'CASH' | 'BANK_TRANSFER' | 'KHQR' | 'CARD' {
  const s = (label ?? '').toUpperCase();
  if (s.includes('KHQR') || s.includes('BAKONG')) return 'KHQR';
  if (s.includes('CASH')) return 'CASH';
  if (s.includes('CARD') || s.includes('VISA') || s.includes('MASTER')) return 'CARD';
  return s ? 'BANK_TRANSFER' : 'CASH';
}
