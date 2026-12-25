import { prisma } from './core';
import type { MobileAccess, MobilePersona } from './mobileAccess';
import { toPhnomPenhDateStr } from './attendanceEngine';
import { findAssistantProducts, productAccess, productFacts, productIntent, type AssistantProduct } from './assistantProducts';
import { deliveryBoard } from './deliveries';
import { getTaxMode } from './taxMode';
import { webChatUrl } from './webChat';

/**
 * The structured parts of an assistant answer: tables, product cards with photos, links into app screens,
 * notices (e.g. "not part of your access") and follow-up questions. Everything is built from the database
 * for the person's role; the model only writes the short text above them.
 */

export type AssistantBlock =
  | { type: 'table'; title: string; columns: string[]; align?: ('left' | 'right' | 'center')[]; rows: string[][]; footer?: string }
  | { type: 'products'; title: string; items: AssistantProduct[]; chatLink: string | null }
  | { type: 'links'; items: { label: string; route: string; icon: string }[] }
  | { type: 'notice'; tone: 'info' | 'warning'; text: string };

export interface AssistantExtras {
  blocks: AssistantBlock[];
  /** Extra facts for the model, so its text agrees with the tables and cards. */
  facts: string[];
  followUps: string[];
  /** When the whole question is outside the person's access, this is the full reply (no model call). */
  policyReply: string | null;
}

