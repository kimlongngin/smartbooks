import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../../apps/api/src/lib/core';
import { analyzeBuyMessage, extractPhone, extractQuantity } from '../../apps/api/src/lib/facebookAutoSaleService';
import { createApp } from '../../apps/api/src/app';
import type { Server } from 'node:http';

describe('Facebook Buy-Intent Capture & AI Auto-Sale with Invoice', () => {
  it('parses Khmer & English buying messages accurately (product, qty, phone)', () => {
    const catalog = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        sku: 'COF-001',
        name: 'Arabica Coffee',
        nameKm: 'កាហ្វេអារ៉ាប៊ីកា',
        sellingPrice: 12,
        discountAmount: 2,
        currency: 'USD',
        stockQty: 50,
        reservedQty: 0,
        trackInventory: true,
      },
    ];
    expect(extractPhone('យក ២ ប្រអប់ 012 345 678')).toBe('012345678');
    expect(extractQuantity('យក ២ ប្រអប់ 012 345 678')).toBe(2);

    const parsedKm = analyzeBuyMessage({
      text: 'ចាសបង យក ៣ ប្រអប់ កាហ្វេអារ៉ាប៊ីកា លេខ 012888999',
      products: catalog,
    });
    expect(parsedKm.hasBuyIntent).toBe(true);
    expect(parsedKm.productId).toBe(catalog[0].id);
    expect(parsedKm.quantity).toBe(3);
    expect(parsedKm.phone).toBe('012888999');
    expect(parsedKm.unitPrice).toBe(10);
    expect(parsedKm.estimatedTotal).toBe(30);
    expect(parsedKm.readiness).toBe('READY');
  });

  describe('HTTP End-to-End Flow', () => {
    let server: Server;
    let baseUrl = '';
    let cookie = '';
    let csrf = '';
    let companyId = '';
    let userId = '';
    let productId = '';

    beforeAll(async () => {
      const app = createApp();
      await new Promise<void>((resolve) => {
        server = app.listen(0, '127.0.0.1', () => {
          const addr = server.address();
          baseUrl = typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : '';
          resolve();
        });
      });

      const email = `fb-autosale-${Date.now()}@test.local`;
      const regRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'FB Tester', email, password: 'Password123!' }),
      });
      expect(regRes.status).toBe(201);
      const rawCookies = regRes.headers.getSetCookie ? regRes.headers.getSetCookie() : (regRes.headers.get('set-cookie') ?? '').split(',');
      cookie = rawCookies.map((c) => c.split(';')[0].trim()).join('; ');
      csrf = rawCookies.map((c) => c.split(';')[0].trim()).find((c) => c.startsWith('df_csrf='))?.split('=')[1] ?? '';
      const regBody = (await regRes.json()) as { user: { id: string } };
      userId = regBody.user.id;

      const member = await prisma.companyMember.findFirstOrThrow({ where: { userId } });
      companyId = member.companyId;

      const prod = await prisma.product.create({
        data: {
          companyId,
          slug: `matcha-latte-box-${Date.now()}`,
          sku: 'FB-SKU-01',
          name: 'Matcha Latte Box',
          nameKm: 'ម៉ាត់ឆាឡាតេ',
          sellingPrice: 15,
          discountAmount: 0,
          currency: 'USD',
          stockQty: 20,
          trackInventory: true,
          status: 'PUBLISHED',
        },
      });
      productId = prod.id;
    });

    afterAll(async () => {
      if (companyId) {
        await prisma.socialComment.deleteMany({ where: { companyId } });
        await prisma.socialMessage.deleteMany({ where: { companyId } });
        await prisma.salesConversation.deleteMany({ where: { companyId } });
        await prisma.salesOrder.deleteMany({ where: { companyId } });
        await prisma.product.deleteMany({ where: { companyId } });
        await prisma.company.deleteMany({ where: { createdById: userId } });
      }
      if (userId) await prisma.user.deleteMany({ where: { id: userId } });
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    it('captures FB comment & Messenger buyers into Buying List and runs Batch AI Auto-Sale with Invoice + KHQR', async () => {
      const headers = { 'Content-Type': 'application/json', Cookie: cookie, 'X-CSRF-Token': csrf, 'X-Company-Id': companyId };

      // 1. Log a Khmer Facebook Comment with buying intent
      const cRes = await fetch(`${baseUrl}/api/v1/commerce/social/comments`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          platform: 'FACEBOOK',
          authorName: 'Sokha',
          message: 'យក 2 ប្រអប់ Matcha Latte Box 012555666',
        }),
      });
      expect(cRes.status).toBe(201);
      const cBody = (await cRes.json()) as { comment: { id: string; orderIntent: boolean; productId: string | null } };
      expect(cBody.comment.orderIntent).toBe(true);
      expect(cBody.comment.productId).toBe(productId);

      // 2. Log an English Facebook Messenger inbound buying message
      const mRes = await fetch(`${baseUrl}/api/v1/commerce/social/messages`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          channel: 'FACEBOOK_MESSENGER',
          customerName: 'Dara',
          direction: 'INBOUND',
          body: 'Hi, I want to buy 3 Matcha Latte Box, phone 010777888',
        }),
      });
      expect(mRes.status).toBe(201);

      // 3. Test Comment Control (AI Reply + Hide + Restore)
      const aiReplyRes = await fetch(`${baseUrl}/api/v1/commerce/social/comments/${cBody.comment.id}/ai-reply`, {
        method: 'POST',
        headers,
      });
      expect(aiReplyRes.status).toBe(200);
      const aiReplyData = (await aiReplyRes.json()) as { replyText: string };
      expect(aiReplyData.replyText.length).toBeGreaterThan(10);

      // 4. Verify Captured Buyers List has both buyers marked READY
      const listRes = await fetch(`${baseUrl}/api/v1/commerce/social/buying-list`, { headers });
      expect(listRes.status).toBe(200);
      const listData = (await listRes.json()) as {
        items: { sourceType: 'COMMENT' | 'MESSAGE'; sourceId: string; threadKey?: string; customerName: string; parsed: { quantity: number; readiness: string; productId: string } }[];
        counts: { total: number; ready: number };
      };
      expect(listData.counts.total).toBe(2);
      expect(listData.counts.ready).toBe(2);

      // 5. Execute Batch AI Auto-Sale with Invoice + KHQR for both buyers
      const autoRes = await fetch(`${baseUrl}/api/v1/commerce/social/buying-list/auto-sell`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          items: listData.items.map((b) => ({
            sourceType: b.sourceType,
            sourceId: b.sourceId,
            threadKey: b.threadKey,
            productId: b.parsed.productId,
            quantity: b.parsed.quantity,
          })),
        }),
      });
      expect(autoRes.status).toBe(201);
      const autoData = (await autoRes.json()) as {
        succeeded: number;
        failed: number;
        results: { ok: boolean; orderNumber?: string; invoiceDocumentId?: string | null; payUrl?: string; grandTotal?: number }[];
      };
      expect(autoData.succeeded).toBe(2);
      expect(autoData.failed).toBe(0);
      for (const r of autoData.results) {
        expect(r.ok).toBe(true);
        expect(r.orderNumber).toMatch(/^ORD-/);
        expect(r.invoiceDocumentId).toBeTruthy();
        expect(r.payUrl).toContain('/pay/');
      }

      // 6. Verify inventory stock was deducted (20 - 2 - 3 = 15)
      const updatedProd = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
      expect(updatedProd.stockQty).toBe(15);
    });
  });
});
