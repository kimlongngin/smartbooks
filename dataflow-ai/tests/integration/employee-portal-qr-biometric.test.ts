import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { prisma } from '../../apps/api/src/lib/core';

const app = createApp();

describe('Nexora Employee Self-Service Portal, Custom Permissions, Rotating QR & Biometric Device Adapter (18 Scenarios)', () => {
  let ownerAgent: ReturnType<typeof request.agent>;
  let ownerCsrf = '';
  let reviewerAgent: ReturnType<typeof request.agent>;
  let reviewerCsrf = '';
  let empAAgent: ReturnType<typeof request.agent>;
  let empACsrf = '';
  let supAgent: ReturnType<typeof request.agent>;
  let supCsrf = '';

  let company1Id = '';
  let company2Id = '';

  let supEmpId = '';
  let empAId = '';
  let empBId = '';
  let empCId = '';
  let empAUserId = '';

  let qrSession1Id = '';
  let qrSession2Token = '';
  let deviceId = '';
  let deviceSecret = '';
  let empAOtId = '';
  let empBOtId = '';
  let empALeaveId = '';
  let empBLeaveId = '';
  let empAPayslipItemId = '';
  let empBPayslipItemId = '';

  const periodKey = new Date().toISOString().slice(0, 7);
  const workDate = `${periodKey}-15`;

  const parseCsrf = (headers: Record<string, unknown>) => {
    const rc = headers['set-cookie'];
    const cs = Array.isArray(rc) ? rc.map((c: string) => c.split(';')[0]).join('; ') : String(rc ?? '');
    return (headers['x-csrf-token'] as string) ?? cs.match(/df_csrf=([^;]+)/)?.[1] ?? '';
  };

  const hdr = (csrf: string, companyId: string) => ({ 'X-CSRF-Token': csrf, 'X-Company-Id': companyId });

  beforeAll(async () => {
    const ts = Date.now();
    ownerAgent = request.agent(app);
    const reg = await ownerAgent.post('/api/v1/auth/register').send({
      email: `ess-owner-${ts}@nexora.test`,
      password: 'Password123!',
      name: 'HR Admin Owner',
    });
    expect(reg.status).toBe(201);
    ownerCsrf = parseCsrf(reg.headers);

    // Company 1 (primary test workspace)
    const c1 = await ownerAgent
      .post('/api/v1/companies')
      .set('X-CSRF-Token', ownerCsrf)
      .send({ name: 'Nexora ESS Corp', taxIdentifier: `ESS1-${ts.toString().slice(-6)}`, baseCurrency: 'USD' });
    expect(c1.status).toBe(201);
    company1Id = c1.body.company.id;

    // Company 2 (for cross-company isolation & multi-company preservation on offboarding)
    const c2 = await ownerAgent
      .post('/api/v1/companies')
      .set('X-CSRF-Token', ownerCsrf)
      .send({ name: 'Other Group Ltd', taxIdentifier: `ESS2-${ts.toString().slice(-6)}`, baseCurrency: 'USD' });
    expect(c2.status).toBe(201);
    company2Id = c2.body.company.id;

    // Register a second Admin (Finance Reviewer) so Payroll SoD approval succeeds cleanly
    reviewerAgent = request.agent(app);
    const revReg = await reviewerAgent.post('/api/v1/auth/register').send({
      email: `ess-reviewer-${ts}@nexora.test`,
      password: 'Password123!',
      name: 'Finance Approver',
    });
    expect(revReg.status).toBe(201);
    reviewerCsrf = parseCsrf(revReg.headers);
    await prisma.companyMember.create({
      data: { companyId: company1Id, userId: revReg.body.user.id, role: 'ADMIN', seatClass: 'BUSINESS', status: 'ACTIVE' },
    });

    // Create 3 employees in Company 1:
    // 1. Supervisor (Manager of Employee A)
    const sRes = await ownerAgent.post('/api/v1/payroll/employees').set(hdr(ownerCsrf, company1Id)).send({
      firstName: 'Dara',
      lastName: 'Supervisor',
      email: `sup-${ts}@nexora.test`,
      department: 'Engineering',
      position: 'Team Lead',
      baseSalary: 1200,
    });
    expect(sRes.status).toBe(201);
    supEmpId = sRes.body.employee.id;

    // 2. Employee A (Direct Report of Supervisor)
    const aRes = await ownerAgent.post('/api/v1/payroll/employees').set(hdr(ownerCsrf, company1Id)).send({
      firstName: 'Sokha',
      lastName: 'Chan',
      email: `empa-${ts}@nexora.test`,
      department: 'Engineering',
      position: 'Software Engineer',
      managerId: supEmpId,
      baseSalary: 800,
    });
    expect(aRes.status).toBe(201);
    empAId = aRes.body.employee.id;

    // 3. Employee B (NOT reporting to Supervisor — different team)
    const bRes = await ownerAgent.post('/api/v1/payroll/employees').set(hdr(ownerCsrf, company1Id)).send({
      firstName: 'Vanna',
      lastName: 'Lim',
      email: `empb-${ts}@nexora.test`,
      department: 'Marketing',
      position: 'Designer',
      baseSalary: 700,
    });
    expect(bRes.status).toBe(201);
    empBId = bRes.body.employee.id;

    // 4. Employee C (unlinked initially, used for seat limit test)
    const cRes = await ownerAgent.post('/api/v1/payroll/employees').set(hdr(ownerCsrf, company1Id)).send({
      firstName: 'Kosal',
      lastName: 'Nhem',
      email: `empc-${ts}@nexora.test`,
      department: 'Sales',
      position: 'Executive',
      baseSalary: 600,
    });
    expect(cRes.status).toBe(201);
    empCId = cRes.body.employee.id;
  });

  it('1, 2, 3, 4. Employee activation & login, personalized sidebar/menus, unauthorized API denial & own-record access', async () => {
    // Admin generates secure email activation link for Employee A and Supervisor
    const linkA = await ownerAgent
      .post(`/api/v1/ess/admin/employees/${empAId}/link`)
      .set(hdr(ownerCsrf, company1Id))
      .send({ mode: 'INVITE_ACTIVATION' });
    expect(linkA.status).toBe(201);
    expect(linkA.body.activationToken).toBeTruthy();

    const linkSup = await ownerAgent
      .post(`/api/v1/ess/admin/employees/${supEmpId}/link`)
      .set(hdr(ownerCsrf, company1Id))
      .send({ mode: 'INVITE_ACTIVATION' });
    expect(linkSup.status).toBe(201);

    // Scenario 1: Employee A activates account with their own private password
    empAAgent = request.agent(app);
    const actA = await empAAgent.post('/api/v1/public/ess/activate').send({
      token: linkA.body.activationToken,
      password: 'EmpAPrivatePassword!99',
    });
    expect(actA.status).toBe(200);
    expect(actA.body.activated).toBe(true);
    empACsrf = actA.body.csrfToken || parseCsrf(actA.headers);
    empAUserId = actA.body.user.id;

    // Reusing the one-time activation token must fail
    const reuse = await request(app).post('/api/v1/public/ess/activate').send({
      token: linkA.body.activationToken,
      password: 'AnotherPassword!99',
    });
    expect(reuse.status).toBe(404);

    // Supervisor activates account
    supAgent = request.agent(app);
    const actSup = await supAgent.post('/api/v1/public/ess/activate').send({
      token: linkSup.body.activationToken,
      password: 'SupPrivatePassword!99',
    });
    expect(actSup.status).toBe(200);
    supCsrf = actSup.body.csrfToken || parseCsrf(actSup.headers);

    // Scenario 2: Personalized menus & seat class
    const meA = await empAAgent.get('/api/v1/ess/me').set(hdr(empACsrf, company1Id));
    expect(meA.status).toBe(200);
    expect(meA.body.linked).toBe(true);
    expect(meA.body.company.seatClass).toBe('EMPLOYEE_SELF_SERVICE');
    expect(meA.body.isSupervisor).toBe(false);
    const menuKeysA = (meA.body.menus as { key: string }[]).map((m) => m.key);
    expect(menuKeysA).toContain('dashboard');
    expect(menuKeysA).toContain('checkin');
    expect(menuKeysA).toContain('payslips');
    expect(menuKeysA).not.toContain('team'); // Regular employee does not see Team Approvals

    const entA = await empAAgent.get('/api/v1/subscriptions/entitlements').set(hdr(empACsrf, company1Id));
    expect(entA.status).toBe(200);
    expect(entA.body.seatClass).toBe('EMPLOYEE_SELF_SERVICE');

    // Scenario 3: Unauthorized API access MUST be denied with 403 on the backend!
    const deniedPayroll = await empAAgent.get('/api/v1/payroll/employees').set(hdr(empACsrf, company1Id));
    expect(deniedPayroll.status).toBe(403);
    const deniedAcct = await empAAgent.get('/api/v1/accounting/overview').set(hdr(empACsrf, company1Id));
    expect(deniedAcct.status).toBe(403);
    const deniedAdminEss = await empAAgent.get('/api/v1/ess/admin/overview').set(hdr(empACsrf, company1Id));
    expect(deniedAdminEss.status).toBe(403);

    // Scenario 4: Employee own-record access & profile edit
    const ownAtt = await empAAgent.get('/api/v1/ess/attendance').set(hdr(empACsrf, company1Id));
    expect(ownAtt.status).toBe(200);
    const patchProf = await empAAgent
      .patch('/api/v1/ess/profile')
      .set(hdr(empACsrf, company1Id))
      .send({ phone: '012-888-999', fullNameKm: 'សុខា ចាន់' });
    expect(patchProf.status).toBe(200);
    expect(patchProf.body.employee.phone).toBe('012-888-999');
  });

  it('6, 7, 8. Rotating QR session verification, duplicate QR replay prevention, cross-company QR rejection, Web check-in/out & corrections', async () => {
    // Create rotating QR stations in Company 1 and Company 2
    const qr1 = await ownerAgent
      .post('/api/v1/ess/admin/qr-sessions')
      .set(hdr(ownerCsrf, company1Id))
      .send({ label: 'HQ Main Lobby', rotationSeconds: 60 });
    expect(qr1.status).toBe(201);
    qrSession1Id = qr1.body.session.id;

    const qr2 = await ownerAgent
      .post('/api/v1/ess/admin/qr-sessions')
      .set(hdr(ownerCsrf, company2Id))
      .send({ label: 'Company 2 Lobby', rotationSeconds: 60 });
    expect(qr2.status).toBe(201);
    qrSession2Token = qr2.body.qrToken;

    // Fetch current rotating QR token & PNG dataUrl
    const tokRes = await ownerAgent.get(`/api/v1/ess/admin/qr-sessions/${qrSession1Id}/token`).set(hdr(ownerCsrf, company1Id));
    expect(tokRes.status).toBe(200);
    expect(tokRes.body.qrToken).toBeTruthy();

    // Scenario 6: Employee A scans valid rotating QR token -> CHECK_IN recorded
    const scanOk = await empAAgent
      .post('/api/v1/ess/qr/scan')
      .set(hdr(empACsrf, company1Id))
      .send({ qrToken: tokRes.body.qrToken, eventType: 'CHECK_IN' });
    expect(scanOk.status).toBe(201);
    expect(scanOk.body.ok).toBe(true);
    expect(scanOk.body.event.source).toBe('QR_ADAPTER');

    // Scenario 7a: Duplicate QR replay for same day/eventType MUST be rejected (409)
    const scanDup = await empAAgent
      .post('/api/v1/ess/qr/scan')
      .set(hdr(empACsrf, company1Id))
      .send({ qrToken: tokRes.body.qrToken, eventType: 'CHECK_IN' });
    expect(scanDup.status).toBe(409);

    // Scenario 7b: Cross-company QR scan MUST be rejected (403)
    const scanCross = await empAAgent
      .post('/api/v1/ess/qr/scan')
      .set(hdr(empACsrf, company1Id))
      .send({ qrToken: qrSession2Token, eventType: 'CHECK_IN' });
    expect(scanCross.status).toBe(403);

    // Scenario 8: Web Self-Service Check-In & Check-Out (Supervisor checks in & out via Web) + Employee A correction request
    const webIn = await supAgent.post('/api/v1/ess/check-in').set(hdr(supCsrf, company1Id)).send({ notes: 'Morning start' });
    expect(webIn.status).toBe(201);
    const webInDup = await supAgent.post('/api/v1/ess/check-in').set(hdr(supCsrf, company1Id)).send({});
    expect(webInDup.status).toBe(409);
    const webOut = await supAgent.post('/api/v1/ess/check-out').set(hdr(supCsrf, company1Id)).send({ notes: 'Done for day' });
    expect(webOut.status).toBe(201);

    const corr = await empAAgent
      .post('/api/v1/ess/corrections')
      .set(hdr(empACsrf, company1Id))
      .send({ workDate, exceptionType: 'MISSING_CHECKOUT', requestedTime: '17:30', reason: 'Client visit ran late' });
    expect(corr.status).toBe(201);
    expect(corr.body.correction.status).toBe('PENDING');
  });

  it('9, 10. Fingerprint device registration (privacy notice required), employee PIN mapping, authenticated ingest & duplicate deduplication', async () => {
    // Reject device registration without mandatory employee biometric privacy notice acknowledgment
    const badDev = await ownerAgent
      .post('/api/v1/ess/admin/devices')
      .set(hdr(ownerCsrf, company1Id))
      .send({ deviceCode: 'ZK-BAD', name: 'Unconsented Terminal', vendor: 'ZKTECO', privacyNoticeAccepted: false });
    expect(badDev.status).toBe(400);

    // Register ZKTeco device cleanly
    const devRes = await ownerAgent
      .post('/api/v1/ess/admin/devices')
      .set(hdr(ownerCsrf, company1Id))
      .send({ deviceCode: 'ZK-HQ-01', name: 'HQ Biometric Gate', vendor: 'ZKTECO', privacyNoticeAccepted: true });
    expect(devRes.status).toBe(201);
    deviceId = devRes.body.device.id;
    deviceSecret = devRes.body.deviceSecret;
    expect(devRes.body.privacyPolicy).toContain('zero fingerprint images or templates');

    // Map Employee A -> vendorEmployeeRef "PIN-1001"
    const mapRes = await ownerAgent
      .post(`/api/v1/ess/admin/devices/${deviceId}/mappings`)
      .set(hdr(ownerCsrf, company1Id))
      .send({ employeeId: empAId, vendorEmployeeRef: 'PIN-1001', consentRecorded: true });
    expect(mapRes.status).toBe(201);

    // Wrong device secret must be rejected (401)
    const badAuth = await request(app)
      .post('/api/v1/public/ess/devices/ingest')
      .set({ 'X-Company-Id': company1Id, 'X-Device-Code': 'ZK-HQ-01', 'X-Device-Secret': 'wrong-secret' })
      .send({
        events: [{ vendorEmployeeRef: 'PIN-1001', timestamp: `${workDate}T01:00:00.000Z`, punchType: 'CHECK_IN', externalEventId: 'zk-ev-1' }],
      });
    expect(badAuth.status).toBe(401);

    // Scenario 9: Valid biometric batch ingest (Check-In + Check-Out)
    const ingest1 = await request(app)
      .post('/api/v1/public/ess/devices/ingest')
      .set({ 'X-Company-Id': company1Id, 'X-Device-Code': 'ZK-HQ-01', 'X-Device-Secret': deviceSecret })
      .send({
        events: [
          { vendorEmployeeRef: 'PIN-1001', timestamp: `${workDate}T01:00:00.000Z`, punchType: 'CHECK_IN', externalEventId: 'zk-ev-101' },
          { vendorEmployeeRef: 'PIN-1001', timestamp: `${workDate}T10:00:00.000Z`, punchType: 'CHECK_OUT', externalEventId: 'zk-ev-102' },
        ],
      });
    expect(ingest1.status).toBe(200);
    expect(ingest1.body.imported).toBe(2);
    expect(ingest1.body.duplicates).toBe(0);

    // Scenario 10: Replaying the exact same device events MUST deduplicate idempotently!
    const ingestDup = await request(app)
      .post('/api/v1/public/ess/devices/ingest')
      .set({ 'X-Company-Id': company1Id, 'X-Device-Code': 'ZK-HQ-01', 'X-Device-Secret': deviceSecret })
      .send({
        events: [
          { vendorEmployeeRef: 'PIN-1001', timestamp: `${workDate}T01:00:00.000Z`, punchType: 'CHECK_IN', externalEventId: 'zk-ev-101' },
        ],
      });
    expect(ingestDup.status).toBe(200);
    expect(ingestDup.body.imported).toBe(0);
    expect(ingestDup.body.duplicates).toBe(1);
  });

  it('5, 11, 12. Overtime & Leave requests, Supervisor team-only isolation & approvals', async () => {
    // Employee A submits OT & Leave requests
    const otA = await empAAgent
      .post('/api/v1/ess/overtime')
      .set(hdr(empACsrf, company1Id))
      .send({ workDate, requestedHours: 4, classification: 'NORMAL_OT', reason: 'Production deployment' });
    expect(otA.status).toBe(201);
    empAOtId = otA.body.overtimeRequest.id;

    const lvA = await empAAgent
      .post('/api/v1/ess/leave')
      .set(hdr(empACsrf, company1Id))
      .send({ leaveType: 'ANNUAL', startDate: `${periodKey}-20`, endDate: `${periodKey}-21`, days: 2, reason: 'Family trip' });
    expect(lvA.status).toBe(201);
    empALeaveId = lvA.body.leaveRequest.id;

    // Seed an OT & Leave request for Employee B (NOT in Supervisor's team!)
    const otBRec = await prisma.overtimeRequest.create({
      data: { companyId: company1Id, employeeId: empBId, workDate: new Date(`${workDate}T00:00:00.000Z`), classification: 'NORMAL_OT', requestedHours: 2, multiplier: 1.5, reason: 'Campaign launch', status: 'PENDING' },
    });
    empBOtId = otBRec.id;
    const lvBRec = await prisma.leaveRequest.create({
      data: { companyId: company1Id, employeeId: empBId, leaveType: 'ANNUAL', startDate: new Date(`${periodKey}-22T00:00:00.000Z`), endDate: new Date(`${periodKey}-22T00:00:00.000Z`), days: 1, reason: 'Errand', status: 'PENDING' },
    });
    empBLeaveId = lvBRec.id;

    // Scenario 5: Supervisor sees ONLY direct report Employee A in /ess/team (NOT Employee B!)
    const teamRes = await supAgent.get('/api/v1/ess/team').set(hdr(supCsrf, company1Id));
    expect(teamRes.status).toBe(200);
    const teamIds = (teamRes.body.members as { id: string }[]).map((m) => m.id);
    expect(teamIds).toContain(empAId);
    expect(teamIds).not.toContain(empBId);

    // Supervisor attempting to approve Employee B's OT or Leave MUST fail with 403!
    const deniedOtB = await supAgent
      .post(`/api/v1/ess/team/overtime/${empBOtId}/decide`)
      .set(hdr(supCsrf, company1Id))
      .send({ decision: 'APPROVE' });
    expect(deniedOtB.status).toBe(403);

    const deniedLvB = await supAgent
      .post(`/api/v1/ess/team/leave/${empBLeaveId}/decide`)
      .set(hdr(supCsrf, company1Id))
      .send({ decision: 'APPROVE' });
    expect(deniedLvB.status).toBe(403);

    // Scenario 11: Supervisor approves Employee A's Overtime request
    const appOtA = await supAgent
      .post(`/api/v1/ess/team/overtime/${empAOtId}/decide`)
      .set(hdr(supCsrf, company1Id))
      .send({ decision: 'APPROVE' });
    expect(appOtA.status).toBe(200);
    expect(appOtA.body.overtimeRequest.status).toBe('HR_VERIFIED');

    // Scenario 12: Supervisor approves Employee A's Leave request & annual balance decrements
    const appLvA = await supAgent
      .post(`/api/v1/ess/team/leave/${empALeaveId}/decide`)
      .set(hdr(supCsrf, company1Id))
      .send({ decision: 'APPROVE' });
    expect(appLvA.status).toBe(200);
    expect(appLvA.body.leaveRequest.status).toBe('APPROVED');

    const empAAfter = await prisma.employee.findUnique({ where: { id: empAId } });
    expect(empAAfter?.annualLeaveBalance).toBe(16);
  });

  it('13, 14. Payroll attendance/OT integration, own approved payslip PDF download & strict denial on other employee payslip', async () => {
    // Also mirror the approved OT onto AttendanceRecord if payroll engine reads both AttendanceDailySummary & AttendanceRecord
    const runRes = await ownerAgent
      .post('/api/v1/payroll/runs')
      .set(hdr(ownerCsrf, company1Id))
      .send({ periodKey, exchangeRateKhr: 4100 });
    expect(runRes.status).toBe(201);
    const runId = runRes.body.run.id;

    const items = runRes.body.run.items as { id: string; employeeId: string; overtimeUsd: number }[];
    const itemA = items.find((i) => i.employeeId === empAId);
    const itemB = items.find((i) => i.employeeId === empBId);
    expect(itemA).toBeTruthy();
    expect(itemB).toBeTruthy();
    // Scenario 13: Employee A's 4h approved OT automatically flowed into Payroll calculation!
    expect(Number(itemA!.overtimeUsd)).toBeGreaterThan(0);
    empAPayslipItemId = itemA!.id;
    empBPayslipItemId = itemB!.id;

    // Advance payroll run DRAFT -> HR_REVIEWED -> FINANCE_REVIEWED -> APPROVED (using distinct reviewerAdmin for SoD!)
    const hrRev = await reviewerAgent.post(`/api/v1/payroll/runs/${runId}/hr-review`).set(hdr(reviewerCsrf, company1Id)).send({});
    expect(hrRev.status).toBe(200);
    const finRev = await reviewerAgent.post(`/api/v1/payroll/runs/${runId}/review`).set(hdr(reviewerCsrf, company1Id)).send({});
    expect(finRev.status).toBe(200);
    const appRun = await reviewerAgent.post(`/api/v1/payroll/runs/${runId}/approve`).set(hdr(reviewerCsrf, company1Id)).send({ comment: 'Verified' });
    expect(appRun.status).toBe(200);

    // Scenario 14a: Employee A lists & downloads their OWN approved payslip PDF
    const slipList = await empAAgent.get('/api/v1/ess/payslips').set(hdr(empACsrf, company1Id));
    expect(slipList.status).toBe(200);
    expect(slipList.body.items.length).toBeGreaterThanOrEqual(1);

    const ownPdf = await empAAgent.get(`/api/v1/ess/payslips/${empAPayslipItemId}/pdf`).set(hdr(empACsrf, company1Id));
    expect(ownPdf.status).toBe(200);
    expect(ownPdf.headers['content-type']).toContain('application/pdf');

    // Scenario 14b: Employee A attempting to download Employee B's payslip MUST be denied with 403!
    const otherPdf = await empAAgent.get(`/api/v1/ess/payslips/${empBPayslipItemId}/pdf`).set(hdr(empACsrf, company1Id));
    expect(otherPdf.status).toBe(403);
  });

  it('15, 16, 17, 18. Cross-company isolation, account suspension/reactivation, independent ESS seat limits & offboarding preserving history and multi-company access', async () => {
    // Scenario 15: Cross-company isolation — Employee A has no membership in Company 2 yet -> 404
    const cross = await empAAgent.get('/api/v1/ess/me').set(hdr(empACsrf, company2Id));
    expect(cross.status).toBe(404);

    // Scenario 16: Account suspension blocks ESS access with 403, reactivation restores 200
    const susp = await ownerAgent
      .post(`/api/v1/ess/admin/employees/${empAId}/suspend`)
      .set(hdr(ownerCsrf, company1Id))
      .send({ suspend: true });
    expect(susp.status).toBe(200);
    const blockedMe = await empAAgent.get('/api/v1/ess/me').set(hdr(empACsrf, company1Id));
    expect(blockedMe.status).toBe(403);

    const react = await ownerAgent
      .post(`/api/v1/ess/admin/employees/${empAId}/suspend`)
      .set(hdr(ownerCsrf, company1Id))
      .send({ suspend: false });
    expect(react.status).toBe(200);
    const restoredMe = await empAAgent.get('/api/v1/ess/me').set(hdr(empACsrf, company1Id));
    expect(restoredMe.status).toBe(200);

    // Scenario 17: Independent Employee Self-Service seat limits enforced separately from Business seats!
    // Currently Company 1 has 2 ESS links (supEmp + empA). Set maxEmployeeSeats = 2 -> linking empC MUST fail with 402!
    const sub = await prisma.workspaceSubscription.findUniqueOrThrow({ where: { companyId: company1Id } });
    await prisma.workspaceSubscription.update({
      where: { id: sub.id },
      data: { customEntitlements: { maxEmployeeSeats: 2 } },
    });
    const overLimit = await ownerAgent
      .post(`/api/v1/ess/admin/employees/${empCId}/link`)
      .set(hdr(ownerCsrf, company1Id))
      .send({ mode: 'INVITE_ACTIVATION' });
    expect(overLimit.status).toBe(402);

    // Scenario 18: Employee offboarding revokes Company 1 access & biometric mappings while preserving payroll history AND multi-company membership!
    // Give Employee A a legitimate active membership in Company 2 before offboarding from Company 1
    await prisma.companyMember.create({
      data: { companyId: company2Id, userId: empAUserId, role: 'VIEWER', seatClass: 'BUSINESS', status: 'ACTIVE' },
    });

    const offboard = await ownerAgent.post(`/api/v1/ess/admin/employees/${empAId}/offboard`).set(hdr(ownerCsrf, company1Id)).send({});
    expect(offboard.status).toBe(200);
    expect(offboard.body.status).toBe('TERMINATED');

    // Company 1 access is revoked
    const c1Revoked = await empAAgent.get('/api/v1/ess/me').set(hdr(empACsrf, company1Id));
    expect([403, 404]).toContain(c1Revoked.status);

    // Biometric device mapping was deactivated
    const mappingAfter = await prisma.attendanceDeviceEmployeeMapping.findFirst({ where: { deviceId, employeeId: empAId } });
    expect(mappingAfter?.isActive).toBe(false);

    // Historical payroll records are 100% preserved
    const histPayslip = await prisma.payrollRunItem.findUnique({ where: { id: empAPayslipItemId } });
    expect(histPayslip).not.toBeNull();

    // Multi-company membership in Company 2 remains completely intact!
    const c2StillActive = await empAAgent.get('/api/v1/subscriptions/entitlements').set(hdr(empACsrf, company2Id));
    expect(c2StillActive.status).toBe(200);
  });
});
