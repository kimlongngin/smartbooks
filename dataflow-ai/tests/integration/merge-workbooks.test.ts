import { describe, it, expect, beforeAll } from 'vitest';
import * as XLSX from 'xlsx';

const API = process.env.API_URL ?? 'http://localhost:4000';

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
}

function makeWorkbookBuffer(sheets: Record<string, unknown[][]>): Buffer {
  const wb = XLSX.utils.book_new();
  for (const [name, aoa] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), name);
  }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

describe('Multi-Excel & Multi-Sheet Merge', () => {
  const userA = new Client();
  const userB = new Client();
  const stamp = Date.now();
  let multiSheetFileId = '';
  let secondExcelFileId = '';
  let joinCostFileId = '';

  beforeAll(async () => {
    expect((await userA.post('/auth/register', { name: 'Merge Owner', email: `merge-a-${stamp}@test.local`, password: 'Password1234' })).status).toBe(201);
    userA.companyId = (await userA.get('/companies')).body.items[0].id;
    expect((await userB.post('/auth/register', { name: 'Other Merge User', email: `merge-b-${stamp}@test.local`, password: 'Password1234' })).status).toBe(201);
    userB.companyId = (await userB.get('/companies')).body.items[0].id;

    // 1. Multi-sheet Excel workbook (Jan + Feb)
    const wb1 = makeWorkbookBuffer({
      Jan: [
        ['sku', 'branch', 'sales'],
        ['SKU-1', 'Phnom Penh', 100],
        ['SKU-2', 'Siem Reap', 200],
      ],
      Feb: [
        ['sku', 'branch', 'sales', 'promo'],
        ['SKU-1', 'Phnom Penh', 100, 'NONE'],
        ['SKU-3', 'Battambang', 350, 'NEWYEAR'],
      ],
    });
    const f1 = new FormData();
    f1.append('file', new Blob([wb1]), 'q1_multi_sheet.xlsx');
    const up1 = (await userA.req('POST', '/uploads', undefined, { form: f1 })) as { status: number; body: any };
    expect(up1.status).toBe(201);
    multiSheetFileId = up1.body.file.id;

    // 2. Second Excel workbook (Mar)
    const wb2 = makeWorkbookBuffer({
      Mar: [
        ['sku', 'branch', 'sales'],
        ['SKU-4', 'Kampot', 420],
      ],
    });
    const f2 = new FormData();
    f2.append('file', new Blob([wb2]), 'mar_sales.xlsx');
    const up2 = (await userA.req('POST', '/uploads', undefined, { form: f2 })) as { status: number; body: any };
    expect(up2.status).toBe(201);
    secondExcelFileId = up2.body.file.id;

    // 3. Supplier cost sheet for horizontal JOIN by SKU
    const wb3 = makeWorkbookBuffer({
      Costs: [
        ['sku', 'unit_cost', 'supplier'],
        ['SKU-1', 60, 'Angkor Supply'],
        ['SKU-2', 110, 'Mekong Trading'],
        ['SKU-3', 200, 'Tonle Goods'],
      ],
    });
    const f3 = new FormData();
    f3.append('file', new Blob([wb3]), 'sku_costs.xlsx');
    const up3 = (await userA.req('POST', '/uploads', undefined, { form: f3 })) as { status: number; body: any };
    expect(up3.status).toBe(201);
    joinCostFileId = up3.body.file.id;
  });

  it('merges multiple sheets across multiple Excel workbooks (append union), creates a profiled dataset, and downloads .xlsx', async () => {
    const res = await userA.post('/uploads/merge', {
      name: 'Q1 All Branches',
      mode: 'append',
      columnStrategy: 'union',
      includeSourceColumns: true,
      deduplicate: false,
      createDataset: true,
      sources: [
        { fileId: multiSheetFileId, sheetName: 'Jan' },
        { fileId: multiSheetFileId, sheetName: 'Feb' },
        { fileId: secondExcelFileId, sheetName: 'Mar' },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.stats.sourceCount).toBe(3);
    expect(res.body.stats.outputRows).toBe(5);
    expect(res.body.headers).toEqual(expect.arrayContaining(['sku', 'branch', 'sales', 'promo', '_source_file', '_source_sheet']));
    expect(res.body.dataset?.status).toBe('PROFILED');
    expect(res.body.dataset?.rowCount).toBe(5);

    // Download the merged .xlsx and verify contents
    const dl = (await userA.req('GET', `/uploads/${res.body.file.id}/download`, undefined, { raw: true })) as Response;
    expect(dl.status).toBe(200);
    const wb = XLSX.read(Buffer.from(await dl.arrayBuffer()));
    expect(wb.SheetNames).toEqual(['Merged']);
    const rows = XLSX.utils.sheet_to_json(wb.Sheets.Merged);
    expect(rows).toHaveLength(5);
  });

  it('joins two Excel workbooks horizontally by a shared key column (LEFT JOIN)', async () => {
    const res = await userA.post('/uploads/merge', {
      name: 'Jan Sales With Costs',
      mode: 'join',
      joinType: 'left',
      joinKey: 'sku',
      createDataset: true,
      sources: [
        { fileId: multiSheetFileId, sheetName: 'Jan' },
        { fileId: joinCostFileId, sheetName: 'Costs' },
      ],
    });
    expect(res.status).toBe(201);
    expect(res.body.stats.outputRows).toBe(2);
    expect(res.body.headers).toEqual(['sku', 'branch', 'sales', 'unit_cost', 'supplier']);
    expect(res.body.previewRows[0]).toEqual(['SKU-1', 'Phnom Penh', 100, 60, 'Angkor Supply']);
  });

  it('blocks cross-company merge attempts with 404', async () => {
    const denied = await userB.post('/uploads/merge', {
      name: 'Cross Company Attempt',
      mode: 'append',
      sources: [
        { fileId: multiSheetFileId, sheetName: 'Jan' },
        { fileId: secondExcelFileId, sheetName: 'Mar' },
      ],
    });
    expect(denied.status).toBe(404);
  });
});
