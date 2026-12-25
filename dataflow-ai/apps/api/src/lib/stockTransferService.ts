import type { Prisma as P } from '@dataflow/database';
import { assertFeatureAllowed } from './subscriptions';
import { prisma, HttpError } from './core';
import { nextDocumentNumber } from './documentStudioEngine';
import { emitNotification } from './notificationsEngine';
import { postInventoryMovementGl, postInventoryMovementTx } from './commerceEngine';
import { getTransitWarehouse, getUsableWarehouse, warehouseOnHandMap } from './warehouseService';

/**
 * Inter-warehouse stock transfers.
 *
 *   DRAFT ─submit─▶ PENDING_APPROVAL ─approve─▶ APPROVED ─dispatch─▶ IN_TRANSIT ─receive─▶ RECEIVED
 *     │   (auto-approved when no policy matches) ─┘        │                    └─▶ PARTIALLY_RECEIVED ─receive─▶ …
 *     └─cancel─▶ CANCELLED ◀─cancel─ (PENDING / APPROVED)   PENDING ─reject─▶ REJECTED
 *
 * Stock moves through the company's system TRANSIT warehouse, as ordinary TRANSFER ledger movements:
 *   dispatch:  source → TRANSIT          (source on-hand drops, company total unchanged)
 *   receive:   TRANSIT → destination
 *   shortage:  DAMAGED at TRANSIT        (company total drops, GL write-off at cost)
 * Every state change locks the transfer row (SELECT … FOR UPDATE) and re-checks its status in the same
 * transaction as its movements, so double clicks and concurrent users cannot dispatch or receive twice.
 */

export const TRANSFER_STATUSES = [
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'REJECTED',
  'IN_TRANSIT',
  'PARTIALLY_RECEIVED',
  'RECEIVED',
  'CANCELLED',
] as const;
export type TransferStatus = (typeof TRANSFER_STATUSES)[number];

export const APPROVER_ROLES = ['OWNER', 'ADMIN', 'MEMBER'] as const;
const DEFAULT_APPROVER_ROLES = ['OWNER', 'ADMIN'];
const MAX_LINES = 200;

export interface Actor {
  id: string;
  name: string;
  /** Company role of the actor; null for a platform-admin override. */
  role: string | null;
  isPlatformAdmin: boolean;
}

const transferInclude = {
  fromWarehouse: { select: { id: true, code: true, name: true, type: true, branchId: true } },
  toWarehouse: { select: { id: true, code: true, name: true, type: true, branchId: true } },
  policy: { select: { id: true, name: true, minTotalValue: true, minTotalQty: true, approverRoles: true, allowSelfApproval: true } },
  lines: { orderBy: { productName: 'asc' } },
  events: { orderBy: { createdAt: 'asc' } },
} satisfies P.StockTransferInclude;

export type TransferDto = P.StockTransferGetPayload<{ include: typeof transferInclude }>;

// ───────────────────────── Policy evaluation (pure) ─────────────────────────

export interface PolicyRule {
  id: string;
  name: string;
  isActive: boolean;
  priority: number;
  ruleType: string;
  fromWarehouseId: string | null;
  toWarehouseId: string | null;
  minTotalValue: number | null;
  minTotalQty: number | null;
}

/**
 * Returns the approval-threshold rule that applies to a transfer, or null when it can be auto-approved.
 * A rule applies when its warehouse scope matches (null = any) and the transfer reaches its value OR quantity
 * threshold. Rules are tried in ascending priority, then the most specific scope first.
 */
export function findApplicableApprovalPolicy<T extends PolicyRule>(
  rules: T[],
  transfer: { fromWarehouseId: string; toWarehouseId: string; totalQty: number; totalValue: number },
): T | null {
  const specificity = (r: PolicyRule) => (r.fromWarehouseId ? 1 : 0) + (r.toWarehouseId ? 1 : 0);
  const candidates = rules
    .filter((r) => r.isActive && r.ruleType === 'APPROVAL_THRESHOLD')
    .filter((r) => (!r.fromWarehouseId || r.fromWarehouseId === transfer.fromWarehouseId) && (!r.toWarehouseId || r.toWarehouseId === transfer.toWarehouseId))
    .sort((a, b) => a.priority - b.priority || specificity(b) - specificity(a) || a.name.localeCompare(b.name));
  for (const r of candidates) {
    const byValue = r.minTotalValue !== null && transfer.totalValue >= r.minTotalValue;
    const byQty = r.minTotalQty !== null && transfer.totalQty >= r.minTotalQty;
    if (byValue || byQty) return r;
  }
  return null;
}

