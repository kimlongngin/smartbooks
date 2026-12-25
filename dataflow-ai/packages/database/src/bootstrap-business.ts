/**
 * Applies business-schema SQL (sales 3NF + generic dataset storage) idempotently and grants the
 * restricted reader role SELECT access. Run after `prisma migrate deploy`.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBusinessPool } from './index.js';

const here = dirname(fileURLToPath(import.meta.url));
const sqlDir = join(here, '..', 'sql');

async function main() {
  const pool = createBusinessPool(1);
  const client = await pool.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS public.dataflow_business_migrations (
      name TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
    const files = readdirSync(sqlDir).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files) {
      const sql = readFileSync(join(sqlDir, file), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const { rows } = await client.query('SELECT checksum FROM public.dataflow_business_migrations WHERE name=$1', [file]);
      if (rows[0]?.checksum === checksum) {
        console.log(`[business-sql] ${file} up to date`);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(
          `INSERT INTO public.dataflow_business_migrations(name, checksum) VALUES ($1,$2)
           ON CONFLICT (name) DO UPDATE SET checksum=EXCLUDED.checksum, applied_at=now()`,
          [file, checksum],
        );
        await client.query('COMMIT');
        console.log(`[business-sql] applied ${file}`);
      } catch (e) {
        await client.query('ROLLBACK');
        throw e;
      }
    }
    const { rows: role } = await client.query(`SELECT 1 FROM pg_roles WHERE rolname='dataflow_reader'`);
    if (role.length) {
      await client.query(`GRANT USAGE ON SCHEMA sales, ds TO dataflow_reader`);
      await client.query(`GRANT SELECT ON ALL TABLES IN SCHEMA sales, ds TO dataflow_reader`);
      await client.query(`REVOKE ALL ON ALL TABLES IN SCHEMA app FROM dataflow_reader`);
      console.log('[business-sql] reader grants applied');
    } else {
      console.warn('[business-sql] role dataflow_reader not found; dashboard queries will use owner credentials');
    }
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
