import { Router } from 'express';
import { z } from 'zod';
import { ah, parse, audit, prisma, HttpError } from '../lib/core';
import { resolveActiveCompany, assertCompanyRole } from '../middleware/company';
import {
  ASSET_CATEGORIES,
  FREQUENCIES,
  PROFILE_LISTS,
  billableWorkers,
  createFixedAsset,
  createMemorized,
  disposeFixedAsset,
  enterMemorized,
  listBillingRates,
  listFixedAssets,
  listMemorized,
  listsOverview,
  profileList,
  rateForWorker,
  runDepreciation,
  saveProfileItem,
  updateFixedAsset,
  updateMemorized,
  type ProfileList,
} from '../lib/lists';
import { bulkRows, saveBulkRows, type BulkEntity } from '../lib/listsBulk';

/** QuickBooks-style Lists (/api/v1/lists): setup checklist, fixed assets, memorized transactions, rates, profile lists, bulk grid. */
export const listsRouter = Router();
const actorOf = (req: { user?: { id: string; name: string } }) => ({ id: req.user!.id, name: req.user!.name });
const company = async (req: Parameters<typeof resolveActiveCompany>[0]) => (await resolveActiveCompany(req, { required: true }))!;

listsRouter.get(
  '/overview',
  ah(async (req, res) => {
    const c = await company(req);
    res.json(await listsOverview(c.id));
  }),
);

// ───────── Fixed assets ─────────

const assetBody = z.object({
  name: z.string().trim().min(1).max(160),
  nameKm: z.string().trim().max(160).optional().nullable(),
  category: z.enum(ASSET_CATEGORIES).optional(),
  serialNumber: z.string().trim().max(120).optional().nullable(),
  location: z.string().trim().max(160).optional().nullable(),
  description: z.string().trim().max(1000).optional().nullable(),
  purchaseDate: z.string().min(8),
  cost: z.number().positive(),
  salvageValue: z.number().min(0).optional(),
  usefulLifeMonths: z.number().int().min(1).max(600),
  depreciationStartMonth: z.string().regex(/^\d{4}-\d{2}$/).optional().nullable(),
  assetAccountCode: z.string().trim().max(30).optional(),
  supplierBillId: z.string().uuid().optional().nullable(),
});

listsRouter.get(
  '/fixed-assets',
  ah(async (req, res) => {
    const c = await company(req);
    const [assets, bills] = await Promise.all([
      listFixedAssets(c.id),
      // Bills for fixed assets not in the register yet: "add to register" from them.
      prisma.supplierBill.findMany({
        where: { companyId: c.id, purchaseType: 'FIXED_ASSET', status: { not: 'VOIDED' } },
        select: { id: true, billNumber: true, supplierName: true, billDate: true, subtotal: true, notes: true },
        orderBy: { billDate: 'desc' },
        take: 50,
      }),
    ]);
    const used = new Set(assets.map((a) => a.supplierBillId).filter(Boolean));
    res.json({ assets, unregisteredBills: bills.filter((b) => !used.has(b.id)).map((b) => ({ ...b, subtotal: Number(b.subtotal) })) });
  }),
);

listsRouter.post(
  '/fixed-assets',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    const asset = await createFixedAsset(c.id, actorOf(req), parse(assetBody, req.body));
    await audit(req, 'lists.fixed_asset_created', 'fixed_asset', asset.id, { companyId: c.id, assetNumber: asset.assetNumber });
    res.status(201).json({ asset });
  }),
);

listsRouter.patch(
  '/fixed-assets/:id',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    res.json({ asset: await updateFixedAsset(c.id, req.params.id, parse(assetBody.partial(), req.body)) });
  }),
);

/** Post depreciation for every month up to `throughMonth` that has not been posted yet. */
listsRouter.post(
  '/fixed-assets/depreciate',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    const { throughMonth } = parse(z.object({ throughMonth: z.string().regex(/^\d{4}-\d{2}$/).optional() }), req.body ?? {});
    const result = await runDepreciation(c.id, actorOf(req), throughMonth);
    await audit(req, 'lists.depreciation_posted', 'company', c.id, { companyId: c.id, months: result.posted.map((p) => p.month) });
    res.json(result);
  }),
);

listsRouter.post(
  '/fixed-assets/:id/dispose',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'ADMIN');
    const body = parse(z.object({ date: z.string().min(8), saleAmount: z.number().min(0).optional(), moneyAccountCode: z.string().trim().max(30).optional().nullable(), note: z.string().trim().max(300).optional().nullable() }), req.body);
    const asset = await disposeFixedAsset(c.id, actorOf(req), req.params.id, body);
    await audit(req, 'lists.fixed_asset_disposed', 'fixed_asset', asset.id, { companyId: c.id, saleAmount: body.saleAmount ?? 0 });
    res.json({ asset });
  }),
);

// ───────── Memorized transactions ─────────

const lineSchema = z.object({ accountCode: z.string().trim().min(1).max(30), debit: z.number().min(0), credit: z.number().min(0), description: z.string().trim().max(200).optional().nullable() });
const memorizedBody = z.object({
  name: z.string().trim().min(1).max(160),
  groupName: z.string().trim().max(80).optional().nullable(),
  description: z.string().trim().max(300).optional().nullable(),
  reference: z.string().trim().max(80).optional().nullable(),
  currency: z.string().length(3).optional(),
  lines: z.array(lineSchema).max(40).optional(),
  fromJournalEntryId: z.string().uuid().optional().nullable(),
  frequency: z.enum(FREQUENCIES),
  nextDate: z.string().min(8),
  endDate: z.string().min(8).optional().nullable(),
  remaining: z.number().int().min(1).max(1000).optional().nullable(),
  mode: z.enum(['AUTOMATIC', 'REMIND', 'NEVER']),
});

