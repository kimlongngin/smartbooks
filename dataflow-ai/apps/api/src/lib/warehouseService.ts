import { Prisma } from '@dataflow/database';
import { assertPlanCount } from './planLimits';
import { prisma, HttpError } from './core';

/**
 * Warehouse master data and per-warehouse stock reads.
 *
 * Quantities come from app.stock_balances, which the database keeps in step with the inventory ledger
 * (deferred triggers → app.recompute_stock_balances). Never write stock_balances.on_hand from here.
 * Legacy tables still reference a warehouse by its NAME (inventory_movements.warehouse, products.default_warehouse,
 * stock_count_sessions.warehouse, goods_receipts.warehouse), so a rename rewrites those references.
 */

export const WAREHOUSE_TYPES = ['MAIN', 'STORE', 'DAMAGED'] as const; // TRANSIT is system-managed
export type WarehouseType = (typeof WAREHOUSE_TYPES)[number] | 'TRANSIT';

/** Statuses in which a transfer still holds or expects stock, so its warehouses must stay active. */
export const OPEN_TRANSFER_STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'IN_TRANSIT', 'PARTIALLY_RECEIVED'];

const DEFAULT_WAREHOUSE_NAME = 'Main Warehouse';

// ───────────────────────── Per-warehouse quantity reads ─────────────────────────

/** Committed on-hand quantity of one product in a warehouse identified by its name (0 when never stocked there). */
export async function warehouseOnHand(companyId: string, productId: string, warehouseName: string): Promise<number> {
  const map = await warehouseOnHandMap(companyId, [productId], warehouseName);
  return map.get(productId) ?? 0;
}

export async function warehouseOnHandMap(companyId: string, productIds: string[], warehouseName: string): Promise<Map<string, number>> {
  if (productIds.length === 0) return new Map();
  const rows = await prisma.stockBalance.findMany({
    where: { companyId, productId: { in: productIds }, warehouse: { name: warehouseName.trim() } },
    select: { productId: true, onHand: true },
  });
  return new Map(rows.map((r) => [r.productId, r.onHand]));
}

// ───────────────────────── Warehouse master ─────────────────────────

/** Makes sure a company has at least its default warehouse, so new workspaces start with something to pick. */
async function ensureDefaultWarehouse(companyId: string) {
  const count = await prisma.warehouse.count({ where: { companyId, type: { not: 'TRANSIT' } } });
  if (count === 0) {
    await prisma.$queryRaw`SELECT app.ensure_warehouse(${companyId}::uuid, ${DEFAULT_WAREHOUSE_NAME}::text)`;
  }
}

export async function listWarehouses(companyId: string, opts: { includeInactive?: boolean; includeTransit?: boolean } = {}) {
  await ensureDefaultWarehouse(companyId);
  const warehouses = await prisma.warehouse.findMany({
    where: {
      companyId,
      ...(opts.includeInactive ? {} : { isActive: true }),
      ...(opts.includeTransit ? {} : { type: { not: 'TRANSIT' } }),
    },
    include: { branch: { select: { id: true, code: true, name: true } } },
    orderBy: [{ type: 'asc' }, { name: 'asc' }],
  });

  // Per-warehouse totals: units, distinct SKUs in stock, valuation at current average cost, low / out counts.
  const stats = await prisma.$queryRaw<
    { warehouse_id: string; units: bigint; skus: bigint; value: number | null; out_count: bigint; low_count: bigint }[]
  >`
    SELECT b.warehouse_id,
           COALESCE(SUM(b.on_hand), 0)::bigint                                                         AS units,
           COUNT(*) FILTER (WHERE b.on_hand > 0)::bigint                                               AS skus,
           COALESCE(SUM(b.on_hand * COALESCE(p.purchase_cost, 0)), 0)::float8                          AS value,
           COUNT(*) FILTER (WHERE b.on_hand <= 0)::bigint                                              AS out_count,
           COUNT(*) FILTER (WHERE b.on_hand > 0 AND b.on_hand <= COALESCE(b.min_qty, p.low_stock_threshold))::bigint AS low_count
      FROM app.stock_balances b
      JOIN app.products p ON p.id = b.product_id AND p.track_inventory AND p.status <> 'ARCHIVED'
     WHERE b.company_id = ${companyId}::uuid
     GROUP BY b.warehouse_id`;
  const incoming = await incomingByWarehouse(companyId);
  const statMap = new Map(stats.map((s) => [s.warehouse_id, s]));

  return warehouses.map((w) => {
    const s = statMap.get(w.id);
    return {
      ...w,
      stats: {
        totalUnits: Number(s?.units ?? 0),
        skuCount: Number(s?.skus ?? 0),
        valuation: Math.round((s?.value ?? 0) * 100) / 100,
        outOfStockCount: Number(s?.out_count ?? 0),
        lowStockCount: Number(s?.low_count ?? 0),
        incomingUnits: incoming.get(w.id) ?? 0,
      },
    };
  });
}

