import { Router } from 'express';
import { assertPlanCount, assertSocialAccountSlot } from '../lib/planLimits';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import QRCode from 'qrcode';
import type { Prisma as P } from '@dataflow/database';
import { config } from '../config';
import { prisma, ah, parse, HttpError, audit, notFound } from '../lib/core';
import { assertProductAccounts, productAccountChoices } from '../lib/productAccounts';
import { deliveryBoard, markPickedUp, updateDelivery } from '../lib/deliveries';
import { buildSalesReport } from '../lib/salesReport';
import { withQuota } from '../lib/subscriptions';
import { newTrackingCode, publishSocialPost } from '../lib/socialPublisher';
import { assertPublicModuleActive } from '../lib/entitlements';
import { requireAuth, isAdmin } from '../middleware/auth';
import { resolveActiveCompany, assertCompanyRole } from '../middleware/company';
import { nextDocumentNumber } from '../lib/documentStudioEngine';
import { COMPANY_ASSETS_DIR, detectProofType, publicWebUrl } from '../lib/payLinks';
import { assertCostsKnown, assertEnoughStockForOrder, createSalesOrder, salesOrderInputSchema } from '../lib/salesOrderService';
import { DEFAULT_VAT_RATE, getTaxMode } from '../lib/taxMode';
import { listMoneyAccounts, moneyAccountFor } from '../lib/moneyAccounts';
import {
  BUY_INTENT_RE,
  analyzeBuyMessage,
  buildCapturedBuyersList,
  executeAutoSaleWithInvoice,
  testConnectedSocialAccount,
  verifyMetaPageToken,
} from '../lib/facebookAutoSaleService';
import { answerConversation } from '../lib/aiSalesAgent';
import { emitNotification } from '../lib/notificationsEngine';
import { warehouseOnHandMap } from '../lib/warehouseService';
import {
  allocateInternalSku,
  allocateShortCode,
  approveStockCountSession,
  assertIdentifiersAvailable,
  confirmGoodsReceipt,
  createStockCountSession,
  detectBarcodeFormat,
  inventoryOperationsSummary,
  isValidEan13,
  lookupProductByScan,
  buildProductImportTemplate,
  parseSpreadsheetRows,
  previewOrCommitProductImport,
  submitStockCountSession,
  upsertStockCountLine,
} from '../lib/scanPosService';
import { generateProductLabelsPdf, labelBarcodeValue, labelCodeIssue } from '../lib/barcodeLabelPdf';
import { addRound, billView, openBillFor } from '../lib/diningTables';
import { runProductLabelOcr } from '../lib/labelOcrService';
import { PAYMENT_METHODS, posCheckout, posCheckoutSchema, recordOrderPayment } from '../lib/posCheckoutService';
import { assertModuleEntitlement, assertUserModuleAccess, assertStockAccess } from '../lib/entitlements';
import {
  CONFIRMATION_ORIGINS,
  CONFIRMATION_SOURCES,
  CUSTOMER_FEEDBACKS,
  ORDER_STATUSES,
  DELIVERY_METHODS,
  RETURN_CONDITIONS,
  RETURN_RESOLUTIONS,
  allowedNextStatuses,
  archiveOrder,
  createOrderReturn,
  inspectOrderReturn,
  recordOrderFeedback,
  refundOrderReturn,
  creditOrderReturn,
  rejectOrderReturn,
  runAutoArchive,
  unarchiveOrder,
  updateOrderStatus,
} from '../lib/salesOrderLifecycle';
import {
  DISCOUNT_REASONS,
  DISCOUNT_REASON_LABELS,
  DISCOUNT_TYPES,
  applyOrderDiscount,
  assertDiscountable,
  computeOrderTotals,
  discountLimitPct,
  getDiscountPolicy,
  previewOrderDiscount,
  type OrderDiscountRequest,
} from '../lib/salesDiscountEngine';
import { INBOX_CHANNELS, commentThread, findConversation, markWon, recordInbound, recordOutbound, type InboxChannel } from '../lib/salesInboxEngine';
import {
  applyInventoryMovement,
  buildMetaOAuthUrl,
  computeCommerceAnalytics,
  computeInventoryDashboard,
  deductOrderStockIdempotent,
  encryptToken,
  fulfillOrderItemsIdempotent,
  getMetaOAuthConfig,
  issueInvoiceFromSalesOrder,
  issueReceiptForPayment,
  restoreOrderStockIdempotent,
  slugifyProduct,
} from '../lib/commerceEngine';

export const commerceRouter = Router();
commerceRouter.use(requireAuth);

const IMAGE_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_IMAGE_MIMES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

function detectImageExt(buf: Buffer): 'jpg' | 'png' | 'webp' | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return null;
}

const mediaUploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: IMAGE_UPLOAD_MAX_BYTES, files: 1, fields: 6 },
  fileFilter: (_req, file, cb) => {
    if (!ALLOWED_IMAGE_MIMES[file.mimetype]) {
      return cb(new HttpError(415, 'Unsupported image format. Allowed: JPEG, PNG, WebP.'));
    }
    cb(null, true);
  },
}).single('file');

// ───────────────────────── Media Upload (Facebook Post Layouts) ─────────────────────────

commerceRouter.post(
  '/media/upload',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    await new Promise<void>((resolve, reject) => mediaUploadMiddleware(req, res, (err: unknown) => (err ? reject(err) : resolve())));
    const f = req.file;
    if (!f || !f.buffer) throw new HttpError(400, 'No image file provided (multipart field "file")');

    const ext = detectImageExt(f.buffer);
    if (!ext) throw new HttpError(422, 'Invalid image file signature. Please upload a valid JPEG, PNG, or WebP image.');

    const mediaDir = join(config.uploadDir, 'commerce-media', company!.id);
    mkdirSync(mediaDir, { recursive: true });
    const filename = `${randomUUID()}.${ext}`;
    const targetPath = join(mediaDir, filename);
    writeFileSync(targetPath, f.buffer);

    const layout = typeof req.body?.layout === 'string' ? req.body.layout : 'fb_square';
    const width = Number(req.body?.width) || null;
    const height = Number(req.body?.height) || null;
    const url = `/api/v1/public/commerce/media/${company!.id}/${filename}`;

    await audit(req, 'commerce.media_upload', 'media', filename, { companyId: company!.id, layout, width, height, sizeBytes: f.size });
    res.status(201).json({ url, filename, layout, width, height, sizeBytes: f.size });
  }),
);

// ───────────────────────── Overview & Analytics ─────────────────────────

commerceRouter.get(
  '/analytics',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const data = await computeCommerceAnalytics(company!.id);
    res.json(data);
  }),
);

/** Sales report for a period (Reports → Sales report): KPIs vs the previous period, trend, products, customers, sellers… */
commerceRouter.get(
  '/reports/sales',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const q = parse(
      z.object({
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        channel: z.string().trim().max(40).optional(),
        sellerId: z.string().uuid().optional(),
      }),
      req.query,
    );
    res.json(await buildSalesReport(company!.id, q));
  }),
);

// ───────────────────────── Product Categories ─────────────────────────

commerceRouter.get(
  '/categories',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const items = await prisma.productCategory.findMany({
      where: { companyId: company!.id, isArchived: false },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      include: { _count: { select: { products: true } } },
    });
    res.json({ items });
  }),
);

commerceRouter.post(
  '/categories',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        name: z.string().trim().min(1).max(120),
        nameKm: z.string().trim().max(120).optional().nullable(),
        parentId: z.string().uuid().optional().nullable(),
        imageUrl: z.string().trim().max(500).optional().nullable(),
      }),
      req.body,
    );
    const category = await prisma.productCategory.create({
      data: { companyId: company!.id, name: body.name, nameKm: body.nameKm ?? null, parentId: body.parentId ?? null, imageUrl: body.imageUrl ?? null },
    });
    res.status(201).json({ category });
  }),
);

commerceRouter.patch(
  '/categories/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const existing = await prisma.productCategory.findFirst({ where: { id: req.params.id, companyId: company!.id, isArchived: false } });
    if (!existing) throw notFound('Category');
    const body = parse(
      z.object({
        name: z.string().trim().min(1).max(120).optional(),
        nameKm: z.string().trim().max(120).optional().nullable(),
        parentId: z.string().uuid().optional().nullable(),
        imageUrl: z.string().trim().max(500).optional().nullable(),
      }),
      req.body,
    );
    const category = await prisma.productCategory.update({
      where: { id: existing.id },
      data: {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.nameKm !== undefined ? { nameKm: body.nameKm } : {}),
        ...(body.parentId !== undefined ? { parentId: body.parentId } : {}),
        ...(body.imageUrl !== undefined ? { imageUrl: body.imageUrl } : {}),
      },
    });
    await audit(req, 'commerce.category_update', 'product_category', category.id, { companyId: company!.id, name: category.name });
    res.json({ category });
  }),
);

commerceRouter.delete(
  '/categories/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    await prisma.productCategory.updateMany({ where: { id: req.params.id, companyId: company!.id }, data: { isArchived: true } });
    res.status(204).end();
  }),
);

// ───────────────────────── Products Catalog & QR ─────────────────────────

commerceRouter.get(
  '/products',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const q = typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.trim() : undefined;
    const categoryId = typeof req.query.categoryId === 'string' && req.query.categoryId ? req.query.categoryId : undefined;
    const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;

    const items = await prisma.product.findMany({
      where: {
        companyId: company!.id,
        ...(categoryId ? { categoryId } : {}),
        ...(status ? { status } : { status: { not: 'ARCHIVED' } }),
        ...(q ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { sku: { contains: q, mode: 'insensitive' } }, { shortCode: { in: shortCodeForms(q), mode: 'insensitive' } }, { barcode: { contains: q, mode: 'insensitive' } }] } : {}),
      },
      orderBy: { updatedAt: 'desc' },
      include: { category: { select: { id: true, name: true } } },
    });
    // ?warehouseId=… : also say how many of each product that warehouse holds (sellers pick their shop).
    const warehouseId = typeof req.query.warehouseId === 'string' && /^[0-9a-f-]{36}$/i.test(req.query.warehouseId) ? req.query.warehouseId : null;
    if (warehouseId && items.length) {
      const bal = await prisma.stockBalance.findMany({
        where: { companyId: company!.id, warehouseId, productId: { in: items.map((i) => i.id) } },
        select: { productId: true, onHand: true },
      });
      const m = new Map(bal.map((b) => [b.productId, b.onHand]));
      return res.json({ items: items.map((i) => ({ ...i, warehouseQty: m.get(i.id) ?? 0 })), warehouseId });
    }
    res.json({ items });
  }),
);

/** "7" → ["7","0007","00007","000007"]: a typed short code finds the product without the leading zeros. */
function shortCodeForms(q: string): string[] {
  return /^\d{1,6}$/.test(q) ? [...new Set([q, q.padStart(4, '0'), q.padStart(5, '0'), q.padStart(6, '0')])] : [q];
}

const productSchema = z.object({
  // Leave empty on create: SKU becomes the next short code (0001, 0002, ...)
  sku: z.string().trim().max(60).optional().default(''),
  // Extra easy code sellers type. Empty = automatic. Kept separate from SKU and barcode.
  shortCode: z.string().trim().max(12).regex(/^[0-9A-Za-z-]*$/, 'Short code: letters, numbers or - only').optional().nullable(),
  barcode: z.string().trim().max(80).optional().nullable(),
  name: z.string().trim().min(1).max(160),
  nameKm: z.string().trim().max(160).optional().nullable(),
  description: z.string().trim().max(2000).optional().nullable(),
  categoryId: z.string().uuid().optional().nullable(),
  imageUrl: z.string().trim().max(1000).optional().nullable(),
  galleryUrls: z.array(z.string().max(1000)).max(10).optional(),
  videoUrl: z.string().trim().max(1000).optional().nullable(),
  // Variants share the product's stock; sku/barcode make a variant scannable, price overrides sellingPrice + priceDelta.
  variants: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(80),
        priceDelta: z.number().optional(),
        price: z.number().min(0).optional(),
        sku: z.string().trim().max(80).optional(),
        barcode: z.string().trim().max(80).optional(),
      }),
    )
    .max(30)
    .optional(),
  unit: z.string().trim().min(1).max(30).optional(),
  supplierName: z.string().trim().max(160).optional().nullable(),
  purchaseCost: z.number().min(0).optional().nullable(),
  sellingPrice: z.number().min(0),
  currency: z.enum(['USD', 'KHR']).default('USD'),
  discountAmount: z.number().min(0).default(0),
  trackInventory: z.boolean().default(true),
  stockQty: z.number().int().min(0).default(0),
  lowStockThreshold: z.number().int().min(0).default(5),
  taxClass: z.enum(['STANDARD_10', 'EXEMPT', 'ZERO_RATED']).default('STANDARD_10'),
  status: z.enum(['DRAFT', 'PUBLISHED', 'ARCHIVED']).default('PUBLISHED'),
  // Chart of Accounts links (empty = general Sales 4100 / Inventory 1300 / COGS 5100)
  salesAccountId: z.string().uuid().optional().nullable(),
  inventoryAccountId: z.string().uuid().optional().nullable(),
  cogsAccountId: z.string().uuid().optional().nullable(),
});

/** Accounts a product can link to (sales income, stock value, cost of goods sold). */
commerceRouter.get(
  '/product-accounts',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    res.json(await productAccountChoices(company!.id));
  }),
);

/** The Cash / Bank accounts a payment can go into or a refund come out of (from the Chart of Accounts). */
commerceRouter.get(
  '/money-accounts',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    res.json(await listMoneyAccounts(company!.id));
  }),
);

/** Whether this company charges VAT on sales: VAT | NO_VAT | BOTH (chosen on each sale). */
commerceRouter.get(
  '/tax-mode',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    res.json({ mode: await getTaxMode(company!.id), defaultVatRate: DEFAULT_VAT_RATE });
  }),
);

commerceRouter.post(
  '/products',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(productSchema, req.body);
    const shortCode = body.shortCode?.trim() || (await allocateShortCode(company!.id));
    if (!body.sku) body.sku = body.shortCode?.trim() || shortCode;
    await assertIdentifiersAvailable(company!.id, { sku: body.sku, barcode: body.barcode, shortCode, variants: body.variants });
    await assertProductAccounts(company!.id, body);
    await assertPlanCount(company!.id, 'products');
    const slug = slugifyProduct(body.name, body.sku);

    const product = await prisma.product.create({
      data: {
        companyId: company!.id,
        sku: body.sku,
        shortCode,
        barcode: body.barcode || null,
        barcodeFormat: body.barcode ? detectBarcodeFormat(body.barcode) : null,
        unit: body.unit ?? 'pcs',
        supplierName: body.supplierName ?? null,
        slug,
        name: body.name,
        nameKm: body.nameKm ?? null,
        description: body.description ?? null,
        categoryId: body.categoryId ?? null,
        imageUrl: body.imageUrl ?? null,
        galleryUrls: (body.galleryUrls ?? []) as P.InputJsonValue,
        videoUrl: body.videoUrl ?? null,
        variants: (body.variants ?? []) as P.InputJsonValue,
        purchaseCost: body.purchaseCost ?? null,
        sellingPrice: body.sellingPrice,
        currency: body.currency,
        discountAmount: body.discountAmount,
        trackInventory: body.trackInventory,
        stockQty: 0, // Opening stock is applied atomically below via applyInventoryMovement for GL valuation
        lowStockThreshold: body.lowStockThreshold,
        reorderLevel: body.lowStockThreshold,
        taxClass: body.taxClass,
        status: body.status,
        salesAccountId: body.salesAccountId ?? null,
        inventoryAccountId: body.inventoryAccountId ?? null,
        cogsAccountId: body.cogsAccountId ?? null,
      },
      include: { category: { select: { id: true, name: true } } },
    });

    if (body.stockQty > 0) {
      await applyInventoryMovement(company!.id, {
        productId: product.id,
        movementType: 'OPENING',
        quantityDelta: body.stockQty,
        unitCost: body.purchaseCost ?? null,
        referenceType: 'PRODUCT_CREATE',
        referenceId: product.id,
        idempotencyKey: `opening:${product.id}`,
        notes: 'Opening stock balance',
        actorId: req.user!.id,
        actorName: req.user!.name,
      });
      product.stockQty = body.stockQty;
    }

    await audit(req, 'commerce.product_create', 'product', product.id, { companyId: company!.id, sku: product.sku });
    res.status(201).json({ product });
  }),
);

