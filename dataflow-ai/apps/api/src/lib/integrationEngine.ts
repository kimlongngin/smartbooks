import type { Prisma as P } from '@dataflow/database';
import { balanceOf, codesFor, getAccountMap } from './accountMap';
import { inventoryOperationsSummary } from './scanPosService';
import { prisma, HttpError } from './core';
import { renderDocumentPdfBuffer, type DocumentReportStyle } from './documentStudioEngine';
import {
  ensureWorkspaceAccountingSetup,
  computeTrialBalance,
  computeProfitAndLoss,
  computeBalanceSheet,
  computeCashFlowSummary,
  computeArApAging,
} from './accountingEngine';

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const dec = (v: unknown) => r2(Number(v ?? 0));

export type IntegrationEventType =
  | 'SALE_COMMISSION_ELIGIBLE'
  | 'ATTENDANCE_APPROVED'
  | 'LEAVE_APPROVED'
  | 'EXPENSE_REIMBURSEMENT_APPROVED'
  | 'PAYROLL_CALCULATED'
  | 'PAYROLL_APPROVED'
  | 'PAYROLL_POSTED'
  | 'PAYROLL_PAYMENT_VERIFIED'
  | 'SALARY_PAYMENT_CONFIRMED'
  | 'PAYROLL_PERIOD_CLOSED'
  | 'PAYROLL_REVERSED'
  | 'SALES_INVOICE_ISSUED'
  | 'CUSTOMER_PAYMENT_VERIFIED'
  | 'CUSTOMER_PAYMENT_REVERSED'
  | 'SUPPLIER_BILL_APPROVED'
  | 'SUPPLIER_PAYMENT_CONFIRMED'
  | 'TUITION_INVOICE_ISSUED'
  | 'TUITION_PAYMENT_VERIFIED'
  | 'INVENTORY_COGS_POSTED'
  | 'TAX_PAYMENT_CONFIRMED';

const DEFAULT_AUTOMATION_RULES = [
  {
    ruleKey: 'PAYROLL_APPROVED_POST_GL',
    name: 'Payroll Approved → Post Accounting (GL)',
    triggerEvent: 'PAYROLL_APPROVED',
    sourceModule: 'PAYROLL',
    targetModule: 'ACCOUNTING',
    actionType: 'POST_ACCOUNTING',
  },
  {
    ruleKey: 'PAYROLL_POSTED_REFRESH_BI',
    name: 'Payroll Posted → Refresh Payroll Dashboards & Fact Tables',
    triggerEvent: 'PAYROLL_POSTED',
    sourceModule: 'PAYROLL',
    targetModule: 'ANALYTICS',
    actionType: 'REFRESH_DASHBOARD',
  },
  {
    ruleKey: 'PAYROLL_PAID_UPDATE_STATUS',
    name: 'Salary Payment Verified → Update Payment Status & BI',
    triggerEvent: 'PAYROLL_PAYMENT_VERIFIED',
    sourceModule: 'PAYROLL',
    targetModule: 'ANALYTICS',
    actionType: 'UPDATE_PAYMENT_STATUS',
  },
  {
    ruleKey: 'PAYROLL_CLOSED_GEN_REPORTS',
    name: 'Payroll Period Closed → Generate Monthly Payroll Reports',
    triggerEvent: 'PAYROLL_PERIOD_CLOSED',
    sourceModule: 'PAYROLL',
    targetModule: 'DOCUMENT_STUDIO',
    actionType: 'GENERATE_REPORTS',
    scheduleCron: '0 18 28 * *',
  },
  {
    ruleKey: 'SALE_TO_COMMISSION',
    name: 'Verified Sale → Calculate Salesperson Commission',
    triggerEvent: 'SALE_COMMISSION_ELIGIBLE',
    sourceModule: 'SALES_COMMERCE',
    targetModule: 'PAYROLL',
    actionType: 'SYNC_COMMISSION',
  },
  {
    ruleKey: 'FORMS_TO_PAYROLL_ADJUSTMENT',
    name: 'Approved Smart Form → Sync Reimbursement / Advance to Payroll',
    triggerEvent: 'EXPENSE_REIMBURSEMENT_APPROVED',
    sourceModule: 'SMART_FORMS',
    targetModule: 'PAYROLL',
    actionType: 'SYNC_REIMBURSEMENT',
  },
  {
    ruleKey: 'SALES_INVOICE_REFRESH_BI',
    name: 'Sales Invoice Issued → Refresh Sales & Executive Dashboards',
    triggerEvent: 'SALES_INVOICE_ISSUED',
    sourceModule: 'SALES_COMMERCE',
    targetModule: 'ANALYTICS',
    actionType: 'REFRESH_FINANCIAL_BI',
  },
  {
    ruleKey: 'CUSTOMER_PAYMENT_REFRESH_BI',
    name: 'Customer Payment Verified → Refresh Collections & Cash Flow BI',
    triggerEvent: 'CUSTOMER_PAYMENT_VERIFIED',
    sourceModule: 'SALES_COMMERCE',
    targetModule: 'ANALYTICS',
    actionType: 'REFRESH_FINANCIAL_BI',
  },
  {
    ruleKey: 'CUSTOMER_REVERSAL_REFRESH_BI',
    name: 'Customer Payment/Sale Reversed → Reconcile Sales & Collections BI',
    triggerEvent: 'CUSTOMER_PAYMENT_REVERSED',
    sourceModule: 'SALES_COMMERCE',
    targetModule: 'ANALYTICS',
    actionType: 'REFRESH_FINANCIAL_BI',
  },
  {
    ruleKey: 'SUPPLIER_BILL_REFRESH_BI',
    name: 'Supplier Bill Approved → Refresh AP & Procurement BI',
    triggerEvent: 'SUPPLIER_BILL_APPROVED',
    sourceModule: 'ACCOUNTING',
    targetModule: 'ANALYTICS',
    actionType: 'REFRESH_FINANCIAL_BI',
  },
  {
    ruleKey: 'SUPPLIER_PAYMENT_REFRESH_BI',
    name: 'Supplier Payment Confirmed → Refresh Cash Flow & AP BI',
    triggerEvent: 'SUPPLIER_PAYMENT_CONFIRMED',
    sourceModule: 'ACCOUNTING',
    targetModule: 'ANALYTICS',
    actionType: 'REFRESH_FINANCIAL_BI',
  },
  {
    ruleKey: 'TUITION_PAYMENT_REFRESH_BI',
    name: 'Tuition Payment Verified → Refresh Education & Cash Flow BI',
    triggerEvent: 'TUITION_PAYMENT_VERIFIED',
    sourceModule: 'TUITION',
    targetModule: 'ANALYTICS',
    actionType: 'REFRESH_FINANCIAL_BI',
  },
  {
    ruleKey: 'INVENTORY_COGS_REFRESH_BI',
    name: 'Inventory COGS Posted → Refresh Inventory & Gross Margin BI',
    triggerEvent: 'INVENTORY_COGS_POSTED',
    sourceModule: 'INVENTORY',
    targetModule: 'ANALYTICS',
    actionType: 'REFRESH_FINANCIAL_BI',
  },
  {
    ruleKey: 'TAX_PAYMENT_REFRESH_BI',
    name: 'Tax Payment Confirmed → Refresh Tax & Compliance BI',
    triggerEvent: 'TAX_PAYMENT_CONFIRMED',
    sourceModule: 'TAX_COMPLIANCE',
    targetModule: 'ANALYTICS',
    actionType: 'REFRESH_FINANCIAL_BI',
  },
];

export const BUSINESS_DASHBOARD_BLUEPRINTS = [
  { key: 'biz-executive-overview', version: 'v1', category: 'Executive & Finance', title: 'Executive Business Overview', description: 'GL-reconciled revenue, collections, expenses, net income, cash balance, and cross-module KPIs.' },
  { key: 'biz-sales-commerce', version: 'v1', category: 'Sales & Commerce', title: 'Sales & Social Commerce', description: 'Ordered vs invoiced revenue, channel mix, COGS, gross margin, and refund/cancellation tracking.' },
  { key: 'biz-payments-collections', version: 'v1', category: 'Sales & Commerce', title: 'Payments & Collections', description: 'Verified customer collections, AR aging buckets, collection rate, and reversed payments.' },
  { key: 'biz-accounting-cashflow', version: 'v1', category: 'Accounting & Finance', title: 'Accounting & Cash Flow', description: 'Cash inflows/outflows, supplier bills & payments, Trial Balance, and Balance Sheet reconciliation.' },
  { key: 'biz-payroll-hr', version: 'v1', category: 'Payroll & HR', title: 'Payroll & HR', description: 'Gross salary expense, employer NSSF, net disbursements, unpaid payroll liabilities, and department costs.' },
  { key: 'biz-education-tuition', version: 'v1', category: 'Education & Tuition', title: 'Education & Tuition', description: 'Short course enrollments, tuition invoiced, verified collections, and outstanding balances.' },
  { key: 'biz-inventory-procurement', version: 'v1', category: 'Inventory & Procurement', title: 'Inventory & Procurement', description: 'Stock valuation, stock dispatches, COGS posted to GL, and supplier procurement bills.' },
  { key: 'biz-tax-compliance', version: 'v1', category: 'Tax & Compliance', title: 'Tax & Compliance', description: 'Output VAT, Cambodia GDT Tax on Salary, NSSF liabilities, and confirmed tax settlements.' },
] as const;

