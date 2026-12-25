import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { prisma } from '../../apps/api/src/lib/core';
import { createApp } from '../../apps/api/src/app';

const app = createApp();

describe('CRM Lead Multi-Product Interest, UOM Conversions & Quotation Creation', () => {
  const ts = Date.now();
  let companyAId = '';
  let companyBId = '';
  let userAId = '';
  let userBId = '';
  let cookieA = '';
  let csrfA = '';
  let cookieB = '';
  let csrfB = '';

  let waterProdId = '';
  let coffeeProdId = '';

  async function loginAs(email: string, password: string) {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password });
    expect(res.status).toBe(200);
    const cookies = (res.headers['set-cookie'] as unknown as string[]) ?? [];
    const cookieHeader = cookies.map((c) => c.split(';')[0]).join('; ');
    const csrfCookie = cookies.find((c) => c.startsWith('df_csrf='));
    const csrf = csrfCookie ? decodeURIComponent(csrfCookie.split('=')[1].split(';')[0]) : '';
    return { cookieHeader, csrf };
  }

  beforeAll(async () => {
    const emailA = `uom-a-${ts}@nexora.test`;
    const emailB = `uom-b-${ts}@nexora.test`;
    const pass = 'TestPass123!@#';

    const regA = await request(app).post('/api/v1/auth/register').send({ name: 'UOM Owner A', email: emailA, password: pass, companyName: `UOM Co A ${ts}` });
    expect([200, 201]).toContain(regA.status);
    userAId = regA.body.user.id;

    const regB = await request(app).post('/api/v1/auth/register').send({ name: 'UOM Owner B', email: emailB, password: pass, companyName: `UOM Co B ${ts}` });
    expect([200, 201]).toContain(regB.status);
    userBId = regB.body.user.id;

    const memA = await prisma.companyMember.findFirstOrThrow({ where: { userId: userAId } });
    const memB = await prisma.companyMember.findFirstOrThrow({ where: { userId: userBId } });
    companyAId = memA.companyId;
    companyBId = memB.companyId;

    const plans = await prisma.subscriptionPlan.findMany({ orderBy: { monthlyPriceCents: 'desc' }, take: 1 });
    if (plans[0]) {
      for (const cid of [companyAId, companyBId]) {
        await prisma.workspaceSubscription.upsert({
          where: { companyId: cid },
          update: { planId: plans[0].id, status: 'ACTIVE', currentPeriodEnd: new Date(Date.now() + 30 * 86400_000) },
          create: { companyId: cid, planId: plans[0].id, status: 'ACTIVE', currentPeriodEnd: new Date(Date.now() + 30 * 86400_000) },
        });
      }
    }

    const authA = await loginAs(emailA, pass);
    cookieA = authA.cookieHeader;
    csrfA = authA.csrf;

    const authB = await loginAs(emailB, pass);
    cookieB = authB.cookieHeader;
    csrfB = authB.csrf;

    // Seed two products in Company A
    const p1 = await prisma.product.create({
      data: {
        companyId: companyAId,
        sku: `WTR-${ts}`,
        slug: `wtr-${ts}`,
        name: 'Vital Water 1.5L',
        unit: 'bottle',
        sellingPrice: 1.5,
        currency: 'USD',
        status: 'PUBLISHED',
      },
    });
    const p2 = await prisma.product.create({
      data: {
        companyId: companyAId,
        sku: `COF-${ts}`,
        slug: `cof-${ts}`,
        name: 'Arabica Coffee Beans',
        unit: 'kg',
        sellingPrice: 20,
        currency: 'USD',
        status: 'PUBLISHED',
      },
    });
    waterProdId = p1.id;
    coffeeProdId = p2.id;
  });

  afterAll(async () => {
    await prisma.crmLeadInterestItem.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.productUomConversion.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.unitOfMeasure.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.crmQuotation.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.crmOpportunity.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.crmLead.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.crmActivity.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.crmPipelineStage.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.customer.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.product.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.company.deleteMany({ where: { id: { in: [companyAId, companyBId] } } });
    await prisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });
  });

  it('seeds all 13 default UOMs, allows custom UOMs, and manages product packaging conversions', async () => {
    const listRes = await request(app)
      .get('/api/v1/crm/uoms')
      .set('Cookie', cookieA)
      .set('X-Company-Id', companyAId);
    expect(listRes.status).toBe(200);
    const codes = listRes.body.items.map((u: { code: string }) => u.code);
    for (const reqCode of ['pcs', 'box', 'carton', 'pack', 'bottle', 'kg', 'g', 'L', 'mL', 'set', 'pair', 'hour', 'service']) {
      expect(codes).toContain(reqCode);
    }

    // Add custom UOM "tray"
    const addUom = await request(app)
      .post('/api/v1/crm/uoms')
      .set('Cookie', cookieA)
      .set('X-CSRF-Token', csrfA)
      .set('X-Company-Id', companyAId)
      .send({ code: 'tray', name: 'Tray', nameKm: 'ថាស', category: 'PACKAGING' });
    expect(addUom.status).toBe(201);
    expect(addUom.body.uom.code).toBe('tray');

    // Define product packaging conversion: 1 box of Vital Water = 12 bottles (override price $16)
    const convRes = await request(app)
      .post('/api/v1/crm/product-uoms')
      .set('Cookie', cookieA)
      .set('X-CSRF-Token', csrfA)
      .set('X-Company-Id', companyAId)
      .send({ productId: waterProdId, uomCode: 'box', baseQty: 12, overridePrice: 16 });
    expect(convRes.status).toBe(201);
    expect(convRes.body.conversion.baseQty).toBe(12);
    expect(convRes.body.conversion.overridePrice).toBe(16);
  });

  it('supports multi-product lead interest with conversions, manual estimate override, legacy preservation, and quotation creation', async () => {
    // 1. Legacy lead with free-text interest ("50 boxes") preserved untouched
    const legacyRes = await request(app)
      .post('/api/v1/crm/leads')
      .set('Cookie', cookieA)
      .set('X-CSRF-Token', csrfA)
      .set('X-Company-Id', companyAId)
      .send({ name: 'Legacy Buyer', phone: '012000111', interest: '50 boxes', estimatedValue: 500 });
    expect(legacyRes.status).toBe(201);
    expect(legacyRes.body.lead.interest).toBe('50 boxes');
    expect(legacyRes.body.lead.interestItems).toEqual([]);

    // 2. Structured multi-product lead:
    //    - 10 box Vital Water (conversion: 1 box = 12 bottle, overridePrice $16 => $160)
    //    - 5 kg Arabica Coffee ($20/kg => $100)
    //    - 2 hour Delivery & Setup custom service ($15/hour => $30)
    //    Expected auto-calculated total = $290
    const leadRes = await request(app)
      .post('/api/v1/crm/leads')
      .set('Cookie', cookieA)
      .set('X-CSRF-Token', csrfA)
      .set('X-Company-Id', companyAId)
      .send({
        name: 'Multi Product Buyer',
        companyName: 'Phnom Penh Cafe',
        phone: '012999777',
        interestItems: [
          { productId: waterProdId, quantity: 10, uomCode: 'box' },
          { productId: coffeeProdId, quantity: 5, uomCode: 'kg' },
          { customDescription: 'Delivery & Setup', quantity: 2, uomCode: 'hour', estimatedUnitPrice: 15, notes: 'Morning shift' },
        ],
      });
    expect(leadRes.status).toBe(201);
    const lead = leadRes.body.lead;
    expect(lead.interestItems).toHaveLength(3);
    expect(lead.interestItems[0].conversionFactor).toBe(12);
    expect(lead.interestItems[0].estimatedUnitPrice).toBe(16);
    expect(lead.interestItems[0].lineTotal).toBe(160);
    expect(lead.interestItems[1].lineTotal).toBe(100);
    expect(lead.interestItems[2].lineTotal).toBe(30);
    expect(lead.estimatedValue).toBe(290);

    // 3. Optional manual estimate override via PATCH
    const patchManual = await request(app)
      .patch(`/api/v1/crm/leads/${lead.id}`)
      .set('Cookie', cookieA)
      .set('X-CSRF-Token', csrfA)
      .set('X-Company-Id', companyAId)
      .send({ manualEstimate: true, estimatedValue: 350 });
    expect(patchManual.status).toBe(200);
    expect(patchManual.body.lead.estimatedValue).toBe(350);
    expect(patchManual.body.lead.manualEstimate).toBe(true);

    // 4. Create Quotation directly from Lead
    const quoteRes = await request(app)
      .post(`/api/v1/crm/leads/${lead.id}/quotation`)
      .set('Cookie', cookieA)
      .set('X-CSRF-Token', csrfA)
      .set('X-Company-Id', companyAId)
      .send({ taxRatePct: 10, validInDays: 14 });
    expect(quoteRes.status).toBe(201);
    expect(quoteRes.body.quotation.quoteNumber).toMatch(/^QT-/);
    expect(quoteRes.body.quotation.subtotal).toBe(290);
    expect(quoteRes.body.quotation.taxAmount).toBe(29);
    expect(quoteRes.body.quotation.grandTotal).toBe(319);
    expect(quoteRes.body.quotation.items).toHaveLength(3);
    expect(quoteRes.body.quotation.items[0].name).toContain('box = 12 bottle');

    // 5. Company isolation: Company B cannot reference Company A's product
    const crossLead = await request(app)
      .post('/api/v1/crm/leads')
      .set('Cookie', cookieB)
      .set('X-CSRF-Token', csrfB)
      .set('X-Company-Id', companyBId)
      .send({
        name: 'Cross Company Attempt',
        interestItems: [{ productId: waterProdId, quantity: 1, uomCode: 'bottle' }],
      });
    expect(crossLead.status).toBe(404);
  });
});