commerceRouter.patch(
  '/products/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const existing = await prisma.product.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Product');
    const body = parse(productSchema.partial(), req.body);
    if (body.sku === '') body.sku = undefined;
    // Clearing the short code gives the product a fresh automatic one.
    if (body.shortCode !== undefined && !body.shortCode?.trim()) body.shortCode = existing.shortCode ?? (await allocateShortCode(company!.id));
    await assertProductAccounts(company!.id, body);
    if (body.sku !== undefined || body.barcode !== undefined || body.shortCode !== undefined || body.variants !== undefined) {
      await assertIdentifiersAvailable(
        company!.id,
        {
          sku: body.sku !== undefined ? body.sku : existing.sku,
          barcode: body.barcode !== undefined ? body.barcode : existing.barcode,
          shortCode: body.shortCode !== undefined ? body.shortCode : existing.shortCode,
          variants: body.variants !== undefined ? body.variants : existing.variants,
        },
        existing.id,
      );
    }
    const product = await prisma.product.update({
      where: { id: existing.id },
      data: {
        ...(body.sku !== undefined ? { sku: body.sku } : {}),
        ...(body.shortCode !== undefined ? { shortCode: body.shortCode!.trim() } : {}),
        ...(body.barcode !== undefined ? { barcode: body.barcode || null, barcodeFormat: body.barcode ? detectBarcodeFormat(body.barcode) : null } : {}),
        ...(body.variants !== undefined ? { variants: body.variants as P.InputJsonValue } : {}),
        ...(body.unit !== undefined ? { unit: body.unit } : {}),
        ...(body.supplierName !== undefined ? { supplierName: body.supplierName } : {}),
        ...(body.taxClass !== undefined ? { taxClass: body.taxClass } : {}),
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.nameKm !== undefined ? { nameKm: body.nameKm } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.categoryId !== undefined ? { categoryId: body.categoryId } : {}),
        ...(body.imageUrl !== undefined ? { imageUrl: body.imageUrl } : {}),
        ...(body.galleryUrls !== undefined ? { galleryUrls: body.galleryUrls as P.InputJsonValue } : {}),
        ...(body.purchaseCost !== undefined ? { purchaseCost: body.purchaseCost } : {}),
        ...(body.sellingPrice !== undefined ? { sellingPrice: body.sellingPrice } : {}),
        ...(body.discountAmount !== undefined ? { discountAmount: body.discountAmount } : {}),
        ...(body.lowStockThreshold !== undefined ? { lowStockThreshold: body.lowStockThreshold } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(body.salesAccountId !== undefined ? { salesAccountId: body.salesAccountId } : {}),
        ...(body.inventoryAccountId !== undefined ? { inventoryAccountId: body.inventoryAccountId } : {}),
        ...(body.cogsAccountId !== undefined ? { cogsAccountId: body.cogsAccountId } : {}),
      },
      include: { category: { select: { id: true, name: true } } },
    });
    await audit(req, 'commerce.product_update', 'product', product.id, { companyId: company!.id, fields: Object.keys(body) });
    res.json({ product });
  }),
);

commerceRouter.get(
  '/products/:id/qr',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const prod = await prisma.product.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!prod) throw notFound('Product');
    const origin = (req.get('origin') || 'http://127.0.0.1:5173').replace(/\/$/, '');
    const url = `${origin}/p/${prod.id}`;
    const dataUrl = await QRCode.toDataURL(url, { width: 280, margin: 1 });
    res.json({ url, dataUrl });
  }),
);

// ───────────────────────── Customers Directory ─────────────────────────

commerceRouter.get(
  '/customers',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const customers = await prisma.customer.findMany({
      where: { companyId: company!.id },
      orderBy: { createdAt: 'desc' },
      include: {
        orders: { select: { id: true, grandTotal: true, paidAmount: true, status: true } },
      },
    });
    res.json({
      items: customers.map((c) => {
        const active = c.orders.filter((o) => o.status !== 'CANCELLED' && o.status !== 'REFUNDED');
        const totalSpent = Number(active.reduce((s, o) => s + o.grandTotal, 0).toFixed(2));
        const outstanding = Number(active.reduce((s, o) => s + Math.max(0, o.grandTotal - o.paidAmount), 0).toFixed(2));
        return {
          id: c.id,
          name: c.name,
          phone: c.phone,
          email: c.email,
          address: c.address,
          customerType: c.customerType,
          notes: c.notes,
          createdAt: c.createdAt,
          ordersCount: active.length,
          totalSpent,
          outstanding,
        };
      }),
    });
  }),
);

commerceRouter.post(
  '/customers',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        name: z.string().trim().min(1).max(160),
        phone: z.string().trim().max(60).optional().nullable(),
        email: z.string().trim().max(160).optional().nullable(),
        address: z.string().trim().max(300).optional().nullable(),
        customerType: z.enum(['RETAIL', 'WHOLESALE', 'CORPORATE']).default('RETAIL'),
        notes: z.string().trim().max(500).optional().nullable(),
      }),
      req.body,
    );
    const customer = await prisma.customer.create({ data: { companyId: company!.id, ...body } });
    void emitNotification({
      companyId: company!.id,
      category: 'REGISTRATION',
      title: `New customer: ${customer.name}`,
      titleKm: `អតិថិជនថ្មី៖ ${customer.name}`,
      body: customer.phone || customer.email || customer.customerType,
      bodyKm: customer.phone || customer.email || customer.customerType,
      link: '/app/commerce?tab=customers',
      entityType: 'customer',
      entityId: customer.id,
    });
    res.status(201).json({ customer });
  }),
);

// ───────────────────────── Sales Orders, Invoices & Payments ─────────────────────────

commerceRouter.get(
  '/orders',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const status = typeof req.query.status === 'string' && req.query.status ? req.query.status : undefined;
    const channel = typeof req.query.channel === 'string' && req.query.channel ? req.query.channel : undefined;
    const archived = typeof req.query.archived === 'string' ? req.query.archived : 'active'; // active | archived | all
    const feedback = typeof req.query.feedback === 'string' && req.query.feedback ? req.query.feedback : undefined;
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const sort = typeof req.query.sort === 'string' ? req.query.sort : 'newest';

    const where: Record<string, unknown> = { companyId: company!.id };
    if (status) where.status = status === 'COMPLETED' ? { in: ['COMPLETED', 'FULFILLED'] } : status;
    if (channel) where.channel = channel;
    if (archived === 'active') where.archivedAt = null;
    else if (archived === 'archived') where.archivedAt = { not: null };
    if (feedback) where.customerFeedback = feedback;
    // seller=me: only orders this user sold (mobile "My sales").
    if (req.query.seller === 'me') where.sellerId = req.user!.id;
    if (q) {
      where.OR = [
        { orderNumber: { contains: q, mode: 'insensitive' } },
        { customerName: { contains: q, mode: 'insensitive' } },
        { customerPhone: { contains: q, mode: 'insensitive' } },
        { notes: { contains: q, mode: 'insensitive' } },
      ];
    }

    const orderBy =
      sort === 'oldest'
        ? { orderDate: 'asc' as const }
        : sort === 'amount_desc'
          ? { grandTotal: 'desc' as const }
          : sort === 'amount_asc'
            ? { grandTotal: 'asc' as const }
            : { orderDate: 'desc' as const };

    const [items, activeCount, archivedCount] = await Promise.all([
      prisma.salesOrder.findMany({
        where,
        orderBy,
        take: 150,
        include: {
          items: true,
          payments: true,
          returns: { include: { items: true }, orderBy: { createdAt: 'desc' } },
          statusHistory: { orderBy: { createdAt: 'desc' }, take: 5 },
        },
      }),
      prisma.salesOrder.count({ where: { companyId: company!.id, archivedAt: null } }),
      prisma.salesOrder.count({ where: { companyId: company!.id, archivedAt: { not: null } } }),
    ]);
    res.json({
      items: items.map((o) => ({ ...o, allowedNextStatuses: allowedNextStatuses(o.status) })),
      counts: { active: activeCount, archived: archivedCount, all: activeCount + archivedCount },
    });
  }),
);

commerceRouter.post(
  '/orders',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(salesOrderInputSchema, req.body);
    const order = await createSalesOrder({
      companyId: company!.id,
      companyRole: company!.role,
      isPlatformAdmin: isAdmin(req),
      actor: { id: req.user!.id, name: req.user!.name },
      input: body,
    });
    await audit(req, 'commerce.order_create', 'sales_order', order.id, { companyId: company!.id, orderNumber: order.orderNumber, grandTotal: order.grandTotal });
    void emitNotification({
      companyId: company!.id,
      category: 'SALE',
      title: `New order ${order.orderNumber} ($${order.grandTotal.toFixed(2)})`,
      titleKm: `ការបញ្ជាទិញថ្មី ${order.orderNumber} ($${order.grandTotal.toFixed(2)})`,
      body: `${order.customerName} · ${order.channel}`,
      bodyKm: `${order.customerName} · ${order.channel}`,
      link: '/app/commerce?tab=orders',
      entityType: 'sales_order',
      entityId: order.id,
    });
    res.status(201).json({ order });
  }),
);

// ───────────────────────── Auto-Archive Policy & Runner ─────────────────────────

commerceRouter.get(
  '/orders/archive-policy',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const row = await prisma.company.findUnique({
      where: { id: company!.id },
      select: { orderAutoArchiveEnabled: true, orderAutoArchiveWaitDays: true },
    });
    res.json({
      policy: {
        enabled: row?.orderAutoArchiveEnabled ?? false,
        waitDays: row?.orderAutoArchiveWaitDays ?? 7,
      },
    });
  }),
);

commerceRouter.put(
  '/orders/archive-policy',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(z.object({ enabled: z.boolean(), waitDays: z.number().int().min(0).max(365) }), req.body);
    await prisma.company.update({
      where: { id: company!.id },
      data: { orderAutoArchiveEnabled: body.enabled, orderAutoArchiveWaitDays: body.waitDays },
    });
    await audit(req, 'commerce.order_archive_policy_update', 'company', company!.id, { companyId: company!.id, ...body });
    res.json({ policy: body });
  }),
);

commerceRouter.post(
  '/orders/auto-archive/run',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(z.object({ waitDaysOverride: z.number().int().min(0).max(365).optional() }), req.body ?? {});
    const result = await runAutoArchive({
      companyId: company!.id,
      waitDaysOverride: body.waitDaysOverride,
      actor: { id: req.user!.id, name: req.user!.name },
    });
    await audit(req, 'commerce.order_auto_archive_run', 'company', company!.id, { companyId: company!.id, ...result });
    res.json(result);
  }),
);

/** One order with its lines, payments, status history, and returns. */
commerceRouter.get(
  '/orders/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const order = await prisma.salesOrder.findFirst({
      where: { id: req.params.id, companyId: company!.id },
      include: {
        items: true,
        payments: { orderBy: { createdAt: 'desc' } },
        statusHistory: { orderBy: { createdAt: 'desc' } },
        returns: { include: { items: true }, orderBy: { createdAt: 'desc' } },
        warehouse: { select: { id: true, name: true } },
      },
    });
    if (!order) throw notFound('Sales order');
    res.json({ order: { ...order, allowedNextStatuses: allowedNextStatuses(order.status) } });
  }),
);

const deliverySchema = z.object({
  method: z.enum(DELIVERY_METHODS).optional().nullable(),
  courierName: z.string().trim().max(80).optional().nullable(),
  trackingNumber: z.string().trim().max(80).optional().nullable(),
  driverName: z.string().trim().max(80).optional().nullable(),
  driverPhone: z.string().trim().max(40).optional().nullable(),
  expectedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
});

/** Delivery board: ready to send, on the way (late), not received, delivered. */
commerceRouter.get(
  '/deliveries',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    res.json(await deliveryBoard(company!.id));
  }),
);

commerceRouter.patch(
  '/orders/:id/delivery',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(deliverySchema, req.body);
    const order = await updateDelivery(company!.id, req.params.id, body);
    await audit(req, 'commerce.order_delivery_update', 'sales_order', order.id, { companyId: company!.id, ...body });
    res.json({ order });
  }),
);

commerceRouter.post(
  '/orders/:id/picked-up',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(z.object({ notes: z.string().trim().max(300).optional().nullable() }), req.body ?? {});
    const { order } = await markPickedUp(company!.id, req.params.id, { id: req.user!.id, name: req.user!.name }, body.notes);
    await audit(req, 'commerce.order_picked_up', 'sales_order', order.id, { companyId: company!.id });
    res.json({ order });
  }),
);

/** Seller-managed order status update + manual receipt confirmation (never allows direct payment/accounting edits). */
commerceRouter.post(
  '/orders/:id/status',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    if (req.body && ('paymentStatus' in req.body || 'paidAmount' in req.body)) {
      throw new HttpError(403, 'Payment status cannot be edited directly; record verified payments or refunds instead.');
    }
    const body = parse(
      z.object({
        status: z.enum(ORDER_STATUSES),
        confirmationSource: z.enum(CONFIRMATION_SOURCES).optional().nullable(),
        confirmationOrigin: z.enum(CONFIRMATION_ORIGINS).optional().nullable(),
        notes: z.string().trim().max(500).optional().nullable(),
        idempotencyKey: z.string().trim().max(120).optional().nullable(),
        delivery: deliverySchema.optional().nullable(),
      }),
      req.body,
    );
    if (body.status === 'CANCELLED') {
      // Same rule as POST /orders/:id/cancel: once money or goods moved, only a sales manager may cancel.
      const existing = await prisma.salesOrder.findFirst({
        where: { id: req.params.id, companyId: company!.id },
        select: { paidAmount: true, paymentStatus: true, status: true, fulfillmentStatus: true },
      });
      if (existing && (existing.paidAmount > 0 || existing.paymentStatus !== 'UNPAID' || existing.status === 'FULFILLED' || existing.fulfillmentStatus !== 'UNFULFILLED')) {
        await assertUserModuleAccess(req, company!, 'sales_commerce', 'APPROVE').catch(() => {
          throw new HttpError(403, 'This order is already paid or sent. Ask a sales manager to cancel it.');
        });
      }
    }
    const { order, duplicate } = await updateOrderStatus({
      companyId: company!.id,
      orderId: req.params.id,
      toStatus: body.status,
      confirmationSource: body.confirmationSource ?? null,
      confirmationOrigin: body.confirmationOrigin ?? null,
      notes: body.notes ?? null,
      idempotencyKey: body.idempotencyKey ?? null,
      delivery: body.delivery ?? null,
      actor: { id: req.user!.id, name: req.user!.name },
    });
    if (!duplicate) {
      await audit(req, 'commerce.order_status_update', 'sales_order', order.id, {
        companyId: company!.id,
        toStatus: body.status,
        confirmationSource: body.confirmationSource ?? null,
        confirmationOrigin: body.confirmationOrigin ?? (body.status === 'RECEIVED' ? 'SELLER_RECORDED' : null),
      });
    }
    res.json({ order: { ...order, allowedNextStatuses: allowedNextStatuses(order.status) }, duplicate });
  }),
);

