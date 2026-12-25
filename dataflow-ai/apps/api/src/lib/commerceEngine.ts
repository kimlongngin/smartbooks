import crypto from 'node:crypto';
import { reportPostingFailure } from './postingGaps';
import type { Prisma as P } from '@dataflow/database';
import { prisma, HttpError } from './core';
import { ensureWorkspaceDocumentPresets, nextDocumentNumber } from './documentStudioEngine';
import {
  computeTrialBalance,
  postCommercePaymentToLedger,
  postInventoryMovementToLedger,
  postSalesOrderInvoiceToLedger,
  reverseSalesOrderInLedger,
} from './accountingEngine';
import { salesDocLines } from './salesDiscountEngine';

// ───────────────────────── AES-256-GCM Token Encryption ─────────────────────────

function getEncryptionKey(): Buffer {
  const secret = process.env.SESSION_SECRET || process.env.META_APP_SECRET || 'nexora-dev-encryption-key-change-me';
  return crypto.createHash('sha256').update(secret).digest();
}

export function encryptToken(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getEncryptionKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${enc.toString('base64')}`;
}

export function decryptToken(payload: string): string {
  const [ivB64, tagB64, dataB64] = payload.split('.');
  if (!ivB64 || !tagB64 || !dataB64) throw new Error('Invalid encrypted token');
  const decipher = crypto.createDecipheriv('aes-256-gcm', getEncryptionKey(), Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
}

export function slugifyProduct(name: string, sku: string): string {
  const base = `${name}-${sku}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return base || `prod-${Date.now().toString(36)}`;
}

// ───────────────────────── Transaction-Safe Inventory Engine ─────────────────────────

export type InventoryMovementKind =
  | 'OPENING'
  | 'RECEIPT'
  | 'SALE_ISSUE'
  | 'RETURN'
  | 'SUPPLIER_RETURN'
  | 'DAMAGED'
  | 'ADJUSTMENT'
  | 'TRANSFER';

const REASON_REQUIRED_TYPES = new Set<InventoryMovementKind>(['ADJUSTMENT', 'DAMAGED', 'SUPPLIER_RETURN', 'TRANSFER']);
const OUTFLOW_TYPES = new Set<InventoryMovementKind>(['SALE_ISSUE', 'SUPPLIER_RETURN', 'DAMAGED']);

/** Computes exact per-warehouse quantities for a single product from its movement ledger. */
async function computeProductWarehouseBalances(
  db: Pick<typeof prisma, 'inventoryMovement'>,
  companyId: string,
  productId: string,
  defaultWarehouse: string,
  totalOnHand: number,
): Promise<Map<string, number>> {
  const mvs = await db.inventoryMovement.findMany({
    where: { companyId, productId },
    select: { movementType: true, quantityDelta: true, warehouse: true, targetWarehouse: true },
  });
  const map = new Map<string, number>();
  for (const m of mvs) {
    const wh = (m.warehouse || defaultWarehouse || 'Main Warehouse').trim();
    if (m.movementType === 'TRANSFER' && m.targetWarehouse) {
      const dst = m.targetWarehouse.trim();
      const qty = Math.abs(m.quantityDelta);
      map.set(wh, (map.get(wh) ?? 0) - qty);
      map.set(dst, (map.get(dst) ?? 0) + qty);
    } else {
      map.set(wh, (map.get(wh) ?? 0) + m.quantityDelta);
    }
  }
  const sum = [...map.values()].reduce((s, v) => s + v, 0);
  const diff = totalOnHand - sum;
  if (diff !== 0 || map.size === 0) {
    const def = (defaultWarehouse || 'Main Warehouse').trim();
    map.set(def, (map.get(def) ?? 0) + diff);
  }
  return map;
}

export interface InventoryMovementInput {
  productId: string;
  movementType: InventoryMovementKind;
  quantityDelta: number;
  unitCost?: number | null;
  warehouse?: string;
  targetWarehouse?: string | null;
  reason?: string | null;
  referenceType?: string;
  referenceId?: string;
  idempotencyKey?: string;
  notes?: string;
  actorId?: string;
  actorName?: string;
  /**
   * Check that the source warehouse (not just the company total) holds enough stock for outflows
   * (TRANSFER, DAMAGED, SUPPLIER_RETURN, negative ADJUSTMENT). Default true. Physical counts pass false:
   * a count records reality, so it must be able to correct a warehouse even when the system figure is wrong.
   * Sales issues are checked at company level only, because orders do not choose a warehouse yet.
   */
  enforceWarehouseStock?: boolean;
  /** Only the stock-transfer workflow may post into / out of the system TRANSIT warehouse. */
  allowTransitWarehouse?: boolean;
}

type MovementTx = Pick<P.TransactionClient, 'inventoryMovement' | 'product' | 'warehouse' | '$queryRaw'>;

const WAREHOUSE_CHECKED_OUTFLOWS = new Set<InventoryMovementKind>(['TRANSFER', 'DAMAGED', 'SUPPLIER_RETURN', 'ADJUSTMENT']);

/** Refuses postings to deactivated warehouses, and to the TRANSIT warehouse outside the transfer workflow. */
async function assertWarehouseUsable(tx: MovementTx, companyId: string, name: string, allowTransit: boolean) {
  const wh = await tx.warehouse.findUnique({
    where: { companyId_name: { companyId, name } },
    select: { isActive: true, type: true },
  });
  if (!wh) return; // unknown names are created by the database on commit (legacy free-text behaviour)
  if (wh.type === 'TRANSIT' && !allowTransit) {
    throw new HttpError(422, `"${name}" is the system in-transit location; use a stock transfer to move goods through it.`);
  }
  if (!wh.isActive) throw new HttpError(422, `Warehouse "${name}" is deactivated.`);
}

/**
 * Posts one inventory movement inside the caller's transaction: row-locks the product (`SELECT ... FOR UPDATE`),
 * enforces company-level and per-warehouse negative-stock protection and mandatory reasons, and applies
 * weighted-average costing. GL posting is NOT done here — call postInventoryMovementGl after commit.
 */