/** Units dispatched towards each destination warehouse and not yet received or written off. */
async function incomingByWarehouse(companyId: string): Promise<Map<string, number>> {
  const rows = await prisma.$queryRaw<{ to_warehouse_id: string; qty: bigint }[]>`
    SELECT t.to_warehouse_id, COALESCE(SUM(l.qty_dispatched - l.qty_received - l.qty_short), 0)::bigint AS qty
      FROM app.stock_transfers t JOIN app.stock_transfer_lines l ON l.transfer_id = t.id
     WHERE t.company_id = ${companyId}::uuid AND t.status IN ('IN_TRANSIT', 'PARTIALLY_RECEIVED')
     GROUP BY t.to_warehouse_id`;
  return new Map(rows.map((r) => [r.to_warehouse_id, Number(r.qty)]));
}

async function assertBranch(companyId: string, branchId: string | null | undefined) {
  if (!branchId) return;
  const b = await prisma.companyBranch.findFirst({ where: { id: branchId, companyId }, select: { id: true } });
  if (!b) throw new HttpError(422, 'Branch not found in this company');
}

async function assertNameAndCodeFree(companyId: string, name: string | undefined, code: string | undefined, exceptId?: string) {
  if (name) {
    const clash = await prisma.warehouse.findFirst({
      where: { companyId, name: { equals: name, mode: 'insensitive' }, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true },
    });
    if (clash) throw new HttpError(409, `A warehouse named "${name}" already exists`);
  }
  if (code) {
    const clash = await prisma.warehouse.findFirst({
      where: { companyId, code, ...(exceptId ? { id: { not: exceptId } } : {}) },
      select: { id: true },
    });
    if (clash) throw new HttpError(409, `Warehouse code "${code}" is already used`);
  }
}

export async function createWarehouse(
  companyId: string,
  input: { code: string; name: string; type: (typeof WAREHOUSE_TYPES)[number]; branchId?: string | null; address?: string | null },
) {
  const name = input.name.trim();
  const code = input.code.trim().toUpperCase();
  await assertBranch(companyId, input.branchId);
  await assertNameAndCodeFree(companyId, name, code);
  if (input.type !== 'DAMAGED') await assertPlanCount(companyId, 'warehouses');
  return prisma.warehouse.create({
    data: { companyId, code, name, type: input.type, branchId: input.branchId ?? null, address: input.address ?? null },
    include: { branch: { select: { id: true, code: true, name: true } } },
  });
}

