import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { prisma } from '../../apps/api/src/lib/core';
import { salesInvoicePayQr } from '../../apps/api/src/routes/documentStudio';

const app = createApp();

const csrfFrom = (headers: Record<string, unknown>) => {
  const rc = headers['set-cookie'];
  const cs = Array.isArray(rc) ? rc.map((c: string) => c.split(';')[0]).join('; ') : String(rc ?? '');
  return (headers['x-csrf-token'] as string) ?? cs.match(/df_csrf=([^;]+)/)?.[1] ?? '';
};

// Tiny valid files (checked by their first bytes, not their names)
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001000000010806000000', 'hex');
const PDF = Buffer.from('%PDF-1.4\n%fake receipt\n');

type Agent = ReturnType<typeof request.agent>;

/** Pay links: customers attach proof of payment; invoices carry a "Scan to pay" QR. */
describe('Pay links: proof of payment and Scan-to-pay on invoices', () => {
  const stamp = Date.now();
  let owner: { agent: Agent; csrf: string };
  let companyId = '';

  const call = (method: 'get' | 'post', path: string, body?: unknown) => {
    const r = owner.agent[method](`/api/v1${path}`).set('X-Company-Id', companyId);
    return method === 'get' ? r : r.set('X-CSRF-Token', owner.csrf).send((body ?? {}) as object);
  };
  const newOrder = async (unitPrice = 40) => {
    const o = await call('post', '/commerce/orders', { customerName: 'Sophea', channel: 'FACEBOOK', taxRatePct: 0, items: [{ productName: 'Silk dress', quantity: 1, unitPrice }] });
    expect(o.status).toBe(201);
    const link = await call('post', `/sales/orders/${o.body.order.id}/payment-link`);
    return { order: o.body.order, token: link.body.token as string };
  };

  beforeAll(async () => {
    const agent = request.agent(app);
    const reg = await agent.post('/api/v1/auth/register').send({ email: `pay-owner-${stamp}@nexora.test`, password: 'Password123!', name: 'Pay Owner', skipDefaultCompany: true });
    expect(reg.status).toBe(201);
    owner = { agent, csrf: csrfFrom(reg.headers) };
    const c = await agent.post('/api/v1/companies').set('X-CSRF-Token', owner.csrf).send({ name: `Pay Shop ${stamp}`, baseCurrency: 'USD' });
    companyId = c.body.company.id;
  });

  it('lets the customer attach a screenshot or PDF when they say "I\'ve paid", and only shop staff can open it', async () => {
    const { order, token } = await newOrder();
    const claim = await request(app)
      .post(`/api/v1/public/pay/${token}/claim`)
      .field('payerName', 'Sophea')
      .field('reference', 'ABA-998877')
      .attach('proof', PNG, { filename: 'aba-transfer.png', contentType: 'image/png' });
    expect(claim.status).toBe(200);
    expect(claim.body.proofAttached).toBe(true);
    // A second file (PDF) can be added afterwards
    expect((await request(app).post(`/api/v1/public/pay/${token}/claim`).attach('proof', PDF, { filename: 'receipt.pdf', contentType: 'application/pdf' })).status).toBe(200);

    const pub = await request(app).get(`/api/v1/public/pay/${token}`);
    expect(pub.body.order.proofsReceived).toBe(2);
    expect(JSON.stringify(pub.body)).not.toContain('stored'); // no file locations leak to the public page

    const list = await call('get', `/sales/orders/${order.id}/payment-proofs`);
    expect(list.status).toBe(200);
    expect(list.body.items).toHaveLength(2);
    const png = list.body.items.find((p: { mimeType: string }) => p.mimeType === 'image/png');
    expect(png.payerName).toBe('Sophea');
    expect(png.reference).toBe('ABA-998877');
    const file = await call('get', `/sales/payment-proofs/${png.id}/file`);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('image/png');
    expect(Buffer.compare(file.body as Buffer, PNG)).toBe(0);
    // Works with ?companyId= too (how the browser shows the image)
    expect((await owner.agent.get(`/api/v1/sales/payment-proofs/${png.id}/file?companyId=${companyId}`)).status).toBe(200);

    // Not public, and not visible to another shop
    expect((await request(app).get(`/api/v1/sales/payment-proofs/${png.id}/file`)).status).toBe(401);
    const other = request.agent(app);
    const reg = await other.post('/api/v1/auth/register').send({ email: `pay-other-${stamp}@nexora.test`, password: 'Password123!', name: 'Other Shop', skipDefaultCompany: true });
    const oc = await other.post('/api/v1/companies').set('X-CSRF-Token', csrfFrom(reg.headers)).send({ name: `Other Shop ${stamp}`, baseCurrency: 'USD' });
    expect((await other.get(`/api/v1/sales/payment-proofs/${png.id}/file`).set('X-Company-Id', oc.body.company.id)).status).toBe(404);
    expect((await other.get(`/api/v1/sales/orders/${order.id}/payment-proofs`).set('X-Company-Id', oc.body.company.id)).status).toBe(404);
  });

  it('accepts only real images/PDFs up to 5 MB, at most 5 per order, and not once the order is paid', async () => {
    const { order, token } = await newOrder();
    const send = (buf: Buffer, name: string, type: string) => request(app).post(`/api/v1/public/pay/${token}/claim`).attach('proof', buf, { filename: name, contentType: type });
    expect((await send(Buffer.from('<script>alert(1)</script>'), 'proof.png', 'image/png')).status).toBe(415); // name says PNG, bytes don't
    expect((await send(Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]), 'big.png', 'image/png')).status).toBe(413);
    for (let i = 0; i < 5; i += 1) expect((await send(PNG, `p${i}.png`, 'image/png')).status).toBe(200);
    expect((await send(PNG, 'p6.png', 'image/png')).status).toBe(429);

    expect((await call('post', `/commerce/orders/${order.id}/payments`, { amount: 40, method: 'KHQR' })).status).toBe(201);
    expect((await send(PNG, 'late.png', 'image/png')).status).toBe(409);
  });

  it('puts a "Scan to pay" QR on unpaid sales invoices: pay link, shop QR image, or exact-amount KHQR', async () => {
    const { order, token } = await newOrder(25);
    const doc = await prisma.generatedDocument.findUniqueOrThrow({ where: { id: order.invoiceDocumentId } });

    // No payment method set up: the QR opens the pay page
    const link = await salesInvoicePayQr(doc);
    expect(link?.qrText).toMatch(new RegExp(`/pay/${token}$`));
    expect(link?.lines.join(' ')).toContain('$25.00');

    // Shop has a Bakong ID: a KHQR with the amount due, and the pay link printed as well
    await prisma.companyPaymentMethod.create({
      data: { companyId, methodType: 'BAKONG_KHQR', providerName: 'ABA Bank', accountDisplayName: 'Pay Shop', bakongAccountId: 'payshop@aclb', currency: 'USD', isActive: true },
    });
    const khqr = await salesInvoicePayQr(doc);
    expect(khqr?.qrText).toMatch(/^000201/); // EMVCo / KHQR payload
    expect(khqr?.qrText).toContain('payshop@aclb');
    expect(khqr?.qrText).toContain('5405' + '25.00'); // tag 54 = exact amount
    expect(khqr?.lines.join(' ')).toContain(`/pay/${token}`);

    // Part-paid: the QR asks for what is still owed
    expect((await call('post', `/commerce/orders/${order.id}/payments`, { amount: 10, method: 'CASH' })).status).toBe(201);
    expect((await salesInvoicePayQr(doc))?.qrText).toContain('5405' + '15.00');

    const pdf = await call('get', `/documents/documents/${doc.id}/pdf`);
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');

    // Paid in full: no pay QR any more
    expect((await call('post', `/commerce/orders/${order.id}/payments`, { amount: 15, method: 'CASH' })).status).toBe(201);
    expect(await salesInvoicePayQr(doc)).toBeNull();
  });
});
