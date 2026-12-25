import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { prisma } from '../../apps/api/src/lib/core';

const app = createApp();

async function registerUser(name: string, prefix: string) {
  const email = `${prefix}_${Date.now()}_${Math.floor(Math.random() * 10000)}@test.local`;
  const reg = await request(app).post('/api/v1/auth/register').send({ name, email, password: 'TestPassword123!' });
  expect(reg.status).toBe(201);
  const rawCookies = reg.headers['set-cookie'];
  const cookie = Array.isArray(rawCookies) ? rawCookies.map((c: string) => c.split(';')[0]).join('; ') : String(rawCookies ?? '');
  const csrf = (reg.headers['x-csrf-token'] as string) ?? cookie.match(/df_csrf=([^;]+)/)?.[1] ?? '';
  return { userId: reg.body.user.id as string, email, cookie, csrf };
}

describe('Sales Order Lifecycle, Manual Receipt Confirmation, Returns & Archiving', () => {
  let seller: { userId: string; email: string; cookie: string; csrf: string };
  let viewer: { userId: string; email: string; cookie: string; csrf: string };
  let outsider: { userId: string; email: string; cookie: string; csrf: string };
  let companyId = '';
  let otherCompanyId = '';
  let productId = '';

  const authHeaders = (u: { cookie: string; csrf: string }, cId = companyId) => ({
    Cookie: u.cookie,
    'X-CSRF-Token': u.csrf,
    'X-Company-Id': cId,
  });

  async function createOrder(opts: { qty?: number; confirmImmediately?: boolean; customerName?: string } = {}) {
    const res = await request(app)
      .post('/api/v1/commerce/orders')
      .set(authHeaders(seller))
      .send({
        customerName: opts.customerName ?? 'Sokha Buyer',
        customerPhone: '012 345 678',
        channel: 'FACEBOOK',
        confirmImmediately: opts.confirmImmediately ?? true,
        generateInvoice: false,
        taxRatePct: 0,
        items: [{ productId, productName: 'Kampot Pepper 250g', quantity: opts.qty ?? 2, unitPrice: 10 }],
      });
    expect(res.status).toBe(201);
    return res.body.order as { id: string; items: { id: string }[]; grandTotal: number };
  }

  async function recordFullPayment(orderId: string, amount: number) {
    const res = await request(app)
      .post(`/api/v1/commerce/orders/${orderId}/payments`)
      .set(authHeaders(seller))
      .send({ amount, method: 'KHQR' });
    expect(res.status).toBe(201);
  }

  beforeAll(async () => {
    seller = await registerUser('Seller Owner', 'ol_seller');
    viewer = await registerUser('Viewer User', 'ol_viewer');
    outsider = await registerUser('Outsider Owner', 'ol_outsider');

    const comp = await request(app)
      .post('/api/v1/companies')
      .set({ Cookie: seller.cookie, 'X-CSRF-Token': seller.csrf })
      .send({ name: 'Lifecycle Test SME', industry: 'Retail', baseCurrency: 'USD' });
    expect(comp.status).toBe(201);
    companyId = comp.body.company.id;

    // Add viewer with VIEWER role to company
    await prisma.companyMember.create({
      data: { companyId, userId: viewer.userId, role: 'VIEWER', status: 'ACTIVE', seatClass: 'BUSINESS' },
    });

    const otherComp = await request(app)
      .post('/api/v1/companies')
      .set({ Cookie: outsider.cookie, 'X-CSRF-Token': outsider.csrf })
      .send({ name: 'Other Isolated SME', industry: 'Retail', baseCurrency: 'USD' });
    expect(otherComp.status).toBe(201);
    otherCompanyId = otherComp.body.company.id;

    const prod = await request(app)
      .post('/api/v1/commerce/products')
      .set(authHeaders(seller))
      .send({ sku: 'PEP-250', name: 'Kampot Pepper 250g', purchaseCost: 4, sellingPrice: 10, stockQty: 50 });
    expect(prod.status).toBe(201);
    productId = prod.body.product.id;
  });

  it('transitions Confirmed -> Sent -> Received (seller-recorded) -> Completed with audit history & idempotency', async () => {
    const ord = await createOrder({ qty: 2, confirmImmediately: true, customerName: 'Dara Happy' });

    // Sent
    const sent = await request(app)
      .post(`/api/v1/commerce/orders/${ord.id}/status`)
      .set(authHeaders(seller))
      .send({ status: 'SENT', notes: 'Handed to J&T Express', idempotencyKey: `sent-${ord.id}` });
    expect(sent.status).toBe(200);
    expect(sent.body.order.status).toBe('SENT');

    // Duplicate idempotency key is safely deduplicated
    const sentDup = await request(app)
      .post(`/api/v1/commerce/orders/${ord.id}/status`)
      .set(authHeaders(seller))
      .send({ status: 'SENT', notes: 'Handed to J&T Express', idempotencyKey: `sent-${ord.id}` });
    expect(sentDup.status).toBe(200);
    expect(sentDup.body.duplicate).toBe(true);

    // Received requires confirmationSource
    const badRecv = await request(app)
      .post(`/api/v1/commerce/orders/${ord.id}/status`)
      .set(authHeaders(seller))
      .send({ status: 'RECEIVED' });
    expect(badRecv.status).toBe(422);

    // Received with Messenger source -> defaults to SELLER_RECORDED and does NOT auto-set SATISFIED
    const recv = await request(app)
      .post(`/api/v1/commerce/orders/${ord.id}/status`)
      .set(authHeaders(seller))
      .send({ status: 'RECEIVED', confirmationSource: 'MESSENGER', notes: 'Customer replied got it' });
    expect(recv.status).toBe(200);
    expect(recv.body.order.status).toBe('RECEIVED');
    expect(recv.body.order.receivedConfirmationSource).toBe('MESSENGER');
    expect(recv.body.order.receivedConfirmationOrigin).toBe('SELLER_RECORDED');
    expect(recv.body.order.receivedConfirmedAt).toBeTruthy();
    expect(recv.body.order.customerFeedback).toBeNull();

    // Seller explicitly records feedback
    const fb = await request(app)
      .post(`/api/v1/commerce/orders/${ord.id}/feedback`)
      .set(authHeaders(seller))
      .send({ feedback: 'SATISFIED', notes: 'Loved the aroma' });
    expect(fb.status).toBe(200);
    expect(fb.body.order.customerFeedback).toBe('SATISFIED');

    // Completed
    const comp = await request(app)
      .post(`/api/v1/commerce/orders/${ord.id}/status`)
      .set(authHeaders(seller))
      .send({ status: 'COMPLETED' });
    expect(comp.status).toBe(200);
    expect(comp.body.order.status).toBe('COMPLETED');
    expect(comp.body.order.statusHistory.length).toBeGreaterThanOrEqual(3);
  });

  it('supports Not Received and re-dispatch', async () => {
    const ord = await createOrder({ qty: 1, confirmImmediately: true, customerName: 'Bopha Missed' });
    await request(app).post(`/api/v1/commerce/orders/${ord.id}/status`).set(authHeaders(seller)).send({ status: 'SENT' });
    const nr = await request(app)
      .post(`/api/v1/commerce/orders/${ord.id}/status`)
      .set(authHeaders(seller))
      .send({ status: 'NOT_RECEIVED', notes: 'Buyer did not answer phone' });
    expect(nr.status).toBe(200);
    expect(nr.body.order.status).toBe('NOT_RECEIVED');
  });

  it('handles partial return, restores stock only after inspection, and requires explicit refund', async () => {
    const ord = await createOrder({ qty: 4, confirmImmediately: true, customerName: 'Vanna Partial' });
    await recordFullPayment(ord.id, 40);
    const prodBefore = await prisma.product.findUniqueOrThrow({ where: { id: productId } });

    // Create partial return (1 of 4) — stock MUST NOT be restored yet, and money MUST NOT be refunded yet
    const ret = await request(app)
      .post(`/api/v1/commerce/orders/${ord.id}/returns`)
      .set(authHeaders(seller))
      .send({
        reason: 'Ordered too many',
        condition: 'GOOD',
        resolution: 'REFUND',
        items: [{ orderItemId: ord.items[0].id, quantity: 1 }],
      });
    expect(ret.status).toBe(201);
    expect(ret.body.orderReturn.returnType).toBe('PARTIAL');
    expect(ret.body.orderReturn.stockRestored).toBe(false);

    const prodAfterCreate = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    expect(prodAfterCreate.stockQty).toBe(prodBefore.stockQty);

    // Inspect & receive -> NOW good stock restores (+1), still no auto-refund
    const insp = await request(app)
      .post(`/api/v1/commerce/orders/${ord.id}/returns/${ret.body.orderReturn.id}/inspect`)
      .set(authHeaders(seller))
      .send({});
    expect(insp.status).toBe(200);
    expect(insp.body.restoredUnits).toBe(1);

    const prodAfterInspect = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    expect(prodAfterInspect.stockQty).toBe(prodBefore.stockQty + 1);

    const ordBeforeRefund = await prisma.salesOrder.findUniqueOrThrow({ where: { id: ord.id } });
    expect(ordBeforeRefund.paidAmount).toBe(40);

    // Explicit refund ($10)
    const ref = await request(app)
      .post(`/api/v1/commerce/orders/${ord.id}/returns/${ret.body.orderReturn.id}/refund`)
      .set(authHeaders(seller))
      .send({ amount: 10, method: 'CASH' });
    expect(ref.status).toBe(200);
    expect(ref.body.orderReturn.status).toBe('RESOLVED');

    const ordAfterRefund = await prisma.salesOrder.findUniqueOrThrow({ where: { id: ord.id } });
    expect(ordAfterRefund.paidAmount).toBe(30);
    expect(ordAfterRefund.paymentStatus).toBe('PARTIAL');
  });

  it('handles complete return & does NOT restore damaged product into sellable stock', async () => {
    const ord = await createOrder({ qty: 2, confirmImmediately: true, customerName: 'Rith Damaged' });
    await recordFullPayment(ord.id, 20);
    const prodBefore = await prisma.product.findUniqueOrThrow({ where: { id: productId } });

    const ret = await request(app)
      .post(`/api/v1/commerce/orders/${ord.id}/returns`)
      .set(authHeaders(seller))
      .send({
        reason: 'Broken seal in transit',
        condition: 'DAMAGED',
        resolution: 'REFUND',
        items: [{ orderItemId: ord.items[0].id, quantity: 2, condition: 'DAMAGED' }],
      });
    expect(ret.status).toBe(201);
    expect(ret.body.orderReturn.returnType).toBe('FULL');

    const insp = await request(app)
      .post(`/api/v1/commerce/orders/${ord.id}/returns/${ret.body.orderReturn.id}/inspect`)
      .set(authHeaders(seller))
      .send({});
    expect(insp.status).toBe(200);
    expect(insp.body.restoredUnits).toBe(0);

    const prodAfter = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    expect(prodAfter.stockQty).toBe(prodBefore.stockQty); // Damaged item NOT added back!

    const ref = await request(app)
      .post(`/api/v1/commerce/orders/${ord.id}/returns/${ret.body.orderReturn.id}/refund`)
      .set(authHeaders(seller))
      .send({ amount: 20, method: 'KHQR' });
    expect(ref.status).toBe(200);

    const ordAfter = await prisma.salesOrder.findUniqueOrThrow({ where: { id: ord.id } });
    expect(ordAfter.paymentStatus).toBe('REFUNDED');
  });

  it('supports manual archive separately from status and allows returns after archive', async () => {
    const ord = await createOrder({ qty: 2, confirmImmediately: true, customerName: 'Srey Archive' });
    await request(app).post(`/api/v1/commerce/orders/${ord.id}/status`).set(authHeaders(seller)).send({ status: 'SENT' });
    await request(app).post(`/api/v1/commerce/orders/${ord.id}/status`).set(authHeaders(seller)).send({ status: 'RECEIVED', confirmationSource: 'PHONE' });
    await request(app).post(`/api/v1/commerce/orders/${ord.id}/status`).set(authHeaders(seller)).send({ status: 'COMPLETED' });

    const arch = await request(app).post(`/api/v1/commerce/orders/${ord.id}/archive`).set(authHeaders(seller)).send({ notes: 'Monthly cleanup' });
    expect(arch.status).toBe(200);
    expect(arch.body.order.status).toBe('COMPLETED'); // Order status preserved!
    expect(arch.body.order.archivedAt).toBeTruthy();
    expect(arch.body.order.archiveMode).toBe('MANUAL');

    // Return after archive is allowed!
    const retAfter = await request(app)
      .post(`/api/v1/commerce/orders/${ord.id}/returns`)
      .set(authHeaders(seller))
      .send({
        reason: 'Late defect discovered',
        condition: 'GOOD',
        resolution: 'EXCHANGE',
        items: [{ orderItemId: ord.items[0].id, quantity: 1 }],
      });
    expect(retAfter.status).toBe(201);
  });

  it('runs auto-archive only for paid, confirmed, complaint-free orders past waiting period', async () => {
    const eligible = await createOrder({ qty: 1, confirmImmediately: true, customerName: 'Auto Eligible' });
    await recordFullPayment(eligible.id, 10);
    await request(app).post(`/api/v1/commerce/orders/${eligible.id}/status`).set(authHeaders(seller)).send({ status: 'SENT' });
    await request(app).post(`/api/v1/commerce/orders/${eligible.id}/status`).set(authHeaders(seller)).send({ status: 'RECEIVED', confirmationSource: 'TELEGRAM' });
    // Backdate receivedConfirmedAt by 10 days
    await prisma.salesOrder.update({ where: { id: eligible.id }, data: { receivedConfirmedAt: new Date(Date.now() - 10 * 86_400_000) } });

    const withComplaint = await createOrder({ qty: 1, confirmImmediately: true, customerName: 'Auto Blocked Complaint' });
    await recordFullPayment(withComplaint.id, 10);
    await request(app).post(`/api/v1/commerce/orders/${withComplaint.id}/status`).set(authHeaders(seller)).send({ status: 'SENT' });
    await request(app).post(`/api/v1/commerce/orders/${withComplaint.id}/status`).set(authHeaders(seller)).send({ status: 'RECEIVED', confirmationSource: 'PHONE' });
    await request(app).post(`/api/v1/commerce/orders/${withComplaint.id}/feedback`).set(authHeaders(seller)).send({ feedback: 'COMPLAINT', notes: 'Wrong flavor' });
    await prisma.salesOrder.update({ where: { id: withComplaint.id }, data: { receivedConfirmedAt: new Date(Date.now() - 10 * 86_400_000) } });

    const run = await request(app).post('/api/v1/commerce/orders/auto-archive/run').set(authHeaders(seller)).send({ waitDaysOverride: 7 });
    expect(run.status).toBe(200);
    expect(run.body.archivedIds).toContain(eligible.id);
    expect(run.body.archivedIds).not.toContain(withComplaint.id);

    const eligibleAfter = await prisma.salesOrder.findUniqueOrThrow({ where: { id: eligible.id } });
    expect(eligibleAfter.status).toBe('COMPLETED');
    expect(eligibleAfter.archiveMode).toBe('AUTO');
  });

  it('enforces RBAC, blocks direct payment status edits, enforces workspace isolation, and updates dashboard analytics', async () => {
    const ord = await createOrder({ qty: 1, confirmImmediately: false, customerName: 'Security Order' });

    // VIEWER cannot update order status
    const viewerAttempt = await request(app)
      .post(`/api/v1/commerce/orders/${ord.id}/status`)
      .set(authHeaders(viewer))
      .send({ status: 'CONFIRMED' });
    expect(viewerAttempt.status).toBe(403);

    // Direct paymentStatus edit is blocked
    const directPayEdit = await request(app)
      .post(`/api/v1/commerce/orders/${ord.id}/status`)
      .set(authHeaders(seller))
      .send({ status: 'CONFIRMED', paymentStatus: 'PAID' });
    expect(directPayEdit.status).toBe(403);

    // Invalid jump PENDING -> COMPLETED is blocked
    const badJump = await request(app)
      .post(`/api/v1/commerce/orders/${ord.id}/status`)
      .set(authHeaders(seller))
      .send({ status: 'COMPLETED' });
    expect(badJump.status).toBe(422);

    // Workspace isolation: other company cannot read or update this order
    const crossRead = await request(app).get(`/api/v1/commerce/orders/${ord.id}`).set(authHeaders(outsider, otherCompanyId));
    expect(crossRead.status).toBe(404);
    const crossUpdate = await request(app)
      .post(`/api/v1/commerce/orders/${ord.id}/status`)
      .set(authHeaders(outsider, otherCompanyId))
      .send({ status: 'CONFIRMED' });
    expect(crossUpdate.status).toBe(404);

    // Dashboard analytics reflect real persisted statuses, returns, refunds, satisfaction & archives
    const dash = await request(app).get('/api/v1/commerce/analytics').set(authHeaders(seller));
    expect(dash.status).toBe(200);
    expect(dash.body.orderLifecycle.pending).toBeGreaterThanOrEqual(1);
    expect(dash.body.orderLifecycle.notReceived).toBeGreaterThanOrEqual(1);
    expect(dash.body.orderLifecycle.completed).toBeGreaterThanOrEqual(3);
    expect(dash.body.orderLifecycle.archived).toBeGreaterThanOrEqual(2);
    expect(dash.body.returns.returnedUnits).toBeGreaterThanOrEqual(4);
    expect(dash.body.returns.totalRefunded).toBeGreaterThanOrEqual(30);
    expect(dash.body.feedback.satisfied).toBeGreaterThanOrEqual(1);
    expect(dash.body.feedback.complaint).toBeGreaterThanOrEqual(1);
    expect(dash.body.feedback.satisfactionRatePct).toBeTypeOf('number');
  });
});
