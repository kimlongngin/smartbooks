/**
 * P&L check: a month of ordinary shop activity, run through the same endpoints the web and the phone use,
 * then the Profit & Loss (from the ledger) must match what really happened:
 * sales with VAT, a cancelled sale, a returned and refunded sale, a sale priced in riel, and a utility bill.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { prisma } from '../../apps/api/src/lib/core';

const app = createApp();

describe('Profit & Loss matches the business activity', () => {
  let agent: ReturnType<typeof request.agent>;
  let csrf = '';
  let companyId = '';
  const stamp = Date.now();
  const h = () => ({ 'X-CSRF-Token': csrf, 'X-Company-Id': companyId });
  const period = new Date().toISOString().slice(0, 7);

  beforeAll(async () => {
    agent = request.agent(app);
    const reg = await agent.post('/api/v1/auth/register').send({ email: `pnl-${stamp}@nexora.test`, password: 'Password123!', name: 'P&L Owner' });
    expect(reg.status).toBe(201);
    const raw = reg.headers['set-cookie'];
    const cookies = Array.isArray(raw) ? raw.map((c: string) => c.split(';')[0]).join('; ') : String(raw ?? '');
    csrf = (reg.headers['x-csrf-token'] as string) ?? cookies.match(/df_csrf=([^;]+)/)?.[1] ?? '';
    const comp = await agent.post('/api/v1/companies').set('X-CSRF-Token', csrf).send({ name: `P&L Shop ${stamp}`, industry: 'Retail', baseCurrency: 'USD' });
    expect(comp.status).toBe(201);
    companyId = comp.body.company.id;
  });

  const pnl = async () => {
    const r = await agent.get(`/api/v1/accounting/reports/pnl?period=${period}`).set(h());
    expect(r.status).toBe(200);
    return r.body as { totalRevenue: number; totalCogs: number; grossProfit: number; totalOperatingExpenses: number; netIncome: number };
  };
  const balance = async (code: string) => {
    const r = await agent.get('/api/v1/accounting/reports/trial-balance').set(h());
    const row = (r.body.rows ?? r.body.activeRows ?? []).find((x: { code: string }) => x.code === code);
    return row ? Number(row.balance) : 0;
  };
  const product = async (body: Record<string, unknown>) => {
    const r = await agent.post('/api/v1/commerce/products').set(h()).send(body);
    expect(r.status).toBe(201);
    return r.body.product.id as string;
  };
  const posSale = async (key: string, productId: string, quantity: number, taxRatePct: number, tendered: number) => {
    const r = await agent.post('/api/v1/commerce/pos/checkout').set(h()).send({
      idempotencyKey: `pnl-${stamp}-${key}`, channel: 'POS', taxRatePct, items: [{ productId, quantity }], payment: { method: 'CASH', tendered, reference: null },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.order as { id: string; grandTotal: number };
  };

  it('a cash sale with VAT: revenue without VAT, cost of the goods, VAT owed and cash in the till', async () => {
    const tea = await product({ sku: `PNL-TEA-${stamp}`, name: 'Tea box', sellingPrice: 10, purchaseCost: 4, stockQty: 20 });
    await posSale('s1', tea, 2, 10, 22);
    const p = await pnl();
    expect(p).toMatchObject({ totalRevenue: 20, totalCogs: 8, grossProfit: 12, netIncome: 12 });
    expect(await balance('2200')).toBe(2);
    expect(await balance('1010')).toBe(22);
  });

  it('a cancelled sale leaves no revenue or cost behind', async () => {
    const tea = (await prisma.product.findFirstOrThrow({ where: { companyId, sku: `PNL-TEA-${stamp}` } })).id;
    const ord = await agent.post('/api/v1/commerce/orders').set(h()).send({
      customerName: 'Credit customer', channel: 'POS', taxRatePct: 0, confirmImmediately: true, generateInvoice: true,
      items: [{ productId: tea, productName: 'Tea box', quantity: 3, unitPrice: 10 }],
    });
    expect(ord.status).toBe(201);
    expect((await pnl()).totalRevenue).toBe(50);
    const cancel = await agent.post(`/api/v1/commerce/orders/${ord.body.order.id}/cancel`).set(h()).send({ reason: 'Customer changed mind' });
    expect(cancel.status).toBe(200);
    expect(await pnl()).toMatchObject({ totalRevenue: 20, totalCogs: 8, netIncome: 12 });
    expect(await balance('1200')).toBe(0);
  });

  it('a returned and refunded sale comes out of revenue, VAT and cash; the goods go back on the shelf', async () => {
    const tea = (await prisma.product.findFirstOrThrow({ where: { companyId, sku: `PNL-TEA-${stamp}` } })).id;
    const order = await posSale('s3', tea, 1, 10, 11);
    expect((await pnl()).totalRevenue).toBe(30);
    const item = await prisma.salesOrderItem.findFirstOrThrow({ where: { orderId: order.id } });
    const ret = await agent.post(`/api/v1/commerce/orders/${order.id}/returns`).set(h()).send({
      reason: 'Wrong flavour', condition: 'GOOD', resolution: 'REFUND', items: [{ orderItemId: item.id, quantity: 1, restockable: true }],
    });
    expect(ret.status, JSON.stringify(ret.body)).toBe(201);
    const retId = ret.body.orderReturn.id;
    expect((await agent.post(`/api/v1/commerce/orders/${order.id}/returns/${retId}/inspect`).set(h()).send({})).status).toBe(200);
    const refund = await agent.post(`/api/v1/commerce/orders/${order.id}/returns/${retId}/refund`).set(h()).send({ amount: 11, method: 'CASH' });
    expect(refund.status, JSON.stringify(refund.body)).toBe(200);
    // Same refund again must not post twice.
    expect((await agent.post(`/api/v1/commerce/orders/${order.id}/returns/${retId}/refund`).set(h()).send({ amount: 11, method: 'CASH' })).status).toBe(200);

    expect(await pnl()).toMatchObject({ totalRevenue: 20, totalCogs: 8, grossProfit: 12, netIncome: 12 });
    expect(await balance('2200')).toBe(2);
    expect(await balance('1010')).toBe(22);
    expect(await balance('1200')).toBe(0);
  });

  it('a sale priced in riel is counted in dollars at the company rate', async () => {
    const noodles = await product({ sku: `PNL-KHR-${stamp}`, name: 'Noodles', sellingPrice: 41000, purchaseCost: 20500, currency: 'KHR', stockQty: 5 });
    await posSale('s4', noodles, 1, 0, 41000);
    const p = await pnl();
    expect(p).toMatchObject({ totalRevenue: 30, totalCogs: 13, grossProfit: 17 });
    expect(await balance('1010')).toBe(32);
  });

  it('a utility bill is an operating expense, and the statements still balance', async () => {
    const accounts = await agent.get('/api/v1/accounting/accounts').set(h());
    const rent = accounts.body.items.find((a: { code: string }) => a.code === '6200');
    const bill = await agent.post('/api/v1/accounting/bills').set(h()).send({
      supplierName: 'EDC Electricity', category: 'UTILITY', expenseAccountId: rent.id, subtotal: 50, taxAmount: 5, approveImmediately: true,
    });
    expect(bill.status).toBe(201);
    expect(await pnl()).toMatchObject({ totalRevenue: 30, totalCogs: 13, grossProfit: 17, totalOperatingExpenses: 50, netIncome: -33 });

    const tb = await agent.get('/api/v1/accounting/reports/trial-balance').set(h());
    expect(tb.body.isBalanced).toBe(true);
    const bs = await agent.get('/api/v1/accounting/reports/balance-sheet').set(h());
    expect(bs.body.isBalanced).toBe(true);
  });
});
