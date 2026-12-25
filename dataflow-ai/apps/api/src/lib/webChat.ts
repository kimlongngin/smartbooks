import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Prisma, SalesConversation, WebChatSession } from '@prisma/client';
import { prisma, HttpError, logger } from './core';
import { assertPublicModuleActive } from './entitlements';
import { emitNotification } from './notificationsEngine';
import { ensurePaymentLinkToken, publicWebUrl } from './payLinks';
import { deductOrderStockIdempotent, issueInvoiceFromSalesOrder, placeStockHold, releaseStockHold } from './commerceEngine';
import { customerKeyFor, loadTimeline, normalizePhone, recordInbound, sendConversationReply } from './salesInboxEngine';
import { createAgentOrder, discountCap, loadAgentSettings, priceItems, say, scriptOf, usdValue, type Lang, type OrderDraft, type SettingsView } from './aiSalesAgent';

/**
 * Public web chat link (/chat/<slug>): a customer chats with the AI Sales Agent without an app or account.
 *
 * Chatting is free; buying is pay-first and limited:
 * - the agent only offers an order; the customer places it with "Confirm order", giving a name and phone number;
 * - prices, stock and the discount are checked again from the database at that moment, within the web chat limits
 *   (highest order total, lower discount cap, unpaid orders per phone number);
 * - the order stays PENDING and only holds its items; Bakong verification confirms it, issues the stock and invoice;
 * - an order not paid in time is cancelled and its items released.
 *
 * The browser keeps the chat key (and the customer can keep a resume link); the database stores only its hash.
 * A phone number typed here is not proof of who someone is, so nothing saved under it is shown in the chat.
 */

const SESSION_DAYS = 30;
const OFFER_HOURS = 2;
const SESSIONS_PER_IP_PER_DAY = 20;
const UNPAID_LOOKBACK_DAYS = 7;

export const hashKey = (key: string) => createHash('sha256').update(`web-chat:${key}`).digest('hex');
export const hashIp = (ip: string) => createHash('sha256').update(`web-chat-ip:${ip}`).digest('hex').slice(0, 32);
export const newWebChatSlug = () => randomBytes(8).toString('base64url').replace(/[-_]/g, '').toLowerCase().slice(0, 10).padEnd(10, 'x');
const expiry = () => new Date(Date.now() + SESSION_DAYS * 86_400_000);
const round2 = (n: number) => Math.round(n * 100) / 100;
const money = (n: number, currency: string) => (currency === 'KHR' ? `${Math.round(n).toLocaleString('en-US')}៛` : `$${n.toFixed(2)}`);
const clock = (d: Date) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Phnom_Penh' });

export const webChatUrl = (slug: string) => `${publicWebUrl()}/chat/${slug}`;

export interface WebChatOffer {
  id: string;
  draft: OrderDraft;
  createdAt: string;
}

/** The shop behind a chat link; 404 when the link is off, rotated, or the shop's Sales module is not active. */
export async function shopForSlug(slug: string) {
  if (!/^[a-z0-9]{6,20}$/.test(slug)) throw new HttpError(404, 'This chat link is not available.');
  const row = await prisma.aiSalesAgentSettings.findUnique({ where: { webChatSlug: slug }, select: { companyId: true } });
  if (!row) throw new HttpError(404, 'This chat link is not available.');
  const settings = await loadAgentSettings(row.companyId);
  if (!settings.enabled || !settings.webChatEnabled) throw new HttpError(404, 'This chat link is not available.');
  await assertPublicModuleActive(row.companyId, 'sales_commerce', 'This chat link');
  return { companyId: row.companyId, settings };
}

