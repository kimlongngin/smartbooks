import type pg from 'pg';

export interface SchemaColumn {
  name: string;
  type: string;
  nullable: boolean;
  default: string | null;
  position: number;
}
export interface SchemaTable {
  schema: string;
  name: string;
  kind: 'table' | 'view' | 'materialized_view';
  rowCount: number | null;
  rowCountExact: boolean;
  sizeBytes: number;
  comment: string | null;
  columns: SchemaColumn[];
  primaryKey: string[];
  foreignKeys: { name: string; columns: string[]; refSchema: string; refTable: string; refColumns: string[]; definition: string }[];
  uniques: { name: string; definition: string }[];
  checks: { name: string; definition: string }[];
  indexes: { name: string; definition: string; unique: boolean }[];
  definition?: string | null;
}
export interface SchemaDependency {
  dependent: string;
  dependentKind: string;
  source: string;
  columns: string[];
}

const KIND: Record<string, SchemaTable['kind']> = { r: 'table', p: 'table', v: 'view', m: 'materialized_view' };
const qi = (s: string) => `"${s.replace(/"/g, '""')}"`;

export const ALLOWED_SCHEMAS = ['sales', 'ds', 'app'];

/** Read-only catalog introspection (pg_catalog queries only). */
export async function introspect(pool: pg.Pool, schemas: string[], exactCounts = true): Promise<{ tables: SchemaTable[]; dependencies: SchemaDependency[] }> {
  const s = schemas.filter((x) => ALLOWED_SCHEMAS.includes(x));
  const rel = await pool.query(
    `SELECT c.oid, n.nspname AS schema, c.relname AS name, c.relkind AS kind, c.reltuples::bigint AS est,
            pg_total_relation_size(c.oid)::bigint AS size, obj_description(c.oid, 'pg_class') AS comment,
            CASE WHEN c.relkind IN ('v','m') THEN pg_get_viewdef(c.oid, true) END AS definition
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = ANY($1) AND c.relkind IN ('r','p','v','m') ORDER BY 2,3`,
    [s],
  );
  const cols = await pool.query(
    `SELECT a.attrelid AS oid, a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, NOT a.attnotnull AS nullable,
            pg_get_expr(d.adbin, d.adrelid) AS def, a.attnum AS position
     FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     WHERE n.nspname = ANY($1) AND a.attnum > 0 AND NOT a.attisdropped AND c.relkind IN ('r','p','v','m') ORDER BY a.attrelid, a.attnum`,
    [s],
  );
  const cons = await pool.query(
    `SELECT con.conrelid AS oid, con.conname AS name, con.contype AS type, pg_get_constraintdef(con.oid) AS def,
            ARRAY(SELECT attname FROM unnest(con.conkey) k JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k ORDER BY array_position(con.conkey, k))::text[] AS cols,
            rn.nspname AS ref_schema, rc.relname AS ref_table,
            ARRAY(SELECT attname FROM unnest(con.confkey) k JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k ORDER BY array_position(con.confkey, k))::text[] AS ref_cols
     FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     LEFT JOIN pg_class rc ON rc.oid = con.confrelid LEFT JOIN pg_namespace rn ON rn.oid = rc.relnamespace
     WHERE n.nspname = ANY($1)`,
    [s],
  );
  const idx = await pool.query(
    `SELECT i.indrelid AS oid, ic.relname AS name, pg_get_indexdef(i.indexrelid) AS def, i.indisunique AS uniq, i.indisprimary AS prim
     FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = ANY($1)`,
    [s],
  );
  const deps = await pool.query(
    `SELECT DISTINCT dn.nspname || '.' || dv.relname AS dependent, dv.relkind AS dkind, sn.nspname || '.' || st.relname AS source,
            COALESCE(array_agg(DISTINCT a.attname::text) FILTER (WHERE a.attname IS NOT NULL), '{}'::text[]) AS columns
     FROM pg_depend d JOIN pg_rewrite r ON r.oid = d.objid
     JOIN pg_class dv ON dv.oid = r.ev_class JOIN pg_class st ON st.oid = d.refobjid
     JOIN pg_namespace dn ON dn.oid = dv.relnamespace JOIN pg_namespace sn ON sn.oid = st.relnamespace
     LEFT JOIN pg_attribute a ON a.attrelid = d.refobjid AND a.attnum = d.refobjsubid
     WHERE dv.oid <> st.oid AND sn.nspname = ANY($1) AND d.classid = 'pg_rewrite'::regclass
     GROUP BY 1,2,3`,
    [s],
  );
  const tables: SchemaTable[] = [];
  for (const r of rel.rows) {
    const c = cons.rows.filter((x) => x.oid === r.oid);
    let rowCount: number | null = Number(r.est) >= 0 ? Number(r.est) : null;
    let rowCountExact = false;
    if (exactCounts && r.kind !== 'v' && (rowCount === null || rowCount < 2_000_000)) {
      const cnt = await pool.query(`SELECT COUNT(*)::bigint AS n FROM ${qi(r.schema)}.${qi(r.name)}`);
      rowCount = Number(cnt.rows[0].n);
      rowCountExact = true;
    }
    tables.push({
      schema: r.schema,
      name: r.name,
      kind: KIND[r.kind],
      rowCount: r.kind === 'v' ? null : rowCount,
      rowCountExact,
      sizeBytes: Number(r.size),
      comment: r.comment,
      definition: r.definition,
      columns: cols.rows.filter((x) => x.oid === r.oid).map((x) => ({ name: x.name, type: x.type, nullable: x.nullable, default: x.def, position: x.position })),
      primaryKey: c.find((x) => x.type === 'p')?.cols ?? [],
      foreignKeys: c.filter((x) => x.type === 'f').map((x) => ({ name: x.name, columns: x.cols, refSchema: x.ref_schema, refTable: x.ref_table, refColumns: x.ref_cols, definition: x.def })),
      uniques: c.filter((x) => x.type === 'u').map((x) => ({ name: x.name, definition: x.def })),
      checks: c.filter((x) => x.type === 'c').map((x) => ({ name: x.name, definition: x.def })),
      indexes: idx.rows.filter((x) => x.oid === r.oid).map((x) => ({ name: x.name, definition: x.def, unique: x.uniq })),
    });
  }
  return {
    tables,
    dependencies: deps.rows.map((d) => ({ dependent: d.dependent, dependentKind: KIND[d.dkind] ?? d.dkind, source: d.source, columns: d.columns })),
  };
}

