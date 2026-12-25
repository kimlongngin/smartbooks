import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { prisma } from '../../apps/api/src/lib/core';
import {
  approveStockCountSession,
  assertUniqueActiveBarcode,
  confirmGoodsReceipt,
  createStockCountSession,
  isPaymentQrPayload,
  isValidEan13,
  lookupProductByScan,
  previewOrCommitProductImport,
  submitStockCountSession,
  upsertStockCountLine,
} from '../../apps/api/src/lib/scanPosService';
import { generateProductLabelsPdf } from '../../apps/api/src/lib/barcodeLabelPdf';

describe('Scan-First POS & Inventory Workflows', () => {
  let companyAId: string;
  let companyBId: string;
  let actorId: string;
  let productId: string;

  beforeAll(async () => {
    const user = await prisma.user.findFirstOrThrow();
    actorId = user.id;

    const suffix = Date.now().toString(36);
    const compA = await prisma.company.create({
      data: { name: `ScanTest A ${suffix}`, slug: `scantest-a-${suffix}`, createdById: actorId },
    });
    const compB = await prisma.company.create({
      data: { name: `ScanTest B ${suffix}`, slug: `scantest-b-${suffix}`, createdById: actorId },
    });
    companyAId = compA.id;
    companyBId = compB.id;

    const prod = await prisma.product.create({
      data: {
        companyId: companyAId,
        sku: `COFFEE-${suffix}`,
        slug: `coffee-${suffix}`,
        barcode: '8850123456789',
        barcodeFormat: 'EAN_13',
        name: 'Arabica Beans 1kg',
        sellingPrice: 18.5,
        purchaseCost: 11.0,
        unit: 'pack',
        stockQty: 10,
        trackInventory: true,
        variants: [{ sku: `COFFEE-${suffix}-500G`, barcode: '8850123456796', name: '500g Bag', price: 10.0, stockQty: 6 }],
      },
    });
    productId = prod.id;
  });

  afterAll(async () => {
    await prisma.scanActivityLog.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.stockCountSession.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.goodsReceipt.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.inventoryMovement.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.product.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.company.deleteMany({ where: { id: { in: [companyAId, companyBId] } } });
  });

  it('rejects Bakong KHQR payment payloads and never confuses them with products', async () => {
    const khqr = '00020101021229370016abaakhppxxx@abaa01090001234565204599953038405802KH5910TEST SHOP6010PHNOM PENH6304ABCD';
    expect(isPaymentQrPayload(khqr)).toBe(true);
    const res = await lookupProductByScan({ companyId: companyAId, userId: actorId, code: khqr, context: 'POS' });
    expect(res.status).toBe('PAYMENT_QR');
  });

  it('resolves exact product, variant, unknown code, and enforces cross-company isolation', async () => {
    const found = await lookupProductByScan({ companyId: companyAId, userId: actorId, code: '8850123456789', context: 'POS' });
    expect(found.status).toBe('FOUND');
    expect(found.product?.id).toBe(productId);
    expect(found.product?.unit).toBe('pack');

    // Variant barcode resolution
    const variantHit = await lookupProductByScan({ companyId: companyAId, userId: actorId, code: '8850123456796', context: 'POS' });
    expect(variantHit.status).toBe('FOUND');
    expect(variantHit.product?.name).toContain('500g Bag');
    expect(variantHit.product?.sellingPrice).toBe(10.0);

    // Cross-company isolation: Company B cannot see Company A's barcode
    const isolated = await lookupProductByScan({ companyId: companyBId, userId: actorId, code: '8850123456789', context: 'POS' });
    expect(isolated.status).toBe('NOT_FOUND');

    // Duplicate barcode check inside Company A rejects reuse
    await expect(assertUniqueActiveBarcode(companyAId, '8850123456789')).rejects.toThrow(/already assigned/i);
  });

  it('confirms Scan-to-Receive goods receipt atomically & idempotently', async () => {
    const key = `gr-test-${Date.now()}`;
    const first = await confirmGoodsReceipt({
      companyId: companyAId,
      supplierName: 'Mondulkiri Roasters',
      purchaseOrderRef: 'PO-9001',
      warehouse: 'Main Warehouse',
      idempotencyKey: key,
      lines: [{ productId, quantity: 5, unitCost: 12.0, batchNumber: 'LOT-A1', expiryDate: '2027-12-31' }],
      actor: { id: actorId, name: 'Test Staff' },
    });
    expect(first.duplicate).toBe(false);

    // Duplicate submission with same idempotencyKey must NOT double-add stock
    const second = await confirmGoodsReceipt({
      companyId: companyAId,
      supplierName: 'Mondulkiri Roasters',
      warehouse: 'Main Warehouse',
      idempotencyKey: key,
      lines: [{ productId, quantity: 5, unitCost: 12.0 }],
      actor: { id: actorId, name: 'Test Staff' },
    });
    expect(second.duplicate).toBe(true);

    const updated = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    expect(updated.stockQty).toBe(15); // 10 initial + 5 received once
  });

  it('runs Scan-to-Count without premature balance overwrite, then posts auditable adjustments on approval', async () => {
    const session = await createStockCountSession({
      companyId: companyAId,
      warehouse: 'Main Warehouse',
      actor: { id: actorId, name: 'Counter Staff' },
    });

    const line = await upsertStockCountLine({
      companyId: companyAId,
      sessionId: session.id,
      productId,
      countedQty: 13, // expected is 15 -> variance -2
    });
    expect(line.expectedQty).toBe(15);
    expect(line.variance).toBe(-2);

    // Balance must still be 15 before approval!
    const beforeApprove = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    expect(beforeApprove.stockQty).toBe(15);

    await submitStockCountSession({ companyId: companyAId, sessionId: session.id });
    const approved = await approveStockCountSession({
      companyId: companyAId,
      sessionId: session.id,
      actor: { id: actorId, name: 'Manager' },
    });
    expect(approved.adjustedCount).toBe(1);

    const afterApprove = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    expect(afterApprove.stockQty).toBe(13);
  });

  it('imports catalog rows without overwriting existing stock quantities', async () => {
    const prod = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    const result = await previewOrCommitProductImport({
      companyId: companyAId,
      commit: true,
      mapping: { sku: 'SKU', barcode: 'Barcode', name: 'Name', sellingPrice: 'Price', unit: 'Unit' },
      rows: [
        { SKU: prod.sku, Barcode: prod.barcode, Name: 'Arabica Beans 1kg (Updated)', Price: '19.99', Unit: 'bag' },
        { SKU: `NEW-TEA-${Date.now()}`, Barcode: '5901234123457', Name: 'Green Tea Box', Price: '8.50', Unit: 'box' },
      ],
    });
    expect(result.committed?.created).toBe(1);
    expect(result.committed?.updated).toBe(1);
    expect(result.errorCount).toBe(0);

    // Existing product stock must NOT be overwritten by import!
    const afterImport = await prisma.product.findUniqueOrThrow({ where: { id: productId } });
    expect(afterImport.stockQty).toBe(13);
    expect(afterImport.sellingPrice).toBe(19.99);
    expect(isValidEan13('5901234123457')).toBe(true);
  });

  it('generates valid A4 and Thermal 50x30mm Barcode & QR Label PDFs', async () => {
    const a4Pdf = await generateProductLabelsPdf(
      [{ sku: 'SKU-DEMO-01', barcode: '5901234123457', name: 'Green Tea Box', sellingPrice: 8.5, currency: 'USD', copies: 3 }],
      { paper: 'A4_SHEET', mode: 'BOTH', showPrice: true, companyName: 'Nexora Test' },
    );
    expect(a4Pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(a4Pdf.length).toBeGreaterThan(1500);

    const thermalPdf = await generateProductLabelsPdf(
      [{ sku: 'SKU-INT-99', barcode: null, name: 'House Blend', sellingPrice: 4.0, currency: 'USD', copies: 2 }],
      { paper: 'THERMAL_50X30', mode: 'BARCODE', showPrice: true },
    );
    expect(thermalPdf.subarray(0, 5).toString()).toBe('%PDF-');
  });
});