/** What the chat page shows before the first message: the shop, the agent, and the product the link was for. */
export async function shopInfo(companyId: string, settings: SettingsView, productId?: string | null) {
  const [company, branding, product] = await Promise.all([
    prisma.company.findUnique({ where: { id: companyId }, select: { name: true, displayName: true } }),
    prisma.salesStoreBranding.findUnique({ where: { companyId } }).catch(() => null),
    productId && /^[0-9a-f-]{36}$/i.test(productId)
      ? prisma.product.findFirst({ where: { id: productId, companyId, status: 'PUBLISHED' }, select: { id: true, name: true, nameKm: true, sellingPrice: true, discountAmount: true, currency: true } })
      : Promise.resolve(null),
  ]);
  return {
    shop: {
      name: branding?.brandName || company?.displayName || company?.name || 'Shop',
      nameKm: branding?.brandNameKm ?? null,
      logoUrl: branding?.logoUrl ?? null,
      phone: branding?.contactPhone ?? null,
    },
    agent: { name: settings.agentName, welcomeMessage: settings.welcomeMessage, language: settings.defaultLanguage },
    product: product ? { id: product.id, name: product.name, nameKm: product.nameKm, price: round2(Math.max(0, product.sellingPrice - product.discountAmount)), currency: product.currency } : null,
    holdMinutes: settings.webChatHoldMinutes,
  };
}

export async function startSession(params: { companyId: string; name?: string | null; productId?: string | null; src?: string | null; ip: string }) {
  const ipHash = hashIp(params.ip);
  const recent = await prisma.webChatSession.count({ where: { companyId: params.companyId, ipHash, createdAt: { gte: new Date(Date.now() - 86_400_000) } } });
  if (recent >= SESSIONS_PER_IP_PER_DAY) throw new HttpError(429, 'Too many new chats from this network today. Please continue an earlier chat or try again tomorrow.');
  const product =
    params.productId && /^[0-9a-f-]{36}$/i.test(params.productId)
      ? await prisma.product.findFirst({ where: { id: params.productId, companyId: params.companyId }, select: { id: true } })
      : null;
  const key = randomBytes(32).toString('base64url');
  const id = randomUUID();
  const session = await prisma.webChatSession.create({
    data: {
      id,
      companyId: params.companyId,
      keyHash: hashKey(key),
      threadKey: `web:${id}`,
      customerName: params.name?.trim().slice(0, 80) || 'Web visitor',
      productId: product?.id ?? null,
      sourceCode: params.src && /^[A-Za-z0-9]{4,20}$/.test(params.src) ? params.src : null,
      ipHash,
      expiresAt: expiry(),
    },
  });
  return { key, session };
}

/** The visitor's own chat, by the key their browser (or resume link) holds. */
export async function sessionForKey(companyId: string, key: string | undefined) {
  if (!key || !/^[A-Za-z0-9_-]{30,60}$/.test(key)) throw new HttpError(401, 'Start a new chat.');
  const session = await prisma.webChatSession.findUnique({ where: { keyHash: hashKey(key) } });
  if (!session || session.companyId !== companyId) throw new HttpError(401, 'Start a new chat.');
  if (session.revokedAt || session.expiresAt < new Date()) throw new HttpError(410, 'This chat has ended. You can start a new one.');
  return session;
}

async function conversationOf(session: WebChatSession) {
  return session.conversationId ? prisma.salesConversation.findUnique({ where: { id: session.conversationId } }) : null;
}

