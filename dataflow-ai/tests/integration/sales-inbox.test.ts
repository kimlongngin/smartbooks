import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { prisma } from '../../apps/api/src/lib/core';

const app = createApp();
const stamp = Date.now();

const csrfFrom = (headers: Record<string, unknown>) => {
  const rc = headers['set-cookie'];
  const cs = Array.isArray(rc) ? rc.map((c: string) => c.split(';')[0]).join('; ') : String(rc ?? '');
  return (headers['x-csrf-token'] as string) ?? cs.match(/df_csrf=([^;]+)/)?.[1] ?? '';
};

type Agent = ReturnType<typeof request.agent>;
interface User {
  agent: Agent;
  csrf: string;
  id: string;
  name: string;
}

async function register(label: string): Promise<User> {
  const agent = request.agent(app);
  const name = `Inbox ${label}`;
  const reg = await agent.post('/api/v1/auth/register').send({ email: `inbox-${label.toLowerCase()}-${stamp}@nexora.test`, password: 'Password123!', name });
  expect(reg.status).toBe(201);
  return { agent, csrf: csrfFrom(reg.headers), id: reg.body.user.id, name };
}

describe('Sales teams, unified inbox routing and order payment links', () => {
  let owner: User;
  let sellerA: User;
  let sellerB: User;
  let companyId = '';
  let teamId = '';
  let productId = '';

  const call = (u: User, method: 'get' | 'post' | 'patch' | 'put', path: string, body?: object) => {
    const r = u.agent[method](`/api/v1${path}`).set('X-Company-Id', companyId);
    return method === 'get' ? r : r.set('X-CSRF-Token', u.csrf).send(body ?? {});
  };
  const comment = (author: string, extra: Record<string, unknown> = {}) =>
    call(owner, 'post', '/commerce/social/comments', { platform: 'FACEBOOK', authorName: author, message: 'How much? I want to buy', ...extra });
  const inbox = async (u: User, query = '') => (await call(u, 'get', `/sales/inbox${query}`)).body;

  beforeAll(async () => {
    owner = await register('Owner');
    sellerA = await register('SellerA');
    sellerB = await register('SellerB');
    const c = await owner.agent.post('/api/v1/companies').set('X-CSRF-Token', owner.csrf).send({ name: `Inbox Shop ${stamp}`, baseCurrency: 'USD' });
    expect(c.status).toBe(201);
    companyId = c.body.company.id;
    await prisma.companyMember.createMany({
      data: [
        // Sellers get the "Seller" access the admin assigns (Members see nothing until given access)
        { companyId, userId: sellerA.id, role: 'MEMBER', modulePermissions: { modules: { sales_commerce: 'WRITE', social_commerce: 'WRITE' } } },
        { companyId, userId: sellerB.id, role: 'MEMBER', modulePermissions: { modules: { sales_commerce: 'WRITE', social_commerce: 'WRITE' } } },
      ],
    });
    const p = await call(owner, 'post', '/commerce/products', { name: 'Iced Latte', sku: `LAT-${stamp}`, sellingPrice: 2.5, currency: 'USD', trackInventory: false, status: 'PUBLISHED' });
    expect(p.status).toBe(201);
    productId = p.body.product.id;
  });

  it('only company admins manage teams; members must belong to the company', async () => {
    expect((await call(sellerA, 'post', '/sales/teams', { name: 'Rogue team' })).status).toBe(403);
    const t = await call(owner, 'post', '/sales/teams', { name: 'Facebook team', routingMode: 'ROUND_ROBIN', channels: ['FACEBOOK_COMMENT', 'FACEBOOK_MESSENGER'] });
    expect(t.status).toBe(201);
    teamId = t.body.team.id;
    expect((await call(owner, 'post', '/sales/teams', { name: 'Facebook team' })).status).toBe(409);

    const outsider = await register('Outsider');
    expect((await call(owner, 'put', `/sales/teams/${teamId}/members`, { members: [{ userId: outsider.id, role: 'SELLER' }] })).status).toBe(400);
    const m = await call(owner, 'put', `/sales/teams/${teamId}/members`, {
      members: [
        { userId: sellerA.id, role: 'SELLER' },
        { userId: sellerB.id, role: 'SELLER' },
        { userId: owner.id, role: 'MANAGER' },
      ],
    });
    expect(m.status).toBe(200);
    expect(m.body.team.members).toHaveLength(3);
  });

  it('round-robins new leads between sellers (managers are not in the rotation)', async () => {
    const owners: string[] = [];
    for (const author of ['Dara', 'Srey', 'Vuthy', 'Bopha']) {
      const r = await comment(`${author} ${stamp}`);
      expect(r.status).toBe(201);
      expect(r.body.conversation.assignmentReason).toBe('ROUND_ROBIN');
      owners.push(r.body.conversation.assignedUserId);
    }
    expect(owners.filter((o) => o === sellerA.id)).toHaveLength(2);
    expect(owners.filter((o) => o === sellerB.id)).toHaveLength(2);
    expect(owners).not.toContain(owner.id);
    expect(owners[0]).not.toBe(owners[1]);
  });

  it('keeps a returning customer with the same seller across channels (sticky owner by phone)', async () => {
    const first = await comment(`Channa ${stamp}`, { authorPhone: '012 345 678' });
    const ownerId = first.body.conversation.assignedUserId;
    const dm = await call(owner, 'post', '/commerce/social/messages', {
      channel: 'FACEBOOK_MESSENGER',
      customerName: 'Channa L.',
      customerPhone: '+855 12 345 678',
      body: 'Hi, still available?',
    });
    expect(dm.status).toBe(201);
    expect(dm.body.conversation.assignedUserId).toBe(ownerId);
    expect(dm.body.conversation.assignmentReason).toBe('STICKY');
    expect(dm.body.conversation.id).not.toBe(first.body.conversation.id);
  });

  it('sellers only see their own and unassigned leads; only leads/admins reassign', async () => {
    const a = await inbox(sellerA, '?status=all');
    expect(a.items.length).toBeGreaterThan(0);
    expect(a.items.every((c: { assignedUserId: string | null }) => c.assignedUserId === sellerA.id || c.assignedUserId === null)).toBe(true);
    const all = await inbox(owner, '?status=all');
    expect(all.me.seesEverything).toBe(true);
    expect(all.items.length).toBeGreaterThan(a.items.length);

    const bLead = all.items.find((c: { assignedUserId: string }) => c.assignedUserId === sellerB.id);
    expect((await call(sellerA, 'post', `/sales/inbox/${bLead.id}/claim`)).status).toBe(404); // not visible to A
    const aLead = a.items.find((c: { assignedUserId: string }) => c.assignedUserId === sellerA.id);
    expect((await call(sellerA, 'post', `/sales/inbox/${aLead.id}/assign`, { userId: sellerB.id })).status).toBe(403);
    const moved = await call(owner, 'post', `/sales/inbox/${aLead.id}/assign`, { userId: sellerB.id });
    expect(moved.status).toBe(200);
    expect(moved.body.conversation.assignedUserId).toBe(sellerB.id);
    expect(moved.body.conversation.assignmentReason).toBe('MANUAL');
  });

  it('leaves leads from channels no team handles unassigned, and the first claim wins', async () => {
    const ig = await call(owner, 'post', '/commerce/social/comments', { platform: 'INSTAGRAM', authorName: `Rithy ${stamp}`, message: 'price?' });
    const conv = ig.body.conversation;
    expect(conv.assignedUserId).toBeNull();
    expect(conv.teamId).toBeNull();
    expect((await inbox(sellerA, '?view=unassigned')).items.some((c: { id: string }) => c.id === conv.id)).toBe(true);

    const [ra, rb] = await Promise.all([call(sellerA, 'post', `/sales/inbox/${conv.id}/claim`), call(sellerB, 'post', `/sales/inbox/${conv.id}/claim`)]);
    const winners = [ra, rb].filter((r) => r.status === 200);
    expect(winners).toHaveLength(1);
    expect([409, 404]).toContain([ra, rb].find((r) => r.status !== 200)!.status);
    expect(winners[0].body.conversation.assignmentReason).toBe('CLAIM');
  });

  it('routes to the least busy seller when the team uses LEAST_BUSY', async () => {
    expect((await call(owner, 'patch', `/sales/teams/${teamId}`, { routingMode: 'LEAST_BUSY' })).status).toBe(200);
    const loads = (await call(owner, 'get', '/sales/teams')).body.openLoadByUser as Record<string, number>;
    const la = loads[sellerA.id] ?? 0;
    const lb = loads[sellerB.id] ?? 0;
    const expected = lb < la ? sellerB.id : sellerA.id; // ties go to the earliest member (A)
    const r = await comment(`Kosal ${stamp}`);
    expect(r.body.conversation.assignmentReason).toBe('LEAST_BUSY');
    expect(r.body.conversation.assignedUserId).toBe(expected);
  });

  it('credits the order to the lead owner and marks the conversation won; customer replies reopen WAITING', async () => {
    const c = await comment(`Sokha ${stamp}`);
    const conv = c.body.conversation;
    const conv2 = await call(owner, 'post', `/sales/inbox/${conv.id}/status`, { status: 'WAITING' });
    expect(conv2.status).toBe(200);
    const again = await comment(`Sokha ${stamp}`, { message: 'ok send me the link' });
    expect(again.body.conversation.id).toBe(conv.id);
    expect(again.body.conversation.status).toBe('NEW');

    const conv3 = await call(owner, 'post', `/commerce/social/comments/${c.body.comment.id}/convert-order`, { productId, quantity: 2 });
    expect(conv3.status).toBe(201);
    const order = await prisma.salesOrder.findUniqueOrThrow({ where: { id: conv3.body.orderId } });
    expect(order.sellerId).toBe(conv.assignedUserId);
    expect(order.sellerId).not.toBe(owner.id);
    const after = await prisma.salesConversation.findUniqueOrThrow({ where: { id: conv.id } });
    expect(after.status).toBe('WON');
    expect(after.linkedOrderId).toBe(order.id);
    expect((await call(owner, 'post', `/sales/inbox/${conv.id}/status`, { status: 'LOST' })).status).toBe(409);
  });

  it('creates a stable payment link with an exact-amount KHQR to the merchant’s own Bakong ID', async () => {
    const pm = await call(owner, 'post', '/company-settings/payment-methods', {
      providerName: 'ACLEDA',
      accountDisplayName: 'Inbox Shop',
      bakongAccountId: 'inboxshop@aclb',
      currency: 'USD',
      isDefaultForInvoices: true,
    });
    expect(pm.status).toBe(201);
    expect((await call(owner, 'post', '/company-settings/payment-methods', { providerName: 'X', accountDisplayName: 'Bad', bakongAccountId: 'not an id' })).status).toBe(400);

    const order = await prisma.salesOrder.findFirstOrThrow({ where: { companyId }, orderBy: { createdAt: 'desc' } });
    const l1 = await call(sellerA, 'post', `/sales/orders/${order.id}/payment-link`);
    const l2 = await call(owner, 'post', `/sales/orders/${order.id}/payment-link`);
    expect(l1.status).toBe(200);
    expect(l2.body.token).toBe(l1.body.token);

    const pub = await request(app).get(`/api/v1/public/pay/${l1.body.token}`);
    expect(pub.status).toBe(200);
    expect(pub.body.order.balance).toBeCloseTo(order.grandTotal - order.paidAmount, 2);
    expect(pub.body.payment.mode).toBe('DYNAMIC_KHQR');
    expect(pub.body.payment.khqrPayload).toContain('inboxshop@aclb');
    expect(pub.body.payment.khqrPayload).toContain(order.grandTotal.toFixed(2));
    expect(pub.body.payment.qrDataUrl).toMatch(/^data:image\/png;base64,/);
    expect(JSON.stringify(pub.body)).not.toContain(order.companyId);

    expect((await request(app).post(`/api/v1/public/pay/${l1.body.token}/claim`).send({ payerName: 'Sokha', reference: 'ABA-123' })).status).toBe(200);
    const claimed = await prisma.salesOrder.findUniqueOrThrow({ where: { id: order.id } });
    expect(claimed.paymentClaimedAt).not.toBeNull();
    expect(claimed.paymentClaimNote).toContain('ABA-123');
    expect((await request(app).get('/api/v1/public/pay/not-a-real-token-xxxxxxxx')).status).toBe(404);
  });

  it('backfills threads recorded before the inbox existed, without assigning them', async () => {
    const c2 = await owner.agent.post('/api/v1/companies').set('X-CSRF-Token', owner.csrf).send({ name: `Inbox Legacy ${stamp}`, baseCurrency: 'USD' });
    const legacyId = c2.body.company.id;
    await prisma.socialMessage.create({
      data: { companyId: legacyId, channel: 'TELEGRAM', threadKey: 'telegram:old-customer', customerName: 'Old Customer', direction: 'INBOUND', body: 'Hello from before', status: 'OPEN' },
    });
    const r = await owner.agent.get('/api/v1/sales/inbox').set('X-Company-Id', legacyId);
    expect(r.status).toBe(200);
    expect(r.body.items).toHaveLength(1);
    expect(r.body.items[0].channel).toBe('TELEGRAM');
    expect(r.body.items[0].assignedUserId).toBeNull();
    const detail = await owner.agent.get(`/api/v1/sales/inbox/${r.body.items[0].id}`).set('X-Company-Id', legacyId);
    expect(detail.body.timeline.map((t: { text: string }) => t.text)).toEqual(['Hello from before']);
  });
});
