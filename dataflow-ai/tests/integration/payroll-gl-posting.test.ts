import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';

const app = createApp();

describe('Nexora Payroll Approval, Closed-Period Error Handling, GL Retry & Partial Payment Settlement', () => {
  let adminAgent: ReturnType<typeof request.agent>;
  let adminCsrf = '';
  let companyId = '';
  let memberAgent: ReturnType<typeof request.agent>;
  let memberCsrf = '';
  let otherAgent: ReturnType<typeof request.agent>;
  let otherCsrf = '';
  let otherCompanyId = '';

  let runId = '';
  let closedPeriodId = '';

  beforeAll(async () => {
    adminAgent = request.agent(app);
    const reg = await adminAgent.post('/api/v1/auth/register').send({
      email: `pgl-admin-${Date.now()}@nexora.test`,
      password: 'Password123!',
      name: 'Finance Director',
    });
    const rc = reg.headers['set-cookie'];
    const cs = Array.isArray(rc) ? rc.map((c: string) => c.split(';')[0]).join('; ') : String(rc ?? '');
    adminCsrf = (reg.headers['x-csrf-token'] as string) ?? cs.match(/df_csrf=([^;]+)/)?.[1] ?? '';

    const comp = await adminAgent
      .post('/api/v1/companies')
      .set('X-CSRF-Token', adminCsrf)
      .send({ name: 'Nexora Payroll GL Co', industry: 'Services', baseCurrency: 'USD' });
    companyId = comp.body.company.id;

    // Non-admin member for RBAC check
    const memberEmail = `pgl-mem-${Date.now()}@nexora.test`;
    const staffMember = await adminAgent
      .post(`/api/v1/companies/${companyId}/members`)
      .set({ 'X-CSRF-Token': adminCsrf, 'X-Company-Id': companyId })
      .send({ name: 'Staff User', email: memberEmail, password: 'Password123!', role: 'MEMBER' });
    // Payroll & HR is closed to Members by default; the finance reviewer is granted it explicitly.
    const grant = await adminAgent
      .patch(`/api/v1/companies/${companyId}/members/${staffMember.body.member.id}`)
      .set({ 'X-CSRF-Token': adminCsrf })
      .send({ modulePermissions: { modules: { payroll_hr: 'WRITE' } } });
    expect(grant.status).toBe(200);
    memberAgent = request.agent(app);
    const mLog = await memberAgent.post('/api/v1/auth/login').send({ email: memberEmail, password: 'Password123!' });
    const mrc = mLog.headers['set-cookie'];
    const mcs = Array.isArray(mrc) ? mrc.map((c: string) => c.split(';')[0]).join('; ') : String(mrc ?? '');
    memberCsrf = (mLog.headers['x-csrf-token'] as string) ?? mcs.match(/df_csrf=([^;]+)/)?.[1] ?? '';

    // Isolated second tenant
    otherAgent = request.agent(app);
    const reg2 = await otherAgent.post('/api/v1/auth/register').send({
      email: `pgl-other-${Date.now()}@nexora.test`,
      password: 'Password123!',
      name: 'Other Tenant',
    });
    const rc2 = reg2.headers['set-cookie'];
    const cs2 = Array.isArray(rc2) ? rc2.map((c: string) => c.split(';')[0]).join('; ') : String(rc2 ?? '');
    otherCsrf = (reg2.headers['x-csrf-token'] as string) ?? cs2.match(/df_csrf=([^;]+)/)?.[1] ?? '';
    const comp2 = await otherAgent.post('/api/v1/companies').set('X-CSRF-Token', otherCsrf).send({ name: 'Other Co', baseCurrency: 'USD' });
    otherCompanyId = comp2.body.company.id;

    // Add isolated test employee ($1,000/mo)
    const emp = await adminAgent
      .post('/api/v1/payroll/employees')
      .set({ 'X-CSRF-Token': adminCsrf, 'X-Company-Id': companyId })
      .send({ firstName: 'Nara', lastName: 'Lim', department: 'Finance', position: 'Analyst', baseSalary: 1000, hireDate: '2026-01-01' });
    expect(emp.status).toBe(201);
  });

  const adminHeaders = () => ({ 'X-CSRF-Token': adminCsrf, 'X-Company-Id': companyId });
  const memberHeaders = () => ({ 'X-CSRF-Token': memberCsrf, 'X-Company-Id': companyId });
  const otherHeaders = () => ({ 'X-CSRF-Token': otherCsrf, 'X-Company-Id': otherCompanyId });

  it('handles DRAFT -> HR_REVIEWED -> FINANCE_REVIEWED -> APPROVED with closed-period FAILED state and safe idempotent GL retry', async () => {
    const runRes = await adminAgent.post('/api/v1/payroll/runs').set(adminHeaders()).send({ periodKey: '2026-11', exchangeRateKhr: 4100 });
    expect(runRes.status).toBe(201);
    runId = runRes.body.run.id;

    // Stage 1.5 HR Review -> Stage 2 Finance Review
    const hr = await adminAgent.post(`/api/v1/payroll/runs/${runId}/hr-review`).set(adminHeaders());
    expect(hr.status).toBe(200);
    expect(hr.body.run.status).toBe('HR_REVIEWED');

    // Segregation of Duties: preparer cannot self-review when another team member exists (403)
    const selfRev = await adminAgent.post(`/api/v1/payroll/runs/${runId}/review`).set(adminHeaders());
    expect(selfRev.status).toBe(403);

    // Second team member performs Finance Review -> 200
    const fin = await memberAgent.post(`/api/v1/payroll/runs/${runId}/review`).set(memberHeaders());
    expect(fin.status).toBe(200);
    expect(fin.body.run.status).toBe('FINANCE_REVIEWED');

    // RBAC: non-admin MEMBER cannot approve or post to GL (403)
    const unauth = await memberAgent.post(`/api/v1/payroll/runs/${runId}/approve`).set(memberHeaders());
    expect(unauth.status).toBe(403);

    // Close Accounting Period 2026-11 to simulate GL posting failure
    const per = await adminAgent.post('/api/v1/accounting/periods').set(adminHeaders()).send({ periodKey: '2026-11' });
    expect(per.status).toBe(201);
    closedPeriodId = per.body.period.id;
    const cl = await adminAgent.post(`/api/v1/accounting/periods/${closedPeriodId}/close`).set(adminHeaders());
    expect(cl.status).toBe(200);

    // Approve payroll while period is CLOSED -> preserves APPROVED payroll & marks postingStatus=FAILED with clear error
    const appFail = await adminAgent.post(`/api/v1/payroll/runs/${runId}/approve`).set(adminHeaders()).send({ comment: 'Approved by CFO' });
    expect(appFail.status).toBe(200);
    expect(appFail.body.run.status).toBe('APPROVED');
    expect(appFail.body.postingStatus).toBe('FAILED');
    expect(appFail.body.postingError).toBeTruthy();

    // Payment must be blocked while postingStatus is FAILED (409)
    const blockPay = await adminAgent.post(`/api/v1/payroll/runs/${runId}/pay`).set(adminHeaders()).send({ method: 'BANK_TRANSFER', paymentRef: 'BLOCK-1' });
    expect(blockPay.status).toBe(409);

    // Reopen period and safely retry GL posting -> succeeds & creates balanced journal with entryNumber
    const reopen = await adminAgent
      .post(`/api/v1/accounting/periods/${closedPeriodId}/reopen`)
      .set(adminHeaders())
      .send({ reason: 'Reopen period to retry approved payroll GL accrual' });
    expect(reopen.status).toBe(200);

    const retry1 = await adminAgent.post(`/api/v1/payroll/runs/${runId}/retry-post`).set(adminHeaders());
    expect(retry1.status).toBe(200);
    expect(retry1.body.postingStatus).toBe('POSTED');
    expect(retry1.body.accrualJournalNumber).toBeTruthy();

    // Duplicate retry must deduplicate cleanly without creating a second journal
    const retryDup = await adminAgent.post(`/api/v1/payroll/runs/${runId}/retry-post`).set(adminHeaders());
    expect(retryDup.status).toBe(200);
    expect(retryDup.body.deduplicated).toBe(true);
    expect(retryDup.body.accrualJournalEntryId).toBe(retry1.body.accrualJournalEntryId);
  });

  it('verifies P&L expenses, Balance Sheet liabilities, zero sales revenue pollution, partial->full payment settlement & workspace isolation', async () => {
    // Check P&L: payroll expenses recorded, sales revenue strictly 0
    const pnl = await adminAgent.get('/api/v1/accounting/reports/pnl').set(adminHeaders());
    expect(pnl.status).toBe(200);
    expect(pnl.body.totalRevenue).toBe(0);
    expect(pnl.body.totalOperatingExpenses).toBeGreaterThan(1000);

    // Check Balance Sheet: balanced & payroll liabilities recorded
    const bsBefore = await adminAgent.get('/api/v1/accounting/reports/balance-sheet').set(adminHeaders());
    expect(bsBefore.status).toBe(200);
    expect(bsBefore.body.isBalanced).toBe(true);
    expect(bsBefore.body.totalLiabilities).toBeGreaterThan(1000);

    // Partial payment ($400) -> status remains APPROVED, paymentStatus=PARTIAL
    const p1 = await adminAgent.post(`/api/v1/payroll/runs/${runId}/pay`).set(adminHeaders()).send({
      method: 'BANK_TRANSFER',
      paymentRef: 'ABA-PART-1',
      amountUsd: 400,
    });
    expect(p1.status).toBe(200);
    expect(p1.body.paymentStatus).toBe('PARTIAL');
    expect(p1.body.paidTotalUsd).toBe(400);
    expect(p1.body.remainingUsd).toBeGreaterThan(0);

    // Final settlement for remaining balance -> status=PAID, paymentStatus=PAID
    const p2 = await adminAgent.post(`/api/v1/payroll/runs/${runId}/pay`).set(adminHeaders()).send({
      method: 'BANK_TRANSFER',
      paymentRef: 'ABA-PART-2',
    });
    expect(p2.status).toBe(200);
    expect(p2.body.status).toBe('PAID');
    expect(p2.body.paymentStatus).toBe('PAID');
    expect(p2.body.remainingUsd).toBe(0);
    expect(p2.body.paymentJournalNumber).toBeTruthy();

    // Duplicate payment after full settlement must be rejected (409)
    const dupPay = await adminAgent.post(`/api/v1/payroll/runs/${runId}/pay`).set(adminHeaders()).send({
      method: 'BANK_TRANSFER',
      paymentRef: 'ABA-DUP',
    });
    expect(dupPay.status).toBe(409);

    // Cross-workspace isolation -> 404
    const iso = await otherAgent.post(`/api/v1/payroll/runs/${runId}/retry-post`).set(otherHeaders());
    expect(iso.status).toBe(404);
  });
});
