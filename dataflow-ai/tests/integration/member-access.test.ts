import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { prisma } from '../../apps/api/src/lib/core';

const app = createApp();

const csrfFrom = (headers: Record<string, unknown>) => {
  const rc = headers['set-cookie'];
  const cs = Array.isArray(rc) ? rc.map((c: string) => c.split(';')[0]).join('; ') : String(rc ?? '');
  return (headers['x-csrf-token'] as string) ?? cs.match(/df_csrf=([^;]+)/)?.[1] ?? '';
};

type Agent = ReturnType<typeof request.agent>;

describe('Who controls what: sensitive-module defaults and Employee Portal seats', () => {
  const stamp = Date.now();
  const owner = request.agent(app);
  let ownerCsrf = '';
  let companyId = '';

  const as = (agent: Agent, csrf: string) => ({
    get: (path: string) => agent.get(`/api/v1${path}`).set('X-Company-Id', companyId),
    post: (path: string, body: unknown = {}) => agent.post(`/api/v1${path}`).set('X-CSRF-Token', csrf).set('X-Company-Id', companyId).send(body as object),
    patch: (path: string, body: unknown = {}) => agent.patch(`/api/v1${path}`).set('X-CSRF-Token', csrf).set('X-Company-Id', companyId).send(body as object),
  });
  const ownerApi = () => as(owner, ownerCsrf);

  /** Adds a business member through the Members page API and logs them in. */
  async function addMember(role: 'MEMBER' | 'VIEWER', tag: string) {
    const email = `acc-${tag}-${stamp}@nexora.test`;
    const created = await ownerApi().post(`/companies/${companyId}/members`, { name: `Acc ${tag}`, email, password: 'Password123!', role });
    expect(created.status).toBe(201);
    const agent = request.agent(app);
    const login = await agent.post('/api/v1/auth/login').send({ email, password: 'Password123!' });
    expect(login.status).toBe(200);
    return { memberId: created.body.member.id as string, api: as(agent, csrfFrom(login.headers)) };
  }

  beforeAll(async () => {
    const reg = await owner.post('/api/v1/auth/register').send({ email: `acc-owner-${stamp}@nexora.test`, password: 'Password123!', name: 'Access Owner' });
    expect(reg.status).toBe(201);
    ownerCsrf = csrfFrom(reg.headers);
    const c = await owner.post('/api/v1/companies').set('X-CSRF-Token', ownerCsrf).send({ name: `Access Co ${stamp}`, baseCurrency: 'USD' });
    expect(c.status).toBe(201);
    companyId = c.body.company.id;
    // Several tests below each add members; lift the trial's team-seat limit so they don't run into it
    await prisma.workspaceSubscription.update({ where: { companyId }, data: { customEntitlements: { maxMembers: 50 } } });
  });

  it('gives Members and Viewers only the modules an admin assigns (nothing by default)', async () => {
    const member = await addMember('MEMBER', 'member');
    const viewer = await addMember('VIEWER', 'viewer');

    // The owner can open everything (trial includes all modules)
    expect((await ownerApi().get('/payroll/employees')).status).toBe(200);
    expect((await ownerApi().get('/accounting/accounts')).status).toBe(200);

    // Nothing assigned yet: every module is closed and the menu would be empty
    for (const who of [member, viewer]) {
      for (const path of ['/payroll/employees', '/accounting/accounts', '/commerce/products', '/dashboards', '/documents/templates']) {
        expect([path, (await who.api.get(path)).status]).toEqual([path, 403]);
      }
      const ent = await who.api.get('/subscriptions/entitlements');
      expect(Object.values(ent.body.modules as Record<string, { userPermission: string }>).every((m) => m.userPermission === 'NONE')).toBe(true);
    }

    // The admin assigns Payroll (e.g. the "HR / Payroll officer" preset): only that opens
    const grant = await ownerApi().patch(`/companies/${companyId}/members/${member.memberId}`, { modulePermissions: { modules: { payroll_hr: 'WRITE' } } });
    expect(grant.status).toBe(200);
    expect((await member.api.get('/payroll/employees')).status).toBe(200);
    expect((await member.api.get('/accounting/accounts')).status).toBe(403);
    expect((await member.api.get('/commerce/products')).status).toBe(403);

    // A member created with access chosen up front works straight away
    const email = `acc-seller-${stamp}@nexora.test`;
    const created = await ownerApi().post(`/companies/${companyId}/members`, {
      name: 'Acc Seller', email, password: 'Password123!', role: 'MEMBER', modulePermissions: { modules: { sales_commerce: 'WRITE' } },
    });
    expect(created.status).toBe(201);
    const seller = request.agent(app);
    const login = await seller.post('/api/v1/auth/login').send({ email, password: 'Password123!' });
    expect((await seller.get('/api/v1/commerce/products').set('X-Company-Id', companyId)).status).toBe(200);
    expect((await seller.get('/api/v1/payroll/employees').set('X-Company-Id', companyId)).status).toBe(403);
    expect(login.status).toBe(200);
  });

  it('limits Employee Portal seats to the portal, and lets an admin give them a business seat', async () => {
    // HR creates the employee record, the employee already has a Nexora login, HR links them
    const email = `acc-employee-${stamp}@nexora.test`;
    const empAgent = request.agent(app);
    const empReg = await empAgent.post('/api/v1/auth/register').send({ email, password: 'Password123!', name: 'Dara Employee' });
    expect(empReg.status).toBe(201);
    const emp = await ownerApi().post('/payroll/employees', {
      firstName: 'Dara', lastName: 'Employee', email, department: 'Ops', position: 'Clerk', baseSalary: 500, hireDate: '2026-01-01',
    });
    expect(emp.status).toBe(201);
    const link = await ownerApi().post(`/ess/admin/employees/${emp.body.employee.id}/link`, { mode: 'LINK_EXISTING', email, role: 'MEMBER' });
    expect(link.status).toBe(201);

    const employee = as(empAgent, csrfFrom(empReg.headers));

    // The portal works
    expect((await employee.get('/ess/me')).status).toBe(200);
    const ent = await employee.get('/subscriptions/entitlements');
    expect(ent.status).toBe(200);
    expect(ent.body.seatClass).toBe('EMPLOYEE_SELF_SERVICE');
    expect(Object.values(ent.body.modules as Record<string, { canRead: boolean }>).every((m) => !m.canRead)).toBe(true);

    // Everything else is closed, even though the portal seat was linked with the MEMBER role
    const closed = [
      '/documents/templates',
      '/forms',
      '/commerce/products',
      '/payroll/employees',
      '/dashboards',
      '/datasets',
      '/company-settings/overview',
      `/companies/${companyId}/members`,
      `/companies/${companyId}/overview`,
      '/subscriptions/current',
    ];
    for (const path of closed) {
      const r = await employee.get(path);
      expect([path, r.status]).toEqual([path, 403]);
    }
    expect((await employee.post('/forms', { title: 'Sneaky form' })).status).toBe(403);

    // Portal seats cannot be made admins directly
    const members = await ownerApi().get(`/companies/${companyId}/members`);
    const row = members.body.members.find((m: { user: { email: string } }) => m.user.email === email);
    expect(row.seatClass).toBe('EMPLOYEE_SELF_SERVICE');
    const toAdmin = await ownerApi().patch(`/companies/${companyId}/members/${row.id}`, { role: 'ADMIN' });
    expect(toAdmin.status).toBe(409);

    // "Give business seat": they keep the portal and get exactly the modules the admin assigns
    const promote = await ownerApi().patch(`/companies/${companyId}/members/${row.id}`, { seatClass: 'BUSINESS' });
    expect(promote.status).toBe(200);
    expect(promote.body.member.seatClass).toBe('BUSINESS');
    expect((await employee.get('/commerce/products')).status).toBe(403);
    const assign = await ownerApi().patch(`/companies/${companyId}/members/${row.id}`, { modulePermissions: { modules: { sales_commerce: 'WRITE' } } });
    expect(assign.status).toBe(200);
    expect((await employee.get('/commerce/products')).status).toBe(200);
    expect((await employee.get('/payroll/employees')).status).toBe(403);
    expect((await employee.get('/ess/me')).status).toBe(200);

    // And back to portal-only (allowed because they are linked to an employee record)
    const demote = await ownerApi().patch(`/companies/${companyId}/members/${row.id}`, { seatClass: 'EMPLOYEE_SELF_SERVICE' });
    expect(demote.status).toBe(200);
    expect((await employee.get('/commerce/products')).status).toBe(403);
  });

  it('keeps the Workspace area (company setup, members, billing) for Owners and Admins only', async () => {
    const member = await addMember('MEMBER', 'ws-member');
    const viewer = await addMember('VIEWER', 'ws-viewer');
    const ownerOnly = [
      '/subscriptions/current',
      '/subscriptions/usage',
      '/subscriptions/catalog',
      '/company-settings/overview',
      `/companies/${companyId}`,
      `/companies/${companyId}/members`,
      `/companies/${companyId}/overview`,
    ];
    for (const path of ownerOnly) {
      expect([path, (await ownerApi().get(path)).status]).toEqual([path, 200]);
      for (const who of [member, viewer]) {
        expect([path, (await who.api.get(path)).status]).toEqual([path, 403]);
      }
    }
    // Everyone can still load their own module access (the app needs it to draw the menu)
    expect((await member.api.get('/subscriptions/entitlements')).status).toBe(200);
    expect((await viewer.api.get('/subscriptions/entitlements')).status).toBe(200);
  });

  it('lets a seller with only Sales access open sales invoices and receipts, but nothing else in Document Studio', async () => {
    const tpls = await ownerApi().get('/documents/templates');
    expect(tpls.status).toBe(200);
    const byType = (t: string) => tpls.body.items.find((x: { docType: string }) => x.docType === t);
    const invoiceTpl = byType('INVOICE');
    const otherTpl = tpls.body.items.find((x: { docType: string }) => !['INVOICE', 'POS_RECEIPT', 'QUOTATION', 'TUITION_RECEIPT', 'SCHOOL_REGISTRATION'].includes(x.docType));
    expect(invoiceTpl && otherTpl).toBeTruthy();
    const mk = (templateId: string) => ownerApi().post('/documents/documents', { templateId, items: [{ name: 'Item', quantity: 1, unit_price: 5 }] });
    const inv = await mk(invoiceTpl.id);
    const other = await mk(otherTpl.id);
    expect([inv.status, other.status]).toEqual([201, 201]);

    const email = `acc-docseller-${stamp}@nexora.test`;
    const created = await ownerApi().post(`/companies/${companyId}/members`, {
      name: 'Doc Seller', email, password: 'Password123!', role: 'MEMBER', modulePermissions: { modules: { sales_commerce: 'WRITE' } },
    });
    expect(created.status).toBe(201);
    const agent = request.agent(app);
    expect((await agent.post('/api/v1/auth/login').send({ email, password: 'Password123!' })).status).toBe(200);
    const get = (p: string) => agent.get(`/api/v1${p}`).set('X-Company-Id', companyId);

    const list = await get('/documents/documents');
    expect(list.status).toBe(200);
    const ids = list.body.items.map((d: { id: string }) => d.id);
    expect(ids).toContain(inv.body.document.id);
    expect(ids).not.toContain(other.body.document.id);
    expect(list.body.items.every((d: { docType: string }) => ['INVOICE', 'POS_RECEIPT', 'QUOTATION'].includes(d.docType))).toBe(true);
    expect((await get(`/documents/documents/${inv.body.document.id}`)).status).toBe(200);
    expect((await get(`/documents/documents/${inv.body.document.id}/pdf`)).status).toBe(200);
    expect((await get(`/documents/documents/${other.body.document.id}`)).status).toBe(404);
    expect((await get('/documents/templates')).status).toBe(403);
  });

  it('refuses to move a business member with no employee record to a portal seat', async () => {
    const plain = await addMember('VIEWER', 'plain');
    const r = await ownerApi().patch(`/companies/${companyId}/members/${plain.memberId}`, { seatClass: 'EMPLOYEE_SELF_SERVICE' });
    expect(r.status).toBe(409);
  });
});
