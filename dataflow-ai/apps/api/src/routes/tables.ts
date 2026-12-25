import { Router } from 'express';
import { assertFeatureAllowed } from '../lib/subscriptions';
import { z } from 'zod';
import { prisma, ah, parse, HttpError, audit, notFound } from '../lib/core';
import { resolveActiveCompany, assertCompanyRole } from '../middleware/company';
import { addRound, billView, closeBill, markServed, newTableToken, openBillFor, removeLine, tableMenuUrl, tablesBoard } from '../lib/diningTables';
import { generateKitchenTicketsPdf, generateParcelLabelsPdf, generateTableCardsPdf, type KitchenTicketInput } from '../lib/printLabelsPdf';
import { PAYMENT_METHODS } from '../lib/posCheckoutService';
import { publicWebUrl } from '../lib/payLinks';
import { ALERT_AREAS, markOrdersSeen, orderAttention } from '../lib/orderAttention';

/**
 * Staff side of dine-in tables (mounted under /commerce): the tables board, each table's bill, serving, closing the
 * bill, printing table QR cards, kitchen tickets for the cook, and parcel labels for delivery orders.
 */
export const tablesRouter = Router();

const tableInput = z.object({
  label: z.string().trim().min(1).max(40),
  zone: z.string().trim().max(60).optional().nullable(),
  seats: z.number().int().min(1).max(100).optional(),
});

const roundItems = z.array(z.object({ productId: z.string().uuid(), quantity: z.number().int().min(1).max(50) })).min(1).max(50);

async function tableOf(companyId: string, id: string) {
  const t = await prisma.diningTable.findFirst({ where: { id, companyId } });
  if (!t) throw notFound('Table');
  return t;
}

async function companySlug(companyId: string) {
  const c = await prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { id: true, slug: true } });
  return c.slug || c.id;
}

tablesRouter.get(
  '/tables',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'VIEWER');
    const tables = await tablesBoard(company!.id, req.hostname);
    const role = company!.role;
    res.json({
      tables,
      baseUrl: publicWebUrl(req.hostname),
      canManage: role === 'OWNER' || role === 'ADMIN' || Boolean(req.user?.role === 'ADMIN'),
      openBills: tables.filter((t) => t.bill).length,
      unserved: tables.reduce((s, t) => s + (t.bill?.unservedCount ?? 0), 0),
    });
  }),
);

tablesRouter.post(
  '/tables',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    await assertFeatureAllowed(company!.id, 'tableOrdering');
    const body = parse(z.union([z.object({ tables: z.array(tableInput).min(1).max(100) }), tableInput]), req.body);
    const list = 'tables' in body ? body.tables : [body];
    const labels = list.map((t) => t.label.toLowerCase());
    if (new Set(labels).size !== labels.length) throw new HttpError(422, 'Two tables have the same name');
    const existing = await prisma.diningTable.findMany({ where: { companyId: company!.id }, select: { label: true, sortOrder: true } });
    const taken = new Set(existing.map((t) => t.label.toLowerCase()));
    const clash = list.filter((t) => taken.has(t.label.toLowerCase())).map((t) => t.label);
    if (clash.length) throw new HttpError(409, `These tables already exist: ${clash.join(', ')}`, { existing: clash });
    let order = existing.reduce((m, t) => Math.max(m, t.sortOrder), 0);
    const created = await prisma.$transaction(
      list.map((t) =>
        prisma.diningTable.create({
          data: { companyId: company!.id, label: t.label, zone: t.zone?.trim() || null, seats: t.seats ?? 4, token: newTableToken(), sortOrder: ++order },
        }),
      ),
    );
    await audit(req, 'commerce.table_create', 'company', company!.id, { companyId: company!.id, tables: created.map((t) => t.label) });
    res.status(201).json({ created: created.length, tables: await tablesBoard(company!.id, req.hostname) });
  }),
);

