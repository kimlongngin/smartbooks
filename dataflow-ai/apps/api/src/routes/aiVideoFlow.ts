import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { Router, type Request } from 'express';
import multer from 'multer';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { prisma, ah, parse, HttpError, notFound, audit } from '../lib/core';
import { config } from '../config';
import { resolveActiveCompany, assertCompanyRole } from '../middleware/company';
import { getPlanEntitlements } from '../lib/subscriptions';
import {
  VIDEO_FLOW_DIR,
  GEMINI_IMAGE_MODELS,
  GEMINI_VIDEO_MODELS,
  ensureCompanyVideoDir,
  geminiApiKey,
  loadMediaBytes,
  mediaPublicUrl,
  runWorkflowNode,
  type FlowEdge,
  type FlowNode,
} from '../lib/aiVideoFlowService';
import { VIDEO_TEMPLATE_KEYS, buildVideoTemplate, listVideoTemplates } from '../lib/aiVideoTemplates';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
});

const companyOf = async (req: Request) => (await resolveActiveCompany(req, { required: true }))!;

// ───────────────────────── Media Serving Router ─────────────────────────

export const aiVideoFlowMediaRouter = Router();

aiVideoFlowMediaRouter.get(
  '/:companyId/:filename',
  ah(async (req, res) => {
    const companyId = req.params.companyId;
    if (!/^[0-9a-f-]{36}$/i.test(companyId)) throw notFound('Media');
    const safeName = basename(req.params.filename);
    if (!safeName || safeName !== req.params.filename) throw notFound('Media');
    const filePath = join(VIDEO_FLOW_DIR, companyId, safeName);
    try {
      await fs.access(filePath);
    } catch {
      throw notFound('Media');
    }
    const ext = extname(safeName).toLowerCase();
    const mime =
      ext === '.mp4'
        ? 'video/mp4'
        : ext === '.jpg' || ext === '.jpeg'
          ? 'image/jpeg'
          : ext === '.webp'
            ? 'image/webp'
            : 'image/png';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(filePath);
  }),
);

// ───────────────────────── Authenticated Studio Router ─────────────────────────

export const aiVideoFlowRouter = Router();

/**
 * AI Video Flow spends real Gemini money, so no plan includes it. It works only for a company whose custom entitlements
 * have aiVideoFlow: true. The workflow list stays readable, so videos made before can still go into social posts.
 */
aiVideoFlowRouter.use(
  ah(async (req, _res, next) => {
    if (req.method === 'GET' && req.path === '/workflows') return next();
    const company = await companyOf(req);
    const { entitlements } = await getPlanEntitlements(company.id);
    if (entitlements.aiVideoFlow !== true) {
      throw new HttpError(403, 'AI Video Flow is not available on your plan. វីដេអូ AI មិនមានក្នុងគម្រោងរបស់អ្នកទេ។');
    }
    next();
  }),
);

aiVideoFlowRouter.get(
  '/status',
  ah(async (_req, res) => {
    res.json({
      geminiConfigured: Boolean(geminiApiKey()),
      imageModels: GEMINI_IMAGE_MODELS,
      videoModels: GEMINI_VIDEO_MODELS,
      templates: listVideoTemplates(),
    });
  }),
);

const productCard = {
  id: true,
  sku: true,
  name: true,
  nameKm: true,
  sellingPrice: true,
  discountAmount: true,
  currency: true,
  imageUrl: true,
  stockQty: true,
  reservedQty: true,
  trackInventory: true,
  unit: true,
  status: true,
} as const;

