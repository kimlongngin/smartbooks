import { createHash, randomUUID } from 'node:crypto';
import { assertPlanCount } from './planLimits';
import * as XLSX from 'xlsx';
import { Prisma } from '@dataflow/database';
import { prisma, HttpError } from './core';
import { applyInventoryMovement } from './commerceEngine';
import { warehouseOnHand } from './warehouseService';
import { nextDocumentNumber } from './documentStudioEngine';
import { emitNotification } from './notificationsEngine';

export type ScanContext = 'POS' | 'RECEIVE' | 'COUNT' | 'CATALOG';

/**
 * Variant entries live in `products.variants` (JSON). Two shapes exist in stored data — the product form's
 * `{label, priceDelta}` and the scan foundation's `{name, sku, barcode, price}` — so both are read.
 * Variants share the parent product's stock: stock movements are posted per product, never per variant.
 */
export interface ProductVariantEntry {
  label?: string;
  name?: string;
  sku?: string;
  barcode?: string;
  price?: number;
  priceDelta?: number;
}

export interface NormalizedVariant {
  index: number;
  label: string;
  sku: string | null;
  barcode: string | null;
  price: number | null;
  priceDelta: number;
}

export function normalizeVariants(raw: unknown): NormalizedVariant[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((v, index) => {
      if (!v || typeof v !== 'object') return null;
      const e = v as ProductVariantEntry;
      const sku = typeof e.sku === 'string' && e.sku.trim() ? e.sku.trim() : null;
      const barcode = typeof e.barcode === 'string' && e.barcode.trim() ? e.barcode.trim() : null;
      const label = (typeof e.label === 'string' && e.label.trim()) || (typeof e.name === 'string' && e.name.trim()) || sku || barcode || `Variant ${index + 1}`;
      return {
        index,
        label,
        sku,
        barcode,
        price: typeof e.price === 'number' && Number.isFinite(e.price) ? e.price : null,
        priceDelta: typeof e.priceDelta === 'number' && Number.isFinite(e.priceDelta) ? e.priceDelta : 0,
      };
    })
    .filter((v): v is NormalizedVariant => Boolean(v));
}

/** Catalog selling price of a product or one of its variants (before the product's standing discount). */
export function variantSellingPrice(product: { sellingPrice: number }, variant: NormalizedVariant | null): number {
  if (!variant) return product.sellingPrice;
  const p = variant.price ?? product.sellingPrice + variant.priceDelta;
  return Math.max(0, Math.round(p * 100) / 100);
}

/** Find the variant a code (variant SKU or barcode, case-insensitive) refers to. */
export function findVariant(rawVariants: unknown, code: string | null | undefined): NormalizedVariant | null {
  const c = code?.trim().toUpperCase();
  if (!c) return null;
  return normalizeVariants(rawVariants).find((v) => v.sku?.toUpperCase() === c || v.barcode?.toUpperCase() === c) ?? null;
}

/** Detect if a scanned QR payload is an EMVCo / Bakong KHQR payment QR rather than a product code. */
export function isPaymentQrPayload(raw: string): boolean {
  const s = raw.trim();
  if (s.length >= 40 && s.startsWith('000201') && (s.includes('5802KH') || s.includes('6304') || s.includes('5204'))) {
    return true;
  }
  return false;
}

/** Validate standard EAN-13 check digit. */
export function isValidEan13(code: string): boolean {
  if (!/^\d{13}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    sum += Number(code[i]) * (i % 2 === 0 ? 1 : 3);
  }
  const check = (10 - (sum % 10)) % 10;
  return check === Number(code[12]);
}

/** Validate standard EAN-8 check digit. */
export function isValidEan8(code: string): boolean {
  if (!/^\d{8}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 7; i++) {
    sum += Number(code[i]) * (i % 2 === 0 ? 3 : 1);
  }
  const check = (10 - (sum % 10)) % 10;
  return check === Number(code[7]);
}

/** Validate standard UPC-A check digit. */
export function isValidUpcA(code: string): boolean {
  if (!/^\d{12}$/.test(code)) return false;
  let sum = 0;
  for (let i = 0; i < 11; i++) {
    sum += Number(code[i]) * (i % 2 === 0 ? 3 : 1);
  }
  const check = (10 - (sum % 10)) % 10;
  return check === Number(code[11]);
}

/** Expand a UPC-E (8 digits incl. number system + check) to its UPC-A form, or null if it is not UPC-E. */
export function upcEToUpcA(code: string): string | null {
  if (!/^[01]\d{7}$/.test(code)) return null;
  const ns = code[0];
  const d = code.slice(1, 7);
  const check = code[7];
  const last = d[5];
  let body: string;
  if (last <= '2') body = `${d[0]}${d[1]}${last}0000${d[2]}${d[3]}${d[4]}`;
  else if (last === '3') body = `${d[0]}${d[1]}${d[2]}00000${d[3]}${d[4]}`;
  else if (last === '4') body = `${d[0]}${d[1]}${d[2]}${d[3]}00000${d[4]}`;
  else body = `${d[0]}${d[1]}${d[2]}${d[3]}${d[4]}0000${last}`;
  const upcA = `${ns}${body}${check}`;
  return isValidUpcA(upcA) ? upcA : null;
}

export function detectBarcodeFormat(code: string, hint?: string | null): string {
  const c = code.trim();
  const h = hint?.toUpperCase() ?? '';
  if (h.includes('QR')) return 'QR';
  if (isValidEan13(c)) return 'EAN_13';
  if (isValidUpcA(c)) return 'UPC_A';
  if (h.includes('UPC_E') && upcEToUpcA(c)) return 'UPC_E';
  if (isValidEan8(c)) return 'EAN_8';
  if (h.includes('EAN_13') || h.includes('EAN13')) return 'EAN_13';
  if (h.includes('EAN_8') || h.includes('EAN8')) return 'EAN_8';
  if (h.includes('UPC')) return 'UPC_A';
  if (h.includes('39')) return 'CODE_39';
  if (h.includes('ITF')) return 'ITF';
  return 'CODE_128';
}