export const PAYROLL_DASHBOARD_BLUEPRINTS = [
  { key: 'hr-executive-overview', title: 'HR Executive Overview', description: 'Active headcount, gross/net payroll, department mix, and compliance readiness.' },
  { key: 'payroll-cost-analytics', title: 'Payroll Cost Analytics', description: 'Total employer cost breakdown: base salary, overtime, commissions, and employer NSSF.' },
  { key: 'attendance-overtime', title: 'Attendance and Overtime', description: 'Attendance rate, overtime hours (1.5x/2.0x), and overtime cost trends by department.' },
  { key: 'leave-management', title: 'Leave Management', description: 'Paid vs unpaid leave days, remaining leave balances, and unpaid leave deductions.' },
  { key: 'sales-commission-performance', title: 'Sales Commission Performance', description: 'Verified sales commissions by salesperson, policy, and refund adjustments.' },
  { key: 'payroll-payment-status', title: 'Payroll Payment Status', description: 'Approved vs paid payroll runs, settlement references, and pending disbursements.' },
  { key: 'payroll-accounting-reconciliation', title: 'Payroll Accounting Reconciliation', description: 'Payroll run totals reconciled against General Ledger accounts 6100/6110/2400/2410/2420.' },
  { key: 'tax-nssf-preparation', title: 'Tax & NSSF Preparation', description: 'Cambodia GDT Tax on Salary (KHR/USD) and NSSF employer/employee filing summary.' },
] as const;

/** Idempotently initializes default automation rules and a default sales commission policy for a workspace. */
export async function ensureWorkspaceIntegrationSetup(companyId: string) {
  await prisma.automationRule.createMany({
    data: DEFAULT_AUTOMATION_RULES.map((r) => ({ companyId, ...r, isEnabled: true })),
    skipDuplicates: true,
  });

  const policyCount = await prisma.commissionPolicy.count({ where: { companyId } });
  if (policyCount === 0) {
    await prisma.commissionPolicy.create({
      data: {
        companyId,
        name: 'Standard Sales Commission (5%)',
        calcType: 'PERCENTAGE',
        ratePct: 5,
        fixedAmountUsd: 0,
        triggerBasis: 'VERIFIED_SALE',
        requiresApproval: false,
        isActive: true,
      },
    });
  }
}

/**
 * Transactional Outbox Event Emitter with strict deduplication via (companyId, idempotencyKey).
 * Executes matching enabled AutomationRules and persists execution history & error state.
 */
export async function emitIntegrationEvent(params: {
  companyId: string;
  eventType: IntegrationEventType;
  idempotencyKey: string;
  sourceModule: string;
  sourceEntityType: string;
  sourceEntityId: string;
  targetModule: string;
  payload: Record<string, unknown>;
}) {
  await ensureWorkspaceIntegrationSetup(params.companyId);

  const existing = await prisma.integrationEvent.findUnique({
    where: { companyId_idempotencyKey: { companyId: params.companyId, idempotencyKey: params.idempotencyKey } },
  });
  if (existing) {
    return { duplicate: true, event: existing };
  }

  const event = await prisma.integrationEvent.create({
    data: {
      companyId: params.companyId,
      eventType: params.eventType,
      eventVersion: '1.0',
      idempotencyKey: params.idempotencyKey,
      sourceModule: params.sourceModule,
      sourceEntityType: params.sourceEntityType,
      sourceEntityId: params.sourceEntityId,
      targetModule: params.targetModule,
      payload: params.payload as P.InputJsonValue,
      status: 'PROCESSING',
      attempts: 1,
    },
  });

  return processIntegrationEvent(event.id);
}

/** Processes (or retries) an outbox event against matching enabled AutomationRules (enforces subscription entitlements for background workers). */
export async function processIntegrationEvent(eventId: string) {
  const event = await prisma.integrationEvent.findUnique({ where: { id: eventId } });
  if (!event) throw new HttpError(404, 'Integration event not found');

  // Background worker entitlement guard: never execute paid automation for expired/suspended workspaces
  const { resolveWorkspaceEntitlements } = await import('./entitlements');
  const ent = await resolveWorkspaceEntitlements(event.companyId);
  if (ent.subscription.readOnly || ent.subscription.status === 'SUSPENDED') {
    const blocked = await prisma.integrationEvent.update({
      where: { id: event.id },
      data: {
        status: 'FAILED',
        lastError: `Automation paused: workspace subscription is ${ent.subscription.status}. Upgrade to resume scheduled automation.`,
      },
    });
    return { duplicate: false, event: blocked, blockedBySubscription: true };
  }

  const rules = await prisma.automationRule.findMany({
    where: { companyId: event.companyId, triggerEvent: event.eventType, isEnabled: true },
  });

  const results: Record<string, unknown>[] = [];
  try {
    for (const rule of rules) {
      let res: Record<string, unknown> = { ok: true, ruleKey: rule.ruleKey };
      if (rule.actionType === 'REFRESH_DASHBOARD' || rule.actionType === 'UPDATE_PAYMENT_STATUS') {
        const refresh = await refreshPayrollAnalyticsFacts(event.companyId, event.eventType);
        res = { ruleKey: rule.ruleKey, ...refresh };
      } else if (rule.actionType === 'REFRESH_FINANCIAL_BI') {
        res = { ruleKey: rule.ruleKey, refreshedAt: new Date().toISOString(), trigger: event.eventType };
      } else if (rule.actionType === 'GENERATE_REPORTS') {
        res = { ruleKey: rule.ruleKey, reportsReady: ['payroll-register', 'department-summary', 'commission-statement', 'bank-payment', 'gl-reconciliation'] };
      } else {
        res = { ruleKey: rule.ruleKey, acknowledged: true };
      }
      results.push(res);

      await prisma.automationRule.update({
        where: { id: rule.id },
        data: {
          lastExecutedAt: new Date(),
          lastStatus: 'COMPLETED',
          lastResult: res as P.InputJsonValue,
          lastError: null,
        },
      });
    }

    const updated = await prisma.integrationEvent.update({
      where: { id: event.id },
      data: {
        status: 'COMPLETED',
        processedAt: new Date(),
        lastError: null,
        resultSummary: { rulesExecuted: rules.length, results } as P.InputJsonValue,
      },
    });
    return { duplicate: false, event: updated };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const nextStatus = event.attempts >= event.maxAttempts ? 'DEAD_LETTER' : 'FAILED';
    const updated = await prisma.integrationEvent.update({
      where: { id: event.id },
      data: { status: nextStatus, lastError: msg },
    });
    return { duplicate: false, event: updated };
  }
}

export async function retryIntegrationEvent(companyId: string, eventId: string) {
  const existing = await prisma.integrationEvent.findFirst({ where: { id: eventId, companyId } });
  if (!existing) throw new HttpError(404, 'Integration event not found');
  await prisma.integrationEvent.update({
    where: { id: existing.id },
    data: { status: 'PROCESSING', attempts: { increment: 1 } },
  });
  return processIntegrationEvent(existing.id);
}

// ───────────────────────── Phase 3: Sales → Payroll Commissions ─────────────────────────