/** A customer message: recorded in the Sales Inbox like any channel, which wakes the AI agent. */
export async function postMessage(
  session: WebChatSession,
  settings: SettingsView,
  text: string,
  /** The visitor spoke (mic on the chat page): their recording, and text is what they said. */
  voice?: { audioPath: string; audioMime: string; audioSeconds: number } | null,
) {
  if (session.messageCount >= settings.webChatMessageLimit) {
    throw new HttpError(429, 'This chat has reached its message limit. A staff member will contact you, or you can start a new chat later.');
  }
  // Counted first and atomically, so parallel requests cannot pass the limit.
  const bumped = await prisma.webChatSession.updateMany({
    where: { id: session.id, messageCount: { lt: settings.webChatMessageLimit } },
    data: { messageCount: { increment: 1 }, lastSeenAt: new Date(), expiresAt: expiry() },
  });
  if (bumped.count !== 1) throw new HttpError(429, 'This chat has reached its message limit.');
  const body = text.trim().slice(0, 1000);
  await prisma.socialMessage.create({
    data: {
      companyId: session.companyId,
      channel: 'WEB_CHAT',
      threadKey: session.threadKey,
      customerName: session.customerName,
      customerPhone: session.customerPhone,
      productId: session.productId,
      direction: 'INBOUND',
      body,
      status: 'OPEN',
      sentByName: session.customerName,
      ...(voice ?? {}),
    },
  });
  const conv = await recordInbound({
    companyId: session.companyId,
    channel: 'WEB_CHAT',
    threadKey: session.threadKey,
    customerName: session.customerName,
    customerHandle: session.id,
    customerPhone: session.customerPhone,
    productId: session.productId,
    text: body,
  });
  if (session.messageCount + 1 >= settings.webChatMessageLimit) {
    await prisma.salesConversation.update({ where: { id: conv.id }, data: { aiPaused: true, aiHandoffReason: 'The web chat reached its message limit' } });
  }
  if (!session.conversationId) await prisma.webChatSession.update({ where: { id: session.id }, data: { conversationId: conv.id } });
}

function offerOf(session: WebChatSession): WebChatOffer | null {
  const o = session.offer as unknown as WebChatOffer | null;
  if (!o || !o.id || !o.draft?.items?.length) return null;
  if (Date.now() - new Date(o.createdAt).getTime() > OFFER_HOURS * 3_600_000) return null;
  return o;
}

/** Everything the chat page shows: messages, the order summary waiting for "Confirm order", and the order. */
export async function sessionView(session: WebChatSession, settings: SettingsView) {
  const conv = await conversationOf(session);
  const timeline = conv ? await loadTimeline(conv, 200) : [];
  const pendingTurn = conv ? await prisma.aiSalesTurn.findFirst({ where: { conversationId: conv.id, status: 'PENDING' }, select: { id: true } }) : null;
  const order = session.orderId
    ? await prisma.salesOrder.findFirst({
        where: { id: session.orderId, companyId: session.companyId },
        include: { items: { select: { productName: true, quantity: true, lineTotal: true } } },
      })
    : null;
  const openOrder = order && order.status !== 'CANCELLED' && order.paymentStatus !== 'PAID' ? order : null;
  const offer = openOrder ? null : offerOf(session);
  const last = timeline.at(-1);
  return {
    chat: {
      customerName: session.customerName,
      customerPhone: session.customerPhone,
      expiresAt: session.expiresAt,
      messagesLeft: Math.max(0, settings.webChatMessageLimit - session.messageCount),
      // The agent is writing, or the latest message waits for an answer from the agent.
      typing: Boolean(pendingTurn) || Boolean(last && last.direction === 'INBOUND' && conv && !conv.aiPaused),
      handedOff: Boolean(conv?.aiPaused),
    },
    messages: timeline.map((t) => ({ id: t.id, from: t.direction === 'INBOUND' ? 'me' : 'shop', text: t.text, at: t.at, by: t.direction === 'INBOUND' ? null : t.by, voiceSeconds: t.voiceSeconds ?? null })),
    offer: offer
      ? {
          id: offer.id,
          items: offer.draft.items.map((i) => ({ name: i.name, quantity: i.quantity, unitPrice: i.unitPrice, lineTotal: round2(i.unitPrice * i.quantity) })),
          currency: offer.draft.currency,
          subtotal: offer.draft.subtotal,
          discount: offer.draft.discount,
          total: offer.draft.total,
          customerName: offer.draft.customerName === 'Web visitor' ? '' : offer.draft.customerName,
          customerPhone: offer.draft.customerPhone ?? session.customerPhone ?? '',
          deliveryAddress: offer.draft.deliveryAddress ?? '',
        }
      : null,
    order: order
      ? {
          orderNumber: order.orderNumber,
          status: order.status,
          paymentStatus: order.paymentStatus,
          currency: order.currency,
          total: order.grandTotal,
          items: order.items.map((i) => ({ name: i.productName, quantity: i.quantity, lineTotal: i.lineTotal })),
          holdUntil: order.stockHeld ? order.stockHoldUntil : null,
          payUrl: order.paymentLinkToken && order.status !== 'CANCELLED' ? `${publicWebUrl()}/pay/${order.paymentLinkToken}` : null,
          cancelReason: order.status === 'CANCELLED' ? order.cancelReason : null,
        }
      : null,
  };
}

