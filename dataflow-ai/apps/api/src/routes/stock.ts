import { Router, type Request } from 'express';
import { z } from 'zod';
import { ah, parse, audit, notFound, prisma } from '../lib/core';
import { isAdmin } from '../middleware/auth';
import { resolveActiveCompany, assertCompanyRole, type ActiveCompanyContext } from '../middleware/company';
import {
  WAREHOUSE_TYPES,
  createWarehouse,
  listWarehouses,
  setStockLevels,
  stockMatrix,
  updateWarehouse,
} from '../lib/warehouseService';
import {
  APPROVER_ROLES,
  TRANSFER_STATUSES,
  approveTransfer,
  cancelTransfer,
  createPolicy,
  createTransfer,
  deletePolicy,
  dispatchTransfer,
  getTransfer,
  listPolicies,
  listTransfers,
  pendingApprovalsFor,
  receiveTransfer,
  rejectTransfer,
  submitTransfer,
  updateDraft,
  updatePolicy,
  type Actor,
} from '../lib/stockTransferService';
import { STOCK_REPORT_TYPES, buildStockReport, reportToCsv, reportToXlsx } from '../lib/stockReports';

/**
 * Multi-warehouse stock: warehouses, per-warehouse levels & matrix, transfers and transfer approval policies.
 * Mounted under /api/v1/commerce (behind the sales_commerce module guard), next to the commerce router.
 */
export const stockRouter = Router();

const company = (req: Request) => resolveActiveCompany(req, { required: true }) as Promise<ActiveCompanyContext>;

const actorOf = (req: Request, c: ActiveCompanyContext): Actor => ({
  id: req.user!.id,
  name: req.user!.name,
  role: c.role,
  isPlatformAdmin: c.isPlatformAdminOverride && isAdmin(req),
});

const uuid = z.string().uuid();
const optText = (max: number) => z.string().trim().max(max).optional().nullable();

// ───────────────────────── Warehouses ─────────────────────────

stockRouter.get(
  '/warehouses',
  ah(async (req, res) => {
    const c = await company(req);
    const q = parse(z.object({ includeInactive: z.coerce.boolean().optional() }), req.query);
    res.json({ items: await listWarehouses(c.id, { includeInactive: q.includeInactive }) });
  }),
);

/** Active branches, for linking a warehouse to a branch (Company Setup itself stays Owner/Admin only). */
stockRouter.get(
  '/warehouses/branches',
  ah(async (req, res) => {
    const c = await company(req);
    const items = await prisma.companyBranch.findMany({
      where: { companyId: c.id, isActive: true },
      select: { id: true, code: true, name: true, isHeadOffice: true },
      orderBy: [{ isHeadOffice: 'desc' }, { name: 'asc' }],
    });
    res.json({ items });
  }),
);

const warehouseBody = z.object({
  code: z.string().trim().min(1).max(24).regex(/^[A-Za-z0-9-]+$/, 'Code may contain letters, digits and dashes only'),
  name: z.string().trim().min(2).max(80),
  type: z.enum(WAREHOUSE_TYPES).default('STORE'),
  branchId: uuid.optional().nullable(),
  address: optText(300),
});

stockRouter.post(
  '/warehouses',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'ADMIN');
    const body = parse(warehouseBody, req.body);
    const wh = await createWarehouse(c.id, body);
    await audit(req, 'inventory.warehouse_create', 'warehouse', wh.id, { companyId: c.id, code: wh.code, name: wh.name });
    res.status(201).json({ warehouse: wh });
  }),
);

stockRouter.patch(
  '/warehouses/:id',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'ADMIN');
    const body = parse(warehouseBody.partial().extend({ type: z.enum(WAREHOUSE_TYPES).optional(), isActive: z.boolean().optional() }), req.body);
    const wh = await updateWarehouse(c.id, uuid.parse(req.params.id), body);
    await audit(req, 'inventory.warehouse_update', 'warehouse', wh.id, { companyId: c.id, ...body });
    res.json({ warehouse: wh });
  }),
);

// ───────────────────────── Per-warehouse stock ─────────────────────────

stockRouter.get(
  '/inventory/stock-matrix',
  ah(async (req, res) => {
    const c = await company(req);
    const q = parse(
      z.object({
        warehouseId: uuid.optional(),
        status: z.enum(['OUT_OF_STOCK', 'LOW_STOCK', 'HEALTHY', 'OVERSTOCK']).optional(),
        q: z.string().trim().max(80).optional(),
        limit: z.coerce.number().int().min(1).max(2000).optional(),
      }),
      req.query,
    );
    res.json(await stockMatrix(c.id, q));
  }),
);

