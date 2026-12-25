import type pg from 'pg';
import { z } from 'zod';

const IDENT_RE = /^[a-z][a-z0-9_]{0,60}$/;

const ALLOWED_PG_TYPES = new Set([
  'TEXT',
  'INTEGER',
  'BIGINT',
  'NUMERIC(18,4)',
  'NUMERIC(20,4)',
  'DOUBLE PRECISION',
  'BOOLEAN',
  'DATE',
  'TIMESTAMPTZ',
  'UUID',
  'JSONB',
]);

export function sanitizeIdent(raw: string, fallback = 'col'): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^[0-9]+/, (m) => `n_${m}`)
    .slice(0, 60);
  return cleaned && IDENT_RE.test(cleaned) ? cleaned : fallback;
}

export function normalizePgType(raw: string): string {
  const u = raw.trim().toUpperCase();
  if (ALLOWED_PG_TYPES.has(u)) return u;
  if (/^VARCHAR\(\d{1,4}\)$/.test(u)) return u;
  if (/^NUMERIC\(\d{1,2},\d{1,2}\)$/.test(u)) return u;
  if (u.includes('INT') && u.includes('BIG')) return 'BIGINT';
  if (u.includes('INT') || u.includes('SERIAL')) return 'INTEGER';
  if (u.includes('NUM') || u.includes('DEC') || u.includes('FLOAT') || u.includes('REAL') || u.includes('MONEY')) return 'NUMERIC(18,4)';
  if (u.includes('BOOL')) return 'BOOLEAN';
  if (u.includes('TIMESTAMP')) return 'TIMESTAMPTZ';
  if (u.includes('DATE')) return 'DATE';
  if (u.includes('UUID')) return 'UUID';
  if (u.includes('JSON')) return 'JSONB';
  return 'TEXT';
}

export function tenantSchemaName(companyId: string): string {
  const hex = companyId.replace(/[^a-f0-9]/gi, '').toLowerCase().slice(0, 12);
  return `tenant_${hex || 'default'}`;
}

export const columnSpecSchema = z.object({
  name: z.string().min(1).max(80),
  sourceField: z.string().max(120).optional().nullable(),
  pgType: z.string().min(1).max(40),
  nullable: z.boolean().default(true),
  primaryKey: z.boolean().default(false),
  unique: z.boolean().default(false),
  description: z.string().max(300).optional().nullable(),
  references: z
    .object({
      table: z.string().min(1).max(80),
      column: z.string().min(1).max(80),
    })
    .optional()
    .nullable(),
});

export const tableSpecSchema = z.object({
  name: z.string().min(1).max(80),
  layer: z.enum(['dimension', 'fact', 'denormalized']).optional().default('fact'),
  naturalKey: z.string().max(80).optional().nullable(), // for 3NF dimension tables: column name holding the unique business label
  description: z.string().max(400).optional().nullable(),
  rationale: z.string().max(400).optional().nullable(),
  columns: z.array(columnSpecSchema).min(1).max(120),
  indexes: z.array(z.array(z.string().min(1).max(80)).min(1).max(5)).max(20).optional().default([]),
});

export const denormalizedViewSpecSchema = z.object({
  name: z.string().min(1).max(80),
  kind: z.enum(['VIEW', 'MATERIALIZED_VIEW']).default('VIEW'),
  purpose: z.enum(['detail_flat', 'monthly_summary', 'dimension_summary']).default('detail_flat'),
  description: z.string().max(400).optional().nullable(),
  rationale: z.string().max(400).optional().nullable(),
  groupBy: z.array(z.string().max(80)).max(6).optional().default([]),
  measures: z.array(z.string().max(80)).max(12).optional().default([]),
  dateColumn: z.string().max(80).optional().nullable(),
});

export const schemaBlueprintOutputSchema = z.object({
  summary: z.string().min(1).max(1500),
  domain: z.string().max(120).optional().default('General Business'),
  normalForm: z.string().max(80).optional().default('3NF + Selective Denormalization'),
  tables: z.array(tableSpecSchema).min(1).max(25),
  denormalizedViews: z.array(denormalizedViewSpecSchema).max(10).optional().default([]),
  recommendations: z.array(z.string().max(400)).max(15).optional().default([]),
});

export type ColumnSpec = z.infer<typeof columnSpecSchema>;
export type TableSpec = z.infer<typeof tableSpecSchema>;
export type DenormalizedViewSpec = z.infer<typeof denormalizedViewSpecSchema>;
export type SchemaBlueprintOutput = z.infer<typeof schemaBlueprintOutputSchema>;