/** The language the customer writes in (their latest message), else the shop's default. */
async function langOf(conv: SalesConversation | null, fallback: string): Promise<Lang> {
  const latest = conv
    ? await prisma.socialMessage.findFirst({ where: { companyId: conv.companyId, channel: 'WEB_CHAT', threadKey: conv.threadKey, direction: 'INBOUND' }, orderBy: { createdAt: 'desc' }, select: { body: true } })
    : null;
  if (latest?.body) return scriptOf(latest.body);
  return fallback === 'km' || fallback === 'zh' ? fallback : 'en';
}

async function chatLine(conv: SalesConversation | null, text: string, agentName: string) {
  if (!conv) return;
  const fresh = await prisma.salesConversation.findUnique({ where: { id: conv.id } });
  if (fresh) await sendConversationReply({ conversation: fresh, text, byName: `${agentName} (AI)`, userId: null, claim: false });
}

/** Unpaid web chat orders for this phone number (across chats), so one number cannot hold the shop's stock. */
async function unpaidOrdersFor(companyId: string, phone: string) {
  const national = normalizePhone(phone);
  if (!national) return 0;
  const rows = await prisma.salesOrder.findMany({
    where: { companyId, channel: 'WEB_CHAT', status: 'PENDING', paymentStatus: { not: 'PAID' }, createdAt: { gte: new Date(Date.now() - UNPAID_LOOKBACK_DAYS * 86_400_000) } },
    select: { customerPhone: true },
    take: 500,
  });
  return rows.filter((r) => normalizePhone(r.customerPhone) === national).length;
}

/**
 * The customer pressed "Confirm order": the order is re-priced from the database within the web chat limits,
 * created PENDING, its items held, and the KHQR pay link sent into the chat.
 */
