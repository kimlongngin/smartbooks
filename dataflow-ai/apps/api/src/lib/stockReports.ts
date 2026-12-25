import * as XLSX from 'xlsx';
import { Prisma } from '@dataflow/database';
import { prisma, HttpError } from './core';

/**
 * Stock reports for the Stock Management screen: one shape (columns + rows + totals) rendered as a table,
 * printed, or exported to CSV / Excel. Every figure is read from the ledger-backed tables; nothing is estimated.
 */

export const STOCK_REPORT_TYPES = ['on_hand', 'low_stock', 'valuation', 'movements', 'transfers'] as const;
export type StockReportType = (typeof STOCK_REPORT_TYPES)[number];

export interface ReportColumn {
  key: string;
  label: string;
  type: 'text' | 'int' | 'money' | 'datetime' | 'date';
}
export type ReportRow = Record<string, string | number | null>;
export interface StockReport {
  type: StockReportType;
  title: string;
  filtersLabel: string;
  generatedAt: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  totals: ReportRow | null;
  truncated: boolean;
}

export interface ReportFilters {
  warehouseId?: string;
  from?: string; // YYYY-MM-DD, inclusive
  to?: string; // YYYY-MM-DD, inclusive
  status?: string;
  movementType?: string;
  q?: string;
}

const MAX_ROWS = 20_000;
const r2 = (n: number) => Math.round(n * 100) / 100;

function dateRange(f: ReportFilters) {
  const from = f.from ? new Date(`${f.from}T00:00:00.000Z`) : undefined;
  const to = f.to ? new Date(new Date(`${f.to}T00:00:00.000Z`).getTime() + 86_400_000) : undefined; // exclusive end
  if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) throw new HttpError(400, 'Invalid date');
  if (from && to && from >= to) throw new HttpError(400, '"From" must be on or before "To"');
  return { from, to };
}

async function warehouseFilter(companyId: string, warehouseId?: string) {
  if (!warehouseId) return null;
  const wh = await prisma.warehouse.findFirst({ where: { id: warehouseId, companyId } });
  if (!wh) throw new HttpError(404, 'Warehouse not found');
  return wh;
}

function filtersLabel(parts: (string | null | undefined | false)[]) {
  const p = parts.filter(Boolean) as string[];
  return p.length ? p.join(' · ') : 'All warehouses';
}

// ───────────────────────── Builders ─────────────────────────

