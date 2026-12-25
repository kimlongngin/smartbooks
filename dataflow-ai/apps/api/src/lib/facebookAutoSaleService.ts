import { prisma, HttpError } from './core';
import { createSalesOrder } from './salesOrderService';
import { ensurePaymentLinkToken, publicWebUrl } from './payLinks';
import { commentThread, findConversation, markWon, recordOutbound, type InboxChannel, INBOX_CHANNELS } from './salesInboxEngine';
import { decryptToken } from './commerceEngine';

/**
 * Facebook Buy-Intent Capture & AI Auto-Sale Engine
 *
 * - Parses incoming Facebook Comments & Messenger Messages (Khmer, English, Chinese)
 * - Matches real company products from PostgreSQL (never invents products or prices)
 * - Extracts quantity, customer phone, and delivery address
 * - Powers the unified "Captured Buyers List" and 1-click / batch AI Auto-Sale with Invoice + KHQR pay link
 */

const KHMER_DIGITS = /[០-៩]/g;
const toLatinDigits = (s: string) => s.replace(KHMER_DIGITS, (d) => String(d.charCodeAt(0) - 0x17e0));

export const BUY_INTENT_RE =
  /(buy|order|take|want|get|send me|deliver|book|confirm|price|how much|inbox|dm|ទិញ|កម្ម៉ង់|យក|ដឹក|តម្លៃ|ប៉ុន្មាន|ផ្ញើ|បញ្ជាទិញ|ឆាត|买|下单|要|多少钱)/i;

export interface ParsedBuySignal {
  hasBuyIntent: boolean;
  productId: string | null;
  productName: string | null;
  productSku: string | null;
  unitPrice: number | null;
  currency: string;
  quantity: number;
  estimatedTotal: number | null;
  phone: string | null;
  address: string | null;
  readiness: 'READY' | 'NEEDS_PRODUCT' | 'CONVERTED';
}

export interface CatalogItemLite {
  id: string;
  sku: string;
  name: string;
  nameKm: string | null;
  sellingPrice: number;
  discountAmount: number;
  currency: string;
  stockQty: number;
  reservedQty: number;
  trackInventory: boolean;
}

export function extractPhone(text: string): string | null {
  const t = toLatinDigits(text);
  const m = t.match(/(?:\+?855[\s-]?|0)\d{1,2}[\s-]?\d{3}[\s-]?\d{3,4}(?!\d)/);
  return m ? m[0].replace(/\s+/g, '').trim() : null;
}

export function extractQuantity(text: string): number {
  const t = toLatinDigits(text);
  // Strip phone numbers before looking for quantities so digits in 012345678 aren't misread
  const noPhone = t.replace(/(?:\+?855[\s-]?|0)\d{1,2}[\s-]?\d{3}[\s-]?\d{3,4}(?!\d)/g, ' ');
  const patterns = [
    /(?:x|×)\s*(\d{1,3})\b/i,
    /\b(\d{1,3})\s*(?:x|×|pcs?|pieces?|box(?:es)?|packs?|bottles?|sets?|units?|items?|cartons?|កេស|ប្រអប់|ដប|កញ្ចប់|ឈុត|គ្រឿង|ដើម|件|盒|瓶|个)\b/i,
    /(?:យក|ទិញ|កម្ម៉ង់|buy|order|take|want|要|买)\s*(\d{1,3})\b/i,
  ];
  for (const re of patterns) {
    const m = noPhone.match(re);
    if (m) {
      const n = Number(m[1]);
      if (Number.isInteger(n) && n >= 1 && n <= 200) return n;
    }
  }
  return 1;
}

export function extractAddress(text: string): string | null {
  const m = text.match(/(?:address|addr|location|deliver(?:y)? to|អាសយដ្ឋាន|ទីតាំង|ដឹកទៅ|地址)\s*[:：-]?\s*([^\n,]{4,120})/i);
  return m ? m[1].trim() : null;
}