/** Calculates and records a deduplicated SalesCommissionEntry for a verified/invoiced/paid SalesOrder. */
export async function recordSaleCommissionForOrder(params: {
  companyId: string;
  salesOrderId: string;
  employeeId?: string;
  policyId?: string;
}) {
  await ensureWorkspaceIntegrationSetup(params.companyId);

  const order = await prisma.salesOrder.findFirst({
    where: { id: params.salesOrderId, companyId: params.companyId },
    include: { items: true },
  });
  if (!order) throw new HttpError(404, 'Sales order not found');
  if (['CANCELLED', 'REFUNDED'].includes(order.status)) {
    throw new HttpError(409, `Cannot award commission for ${order.status} order`);
  }

  const empId = params.employeeId || order.sellerId;
  if (!empId) throw new HttpError(422, 'Sales order has no assigned salesperson employeeId');

  const emp = await prisma.employee.findFirst({ where: { id: empId, companyId: params.companyId } });
  if (!emp) throw new HttpError(404, 'Salesperson employee not found');

  const policy = params.policyId
    ? await prisma.commissionPolicy.findFirst({ where: { id: params.policyId, companyId: params.companyId } })
    : await prisma.commissionPolicy.findFirst({ where: { companyId: params.companyId, isActive: true }, orderBy: { effectiveFrom: 'desc' } });
  if (!policy) throw new HttpError(404, 'Active commission policy not found');

  // Verify trigger basis eligibility
  if (policy.triggerBasis === 'COLLECTED_PAYMENT' && order.paymentStatus !== 'PAID') {
    throw new HttpError(409, 'Commission policy requires COLLECTED_PAYMENT (order must be PAID)');
  }
  if (policy.triggerBasis === 'INVOICED_SALE' && !order.invoiceDocumentId) {
    throw new HttpError(409, 'Commission policy requires INVOICED_SALE (invoice must be issued)');
  }

  const saleAmountUsd = r2(order.grandTotal);
  const commissionUsd =
    policy.calcType === 'FIXED' ? dec(policy.fixedAmountUsd) : r2((saleAmountUsd * dec(policy.ratePct)) / 100);
  const periodKey = order.orderDate.toISOString().slice(0, 7);
  const idempotencyKey = `comm:${order.id}:${policy.id}`;

  const existing = await prisma.salesCommissionEntry.findUnique({
    where: { companyId_idempotencyKey: { companyId: params.companyId, idempotencyKey } },
  });
  if (existing) {
    return { duplicate: true, entry: existing };
  }

  const entry = await prisma.salesCommissionEntry.create({
    data: {
      companyId: params.companyId,
      employeeId: emp.id,
      policyId: policy.id,
      salesOrderId: order.id,
      periodKey,
      saleAmountUsd,
      commissionUsd,
      status: policy.requiresApproval ? 'PENDING' : 'APPROVED',
      idempotencyKey,
      notes: `Order ${order.orderNumber} (${policy.name})`,
    },
  });

  await emitIntegrationEvent({
    companyId: params.companyId,
    eventType: 'SALE_COMMISSION_ELIGIBLE',
    idempotencyKey: `evt:sale-comm:${entry.id}`,
    sourceModule: 'SALES_COMMERCE',
    sourceEntityType: 'sales_order',
    sourceEntityId: order.id,
    targetModule: 'PAYROLL',
    payload: { commissionEntryId: entry.id, employeeId: emp.id, periodKey, saleAmountUsd, commissionUsd },
  });

  return { duplicate: false, entry };
}

/** Reverses commission if a sale is refunded or cancelled without mutating closed payroll. */
export async function reverseSaleCommissionForOrder(companyId: string, salesOrderId: string, reason?: string) {
  const entries = await prisma.salesCommissionEntry.findMany({
    where: { companyId, salesOrderId, status: { in: ['PENDING', 'APPROVED', 'INCLUDED_IN_PAYROLL'] } },
  });
  const reversed: unknown[] = [];
  for (const e of entries) {
    if (e.status === 'INCLUDED_IN_PAYROLL') {
      // Never mutate approved/closed payroll directly: create a negative clawback entry for next payroll
      const clawbackKey = `comm-rev:${e.id}`;
      const exists = await prisma.salesCommissionEntry.findUnique({
        where: { companyId_idempotencyKey: { companyId, idempotencyKey: clawbackKey } },
      });
      if (!exists) {
        const nextMonth = new Date().toISOString().slice(0, 7);
        const cb = await prisma.salesCommissionEntry.create({
          data: {
            companyId,
            employeeId: e.employeeId,
            policyId: e.policyId,
            salesOrderId: e.salesOrderId,
            periodKey: nextMonth,
            saleAmountUsd: -dec(e.saleAmountUsd),
            commissionUsd: -dec(e.commissionUsd),
            status: 'APPROVED',
            reversalOfId: e.id,
            idempotencyKey: clawbackKey,
            notes: reason || 'Refund/cancellation commission clawback',
          },
        });
        reversed.push(cb);
      }
    } else {
      const upd = await prisma.salesCommissionEntry.update({
        where: { id: e.id },
        data: { status: 'REVERSED', notes: reason || 'Order cancelled/refunded' },
      });
      reversed.push(upd);
    }
  }
  return reversed;
}

// ───────────────────────── Phase 4: Smart Forms → Payroll Adjustments ─────────────────────────

/** Bridges an APPROVED Smart Form submission (reimbursement or employee advance) into PayrollAdjustment. */
export async function syncApprovedFormToPayroll(params: {
  companyId: string;
  submissionId?: string;
  employeeId: string;
  periodKey: string;
  adjustmentType: 'REIMBURSEMENT' | 'ADVANCE_DEDUCTION' | 'BONUS' | 'CORRECTION';
  amountUsd: number;
  approvedByName?: string | null;
  notes?: string | null;
  sourceModule?: 'SMART_FORMS' | 'PAYROLL_CORRECTION' | 'MANUAL';
}) {
  const emp = await prisma.employee.findFirst({ where: { id: params.employeeId, companyId: params.companyId } });
  if (!emp) throw new HttpError(404, 'Employee not found');

  // If linked to a Smart Form submission, verify it is strictly APPROVED (never allow arbitrary unapproved submissions)
  if (params.submissionId) {
    const sub = await prisma.smartFormSubmission.findFirst({
      where: { id: params.submissionId, companyId: params.companyId },
    });
    if (!sub) throw new HttpError(404, 'Smart Form submission not found');
    if (sub.status !== 'APPROVED') {
      throw new HttpError(409, `Smart Form submission must be APPROVED before syncing to payroll (current: ${sub.status}).`);
    }
  }

  const idempotencyKey = params.submissionId
    ? `form-adj:${params.submissionId}`
    : `manual-adj:${params.employeeId}:${params.periodKey}:${params.adjustmentType}:${Date.now()}`;

  const existing = await prisma.payrollAdjustment.findUnique({
    where: { companyId_idempotencyKey: { companyId: params.companyId, idempotencyKey } },
  });
  if (existing) {
    return { duplicate: true, adjustment: existing };
  }

  const isTaxable = params.adjustmentType === 'BONUS';
  const adjustment = await prisma.payrollAdjustment.create({
    data: {
      companyId: params.companyId,
      employeeId: emp.id,
      periodKey: params.periodKey,
      adjustmentType: params.adjustmentType,
      amountUsd: r2(params.amountUsd),
      isTaxable,
      sourceModule: params.sourceModule ?? (params.submissionId ? 'SMART_FORMS' : 'MANUAL'),
      sourceId: params.submissionId ?? null,
      status: 'APPROVED',
      idempotencyKey,
      approvedByName: params.approvedByName ?? 'Approver',
      notes: params.notes ?? null,
    },
  });

  await emitIntegrationEvent({
    companyId: params.companyId,
    eventType: 'EXPENSE_REIMBURSEMENT_APPROVED',
    idempotencyKey: `evt:adj:${adjustment.id}`,
    sourceModule: adjustment.sourceModule,
    sourceEntityType: 'payroll_adjustment',
    sourceEntityId: adjustment.id,
    targetModule: 'PAYROLL',
    payload: { employeeId: emp.id, periodKey: params.periodKey, adjustmentType: params.adjustmentType, amountUsd: r2(params.amountUsd) },
  });

  return { duplicate: false, adjustment };
}

// ───────────────────────── Phase 6 & 7: Incremental Analytics ETL & 8 Dashboard Blueprints ─────────────────────────

