import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@dataflow/database';
import { prisma, businessPool, readerPool, ah, parse, HttpError, audit, paging, notFound } from '../../lib/core';
import { introspect, diffSnapshots, parseMigration, SALES_FIELD_DEPENDENCIES, ALLOWED_SCHEMAS, type SchemaTable } from '../../lib/schema';
import { lineDiff } from '../../lib/diff';
import { config } from '../../config';

export const adminSchemaRouter = Router();

adminSchemaRouter.get(
  '/schema',
  ah(async (req, res) => {
    const schemas = String(req.query.schemas ?? 'sales,ds')
      .split(',')
      .filter((s) => ALLOWED_SCHEMAS.includes(s));
    const r = await introspect(businessPool, schemas.length ? schemas : ['sales']);
    const models = {
      normalized3nf: ['sales.region', 'sales.state', 'sales.city', 'sales.retailer', 'sales.beverage_brand', 'sales.sale'],
      staging: ['sales.stage_sales', 'ds.stage_rows'],
      reporting: ['sales.v_sale_detail', 'sales.monthly_sales_agg', 'sales.v_monthly_sales'],
      generic: ['ds.dataset_rows'],
    };
    res.json({ ...r, models, readOnly: true, note: 'Schema changes are preview-only in this release. Use Schema Migration Simulation to analyze proposed DDL.' });
  }),
);

// ───────── Snapshots ─────────

adminSchemaRouter.get(
  '/schema/snapshots',
  ah(async (_req, res) => {
    const items = await prisma.schemaSnapshot.findMany({ orderBy: { createdAt: 'desc' }, select: { id: true, label: true, schemas: true, createdAt: true, createdById: true } });
    res.json({ items });
  }),
);

adminSchemaRouter.post(
  '/schema/snapshots',
  ah(async (req, res) => {
    const body = parse(z.object({ label: z.string().min(1).max(120), schemas: z.array(z.enum(['sales', 'ds', 'app'])).default(['sales', 'ds']) }), req.body);
    const snap = await introspect(businessPool, body.schemas, false);
    const s = await prisma.schemaSnapshot.create({ data: { label: body.label, schemas: body.schemas, snapshot: snap as unknown as Prisma.InputJsonValue, createdById: req.user!.id } });
    await audit(req, 'schema.snapshot', 'schema_snapshot', s.id, { label: body.label });
    res.status(201).json({ snapshot: { id: s.id, label: s.label, createdAt: s.createdAt } });
  }),
);

adminSchemaRouter.get(
  '/schema/snapshots/compare',
  ah(async (req, res) => {
    const q = parse(z.object({ a: z.string().uuid(), b: z.string().uuid().or(z.literal('live')) }), req.query);
    const a = await prisma.schemaSnapshot.findUnique({ where: { id: q.a } });
    if (!a) throw notFound('Snapshot');
    const b = q.b === 'live' ? { snapshot: await introspect(businessPool, a.schemas, false), label: 'live' } : await prisma.schemaSnapshot.findUnique({ where: { id: q.b } });
    if (!b) throw notFound('Snapshot');
    res.json({ a: a.label, b: b.label, diff: diffSnapshots(a.snapshot as unknown as { tables: SchemaTable[] }, b.snapshot as unknown as { tables: SchemaTable[] }) });
  }),
);

// ───────── Migration proposals (analysis only — never executed) ─────────

