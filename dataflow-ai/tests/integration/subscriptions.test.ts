import { describe, it, expect, beforeAll } from 'vitest';
import { createHmac, randomUUID } from 'node:crypto';
import { getPrisma } from '@dataflow/database';

const API = process.env.API_URL ?? 'http://localhost:4000';
const WEBHOOK_SECRET = process.env.PAYMENT_WEBHOOK_SECRET ?? 'nexora-dev-webhook-secret-change-in-prod';
const prisma = getPrisma();

class Client {
  cookies = new Map<string, string>();
  csrf = '';
  companyId: string | null = null;

  private cookieHeader() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  private captureCookies(res: Response) {
    const raw = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
    for (const c of raw) {
      const [pair] = c.split(';');
      const eq = pair.indexOf('=');
      if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
  }

  async req(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}) {
    const headers: Record<string, string> = { ...extraHeaders };
    if (this.cookies.size) headers.cookie = this.cookieHeader();
    if (this.csrf && method !== 'GET') headers['x-csrf-token'] = this.csrf;
    if (this.companyId && !headers['x-company-id']) headers['x-company-id'] = this.companyId;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${API}/api/v1${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    this.captureCookies(res);
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, json };
  }

  async login(email: string, password: string) {
    const r = await this.req('POST', '/auth/login', { email, password });
    expect(r.status).toBe(200);
    this.csrf = r.json.csrfToken ?? this.cookies.get('df_csrf') ?? '';
    return r.json;
  }
}

function signWebhook(body: string): string {
  return createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex');
}

