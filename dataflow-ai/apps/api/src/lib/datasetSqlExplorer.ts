import type pg from 'pg';
import { introspect, type SchemaTable } from './schema';

export interface SqlStatementOption {
  id: string;
  label: string;
  category: 'DDL' | 'DQL' | 'DML';
  description: string;
  sql: string;
}

export interface ExplorerTable {
  id: string;
  schema: string;
  name: string;
  kind: 'table' | 'view' | 'materialized_view';
  role: 'fact' | 'dimension' | 'view' | 'storage';
  rowCount: number | null;
  columns: {
    name: string;
    type: string;
    nullable: boolean;
    default: string | null;
    isPrimaryKey: boolean;
    foreignKeyRef: string | null;
  }[];
  primaryKey: string[];
  foreignKeys: { name: string; columns: string[]; refSchema: string; refTable: string; refColumns: string[]; definition: string }[];
  indexes: { name: string; definition: string; unique: boolean }[];
  createSql: string;
  sampleColumns: string[];
  sampleRows: Record<string, unknown>[];
}

export interface DatasetSqlExplorerPayload {
  dataset: {
    id: string;
    name: string;
    storageKind: string;
    classification: string;
    rowCount: number;
    columnCount: number;
    normalizationLevel: string;
  };
  tables: ExplorerTable[];
  fullSchemaDdl: string;
  statements: SqlStatementOption[];
}

const qi = (s: string) => `"${s.replace(/"/g, '""')}"`;

function slugIdent(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return cleaned ? (/^[0-9]/.test(cleaned) ? `t_${cleaned}` : cleaned).slice(0, 48) : 'dataset_table';
}

function mapToPgType(inferredType: string): string {
  switch (inferredType.toLowerCase()) {
    case 'integer':
    case 'int':
      return 'INTEGER';
    case 'number':
    case 'numeric':
    case 'float':
    case 'decimal':
    case 'currency':
    case 'percentage':
      return 'NUMERIC(18, 4)';
    case 'boolean':
    case 'bool':
      return 'BOOLEAN';
    case 'date':
      return 'DATE';
    case 'datetime':
    case 'timestamp':
      return 'TIMESTAMPTZ';
    default:
      return 'TEXT';
  }
}

function buildCreateTableSql(t: SchemaTable): string {
  if (t.kind === 'view' || t.kind === 'materialized_view') {
    const kw = t.kind === 'materialized_view' ? 'MATERIALIZED VIEW' : 'VIEW';
    const def = (t.definition ?? '').trim().replace(/;+$/, '');
    return `CREATE OR REPLACE ${kw} ${qi(t.schema)}.${qi(t.name)} AS\n${def || 'SELECT 1'};`;
  }

  const lines: string[] = [];
  for (const col of t.columns) {
    let line = `  ${qi(col.name)} ${col.type}`;
    if (col.default) line += ` DEFAULT ${col.default}`;
    if (!col.nullable) line += ' NOT NULL';
    lines.push(line);
  }
  if (t.primaryKey.length > 0) {
    lines.push(`  PRIMARY KEY (${t.primaryKey.map(qi).join(', ')})`);
  }
  for (const uq of t.uniques) {
    lines.push(`  CONSTRAINT ${qi(uq.name)} ${uq.definition}`);
  }
  for (const fk of t.foreignKeys) {
    lines.push(`  CONSTRAINT ${qi(fk.name)} ${fk.definition}`);
  }
  for (const ck of t.checks) {
    lines.push(`  CONSTRAINT ${qi(ck.name)} ${ck.definition}`);
  }

  const ddlParts = [`CREATE TABLE IF NOT EXISTS ${qi(t.schema)}.${qi(t.name)} (\n${lines.join(',\n')}\n);`];
  for (const idx of t.indexes) {
    if (!idx.definition.includes('PRIMARY KEY') && !idx.name.endsWith('_pkey')) {
      ddlParts.push(`${idx.definition};`);
    }
  }
  return ddlParts.join('\n');
}

