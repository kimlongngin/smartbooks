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
const DAY = 86_400_000;

/**
 * A company can only use what its subscription pays for:
 * - 30-day free trial with every module, once per account
 * - after that, only the modules in its plan (reads included), with monthly limits counted
 * - expired workspaces keep read-only access for the grace period, then only Billing works
 */
describe('Subscription matches what a company can use', () => {
  const stamp = Date.now();
  const admin = request.agent(app);
  let adminCsrf = '';

  async function newOwner(tag: string) {
    const agent = request.agent(app);
    const reg = await agent
      .post('/api/v1/auth/register')
      .send({ email: `subq-${tag}-${stamp}@nexora.test`, password: 'Password123!', name: `SubQ ${tag}`, skipDefaultCompany: true });
    expect(reg.status).toBe(201);
    return { agent, csrf: csrfFrom(reg.headers) };
  }

  async function newCompany(owner: { agent: Agent; csrf: string }, name: string) {
    const c = await owner.agent.post('/api/v1/companies').set('X-CSRF-Token', owner.csrf).send({ name: `${name} ${stamp}`, baseCurrency: 'USD' });
    expect(c.status).toBe(201);
    return c.body.company.id as string;
  }

  const api = (owner: { agent: Agent; csrf: string }, companyId: string) => ({
    get: (p: string) => owner.agent.get(`/api/v1${p}`).set('X-Company-Id', companyId),
    post: (p: string, body: unknown = {}) => owner.agent.post(`/api/v1${p}`).set('X-CSRF-Token', owner.csrf).set('X-Company-Id', companyId).send(body as object),
  });

  const setPlan = (companyId: string, body: Record<string, unknown>) =>
    admin.patch(`/api/v1/admin/subscriptions/${companyId}/entitlements`).set('X-CSRF-Token', adminCsrf).send(body);
  const moduleAction = (companyId: string, code: string, action: 'GRANT' | 'REVOKE') =>
    admin.post(`/api/v1/admin/subscriptions/${companyId}/modules/${code}`).set('X-CSRF-Token', adminCsrf).send({ action, reason: 'test' });

  beforeAll(async () => {
    const adminEmail = `subq-admin-${stamp}@nexora.test`;
    const reg = await admin.post('/api/v1/auth/register').send({ email: adminEmail, password: 'Password123!', name: 'SubQ Admin', skipDefaultCompany: true });
    expect(reg.status).toBe(201);
    adminCsrf = csrfFrom(reg.headers);
    const role = await prisma.role.findUniqueOrThrow({ where: { name: 'ADMIN' } });
    await prisma.user.update({ where: { email: adminEmail }, data: { roleId: role.id } });
  });

  it('gives each account one 30-day free trial, shared by every company it creates', async () => {
    const owner = await newOwner('trial');
    const first = await newCompany(owner, 'Trial One');
    const s1 = await prisma.workspaceSubscription.findUniqueOrThrow({ where: { companyId: first } });
    expect(s1.status).toBe('TRIALING');
    expect(Math.round((s1.trialEndsAt!.getTime() - s1.trialStartsAt!.getTime()) / DAY)).toBe(30);

    // A second company during the trial shares the same end date — no fresh 30 days
    const second = await newCompany(owner, 'Trial Two');
    const s2 = await prisma.workspaceSubscription.findUniqueOrThrow({ where: { companyId: second } });
    expect(s2.status).toBe('TRIALING');
    expect(Math.abs(s2.trialEndsAt!.getTime() - s1.trialEndsAt!.getTime())).toBeLessThan(60_000);

    // Once the account's trial window is over, new companies start without a trial
    await prisma.workspaceSubscription.updateMany({
      where: { companyId: { in: [first, second] } },
      data: { trialStartsAt: new Date(Date.now() - 40 * DAY), trialEndsAt: new Date(Date.now() - 10 * DAY) },
    });
    const third = await newCompany(owner, 'Trial Three');
    const s3 = await prisma.workspaceSubscription.findUniqueOrThrow({ where: { companyId: third } });
    expect(s3.status).toBe('EXPIRED');
    const ent = await api(owner, third).get('/subscriptions/entitlements');
    expect(ent.status).toBe(200);
    expect(ent.body.modules.sales_commerce.enabled).toBe(false);
    expect((await api(owner, third).post('/commerce/products', { name: 'X', sku: `X-${stamp}`, sellingPrice: 1 })).status).toBe(402);
  });

  it('locks modules outside the plan for reading too, including the reports and analytics behind them', async () => {
    const owner = await newOwner('starter');
    const cid = await newCompany(owner, 'Starter Shop');
    expect((await setPlan(cid, { planCode: 'starter' })).status).toBe(200); // BI + Sales + Documents only
    const o = api(owner, cid);

    // Straight after leaving the trial, Payroll data is read-only (grace period to export), not writable
    expect((await o.get('/payroll/employees')).status).toBe(200);
    expect((await o.post('/payroll/employees', { firstName: 'A', lastName: 'B', baseSalary: 1, hireDate: '2026-01-01' })).status).toBe(403);
    // Grace period over
    await prisma.workspaceModuleEntitlement.updateMany({ where: { companyId: cid, source: 'TRIAL' }, data: { expiresAt: new Date(Date.now() - 20 * DAY) } });

    expect((await o.get('/commerce/products')).status).toBe(200);
    for (const path of [
      '/payroll/employees',
      '/accounting/accounts',
      '/forms',
      '/integrations/analytics/payroll',
      '/integrations/analytics/financial',
      '/integrations/reports/financial/csv?reportType=PROFIT_AND_LOSS',
      '/integrations/reports/payroll-register/csv',
    ]) {
      const r = await o.get(path);
      expect([path, r.status]).toEqual([path, 403]);
    }

    // The module list tells the web app the same thing
    const ent = await o.get('/subscriptions/entitlements');
    expect(ent.body.modules.payroll_hr.canRead).toBe(false);
    expect(ent.body.modules.sales_commerce.canRead).toBe(true);
  });

  it('keeps BI data pages (uploads, datasets, dashboards, ETL) behind the BI module', async () => {
    const owner = await newOwner('nobi');
    const cid = await newCompany(owner, 'No BI Co');
    expect((await setPlan(cid, { planCode: 'starter' })).status).toBe(200);
    const o = api(owner, cid);
    expect((await o.get('/dashboards')).status).toBe(200);

    expect((await moduleAction(cid, 'bi_analytics', 'REVOKE')).status).toBe(200);
    // Just removed: data stays viewable (read-only) for the grace period so they can export it
    expect((await o.get('/dashboards')).status).toBe(200);
    expect((await o.post('/uploads', {})).status).toBe(403);

    // Grace period over: fully locked
    await prisma.workspaceModuleEntitlement.updateMany({ where: { companyId: cid, moduleCode: 'bi_analytics' }, data: { expiresAt: new Date(Date.now() - 20 * DAY) } });
    for (const path of ['/dashboards', '/datasets', '/uploads', '/etl/jobs']) {
      const r = await o.get(path);
      expect([path, r.status]).toEqual([path, 403]);
    }
  });

  it('counts payroll runs, documents and dashboards against the plan limits', async () => {
    const owner = await newOwner('quota');
    const cid = await newCompany(owner, 'Quota Co');
    expect(
      (
        await setPlan(cid, {
          planCode: 'sme_growth',
          customEntitlements: { maxPayrollRunsPerMonth: 1, maxDocumentsPerMonth: 1, maxSocialPostsPerMonth: 1 },
        })
      ).status,
    ).toBe(200);
    const o = api(owner, cid);

    // Payroll runs
    const emp = await o.post('/payroll/employees', { firstName: 'Q', lastName: 'Worker', department: 'Ops', position: 'Clerk', baseSalary: 400, hireDate: '2026-01-01' });
    expect(emp.status).toBe(201);
    expect((await o.post('/payroll/runs', { periodKey: '2026-10', exchangeRateKhr: 4100 })).status).toBe(201);
    const run2 = await o.post('/payroll/runs', { periodKey: '2026-09', exchangeRateKhr: 4100 });
    expect(run2.status).toBe(402);
    expect(run2.body.error).toMatch(/payroll runs/i);

    // Documents
    const tpls = await o.get('/documents/templates');
    const tpl = tpls.body.items.find((t: { docType: string }) => t.docType === 'INVOICE') ?? tpls.body.items[0];
    const doc = (n: number) => o.post('/documents/documents', { templateId: tpl.id, items: [{ name: `Item ${n}`, quantity: 1, unit_price: 10 }] });
    expect((await doc(1)).status).toBe(201);
    const doc2 = await doc(2);
    expect(doc2.status).toBe(402);
    expect(doc2.body.error).toMatch(/documents/i);

    // Social posts
    const acct = await prisma.socialAccount.create({
      data: { companyId: cid, platform: 'FACEBOOK', pageId: `pg-${stamp}`, pageName: 'Quota Page', accessTokenEncrypted: 'x' },
    });
    const post = (n: number) => o.post('/commerce/social/posts', { socialAccountId: acct.id, caption: `Post number ${n}` });
    expect((await post(1)).status).toBe(201);
    const post2 = await post(2);
    expect(post2.status).toBe(402);
    expect(post2.body.error).toMatch(/social posts/i);
  });

  it('after expiry: read-only during the grace period, then only Billing; public links stop', async () => {
    const owner = await newOwner('expiry');
    const cid = await newCompany(owner, 'Expiry Shop');
    const o = api(owner, cid);
    const p = await o.post('/commerce/products', { name: 'Iced Tea', sku: `TEA-${stamp}`, sellingPrice: 2, currency: 'USD', trackInventory: false, status: 'PUBLISHED' });
    expect(p.status).toBe(201);
    const productId = p.body.product.id;
    expect((await request(app).get(`/api/v1/public/commerce/products/${productId}`)).status).toBe(200);

    // Trial ended yesterday
    await prisma.workspaceSubscription.update({
      where: { companyId: cid },
      data: { trialStartsAt: new Date(Date.now() - 31 * DAY), trialEndsAt: new Date(Date.now() - DAY) },
    });
    expect((await o.get('/commerce/products')).status).toBe(200); // read-only, data kept
    expect((await o.post('/commerce/products', { name: 'New', sku: `NEW-${stamp}`, sellingPrice: 1 })).status).toBe(402);
    expect((await request(app).get(`/api/v1/public/commerce/products/${productId}`)).status).toBe(404);

    // Grace period over: data is kept but only Billing works until they pay
    await prisma.workspaceSubscription.update({ where: { companyId: cid }, data: { gracePeriodEndsAt: new Date(Date.now() - 1000) } });
    const locked = await o.get('/commerce/products');
    expect(locked.status).toBe(402);
    expect((await o.get('/subscriptions/current')).status).toBe(200);
    expect((await o.get('/subscriptions/entitlements')).body.modules.sales_commerce.canRead).toBe(false);

    // Paying brings everything back
    expect((await setPlan(cid, { planCode: 'starter' })).status).toBe(200);
    expect((await o.get('/commerce/products')).status).toBe(200);
  });
});