async function analyzeProposal(id: string) {
  const p = await prisma.migrationProposal.findUniqueOrThrow({ where: { id } });
  const changes = parseMigration(p.sqlText ?? '');
  const live = await introspect(businessPool, ['sales', 'ds'], false);
  const tableMap = new Map(live.tables.map((t) => [`${t.schema}.${t.name}`, t]));
  const bindings = await prisma.widgetDataBinding.findMany({ include: { widget: { select: { id: true, key: true, title: true, dashboardId: true, dashboard: { select: { title: true } } } } } });
  const checks: { objectType: string; objectName: string; impact: 'BREAKING' | 'WARNING' | 'SAFE'; detail: string }[] = [];
  const affectedViews = new Set<string>();
  const affectedWidgets = new Map<string, { widgetId: string; title: string; dashboardId: string; dashboard: string; refs: string[] }>();

  const widgetRefs = (b: (typeof bindings)[number]) => {
    const q = b.query as { metrics?: string[]; dimension?: string; kind?: string };
    if (b.sourceKind === 'generic') return ['ds.dataset_rows.data'];
    const keys = [...(q.metrics ?? []).map((m) => `metric:${m}`), ...(q.dimension ? [`dimension:${q.dimension}`] : []), ...(q.kind === 'records' ? ['records'] : [])];
    return keys.flatMap((k) => SALES_FIELD_DEPENDENCIES[k] ?? []);
  };

  for (const ch of changes) {
    const table = ch.object ? tableMap.get(ch.object) : undefined;
    if (ch.action === 'DATA_MODIFICATION') {
      checks.push({ objectType: 'TABLE', objectName: ch.object ?? '?', impact: 'BREAKING', detail: `${ch.detail} statement modifies data — not permitted in a schema migration preview` });
      continue;
    }
    if (ch.action === 'UNKNOWN') {
      checks.push({ objectType: 'STATEMENT', objectName: ch.object ?? 'statement', impact: 'WARNING', detail: `Statement not analyzed: ${(ch.detail ?? ch.statement).slice(0, 160)}` });
      continue;
    }
    if (ch.object && !table && !['CREATE_TABLE', 'CREATE_OR_REPLACE_VIEW'].includes(ch.action)) {
      checks.push({ objectType: 'TABLE', objectName: ch.object, impact: 'WARNING', detail: `Object ${ch.object} does not exist in the analyzed schemas (sales, ds)` });
      continue;
    }
    if (ch.column && table && !['ADD_COLUMN'].includes(ch.action) && !table.columns.some((c) => c.name === ch.column)) {
      checks.push({ objectType: 'COLUMN', objectName: `${ch.object}.${ch.column}`, impact: 'WARNING', detail: 'Column does not exist' });
      continue;
    }
    const breakingAction = ['DROP_COLUMN', 'RENAME_COLUMN', 'ALTER_TYPE', 'DROP_TABLE', 'RENAME_TABLE', 'DROP_VIEW'].includes(ch.action);
    const target = ch.column ? `${ch.object}.${ch.column}` : ch.object!;
    // Dependent views (pg_depend) — recursive
    const queue = [ch.object!];
    const seen = new Set<string>();
    while (queue.length) {
      const src = queue.shift()!;
      for (const d of live.dependencies.filter((x) => x.source === src)) {
        if (ch.column && src === ch.object && !d.columns.includes(ch.column)) continue;
        if (seen.has(d.dependent)) continue;
        seen.add(d.dependent);
        affectedViews.add(d.dependent);
        queue.push(d.dependent);
        checks.push({
          objectType: d.dependentKind === 'materialized_view' ? 'MATERIALIZED_VIEW' : 'VIEW',
          objectName: d.dependent,
          impact: breakingAction ? 'BREAKING' : ch.action === 'CREATE_OR_REPLACE_VIEW' ? 'WARNING' : 'SAFE',
          detail: breakingAction ? `Depends on ${target}; PostgreSQL will reject the change unless the view is dropped and recreated (or CASCADE drops it)` : `Depends on ${src}`,
        });
      }
    }
    // Widget bindings
    const touched = [target, ...[...affectedViews]];
    for (const b of bindings) {
      const refs = widgetRefs(b).filter((r) => touched.some((t) => r === t || r.startsWith(`${t}.`) || (ch.column ? false : r.startsWith(`${ch.object}.`))));
      if (!refs.length) continue;
      affectedWidgets.set(b.widget.id, { widgetId: b.widget.id, title: b.widget.title, dashboardId: b.widget.dashboardId, dashboard: b.widget.dashboard.title, refs });
    }
    let impact: 'BREAKING' | 'WARNING' | 'SAFE' = breakingAction ? 'BREAKING' : 'SAFE';
    let detail = `${ch.action.replace(/_/g, ' ').toLowerCase()}${ch.detail ? ` (${ch.detail})` : ''}`;
    if (ch.action === 'ADD_COLUMN' && /NOT NULL/i.test(ch.detail ?? '') && !/DEFAULT/i.test(ch.detail ?? '')) {
      impact = (table?.rowCount ?? 0) > 0 ? 'BREAKING' : 'WARNING';
      detail += ' — NOT NULL without DEFAULT fails on a non-empty table';
    }
    if (ch.action === 'SET_NOT_NULL') {
      impact = 'WARNING';
      detail += ' — full table scan under ACCESS EXCLUSIVE lock; fails if NULLs exist';
    }
    if (ch.action === 'ALTER_TYPE') detail += ' — table rewrite under ACCESS EXCLUSIVE lock';
    if (ch.action === 'CREATE_INDEX' && ch.detail === 'blocking') {
      impact = 'WARNING';
      detail += ' — blocks writes; consider CREATE INDEX CONCURRENTLY';
    }
    checks.push({ objectType: ch.column ? 'COLUMN' : 'TABLE', objectName: target, impact, detail });
  }
  for (const w of affectedWidgets.values()) {
    const breaking = checks.some((c) => c.impact === 'BREAKING' && w.refs.some((r) => r.startsWith(c.objectName)));
    checks.push({ objectType: 'WIDGET', objectName: `${w.dashboard} › ${w.title}`, impact: breaking ? 'BREAKING' : 'WARNING', detail: `Widget references ${w.refs.join(', ')}` });
  }
  const analysis = {
    analyzedAt: new Date().toISOString(),
    statements: changes.length,
    changes,
    summary: {
      breaking: checks.filter((c) => c.impact === 'BREAKING').length,
      warnings: checks.filter((c) => c.impact === 'WARNING').length,
      safe: checks.filter((c) => c.impact === 'SAFE').length,
      affectedViews: [...affectedViews],
      affectedWidgets: [...affectedWidgets.values()],
      affectedDashboards: [...new Set([...affectedWidgets.values()].map((w) => w.dashboardId))].length,
    },
    method: 'Static DDL parsing + pg_depend catalog dependencies + widget binding field map. The SQL was NOT executed.',
    dryRun: config.migrationSandboxConfigured ? 'sandbox configured (not used automatically)' : 'not available: no isolated sandbox database configured (MIGRATION_SANDBOX_DATABASE_URL)',
  };
  await prisma.$transaction([
    prisma.dependencyCheck.deleteMany({ where: { proposalId: id } }),
    prisma.dependencyCheck.createMany({ data: checks.map((c) => ({ proposalId: id, ...c })) }),
    prisma.migrationProposal.update({ where: { id }, data: { analysis: analysis as unknown as Prisma.InputJsonValue, status: p.status === 'DRAFT' ? 'ANALYZED' : p.status } }),
  ]);
  return prisma.migrationProposal.findUnique({ where: { id }, include: { dependencyChecks: true } });
}