export async function confirmOffer(session: WebChatSession, settings: SettingsView, body: { offerId: string; name: string; phone: string; address?: string | null }) {
  if (!settings.allowOrders) throw new HttpError(409, 'Orders are taken by our staff. Please ask in the chat.');
  const offer = offerOf(session);
  if (!offer || offer.id !== body.offerId) throw new HttpError(409, 'This order summary has changed or expired. Please check the latest one in the chat.');
  const phone = body.phone.trim();
  if (!normalizePhone(phone)) throw new HttpError(400, 'Please enter a valid phone number.');
  const name = body.name.trim();
  if (name.length < 2) throw new HttpError(400, 'Please enter your name.');

  if (session.orderId) {
    const prev = await prisma.salesOrder.findUnique({ where: { id: session.orderId }, select: { status: true, paymentStatus: true } });
    if (prev && prev.status !== 'CANCELLED' && prev.paymentStatus !== 'PAID') throw new HttpError(409, 'You already have an unpaid order in this chat. Please pay it first, or ask us to change it.');
  }
  if ((await unpaidOrdersFor(session.companyId, phone)) >= Math.max(1, settings.webChatMaxUnpaid)) {
    throw new HttpError(409, 'This phone number already has an unpaid order. Please pay it with the link you received, or ask our staff in the chat.');
  }

  const cap = Math.min(await discountCap(session.companyId, settings), Math.max(0, settings.webChatMaxDiscountPct));
  const q = await priceItems(
    { companyId: session.companyId, cap },
    { items: offer.draft.items.map((i) => ({ product_id: i.productId, quantity: i.quantity })), discount_pct: Math.min(offer.draft.discountPct, cap) },
  );
  if ('error' in q) throw new HttpError(409, q.error ?? 'This order cannot be placed.');
  const khr = (await prisma.accountingSetting.findUnique({ where: { companyId: session.companyId }, select: { defaultExchangeRateKhr: true } }).catch(() => null))?.defaultExchangeRateKhr || 4100;
  if (usdValue(q.total, q.currency, khr) > settings.webChatMaxOrderTotal + 1e-9) {
    throw new HttpError(409, `Orders above $${settings.webChatMaxOrderTotal.toFixed(2)} are completed by our staff. Please ask in the chat.`);
  }

  let conv = await conversationOf(session);
  if (!conv) throw new HttpError(409, 'Please send a message first.');
  const address = body.address?.trim().slice(0, 300) || null;
  // Staff see who ordered; the phone links the inbox to the customer's other channels (staff side only).
  conv = await prisma.salesConversation.update({
    where: { id: conv.id },
    data: { customerName: name.slice(0, 80), customerPhone: phone.slice(0, 60), customerKey: customerKeyFor('WEB_CHAT', name, session.id, phone) },
  });
  await prisma.webChatSession.update({ where: { id: session.id }, data: { customerName: name.slice(0, 80), customerPhone: phone.slice(0, 60) } });

  const draft: OrderDraft = { items: q.lines, currency: q.currency, discountPct: q.discountPct, subtotal: q.subtotal, discount: q.discount, total: q.total, customerName: name, customerPhone: phone, deliveryAddress: address };
  let order;
  try {
    order = await createAgentOrder({ companyId: session.companyId, conversation: conv, draft, agentName: settings.agentName, turnId: offer.id, payFirst: true });
  } catch (e) {
    // A double click: the first one made the order.
    if ((e as { code?: string }).code !== 'P2002') throw e;
    order = await prisma.salesOrder.findFirst({ where: { companyId: session.companyId, idempotencyKey: `ai-turn:${offer.id}` } });
    if (!order) throw e;
    return { orderId: order.id };
  }

  const until = new Date(Date.now() + Math.max(5, settings.webChatHoldMinutes) * 60_000);
  if (!(await placeStockHold(session.companyId, order.id, until))) {
    await prisma.salesOrder.update({ where: { id: order.id }, data: { status: 'CANCELLED', cancelReason: 'Sold out while the customer confirmed (web chat)' } });
    throw new HttpError(409, 'Sorry, one of these items has just sold out. Please ask in the chat for another option.');
  }
  const token = await ensurePaymentLinkToken(order.id);
  await prisma.webChatSession.update({ where: { id: session.id }, data: { orderId: order.id, offer: null as unknown as Prisma.InputJsonValue } });

  const lang = await langOf(conv, settings.defaultLanguage);
  await chatLine(
    conv,
    [
      `🧾 ${say(lang, 'Order', 'ការបញ្ជាទិញ', '订单')} ${order.orderNumber} · ${say(lang, 'Total', 'សរុប', '合计')} ${money(order.grandTotal, order.currency)}`,
      `💳 ${say(lang, 'Pay by KHQR', 'បង់ប្រាក់តាម KHQR', 'KHQR 付款')}: ${publicWebUrl()}/pay/${token}`,
      `⏳ ${say(
        lang,
        `We hold your items until ${clock(until)}. An unpaid order is cancelled after that.`,
        `យើងរក្សាទំនិញឱ្យបងរហូតដល់ម៉ោង ${clock(until)}។ ការបញ្ជាទិញដែលមិនទាន់បង់ នឹងត្រូវលុបចោលបន្ទាប់ពីនោះ។`,
        `我们为您保留商品至 ${clock(until)}，逾期未付款的订单将被取消。`,
      )}`,
    ].join('\n'),
    settings.agentName,
  );
  await emitNotification({
    companyId: session.companyId,
    userId: conv.assignedUserId,
    category: 'SALE',
    title: `Web chat order ${order.orderNumber}: waiting for payment`,
    titleKm: `ការបញ្ជាទិញតាមឆាតវេប ${order.orderNumber}៖ កំពុងរង់ចាំការបង់ប្រាក់`,
    body: `${name} · ${money(order.grandTotal, order.currency)} · held until ${clock(until)}`,
    bodyKm: `${name} · ${money(order.grandTotal, order.currency)} · រក្សាទុករហូតដល់ ${clock(until)}`,
    link: `/app/sales-inbox?c=${conv.id}`,
    entityType: 'sales_order',
    entityId: order.id,
  }).catch(() => null);
  return { orderId: order.id };
}

