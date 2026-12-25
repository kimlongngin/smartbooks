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
    return { status: res.status, json, text };
  }
}

describe('Cambodia GDT Tax & Compliance Integration', () => {
  const userA = new Client();
  const userB = new Client();
  const suffix = randomUUID().slice(0, 6);
  let companyA = '';
  let returnId = '';

  beforeAll(async () => {
    const rA = await userA.req('POST', '/auth/register', { email: `tax-a-${suffix}@example.com`, password: 'Password123!', name: 'Tax Owner A' });
    expect(rA.status).toBe(201);
    userA.csrf = rA.json.csrfToken ?? userA.cookies.get('df_csrf') ?? '';
    const coA = await userA.req('POST', '/companies', { name: `Tax Co A ${suffix}` });
    expect(coA.status).toBe(201);
    companyA = coA.json.company?.id ?? coA.json.id;
    userA.companyId = companyA;

    const rB = await userB.req('POST', '/auth/register', { email: `tax-b-${suffix}@example.com`, password: 'Password123!', name: 'Tax Owner B' });
    expect(rB.status).toBe(201);
    userB.csrf = rB.json.csrfToken ?? userB.cookies.get('df_csrf') ?? '';
    const coB = await userB.req('POST', '/companies', { name: `Tax Co B ${suffix}` });
    expect(coB.status).toBe(201);
    userB.companyId = coB.json.company?.id ?? coB.json.id;
  });

  it('1. Serves verified official Cambodia GDT services (*.tax.gov.kh) and accurate API availability status', async () => {
    const r = await userA.req('GET', '/tax/directory');
    expect(r.status).toBe(200);
    expect(r.json.apiStatus.officialThirdPartyFilingApiAvailable).toBe(false);
    expect(r.json.apiStatus.officialWebsite).toBe('https://www.tax.gov.kh');
    expect(r.json.services.length).toBeGreaterThanOrEqual(6);
    for (const svc of r.json.services) {
      expect(svc.isOfficialGovernmentSite).toBe(true);
      expect(new URL(svc.url).hostname.endsWith('tax.gov.kh')).toBe(true);
    }
  });

  it('2. Flags missing TIN as blocking validation error, then calculates accurate Cambodia Monthly Tax once TIN is set', async () => {
    const missingTin = await userA.req('POST', '/tax/returns', {
      returnType: 'MONTHLY_TAX',
      periodKey: '2026-10',
      nbcExchangeRate: 4100,
      autoPullSources: false,
      grossSalesUsd: 10000,
      taxablePurchasesUsd: 4000,
      payrollExpenseUsd: 0,
      whtBaseUsd: 500,
    });
    expect(missingTin.status).toBe(201);
    expect(missingTin.json.taxReturn.status).toBe('DRAFT');
    expect(missingTin.json.taxReturn.validationIssues.some((i: any) => i.code === 'MISSING_TIN')).toBe(true);

    // Set company TIN and recalculate -> VALIDATED
    await prisma.company.update({ where: { id: companyA }, data: { taxIdentifier: 'K001-902600123' } });
    const valid = await userA.req('POST', '/tax/returns', {
      returnType: 'MONTHLY_TAX',
      periodKey: '2026-10',
      nbcExchangeRate: 4100,
      autoPullSources: false,
      grossSalesUsd: 10000,
      taxablePurchasesUsd: 4000,
      payrollExpenseUsd: 0,
      whtBaseUsd: 500,
    });
    expect(valid.status).toBe(200);
    const tr = valid.json.taxReturn;
    expect(tr.status).toBe('VALIDATED');
    expect(tr.outputVatUsd).toBe(1000);
    expect(tr.inputVatUsd).toBe(400);
    expect(tr.netVatPayableUsd).toBe(600);
    expect(tr.prepaymentToiUsd).toBe(100); // 1% of 10,000
    expect(tr.whtPayableUsd).toBe(50); // 10% of 500
    expect(tr.estimatedTotalTaxUsd).toBe(750);
    returnId = tr.id;
  });

  it('3. Enforces Accountant Review -> Open Official GDT (does NOT auto-mark filed) -> Record Official Confirmation -> Audit Log', async () => {
    const rev = await userA.req('POST', `/tax/returns/${returnId}/submit-review`);
    expect(rev.status).toBe(200);
    expect(rev.json.taxReturn.status).toBe('PENDING_REVIEW');

    const appr = await userA.req('POST', `/tax/returns/${returnId}/approve`, { reviewNotes: 'Checked invoices & VAT ledger' });
    expect(appr.status).toBe(200);
    expect(appr.json.taxReturn.status).toBe('APPROVED_FOR_FILING');

    // Opening official GDT portal records timestamp & audit log, MUST NOT mark return as FILED
    const opened = await userA.req('POST', `/tax/returns/${returnId}/open-gdt`, { serviceId: 'monthly-efiling' });
    expect(opened.status).toBe(200);
    expect(opened.json.taxReturn.status).toBe('APPROVED_FOR_FILING');
    expect(opened.json.taxReturn.gdtPortalOpenedAt).toBeTruthy();
    expect(opened.json.officialService.url).toBe('https://www.tax.gov.kh/en/e-service');

    // Authorized user records official GDT confirmation after filing on tax.gov.kh
    const confirmed = await userA.req('POST', `/tax/returns/${returnId}/confirm-filing`, {
      officialFilingRef: 'GDT-EF-202610-88991',
      paymentStatus: 'PAID',
      officialPaymentRef: 'GDT-EPAY-554433',
      officialPaidAmountKhr: 3075000,
    });
    expect(confirmed.status).toBe(200);
    expect(confirmed.json.taxReturn.status).toBe('PAID_CONFIRMED');
    expect(confirmed.json.taxReturn.officialFilingRef).toBe('GDT-EF-202610-88991');

    // Verify keying sheet CSV includes clear draft disclaimer and official confirmation ref
    const csv = await userA.req('GET', `/tax/returns/${returnId}/keying-sheet`);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('DRAFT ESTIMATE ONLY');
    expect(csv.text).toContain('GDT-EF-202610-88991');

    // Verify audit logs were written
    const audits = await prisma.auditLog.findMany({
      where: { companyId: companyA, entityId: returnId },
      select: { action: true },
    });
    const actions = audits.map((a) => a.action);
    expect(actions).toContain('tax.gdt_portal_opened');
    expect(actions).toContain('tax.filing_confirmed');
  });

  it('4. Enforces strict workspace isolation between companies', async () => {
    const leak = await userB.req('GET', `/tax/returns/${returnId}`);
    expect(leak.status).toBe(404);
    const leakConfirm = await userB.req('POST', `/tax/returns/${returnId}/confirm-filing`, { officialFilingRef: 'HACK-123' });
    expect(leakConfirm.status).toBe(404);
  });
});
