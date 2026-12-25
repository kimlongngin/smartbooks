import { prisma, HttpError } from './core';
import { getAccountMap } from './accountMap';

/**
 * Each product can name its own Chart of Accounts lines: where its sales income goes, where its stock value
 * sits and where its cost goes when sold. Anything not set (or switched off) falls back to the company's
 * general accounts, so older products and every existing report keep working unchanged.
 */

export const DEFAULT_ACCOUNT = { sales: '4100', inventory: '1300', cogs: '5100' } as const;
export type ProductAccountCodes = { sales: string; inventory: string; cogs: string };

const KIND = {
  salesAccountId: { type: 'REVENUE', label: 'Sales account', hint: 'an income (revenue) account' },
  inventoryAccountId: { type: 'ASSET', label: 'Inventory account', hint: 'an asset account for stock' },
  cogsAccountId: { type: 'EXPENSE', label: 'Cost account', hint: 'an expense account for cost of goods sold' },
} as const;

/** The three links must be this company's own, active accounts of the right kind. */
export async function assertProductAccounts(companyId: string, body: { salesAccountId?: string | null; inventoryAccountId?: string | null; cogsAccountId?: string | null }) {
  const ids = (Object.keys(KIND) as (keyof typeof KIND)[]).filter((k) => body[k]);
  if (!ids.length) return;
  const rows = await prisma.chartOfAccount.findMany({
    where: { companyId, id: { in: ids.map((k) => body[k]!) } },
    select: { id: true, code: true, name: true, accountType: true, isActive: true },
  });
  for (const k of ids) {
    const acc = rows.find((r) => r.id === body[k]);
    if (!acc) throw new HttpError(400, `${KIND[k].label}: that account is not in this company's Chart of Accounts.`);
    if (!acc.isActive) throw new HttpError(400, `${KIND[k].label}: ${acc.code} ${acc.name} is switched off. Choose an active account.`);
    if (acc.accountType !== KIND[k].type) throw new HttpError(400, `${KIND[k].label}: ${acc.code} ${acc.name} is not ${KIND[k].hint}.`);
  }
}

/** The accounts a product form can choose from. */
export async function productAccountChoices(companyId: string) {
  const rows = await prisma.chartOfAccount.findMany({
    where: { companyId, isActive: true, accountType: { in: ['REVENUE', 'ASSET', 'EXPENSE'] } },
    select: { id: true, code: true, name: true, nameKm: true, nameZh: true, accountType: true, subType: true },
    orderBy: { code: 'asc' },
  });
  const pick = (r: (typeof rows)[number]) => ({ id: r.id, code: r.code, name: r.name, nameKm: r.nameKm, nameZh: r.nameZh });
  const stock = rows.filter((r) => r.accountType === 'ASSET' && r.subType === 'INVENTORY');
  const costs = rows.filter((r) => r.accountType === 'EXPENSE' && r.subType === 'COGS');
  const sales = rows.filter((r) => r.accountType === 'REVENUE' && !['TUITION'].includes(r.subType));
  const amap = await getAccountMap(companyId);
  // "General" = the account the automatic postings really use (the company's own code when mapped)
  const byCode = (code: string) => rows.find((r) => r.code === (amap[code] ?? code))?.id ?? rows.find((r) => r.code === code)?.id ?? null;
  return {
    sales: sales.map(pick),
    inventory: (stock.length ? stock : rows.filter((r) => r.accountType === 'ASSET')).map(pick),
    cogs: (costs.length ? costs : rows.filter((r) => r.accountType === 'EXPENSE')).map(pick),
    defaults: { salesAccountId: byCode(DEFAULT_ACCOUNT.sales), inventoryAccountId: byCode(DEFAULT_ACCOUNT.inventory), cogsAccountId: byCode(DEFAULT_ACCOUNT.cogs) },
  };
}

/** Account codes per product, for the ledger. Products without links (or with a switched-off link) use the defaults. */
export async function productLedgerAccounts(companyId: string, productIds: (string | null | undefined)[]) {
  const ids = [...new Set(productIds.filter(Boolean) as string[])];
  const out = new Map<string, ProductAccountCodes>();
  if (!ids.length) return out;
  const rows = await prisma.product.findMany({
    where: { companyId, id: { in: ids } },
    select: {
      id: true,
      salesAccount: { select: { code: true, isActive: true } },
      inventoryAccount: { select: { code: true, isActive: true } },
      cogsAccount: { select: { code: true, isActive: true } },
    },
  });
  for (const r of rows) {
    out.set(r.id, {
      sales: r.salesAccount?.isActive ? r.salesAccount.code : DEFAULT_ACCOUNT.sales,
      inventory: r.inventoryAccount?.isActive ? r.inventoryAccount.code : DEFAULT_ACCOUNT.inventory,
      cogs: r.cogsAccount?.isActive ? r.cogsAccount.code : DEFAULT_ACCOUNT.cogs,
    });
  }
  return out;
}

export const accountsFor = (map: Map<string, ProductAccountCodes>, productId: string | null | undefined): ProductAccountCodes =>
  (productId && map.get(productId)) || { ...DEFAULT_ACCOUNT };

/** Split an amount over weights, to the cent, the rounding left on the largest share. */
export function splitByWeight<K>(amount: number, parts: { key: K; weight: number }[]): Map<K, number> {
  const out = new Map<K, number>();
  const total = parts.reduce((s, p) => s + Math.max(0, p.weight), 0);
  if (!parts.length) return out;
  if (total <= 0) {
    out.set(parts[0].key, Math.round(amount * 100) / 100);
    return out;
  }
  let given = 0;
  let biggest = parts[0];
  for (const p of parts) {
    if (p.weight > biggest.weight) biggest = p;
    const share = Math.round(((amount * Math.max(0, p.weight)) / total) * 100) / 100;
    out.set(p.key, (out.get(p.key) ?? 0) + share);
    given += share;
  }
  const rest = Math.round((amount - given) * 100) / 100;
  if (rest) out.set(biggest.key, Math.round(((out.get(biggest.key) ?? 0) + rest) * 100) / 100);
  return out;
}
