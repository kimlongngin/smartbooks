import { Router } from 'express';
import { z } from 'zod';
import { prisma, ah, parse, notFound } from '../lib/core';
import { requireAuth } from '../middleware/auth';
import { resolveActiveCompany, assertCompanyRole } from '../middleware/company';
import { requireModuleGuard, type FeatureModuleCode } from '../lib/entitlements';
import type { DocumentReportStyle } from '../lib/documentStudioEngine';
import {
  ensureWorkspaceIntegrationSetup,
  emitIntegrationEvent,
  retryIntegrationEvent,
  recordSaleCommissionForOrder,
  reverseSaleCommissionForOrder,
  syncApprovedFormToPayroll,
  refreshPayrollAnalyticsFacts,
  provisionPayrollDashboardBlueprints,
  provisionBusinessDashboardBlueprints,
  getPayrollAnalyticsOverview,
  getUnifiedFinancialAnalytics,
  renderPayrollReportPdf,
  renderPayrollReportCsv,
  renderFinancialReportPdf,
  renderFinancialReportCsv,
  type IntegrationEventType,
  type PayrollReportType,
  type FinancialReportType,
} from '../lib/integrationEngine';

export const integrationsRouter = Router();
integrationsRouter.use(requireAuth);

/**
 * This hub serves reports and analytics that belong to other paid modules, so each path is checked against
 * the module it exposes (subscription + the member's own module permission). Unknown paths need BI.
 */
const INTEGRATION_MODULES: [RegExp, FeatureModuleCode[]][] = [
  [/^\/reports\/financial(\/|$)/, ['accounting_finance']],
  [/^\/(analytics\/financial|dashboards\/provision-financial)(\/|$)/, ['accounting_finance', 'bi_analytics']],
  [/^\/reports\//, ['payroll_hr']],
  [/^\/(analytics\/payroll|analytics\/refresh|dashboards\/provision)(\/|$)/, ['payroll_hr', 'bi_analytics']],
  [/^\/(commission-policies|commissions)(\/|$)/, ['payroll_hr']],
  [/^\/adjustments(\/|$)/, ['smart_forms', 'payroll_hr']],
];
integrationsRouter.use((req, res, next) => {
  const codes = INTEGRATION_MODULES.find(([re]) => re.test(req.path))?.[1] ?? (['bi_analytics'] as FeatureModuleCode[]);
  const run = (i: number): void => {
    if (i >= codes.length) return next();
    requireModuleGuard(codes[i])(req, res, (err?: unknown) => (err ? next(err) : run(i + 1)));
  };
  run(0);
});

const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const dec = (v: unknown) => r2(Number(v ?? 0));

/** Unified Automation, Events, Commissions, Adjustments, Analytics & Blueprints Overview */
integrationsRouter.get(
  '/overview',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    await ensureWorkspaceIntegrationSetup(company!.id);

    const [rules, events, policies, commissions, adjustments, blueprints, analytics] = await Promise.all([
      prisma.automationRule.findMany({ where: { companyId: company!.id }, orderBy: { createdAt: 'asc' } }),
      prisma.integrationEvent.findMany({ where: { companyId: company!.id }, orderBy: { createdAt: 'desc' }, take: 50 }),
      prisma.commissionPolicy.findMany({ where: { companyId: company!.id }, orderBy: { createdAt: 'desc' } }),
      prisma.salesCommissionEntry.findMany({ where: { companyId: company!.id }, orderBy: { createdAt: 'desc' }, take: 50, include: { policy: { select: { name: true } } } }),
      prisma.payrollAdjustment.findMany({ where: { companyId: company!.id }, orderBy: { createdAt: 'desc' }, take: 50 }),
      prisma.dashboard.findMany({ where: { companyId: company!.id, category: 'Payroll & HR', deletedAt: null }, orderBy: { sortOrder: 'asc' }, select: { id: true, title: true, description: true, status: true, updatedAt: true } }),
      getPayrollAnalyticsOverview({ companyId: company!.id }),
    ]);

    res.json({
      rules,
      events,
      policies: policies.map((p) => ({ ...p, ratePct: dec(p.ratePct), fixedAmountUsd: dec(p.fixedAmountUsd) })),
      commissions: commissions.map((c) => ({ ...c, saleAmountUsd: dec(c.saleAmountUsd), commissionUsd: dec(c.commissionUsd) })),
      adjustments: adjustments.map((a) => ({ ...a, amountUsd: dec(a.amountUsd) })),
      blueprints,
      analytics,
    });
  }),
);

/** Enable / Disable an Automation Rule (ADMIN only) */
integrationsRouter.patch(
  '/rules/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const existing = await prisma.automationRule.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Automation rule');
    const body = parse(z.object({ isEnabled: z.boolean() }), req.body);
    const rule = await prisma.automationRule.update({ where: { id: existing.id }, data: { isEnabled: body.isEnabled } });
    res.json({ rule });
  }),
);

/** Retry an Outbox Event (ADMIN only) */
integrationsRouter.post(
  '/events/:id/retry',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const result = await retryIntegrationEvent(company!.id, req.params.id);
    res.json(result);
  }),
);

