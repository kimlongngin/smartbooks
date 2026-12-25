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

  async login(email: string, password: string) {
    const r = await this.req('POST', '/auth/login', { email, password });
    expect(r.status).toBe(200);
    this.csrf = r.json.csrfToken ?? this.cookies.get('df_csrf') ?? '';
    return r.json;
  }
}

describe('Nexora Smart Forms — Builder, Validation, Approvals, ETL, Analytics, Isolation & Quotas', () => {
  const ownerA = new Client();
  const ownerB = new Client();
  const admin = new Client();
  const suffix = randomUUID().slice(0, 6);
  let companyA = '';
  let companyB = '';
  let salesFormId = '';
  let pendingSubId = '';

  beforeAll(async () => {
    const regA = await ownerA.req('POST', '/auth/register', { email: `sf-a-${suffix}@example.com`, password: 'Password123!', name: 'Owner A' });
    expect(regA.status).toBe(201);
    ownerA.csrf = regA.json.csrfToken ?? ownerA.cookies.get('df_csrf') ?? '';
    const coA = await ownerA.req('POST', '/companies', { name: `SmartForm Co A ${suffix}` });
    expect(coA.status).toBe(201);
    companyA = coA.json.company?.id ?? coA.json.id;
    ownerA.companyId = companyA;

    const regB = await ownerB.req('POST', '/auth/register', { email: `sf-b-${suffix}@example.com`, password: 'Password123!', name: 'Owner B' });
    expect(regB.status).toBe(201);
    ownerB.csrf = regB.json.csrfToken ?? ownerB.cookies.get('df_csrf') ?? '';
    const coB = await ownerB.req('POST', '/companies', { name: `SmartForm Co B ${suffix}` });
    expect(coB.status).toBe(201);
    companyB = coB.json.company?.id ?? coB.json.id;
    ownerB.companyId = companyB;

    await admin.login('admin@dataflow.local', 'Admin#12345');
  });

  it('1. AI Form Assistant suggests Daily Sales fields, calculated formula, approval & charts (requires review)', async () => {
    const r = await ownerA.req('POST', '/forms/ai-generate', {
      prompt: 'Create a daily sales form with date, customer, product, quantity, unit price, discount, and payment method.',
    });
    expect(r.status).toBe(200);
    expect(r.json.requiresUserReview).toBe(true);
    expect(r.json.draft.fields.length).toBeGreaterThanOrEqual(7);
    expect(r.json.draft.reportingSpec.kpis.length).toBeGreaterThanOrEqual(2);
  });

  it('2. Creates form with conditional logic, unique/regex/cross-field rules, and publishes immutable v1', async () => {
    const created = await ownerA.req('POST', '/forms', {
      name: `Daily Sales ${suffix}`,
      nameKm: 'កំណត់ត្រាលក់ប្រចាំថ្ងៃ',
      category: 'Sales',
      settings: { approvalRequired: true, allowDrafts: true, reportingEnabled: true },
      approvalSteps: [{ stepOrder: 1, name: 'Supervisor Review', approverRole: 'REVIEWER' }],
      fields: [
        { fieldKey: 'invoice_code', label: 'Invoice Code', fieldType: 'TEXT', position: 0, required: true, validation: { regex: '^INV-[0-9]{3}$', unique: true } },
        { fieldKey: 'sale_date', label: 'Sale Date', fieldType: 'DATE', position: 1, required: true },
        { fieldKey: 'product', label: 'Product', fieldType: 'DROPDOWN', position: 2, required: true, isDimension: true, options: [{ value: 'Coffee', label: 'Coffee' }, { value: 'Tea', label: 'Tea' }] },
        { fieldKey: 'quantity', label: 'Quantity', fieldType: 'INTEGER', position: 3, required: true, isMeasure: true, validation: { min: 1, max: 500 } },
        { fieldKey: 'unit_price', label: 'Unit Price', fieldType: 'CURRENCY_USD', position: 4, required: true, isMeasure: true, validation: { min: 0.5 } },
        { fieldKey: 'discount', label: 'Discount', fieldType: 'CURRENCY_USD', position: 5, defaultValue: 0, isMeasure: true, validation: { min: 0 } },
        { fieldKey: 'discount_reason', label: 'Discount Reason', fieldType: 'TEXT', position: 6, conditionalLogic: { showIf: [{ fieldKey: 'discount', operator: 'gt', value: 0 }], requiredIf: [{ fieldKey: 'discount', operator: 'gt', value: 0 }] } },
        { fieldKey: 'total_sales', label: 'Total Sales', fieldType: 'CALCULATED', position: 7, calculationFormula: 'quantity * unit_price - discount', isMeasure: true },
      ],
      rules: [
        { id: 'r1', name: 'Non-negative Total', leftField: 'total_sales', operator: 'gte', rightValue: 0, message: 'Total sales cannot be negative' },
      ],
    });
    expect(created.status).toBe(201);
    salesFormId = created.json.form.id;

    const pub = await ownerA.req('POST', `/forms/${salesFormId}/publish`, { changelog: 'Initial v1' });
    expect(pub.status).toBe(200);
    expect(pub.json.version.version).toBe(1);
    expect(pub.json.mapping.kpis.length).toBeGreaterThanOrEqual(2);
  });

  it('3. Enforces backend validations: regex, numeric bounds, conditional required, cross-field rule & safe calculation', async () => {
    // Bad regex, negative total via huge discount, missing conditional discount_reason
    const bad = await ownerA.req('POST', `/forms/${salesFormId}/submissions`, {
      values: { invoice_code: 'BAD', sale_date: '2026-11-20', product: 'Coffee', quantity: 2, unit_price: 5, discount: 20 },
      isDraft: false,
    });
    expect(bad.status).toBe(422);
    const keys = (bad.json.validationErrors as { fieldKey: string }[]).map((e) => e.fieldKey);
    expect(keys).toContain('invoice_code');
    expect(keys).toContain('discount_reason');
    expect(keys).toContain('total_sales');

    // Valid submission -> enters PENDING_APPROVAL with computed total_sales = 10 * 5 - 5 = 45
    const ok = await ownerA.req('POST', `/forms/${salesFormId}/submissions`, {
      values: { invoice_code: 'INV-001', sale_date: '2026-11-20', product: 'Coffee', quantity: 10, unit_price: 5, discount: 5, discount_reason: 'VIP' },
      isDraft: false,
    });
    expect(ok.status).toBe(201);
    expect(ok.json.submission.status).toBe('PENDING_APPROVAL');
    expect(ok.json.submission.computedValues.total_sales).toBe(45);
    pendingSubId = ok.json.submission.id;

    // Duplicate unique invoice_code rejected
    const dup = await ownerA.req('POST', `/forms/${salesFormId}/submissions`, {
      values: { invoice_code: 'INV-001', sale_date: '2026-11-21', product: 'Tea', quantity: 2, unit_price: 4, discount: 0 },
      isDraft: false,
    });
    expect(dup.status).toBe(422);
    expect(dup.json.validationErrors[0].fieldKey).toBe('invoice_code');
  });

  it('4. Approval workflow triggers idempotent ETL sync and populates live PostgreSQL Dashboard Analytics', async () => {
    // Before approval: 0 analytical rows
    const pre = await ownerA.req('GET', `/forms/${salesFormId}/analytics`);
    expect(pre.status).toBe(200);
    expect(pre.json.rowCount).toBe(0);

    // Approve submission
    const appr = await ownerA.req('POST', `/forms/${salesFormId}/submissions/${pendingSubId}/review`, {
      action: 'APPROVE',
      comment: 'Verified receipt',
    });
    expect(appr.status).toBe(200);
    expect(appr.json.submission.status).toBe('APPROVED');
    expect(appr.json.etl.synced).toBe(true);

    // Second manual ETL sync is idempotent (rowCount remains 1, never double-counted)
    await ownerA.req('POST', `/forms/${salesFormId}/analytics/sync`);
    const post = await ownerA.req('GET', `/forms/${salesFormId}/analytics`);
    expect(post.status).toBe(200);
    expect(post.json.rowCount).toBe(1);
    const totalSalesKpi = post.json.kpis.find((k: any) => k.measureKey === 'total_sales' && k.agg === 'sum');
    expect(totalSalesKpi.value).toBe(45);

    // CSV export succeeds
    const csv = await ownerA.req('GET', `/forms/${salesFormId}/submissions/export`);
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('INV-001');
  });

  it('5. Enforces workspace isolation, subscription maxForms quota, and Admin privacy governance', async () => {
    // Workspace B cannot view Company A's form or analytics
    const leakForm = await ownerB.req('GET', `/forms/${salesFormId}`);
    expect(leakForm.status).toBe(404);
    const leakAnalytics = await ownerB.req('GET', `/forms/${salesFormId}/analytics`);
    expect(leakAnalytics.status).toBe(404);

    // Enforce maxForms quota on Company B by setting customEntitlements { maxForms: 1 }
    await prisma.workspaceSubscription.update({
      where: { companyId: companyB },
      data: { customEntitlements: { maxForms: 1 } },
    });
    const f1 = await ownerB.req('POST', '/forms', { name: 'B Form 1' });
    expect(f1.status).toBe(201);
    const f2 = await ownerB.req('POST', '/forms', { name: 'B Form 2' });
    expect(f2.status).toBe(402);

    // Platform Admin governance sees aggregate counts ONLY (no private INV-001 payload)
    const gov = await admin.req('GET', '/admin/forms/overview');
    expect(gov.status).toBe(200);
    expect(gov.json.governance.totalForms).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(gov.json)).not.toContain('INV-001');
  });
});