/** Topologically sorts tables so referenced parent dimension tables always come before child dimensions and fact tables. */
function topoSortTables(tables: TableSpec[]): TableSpec[] {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const out: TableSpec[] = [];

  const visit = (t: TableSpec) => {
    if (visited.has(t.name) || visiting.has(t.name)) return;
    visiting.add(t.name);
    for (const c of t.columns) {
      if (c.references && c.references.table !== t.name) {
        const parent = byName.get(c.references.table);
        if (parent) visit(parent);
      }
    }
    visiting.delete(t.name);
    visited.add(t.name);
    out.push(t);
  };

  // Visit dimensions first, then facts, then denormalized
  const order = { dimension: 0, fact: 1, denormalized: 2 };
  const sorted = [...tables].sort((a, b) => order[a.layer ?? 'fact'] - order[b.layer ?? 'fact']);
  for (const t of sorted) visit(t);
  return out;
}

/** Normalizes all table/column identifiers, PostgreSQL types, and FK dependency ordering. */
export function sanitizeBlueprint(raw: SchemaBlueprintOutput): SchemaBlueprintOutput {
  const usedTables = new Set<string>();
  const rawNameToClean = new Map<string, string>();

  const tables: TableSpec[] = raw.tables.map((t, ti) => {
    let tName = sanitizeIdent(t.name, `table_${ti + 1}`);
    while (usedTables.has(tName)) tName = `${tName}_${ti + 1}`;
    usedTables.add(tName);
    rawNameToClean.set(t.name, tName);
    rawNameToClean.set(sanitizeIdent(t.name), tName);

    const usedCols = new Set<string>();
    const cols: ColumnSpec[] = [];
    const hasPk = t.columns.some((c) => c.primaryKey);
    if (!hasPk) {
      usedCols.add('id');
      cols.push({
        name: 'id',
        sourceField: null,
        pgType: 'BIGINT',
        nullable: false,
        primaryKey: true,
        unique: true,
        description: 'Surrogate primary key',
        references: null,
      });
    }

    for (const [ci, c] of t.columns.entries()) {
      let cName = sanitizeIdent(c.name, `col_${ci + 1}`);
      if (usedCols.has(cName)) cName = `${cName}_${ci + 1}`;
      usedCols.add(cName);
      cols.push({
        name: cName,
        sourceField: c.sourceField ?? (c.primaryKey && cName === 'id' ? null : c.name),
        pgType: normalizePgType(c.pgType),
        nullable: c.primaryKey ? false : c.nullable,
        primaryKey: c.primaryKey,
        unique: c.unique,
        description: c.description ?? null,
        references: c.references
          ? { table: sanitizeIdent(c.references.table, 'ref_table'), column: sanitizeIdent(c.references.column, 'id') }
          : null,
      });
    }

    if (!usedCols.has('created_at')) {
      usedCols.add('created_at');
      cols.push({
        name: 'created_at',
        sourceField: null,
        pgType: 'TIMESTAMPTZ',
        nullable: false,
        primaryKey: false,
        unique: false,
        description: 'Record ingestion timestamp',
        references: null,
      });
    }

    const indexes = (t.indexes ?? [])
      .map((idx) => idx.map((col) => sanitizeIdent(col)).filter((col) => usedCols.has(col)))
      .filter((idx) => idx.length > 0);

    const layer = t.layer ?? 'fact';
    const natKey = t.naturalKey ? sanitizeIdent(t.naturalKey) : layer === 'dimension' ? cols.find((c) => !c.primaryKey && !c.references && c.name !== 'created_at')?.name ?? null : null;

    return {
      name: tName,
      layer,
      naturalKey: natKey && usedCols.has(natKey) ? natKey : null,
      description: t.description ?? null,
      rationale: t.rationale ?? null,
      columns: cols,
      indexes,
    };
  });

  // Resolve and validate FK references
  const validTables = new Map(tables.map((t) => [t.name, t]));
  for (const t of tables) {
    for (const c of t.columns) {
      if (c.references) {
        const mapped = rawNameToClean.get(c.references.table) ?? c.references.table;
        const target = validTables.get(mapped);
        if (!target || target.name === t.name) {
          c.references = null;
        } else {
          c.references = { table: target.name, column: target.columns.some((x) => x.name === c.references!.column) ? c.references.column : 'id' };
          // FK column must match referenced PK type
          const refCol = target.columns.find((x) => x.name === c.references!.column);
          if (refCol) c.pgType = refCol.pgType;
        }
      }
    }
  }

  const orderedTables = topoSortTables(tables);

  // Sanitize denormalized views (and auto-add a flat detail view if we have 3NF dimensions & no views specified)
  const factTable = orderedTables.find((t) => t.layer === 'fact') ?? orderedTables[orderedTables.length - 1];
  const hasDims = orderedTables.some((t) => t.layer === 'dimension');
  const rawViews = [...(raw.denormalizedViews ?? [])];
  if (hasDims && factTable && !rawViews.some((v) => v.purpose === 'detail_flat')) {
    rawViews.unshift({
      name: sanitizeIdent(`v_${factTable.name}_detail`),
      kind: 'VIEW',
      purpose: 'detail_flat',
      description: `Denormalized reporting view flattening ${factTable.name} with all 3NF dimension labels`,
      rationale: 'Eliminates repetitive multi-table JOINs for BI dashboards, exports, and external REST API consumers while keeping 3NF as the single source of truth.',
      groupBy: [],
      measures: [],
      dateColumn: null,
    });
  }

  const usedViews = new Set<string>(orderedTables.map((t) => t.name));
  const denormalizedViews: DenormalizedViewSpec[] = [];
  for (const [vi, v] of rawViews.entries()) {
    let vName = sanitizeIdent(v.name, `v_report_${vi + 1}`);
    while (usedViews.has(vName)) vName = `${vName}_${vi + 1}`;
    usedViews.add(vName);
    denormalizedViews.push({
      ...v,
      name: vName,
      groupBy: (v.groupBy ?? []).map((g) => sanitizeIdent(g)),
      measures: (v.measures ?? []).map((m) => sanitizeIdent(m)),
      dateColumn: v.dateColumn ? sanitizeIdent(v.dateColumn) : null,
    });
  }

  return {
    summary: raw.summary,
    domain: raw.domain || 'General Business',
    normalForm: raw.normalForm || '3NF + Selective Denormalization',
    tables: orderedTables,
    denormalizedViews,
    recommendations: raw.recommendations ?? [],
  };
}