/** Emit an Idempotent Integration Event (ADMIN only) */
integrationsRouter.post(
  '/events/emit',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(
      z.object({
        eventType: z.enum([
          'SALE_COMMISSION_ELIGIBLE',
          'ATTENDANCE_APPROVED',
          'LEAVE_APPROVED',
          'EXPENSE_REIMBURSEMENT_APPROVED',
          'PAYROLL_CALCULATED',
          'PAYROLL_APPROVED',
          'PAYROLL_POSTED',
          'PAYROLL_PAYMENT_VERIFIED',
          'SALARY_PAYMENT_CONFIRMED',
          'PAYROLL_PERIOD_CLOSED',
          'PAYROLL_REVERSED',
          'SALES_INVOICE_ISSUED',
          'CUSTOMER_PAYMENT_VERIFIED',
          'CUSTOMER_PAYMENT_REVERSED',
          'SUPPLIER_BILL_APPROVED',
          'SUPPLIER_PAYMENT_CONFIRMED',
          'TUITION_INVOICE_ISSUED',
          'TUITION_PAYMENT_VERIFIED',
          'INVENTORY_COGS_POSTED',
          'TAX_PAYMENT_CONFIRMED',
        ]),
        idempotencyKey: z.string().trim().min(3).max(160),
        sourceModule: z.string().trim().min(2).max(60),
        sourceEntityType: z.string().trim().min(2).max(60),
        sourceEntityId: z.string().trim().min(1).max(120),
        targetModule: z.string().trim().min(2).max(60),
        payload: z.record(z.unknown()).default({}),
      }),
      req.body,
    );
    const result = await emitIntegrationEvent({
      companyId: company!.id,
      ...body,
      eventType: body.eventType as IntegrationEventType,
    });
    res.status(result.duplicate ? 200 : 201).json(result);
  }),
);

/** Commission Policies (Sales -> Payroll) */
integrationsRouter.post(
  '/commission-policies',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(
      z.object({
        name: z.string().trim().min(2).max(120),
        calcType: z.enum(['PERCENTAGE', 'FIXED']).default('PERCENTAGE'),
        ratePct: z.number().min(0).max(100).default(5),
        fixedAmountUsd: z.number().min(0).default(0),
        triggerBasis: z.enum(['VERIFIED_SALE', 'INVOICED_SALE', 'COLLECTED_PAYMENT']).default('VERIFIED_SALE'),
        eligibleCategory: z.string().trim().max(80).optional().nullable(),
        requiresApproval: z.boolean().default(false),
      }),
      req.body,
    );
    const policy = await prisma.commissionPolicy.create({
      data: { companyId: company!.id, ...body, eligibleCategory: body.eligibleCategory ?? null },
    });
    res.status(201).json({ policy: { ...policy, ratePct: dec(policy.ratePct), fixedAmountUsd: dec(policy.fixedAmountUsd) } });
  }),
);

/** Calculate & Sync Commission from a Sales Order */
integrationsRouter.post(
  '/commissions/from-order',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        salesOrderId: z.string().uuid(),
        employeeId: z.string().uuid().optional(),
        policyId: z.string().uuid().optional(),
      }),
      req.body,
    );
    const result = await recordSaleCommissionForOrder({ companyId: company!.id, ...body });
    res.status(result.duplicate ? 200 : 201).json({
      duplicate: result.duplicate,
      entry: { ...result.entry, saleAmountUsd: dec(result.entry.saleAmountUsd), commissionUsd: dec(result.entry.commissionUsd) },
    });
  }),
);

/** Reverse Commission on Refund / Order Cancellation */
integrationsRouter.post(
  '/commissions/reverse-order',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(z.object({ salesOrderId: z.string().uuid(), reason: z.string().trim().max(240).optional() }), req.body);
    const reversed = await reverseSaleCommissionForOrder(company!.id, body.salesOrderId, body.reason);
    res.json({ reversedCount: reversed.length, reversed });
  }),
);

/** Sync Approved Smart Form Reimbursement / Advance to Payroll */
integrationsRouter.post(
  '/adjustments/from-form',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(
      z.object({
        submissionId: z.string().uuid().optional(),
        employeeId: z.string().uuid(),
        periodKey: z.string().regex(/^\d{4}-\d{2}$/),
        adjustmentType: z.enum(['REIMBURSEMENT', 'ADVANCE_DEDUCTION', 'BONUS', 'CORRECTION']),
        amountUsd: z.number().positive(),
        notes: z.string().trim().max(300).optional().nullable(),
      }),
      req.body,
    );
    const result = await syncApprovedFormToPayroll({
      companyId: company!.id,
      ...body,
      approvedByName: req.user!.name,
    });
    res.status(result.duplicate ? 200 : 201).json({
      duplicate: result.duplicate,
      adjustment: { ...result.adjustment, amountUsd: dec(result.adjustment.amountUsd) },
    });
  }),
);

