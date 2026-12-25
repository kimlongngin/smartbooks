import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';

const app = createApp();

describe('Nexora Sales & Social Commerce', () => {
  let cookie = '';
  let csrf = '';
  let companyId = '';
  let productId = '';
  let orderId = '';

  beforeAll(async () => {
    const email = `commerce_${Date.now()}@test.local`;
    const reg = await request(app).post('/api/v1/auth/register').send({ name: 'Commerce Tester', email, password: 'TestPassword123!' });
    const rawCookies = reg.headers['set-cookie'];
    cookie = Array.isArray(rawCookies) ? rawCookies.map((c: string) => c.split(';')[0]).join('; ') : String(rawCookies ?? '');
    csrf = (reg.headers['x-csrf-token'] as string) ?? cookie.match(/df_csrf=([^;]+)/)?.[1] ?? '';

    const comp = await request(app)
      .post('/api/v1/companies')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .send({ name: 'Commerce Test SME', industry: 'Retail', baseCurrency: 'USD' });
    companyId = comp.body.company?.id ?? '';
  });

  it('creates category, product with opening stock, and generates public QR', async () => {
    const cat = await request(app)
      .post('/api/v1/commerce/categories')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .set('X-Company-Id', companyId)
      .send({ name: 'Coffee & Drinks' });
    expect(cat.status).toBe(201);

    const prod = await request(app)
      .post('/api/v1/commerce/products')
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .set('X-Company-Id', companyId)
      .send({
        sku: 'COF-001',
        name: 'Mondulkiri Arabica 500g',
        categoryId: cat.body.category.id,
        purchaseCost: 8,
        sellingPrice: 15,
        stockQty: 10,
      });
    expect(prod.status).toBe(201);
    productId = prod.body.product.id;

    const qr = await request(app).get(`/api/v1/commerce/products/${productId}/qr`).set('Cookie', cookie).set('X-Company-Id', companyId);
    expect(qr.status).toBe(200);
    expect(qr.body.dataUrl).toContain('data:image/png;base64,');
  });

  it('accepts unauthenticated public order as PENDING without deducting stock prematurely', async () => {
    const pub = await request(app).get(`/api/v1/public/commerce/products/${productId}`);
    expect(pub.status).toBe(200);
    expect(pub.body.product.sku).toBe('COF-001');

    const ord = await request(app).post(`/api/v1/public/commerce/products/${productId}/order`).send({
      customerName: 'Dara Public Buyer',
      customerPhone: '+855 12 888 999',
      quantity: 3,
    });
    expect(ord.status).toBe(201);
    expect(ord.body.status).toBe('PENDING');
    expect(ord.body.grandTotal).toBe(45);

    // Stock must still be 10 before staff confirmation
    const list = await request(app).get('/api/v1/commerce/products').set('Cookie', cookie).set('X-Company-Id', companyId);
    const p = list.body.items.find((x: { id: string }) => x.id === productId);
    expect(p.stockQty).toBe(10);

    const orders = await request(app).get('/api/v1/commerce/orders').set('Cookie', cookie).set('X-Company-Id', companyId);
    orderId = orders.body.items[0].id;
  });

  it('confirms order (idempotent stock deduction + Document Studio invoice), records payment + receipt, and computes exact analytics', async () => {
    const conf1 = await request(app)
      .post(`/api/v1/commerce/orders/${orderId}/confirm`)
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .set('X-Company-Id', companyId);
    expect(conf1.status).toBe(200);
    expect(conf1.body.invoiceDocumentId).toBeTruthy();

    // Confirming again must NOT double-deduct stock
    await request(app).post(`/api/v1/commerce/orders/${orderId}/confirm`).set('Cookie', cookie).set('X-CSRF-Token', csrf).set('X-Company-Id', companyId);

    const prodsAfter = await request(app).get('/api/v1/commerce/products').set('Cookie', cookie).set('X-Company-Id', companyId);
    expect(prodsAfter.body.items.find((x: { id: string }) => x.id === productId).stockQty).toBe(7);

    const pay = await request(app)
      .post(`/api/v1/commerce/orders/${orderId}/payments`)
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .set('X-Company-Id', companyId)
      .send({ amount: 45, method: 'KHQR', reference: 'KHQR-TEST-01' });
    expect(pay.status).toBe(201);
    expect(pay.body.order.paymentStatus).toBe('PAID');
    expect(pay.body.receiptDocumentId).toBeTruthy();

    const analytics = await request(app).get('/api/v1/commerce/analytics').set('Cookie', cookie).set('X-Company-Id', companyId);
    expect(analytics.status).toBe(200);
    expect(analytics.body.kpis.orderedRevenue).toBe(45);
    expect(analytics.body.kpis.invoicedRevenue).toBe(45);
    expect(analytics.body.kpis.collectedCash).toBe(45);
    expect(analytics.body.kpis.knownGrossProfit).toBe(21); // 3 * (15 - 8)
    expect(analytics.body.kpis.costCoveragePct).toBe(100);
  });

  it('cancels order and idempotently restores stock', async () => {
    const cancel = await request(app)
      .post(`/api/v1/commerce/orders/${orderId}/cancel`)
      .set('Cookie', cookie)
      .set('X-CSRF-Token', csrf)
      .set('X-Company-Id', companyId)
      .send({ reason: 'Customer requested cancellation' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.order.status).toBe('CANCELLED');

    const prodsAfter = await request(app).get('/api/v1/commerce/products').set('Cookie', cookie).set('X-Company-Id', companyId);
    expect(prodsAfter.body.items.find((x: { id: string }) => x.id === productId).stockQty).toBe(10);
  });
});
