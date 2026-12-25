import { PrismaClient } from '@prisma/client';
import pg from 'pg';

export * from '@prisma/client';

// NUMERIC -> JS number for aggregation results (values here fit in double precision; amounts are
// rounded to 4 decimals in the schema). BIGINT counts -> number.
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)) as unknown as string);
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)) as unknown as string);
// DATE -> 'YYYY-MM-DD' string (avoid timezone shifts)
pg.types.setTypeParser(1082, (v) => v);

let prismaSingleton: PrismaClient | undefined;
export function getPrisma(): PrismaClient {
  if (!prismaSingleton) prismaSingleton = new PrismaClient();
  return prismaSingleton;
}

function stripSchemaParam(url: string): string {
  const u = new URL(url);
  u.searchParams.delete('schema');
  return u.toString();
}

/** Pool for ETL loading and metadata introspection (owner credentials). */
export function createBusinessPool(max = 10): pg.Pool {
  const url = process.env.BUSINESS_DATABASE_URL ?? stripSchemaParam(process.env.DATABASE_URL ?? '');
  return new pg.Pool({ connectionString: url, max, application_name: 'dataflow-business' });
}

/**
 * Pool for dashboard/widget queries. Uses the restricted read-only "dataflow_reader" role when
 * READER_DATABASE_URL is configured (SELECT on sales/ds only). Every query is capped by
 * statement_timeout (DASHBOARD_QUERY_TIMEOUT_MS, default 15s) whichever credentials are used, so
 * one heavy dashboard on a large dataset cannot hold a connection or the database indefinitely.
 */
export function createReaderPool(max = 10): pg.Pool {
  const url =
    process.env.READER_DATABASE_URL ??
    process.env.BUSINESS_DATABASE_URL ??
    stripSchemaParam(process.env.DATABASE_URL ?? '');
  const timeout = Number(process.env.DASHBOARD_QUERY_TIMEOUT_MS ?? 15000);
  return new pg.Pool({
    connectionString: url,
    max,
    application_name: 'dataflow-reader',
    ...(Number.isFinite(timeout) && timeout > 0 ? { statement_timeout: timeout } : {}),
  });
}

export { pg };
