import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createApp } from '../../apps/api/src/app';
import { prisma } from '../../apps/api/src/lib/core';
import { config } from '../../apps/api/src/config';
import { sweepExpiredHolds } from '../../apps/api/src/lib/webChat';

/**
 * Public web chat link: a visitor chats with the AI agent without an account, and can only buy pay-first:
 * the agent offers, the customer confirms with name and phone, the order is PENDING with its items held, payment
 * confirms it (stock issued), and an unpaid order is cancelled when the hold ends. Limits and privacy are checked.
 */
const app = createApp();
const stamp = Date.now();

const csrfFrom = (headers: Record<string, unknown>) => {
  const rc = headers['set-cookie'];
  const cs = Array.isArray(rc) ? rc.map((c: string) => c.split(';')[0]).join('; ') : String(rc ?? '');
  return (headers['x-csrf-token'] as string) ?? cs.match(/df_csrf=([^;]+)/)?.[1] ?? '';
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 10000) {
  const end = Date.now() + ms;
  let v = await fn();
  while (!ok(v) && Date.now() < end) {
    await wait(100);
    v = await fn();
  }
  return v;
}

interface Msg {
  role: string;
  content: string;
}
type Brain = (messages: Msg[]) => { content?: string; calls?: [string, Record<string, unknown>][] };
let brain: Brain = () => ({ content: 'Hello!' });
let lastSystemPrompt = '';
const toolResults = (messages: Msg[]) => messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content) as Record<string, unknown>);
const afterLastUser = (messages: Msg[]) => messages.slice(messages.map((m) => m.role).lastIndexOf('user') + 1);