export function normalizeScanCode(raw: string): { normalized: string; productIdFromUrl: string | null } {
  // Strip control characters some scanners append (CR/LF/TAB, GS separators) and AIM symbology prefixes like "]E0".
  const cleaned = raw.replace(/[\x00-\x1f\x7f]/g, '').replace(/^\][A-Za-z]\d/, '').trim();
  // Support AutoBooks product QR URLs like https://.../p/<uuid>
  const urlMatch = cleaned.match(/\/p\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:[/?#]|$)/i);
  if (urlMatch) {
    return { normalized: urlMatch[1].toLowerCase(), productIdFromUrl: urlMatch[1].toLowerCase() };
  }
  // Support AutoBooks internal QR prefix: NX:SKU:<sku>
  if (/^NX:SKU:/i.test(cleaned)) {
    return { normalized: cleaned.slice(7).trim().toUpperCase(), productIdFromUrl: null };
  }
  return { normalized: cleaned, productIdFromUrl: null };
}

/** All spellings of a code that must resolve to the same item (UPC-A ↔ EAN-13 with leading 0, UPC-E → UPC-A). */
function codeCandidates(normalized: string, format?: string | null): string[] {
  const set = new Set<string>([normalized.toUpperCase()]);
  if (/^\d{12}$/.test(normalized)) set.add(`0${normalized}`);
  if (/^0\d{12}$/.test(normalized)) set.add(normalized.slice(1));
  if (/^\d{8}$/.test(normalized) && (format?.toUpperCase().includes('UPC_E') || !isValidEan8(normalized))) {
    const a = upcEToUpcA(normalized);
    if (a) {
      set.add(a);
      set.add(`0${a}`);
    }
  }
  return [...set];
}

type ProductWithCategory = Prisma.ProductGetPayload<{ include: { category: { select: { id: true; name: true } } } }>;

function toScanMatch(p: ProductWithCategory, v: NormalizedVariant | null) {
  return {
    id: p.id,
    sku: v?.sku || p.sku,
    shortCode: p.shortCode,
    barcode: v?.barcode || p.barcode,
    barcodeFormat: v ? (v.barcode ? detectBarcodeFormat(v.barcode) : null) : p.barcodeFormat,
    unit: p.unit,
    name: v ? `${p.name} (${v.label})` : p.name,
    nameKm: p.nameKm ? (v ? `${p.nameKm} (${v.label})` : p.nameKm) : null,
    imageUrl: p.imageUrl,
    categoryId: p.categoryId,
    categoryName: p.category?.name ?? null,
    sellingPrice: variantSellingPrice(p, v),
    purchaseCost: p.purchaseCost,
    discountAmount: p.discountAmount,
    currency: p.currency,
    trackInventory: p.trackInventory,
    // Variants share the parent's stock — that is the balance stock movements maintain.
    stockQty: p.stockQty,
    reservedQty: p.reservedQty,
    availableQty: Math.max(0, p.stockQty - p.reservedQty),
    allowNegativeStock: p.allowNegativeStock,
    lowStockThreshold: p.lowStockThreshold,
    defaultWarehouse: p.defaultWarehouse,
    taxClass: p.taxClass,
    status: p.status,
    variantSku: v ? v.sku || v.barcode : null,
    variantLabel: v?.label ?? null,
  };
}
export type ScanMatch = ReturnType<typeof toScanMatch>;

const VARIANTS_ARRAY = Prisma.sql`jsonb_array_elements(CASE WHEN jsonb_typeof(p.variants) = 'array' THEN p.variants ELSE '[]'::jsonb END)`;

async function logScan(data: {
  companyId: string;
  userId?: string | null;
  context: ScanContext;
  rawCode: string;
  normalized: string;
  format: string;
  matched: boolean;
  productId?: string | null;
  variantSku?: string | null;
}) {
  await prisma.scanActivityLog
    .create({
      data: {
        companyId: data.companyId,
        userId: data.userId ?? null,
        context: data.context,
        rawCode: data.rawCode.slice(0, 120),
        normalized: data.normalized.slice(0, 120),
        format: data.format,
        matched: data.matched,
        productId: data.productId ?? null,
        variantSku: data.variantSku ?? null,
      },
    })
    .catch(() => {});
}

/**
 * Resolve a scanned/typed code to exactly one active product or variant of this company.
 * Read-only: never reserves or deducts stock. Ambiguous codes are reported, never guessed.
 */
export async function lookupProductByScan(params: {
  companyId: string;
  userId?: string | null;
  code: string;
  format?: string | null;
  context: ScanContext;
}) {
  const rawCode = params.code.trim();
  if (!rawCode) throw new HttpError(400, 'Scanned code is empty');
  const base = { companyId: params.companyId, userId: params.userId, context: params.context, rawCode };

  if (isPaymentQrPayload(rawCode)) {
    await logScan({ ...base, normalized: 'PAYMENT_QR', format: 'KHQR_PAYMENT', matched: false });
    return {
      status: 'PAYMENT_QR' as const,
      normalizedCode: rawCode,
      detectedFormat: 'KHQR_PAYMENT',
      message: 'This QR code is a payment QR (KHQR), not a product barcode.',
    };
  }

  const { normalized, productIdFromUrl } = normalizeScanCode(rawCode);
  if (!normalized) throw new HttpError(400, 'Scanned code is empty');
  const detectedFormat = detectBarcodeFormat(normalized, params.format);
  const candidates = codeCandidates(normalized, params.format);

  // 1. Product-level barcode / SKU (case- and whitespace-insensitive), or a AutoBooks product QR URL
  const productRows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT p.id FROM app.products p
    WHERE p.company_id = ${params.companyId}::uuid AND p.status <> 'ARCHIVED'
      AND (UPPER(BTRIM(p.barcode)) = ANY(${candidates}::text[]) OR UPPER(BTRIM(p.sku)) = ANY(${candidates}::text[])
           OR UPPER(BTRIM(p.short_code)) = ANY(${candidates}::text[])
           ${productIdFromUrl ? Prisma.sql`OR p.id = ${productIdFromUrl}::uuid` : Prisma.empty})
    LIMIT 10`;
  // 2. Variant SKU / barcode across ALL active products of the company (no row cap)
  const variantRows = await prisma.$queryRaw<{ id: string; idx: bigint }[]>`
    SELECT p.id, (v.ord - 1) AS idx FROM app.products p, ${VARIANTS_ARRAY} WITH ORDINALITY AS v(elem, ord)
    WHERE p.company_id = ${params.companyId}::uuid AND p.status <> 'ARCHIVED'
      AND (UPPER(BTRIM(v.elem->>'barcode')) = ANY(${candidates}::text[]) OR UPPER(BTRIM(v.elem->>'sku')) = ANY(${candidates}::text[]))
    LIMIT 10`;

  const ids = [...new Set([...productRows.map((r) => r.id), ...variantRows.map((r) => r.id)])];
  const products = ids.length
    ? await prisma.product.findMany({ where: { id: { in: ids }, companyId: params.companyId }, include: { category: { select: { id: true, name: true } } } })
    : [];
  const byId = new Map(products.map((p) => [p.id, p]));

  const matches: ScanMatch[] = [];
  for (const r of productRows) {
    const p = byId.get(r.id);
    if (p) matches.push(toScanMatch(p, null));
  }
  for (const r of variantRows) {
    const p = byId.get(r.id);
    const v = p ? normalizeVariants(p.variants).find((x) => x.index === Number(r.idx)) : undefined;
    if (p && v) matches.push(toScanMatch(p, v));
  }

  if (matches.length > 1) {
    await logScan({ ...base, normalized, format: detectedFormat, matched: false });
    return {
      status: 'AMBIGUOUS' as const,
      normalizedCode: normalized,
      detectedFormat,
      message: 'This code is assigned to more than one active product. Fix the duplicate in the catalog.',
      matches,
      candidates: matches.map((m) => ({ id: m.id, sku: m.sku, barcode: m.barcode, name: m.name, nameKm: m.nameKm, sellingPrice: m.sellingPrice, stockQty: m.stockQty })),
    };
  }

  if (matches.length === 1) {
    const m = matches[0];
    await logScan({ ...base, normalized, format: detectedFormat, matched: true, productId: m.id, variantSku: m.variantSku });
    return {
      status: 'FOUND' as const,
      normalizedCode: normalized,
      detectedFormat,
      product: m,
      variant: m.variantLabel ? { label: m.variantLabel, sku: m.variantSku } : null,
    };
  }

  await logScan({ ...base, normalized, format: detectedFormat, matched: false });
  return {
    status: 'NOT_FOUND' as const,
    normalizedCode: normalized,
    detectedFormat,
    suggestedSku: await allocateInternalSku(params.companyId),
  };
}

export function generateInternalSku(seed?: string): string {
  const clean = (seed ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(-6);
  const rand = Math.floor(1000 + Math.random() * 9000);
  return clean ? `SKU-${clean}-${rand}` : `SKU-${Date.now().toString(36).toUpperCase().slice(-5)}-${rand}`;
}

/**
 * Company-unique internal SKU (company-assigned identifier, printed as Code 128 — never a GTIN).
 * Short and easy to type: continues the company's own number series (0001, 0002, … — 4 digits, or the width
 * the company already uses, up to 6). The seed is no longer used for the code itself.
 */
export async function allocateInternalSku(companyId: string, _seed?: string): Promise<string> {
  // Same series as the short code, so a product created without a SKU gets SKU = short code (e.g. both 0009).
  const code = await allocateShortCode(companyId);
  const clash = await prisma.product.findFirst({
    where: { companyId, OR: [{ sku: { equals: code, mode: 'insensitive' } }, { barcode: code }] },
    select: { id: true },
  });
  return clash ? `SKU-${randomUUID().slice(0, 8).toUpperCase()}` : code;
}

/**
 * Next free short code (0001, 0002 …): the extra easy number sellers type. It continues the company's series and
 * skips numbers already used as a short code, SKU or barcode. New products get one from a DB trigger anyway.
 */
export async function allocateShortCode(companyId: string): Promise<string> {
  const rows = await prisma.$queryRaw<{ code: string }[]>`SELECT "app"."next_product_short_code"(${companyId}::uuid) AS code`;
  return rows[0].code;
}

/**
 * One code must never resolve to two active products. Checks the product's barcode, SKU and variant codes against
 * every other active product's barcode, SKU and variant codes (and SKUs of archived products, which stay unique).
 */
export async function assertIdentifiersAvailable(
  companyId: string,
  ids: { sku?: string | null; barcode?: string | null; shortCode?: string | null; variants?: unknown },
  excludeProductId?: string,
) {
  const own: { code: string; what: string }[] = [];
  if (ids.barcode?.trim()) own.push({ code: ids.barcode.trim(), what: 'barcode' });
  if (ids.sku?.trim()) own.push({ code: ids.sku.trim(), what: 'SKU' });
  if (ids.shortCode?.trim()) own.push({ code: ids.shortCode.trim(), what: 'short code' });
  for (const v of normalizeVariants(ids.variants)) {
    if (v.sku) own.push({ code: v.sku, what: `variant "${v.label}" SKU` });
    if (v.barcode) own.push({ code: v.barcode, what: `variant "${v.label}" barcode` });
  }
  if (own.length === 0) return;

  for (const o of own) {
    if (isPaymentQrPayload(o.code)) throw new HttpError(400, 'Payment QR payloads cannot be saved as product codes');
  }
  // Within the product itself (e.g. a variant barcode equal to the product barcode) — except barcode == SKU, which is common.
  const seen = new Map<string, string>();
  for (const o of own) {
    const key = o.code.toUpperCase();
    const prev = seen.get(key);
    // barcode, SKU and short code may repeat each other on the same product (e.g. SKU 0001 = short code 0001)
    const sameProductOk = ['barcode', 'SKU', 'short code'];
    if (prev && !(sameProductOk.includes(prev) && sameProductOk.includes(o.what))) {
      throw new HttpError(409, `Code "${o.code}" is used twice on this product (${prev} and ${o.what})`);
    }
    seen.set(key, o.what);
  }

  const codes = [...seen.keys()];
  const exclude = excludeProductId ? Prisma.sql`AND p.id <> ${excludeProductId}::uuid` : Prisma.empty;
  const clash = await prisma.$queryRaw<{ id: string; sku: string; name: string; code: string }[]>`
    SELECT p.id, p.sku, p.name, c.code FROM app.products p
    CROSS JOIN LATERAL (
      SELECT UPPER(BTRIM(p.barcode)) AS code WHERE p.status <> 'ARCHIVED'
      UNION ALL SELECT UPPER(BTRIM(p.sku))
      UNION ALL SELECT UPPER(BTRIM(p.short_code)) WHERE p.short_code IS NOT NULL
      UNION ALL SELECT UPPER(BTRIM(e->>'barcode')) FROM ${VARIANTS_ARRAY} e WHERE p.status <> 'ARCHIVED'
      UNION ALL SELECT UPPER(BTRIM(e->>'sku')) FROM ${VARIANTS_ARRAY} e WHERE p.status <> 'ARCHIVED'
    ) c
    WHERE p.company_id = ${companyId}::uuid ${exclude} AND c.code = ANY(${codes}::text[])
    LIMIT 1`;
  if (clash[0]) {
    const c = clash[0];
    const mine = own.find((o) => o.code.toUpperCase() === c.code);
    throw new HttpError(409, `${mine ? mine.what[0].toUpperCase() + mine.what.slice(1) : 'Code'} "${mine?.code ?? c.code}" is already assigned to "${c.name}" (${c.sku})`, {
      conflictProductId: c.id,
      conflictSku: c.sku,
    });
  }
}

/** Kept for callers that only check a barcode. */
export async function assertUniqueActiveBarcode(companyId: string, barcode: string | null | undefined, excludeProductId?: string) {
  await assertIdentifiersAvailable(companyId, { barcode }, excludeProductId);
}

// ───────────────────────── Phase 5: Scan-to-Receive (Goods Receipt) ─────────────────────────

function isUniqueViolation(e: unknown): boolean {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

/**
 * applyInventoryMovement re-checks its idempotency key, but two concurrent posts of the same key can both pass the
 * check; the loser then hits the (company, idempotency_key) unique index. That movement exists, so it is "done".
 */
export async function postMovementOnce(companyId: string, opts: Parameters<typeof applyInventoryMovement>[1]) {
  try {
    return await applyInventoryMovement(companyId, opts);
  } catch (e) {
    if (isUniqueViolation(e) && opts.idempotencyKey) {
      return prisma.inventoryMovement.findUniqueOrThrow({ where: { companyId_idempotencyKey: { companyId, idempotencyKey: opts.idempotencyKey } } });
    }
    throw e;
  }
}

/**
 * Confirm a goods receipt. The receipt is claimed first (unique idempotency key, status POSTING), each line is then
 * posted as its own idempotent RECEIPT movement (row lock + ledger rules in applyInventoryMovement), and only then is
 * the receipt CONFIRMED. A replay with the same key returns the confirmed receipt, or resumes one that stopped midway,
 * so stock is never added twice and a failure never leaves a "confirmed" receipt with missing stock.
 */
export async function confirmGoodsReceipt(params: {
  companyId: string;
  supplierName?: string | null;
  purchaseOrderRef?: string | null;
  warehouse: string;
  notes?: string | null;
  idempotencyKey?: string | null;
  lines: {
    productId: string;
    quantity: number;
    unitCost?: number | null;
    batchNumber?: string | null;
    expiryDate?: string | null;
  }[];
  actor: { id: string; name: string };
}) {
  const { companyId, actor } = params;
  const key = params.idempotencyKey?.trim() || `gr-auto-${randomUUID()}`;

  const findExisting = () => prisma.goodsReceipt.findFirst({ where: { companyId, idempotencyKey: key }, include: { lines: true } });
  let receipt = await findExisting();
  let resumed = false;
  if (receipt?.status === 'CONFIRMED') return { receipt, duplicate: true, resumed: false };
  if (receipt) resumed = true;

  if (!receipt) {
    if (params.lines.length === 0) throw new HttpError(422, 'Scan at least one product to receive');
    const productIds = [...new Set(params.lines.map((l) => l.productId))];
    const products = await prisma.product.findMany({ where: { companyId, id: { in: productIds } } });
    const byId = new Map(products.map((p) => [p.id, p]));
    for (const line of params.lines) {
      const p = byId.get(line.productId);
      if (!p) throw new HttpError(404, `Product ${line.productId} not found in this company`);
      if (p.status === 'ARCHIVED') throw new HttpError(409, `"${p.name}" is archived — restore it before receiving stock`);
      if (!p.trackInventory) throw new HttpError(422, `"${p.name}" does not track inventory`);
      if (!Number.isInteger(line.quantity) || line.quantity <= 0) throw new HttpError(422, 'Received quantity must be a positive integer');
      if (line.unitCost != null && (!Number.isFinite(line.unitCost) || line.unitCost < 0)) throw new HttpError(422, 'Unit cost must be zero or more');
      if (line.expiryDate && Number.isNaN(new Date(line.expiryDate).getTime())) throw new HttpError(422, `Invalid expiry date for "${p.name}"`);
    }

    try {
      receipt = await prisma.goodsReceipt.create({
        data: {
          companyId,
          receiptNumber: await nextDocumentNumber(companyId, 'GOODS_RECEIPT', 'GR'),
          supplierName: params.supplierName?.trim() || null,
          purchaseOrderRef: params.purchaseOrderRef?.trim() || null,
          warehouse: params.warehouse.trim() || 'Main Warehouse',
          status: 'POSTING',
          notes: params.notes?.trim() || null,
          idempotencyKey: key,
          createdById: actor.id,
          createdByName: actor.name,
          lines: {
            create: params.lines.map((l) => {
              const p = byId.get(l.productId)!;
              return {
                productId: p.id,
                sku: p.sku,
                barcode: p.barcode,
                productName: p.name,
                quantity: l.quantity,
                unitCost: l.unitCost ?? p.purchaseCost ?? null,
                batchNumber: l.batchNumber?.trim() || null,
                expiryDate: l.expiryDate ? new Date(l.expiryDate) : null,
              };
            }),
          },
        },
        include: { lines: true },
      });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      // A concurrent request with the same key won the claim.
      receipt = await findExisting();
      if (!receipt) throw e;
      if (receipt.status === 'CONFIRMED') return { receipt, duplicate: true, resumed: false };
      resumed = true;
    }
  }

  for (const line of receipt.lines) {
    const batchNote = [
      receipt.supplierName && `Supplier: ${receipt.supplierName}`,
      receipt.purchaseOrderRef && `PO: ${receipt.purchaseOrderRef}`,
      line.batchNumber && `Batch: ${line.batchNumber}`,
      line.expiryDate && `Exp: ${line.expiryDate.toISOString().slice(0, 10)}`,
    ]
      .filter(Boolean)
      .join(' · ');
    await postMovementOnce(companyId, {
      productId: line.productId,
      movementType: 'RECEIPT',
      quantityDelta: line.quantity,
      unitCost: line.unitCost ?? undefined,
      warehouse: receipt.warehouse,
      reason: `Goods Receipt ${receipt.receiptNumber}`,
      referenceType: 'goods_receipt',
      referenceId: receipt.id,
      idempotencyKey: `gr:${receipt.id}:${line.id}`,
      notes: batchNote || receipt.notes || undefined,
      actorId: actor.id,
      actorName: actor.name,
    });
  }

  const confirmed = await prisma.goodsReceipt.update({
    where: { id: receipt.id },
    data: { status: 'CONFIRMED', confirmedAt: new Date() },
    include: { lines: true },
  });

  const totalUnits = confirmed.lines.reduce((s, l) => s + l.quantity, 0);
  void emitNotification({
    companyId,
    category: 'INVENTORY',
    title: `Stock received: ${confirmed.receiptNumber} (+${totalUnits} units)`,
    titleKm: `បានទទួលស្តុក៖ ${confirmed.receiptNumber} (+${totalUnits})`,
    body: `${confirmed.warehouse}${confirmed.supplierName ? ` · ${confirmed.supplierName}` : ''}`,
    bodyKm: `${confirmed.warehouse}${confirmed.supplierName ? ` · ${confirmed.supplierName}` : ''}`,
    link: '/app/commerce?tab=scan',
    entityType: 'goods_receipt',
    entityId: confirmed.id,
  });

  return { receipt: confirmed, duplicate: false, resumed };
}

// ───────────────────────── Phase 6: Physical Stock Count Sessions ─────────────────────────

export async function createStockCountSession(params: {
  companyId: string;
  warehouse: string;
  notes?: string | null;
  actor: { id: string; name: string };
}) {
  return prisma.stockCountSession.create({
    data: {
      companyId: params.companyId,
      sessionNumber: await nextDocumentNumber(params.companyId, 'STOCK_COUNT', 'CNT'),
      warehouse: params.warehouse.trim() || 'Main Warehouse',
      status: 'IN_PROGRESS',
      notes: params.notes?.trim() || null,
      createdById: params.actor.id,
      createdByName: params.actor.name,
    },
    include: { lines: true },
  });
}

/**
 * Record a physical count for one product. `incrementBy` adds to the line atomically (several devices can scan the
 * same item); `countedQty` sets it. Expected stock is snapshotted at this moment and the variance stored with it —
 * the stock balance itself is never touched here.
 */
export async function upsertStockCountLine(params: {
  companyId: string;
  sessionId: string;
  productId: string;
  countedQty: number;
  incrementBy?: number;
  notes?: string | null;
}) {
  const session = await prisma.stockCountSession.findFirst({
    where: { id: params.sessionId, companyId: params.companyId },
  });
  if (!session) throw new HttpError(404, 'Stock count session not found');
  if (session.status !== 'IN_PROGRESS') {
    throw new HttpError(409, `Session is ${session.status} and can no longer be edited`);
  }

  const product = await prisma.product.findFirst({
    where: { id: params.productId, companyId: params.companyId },
  });
  if (!product) throw new HttpError(404, 'Product not found in this company');
  if (!product.trackInventory) throw new HttpError(422, `"${product.name}" does not track inventory`);

  const isIncrement = typeof params.incrementBy === 'number';
  const n = isIncrement ? Math.trunc(params.incrementBy!) : Math.max(0, Math.trunc(params.countedQty));
  // Expected = what the system holds in THIS session's warehouse (the variance is posted there), not the company total.
  const expected = await warehouseOnHand(params.companyId, product.id, session.warehouse);
  const notes = params.notes === undefined ? null : params.notes;

  const rows = await prisma.$queryRaw<{ id: string }[]>`
    INSERT INTO app.stock_count_lines AS l (id, session_id, product_id, sku, barcode, product_name, expected_qty, counted_qty, variance, notes, updated_at)
    VALUES (gen_random_uuid(), ${session.id}::uuid, ${product.id}::uuid, ${product.sku}::text, ${product.barcode}::text, ${product.name}::text,
            ${expected}::int, GREATEST(0, ${n}::int), GREATEST(0, ${n}::int) - ${expected}::int, ${notes}::text, NOW())
    ON CONFLICT (session_id, product_id) DO UPDATE SET
      expected_qty = EXCLUDED.expected_qty,
      counted_qty = GREATEST(0, CASE WHEN ${isIncrement}::boolean THEN l.counted_qty + ${n}::int ELSE ${n}::int END),
      variance = GREATEST(0, CASE WHEN ${isIncrement}::boolean THEN l.counted_qty + ${n}::int ELSE ${n}::int END) - EXCLUDED.expected_qty,
      notes = COALESCE(${notes}::text, l.notes),
      updated_at = NOW()
    RETURNING id`;
  await prisma.stockCountSession.update({ where: { id: session.id }, data: { updatedAt: new Date() } });
  return prisma.stockCountLine.findUniqueOrThrow({ where: { id: rows[0].id } });
}

export async function submitStockCountSession(params: { companyId: string; sessionId: string }) {
  const session = await prisma.stockCountSession.findFirst({
    where: { id: params.sessionId, companyId: params.companyId },
    include: { lines: true },
  });
  if (!session) throw new HttpError(404, 'Stock count session not found');
  if (session.status !== 'IN_PROGRESS') {
    throw new HttpError(409, `Session is already ${session.status}`);
  }
  if (session.lines.length === 0) {
    throw new HttpError(422, 'Scan at least one product before submitting a stock count');
  }
  const claimed = await prisma.stockCountSession.updateMany({
    where: { id: session.id, status: 'IN_PROGRESS' },
    data: { status: 'SUBMITTED', submittedAt: new Date() },
  });
  if (claimed.count === 0) throw new HttpError(409, 'Session was changed by someone else — refresh and try again');
  return prisma.stockCountSession.findUniqueOrThrow({ where: { id: session.id }, include: { lines: true } });
}

const APPROVING_STALE_MS = 2 * 60 * 1000;

/**
 * Approve a submitted count: each line's recorded variance (counted − expected at count time) is posted as an
 * auditable ADJUSTMENT movement. Using the recorded variance — not "counted − stock now" — keeps sales and receipts
 * made between counting and approval. The session is claimed atomically, and each movement is idempotent, so a
 * double click or a retry after a failure never adjusts twice.
 */
export async function approveStockCountSession(params: {
  companyId: string;
  sessionId: string;
  actor: { id: string; name: string };
}) {
  const session = await prisma.stockCountSession.findFirst({
    where: { id: params.sessionId, companyId: params.companyId },
    include: { lines: true },
  });
  if (!session) throw new HttpError(404, 'Stock count session not found');
  if (session.status === 'APPROVED') return { session, adjustedCount: 0, duplicate: true };
  if (session.status === 'IN_PROGRESS') throw new HttpError(409, 'Submit the count for review before approving it');
  const staleApproving = session.status === 'APPROVING' && Date.now() - session.updatedAt.getTime() > APPROVING_STALE_MS;
  if (session.status !== 'SUBMITTED' && !staleApproving) {
    throw new HttpError(409, session.status === 'APPROVING' ? 'This count is already being approved' : `Cannot approve a ${session.status} session`);
  }

  const claimed = await prisma.stockCountSession.updateMany({
    where: {
      id: session.id,
      status: session.status,
      ...(staleApproving ? { updatedAt: { lte: new Date(Date.now() - APPROVING_STALE_MS) } } : {}),
    },
    data: { status: 'APPROVING' },
  });
  if (claimed.count === 0) throw new HttpError(409, 'This count is already being approved');

  let adjustedCount = 0;
  try {
    for (const line of session.lines) {
      if (line.variance === 0) continue;
      await postMovementOnce(params.companyId, {
        productId: line.productId,
        movementType: 'ADJUSTMENT',
        quantityDelta: line.variance,
        warehouse: session.warehouse,
        reason: `Physical Count ${session.sessionNumber}`,
        enforceWarehouseStock: false, // a count records physical reality
        referenceType: 'stock_count_session',
        referenceId: session.id,
        idempotencyKey: `cnt:${session.id}:${line.productId}`,
        notes: line.notes || `Counted ${line.countedQty}, expected ${line.expectedQty} at count time`,
        actorId: params.actor.id,
        actorName: params.actor.name,
      });
      adjustedCount++;
    }
  } catch (e) {
    // Hand the session back for review; movements already posted are idempotent and are skipped on retry.
    await prisma.stockCountSession.update({ where: { id: session.id }, data: { status: 'SUBMITTED' } }).catch(() => {});
    throw e;
  }

  const updated = await prisma.stockCountSession.update({
    where: { id: session.id },
    data: {
      status: 'APPROVED',
      approvedById: params.actor.id,
      approvedByName: params.actor.name,
      approvedAt: new Date(),
    },
    include: { lines: true },
  });

  void emitNotification({
    companyId: params.companyId,
    category: 'INVENTORY',
    title: `Stock count approved: ${updated.sessionNumber} (${adjustedCount} adjusted)`,
    titleKm: `បានអនុម័តការរាប់ស្តុក៖ ${updated.sessionNumber} (កែតម្រូវ ${adjustedCount})`,
    body: updated.warehouse,
    bodyKm: updated.warehouse,
    link: '/app/commerce?tab=scan',
    entityType: 'stock_count_session',
    entityId: updated.id,
  });

  return { session: updated, adjustedCount, duplicate: false };
}

// ───────────────────────── Phase 9: Excel / CSV Product Import ─────────────────────────

export interface ProductImportMapping {
  sku?: string;
  barcode?: string;
  name?: string;
  nameKm?: string;
  category?: string;
  sellingPrice?: string;
  purchaseCost?: string;
  unit?: string;
  taxClass?: string;
  supplierName?: string;
}

export const PRODUCT_IMPORT_SAMPLE_ROWS = [
  {
    sku: 'COF-001',
    barcode: '8847100001012',
    name: 'Arabica Coffee 250g',
    name_km: 'កាហ្វេអារ៉ាប៊ីកា ២៥០ក្រាម',
    category: 'Beverages',
    selling_price: 8.5,
    purchase_cost: 5.0,
    unit: 'pack',
    tax_class: 'STANDARD_10',
    supplier_name: 'Phnom Penh Roasters',
  },
  {
    sku: 'MLK-002',
    barcode: '8847100001029',
    name: 'Fresh Milk 1L',
    name_km: 'ទឹកដោះគោស្រស់ ១លីត្រ',
    category: 'Dairy',
    selling_price: 3.25,
    purchase_cost: 2.1,
    unit: 'bottle',
    tax_class: 'STANDARD_10',
    supplier_name: 'Kirisu Farm',
  },
  {
    sku: 'WTR-003',
    barcode: '8847100001036',
    name: 'Mineral Water 500mL (Case 24)',
    name_km: 'ទឹកសុទ្ធ ៥០០មល (កេស ២៤)',
    category: 'Drinks',
    selling_price: 6.0,
    purchase_cost: 4.2,
    unit: 'box',
    tax_class: 'EXEMPT',
    supplier_name: 'Vital Distribution',
  },
];

/** Generates a ready-to-fill Excel (.xlsx) or UTF-8 BOM CSV (.csv) template matching parseSpreadsheetRows. */
export function buildProductImportTemplate(format: 'xlsx' | 'csv'): { buffer: Buffer; mime: string; filename: string } {
  const ws = XLSX.utils.json_to_sheet(PRODUCT_IMPORT_SAMPLE_ROWS);
  ws['!cols'] = [
    { wch: 12 },
    { wch: 18 },
    { wch: 28 },
    { wch: 28 },
    { wch: 14 },
    { wch: 14 },
    { wch: 14 },
    { wch: 10 },
    { wch: 14 },
    { wch: 22 },
  ];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Products');
  if (format === 'csv') {
    const csv = XLSX.utils.sheet_to_csv(ws);
    // UTF-8 BOM so Khmer characters open cleanly in Microsoft Excel.
    return {
      buffer: Buffer.from(`\uFEFF${csv}`, 'utf8'),
      mime: 'text/csv; charset=utf-8',
      filename: 'nexora-products-sample.csv',
    };
  }
  const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  return {
    buffer,
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filename: 'nexora-products-sample.xlsx',
  };
}

export function parseSpreadsheetRows(buffer: Buffer): { columns: string[]; rows: Record<string, unknown>[]; suggestedMapping: ProductImportMapping } {
  // raw:true keeps CSV cells as typed text (barcodes keep leading zeros); .xlsx cells keep their stored types.
  const wb = XLSX.read(buffer, { type: 'buffer', raw: true });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) throw new HttpError(400, 'Spreadsheet contains no sheets');
  const ws = wb.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' });
  const columns = rows.length > 0 ? Object.keys(rows[0]) : [];

  const findCol = (patterns: RegExp[]) => columns.find((c) => patterns.some((p) => p.test(c.trim())));
  const suggestedMapping: ProductImportMapping = {
    sku: findCol([/^sku$/i, /product.?code/i, /^code$/i]),
    barcode: findCol([/barcode/i, /ean/i, /upc/i, /gtin/i]),
    name: findCol([/^name$/i, /product.?name/i, /^title$/i, /item/i]),
    nameKm: findCol([/name.?km/i, /khmer/i, /ខ្មែរ/i]),
    category: findCol([/category/i, /group/i, /ប្រភេទ/i]),
    sellingPrice: findCol([/selling.?price/i, /^price$/i, /unit.?price/i, /retail/i]),
    purchaseCost: findCol([/cost/i, /purchase/i, /buy/i]),
    unit: findCol([/^unit$/i, /uom/i]),
    taxClass: findCol([/tax/i, /vat/i]),
    supplierName: findCol([/supplier/i, /vendor/i]),
  };

  return { columns, rows, suggestedMapping };
}

const TAX_CLASSES = new Set(['STANDARD_10', 'EXEMPT', 'ZERO_RATED']);
function parseTaxClass(v: string): string | null {
  if (!v) return null;
  const u = v.toUpperCase().replace(/[\s%-]+/g, '_');
  if (TAX_CLASSES.has(u)) return u;
  if (/^(VAT_?)?10(_?PCT)?$|^STANDARD$/.test(u)) return 'STANDARD_10';
  if (/EXEMPT|NONE|NO_VAT/.test(u)) return 'EXEMPT';
  if (/^0$|ZERO/.test(u)) return 'ZERO_RATED';
  return 'INVALID';
}

/** Retry-safe SKU for a row that has neither SKU nor barcode: the same name always yields the same SKU. */
function deterministicImportSku(name: string): string {
  return `IMP-${createHash('sha1').update(name.trim().toLowerCase()).digest('hex').slice(0, 8).toUpperCase()}`;
}

type ImportRow = {
  rowIndex: number;
  action: 'CREATE' | 'UPDATE' | 'ERROR';
  sku: string;
  barcode: string | null;
  name: string;
  sellingPrice: number;
  purchaseCost: number | null;
  unit: string;
  error?: string;
};

/**
 * Preview or commit a catalog import. Rows match existing products by SKU, then barcode, then (rows without codes)
 * exact name; rows without any code get a deterministic SKU, so re-running the same file never duplicates products.
 * Stock quantities are never written here — opening balances go through an authorized stock movement.
 */
export async function previewOrCommitProductImport(params: {
  companyId: string;
  rows: Record<string, unknown>[];
  mapping: ProductImportMapping;
  commit: boolean;
}) {
  const { companyId, rows, mapping, commit } = params;
  const existingProducts = await prisma.product.findMany({
    where: { companyId },
    select: { id: true, sku: true, barcode: true, name: true, status: true, variants: true },
  });
  type Existing = { id: string; sku: string; barcode: string | null; name: string; status: string };
  const bySku = new Map<string, Existing>(existingProducts.map((p) => [p.sku.toLowerCase(), p]));
  const byBarcode = new Map<string, Existing>(
    existingProducts.filter((p) => p.barcode && p.status !== 'ARCHIVED').map((p) => [p.barcode!.trim().toLowerCase(), p]),
  );
  const nameCounts = new Map<string, number>();
  for (const p of existingProducts) if (p.status !== 'ARCHIVED') nameCounts.set(p.name.trim().toLowerCase(), (nameCounts.get(p.name.trim().toLowerCase()) ?? 0) + 1);
  const byName = new Map<string, Existing>(
    existingProducts.filter((p) => p.status !== 'ARCHIVED' && nameCounts.get(p.name.trim().toLowerCase()) === 1).map((p) => [p.name.trim().toLowerCase(), p]),
  );
  // Variant codes belong to their product: a row may not take one over for another product.
  const variantOwner = new Map<string, Existing>();
  for (const p of existingProducts) {
    if (p.status === 'ARCHIVED') continue;
    for (const v of normalizeVariants(p.variants)) {
      if (v.sku) variantOwner.set(v.sku.toLowerCase(), p);
      if (v.barcode) variantOwner.set(v.barcode.toLowerCase(), p);
    }
  }

  const existingCategories = await prisma.productCategory.findMany({
    where: { companyId },
    select: { id: true, name: true },
  });
  const catByName = new Map(existingCategories.map((c) => [c.name.trim().toLowerCase(), c.id]));

  const seenSkus = new Set<string>();
  const seenBarcodes = new Set<string>();
  const preview: ImportRow[] = [];

  let created = 0;
  let updated = 0;

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const str = (col?: string) => (col ? String(r[col] ?? '').trim() : '');
    const num = (col?: string) => {
      if (!col) return null;
      const v = String(r[col] ?? '').replace(/[$,\s៛]/g, '');
      if (!v) return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : NaN;
    };

    const name = str(mapping.name);
    const rawBarcode = str(mapping.barcode) || null;
    let sku = str(mapping.sku);
    const sellingPrice = num(mapping.sellingPrice);
    const purchaseCost = num(mapping.purchaseCost);
    const unit = str(mapping.unit) || 'pcs';
    const nameKm = str(mapping.nameKm) || null;
    const supplierName = str(mapping.supplierName) || null;
    const categoryName = str(mapping.category) || null;
    const taxClass = parseTaxClass(str(mapping.taxClass));
    const err = (error: string) => preview.push({ rowIndex: i + 2, action: 'ERROR', sku, barcode: rawBarcode, name, sellingPrice: sellingPrice && !Number.isNaN(sellingPrice) ? sellingPrice : 0, purchaseCost: null, unit, error });

    if (!name) {
      err('Product name is required');
      continue;
    }
    if (sellingPrice !== null && (Number.isNaN(sellingPrice) || sellingPrice < 0)) {
      err('Invalid selling price');
      continue;
    }
    if (purchaseCost !== null && (Number.isNaN(purchaseCost) || purchaseCost < 0)) {
      err('Invalid cost price');
      continue;
    }
    if (taxClass === 'INVALID') {
      err('Tax class must be STANDARD_10, EXEMPT or ZERO_RATED');
      continue;
    }
    if (rawBarcode && isPaymentQrPayload(rawBarcode)) {
      err('Payment QR cannot be used as product barcode');
      continue;
    }
    if (rawBarcode && /e\+/i.test(rawBarcode)) {
      err(`Barcode "${rawBarcode}" was saved by Excel in scientific notation — format the column as Text and export again`);
      continue;
    }

    const barKey = rawBarcode?.toLowerCase() ?? null;
    const matchedByBar = barKey ? byBarcode.get(barKey) : undefined;
    let matchedByName: Existing | undefined;
    if (!sku) {
      if (matchedByBar) sku = matchedByBar.sku;
      else if (!rawBarcode && byName.get(name.toLowerCase())) {
        matchedByName = byName.get(name.toLowerCase());
        sku = matchedByName!.sku;
      } else sku = rawBarcode ? `SKU-${rawBarcode.replace(/[^A-Za-z0-9]/g, '').toUpperCase().slice(0, 40)}` : deterministicImportSku(name);
    }
    const skuKey = sku.toLowerCase();

    if (seenSkus.has(skuKey)) {
      err(`Duplicate SKU "${sku}" in file`);
      continue;
    }
    if (barKey && seenBarcodes.has(barKey)) {
      err(`Duplicate barcode "${rawBarcode}" in file`);
      continue;
    }
    seenSkus.add(skuKey);
    if (barKey) seenBarcodes.add(barKey);

    const matchedBySku = bySku.get(skuKey);
    if (matchedBySku && matchedByBar && matchedBySku.id !== matchedByBar.id) {
      err(`Barcode "${rawBarcode}" already belongs to another product (${matchedByBar.sku})`);
      continue;
    }
    const target = matchedBySku ?? matchedByBar ?? matchedByName;
    if (target && target.status === 'ARCHIVED') {
      err(`SKU "${target.sku}" belongs to an archived product — restore it first`);
      continue;
    }
    // A code may not collide with another product's SKU / barcode / variant codes.
    const otherSkuOwner = barKey ? bySku.get(barKey) : undefined;
    if (otherSkuOwner && otherSkuOwner.id !== target?.id && otherSkuOwner.status !== 'ARCHIVED') {
      err(`Barcode "${rawBarcode}" is the SKU of another product (${otherSkuOwner.sku})`);
      continue;
    }
    const otherBarOwner = byBarcode.get(skuKey);
    if (otherBarOwner && otherBarOwner.id !== target?.id) {
      err(`SKU "${sku}" is the barcode of another product (${otherBarOwner.sku})`);
      continue;
    }
    const vOwner = (barKey && variantOwner.get(barKey)) || variantOwner.get(skuKey);
    if (vOwner && vOwner.id !== target?.id) {
      err(`Code is already a variant code of "${vOwner.name}" (${vOwner.sku})`);
      continue;
    }

    const action: 'CREATE' | 'UPDATE' = target ? 'UPDATE' : 'CREATE';
    const row: ImportRow = { rowIndex: i + 2, action, sku: target ? target.sku : sku, barcode: rawBarcode, name, sellingPrice: sellingPrice ?? 0, purchaseCost, unit };

    if (commit) {
      try {
        let categoryId: string | undefined;
        if (categoryName) {
          const cKey = categoryName.toLowerCase();
          categoryId = catByName.get(cKey);
          if (!categoryId) {
            const newCat = await prisma.productCategory.create({ data: { companyId, name: categoryName } });
            categoryId = newCat.id;
            catByName.set(cKey, newCat.id);
          }
        }
        const barcodeFormat = rawBarcode ? detectBarcodeFormat(rawBarcode) : undefined;

        if (target) {
          // Never overwrite stockQty during catalog import!
          await prisma.product.update({
            where: { id: target.id },
            data: {
              name,
              ...(nameKm ? { nameKm } : {}),
              ...(rawBarcode ? { barcode: rawBarcode, barcodeFormat } : {}),
              ...(sellingPrice !== null ? { sellingPrice } : {}),
              ...(purchaseCost !== null ? { purchaseCost } : {}),
              ...(str(mapping.unit) ? { unit } : {}),
              ...(supplierName ? { supplierName } : {}),
              ...(categoryId ? { categoryId } : {}),
              ...(taxClass ? { taxClass } : {}),
            },
          });
          updated++;
        } else {
          const slugBase = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'item';
          await assertPlanCount(companyId, 'products');
          const createdProd = await prisma.product.create({
            data: {
              companyId,
              sku,
              slug: `${slugBase}-${sku.toLowerCase().replace(/[^a-z0-9]+/g, '').slice(-10)}`,
              barcode: rawBarcode,
              barcodeFormat: barcodeFormat ?? null,
              name,
              nameKm,
              sellingPrice: sellingPrice ?? 0,
              purchaseCost,
              unit,
              supplierName,
              categoryId: categoryId ?? null,
              taxClass: taxClass ?? 'STANDARD_10',
              stockQty: 0,
              trackInventory: true,
            },
          });
          const entry = { id: createdProd.id, sku: createdProd.sku, barcode: createdProd.barcode, name: createdProd.name, status: createdProd.status };
          bySku.set(skuKey, entry);
          if (barKey) byBarcode.set(barKey, entry);
          created++;
        }
      } catch (e) {
        err(isUniqueViolation(e) ? 'Code clashes with an existing product (changed since preview) — re-run the preview' : (e as Error).message || 'Could not save row');
        continue;
      }
    }
    preview.push(row);
  }

  const errorRows = preview.filter((p) => p.action === 'ERROR');
  return {
    totalRows: rows.length,
    createCount: preview.filter((p) => p.action === 'CREATE').length,
    updateCount: preview.filter((p) => p.action === 'UPDATE').length,
    errorCount: errorRows.length,
    committed: commit ? { created, updated, errors: errorRows.length } : null,
    rows: preview.sort((a, b) => a.rowIndex - b.rowIndex).slice(0, 1000),
    errors: errorRows.map((e) => ({ rowIndex: e.rowIndex, sku: e.sku, barcode: e.barcode, name: e.name, error: e.error ?? '' })),
  };
}

// ───────────────────────── Phase 12: Inventory operations insights ─────────────────────────

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Operational inventory & product-sales figures for the BI workspace. Built only from persisted business records —
 * stock movements, confirmed sales orders and approved stock counts — never from scan attempts.
 */
export async function inventoryOperationsSummary(companyId: string, opts: { from?: Date; to?: Date } = {}) {
  const to = opts.to ?? new Date();
  const from = opts.from ?? new Date(to.getTime() - 30 * 86400000);

  const [movementAgg, receiptsCount, products, countLines, salesByProduct, salesTrend] = await Promise.all([
    prisma.$queryRaw<{ movement_type: string; units_in: bigint | null; units_out: bigint | null; value: number | null; n: bigint }[]>`
      SELECT movement_type,
             SUM(CASE WHEN quantity_delta > 0 THEN quantity_delta ELSE 0 END) AS units_in,
             SUM(CASE WHEN quantity_delta < 0 THEN -quantity_delta ELSE 0 END) AS units_out,
             SUM(COALESCE(total_cost, 0)) AS value, COUNT(*) AS n
      FROM app.inventory_movements
      WHERE company_id = ${companyId}::uuid AND created_at >= ${from} AND created_at <= ${to}
        AND movement_type IN ('RECEIPT', 'ADJUSTMENT', 'DAMAGED')
      GROUP BY movement_type`,
    prisma.goodsReceipt.count({ where: { companyId, status: 'CONFIRMED', confirmedAt: { gte: from, lte: to } } }),
    prisma.product.findMany({
      where: { companyId, status: { not: 'ARCHIVED' }, trackInventory: true },
      select: { id: true, sku: true, name: true, stockQty: true, reservedQty: true, lowStockThreshold: true, purchaseCost: true },
    }),
    prisma.stockCountLine.findMany({
      where: { session: { companyId, status: 'APPROVED', approvedAt: { gte: from, lte: to } } },
      select: { expectedQty: true, countedQty: true, variance: true },
    }),
    prisma.$queryRaw<{ product_id: string | null; name: string; qty: bigint; revenue: number }[]>`
      SELECT i.product_id, MAX(i.product_name) AS name, SUM(i.quantity) AS qty, SUM(i.line_total) AS revenue
      FROM app.sales_order_items i JOIN app.sales_orders o ON o.id = i.order_id
      WHERE o.company_id = ${companyId}::uuid AND o.status IN ('CONFIRMED', 'FULFILLED')
        AND o.order_date >= ${from} AND o.order_date <= ${to}
      GROUP BY i.product_id ORDER BY revenue DESC LIMIT 10`,
    prisma.$queryRaw<{ day: Date; qty: bigint; revenue: number }[]>`
      SELECT date_trunc('day', o.order_date) AS day, SUM(i.quantity) AS qty, SUM(i.line_total) AS revenue
      FROM app.sales_order_items i JOIN app.sales_orders o ON o.id = i.order_id
      WHERE o.company_id = ${companyId}::uuid AND o.status IN ('CONFIRMED', 'FULFILLED')
        AND o.order_date >= ${from} AND o.order_date <= ${to}
      GROUP BY 1 ORDER BY 1`,
  ]);

  const mv = (t: string) => movementAgg.find((m) => m.movement_type === t);
  const receipt = mv('RECEIPT');
  const adj = mv('ADJUSTMENT');
  const dmg = mv('DAMAGED');
  const lowStock = products
    .map((p) => ({ id: p.id, sku: p.sku, name: p.name, available: p.stockQty - p.reservedQty, threshold: p.lowStockThreshold }))
    .filter((p) => p.available <= p.threshold)
    .sort((a, b) => a.available - b.available);
  const expectedUnits = countLines.reduce((s, l) => s + Math.max(0, l.expectedQty), 0);
  const absVariance = countLines.reduce((s, l) => s + Math.abs(l.variance), 0);
  const exactLines = countLines.filter((l) => l.variance === 0).length;

  return {
    period: { from: from.toISOString(), to: to.toISOString() },
    stockReceived: { receipts: receiptsCount, units: Number(receipt?.units_in ?? 0), valueUsd: r2(Number(receipt?.value ?? 0)) },
    adjustments: {
      movements: Number(adj?.n ?? 0) + Number(dmg?.n ?? 0),
      unitsAdded: Number(adj?.units_in ?? 0),
      unitsRemoved: Number(adj?.units_out ?? 0) + Number(dmg?.units_out ?? 0),
      valueUsd: r2(Number(adj?.value ?? 0) + Number(dmg?.value ?? 0)),
    },
    lowStock: { count: lowStock.length, items: lowStock.slice(0, 10) },
    stockAccuracy: {
      countedLines: countLines.length,
      exactLines,
      lineAccuracyPct: countLines.length ? r2((exactLines / countLines.length) * 100) : null,
      unitAccuracyPct: expectedUnits ? r2(Math.max(0, 1 - absVariance / expectedUnits) * 100) : null,
      absVarianceUnits: absVariance,
    },
    inventoryValuationUsd: r2(products.reduce((s, p) => s + p.stockQty * (p.purchaseCost ?? 0), 0)),
    salesByProduct: salesByProduct.map((s) => ({ productId: s.product_id, name: s.name, quantity: Number(s.qty), revenueUsd: r2(Number(s.revenue)) })),
    salesTrend: salesTrend.map((s) => ({ day: new Date(s.day).toISOString().slice(0, 10), quantity: Number(s.qty), revenueUsd: r2(Number(s.revenue)) })),
    definitions: {
      stockReceived: 'Confirmed goods receipts and their RECEIPT stock movements in the period (units and cost).',
      adjustments: 'ADJUSTMENT and DAMAGED stock movements in the period, including approved stock counts.',
      lowStock: 'Active stock-tracked products whose available quantity (stock − reserved) is at or below their low-stock threshold.',
      stockAccuracy: 'From approved stock counts: share of counted lines with zero variance, and 1 − |variance| ÷ expected units.',
      inventoryValuation: 'Current stock × purchase cost of active stock-tracked products.',
      salesByProduct: 'Line totals (after line discounts, before order discount and VAT) of confirmed/fulfilled orders, by product.',
    },
  };
}