const idsOf = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Each workflow with its linked stock products and the social posts made from its videos. */
async function withLinks<T extends { id: string; productIds: unknown; finalVideoUrl: string | null; nodes: unknown }>(companyId: string, items: T[]) {
  const allIds = [...new Set(items.flatMap((w) => idsOf(w.productIds)))];
  const outputsOf = (w: T) =>
    [w.finalVideoUrl, ...((Array.isArray(w.nodes) ? w.nodes : []) as FlowNode[]).filter((n) => n.type !== 'MEDIA_SOURCE').map((n) => n.outputUrl)].filter((u): u is string => Boolean(u));
  const allVideos = [...new Set(items.flatMap(outputsOf))];
  const [products, posts] = await Promise.all([
    allIds.length ? prisma.product.findMany({ where: { companyId, id: { in: allIds } }, select: productCard }) : Promise.resolve([]),
    allVideos.length
      ? prisma.socialPost.findMany({
          where: { companyId, videoUrl: { in: allVideos } },
          select: { id: true, videoUrl: true, status: true, externalPostUrl: true, publishedAt: true, createdAt: true, socialAccount: { select: { platform: true, pageName: true } } },
          orderBy: { createdAt: 'desc' },
          take: 300,
        })
      : Promise.resolve([]),
  ]);
  const byId = new Map(products.map((p) => [p.id, p]));
  return items.map((w) => {
    const vids = new Set(outputsOf(w));
    return {
      ...w,
      products: idsOf(w.productIds).map((id) => byId.get(id)).filter(Boolean),
      posts: posts.filter((p) => p.videoUrl && vids.has(p.videoUrl)),
    };
  });
}

aiVideoFlowRouter.get(
  '/workflows',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const items = await prisma.aiVideoWorkflow.findMany({
      where: { companyId: company.id },
      orderBy: { updatedAt: 'desc' },
      take: 40,
    });
    res.json({ items: await withLinks(company.id, items) });
  }),
);

async function loadTemplateProducts(companyId: string, ids: string[]) {
  if (!ids.length) return [];
  const rows = await prisma.product.findMany({
    where: { companyId, id: { in: ids } },
    select: { id: true, name: true, nameKm: true, sellingPrice: true, discountAmount: true, currency: true, imageUrl: true },
  });
  if (rows.length !== new Set(ids).size) throw notFound('Product');
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.map((id) => {
    const r = byId.get(id)!;
    return { id: r.id, name: r.name, nameKm: r.nameKm, price: r.sellingPrice, discount: r.discountAmount, currency: r.currency, imageUrl: r.imageUrl };
  });
}

async function brandOf(companyId: string) {
  const [company, branding] = await Promise.all([
    prisma.company.findUnique({ where: { id: companyId }, select: { name: true, displayName: true } }),
    prisma.salesStoreBranding.findUnique({ where: { companyId }, select: { brandName: true } }),
  ]);
  return branding?.brandName || company?.displayName || company?.name || 'our shop';
}

aiVideoFlowRouter.post(
  '/workflows',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const body = parse(
      z.object({
        name: z.string().trim().min(1).max(120).optional(),
        templateKey: z.enum(VIDEO_TEMPLATE_KEYS).default('PRODUCT_360'),
        /** Stock products for the template's product slots, in order. */
        productIds: z.array(z.string().uuid()).max(3).default([]),
      }),
      req.body ?? {},
    );
    const products = await loadTemplateProducts(company.id, body.productIds);
    const tpl = buildVideoTemplate(body.templateKey, products, await brandOf(company.id));
    const wf = await prisma.aiVideoWorkflow.create({
      data: {
        companyId: company.id,
        userId: req.user!.id,
        name: (body.name || tpl.name).slice(0, 120),
        templateKey: body.templateKey,
        aspectRatio: tpl.aspectRatio,
        nodes: tpl.nodes as unknown as Prisma.InputJsonValue,
        edges: tpl.edges as unknown as Prisma.InputJsonValue,
        productIds: body.productIds as unknown as Prisma.InputJsonValue,
        createdByName: req.user!.name,
      },
    });
    await audit(req, 'sales.video_flow_created', 'ai_video_workflow', wf.id, { companyId: company.id, templateKey: body.templateKey, productIds: body.productIds });
    const [full] = await withLinks(company.id, [wf]);
    res.status(201).json({ workflow: full });
  }),
);

aiVideoFlowRouter.get(
  '/workflows/:id',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const wf = await prisma.aiVideoWorkflow.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!wf) throw notFound('Video workflow');
    const jobs = await prisma.aiVideoJob.findMany({
      where: { companyId: company.id, workflowId: wf.id },
      orderBy: { createdAt: 'desc' },
      take: 40,
    });
    res.json({ workflow: wf, jobs });
  }),
);