export async function updateWarehouse(
  companyId: string,
  id: string,
  patch: {
    code?: string;
    name?: string;
    type?: (typeof WAREHOUSE_TYPES)[number];
    branchId?: string | null;
    address?: string | null;
    isActive?: boolean;
  },
) {
  const wh = await prisma.warehouse.findFirst({ where: { id, companyId } });
  if (!wh) throw new HttpError(404, 'Warehouse not found');
  if (wh.type === 'TRANSIT') throw new HttpError(422, 'The in-transit location is managed by the system and cannot be edited');

  const name = patch.name?.trim();
  const code = patch.code?.trim().toUpperCase();
  await assertBranch(companyId, patch.branchId);
  await assertNameAndCodeFree(companyId, name && name !== wh.name ? name : undefined, code && code !== wh.code ? code : undefined, wh.id);

  if (patch.isActive === false && wh.isActive) await assertCanDeactivate(companyId, wh);

  const renamed = name !== undefined && name !== wh.name;
  return prisma.$transaction(async (tx) => {
    if (renamed) {
      // Rewrite legacy name references. Balances are keyed by warehouse_id and do not change, so the
      // per-row balance recomputation is skipped for this transaction (see migration 20261211020000).
      await tx.$executeRaw`SET LOCAL app.skip_stock_recompute = 'on'`;
      await tx.$executeRaw`UPDATE app.inventory_movements SET warehouse = ${name} WHERE company_id = ${companyId}::uuid AND btrim(warehouse) = ${wh.name}`;
      await tx.$executeRaw`UPDATE app.inventory_movements SET target_warehouse = ${name} WHERE company_id = ${companyId}::uuid AND btrim(target_warehouse) = ${wh.name}`;
      await tx.$executeRaw`UPDATE app.products SET default_warehouse = ${name} WHERE company_id = ${companyId}::uuid AND btrim(default_warehouse) = ${wh.name}`;
      await tx.$executeRaw`UPDATE app.stock_count_sessions SET warehouse = ${name} WHERE company_id = ${companyId}::uuid AND btrim(warehouse) = ${wh.name}`;
      await tx.$executeRaw`UPDATE app.goods_receipts SET warehouse = ${name} WHERE company_id = ${companyId}::uuid AND btrim(warehouse) = ${wh.name}`;
    }
    return tx.warehouse.update({
      where: { id: wh.id },
      data: {
        ...(name !== undefined ? { name } : {}),
        ...(code !== undefined ? { code } : {}),
        ...(patch.type !== undefined ? { type: patch.type } : {}),
        ...(patch.branchId !== undefined ? { branchId: patch.branchId } : {}),
        ...(patch.address !== undefined ? { address: patch.address } : {}),
        ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
      },
      include: { branch: { select: { id: true, code: true, name: true } } },
    });
  });
}

/** A warehouse can only be switched off when it is empty, nobody's default and not part of an open transfer. */
async function assertCanDeactivate(companyId: string, wh: { id: string; name: string }) {
  const stocked = await prisma.stockBalance.count({ where: { warehouseId: wh.id, onHand: { not: 0 } } });
  if (stocked > 0) throw new HttpError(409, `"${wh.name}" still holds stock for ${stocked} product(s). Move or adjust it out first.`);
  const defaults = await prisma.product.count({ where: { companyId, defaultWarehouse: wh.name, status: { not: 'ARCHIVED' } } });
  if (defaults > 0) throw new HttpError(409, `"${wh.name}" is the default warehouse of ${defaults} product(s). Change their default first.`);
  const open = await prisma.stockTransfer.count({
    where: { companyId, status: { in: OPEN_TRANSFER_STATUSES }, OR: [{ fromWarehouseId: wh.id }, { toWarehouseId: wh.id }] },
  });
  if (open > 0) throw new HttpError(409, `"${wh.name}" is used by ${open} open transfer(s). Finish or cancel them first.`);
}

/** Looks up an active, user-selectable warehouse (never TRANSIT). */
export async function getUsableWarehouse(companyId: string, id: string, label = 'Warehouse') {
  const wh = await prisma.warehouse.findFirst({ where: { id, companyId } });
  if (!wh) throw new HttpError(422, `${label} not found in this company`);
  if (wh.type === 'TRANSIT') throw new HttpError(422, `${label} cannot be the in-transit location`);
  if (!wh.isActive) throw new HttpError(422, `${label} "${wh.name}" is deactivated`);
  return wh;
}

/** The company's system TRANSIT location (created on first use). Goods on the road between warehouses sit here. */
export async function getTransitWarehouse(companyId: string) {
  const existing = await prisma.warehouse.findFirst({ where: { companyId, type: 'TRANSIT' } });
  if (existing) return existing;
  for (const [name, code] of [
    ['In Transit', 'TRANSIT'],
    ['In Transit (system)', 'TRANSIT-SYS'],
  ] as const) {
    try {
      return await prisma.warehouse.create({ data: { companyId, name, code, type: 'TRANSIT' } });
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      const raced = await prisma.warehouse.findFirst({ where: { companyId, type: 'TRANSIT' } });
      if (raced) return raced; // another request created it concurrently
      // otherwise the name/code is taken by a normal warehouse: try the next pair
    }
  }
  throw new HttpError(500, 'Could not create the in-transit location');
}

// ───────────────────────── Per-warehouse stock levels & matrix ─────────────────────────

