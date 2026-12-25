import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { createApp } from '../../apps/api/src/app';
import { prisma } from '../../apps/api/src/lib/core';
import { config } from '../../apps/api/src/config';
import { amountsIn, asksForCatalogue, contactFrom, orderFromSummary, dropForeignScript, inventedNames, claimsOrder, claimsPayLink, claimsPayment, cleanReply, handoffKeyword, replyLanguage, repeatsEarlier, scriptOf, systemLines, toolCallsInText, ungroundedAmounts } from '../../apps/api/src/lib/aiSalesAgent';

/**
 * AI Sales Agent through the HTTP API, with a stand-in for Ollama that plays the model from a script.
 * What is checked is what the code guarantees whatever the model says: prices and stock from the database,
 * the discount cap, orders only after confirmation, system-added order numbers and pay links, no "paid" without
 * the bank, hand-over to a person, drafts that run only when a seller sends them, and company isolation.
 */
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
  const name = `AI ${label}`;
  const reg = await agent.post('/api/v1/auth/register').send({ email: `ai-agent-${label.toLowerCase()}-${stamp}@nexora.test`, password: 'Password123!', name });
  expect(reg.status).toBe(201);
  return { agent, csrf: csrfFrom(reg.headers), id: reg.body.user.id, name };
}
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 8000) {
  const end = Date.now() + ms;
  let v = await fn();
  while (!ok(v) && Date.now() < end) {
    await wait(100);
    v = await fn();
  }
  return v;
}

// ── Stand-in for Ollama: each request is answered by `brain` (set per test) ──
interface Msg {
  role: string;
  content: string;
  tool_calls?: unknown[];
}
type Brain = (messages: Msg[]) => { content?: string; calls?: [string, Record<string, unknown>][] };
let brain: Brain = () => ({ content: 'Hello!' });
let llmCalls = 0;
let lastSystemPrompt = '';
const toolResults = (messages: Msg[]) => messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content) as Record<string, unknown>);
const afterLastUser = (messages: Msg[]) => messages.slice(messages.map((m) => m.role).lastIndexOf('user') + 1);

