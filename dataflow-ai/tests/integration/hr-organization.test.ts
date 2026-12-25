import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';

const app = createApp();

describe('Nexora HR Organization Setup & Master Data Management', () => {
  let adminAgent: ReturnType<typeof request.agent>;
  let adminCsrf = '';
  let companyId = '';
  let memberAgent: ReturnType<typeof request.agent>;
  let memberCsrf = '';
  let otherAgent: ReturnType<typeof request.agent>;
  let otherCsrf = '';
  let otherCompanyId = '';

  let engDeptId = '';
  let finDeptId = '';
  let devPosId = '';
  let leadPosId = '';
  let gradeId = '';
  let employeeId = '';
  let firstRunId = '';

  beforeAll(async () => {
    adminAgent = request.agent(app);
    const reg = await adminAgent.post('/api/v1/auth/register').send({
      email: `hrorg-admin-${Date.now()}@nexora.test`,
      password: 'Password123!',
      name: 'HR Admin',
    });
    expect(reg.status).toBe(201);
    const rc = reg.headers['set-cookie'];
    const cs = Array.isArray(rc) ? rc.map((c: string) => c.split(';')[0]).join('; ') : String(rc ?? '');
    adminCsrf = (reg.headers['x-csrf-token'] as string) ?? cs.match(/df_csrf=([^;]+)/)?.[1] ?? '';

    const comp = await adminAgent
      .post('/api/v1/companies')
      .set('X-CSRF-Token', adminCsrf)
      .send({ name: 'Nexora HRIS Co', industry: 'Technology', baseCurrency: 'USD' });
    expect(comp.status).toBe(201);
    companyId = comp.body.company.id;

    // Non-admin MEMBER to verify unauthorized config changes are rejected (403)
    const memberEmail = `hrorg-mem-${Date.now()}@nexora.test`;
    await adminAgent
      .post(`/api/v1/companies/${companyId}/members`)
      .set('X-CSRF-Token', adminCsrf)
      .set('X-Company-Id', companyId)
      .send({ name: 'Regular Member', email: memberEmail, password: 'Password123!', role: 'MEMBER' });
    memberAgent = request.agent(app);
    const mLog = await memberAgent.post('/api/v1/auth/login').send({ email: memberEmail, password: 'Password123!' });
    const mrc = mLog.headers['set-cookie'];
    const mcs = Array.isArray(mrc) ? mrc.map((c: string) => c.split(';')[0]).join('; ') : String(mrc ?? '');
    memberCsrf = (mLog.headers['x-csrf-token'] as string) ?? mcs.match(/df_csrf=([^;]+)/)?.[1] ?? '';

    // Isolated second tenant
    otherAgent = request.agent(app);
    const reg2 = await otherAgent.post('/api/v1/auth/register').send({
      email: `hrorg-other-${Date.now()}@nexora.test`,
      password: 'Password123!',
      name: 'Other Admin',
    });
    const rc2 = reg2.headers['set-cookie'];
    const cs2 = Array.isArray(rc2) ? rc2.map((c: string) => c.split(';')[0]).join('; ') : String(rc2 ?? '');
    otherCsrf = (reg2.headers['x-csrf-token'] as string) ?? cs2.match(/df_csrf=([^;]+)/)?.[1] ?? '';
    const comp2 = await otherAgent
      .post('/api/v1/companies')
      .set('X-CSRF-Token', otherCsrf)
      .send({ name: 'Other HRIS Co', industry: 'Retail', baseCurrency: 'USD' });
    otherCompanyId = comp2.body.company.id;
  });

  const adminHeaders = () => ({ 'X-CSRF-Token': adminCsrf, 'X-Company-Id': companyId });
  const memberHeaders = () => ({ 'X-CSRF-Token': memberCsrf, 'X-Company-Id': companyId });
  const otherHeaders = () => ({ 'X-CSRF-Token': otherCsrf, 'X-Company-Id': otherCompanyId });

  it('1, 2. Creates Departments, Salary Grades & Positions and rejects duplicate codes (409)', async () => {
    const d1 = await adminAgent.post('/api/v1/hr-org/departments').set(adminHeaders()).send({
      code: 'ENG',
      name: 'Engineering',
      nameKm: 'ផ្នែកវិស្វកម្ម',
    });
    expect(d1.status).toBe(201);
    engDeptId = d1.body.department.id;

    // Duplicate department code rejected with 409
    const dupDept = await adminAgent.post('/api/v1/hr-org/departments').set(adminHeaders()).send({
      code: 'eng',
      name: 'Duplicate Engineering',
    });
    expect(dupDept.status).toBe(409);

    const d2 = await adminAgent.post('/api/v1/hr-org/departments').set(adminHeaders()).send({
      code: 'FIN_OPS',
      name: 'Finance Operations',
    });
    expect(d2.status).toBe(201);
    finDeptId = d2.body.department.id;

    const gr = await adminAgent.post('/api/v1/hr-org/salary-grades').set(adminHeaders()).send({
      code: 'G4',
      name: 'Lead Engineer Band',
      minSalaryUsd: 1200,
      maxSalaryUsd: 2000,
    });
    expect(gr.status).toBe(201);
    gradeId = gr.body.salaryGrade.id;

    const p1 = await adminAgent.post('/api/v1/hr-org/positions').set(adminHeaders()).send({
      code: 'SWE',
      title: 'Software Engineer',
      titleKm: 'វិស្វករសូហ្វវែរ',
    });
    expect(p1.status).toBe(201);
    devPosId = p1.body.position.id;

    const p2 = await adminAgent.post('/api/v1/hr-org/positions').set(adminHeaders()).send({
      code: 'TECH_LEAD',
      title: 'Tech Lead',
      salaryGradeId: gradeId,
    });
    expect(p2.status).toBe(201);
    leadPosId = p2.body.position.id;
  });

  it('3, 4, 5, 6, 7. Employee master-data assignment, active-dept delete protection, transfer/promotion & historical payroll preservation', async () => {
    // Assign employee using master-data IDs
    const emp = await adminAgent.post('/api/v1/payroll/employees').set(adminHeaders()).send({
      firstName: 'Vibol',
      lastName: 'Sok',
      departmentId: engDeptId,
      positionId: devPosId,
      baseSalary: 1000,
      hireDate: '2026-01-01',
    });
    expect(emp.status).toBe(201);
    employeeId = emp.body.employee.id;

    // Deleting a department with active employees must be blocked (409)
    const delActive = await adminAgent.delete(`/api/v1/hr-org/departments/${engDeptId}`).set(adminHeaders());
    expect(delActive.status).toBe(409);

    // Run & approve payroll while Vibol is in Engineering ($1000)
    const r1 = await adminAgent.post('/api/v1/payroll/runs').set(adminHeaders()).send({ periodKey: '2026-10', exchangeRateKhr: 4100 });
    expect(r1.status).toBe(201);
    firstRunId = r1.body.run.id;
    const app1 = await adminAgent.post(`/api/v1/payroll/runs/${firstRunId}/approve`).set(adminHeaders());
    expect(app1.status).toBe(200);

    // Transfer & Promote Vibol to Finance Operations as Tech Lead ($1500, Grade G4)
    const tr = await adminAgent.post(`/api/v1/hr-org/employees/${employeeId}/assign`).set(adminHeaders()).send({
      changeType: 'PROMOTION',
      departmentId: finDeptId,
      positionId: leadPosId,
      salaryGradeId: gradeId,
      baseSalaryUsd: 1500,
      effectiveDate: '2026-11-01',
      notes: 'Annual promotion to Tech Lead',
    });
    expect(tr.status).toBe(201);
    expect(tr.body.employee.department).toBe('Finance Operations');
    expect(tr.body.employee.position).toBe('Tech Lead');
    expect(tr.body.employee.baseSalary).toBe(1500);

    // Historical approved payroll (2026-10) MUST preserve original Engineering / $1000 snapshot!
    const runs = await adminAgent.get('/api/v1/payroll/runs').set(adminHeaders());
    const octRun = runs.body.items.find((r: { id: string }) => r.id === firstRunId);
    expect(octRun.items[0].baseSalaryUsd).toBe(1000);
    expect(octRun.items[0].snapshotJson.department).toBe('Engineering');
    expect(octRun.items[0].snapshotJson.position).toBe('Software Engineer');
  });

  it('8, 9, 10, 11. Departmental reporting, legacy free-text migration, RBAC (403) & company isolation (404)', async () => {
    // Legacy free-text employee creation & safe backfill migration
    const leg = await adminAgent.post('/api/v1/payroll/employees').set(adminHeaders()).send({
      firstName: 'Legacy',
      lastName: 'Staff',
      department: 'Custom Legacy Dept',
      position: 'Legacy Specialist',
      baseSalary: 600,
    });
    expect(leg.status).toBe(201);

    const mig = await adminAgent.post('/api/v1/hr-org/migrate-legacy').set(adminHeaders());
    expect(mig.status).toBe(200);
    expect(mig.body.linkedDepts).toBeGreaterThanOrEqual(1);
    expect(mig.body.linkedPositions).toBeGreaterThanOrEqual(1);

    // Verify overview reports include departments, positions, branches, salary grades, trends, categories & assignment history
    const ov = await adminAgent.get('/api/v1/hr-org/overview').set(adminHeaders());
    expect(ov.status).toBe(200);
    expect(ov.body.reports.byDepartment.length).toBeGreaterThanOrEqual(2);
    expect(ov.body.reports.byBranch.length).toBeGreaterThanOrEqual(1);
    expect(ov.body.reports.bySalaryGrade.length).toBeGreaterThanOrEqual(1);
    expect(ov.body.reports.headcountTrends.length).toBeGreaterThanOrEqual(1);
    expect(ov.body.employmentCategories.length).toBe(4);
    expect(ov.body.reports.totalTransfersAndPromotions).toBeGreaterThanOrEqual(1);

    // Verify per-employee effective-dated assignment history endpoint
    const hist = await adminAgent.get(`/api/v1/hr-org/employees/${employeeId}/assignments`).set(adminHeaders());
    expect(hist.status).toBe(200);
    expect(hist.body.items.length).toBeGreaterThanOrEqual(1);

    // Verify Reassign & Archive department safely moves active employees and archives source department
    const ra = await adminAgent
      .post(`/api/v1/hr-org/departments/${finDeptId}/reassign-and-archive`)
      .set(adminHeaders())
      .send({ targetDepartmentId: engDeptId, notes: 'Consolidate back into Engineering' });
    expect(ra.status).toBe(200);
    expect(ra.body.reassignedCount).toBeGreaterThanOrEqual(1);

    // Unauthorized configuration change by non-admin MEMBER -> 403
    const unauth = await memberAgent.post('/api/v1/hr-org/departments').set(memberHeaders()).send({ code: 'HACK', name: 'Hack' });
    expect(unauth.status).toBe(403);

    // Cross-company isolation -> 404
    const iso = await otherAgent.post(`/api/v1/hr-org/employees/${employeeId}/assign`).set(otherHeaders()).send({
      changeType: 'TRANSFER',
      baseSalaryUsd: 9999,
    });
    expect(iso.status).toBe(404);
  });
});
