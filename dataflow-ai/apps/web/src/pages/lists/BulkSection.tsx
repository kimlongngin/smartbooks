import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Icon } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { btnPrimary, btnSecondary } from './listsShared';

/**
 * Add/Edit Multiple List Entries: customers, vendors or items in a spreadsheet grid. Paste straight from Excel
 * (a block of cells fills down and across from the cell you paste into), check, then save. Only changed and new
 * rows are sent.
 */

type Entity = 'customers' | 'vendors' | 'items';
type Row = Record<string, string> & { _key: string; id: string };
interface Col {
  key: string;
  en: string;
  km: string;
  width: number;
  required?: boolean;
  options?: 'customerType' | 'vendorType' | 'taxClass';
}
const COLUMNS: Record<Entity, Col[]> = {
  customers: [
    { key: 'name', en: 'Name', km: 'ឈ្មោះ', width: 180, required: true },
    { key: 'nameKm', en: 'Name (Khmer)', km: 'ឈ្មោះខ្មែរ', width: 150 },
    { key: 'phone', en: 'Phone', km: 'ទូរស័ព្ទ', width: 120 },
    { key: 'email', en: 'Email', km: 'អ៊ីមែល', width: 170 },
    { key: 'address', en: 'Address', km: 'អាសយដ្ឋាន', width: 200 },
    { key: 'customerType', en: 'Type', km: 'ប្រភេទ', width: 155, options: 'customerType' },
    { key: 'creditTermsDays', en: 'Terms (days)', km: 'លក្ខខណ្ឌ (ថ្ងៃ)', width: 95 },
    { key: 'creditLimit', en: 'Credit limit', km: 'កម្រិតឥណទាន', width: 100 },
    { key: 'notes', en: 'Notes', km: 'កំណត់ចំណាំ', width: 180 },
  ],
  vendors: [
    { key: 'companyName', en: 'Vendor name', km: 'ឈ្មោះអ្នកផ្គត់ផ្គង់', width: 190, required: true },
    { key: 'vendorCode', en: 'Code', km: 'កូដ', width: 90 },
    { key: 'nameKm', en: 'Name (Khmer)', km: 'ឈ្មោះខ្មែរ', width: 150 },
    { key: 'contactPerson', en: 'Contact', km: 'អ្នកទំនាក់ទំនង', width: 130 },
    { key: 'phone', en: 'Phone', km: 'ទូរស័ព្ទ', width: 120 },
    { key: 'email', en: 'Email', km: 'អ៊ីមែល', width: 170 },
    { key: 'address', en: 'Address', km: 'អាសយដ្ឋាន', width: 190 },
    { key: 'taxId', en: 'TIN', km: 'លេខអត្តសញ្ញាណកម្មសារពើពន្ធ', width: 120 },
    { key: 'vendorType', en: 'Type', km: 'ប្រភេទ', width: 155, options: 'vendorType' },
    { key: 'paymentTermsDays', en: 'Terms (days)', km: 'លក្ខខណ្ឌ (ថ្ងៃ)', width: 95 },
    { key: 'currency', en: 'Currency', km: 'រូបិយប័ណ្ណ', width: 80 },
  ],
  items: [
    { key: 'sku', en: 'SKU', km: 'SKU', width: 110 },
    { key: 'name', en: 'Item name', km: 'ឈ្មោះទំនិញ', width: 200, required: true },
    { key: 'nameKm', en: 'Name (Khmer)', km: 'ឈ្មោះខ្មែរ', width: 150 },
    { key: 'barcode', en: 'Barcode', km: 'បាកូដ', width: 130 },
    { key: 'category', en: 'Category', km: 'ប្រភេទ', width: 130 },
    { key: 'sellingPrice', en: 'Price', km: 'តម្លៃលក់', width: 90 },
    { key: 'purchaseCost', en: 'Cost', km: 'ថ្លៃដើម', width: 90 },
    { key: 'unit', en: 'Unit', km: 'ឯកតា', width: 80 },
    { key: 'taxClass', en: 'Tax', km: 'ពន្ធ', width: 145, options: 'taxClass' },
    { key: 'supplierName', en: 'Supplier', km: 'អ្នកផ្គត់ផ្គង់', width: 150 },
  ],
};
interface Loaded {
  rows: Record<string, unknown>[];
  options: { customerType?: { code: string; name: string }[]; vendorType?: { code: string; name: string }[]; taxClass?: string[] };
}
interface Result {
  row: number;
  action: string;
  error?: string;
}
let seq = 0;
const blank = (entity: Entity): Row => ({ _key: `n${++seq}`, id: '', ...Object.fromEntries(COLUMNS[entity].map((c) => [c.key, ''])) }) as Row;
const toRow = (entity: Entity, r: Record<string, unknown>): Row =>
  ({ _key: String(r.id), id: String(r.id ?? ''), ...Object.fromEntries(COLUMNS[entity].map((c) => [c.key, r[c.key] === null || r[c.key] === undefined ? '' : String(r[c.key])])) }) as Row;

