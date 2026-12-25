import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';

const app = createApp();

// Minimal valid 1x1 PNG buffer for logo / QR upload tests
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

describe('Nexora Company Setup & Centralized Business Settings', () => {
  let adminAgent: ReturnType<typeof request.agent>;
  let adminCsrf = '';
  let companyId = '';
  let memberAgent: ReturnType<typeof request.agent>;
  let memberCsrf = '';
  let otherAgent: ReturnType<typeof request.agent>;
  let otherCsrf = '';
  let otherCompanyId = '';

  let srBranchId = '';
  let hqQrId = '';
  let srQrId = '';
  let invoiceDocId = '';

  beforeAll(async () => {
    // 1. Primary Company Owner/Admin
    adminAgent = request.agent(app);
    const reg = await adminAgent.post('/api/v1/auth/register').send({
      email: `setup-admin-${Date.now()}@nexora.test`,
      password: 'Password123!',
      name: 'Company Owner',
    });
    expect(reg.status).toBe(201);
    const rc = reg.headers['set-cookie'];
    const cs = Array.isArray(rc) ? rc.map((c: string) => c.split(';')[0]).join('; ') : String(rc ?? '');
    adminCsrf = (reg.headers['x-csrf-token'] as string) ?? cs.match(/df_csrf=([^;]+)/)?.[1] ?? '';

    const comp = await adminAgent
      .post('/api/v1/companies')
      .set('X-CSRF-Token', adminCsrf)
      .send({ name: 'Angkor Tech Co., Ltd.', industry: 'Technology', baseCurrency: 'USD' });
    expect(comp.status).toBe(201);
    companyId = comp.body.company.id;

    // Create a VIEWER/MEMBER user directly to test unauthorized settings mutation (403)
    const memberEmail = `setup-viewer-${Date.now()}@nexora.test`;
    const mk = await adminAgent
      .post(`/api/v1/companies/${companyId}/members`)
      .set('X-CSRF-Token', adminCsrf)
      .set('X-Company-Id', companyId)
      .send({ name: 'Junior Viewer', email: memberEmail, password: 'Password123!', role: 'VIEWER' });
    expect(mk.status).toBe(201);

    memberAgent = request.agent(app);
    const mLog = await memberAgent.post('/api/v1/auth/login').send({ email: memberEmail, password: 'Password123!' });
    expect(mLog.status).toBe(200);
    const mrc = mLog.headers['set-cookie'];
    const mcs = Array.isArray(mrc) ? mrc.map((c: string) => c.split(';')[0]).join('; ') : String(mrc ?? '');
    memberCsrf = (mLog.headers['x-csrf-token'] as string) ?? mcs.match(/df_csrf=([^;]+)/)?.[1] ?? '';

    // Isolated second tenant
    otherAgent = request.agent(app);
    const reg2 = await otherAgent.post('/api/v1/auth/register').send({
      email: `setup-other-${Date.now()}@nexora.test`,
      password: 'Password123!',
      name: 'Other Owner',
    });
    expect(reg2.status).toBe(201);
    const rc2 = reg2.headers['set-cookie'];
    const cs2 = Array.isArray(rc2) ? rc2.map((c: string) => c.split(';')[0]).join('; ') : String(rc2 ?? '');
    otherCsrf = (reg2.headers['x-csrf-token'] as string) ?? cs2.match(/df_csrf=([^;]+)/)?.[1] ?? '';
    const comp2 = await otherAgent
      .post('/api/v1/companies')
      .set('X-CSRF-Token', otherCsrf)
      .send({ name: 'Other Corp', industry: 'Retail', baseCurrency: 'USD' });
    otherCompanyId = comp2.body.company.id;
  });

  const adminHeaders = () => ({ 'X-CSRF-Token': adminCsrf, 'X-Company-Id': companyId });
  const viewerHeaders = () => ({ 'X-CSRF-Token': memberCsrf, 'X-Company-Id': companyId });
  const otherHeaders = () => ({ 'X-CSRF-Token': otherCsrf, 'X-Company-Id': otherCompanyId });

  it('1, 2. Company profile, Khmer name, branding uploads (logo/signature/stamp) & onboarding progress', async () => {
    const prof = await adminAgent.patch('/api/v1/company-settings/profile').set(adminHeaders()).send({
      displayName: 'Angkor Tech',
      nameKm: 'ក្រុមហ៊ុន អង្គរ តិច',
      taxIdentifier: 'K001-901234567',
      registrationNumber: 'MOC-2026-8899',
      phone: '+855 12 345 678',
      address: 'Monivong Blvd, Phnom Penh',
    });
    expect(prof.status).toBe(200);
    expect(prof.body.onboarding.completedSteps).toContain('company_info');

    const logoUp = await adminAgent
      .post('/api/v1/company-settings/branding/upload')
      .set(adminHeaders())
      .field('assetType', 'logo')
      .attach('file', TINY_PNG, { filename: 'logo.png', contentType: 'image/png' });
    expect(logoUp.status).toBe(201);
    expect(logoUp.body.url).toContain('/api/v1/public/company-assets/');

    // Public asset serves cleanly
    const assetGet = await request(app).get(logoUp.body.url);
    expect(assetGet.status).toBe(200);
    expect(assetGet.headers['content-type']).toContain('image/png');

    const sigUp = await adminAgent
      .post('/api/v1/company-settings/branding/upload')
      .set(adminHeaders())
      .field('assetType', 'signature')
      .attach('file', TINY_PNG, { filename: 'sig.png', contentType: 'image/png' });
    expect(sigUp.status).toBe(201);
  });

  it('3, 4, 5. Multiple QR accounts, raw card number rejection, default payment & branch-specific payment', async () => {
    // Add Siem Reap Branch
    const br = await adminAgent.post('/api/v1/company-settings/branches').set(adminHeaders()).send({
      code: 'SR-01',
      name: 'Siem Reap Branch',
      nameKm: 'សាខាសៀមរាប',
      phone: '+855 63 999 888',
      address: 'Sivatha Blvd, Siem Reap',
    });
    expect(br.status).toBe(201);
    srBranchId = br.body.branch.id;

    // Reject full 16-digit card number (security guardrail)
    const badCard = await adminAgent.post('/api/v1/company-settings/payment-methods').set(adminHeaders()).send({
      methodType: 'CARD_PROVIDER',
      providerName: 'Visa',
      accountDisplayName: 'Bad Card',
      accountRef: '4111222233334444',
    });
    expect(badCard.status).toBe(400);

    // Company-wide default ABA KHQR account (masked to last 4)
    const pm1 = await adminAgent.post('/api/v1/company-settings/payment-methods').set(adminHeaders()).send({
      methodType: 'BAKONG_KHQR',
      providerName: 'ABA Bank',
      accountDisplayName: 'ABA USD HQ QR',
      accountOwnerName: 'Angkor Tech Co., Ltd.',
      accountRef: '001234567',
      currency: 'USD',
      isPrimary: true,
      isDefaultForInvoices: true,
    });
    expect(pm1.status).toBe(201);
    hqQrId = pm1.body.paymentMethod.id;
    expect(pm1.body.paymentMethod.maskedAccountRef).toBe('••••4567');

    // Upload static QR for HQ
    const qr1 = await adminAgent
      .post(`/api/v1/company-settings/payment-methods/${hqQrId}/qr-upload`)
      .set(adminHeaders())
      .attach('file', TINY_PNG, { filename: 'hq-qr.png', contentType: 'image/png' });
    expect(qr1.status).toBe(201);
    expect(qr1.body.url).toContain('/api/v1/public/company-assets/');

    // Branch-specific ACLEDA KHQR account for Siem Reap
    const pm2 = await adminAgent.post('/api/v1/company-settings/payment-methods').set(adminHeaders()).send({
      branchId: srBranchId,
      methodType: 'BAKONG_KHQR',
      providerName: 'ACLEDA Bank',
      accountDisplayName: 'ACLEDA Siem Reap QR',
      accountRef: '99887766',
      currency: 'USD',
      isPrimary: true,
    });
    expect(pm2.status).toBe(201);
    srQrId = pm2.body.paymentMethod.id;
    expect(srQrId).toBeTruthy();
  });

  it('6, 7, 11. Versioned policies, invoice snapshot with branch payment & historical document integrity', async () => {
    // Publish v1 Invoice Notes policy
    const pol1 = await adminAgent.post('/api/v1/company-settings/policies').set(adminHeaders()).send({
      policyType: 'INVOICE_NOTES',
      title: 'Standard Payment Terms',
      titleKm: 'លក្ខខណ្ឌទូទាត់ប្រាក់',
      contentEn: 'Net 7 days payment terms v1.',
      contentKm: 'សូមទូទាត់ក្នុងរយៈពេល ៧ ថ្ងៃ។',
    });
    expect(pol1.status).toBe(201);
    expect(pol1.body.policy.version).toBe(1);

    // Get invoice template and issue an invoice for Siem Reap branch
    const tpls = await adminAgent.get('/api/v1/documents/templates').set(adminHeaders());
    expect(tpls.status).toBe(200);
    const invTpl = tpls.body.items.find((t: { docType: string }) => t.docType.includes('INVOICE')) ?? tpls.body.items[0];
    expect(invTpl).toBeTruthy();

    const docRes = await adminAgent.post('/api/v1/documents/documents').set(adminHeaders()).send({
      templateId: invTpl.id,
      branchId: srBranchId,
      counterpartyName: 'Siem Reap Hotel',
      issueImmediately: true,
      items: [{ name: 'POS Setup', quantity: 1, unit_price: 250 }],
    });
    expect(docRes.status).toBe(201);
    invoiceDocId = docRes.body.document.id;
    const snap1 = docRes.body.document.snapshotData;
    // Verify centralized company, branch, branch-specific payment, and policy v1 were snapshotted!
    expect(snap1.company.nameKm).toBe('ក្រុមហ៊ុន អង្គរ តិច');
    expect(snap1.receipt.branch).toBe('Siem Reap Branch');
    expect(snap1.payment.provider).toBe('ACLEDA Bank');
    expect(snap1.policy.version).toBe(1);
    expect(snap1.policy.contentEn).toContain('Net 7 days');

    // Now publish v2 of the policy and rename the company -> historical document snapshot MUST remain unchanged!
    const pol2 = await adminAgent.post('/api/v1/company-settings/policies').set(adminHeaders()).send({
      policyType: 'INVOICE_NOTES',
      title: 'Updated Payment Terms',
      contentEn: 'Net 30 days payment terms v2.',
    });
    expect(pol2.status).toBe(201);
    expect(pol2.body.policy.version).toBe(2);

    await adminAgent.patch('/api/v1/company-settings/profile').set(adminHeaders()).send({ nameKm: 'ឈ្មោះថ្មី' });

    const hist = await adminAgent.get(`/api/v1/documents/documents/${invoiceDocId}`).set(adminHeaders());
    expect(hist.status).toBe(200);
    expect(hist.body.document.snapshotData.company.nameKm).toBe('ក្រុមហ៊ុន អង្គរ តិច');
    expect(hist.body.document.snapshotData.policy.version).toBe(1);
  });

  it('8, 9, 10. Onboarding completion, unauthorized settings changes (403) & workspace isolation', async () => {
    // Complete onboarding
    const done = await adminAgent.patch('/api/v1/company-settings/onboarding').set(adminHeaders()).send({
      currentStep: 7,
      markCompleted: true,
    });
    expect(done.status).toBe(200);
    expect(done.body.onboarding.isCompleted).toBe(true);
    expect(done.body.onboarding.completionPct).toBeGreaterThanOrEqual(85);

    // VIEWER cannot mutate company profile or payment methods (403 Forbidden)
    const unauth = await memberAgent.patch('/api/v1/company-settings/profile').set(viewerHeaders()).send({ displayName: 'Hacked' });
    expect(unauth.status).toBe(403);

    // Other tenant cannot update primary tenant's payment method (404 isolated)
    const iso = await otherAgent.patch(`/api/v1/company-settings/payment-methods/${hqQrId}`).set(otherHeaders()).send({ isActive: false });
    expect(iso.status).toBe(404);
  });
});
