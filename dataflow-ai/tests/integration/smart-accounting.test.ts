import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';

const app = createApp();

describe('Nexora Smart Accounting — Automated Double-Entry Ledger', () => {
  let agent: ReturnType<typeof request.agent>;
  let csrf = '';
  let companyId = '';
  let productId = '';
  let expenseAccountId = '';
  let bankAccountId = '';
  let postedJournalId = '';
  let periodId = '';

  beforeAll(async () => {
    agent = request.agent(app);
    const email = `acct-${Date.now()}@nexora.test`;
    const reg = await agent.post('/api/v1/auth/register').send({
      email,
      password: 'Password123!',
      name: 'Chief Accountant',
    });
    expect(reg.status).toBe(201);
    const rawCookies = reg.headers['set-cookie'];
    const cookieStr = Array.isArray(rawCookies) ? rawCookies.map((c: string) => c.split(';')[0]).join('; ') : String(rawCookies ?? '');
    csrf = (reg.headers['x-csrf-token'] as string) ?? cookieStr.match(/df_csrf=([^;]+)/)?.[1] ?? '';

    const comp = await agent
      .post('/api/v1/companies')
      .set('X-CSRF-Token', csrf)
      .send({ name: 'Nexora Accounting Test Co', industry: 'Retail', baseCurrency: 'USD' });
    expect(comp.status).toBe(201);
    companyId = comp.body.company?.id ?? '';
    expect(companyId).toBeTruthy();
  });

  const authHeaders = () => ({ 'X-CSRF-Token': csrf, 'X-Company-Id': companyId });

  it('auto-seeds CIFRS-for-SMEs Chart of Accounts and rejects unbalanced journal entries', async () => {
    const coa = await agent.get('/api/v1/accounting/accounts').set(authHeaders());
    expect(coa.status).toBe(200);
    expect(coa.body.items.length).toBeGreaterThanOrEqual(20);
    const exp = coa.body.items.find((a: { code: string }) => a.code === '6200');
    expect(exp).toBeTruthy();
    expenseAccountId = exp.id;

    // Unbalanced entry must be rejected with 422
    const bad = await agent.post('/api/v1/accounting/journals').set(authHeaders()).send({
      description: 'Unbalanced test entry',
      lines: [
        { accountCode: '1020', debit: 100, credit: 0 },
        { accountCode: '3100', debit: 0, credit: 90 },
      ],
    });
    expect(bad.status).toBe(422);
  });

  it('runs end-to-end milestone: Product -> Credit Sale $500 (COGS $300) -> Partial Pay $300 -> AR $200, P&L, Balance Sheet & PDF', async () => {
    // 1. Create Product ($500 price, $300 cost)
    const prod = await agent.post('/api/v1/commerce/products').set(authHeaders()).send({
      sku: 'LAP-500',
      name: 'Business Laptop',
      sellingPrice: 500,
      purchaseCost: 300,
      stockQty: 10,
    });
    expect(prod.status).toBe(201);
    productId = prod.body.product.id;

    // 2. Credit Sale $500 (0% tax for exact accountant verification) -> auto-issues invoice + posts AR/Revenue & COGS/Inventory
    const ord = await agent.post('/api/v1/commerce/orders').set(authHeaders()).send({
      customerName: 'Sokha Tech',
      channel: 'POS',
      taxRatePct: 0,
      confirmImmediately: true,
      generateInvoice: true,
      items: [{ productId, productName: 'Business Laptop', sku: 'LAP-500', quantity: 1, unitPrice: 500 }],
    });
    expect(ord.status).toBe(201);
    const orderId = ord.body.order.id;

    // 3. Partial Payment $300 via Bank Transfer -> auto-posts Dr Bank $300, Cr AR $300
    const pay = await agent.post(`/api/v1/commerce/orders/${orderId}/payments`).set(authHeaders()).send({
      amount: 300,
      method: 'BANK_TRANSFER',
      reference: 'ABA-300',
    });
    expect(pay.status).toBe(201);

    // 4. Verify Trial Balance, P&L, and Balance Sheet
    const [tb, pnl, bs, pdf] = await Promise.all([
      agent.get('/api/v1/accounting/reports/trial-balance').set(authHeaders()),
      agent.get('/api/v1/accounting/reports/pnl').set(authHeaders()),
      agent.get('/api/v1/accounting/reports/balance-sheet').set(authHeaders()),
      agent.get('/api/v1/accounting/reports/pnl/pdf?style=modern').set(authHeaders()),
    ]);

    expect(tb.status).toBe(200);
    expect(tb.body.isBalanced).toBe(true);
    expect(tb.body.totalDebits).toBe(tb.body.totalCredits);

    const arRow = tb.body.rows.find((r: { code: string }) => r.code === '1200');
    const bankRow = tb.body.rows.find((r: { code: string }) => r.code === '1020');
    expect(arRow.balance).toBe(200);
    expect(bankRow.balance).toBe(300);

    expect(pnl.status).toBe(200);
    expect(pnl.body.totalRevenue).toBe(500);
    expect(pnl.body.totalCogs).toBe(300);
    expect(pnl.body.grossProfit).toBe(200);
    expect(pnl.body.netIncome).toBe(200);

    expect(bs.status).toBe(200);
    expect(bs.body.isBalanced).toBe(true);
    expect(bs.body.totalAssets).toBe(bs.body.totalLiabilitiesAndEquity);

    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
  });

  it('enforces idempotency, immutable reversal, supplier bills (AP), bank reconciliation, and period locking', async () => {
    // 1. Idempotent manual journal
    const idemKey = `idem-cap-${Date.now()}`;
    const j1 = await agent.post('/api/v1/accounting/journals').set(authHeaders()).send({
      description: 'Owner capital injection',
      idempotencyKey: idemKey,
      lines: [
        { accountCode: '1020', debit: 1000, credit: 0 },
        { accountCode: '3100', debit: 0, credit: 1000 },
      ],
    });
    expect(j1.status).toBe(201);
    postedJournalId = j1.body.entry.id;

    const j2 = await agent.post('/api/v1/accounting/journals').set(authHeaders()).send({
      description: 'Owner capital injection duplicate',
      idempotencyKey: idemKey,
      lines: [
        { accountCode: '1020', debit: 1000, credit: 0 },
        { accountCode: '3100', debit: 0, credit: 1000 },
      ],
    });
    expect(j2.status).toBe(201);
    expect(j2.body.entry.id).toBe(postedJournalId);

    // 2. Supplier Bill & Payment
    const bill = await agent.post('/api/v1/accounting/bills').set(authHeaders()).send({
      supplierName: 'EDC Electricity',
      category: 'UTILITY',
      expenseAccountId,
      subtotal: 80,
      taxAmount: 8,
      approveImmediately: true,
    });
    expect(bill.status).toBe(201);
    const billPay = await agent.post(`/api/v1/accounting/bills/${bill.body.bill.id}/pay`).set(authHeaders()).send({
      amount: 88,
      method: 'BANK_TRANSFER',
    });
    expect(billPay.status).toBe(200);
    expect(billPay.body.bill.status).toBe('PAID');

    // 3. Bank transaction reconciliation
    const banks = await agent.get('/api/v1/accounting/bank-accounts').set(authHeaders());
    bankAccountId = banks.body.accounts[1].id;
    const btx = await agent.post('/api/v1/accounting/bank-transactions').set(authHeaders()).send({
      bankAccountId,
      description: 'Capital Deposit',
      amount: 1000,
    });
    expect(btx.status).toBe(201);
    const match = await agent.post(`/api/v1/accounting/bank-transactions/${btx.body.transaction.id}/match`).set(authHeaders()).send({
      journalEntryId: postedJournalId,
    });
    expect(match.status).toBe(200);
    expect(match.body.transaction.status).toBe('MATCHED');

    // 4. Immutable reversal
    const rev = await agent.post(`/api/v1/accounting/journals/${postedJournalId}/reverse`).set(authHeaders()).send({
      reason: 'Correction test',
    });
    expect(rev.status).toBe(201);

    // 5. Period Locking rejects backdated posting
    const periods = await agent.get('/api/v1/accounting/periods').set(authHeaders());
    periodId = periods.body.items[0].id;
    const closed = await agent.post(`/api/v1/accounting/periods/${periodId}/close`).set(authHeaders());
    expect(closed.status).toBe(200);
    expect(closed.body.period.status).toBe('CLOSED');

    const blocked = await agent.post('/api/v1/accounting/journals').set(authHeaders()).send({
      description: 'Should fail in closed period',
      lines: [
        { accountCode: '1010', debit: 10, credit: 0 },
        { accountCode: '4300', debit: 0, credit: 10 },
      ],
    });
    expect(blocked.status).toBe(409);
  });
});