async function onHandReport(companyId: string, f: ReportFilters, lowOnly: boolean): Promise<Omit<StockReport, 'generatedAt'>> {
  const wh = await warehouseFilter(companyId, f.warehouseId);
  const rows = await prisma.$queryRaw<
    { warehouse: string; code: string; sku: string; product: string; unit: string; on_hand: number; min_qty: number | null; max_qty: number | null; unit_cost: number | null; threshold: number }[]
  >`
    SELECT w.name AS warehouse, w.code, p.sku, p.name AS product, p.unit, b.on_hand, b.min_qty, b.max_qty,
           p.purchase_cost AS unit_cost, COALESCE(b.min_qty, p.low_stock_threshold) AS threshold
      FROM app.stock_balances b
      JOIN app.warehouses w ON w.id = b.warehouse_id AND w.type <> 'TRANSIT' AND w.is_active
      JOIN app.products p   ON p.id = b.product_id AND p.track_inventory AND p.status <> 'ARCHIVED'
     WHERE b.company_id = ${companyId}::uuid
       ${wh ? Prisma.sql`AND b.warehouse_id = ${wh.id}::uuid` : Prisma.empty}
       ${f.q ? Prisma.sql`AND (p.name ILIKE ${`%${f.q}%`} OR p.sku ILIKE ${`%${f.q}%`})` : Prisma.empty}
       ${lowOnly ? Prisma.sql`AND b.on_hand <= COALESCE(b.min_qty, p.low_stock_threshold)` : Prisma.empty}
     ORDER BY w.name, p.name
     LIMIT ${MAX_ROWS + 1}`;

  const status = (r: (typeof rows)[number]) =>
    r.on_hand <= 0 ? 'Out of stock' : r.on_hand <= r.threshold ? 'Low stock' : r.max_qty !== null && r.on_hand > r.max_qty ? 'Overstock' : 'Healthy';
  let out = rows.slice(0, MAX_ROWS).map((r) => {
    const target = r.max_qty ?? Math.max(r.threshold * 2, r.threshold + 1);
    return {
      warehouse: r.warehouse,
      sku: r.sku,
      product: r.product,
      unit: r.unit,
      onHand: r.on_hand,
      minQty: r.min_qty ?? r.threshold,
      maxQty: r.max_qty,
      ...(lowOnly ? { suggestedQty: Math.max(0, target - r.on_hand) } : {}),
      unitCost: r.unit_cost,
      value: r2(r.on_hand * (r.unit_cost ?? 0)),
      status: status(r),
    } as ReportRow;
  });
  if (f.status) out = out.filter((r) => r.status === f.status);

  const columns: ReportColumn[] = [
    { key: 'warehouse', label: 'Warehouse', type: 'text' },
    { key: 'sku', label: 'SKU', type: 'text' },
    { key: 'product', label: 'Product', type: 'text' },
    { key: 'unit', label: 'Unit', type: 'text' },
    { key: 'onHand', label: 'On hand', type: 'int' },
    { key: 'minQty', label: 'Min', type: 'int' },
    { key: 'maxQty', label: 'Max', type: 'int' },
    ...(lowOnly ? [{ key: 'suggestedQty', label: 'Suggested qty', type: 'int' } as ReportColumn] : []),
    { key: 'unitCost', label: 'Unit cost', type: 'money' },
    { key: 'value', label: 'Stock value', type: 'money' },
    { key: 'status', label: 'Status', type: 'text' },
  ];
  return {
    type: lowOnly ? 'low_stock' : 'on_hand',
    title: lowOnly ? 'Low & Out-of-Stock Report' : 'Stock On Hand by Warehouse',
    filtersLabel: filtersLabel([wh?.name, f.status, f.q && `Search "${f.q}"`]),
    columns,
    rows: out,
    totals: {
      warehouse: `${out.length} line(s)`,
      onHand: out.reduce((s, r) => s + Number(r.onHand), 0),
      ...(lowOnly ? { suggestedQty: out.reduce((s, r) => s + Number(r.suggestedQty ?? 0), 0) } : {}),
      value: r2(out.reduce((s, r) => s + Number(r.value), 0)),
    },
    truncated: rows.length > MAX_ROWS,
  };
}

