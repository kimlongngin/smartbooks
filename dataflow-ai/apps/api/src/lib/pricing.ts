import { prisma, HttpError } from './core';

/**
 * Price levels & promotions (QuickBooks "Advanced Pricing Rules") and bulk price changes ("Change Item Prices").
 * A rule can target a customer type (Retail / Wholesale / Corporate), a product or a category, dates and a minimum
 * quantity. When several rules fit a line, the customer gets the lowest price.
 */

export const PRICE_RULE_KINDS = ['PERCENT_OFF', 'AMOUNT_OFF', 'FIXED_PRICE'] as const;
export type PriceRuleKind = (typeof PRICE_RULE_KINDS)[number];
export const CUSTOMER_TYPES = ['RETAIL', 'WHOLESALE', 'CORPORATE'] as const;

const r2 = (n: number) => Math.round(n * 100) / 100;

export function applyRule(base: number, kind: string, value: number) {
  const p = kind === 'FIXED_PRICE' ? value : kind === 'AMOUNT_OFF' ? base - value : base * (1 - value / 100);
  return r2(Math.max(0, p));
}

async function activeRules(companyId: string, at = new Date()) {
  return prisma.priceRule.findMany({
    where: { companyId, active: true, AND: [{ OR: [{ startsAt: null }, { startsAt: { lte: at } }] }, { OR: [{ endsAt: null }, { endsAt: { gte: at } }] }] },
  });
}

/**
 * Best price for each line. `customerType` comes from the customer (walk-ins count as Retail).
 * Lines without a productId are left as they are.
 */
export async function priceLines(
  companyId: string,
  customer: { customerId?: string | null; customerType?: string | null },
  lines: { productId?: string | null; quantity: number; basePrice: number }[],
) {
  const ids = [...new Set(lines.map((l) => l.productId).filter((x): x is string => !!x))];
  if (!ids.length) return lines.map((l) => ({ price: l.basePrice, rule: null as null | { id: string; name: string } }));
  let type = customer.customerType ?? null;
  if (!type && customer.customerId) {
    const c = await prisma.customer.findFirst({ where: { id: customer.customerId, companyId }, select: { customerType: true } });
    type = c?.customerType ?? null;
  }
  type = type || 'RETAIL';
  const [rules, prods] = await Promise.all([activeRules(companyId), prisma.product.findMany({ where: { companyId, id: { in: ids } }, select: { id: true, categoryId: true } })]);
  if (!rules.length) return lines.map((l) => ({ price: l.basePrice, rule: null }));
  const cat = new Map(prods.map((p) => [p.id, p.categoryId]));
  return lines.map((l) => {
    if (!l.productId) return { price: l.basePrice, rule: null };
    let best = { price: l.basePrice, rule: null as null | { id: string; name: string } };
    for (const r of rules) {
      if (r.customerType && r.customerType !== type) continue;
      if (r.productId && r.productId !== l.productId) continue;
      if (r.categoryId && r.categoryId !== cat.get(l.productId)) continue;
      if (l.quantity < r.minQty) continue;
      const p = applyRule(l.basePrice, r.kind, r.value);
      if (p < best.price - 0.0001) best = { price: p, rule: { id: r.id, name: r.name } };
    }
    return best;
  });
}

/* ───────────────────────── Bulk price change ───────────────────────── */

export interface BulkPriceInput {
  productIds?: string[];
  categoryId?: string | null;
  all?: boolean;
  field: 'sellingPrice' | 'purchaseCost';
  mode: 'PERCENT' | 'AMOUNT' | 'SET';
  value: number;
  rounding: 'NONE' | 'CENTS_05' | 'CENTS_10' | 'WHOLE' | 'END_99';
}

function roundPrice(n: number, currency: string, rounding: BulkPriceInput['rounding']) {
  if (currency === 'KHR') return Math.max(0, Math.round(n / 100) * 100); // riel: nearest 100
  switch (rounding) {
    case 'CENTS_05':
      return r2(Math.round(n / 0.05) * 0.05);
    case 'CENTS_10':
      return r2(Math.round(n / 0.1) * 0.1);
    case 'WHOLE':
      return Math.round(n);
    case 'END_99':
      return n < 1 ? r2(n) : r2(Math.max(0.99, Math.round(n) - 0.01));
    default:
      return r2(n);
  }
}

export async function bulkPriceChange(companyId: string, input: BulkPriceInput, apply: boolean) {
  if (!input.all && !input.categoryId && !input.productIds?.length) throw new HttpError(400, 'Choose products, a category or all products.');
  const products = await prisma.product.findMany({
    where: {
      companyId,
      status: { not: 'ARCHIVED' },
      ...(input.all ? {} : input.categoryId ? { categoryId: input.categoryId } : { id: { in: input.productIds } }),
    },
    select: { id: true, sku: true, name: true, nameKm: true, currency: true, sellingPrice: true, purchaseCost: true, category: { select: { name: true } } },
    orderBy: { name: 'asc' },
    take: 2000,
  });
  const rows = products
    .map((p) => {
      const old = input.field === 'sellingPrice' ? p.sellingPrice : p.purchaseCost;
      if (old === null || old === undefined) return { ...p, category: p.category?.name ?? null, old: null, next: null, skipped: true };
      const raw = input.mode === 'SET' ? input.value : input.mode === 'AMOUNT' ? old + input.value : old * (1 + input.value / 100);
      const next = roundPrice(Math.max(0, raw), p.currency, input.rounding);
      return { ...p, category: p.category?.name ?? null, old, next, skipped: false };
    })
    .map(({ sellingPrice: _s, purchaseCost: _c, ...r }) => r);
  const changes = rows.filter((r) => !r.skipped && r.next !== r.old);
  if (apply && changes.length) {
    await prisma.$transaction(changes.map((r) => prisma.product.update({ where: { id: r.id }, data: { [input.field]: r.next } })));
  }
  return { rows, changed: changes.length, applied: apply };
}