describe('SaaS Subscriptions, Free Trial, Webhooks & Atomic Quotas', () => {
  const admin = new Client();
  const owner = new Client();
  let companyId = '';
  let ownerEmail = '';

  beforeAll(async () => {
    await admin.login('admin@dataflow.local', 'Admin#12345');
    // A fresh account: the 30-day free trial belongs to the account, so a long-lived seeded user may have used it up.
    ownerEmail = `subtest-${randomUUID().slice(0, 8)}@nexora.test`;
    const reg = await owner.req('POST', '/auth/register', {
      email: ownerEmail,
      password: 'Password123!',
      name: 'SubTest Owner',
      skipDefaultCompany: true,
    });
    expect(reg.status).toBe(201);
    owner.csrf = reg.json.csrfToken ?? owner.cookies.get('df_csrf') ?? '';

    const created = await owner.req('POST', '/companies', {
      name: `SubTest Co ${randomUUID().slice(0, 6)}`,
      baseCurrency: 'USD',
      timezone: 'Asia/Phnom_Penh',
    });
    expect(created.status).toBe(201);
    companyId = created.json.company.id;
    owner.companyId = companyId;
  });

  it('serves 4 DB-configurable public plans (Free Trial, Starter $9, SME Growth $29, Enterprise)', async () => {
    const res = await fetch(`${API}/api/v1/public/plans`);
    expect(res.status).toBe(200);
    const data = (await res.json()) as { items: { code: string; monthlyPriceCents: number; trialDays: number }[] };
    const codes = data.items.map((p) => p.code);
    expect(codes).toEqual(expect.arrayContaining(['free_trial', 'starter', 'sme_growth', 'enterprise']));
    const starter = data.items.find((p) => p.code === 'starter')!;
    const growth = data.items.find((p) => p.code === 'sme_growth')!;
    expect(starter.monthlyPriceCents).toBe(900);
    expect(growth.monthlyPriceCents).toBe(2900);
  });

  it('automatically starts a 30-day Free Trial on new workspace creation', async () => {
    const cur = await owner.req('GET', '/subscriptions/current');
    expect(cur.status).toBe(200);
    expect(cur.json.subscription.status).toBe('TRIALING');
    expect(cur.json.subscription.plan.code).toBe('free_trial');
    expect(cur.json.subscription.trialDaysRemaining).toBeGreaterThanOrEqual(29);
    expect(cur.json.subscription.trialUsed).toBe(true);
  });

  it('enforces idempotent checkout, HMAC webhook verification, payment retry, and feature gating', async () => {
    const idem = `idem-${randomUUID()}`;
    const c1 = await owner.req('POST', '/subscriptions/checkout', { planCode: 'starter', billingCycle: 'MONTHLY', idempotencyKey: idem });
    expect(c1.status).toBe(201);
    const invoiceId = c1.json.invoice.id as string;

    // Replay same idempotencyKey -> returns same invoice without creating a duplicate
    const c2 = await owner.req('POST', '/subscriptions/checkout', { planCode: 'starter', billingCycle: 'MONTHLY', idempotencyKey: idem });
    expect(c2.status).toBe(200);
    expect(c2.json.invoice.id).toBe(invoiceId);
    expect(c2.json.idempotentReplay).toBe(true);

    // Plan must NOT be active yet before verified webhook
    const beforePay = await owner.req('GET', '/subscriptions/current');
    expect(beforePay.json.subscription.plan.code).toBe('free_trial');

    // Invalid webhook signature -> 401
    const badBody = JSON.stringify({ eventId: `evt_bad_${randomUUID()}`, eventType: 'payment.succeeded', invoiceId });
    const badRes = await fetch(`${API}/api/v1/billing/webhooks/sandbox_hmac`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-payment-signature': 'deadbeef' },
      body: badBody,
    });
    expect(badRes.status).toBe(401);

    // Valid payment.failed webhook -> PAST_DUE
    const failBody = JSON.stringify({ eventId: `evt_fail_${randomUUID()}`, eventType: 'payment.failed', invoiceId, errorMessage: 'Insufficient funds' });
    const failRes = await fetch(`${API}/api/v1/billing/webhooks/sandbox_hmac`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-payment-signature': signWebhook(failBody) },
      body: failBody,
    });
    expect(failRes.status).toBe(200);
    expect((await failRes.json()).status).toBe('past_due');

    // Valid payment.succeeded webhook -> ACTIVE Starter plan
    const okEventId = `evt_ok_${randomUUID()}`;
    const okBody = JSON.stringify({ eventId: okEventId, eventType: 'payment.succeeded', invoiceId });
    const okSig = signWebhook(okBody);
    const okRes = await fetch(`${API}/api/v1/billing/webhooks/sandbox_hmac`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-payment-signature': okSig },
      body: okBody,
    });
    expect(okRes.status).toBe(200);
    expect((await okRes.json()).status).toBe('activated');

    // Duplicate webhook replay is idempotently ignored
    const dupRes = await fetch(`${API}/api/v1/billing/webhooks/sandbox_hmac`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-payment-signature': okSig },
      body: okBody,
    });
    expect(dupRes.status).toBe(200);
    expect((await dupRes.json()).status).toBe('duplicate_ignored');

    // Starter plan disables API connections -> POST /ai-studio/api-keys must return 403
    const deniedKey = await owner.req('POST', '/ai-studio/api-keys', { name: 'Blocked Key', scopes: ['read'] });
    expect(deniedKey.status).toBe(403);
  });

  it('enforces atomic concurrency-safe quotas under parallel AI requests', async () => {
    // Admin assigns SME Growth with a tight custom limit of 2 AI calls/month
    const upd = await admin.req('PATCH', `/admin/subscriptions/${companyId}/entitlements`, {
      planCode: 'sme_growth',
      customEntitlements: { maxAiRequestsPerMonth: 2 },
    });
    expect(upd.status).toBe(200);

    // Fire 5 concurrent AI requests in parallel (using invalid datasetId so quota reservation runs first)
    const results = await Promise.all(
      Array.from({ length: 5 }).map(() =>
        owner.req('POST', '/ai-studio/analyze', { datasetId: randomUUID(), provider: 'deterministic' }),
      ),
    );
    const quotaBlocked = results.filter((r) => r.status === 402);
    // Exactly 2 pass the atomic quota check (then 404 on fake datasetId), and 3 are blocked with 402!
    expect(quotaBlocked.length).toBe(3);
  });

  it('handles trial expiration read-only grace period, admin extension, suspension & MRR reporting', async () => {
    // Force trial expiration in DB
    const past = new Date(Date.now() - 2 * 86400_000);
    await prisma.workspaceSubscription.update({
      where: { companyId },
      data: { status: 'TRIALING', trialEndsAt: past },
    });

    const cur = await owner.req('GET', '/subscriptions/current');
    expect(cur.status).toBe(200);
    expect(cur.json.subscription.status).toBe('EXPIRED');
    expect(cur.json.subscription.readOnly).toBe(true);
    expect(cur.json.subscription.gracePeriodEndsAt).toBeTruthy();

    // Writes (AI / API keys) are blocked with 402, while read-only dashboards remain accessible (200)
    const blocked = await owner.req('POST', '/ai-studio/api-keys', { name: 'Expired Key', scopes: ['read'] });
    expect(blocked.status).toBe(402);
    const readDash = await owner.req('GET', '/dashboards');
    expect(readDash.status).toBe(200);

    // Admin grants 14-day trial extension -> back to TRIALING
    const ext = await admin.req('POST', `/admin/subscriptions/${companyId}/extend-trial`, { days: 14 });
    expect(ext.status).toBe(200);
    expect(ext.json.subscription.status).toBe('TRIALING');

    // Admin suspends workspace -> 403 on write
    const susp = await admin.req('POST', `/admin/subscriptions/${companyId}/suspend`, { reason: 'Abuse test' });
    expect(susp.status).toBe(200);
    expect(susp.json.subscription.status).toBe('SUSPENDED');
    const suspBlocked = await owner.req('POST', '/ai-studio/api-keys', { name: 'Susp Key', scopes: ['read'] });
    expect(suspBlocked.status).toBe(403);

    // Admin MRR overview works
    const ov = await admin.req('GET', '/admin/subscriptions/overview');
    expect(ov.status).toBe(200);
    expect(typeof ov.json.metrics.mrrCents).toBe('number');
    expect(ov.json.plans.length).toBeGreaterThanOrEqual(4);

    // Cancel subscription cleanly
    const canc = await owner.req('POST', '/subscriptions/cancel', { immediate: true });
    expect(canc.status).toBe(200);
    expect(canc.json.subscription.status).toBe('CANCELED');

    // Eligibility guard: extending a CANCELED subscription must return 400
    const badExtCanceled = await admin.req('POST', `/admin/subscriptions/${companyId}/extend-trial`, { days: 7 });
    expect(badExtCanceled.status).toBe(400);

    // Admin reactivates canceled subscription
    const react = await admin.req('POST', `/admin/subscriptions/${companyId}/reactivate`);
    expect(react.status).toBe(200);
    expect(['ACTIVE', 'TRIALING']).toContain(react.json.subscription.status);

    // Upgrade to paid Starter plan -> extending trial on ACTIVE paid plan must return 400
    const toStarter = await admin.req('PATCH', `/admin/subscriptions/${companyId}/entitlements`, { planCode: 'starter', billingCycle: 'MONTHLY' });
    expect(toStarter.status).toBe(200);
    expect(toStarter.json.subscription.status).toBe('ACTIVE');
    const badExtPaid = await admin.req('POST', `/admin/subscriptions/${companyId}/extend-trial`, { days: 7 });
    expect(badExtPaid.status).toBe(400);

    // Detail drawer API returns owner, usage, invoices & audit logs
    const detail = await admin.req('GET', `/admin/subscriptions/${companyId}/detail`);
    expect(detail.status).toBe(200);
    expect(detail.json.company.owner.email).toBe(ownerEmail);
    expect(detail.json.canExtendTrial).toBe(false);
    expect(Array.isArray(detail.json.auditLogs)).toBe(true);
    expect(detail.json.auditLogs.length).toBeGreaterThan(0);

    // Server-side search, status filter & pagination on overview
    const filtered = await admin.req('GET', `/admin/subscriptions/overview?status=ACTIVE&planCode=starter&page=1&pageSize=5&sortBy=amount&sortDir=desc`);
    expect(filtered.status).toBe(200);
    expect(filtered.json.metrics.arrCents).toBe(filtered.json.metrics.mrrCents * 12);
    expect(typeof filtered.json.metrics.trialsExpiring7d).toBe('number');
    expect(typeof filtered.json.metrics.canceled).toBe('number');
    expect(filtered.json.pagination.pageSize).toBe(5);
    expect(filtered.json.subscribers.some((s: any) => s.companyId === companyId)).toBe(true);

    // Non-admin user must receive 403 on admin subscription endpoints
    const forbidden = await owner.req('GET', '/admin/subscriptions/overview');
    expect(forbidden.status).toBe(403);
  });
});
