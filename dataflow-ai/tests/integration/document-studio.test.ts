import { describe, it, expect, beforeAll } from 'vitest';
import { createApp } from '../../apps/api/src/app';
import request from 'supertest';

const app = createApp();

describe('Nexora Document Studio', () => {
  let cookie = '';
  let csrf = '';
  let companyId = '';
  let invoiceTplId = '';
  let receiptTplId = '';
  let invoiceDocId = '';

  beforeAll(async () => {
    const email = `docstudio_${Date.now()}@test.local`;
    const reg = await request(app)
      .post('/api/v1/auth/register')
      .send({ name: 'Doc Studio Tester', email, password: 'TestPassword123!' });
    const rawCookies = reg.headers['set-cookie'];
    cookie = Array.isArray(rawCookies) ? rawCookies.map((c: string) => c.split(';')[0]).join('; ') : String(rawCookies ?? '');
    csrf = (reg.headers['x-csrf-token'] as string) ?? cookie.match(/df_csrf=([^;]+)/)?.[1] ?? '';

    const comp = await request(app)
      .post('/api/v1/companies')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .send({ name: 'Doc Studio SME Co', industry: 'Retail', baseCurrency: 'USD' });
    companyId = comp.body.company?.id ?? '';
  });

  it('loads overview, seeds system presets, and lists templates', async () => {
    const ov = await request(app).get('/api/v1/documents/overview').set('Cookie', cookie).set('X-Company-Id', companyId);
    expect(ov.status).toBe(200);
    expect(ov.body.metrics.totalTemplates).toBeGreaterThanOrEqual(5);

    const tpls = await request(app).get('/api/v1/documents/templates').set('Cookie', cookie).set('X-Company-Id', companyId);
    expect(tpls.status).toBe(200);
    invoiceTplId = tpls.body.items.find((t: { docType: string }) => t.docType === 'INVOICE')?.id;
    receiptTplId = tpls.body.items.find((t: { docType: string }) => t.docType === 'POS_RECEIPT')?.id;
    expect(invoiceTplId).toBeTruthy();
    expect(receiptTplId).toBeTruthy();
  });

  it('blocks unpaid POS receipt and issues concurrent invoices with unique numbers', async () => {
    const badRcp = await request(app)
      .post('/api/v1/documents/documents')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .set('X-Company-Id', companyId)
      .send({ templateId: receiptTplId, paidAmount: 0, items: [{ name: 'Coffee', quantity: 1, unit_price: 5 }] });
    expect(badRcp.status).toBe(400);

    // Concurrency test: 3 parallel invoice creations
    const results = await Promise.all(
      [1, 2, 3].map((n) =>
        request(app)
          .post('/api/v1/documents/documents')
          .set('Cookie', cookie)
          .set('X-CSRF-Token', csrf)
          .set('X-Company-Id', companyId)
          .send({
            templateId: invoiceTplId,
            issueImmediately: true,
            counterpartyName: `Concurrency Client ${n}`,
            taxRatePct: 10,
            items: [{ name: 'Service Package', quantity: 2, unit_price: 100 }],
          }),
      ),
    );
    for (const r of results) expect(r.status).toBe(201);
    const numbers = new Set(results.map((r) => r.body.document.documentNumber));
    expect(numbers.size).toBe(3);
    invoiceDocId = results[0].body.document.id;
  });

  it('records payment, auto-generates receipt, exports PDF, and voids safely', async () => {
    const pay = await request(app)
      .post(`/api/v1/documents/documents/${invoiceDocId}/record-payment`)
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .set('X-Company-Id', companyId)
      .send({ amount: 220, paymentMethod: 'Bakong KHQR', generateReceipt: true });
    expect(pay.status).toBe(200);
    expect(pay.body.document.paymentStatus).toBe('PAID');
    expect(pay.body.generatedReceiptId).toBeTruthy();

    const pdf = await request(app)
      .get(`/api/v1/documents/documents/${invoiceDocId}/pdf`)
      .set('Cookie', cookie)
      .set('X-Company-Id', companyId);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect(pdf.body.subarray(0, 5).toString('utf8')).toBe('%PDF-');

    const voided = await request(app)
      .post(`/api/v1/documents/documents/${invoiceDocId}/void`)
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .set('X-Company-Id', companyId)
      .send({ reason: 'Integration test cleanup' });
    expect(voided.status).toBe(200);
    expect(voided.body.document.status).toBe('VOIDED');
  });

  it('creates automation rule and prevents duplicate generation via idempotency', async () => {
    const rule = await request(app)
      .post('/api/v1/documents/automations')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .set('X-Company-Id', companyId)
      .send({ name: 'Test Auto Rule', triggerEvent: 'STUDENT_REG_APPROVED', templateId: invoiceTplId });
    expect(rule.status).toBe(201);

    const srcId = `student-${Date.now()}`;
    const fire1 = await request(app)
      .post('/api/v1/documents/automations/test-fire')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .set('X-Company-Id', companyId)
      .send({ triggerEvent: 'STUDENT_REG_APPROVED', sourceId: srcId });
    expect(fire1.status).toBe(200);
    expect(fire1.body.createdIds.length).toBeGreaterThanOrEqual(1);

    // Repeat same event+sourceId -> idempotency prevents duplicate
    const fire2 = await request(app)
      .post('/api/v1/documents/automations/test-fire')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .set('X-Company-Id', companyId)
      .send({ triggerEvent: 'STUDENT_REG_APPROVED', sourceId: srcId });
    expect(fire2.status).toBe(200);
    expect(fire2.body.createdIds.length).toBe(0);

    await request(app)
      .delete(`/api/v1/documents/automations/${rule.body.rule.id}`)
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .set('X-Company-Id', companyId);
  });
});
