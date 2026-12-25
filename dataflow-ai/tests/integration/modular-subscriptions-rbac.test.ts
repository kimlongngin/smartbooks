import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../apps/api/src/app';
import { prisma } from '../../apps/api/src/lib/core';
import { setTestClockOffsetDays, resetTestClock } from '../../apps/api/src/lib/entitlements';
import { emitIntegrationEvent } from '../../apps/api/src/lib/integrationEngine';

const app = createApp();

describe('Nexora Modular Subscription, 30-Day Trial Clock, Entitlements & Granular RBAC Permissions', () => {
  let ownerAgent: ReturnType<typeof request.agent>;
  let ownerCsrf = '';
  let companyId = '';
  let secondCompanyId = '';
  let dupBizCompanyId = '';
  let memberAgent: ReturnType<typeof request.agent>;
  let memberCsrf = '';
  let restrictedMemberId = '';
  let restrictedEmail = '';

  const uniqueTaxId = `K001-${Date.now().toString().slice(-8)}`;
  const otherTaxId = `K002-${Date.now().toString().slice(-8)}`;

  const parseCsrf = (headers: Record<string, unknown>) => {
    const rc = headers['set-cookie'];
    const cs = Array.isArray(rc) ? rc.map((c: string) => c.split(';')[0]).join('; ') : String(rc ?? '');
    return (headers['x-csrf-token'] as string) ?? cs.match(/df_csrf=([^;]+)/)?.[1] ?? '';
  };

  beforeAll(async () => {
    resetTestClock();
    ownerAgent = request.agent(app);
    const reg = await ownerAgent.post('/api/v1/auth/register').send({
      email: `submod-owner-${Date.now()}@nexora.test`,
      password: 'Password123!',
      name: 'SaaS Owner',
    });
    expect(reg.status).toBe(201);
    ownerCsrf = parseCsrf(reg.headers);

    // Company 1: Primary SME with Tax ID -> gets 1 full 30-day trial
    const c1 = await ownerAgent
      .post('/api/v1/companies')
      .set('X-CSRF-Token', ownerCsrf)
      .send({ name: 'Mekong Trading Co', taxIdentifier: uniqueTaxId, baseCurrency: 'USD' });
    expect(c1.status).toBe(201);
    companyId = c1.body.company.id;

    // Company 2: Same Tax ID -> blocked from claiming duplicate 30-day free trial!
    const cDup = await ownerAgent
      .post('/api/v1/companies')
      .set('X-CSRF-Token', ownerCsrf)
      .send({ name: 'Mekong Trading Duplicate', taxIdentifier: uniqueTaxId, baseCurrency: 'USD' });
    expect(cDup.status).toBe(201);
    dupBizCompanyId = cDup.body.company.id;

    // Company 3: Legitimate second business with distinct Tax ID -> gets its own 30-day trial!
    const c2 = await ownerAgent
      .post('/api/v1/companies')
      .set('X-CSRF-Token', ownerCsrf)
      .send({ name: 'Angkor Academy Co', taxIdentifier: otherTaxId, baseCurrency: 'USD' });
    expect(c2.status).toBe(201);
    secondCompanyId = c2.body.company.id;
  });

  afterAll(() => {
    resetTestClock();
  });

  const ownerHeaders = (cid = companyId) => ({ 'X-CSRF-Token': ownerCsrf, 'X-Company-Id': cid });
  const memberHeaders = () => ({ 'X-CSRF-Token': memberCsrf, 'X-Company-Id': companyId });

  it('1, 2, 3. 30-day trial activation, one-trial-per-business-identity guard, no reset on rename & legitimate multi-company support', async () => {
    const ent1 = await ownerAgent.get('/api/v1/subscriptions/entitlements').set(ownerHeaders(companyId));
    expect(ent1.status).toBe(200);
    expect(ent1.body.subscription.status).toBe('TRIALING');
    expect(ent1.body.subscription.trialDaysRemaining).toBe(30);
    expect(ent1.body.modules.payroll_hr.enabled).toBe(true);
    expect(ent1.body.modules.accounting_finance.enabled).toBe(true);
    const originalTrialEndsAt = ent1.body.subscription.trialEndsAt;

    // Duplicate legal business identity MUST NOT receive a second free trial
    const entDup = await ownerAgent.get('/api/v1/subscriptions/entitlements').set(ownerHeaders(dupBizCompanyId));
    expect(entDup.status).toBe(200);
    expect(entDup.body.subscription.status).toBe('EXPIRED');

    // Legitimate distinct second company receives its own 30-day trial
    const ent2 = await ownerAgent.get('/api/v1/subscriptions/entitlements').set(ownerHeaders(secondCompanyId));
    expect(ent2.status).toBe(200);
    expect(ent2.body.subscription.status).toBe('TRIALING');

    // Renaming company MUST NOT reset trialEndsAt
    const ren = await ownerAgent.patch(`/api/v1/companies/${companyId}`).set(ownerHeaders()).send({ name: 'Mekong Trading Renamed' });
    expect(ren.status).toBe(200);
    const entAfterRename = await ownerAgent.get('/api/v1/subscriptions/entitlements').set(ownerHeaders());
    expect(entAfterRename.body.subscription.trialEndsAt).toBe(originalTrialEndsAt);

    // Seed a historical employee & product during active trial so we can verify preservation after expiration
    const emp = await ownerAgent.post('/api/v1/payroll/employees').set(ownerHeaders()).send({
      firstName: 'Sovann',
      lastName: 'Keo',
      department: 'Operations',
      position: 'Coordinator',
      baseSalary: 500,
    });
    expect(emp.status).toBe(201);
  });

  it('4, 5, 6. Controllable clock: 7d/3d/1d reminders, exact 30d expiration, read-only preservation, API & worker blocking', async () => {
    // 24 days elapsed -> 6 days left -> triggers TRIAL_7D
    setTestClockOffsetDays(24);
    await ownerAgent.get('/api/v1/subscriptions/current').set(ownerHeaders());

    // 28 days elapsed -> 2 days left -> triggers TRIAL_3D
    setTestClockOffsetDays(28);
    await ownerAgent.get('/api/v1/subscriptions/current').set(ownerHeaders());

    // 29.5 days elapsed -> <1 day left -> triggers TRIAL_1D
    setTestClockOffsetDays(29.5);
    await ownerAgent.get('/api/v1/subscriptions/current').set(ownerHeaders());

    // 31 days elapsed -> request-time enforcement transitions to EXPIRED
    setTestClockOffsetDays(31);
    const curExp = await ownerAgent.get('/api/v1/subscriptions/current').set(ownerHeaders());
    expect(curExp.status).toBe(200);
    expect(curExp.body.subscription.status).toBe('EXPIRED');
    const notifTypes = curExp.body.notifications.map((n: { type: string }) => n.type);
    expect(notifTypes).toContain('TRIAL_7D');
    expect(notifTypes).toContain('TRIAL_3D');
    expect(notifTypes).toContain('TRIAL_1D');
    expect(notifTypes).toContain('TRIAL_EXPIRED');

    // Historical GET read access PRESERVED after trial expires (200, data intact!)
    const histEmps = await ownerAgent.get('/api/v1/payroll/employees').set(ownerHeaders());
    expect(histEmps.status).toBe(200);
    expect(histEmps.body.items.length).toBe(1);

    // Direct API write DENIED on expired trial (402)
    const blockedWrite = await ownerAgent.post('/api/v1/payroll/employees').set(ownerHeaders()).send({
      firstName: 'Blocked',
      lastName: 'Staff',
      department: 'Sales',
      position: 'Rep',
      baseSalary: 400,
    });
    expect(blockedWrite.status).toBe(402);

    // Background worker automation blocked when subscription is expired
    const workerRes = await emitIntegrationEvent({
      companyId,
      eventType: 'PAYROLL_POSTED',
      idempotencyKey: `evt:expired-worker-test:${Date.now()}`,
      sourceModule: 'PAYROLL',
      sourceEntityType: 'payroll_run',
      sourceEntityId: 'run-expired-test',
      targetModule: 'ANALYTICS',
      payload: {},
    });
    expect((workerRes as { blockedBySubscription?: boolean }).blockedBySubscription).toBe(true);
  });

  it('7, 8, 9. Modular catalog, dependencies, authoritative quote, unpaid checkout guard, verified activation & unpurchased module denial', async () => {
    resetTestClock();

    // Server catalog & authoritative quote with dependency resolution (social_commerce -> sales_commerce) + extra seats
    const cat = await ownerAgent.get('/api/v1/subscriptions/catalog').set(ownerHeaders());
    expect(cat.status).toBe(200);
    expect(cat.body.modules.length).toBe(13); // 11 + Smart CRM + Meetings

    const quoteRes = await ownerAgent.post('/api/v1/subscriptions/quote').set(ownerHeaders()).send({
      planCode: 'starter',
      billingCycle: 'ANNUAL',
      selectedModules: ['payroll_hr', 'social_commerce'],
      extraSeats: 2,
    });
    expect(quoteRes.status).toBe(200);
    expect(quoteRes.body.quote.effectiveModules).toContain('sales_commerce'); // dependency of social_commerce
    expect(quoteRes.body.quote.effectiveModules).toContain('payroll_hr');
    expect(quoteRes.body.quote.annualSavingsCents).toBeGreaterThan(0);

    // Checkout Starter + Payroll & HR add-on (intentionally WITHOUT accounting_finance)
    const chk = await ownerAgent.post('/api/v1/subscriptions/checkout').set(ownerHeaders()).send({
      planCode: 'starter',
      billingCycle: 'MONTHLY',
      selectedModules: ['payroll_hr'],
      extraSeats: 1,
    });
    expect(chk.status).toBe(201);
    const invoiceId = chk.body.invoice.id;

    // Unpaid invoice MUST NOT activate the workspace yet (still EXPIRED -> 402 on write)
    const stillExpired = await ownerAgent.post('/api/v1/payroll/employees').set(ownerHeaders()).send({
      firstName: 'Unpaid',
      lastName: 'Blocked',
      department: 'Sales',
      position: 'Rep',
      baseSalary: 400,
    });
    expect(stillExpired.status).toBe(402);

    // Verified HMAC webhook payment activates Starter + Payroll & HR add-on
    const verify = await ownerAgent.post(`/api/v1/subscriptions/invoices/${invoiceId}/retry`).set(ownerHeaders()).send({ simulateFail: false });
    expect(verify.status).toBe(200);
    expect(verify.body.subscription.status).toBe('ACTIVE');

    // Purchased add-on (payroll_hr) -> ALLOWED (201)
    const allowedPayroll = await ownerAgent.post('/api/v1/payroll/employees').set(ownerHeaders()).send({
      firstName: 'Vanna',
      lastName: 'Meas',
      department: 'HR',
      position: 'Specialist',
      baseSalary: 600,
    });
    expect(allowedPayroll.status).toBe(201);

    // Unpurchased module (accounting_finance on starter without accounting add-on) -> DENIED (403)
    const deniedAcct = await ownerAgent.post('/api/v1/accounting/accounts').set(ownerHeaders()).send({
      code: '6999',
      name: 'Unauthorized Account',
      accountType: 'EXPENSE',
    });
    expect(deniedAcct.status).toBe(403);

    // Schedule downgrade at renewal (preserves current access until period end)
    const chg = await ownerAgent.post('/api/v1/subscriptions/change-request').set(ownerHeaders()).send({
      planCode: 'starter',
      billingCycle: 'MONTHLY',
      selectedModules: [],
      extraSeats: 0,
    });
    expect(chg.status).toBe(200);
    expect(chg.body.scheduledChange.planCode).toBe('starter');

    // Advance clock +32 days -> unpaid paid renewal transitions cleanly to EXPIRED (402)
    setTestClockOffsetDays(32);
    const expPaid = await ownerAgent.get('/api/v1/subscriptions/entitlements').set(ownerHeaders());
    expect(expPaid.body.subscription.status).toBe('EXPIRED');

    // Reactivation via new verified payment restores ACTIVE status
    const renewChk = await ownerAgent.post('/api/v1/subscriptions/checkout').set(ownerHeaders()).send({
      planCode: 'starter',
      billingCycle: 'MONTHLY',
      selectedModules: ['payroll_hr'],
      extraSeats: 0,
    });
    expect(renewChk.status).toBe(201);
    const react = await ownerAgent.post(`/api/v1/subscriptions/invoices/${renewChk.body.invoice.id}/retry`).set(ownerHeaders()).send({ simulateFail: false });
    expect(react.status).toBe(200);
    expect(react.body.subscription.status).toBe('ACTIVE');
  });

  it('10, 11. Granular user role & module permissions, password reset, seat usage, non-admin checkout denial & isolation', async () => {
    resetTestClock();

    // Create a MEMBER with granular permissions: Sales=WRITE, Payroll=NONE
    restrictedEmail = `submod-staff-${Date.now()}@nexora.test`;
    const created = await ownerAgent.post(`/api/v1/companies/${companyId}/members`).set(ownerHeaders()).send({
      name: 'Sales Only Staff',
      email: restrictedEmail,
      password: 'Password123!',
      role: 'MEMBER',
      title: 'Sales Rep',
      modulePermissions: { modules: { sales_commerce: 'WRITE', payroll_hr: 'NONE' } },
    });
    expect(created.status).toBe(201);
    restrictedMemberId = created.body.member.id;

    // Verify member seat usage reported on GET /companies/:id/members
    const list = await ownerAgent.get(`/api/v1/companies/${companyId}/members`).set(ownerHeaders());
    expect(list.status).toBe(200);
    expect(list.body.seatUsage.used).toBe(2);

    // Owner resets staff password & staff logs in with new password
    const rst = await ownerAgent
      .post(`/api/v1/companies/${companyId}/members/${restrictedMemberId}/reset-password`)
      .set(ownerHeaders())
      .send({ password: 'NewPassword456!' });
    expect(rst.status).toBe(200);

    memberAgent = request.agent(app);
    const login = await memberAgent.post('/api/v1/auth/login').send({ email: restrictedEmail, password: 'NewPassword456!' });
    expect(login.status).toBe(200);
    memberCsrf = parseCsrf(login.headers);

    // Staff CAN write in Sales & Commerce (modulePermissions.sales_commerce = WRITE)
    const salesOk = await memberAgent.post('/api/v1/commerce/products').set(memberHeaders()).send({
      sku: 'PERM-SKU-1',
      name: 'Permitted Product',
      sellingPrice: 25,
      purchaseCost: 10,
      stockQty: 5,
    });
    expect(salesOk.status).toBe(201);

    // Staff DENIED Payroll & HR (modulePermissions.payroll_hr = NONE) even though workspace has payroll_hr!
    const payrollDenied = await memberAgent.get('/api/v1/payroll/employees').set(memberHeaders());
    expect(payrollDenied.status).toBe(403);

    // Non-admin MEMBER denied billing checkout (403)
    const chkDenied = await memberAgent.post('/api/v1/subscriptions/checkout').set(memberHeaders()).send({
      planCode: 'sme_growth',
      billingCycle: 'MONTHLY',
    });
    expect(chkDenied.status).toBe(403);

    // Staff cannot access Company 3 where they are NOT a member (404)
    const iso = await memberAgent.get('/api/v1/subscriptions/entitlements').set({ 'X-CSRF-Token': memberCsrf, 'X-Company-Id': secondCompanyId });
    expect(iso.status).toBe(404);
  });

  it('12, 13, 14. Public dynamic plans, server promo code discount + KHQR modular intent, subscription history & contracted entitlement lock', async () => {
    resetTestClock();

    // Dynamic public plans include server-resolved includedModules & targetCustomer
    const pubPlans = await ownerAgent.get('/api/v1/public/plans');
    expect(pubPlans.status).toBe(200);
    const growth = pubPlans.body.items.find((p: { code: string }) => p.code === 'sme_growth');
    expect(growth).toBeTruthy();
    expect(growth.includedModules.length).toBeGreaterThanOrEqual(5);
    expect(growth.targetCustomer).toBeTruthy();

    // Create a server-side 20% promo code & verify authoritative discount on modular quote + KHQR intent
    const promoCode = `PROMO${Date.now().toString().slice(-5)}`;
    await prisma.subscriptionPromotion.create({
      data: { code: promoCode, name: 'SME Launch 20%', discountType: 'PERCENT', discountValue: 20, isActive: true },
    });

    const qBase = await ownerAgent.post('/api/v1/subscriptions/quote').set(ownerHeaders()).send({
      planCode: 'starter',
      billingCycle: 'MONTHLY',
      selectedModules: ['payroll_hr'],
      extraSeats: 1,
    });
    const qPromo = await ownerAgent.post('/api/v1/subscriptions/quote').set(ownerHeaders()).send({
      planCode: 'starter',
      billingCycle: 'MONTHLY',
      selectedModules: ['payroll_hr'],
      extraSeats: 1,
      promoCode,
    });
    expect(qPromo.status).toBe(200);
    expect(qPromo.body.quote.appliedPromo.code).toBe(promoCode);
    expect(qPromo.body.quote.discountCents).toBeGreaterThan(0);
    expect(qPromo.body.quote.totalPriceCents).toBeLessThan(qBase.body.quote.totalPriceCents);

    // Modular KHQR payment intent carries server-discounted total + selectedModules + extraSeats
    const khqr = await ownerAgent.post('/api/v1/payments/bakong/intents').set(ownerHeaders()).send({
      planCode: 'starter',
      billingCycle: 'MONTHLY',
      currency: 'USD',
      selectedModules: ['payroll_hr'],
      extraSeats: 1,
      promoCode,
    });
    expect(khqr.status).toBe(201);
    expect(khqr.body.intent.amountCents).toBe(qPromo.body.quote.totalPriceCents);

    // Contracted entitlement preservation: active subscriber retains contracted payroll_hr even if catalog price changes
    await prisma.subscriptionFeatureModule.update({
      where: { code: 'payroll_hr' },
      data: { monthlyPriceCents: 1500 },
    });
    const curAfterPriceEdit = await ownerAgent.get('/api/v1/subscriptions/current').set(ownerHeaders());
    expect(curAfterPriceEdit.status).toBe(200);
    expect(curAfterPriceEdit.body.modules.payroll_hr.enabled).toBe(true);
    expect(curAfterPriceEdit.body.history.length).toBeGreaterThanOrEqual(1);

    // Restore original payroll_hr monthly price
    await prisma.subscriptionFeatureModule.update({
      where: { code: 'payroll_hr' },
      data: { monthlyPriceCents: 1200 },
    });
  });
});
