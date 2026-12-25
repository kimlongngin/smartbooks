import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@dataflow/database';
import { prisma, ah, parse, HttpError, audit, paging, getQueue } from '../lib/core';
import { requireAuth, jobForUser, isAdmin } from '../middleware/auth';
import { resolveActiveCompany } from '../middleware/company';
import { enqueueEtl } from './datasets';

export const etlRouter = Router();
etlRouter.use(requireAuth);

etlRouter.get(
  '/jobs',
  ah(async (req, res) => {
    const { skip, take, page, pageSize } = paging(req.query);
    const q = parse(
      z.object({ status: z.enum(['QUEUED', 'RUNNING', 'SUCCEEDED', 'FAILED', 'CANCELLED']).optional(), scope: z.enum(['mine', 'all']).optional(), datasetId: z.string().uuid().optional(), q: z.string().max(100).optional() }),
      req.query,
    );
    const allScope = q.scope === 'all' && isAdmin(req);
    const company = allScope ? null : await resolveActiveCompany(req, { required: false });
    if (!allScope && !company) return res.json({ items: [], total: 0, page, pageSize });
    const where: Prisma.EtlJobWhereInput = {
      ...(allScope ? {} : { companyId: company!.id }),
      ...(q.status ? { status: q.status } : {}),
      ...(q.datasetId ? { datasetId: q.datasetId } : {}),
      ...(q.q ? { dataset: { name: { contains: q.q, mode: 'insensitive' } } } : {}),
    };
    const [items, total] = await Promise.all([
      prisma.etlJob.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take,
        include: {
          dataset: { select: { id: true, name: true, classification: true, storageKind: true, file: { select: { originalName: true } } } },
          owner: { select: { id: true, name: true, email: true } },
          steps: { orderBy: { position: 'asc' }, select: { stage: true, status: true, startedAt: true, finishedAt: true } },
        },
      }),
      prisma.etlJob.count({ where }),
    ]);
    res.json({ items, total, page, pageSize });
  }),
);

etlRouter.get(
  '/jobs/:id',
  ah(async (req, res) => {
    const j = await jobForUser(req, req.params.id);
    const job = await prisma.etlJob.findUnique({
      where: { id: j.id },
      include: {
        steps: { orderBy: { position: 'asc' } },
        dataset: {
          select: { id: true, name: true, sheetName: true, classification: true, storageKind: true, rowCount: true, columnCount: true, qualityScore: true, status: true, file: { select: { id: true, originalName: true, sizeBytes: true, extension: true } } },
        },
        owner: { select: { id: true, name: true, email: true } },
        version: true,
        pipeline: { select: { key: true, name: true, stages: true } },
      },
    });
    const history = await prisma.etlJob.findMany({ where: { datasetId: j.datasetId }, orderBy: { createdAt: 'desc' }, take: 10, select: { id: true, status: true, attempt: true, createdAt: true, finishedAt: true, rowsLoaded: true, rowsRejected: true } });
    res.json({ job, history });
  }),
);

etlRouter.get(
  '/jobs/:id/logs',
  ah(async (req, res) => {
    const j = await jobForUser(req, req.params.id);
    const q = parse(z.object({ after: z.coerce.number().int().min(0).optional(), level: z.enum(['debug', 'info', 'warn', 'error']).optional(), stage: z.string().max(20).optional() }), req.query);
    const logs = await prisma.etlJobLog.findMany({
      where: { jobId: j.id, ...(q.after ? { id: { gt: BigInt(q.after) } } : {}), ...(q.level ? { level: q.level } : {}), ...(q.stage ? { stage: q.stage } : {}) },
      orderBy: { id: 'asc' },
      take: 500,
    });
    res.json({ items: logs });
  }),
);

etlRouter.get(
  '/jobs/:id/rejected',
  ah(async (req, res) => {
    const j = await jobForUser(req, req.params.id);
    const { skip, take, page, pageSize } = paging(req.query, 200);
    const where = { jobId: j.id };
    const [items, total, byStage] = await Promise.all([
      prisma.rejectedRecord.findMany({ where, orderBy: { rowNumber: 'asc' }, skip, take }),
      prisma.rejectedRecord.count({ where }),
      prisma.rejectedRecord.groupBy({ by: ['stage'], where, _count: true }),
    ]);
    res.json({ items, total, page, pageSize, byStage });
  }),
);

etlRouter.post(
  '/jobs/:id/retry',
  ah(async (req, res) => {
    const j = await jobForUser(req, req.params.id, 'MEMBER');
    if (!['FAILED', 'CANCELLED', 'SUCCEEDED'].includes(j.status)) throw new HttpError(409, `Job is ${j.status}; only finished jobs can be re-run`);
    const job = await enqueueEtl(j.datasetId, req.user!.id, { companyId: j.companyId, retryOfId: j.id, attempt: j.attempt + 1 });
    await audit(req, j.status === 'SUCCEEDED' ? 'etl.reprocess' : 'etl.retry', 'etl_job', job.id, { previousJobId: j.id, companyId: j.companyId ?? undefined });
    res.status(202).json({ job });
  }),
);

etlRouter.post(
  '/jobs/:id/cancel',
  ah(async (req, res) => {
    const j = await jobForUser(req, req.params.id, 'MEMBER');
    if (!['QUEUED', 'RUNNING'].includes(j.status)) throw new HttpError(409, `Job is ${j.status}`);
    if (j.status === 'RUNNING') {
      const load = await prisma.etlJobStep.findUnique({ where: { jobId_stage: { jobId: j.id, stage: 'LOAD' } } });
      if (load?.status === 'SUCCEEDED') throw new HttpError(409, 'Data has already been committed; the job can no longer be cancelled');
    }
    if (j.status === 'QUEUED') {
      const qj = await getQueue().getJob(j.id);
      const state = await qj?.getState();
      if (qj && (state === 'waiting' || state === 'delayed' || state === 'prioritized')) {
        await qj.remove();
        await prisma.etlJob.update({ where: { id: j.id }, data: { status: 'CANCELLED', cancelRequested: true, finishedAt: new Date() } });
        await prisma.etlJobStep.updateMany({ where: { jobId: j.id }, data: { status: 'SKIPPED' } });
        await prisma.etlJobLog.create({ data: { jobId: j.id, level: 'warn', message: 'Cancelled while queued' } });
        await audit(req, 'etl.cancel', 'etl_job', j.id);
        return res.json({ status: 'CANCELLED' });
      }
    }
    await prisma.etlJob.update({ where: { id: j.id }, data: { cancelRequested: true } });
    await prisma.etlJobLog.create({ data: { jobId: j.id, level: 'warn', message: 'Cancellation requested; the worker will stop before the load commit' } });
    await audit(req, 'etl.cancel_request', 'etl_job', j.id);
    res.status(202).json({ status: 'CANCEL_REQUESTED' });
  }),
);
