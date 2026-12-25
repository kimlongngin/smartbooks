import { Router, type Request } from 'express';
import { prisma, businessPool, ah, HttpError, notFound, forbidden } from '../lib/core';
import { sha256 } from '../middleware/auth';
import { sanitizeIdent, tenantSchemaName } from '../lib/schemaGenerator';
import { assertModuleEntitlement } from '../lib/entitlements';

/**
 * Generated Developer Data API (`/api/v1/public/data/:companySlug/:table`).
 * Authenticated via `Authorization: Bearer df_live_...` or `X-API-Key: df_live_...`.
 * Strictly scoped to the API key's owning company and isolated PostgreSQL schema (`tenant_<shortId>`).
 */
export const publicDataApiRouter = Router();

function extractApiKey(req: Request): string | null {
  const xKey = req.get('x-api-key');
  if (xKey) return xKey.trim();
  const auth = req.get('authorization');
  if (auth && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  return null;
}

async function authenticateApiKey(req: Request, requiredScope: 'read' | 'write') {
  const raw = extractApiKey(req);
  if (!raw || !raw.startsWith('df_live_')) throw new HttpError(401, 'Valid API key required (X-API-Key or Authorization: Bearer df_live_...)');

  const key = await prisma.companyApiKey.findUnique({
    where: { keyHash: sha256(raw) },
    include: { company: { select: { id: true, slug: true, name: true, status: true } } },
  });
  if (!key || key.revokedAt || (key.expiresAt && key.expiresAt <= new Date())) {
    throw new HttpError(401, 'Invalid, expired, or revoked API key');
  }
  if (key.company.status !== 'ACTIVE') {
    throw forbidden('Company workspace is not active');
  }
  // Data access is the product here, so require an active Public Data API module even for reads.
  await assertModuleEntitlement(key.company.id, 'api_integration', 'WRITE');
  if (key.company.slug !== req.params.companySlug) {
    throw forbidden('API key does not belong to this company workspace');
  }
  if (!key.scopes.includes(requiredScope)) {
    throw forbidden(`API key lacks "${requiredScope}" scope`);
  }

  // Update lastUsedAt asynchronously (non-blocking)
  void prisma.companyApiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } }).catch(() => undefined);

  const schema = tenantSchemaName(key.company.id);
  const table = sanitizeIdent(req.params.table, '');
  if (!table || table !== req.params.table) throw notFound('Table');

  // Verify the table, view, or materialized view exists inside this company's isolated PostgreSQL schema
  const colsRes = await businessPool.query(
    `SELECT a.attname AS column_name,
            format_type(a.atttypid, a.atttypmod) AS data_type,
            CASE WHEN a.attnotnull THEN 'NO' ELSE 'YES' END AS is_nullable,
            c.relkind::text AS relkind
     FROM pg_attribute a
     JOIN pg_class c ON c.oid = a.attrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = $1 AND c.relname = $2 AND c.relkind IN ('r', 'p', 'v', 'm')
       AND a.attnum > 0 AND NOT a.attisdropped
     ORDER BY a.attnum`,
    [schema, table],
  );
  if (!colsRes.rows.length) throw notFound('Table');
  const relkind = String(colsRes.rows[0].relkind);
  if (requiredScope === 'write' && relkind !== 'r' && relkind !== 'p') {
    throw new HttpError(400, `"${table}" is a read-only denormalized view; write to the underlying 3NF table instead`);
  }

  return {
    key,
    company: key.company,
    schema,
    table,
    relkind,
    columns: colsRes.rows as { column_name: string; data_type: string; is_nullable: string }[],
  };
}

publicDataApiRouter.get(
  '/:companySlug/:table/schema',
  ah(async (req, res) => {
    const ctx = await authenticateApiKey(req, 'read');
    res.json({
      company: ctx.company.slug,
      schema: ctx.schema,
      table: ctx.table,
      columns: ctx.columns.map((c) => ({ name: c.column_name, type: c.data_type, nullable: c.is_nullable === 'YES' })),
    });
  }),
);

publicDataApiRouter.get(
  '/:companySlug/:table',
  ah(async (req, res) => {
    const ctx = await authenticateApiKey(req, 'read');
    const colSet = new Set(ctx.columns.map((c) => c.column_name));
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const pageSize = Math.min(500, Math.max(1, Number(req.query.pageSize ?? 50) || 50));
    const offset = (page - 1) * pageSize;

    const sortParam = typeof req.query.sort === 'string' && colSet.has(req.query.sort) ? req.query.sort : colSet.has('id') ? 'id' : ctx.columns[0].column_name;
    const dir = req.query.dir === 'desc' ? 'DESC' : 'ASC';

    // Exact-match query parameter filters for any valid column name
    const whereParts: string[] = [];
    const params: unknown[] = [];
    for (const [k, v] of Object.entries(req.query)) {
      if (['page', 'pageSize', 'sort', 'dir'].includes(k)) continue;
      if (!colSet.has(k) || typeof v !== 'string') continue;
      params.push(v);
      whereParts.push(`"${k}"::text = $${params.length}`);
    }
    const whereSql = whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : '';

    const [rowsRes, countRes] = await Promise.all([
      businessPool.query(
        `SELECT * FROM "${ctx.schema}"."${ctx.table}" ${whereSql} ORDER BY "${sortParam}" ${dir} LIMIT ${pageSize} OFFSET ${offset}`,
        params,
      ),
      businessPool.query(`SELECT COUNT(*)::int AS total FROM "${ctx.schema}"."${ctx.table}" ${whereSql}`, params),
    ]);

    res.json({
      company: ctx.company.slug,
      table: ctx.table,
      items: rowsRes.rows,
      total: countRes.rows[0]?.total ?? 0,
      page,
      pageSize,
    });
  }),
);

publicDataApiRouter.get(
  '/:companySlug/:table/:id',
  ah(async (req, res) => {
    const ctx = await authenticateApiKey(req, 'read');
    const pkCol = ctx.columns.some((c) => c.column_name === 'id') ? 'id' : ctx.columns[0].column_name;
    const r = await businessPool.query(`SELECT * FROM "${ctx.schema}"."${ctx.table}" WHERE "${pkCol}"::text = $1 LIMIT 1`, [req.params.id]);
    if (!r.rows.length) throw notFound('Record');
    res.json({ item: r.rows[0] });
  }),
);

publicDataApiRouter.post(
  '/:companySlug/:table',
  ah(async (req, res) => {
    const ctx = await authenticateApiKey(req, 'write');
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      throw new HttpError(400, 'Request body must be a JSON object');
    }
    const colSet = new Set(ctx.columns.map((c) => c.column_name));
    const entries = Object.entries(req.body as Record<string, unknown>).filter(([k]) => colSet.has(k) && k !== 'id' && k !== 'created_at');
    if (entries.length === 0) {
      throw new HttpError(400, `Provide at least one valid column: ${[...colSet].filter((c) => c !== 'id' && c !== 'created_at').join(', ')}`);
    }
    const colSql = entries.map(([k]) => `"${k}"`).join(', ');
    const valSql = entries.map((_, i) => `$${i + 1}`).join(', ');
    const vals = entries.map(([, v]) => (v !== null && typeof v === 'object' ? JSON.stringify(v) : v));
    const r = await businessPool.query(`INSERT INTO "${ctx.schema}"."${ctx.table}" (${colSql}) VALUES (${valSql}) RETURNING *`, vals);
    res.status(201).json({ item: r.rows[0] });
  }),
);