stockRouter.put(
  '/inventory/stock-levels',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'ADMIN');
    const body = parse(
      z.object({
        productId: uuid,
        warehouseId: uuid,
        minQty: z.number().int().min(0).max(1_000_000).nullable(),
        maxQty: z.number().int().min(0).max(1_000_000).nullable(),
      }),
      req.body,
    );
    const balance = await setStockLevels(c.id, body.productId, body.warehouseId, body);
    await audit(req, 'inventory.stock_levels_set', 'stock_balance', balance.id, { companyId: c.id, ...body });
    res.json({ balance });
  }),
);

/** Stock reports as JSON (screen / print) or as a CSV / Excel download. */
stockRouter.get(
  '/inventory/reports/:type',
  ah(async (req, res) => {
    const c = await company(req);
    const type = parse(z.enum(STOCK_REPORT_TYPES), req.params.type);
    const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
    const q = parse(
      z.object({
        format: z.enum(['json', 'csv', 'xlsx']).default('json'),
        warehouseId: uuid.optional(),
        from: ymd.optional(),
        to: ymd.optional(),
        status: z.string().trim().max(40).optional(),
        movementType: z.enum(['OPENING', 'RECEIPT', 'SALE_ISSUE', 'RETURN', 'SUPPLIER_RETURN', 'DAMAGED', 'ADJUSTMENT', 'TRANSFER']).optional(),
        q: z.string().trim().max(80).optional(),
      }),
      req.query,
    );
    const report = await buildStockReport(c.id, type, q);
    if (q.format === 'json') {
      res.json({ report, companyName: c.displayName || c.name });
      return;
    }
    const base = `stock-${type.replace('_', '-')}-${report.generatedAt.slice(0, 10)}`;
    await audit(req, 'inventory.report_export', 'stock_report', type, { companyId: c.id, format: q.format, rows: report.rows.length });
    if (q.format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${base}.csv"`);
      res.send(reportToCsv(report));
      return;
    }
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.xlsx"`);
    res.send(reportToXlsx(report, c.displayName || c.name));
  }),
);

// ───────────────────────── Transfers ─────────────────────────

const lineInput = z.object({ productId: uuid, qty: z.number().int().positive().max(1_000_000), notes: optText(300) });

stockRouter.get(
  '/stock-transfers',
  ah(async (req, res) => {
    const c = await company(req);
    const q = parse(
      z.object({
        status: z
          .string()
          .optional()
          .transform((s) => (s ? s.split(',').map((x) => x.trim()) : undefined))
          .pipe(z.array(z.enum(TRANSFER_STATUSES)).optional()),
        warehouseId: uuid.optional(),
        q: z.string().trim().max(80).optional(),
        mine: z.coerce.boolean().optional(),
        limit: z.coerce.number().int().min(1).max(500).optional(),
      }),
      req.query,
    );
    res.json(await listTransfers(c.id, { ...q, requestedById: q.mine ? req.user!.id : undefined }));
  }),
);

stockRouter.get(
  '/stock-transfers/approvals',
  ah(async (req, res) => {
    const c = await company(req);
    res.json({ items: await pendingApprovalsFor(c.id, actorOf(req, c)) });
  }),
);

stockRouter.get(
  '/stock-transfers/:id',
  ah(async (req, res) => {
    const c = await company(req);
    const t = await getTransfer(c.id, uuid.parse(req.params.id));
    if (!t) throw notFound('Stock transfer');
    res.json({ transfer: t });
  }),
);

stockRouter.post(
  '/stock-transfers',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    const body = parse(
      z.object({
        fromWarehouseId: uuid,
        toWarehouseId: uuid,
        reason: optText(300),
        notes: optText(1000),
        lines: z.array(lineInput).min(1).max(200),
        submit: z.boolean().optional(), // create + submit in one call
      }),
      req.body,
    );
    const actor = actorOf(req, c);
    let t = await createTransfer(c.id, actor, body);
    await audit(req, 'inventory.transfer_create', 'stock_transfer', t.id, { companyId: c.id, transferNumber: t.transferNumber });
    if (body.submit) {
      t = await submitTransfer(c.id, actor, t.id);
      await audit(req, 'inventory.transfer_submit', 'stock_transfer', t.id, { companyId: c.id, status: t.status, policyId: t.policyId });
    }
    res.status(201).json({ transfer: t });
  }),
);