function toExplorerTable(
  t: SchemaTable,
  role: ExplorerTable['role'],
  sampleColumns: string[],
  sampleRows: Record<string, unknown>[],
  overrideRowCount?: number | null,
): ExplorerTable {
  const pkSet = new Set(t.primaryKey);
  const fkMap = new Map<string, string>();
  for (const fk of t.foreignKeys) {
    fk.columns.forEach((c, idx) => {
      const refCol = fk.refColumns[idx] ?? fk.refColumns[0] ?? 'id';
      fkMap.set(c, `${fk.refSchema}.${fk.refTable}(${refCol})`);
    });
  }
  return {
    id: `${t.schema}.${t.name}`,
    schema: t.schema,
    name: t.name,
    kind: t.kind,
    role,
    rowCount: overrideRowCount !== undefined ? overrideRowCount : t.rowCount,
    columns: t.columns.map((c) => ({
      name: c.name,
      type: c.type,
      nullable: c.nullable,
      default: c.default,
      isPrimaryKey: pkSet.has(c.name),
      foreignKeyRef: fkMap.get(c.name) ?? null,
    })),
    primaryKey: t.primaryKey,
    foreignKeys: t.foreignKeys,
    indexes: t.indexes,
    createSql: buildCreateTableSql(t),
    sampleColumns,
    sampleRows,
  };
}