/** Whether an actor may approve / reject a transfer under its policy. Returns the reason when not. */
export function approvalDenialReason(
  actor: Actor,
  transfer: { requestedById: string | null },
  policy: { approverRoles: string[]; allowSelfApproval: boolean } | null,
): string | null {
  const roles = policy?.approverRoles?.length ? policy.approverRoles : DEFAULT_APPROVER_ROLES;
  if (!actor.isPlatformAdmin && !(actor.role && roles.includes(actor.role))) {
    return `Only ${roles.join(' / ')} can approve this transfer`;
  }
  if (!(policy?.allowSelfApproval ?? false) && transfer.requestedById && transfer.requestedById === actor.id) {
    return 'You cannot approve or reject a transfer you requested';
  }
  return null;
}

// ───────────────────────── Helpers ─────────────────────────

type Tx = P.TransactionClient;

async function lockTransfer(tx: Tx, companyId: string, id: string) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM app.stock_transfers WHERE id = ${id}::uuid AND company_id = ${companyId}::uuid FOR UPDATE`;
  if (!rows[0]) throw new HttpError(404, 'Stock transfer not found');
  return tx.stockTransfer.findUniqueOrThrow({ where: { id }, include: { lines: true, policy: true, fromWarehouse: true, toWarehouse: true } });
}

function assertStatus(t: { status: string; transferNumber: string }, allowed: TransferStatus[], action: string) {
  if (!allowed.includes(t.status as TransferStatus)) {
    throw new HttpError(409, `Cannot ${action} transfer ${t.transferNumber}: it is ${t.status.replace(/_/g, ' ').toLowerCase()}`);
  }
}

async function addEvent(tx: Tx, transferId: string, action: string, fromStatus: string | null, toStatus: string, actor: Actor, note?: string | null) {
  await tx.stockTransferEvent.create({
    data: { transferId, action, fromStatus, toStatus, actorId: actor.id, actorName: actor.name, note: note ?? null },
  });
}

const isManager = (a: Actor) => a.isPlatformAdmin || a.role === 'OWNER' || a.role === 'ADMIN';

function assertRequesterOrManager(actor: Actor, t: { requestedById: string | null }, action: string) {
  if (!isManager(actor) && t.requestedById !== actor.id) {
    throw new HttpError(403, `Only the requester or a company Owner/Admin can ${action} this transfer`);
  }
}

const link = (id: string) => `/app/commerce?tab=inventory&transfer=${id}`;

export function getTransfer(companyId: string, id: string) {
  return prisma.stockTransfer.findFirst({ where: { id, companyId }, include: transferInclude });
}

async function reload(id: string): Promise<TransferDto> {
  return prisma.stockTransfer.findUniqueOrThrow({ where: { id }, include: transferInclude });
}

// ───────────────────────── Queries ─────────────────────────

export async function listTransfers(
  companyId: string,
  opts: { status?: TransferStatus[]; warehouseId?: string; q?: string; requestedById?: string; limit?: number },
) {
  const where: P.StockTransferWhereInput = { companyId };
  if (opts.status?.length) where.status = { in: opts.status };
  if (opts.warehouseId) where.OR = [{ fromWarehouseId: opts.warehouseId }, { toWarehouseId: opts.warehouseId }];
  if (opts.requestedById) where.requestedById = opts.requestedById;
  if (opts.q) {
    where.AND = [
      {
        OR: [
          { transferNumber: { contains: opts.q, mode: 'insensitive' } },
          { reason: { contains: opts.q, mode: 'insensitive' } },
          { lines: { some: { OR: [{ productName: { contains: opts.q, mode: 'insensitive' } }, { sku: { contains: opts.q, mode: 'insensitive' } }] } } },
        ],
      },
    ];
  }
  const items = await prisma.stockTransfer.findMany({
    where,
    orderBy: { createdAt: 'desc' },
    take: opts.limit ?? 100,
    include: {
      fromWarehouse: { select: { id: true, code: true, name: true } },
      toWarehouse: { select: { id: true, code: true, name: true } },
      _count: { select: { lines: true } },
    },
  });
  const counts = await prisma.stockTransfer.groupBy({ by: ['status'], where: { companyId }, _count: { _all: true } });
  return { items, statusCounts: Object.fromEntries(counts.map((c) => [c.status, c._count._all])) };
}

/** Transfers waiting for approval that this actor is allowed to decide. */
export async function pendingApprovalsFor(companyId: string, actor: Actor) {
  const pending = await prisma.stockTransfer.findMany({
    where: { companyId, status: 'PENDING_APPROVAL' },
    orderBy: { submittedAt: 'asc' },
    include: transferInclude,
  });
  return pending.filter((t) => approvalDenialReason(actor, t, t.policy) === null);
}

// ───────────────────────── Create / edit draft ─────────────────────────

export interface TransferLineInput {
  productId: string;
  qty: number;
  notes?: string | null;
}

async function buildLines(companyId: string, lines: TransferLineInput[]) {
  if (lines.length === 0) throw new HttpError(422, 'Add at least one product to the transfer');
  if (lines.length > MAX_LINES) throw new HttpError(422, `A transfer can have at most ${MAX_LINES} products`);
  const ids = lines.map((l) => l.productId);
  if (new Set(ids).size !== ids.length) throw new HttpError(422, 'Each product can appear only once in a transfer');
  const products = await prisma.product.findMany({
    where: { companyId, id: { in: ids } },
    select: { id: true, sku: true, name: true, trackInventory: true, status: true, purchaseCost: true },
  });
  const map = new Map(products.map((p) => [p.id, p]));
  return lines.map((l) => {
    const p = map.get(l.productId);
    if (!p) throw new HttpError(422, 'Product not found in this company');
    if (!p.trackInventory) throw new HttpError(422, `"${p.name}" does not track inventory`);
    if (p.status === 'ARCHIVED') throw new HttpError(422, `"${p.name}" is archived`);
    if (!Number.isInteger(l.qty) || l.qty <= 0) throw new HttpError(422, `Quantity for "${p.name}" must be a whole number above 0`);
    return { productId: p.id, sku: p.sku, productName: p.name, qtyRequested: l.qty, unitCost: p.purchaseCost, notes: l.notes ?? null };
  });
}

function totals(lines: { qtyRequested: number; unitCost: number | null }[]) {
  const totalQty = lines.reduce((s, l) => s + l.qtyRequested, 0);
  const totalValue = Math.round(lines.reduce((s, l) => s + l.qtyRequested * (l.unitCost ?? 0), 0) * 100) / 100;
  return { totalQty, totalValue };
}

async function resolveRoute(companyId: string, fromWarehouseId: string, toWarehouseId: string) {
  if (fromWarehouseId === toWarehouseId) throw new HttpError(422, 'Source and destination warehouses must be different');
  const [from, to] = await Promise.all([
    getUsableWarehouse(companyId, fromWarehouseId, 'Source warehouse'),
    getUsableWarehouse(companyId, toWarehouseId, 'Destination warehouse'),
  ]);
  return { from, to };
}

export async function createTransfer(
  companyId: string,
  actor: Actor,
  input: { fromWarehouseId: string; toWarehouseId: string; reason?: string | null; notes?: string | null; lines: TransferLineInput[] },
) {
  await assertFeatureAllowed(companyId, 'stockTransfers');
  await resolveRoute(companyId, input.fromWarehouseId, input.toWarehouseId);
  const lines = await buildLines(companyId, input.lines);
  const transferNumber = await nextDocumentNumber(companyId, 'STOCK_TRANSFER', 'TRF');
  const created = await prisma.$transaction(async (tx) => {
    const t = await tx.stockTransfer.create({
      data: {
        companyId,
        transferNumber,
        fromWarehouseId: input.fromWarehouseId,
        toWarehouseId: input.toWarehouseId,
        reason: input.reason ?? null,
        notes: input.notes ?? null,
        ...totals(lines),
        requestedById: actor.id,
        requestedByName: actor.name,
        lines: { create: lines },
      },
    });
    await addEvent(tx, t.id, 'CREATED', null, 'DRAFT', actor);
    return t;
  });
  return reload(created.id);
}

export async function updateDraft(
  companyId: string,
  actor: Actor,
  id: string,
  input: { fromWarehouseId?: string; toWarehouseId?: string; reason?: string | null; notes?: string | null; lines?: TransferLineInput[] },
) {
  const current = await prisma.stockTransfer.findFirst({ where: { id, companyId } });
  if (!current) throw new HttpError(404, 'Stock transfer not found');
  assertRequesterOrManager(actor, current, 'edit');
  const fromId = input.fromWarehouseId ?? current.fromWarehouseId;
  const toId = input.toWarehouseId ?? current.toWarehouseId;
  await resolveRoute(companyId, fromId, toId);
  const lines = input.lines ? await buildLines(companyId, input.lines) : null;

  await prisma.$transaction(async (tx) => {
    const t = await lockTransfer(tx, companyId, id);
    assertStatus(t, ['DRAFT'], 'edit');
    if (lines) {
      await tx.stockTransferLine.deleteMany({ where: { transferId: id } });
      await tx.stockTransferLine.createMany({ data: lines.map((l) => ({ ...l, transferId: id })) });
    }
    await tx.stockTransfer.update({
      where: { id },
      data: {
        fromWarehouseId: fromId,
        toWarehouseId: toId,
        ...(input.reason !== undefined ? { reason: input.reason } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(lines ? totals(lines) : {}),
      },
    });
    await addEvent(tx, id, 'UPDATED', 'DRAFT', 'DRAFT', actor);
  });
  return reload(id);
}

// ───────────────────────── Submit (policy check) ─────────────────────────

export async function submitTransfer(companyId: string, actor: Actor, id: string) {
  const rules = await prisma.stockTransferPolicy.findMany({ where: { companyId, isActive: true } });

  const result = await prisma.$transaction(async (tx) => {
    const t = await lockTransfer(tx, companyId, id);
    assertStatus(t, ['DRAFT'], 'submit');
    assertRequesterOrManager(actor, t, 'submit');
    if (t.lines.length === 0) throw new HttpError(422, 'Add at least one product before submitting');
    if (!t.fromWarehouse.isActive || !t.toWarehouse.isActive) throw new HttpError(422, 'One of the warehouses has been deactivated');

    // Refresh costs so the policy sees today's value, and check the source can cover the request right now.
    const products = await tx.product.findMany({
      where: { id: { in: t.lines.map((l) => l.productId) } },
      select: { id: true, purchaseCost: true, allowNegativeStock: true },
    });
    const pMap = new Map(products.map((p) => [p.id, p]));
    const onHand = await warehouseOnHandMap(companyId, t.lines.map((l) => l.productId), t.fromWarehouse.name);
    const short = t.lines.filter((l) => !pMap.get(l.productId)?.allowNegativeStock && (onHand.get(l.productId) ?? 0) < l.qtyRequested);
    if (short.length > 0) {
      throw new HttpError(
        409,
        `Not enough stock in "${t.fromWarehouse.name}": ` +
          short.map((l) => `${l.productName} (has ${onHand.get(l.productId) ?? 0}, needs ${l.qtyRequested})`).join('; '),
      );
    }
    for (const l of t.lines) {
      const cost = pMap.get(l.productId)?.purchaseCost ?? null;
      if (cost !== l.unitCost) await tx.stockTransferLine.update({ where: { id: l.id }, data: { unitCost: cost } });
      l.unitCost = cost;
    }
    const sums = totals(t.lines);
    const policy = findApplicableApprovalPolicy(rules, { fromWarehouseId: t.fromWarehouseId, toWarehouseId: t.toWarehouseId, ...sums });
    const nextStatus: TransferStatus = policy ? 'PENDING_APPROVAL' : 'APPROVED';
    const now = new Date();
    await tx.stockTransfer.update({
      where: { id },
      data: {
        ...sums,
        status: nextStatus,
        submittedAt: now,
        requiresApproval: Boolean(policy),
        policyId: policy?.id ?? null,
        ...(policy ? {} : { approvedAt: now, approvedByName: 'Auto-approved (below policy thresholds)' }),
      },
    });
    await addEvent(tx, id, 'SUBMITTED', 'DRAFT', 'PENDING_APPROVAL', actor);
    if (!policy) await addEvent(tx, id, 'AUTO_APPROVED', 'PENDING_APPROVAL', 'APPROVED', actor, 'No approval rule matched');
    else
      await addEvent(
        tx,
        id,
        'APPROVAL_REQUIRED',
        'PENDING_APPROVAL',
        'PENDING_APPROVAL',
        actor,
        `Policy "${policy.name}": value ${sums.totalValue} / qty ${sums.totalQty}`,
      );
    return { number: t.transferNumber, policy, sums, from: t.fromWarehouse.name, to: t.toWarehouse.name };
  });

  if (result.policy) {
    await emitNotification({
      companyId,
      category: 'INVENTORY',
      title: `Transfer ${result.number} needs approval`,
      body: `${actor.name} requested ${result.sums.totalQty} units (value ${result.sums.totalValue}) from ${result.from} to ${result.to}.`,
      link: link(id),
      entityType: 'stock_transfer',
      entityId: id,
    });
  }
  return reload(id);
}

// ───────────────────────── Approve / reject ─────────────────────────

async function decide(companyId: string, actor: Actor, id: string, approve: boolean, note: string | null) {
  const t = await prisma.$transaction(async (tx) => {
    const t = await lockTransfer(tx, companyId, id);
    assertStatus(t, ['PENDING_APPROVAL'], approve ? 'approve' : 'reject');
    const denied = approvalDenialReason(actor, t, t.policy);
    if (denied) throw new HttpError(403, denied);
    const now = new Date();
    await tx.stockTransfer.update({
      where: { id },
      data: approve
        ? { status: 'APPROVED', approvedById: actor.id, approvedByName: actor.name, approvedAt: now }
        : { status: 'REJECTED', rejectedById: actor.id, rejectedByName: actor.name, rejectedAt: now, rejectionReason: note },
    });
    await addEvent(tx, id, approve ? 'APPROVED' : 'REJECTED', 'PENDING_APPROVAL', approve ? 'APPROVED' : 'REJECTED', actor, note);
    return t;
  });
  if (t.requestedById) {
    await emitNotification({
      companyId,
      userId: t.requestedById,
      category: 'INVENTORY',
      title: `Transfer ${t.transferNumber} ${approve ? 'approved' : 'rejected'}`,
      body: approve ? `${actor.name} approved it. It can now be dispatched.` : `${actor.name} rejected it: ${note}`,
      link: link(id),
      entityType: 'stock_transfer',
      entityId: id,
    });
  }
  return reload(id);
}

export const approveTransfer = (companyId: string, actor: Actor, id: string, note?: string | null) => decide(companyId, actor, id, true, note ?? null);

export function rejectTransfer(companyId: string, actor: Actor, id: string, reason: string) {
  if (reason.trim().length < 3) throw new HttpError(422, 'A reason (at least 3 characters) is required to reject a transfer');
  return decide(companyId, actor, id, false, reason.trim());
}

// ───────────────────────── Dispatch ─────────────────────────

/** Ships an approved transfer: each line leaves the source and enters TRANSIT. Lines may ship less than requested. */
export async function dispatchTransfer(
  companyId: string,
  actor: Actor,
  id: string,
  input: { lines?: { lineId: string; qty: number }[]; note?: string | null } = {},
) {
  const transit = await getTransitWarehouse(companyId);
  const t = await prisma.$transaction(async (tx) => {
    const t = await lockTransfer(tx, companyId, id);
    assertStatus(t, ['APPROVED'], 'dispatch');
    const override = new Map((input.lines ?? []).map((l) => [l.lineId, l.qty]));
    for (const lineId of override.keys()) {
      if (!t.lines.some((l) => l.id === lineId)) throw new HttpError(422, 'Line does not belong to this transfer');
    }
    let shipped = 0;
    for (const line of t.lines) {
      const qty = override.get(line.id) ?? line.qtyRequested;
      if (!Number.isInteger(qty) || qty < 0 || qty > line.qtyRequested) {
        throw new HttpError(422, `Dispatch quantity for "${line.productName}" must be between 0 and ${line.qtyRequested}`);
      }
      if (qty === 0) continue;
      const posted = await postInventoryMovementTx(tx, companyId, {
        productId: line.productId,
        movementType: 'TRANSFER',
        quantityDelta: qty,
        warehouse: t.fromWarehouse.name,
        targetWarehouse: transit.name,
        allowTransitWarehouse: true,
        reason: `Transfer ${t.transferNumber} dispatched to ${t.toWarehouse.name}`,
        referenceType: 'stock_transfer',
        referenceId: t.id,
        idempotencyKey: `trf:${t.id}:out:${line.id}`,
        actorId: actor.id,
        actorName: actor.name,
      });
      await tx.stockTransferLine.update({
        where: { id: line.id },
        data: { qtyDispatched: qty, unitCost: posted.movement.unitCost ?? line.unitCost },
      });
      shipped += qty;
    }
    if (shipped === 0) throw new HttpError(422, 'Dispatch at least one unit, or cancel the transfer');
    await tx.stockTransfer.update({
      where: { id },
      data: { status: 'IN_TRANSIT', dispatchedById: actor.id, dispatchedByName: actor.name, dispatchedAt: new Date() },
    });
    await addEvent(tx, id, 'DISPATCHED', 'APPROVED', 'IN_TRANSIT', actor, input.note ?? `${shipped} unit(s) shipped`);
    return t;
  });
  await emitNotification({
    companyId,
    category: 'INVENTORY',
    title: `Transfer ${t.transferNumber} is on its way`,
    body: `Dispatched from ${t.fromWarehouse.name} to ${t.toWarehouse.name}. Confirm receipt when it arrives.`,
    link: link(id),
    entityType: 'stock_transfer',
    entityId: id,
  });
  return reload(id);
}

// ───────────────────────── Receive ─────────────────────────

/**
 * Records goods arriving at the destination. Can be called several times (partial deliveries).
 * `qtyShort` writes units off as lost/damaged in transit; `close: true` writes off everything still outstanding.
 */
export async function receiveTransfer(
  companyId: string,
  actor: Actor,
  id: string,
  input: { lines: { lineId: string; qtyReceived: number; qtyShort?: number }[]; close?: boolean; note?: string | null },
) {
  const transit = await getTransitWarehouse(companyId);
  const glQueue: Awaited<ReturnType<typeof postInventoryMovementTx>>[] = [];

  const outcome = await prisma.$transaction(async (tx) => {
    const t = await lockTransfer(tx, companyId, id);
    assertStatus(t, ['IN_TRANSIT', 'PARTIALLY_RECEIVED'], 'receive');
    const byId = new Map(t.lines.map((l) => [l.id, l]));
    const given = new Map<string, { qtyReceived: number; qtyShort: number }>();
    for (const l of input.lines) {
      if (!byId.has(l.lineId)) throw new HttpError(422, 'Line does not belong to this transfer');
      if (given.has(l.lineId)) throw new HttpError(422, 'Each line can appear only once per receipt');
      given.set(l.lineId, { qtyReceived: l.qtyReceived, qtyShort: l.qtyShort ?? 0 });
    }
    // Sequence number keeps idempotency keys unique across several partial receipts of the same line.
    const seq = (await tx.stockTransferEvent.count({ where: { transferId: id, action: 'RECEIVED' } })) + 1;

    let received = 0;
    let written = 0;
    let outstandingAfter = 0;
    for (const line of t.lines) {
      const outstanding = line.qtyDispatched - line.qtyReceived - line.qtyShort;
      const g = given.get(line.id) ?? { qtyReceived: 0, qtyShort: 0 };
      if (![g.qtyReceived, g.qtyShort].every((n) => Number.isInteger(n) && n >= 0)) {
        throw new HttpError(422, `Quantities for "${line.productName}" must be whole numbers, 0 or more`);
      }
      let shortQty = g.qtyShort;
      if (g.qtyReceived + shortQty > outstanding) {
        throw new HttpError(422, `"${line.productName}": only ${outstanding} unit(s) are still in transit`);
      }
      if (input.close) shortQty = outstanding - g.qtyReceived; // write off whatever did not arrive

      if (g.qtyReceived > 0) {
        await postInventoryMovementTx(tx, companyId, {
          productId: line.productId,
          movementType: 'TRANSFER',
          quantityDelta: g.qtyReceived,
          warehouse: transit.name,
          targetWarehouse: t.toWarehouse.name,
          allowTransitWarehouse: true,
          reason: `Transfer ${t.transferNumber} received from ${t.fromWarehouse.name}`,
          referenceType: 'stock_transfer',
          referenceId: t.id,
          idempotencyKey: `trf:${t.id}:in:${line.id}:${seq}`,
          actorId: actor.id,
          actorName: actor.name,
        });
      }
      if (shortQty > 0) {
        const posted = await postInventoryMovementTx(tx, companyId, {
          productId: line.productId,
          movementType: 'DAMAGED',
          quantityDelta: shortQty,
          unitCost: line.unitCost,
          warehouse: transit.name,
          allowTransitWarehouse: true,
          reason: `Transfer ${t.transferNumber} shortage: ${input.note?.trim() || 'not received at destination'}`,
          referenceType: 'stock_transfer',
          referenceId: t.id,
          idempotencyKey: `trf:${t.id}:short:${line.id}:${seq}`,
          actorId: actor.id,
          actorName: actor.name,
        });
        glQueue.push(posted);
      }
      if (g.qtyReceived > 0 || shortQty > 0) {
        await tx.stockTransferLine.update({
          where: { id: line.id },
          data: { qtyReceived: line.qtyReceived + g.qtyReceived, qtyShort: line.qtyShort + shortQty },
        });
      }
      received += g.qtyReceived;
      written += shortQty;
      outstandingAfter += outstanding - g.qtyReceived - shortQty;
    }
    if (received + written === 0) throw new HttpError(422, 'Enter the quantities that arrived (or close the transfer to write off the rest)');

    const nextStatus: TransferStatus = outstandingAfter === 0 ? 'RECEIVED' : 'PARTIALLY_RECEIVED';
    await tx.stockTransfer.update({
      where: { id },
      data: { status: nextStatus, receivedById: actor.id, receivedByName: actor.name, receivedAt: new Date() },
    });
    const summary = `${received} received${written ? `, ${written} written off as shortage` : ''}${input.note?.trim() ? ` — ${input.note.trim()}` : ''}`;
    await addEvent(tx, id, 'RECEIVED', t.status, nextStatus, actor, summary);
    return { t, written, nextStatus };
  });

  for (const posted of glQueue) await postInventoryMovementGl(companyId, posted, actor.id, actor.name);

  if (outcome.written > 0) {
    await emitNotification({
      companyId,
      category: 'INVENTORY',
      title: `Shortage on transfer ${outcome.t.transferNumber}`,
      body: `${outcome.written} unit(s) did not arrive at ${outcome.t.toWarehouse.name} and were written off.`,
      link: link(id),
      entityType: 'stock_transfer',
      entityId: id,
    });
  }
  return reload(id);
}

// ───────────────────────── Cancel ─────────────────────────

export async function cancelTransfer(companyId: string, actor: Actor, id: string, reason?: string | null) {
  await prisma.$transaction(async (tx) => {
    const t = await lockTransfer(tx, companyId, id);
    assertStatus(t, ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'], 'cancel');
    assertRequesterOrManager(actor, t, 'cancel');
    if (t.status !== 'DRAFT' && (reason ?? '').trim().length < 3) {
      throw new HttpError(422, 'A reason (at least 3 characters) is required to cancel a submitted transfer');
    }
    await tx.stockTransfer.update({
      where: { id },
      data: { status: 'CANCELLED', cancelledById: actor.id, cancelledByName: actor.name, cancelledAt: new Date(), cancelReason: reason?.trim() || null },
    });
    await addEvent(tx, id, 'CANCELLED', t.status, 'CANCELLED', actor, reason?.trim() || null);
  });
  return reload(id);
}

// ───────────────────────── Policies ─────────────────────────

export interface PolicyInput {
  name: string;
  isActive?: boolean;
  priority?: number;
  fromWarehouseId?: string | null;
  toWarehouseId?: string | null;
  minTotalValue?: number | null;
  minTotalQty?: number | null;
  approverRoles?: string[];
  allowSelfApproval?: boolean;
}

async function validatePolicy(companyId: string, p: PolicyInput) {
  if ((p.minTotalValue ?? null) === null && (p.minTotalQty ?? null) === null) {
    throw new HttpError(422, 'Set a value threshold, a quantity threshold, or both');
  }
  for (const [wid, label] of [
    [p.fromWarehouseId, 'Source warehouse'],
    [p.toWarehouseId, 'Destination warehouse'],
  ] as const) {
    if (wid) await getUsableWarehouse(companyId, wid, label);
  }
  if (p.approverRoles && p.approverRoles.length === 0) throw new HttpError(422, 'Choose at least one approver role');
}

export function listPolicies(companyId: string) {
  return prisma.stockTransferPolicy.findMany({
    where: { companyId },
    orderBy: [{ priority: 'asc' }, { name: 'asc' }],
    include: { fromWarehouse: { select: { id: true, name: true } }, toWarehouse: { select: { id: true, name: true } } },
  });
}

export async function createPolicy(companyId: string, input: PolicyInput) {
  await validatePolicy(companyId, input);
  return prisma.stockTransferPolicy.create({
    data: {
      companyId,
      name: input.name.trim(),
      ruleType: 'APPROVAL_THRESHOLD',
      isActive: input.isActive ?? true,
      priority: input.priority ?? 100,
      fromWarehouseId: input.fromWarehouseId ?? null,
      toWarehouseId: input.toWarehouseId ?? null,
      minTotalValue: input.minTotalValue ?? null,
      minTotalQty: input.minTotalQty ?? null,
      approverRoles: input.approverRoles ?? DEFAULT_APPROVER_ROLES,
      allowSelfApproval: input.allowSelfApproval ?? false,
    },
  });
}

export async function updatePolicy(companyId: string, id: string, patch: Partial<PolicyInput>) {
  const existing = await prisma.stockTransferPolicy.findFirst({ where: { id, companyId } });
  if (!existing) throw new HttpError(404, 'Policy not found');
  const merged: PolicyInput = {
    name: patch.name ?? existing.name,
    fromWarehouseId: patch.fromWarehouseId !== undefined ? patch.fromWarehouseId : existing.fromWarehouseId,
    toWarehouseId: patch.toWarehouseId !== undefined ? patch.toWarehouseId : existing.toWarehouseId,
    minTotalValue: patch.minTotalValue !== undefined ? patch.minTotalValue : existing.minTotalValue,
    minTotalQty: patch.minTotalQty !== undefined ? patch.minTotalQty : existing.minTotalQty,
    approverRoles: patch.approverRoles ?? existing.approverRoles,
  };
  await validatePolicy(companyId, merged);
  return prisma.stockTransferPolicy.update({
    where: { id },
    data: {
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.isActive !== undefined ? { isActive: patch.isActive } : {}),
      ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
      ...(patch.fromWarehouseId !== undefined ? { fromWarehouseId: patch.fromWarehouseId } : {}),
      ...(patch.toWarehouseId !== undefined ? { toWarehouseId: patch.toWarehouseId } : {}),
      ...(patch.minTotalValue !== undefined ? { minTotalValue: patch.minTotalValue } : {}),
      ...(patch.minTotalQty !== undefined ? { minTotalQty: patch.minTotalQty } : {}),
      ...(patch.approverRoles !== undefined ? { approverRoles: patch.approverRoles } : {}),
      ...(patch.allowSelfApproval !== undefined ? { allowSelfApproval: patch.allowSelfApproval } : {}),
    },
  });
}

/** Deleting a rule never changes transfers already decided; pending ones fall back to Owner/Admin approval. */
export async function deletePolicy(companyId: string, id: string) {
  const existing = await prisma.stockTransferPolicy.findFirst({ where: { id, companyId } });
  if (!existing) throw new HttpError(404, 'Policy not found');
  await prisma.stockTransferPolicy.delete({ where: { id } });
}