/** Seller-recorded customer feedback (never assumed from delivery/receipt). */
commerceRouter.post(
  '/orders/:id/feedback',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        feedback: z.enum(CUSTOMER_FEEDBACKS),
        notes: z.string().trim().max(500).optional().nullable(),
      }),
      req.body,
    );
    const order = await recordOrderFeedback({
      companyId: company!.id,
      orderId: req.params.id,
      feedback: body.feedback,
      notes: body.notes ?? null,
      actor: { id: req.user!.id, name: req.user!.name },
    });
    await audit(req, 'commerce.order_feedback_recorded', 'sales_order', order.id, { companyId: company!.id, feedback: body.feedback });
    res.json({ order: { ...order, allowedNextStatuses: allowedNextStatuses(order.status) } });
  }),
);

/** Partial or full return creation (allowed even on archived orders; does not restore stock or refund yet). */
commerceRouter.post(
  '/orders/:id/returns',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        reason: z.string().trim().min(2).max(300),
        condition: z.enum(RETURN_CONDITIONS).default('GOOD'),
        resolution: z.enum(RETURN_RESOLUTIONS).default('REFUND'),
        notes: z.string().trim().max(500).optional().nullable(),
        idempotencyKey: z.string().trim().max(120).optional().nullable(),
        items: z
          .array(
            z.object({
              orderItemId: z.string().uuid(),
              quantity: z.number().int().positive(),
              condition: z.enum(RETURN_CONDITIONS).optional(),
              restockable: z.boolean().optional(),
            }),
          )
          .min(1),
      }),
      req.body,
    );
    const { orderReturn, duplicate } = await createOrderReturn({
      companyId: company!.id,
      orderId: req.params.id,
      reason: body.reason,
      condition: body.condition,
      resolution: body.resolution,
      notes: body.notes ?? null,
      idempotencyKey: body.idempotencyKey ?? null,
      items: body.items,
      actor: { id: req.user!.id, name: req.user!.name },
    });
    if (!duplicate) {
      void emitNotification({
        companyId: company!.id,
        category: 'RETURN',
        title: `Return requested: ${orderReturn.returnNumber}`,
        titleKm: `សំណើប្រគល់ទំនិញវិញ៖ ${orderReturn.returnNumber}`,
        body: `${body.reason} (${body.resolution})`,
        bodyKm: `${body.reason} (${body.resolution})`,
        link: '/app/commerce?tab=orders',
        entityType: 'sales_order_return',
        entityId: orderReturn.id,
      });
    }
    if (!duplicate) {
      await audit(req, 'commerce.order_return_created', 'sales_order_return', orderReturn.id, {
        companyId: company!.id,
        orderId: req.params.id,
        returnNumber: orderReturn.returnNumber,
        returnType: orderReturn.returnType,
      });
    }
    res.status(duplicate ? 200 : 201).json({ orderReturn, duplicate });
  }),
);

/** Receive & inspect returned items — restores inventory ONLY for good/unopened restockable items. */
commerceRouter.post(
  '/orders/:id/returns/:returnId/inspect',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        notes: z.string().trim().max(500).optional().nullable(),
        resolveIfNoRefund: z.boolean().optional(),
        itemInspections: z
          .array(
            z.object({
              returnItemId: z.string().uuid(),
              condition: z.enum(RETURN_CONDITIONS),
              restockable: z.boolean().optional(),
            }),
          )
          .optional(),
      }),
      req.body ?? {},
    );
    const result = await inspectOrderReturn({
      companyId: company!.id,
      orderId: req.params.id,
      returnId: req.params.returnId,
      notes: body.notes ?? null,
      resolveIfNoRefund: body.resolveIfNoRefund,
      itemInspections: body.itemInspections,
      actor: { id: req.user!.id, name: req.user!.name },
    });
    await audit(req, 'commerce.order_return_inspected', 'sales_order_return', result.orderReturn.id, {
      companyId: company!.id,
      restoredUnits: result.restoredUnits,
    });
    res.json(result);
  }),
);

/** Explicit refund processing for an order return (never triggered automatically by status change). */
commerceRouter.post(
  '/orders/:id/returns/:returnId/refund',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    // Money goes back out: a sales manager (Sales APPROVE) refunds, a seller only records the return.
    await assertUserModuleAccess(req, company!, 'sales_commerce', 'APPROVE');
    const body = parse(
      z.object({
        amount: z.number().positive(),
        method: z.enum(['CASH', 'BANK_TRANSFER', 'KHQR', 'CARD']).default('CASH'),
        reference: z.string().trim().max(120).optional().nullable(),
        ledgerAccountCode: z.string().trim().max(20).optional().nullable(),
        notes: z.string().trim().max(300).optional().nullable(),
      }),
      req.body,
    );
    const result = await refundOrderReturn({
      ledgerAccountCode: body.ledgerAccountCode ?? null,
      companyId: company!.id,
      orderId: req.params.id,
      returnId: req.params.returnId,
      amount: body.amount,
      method: body.method,
      reference: body.reference ?? null,
      notes: body.notes ?? null,
      actor: { id: req.user!.id, name: req.user!.name },
    });
    if (!result.duplicate) {
      await audit(req, 'commerce.order_return_refunded', 'sales_order_return', result.orderReturn.id, {
        companyId: company!.id,
        amount: body.amount,
        method: body.method,
      });
    }
    res.json(result);
  }),
);

/** A return on a sale still owed: lower what the customer owes (credit note) instead of paying money back. */
commerceRouter.post(
  '/orders/:id/returns/:returnId/credit',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    await assertUserModuleAccess(req, company!, 'sales_commerce', 'APPROVE');
    const body = parse(z.object({ amount: z.number().positive(), notes: z.string().trim().max(300).optional().nullable() }), req.body);
    const result = await creditOrderReturn({
      companyId: company!.id,
      orderId: req.params.id,
      returnId: req.params.returnId,
      amount: body.amount,
      notes: body.notes ?? null,
      actor: { id: req.user!.id, name: req.user!.name },
    });
    if (!result.duplicate) {
      await audit(req, 'commerce.order_return_credited', 'sales_order_return', result.orderReturn.id, { companyId: company!.id, amount: body.amount });
    }
    res.json(result);
  }),
);

commerceRouter.post(
  '/orders/:id/returns/:returnId/reject',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(z.object({ notes: z.string().trim().max(300).optional().nullable() }), req.body ?? {});
    const orderReturn = await rejectOrderReturn({
      companyId: company!.id,
      orderId: req.params.id,
      returnId: req.params.returnId,
      notes: body.notes ?? null,
      actor: { id: req.user!.id, name: req.user!.name },
    });
    await audit(req, 'commerce.order_return_rejected', 'sales_order_return', orderReturn.id, { companyId: company!.id });
    res.json({ orderReturn });
  }),
);

commerceRouter.post(
  '/orders/:id/archive',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(z.object({ notes: z.string().trim().max(300).optional().nullable() }), req.body ?? {});
    const order = await archiveOrder({
      companyId: company!.id,
      orderId: req.params.id,
      notes: body.notes ?? null,
      actor: { id: req.user!.id, name: req.user!.name },
    });
    await audit(req, 'commerce.order_archived', 'sales_order', order.id, { companyId: company!.id, mode: 'MANUAL' });
    res.json({ order: { ...order, allowedNextStatuses: allowedNextStatuses(order.status) } });
  }),
);

commerceRouter.post(
  '/orders/:id/unarchive',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const order = await unarchiveOrder(company!.id, req.params.id);
    await audit(req, 'commerce.order_unarchived', 'sales_order', order.id, { companyId: company!.id });
    res.json({ order: { ...order, allowedNextStatuses: allowedNextStatuses(order.status) } });
  }),
);

// ───────────────────────── Discounts: rules, "Give discount", approvals ─────────────────────────

const discountInput = z.object({ type: z.enum(DISCOUNT_TYPES), value: z.number().min(0) }).nullable();
const giveDiscountSchema = z.object({
  lines: z.array(z.object({ itemId: z.string().uuid(), discount: discountInput })).max(200).default([]),
  order: discountInput.default(null),
  reason: z.enum(DISCOUNT_REASONS).optional().nullable(),
  note: z.string().trim().max(300).optional().nullable(),
  showDiscount: z.boolean().optional(),
});

async function limitFor(req: Parameters<typeof isAdmin>[0], company: { id: string; role: string | null }) {
  return discountLimitPct({ companyId: company.id, userId: req.user!.id, companyRole: company.role, isPlatformAdmin: isAdmin(req) });
}

/** Discount rules + this person's own limit (for the order screens). */
commerceRouter.get(
  '/discount-policy',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const mine = await limitFor(req, company!);
    res.json({
      policy: mine.policy,
      myLimitPct: mine.limitPct,
      myLimitBasis: mine.basis,
      reasons: DISCOUNT_REASONS.map((code) => ({ code, ...DISCOUNT_REASON_LABELS[code] })),
    });
  }),
);

commerceRouter.put(
  '/discount-policy',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'ADMIN');
    const body = parse(
      z.object({
        sellerMaxPct: z.number().min(0).max(100),
        leadMaxPct: z.number().min(0).max(100),
        requireReason: z.boolean(),
        showDiscountByDefault: z.boolean(),
      }),
      req.body,
    );
    if (body.leadMaxPct < body.sellerMaxPct) throw new HttpError(400, "A team lead's limit can't be lower than a seller's.");
    const saved = await prisma.salesDiscountPolicy.upsert({
      where: { companyId: company!.id },
      create: { companyId: company!.id, ...body, updatedByName: req.user!.name },
      update: { ...body, updatedByName: req.user!.name },
    });
    await audit(req, 'commerce.discount_policy_update', 'sales_discount_policy', saved.id, { companyId: company!.id, ...body });
    res.json({ policy: saved });
  }),
);

/** "Give discount" on an unpaid order: applied now if within the person's limit, otherwise sent for approval. */
commerceRouter.post(
  '/orders/:id/discount',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(giveDiscountSchema, req.body);
    const order = await prisma.salesOrder.findFirst({ where: { id: req.params.id, companyId: company!.id }, include: { items: true } });
    if (!order) throw notFound('Sales order');
    assertDiscountable(order);

    const { limitPct, policy } = await limitFor(req, company!);
    const request: OrderDiscountRequest = {
      lines: body.lines,
      order: body.order,
      reason: body.reason ?? null,
      note: body.note ?? null,
      showDiscount: body.showDiscount ?? order.showDiscount,
    };
    const preview = previewOrderDiscount(order, request);
    if (preview.totalDiscount > 0 && policy.requireReason && !request.reason) throw new HttpError(400, 'Choose a reason for the discount.');
    if (preview.grandTotal + 0.001 < order.paidAmount) {
      throw new HttpError(409, `The customer already paid $${order.paidAmount.toFixed(2)}; the new total can't be lower than that.`);
    }

    if (preview.discountPct > limitPct + 0.001) {
      // Above this person's limit: save as a request for a team lead / manager
      const saved = await prisma.salesOrder.update({
        where: { id: order.id },
        data: {
          discountRequestStatus: 'PENDING',
          discountRequest: {
            ...request,
            discountPct: preview.discountPct,
            newTotal: preview.grandTotal,
            oldTotal: order.grandTotal,
            requestedById: req.user!.id,
            requestedByName: req.user!.name,
            requestedAt: new Date().toISOString(),
          } as unknown as P.InputJsonValue,
        },
        include: { items: true, payments: true },
      });
      await audit(req, 'commerce.discount_request', 'sales_order', order.id, { companyId: company!.id, discountPct: preview.discountPct, limitPct });
      return res.status(202).json({ pending: true, limitPct, discountPct: preview.discountPct, order: saved });
    }

    await applyOrderDiscount(company!.id, order.id, request, { id: req.user!.id, name: req.user!.name });
    const updated = await prisma.salesOrder.findUnique({ where: { id: order.id }, include: { items: true, payments: true } });
    await audit(req, 'commerce.discount_apply', 'sales_order', order.id, { companyId: company!.id, discountPct: preview.discountPct, reason: request.reason });
    res.json({ pending: false, discountPct: preview.discountPct, order: updated });
  }),
);

/** Discount requests waiting for someone whose limit covers them (team leads, managers, owners/admins). */
commerceRouter.get(
  '/discount-requests',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const { limitPct } = await limitFor(req, company!);
    const rows = await prisma.salesOrder.findMany({
      where: { companyId: company!.id, discountRequestStatus: 'PENDING' },
      orderBy: { updatedAt: 'desc' },
      take: 100,
      select: { id: true, orderNumber: true, customerName: true, grandTotal: true, paidAmount: true, currency: true, discountRequest: true, sellerName: true },
    });
    const items = rows
      .map((r) => ({ ...r, request: r.discountRequest as { discountPct: number; requestedById: string; requestedByName: string; reason: string | null; note: string | null; newTotal: number; oldTotal: number; requestedAt: string } }))
      .map((r) => ({ ...r, canDecide: r.request.discountPct <= limitPct + 0.001 && r.request.requestedById !== req.user!.id }));
    res.json({ items, myLimitPct: limitPct });
  }),
);

commerceRouter.post(
  '/orders/:id/discount/decide',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().max(300).optional() }), req.body);
    const order = await prisma.salesOrder.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!order || order.discountRequestStatus !== 'PENDING' || !order.discountRequest) throw notFound('Discount request');
    const request = order.discountRequest as unknown as OrderDiscountRequest & { discountPct: number; requestedById: string; requestedByName: string };
    if (request.requestedById === req.user!.id) throw new HttpError(403, 'Someone else has to approve your own discount request.');
    const { limitPct } = await limitFor(req, company!);
    if (request.discountPct > limitPct + 0.001) {
      throw new HttpError(403, `This request is ${request.discountPct}% but you can approve up to ${limitPct}%. A manager or the owner needs to approve it.`);
    }

    if (body.decision === 'REJECT') {
      await prisma.salesOrder.update({ where: { id: order.id }, data: { discountRequestStatus: 'REJECTED' } });
      await audit(req, 'commerce.discount_reject', 'sales_order', order.id, { companyId: company!.id, note: body.note ?? null });
      return res.json({ decision: 'REJECT' });
    }
    await applyOrderDiscount(
      company!.id,
      order.id,
      { lines: request.lines ?? [], order: request.order ?? null, reason: request.reason ?? null, note: request.note ?? null, showDiscount: request.showDiscount ?? true },
      { id: req.user!.id, name: req.user!.name },
      req.user!.name,
    );
    await audit(req, 'commerce.discount_approve', 'sales_order', order.id, { companyId: company!.id, discountPct: request.discountPct, requestedBy: request.requestedByName });
    const updated = await prisma.salesOrder.findUnique({ where: { id: order.id }, include: { items: true, payments: true } });
    res.json({ decision: 'APPROVE', order: updated });
  }),
);

/** Take the stock out for a sale that was confirmed with "Cut stock now" off (goods now arrived / delivered). */
commerceRouter.post(
  '/orders/:id/cut-stock',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const order = await prisma.salesOrder.findFirst({ where: { id: req.params.id, companyId: company!.id }, include: { items: { select: { productId: true, quantity: true } } } });
    if (!order) throw notFound('Sales order');
    if (order.stockDeducted) throw new HttpError(409, 'Stock for this order is already taken out.');
    if (['PENDING', 'CANCELLED', 'REFUNDED'].includes(order.status)) throw new HttpError(409, 'Confirm the order first.');
    await assertEnoughStockForOrder(company!.id, order.items, order);
    await deductOrderStockIdempotent(company!.id, order.id, req.user!.id, req.user!.name);
    res.json({ ok: true });
  }),
);

