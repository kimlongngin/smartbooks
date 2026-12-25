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
interface Person {
  agent: Agent;
  csrf: string;
  userId: string;
}

/**
 * Sales discounts: line and whole-order discounts (% or $), reasons, show/hide on invoice,
 * seller/lead limits with approval, "Give discount" on unpaid orders, pay link and accounts follow.
 */
describe('Sales discounts', () => {
  const stamp = Date.now();
  let companyId = '';
  let owner: Person;
  let seller: Person;
  let lead: Person;
  let fullControl: Person;

  const call = (p: Person, method: 'get' | 'post' | 'put', path: string, body?: unknown) => {
    const r = p.agent[method](`/api/v1${path}`).set('X-Company-Id', companyId);
    return method === 'get' ? r : r.set('X-CSRF-Token', p.csrf).send((body ?? {}) as object);
  };

  async function staff(tag: string, modules: Record<string, string>): Promise<Person> {
    const email = `disc-${tag}-${stamp}@nexora.test`;
    const created = await call(owner, 'post', `/companies/${companyId}/members`, {
      name: `Disc ${tag}`,
      email,
      password: 'Password123!',
      role: 'MEMBER',
      modulePermissions: { modules },
    });
    expect(created.status).toBe(201);
    const agent = request.agent(app);
    const login = await agent.post('/api/v1/auth/login').send({ email, password: 'Password123!' });
    expect(login.status).toBe(200);
    return { agent, csrf: csrfFrom(login.headers), userId: created.body.member.user.id };
  }

  const newOrder = (p: Person, extra: Record<string, unknown> = {}, items?: unknown[]) =>
    call(p, 'post', '/commerce/orders', {
      customerName: 'Sokha',
      channel: 'FACEBOOK',
      taxRatePct: 10,
      confirmImmediately: true,
      generateInvoice: true,
      items: items ?? [{ productName: 'Silk scarf', quantity: 2, unitPrice: 50 }],
      ...extra,
    });

  beforeAll(async () => {
    const agent = request.agent(app);
    const reg = await agent
      .post('/api/v1/auth/register')
      .send({ email: `disc-owner-${stamp}@nexora.test`, password: 'Password123!', name: 'Disc Owner', skipDefaultCompany: true });
    expect(reg.status).toBe(201);
    owner = { agent, csrf: csrfFrom(reg.headers), userId: reg.body.user.id };
    const c = await agent.post('/api/v1/companies').set('X-CSRF-Token', owner.csrf).send({ name: `Discount Shop ${stamp}`, baseCurrency: 'USD' });
    expect(c.status).toBe(201);
    companyId = c.body.company.id;

    seller = await staff('seller', { sales_commerce: 'WRITE' });
    lead = await staff('lead', { sales_commerce: 'WRITE' });
    fullControl = await staff('full', { sales_commerce: 'APPROVE' });
    const team = await call(owner, 'post', '/sales/teams', { name: 'Online team', routingMode: 'ROUND_ROBIN' });
    expect(team.status).toBe(201);
    const m = await call(owner, 'put', `/sales/teams/${team.body.team.id}/members`, {
      members: [
        { userId: seller.userId, role: 'SELLER' },
        { userId: lead.userId, role: 'LEAD' },
      ],
    });
    expect(m.status).toBe(200);
  });

  it('applies line and whole-order discounts in % or $, needs a reason, and shows them on the invoice', async () => {
    // 2 × $50 = $100, line −10% = $90, order −$5 = $85, VAT 10% = $8.50, total $93.50
    const noReason = await newOrder(owner, { discountType: 'AMOUNT', discountValue: 5 }, [{ productName: 'Silk scarf', quantity: 2, unitPrice: 50, discountType: 'PERCENT', discountValue: 10 }]);
    expect(noReason.status).toBe(400);
    const o = await newOrder(owner, { discountType: 'AMOUNT', discountValue: 5, discountReason: 'LOYAL_CUSTOMER' }, [
      { productName: 'Silk scarf', quantity: 2, unitPrice: 50, discountType: 'PERCENT', discountValue: 10 },
    ]);
    expect(o.status).toBe(201);
    const order = o.body.order;
    expect(order.items[0].discountAmount).toBe(10);
    expect(order.items[0].lineTotal).toBe(90);
    expect(order.subtotal).toBe(90);
    expect(order.discountAmount).toBe(5);
    expect(order.taxAmount).toBe(8.5);
    expect(order.grandTotal).toBe(93.5);

    const doc = await prisma.generatedDocument.findUniqueOrThrow({ where: { id: order.invoiceDocumentId } });
    expect(doc.subtotal).toBe(100); // full price
    expect(doc.discountAmount).toBe(15); // $10 line + $5 order
    expect(doc.totalAmount).toBe(93.5);
    const snap = doc.snapshotData as { invoice: { discount_label: string; hide_discount: boolean }; items: { name: string; total: number }[] };
    expect(snap.invoice.discount_label).toContain('Loyal customer');
    expect(snap.invoice.hide_discount).toBe(false);
    expect(snap.items[0].name).toContain('10%');
    const pdf = await call(owner, 'get', `/documents/documents/${doc.id}/pdf`);
    expect(pdf.status).toBe(200);

    // Over 100% or more than the price is refused
    expect((await newOrder(owner, { discountReason: 'OTHER' }, [{ productName: 'X', quantity: 1, unitPrice: 10, discountType: 'PERCENT', discountValue: 120 }])).status).toBe(400);
    expect((await newOrder(owner, { discountReason: 'OTHER' }, [{ productName: 'X', quantity: 1, unitPrice: 10, discountType: 'AMOUNT', discountValue: 11 }])).status).toBe(400);
  });

  it('lets sellers give up to 10% and team leads up to 20% alone; Full Control has no limit', async () => {
    const pol = await call(seller, 'get', '/commerce/discount-policy');
    expect(pol.body.myLimitPct).toBe(10);
    expect((await call(lead, 'get', '/commerce/discount-policy')).body.myLimitPct).toBe(20);
    expect((await call(fullControl, 'get', '/commerce/discount-policy')).body.myLimitPct).toBe(100);

    const pct = (v: number) => ({ discountType: 'PERCENT', discountValue: v, discountReason: 'CUSTOMER_BARGAINED' });
    expect((await newOrder(seller, pct(10))).status).toBe(201);
    const tooMuch = await newOrder(seller, pct(15));
    expect(tooMuch.status).toBe(403);
    expect(tooMuch.body.error).toMatch(/up to 10%/);
    expect((await newOrder(lead, pct(20))).status).toBe(201);
    expect((await newOrder(lead, pct(25))).status).toBe(403);
    expect((await newOrder(fullControl, pct(60))).status).toBe(201);

    // The owner changes the rules; sellers can't
    expect((await call(seller, 'put', '/commerce/discount-policy', { sellerMaxPct: 50, leadMaxPct: 60, requireReason: true, showDiscountByDefault: true })).status).toBe(403);
    expect((await call(owner, 'put', '/commerce/discount-policy', { sellerMaxPct: 15, leadMaxPct: 25, requireReason: true, showDiscountByDefault: true })).status).toBe(200);
    expect((await newOrder(seller, pct(15))).status).toBe(201);
    await call(owner, 'put', '/commerce/discount-policy', { sellerMaxPct: 10, leadMaxPct: 20, requireReason: true, showDiscountByDefault: true });
  });

  it('"Give discount" on an unpaid order: within the limit now, above it waits for approval; the pay link follows', async () => {
    const o = await newOrder(seller);
    expect(o.status).toBe(201);
    const id = o.body.order.id;
    expect(o.body.order.grandTotal).toBe(110); // $100 + 10% VAT
    const link = await call(seller, 'post', `/sales/orders/${id}/payment-link`);
    const token = link.body.token;

    // 5% now
    const give = await call(seller, 'post', `/commerce/orders/${id}/discount`, { order: { type: 'PERCENT', value: 5 }, reason: 'CUSTOMER_BARGAINED' });
    expect(give.status).toBe(200);
    expect(give.body.pending).toBe(false);
    expect(give.body.order.grandTotal).toBe(104.5);
    const pay = await request(app).get(`/api/v1/public/pay/${token}`);
    expect(pay.body.order.balance).toBe(104.5);
    expect(pay.body.order.discountAmount).toBe(5);

    // 25%: above the seller's 10% and the lead's 20% → request
    const ask = await call(seller, 'post', `/commerce/orders/${id}/discount`, { order: { type: 'PERCENT', value: 25 }, reason: 'BULK_ORDER', note: 'Buying 20 more next week' });
    expect(ask.status).toBe(202);
    expect(ask.body.pending).toBe(true);
    expect((await call(seller, 'get', `/commerce/orders`)).status).toBe(200);
    expect((await request(app).get(`/api/v1/public/pay/${token}`)).body.order.balance).toBe(104.5); // unchanged until approved

    const leadView = await call(lead, 'get', '/commerce/discount-requests');
    const reqRow = leadView.body.items.find((r: { id: string }) => r.id === id);
    expect(reqRow.canDecide).toBe(false); // 25% > 20%
    expect((await call(lead, 'post', `/commerce/orders/${id}/discount/decide`, { decision: 'APPROVE' })).status).toBe(403);
    expect((await call(seller, 'post', `/commerce/orders/${id}/discount/decide`, { decision: 'APPROVE' })).status).toBe(403);

    const ownerView = await call(owner, 'get', '/commerce/discount-requests');
    expect(ownerView.body.items.find((r: { id: string }) => r.id === id).canDecide).toBe(true);
    const ok = await call(owner, 'post', `/commerce/orders/${id}/discount/decide`, { decision: 'APPROVE' });
    expect(ok.status).toBe(200);
    expect(ok.body.order.grandTotal).toBe(82.5); // $75 + VAT
    expect(ok.body.order.discountApprovedByName).toBe('Disc Owner');
    expect(ok.body.order.discountRequestStatus).toBe('APPROVED');
    expect((await request(app).get(`/api/v1/public/pay/${token}`)).body.order.balance).toBe(82.5);

    // The invoice follows
    const doc = await prisma.generatedDocument.findUniqueOrThrow({ where: { id: ok.body.order.invoiceDocumentId } });
    expect(doc.totalAmount).toBe(82.5);
    expect(doc.discountAmount).toBe(25);
  });

  it('books a discount given after the invoice as a balanced adjusting entry (Sales, VAT, Receivable)', async () => {
    const o = await newOrder(owner);
    const id = o.body.order.id;
    const posted = await prisma.journalEntry.findUnique({ where: { companyId_idempotencyKey: { companyId, idempotencyKey: `acct:sales-order:${id}` } } });
    expect(posted).toBeTruthy();
    const give = await call(owner, 'post', `/commerce/orders/${id}/discount`, { order: { type: 'AMOUNT', value: 20 }, reason: 'DAMAGED_ITEM' });
    expect(give.status).toBe(200);
    const adj = await prisma.journalEntry.findFirst({
      where: { companyId, sourceType: 'SALES_DISCOUNT', sourceId: id },
      include: { lines: { include: { account: true } } },
    });
    expect(adj).toBeTruthy();
    const byCode = (code: string) => adj!.lines.find((l) => l.account.code === code)!;
    expect(Number(byCode('4100').debit)).toBe(20);
    expect(Number(byCode('2200').debit)).toBe(2);
    expect(Number(byCode('1200').credit)).toBe(22);
  });

  it('hides the discount (net prices only) when asked, and refuses discounts on paid orders or below what was paid', async () => {
    const o = await newOrder(owner, { discountType: 'PERCENT', discountValue: 10, discountReason: 'PROMOTION', showDiscount: false }, [
      { productName: 'Bag', quantity: 1, unitPrice: 60 },
      { productName: 'Hat', quantity: 2, unitPrice: 20 },
    ]);
    expect(o.status).toBe(201);
    const doc = await prisma.generatedDocument.findUniqueOrThrow({ where: { id: o.body.order.invoiceDocumentId } });
    const snap = doc.snapshotData as { invoice: { hide_discount: boolean }; items: { name: string; total: number }[] };
    expect(snap.invoice.hide_discount).toBe(true);
    expect(snap.items.map((i) => i.total)).toEqual([54, 36]); // 10% spread over the lines
    expect(snap.items.every((i) => !i.name.includes('Discount'))).toBe(true);
    expect(doc.subtotal).toBe(90);
    const link = await call(owner, 'post', `/sales/orders/${o.body.order.id}/payment-link`);
    const pub = await request(app).get(`/api/v1/public/pay/${link.body.token}`);
    expect(pub.body.order.discountAmount).toBe(0);
    expect(pub.body.order.subtotal).toBe(90);

    // Part-paid $80 of $99: a discount taking the total below $80 is refused; paid in full: no discount
    const id = o.body.order.id;
    expect((await call(owner, 'post', `/commerce/orders/${id}/payments`, { amount: 80, method: 'CASH' })).status).toBe(201);
    expect((await call(owner, 'post', `/commerce/orders/${id}/discount`, { order: { type: 'PERCENT', value: 30 }, reason: 'OTHER' })).status).toBe(409);
    expect((await call(owner, 'post', `/commerce/orders/${id}/payments`, { amount: 19, method: 'CASH' })).status).toBe(201);
    expect((await call(owner, 'post', `/commerce/orders/${id}/discount`, { order: { type: 'PERCENT', value: 1 }, reason: 'OTHER' })).status).toBe(409);
  });
});
