import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { resolveEntitlements } from '../../apps/api/src/lib/subscriptions';
import { prisma } from '../../apps/api/src/lib/core';

const app = createApp();

const csrfFrom = (headers: Record<string, unknown>) => {
  const rc = headers['set-cookie'];
  const cs = Array.isArray(rc) ? rc.map((c: string) => c.split(';')[0]).join('; ') : String(rc ?? '');
  return (headers['x-csrf-token'] as string) ?? cs.match(/df_csrf=([^;]+)/)?.[1] ?? '';
};

describe('Paid modules are enforced server-side and controllable per workspace', () => {
  const owner = request.agent(app);
  const admin = request.agent(app);
  let ownerCsrf = '';
  let adminCsrf = '';
  let companyId = '';
  let companySlug = '';

  const ownerPost = (path: string, body: unknown = {}) =>
    owner.post(`/api/v1${path}`).set('X-CSRF-Token', ownerCsrf).set('X-Company-Id', companyId).send(body as object);
  const setPlan = (planCode: string) =>
    admin.patch(`/api/v1/admin/subscriptions/${companyId}/entitlements`).set('X-CSRF-Token', adminCsrf).send({ planCode });
  const moduleAction = (code: string, action: 'GRANT' | 'REVOKE') =>
    admin.post(`/api/v1/admin/subscriptions/${companyId}/modules/${code}`).set('X-CSRF-Token', adminCsrf).send({ action, reason: 'integration test' });

  beforeAll(async () => {
    const reg = await owner.post('/api/v1/auth/register').send({ email: `modguard-${Date.now()}@nexora.test`, password: 'Password123!', name: 'Module Guard Owner' });
    expect(reg.status).toBe(201);
    ownerCsrf = csrfFrom(reg.headers);
    const c = await owner.post('/api/v1/companies').set('X-CSRF-Token', ownerCsrf).send({ name: `Module Guard Co ${Date.now()}`, baseCurrency: 'USD' });
    expect(c.status).toBe(201);
    companyId = c.body.company.id;
    companySlug = c.body.company.slug;

    // A throw-away platform admin (avoids depending on the seeded admin's password from .env)
    const adminEmail = `modguard-admin-${Date.now()}@nexora.test`;
    const adminReg = await admin.post('/api/v1/auth/register').send({ email: adminEmail, password: 'Password123!', name: 'Module Guard Admin' });
    expect(adminReg.status).toBe(201);
    adminCsrf = csrfFrom(adminReg.headers);
    const adminRole = await prisma.role.findUniqueOrThrow({ where: { name: 'ADMIN' } });
    await prisma.user.update({ where: { email: adminEmail }, data: { roleId: adminRole.id } });

    // Starter includes BI, Sales & Commerce and Document Studio only
    expect((await setPlan('starter')).status).toBe(200);
  });

  it('blocks Social Commerce, Advanced ETL merge and Education documents on Starter', async () => {
    expect((await ownerPost('/commerce/social/posts')).status).toBe(403);
    expect((await ownerPost('/uploads/merge')).status).toBe(403);

    const tpls = await owner.get('/api/v1/documents/templates').set('X-Company-Id', companyId);
    expect(tpls.status).toBe(200);
    const tuitionTpl = tpls.body.items.find((t: { docType: string }) => t.docType === 'TUITION_RECEIPT');
    expect(tuitionTpl).toBeTruthy();
    const doc = await ownerPost('/documents/documents', { templateId: tuitionTpl.id, paidAmount: 50, items: [{ name: 'Course fee', quantity: 1, unit_price: 50 }] });
    expect(doc.status).toBe(403);
    expect(doc.body.error).toMatch(/Education/);

    // Modules the plan does include still work (validation error, not a module lock)
    expect((await ownerPost('/commerce/products')).status).not.toBe(403);
  });

  it('lets an admin grant one module to one workspace, and revoke it again', async () => {
    const grant = await moduleAction('social_commerce', 'GRANT');
    expect(grant.status).toBe(200);
    expect(grant.body.module.enabled).toBe(true);
    expect(grant.body.module.source).toBe('ADMIN_GRANT');
    expect((await ownerPost('/commerce/social/posts')).status).not.toBe(403);

    const revoke = await moduleAction('social_commerce', 'REVOKE');
    expect(revoke.status).toBe(200);
    expect(revoke.body.module.enabled).toBe(false);
    expect((await ownerPost('/commerce/social/posts')).status).toBe(403);

    expect((await moduleAction('not_a_module', 'GRANT')).status).toBe(404);
  });

  it('requires the Public Data API module for API keys and for API reads', async () => {
    // SME Growth allows API connections but does not include the Public Data API module
    expect((await setPlan('sme_growth')).status).toBe(200);
    expect((await ownerPost('/ai-studio/api-keys', { name: 'Blocked key', scopes: ['read'] })).status).toBe(403);

    expect((await moduleAction('api_integration', 'GRANT')).status).toBe(200);
    const key = await ownerPost('/ai-studio/api-keys', { name: 'Granted key', scopes: ['read'] });
    expect(key.status).toBe(201);
    const secret = key.body.secret as string;

    // With the module: passes the entitlement check (unknown table -> 404, not 403)
    const ok = await request(app).get(`/api/v1/public/data/${companySlug}/no_such_table`).set('X-API-Key', secret);
    expect(ok.status).toBe(404);

    // Revoked module: even read-only API access is refused
    expect((await moduleAction('api_integration', 'REVOKE')).status).toBe(200);
    const blocked = await request(app).get(`/api/v1/public/data/${companySlug}/no_such_table`).set('X-API-Key', secret);
    expect(blocked.status).toBe(403);
  });

  it('gives payroll runs and social posts their own limits, falling back to the old shared ones', () => {
    const legacy = resolveEntitlements({ entitlements: { maxEtlRunsPerMonth: 60, maxDocumentsPerMonth: 200 } });
    expect(legacy.maxPayrollRunsPerMonth).toBe(60);
    expect(legacy.maxSocialPostsPerMonth).toBe(200);

    const priced = resolveEntitlements(
      { entitlements: { maxEtlRunsPerMonth: 60, maxPayrollRunsPerMonth: 4, maxSocialPostsPerMonth: 30 } },
      { maxSocialPostsPerMonth: 90 },
    );
    expect(priced.maxPayrollRunsPerMonth).toBe(4);
    expect(priced.maxSocialPostsPerMonth).toBe(90);
  });
});