commerceRouter.post(
  '/orders/:id/confirm',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const existing = await prisma.salesOrder.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Sales order');
    if (existing.status === 'CANCELLED') throw new HttpError(409, 'Cancelled order cannot be confirmed');
    // Sale order -> sale invoice. Options: paid now (into which Cash / Bank account) or owed (Accounts Receivable),
    // and whether stock comes out now (needs each product's cost) or later on delivery.
    const body = parse(
      z.object({
        cutStock: z.boolean().optional(),
        payNow: z
          .object({
            method: z.enum(PAYMENT_METHODS).default('CASH'),
            ledgerAccountCode: z.string().trim().max(20).optional().nullable(),
            amount: z.number().positive().optional(),
            reference: z.string().trim().max(120).optional().nullable(),
          })
          .optional()
          .nullable(),
      }),
      req.body ?? {},
    );
    const cutStock = body.cutStock !== false;
    if (cutStock && !existing.stockDeducted) {
      const lines = await prisma.salesOrderItem.findMany({ where: { orderId: existing.id }, select: { productId: true, quantity: true, fulfilledQty: true, unitCost: true } });
      await assertEnoughStockForOrder(company!.id, lines, existing);
    }
    if (body.payNow) await moneyAccountFor(company!.id, body.payNow.method, body.payNow.ledgerAccountCode);

    await prisma.salesOrder.update({ where: { id: existing.id }, data: { status: 'CONFIRMED', sellerId: existing.sellerId ?? req.user!.id, sellerName: existing.sellerName ?? req.user!.name } });
    if (cutStock) await deductOrderStockIdempotent(company!.id, existing.id, req.user!.id, req.user!.name);
    const invoice = await issueInvoiceFromSalesOrder(company!.id, existing.id, req.user!.id, req.user!.name);
    let receiptDocumentId: string | null = null;
    if (body.payNow) {
      const now = await prisma.salesOrder.findUniqueOrThrow({ where: { id: existing.id }, select: { grandTotal: true, paidAmount: true } });
      const owed = Math.round((now.grandTotal - now.paidAmount) * 100) / 100;
      const amount = Math.min(body.payNow.amount ?? owed, owed);
      if (amount > 0) {
        const r = await recordOrderPayment({
          companyId: company!.id,
          orderId: existing.id,
          amount,
          method: body.payNow.method,
          reference: body.payNow.reference ?? null,
          ledgerAccountCode: body.payNow.ledgerAccountCode ?? null,
          idempotencyKey: `confirm-pay:${existing.id}`,
          actor: { id: req.user!.id, name: req.user!.name },
        });
        receiptDocumentId = r.receiptDocumentId;
      }
    }
    const order = await prisma.salesOrder.findUnique({ where: { id: existing.id }, include: { items: true, payments: true } });
    res.json({ order, invoiceDocumentId: invoice.id, receiptDocumentId });
  }),
);

commerceRouter.post(
  '/orders/:id/generate-invoice',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const invoice = await issueInvoiceFromSalesOrder(company!.id, req.params.id, req.user!.id, req.user!.name);
    res.status(201).json({ invoice });
  }),
);

commerceRouter.post(
  '/orders/:id/payments',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const order = await prisma.salesOrder.findFirst({ where: { id: req.params.id, companyId: company!.id }, select: { id: true } });
    if (!order) throw notFound('Sales order');

    const body = parse(
      z.object({
        amount: z.number().positive(),
        method: z.enum(PAYMENT_METHODS).default('CASH'),
        reference: z.string().trim().max(120).optional().nullable(),
        receivingAccount: z.string().trim().max(120).optional().nullable(),
        ledgerAccountCode: z.string().trim().max(20).optional().nullable(),
        notes: z.string().trim().max(300).optional().nullable(),
        idempotencyKey: z.string().trim().min(8).max(120).optional().nullable(),
      }),
      req.body,
    );

    const result = await recordOrderPayment({
      ledgerAccountCode: body.ledgerAccountCode ?? null,
      companyId: company!.id,
      orderId: order.id,
      amount: body.amount,
      method: body.method,
      reference: body.reference ?? null,
      receivingAccount: body.receivingAccount ?? null,
      notes: body.notes ?? null,
      idempotencyKey: body.idempotencyKey ?? null,
      actor: { id: req.user!.id, name: req.user!.name },
    });
    if (!result.duplicate) {
      await audit(req, 'commerce.payment_record', 'commerce_payment', result.payment.id, { companyId: company!.id, orderId: order.id, amount: body.amount });
    }
    res.status(result.duplicate ? 200 : 201).json({ payment: result.payment, order: result.order, receiptDocumentId: result.receiptDocumentId });
  }),
);

commerceRouter.post(
  '/orders/:id/cancel',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(z.object({ reason: z.string().trim().min(3).max(300) }), req.body);
    const existing = await prisma.salesOrder.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Sales order');
    // A seller may cancel an order nobody has paid or delivered yet; once money or goods moved, a manager decides.
    if (existing.paidAmount > 0 || existing.paymentStatus !== 'UNPAID' || existing.status === 'FULFILLED' || existing.fulfillmentStatus !== 'UNFULFILLED') {
      await assertUserModuleAccess(req, company!, 'sales_commerce', 'APPROVE').catch(() => {
        throw new HttpError(403, 'This order is already paid or sent. Ask a sales manager to cancel it.');
      });
    }

    await restoreOrderStockIdempotent(company!.id, existing.id, req.user!.id, req.user!.name);
    const order = await prisma.salesOrder.update({
      where: { id: existing.id },
      data: { status: 'CANCELLED', cancelReason: body.reason },
      include: { items: true, payments: true },
    });
    await audit(req, 'commerce.order_cancel', 'sales_order', order.id, { companyId: company!.id, reason: body.reason });
    res.json({ order });
  }),
);

commerceRouter.get(
  '/payments',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const items = await prisma.commercePayment.findMany({
      where: { companyId: company!.id },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { order: { select: { id: true, orderNumber: true, customerName: true, grandTotal: true } } },
    });
    res.json({ items });
  }),
);

// ───────────────────────── Isolated Online Sales Store & Payment Branding ─────────────────────────

const optionalUrl = z
  .string()
  .trim()
  .max(400)
  .refine((v) => v === '' || /^https?:\/\//i.test(v), 'Links must start with http:// or https://')
  .optional()
  .nullable();

const salesBrandingSchema = z.object({
  brandName: z.string().trim().max(120).optional().nullable(),
  brandNameKm: z.string().trim().max(120).optional().nullable(),
  logoUrl: z.string().trim().max(400).optional().nullable(),
  qrImageUrl: z.string().trim().max(400).optional().nullable(),
  bakongAccountId: z.string().trim().max(120).optional().nullable(),
  bankName: z.string().trim().max(120).optional().nullable(),
  accountName: z.string().trim().max(120).optional().nullable(),
  contactName: z.string().trim().max(120).optional().nullable(),
  contactPhone: z.string().trim().max(60).optional().nullable(),
  contactEmail: z.string().trim().max(120).optional().nullable(),
  telegramGroupUrl: optionalUrl,
  telegramContactUrl: optionalUrl,
  facebookPageUrl: optionalUrl,
  facebookGroupUrl: optionalUrl,
  messengerUrl: optionalUrl,
  whatsappUrl: optionalUrl,
  tiktokUrl: optionalUrl,
  websiteUrl: optionalUrl,
  paymentNote: z.string().trim().max(400).optional().nullable(),
});

const brandingAssetUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });

commerceRouter.get(
  '/payment-branding',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const [branding, comp] = await Promise.all([
      prisma.salesStoreBranding.findUnique({ where: { companyId: company!.id } }),
      prisma.company.findUnique({ where: { id: company!.id }, select: { name: true, displayName: true, phone: true, logoUrl: true } }),
    ]);
    res.json({
      branding,
      companyFallback: {
        name: comp?.displayName || comp?.name || '',
        phone: comp?.phone || null,
        logoUrl: comp?.logoUrl || null,
      },
    });
  }),
);

commerceRouter.put(
  '/payment-branding',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    // Managers only: this changes where customers send money / company-wide settings.
    await assertUserModuleAccess(req, company!, 'sales_commerce', 'APPROVE');
    const body = parse(salesBrandingSchema, req.body ?? {});
    const clean = (v?: string | null) => (v && v.trim() ? v.trim() : null);
    const data = {
      brandName: clean(body.brandName),
      brandNameKm: clean(body.brandNameKm),
      ...(body.logoUrl !== undefined ? { logoUrl: clean(body.logoUrl) } : {}),
      ...(body.qrImageUrl !== undefined ? { qrImageUrl: clean(body.qrImageUrl) } : {}),
      bakongAccountId: clean(body.bakongAccountId),
      bankName: clean(body.bankName),
      accountName: clean(body.accountName),
      contactName: clean(body.contactName),
      contactPhone: clean(body.contactPhone),
      contactEmail: clean(body.contactEmail),
      telegramGroupUrl: clean(body.telegramGroupUrl),
      telegramContactUrl: clean(body.telegramContactUrl),
      facebookPageUrl: clean(body.facebookPageUrl),
      facebookGroupUrl: clean(body.facebookGroupUrl),
      messengerUrl: clean(body.messengerUrl),
      whatsappUrl: clean(body.whatsappUrl),
      tiktokUrl: clean(body.tiktokUrl),
      websiteUrl: clean(body.websiteUrl),
      paymentNote: clean(body.paymentNote),
      updatedByName: req.user!.name,
    };
    const branding = await prisma.salesStoreBranding.upsert({
      where: { companyId: company!.id },
      create: { companyId: company!.id, ...data },
      update: data,
    });
    await audit(req, 'commerce.payment_branding_update', 'sales_store_branding', branding.id, { companyId: company!.id, brandName: branding.brandName });
    res.json({ branding });
  }),
);

commerceRouter.post(
  '/payment-branding/upload',
  brandingAssetUpload.single('file'),
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    // Managers only: this changes where customers send money / company-wide settings.
    await assertUserModuleAccess(req, company!, 'sales_commerce', 'APPROVE');
    const kind = req.body?.kind === 'qr' ? 'qr' : 'logo';
    if (!req.file) throw new HttpError(400, 'Image file is required');
    const detected = detectProofType(req.file.buffer);
    if (!detected || detected.ext === 'pdf') {
      throw new HttpError(415, 'Please upload a PNG, JPG, or WEBP image (max 5 MB).');
    }
    const dir = join(COMPANY_ASSETS_DIR, company!.id);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const fileName = `sales-${kind}-${randomUUID()}.${detected.ext}`;
    writeFileSync(join(dir, fileName), req.file.buffer);
    const url = `/api/v1/public/company-assets/${company!.id}/${fileName}`;
    const patch = kind === 'qr' ? { qrImageUrl: url } : { logoUrl: url };
    const branding = await prisma.salesStoreBranding.upsert({
      where: { companyId: company!.id },
      create: { companyId: company!.id, ...patch, updatedByName: req.user!.name },
      update: { ...patch, updatedByName: req.user!.name },
    });
    await audit(req, 'commerce.payment_branding_asset_upload', 'sales_store_branding', branding.id, { companyId: company!.id, kind });
    res.status(201).json({ url, kind, branding });
  }),
);

// ───────────────────────── Inventory Dashboard, Fulfillment & Movements ─────────────────────────

commerceRouter.get(
  '/inventory/dashboard',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const data = await computeInventoryDashboard(company!.id);
    res.json(data);
  }),
);

commerceRouter.post(
  '/orders/:id/fulfill',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        items: z
          .array(z.object({ orderItemId: z.string().uuid(), quantity: z.number().int().positive() }))
          .min(1),
      }),
      req.body,
    );
    const order = await fulfillOrderItemsIdempotent(company!.id, req.params.id, body.items, req.user!.id, req.user!.name);
    res.json({ order });
  }),
);

commerceRouter.get(
  '/inventory/movements',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const q = parse(
      z.object({
        productId: z.string().uuid().optional(),
        movementType: z.enum(['OPENING', 'RECEIPT', 'SALE_ISSUE', 'RETURN', 'SUPPLIER_RETURN', 'DAMAGED', 'ADJUSTMENT', 'TRANSFER']).optional(),
        warehouse: z.string().trim().max(80).optional(),
        q: z.string().trim().max(80).optional(),
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        limit: z.coerce.number().int().min(10).max(500).default(200),
      }),
      req.query,
    );
    const where: Record<string, unknown> = { companyId: company!.id };
    if (q.from || q.to) {
      where.createdAt = {
        ...(q.from ? { gte: new Date(`${q.from}T00:00:00`) } : {}),
        ...(q.to ? { lt: new Date(new Date(`${q.to}T00:00:00`).getTime() + 86_400_000) } : {}),
      };
    }
    if (q.productId) where.productId = q.productId;
    if (q.movementType) where.movementType = q.movementType;
    if (q.warehouse) where.OR = [{ warehouse: q.warehouse }, { targetWarehouse: q.warehouse }];
    if (q.q) {
      where.AND = [
        {
          OR: [
            { reason: { contains: q.q, mode: 'insensitive' } },
            { notes: { contains: q.q, mode: 'insensitive' } },
            { product: { name: { contains: q.q, mode: 'insensitive' } } },
            { product: { sku: { contains: q.q, mode: 'insensitive' } } },
          ],
        },
      ];
    }
    const items = await prisma.inventoryMovement.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: q.limit,
      include: { product: { select: { id: true, sku: true, name: true, stockQty: true, reservedQty: true } } },
    });
    res.json({ items });
  }),
);

commerceRouter.post(
  '/inventory/movements',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        productId: z.string().uuid(),
        movementType: z.enum(['OPENING', 'RECEIPT', 'SALE_ISSUE', 'RETURN', 'SUPPLIER_RETURN', 'DAMAGED', 'ADJUSTMENT', 'TRANSFER']),
        quantityDelta: z.number().int().refine((n) => n !== 0, 'Quantity change cannot be 0'),
        unitCost: z.number().min(0).optional().nullable(),
        warehouse: z.string().trim().max(80).optional(),
        targetWarehouse: z.string().trim().max(80).optional().nullable(),
        reason: z.string().trim().max(300).optional().nullable(),
        referenceType: z.string().trim().max(60).optional(),
        referenceId: z.string().trim().max(120).optional(),
        idempotencyKey: z.string().trim().max(120).optional(),
        notes: z.string().trim().max(300).optional(),
      }),
      req.body,
    );
    if (body.movementType === 'TRANSFER') {
      throw new HttpError(422, 'Moving stock between warehouses now uses Stock Transfers (POST /commerce/stock-transfers), so transfer policies apply.');
    }
    const movement = await applyInventoryMovement(company!.id, {
      productId: body.productId,
      movementType: body.movementType,
      quantityDelta: body.quantityDelta,
      unitCost: body.unitCost ?? null,
      warehouse: body.warehouse,
      targetWarehouse: body.targetWarehouse ?? null,
      reason: body.reason ?? null,
      referenceType: body.referenceType,
      referenceId: body.referenceId,
      idempotencyKey: body.idempotencyKey,
      notes: body.notes,
      actorId: req.user!.id,
      actorName: req.user!.name,
    });
    res.status(201).json({ movement });
  }),
);

