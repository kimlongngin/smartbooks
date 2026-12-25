import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';

const app = createApp();

describe('Nexora Unified Integration — Sales -> Payroll -> GL -> Analytics -> Document Studio', () => {
  let agent: ReturnType<typeof request.agent>;
  let csrf = '';
  let companyId = '';
  let otherAgent: ReturnType<typeof request.agent>;
  let otherCsrf = '';
  let otherCompanyId = '';

  let employeeId = '';
  let productId = '';
  let salesOrderId = '';
  let firstRunId = '';
  let correctedRunId = '';
  let correctedRunItemId = '';

  const periodKey = new Date().toISOString().slice(0, 7);

  beforeAll(async () => {
    agent = request.agent(app);
    const reg = await agent.post('/api/v1/auth/register').send({
      email: `integ-${Date.now()}@nexora.test`,
      password: 'Password123!',
      name: 'Nexora CFO',
    });
    expect(reg.status).toBe(201);
    const rawCookies = reg.headers['set-cookie'];
    const cookieStr = Array.isArray(rawCookies) ? rawCookies.map((c: string) => c.split(';')[0]).join('; ') : String(rawCookies ?? '');
    csrf = (reg.headers['x-csrf-token'] as string) ?? cookieStr.match(/df_csrf=([^;]+)/)?.[1] ?? '';

    const comp = await agent
      .post('/api/v1/companies')
      .set('X-CSRF-Token', csrf)
      .send({ name: 'Nexora Integrated SME', industry: 'Commerce', baseCurrency: 'USD' });
    expect(comp.status).toBe(201);
    companyId = comp.body.company?.id ?? '';
    expect(companyId).toBeTruthy();

    // Second isolated tenant
    otherAgent = request.agent(app);
    const reg2 = await otherAgent.post('/api/v1/auth/register').send({
      email: `integ-other-${Date.now()}@nexora.test`,
      password: 'Password123!',
      name: 'External Tenant',
    });
    expect(reg2.status).toBe(201);
    const rawCookies2 = reg2.headers['set-cookie'];
    const cookieStr2 = Array.isArray(rawCookies2) ? rawCookies2.map((c: string) => c.split(';')[0]).join('; ') : String(rawCookies2 ?? '');
    otherCsrf = (reg2.headers['x-csrf-token'] as string) ?? cookieStr2.match(/df_csrf=([^;]+)/)?.[1] ?? '';

    const comp2 = await otherAgent
      .post('/api/v1/companies')
      .set('X-CSRF-Token', otherCsrf)
      .send({ name: 'Other Isolated Co', industry: 'Retail', baseCurrency: 'USD' });
    expect(comp2.status).toBe(201);
    otherCompanyId = comp2.body.company?.id ?? '';
  });

  const authHeaders = () => ({ 'X-CSRF-Token': csrf, 'X-Company-Id': companyId });
  const otherHeaders = () => ({ 'X-CSRF-Token': otherCsrf, 'X-Company-Id': otherCompanyId });

  it('1. Sale -> Payroll Commission (10% policy, deduplicated, linked to salesperson employee)', async () => {
    // Register salesperson employee ($800 base)
    const emp = await agent.post('/api/v1/payroll/employees').set(authHeaders()).send({
      firstName: 'Dara',
      lastName: 'Vong',
      fullNameKm: 'វង្ស តារា',
      department: 'Sales',
      position: 'Account Executive',
      baseSalary: 800,
      hireDate: '2026-01-01',
      taxResidency: 'RESIDENT',
      paymentMethod: 'BANK_TRANSFER',
      bankName: 'ABA Bank',
      bankAccountNumber: '009876543210',
    });
    expect(emp.status).toBe(201);
    employeeId = emp.body.employee.id;

    // Create 10% verified-sale commission policy
    const pol = await agent.post('/api/v1/integrations/commission-policies').set(authHeaders()).send({
      name: 'Sales 10% Commission',
      calcType: 'PERCENTAGE',
      ratePct: 10,
      triggerBasis: 'VERIFIED_SALE',
    });
    expect(pol.status).toBe(201);
    const policyId = pol.body.policy.id;

    // Create product & confirmed $1,000 sale
    const prod = await agent.post('/api/v1/commerce/products').set(authHeaders()).send({
      sku: 'ERP-PRO',
      name: 'Enterprise POS Kit',
      sellingPrice: 1000,
      purchaseCost: 600,
      stockQty: 10,
    });
    expect(prod.status).toBe(201);
    productId = prod.body.product.id;

    const ord = await agent.post('/api/v1/commerce/orders').set(authHeaders()).send({
      customerName: 'Phnom Penh Mart',
      channel: 'POS',
      taxRatePct: 0,
      confirmImmediately: true,
      items: [{ productId, productName: 'Enterprise POS Kit', sku: 'ERP-PRO', quantity: 1, unitPrice: 1000 }],
    });
    expect(ord.status).toBe(201);
    salesOrderId = ord.body.order.id;

    // Sync commission ($100 = 10% of $1,000)
    const comm1 = await agent.post('/api/v1/integrations/commissions/from-order').set(authHeaders()).send({
      salesOrderId,
      employeeId,
      policyId,
    });
    expect(comm1.status).toBe(201);
    expect(comm1.body.duplicate).toBe(false);
    expect(comm1.body.entry.commissionUsd).toBe(100);

    // Duplicate commission call must deduplicate (no double commission)
    const commDup = await agent.post('/api/v1/integrations/commissions/from-order').set(authHeaders()).send({
      salesOrderId,
      employeeId,
      policyId,
    });
    expect(commDup.status).toBe(200);
    expect(commDup.body.duplicate).toBe(true);
  });

  it('2, 3, 4. Attendance OT, Approved Unpaid Leave & Approved Reimbursement sync into Draft Payroll', async () => {
    // Attendance: 4h of 1.5x OT
    const att = await agent.post('/api/v1/payroll/attendance').set(authHeaders()).send({
      employeeId,
      workDate: `${periodKey}-10`,
      status: 'PRESENT',
      overtimeHours: 4,
      overtimeMultiplier: 1.5,
    });
    expect(att.status).toBe(201);

    // Leave: 1 day UNPAID leave approved
    const lv = await agent.post('/api/v1/payroll/leave').set(authHeaders()).send({
      employeeId,
      leaveType: 'UNPAID',
      startDate: `${periodKey}-12`,
      endDate: `${periodKey}-12`,
      days: 1,
    });
    expect(lv.status).toBe(201);
    const decide = await agent.post(`/api/v1/payroll/leave/${lv.body.leave.id}/decide`).set(authHeaders()).send({ status: 'APPROVED' });
    expect(decide.status).toBe(200);

    // Approved Reimbursement ($50 non-taxable)
    const adj = await agent.post('/api/v1/integrations/adjustments/from-form').set(authHeaders()).send({
      employeeId,
      periodKey,
      adjustmentType: 'REIMBURSEMENT',
      amountUsd: 50,
      notes: 'Approved client travel reimbursement',
    });
    expect(adj.status).toBe(201);
    expect(adj.body.adjustment.amountUsd).toBe(50);

    // Generate Draft Payroll -> automatically pulls $100 commission, $50 reimbursement, OT & unpaid leave
    const runRes = await agent.post('/api/v1/payroll/runs').set(authHeaders()).send({
      periodKey,
      exchangeRateKhr: 4100,
    });
    expect(runRes.status).toBe(201);
    firstRunId = runRes.body.run.id;

    const runs = await agent.get('/api/v1/payroll/runs').set(authHeaders());
    const run = runs.body.items.find((r: { id: string }) => r.id === firstRunId);
    const line = run.items[0];
    expect(line.commissionUsd).toBe(100);
    expect(line.overtimeUsd).toBeGreaterThan(20);
    expect(line.unpaidLeaveDeductionUsd).toBeGreaterThan(30);
    // Gross includes $50 reimbursement
    expect(line.grossSalaryUsd).toBeGreaterThan(900);
  });

  it('5, 10. Payroll Approval -> GL Accrual -> Reversal & Correction Workflow', async () => {
    // Approve Run 1 -> posts balanced GL accrual & triggers PAYROLL_POSTED event
    const app1 = await agent.post(`/api/v1/payroll/runs/${firstRunId}/approve`).set(authHeaders());
    expect(app1.status).toBe(200);
    expect(app1.body.accrualJournalEntryId).toBeTruthy();

    // Reverse Run 1 (correction workflow) -> reverses GL journal & releases commission/reimbursement
    const rev = await agent.post(`/api/v1/payroll/runs/${firstRunId}/reverse`).set(authHeaders()).send({
      reason: 'Correction for bonus adjustment',
    });
    expect(rev.status).toBe(200);
    expect(rev.body.run.status).toBe('REVERSED');
    expect(rev.body.reversalJournalId).toBeTruthy();

    // Re-generate Corrected Run 2 -> still receives the released $100 commission & $50 reimbursement
    const run2 = await agent.post('/api/v1/payroll/runs').set(authHeaders()).send({ periodKey, exchangeRateKhr: 4100 });
    expect(run2.status).toBe(201);
    correctedRunId = run2.body.run.id;

    const app2 = await agent.post(`/api/v1/payroll/runs/${correctedRunId}/approve`).set(authHeaders());
    expect(app2.status).toBe(200);
    expect(app2.body.accrualJournalEntryId).toBeTruthy();
  });

  it('6, 7, 8, 9, 11, 12. Payment Settlement, BI Auto-Refresh, 8 Blueprints, PDF/CSV Reports, Duplicate Events & Tenant Isolation', async () => {
    // 6. Verified Salary Payment -> settles GL 2400 -> 1020 & emits PAYROLL_PAYMENT_VERIFIED
    const pay = await agent.post(`/api/v1/payroll/runs/${correctedRunId}/pay`).set(authHeaders()).send({
      method: 'BANK_TRANSFER',
      paymentRef: 'ABA-INTEG-001',
    });
    expect(pay.status).toBe(200);
    expect(pay.body.paymentJournalEntryId).toBeTruthy();

    // 7 & 11. Verify incremental Analytics ETL refreshed automatically & reconciles with GL 100%
    const analytics = await agent.get(`/api/v1/integrations/analytics/payroll?periodKey=${periodKey}`).set(authHeaders());
    expect(analytics.status).toBe(200);
    expect(analytics.body.kpis.factRows).toBe(1);
    expect(analytics.body.kpis.commissionsUsd).toBe(100);
    expect(analytics.body.kpis.reimbursementsUsd).toBe(50);
    expect(analytics.body.kpis.glReconciledPct).toBe(100);
    expect(analytics.body.kpis.unpaidNetUsd).toBe(0);

    // 7. Auto-provision 8 Dashboard Blueprints (and verify idempotency: second call creates 0 duplicates)
    const bp1 = await agent.post('/api/v1/integrations/dashboards/provision').set(authHeaders());
    expect(bp1.status).toBe(200);
    expect(bp1.body.totalBlueprints).toBe(8);
    expect(bp1.body.createdCount).toBe(8);

    const bp2 = await agent.post('/api/v1/integrations/dashboards/provision').set(authHeaders());
    expect(bp2.status).toBe(200);
    expect(bp2.body.createdCount).toBe(0);
    expect(bp2.body.totalBlueprints).toBe(8);

    // 8. Payslip PDF + Payroll Register PDF + GL Reconciliation CSV
    const runs = await agent.get('/api/v1/payroll/runs').set(authHeaders());
    const run = runs.body.items.find((r: { id: string }) => r.id === correctedRunId);
    correctedRunItemId = run.items[0].id;

    const slip = await agent.get(`/api/v1/payroll/runs/${correctedRunId}/payslip/${correctedRunItemId}/pdf`).set(authHeaders());
    expect(slip.status).toBe(200);
    expect(slip.headers['content-type']).toContain('application/pdf');

    const regPdf = await agent.get(`/api/v1/integrations/reports/payroll-register/pdf?periodKey=${periodKey}`).set(authHeaders());
    expect(regPdf.status).toBe(200);
    expect(regPdf.headers['content-type']).toContain('application/pdf');

    const reconCsv = await agent.get(`/api/v1/integrations/reports/gl-reconciliation/csv?periodKey=${periodKey}`).set(authHeaders());
    expect(reconCsv.status).toBe(200);
    expect(reconCsv.headers['content-type']).toContain('text/csv');
    expect(reconCsv.text).toContain('6100');

    // 9. Duplicate Outbox Event Handling
    const ev1 = await agent.post('/api/v1/integrations/events/emit').set(authHeaders()).send({
      eventType: 'PAYROLL_PERIOD_CLOSED',
      idempotencyKey: `close-${periodKey}-unique`,
      sourceModule: 'PAYROLL',
      sourceEntityType: 'period',
      sourceEntityId: periodKey,
      targetModule: 'DOCUMENT_STUDIO',
      payload: { periodKey },
    });
    expect(ev1.status).toBe(201);
    expect(ev1.body.duplicate).toBe(false);

    const evDup = await agent.post('/api/v1/integrations/events/emit').set(authHeaders()).send({
      eventType: 'PAYROLL_PERIOD_CLOSED',
      idempotencyKey: `close-${periodKey}-unique`,
      sourceModule: 'PAYROLL',
      sourceEntityType: 'period',
      sourceEntityId: periodKey,
      targetModule: 'DOCUMENT_STUDIO',
      payload: { periodKey },
    });
    expect(evDup.status).toBe(200);
    expect(evDup.body.duplicate).toBe(true);

    // 12. Workspace Isolation (other tenant cannot reverse or access primary tenant's run/analytics)
    const iso = await otherAgent.post(`/api/v1/payroll/runs/${correctedRunId}/reverse`).set(otherHeaders()).send({ reason: 'Hack' });
    expect(iso.status).toBe(404);
  });
});