async function valuationReport(companyId: string): Promise<Omit<StockReport, 'generatedAt'>> {
  const rows = await prisma.$queryRaw<
    { code: string; name: string; type: string; branch: string | null; skus: bigint; units: bigint; value: number; out_count: bigint; low_count: bigint; incoming: bigint }[]
  >`
    SELECT w.code, w.name, w.type, br.name AS branch,
           COUNT(b.id) FILTER (WHERE b.on_hand > 0)::bigint AS skus,
           COALESCE(SUM(b.on_hand), 0)::bigint AS units,
           COALESCE(SUM(b.on_hand * COALESCE(p.purchase_cost, 0)), 0)::float8 AS value,
           COUNT(b.id) FILTER (WHERE b.on_hand <= 0)::bigint AS out_count,
           COUNT(b.id) FILTER (WHERE b.on_hand > 0 AND b.on_hand <= COALESCE(b.min_qty, p.low_stock_threshold))::bigint AS low_count,
           COALESCE((SELECT SUM(l.qty_dispatched - l.qty_received - l.qty_short)
                       FROM app.stock_transfers t JOIN app.stock_transfer_lines l ON l.transfer_id = t.id
                      WHERE t.to_warehouse_id = w.id AND t.status IN ('IN_TRANSIT', 'PARTIALLY_RECEIVED')), 0)::bigint AS incoming
      FROM app.warehouses w
      LEFT JOIN app.company_branches br ON br.id = w.branch_id
      LEFT JOIN app.stock_balances b ON b.warehouse_id = w.id
      LEFT JOIN app.products p ON p.id = b.product_id AND p.track_inventory AND p.status <> 'ARCHIVED'
     WHERE w.company_id = ${companyId}::uuid AND (w.is_active OR w.type = 'TRANSIT')
     GROUP BY w.id, w.code, w.name, w.type, br.name
     ORDER BY (w.type = 'TRANSIT'), w.name`;
  const out: ReportRow[] = rows.map((r) => ({
    code: r.code,
    warehouse: r.name,
    type: r.type,
    branch: r.branch,
    skus: Number(r.skus),
    units: Number(r.units),
    value: r2(r.value),
    lowCount: Number(r.low_count),
    outCount: Number(r.out_count),
    incoming: Number(r.incoming),
  }));
  return {
    type: 'valuation',
    title: 'Stock Valuation by Warehouse',
    filtersLabel: 'All active warehouses, valued at current average cost',
    columns: [
      { key: 'code', label: 'Code', type: 'text' },
      { key: 'warehouse', label: 'Warehouse', type: 'text' },
      { key: 'type', label: 'Type', type: 'text' },
      { key: 'branch', label: 'Branch', type: 'text' },
      { key: 'skus', label: 'SKUs in stock', type: 'int' },
      { key: 'units', label: 'Units', type: 'int' },
      { key: 'value', label: 'Stock value', type: 'money' },
      { key: 'lowCount', label: 'Low', type: 'int' },
      { key: 'outCount', label: 'Out', type: 'int' },
      { key: 'incoming', label: 'Incoming', type: 'int' },
    ],
    rows: out,
    totals: {
      code: 'Total',
      units: out.reduce((s, r) => s + Number(r.units), 0),
      value: r2(out.reduce((s, r) => s + Number(r.value), 0)),
      incoming: out.reduce((s, r) => s + Number(r.incoming), 0),
    },
    truncated: false,
  };
}

const MOVEMENT_LABELS: Record<string, string> = {
  OPENING: 'Opening',
  RECEIPT: 'Purchase receipt',
  SALE_ISSUE: 'Sale',
  RETURN: 'Customer return',
  SUPPLIER_RETURN: 'Supplier return',
  DAMAGED: 'Damaged / write-off',
  ADJUSTMENT: 'Adjustment',
  TRANSFER: 'Transfer',
};

async function movementsReport(companyId: string, f: ReportFilters): Promise<Omit<StockReport, 'generatedAt'>> {
  const wh = await warehouseFilter(companyId, f.warehouseId);
  const { from, to } = dateRange(f);
  const where: Prisma.InventoryMovementWhereInput = {
    companyId,
    ...(from || to ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}),
    ...(f.movementType ? { movementType: f.movementType } : {}),
    ...(wh ? { OR: [{ warehouse: wh.name }, { targetWarehouse: wh.name }] } : {}),
    ...(f.q
      ? { AND: [{ OR: [{ product: { name: { contains: f.q, mode: 'insensitive' } } }, { product: { sku: { contains: f.q, mode: 'insensitive' } } }, { reason: { contains: f.q, mode: 'insensitive' } }] }] }
      : {}),
  };
  const items = await prisma.inventoryMovement.findMany({
    where,
    orderBy: { createdAt: 'asc' },
    take: MAX_ROWS + 1,
    include: { product: { select: { sku: true, name: true } } },
  });
  const rows: ReportRow[] = items.slice(0, MAX_ROWS).map((m) => {
    // Seen from the filtered warehouse, a transfer is an outflow (source) or an inflow (target).
    const qty = m.movementType === 'TRANSFER' && wh ? (m.targetWarehouse === wh.name ? Math.abs(m.quantityDelta) : -Math.abs(m.quantityDelta)) : m.quantityDelta;
    return {
      date: m.createdAt.toISOString(),
      type: MOVEMENT_LABELS[m.movementType] ?? m.movementType,
      sku: m.product.sku,
      product: m.product.name,
      warehouse: m.warehouse,
      target: m.targetWarehouse,
      qty,
      unitCost: m.unitCost,
      totalCost: m.totalCost,
      reason: m.reason,
      by: m.createdByName,
    };
  });
  const inQty = rows.filter((r) => Number(r.qty) > 0 && (wh || r.type !== 'Transfer')).reduce((s, r) => s + Number(r.qty), 0);
  const outQty = rows.filter((r) => Number(r.qty) < 0).reduce((s, r) => s + Number(r.qty), 0);
  return {
    type: 'movements',
    title: 'Stock Movement Ledger',
    filtersLabel: filtersLabel([wh?.name, f.from && `From ${f.from}`, f.to && `To ${f.to}`, f.movementType && MOVEMENT_LABELS[f.movementType], f.q && `Search "${f.q}"`]),
    columns: [
      { key: 'date', label: 'Date', type: 'datetime' },
      { key: 'type', label: 'Type', type: 'text' },
      { key: 'sku', label: 'SKU', type: 'text' },
      { key: 'product', label: 'Product', type: 'text' },
      { key: 'warehouse', label: 'Warehouse', type: 'text' },
      { key: 'target', label: 'To warehouse', type: 'text' },
      { key: 'qty', label: 'Qty', type: 'int' },
      { key: 'unitCost', label: 'Unit cost', type: 'money' },
      { key: 'totalCost', label: 'Total cost', type: 'money' },
      { key: 'reason', label: 'Reason', type: 'text' },
      { key: 'by', label: 'Recorded by', type: 'text' },
    ],
    rows,
    totals: { date: `${rows.length} movement(s)`, product: `In ${inQty} · Out ${Math.abs(outQty)}` },
    truncated: items.length > MAX_ROWS,
  };
}