/** Builds a safe SQL SELECT statement flattening the 3NF fact table with all dimension hierarchies. */
function buildDetailSelectSql(pgSchema: string, tables: TableSpec[]): { sql: string; availableDims: string[]; availableMeasures: string[]; dateCol: string | null } | null {
  const byName = new Map(tables.map((t) => [t.name, t]));
  const fact = tables.find((t) => t.layer === 'fact') ?? tables[tables.length - 1];
  if (!fact) return null;

  const selectCols: string[] = [];
  const joins: string[] = [];
  const joinedAliases = new Map<string, string>();
  const availableDims: string[] = [];
  const availableMeasures: string[] = [];
  let dateCol: string | null = null;
  let aliasIdx = 1;

  const ensureJoin = (tableName: string, fromAlias: string, fkCol: string, refCol: string): string => {
    const key = `${tableName}:${fromAlias}.${fkCol}`;
    const existing = joinedAliases.get(key);
    if (existing) return existing;
    const alias = `d${aliasIdx++}`;
    joinedAliases.set(key, alias);
    joins.push(`LEFT JOIN "${pgSchema}"."${tableName}" ${alias} ON ${alias}."${refCol}" = ${fromAlias}."${fkCol}"`);
    return alias;
  };

  const usedOutputNames = new Set<string>();
  const pushCol = (expr: string, outName: string, isDim = false) => {
    let name = outName;
    if (usedOutputNames.has(name)) name = `${name}_${usedOutputNames.size + 1}`;
    usedOutputNames.add(name);
    selectCols.push(`${expr} AS "${name}"`);
    if (isDim) availableDims.push(name);
  };

  // Fact columns + recursive dimension traversal (handles transitive hierarchies like city -> state -> region)
  const addDimLabels = (dimTable: TableSpec, dimAlias: string, depth = 0) => {
    if (depth > 4) return;
    const natKey = dimTable.naturalKey ?? dimTable.columns.find((c) => !c.primaryKey && !c.references && c.name !== 'created_at')?.name;
    if (natKey) {
      const labelAlias = dimTable.name.replace(/^dim_/, '');
      pushCol(`${dimAlias}."${natKey}"`, labelAlias, true);
    }
    for (const c of dimTable.columns) {
      if (c.references) {
        const parent = byName.get(c.references.table);
        if (parent) {
          const pAlias = ensureJoin(parent.name, dimAlias, c.name, c.references.column);
          addDimLabels(parent, pAlias, depth + 1);
        }
      }
    }
  };

  for (const c of fact.columns) {
    if (c.references) {
      const dim = byName.get(c.references.table);
      if (dim) {
        const alias = ensureJoin(dim.name, 'f', c.name, c.references.column);
        addDimLabels(dim, alias, 0);
        continue;
      }
    }
    pushCol(`f."${c.name}"`, c.name, false);
    if ((c.pgType.startsWith('NUMERIC') || c.pgType === 'INTEGER' || c.pgType === 'BIGINT' || c.pgType === 'DOUBLE PRECISION') && !c.primaryKey) {
      availableMeasures.push(c.name);
    }
    if ((c.pgType === 'DATE' || c.pgType === 'TIMESTAMPTZ') && c.name !== 'created_at' && !dateCol) {
      dateCol = c.name;
    }
  }

  const sql = `SELECT ${selectCols.join(', ')}\nFROM "${pgSchema}"."${fact.name}" f${joins.length ? '\n' + joins.join('\n') : ''}`;
  return { sql, availableDims, availableMeasures, dateCol };
}