listsRouter.get(
  '/memorized',
  ah(async (req, res) => {
    const c = await company(req);
    const [list, recent] = await Promise.all([
      listMemorized(c.id),
      // Journal entries that can be memorized (copied as the template).
      prisma.journalEntry.findMany({ where: { companyId: c.id, status: 'POSTED' }, orderBy: { createdAt: 'desc' }, take: 40, select: { id: true, entryNumber: true, entryDate: true, description: true, sourceType: true } }),
    ]);
    res.json({ ...list, recentEntries: recent });
  }),
);

listsRouter.post(
  '/memorized',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    const m = await createMemorized(c.id, actorOf(req), parse(memorizedBody, req.body));
    await audit(req, 'lists.memorized_created', 'memorized_transaction', m.id, { companyId: c.id, name: m.name, mode: m.mode });
    res.status(201).json({ memorized: m });
  }),
);

listsRouter.patch(
  '/memorized/:id',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    res.json({ memorized: await updateMemorized(c.id, req.params.id, parse(memorizedBody.partial().extend({ active: z.boolean().optional() }), req.body)) });
  }),
);

/** "Enter now": posts the next occurrence. */
listsRouter.post(
  '/memorized/:id/enter',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    const r = await enterMemorized(c.id, actorOf(req), req.params.id);
    await audit(req, 'lists.memorized_entered', 'memorized_transaction', req.params.id, { companyId: c.id, entryNumber: r.entryNumber });
    res.json(r);
  }),
);

// ───────── Billing rate levels ─────────

const rateBody = z.object({ name: z.string().trim().min(1).max(120), nameKm: z.string().trim().max(120).optional().nullable(), hourlyRate: z.number().min(0).max(100000), workers: z.array(z.string().trim().min(1).max(160)).max(200).default([]), active: z.boolean().optional() });

listsRouter.get(
  '/billing-rates',
  ah(async (req, res) => {
    const c = await company(req);
    res.json({ rates: await listBillingRates(c.id), workers: await billableWorkers(c.id) });
  }),
);

/** The rate a worker bills at (time entries fill it in). */
listsRouter.get(
  '/billing-rates/for',
  ah(async (req, res) => {
    const c = await company(req);
    res.json({ rate: await rateForWorker(c.id, String(req.query.worker ?? '')) });
  }),
);

listsRouter.post(
  '/billing-rates',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    const b = parse(rateBody.extend({ id: z.string().uuid().optional() }), req.body);
    const data = { name: b.name, nameKm: b.nameKm ?? null, hourlyRate: b.hourlyRate, workers: b.workers, ...(b.active !== undefined ? { active: b.active } : {}) };
    const rate = b.id
      ? await prisma.billingRate.update({ where: { id: (await prisma.billingRate.findFirstOrThrow({ where: { id: b.id, companyId: c.id } })).id }, data })
      : await prisma.billingRate.create({ data: { companyId: c.id, ...data } }).catch((e) => {
          if ((e as { code?: string }).code === 'P2002') throw new HttpError(409, `A rate level called "${b.name}" already exists`);
          throw e;
        });
    res.json({ rate });
  }),
);

// ───────── Customer & vendor profile lists ─────────

listsRouter.get(
  '/profiles/:listType',
  ah(async (req, res) => {
    const c = await company(req);
    const listType = parse(z.enum(PROFILE_LISTS), req.params.listType) as ProfileList;
    res.json({ items: await profileList(c.id, listType) });
  }),
);

listsRouter.post(
  '/profiles/:listType',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'ADMIN');
    const listType = parse(z.enum(PROFILE_LISTS), req.params.listType) as ProfileList;
    const b = parse(z.object({ id: z.string().uuid().optional().nullable(), name: z.string().trim().min(1).max(80), nameKm: z.string().trim().max(80).optional().nullable(), days: z.number().int().min(0).max(365).optional().nullable(), isDefault: z.boolean().optional(), active: z.boolean().optional() }), req.body);
    res.json({ item: await saveProfileItem(c.id, listType, b) });
  }),
);

// ───────── Add/Edit Multiple List Entries ─────────

listsRouter.get(
  '/bulk/:entity',
  ah(async (req, res) => {
    const c = await company(req);
    const entity = parse(z.enum(['customers', 'vendors', 'items']), req.params.entity) as BulkEntity;
    res.json(await bulkRows(c.id, entity));
  }),
);

listsRouter.post(
  '/bulk/:entity',
  ah(async (req, res) => {
    const c = await company(req);
    assertCompanyRole(req, c, 'MEMBER');
    const entity = parse(z.enum(['customers', 'vendors', 'items']), req.params.entity) as BulkEntity;
    const b = parse(z.object({ rows: z.array(z.record(z.unknown())).min(1).max(1000), commit: z.boolean().default(false) }), req.body);
    const out = await saveBulkRows(c.id, entity, b.rows, b.commit, actorOf(req));
    if (b.commit) await audit(req, 'lists.bulk_saved', 'company', c.id, { companyId: c.id, entity, rows: b.rows.length });
    res.json(out);
  }),
);
