/**
 * Reports menu (QuickBooks-style): Report Center catalog, one runner/exporter for every report,
 * memorized / commented / scheduled reports, Company Snapshot, Process Multiple Reports, Statement Writer,
 * Combine Reports, custom builder, QuickReport + transaction history/journal, budgets & forecasts, mail settings.
 */
import { Router, type Request } from 'express';
import { assertFeatureAllowed } from '../lib/subscriptions';
import { z } from 'zod';
import { ah, parse, audit, prisma, HttpError } from '../lib/core';
import { resolveActiveCompany, assertCompanyRole, type ActiveCompanyContext } from '../middleware/company';
import { assertModuleEntitlement, assertUserModuleAccess, type FeatureModuleCode } from '../lib/entitlements';
import { catalog, moduleForReport, reportDef, runReport } from '../lib/reports/catalog';
import { quickReport, transactionHistory, transactionJournal, lookup, type QuickKind } from '../lib/reports/quick';
import { toCsv, toPdf, toXlsx, type Lang } from '../lib/reports/export';
import { COMBINABLE, combineReports, combineXlsx, companySnapshot, statementWriter } from '../lib/reports/tools';
import { customBuilderOptions } from '../lib/reports/custom';
import { deleteMailSettings, getMailSettings, saveMailSettings, sendCompanyMail, verifyMail } from '../lib/reports/mailer';
import { deliverSchedule, nextRunAt } from '../lib/reports/scheduler';
import { accountsOf } from '../lib/reports/ledger';
import { actualsForFiscalYear, fiscalStartMonth, fiscalMonthKey } from '../lib/reports/ops';
import type { LinkKind, ReportParams, ReportResult } from '../lib/reports/core';

export const reportsRouter = Router();

const company = async (req: Request) => (await resolveActiveCompany(req, { required: true }))!;
const actor = (req: Request) => ({ id: req.user!.id, name: (req.user as { name?: string }).name ?? '' });

async function canRead(req: Request, ctx: ActiveCompanyContext, module: FeatureModuleCode) {
  try {
    await assertModuleEntitlement(ctx.id, module, 'READ');
    await assertUserModuleAccess(req, ctx, module, 'READ');
    return true;
  } catch {
    return false;
  }
}
async function assertReportAccess(req: Request, ctx: ActiveCompanyContext, key: string) {
  const def = reportDef(key);
  if (!def) throw new HttpError(404, `Unknown report "${key}"`);
  const module = moduleForReport(def);
  await assertModuleEntitlement(ctx.id, module, 'READ');
  await assertUserModuleAccess(req, ctx, module, 'READ');
}

// ── shared schemas ──────────────────────────────────────────────────────────

const uuid = z.string().uuid();
const RANGES = ['all', 'today', 'yesterday', 'thisWeek', 'lastWeek', 'thisMonth', 'thisMonthToDate', 'lastMonth', 'thisQuarter', 'lastQuarter', 'thisYear', 'thisYearToDate', 'lastYear', 'last30', 'last90', 'custom'] as const;
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const paramsSchema = z
  .object({
    range: z.enum(RANGES).optional(),
    from: day.optional(),
    to: day.optional(),
    customerId: uuid.optional(),
    vendorId: uuid.optional(),
    productId: uuid.optional(),
    accountId: uuid.optional(),
    employeeId: uuid.optional(),
    warehouseId: uuid.optional(),
    budgetId: uuid.optional(),
    options: z.record(z.unknown()).optional(),
  })
  .strip();
const LINK_KINDS = ['account', 'customer', 'vendor', 'item', 'employee', 'entry', 'order', 'bill', 'po'] as const;
const specSchema = z.union([
  z.object({ key: z.string().min(1).max(80), params: paramsSchema.default({}), title: z.string().max(120).optional() }),
  z.object({ special: z.literal('quick'), kind: z.enum(['account', 'customer', 'vendor', 'item', 'employee']), id: uuid, params: paramsSchema.default({}) }),
  z.object({ special: z.enum(['history', 'journal']), kind: z.enum(LINK_KINDS), id: uuid }),
]);
type Spec = z.infer<typeof specSchema>;

const QUICK_MODULE: Record<string, FeatureModuleCode> = { account: 'accounting_finance', vendor: 'accounting_finance', customer: 'sales_commerce', item: 'sales_commerce', employee: 'payroll_hr' };
const LINK_MODULE: Record<string, FeatureModuleCode> = { entry: 'accounting_finance', bill: 'accounting_finance', po: 'accounting_finance', order: 'sales_commerce', warehouse: 'sales_commerce' };