adminSchemaRouter.get(
  '/migrations',
  ah(async (req, res) => {
    const { skip, take, page, pageSize } = paging(req.query);
    const type = typeof req.query.type === 'string' ? req.query.type : undefined;
    const where = type ? { proposalType: type } : {};
    const [items, total] = await Promise.all([
      prisma.migrationProposal.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take, include: { _count: { select: { dependencyChecks: true } } } }),
      prisma.migrationProposal.count({ where }),
    ]);
    res.json({ items, total, page, pageSize });
  }),
);

adminSchemaRouter.post(
  '/migrations',
  ah(async (req, res) => {
    const body = parse(z.object({ title: z.string().min(3).max(200), description: z.string().max(2000).optional(), sqlText: z.string().min(5).max(50000) }), req.body);
    const snap = await introspect(businessPool, ['sales', 'ds'], false);
    const base = await prisma.schemaSnapshot.create({ data: { label: `Baseline for "${body.title}"`, schemas: ['sales', 'ds'], snapshot: snap as unknown as Prisma.InputJsonValue, createdById: req.user!.id } });
    const p = await prisma.migrationProposal.create({ data: { proposalType: 'MIGRATION_SQL', title: body.title, description: body.description, sqlText: body.sqlText, baseSnapshotId: base.id, createdById: req.user!.id } });
    await audit(req, 'migration.propose', 'migration_proposal', p.id);
    res.status(201).json({ proposal: await analyzeProposal(p.id) });
  }),
);