const usd = (n: number) => `$${(Math.round(n * 100) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const isKhmer = (t: string) => /[ក-៿]/.test(t);
const monthStart = (offset = 0) => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth() + offset, 1);
};
const dayStart = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};
const ppTime = (d: Date | null) => (d ? new Date(d.getTime() + 7 * 3600_000).toISOString().slice(11, 16) : '—');

const TOPICS = {
  tax: /\b(tax(es)?|vat|wht|withholding|gdt|ptoi|tax payable|tax report|tax filing)\b|ពន្ធ|អាករ/i,
  expenses: /\b(expens\w*|expend\w*|spending|spent|outflow|outgoings?|operating costs?|overhead|purchases?|buy\w*\s+(some\s+)?stuff)\b|ចំណាយ|ការចំណាយ|ចាយវាយ/i,
  warehouse: /\b(warehouses?|branch(es)?|locations?|storefronts?|shops?)\b|ឃ្លាំង|សាខា/i,
  delivery: /\b(deliver(y|ies|ed)|shipping|dispatch(ed)?|courier|tracking|driver|cod|on the way|not received)\b|ដឹកជញ្ជូន|លេខតាមដាន|អ្នកដឹក/i,
  customers: /\b(customers?|clients?|buyers?|top customers?|best customers?|who bought|most bought|crm|leads?|pipeline|opportunities)\b|អតិថិជន|លីដ|អ្នកណា.{0,12}ទិញ|ទិញច្រើន|ទិញជាងគេ|អ្នកទិញ|ភ្ញៀវ/i,
  channels: /\b(channels?|by channel|pos|facebook|telegram|web chat|table qr|online|offline|sellers?|salesperson|salespeople|who sold|leaderboard)\b|ឆានែល|អ្នកលក់|អ្នកណា.{0,12}លក់/i,
  profit: /\b(profit|margin|cogs|cost of goods|gross|net income|p&l|profitability)\b|ប្រាក់ចំណេញ|ចំណេញ|ថ្លៃដើម/i,
  recentOrders: /\b(recent orders?|latest orders?|last orders?|order list|invoices?)\b|ការបញ្ជាទិញថ្មី|វិក្កយបត្រ/i,
  unpaid: /\b(owe|owes|owing|unpaid|overdue|receivables?|debts?|outstanding|collect)\b|ជំពាក់|ហួសកាលកំណត់|បំណុល|មិនទាន់បង់/i,
  payments: /\b(payments?|received|by method|aba|khqr|bakong|cash|wing)\b|ទទួលប្រាក់|វិធីបង់|ការបង់/i,
  sales: /\b(sales?|revenue|orders?|sold|sole|income|business|compare|last month|today)\b|ការលក់|ចំណូល|អាជីវកម្ម|ប្រៀបធៀប|ការបញ្ជាទិញ/i,
  leave: /\b(leave|days? off|vacation|annual|sick)\b|ច្បាប់/i,
  attendance: /\b(late|attendance|check.?in|check.?out|worked|hours)\b|វត្តមាន|យឺត|ម៉ោងធ្វើការ/i,
  payslip: /\b(payslips?|salary|net pay|my pay|wage)\b|ប្រាក់ខែ/i,
  inbox: /\b(chats?|inbox|messages?|conversations?)\b|ឆាត|សារ/i,
  quotations: /\b(quotes?|quotations?|estimates?)\b|សម្រង់តម្លៃ|សម្រង់/i,
  approvals: /\b(approv\w*|requests?|pending)\b|អនុម័ត|សំណើ/i,
};

export async function assistantExtras(params: {
  persona: MobilePersona;
  access: MobileAccess;
  companyId: string;
  userId: string;
  employeeId: string | null;
  question: string;
}): Promise<AssistantExtras> {
  const { persona, access, companyId, userId, employeeId, question } = params;
  const km = isKhmer(question);
  const L = (en: string, kh: string) => (km ? kh : en);
  const blocks: AssistantBlock[] = [];
  const facts: string[] = [];
  const followUps: string[] = [];
  const links = new Map<string, { label: string; route: string; icon: string }>();
  const notices: string[] = [];
  let answered = false;

  const canSales = !access.essOnly && (access.isManager || Boolean(access.modules.sales_commerce?.canRead));
  const canFinance = !access.essOnly && (access.isManager || Boolean(access.modules.accounting_finance?.canRead));
  const hasEmployee = access.personas.includes('EMPLOYEE');
  const link = (route: string, label: string, icon: string) => links.set(route, { route, label, icon });

  // ── Tax payable & VAT report (Output VAT, Input VAT, 1% PToI, Salary Tax) ──
  if (TOPICS.tax.test(question)) {
    if (persona === 'EMPLOYEE' || (!canFinance && !access.isManager)) {
      notices.push(L('Tax figures are not part of your access.', 'ព័ត៌មានពន្ធ មិនមែនជាផ្នែកនៃសិទ្ធិរបស់អ្នកទេ។'));
    } else {
      answered = true;
      const since = monthStart();
      const prevStart = monthStart(-1);
      const [taxMode, salesThis, salesPrev, billsThis, payroll] = await Promise.all([
        getTaxMode(companyId),
        prisma.salesOrder.aggregate({
          where: { companyId, status: { notIn: ['CANCELLED', 'REFUNDED'] }, currency: { not: 'KHR' }, orderDate: { gte: since } },
          _sum: { subtotal: true, taxAmount: true, grandTotal: true },
        }),
        prisma.salesOrder.aggregate({
          where: { companyId, status: { notIn: ['CANCELLED', 'REFUNDED'] }, currency: { not: 'KHR' }, orderDate: { gte: prevStart, lt: since } },
          _sum: { subtotal: true, taxAmount: true, grandTotal: true },
        }),
        prisma.supplierBill.aggregate({
          where: { companyId, status: { in: ['APPROVED', 'PARTIAL', 'PAID'] }, billDate: { gte: since } },
          _sum: { taxAmount: true, totalAmount: true },
        }),
        prisma.payrollRun.findFirst({
          where: { companyId },
          orderBy: { periodKey: 'desc' },
          select: { periodKey: true, totalTaxUsd: true },
        }),
      ]);
      const outputVat = taxMode === 'NO_VAT' ? 0 : (salesThis._sum.taxAmount ?? 0);
      const inputVat = taxMode === 'NO_VAT' ? 0 : Number(billsThis._sum.taxAmount ?? 0);
      const netVat = Math.max(0, outputVat - inputVat);
      const turnover = salesThis._sum.subtotal ?? salesThis._sum.grandTotal ?? 0;
      const ptoi1Pct = Math.round(turnover * 0.01 * 100) / 100;
      const salaryTax = Number(payroll?.totalTaxUsd ?? 0);
      const totalEstimatedTax = netVat + ptoi1Pct + salaryTax;
      const prevOutputVat = taxMode === 'NO_VAT' ? 0 : (salesPrev._sum.taxAmount ?? 0);
      const modeLabel =
        taxMode === 'NO_VAT'
          ? L('No Tax (Not VAT-registered)', 'មិនភ្ជាប់ពន្ធ (គ្មានអតប)')
          : taxMode === 'BOTH'
            ? L('Both (VAT & No-VAT per sale)', 'ទាំងពីរ (មានអតប & គ្មានអតប)')
            : L('VAT-registered (10%)', 'ភ្ជាប់ពន្ធ (អតប ១០%)');

      blocks.push({
        type: 'table',
        title: L(`Tax payable summary · ${modeLabel}`, `របាយការណ៍ពន្ធត្រូវបង់ · ${modeLabel}`),
        columns: [L('Tax type', 'ប្រភេទពន្ធ'), L('Amount', 'ទឹកប្រាក់')],
        align: ['left', 'right'],
        rows: [
          ...(taxMode === 'NO_VAT'
            ? [[L('VAT (Output / Input)', 'អាករ VAT'), L('Not applicable (No-Tax mode)', 'មិនអនុវត្ត (គ្មានអតប)')]]
            : [
                [L('Output VAT (from sales)', 'អាករលើតម្លៃបន្ថែម លក់ (Output VAT)'), usd(outputVat)],
                [L('Input VAT (from supplier bills)', 'អាករលើតម្លៃបន្ថែម ទិញ (Input VAT)'), usd(inputVat)],
                [L('Net VAT payable', 'អាករ VAT សុទ្ធត្រូវបង់'), usd(netVat)],
              ]),
          [L('Prepayment on Income (1% PToI)', 'ប្រាក់រំដោះពន្ធលើប្រាក់ចំណូល (១%)'), usd(ptoi1Pct)],
          [
            payroll ? L(`Tax on Salary (${payroll.periodKey})`, `ពន្ធលើប្រាក់បៀវត្ស (${payroll.periodKey})`) : L('Tax on Salary', 'ពន្ធលើប្រាក់បៀវត្ស'),
            usd(salaryTax),
          ],
        ],
        footer: L(
          `Estimated total tax to pay: ${usd(totalEstimatedTax)}${taxMode !== 'NO_VAT' ? ` (last month Output VAT: ${usd(prevOutputVat)})` : ''}`,
          `ពន្ធត្រូវបង់ប៉ាន់ស្មានសរុប៖ ${usd(totalEstimatedTax)}${taxMode !== 'NO_VAT' ? ` (Output VAT ខែមុន៖ ${usd(prevOutputVat)})` : ''}`,
        ),
      });
      facts.push(
        `Company tax mode is ${taxMode}. This month tax summary: Output VAT ${usd(outputVat)}, Input VAT ${usd(inputVat)}, Net VAT payable ${usd(netVat)}, 1% Prepayment of Tax on Income (PToI) ${usd(ptoi1Pct)} on ${usd(turnover)} sales, Salary Tax ${usd(salaryTax)}. Total estimated tax payable: ${usd(totalEstimatedTax)}.`,
      );
      link('/tax', L('Tax Compliance', 'ពន្ធ និងអនុលោមភាព'), 'account_balance');
      link('/reports', L('Financial reports', 'របាយការណ៍ហិរញ្ញវត្ថុ'), 'insights');
      followUps.push(
        L('What is our profit and margin this month?', 'ប្រាក់ចំណេញខែនេះប៉ុន្មាន?'),
        L('Show sales summary', 'សង្ខេបការលក់ខែនេះ'),
      );
    }
  }

  // ── Monthly Expenses & Staff Spending (Supplier Bills + Staff Claims + Payroll) ──
  if (!answered && TOPICS.expenses.test(question)) {
    if (persona === 'EMPLOYEE' || (!canFinance && !access.isManager)) {
      notices.push(L('Company expense figures are not part of your access.', 'ព័ត៌មានចំណាយក្រុមហ៊ុន មិនមែនជាផ្នែកនៃសិទ្ធិរបស់អ្នកទេ។'));
    } else {
      answered = true;
      const since = monthStart();
      const prevStart = monthStart(-1);
      const thisPeriod = `${since.getFullYear()}-${String(since.getMonth() + 1).padStart(2, '0')}`;
      const prevPeriod = `${prevStart.getFullYear()}-${String(prevStart.getMonth() + 1).padStart(2, '0')}`;

      const [billsThis, billsPrev, claimsThis, claimsPrev, payrollThis, payrollPrev] = await Promise.all([
        prisma.supplierBill
          .findMany({
            where: { companyId, status: { in: ['APPROVED', 'PARTIAL', 'PAID'] }, billDate: { gte: since } },
            select: { billDate: true, supplierName: true, category: true, totalAmount: true, status: true },
            orderBy: { billDate: 'desc' },
            take: 100,
          })
          .catch(() => []),
        prisma.supplierBill
          .aggregate({
            where: { companyId, status: { in: ['APPROVED', 'PARTIAL', 'PAID'] }, billDate: { gte: prevStart, lt: since } },
            _sum: { totalAmount: true },
          })
          .catch(() => ({ _sum: { totalAmount: 0 } })),
        prisma.expenseClaim
          .findMany({
            where: { companyId, status: { in: ['PENDING', 'APPROVED', 'PAID'] }, expenseDate: { gte: since } },
            select: {
              expenseDate: true,
              category: true,
              merchant: true,
              description: true,
              amountUsd: true,
              status: true,
              employee: { select: { firstName: true, lastName: true } },
            },
            orderBy: { expenseDate: 'desc' },
            take: 100,
          })
          .catch(() => []),
        prisma.expenseClaim
          .aggregate({
            where: { companyId, status: { in: ['PENDING', 'APPROVED', 'PAID'] }, expenseDate: { gte: prevStart, lt: since } },
            _sum: { amountUsd: true },
          })
          .catch(() => ({ _sum: { amountUsd: 0 } })),
        prisma.payrollRun
          .findFirst({ where: { companyId, periodKey: thisPeriod }, select: { totalGrossUsd: true } })
          .catch(() => null),
        prisma.payrollRun
          .findFirst({ where: { companyId, periodKey: prevPeriod }, select: { totalGrossUsd: true } })
          .catch(() => null),
      ]);

      const billsThisTotal = billsThis.reduce((s, b) => s + Number(b.totalAmount), 0);
      const billsPrevTotal = Number(billsPrev._sum.totalAmount ?? 0);
      const claimsThisTotal = claimsThis.reduce((s, c) => s + Number(c.amountUsd), 0);
      const claimsPrevTotal = Number(claimsPrev._sum.amountUsd ?? 0);
      const payThisTotal = Number(payrollThis?.totalGrossUsd ?? 0);
      const payPrevTotal = Number(payrollPrev?.totalGrossUsd ?? 0);
      const grandThis = billsThisTotal + claimsThisTotal + payThisTotal;
      const grandPrev = billsPrevTotal + claimsPrevTotal + payPrevTotal;

      // Sub-breakdown of supplier bills by category
      const billByCat = new Map<string, number>();
      for (const b of billsThis) {
        billByCat.set(b.category, (billByCat.get(b.category) ?? 0) + Number(b.totalAmount));
      }

      blocks.push({
        type: 'table',
        title: L('Monthly expenses summary', 'សង្ខេបការចំណាយប្រចាំខែ'),
        columns: [L('Expense group', 'ប្រភេទចំណាយ'), L('This month', 'ខែនេះ'), L('Last month', 'ខែមុន')],
        align: ['left', 'right', 'right'],
        rows: [
          [L('Supplier bills & purchases', 'វិក្កយបត្រទិញ & ចំណាយប្រតិបត្តិការ'), usd(billsThisTotal), usd(billsPrevTotal)],
          ...[...billByCat.entries()].map(([cat, amt]) => [`  ↳ ${cat}`, usd(amt), '—']),
          [L('Staff expense claims', 'ចំណាយបុគ្គលិក (Claims)'), usd(claimsThisTotal), usd(claimsPrevTotal)],
          [L('Staff payroll (gross)', 'ប្រាក់ខែបុគ្គលិក (សរុប)'), usd(payThisTotal), usd(payPrevTotal)],
        ],
        footer: L(`Total this month: ${usd(grandThis)} (last month: ${usd(grandPrev)})`, `ចំណាយសរុបខែនេះ៖ ${usd(grandThis)} (ខែមុន៖ ${usd(grandPrev)})`),
      });

      const recentItems: { date: string; who: string; cat: string; amt: number; status: string }[] = [
        ...billsThis.slice(0, 8).map((b) => ({
          date: b.billDate.toISOString().slice(0, 10),
          who: b.supplierName,
          cat: b.category,
          amt: Number(b.totalAmount),
          status: b.status,
        })),
        ...claimsThis.slice(0, 8).map((c) => ({
          date: c.expenseDate.toISOString().slice(0, 10),
          who: `${`${c.employee.firstName} ${c.employee.lastName ?? ''}`.trim()}${c.description ? ` · ${c.description}` : c.merchant ? ` · ${c.merchant}` : ''}`,
          cat: `STAFF · ${c.category}`,
          amt: Number(c.amountUsd),
          status: c.status,
        })),
      ]
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, 10);

      if (recentItems.length) {
        blocks.push({
          type: 'table',
          title: L('Recent expenses & staff claims', 'ចំណាយថ្មីៗ និងចំណាយបុគ្គលិក'),
          columns: [L('Date', 'ថ្ងៃ'), L('Vendor / Staff', 'អ្នកផ្គត់ផ្គង់ / បុគ្គលិក'), L('Category', 'ប្រភេទ'), L('Amount', 'ទឹកប្រាក់'), L('Status', 'ស្ថានភាព')],
          align: ['left', 'left', 'left', 'right', 'left'],
          rows: recentItems.map((r) => [r.date, r.who, r.cat, usd(r.amt), r.status]),
        });
      }

      facts.push(
        `Monthly expenses (this month): total ${usd(grandThis)} vs last month ${usd(grandPrev)} — Supplier bills ${usd(billsThisTotal)} (${billsThis.length} bills), Staff expense claims ${usd(claimsThisTotal)} (${claimsThis.length} claims), Staff payroll ${usd(payThisTotal)}.`,
      );
      link('/expenses', L('Expenses & Bills', 'ចំណាយ & វិក្កយបត្រទិញ'), 'receipt_long');
      link('/reports', L('Financial reports', 'របាយការណ៍ហិរញ្ញវត្ថុ'), 'insights');
      followUps.push(
        L('What is our profit & gross margin this month?', 'ប្រាក់ចំណេញខែនេះប៉ុន្មាន?'),
        L('Which vendor bills are unpaid or overdue?', 'វិក្កយបត្រអ្នកផ្គត់ផ្គង់ណាខ្លះមិនទាន់បង់?'),
      );
    }
  }

  // ── Warehouses (sales by warehouse, products sold per warehouse, stock by warehouse) ──
  if (!answered && TOPICS.warehouse.test(question)) {
    if (persona === 'EMPLOYEE' || !canSales) {
      notices.push(L('Warehouse sales and stock are not part of your access.', 'ការលក់ និងស្តុកតាមឃ្លាំង មិនមែនជាផ្នែកនៃសិទ្ធិរបស់អ្នកទេ។'));
    } else {
      answered = true;
      const own = persona === 'SALES' && !access.isManager;
      const [warehouses, orders, balances] = await Promise.all([
        prisma.warehouse.findMany({
          where: { companyId, isActive: true },
          orderBy: { name: 'asc' },
          select: { id: true, code: true, name: true },
        }),
        prisma.salesOrder.findMany({
          where: { companyId, status: { notIn: ['CANCELLED', 'REFUNDED'] }, currency: { not: 'KHR' }, ...(own ? { sellerId: userId } : {}) },
          select: {
            id: true,
            warehouseId: true,
            grandTotal: true,
            paidAmount: true,
            items: { select: { productName: true, quantity: true, lineTotal: true } },
          },
          take: 1000,
        }),
        prisma.stockBalance.findMany({
          where: { companyId },
          select: { warehouseId: true, onHand: true, product: { select: { name: true, sellingPrice: true, purchaseCost: true } } },
        }),
      ]);

      const whName = new Map<string, string>(warehouses.map((w) => [w.id, `${w.name}${w.code ? ` (${w.code})` : ''}`]));
      const defaultWh = warehouses[0];
      const defaultLabel = L('Default / Unassigned', 'ឃ្លាំងលំនាំដើម');

      // 1. Sales by Warehouse table
      const salesByWh = new Map<string, { name: string; orders: number; qty: number; sales: number; paid: number }>();
      for (const w of warehouses) {
        salesByWh.set(w.id, { name: whName.get(w.id)!, orders: 0, qty: 0, sales: 0, paid: 0 });
      }
      const prodByWh = new Map<string, { wh: string; product: string; qty: number; amount: number }>();
      for (const o of orders) {
        const key = o.warehouseId && whName.has(o.warehouseId) ? o.warehouseId : defaultWh?.id ?? '__default__';
        const label = o.warehouseId && whName.has(o.warehouseId) ? whName.get(o.warehouseId)! : defaultLabel;
        const cur = salesByWh.get(key) ?? { name: label, orders: 0, qty: 0, sales: 0, paid: 0 };
        cur.orders += 1;
        cur.sales += o.grandTotal;
        cur.paid += o.paidAmount;
        for (const it of o.items) {
          cur.qty += it.quantity;
          const pk = `${key}|${it.productName}`;
          const pCur = prodByWh.get(pk) ?? { wh: label, product: it.productName, qty: 0, amount: 0 };
          pCur.qty += it.quantity;
          pCur.amount += it.lineTotal;
          prodByWh.set(pk, pCur);
        }
        salesByWh.set(key, cur);
      }

      const whSalesRows = [...salesByWh.values()].sort((a, b) => b.sales - a.sales);
      const totalOrders = whSalesRows.reduce((s, r) => s + r.orders, 0);
      const totalQty = whSalesRows.reduce((s, r) => s + r.qty, 0);
      const totalSales = whSalesRows.reduce((s, r) => s + r.sales, 0);
      if (whSalesRows.length) {
        blocks.push({
          type: 'table',
          title: L('Sales by warehouse', 'ការលក់តាមឃ្លាំង'),
          columns: [L('Warehouse', 'ឃ្លាំង'), L('Orders', 'បញ្ជាទិញ'), L('Qty sold', 'ចំនួនលក់'), L('Amount sold', 'ទឹកប្រាក់លក់'), L('Collected', 'បានប្រមូល')],
          align: ['left', 'right', 'right', 'right', 'right'],
          rows: whSalesRows.map((r) => [r.name, String(r.orders), String(r.qty), usd(r.sales), usd(r.paid)]),
          footer: L(`Total: ${totalOrders} orders · ${totalQty} units · ${usd(totalSales)}`, `សរុប៖ ${totalOrders} ការបញ្ជាទិញ · ${totalQty} ឯកតា · ${usd(totalSales)}`),
        });
        facts.push(`Sales by warehouse: ${whSalesRows.map((r) => `${r.name}: ${r.orders} orders, ${r.qty} units, ${usd(r.sales)}`).join('; ')}.`);
      }

      // 2. Products sold by warehouse (if asking about products / sold / table)
      const wantsProdBreakdown = /\b(product|item|sold|sole|table|detail|breakdown)\b|ផលិតផល|ទំនិញ|តារាង/i.test(question);
      const prodRows = [...prodByWh.values()].sort((a, b) => b.amount - a.amount).slice(0, 15);
      if (wantsProdBreakdown && prodRows.length) {
        blocks.push({
          type: 'table',
          title: L('Products sold by warehouse', 'ផលិតផលដែលបានលក់តាមឃ្លាំង'),
          columns: [L('Warehouse', 'ឃ្លាំង'), L('Product', 'ផលិតផល'), L('Qty sold', 'ចំនួនលក់'), L('Amount sold', 'ទឹកប្រាក់លក់')],
          align: ['left', 'left', 'right', 'right'],
          rows: prodRows.map((r) => [r.wh, r.product, String(r.qty), usd(r.amount)]),
        });
      }

      // 3. Stock on hand by warehouse
      const stockByWh = new Map<string, { name: string; skus: number; units: number; value: number }>();
      for (const w of warehouses) {
        stockByWh.set(w.id, { name: whName.get(w.id)!, skus: 0, units: 0, value: 0 });
      }
      for (const b of balances) {
        const cur = stockByWh.get(b.warehouseId) ?? { name: whName.get(b.warehouseId) ?? defaultLabel, skus: 0, units: 0, value: 0 };
        if (b.onHand > 0) cur.skus += 1;
        cur.units += b.onHand;
        const unitVal = b.product.purchaseCost && b.product.purchaseCost > 0 ? b.product.purchaseCost : b.product.sellingPrice;
        cur.value += b.onHand * unitVal;
        stockByWh.set(b.warehouseId, cur);
      }
      const stockRows = [...stockByWh.values()].sort((a, b) => b.units - a.units);
      if (stockRows.length) {
        blocks.push({
          type: 'table',
          title: L('Stock by warehouse', 'ស្តុកតាមឃ្លាំង'),
          columns: [L('Warehouse', 'ឃ្លាំង'), L('Products', 'ផលិតផល'), L('On hand', 'ស្តុកនៅសល់'), L('Est. value', 'តម្លៃស្តុក')],
          align: ['left', 'right', 'right', 'right'],
          rows: stockRows.map((r) => [r.name, String(r.skus), String(r.units), usd(r.value)]),
        });
        facts.push(`Stock by warehouse: ${stockRows.map((r) => `${r.name}: ${r.units} units across ${r.skus} products (${usd(r.value)})`).join('; ')}.`);
      }

      link('/stock', L('Stock & Warehouses', 'ស្តុក និងឃ្លាំង'), 'warehouse');
      link('/orders', L('Orders', 'ការបញ្ជាទិញ'), 'receipt_long');
      followUps.push(
        L('What sells best this month?', 'អ្វីលក់ដាច់ជាងគេខែនេះ?'),
        L('Show sales by channel', 'បង្ហាញការលក់តាមឆានែល'),
      );
    }
  }

  // ── Deliveries & tracking ──
  if (!answered && TOPICS.delivery.test(question)) {
    if (persona === 'EMPLOYEE' || !canSales) {
      notices.push(L('Deliveries are not part of your access.', 'ការដឹកជញ្ជូន មិនមែនជាផ្នែកនៃសិទ្ធិរបស់អ្នកទេ។'));
    } else {
      answered = true;
      const board = await deliveryBoard(companyId);
      const active = [...board.notReceived, ...board.onTheWay, ...board.ready].slice(0, 12);
      blocks.push({
        type: 'table',
        title: L('Delivery overview', 'សង្ខេបការដឹកជញ្ជូន'),
        columns: [L('Stage', 'ដំណាក់កាល'), L('Orders', 'ចំនួន')],
        align: ['left', 'right'],
        rows: [
          [L('Ready to send', 'ត្រៀមផ្ញើ'), String(board.summary.ready)],
          [L('On the way', 'កំពុងដឹក'), String(board.summary.onTheWay)],
          [L('Not received / issue', 'មានបញ្ហា'), String(board.summary.notReceived)],
          [L('Delivered (recent)', 'បានដឹករួច'), String(board.delivered.length)],
        ],
        footer: L(
          `${board.summary.late} late · COD to collect: ${usd(board.summary.toCollect)}`,
          `យឺត ${board.summary.late} · ប្រាក់ COD ត្រូវប្រមូល៖ ${usd(board.summary.toCollect)}`,
        ),
      });
      if (active.length) {
        blocks.push({
          type: 'table',
          title: L('Active deliveries', 'ការដឹកជញ្ជូនកំពុងដំណើរការ'),
          columns: [L('Order', 'លេខ'), L('Customer', 'អតិថិជន'), L('Status', 'ស្ថានភាព'), L('Tracking / Courier', 'តាមដាន / ក្រុមហ៊ុន'), L('COD', 'COD')],
          align: ['left', 'left', 'left', 'left', 'right'],
          rows: active.map((d) => [
            d.orderNumber,
            d.customerName,
            d.status,
            [d.courierName, d.trackingNumber].filter(Boolean).join(' · ') || d.deliveryMethod || '—',
            d.collectOnDelivery > 0 ? usd(d.collectOnDelivery) : '—',
          ]),
        });
      }
      facts.push(
        `Deliveries: ${board.summary.ready} ready to send, ${board.summary.onTheWay} on the way (${board.summary.late} late), ${board.summary.notReceived} not received, ${board.delivered.length} delivered, COD to collect ${usd(board.summary.toCollect)}.`,
      );
      link('/deliveries', L('Deliveries', 'ដឹកជញ្ជូន'), 'local_shipping');
      link('/orders', L('Orders', 'ការបញ្ជាទិញ'), 'receipt_long');
    }
  }

  // ── Customers & CRM leads ──
  if (!answered && TOPICS.customers.test(question)) {
    if (persona === 'EMPLOYEE' || !canSales) {
      notices.push(L('Customer data is not part of your access.', 'ទិន្នន័យអតិថិជន មិនមែនជាផ្នែកនៃសិទ្ធិរបស់អ្នកទេ។'));
    } else {
      answered = true;
      const [totalCustomers, openLeads, orders] = await Promise.all([
        prisma.customer.count({ where: { companyId, status: { not: 'MERGED' } } }),
        prisma.crmLead.count({ where: { companyId, status: { notIn: ['CONVERTED', 'LOST', 'DISQUALIFIED'] } } }).catch(() => 0),
        prisma.salesOrder.findMany({
          where: { companyId, status: { notIn: ['CANCELLED', 'REFUNDED'] }, currency: { not: 'KHR' } },
          select: { customerName: true, grandTotal: true, paidAmount: true },
          take: 1000,
        }),
      ]);
      const byCust = new Map<string, { name: string; orders: number; spent: number; owed: number }>();
      for (const o of orders) {
        const key = (o.customerName || 'Walk-in').trim();
        const cur = byCust.get(key) ?? { name: key, orders: 0, spent: 0, owed: 0 };
        cur.orders += 1;
        cur.spent += o.grandTotal;
        cur.owed += Math.max(0, o.grandTotal - o.paidAmount);
        byCust.set(key, cur);
      }
      const top = [...byCust.values()].sort((a, b) => b.spent - a.spent).slice(0, 10);
      if (top.length) {
        blocks.push({
          type: 'table',
          title: L('Top customers by sales', 'អតិថិជនទិញច្រើនជាងគេ'),
          columns: [L('Customer', 'អតិថិជន'), L('Orders', 'បញ្ជាទិញ'), L('Total spent', 'ទិញសរុប'), L('Owed', 'ជំពាក់')],
          align: ['left', 'right', 'right', 'right'],
          rows: top.map((c) => [c.name, String(c.orders), usd(c.spent), c.owed > 0.009 ? usd(c.owed) : '—']),
          footer: L(`${totalCustomers} customers · ${openLeads} open CRM leads`, `អតិថិជន ${totalCustomers} · លីដកំពុងដំណើរការ ${openLeads}`),
        });
      }
      facts.push(`Total customers: ${totalCustomers}, open CRM leads: ${openLeads}. Top buyers: ${top.slice(0, 5).map((c) => `${c.name} (${usd(c.spent)}, ${c.orders} orders)`).join('; ')}.`);
      link('/customers', L('CRM & Customers', 'CRM និងអតិថិជន'), 'group');
      link('/orders', L('Orders', 'ការបញ្ជាទិញ'), 'receipt_long');
    }
  }

  // ── Sales by channel & salesperson ──
  if (!answered && TOPICS.channels.test(question)) {
    if (persona === 'EMPLOYEE' || !canSales) {
      notices.push(L('Sales breakdown is not part of your access.', 'ព័ត៌មានការលក់ មិនមែនជាផ្នែកនៃសិទ្ធិរបស់អ្នកទេ។'));
    } else {
      answered = true;
      const own = persona === 'SALES' && !access.isManager;
      const [byCh, bySeller] = await Promise.all([
        prisma.salesOrder.groupBy({
          by: ['channel'],
          where: { companyId, status: { notIn: ['CANCELLED', 'REFUNDED'] }, currency: { not: 'KHR' }, ...(own ? { sellerId: userId } : {}) },
          _count: true,
          _sum: { grandTotal: true, paidAmount: true },
          orderBy: { _sum: { grandTotal: 'desc' } },
        }),
        !own
          ? prisma.salesOrder.groupBy({
              by: ['sellerName'],
              where: { companyId, status: { notIn: ['CANCELLED', 'REFUNDED'] }, currency: { not: 'KHR' } },
              _count: true,
              _sum: { grandTotal: true, paidAmount: true },
              orderBy: { _sum: { grandTotal: 'desc' } },
              take: 10,
            })
          : Promise.resolve([]),
      ]);
      if (byCh.length) {
        blocks.push({
          type: 'table',
          title: L('Sales by channel', 'ការលក់តាមឆានែល'),
          columns: [L('Channel', 'ឆានែល'), L('Orders', 'បញ្ជាទិញ'), L('Sales', 'ការលក់'), L('Collected', 'បានប្រមូល')],
          align: ['left', 'right', 'right', 'right'],
          rows: byCh.map((c) => [c.channel, String(c._count), usd(c._sum.grandTotal ?? 0), usd(c._sum.paidAmount ?? 0)]),
        });
        facts.push(`Sales by channel: ${byCh.map((c) => `${c.channel} ${usd(c._sum.grandTotal ?? 0)} (${c._count} orders)`).join(', ')}.`);
      }
      if (bySeller.length && /\b(seller|salesperson|salespeople|staff|who sold|leaderboard|team)\b|អ្នកលក់/i.test(question)) {
        blocks.push({
          type: 'table',
          title: L('Sales by salesperson', 'ការលក់តាមអ្នកលក់'),
          columns: [L('Seller', 'អ្នកលក់'), L('Orders', 'បញ្ជាទិញ'), L('Sales', 'ការលក់'), L('Collected', 'បានប្រមូល')],
          align: ['left', 'right', 'right', 'right'],
          rows: bySeller.map((s) => [s.sellerName || L('Unassigned', 'មិនកំណត់'), String(s._count), usd(s._sum.grandTotal ?? 0), usd(s._sum.paidAmount ?? 0)]),
        });
      }
      link('/orders', L('Orders', 'ការបញ្ជាទិញ'), 'receipt_long');
      if (access.isManager) link('/reports', L('Reports', 'របាយការណ៍'), 'insights');
    }
  }

  // ── Quotations ──
  if (!answered && TOPICS.quotations.test(question)) {
    if (persona === 'EMPLOYEE' || !canSales) {
      notices.push(L('Quotations are not part of your access.', 'សម្រង់តម្លៃ មិនមែនជាផ្នែកនៃសិទ្ធិរបស់អ្នកទេ។'));
    } else {
      answered = true;
      const quotes = await prisma.crmQuotation.findMany({
        where: { companyId },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: { quoteNumber: true, status: true, grandTotal: true, currency: true, validUntil: true, customerId: true },
      });
      const custIds = [...new Set(quotes.map((q) => q.customerId).filter((id): id is string => Boolean(id)))];
      const custMap = new Map(
        custIds.length
          ? (await prisma.customer.findMany({ where: { companyId, id: { in: custIds } }, select: { id: true, name: true } })).map((c) => [c.id, c.name])
          : [],
      );
      if (quotes.length) {
        blocks.push({
          type: 'table',
          title: L('Recent quotations', 'សម្រង់តម្លៃថ្មីៗ'),
          columns: [L('Quote #', 'លេខ'), L('Customer', 'អតិថិជន'), L('Total', 'សរុប'), L('Status', 'ស្ថានភាព')],
          align: ['left', 'left', 'right', 'left'],
          rows: quotes.map((q) => [q.quoteNumber, (q.customerId ? custMap.get(q.customerId) : null) || '—', usd(q.grandTotal), q.status]),
        });
      }
      facts.push(`Quotations: ${quotes.length} recent quotes (${quotes.filter((q) => ['DRAFT', 'SENT'].includes(q.status)).length} open/sent, total ${usd(quotes.reduce((s, q) => s + q.grandTotal, 0))}).`);
      link('/quotations', L('Quotations', 'សម្រង់តម្លៃ'), 'request_quote');
    }
  }

  // ── Profit & Margin ──
  if (!answered && TOPICS.profit.test(question)) {
    if (persona === 'EMPLOYEE' || (!canFinance && !access.isManager)) {
      notices.push(L('Profit and cost figures are not part of your access.', 'តួលេខប្រាក់ចំណេញ និងថ្លៃដើម មិនមែនជាផ្នែកនៃសិទ្ធិរបស់អ្នកទេ។'));
    } else {
      answered = true;
      const since = monthStart();
      const [items, bills] = await Promise.all([
        prisma.salesOrderItem.findMany({
          where: { order: { companyId, status: { notIn: ['CANCELLED', 'REFUNDED'] }, currency: { not: 'KHR' }, orderDate: { gte: since } } },
          select: { quantity: true, lineTotal: true, unitCost: true, product: { select: { purchaseCost: true } } },
        }),
        prisma.supplierBill.aggregate({
          where: { companyId, status: { in: ['APPROVED', 'PARTIAL', 'PAID'] }, billDate: { gte: since } },
          _sum: { totalAmount: true },
        }),
      ]);
      const revenue = items.reduce((s, i) => s + i.lineTotal, 0);
      const cogs = items.reduce((s, i) => s + i.quantity * (i.unitCost ?? i.product?.purchaseCost ?? 0), 0);
      const gross = revenue - cogs;
      const margin = revenue > 0 ? Math.round((gross / revenue) * 1000) / 10 : 0;
      const billsTotal = Number(bills._sum.totalAmount ?? 0);
      blocks.push({
        type: 'table',
        title: L('Profit snapshot (this month)', 'សង្ខេបប្រាក់ចំណេញ (ខែនេះ)'),
        columns: [L('Metric', 'សូចនាករ'), L('Amount', 'ទឹកប្រាក់')],
        align: ['left', 'right'],
        rows: [
          [L('Sales revenue', 'ចំណូលលក់'), usd(revenue)],
          [L('Cost of goods sold (est.)', 'ថ្លៃដើមទំនិញ'), usd(cogs)],
          [L('Gross profit', 'ប្រាក់ចំណេញដុល'), `${usd(gross)} (${margin}%)`],
          [L('Supplier bills this month', 'វិក្កយបត្រអ្នកផ្គត់ផ្គង់ខែនេះ'), usd(billsTotal)],
        ],
      });
      facts.push(`This month profit snapshot: revenue ${usd(revenue)}, est. COGS ${usd(cogs)}, gross profit ${usd(gross)} (${margin}% margin), supplier bills ${usd(billsTotal)}.`);
      link('/reports', L('Financial reports', 'របាយការណ៍ហិរញ្ញវត្ថុ'), 'insights');
    }
  }

  // ── Recent orders / invoices ──
  if (!answered && TOPICS.recentOrders.test(question)) {
    if (persona === 'EMPLOYEE' || !canSales) {
      notices.push(L('Orders are not part of your access.', 'ការបញ្ជាទិញ មិនមែនជាផ្នែកនៃសិទ្ធិរបស់អ្នកទេ។'));
    } else {
      answered = true;
      const own = persona === 'SALES' && !access.isManager;
      const recent = await prisma.salesOrder.findMany({
        where: { companyId, ...(own ? { sellerId: userId } : {}) },
        orderBy: { orderDate: 'desc' },
        take: 10,
        select: { orderNumber: true, customerName: true, grandTotal: true, paidAmount: true, status: true, warehouse: { select: { name: true } } },
      });
      if (recent.length) {
        blocks.push({
          type: 'table',
          title: L('Recent orders', 'ការបញ្ជាទិញថ្មីៗ'),
          columns: [L('Order', 'លេខ'), L('Customer', 'អតិថិជន'), L('Warehouse', 'ឃ្លាំង'), L('Status', 'ស្ថានភាព'), L('Total', 'សរុប')],
          align: ['left', 'left', 'left', 'left', 'right'],
          rows: recent.map((o) => [o.orderNumber, o.customerName || '—', o.warehouse?.name || L('Default', 'លំនាំដើម'), o.status, usd(o.grandTotal)]),
        });
      }
      facts.push(`Showing the ${recent.length} most recent orders under the answer.`);
      link('/orders', L('All orders', 'ការបញ្ជាទិញទាំងអស់'), 'receipt_long');
    }
  }

  // ── Products (photos) ──
  const pi = answered ? null : productIntent(question);
  if (pi) {
    const gate = productAccess(access, persona, km);
    if (!gate.allowed) {
      notices.push(gate.message);
    } else {
      answered = true;
      const items = await findAssistantProducts({ companyId, intent: pi.intent, terms: pi.terms, showCost: access.isManager });
      const agent = await prisma.aiSalesAgentSettings.findUnique({ where: { companyId }, select: { enabled: true, webChatEnabled: true, webChatSlug: true } });
      const chatLink = agent?.enabled && agent.webChatEnabled && agent.webChatSlug ? webChatUrl(agent.webChatSlug) : null;
      const title =
        pi.intent === 'LOW_STOCK'
          ? L('Low on stock', 'ទំនិញជិតអស់ស្តុក')
          : pi.intent === 'BEST_SELLERS'
            ? L('Best sellers this month', 'លក់ដាច់ជាងគេខែនេះ')
            : pi.terms.length
              ? L(`Products: "${pi.terms.join(' ')}"`, `ទំនិញ៖ "${pi.terms.join(' ')}"`)
              : L('Products', 'ទំនិញ');
      if (items.length) blocks.push({ type: 'products', title, items, chatLink });
      else notices.push(L('No product matches that. Try another name or the SKU.', 'រកមិនឃើញទំនិញនោះទេ។ សាកឈ្មោះផ្សេង ឬ SKU។'));
      facts.push(...productFacts(pi.intent, pi.terms, items));
      link('/products', L('All products', 'ទំនិញទាំងអស់'), 'inventory_2');
      if (pi.intent === 'LOW_STOCK') link('/stock', L('Stock levels', 'កម្រិតស្តុក'), 'warehouse');
      followUps.push(
        pi.intent === 'LOW_STOCK' ? L('What sells best this month?', 'អ្វីលក់ដាច់ជាងគេខែនេះ?') : L('What is running low on stock?', 'ទំនិញអ្វីជិតអស់?'),
      );
    }
  }

  // ── Unpaid orders ──
  if (!pi && TOPICS.unpaid.test(question)) {
    if (persona === 'EMPLOYEE' || !canSales) {
      notices.push(L('Customer balances are not part of your access.', 'សមតុល្យអតិថិជន មិនមែនជាផ្នែកនៃសិទ្ធិរបស់អ្នកទេ។'));
    } else {
      answered = true;
      const own = persona === 'SALES' && !access.isManager;
      const rows = await prisma.salesOrder.findMany({
        where: { companyId, status: { notIn: ['CANCELLED', 'REFUNDED'] }, archivedAt: null, currency: { not: 'KHR' }, ...(own ? { sellerId: userId } : {}) },
        select: { id: true, orderNumber: true, customerName: true, grandTotal: true, paidAmount: true, orderDate: true },
        orderBy: { orderDate: 'asc' },
        take: 400,
      });
      const owing = rows
        .map((o) => ({ ...o, owed: Math.max(0, o.grandTotal - o.paidAmount) }))
        .filter((o) => o.owed > 0.009)
        .sort((a, b) => b.owed - a.owed);
      const total = owing.reduce((s, o) => s + o.owed, 0);
      if (owing.length) {
        blocks.push({
          type: 'table',
          title: own ? L('Your customers who still owe', 'អតិថិជនរបស់អ្នកដែលនៅជំពាក់') : L('Unpaid orders (largest first)', 'ការបញ្ជាទិញមិនទាន់បង់ (ច្រើនមុន)'),
          columns: [L('Order', 'លេខ'), L('Customer', 'អតិថិជន'), L('Owed', 'ជំពាក់'), L('Days', 'ថ្ងៃ')],
          align: ['left', 'left', 'right', 'right'],
          rows: owing.slice(0, 10).map((o) => [o.orderNumber, o.customerName || '—', usd(o.owed), String(Math.floor((Date.now() - o.orderDate.getTime()) / 86400_000))]),
          footer: L(`${owing.length} orders owe ${usd(total)} in total`, `សរុប ${owing.length} ការបញ្ជាទិញ ជំពាក់ ${usd(total)}`),
        });
      }
      facts.push(`A table of the ${Math.min(10, owing.length)} largest unpaid orders is shown under the answer; total owed ${usd(total)} on ${owing.length} orders.`);
      if (canFinance) link('/finance/receivables', L('Receivables', 'បំណុលត្រូវទទួល'), 'account_balance_wallet');
      link('/orders', L('Orders', 'ការបញ្ជាទិញ'), 'receipt_long');
      followUps.push(L('Payments received this month by method', 'ប្រាក់ទទួលបានខែនេះតាមវិធីបង់'));
    }
  }

  // ── Payments by method ──
  if (!pi && TOPICS.payments.test(question) && !TOPICS.payslip.test(question)) {
    if (persona === 'EMPLOYEE' || persona === 'SALES' || !canFinance) {
      if (!answered) notices.push(L('Payments received are not part of your access.', 'ប្រាក់ដែលបានទទួល មិនមែនជាផ្នែកនៃសិទ្ធិរបស់អ្នកទេ។'));
    } else {
      answered = true;
      const pays = await prisma.commercePayment.groupBy({
        by: ['method'],
        where: { companyId, createdAt: { gte: monthStart() }, status: { notIn: ['REFUNDED', 'CREDIT_NOTE'] }, currency: { not: 'KHR' } },
        _sum: { amount: true },
        _count: true,
        orderBy: { _sum: { amount: 'desc' } },
      });
      const total = pays.reduce((s, p) => s + (p._sum.amount ?? 0), 0);
      if (pays.length) {
        blocks.push({
          type: 'table',
          title: L('Payments received this month', 'ប្រាក់ទទួលបានខែនេះ'),
          columns: [L('Method', 'វិធីបង់'), L('Payments', 'ចំនួន'), L('Amount', 'ទឹកប្រាក់'), '%'],
          align: ['left', 'right', 'right', 'right'],
          rows: pays.map((p) => [p.method, String(p._count), usd(p._sum.amount ?? 0), total ? `${Math.round(((p._sum.amount ?? 0) / total) * 100)}%` : '—']),
          footer: L(`Total ${usd(total)}`, `សរុប ${usd(total)}`),
        });
      }
      facts.push('A table of payments received this month by method is shown under the answer.');
      link('/finance/payments', L('Payments received', 'ប្រាក់ទទួលបាន'), 'payments');
    }
  }

  // ── Sales summary ──
  if (!pi && !answered && TOPICS.sales.test(question)) {
    if (persona === 'EMPLOYEE' || !canSales) {
      notices.push(L('Sales figures are not part of your access.', 'តួលេខលក់ មិនមែនជាផ្នែកនៃសិទ្ធិរបស់អ្នកទេ។'));
    } else {
      answered = true;
      const own = persona === 'SALES' && !access.isManager;
      const base = { companyId, status: { notIn: ['CANCELLED', 'REFUNDED'] }, currency: { not: 'KHR' }, ...(own ? { sellerId: userId } : {}) };
      const agg = (from: Date, to?: Date) =>
        prisma.salesOrder.aggregate({ where: { ...base, orderDate: { gte: from, ...(to ? { lt: to } : {}) } }, _sum: { grandTotal: true, paidAmount: true }, _count: true });
      const [today, month, prev] = await Promise.all([agg(dayStart()), agg(monthStart()), agg(monthStart(-1), monthStart())]);
      const row = (label: string, a: typeof today) => [label, String(a._count), usd(a._sum.grandTotal ?? 0), usd(a._sum.paidAmount ?? 0)];
      const change = (prev._sum.grandTotal ?? 0) > 0 ? Math.round((((month._sum.grandTotal ?? 0) - (prev._sum.grandTotal ?? 0)) / (prev._sum.grandTotal ?? 1)) * 100) : null;
      blocks.push({
        type: 'table',
        title: own ? L('Your sales', 'ការលក់របស់អ្នក') : L('Sales summary', 'សង្ខេបការលក់'),
        columns: [L('Period', 'រយៈពេល'), L('Orders', 'ការបញ្ជាទិញ'), L('Sales', 'ការលក់'), L('Collected', 'បានប្រមូល')],
        align: ['left', 'right', 'right', 'right'],
        rows: [row(L('Today', 'ថ្ងៃនេះ'), today), row(L('This month', 'ខែនេះ'), month), row(L('Last month', 'ខែមុន'), prev)],
        ...(change !== null ? { footer: L(`This month so far is ${change >= 0 ? '+' : ''}${change}% vs all of last month`, `ខែនេះរហូតមកដល់ពេលនេះ ${change >= 0 ? '+' : ''}${change}% ធៀបនឹងខែមុនទាំងមូល`) } : {}),
      });
      facts.push('A sales table (today, this month, last month) is shown under the answer.');
      link('/orders', L('Orders', 'ការបញ្ជាទិញ'), 'receipt_long');
      if (access.isManager) link('/reports', L('Reports', 'របាយការណ៍'), 'insights');
      followUps.push(L('What sells best this month?', 'អ្វីលក់ដាច់ជាងគេខែនេះ?'), L('Who owes us the most?', 'អ្នកណាជំពាក់យើងច្រើនជាងគេ?'));
    }
  }

  // ── Own leave / attendance / payslips (My work) ──
  const selfTopic = (['leave', 'attendance', 'payslip'] as const).find((k) => TOPICS[k].test(question));
  if (!pi && selfTopic && !answered) {
    if (persona !== 'EMPLOYEE') {
      if (access.isManager && TOPICS.approvals.test(question)) {
        link('/approvals', L('Team approvals', 'អនុម័តក្រុម'), 'fact_check');
      } else if (hasEmployee) {
        notices.push(L('Your own leave, attendance and pay are in My work. Switch to it to ask about them.', 'ច្បាប់ វត្តមាន និងប្រាក់ខែរបស់អ្នក មាននៅក្នុង «ការងាររបស់ខ្ញុំ»។ សូមប្តូរទៅទីនោះ។'));
      }
    } else if (employeeId) {
      answered = true;
      if (selfTopic === 'leave') {
        const [emp, reqs] = await Promise.all([
          prisma.employee.findUnique({ where: { id: employeeId }, select: { annualLeaveBalance: true, sickLeaveBalance: true } }),
          prisma.leaveRequest.findMany({ where: { companyId, employeeId }, orderBy: { createdAt: 'desc' }, take: 5, select: { leaveType: true, startDate: true, days: true, status: true } }),
        ]);
        blocks.push({
          type: 'table',
          title: L('Leave balance', 'សមតុល្យច្បាប់'),
          columns: [L('Type', 'ប្រភេទ'), L('Days left', 'ថ្ងៃនៅសល់')],
          align: ['left', 'right'],
          rows: [
            [L('Annual', 'ប្រចាំឆ្នាំ'), String(emp?.annualLeaveBalance ?? 0)],
            [L('Sick', 'ឈឺ'), String(emp?.sickLeaveBalance ?? 0)],
          ],
        });
        if (reqs.length) {
          blocks.push({
            type: 'table',
            title: L('Recent requests', 'សំណើថ្មីៗ'),
            columns: [L('Type', 'ប្រភេទ'), L('From', 'ចាប់ពី'), L('Days', 'ថ្ងៃ'), L('Status', 'ស្ថានភាព')],
            align: ['left', 'left', 'right', 'left'],
            rows: reqs.map((r) => [r.leaveType, r.startDate.toISOString().slice(0, 10), String(r.days), r.status]),
          });
        }
        link('/me/leave', L('Leave & requests', 'ច្បាប់ និងសំណើ'), 'event_busy');
      } else if (selfTopic === 'attendance') {
        const since = new Date(`${toPhnomPenhDateStr(new Date()).slice(0, 7)}-01T00:00:00.000Z`);
        const days = await prisma.attendanceDailySummary
          .findMany({ where: { companyId, employeeId, workDate: { gte: since } }, orderBy: { workDate: 'desc' }, take: 10 })
          .catch(() => []);
        if (days.length) {
          blocks.push({
            type: 'table',
            title: L('Attendance this month', 'វត្តមានខែនេះ'),
            columns: [L('Date', 'កាលបរិច្ឆេទ'), L('In', 'ចូល'), L('Out', 'ចេញ'), L('Late', 'យឺត')],
            align: ['left', 'center', 'center', 'right'],
            rows: days.map((d) => [d.workDate.toISOString().slice(0, 10), ppTime(d.firstCheckIn), ppTime(d.lastCheckOut), d.lateMinutes > 0 ? `${d.lateMinutes}m` : '—']),
          });
        }
        link('/me/attendance', L('My attendance', 'វត្តមានរបស់ខ្ញុំ'), 'schedule');
      } else {
        const slips = await prisma.payrollRunItem.findMany({
          where: { companyId, employeeId, payrollRun: { status: { in: ['APPROVED', 'PAID', 'LOCKED'] } } },
          orderBy: { payrollRun: { periodKey: 'desc' } },
          take: 6,
          select: { grossSalaryUsd: true, netSalaryUsd: true, payrollRun: { select: { periodKey: true } } },
        });
        if (slips.length) {
          blocks.push({
            type: 'table',
            title: L('My recent pay', 'ប្រាក់ខែថ្មីៗ'),
            columns: [L('Month', 'ខែ'), L('Gross', 'សរុប'), L('Net', 'សុទ្ធ')],
            align: ['left', 'right', 'right'],
            rows: slips.map((s) => [s.payrollRun.periodKey, usd(Number(s.grossSalaryUsd)), usd(Number(s.netSalaryUsd))]),
          });
        }
        link('/me/payslips', L('My payslips', 'ប្រាក់ខែរបស់ខ្ញុំ'), 'account_balance_wallet');
      }
      facts.push('A table with these details is shown under the answer.');
    }
  }

  // ── Links only ──
  if (TOPICS.inbox.test(question) && canSales && persona !== 'EMPLOYEE') link('/inbox', L('Customer chats', 'ឆាតអតិថិជន'), 'forum');
  if (TOPICS.quotations.test(question) && canSales && persona !== 'EMPLOYEE') link('/quotations', L('Quotations', 'សម្រង់តម្លៃ'), 'request_quote');
  if (TOPICS.approvals.test(question) && (access.isManager || persona === 'EMPLOYEE')) link('/approvals', L('Approvals', 'អនុម័ត'), 'fact_check');

  for (const n of notices) blocks.push({ type: 'notice', tone: 'warning', text: n });
  if (links.size) blocks.push({ type: 'links', items: [...links.values()].slice(0, 4) });

  // The whole question was about something this person may not see: answer with the notice, no model call.
  const policyReply = !answered && notices.length && !links.size ? notices.join('\n') : null;
  return { blocks, facts, followUps: [...new Set(followUps)].slice(0, 3), policyReply };
}
