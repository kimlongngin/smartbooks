import { Router } from 'express';
import { z } from 'zod';
import type { Prisma } from '@dataflow/database';
import { prisma, ah, parse, notFound, paging } from '../../lib/core';

export const adminCatalogRouter = Router();

adminCatalogRouter.get(
  '/catalog/assets',
  ah(async (req, res) => {
    const { skip, take, page, pageSize } = paging(req.query, 200);
    const q = parse(z.object({ q: z.string().max(200).optional(), type: z.string().max(40).optional(), datasetId: z.string().uuid().optional() }), req.query);
    const where: Prisma.CatalogAssetWhereInput = {
      ...(q.type ? { assetType: q.type } : {}),
      ...(q.datasetId ? { datasetId: q.datasetId } : {}),
      ...(q.q ? { OR: [{ displayName: { contains: q.q, mode: 'insensitive' } }, { qualifiedName: { contains: q.q, mode: 'insensitive' } }] } : {}),
    };
    const [items, total, byType] = await Promise.all([
      prisma.catalogAsset.findMany({ where, orderBy: { updatedAt: 'desc' }, skip, take, include: { _count: { select: { columns: true, incoming: true, outgoing: true } }, dataset: { select: { name: true } } } }),
      prisma.catalogAsset.count({ where }),
      prisma.catalogAsset.groupBy({ by: ['assetType'], _count: true }),
    ]);
    res.json({ items, total, page, pageSize, byType });
  }),
);

adminCatalogRouter.get(
  '/catalog/assets/:id',
  ah(async (req, res) => {
    const a = await prisma.catalogAsset.findUnique({
      where: { id: req.params.id },
      include: {
        columns: { orderBy: { position: 'asc' } },
        dataset: { select: { id: true, name: true, ownerId: true } },
        incoming: { include: { source: { select: { id: true, displayName: true, assetType: true } } } },
        outgoing: { include: { target: { select: { id: true, displayName: true, assetType: true } } } },
      },
    });
    if (!a) throw notFound('Asset');
    res.json({ asset: a });
  }),
);

/**
 * Lineage graph from recorded metadata only. With datasetId: the dataset's own assets plus the
 * shared table/view assets they connect to. With assetId: upstream + downstream traversal.
 */
adminCatalogRouter.get(
  '/catalog/lineage',
  ah(async (req, res) => {
    const q = parse(z.object({ datasetId: z.string().uuid().optional(), assetId: z.string().uuid().optional(), depth: z.coerce.number().int().min(1).max(10).default(6) }), req.query);
    let seedIds: string[] = [];
    if (q.assetId) seedIds = [q.assetId];
    else if (q.datasetId) seedIds = (await prisma.catalogAsset.findMany({ where: { datasetId: q.datasetId }, select: { id: true } })).map((a) => a.id);
    else seedIds = (await prisma.catalogAsset.findMany({ where: { assetType: 'FILE' }, orderBy: { updatedAt: 'desc' }, take: 1, select: { datasetId: true } })).flatMap((a) =>
      a.datasetId ? [] : [],
    );
    if (!seedIds.length && !q.assetId && !q.datasetId) {
      const latest = await prisma.catalogAsset.findFirst({ where: { assetType: 'FILE' }, orderBy: { updatedAt: 'desc' } });
      if (latest?.datasetId) seedIds = (await prisma.catalogAsset.findMany({ where: { datasetId: latest.datasetId }, select: { id: true } })).map((a) => a.id);
    }
    const nodes = new Set(seedIds);
    const edges = new Map<string, { id: string; source: string; target: string; type: string; metadata: unknown }>();
    let frontier = [...seedIds];
    const scopedDataset = q.datasetId ?? null;
    for (let d = 0; d < q.depth && frontier.length; d++) {
      const found = await prisma.lineageEdge.findMany({ where: { OR: [{ sourceAssetId: { in: frontier } }, { targetAssetId: { in: frontier } }] } });
      const next: string[] = [];
      for (const e of found) {
        // When scoped to a dataset, do not wander into other datasets' assets via shared views
        if (scopedDataset && e.metadata && typeof e.metadata === 'object' && 'datasetId' in (e.metadata as object) && (e.metadata as { datasetId?: string }).datasetId !== scopedDataset) continue;
        edges.set(e.id, { id: e.id, source: e.sourceAssetId, target: e.targetAssetId, type: e.edgeType, metadata: e.metadata });
        for (const id of [e.sourceAssetId, e.targetAssetId]) if (!nodes.has(id)) (nodes.add(id), next.push(id));
      }
      frontier = next;
    }
    const assets = await prisma.catalogAsset.findMany({ where: { id: { in: [...nodes] } }, include: { _count: { select: { columns: true } } } });
    if (scopedDataset) {
      const allowed = new Set(assets.filter((a) => !a.datasetId || a.datasetId === scopedDataset).map((a) => a.id));
      for (const [k, e] of edges) if (!allowed.has(e.source) || !allowed.has(e.target)) edges.delete(k);
      res.json({ nodes: assets.filter((a) => allowed.has(a.id)), edges: [...edges.values()] });
      return;
    }
    res.json({ nodes: assets, edges: [...edges.values()] });
  }),
);
