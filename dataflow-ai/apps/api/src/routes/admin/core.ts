import { Router } from 'express';
import { z } from 'zod';
import argon2 from 'argon2';
import type { Prisma } from '@dataflow/database';
import { registerSchema, ETL_STAGES, STAGE_LABELS } from '@dataflow/shared';
import { config } from '../../config';
import { prisma, businessPool, ah, parse, HttpError, audit, paging, getQueue, getRedis, notFound } from '../../lib/core';

export const adminCoreRouter = Router();

async function health() {
  const t0 = Date.now();
  let db: { ok: boolean; latencyMs: number | null; version?: string; error?: string };
  try {
    const r = await businessPool.query('SELECT version() AS v');
    db = { ok: true, latencyMs: Date.now() - t0, version: String(r.rows[0].v).split(' on ')[0] };
  } catch (e) {
    db = { ok: false, latencyMs: null, error: (e as Error).message };
  }
  const t1 = Date.now();
  let redis: { ok: boolean; latencyMs: number | null; error?: string };
  let workers: unknown[] = [];
  let queue: Record<string, number> | null = null;
  try {
    const r = getRedis();
    await r.ping();
    redis = { ok: true, latencyMs: Date.now() - t1 };
    const keys = await r.keys('dataflow:worker:*');
    const vals = keys.length ? await r.mget(keys) : [];
    workers = vals.filter(Boolean).map((v) => JSON.parse(v!));
    queue = await getQueue().getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed', 'paused', 'prioritized');
  } catch (e) {
    redis = { ok: false, latencyMs: null, error: (e as Error).message };
  }
  return { db, redis, workers, queue, checkedAt: new Date().toISOString() };
}

adminCoreRouter.get('/health', ah(async (_req, res) => res.json(await health())));

adminCoreRouter.get(
  '/overview',
  ah(async (_req, res) => {
    const since = new Date(Date.now() - 24 * 3600 * 1000);
    const [h, usersTotal, usersActive, admins, recentUsers, datasetsByStatus, dashboardsByStatus, jobs24, rows, hourly, recentErrors, failedJobs, audits, templates, rejected24, companiesByStatus, companiesNew7d, companyUsage, activeMemberships] = await Promise.all([
      health(),
      prisma.user.count(),
      prisma.user.count({ where: { isActive: true } }),
      prisma.user.count({ where: { role: { name: 'ADMIN' } } }),
      prisma.user.count({ where: { createdAt: { gte: new Date(Date.now() - 7 * 86400000) } } }),
      prisma.dataset.groupBy({ by: ['status'], _count: true }),
      prisma.dashboard.groupBy({ by: ['status'], _count: true }),
      prisma.etlJob.groupBy({ by: ['status'], where: { createdAt: { gte: since } }, _count: true }),
      prisma.etlJob.aggregate({ where: { status: 'SUCCEEDED' }, _sum: { rowsLoaded: true, rowsRejected: true } }),
      businessPool.query(
        `SELECT to_char(date_trunc('hour', created_at), 'YYYY-MM-DD"T"HH24:00') AS hour, COUNT(*)::int AS jobs,
                COUNT(*) FILTER (WHERE status='FAILED')::int AS failed, COALESCE(SUM(rows_loaded),0)::int AS rows,
                AVG(EXTRACT(EPOCH FROM (finished_at - started_at)))::float AS avg_s
         FROM app.etl_jobs WHERE created_at >= now() - interval '24 hours' GROUP BY 1 ORDER BY 1`,
      ),
      prisma.etlJobLog.findMany({ where: { level: 'error' }, orderBy: { createdAt: 'desc' }, take: 8, include: { job: { select: { id: true, dataset: { select: { name: true } } } } } }),
      prisma.etlJob.findMany({
        where: { status: 'FAILED' },
        orderBy: { createdAt: 'desc' },
        take: 8,
        include: { dataset: { select: { id: true, name: true, file: { select: { originalName: true } } } }, owner: { select: { name: true, email: true } } },
      }),
      prisma.auditLog.findMany({ orderBy: { createdAt: 'desc' }, take: 8, include: { actor: { select: { name: true, email: true } } } }),
      prisma.dashboard.groupBy({ by: ['templateId'], _count: true }),
      prisma.rejectedRecord.count({ where: { createdAt: { gte: since } } }),
      prisma.company.groupBy({ by: ['status'], _count: true }),
      prisma.company.count({ where: { createdAt: { gte: new Date(Date.now() - 7 * 86400000) } } }),
      businessPool.query(
        `SELECT c.id, c.name, c.status, c.industry, c.country, c.created_at,
                (SELECT COUNT(*)::int FROM app.company_members m WHERE m.company_id = c.id AND m.status = 'ACTIVE') AS members,
                (SELECT COUNT(*)::int FROM app.datasets d WHERE d.company_id = c.id) AS datasets,
                (SELECT COUNT(*)::int FROM app.dashboards db WHERE db.company_id = c.id) AS dashboards,
                (SELECT COUNT(*)::int FROM app.etl_jobs j WHERE j.company_id = c.id) AS etl_jobs,
                (SELECT COALESCE(SUM(f.size_bytes), 0)::bigint FROM app.uploaded_files f WHERE f.company_id = c.id AND f.status <> 'DELETED') AS storage_bytes
         FROM app.companies c
         ORDER BY datasets DESC, c.created_at DESC
         LIMIT 20`,
      ),
      prisma.companyMember.count({ where: { status: 'ACTIVE' } }),
    ]);
    const tpl = await prisma.dashboardTemplate.findMany({ select: { id: true, name: true, key: true } });
    const companyCounts = Object.fromEntries(companiesByStatus.map((c) => [c.status, c._count]));
    const companiesTotal = companiesByStatus.reduce((sum, c) => sum + c._count, 0);
    res.json({
      health: h,
      users: { total: usersTotal, active: usersActive, inactive: usersTotal - usersActive, admins, newLast7d: recentUsers },
      companies: {
        total: companiesTotal,
        active: companyCounts.ACTIVE ?? 0,
        suspended: companyCounts.SUSPENDED ?? 0,
        archived: companyCounts.ARCHIVED ?? 0,
        newLast7d: companiesNew7d,
        activeMemberships,
        usage: companyUsage.rows.map((r) => ({ ...r, storage_bytes: Number(r.storage_bytes ?? 0) })),
      },
      datasets: Object.fromEntries(datasetsByStatus.map((d) => [d.status, d._count])),
      dashboards: Object.fromEntries(dashboardsByStatus.map((d) => [d.status, d._count])),
      jobs24h: Object.fromEntries(jobs24.map((j) => [j.status, j._count])),
      rowsLoadedTotal: rows._sum.rowsLoaded ?? 0,
      rowsRejectedTotal: rows._sum.rowsRejected ?? 0,
      rejectedRows24h: rejected24,
      hourly: hourly.rows,
      recentErrors,
      failedJobs,
      recentAudit: audits,
      templateUsage: templates
        .map((t) => ({ templateId: t.templateId, count: t._count, name: tpl.find((x) => x.id === t.templateId)?.name ?? 'Custom / none' }))
        .sort((a, b) => b.count - a.count),
    });
  }),
);