/** Real-world Physical Stocktake / Cycle Count: compares counted quantities vs system on-hand and posts atomic variance adjustments. */
commerceRouter.post(
  '/inventory/stocktake',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        warehouse: z.string().trim().min(1).max(80).default('Main Warehouse'),
        notes: z.string().trim().max(240).optional().nullable(),
        items: z
          .array(
            z.object({
              productId: z.string().uuid(),
              countedQty: z.number().int().min(0),
            }),
          )
          .min(1)
          .max(200),
      }),
      req.body,
    );

    const productIds = [...new Set(body.items.map((i) => i.productId))];
    const dbProds = await prisma.product.findMany({
      where: { companyId: company!.id, id: { in: productIds } },
      select: { id: true, name: true, sku: true, purchaseCost: true },
    });
    // System quantity = what this warehouse holds (the variance is posted to this warehouse), not the company total.
    const whOnHand = await warehouseOnHandMap(company!.id, productIds, body.warehouse);
    const prodMap = new Map(dbProds.map((p) => [p.id, { ...p, stockQty: whOnHand.get(p.id) ?? 0 }]));

    const batchRef = `ST-${Date.now().toString(36).toUpperCase()}`;
    const adjustments: { productId: string; sku: string; name: string; systemQty: number; countedQty: number; delta: number; valueImpact: number }[] = [];

    for (const item of body.items) {
      const prod = prodMap.get(item.productId);
      if (!prod) continue;
      const delta = item.countedQty - prod.stockQty;
      if (delta === 0) continue;
      const reason = body.notes?.trim() ? `Physical stocktake (${batchRef}): ${body.notes.trim()}` : `Physical stocktake (${batchRef})`;
      await applyInventoryMovement(company!.id, {
        productId: prod.id,
        movementType: 'ADJUSTMENT',
        quantityDelta: delta,
        unitCost: prod.purchaseCost,
        warehouse: body.warehouse,
        enforceWarehouseStock: false, // a stocktake records physical reality
        reason,
        notes: reason,
        referenceType: 'STOCKTAKE',
        referenceId: batchRef,
        idempotencyKey: `stocktake:${batchRef}:${prod.id}`,
        actorId: req.user!.id,
        actorName: req.user!.name,
      });
      adjustments.push({
        productId: prod.id,
        sku: prod.sku,
        name: prod.name,
        systemQty: prod.stockQty,
        countedQty: item.countedQty,
        delta,
        valueImpact: Math.round(delta * (prod.purchaseCost ?? 0) * 100) / 100,
      });
    }

    await audit(req, 'inventory.stocktake_posted', 'inventory', batchRef, {
      companyId: company!.id,
      warehouse: body.warehouse,
      adjustedSkus: adjustments.length,
    });
    res.status(201).json({ batchRef, adjustedCount: adjustments.length, adjustments });
  }),
);

/** Update per-product stock policy (reorder level, low-stock alert threshold, default warehouse, negative stock rule, unit cost). */
commerceRouter.patch(
  '/inventory/products/:id/settings',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const existing = await prisma.product.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Product');
    const body = parse(
      z.object({
        reorderLevel: z.number().int().min(0).max(100000).optional(),
        lowStockThreshold: z.number().int().min(0).max(100000).optional(),
        defaultWarehouse: z.string().trim().min(1).max(80).optional(),
        allowNegativeStock: z.boolean().optional(),
        trackInventory: z.boolean().optional(),
        purchaseCost: z.number().min(0).nullable().optional(),
      }),
      req.body,
    );
    const updated = await prisma.product.update({
      where: { id: existing.id },
      data: body,
    });
    await audit(req, 'inventory.policy_updated', 'product', updated.id, { companyId: company!.id, ...body });
    res.json({ product: updated });
  }),
);

// ───────────────────────── Meta OAuth & Social Publishing ─────────────────────────

commerceRouter.get(
  '/social/accounts',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const cfg = getMetaOAuthConfig();
    const accounts = await prisma.socialAccount.findMany({
      where: { companyId: company!.id, status: { not: 'DISCONNECTED' } },
      orderBy: { createdAt: 'desc' },
      select: { id: true, platform: true, pageId: true, pageName: true, instagramBusinessId: true, tokenExpiresAt: true, scopes: true, status: true, connectedByName: true, createdAt: true },
    });
    res.json({
      metaConfigured: cfg.configured,
      oauthUrl: buildMetaOAuthUrl(company!.id),
      items: accounts,
    });
  }),
);

/** Stores an OAuth-authorized Facebook Page access token (never accepts a Page ID without an OAuth token). */
commerceRouter.post(
  '/social/accounts/connect-oauth',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    // Connecting or removing the company's pages is a manager decision, not a seller's.
    await assertUserModuleAccess(req, company!, 'sales_commerce', 'APPROVE');
    const body = parse(
      z.object({
        platform: z.enum(['FACEBOOK_PAGE', 'INSTAGRAM']).default('FACEBOOK_PAGE'),
        pageId: z.string().trim().min(3).max(80),
        pageName: z.string().trim().min(1).max(160),
        pageAccessToken: z.string().trim().min(20, 'Official Meta OAuth Page Access Token is required'),
        instagramBusinessId: z.string().trim().max(80).optional().nullable(),
      }),
      req.body,
    );
    await assertSocialAccountSlot(company!.id, body.platform, body.pageId);
    const account = await prisma.socialAccount.upsert({
      where: { companyId_platform_pageId: { companyId: company!.id, platform: body.platform, pageId: body.pageId } },
      create: {
        companyId: company!.id,
        platform: body.platform,
        pageId: body.pageId,
        pageName: body.pageName,
        instagramBusinessId: body.instagramBusinessId ?? null,
        accessTokenEncrypted: encryptToken(body.pageAccessToken),
        scopes: ['pages_show_list', 'pages_manage_posts'],
        status: 'CONNECTED',
        connectedById: req.user!.id,
        connectedByName: req.user!.name,
      },
      update: {
        pageName: body.pageName,
        accessTokenEncrypted: encryptToken(body.pageAccessToken),
        status: 'CONNECTED',
      },
      select: { id: true, platform: true, pageId: true, pageName: true, status: true, createdAt: true },
    });
    await audit(req, 'commerce.social_connect', 'social_account', account.id, { companyId: company!.id, platform: account.platform, pageId: account.pageId });
    res.status(201).json({ account });
  }),
);

commerceRouter.post(
  '/social/accounts/verify-token',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    // Connecting or removing the company's pages is a manager decision, not a seller's.
    await assertUserModuleAccess(req, company!, 'sales_commerce', 'APPROVE');
    const { pageAccessToken } = parse(
      z.object({ pageAccessToken: z.string().trim().min(20, 'Official Meta Page Access Token is required') }),
      req.body,
    );
    const info = await verifyMetaPageToken(pageAccessToken);
    res.json(info);
  }),
);

commerceRouter.post(
  '/social/accounts/:id/test',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const info = await testConnectedSocialAccount(company!.id, req.params.id);
    res.json({ ok: true, ...info });
  }),
);

commerceRouter.delete(
  '/social/accounts/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    // Connecting or removing the company's pages is a manager decision, not a seller's.
    await assertUserModuleAccess(req, company!, 'sales_commerce', 'APPROVE');
    await prisma.socialAccount.updateMany({ where: { id: req.params.id, companyId: company!.id }, data: { status: 'DISCONNECTED' } });
    res.status(204).end();
  }),
);

commerceRouter.get(
  '/social/posts',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const items = await prisma.socialPost.findMany({
      where: { companyId: company!.id },
      orderBy: { createdAt: 'desc' },
      include: { socialAccount: { select: { id: true, platform: true, pageName: true } } },
    });
    res.json({ items });
  }),
);

commerceRouter.post(
  '/social/posts',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        socialAccountId: z.string().uuid(),
        caption: z.string().trim().min(2).max(4000),
        imageUrls: z.array(z.string().max(1000)).max(10).default([]),
        productIds: z.array(z.string().uuid()).max(20).default([]),
        productLink: z.string().trim().max(1000).optional().nullable(),
        scheduledAt: z.string().datetime().optional().nullable(),
        publishNow: z.boolean().default(false),
      }),
      req.body,
    );

    const account = await prisma.socialAccount.findFirst({ where: { id: body.socialAccountId, companyId: company!.id, status: 'CONNECTED' } });
    if (!account) throw notFound('Connected social account');

    // Each post counts against the plan's monthly social-post limit
    let post = await withQuota(company!.id, 'social_posts', () => prisma.socialPost.create({
      data: {
        companyId: company!.id,
        socialAccountId: account.id,
        caption: body.caption,
        imageUrls: body.imageUrls as P.InputJsonValue,
        productIds: body.productIds as P.InputJsonValue,
        productLink: body.productLink ?? null,
        trackingCode: newTrackingCode(),
        status: body.scheduledAt ? 'SCHEDULED' : 'DRAFT',
        scheduledAt: body.scheduledAt ? new Date(body.scheduledAt) : null,
        createdById: req.user!.id,
        createdByName: req.user!.name,
      },
      include: { socialAccount: { select: { id: true, platform: true, pageName: true } } },
    }));

    if (body.publishNow && !body.scheduledAt) {
      await publishSocialPost(post.id);
      post = await prisma.socialPost.findUniqueOrThrow({ where: { id: post.id }, include: { socialAccount: { select: { id: true, platform: true, pageName: true } } } });
    }

    res.status(201).json({ post });
  }),
);

// ───────────────────────── Social Comments & Client Inbox ─────────────────────────

const ORDER_INTENT_RE = /(buy|order|price|how much|want|deliver|inbox|dm|ទិញ|កម្ម៉ង់|តម្លៃ|យក|ដឹក|ឆាត)/i;

commerceRouter.get(
  '/social/comments',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const items = await prisma.socialComment.findMany({
      where: { companyId: company!.id },
      orderBy: { createdAt: 'desc' },
      include: {
        socialPost: { select: { id: true, caption: true, socialAccount: { select: { pageName: true } } } },
      },
      take: 200,
    });
    const newCount = items.filter((c) => c.status === 'NEW').length;
    const intentCount = items.filter((c) => c.orderIntent && c.status !== 'CONVERTED').length;
    const convertedCount = items.filter((c) => c.status === 'CONVERTED').length;
    res.json({ items, counts: { total: items.length, newCount, intentCount, convertedCount } });
  }),
);

commerceRouter.post(
  '/social/comments',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        socialPostId: z.string().uuid().optional().nullable(),
        productId: z.string().uuid().optional().nullable(),
        platform: z.enum(['FACEBOOK', 'INSTAGRAM', 'TIKTOK']).default('FACEBOOK'),
        authorName: z.string().trim().min(1).max(120),
        authorHandle: z.string().trim().max(120).optional().nullable(),
        authorPhone: z.string().trim().max(60).optional().nullable(),
        message: z.string().trim().min(1).max(2000),
      }),
      req.body,
    );
    const products = !body.productId
      ? await prisma.product.findMany({
          where: { companyId: company!.id, status: 'PUBLISHED' },
          select: { id: true, sku: true, name: true, nameKm: true, sellingPrice: true, discountAmount: true, currency: true, stockQty: true, reservedQty: true, trackInventory: true },
          take: 200,
        })
      : [];
    const parsed = analyzeBuyMessage({
      text: body.message,
      products,
      fallbackProductId: body.productId ?? null,
      fallbackPhone: body.authorPhone ?? null,
    });
    const comment = await prisma.socialComment.create({
      data: {
        companyId: company!.id,
        socialPostId: body.socialPostId ?? null,
        productId: body.productId ?? parsed.productId ?? null,
        platform: body.platform,
        authorName: body.authorName,
        authorHandle: body.authorHandle ?? null,
        authorPhone: body.authorPhone ?? parsed.phone ?? null,
        message: body.message,
        orderIntent: BUY_INTENT_RE.test(body.message) || parsed.hasBuyIntent,
      },
      include: {
        socialPost: { select: { id: true, caption: true, socialAccount: { select: { pageName: true } } } },
      },
    });
    const thread = commentThread(body.platform, body.authorName, body.authorHandle);
    const conversation = await recordInbound({
      companyId: company!.id,
      ...thread,
      customerName: body.authorName,
      customerHandle: body.authorHandle ?? null,
      customerPhone: body.authorPhone ?? null,
      productId: body.productId ?? null,
      text: body.message,
      at: comment.createdAt,
    });
    res.status(201).json({ comment, conversation });
  }),
);

commerceRouter.post(
  '/social/comments/:id/reply',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const existing = await prisma.socialComment.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Comment');
    const body = parse(z.object({ replyText: z.string().trim().min(1).max(2000) }), req.body);
    const comment = await prisma.socialComment.update({
      where: { id: existing.id },
      data: {
        replyText: body.replyText,
        repliedAt: new Date(),
        repliedByName: req.user!.name,
        status: existing.status === 'CONVERTED' ? 'CONVERTED' : 'REPLIED',
      },
    });
    await recordOutbound({
      companyId: company!.id,
      ...commentThread(existing.platform, existing.authorName, existing.authorHandle),
      userId: req.user!.id,
      userName: req.user!.name,
      text: body.replyText,
    });
    res.json({ comment });
  }),
);

/** Control Facebook/IG comments: Hide, Mark Spam, Reopen, or tag a Product. */
commerceRouter.patch(
  '/social/comments/:id',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const existing = await prisma.socialComment.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Comment');
    const body = parse(
      z.object({
        status: z.enum(['NEW', 'REPLIED', 'HIDDEN', 'SPAM', 'CONVERTED']).optional(),
        productId: z.string().uuid().nullable().optional(),
        orderIntent: z.boolean().optional(),
      }),
      req.body,
    );
    const updated = await prisma.socialComment.update({
      where: { id: existing.id },
      data: {
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(body.productId !== undefined ? { productId: body.productId } : {}),
        ...(body.orderIntent !== undefined ? { orderIntent: body.orderIntent } : {}),
      },
    });
    res.json({ comment: updated });
  }),
);

/** Generate & post an AI salesperson reply on a Facebook/IG comment (grounded in real catalog). */
commerceRouter.post(
  '/social/comments/:id/ai-reply',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const existing = await prisma.socialComment.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!existing) throw notFound('Comment');
    const thread = commentThread(existing.platform, existing.authorName, existing.authorHandle);
    const conv = await findConversation(company!.id, thread.channel, thread.threadKey);
    let replyText = '';
    if (conv) {
      try {
        const turn = await answerConversation(conv.id, 'MANUAL');
        replyText = (turn?.sentText || turn?.replyText || '').trim();
      } catch {
        /* fall back to smart catalog-grounded reply if local Ollama is offline */
      }
    }
    if (!replyText) {
      const products = await prisma.product.findMany({
        where: { companyId: company!.id, status: 'PUBLISHED' },
        select: { id: true, sku: true, name: true, nameKm: true, sellingPrice: true, discountAmount: true, currency: true, stockQty: true, reservedQty: true, trackInventory: true },
        take: 200,
      });
      const parsed = analyzeBuyMessage({ text: existing.message, products, fallbackProductId: existing.productId });
      const isKm = /[ក-៿]/.test(existing.message);
      if (parsed.productName && parsed.unitPrice !== null) {
        replyText = isKm
          ? `ចាសបង ${existing.authorName}! ផលិតផល ${parsed.productName} មានក្នុងស្តុក តម្លៃ $${parsed.unitPrice.toFixed(2)}។ បងចង់កម្ម៉ង់ ${parsed.quantity} មែនទេ? សូមផ្ញើលេខទូរស័ព្ទ និងអាសយដ្ឋាន ដើម្បីខាងយើងចេញវិក្កយបត្រ និងតំណបង់ប្រាក់ KHQR ជូនបងភ្លាម!`
          : `Hi ${existing.authorName}! ${parsed.productName} is available at $${parsed.unitPrice.toFixed(2)}. Would you like to confirm ${parsed.quantity}×? Please share your phone number and address so we can issue your invoice and KHQR payment link!`;
      } else {
        replyText = isKm
          ? `សួស្តីបង ${existing.authorName}! អរគុណសម្រាប់ការចាប់អារម្មណ៍។ សូមប្រាប់ឈ្មោះផលិតផល និងចំនួនដែលបងចង់កម្ម៉ង់ ដើម្បីខាងយើងជួយពិនិត្យស្តុក និងចេញវិក្កយបត្រជូនបងភ្លាម!`
          : `Hi ${existing.authorName}! Thanks for reaching out. Please let us know which product and quantity you'd like so we can check live stock and send your invoice right away!`;
      }
    }
    const comment = await prisma.socialComment.update({
      where: { id: existing.id },
      data: {
        replyText,
        repliedAt: new Date(),
        repliedByName: `${req.user!.name} (AI)`,
        status: existing.status === 'CONVERTED' ? 'CONVERTED' : 'REPLIED',
      },
    });
    await recordOutbound({
      companyId: company!.id,
      ...thread,
      userId: req.user!.id,
      userName: `${req.user!.name} (AI)`,
      text: replyText,
    });
    res.json({ comment, replyText });
  }),
);