export function matchCatalogProduct(text: string, products: CatalogItemLite[], fallbackProductId?: string | null): CatalogItemLite | null {
  if (fallbackProductId) {
    const exact = products.find((p) => p.id === fallbackProductId);
    if (exact) return exact;
  }
  const hay = toLatinDigits(text).toLowerCase();
  let best: { p: CatalogItemLite; score: number } | null = null;
  for (const p of products) {
    let score = 0;
    const skuL = p.sku.toLowerCase();
    const nameL = p.name.toLowerCase();
    const kmL = (p.nameKm ?? '').trim().toLowerCase();
    if (skuL.length >= 3 && hay.includes(skuL)) score += 10;
    if (nameL.length >= 2 && hay.includes(nameL)) score += 8;
    if (kmL.length >= 2 && hay.includes(kmL)) score += 8;
    // Word-level match for multi-word product names (e.g. "Arabica Coffee 500g" -> "arabica" or "coffee")
    const words = nameL.split(/[\s\-_/()]+/).filter((w) => w.length >= 3);
    for (const w of words) {
      if (hay.includes(w)) score += 3;
    }
    if (score > 0 && (!best || score > best.score)) {
      best = { p, score };
    }
  }
  return best?.p ?? null;
}

export function analyzeBuyMessage(params: {
  text: string;
  products: CatalogItemLite[];
  fallbackProductId?: string | null;
  fallbackPhone?: string | null;
  alreadyConverted?: boolean;
}): ParsedBuySignal {
  const hasBuyIntent = BUY_INTENT_RE.test(params.text) || Boolean(extractPhone(params.text));
  const matched = matchCatalogProduct(params.text, params.products, params.fallbackProductId);
  const quantity = extractQuantity(params.text);
  const phone = extractPhone(params.text) || params.fallbackPhone || null;
  const address = extractAddress(params.text);
  const unitPrice = matched ? Math.max(0, Math.round((matched.sellingPrice - matched.discountAmount) * 100) / 100) : null;
  const estimatedTotal = unitPrice !== null ? Math.round(unitPrice * quantity * 100) / 100 : null;
  const readiness: ParsedBuySignal['readiness'] = params.alreadyConverted
    ? 'CONVERTED'
    : matched
      ? 'READY'
      : 'NEEDS_PRODUCT';

  return {
    hasBuyIntent,
    productId: matched?.id ?? null,
    productName: matched?.name ?? null,
    productSku: matched?.sku ?? null,
    unitPrice,
    currency: matched?.currency ?? 'USD',
    quantity,
    estimatedTotal,
    phone,
    address,
    readiness,
  };
}

export interface CapturedBuyerItem {
  id: string;
  sourceType: 'COMMENT' | 'MESSAGE';
  sourceId: string;
  threadKey?: string;
  platform: string;
  customerName: string;
  customerPhone: string | null;
  message: string;
  status: string;
  createdAt: Date;
  linkedOrderId: string | null;
  orderNumber: string | null;
  invoiceDocumentId: string | null;
  payUrl: string | null;
  parsed: ParsedBuySignal;
}

