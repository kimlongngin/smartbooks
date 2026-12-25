import { describe, it, expect, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { getPrisma } from '@dataflow/database';

const API = process.env.API_URL ?? 'http://localhost:4000';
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

function crc16Ccitt(payload: string): string {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

describe('Bakong KHQR SaaS Subscription Payments (Sandbox)', () => {
  const userClient = new Client();
  const adminClient = new Client();
  const suffix = randomUUID().slice(0, 6);
  const email = `khqr-${suffix}@example.com`;
  let companyId = '';

  beforeAll(async () => {
    const reg = await userClient.req('POST', '/auth/register', {
      email,
      password: 'Password123!',
      name: `KHQR Owner ${suffix}`,
    });
    expect(reg.status).toBe(201);
    userClient.csrf = reg.json.csrfToken ?? userClient.cookies.get('df_csrf') ?? '';

    const co = await userClient.req('POST', '/companies', {
      name: `KHQR Co ${suffix}`,
      industry: 'Retail',
    });
    expect(co.status).toBe(201);
    companyId = co.json.company?.id ?? co.json.id;
    userClient.companyId = companyId;

    await adminClient.login('admin@dataflow.local', 'Admin#12345');
  });

  it('1. Reports Bakong recipient ngin_kimlong@bkrt, sandbox eligibility status, and never leaks tokens', async () => {
    const r = await userClient.req('GET', '/payments/bakong/status');
    expect(r.status).toBe(200);
    expect(r.json.recipientAccountId).toBe('ngin_kimlong@bkrt');
    expect(r.json.mode).toBe('sandbox');
    expect(r.json.eligibilityNote).toContain('@bkrt');
    expect(r.json.liveVerificationReady).toBe(false);
    expect(JSON.stringify(r.json)).not.toContain('BAKONG_API_TOKEN');
  });

  it('2. Generates dynamic EMVCo/NBC KHQR with valid CRC-16, exact amount, QR PNG, and idempotency', async () => {
    const idemKey = `test-idem-${suffix}`;
    const r1 = await userClient.req('POST', '/payments/bakong/intents', {
      planCode: 'sme_growth',
      billingCycle: 'MONTHLY',
      currency: 'USD',
      idempotencyKey: idemKey,
    });
    expect(r1.status).toBe(201);
    expect(r1.json.idempotentReplay).toBe(false);

    const { intent, qrDataUrl } = r1.json;
    expect(intent.recipientAccountId).toBe('ngin_kimlong@bkrt');
    expect(intent.amountCents).toBe(2900);
    expect(intent.currency).toBe('USD');
    expect(intent.status).toBe('PENDING');
    expect(intent.khqrPayload).toContain('ngin_kimlong@bkrt');
    expect(intent.khqrPayload).toContain('540529.00'); // Tag 54 exact amount
    expect(qrDataUrl).toMatch(/^data:image\/png;base64,/);

    // Verify EMVCo CRC-16/CCITT-FALSE checksum on the last 4 chars
    const bodyWithoutCrc = intent.khqrPayload.slice(0, -4);
    const embeddedCrc = intent.khqrPayload.slice(-4);
    expect(embeddedCrc).toBe(crc16Ccitt(bodyWithoutCrc));

    // Idempotent replay returns the exact same PaymentIntent
    const r2 = await userClient.req('POST', '/payments/bakong/intents', {
      planCode: 'sme_growth',
      billingCycle: 'MONTHLY',
      currency: 'USD',
      idempotencyKey: idemKey,
    });
    expect(r2.status).toBe(200);
    expect(r2.json.idempotentReplay).toBe(true);
    expect(r2.json.intent.id).toBe(intent.id);
  });

  it('3. Rejects amount mismatch and recipient mismatch without activating subscription', async () => {
    const badAmt = await userClient.req('POST', '/payments/bakong/intents', {
      planCode: 'starter',
      billingCycle: 'MONTHLY',
      currency: 'USD',
    });
    expect(badAmt.status).toBe(201);

    const settleAmt = await userClient.req('POST', `/payments/bakong/intents/${badAmt.json.intent.id}/sandbox-settle`, {
      outcome: 'wrong_amount',
    });
    expect(settleAmt.status).toBe(200);
    expect(settleAmt.json.status).toBe('FAILED');
    expect(settleAmt.json.error).toContain('amount:false');

    const badRecip = await userClient.req('POST', '/payments/bakong/intents', {
      planCode: 'starter',
      billingCycle: 'MONTHLY',
      currency: 'USD',
    });
    expect(badRecip.status).toBe(201);

    const settleRecip = await userClient.req('POST', `/payments/bakong/intents/${badRecip.json.intent.id}/sandbox-settle`, {
      outcome: 'wrong_recipient',
    });
    expect(settleRecip.status).toBe(200);
    expect(settleRecip.json.status).toBe('FAILED');
    expect(settleRecip.json.error).toContain('recipient:false');

    // Subscription must STILL be TRIALING, never activated
    const sub = await userClient.req('GET', '/subscriptions/current');
    expect(sub.status).toBe(200);
    expect(sub.json.subscription.status).toBe('TRIALING');
  });

  it('4. Marks expired KHQR as EXPIRED on verification and refuses activation', async () => {
    const r = await userClient.req('POST', '/payments/bakong/intents', {
      planCode: 'starter',
      billingCycle: 'MONTHLY',
      currency: 'USD',
    });
    expect(r.status).toBe(201);

    // Backdate expiresAt in DB to simulate QR timeout
    await prisma.paymentIntent.update({
      where: { id: r.json.intent.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const v = await userClient.req('POST', `/payments/bakong/intents/${r.json.intent.id}/verify`);
    expect(v.status).toBe(200);
    expect(v.json.status).toBe('EXPIRED');
    expect(v.json.intent.status).toBe('EXPIRED');
  });

  it('5. Atomically activates subscription on verified payment, prevents duplicates, and updates Admin Reconciliation & MRR', async () => {
    const r = await userClient.req('POST', '/payments/bakong/intents', {
      planCode: 'sme_growth',
      billingCycle: 'MONTHLY',
      currency: 'USD',
    });
    expect(r.status).toBe(201);
    const intentId = r.json.intent.id;

    // Pending before payment
    const pendingCheck = await userClient.req('POST', `/payments/bakong/intents/${intentId}/verify`);
    expect(pendingCheck.status).toBe(200);
    expect(pendingCheck.json.status).toBe('PENDING');

    // Sandbox verified settlement
    const paid = await userClient.req('POST', `/payments/bakong/intents/${intentId}/sandbox-settle`, {
      outcome: 'paid',
    });
    expect(paid.status).toBe(200);
    expect(paid.json.status).toBe('PAID');
    expect(paid.json.transaction.externalTxHash).toMatch(/^BK_SBX_/);

    // Duplicate verification replay is idempotent (no duplicate transaction or double activation)
    const replay = await userClient.req('POST', `/payments/bakong/intents/${intentId}/verify`);
    expect(replay.status).toBe(200);
    expect(replay.json.status).toBe('PAID');
    expect(replay.json.alreadyProcessed).toBe(true);

    const txCount = await prisma.paymentTransaction.count({ where: { paymentIntentId: intentId } });
    expect(txCount).toBe(1);

    // Workspace subscription is now ACTIVE on sme_growth
    const cur = await userClient.req('GET', '/subscriptions/current');
    expect(cur.status).toBe(200);
    expect(cur.json.subscription.status).toBe('ACTIVE');
    expect(cur.json.subscription.plan.code).toBe('sme_growth');

    // Admin reconciliation overview shows Paid, Failed, and Expired intents & MRR includes $29
    const adminPay = await adminClient.req('GET', '/admin/payments/bakong/overview');
    expect(adminPay.status).toBe(200);
    expect(adminPay.json.summary.paid).toBeGreaterThanOrEqual(1);
    expect(adminPay.json.summary.failed).toBeGreaterThanOrEqual(2);
    expect(adminPay.json.summary.expired).toBeGreaterThanOrEqual(1);

    const adminSub = await adminClient.req('GET', '/admin/subscriptions/overview');
    expect(adminSub.status).toBe(200);
    expect(adminSub.json.metrics.mrrCents).toBeGreaterThanOrEqual(2900);
  });
});
