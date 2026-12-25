import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { prisma } from '../../apps/api/src/lib/core';

/**
 * Scan-first POS & inventory through the HTTP API (docs/SCAN_POS_DESIGN.md §7): permissions, subscription limits,
 * server pricing, idempotent checkout / receiving / approval, count variance, identifiers, labels and insights.
 * Uses throwaway companies, test products and a test warehouse only.
 */
const app = createApp();
const stamp = Date.now();
const WH = 'Test Warehouse';

const csrfFrom = (headers: Record<string, unknown>) => {
  const rc = headers['set-cookie'];
  const cs = Array.isArray(rc) ? rc.map((c: string) => c.split(';')[0]).join('; ') : String(rc ?? '');
  return (headers['x-csrf-token'] as string) ?? cs.match(/df_csrf=([^;]+)/)?.[1] ?? '';
};
type Agent = ReturnType<typeof request.agent>;
interface User {
  agent: Agent;
  csrf: string;
  id: string;
}
async function register(label: string): Promise<User> {
  const agent = request.agent(app);
  const reg = await agent.post('/api/v1/auth/register').send({ email: `scan-${label.toLowerCase()}-${stamp}@nexora.test`, password: 'Password123!', name: `Scan ${label}` });
  expect(reg.status).toBe(201);
  return { agent, csrf: csrfFrom(reg.headers), id: reg.body.user.id };
}