tablesRouter.patch(
  '/tables/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const t = await tableOf(company!.id, req.params.id);
    const body = parse(
      tableInput.partial().extend({ isActive: z.boolean().optional(), sortOrder: z.number().int().min(0).max(100000).optional(), newCode: z.boolean().optional() }),
      req.body,
    );
    if (body.label && body.label.toLowerCase() !== t.label.toLowerCase()) {
      const dup = await prisma.diningTable.findFirst({ where: { companyId: company!.id, label: { equals: body.label, mode: 'insensitive' }, id: { not: t.id } } });
      if (dup) throw new HttpError(409, `A table named ${body.label} already exists`);
    }
    if (body.isActive === false && (await openBillFor(company!.id, t.id))) {
      throw new HttpError(409, 'This table has an open bill. Close or cancel the bill first.');
    }
    const updated = await prisma.diningTable.update({
      where: { id: t.id },
      data: {
        ...(body.label !== undefined ? { label: body.label } : {}),
        ...(body.zone !== undefined ? { zone: body.zone?.trim() || null } : {}),
        ...(body.seats !== undefined ? { seats: body.seats } : {}),
        ...(body.isActive !== undefined ? { isActive: body.isActive } : {}),
        ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
        // A new code makes the old printed QR stop working (e.g. a photo of it was shared).
        ...(body.newCode ? { token: newTableToken() } : {}),
      },
    });
    await audit(req, body.newCode ? 'commerce.table_new_code' : 'commerce.table_update', 'dining_table', t.id, { companyId: company!.id, label: updated.label });
    res.json({ table: { ...updated, token: undefined, menuUrl: tableMenuUrl(await companySlug(company!.id), updated.token, req.hostname) } });
  }),
);

tablesRouter.delete(
  '/tables/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const t = await tableOf(company!.id, req.params.id);
    if (await openBillFor(company!.id, t.id)) throw new HttpError(409, 'This table has an open bill. Close or cancel the bill first.');
    await prisma.diningTable.delete({ where: { id: t.id } });
    await audit(req, 'commerce.table_delete', 'dining_table', t.id, { companyId: company!.id, label: t.label });
    res.json({ ok: true });
  }),
);

tablesRouter.get(
  '/tables/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'VIEWER');
    const t = await tableOf(company!.id, req.params.id);
    const since = new Date();
    since.setHours(0, 0, 0, 0);
    const [bill, closedToday] = await Promise.all([
      openBillFor(company!.id, t.id),
      prisma.salesOrder.findMany({
        where: { companyId: company!.id, tableId: t.id, status: { not: 'PENDING' }, updatedAt: { gte: since } },
        orderBy: { updatedAt: 'desc' },
        take: 20,
        select: { id: true, orderNumber: true, status: true, paymentStatus: true, grandTotal: true, currency: true, updatedAt: true },
      }),
    ]);
    res.json({
      table: { id: t.id, label: t.label, zone: t.zone, seats: t.seats, isActive: t.isActive, menuUrl: tableMenuUrl(await companySlug(company!.id), t.token, req.hostname) },
      bill: billView(bill),
      closedToday,
    });
  }),
);

/** Staff add items for the table (the customer asked at the table instead of scanning). */
tablesRouter.post(
  '/tables/:id/items',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const t = await tableOf(company!.id, req.params.id);
    if (!t.isActive) throw new HttpError(409, 'This table is switched off');
    const body = parse(z.object({ items: roundItems, note: z.string().trim().max(300).optional().nullable() }), req.body);
    const r = await addRound({ companyId: company!.id, table: t, items: body.items, note: body.note, source: 'STAFF', actor: { id: req.user!.id, name: req.user!.name } });
    res.status(201).json({ round: r.round, bill: billView(r.bill) });
  }),
);

tablesRouter.post(
  '/tables/:id/serve',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const t = await tableOf(company!.id, req.params.id);
    const body = parse(z.object({ itemIds: z.array(z.string().uuid()).max(200).optional() }), req.body ?? {});
    res.json({ bill: billView(await markServed(company!.id, t.id, body.itemIds)) });
  }),
);

tablesRouter.delete(
  '/tables/:id/items/:itemId',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const t = await tableOf(company!.id, req.params.id);
    const bill = await removeLine(company!.id, t.id, req.params.itemId);
    await audit(req, 'commerce.table_item_remove', 'dining_table', t.id, { companyId: company!.id, itemId: req.params.itemId });
    res.json({ bill: billView(bill) });
  }),
);

