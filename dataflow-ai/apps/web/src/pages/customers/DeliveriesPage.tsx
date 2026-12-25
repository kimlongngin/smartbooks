import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { EmptyState, ErrorState, Icon, Modal, Skeleton } from '@/components/ui';
import { OrderDetailDrawer } from '@/components/commerce/OrderDetailDrawer';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { Chip, Label, PageTitle, btnPrimary, btnSecondary, inputCls, money, shortDate } from './shared';

type Method = 'DRIVER' | 'COURIER' | 'TAXI' | 'PICKUP';
interface Delivery {
  id: string;
  orderNumber: string;
  orderDate: string;
  channel: string;
  status: string;
  customerName: string;
  customerPhone: string | null;
  customerAddress: string | null;
  grandTotal: number;
  paidAmount: number;
  currency: string;
  stockDeducted: boolean;
  deliveryMethod: Method | null;
  courierName: string | null;
  trackingNumber: string | null;
  driverName: string | null;
  driverPhone: string | null;
  sentAt: string | null;
  expectedAt: string | null;
  deliveredAt: string | null;
  deliveryAttempts: number;
  deliveryIssue: string | null;
  warehouse: { name: string } | null;
  items: number;
  collectOnDelivery: number;
  late: boolean;
  daysOut: number | null;
}
interface Board {
  ready: Delivery[];
  onTheWay: Delivery[];
  notReceived: Delivery[];
  delivered: Delivery[];
  summary: { ready: number; onTheWay: number; late: number; notReceived: number; deliveredToday: number; toCollect: number };
  couriers: string[];
}
type Tab = 'ready' | 'onTheWay' | 'notReceived' | 'delivered';

const METHODS: { key: Method; icon: string; en: string; km: string }[] = [
  { key: 'DRIVER', icon: 'two_wheeler', en: 'Our driver', km: 'អ្នកដឹកផ្ទាល់' },
  { key: 'COURIER', icon: 'local_shipping', en: 'Courier company', km: 'ក្រុមហ៊ុនដឹកជញ្ជូន' },
  { key: 'TAXI', icon: 'local_taxi', en: 'Taxi / app', km: 'តាក់ស៊ី / កម្មវិធី' },
  { key: 'PICKUP', icon: 'storefront', en: 'Customer pickup', km: 'អតិថិជនមកយក' },
];
const COMMON_COURIERS = ['J&T Express', 'Vireak Buntham', 'Grab', 'Nham24', 'ZTO Express', 'Kerry Express', 'CE Express', 'Larryta'];
const SOURCES = [
  { key: 'PHONE', en: 'Phone call', km: 'ទូរស័ព្ទ' },
  { key: 'MESSENGER', en: 'Messenger', km: 'Messenger' },
  { key: 'TELEGRAM', en: 'Telegram', km: 'Telegram' },
  { key: 'COURIER', en: 'Courier / driver', km: 'អ្នកដឹក' },
  { key: 'OTHER', en: 'Other', km: 'ផ្សេងៗ' },
];

const localYmd = (offsetDays = 0) => new Date(Date.now() + 7 * 3600_000 + offsetDays * 86_400_000).toISOString().slice(0, 10);