// ───────── Companies (platform administration) ─────────

adminCoreRouter.get(
  '/companies',
  ah(async (req, res) => {
    const { skip, take, page, pageSize } = paging(req.query);
    const q = parse(z.object({ q: z.string().max(200).optional(), status: z.enum(['ACTIVE', 'SUSPENDED', 'ARCHIVED']).optional() }), req.query);
    const where: Prisma.CompanyWhereInput = {
      ...(q.q ? { OR: [{ name: { contains: q.q, mode: 'insensitive' } }, { industry: { contains: q.q, mode: 'insensitive' } }, { country: { contains: q.q, mode: 'insensitive' } }] } : {}),
      ...(q.status ? { status: q.status } : {}),
    };
    const [items, total] = await Promise.all([
      prisma.company.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        select: {
          id: true,
          name: true,
          displayName: true,
          slug: true,
          industry: true,
          country: true,
          baseCurrency: true,
          status: true,
          createdAt: true,
          createdBy: { select: { id: true, name: true, email: true } },
          _count: { select: { members: { where: { status: 'ACTIVE' } }, datasets: true, dashboards: true, etlJobs: true, uploadedFiles: true } },
        },
      }),
      prisma.company.count({ where }),
    ]);
    res.json({ items, total, page, pageSize });
  }),
);

adminCoreRouter.patch(
  '/companies/:id',
  ah(async (req, res) => {
    const body = parse(z.object({ status: z.enum(['ACTIVE', 'SUSPENDED', 'ARCHIVED']) }), req.body);
    const existing = await prisma.company.findUnique({ where: { id: req.params.id } });
    if (!existing) throw notFound('Company');
    const updated = await prisma.company.update({
      where: { id: existing.id },
      data: { status: body.status, deletedAt: body.status === 'ARCHIVED' ? new Date() : null },
      select: { id: true, name: true, status: true },
    });
    await audit(req, 'admin.company_status', 'company', existing.id, { companyId: existing.id, before: existing.status, after: body.status });
    res.json({ company: updated });
  }),
);

// ───────── Users ─────────