export async function buildDatasetSqlExplorer(
  pool: pg.Pool,
  ds: {
    id: string;
    name: string;
    storageKind: string;
    classification: string;
    rowCount: number;
    columnCount: number;
    columns: { normalizedName: string; sourceName: string; inferredType: string; semanticRole: string | null; distinctCount: number | null; nullCount: number | null }[];
  },
): Promise<DatasetSqlExplorerPayload> {
  if (ds.storageKind === 'sales_3nf') {
    const { tables: pgTables } = await introspect(pool, ['sales'], false);
    const explorerTables: ExplorerTable[] = [];

    for (const t of pgTables) {
      const hasDatasetId = t.columns.some((c) => c.name === 'dataset_id');
      const role: ExplorerTable['role'] =
        t.kind !== 'table' ? 'view' : t.name.includes('sale') || t.name.includes('fact') || t.foreignKeys.length >= 2 ? 'fact' : 'dimension';

      let sampleRows: Record<string, unknown>[] = [];
      let rowCount = t.rowCount;
      try {
        if (hasDatasetId) {
          const [cntRes, rowsRes] = await Promise.all([
            pool.query(`SELECT COUNT(*)::bigint AS n FROM ${qi(t.schema)}.${qi(t.name)} WHERE dataset_id = $1`, [ds.id]),
            pool.query(`SELECT * FROM ${qi(t.schema)}.${qi(t.name)} WHERE dataset_id = $1 LIMIT 15`, [ds.id]),
          ]);
          rowCount = Number(cntRes.rows[0]?.n ?? 0);
          sampleRows = rowsRes.rows;
        } else {
          const [cntRes, rowsRes] = await Promise.all([
            pool.query(`SELECT COUNT(*)::bigint AS n FROM ${qi(t.schema)}.${qi(t.name)}`),
            pool.query(`SELECT * FROM ${qi(t.schema)}.${qi(t.name)} LIMIT 15`),
          ]);
          rowCount = Number(cntRes.rows[0]?.n ?? 0);
          sampleRows = rowsRes.rows;
        }
      } catch {
        sampleRows = [];
      }

      const sampleColumns = sampleRows.length > 0 ? Object.keys(sampleRows[0]) : t.columns.map((c) => c.name);
      explorerTables.push(toExplorerTable(t, role, sampleColumns, sampleRows, rowCount));
    }

    // Sort: fact first, then dimensions, then views
    const order = { fact: 0, dimension: 1, storage: 2, view: 3 };
    explorerTables.sort((a, b) => order[a.role] - order[b.role] || a.name.localeCompare(b.name));

    const fullSchemaDdl = [
      `-- ============================================================`,
      `-- AutoBooks 3NF PostgreSQL Schema DDL`,
      `-- Dataset: ${ds.name} (${ds.id})`,
      `-- ============================================================`,
      `CREATE SCHEMA IF NOT EXISTS sales;`,
      '',
      ...explorerTables.filter((t) => t.kind === 'table').map((t) => t.createSql),
      '',
      ...explorerTables.filter((t) => t.kind !== 'table').map((t) => t.createSql),
    ].join('\n\n');

    const factTable = explorerTables.find((t) => t.role === 'fact') ?? explorerTables[0];
    const viewTable = explorerTables.find((t) => t.kind === 'view');

    const statements: SqlStatementOption[] = [
      {
        id: 'ddl_all',
        label: 'CREATE TABLE (Full 3NF DDL)',
        category: 'DDL',
        description: 'Complete PostgreSQL 3NF table definitions, primary keys, foreign keys, indexes, and views.',
        sql: fullSchemaDdl,
      },
      {
        id: 'select_joined',
        label: 'SELECT (3NF Joined View)',
        category: 'DQL',
        description: 'Query normalized sales records joined across dimension tables for this dataset.',
        sql: viewTable
          ? `SELECT *\nFROM ${qi(viewTable.schema)}.${qi(viewTable.name)}\nWHERE dataset_id = '${ds.id}'\nORDER BY invoice_date DESC\nLIMIT 100;`
          : `SELECT *\nFROM ${qi(factTable?.schema ?? 'sales')}.${qi(factTable?.name ?? 'sales_transactions')}\nWHERE dataset_id = '${ds.id}'\nLIMIT 100;`,
      },
      {
        id: 'select_kpi',
        label: 'SELECT (KPI Aggregation)',
        category: 'DQL',
        description: 'Executive summary grouping revenue, profit, margin, and units by region and brand.',
        sql: `SELECT\n  region,\n  beverage_brand,\n  COUNT(*) AS transactions,\n  SUM(units_sold) AS total_units,\n  ROUND(SUM(total_sales)::numeric, 2) AS total_revenue,\n  ROUND(SUM(operating_profit)::numeric, 2) AS total_profit,\n  ROUND((SUM(operating_profit) / NULLIF(SUM(total_sales), 0) * 100)::numeric, 2) AS margin_pct\nFROM sales.v_sale_detail\nWHERE dataset_id = '${ds.id}'\nGROUP BY region, beverage_brand\nORDER BY total_revenue DESC;`,
      },
      {
        id: 'insert_sample',
        label: 'INSERT INTO (Template)',
        category: 'DML',
        description: 'Parameterized INSERT statement targeting the 3NF fact table.',
        sql: factTable
          ? `INSERT INTO ${qi(factTable.schema)}.${qi(factTable.name)} (\n  ${factTable.columns
              .filter((c) => !c.default?.includes('nextval') && c.name !== 'id')
              .map((c) => qi(c.name))
              .join(',\n  ')}\n)\nVALUES (\n  ${factTable.columns
              .filter((c) => !c.default?.includes('nextval') && c.name !== 'id')
              .map((c) => (c.name === 'dataset_id' ? `'${ds.id}'` : `/* ${c.type} */ NULL`))
              .join(',\n  ')}\n)\nRETURNING *;`
          : '-- Fact table not found',
      },
      {
        id: 'update_sample',
        label: 'UPDATE (Template)',
        category: 'DML',
        description: 'Safe scoped UPDATE statement filtered by dataset_id and primary key.',
        sql: factTable
          ? `UPDATE ${qi(factTable.schema)}.${qi(factTable.name)}\nSET updated_at = NOW()\nWHERE dataset_id = '${ds.id}'\n  AND ${qi(factTable.primaryKey[0] ?? 'id')} = /* target_id */;`
          : '-- Fact table not found',
      },
      {
        id: 'create_mv',
        label: 'CREATE MATERIALIZED VIEW',
        category: 'DDL',
        description: 'Pre-aggregated materialized view for sub-10ms BI dashboard queries.',
        sql: `CREATE MATERIALIZED VIEW IF NOT EXISTS sales.mv_${slugIdent(ds.name)}_monthly AS\nSELECT\n  DATE_TRUNC('month', invoice_date)::date AS month,\n  region,\n  SUM(total_sales) AS revenue,\n  SUM(operating_profit) AS profit,\n  SUM(units_sold) AS units\nFROM sales.v_sale_detail\nWHERE dataset_id = '${ds.id}'\nGROUP BY 1, 2\nWITH DATA;\n\nCREATE INDEX IF NOT EXISTS idx_mv_${slugIdent(ds.name)}_month\n  ON sales.mv_${slugIdent(ds.name)}_monthly (month, region);`,
      },
      {
        id: 'drop_ddl',
        label: 'DROP TABLE (Cleanup)',
        category: 'DDL',
        description: 'Reverse-dependency DROP statements for recreating the schema cleanly.',
        sql: [...explorerTables]
          .reverse()
          .map((t) => `DROP ${t.kind === 'table' ? 'TABLE' : t.kind === 'materialized_view' ? 'MATERIALIZED VIEW' : 'VIEW'} IF EXISTS ${qi(t.schema)}.${qi(t.name)} CASCADE;`)
          .join('\n'),
      },
    ];

    return {
      dataset: {
        id: ds.id,
        name: ds.name,
        storageKind: ds.storageKind,
        classification: ds.classification,
        rowCount: ds.rowCount,
        columnCount: ds.columnCount,
        normalizationLevel: '3NF (Live PostgreSQL Sales Schema)',
      },
      tables: explorerTables,
      fullSchemaDdl,
      statements,
    };
  }

  // Generic dataset: synthesize a clean 3NF schema from its DatasetColumn[] + expose live ds.dataset_rows
  const baseSlug = slugIdent(ds.name);
  const dimCols = ds.columns.filter(
    (c) =>
      (c.semanticRole === 'dimension' || c.inferredType === 'string' || c.inferredType === 'text') &&
      (c.distinctCount ?? 999) > 1 &&
      (c.distinctCount ?? 999) <= Math.max(50, Math.floor(ds.rowCount * 0.4)),
  ).slice(0, 4);

  const dimTables: ExplorerTable[] = dimCols.map((col) => {
    const tblName = `dim_${slugIdent(col.normalizedName)}`;
    const createSql = [
      `CREATE TABLE IF NOT EXISTS ds.${qi(tblName)} (`,
      `  ${qi('id')} BIGSERIAL PRIMARY KEY,`,
      `  ${qi(col.normalizedName)} ${mapToPgType(col.inferredType)} NOT NULL UNIQUE,`,
      `  ${qi('created_at')} TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
      `);`,
    ].join('\n');
    return {
      id: `ds.${tblName}`,
      schema: 'ds',
      name: tblName,
      kind: 'table',
      role: 'dimension',
      rowCount: col.distinctCount ?? null,
      columns: [
        { name: 'id', type: 'BIGSERIAL', nullable: false, default: 'nextval(...)', isPrimaryKey: true, foreignKeyRef: null },
        { name: col.normalizedName, type: mapToPgType(col.inferredType), nullable: false, default: null, isPrimaryKey: false, foreignKeyRef: null },
        { name: 'created_at', type: 'TIMESTAMPTZ', nullable: false, default: 'NOW()', isPrimaryKey: false, foreignKeyRef: null },
      ],
      primaryKey: ['id'],
      foreignKeys: [],
      indexes: [{ name: `${tblName}_${col.normalizedName}_key`, definition: `CREATE UNIQUE INDEX ${tblName}_${col.normalizedName}_key ON ds.${qi(tblName)} (${qi(col.normalizedName)})`, unique: true }],
      createSql,
      sampleColumns: [],
      sampleRows: [],
    };
  });

  const dimColSet = new Set(dimCols.map((c) => c.normalizedName));
  const factName = `fact_${baseSlug}`;
  const factCols: ExplorerTable['columns'] = [
    { name: 'id', type: 'BIGSERIAL', nullable: false, default: 'nextval(...)', isPrimaryKey: true, foreignKeyRef: null },
    { name: 'dataset_id', type: 'UUID', nullable: false, default: null, isPrimaryKey: false, foreignKeyRef: 'app.datasets(id)' },
  ];
  const factFks: ExplorerTable['foreignKeys'] = [];

  for (const col of ds.columns) {
    if (dimColSet.has(col.normalizedName)) {
      const refTable = `dim_${slugIdent(col.normalizedName)}`;
      const fkCol = `${slugIdent(col.normalizedName)}_id`;
      factCols.push({ name: fkCol, type: 'BIGINT', nullable: (col.nullCount ?? 0) > 0, default: null, isPrimaryKey: false, foreignKeyRef: `ds.${refTable}(id)` });
      factFks.push({
        name: `fk_${factName}_${fkCol}`,
        columns: [fkCol],
        refSchema: 'ds',
        refTable,
        refColumns: ['id'],
        definition: `FOREIGN KEY (${qi(fkCol)}) REFERENCES ds.${qi(refTable)} (${qi('id')})`,
      });
    } else {
      factCols.push({
        name: col.normalizedName,
        type: mapToPgType(col.inferredType),
        nullable: (col.nullCount ?? 0) > 0,
        default: null,
        isPrimaryKey: false,
        foreignKeyRef: null,
      });
    }
  }
  factCols.push({ name: 'loaded_at', type: 'TIMESTAMPTZ', nullable: false, default: 'NOW()', isPrimaryKey: false, foreignKeyRef: null });

  const factLines = [
    ...factCols.map((c) => `  ${qi(c.name)} ${c.type}${c.default && c.type !== 'BIGSERIAL' ? ` DEFAULT ${c.default}` : ''}${!c.nullable ? ' NOT NULL' : ''}`),
    `  PRIMARY KEY (${qi('id')})`,
    ...factFks.map((fk) => `  CONSTRAINT ${qi(fk.name)} ${fk.definition}`),
  ];
  const factCreateSql = [
    `CREATE TABLE IF NOT EXISTS ds.${qi(factName)} (\n${factLines.join(',\n')}\n);`,
    `CREATE INDEX IF NOT EXISTS ${qi(`idx_${factName}_dataset`)} ON ds.${qi(factName)} (${qi('dataset_id')});`,
  ].join('\n');

  // Pull real sample rows from ds.dataset_rows
  let liveSampleRows: Record<string, unknown>[] = [];
  let liveRowCount = ds.rowCount;
  try {
    const [cntRes, rowsRes] = await Promise.all([
      pool.query(`SELECT COUNT(*)::bigint AS n FROM ds.dataset_rows WHERE dataset_id = $1`, [ds.id]),
      pool.query(`SELECT source_row_number AS row_number, data FROM ds.dataset_rows WHERE dataset_id = $1 ORDER BY source_row_number ASC LIMIT 15`, [ds.id]),
    ]);
    liveRowCount = Number(cntRes.rows[0]?.n ?? ds.rowCount);
    liveSampleRows = rowsRes.rows.map((r) => ({ row_number: r.row_number, ...(r.data as Record<string, unknown>) }));
  } catch {
    liveSampleRows = [];
  }
  const sampleCols = liveSampleRows.length > 0 ? Object.keys(liveSampleRows[0]) : ds.columns.map((c) => c.normalizedName);

  const factTable: ExplorerTable = {
    id: `ds.${factName}`,
    schema: 'ds',
    name: factName,
    kind: 'table',
    role: 'fact',
    rowCount: liveRowCount,
    columns: factCols,
    primaryKey: ['id'],
    foreignKeys: factFks,
    indexes: [{ name: `idx_${factName}_dataset`, definition: `CREATE INDEX idx_${factName}_dataset ON ds.${qi(factName)} (dataset_id)`, unique: false }],
    createSql: factCreateSql,
    sampleColumns: sampleCols,
    sampleRows: liveSampleRows,
  };

  // Join view SQL
  const joinClauses = dimCols
    .map((c, idx) => `  LEFT JOIN ds.${qi(`dim_${slugIdent(c.normalizedName)}`)} d${idx + 1} ON f.${qi(`${slugIdent(c.normalizedName)}_id`)} = d${idx + 1}.id`)
    .join('\n');
  const selectFields = ds.columns
    .map((c) => {
      const dimIdx = dimCols.findIndex((dc) => dc.normalizedName === c.normalizedName);
      return dimIdx >= 0 ? `  d${dimIdx + 1}.${qi(c.normalizedName)}` : `  f.${qi(c.normalizedName)}`;
    })
    .join(',\n');

  const viewSql = `CREATE OR REPLACE VIEW ds.${qi(`v_${baseSlug}`)} AS\nSELECT\n  f.id,\n  f.dataset_id,\n${selectFields}\nFROM ds.${qi(factName)} f${joinClauses ? `\n${joinClauses}` : ''};`;

  const explorerTables: ExplorerTable[] = [factTable, ...dimTables];

  const fullSchemaDdl = [
    `-- ============================================================`,
    `-- AutoBooks 3NF Normalized PostgreSQL DDL`,
    `-- Dataset: ${ds.name} (${ds.id})`,
    `-- ============================================================`,
    `CREATE SCHEMA IF NOT EXISTS ds;`,
    '',
    ...dimTables.map((t) => t.createSql),
    '',
    factCreateSql,
    '',
    viewSql,
  ].join('\n\n');

  const numericCol = ds.columns.find((c) => ['number', 'numeric', 'integer', 'currency', 'float', 'decimal'].includes(c.inferredType.toLowerCase()));
  const groupCol = dimCols[0] ?? ds.columns[0];

  const statements: SqlStatementOption[] = [
    {
      id: 'ddl_all',
      label: 'CREATE TABLE (Full 3NF DDL)',
      category: 'DDL',
      description: '3NF normalized dimension tables, fact table with foreign keys, index, and joined view.',
      sql: fullSchemaDdl,
    },
    {
      id: 'select_live',
      label: 'SELECT (Live JSONB Rows)',
      category: 'DQL',
      description: 'Query the live rows currently committed in ds.dataset_rows for this dataset.',
      sql: `SELECT\n  source_row_number,\n${ds.columns.map((c) => `  data->>'${c.normalizedName}' AS ${qi(c.normalizedName)}`).join(',\n')}\nFROM ds.dataset_rows\nWHERE dataset_id = '${ds.id}'\nORDER BY source_row_number ASC\nLIMIT 100;`,
    },
    {
      id: 'select_joined',
      label: 'SELECT (3NF Joined)',
      category: 'DQL',
      description: 'Select records from the 3NF normalized fact and dimension tables.',
      sql: `SELECT\n  f.id,\n${selectFields}\nFROM ds.${qi(factName)} f${joinClauses ? `\n${joinClauses}` : ''}\nWHERE f.dataset_id = '${ds.id}'\nLIMIT 100;`,
    },
    {
      id: 'select_kpi',
      label: 'SELECT (KPI Aggregation)',
      category: 'DQL',
      description: 'Group and aggregate numeric metrics directly in PostgreSQL.',
      sql: groupCol && numericCol
        ? `SELECT\n  data->>'${groupCol.normalizedName}' AS ${qi(groupCol.normalizedName)},\n  COUNT(*) AS record_count,\n  ROUND(SUM(NULLIF(data->>'${numericCol.normalizedName}', '')::numeric), 2) AS total_${slugIdent(numericCol.normalizedName)},\n  ROUND(AVG(NULLIF(data->>'${numericCol.normalizedName}', '')::numeric), 2) AS avg_${slugIdent(numericCol.normalizedName)}\nFROM ds.dataset_rows\nWHERE dataset_id = '${ds.id}'\nGROUP BY 1\nORDER BY 3 DESC NULLS LAST;`
        : `SELECT COUNT(*) AS total_rows\nFROM ds.dataset_rows\nWHERE dataset_id = '${ds.id}';`,
    },
    {
      id: 'insert_sample',
      label: 'INSERT INTO (Template)',
      category: 'DML',
      description: 'Insert a new record into the 3NF fact table.',
      sql: `INSERT INTO ds.${qi(factName)} (\n  ${factCols
        .filter((c) => c.name !== 'id' && c.name !== 'loaded_at')
        .map((c) => qi(c.name))
        .join(',\n  ')}\n)\nVALUES (\n  ${factCols
        .filter((c) => c.name !== 'id' && c.name !== 'loaded_at')
        .map((c) => (c.name === 'dataset_id' ? `'${ds.id}'` : `/* ${c.type} */ NULL`))
        .join(',\n  ')}\n)\nRETURNING *;`,
    },
    {
      id: 'create_view',
      label: 'CREATE VIEW (3NF)',
      category: 'DDL',
      description: 'Unified analytical view joining the 3NF fact and dimension tables.',
      sql: viewSql,
    },
    {
      id: 'drop_ddl',
      label: 'DROP TABLE (Cleanup)',
      category: 'DDL',
      description: 'Drop the 3NF view, fact table, and dimension tables safely.',
      sql: [
        `DROP VIEW IF EXISTS ds.${qi(`v_${baseSlug}`)} CASCADE;`,
        `DROP TABLE IF EXISTS ds.${qi(factName)} CASCADE;`,
        ...dimTables.map((t) => `DROP TABLE IF EXISTS ds.${qi(t.name)} CASCADE;`),
      ].join('\n'),
    },
  ];

  return {
    dataset: {
      id: ds.id,
      name: ds.name,
      storageKind: ds.storageKind,
      classification: ds.classification,
      rowCount: liveRowCount,
      columnCount: ds.columnCount,
      normalizationLevel: dimTables.length > 0 ? `3NF (${dimTables.length} Dimension + 1 Fact Table)` : '3NF Relational Table',
    },
    tables: explorerTables,
    fullSchemaDdl,
    statements,
  };
}