describe('AI web chat link', () => {
  let owner: { agent: ReturnType<typeof request.agent>; csrf: string };
  let companyId = '';
  let mouseId = '';
  let laptopId = '';
  let slug = '';
  let llm: Server;
  const saved = { ...config.aiAgent };

  const staff = (method: 'get' | 'post' | 'put', path: string, body?: object) => {
    const r = owner.agent[method](`/api/v1${path}`).set('X-Company-Id', companyId);
    return method === 'get' ? r : r.set('X-CSRF-Token', owner.csrf).send(body ?? {});
  };
  const pub = {
    info: (s = slug) => request(app).get(`/api/v1/public/chat/${s}`),
    // Each visitor comes from their own address (the API trusts X-Forwarded-For from loopback, as behind a proxy).
    start: (body: object = {}, ip = `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`) =>
      request(app).post(`/api/v1/public/chat/${slug}/sessions`).set('X-Forwarded-For', ip).send(body),
    view: (key: string) => request(app).get(`/api/v1/public/chat/${slug}/session`).set('X-Chat-Key', key),
    say: (key: string, text: string) => request(app).post(`/api/v1/public/chat/${slug}/messages`).set('X-Chat-Key', key).send({ text }),
    confirm: (key: string, body: object) => request(app).post(`/api/v1/public/chat/${slug}/order`).set('X-Chat-Key', key).send(body),
  };
  /** Sends a message and waits for the agent's answer (AUTO mode answers in the background). */
  const ask = async (key: string, text: string) => {
    const before = (await pub.view(key)).body.messages.length as number;
    const r = await pub.say(key, text);
    expect(r.status).toBe(201);
    return until(
      () => pub.view(key),
      (v) => v.body.messages.length >= before + 2 && v.body.messages.at(-1).from === 'shop' && !v.body.chat.typing,
    );
  };
  const offerMice = (quantity: number) => (messages: Msg[]) =>
    toolResults(afterLastUser(messages)).length ? { content: 'Please check the summary below and press Confirm order.' } : { calls: [['create_order', { items: [{ product_id: mouseId, quantity }] }]] as [string, Record<string, unknown>][] };

  beforeAll(async () => {
    llm = createServer((req, res) => {
      if (req.url === '/api/tags') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ models: [{ name: 'qwen2.5:7b' }] }));
        return;
      }
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = JSON.parse(raw) as { messages: Msg[] };
        lastSystemPrompt = body.messages[0]?.content ?? '';
        const out = brain(body.messages);
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ message: { role: 'assistant', content: out.content ?? '', ...(out.calls ? { tool_calls: out.calls.map(([name, args]) => ({ function: { name, arguments: args } })) } : {}) } }));
      });
    });
    await new Promise<void>((r) => llm.listen(0, '127.0.0.1', r));
    Object.assign(config.aiAgent, { ollamaUrl: `http://127.0.0.1:${(llm.address() as AddressInfo).port}`, model: 'qwen2.5:7b', timeoutMs: 5000 });

    const agent = request.agent(app);
    const reg = await agent.post('/api/v1/auth/register').send({ email: `web-chat-${stamp}@nexora.test`, password: 'Password123!', name: 'Web Chat Owner' });
    expect(reg.status).toBe(201);
    owner = { agent, csrf: csrfFrom(reg.headers) };
    const c = await agent.post('/api/v1/companies').set('X-CSRF-Token', owner.csrf).send({ name: `Web Chat Shop ${stamp}`, baseCurrency: 'USD' });
    companyId = c.body.company.id;
    mouseId = (await staff('post', '/commerce/products', { sku: `WMOU-${stamp}`, name: 'Wireless Mouse', sellingPrice: 12, stockQty: 3, status: 'PUBLISHED' })).body.product.id;
    laptopId = (await staff('post', '/commerce/products', { sku: `WLAP-${stamp}`, name: 'Dell Latitude 5490', sellingPrice: 450, stockQty: 5, status: 'PUBLISHED' })).body.product.id;
  });

  afterAll(async () => {
    Object.assign(config.aiAgent, saved);
    await new Promise((r) => llm.close(r));
  });

  it('the link exists only while the agent and web chat are on', async () => {
    const on = await staff('put', '/sales/ai/settings', { enabled: true, mode: 'AUTO', agentName: 'Sokha', webChatEnabled: true, webChatMaxOrderTotal: 500 });
    expect(on.status).toBe(200);
    slug = on.body.settings.webChatSlug;
    expect(slug).toMatch(/^[a-z0-9]{10}$/);
    const status = await staff('get', '/sales/ai/status');
    expect(status.body.webChatUrl).toBe(`http://localhost:5173/chat/${slug}`);

    const info = await pub.info();
    expect(info.status).toBe(200);
    expect(info.body).toMatchObject({ agent: { name: 'Sokha' }, holdMinutes: 30 });
    expect((await request(app).get(`/api/v1/public/chat/${slug}?product=${mouseId}`)).body.product).toMatchObject({ name: 'Wireless Mouse', price: 12 });

    await staff('put', '/sales/ai/settings', { webChatEnabled: false });
    expect((await pub.info()).status).toBe(404);
    const back = await staff('put', '/sales/ai/settings', { webChatEnabled: true });
    expect(back.body.settings.webChatSlug).toBe(slug); // the same link comes back
    expect((await pub.info('nosuchlink1')).status).toBe(404);
  });

  it('a visitor starts a chat with no account; only their key opens it', async () => {
    expect((await pub.start({ website: 'http://spam' })).status).toBe(400); // honeypot
    // One address cannot open chats in a loop.
    const codes = [];
    for (let i = 0; i < 6; i++) codes.push((await pub.start({}, '10.0.0.66')).status);
    expect(codes).toEqual([201, 201, 201, 201, 201, 429]);
    const s = await pub.start({ name: 'Dara' });
    expect(s.status).toBe(201);
    expect(s.body.resumeUrl).toBe(`http://localhost:5173/chat/${slug}#k=${s.body.key}`);
    expect((await request(app).get(`/api/v1/public/chat/${slug}/session`)).status).toBe(401);
    expect((await pub.view('x'.repeat(43))).status).toBe(401);
    const v = await pub.view(s.body.key);
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ messages: [], offer: null, order: null, chat: { customerName: 'Dara', messagesLeft: 40 } });
    // The key is stored only as a hash.
    expect(await prisma.webChatSession.count({ where: { companyId, keyHash: s.body.key } })).toBe(0);
  });

  it('buying: offer → Confirm order → PENDING order holding stock → paid → confirmed, stock issued', async () => {
    // Someone else's earlier order under the phone the visitor will type: never shown in this chat.
    await prisma.salesOrder.create({
      data: { companyId, orderNumber: `OLD-${stamp}`, customerName: 'Real Dara', customerPhone: '012 345 678', customerAddress: 'House 99, Secret Street', channel: 'POS', status: 'CONFIRMED', grandTotal: 10, subtotal: 10 },
    });
    const { key } = (await pub.start({ name: 'Dara' })).body;
    brain = offerMice(2);
    const offered = await ask(key, 'I want 2 wireless mice');
    const answer = offered.body.messages.at(-1).text as string;
    expect(answer).toContain('Please check the summary below and press Confirm order.');
    expect(answer).toContain('🧾 Order summary: 2× Wireless Mouse · Total $24.00');
    expect(offered.body.offer).toMatchObject({ total: 24, items: [{ name: 'Wireless Mouse', quantity: 2 }] });
    expect(await prisma.salesOrder.count({ where: { companyId, channel: 'WEB_CHAT' } })).toBe(0); // only offered

    // The conversation is in the staff Sales Inbox like any channel.
    const inbox = await staff('get', '/sales/inbox?channel=WEB_CHAT');
    expect(inbox.status).toBe(200);

    const offerId = offered.body.offer.id;
    expect((await pub.confirm(key, { offerId: '00000000-0000-4000-8000-000000000000', name: 'Dara', phone: '012345678' })).status).toBe(409);
    expect((await pub.confirm(key, { offerId, name: 'Dara', phone: '12' })).status).toBe(400);
    const placed = await pub.confirm(key, { offerId, name: 'Dara', phone: '012 345 678', address: 'Toul Kork' });
    expect(placed.status).toBe(201);
    expect(placed.body.offer).toBeNull();
    expect(placed.body.order).toMatchObject({ status: 'PENDING', paymentStatus: 'UNPAID', total: 24 });
    expect(placed.body.order.payUrl).toMatch(/\/pay\/[A-Za-z0-9_-]{20,}$/);
    expect(placed.body.order.holdUntil).toBeTruthy();
    const lines = placed.body.messages.at(-1).text as string;
    expect(lines).toMatch(/^🧾 Order .+ · Total \$24\.00\n💳 Pay by KHQR: http.*\/pay\/.+\n⏳ We hold your items until \d\d:\d\d\./);

    const order = await prisma.salesOrder.findFirstOrThrow({ where: { companyId, channel: 'WEB_CHAT' }, include: { items: true } });
    expect(order).toMatchObject({ status: 'PENDING', stockHeld: true, stockDeducted: false, taxRatePct: 0, customerPhone: '012 345 678', customerAddress: 'Toul Kork' });
    let mouse = await prisma.product.findUniqueOrThrow({ where: { id: mouseId } });
    expect({ stock: mouse.stockQty, reserved: mouse.reservedQty }).toEqual({ stock: 3, reserved: 2 });
    // A second click on the old summary changes nothing.
    expect((await pub.confirm(key, { offerId, name: 'Dara', phone: '012345678' })).status).toBe(409);
    expect(await prisma.salesOrder.count({ where: { companyId, channel: 'WEB_CHAT' } })).toBe(1);

    // The pay page shows the hold and the way back to the chat.
    const pay = await request(app).get(`/api/v1/public/pay/${order.paymentLinkToken}`);
    expect(pay.body.order.holdUntil).toBeTruthy();
    expect(pay.body.chatUrl).toBe(`http://localhost:5173/chat/${slug}`);

    // Privacy: the phone typed in the chat does not bring the earlier customer's address or orders to the agent.
    brain = () => ({ content: 'You are welcome.' });
    await ask(key, 'thanks');
    expect(lastSystemPrompt).not.toContain('Secret Street');
    expect(lastSystemPrompt).not.toContain(`OLD-${stamp}`);
    expect(lastSystemPrompt).toContain('Confirm order');

    // Staff record the transfer: the order is confirmed, the hold becomes a real stock issue, the chat says thanks.
    const paid = await staff('post', `/commerce/orders/${order.id}/payments`, { amount: 24, method: 'BANK_TRANSFER' });
    expect(paid.status).toBe(201);
    const done = await prisma.salesOrder.findUniqueOrThrow({ where: { id: order.id } });
    expect(done).toMatchObject({ status: 'CONFIRMED', paymentStatus: 'PAID', stockHeld: false, stockDeducted: true });
    mouse = await prisma.product.findUniqueOrThrow({ where: { id: mouseId } });
    expect({ stock: mouse.stockQty, reserved: mouse.reservedQty }).toEqual({ stock: 1, reserved: 0 });
    const after = await pub.view(key);
    expect(after.body.messages.at(-1).text).toMatch(/^✅ Payment received for .+\. Thank you!/);
    expect(after.body.order).toMatchObject({ paymentStatus: 'PAID', holdUntil: null });
  });

  it('limits: stock, order total, unpaid orders per phone number', async () => {
    // Only 1 mouse left: 2 cannot be offered.
    const a = (await pub.start({})).body.key;
    brain = (messages) => {
      const r = toolResults(afterLastUser(messages));
      if (!r.length) return { calls: [['create_order', { items: [{ product_id: mouseId, quantity: 2 }] }]] };
      return { content: 'Sorry, we only have one left.' };
    };
    const short = await ask(a, '2 mice please');
    expect(short.body.offer).toBeNull();

    // Above the web chat limit ($500): no offer.
    brain = (messages) => {
      const r = toolResults(afterLastUser(messages));
      if (!r.length) return { calls: [['create_order', { items: [{ product_id: laptopId, quantity: 2 }] }]] };
      expect(String(r[0].error)).toContain('above $500.00');
      return { content: 'A colleague will help you with this order.' };
    };
    const big = await ask(a, 'two laptops');
    expect(big.body.offer).toBeNull();

    // One unpaid order per phone number, across chats.
    brain = offerMice(1);
    const first = await ask(a, 'ok then one mouse');
    expect((await pub.confirm(a, { offerId: first.body.offer.id, name: 'Kim', phone: '099 111 222' })).status).toBe(201);
    // The last mouse is held for Kim now: nobody else is offered it.
    const b = (await pub.start({})).body.key;
    expect((await ask(b, 'one mouse')).body.offer).toBeNull();
    brain = (messages) =>
      toolResults(afterLastUser(messages)).length ? { content: 'Please check the summary below.' } : { calls: [['create_order', { items: [{ product_id: laptopId, quantity: 1 }] }]] };
    const second = await ask(b, 'a laptop then');
    expect(second.body.offer).toBeTruthy();
    const blocked = await pub.confirm(b, { offerId: second.body.offer.id, name: 'Kim', phone: '+855 99 111 222' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error ?? blocked.body.message).toMatch(/already has an unpaid order/);
  });

  it('an unpaid order is cancelled when its hold ends, and its items are released', async () => {
    const held = await prisma.salesOrder.findFirstOrThrow({ where: { companyId, channel: 'WEB_CHAT', status: 'PENDING', customerPhone: '099 111 222' } });
    expect((await prisma.product.findUniqueOrThrow({ where: { id: mouseId } })).reservedQty).toBe(1);
    await prisma.salesOrder.update({ where: { id: held.id }, data: { stockHoldUntil: new Date(Date.now() - 1000) } });
    // The pay page no longer offers a QR once the time is over.
    const late = await request(app).get(`/api/v1/public/pay/${held.paymentLinkToken}`);
    expect(late.body.payment).toEqual({ mode: 'NONE' });
    expect(await sweepExpiredHolds()).toBeGreaterThanOrEqual(1);
    expect(await prisma.salesOrder.findUniqueOrThrow({ where: { id: held.id } })).toMatchObject({ status: 'CANCELLED', stockHeld: false, cancelReason: 'Not paid in time (web chat)' });
    expect((await prisma.product.findUniqueOrThrow({ where: { id: mouseId } })).reservedQty).toBe(0);
    const conv = await prisma.salesConversation.findFirstOrThrow({ where: { companyId, channel: 'WEB_CHAT', linkedOrderId: held.id } });
    const lastMsg = await prisma.socialMessage.findFirstOrThrow({ where: { companyId, threadKey: conv.threadKey }, orderBy: { createdAt: 'desc' } });
    expect(lastMsg.body).toMatch(/^⌛ Order .+ was cancelled because it was not paid in time/);
  });

  it('staff answer a web chat from the Sales Inbox; the customer sees it', async () => {
    const k = (await pub.start({ name: 'Bopha' })).body.key;
    brain = () => ({ content: 'Hello Bopha!' });
    await ask(k, 'hello');
    const session = await prisma.webChatSession.findFirstOrThrow({ where: { companyId, customerName: 'Bopha' } });
    const reply = await staff('post', '/commerce/social/messages', { channel: 'WEB_CHAT', threadKey: session.threadKey, customerName: 'Bopha', direction: 'OUTBOUND', body: 'Hi, this is Sreyneang from the shop.' });
    expect(reply.status).toBe(201);
    expect((await pub.view(k)).body.messages.at(-1)).toMatchObject({ from: 'shop', text: 'Hi, this is Sreyneang from the shop.' });
    // Only the customer writes customer messages in a web chat.
    expect((await staff('post', '/commerce/social/messages', { channel: 'WEB_CHAT', threadKey: session.threadKey, customerName: 'Bopha', direction: 'INBOUND', body: 'fake' })).status).toBe(400);
  });

  it('answers the web chat by itself even when the agent is in Suggest mode', async () => {
    await staff('put', '/sales/ai/settings', { mode: 'SUGGEST' });
    try {
      const k = (await pub.start({ name: 'Suggest Mode Visitor' })).body.key;
      brain = () => ({ content: 'Hi Dara, how can I help?' });
      const v = await ask(k, 'hello');
      expect(v.body.messages.at(-1)).toMatchObject({ from: 'shop', text: 'Hi Dara, how can I help?' });
      const session = await prisma.webChatSession.findFirstOrThrow({ where: { companyId, customerName: 'Suggest Mode Visitor', conversationId: { not: null } } });
      const convId = session.conversationId!;
      const turn = await prisma.aiSalesTurn.findFirstOrThrow({ where: { companyId, conversationId: convId }, orderBy: { createdAt: 'desc' } });
      expect(turn).toMatchObject({ mode: 'AUTO', status: 'SENT', trigger: 'INBOUND' });

      // "Ask AI" from the inbox still only drafts, for a person to check.
      const asked = await staff('post', `/sales/ai/conversations/${convId}/ask`);
      expect(asked.status).toBeLessThan(300);
      const draft = await until(
        () => prisma.aiSalesTurn.findFirst({ where: { companyId, conversationId: convId, trigger: 'MANUAL' } }),
        (t) => Boolean(t && t.status !== 'PENDING'),
      );
      expect(draft).toMatchObject({ mode: 'SUGGEST', status: 'DRAFT' });
    } finally {
      await staff('put', '/sales/ai/settings', { mode: 'AUTO' });
    }
  });

  it('when the AI cannot answer, the visitor is handed to staff instead of waiting on "Typing"', async () => {
    const handedOver = async (name: string, reason: RegExp) => {
      const k = (await pub.start({ name })).body.key;
      expect((await pub.say(k, 'hello')).status).toBe(201);
      const v = await until(() => pub.view(k), (r) => r.body.chat.handedOff);
      expect(v.body.chat).toMatchObject({ typing: false, handedOff: true });
      const { conversationId } = await prisma.webChatSession.findFirstOrThrow({ where: { companyId, customerName: name } });
      const alerts = () => prisma.appNotification.findMany({ where: { companyId, entityId: conversationId!, title: { contains: 'needs a colleague' } } });
      expect((await until(alerts, (a) => a.length > 0))[0].body).toMatch(reason);

      // More messages still arrive, without another alert; staff can answer.
      expect((await pub.say(k, 'are you there?')).status).toBe(201);
      await wait(300);
      expect(await alerts()).toHaveLength(1);
      expect((await staff('post', `/sales/inbox/${conversationId}/reply`, { text: 'Hi, how can I help?' })).status).toBeLessThan(300);
      expect((await pub.view(k)).body.messages.at(-1)).toMatchObject({ from: 'shop', text: 'Hi, how can I help?' });
    };

    brain = () => ({ content: 'Hello!' });
    await prisma.workspaceSubscription.update({ where: { companyId }, data: { customEntitlements: { maxAiRequestsPerMonth: 0 } } });
    await handedOver('No Replies Left', /used up/);
    await prisma.workspaceSubscription.update({ where: { companyId }, data: { customEntitlements: { aiSalesAgent: false } } });
    await handedOver('Agent Not In Plan', /not in your plan/);
    await prisma.workspaceSubscription.update({ where: { companyId }, data: { customEntitlements: {} } });
    const url = config.aiAgent.ollamaUrl;
    config.aiAgent.ollamaUrl = 'http://127.0.0.1:9'; // the model server is down
    try {
      await handedOver('AI Is Down', /could not answer/);
    } finally {
      config.aiAgent.ollamaUrl = url;
    }
  });

  it('message limit, ended links and new links', async () => {
    await staff('put', '/sales/ai/settings', { webChatMessageLimit: 5 });
    const k = (await pub.start({})).body.key;
    brain = () => ({ content: 'Hello!' });
    for (let i = 0; i < 5; i++) expect((await pub.say(k, `hi ${i}`)).status).toBe(201);
    expect((await pub.say(k, 'one more')).status).toBe(429);
    await staff('put', '/sales/ai/settings', { webChatMessageLimit: 40 });

    // Staff end one chat: its key stops working.
    const session = await prisma.webChatSession.findFirstOrThrow({ where: { companyId, conversationId: { not: null } }, orderBy: { createdAt: 'desc' } });
    const end = await staff('post', `/sales/ai/conversations/${session.conversationId}/web-chat/end`);
    expect(end.body).toEqual({ ended: true });
    expect((await pub.view(k)).status).toBe(410);

    // A new link turns the old one off.
    const fresh = await staff('post', '/sales/ai/web-chat/new-link');
    expect(fresh.status).toBe(200);
    expect(fresh.body.settings.webChatSlug).not.toBe(slug);
    expect((await pub.info()).status).toBe(404);
  });
});