adminSchemaRouter.get(
  '/migrations/:id',
  ah(async (req, res) => {
    const p = await prisma.migrationProposal.findUnique({ where: { id: req.params.id }, include: { dependencyChecks: { orderBy: { impact: 'asc' } }, baseSnapshot: { select: { id: true, label: true, createdAt: true } } } });
    if (!p) throw notFound('Proposal');
    res.json({ proposal: p });
  }),
);

adminSchemaRouter.post(
  '/migrations/:id/analyze',
  ah(async (req, res) => {
    const p = await prisma.migrationProposal.findUnique({ where: { id: req.params.id } });
    if (!p || p.proposalType !== 'MIGRATION_SQL') throw notFound('Proposal');
    res.json({ proposal: await analyzeProposal(p.id) });
  }),
);

adminSchemaRouter.post(
  '/migrations/:id/review',
  ah(async (req, res) => {
    const body = parse(z.object({ decision: z.enum(['APPROVED', 'REJECTED']), note: z.string().max(2000).optional() }), req.body);
    const p = await prisma.migrationProposal.findUnique({ where: { id: req.params.id } });
    if (!p) throw notFound('Proposal');
    if (p.proposalType !== 'MIGRATION_SQL' && p.proposalType !== 'MATVIEW_DDL') throw new HttpError(400, 'Not reviewable here');
    if (p.status === 'DRAFT') throw new HttpError(409, 'Analyze the proposal before reviewing');
    const updated = await prisma.migrationProposal.update({ where: { id: p.id }, data: { status: body.decision, reviewedById: req.user!.id, reviewedAt: new Date(), reviewNote: body.note } });
    await audit(req, `migration.${body.decision.toLowerCase()}`, 'migration_proposal', p.id, { note: body.note });
    res.json({ proposal: updated, execution: 'Execution is not available in this release. Export the SQL and apply it through your change-management process.' });
  }),
);