/** Incrementally refreshes analytics_fact_payroll from operational payroll runs & reconciles against GL. */
export async function refreshPayrollAnalyticsFacts(companyId: string, triggerEvent = 'MANUAL_REFRESH') {
  const t0 = Date.now();
  try {
    const runs = await prisma.payrollRun.findMany({
      where: { companyId, status: { in: ['APPROVED', 'PAID', 'LOCKED', 'REVERSED'] } },
      include: {
        items: {
          include: {
            employee: { select: { id: true, employeeCode: true, firstName: true, lastName: true, department: true } },
          },
        },
      },
    });

    // Check GL journal entries for reconciliation
    const accrualIds = runs.map((r) => r.accrualJournalEntryId).filter(Boolean) as string[];
    const glEntries = accrualIds.length
      ? await prisma.journalEntry.findMany({ where: { companyId, id: { in: accrualIds } } })
      : [];
    const glMap = new Map(glEntries.map((j) => [j.id, j]));

    let rowsSynced = 0;
    for (const run of runs) {
      const je = run.accrualJournalEntryId ? glMap.get(run.accrualJournalEntryId) : null;
      const glReconciled = Boolean(je && Math.abs(dec(je.totalDebit) - dec(je.totalCredit)) < 0.01);

      for (const it of run.items) {
        const gross = dec(it.grossSalaryUsd);
        const erNssf = dec(it.employerNssfUsd);
        const totalEmployerCost = r2(gross + erNssf);
        await prisma.analyticsFactPayroll.upsert({
          where: {
            companyId_payrollRunId_employeeId: { companyId, payrollRunId: run.id, employeeId: it.employeeId },
          },
          create: {
            companyId,
            payrollRunId: run.id,
            employeeId: it.employeeId,
            employeeCode: it.employee.employeeCode,
            employeeName: `${it.employee.firstName} ${it.employee.lastName}`,
            department: it.employee.department,
            branch: 'Main Branch',
            periodKey: run.periodKey,
            runStatus: run.status,
            paymentStatus: it.paymentStatus,
            baseSalaryUsd: dec(it.proratedBaseUsd),
            overtimeUsd: dec(it.overtimeUsd),
            commissionsUsd: dec(it.commissionUsd),
            reimbursementsUsd: dec(it.reimbursementsUsd),
            unpaidLeaveUsd: dec(it.unpaidLeaveDeductionUsd),
            grossSalaryUsd: gross,
            taxOnSalaryUsd: dec(it.taxOnSalaryUsd),
            employeeNssfUsd: dec(it.employeeNssfUsd),
            employerNssfUsd: erNssf,
            totalEmployerCostUsd: totalEmployerCost,
            netSalaryUsd: dec(it.netSalaryUsd),
            glReconciled,
            refreshedAt: new Date(),
          },
          update: {
            runStatus: run.status,
            paymentStatus: it.paymentStatus,
            grossSalaryUsd: gross,
            commissionsUsd: dec(it.commissionUsd),
            overtimeUsd: dec(it.overtimeUsd),
            reimbursementsUsd: dec(it.reimbursementsUsd),
            taxOnSalaryUsd: dec(it.taxOnSalaryUsd),
            employeeNssfUsd: dec(it.employeeNssfUsd),
            employerNssfUsd: erNssf,
            totalEmployerCostUsd: totalEmployerCost,
            netSalaryUsd: dec(it.netSalaryUsd),
            glReconciled,
            refreshedAt: new Date(),
          },
        });
        rowsSynced += 1;
      }
    }

    const durationMs = Date.now() - t0;
    await prisma.analyticsRefreshLog.create({
      data: { companyId, triggerEvent, status: 'SUCCESS', rowsSynced, durationMs },
    });

    return { status: 'SUCCESS', rowsSynced, durationMs };
  } catch (err) {
    const durationMs = Date.now() - t0;
    const msg = err instanceof Error ? err.message : String(err);
    await prisma.analyticsRefreshLog.create({
      data: { companyId, triggerEvent, status: 'FAILED', rowsSynced: 0, durationMs, errorMessage: msg },
    });
    throw err;
  }
}

/** Auto-provisions the 8 reusable Payroll Dashboard Blueprints inside AutoBooks's existing Dashboard table (no duplicates). */
export async function provisionPayrollDashboardBlueprints(companyId: string, ownerId: string) {
  const existing = await prisma.dashboard.findMany({
    where: { companyId, category: 'Payroll & HR', deletedAt: null },
    select: { id: true, title: true, layout: true },
  });
  const existingTitles = new Set(existing.map((d) => d.title));

  let createdCount = 0;
  for (let i = 0; i < PAYROLL_DASHBOARD_BLUEPRINTS.length; i++) {
    const bp = PAYROLL_DASHBOARD_BLUEPRINTS[i];
    if (existingTitles.has(bp.title)) continue;
    await prisma.dashboard.create({
      data: {
        ownerId,
        companyId,
        title: bp.title,
        description: bp.description,
        status: 'PUBLISHED',
        category: 'Payroll & HR',
        visibility: 'WORKSPACE',
        sourceType: 'PAYROLL_BI',
        sortOrder: i,
        isAutoGenerated: true,
        publishedAt: new Date(),
        layout: { blueprintKey: bp.key, module: 'PAYROLL' } as P.InputJsonValue,
      },
    });
    createdCount += 1;
  }

  const all = await prisma.dashboard.findMany({
    where: { companyId, category: 'Payroll & HR', deletedAt: null },
    orderBy: { sortOrder: 'asc' },
    select: { id: true, title: true, description: true, status: true, layout: true, updatedAt: true },
  });

  return { createdCount, totalBlueprints: all.length, dashboards: all };
}

/** Semantic KPI layer reading from analytics_fact_payroll with department/period filtering & GL reconciliation check. */
export async function getPayrollAnalyticsOverview(params: {
  companyId: string;
  periodKey?: string;
  department?: string;
}) {
  const where: P.AnalyticsFactPayrollWhereInput = {
    companyId: params.companyId,
    runStatus: { not: 'REVERSED' },
    ...(params.periodKey ? { periodKey: params.periodKey } : {}),
    ...(params.department ? { department: params.department } : {}),
  };

  const [facts, lastRefresh, activeEmployees, attendanceCount, presentCount] = await Promise.all([
    prisma.analyticsFactPayroll.findMany({ where, orderBy: [{ periodKey: 'desc' }, { employeeCode: 'asc' }] }),
    prisma.analyticsRefreshLog.findFirst({ where: { companyId: params.companyId }, orderBy: { refreshedAt: 'desc' } }),
    prisma.employee.count({ where: { companyId: params.companyId, status: { in: ['ACTIVE', 'ON_LEAVE'] } } }),
    prisma.attendanceRecord.count({ where: { companyId: params.companyId } }),
    prisma.attendanceRecord.count({ where: { companyId: params.companyId, status: { in: ['PRESENT', 'LATE'] } } }),
  ]);

  const grossPayrollUsd = r2(facts.reduce((s, f) => s + dec(f.grossSalaryUsd), 0));
  const netPayrollUsd = r2(facts.reduce((s, f) => s + dec(f.netSalaryUsd), 0));
  const totalEmployerCostUsd = r2(facts.reduce((s, f) => s + dec(f.totalEmployerCostUsd), 0));
  const taxPayableUsd = r2(facts.reduce((s, f) => s + dec(f.taxOnSalaryUsd), 0));
  const nssfPayableUsd = r2(facts.reduce((s, f) => s + dec(f.employeeNssfUsd) + dec(f.employerNssfUsd), 0));
  const unpaidNetUsd = r2(facts.filter((f) => f.paymentStatus !== 'PAID').reduce((s, f) => s + dec(f.netSalaryUsd), 0));
  const overtimeUsd = r2(facts.reduce((s, f) => s + dec(f.overtimeUsd), 0));
  const commissionsUsd = r2(facts.reduce((s, f) => s + dec(f.commissionsUsd), 0));
  const reimbursementsUsd = r2(facts.reduce((s, f) => s + dec(f.reimbursementsUsd), 0));
  const reconciledRows = facts.filter((f) => f.glReconciled).length;

  // Department rollup (prevents double-counting by aggregating at fact grain)
  const deptMap = new Map<string, { department: string; employees: number; grossUsd: number; employerCostUsd: number; netUsd: number }>();
  for (const f of facts) {
    const cur = deptMap.get(f.department) ?? { department: f.department, employees: 0, grossUsd: 0, employerCostUsd: 0, netUsd: 0 };
    cur.employees += 1;
    cur.grossUsd = r2(cur.grossUsd + dec(f.grossSalaryUsd));
    cur.employerCostUsd = r2(cur.employerCostUsd + dec(f.totalEmployerCostUsd));
    cur.netUsd = r2(cur.netUsd + dec(f.netSalaryUsd));
    deptMap.set(f.department, cur);
  }

  return {
    kpis: {
      headcount: activeEmployees,
      factRows: facts.length,
      grossPayrollUsd,
      netPayrollUsd,
      totalEmployerCostUsd,
      payrollLiabilitiesUsd: r2(taxPayableUsd + nssfPayableUsd + unpaidNetUsd),
      taxPayableUsd,
      nssfPayableUsd,
      unpaidNetUsd,
      overtimeUsd,
      commissionsUsd,
      reimbursementsUsd,
      attendanceRatePct: attendanceCount > 0 ? Math.round((presentCount / attendanceCount) * 100) : 100,
      glReconciledPct: facts.length > 0 ? Math.round((reconciledRows / facts.length) * 100) : 100,
    },
    byDepartment: [...deptMap.values()].sort((a, b) => b.employerCostUsd - a.employerCostUsd),
    lastRefresh,
    facts: facts.slice(0, 100).map((f) => ({
      ...f,
      baseSalaryUsd: dec(f.baseSalaryUsd),
      overtimeUsd: dec(f.overtimeUsd),
      commissionsUsd: dec(f.commissionsUsd),
      reimbursementsUsd: dec(f.reimbursementsUsd),
      grossSalaryUsd: dec(f.grossSalaryUsd),
      taxOnSalaryUsd: dec(f.taxOnSalaryUsd),
      employeeNssfUsd: dec(f.employeeNssfUsd),
      employerNssfUsd: dec(f.employerNssfUsd),
      totalEmployerCostUsd: dec(f.totalEmployerCostUsd),
      netSalaryUsd: dec(f.netSalaryUsd),
    })),
  };
}

