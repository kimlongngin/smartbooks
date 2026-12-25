import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';

const app = createApp();

describe('Nexora Inventory Management — Audit & Hardening Suite', () => {
  let agentA: ReturnType<typeof request.agent>;
  let csrfA = '';
  let companyA = '';

  let agentB: ReturnType<typeof request.agent>;
  let csrfB = '';
  let companyB = '';

  let prodId = '';

  beforeAll(async () => {
    // Workspace A
    agentA = request.agent(app);
    const regA = await agentA.post('/api/v1/auth/register').send({
      email: `inv-a-${Date.now()}@nexora.test`,
      password: 'Password123!',
      name: 'Inventory Manager A',
    });
    const rawA = regA.headers['set-cookie'];
    const cStrA = Array.isArray(rawA) ? rawA.map((c: string) => c.split(';')[0]).join('; ') : String(rawA ?? '');
    csrfA = (regA.headers['x-csrf-token'] as string) ?? cStrA.match(/df_csrf=([^;]+)/)?.[1] ?? '';
    const compA = await agentA.post('/api/v1/companies').set('X-CSRF-Token', csrfA).send({ name: 'Inv Test Co A', industry: 'Retail', baseCurrency: 'USD' });
    companyA = compA.body.company.id;

    // Workspace B (for workspace isolation test)
    agentB = request.agent(app);
    const regB = await agentB.post('/api/v1/auth/register').send({
      email: `inv-b-${Date.now()}@nexora.test`,
      password: 'Password123!',
      name: 'Inventory Manager B',
    });
    const rawB = regB.headers['set-cookie'];
    const cStrB = Array.isArray(rawB) ? rawB.map((c: string) => c.split(';')[0]).join('; ') : String(rawB ?? '');
    csrfB = (regB.headers['x-csrf-token'] as string) ?? cStrB.match(/df_csrf=([^;]+)/)?.[1] ?? '';
    const compB = await agentB.post('/api/v1/companies').set('X-CSRF-Token', csrfB).send({ name: 'Inv Test Co B', industry: 'Retail', baseCurrency: 'USD' });
    companyB = compB.body.company.id;
  });

  const hdrA = () => ({ 'X-CSRF-Token': csrfA, 'X-Company-Id': companyA });
  const hdrB = () => ({ 'X-CSRF-Token': csrfB, 'X-Company-Id': companyB });

  it('verifies Opening +20 -> Sale -2 -> Balance 18 and GL inventory valuation reconciliation', async () => {
    // Opening +20 at $10 unit cost ($200 opening valuation -> Dr 1300 $200, Cr 3100 $200)
    const p = await agentA.post('/api/v1/commerce/products').set(hdrA()).send({
      sku: 'INV-001',
      name: 'Organic Coffee Bean 1kg',
      sellingPrice: 20,
      purchaseCost: 10,
      stockQty: 20,
    });
    expect(p.status).toBe(201);
    prodId = p.body.product.id;
    expect(p.body.product.stockQty).toBe(20);

    // Sale -2 (confirm + invoice -> COGS $20 -> Dr 5100 $20, Cr 1300 $20)
    const ord = await agentA.post('/api/v1/commerce/orders').set(hdrA()).send({
      customerName: 'Dara Cafe',
      channel: 'POS',
      taxRatePct: 0,
      confirmImmediately: true,
      generateInvoice: true,
      items: [{ productId: prodId, productName: 'Organic Coffee Bean 1kg', sku: 'INV-001', quantity: 2, unitPrice: 20 }],
    });
    expect(ord.status).toBe(201);

    // Verify Balance = 18, Stock Value = $180, GL Account 1300 = $180, Reconciled = true
    const dash = await agentA.get('/api/v1/commerce/inventory/dashboard').set(hdrA());
    expect(dash.status).toBe(200);
    expect(dash.body.kpis.totalOnHand).toBe(18);
    expect(dash.body.kpis.totalStockValuation).toBe(180);
    expect(dash.body.kpis.glInventoryBalance).toBe(180);
    expect(dash.body.kpis.isReconciled).toBe(true);
  });

  it('supports Purchase Receipt, Customer Return, Damaged Stock (requires reason), and Duplicate Event Idempotency', async () => {
    // Purchase Receipt +5 at $10 -> balance 23
    const idem = `rcpt-${Date.now()}`;
    const r1 = await agentA.post('/api/v1/commerce/inventory/movements').set(hdrA()).send({
      productId: prodId,
      movementType: 'RECEIPT',
      quantityDelta: 5,
      unitCost: 10,
      idempotencyKey: idem,
      notes: 'Supplier PO-100',
    });
    expect(r1.status).toBe(201);
    expect(r1.body.movement.balanceAfter).toBe(23);

    // Duplicate event with same idempotencyKey must NOT double-add stock
    const r2 = await agentA.post('/api/v1/commerce/inventory/movements').set(hdrA()).send({
      productId: prodId,
      movementType: 'RECEIPT',
      quantityDelta: 5,
      unitCost: 10,
      idempotencyKey: idem,
      notes: 'Supplier PO-100 retry',
    });
    expect(r2.status).toBe(201);
    expect(r2.body.movement.id).toBe(r1.body.movement.id);

    // Customer Return +1 -> balance 24
    const ret = await agentA.post('/api/v1/commerce/inventory/movements').set(hdrA()).send({
      productId: prodId,
      movementType: 'RETURN',
      quantityDelta: 1,
      unitCost: 10,
      notes: 'Customer returned unopened bag',
    });
    expect(ret.status).toBe(201);
    expect(ret.body.movement.balanceAfter).toBe(24);

    // Damaged Stock without reason must be rejected (422)
    const badDmg = await agentA.post('/api/v1/commerce/inventory/movements').set(hdrA()).send({
      productId: prodId,
      movementType: 'DAMAGED',
      quantityDelta: 1,
    });
    expect(badDmg.status).toBe(422);

    // Damaged Stock with reason -> -1 -> balance 23
    const dmg = await agentA.post('/api/v1/commerce/inventory/movements').set(hdrA()).send({
      productId: prodId,
      movementType: 'DAMAGED',
      quantityDelta: 1,
      reason: 'Water damage in storage',
    });
    expect(dmg.status).toBe(201);
    expect(dmg.body.movement.balanceAfter).toBe(23);
  });

  it('prevents negative stock, handles concurrent sales safely, supports partial fulfillment, and enforces workspace isolation', async () => {
    // Negative stock prevention (current balance is 23; requesting 50 must fail with 409)
    const neg = await agentA.post('/api/v1/commerce/inventory/movements').set(hdrA()).send({
      productId: prodId,
      movementType: 'SALE_ISSUE',
      quantityDelta: 50,
    });
    expect(neg.status).toBe(409);

    // Create a single-stock product for concurrency race test
    const raceProd = await agentA.post('/api/v1/commerce/products').set(hdrA()).send({
      sku: 'RACE-001',
      name: 'Limited Edition Mug',
      sellingPrice: 30,
      purchaseCost: 15,
      stockQty: 1,
    });
    expect(raceProd.status).toBe(201);
    const raceProdId = raceProd.body.product.id;

    // Fire 2 concurrent SALE_ISSUE requests for the last 1 unit — exactly ONE succeeds, ONE gets 409!
    const [c1, c2] = await Promise.all([
      agentA.post('/api/v1/commerce/inventory/movements').set(hdrA()).send({
        productId: raceProdId,
        movementType: 'SALE_ISSUE',
        quantityDelta: 1,
        notes: 'Concurrent Sale 1',
      }),
      agentA.post('/api/v1/commerce/inventory/movements').set(hdrA()).send({
        productId: raceProdId,
        movementType: 'SALE_ISSUE',
        quantityDelta: 1,
        notes: 'Concurrent Sale 2',
      }),
    ]);
    const statuses = [c1.status, c2.status].sort();
    expect(statuses).toEqual([201, 409]);

    // Partial Fulfillment: create PENDING order for 4 units of prodId (balance 23), fulfill 2 first, then 2
    const pendingOrd = await agentA.post('/api/v1/commerce/orders').set(hdrA()).send({
      customerName: 'Bopha Mart',
      channel: 'MANUAL',
      taxRatePct: 0,
      confirmImmediately: false,
      generateInvoice: false,
      items: [{ productId: prodId, productName: 'Organic Coffee Bean 1kg', sku: 'INV-001', quantity: 4, unitPrice: 20 }],
    });
    expect(pendingOrd.status).toBe(201);
    const ordId = pendingOrd.body.order.id;
    const itemId = pendingOrd.body.order.items[0].id;

    const pf1 = await agentA.post(`/api/v1/commerce/orders/${ordId}/fulfill`).set(hdrA()).send({
      items: [{ orderItemId: itemId, quantity: 2 }],
    });
    expect(pf1.status).toBe(200);
    expect(pf1.body.order.fulfillmentStatus).toBe('PARTIAL');

    const pf2 = await agentA.post(`/api/v1/commerce/orders/${ordId}/fulfill`).set(hdrA()).send({
      items: [{ orderItemId: itemId, quantity: 2 }],
    });
    expect(pf2.status).toBe(200);
    expect(pf2.body.order.fulfillmentStatus).toBe('DELIVERED');

    // Workspace Isolation: Workspace B must NOT be able to adjust Workspace A's product
    const cross = await agentB.post('/api/v1/commerce/inventory/movements').set(hdrB()).send({
      productId: prodId,
      movementType: 'RECEIPT',
      quantityDelta: 5,
    });
    expect(cross.status).toBe(404);
  });
});
