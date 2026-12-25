import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, authHeaders, ApiError } from '@/lib/api';
import { useI18n } from '@/lib/i18n';

/**
 * Dine-in tables: add tables, print their QR cards, and run each table's bill (rounds the customer ordered by
 * scanning, serving, and closing the bill when they pay). Tables live on the server; each QR carries a secret code.
 */

interface BoardBill {
  orderId: string;
  orderNumber: string;
  total: number;
  currency: string;
  itemCount: number;
  unservedCount: number;
  openedAt: string;
  lastOrderAt: string | null;
  rounds: number;
}

interface BoardTable {
  id: string;
  label: string;
  zone: string | null;
  seats: number;
  isActive: boolean;
  menuUrl: string;
  bill: BoardBill | null;
}

interface Board {
  tables: BoardTable[];
  baseUrl: string;
  canManage: boolean;
  openBills: number;
  unserved: number;
}

interface BillLine {
  id: string;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  served: boolean;
}

interface FullBill {
  orderId: string;
  orderNumber: string;
  customerName: string;
  customerPhone: string | null;
  notes: string | null;
  currency: string;
  total: number;
  itemCount: number;
  unservedCount: number;
  rounds: { round: number; at: string; items: BillLine[] }[];
}

interface TableDetail {
  table: { id: string; label: string; zone: string | null; menuUrl: string };
  bill: FullBill | null;
  closedToday: { id: string; orderNumber: string; status: string; paymentStatus: string; grandTotal: number; currency: string; updatedAt: string }[];
}

const money = (n: number, currency: string) => (currency === 'KHR' ? `${Math.round(n).toLocaleString('en-US')} ៛` : `$${n.toFixed(2)}`);
const since = (iso: string | null) => {
  if (!iso) return '';
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`;
};
const errText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : 'Something went wrong');

async function openPdf(path: string, body: unknown) {
  // Open the tab first (browsers block pop-ups opened after an await).
  const win = window.open('', '_blank');
  const res = await fetch(`/api/v1${path}`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { ...authHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    win?.close();
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Could not make the PDF (${res.status})`);
  }
  const url = URL.createObjectURL(await res.blob());
  if (win) win.location.href = url;
  else window.location.href = url;
}

const LEGACY_KEY_PREFIX = 'nexora_table_qr_labels_';