/** Every order that has to reach a customer: ready to send → on the way → delivered (or not received → send again). */
export default function DeliveriesPage() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>('ready');
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [sendFor, setSendFor] = useState<{ list: Delivery[]; edit: boolean } | null>(null);
  const [receivedFor, setReceivedFor] = useState<Delivery | null>(null);
  const [failedFor, setFailedFor] = useState<Delivery | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ['commerce', 'deliveries', company?.id],
    queryFn: () => api<Board>('/commerce/deliveries'),
    enabled: Boolean(company?.id),
    refetchInterval: 30_000,
  });
  const d = q.data;
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['commerce'] });
    void qc.invalidateQueries({ queryKey: ['me', 'nav-counts'] });
  };

  const rows = useMemo(() => {
    const list = d ? d[tab] : [];
    const s = search.trim().toLowerCase();
    if (!s) return list;
    return list.filter((r) =>
      [r.orderNumber, r.customerName, r.customerPhone, r.customerAddress, r.courierName, r.trackingNumber, r.driverName].some((v) => v?.toLowerCase().includes(s)),
    );
  }, [d, tab, search]);

  const pickedRows = rows.filter((r) => picked.has(r.id));
  const togglePick = (id: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const pickedUp = async (r: Delivery) => {
    setBusy(r.id);
    try {
      await api(`/commerce/orders/${r.id}/picked-up`, { method: 'POST', body: {} });
      toast.success(t(`${r.orderNumber} picked up by the customer`, `${r.orderNumber} អតិថិជនបានមកយក`));
      refresh();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const copyUpdate = async (r: Delivery) => {
    const lines = km
      ? [
          `សួស្តី ${r.customerName}!`,
          `ការបញ្ជាទិញ ${r.orderNumber} កំពុងដឹកជូន${r.courierName ? ` តាម ${r.courierName}` : ''}។`,
          r.trackingNumber ? `លេខតាមដាន៖ ${r.trackingNumber}` : '',
          r.driverName ? `អ្នកដឹក៖ ${r.driverName}${r.driverPhone ? ` (${r.driverPhone})` : ''}` : '',
          r.expectedAt ? `រំពឹងថានឹងដល់៖ ${shortDate(r.expectedAt, true)}` : '',
          r.collectOnDelivery > 0 ? `សូមរៀបចំប្រាក់ ${money(r.collectOnDelivery)} ពេលទទួល។` : '',
        ]
      : [
          `Hello ${r.customerName}!`,
          `Your order ${r.orderNumber} is on the way${r.courierName ? ` with ${r.courierName}` : ''}.`,
          r.trackingNumber ? `Tracking number: ${r.trackingNumber}` : '',
          r.driverName ? `Driver: ${r.driverName}${r.driverPhone ? ` (${r.driverPhone})` : ''}` : '',
          r.expectedAt ? `Expected: ${shortDate(r.expectedAt)}` : '',
          r.collectOnDelivery > 0 ? `Please have ${money(r.collectOnDelivery)} ready when it arrives.` : '',
        ];
    await navigator.clipboard.writeText(lines.filter(Boolean).join('\n')).catch(() => undefined);
    toast.success(t('Message copied — paste it to the customer', 'បានចម្លងសារ — បិទភ្ជាប់ផ្ញើអតិថិជន'));
  };

  const TABS: { key: Tab; icon: string; en: string; km: string; n: number; tone: string }[] = [
    { key: 'ready', icon: 'inventory_2', en: 'Ready to send', km: 'រួចរាល់ផ្ញើ', n: d?.summary.ready ?? 0, tone: 'bg-blue-600' },
    { key: 'onTheWay', icon: 'local_shipping', en: 'On the way', km: 'កំពុងដឹក', n: d?.summary.onTheWay ?? 0, tone: 'bg-indigo-600' },
    { key: 'notReceived', icon: 'report_problem', en: 'Not received', km: 'មិនទាន់ទទួល', n: d?.summary.notReceived ?? 0, tone: 'bg-red-600' },
    { key: 'delivered', icon: 'task_alt', en: 'Delivered', km: 'បានដឹកដល់', n: d?.delivered.length ?? 0, tone: 'bg-emerald-600' },
  ];

  return (
    <UserShell>
      <div className={cx('mx-auto w-full max-w-[1280px] space-y-4 px-space-lg py-space-lg', km && 'font-khmer')}>
        <PageTitle
          icon="local_shipping"
          gradient="from-indigo-600 to-blue-600"
          title={t('Deliveries', 'ការដឹកជញ្ជូន')}
          subtitle={t('Every order going to a customer: who took it, tracking number, when it should arrive, and cash to collect.', 'ការបញ្ជាទិញទាំងអស់ដែលត្រូវដឹកទៅអតិថិជន៖ អ្នកណាដឹក លេខតាមដាន ពេលដល់ និងប្រាក់ត្រូវប្រមូល។')}
        />

        {/* Summary */}
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          {[
            { icon: 'inventory_2', label: t('Ready to send', 'រួចរាល់ផ្ញើ'), value: d?.summary.ready ?? 0, cls: 'text-blue-700' },
            { icon: 'local_shipping', label: t('On the way', 'កំពុងដឹក'), value: d?.summary.onTheWay ?? 0, cls: 'text-indigo-700', extra: d?.summary.late ? t(`${d.summary.late} late`, `${d.summary.late} យឺត`) : null },
            { icon: 'report_problem', label: t('Not received', 'មិនទាន់ទទួល'), value: d?.summary.notReceived ?? 0, cls: (d?.summary.notReceived ?? 0) > 0 ? 'text-red-700' : 'text-slate-700' },
            { icon: 'task_alt', label: t('Delivered today', 'ដឹកដល់ថ្ងៃនេះ'), value: d?.summary.deliveredToday ?? 0, cls: 'text-emerald-700' },
            { icon: 'payments', label: t('Cash to collect', 'ប្រាក់ត្រូវប្រមូល'), value: money(d?.summary.toCollect ?? 0), cls: 'text-amber-700' },
          ].map((k) => (
            <div key={k.label} className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-sm">
              <div className="flex items-center gap-1.5 text-[12px] font-semibold text-slate-500">
                <Icon name={k.icon} className="text-[17px]" />
                {k.label}
              </div>
              <div className={cx('mt-1 font-metric-display text-[24px] font-black tabular-nums', k.cls)}>{q.isLoading ? '…' : k.value}</div>
              {k.extra && <Chip tone="red" icon="schedule">{k.extra}</Chip>}
            </div>
          ))}
        </div>

        {/* Tabs + search */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap gap-1.5 rounded-2xl bg-slate-100 p-1">
            {TABS.map((tb) => (
              <button
                key={tb.key}
                type="button"
                onClick={() => {
                  setTab(tb.key);
                  setPicked(new Set());
                }}
                className={cx(
                  'inline-flex h-9 items-center gap-1.5 rounded-xl px-3 text-[13px] font-semibold transition',
                  tab === tb.key ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900',
                )}
              >
                <Icon name={tb.icon} className="text-[17px]" />
                {km ? tb.km : tb.en}
                {tb.n > 0 && <span className={cx('rounded-full px-1.5 text-[11px] font-bold leading-[18px] text-white', tb.key === 'delivered' ? 'bg-slate-400' : tb.tone)}>{tb.n}</span>}
              </button>
            ))}
          </div>
          <div className="relative ml-auto w-full sm:w-72">
            <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[18px] text-slate-400" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('Order, customer, phone, tracking…', 'លេខបញ្ជា អតិថិជន ទូរស័ព្ទ លេខតាមដាន…')} className={cx(inputCls, 'pl-9')} />
          </div>
        </div>

        {(tab === 'ready' || tab === 'notReceived') && pickedRows.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-[13px] text-blue-900">
            <b>{t(`${pickedRows.length} selected`, `បានជ្រើស ${pickedRows.length}`)}</b>
            <button type="button" className={cx(btnPrimary, 'h-9')} onClick={() => setSendFor({ list: pickedRows, edit: false })}>
              <Icon name="local_shipping" className="text-[18px]" />
              {t('Send together', 'ផ្ញើរួមគ្នា')}
            </button>
            <button type="button" className={cx(btnSecondary, 'h-9')} onClick={() => setPicked(new Set())}>
              {t('Clear', 'សម្អាត')}
            </button>
          </div>
        )}

        {q.isLoading ? (
          <div className="space-y-2">
            {[0, 1, 2].map((i) => (
              <Skeleton key={i} className="h-[96px] rounded-2xl" />
            ))}
          </div>
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState
            icon={tab === 'delivered' ? 'task_alt' : 'local_shipping'}
            title={
              tab === 'ready'
                ? t('Nothing waiting to be sent', 'គ្មានអ្វីរង់ចាំផ្ញើ')
                : tab === 'onTheWay'
                  ? t('Nothing on the way', 'គ្មានអ្វីកំពុងដឹក')
                  : tab === 'notReceived'
                    ? t('No failed deliveries', 'គ្មានការដឹកបរាជ័យ')
                    : t('No deliveries in the last 14 days', 'គ្មានការដឹកក្នុង ១៤ ថ្ងៃចុងក្រោយ')
            }
            description={search ? t('Try another search.', 'សាកស្វែងរកផ្សេង។') : t('Confirmed orders from online, CRM and quotations show here. Counter sales are handed over on the spot.', 'ការបញ្ជាទិញពីអនឡាញ CRM និងសម្រង់តម្លៃ បង្ហាញនៅទីនេះ។ ការលក់នៅបញ្ជរប្រគល់ភ្លាមៗ។')}
          />
        ) : (
          <div className="space-y-2">
            {rows.map((r) => (
              <DeliveryRow
                key={r.id}
                r={r}
                tab={tab}
                picked={picked.has(r.id)}
                onPick={() => togglePick(r.id)}
                busy={busy === r.id}
                onSend={() => setSendFor({ list: [r], edit: false })}
                onEdit={() => setSendFor({ list: [r], edit: true })}
                onPickedUp={() => void pickedUp(r)}
                onDelivered={() => setReceivedFor(r)}
                onFailed={() => setFailedFor(r)}
                onCopy={() => void copyUpdate(r)}
                onOpen={() => setDetailId(r.id)}
              />
            ))}
          </div>
        )}
      </div>

      {sendFor && <SendModal list={sendFor.list} edit={sendFor.edit} couriers={d?.couriers ?? []} onClose={() => setSendFor(null)} onDone={() => { setSendFor(null); setPicked(new Set()); refresh(); }} />}
      {receivedFor && <ReceivedModal r={receivedFor} onClose={() => setReceivedFor(null)} onDone={() => { setReceivedFor(null); refresh(); }} />}
      {failedFor && <FailedModal r={failedFor} onClose={() => setFailedFor(null)} onDone={() => { setFailedFor(null); refresh(); }} />}
      <OrderDetailDrawer orderId={detailId} onClose={() => setDetailId(null)} />
    </UserShell>
  );
}

function DeliveryRow({
  r,
  tab,
  picked,
  onPick,
  busy,
  onSend,
  onEdit,
  onPickedUp,
  onDelivered,
  onFailed,
  onCopy,
  onOpen,
}: {
  r: Delivery;
  tab: Tab;
  picked: boolean;
  onPick: () => void;
  busy: boolean;
  onSend: () => void;
  onEdit: () => void;
  onPickedUp: () => void;
  onDelivered: () => void;
  onFailed: () => void;
  onCopy: () => void;
  onOpen: () => void;
}) {
  const { km, t } = useI18n();
  const method = METHODS.find((m) => m.key === r.deliveryMethod);
  const canPick = tab === 'ready' || tab === 'notReceived';
  return (
    <div className={cx('rounded-2xl border bg-white p-3.5 shadow-sm transition', r.late || tab === 'notReceived' ? 'border-red-200' : 'border-slate-200', picked && 'ring-2 ring-blue-300')}>
      <div className="flex flex-wrap items-start gap-3">
        {canPick && <input type="checkbox" checked={picked} onChange={onPick} className="mt-1.5 h-4 w-4 accent-blue-600" aria-label={t('Select', 'ជ្រើស')} />}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={onOpen} className="font-code-mono text-[13px] font-bold text-blue-700 hover:underline">
              {r.orderNumber}
            </button>
            <span className="truncate text-[15px] font-semibold text-slate-900">{r.customerName}</span>
            {r.customerPhone && (
              <a href={`tel:${r.customerPhone}`} className="inline-flex items-center gap-0.5 text-[12.5px] text-slate-600 hover:text-blue-700">
                <Icon name="call" className="text-[15px]" />
                {r.customerPhone}
              </a>
            )}
            {r.late && <Chip tone="red" icon="schedule">{t('Late', 'យឺត')}</Chip>}
            {r.deliveryAttempts > 1 && <Chip tone="amber" icon="replay">{t(`Try ${r.deliveryAttempts}`, `លើកទី ${r.deliveryAttempts}`)}</Chip>}
            {tab === 'ready' && !r.stockDeducted && <Chip tone="slate" icon="inventory">{t('Stock taken out when sent', 'កាត់ស្តុកពេលផ្ញើ')}</Chip>}
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-slate-600">
            <span className="inline-flex items-center gap-1">
              <Icon name="location_on" className="text-[15px] text-slate-400" />
              {r.customerAddress || <i className="text-slate-400">{t('No address', 'គ្មានអាសយដ្ឋាន')}</i>}
            </span>
            <span>
              {r.items} {t('items', 'មុខ')} · {money(r.grandTotal)}
            </span>
            {r.warehouse && (
              <span className="inline-flex items-center gap-1">
                <Icon name="warehouse" className="text-[15px] text-amber-600" />
                {t('From', 'ពី')} {r.warehouse.name}
              </span>
            )}
            {r.collectOnDelivery > 0 && tab !== 'delivered' && <Chip tone="amber" icon="payments">{t(`Collect ${money(r.collectOnDelivery)}`, `ប្រមូល ${money(r.collectOnDelivery)}`)}</Chip>}
          </div>
          {(method || r.courierName || r.trackingNumber || r.driverName || r.sentAt) && (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl bg-slate-50 px-2.5 py-1.5 text-[12.5px] text-slate-700">
              {method && (
                <span className="inline-flex items-center gap-1 font-semibold">
                  <Icon name={method.icon} className="text-[16px] text-slate-500" />
                  {r.courierName || (km ? method.km : method.en)}
                </span>
              )}
              {r.trackingNumber && (
                <span className="inline-flex items-center gap-1">
                  <Icon name="qr_code_2" className="text-[15px] text-slate-400" />
                  <b className="font-code-mono">{r.trackingNumber}</b>
                </span>
              )}
              {r.driverName && (
                <span>
                  {r.driverName}
                  {r.driverPhone && (
                    <a href={`tel:${r.driverPhone}`} className="ml-1 text-blue-700 hover:underline">
                      {r.driverPhone}
                    </a>
                  )}
                </span>
              )}
              {r.sentAt && (
                <span>
                  {t('Sent', 'ផ្ញើ')} {shortDate(r.sentAt, km)}
                  {r.daysOut !== null && r.daysOut > 0 && tab === 'onTheWay' ? ` · ${t(`${r.daysOut} days ago`, `${r.daysOut} ថ្ងៃមុន`)}` : ''}
                </span>
              )}
              {r.expectedAt && tab !== 'delivered' && (
                <span className={cx(r.late && 'font-bold text-red-700')}>
                  {t('Expected', 'រំពឹងដល់')} {shortDate(r.expectedAt, km)}
                </span>
              )}
              {r.deliveredAt && tab === 'delivered' && (
                <span className="font-semibold text-emerald-700">
                  {t('Delivered', 'ដល់')} {shortDate(r.deliveredAt, km)}
                </span>
              )}
            </div>
          )}
          {r.deliveryIssue && tab === 'notReceived' && (
            <div className="mt-1.5 flex items-center gap-1 text-[12.5px] font-semibold text-red-700">
              <Icon name="error" className="text-[16px]" />
              {r.deliveryIssue}
            </div>
          )}
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {tab === 'ready' && (
            <>
              <button type="button" disabled={busy} onClick={onPickedUp} className={cx(btnSecondary, 'h-9')}>
                <Icon name="storefront" className="text-[17px]" />
                {t('Picked up', 'មកយក')}
              </button>
              <button type="button" disabled={busy} onClick={onSend} className={cx(btnPrimary, 'h-9')}>
                <Icon name="local_shipping" className="text-[17px]" />
                {t('Send', 'ផ្ញើ')}
              </button>
            </>
          )}
          {tab === 'onTheWay' && (
            <>
              <button type="button" onClick={onCopy} title={t('Copy a message for the customer', 'ចម្លងសារសម្រាប់អតិថិជន')} className={cx(btnSecondary, 'h-9 px-2.5')}>
                <Icon name="content_copy" className="text-[17px]" />
              </button>
              <button type="button" onClick={onEdit} title={t('Change courier / tracking', 'កែអ្នកដឹក / លេខតាមដាន')} className={cx(btnSecondary, 'h-9 px-2.5')}>
                <Icon name="edit" className="text-[17px]" />
              </button>
              <button type="button" onClick={onFailed} className={cx(btnSecondary, 'h-9 text-red-700')}>
                <Icon name="report_problem" className="text-[17px]" />
                {t('Not received', 'មិនបានទទួល')}
              </button>
              <button type="button" onClick={onDelivered} className={cx(btnPrimary, 'h-9 bg-emerald-600 hover:bg-emerald-700')}>
                <Icon name="task_alt" className="text-[17px]" />
                {t('Delivered', 'ដល់ហើយ')}
              </button>
            </>
          )}
          {tab === 'notReceived' && (
            <>
              <button type="button" onClick={onDelivered} className={cx(btnSecondary, 'h-9')}>
                <Icon name="task_alt" className="text-[17px]" />
                {t('Delivered', 'ដល់ហើយ')}
              </button>
              <button type="button" onClick={onSend} className={cx(btnPrimary, 'h-9')}>
                <Icon name="replay" className="text-[17px]" />
                {t('Send again', 'ផ្ញើម្តងទៀត')}
              </button>
            </>
          )}
          {tab === 'delivered' && (
            <button type="button" onClick={onOpen} className={cx(btnSecondary, 'h-9')}>
              {t('Open', 'បើក')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function SendModal({ list, edit, couriers, onClose, onDone }: { list: Delivery[]; edit: boolean; couriers: string[]; onClose: () => void; onDone: () => void }) {
  const { km, t } = useI18n();
  const first = list[0];
  const [method, setMethod] = useState<Method>(first?.deliveryMethod ?? 'DRIVER');
  const [courier, setCourier] = useState(first?.courierName ?? '');
  const [tracking, setTracking] = useState(first?.trackingNumber ?? '');
  const [driver, setDriver] = useState(first?.driverName ?? '');
  const [driverPhone, setDriverPhone] = useState(first?.driverPhone ?? '');
  const [expected, setExpected] = useState(first?.expectedAt ? new Date(new Date(first.expectedAt).getTime() + 7 * 3600_000).toISOString().slice(0, 10) : localYmd(1));
  const [saving, setSaving] = useState(false);
  const many = list.length > 1;
  const suggestions = [...new Set([...couriers, ...COMMON_COURIERS])];

  const submit = async () => {
    setSaving(true);
    const delivery = {
      method,
      courierName: method === 'COURIER' || method === 'TAXI' ? courier.trim() || null : null,
      trackingNumber: many ? null : tracking.trim() || null,
      driverName: method === 'DRIVER' || method === 'TAXI' ? driver.trim() || null : null,
      driverPhone: method === 'DRIVER' || method === 'TAXI' ? driverPhone.trim() || null : null,
      expectedDate: method === 'PICKUP' ? null : expected || null,
    };
    let ok = 0;
    const errors: string[] = [];
    for (const r of list) {
      try {
        if (edit) await api(`/commerce/orders/${r.id}/delivery`, { method: 'PATCH', body: delivery });
        else if (method === 'PICKUP') await api(`/commerce/orders/${r.id}/picked-up`, { method: 'POST', body: {} });
        else
          await api(`/commerce/orders/${r.id}/status`, {
            method: 'POST',
            body: { status: 'SENT', delivery, idempotencyKey: `deliv-send:${r.id}:${r.deliveryAttempts}` },
          });
        ok++;
      } catch (e) {
        errors.push(`${r.orderNumber}: ${errorMessage(e)}`);
      }
    }
    setSaving(false);
    if (ok) toast.success(edit ? t('Delivery details saved', 'បានរក្សាទុកព័ត៌មានដឹក') : t(`${ok} order(s) on the way`, `${ok} ការបញ្ជាទិញកំពុងដឹក`));
    if (errors.length) toast.error(errors[0]);
    if (ok) onDone();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={edit ? t(`Delivery of ${first.orderNumber}`, `ការដឹក ${first.orderNumber}`) : many ? t(`Send ${list.length} orders`, `ផ្ញើ ${list.length} ការបញ្ជាទិញ`) : t(`Send ${first.orderNumber}`, `ផ្ញើ ${first.orderNumber}`)}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={btnSecondary} onClick={onClose}>
            {t('Cancel', 'បោះបង់')}
          </button>
          <button type="button" className={btnPrimary} disabled={saving} onClick={() => void submit()}>
            <Icon name={edit ? 'save' : 'local_shipping'} className="text-[18px]" />
            {edit ? t('Save', 'រក្សាទុក') : method === 'PICKUP' ? t('Mark picked up', 'កត់ថាបានមកយក') : t('Mark as sent', 'កត់ថាបានផ្ញើ')}
          </button>
        </div>
      }
    >
      <div className={cx('space-y-3.5', km && 'font-khmer')}>
        {!many && (first.customerAddress || first.collectOnDelivery > 0) && (
          <div className="rounded-xl bg-slate-50 px-3 py-2 text-[13px] text-slate-700">
            <div className="font-semibold">{first.customerName}{first.customerPhone ? ` · ${first.customerPhone}` : ''}</div>
            {first.customerAddress && <div>{first.customerAddress}</div>}
            {first.collectOnDelivery > 0 && <div className="mt-0.5 font-bold text-amber-700">{t(`Collect ${money(first.collectOnDelivery)} on delivery`, `ប្រមូល ${money(first.collectOnDelivery)} ពេលដល់`)}</div>}
          </div>
        )}
        <div>
          <Label>{t('How does it go?', 'ដឹកដោយរបៀបណា?')}</Label>
          <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {METHODS.filter((m) => !edit || m.key !== 'PICKUP').map((m) => (
              <button
                key={m.key}
                type="button"
                onClick={() => setMethod(m.key)}
                className={cx(
                  'flex flex-col items-center gap-1 rounded-xl border px-2 py-2.5 text-[12.5px] font-semibold transition',
                  method === m.key ? 'border-blue-500 bg-blue-50 text-blue-800 ring-2 ring-blue-200' : 'border-slate-200 text-slate-600 hover:bg-slate-50',
                )}
              >
                <Icon name={m.icon} className="text-[22px]" />
                {km ? m.km : m.en}
              </button>
            ))}
          </div>
        </div>
        {(method === 'COURIER' || method === 'TAXI') && (
          <div>
            <Label>{method === 'COURIER' ? t('Courier company', 'ក្រុមហ៊ុនដឹក') : t('Taxi / app', 'តាក់ស៊ី / កម្មវិធី')}</Label>
            <input list="courier-list" value={courier} onChange={(e) => setCourier(e.target.value)} placeholder="J&T Express, Vireak Buntham, Grab…" className={inputCls} />
            <datalist id="courier-list">
              {suggestions.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </div>
        )}
        {(method === 'DRIVER' || method === 'TAXI') && (
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label>{t('Driver name', 'ឈ្មោះអ្នកដឹក')}</Label>
              <input value={driver} onChange={(e) => setDriver(e.target.value)} className={inputCls} />
            </div>
            <div>
              <Label>{t('Driver phone', 'ទូរស័ព្ទអ្នកដឹក')}</Label>
              <input value={driverPhone} onChange={(e) => setDriverPhone(e.target.value)} inputMode="tel" className={inputCls} />
            </div>
          </div>
        )}
        {method !== 'PICKUP' && (
          <div className="grid grid-cols-2 gap-3">
            {!many && (
              <div>
                <Label>{t('Tracking number', 'លេខតាមដាន')}</Label>
                <input value={tracking} onChange={(e) => setTracking(e.target.value)} placeholder={t('Optional', 'មិនបាច់ក៏បាន')} className={cx(inputCls, 'font-code-mono')} />
              </div>
            )}
            <div>
              <Label>{t('Should arrive by', 'គួរដល់ត្រឹម')}</Label>
              <input type="date" value={expected} min={localYmd(0)} onChange={(e) => setExpected(e.target.value)} className={inputCls} />
              <div className="mt-1 flex gap-1">
                {[
                  [0, t('Today', 'ថ្ងៃនេះ')],
                  [1, t('Tomorrow', 'ស្អែក')],
                  [3, t('3 days', '៣ ថ្ងៃ')],
                ].map(([n, l]) => (
                  <button key={String(n)} type="button" onClick={() => setExpected(localYmd(Number(n)))} className="rounded-lg bg-slate-100 px-2 py-0.5 text-[11.5px] font-semibold text-slate-600 hover:bg-slate-200">
                    {l}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}
        {!edit && method !== 'PICKUP' && (
          <p className="text-[12px] text-slate-500">{t('Stock is taken out now if it was not yet. The order stays on the list until it is marked Delivered.', 'ស្តុកនឹងកាត់ឥឡូវ ប្រសិនបើមិនទាន់។ ការបញ្ជាទិញនៅក្នុងបញ្ជីរហូតដល់កត់ថា «ដល់ហើយ»។')}</p>
        )}
      </div>
    </Modal>
  );
}

function ReceivedModal({ r, onClose, onDone }: { r: Delivery; onClose: () => void; onDone: () => void }) {
  const { km, t } = useI18n();
  const [source, setSource] = useState(r.deliveryMethod === 'COURIER' ? 'COURIER' : 'PHONE');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    setSaving(true);
    try {
      await api(`/commerce/orders/${r.id}/status`, {
        method: 'POST',
        body: { status: 'RECEIVED', confirmationSource: source, confirmationOrigin: source === 'COURIER' ? 'COURIER_EVIDENCE' : 'SELLER_RECORDED', notes: notes.trim() || undefined, idempotencyKey: `deliv-recv:${r.id}:${r.deliveryAttempts}` },
      });
      toast.success(t(`${r.orderNumber} delivered`, `${r.orderNumber} បានដឹកដល់`));
      onDone();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={t(`${r.orderNumber} delivered`, `${r.orderNumber} បានដឹកដល់`)}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={btnSecondary} onClick={onClose}>
            {t('Cancel', 'បោះបង់')}
          </button>
          <button type="button" className={cx(btnPrimary, 'bg-emerald-600 hover:bg-emerald-700')} disabled={saving} onClick={() => void submit()}>
            <Icon name="task_alt" className="text-[18px]" />
            {t('Confirm delivered', 'បញ្ជាក់ថាដល់')}
          </button>
        </div>
      }
    >
      <div className={cx('space-y-3', km && 'font-khmer')}>
        {r.collectOnDelivery > 0 && (
          <div className="rounded-xl bg-amber-50 px-3 py-2 text-[13px] font-semibold text-amber-900">
            {t(`${money(r.collectOnDelivery)} is still unpaid — record the cash in the order once the driver brings it.`, `${money(r.collectOnDelivery)} មិនទាន់បង់ — កត់ត្រាប្រាក់ក្នុងការបញ្ជាទិញ ពេលអ្នកដឹកយកមក។`)}
          </div>
        )}
        <div>
          <Label>{t('How do you know it arrived?', 'ដឹងថាដល់ដោយរបៀបណា?')}</Label>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {SOURCES.map((s) => (
              <button
                key={s.key}
                type="button"
                onClick={() => setSource(s.key)}
                className={cx('rounded-xl border px-3 py-1.5 text-[13px] font-semibold', source === s.key ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : 'border-slate-200 text-slate-600')}
              >
                {km ? s.km : s.en}
              </button>
            ))}
          </div>
        </div>
        <div>
          <Label>{t('Note', 'កំណត់ចំណាំ')}</Label>
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder={t('Optional', 'មិនបាច់ក៏បាន')} className={inputCls} />
        </div>
      </div>
    </Modal>
  );
}

function FailedModal({ r, onClose, onDone }: { r: Delivery; onClose: () => void; onDone: () => void }) {
  const { km, t } = useI18n();
  const REASONS = km
    ? ['ទាក់ទងអតិថិជនមិនបាន', 'អាសយដ្ឋានខុស', 'អតិថិជនបដិសេធ', 'អតិថិជនមិននៅផ្ទះ', 'ក្រុមហ៊ុនដឹកបាត់អីវ៉ាន់']
    : ['Could not reach the customer', 'Wrong address', 'Customer refused', 'Customer not home', 'Courier lost the parcel'];
  const [reason, setReason] = useState(REASONS[0]);
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    setSaving(true);
    try {
      await api(`/commerce/orders/${r.id}/status`, { method: 'POST', body: { status: 'NOT_RECEIVED', notes: reason.trim(), idempotencyKey: `deliv-fail:${r.id}:${r.deliveryAttempts}` } });
      toast.success(t('Marked not received — send it again when ready', 'បានកត់ថាមិនបានទទួល — ផ្ញើម្តងទៀតពេលរួចរាល់'));
      onDone();
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      title={t(`${r.orderNumber} not received`, `${r.orderNumber} មិនបានទទួល`)}
      footer={
        <div className="flex justify-end gap-2">
          <button type="button" className={btnSecondary} onClick={onClose}>
            {t('Cancel', 'បោះបង់')}
          </button>
          <button type="button" className={cx(btnPrimary, 'bg-red-600 hover:bg-red-700')} disabled={saving || !reason.trim()} onClick={() => void submit()}>
            {t('Mark not received', 'កត់ថាមិនបានទទួល')}
          </button>
        </div>
      }
    >
      <div className={cx('space-y-2', km && 'font-khmer')}>
        <Label>{t('What happened?', 'មានបញ្ហាអ្វី?')}</Label>
        <div className="flex flex-wrap gap-1.5">
          {REASONS.map((x) => (
            <button key={x} type="button" onClick={() => setReason(x)} className={cx('rounded-xl border px-3 py-1.5 text-[13px] font-semibold', reason === x ? 'border-red-400 bg-red-50 text-red-800' : 'border-slate-200 text-slate-600')}>
              {x}
            </button>
          ))}
        </div>
        <input value={reason} onChange={(e) => setReason(e.target.value)} className={inputCls} />
      </div>
    </Modal>
  );
}
