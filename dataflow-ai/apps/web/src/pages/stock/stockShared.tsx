import type { ReactNode } from 'react';
import { cx, fmtInt } from '@/lib/format';
import { useActiveCompany } from '@/stores';

// ───────────────────────── API types (mirror apps/api/src/lib/{warehouseService,stockTransferService,stockReports}.ts) ─────────────────────────

export interface Branch {
  id: string;
  code: string;
  name: string;
  isHeadOffice?: boolean;
}

export interface Warehouse {
  id: string;
  code: string;
  name: string;
  type: 'MAIN' | 'STORE' | 'DAMAGED' | 'TRANSIT';
  address: string | null;
  isActive: boolean;
  branchId: string | null;
  branch: Branch | null;
  stats: { totalUnits: number; skuCount: number; valuation: number; outOfStockCount: number; lowStockCount: number; incomingUnits: number };
}

export type StockStatus = 'OUT_OF_STOCK' | 'LOW_STOCK' | 'HEALTHY' | 'OVERSTOCK';

export interface MatrixRow {
  productId: string;
  sku: string;
  name: string;
  unit: string;
  companyOnHand: number;
  cells: { warehouseId: string; onHand: number; minQty: number | null; maxQty: number | null; incoming: number; status: StockStatus }[];
}

export interface StockMatrix {
  warehouses: Pick<Warehouse, 'id' | 'code' | 'name' | 'type' | 'branch' | 'stats'>[];
  rows: MatrixRow[];
  truncated: boolean;
}

export type TransferStatus = 'DRAFT' | 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | 'IN_TRANSIT' | 'PARTIALLY_RECEIVED' | 'RECEIVED' | 'CANCELLED';

export interface TransferLine {
  id: string;
  productId: string;
  sku: string;
  productName: string;
  qtyRequested: number;
  qtyDispatched: number;
  qtyReceived: number;
  qtyShort: number;
  unitCost: number | null;
  notes: string | null;
}

export interface TransferEvent {
  id: string;
  action: string;
  fromStatus: string | null;
  toStatus: string;
  actorName: string | null;
  note: string | null;
  createdAt: string;
}

export interface WarehouseRef {
  id: string;
  code: string;
  name: string;
}

export interface TransferSummary {
  id: string;
  transferNumber: string;
  status: TransferStatus;
  fromWarehouse: WarehouseRef;
  toWarehouse: WarehouseRef;
  totalQty: number;
  totalValue: number;
  reason: string | null;
  requestedByName: string | null;
  requestedById: string | null;
  createdAt: string;
  submittedAt: string | null;
  dispatchedAt: string | null;
  receivedAt: string | null;
  _count?: { lines: number };
}

export interface Transfer extends TransferSummary {
  notes: string | null;
  requiresApproval: boolean;
  policyId: string | null;
  policy: { id: string; name: string; minTotalValue: number | null; minTotalQty: number | null; approverRoles: string[]; allowSelfApproval: boolean } | null;
  approvedByName: string | null;
  approvedAt: string | null;
  rejectedByName: string | null;
  rejectionReason: string | null;
  dispatchedByName: string | null;
  receivedByName: string | null;
  cancelledByName: string | null;
  cancelReason: string | null;
  lines: TransferLine[];
  events: TransferEvent[];
}

export interface TransferPolicy {
  id: string;
  name: string;
  isActive: boolean;
  priority: number;
  fromWarehouseId: string | null;
  toWarehouseId: string | null;
  fromWarehouse: { id: string; name: string } | null;
  toWarehouse: { id: string; name: string } | null;
  minTotalValue: number | null;
  minTotalQty: number | null;
  approverRoles: string[];
  allowSelfApproval: boolean;
}

export interface ReportColumn {
  key: string;
  label: string;
  type: 'text' | 'int' | 'money' | 'datetime' | 'date';
}
export type ReportRow = Record<string, string | number | null>;
export interface StockReport {
  type: string;
  title: string;
  filtersLabel: string;
  generatedAt: string;
  columns: ReportColumn[];
  rows: ReportRow[];
  totals: ReportRow | null;
  truncated: boolean;
}

