import { prisma, HttpError } from './core';
import { deliveryData, updateOrderStatus, type DeliveryInput } from './salesOrderLifecycle';

/** Counter sales are handed over on the spot: they never need delivering. */
export const COUNTER_CHANNELS = ['POS', 'QR_TABLE'];
const DAY = 86_400_000;

const select = {
  id: true,
  orderNumber: true,
  orderDate: true,
  channel: true,
  status: true,
  customerName: true,
  customerPhone: true,
  customerAddress: true,
  grandTotal: true,
  paidAmount: true,
  currency: true,
  paymentStatus: true,
  stockDeducted: true,
  deliveryMethod: true,
  courierName: true,
  trackingNumber: true,
  driverName: true,
  driverPhone: true,
  sentAt: true,
  expectedAt: true,
  deliveredAt: true,
  deliveryAttempts: true,
  deliveryIssue: true,
  warehouse: { select: { name: true } },
  _count: { select: { items: true } },
} as const;

/**
 * Delivery board: ready to send → on the way (late when past the expected day, or 3+ days out with no day set)
 * → not received (needs a new try or a call) → delivered (last 14 days).
 */
export async function deliveryBoard(companyId: string) {
  const now = Date.now();
  const base = { companyId, archivedAt: null, tableId: null, channel: { notIn: COUNTER_CHANNELS } };
  const [ready, out, failed, done, couriers] = await Promise.all([
    prisma.salesOrder.findMany({ where: { ...base, status: 'CONFIRMED' }, select, orderBy: { orderDate: 'asc' }, take: 300 }),
    prisma.salesOrder.findMany({ where: { ...base, status: 'SENT' }, select, orderBy: [{ expectedAt: { sort: 'asc', nulls: 'last' } }, { sentAt: 'asc' }], take: 300 }),
    prisma.salesOrder.findMany({ where: { ...base, status: 'NOT_RECEIVED' }, select, orderBy: { updatedAt: 'asc' }, take: 300 }),
    prisma.salesOrder.findMany({
      where: { ...base, status: { in: ['RECEIVED', 'COMPLETED'] }, deliveredAt: { gte: new Date(now - 14 * DAY) } },
      select,
      orderBy: { deliveredAt: 'desc' },
      take: 200,
    }),
    prisma.salesOrder.findMany({
      where: { companyId, courierName: { not: null } },
      select: { courierName: true },
      distinct: ['courierName'],
      orderBy: { sentAt: 'desc' },
      take: 20,
    }),
  ]);
  const row = (o: (typeof ready)[number]) => {
    const balance = Math.max(0, Math.round((o.grandTotal - o.paidAmount) * 100) / 100);
    const late = o.status === 'SENT' && (o.expectedAt ? o.expectedAt.getTime() < now : !!o.sentAt && now - o.sentAt.getTime() > 3 * DAY);
    const { _count, ...rest } = o;
    return {
      ...rest,
      items: _count.items,
      balance,
      // Cash on delivery: what the driver / courier still has to collect
      collectOnDelivery: balance > 0.004 ? balance : 0,
      late,
      daysOut: o.sentAt ? Math.floor((now - o.sentAt.getTime()) / DAY) : null,
    };
  };
  const onTheWay = out.map(row);
  return {
    ready: ready.map(row),
    onTheWay,
    notReceived: failed.map(row),
    delivered: done.map(row),
    summary: {
      ready: ready.length,
      onTheWay: onTheWay.length,
      late: onTheWay.filter((r) => r.late).length,
      notReceived: failed.length,
      deliveredToday: done.filter((d) => d.deliveredAt && now - d.deliveredAt.getTime() < DAY).length,
      toCollect: Math.round([...onTheWay].reduce((s, r) => s + r.collectOnDelivery, 0) * 100) / 100,
    },
    couriers: couriers.map((c) => c.courierName!).filter(Boolean),
  };
}

/** Fix the courier, tracking number or expected day of an order that is on its way (or about to be). */
export async function updateDelivery(companyId: string, orderId: string, input: DeliveryInput) {
  const order = await prisma.salesOrder.findFirst({ where: { id: orderId, companyId }, select: { id: true, status: true } });
  if (!order) throw new HttpError(404, 'Sales order not found');
  if (['CANCELLED', 'REFUNDED'].includes(order.status)) throw new HttpError(409, 'This order is cancelled.');
  return prisma.salesOrder.update({ where: { id: order.id }, data: deliveryData(input), select });
}

/** The customer collected it themselves: Sent (pickup) and Received in one step. */
export async function markPickedUp(companyId: string, orderId: string, actor: { id: string; name: string }, notes?: string | null) {
  const order = await prisma.salesOrder.findFirst({ where: { id: orderId, companyId }, select: { status: true } });
  if (!order) throw new HttpError(404, 'Sales order not found');
  if (order.status === 'CONFIRMED' || order.status === 'NOT_RECEIVED') {
    await updateOrderStatus({ companyId, orderId, toStatus: 'SENT', delivery: { method: 'PICKUP' }, notes: 'Customer pickup', actor });
  }
  return updateOrderStatus({
    companyId,
    orderId,
    toStatus: 'RECEIVED',
    confirmationSource: 'OTHER',
    confirmationOrigin: 'SELLER_RECORDED',
    notes: notes?.trim() || 'Picked up by the customer',
    actor,
  });
}