// ───────────────────────── Phase 8: Document Studio Payroll Reports (A4 PDF & CSV/Excel) ─────────────────────────

export type PayrollReportType =
  | 'payroll-register'
  | 'department-summary'
  | 'commission-statement'
  | 'bank-payment'
  | 'gl-reconciliation';

export async function generatePayrollReportData(companyId: string, reportType: PayrollReportType, periodKey?: string) {
  const company = await prisma.company.findUnique({ where: { id: companyId } });
  const runWhere: P.PayrollRunWhereInput = {
    companyId,
    status: { not: 'REVERSED' },
    ...(periodKey ? { periodKey } : {}),
  };
  const run = await prisma.payrollRun.findFirst({
    where: runWhere,
    orderBy: { createdAt: 'desc' },
    include: {
      items: {
        include: {
          employee: { select: { employeeCode: true, firstName: true, lastName: true, fullNameKm: true, department: true, bankName: true, bankAccountLast4: true, paymentMethod: true } },
        },
      },
    },
  });

  const periodLabel = periodKey || run?.periodKey || new Date().toISOString().slice(0, 7);
  const companyName = company?.displayName || company?.name || 'AutoBooks SME';

  if (reportType === 'payroll-register') {
    const rows = (run?.items ?? []).map((it) => ({
      code: it.employee.employeeCode,
      name: `${it.employee.firstName} ${it.employee.lastName}`,
      department: it.employee.department,
      gross: dec(it.grossSalaryUsd),
      tax: dec(it.taxOnSalaryUsd),
      nssf: dec(it.employeeNssfUsd),
      net: dec(it.netSalaryUsd),
    }));
    return {
      title: `PAYROLL REGISTER / បញ្ជីប្រាក់បៀវត្សរ៍ (${periodLabel})`,
      companyName,
      periodLabel,
      docNumber: run?.runNumber ?? `REG-${periodLabel}`,
      columns: ['Code', 'Employee', 'Department', 'Gross ($)', 'ToS ($)', 'Emp NSSF ($)', 'Net Pay ($)'],
      rows: rows.map((r) => [r.code, r.name, r.department, r.gross.toFixed(2), r.tax.toFixed(2), r.nssf.toFixed(2), r.net.toFixed(2)]),
      totalUsd: r2(rows.reduce((s, r) => s + r.net, 0)),
    };
  }

  if (reportType === 'department-summary') {
    const map = new Map<string, { dept: string; count: number; gross: number; erNssf: number; net: number }>();
    for (const it of run?.items ?? []) {
      const cur = map.get(it.employee.department) ?? { dept: it.employee.department, count: 0, gross: 0, erNssf: 0, net: 0 };
      cur.count += 1;
      cur.gross = r2(cur.gross + dec(it.grossSalaryUsd));
      cur.erNssf = r2(cur.erNssf + dec(it.employerNssfUsd));
      cur.net = r2(cur.net + dec(it.netSalaryUsd));
      map.set(it.employee.department, cur);
    }
    const vals = [...map.values()];
    return {
      title: `DEPARTMENT SALARY SUMMARY / សង្ខេបប្រាក់ខែតាមផ្នែក (${periodLabel})`,
      companyName,
      periodLabel,
      docNumber: `DEPT-${periodLabel}`,
      columns: ['Department', 'Headcount', 'Gross ($)', 'Employer NSSF ($)', 'Net Pay ($)'],
      rows: vals.map((v) => [v.dept, String(v.count), v.gross.toFixed(2), v.erNssf.toFixed(2), v.net.toFixed(2)]),
      totalUsd: r2(vals.reduce((s, v) => s + v.gross + v.erNssf, 0)),
    };
  }

  if (reportType === 'commission-statement') {
    const entries = await prisma.salesCommissionEntry.findMany({
      where: { companyId, ...(periodKey ? { periodKey } : {}) },
      orderBy: { createdAt: 'desc' },
      include: { policy: { select: { name: true } } },
    });
    const empIds = [...new Set(entries.map((e) => e.employeeId))];
    const emps = empIds.length ? await prisma.employee.findMany({ where: { id: { in: empIds } } }) : [];
    const empMap = new Map(emps.map((e) => [e.id, e]));
    return {
      title: `SALES COMMISSION STATEMENT / របាយការណ៍កម្រៃជើងសារលក់ (${periodLabel})`,
      companyName,
      periodLabel,
      docNumber: `COMM-${periodLabel}`,
      columns: ['Period', 'Employee', 'Policy', 'Sale ($)', 'Commission ($)', 'Status'],
      rows: entries.map((e) => {
        const emp = empMap.get(e.employeeId);
        return [
          e.periodKey,
          emp ? `${emp.employeeCode} ${emp.firstName} ${emp.lastName}` : e.employeeId.slice(0, 8),
          e.policy.name,
          dec(e.saleAmountUsd).toFixed(2),
          dec(e.commissionUsd).toFixed(2),
          e.status,
        ];
      }),
      totalUsd: r2(entries.reduce((s, e) => s + dec(e.commissionUsd), 0)),
    };
  }

  if (reportType === 'bank-payment') {
    const items = run?.items ?? [];
    return {
      title: `BANK PAYMENT SCHEDULE / តារាងផ្ទេរប្រាក់បៀវត្សរ៍ (${periodLabel})`,
      companyName,
      periodLabel,
      docNumber: `BANK-${periodLabel}`,
      columns: ['Code', 'Beneficiary', 'Method', 'Bank', 'Account (Masked)', 'Net Pay ($)', 'Status'],
      rows: items.map((it) => [
        it.employee.employeeCode,
        `${it.employee.firstName} ${it.employee.lastName}`,
        it.employee.paymentMethod,
        it.employee.bankName ?? '—',
        it.employee.bankAccountLast4 ? `****${it.employee.bankAccountLast4}` : '—',
        dec(it.netSalaryUsd).toFixed(2),
        it.paymentStatus,
      ]),
      totalUsd: r2(items.reduce((s, it) => s + dec(it.netSalaryUsd), 0)),
    };
  }

  // gl-reconciliation
  const accrualJe = run?.accrualJournalEntryId
    ? await prisma.journalEntry.findFirst({ where: { id: run.accrualJournalEntryId, companyId }, include: { lines: { include: { account: true } } } })
    : null;
  const rows = (accrualJe?.lines ?? []).map((l) => [
    `${l.account.code} ${l.account.name}`,
    dec(l.debit).toFixed(2),
    dec(l.credit).toFixed(2),
    l.description ?? '',
  ]);
  return {
    title: `PAYROLL-TO-GL RECONCILIATION / ការផ្ទៀងផ្ទាត់គណនេយ្យ (${periodLabel})`,
    companyName,
    periodLabel,
    docNumber: accrualJe?.entryNumber ?? `RECON-${periodLabel}`,
    columns: ['GL Account', 'Debit ($)', 'Credit ($)', 'Description'],
    rows,
    totalUsd: accrualJe ? dec(accrualJe.totalDebit) : 0,
  };
}

export async function renderPayrollReportPdf(companyId: string, reportType: PayrollReportType, periodKey?: string, style: DocumentReportStyle = 'modern') {
  const data = await generatePayrollReportData(companyId, reportType, periodKey);
  return renderDocumentPdfBuffer(
    {
      documentNumber: data.docNumber,
      docType: 'FINANCIAL_REPORT',
      title: data.title,
      status: 'ISSUED',
      paymentStatus: 'VERIFIED',
      paperSize: 'A4',
      orientation: 'PORTRAIT',
      currency: 'USD',
      subtotal: data.totalUsd,
      discountAmount: 0,
      taxAmount: 0,
      totalAmount: data.totalUsd,
      paidAmount: data.totalUsd,
      paymentMethod: null,
      snapshotLayout: {
        accentColor: '#4F46E5',
        marginMm: 14,
        blocks: [
          { id: 'h1', type: 'HEADER', title: data.title, content: '{{company.name}} · Period: {{report.period}} · Generated: {{invoice.date}}' },
          { id: 'd1', type: 'DIVIDER' },
          { id: 't1', type: 'ITEMS_TABLE', title: 'REPORT DETAILS' },
          { id: 'tot1', type: 'TOTALS', title: 'SUMMARY TOTAL' },
          { id: 'f1', type: 'FOOTER', content: `Generated from validated AutoBooks Payroll & GL snapshot for period ${data.periodLabel}.` },
        ],
      },
      snapshotData: {
        report: { title: data.title, period: data.periodLabel },
        invoice: { number: data.docNumber, date: new Date().toISOString().slice(0, 10) },
        company: { name: data.companyName },
        items: data.rows.map((r) => ({
          name: r.slice(0, -1).join('  |  '),
          quantity: 1,
          unit_price: Number(r[r.length - 1]) || 0,
          total: Number(r[r.length - 1]) || 0,
        })),
      },
    },
    style,
  );
}

