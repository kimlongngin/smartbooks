import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { config } from '../../apps/api/src/config';
import { prisma } from '../../apps/api/src/lib/core';
import { runSocialSchedulerTick, isPublicUrl } from '../../apps/api/src/lib/socialPublisher';

/** One fake server plays Telegram Bot API, Meta Graph API and the Ollama model. */
interface Hit {
  path: string;
  body: string;
}
const hits: Hit[] = [];
let telegramFails = false;
let modelUp = true;
let stub: http.Server;

function startStub() {
  return new Promise<string>((resolve) => {
    stub = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks).toString('latin1');
        const path = req.url ?? '';
        hits.push({ path, body });
        const json = (code: number, data: unknown) => {
          res.writeHead(code, { 'content-type': 'application/json' });
          res.end(JSON.stringify(data));
        };
        // Telegram
        const tg = path.match(/^\/tg\/bot([^/]+)\/(\w+)$/);
        if (tg) {
          const [, token, method] = tg;
          if (token.startsWith('999')) return json(401, { ok: false, description: 'Unauthorized' });
          if (method === 'getMe') return json(200, { ok: true, result: { id: 42, username: 'shop_bot', first_name: 'Shop' } });
          if (method === 'getChat') {
            if (body.includes('nochannel')) return json(400, { ok: false, description: 'Bad Request: chat not found' });
            return json(200, { ok: true, result: { id: -1001234567890, title: 'Sokha Shop Channel', username: 'sokhashop', type: 'channel' } });
          }
          if (method === 'getChatMember') {
            const notAdmin = token.startsWith('777');
            return json(200, { ok: true, result: { status: notAdmin ? 'member' : 'administrator', can_post_messages: !notAdmin } });
          }
          if (telegramFails) return json(400, { ok: false, description: 'Bad Request: not enough rights to send photos' });
          if (method === 'sendMediaGroup') return json(200, { ok: true, result: [{ message_id: 77 }, { message_id: 78 }] });
          return json(200, { ok: true, result: { message_id: 55 } });
        }
        // Meta Graph
        if (path.startsWith('/graph/')) {
          if (path.endsWith('/photos')) return json(200, { id: 'photo1', post_id: '111_222' });
          if (path.endsWith('/feed')) return json(200, { id: '111_333' });
          if (path.endsWith('/videos')) return json(200, { id: 'vid9' });
        }
        // Ollama
        if (path === '/api/chat') {
          if (!modelUp) return json(500, { error: 'down' });
          return json(200, { message: { role: 'assistant', content: '🔥 Fresh Kampot pepper — $5.00! Order now 🛒 https://spam.example/x' } });
        }
        json(404, { error: 'unknown' });
      });
    });
    stub.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(stub.address() as AddressInfo).port}`));
  });
}

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082', 'hex');

describe('Social selling — post once to Telegram, Facebook Page and TikTok', () => {
  let agent: ReturnType<typeof request.agent>;
  let csrf = '';
  let companyId = '';
  let productId = '';
  let imageUrl = '';
  const ids: Record<string, string> = {};
  const savedOllama = config.aiAgent.ollamaUrl;
  const h = () => ({ 'X-CSRF-Token': csrf, 'X-Company-Id': companyId });
  const app = createApp();

  beforeAll(async () => {
    const base = await startStub();
    process.env.TELEGRAM_API_BASE = `${base}/tg`;
    process.env.META_GRAPH_BASE = `${base}/graph`;
    config.aiAgent.ollamaUrl = base;

    agent = request.agent(app);
    const reg = await agent.post('/api/v1/auth/register').send({ email: `social-${Date.now()}@nexora.test`, password: 'Password123!', name: 'Social Owner' });
    expect(reg.status).toBe(201);
    const raw = reg.headers['set-cookie'];
    const cookieStr = Array.isArray(raw) ? raw.map((c: string) => c.split(';')[0]).join('; ') : String(raw ?? '');
    csrf = (reg.headers['x-csrf-token'] as string) ?? cookieStr.match(/df_csrf=([^;]+)/)?.[1] ?? '';
    const comp = await agent.post('/api/v1/companies').set('X-CSRF-Token', csrf).send({ name: 'Sokha Social Shop', industry: 'Retail', baseCurrency: 'USD' });
    companyId = comp.body.company.id;
    const prod = await agent.post('/api/v1/commerce/products').set(h()).send({ sku: 'PEP-1', name: 'Kampot Pepper', sellingPrice: 5, purchaseCost: 2, stockQty: 50 });
    expect(prod.status).toBe(201);
    productId = prod.body.product.id;
    const up = await agent.post('/api/v1/commerce/media/upload').set(h()).attach('file', PNG, 'pepper.png');
    expect(up.status).toBe(201);
    imageUrl = up.body.url;
  });

  afterAll(async () => {
    config.aiAgent.ollamaUrl = savedOllama;
    delete process.env.TELEGRAM_API_BASE;
    delete process.env.META_GRAPH_BASE;
    await new Promise((r) => stub.close(r));
  });

  it('connects a Telegram channel only when the bot is an admin who can post', async () => {
    const bad = await agent.post('/api/v1/commerce/social/channels/telegram').set(h()).send({ botToken: 'not-a-token', chat: '@sokhashop' });
    expect(bad.status).toBe(400);
    const notAdmin = await agent.post('/api/v1/commerce/social/channels/telegram').set(h()).send({ botToken: `777001:${'a'.repeat(35)}`, chat: '@sokhashop' });
    expect(notAdmin.status).toBe(422);
    expect(notAdmin.body.error?.message ?? notAdmin.text).toMatch(/administrator/);
    const missing = await agent.post('/api/v1/commerce/social/channels/telegram').set(h()).send({ botToken: `123456:${'a'.repeat(35)}`, chat: 'nochannel' });
    expect(missing.status).toBe(422);

    const ok = await agent.post('/api/v1/commerce/social/channels/telegram').set(h()).send({ botToken: `123456:${'a'.repeat(35)}`, chat: 'https://t.me/sokhashop' });
    expect(ok.status).toBe(201);
    expect(ok.body.account).toMatchObject({ platform: 'TELEGRAM_CHANNEL', pageId: '@sokhashop', pageName: 'Sokha Shop Channel' });
    expect(JSON.stringify(ok.body)).not.toContain('a'.repeat(35)); // token never echoed
    ids.telegram = ok.body.account.id;
  });

  it('connects TikTok (assisted) and a Facebook Page', async () => {
    const tt = await agent.post('/api/v1/commerce/social/channels/tiktok').set(h()).send({ username: 'https://www.tiktok.com/@sokha.shop' });
    expect(tt.status).toBe(201);
    expect(tt.body.account).toMatchObject({ platform: 'TIKTOK', pageId: '@sokha.shop', publishMode: 'ASSISTED' });
    ids.tiktok = tt.body.account.id;
    const fb = await agent.post('/api/v1/commerce/social/accounts/connect-oauth').set(h()).send({ pageId: '111', pageName: 'Sokha FB', pageAccessToken: 'EAAB'.padEnd(40, 'x') });
    expect(fb.status).toBe(201);
    ids.facebook = fb.body.account.id;
    const list = await agent.get('/api/v1/commerce/social/channels').set(h());
    expect(list.body.items.map((a: { platform: string }) => a.platform).sort()).toEqual(['FACEBOOK_PAGE', 'TELEGRAM_CHANNEL', 'TIKTOK']);
    expect(list.body.tiktok.apiConfigured).toBe(false);
  });

  it('writes captions per platform with the AI model, without links; falls back to templates when the model is down', async () => {
    const ai = await agent.post('/api/v1/commerce/social/ai-captions').set(h()).send({ productIds: [productId], lang: 'en' });
    expect(ai.status).toBe(200);
    expect(ai.body.source).toBe('AI');
    expect(ai.body.captions.TELEGRAM_CHANNEL).toContain('Kampot pepper');
    expect(ai.body.captions.TELEGRAM_CHANNEL).not.toContain('spam.example');
    modelUp = false;
    const tpl = await agent.post('/api/v1/commerce/social/ai-captions').set(h()).send({ productIds: [productId], lang: 'both', platforms: ['TIKTOK'] });
    modelUp = true;
    expect(tpl.body.source).toBe('TEMPLATE');
    expect(tpl.body.captions.TIKTOK).toContain('$5.00');
    expect(tpl.body.captions.TIKTOK).toMatch(/#fyp/);
  });

  it('refuses TikTok without media', async () => {
    const r = await agent.post('/api/v1/commerce/social/campaigns').set(h()).send({ accountIds: [ids.tiktok], caption: 'Hello', productIds: [productId] });
    expect(r.status).toBe(422);
  });

  it('posts once to all three: Telegram photo + Facebook photo published, TikTok ready to post — each with its own tracked link', async () => {
    hits.length = 0;
    const r = await agent
      .post('/api/v1/commerce/social/campaigns')
      .set(h())
      .send({
        name: 'Pepper week',
        accountIds: [ids.telegram, ids.facebook, ids.tiktok],
        caption: 'Kampot pepper <b>fresh</b> — $5',
        captions: { TIKTOK: 'Pepper! link in bio #fyp' },
        imageUrls: [imageUrl],
        productIds: [productId],
      });
    expect(r.status).toBe(201);
    const by = Object.fromEntries(r.body.posts.map((p: { socialAccount: { platform: string } }) => [p.socialAccount.platform, p]));
    expect(by.TELEGRAM_CHANNEL.status).toBe('PUBLISHED');
    expect(by.TELEGRAM_CHANNEL.externalPostUrl).toBe('https://t.me/sokhashop/55');
    expect(by.FACEBOOK_PAGE.status).toBe('PUBLISHED');
    expect(by.FACEBOOK_PAGE.externalPostUrl).toBe('https://www.facebook.com/111_222');
    expect(by.TIKTOK.status).toBe('READY_TO_POST');
    expect(by.TIKTOK.caption).toBe('Pepper! link in bio #fyp');
    const codes = r.body.posts.map((p: { trackingCode: string }) => p.trackingCode);
    expect(new Set(codes).size).toBe(3);
    expect(by.TELEGRAM_CHANNEL.orderLink).toMatch(new RegExp(`/p/${productId}\\?src=${by.TELEGRAM_CHANNEL.trackingCode}$`));

    const tgHit = hits.find((x) => x.path.endsWith('/sendPhoto'))!;
    expect(tgHit.body).toContain('Kampot pepper &lt;b&gt;fresh&lt;/b&gt;'); // owner text is escaped for Telegram HTML
    expect(tgHit.body).toContain(`src=${by.TELEGRAM_CHANNEL.trackingCode}`);
    expect(tgHit.body).toContain('\x89PNG'); // uploaded bytes, not a localhost URL
    expect(tgHit.body).not.toContain('inline_keyboard'); // a localhost link can't be a Telegram button
    const fbHit = hits.find((x) => x.path === '/graph/111/photos')!;
    expect(fbHit.body).toContain('name="source"');
    expect(fbHit.body).toContain(`src=${by.FACEBOOK_PAGE.trackingCode}`);
    ids.tgPost = by.TELEGRAM_CHANNEL.id;
    ids.tgCode = by.TELEGRAM_CHANNEL.trackingCode;
    ids.ttPost = by.TIKTOK.id;
  });

  it('counts link clicks and attributes the order to the channel that brought it', async () => {
    const pub = request(app);
    expect((await pub.post(`/api/v1/public/commerce/track/${ids.tgCode}`)).status).toBe(204);
    await pub.post(`/api/v1/public/commerce/track/${ids.tgCode}`);
    await pub.post('/api/v1/public/commerce/track/bad!code');
    const ord = await pub.post(`/api/v1/public/commerce/products/${productId}/order`).send({ customerName: 'Dara', customerPhone: '012345678', quantity: 3, src: ids.tgCode });
    expect(ord.status).toBe(201);
    const order = await prisma.salesOrder.findFirstOrThrow({ where: { companyId, orderNumber: ord.body.orderNumber } });
    expect(order.socialPostId).toBe(ids.tgPost);
    expect(order.notes).toContain('Source: Telegram (Sokha Shop Channel)');
    // a code from another company is ignored
    const other = await pub.post(`/api/v1/public/commerce/products/${productId}/order`).send({ customerName: 'Bora', customerPhone: '012345679', src: 'zzzzzzzz' });
    expect((await prisma.salesOrder.findFirstOrThrow({ where: { companyId, orderNumber: other.body.orderNumber } })).socialPostId).toBeNull();

    const perf = await agent.get('/api/v1/commerce/social/performance').set(h());
    expect(perf.status).toBe(200);
    const tg = perf.body.channels.find((c: { platform: string }) => c.platform === 'TELEGRAM_CHANNEL');
    expect(tg).toMatchObject({ clicks: 2, orders: 1, revenue: 15, conversionPct: 50 });
    expect(perf.body.best).toBe('TELEGRAM_CHANNEL');
  });

  it('records an assisted TikTok post once the owner posted it in the app', async () => {
    const bad = await agent.post(`/api/v1/commerce/social/posts/${ids.ttPost}/mark-posted`).set(h()).send({ externalPostUrl: 'https://evil.example/v/1' });
    expect(bad.status).toBe(422);
    const ok = await agent.post(`/api/v1/commerce/social/posts/${ids.ttPost}/mark-posted`).set(h()).send({ externalPostUrl: 'https://www.tiktok.com/@sokha.shop/video/7312345678901234567' });
    expect(ok.status).toBe(200);
    expect(ok.body.post.status).toBe('PUBLISHED');
    const again = await agent.post(`/api/v1/commerce/social/posts/${ids.ttPost}/mark-posted`).set(h()).send({});
    expect(again.status).toBe(409);
  });

  it('shows Telegram errors on the post and retries cleanly', async () => {
    telegramFails = true;
    const r = await agent.post('/api/v1/commerce/social/campaigns').set(h()).send({ accountIds: [ids.telegram], caption: 'Album', imageUrls: [imageUrl, imageUrl], productIds: [productId] });
    telegramFails = false;
    const post = r.body.posts[0];
    expect(post.status).toBe('FAILED');
    expect(post.errorLog).toMatch(/not enough rights/);
    const retry = await agent.post(`/api/v1/commerce/social/posts/${post.id}/publish`).set(h()).send({});
    expect(retry.status).toBe(200);
    expect(retry.body.post.status).toBe('PUBLISHED');
    expect(retry.body.post.externalPostUrl).toBe('https://t.me/sokhashop/77'); // album → first message
    expect((await agent.post(`/api/v1/commerce/social/posts/${post.id}/publish`).set(h()).send({})).status).toBe(409);
  });

  it('publishes scheduled posts when they fall due', async () => {
    const at = new Date(Date.now() + 3600_000).toISOString();
    const r = await agent.post('/api/v1/commerce/social/campaigns').set(h()).send({ accountIds: [ids.telegram, ids.facebook], caption: 'Weekend promo', scheduledAt: at });
    expect(r.status).toBe(201);
    expect(r.body.posts.every((p: { status: string }) => p.status === 'SCHEDULED')).toBe(true);
    const early = await runSocialSchedulerTick(new Date());
    expect(early.published).toBe(0);
    const tick = await runSocialSchedulerTick(new Date(Date.now() + 2 * 3600_000));
    expect(tick.published).toBeGreaterThanOrEqual(2);
    const after = await prisma.socialPost.findMany({ where: { campaignId: r.body.campaignId } });
    expect(after.every((p) => p.status === 'PUBLISHED')).toBe(true);
    expect(hits.some((x) => x.path === '/graph/111/feed' && x.body.includes('Weekend+promo'))).toBe(true);
  });

  it('only treats real internet addresses as linkable', () => {
    expect(isPublicUrl('http://localhost:5173/p/x')).toBe(false);
    expect(isPublicUrl('http://192.168.1.5/p/x')).toBe(false);
    expect(isPublicUrl('https://shop.example.com/p/x')).toBe(true);
  });
});