export async function postInventoryMovementTx(tx: MovementTx, companyId: string, opts: InventoryMovementInput) {
  // Re-check idempotency inside transaction to prevent concurrent duplicates
  if (opts.idempotencyKey) {
    const dup = await tx.inventoryMovement.findUnique({
      where: { companyId_idempotencyKey: { companyId, idempotencyKey: opts.idempotencyKey } },
    });
    if (dup) return { movement: dup, productName: '', isDuplicate: true };
  }

  const cleanReason = (opts.reason || opts.notes || '').trim();
  if (REASON_REQUIRED_TYPES.has(opts.movementType) && cleanReason.length < 3) {
    throw new HttpError(422, `A reason (at least 3 characters) is required for ${opts.movementType} stock movements.`);
  }

  // Normalize sign for strict movement types
  const signedDelta =
    opts.movementType === 'TRANSFER'
      ? Math.abs(opts.quantityDelta)
      : OUTFLOW_TYPES.has(opts.movementType)
        ? -Math.abs(opts.quantityDelta)
        : opts.movementType === 'OPENING' || opts.movementType === 'RECEIPT' || opts.movementType === 'RETURN'
          ? Math.abs(opts.quantityDelta)
          : opts.quantityDelta;

  // Acquire PostgreSQL row-level lock to serialize concurrent stock changes for this product
  const lockedRows = await tx.$queryRaw<
    { id: string; name: string; stock_qty: number; reserved_qty: number; track_inventory: boolean; allow_negative_stock: boolean; purchase_cost: number | null; default_warehouse: string }[]
  >`SELECT id, name, stock_qty, reserved_qty, track_inventory, allow_negative_stock, purchase_cost, default_warehouse FROM app.products WHERE id = ${opts.productId}::uuid AND company_id = ${companyId}::uuid FOR UPDATE`;

  const prod = lockedRows[0];
  if (!prod) throw new HttpError(404, 'Product not found');

  const srcWarehouse = opts.warehouse?.trim() || prod.default_warehouse || 'Main Warehouse';
  const dstWarehouse = opts.targetWarehouse?.trim() || null;
  const allowTransit = opts.allowTransitWarehouse === true;
  await assertWarehouseUsable(tx, companyId, srcWarehouse, allowTransit);

  if (opts.movementType === 'TRANSFER') {
    if (!dstWarehouse) {
      throw new HttpError(422, 'Target warehouse is required for stock transfers.');
    }
    if (dstWarehouse.toLowerCase() === srcWarehouse.toLowerCase()) {
      throw new HttpError(422, 'Target warehouse must be different from the source warehouse.');
    }
    await assertWarehouseUsable(tx, companyId, dstWarehouse, allowTransit);
  }

  // Per-warehouse availability for outflows. Computed from the ledger inside this transaction (so it includes
  // this transaction's own earlier movements), using the same rule as the stock_balances trigger.
  const warehouseOutQty =
    opts.movementType === 'TRANSFER'
      ? Math.abs(signedDelta)
      : (WAREHOUSE_CHECKED_OUTFLOWS.has(opts.movementType) || (opts.movementType === 'SALE_ISSUE' && !!opts.warehouse)) && signedDelta < 0
        ? -signedDelta
        : 0;
  if (warehouseOutQty > 0 && prod.track_inventory && !prod.allow_negative_stock && opts.enforceWarehouseStock !== false) {
    const whBalances = await computeProductWarehouseBalances(tx, companyId, prod.id, prod.default_warehouse || 'Main Warehouse', prod.stock_qty);
    const srcAvail = whBalances.get(srcWarehouse) ?? 0;
    if (srcAvail < warehouseOutQty) {
      throw new HttpError(
        409,
        `Insufficient stock in "${srcWarehouse}" for ${prod.name} (available in warehouse: ${srcAvail}, requested: ${warehouseOutQty})`,
      );
    }
  }

  const nextQty = opts.movementType === 'TRANSFER' ? prod.stock_qty : prod.stock_qty + signedDelta;
  if (opts.movementType !== 'TRANSFER' && prod.track_inventory && !prod.allow_negative_stock && nextQty < 0) {
    throw new HttpError(
      409,
      `Insufficient stock for ${prod.name} (on-hand: ${prod.stock_qty}, requested change: ${signedDelta})`,
    );
  }

  const effectiveUnitCost = opts.unitCost !== undefined && opts.unitCost !== null ? Number(opts.unitCost) : prod.purchase_cost;
  const totalCost =
    effectiveUnitCost !== null && effectiveUnitCost !== undefined && opts.movementType !== 'TRANSFER'
      ? Math.round(Math.abs(signedDelta) * effectiveUnitCost * 100) / 100
      : null;

  // Weighted Average Cost (WAC / Moving Average Cost) on Purchase Receipts
  let nextPurchaseCost: number | undefined;
  if (opts.movementType === 'RECEIPT' && effectiveUnitCost !== null && effectiveUnitCost !== undefined && effectiveUnitCost >= 0) {
    const oldQty = Math.max(0, prod.stock_qty);
    const receiptQty = Math.abs(signedDelta);
    if (oldQty > 0 && prod.purchase_cost !== null && prod.purchase_cost !== undefined) {
      const wac = (oldQty * prod.purchase_cost + receiptQty * effectiveUnitCost) / (oldQty + receiptQty);
      nextPurchaseCost = Math.round(wac * 100) / 100;
    } else {
      nextPurchaseCost = Math.round(effectiveUnitCost * 100) / 100;
    }
  } else if (opts.movementType === 'OPENING' && effectiveUnitCost !== null && effectiveUnitCost !== undefined && prod.purchase_cost === null) {
    nextPurchaseCost = Math.round(effectiveUnitCost * 100) / 100;
  }

  if (opts.movementType !== 'TRANSFER') {
    await tx.product.update({
      where: { id: prod.id },
      data: {
        stockQty: nextQty,
        ...(nextPurchaseCost !== undefined ? { purchaseCost: nextPurchaseCost } : {}),
      },
    });
  }

  const movement = await tx.inventoryMovement.create({
    data: {
      companyId,
      productId: prod.id,
      movementType: opts.movementType,
      quantityDelta: signedDelta,
      balanceAfter: nextQty,
      unitCost: effectiveUnitCost ?? null,
      totalCost,
      warehouse: srcWarehouse,
      targetWarehouse: dstWarehouse,
      reason: cleanReason || null,
      referenceType: opts.referenceType ?? null,
      referenceId: opts.referenceId ?? null,
      idempotencyKey: opts.idempotencyKey ?? null,
      notes: opts.notes ?? null,
      createdById: opts.actorId ?? null,
      createdByName: opts.actorName ?? null,
    },
  });

  return { movement, productName: prod.name, isDuplicate: false };
}