interface BadgeStyle {
  icon: string;
  pill: string;
  tile: string;
}

const OPTION_STYLES: Record<string, BadgeStyle> = {
  RETAIL: { icon: 'storefront', pill: 'bg-emerald-50 text-emerald-700 ring-emerald-200/80', tile: 'bg-emerald-500 text-white' },
  WHOLESALE: { icon: 'inventory_2', pill: 'bg-blue-50 text-blue-700 ring-blue-200/80', tile: 'bg-blue-600 text-white' },
  CORPORATE: { icon: 'business', pill: 'bg-violet-50 text-violet-700 ring-violet-200/80', tile: 'bg-violet-600 text-white' },
  VIP: { icon: 'workspace_premium', pill: 'bg-amber-50 text-amber-800 ring-amber-200/80', tile: 'bg-amber-500 text-white' },
  ONLINE: { icon: 'public', pill: 'bg-cyan-50 text-cyan-700 ring-cyan-200/80', tile: 'bg-cyan-600 text-white' },
  SUPPLIER: { icon: 'local_shipping', pill: 'bg-indigo-50 text-indigo-700 ring-indigo-200/80', tile: 'bg-indigo-600 text-white' },
  SERVICE: { icon: 'handyman', pill: 'bg-teal-50 text-teal-700 ring-teal-200/80', tile: 'bg-teal-600 text-white' },
  UTILITY: { icon: 'bolt', pill: 'bg-amber-50 text-amber-800 ring-amber-200/80', tile: 'bg-amber-500 text-white' },
  GOVERNMENT: { icon: 'account_balance', pill: 'bg-rose-50 text-rose-700 ring-rose-200/80', tile: 'bg-rose-600 text-white' },
  STANDARD_10: { icon: 'percent', pill: 'bg-blue-50 text-blue-700 ring-blue-200/80', tile: 'bg-blue-600 text-white' },
  EXEMPT: { icon: 'verified', pill: 'bg-emerald-50 text-emerald-700 ring-emerald-200/80', tile: 'bg-emerald-600 text-white' },
  ZERO_RATED: { icon: 'exposure_zero', pill: 'bg-slate-100 text-slate-700 ring-slate-200', tile: 'bg-slate-600 text-white' },
};

const FALLBACK_STYLES: BadgeStyle[] = [
  { icon: 'label', pill: 'bg-indigo-50 text-indigo-700 ring-indigo-200/80', tile: 'bg-indigo-600 text-white' },
  { icon: 'sell', pill: 'bg-sky-50 text-sky-700 ring-sky-200/80', tile: 'bg-sky-600 text-white' },
  { icon: 'category', pill: 'bg-fuchsia-50 text-fuchsia-700 ring-fuchsia-200/80', tile: 'bg-fuchsia-600 text-white' },
  { icon: 'bookmark', pill: 'bg-teal-50 text-teal-700 ring-teal-200/80', tile: 'bg-teal-600 text-white' },
];

function styleForOption(code: string): BadgeStyle {
  const key = code.toUpperCase().replace(/[^A-Z0-9_]/g, '_');
  if (OPTION_STYLES[key]) return OPTION_STYLES[key];
  let hash = 0;
  for (let i = 0; i < key.length; i++) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return FALLBACK_STYLES[hash % FALLBACK_STYLES.length];
}