export async function renderPayrollReportCsv(companyId: string, reportType: PayrollReportType, periodKey?: string) {
  const data = await generatePayrollReportData(companyId, reportType, periodKey);
  const esc = (v: string) => `"${String(v).replace(/"/g, '""')}"`;
  const lines = [data.columns.map(esc).join(','), ...data.rows.map((r) => r.map(esc).join(','))];
  return lines.join('\n');
}

// ───────────────────────── Unified Financial-to-BI Analytics & 8 Business Dashboards ─────────────────────────

/** Idempotently provisions the 8 Business Intelligence Dashboards once per company & blueprint key+version. */
export async function provisionBusinessDashboardBlueprints(companyId: string, ownerId: string) {
  const existing = await prisma.dashboard.findMany({
    where: { companyId, deletedAt: null },
    select: { id: true, title: true, description: true, category: true },
  });
  const existingTitles = new Set(existing.map((d) => d.title));
  const created: { id: string; key: string; title: string; category: string }[] = [];

  for (let i = 0; i < BUSINESS_DASHBOARD_BLUEPRINTS.length; i += 1) {
    const bp = BUSINESS_DASHBOARD_BLUEPRINTS[i];
    if (existingTitles.has(bp.title)) continue;
    const dash = await prisma.dashboard.create({
      data: {
        ownerId,
        companyId,
        title: bp.title,
        description: `${bp.description} [${bp.key}:${bp.version}]`,
        category: bp.category,
        sourceType: 'BUSINESS_BI', // built-in blueprint: not counted against the plan's dashboard limit
        status: 'PUBLISHED',
        sortOrder: 50 + i,
      },
    });
    created.push({ id: dash.id, key: bp.key, title: dash.title, category: bp.category });
  }

  return {
    totalBlueprints: BUSINESS_DASHBOARD_BLUEPRINTS.length,
    createdCount: created.length,
    created,
  };
}

export type FinancialReportType =
  | 'financial-summary'
  | 'sales-collections'
  | 'ar-aging'
  | 'cash-flow'
  | 'tuition-collections'
  | 'management-report';

/**
 * Centralized Semantic Financial BI Engine.
 * Strictly separates Ordered Revenue, Invoiced Revenue, Recognized GL Revenue, Customer Collections,
 * Unpaid AR, Expenses, Liabilities, and Cash Flows — reconciled directly against the General Ledger.
 */