describe('Scan-first POS & inventory (HTTP)', () => {
  let owner: User;
  let cashier: User;
  let viewer: User;
  let outsider: User;
  let companyId = '';
  let otherCompanyId = '';
  let teaId = '';
  let shirtId = '';

  const call = (u: User, method: 'get' | 'post' | 'patch', path: string, body?: object, cid = companyId) => {
    const r = u.agent[method](`/api/v1${path}`).set('X-Company-Id', cid);
    return method === 'get' ? r : r.set('X-CSRF-Token', u.csrf).send(body ?? {});
  };
  const stockOf = async (id: string) => (await prisma.product.findUniqueOrThrow({ where: { id } })).stockQty;

  beforeAll(async () => {
    owner = await register('Owner');
    cashier = await register('Cashier');
    viewer = await register('Viewer');
    outsider = await register('Outsider');
    const c = await owner.agent.post('/api/v1/companies').set('X-CSRF-Token', owner.csrf).send({ name: `Scan Shop ${stamp}`, baseCurrency: 'USD' });
    expect(c.status).toBe(201);
    companyId = c.body.company.id;
    await prisma.companyMember.createMany({
      data: [
        { companyId, userId: cashier.id, role: 'MEMBER', modulePermissions: { modules: { sales_commerce: 'WRITE' } } },
        { companyId, userId: viewer.id, role: 'MEMBER', modulePermissions: { modules: { sales_commerce: 'READ' } } },
      ],
    });
    const tea = await call(owner, 'post', '/commerce/products', {
      name: 'Jasmine Tea', sku: `TEA-${stamp}`, barcode: '5901234123457', sellingPrice: 5, currency: 'USD', stockQty: 10, purchaseCost: 2, trackInventory: true,
    });
    expect(tea.status).toBe(201);
    teaId = tea.body.product.id;
    const shirt = await call(owner, 'post', '/commerce/products', {
      name: 'T-Shirt', sku: `TSH-${stamp}`, sellingPrice: 10, currency: 'USD', stockQty: 20, purchaseCost: 4, trackInventory: true,
      variants: [{ label: 'XL', priceDelta: 2, sku: `TSH-${stamp}-XL`, barcode: `TSHXL${stamp}` }],
    });
    expect(shirt.status).toBe(201);
    shirtId = shirt.body.product.id;
    const other = await outsider.agent.post('/api/v1/companies').set('X-CSRF-Token', outsider.csrf).send({ name: `Other Scan ${stamp}`, baseCurrency: 'USD' });
    otherCompanyId = other.body.company.id;
  });

  it('looks up products, variants, unknown codes and payment QRs — company-isolated, READ is enough', async () => {
    const found = await call(viewer, 'post', '/commerce/scan/lookup', { code: '5901234123457\r\n', format: 'EAN_13', context: 'POS' });
    expect(found.status).toBe(200);
    expect(found.body.status).toBe('FOUND');
    expect(found.body.product.id).toBe(teaId);
    expect(found.body.product.availableQty).toBe(10);

    const v = await call(cashier, 'post', '/commerce/scan/lookup', { code: `tshxl${stamp}`, context: 'POS' });
    expect(v.body.status).toBe('FOUND');
    expect(v.body.product.id).toBe(shirtId);
    expect(v.body.product.variantLabel).toBe('XL');
    expect(v.body.product.sellingPrice).toBe(12);
    expect(v.body.product.stockQty).toBe(20); // variants share the parent's stock

    const unknown = await call(cashier, 'post', '/commerce/scan/lookup', { code: 'NOPE-404', context: 'POS' });
    expect(unknown.body.status).toBe('NOT_FOUND');
    expect(unknown.body.suggestedSku).toMatch(/^SKU-/);

    const khqr = await call(cashier, 'post', '/commerce/scan/lookup', { code: '00020101021229370016abaakhppxxx@abaa01090001234565204599953038405802KH5910TEST SHOP6010PHNOM PENH6304ABCD' });
    expect(khqr.body.status).toBe('PAYMENT_QR');

    // Another company's member cannot resolve this company's barcode, nor use this company's id.
    const iso = await call(outsider, 'post', '/commerce/scan/lookup', { code: '5901234123457' }, otherCompanyId);
    expect(iso.body.status).toBe('NOT_FOUND');
    expect([403, 404]).toContain((await call(outsider, 'post', '/commerce/scan/lookup', { code: '5901234123457' })).status);
  });

  it('rejects duplicate identifiers on create, update, variants and quick add', async () => {
    const dupBarcode = await call(owner, 'post', '/commerce/products', { name: 'Fake Tea', sku: `FAKE-${stamp}`, barcode: '5901234123457', sellingPrice: 1 });
    expect(dupBarcode.status).toBe(409);
    expect(dupBarcode.body.error ?? dupBarcode.body.message).toMatch(/already assigned/i);
    // barcode equal to another product's SKU would make one scan match two products
    const skuClash = await call(owner, 'post', '/commerce/products', { name: 'Clash', sku: `CLASH-${stamp}`, barcode: `TEA-${stamp}`, sellingPrice: 1 });
    expect(skuClash.status).toBe(409);
    // variant barcode already used
    const vClash = await call(owner, 'patch', `/commerce/products/${teaId}`, { variants: [{ label: 'Big', barcode: `TSHXL${stamp}` }] });
    expect(vClash.status).toBe(409);
    const quick = await call(cashier, 'post', '/commerce/products/quick-register', { barcode: '5901234123457', name: 'Dup', sellingPrice: 1 });
    expect(quick.status).toBe(409);
    // PATCH can now assign a barcode
    const ok = await call(owner, 'patch', `/commerce/products/${shirtId}`, { barcode: `TSH-BC-${stamp}` });
    expect(ok.status).toBe(200);
    expect(ok.body.product.barcode).toBe(`TSH-BC-${stamp}`);
  });

  it('quick-registers unknown codes; opening stock needs inventory APPROVE', async () => {
    const denied = await call(cashier, 'post', '/commerce/products/quick-register', { barcode: `NEW-${stamp}`, name: 'Soap', sellingPrice: 2, initialStock: 5 });
    expect(denied.status).toBe(403);
    const created = await call(cashier, 'post', '/commerce/products/quick-register', { barcode: `NEW-${stamp}`, name: 'Soap', sellingPrice: 2, unit: 'bar' });
    expect(created.status).toBe(201);
    expect(created.body.product.stockQty).toBe(0);
    expect(created.body.product.sku).toMatch(/^SKU-/);
    const noBarcode = await call(cashier, 'post', '/commerce/products/quick-register', { name: 'House Blend', sellingPrice: 4 });
    expect(noBarcode.status).toBe(201);
    expect(noBarcode.body.product.barcode).toBeNull();
    const withStock = await call(owner, 'post', '/commerce/products/quick-register', { name: 'Candle', sellingPrice: 3, purchaseCost: 1, initialStock: 4 });
    expect(withStock.status).toBe(201);
    expect(withStock.body.product.stockQty).toBe(4);
  });

  it('POS checkout prices on the server, is idempotent, and records payment + documents once', async () => {
    const key = `pos-${stamp}-1`;
    const body = {
      idempotencyKey: key,
      taxRatePct: 0,
      items: [
        { productId: teaId, quantity: 2, unitPrice: 0.01 }, // client price is ignored for catalog lines
        { productId: shirtId, variantSku: `TSH-${stamp}-XL`, quantity: 1 },
      ],
      payment: { method: 'CASH', tendered: 50 },
    };
    const first = await call(cashier, 'post', '/commerce/pos/checkout', body);
    expect(first.status).toBe(201);
    expect(first.body.order.grandTotal).toBe(22); // 2 × 5 + 12
    expect(first.body.order.items.find((i: { variantLabel: string | null }) => i.variantLabel === 'XL').unitPrice).toBe(12);
    expect(first.body.order.paymentStatus).toBe('PAID');
    expect(first.body.changeDue).toBe(28);
    expect(first.body.invoiceDocumentId).toBeTruthy();
    expect(first.body.receiptDocumentId).toBeTruthy();
    expect(await stockOf(teaId)).toBe(8);
    expect(await stockOf(shirtId)).toBe(19);

    const replay = await call(cashier, 'post', '/commerce/pos/checkout', body);
    expect(replay.status).toBe(200);
    expect(replay.body.replayed).toBe(true);
    expect(replay.body.order.id).toBe(first.body.order.id);
    expect(await stockOf(teaId)).toBe(8);
    expect(await prisma.salesOrder.count({ where: { companyId, idempotencyKey: key } })).toBe(1);
    expect(await prisma.commercePayment.count({ where: { orderId: first.body.order.id } })).toBe(1);
  });

  it('concurrent double-submit of one cart sells once', async () => {
    const body = { idempotencyKey: `pos-${stamp}-race`, taxRatePct: 0, items: [{ productId: teaId, quantity: 1 }] };
    const [a, b] = await Promise.all([call(cashier, 'post', '/commerce/pos/checkout', body), call(cashier, 'post', '/commerce/pos/checkout', body)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.order.id).toBe(b.body.order.id);
    expect(await stockOf(teaId)).toBe(7);
  });

  it('blocks insufficient stock, over-limit discounts and READ-only sellers without leaving orders behind', async () => {
    const before = await prisma.salesOrder.count({ where: { companyId } });
    const short = await call(cashier, 'post', '/commerce/pos/checkout', {
      idempotencyKey: `pos-${stamp}-short`,
      items: [{ productId: teaId, quantity: 5 }, { productId: teaId, quantity: 5 }], // 10 > 7 across two lines
    });
    expect(short.status).toBe(409);
    expect(short.body.details.insufficientStock[0].available).toBe(7);
    const disc = await call(cashier, 'post', '/commerce/pos/checkout', {
      idempotencyKey: `pos-${stamp}-disc`, discountType: 'PERCENT', discountValue: 90, discountReason: 'OTHER', items: [{ productId: teaId, quantity: 1 }],
    });
    expect(disc.status).toBe(403);
    const ro = await call(viewer, 'post', '/commerce/pos/checkout', { idempotencyKey: `pos-${stamp}-ro`, items: [{ productId: teaId, quantity: 1 }] });
    expect(ro.status).toBe(403);
    expect(await prisma.salesOrder.count({ where: { companyId } })).toBe(before);
    expect(await stockOf(teaId)).toBe(7);
  });

  it('receives stock once per draft key; archived products are refused', async () => {
    const key = `gr-${stamp}-1`;
    const body = { warehouse: WH, supplierName: 'Test Supplier', purchaseOrderRef: 'PO-T1', idempotencyKey: key, lines: [{ productId: teaId, quantity: 6, unitCost: 2.5, batchNumber: 'LOT-1', expiryDate: '2027-06-30' }] };
    const [a, b] = await Promise.all([call(cashier, 'post', '/commerce/inventory/goods-receipts', body), call(cashier, 'post', '/commerce/inventory/goods-receipts', body)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(await stockOf(teaId)).toBe(13);
    const receipt = (a.status === 201 ? a : b).body.receipt;
    expect(receipt.status).toBe('CONFIRMED');
    expect(receipt.receiptNumber).toMatch(/^GR-\d{6}-\d{4}$/);
    expect(await prisma.inventoryMovement.count({ where: { companyId, referenceType: 'goods_receipt', referenceId: receipt.id } })).toBe(1);

    const noKey = await call(cashier, 'post', '/commerce/inventory/goods-receipts', { warehouse: WH, lines: [{ productId: teaId, quantity: 1 }] });
    expect(noKey.status).toBe(400);
    const arch = await call(owner, 'post', '/commerce/products', { name: 'Old Item', sku: `OLD-${stamp}`, sellingPrice: 1, status: 'ARCHIVED' });
    const archived = await call(cashier, 'post', '/commerce/inventory/goods-receipts', { warehouse: WH, idempotencyKey: `gr-${stamp}-arch`, lines: [{ productId: arch.body.product.id, quantity: 1 }] });
    expect(archived.status).toBe(409);
    const ro = await call(viewer, 'post', '/commerce/inventory/goods-receipts', { ...body, idempotencyKey: `gr-${stamp}-ro` });
    expect(ro.status).toBe(403);
  });

  it('count approval posts the recorded variance, keeps sales made after counting, and needs submit + APPROVE', async () => {
    // Count the warehouse that holds the counted goods: a count is compared with THAT warehouse's balance
    // (tea: 7 in Main Warehouse + 6 received into the test warehouse; shirts: all 19 in Main).
    const s = await call(cashier, 'post', '/commerce/inventory/count-sessions', { warehouse: 'Main Warehouse' });
    expect(s.status).toBe(201);
    const sid = s.body.session.id;
    expect(s.body.session.sessionNumber).toMatch(/^CNT-/);
    // two devices scanning the same item at once: both increments count
    await Promise.all([
      call(cashier, 'post', `/commerce/inventory/count-sessions/${sid}/lines`, { productId: teaId, incrementBy: 1 }),
      call(owner, 'post', `/commerce/inventory/count-sessions/${sid}/lines`, { productId: teaId, incrementBy: 1 }),
    ]);
    const set = await call(cashier, 'post', `/commerce/inventory/count-sessions/${sid}/lines`, { productId: teaId, countedQty: 5 });
    expect(set.body.line.expectedQty).toBe(7); // Main Warehouse only, not the company total of 13
    expect(set.body.line.variance).toBe(-2);
    const inc = await call(cashier, 'post', `/commerce/inventory/count-sessions/${sid}/lines`, { productId: shirtId, incrementBy: 1 });
    await call(cashier, 'post', `/commerce/inventory/count-sessions/${sid}/lines`, { productId: shirtId, incrementBy: 1 });
    expect(inc.status).toBe(200);
    const shirtLine = await prisma.stockCountLine.findFirstOrThrow({ where: { sessionId: sid, productId: shirtId } });
    expect(shirtLine.countedQty).toBe(2);
    expect(await stockOf(teaId)).toBe(13); // counting never touches the balance

    expect((await call(owner, 'post', `/commerce/inventory/count-sessions/${sid}/approve`)).status).toBe(409); // not submitted
    expect((await call(cashier, 'post', `/commerce/inventory/count-sessions/${sid}/submit`)).status).toBe(200);
    expect((await call(cashier, 'post', `/commerce/inventory/count-sessions/${sid}/approve`)).status).toBe(403); // no APPROVE

    // a sale after counting must survive the approval
    const sale = await call(cashier, 'post', '/commerce/pos/checkout', { idempotencyKey: `pos-${stamp}-mid`, taxRatePct: 0, items: [{ productId: teaId, quantity: 1 }] });
    expect(sale.status).toBe(201);
    expect(await stockOf(teaId)).toBe(12);

    const [a, b] = await Promise.all([
      call(owner, 'post', `/commerce/inventory/count-sessions/${sid}/approve`),
      call(owner, 'post', `/commerce/inventory/count-sessions/${sid}/approve`),
    ]);
    expect([a.status, b.status]).toContain(200);
    expect(await stockOf(teaId)).toBe(10); // 12 − 2 variance, not reset to the counted 5
    expect(await stockOf(shirtId)).toBe(2); // 19 expected, 2 counted → −17
    const adj = await prisma.inventoryMovement.findMany({ where: { companyId, referenceType: 'stock_count_session', referenceId: sid } });
    expect(adj).toHaveLength(2);
    const again = await call(owner, 'post', `/commerce/inventory/count-sessions/${sid}/approve`);
    expect(again.body.duplicate).toBe(true);
  });

  it('labels refuse codes a barcode cannot encode exactly, and prints are audited', async () => {
    const long = await call(owner, 'post', '/commerce/products', { name: 'Long SKU', sku: `LONG-${'X'.repeat(40)}-${stamp}`, sellingPrice: 1 });
    const bad = await call(cashier, 'post', '/commerce/products/labels/pdf', { mode: 'BARCODE', items: [{ productId: long.body.product.id }] });
    expect(bad.status).toBe(422);
    const qrOnly = await call(cashier, 'post', '/commerce/products/labels/pdf', { mode: 'QR', items: [{ productId: long.body.product.id }] });
    expect(qrOnly.status).toBe(200);
    const ok = await call(cashier, 'post', '/commerce/products/labels/pdf', { mode: 'BOTH', paper: 'A4_SHEET', items: [{ productId: teaId, copies: 3 }, { productId: shirtId }] });
    expect(ok.status).toBe(200);
    expect(ok.headers['content-type']).toMatch(/pdf/);
    expect(await prisma.auditLog.count({ where: { companyId, action: 'commerce.labels_print' } })).toBeGreaterThanOrEqual(2);
  });

  it('import retries without SKU or barcode do not duplicate products, and never touch stock', async () => {
    const rows = [
      { Name: `Rice 5kg ${stamp}`, Price: '7.5' },
      { Name: 'Jasmine Tea', SKU: `TEA-${stamp}`, Price: '5.5' },
      { Name: 'Bad', Price: 'abc' },
    ];
    const mapping = { name: 'Name', sku: 'SKU', sellingPrice: 'Price' };
    const first = await call(owner, 'post', '/commerce/products/import/commit', { rows, mapping, commit: true });
    expect(first.status).toBe(200);
    expect(first.body.committed).toEqual({ created: 1, updated: 1, errors: 1 });
    expect(first.body.errors[0].error).toMatch(/price/i);
    const retry = await call(owner, 'post', '/commerce/products/import/commit', { rows, mapping, commit: true });
    expect(retry.body.committed).toEqual({ created: 0, updated: 2, errors: 1 });
    expect(await prisma.product.count({ where: { companyId, name: `Rice 5kg ${stamp}` } })).toBe(1);
    expect(await stockOf(teaId)).toBe(10);
  });

  it('insights come from persisted transactions only', async () => {
    await prisma.scanActivityLog.createMany({ data: Array.from({ length: 5 }, () => ({ companyId, context: 'POS', rawCode: 'x', normalized: 'x', matched: true, productId: teaId })) });
    const r = await call(viewer, 'get', '/commerce/inventory/insights');
    expect(r.status).toBe(200);
    expect(r.body.stockReceived.receipts).toBe(1);
    expect(r.body.stockReceived.units).toBe(6);
    expect(r.body.adjustments.unitsRemoved).toBe(19); // count: −2 tea, −17 shirt
    expect(r.body.stockAccuracy.countedLines).toBe(2);
    expect(r.body.stockAccuracy.lineAccuracyPct).toBe(0);
    const tea = r.body.salesByProduct.find((s: { productId: string }) => s.productId === teaId);
    expect(tea.quantity).toBe(4); // 2 + 1 (race) + 1 (mid-count) — scan logs are not sales
    expect(r.body.lowStock.items.map((i: { id: string }) => i.id)).toContain(shirtId);
  });

  it('an expired subscription blocks scan-to-sale writes', async () => {
    const p = await call(outsider, 'post', '/commerce/products', { name: 'Gum', sku: `GUM-${stamp}`, sellingPrice: 1, stockQty: 3 }, otherCompanyId);
    expect(p.status).toBe(201);
    await prisma.workspaceSubscription.update({ where: { companyId: otherCompanyId }, data: { status: 'EXPIRED', gracePeriodEndsAt: new Date(Date.now() + 10 * 86400_000) } });
    const sale = await call(outsider, 'post', '/commerce/pos/checkout', { idempotencyKey: `pos-${stamp}-exp`, items: [{ productId: p.body.product.id, quantity: 1 }] }, otherCompanyId);
    expect(sale.status).toBe(402);
    const rec = await call(outsider, 'post', '/commerce/inventory/goods-receipts', { idempotencyKey: `gr-${stamp}-exp`, lines: [{ productId: p.body.product.id, quantity: 1 }] }, otherCompanyId);
    expect(rec.status).toBe(402);
  });
});