/** Generates safe, idempotent PostgreSQL DDL SQL for 3NF tables + selective denormalized views/MVs. */
export function generatePostgresDdl(pgSchemaName: string, tables: TableSpec[], denormalizedViews: DenormalizedViewSpec[] = []): string {
  const s = sanitizeIdent(pgSchemaName, 'tenant_workspace');
  const ordered = topoSortTables(tables);
  const lines: string[] = [
    `-- Generated by AutoBooks Schema Studio (3NF + Selective Denormalization)`,
    `-- Isolated PostgreSQL schema: ${s}`,
    `CREATE SCHEMA IF NOT EXISTS "${s}";`,
    '',
  ];

  for (const t of ordered) {
    const tag = t.layer === 'dimension' ? '3NF DIMENSION' : t.layer === 'denormalized' ? 'DENORMALIZED TABLE' : '3NF FACT';
    lines.push(`-- [${tag}] ${t.name}${t.description ? ` — ${t.description.replace(/\r?\n/g, ' ')}` : ''}`);
    lines.push(`CREATE TABLE IF NOT EXISTS "${s}"."${t.name}" (`);
    const colDefs: string[] = [];
    for (const c of t.columns) {
      const parts: string[] = [`  "${c.name}"`];
      if (c.primaryKey && (c.pgType === 'BIGINT' || c.pgType === 'INTEGER')) {
        parts.push(`${c.pgType} GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY`);
      } else {
        parts.push(c.pgType);
        if (c.name === 'created_at' && c.pgType === 'TIMESTAMPTZ') parts.push('DEFAULT now()');
        if (c.primaryKey) parts.push('PRIMARY KEY');
        else if (!c.nullable) parts.push('NOT NULL');
        if (c.unique && !c.primaryKey) parts.push('UNIQUE');
      }
      if (c.references) {
        parts.push(`REFERENCES "${s}"."${c.references.table}"("${c.references.column}")`);
      }
      colDefs.push(parts.join(' '));
    }
    // For 3NF dimension tables with a parent FK + naturalKey, add composite UNIQUE(parent_fk, naturalKey)
    if (t.layer === 'dimension' && t.naturalKey) {
      const parentFk = t.columns.find((c) => c.references);
      const natCol = t.columns.find((c) => c.name === t.naturalKey);
      if (parentFk && natCol && !natCol.unique) {
        colDefs.push(`  CONSTRAINT "uq_${t.name}_${parentFk.name}_${natCol.name}" UNIQUE ("${parentFk.name}", "${natCol.name}")`);
      } else if (!parentFk && natCol && !natCol.unique) {
        colDefs.push(`  CONSTRAINT "uq_${t.name}_${natCol.name}" UNIQUE ("${natCol.name}")`);
      }
    }
    lines.push(colDefs.join(',\n'));
    lines.push(');');

    for (const [i, idxCols] of (t.indexes ?? []).entries()) {
      const idxName = sanitizeIdent(`idx_${t.name}_${idxCols.join('_')}_${i + 1}`);
      lines.push(`CREATE INDEX IF NOT EXISTS "${idxName}" ON "${s}"."${t.name}" (${idxCols.map((c) => `"${c}"`).join(', ')});`);
    }
    lines.push('');
  }

  // Selective Denormalization Layer: Views & Materialized Views
  const detail = buildDetailSelectSql(s, ordered);
  if (detail && denormalizedViews.length > 0) {
    let detailViewName: string | null = null;
    for (const v of denormalizedViews) {
      if (v.purpose === 'detail_flat') {
        detailViewName = v.name;
        lines.push(`-- [SELECTIVE DENORMALIZATION: VIEW] ${v.description ?? 'Flattened 3NF reporting view'}`);
        lines.push(`CREATE OR REPLACE VIEW "${s}"."${v.name}" AS\n${detail.sql};`);
        lines.push('');
      }
    }

    const sourceRelation = detailViewName ? `"${s}"."${detailViewName}"` : `(${detail.sql}) AS _src`;
    for (const v of denormalizedViews) {
      if (v.purpose === 'detail_flat') continue;
      const validGroups = v.groupBy.filter((g) => detail.availableDims.includes(g));
      const groups = validGroups.length ? validGroups : detail.availableDims.slice(0, 2);
      const validMeasures = v.measures.filter((m) => detail.availableMeasures.includes(m));
      const measures = validMeasures.length ? validMeasures : detail.availableMeasures.slice(0, 4);
      const useDate = v.purpose === 'monthly_summary' && (v.dateColumn ?? detail.dateCol);

      if (!groups.length && !useDate) continue;
      const selectParts: string[] = [];
      const groupByIdx: number[] = [];
      if (useDate) {
        selectParts.push(`DATE_TRUNC('month', "${useDate}")::date AS "period_month"`);
        groupByIdx.push(selectParts.length);
      }
      for (const g of groups) {
        selectParts.push(`"${g}"`);
        groupByIdx.push(selectParts.length);
      }
      selectParts.push(`COUNT(*)::bigint AS "record_count"`);
      for (const m of measures) {
        selectParts.push(`SUM("${m}")::numeric(22,4) AS "total_${m}"`);
      }

      const stmt = `SELECT ${selectParts.join(', ')}\nFROM ${sourceRelation}\nGROUP BY ${groupByIdx.join(', ')}`;
      lines.push(`-- [SELECTIVE DENORMALIZATION: ${v.kind}] ${v.description ?? 'Pre-aggregated analytical summary'}`);
      if (v.kind === 'MATERIALIZED_VIEW') {
        lines.push(`DROP MATERIALIZED VIEW IF EXISTS "${s}"."${v.name}";`);
        lines.push(`CREATE MATERIALIZED VIEW "${s}"."${v.name}" AS\n${stmt}\nWITH DATA;`);
      } else {
        lines.push(`CREATE OR REPLACE VIEW "${s}"."${v.name}" AS\n${stmt};`);
      }
      lines.push('');
    }
  }

  return lines.join('\n');
}