stockRouter.patch(
  '/stock-transfers/:id',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    const body = parse(
      z.object({
        fromWarehouseId: uuid.optional(),
        toWarehouseId: uuid.optional(),
        reason: optText(300),
        notes: optText(1000),
        lines: z.array(lineInput).min(1).max(200).optional(),
      }),
      req.body,
    );
    const t = await updateDraft(c.id, actorOf(req, c), uuid.parse(req.params.id), body);
    await audit(req, 'inventory.transfer_update', 'stock_transfer', t.id, { companyId: c.id });
    res.json({ transfer: t });
  }),
);

/** One handler per workflow step: same auth + audit shape. */
function step(
  path: string,
  action: string,
  minRole: 'MEMBER',
  schema: z.ZodTypeAny,
  run: (companyId: string, actor: Actor, id: string, body: any) => Promise<{ id: string; status: string; transferNumber: string }>,
) {
  stockRouter.post(
    `/stock-transfers/:id/${path}`,
    ah(async (req, res) => {
      const c = await company(req);
      assertCompanyRole(req, c, minRole);
      const body = parse(schema, req.body ?? {});
      const t = await run(c.id, actorOf(req, c), uuid.parse(req.params.id), body);
      await audit(req, `inventory.transfer_${action}`, 'stock_transfer', t.id, { companyId: c.id, transferNumber: t.transferNumber, status: t.status });
      res.json({ transfer: t });
    }),
  );
}

step('submit', 'submit', 'MEMBER', z.object({}), (cid, a, id) => submitTransfer(cid, a, id));
step('approve', 'approve', 'MEMBER', z.object({ note: optText(500) }), (cid, a, id, b) => approveTransfer(cid, a, id, b.note));
step('reject', 'reject', 'MEMBER', z.object({ reason: z.string().trim().min(3).max(500) }), (cid, a, id, b) => rejectTransfer(cid, a, id, b.reason));
step(
  'dispatch',
  'dispatch',
  'MEMBER',
  z.object({ lines: z.array(z.object({ lineId: uuid, qty: z.number().int().min(0) })).optional(), note: optText(500) }),
  (cid, a, id, b) => dispatchTransfer(cid, a, id, b),
);
step(
  'receive',
  'receive',
  'MEMBER',
  z.object({
    lines: z.array(z.object({ lineId: uuid, qtyReceived: z.number().int().min(0), qtyShort: z.number().int().min(0).optional() })).max(200),
    close: z.boolean().optional(),
    note: optText(500),
  }),
  (cid, a, id, b) => receiveTransfer(cid, a, id, b),
);
step('cancel', 'cancel', 'MEMBER', z.object({ reason: optText(500) }), (cid, a, id, b) => cancelTransfer(cid, a, id, b.reason));

// ───────────────────────── Transfer policies ─────────────────────────

const policyBody = z.object({
  name: z.string().trim().min(2).max(120),
  isActive: z.boolean().optional(),
  priority: z.number().int().min(0).max(10_000).optional(),
  fromWarehouseId: uuid.optional().nullable(),
  toWarehouseId: uuid.optional().nullable(),
  minTotalValue: z.number().min(0).optional().nullable(),
  minTotalQty: z.number().int().min(1).optional().nullable(),
  approverRoles: z.array(z.enum(APPROVER_ROLES)).min(1).optional(),
  allowSelfApproval: z.boolean().optional(),
});

stockRouter.get(
  '/stock-transfer-policies',
  ah(async (req, res) => {
    const c = await company(req);
    res.json({ items: await listPolicies(c.id) });
  }),
);

stockRouter.post(
  '/stock-transfer-policies',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'ADMIN');
    const body = parse(policyBody, req.body);
    const policy = await createPolicy(c.id, body);
    await audit(req, 'inventory.transfer_policy_create', 'stock_transfer_policy', policy.id, { companyId: c.id, ...body });
    res.status(201).json({ policy });
  }),
);

stockRouter.patch(
  '/stock-transfer-policies/:id',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'ADMIN');
    const body = parse(policyBody.partial(), req.body);
    const policy = await updatePolicy(c.id, uuid.parse(req.params.id), body);
    await audit(req, 'inventory.transfer_policy_update', 'stock_transfer_policy', policy.id, { companyId: c.id, ...body });
    res.json({ policy });
  }),
);

stockRouter.delete(
  '/stock-transfer-policies/:id',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'ADMIN');
    const id = uuid.parse(req.params.id);
    await deletePolicy(c.id, id);
    await audit(req, 'inventory.transfer_policy_delete', 'stock_transfer_policy', id, { companyId: c.id });
    res.status(204).end();
  }),
);