adminCoreRouter.get(
  '/users',
  ah(async (req, res) => {
    const { skip, take, page, pageSize } = paging(req.query);
    const q = parse(z.object({ q: z.string().max(200).optional(), role: z.enum(['USER', 'ADMIN']).optional(), status: z.enum(['active', 'inactive']).optional() }), req.query);
    const where: Prisma.UserWhereInput = {
      ...(q.q ? { OR: [{ email: { contains: q.q, mode: 'insensitive' } }, { name: { contains: q.q, mode: 'insensitive' } }] } : {}),
      ...(q.role ? { role: { name: q.role } } : {}),
      ...(q.status ? { isActive: q.status === 'active' } : {}),
    };
    const [items, total, roleCounts] = await Promise.all([
      prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        select: {
          id: true,
          email: true,
          name: true,
          title: true,
          isActive: true,
          lastLoginAt: true,
          createdAt: true,
          role: { select: { name: true } },
          _count: { select: { datasets: true, dashboards: true, uploadedFiles: true, sessions: true } },
        },
      }),
      prisma.user.count({ where }),
      prisma.user.groupBy({ by: ['roleId', 'isActive'], _count: true }),
    ]);
    const roles = await prisma.role.findMany();
    res.json({
      items,
      total,
      page,
      pageSize,
      summary: roleCounts.map((r) => ({ role: roles.find((x) => x.id === r.roleId)?.name, isActive: r.isActive, count: r._count })),
    });
  }),
);

adminCoreRouter.post(
  '/users',
  ah(async (req, res) => {
    const body = parse(registerSchema.extend({ role: z.enum(['USER', 'ADMIN']).default('USER'), title: z.string().max(120).optional() }), req.body);
    if (await prisma.user.findUnique({ where: { email: body.email } })) throw new HttpError(409, 'Email already in use');
    const role = await prisma.role.findUniqueOrThrow({ where: { name: body.role } });
    const user = await prisma.user.create({
      data: { email: body.email, name: body.name, title: body.title, roleId: role.id, passwordHash: await argon2.hash(body.password, { type: argon2.argon2id }) },
      select: { id: true, email: true, name: true },
    });
    await audit(req, 'user.create', 'user', user.id, { role: body.role });
    res.status(201).json({ user });
  }),
);

adminCoreRouter.patch(
  '/users/:id',
  ah(async (req, res) => {
    const body = parse(z.object({ role: z.enum(['USER', 'ADMIN']).optional(), isActive: z.boolean().optional(), name: z.string().min(2).max(120).optional(), title: z.string().max(120).nullable().optional() }), req.body);
    const user = await prisma.user.findUnique({ where: { id: req.params.id }, include: { role: true } });
    if (!user) throw notFound('User');
    if (user.id === req.user!.id && (body.isActive === false || body.role === 'USER')) throw new HttpError(400, 'You cannot deactivate or demote your own account');
    if (user.role.name === 'ADMIN' && (body.isActive === false || body.role === 'USER')) {
      const others = await prisma.user.count({ where: { role: { name: 'ADMIN' }, isActive: true, id: { not: user.id } } });
      if (others === 0) throw new HttpError(400, 'At least one active administrator is required');
    }
    const role = body.role ? await prisma.role.findUniqueOrThrow({ where: { name: body.role } }) : null;
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: { ...(role ? { roleId: role.id } : {}), ...(body.isActive !== undefined ? { isActive: body.isActive } : {}), ...(body.name ? { name: body.name } : {}), ...(body.title !== undefined ? { title: body.title } : {}) },
      select: { id: true, email: true, name: true, isActive: true, role: { select: { name: true } } },
    });
    if (body.isActive === false || body.role) await prisma.session.deleteMany({ where: { userId: user.id } }); // force re-login with new privileges
    await audit(req, 'user.update', 'user', user.id, { before: { role: user.role.name, isActive: user.isActive }, after: { role: updated.role.name, isActive: updated.isActive } });
    res.json({ user: updated });
  }),
);

adminCoreRouter.get(
  '/users/:id/audit',
  ah(async (req, res) => {
    const items = await prisma.auditLog.findMany({ where: { OR: [{ entityId: req.params.id }, { actorId: req.params.id }] }, orderBy: { createdAt: 'desc' }, take: 50, include: { actor: { select: { name: true } } } });
    res.json({ items });
  }),
);

// ───────── Pipeline monitor ─────────

