import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as XLSX from 'xlsx';
import pg from 'pg';

const API = process.env.API_URL ?? 'http://localhost:4000';
const DB = process.env.DATABASE_URL ?? 'postgresql://root:root@localhost:5440/sale_etl_db?schema=app';
const fixtures = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const expected = JSON.parse(readFileSync(join(fixtures, 'beverage_sales_expected.json'), 'utf8'));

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
  async req(method: string, path: string, body?: unknown, opts: { raw?: boolean; form?: FormData; headers?: Record<string, string> } = {}) {
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    const ck = this.cookieHeader();
    if (ck) headers.cookie = ck;
    if (method !== 'GET' && this.csrf) headers['x-csrf-token'] = this.csrf;
    if (this.companyId && !headers['x-company-id']) headers['x-company-id'] = this.companyId;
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
  get = (p: string, h?: Record<string, string>) => this.req('GET', p, undefined, { headers: h }) as Promise<{ status: number; body: any; headers: Headers }>;
  post = (p: string, b?: unknown, h?: Record<string, string>) => this.req('POST', p, b, { headers: h }) as Promise<{ status: number; body: any; headers: Headers }>;
  patch = (p: string, b?: unknown, h?: Record<string, string>) => this.req('PATCH', p, b, { headers: h }) as Promise<{ status: number; body: any; headers: Headers }>;
  del = (p: string, h?: Record<string, string>) => this.req('DELETE', p, undefined, { headers: h }) as Promise<{ status: number; body: any; headers: Headers }>;
}

async function waitForJob(client: Client, jobId: string, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const r = await client.get(`/etl/jobs/${jobId}`);
    if (r.status === 200 && ['SUCCEEDED', 'FAILED', 'CANCELLED'].includes(r.body.job.status)) return r.body.job;
    await new Promise((res) => setTimeout(res, 400));
  }
  throw new Error(`ETL job ${jobId} did not finish within ${timeoutMs}ms`);
}

/** Tiny valid 1x1 PNG buffer for logo upload tests. */
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