/**
 * A held (pay-first) order is fully paid: confirm it, issue its stock and invoice, and thank the customer in the chat.
 * Called after every verified payment; does nothing for other orders, and runs once per order.
 */
export async function finalizePaidHeldOrder(companyId: string, orderId: string) {
  const order = await prisma.salesOrder.findFirst({ where: { id: orderId, companyId } });
  if (!order || !order.stockHeld || order.paymentStatus !== 'PAID' || order.status === 'CANCELLED') return false;
  if (!(await releaseStockHold(companyId, orderId))) return false; // someone else finished it
  if (order.status === 'PENDING') await prisma.salesOrder.update({ where: { id: orderId }, data: { status: 'CONFIRMED' } });
  await deductOrderStockIdempotent(companyId, orderId, order.sellerId ?? undefined, order.sellerName ?? 'Web chat');
  await issueInvoiceFromSalesOrder(companyId, orderId, order.sellerId ?? undefined, order.sellerName ?? 'Web chat').catch((err) =>
    logger.warn({ err: (err as Error).message, orderId }, '[web-chat] invoice after payment failed'),
  );
  const conv = await prisma.salesConversation.findFirst({ where: { companyId, channel: 'WEB_CHAT', linkedOrderId: orderId } });
  if (conv) {
    const settings = await loadAgentSettings(companyId);
    const lang = await langOf(conv, settings.defaultLanguage);
    await chatLine(
      conv,
      `✅ ${say(lang, `Payment received for ${order.orderNumber}. Thank you! We will prepare your order.`, `បានទទួលការបង់ប្រាក់សម្រាប់ ${order.orderNumber}។ អរគុណបង! យើងនឹងរៀបចំការបញ្ជាទិញរបស់បង។`, `已收到 ${order.orderNumber} 的付款，谢谢！我们会尽快为您备货。`)}`,
      settings.agentName,
    );
  }
  return true;
}

// ───────────────────────── Holds that run out ─────────────────────────

/** What the pay page knows about an order's KHQR: paid (and recorded), a code still valid, or nothing to wait for. */
export type KhqrSettler = (orderId: string) => Promise<'PAID' | 'LIVE' | 'NONE'>;
let khqrSettler: KhqrSettler | null = null;
/** The pay routes register here, so a payment made just before the hold ends is still found and recorded. */
export function registerKhqrSettler(fn: KhqrSettler) {
  khqrSettler = fn;
}