export default function TableQrLabelsPanel() {
  const { lang } = useI18n();
  const km = lang === 'km';
  const t = (en: string, kh: string) => (km ? kh : en);

  const [board, setBoard] = useState<Board | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [newLabel, setNewLabel] = useState('');
  const [newZone, setNewZone] = useState('');
  const [newSeats, setNewSeats] = useState(4);
  const [batchPrefix, setBatchPrefix] = useState('T-');
  const [batchFrom, setBatchFrom] = useState(1);
  const [batchTo, setBatchTo] = useState(8);
  const [batchZone, setBatchZone] = useState('');

  const [openId, setOpenId] = useState<string | null>(null);
  const [legacy, setLegacy] = useState<{ label: string; zone?: string; seats?: number }[]>([]);

  const load = useCallback(async () => {
    try {
      const b = await api<Board>('/commerce/tables');
      setBoard(b);
      setError(null);
      if (!b.tables.length) {
        // Tables used to be kept only in this browser: offer to move them to the server once.
        const keys = Object.keys(localStorage).filter((k) => k.startsWith(LEGACY_KEY_PREFIX));
        const found = keys.flatMap((k) => {
          try {
            const v = JSON.parse(localStorage.getItem(k) || '[]');
            return Array.isArray(v) ? v : [];
          } catch {
            return [];
          }
        });
        setLegacy(found.filter((x) => x && typeof x.label === 'string'));
      }
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const id = window.setInterval(() => !document.hidden && void load(), 15000);
    return () => window.clearInterval(id);
  }, [load]);

  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    setNotice(null);
    try {
      await fn();
      if (done) setNotice(done);
      await load();
    } catch (e) {
      setNotice(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const addOne = () => {
    if (!newLabel.trim()) return;
    void run(async () => {
      await api('/commerce/tables', { body: { label: newLabel.trim(), zone: newZone.trim() || null, seats: newSeats } });
      setNewLabel('');
    }, t('Table added.', 'បានបន្ថែមតុ។'));
  };

  const batchWidth = Math.max(2, String(Math.max(batchFrom, batchTo)).length);
  const batchName = (i: number) => `${batchPrefix}${String(i).padStart(batchWidth, '0')}`;

  const addBatch = () => {
    const from = Math.max(1, Math.min(batchFrom, batchTo));
    const to = Math.min(Math.max(batchFrom, batchTo), from + 99);
    const taken = new Set((board?.tables ?? []).map((x) => x.label.toLowerCase()));
    const list: { label: string; zone: string | null }[] = [];
    for (let i = from; i <= to; i++) {
      const label = batchName(i);
      if (!taken.has(label.toLowerCase())) list.push({ label, zone: batchZone.trim() || null });
    }
    if (!list.length) return setNotice(t('Those tables already exist.', 'តុទាំងនោះមានរួចហើយ។'));
    void run(() => api('/commerce/tables', { body: { tables: list } }), t(`${list.length} tables added.`, `បានបន្ថែមតុ ${list.length}។`));
  };

  const importLegacy = () =>
    run(async () => {
      const seen = new Set<string>();
      const tables = legacy
        .filter((x) => {
          const k = x.label.trim().toLowerCase();
          if (!k || seen.has(k)) return false;
          seen.add(k);
          return true;
        })
        .slice(0, 100)
        .map((x) => ({ label: x.label.trim().slice(0, 40), zone: x.zone?.slice(0, 60) || null, seats: Math.max(1, Math.min(100, Number(x.seats) || 4)) }));
      await api('/commerce/tables', { body: { tables } });
      Object.keys(localStorage)
        .filter((k) => k.startsWith(LEGACY_KEY_PREFIX))
        .forEach((k) => localStorage.removeItem(k));
      setLegacy([]);
    }, t('Tables saved. Print new QR cards: the old ones will not take orders.', 'បានរក្សាទុកតុ។ សូមបោះពុម្ព QR ថ្មី ព្រោះ QR ចាស់មិនអាចកម្ម៉ង់បានទេ។'));

  const patch = (id: string, body: Record<string, unknown>, done?: string) => run(() => api(`/commerce/tables/${id}`, { method: 'PATCH', body }), done);

  const print = (paper: 'A4_4UP' | 'A6', tableIds?: string[]) => run(() => openPdf('/commerce/tables/labels/pdf', { paper, tableIds }));

  const loopback = board ? /\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(board.baseUrl) : false;
  const zones = useMemo(() => {
    const m = new Map<string, BoardTable[]>();
    for (const x of board?.tables ?? []) {
      const z = x.zone || (km ? 'គ្មានតំបន់' : 'No area');
      m.set(z, [...(m.get(z) ?? []), x]);
    }
    return [...m.entries()];
  }, [board, km]);

  if (loading) return <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">{t('Loading tables…', 'កំពុងផ្ទុក…')}</div>;
  if (error && !board) return <div className="rounded-2xl border border-red-200 bg-red-50 p-6 text-sm text-red-700">{error}</div>;
  if (!board) return null;

  return (
    <div className="space-y-5">
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="max-w-xl">
            <h2 className="text-lg font-extrabold text-slate-900">{t('Tables & QR ordering', 'តុ និងការកម្ម៉ង់តាម QR')}</h2>
          </div>
          <div className="flex flex-wrap gap-2">
            <Stat label={t('Tables', 'តុ')} value={board.tables.filter((x) => x.isActive).length} />
            <Stat label={t('Open bills', 'វិក្កយបត្របើក')} value={board.openBills} tone="blue" />
            <Stat label={t('To serve', 'ត្រូវលើក')} value={board.unserved} tone={board.unserved ? 'amber' : 'slate'} />
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button type="button" disabled={busy || !board.tables.length} onClick={() => void print('A4_4UP')} className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-sm font-bold text-white disabled:opacity-40">
            <span className="material-symbols-outlined text-[18px]">print</span>
            {t('Print all QR cards (A4, 4 per page)', 'បោះពុម្ព QR ទាំងអស់ (A4)')}
          </button>
          <button type="button" disabled={busy || !board.tables.length} onClick={() => void print('A6')} className="rounded-xl border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 disabled:opacity-40">
            {t('Print as A6 stand cards', 'បោះពុម្ពជាកាត A6')}
          </button>
          <span className="text-xs text-slate-500">
            {t('Links open at', 'តំណបើកនៅ')} <code className="rounded bg-slate-100 px-1.5 py-0.5">{board.baseUrl}</code>
          </span>
        </div>
        {loopback && (
          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {t(
              'This address only works on this computer, so customers’ phones cannot open it. Set PUBLIC_WEB_URL to your website (or connect this computer to Wi-Fi) before printing.',
              'អាសយដ្ឋាននេះប្រើបានតែលើកុំព្យូទ័រនេះ។ សូមកំណត់ PUBLIC_WEB_URL ឬភ្ជាប់ Wi-Fi មុនបោះពុម្ព។',
            )}
          </div>
        )}
        {notice && <div className="mt-3 rounded-xl bg-blue-50 px-3 py-2 text-xs font-semibold text-blue-800">{notice}</div>}
        {legacy.length > 0 && board.canManage && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900">
            <span>{t(`Found ${legacy.length} tables saved in this browser from before.`, `រកឃើញតុ ${legacy.length} ដែលបានរក្សាទុកពីមុន។`)}</span>
            <button type="button" disabled={busy} onClick={() => void importLegacy()} className="rounded-lg bg-blue-600 px-3 py-1 font-bold text-white">
              {t('Save them as tables', 'រក្សាទុកជាតុ')}
            </button>
          </div>
        )}
      </div>

      {board.canManage && (
        <div className="grid gap-4 md:grid-cols-2">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <h3 className="text-sm font-bold text-slate-800">{t('Add a table', 'បន្ថែមតុ')}</h3>
            <div className="mt-3 grid grid-cols-3 gap-2">
              <input value={newLabel} onChange={(e) => setNewLabel(e.target.value)} placeholder={t('Name, e.g. T-09', 'ឈ្មោះ ឧ. T-09')} maxLength={40} className="rounded-xl border border-slate-300 px-3 py-2 text-sm" />
              <input value={newZone} onChange={(e) => setNewZone(e.target.value)} placeholder={t('Area (optional)', 'តំបន់')} maxLength={60} className="rounded-xl border border-slate-300 px-3 py-2 text-sm" />
              <label className="flex items-center gap-1.5 rounded-xl border border-slate-300 px-3 text-xs text-slate-500">
                {t('Seats', 'កៅអី')}
                <input type="number" min={1} max={100} value={newSeats} onChange={(e) => setNewSeats(Number(e.target.value) || 1)} className="w-full py-2 text-sm text-slate-900 outline-none" />
              </label>
            </div>
            <button type="button" disabled={busy || !newLabel.trim()} onClick={addOne} className="mt-3 rounded-xl bg-blue-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-40">
              {t('Add table', 'បន្ថែម')}
            </button>
          </div>
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <h3 className="text-sm font-bold text-slate-800">{t('Add many tables', 'បន្ថែមតុច្រើន')}</h3>
            <div className="mt-3 grid grid-cols-4 gap-2">
              <input value={batchPrefix} onChange={(e) => setBatchPrefix(e.target.value)} maxLength={20} className="rounded-xl border border-slate-300 px-3 py-2 text-sm" aria-label={t('Prefix', 'បុព្វបទ')} />
              <input type="number" min={1} value={batchFrom} onChange={(e) => setBatchFrom(Number(e.target.value) || 1)} className="rounded-xl border border-slate-300 px-3 py-2 text-sm" aria-label={t('From', 'ពី')} />
              <input type="number" min={1} value={batchTo} onChange={(e) => setBatchTo(Number(e.target.value) || 1)} className="rounded-xl border border-slate-300 px-3 py-2 text-sm" aria-label={t('To', 'ដល់')} />
              <input value={batchZone} onChange={(e) => setBatchZone(e.target.value)} placeholder={t('Area', 'តំបន់')} maxLength={60} className="rounded-xl border border-slate-300 px-3 py-2 text-sm" />
            </div>
            <button type="button" disabled={busy} onClick={addBatch} className="mt-3 rounded-xl border border-blue-600 px-4 py-2 text-sm font-bold text-blue-700 disabled:opacity-40">
              {t('Add', 'បន្ថែម')} {batchName(Math.min(batchFrom, batchTo))} … {batchName(Math.max(batchFrom, batchTo))}
            </button>
          </div>
        </div>
      )}

      {!board.tables.length ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center text-sm text-slate-500">
          {t('No tables yet. Add your tables above, then print their QR cards.', 'មិនទាន់មានតុ។ បន្ថែមតុខាងលើ រួចបោះពុម្ព QR។')}
        </div>
      ) : (
        zones.map(([zone, list]) => (
          <div key={zone}>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">{zone}</h3>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
              {list.map((x) => (
                <TableCard
                  key={x.id}
                  table={x}
                  km={km}
                  busy={busy}
                  canManage={board.canManage}
                  onOpen={() => setOpenId(x.id)}
                  onPrint={() => void print('A6', [x.id])}
                  onCopy={() => void navigator.clipboard?.writeText(x.menuUrl).then(() => setNotice(t(`Link for ${x.label} copied.`, `បានចម្លងតំណ ${x.label}។`)))}
                  onToggle={() => void patch(x.id, { isActive: !x.isActive })}
                  onNewCode={() => {
                    if (window.confirm(t(`Make a new QR for ${x.label}? The old printed QR will stop working.`, `បង្កើត QR ថ្មីសម្រាប់ ${x.label}? QR ចាស់នឹងលែងដំណើរការ។`))) {
                      void patch(x.id, { newCode: true }, t(`New QR made for ${x.label}. Print it again.`, 'បានបង្កើត QR ថ្មី។ សូមបោះពុម្ពម្តងទៀត។'));
                    }
                  }}
                  onDelete={() => {
                    if (window.confirm(t(`Delete table ${x.label}?`, `លុបតុ ${x.label}?`))) void run(() => api(`/commerce/tables/${x.id}`, { method: 'DELETE' }));
                  }}
                />
              ))}
            </div>
          </div>
        ))
      )}

      {openId && <BillDrawer id={openId} km={km} onClose={() => setOpenId(null)} onChanged={load} />}
    </div>
  );
}

function Stat({ label, value, tone = 'slate' }: { label: string; value: number; tone?: 'slate' | 'blue' | 'amber' }) {
  const c = tone === 'blue' ? 'bg-blue-50 text-blue-800' : tone === 'amber' ? 'bg-amber-50 text-amber-800' : 'bg-slate-50 text-slate-700';
  return (
    <div className={`rounded-xl px-3 py-2 text-center ${c}`}>
      <div className="text-lg font-extrabold leading-none">{value}</div>
      <div className="mt-1 text-[11px] font-semibold">{label}</div>
    </div>
  );
}

function TableCard(props: {
  table: BoardTable;
  km: boolean;
  busy: boolean;
  canManage: boolean;
  onOpen: () => void;
  onPrint: () => void;
  onCopy: () => void;
  onToggle: () => void;
  onNewCode: () => void;
  onDelete: () => void;
}) {
  const { table: x, km } = props;
  const t = (en: string, kh: string) => (km ? kh : en);
  const b = x.bill;
  const tone = !x.isActive ? 'border-slate-200 bg-slate-50 opacity-70' : b ? (b.unservedCount ? 'border-amber-300 bg-amber-50' : 'border-blue-300 bg-blue-50') : 'border-slate-200 bg-white';
  return (
    <div className={`flex flex-col rounded-2xl border p-3 shadow-sm ${tone}`}>
      <button type="button" onClick={props.onOpen} className="text-left">
        <div className="flex items-center justify-between">
          <span className="text-base font-extrabold text-slate-900">{x.label}</span>
          <span className="text-[11px] text-slate-500">
            {x.seats} {t('seats', 'កៅអី')}
          </span>
        </div>
        {!x.isActive ? (
          <div className="mt-2 text-xs font-semibold text-slate-500">{t('Switched off', 'បានបិទ')}</div>
        ) : b ? (
          <div className="mt-2 space-y-0.5 text-xs">
            <div className="text-base font-extrabold text-slate-900">{money(b.total, b.currency)}</div>
            <div className="text-slate-600">
              {b.itemCount} {t('items', 'មុខ')} · {b.rounds} {t(b.rounds === 1 ? 'round' : 'rounds', 'លើក')}
            </div>
            {b.unservedCount > 0 ? (
              <div className="font-bold text-amber-700">
                {b.unservedCount} {t('to serve', 'ត្រូវលើក')} · {since(b.lastOrderAt)}
              </div>
            ) : (
              <div className="font-semibold text-blue-700">{t('All served', 'លើករួច')}</div>
            )}
          </div>
        ) : (
          <div className="mt-2 text-xs font-semibold text-emerald-700">{t('Free', 'ទំនេរ')}</div>
        )}
      </button>
      <div className="mt-3 flex flex-wrap gap-1.5 border-t border-slate-200/70 pt-2">
        <IconBtn icon="print" title={t('Print QR card', 'បោះពុម្ព QR')} onClick={props.onPrint} disabled={props.busy || !x.isActive} />
        <IconBtn icon="link" title={t('Copy menu link', 'ចម្លងតំណ')} onClick={props.onCopy} />
        <a href={x.menuUrl} target="_blank" rel="noreferrer" title={t('Open the customer menu', 'បើកម៉ឺនុយ')} className="rounded-lg p-1 text-slate-500 hover:bg-white hover:text-slate-900">
          <span className="material-symbols-outlined text-[18px]">open_in_new</span>
        </a>
        {props.canManage && (
          <>
            <IconBtn icon={x.isActive ? 'toggle_on' : 'toggle_off'} title={x.isActive ? t('Switch off', 'បិទ') : t('Switch on', 'បើក')} onClick={props.onToggle} disabled={props.busy} />
            <IconBtn icon="autorenew" title={t('New QR code', 'QR ថ្មី')} onClick={props.onNewCode} disabled={props.busy} />
            {!b && <IconBtn icon="delete" title={t('Delete', 'លុប')} onClick={props.onDelete} disabled={props.busy} />}
          </>
        )}
      </div>
    </div>
  );
}

function IconBtn({ icon, title, onClick, disabled }: { icon: string; title: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" title={title} aria-label={title} onClick={onClick} disabled={disabled} className="rounded-lg p-1 text-slate-500 hover:bg-white hover:text-slate-900 disabled:opacity-30">
      <span className="material-symbols-outlined text-[18px]">{icon}</span>
    </button>
  );
}

type Closed = { orderNumber: string; total: number; currency: string; change: number; receiptDocumentId: string | null };

function BillDrawer({ id, km, onClose, onChanged }: { id: string; km: boolean; onClose: () => void; onChanged: () => Promise<void> | void }) {
  const t = (en: string, kh: string) => (km ? kh : en);
  const [data, setData] = useState<TableDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [method, setMethod] = useState<'CASH' | 'KHQR' | 'BANK_TRANSFER' | 'CARD'>('CASH');
  const [tendered, setTendered] = useState('');
  const [reference, setReference] = useState('');
  const [closed, setClosed] = useState<Closed | null>(null);
  // One key per drawer: a double click or a retry after a network error never charges twice.
  const [closeKey] = useState(() => `web-${id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);

  const load = useCallback(async () => {
    try {
      setData(await api<TableDetail>(`/commerce/tables/${id}`));
    } catch (e) {
      setErr(errText(e));
    }
  }, [id]);
  useEffect(() => {
    void load();
    const iv = window.setInterval(() => !document.hidden && void load(), 15000);
    return () => window.clearInterval(iv);
  }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      await load();
      await onChanged();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const bill = data?.bill;
  const tenderedNum = Number(tendered);
  const short = Boolean(bill && method === 'CASH' && tendered && tenderedNum + 0.001 < bill.total);
  const change = bill && method === 'CASH' && tendered ? Math.max(0, tenderedNum - bill.total) : 0;

  const close = () =>
    act(async () => {
      const r = await api<Closed>(`/commerce/tables/${id}/close`, {
        body: { method, tendered: method === 'CASH' && tendered ? tenderedNum : null, reference: reference.trim() || null, idempotencyKey: closeKey },
      });
      setClosed(r);
    });

  const cancelBill = () => {
    if (!bill) return;
    const reason = window.prompt(t('Why cancel this bill? Nothing will be charged.', 'ហេតុផលលុបចោល? នឹងមិនគិតប្រាក់ទេ។'));
    if (!reason || reason.trim().length < 3) return;
    void act(() => api(`/commerce/orders/${bill.orderId}/cancel`, { body: { reason: reason.trim() } }));
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40" onClick={onClose}>
      <div className="h-full w-full max-w-md overflow-y-auto bg-white p-5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-lg font-extrabold text-slate-900">
              {t('Table', 'តុ')} {data?.table.label ?? ''}
            </h3>
            {bill && <p className="font-mono text-xs text-slate-500">{bill.orderNumber}</p>}
          </div>
          <button type="button" onClick={onClose} className="rounded-full p-1.5 text-slate-400 hover:bg-slate-100" aria-label="Close">
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>
        {err && <div className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-xs text-red-700">{err}</div>}

        {closed ? (
          <div className="mt-6 rounded-2xl border border-emerald-200 bg-emerald-50 p-5 text-center">
            <div className="text-sm font-bold text-emerald-800">{t('Bill closed and paid', 'បានបិទវិក្កយបត្រ')}</div>
            <div className="mt-1 text-2xl font-extrabold text-emerald-900">{money(closed.total, closed.currency)}</div>
            {closed.change > 0 && (
              <div className="mt-1 text-sm font-bold text-slate-800">
                {t('Change to give', 'ប្រាក់អាប់')}: {money(closed.change, closed.currency)}
              </div>
            )}
            {closed.receiptDocumentId && (
              <a href={`/api/v1/documents/documents/${closed.receiptDocumentId}/pdf`} target="_blank" rel="noreferrer" className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-sm font-bold text-white">
                <span className="material-symbols-outlined text-[18px]">receipt_long</span>
                {t('Print receipt', 'បោះពុម្ពបង្កាន់ដៃ')}
              </a>
            )}
          </div>
        ) : !data ? (
          <div className="mt-6 text-sm text-slate-500">{t('Loading…', 'កំពុងផ្ទុក…')}</div>
        ) : !bill ? (
          <div className="mt-6 rounded-2xl border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">{t('No open bill. The table is free.', 'គ្មានវិក្កយបត្របើក។ តុទំនេរ។')}</div>
        ) : (
          <>
            {(bill.customerPhone || bill.notes) && (
              <div className="mt-3 rounded-xl bg-slate-50 p-3 text-xs text-slate-600">
                {bill.customerPhone && (
                  <div>
                    {t('Phone', 'ទូរស័ព្ទ')}: {bill.customerPhone}
                  </div>
                )}
                {bill.notes && <div className="mt-1 whitespace-pre-line">{bill.notes}</div>}
              </div>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-slate-900 px-3 py-2 text-xs text-white">
              <span className="material-symbols-outlined text-[18px]">soup_kitchen</span>
              <span className="font-bold">{t('Kitchen ticket', 'សំបុត្រផ្ទះបាយ')}</span>
              <button type="button" disabled={busy || bill.unservedCount === 0} onClick={() => void act(() => openPdf('/commerce/kitchen-tickets/pdf', { orderId: bill.orderId, scope: 'UNSERVED', paper: 'RECEIPT_80' }))} className="ml-auto rounded-full bg-white px-3 py-1 font-bold text-slate-900 disabled:opacity-40">
                {t('Not served yet', 'មិនទាន់បម្រើ')} ({bill.unservedCount})
              </button>
              <button type="button" disabled={busy} onClick={() => void act(() => openPdf('/commerce/kitchen-tickets/pdf', { orderId: bill.orderId, scope: 'ALL', paper: 'RECEIPT_80' }))} className="rounded-full bg-white/15 px-3 py-1 font-bold text-white hover:bg-white/25">
                {t('Whole order', 'ទាំងអស់')}
              </button>
            </div>
            {bill.rounds.map((r) => (
              <div key={r.round} className="mt-4">
                <div className="flex items-center justify-between text-xs font-bold uppercase tracking-wide text-slate-500">
                  <span>
                    {t('Round', 'លើកទី')} {r.round} · {new Date(r.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                  <button type="button" disabled={busy} onClick={() => void act(() => openPdf('/commerce/kitchen-tickets/pdf', { orderId: bill.orderId, round: r.round, paper: 'RECEIPT_80' }))} className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 normal-case text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50">
                    <span className="material-symbols-outlined text-[14px]">print</span>
                    {t('Kitchen', 'ផ្ទះបាយ')}
                  </button>
                </div>
                <div className="mt-1 divide-y divide-slate-100">
                  {r.items.map((i) => (
                    <div key={i.id} className="flex items-center justify-between gap-2 py-2 text-sm">
                      <span className="min-w-0 truncate">
                        <strong>{i.quantity}×</strong> {i.name}
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <span className="font-semibold">{money(i.lineTotal, bill.currency)}</span>
                        {i.served ? (
                          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-700">{t('Served', 'លើករួច')}</span>
                        ) : (
                          <>
                            <button type="button" disabled={busy} onClick={() => void act(() => api(`/commerce/tables/${id}/serve`, { body: { itemIds: [i.id] } }))} className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800 hover:bg-amber-200">
                              {t('Mark served', 'លើករួច')}
                            </button>
                            <button type="button" disabled={busy} title={t('Remove', 'ដកចេញ')} aria-label={t('Remove', 'ដកចេញ')} onClick={() => void act(() => api(`/commerce/tables/${id}/items/${i.id}`, { method: 'DELETE' }))} className="rounded p-0.5 text-slate-400 hover:text-red-600">
                              <span className="material-symbols-outlined text-[16px]">close</span>
                            </button>
                          </>
                        )}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
            {bill.unservedCount > 0 && (
              <button type="button" disabled={busy} onClick={() => void act(() => api(`/commerce/tables/${id}/serve`, { body: {} }))} className="mt-3 w-full rounded-xl border border-amber-400 py-2 text-sm font-bold text-amber-800">
                {t(`Mark all ${bill.unservedCount} served`, `លើករួចទាំង ${bill.unservedCount}`)}
              </button>
            )}

            <div className="mt-5 flex items-center justify-between border-t border-slate-200 pt-3 text-lg font-extrabold">
              <span>{t('Total', 'សរុប')}</span>
              <span>{money(bill.total, bill.currency)}</span>
            </div>

            <div className="mt-4 rounded-2xl border border-slate-200 p-3">
              <div className="text-sm font-bold text-slate-800">{t('Take payment & close the bill', 'ទទួលប្រាក់ និងបិទវិក្កយបត្រ')}</div>
              <div className="mt-2 grid grid-cols-4 gap-1.5">
                {(['CASH', 'KHQR', 'BANK_TRANSFER', 'CARD'] as const).map((m) => (
                  <button key={m} type="button" onClick={() => setMethod(m)} className={`rounded-lg py-1.5 text-xs font-bold ${method === m ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-700'}`}>
                    {m === 'CASH' ? t('Cash', 'សាច់ប្រាក់') : m === 'BANK_TRANSFER' ? t('Bank', 'ធនាគារ') : m === 'CARD' ? t('Card', 'កាត') : 'KHQR'}
                  </button>
                ))}
              </div>
              {method === 'CASH' ? (
                <div className="mt-2">
                  <input type="number" min={0} step="0.01" inputMode="decimal" value={tendered} onChange={(e) => setTendered(e.target.value)} placeholder={t('Cash received (optional)', 'ប្រាក់ទទួល (មិនចាំបាច់)')} className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
                  {short && <div className="mt-1 text-xs font-semibold text-red-600">{t('Less than the bill', 'តិចជាងវិក្កយបត្រ')}</div>}
                  {change > 0 && (
                    <div className="mt-1 text-xs font-bold text-emerald-700">
                      {t('Change', 'ប្រាក់អាប់')}: {money(change, bill.currency)}
                    </div>
                  )}
                </div>
              ) : (
                <input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={120} placeholder={t('Reference (optional)', 'លេខយោង (មិនចាំបាច់)')} className="mt-2 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm" />
              )}
              <button type="button" disabled={busy || short} onClick={() => void close()} className="mt-3 w-full rounded-xl bg-emerald-600 py-3 text-sm font-extrabold text-white disabled:opacity-40">
                {t(`Paid ${money(bill.total, bill.currency)} — close bill`, `បានបង់ ${money(bill.total, bill.currency)} — បិទវិក្កយបត្រ`)}
              </button>
              <button type="button" disabled={busy} onClick={cancelBill} className="mt-2 w-full text-xs font-semibold text-red-600">
                {t('Cancel the whole bill', 'លុបចោលវិក្កយបត្រទាំងមូល')}
              </button>
            </div>
          </>
        )}

        {data && data.closedToday.length > 0 && (
          <div className="mt-6">
            <div className="text-xs font-bold uppercase tracking-wide text-slate-500">{t('Earlier today', 'មុននេះថ្ងៃនេះ')}</div>
            {data.closedToday.map((o) => (
              <div key={o.id} className="flex justify-between py-1.5 text-xs text-slate-600">
                <span className="font-mono">{o.orderNumber}</span>
                <span>
                  {o.status === 'CANCELLED' ? t('Cancelled', 'បានលុបចោល') : o.paymentStatus} · {money(o.grandTotal, o.currency)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