commerceRouter.post(
  '/social/comments/:id/convert-order',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const comment = await prisma.socialComment.findFirst({ where: { id: req.params.id, companyId: company!.id } });
    if (!comment) throw notFound('Comment');
    const body = parse(
      z.object({
        productId: z.string().uuid(),
        quantity: z.number().int().min(1).max(500).default(1),
        customerPhone: z.string().trim().max(60).optional().nullable(),
      }),
      req.body,
    );
    const product = await prisma.product.findFirst({ where: { id: body.productId, companyId: company!.id } });
    if (!product) throw notFound('Product');
    const thread = commentThread(comment.platform, comment.authorName, comment.authorHandle);
    // The lead's owner gets the sale (and the commission), not whoever happened to click "convert".
    const conversation = await findConversation(company!.id, thread.channel, thread.threadKey);

    const unitPrice = Math.max(0, Number((product.sellingPrice - product.discountAmount).toFixed(2)));
    const subtotal = Number((unitPrice * body.quantity).toFixed(2));
    const orderNumber = await nextDocumentNumber(company!.id, 'ORDER', 'ORD');
    const channel = comment.platform === 'INSTAGRAM' ? 'INSTAGRAM' : 'FACEBOOK';
    await assertPlanCount(company!.id, 'sales_month');

    const order = await prisma.salesOrder.create({
      data: {
        companyId: company!.id,
        orderNumber,
        customerName: comment.authorName,
        customerPhone: body.customerPhone ?? comment.authorPhone ?? null,
        sellerId: conversation?.assignedUserId ?? req.user!.id,
        sellerName: conversation?.assignedUserName ?? req.user!.name,
        channel,
        status: 'CONFIRMED',
        currency: product.currency,
        subtotal,
        grandTotal: subtotal,
        notes: `Converted from ${comment.platform} comment: "${comment.message.slice(0, 140)}"`,
        items: {
          create: [
            {
              productId: product.id,
              sku: product.sku,
              productName: product.name,
              quantity: body.quantity,
              unitPrice,
              unitCost: product.purchaseCost ?? null,
              lineTotal: subtotal,
            },
          ],
        },
      },
    });

    await deductOrderStockIdempotent(company!.id, order.id, req.user!.id, req.user!.name);
    const inv = await issueInvoiceFromSalesOrder(company!.id, order.id, req.user!.id);
    await prisma.socialComment.update({
      where: { id: comment.id },
      data: { status: 'CONVERTED', linkedOrderId: order.id, productId: product.id },
    });
    if (conversation) await markWon(conversation.id, order.id);

    res.status(201).json({ orderNumber: order.orderNumber, orderId: order.id, invoiceDocumentId: inv?.id ?? null });
  }),
);

commerceRouter.get(
  '/social/messages',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const items = await prisma.socialMessage.findMany({
      where: { companyId: company!.id },
      orderBy: { createdAt: 'asc' },
      take: 500,
    });
    const threadsMap = new Map<
      string,
      {
        threadKey: string;
        channel: string;
        customerName: string;
        customerPhone: string | null;
        productId: string | null;
        status: string;
        linkedOrderId: string | null;
        lastMessageAt: Date;
        lastBody: string;
        messages: typeof items;
      }
    >();
    for (const m of items) {
      const cur = threadsMap.get(m.threadKey);
      if (!cur) {
        threadsMap.set(m.threadKey, {
          threadKey: m.threadKey,
          channel: m.channel,
          customerName: m.customerName,
          customerPhone: m.customerPhone,
          productId: m.productId,
          status: m.status,
          linkedOrderId: m.linkedOrderId,
          lastMessageAt: m.createdAt,
          lastBody: m.body,
          messages: [m],
        });
      } else {
        cur.messages.push(m);
        cur.lastMessageAt = m.createdAt;
        cur.lastBody = m.body;
        cur.status = m.status;
        if (m.linkedOrderId) cur.linkedOrderId = m.linkedOrderId;
        if (m.productId) cur.productId = m.productId;
        if (m.customerPhone) cur.customerPhone = m.customerPhone;
      }
    }
    const threads = [...threadsMap.values()].sort((a, b) => b.lastMessageAt.getTime() - a.lastMessageAt.getTime());
    const openCount = threads.filter((t) => t.status === 'OPEN').length;
    res.json({ threads, counts: { totalThreads: threads.length, openCount } });
  }),
);

