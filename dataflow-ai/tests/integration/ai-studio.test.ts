import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const fixtures = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');

const API = process.env.API_URL ?? 'http://localhost:4000';
const DB = process.env.DATABASE_URL ?? 'postgresql://root:root@localhost:5440/sale_etl_db?schema=app';

class Client {
  cookies = new Map<string, string>();
  csrf = '';
  companyId: string | null = null;

  private cookieHeader() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  private capture(res: Response) {
    const raw = (res.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
    for (const c of raw) {
      const [pair] = c.split(';');
      const idx = pair.indexOf('=');
      if (idx > 0) this.cookies.set(pair.slice(0, idx), pair.slice(idx + 1));
    }
    if (this.cookies.has('df_csrf')) this.csrf = decodeURIComponent(this.cookies.get('df_csrf')!);
  }
  async req(method: string, path: string, body?: unknown, opts: { raw?: boolean; form?: FormData } = {}) {
    const headers: Record<string, string> = {};
    const ck = this.cookieHeader();
    if (ck) headers.cookie = ck;
    if (method !== 'GET' && this.csrf) headers['x-csrf-token'] = this.csrf;
    if (this.companyId) headers['x-company-id'] = this.companyId;
    if (body !== undefined && !opts.form) headers['content-type'] = 'application/json';
    const res = await fetch(`${API}/api/v1${path}`, {
      method,
      headers,
      body: opts.form ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
    this.capture(res);
    if (opts.raw) return res;
    const text = await res.text();
    let json: any = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    return { status: res.status, body: json, headers: res.headers };
  }
  get = (p: string) => this.req('GET', p) as Promise<{ status: number; body: any; headers: Headers }>;
  post = (p: string, b?: unknown) => this.req('POST', p, b) as Promise<{ status: number; body: any; headers: Headers }>;
  del = (p: string) => this.req('DELETE', p) as Promise<{ status: number; body: any; headers: Headers }>;
}

describe('AI Schema & API Studio (Document Analysis → Schema Load → Download → Live REST API)', () => {
  const userA = new Client();
  const userB = new Client();
  const stamp = Date.now();
  let companyASlug = '';
  let companyBSlug = '';
  let blueprintId = '';
  let pgSchemaName = '';
  let tableName = '';
  let apiKeyId = '';
  let apiKeySecret = '';

  beforeAll(async () => {
    const rA = await userA.post('/auth/register', { name: 'Studio Owner', email: `studio-a-${stamp}@test.local`, password: 'Password1234' });
    expect(rA.status).toBe(201);
    const cA = await userA.get('/companies');
    userA.companyId = cA.body.items[0].id;
    companyASlug = cA.body.items[0].slug;

    const rB = await userB.post('/auth/register', { name: 'Other Company', email: `studio-b-${stamp}@test.local`, password: 'Password1234' });
    expect(rB.status).toBe(201);
    const cB = await userB.get('/companies');
    userB.companyId = cB.body.items[0].id;
    companyBSlug = cB.body.items[0].slug;
  });

  it('reports Gemini, Claude, and deterministic provider status without leaking keys', async () => {
    const st = await userA.get('/ai-studio/status');
    expect(st.status).toBe(200);
    expect(st.body.deterministic.configured).toBe(true);
    expect(typeof st.body.gemini.configured).toBe('boolean');
    expect(typeof st.body.claude.configured).toBe('boolean');
    expect(JSON.stringify(st.body)).not.toContain('apiKey');
  });

  it('analyzes an uploaded JSON document, generates DDL / Prisma / OpenAPI, and downloads all formats', async () => {
    const sampleDoc = [
      { sku: 'SKU-100', product_name: 'Arabica Coffee 1kg', unit_price: 18.5, stock_qty: 42, in_stock: true },
      { sku: 'SKU-200', product_name: 'Matcha Powder 500g', unit_price: 24.0, stock_qty: 15, in_stock: true },
    ];
    const form = new FormData();
    form.append('file', new Blob([JSON.stringify(sampleDoc)], { type: 'application/json' }), 'products_catalog.json');
    form.append('provider', 'deterministic');
    form.append('name', 'Products Catalog Schema');

    const res = (await userA.req('POST', '/ai-studio/analyze', undefined, { form })) as { status: number; body: any };
    expect(res.status).toBe(201);
    const bp = res.body.blueprint;
    blueprintId = bp.id;
    pgSchemaName = bp.pgSchemaName;
    tableName = bp.tablesJson[0].name;

    expect(bp.ddlSql).toContain(`CREATE SCHEMA IF NOT EXISTS "${pgSchemaName}"`);
    expect(bp.ddlSql).toContain(`CREATE TABLE IF NOT EXISTS "${pgSchemaName}"."${tableName}"`);
    expect(bp.prismaSchema).toContain('model ');
    expect(bp.openapiSpec.openapi).toBe('3.0.3');

    // Download SQL, Prisma, OpenAPI, JSON
    const sqlRes = (await userA.req('GET', `/ai-studio/blueprints/${blueprintId}/download?format=sql`, undefined, { raw: true })) as Response;
    expect(sqlRes.status).toBe(200);
    expect(await sqlRes.text()).toContain('CREATE TABLE');

    const prismaRes = (await userA.req('GET', `/ai-studio/blueprints/${blueprintId}/download?format=prisma`, undefined, { raw: true })) as Response;
    expect(prismaRes.status).toBe(200);
    expect(await prismaRes.text()).toContain('provider = "postgresql"');

    const oaRes = (await userA.req('GET', `/ai-studio/blueprints/${blueprintId}/download?format=openapi`, undefined, { raw: true })) as Response;
    expect(oaRes.status).toBe(200);
    const oaJson = await oaRes.json();
    expect(oaJson.paths[`/public/data/${companyASlug}/${tableName}`]).toBeTruthy();

    const jsonRes = (await userA.req('GET', `/ai-studio/blueprints/${blueprintId}/download?format=json`, undefined, { raw: true })) as Response;
    expect(jsonRes.status).toBe(200);
    expect((await jsonRes.json()).tables.length).toBeGreaterThan(0);
  });

  it('loads the generated schema and rows into the company isolated PostgreSQL schema', async () => {
    const loadRes = await userA.post(`/ai-studio/blueprints/${blueprintId}/load`);
    expect(loadRes.status).toBe(200);
    expect(loadRes.body.tablesCreated).toBeGreaterThanOrEqual(1);
    expect(loadRes.body.rowsLoaded).toBe(2);
    expect(loadRes.body.blueprint.status).toBe('LOADED');

    // Verify directly in PostgreSQL
    const pool = new pg.Pool({ connectionString: DB });
    try {
      const r = await pool.query(`SELECT COUNT(*)::int AS n FROM "${pgSchemaName}"."${tableName}"`);
      expect(r.rows[0].n).toBe(2);
    } finally {
      await pool.end();
    }
  });

  it('generates a scoped API key, serves live GET/POST REST APIs, enforces company isolation, and revokes cleanly', async () => {
    const kRes = await userA.post('/ai-studio/api-keys', { name: 'External App Key', scopes: ['read', 'write'] });
    expect(kRes.status).toBe(201);
    apiKeyId = kRes.body.apiKey.id;
    apiKeySecret = kRes.body.secret;
    expect(apiKeySecret).toMatch(/^df_live_/);

    // 1. Unauthenticated request rejected
    const noAuth = await fetch(`${API}/api/v1/public/data/${companyASlug}/${tableName}`);
    expect(noAuth.status).toBe(401);

    // 2. GET records with X-API-Key
    const listRes = await fetch(`${API}/api/v1/public/data/${companyASlug}/${tableName}`, {
      headers: { 'X-API-Key': apiKeySecret },
    });
    expect(listRes.status).toBe(200);
    const listJson = await listRes.json();
    expect(listJson.total).toBe(2);
    expect(listJson.items).toHaveLength(2);

    // 3. POST new record with Bearer token
    const postRes = await fetch(`${API}/api/v1/public/data/${companyASlug}/${tableName}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKeySecret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sku: 'SKU-300', product_name: 'Oolong Tea 250g', unit_price: 12.75, stock_qty: 80, in_stock: true }),
    });
    expect(postRes.status).toBe(201);
    const created = await postRes.json();
    expect(created.item.sku).toBe('SKU-300');

    // 4. Filter by column via query string
    const filteredRes = await fetch(`${API}/api/v1/public/data/${companyASlug}/${tableName}?sku=SKU-300`, {
      headers: { 'X-API-Key': apiKeySecret },
    });
    expect(filteredRes.status).toBe(200);
    expect((await filteredRes.json()).total).toBe(1);

    // 5. Company A's API key CANNOT access Company B's namespace
    const crossCompany = await fetch(`${API}/api/v1/public/data/${companyBSlug}/${tableName}`, {
      headers: { 'X-API-Key': apiKeySecret },
    });
    expect(crossCompany.status).toBe(403);

    // 6. Revoke API key -> subsequent calls return 401
    expect((await userA.del(`/ai-studio/api-keys/${apiKeyId}`)).status).toBe(204);
    const afterRevoke = await fetch(`${API}/api/v1/public/data/${companyASlug}/${tableName}`, {
      headers: { 'X-API-Key': apiKeySecret },
    });
    expect(afterRevoke.status).toBe(401);
  });

  it('analyzes an Excel workbook into 3NF (with transitive dimension hierarchies) + selective denormalized views/MVs and loads them into PostgreSQL', async () => {
    const form = new FormData();
    form.append('file', new Blob([readFileSync(join(fixtures, 'beverage_sales_sample.xlsx'))]), 'beverage_sales_3nf.xlsx');
    form.append('provider', 'deterministic');
    form.append('name', 'Beverage Sales 3NF + Denorm');

    const res = (await userA.req('POST', '/ai-studio/analyze', undefined, { form })) as { status: number; body: any };
    expect(res.status).toBe(201);
    const bp = res.body.blueprint;
    const dims = bp.tablesJson.filter((t: any) => t.layer === 'dimension');
    const facts = bp.tablesJson.filter((t: any) => t.layer === 'fact');
    const views = bp.insights.denormalizedViews ?? [];

    // Must extract multiple 3NF dimensions (e.g. region, state, city, retailer, beverage_brand) + 1 fact table
    expect(dims.length).toBeGreaterThanOrEqual(4);
    expect(facts.length).toBe(1);
    // Transitive dependency check: dim_state references dim_region, dim_city references dim_state
    const dimCity = dims.find((d: any) => d.name.includes('city'));
    const dimState = dims.find((d: any) => d.name.includes('state'));
    expect(dimCity?.columns.some((c: any) => c.references?.table?.includes('state'))).toBe(true);
    expect(dimState?.columns.some((c: any) => c.references?.table?.includes('region'))).toBe(true);
    // Selective denormalization: flattened detail VIEW + pre-aggregated MATERIALIZED_VIEW
    expect(views.some((v: any) => v.kind === 'VIEW')).toBe(true);
    expect(views.some((v: any) => v.kind === 'MATERIALIZED_VIEW')).toBe(true);
    expect(bp.ddlSql).toContain('CREATE OR REPLACE VIEW');
    expect(bp.ddlSql).toContain('CREATE MATERIALIZED VIEW');

    // Load into PostgreSQL: populates 3NF dimensions, fact rows with FKs, and refreshes MV
    const loadRes = await userA.post(`/ai-studio/blueprints/${bp.id}/load`);
    expect(loadRes.status).toBe(200);
    expect(loadRes.body.tablesCreated).toBe(bp.tablesJson.length);
    expect(loadRes.body.viewsCreated).toBe(views.length);
    expect(loadRes.body.rowsLoaded).toBeGreaterThan(100);

    // Query BOTH the denormalized VIEW and MATERIALIZED_VIEW via live REST API
    const kRes = await userA.post('/ai-studio/api-keys', { name: '3NF Reader Key', scopes: ['read', 'write'] });
    const secret = kRes.body.secret;
    const detailView = views.find((v: any) => v.kind === 'VIEW');
    const mv = views.find((v: any) => v.kind === 'MATERIALIZED_VIEW');

    const vRes = await fetch(`${API}/api/v1/public/data/${companyASlug}/${detailView.name}?page=1&pageSize=5`, {
      headers: { 'X-API-Key': secret },
    });
    expect(vRes.status).toBe(200);
    const vJson = await vRes.json();
    expect(vJson.total).toBeGreaterThan(100);
    expect(vJson.items[0]).toHaveProperty('region');

    const mvRes = await fetch(`${API}/api/v1/public/data/${companyASlug}/${mv.name}?page=1&pageSize=10`, {
      headers: { 'X-API-Key': secret },
    });
    expect(mvRes.status).toBe(200);
    const mvJson = await mvRes.json();
    expect(mvJson.total).toBeGreaterThan(0);
    expect(mvJson.items[0]).toHaveProperty('record_count');

    // Writing to a read-only denormalized view is rejected with 400
    const writeView = await fetch(`${API}/api/v1/public/data/${companyASlug}/${detailView.name}`, {
      method: 'POST',
      headers: { 'X-API-Key': secret, 'Content-Type': 'application/json' },
      body: JSON.stringify({ region: 'West' }),
    });
    expect(writeView.status).toBe(400);
  });

  it('lists all 8 SME dashboard templates and supports company-scoped custom template CRUD', async () => {
    const tpls = await userA.get('/dashboards/templates');
    expect(tpls.status).toBe(200);
    const keys = tpls.body.items.map((t: any) => t.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        'executive_sales',
        'sme_cashflow_finance',
        'sme_inventory_stock',
        'sme_retail_pos',
        'sme_crm_pipeline',
        'sme_hr_payroll',
        'sme_procurement_suppliers',
        'generic_overview',
      ]),
    );

    // User A creates a custom company template
    const created = await userA.post('/dashboards/templates', {
      name: 'My Branch KPI Report',
      category: 'Retail',
      description: 'Custom branch breakdown',
      maxKpis: 4,
      maxCategoryCharts: 2,
      includeTrend: true,
      includeQuality: false,
      includeTable: true,
      currencyMeasures: true,
      chartTypes: ['HBAR', 'DONUT'],
      preferredMeasures: ['sales', 'profit'],
      preferredDimensions: ['branch', 'category'],
    });
    expect(created.status).toBe(201);
    const customId = created.body.template.id;
    expect(created.body.template.isCustom).toBe(true);

    // User B (different company) must NOT see User A's private custom template
    const bList = await userB.get('/dashboards/templates');
    expect(bList.body.items.map((t: any) => t.id)).not.toContain(customId);

    // User A updates custom template -> publishes v2
    const updated = (await userA.req('PATCH', `/dashboards/templates/${customId}`, {
      name: 'My Branch KPI Report v2',
      category: 'Retail',
      maxKpis: 5,
      maxCategoryCharts: 3,
      includeTrend: true,
      includeQuality: true,
      includeTable: true,
      currencyMeasures: true,
      chartTypes: ['BAR', 'DONUT'],
      preferredMeasures: ['sales'],
      preferredDimensions: ['branch'],
    })) as { status: number; body: any };
    expect(updated.status).toBe(200);
    expect(updated.body.template.versions[0].version).toBe(2);

    // User A deletes custom template
    expect((await userA.del(`/dashboards/templates/${customId}`)).status).toBe(204);
  });
});
