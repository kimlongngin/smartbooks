import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';

const app = createApp();

describe('Nexora Financial Transactions -> Automatic BI Dashboards & GL Reconciliation (11 Scenarios)', () => {
  let adminAgent: ReturnType<typeof request.agent>;
  let adminCsrf = '';
  let companyId = '';
  let memberAgent: ReturnType<typeof request.agent>;
  let memberCsrf = '';
  let otherAgent: ReturnType<typeof request.agent>;
  let otherCsrf = '';
  let otherCompanyId = '';

  let productId = '';
  let salesOrderId = '';
  let secondOrderId = '';
  let expenseAccountId = '';
  let payrollRunId = '';

  const periodKey = new Date().toISOString().slice(0, 7);

  beforeAll(async () => {
    adminAgent = request.agent(app);
    const reg = await adminAgent.post('/api/v1/auth/register').send({
      email: `finbi-admin-${Date.now()}@nexora.test`,
      password: 'Password123!',
      name: 'BI CFO',
    });
    expect(reg.status).toBe(201);
    const rc = reg.headers['set-cookie'];
    const cs = Array.isArray(rc) ? rc.map((c: string) => c.split(';')[0]).join('; ') : String(rc ?? '');
    adminCsrf = (reg.headers['x-csrf-token'] as string) ?? cs.match(/df_csrf=([^;]+)/)?.[1] ?? '';

    const comp = await adminAgent
      .post('/api/v1/companies')
      .set('X-CSRF-Token', adminCsrf)
      .send({ name: 'Nexora Financial BI Co', industry: 'Retail', baseCurrency: 'USD' });
    expect(comp.status).toBe(201);
    companyId = comp.body.company.id;

    // Non-admin MEMBER to verify sensitive financial BI access is denied (403)
    const memberEmail = `finbi-mem-${Date.now()}@nexora.test`;
    await adminAgent
      .post(`/api/v1/companies/${companyId}/members`)
      .set('X-CSRF-Token', adminCsrf)
      .set('X-Company-Id', companyId)
      .send({ name: 'Staff Viewer', email: memberEmail, password: 'Password123!', role: 'MEMBER' });
    memberAgent = request.agent(app);
    const mLog = await memberAgent.post('/api/v1/auth/login').send({ email: memberEmail, password: 'Password123!' });
    const mrc = mLog.headers['set-cookie'];
    const mcs = Array.isArray(mrc) ? mrc.map((c: string) => c.split(';')[0]).join('; ') : String(mrc ?? '');
    memberCsrf = (mLog.headers['x-csrf-token'] as string) ?? mcs.match(/df_csrf=([^;]+)/)?.[1] ?? '';

    // Second isolated tenant
    otherAgent = request.agent(app);
    const reg2 = await otherAgent.post('/api/v1/auth/register').send({
      email: `finbi-other-${Date.now()}@nexora.test`,
      password: 'Password123!',
      name: 'Other Tenant CFO',
    });
    const rc2 = reg2.headers['set-cookie'];
    const cs2 = Array.isArray(rc2) ? rc2.map((c: string) => c.split(';')[0]).join('; ') : String(rc2 ?? '');
    otherCsrf = (reg2.headers['x-csrf-token'] as string) ?? cs2.match(/df_csrf=([^;]+)/)?.[1] ?? '';
    const comp2 = await otherAgent
      .post('/api/v1/companies')
      .set('X-CSRF-Token', otherCsrf)
      .send({ name: 'Isolated Tenant Co', industry: 'Services', baseCurrency: 'USD' });
    otherCompanyId = comp2.body.company.id;

    // Fetch an expense account for supplier bill
    const accs = await adminAgent.get('/api/v1/accounting/accounts').set({ 'X-CSRF-Token': adminCsrf, 'X-Company-Id': companyId });
    const expAcc = accs.body.items.find((a: { accountType: string }) => a.accountType === 'EXPENSE');
    expenseAccountId = expAcc.id;
  });

  const adminHeaders = () => ({ 'X-CSRF-Token': adminCsrf, 'X-Company-Id': companyId });
  const memberHeaders = () => ({ 'X-CSRF-Token': memberCsrf, 'X-Company-Id': companyId });
  const otherHeaders = () => ({ 'X-CSRF-Token': otherCsrf, 'X-Company-Id': otherCompanyId });

  it('1, 2, 7. Sale Issued + Stock Dispatch (COGS) + Customer Payment -> Sales, Inventory & Collections Dashboards (no double-counting)', async () => {
    const prod = await adminAgent.post('/api/v1/commerce/products').set(adminHeaders()).send({
      sku: 'POS-TERM',
      name: 'POS Terminal',
      sellingPrice: 500,
      purchaseCost: 300,
      stockQty: 20,
    });
    expect(prod.status).toBe(201);
    productId = prod.body.product.id;

    // 1 & 7: Confirmed sale ($500 revenue, $300 COGS, 1 unit dispatched)
    const ord = await adminAgent.post('/api/v1/commerce/orders').set(adminHeaders()).send({
      customerName: 'Angkor Mart',
      channel: 'POS',
      taxRatePct: 0,
      confirmImmediately: true,
      items: [{ productId, productName: 'POS Terminal', sku: 'POS-TERM', quantity: 1, unitPrice: 500 }],
    });
    expect(ord.status).toBe(201);
    salesOrderId = ord.body.order.id;

    const biAfterSale = await adminAgent.get('/api/v1/integrations/analytics/financial').set(adminHeaders());
    expect(biAfterSale.status).toBe(200);
    expect(biAfterSale.body.sales.invoicedRevenueUsd).toBe(500);
    expect(biAfterSale.body.executive.recognizedRevenueUsd).toBe(500);
    expect(biAfterSale.body.collections.unpaidArUsd).toBe(500);
    expect(biAfterSale.body.inventory.glCogsUsd).toBe(300);

    // 2: Verify Customer Payment ($500) -> Collections = $500, AR = $0, Recognized Revenue STILL $500 (never doubled!)
    const pay = await adminAgent.post(`/api/v1/commerce/orders/${salesOrderId}/payments`).set(adminHeaders()).send({
      amount: 500,
      method: 'BANK_TRANSFER',
      reference: 'ABA-CUST-001',
    });
    expect(pay.status).toBe(201);

    const biAfterPay = await adminAgent.get('/api/v1/integrations/analytics/financial').set(adminHeaders());
    expect(biAfterPay.body.collections.customerCollectionsUsd).toBe(500);
    expect(biAfterPay.body.collections.unpaidArUsd).toBe(0);
    expect(biAfterPay.body.executive.recognizedRevenueUsd).toBe(500);
  });

  it('3, 4, 5, 6. Supplier Payment, Payroll Accrual & Salary Payment (no double expense), Tuition Payment -> Cash Flow, Payroll & Education Dashboards', async () => {
    // 3: Supplier Bill ($120) & Supplier Payment ($120) -> AP & Cash Flow
    const bill = await adminAgent.post('/api/v1/accounting/bills').set(adminHeaders()).send({
      supplierName: 'EDC Power',
      category: 'UTILITY',
      expenseAccountId,
      subtotal: 120,
      taxAmount: 0,
    });
    expect(bill.status).toBe(201);
    const payBill = await adminAgent.post(`/api/v1/accounting/bills/${bill.body.bill.id}/pay`).set(adminHeaders()).send({
      amount: 120,
      method: 'BANK_TRANSFER',
      reference: 'SUP-PAY-001',
    });
    expect(payBill.status).toBe(200);

    // 4 & 5: Register employee, run & approve Payroll (Accrual), then Pay Salary (must NOT increase payroll expense!)
    const emp = await adminAgent.post('/api/v1/payroll/employees').set(adminHeaders()).send({
      firstName: 'Sokha',
      lastName: 'Chann',
      department: 'Operations',
      position: 'Analyst',
      baseSalary: 400,
      hireDate: '2026-01-01',
    });
    expect(emp.status).toBe(201);

    const run = await adminAgent.post('/api/v1/payroll/runs').set(adminHeaders()).send({ periodKey, exchangeRateKhr: 4100 });
    expect(run.status).toBe(201);
    payrollRunId = run.body.run.id;

    const appRun = await adminAgent.post(`/api/v1/payroll/runs/${payrollRunId}/approve`).set(adminHeaders());
    expect(appRun.status).toBe(200);

    const biBeforeSalaryPay = await adminAgent.get('/api/v1/integrations/analytics/financial').set(adminHeaders());
    const payrollExpBefore = biBeforeSalaryPay.body.payroll.totalPayrollExpenseUsd;
    expect(payrollExpBefore).toBeGreaterThan(400);

    const paySalary = await adminAgent.post(`/api/v1/payroll/runs/${payrollRunId}/pay`).set(adminHeaders()).send({
      method: 'BANK_TRANSFER',
      paymentRef: 'SAL-PAY-001',
    });
    expect(paySalary.status).toBe(200);

    const biAfterSalaryPay = await adminAgent.get('/api/v1/integrations/analytics/financial').set(adminHeaders());
    // Payment settles liability — MUST NOT create extra payroll expense!
    expect(biAfterSalaryPay.body.payroll.totalPayrollExpenseUsd).toBe(payrollExpBefore);
    expect(biAfterSalaryPay.body.payroll.netSalariesPaidUsd).toBeGreaterThan(350);
    expect(biAfterSalaryPay.body.payroll.netSalariesUnpaidUsd).toBe(0);

    // 6: Tuition Invoice & Payment -> Education Dashboard (via Document Studio TUITION_RECEIPT template)
    const tmpls = await adminAgent.get('/api/v1/documents/templates').set(adminHeaders());
    expect(tmpls.status).toBe(200);
    const tuitionTmpl = tmpls.body.items.find((t: { docType: string }) => t.docType === 'TUITION_RECEIPT');
    expect(tuitionTmpl).toBeTruthy();

    const tDoc = await adminAgent.post('/api/v1/documents/documents').set(adminHeaders()).send({
      templateId: tuitionTmpl.id,
      title: 'Excel BI Bootcamp Tuition',
      counterpartyName: 'Dara Student',
      taxRatePct: 0,
      paidAmount: 150,
      paymentMethod: 'KHQR',
      items: [{ name: 'Excel BI Bootcamp', quantity: 1, unit_price: 150 }],
    });
    expect(tDoc.status).toBe(201);

    const biAfterTuition = await adminAgent.get('/api/v1/integrations/analytics/financial').set(adminHeaders());
    expect(biAfterTuition.body.accountingCashFlow.supplierPaymentsConfirmedUsd).toBe(120);
    expect(biAfterTuition.body.education.tuitionBilledUsd).toBe(150);
    expect(biAfterTuition.body.education.tuitionCollectedUsd).toBe(150);
  });

  it('8, 9, 10, 11. Sale Reversal, Duplicate Webhook Deduplication, GL Reconciliation, 8 Dashboards, PDF/CSV & Tenant/RBAC Security', async () => {
    // 8: Issue second sale ($200) and cancel/reverse it -> dashboards reflect reversal cleanly
    const ord2 = await adminAgent.post('/api/v1/commerce/orders').set(adminHeaders()).send({
      customerName: 'Cancelled Buyer',
      channel: 'FACEBOOK',
      taxRatePct: 0,
      confirmImmediately: true,
      items: [{ productId, productName: 'POS Terminal', sku: 'POS-TERM', quantity: 1, unitPrice: 200 }],
    });
    expect(ord2.status).toBe(201);
    secondOrderId = ord2.body.order.id;

    const cancel = await adminAgent.post(`/api/v1/commerce/orders/${secondOrderId}/cancel`).set(adminHeaders()).send({ reason: 'Customer cancelled' });
    expect(cancel.status).toBe(200);

    // 9: Duplicate Tax Payment webhook/event -> deduplicated, no double counting
    const taxEvt1 = await adminAgent.post('/api/v1/integrations/events/emit').set(adminHeaders()).send({
      eventType: 'TAX_PAYMENT_CONFIRMED',
      idempotencyKey: 'tax-pay-2026-11-001',
      sourceModule: 'TAX_COMPLIANCE',
      sourceEntityType: 'tax_filing',
      sourceEntityId: 'filing-001',
      targetModule: 'ANALYTICS',
      payload: { amountUsd: 45 },
    });
    expect(taxEvt1.status).toBe(201);
    expect(taxEvt1.body.duplicate).toBe(false);

    const taxEvtDup = await adminAgent.post('/api/v1/integrations/events/emit').set(adminHeaders()).send({
      eventType: 'TAX_PAYMENT_CONFIRMED',
      idempotencyKey: 'tax-pay-2026-11-001',
      sourceModule: 'TAX_COMPLIANCE',
      sourceEntityType: 'tax_filing',
      sourceEntityId: 'filing-001',
      targetModule: 'ANALYTICS',
      payload: { amountUsd: 45 },
    });
    expect(taxEvtDup.status).toBe(200);
    expect(taxEvtDup.body.duplicate).toBe(true);

    // 10: GL Reconciliation, 8 Business Dashboards (idempotent), Bilingual PDF & CSV export
    const finalBi = await adminAgent.get('/api/v1/integrations/analytics/financial').set(adminHeaders());
    expect(finalBi.status).toBe(200);
    expect(finalBi.body.sales.reversedSalesUsd).toBe(200);
    expect(finalBi.body.taxCompliance.taxPaymentsConfirmedUsd).toBe(45);
    expect(finalBi.body.reconciliation.isTrialBalanceBalanced).toBe(true);
    expect(finalBi.body.reconciliation.isBalanceSheetBalanced).toBe(true);
    expect(finalBi.body.reconciliation.glReconciled).toBe(true);

    const prov1 = await adminAgent.post('/api/v1/integrations/dashboards/provision-financial').set(adminHeaders());
    expect(prov1.status).toBe(200);
    expect(prov1.body.totalBlueprints).toBe(8);
    expect(prov1.body.createdCount).toBe(8);

    const prov2 = await adminAgent.post('/api/v1/integrations/dashboards/provision-financial').set(adminHeaders());
    expect(prov2.status).toBe(200);
    expect(prov2.body.createdCount).toBe(0);

    const pdf = await adminAgent.get('/api/v1/integrations/reports/financial/financial-summary/pdf').set(adminHeaders());
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');

    const csv = await adminAgent.get('/api/v1/integrations/reports/financial/csv').set(adminHeaders());
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('Recognized GL Revenue');

    // 11: RBAC (non-admin MEMBER denied 403) & Cross-workspace isolation (second tenant sees strictly $0)
    const memDenied = await memberAgent.get('/api/v1/integrations/analytics/financial').set(memberHeaders());
    expect(memDenied.status).toBe(403);

    const otherBi = await otherAgent.get('/api/v1/integrations/analytics/financial').set(otherHeaders());
    expect(otherBi.status).toBe(200);
    expect(otherBi.body.executive.recognizedRevenueUsd).toBe(0);
    expect(otherBi.body.collections.customerCollectionsUsd).toBe(0);
  });
});