commerceRouter.post(
  '/social/messages',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        channel: z.enum(['FACEBOOK_MESSENGER', 'INSTAGRAM_DM', 'TELEGRAM', 'WHATSAPP', 'WEB_CHAT']).default('FACEBOOK_MESSENGER'),
        threadKey: z.string().trim().min(1).max(120).optional(),
        customerName: z.string().trim().min(1).max(120),
        customerPhone: z.string().trim().max(60).optional().nullable(),
        productId: z.string().uuid().optional().nullable(),
        direction: z.enum(['INBOUND', 'OUTBOUND']).default('INBOUND'),
        body: z.string().trim().min(1).max(2000),
      }),
      req.body,
    );
    // Web chat customers write through their chat link; staff only answer an existing chat.
    if (body.channel === 'WEB_CHAT' && (body.direction !== 'OUTBOUND' || !body.threadKey)) throw new HttpError(400, 'Web chat messages come from the customer; staff can only reply');
    const threadKey = body.threadKey || `${body.channel.toLowerCase()}:${body.customerName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    const nextStatus = body.direction === 'OUTBOUND' ? 'REPLIED' : 'OPEN';
    const message = await prisma.socialMessage.create({
      data: {
        companyId: company!.id,
        channel: body.channel,
        threadKey,
        customerName: body.customerName,
        customerPhone: body.customerPhone ?? null,
        productId: body.productId ?? null,
        direction: body.direction,
        body: body.body,
        status: nextStatus,
        sentByName: body.direction === 'OUTBOUND' ? req.user!.name : body.customerName,
      },
    });
    if (body.direction === 'OUTBOUND') {
      await prisma.socialMessage.updateMany({
        where: { companyId: company!.id, threadKey, status: 'OPEN' },
        data: { status: 'REPLIED' },
      });
    }
    const conversation =
      body.direction === 'INBOUND'
        ? await recordInbound({
            companyId: company!.id,
            channel: body.channel,
            threadKey,
            customerName: body.customerName,
            customerPhone: body.customerPhone ?? null,
            productId: body.productId ?? null,
            text: body.body,
            at: message.createdAt,
          })
        : await recordOutbound({ companyId: company!.id, channel: body.channel, threadKey, userId: req.user!.id, userName: req.user!.name, text: body.body });
    res.status(201).json({ message, conversation });
  }),
);

commerceRouter.post(
  '/social/messages/convert-order',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        threadKey: z.string().trim().min(1).max(120),
        productId: z.string().uuid(),
        quantity: z.number().int().min(1).max(500).default(1),
        customerName: z.string().trim().min(1).max(120),
        customerPhone: z.string().trim().max(60).optional().nullable(),
        channel: z.string().default('FACEBOOK_MESSENGER'),
      }),
      req.body,
    );
    const product = await prisma.product.findFirst({ where: { id: body.productId, companyId: company!.id } });
    if (!product) throw notFound('Product');
    const conversation = INBOX_CHANNELS.includes(body.channel as InboxChannel)
      ? await findConversation(company!.id, body.channel as InboxChannel, body.threadKey)
      : null;

    const unitPrice = Math.max(0, Number((product.sellingPrice - product.discountAmount).toFixed(2)));
    const subtotal = Number((unitPrice * body.quantity).toFixed(2));
    const orderNumber = await nextDocumentNumber(company!.id, 'ORDER', 'ORD');
    const ordChannel = body.channel === 'INSTAGRAM_DM' ? 'INSTAGRAM' : 'FACEBOOK';
    await assertPlanCount(company!.id, 'sales_month');

    const order = await prisma.salesOrder.create({
      data: {
        companyId: company!.id,
        orderNumber,
        customerName: body.customerName,
        customerPhone: body.customerPhone ?? null,
        sellerId: conversation?.assignedUserId ?? req.user!.id,
        sellerName: conversation?.assignedUserName ?? req.user!.name,
        channel: ordChannel,
        status: 'CONFIRMED',
        currency: product.currency,
        subtotal,
        grandTotal: subtotal,
        notes: `Converted from ${body.channel} inbox thread (${body.threadKey})`,
        items: {
          create: [
            {
              productId: product.id,
              sku: product.sku,
              productName: product.name,
              quantity: body.quantity,
              unitPrice,
              unitCost: product.purchaseCost ?? null,
              lineTotal: subtotal,
            },
          ],
        },
      },
    });

    await deductOrderStockIdempotent(company!.id, order.id, req.user!.id, req.user!.name);
    const inv = await issueInvoiceFromSalesOrder(company!.id, order.id, req.user!.id);

    await prisma.socialMessage.updateMany({
      where: { companyId: company!.id, threadKey: body.threadKey },
      data: { status: 'CONVERTED', linkedOrderId: order.id },
    });
    if (conversation) await markWon(conversation.id, order.id);

    res.status(201).json({ orderNumber: order.orderNumber, orderId: order.id, invoiceDocumentId: inv?.id ?? null });
  }),
);

/** Generate & send an AI salesperson reply on a Messenger / DM thread. */
commerceRouter.post(
  '/social/messages/ai-reply',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(z.object({ threadKey: z.string().trim().min(1).max(160) }), req.body);
    const latest = await prisma.socialMessage.findFirst({
      where: { companyId: company!.id, threadKey: body.threadKey },
      orderBy: { createdAt: 'desc' },
    });
    if (!latest) throw notFound('Message thread');
    const ch = INBOX_CHANNELS.includes(latest.channel as InboxChannel) ? (latest.channel as InboxChannel) : 'FACEBOOK_MESSENGER';
    const conv = await findConversation(company!.id, ch, latest.threadKey);
    let replyText = '';
    if (conv) {
      try {
        const turn = await answerConversation(conv.id, 'MANUAL');
        replyText = (turn?.sentText || turn?.replyText || '').trim();
      } catch {
        /* fallback below */
      }
    }
    if (!replyText) {
      const products = await prisma.product.findMany({
        where: { companyId: company!.id, status: 'PUBLISHED' },
        select: { id: true, sku: true, name: true, nameKm: true, sellingPrice: true, discountAmount: true, currency: true, stockQty: true, reservedQty: true, trackInventory: true },
        take: 200,
      });
      const parsed = analyzeBuyMessage({ text: latest.body, products, fallbackProductId: latest.productId });
      const isKm = /[ក-៿]/.test(latest.body);
      replyText = parsed.productName && parsed.unitPrice !== null
        ? isKm
          ? `ចាសបង ${latest.customerName}! ${parsed.productName} មានក្នុងស្តុក តម្លៃ $${parsed.unitPrice.toFixed(2)}។ បងចង់កម្ម៉ង់ ${parsed.quantity} មែនទេ? ផ្ញើលេខទូរស័ព្ទដើម្បីបង្កើតវិក្កយបត្រ និង KHQR ជូនបងភ្លាម!`
          : `Hi ${latest.customerName}! ${parsed.productName} is in stock at $${parsed.unitPrice.toFixed(2)}. Ready to order ${parsed.quantity}×? Share your phone number and we will issue your invoice & KHQR link!`
        : isKm
          ? `សួស្តីបង ${latest.customerName}! តើបងចាប់អារម្មណ៍ផលិតផលណាដែរ? ខាងយើងអាចជួយពិនិត្យស្តុក និងចេញវិក្កយបត្រជូនបងភ្លាម។`
          : `Hi ${latest.customerName}! Which product are you interested in today? We can check stock and issue your invoice right away.`;
    }
    const created = await prisma.socialMessage.create({
      data: {
        companyId: company!.id,
        channel: latest.channel,
        threadKey: latest.threadKey,
        customerName: latest.customerName,
        customerPhone: latest.customerPhone,
        productId: latest.productId,
        direction: 'OUTBOUND',
        body: replyText,
        status: latest.status === 'CONVERTED' ? 'CONVERTED' : 'REPLIED',
        sentByName: `${req.user!.name} (AI)`,
      },
    });
    await prisma.socialMessage.updateMany({
      where: { companyId: company!.id, threadKey: latest.threadKey, status: 'OPEN' },
      data: { status: 'REPLIED' },
    });
    await recordOutbound({
      companyId: company!.id,
      channel: ch,
      threadKey: latest.threadKey,
      userId: req.user!.id,
      userName: `${req.user!.name} (AI)`,
      text: replyText,
    });
    res.json({ message: created, replyText });
  }),
);

/** Unified Captured Buyers List (Facebook Comments + Messenger Messages with detected buy intent). */
commerceRouter.get(
  '/social/buying-list',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const items = await buildCapturedBuyersList(company!.id);
    const counts = {
      total: items.length,
      ready: items.filter((i) => i.parsed.readiness === 'READY').length,
      needsProduct: items.filter((i) => i.parsed.readiness === 'NEEDS_PRODUCT').length,
      converted: items.filter((i) => i.parsed.readiness === 'CONVERTED').length,
    };
    res.json({ items, counts });
  }),
);

/** One-click or Batch AI Auto-Sale with Invoice & KHQR payment link for captured Facebook buyers. */
commerceRouter.post(
  '/social/buying-list/auto-sell',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const itemSchema = z.object({
      sourceType: z.enum(['COMMENT', 'MESSAGE']),
      sourceId: z.string().min(1),
      threadKey: z.string().optional(),
      productId: z.string().uuid().optional(),
      quantity: z.number().int().min(1).max(500).optional(),
      customerPhone: z.string().trim().max(60).optional().nullable(),
      customerAddress: z.string().trim().max(300).optional().nullable(),
      sendReply: z.boolean().default(true),
    });
    const body = parse(z.object({ items: z.array(itemSchema).min(1).max(30) }), req.body);
    const results: {
      sourceId: string;
      ok: boolean;
      orderNumber?: string;
      orderId?: string;
      invoiceDocumentId?: string | null;
      payUrl?: string;
      grandTotal?: number;
      currency?: string;
      error?: string;
    }[] = [];

    for (const item of body.items) {
      try {
        const out = await executeAutoSaleWithInvoice({
          companyId: company!.id,
          companyRole: company!.role,
          isPlatformAdmin: isAdmin(req),
          actor: { id: req.user!.id, name: req.user!.name },
          ...item,
        });
        results.push({
          sourceId: item.sourceId,
          ok: true,
          orderNumber: out.orderNumber,
          orderId: out.orderId,
          invoiceDocumentId: out.invoiceDocumentId,
          payUrl: out.payUrl,
          grandTotal: out.grandTotal,
          currency: out.currency,
        });
      } catch (e) {
        results.push({
          sourceId: item.sourceId,
          ok: false,
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
    res.status(201).json({
      results,
      succeeded: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
    });
  }),
);

// ───────────────────────── Public Unauthenticated Product Order Routes ─────────────────────────

export const publicCommerceRouter = Router();

publicCommerceRouter.get(
  '/products/:productId',
  ah(async (req, res) => {
    const product = await prisma.product.findFirst({
      where: { id: req.params.productId, status: 'PUBLISHED' },
      include: {
        company: {
          select: {
            id: true,
            slug: true,
            name: true,
            displayName: true,
            logoUrl: true,
            description: true,
            industry: true,
            phone: true,
            email: true,
            website: true,
            address: true,
            city: true,
            province: true,
            country: true,
          },
        },
        category: { select: { id: true, name: true } },
      },
    });
    if (!product) throw notFound('Product');
    await assertPublicModuleActive(product.companyId, 'sales_commerce', 'This product page');
    const branding = await prisma.salesStoreBranding.findUnique({
      where: { companyId: product.companyId },
    });
    const fullAddress = [
      product.company.address,
      product.company.city,
      product.company.province,
      product.company.country,
    ]
      .filter((v): v is string => Boolean(v && v.trim()))
      .join(', ') || null;

    res.json({
      product: {
        id: product.id,
        sku: product.sku,
        name: product.name,
        nameKm: product.nameKm,
        description: product.description,
        unit: product.unit,
        imageUrl: product.imageUrl,
        galleryUrls: product.galleryUrls,
        variants: product.variants,
        sellingPrice: product.sellingPrice,
        discountAmount: product.discountAmount,
        currency: product.currency,
        inStock: !product.trackInventory || product.stockQty > 0,
        stockQty: product.trackInventory ? product.stockQty : null,
        category: product.category,
        company: {
          slug: product.company.slug,
          name: branding?.brandName || product.company.displayName || product.company.name,
          nameKm: branding?.brandNameKm || null,
          logoUrl: branding?.logoUrl || product.company.logoUrl || null,
          description: product.company.description || null,
          industry: product.company.industry || null,
          contactName: branding?.contactName || null,
          phone: branding?.contactPhone || product.company.phone || null,
          email: branding?.contactEmail || product.company.email || null,
          website: branding?.websiteUrl || product.company.website || null,
          address: fullAddress,
          socials: {
            telegramContactUrl: branding?.telegramContactUrl || null,
            telegramGroupUrl: branding?.telegramGroupUrl || null,
            facebookPageUrl: branding?.facebookPageUrl || null,
            facebookGroupUrl: branding?.facebookGroupUrl || null,
            messengerUrl: branding?.messengerUrl || null,
            whatsappUrl: branding?.whatsappUrl || null,
            tiktokUrl: branding?.tiktokUrl || null,
            websiteUrl: branding?.websiteUrl || product.company.website || null,
          },
        },
      },
    });
  }),
);

const SOCIAL_LABEL: Record<string, string> = { TELEGRAM_CHANNEL: 'Telegram', FACEBOOK_PAGE: 'Facebook', TIKTOK: 'TikTok', INSTAGRAM: 'Instagram' };

/** A visitor opened a product page from a social post's tracked link (?src=CODE). Counted once per browser tab by the page. */
publicCommerceRouter.post(
  '/track/:code',
  ah(async (req, res) => {
    const code = String(req.params.code || '').slice(0, 20);
    if (/^[A-Za-z0-9]{4,20}$/.test(code)) await prisma.socialPost.updateMany({ where: { trackingCode: code }, data: { clicks: { increment: 1 } } });
    res.status(204).end();
  }),
);

/** Public customer order form submission -> creates PENDING SalesOrder awaiting staff confirmation. */
publicCommerceRouter.post(
  '/products/:productId/order',
  ah(async (req, res) => {
    const body = parse(
      z.object({
        customerName: z.string().trim().min(2).max(160),
        customerPhone: z.string().trim().min(6).max(60),
        customerAddress: z.string().trim().max(300).optional().nullable(),
        quantity: z.number().int().min(1).max(500).default(1),
        variantLabel: z.string().trim().max(80).optional().nullable(),
        notes: z.string().trim().max(500).optional().nullable(),
        src: z.string().trim().max(20).optional().nullable(), // tracking code of the social post (?src=…)
        website: z.string().max(0).optional(), // honeypot spam protection
      }),
      req.body,
    );

    const product = await prisma.product.findFirst({ where: { id: req.params.productId, status: 'PUBLISHED' } });
    if (!product) throw notFound('Product');
    await assertPublicModuleActive(product.companyId, 'sales_commerce', 'This product page');
    await assertPlanCount(product.companyId, 'sales_month').catch(() => {
      throw new HttpError(409, 'This shop cannot take online orders right now. Please contact the shop directly.');
    });

    const unitPrice = Math.max(0, Number((product.sellingPrice - product.discountAmount).toFixed(2)));
    const subtotal = Number((unitPrice * body.quantity).toFixed(2));
    const orderNumber = await nextDocumentNumber(product.companyId, 'ORDER', 'ORD');
    const sourcePost = body.src
      ? await prisma.socialPost.findFirst({ where: { trackingCode: body.src, companyId: product.companyId }, select: { id: true, socialAccount: { select: { platform: true, pageName: true } } } })
      : null;
    const sourceNote = sourcePost ? `Source: ${SOCIAL_LABEL[sourcePost.socialAccount.platform] ?? sourcePost.socialAccount.platform} (${sourcePost.socialAccount.pageName})` : null;

    const order = await prisma.salesOrder.create({
      data: {
        companyId: product.companyId,
        socialPostId: sourcePost?.id ?? null,
        orderNumber,
        customerName: body.customerName,
        customerPhone: body.customerPhone,
        customerAddress: body.customerAddress ?? null,
        channel: 'PUBLIC_LINK',
        status: 'PENDING', // Always awaits staff confirmation!
        currency: product.currency,
        subtotal,
        grandTotal: subtotal,
        notes: [body.notes, sourceNote].filter(Boolean).join('\n') || null,
        items: {
          create: [
            {
              productId: product.id,
              sku: product.sku,
              productName: product.name,
              variantLabel: body.variantLabel ?? null,
              quantity: body.quantity,
              unitPrice,
              unitCost: product.purchaseCost ?? null,
              lineTotal: subtotal,
            },
          ],
        },
      },
    });

    res.status(201).json({ orderNumber: order.orderNumber, status: order.status, grandTotal: order.grandTotal, currency: order.currency });
  }),
);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_MEDIA_FILENAME_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$/i;

/** Publicly serve uploaded commerce & Facebook post images with strict path validation. */
publicCommerceRouter.get(
  '/media/:companyId/:filename',
  ah(async (req, res) => {
    const { companyId, filename } = req.params;
    if (!UUID_RE.test(companyId) || !SAFE_MEDIA_FILENAME_RE.test(filename)) {
      throw notFound('Image');
    }
    const filePath = join(config.uploadDir, 'commerce-media', companyId, filename);
    if (!existsSync(filePath)) throw notFound('Image');
    const ext = filename.split('.').pop()?.toLowerCase();
    const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    res.setHeader('Content-Type', mime);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.sendFile(filePath);
  }),
);

/** Company config & QR image generator for Table QR Labels (Scan-to-Order). */
commerceRouter.get(
  '/table-labels/config',
  requireAuth,
  ah(async (req, res) => {
    const c = await resolveActiveCompany(req, { required: true });
    const company = await prisma.company.findUnique({
      where: { id: c!.id },
      select: { id: true, slug: true, name: true, displayName: true, logoUrl: true, baseCurrency: true },
    });
    if (!company) throw notFound('Company');
    const branding = await prisma.salesStoreBranding.findUnique({ where: { companyId: company.id } });
    res.json({
      companyId: company.id,
      companySlug: company.slug,
      companyName: branding?.brandName || company.displayName || company.name,
      companyNameKm: branding?.brandNameKm || null,
      logoUrl: branding?.logoUrl || company.logoUrl || null,
      currency: company.baseCurrency || 'USD',
      // The web app's address as customers' phones reach it (PUBLIC_WEB_URL, else this computer's Wi-Fi address).
      suggestedBaseUrl: publicWebUrl(req.hostname),
    });
  }),
);

commerceRouter.post(
  '/table-labels/qr',
  requireAuth,
  ah(async (req, res) => {
    await resolveActiveCompany(req, { required: true });
    const body = parse(
      z.object({
        urls: z.array(z.string().min(1).max(600)).min(1).max(60),
      }),
      req.body,
    );
    const qrMap: Record<string, string> = {};
    for (const url of body.urls) {
      qrMap[url] = await QRCode.toDataURL(url, { width: 320, margin: 1, errorCorrectionLevel: 'M' });
    }
    res.json({ qrMap });
  }),
);

/** The store behind a public table link (slug, or id for stores without a slug). */
async function tableStore(slugOrIdRaw: string) {
  const slugOrId = String(slugOrIdRaw || '').trim();
  const company = await prisma.company.findFirst({
    where: UUID_RE.test(slugOrId) ? { OR: [{ id: slugOrId }, { slug: slugOrId }] } : { slug: slugOrId },
    select: { id: true, slug: true, name: true, displayName: true, logoUrl: true, phone: true, address: true, city: true, baseCurrency: true },
  });
  if (!company) throw notFound('Store');
  await assertPublicModuleActive(company.id, 'sales_commerce', 'Table ordering menu');
  return company;
}

/** The table a QR token belongs to, or why ordering is not possible from this link. */
async function tableForToken(companyId: string, token: unknown) {
  const t = typeof token === 'string' ? token.trim() : '';
  if (!t) return { table: null, problem: 'NO_TABLE' as const };
  const table = await prisma.diningTable.findFirst({ where: { companyId, token: t } });
  if (!table) return { table: null, problem: 'UNKNOWN_TABLE' as const };
  if (!table.isActive) return { table: null, problem: 'TABLE_OFF' as const };
  return { table, problem: null };
}

const TABLE_PROBLEMS = {
  NO_TABLE: { en: 'This menu link is not for a table. Scan the QR code on your table to order.', km: 'តំណនេះមិនមែនសម្រាប់តុទេ។ សូមស្កេន QR នៅលើតុរបស់អ្នកដើម្បីកម្ម៉ង់។' },
  UNKNOWN_TABLE: { en: 'This table QR code is old or not valid. Please ask our staff for help.', km: 'QR តុនេះចាស់ ឬមិនត្រឹមត្រូវ។ សូមសួរបុគ្គលិករបស់យើង។' },
  TABLE_OFF: { en: 'Ordering is closed for this table right now. Please ask our staff.', km: 'តុនេះមិនទាន់បើកកម្ម៉ង់ទេ។ សូមសួរបុគ្គលិក។' },
};

/** Public Table Scan-to-Order Menu: branding, categories, published products, and (with ?t=) the table and its bill. */
publicCommerceRouter.get(
  '/table/:companySlug',
  ah(async (req, res) => {
    const company = await tableStore(req.params.companySlug);
    const [branding, categories, products, tableInfo] = await Promise.all([
      prisma.salesStoreBranding.findUnique({ where: { companyId: company.id } }),
      prisma.productCategory.findMany({
        where: { companyId: company.id },
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      }),
      prisma.product.findMany({
        where: { companyId: company.id, status: 'PUBLISHED' },
        orderBy: [{ name: 'asc' }],
        take: 250,
        select: {
          id: true,
          sku: true,
          name: true,
          nameKm: true,
          description: true,
          unit: true,
          imageUrl: true,
          sellingPrice: true,
          discountAmount: true,
          currency: true,
          trackInventory: true,
          stockQty: true,
          reservedQty: true,
          categoryId: true,
          category: { select: { id: true, name: true } },
        },
      }),
      tableForToken(company.id, req.query.t),
    ]);
    const bill = tableInfo.table ? billView(await openBillFor(company.id, tableInfo.table.id), { forCustomer: true }) : null;
    const problem = tableInfo.problem ? { code: tableInfo.problem, message: TABLE_PROBLEMS[tableInfo.problem].en, messageKm: TABLE_PROBLEMS[tableInfo.problem].km } : null;

    res.json({
      company: {
        id: company.id,
        slug: company.slug,
        name: branding?.brandName || company.displayName || company.name,
        nameKm: branding?.brandNameKm || null,
        logoUrl: branding?.logoUrl || null,
        phone: branding?.contactPhone || company.phone || null,
        address: [company.address, company.city].filter(Boolean).join(', ') || null,
        currency: company.baseCurrency || 'USD',
      },
      table: tableInfo.table ? { label: tableInfo.table.label, zone: tableInfo.table.zone } : null,
      canOrder: Boolean(tableInfo.table),
      problem,
      bill,
      categories,
      products: products.map((p) => ({
        id: p.id,
        sku: p.sku,
        name: p.name,
        nameKm: p.nameKm,
        description: p.description,
        unit: p.unit,
        imageUrl: p.imageUrl,
        sellingPrice: p.sellingPrice,
        discountAmount: p.discountAmount,
        effectivePrice: Math.max(0, Number((p.sellingPrice - p.discountAmount).toFixed(2))),
        currency: p.currency,
        inStock: !p.trackInventory || p.stockQty - p.reservedQty > 0,
        stockQty: p.trackInventory ? Math.max(0, p.stockQty - p.reservedQty) : null,
        categoryId: p.categoryId,
        categoryName: p.category?.name ?? null,
      })),
    });
  }),
);

/** The table's current bill, for the customer's page to refresh (what was ordered, what has been served). */
publicCommerceRouter.get(
  '/table/:companySlug/bill',
  ah(async (req, res) => {
    const company = await tableStore(req.params.companySlug);
    const info = await tableForToken(company.id, req.query.t);
    if (!info.table) throw new HttpError(404, TABLE_PROBLEMS[info.problem!].en, { code: info.problem, messageKm: TABLE_PROBLEMS[info.problem!].km });
    res.json({ table: { label: info.table.label, zone: info.table.zone }, bill: billView(await openBillFor(company.id, info.table.id), { forCustomer: true }) });
  }),
);

/** Public Table Scan-to-Order: adds a round to the table's open bill (one bill per table, paid at the end). */
publicCommerceRouter.post(
  '/table/:companySlug/order',
  ah(async (req, res) => {
    const company = await tableStore(req.params.companySlug);
    const body = parse(
      z.object({
        tableToken: z.string().trim().min(8).max(80),
        customerName: z.string().trim().max(120).optional().nullable(),
        customerPhone: z.string().trim().max(40).optional().nullable(),
        notes: z.string().trim().max(500).optional().nullable(),
        items: z
          .array(
            z.object({
              productId: z.string().uuid(),
              quantity: z.number().int().min(1).max(50),
            }),
          )
          .min(1)
          .max(50),
      }),
      req.body,
    );
    const info = await tableForToken(company.id, body.tableToken);
    if (!info.table) throw new HttpError(409, TABLE_PROBLEMS[info.problem!].en, { code: info.problem, messageKm: TABLE_PROBLEMS[info.problem!].km });

    const r = await addRound({
      companyId: company.id,
      table: info.table,
      items: body.items,
      source: 'CUSTOMER',
      customerName: body.customerName,
      customerPhone: body.customerPhone,
      note: body.notes,
    });
    const roundItems = r.bill.items.filter((i) => i.round === r.round);
    res.status(201).json({
      orderNumber: r.bill.orderNumber,
      round: r.round,
      status: r.bill.status,
      grandTotal: r.bill.grandTotal,
      currency: r.bill.currency,
      tableLabel: info.table.label,
      zone: info.table.zone,
      itemsCount: roundItems.reduce((s, i) => s + i.quantity, 0),
      bill: billView(r.bill, { forCustomer: true }),
    });
  }),
);

// ═══════════════════════════════════════════════════════════════════════════════════════════
// SCAN-FIRST POS, RECEIVING, STOCK COUNT, LABEL PDF & PRODUCT IMPORT ROUTES
// ═══════════════════════════════════════════════════════════════════════════════════════════

const importUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
const ocrLabelUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 6 * 1024 * 1024, files: 1 } });

/** Task 4 & 5: OCR Product Label (JPEG/PNG/WebP, Khmer + English via Tesseract.js). Never invents prices. */
commerceRouter.post(
  '/products/ocr-label',
  (req, res, next) =>
    ocrLabelUpload.single('image')(req, res, (err?: unknown) => {
      if (err && (err as { code?: string }).code === 'LIMIT_FILE_SIZE') {
        return next(new HttpError(413, 'Label image is too large (maximum 6 MB).'));
      }
      next(err);
    }),
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    await assertModuleEntitlement(company!.id, 'ai_services', 'READ');
    if (!req.file) throw new HttpError(400, 'Please upload or capture a product label image (JPEG, PNG, or WebP).');

    const langParam = typeof req.body?.languages === 'string' ? req.body.languages : 'eng+khm';
    const langs = langParam
      .split(/[+,]/)
      .map((s: string) => s.trim().toLowerCase())
      .filter((s: string): s is 'eng' | 'khm' => s === 'eng' || s === 'khm');

    const result = await runProductLabelOcr({
      buffer: req.file.buffer,
      mimetype: req.file.mimetype,
      languages: langs.length > 0 ? langs : ['eng', 'khm'],
    });

    await audit(req, 'commerce.product_label_ocr', 'company', company!.id, {
      companyId: company!.id,
      engine: result.engine,
      confidence: result.confidence,
      languages: result.languages,
    });
    res.json(result);
  }),
);

/** Phase 3: Fast company-isolated barcode/QR/SKU/variant lookup (never deducts stock). */
commerceRouter.post(
  '/scan/lookup',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'VIEWER');
    const body = parse(
      z.object({
        code: z.string().trim().min(1).max(300),
        format: z.string().trim().max(40).optional().nullable(),
        context: z.enum(['POS', 'RECEIVE', 'COUNT', 'CATALOG']).default('POS'),
      }),
      req.body,
    );
    const result = await lookupProductByScan({
      companyId: company!.id,
      userId: req.user!.id,
      code: body.code,
      format: body.format ?? null,
      context: body.context,
    });
    res.json(result);
  }),
);

/** Phase 4: Scan-to-sale checkout — server-priced, stock-checked, idempotent; documents via Document Studio. */
commerceRouter.post(
  '/pos/checkout',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const input = parse(posCheckoutSchema, req.body);
    const result = await posCheckout({
      companyId: company!.id,
      companyRole: company!.role,
      isPlatformAdmin: isAdmin(req),
      actor: { id: req.user!.id, name: req.user!.name },
      input,
    });
    if (!result.replayed) {
      await audit(req, 'commerce.pos_checkout', 'sales_order', result.order.id, {
        companyId: company!.id,
        orderNumber: result.order.orderNumber,
        grandTotal: result.order.grandTotal,
        lines: result.order.items.length,
        paid: result.order.paidAmount,
      });
    }
    res.status(result.replayed ? 200 : 201).json(result);
  }),
);

/** Phase 12: inventory operations KPIs from persisted movements, orders and approved counts (not scan attempts). */
commerceRouter.get(
  '/inventory/insights',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const q = parse(z.object({ from: z.coerce.date().optional(), to: z.coerce.date().optional() }), req.query);
    res.json(await inventoryOperationsSummary(company!.id, { from: q.from, to: q.to }));
  }),
);

/** Phase 7: Quick Product Registration when a scanned code is unknown. */
commerceRouter.post(
  '/products/quick-register',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        barcode: z.string().trim().max(120).optional().nullable(),
        barcodeFormat: z.string().trim().max(30).optional().nullable(),
        sku: z.string().trim().max(80).optional().nullable(),
        name: z.string().trim().min(1).max(200),
        nameKm: z.string().trim().max(200).optional().nullable(),
        categoryId: z.string().uuid().optional().nullable(),
        sellingPrice: z.number().min(0),
        purchaseCost: z.number().min(0).optional().nullable(),
        unit: z.string().trim().min(1).max(30).default('pcs'),
        imageUrl: z.string().trim().max(500).optional().nullable(),
        taxClass: z.enum(['STANDARD_10', 'EXEMPT', 'ZERO_RATED']).default('STANDARD_10'),
        supplierName: z.string().trim().max(160).optional().nullable(),
        currency: z.enum(['USD', 'KHR']).default('USD'),
        initialStock: z.number().int().min(0).default(0),
      }),
      req.body,
    );

    // Opening stock is a ledger-valued stock movement: only inventory approvers may post it here.
    if (body.initialStock > 0) await assertStockAccess(req, company!, 'APPROVE');
    const barcode = body.barcode?.trim() || null;
    // Products without a manufacturer barcode get a company-assigned internal SKU (printed as Code 128, never a GTIN).
    const sku = body.sku?.trim() || (await allocateInternalSku(company!.id, barcode || body.name));
    await assertIdentifiersAvailable(company!.id, { sku, barcode });
    await assertPlanCount(company!.id, 'products');

    const slug = `${body.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'item'}-${Math.floor(1000 + Math.random() * 9000)}`;
    const product = await prisma.product.create({
      data: {
        companyId: company!.id,
        sku,
        slug,
        barcode,
        barcodeFormat: barcode ? (body.barcodeFormat || detectBarcodeFormat(barcode)) : null,
        name: body.name,
        nameKm: body.nameKm || null,
        categoryId: body.categoryId || null,
        sellingPrice: body.sellingPrice,
        purchaseCost: body.purchaseCost ?? null,
        unit: body.unit,
        imageUrl: body.imageUrl || null,
        taxClass: body.taxClass,
        supplierName: body.supplierName || null,
        currency: body.currency,
        trackInventory: true,
        stockQty: 0,
      },
      include: { category: { select: { id: true, name: true } } },
    });

    if (body.initialStock > 0) {
      await applyInventoryMovement(company!.id, {
        productId: product.id,
        movementType: 'OPENING',
        quantityDelta: body.initialStock,
        unitCost: body.purchaseCost ?? undefined,
        warehouse: product.defaultWarehouse,
        reason: 'Quick Register Opening Stock',
        referenceType: 'PRODUCT_CREATE',
        referenceId: product.id,
        idempotencyKey: `opening:${product.id}`,
        actorId: req.user!.id,
        actorName: req.user!.name,
      });
    }

    const refreshed = await prisma.product.findUnique({ where: { id: product.id }, include: { category: { select: { id: true, name: true } } } });
    await audit(req, 'commerce.product_quick_register', 'product', product.id, { companyId: company!.id, sku, barcode });
    res.status(201).json({ product: refreshed });
  }),
);

/** Phase 5: Scan-to-Receive Goods Receipts (atomic, idempotent). */
commerceRouter.get(
  '/inventory/goods-receipts',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const items = await prisma.goodsReceipt.findMany({
      where: { companyId: company!.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { lines: true },
    });
    res.json({ items });
  }),
);

commerceRouter.post(
  '/inventory/goods-receipts',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        supplierName: z.string().trim().max(160).optional().nullable(),
        purchaseOrderRef: z.string().trim().max(120).optional().nullable(),
        warehouse: z.string().trim().min(1).max(120).default('Main Warehouse'),
        notes: z.string().trim().max(400).optional().nullable(),
        // One key per receipt draft: a retry or double click returns the first receipt instead of adding stock twice.
        idempotencyKey: z.string().trim().min(8).max(120),
        lines: z
          .array(
            z.object({
              productId: z.string().uuid(),
              quantity: z.number().int().positive(),
              unitCost: z.number().min(0).optional().nullable(),
              batchNumber: z.string().trim().max(80).optional().nullable(),
              expiryDate: z.string().trim().max(40).optional().nullable(),
            }),
          )
          .min(1),
      }),
      req.body,
    );

    const { receipt, duplicate, resumed } = await confirmGoodsReceipt({
      companyId: company!.id,
      supplierName: body.supplierName ?? null,
      purchaseOrderRef: body.purchaseOrderRef ?? null,
      warehouse: body.warehouse,
      notes: body.notes ?? null,
      idempotencyKey: body.idempotencyKey ?? null,
      lines: body.lines,
      actor: { id: req.user!.id, name: req.user!.name },
    });
    if (!duplicate) {
      await audit(req, 'commerce.goods_receipt_confirm', 'goods_receipt', receipt.id, {
        companyId: company!.id,
        receiptNumber: receipt.receiptNumber,
        lineCount: receipt.lines.length,
        resumed,
      });
    }
    // 201 only for the request that created the receipt; replays and resumed receipts answer 200.
    res.status(duplicate || resumed ? 200 : 201).json({ receipt, duplicate, resumed });
  }),
);

/** Phase 6: Auditable Physical Stock Count Sessions (Scan-to-Count → Submit → Approve). */
commerceRouter.get(
  '/inventory/count-sessions',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    const items = await prisma.stockCountSession.findMany({
      where: { companyId: company!.id },
      orderBy: { createdAt: 'desc' },
      take: 40,
      include: { lines: { orderBy: { updatedAt: 'desc' } } },
    });
    res.json({ items });
  }),
);

commerceRouter.post(
  '/inventory/count-sessions',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        warehouse: z.string().trim().min(1).max(120).default('Main Warehouse'),
        notes: z.string().trim().max(400).optional().nullable(),
      }),
      req.body ?? {},
    );
    const session = await createStockCountSession({
      companyId: company!.id,
      warehouse: body.warehouse,
      notes: body.notes ?? null,
      actor: { id: req.user!.id, name: req.user!.name },
    });
    await audit(req, 'commerce.stock_count_create', 'stock_count_session', session.id, { companyId: company!.id, warehouse: session.warehouse });
    res.status(201).json({ session });
  }),
);

commerceRouter.post(
  '/inventory/count-sessions/:id/lines',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        productId: z.string().uuid(),
        countedQty: z.number().int().min(0).default(0),
        incrementBy: z.number().int().optional(),
        notes: z.string().trim().max(300).optional().nullable(),
      }),
      req.body,
    );
    const line = await upsertStockCountLine({
      companyId: company!.id,
      sessionId: req.params.id,
      productId: body.productId,
      countedQty: body.countedQty,
      incrementBy: body.incrementBy,
      notes: body.notes,
    });
    res.json({ line });
  }),
);

commerceRouter.post(
  '/inventory/count-sessions/:id/submit',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const session = await submitStockCountSession({ companyId: company!.id, sessionId: req.params.id });
    await audit(req, 'commerce.stock_count_submit', 'stock_count_session', session.id, { companyId: company!.id });
    res.json({ session });
  }),
);

commerceRouter.post(
  '/inventory/count-sessions/:id/approve',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    // inventory.adjust: approving a count posts ADJUSTMENT movements, so only a stock manager (stock APPROVE) may
    await assertStockAccess(req, company!, 'APPROVE');
    const result = await approveStockCountSession({
      companyId: company!.id,
      sessionId: req.params.id,
      actor: { id: req.user!.id, name: req.user!.name },
    });
    if (!result.duplicate) {
      await audit(req, 'commerce.stock_count_approve', 'stock_count_session', result.session.id, {
        companyId: company!.id,
        adjustedCount: result.adjustedCount,
      });
    }
    res.json(result);
  }),
);

/** Phase 8: Vector Barcode & QR Label PDF Generation (A4 Sheet or Thermal 50x30mm). */
commerceRouter.post(
  '/products/labels/pdf',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        paper: z.enum(['A4_SHEET', 'THERMAL_50X30']).default('A4_SHEET'),
        mode: z.enum(['BARCODE', 'QR', 'BOTH']).default('BARCODE'),
        showPrice: z.boolean().default(true),
        /** Discounted products show the sale price, the old price crossed out and a SALE tag. */
        salePrice: z.boolean().default(true),
        items: z
          .array(
            z.object({
              productId: z.string().uuid(),
              copies: z.number().int().min(1).max(120).default(1),
            }),
          )
          .min(1)
          .max(100),
      }),
      req.body,
    );

    const ids = [...new Set(body.items.map((i) => i.productId))];
    const products = await prisma.product.findMany({ where: { companyId: company!.id, id: { in: ids } } });
    const byId = new Map(products.map((p) => [p.id, p]));
    const labelItems = body.items
      .map((i) => {
        const p = byId.get(i.productId);
        if (!p) return null;
        return {
          sku: p.sku,
          shortCode: p.shortCode,
          barcode: p.barcode,
          name: p.name,
          // On sale: the label shows the price customers pay, with the regular price crossed out.
          sellingPrice: body.salePrice && p.discountAmount > 0 ? Math.max(0, Math.round((p.sellingPrice - p.discountAmount) * 100) / 100) : p.sellingPrice,
          regularPrice: body.salePrice && p.discountAmount > 0 ? p.sellingPrice : null,
          currency: p.currency,
          unit: p.unit,
          copies: i.copies,
        };
      })
      .filter((x): x is NonNullable<typeof x> => Boolean(x));

    if (labelItems.length === 0) throw new HttpError(404, 'No matching products found');
    if (body.mode !== 'QR') {
      const bad = labelItems
        .map((it) => {
          const value = labelBarcodeValue(it);
          return { sku: it.sku, name: it.name, value, issue: isValidEan13(value) ? null : labelCodeIssue(value) };
        })
        .filter((b) => b.issue);
      if (bad.length) {
        throw new HttpError(422, `Cannot print a scannable barcode for: ${bad.map((b) => `${b.name} — "${b.value}" ${b.issue}`).join('; ')}. Use QR labels or shorten the SKU.`, {
          unprintable: bad,
        });
      }
    }

    const pdf = await generateProductLabelsPdf(labelItems, {
      paper: body.paper,
      mode: body.mode,
      showPrice: body.showPrice,
      companyName: company!.displayName || company!.name,
    });

    await audit(req, 'commerce.labels_print', 'company', company!.id, {
      companyId: company!.id,
      paper: body.paper,
      mode: body.mode,
      products: labelItems.length,
      labels: labelItems.reduce((n, it) => n + it.copies, 0),
    });
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="nexora-labels-${Date.now()}.pdf"`);
    res.send(pdf);
  }),
);