aiVideoFlowRouter.put(
  '/workflows/:id',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const existing = await prisma.aiVideoWorkflow.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!existing) throw notFound('Video workflow');
    const body = parse(
      z.object({
        name: z.string().trim().min(1).max(120).optional(),
        aspectRatio: z.enum(['9:16', '16:9', '1:1']).optional(),
        nodes: z.array(z.record(z.unknown())).max(60).optional(),
        edges: z.array(z.record(z.unknown())).max(120).optional(),
        productIds: z.array(z.string().uuid()).max(5).optional(),
      }),
      req.body ?? {},
    );
    if (body.productIds?.length) {
      const n = await prisma.product.count({ where: { companyId: company.id, id: { in: body.productIds } } });
      if (n !== new Set(body.productIds).size) throw notFound('Product');
    }
    const updated = await prisma.aiVideoWorkflow.update({
      where: { id: existing.id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.aspectRatio !== undefined ? { aspectRatio: body.aspectRatio } : {}),
        ...(body.nodes !== undefined ? { nodes: body.nodes as unknown as Prisma.InputJsonValue } : {}),
        ...(body.edges !== undefined ? { edges: body.edges as unknown as Prisma.InputJsonValue } : {}),
        ...(body.productIds !== undefined ? { productIds: body.productIds as unknown as Prisma.InputJsonValue } : {}),
      },
    });
    const [full] = await withLinks(company.id, [updated]);
    res.json({ workflow: full });
  }),
);

aiVideoFlowRouter.delete(
  '/workflows/:id',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const existing = await prisma.aiVideoWorkflow.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!existing) throw notFound('Video workflow');
    await prisma.$transaction([
      prisma.aiVideoJob.deleteMany({ where: { companyId: company.id, workflowId: existing.id } }),
      prisma.aiVideoWorkflow.delete({ where: { id: existing.id } }),
    ]);
    res.status(204).end();
  }),
);

aiVideoFlowRouter.post(
  '/upload',
  upload.single('file'),
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const file = req.file;
    if (!file) throw new HttpError(400, 'Please select an image or video file');
    const mime = file.mimetype || 'image/png';
    if (!mime.startsWith('image/') && !mime.startsWith('video/')) {
      throw new HttpError(400, 'Only image and video files are supported');
    }
    const ext =
      mime === 'video/mp4'
        ? '.mp4'
        : mime === 'image/jpeg'
          ? '.jpg'
          : mime === 'image/webp'
            ? '.webp'
            : '.png';
    const filename = `src-${Date.now()}-${randomUUID().slice(0, 8)}${ext}`;
    const dir = await ensureCompanyVideoDir(company.id);
    await fs.writeFile(join(dir, filename), file.buffer);
    res.status(201).json({
      url: mediaPublicUrl(company.id, filename),
      mimeType: mime,
      filename,
    });
  }),
);

/** Stock products to promote: search by name, Khmer name, SKU or barcode; ones with a photo and in stock first. */
aiVideoFlowRouter.get(
  '/catalog-products',
  ah(async (req, res) => {
    const company = await companyOf(req);
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : '';
    const items = await prisma.product.findMany({
      where: {
        companyId: company.id,
        status: { not: 'ARCHIVED' },
        ...(q
          ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { nameKm: { contains: q } }, { sku: { contains: q, mode: 'insensitive' } }, { barcode: q }] }
          : {}),
      },
      orderBy: [{ imageUrl: { sort: 'asc', nulls: 'last' } }, { stockQty: 'desc' }, { updatedAt: 'desc' }],
      take: 60,
      select: productCard,
    });
    res.json({ items });
  }),
);

aiVideoFlowRouter.post(
  '/workflows/:id/nodes/:nodeId/run',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const result = await runWorkflowNode({
      companyId: company.id,
      workflowId: req.params.id,
      nodeId: req.params.nodeId,
      actorName: req.user!.name,
    });
    res.json(result);
  }),
);

/** Image bytes pdfkit/browsers accept as a product photo. */
function imageExt(buf: Buffer): 'jpg' | 'png' | 'webp' | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return null;
}

/**
 * Save a generated image as a stock product's photo: the main photo (the old one moves to the gallery)
 * or an extra gallery photo. The file is copied into the product photo store, so deleting the workflow keeps it.
 */