export interface ProductLite {
  id: string;
  sku: string;
  shortCode?: string | null;
  name: string;
  unit: string;
  trackInventory: boolean;
  status: string;
  purchaseCost: number | null;
  stockQty: number;
}

// ───────────────────────── Shared helpers & UI bits ─────────────────────────

export function useCompanyRole() {
  const company = useActiveCompany();
  const role = company?.myRole ?? null;
  return { company, role, isManager: role === 'OWNER' || role === 'ADMIN', canWrite: role === 'OWNER' || role === 'ADMIN' || role === 'MEMBER' };
}

export const money = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const TRANSFER_STATUS_META: Record<TransferStatus, { en: string; km: string; cls: string; icon: string }> = {
  DRAFT: { en: 'Draft', km: 'សេចក្តីព្រាង', cls: 'bg-slate-100 text-slate-700', icon: 'edit_note' },
  PENDING_APPROVAL: { en: 'Pending approval', km: 'រង់ចាំការអនុម័ត', cls: 'bg-amber-100 text-amber-800', icon: 'hourglass_top' },
  APPROVED: { en: 'Approved', km: 'បានអនុម័ត', cls: 'bg-blue-100 text-blue-800', icon: 'task_alt' },
  REJECTED: { en: 'Rejected', km: 'បានបដិសេធ', cls: 'bg-rose-100 text-rose-800', icon: 'block' },
  IN_TRANSIT: { en: 'In transit', km: 'កំពុងដឹកជញ្ជូន', cls: 'bg-violet-100 text-violet-800', icon: 'local_shipping' },
  PARTIALLY_RECEIVED: { en: 'Partially received', km: 'ទទួលបានខ្លះ', cls: 'bg-teal-100 text-teal-800', icon: 'inventory' },
  RECEIVED: { en: 'Received', km: 'បានទទួល', cls: 'bg-emerald-100 text-emerald-800', icon: 'check_circle' },
  CANCELLED: { en: 'Cancelled', km: 'បានលុបចោល', cls: 'bg-slate-100 text-slate-500', icon: 'cancel' },
};

export function TransferStatusPill({ status, km }: { status: TransferStatus; km: boolean }) {
  const m = TRANSFER_STATUS_META[status];
  return <span className={cx('inline-flex items-center whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11px] font-bold', m.cls)}>{km ? m.km : m.en}</span>;
}

export const STOCK_STATUS_META: Record<StockStatus, { en: string; km: string; cls: string }> = {
  OUT_OF_STOCK: { en: 'Out of stock', km: 'អស់ស្តុក', cls: 'bg-rose-100 text-rose-700' },
  LOW_STOCK: { en: 'Low stock', km: 'ស្តុកទាប', cls: 'bg-amber-100 text-amber-800' },
  HEALTHY: { en: 'Healthy', km: 'ល្អ', cls: 'bg-emerald-100 text-emerald-700' },
  OVERSTOCK: { en: 'Overstock', km: 'ស្តុកលើស', cls: 'bg-sky-100 text-sky-800' },
};

export const WAREHOUSE_TYPE_LABEL: Record<Warehouse['type'], { en: string; km: string }> = {
  MAIN: { en: 'Main', km: 'ឃ្លាំងមេ' },
  STORE: { en: 'Store', km: 'ហាង' },
  DAMAGED: { en: 'Damaged goods', km: 'ទំនិញខូច' },
  TRANSIT: { en: 'In transit', km: 'កំពុងដឹក' },
};

export const cardCls = 'rounded-2xl border border-slate-200 bg-white';
export const fieldCls =
  'h-10 w-full rounded-xl border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-100 disabled:bg-slate-50';
