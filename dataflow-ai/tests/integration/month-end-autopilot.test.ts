import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';

const app = createApp();

const ym = (d: Date) => `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
const thisMonth = ym(new Date());
const lastMonth = (() => {
  const d = new Date();
  return ym(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)));
})();
const today = new Date().toISOString().slice(0, 10);

type Check = { code: string; status: string; fix: string | null; items: { id: string; fixable?: boolean }[] };
const find = (checks: Check[], code: string) => checks.find((c) => c.code === code)!;

describe('Month-End Autopilot — one click from sale to tax payment', () => {
  let agent: ReturnType<typeof request.agent>;
  let csrf = '';
  let companyId = '';
  let productId = '';

  beforeAll(async () => {
    agent = request.agent(app);
    const reg = await agent.post('/api/v1/auth/register').send({ email: `mec-${Date.now()}@nexora.test`, password: 'Password123!', name: 'Owner Close' });
    expect(reg.status).toBe(201);
    const raw = reg.headers['set-cookie'];
    const cookieStr = Array.isArray(raw) ? raw.map((c: string) => c.split(';')[0]).join('; ') : String(raw ?? '');
    csrf = (reg.headers['x-csrf-token'] as string) ?? cookieStr.match(/df_csrf=([^;]+)/)?.[1] ?? '';
    const comp = await agent.post('/api/v1/companies').set('X-CSRF-Token', csrf).send({ name: 'Month End Co', industry: 'Retail', baseCurrency: 'USD' });
    expect(comp.status).toBe(201);
    companyId = comp.body.company.id;

    const prod = await agent.post('/api/v1/commerce/products').set(h()).send({ sku: 'MEC-1', name: 'Close Widget', sellingPrice: 100, purchaseCost: 30, stockQty: 10 });
    expect(prod.status).toBe(201);
    productId = prod.body.product.id;
  });

  const h = () => ({ 'X-CSRF-Token': csrf, 'X-Company-Id': companyId });

  it('flags a confirmed sale that was never invoiced, then one click invoices it and drafts the tax return', async () => {
    // Confirmed with VAT 10% but no invoice → nothing in the ledger (stock is already issued).
    const ord = await agent.post('/api/v1/commerce/orders').set(h()).send({
      customerName: 'Dara Shop',
      channel: 'POS',
      taxRatePct: 10,
      confirmImmediately: true,
      generateInvoice: false,
      items: [{ productId, productName: 'Close Widget', sku: 'MEC-1', quantity: 2, unitPrice: 100 }],
    });
    expect(ord.status).toBe(201);
    const orderId = ord.body.order.id;

    const before = await agent.get(`/api/v1/accounting/close/${thisMonth}`).set(h());
    expect(before.status).toBe(200);
    const sales = find(before.body.checks, 'SALES_NOT_POSTED');
    expect(sales.status).toBe('FAIL');
    expect(sales.fix).toBe('AUTO');
    expect(sales.items.map((i) => i.id)).toContain(orderId);
    expect(find(before.body.checks, 'TAX_RETURN').status).not.toBe('PASS');
    expect(before.body.health.blockers).toBeGreaterThan(0);

    const run = await agent.post(`/api/v1/accounting/close/${thisMonth}/run`).set(h()).send({});
    expect(run.status).toBe(200);
    expect(run.body.actions.find((a: { code: string }) => a.code === 'SALES_NOT_POSTED').result).toBe('DONE');
    expect(run.body.actions.find((a: { code: string }) => a.code === 'TAX_RETURN').result).toBe('DONE');
    expect(run.body.locked).toBe(false); // the month is still running
    expect(run.body.lockSkippedReason).toMatch(/not ended/i);

    const s = run.body.state;
    expect(find(s.checks, 'SALES_NOT_POSTED').status).toBe('PASS');
    expect(find(s.checks, 'TAX_RETURN').status).toBe('PASS');
    expect(s.health.score).toBeGreaterThan(before.body.health.score);
    // Revenue $200 net, COGS $60, VAT $20 out → monthly tax = VAT 20 + 1% prepayment 2.
    expect(s.pnl.totalRevenue).toBe(200);
    expect(s.pnl.totalCogs).toBe(60);
    expect(s.pnl.profitBeforeTax).toBe(140);
    expect(s.pnl.estimatedTaxOnProfit).toBe(28);
    expect(s.pnl.profitAfterTax).toBe(112);
    expect(s.tax.outputVatUsd).toBe(20);
    expect(s.tax.prepaymentToiUsd).toBe(2);
    expect(s.tax.estimatedTotalTaxUsd).toBe(22);
    expect(s.tax.returnId).toBeTruthy();

    // Running again is idempotent.
    const again = await agent.post(`/api/v1/accounting/close/${thisMonth}/run`).set(h()).send({});
    expect(again.status).toBe(200);
    expect(again.body.state.pnl.totalRevenue).toBe(200);
  });

  it('P&L report filters by period and shows profit after tax', async () => {
    const pnl = await agent.get('/api/v1/accounting/reports/pnl').query({ period: thisMonth }).set(h());
    expect(pnl.status).toBe(200);
    expect(pnl.body.range).toBe(thisMonth);
    expect(pnl.body.totalRevenue).toBe(200);
    expect(pnl.body.profitAfterTax).toBe(112);
    const empty = await agent.get('/api/v1/accounting/reports/pnl').query({ period: lastMonth }).set(h());
    expect(empty.body.totalRevenue).toBe(0);
  });

  it('flags products sold below cost and lets an admin accept the exception', async () => {
    const ord = await agent.post('/api/v1/commerce/orders').set(h()).send({
      customerName: 'Clearance Buyer',
      channel: 'POS',
      taxRatePct: 0,
      confirmImmediately: true,
      generateInvoice: true,
      items: [{ productId, productName: 'Close Widget', sku: 'MEC-1', quantity: 1, unitPrice: 20 }],
    });
    expect(ord.status).toBe(201);
    let state = (await agent.get(`/api/v1/accounting/close/${thisMonth}`).set(h())).body;
    // 2 × $100 + 1 × $20 = $220 for 3 units costing $90 → still profitable overall for the product.
    expect(find(state.checks, 'SALES_BELOW_COST').status).toBe('PASS');

    const loss = await agent.post('/api/v1/commerce/orders').set(h()).send({
      customerName: 'Clearance Buyer',
      channel: 'POS',
      taxRatePct: 0,
      confirmImmediately: true,
      generateInvoice: true,
      items: [{ productId, productName: 'Close Widget', sku: 'MEC-1', quantity: 6, unitPrice: 1 }],
    });
    expect(loss.status).toBe(201);
    state = (await agent.get(`/api/v1/accounting/close/${thisMonth}`).set(h())).body;
    const below = find(state.checks, 'SALES_BELOW_COST');
    expect(below.status).toBe('WARN');

    const bad = await agent.post(`/api/v1/accounting/close/${thisMonth}/dismiss`).set(h()).send({ code: 'SALES_BELOW_COST', itemId: below.items[0].id, reason: 'x' });
    expect(bad.status).toBe(400);
    const ok = await agent
      .post(`/api/v1/accounting/close/${thisMonth}/dismiss`)
      .set(h())
      .send({ code: 'SALES_BELOW_COST', itemId: below.items[0].id, reason: 'Clearance sale approved by owner' });
    expect(ok.status).toBe(200);
    expect(find(ok.body.checks, 'SALES_BELOW_COST').status).toBe('PASS');
  });

  it('records the GDT tax payment in the ledger and marks the return paid', async () => {
    // Refresh the return (more sales were added since the last run).
    const fix = await agent.post(`/api/v1/accounting/close/${thisMonth}/fix`).set(h()).send({ code: 'TAX_RETURN' });
    expect(fix.status).toBe(200);
    const total = fix.body.state.tax.estimatedTotalTaxUsd;
    expect(total).toBeGreaterThan(0);

    const noRef = await agent.post(`/api/v1/accounting/close/${thisMonth}/pay-tax`).set(h()).send({ paidAt: today, method: 'BANK', paymentRef: 'ABA-778899' });
    expect(noRef.status).toBe(422);

    const pay = await agent
      .post(`/api/v1/accounting/close/${thisMonth}/pay-tax`)
      .set(h())
      .send({ paidAt: today, method: 'BANK', paymentRef: 'ABA-778899', officialFilingRef: 'GDT-EF-2026-0001' });
    expect(pay.status).toBe(200);
    expect(pay.body.amountUsd).toBe(total);
    expect(pay.body.entryNumber).toMatch(/^JE-/);
    expect(pay.body.taxReturn.paymentStatus).toBe('PAID');
    expect(find(pay.body.state.checks, 'TAX_PAYMENT').status).toBe('PASS');
    expect(find(pay.body.state.checks, 'TAX_RETURN').status).toBe('PASS');

    // Output VAT for the month is now settled to zero in the ledger.
    const tb = await agent.get('/api/v1/accounting/reports/trial-balance').set(h());
    const vat = tb.body.rows.find((r: { code: string }) => r.code === '2200');
    expect(vat.balance).toBe(0);
    const prepaid = tb.body.rows.find((r: { code: string }) => r.code === '1510');
    expect(prepaid.balance).toBeGreaterThan(0);

    const twice = await agent
      .post(`/api/v1/accounting/close/${thisMonth}/pay-tax`)
      .set(h())
      .send({ paidAt: today, method: 'BANK', paymentRef: 'ABA-778899', officialFilingRef: 'GDT-EF-2026-0001' });
    expect(twice.status).toBe(409);
  });

  it('writes inventory down when stock is worth less than the books', async () => {
    const patch = await agent.patch(`/api/v1/commerce/products/${productId}`).set(h()).send({ purchaseCost: 25 });
    expect(patch.status).toBe(200);
    const state = (await agent.get(`/api/v1/accounting/close/${thisMonth}`).set(h())).body;
    const gap = find(state.checks, 'INVENTORY_GL_GAP');
    expect(gap.status).toBe('FAIL');
    expect(gap.fix).toBe('REVIEW');
    const fixed = await agent.post(`/api/v1/accounting/close/${thisMonth}/fix`).set(h()).send({ code: 'INVENTORY_GL_GAP', itemId: gap.items[0].id });
    expect(fixed.status).toBe(200);
    expect(find(fixed.body.state.checks, 'INVENTORY_GL_GAP').status).toBe('PASS');
  });

  it('locks a finished month in one click when nothing blocking is left, and refuses to run on a closed month', async () => {
    const member = await agent.get(`/api/v1/accounting/close/${lastMonth}`).set(h());
    expect(member.status).toBe(200);
    expect(member.body.health.blockers).toBe(0);

    const run = await agent.post(`/api/v1/accounting/close/${lastMonth}/run`).set(h()).send({});
    expect(run.status).toBe(200);
    expect(run.body.locked).toBe(true);
    expect(run.body.state.period.status).toBe('CLOSED');
    expect(find(run.body.state.checks, 'PERIOD_LOCKED').status).toBe('PASS');

    const again = await agent.post(`/api/v1/accounting/close/${lastMonth}/run`).set(h()).send({});
    expect(again.status).toBe(409);
  });

  it('validates the period key', async () => {
    const bad = await agent.get('/api/v1/accounting/close/2026-13').set(h());
    expect(bad.status).toBe(400);
  });
});
