import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { prisma } from '../../apps/api/src/lib/core';
import { checkinCode, CHECKIN_SLOT_MS } from '../../apps/api/src/lib/educationEngine';

const app = createApp();
const csrfFrom = (headers: Record<string, unknown>) => {
  const rc = headers['set-cookie'];
  const cs = Array.isArray(rc) ? rc.map((c: string) => c.split(';')[0]).join('; ') : String(rc ?? '');
  return (headers['x-csrf-token'] as string) ?? cs.match(/df_csrf=([^;]+)/)?.[1] ?? '';
};
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
type Agent = ReturnType<typeof request.agent>;
const DAY = 86_400_000;
const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * Short courses: courses run as classes; students register by link (waitlist when full), pay in installments
 * by pay link with proof, check in by rotating QR, get a certificate with a verify QR; Telegram alerts; reports.
 */
describe('Short courses', () => {
  const stamp = Date.now();
  let owner: { agent: Agent; csrf: string };
  let companyId = '';
  let courseId = '';
  let classId = '';
  let slug = '';
  const telegram: { path: string; body: { chat_id: string; text: string } }[] = [];
  let tgServer: Server;

  const call = (method: 'get' | 'post' | 'patch' | 'put', path: string, body?: unknown, who = owner) => {
    const r = who.agent[method](`/api/v1${path}`).set('X-Company-Id', companyId);
    return method === 'get' ? r : r.set('X-CSRF-Token', who.csrf).send((body ?? {}) as object);
  };
  const register = (body: Record<string, unknown>) => request(app).post(`/api/v1/public/education/classes/${slug}/register`).send(body);

  beforeAll(async () => {
    // A fake Telegram API that records what the school would receive
    tgServer = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        telegram.push({ path: req.url ?? '', body: JSON.parse(raw || '{}') });
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ ok: true, result: {} }));
      });
    });
    await new Promise<void>((r) => tgServer.listen(0, '127.0.0.1', r));
    process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${(tgServer.address() as AddressInfo).port}`;

    const agent = request.agent(app);
    const reg = await agent.post('/api/v1/auth/register').send({ email: `edu-owner-${stamp}@nexora.test`, password: 'Password123!', name: 'Edu Owner', skipDefaultCompany: true });
    owner = { agent, csrf: csrfFrom(reg.headers) };
    const c = await agent.post('/api/v1/companies').set('X-CSRF-Token', owner.csrf).send({ name: `Edu Co ${stamp}`, baseCurrency: 'USD' });
    companyId = c.body.company.id;
    await prisma.workspaceSubscription.update({ where: { companyId }, data: { customEntitlements: { maxMembers: 50 } } });
  });

  afterAll(() => {
    delete process.env.TELEGRAM_API_BASE;
    tgServer?.close();
  });

  it('lets the school set its own name, logo details and Telegram group', async () => {
    const s = await call('put', '/education/settings', {
      schoolName: 'Angkor Digital Academy',
      schoolNameKm: 'បណ្ឌិត្យសភាឌីជីថលអង្គរ',
      schoolPhone: '012 345 678',
      telegramBotToken: '123456789:AAFakeTokenForTestsOnly_abcdefghij',
      telegramChatId: '-1001234567890',
    });
    expect(s.status).toBe(200);
    expect(s.body.school.name).toBe('Angkor Digital Academy');
    expect((await call('put', '/education/settings', { telegramBotToken: 'not-a-token' })).status).toBe(400);
    const got = await call('get', '/education/settings');
    expect(got.body.settings.telegramConnected).toBe(true);
    expect(JSON.stringify(got.body)).not.toContain('AAFakeToken'); // the token is never sent back
    expect((await call('post', '/education/settings/telegram-test')).status).toBe(200);
    expect(telegram.at(-1)?.path).toBe('/bot123456789:AAFakeTokenForTestsOnly_abcdefghij/sendMessage');
    expect(telegram.at(-1)?.body.chat_id).toBe('-1001234567890');
  });

  it('creates a course and a class (intake) with seats, early-bird price and installments', async () => {
    const c = await call('post', '/education/courses', { title: 'Excel & Power BI', titleKm: 'Excel និង Power BI', description: '6 weeks, hands-on.', category: 'Data' });
    expect(c.status).toBe(201);
    courseId = c.body.course.id;
    expect(
      (
        await call('post', `/education/courses/${courseId}/classes`, {
          name: 'Bad plan',
          price: 100,
          installmentPlan: [
            { label: 'Deposit', pct: 50, dueDate: null },
            { label: 'Rest', pct: 40, dueDate: isoDate(Date.now() + 20 * DAY) },
          ],
        })
      ).status,
    ).toBe(400); // must add up to 100%
    const k = await call('post', `/education/courses/${courseId}/classes`, {
      name: 'June 2026 evening',
      price: 200,
      earlyBirdPrice: 160,
      earlyBirdUntil: isoDate(Date.now() + 5 * DAY),
      capacity: 2,
      schedule: 'Mon–Wed 6–8 PM',
      teacherName: 'Sokha',
      startDate: isoDate(Date.now()),
      installmentPlan: [
        { label: 'Deposit', pct: 50, dueDate: null },
        { label: 'Second payment', pct: 50, dueDate: isoDate(Date.now() + 21 * DAY) },
      ],
    });
    expect(k.status).toBe(201);
    classId = k.body.class.id;
    slug = k.body.class.slug;
    expect(k.body.publicPath).toBe(`/course/${slug}`);
  });

  it('public registration: course page, installments, duplicates, under-18 guardian, waitlist when full, Telegram alerts', async () => {
    const page = await request(app).get(`/api/v1/public/education/classes/${slug}`);
    expect(page.status).toBe(200);
    expect(page.body.school.name).toBe('Angkor Digital Academy');
    expect(page.body.class.priceNow).toBe(160);
    expect(page.body.class.earlyBird).toBe(true);
    expect(page.body.class.seatsLeft).toBe(2);
    expect(page.body.class.installmentPlan).toHaveLength(2);

    expect((await register({ fullName: 'Bot', phone: '012000000', website: 'spam.example' })).status).toBe(400); // honeypot
    expect((await register({ fullName: 'Young Dara', phone: '012111222', isMinor: true })).status).toBe(400); // guardian needed

    const a = await register({ fullName: 'Dara Chan', phone: '012 111 222', telegram: '@darachan', gender: 'MALE', experienceLevel: 'BEGINNER', experience: 'Uses Excel for simple lists', payPlan: 'INSTALLMENTS' });
    expect(a.status).toBe(201);
    expect(a.body.status).toBe('PENDING_PAYMENT');
    expect(a.body.payPath).toMatch(/^\/course-pay\//);
    const again = await register({ fullName: 'Dara Chan', phone: '+855 12 111 222' });
    expect(again.status).toBe(200);
    expect(again.body.alreadyRegistered).toBe(true);
    expect(again.body.payPath).toBe(a.body.payPath);

    const b = await register({ fullName: 'Bopha Lim', phone: '098765432', gender: 'FEMALE', isMinor: true, guardianName: 'Lim Sok', guardianPhone: '097000111' });
    expect(b.body.status).toBe('PENDING_PAYMENT');
    const c = await register({ fullName: 'Vanna Keo', phone: '077123456' });
    expect(c.body.status).toBe('WAITLIST');
    // Waitlisted students still get their own page to check their status (nothing to pay there yet)
    expect(c.body.payPath).toMatch(/^\/course-pay\//);
    const waitPage = await request(app).get(`/api/v1/public/education${c.body.payPath.replace('/course-pay', '/pay')}`);
    expect(waitPage.body.notice).toMatch(/waitlist/);
    expect(waitPage.body.payment.mode).toBe('NONE');

    const alerts = telegram.map((t) => t.body.text).join('\n---\n');
    expect(alerts).toContain('New registration');
    expect(alerts).toContain('Dara Chan');
    expect(alerts).toContain('Beginner — Uses Excel for simple lists');
    expect(alerts).toContain('Waitlist');
  });

  it('pay link shows the installment due now; staff record the deposit → enrolled, receipt and accounts', async () => {
    const roster = await call('get', `/education/classes/${classId}`);
    const dara = roster.body.enrollments.find((e: { trainee: { fullName: string } }) => e.trainee.fullName === 'Dara Chan');
    expect(dara.total).toBe(160);
    expect(dara.installments.map((i: { amount: number }) => i.amount)).toEqual([80, 80]);
    expect(dara.amountDueNow).toBe(80);
    expect(dara.experienceLevel).toBe('BEGINNER');

    const token = dara.payPath.split('/').pop();
    const pay = await request(app).get(`/api/v1/public/education/pay/${token}`);
    expect(pay.status).toBe(200);
    expect(pay.body.order.amountNow).toBe(80);
    expect(pay.body.installments).toHaveLength(2);
    expect(pay.body.merchant.name).toBe('Angkor Digital Academy');

    // The registration form was issued and posted to the accounts
    const doc = await prisma.generatedDocument.findUniqueOrThrow({ where: { id: dara.registrationDocumentId } });
    expect(doc.docType).toBe('SCHOOL_REGISTRATION');
    expect((doc.snapshotData as { company: { name: string } }).company.name).toBe('Angkor Digital Academy');
    expect(await prisma.journalEntry.findUnique({ where: { companyId_idempotencyKey: { companyId, idempotencyKey: `acct:tuition:${doc.id}` } } })).toBeTruthy();

    // Proof of payment from the student, then staff record the deposit
    const claim = await request(app).post(`/api/v1/public/education/pay/${token}/claim`).field('payerName', 'Dara').attach('proof', PNG, { filename: 'aba.png', contentType: 'image/png' });
    expect(claim.status).toBe(200);
    await expect.poll(() => telegram.map((t) => t.body.text).join('\n')).toContain('Student says they paid'); // sent in the background
    const proofs = await call('get', `/education/enrollments/${dara.id}/payment-proofs`);
    expect(proofs.body.items).toHaveLength(1);
    expect((await call('get', `/education/payment-proofs/${proofs.body.items[0].id}/file`)).headers['content-type']).toBe('image/png');

    expect((await call('post', `/education/enrollments/${dara.id}/payments`, { amount: 200, method: 'KHQR' })).status).toBe(400); // more than owed
    const p = await call('post', `/education/enrollments/${dara.id}/payments`, { amount: 80, method: 'KHQR', reference: 'ABA-1' });
    expect(p.status).toBe(201);
    expect(p.body.paymentStatus).toBe('PARTIAL');
    expect(p.body.payment.receiptDocumentId).toBeTruthy();
    const rcp = await prisma.generatedDocument.findUniqueOrThrow({ where: { id: p.body.payment.receiptDocumentId } });
    expect(rcp.docType).toBe('TUITION_RECEIPT');
    expect(rcp.title).toContain('Deposit');
    expect(await prisma.journalEntry.findUnique({ where: { companyId_idempotencyKey: { companyId, idempotencyKey: `acct:enroll-pay:${p.body.payment.id}` } } })).toBeTruthy();

    const after = await request(app).get(`/api/v1/public/education/pay/${token}`);
    expect(after.body.order.status).toBe('ENROLLED');
    expect(after.body.order.amountNow).toBe(80); // next installment (not due yet, can pay early)
    expect(after.body.installments[0].status).toBe('PAID');
  });

  it('discounts rescale the installments and adjust the accounts; cancelling frees a seat for the waitlist', async () => {
    const roster = await call('get', `/education/classes/${classId}`);
    const bopha = roster.body.enrollments.find((e: { trainee: { fullName: string } }) => e.trainee.fullName === 'Bopha Lim');
    const vanna = roster.body.enrollments.find((e: { trainee: { fullName: string } }) => e.trainee.fullName === 'Vanna Keo');

    expect((await call('post', `/education/enrollments/${bopha.id}/discount`, { type: 'PERCENT', value: 25 })).status).toBe(400); // reason needed
    const d = await call('post', `/education/enrollments/${bopha.id}/discount`, { type: 'PERCENT', value: 25, reason: 'Sibling discount' });
    expect(d.status).toBe(200);
    expect(d.body.enrollment.total).toBe(120);
    const adj = await prisma.journalEntry.findFirst({ where: { companyId, sourceType: 'TUITION_DISCOUNT', sourceId: bopha.id }, include: { lines: { include: { account: true } } } });
    expect(Number(adj!.lines.find((l) => l.account.code === '1200')!.credit)).toBe(40);

    expect((await call('post', `/education/enrollments/${vanna.id}/promote`)).status).toBe(409); // still full
    expect((await call('post', `/education/enrollments/${bopha.id}/cancel`, { reason: 'Changed her mind' })).status).toBe(200);
    const voided = await prisma.generatedDocument.findUniqueOrThrow({ where: { id: bopha.registrationDocumentId } });
    expect(voided.status).toBe('VOIDED');
    expect((await call('post', `/education/enrollments/${vanna.id}/promote`)).status).toBe(200);
    const v = await prisma.courseEnrollment.findUniqueOrThrow({ where: { id: vanna.id } });
    expect(v.status).toBe('PENDING_PAYMENT');
    expect(v.registrationDocumentId).toBeTruthy();
  });

  it('QR check-in: the code changes every 30 s, students confirm with their phone; staff can mark too', async () => {
    const now = Date.now();
    const s = await call('post', `/education/classes/${classId}/sessions`, {
      sessions: [
        { startsAt: new Date(now - 10 * 60_000).toISOString(), title: 'Week 1' },
        { startsAt: new Date(now + 7 * DAY).toISOString(), title: 'Week 2' },
      ],
    });
    expect(s.status).toBe(201);
    const sessions = await prisma.courseSession.findMany({ where: { classId }, orderBy: { seq: 'asc' } });
    const screen = await call('get', `/education/sessions/${sessions[0].id}/checkin`);
    expect(screen.body.windowOpen).toBe(true);
    expect(screen.body.qrDataUrl).toMatch(/^data:image\/png/);
    const code = new URL(screen.body.url).searchParams.get('c')!;

    const checkin = (body: Record<string, unknown>, id = sessions[0].id) => request(app).post(`/api/v1/public/education/checkin/${id}`).send(body);
    const stale = checkinCode(sessions[0].checkinSecret, Math.floor(now / CHECKIN_SLOT_MS) - 10);
    expect((await checkin({ code: stale, phone: '012111222' })).status).toBe(410);
    expect((await checkin({ code, phone: '099999999' })).status).toBe(404);
    const ok = await checkin({ code, phone: '012 111 222' });
    expect(ok.status).toBe(200);
    expect(ok.body.name).toBe('Dara Chan');
    expect(ok.body.status).toBe('PRESENT');
    expect((await checkin({ code, phone: '012111222' })).body.alreadyCheckedIn).toBe(true);
    // Next week's session isn't open yet
    expect((await checkin({ code, phone: '012111222' }, sessions[1].id)).status).toBe(409);

    const vanna = await prisma.courseEnrollment.findFirstOrThrow({ where: { classId, trainee: { fullName: 'Vanna Keo' } } });
    expect((await call('post', `/education/sessions/${sessions[0].id}/attendance`, { enrollmentId: vanna.id, status: 'LATE' })).status).toBe(200);
    const roster = await call('get', `/education/classes/${classId}`);
    expect(roster.body.attendance).toEqual({ totalSessions: 2, held: 1 });
    expect(roster.body.enrollments.find((e: { id: string }) => e.id === vanna.id).attendancePct).toBe(100);
  });

  it('certificates: only when paid and attended enough; QR verify page and PDF', async () => {
    const dara = await prisma.courseEnrollment.findFirstOrThrow({ where: { classId, trainee: { fullName: 'Dara Chan' } } });
    const elig = await call('get', `/education/enrollments/${dara.id}/certificate/eligibility`);
    expect(elig.body.eligible).toBe(false);
    expect(elig.body.reasons.join(' ')).toMatch(/not fully paid/);
    expect((await call('post', `/education/enrollments/${dara.id}/certificate`)).status).toBe(409);

    expect((await call('post', `/education/enrollments/${dara.id}/payments`, { amount: 80, method: 'CASH' })).status).toBe(201);
    const cert = await call('post', `/education/enrollments/${dara.id}/certificate`);
    expect([cert.status, cert.body.error]).toEqual([200, undefined]);
    expect(cert.body.enrollment.status).toBe('COMPLETED');
    expect(cert.body.enrollment.certificateNo).toMatch(/^CERT-/);
    const token = cert.body.verifyUrl.split('/').pop();

    const verify = await request(app).get(`/api/v1/public/education/certificates/${token}`);
    expect(verify.body).toMatchObject({ valid: true, student: 'Dara Chan', course: 'Excel & Power BI', school: { name: 'Angkor Digital Academy' } });
    const pdf = await request(app).get(`/api/v1/public/education/certificates/${token}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect((await request(app).get('/api/v1/public/education/certificates/not-a-real-certificate-token')).status).toBe(404);
  });

  it('reports: fill rate, link visits → registrations, money and attendance per class', async () => {
    const r = await call('get', '/education/reports');
    expect(r.status).toBe(200);
    const row = r.body.classes.find((c: { classId: string }) => c.classId === classId);
    expect(row).toMatchObject({ capacity: 2, seatsTaken: 2, fillPct: 100, cancelled: 1, publicRegistrations: 3, completed: 1 });
    expect(row.pageViews).toBeGreaterThanOrEqual(1);
    expect(row.conversionPct).toBeGreaterThan(0);
    expect(row.collected).toBe(160);
    expect(r.body.courses[0].course).toBe('Excel & Power BI');
  });

  it('staff given only Short Courses can run them (and open their registration PDFs); others cannot', async () => {
    const mk = async (tag: string, modules: Record<string, string>) => {
      const email = `edu-${tag}-${stamp}@nexora.test`;
      expect((await call('post', `/companies/${companyId}/members`, { name: tag, email, password: 'Password123!', role: 'MEMBER', modulePermissions: { modules } })).status).toBe(201);
      const agent = request.agent(app);
      const login = await agent.post('/api/v1/auth/login').send({ email, password: 'Password123!' });
      return { agent, csrf: csrfFrom(login.headers) };
    };
    const teacher = await mk('teacher', { education: 'WRITE' });
    const seller = await mk('seller', { sales_commerce: 'WRITE' });
    expect((await call('get', `/education/classes/${classId}`, undefined, teacher)).status).toBe(200);
    expect((await call('get', `/education/classes/${classId}`, undefined, seller)).status).toBe(403);
    const dara = await prisma.courseEnrollment.findFirstOrThrow({ where: { classId, trainee: { fullName: 'Dara Chan' } } });
    expect((await call('get', `/documents/documents/${dara.registrationDocumentId}/pdf`, undefined, teacher)).status).toBe(200);
    expect((await call('get', `/documents/documents/${dara.registrationDocumentId}`, undefined, seller)).status).toBe(404);
    const list = await call('get', '/documents/documents?docTypes=SCHOOL_REGISTRATION,TUITION_RECEIPT,INVOICE', undefined, teacher);
    expect(list.body.items.every((d: { docType: string }) => ['SCHOOL_REGISTRATION', 'TUITION_RECEIPT'].includes(d.docType))).toBe(true);
    expect((await call('put', '/education/settings', { schoolName: 'Hijack' }, teacher)).status).toBe(403); // settings: owners/admins
  });
});
