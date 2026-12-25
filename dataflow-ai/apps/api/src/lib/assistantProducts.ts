import { prisma } from './core';
import type { MobileAccess, MobilePersona } from './mobileAccess';

/**
 * Product cards for the mobile assistant: when a question is about products (a name, low stock, best sellers,
 * prices), the answer carries a short list with photos. Only people whose role includes Sales can see it;
 * everyone else gets a plain message saying so. Cost price is shown to owners/admins only.
 */

export type ProductIntent = 'LOW_STOCK' | 'BEST_SELLERS' | 'SEARCH' | 'LIST';

export interface AssistantProduct {
  id: string;
  name: string;
  nameKm: string | null;
  sku: string;
  unit: string;
  imageUrl: string | null;
  price: number;
  discount: number;
  currency: string;
  stockQty: number;
  available: number;
  trackInventory: boolean;
  lowStock: boolean;
  soldThisMonth?: number;
  purchaseCost?: number | null;
}

const PRODUCT_WORDS =
  /\b(products?|items?|goods|stock|inventory|catalog(ue)?|price[sd]?|how much|sku|best ?sell(er|ers|ing)?|top ?sell(er|ers|ing)?|sells? (the )?best|sells? (the )?most|selling (the )?most|running low|low on|out of stock|in stock|available|have we got|do we have|show me|list)\b|ទំនិញ|ផលិតផល|ស្តុក|ស្តុក|តម្លៃ|លក់ដាច់|ជិតអស់|អស់ស្តុក|មានលក់|មានទេ|ប៉ុន្មាន/i;
const LOW_WORDS = /\b(low|running out|out of stock|reorder|restock|almost gone)\b|ជិតអស់|អស់ស្តុក|ខ្វះ/i;
const BEST_WORDS = /\b(best|top|most|popular|sells? (the )?most|selling)\b|លក់ដាច់|ពេញនិយម/i;
/** Questions about money, people, warehouses, deliveries, reports or breakdowns are not literal product-card searches. */
const NOT_PRODUCT =
  /\b(owe|owes|owing|overdue|unpaid|receivable|payment|paid|salary|payslip|leave|late|attendance|check.?in|customers?|clients?|chats?|inbox|tax|expense|warehouses?|branch(es)?|deliver(y|ies|ed)|shipping|courier|tracking|driver|cod|quotes?|quotations?|vendors?|suppliers?|bills?|payables?|profit|margin|cogs|channels?|sellers?|salesperson|leads?|crm|pipeline|compare|comparison|table|breakdown|summary|report|recent orders?|invoices?)\b|ជំពាក់|ប្រាក់ខែ|ច្បាប់|វត្តមាន|អតិថិជន|ពន្ធ|ឃ្លាំង|សាខា|ដឹកជញ្ជូន|សម្រង់|អ្នកផ្គត់ផ្គង់|ប្រាក់ចំណេញ|ប្រៀបធៀប|តារាង|របាយការណ៍/i;

const STOP = new Set(
  'a an the is are am do does did we you i me my our us any some have has got show list find search tell what which who how much many price prices cost stock stocks inventory product products item items goods in on of for to and or with please can could there left still available sell sells selling sold sole best top low running out today this month now catalog catalogue sku me? all new latest just prepare make create give table report amount total value revenue sales number count qty quantity warehouse warehouses branch branches compare between different each per from by'.split(
    ' ',
  ),
);
const KM_STOP = ['ជាងគេ', 'ដាច់', 'លក់', 'ទំនិញ', 'ផលិតផល', 'ស្តុក', 'តម្លៃ', 'ប៉ុន្មាន', 'មាន', 'ទេ', 'អ្វី', 'ខ្លះ', 'បង្ហាញ', 'ខ្ញុំ', 'យើង', 'លក់ដាច់', 'ជិតអស់', 'អស់', 'នៅ', 'សល់', 'ណា', 'មួយ', 'ឲ្យ', 'មើល', 'ខែនេះ', 'ថ្ងៃនេះ'];

export function productIntent(question: string): { intent: ProductIntent; terms: string[] } | null {
  const q = question.trim();
  if (!q || NOT_PRODUCT.test(q)) return null;
  const terms = searchTerms(q);
  const mentionsProducts = PRODUCT_WORDS.test(q);
  if (!mentionsProducts) return null;
  if (LOW_WORDS.test(q)) return { intent: 'LOW_STOCK', terms };
  if (BEST_WORDS.test(q)) return { intent: 'BEST_SELLERS', terms };
  return { intent: terms.length ? 'SEARCH' : 'LIST', terms };
}