export const btnPrimary =
  'inline-flex h-10 items-center gap-1.5 rounded-xl bg-blue-600 px-4 text-[13px] font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50';
export const btnSecondary =
  'inline-flex h-10 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 text-[13px] font-semibold text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50';
export const btnDanger =
  'inline-flex h-10 items-center gap-1.5 rounded-xl bg-rose-600 px-4 text-[13px] font-semibold text-white transition hover:bg-rose-700 disabled:cursor-not-allowed disabled:opacity-50';

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block text-[12px] font-semibold text-slate-600">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-slate-500">{hint}</span>}
    </label>
  );
}

export function StatTile({ icon, label, value, tone = 'text-slate-900', sub }: { icon: string; label: string; value: ReactNode; tone?: string; sub?: ReactNode }) {
  return (
    <div className={cx(cardCls, 'flex items-start gap-3 p-4')}>
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-slate-100 text-slate-600">
        <span className="material-symbols-outlined text-[20px]" aria-hidden>
          {icon}
        </span>
      </span>
      <div className="min-w-0">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">{label}</div>
        <div className={cx('mt-0.5 text-xl font-bold', tone)}>{value}</div>
        {sub && <div className="mt-0.5 text-[11px] text-slate-500">{sub}</div>}
      </div>
    </div>
  );
}

export const qty = (n: number) => fmtInt(n);

// ───────────────────────── Printing ─────────────────────────

const esc = (v: unknown) =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

export function formatCell(type: ReportColumn['type'], v: string | number | null | undefined): string {
  if (v === null || v === undefined || v === '') return '';
  if (type === 'money' && typeof v === 'number') return money(v);
  if (type === 'int' && typeof v === 'number') return fmtInt(v);
  if (type === 'datetime' && typeof v === 'string') return new Date(v).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  if (type === 'date' && typeof v === 'string') return new Date(v).toLocaleDateString();
  return String(v);
}

/**
 * Opens a clean, self-contained executive print view in a new window (no app chrome, no browser URL/header noise)
 * and opens the browser print dialog ("Save as PDF" ready).
 */
export function openPrintWindow(opts: { title: string; companyName: string; subtitle?: string; bodyHtml: string; landscape?: boolean }) {
  const w = window.open('', '_blank', 'noopener=no,width=1200,height=840');
  if (!w) return false;
  const printedAt = new Date().toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(opts.companyName)} — ${esc(opts.title)}</title>