/** Posts the GL valuation entry for a committed movement (no-op when it carries no cost). Never throws. */
export async function postInventoryMovementGl(
  companyId: string,
  posted: { movement: P.InventoryMovementGetPayload<object>; productName: string; isDuplicate: boolean },
  actorId?: string,
  actorName?: string,
) {
  if (posted.isDuplicate || !posted.movement.totalCost || posted.movement.totalCost <= 0) return;
  const je = await postInventoryMovementToLedger(companyId, posted.movement, posted.productName, actorId, actorName).catch(() => null);
  if (je) {
    await prisma.inventoryMovement.update({ where: { id: posted.movement.id }, data: { journalEntryId: je.id } }).catch(() => {});
  }
}

/**
 * Atomic, row-locked, idempotent single inventory movement (own transaction) + GL valuation posting.
 */
export async function applyInventoryMovement(companyId: string, opts: InventoryMovementInput) {
  if (opts.idempotencyKey) {
    const existing = await prisma.inventoryMovement.findUnique({
      where: { companyId_idempotencyKey: { companyId, idempotencyKey: opts.idempotencyKey } },
    });
    if (existing) return existing;
  }
  const result = await prisma.$transaction((tx) => postInventoryMovementTx(tx, companyId, opts));
  await postInventoryMovementGl(companyId, result, opts.actorId, opts.actorName);
  return result.movement;
}

/** Supports partial or full fulfillment of a Sales Order with atomic stock deduction and idempotency. */
export async function fulfillOrderItemsIdempotent(
  companyId: string,
  orderId: string,
  fulfillments: { orderItemId: string; quantity: number }[],
  actorId?: string,
  actorName?: string,
) {
  const order = await prisma.salesOrder.findFirst({
    where: { id: orderId, companyId },
    include: { items: true },
  });
  if (!order) throw new HttpError(404, 'Sales order not found');
  if (order.status === 'CANCELLED' || order.status === 'REFUNDED') {
    throw new HttpError(409, `Cannot fulfill a ${order.status} order`);
  }

  const itemMap = new Map(order.items.map((it) => [it.id, it]));
  const fulfilFrom = await orderWarehouseName(companyId, order.warehouseId);
  for (const reqItem of fulfillments) {
    const item = itemMap.get(reqItem.orderItemId);
    if (!item) throw new HttpError(404, `Order item ${reqItem.orderItemId} not found`);
    const remaining = item.quantity - item.fulfilledQty;
    if (reqItem.quantity <= 0 || reqItem.quantity > remaining) {
      throw new HttpError(422, `Invalid fulfillment qty for ${item.productName} (remaining: ${remaining})`);
    }
    if (item.productId) {
      await applyInventoryMovement(companyId, {
        productId: item.productId,
        movementType: 'SALE_ISSUE',
        quantityDelta: -Math.abs(reqItem.quantity),
        unitCost: item.unitCost,
        ...(fulfilFrom ? { warehouse: fulfilFrom } : {}),
        referenceType: 'SALES_FULFILLMENT',
        referenceId: order.id,
        idempotencyKey: `fulfill:${order.id}:${item.id}:${item.fulfilledQty + reqItem.quantity}`,
        notes: `Fulfilled ${reqItem.quantity} unit(s) for ${order.orderNumber}`,
        actorId,
        actorName,
      });
    }
    await prisma.salesOrderItem.update({
      where: { id: item.id },
      data: { fulfilledQty: item.fulfilledQty + reqItem.quantity },
    });
  }

  const refreshed = await prisma.salesOrder.findFirst({ where: { id: order.id }, include: { items: true } });
  const allFulfilled = (refreshed?.items ?? []).every((i) => i.fulfilledQty >= i.quantity);
  const anyFulfilled = (refreshed?.items ?? []).some((i) => i.fulfilledQty > 0);
  const nextFulfillmentStatus = allFulfilled ? 'DELIVERED' : anyFulfilled ? 'PARTIAL' : 'UNFULFILLED';

  return prisma.salesOrder.update({
    where: { id: order.id },
    data: {
      fulfillmentStatus: nextFulfillmentStatus,
      stockDeducted: anyFulfilled,
      status: allFulfilled ? 'FULFILLED' : order.status === 'PENDING' ? 'CONFIRMED' : order.status,
    },
    include: { items: true },
  });
}

/**
 * Pay-first orders (web chat) hold their items: each tracked product's reservedQty goes up by the quantity, only if
 * that much is still available (or the product may go negative). All items or none; returns false when any is short.
 */
export async function placeStockHold(companyId: string, orderId: string, until: Date): Promise<boolean> {
  const order = await prisma.salesOrder.findFirst({ where: { id: orderId, companyId }, include: { items: true } });
  if (!order) throw new HttpError(404, 'Sales order not found');
  if (order.stockHeld || order.stockDeducted) return true;
  const qty = new Map<string, number>();
  for (const it of order.items) if (it.productId) qty.set(it.productId, (qty.get(it.productId) ?? 0) + it.quantity);
  try {
    await prisma.$transaction(async (tx) => {
      for (const [productId, q] of qty) {
        const n = await tx.$executeRaw`
          UPDATE "app"."products" SET "reserved_qty" = "reserved_qty" + ${q}
          WHERE "id" = ${productId}::uuid AND "company_id" = ${companyId}::uuid AND "track_inventory" = true
            AND ("allow_negative_stock" = true OR "stock_qty" - "reserved_qty" >= ${q})`;
        if (n === 0) {
          const p = await tx.product.findFirst({ where: { id: productId, companyId }, select: { trackInventory: true } });
          if (!p || p.trackInventory) throw new HttpError(409, 'OUT_OF_STOCK');
        }
      }
      const flagged = await tx.salesOrder.updateMany({ where: { id: orderId, stockHeld: false, stockDeducted: false }, data: { stockHeld: true, stockHoldUntil: until } });
      if (flagged.count !== 1) throw new HttpError(409, 'ALREADY_HELD');
    });
    return true;
  } catch (e) {
    if (e instanceof HttpError && e.message === 'OUT_OF_STOCK') return false;
    if (e instanceof HttpError && e.message === 'ALREADY_HELD') return true;
    throw e;
  }
}