function toPascal(s: string): string {
  return s
    .split('_')
    .filter(Boolean)
    .map((p) => p[0].toUpperCase() + p.slice(1))
    .join('');
}

function pgTypeToPrisma(pgType: string): string {
  const u = pgType.toUpperCase();
  if (u === 'BIGINT') return 'BigInt';
  if (u === 'INTEGER') return 'Int';
  if (u.startsWith('NUMERIC') || u === 'DOUBLE PRECISION') return 'Decimal';
  if (u === 'BOOLEAN') return 'Boolean';
  if (u === 'DATE' || u === 'TIMESTAMPTZ') return 'DateTime';
  if (u === 'JSONB') return 'Json';
  return 'String';
}

/** Generates a ready-to-use Prisma schema file with 3NF models and relations. */
export function generatePrismaSchema(tables: TableSpec[]): string {
  const ordered = topoSortTables(tables);
  const lines: string[] = [
    '// Generated by AutoBooks Schema Studio (3NF Relational Schema)',
    'datasource db {',
    '  provider = "postgresql"',
    '  url      = env("DATABASE_URL")',
    '}',
    '',
    'generator client {',
    '  provider = "prisma-client-js"',
    '}',
    '',
  ];
  for (const t of ordered) {
    lines.push(`model ${toPascal(t.name)} {`);
    for (const c of t.columns) {
      const pType = pgTypeToPrisma(c.pgType);
      const opt = c.nullable && !c.primaryKey ? '?' : '';
      const attrs: string[] = [];
      if (c.primaryKey) {
        attrs.push('@id');
        if (pType === 'BigInt' || pType === 'Int') attrs.push('@default(autoincrement())');
      }
      if (c.unique && !c.primaryKey) attrs.push('@unique');
      if (c.name === 'created_at' && pType === 'DateTime') attrs.push('@default(now())');
      lines.push(`  ${c.name.padEnd(22)} ${pType}${opt} ${attrs.join(' ')}`.trimEnd());
    }
    lines.push('');
    lines.push(`  @@map("${t.name}")`);
    lines.push('}');
    lines.push('');
  }
  return lines.join('\n');
}