adminCoreRouter.get(
  '/pipeline',
  ah(async (_req, res) => {
    const def = await prisma.pipelineDefinition.findUnique({ where: { key: 'excel_to_postgres' } });
    const stats = await businessPool.query(
      `SELECT s.stage, s.status, COUNT(*)::int AS n,
              AVG(EXTRACT(EPOCH FROM (s.finished_at - s.started_at)) * 1000)::float AS avg_ms,
              SUM(COALESCE(s.rows_out,0))::bigint AS rows_out
       FROM app.etl_job_steps s JOIN app.etl_jobs j ON j.id = s.job_id
       WHERE j.created_at >= now() - interval '30 days'
       GROUP BY 1,2`,
    );
    const stages = ETL_STAGES.map((stage, i) => {
      const rows = stats.rows.filter((r) => r.stage === stage);
      const by = Object.fromEntries(rows.map((r) => [r.status, r.n]));
      const ok = rows.find((r) => r.status === 'SUCCEEDED');
      return { stage, label: STAGE_LABELS[stage], position: i, counts: by, avgMs: ok?.avg_ms ?? null, rowsOut: Number(ok?.rows_out ?? 0) };
    });
    const [queue, rejected] = await Promise.all([
      getQueue().getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed').catch(() => null),
      prisma.rejectedRecord.groupBy({ by: ['stage'], _count: true }),
    ]);
    res.json({ definition: def, stages, queue, rejectedByStage: rejected });
  }),
);

// ───────── Settings ─────────

const SETTING_SCHEMAS: Record<string, z.ZodTypeAny> = {
  'company.name': z.string().trim().min(1).max(80),
  'uploads.max_file_mb': z.number().int().min(1).max(config.maxUploadMbHard),
  'auth.allow_registration': z.boolean(),
  'etl.max_attempts': z.number().int().min(1).max(5),
  'etl.quarantine_retention_days': z.number().int().min(1).max(3650),
  'dashboards.auto_publish': z.boolean(),
  'billing.khr_per_usd': z.number().int().min(1000).max(10000),
  'privacy.ai_outside_cambodia': z.boolean(),
};

adminCoreRouter.get(
  '/settings',
  ah(async (_req, res) => {
    const items = await prisma.systemSetting.findMany({ orderBy: { key: 'asc' } });
    res.json({
      items,
      environment: {
        nodeEnv: config.env,
        maxUploadMbHardLimit: config.maxUploadMbHard,
        maxSheetRows: config.maxSheetRows,
        queueName: config.queueName,
        sessionTtlHours: config.sessionTtlHours,
        cookieSecure: config.cookieSecure,
        allowedOrigins: config.webOrigins,
        aiProvider: config.aiProvider,
        migrationSandboxConfigured: config.migrationSandboxConfigured,
        readerRoleConfigured: Boolean(process.env.READER_DATABASE_URL),
      },
      note: 'Secrets (database passwords, connection strings) are never returned by this API.',
    });
  }),
);

adminCoreRouter.patch(
  '/settings/:key',
  ah(async (req, res) => {
    const schema = SETTING_SCHEMAS[req.params.key];
    if (!schema) throw new HttpError(400, 'Setting is not editable');
    const value = schema.parse((req.body as { value?: unknown })?.value);
    const before = await prisma.systemSetting.findUnique({ where: { key: req.params.key } });
    const s = await prisma.systemSetting.upsert({
      where: { key: req.params.key },
      update: { value: value as Prisma.InputJsonValue, updatedById: req.user!.id },
      create: { key: req.params.key, value: value as Prisma.InputJsonValue, updatedById: req.user!.id },
    });
    await audit(req, 'setting.update', 'system_setting', req.params.key, { before: before?.value, after: value });
    res.json({ setting: s });
  }),
);

// ───────── Logs ─────────

adminCoreRouter.get(
  '/logs',
  ah(async (req, res) => {
    const { skip, take, page, pageSize } = paging(req.query, 200);
    const q = parse(z.object({ source: z.enum(['etl', 'audit']).default('etl'), level: z.enum(['debug', 'info', 'warn', 'error']).optional(), q: z.string().max(200).optional(), jobId: z.string().uuid().optional() }), req.query);
    if (q.source === 'audit') {
      const where: Prisma.AuditLogWhereInput = q.q ? { OR: [{ action: { contains: q.q, mode: 'insensitive' } }, { entityType: { contains: q.q, mode: 'insensitive' } }] } : {};
      const [items, total] = await Promise.all([
        prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take, include: { actor: { select: { name: true, email: true } } } }),
        prisma.auditLog.count({ where }),
      ]);
      return res.json({ items, total, page, pageSize });
    }
    const where: Prisma.EtlJobLogWhereInput = {
      ...(q.level ? { level: q.level } : {}),
      ...(q.jobId ? { jobId: q.jobId } : {}),
      ...(q.q ? { message: { contains: q.q, mode: 'insensitive' } } : {}),
    };
    const [items, total, levels] = await Promise.all([
      prisma.etlJobLog.findMany({ where, orderBy: { id: 'desc' }, skip, take, include: { job: { select: { id: true, dataset: { select: { name: true } } } } } }),
      prisma.etlJobLog.count({ where }),
      prisma.etlJobLog.groupBy({ by: ['level'], _count: true }),
    ]);
    res.json({ items, total, page, pageSize, levels });
  }),
);