/** Sets a product's min / max level in one warehouse. on_hand stays database-managed. */
export async function setStockLevels(companyId: string, productId: string, warehouseId: string, levels: { minQty: number | null; maxQty: number | null }) {
  if (levels.minQty !== null && levels.maxQty !== null && levels.maxQty < levels.minQty) {
    throw new HttpError(422, 'Maximum level must be greater than or equal to the minimum level');
  }
  const product = await prisma.product.findFirst({ where: { id: productId, companyId }, select: { id: true } });
  if (!product) throw new HttpError(404, 'Product not found');
  await getUsableWarehouse(companyId, warehouseId);
  return prisma.stockBalance.upsert({
    where: { productId_warehouseId: { productId, warehouseId } },
    create: { companyId, productId, warehouseId, onHand: 0, minQty: levels.minQty, maxQty: levels.maxQty },
    update: { minQty: levels.minQty, maxQty: levels.maxQty },
  });
}

export type StockStatus = 'OUT_OF_STOCK' | 'LOW_STOCK' | 'HEALTHY' | 'OVERSTOCK';

function stockStatus(onHand: number, min: number, max: number | null): StockStatus {
  if (onHand <= 0) return 'OUT_OF_STOCK';
  if (onHand <= min) return 'LOW_STOCK';
  if (max !== null && onHand > max) return 'OVERSTOCK';
  return 'HEALTHY';
}

/**
 * Products × warehouses. A product appears in a warehouse once it has ever had stock there or a level was set,
 * so "out of stock" means "stocked here before, empty now" rather than every product missing from every store.
 */
export async function stockMatrix(
  companyId: string,
  opts: { warehouseId?: string; status?: StockStatus; q?: string; limit?: number } = {},
) {
  const warehouses = await listWarehouses(companyId);
  const balances = await prisma.stockBalance.findMany({
    where: {
      companyId,
      warehouse: { type: { not: 'TRANSIT' }, isActive: true },
      ...(opts.warehouseId ? { warehouseId: opts.warehouseId } : {}),
      product: {
        trackInventory: true,
        status: { not: 'ARCHIVED' },
        ...(opts.q
          ? { OR: [{ name: { contains: opts.q, mode: 'insensitive' } }, { sku: { contains: opts.q, mode: 'insensitive' } }, { barcode: { contains: opts.q } }] }
          : {}),
      },
    },
    include: { product: { select: { id: true, sku: true, name: true, unit: true, purchaseCost: true, lowStockThreshold: true, stockQty: true } } },
  });

  // Incoming per (destination warehouse, product) from dispatched transfers
  const incomingRows = await prisma.$queryRaw<{ to_warehouse_id: string; product_id: string; qty: bigint }[]>`
    SELECT t.to_warehouse_id, l.product_id, SUM(l.qty_dispatched - l.qty_received - l.qty_short)::bigint AS qty
      FROM app.stock_transfers t JOIN app.stock_transfer_lines l ON l.transfer_id = t.id
     WHERE t.company_id = ${companyId}::uuid AND t.status IN ('IN_TRANSIT', 'PARTIALLY_RECEIVED')
     GROUP BY 1, 2`;
  const incoming = new Map(incomingRows.map((r) => [`${r.to_warehouse_id}:${r.product_id}`, Number(r.qty)]));

  const byProduct = new Map<
    string,
    {
      productId: string;
      sku: string;
      name: string;
      unit: string;
      companyOnHand: number;
      cells: { warehouseId: string; onHand: number; minQty: number | null; maxQty: number | null; incoming: number; status: StockStatus }[];
    }
  >();
  for (const b of balances) {
    const min = b.minQty ?? b.product.lowStockThreshold;
    const status = stockStatus(b.onHand, min, b.maxQty);
    if (opts.status && status !== opts.status) continue;
    let row = byProduct.get(b.productId);
    if (!row) {
      row = { productId: b.productId, sku: b.product.sku, name: b.product.name, unit: b.product.unit, companyOnHand: b.product.stockQty, cells: [] };
      byProduct.set(b.productId, row);
    }
    row.cells.push({
      warehouseId: b.warehouseId,
      onHand: b.onHand,
      minQty: b.minQty,
      maxQty: b.maxQty,
      incoming: incoming.get(`${b.warehouseId}:${b.productId}`) ?? 0,
      status,
    });
  }
  const rows = [...byProduct.values()].sort((a, b) => a.name.localeCompare(b.name)).slice(0, opts.limit ?? 1000);
  return {
    warehouses: warehouses.map((w) => ({ id: w.id, code: w.code, name: w.name, type: w.type, branch: w.branch, stats: w.stats })),
    rows,
    truncated: byProduct.size > rows.length,
  };
}
