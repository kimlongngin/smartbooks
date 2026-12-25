import { prisma, HttpError } from './core';

export interface DefaultUomSpec {
  code: string;
  name: string;
  nameKm: string;
  category: 'COUNT' | 'PACKAGING' | 'WEIGHT' | 'VOLUME' | 'TIME' | 'SERVICE';
  sortOrder: number;
}

export const DEFAULT_UOMS: DefaultUomSpec[] = [
  { code: 'pcs', name: 'Piece', nameKm: 'ដុំ / គ្រាប់', category: 'COUNT', sortOrder: 1 },
  { code: 'box', name: 'Box', nameKm: 'ប្រអប់', category: 'PACKAGING', sortOrder: 2 },
  { code: 'carton', name: 'Carton', nameKm: 'កេស', category: 'PACKAGING', sortOrder: 3 },
  { code: 'pack', name: 'Pack', nameKm: 'កញ្ចប់', category: 'PACKAGING', sortOrder: 4 },
  { code: 'bottle', name: 'Bottle', nameKm: 'ដប', category: 'PACKAGING', sortOrder: 5 },
  { code: 'kg', name: 'Kilogram', nameKm: 'គីឡូក្រាម', category: 'WEIGHT', sortOrder: 6 },
  { code: 'g', name: 'Gram', nameKm: 'ក្រាម', category: 'WEIGHT', sortOrder: 7 },
  { code: 'L', name: 'Liter', nameKm: 'លីត្រ', category: 'VOLUME', sortOrder: 8 },
  { code: 'mL', name: 'Milliliter', nameKm: 'មីលីលីត្រ', category: 'VOLUME', sortOrder: 9 },
  { code: 'set', name: 'Set', nameKm: 'ឈុត', category: 'COUNT', sortOrder: 10 },
  { code: 'pair', name: 'Pair', nameKm: 'គូ', category: 'COUNT', sortOrder: 11 },
  { code: 'hour', name: 'Hour', nameKm: 'ម៉ោង', category: 'TIME', sortOrder: 12 },
  { code: 'service', name: 'Service', nameKm: 'សេវាកម្ម', category: 'SERVICE', sortOrder: 13 },
];

/** Ensure a company has all 13 standard Units of Measure seeded (idempotent). */
export async function ensureDefaultCompanyUoms(companyId: string) {
  const count = await prisma.unitOfMeasure.count({ where: { companyId } });
  if (count >= DEFAULT_UOMS.length) return;
  await prisma.unitOfMeasure.createMany({
    data: DEFAULT_UOMS.map((u) => ({
      companyId,
      code: u.code,
      name: u.name,
      nameKm: u.nameKm,
      category: u.category,
      isSystem: true,
      isActive: true,
      sortOrder: u.sortOrder,
    })),
    skipDuplicates: true,
  });
}

export async function listCompanyUoms(companyId: string, includeInactive = false) {
  await ensureDefaultCompanyUoms(companyId);
  return prisma.unitOfMeasure.findMany({
    where: { companyId, ...(includeInactive ? {} : { isActive: true }) },
    orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
  });
}

export interface RawLeadInterestItemInput {
  productId?: string | null;
  variantLabel?: string | null;
  customDescription?: string | null;
  quantity: number;
  uomCode: string;
  estimatedUnitPrice?: number | null;
  currency?: string;
  notes?: string | null;
}

export interface NormalizedLeadInterestItem {
  companyId: string;
  productId: string | null;
  variantLabel: string | null;
  customDescription: string | null;
  quantity: number;
  uomCode: string;
  conversionFactor: number;
  estimatedUnitPrice: number;
  lineTotal: number;
  currency: string;
  notes: string | null;
  sortOrder: number;
}

/**
 * Validate and normalize structured Lead Interest line items:
 * - Enforces strict companyId isolation on productId
 * - Applies product-specific UOM packaging conversion (baseQty & optional overridePrice)
 * - Calculates lineTotal and total estimated value
 */
export async function normalizeLeadInterestItems(
  companyId: string,
  rawItems: RawLeadInterestItemInput[],
  defaultCurrency = 'USD',
): Promise<{ items: NormalizedLeadInterestItem[]; calculatedTotal: number }> {
  if (!rawItems.length) return { items: [], calculatedTotal: 0 };

  const productIds = [...new Set(rawItems.map((i) => i.productId).filter((id): id is string => Boolean(id)))];
  const products = productIds.length
    ? await prisma.product.findMany({
        where: { companyId, id: { in: productIds } },
        include: { uomConversions: { where: { companyId, isActive: true } } },
      })
    : [];
  const productMap = new Map(products.map((p) => [p.id, p]));

  const normalized: NormalizedLeadInterestItem[] = [];
  let calculatedTotal = 0;

  for (const [idx, raw] of rawItems.entries()) {
    const qty = Number(raw.quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new HttpError(400, `Item #${idx + 1}: quantity must be greater than 0.`);
    }

    const uomCode = (raw.uomCode || 'pcs').trim();
    let product = null;
    if (raw.productId) {
      product = productMap.get(raw.productId) ?? null;
      if (!product) {
        throw new HttpError(404, `Item #${idx + 1}: selected product was not found in this company.`);
      }
    } else if (!raw.customDescription?.trim()) {
      throw new HttpError(400, `Item #${idx + 1}: select a product or enter a custom item description.`);
    }

    // Resolve packaging conversion factor & default price for chosen UOM
    let conversionFactor = 1;
    let defaultUnitPrice = product ? Math.max(0, product.sellingPrice - (product.discountAmount || 0)) : 0;

    if (product) {
      const conv = product.uomConversions.find((c) => c.uomCode.toLowerCase() === uomCode.toLowerCase());
      if (conv) {
        conversionFactor = conv.baseQty > 0 ? conv.baseQty : 1;
        defaultUnitPrice =
          conv.overridePrice !== null && conv.overridePrice !== undefined
            ? conv.overridePrice
            : Number((defaultUnitPrice * conversionFactor).toFixed(2));
      }
    }

    const unitPrice =
      raw.estimatedUnitPrice !== undefined && raw.estimatedUnitPrice !== null && Number.isFinite(Number(raw.estimatedUnitPrice))
        ? Math.max(0, Number(raw.estimatedUnitPrice))
        : defaultUnitPrice;

    const lineTotal = Number((qty * unitPrice).toFixed(2));
    calculatedTotal = Number((calculatedTotal + lineTotal).toFixed(2));

    normalized.push({
      companyId,
      productId: product?.id ?? null,
      variantLabel: raw.variantLabel?.trim() || null,
      customDescription: raw.customDescription?.trim() || null,
      quantity: qty,
      uomCode,
      conversionFactor,
      estimatedUnitPrice: unitPrice,
      lineTotal,
      currency: raw.currency?.trim() || product?.currency || defaultCurrency,
      notes: raw.notes?.trim() || null,
      sortOrder: idx,
    });
  }

  return { items: normalized, calculatedTotal };
}