export async function sweepExpiredHolds(now = new Date()) {
  const due = await prisma.salesOrder.findMany({
    where: { stockHeld: true, stockHoldUntil: { lt: now }, status: { not: 'CANCELLED' } },
    select: { id: true, companyId: true, orderNumber: true, paidAmount: true, paymentStatus: true, customerName: true },
    take: 50,
  });
  let cancelled = 0;
  for (const o of due) {
    try {
      if (khqrSettler) {
        const state = await khqrSettler(o.id);
        if (state !== 'NONE') continue; // paid (finished by the settler) or a QR the customer may still pay
      }
      if (o.paymentStatus === 'PAID') {
        await finalizePaidHeldOrder(o.companyId, o.id);
        continue;
      }
      if (o.paidAmount > 0) {
        // Partly paid: never cancelled automatically. Keep the items held and ask a person.
        await prisma.salesOrder.update({ where: { id: o.id }, data: { stockHoldUntil: null } });
        await emitNotification({
          companyId: o.companyId,
          category: 'SALE',
          title: `Web chat order ${o.orderNumber} is partly paid`,
          titleKm: `ការបញ្ជាទិញតាមឆាតវេប ${o.orderNumber} បានបង់ខ្លះ`,
          body: `${o.customerName}: please confirm or refund. The items stay held until you do.`,
          bodyKm: `${o.customerName}៖ សូមបញ្ជាក់ ឬបង្វិលប្រាក់។ ទំនិញនៅតែរក្សាទុករហូតដល់អ្នកធ្វើ។`,
          link: '/app/commerce?tab=orders',
          entityType: 'sales_order',
          entityId: o.id,
        }).catch(() => null);
        continue;
      }
      const won = await prisma.salesOrder.updateMany({
        where: { id: o.id, stockHeld: true, status: 'PENDING', paidAmount: 0 },
        data: { status: 'CANCELLED', cancelReason: 'Not paid in time (web chat)' },
      });
      if (won.count !== 1) continue;
      await releaseStockHold(o.companyId, o.id);
      cancelled++;
      const conv = await prisma.salesConversation.findFirst({ where: { companyId: o.companyId, channel: 'WEB_CHAT', linkedOrderId: o.id } });
      if (conv) {
        const settings = await loadAgentSettings(o.companyId);
        const lang = await langOf(conv, settings.defaultLanguage);
        await chatLine(
          conv,
          `⌛ ${say(lang, `Order ${o.orderNumber} was cancelled because it was not paid in time. You can order again here.`, `ការបញ្ជាទិញ ${o.orderNumber} ត្រូវបានលុបចោល ព្រោះមិនបានបង់ទាន់ពេល។ បងអាចបញ្ជាទិញម្តងទៀតនៅទីនេះ។`, `订单 ${o.orderNumber} 因未按时付款已取消，您可以在这里重新下单。`)}`,
          settings.agentName,
        );
      }
    } catch (err) {
      logger.warn({ err: (err as Error).message, orderId: o.id }, '[web-chat] hold sweep failed for order');
    }
  }
  return cancelled;
}

let timer: NodeJS.Timeout | null = null;
/** Every minute: cancel unpaid web chat orders whose hold ended (call once from the API entrypoint). */
export function startWebChatHoldSweeper() {
  if (timer || process.env.NODE_ENV === 'test') return;
  timer = setInterval(() => void sweepExpiredHolds().catch((err) => logger.warn({ err: (err as Error).message }, '[web-chat] hold sweep failed')), 60_000);
  timer.unref();
}
export function stopWebChatHoldSweeper() {
  if (timer) clearInterval(timer);
  timer = null;
}

/** Staff end a chat link (a customer shared it, or it is being misused): the key stops working at once. */
export async function revokeWebChat(companyId: string, conversationId: string) {
  const conv = await prisma.salesConversation.findFirst({ where: { id: conversationId, companyId, channel: 'WEB_CHAT' } });
  if (!conv) throw new HttpError(404, 'Web chat not found');
  const r = await prisma.webChatSession.updateMany({ where: { companyId, threadKey: conv.threadKey, revokedAt: null }, data: { revokedAt: new Date() } });
  // The customer can no longer write here, so the AI stops too (and the inbox stops showing it as answering).
  await prisma.salesConversation.update({ where: { id: conv.id }, data: { aiPaused: true, aiHandoffReason: 'The chat link was ended' } });
  return r.count > 0;
}