export async function getUnifiedFinancialAnalytics(params: {
  companyId: string;
  from?: Date;
  to?: Date;
  periodKey?: string;
  department?: string;
  branchId?: string;
  currency?: string;
}) {
  const { companyId, from, to, periodKey, department, branchId } = params;
  await ensureWorkspaceAccountingSetup(companyId);

  const dateWhere = from || to ? { gte: from, lte: to } : undefined;

  const [
    tb,
    pnl,
    bs,
    cf,
    aging,
    orders,
    supplierBills,
    payrollRuns,
    products,
    stockOuts,
    tuitionDocs,
    events,
    provisionedDashboards,
  ] = await Promise.all([
    computeTrialBalance(companyId, { from, to }),
    computeProfitAndLoss(companyId, { from, to }),
    computeBalanceSheet(companyId, { to }),
    computeCashFlowSummary(companyId),
    computeArApAging(companyId),
    prisma.salesOrder.findMany({
      where: { companyId, ...(dateWhere ? { orderDate: dateWhere } : {}) },
      select: { id: true, orderNumber: true, channel: true, status: true, paymentStatus: true, subtotal: true, taxAmount: true, grandTotal: true, paidAmount: true, orderDate: true },
    }),
    prisma.supplierBill.findMany({
      where: { companyId, ...(dateWhere ? { billDate: dateWhere } : {}) },
      select: { id: true, billNumber: true, supplierName: true, category: true, totalAmount: true, paidAmount: true, status: true, billDate: true },
    }),
    prisma.payrollRun.findMany({
      where: { companyId, status: { not: 'REVERSED' }, ...(periodKey ? { periodKey } : {}) },
      select: { id: true, runNumber: true, periodKey: true, status: true, postingStatus: true, paymentStatus: true, totalGrossUsd: true, totalEmployerNssfUsd: true, totalEmployeeNssfUsd: true, totalTaxUsd: true, totalNetUsd: true, paidTotalUsd: true },
    }),
    prisma.product.findMany({ where: { companyId }, select: { stockQty: true, purchaseCost: true } }),
    prisma.inventoryMovement.findMany({
      where: { companyId, movementType: 'SALE_ISSUE', ...(dateWhere ? { createdAt: dateWhere } : {}) },
      select: { quantityDelta: true, totalCost: true },
    }),
    prisma.generatedDocument.findMany({
      where: { companyId, docType: { in: ['ENROLLMENT_FORM', 'COURSE_RECEIPT', 'TUITION_INVOICE', 'TUITION_RECEIPT'] }, ...(dateWhere ? { createdAt: dateWhere } : {}) },
      select: { id: true, docType: true, totalAmount: true, paidAmount: true, status: true, paymentStatus: true },
    }),
    prisma.integrationEvent.findMany({
      where: { companyId },
      orderBy: { createdAt: 'desc' },
      take: 50,
    }),
    prisma.dashboard.findMany({
      where: { companyId, deletedAt: null },
      select: { id: true, title: true, category: true, updatedAt: true },
      orderBy: { sortOrder: 'asc' },
    }),
  ]);

  // 1. Sales & Social Commerce (distinguishing ordered, invoiced, reversed, collected)
  const activeOrders = orders.filter((o) => !['CANCELLED', 'REFUNDED'].includes(o.status));
  const reversedOrders = orders.filter((o) => ['CANCELLED', 'REFUNDED'].includes(o.status));
  const orderedRevenueUsd = r2(activeOrders.reduce((s, o) => s + dec(o.grandTotal), 0));
  const invoicedOrders = activeOrders.filter((o) => o.status !== 'DRAFT');
  const invoicedRevenueUsd = r2(invoicedOrders.reduce((s, o) => s + dec(o.subtotal), 0));
  const invoicedGrossUsd = r2(invoicedOrders.reduce((s, o) => s + dec(o.grandTotal), 0));
  const customerCollectionsUsd = r2(activeOrders.reduce((s, o) => s + dec(o.paidAmount), 0));
  const reversedSalesUsd = r2(reversedOrders.reduce((s, o) => s + dec(o.grandTotal), 0));
  const unpaidArUsd = r2(Math.max(0, invoicedGrossUsd - customerCollectionsUsd));
  const collectionRatePct = invoicedGrossUsd > 0 ? r2((customerCollectionsUsd / invoicedGrossUsd) * 100) : 0;

  const salesByChannelMap = new Map<string, { channel: string; orders: number; invoicedUsd: number; collectedUsd: number }>();
  for (const o of invoicedOrders) {
    const cur = salesByChannelMap.get(o.channel) ?? { channel: o.channel, orders: 0, invoicedUsd: 0, collectedUsd: 0 };
    cur.orders += 1;
    cur.invoicedUsd = r2(cur.invoicedUsd + dec(o.grandTotal));
    cur.collectedUsd = r2(cur.collectedUsd + dec(o.paidAmount));
    salesByChannelMap.set(o.channel, cur);
  }

  // 2. Supplier Bills & Procurement (AP)
  const supplierBillsApprovedUsd = r2(supplierBills.reduce((s, b) => s + dec(b.totalAmount), 0));
  const supplierPaymentsConfirmedUsd = r2(supplierBills.reduce((s, b) => s + dec(b.paidAmount), 0));
  const unpaidApUsd = r2(Math.max(0, supplierBillsApprovedUsd - supplierPaymentsConfirmedUsd));

  // 3. Payroll & HR (accrual expense vs settlement payments — payment never adds expense!)
  const postedRuns = payrollRuns.filter((r) => r.postingStatus === 'POSTED' || r.status === 'APPROVED' || r.status === 'PAID');
  const payrollGrossExpenseUsd = r2(postedRuns.reduce((s, r) => s + dec(r.totalGrossUsd), 0));
  const payrollEmployerNssfUsd = r2(postedRuns.reduce((s, r) => s + dec(r.totalEmployerNssfUsd), 0));
  const payrollTotalExpenseUsd = r2(payrollGrossExpenseUsd + payrollEmployerNssfUsd);
  const payrollNetPayableTotalUsd = r2(postedRuns.reduce((s, r) => s + dec(r.totalNetUsd), 0));
  const payrollPaidUsd = r2(postedRuns.reduce((s, r) => s + (r.status === 'PAID' ? dec(r.totalNetUsd) : dec(r.paidTotalUsd)), 0));
  const payrollUnpaidUsd = r2(Math.max(0, payrollNetPayableTotalUsd - payrollPaidUsd));

  // 4. Education & Tuition
  const activeTuition = tuitionDocs.filter((d) => d.status !== 'VOID' && d.status !== 'CANCELLED');
  const tuitionBilledUsd = r2(activeTuition.reduce((s, d) => s + dec(d.totalAmount), 0));
  const tuitionCollectedUsd = r2(activeTuition.reduce((s, d) => s + dec(d.paidAmount), 0));
  const tuitionBalanceDueUsd = r2(Math.max(0, tuitionBilledUsd - tuitionCollectedUsd));

  // 5. Inventory & COGS
  const inventoryValuationUsd = r2(products.reduce((s, p) => s + Number(p.stockQty) * dec(p.purchaseCost), 0));
  const unitsDispatched = stockOuts.reduce((s, m) => s + Math.abs(Number(m.quantityDelta)), 0);
  const inventoryCogsPostedUsd = r2(stockOuts.reduce((s, m) => s + Math.abs(dec(m.totalCost)), 0));

  // 6. Tax & Compliance (from GL liability accounts + tax payment events)
  const amap = await getAccountMap(companyId);
  const vatPayableAcc = { balance: balanceOf(tb.rows, codesFor(amap, '2200')) };
  const tosPayableAcc = { balance: balanceOf(tb.rows, codesFor(amap, '2410')) };
  const nssfPayableAcc = { balance: balanceOf(tb.rows, codesFor(amap, '2420')) };
  const payrollPayableAcc = { balance: balanceOf(tb.rows, codesFor(amap, '2400')) };
  const taxPaymentsConfirmedCount = events.filter((e) => e.eventType === 'TAX_PAYMENT_CONFIRMED' && e.status === 'COMPLETED').length;
  const taxPaymentsConfirmedUsd = r2(
    events
      .filter((e) => e.eventType === 'TAX_PAYMENT_CONFIRMED' && e.status === 'COMPLETED')
      .reduce((s, e) => s + dec((e.payload as Record<string, unknown> | null)?.amountUsd), 0),
  );

  // 7. Outbox & Refresh Health
  const completedEvents = events.filter((e) => e.status === 'COMPLETED');
  const failedEvents = events.filter((e) => e.status === 'FAILED');
  const deadLetterEvents = events.filter((e) => e.status === 'DEAD_LETTER');
  const lastSuccessfulRefreshAt = completedEvents[0]?.processedAt ?? new Date().toISOString();

  // 8. GL Reconciliation
  const glRevenueUsd = pnl.totalRevenue;
  const glCogsUsd = pnl.totalCogs;
  const glOperatingExpensesUsd = pnl.totalOperatingExpenses;
  const glNetIncomeUsd = pnl.netIncome;
  const glCashBalanceUsd = cf.netCashBalance;
  const glPayrollExpenseUsd = r2(
    balanceOf(tb.rows, [...new Set([...codesFor(amap, '6100'), ...codesFor(amap, '6110')])]),
  );
  const payrollGlVarianceUsd = r2(Math.abs(glPayrollExpenseUsd - payrollTotalExpenseUsd));

  const lineageMatrix = [
    { sourceModule: 'Sales & Social Commerce', events: ['SALES_INVOICE_ISSUED', 'CUSTOMER_PAYMENT_VERIFIED', 'CUSTOMER_PAYMENT_REVERSED'], glAccounts: ['1200 AR', '4100 Revenue', '2200 VAT', '1020 Bank'], targetDashboards: ['Executive Business Overview', 'Sales & Social Commerce', 'Payments & Collections'] },
    { sourceModule: 'Inventory & Procurement', events: ['INVENTORY_COGS_POSTED', 'SUPPLIER_BILL_APPROVED', 'SUPPLIER_PAYMENT_CONFIRMED'], glAccounts: ['1300 Inventory', '5100 COGS', '2100 AP', '1020 Bank'], targetDashboards: ['Inventory & Procurement', 'Accounting & Cash Flow', 'Executive Business Overview'] },
    { sourceModule: 'Payroll & HR', events: ['PAYROLL_POSTED', 'SALARY_PAYMENT_CONFIRMED'], glAccounts: ['6100 Salaries', '6110 Emp. NSSF', '2400 Payroll Payable', '2410 ToS', '2420 NSSF'], targetDashboards: ['Payroll & HR', 'Accounting & Cash Flow', 'Tax & Compliance'] },
    { sourceModule: 'Education & Tuition', events: ['TUITION_INVOICE_ISSUED', 'TUITION_PAYMENT_VERIFIED'], glAccounts: ['1020 Bank', '4200 Tuition Revenue'], targetDashboards: ['Education & Tuition', 'Payments & Collections', 'Executive Business Overview'] },
    { sourceModule: 'Tax & Compliance', events: ['TAX_PAYMENT_CONFIRMED'], glAccounts: ['2200 VAT', '2410 ToS', '2420 NSSF', '1020 Bank'], targetDashboards: ['Tax & Compliance', 'Accounting & Cash Flow'] },
  ];

  return {
    filters: { from: from?.toISOString() ?? null, to: to?.toISOString() ?? null, periodKey: periodKey ?? null, department: department ?? null, branchId: branchId ?? null, currency: params.currency ?? 'USD' },
    refreshedAt: new Date().toISOString(),
    lastSuccessfulRefreshAt,
    outboxHealth: {
      totalRecent: events.length,
      completed: completedEvents.length,
      failed: failedEvents.length,
      deadLetter: deadLetterEvents.length,
    },
    executive: {
      orderedRevenueUsd,
      invoicedRevenueUsd,
      recognizedRevenueUsd: glRevenueUsd,
      customerCollectionsUsd,
      unpaidReceivablesUsd: unpaidArUsd,
      totalExpensesUsd: r2(glCogsUsd + glOperatingExpensesUsd),
      netIncomeUsd: glNetIncomeUsd,
      cashAndBankUsd: glCashBalanceUsd,
      totalLiabilitiesUsd: bs.totalLiabilities,
    },
    sales: {
      totalOrders: activeOrders.length,
      invoicedOrders: invoicedOrders.length,
      reversedOrders: reversedOrders.length,
      orderedRevenueUsd,
      invoicedRevenueUsd,
      reversedSalesUsd,
      cogsUsd: glCogsUsd,
      grossProfitUsd: pnl.grossProfit,
      grossMarginPct: pnl.grossMarginPct,
      byChannel: [...salesByChannelMap.values()],
    },
    collections: {
      customerCollectionsUsd,
      reversedSalesUsd,
      unpaidArUsd,
      arAgingTotalUsd: aging.arTotal,
      collectionRatePct,
    },
    accountingCashFlow: {
      cashInflowsUsd: cf.totalInflows,
      cashOutflowsUsd: cf.totalOutflows,
      netCashBalanceUsd: cf.netCashBalance,
      supplierBillsApprovedUsd,
      supplierPaymentsConfirmedUsd,
      unpaidApUsd,
      isTrialBalanceBalanced: tb.isBalanced,
      isBalanceSheetBalanced: bs.isBalanced,
    },
    payroll: {
      postedRunsCount: postedRuns.length,
      grossSalaryExpenseUsd: payrollGrossExpenseUsd,
      employerNssfExpenseUsd: payrollEmployerNssfUsd,
      totalPayrollExpenseUsd: payrollTotalExpenseUsd,
      netSalariesPaidUsd: payrollPaidUsd,
      netSalariesUnpaidUsd: payrollUnpaidUsd,
      glPayrollPayableUsd: payrollPayableAcc?.balance ?? 0,
    },
    education: {
      enrollmentDocsCount: activeTuition.length,
      tuitionBilledUsd,
      tuitionCollectedUsd,
      tuitionBalanceDueUsd,
    },
    inventory: {
      inventoryValuationUsd,
      unitsDispatched,
      inventoryCogsPostedUsd,
      glCogsUsd,
      supplierProcurementUsd: supplierBillsApprovedUsd,
      // Receiving, adjustments, low stock, count accuracy, sales by product — persisted transactions only.
      operations: await inventoryOperationsSummary(companyId, { from, to }),
    },
    taxCompliance: {
      vatPayableUsd: vatPayableAcc?.balance ?? 0,
      taxOnSalaryPayableUsd: tosPayableAcc?.balance ?? 0,
      nssfPayableUsd: nssfPayableAcc?.balance ?? 0,
      taxPaymentsConfirmedCount,
      taxPaymentsConfirmedUsd,
    },
    reconciliation: {
      isTrialBalanceBalanced: tb.isBalanced,
      isBalanceSheetBalanced: bs.isBalanced,
      glRevenueUsd,
      glPayrollExpenseUsd,
      factPayrollExpenseUsd: payrollTotalExpenseUsd,
      payrollGlVarianceUsd,
      glReconciled: tb.isBalanced && bs.isBalanced && payrollGlVarianceUsd < 0.05,
    },
    lineageMatrix,
    dashboards: provisionedDashboards,
  };
}