aiVideoFlowRouter.post(
  '/workflows/:id/nodes/:nodeId/save-product-photo',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const body = parse(z.object({ productId: z.string().uuid(), as: z.enum(['MAIN', 'GALLERY']).default('MAIN') }), req.body ?? {});
    const wf = await prisma.aiVideoWorkflow.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!wf) throw notFound('Video workflow');
    const node = ((Array.isArray(wf.nodes) ? wf.nodes : []) as unknown as FlowNode[]).find((n) => n.id === req.params.nodeId);
    if (!node) throw notFound('Node');
    const url = node.type === 'MEDIA_SOURCE' ? node.mediaUrl : node.outputUrl;
    if (!url) throw new HttpError(409, 'Generate this image first.');
    const product = await prisma.product.findFirst({ where: { id: body.productId, companyId: company.id }, select: { id: true, name: true, imageUrl: true, galleryUrls: true } });
    if (!product) throw notFound('Product');

    const media = await loadMediaBytes(company.id, url);
    const ext = imageExt(media.buffer);
    if (!ext) throw new HttpError(422, 'Only images can be saved as a product photo (not videos).');
    const dir = join(config.uploadDir, 'commerce-media', company.id);
    await fs.mkdir(dir, { recursive: true });
    const filename = `${randomUUID()}.${ext}`;
    await fs.writeFile(join(dir, filename), media.buffer);
    const photoUrl = `/api/v1/public/commerce/media/${company.id}/${filename}`;

    const gallery = (Array.isArray(product.galleryUrls) ? product.galleryUrls : []).filter((u): u is string => typeof u === 'string');
    const data =
      body.as === 'MAIN'
        ? { imageUrl: photoUrl, galleryUrls: (product.imageUrl ? [product.imageUrl, ...gallery.filter((u) => u !== product.imageUrl)] : gallery).slice(0, 10) }
        : { ...(product.imageUrl ? {} : { imageUrl: photoUrl }), galleryUrls: (product.imageUrl ? [...gallery, photoUrl] : gallery).slice(-10) };
    const updated = await prisma.product.update({
      where: { id: product.id },
      data: { ...data, galleryUrls: data.galleryUrls as unknown as Prisma.InputJsonValue },
      select: { id: true, name: true, imageUrl: true, galleryUrls: true },
    });
    await audit(req, 'commerce.product_update', 'product', product.id, { companyId: company.id, fields: ['imageUrl', 'galleryUrls'], source: 'ai_video_flow', workflowId: wf.id, nodeId: node.id, as: body.as });
    res.json({ product: updated, photoUrl, as: body.as === 'GALLERY' && !product.imageUrl ? 'MAIN' : body.as });
  }),
);

aiVideoFlowRouter.post(
  '/workflows/:id/run-all',
  ah(async (req, res) => {
    const company = await companyOf(req);
    assertCompanyRole(req, company, 'MEMBER');
    const wf = await prisma.aiVideoWorkflow.findFirst({ where: { id: req.params.id, companyId: company.id } });
    if (!wf) throw notFound('Video workflow');
    const nodes = (Array.isArray(wf.nodes) ? wf.nodes : []) as unknown as FlowNode[];
    const edges = (Array.isArray(wf.edges) ? wf.edges : []) as unknown as FlowEdge[];

    // Topological sort (MEDIA_SOURCE skipped; IMAGE_GEN → VIDEO_GEN → STITCH)
    const runnable = nodes.filter((n) => n.type !== 'MEDIA_SOURCE');
    const inDeg = new Map<string, number>(runnable.map((n) => [n.id, 0]));
    const adj = new Map<string, string[]>();
    for (const e of edges) {
      if (inDeg.has(e.source) && inDeg.has(e.target)) {
        inDeg.set(e.target, (inDeg.get(e.target) ?? 0) + 1);
        adj.set(e.source, [...(adj.get(e.source) ?? []), e.target]);
      }
    }
    const queue = runnable.filter((n) => (inDeg.get(n.id) ?? 0) === 0).map((n) => n.id);
    const order: string[] = [];
    while (queue.length) {
      const id = queue.shift()!;
      order.push(id);
      for (const next of adj.get(id) ?? []) {
        const d = (inDeg.get(next) ?? 1) - 1;
        inDeg.set(next, d);
        if (d === 0) queue.push(next);
      }
    }
    for (const n of runnable) {
      if (!order.includes(n.id)) order.push(n.id);
    }

    let latestWf = wf;
    for (const nodeId of order) {
      const out = await runWorkflowNode({
        companyId: company.id,
        workflowId: wf.id,
        nodeId,
        actorName: req.user!.name,
      });
      latestWf = out.workflow;
    }
    res.json({ workflow: latestWf, executed: order });
  }),
);