/** Gives a held order's items back. Idempotent: true only for the one call that released it. */
export async function releaseStockHold(companyId: string, orderId: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const cleared = await tx.salesOrder.updateMany({ where: { id: orderId, companyId, stockHeld: true }, data: { stockHeld: false, stockHoldUntil: null } });
    if (cleared.count !== 1) return false;
    const items = await tx.salesOrderItem.findMany({ where: { orderId }, select: { productId: true, quantity: true } });
    for (const it of items) {
      if (!it.productId) continue;
      await tx.$executeRaw`
        UPDATE "app"."products" SET "reserved_qty" = GREATEST(0, "reserved_qty" - ${it.quantity})
        WHERE "id" = ${it.productId}::uuid AND "company_id" = ${companyId}::uuid AND "track_inventory" = true`;
    }
    return true;
  });
}

/** Name of the warehouse a sale uses (stock movements still name their warehouse), or null for product defaults. */
export async function orderWarehouseName(companyId: string, warehouseId: string | null | undefined): Promise<string | null> {
  if (!warehouseId) return null;
  const wh = await prisma.warehouse.findFirst({ where: { id: warehouseId, companyId }, select: { name: true } });
  return wh?.name ?? null;
}

export async function deductOrderStockIdempotent(companyId: string, orderId: string, actorId?: string, actorName?: string) {
  // A held order's items move from "reserved" to "issued".
  await releaseStockHold(companyId, orderId);
  const order = await prisma.salesOrder.findFirst({
    where: { id: orderId, companyId },
    include: { items: true },
  });
  if (!order) throw new HttpError(404, 'Sales order not found');
  if (order.stockDeducted) return order;
  const fromWarehouse = await orderWarehouseName(companyId, order.warehouseId);

  for (const item of order.items) {
    if (!item.productId) continue;
    const prod = await prisma.product.findFirst({ where: { id: item.productId, companyId } });
    if (!prod || !prod.trackInventory) continue;
    const toIssue = Math.max(0, item.quantity - item.fulfilledQty);
    if (toIssue <= 0) continue;
    await applyInventoryMovement(companyId, {
      productId: prod.id,
      movementType: 'SALE_ISSUE',
      quantityDelta: -Math.abs(toIssue),
      unitCost: item.unitCost ?? prod.purchaseCost,
      ...(fromWarehouse ? { warehouse: fromWarehouse } : {}),
      referenceType: 'SALES_ORDER',
      referenceId: order.id,
      idempotencyKey: `sale-issue:${order.id}:${item.id}`,
      notes: `Stock issued for ${order.orderNumber}`,
      actorId,
      actorName,
    });
    await prisma.salesOrderItem.update({ where: { id: item.id }, data: { fulfilledQty: item.quantity } });
  }

  return prisma.salesOrder.update({ where: { id: order.id }, data: { stockDeducted: true, fulfillmentStatus: 'DELIVERED' } });
}

export async function restoreOrderStockIdempotent(companyId: string, orderId: string, actorId?: string, actorName?: string) {
  // A cancelled unpaid web chat order only held its items.
  await releaseStockHold(companyId, orderId);
  const order = await prisma.salesOrder.findFirst({
    where: { id: orderId, companyId },
    include: { items: true },
  });
  if (!order || !order.stockDeducted) return order;
  const backTo = await orderWarehouseName(companyId, order.warehouseId);

  for (const item of order.items) {
    if (!item.productId) continue;
    const restoreQty = item.fulfilledQty > 0 ? item.fulfilledQty : item.quantity;
    await applyInventoryMovement(companyId, {
      productId: item.productId,
      movementType: 'RETURN',
      quantityDelta: Math.abs(restoreQty),
      unitCost: item.unitCost,
      ...(backTo ? { warehouse: backTo } : {}),
      referenceType: 'ORDER_CANCEL',
      referenceId: order.id,
      idempotencyKey: `sale-return:${order.id}:${item.id}`,
      notes: `Stock restored from cancelled/refunded ${order.orderNumber}`,
      actorId,
      actorName,
    });
    await prisma.salesOrderItem.update({ where: { id: item.id }, data: { fulfilledQty: 0 } });
  }

  const updated = await prisma.salesOrder.update({ where: { id: order.id }, data: { stockDeducted: false, fulfillmentStatus: 'UNFULFILLED' } });
  await reverseSalesOrderInLedger(companyId, order.id, `Order ${order.orderNumber} cancelled`, actorId, actorName).catch((error) =>
    reportPostingFailure({ companyId, kind: 'REVERSAL', entityId: order.id, label: order.orderNumber, error }),
  );
  return updated;
}