function searchTerms(q: string): string[] {
  let text = q.toLowerCase().replace(/[?!.,:;"'()]/g, ' ');
  for (const w of KM_STOP) text = text.split(w).join(' ');
  return text
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !STOP.has(w))
    .slice(0, 4);
}

/** Who may see product cards, and the message for those who may not. */
export function productAccess(access: MobileAccess, persona: MobilePersona, km: boolean): { allowed: true } | { allowed: false; message: string } {
  const hasSales = access.isManager || Boolean(access.modules.sales_commerce?.canRead);
  if (persona !== 'EMPLOYEE' && hasSales && !access.essOnly) return { allowed: true };
  if (persona === 'EMPLOYEE' && hasSales && !access.essOnly) {
    return {
      allowed: false,
      message: km
        ? 'អ្នកកំពុងនៅក្នុង «ការងាររបស់ខ្ញុំ»។ សូមប្តូរទៅផ្ទាំងលក់ ឬម្ចាស់ ដើម្បីមើលបញ្ជីទំនិញ។'
        : 'You are in My work. Switch to your Sales or Owner workspace to see the product list.',
    };
  }
  return {
    allowed: false,
    message: km
      ? 'បញ្ជីទំនិញ និងស្តុក មិនមែនជាផ្នែកនៃសិទ្ធិរបស់អ្នកទេ។ សូមស្នើអ្នកគ្រប់គ្រងឲ្យសិទ្ធិផ្នែកលក់។'
      : 'The product list and stock are not part of your access. Ask your admin to give you Sales access.',
  };
}

const select = {
  id: true,
  name: true,
  nameKm: true,
  sku: true,
  unit: true,
  imageUrl: true,
  sellingPrice: true,
  discountAmount: true,
  currency: true,
  stockQty: true,
  reservedQty: true,
  trackInventory: true,
  lowStockThreshold: true,
  purchaseCost: true,
} as const;

type Row = { [K in keyof typeof select]: unknown } & {
  id: string;
  name: string;
  nameKm: string | null;
  sku: string;
  unit: string;
  imageUrl: string | null;
  sellingPrice: number;
  discountAmount: number;
  currency: string;
  stockQty: number;
  reservedQty: number;
  trackInventory: boolean;
  lowStockThreshold: number;
  purchaseCost: number | null;
};

function card(p: Row, showCost: boolean, soldThisMonth?: number): AssistantProduct {
  const available = Math.max(0, p.stockQty - p.reservedQty);
  return {
    id: p.id,
    name: p.name,
    nameKm: p.nameKm,
    sku: p.sku,
    unit: p.unit,
    imageUrl: p.imageUrl,
    price: p.sellingPrice,
    discount: p.discountAmount,
    currency: p.currency,
    stockQty: p.stockQty,
    available,
    trackInventory: p.trackInventory,
    lowStock: p.trackInventory && p.stockQty <= p.lowStockThreshold,
    ...(soldThisMonth !== undefined ? { soldThisMonth } : {}),
    ...(showCost ? { purchaseCost: p.purchaseCost } : {}),
  };
}

const LIMIT = 8;

export async function findAssistantProducts(params: { companyId: string; intent: ProductIntent; terms: string[]; showCost: boolean }) {
  const { companyId, intent, terms, showCost } = params;
  const base = { companyId, status: 'PUBLISHED' };
  const textFilter = terms.length
    ? {
        AND: terms.map((t) => ({
          OR: [{ name: { contains: t, mode: 'insensitive' as const } }, { nameKm: { contains: t } }, { sku: { contains: t, mode: 'insensitive' as const } }, { barcode: t }],
        })),
      }
    : {};

  if (intent === 'LOW_STOCK') {
    const rows = (await prisma.product.findMany({
      where: { ...base, ...textFilter, trackInventory: true, stockQty: { lte: 5 } },
      select,
      orderBy: { stockQty: 'asc' },
      take: 40,
    })) as Row[];
    // "Low" is each product's own threshold when it has one; 5 or fewer otherwise.
    return rows.filter((p) => p.stockQty <= Math.max(p.lowStockThreshold, 0) || p.stockQty <= 5).slice(0, LIMIT).map((p) => card(p, showCost));
  }

  if (intent === 'BEST_SELLERS') {
    const since = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const sold = await prisma.salesOrderItem.groupBy({
      by: ['productId'],
      where: { productId: { not: null }, order: { companyId, status: { not: 'CANCELLED' }, orderDate: { gte: since } } },
      _sum: { quantity: true },
      orderBy: { _sum: { quantity: 'desc' } },
      take: 20,
    });
    const ids = sold.map((s) => s.productId).filter((x): x is string => Boolean(x));
    if (!ids.length) return [];
    const rows = (await prisma.product.findMany({ where: { companyId, id: { in: ids }, ...textFilter }, select })) as Row[];
    const byId = new Map(rows.map((r) => [r.id, r]));
    return sold
      .filter((s) => s.productId && byId.has(s.productId))
      .slice(0, LIMIT)
      .map((s) => card(byId.get(s.productId!)!, showCost, Number(s._sum.quantity ?? 0)));
  }

  const rows = (await prisma.product.findMany({
    where: { ...base, ...textFilter },
    select,
    // Products with a photo and in stock first, so the list is useful to show a customer.
    orderBy: [{ imageUrl: { sort: 'asc', nulls: 'last' } }, { stockQty: 'desc' }, { updatedAt: 'desc' }],
    take: LIMIT,
  })) as Row[];
  return rows.map((p) => card(p, showCost));
}

const money = (n: number, c: string) => (c === 'KHR' ? `${Math.round(n).toLocaleString('en-US')} riel` : `$${n.toFixed(2)}`);

/** Facts the model phrases its answer from, so the text matches the cards below it. */
export function productFacts(intent: ProductIntent, terms: string[], items: AssistantProduct[]): string[] {
  const what =
    intent === 'LOW_STOCK' ? 'Products low on stock' : intent === 'BEST_SELLERS' ? 'Best-selling products this month' : terms.length ? `Products matching "${terms.join(' ')}"` : 'Products in the catalog';
  if (!items.length) return [`${what}: none found. The product cards list is empty.`];
  return [
    `${what} (${items.length} shown as picture cards under your answer, so do not repeat every detail): ` +
      items
        .map(
          (p) =>
            `${p.name} ${money(p.price - p.discount, p.currency)}` +
            (p.trackInventory ? `, ${p.available} ${p.unit} available` : '') +
            (p.soldThisMonth !== undefined ? `, sold ${p.soldThisMonth} this month` : ''),
        )
        .join('; ') +
      '.',
  ];
}