describe('Multi-company management & tenant isolation', () => {
  const owner = new Client();
  const memberUser = new Client();
  const viewerUser = new Client();
  const outsider = new Client();
  const admin = new Client();
  const stamp = Date.now();

  let companyAId = '';
  let companyBId = '';
  let companyADatasetId = '';
  let companyADashboardId = '';
  let companyBDatasetId = '';
  let companyBDashboardId = '';

  beforeAll(async () => {
    const r1 = await owner.post('/auth/register', { name: 'Multi Owner', email: `mc-owner-${stamp}@test.local`, password: 'Password1234', skipDefaultCompany: true });
    expect(r1.status).toBe(201);
    const r2 = await memberUser.post('/auth/register', { name: 'Team Member', email: `mc-member-${stamp}@test.local`, password: 'Password1234', skipDefaultCompany: true });
    expect(r2.status).toBe(201);
    const r3 = await viewerUser.post('/auth/register', { name: 'Team Viewer', email: `mc-viewer-${stamp}@test.local`, password: 'Password1234', skipDefaultCompany: true });
    expect(r3.status).toBe(201);
    const r4 = await outsider.post('/auth/register', { name: 'Outsider User', email: `mc-outsider-${stamp}@test.local`, password: 'Password1234' });
    expect(r4.status).toBe(201);
    const r5 = await admin.post('/auth/login', { email: process.env.SEED_ADMIN_EMAIL ?? 'admin@dataflow.local', password: process.env.SEED_ADMIN_PASSWORD ?? 'Admin#12345' });
    expect(r5.status).toBe(200);
  });

  it('creates two independent companies with idempotency protection', async () => {
    const idemKey = `idem-abc-${stamp}`;
    // Unique per run: the API's trial-abuse guard expires the trial for any reused registration/tax identity.
    const regNo = `REG-ABC-${stamp}`;
    const c1 = await owner.post('/companies', {
      name: `ABC Trading ${stamp}`,
      displayName: 'ABC Trading',
      industry: 'Trading & Distribution',
      companyType: 'Private Limited (LLC / Co., Ltd.)',
      registrationNumber: regNo,
      taxIdentifier: `TIN-ABC-${stamp}`,
      country: 'Cambodia',
      baseCurrency: 'USD',
      timezone: 'Asia/Phnom_Penh',
      idempotencyKey: idemKey,
    });
    expect(c1.status).toBe(201);
    companyAId = c1.body.company.id;
    expect(c1.body.myRole).toBe('OWNER');
    expect(c1.body.company.registrationNumber).toBe(regNo);

    // Retry with same idempotencyKey must NOT create a duplicate
    const retry = await owner.post('/companies', { name: `ABC Trading ${stamp}`, idempotencyKey: idemKey });
    expect(retry.status).toBe(200);
    expect(retry.body.deduplicated).toBe(true);
    expect(retry.body.company.id).toBe(companyAId);

    const c2 = await owner.post('/companies', {
      name: `XYZ Retail ${stamp}`,
      displayName: 'XYZ Retail',
      industry: 'Retail & E-Commerce',
      country: 'Cambodia',
      baseCurrency: 'KHR',
      timezone: 'Asia/Phnom_Penh',
    });
    expect(c2.status).toBe(201);
    companyBId = c2.body.company.id;

    const list = await owner.get('/companies');
    expect(list.status).toBe(200);
    expect(list.body.items.map((x: any) => x.id)).toEqual(expect.arrayContaining([companyAId, companyBId]));
  });

  it('updates company profile and validates logo upload', async () => {
    const up = await owner.patch(`/companies/${companyAId}`, { city: 'Phnom Penh', phone: '+855 23 111 222' });
    expect(up.status).toBe(200);
    expect(up.body.company.city).toBe('Phnom Penh');

    // Reject invalid file as logo
    const badForm = new FormData();
    badForm.append('logo', new Blob(['not an image'], { type: 'text/plain' }), 'bad.txt');
    const bad = await owner.req('POST', `/companies/${companyAId}/logo`, undefined, { form: badForm });
    expect((bad as any).status).toBe(415);

    // Accept valid PNG logo
    const goodForm = new FormData();
    goodForm.append('logo', new Blob([TINY_PNG], { type: 'image/png' }), 'logo.png');
    const good = (await owner.req('POST', `/companies/${companyAId}/logo`, undefined, { form: goodForm })) as { status: number; body: any };
    expect(good.status).toBe(200);
    expect(good.body.logoUrl).toContain(`/companies/${companyAId}/logo`);

    const logoRes = (await owner.req('GET', `/companies/${companyAId}/logo`, undefined, { raw: true })) as Response;
    expect(logoRes.status).toBe(200);
    expect(logoRes.headers.get('content-type')).toBe('image/png');
  });

  it('invites Member and Viewer via expiring tokens, masks sensitive fields, and enforces RBAC', async () => {
    const invM = await owner.post(`/companies/${companyAId}/invitations`, { email: `mc-member-${stamp}@test.local`, role: 'MEMBER' });
    expect(invM.status).toBe(201);
    expect(invM.body.token).toBeTruthy();

    // Preview invitation publicly
    const prev = await fetch(`${API}/api/v1/invitations/${invM.body.token}`).then((r) => r.json());
    expect(prev.invitation.status).toBe('VALID');
    expect(prev.invitation.role).toBe('MEMBER');

    // Outsider with wrong email cannot accept
    const wrong = await outsider.post(`/invitations/${invM.body.token}/accept`);
    expect(wrong.status).toBe(403);

    // Invited member accepts
    const accM = await memberUser.post(`/invitations/${invM.body.token}/accept`);
    expect(accM.status).toBe(200);
    expect(accM.body.companyId).toBe(companyAId);

    // Invite Viewer & accept
    const invV = await owner.post(`/companies/${companyAId}/invitations`, { email: `mc-viewer-${stamp}@test.local`, role: 'VIEWER' });
    expect(invV.status).toBe(201);
    const accV = await viewerUser.post(`/invitations/${invV.body.token}/accept`);
    expect(accV.status).toBe(200);

    // Members/Viewers see nothing until the admin assigns access: give both the BI & Dashboards module
    const roster = await owner.get(`/companies/${companyAId}/members`);
    expect(roster.status).toBe(200);
    for (const [email, level] of [[`mc-viewer-${stamp}@test.local`, 'READ'], [`mc-member-${stamp}@test.local`, 'WRITE']] as const) {
      const row = roster.body.members.find((m: { user: { email: string } }) => m.user.email === email);
      expect(row).toBeTruthy();
      const g = await owner.patch(`/companies/${companyAId}/members/${row.id}`, { modulePermissions: { modules: { bi_analytics: level } } });
      expect(g.status).toBe(200);
    }

    // The company profile page is for Owners/Admins only
    expect((await memberUser.get(`/companies/${companyAId}`)).status).toBe(403);
    expect((await viewerUser.get(`/companies/${companyAId}`)).status).toBe(403);
    // ...and the company switcher list still masks sensitive registration & tax fields for MEMBER
    const memberList = await memberUser.get('/companies');
    expect(memberList.status).toBe(200);
    const listedA = memberList.body.items.find((c: { id: string }) => c.id === companyAId);
    expect(listedA.registrationNumber ?? null).toBeNull();
    expect(listedA.taxIdentifier ?? null).toBeNull();

    // MEMBER cannot edit company profile or invite members
    expect((await memberUser.patch(`/companies/${companyAId}`, { city: 'Hacked' })).status).toBe(403);
    expect((await memberUser.post(`/companies/${companyAId}/invitations`, { email: 'x@y.com', role: 'VIEWER' })).status).toBe(403);

    // VIEWER cannot upload files
    viewerUser.companyId = companyAId;
    const f = new FormData();
    f.append('file', new Blob([readFileSync(join(fixtures, 'beverage_sales_sample.csv'))], { type: 'text/csv' }), 'viewer_denied.csv');
    const upDenied = (await viewerUser.req('POST', '/uploads', undefined, { form: f })) as { status: number };
    expect(upDenied.status).toBe(403);

    // Outsider cannot view Company A profile or members
    expect((await outsider.get(`/companies/${companyAId}`)).status).toBe(404);
    expect((await outsider.get(`/companies/${companyAId}/members`)).status).toBe(404);
  });

  it('isolates uploads, datasets, ETL, PostgreSQL rows, and dashboards across two companies for the same user', async () => {
    // 1. Upload & run ETL in Company A (beverage_sales_sample.xlsx -> sales_3nf)
    owner.companyId = companyAId;
    const formA = new FormData();
    formA.append('file', new Blob([readFileSync(join(fixtures, 'beverage_sales_sample.xlsx'))]), 'abc_sales.xlsx');
    const upA = (await owner.req('POST', '/uploads', undefined, { form: formA })) as { status: number; body: any };
    expect(upA.status).toBe(201);
    expect(upA.body.file.companyId).toBe(companyAId);

    const dsA = await owner.post('/datasets', { fileId: upA.body.file.id, sheetName: upA.body.file.sheets[0].name, name: 'ABC Sales Dataset' });
    expect(dsA.status).toBe(201);
    companyADatasetId = dsA.body.dataset.id;
    await owner.post(`/datasets/${companyADatasetId}/rules/accept-all`, { includeSensitive: true });
    const etlA = await owner.post(`/datasets/${companyADatasetId}/etl`, {});
    expect(etlA.status).toBe(202);
    const jobA = await waitForJob(owner, etlA.body.job.id);
    expect(jobA.status).toBe('SUCCEEDED');
    companyADashboardId = jobA.dashboardId;

    // 2. Switch to Company B and upload generic_inventory_sample.xlsx
    owner.companyId = companyBId;
    await owner.patch('/me/preferences', { lastCompanyId: companyBId });
    const formB = new FormData();
    formB.append('file', new Blob([readFileSync(join(fixtures, 'generic_inventory_sample.xlsx'))]), 'xyz_inventory.xlsx');
    const upB = (await owner.req('POST', '/uploads', undefined, { form: formB })) as { status: number; body: any };
    expect(upB.status).toBe(201);
    expect(upB.body.file.companyId).toBe(companyBId);

    const dsB = await owner.post('/datasets', { fileId: upB.body.file.id, sheetName: upB.body.file.sheets[0].name, name: 'XYZ Inventory Dataset' });
    expect(dsB.status).toBe(201);
    companyBDatasetId = dsB.body.dataset.id;
    await owner.post(`/datasets/${companyBDatasetId}/rules/accept-all`, { includeSensitive: true });
    const etlB = await owner.post(`/datasets/${companyBDatasetId}/etl`, {});
    expect(etlB.status).toBe(202);
    const jobB = await waitForJob(owner, etlB.body.job.id);
    expect(jobB.status).toBe('SUCCEEDED');
    companyBDashboardId = jobB.dashboardId;

    // 3. Verify Company B workspace lists ONLY Company B's datasets & dashboards
    const listB = await owner.get('/datasets');
    expect(listB.body.items.map((d: any) => d.id)).toEqual([companyBDatasetId]);
    const dashListB = await owner.get('/dashboards');
    expect(dashListB.body.items.map((d: any) => d.id)).toEqual([companyBDashboardId]);

    // Accessing Company A's dataset/dashboard while active company header is Company B returns 404
    expect((await owner.get(`/datasets/${companyADatasetId}`)).status).toBe(404);
    expect((await owner.get(`/dashboards/${companyADashboardId}`)).status).toBe(404);

    // 4. Switch back to Company A and verify ONLY Company A's datasets & dashboards appear
    owner.companyId = companyAId;
    const listA = await owner.get('/datasets');
    expect(listA.body.items.map((d: any) => d.id)).toEqual([companyADatasetId]);
    const dashListA = await owner.get('/dashboards');
    expect(dashListA.body.items.map((d: any) => d.id)).toEqual([companyADashboardId]);

    // Viewer in Company A CAN view & query Company A's dashboard, CANNOT view Company B's
    viewerUser.companyId = companyAId;
    const vq = await viewerUser.post(`/dashboards/${companyADashboardId}/query`, { filters: {} });
    expect(vq.status).toBe(200);
    expect(vq.body.widgets.kpi_revenue.data.values.total_sales).toBeCloseTo(expected.totalSales, 2);
    expect((await viewerUser.get(`/dashboards/${companyBDashboardId}`)).status).toBe(404);

    // Excel export uses Company A's display name ("ABC Trading")
    const xlsxRes = (await owner.req('GET', `/dashboards/${companyADashboardId}/export?format=xlsx`, undefined, { raw: true })) as Response;
    expect(xlsxRes.status).toBe(200);
    expect(xlsxRes.headers.get('content-disposition')).toContain('ABC_Trading');
    const wb = XLSX.read(Buffer.from(await xlsxRes.arrayBuffer()));
    expect(wb.SheetNames).toEqual(expect.arrayContaining(['Dashboard', 'Chart Data', 'Records', 'About']));

    // 5. Verify PostgreSQL business rows carry exact company_id
    const pool = new pg.Pool({ connectionString: DB });
    try {
      const sA = await pool.query(`SELECT COUNT(*)::int n FROM sales.sale WHERE company_id = $1::uuid AND dataset_id = $2::uuid`, [companyAId, companyADatasetId]);
      expect(sA.rows[0].n).toBe(expected.loadableRows);
      const sWrong = await pool.query(`SELECT COUNT(*)::int n FROM sales.sale WHERE company_id = $1::uuid AND dataset_id = $2::uuid`, [companyBId, companyADatasetId]);
      expect(sWrong.rows[0].n).toBe(0);
      const dsRowsB = await pool.query(`SELECT COUNT(*)::int n FROM ds.dataset_rows WHERE company_id = $1::uuid AND dataset_id = $2::uuid`, [companyBId, companyBDatasetId]);
      expect(dsRowsB.rows[0].n).toBeGreaterThan(0);
    } finally {
      await pool.end();
    }
  }, 90000);

  it('exposes real multi-company metrics in Admin Overview and supports soft-archive', async () => {
    const ov = await admin.get('/admin/overview');
    expect(ov.status).toBe(200);
    expect(ov.body.companies.total).toBeGreaterThanOrEqual(2);
    expect(ov.body.companies.active).toBeGreaterThanOrEqual(2);
    expect(Array.isArray(ov.body.companies.usage)).toBe(true);

    // Soft-archive Company B (Owner only)
    owner.companyId = companyBId;
    const del = await owner.del(`/companies/${companyBId}`);
    expect(del.status).toBe(204);

    // Archived company no longer appears in active list
    owner.companyId = companyAId;
    const listAfter = await owner.get('/companies');
    expect(listAfter.body.items.map((x: any) => x.id)).not.toContain(companyBId);
  });
});