/** Builds the unified Captured Buyers List across Facebook Comments & Messenger Messages for a company. */
export async function buildCapturedBuyersList(companyId: string): Promise<CapturedBuyerItem[]> {
  const [products, comments, messages] = await Promise.all([
    prisma.product.findMany({
      where: { companyId, status: 'PUBLISHED' },
      select: { id: true, sku: true, name: true, nameKm: true, sellingPrice: true, discountAmount: true, currency: true, stockQty: true, reservedQty: true, trackInventory: true },
      take: 300,
    }),
    prisma.socialComment.findMany({
      where: { companyId, status: { not: 'HIDDEN' } },
      orderBy: { createdAt: 'desc' },
      take: 150,
    }),
    prisma.socialMessage.findMany({
      where: { companyId, direction: 'INBOUND' },
      orderBy: { createdAt: 'desc' },
      take: 250,
    }),
  ]);

  const linkedOrderIds = new Set<string>();
  for (const c of comments) if (c.linkedOrderId) linkedOrderIds.add(c.linkedOrderId);
  for (const m of messages) if (m.linkedOrderId) linkedOrderIds.add(m.linkedOrderId);

  const orders = linkedOrderIds.size
    ? await prisma.salesOrder.findMany({
        where: { companyId, id: { in: [...linkedOrderIds] } },
        select: { id: true, orderNumber: true, invoiceDocumentId: true, paymentLinkToken: true },
      })
    : [];
  const orderById = new Map(orders.map((o) => [o.id, o]));

  const out: CapturedBuyerItem[] = [];

  for (const c of comments) {
    const parsed = analyzeBuyMessage({
      text: c.message,
      products,
      fallbackProductId: c.productId,
      fallbackPhone: c.authorPhone,
      alreadyConverted: c.status === 'CONVERTED' || Boolean(c.linkedOrderId),
    });
    if (!c.orderIntent && !parsed.hasBuyIntent && c.status !== 'CONVERTED') continue;
    const ord = c.linkedOrderId ? orderById.get(c.linkedOrderId) : null;
    out.push({
      id: `comment:${c.id}`,
      sourceType: 'COMMENT',
      sourceId: c.id,
      platform: c.platform,
      customerName: c.authorName,
      customerPhone: parsed.phone,
      message: c.message,
      status: c.status,
      createdAt: c.createdAt,
      linkedOrderId: c.linkedOrderId,
      orderNumber: ord?.orderNumber ?? null,
      invoiceDocumentId: ord?.invoiceDocumentId ?? null,
      payUrl: ord?.paymentLinkToken ? `${publicWebUrl()}/pay/${ord.paymentLinkToken}` : null,
      parsed,
    });
  }

  // Group inbound messages by threadKey so each buyer appears once with their combined intent text
  const byThread = new Map<string, typeof messages>();
  for (const m of messages) {
    const list = byThread.get(m.threadKey) ?? [];
    list.push(m);
    byThread.set(m.threadKey, list);
  }

  for (const [threadKey, msgs] of byThread.entries()) {
    const latest = msgs[0];
    const combinedText = msgs
      .slice(0, 5)
      .map((x) => x.body)
      .join(' ');
    const linkedOrderId = msgs.find((x) => x.linkedOrderId)?.linkedOrderId ?? null;
    const alreadyConverted = latest.status === 'CONVERTED' || Boolean(linkedOrderId);
    const parsed = analyzeBuyMessage({
      text: combinedText,
      products,
      fallbackProductId: msgs.find((x) => x.productId)?.productId ?? null,
      fallbackPhone: msgs.find((x) => x.customerPhone)?.customerPhone ?? null,
      alreadyConverted,
    });
    if (!parsed.hasBuyIntent && !alreadyConverted) continue;
    const ord = linkedOrderId ? orderById.get(linkedOrderId) : null;
    out.push({
      id: `message:${threadKey}`,
      sourceType: 'MESSAGE',
      sourceId: latest.id,
      threadKey,
      platform: latest.channel,
      customerName: latest.customerName,
      customerPhone: parsed.phone,
      message: latest.body,
      status: alreadyConverted ? 'CONVERTED' : latest.status,
      createdAt: latest.createdAt,
      linkedOrderId,
      orderNumber: ord?.orderNumber ?? null,
      invoiceDocumentId: ord?.invoiceDocumentId ?? null,
      payUrl: ord?.paymentLinkToken ? `${publicWebUrl()}/pay/${ord.paymentLinkToken}` : null,
      parsed,
    });
  }

  return out.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

/**
 * Executes AI Auto-Sale with Invoice & KHQR payment link for a captured buyer (Comment or Messenger thread).
 * Reuses createSalesOrder (stock deduction + invoice + GL posting) and sends a bilingual confirmation reply.
 */
export async function executeAutoSaleWithInvoice(params: {
  companyId: string;
  companyRole: string | null;
  isPlatformAdmin: boolean;
  actor: { id: string; name: string };
  sourceType: 'COMMENT' | 'MESSAGE';
  sourceId: string;
  threadKey?: string;
  productId?: string;
  quantity?: number;
  customerPhone?: string | null;
  customerAddress?: string | null;
  sendReply?: boolean;
}) {
  const products = await prisma.product.findMany({
    where: { companyId: params.companyId, status: 'PUBLISHED' },
    select: { id: true, sku: true, name: true, nameKm: true, sellingPrice: true, discountAmount: true, currency: true, stockQty: true, reservedQty: true, trackInventory: true },
    take: 300,
  });

  let customerName = 'Facebook Customer';
  let customerPhone = params.customerPhone ?? null;
  let customerAddress = params.customerAddress ?? null;
  let rawMessage = '';
  let channel: 'FACEBOOK' | 'INSTAGRAM' = 'FACEBOOK';
  let inboxChannel: InboxChannel = 'FACEBOOK_MESSENGER';
  let resolvedThreadKey = params.threadKey ?? '';
  let fallbackProductId: string | null = params.productId ?? null;

  if (params.sourceType === 'COMMENT') {
    const comment = await prisma.socialComment.findFirst({ where: { id: params.sourceId, companyId: params.companyId } });
    if (!comment) throw new HttpError(404, 'Comment not found');
    if (comment.linkedOrderId) {
      const existing = await prisma.salesOrder.findFirst({ where: { id: comment.linkedOrderId, companyId: params.companyId } });
      if (existing) {
        const tok = await ensurePaymentLinkToken(existing.id);
        return {
          alreadyConverted: true,
          orderId: existing.id,
          orderNumber: existing.orderNumber,
          invoiceDocumentId: existing.invoiceDocumentId,
          grandTotal: existing.grandTotal,
          currency: existing.currency,
          payUrl: `${publicWebUrl()}/pay/${tok}`,
        };
      }
    }
    customerName = comment.authorName;
    customerPhone = customerPhone || comment.authorPhone;
    rawMessage = comment.message;
    channel = comment.platform === 'INSTAGRAM' ? 'INSTAGRAM' : 'FACEBOOK';
    const th = commentThread(comment.platform, comment.authorName, comment.authorHandle);
    inboxChannel = th.channel;
    resolvedThreadKey = th.threadKey;
    fallbackProductId = fallbackProductId || comment.productId;
  } else {
    const msg = await prisma.socialMessage.findFirst({
      where: {
        companyId: params.companyId,
        ...(params.threadKey ? { threadKey: params.threadKey } : { id: params.sourceId }),
      },
      orderBy: { createdAt: 'desc' },
    });
    if (!msg) throw new HttpError(404, 'Message thread not found');
    resolvedThreadKey = msg.threadKey;
    const threadMsgs = await prisma.socialMessage.findMany({
      where: { companyId: params.companyId, threadKey: resolvedThreadKey, direction: 'INBOUND' },
      orderBy: { createdAt: 'desc' },
      take: 5,
    });
    const existingOrderId = threadMsgs.find((m) => m.linkedOrderId)?.linkedOrderId;
    if (existingOrderId) {
      const existing = await prisma.salesOrder.findFirst({ where: { id: existingOrderId, companyId: params.companyId } });
      if (existing) {
        const tok = await ensurePaymentLinkToken(existing.id);
        return {
          alreadyConverted: true,
          orderId: existing.id,
          orderNumber: existing.orderNumber,
          invoiceDocumentId: existing.invoiceDocumentId,
          grandTotal: existing.grandTotal,
          currency: existing.currency,
          payUrl: `${publicWebUrl()}/pay/${tok}`,
        };
      }
    }
    customerName = msg.customerName;
    customerPhone = customerPhone || threadMsgs.find((m) => m.customerPhone)?.customerPhone || null;
    rawMessage = threadMsgs.map((m) => m.body).join(' ');
    channel = msg.channel === 'INSTAGRAM_DM' ? 'INSTAGRAM' : 'FACEBOOK';
    inboxChannel = INBOX_CHANNELS.includes(msg.channel as InboxChannel) ? (msg.channel as InboxChannel) : 'FACEBOOK_MESSENGER';
    fallbackProductId = fallbackProductId || threadMsgs.find((m) => m.productId)?.productId || null;
  }

  const parsed = analyzeBuyMessage({
    text: rawMessage,
    products,
    fallbackProductId,
    fallbackPhone: customerPhone,
  });

  const targetProduct = products.find((p) => p.id === (params.productId || parsed.productId));
  if (!targetProduct) {
    throw new HttpError(400, 'Could not auto-detect which product this buyer wants. Please select a product and retry.');
  }
  const qty = Math.max(1, Math.min(500, params.quantity ?? parsed.quantity));
  const unitPrice = Math.max(0, Math.round((targetProduct.sellingPrice - targetProduct.discountAmount) * 100) / 100);
  const finalPhone = customerPhone || parsed.phone;
  const finalAddress = customerAddress || parsed.address;

  const order = await createSalesOrder({
    companyId: params.companyId,
    companyRole: (params.companyRole || 'MEMBER') as never,
    isPlatformAdmin: params.isPlatformAdmin,
    actor: params.actor,
    idempotencyKey: `fb-autosale:${params.sourceType}:${params.sourceType === 'COMMENT' ? params.sourceId : resolvedThreadKey}`,
    input: {
      customerName,
      customerPhone: finalPhone,
      customerAddress: finalAddress,
      channel,
      currency: targetProduct.currency === 'KHR' ? 'KHR' : 'USD',
      discountAmount: 0,
      taxRatePct: 0,
      confirmImmediately: true,
      generateInvoice: true,
      notes: `AI Auto-Sale from Facebook ${params.sourceType.toLowerCase()}: "${rawMessage.slice(0, 140)}"`,
      items: [
        {
          productId: targetProduct.id,
          productName: targetProduct.name,
          sku: targetProduct.sku,
          quantity: qty,
          unitPrice,
        },
      ],
    },
  });

  const payToken = await ensurePaymentLinkToken(order.id);
  const payUrl = `${publicWebUrl()}/pay/${payToken}`;
  const totalStr = order.currency === 'KHR' ? `${Math.round(order.grandTotal).toLocaleString('en-US')}៛` : `$${order.grandTotal.toFixed(2)}`;
  const isKhmer = /[ក-៿]/.test(rawMessage);
  const autoReply = isKhmer
    ? `ចាសបង ${customerName}! ការបញ្ជាទិញ ${qty}× ${targetProduct.name} (${totalStr}) ត្រូវបានបង្កើតរួចរាល់ លេខ ${order.orderNumber} ព្រមទាំងចេញវិក្កយបត្រហើយ។ បងអាចស្កេនបង់ប្រាក់ KHQR តាមតំណនេះ៖ ${payUrl}`
    : `Thank you ${customerName}! Your order ${order.orderNumber} for ${qty}× ${targetProduct.name} (${totalStr}) is confirmed with invoice issued. Pay securely via KHQR here: ${payUrl}`;

  if (params.sourceType === 'COMMENT') {
    await prisma.socialComment.update({
      where: { id: params.sourceId },
      data: {
        status: 'CONVERTED',
        linkedOrderId: order.id,
        productId: targetProduct.id,
        ...(params.sendReply !== false ? { replyText: autoReply, repliedAt: new Date(), repliedByName: `${params.actor.name} (AI Auto-Sale)` } : {}),
      },
    });
  } else {
    await prisma.socialMessage.updateMany({
      where: { companyId: params.companyId, threadKey: resolvedThreadKey },
      data: { status: 'CONVERTED', linkedOrderId: order.id, productId: targetProduct.id },
    });
    if (params.sendReply !== false) {
      await prisma.socialMessage.create({
        data: {
          companyId: params.companyId,
          channel: inboxChannel,
          threadKey: resolvedThreadKey,
          customerName,
          customerPhone: finalPhone,
          productId: targetProduct.id,
          direction: 'OUTBOUND',
          body: autoReply,
          status: 'CONVERTED',
          linkedOrderId: order.id,
          sentByName: `${params.actor.name} (AI Auto-Sale)`,
        },
      });
    }
  }

  const conv = await findConversation(params.companyId, inboxChannel, resolvedThreadKey);
  if (conv) {
    if (params.sendReply !== false) {
      await recordOutbound({
        companyId: params.companyId,
        channel: inboxChannel,
        threadKey: resolvedThreadKey,
        userId: params.actor.id,
        userName: `${params.actor.name} (AI Auto-Sale)`,
        text: autoReply,
      });
    }
    await markWon(conv.id, order.id);
  }

  return {
    alreadyConverted: false,
    orderId: order.id,
    orderNumber: order.orderNumber,
    invoiceDocumentId: order.invoiceDocumentId,
    grandTotal: order.grandTotal,
    currency: order.currency,
    payUrl,
    replyText: autoReply,
  };
}

/** Verifies a Meta Facebook Page Access Token via Graph API v20.0 and auto-detects Page ID & Page Name. */
export async function verifyMetaPageToken(pageAccessToken: string) {
  const url = `https://graph.facebook.com/v20.0/me?fields=id,name,fan_count,link&access_token=${encodeURIComponent(pageAccessToken)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  const data = (await res.json().catch(() => ({}))) as {
    id?: string;
    name?: string;
    fan_count?: number;
    link?: string;
    error?: { message?: string };
  };
  if (!res.ok || !data.id || !data.name) {
    throw new HttpError(400, data.error?.message || 'Could not verify Facebook Page token with Meta Graph API.');
  }
  return { pageId: data.id, pageName: data.name, fanCount: data.fan_count ?? null, link: data.link ?? null };
}

/** Tests an already-connected SocialAccount's encrypted token against Meta Graph API. */
export async function testConnectedSocialAccount(companyId: string, accountId: string) {
  const acc = await prisma.socialAccount.findFirst({ where: { id: accountId, companyId, status: 'CONNECTED' } });
  if (!acc) throw new HttpError(404, 'Connected Facebook page not found');
  const token = decryptToken(acc.accessTokenEncrypted);
  return verifyMetaPageToken(token);
}