tablesRouter.post(
  '/tables/:id/close',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const t = await tableOf(company!.id, req.params.id);
    const body = parse(
      z.object({
        method: z.enum(PAYMENT_METHODS).default('CASH'),
        tendered: z.number().positive().optional().nullable(),
        reference: z.string().trim().max(120).optional().nullable(),
        idempotencyKey: z.string().trim().min(8).max(120),
      }),
      req.body,
    );
    const r = await closeBill({ companyId: company!.id, tableId: t.id, ...body, actor: { id: req.user!.id, name: req.user!.name } });
    if (!r.duplicate) {
      await audit(req, 'commerce.table_close', 'sales_order', r.order.id, { companyId: company!.id, table: t.label, amount: r.order.grandTotal, method: body.method });
    }
    res.status(r.duplicate ? 200 : 201).json({
      orderId: r.order.id,
      orderNumber: r.order.orderNumber,
      total: r.order.grandTotal,
      currency: r.order.currency,
      paymentStatus: r.order.paymentStatus,
      change: r.change,
      receiptDocumentId: r.receiptDocumentId,
      invoiceDocumentId: r.invoiceDocumentId,
    });
  }),
);

/** Table QR cards to print and stand on each table. */
tablesRouter.post(
  '/tables/labels/pdf',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(z.object({ tableIds: z.array(z.string().uuid()).max(200).optional(), paper: z.enum(['A4_4UP', 'A6']).default('A4_4UP') }), req.body ?? {});
    const tables = await prisma.diningTable.findMany({
      where: { companyId: company!.id, isActive: true, ...(body.tableIds?.length ? { id: { in: body.tableIds } } : {}) },
      orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
    });
    if (!tables.length) throw new HttpError(404, 'No active tables to print. Add tables first.');
    const [slug, comp, branding] = await Promise.all([
      companySlug(company!.id),
      prisma.company.findUniqueOrThrow({ where: { id: company!.id }, select: { name: true, displayName: true } }),
      prisma.salesStoreBranding.findUnique({ where: { companyId: company!.id }, select: { brandName: true, brandNameKm: true } }),
    ]);
    const pdf = await generateTableCardsPdf(
      tables.map((t) => ({ label: t.label, zone: t.zone, url: tableMenuUrl(slug, t.token, req.hostname) })),
      { paper: body.paper, shopName: branding?.brandName || comp.displayName || comp.name, shopNameKm: branding?.brandNameKm },
    );
    await audit(req, 'commerce.table_labels_print', 'company', company!.id, { companyId: company!.id, tables: tables.length, paper: body.paper });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="table-qr-${Date.now()}.pdf"`);
    res.send(pdf);
  }),
);

/** New-order badge and sound for the phone: new customer orders, table bills waiting for food, newest arrival. */
tablesRouter.get(
  '/order-alerts',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'VIEWER');
    res.json(await orderAttention(company!.id, req.user!.id));
  }),
);

/** Opening Orders (area ALL) or AI Sales (area AI) clears those red badges for this person. */
tablesRouter.post(
  '/order-alerts/seen',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'VIEWER');
    const body = parse(z.object({ area: z.enum(['ONLINE', 'AI', 'ALL']).default('ALL') }), req.body ?? {});
    await markOrdersSeen(company!.id, req.user!.id, body.area === 'ALL' ? ALERT_AREAS : [body.area]);
    res.json(await orderAttention(company!.id, req.user!.id));
  }),
);

type TicketOrder = {
  orderNumber: string;
  customerName: string;
  notes: string | null;
  orderDate: Date;
  table: { label: string; zone: string | null } | null;
  items: { productName: string; variantLabel: string | null; quantity: number; round: number; addedAt: Date; servedAt: Date | null }[];
};

/**
 * The cook's ticket for one order. scope LATEST = the newest round only, UNSERVED = everything not served yet,
 * ALL = the whole order (served lines greyed). A round number picks that round.
 */
function kitchenTicket(o: TicketOrder, scope: 'LATEST' | 'UNSERVED' | 'ALL', round?: number): KitchenTicketInput {
  const tableTag = o.table ? `Table ${o.table.label}${o.table.zone ? ` (${o.table.zone})` : ''}` : null;
  // Notes on a table bill are "Table T-01 (Main Hall)" then one "Round N: …" line per round with a note.
  const roundNotes = new Map<number, string>();
  const other: string[] = [];
  for (const line of (o.notes ?? '').split('\n').map((l) => l.trim()).filter(Boolean)) {
    const m = /^Round (\d+): (.+)$/.exec(line);
    if (m) roundNotes.set(Number(m[1]), [roundNotes.get(Number(m[1])), m[2]].filter(Boolean).join(' · '));
    else if (line !== tableTag && line !== 'Table bill') other.push(line);
  }
  const latest = o.items.reduce((m, i) => Math.max(m, i.round), 1);
  const pick = round ?? (scope === 'LATEST' ? latest : null);
  const lines = o.items.filter((i) => (pick != null ? i.round === pick : scope === 'UNSERVED' ? !i.servedAt : true));
  if (!lines.length) {
    throw new HttpError(409, scope === 'UNSERVED' && pick == null ? 'Everything on this order has been served. Print the whole order instead.' : 'That round has no items.');
  }
  const rounds = new Map<number, KitchenTicketInput['rounds'][number]>();
  for (const i of lines) {
    const r = rounds.get(i.round) ?? { round: i.round, at: i.addedAt, note: roundNotes.get(i.round) ?? null, items: [] };
    if (i.addedAt < r.at) r.at = i.addedAt;
    r.items.push({ name: i.productName, variant: i.variantLabel, quantity: i.quantity, served: Boolean(i.servedAt) });
    rounds.set(i.round, r);
  }
  const roundList = [...rounds.values()].sort((a, b) => a.round - b.round);
  let guest: string | null = o.customerName.trim();
  if (tableTag) guest = guest === tableTag ? null : guest.replace(` · ${tableTag}`, '').trim() || null;
  const [scopeLabel, scopeLabelKm] =
    pick != null
      ? o.table
        ? pick === 1
          ? ['NEW ORDER · Round 1', 'ការកម្ម៉ង់ថ្មី']
          : [`ADD-ON · Round ${pick}`, `កម្ម៉ង់បន្ថែម លើកទី ${pick}`]
        : ['ORDER', 'ការកម្ម៉ង់']
      : scope === 'UNSERVED'
        ? ['NOT SERVED YET', 'មិនទាន់បម្រើ']
        : ['WHOLE ORDER', 'ការកម្ម៉ង់ទាំងមូល'];
  return {
    orderNumber: o.orderNumber,
    table: o.table,
    guest,
    scopeLabel,
    scopeLabelKm,
    rounds: roundList,
    note: other.join(' · ') || null,
  };
}

/** Kitchen tickets: what the cook makes, for a table round, what is not served yet, or the whole order. */
tablesRouter.post(
  '/kitchen-tickets/pdf',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        orderId: z.string().uuid(),
        scope: z.enum(['LATEST', 'UNSERVED', 'ALL']).optional(),
        round: z.number().int().min(1).max(500).optional(),
        paper: z.enum(['RECEIPT_80', 'RECEIPT_58', 'A6']).default('RECEIPT_80'),
      }),
      req.body,
    );
    const order = await prisma.salesOrder.findFirst({
      where: { id: body.orderId, companyId: company!.id },
      include: {
        table: { select: { label: true, zone: true } },
        items: { select: { productName: true, variantLabel: true, quantity: true, round: true, addedAt: true, servedAt: true }, orderBy: [{ round: 'asc' }, { addedAt: 'asc' }] },
      },
    });
    if (!order) throw notFound('Order');
    if (order.status === 'CANCELLED') throw new HttpError(409, 'This order is cancelled');
    const scope = body.scope ?? (order.tableId ? 'UNSERVED' : 'ALL');
    const [comp, branding] = await Promise.all([
      prisma.company.findUniqueOrThrow({ where: { id: company!.id }, select: { name: true, displayName: true, timezone: true } }),
      prisma.salesStoreBranding.findUnique({ where: { companyId: company!.id }, select: { brandName: true } }),
    ]);
    const pdf = await generateKitchenTicketsPdf([kitchenTicket(order, scope, body.round)], {
      paper: body.paper,
      shopName: branding?.brandName || comp.displayName || comp.name,
      timezone: comp.timezone,
      printedBy: req.user?.name ?? null,
    });
    await audit(req, 'commerce.kitchen_ticket_print', 'sales_order', order.id, { companyId: company!.id, scope, round: body.round ?? null, paper: body.paper });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="kitchen-${order.orderNumber}.pdf"`);
    res.send(pdf);
  }),
);

