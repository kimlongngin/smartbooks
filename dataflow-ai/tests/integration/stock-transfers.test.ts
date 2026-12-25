import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { prisma } from '../../apps/api/src/lib/core';

/**
 * Multi-warehouse stock & transfer workflow, end to end over HTTP against the real database.
 * Uses a throwaway company per run (owner + one MEMBER).
 */
const app = createApp();

const csrfFrom = (headers: Record<string, unknown>) => {
  const rc = headers['set-cookie'];
  const cs = Array.isArray(rc) ? rc.map((c: string) => c.split(';')[0]).join('; ') : String(rc ?? '');
  return (headers['x-csrf-token'] as string) ?? cs.match(/df_csrf=([^;]+)/)?.[1] ?? '';
};

type Agent = ReturnType<typeof request.agent>;

describe('Multi-warehouse stock transfers', () => {
  const stamp = Date.now();
  const owner = request.agent(app);
  let ownerCsrf = '';
  let companyId = '';

  const as = (agent: Agent, csrf: string) => ({
    get: (path: string) => agent.get(`/api/v1${path}`).set('X-Company-Id', companyId),
    post: (path: string, body: unknown = {}) => agent.post(`/api/v1${path}`).set('X-CSRF-Token', csrf).set('X-Company-Id', companyId).send(body as object),
    patch: (path: string, body: unknown = {}) => agent.patch(`/api/v1${path}`).set('X-CSRF-Token', csrf).set('X-Company-Id', companyId).send(body as object),
    put: (path: string, body: unknown = {}) => agent.put(`/api/v1${path}`).set('X-CSRF-Token', csrf).set('X-Company-Id', companyId).send(body as object),
  });
  const ownerApi = () => as(owner, ownerCsrf);
  let memberApi: ReturnType<typeof as>;

  let mainId = '';
  let shopId = '';
  let productId = '';

  const balances = async () => {
    const rows = await prisma.stockBalance.findMany({ where: { productId }, include: { warehouse: true } });
    return Object.fromEntries(rows.map((r) => [r.warehouse.name, r.onHand]));
  };
  const companyStock = async () => (await prisma.product.findUniqueOrThrow({ where: { id: productId } })).stockQty;

  beforeAll(async () => {
    const reg = await owner.post('/api/v1/auth/register').send({ email: `wh-owner-${stamp}@nexora.test`, password: 'Password123!', name: 'WH Owner' });
    expect(reg.status).toBe(201);
    ownerCsrf = csrfFrom(reg.headers);
    const c = await owner.post('/api/v1/companies').set('X-CSRF-Token', ownerCsrf).send({ name: `WH Co ${stamp}`, baseCurrency: 'USD' });
    expect(c.status).toBe(201);
    companyId = c.body.company.id;
    await prisma.workspaceSubscription.update({ where: { companyId }, data: { customEntitlements: { maxMembers: 10 } } });

    const email = `wh-member-${stamp}@nexora.test`;
    const m = await ownerApi().post(`/companies/${companyId}/members`, { name: 'WH Member', email, password: 'Password123!', role: 'MEMBER' });
    expect(m.status).toBe(201);
    const grant = await ownerApi().patch(`/companies/${companyId}/members/${m.body.member.id}`, { modulePermissions: { modules: { sales_commerce: 'WRITE' } } });
    expect(grant.status).toBe(200);
    const agent = request.agent(app);
    const login = await agent.post('/api/v1/auth/login').send({ email, password: 'Password123!' });
    expect(login.status).toBe(200);
    memberApi = as(agent, csrfFrom(login.headers));

    const p = await ownerApi().post('/commerce/products', { sku: `WH-${stamp}`, name: 'Jasmine Rice 5kg', sellingPrice: 15, purchaseCost: 10, stockQty: 50 });
    expect(p.status).toBe(201);
    productId = p.body.product.id;
  });

  it('starts every company with its Main Warehouse and lets an admin add a branch store', async () => {
    const list = await ownerApi().get('/commerce/warehouses');
    expect(list.status).toBe(200);
    const main = list.body.items.find((w: { name: string }) => w.name === 'Main Warehouse');
    expect(main).toBeTruthy();
    expect(main.type).toBe('MAIN');
    expect(main.stats.totalUnits).toBe(50);
    mainId = main.id;

    expect((await memberApi.post('/commerce/warehouses', { code: 'RS', name: 'Riverside Shop' })).status).toBe(403);
    const created = await ownerApi().post('/commerce/warehouses', { code: 'rs', name: 'Riverside Shop', type: 'STORE' });
    expect(created.status).toBe(201);
    expect(created.body.warehouse.code).toBe('RS');
    shopId = created.body.warehouse.id;
    expect((await ownerApi().post('/commerce/warehouses', { code: 'RS2', name: 'riverside shop' })).status).toBe(409);
  });

  it('no longer allows instant transfers or outflows a warehouse cannot cover', async () => {
    const instant = await ownerApi().post('/commerce/inventory/movements', {
      productId, movementType: 'TRANSFER', quantityDelta: 5, warehouse: 'Main Warehouse', targetWarehouse: 'Riverside Shop', reason: 'test',
    });
    expect(instant.status).toBe(422);
    const negAdj = await ownerApi().post('/commerce/inventory/movements', {
      productId, movementType: 'ADJUSTMENT', quantityDelta: -3, warehouse: 'Riverside Shop', reason: 'shrinkage',
    });
    expect(negAdj.status).toBe(409);
    expect(negAdj.body.error ?? negAdj.body.message).toMatch(/Riverside Shop/);
  });

  it('auto-approves a small transfer, then dispatch → in transit → receive with a shortage', async () => {
    const pol = await ownerApi().post('/commerce/stock-transfer-policies', { name: 'Over $200 needs a manager', minTotalValue: 200 });
    expect(pol.status).toBe(201);

    const created = await memberApi.post('/commerce/stock-transfers', {
      fromWarehouseId: mainId, toWarehouseId: shopId, reason: 'Weekend restock', lines: [{ productId, qty: 5 }], submit: true,
    });
    expect(created.status).toBe(201);
    const t = created.body.transfer;
    expect(t.transferNumber).toMatch(/^TRF-\d{6}-\d{4}$/);
    expect(t.status).toBe('APPROVED'); // $50 < $200
    expect(t.requiresApproval).toBe(false);

    const sent = await memberApi.post(`/commerce/stock-transfers/${t.id}/dispatch`, {});
    expect(sent.status).toBe(200);
    expect(sent.body.transfer.status).toBe('IN_TRANSIT');
    expect((await memberApi.post(`/commerce/stock-transfers/${t.id}/dispatch`, {})).status).toBe(409); // no double dispatch
    expect(await balances()).toMatchObject({ 'Main Warehouse': 45, 'In Transit': 5 });
    expect(await companyStock()).toBe(50); // still ours while on the road

    const matrix = await ownerApi().get('/commerce/inventory/stock-matrix');
    const shopCol = matrix.body.warehouses.find((w: { id: string }) => w.id === shopId);
    expect(shopCol.stats.incomingUnits).toBe(5);
    expect(matrix.body.warehouses.some((w: { type: string }) => w.type === 'TRANSIT')).toBe(false);

    const lineId = sent.body.transfer.lines[0].id;
    const got = await memberApi.post(`/commerce/stock-transfers/${t.id}/receive`, { lines: [{ lineId, qtyReceived: 4 }], close: true, note: 'one bag torn' });
    expect(got.status).toBe(200);
    expect(got.body.transfer.status).toBe('RECEIVED');
    expect(got.body.transfer.lines[0]).toMatchObject({ qtyDispatched: 5, qtyReceived: 4, qtyShort: 1 });
    expect(await balances()).toMatchObject({ 'Main Warehouse': 45, 'Riverside Shop': 4, 'In Transit': 0 });
    expect(await companyStock()).toBe(49); // shortage written off

    const events = got.body.transfer.events.map((e: { action: string }) => e.action);
    expect(events).toEqual(['CREATED', 'SUBMITTED', 'AUTO_APPROVED', 'DISPATCHED', 'RECEIVED']);
  });

  it('holds a large transfer for approval: no self-approval, members cannot approve, reject needs a reason', async () => {
    const big = await ownerApi().post('/commerce/stock-transfers', { fromWarehouseId: mainId, toWarehouseId: shopId, lines: [{ productId, qty: 30 }], submit: true });
    expect(big.status).toBe(201);
    expect(big.body.transfer.status).toBe('PENDING_APPROVAL');
    const id = big.body.transfer.id;

    expect((await ownerApi().post(`/commerce/stock-transfers/${id}/approve`, {})).status).toBe(403); // own request
    expect((await memberApi.post(`/commerce/stock-transfers/${id}/approve`, {})).status).toBe(403); // role
    expect((await memberApi.post(`/commerce/stock-transfers/${id}/dispatch`, {})).status).toBe(409); // not approved yet
    expect((await ownerApi().get('/commerce/stock-transfers/approvals')).body.items).toHaveLength(0);

    const cancelled = await ownerApi().post(`/commerce/stock-transfers/${id}/cancel`, {});
    expect(cancelled.status).toBe(422); // reason required once submitted
    expect((await ownerApi().post(`/commerce/stock-transfers/${id}/cancel`, { reason: 'Wrong store' })).body.transfer.status).toBe('CANCELLED');
  });

  it('lets an owner approve a member request, then supports partial receipts', async () => {
    const req1 = await memberApi.post('/commerce/stock-transfers', { fromWarehouseId: mainId, toWarehouseId: shopId, lines: [{ productId, qty: 30 }], submit: true });
    expect(req1.body.transfer.status).toBe('PENDING_APPROVAL');
    const id = req1.body.transfer.id;

    const inbox = await ownerApi().get('/commerce/stock-transfers/approvals');
    expect(inbox.body.items.map((x: { id: string }) => x.id)).toContain(id);
    expect((await ownerApi().post(`/commerce/stock-transfers/${id}/reject`, { reason: 'no' })).status).toBe(400);

    const ok = await ownerApi().post(`/commerce/stock-transfers/${id}/approve`, { note: 'Go ahead' });
    expect(ok.status).toBe(200);
    expect(ok.body.transfer.status).toBe('APPROVED');
    const notif = await prisma.appNotification.findFirst({ where: { companyId, entityId: id, userId: { not: null } } });
    expect(notif?.title).toMatch(/approved/);

    const sent = await memberApi.post(`/commerce/stock-transfers/${id}/dispatch`, {});
    const lineId = sent.body.transfer.lines[0].id;
    const part = await memberApi.post(`/commerce/stock-transfers/${id}/receive`, { lines: [{ lineId, qtyReceived: 10 }] });
    expect(part.body.transfer.status).toBe('PARTIALLY_RECEIVED');
    expect((await memberApi.post(`/commerce/stock-transfers/${id}/receive`, { lines: [{ lineId, qtyReceived: 25 }] })).status).toBe(422); // only 20 left
    const rest = await memberApi.post(`/commerce/stock-transfers/${id}/receive`, { lines: [{ lineId, qtyReceived: 20 }] });
    expect(rest.body.transfer.status).toBe('RECEIVED');
    expect(await balances()).toMatchObject({ 'Main Warehouse': 15, 'Riverside Shop': 34, 'In Transit': 0 });
    expect(await companyStock()).toBe(49);
  });

  it('refuses to submit what the source warehouse cannot cover', async () => {
    const r = await memberApi.post('/commerce/stock-transfers', { fromWarehouseId: mainId, toWarehouseId: shopId, lines: [{ productId, qty: 16 }], submit: true });
    expect(r.status).toBe(409);
    expect(r.body.error ?? r.body.message).toMatch(/has 15, needs 16/);
    // the draft was created before the failed submit, and can be fixed and submitted
    const drafts = await memberApi.get('/commerce/stock-transfers?status=DRAFT');
    const draft = drafts.body.items[0];
    const fixed = await memberApi.patch(`/commerce/stock-transfers/${draft.id}`, { lines: [{ productId, qty: 15 }] });
    expect(fixed.status).toBe(200);
    expect((await memberApi.post(`/commerce/stock-transfers/${draft.id}/submit`, {})).body.transfer.status).toBe('APPROVED');
    expect((await memberApi.post(`/commerce/stock-transfers/${draft.id}/cancel`, { reason: 'Changed plan' })).body.transfer.status).toBe('CANCELLED');
  });

  it('counts a store against what that store holds, not the company total', async () => {
    const s = await ownerApi().post('/commerce/inventory/count-sessions', { warehouse: 'Riverside Shop' });
    expect(s.status).toBe(201);
    const line = await ownerApi().post(`/commerce/inventory/count-sessions/${s.body.session.id}/lines`, { productId, countedQty: 33 });
    expect(line.status).toBe(200);
    expect(line.body.line.expectedQty).toBe(34); // Riverside only (company total is 49)
    expect(line.body.line.variance).toBe(-1);
  });

  it('renames a warehouse everywhere and blocks deactivating one that still holds stock', async () => {
    const r = await ownerApi().patch(`/commerce/warehouses/${shopId}`, { name: 'Riverside Store' });
    expect(r.status).toBe(200);
    expect(await balances()).toMatchObject({ 'Riverside Store': 34 });
    expect(await prisma.inventoryMovement.count({ where: { productId, OR: [{ warehouse: 'Riverside Shop' }, { targetWarehouse: 'Riverside Shop' }] } })).toBe(0);
    expect(await prisma.warehouse.count({ where: { companyId, name: 'Riverside Shop' } })).toBe(0); // not resurrected by the trigger

    const off = await ownerApi().patch(`/commerce/warehouses/${shopId}`, { isActive: false });
    expect(off.status).toBe(409);
  });

  it('serves stock reports as JSON, CSV and Excel', async () => {
    const onHand = await memberApi.get(`/commerce/inventory/reports/on_hand?warehouseId=${shopId}`);
    expect(onHand.status).toBe(200);
    expect(onHand.body.companyName).toBeTruthy();
    expect(onHand.body.report.title).toBe('Stock On Hand by Warehouse');
    expect(onHand.body.report.rows).toEqual([expect.objectContaining({ warehouse: 'Riverside Store', onHand: 34, value: 340 })]);
    expect(onHand.body.report.totals).toMatchObject({ onHand: 34, value: 340 });

    const valuation = await memberApi.get('/commerce/inventory/reports/valuation');
    const main = valuation.body.report.rows.find((r: { warehouse: string }) => r.warehouse === 'Main Warehouse');
    expect(main).toMatchObject({ units: 15, value: 150 });
    expect(valuation.body.report.totals.units).toBe(49);

    const today = new Date().toISOString().slice(0, 10);
    const transfers = await memberApi.get(`/commerce/inventory/reports/transfers?from=${today}&to=${today}`);
    expect(transfers.body.report.totals).toMatchObject({ short: 1, received: 34 });

    const moves = await memberApi.get(`/commerce/inventory/reports/movements?warehouseId=${shopId}&movementType=TRANSFER`);
    expect(moves.body.report.rows.every((r: { qty: number }) => r.qty > 0)).toBe(true); // inflows seen from the store

    expect((await memberApi.get('/commerce/inventory/reports/nope')).status).toBe(400);
    expect((await memberApi.get('/commerce/inventory/reports/movements?from=2026-12-31&to=2026-01-01')).status).toBe(400);

    const csv = await memberApi.get('/commerce/inventory/reports/on_hand?format=csv');
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.headers['content-disposition']).toMatch(/stock-on-hand-\d{4}-\d{2}-\d{2}\.csv/);
    expect(csv.text.charCodeAt(0)).toBe(0xfeff);
    expect(csv.text.slice(1).split('\r\n')[0]).toBe('Warehouse,SKU,Product,Unit,On hand,Min,Max,Unit cost,Stock value,Status');

    const xlsx = await memberApi.get('/commerce/inventory/reports/low_stock?format=xlsx').buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers['content-type']).toMatch(/spreadsheetml/);
    expect((xlsx.body as Buffer).subarray(0, 2).toString()).toBe('PK'); // zip container
  });

  it('lists active branches for linking warehouses', async () => {
    await prisma.companyBranch.create({ data: { companyId, code: 'PP', name: 'Phnom Penh HQ', isHeadOffice: true } });
    await prisma.companyBranch.create({ data: { companyId, code: 'OLD', name: 'Closed branch', isActive: false } });
    const r = await memberApi.get('/commerce/warehouses/branches');
    expect(r.status).toBe(200);
    expect(r.body.items.map((b: { code: string }) => b.code)).toEqual(['PP']);
    const linked = await ownerApi().patch(`/commerce/warehouses/${shopId}`, { branchId: r.body.items[0].id });
    expect(linked.body.warehouse.branch).toMatchObject({ code: 'PP' });
  });

  it('keeps every product\'s warehouse balances equal to its company stock', async () => {
    const products = await prisma.product.findMany({ where: { companyId }, include: { stockBalances: true } });
    for (const p of products) expect(p.stockBalances.reduce((s, b) => s + b.onHand, 0)).toBe(p.stockQty);
  });
});
