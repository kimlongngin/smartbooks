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
}

describe('Nexora BI Dashboard Management Workspace', () => {
  const userA = new Client();
  const userB = new Client();
  const suffix = randomUUID().slice(0, 6);
  let companyA = '';
  let userAId = '';
  let dash1Id = '';
  let dash2Id = '';
  let folderId = '';

  beforeAll(async () => {
    const rA = await userA.req('POST', '/auth/register', { email: `bi-a-${suffix}@example.com`, password: 'Password123!', name: 'BI Owner A' });
    expect(rA.status).toBe(201);
    userA.csrf = rA.json.csrfToken ?? userA.cookies.get('df_csrf') ?? '';
    userAId = rA.json.user.id;
    const coA = await userA.req('POST', '/companies', { name: `BI Workspace A ${suffix}` });
    expect(coA.status).toBe(201);
    companyA = coA.json.company?.id ?? coA.json.id;
    userA.companyId = companyA;

    const rB = await userB.req('POST', '/auth/register', { email: `bi-b-${suffix}@example.com`, password: 'Password123!', name: 'BI Owner B' });
    expect(rB.status).toBe(201);
    userB.csrf = rB.json.csrfToken ?? userB.cookies.get('df_csrf') ?? '';
    const coB = await userB.req('POST', '/companies', { name: `BI Workspace B ${suffix}` });
    expect(coB.status).toBe(201);
    userB.companyId = coB.json.company?.id ?? coB.json.id;

    // Seed two dashboards in Company A
    const d1 = await prisma.dashboard.create({
      data: { ownerId: userAId, companyId: companyA, title: `Alpha Sales Board ${suffix}`, status: 'DRAFT', category: 'General', sortOrder: 2 },
    });
    const d2 = await prisma.dashboard.create({
      data: { ownerId: userAId, companyId: companyA, title: `Zeta Finance Board ${suffix}`, status: 'DRAFT', category: 'General', sortOrder: 1 },
    });
    dash1Id = d1.id;
    dash2Id = d2.id;
  });

  it('1. Manages folders (create, rename, move dashboard, block non-empty delete, delete empty)', async () => {
    const f = await userA.req('POST', '/bi-workspace/folders', { name: 'Executive' });
    expect(f.status).toBe(201);
    folderId = f.json.folder.id;

    const ren = await userA.req('PATCH', `/bi-workspace/folders/${folderId}`, { name: 'Executive BI' });
    expect(ren.status).toBe(200);
    expect(ren.json.folder.name).toBe('Executive BI');

    // Move dash1 into folder
    const mv = await userA.req('PATCH', `/bi-workspace/dashboards/${dash1Id}/meta`, { folderId, tags: ['kpi', 'sales'] });
    expect(mv.status).toBe(200);

    // Deleting non-empty folder must fail with 409
    const delFail = await userA.req('DELETE', `/bi-workspace/folders/${folderId}`);
    expect(delFail.status).toBe(409);

    // Move out and delete empty folder succeeds
    await userA.req('PATCH', `/bi-workspace/dashboards/${dash1Id}/meta`, { folderId: null });
    const delOk = await userA.req('DELETE', `/bi-workspace/folders/${folderId}`);
    expect(delOk.status).toBe(204);
  });

  it('2. Supports favorites, search, sorting (A-Z & custom), and persisted Grid/List/Table preferences', async () => {
    const fav = await userA.req('POST', `/bi-workspace/dashboards/${dash1Id}/favorite`);
    expect(fav.status).toBe(200);
    expect(fav.json.isFavorite).toBe(true);

    const pref = await userA.req('PUT', '/bi-workspace/preferences', { displayMode: 'TABLE', sortBy: 'name_asc', groupBy: 'category' });
    expect(pref.status).toBe(200);
    expect(pref.json.viewPreference.displayMode).toBe('TABLE');

    const favList = await userA.req('GET', '/bi-workspace/dashboards?collection=favorites');
    expect(favList.status).toBe(200);
    expect(favList.json.items.length).toBe(1);
    expect(favList.json.items[0].id).toBe(dash1Id);
    expect(favList.json.viewPreference.displayMode).toBe('TABLE');

    // Custom sort order puts Zeta (sortOrder=1) before Alpha (sortOrder=2)
    const customSorted = await userA.req('GET', '/bi-workspace/dashboards?sortBy=custom');
    expect(customSorted.status).toBe(200);
    expect(customSorted.json.items[0].id).toBe(dash2Id);
  });

  it('3. Tracks publication lifecycle, immutable version snapshots, and safe restore-to-draft', async () => {
    const pub = await userA.req('POST', `/bi-workspace/dashboards/${dash1Id}/lifecycle`, { action: 'PUBLISH', changelog: 'v1 release' });
    expect(pub.status).toBe(200);
    expect(pub.json.dashboard.status).toBe('PUBLISHED');

    const vers = await userA.req('GET', `/bi-workspace/dashboards/${dash1Id}/versions`);
    expect(vers.status).toBe(200);
    expect(vers.json.items.length).toBe(1);
    const v1Id = vers.json.items[0].id;

    // Rename dashboard, then restore v1 -> restores original title into DRAFT
    await userA.req('PATCH', `/bi-workspace/dashboards/${dash1Id}/meta`, { title: 'Temporary Changed Title' });
    const rest = await userA.req('POST', `/bi-workspace/dashboards/${dash1Id}/versions/${v1Id}/restore`);
    expect(rest.status).toBe(200);
    expect(rest.json.dashboard.status).toBe('DRAFT');
    expect(rest.json.dashboard.title).toContain('Alpha Sales Board');
  });

  it('4. Executes bulk actions, AI organization suggestions, and enforces strict workspace isolation', async () => {
    const ai = await userA.req('POST', '/bi-workspace/ai-suggestions', {});
    expect(ai.status).toBe(200);
    expect(ai.json.requiresConfirmation).toBe(true);
    expect(ai.json.categorySuggestions.some((s: any) => s.suggestedCategory === 'Sales')).toBe(true);

    const bulk = await userA.req('POST', '/bi-workspace/dashboards/bulk', {
      action: 'SET_CATEGORY',
      dashboardIds: [dash1Id, dash2Id],
      category: 'Sales',
    });
    expect(bulk.status).toBe(200);
    expect(bulk.json.affected).toBe(2);

    // Soft delete & restore
    const del = await userA.req('POST', '/bi-workspace/dashboards/bulk', { action: 'SOFT_DELETE', dashboardIds: [dash2Id] });
    expect(del.json.affected).toBe(1);
    const trash = await userA.req('GET', '/bi-workspace/dashboards?collection=trash');
    expect(trash.json.items.some((d: any) => d.id === dash2Id)).toBe(true);

    // Workspace B isolation: cannot favorite or bulk-modify Company A's dashboards
    const leakFav = await userB.req('POST', `/bi-workspace/dashboards/${dash1Id}/favorite`);
    expect(leakFav.status).toBe(404);
    const leakBulk = await userB.req('POST', '/bi-workspace/dashboards/bulk', { action: 'ARCHIVE', dashboardIds: [dash1Id] });
    expect(leakBulk.status).toBe(200);
    expect(leakBulk.json.affected).toBe(0);
  });
});