/** Auto-Provision 8 Payroll Dashboard Blueprints inside existing Dashboard Management (no duplicates) */
integrationsRouter.post(
  '/dashboards/provision',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const result = await provisionPayrollDashboardBlueprints(company!.id, req.user!.id);
    res.json(result);
  }),
);

/** Incremental Analytics Fact Table Refresh */
integrationsRouter.post(
  '/analytics/refresh',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const result = await refreshPayrollAnalyticsFacts(company!.id, 'MANUAL_REFRESH');
    res.json(result);
  }),
);

/** Semantic Payroll Analytics Query (with period & department filters) */
integrationsRouter.get(
  '/analytics/payroll',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const periodKey = typeof req.query.periodKey === 'string' && req.query.periodKey ? req.query.periodKey : undefined;
    const department = typeof req.query.department === 'string' && req.query.department ? req.query.department : undefined;
    const data = await getPayrollAnalyticsOverview({ companyId: company!.id, periodKey, department });
    res.json(data);
  }),
);

/** Auto-Provision 8 Business Financial Dashboard Blueprints (idempotent: once per company & blueprint) */
integrationsRouter.post(
  '/dashboards/provision-financial',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const result = await provisionBusinessDashboardBlueprints(company!.id, req.user!.id);
    res.json(result);
  }),
);

/** Unified Financial-to-BI Analytics & GL Reconciliation across all 8 Business Dashboards (ADMIN only for sensitive financials) */
integrationsRouter.get(
  '/analytics/financial',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const from = typeof req.query.from === 'string' && req.query.from ? new Date(req.query.from) : undefined;
    const to = typeof req.query.to === 'string' && req.query.to ? new Date(req.query.to) : undefined;
    const periodKey = typeof req.query.periodKey === 'string' && req.query.periodKey ? req.query.periodKey : undefined;
    const department = typeof req.query.department === 'string' && req.query.department ? req.query.department : undefined;
    const branchId = typeof req.query.branchId === 'string' && req.query.branchId ? req.query.branchId : undefined;
    const currency = typeof req.query.currency === 'string' && req.query.currency ? req.query.currency : 'USD';
    const data = await getUnifiedFinancialAnalytics({ companyId: company!.id, from, to, periodKey, department, branchId, currency });
    res.json(data);
  }),
);

const VALID_FIN_REPORTS: FinancialReportType[] = [
  'financial-summary',
  'sales-collections',
  'ar-aging',
  'cash-flow',
  'tuition-collections',
  'management-report',
];

/** Document Studio Bilingual A4 PDF Financial BI Reports (ADMIN only) */
integrationsRouter.get(
  '/reports/financial/:reportType/pdf',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const rt = req.params.reportType as FinancialReportType;
    if (!VALID_FIN_REPORTS.includes(rt)) throw notFound('Financial report type');
    const rawStyle = typeof req.query.style === 'string' ? req.query.style : 'modern';
    const style = (['modern', 'classic', 'corporate', 'minimal'].includes(rawStyle) ? rawStyle : 'modern') as DocumentReportStyle;
    const pdfBuf = await renderFinancialReportPdf(company!.id, rt, style);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${rt}.pdf"`);
    res.send(pdfBuf);
  }),
);

/** Excel-Compatible CSV Financial BI Summary (ADMIN only) */
integrationsRouter.get(
  '/reports/financial/csv',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const csv = await renderFinancialReportCsv(company!.id);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="nexora-financial-bi-summary.csv"');
    res.send(`\uFEFF${csv}`);
  }),
);

const VALID_REPORTS: PayrollReportType[] = [
  'payroll-register',
  'department-summary',
  'commission-statement',
  'bank-payment',
  'gl-reconciliation',
];

/** Document Studio Bilingual A4 PDF Payroll Reports (ADMIN only to protect salary data) */
integrationsRouter.get(
  '/reports/:reportType/pdf',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const rt = req.params.reportType as PayrollReportType;
    if (!VALID_REPORTS.includes(rt)) throw notFound('Payroll report type');
    const periodKey = typeof req.query.periodKey === 'string' && req.query.periodKey ? req.query.periodKey : undefined;
    const rawStyle = typeof req.query.style === 'string' ? req.query.style : 'modern';
    const style = (['modern', 'classic', 'corporate', 'minimal'].includes(rawStyle) ? rawStyle : 'modern') as DocumentReportStyle;
    const pdfBuf = await renderPayrollReportPdf(company!.id, rt, periodKey, style);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${rt}-${periodKey ?? 'latest'}.pdf"`);
    res.send(pdfBuf);
  }),
);

/** Excel-Compatible CSV Payroll Reports (ADMIN only) */
integrationsRouter.get(
  '/reports/:reportType/csv',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const rt = req.params.reportType as PayrollReportType;
    if (!VALID_REPORTS.includes(rt)) throw notFound('Payroll report type');
    const periodKey = typeof req.query.periodKey === 'string' && req.query.periodKey ? req.query.periodKey : undefined;
    const csv = await renderPayrollReportCsv(company!.id, rt, periodKey);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${rt}-${periodKey ?? 'latest'}.csv"`);
    res.send(`\uFEFF${csv}`);
  }),
);