// ───────── Snapshot comparison ─────────

export interface SnapshotDiff {
  addedTables: string[];
  removedTables: string[];
  changedTables: { table: string; addedColumns: string[]; removedColumns: string[]; typeChanges: { column: string; from: string; to: string }[]; nullabilityChanges: string[] }[];
}

export function diffSnapshots(a: { tables: SchemaTable[] }, b: { tables: SchemaTable[] }): SnapshotDiff {
  const key = (t: SchemaTable) => `${t.schema}.${t.name}`;
  const ma = new Map(a.tables.map((t) => [key(t), t]));
  const mb = new Map(b.tables.map((t) => [key(t), t]));
  const diff: SnapshotDiff = { addedTables: [], removedTables: [], changedTables: [] };
  for (const k of mb.keys()) if (!ma.has(k)) diff.addedTables.push(k);
  for (const k of ma.keys()) if (!mb.has(k)) diff.removedTables.push(k);
  for (const [k, ta] of ma) {
    const tb = mb.get(k);
    if (!tb) continue;
    const ca = new Map(ta.columns.map((c) => [c.name, c]));
    const cb = new Map(tb.columns.map((c) => [c.name, c]));
    const ch = {
      table: k,
      addedColumns: [...cb.keys()].filter((c) => !ca.has(c)),
      removedColumns: [...ca.keys()].filter((c) => !cb.has(c)),
      typeChanges: [...ca.values()].filter((c) => cb.has(c.name) && cb.get(c.name)!.type !== c.type).map((c) => ({ column: c.name, from: c.type, to: cb.get(c.name)!.type })),
      nullabilityChanges: [...ca.values()].filter((c) => cb.has(c.name) && cb.get(c.name)!.nullable !== c.nullable).map((c) => c.name),
    };
    if (ch.addedColumns.length || ch.removedColumns.length || ch.typeChanges.length || ch.nullabilityChanges.length) diff.changedTables.push(ch);
  }
  return diff;
}

// ───────── Static migration analysis ─────────

export interface ParsedChange {
  statement: string;
  action: string; // DROP_COLUMN | RENAME_COLUMN | ALTER_TYPE | ADD_COLUMN | SET_NOT_NULL | DROP_TABLE | RENAME_TABLE | DROP_VIEW | CREATE_OR_REPLACE_VIEW | CREATE_TABLE | CREATE_INDEX | DATA_MODIFICATION | DROP_CONSTRAINT | UNKNOWN
  object: string | null; // schema.table
  column?: string;
  detail?: string;
}