adminSchemaRouter.get(
  '/migrations/:id/export.sql',
  ah(async (req, res) => {
    const p = await prisma.migrationProposal.findUnique({ where: { id: req.params.id } });
    if (!p) throw notFound('Proposal');
    const header = `-- AutoBooks ${p.proposalType} proposal: ${p.title.replace(/\n/g, ' ')}\n-- Status: ${p.status}${p.reviewedAt ? ` (reviewed ${p.reviewedAt.toISOString()})` : ''}\n-- PREVIEW ONLY: this file was exported for review and was NOT executed by AutoBooks.\n\n`;
    res.setHeader('Content-Type', 'application/sql; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="proposal-${p.id.slice(0, 8)}.sql"`);
    res.send(header + (p.sqlText ?? ''));
  }),
);

// ───────── Materialized views ─────────

async function matviewInfo(qualified: string) {
  const [schema, name] = qualified.split('.');
  if (!['sales', 'ds'].includes(schema)) throw notFound('Materialized view');
  const r = await businessPool.query(
    `SELECT c.oid, m.schemaname, m.matviewname, m.ispopulated, pg_get_viewdef(c.oid, true) AS def, pg_total_relation_size(c.oid)::bigint AS size
     FROM pg_matviews m JOIN pg_namespace n ON n.nspname = m.schemaname JOIN pg_class c ON c.relname = m.matviewname AND c.relnamespace = n.oid
     WHERE m.schemaname = $1 AND m.matviewname = $2`,
    [schema, name],
  );
  if (!r.rows[0]) throw notFound('Materialized view');
  const row = r.rows[0];
  const [idx, cols, dependents, dependsOn, count] = await Promise.all([
    businessPool.query(`SELECT indexname AS name, indexdef AS definition FROM pg_indexes WHERE schemaname = $1 AND tablename = $2`, [schema, name]),
    businessPool.query(`SELECT attname AS name, format_type(atttypid, atttypmod) AS type FROM pg_attribute WHERE attrelid = $1 AND attnum > 0 AND NOT attisdropped ORDER BY attnum`, [row.oid]),
    businessPool.query(
      `SELECT DISTINCT dn.nspname || '.' || dv.relname AS name, dv.relkind AS kind FROM pg_depend d JOIN pg_rewrite rw ON rw.oid = d.objid JOIN pg_class dv ON dv.oid = rw.ev_class
       JOIN pg_namespace dn ON dn.oid = dv.relnamespace WHERE d.refobjid = $1 AND dv.oid <> $1`,
      [row.oid],
    ),
    businessPool.query(
      `SELECT DISTINCT sn.nspname || '.' || st.relname AS name, st.relkind AS kind FROM pg_depend d JOIN pg_rewrite rw ON rw.oid = d.objid JOIN pg_class st ON st.oid = d.refobjid
       JOIN pg_namespace sn ON sn.oid = st.relnamespace WHERE rw.ev_class = $1 AND st.oid <> $1 AND d.classid = 'pg_rewrite'::regclass`,
      [row.oid],
    ),
    businessPool.query(`SELECT COUNT(*)::bigint AS n FROM "${schema}"."${name}"`),
  ]);
  const ddl = `CREATE MATERIALIZED VIEW ${schema}.${name} AS\n${String(row.def).trim().replace(/;$/, '')}\nWITH DATA;\n\n${idx.rows.map((i) => `${i.definition};`).join('\n')}`;
  const lastRefresh = await prisma.etlJobLog.findFirst({ where: { message: { contains: `Refreshed ${schema}.${name}` } }, orderBy: { createdAt: 'desc' } });
  return {
    name: `${schema}.${name}`,
    populated: row.ispopulated,
    sizeBytes: Number(row.size),
    rowCount: Number(count.rows[0].n),
    ddl,
    columns: cols.rows,
    indexes: idx.rows,
    dependents: dependents.rows,
    dependsOn: dependsOn.rows,
    lastRefresh: lastRefresh ? { at: lastRefresh.createdAt, message: lastRefresh.message, jobId: lastRefresh.jobId } : null,
    hotSwap: { available: false, reason: 'Zero-downtime hot-swap is disabled until locking, dependency rebuild, rollback and environment compatibility are verified.' },
  };
}

adminSchemaRouter.get(
  '/materialized-views',
  ah(async (_req, res) => {
    const r = await businessPool.query(`SELECT schemaname || '.' || matviewname AS name, ispopulated FROM pg_matviews WHERE schemaname IN ('sales','ds') ORDER BY 1`);
    res.json({ items: r.rows });
  }),
);

adminSchemaRouter.get(
  '/materialized-views/:name',
  ah(async (req, res) => {
    const info = await matviewInfo(req.params.name);
    const proposals = await prisma.migrationProposal.findMany({ where: { proposalType: 'MATVIEW_DDL', targetObject: info.name }, orderBy: { createdAt: 'desc' }, take: 10 });
    res.json({ view: info, proposals });
  }),
);

const MV_RE = /^\s*CREATE\s+(?:OR\s+REPLACE\s+)?MATERIALIZED\s+VIEW\s+(?:IF\s+NOT\s+EXISTS\s+)?([\w."]+)\s+(?:\([^)]*\)\s+)?AS\s+([\s\S]+?)\s*(?:WITH\s+(?:NO\s+)?DATA)?\s*;?\s*$/i;

/** DDL diff + dependency check + read-only dry run (EXPLAIN under the restricted reader role). */
adminSchemaRouter.post(
  '/materialized-views/:name/diff',
  ah(async (req, res) => {
    const info = await matviewInfo(req.params.name);
    const body = parse(z.object({ proposedDdl: z.string().min(10).max(50000), title: z.string().max(200).optional(), save: z.boolean().default(false) }), req.body);
    const mvPart = body.proposedDdl.split(/;\s*\n/)[0] + ';';
    const m = MV_RE.exec(mvPart);
    const problems: string[] = [];
    let selectSql: string | null = null;
    if (!m) problems.push('Proposed DDL must start with CREATE MATERIALIZED VIEW <name> AS <SELECT …>');
    else {
      if (m[1].replace(/"/g, '') !== info.name) problems.push(`Target name ${m[1]} differs from ${info.name}`);
      selectSql = m[2].trim();
      if (!/^(SELECT|WITH)\b/i.test(selectSql)) problems.push('View body must be a SELECT query');
      if (selectSql.includes(';')) problems.push('Multiple statements are not allowed in the view body');
    }
    let dryRun: Record<string, unknown> = { executed: false };
    let newColumns: string[] = [];
    if (!problems.length && selectSql) {
      const client = await readerPool.connect();
      try {
        await client.query('BEGIN READ ONLY');
        await client.query(`SET LOCAL statement_timeout = '5s'`);
        const ex = await client.query(`EXPLAIN (VERBOSE, FORMAT JSON) ${selectSql}`);
        const plan = ex.rows[0]['QUERY PLAN'][0].Plan;
        newColumns = (plan.Output ?? []).map((o: string) => o.split('.').pop()!.replace(/^\(|\)$/g, ''));
        dryRun = { executed: true, mode: 'EXPLAIN in READ ONLY transaction as restricted role (no data read or written)', totalCost: plan['Total Cost'], planRows: plan['Plan Rows'], nodeType: plan['Node Type'], outputColumns: plan.Output ?? [] };
      } catch (e) {
        dryRun = { executed: true, error: (e as Error).message };
        problems.push(`Dry-run failed: ${(e as Error).message}`);
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
    }
    const currentCols = info.columns.map((c: { name: string }) => c.name);
    const aliasCols = selectSql ? [...selectSql.matchAll(/\bAS\s+("?[A-Za-z_][\w$]*"?)\s*(?=,|\n|\s+FROM\b)/gi)].map((x) => x[1].replace(/"/g, '')) : [];
    const removed = currentCols.filter((c: string) => !aliasCols.includes(c) && !newColumns.some((n) => n === c));
    const checks = [
      ...info.dependents.map((d: { name: string }) => ({
        objectType: 'VIEW',
        objectName: d.name,
        impact: removed.length ? 'BREAKING' : 'WARNING',
        detail: removed.length ? `Depends on ${info.name}; columns possibly removed: ${removed.join(', ')}` : `Must be dropped and recreated when ${info.name} is replaced (PostgreSQL has no CREATE OR REPLACE MATERIALIZED VIEW)`,
      })),
      ...info.indexes.map((i: { name: string }) => ({ objectType: 'INDEX', objectName: i.name, impact: 'WARNING', detail: 'Index is dropped with the view and must be recreated (unique index required for REFRESH CONCURRENTLY)' })),
    ];
    const diff = lineDiff(info.ddl, body.proposedDdl);
    let proposalId: string | null = null;
    if (body.save) {
      const p = await prisma.migrationProposal.create({
        data: {
          proposalType: 'MATVIEW_DDL',
          title: body.title ?? `Update ${info.name}`,
          targetObject: info.name,
          sqlText: body.proposedDdl,
          payload: { currentDdl: info.ddl } as Prisma.InputJsonValue,
          status: problems.length ? 'DRAFT' : 'ANALYZED',
          analysis: { problems, dryRun, removedColumns: removed, diffStats: diff.stats } as unknown as Prisma.InputJsonValue,
          createdById: req.user!.id,
          dependencyChecks: { create: checks },
        },
      });
      proposalId = p.id;
      await audit(req, 'matview.propose', 'migration_proposal', p.id, { target: info.name });
    }
    res.json({ diff, problems, dryRun, checks, removedColumns: removed, proposalId, hotSwap: info.hotSwap });
  }),
);
