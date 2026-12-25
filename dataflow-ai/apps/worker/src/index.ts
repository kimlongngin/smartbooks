import { hostname } from 'node:os';
import { randomUUID } from 'node:crypto';
import { Worker } from 'bullmq';
import { Redis } from 'ioredis';
import pino from 'pino';
import { getPrisma, createBusinessPool } from '@dataflow/database';
import { runEtlJob } from './pipeline';

const log = pino({ level: process.env.LOG_LEVEL ?? 'info', base: { svc: 'worker' } });
const prisma = getPrisma();
const pool = createBusinessPool(5);
const queueName = process.env.ETL_QUEUE_NAME ?? 'dataflow-etl';
const redisUrl = process.env.REDIS_URL ?? 'redis://localhost:6379';
const connection = new Redis(redisUrl, { maxRetriesPerRequest: null });
const heartbeatRedis = new Redis(redisUrl);
const workerId = `${hostname()}-${process.pid}-${randomUUID().slice(0, 6)}`;
const concurrency = Number(process.env.WORKER_CONCURRENCY ?? 2);
const maxRows = Number(process.env.MAX_SHEET_ROWS ?? 500000);
const startedAt = new Date().toISOString();
let active = 0;
let processed = 0;
let failed = 0;

const worker = new Worker(
  queueName,
  async (job) => {
    active++;
    try {
      await runEtlJob(job.data.jobId as string, {
        prisma,
        pool,
        log,
        workerId,
        maxRows,
        expectedCompanyId: (job.data.companyId as string | null | undefined) ?? undefined,
      });
      processed++;
    } catch (e) {
      failed++;
      throw e;
    } finally {
      active--;
    }
  },
  { connection, concurrency, lockDuration: 120000 },
);

worker.on('failed', (job, err) => log.error({ jobId: job?.data?.jobId, err: err.message }, 'job failed'));
worker.on('completed', (job) => log.info({ jobId: job.data.jobId }, 'job completed'));

/** Real worker liveness: a TTL key in Redis refreshed every 10s. Admin health reads these keys. */
async function heartbeat() {
  const payload = { workerId, host: hostname(), pid: process.pid, startedAt, concurrency, active, processed, failed, lastBeat: new Date().toISOString(), queue: queueName };
  await heartbeatRedis.set(`dataflow:worker:${workerId}`, JSON.stringify(payload), 'EX', 30).catch((e) => log.warn({ err: e.message }, 'heartbeat failed'));
}
const hb = setInterval(heartbeat, 10000);
void heartbeat();
log.info({ workerId, queueName, concurrency }, 'ETL worker started');

async function shutdown(sig: string) {
  log.info({ sig }, 'shutting down');
  clearInterval(hb);
  await worker.close();
  await heartbeatRedis.del(`dataflow:worker:${workerId}`).catch(() => undefined);
  await Promise.allSettled([pool.end(), prisma.$disconnect(), connection.quit(), heartbeatRedis.quit()]);
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