/** Splits SQL on semicolons outside quotes/dollar-quotes/comments. */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let cur = '';
  let i = 0;
  let quote: string | null = null;
  while (i < sql.length) {
    const ch = sql[i];
    if (!quote && ch === '-' && sql[i + 1] === '-') {
      const nl = sql.indexOf('\n', i);
      i = nl === -1 ? sql.length : nl + 1;
      continue;
    }
    if (!quote && ch === '/' && sql[i + 1] === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      continue;
    }
    if (!quote && ch === '$') {
      const m = /^\$[A-Za-z_]*\$/.exec(sql.slice(i));
      if (m) {
        const end = sql.indexOf(m[0], i + m[0].length);
        const stop = end === -1 ? sql.length : end + m[0].length;
        cur += sql.slice(i, stop);
        i = stop;
        continue;
      }
    }
    if (quote) {
      cur += ch;
      if (ch === quote) quote = sql[i + 1] === quote ? (cur += sql[++i], quote) : null;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') quote = ch;
    if (ch === ';') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else cur += ch;
    i++;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const ID = `((?:"[^"]+"|[A-Za-z_][\\w$]*)(?:\\.(?:"[^"]+"|[A-Za-z_][\\w$]*))?)`;
const unq = (s: string) =>
  s
    .split('.')
    .map((p) => p.replace(/^"|"$/g, ''))
    .join('.');
const qualify = (s: string) => (unq(s).includes('.') ? unq(s) : `public.${unq(s)}`);

export function parseMigration(sql: string): ParsedChange[] {
  const changes: ParsedChange[] = [];
  for (const stmt of splitStatements(sql)) {
    const s = stmt.replace(/\s+/g, ' ').trim();
    let m: RegExpExecArray | null;
    if ((m = new RegExp(`^ALTER TABLE (?:IF EXISTS )?(?:ONLY )?${ID} (.+)$`, 'i').exec(s))) {
      const table = qualify(m[1]);
      for (const action of m[2].split(/,(?![^(]*\))/)) {
        const a = action.trim();
        let x: RegExpExecArray | null;
        if ((x = /^DROP (?:COLUMN )?(?:IF EXISTS )?("?[\w$]+"?)/i.exec(a)) && !/^DROP CONSTRAINT/i.test(a)) changes.push({ statement: stmt, action: 'DROP_COLUMN', object: table, column: unq(x[1]) });
        else if ((x = /^RENAME (?:COLUMN )?("?[\w$]+"?) TO ("?[\w$]+"?)/i.exec(a)) && !/^RENAME TO/i.test(a)) changes.push({ statement: stmt, action: 'RENAME_COLUMN', object: table, column: unq(x[1]), detail: `→ ${unq(x[2])}` });
        else if ((x = /^RENAME TO ("?[\w$]+"?)/i.exec(a))) changes.push({ statement: stmt, action: 'RENAME_TABLE', object: table, detail: `→ ${unq(x[1])}` });
        else if ((x = /^ALTER (?:COLUMN )?("?[\w$]+"?) (?:SET DATA )?TYPE (.+)$/i.exec(a))) changes.push({ statement: stmt, action: 'ALTER_TYPE', object: table, column: unq(x[1]), detail: x[2] });
        else if ((x = /^ALTER (?:COLUMN )?("?[\w$]+"?) SET NOT NULL/i.exec(a))) changes.push({ statement: stmt, action: 'SET_NOT_NULL', object: table, column: unq(x[1]) });
        else if ((x = /^ADD (?:COLUMN )?(?:IF NOT EXISTS )?("?[\w$]+"?) (.+)$/i.exec(a)) && !/^ADD (CONSTRAINT|PRIMARY|UNIQUE|FOREIGN|CHECK)/i.test(a))
          changes.push({ statement: stmt, action: 'ADD_COLUMN', object: table, column: unq(x[1]), detail: x[2] });
        else if ((x = /^DROP CONSTRAINT (?:IF EXISTS )?("?[\w$]+"?)/i.exec(a))) changes.push({ statement: stmt, action: 'DROP_CONSTRAINT', object: table, detail: unq(x[1]) });
        else changes.push({ statement: stmt, action: 'UNKNOWN', object: table, detail: a });
      }
    } else if ((m = new RegExp(`^DROP (TABLE|VIEW|MATERIALIZED VIEW) (?:IF EXISTS )?${ID}`, 'i').exec(s))) {
      changes.push({ statement: stmt, action: m[1].toUpperCase() === 'TABLE' ? 'DROP_TABLE' : 'DROP_VIEW', object: qualify(m[2]), detail: /CASCADE/i.test(s) ? 'CASCADE' : undefined });
    } else if ((m = new RegExp(`^CREATE (?:OR REPLACE )?(VIEW|MATERIALIZED VIEW) (?:IF NOT EXISTS )?${ID}`, 'i').exec(s))) {
      changes.push({ statement: stmt, action: 'CREATE_OR_REPLACE_VIEW', object: qualify(m[2]) });
    } else if ((m = new RegExp(`^CREATE TABLE (?:IF NOT EXISTS )?${ID}`, 'i').exec(s))) {
      changes.push({ statement: stmt, action: 'CREATE_TABLE', object: qualify(m[1]) });
    } else if ((m = new RegExp(`^CREATE (?:UNIQUE )?INDEX (CONCURRENTLY )?(?:IF NOT EXISTS )?(?:"?[\\w$]+"? )?ON (?:ONLY )?${ID}`, 'i').exec(s))) {
      changes.push({ statement: stmt, action: 'CREATE_INDEX', object: qualify(m[2]), detail: m[1] ? 'CONCURRENTLY' : 'blocking' });
    } else if ((m = new RegExp(`^(INSERT INTO|UPDATE|DELETE FROM|TRUNCATE(?: TABLE)?) ${ID}`, 'i').exec(s))) {
      changes.push({ statement: stmt, action: 'DATA_MODIFICATION', object: qualify(m[2]), detail: m[1].toUpperCase() });
    } else {
      changes.push({ statement: stmt, action: 'UNKNOWN', object: null });
    }
  }
  return changes;
}

/** Which physical columns each dashboard-engine field depends on (sales 3NF reporting path). */
export const SALES_FIELD_DEPENDENCIES: Record<string, string[]> = {
  'metric:total_sales': ['sales.sale.total_sales', 'sales.v_sale_detail.total_sales', 'sales.monthly_sales_agg.total_sales', 'sales.v_monthly_sales.total_sales'],
  'metric:operating_profit': ['sales.sale.operating_profit', 'sales.v_sale_detail.operating_profit', 'sales.monthly_sales_agg.operating_profit', 'sales.v_monthly_sales.operating_profit'],
  'metric:operating_margin': ['sales.sale.operating_profit', 'sales.sale.total_sales', 'sales.v_sale_detail.operating_profit', 'sales.v_sale_detail.total_sales'],
  'metric:units_sold': ['sales.sale.units_sold', 'sales.v_sale_detail.units_sold', 'sales.monthly_sales_agg.units_sold', 'sales.v_monthly_sales.units_sold'],
  'metric:record_count': ['sales.sale.sale_id', 'sales.monthly_sales_agg.record_count'],
  'metric:avg_price_per_unit': ['sales.sale.total_sales', 'sales.sale.units_sold'],
  'dimension:month': ['sales.sale.invoice_date', 'sales.v_sale_detail.invoice_date', 'sales.monthly_sales_agg.sales_month', 'sales.v_monthly_sales.sales_month'],
  'dimension:year': ['sales.sale.invoice_date', 'sales.v_sale_detail.invoice_date', 'sales.monthly_sales_agg.sales_month'],
  'dimension:region': ['sales.region.region_name', 'sales.state.region_id', 'sales.v_sale_detail.region', 'sales.v_monthly_sales.region'],
  'dimension:state': ['sales.state.state_name', 'sales.city.state_id', 'sales.v_sale_detail.state', 'sales.v_monthly_sales.state', 'sales.monthly_sales_agg.state_id'],
  'dimension:city': ['sales.city.city_name', 'sales.sale.city_id', 'sales.v_sale_detail.city'],
  'dimension:retailer': ['sales.retailer.retailer_name', 'sales.sale.retailer_id', 'sales.v_sale_detail.retailer', 'sales.v_monthly_sales.retailer', 'sales.monthly_sales_agg.retailer_id'],
  'dimension:beverage_brand': ['sales.beverage_brand.brand_name', 'sales.sale.brand_id', 'sales.v_sale_detail.beverage_brand', 'sales.v_monthly_sales.beverage_brand', 'sales.monthly_sales_agg.brand_id'],
  'records': ['sales.v_sale_detail'],
};
