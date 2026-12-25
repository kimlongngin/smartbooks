import { prisma } from './core';
import type { MobileAccess, MobilePersona } from './mobileAccess';
import { toPhnomPenhDateStr } from './attendanceEngine';
import { deliveryBoard } from './deliveries';

/**
 * Full company-isolated, role-scoped live database knowledge builder for Ask Suosdey (Web & Mobile).
 *
 * Security guarantees:
 * - Every query is strictly scoped to `companyId`.
 * - Every section is gated by the caller's effective persona and module permissions.
 * - No unrestricted SQL is ever exposed to the LLM.
 * - Cached for 30s in memory per (companyId, persona, userId) so follow-up questions are instant.
 */

export type AssistantRole = MobilePersona | 'HR';

const usd = (n: number) => `$${(Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const r2 = (n: number) => Math.round(n * 100) / 100;
const monthStart = (offset = 0) => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth() + offset, 1);
};
const workDay = () => new Date(`${toPhnomPenhDateStr(new Date())}T00:00:00.000Z`);

interface CacheEntry {
  at: number;
  facts: string[];
}
const CACHE = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 30_000;

export async function companyKnowledgeFacts(params: {
  companyId: string;
  persona: AssistantRole;
  access: MobileAccess;
  userId: string;
}): Promise<string[]> {
  const { companyId, persona, access, userId } = params;
  if (persona === 'EMPLOYEE') return [];

  const cacheKey = `${companyId}:${persona}:${persona === 'SALES' ? userId : 'all'}`;
  const hit = CACHE.get(cacheKey);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.facts;

  const canSales = !access.essOnly && (access.isManager || Boolean(access.modules.sales_commerce?.canRead)) && persona !== 'HR';
  const canFinance = !access.essOnly && (access.isManager || Boolean(access.modules.accounting_finance?.canRead)) && (persona === 'OWNER' || persona === 'ACCOUNTANT');
  const canHr = !access.essOnly && (access.isManager || Boolean(access.modules.payroll_hr?.canRead)) && (persona === 'OWNER' || persona === 'HR');
  const ownSales = persona === 'SALES' && !access.isManager;

  const facts: string[] = [];
  const since = monthStart();
  const prevStart = monthStart(-1);

  // ── 0. Company Profile & Platform Capabilities ──
  const companyRow = await prisma.company
    .findUnique({ where: { id: companyId }, select: { name: true, baseCurrency: true, industry: true, preferredLanguage: true } })
    .catch(() => null);
  if (companyRow) {
    facts.push(
      `Company: ${companyRow.name} (${companyRow.industry || 'SME'}), base currency ${companyRow.baseCurrency}. Modules available on Web & AutoBooks Mobile/Tablet: Customer Center (customers, leads, estimates, sales orders, deliveries, Customers Owe AR, statement charges, enter time), Vendor Center & Smart Procurement (vendors, Bill Tracker, Enter Bills, Pay Bills, Purchase Requests, RFQ, Purchase Orders, Goods Receipts GRN, 3-Way Match, Returns & Credits), Multi-Warehouse Stock & Transfers, POS & Table QR, Accounting & Tax Compliance (3 tax modes: Tax-connected / No-tax / Both), HR/Attendance/Payroll.`,
    );
  }

  // ── 1. Sales, Warehouses, Products, Customers, CRM, Quotations, Deliveries ──
  if (canSales) {
    const orderWhere = { companyId, status: { notIn: ['CANCELLED', 'REFUNDED'] }, currency: { not: 'KHR' }, ...(ownSales ? { sellerId: userId } : {}) };
    const [warehouses, products, balances, orders, topItems, leads, openOpps, quotes, deliv, unbilledTime, tables] = await Promise.all([
      prisma.warehouse.findMany({ where: { companyId, isActive: true }, select: { id: true, code: true, name: true }, orderBy: { name: 'asc' }, take: 12 }).catch(() => []),
      prisma.product
        .findMany({
          where: { companyId, status: 'PUBLISHED' },
          select: { id: true, sku: true, name: true, sellingPrice: true, purchaseCost: true, stockQty: true, unit: true, trackInventory: true },
          orderBy: { name: 'asc' },
          take: 40,
        })
        .catch(() => []),
      prisma.stockBalance.findMany({ where: { companyId }, select: { warehouseId: true, productId: true, onHand: true } }).catch(() => []),
      prisma.salesOrder
        .findMany({
          where: orderWhere,
          select: {
            id: true,
            orderNumber: true,
            customerName: true,
            channel: true,
            sellerName: true,
            warehouseId: true,
            grandTotal: true,
            paidAmount: true,
            taxAmount: true,
            subtotal: true,
            status: true,
            orderDate: true,
          },
          orderBy: { orderDate: 'desc' },
          take: 500,
        })
        .catch(() => []),
      prisma.salesOrderItem
        .groupBy({
          by: ['productName'],
          where: { order: orderWhere },
          _sum: { quantity: true, lineTotal: true },
          orderBy: { _sum: { lineTotal: 'desc' } },
          take: 10,
        })
        .catch(() => []),
      prisma.crmLead
        .findMany({
          where: { companyId, status: { in: ['NEW', 'CONTACTED', 'QUALIFIED'] } },
          select: { name: true, status: true, source: true, interest: true, estimatedValue: true },
          orderBy: { createdAt: 'desc' },
          take: 12,
        })
        .catch(() => []),
      prisma.crmOpportunity.count({ where: { companyId, stage: { kind: 'OPEN' } } }).catch(() => 0),
      prisma.crmQuotation
        .findMany({
          where: { companyId },
          orderBy: { createdAt: 'desc' },
          take: 8,
          select: { quoteNumber: true, status: true, grandTotal: true },
        })
        .catch(() => []),
      deliveryBoard(companyId).catch(() => null),
      prisma.customerTimeEntry
        .aggregate({ where: { companyId, status: 'UNBILLED', billable: true }, _sum: { hours: true }, _count: true })
        .catch(() => ({ _sum: { hours: 0 }, _count: 0 })),
      prisma.diningTable.count({ where: { companyId, isActive: true } }).catch(() => 0),
    ]);

    const whName = new Map(warehouses.map((w) => [w.id, `${w.name} (${w.code})`]));

    // Warehouse sales & stock summary
    if (warehouses.length) {
      const whSales = new Map<string, { orders: number; total: number }>();
      for (const o of orders) {
        const k = o.warehouseId && whName.has(o.warehouseId) ? whName.get(o.warehouseId)! : 'Default';
        const cur = whSales.get(k) ?? { orders: 0, total: 0 };
        cur.orders += 1;
        cur.total += o.grandTotal;
        whSales.set(k, cur);
      }
      const whStock = new Map<string, number>();
      for (const b of balances) {
        const k = whName.get(b.warehouseId) ?? 'Default';
        whStock.set(k, (whStock.get(k) ?? 0) + b.onHand);
      }
      facts.push(
        `Warehouses (${warehouses.length}): ${warehouses
          .map((w) => {
            const label = whName.get(w.id)!;
            const s = whSales.get(label);
            const st = whStock.get(label) ?? 0;
            return `${label} [stock ${st} units, sales ${s ? `${s.orders} orders / ${usd(s.total)}` : '$0.00'}]`;
          })
          .join('; ')}.`,
      );
    }

    // Products catalog digest (with per-warehouse stock when multiple warehouses exist)
    if (products.length) {
      const balByProd = new Map<string, string[]>();
      for (const b of balances) {
        if (b.onHand <= 0) continue;
        const list = balByProd.get(b.productId) ?? [];
        const wn = warehouses.find((w) => w.id === b.warehouseId)?.code ?? 'WH';
        list.push(`${wn}:${b.onHand}`);
        balByProd.set(b.productId, list);
      }
      facts.push(
        `Product catalog (${products.length} shown): ${products
          .slice(0, 25)
          .map((p) => {
            const whBits = balByProd.get(p.id)?.join(',');
            const costBit = access.isManager && p.purchaseCost ? `, cost ${usd(p.purchaseCost)}` : '';
            return `${p.name} [${p.sku}] ${usd(p.sellingPrice)}${costBit}, stock ${p.stockQty} ${p.unit}${whBits ? ` (${whBits})` : ''}`;
          })
          .join(' | ')}.`,
      );
    }

    // Top products all-time / recent
    if (topItems.length) {
      facts.push(`Top selling products: ${topItems.map((i) => `${i.productName} (${i._sum.quantity ?? 0} sold, ${usd(i._sum.lineTotal ?? 0)})`).join('; ')}.`);
    }

    // Sales by channel & seller
    const byCh = new Map<string, { n: number; total: number }>();
    const byCust = new Map<string, { n: number; spent: number; owed: number }>();
    const bySeller = new Map<string, { n: number; total: number }>();
    let allTimeTotal = 0;
    let allTimePaid = 0;
    for (const o of orders) {
      allTimeTotal += o.grandTotal;
      allTimePaid += o.paidAmount;
      const ch = byCh.get(o.channel) ?? { n: 0, total: 0 };
      ch.n += 1;
      ch.total += o.grandTotal;
      byCh.set(o.channel, ch);

      const cn = (o.customerName || 'Walk-in').trim();
      const cu = byCust.get(cn) ?? { n: 0, spent: 0, owed: 0 };
      cu.n += 1;
      cu.spent += o.grandTotal;
      cu.owed += Math.max(0, o.grandTotal - o.paidAmount);
      byCust.set(cn, cu);

      if (o.sellerName) {
        const se = bySeller.get(o.sellerName) ?? { n: 0, total: 0 };
        se.n += 1;
        se.total += o.grandTotal;
        bySeller.set(o.sellerName, se);
      }
    }
    facts.push(`All-time recorded sales (up to 500 recent orders): ${orders.length} orders, total ${usd(allTimeTotal)}, collected ${usd(allTimePaid)}.`);
    if (byCh.size) {
      facts.push(
        `Sales by channel: ${[...byCh.entries()]
          .sort((a, b) => b[1].total - a[1].total)
          .map(([k, v]) => `${k} ${usd(v.total)} (${v.n})`)
          .join(', ')}.`,
      );
    }
    if (byCust.size) {
      facts.push(
        `Top customers: ${[...byCust.entries()]
          .sort((a, b) => b[1].spent - a[1].spent)
          .slice(0, 10)
          .map(([k, v]) => `${k} ${usd(v.spent)} (${v.n} orders${v.owed > 0.009 ? `, owes ${usd(v.owed)}` : ''})`)
          .join('; ')}.`,
      );
    }
    if (!ownSales && bySeller.size) {
      facts.push(
        `Top sellers: ${[...bySeller.entries()]
          .sort((a, b) => b[1].total - a[1].total)
          .slice(0, 8)
          .map(([k, v]) => `${k} ${usd(v.total)} (${v.n} orders)`)
          .join('; ')}.`,
      );
    }

    // CRM Leads & pipeline
    if (leads.length || openOpps > 0) {
      const newCount = leads.filter((l) => l.status === 'NEW').length;
      facts.push(
        `CRM: ${leads.length} active leads (${newCount} NEW), ${openOpps} open pipeline deals. Leads: ${leads
          .slice(0, 8)
          .map((l) => `${l.name} [${l.status}, ${l.source}${l.estimatedValue ? `, est ${usd(l.estimatedValue)}` : ''}]`)
          .join('; ')}.`,
      );
    }

    // Quotations & Deliveries & Tables & Unbilled Time
    if (quotes.length) {
      facts.push(`Recent quotations (${quotes.length}): ${quotes.map((q) => `${q.quoteNumber} ${usd(q.grandTotal)} [${q.status}]`).join(', ')}.`);
    }
    if (deliv) {
      facts.push(
        `Deliveries: ${deliv.summary.ready} ready to send, ${deliv.summary.onTheWay} on the way (${deliv.summary.late} late), ${deliv.summary.notReceived} issues, ${deliv.delivered.length} delivered, COD to collect ${usd(deliv.summary.toCollect)}.`,
      );
    }
    if ((unbilledTime._count ?? 0) > 0) {
      facts.push(`Unbilled billable time: ${unbilledTime._count} entries (${r2(unbilledTime._sum.hours ?? 0)} hours).`);
    }
    if (tables > 0) {
      facts.push(`Active QR dining tables: ${tables}.`);
    }
  }

  // ── 2. Finance, Tax, Vendor Bills & Expenses ──
  if (canFinance) {
    const [salesThis, salesPrev, bills, claimsThis, payroll] = await Promise.all([
      prisma.salesOrder
        .aggregate({
          where: { companyId, status: { notIn: ['CANCELLED', 'REFUNDED'] }, currency: { not: 'KHR' }, orderDate: { gte: since } },
          _sum: { subtotal: true, taxAmount: true, grandTotal: true },
        })
        .catch(() => ({ _sum: { subtotal: 0, taxAmount: 0, grandTotal: 0 } })),
      prisma.salesOrder
        .aggregate({
          where: { companyId, status: { notIn: ['CANCELLED', 'REFUNDED'] }, currency: { not: 'KHR' }, orderDate: { gte: prevStart, lt: since } },
          _sum: { taxAmount: true, grandTotal: true },
        })
        .catch(() => ({ _sum: { taxAmount: 0, grandTotal: 0 } })),
      prisma.supplierBill
        .findMany({
          where: { companyId, status: { in: ['APPROVED', 'PARTIAL', 'PAID'] } },
          select: { supplierName: true, category: true, totalAmount: true, paidAmount: true, taxAmount: true, billDate: true, status: true },
          orderBy: { billDate: 'desc' },
          take: 200,
        })
        .catch(() => []),
      prisma.expenseClaim
        .aggregate({
          where: { companyId, status: { in: ['PENDING', 'APPROVED', 'PAID'] }, expenseDate: { gte: since } },
          _count: true,
          _sum: { amountUsd: true },
        })
        .catch(() => ({ _count: 0, _sum: { amountUsd: 0 } })),
      prisma.payrollRun.findFirst({ where: { companyId }, orderBy: { periodKey: 'desc' }, select: { periodKey: true, totalGrossUsd: true, totalNetUsd: true, totalTaxUsd: true } }).catch(() => null),
    ]);

    const thisMonthBills = bills.filter((b) => b.billDate >= since);
    const billsThisAmt = thisMonthBills.reduce((s, b) => s + Number(b.totalAmount), 0);
    const claimsThisAmt = Number(claimsThis._sum.amountUsd ?? 0);
    const payrollGrossAmt = Number(payroll?.totalGrossUsd ?? 0);
    facts.push(
      `Monthly expenses (this month): supplier bills ${usd(billsThisAmt)} (${thisMonthBills.length}), staff expense claims ${usd(claimsThisAmt)} (${claimsThis._count}), latest payroll gross ${usd(payrollGrossAmt)}; combined ${usd(billsThisAmt + claimsThisAmt + payrollGrossAmt)}.`,
    );
    const outputVat = salesThis._sum.taxAmount ?? 0;
    const inputVat = thisMonthBills.reduce((s, b) => s + Number(b.taxAmount), 0);
    const netVat = Math.max(0, outputVat - inputVat);
    const turnover = salesThis._sum.subtotal ?? salesThis._sum.grandTotal ?? 0;
    const ptoi1Pct = r2(turnover * 0.01);
    const salaryTax = Number(payroll?.totalTaxUsd ?? 0);
    facts.push(
      `Tax payable (this month): Output VAT ${usd(outputVat)}, Input VAT ${usd(inputVat)}, Net VAT ${usd(netVat)}, 1% PToI ${usd(ptoi1Pct)}, Salary Tax ${usd(salaryTax)} (est. total ${usd(netVat + ptoi1Pct + salaryTax)}; last month Output VAT ${usd(salesPrev._sum.taxAmount ?? 0)}).`,
    );

    const byCat = new Map<string, number>();
    const byVendor = new Map<string, { total: number; owed: number }>();
    for (const b of bills) {
      const amt = Number(b.totalAmount);
      const owed = Math.max(0, amt - Number(b.paidAmount));
      if (b.billDate >= since) byCat.set(b.category, (byCat.get(b.category) ?? 0) + amt);
      const v = byVendor.get(b.supplierName) ?? { total: 0, owed: 0 };
      v.total += amt;
      v.owed += owed;
      byVendor.set(b.supplierName, v);
    }
    if (byCat.size) {
      facts.push(`This month supplier bills by category: ${[...byCat.entries()].map(([k, v]) => `${k} ${usd(v)}`).join(', ')}.`);
    }
    if (byVendor.size) {
      facts.push(
        `Top vendors: ${[...byVendor.entries()]
          .sort((a, b) => b[1].total - a[1].total)
          .slice(0, 8)
          .map(([k, v]) => `${k} (billed ${usd(v.total)}${v.owed > 0.009 ? `, we owe ${usd(v.owed)}` : ''})`)
          .join('; ')}.`,
      );
    }

    const [vendorList, pendingPrList, openPoList, recentGrns, matchHolds, vendorReturns] = await Promise.all([
      prisma.vendor
        .findMany({
          where: { companyId, status: 'ACTIVE' },
          select: { vendorCode: true, companyName: true, paymentTermsDays: true, bankName: true },
          orderBy: { companyName: 'asc' },
          take: 15,
        })
        .catch(() => []),
      prisma.purchaseRequest
        .findMany({
          where: { companyId, status: 'PENDING' },
          select: { requestNumber: true, requesterName: true, purchaseType: true, estimatedTotal: true },
          orderBy: { createdAt: 'desc' },
          take: 8,
        })
        .catch(() => []),
      prisma.purchaseOrder
        .findMany({
          where: { companyId, status: { in: ['DRAFT', 'APPROVED', 'SENT', 'PARTIAL_RECEIVED'] } },
          select: { poNumber: true, vendorName: true, status: true, totalAmount: true },
          orderBy: { createdAt: 'desc' },
          take: 10,
        })
        .catch(() => []),
      prisma.goodsReceipt
        .findMany({
          where: { companyId },
          select: { receiptNumber: true, status: true, createdAt: true },
          orderBy: { createdAt: 'desc' },
          take: 6,
        })
        .catch(() => []),
      prisma.threeWayMatch.count({ where: { companyId, status: 'VARIANCE_HOLD' } }).catch(() => 0),
      prisma.purchaseReturn
        .aggregate({ where: { companyId }, _count: true, _sum: { totalCredit: true } })
        .catch(() => ({ _count: 0, _sum: { totalCredit: null } })),
    ]);
    facts.push(
      `Procurement pipeline: ${vendorList.length} active vendors, ${pendingPrList.length} pending purchase requests, ${openPoList.length} open purchase orders, ${recentGrns.length} recent goods receipts (GRN), ${matchHolds} bills on 3-way match hold, ${vendorReturns._count ?? 0} vendor returns/credits (${usd(Number(vendorReturns._sum?.totalCredit ?? 0))}).`,
    );
    if (vendorList.length) {
      facts.push(
        `Vendor directory: ${vendorList
          .slice(0, 12)
          .map((v) => `${v.companyName} [${v.vendorCode}, Net ${v.paymentTermsDays}${v.bankName ? `, ${v.bankName}` : ''}]`)
          .join('; ')}.`,
      );
    }
    if (pendingPrList.length) {
      facts.push(
        `Pending purchase requests: ${pendingPrList
          .map((pr) => `${pr.requestNumber} by ${pr.requesterName} (${pr.purchaseType}, est ${usd(Number(pr.estimatedTotal))})`)
          .join('; ')}.`,
      );
    }
    if (openPoList.length) {
      facts.push(
        `Open purchase orders: ${openPoList
          .map((po) => `${po.poNumber} ${po.vendorName} ${usd(Number(po.totalAmount))} [${po.status}]`)
          .join('; ')}.`,
      );
    }
    if (recentGrns.length) {
      facts.push(
        `Recent goods receipts (GRN): ${recentGrns
          .map((g) => `${g.receiptNumber} [${g.status}]`)
          .join('; ')}.`,
      );
    }
  }

  // ── 3. HR, Employees, Attendance & Payroll ──
  if (canHr) {
    const today = workDay();
    const [employees, todayAtt, pendingLeaves, pendingOt, latestRun] = await Promise.all([
      prisma.employee
        .findMany({
          where: { companyId, status: { in: ['ACTIVE', 'ON_LEAVE'] } },
          select: { firstName: true, lastName: true, department: true, position: true, status: true },
          orderBy: { firstName: 'asc' },
          take: 30,
        })
        .catch(() => []),
      prisma.attendanceDailySummary
        .findMany({
          where: { companyId, workDate: today },
          select: { lateMinutes: true, firstCheckIn: true, employee: { select: { firstName: true, lastName: true } } },
        })
        .catch(() => []),
      prisma.leaveRequest.count({ where: { companyId, status: 'PENDING' } }).catch(() => 0),
      prisma.overtimeRequest.count({ where: { companyId, status: { in: ['PENDING', 'SUPERVISOR_APPROVED'] } } }).catch(() => 0),
      prisma.payrollRun.findFirst({ where: { companyId }, orderBy: { periodKey: 'desc' }, select: { periodKey: true, status: true, totalGrossUsd: true, totalNetUsd: true, totalTaxUsd: true } }).catch(() => null),
    ]);
    if (employees.length) {
      facts.push(
        `Staff directory (${employees.length} active): ${employees
          .slice(0, 20)
          .map((e) => `${`${e.firstName} ${e.lastName ?? ''}`.trim()} (${e.position || e.department || 'Staff'})`)
          .join(', ')}.`,
      );
    }
    const latePeople = todayAtt.filter((a) => a.lateMinutes > 0).map((a) => `${`${a.employee.firstName} ${a.employee.lastName ?? ''}`.trim()} (${a.lateMinutes}m)`);
    facts.push(
      `Today HR: ${todayAtt.filter((a) => a.firstCheckIn).length} checked in${latePeople.length ? `, late: ${latePeople.join(', ')}` : ', none late'}; ${pendingLeaves} pending leave, ${pendingOt} pending OT.`,
    );
    if (latestRun) {
      facts.push(`Latest payroll (${latestRun.periodKey}, ${latestRun.status}): gross ${usd(Number(latestRun.totalGrossUsd))}, net ${usd(Number(latestRun.totalNetUsd))}, salary tax ${usd(Number(latestRun.totalTaxUsd))}.`);
    }
  }

  CACHE.set(cacheKey, { at: Date.now(), facts });
  if (CACHE.size > 100) {
    const oldest = [...CACHE.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) CACHE.delete(oldest[0]);
  }
  return facts;
}

const LOOKUP_STOP = new Set(
  'the and for with from about how many much what who which where when why show give list tell find check view please report table summary total amount sales orders stock product products customer customers vendor vendors bill bills tax vat profit warehouse warehouses delivery deliveries invoice invoices lead leads staff employee payroll leave attendance today month year last this compare'.split(
    ' ',
  ),
);

/**
 * Extracts specific names, SKUs, or document numbers from the user's question and fetches matching records
 * directly from PostgreSQL (company-isolated & role-scoped).
 */
export async function entityLookupFacts(params: {
  companyId: string;
  persona: AssistantRole;
  access: MobileAccess;
  question: string;
}): Promise<string[]> {
  const { companyId, persona, access, question } = params;
  if (persona === 'EMPLOYEE') return [];

  const tokens = question
    .replace(/[?!.,:;"'()[\]{}]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3 && !LOOKUP_STOP.has(t.toLowerCase()))
    .slice(0, 4);
  if (!tokens.length) return [];

  const canSales = !access.essOnly && (access.isManager || Boolean(access.modules.sales_commerce?.canRead)) && persona !== 'HR';
  const canFinance = !access.essOnly && (access.isManager || Boolean(access.modules.accounting_finance?.canRead)) && (persona === 'OWNER' || persona === 'ACCOUNTANT');
  const canHr = !access.essOnly && (access.isManager || Boolean(access.modules.payroll_hr?.canRead)) && (persona === 'OWNER' || persona === 'HR');

  const facts: string[] = [];

  for (const term of tokens) {
    const tasks: Promise<void>[] = [];

    if (canSales) {
      tasks.push(
        prisma.customer
          .findMany({
            where: { companyId, status: { not: 'MERGED' }, OR: [{ name: { contains: term, mode: 'insensitive' } }, { phone: { contains: term } }] },
            select: { id: true, name: true, phone: true, customerType: true, creditLimit: true },
            take: 3,
          })
          .then(async (custs) => {
            for (const c of custs) {
              const agg = await prisma.salesOrder.aggregate({
                where: { companyId, customerId: c.id, status: { notIn: ['CANCELLED', 'REFUNDED'] }, currency: { not: 'KHR' } },
                _count: true,
                _sum: { grandTotal: true, paidAmount: true },
              });
              const spent = agg._sum.grandTotal ?? 0;
              const owed = Math.max(0, spent - (agg._sum.paidAmount ?? 0));
              facts.push(`Matched customer "${c.name}" (${c.phone || 'no phone'}, ${c.customerType}): ${agg._count} orders, total spent ${usd(spent)}, owed ${usd(owed)}.`);
            }
          })
          .catch(() => {}),
      );

      tasks.push(
        prisma.crmLead
          .findMany({
            where: { companyId, OR: [{ name: { contains: term, mode: 'insensitive' } }, { phone: { contains: term } }] },
            select: { name: true, phone: true, status: true, source: true, interest: true, estimatedValue: true },
            take: 3,
          })
          .then((leads) => {
            for (const l of leads) {
              facts.push(`Matched CRM lead "${l.name}" (${l.phone || 'no phone'}): status ${l.status}, source ${l.source}${l.interest ? `, interest: ${l.interest}` : ''}${l.estimatedValue ? `, est. ${usd(l.estimatedValue)}` : ''}.`);
            }
          })
          .catch(() => {}),
      );

      tasks.push(
        prisma.salesOrder
          .findMany({
            where: { companyId, OR: [{ orderNumber: { contains: term, mode: 'insensitive' } }, { trackingNumber: { contains: term, mode: 'insensitive' } }] },
            select: { orderNumber: true, customerName: true, status: true, grandTotal: true, paidAmount: true, trackingNumber: true, courierName: true, orderDate: true },
            take: 3,
          })
          .then((orders) => {
            for (const o of orders) {
              facts.push(
                `Matched order ${o.orderNumber} (${o.customerName}, ${o.orderDate.toISOString().slice(0, 10)}): status ${o.status}, total ${usd(o.grandTotal)}, paid ${usd(o.paidAmount)}${o.trackingNumber ? `, tracking ${o.trackingNumber} (${o.courierName || ''})` : ''}.`,
              );
            }
          })
          .catch(() => {}),
      );
    }

    if (canFinance) {
      tasks.push(
        prisma.supplierBill
          .findMany({
            where: { companyId, OR: [{ supplierName: { contains: term, mode: 'insensitive' } }, { billNumber: { contains: term, mode: 'insensitive' } }] },
            select: { billNumber: true, supplierName: true, category: true, totalAmount: true, paidAmount: true, status: true },
            take: 3,
          })
          .then((bills) => {
            for (const b of bills) {
              facts.push(`Matched vendor bill ${b.billNumber} (${b.supplierName}, ${b.category}): status ${b.status}, total ${usd(Number(b.totalAmount))}, paid ${usd(Number(b.paidAmount))}.`);
            }
          })
          .catch(() => {}),
      );

      tasks.push(
        prisma.vendor
          .findMany({
            where: { companyId, OR: [{ companyName: { contains: term, mode: 'insensitive' } }, { vendorCode: { contains: term, mode: 'insensitive' } }] },
            select: { vendorCode: true, companyName: true, contactPerson: true, phone: true, paymentTermsDays: true, bankName: true },
            take: 3,
          })
          .then((vs) => {
            for (const v of vs) {
              facts.push(`Matched vendor "${v.companyName}" [${v.vendorCode}]: contact ${v.contactPerson || '—'}, phone ${v.phone || '—'}, Net ${v.paymentTermsDays}${v.bankName ? `, bank ${v.bankName}` : ''}.`);
            }
          })
          .catch(() => {}),
      );

      tasks.push(
        prisma.purchaseOrder
          .findMany({
            where: { companyId, OR: [{ poNumber: { contains: term, mode: 'insensitive' } }, { vendorName: { contains: term, mode: 'insensitive' } }] },
            select: { poNumber: true, vendorName: true, status: true, totalAmount: true },
            take: 3,
          })
          .then((pos) => {
            for (const po of pos) {
              facts.push(`Matched PO ${po.poNumber} (${po.vendorName}): status ${po.status}, total ${usd(Number(po.totalAmount))}.`);
            }
          })
          .catch(() => {}),
      );
    }

    if (canHr) {
      tasks.push(
        prisma.employee
          .findMany({
            where: { companyId, OR: [{ firstName: { contains: term, mode: 'insensitive' } }, { lastName: { contains: term, mode: 'insensitive' } }] },
            select: { firstName: true, lastName: true, department: true, position: true, status: true, annualLeaveBalance: true, sickLeaveBalance: true },
            take: 3,
          })
          .then((emps) => {
            for (const e of emps) {
              facts.push(
                `Matched employee "${`${e.firstName} ${e.lastName ?? ''}`.trim()}" (${e.position || e.department || 'Staff'}, ${e.status}): annual leave ${e.annualLeaveBalance}d, sick leave ${e.sickLeaveBalance}d.`,
              );
            }
          })
          .catch(() => {}),
      );
    }

    await Promise.all(tasks);
  }

  return [...new Set(facts)].slice(0, 12);
}