/** Sample Excel (.xlsx) or CSV (.csv) template for product catalog import. */
commerceRouter.get(
  '/products/import/template',
  ah(async (req, res) => {
    await resolveActiveCompany(req, { required: true });
    const format = String(req.query.format ?? 'xlsx').toLowerCase() === 'csv' ? 'csv' : 'xlsx';
    const tpl = buildProductImportTemplate(format);
    res.setHeader('Content-Type', tpl.mime);
    res.setHeader('Content-Disposition', `attachment; filename="${tpl.filename}"`);
    res.send(tpl.buffer);
  }),
);

/** Phase 9: Excel/CSV Product Catalog Import (Parse → Preview → Safe Commit without overwriting stock). */
commerceRouter.post(
  '/products/import/parse',
  importUpload.single('file'),
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    if (!req.file) throw new HttpError(400, 'Please upload an Excel (.xlsx) or CSV file');
    const parsed = parseSpreadsheetRows(req.file.buffer);
    // Commit takes at most 1000 rows; never drop rows silently.
    if (parsed.rows.length > 1000) throw new HttpError(422, `The file has ${parsed.rows.length} rows. Import at most 1000 rows at a time — split the file and import each part.`);
    if (parsed.rows.length === 0) throw new HttpError(422, 'The first sheet has no data rows');
    const preview = await previewOrCommitProductImport({
      companyId: company!.id,
      rows: parsed.rows,
      mapping: parsed.suggestedMapping,
      commit: false,
    });
    res.json({
      columns: parsed.columns,
      suggestedMapping: parsed.suggestedMapping,
      rawRows: parsed.rows,
      preview,
    });
  }),
);

commerceRouter.post(
  '/products/import/commit',
  ah(async (req, res) => {
    const company = await resolveActiveCompany(req, { required: true });
    assertCompanyRole(req, company!, 'MEMBER');
    const body = parse(
      z.object({
        rows: z.array(z.record(z.unknown())).min(1).max(1000),
        mapping: z.object({
          sku: z.string().optional(),
          barcode: z.string().optional(),
          name: z.string().optional(),
          nameKm: z.string().optional(),
          category: z.string().optional(),
          sellingPrice: z.string().optional(),
          purchaseCost: z.string().optional(),
          unit: z.string().optional(),
          taxClass: z.string().optional(),
          supplierName: z.string().optional(),
        }),
        commit: z.boolean().default(true),
      }),
      req.body,
    );
    const result = await previewOrCommitProductImport({
      companyId: company!.id,
      rows: body.rows,
      mapping: body.mapping,
      commit: body.commit,
    });
    if (body.commit) {
      await audit(req, 'commerce.product_import', 'company', company!.id, {
        companyId: company!.id,
        created: result.committed?.created ?? 0,
        updated: result.committed?.updated ?? 0,
        errors: result.errorCount,
      });
    }
    res.json(result);
  }),
);
