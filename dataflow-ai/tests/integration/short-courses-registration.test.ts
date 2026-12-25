import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';

// The Claude call is mocked: tests never reach (or pay for) the real API.
vi.mock('../../apps/api/src/lib/courseAi', async (orig) => {
  const real = await orig<typeof import('../../apps/api/src/lib/courseAi')>();
  return {
    ...real,
    generateCourseDescription: vi.fn(async () => ({
      html: '<h3>What you will learn</h3><ul><li>Pivot tables</li></ul><script>alert(1)</script>',
      htmlKm: '<p>វគ្គសិក្សា Excel</p>',
      source: 'claude' as const,
      model: 'claude-opus-5-5',
    })),
  };
});

import { createApp } from '../../apps/api/src/app';
import { prisma } from '../../apps/api/src/lib/core';
import { config } from '../../apps/api/src/config';
import { sanitizeRichText, toSafeHtml } from '../../apps/api/src/lib/richText';

const app = createApp();
const csrfFrom = (headers: Record<string, unknown>) => {
  const rc = headers['set-cookie'];
  const cs = Array.isArray(rc) ? rc.map((c: string) => c.split(';')[0]).join('; ') : String(rc ?? '');
  return (headers['x-csrf-token'] as string) ?? cs.match(/df_csrf=([^;]+)/)?.[1] ?? '';
};
type Agent = ReturnType<typeof request.agent>;

