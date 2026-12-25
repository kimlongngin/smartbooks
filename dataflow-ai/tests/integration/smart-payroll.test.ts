import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';

const app = createApp();

describe('Nexora Smart Payroll & HR — Cambodia Compliance & Automated GL', () => {
  let agent: ReturnType<typeof request.agent>;
  let csrf = '';
  let companyId = '';
  let otherAgent: ReturnType<typeof request.agent>;
  let otherCsrf = '';
  let otherCompanyId = '';

  let empResidentId = '';
  let empNonResidentId = '';
  let payrollRunId = '';
  let firstRunItemId = '';
  let unpaidLeaveId = '';

  beforeAll(async () => {
    // Primary workspace
    agent = request.agent(app);
    const reg = await agent.post('/api/v1/auth/register').send({
      email: `payroll-${Date.now()}@nexora.test`,
      password: 'Password123!',
      name: 'HR & Finance Director',
    });
    expect(reg.status).toBe(201);
    const rawCookies = reg.headers['set-cookie'];
    const cookieStr = Array.isArray(rawCookies) ? rawCookies.map((c: string) => c.split(';')[0]).join('; ') : String(rawCookies ?? '');
    csrf = (reg.headers['x-csrf-token'] as string) ?? cookieStr.match(/df_csrf=([^;]+)/)?.[1] ?? '';

    const comp = await agent
      .post('/api/v1/companies')
      .set('X-CSRF-Token', csrf)
      .send({ name: 'Nexora Cambodia Payroll Co', industry: 'Technology', baseCurrency: 'USD' });
    expect(comp.status).toBe(201);
    companyId = comp.body.company?.id ?? '';
    expect(companyId).toBeTruthy();

    // Isolated second workspace for multi-tenant security verification
    otherAgent = request.agent(app);
    const reg2 = await otherAgent.post('/api/v1/auth/register').send({
      email: `payroll-other-${Date.now()}@nexora.test`,
      password: 'Password123!',
      name: 'Other Tenant',
    });
    expect(reg2.status).toBe(201);
    const rawCookies2 = reg2.headers['set-cookie'];
    const cookieStr2 = Array.isArray(rawCookies2) ? rawCookies2.map((c: string) => c.split(';')[0]).join('; ') : String(rawCookies2 ?? '');
    otherCsrf = (reg2.headers['x-csrf-token'] as string) ?? cookieStr2.match(/df_csrf=([^;]+)/)?.[1] ?? '';

    const comp2 = await otherAgent
      .post('/api/v1/companies')
      .set('X-CSRF-Token', otherCsrf)
      .send({ name: 'Other Tenant Co', industry: 'Retail', baseCurrency: 'USD' });
    expect(comp2.status).toBe(201);
    otherCompanyId = comp2.body.company?.id ?? '';
  });

  const authHeaders = () => ({ 'X-CSRF-Token': csrf, 'X-Company-Id': companyId });
  const otherHeaders = () => ({ 'X-CSRF-Token': otherCsrf, 'X-Company-Id': otherCompanyId });

  it('registers employees with encrypted bank/ID/NSSF fields without leaking raw secrets', async () => {
    const r1 = await agent.post('/api/v1/payroll/employees').set(authHeaders()).send({
      firstName: 'Sokha',
      lastName: 'Chan',
      fullNameKm: 'ចាន់ សុខា',
      department: 'Engineering',
      position: 'Senior Developer',
      baseSalary: 1000,
      hireDate: '2026-01-01',
      taxResidency: 'RESIDENT',
      dependentsCount: 2,
      hasSpouseRelief: true,
      paymentMethod: 'BANK_TRANSFER',
      bankName: 'ABA Bank',
      bankAccountNumber: '001234567890',
      nationalId: 'KH-0102030405',
      nssfNumber: 'NSSF-88990011',
    });
    expect(r1.status).toBe(201);
    empResidentId = r1.body.employee.id;
    expect(r1.body.employee.bankAccountLast4).toBe('7890');

    const r2 = await agent.post('/api/v1/payroll/employees').set(authHeaders()).send({
      firstName: 'Alex',
      lastName: 'Mercer',
      department: 'Advisory',
      position: 'Consultant',
      baseSalary: 1500,
      hireDate: '2026-01-01',
      taxResidency: 'NON_RESIDENT',
      paymentMethod: 'BANK_TRANSFER',
      bankName: 'ACLEDA',
      bankAccountNumber: '9988776655',
    });
    expect(r2.status).toBe(201);
    empNonResidentId = r2.body.employee.id;

    // Verify GET /employees masks sensitive data and never exposes plaintext secrets
    const list = await agent.get('/api/v1/payroll/employees').set(authHeaders());
    expect(list.status).toBe(200);
    expect(list.body.items.length).toBe(2);
    const serialized = JSON.stringify(list.body);
    expect(serialized).not.toContain('001234567890');
    expect(serialized).not.toContain('KH-0102030405');
    expect(serialized).not.toContain('NSSF-88990011');
    const sokha = list.body.items.find((e: { id: string }) => e.id === empResidentId);
    expect(sokha.bankAccountLast4).toBe('7890');
    expect(sokha.hasNationalId).toBe(true);
    expect(sokha.hasNssfNumber).toBe(true);
  });

  it('logs attendance overtime (1.5x) and approved unpaid leave, then calculates Cambodia ToS & NSSF', async () => {
    // Log 4 hours of 1.5x overtime for Sokha in 2026-11
    const att = await agent.post('/api/v1/payroll/attendance').set(authHeaders()).send({
      employeeId: empResidentId,
      workDate: '2026-11-10',
      checkIn: '08:00',
      checkOut: '21:00',
      status: 'PRESENT',
      overtimeHours: 4,
      overtimeMultiplier: 1.5,
      notes: 'Release night support',
    });
    expect(att.status).toBe(201);

    // Submit 1 day UNPAID leave for Sokha and approve it
    const lv = await agent.post('/api/v1/payroll/leave').set(authHeaders()).send({
      employeeId: empResidentId,
      leaveType: 'UNPAID',
      startDate: '2026-11-12',
      endDate: '2026-11-12',
      days: 1,
      reason: 'Personal errand',
    });
    expect(lv.status).toBe(201);
    unpaidLeaveId = lv.body.leave.id;

    const decide = await agent.post(`/api/v1/payroll/leave/${unpaidLeaveId}/decide`).set(authHeaders()).send({
      status: 'APPROVED',
    });
    expect(decide.status).toBe(200);
    expect(decide.body.leave.status).toBe('APPROVED');

    // Generate Draft Payroll Run for 2026-11 (FX 4,100 KHR/USD)
    const runRes = await agent.post('/api/v1/payroll/runs').set(authHeaders()).send({
      periodKey: '2026-11',
      exchangeRateKhr: 4100,
    });
    expect(runRes.status).toBe(201);
    payrollRunId = runRes.body.run.id;
    expect(runRes.body.run.status).toBe('DRAFT');

    // Inspect calculated lines
    const runsList = await agent.get('/api/v1/payroll/runs').set(authHeaders());
    expect(runsList.status).toBe(200);
    const run = runsList.body.items.find((r: { id: string }) => r.id === payrollRunId);
    expect(run).toBeTruthy();
    expect(run.items.length).toBe(2);

    const sokhaLine = run.items.find((i: { employeeId: string }) => i.employeeId === empResidentId);
    const alexLine = run.items.find((i: { employeeId: string }) => i.employeeId === empNonResidentId);
    firstRunItemId = sokhaLine.id;

    // Sokha: base $1000 + OT (4h * 1.5 * (1000/208) = $28.85) -> Gross $1028.85
    // Unpaid leave: 1 day * (1000/26) = $38.46
    expect(sokhaLine.overtimeUsd).toBeGreaterThan(28);
    expect(sokhaLine.unpaidLeaveDeductionUsd).toBeGreaterThan(38);
    // NSSF Ceiling is 1,200,000 KHR -> Employee 2% = 24,000 KHR (~$5.85), Employer 5.4% = 64,800 KHR (~$15.80)
    expect(sokhaLine.employeeNssfUsd).toBeCloseTo(5.85, 1);
    expect(sokhaLine.employerNssfUsd).toBeCloseTo(15.8, 1);
    // Resident Tax on Salary with 2 dependents + spouse relief (450,000 KHR relief)
    expect(sokhaLine.taxOnSalaryUsd).toBeGreaterThan(0);

    // Alex: Non-Resident flat 20% ToS on $1500 = $300
    expect(alexLine.taxOnSalaryUsd).toBeCloseTo(300, 1);
    expect(alexLine.netSalaryUsd).toBeLessThan(1500);
  });

  it('enforces approval workflow (DRAFT -> REVIEWED -> APPROVED -> PAID), prevents duplicate payment & locked recalc, and posts balanced GL journals', async () => {
    // Stage 2: Finance Review
    const rev = await agent.post(`/api/v1/payroll/runs/${payrollRunId}/review`).set(authHeaders());
    expect(rev.status).toBe(200);
    expect(rev.body.run.status).toBe('FINANCE_REVIEWED');

    // Stage 3: Manager Approve & Lock -> Posts balanced GL Accrual Journal
    const appRes = await agent.post(`/api/v1/payroll/runs/${payrollRunId}/approve`).set(authHeaders());
    expect(appRes.status).toBe(200);
    expect(appRes.body.run.status).toBe('APPROVED');
    expect(appRes.body.accrualJournalEntryId).toBeTruthy();

    // Recalculating a locked/approved run must be rejected (409)
    const badRecalc = await agent.post(`/api/v1/payroll/runs/${payrollRunId}/recalculate`).set(authHeaders());
    expect(badRecalc.status).toBe(409);

    // Stage 4: Confirm Salary Payment -> Posts balanced GL Settlement Journal
    const payRes = await agent.post(`/api/v1/payroll/runs/${payrollRunId}/pay`).set(authHeaders()).send({
      method: 'BANK_TRANSFER',
      paymentRef: 'ABA-PAY-202611-001',
    });
    expect(payRes.status).toBe(200);
    expect(payRes.body.status).toBe('PAID');
    expect(payRes.body.paymentJournalEntryId).toBeTruthy();

    // Duplicate payment attempt must be rejected with 409
    const dupPay = await agent.post(`/api/v1/payroll/runs/${payrollRunId}/pay`).set(authHeaders()).send({
      method: 'BANK_TRANSFER',
      paymentRef: 'ABA-PAY-202611-DUP',
    });
    expect(dupPay.status).toBe(409);

    // Verify Smart Accounting GL has both balanced payroll journals (Accrual + Payment)
    const journals = await agent.get('/api/v1/accounting/journals').set(authHeaders());
    expect(journals.status).toBe(200);
    const accrualJe = journals.body.items.find((j: { id: string }) => j.id === appRes.body.accrualJournalEntryId);
    const paymentJe = journals.body.items.find((j: { id: string }) => j.id === payRes.body.paymentJournalEntryId);
    expect(accrualJe).toBeTruthy();
    expect(paymentJe).toBeTruthy();
    expect(accrualJe.totalDebit).toBeCloseTo(accrualJe.totalCredit, 2);
    expect(paymentJe.totalDebit).toBeCloseTo(paymentJe.totalCredit, 2);
  });

  it('generates bilingual A4 Payslip PDF and enforces workspace isolation', async () => {
    const pdf = await agent
      .get(`/api/v1/payroll/runs/${payrollRunId}/payslip/${firstRunItemId}/pdf?style=modern`)
      .set(authHeaders());
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(pdf.body.length).toBeGreaterThan(1000);

    // Workspace isolation: other tenant cannot access or pay primary tenant's payroll run
    const iso = await otherAgent.post(`/api/v1/payroll/runs/${payrollRunId}/approve`).set(otherHeaders());
    expect(iso.status).toBe(404);
  });
});