<style>
  @page { size: A4 ${opts.landscape ? 'landscape' : 'portrait'}; margin: 0; }
  * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
  body {
    font-family: 'Inter', 'Kantumruy Pro', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
    color: #0f172a;
    background: #ffffff;
    font-size: 11px;
    line-height: 1.45;
    margin: 0;
    padding: 13mm 14mm;
  }
  .doc-header {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    padding-bottom: 12px;
    margin-bottom: 14px;
    border-bottom: 2.5px solid #1e3a8a;
  }
  .company { font-size: 18px; font-weight: 800; color: #0f172a; letter-spacing: -0.02em; }
  .doc-title { font-size: 13.5px; font-weight: 700; color: #1d4ed8; margin-top: 2px; }
  .doc-meta { text-align: right; font-size: 10.5px; color: #475569; }
  .doc-meta strong { color: #0f172a; }
  .kpi-row {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 10px;
    margin-bottom: 14px;
  }
  .kpi {
    border: 1px solid #e2e8f0;
    border-radius: 10px;
    padding: 9px 12px;
    background: #f8fafc;
  }
  .kpi.emerald { background: #ecfdf5; border-color: #a7f3d0; }
  .kpi.amber { background: #fffbeb; border-color: #fde68a; }
  .kpi.rose { background: #fff1f2; border-color: #fecdd3; }
  .kpi-label { font-size: 9.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; color: #64748b; }
  .kpi-val { font-size: 16px; font-weight: 800; color: #0f172a; margin-top: 2px; font-variant-numeric: tabular-nums; }
  .kpi.emerald .kpi-val { color: #047857; }
  .kpi.amber .kpi-val { color: #b45309; }
  .kpi.rose .kpi-val { color: #be123c; }
  .kpi-sub { font-size: 9.5px; color: #64748b; margin-top: 1px; }
  h2 { font-size: 12.5px; margin: 14px 0 6px; color: #0f172a; }
  .muted { color: #64748b; }
  table { width: 100%; border-collapse: separate; border-spacing: 0; border: 1px solid #cbd5e1; border-radius: 10px; overflow: hidden; }
  thead { display: table-header-group; }
  th {
    background: #0f172a;
    color: #ffffff;
    font-size: 9.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    padding: 8px 9px;
    text-align: left;
    white-space: nowrap;
  }
  td {
    border-bottom: 1px solid #e2e8f0;
    padding: 7px 9px;
    text-align: left;
    vertical-align: middle;
    color: #1e293b;
  }
  tbody tr:nth-child(even) { background: #f8fafc; }
  tbody tr:last-child td { border-bottom: none; }
  td.num, th.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  td.idx, th.idx { text-align: center; width: 32px; color: #64748b; }
  td.strong { font-weight: 700; color: #0f172a; }
  td.sku { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10px; color: #475569; }
  tfoot td {
    background: #eff6ff;
    font-weight: 800;
    color: #0f172a;
    border-top: 2px solid #1e3a8a;
    padding: 8px 9px;
  }
  .pill {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 9.5px;
    font-weight: 700;
    white-space: nowrap;
  }
  .pill-ok { background: #d1fae5; color: #065f46; }
  .pill-warn { background: #fef3c7; color: #92400e; }
  .pill-bad { background: #ffe4e6; color: #9f1239; }
  .pill-info { background: #dbeafe; color: #1e40af; }
  .grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 6px 24px; margin-bottom: 12px; padding: 10px 12px; border: 1px solid #e2e8f0; border-radius: 10px; background: #f8fafc; }
  .sign { display: grid; grid-template-columns: repeat(3, 1fr); gap: 36px; margin-top: 34px; page-break-inside: avoid; }
  .sign-box { text-align: center; }
  .sign-title { font-size: 10.5px; font-weight: 700; color: #334155; margin-bottom: 36px; }
  .sign-line { border-top: 1px solid #94a3b8; padding-top: 5px; font-size: 9.5px; color: #64748b; }
  .doc-footer {
    margin-top: 18px;
    padding-top: 8px;
    border-top: 1px solid #e2e8f0;
    display: flex;
    justify-content: space-between;
    font-size: 9.5px;
    color: #94a3b8;
  }
  tr { page-break-inside: avoid; }
</style></head><body>
<div class="doc-header">
  <div>
    <div class="company">${esc(opts.companyName)}</div>
    <div class="doc-title">${esc(opts.title)}</div>
  </div>
  <div class="doc-meta">
    ${opts.subtitle ? `<div><strong>Filter:</strong> ${esc(opts.subtitle)}</div>` : ''}
    <div><strong>Printed:</strong> ${esc(printedAt)}</div>
  </div>
</div>
${opts.bodyHtml}
<div class="doc-footer">
  <span>${esc(opts.companyName)} · AutoBooks ERP</span>
  <span>System-generated inventory report · ${esc(printedAt)}</span>
</div>
<script>window.onload = function () { window.focus(); setTimeout(function () { window.print(); }, 180); };</script>
</body></html>`);
  w.document.close();
  return true;
}

function statusPillHtml(val: unknown): string {
  const s = String(val ?? '').trim();
  if (!s) return '';
  const low = s.toLowerCase();
  const cls =
    low.includes('healthy') || low.includes('received') || low.includes('approved')
      ? 'pill-ok'
      : low.includes('low') || low.includes('pending') || low.includes('partial')
        ? 'pill-warn'
        : low.includes('out of stock') || low.includes('reject') || low.includes('cancel') || low.includes('damaged')
          ? 'pill-bad'
          : 'pill-info';
  return `<span class="pill ${cls}">${esc(s)}</span>`;
}

export function reportTableHtml(report: StockReport): string {
  const isNum = (c: ReportColumn) => c.type === 'int' || c.type === 'money';
  const isStatusCol = (c: ReportColumn) => c.key.toLowerCase().includes('status');
  const isSkuCol = (c: ReportColumn) => c.key.toLowerCase() === 'sku';
  const isProductCol = (c: ReportColumn) => c.key.toLowerCase().includes('product') || c.key.toLowerCase() === 'warehouse';

  // Compute executive KPI summary cards dynamically
  const totalRows = report.rows.length;
  const intTotalCol = report.columns.find((c) => c.type === 'int' && report.totals && report.totals[c.key] !== undefined);
  const moneyTotalCol = [...report.columns].reverse().find((c) => c.type === 'money' && report.totals && report.totals[c.key] !== undefined);
  const statusCol = report.columns.find(isStatusCol);
  const lowOrOutCount = statusCol
    ? report.rows.filter((r) => {
        const v = String(r[statusCol.key] ?? '').toLowerCase();
        return v.includes('low') || v.includes('out of stock');
      }).length
    : 0;

  const kpiCards = [
    `<div class="kpi"><div class="kpi-label">Total Records</div><div class="kpi-val">${totalRows.toLocaleString()}</div><div class="kpi-sub">Active report lines</div></div>`,
    intTotalCol
      ? `<div class="kpi"><div class="kpi-label">${esc(intTotalCol.label)}</div><div class="kpi-val">${esc(formatCell(intTotalCol.type, report.totals![intTotalCol.key]))}</div><div class="kpi-sub">Total quantity</div></div>`
      : `<div class="kpi"><div class="kpi-label">Report Columns</div><div class="kpi-val">${report.columns.length}</div><div class="kpi-sub">Structured fields</div></div>`,
    moneyTotalCol
      ? `<div class="kpi emerald"><div class="kpi-label">${esc(moneyTotalCol.label)}</div><div class="kpi-val">${esc(formatCell(moneyTotalCol.type, report.totals![moneyTotalCol.key]))}</div><div class="kpi-sub">Total valuation</div></div>`
      : `<div class="kpi emerald"><div class="kpi-label">Status</div><div class="kpi-val">Verified</div><div class="kpi-sub">Live inventory ledger</div></div>`,
    statusCol
      ? `<div class="kpi ${lowOrOutCount > 0 ? 'amber' : 'emerald'}"><div class="kpi-label">Stock Alerts</div><div class="kpi-val">${lowOrOutCount}</div><div class="kpi-sub">${lowOrOutCount > 0 ? 'Low / Out of stock' : 'All items healthy'}</div></div>`
      : `<div class="kpi"><div class="kpi-label">Generated</div><div class="kpi-val" style="font-size:12px;">${esc(new Date(report.generatedAt).toLocaleDateString())}</div><div class="kpi-sub">Audit snapshot</div></div>`,
  ].join('');

  const head = `<th class="idx">#</th>${report.columns.map((c) => `<th class="${isNum(c) ? 'num' : ''}">${esc(c.label)}</th>`).join('')}`;
  const body = report.rows
    .map(
      (r, idx) =>
        `<tr><td class="idx">${idx + 1}</td>${report.columns
          .map((c) => {
            if (isStatusCol(c)) return `<td>${statusPillHtml(r[c.key])}</td>`;
            const cls = isNum(c) ? 'num' : isSkuCol(c) ? 'sku' : isProductCol(c) ? 'strong' : '';
            return `<td class="${cls}">${esc(formatCell(c.type, r[c.key]))}</td>`;
          })
          .join('')}</tr>`,
    )
    .join('');

  const foot = report.totals
    ? `<tfoot><tr><td class="idx"></td>${report.columns
        .map((c, i) => `<td class="${isNum(c) ? 'num' : ''}">${i === 0 ? `Total (${totalRows})` : esc(formatCell(c.type, report.totals![c.key]))}</td>`)
        .join('')}</tr></tfoot>`
    : '';

  const signatures = `<div class="sign">
    <div class="sign-box"><div class="sign-title">រៀបចំដោយ (Prepared by)</div><div class="sign-line">ឈ្មោះ & កាលបរិច្ឆេទ / Name & Date</div></div>
    <div class="sign-box"><div class="sign-title">ត្រួតពិនិត្យដោយ (Checked by)</div><div class="sign-line">ឈ្មោះ & កាលបរិច្ឆេទ / Name & Date</div></div>
    <div class="sign-box"><div class="sign-title">អនុម័តដោយ (Approved by)</div><div class="sign-line">ឈ្មោះ & កាលបរិច្ឆេទ / Name & Date</div></div>
  </div>`;

  return `<div class="kpi-row">${kpiCards}</div>
  <table><thead><tr>${head}</tr></thead><tbody>${body || `<tr><td colspan="${report.columns.length + 1}" class="muted" style="text-align:center;padding:18px;">No rows</td></tr>`}</tbody>${foot}</table>
  ${signatures}`;
}

/** A transfer note to send with the goods: lines, quantities and signature boxes. */
export function transferNoteHtml(t: Transfer): string {
  const rows = t.lines
    .map(
      (l, i) =>
        `<tr><td>${i + 1}</td><td>${esc(l.sku)}</td><td>${esc(l.productName)}</td><td class="num">${l.qtyRequested}</td><td class="num">${l.qtyDispatched || ''}</td><td class="num">${l.qtyReceived || ''}</td><td class="num">${l.qtyShort || ''}</td><td></td></tr>`,
    )
    .join('');
  const sum = (k: 'qtyRequested' | 'qtyDispatched' | 'qtyReceived' | 'qtyShort') => t.lines.reduce((s, l) => s + l[k], 0);
  return `<div class="grid">
  <div><b>Transfer #:</b> ${esc(t.transferNumber)}</div><div><b>Status:</b> ${esc(TRANSFER_STATUS_META[t.status].en)}</div>
  <div><b>From:</b> ${esc(t.fromWarehouse.name)} (${esc(t.fromWarehouse.code)})</div><div><b>To:</b> ${esc(t.toWarehouse.name)} (${esc(t.toWarehouse.code)})</div>
  <div><b>Requested by:</b> ${esc(t.requestedByName)} · ${esc(new Date(t.createdAt).toLocaleString())}</div><div><b>Approved by:</b> ${esc(t.approvedByName ?? '—')}</div>
  <div><b>Dispatched:</b> ${t.dispatchedAt ? esc(`${t.dispatchedByName ?? ''} · ${new Date(t.dispatchedAt).toLocaleString()}`) : '—'}</div><div><b>Reason:</b> ${esc(t.reason ?? '—')}</div>
</div>
<table><thead><tr><th>#</th><th>SKU</th><th>Product</th><th class="num">Requested</th><th class="num">Dispatched</th><th class="num">Received</th><th class="num">Short</th><th>Checked</th></tr></thead>
<tbody>${rows}</tbody>
<tfoot><tr><td></td><td></td><td>Total</td><td class="num">${sum('qtyRequested')}</td><td class="num">${sum('qtyDispatched') || ''}</td><td class="num">${sum('qtyReceived') || ''}</td><td class="num">${sum('qtyShort') || ''}</td><td></td></tr></tfoot></table>
${t.notes ? `<h2>Notes</h2><div>${esc(t.notes)}</div>` : ''}
<div class="sign"><div>Dispatched by (${esc(t.fromWarehouse.name)})</div><div>Delivered by</div><div>Received by (${esc(t.toWarehouse.name)})</div></div>`;
}