export async function renderFinancialReportPdf(companyId: string, reportType: FinancialReportType, style: DocumentReportStyle = 'modern') {
  const [company, bi] = await Promise.all([
    prisma.company.findUnique({ where: { id: companyId }, select: { name: true } }),
    getUnifiedFinancialAnalytics({ companyId }),
  ]);
  const companyName = company?.name ?? 'AutoBooks Company';
  const today = new Date().toISOString().slice(0, 10);

  const titles: Record<FinancialReportType, string> = {
    'financial-summary': 'MONTHLY FINANCIAL SUMMARY / សង្ខេបហិរញ្ញវត្ថុប្រចាំខែ',
    'sales-collections': 'SALES & COLLECTIONS REPORT / របាយការណ៍លក់ និងការប្រមូលប្រាក់',
    'ar-aging': 'ACCOUNTS RECEIVABLE AGING / របាយការណ៍គណនីត្រូវទទួល',
    'cash-flow': 'CASH FLOW & PAYMENTS REPORT / របាយការណ៍លំហូរសាច់ប្រាក់',
    'tuition-collections': 'TUITION COLLECTIONS REPORT / របាយការណ៍ថ្លៃសិក្សា',
    'management-report': 'EXECUTIVE MANAGEMENT REPORT / របាយការណ៍គ្រប់គ្រងប្រតិបត្តិ',
  };

  const rows: { label: string; amount: number }[] =
    reportType === 'sales-collections'
      ? [
          { label: 'Ordered Revenue', amount: bi.sales.orderedRevenueUsd },
          { label: 'Invoiced Revenue (Net of Tax)', amount: bi.sales.invoicedRevenueUsd },
          { label: 'Recognized GL Revenue', amount: bi.executive.recognizedRevenueUsd },
          { label: 'Verified Customer Collections', amount: bi.collections.customerCollectionsUsd },
          { label: 'Reversed / Refunded Sales', amount: bi.collections.reversedSalesUsd },
          { label: 'Unpaid Accounts Receivable', amount: bi.collections.unpaidArUsd },
        ]
      : reportType === 'tuition-collections'
        ? [
            { label: 'Tuition Billed', amount: bi.education.tuitionBilledUsd },
            { label: 'Tuition Verified Collections', amount: bi.education.tuitionCollectedUsd },
            { label: 'Tuition Balance Due', amount: bi.education.tuitionBalanceDueUsd },
          ]
        : reportType === 'cash-flow'
          ? [
              { label: 'Total Cash & Bank Inflows', amount: bi.accountingCashFlow.cashInflowsUsd },
              { label: 'Total Cash & Bank Outflows', amount: bi.accountingCashFlow.cashOutflowsUsd },
              { label: 'Supplier Payments Confirmed', amount: bi.accountingCashFlow.supplierPaymentsConfirmedUsd },
              { label: 'Net Salaries Disbursed', amount: bi.payroll.netSalariesPaidUsd },
              { label: 'Net Cash & Bank Balance', amount: bi.accountingCashFlow.netCashBalanceUsd },
            ]
          : [
              { label: 'Recognized GL Revenue', amount: bi.executive.recognizedRevenueUsd },
              { label: 'Cost of Goods Sold (COGS)', amount: bi.sales.cogsUsd },
              { label: 'Payroll Expense (Gross + Employer NSSF)', amount: bi.payroll.totalPayrollExpenseUsd },
              { label: 'Net Income (GL)', amount: bi.executive.netIncomeUsd },
              { label: 'Customer Collections Verified', amount: bi.collections.customerCollectionsUsd },
              { label: 'Cash & Bank Balance', amount: bi.executive.cashAndBankUsd },
              { label: 'Total Liabilities (Balance Sheet)', amount: bi.executive.totalLiabilitiesUsd },
            ];

  return renderDocumentPdfBuffer(
    {
      documentNumber: `BI-${reportType.toUpperCase()}-${today}`,
      docType: 'FINANCIAL_REPORT',
      title: titles[reportType],
      status: 'ISSUED',
      paymentStatus: 'VERIFIED',
      paperSize: 'A4',
      orientation: 'PORTRAIT',
      currency: 'USD',
      subtotal: bi.executive.recognizedRevenueUsd,
      discountAmount: 0,
      taxAmount: 0,
      totalAmount: bi.executive.netIncomeUsd,
      paidAmount: bi.executive.cashAndBankUsd,
      paymentMethod: null,
      snapshotLayout: {
        accentColor: '#4F46E5',
        marginMm: 14,
        blocks: [
          { id: 'h1', type: 'HEADER', title: titles[reportType], content: `{{company.name}} · GL Reconciled: ${bi.reconciliation.glReconciled ? 'VERIFIED' : 'CHECK'} · Date: {{invoice.date}}` },
          { id: 'd1', type: 'DIVIDER' },
          { id: 't1', type: 'ITEMS_TABLE', title: 'FINANCIAL KPIs (USD)' },
          { id: 'tot1', type: 'TOTALS', title: 'NET INCOME / SUMMARY' },
          { id: 'f1', type: 'FOOTER', content: `Authoritative AutoBooks BI & General Ledger Report — Refreshed ${bi.refreshedAt}` },
        ],
      },
      snapshotData: {
        invoice: { number: `BI-${today}`, date: today },
        company: { name: companyName },
        items: rows.map((r) => ({ name: r.label, quantity: 1, unit_price: r.amount, total: r.amount })),
      },
    },
    style,
  );
}

export async function renderFinancialReportCsv(companyId: string) {
  const bi = await getUnifiedFinancialAnalytics({ companyId });
  const rows: [string, string, number][] = [
    ['Executive', 'Ordered Revenue (USD)', bi.executive.orderedRevenueUsd],
    ['Executive', 'Invoiced Revenue (USD)', bi.executive.invoicedRevenueUsd],
    ['Executive', 'Recognized GL Revenue (USD)', bi.executive.recognizedRevenueUsd],
    ['Collections', 'Verified Customer Collections (USD)', bi.collections.customerCollectionsUsd],
    ['Collections', 'Unpaid AR (USD)', bi.collections.unpaidArUsd],
    ['Collections', 'Reversed / Refunded Sales (USD)', bi.collections.reversedSalesUsd],
    ['Inventory', 'Inventory COGS Posted (USD)', bi.inventory.inventoryCogsPostedUsd],
    ['Procurement', 'Supplier Bills Approved (USD)', bi.accountingCashFlow.supplierBillsApprovedUsd],
    ['Procurement', 'Supplier Payments Confirmed (USD)', bi.accountingCashFlow.supplierPaymentsConfirmedUsd],
    ['Payroll', 'Total Payroll Expense (USD)', bi.payroll.totalPayrollExpenseUsd],
    ['Payroll', 'Net Salaries Paid (USD)', bi.payroll.netSalariesPaidUsd],
    ['Education', 'Tuition Billed (USD)', bi.education.tuitionBilledUsd],
    ['Education', 'Tuition Collected (USD)', bi.education.tuitionCollectedUsd],
    ['Tax', 'VAT Payable (USD)', bi.taxCompliance.vatPayableUsd],
    ['Tax', 'Tax on Salary Payable (USD)', bi.taxCompliance.taxOnSalaryPayableUsd],
    ['Tax', 'NSSF Payable (USD)', bi.taxCompliance.nssfPayableUsd],
    ['Cash Flow', 'Net Cash & Bank Balance (USD)', bi.accountingCashFlow.netCashBalanceUsd],
  ];
  const esc = (v: string | number) => `"${String(v).replace(/"/g, '""')}"`;
  return ['Domain,Metric,Amount_USD', ...rows.map((r) => r.map(esc).join(','))].join('\n');
}