const TRANSFER_STATUS_LABELS: Record<string, string> = {
  DRAFT: 'Draft',
  PENDING_APPROVAL: 'Pending approval',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  IN_TRANSIT: 'In transit',
  PARTIALLY_RECEIVED: 'Partially received',
  RECEIVED: 'Received',
  CANCELLED: 'Cancelled',
};

async function transfersReport(companyId: string, f: ReportFilters): Promise<Omit<StockReport, 'generatedAt'>> {
  const wh = await warehouseFilter(companyId, f.warehouseId);
  const { from, to } = dateRange(f);
  const items = await prisma.stockTransfer.findMany({
    where: {
      companyId,
      ...(from || to ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lt: to } : {}) } } : {}),
      ...(f.status ? { status: f.status } : {}),
      ...(wh ? { OR: [{ fromWarehouseId: wh.id }, { toWarehouseId: wh.id }] } : {}),
      ...(f.q ? { OR: [{ transferNumber: { contains: f.q, mode: 'insensitive' } }, { reason: { contains: f.q, mode: 'insensitive' } }] } : {}),
    },
    orderBy: { createdAt: 'asc' },
    take: MAX_ROWS + 1,
    include: { fromWarehouse: { select: { name: true } }, toWarehouse: { select: { name: true } }, lines: true },
  });
  const rows: ReportRow[] = items.slice(0, MAX_ROWS).map((t) => {
    const sum = (k: 'qtyRequested' | 'qtyDispatched' | 'qtyReceived' | 'qtyShort') => t.lines.reduce((s, l) => s + l[k], 0);
    return {
      number: t.transferNumber,
      date: t.createdAt.toISOString(),
      from: t.fromWarehouse.name,
      to: t.toWarehouse.name,
      status: TRANSFER_STATUS_LABELS[t.status] ?? t.status,
      requested: sum('qtyRequested'),
      dispatched: sum('qtyDispatched'),
      received: sum('qtyReceived'),
      short: sum('qtyShort'),
      shortValue: r2(t.lines.reduce((s, l) => s + l.qtyShort * (l.unitCost ?? 0), 0)),
      value: t.totalValue,
      requestedBy: t.requestedByName,
      approvedBy: t.approvedByName,
      reason: t.reason,
    };
  });
  const tot = (k: string) => rows.reduce((s, r) => s + Number(r[k] ?? 0), 0);
  return {
    type: 'transfers',
    title: 'Stock Transfer Register',
    filtersLabel: filtersLabel([wh?.name, f.from && `From ${f.from}`, f.to && `To ${f.to}`, f.status && TRANSFER_STATUS_LABELS[f.status], f.q && `Search "${f.q}"`]),
    columns: [
      { key: 'number', label: 'Transfer #', type: 'text' },
      { key: 'date', label: 'Created', type: 'datetime' },
      { key: 'from', label: 'From', type: 'text' },
      { key: 'to', label: 'To', type: 'text' },
      { key: 'status', label: 'Status', type: 'text' },
      { key: 'requested', label: 'Requested', type: 'int' },
      { key: 'dispatched', label: 'Dispatched', type: 'int' },
      { key: 'received', label: 'Received', type: 'int' },
      { key: 'short', label: 'Short', type: 'int' },
      { key: 'shortValue', label: 'Shortage value', type: 'money' },
      { key: 'value', label: 'Transfer value', type: 'money' },
      { key: 'requestedBy', label: 'Requested by', type: 'text' },
      { key: 'approvedBy', label: 'Approved by', type: 'text' },
      { key: 'reason', label: 'Reason', type: 'text' },
    ],
    rows,
    totals: {
      number: `${rows.length} transfer(s)`,
      requested: tot('requested'),
      dispatched: tot('dispatched'),
      received: tot('received'),
      short: tot('short'),
      shortValue: r2(tot('shortValue')),
      value: r2(tot('value')),
    },
    truncated: items.length > MAX_ROWS,
  };
}