/** Computes Inventory Dashboard KPIs, valuation, per-warehouse balances, live reservations, velocity & GL Account 1300 reconciliation. */
export async function computeInventoryDashboard(companyId: string) {
  const since30d = new Date(Date.now() - 30 * 86400 * 1000);
  const [products, movements, openOrderItems, tb] = await Promise.all([
    prisma.product.findMany({
      where: { companyId, status: { not: 'ARCHIVED' } },
      orderBy: { name: 'asc' },
      include: { category: { select: { name: true } } },
    }),
    prisma.inventoryMovement.findMany({
      where: { companyId },
      orderBy: { createdAt: 'desc' },
      take: 2000,
      include: { product: { select: { sku: true, name: true } } },
    }),
    prisma.salesOrderItem.findMany({
      where: {
        productId: { not: null },
        order: {
          companyId,
          stockDeducted: false,
          status: { notIn: ['CANCELLED', 'REFUNDED', 'FULFILLED'] },
        },
      },
      select: { productId: true, quantity: true, fulfilledQty: true },
    }),
    computeTrialBalance(companyId).catch(() => null),
  ]);

  // Live reserved quantities from unfulfilled open orders
  const liveReservedMap = new Map<string, number>();
  for (const oi of openOrderItems) {
    if (!oi.productId) continue;
    const rem = Math.max(0, oi.quantity - oi.fulfilledQty);
    if (rem > 0) liveReservedMap.set(oi.productId, (liveReservedMap.get(oi.productId) ?? 0) + rem);
  }

  // Per-warehouse balances + 30-day sales velocity + trends from movement ledger
  const whByProduct = new Map<string, Map<string, number>>();
  const sold30dMap = new Map<string, number>();
  const fastMap = new Map<string, { sku: string; name: string; unitsIssued: number }>();
  const trendMap = new Map<string, { date: string; inQty: number; outQty: number }>();

  for (const m of movements) {
    const wh = (m.warehouse || 'Main Warehouse').trim();
    let pWh = whByProduct.get(m.productId);
    if (!pWh) {
      pWh = new Map<string, number>();
      whByProduct.set(m.productId, pWh);
    }
    if (m.movementType === 'TRANSFER' && m.targetWarehouse) {
      const dst = m.targetWarehouse.trim();
      const qty = Math.abs(m.quantityDelta);
      pWh.set(wh, (pWh.get(wh) ?? 0) - qty);
      pWh.set(dst, (pWh.get(dst) ?? 0) + qty);
    } else {
      pWh.set(wh, (pWh.get(wh) ?? 0) + m.quantityDelta);
    }

    const day = m.createdAt.toISOString().slice(0, 10);
    const t = trendMap.get(day) ?? { date: day, inQty: 0, outQty: 0 };
    if (m.quantityDelta > 0 && m.movementType !== 'TRANSFER') t.inQty += m.quantityDelta;
    if (m.quantityDelta < 0) t.outQty += Math.abs(m.quantityDelta);
    trendMap.set(day, t);

    if (m.movementType === 'SALE_ISSUE') {
      const issued = Math.abs(m.quantityDelta);
      const f = fastMap.get(m.productId) ?? { sku: m.product.sku, name: m.product.name, unitsIssued: 0 };
      f.unitsIssued += issued;
      fastMap.set(m.productId, f);
      if (m.createdAt >= since30d) {
        sold30dMap.set(m.productId, (sold30dMap.get(m.productId) ?? 0) + issued);
      }
    }
  }

  let totalOnHand = 0;
  let totalReserved = 0;
  let totalStockValuation = 0;
  let productsMissingCost = 0;
  let outOfStockCount = 0;
  const warehouseTotals = new Map<string, { name: string; totalUnits: number; skuCount: number; valuation: number }>();

  const productRows = products.map((p) => {
    const onHand = p.stockQty;
    const reserved = Math.max(p.reservedQty, liveReservedMap.get(p.id) ?? 0);
    const available = Math.max(0, onHand - reserved);
    const unitCost = p.purchaseCost ?? 0;
    const stockValue = Math.round(onHand * unitCost * 100) / 100;

    // Reconcile per-warehouse map to product onHand
    const defWh = (p.defaultWarehouse || 'Main Warehouse').trim();
    const pWh = new Map(whByProduct.get(p.id) ?? []);
    const whSum = [...pWh.values()].reduce((s, v) => s + v, 0);
    const diff = onHand - whSum;
    if (diff !== 0 || pWh.size === 0) {
      pWh.set(defWh, (pWh.get(defWh) ?? 0) + diff);
    }
    const warehouseBalances = [...pWh.entries()]
      .filter(([, q]) => q !== 0 || pWh.size === 1)
      .map(([warehouse, qty]) => ({ warehouse, qty }))
      .sort((a, b) => b.qty - a.qty);

    if (p.trackInventory) {
      totalOnHand += onHand;
      totalReserved += reserved;
      totalStockValuation += stockValue;
      if (onHand > 0 && (p.purchaseCost === null || p.purchaseCost === undefined)) productsMissingCost += 1;
      for (const wb of warehouseBalances) {
        const cur = warehouseTotals.get(wb.warehouse) ?? { name: wb.warehouse, totalUnits: 0, skuCount: 0, valuation: 0 };
        cur.totalUnits += wb.qty;
        if (wb.qty > 0) cur.skuCount += 1;
        cur.valuation = Math.round((cur.valuation + wb.qty * unitCost) * 100) / 100;
        warehouseTotals.set(wb.warehouse, cur);
      }
    }

    const threshold = Math.max(p.lowStockThreshold, p.reorderLevel);
    const isOutOfStock = p.trackInventory && available <= 0;
    const lowStock = p.trackInventory && available <= threshold;
    if (isOutOfStock) outOfStockCount += 1;

    const sold30d = sold30dMap.get(p.id) ?? 0;
    const avgDailySales = Math.round((sold30d / 30) * 100) / 100;
    const daysOfCover = avgDailySales > 0 ? Math.round((available / avgDailySales) * 10) / 10 : null;
    const targetLevel = Math.max(threshold * 2, Math.ceil(avgDailySales * 14), 10);
    const suggestedReorderQty = lowStock ? Math.max(1, targetLevel - available) : 0;

    const stockStatus: 'OUT_OF_STOCK' | 'LOW_STOCK' | 'HEALTHY' | 'UNTRACKED' = !p.trackInventory
      ? 'UNTRACKED'
      : isOutOfStock
        ? 'OUT_OF_STOCK'
        : lowStock
          ? 'LOW_STOCK'
          : 'HEALTHY';

    return {
      id: p.id,
      sku: p.sku,
      barcode: p.barcode,
      name: p.name,
      nameKm: p.nameKm,
      shortCode: p.shortCode,
      unit: p.unit,
      supplierName: p.supplierName,
      categoryId: p.categoryId,
      category: p.category?.name ?? 'Uncategorized',
      warehouse: defWh,
      warehouseBalances,
      trackInventory: p.trackInventory,
      onHand,
      reserved,
      available,
      lowStockThreshold: p.lowStockThreshold,
      reorderLevel: p.reorderLevel,
      unitCost: p.purchaseCost,
      sellingPrice: p.sellingPrice,
      stockValue,
      lowStock,
      stockStatus,
      sold30d,
      avgDailySales,
      daysOfCover,
      suggestedReorderQty,
      allowNegativeStock: p.allowNegativeStock,
    };
  });

  totalStockValuation = Math.round(totalStockValuation * 100) / 100;
  // Every inventory account (built-in 1300 and any product-specific stock account)
  const glInventoryBalance = Math.round((tb?.rows.filter((r) => r.subType === 'INVENTORY').reduce((s, r) => s + (r.balance ?? 0), 0) ?? 0) * 100) / 100;
  const valuationVariance = Math.round((totalStockValuation - glInventoryBalance) * 100) / 100;
  const isReconciled = Math.abs(valuationVariance) < 0.01;

  return {
    kpis: {
      totalProducts: products.length,
      totalOnHand,
      totalReserved,
      totalAvailable: Math.max(0, totalOnHand - totalReserved),
      lowStockCount: productRows.filter((p) => p.lowStock).length,
      outOfStockCount,
      totalStockValuation,
      glInventoryBalance,
      valuationVariance,
      isReconciled,
      productsMissingCost,
    },
    warehouses: [...warehouseTotals.values()].sort((a, b) => b.totalUnits - a.totalUnits),
    products: productRows,
    lowStockItems: productRows.filter((p) => p.lowStock).sort((a, b) => a.available - b.available),
    fastMovingProducts: [...fastMap.values()].sort((a, b) => b.unitsIssued - a.unitsIssued).slice(0, 8),
    movementTrends: [...trendMap.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(-14),
  };
}

// ───────────────────────── Document Studio Bridge (No Duplication!) ─────────────────────────

export async function issueInvoiceFromSalesOrder(companyId: string, orderId: string, actorId?: string, actorName?: string) {
  const order = await prisma.salesOrder.findFirst({
    where: { id: orderId, companyId },
    include: { items: true },
  });
  if (!order) throw new HttpError(404, 'Sales order not found');
  if (order.invoiceDocumentId) {
    const existing = await prisma.generatedDocument.findUnique({ where: { id: order.invoiceDocumentId } });
    if (existing) return existing;
  }

  await ensureWorkspaceDocumentPresets(companyId, actorId);
  const [tpl, comp, setting] = await Promise.all([
    prisma.documentTemplate.findFirst({ where: { companyId, docType: 'INVOICE', status: 'PUBLISHED' }, orderBy: { createdAt: 'asc' } }),
    prisma.company.findUnique({ where: { id: companyId }, select: { name: true, displayName: true, taxIdentifier: true, phone: true, address: true } }),
    prisma.documentStudioSetting.findUnique({ where: { companyId } }),
  ]);
  if (!tpl) throw new HttpError(404, 'No published Sales Invoice template found in Document Studio');

  const docNumber = await nextDocumentNumber(companyId, 'INVOICE', setting?.invoicePrefix);
  const dateStr = order.orderDate.toISOString().slice(0, 10);
  const lines = salesDocLines(order); // discount shown, or net prices only

  const snapshotData = {
    company: {
      name: comp?.displayName || comp?.name || 'Workspace',
      tin: comp?.taxIdentifier || 'Not Set',
      phone: comp?.phone || '',
      address: comp?.address || '',
      currency: order.currency,
      exchangeRateKhr: setting?.exchangeRateKhr ?? 4100,
    },
    customer: {
      name: order.customerName,
      phone: order.customerPhone || '',
      address: order.customerAddress || '',
    },
    invoice: {
      number: docNumber,
      date: dateStr,
      due_date: dateStr,
      total: `${order.currency === 'KHR' ? 'KHR ' : '$'}${order.grandTotal.toLocaleString(undefined, { minimumFractionDigits: 2 })}`,
      currency: order.currency,
      discount_label: lines.discountLabel,
      hide_discount: lines.hideDiscount,
    },
    order: { number: order.orderNumber, channel: order.channel, seller: order.sellerName || '' },
    items: lines.items,
  };

  const doc = await prisma.generatedDocument.create({
    data: {
      companyId,
      templateId: tpl.id,
      templateVersion: tpl.currentVersion,
      documentNumber: docNumber,
      docType: 'INVOICE',
      title: `Invoice ${docNumber} (${order.orderNumber})`,
      status: 'ISSUED',
      paymentStatus: order.paymentStatus,
      paperSize: tpl.paperSize,
      orientation: tpl.orientation,
      language: tpl.language,
      currency: order.currency,
      subtotal: lines.grossSubtotal,
      discountAmount: lines.totalDiscount,
      taxAmount: order.taxAmount,
      totalAmount: order.grandTotal,
      paidAmount: order.paidAmount,
      counterpartyName: order.customerName,
      sourceType: 'SALES_ORDER',
      sourceId: order.id,
      idempotencyKey: `order-inv:${order.id}`,
      snapshotData: snapshotData as unknown as P.InputJsonValue,
      snapshotLayout: tpl.layout as P.InputJsonValue,
      snapshotBranding: tpl.branding as P.InputJsonValue,
      createdById: actorId ?? null,
      createdByName: actorName ?? order.sellerName ?? 'System',
      issuedAt: new Date(),
    },
  });

  await prisma.salesOrder.update({ where: { id: order.id }, data: { invoiceDocumentId: doc.id } });
  // Automatically post balanced double-entry Sales Invoice & COGS journals to AutoBooks Smart Accounting
  await postSalesOrderInvoiceToLedger(companyId, order.id, actorId, actorName).catch((error) =>
    reportPostingFailure({ companyId, kind: 'SALE', entityId: order.id, label: order.orderNumber, error }),
  );
  return doc;
}

export async function issueReceiptForPayment(
  companyId: string,
  order: {
    id: string;
    orderNumber: string;
    customerName: string;
    currency: string;
    subtotal: number;
    discountAmount: number;
    discountType?: string | null;
    discountValue?: number;
    discountReason?: string | null;
    showDiscount: boolean;
    taxAmount: number;
    grandTotal: number;
    paymentStatus: string;
    items: { productName: string; variantLabel?: string | null; quantity: number; unitPrice: number; discountType?: string | null; discountValue?: number; discountAmount: number; lineTotal: number }[];
  },
  payment: { id: string; amount: number; method: string; reference: string | null; ledgerAccountCode?: string | null },
  actorId?: string,
  actorName?: string,
) {
  await ensureWorkspaceDocumentPresets(companyId, actorId);
  const [tpl, comp, setting] = await Promise.all([
    prisma.documentTemplate.findFirst({ where: { companyId, docType: 'POS_RECEIPT', status: 'PUBLISHED' }, orderBy: { createdAt: 'asc' } }),
    prisma.company.findUnique({ where: { id: companyId }, select: { name: true, displayName: true, taxIdentifier: true, phone: true } }),
    prisma.documentStudioSetting.findUnique({ where: { companyId } }),
  ]);
  if (!tpl) return null;

  const rcpNo = await nextDocumentNumber(companyId, 'POS_RECEIPT', setting?.receiptPrefix);
  const lines = salesDocLines(order);
  const snapshotData = {
    company: { name: comp?.displayName || comp?.name || 'Workspace', tin: comp?.taxIdentifier || '', phone: comp?.phone || '', exchangeRateKhr: setting?.exchangeRateKhr ?? 4100 },
    customer: { name: order.customerName },
    invoice: {
      number: rcpNo,
      date: new Date().toISOString().slice(0, 10),
      total: `$${order.grandTotal.toFixed(2)}`,
      currency: order.currency,
      discount_label: lines.discountLabel,
      hide_discount: lines.hideDiscount,
    },
    payment: { method: payment.method, reference: payment.reference || order.orderNumber, received: payment.amount, change: Math.max(0, Number((payment.amount - order.grandTotal).toFixed(2))) },
    receipt: { branch: comp?.displayName || comp?.name || 'Main', cashier: actorName || 'Cashier' },
    items: lines.items,
  };

  const doc = await prisma.generatedDocument.create({
    data: {
      companyId,
      templateId: tpl.id,
      templateVersion: tpl.currentVersion,
      documentNumber: rcpNo,
      docType: 'POS_RECEIPT',
      title: `Receipt ${rcpNo} (${order.orderNumber})`,
      status: 'ISSUED',
      paymentStatus: order.paymentStatus,
      paperSize: tpl.paperSize,
      orientation: tpl.orientation,
      language: tpl.language,
      currency: order.currency,
      subtotal: lines.grossSubtotal,
      discountAmount: lines.totalDiscount,
      taxAmount: order.taxAmount,
      totalAmount: order.grandTotal,
      paidAmount: payment.amount,
      paymentMethod: payment.method,
      paymentReference: payment.reference ?? order.orderNumber,
      counterpartyName: order.customerName,
      sourceType: 'COMMERCE_PAYMENT',
      sourceId: payment.id,
      idempotencyKey: `pay-rcp:${payment.id}`,
      snapshotData: snapshotData as unknown as P.InputJsonValue,
      snapshotLayout: tpl.layout as P.InputJsonValue,
      createdById: actorId ?? null,
      createdByName: actorName ?? 'Cashier',
      issuedAt: new Date(),
    },
  });

  await prisma.commercePayment.update({ where: { id: payment.id }, data: { receiptDocumentId: doc.id } });
  // Automatically post customer payment clearing journal (Dr Cash/Bank, Cr Accounts Receivable)
  await postCommercePaymentToLedger(companyId, order, payment, actorId, actorName).catch((error) =>
    reportPostingFailure({ companyId, kind: 'PAYMENT', entityId: payment.id, label: `${order.orderNumber} (${payment.method} ${payment.amount})`, error }),
  );
  return doc;
}

// ───────────────────────── Official Meta Graph API Helpers ─────────────────────────

export function getMetaOAuthConfig() {
  const appId = process.env.META_APP_ID || '';
  const appSecret = process.env.META_APP_SECRET || '';
  const redirectUri = process.env.META_REDIRECT_URI || 'http://127.0.0.1:5173/app/commerce?meta_callback=1';
  return { configured: Boolean(appId && appSecret), appId, appSecret, redirectUri };
}

export function buildMetaOAuthUrl(state: string): string | null {
  const cfg = getMetaOAuthConfig();
  if (!cfg.configured) return null;
  const params = new URLSearchParams({
    client_id: cfg.appId,
    redirect_uri: cfg.redirectUri,
    state,
    scope: 'pages_show_list,pages_read_engagement,pages_manage_posts',
    response_type: 'code',
  });
  return `https://www.facebook.com/v20.0/dialog/oauth?${params.toString()}`;
}

export async function publishToMetaGraphPage(opts: { pageId: string; encryptedToken: string; caption: string; link?: string | null; imageUrl?: string | null }) {
  const token = decryptToken(opts.encryptedToken);
  const endpoint = opts.imageUrl
    ? `https://graph.facebook.com/v20.0/${encodeURIComponent(opts.pageId)}/photos`
    : `https://graph.facebook.com/v20.0/${encodeURIComponent(opts.pageId)}/feed`;

  const body = new URLSearchParams({ access_token: token });
  if (opts.imageUrl) {
    body.set('url', opts.imageUrl);
    body.set('caption', opts.link ? `${opts.caption}\n\nOrder here: ${opts.link}` : opts.caption);
  } else {
    body.set('message', opts.caption);
    if (opts.link) body.set('link', opts.link);
  }

  const res = await fetch(endpoint, { method: 'POST', body });
  const json = (await res.json().catch(() => ({}))) as { id?: string; post_id?: string; error?: { message?: string } };
  if (!res.ok || json.error) {
    throw new HttpError(502, `Meta Graph API error: ${json.error?.message || res.statusText}`);
  }
  const externalId = json.post_id || json.id || '';
  return {
    externalPostId: externalId,
    externalPostUrl: externalId ? `https://www.facebook.com/${externalId}` : null,
  };
}

// ───────────────────────── Precise Commerce Analytics ─────────────────────────

export async function computeCommerceAnalytics(companyId: string) {
  const [products, orders, payments, posts, returns] = await Promise.all([
    prisma.product.findMany({ where: { companyId }, select: { id: true, sku: true, name: true, stockQty: true, lowStockThreshold: true, trackInventory: true, sellingPrice: true, purchaseCost: true, status: true } }),
    prisma.salesOrder.findMany({ where: { companyId }, include: { items: true }, orderBy: { orderDate: 'desc' } }),
    prisma.commercePayment.findMany({ where: { companyId } }),
    prisma.socialPost.findMany({ where: { companyId } }),
    prisma.salesOrderReturn.findMany({ where: { companyId, status: { not: 'REJECTED' } }, include: { items: true } }),
  ]);

  const activeOrders = orders.filter((o) => o.status !== 'CANCELLED' && o.status !== 'REFUNDED');
  const refundedPaymentsTotal = Number(
    payments.filter((p) => p.status === 'REFUNDED' || p.amount < 0).reduce((s, p) => s + Math.abs(p.amount), 0).toFixed(2),
  );

  const orderedRevenue = Number(activeOrders.reduce((s, o) => s + o.grandTotal, 0).toFixed(2));
  const invoicedRevenue = Number(activeOrders.filter((o) => o.invoiceDocumentId).reduce((s, o) => s + o.grandTotal, 0).toFixed(2));
  const collectedCash = Number(
    payments.filter((p) => p.status !== 'REFUNDED' && p.status !== 'CREDIT_NOTE' && p.amount > 0).reduce((s, p) => s + p.amount, 0).toFixed(2),
  );
  const outstandingBalance = Number(activeOrders.reduce((s, o) => s + Math.max(0, o.grandTotal - o.paidAmount), 0).toFixed(2));
  const refundedTotal = refundedPaymentsTotal;

  // Order Lifecycle KPIs (actual persisted statuses; archived counted independently)
  const orderLifecycle = {
    pending: orders.filter((o) => o.status === 'PENDING').length,
    confirmed: orders.filter((o) => o.status === 'CONFIRMED').length,
    sent: orders.filter((o) => o.status === 'SENT').length,
    received: orders.filter((o) => o.status === 'RECEIVED').length,
    notReceived: orders.filter((o) => o.status === 'NOT_RECEIVED').length,
    completed: orders.filter((o) => o.status === 'COMPLETED' || o.status === 'FULFILLED').length,
    cancelled: orders.filter((o) => o.status === 'CANCELLED').length,
    archived: orders.filter((o) => Boolean(o.archivedAt)).length,
  };

  // Returns KPIs (persisted non-rejected returns & actual refund transactions)
  const returnedUnits = returns.reduce((sum, r) => sum + r.items.reduce((s, it) => s + it.quantity, 0), 0);
  const openReturns = returns.filter((r) => ['REQUESTED', 'APPROVED', 'RECEIVED_INSPECTED'].includes(r.status)).length;
  const returnMetrics = {
    totalReturns: returns.length,
    returnedUnits,
    openReturns,
    totalRefunded: refundedPaymentsTotal,
  };

  // Customer Feedback KPIs (never assume receipt = satisfied!)
  const fbCounts = {
    satisfied: orders.filter((o) => o.customerFeedback === 'SATISFIED').length,
    unsatisfied: orders.filter((o) => o.customerFeedback === 'UNSATISFIED').length,
    complaint: orders.filter((o) => o.customerFeedback === 'COMPLAINT').length,
    exchangeRequested: orders.filter((o) => o.customerFeedback === 'EXCHANGE_REQUESTED').length,
    returnRequested: orders.filter((o) => o.customerFeedback === 'RETURN_REQUESTED').length,
    noFeedback: orders.filter((o) => !o.customerFeedback || o.customerFeedback === 'NO_FEEDBACK').length,
  };
  const explicitFeedbackTotal = fbCounts.satisfied + fbCounts.unsatisfied + fbCounts.complaint + fbCounts.exchangeRequested + fbCounts.returnRequested;
  const feedbackMetrics = {
    ...fbCounts,
    satisfactionRatePct: explicitFeedbackTotal > 0 ? Math.round((fbCounts.satisfied / explicitFeedbackTotal) * 100) : null,
  };

  // Profit only computed on items where unitCost is known (never fabricated!)
  let costKnownRevenue = 0;
  let totalCostKnown = 0;
  let totalItemsCount = 0;
  let costKnownItemsCount = 0;

  const byProduct = new Map<string, { name: string; sku: string; units: number; revenue: number; profit: number | null }>();
  for (const o of activeOrders) {
    for (const it of o.items) {
      totalItemsCount++;
      const key = it.productId || it.productName;
      const cur = byProduct.get(key) ?? { name: it.productName, sku: it.sku || '', units: 0, revenue: 0, profit: 0 };
      cur.units += it.quantity;
      cur.revenue = Number((cur.revenue + it.lineTotal).toFixed(2));
      if (it.unitCost !== null && it.unitCost !== undefined) {
        costKnownItemsCount++;
        costKnownRevenue += it.lineTotal;
        totalCostKnown += it.unitCost * it.quantity;
        if (cur.profit !== null) cur.profit = Number((cur.profit + (it.lineTotal - it.unitCost * it.quantity)).toFixed(2));
      } else {
        cur.profit = null; // Never fabricate profit if cost missing
      }
      byProduct.set(key, cur);
    }
  }

  const byChannelMap = new Map<string, { channel: string; orders: number; revenue: number }>();
  const bySellerMap = new Map<string, { seller: string; orders: number; revenue: number }>();
  for (const o of activeOrders) {
    const ch = byChannelMap.get(o.channel) ?? { channel: o.channel, orders: 0, revenue: 0 };
    ch.orders += 1;
    ch.revenue = Number((ch.revenue + o.grandTotal).toFixed(2));
    byChannelMap.set(o.channel, ch);

    const sName = o.sellerName || 'Public / Online';
    const sl = bySellerMap.get(sName) ?? { seller: sName, orders: 0, revenue: 0 };
    sl.orders += 1;
    sl.revenue = Number((sl.revenue + o.grandTotal).toFixed(2));
    bySellerMap.set(sName, sl);
  }

  const lowStockProducts = products.filter((p) => p.trackInventory && p.status === 'PUBLISHED' && p.stockQty <= p.lowStockThreshold);

  return {
    kpis: {
      totalProducts: products.filter((p) => p.status !== 'ARCHIVED').length,
      lowStockCount: lowStockProducts.length,
      totalOrders: activeOrders.length,
      orderedRevenue,
      invoicedRevenue,
      collectedCash,
      outstandingBalance,
      refundedTotal,
      knownGrossProfit: costKnownItemsCount > 0 ? Number((costKnownRevenue - totalCostKnown).toFixed(2)) : null,
      costCoveragePct: totalItemsCount > 0 ? Math.round((costKnownItemsCount / totalItemsCount) * 100) : 0,
      socialPostsPublished: posts.filter((p) => p.status === 'PUBLISHED').length,
      socialPostsTotal: posts.length,
    },
    orderLifecycle,
    returns: returnMetrics,
    feedback: feedbackMetrics,
    byChannel: [...byChannelMap.values()].sort((a, b) => b.revenue - a.revenue),
    bestSellers: [...byProduct.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 10),
    bySeller: [...bySellerMap.values()].sort((a, b) => b.revenue - a.revenue),
    lowStockProducts: lowStockProducts.slice(0, 15),
  };
}
