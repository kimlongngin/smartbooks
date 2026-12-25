import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { prisma } from '../../apps/api/src/lib/core';
import { createApp } from '../../apps/api/src/app';
import { hashSecret } from '../../apps/api/src/lib/documentShareService';

const app = createApp();

describe('Secure Customer-Viewable Quotation & Invoice Links (HTTP Integration)', () => {
  const ts = Date.now();
  let companyAId = '';
  let companyBId = '';
  let userAId = '';
  let userBId = '';
  let cookieA = '';
  let csrfA = '';
  let cookieB = '';
  let csrfB = '';

  let customerId = '';
  let oppId = '';
  let draftQuoteId = '';
  let sentQuoteId = '';
  let invoiceDocId = '';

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
    const emailA = `share-a-${ts}@nexora.test`;
    const emailB = `share-b-${ts}@nexora.test`;
    const pass = 'TestPass123!@#';

    const regA = await request(app).post('/api/v1/auth/register').send({
      name: 'Owner A',
      email: emailA,
      password: pass,
      companyName: `Share Co A ${ts}`,
    });
    expect([200, 201]).toContain(regA.status);
    userAId = regA.body.user.id;

    const regB = await request(app).post('/api/v1/auth/register').send({
      name: 'Owner B',
      email: emailB,
      password: pass,
      companyName: `Share Co B ${ts}`,
    });
    expect([200, 201]).toContain(regB.status);
    userBId = regB.body.user.id;

    const memA = await prisma.companyMember.findFirstOrThrow({ where: { userId: userAId } });
    const memB = await prisma.companyMember.findFirstOrThrow({ where: { userId: userBId } });
    companyAId = memA.companyId;
    companyBId = memB.companyId;

    // Ensure Company A & B have active CRM + Document Studio + Sales & Commerce entitlements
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

    // Company A payment method (strictly company-owned, never Nexora platform account)
    await prisma.companyPaymentMethod.create({
      data: {
        companyId: companyAId,
        methodType: 'BANK_TRANSFER',
        providerName: 'ABA Bank (Company A)',
        accountDisplayName: 'Share Co A Operating',
        accountOwnerName: 'Share Co A Ltd',
        maskedAccountRef: '000-123-456',
        currency: 'USD',
        isPrimary: true,
        isDefaultForInvoices: true,
        isActive: true,
      },
    });

    // Seed Customer + Opportunity + Quotations (1 DRAFT, 1 SENT) + Issued Invoice
    const customer = await prisma.customer.create({
      data: {
        companyId: companyAId,
        name: 'Sokha Trading',
        phone: '+855 12 999 888',
        email: 'sokha@example.com',
        address: 'Phnom Penh, Cambodia',
      },
    });
    customerId = customer.id;

    const stage = await prisma.crmPipelineStage.create({
      data: { companyId: companyAId, name: 'Proposal', sortOrder: 1, kind: 'OPEN' },
    });
    const opp = await prisma.crmOpportunity.create({
      data: {
        companyId: companyAId,
        customerId,
        stageId: stage.id,
        title: 'Annual Supply Contract',
        value: 500,
        currency: 'USD',
      },
    });
    oppId = opp.id;

    const draftQ = await prisma.crmQuotation.create({
      data: {
        companyId: companyAId,
        quoteNumber: `QT-DRAFT-${ts}`,
        opportunityId: oppId,
        customerId,
        status: 'DRAFT',
        currency: 'USD',
        items: [{ name: 'Draft Item', quantity: 1, unitPrice: 100, lineTotal: 100 }],
        subtotal: 100,
        grandTotal: 100,
      },
    });
    draftQuoteId = draftQ.id;

    const sentQ = await prisma.crmQuotation.create({
      data: {
        companyId: companyAId,
        quoteNumber: `QT-SENT-${ts}`,
        opportunityId: oppId,
        customerId,
        status: 'SENT',
        currency: 'USD',
        items: [{ name: 'Premium Water Pack', quantity: 10, unitPrice: 25, lineTotal: 250 }],
        subtotal: 250,
        taxRatePct: 10,
        taxAmount: 25,
        grandTotal: 275,
        validUntil: new Date(Date.now() + 14 * 86400_000),
        notes: 'Valid for 14 days. Delivery included.',
        sentAt: new Date(),
      },
    });
    sentQuoteId = sentQ.id;

    const invDoc = await prisma.generatedDocument.create({
      data: {
        companyId: companyAId,
        documentNumber: `INV-SHARE-${ts}`,
        docType: 'INVOICE',
        title: `Invoice INV-SHARE-${ts}`,
        status: 'ISSUED',
        paymentStatus: 'UNPAID',
        currency: 'USD',
        subtotal: 200,
        taxAmount: 20,
        totalAmount: 220,
        paidAmount: 0,
        counterpartyName: 'Sokha Trading',
        issuedAt: new Date(),
        dueDate: new Date(Date.now() + 7 * 86400_000),
        snapshotData: {
          customerName: 'Sokha Trading',
          customerPhone: '+855 12 999 888',
          items: [{ name: 'Consulting Package', qty: 2, unitPrice: 100, lineTotal: 200 }],
        },
      },
    });
    invoiceDocId = invDoc.id;
  });

  afterAll(async () => {
    await prisma.documentShareLink.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.crmActivity.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.crmQuotation.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.crmOpportunity.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.crmPipelineStage.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.generatedDocument.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.companyPaymentMethod.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.customer.deleteMany({ where: { companyId: { in: [companyAId, companyBId] } } });
    await prisma.company.deleteMany({ where: { id: { in: [companyAId, companyBId] } } });
    await prisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });
  });

  it('rejects sharing DRAFT quotations and succeeds for SENT quotations with hashed tokens', async () => {
    const draftRes = await request(app)
      .post('/api/v1/document-shares')
      .set('Cookie', cookieA)
      .set('X-CSRF-Token', csrfA)
      .set('X-Company-Id', companyAId)
      .send({ quotationId: draftQuoteId });
    expect(draftRes.status).toBe(409);

    const res = await request(app)
      .post('/api/v1/document-shares')
      .set('Cookie', cookieA)
      .set('X-CSRF-Token', csrfA)
      .set('X-Company-Id', companyAId)
      .send({ quotationId: sentQuoteId, expiresInDays: 14, allowPdfDownload: true });
    expect(res.status).toBe(201);
    expect(res.body.token).toMatch(/^doc_/);
    expect(res.body.shareUrl).toContain(`/share/quote/${res.body.token}`);

    // Verify raw token is NOT stored in DB, only SHA-256 hash
    const dbRow = await prisma.documentShareLink.findUniqueOrThrow({ where: { id: res.body.link.id } });
    expect(dbRow.tokenHash).toBe(hashSecret(res.body.token));
    expect(dbRow.tokenHash).not.toBe(res.body.token);
  });

  it('allows unauthenticated customer to view quotation, download PDF, request changes, and accept (idempotently)', async () => {
    const createRes = await request(app)
      .post('/api/v1/document-shares')
      .set('Cookie', cookieA)
      .set('X-CSRF-Token', csrfA)
      .set('X-Company-Id', companyAId)
      .send({ quotationId: sentQuoteId, allowPdfDownload: true, allowCustomerActions: true });
    expect(createRes.status).toBe(201);
    const { token, link } = createRes.body;

    // 1. Open unauthenticated + verify security headers + NOT auto-accepted
    const viewRes = await request(app).get(`/api/v1/public/documents/${token}`);
    expect(viewRes.status).toBe(200);
    expect(viewRes.headers['referrer-policy']).toBe('no-referrer');
    expect(viewRes.headers['cache-control']).toContain('no-store');
    expect(viewRes.headers['x-robots-tag']).toContain('noindex');
    expect(viewRes.body.targetType).toBe('QUOTATION');
    expect(viewRes.body.document.totalAmount).toBe(275);
    expect(viewRes.body.customerDecision).toBeNull();

    // Quotation must NOT be auto-accepted just from viewing
    const quoteAfterView = await prisma.crmQuotation.findUniqueOrThrow({ where: { id: sentQuoteId } });
    expect(quoteAfterView.status).toBe('SENT');

    // 2. Download authorized PDF
    const pdfRes = await request(app).get(`/api/v1/public/documents/${token}/pdf`);
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers['content-type']).toContain('application/pdf');
    expect(Buffer.from(pdfRes.body).subarray(0, 5).toString('ascii')).toBe('%PDF-');

    // 3. Disable PDF download and confirm 403
    const patchRes = await request(app)
      .patch(`/api/v1/document-shares/${link.id}`)
      .set('Cookie', cookieA)
      .set('X-CSRF-Token', csrfA)
      .set('X-Company-Id', companyAId)
      .send({ allowPdfDownload: false });
    expect(patchRes.status).toBe(200);

    const blockedPdf = await request(app).get(`/api/v1/public/documents/${token}/pdf`);
    expect(blockedPdf.status).toBe(403);

    // 4. Request changes
    const chgRes = await request(app)
      .post(`/api/v1/public/documents/${token}/respond`)
      .send({ action: 'REQUEST_CHANGES', signerName: 'Sokha', comment: 'Please adjust qty to 12 packs' });
    expect(chgRes.status).toBe(201);

    // 5. Accept quotation + duplicate acceptance submission is idempotent
    const acc1 = await request(app)
      .post(`/api/v1/public/documents/${token}/respond`)
      .send({ action: 'ACCEPT', signerName: 'Sokha', idempotencyKey: 'acc-key-1' });
    expect(acc1.status).toBe(201);

    const acc2 = await request(app)
      .post(`/api/v1/public/documents/${token}/respond`)
      .send({ action: 'ACCEPT', signerName: 'Sokha', idempotencyKey: 'acc-key-1' });
    expect(acc2.status).toBe(200);
    expect(acc2.body.duplicate).toBe(true);

    // Verify CRM timeline distinguishes views, change requests, and acceptance
    const crmActs = await prisma.crmActivity.findMany({ where: { companyId: companyAId, customerId } });
    const kinds = crmActs.map((a) => (a.meta as { eventKind?: string })?.eventKind);
    expect(kinds).toContain('DOCUMENT_LINK_CREATED');
    expect(kinds).toContain('DOCUMENT_VIEWED');
    expect(kinds).toContain('QUOTATION_CHANGE_REQUESTED');
    expect(kinds).toContain('QUOTATION_ACCEPTED');
  });

  it('shares issued invoice with verified partial payments and company-specific payment instructions', async () => {
    const createRes = await request(app)
      .post('/api/v1/document-shares')
      .set('Cookie', cookieA)
      .set('X-CSRF-Token', csrfA)
      .set('X-Company-Id', companyAId)
      .send({ documentId: invoiceDocId, allowPdfDownload: true });
    expect(createRes.status).toBe(201);
    const { token } = createRes.body;

    // Initial UNPAID view
    const view1 = await request(app).get(`/api/v1/public/documents/${token}`);
    expect(view1.status).toBe(200);
    expect(view1.body.targetType).toBe('INVOICE');
    expect(view1.body.document.paymentStatus).toBe('UNPAID');
    expect(view1.body.document.verifiedPaidAmount).toBe(0);
    expect(view1.body.document.outstandingBalance).toBe(220);
    expect(view1.body.document.paymentInstructions.bankAccounts[0].providerName).toBe('ABA Bank (Company A)');

    // Record a verified partial payment ($100) through Document Studio
    const payRes = await request(app)
      .post(`/api/v1/documents/documents/${invoiceDocId}/record-payment`)
      .set('Cookie', cookieA)
      .set('X-CSRF-Token', csrfA)
      .set('X-Company-Id', companyAId)
      .send({ amount: 100, paymentMethod: 'BANK_TRANSFER', paymentReference: 'ABA-001' });
    expect(payRes.status).toBe(200);

    // Public invoice link immediately reflects verified PARTIAL balance
    const view2 = await request(app).get(`/api/v1/public/documents/${token}`);
    expect(view2.status).toBe(200);
    expect(view2.body.document.paymentStatus).toBe('PARTIAL');
    expect(view2.body.document.verifiedPaidAmount).toBe(100);
    expect(view2.body.document.outstandingBalance).toBe(120);
  });

  it('enforces revocation, expiration, invalid tokens, version drift, and cross-company isolation', async () => {
    // Cross-company isolation: Company B cannot share or view Company A's invoice
    const crossRes = await request(app)
      .post('/api/v1/document-shares')
      .set('Cookie', cookieB)
      .set('X-CSRF-Token', csrfB)
      .set('X-Company-Id', companyBId)
      .send({ documentId: invoiceDocId });
    expect(crossRes.status).toBe(404);

    // Invalid token -> 404
    const invToken = await request(app).get('/api/v1/public/documents/doc_invalid_nonexistent_token_12345678');
    expect(invToken.status).toBe(404);

    // Revocation -> 410 Gone
    const revCreate = await request(app)
      .post('/api/v1/document-shares')
      .set('Cookie', cookieA)
      .set('X-CSRF-Token', csrfA)
      .set('X-Company-Id', companyAId)
      .send({ documentId: invoiceDocId });
    expect(revCreate.status).toBe(201);
    const revToken = revCreate.body.token;
    const revLinkId = revCreate.body.link.id;

    const revRes = await request(app)
      .post(`/api/v1/document-shares/${revLinkId}/revoke`)
      .set('Cookie', cookieA)
      .set('X-CSRF-Token', csrfA)
      .set('X-Company-Id', companyAId)
      .send({ reason: 'Test revoke' });
    expect(revRes.status).toBe(200);

    const afterRevoke = await request(app).get(`/api/v1/public/documents/${revToken}`);
    expect(afterRevoke.status).toBe(410);

    // Expiration -> 410 Gone
    const expCreate = await request(app)
      .post('/api/v1/document-shares')
      .set('Cookie', cookieA)
      .set('X-CSRF-Token', csrfA)
      .set('X-Company-Id', companyAId)
      .send({ documentId: invoiceDocId });
    await prisma.documentShareLink.update({
      where: { id: expCreate.body.link.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const afterExpire = await request(app).get(`/api/v1/public/documents/${expCreate.body.token}`);
    expect(afterExpire.status).toBe(410);

    // Document version change detection: mutating totalAmount flags versionChanged=true
    const verCreate = await request(app)
      .post('/api/v1/document-shares')
      .set('Cookie', cookieA)
      .set('X-CSRF-Token', csrfA)
      .set('X-Company-Id', companyAId)
      .send({ documentId: invoiceDocId });
    await prisma.generatedDocument.update({
      where: { id: invoiceDocId },
      data: { totalAmount: 999 },
    });
    const driftedView = await request(app).get(`/api/v1/public/documents/${verCreate.body.token}`);
    expect(driftedView.status).toBe(200);
    expect(driftedView.body.versionChanged).toBe(true);
  });
});
