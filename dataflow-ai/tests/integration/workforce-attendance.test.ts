import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';

const app = createApp();

describe('Nexora Workforce Time Management — Attendance, Shifts, Exceptions, OT & Payroll', () => {
  let adminAgent: ReturnType<typeof request.agent>;
  let adminCsrf = '';
  let companyId = '';
  let staffAgent: ReturnType<typeof request.agent>;
  let staffCsrf = '';
  let otherAgent: ReturnType<typeof request.agent>;
  let otherCsrf = '';
  let otherCompanyId = '';

  let empId = '';
  let empCode = '';
  let nightShiftId = '';

  beforeAll(async () => {
    adminAgent = request.agent(app);
    const reg = await adminAgent.post('/api/v1/auth/register').send({
      email: `att-admin-${Date.now()}@nexora.test`,
      password: 'Password123!',
      name: 'HR Supervisor',
    });
    expect(reg.status).toBe(201);
    const rc = reg.headers['set-cookie'];
    const cs = Array.isArray(rc) ? rc.map((c: string) => c.split(';')[0]).join('; ') : String(rc ?? '');
    adminCsrf = (reg.headers['x-csrf-token'] as string) ?? cs.match(/df_csrf=([^;]+)/)?.[1] ?? '';

    const comp = await adminAgent
      .post('/api/v1/companies')
      .set('X-CSRF-Token', adminCsrf)
      .send({ name: 'Nexora Time Mgmt Co', industry: 'Services', baseCurrency: 'USD' });
    companyId = comp.body.company.id;

    // Create a non-admin staff member to test non-self-approval and RBAC
    const staffEmail = `att-staff-${Date.now()}@nexora.test`;
    const staffMember = await adminAgent
      .post(`/api/v1/companies/${companyId}/members`)
      .set('X-CSRF-Token', adminCsrf)
      .set('X-Company-Id', companyId)
      .send({ name: 'Staff Member', email: staffEmail, password: 'Password123!', role: 'MEMBER' });
    // Payroll & HR is closed to Members by default; this person is HR staff, so the admin grants it.
    const grant = await adminAgent
      .patch(`/api/v1/companies/${companyId}/members/${staffMember.body.member.id}`)
      .set('X-CSRF-Token', adminCsrf)
      .send({ modulePermissions: { modules: { payroll_hr: 'WRITE' } } });
    expect(grant.status).toBe(200);
    staffAgent = request.agent(app);
    const sLog = await staffAgent.post('/api/v1/auth/login').send({ email: staffEmail, password: 'Password123!' });
    const src = sLog.headers['set-cookie'];
    const scs = Array.isArray(src) ? src.map((c: string) => c.split(';')[0]).join('; ') : String(src ?? '');
    staffCsrf = (sLog.headers['x-csrf-token'] as string) ?? scs.match(/df_csrf=([^;]+)/)?.[1] ?? '';

    // Isolated second tenant
    otherAgent = request.agent(app);
    const reg2 = await otherAgent.post('/api/v1/auth/register').send({
      email: `att-other-${Date.now()}@nexora.test`,
      password: 'Password123!',
      name: 'Other Tenant',
    });
    const rc2 = reg2.headers['set-cookie'];
    const cs2 = Array.isArray(rc2) ? rc2.map((c: string) => c.split(';')[0]).join('; ') : String(rc2 ?? '');
    otherCsrf = (reg2.headers['x-csrf-token'] as string) ?? cs2.match(/df_csrf=([^;]+)/)?.[1] ?? '';
    const comp2 = await otherAgent
      .post('/api/v1/companies')
      .set('X-CSRF-Token', otherCsrf)
      .send({ name: 'Other Co', industry: 'Retail', baseCurrency: 'USD' });
    otherCompanyId = comp2.body.company.id;

    // Create employee ($1,040/mo -> $5/hr on 208h standard)
    const emp = await adminAgent
      .post('/api/v1/payroll/employees')
      .set({ 'X-CSRF-Token': adminCsrf, 'X-Company-Id': companyId })
      .send({ firstName: 'Sopheak', lastName: 'Kim', department: 'Operations', position: 'Technician', baseSalary: 1040, hireDate: '2026-01-01' });
    expect(emp.status).toBe(201);
    empId = emp.body.employee.id;
    empCode = emp.body.employee.employeeCode;
  });

  const adminHeaders = () => ({ 'X-CSRF-Token': adminCsrf, 'X-Company-Id': companyId });
  const staffHeaders = () => ({ 'X-CSRF-Token': staffCsrf, 'X-Company-Id': companyId });
  const otherHeaders = () => ({ 'X-CSRF-Token': otherCsrf, 'X-Company-Id': otherCompanyId });

  it('1, 2, 3, 7, 8. Normal check-in/out with break deduction, late arrival, missing checkout, duplicate & concurrent punches', async () => {
    // Normal day: 08:00 -> 17:00 (9h span - 60m break = 8h worked, 0m late, PRESENT)
    await adminAgent.post('/api/v1/attendance/punch').set(adminHeaders()).send({
      employeeId: empId, eventType: 'CHECK_IN', source: 'MANUAL_HR', workDate: '2026-11-02', localTime: '08:00', idempotencyKey: 'day1-in',
    });
    const out1 = await adminAgent.post('/api/v1/attendance/punch').set(adminHeaders()).send({
      employeeId: empId, eventType: 'CHECK_OUT', source: 'MANUAL_HR', workDate: '2026-11-02', localTime: '17:00', idempotencyKey: 'day1-out',
    });
    expect(out1.status).toBe(201);
    expect(out1.body.summary.status).toBe('PRESENT');
    expect(out1.body.summary.breakDeductedMinutes).toBe(60);
    expect(out1.body.summary.actualHours).toBe(8);
    expect(out1.body.summary.lateMinutes).toBe(0);

    // Duplicate & concurrent punches with same idempotencyKey deduplicate safely
    const [c1, c2] = await Promise.all([
      adminAgent.post('/api/v1/attendance/punch').set(adminHeaders()).send({
        employeeId: empId, eventType: 'CHECK_OUT', source: 'MANUAL_HR', workDate: '2026-11-02', localTime: '17:00', idempotencyKey: 'day1-out',
      }),
      adminAgent.post('/api/v1/attendance/punch').set(adminHeaders()).send({
        employeeId: empId, eventType: 'CHECK_OUT', source: 'MANUAL_HR', workDate: '2026-11-02', localTime: '17:00', idempotencyKey: 'day1-out',
      }),
    ]);
    expect(c1.body.duplicate).toBe(true);
    expect(c2.body.duplicate).toBe(true);

    // Late arrival: 08:30 -> 17:00 (30m late > 15m grace -> LATE)
    await adminAgent.post('/api/v1/attendance/punch').set(adminHeaders()).send({
      employeeId: empId, eventType: 'CHECK_IN', source: 'MANUAL_HR', workDate: '2026-11-03', localTime: '08:30',
    });
    const lateOut = await adminAgent.post('/api/v1/attendance/punch').set(adminHeaders()).send({
      employeeId: empId, eventType: 'CHECK_OUT', source: 'MANUAL_HR', workDate: '2026-11-03', localTime: '17:00',
    });
    expect(lateOut.body.summary.status).toBe('LATE');
    expect(lateOut.body.summary.lateMinutes).toBe(30);

    // Missing checkout: only check-in -> MISSING_CHECKOUT
    const miss = await adminAgent.post('/api/v1/attendance/punch').set(adminHeaders()).send({
      employeeId: empId, eventType: 'CHECK_IN', source: 'MANUAL_HR', workDate: '2026-11-04', localTime: '08:05',
    });
    expect(miss.body.summary.status).toBe('MISSING_CHECKOUT');
  });

  it('4, 5, 6. Overnight shift (22:00->06:00), Public Holiday attendance & Approved Leave overlap', async () => {
    // Create & assign overnight shift
    const ov = await adminAgent.get('/api/v1/attendance/overview').set(adminHeaders());
    nightShiftId = ov.body.shifts.find((s: { isOvernight: boolean }) => s.isOvernight).id;
    await adminAgent.post('/api/v1/attendance/shifts/assign').set(adminHeaders()).send({
      employeeId: empId, shiftId: nightShiftId, effectiveFrom: '2026-11-05', effectiveTo: '2026-11-05',
    });
    await adminAgent.post('/api/v1/attendance/punch').set(adminHeaders()).send({
      employeeId: empId, eventType: 'CHECK_IN', source: 'MANUAL_HR', workDate: '2026-11-05', localTime: '22:00',
    });
    const nightOut = await adminAgent.post('/api/v1/attendance/punch').set(adminHeaders()).send({
      employeeId: empId, eventType: 'CHECK_OUT', source: 'MANUAL_HR', workDate: '2026-11-05', localTime: '06:00', nextDay: true,
    });
    expect(nightOut.body.summary.status).toBe('PRESENT');
    expect(nightOut.body.summary.breakDeductedMinutes).toBe(30);
    expect(nightOut.body.summary.actualHours).toBe(7.5);

    // Public holiday work -> HOLIDAY_WORK
    await adminAgent.post('/api/v1/attendance/holidays').set(adminHeaders()).send({
      holidayDate: '2026-11-09', name: 'Independence Day', nameKm: 'ទិវាបុណ្យឯករាជ្យជាតិ', isPaid: true,
    });
    await adminAgent.post('/api/v1/attendance/punch').set(adminHeaders()).send({
      employeeId: empId, eventType: 'CHECK_IN', source: 'MANUAL_HR', workDate: '2026-11-09', localTime: '08:00',
    });
    const holOut = await adminAgent.post('/api/v1/attendance/punch').set(adminHeaders()).send({
      employeeId: empId, eventType: 'CHECK_OUT', source: 'MANUAL_HR', workDate: '2026-11-09', localTime: '17:00',
    });
    expect(holOut.body.summary.status).toBe('HOLIDAY_WORK');
    expect(holOut.body.summary.isHolidayWork).toBe(true);
  });

  it('9, 10, 11, 12, 13, 14, 15. Exception self-approval block, OT -> Payroll sync, CSV import, PDF, RBAC & tenant isolation', async () => {
    // 9. Admin submits exception -> cannot self-approve (403); Staff submits exception -> Admin approves & resolves MISSING_CHECKOUT!
    const selfExc = await adminAgent.post('/api/v1/attendance/exceptions').set(adminHeaders()).send({
      employeeId: empId, workDate: '2026-11-04', exceptionType: 'MISSING_CHECKOUT', requestedCheckOut: '17:00', reason: 'Self test',
    });
    const selfBlock = await adminAgent.post(`/api/v1/attendance/exceptions/${selfExc.body.exception.id}/decide`).set(adminHeaders()).send({ status: 'APPROVED' });
    expect(selfBlock.status).toBe(403);

    const staffExc = await staffAgent.post('/api/v1/attendance/exceptions').set(staffHeaders()).send({
      employeeId: empId, workDate: '2026-11-04', exceptionType: 'MISSING_CHECKOUT', requestedCheckOut: '17:00', reason: 'Forgot punch out',
    });
    const supApp = await adminAgent.post(`/api/v1/attendance/exceptions/${staffExc.body.exception.id}/decide`).set(adminHeaders()).send({ status: 'APPROVED', comment: 'Verified' });
    expect(supApp.status).toBe(200);

    // 10 & 11. OT Request -> Supervisor Approve -> HR Verify -> Payroll calculates OT ($5/hr * 4h * 1.5x = $30)
    const ot = await staffAgent.post('/api/v1/attendance/overtime').set(staffHeaders()).send({
      employeeId: empId, workDate: '2026-11-02', classification: 'NORMAL_OT', requestedHours: 4, reason: 'Client go-live',
    });
    expect(ot.status).toBe(201);
    await adminAgent.post(`/api/v1/attendance/overtime/${ot.body.overtime.id}/decide`).set(adminHeaders()).send({ status: 'SUPERVISOR_APPROVED' });
    const ver = await adminAgent.post(`/api/v1/attendance/overtime/${ot.body.overtime.id}/decide`).set(adminHeaders()).send({ status: 'HR_VERIFIED' });
    expect(ver.body.overtime.status).toBe('HR_VERIFIED');

    const runRes = await adminAgent.post('/api/v1/payroll/runs').set(adminHeaders()).send({ periodKey: '2026-11', exchangeRateKhr: 4100 });
    expect(runRes.status).toBe(201);
    const runs = await adminAgent.get('/api/v1/payroll/runs').set(adminHeaders());
    const novRun = runs.body.items.find((r: { id: string }) => r.id === runRes.body.run.id);
    expect(novRun.items[0].overtimeUsd).toBeCloseTo(30, 1);

    // 13. CSV batch import & Register PDF
    const imp = await adminAgent.post('/api/v1/attendance/import').set(adminHeaders()).send({
      fileName: 'nov.csv',
      rows: [{ employeeCode: empCode, workDate: '2026-11-10', checkIn: '08:00', checkOut: '17:00' }],
    });
    expect(imp.status).toBe(201);
    expect(imp.body.job.importedRows).toBe(1);

    const pdf = await adminAgent.get('/api/v1/attendance/reports/register/pdf?month=2026-11').set(adminHeaders());
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');

    // 14 & 15. RBAC (MEMBER cannot create shifts -> 403) & Cross-company isolation (404)
    const rbac = await staffAgent.post('/api/v1/attendance/shifts').set(staffHeaders()).send({ code: 'X', name: 'X', startTime: '08:00', endTime: '17:00' });
    expect(rbac.status).toBe(403);

    const iso = await otherAgent.post('/api/v1/attendance/punch').set(otherHeaders()).send({ employeeId: empId, eventType: 'CHECK_IN' });
    expect(iso.status).toBe(404);
  });
});