function pgTypeToOpenApi(pgType: string): { type: string; format?: string } {
  const u = pgType.toUpperCase();
  if (u === 'INTEGER' || u === 'BIGINT') return { type: 'integer' };
  if (u.startsWith('NUMERIC') || u === 'DOUBLE PRECISION') return { type: 'number' };
  if (u === 'BOOLEAN') return { type: 'boolean' };
  if (u === 'DATE') return { type: 'string', format: 'date' };
  if (u === 'TIMESTAMPTZ') return { type: 'string', format: 'date-time' };
  if (u === 'UUID') return { type: 'string', format: 'uuid' };
  if (u === 'JSONB') return { type: 'object' };
  return { type: 'string' };
}

/** Generates a complete OpenAPI 3.0.3 spec covering both 3NF tables and denormalized reporting views. */
export function generateOpenApiSpec(
  companySlug: string,
  pgSchemaName: string,
  tables: TableSpec[],
  denormalizedViews: DenormalizedViewSpec[] = [],
  baseUrl = '/api/v1',
) {
  const paths: Record<string, unknown> = {};
  const schemas: Record<string, unknown> = {};

  for (const t of tables) {
    const modelName = toPascal(t.name);
    const props: Record<string, unknown> = {};
    const required: string[] = [];
    for (const c of t.columns) {
      props[c.name] = { ...pgTypeToOpenApi(c.pgType), ...(c.description ? { description: c.description } : {}) };
      if (!c.nullable && !c.primaryKey && c.name !== 'created_at') required.push(c.name);
    }
    schemas[modelName] = { type: 'object', properties: props };
    const createProps = Object.fromEntries(Object.entries(props).filter(([k]) => k !== 'id' && k !== 'created_at'));
    schemas[`${modelName}Input`] = { type: 'object', properties: createProps, ...(required.length ? { required } : {}) };

    const basePath = `/public/data/${companySlug}/${t.name}`;
    paths[basePath] = {
      get: {
        summary: `List ${t.name} (${t.layer ?? 'fact'}) records`,
        tags: [t.name],
        security: [{ ApiKeyAuth: [] }],
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'pageSize', in: 'query', schema: { type: 'integer', default: 50, maximum: 500 } },
          { name: 'sort', in: 'query', schema: { type: 'string' } },
          { name: 'dir', in: 'query', schema: { type: 'string', enum: ['asc', 'desc'] } },
        ],
        responses: { '200': { description: 'Paginated records' } },
      },
      post: {
        summary: `Insert a record into ${t.name}`,
        tags: [t.name],
        security: [{ ApiKeyAuth: [] }],
        requestBody: { required: true, content: { 'application/json': { schema: { $ref: `#/components/schemas/${modelName}Input` } } } },
        responses: { '201': { description: 'Created record' } },
      },
    };
    paths[`${basePath}/{id}`] = {
      get: {
        summary: `Get a single ${t.name} record by ID`,
        tags: [t.name],
        security: [{ ApiKeyAuth: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: { '200': { description: 'Record found' }, '404': { description: 'Not found' } },
      },
    };
  }

  // Read-only endpoints for denormalized reporting views / materialized views
  for (const v of denormalizedViews) {
    paths[`/public/data/${companySlug}/${v.name}`] = {
      get: {
        summary: `Query denormalized ${v.kind} ${v.name}`,
        description: v.description ?? undefined,
        tags: ['Denormalized Views'],
        security: [{ ApiKeyAuth: [] }],
        parameters: [
          { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
          { name: 'pageSize', in: 'query', schema: { type: 'integer', default: 50, maximum: 500 } },
        ],
        responses: { '200': { description: 'Paginated denormalized records' } },
      },
    };
  }

  return {
    openapi: '3.0.3',
    info: {
      title: `AutoBooks Generated API — ${companySlug}`,
      version: '1.0.0',
      description: `3NF normalized tables + selective denormalized reporting views backed by isolated PostgreSQL schema "${pgSchemaName}".`,
    },
    servers: [{ url: baseUrl }],
    components: {
      securitySchemes: { ApiKeyAuth: { type: 'apiKey', in: 'header', name: 'X-API-Key' } },
      schemas,
    },
    paths,
  };
}

function coerceCellForPg(val: unknown, pgType: string): unknown {
  if (val === null || val === undefined || val === '') return null;
  const u = pgType.toUpperCase();
  if (u === 'INTEGER' || u === 'BIGINT') {
    const n = Number(String(val).replace(/[$,%\s,]/g, ''));
    return Number.isFinite(n) ? Math.trunc(n) : null;
  }
  if (u.startsWith('NUMERIC') || u === 'DOUBLE PRECISION') {
    const n = Number(String(val).replace(/[$,%\s,]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  if (u === 'BOOLEAN') {
    if (typeof val === 'boolean') return val;
    const s = String(val).trim().toLowerCase();
    if (['true', '1', 'yes', 'y'].includes(s)) return true;
    if (['false', '0', 'no', 'n'].includes(s)) return false;
    return null;
  }
  if (u === 'DATE') {
    const s = String(val).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
  }
  if (u === 'TIMESTAMPTZ') {
    const d = new Date(String(val));
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (u === 'JSONB') return typeof val === 'string' ? val : JSON.stringify(val);
  return String(val).trim();
}

function readRowField(row: Record<string, unknown>, col: { name: string; sourceField?: string | null }): unknown {
  if (col.sourceField && row[col.sourceField] !== undefined) return row[col.sourceField];
  if (row[col.name] !== undefined) return row[col.name];
  const stripped = col.name.replace(/_id$/, '');
  const matchKey = Object.keys(row).find((k) => {
    const sk = sanitizeIdent(k);
    return sk === col.name || sk === stripped;
  });
  return matchKey ? row[matchKey] : undefined;
}

/**
 * Executes 3NF DDL + denormalized views/MVs inside the company's isolated PostgreSQL schema,
 * upserts 3NF dimension tables in topological order (resolving surrogate IDs), inserts fact rows
 * with foreign keys, and refreshes materialized views.
 */
export async function loadBlueprintToPostgres(
  pool: pg.Pool,
  pgSchemaName: string,
  tables: TableSpec[],
  denormalizedViews: DenormalizedViewSpec[] = [],
  rows?: Record<string, unknown>[],
): Promise<{ tablesCreated: number; viewsCreated: number; rowsLoaded: number; dimensionCounts: Record<string, number> }> {
  const s = sanitizeIdent(pgSchemaName, 'tenant_workspace');
  const ordered = topoSortTables(tables);
  const ddl = generatePostgresDdl(s, ordered, denormalizedViews);
  const client = await pool.connect();
  let rowsLoaded = 0;
  const dimensionCounts: Record<string, number> = {};

  try {
    await client.query('BEGIN');
    await client.query(ddl);

    // Grant read access on tables, views, and materialized views to restricted reader role
    const roleCheck = await client.query(`SELECT 1 FROM pg_roles WHERE rolname = 'dataflow_reader'`);
    if (roleCheck.rows.length) {
      await client.query(`GRANT USAGE ON SCHEMA "${s}" TO dataflow_reader`);
      await client.query(`GRANT SELECT ON ALL TABLES IN SCHEMA "${s}" TO dataflow_reader`);
    }

    if (rows && rows.length > 0 && ordered.length > 0) {
      const capRows = rows.slice(0, 10000);
      // Map: tableName -> Map<compositeLookupKey, surrogateId>
      const dimLookups = new Map<string, Map<string, number>>();
      const byName = new Map(ordered.map((t) => [t.name, t]));

      // 1. Populate 3NF dimension tables in topological order (parents before children)
      for (const dim of ordered.filter((t) => t.layer === 'dimension')) {
        const natName = dim.naturalKey ?? dim.columns.find((c) => !c.primaryKey && !c.references && c.name !== 'created_at')?.name;
        const natCol = dim.columns.find((c) => c.name === natName);
        if (!natCol) continue;
        const parentFk = dim.columns.find((c) => c.references);
        const parentTable = parentFk?.references ? byName.get(parentFk.references.table) : undefined;
        const parentLookup = parentTable ? dimLookups.get(parentTable.name) : undefined;
        const parentNatCol = parentTable?.columns.find((c) => c.name === parentTable.naturalKey);

        const lookup = new Map<string, number>();
        if (parentFk && parentTable && parentLookup && parentNatCol) {
          // Hierarchical 3NF dimension (e.g. city referencing state_id)
          const pairs = new Map<string, { parentId: number; val: string }>();
          for (const row of capRows) {
            const rawVal = coerceCellForPg(readRowField(row, natCol), natCol.pgType);
            const rawParent = coerceCellForPg(readRowField(row, parentNatCol), parentNatCol.pgType);
            if (rawVal === null || rawParent === null) continue;
            // Find parent ID (may itself be nested under a grandparent)
            let pId = parentLookup.get(String(rawParent));
            if (pId === undefined) {
              // Fallback: match by suffix when parent was keyed by grandparent|parent
              for (const [pk, idVal] of parentLookup.entries()) {
                if (pk.endsWith(`\u0000${String(rawParent)}`)) {
                  pId = idVal;
                  break;
                }
              }
            }
            if (pId === undefined) continue;
            const k = `${pId}\u0000${String(rawVal)}`;
            if (!pairs.has(k)) pairs.set(k, { parentId: pId, val: String(rawVal) });
          }
          for (const [k, item] of pairs.entries()) {
            await client.query(
              `INSERT INTO "${s}"."${dim.name}" ("${parentFk.name}", "${natCol.name}") VALUES ($1, $2) ON CONFLICT DO NOTHING`,
              [item.parentId, item.val],
            );
            const sel = await client.query(
              `SELECT "id" FROM "${s}"."${dim.name}" WHERE "${parentFk.name}" = $1 AND "${natCol.name}" = $2 LIMIT 1`,
              [item.parentId, item.val],
            );
            if (sel.rows[0]) {
              const idNum = Number(sel.rows[0].id);
              lookup.set(k, idNum);
              lookup.set(item.val, idNum);
            }
          }
          dimensionCounts[dim.name] = pairs.size;
        } else {
          // Top-level 3NF dimension (e.g. region, retailer, brand)
          const vals = [...new Set(capRows.map((r) => coerceCellForPg(readRowField(r, natCol), natCol.pgType)).filter((v): v is string | number => v !== null).map(String))];
          for (const v of vals) {
            await client.query(`INSERT INTO "${s}"."${dim.name}" ("${natCol.name}") VALUES ($1) ON CONFLICT DO NOTHING`, [v]);
            const sel = await client.query(`SELECT "id" FROM "${s}"."${dim.name}" WHERE "${natCol.name}" = $1 LIMIT 1`, [v]);
            if (sel.rows[0]) lookup.set(v, Number(sel.rows[0].id));
          }
          dimensionCounts[dim.name] = vals.length;
        }
        dimLookups.set(dim.name, lookup);
      }

      // 2. Populate the primary 3NF fact table using resolved foreign key IDs
      const fact = ordered.find((t) => t.layer === 'fact') ?? ordered[ordered.length - 1];
      const insertCols = fact.columns.filter((c) => !(c.primaryKey && c.name === 'id') && c.name !== 'created_at');
      if (insertCols.length > 0) {
        const colNamesSql = insertCols.map((c) => `"${c.name}"`).join(', ');
        const batchSize = 200;
        for (let i = 0; i < capRows.length; i += batchSize) {
          const chunk = capRows.slice(i, i + batchSize);
          const params: unknown[] = [];
          const valueTuples: string[] = [];
          for (const row of chunk) {
            const placeholders: string[] = [];
            for (const col of insertCols) {
              if (col.references) {
                const dim = byName.get(col.references.table);
                const dimNat = dim?.columns.find((x) => x.name === dim.naturalKey);
                const lookup = dim ? dimLookups.get(dim.name) : undefined;
                const rawVal = dimNat ? coerceCellForPg(readRowField(row, dimNat), dimNat.pgType) : null;
                const fkId = rawVal !== null && lookup ? lookup.get(String(rawVal)) ?? null : null;
                params.push(fkId);
              } else {
                params.push(coerceCellForPg(readRowField(row, col), col.pgType));
              }
              placeholders.push(`$${params.length}`);
            }
            valueTuples.push(`(${placeholders.join(', ')})`);
          }
          const res = await client.query(`INSERT INTO "${s}"."${fact.name}" (${colNamesSql}) VALUES ${valueTuples.join(', ')}`, params);
          rowsLoaded += res.rowCount ?? 0;
        }
      }

      // 3. Refresh any selective denormalized materialized views so they contain the loaded rows
      for (const v of denormalizedViews) {
        if (v.kind === 'MATERIALIZED_VIEW') {
          await client.query(`REFRESH MATERIALIZED VIEW "${s}"."${v.name}"`).catch(() => undefined);
        }
      }
    }

    await client.query('COMMIT');
    return { tablesCreated: ordered.length, viewsCreated: denormalizedViews.length, rowsLoaded, dimensionCounts };
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}