/** Rich-text descriptions, AI drafts, accept-first registrations, and the student's invoice & receipts. */
describe('Short courses: description, online registration, accept, invoice', () => {
  const stamp = Date.now();
  let owner: { agent: Agent; csrf: string };
  let companyId = '';
  let courseId = '';
  let slug = '';
  const savedKey = config.anthropicApiKey;

  const call = (method: 'get' | 'post' | 'patch', path: string, body?: unknown) => {
    const r = owner.agent[method](`/api/v1${path}`).set('X-Company-Id', companyId);
    return method === 'get' ? r : r.set('X-CSRF-Token', owner.csrf).send((body ?? {}) as object);
  };

  beforeAll(async () => {
    const agent = request.agent(app);
    const reg = await agent.post('/api/v1/auth/register').send({ email: `edu2-${stamp}@nexora.test`, password: 'Password123!', name: 'Edu2 Owner', skipDefaultCompany: true });
    owner = { agent, csrf: csrfFrom(reg.headers) };
    const c = await agent.post('/api/v1/companies').set('X-CSRF-Token', owner.csrf).send({ name: `Edu2 Co ${stamp}`, baseCurrency: 'USD' });
    companyId = c.body.company.id;
  });
  afterAll(() => {
    config.anthropicApiKey = savedKey;
  });

  it('keeps only safe formatting in rich-text descriptions; older plain text still shows', async () => {
    expect(sanitizeRichText('<p onclick="x()">Hi <img src=x onerror=alert(1)><a href="javascript:alert(1)">x</a><script>bad()</script></p>')).toBe('<p>Hi <a target="_blank" rel="noopener noreferrer nofollow">x</a></p>');
    expect(sanitizeRichText('<p></p>')).toBeNull();
    expect(toSafeHtml('Line one\nLine two\n\nNew <para>')).toBe('<p>Line one<br>Line two</p><p>New &lt;para&gt;</p>');

    const c = await call('post', '/education/courses', {
      title: 'Excel for Business',
      description: '<h2>Overview</h2><p>Learn <strong>Excel</strong> <a href="https://example.com">here</a>.</p><script>steal()</script><iframe src="https://evil.example"></iframe>',
    });
    expect(c.status).toBe(201);
    courseId = c.body.course.id;
    expect(c.body.course.description).toBe('<h2>Overview</h2><p>Learn <strong>Excel</strong> <a href="https://example.com" target="_blank" rel="noopener noreferrer nofollow">here</a>.</p>');
  });

  it('"Write with AI": a template without an AI key; with a key it needs AI Services and counts toward the AI limit', async () => {
    config.anthropicApiKey = '';
    const t = await call('post', '/education/ai/course-description', { title: 'Excel for Business', outcomes: ['Pivot tables', 'Charts'], audience: 'Shop owners', language: 'both' });
    expect(t.status).toBe(200);
    expect(t.body.source).toBe('template');
    expect(t.body.html).toContain('<li>Pivot tables</li>');
    expect(t.body.htmlKm).toContain('អ្វីដែលអ្នកនឹងរៀន');

    config.anthropicApiKey = 'sk-ant-test-not-real';
    const before = await prisma.usageCounter.findFirst({ where: { companyId }, orderBy: { periodKey: 'desc' } });
    const ai = await call('post', '/education/ai/course-description', { title: 'Excel for Business', language: 'both' });
    expect(ai.status).toBe(200);
    expect(ai.body.source).toBe('claude');
    const after = await prisma.usageCounter.findFirst({ where: { companyId }, orderBy: { periodKey: 'desc' } });
    expect((after?.aiRequestsCount ?? 0) - (before?.aiRequestsCount ?? 0)).toBe(1);

    // Plan without AI Services: AI writing is refused with a clear message
    await prisma.workspaceModuleEntitlement.updateMany({ where: { companyId, moduleCode: 'ai_services' }, data: { status: 'EXPIRED' } });
    const admin = request.agent(app);
    const adminEmail = `edu2-admin-${stamp}@nexora.test`;
    const areg = await admin.post('/api/v1/auth/register').send({ email: adminEmail, password: 'Password123!', name: 'Edu2 Admin', skipDefaultCompany: true });
    const role = await prisma.role.findUniqueOrThrow({ where: { name: 'ADMIN' } });
    await prisma.user.update({ where: { email: adminEmail }, data: { roleId: role.id } });
    expect((await admin.patch(`/api/v1/admin/subscriptions/${companyId}/entitlements`).set('X-CSRF-Token', csrfFrom(areg.headers)).send({ planCode: 'starter' })).status).toBe(200);
    // Starter has no Education either: give this school Education (but not AI Services)
    expect((await admin.post(`/api/v1/admin/subscriptions/${companyId}/modules/education`).set('X-CSRF-Token', csrfFrom(areg.headers)).send({ action: 'GRANT', reason: 'test' })).status).toBe(200);
    const denied = await call('post', '/education/ai/course-description', { title: 'Excel for Business' });
    expect(denied.status).toBe(403);
    expect(denied.body.error).toMatch(/AI Services/);
    config.anthropicApiKey = '';
  });

  it('accept-first classes: online registrations wait; accepting issues the invoice; students can then pay and download it', async () => {
    const k = await call('post', `/education/courses/${courseId}/classes`, { name: 'July 2026', price: 120, capacity: 2, requireApproval: true });
    expect(k.status).toBe(201);
    slug = k.body.class.slug;
    const page = await request(app).get(`/api/v1/public/education/classes/${slug}`);
    expect(page.body.class.requireApproval).toBe(true);
    expect(page.body.course.descriptionHtml).toContain('<strong>Excel</strong>');
    expect(page.body.course.descriptionHtml).not.toContain('script');

    const r = await request(app).post(`/api/v1/public/education/classes/${slug}/register`).send({ fullName: 'Kanha Sok', phone: '011 222 333' });
    expect(r.status).toBe(201);
    expect(r.body.status).toBe('PENDING_APPROVAL');
    expect(r.body.payPath).toMatch(/^\/course-pay\//); // the student keeps their own page link
    const token = r.body.payPath.split('/').pop();

    const waiting = await request(app).get(`/api/v1/public/education/pay/${token}`);
    expect(waiting.body.notice).toMatch(/will check your registration/);
    expect(waiting.body.payment.mode).toBe('NONE');
    expect(waiting.body.documents.invoice).toBe(false);
    expect((await request(app).get(`/api/v1/public/education/pay/${token}/invoice.pdf`)).status).toBe(404);
    expect((await request(app).post(`/api/v1/public/education/pay/${token}/claim`).field('payerName', 'Kanha')).status).toBe(409);

    const roster = await call('get', `/education/classes/${k.body.class.id}`);
    const kanha = roster.body.enrollments.find((e: { trainee: { fullName: string } }) => e.trainee.fullName === 'Kanha Sok');
    expect(kanha.status).toBe('PENDING_APPROVAL');
    expect(kanha.registrationDocumentId).toBeNull();
    expect(roster.body.seatsTaken).toBe(1); // a waiting registration holds its seat
    expect((await call('post', `/education/enrollments/${kanha.id}/payments`, { amount: 10, method: 'CASH' })).status).toBe(409);

    expect((await call('post', `/education/enrollments/${kanha.id}/accept`)).status).toBe(200);
    const accepted = await request(app).get(`/api/v1/public/education/pay/${token}`);
    expect(accepted.body.notice).toBeNull();
    expect(accepted.body.order.amountNow).toBe(120);
    expect(accepted.body.documents.invoice).toBe(true);
    const inv = await request(app).get(`/api/v1/public/education/pay/${token}/invoice.pdf`);
    expect(inv.status).toBe(200);
    expect(inv.headers['content-type']).toBe('application/pdf');

    const pay = await call('post', `/education/enrollments/${kanha.id}/payments`, { amount: 120, method: 'KHQR', reference: 'ABA-55' });
    expect(pay.status).toBe(201);
    const paid = await request(app).get(`/api/v1/public/education/pay/${token}`);
    expect(paid.body.documents.receipts).toHaveLength(1);
    const rcp = await request(app).get(`/api/v1/public/education/pay/${token}/receipts/${paid.body.documents.receipts[0].id}.pdf`);
    expect(rcp.status).toBe(200);
    expect((await request(app).get(`/api/v1/public/education/pay/${token}/receipts/00000000-0000-0000-0000-000000000000.pdf`)).status).toBe(404);

    // Registrations & receipts tab: both documents are listed and linked to the class
    const docs = await call('get', '/education/documents');
    expect(docs.status).toBe(200);
    const mine = docs.body.items.filter((d: { studentName: string }) => d.studentName === 'Kanha Sok');
    expect(mine.map((d: { docType: string }) => d.docType).sort()).toEqual(['SCHOOL_REGISTRATION', 'TUITION_RECEIPT']);
    expect(mine.every((d: { classId: string; course: string }) => d.classId === k.body.class.id && d.course === 'Excel for Business — July 2026')).toBe(true);
  });

  it('not accepting a registration tells the student why on their page', async () => {
    const r = await request(app).post(`/api/v1/public/education/classes/${slug}/register`).send({ fullName: 'Dara Nhem', phone: '012 999 000' });
    const token = r.body.payPath.split('/').pop();
    const e = await prisma.courseEnrollment.findUniqueOrThrow({ where: { paymentLinkToken: token } });
    expect((await call('post', `/education/enrollments/${e.id}/reject`, { reason: 'Please join the beginner class first' })).status).toBe(200);
    const page = await request(app).get(`/api/v1/public/education/pay/${token}`);
    expect(page.body.notice).toBe('This registration was not accepted: Please join the beginner class first');
    expect(page.body.payment.mode).toBe('NONE');
  });
});
