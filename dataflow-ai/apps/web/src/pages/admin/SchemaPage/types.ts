// Shapes returned by GET /api/v1/admin/schema (apps/api/src/routes/admin/schema.ts + lib/schema.ts).

/** Some catalog arrays arrive as Postgres array literals ("{a,b}") instead of JSON arrays; accept both. */
export type PgArray = string[] | string | null | undefined;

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
  comment?: string | null;
  columns: SchemaColumn[];
  primaryKey: PgArray;
  foreignKeys: { name: string; columns: PgArray; refSchema: string; refTable: string; refColumns: PgArray; definition: string }[];
  uniques: { name: string; definition: string }[];
  checks: { name: string; definition: string }[];
  indexes: { name: string; definition: string; unique: boolean }[];
  definition?: string | null;
}
export interface SchemaDependency {
  dependent: string;
  dependentKind: string;
  source: string;
  columns: PgArray;
}
export interface SchemaModels {
  normalized3nf: string[];
  staging: string[];
  reporting: string[];
  generic: string[];
}
export interface SchemaResponse {
  tables: SchemaTable[];
  dependencies: SchemaDependency[];
  models: SchemaModels;
  readOnly: boolean;
  note?: string;
}

export interface SnapshotItem {
  id: string;
  label: string;
  schemas: string[];
  createdAt: string;
  createdById: string | null;
}
export interface SnapshotDiff {
  addedTables: string[];
  removedTables: string[];
  changedTables: { table: string; addedColumns: string[]; removedColumns: string[]; typeChanges: { column: string; from: string; to: string }[]; nullabilityChanges: string[] }[];
}

export type ModelKey = keyof SchemaModels;
export type ViewMode = '3nf' | 'reporting' | 'all';

export const MODEL_LABELS: Record<ModelKey, string> = {
  normalized3nf: 'Normalized 3NF',
  staging: 'Staging',
  reporting: 'Reporting',
  generic: 'Generic datasets',
};
export const MODEL_ORDER: ModelKey[] = ['normalized3nf', 'staging', 'reporting', 'generic'];

export const ALL_SCHEMAS = ['sales', 'ds', 'app'] as const;

export const READ_ONLY_REASON = 'Schema changes are preview-only; use Schema Migration Simulation';

export function pgArr(v: PgArray): string[] {
  if (!v) return [];
  if (Array.isArray(v)) return v;
  const s = v.trim().replace(/^\{/, '').replace(/\}$/, '');
  if (!s) return [];
  return s.split(',').map((x) => x.trim().replace(/^"(.*)"$/, '$1'));
}

export const tableKey = (t: Pick<SchemaTable, 'schema' | 'name'>) => `${t.schema}.${t.name}`;

export function modelOf(key: string, models: SchemaModels): ModelKey | null {
  for (const m of MODEL_ORDER) if (models[m].includes(key)) return m;
  return null;
}

/** Column names listed in the trailing "(a, b)" group of an index / UNIQUE definition. */
export function definitionColumns(def: string): string[] {
  const m = /\(([^()]*)\)\s*(?:INCLUDE\s*\([^()]*\)\s*)?(?:WHERE[\s\S]*)?$/i.exec(def);
  if (!m) return [];
  return m[1]
    .split(',')
    .map((c) => c.trim().split(/\s+/)[0].replace(/^"(.*)"$/, '$1'))
    .filter(Boolean);
}

export interface ColumnFlags {
  pk: Set<string>;
  fk: Map<string, string>; // column -> referenced schema.table(col)
  unique: Set<string>;
  indexed: Set<string>;
}
export function columnFlags(t: SchemaTable): ColumnFlags {
  const pk = new Set(pgArr(t.primaryKey));
  const fk = new Map<string, string>();
  for (const f of t.foreignKeys) {
    const cols = pgArr(f.columns);
    const refs = pgArr(f.refColumns);
    cols.forEach((c, i) => fk.set(c, `${f.refSchema}.${f.refTable}(${refs[i] ?? refs[0] ?? ''})`));
  }
  const unique = new Set<string>();
  for (const u of t.uniques) {
    const cols = definitionColumns(u.definition);
    if (cols.length === 1) unique.add(cols[0]);
  }
  const indexed = new Set<string>();
  for (const ix of t.indexes) {
    const cols = definitionColumns(ix.definition);
    if (ix.unique && cols.length === 1 && !pk.has(cols[0])) unique.add(cols[0]);
    cols.forEach((c) => indexed.add(c));
  }
  return { pk, fk, unique, indexed };
}

export function kindLabel(k: SchemaTable['kind']) {
  return k === 'materialized_view' ? 'Materialized view' : k === 'view' ? 'View' : 'Table';
}

export function kindIcon(t: SchemaTable, model: ModelKey | null) {
  if (t.kind === 'materialized_view') return 'view_timeline';
  if (t.kind === 'view') return 'visibility';
  if (model === 'staging') return 'move_to_inbox';
  if (model === 'generic') return 'dataset';
  if (t.foreignKeys.length >= 2) return 'table_chart';
  return 'table_rows';
}

/** Reconstructs readable DDL from catalog metadata. It is documentation, never executed. */
export function buildDdl(t: SchemaTable): string {
  const k = tableKey(t);
  const header = ['-- Reconstructed from pg_catalog (read-only introspection).', '-- Documentation only: no DDL is executed from this console.'];
  if (t.kind !== 'table') {
    const kw = t.kind === 'materialized_view' ? 'CREATE MATERIALIZED VIEW' : 'CREATE OR REPLACE VIEW';
    const out = [...header, `${kw} ${k} AS`, (t.definition ?? '-- definition unavailable').trimEnd().replace(/;?\s*$/, ';')];
    const idx = t.indexes.map((i) => `${i.definition};`);
    if (idx.length) out.push('', '-- Indexes', ...idx);
    return out.join('\n');
  }
  const lines = t.columns
    .slice()
    .sort((a, b) => a.position - b.position)
    .map((c) => `  ${c.name} ${c.type}${c.nullable ? '' : ' NOT NULL'}${c.default ? ` DEFAULT ${c.default}` : ''}`);
  const pk = pgArr(t.primaryKey);
  if (pk.length) lines.push(`  PRIMARY KEY (${pk.join(', ')})`);
  for (const u of t.uniques) lines.push(`  CONSTRAINT ${u.name} ${u.definition}`);
  for (const c of t.checks) lines.push(`  CONSTRAINT ${c.name} ${c.definition}`);
  const out = [...header, `CREATE TABLE ${k} (`, lines.join(',\n'), ');'];
  if (t.foreignKeys.length) {
    out.push('', '-- Foreign key lineage constraints');
    for (const f of t.foreignKeys) out.push(`ALTER TABLE ${k}\n  ADD CONSTRAINT ${f.name}\n  ${f.definition};`);
  }
  const idx = t.indexes.filter((i) => !/_pkey$/.test(i.name));
  if (idx.length) {
    out.push('', '-- Indexes');
    for (const i of idx) out.push(`${i.definition};`);
  }
  return out.join('\n');
}