/** Parcel labels for delivery orders: who it's from, who it goes to, cash to collect, order QR. */
tablesRouter.post(
  '/parcel-labels/pdf',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(z.object({ orderIds: z.array(z.string().uuid()).min(1).max(100), paper: z.enum(['LABEL_100X150', 'A6', 'A4_4UP']).default('LABEL_100X150') }), req.body);
    const orders = await prisma.salesOrder.findMany({
      where: { companyId: company!.id, id: { in: body.orderIds } },
      include: { items: { select: { productName: true, quantity: true } } },
      orderBy: { orderDate: 'asc' },
    });
    if (!orders.length) throw notFound('Orders');
    const cancelled = orders.filter((o) => o.status === 'CANCELLED').map((o) => o.orderNumber);
    if (cancelled.length) throw new HttpError(409, `Cancelled orders cannot be shipped: ${cancelled.join(', ')}`);
    // Dine-in orders are not shipped: the cook needs a kitchen ticket, not a parcel label with an address and COD.
    const dineIn = orders.filter((o) => o.tableId);
    if (dineIn.length) {
      if (dineIn.length !== orders.length) throw new HttpError(409, `Table orders have no parcel to ship: ${dineIn.map((o) => o.orderNumber).join(', ')}. Print their kitchen ticket instead.`);
      const full = await prisma.salesOrder.findMany({
        where: { id: { in: dineIn.map((o) => o.id) } },
        include: {
          table: { select: { label: true, zone: true } },
          items: { select: { productName: true, variantLabel: true, quantity: true, round: true, addedAt: true, servedAt: true }, orderBy: [{ round: 'asc' }, { addedAt: 'asc' }] },
        },
        orderBy: { orderDate: 'asc' },
      });
      const [c, b] = await Promise.all([
        prisma.company.findUniqueOrThrow({ where: { id: company!.id }, select: { name: true, displayName: true, timezone: true } }),
        prisma.salesStoreBranding.findUnique({ where: { companyId: company!.id }, select: { brandName: true } }),
      ]);
      const pdf = await generateKitchenTicketsPdf(
        full.map((o) => kitchenTicket(o, o.items.some((i) => !i.servedAt) ? 'UNSERVED' : 'ALL')),
        { paper: body.paper === 'A6' ? 'A6' : 'RECEIPT_80', shopName: b?.brandName || c.displayName || c.name, timezone: c.timezone, printedBy: req.user?.name ?? null },
      );
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="kitchen-${Date.now()}.pdf"`);
      res.send(pdf);
      return;
    }
    const [comp, branding] = await Promise.all([
      prisma.company.findUniqueOrThrow({ where: { id: company!.id }, select: { name: true, displayName: true, phone: true, address: true, city: true } }),
      prisma.salesStoreBranding.findUnique({ where: { companyId: company!.id }, select: { brandName: true, contactPhone: true } }),
    ]);
    const pdf = await generateParcelLabelsPdf(
      orders.map((o) => ({
        orderNumber: o.orderNumber,
        orderDate: o.orderDate,
        customerName: o.customerName,
        customerPhone: o.customerPhone,
        customerAddress: o.customerAddress,
        currency: o.currency,
        grandTotal: o.grandTotal,
        paidAmount: o.paidAmount,
        items: o.items.map((i) => ({ name: i.productName, quantity: i.quantity })),
      })),
      {
        paper: body.paper,
        shop: {
          name: branding?.brandName || comp.displayName || comp.name,
          phone: branding?.contactPhone || comp.phone,
          address: [comp.address, comp.city].filter(Boolean).join(', ') || null,
        },
      },
    );
    await audit(req, 'commerce.parcel_labels_print', 'company', company!.id, { companyId: company!.id, orders: orders.length, paper: body.paper });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="parcel-labels-${Date.now()}.pdf"`);
    res.send(pdf);
  }),
);