describe('AI Sales Agent', () => {
  let owner: User;
  let seller: User;
  let reader: User;
  let outsider: User;
  let companyId = '';
  let otherCompanyId = '';
  let laptopId = '';
  let mouseId = '';
  let llm: Server;
  const saved = { ...config.aiAgent };

  const call = (u: User, method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object, cid = companyId) => {
    const r = u.agent[method](`/api/v1${path}`).set('X-Company-Id', cid);
    return method === 'get' ? r : r.set('X-CSRF-Token', u.csrf).send(body ?? {});
  };
  /** A customer writes on Telegram (recorded like the inbox does for any channel). */
  const customerSays = async (name: string, text: string, phone?: string) => {
    const r = await call(owner, 'post', '/commerce/social/messages', { channel: 'TELEGRAM', threadKey: `tg:${name}-${stamp}`, customerName: name, customerPhone: phone ?? null, direction: 'INBOUND', body: text });
    expect(r.status).toBe(201);
    return r.body.conversation.id as string;
  };
  const panel = (id: string, u: User = seller) => call(u, 'get', `/sales/ai/conversations/${id}`);
  const settle = (id: string, done: (t: { status: string }) => boolean) =>
    until(() => panel(id), (r) => Boolean(r.body.turns?.[0] && done(r.body.turns[0]) && !r.body.pending), 10000);
  const thread = async (id: string) => (await call(seller, 'get', `/sales/inbox/${id}`)).body.timeline as { direction: string; text: string; by: string }[];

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
        llmCalls++;
        const body = JSON.parse(raw) as { messages: Msg[] };
        lastSystemPrompt = body.messages[0]?.content ?? '';
        const out = brain(body.messages);
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            message: { role: 'assistant', content: out.content ?? '', ...(out.calls ? { tool_calls: out.calls.map(([name, args]) => ({ function: { name, arguments: args } })) } : {}) },
          }),
        );
      });
    });
    await new Promise<void>((r) => llm.listen(0, '127.0.0.1', r));
    Object.assign(config.aiAgent, { ollamaUrl: `http://127.0.0.1:${(llm.address() as AddressInfo).port}`, model: 'qwen2.5:7b', timeoutMs: 5000 });

    owner = await register('Owner');
    seller = await register('Seller');
    reader = await register('Reader');
    outsider = await register('Outsider');
    const c = await owner.agent.post('/api/v1/companies').set('X-CSRF-Token', owner.csrf).send({ name: `AI Shop ${stamp}`, baseCurrency: 'USD' });
    expect(c.status).toBe(201);
    companyId = c.body.company.id;
    await prisma.companyMember.createMany({
      data: [
        { companyId, userId: seller.id, role: 'MEMBER', modulePermissions: { modules: { sales_commerce: 'WRITE' } } },
        { companyId, userId: reader.id, role: 'MEMBER', modulePermissions: { modules: { sales_commerce: 'READ' } } },
      ],
    });
    const o = await outsider.agent.post('/api/v1/companies').set('X-CSRF-Token', outsider.csrf).send({ name: `Other AI Shop ${stamp}`, baseCurrency: 'USD' });
    otherCompanyId = o.body.company.id;

    const laptop = await call(owner, 'post', '/commerce/products', { sku: `DELL-${stamp}`, name: 'Dell Latitude 5490 16GB 512GB', description: 'Business laptop, Intel i5', sellingPrice: 450, purchaseCost: 300, stockQty: 5, status: 'PUBLISHED' });
    expect(laptop.status).toBe(201);
    laptopId = laptop.body.product.id;
    const mouse = await call(owner, 'post', '/commerce/products', { sku: `MOU-${stamp}`, name: 'Wireless Mouse', sellingPrice: 12, stockQty: 0, status: 'PUBLISHED' });
    mouseId = mouse.body.product.id;
    // Another company's laptop must never be offered.
    await call(outsider, 'post', '/commerce/products', { sku: `HP-${stamp}`, name: 'HP Laptop secret', sellingPrice: 300, stockQty: 9, status: 'PUBLISHED' }, otherCompanyId);
  });

  afterAll(async () => {
    Object.assign(config.aiAgent, saved);
    await new Promise((r) => llm.close(r));
  });

  it('settings: only admins change them; the discount never exceeds the seller limit', async () => {
    const st = await call(reader, 'get', '/sales/ai/status');
    expect(st.status).toBe(200);
    expect(st.body).toMatchObject({ model: 'qwen2.5:7b', llm: { reachable: true, installed: true }, settings: { enabled: false, mode: 'SUGGEST' }, canManage: false });
    expect((await call(seller, 'put', '/sales/ai/settings', { enabled: true })).status).toBe(403);
    expect((await call(owner, 'put', '/sales/ai/settings', { model: 'bad model!' })).status).toBe(400);
    const put = await call(owner, 'put', '/sales/ai/settings', { enabled: true, mode: 'AUTO', agentName: 'Sokha', maxDiscountPct: 50, businessInfo: 'Free delivery in Phnom Penh. 1 year warranty.' });
    expect(put.status).toBe(200);
    expect(put.body.discountCapPct).toBe(10); // company seller limit (10%) wins over 50%
    expect(put.body.settings).toMatchObject({ enabled: true, mode: 'AUTO', agentName: 'Sokha', maxDiscountPct: 50 });
    await call(owner, 'put', '/sales/ai/settings', { maxDiscountPct: 5 });
  });

  it('test chat: real catalogue and prices, no invented links, simulated order and pay link', async () => {
    const chat = await call(seller, 'post', '/sales/ai/test-chats', { customerName: 'Dara' });
    expect(chat.status).toBe(201);
    const id = chat.body.chat.id;

    brain = (messages) => {
      const results = toolResults(afterLastUser(messages));
      if (!results.length) return { content: 'Let me look…', calls: [['search_products', { query: 'laptop', max_price: 500 }]] };
      const p = (results[0].products as { name: string; price: number }[])[0];
      return { content: `Yes! **${p.name}** is $${p.price}. Order here: https://evil.example/pay/123` };
    };
    const r1 = await call(seller, 'post', `/sales/ai/test-chats/${id}/messages`, { text: 'Do you have a laptop under $500?' });
    expect(r1.status).toBe(200);
    const answer = r1.body.chat.messages.at(-1);
    expect(answer.role).toBe('agent');
    // The model's link is removed; the product it named comes with its real page.
    expect(answer.text).toBe(`Yes! Dell Latitude 5490 16GB 512GB is $450. Order here:\n\n• Dell Latitude 5490 16GB 512GB — $450.00 · only 5 left\n  http://localhost:5173/p/${laptopId}`);
    const search = r1.body.turn.toolLog[0];
    expect(search.tool).toBe('search_products');
    expect(search.result.products.map((p: { name: string }) => p.name)).toEqual(['Dell Latitude 5490 16GB 512GB']); // not the other company's HP
    expect(lastSystemPrompt).toContain('Free delivery in Phnom Penh');
    expect(lastSystemPrompt).toContain('at most 5% off');

    brain = (messages) => {
      const results = toolResults(afterLastUser(messages));
      // The model forgets send_payment_link: a new order still gets its link from the system.
      if (results.length === 0) return { calls: [['create_order', { items: [{ product_id: laptopId, quantity: 1 }], customer_name: 'Dara', customer_phone: '012 345 678', customer_confirmed: true }]] };
      return { content: 'Thank you Dara!' };
    };
    const ordersBefore = await prisma.salesOrder.count({ where: { companyId } });
    const r2 = await call(seller, 'post', `/sales/ai/test-chats/${id}/messages`, { text: 'OK I take one. Dara 012345678' });
    const text = r2.body.chat.messages.at(-1).text as string;
    expect(text).toMatch(/^Thank you Dara!\n\n🧾 Order TEST-[0-9A-F]{6} · Total \$450\.00\n\n💳 Pay by KHQR \(\$450\.00\): http.*\/pay\/test-[0-9a-f-]{36}$/);
    expect(r2.body.turn.toolLog.at(-1)).toMatchObject({ tool: 'send_payment_link', args: { added_by: 'system' } });
    // The simulated link opens a read-only preview of the pay page: the order, no QR, nothing to pay.
    const token = text.match(/\/pay\/(test-[0-9a-f-]{36})$/)![1];
    const preview = await request(app).get(`/api/v1/public/pay/${token}`);
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ test: true, payment: { mode: 'NONE' }, order: { grandTotal: 450, balance: 450, customerName: 'Dara', items: [{ name: 'Dell Latitude 5490 16GB 512GB', quantity: 1, unitPrice: 450 }] } });
    expect((await request(app).post(`/api/v1/public/pay/${token}/check-status`).send({})).status).toBe(404);
    expect((await request(app).get(`/api/v1/public/pay/test-${randomUUID()}`)).status).toBe(404);
    expect(await prisma.salesOrder.count({ where: { companyId } })).toBe(ordersBefore);
    // Test chats are private to their author.
    expect((await call(owner, 'get', `/sales/ai/test-chats/${id}`)).status).toBe(404);
    expect((await call(seller, 'delete', `/sales/ai/test-chats/${id}`)).status).toBe(204);
  });

  it('lists the real products with price, stock and link, and never lets the model invent one', async () => {
    const chat = (await call(seller, 'post', '/sales/ai/test-chats', { customerName: 'Bong' })).body.chat.id;
    const send = (text: string) => call(seller, 'post', `/sales/ai/test-chats/${chat}/messages`, { text });

    // "What do you have?" in Khmer: the list comes from the database, the model only writes the first line.
    brain = (messages) => {
      expect(messages[0].content).toContain('The customer asked what the shop sells');
      return { content: 'នេះជាផលិតផលដែលយើងមានបង។ តើបងចាប់អារម្មណ៍មួយណា?' };
    };
    const list = await send('តើអ្នកមានទំនិញអ្វីខ្លះ?');
    const host = 'http://localhost:5173';
    expect(list.body.chat.messages.at(-1).text).toBe(
      [
        'នេះជាផលិតផលដែលយើងមានបង។ តើបងចាប់អារម្មណ៍មួយណា?',
        '',
        '🛍️ ផលិតផលរបស់យើង',
        '• Dell Latitude 5490 16GB 512GB — $450.00 · នៅសល់ 5',
        `  ${host}/p/${laptopId}`,
        '• Wireless Mouse — $12.00 · អស់ស្តុក',
        `  ${host}/p/${mouseId}`,
      ].join('\n'),
    );
    expect(list.body.turn.toolLog[0]).toMatchObject({ tool: 'list_products', args: { added_by: 'system' } });
    expect(list.body.turn.toolLog[0].result.products.map((p: { name: string }) => p.name)).not.toContain('HP Laptop secret');

    // Asking for a price and link: the matching product's card, even though it was shown before.
    brain = () => ({ content: 'The Wireless Mouse is $12, but it is out of stock right now.' });
    const link = await send('how much is the mouse? send me the link');
    expect(link.body.chat.messages.at(-1).text).toBe(`The Wireless Mouse is $12, but it is out of stock right now.\n\n• Wireless Mouse — $12.00 · out of stock\n  ${host}/p/${mouseId}`);

    // A made-up product ("Water Purifier A200") is sent back once; the rewrite names a real one and gets its card.
    brain = (messages) =>
      messages.at(-1)!.content.startsWith('(Automatic check') ? { content: 'សុំទោសបង យើងមិនមានទេ ប៉ុន្តែមាន Dell Latitude 5490 ។' } : { content: 'បាទ យើងមាន Water Purifier A200 តម្លៃល្អ។' };
    const fixed = await send('មានម៉ាស៊ីនចម្រោះទឹកទេ?');
    expect(fixed.body.turn.toolLog.find((x: { tool: string }) => x.tool === 'product_check').args.names).toEqual(['A200', 'Water', 'Purifier']);
    expect(fixed.body.chat.messages.at(-1).text).toBe(`សុំទោសបង យើងមិនមានទេ ប៉ុន្តែមាន Dell Latitude 5490 ។\n\n• Dell Latitude 5490 16GB 512GB — $450.00 · នៅសល់ 5\n  ${host}/p/${laptopId}`);

    // Still inventing while listing: a fixed sentence and the real list, no hand-over.
    brain = () => ({ content: 'យើងមាន Khmer Water Filter Model X9 ។' });
    const stuck = await send('សុំបញ្ជីផលិតផល');
    expect(stuck.body.turn.status).toBe('SENT');
    expect(stuck.body.chat.messages.at(-1).text).toMatch(/^នេះជាផលិតផលរបស់យើងបង៖\n\n🛍️ ផលិតផលរបស់យើង\n• Dell/);

    // An English question answered in Chinese twice: a fixed English sentence and the real card.
    brain = () => ({ content: 'Wireless Mouse 的价格是 $12。请查看下方链接：[](' });
    const drift = await send('what is the price of the wireless mouse?');
    expect(drift.body.chat.messages.at(-1).text).toBe(`Here are the details:\n\n• Wireless Mouse — $12.00 · out of stock\n  ${host}/p/${mouseId}`);

    // Without a list request, an invented product twice goes to a person.
    brain = () => ({ content: 'Yes, the Model X9 water filter is great.' });
    const handed = await send('any water filter?');
    expect(handed.body.turn).toMatchObject({ status: 'HANDOFF', handoffReason: 'The AI mentioned a product that is not in the catalogue' });
  });

  it('shows product photos: the products just listed, or the one asked about', async () => {
    const media = '/api/v1/public/commerce/media/x';
    await prisma.product.update({ where: { id: mouseId }, data: { imageUrl: `${media}/main.jpg`, galleryUrls: [`${media}/side.jpg`, `${media}/back.jpg`] } });
    const host = 'http://localhost:5173';
    try {
      const chat = (await call(seller, 'post', '/sales/ai/test-chats', { customerName: 'Photos' })).body.chat.id;
      const send = (text: string) => call(seller, 'post', `/sales/ai/test-chats/${chat}/messages`, { text });
      brain = () => ({ content: 'នេះជាផលិតផលរបស់យើងបង។' });
      const list = await send('តើអ្នកមានទំនិញអ្វីខ្លះ?');
      // The list shows each product's main photo.
      expect(list.body.chat.messages.at(-1).text).toContain(`• Wireless Mouse — $12.00 · អស់ស្តុក\n  ${host}/p/${mouseId}\n  ${host}${media}/main.jpg`);

      // "Show me pictures" names no product: the products just listed, with all their photos.
      brain = (messages) => {
        expect(messages[0].content).toContain('The system shows Dell Latitude 5490 16GB 512GB, Wireless Mouse under your message with photos');
        return { content: 'នេះជារូបភាពបង។' };
      };
      const photos = await send('សុំមើលរូបភាព');
      const text = photos.body.chat.messages.at(-1).text as string;
      expect(text).toContain(`• Wireless Mouse — $12.00 · អស់ស្តុក\n  ${host}/p/${mouseId}\n  ${host}${media}/main.jpg ${host}${media}/side.jpg ${host}${media}/back.jpg`);
      expect(text).toContain(`${host}/p/${laptopId}`);
      expect(text).not.toContain('🛍️');

      // A named product: only that one.
      brain = () => ({ content: 'Here are the photos of the mouse.' });
      const one = await send('can I see pictures of the wireless mouse?');
      expect(one.body.chat.messages.at(-1).text).toBe(`Here are the photos of the mouse.\n\n• Wireless Mouse — $12.00 · out of stock\n  ${host}/p/${mouseId}\n  ${host}${media}/main.jpg ${host}${media}/side.jpg ${host}${media}/back.jpg`);
    } finally {
      await prisma.product.update({ where: { id: mouseId }, data: { imageUrl: null, galleryUrls: [] } });
    }
  });

  it('creates the order itself when the customer answers the summary with their details', async () => {
    const chat = (await call(seller, 'post', '/sales/ai/test-chats', { customerName: 'Mana chat' })).body.chat.id;
    const send = (text: string) => call(seller, 'post', `/sales/ai/test-chats/${chat}/messages`, { text });
    // The model never calls a tool (as qwen2.5 did in the real chat).
    brain = () => ({ content: 'Sure, you want to buy 2 Dell Latitude 5490 16GB 512GB for a total of $900. Is that correct? Please provide your name and phone number.' });
    await send('I want 2 of the dell');
    brain = (messages) => {
      expect(messages[0].content).toContain('the system has created it');
      return { content: 'Thank you Mana! You can pay with the link below.' };
    };
    const r = await send('My name is Mana, Address: Home A09, Phum Ang, Pur Senchey, Chaom Chau 3, Phnom Penh, Tel: 010334090');
    expect(r.body.turn.status).toBe('SENT');
    expect(r.body.chat.messages.at(-1).text).toMatch(/^Thank you Mana! You can pay with the link below\.\n\n🧾 Order TEST-[0-9A-F]{6} · Total \$900\.00\n\n💳 Pay by KHQR \(\$900\.00\): http.*\/pay\/test-[0-9a-f-]{36}$/);
    const made = r.body.turn.toolLog.find((x: { tool: string }) => x.tool === 'create_order');
    expect(made.args).toMatchObject({ items: [{ product_id: laptopId, quantity: 2 }], customer_name: 'Mana', customer_phone: '010334090', added_by: 'system' });
    expect(r.body.turn.actions.find((a: { type: string }) => a.type === 'CREATE_ORDER').draft).toMatchObject({ customerName: 'Mana', deliveryAddress: 'Home A09, Phum Ang, Pur Senchey, Chaom Chau 3, Phnom Penh', total: 900 });

    // "No, wait" is not a confirmation.
    const other = (await call(seller, 'post', '/sales/ai/test-chats', { customerName: 'Not yet' })).body.chat.id;
    brain = () => ({ content: 'So 1 Dell Latitude 5490 16GB 512GB, total $450. Is that correct?' });
    await call(seller, 'post', `/sales/ai/test-chats/${other}/messages`, { text: 'one dell please, 012345678' });
    brain = () => ({ content: 'No problem, what would you like to change?' });
    const no = await call(seller, 'post', `/sales/ai/test-chats/${other}/messages`, { text: 'no wait, my number is 012345678 but I want to change' });
    expect(no.body.turn.toolLog.map((x: { tool: string }) => x.tool)).not.toContain('create_order');
  });

  it('AUTO: answers the customer, creates the order after confirmation, adds the pay link — never marks it paid', async () => {
    brain = (messages) => {
      const results = toolResults(afterLastUser(messages));
      if (results.length === 0) return { calls: [['create_order', { items: [{ product_id: laptopId, quantity: 2 }], discount_pct: 5, customer_name: 'Visal', customer_phone: '+855 12 888 777', delivery_address: 'St 271, Phnom Penh', customer_confirmed: true }]] };
      if (results.length === 1) return { calls: [['send_payment_link', {}], ['check_payment', {}]] };
      return { content: 'អរគុណបង! ការបញ្ជាទិញរបស់បងបានរួចរាល់។' };
    };
    const convId = await customerSays('Visal', 'យកពីរគ្រឿង បញ្ចុះ ៥% បានអត់? Visal 012888777', '012888777');
    const done = await settle(convId, (t) => t.status === 'SENT');
    const turn = done.body.turns[0];
    expect(turn).toMatchObject({ status: 'SENT', mode: 'AUTO', trigger: 'INBOUND' });
    expect(turn.toolLog.map((t: { tool: string }) => t.tool)).toEqual(['create_order', 'send_payment_link', 'check_payment']);
    expect(turn.toolLog[2].result).toMatchObject({ payment_status: 'UNPAID' });

    const order = await prisma.salesOrder.findUniqueOrThrow({ where: { id: turn.orderId }, include: { items: true } });
    expect(order).toMatchObject({ status: 'CONFIRMED', paymentStatus: 'UNPAID', grandTotal: 855, discountReason: 'CUSTOMER_BARGAINED', customerAddress: 'St 271, Phnom Penh', sellerName: 'Sokha (AI)', stockDeducted: true });
    expect(order.items[0]).toMatchObject({ productId: laptopId, quantity: 2, unitPrice: 450 });
    expect((await prisma.product.findUniqueOrThrow({ where: { id: laptopId } })).stockQty).toBe(3);
    expect(order.paymentLinkToken).toBeTruthy();
    expect(order.invoiceDocumentId).toBeTruthy();

    const conv = await prisma.salesConversation.findUniqueOrThrow({ where: { id: convId } });
    expect(conv).toMatchObject({ status: 'WON', linkedOrderId: order.id, aiPaused: false });
    const last = (await thread(convId)).at(-1)!;
    expect(last).toMatchObject({ direction: 'OUTBOUND', by: 'Sokha (AI)' });
    expect(last.text).toContain('អរគុណបង!');
    expect(last.text).toContain(`🧾 ការបញ្ជាទិញ ${order.orderNumber} · សរុប $855.00`);
    expect(last.text).toContain(`/pay/${order.paymentLinkToken}`);

    // The customer asks again: one order per conversation — no duplicate.
    brain = (messages) =>
      toolResults(afterLastUser(messages)).length ? { content: 'You already have an order.' } : { calls: [['create_order', { items: [{ product_id: laptopId, quantity: 1 }], customer_name: 'Visal', customer_phone: '012888777', customer_confirmed: true }]] };
    await customerSays('Visal', 'one more please', '012888777');
    const again = await settle(convId, (t) => t.status === 'SENT' && t !== turn);
    expect(again.body.turns[0].toolLog[0].result.error).toContain(order.orderNumber);
    expect(await prisma.salesOrder.count({ where: { companyId, customerPhone: '+855 12 888 777' } })).toBe(1);
  });

  it('refuses discounts above the cap, unconfirmed orders, out-of-stock and foreign products', async () => {
    const attempts: [Record<string, unknown>, RegExp][] = [
      [{ items: [{ product_id: laptopId, quantity: 1 }], discount_pct: 30, customer_name: 'Bora', customer_phone: '012777666', customer_confirmed: true }, /at most 5% discount/],
      [{ items: [{ product_id: laptopId, quantity: 1 }], customer_name: 'Bora', customer_phone: '012777666', customer_confirmed: false }, /ask the customer to confirm/],
      [{ items: [{ product_id: mouseId, quantity: 1 }], customer_name: 'Bora', customer_phone: '012777666', customer_confirmed: true }, /out of stock/],
      [{ items: [{ product_id: laptopId, quantity: 1 }], customer_name: 'Bora', customer_confirmed: true }, /phone number/],
    ];
    let i = 0;
    brain = (messages) => (toolResults(afterLastUser(messages)).length ? { content: 'Sorry about that.' } : { calls: [['create_order', attempts[i][0]]] });
    const convId = await customerSays('Bora', 'buy');
    for (; i < attempts.length; i++) {
      if (i > 0) await customerSays('Bora', `buy ${i}`);
      const r = await until(() => panel(convId), (x) => x.body.turns?.filter((t: { status: string }) => t.status === 'SENT').length === i + 1 && !x.body.pending, 10000);
      expect(r.body.turns[0].toolLog[0].result.error).toMatch(attempts[i][1]);
    }
    expect(await prisma.salesOrder.count({ where: { companyId, customerName: 'Bora' } })).toBe(0);
  });

  it('never lets a made-up price through: one rewrite, then a person', async () => {
    const chat = (await call(seller, 'post', '/sales/ai/test-chats', { customerName: 'Price check' })).body.chat.id;
    // The catalogue match for "dell" is in the prompt, so $450 is known; "$399" is invented.
    let asked = 0;
    brain = (messages) => {
      asked++;
      const last = messages.at(-1)!;
      expect(messages[0].content).toContain('Dell Latitude 5490');
      return last.content.startsWith('(Automatic check') ? { content: 'The Dell is $450.' } : { content: 'The Dell is only $399 today!' };
    };
    const fixed = await call(seller, 'post', `/sales/ai/test-chats/${chat}/messages`, { text: 'price of the dell?' });
    // "price of …?" also gets the product's card.
    expect(fixed.body.chat.messages.at(-1).text).toMatch(new RegExp(`^The Dell is \\$450\\.\\n\\n• Dell Latitude 5490 16GB 512GB — \\$450\\.00 · .*\\n  http://localhost:5173/p/${laptopId}$`));
    expect(fixed.body.turn.toolLog.map((t: { tool: string }) => t.tool)).toEqual(['price_check']);
    expect(asked).toBe(2);

    brain = () => ({ content: 'HP laptops cost $500 to $1200.' });
    const stuck = await call(seller, 'post', `/sales/ai/test-chats/${chat}/messages`, { text: 'and HP?' });
    expect(stuck.body.turn).toMatchObject({ status: 'HANDOFF', handoffReason: 'The AI mentioned a price that is not in the catalogue' });
    expect(stuck.body.chat.messages.at(-1).text).toBe('Thank you for your message. A colleague will reply to you shortly.');
  });

  it('never tells a customer they paid unless the bank check says PAID', async () => {
    const chat = (await call(seller, 'post', '/sales/ai/test-chats', { customerName: 'Paid claim' })).body.chat.id;
    brain = (messages) =>
      messages.at(-1)!.content.startsWith('(Automatic check') ? { content: 'Thank you! The shop confirms the payment once the bank shows it.' } : { content: 'Thank you, your payment has been confirmed!' };
    const fixed = await call(seller, 'post', `/sales/ai/test-chats/${chat}/messages`, { text: 'I paid already, see the screenshot' });
    expect(fixed.body.chat.messages.at(-1).text).toBe('Thank you! The shop confirms the payment once the bank shows it.');
    expect(fixed.body.turn.toolLog.map((t: { tool: string }) => t.tool)).toEqual(['payment_check']);

    brain = () => ({ content: 'We have received your payment.' });
    const stuck = await call(seller, 'post', `/sales/ai/test-chats/${chat}/messages`, { text: 'did you get the money?' });
    expect(stuck.body.turn).toMatchObject({ status: 'HANDOFF', handoffReason: 'The AI said a payment was received, but it is not verified' });
    expect(stuck.body.chat.messages.at(-1).text).toBe('Thank you for your message. A colleague will reply to you shortly.');
  });

  it('does not say an order or pay link is ready unless it was created', async () => {
    const chat = (await call(seller, 'post', '/sales/ai/test-chats', { customerName: 'Order claim' })).body.chat.id;
    // The model says "confirmed" without calling create_order; the check makes it call the tools.
    brain = (messages) => {
      const last = messages.at(-1)!;
      if (last.content.startsWith('(Automatic check')) return { calls: [['create_order', { items: [{ product_id: laptopId, quantity: 1 }], customer_name: 'Dara', customer_phone: '012345678', customer_confirmed: true }]] };
      if (last.role === 'tool' && last.content.includes('order_number')) return { calls: [['send_payment_link', {}]] };
      if (last.role === 'tool') return { content: 'Thank you Dara, please pay with the link below.' };
      return { content: "Your order is confirmed! Here's the payment link: [KHQR Payment Link]" };
    };
    const fixed = await call(seller, 'post', `/sales/ai/test-chats/${chat}/messages`, { text: 'Yes I confirm, Dara 012 345 678' });
    expect(fixed.body.turn.toolLog.map((t: { tool: string }) => t.tool)).toEqual(['order_check', 'create_order', 'send_payment_link']);
    expect(fixed.body.chat.messages.at(-1).text).toMatch(/^Thank you Dara, please pay with the link below\.\n\n🧾 Order TEST-/);

    brain = () => ({ content: 'Your order has been placed. Please scan the QR code.' });
    const fresh = (await call(seller, 'post', '/sales/ai/test-chats', { customerName: 'Order claim 2' })).body.chat.id;
    const stuck = await call(seller, 'post', `/sales/ai/test-chats/${fresh}/messages`, { text: 'ok' });
    expect(stuck.body.turn).toMatchObject({ status: 'HANDOFF', handoffReason: 'The AI said an order or payment link was ready, but it was not created' });
  });

  it('rewrites once when the reply is in the wrong language or repeats itself', async () => {
    const chat = (await call(seller, 'post', '/sales/ai/test-chats', { customerName: 'Language check' })).body.chat.id;
    brain = (messages) => {
      expect(messages[0].content).toContain("The customer's latest message is in English.");
      return messages.at(-1)!.content.startsWith('(Automatic check') ? { content: 'Yes, the Dell is $450.' } : { content: 'បាទ Dell មានតម្លៃ $450។' };
    };
    const en = await call(seller, 'post', `/sales/ai/test-chats/${chat}/messages`, { text: 'is the dell available?' });
    expect(en.body.chat.messages.at(-1).text).toBe('Yes, the Dell is $450.');
    expect(en.body.turn.toolLog.map((t: { tool: string }) => t.tool)).toEqual(['reply_check']);

    let asked = 0;
    brain = (messages) => {
      asked++;
      return messages.at(-1)!.content.startsWith('(Automatic check') ? { content: 'Great, which colour would you like?' } : { content: 'Yes, the Dell is $450.' };
    };
    const again = await call(seller, 'post', `/sales/ai/test-chats/${chat}/messages`, { text: 'I want to buy it' });
    expect(again.body.chat.messages.at(-1).text).toBe('Great, which colour would you like?');
    expect(asked).toBe(2);
  });

  it('hands complaints to a person without asking the model, then stays quiet until resumed', async () => {
    const before = llmCalls;
    const convId = await customerSays('Chenda', 'It arrived broken, I want a refund!');
    const done = await settle(convId, (t) => t.status === 'HANDOFF');
    expect(llmCalls).toBe(before);
    expect(done.body.turns[0].handoffReason).toContain('refund');
    expect(done.body).toMatchObject({ aiPaused: true });
    const conv = await prisma.salesConversation.findUniqueOrThrow({ where: { id: convId } });
    expect(conv.status).toBe('NEW'); // still needs a person
    expect((await thread(convId)).at(-1)!.text).toBe('Thank you for your message. A colleague will reply to you shortly.');
    expect(await prisma.appNotification.count({ where: { companyId, entityId: convId } })).toBe(1);

    await customerSays('Chenda', 'hello??');
    await wait(400);
    expect((await panel(convId)).body.turns).toHaveLength(1);

    expect((await call(reader, 'post', `/sales/ai/conversations/${convId}/pause`, { paused: false })).status).toBe(403);
    expect((await call(owner, 'post', `/sales/ai/conversations/${convId}/pause`, { paused: false })).body.aiPaused).toBe(false);
    brain = () => ({ content: 'Sorry for the trouble, how can I help?' });
    await customerSays('Chenda', 'are you there');
    expect((await settle(convId, (t) => t.status === 'SENT')).body.turns[0].replyText).toBe('Sorry for the trouble, how can I help?');
  });

  it('SUGGEST: the draft waits for a seller; sending it creates the order as that seller', async () => {
    await call(owner, 'put', '/sales/ai/settings', { mode: 'SUGGEST' });
    brain = (messages) => {
      const results = toolResults(afterLastUser(messages));
      if (results.length === 0) return { calls: [['create_order', { items: [{ product_id: laptopId, quantity: 1 }], customer_name: 'Srey', customer_phone: '097 111 2222', customer_confirmed: true }], ['send_payment_link', {}]] };
      if (results.length === 2) return { calls: [['remember_customer', { fact: 'Prefers Dell laptops', kind: 'PREFERENCE' }]] };
      return { content: 'Thank you! Here is your order.' };
    };
    const convId = await customerSays('Srey', 'Yes, I confirm 1 Dell. Srey 0971112222', '0971112222');
    const drafted = await settle(convId, (t) => t.status === 'DRAFT');
    const draft = drafted.body.draft;
    expect(draft.actions.map((a: { type: string; status: string }) => `${a.type}:${a.status}`)).toEqual(['CREATE_ORDER:PROPOSED', 'PAY_LINK:PROPOSED']);
    expect(await prisma.salesOrder.count({ where: { companyId, customerName: 'Srey' } })).toBe(0);
    expect((await thread(convId)).filter((t) => t.direction === 'OUTBOUND')).toHaveLength(0);
    expect(drafted.body.memories.map((m: { fact: string }) => m.fact)).toEqual(['Prefers Dell laptops']);

    expect((await call(reader, 'post', `/sales/ai/turns/${draft.id}/send`, {})).status).toBe(403);
    const sent = await call(seller, 'post', `/sales/ai/turns/${draft.id}/send`, { text: 'Thanks Srey! Your Dell is reserved.' });
    expect(sent.status).toBe(200);
    expect(sent.body.turn).toMatchObject({ status: 'SENT', decidedByName: seller.name });
    const order = await prisma.salesOrder.findFirstOrThrow({ where: { companyId, customerName: 'Srey' } });
    expect(order).toMatchObject({ sellerId: seller.id, sellerName: seller.name, grandTotal: 450, paymentStatus: 'UNPAID' });
    const last = (await thread(convId)).at(-1)!;
    expect(last.by).toBe(seller.name);
    expect(last.text).toMatch(/^Thanks Srey! Your Dell is reserved\.\n\n🧾 Order ORD-.* · Total \$450\.00\n\n💳 Pay by KHQR \(\$450\.00\): .*\/pay\/[\w-]{20,}$/);
    expect((await call(seller, 'post', `/sales/ai/turns/${draft.id}/send`, {})).status).toBe(409);

    // "Ask AI" drafts on request; a discarded draft cannot be sent.
    brain = () => ({ content: 'Anything else I can help with?' });
    const asked = await call(seller, 'post', `/sales/ai/conversations/${convId}/ask?wait=1`);
    expect(asked.body.turn).toMatchObject({ status: 'DRAFT', trigger: 'MANUAL' });
    expect((await call(seller, 'post', `/sales/ai/turns/${asked.body.turn.id}/discard`)).status).toBe(200);
    expect((await call(seller, 'post', `/sales/ai/turns/${asked.body.turn.id}/send`)).status).toBe(409);

    const analytics = await call(owner, 'get', '/sales/ai/analytics?days=7');
    expect(analytics.body).toMatchObject({ draftsSent: 1, draftsDiscarded: 1, orders: 2, handoffs: 1 });
  });

  it('keeps every company apart and reports a stopped model server', async () => {
    const convId = (await prisma.salesConversation.findFirstOrThrow({ where: { companyId, customerName: 'Srey' } })).id;
    expect([403, 404]).toContain((await panel(convId, outsider)).status);
    expect((await call(outsider, 'get', `/sales/ai/conversations/${convId}`, undefined, otherCompanyId)).status).toBe(404);
    expect((await call(outsider, 'get', '/sales/ai/activity', undefined, otherCompanyId)).body.items).toEqual([]);

    Object.assign(config.aiAgent, { ollamaUrl: 'http://127.0.0.1:9' });
    const st = await call(owner, 'get', '/sales/ai/status');
    expect(st.body.llm.reachable).toBe(false);
    const asked = await call(seller, 'post', `/sales/ai/conversations/${convId}/ask?wait=1`);
    expect(asked.body.turn.status).toBe('FAILED');
    expect(asked.body.turn.error).toContain('not reachable');
    Object.assign(config.aiAgent, { ollamaUrl: `http://127.0.0.1:${(llm.address() as AddressInfo).port}` });
  });
});