async function runSpec(req: Request, ctx: ActiveCompanyContext, spec: Spec): Promise<ReportResult> {
  if ('key' in spec) {
    await assertReportAccess(req, ctx, spec.key);
    const r = await runReport(ctx.id, spec.key, spec.params as ReportParams);
    if (spec.title) r.title = spec.title;
    return r;
  }
  if (spec.special === 'quick') {
    const m = QUICK_MODULE[spec.kind];
    await assertModuleEntitlement(ctx.id, m, 'READ');
    await assertUserModuleAccess(req, ctx, m, 'READ');
    return quickReport(ctx.id, spec.kind as QuickKind, spec.id, spec.params as ReportParams);
  }
  const m = LINK_MODULE[spec.kind] ?? 'accounting_finance';
  await assertModuleEntitlement(ctx.id, m, 'READ');
  await assertUserModuleAccess(req, ctx, m, 'READ');
  return spec.special === 'history' ? transactionHistory(ctx.id, spec.kind as LinkKind, spec.id) : transactionJournal(ctx.id, spec.kind as LinkKind, spec.id);
}

const fileName = (s: string) => s.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').slice(0, 80) || 'report';
function sendFile(res: import('express').Response, buf: Buffer | string, name: string, format: 'pdf' | 'xlsx' | 'csv') {
  const types = { pdf: 'application/pdf', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', csv: 'text/csv; charset=utf-8' };
  res.setHeader('Content-Type', types[format]);
  res.setHeader('Content-Disposition', `attachment; filename="${fileName(name)}.${format}"`);
  res.send(buf);
}

// ── catalog & run ───────────────────────────────────────────────────────────

reportsRouter.get(
  '/catalog',
  ah(async (req, res) => {
    const ctx = await company(req);
    const cat = catalog();
    const access: Record<string, boolean> = {};
    for (const m of ['accounting_finance', 'sales_commerce', 'payroll_hr'] as FeatureModuleCode[]) access[m] = await canRead(req, ctx, m);
    res.json({
      ...cat,
      access,
      categories: cat.categories.map((c) => ({ ...c, allowed: access[c.module] !== false, reports: c.reports.map((r) => ({ ...r, allowed: access[r.module] !== false })) })),
    });
  }),
);

reportsRouter.post(
  '/run',
  ah(async (req, res) => {
    const ctx = await company(req);
    res.json(await runSpec(req, ctx, parse(specSchema, req.body)));
  }),
);

const exportSchema = z.object({ spec: specSchema, format: z.enum(['pdf', 'xlsx', 'csv']), lang: z.enum(['en', 'km']).default('en') });
reportsRouter.post(
  '/export',
  ah(async (req, res) => {
    const ctx = await company(req);
    const b = parse(exportSchema, req.body);
    const r = await runSpec(req, ctx, b.spec);
    const lang = b.lang as Lang;
    if (b.format === 'csv') return sendFile(res, toCsv(r, lang), r.title, 'csv');
    if (b.format === 'xlsx') return sendFile(res, await toXlsx([r], lang), r.title, 'xlsx');
    return sendFile(res, await toPdf([r], lang), r.title, 'pdf');
  }),
);

/** Process Multiple Reports: several reports into one PDF (a page set each) or one Excel workbook (a sheet each). */
reportsRouter.post(
  '/batch',
  ah(async (req, res) => {
    const ctx = await company(req);
    const b = parse(z.object({ items: z.array(specSchema).min(1).max(30), format: z.enum(['pdf', 'xlsx']), lang: z.enum(['en', 'km']).default('en') }), req.body);
    const results: ReportResult[] = [];
    for (const s of b.items) results.push(await runSpec(req, ctx, s));
    const name = `${results[0].companyName}-reports-${new Date().toISOString().slice(0, 10)}`;
    if (b.format === 'xlsx') return sendFile(res, await toXlsx(results, b.lang as Lang), name, 'xlsx');
    return sendFile(res, await toPdf(results, b.lang as Lang), name, 'pdf');
  }),
);

reportsRouter.get(
  '/lookup',
  ah(async (req, res) => {
    const ctx = await company(req);
    const kind = String(req.query.kind ?? '');
    const m = QUICK_MODULE[kind] ?? LINK_MODULE[kind];
    if (!m) throw new HttpError(400, 'Unknown record type');
    if (!(await canRead(req, ctx, m))) return res.json({ items: [] });
    res.json({ items: await lookup(ctx.id, kind, String(req.query.q ?? '').slice(0, 80)) });
  }),
);

reportsRouter.get(
  '/custom/options',
  ah(async (req, res) => {
    const ctx = await company(req);
    await assertUserModuleAccess(req, ctx, 'accounting_finance', 'READ');
    res.json(await customBuilderOptions(ctx.id));
  }),
);

reportsRouter.get(
  '/snapshot',
  ah(async (req, res) => {
    const ctx = await company(req);
    await assertModuleEntitlement(ctx.id, 'accounting_finance', 'READ');
    await assertUserModuleAccess(req, ctx, 'accounting_finance', 'READ');
    res.json(await companySnapshot(ctx.id));
  }),
);

// ── memorized reports ───────────────────────────────────────────────────────

const memSchema = z.object({ name: z.string().trim().min(1).max(120), groupName: z.string().trim().max(60).nullable().optional(), reportKey: z.string().min(1).max(80), params: paramsSchema.default({}) });

reportsRouter.get(
  '/memorized',
  ah(async (req, res) => {
    const ctx = await company(req);
    const items = await prisma.memorizedReport.findMany({ where: { companyId: ctx.id }, orderBy: [{ groupName: 'asc' }, { name: 'asc' }] });
    res.json({ items: items.map((m) => ({ ...m, title: reportDef(m.reportKey)?.title ?? m.reportKey, titleKm: reportDef(m.reportKey)?.titleKm ?? m.reportKey })) });
  }),
);
reportsRouter.post(
  '/memorized',
  ah(async (req, res) => {
    const ctx = await company(req);
    assertCompanyRole(req, ctx, 'MEMBER');
    const b = parse(memSchema, req.body);
    await assertReportAccess(req, ctx, b.reportKey);
    const a = actor(req);
    const m = await prisma.memorizedReport.create({ data: { companyId: ctx.id, name: b.name, groupName: b.groupName || null, reportKey: b.reportKey, params: b.params as object, createdById: a.id, createdByName: a.name } });
    res.status(201).json(m);
  }),
);
reportsRouter.patch(
  '/memorized/:id',
  ah(async (req, res) => {
    const ctx = await company(req);
    assertCompanyRole(req, ctx, 'MEMBER');
    const b = parse(memSchema.partial(), req.body);
    const cur = await prisma.memorizedReport.findFirst({ where: { id: req.params.id, companyId: ctx.id } });
    if (!cur) throw new HttpError(404, 'Memorized report not found');
    const m = await prisma.memorizedReport.update({ where: { id: cur.id }, data: { ...(b.name ? { name: b.name } : {}), ...(b.groupName !== undefined ? { groupName: b.groupName || null } : {}), ...(b.params ? { params: b.params as object } : {}) } });
    res.json(m);
  }),
);
reportsRouter.delete(
  '/memorized/:id',
  ah(async (req, res) => {
    const ctx = await company(req);
    const cur = await prisma.memorizedReport.findFirst({ where: { id: req.params.id, companyId: ctx.id } });
    if (!cur) throw new HttpError(404, 'Memorized report not found');
    if (cur.createdById !== req.user!.id) assertCompanyRole(req, ctx, 'ADMIN');
    await prisma.memorizedReport.delete({ where: { id: cur.id } });
    res.json({ ok: true });
  }),
);

// ── commented reports ───────────────────────────────────────────────────────

const commentsSchema = z.array(z.object({ id: z.string().max(40), row: z.number().int().min(-1), text: z.string().trim().min(1).max(1000), by: z.string().max(120).optional(), at: z.string().max(40).optional() })).max(500);

reportsRouter.get(
  '/commented',
  ah(async (req, res) => {
    const ctx = await company(req);
    const items = await prisma.commentedReport.findMany({ where: { companyId: ctx.id }, orderBy: { createdAt: 'desc' }, select: { id: true, name: true, reportKey: true, params: true, comments: true, createdByName: true, createdAt: true, updatedAt: true } });
    res.json({ items: items.map((x) => ({ ...x, commentCount: Array.isArray(x.comments) ? x.comments.length : 0, comments: undefined })) });
  }),
);
reportsRouter.get(
  '/commented/:id',
  ah(async (req, res) => {
    const ctx = await company(req);
    const x = await prisma.commentedReport.findFirst({ where: { id: req.params.id, companyId: ctx.id } });
    if (!x) throw new HttpError(404, 'Commented report not found');
    if (reportDef(x.reportKey)) await assertReportAccess(req, ctx, x.reportKey);
    res.json(x);
  }),
);
reportsRouter.post(
  '/commented',
  ah(async (req, res) => {
    const ctx = await company(req);
    assertCompanyRole(req, ctx, 'MEMBER');
    const b = parse(z.object({ name: z.string().trim().min(1).max(120), spec: specSchema, comments: commentsSchema.default([]) }), req.body);
    // The snapshot is made here from the books, not sent by the browser.
    const snapshot = await runSpec(req, ctx, b.spec);
    const a = actor(req);
    const x = await prisma.commentedReport.create({
      data: { companyId: ctx.id, name: b.name, reportKey: 'key' in b.spec ? b.spec.key : snapshot.key, params: ('params' in b.spec ? b.spec.params : {}) as object, snapshot: snapshot as unknown as object, comments: b.comments.map((c) => ({ ...c, by: c.by ?? a.name, at: c.at ?? new Date().toISOString() })), createdById: a.id, createdByName: a.name },
    });
    res.status(201).json({ id: x.id });
  }),
);
reportsRouter.patch(
  '/commented/:id',
  ah(async (req, res) => {
    const ctx = await company(req);
    assertCompanyRole(req, ctx, 'MEMBER');
    const b = parse(z.object({ name: z.string().trim().min(1).max(120).optional(), comments: commentsSchema.optional() }), req.body);
    const cur = await prisma.commentedReport.findFirst({ where: { id: req.params.id, companyId: ctx.id } });
    if (!cur) throw new HttpError(404, 'Commented report not found');
    const a = actor(req);
    await prisma.commentedReport.update({ where: { id: cur.id }, data: { ...(b.name ? { name: b.name } : {}), ...(b.comments ? { comments: b.comments.map((c) => ({ ...c, by: c.by ?? a.name, at: c.at ?? new Date().toISOString() })) } : {}) } });
    res.json({ ok: true });
  }),
);
reportsRouter.delete(
  '/commented/:id',
  ah(async (req, res) => {
    const ctx = await company(req);
    const cur = await prisma.commentedReport.findFirst({ where: { id: req.params.id, companyId: ctx.id } });
    if (!cur) throw new HttpError(404, 'Commented report not found');
    if (cur.createdById !== req.user!.id) assertCompanyRole(req, ctx, 'ADMIN');
    await prisma.commentedReport.delete({ where: { id: cur.id } });
    res.json({ ok: true });
  }),
);
reportsRouter.post(
  '/commented/:id/export',
  ah(async (req, res) => {
    const ctx = await company(req);
    const b = parse(z.object({ format: z.enum(['pdf', 'xlsx']), lang: z.enum(['en', 'km']).default('en') }), req.body);
    const x = await prisma.commentedReport.findFirst({ where: { id: req.params.id, companyId: ctx.id } });
    if (!x) throw new HttpError(404, 'Commented report not found');
    if (reportDef(x.reportKey)) await assertReportAccess(req, ctx, x.reportKey);
    const snap = x.snapshot as unknown as ReportResult;
    const comments = (Array.isArray(x.comments) ? x.comments : []) as Array<{ row: number; text: string; by?: string }>;
    const withNotes: ReportResult = {
      ...snap,
      title: x.name,
      notes: [...(snap.notes ?? []), ...comments.map((c, i) => `[${i + 1}] ${c.row >= 0 ? `Row “${String(Object.values(snap.rows[c.row]?.cells ?? {}).find((v) => typeof v === 'string' && v) ?? c.row + 1)}”: ` : ''}${c.text}${c.by ? ` — ${c.by}` : ''}`)],
    };
    const buf = b.format === 'xlsx' ? await toXlsx([withNotes], b.lang as Lang) : await toPdf([withNotes], b.lang as Lang);
    sendFile(res, buf, x.name, b.format);
  }),
);

// ── scheduled reports ───────────────────────────────────────────────────────

const scheduleSchema = z.object({
  name: z.string().trim().min(1).max(120),
  reports: z.array(z.object({ key: z.string().min(1).max(80), params: paramsSchema.default({}), title: z.string().max(120).optional() })).min(1).max(20),
  frequency: z.enum(['DAILY', 'WEEKLY', 'MONTHLY']),
  dayOfWeek: z.number().int().min(0).max(6).nullable().optional(),
  dayOfMonth: z.number().int().min(1).max(28).nullable().optional(),
  hour: z.number().int().min(0).max(23).default(8),
  format: z.enum(['PDF', 'EXCEL']).default('PDF'),
  recipients: z.array(z.string().trim().email()).max(20).default([]),
  inApp: z.boolean().default(true),
  active: z.boolean().default(true),
});

async function assertScheduleAccess(req: Request, ctx: ActiveCompanyContext, keys: string[]) {
  assertCompanyRole(req, ctx, 'MEMBER');
  await assertUserModuleAccess(req, ctx, 'accounting_finance', 'WRITE');
  for (const k of keys) await assertReportAccess(req, ctx, k);
}

reportsRouter.get(
  '/scheduled',
  ah(async (req, res) => {
    const ctx = await company(req);
    const items = await prisma.scheduledReport.findMany({ where: { companyId: ctx.id }, orderBy: { createdAt: 'desc' } });
    res.json({ items, mail: await getMailSettings(ctx.id) });
  }),
);
reportsRouter.post(
  '/scheduled',
  ah(async (req, res) => {
    const ctx = await company(req);
    const b = parse(scheduleSchema, req.body);
    await assertFeatureAllowed(ctx.id, 'scheduledReports');
    await assertScheduleAccess(req, ctx, b.reports.map((r) => r.key));
    if (b.recipients.length && !(await getMailSettings(ctx.id))) throw new HttpError(409, 'Set up the mail account first (Mail settings), or turn email off and use in-app only.');
    const a = actor(req);
    const s = await prisma.scheduledReport.create({ data: { companyId: ctx.id, ...b, reports: b.reports as object, recipients: b.recipients, nextRunAt: nextRunAt(b), createdById: a.id, createdByName: a.name } });
    await audit(req, 'report.schedule.create', 'scheduled_report', s.id, { name: s.name, recipients: b.recipients.length, frequency: b.frequency });
    res.status(201).json(s);
  }),
);
reportsRouter.patch(
  '/scheduled/:id',
  ah(async (req, res) => {
    const ctx = await company(req);
    const cur = await prisma.scheduledReport.findFirst({ where: { id: req.params.id, companyId: ctx.id } });
    if (!cur) throw new HttpError(404, 'Schedule not found');
    const b = parse(scheduleSchema.partial(), req.body);
    const keys = b.reports ? b.reports.map((r) => r.key) : ((cur.reports as Array<{ key: string }>) ?? []).map((r) => r.key);
    await assertScheduleAccess(req, ctx, keys);
    if (b.recipients?.length && !(await getMailSettings(ctx.id))) throw new HttpError(409, 'Set up the mail account first (Mail settings).');
    const timing = { frequency: b.frequency ?? cur.frequency, dayOfWeek: b.dayOfWeek !== undefined ? b.dayOfWeek : cur.dayOfWeek, dayOfMonth: b.dayOfMonth !== undefined ? b.dayOfMonth : cur.dayOfMonth, hour: b.hour ?? cur.hour };
    const s = await prisma.scheduledReport.update({
      where: { id: cur.id },
      data: { ...b, ...(b.reports ? { reports: b.reports as object } : {}), ...(b.recipients ? { recipients: b.recipients } : {}), nextRunAt: nextRunAt(timing) },
    });
    await audit(req, 'report.schedule.update', 'scheduled_report', s.id, { name: s.name });
    res.json(s);
  }),
);
reportsRouter.delete(
  '/scheduled/:id',
  ah(async (req, res) => {
    const ctx = await company(req);
    const cur = await prisma.scheduledReport.findFirst({ where: { id: req.params.id, companyId: ctx.id } });
    if (!cur) throw new HttpError(404, 'Schedule not found');
    if (cur.createdById !== req.user!.id) assertCompanyRole(req, ctx, 'ADMIN');
    await prisma.scheduledReport.delete({ where: { id: cur.id } });
    await audit(req, 'report.schedule.delete', 'scheduled_report', cur.id, { name: cur.name });
    res.json({ ok: true });
  }),
);
reportsRouter.post(
  '/scheduled/:id/send-now',
  ah(async (req, res) => {
    const ctx = await company(req);
    const cur = await prisma.scheduledReport.findFirst({ where: { id: req.params.id, companyId: ctx.id } });
    if (!cur) throw new HttpError(404, 'Schedule not found');
    await assertFeatureAllowed(ctx.id, 'scheduledReports');
    await assertScheduleAccess(req, ctx, ((cur.reports as Array<{ key: string }>) ?? []).map((r) => r.key));
    const r = await deliverSchedule(cur.id, { manual: true });
    if (!r.ok) throw new HttpError(502, r.error ?? 'Sending failed');
    res.json({ ok: true });
  }),
);

// ── mail settings ───────────────────────────────────────────────────────────

const mailSchema = z.object({
  host: z.string().trim().min(3).max(120),
  port: z.number().int().min(1).max(65535),
  secure: z.boolean(),
  username: z.string().trim().min(1).max(160),
  password: z.string().min(1).max(200).optional(),
  fromName: z.string().trim().max(120).nullable().optional(),
  fromEmail: z.string().trim().email(),
});
reportsRouter.get(
  '/mail-settings',
  ah(async (req, res) => {
    const ctx = await company(req);
    res.json({ settings: await getMailSettings(ctx.id) });
  }),
);
reportsRouter.put(
  '/mail-settings',
  ah(async (req, res) => {
    const ctx = await company(req);
    assertCompanyRole(req, ctx, 'ADMIN');
    const b = parse(mailSchema, req.body);
    const s = await saveMailSettings(ctx.id, req.user!.id, b);
    await audit(req, 'report.mail_settings.save', 'company', ctx.id, { host: b.host, username: b.username, passwordChanged: !!b.password });
    res.json({ settings: s });
  }),
);
reportsRouter.delete(
  '/mail-settings',
  ah(async (req, res) => {
    const ctx = await company(req);
    assertCompanyRole(req, ctx, 'ADMIN');
    await deleteMailSettings(ctx.id);
    await audit(req, 'report.mail_settings.delete', 'company', ctx.id);
    res.json({ ok: true });
  }),
);
reportsRouter.post(
  '/mail-settings/test',
  ah(async (req, res) => {
    const ctx = await company(req);
    assertCompanyRole(req, ctx, 'ADMIN');
    const b = parse(z.object({ to: z.string().trim().email() }), req.body);
    try {
      await verifyMail(ctx.id);
      await sendCompanyMail(ctx.id, { to: [b.to], subject: 'AutoBooks test email', text: 'Your AutoBooks mail account works. Scheduled reports will be sent from this address.' });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw new HttpError(502, `The mail server refused: ${(err as Error).message}`);
    }
    res.json({ ok: true });
  }),
);

// ── Statement Writer & Combine Reports ──────────────────────────────────────

reportsRouter.post(
  '/statement-writer',
  ah(async (req, res) => {
    const ctx = await company(req);
    await assertModuleEntitlement(ctx.id, 'accounting_finance', 'READ');
    await assertUserModuleAccess(req, ctx, 'accounting_finance', 'READ');
    await assertFeatureAllowed(ctx.id, 'customReports');
    const b = parse(
      z.object({
        from: day,
        asOf: day,
        statements: z.array(z.enum(['balance-sheet', 'pnl', 'cash-flows', 'trial-balance'])).min(1),
        compare: z.boolean().default(true),
        preparedBy: z.string().max(120).optional(),
        notes: z.string().max(20000).optional(),
        lang: z.enum(['en', 'km']).default('en'),
      }),
      req.body,
    );
    const buf = await statementWriter(ctx.id, { ...b, lang: b.lang as Lang });
    sendFile(res, buf, `${ctx.displayName || ctx.name}-financial-statements-${b.asOf}`, 'xlsx');
  }),
);

/** Companies the user can combine: active memberships with Accounting access. */
reportsRouter.get(
  '/combine/companies',
  ah(async (req, res) => {
    const ctx = await company(req);
    const members = await prisma.companyMember.findMany({ where: { userId: req.user!.id, status: 'ACTIVE', company: { status: 'ACTIVE' } }, select: { company: { select: { id: true, name: true, displayName: true, baseCurrency: true } } } });
    const items = [];
    for (const m of members) {
      const other = { ...ctx, id: m.company.id, isPlatformAdminOverride: false };
      if (await canRead(req, other, 'accounting_finance')) items.push({ ...m.company, current: m.company.id === ctx.id });
    }
    res.json({ items, reports: COMBINABLE.map((k) => ({ key: k, title: reportDef(k)?.title ?? k, titleKm: reportDef(k)?.titleKm ?? k })) });
  }),
);
const combineSchema = z.object({ companyIds: z.array(uuid).min(2).max(10), params: paramsSchema.default({}), lang: z.enum(['en', 'km']).default('en') });
async function assertCombineAccess(req: Request, ctx: ActiveCompanyContext, ids: string[], keys: string[]) {
  for (const id of ids) {
    const m = await prisma.companyMember.findUnique({ where: { companyId_userId: { companyId: id, userId: req.user!.id } }, select: { status: true } });
    if (!m || m.status !== 'ACTIVE') throw new HttpError(403, 'You are not a member of one of the selected companies');
    const other = { ...ctx, id, isPlatformAdminOverride: false };
    for (const k of keys) {
      const def = reportDef(k);
      if (!def) throw new HttpError(404, 'Unknown report');
      const mod = moduleForReport(def);
      await assertModuleEntitlement(id, mod, 'READ');
      await assertUserModuleAccess(req, other, mod, 'READ');
    }
  }
}
reportsRouter.post(
  '/combine',
  ah(async (req, res) => {
    const ctx = await company(req);
    const b = parse(combineSchema.extend({ reportKey: z.string() }), req.body);
    await assertFeatureAllowed(ctx.id, 'customReports');
    await assertCombineAccess(req, ctx, b.companyIds, [b.reportKey]);
    res.json(await combineReports(b.companyIds, b.reportKey, b.params as ReportParams));
  }),
);
reportsRouter.post(
  '/combine/export',
  ah(async (req, res) => {
    const ctx = await company(req);
    const b = parse(combineSchema.extend({ reportKeys: z.array(z.string()).min(1).max(10) }), req.body);
    await assertFeatureAllowed(ctx.id, 'customReports');
    await assertCombineAccess(req, ctx, b.companyIds, b.reportKeys);
    sendFile(res, await combineXlsx(b.companyIds, b.reportKeys, b.params as ReportParams, b.lang as Lang), `combined-reports-${new Date().toISOString().slice(0, 10)}`, 'xlsx');
  }),
);

// ── budgets & forecasts ─────────────────────────────────────────────────────

reportsRouter.get(
  '/budgets',
  ah(async (req, res) => {
    const ctx = await company(req);
    await assertUserModuleAccess(req, ctx, 'accounting_finance', 'READ');
    const items = await prisma.budget.findMany({ where: { companyId: ctx.id }, orderBy: [{ fiscalYear: 'desc' }, { kind: 'asc' }, { name: 'asc' }], include: { _count: { select: { lines: true } } } });
    res.json({ items, fiscalStartMonth: (await fiscalStartMonth(ctx.id)) + 1 });
  }),
);
reportsRouter.get(
  '/budgets/:id',
  ah(async (req, res) => {
    const ctx = await company(req);
    await assertUserModuleAccess(req, ctx, 'accounting_finance', 'READ');
    const b = await prisma.budget.findFirst({ where: { id: req.params.id, companyId: ctx.id }, include: { lines: true } });
    if (!b) throw new HttpError(404, 'Budget not found');
    const start = await fiscalStartMonth(ctx.id);
    const accounts = (await accountsOf(ctx.id)).filter((a) => a.accountType === 'REVENUE' || a.accountType === 'EXPENSE').filter((a) => a.isActive || b.lines.some((l) => l.accountId === a.id));
    res.json({ budget: b, months: Array.from({ length: 12 }, (_, i) => fiscalMonthKey(b.fiscalYear, start, i)), accounts: accounts.map((a) => ({ id: a.id, code: a.code, name: a.name, nameKm: a.nameKm, accountType: a.accountType, subType: a.subType })) });
  }),
);
reportsRouter.post(
  '/budgets',
  ah(async (req, res) => {
    const ctx = await company(req);
    await assertUserModuleAccess(req, ctx, 'accounting_finance', 'WRITE');
    const b = parse(
      z.object({
        name: z.string().trim().min(1).max(80),
        fiscalYear: z.number().int().min(2000).max(2100),
        kind: z.enum(['BUDGET', 'FORECAST']).default('BUDGET'),
        notes: z.string().max(1000).optional(),
        start: z.enum(['blank', 'actuals', 'budget']).default('blank'),
        sourceYear: z.number().int().min(2000).max(2100).optional(),
        sourceBudgetId: uuid.optional(),
        adjustPct: z.number().min(-100).max(1000).default(0),
      }),
      req.body,
    );
    const dup = await prisma.budget.findFirst({ where: { companyId: ctx.id, kind: b.kind, fiscalYear: b.fiscalYear, name: b.name } });
    if (dup) throw new HttpError(409, 'A budget with this name already exists for that year');
    let seed: Record<string, number[]> = {};
    if (b.start === 'actuals') seed = await actualsForFiscalYear(ctx.id, b.sourceYear ?? b.fiscalYear - 1);
    if (b.start === 'budget' && b.sourceBudgetId) {
      const src = await prisma.budget.findFirst({ where: { id: b.sourceBudgetId, companyId: ctx.id }, include: { lines: true } });
      for (const l of src?.lines ?? []) seed[l.accountId] = (Array.isArray(l.amounts) ? l.amounts : []).map((v) => Number(v) || 0);
    }
    const f = 1 + b.adjustPct / 100;
    const a = actor(req);
    const created = await prisma.budget.create({
      data: {
        companyId: ctx.id,
        name: b.name,
        fiscalYear: b.fiscalYear,
        kind: b.kind,
        notes: b.notes ?? null,
        createdByName: a.name,
        lines: { create: Object.entries(seed).map(([accountId, arr]) => ({ accountId, amounts: Array.from({ length: 12 }, (_, i) => Math.round((arr[i] ?? 0) * f * 100) / 100) })) },
      },
    });
    await audit(req, 'report.budget.create', 'budget', created.id, { name: b.name, fiscalYear: b.fiscalYear, kind: b.kind, start: b.start });
    res.status(201).json(created);
  }),
);
reportsRouter.patch(
  '/budgets/:id',
  ah(async (req, res) => {
    const ctx = await company(req);
    await assertUserModuleAccess(req, ctx, 'accounting_finance', 'WRITE');
    const cur = await prisma.budget.findFirst({ where: { id: req.params.id, companyId: ctx.id } });
    if (!cur) throw new HttpError(404, 'Budget not found');
    const b = parse(z.object({ name: z.string().trim().min(1).max(80).optional(), notes: z.string().max(1000).nullable().optional() }), req.body);
    res.json(await prisma.budget.update({ where: { id: cur.id }, data: b }));
  }),
);
reportsRouter.put(
  '/budgets/:id/lines',
  ah(async (req, res) => {
    const ctx = await company(req);
    await assertUserModuleAccess(req, ctx, 'accounting_finance', 'WRITE');
    const cur = await prisma.budget.findFirst({ where: { id: req.params.id, companyId: ctx.id } });
    if (!cur) throw new HttpError(404, 'Budget not found');
    const b = parse(z.object({ lines: z.array(z.object({ accountId: uuid, amounts: z.array(z.number().finite()).length(12) })).max(2000) }), req.body);
    const valid = new Set((await prisma.chartOfAccount.findMany({ where: { companyId: ctx.id, id: { in: b.lines.map((l) => l.accountId) } }, select: { id: true } })).map((x) => x.id));
    const lines = b.lines.filter((l) => valid.has(l.accountId));
    await prisma.$transaction([
      prisma.budgetLine.deleteMany({ where: { budgetId: cur.id } }),
      prisma.budgetLine.createMany({ data: lines.filter((l) => l.amounts.some((v) => v !== 0)).map((l) => ({ budgetId: cur.id, accountId: l.accountId, amounts: l.amounts.map((v) => Math.round(v * 100) / 100) })) }),
      prisma.budget.update({ where: { id: cur.id }, data: { updatedAt: new Date() } }),
    ]);
    await audit(req, 'report.budget.save', 'budget', cur.id, { lines: lines.length });
    res.json({ ok: true });
  }),
);
reportsRouter.delete(
  '/budgets/:id',
  ah(async (req, res) => {
    const ctx = await company(req);
    await assertUserModuleAccess(req, ctx, 'accounting_finance', 'WRITE');
    const cur = await prisma.budget.findFirst({ where: { id: req.params.id, companyId: ctx.id } });
    if (!cur) throw new HttpError(404, 'Budget not found');
    await prisma.budget.delete({ where: { id: cur.id } });
    await audit(req, 'report.budget.delete', 'budget', cur.id, { name: cur.name });
    res.json({ ok: true });
  }),
);