function CellSelectDropdown({
  value,
  options,
  placeholder,
  clearLabel,
  onChange,
  onPaste,
}: {
  value: string;
  options: { code: string; name: string }[];
  placeholder: string;
  clearLabel: string;
  onChange: (next: string) => void;
  onPaste: (e: React.ClipboardEvent<HTMLButtonElement>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; width: number }>({ left: 0, top: 0, width: 210 });
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const allOptions = useMemo(() => {
    if (value && !options.some((o) => o.code === value)) {
      return [...options, { code: value, name: value }];
    }
    return options;
  }, [options, value]);

  const current = allOptions.find((o) => o.code === value);
  const currentStyle = current ? styleForOption(current.code) : null;

  const openMenu = () => {
    const rect = btnRef.current?.getBoundingClientRect();
    if (rect) {
      const menuWidth = Math.max(210, rect.width + 24);
      const estHeight = Math.min(280, allOptions.length * 44 + 48);
      const flipUp = rect.bottom + estHeight > window.innerHeight - 16 && rect.top > estHeight;
      const left = Math.max(12, Math.min(rect.left, window.innerWidth - menuWidth - 12));
      const top = flipUp ? Math.max(12, rect.top - estHeight - 6) : rect.bottom + 6;
      setPos({ left, top, width: menuWidth });
    }
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (btnRef.current?.contains(e.target as Node) || menuRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onScroll = () => setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open]);

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onPaste={onPaste}
        className={cx(
          'group flex h-9 w-full items-center justify-between gap-1.5 px-2 text-left transition-colors outline-none',
          open ? 'bg-indigo-50/80 ring-2 ring-inset ring-indigo-400/70' : 'hover:bg-slate-50/90 focus:bg-indigo-50/50',
        )}
      >
        {current && currentStyle ? (
          <span className={cx('inline-flex max-w-[calc(100%-20px)] items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11.5px] font-bold ring-1', currentStyle.pill)}>
            <Icon name={currentStyle.icon} className="text-[14px] shrink-0" />
            <span className="truncate">{current.name}</span>
          </span>
        ) : (
          <span className="truncate text-[12px] text-slate-300 transition-colors group-hover:text-slate-400">{placeholder}</span>
        )}
        <Icon
          name="expand_more"
          className={cx(
            'shrink-0 text-[16px] transition-all',
            open ? 'rotate-180 text-indigo-600' : current ? 'text-slate-400 group-hover:text-slate-600' : 'text-slate-200 group-hover:text-slate-400',
          )}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            style={{ left: pos.left, top: pos.top, width: pos.width }}
            className="fixed z-[80] max-h-72 overflow-y-auto rounded-2xl border border-slate-200/90 bg-white p-1.5 shadow-2xl ring-1 ring-slate-900/5"
          >
            <div className="space-y-0.5">
              {allOptions.map((o) => {
                const active = o.code === value;
                const st = styleForOption(o.code);
                return (
                  <button
                    key={o.code}
                    type="button"
                    role="option"
                    aria-selected={active}
                    onClick={() => {
                      onChange(o.code);
                      setOpen(false);
                    }}
                    className={cx(
                      'flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[12.5px] transition-all',
                      active ? 'bg-indigo-50 font-bold text-indigo-900 ring-1 ring-indigo-200/80' : 'font-medium text-slate-700 hover:bg-slate-50',
                    )}
                  >
                    <span className={cx('flex h-7 w-7 shrink-0 items-center justify-center rounded-lg shadow-sm', st.tile)}>
                      <Icon name={st.icon} className="text-[16px]" />
                    </span>
                    <span className="min-w-0 flex-1 truncate">{o.name}</span>
                    {active && <Icon name="check_circle" className="shrink-0 text-[18px] text-indigo-600" />}
                  </button>
                );
              })}
            </div>
            {value && (
              <div className="mt-1 border-t border-slate-100 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    onChange('');
                    setOpen(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-[11.5px] font-semibold text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                >
                  <Icon name="close" className="text-[15px]" />
                  <span>{clearLabel}</span>
                </button>
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}

export function BulkSection() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const [entity, setEntity] = useState<Entity>('customers');
  const [rows, setRows] = useState<Row[]>([]);
  const [original, setOriginal] = useState<Map<string, string>>(new Map());
  const [results, setResults] = useState<Map<number, Result>>(new Map());
  const [filter, setFilter] = useState('');
  const q = useQuery({ queryKey: ['lists', 'bulk', entity, company?.id], queryFn: () => api<Loaded>(`/lists/bulk/${entity}`), enabled: Boolean(company?.id) });
  const cols = COLUMNS[entity];

  useEffect(() => {
    if (!q.data) return;
    const loaded = q.data.rows.map((r) => toRow(entity, r));
    setRows([...loaded, blank(entity), blank(entity), blank(entity)]);
    setOriginal(new Map(loaded.map((r) => [r._key, JSON.stringify(cols.map((c) => r[c.key]))])));
    setResults(new Map());
  }, [q.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const isChanged = (r: Row) => (r.id ? original.get(r._key) !== JSON.stringify(cols.map((c) => r[c.key])) : cols.some((c) => r[c.key].trim()));
  const changed = rows.filter(isChanged);
  const shown = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return rows.map((r, i) => ({ r, i })).filter(({ r }) => !f || !r.id || cols.some((c) => r[c.key].toLowerCase().includes(f)));
  }, [rows, filter, cols]);

  const setCell = (i: number, key: string, value: string) => setRows((p) => p.map((r, j) => (j === i ? { ...r, [key]: value } : r)));
  /** A block pasted from Excel (tabs and new lines) fills from this cell down and across; new rows are added as needed. */
  const onPaste = (i: number, colIndex: number, e: React.ClipboardEvent<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>) => {
    const text = e.clipboardData.getData('text/plain');
    if (!text.includes('\t') && !text.includes('\n')) return;
    e.preventDefault();
    const block = text.replace(/\r/g, '').replace(/\n$/, '').split('\n').map((line) => line.split('\t'));
    setRows((p) => {
      const next = [...p];
      block.forEach((cells, di) => {
        const at = i + di;
        while (next.length <= at) next.push(blank(entity));
        const r = { ...next[at] };
        cells.forEach((v, dc) => {
          const c = cols[colIndex + dc];
          if (c) r[c.key] = v.trim();
        });
        next[at] = r;
      });
      if (next.slice(-1)[0] && cols.some((c) => next.slice(-1)[0][c.key])) next.push(blank(entity));
      return next;
    });
    toast.success(t(`Pasted ${block.length} row(s)`, `បានបិទភ្ជាប់ ${block.length} ជួរ`));
  };

  const send = useMutation({
    mutationFn: (commit: boolean) => {
      const payload = changed.map((r) => ({ ...(r.id ? { id: r.id } : {}), ...Object.fromEntries(cols.map((c) => [c.key, r[c.key]])) }));
      return api<{ results?: Result[]; items?: { rows: { rowIndex: number; action: string; error?: string }[]; createCount: number; updateCount: number; errorCount: number } }>(`/lists/bulk/${entity}`, { method: 'POST', body: { rows: payload, commit } });
    },
    onSuccess: (r, commit) => {
      const list: Result[] = r.results ?? (r.items?.rows ?? []).map((x) => ({ row: x.rowIndex - 1, action: x.action.toLowerCase(), error: x.error }));
      // Results come back in the order the changed rows were sent: map them to the grid rows.
      const map = new Map<number, Result>();
      list.forEach((res) => {
        const target = changed[res.row - 1];
        const idx = target ? rows.indexOf(target) : -1;
        if (idx >= 0) map.set(idx, res);
      });
      setResults(map);
      const errors = list.filter((x) => x.action === 'error').length;
      if (commit) {
        toast[errors ? 'error' : 'success'](errors ? t(`Saved, but ${errors} row(s) were refused: see the red rows`, `បានរក្សាទុក ប៉ុន្តែ ${errors} ជួរត្រូវបានបដិសេធ`) : t(`Saved ${list.length} row(s)`, `បានរក្សាទុក ${list.length} ជួរ`));
        if (list.length > errors) void qc.invalidateQueries({ queryKey: ['lists'] });
      } else toast[errors ? 'error' : 'success'](errors ? t(`${errors} row(s) need fixing`, `${errors} ជួរត្រូវកែ`) : t('All rows look good: press Save', 'ជួរទាំងអស់ត្រឹមត្រូវ៖ ចុចរក្សាទុក'));
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const optionsFor = (c: Col) =>
    c.options === 'taxClass'
      ? (q.data?.options.taxClass ?? []).map((x) => ({ code: x, name: x === 'STANDARD_10' ? 'VAT 10%' : x === 'EXEMPT' ? t('Exempt', 'លើកលែង') : t('Zero-rated', 'អត្រា 0') }))
      : c.options
        ? (q.data?.options[c.options] ?? [])
        : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex gap-1.5">
          {(['customers', 'vendors', 'items'] as Entity[]).map((e) => (
            <button key={e} type="button" onClick={() => setEntity(e)} className={cx('rounded-full px-3.5 py-1.5 text-[13px] font-bold', entity === e ? 'bg-slate-800 text-white' : 'bg-white text-slate-600 ring-1 ring-slate-200')}>
              {e === 'customers' ? t('Customers', 'អតិថិជន') : e === 'vendors' ? t('Vendors', 'អ្នកផ្គត់ផ្គង់') : t('Items', 'ទំនិញ')}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('Find…', 'ស្វែងរក…')} className="h-9 rounded-lg border border-slate-300 px-2.5 text-sm" />
          <button type="button" onClick={() => setRows((p) => [...p, ...Array.from({ length: 10 }, () => blank(entity))])} className={btnSecondary}>
            + {t('10 rows', '១០ ជួរ')}
          </button>
          <button type="button" disabled={!changed.length || send.isPending} onClick={() => send.mutate(false)} className={btnSecondary}>
            <Icon name="fact_check" className="text-[17px]" /> {t('Check', 'ពិនិត្យ')}
          </button>
          <button type="button" disabled={!changed.length || send.isPending} onClick={() => send.mutate(true)} className={btnPrimary}>
            <Icon name="save" className="text-[17px]" /> {t(`Save ${changed.length} row(s)`, `រក្សាទុក ${changed.length} ជួរ`)}
          </button>
        </div>
      </div>
      <p className="text-xs text-slate-500">
        {entity === 'items'
          ? t('Items are matched by SKU or barcode: a known one is updated, a new one is created (with its short code).', 'ទំនិញត្រូវបានផ្គូផ្គងតាម SKU ឬបាកូដ៖ ដែលមានរួចត្រូវកែ ថ្មីត្រូវបង្កើត។')
          : t('Copy rows from Excel and paste into the first cell: the columns fill in order. Customers with a phone or email already in AutoBooks are not added twice.', 'ចម្លងជួរពី Excel ហើយបិទភ្ជាប់ក្នុងក្រឡាដំបូង។ អតិថិជនដែលមានលេខទូរស័ព្ទ ឬអ៊ីមែលរួចហើយ មិនត្រូវបន្ថែមម្តងទៀតទេ។')}
      </p>
      <div className="max-h-[65vh] overflow-auto rounded-2xl border border-slate-200 bg-white">
        <table className="border-collapse text-left text-[13px]" style={{ minWidth: cols.reduce((s, c) => s + c.width, 60) }}>
          <thead className="sticky top-0 z-10 bg-slate-50 text-[11px] uppercase text-slate-500">
            <tr>
              <th className="w-10 border-b border-slate-200 px-2 py-2">#</th>
              {cols.map((c) => (
                <th key={c.key} className="border-b border-l border-slate-200 px-2 py-2" style={{ width: c.width }}>
                  {km ? c.km : c.en}
                  {c.required ? ' *' : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map(({ r, i }) => {
              const res = results.get(i);
              return (
                <tr key={r._key} className={cx(res?.action === 'error' ? 'bg-rose-50' : isChanged(r) ? 'bg-amber-50/60' : '')}>
                  <td className="border-b border-slate-100 px-2 text-[11px] text-slate-400" title={res?.error}>
                    {res?.action === 'error' ? <Icon name="error" className="text-[15px] text-rose-600" /> : res ? <Icon name="check" className="text-[15px] text-emerald-600" /> : i + 1}
                  </td>
                  {cols.map((c, ci) => {
                    const opts = optionsFor(c);
                    return (
                      <td key={c.key} className="border-b border-l border-slate-100 p-0">
                        {opts ? (
                          <CellSelectDropdown
                            value={r[c.key]}
                            options={opts}
                            placeholder={t('Select…', 'ជ្រើសរើស…')}
                            clearLabel={t('Clear selection', 'លុបការជ្រើសរើស')}
                            onChange={(val) => setCell(i, c.key, val)}
                            onPaste={(e) => onPaste(i, ci, e)}
                          />
                        ) : (
                          <input value={r[c.key]} onChange={(e) => setCell(i, c.key, e.target.value)} onPaste={(e) => onPaste(i, ci, e)} className="h-9 w-full bg-transparent px-2 outline-none focus:bg-indigo-50" />
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {[...results.values()].some((x) => x.action === 'error') && (
        <ul className="space-y-0.5 rounded-xl bg-rose-50 p-3 text-xs text-rose-800 ring-1 ring-rose-200">
          {[...results.entries()]
            .filter(([, x]) => x.action === 'error')
            .slice(0, 20)
            .map(([idx, x]) => (
              <li key={idx}>
                {t(`Row ${idx + 1}`, `ជួរ ${idx + 1}`)}: {x.error}
              </li>
            ))}
        </ul>
      )}
    </div>
  );
}