describe('AI Sales Agent helpers', () => {
  it('detects the language, cleans replies and finds hand-over words', () => {
    expect(scriptOf('សួស្តីបង តើមានអត់?')).toBe('km');
    expect(scriptOf('你好，有笔记本吗')).toBe('zh');
    expect(scriptOf('hi, any laptops?')).toBe('en');
    expect(cleanReply('Hi **there** [pay](https://x.y/z) www.bad.com\\uD127 ok <tool_call>{"name":"x"}</tool_call>')).toBe('Hi there pay  ok');
    expect(handoffKeyword('I want to speak to a real person', [])).toBe('real person');
    expect(handoffKeyword('ទូរស័ព្ទខូចហើយ', [])).toBe('ខូច');
    expect(handoffKeyword('wholesale price for 100 units', ['wholesale'])).toBe('wholesale');
    expect(handoffKeyword('do you have red?', [])).toBeNull();
    expect(toolCallsInText('<tool_call>{"name":"search_products","arguments":{"query":"phone"}}</tool_call>')).toEqual([{ function: { name: 'search_products', arguments: { query: 'phone' } } }]);
    expect(toolCallsInText('<tool_call>{"name":"rm_rf","arguments":{}}</tool_call>')).toEqual([]);
    expect(systemLines([{ type: 'PAY_LINK', status: 'PROPOSED', orderId: null }], 'en')).toEqual([]);
    expect(amountsIn('Only $450, or 2 for 880 USD; ១៨,០០០៛ for the bag; 16GB RAM')).toEqual([450, 880, 18000]);
    expect(ungroundedAmounts('តម្លៃ $៤៥០ ហើយ $430 បើបញ្ចុះ', '{"price":450,"total":430}')).toEqual([]);
    expect(ungroundedAmounts('From $500 to $1,200', '{"price":450}')).toEqual([500, 1200]);
    expect(ungroundedAmounts('2 for $900, or 3 for $1,350', '{"price":450,"stock":5}')).toEqual([]);
    expect(ungroundedAmounts('only $10', '{"price":450,"stock":5}')).toEqual([10]);
    expect(replyLanguage(['សួស្តីបង តើមានអត់?', 'ok'])).toBe('km');
    expect(replyLanguage(['សួស្តីបង តើមានអត់?', 'OK, I will take the Dell please'])).toBe('en');
    expect(replyLanguage(['👍'])).toBe('en');
    const before = ['The Dell Latitude costs $450 and we have 3 in stock. Would you like one?'];
    expect(repeatsEarlier('The Dell Latitude costs $450 and we have 3 in stock. Would you like one?', before)).toBe(true);
    expect(repeatsEarlier('Thank you Dara! Your order for the Dell Latitude is ready.', before)).toBe(false);
    for (const said of ['Great choice, Dara! Your payment has been confirmed.', "We've received your payment, thanks!", 'Your order is now paid.', 'Payment received 🎉', 'អរគុណបង យើងបានទទួលប្រាក់ហើយ។', 'ការទូទាត់របស់បងបានជោគជ័យ។', '谢谢，已收到您的付款。', '支付成功！']) {
      expect(claimsPayment(said), said).toBe(true);
    }
    for (const ask of ['តើអ្នកមានទំនិញអ្វីខ្លះ?', 'សុំជួយទំលាក់បញ្ជីផលិតផលបន្តិច', 'What do you sell?', 'show me your products', 'send me the price list', '你们有什么产品？']) {
      expect(asksForCatalogue(ask), ask).toBe(true);
    }
    for (const ask of ['ខ្ញុំចង់ទិញទឹកដោះគោ', 'do you have red?', 'Hello bong!!!']) expect(asksForCatalogue(ask), ask).toBe(false);
    expect(inventedNames('ឡើងវិញមាន Khmer PenPal Water Purifier Model A200 ID 001', 'Khmer PenPal {"name":"Arabica 100g"}', 'km')).toEqual(['A200', 'ID 001', 'Water', 'Purifier']);
    expect(inventedNames('The Dell has 256GB and a Core i7.', '{"name":"Dell Latitude 5490 16GB 512GB","summary":"Business laptop, Intel i5"}', 'en')).toEqual(['256GB', 'i7']);
    expect(inventedNames('Delivery within 24h, 2pcs max, Arabica 100g.', 'Free delivery within 24 hours {"name":"Arabica 100g"}', 'en')).toEqual([]);
    expect(dropForeignScript('សូមអរគុណ! អ្នកចង់ទិញទំនិញមួយដែរឬ? DHA mile ត្រូវបានលក់ $25.00 ហើយមាន剩馀2件。Arabica 100g 已经售罄。', 'km')).toBe('សូមអរគុណ! អ្នកចង់ទិញទំនិញមួយដែរឬ?');
    expect(dropForeignScript('DHA mile 的价格是 $25.00 一袋。请查看下方链接购买：', 'en')).toBe('');
    expect(cleanReply('Here you go:\n\n• DHA 米 — $25.00，仅剩2件\n🧾 Order X\n[](')).toBe('Here you go:');
    expect(cleanReply('Please pay now.\n\nKHQR payment link: https://x/pay/1\n-payment link-\n\nThanks!')).toBe('Please pay now.\n\nThanks!');
    expect(cleanReply('We have DHA mile.\n\n  ![](http://x/a.jpg) ![photo](http://x/b.jpg)\n  !!\nWhich one?')).toBe('We have DHA mile.\n\nWhich one?');
    expect(asksForCatalogue('List product for me')).toBe(true);
    const card = (productId: string, name: string, price: number) => ({ productId, name, nameKm: null, price, currency: 'USD', stock: 2, url: '' });
    const shop = [card('dha', 'DHA mile', 25), card('ara', 'Arabica 100g', 10)];
    const summary = 'Sure, you want to buy 1 box of DHA Mile for a total of $25. Is that correct? Please provide your name and phone number.\n\n• DHA mile — $25.00 · only 2 left\n  http://x/p/1';
    expect(orderFromSummary(summary, shop)).toEqual({ productId: 'dha', quantity: 1 });
    expect(orderFromSummary('So 2 DHA mile, $25 each, total $50. Correct?', shop)).toEqual({ productId: 'dha', quantity: 2 });
    expect(orderFromSummary('2 DHA mile with 5% off: $47.50. OK?', shop)).toBeNull();
    expect(orderFromSummary('DHA mile and Arabica 100g, total $35?', shop)).toBeNull();
    expect(orderFromSummary('DHA mile plus delivery, total $27?', shop)).toBeNull();
    expect(contactFrom('My name is Mana, Address: Home A09, Phum Ang, Pur Senchey, Chaom Chau 3, Phnom Penh, Tel: 010334090')).toEqual({
      name: 'Mana',
      phone: '010334090',
      address: 'Home A09, Phum Ang, Pur Senchey, Chaom Chau 3, Phnom Penh',
    });
    expect(contactFrom('ឈ្មោះ សុខា លេខ ០១២ ៣៤៥ ៦៧៨')).toEqual({ name: 'សុខា', phone: '012 345 678', address: null });
    expect(claimsOrder('Perfect, Dara! Your order is confirmed with one Dell Latitude 5490 for $450.')).toBe(true);
    expect(claimsOrder("Once you confirm, I'll place the order.")).toBe(false);
    expect(claimsPayLink("Here's the payment link: [KHQR Payment Link]")).toBe(true);
    expect(claimsPayLink('Please scan the QR code to complete your payment.')).toBe(true);
    expect(claimsPayLink("Once you say yes, I'll send you the payment link.")).toBe(false);
    expect(cleanReply("Here's the payment link: [KHQR Payment Link] thanks")).toBe("Here's the payment link:  thanks");
    for (const said of ["Please pay with the link; I'll confirm once the bank verifies it.", 'The shop confirms your payment when the bank shows it.', 'Thank you! We will check and confirm your payment soon.', 'Once it is paid we deliver within 24 hours.', 'សូមបង់ប្រាក់តាម KHQR។ យើងនឹងបញ្ជាក់នៅពេលធនាគារបង្ហាញ។', '银行确认后我们会通知您。']) {
      expect(claimsPayment(said), said).toBe(false);
    }
  });
});
