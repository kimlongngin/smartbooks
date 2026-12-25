/**
 * Live social inbox: customers write to the shop's Telegram bot, on Messenger, or comment on the Facebook Page;
 * the message lands in the Sales Inbox, the AI (per-channel rule) or a seller answers, and the answer goes back out
 * on the same platform. A fake Telegram + Graph API server and a fake AI model stand in for the real services.
 */
import crypto from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { config } from '../../apps/api/src/config';
import { prisma } from '../../apps/api/src/lib/core';
import { encryptToken } from '../../apps/api/src/lib/commerceEngine';
import { pollTelegramOnce } from '../../apps/api/src/lib/socialInbox';

const app = createApp();
const stamp = Date.now();
const BOT_ID = String(7_000_000 + (stamp % 1_000_000));
const TOKEN = `${BOT_ID}:AAH${'x'.repeat(32)}`;
const PAGE_ID = `5550${stamp % 100000}`;
const SECRET = 'test-app-secret';
const VERIFY = 'test-verify-token';

interface Call {
  path: string;
  body: Record<string, unknown>;
  auth?: string;
}

describe('Live social inbox: Telegram and Facebook in, replies out', () => {
  let fake: Server;
  let llm: Server;
  const calls: Call[] = [];
  let updates: Record<string, unknown>[] = [];
  let blockSends = false;
  let agent: ReturnType<typeof request.agent>;
  let csrf = '';
  let companyId = '';
  let tgAccountId = '';
  let fbAccountId = '';
  const saved = { ...config.aiAgent };
  const envBefore = { tg: process.env.TELEGRAM_API_BASE, meta: process.env.META_GRAPH_BASE, secret: process.env.META_APP_SECRET, verify: process.env.META_VERIFY_TOKEN };
  const h = () => ({ 'X-CSRF-Token': csrf, 'X-Company-Id': companyId });

  const tgMsg = (updateId: number, chatId: number, text: string, extra: Record<string, unknown> = {}) => ({
    update_id: updateId,
    message: { message_id: updateId * 10, date: Math.floor(Date.now() / 1000), chat: { id: chatId, type: 'private' }, from: { id: chatId, first_name: 'Dara', last_name: 'Kim', username: `dara${stamp}` }, text, ...extra },
  });
  const signed = (body: unknown) => {
    const raw = JSON.stringify(body);
    return { raw, sig: `sha256=${crypto.createHmac('sha256', SECRET).update(raw).digest('hex')}` };
  };
  const webhook = (body: unknown, sig?: string) => {
    const s = signed(body);
    return request(app).post('/api/v1/public/meta/webhook').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sig ?? s.sig).send(s.raw);
  };
  const conversation = (channel: string) => prisma.salesConversation.findFirstOrThrow({ where: { companyId, channel }, orderBy: { createdAt: 'desc' } });
  const until = async <T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 4000) => {
    const end = Date.now() + ms;
    for (;;) {
      const v = await fn();
      if (ok(v) || Date.now() > end) return v;
      await new Promise((r) => setTimeout(r, 50));
    }
  };

  beforeAll(async () => {
    fake = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const path = (req.url ?? '').split('?')[0];
        const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
        calls.push({ path: req.url ?? '', body, auth: req.headers.authorization });
        const json = (status: number, b: unknown) => {
          res.statusCode = status;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(b));
        };
        // Telegram Bot API
        if (path.startsWith(`/bot${TOKEN}/`)) {
          const method = path.split('/').pop();
          if (method === 'getMe') return json(200, { ok: true, result: { id: Number(BOT_ID), username: 'shop_bot', first_name: 'Shop' } });
          if (method === 'getChat') return json(200, { ok: true, result: { id: -100123, title: 'Shop channel', username: 'shopchannel', type: 'channel' } });
          if (method === 'getChatMember') return json(200, { ok: true, result: { status: 'administrator', can_post_messages: true } });
          if (method === 'deleteWebhook') return json(200, { ok: true, result: true });
          if (method === 'getUpdates') {
            const offset = Number(body.offset ?? 0);
            return json(200, { ok: true, result: updates.filter((u) => Number(u.update_id) >= offset) });
          }
          if (method === 'sendMessage') {
            if (blockSends) return json(403, { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' });
            return json(200, { ok: true, result: { message_id: 900 + calls.length } });
          }
          return json(404, { ok: false, description: 'unknown method' });
        }
        // Graph API
        if (path === `/${PAGE_ID}/subscribed_apps`) return json(200, { success: true });
        if (path === '/PSID-1') return json(200, { name: 'Sophea Chan' });
        if (path === `/${PAGE_ID}/messages`) return json(200, { recipient_id: 'PSID-1', message_id: `m_out_${calls.length}` });
        if (/^\/[^/]+\/comments$/.test(path)) return json(200, { id: `reply_${calls.length}` });
        return json(404, { error: { message: `no route ${path}` } });
      });
    });
    await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
    Object.assign(process.env, { TELEGRAM_API_BASE: base, META_GRAPH_BASE: base, META_APP_SECRET: SECRET, META_VERIFY_TOKEN: VERIFY });

    // The AI model: answers any customer with a short line.
    llm = createServer((req, res) => {
      if (req.url === '/api/tags') {
        res.setHeader('Content-Type', 'application/json');
        return res.end(JSON.stringify({ models: [{ name: 'qwen2.5:7b' }] }));
      }
      req.resume();
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ message: { role: 'assistant', content: 'Yes, we have it. $10 each.' } }));
      });
    });
    await new Promise<void>((r) => llm.listen(0, '127.0.0.1', r));
    Object.assign(config.aiAgent, { ollamaUrl: `http://127.0.0.1:${(llm.address() as AddressInfo).port}`, model: 'qwen2.5:7b', timeoutMs: 5000 });

    agent = request.agent(app);
    const reg = await agent.post('/api/v1/auth/register').send({ email: `live-inbox-${stamp}@nexora.test`, password: 'Password123!', name: 'Live Inbox Owner' });
    expect(reg.status).toBe(201);
    const raw = reg.headers['set-cookie'];
    const cookies = Array.isArray(raw) ? raw.map((c: string) => c.split(';')[0]).join('; ') : String(raw ?? '');
    csrf = (reg.headers['x-csrf-token'] as string) ?? cookies.match(/df_csrf=([^;]+)/)?.[1] ?? '';
    const comp = await agent.post('/api/v1/companies').set('X-CSRF-Token', csrf).send({ name: `Live Inbox Shop ${stamp}`, baseCurrency: 'USD' });
    companyId = comp.body.company.id;
  });

  afterAll(async () => {
    Object.assign(config.aiAgent, saved);
    for (const [k, v] of [['TELEGRAM_API_BASE', envBefore.tg], ['META_GRAPH_BASE', envBefore.meta], ['META_APP_SECRET', envBefore.secret], ['META_VERIFY_TOKEN', envBefore.verify]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await new Promise((r) => fake.close(r));
    await new Promise((r) => llm.close(r));
  });

  it('Telegram: messages to the bot come into the inbox once each; groups and channel posts do not', async () => {
    const tg = await agent.post('/api/v1/commerce/social/channels/telegram').set(h()).send({ botToken: TOKEN, chat: '@shopchannel' });
    expect(tg.status).toBe(201);
    tgAccountId = tg.body.account.id;
    expect(tg.body.account.inboxEnabled).toBe(false);

    const on = await agent.patch(`/api/v1/commerce/social/channels/${tgAccountId}/inbox`).set(h()).send({ enabled: true });
    expect(on.status).toBe(200);
    expect(on.body.account.inboxEnabled).toBe(true);
    expect(calls.some((c) => c.path.endsWith('/deleteWebhook'))).toBe(true);

    updates = [
      tgMsg(1, 4242, '/start'),
      { update_id: 2, message: { message_id: 20, date: 1, chat: { id: -100999, type: 'group' }, from: { id: 1 }, text: 'group chatter' } },
      tgMsg(3, 4242, 'Do you have Tea box?'),
    ];
    const first = await pollTelegramOnce();
    expect(first.received).toBe(2);
    const again = await pollTelegramOnce(); // same updates offered again: nothing new
    expect(again.received).toBe(0);
    expect((await prisma.socialAccount.findUniqueOrThrow({ where: { id: tgAccountId } })).inboxCursor).toBe('4');

    const conv = await conversation('TELEGRAM');
    expect(conv).toMatchObject({ threadKey: `tg:${BOT_ID}:4242`, customerName: 'Dara Kim', customerHandle: `@dara${stamp}`, status: 'NEW' });
    const msgs = await prisma.socialMessage.findMany({ where: { companyId, channel: 'TELEGRAM' }, orderBy: { createdAt: 'asc' } });
    expect(msgs.map((m) => m.body)).toEqual(['Hi 👋', 'Do you have Tea box?']);
  });

  it('a seller reply goes to the customer on Telegram; a blocked bot is shown as not delivered', async () => {
    const conv = await conversation('TELEGRAM');
    const sent = await agent.post(`/api/v1/sales/inbox/${conv.id}/reply`).set(h()).send({ text: 'Yes! $10 each.' });
    expect(sent.status).toBe(201);
    const out = calls.filter((c) => c.path.endsWith('/sendMessage')).at(-1)!;
    expect(out.body).toMatchObject({ chat_id: '4242', text: 'Yes! $10 each.' });

    blockSends = true;
    const failed = await agent.post(`/api/v1/sales/inbox/${conv.id}/reply`).set(h()).send({ text: 'Are you there?' });
    blockSends = false;
    expect(failed.status).toBe(201); // the reply is kept in the inbox
    const view = await agent.get(`/api/v1/sales/inbox/${conv.id}`).set(h());
    const outbound = view.body.timeline.filter((t: { direction: string }) => t.direction === 'OUTBOUND');
    expect(outbound.map((t: { delivery: string }) => t.delivery)).toEqual(['SENT', 'FAILED']);
    expect(outbound[1].deliveryError).toContain('blocked');
  });

  it('the AI answers on Telegram only when the Telegram rule says so, and its answer is sent to the customer', async () => {
    // Agent on, Telegram off: the customer's message waits for a person.
    const off = await agent.put('/api/v1/sales/ai/settings').set(h()).send({ enabled: true, mode: 'AUTO', channelRules: { TELEGRAM: { enabled: false, mode: 'AUTO' } } });
    expect(off.status).toBe(200);
    expect(off.body.settings.channelRules).toEqual({ TELEGRAM: { enabled: false, mode: 'AUTO' } });
    updates = [tgMsg(4, 4242, 'Price of Tea box?')];
    expect((await pollTelegramOnce()).received).toBe(1);
    await new Promise((r) => setTimeout(r, 300));
    const conv = await conversation('TELEGRAM');
    expect(await prisma.aiSalesTurn.count({ where: { conversationId: conv.id } })).toBe(0);

    // Telegram on, Suggest: a draft for the seller, nothing sent.
    await agent.put('/api/v1/sales/ai/settings').set(h()).send({ channelRules: { TELEGRAM: { enabled: true, mode: 'SUGGEST' } } });
    const sendsBefore = calls.filter((c) => c.path.endsWith('/sendMessage')).length;
    updates = [tgMsg(5, 4242, 'Still there?')];
    await pollTelegramOnce();
    const draft = await until(() => prisma.aiSalesTurn.findFirst({ where: { conversationId: conv.id }, orderBy: { createdAt: 'desc' } }), (t) => t?.status === 'DRAFT');
    expect(draft).toMatchObject({ mode: 'SUGGEST', status: 'DRAFT' });
    expect(calls.filter((c) => c.path.endsWith('/sendMessage')).length).toBe(sendsBefore);

    // Telegram on, Auto: the AI's answer reaches the customer on Telegram.
    await agent.put('/api/v1/sales/ai/settings').set(h()).send({ channelRules: { TELEGRAM: { enabled: true, mode: 'AUTO' } } });
    updates = [tgMsg(6, 4242, 'OK I want 2')];
    await pollTelegramOnce();
    const sentByAi = await until(
      async () => calls.filter((c) => c.path.endsWith('/sendMessage')).slice(sendsBefore),
      (l) => l.length > 0,
    );
    expect(sentByAi[0].body).toMatchObject({ chat_id: '4242', text: 'Yes, we have it. $10 each.' });
  });

  it('Facebook: the webhook checks the verify token and the signature', async () => {
    const ok = await request(app).get(`/api/v1/public/meta/webhook?hub.mode=subscribe&hub.verify_token=${VERIFY}&hub.challenge=abc123`);
    expect(ok.status).toBe(200);
    expect(ok.text).toBe('abc123');
    expect((await request(app).get('/api/v1/public/meta/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=x')).status).toBe(403);
    expect((await webhook({ object: 'page', entry: [] }, 'sha256=deadbeef')).status).toBe(401);
  });

  it('Facebook Messenger: a message comes in once, with the customer name, and the reply goes back to them', async () => {
    const page = await prisma.socialAccount.create({
      data: { companyId, platform: 'FACEBOOK_PAGE', pageId: PAGE_ID, pageName: 'Shop Page', accessTokenEncrypted: encryptToken('PAGE-TOKEN'), status: 'CONNECTED' },
    });
    fbAccountId = page.id;
    const on = await agent.patch(`/api/v1/commerce/social/channels/${fbAccountId}/inbox`).set(h()).send({ enabled: true });
    expect(on.status).toBe(200);
    expect(on.body.warning).toBeNull();
    expect(calls.some((c) => c.path.startsWith(`/${PAGE_ID}/subscribed_apps`) && c.auth === 'Bearer PAGE-TOKEN')).toBe(true);

    const event = { object: 'page', entry: [{ id: PAGE_ID, time: Date.now(), messaging: [{ sender: { id: 'PSID-1' }, recipient: { id: PAGE_ID }, timestamp: Date.now(), message: { mid: `mid-${stamp}`, text: 'Hello, is it in stock?' } }] }] };
    const r = await webhook(event);
    expect(r.status).toBe(200);
    expect(r.body.messages).toBe(1);
    expect((await webhook(event)).body.messages).toBe(0); // Meta sent it twice
    // Our own reply echoed back is not a customer message.
    expect((await webhook({ object: 'page', entry: [{ id: PAGE_ID, messaging: [{ sender: { id: PAGE_ID }, recipient: { id: 'PSID-1' }, message: { mid: 'echo', text: 'x', is_echo: true } }] }] })).body.messages).toBe(0);

    const conv = await conversation('FACEBOOK_MESSENGER');
    expect(conv).toMatchObject({ threadKey: `fb:${PAGE_ID}:PSID-1`, customerName: 'Sophea Chan' });
    await agent.put('/api/v1/sales/ai/settings').set(h()).send({ channelRules: { FACEBOOK_MESSENGER: { enabled: false, mode: 'SUGGEST' } } });
    const sent = await agent.post(`/api/v1/sales/inbox/${conv.id}/reply`).set(h()).send({ text: 'Yes, 3 left.' });
    expect(sent.status).toBe(201);
    const out = calls.filter((c) => c.path.startsWith(`/${PAGE_ID}/messages`)).at(-1)!;
    expect(out.body).toEqual({ recipient: { id: 'PSID-1' }, messaging_type: 'RESPONSE', message: { text: 'Yes, 3 left.' } });
    expect(out.auth).toBe('Bearer PAGE-TOKEN');
  });

  it('Facebook comments: a customer comment comes in, the page’s own does not, and the reply is posted under it', async () => {
    await agent.put('/api/v1/sales/ai/settings').set(h()).send({ channelRules: { FACEBOOK_COMMENT: { enabled: false, mode: 'SUGGEST' } } });
    const comment = (id: string, fromId: string, name: string, message: string) => ({
      object: 'page',
      entry: [{ id: PAGE_ID, changes: [{ field: 'feed', value: { item: 'comment', verb: 'add', comment_id: id, post_id: `${PAGE_ID}_1`, message, from: { id: fromId, name } } }] }],
    });
    expect((await webhook(comment(`c1-${stamp}`, 'U-77', 'Vanna Lim', 'How much?'))).body.comments).toBe(1);
    expect((await webhook(comment(`c1-${stamp}`, 'U-77', 'Vanna Lim', 'How much?'))).body.comments).toBe(0);
    expect((await webhook(comment(`c2-${stamp}`, PAGE_ID, 'Shop Page', 'Inbox us!'))).body.comments).toBe(0);

    const conv = await conversation('FACEBOOK_COMMENT');
    expect(conv).toMatchObject({ customerName: 'Vanna Lim', customerHandle: 'U-77' });
    const sent = await agent.post(`/api/v1/sales/inbox/${conv.id}/reply`).set(h()).send({ text: '$10, check your inbox.' });
    expect(sent.status).toBe(201);
    const out = calls.filter((c) => c.path.startsWith(`/c1-${stamp}/comments`)).at(-1)!;
    expect(out.body).toEqual({ message: '$10, check your inbox.' });
    const saved = await prisma.socialComment.findFirstOrThrow({ where: { companyId, externalId: `c1-${stamp}` } });
    expect(saved).toMatchObject({ deliveryStatus: 'SENT', replyText: '$10, check your inbox.' });
  });

  it('the phone sees each channel: its AI rule, whether messages come in, and what the AI did this week', async () => {
    const r = await agent.get('/api/v1/mobile/ai').set(h());
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ canManage: true, agent: { enabled: true, mode: 'AUTO', modelReady: true } });
    const ch = Object.fromEntries(r.body.channels.map((c: { channel: string }) => [c.channel, c]));
    expect(ch.TELEGRAM).toMatchObject({ supported: true, enabled: true, mode: 'AUTO', custom: true, receiving: true });
    expect(ch.TELEGRAM.accounts[0]).toMatchObject({ id: tgAccountId, inboxEnabled: true, inboxError: null });
    expect(ch.TELEGRAM.week.autoSent).toBeGreaterThanOrEqual(1);
    expect(ch.FACEBOOK_MESSENGER).toMatchObject({ enabled: false, custom: true, receiving: true });
    expect(ch.TIKTOK_COMMENT).toMatchObject({ supported: false, receiving: false });
    expect(r.body.week.answers).toBeGreaterThanOrEqual(2);
  });

  it('TikTok cannot be turned on, and only admins switch inboxes', async () => {
    const tt = await agent.post('/api/v1/commerce/social/channels/tiktok').set(h()).send({ username: '@shop' });
    expect((await agent.patch(`/api/v1/commerce/social/channels/${tt.body.account.id}/inbox`).set(h()).send({ enabled: true })).status).toBe(409);
    const off = await agent.patch(`/api/v1/commerce/social/channels/${tgAccountId}/inbox`).set(h()).send({ enabled: false });
    expect(off.body.account.inboxEnabled).toBe(false);
    updates = [tgMsg(7, 4242, 'hello?')];
    expect((await pollTelegramOnce()).bots).toBe(0);
  });
});
