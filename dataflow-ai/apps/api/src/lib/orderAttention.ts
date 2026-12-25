import { prisma } from './core';

/** Staff make these themselves, so they never ring the "new order" alert or count as new. */
const STAFF_CHANNELS = ['POS', 'MANUAL', 'CRM'];
/** Orders the AI chat agent made while chatting with the customer. */
export const AI_CHANNELS = ['WEB_CHAT', 'TELEGRAM', 'FACEBOOK_MESSENGER', 'FACEBOOK_COMMENT', 'TIKTOK_COMMENT'];
export const ALERT_AREAS = ['ONLINE', 'AI'] as const;
export type AlertArea = (typeof ALERT_AREAS)[number];
/** Someone who never opened a list sees the last day's orders as new. */
const FIRST_LOOK_MS = 24 * 60 * 60 * 1000;

/**
 * What the red menu badges and the new-order sound go by:
 * - online: customer orders (shop link, Facebook page, forms…) that came in after this person last opened Orders;
 * - ai: orders the AI chat made (web chat, Telegram, Messenger, comments) after they last opened Orders or AI Sales;
 * - table: open table bills with food not served yet (clears when served or paid);
 * - quotes: quotations the customer accepted that still need to be made into a sale;
 * - latest: when the newest customer order or table round came in, so a browser or phone rings once per arrival.
 */
export async function orderAttention(companyId: string, userId?: string | null) {
  const seenRows = userId ? await prisma.orderAlertSeen.findMany({ where: { userId, companyId } }) : [];
  const fallback = new Date(Date.now() - FIRST_LOOK_MS);
  const seen = (area: AlertArea) => seenRows.find((r) => r.area === area)?.seenAt ?? fallback;
  const newSince = (area: AlertArea, channels: { in?: string[]; notIn?: string[] }) =>
    prisma.salesOrder.count({ where: { companyId, tableId: null, channel: channels, status: { not: 'CANCELLED' }, createdAt: { gt: seen(area) } } });

  const [online, ai, table, quoteRows, lastOrder, lastRound] = await Promise.all([
    newSince('ONLINE', { notIn: [...STAFF_CHANNELS, ...AI_CHANNELS, 'QR_TABLE'] }),
    newSince('AI', { in: AI_CHANNELS }),
    prisma.salesOrder.count({ where: { companyId, status: 'PENDING', tableId: { not: null }, items: { some: { servedAt: null } } } }),
    prisma.$queryRaw<{ n: bigint }[]>`
      SELECT count(*)::bigint AS n
      FROM app.crm_quotations q
      LEFT JOIN app.sales_orders o ON o.id = q.order_id
      WHERE q.company_id = ${companyId}::uuid
        AND ((q.order_id IS NULL AND q.status IN ('ACCEPTED', 'ACCEPTING')) OR o.status = 'PENDING')`,
    prisma.salesOrder.findFirst({
      where: { companyId, tableId: null, channel: { notIn: [...STAFF_CHANNELS, 'QR_TABLE'] }, status: { not: 'CANCELLED' } },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true, orderNumber: true, channel: true },
    }),
    prisma.salesOrderItem.findFirst({
      where: { order: { companyId, tableId: { not: null }, status: 'PENDING' } },
      orderBy: { addedAt: 'desc' },
      select: { addedAt: true, round: true, order: { select: { orderNumber: true, table: { select: { label: true } } } } },
    }),
  ]);
  const quotes = Number(quoteRows[0]?.n ?? 0);
  const orderAt = lastOrder?.createdAt ?? null;
  const roundAt = lastRound?.addedAt ?? null;
  const latest =
    roundAt && (!orderAt || roundAt > orderAt)
      ? { at: roundAt.toISOString(), kind: 'TABLE' as const, table: lastRound!.order.table?.label ?? null, round: lastRound!.round, orderNumber: lastRound!.order.orderNumber }
      : orderAt
        ? {
            at: orderAt.toISOString(),
            kind: (AI_CHANNELS.includes(lastOrder!.channel) ? 'AI' : 'ORDER') as 'AI' | 'ORDER',
            table: null,
            round: null,
            orderNumber: lastOrder!.orderNumber,
          }
        : null;
  return { online, ai, table, quotes, orders: online + ai, total: online + ai + table + quotes, latest };
}

/** The person opened an order list: what is there now is no longer "new" for them. */
export async function markOrdersSeen(companyId: string, userId: string, areas: readonly AlertArea[]) {
  const now = new Date();
  await prisma.$transaction(
    areas.map((area) =>
      prisma.orderAlertSeen.upsert({
        where: { userId_companyId_area: { userId, companyId, area } },
        create: { userId, companyId, area, seenAt: now },
        update: { seenAt: now },
      }),
    ),
  );
}