export async function buildStockReport(companyId: string, type: StockReportType, f: ReportFilters): Promise<StockReport> {
  const report =
    type === 'on_hand' || type === 'low_stock'
      ? await onHandReport(companyId, f, type === 'low_stock')
      : type === 'valuation'
        ? await valuationReport(companyId)
        : type === 'movements'
          ? await movementsReport(companyId, f)
          : await transfersReport(companyId, f);
  return { ...report, generatedAt: new Date().toISOString() };
}

// ───────────────────────── File exports ─────────────────────────

function cellValue(c: ReportColumn, v: string | number | null | undefined) {
  if (v === null || v === undefined) return '';
  if (c.type === 'datetime' && typeof v === 'string') return v.replace('T', ' ').slice(0, 16);
  return v;
}

export function reportToCsv(report: StockReport): string {
  const esc = (v: unknown) => {
    let s = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`; // neutralise spreadsheet formulas
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [report.columns.map((c) => esc(c.label)).join(',')];
  for (const r of report.rows) lines.push(report.columns.map((c) => esc(cellValue(c, r[c.key]))).join(','));
  if (report.totals) lines.push(report.columns.map((c) => esc(cellValue(c, report.totals![c.key]))).join(','));
  return `﻿${lines.join('\r\n')}\r\n`; // BOM so Excel opens Khmer / UTF-8 text correctly
}

export function reportToXlsx(report: StockReport, companyName: string): Buffer {
  const header: (string | number)[][] = [
    [`${companyName} — ${report.title}`],
    [report.filtersLabel],
    [`Generated ${report.generatedAt.replace('T', ' ').slice(0, 16)} UTC`],
    [],
    report.columns.map((c) => c.label),
  ];
  const body = report.rows.map((r) => report.columns.map((c) => cellValue(c, r[c.key])));
  const totals = report.totals ? [report.columns.map((c) => cellValue(c, report.totals![c.key]))] : [];
  const ws = XLSX.utils.aoa_to_sheet([...header, ...body, ...totals]);
  ws['!cols'] = report.columns.map((c) => ({ wch: c.type === 'text' ? (c.key === 'product' || c.key === 'reason' ? 32 : 18) : c.type === 'datetime' ? 17 : 12 }));
  ws['!merges'] = [0, 1, 2].map((r) => ({ s: { r, c: 0 }, e: { r, c: Math.max(0, report.columns.length - 1) } }));
  const moneyCols = report.columns.map((c, i) => (c.type === 'money' ? i : -1)).filter((i) => i >= 0);
  const firstDataRow = header.length;
  for (let r = firstDataRow; r < firstDataRow + body.length + totals.length; r++) {
    for (const c of moneyCols) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      if (cell && typeof cell.v === 'number') cell.z = '#,##0.00';
    }
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, report.title.slice(0, 31));
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true }) as Buffer;
}
