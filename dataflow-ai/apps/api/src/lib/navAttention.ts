import { Prisma } from '@dataflow/database';
import { prisma } from './core';
import {
  resolveMemberModulePermission,
  resolveMemberStockPermission,
  type FeatureModuleCode,
  type ModulePermissionLevel,
} from './entitlements';
import { orderAttention } from './orderAttention';
import { COUNTER_CHANNELS } from './deliveries';

const RANK: Record<ModulePermissionLevel, number> = { NONE: 0, READ: 1, WRITE: 2, APPROVE: 3 };

/**
 * Red menu badges: work waiting for THIS person, by page. Each count is shown only to people whose role lets them act
 * on it (Owners/Admins see all; Members see the modules an admin gave them; approvals need the Approve level).
 * Every count clears by itself once the work is done (approved, received, paid, shipped …).
 */
export async function navAttention(companyId: string, userId: string | null | undefined, isGlobalAdmin = false) {
  const member = userId
    ? await prisma.companyMember.findUnique({
        where: { companyId_userId: { companyId, userId } },
        select: { role: true, status: true, modulePermissions: true, seatClass: true },
      })
    : null;
  const active = isGlobalAdmin || member?.status === 'ACTIVE';
  const level = (m: FeatureModuleCode): ModulePermissionLevel =>
    !active ? 'NONE' : resolveMemberModulePermission(member?.role, member?.modulePermissions, m, isGlobalAdmin, member?.seatClass);
  const stockLevel: ModulePermissionLevel = !active
    ? 'NONE'
    : resolveMemberStockPermission(member?.role, member?.modulePermissions, isGlobalAdmin, member?.seatClass);
  const can = (l: ModulePermissionLevel, min: ModulePermissionLevel) => RANK[l] >= RANK[min];
  const isManager = isGlobalAdmin || member?.role === 'OWNER' || member?.role === 'ADMIN';

  const sales = level('sales_commerce');
  const crm = level('crm');
  const finance = level('accounting_finance');
  const hr = level('payroll_hr');

  const zero = Promise.resolve(0);
  const n = (rows: { n: bigint | number }[]) => Number(rows[0]?.n ?? 0);

  const [
    attention,
    overdueInvoices,
    toShip,
    newLeads,
    dueTasks,
    billsToApprove,
    billsOverdue,
    transfersToApprove,
    transfersToReceive,
    transfersToSend,
    countsToApprove,
    leaveToApprove,
    overtimeToApprove,
    payrollToApprove,
    deliveries,
    posToApprove,
    posToReceive,
    receivedNotBilled,
  ] = await Promise.all([
    can(sales, 'READ') ? orderAttention(companyId, userId).catch(() => null) : Promise.resolve(null),
    // Unpaid sales past their due date (no due date = due on the sale day), Phnom Penh days — same rule as the A/R list.
    can(sales, 'READ') || can(finance, 'READ')
      ? prisma.$queryRaw<{ n: bigint }[]>`
          SELECT count(*)::bigint AS n FROM app.sales_orders
           WHERE company_id = ${companyId}::uuid
             AND status NOT IN ('PENDING', 'CANCELLED', 'REFUNDED')
             AND grand_total - paid_amount > 0.004
             AND COALESCE(due_date, order_date) < (date_trunc('day', now() AT TIME ZONE 'Asia/Phnom_Penh') AT TIME ZONE 'Asia/Phnom_Penh')`.then(n)
      : zero,
    // Fulfillment worksheet: orders whose goods have not left yet
    can(sales, 'WRITE') && can(stockLevel, 'WRITE')
      ? prisma.salesOrder.count({ where: { companyId, stockDeducted: false, status: 'CONFIRMED', archivedAt: null, tableId: null, channel: { notIn: COUNTER_CHANNELS } } })
      : zero,
    can(crm, 'READ') ? prisma.crmLead.count({ where: { companyId, status: 'NEW', ...(isManager ? {} : { OR: [{ ownerUserId: userId ?? undefined }, { ownerUserId: null }] }) } }) : zero,
    // Follow-ups due today or late: mine (managers: everyone's)
    can(crm, 'READ')
      ? prisma.$queryRaw<{ n: bigint }[]>`
          SELECT count(*)::bigint AS n FROM app.crm_tasks
           WHERE company_id = ${companyId}::uuid AND status = 'OPEN' AND due_at IS NOT NULL
             AND due_at < (date_trunc('day', now() AT TIME ZONE 'Asia/Phnom_Penh') AT TIME ZONE 'Asia/Phnom_Penh') + interval '1 day'
             ${isManager || !userId ? Prisma.empty : ownerFilter(userId)}`.then(n)
      : zero,
    can(finance, 'APPROVE') ? prisma.supplierBill.count({ where: { companyId, status: 'DRAFT' } }) : zero,
    can(finance, 'READ')
      ? prisma.$queryRaw<{ n: bigint }[]>`
          SELECT count(*)::bigint AS n FROM app.supplier_bills
           WHERE company_id = ${companyId}::uuid AND status IN ('APPROVED', 'PARTIAL')
             AND total_amount - paid_amount > 0.009 AND due_date IS NOT NULL
             AND due_date < (date_trunc('day', now() AT TIME ZONE 'Asia/Phnom_Penh') AT TIME ZONE 'Asia/Phnom_Penh')`.then(n)
      : zero,
    can(stockLevel, 'APPROVE') ? prisma.stockTransfer.count({ where: { companyId, status: 'PENDING_APPROVAL' } }) : zero,
    can(stockLevel, 'WRITE') ? prisma.stockTransfer.count({ where: { companyId, status: 'IN_TRANSIT' } }) : zero,
    can(stockLevel, 'WRITE') ? prisma.stockTransfer.count({ where: { companyId, status: 'APPROVED' } }) : zero,
    can(stockLevel, 'APPROVE') ? prisma.stockCountSession.count({ where: { companyId, status: { in: ['SUBMITTED', 'APPROVING'] } } }) : zero,
    can(hr, 'APPROVE') ? prisma.leaveRequest.count({ where: { companyId, status: 'PENDING' } }) : zero,
    can(hr, 'APPROVE') ? prisma.overtimeRequest.count({ where: { companyId, status: { in: ['PENDING', 'SUPERVISOR_APPROVED'] } } }) : zero,
    can(hr, 'APPROVE') ? prisma.payrollRun.count({ where: { companyId, status: { in: ['HR_REVIEWED', 'FINANCE_REVIEWED'] } } }) : zero,
    // Deliveries: packed and waiting to go out, on the way (until the customer has it), not received
    can(sales, 'WRITE')
      ? prisma.salesOrder.groupBy({
          by: ['status'],
          where: {
            companyId,
            archivedAt: null,
            tableId: null,
            channel: { notIn: COUNTER_CHANNELS },
            OR: [{ status: 'CONFIRMED', stockDeducted: true }, { status: { in: ['SENT', 'NOT_RECEIVED'] } }],
          },
          _count: { _all: true },
        })
      : Promise.resolve([] as { status: string; _count: { _all: number } }[]),
    // Vendors: purchase orders waiting for a manager, orders whose goods are still to come, goods in without a bill
    can(finance, 'APPROVE') ? prisma.purchaseOrder.count({ where: { companyId, status: 'PENDING_APPROVAL' } }) : zero,
    can(stockLevel, 'WRITE') || can(finance, 'WRITE')
      ? prisma.purchaseOrder.count({ where: { companyId, status: { in: ['APPROVED', 'SENT', 'PARTIAL_RECEIVED'] } } })
      : zero,
    can(finance, 'WRITE')
      ? prisma.$queryRaw<{ n: bigint }[]>`
          SELECT count(DISTINCT r.id)::bigint AS n FROM app.goods_receipts r
            JOIN app.goods_receipt_lines l ON l.receipt_id = r.id
           WHERE r.company_id = ${companyId}::uuid AND r.status = 'CONFIRMED' AND r.purchase_order_id IS NOT NULL
             AND l.quantity > l.billed_qty`.then(n)
      : zero,
  ]);
  const deliveryCount = (st: string) => deliveries.find((d) => d.status === st)?._count._all ?? 0;

  const counts: Record<string, number> = {};
  // What each badge is made of (source → number), so a menu that lists the same work twice adds it up once.
  const parts: Record<string, Record<string, number>> = {};
  const put = (path: string, value: number, source: string) => {
    if (value <= 0) return;
    counts[path] = (counts[path] ?? 0) + value;
    (parts[path] ??= {})[source] = value;
  };

  // ── Sales
  if (attention) {
    put('/app/commerce', attention.online, 'online');
    put('/app/commerce', attention.ai, 'ai');
    put('/app/commerce', attention.table, 'table');
    put('/app/commerce', attention.quotes, 'quotes');
    put('/app/commerce?tab=orders', attention.online, 'online');
    put('/app/commerce?tab=orders', attention.ai, 'ai');
    put('/app/commerce?tab=quotations', attention.quotes, 'quotes');
    put('/app/commerce?tab=table_qr', attention.table, 'table');
    put('/app/sales/ai-agent', attention.ai, 'ai');
  }
  if (can(sales, 'READ')) {
    put('/app/sales-invoices', overdueInvoices, 'overdue_invoices');
    put('/app/sales-invoices?tab=unpaid', overdueInvoices, 'overdue_invoices');
    put('/app/customers/income-tracker', overdueInvoices, 'overdue_invoices');
    put('/app/customers/statements', overdueInvoices, 'overdue_invoices');
  }
  put('/app/sales/fulfillment', toShip, 'to_ship');
  put('/app/sales/deliveries', deliveryCount('CONFIRMED'), 'ready_to_send');
  put('/app/sales/deliveries', deliveryCount('SENT'), 'on_the_way');
  put('/app/sales/deliveries', deliveryCount('NOT_RECEIVED'), 'not_received');
  // ── Customers / CRM
  put('/app/crm/leads', newLeads, 'new_leads');
  put('/app/crm/tasks', dueTasks, 'due_tasks');
  // ── Money in / out
  if (can(finance, 'READ')) put('/app/accounting/ar', overdueInvoices, 'overdue_invoices');
  put('/app/accounting/ap', billsToApprove, 'bills_to_approve');
  put('/app/accounting/ap', billsOverdue, 'bills_overdue');
  put('/app/vendors/tracker', billsToApprove, 'bills_to_approve');
  put('/app/vendors/tracker', billsOverdue, 'bills_overdue');
  put('/app/vendors/tracker', posToApprove, 'pos_to_approve');
  put('/app/vendors/tracker', receivedNotBilled, 'received_not_billed');
  put('/app/vendors/pay-bills', billsOverdue, 'bills_overdue');
  put('/app/vendors/orders', posToApprove, 'pos_to_approve');
  put('/app/vendors/receive', posToReceive, 'pos_to_receive');
  put('/app/vendors/bill-received', receivedNotBilled, 'received_not_billed');
  // ── Stock
  put('/app/stock/approvals', transfersToApprove, 'transfers_to_approve');
  put('/app/stock/transfers', transfersToReceive, 'transfers_to_receive');
  put('/app/stock/transfers', transfersToSend, 'transfers_to_send');
  put('/app/stock/inventory', countsToApprove, 'counts_to_approve');
  // ── HR
  put('/app/payroll/leave', leaveToApprove, 'leave');
  put('/app/attendance', overtimeToApprove, 'overtime');
  put('/app/payroll/approvals', payrollToApprove, 'payroll');

  return { counts, parts, orders: attention };
}

function ownerFilter(userId: string) {
  return Prisma.sql`AND (owner_user_id = ${userId}::uuid OR owner_user_id IS NULL)`;
}
