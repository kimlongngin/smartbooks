import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '@/lib/i18n';
import { Link, useLocation, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { ErrorState, Icon, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtInt } from '@/lib/format';
import { toast, useActiveCompany } from '@/stores';
import { LeadsSection } from './LeadsSection';
import { PipelineSection } from './PipelineSection';
import { CustomersSection, Customer360 } from './CustomersSection';
import { TasksSection } from './TasksSection';
import type { ProductWithUoms, UomItem } from '@/components/crm/LeadInterestEditor';
import { Field, LangProvider, SOURCE_LABEL, SectionTitle, Stat, btnPrimary, btnSecondary, cardCls, fieldCls, money, pillInput, stageLabel, useCrmMe, useLang, useT, type Stage } from './crmShared';

type Section = 'overview' | 'leads' | 'pipeline' | 'customers' | 'tasks' | 'settings';
const SECTIONS: { key: Section; label: string; icon: string; path: string }[] = [
  { key: 'overview', label: 'Overview', icon: 'insights', path: '/app/crm/overview' },
  { key: 'leads', label: 'Leads', icon: 'person_search', path: '/app/crm/leads' },
  { key: 'pipeline', label: 'Sales Pipeline', icon: 'view_kanban', path: '/app/crm/pipeline' },
  { key: 'customers', label: 'Customers', icon: 'groups', path: '/app/crm/customers' },
  { key: 'tasks', label: 'Tasks & Follow-ups', icon: 'task_alt', path: '/app/crm/tasks' },
  { key: 'settings', label: 'Settings', icon: 'tune', path: '/app/crm/settings' },
];

interface Overview {
  leads: { created: number; converted: number; conversionRatePct: number | null; byStatus: Record<string, number>; bySource: { source: string; leads: number; converted: number }[]; avgFirstResponseMinutes: number | null };
  pipeline: { openCount: number; openValue: number; weightedValue: number; byStage: { stageId: string; name: string; nameKm: string | null; kind: string; count: number; value: number }[] };
  outcomes: { wonCount: number; wonValue: number; lostCount: number; winRatePct: number | null };
  attributedSales: { ordersCount: number; orderValue: number; invoicedValue: number; cashCollected: number } | null;
  tasks: { open: number; overdue: number };
  salespeople: { userId: string; name: string; leads: number; converted: number; won: number; wonValue: number }[];
  formulas: Record<string, string>;
}

export default function CrmPage() {
  const loc = useLocation();
  const { customerId } = useParams();
  const { lang } = useI18n();
  const section: Section = useMemo(() => {
    const seg = loc.pathname.split('/')[3] as Section | undefined;
    return SECTIONS.some((s) => s.key === seg) ? seg! : 'overview';
  }, [loc.pathname]);

  return (
    <LangProvider value={lang}>
      <CrmInner section={section} customerId={customerId} lang={lang} />
    </LangProvider>
  );
}

function CrmInner({ section, customerId, lang }: { section: Section; customerId?: string; lang: 'en' | 'km' }) {
  const t = useT();
  const me = useCrmMe();
  const company = useActiveCompany();
  const ov = useQuery({ queryKey: ['crm', 'overview-hero', company?.id], queryFn: () => api<Overview>('/crm/overview'), staleTime: 30_000 });
  const visible = SECTIONS.filter((s) => s.key !== 'settings' || me.data?.viewer.canConfigure);

  return (
    <UserShell breadcrumb={t('CRM & Customers')}>
      <div className="mx-auto flex w-full max-w-[1440px] flex-col gap-4 px-4 py-4 lg:px-5" style={lang === 'km' ? { fontFamily: "'Kantumruy Pro', Inter, sans-serif" } : undefined}>
        <AdminHero
          icon="handshake"
          title={lang === 'km' ? 'CRM ឆ្លាតវៃ' : 'Smart CRM'}
          stats={
            ov.data
              ? [
                  { icon: 'person_search', label: `${t('New leads')} · 30d`, value: fmtInt(ov.data.leads.created) },
                  { icon: 'view_kanban', label: t('Open pipeline'), value: money(ov.data.pipeline.openValue) },
                  { icon: 'emoji_events', label: `${t('Won deals')} · 30d`, value: fmtInt(ov.data.outcomes.wonCount) },
                  { icon: 'alarm', label: t('Overdue'), value: fmtInt(ov.data.tasks.overdue) },
                ]
              : undefined
          }
        />

        {/* Phones only: on bigger screens the header tab row already shows these */}
        <nav className="flex flex-wrap items-center gap-1.5 rounded-2xl border border-slate-200 bg-white p-2 md:hidden" aria-label="CRM sections">
          {visible.map((s) => (
            <Link
              key={s.key}
              to={s.path}
              aria-current={section === s.key ? 'page' : undefined}
              className={cx(
                'inline-flex h-10 items-center gap-2 rounded-xl px-4 text-[13px] font-semibold transition-colors',
                section === s.key ? 'bg-blue-600 text-white' : 'bg-slate-50 text-slate-700 hover:bg-blue-50 hover:text-blue-700',
              )}
            >
              <Icon name={s.icon} className="text-[18px]" /> {t(s.label)}
            </Link>
          ))}
        </nav>

        {me.isError ? (
          <ErrorState error={me.error} onRetry={() => me.refetch()} />
        ) : section === 'customers' && customerId ? (
          <Customer360 id={customerId} />
        ) : section === 'leads' ? (
          <LeadsSection />
        ) : section === 'pipeline' ? (
          <PipelineSection />
        ) : section === 'customers' ? (
          <CustomersSection />
        ) : section === 'tasks' ? (
          <TasksSection />
        ) : section === 'settings' ? (
          <SettingsSection />
        ) : (
          <OverviewSection />
        )}
      </div>
    </UserShell>
  );
}

// ───────────────────────── Overview ─────────────────────────

function OverviewSection() {
  const t = useT();
  const lang = useLang();
  const me = useCrmMe();
  const [days, setDays] = useState(30);
  const [owner, setOwner] = useState('');
  const range = useMemo(() => {
    const to = new Date();
    return { from: new Date(to.getTime() - days * 86400_000).toISOString(), to: to.toISOString() };
  }, [days]);
  const q = useQuery({ queryKey: ['crm', 'overview', days, owner], queryFn: () => api<Overview>('/crm/overview', { query: { ...range, ownerUserId: owner || undefined } }) });

  if (q.isLoading)
    return (
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
          <Skeleton key={i} className="h-24" />
        ))}
      </div>
    );
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const d = q.data!;
  const maxStage = Math.max(1, ...d.pipeline.byStage.map((s) => s.value));
  const pct = (n: number | null) => (n === null ? '—' : `${n}%`);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Period" value={days} onChange={(e) => setDays(Number(e.target.value))} className={pillInput}>
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
          <option value={90}>Last 90 days</option>
          <option value={365}>Last 12 months</option>
        </select>
        {me.data?.viewer.seesAll && (
          <select aria-label={t('Owner')} value={owner} onChange={(e) => setOwner(e.target.value)} className={pillInput}>
            <option value="">All salespeople</option>
            {me.data.assignable.map((a) => (
              <option key={a.userId} value={a.userId}>
                {a.name}
              </option>
            ))}
          </select>
        )}
        {!me.data?.viewer.seesAll && <span className="text-[11px] text-slate-500">Showing your own records{me.data?.viewer.ledTeamIds.length ? ' and the teams you lead' : ''}.</span>}
      </div>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Stat icon="person_search" label={t('New leads')} value={fmtInt(d.leads.created)} hint={`${d.leads.converted} converted`} />
        <Stat icon="conversion_path" label={t('Lead conversion')} value={pct(d.leads.conversionRatePct)} tone="sky" hint={d.leads.avgFirstResponseMinutes !== null ? `first response ~${d.leads.avgFirstResponseMinutes < 120 ? `${d.leads.avgFirstResponseMinutes} min` : `${Math.round(d.leads.avgFirstResponseMinutes / 60)} h`}` : undefined} />
        <Stat icon="view_kanban" label={t('Open pipeline')} value={money(d.pipeline.openValue)} tone="amber" hint={`${d.pipeline.openCount} open · weighted ${money(d.pipeline.weightedValue)}`} />
        <Stat icon="emoji_events" label={t('Win rate')} value={pct(d.outcomes.winRatePct)} tone="emerald" hint={`${d.outcomes.wonCount} won (${money(d.outcomes.wonValue)}) · ${d.outcomes.lostCount} lost`} />
      </div>

      {d.attributedSales ? (
        <section className={cardCls}>
          <SectionTitle icon="receipt_long" title="Sales from CRM opportunities" right={<span className="text-[11px] text-slate-500">Separate figures — never added together</span>} />
          <div className="grid grid-cols-2 gap-3 p-4 xl:grid-cols-4">
            <Stat icon="shopping_cart" label="Orders from won deals" value={fmtInt(d.attributedSales.ordersCount)} tone="slate" />
            <Stat icon="sell" label="Order value" value={money(d.attributedSales.orderValue)} tone="indigo" hint="Ordered, not recognised revenue" />
            <Stat icon="description" label="Invoiced" value={money(d.attributedSales.invoicedValue)} tone="sky" />
            <Stat icon="payments" label="Cash collected" value={money(d.attributedSales.cashCollected)} tone="emerald" />
          </div>
        </section>
      ) : (
        <p className="text-[11px] text-slate-500">Order, invoice and cash figures are hidden for your role.</p>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <section className={cardCls}>
          <SectionTitle icon="stacked_bar_chart" title={t('Pipeline by stage')} right={<Link to="/app/crm/pipeline" className="text-xs font-bold text-indigo-700 hover:underline">Open Kanban</Link>} />
          <ul className="space-y-2.5 p-5">
            {d.pipeline.byStage
              .filter((s) => s.kind === 'OPEN')
              .map((s) => (
                <li key={s.stageId} className="text-xs">
                  <div className="mb-1 flex justify-between">
                    <span className="font-semibold text-slate-800">{stageLabel(s, lang)}</span>
                    <span className="text-slate-500">
                      {s.count} · {money(s.value)}
                    </span>
                  </div>
                  <div className="h-2.5 rounded-full bg-slate-100">
                    <div className="h-2.5 rounded-full bg-indigo-500" style={{ width: `${Math.max(s.value ? 3 : 0, (s.value / maxStage) * 100)}%` }} />
                  </div>
                </li>
              ))}
          </ul>
        </section>

        <section className={cardCls}>
          <SectionTitle icon="hub" title={t('Lead sources')} />
          {!d.leads.bySource.length ? (
            <p className="p-5 text-xs text-slate-500">No leads in this period.</p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="text-[11px] uppercase tracking-wide text-slate-500">
                <tr>
                  <th className="px-5 py-2">{t('Source')}</th>
                  <th className="px-5 py-2 text-right">Leads</th>
                  <th className="px-5 py-2 text-right">Converted</th>
                  <th className="px-5 py-2 text-right">Rate</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {d.leads.bySource.map((s) => (
                  <tr key={s.source}>
                    <td className="px-5 py-2 font-semibold">{SOURCE_LABEL[s.source] ?? s.source}</td>
                    <td className="px-5 py-2 text-right">{s.leads}</td>
                    <td className="px-5 py-2 text-right">{s.converted}</td>
                    <td className="px-5 py-2 text-right">{s.leads ? Math.round((s.converted / s.leads) * 100) : 0}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>

      <section className={cardCls}>
        <SectionTitle icon="leaderboard" title={t('Salesperson performance')} />
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-[11px] uppercase tracking-wide text-slate-500">
              <tr>
                <th className="px-5 py-2">Salesperson</th>
                <th className="px-5 py-2 text-right">Leads</th>
                <th className="px-5 py-2 text-right">Converted</th>
                <th className="px-5 py-2 text-right">Won</th>
                <th className="px-5 py-2 text-right">Won value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {d.salespeople.map((p) => (
                <tr key={p.userId}>
                  <td className="px-5 py-2 font-semibold">{p.name}</td>
                  <td className="px-5 py-2 text-right">{p.leads}</td>
                  <td className="px-5 py-2 text-right">{p.converted}</td>
                  <td className="px-5 py-2 text-right">{p.won}</td>
                  <td className="px-5 py-2 text-right font-bold">{money(p.wonValue)}</td>
                </tr>
              ))}
              {!d.salespeople.length && (
                <tr>
                  <td colSpan={5} className="px-5 py-4 text-center text-slate-500">
                    No activity in this period.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

// ───────────────────────── Settings (pipeline stages) ─────────────────────────

function SettingsSection() {
  const me = useCrmMe();
  const qc = useQueryClient();
  const [rows, setRows] = useState<(Omit<Stage, 'id' | 'sortOrder'> & { id?: string })[]>([]);
  useEffect(() => {
    if (me.data) setRows(me.data.stages.map(({ sortOrder: _s, ...r }) => r));
  }, [me.data]);
  const save = useMutation({
    mutationFn: () => api('/crm/pipeline/stages', { method: 'PUT', body: { stages: rows } }),
    onSuccess: () => (toast.success('Pipeline saved'), qc.invalidateQueries({ queryKey: ['crm'] })),
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!me.data) return <Skeleton className="h-64" />;
  if (!me.data.viewer.canConfigure) return <p className="text-xs text-slate-500">Only sales managers and company admins can change CRM settings.</p>;
  const set = (i: number, patch: Partial<(typeof rows)[number]>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const moveRow = (i: number, dir: -1 | 1) =>
    setRows((rs) => {
      const j = i + dir;
      if (j < 0 || j >= rs.length) return rs;
      const copy = [...rs];
      [copy[i], copy[j]] = [copy[j], copy[i]];
      return copy;
    });

  return (
    <div className="space-y-5">
    <section className={cardCls}>
      <SectionTitle icon="view_kanban" title="Pipeline stages" right={<span className="text-[11px] text-slate-500">Needs ≥1 open stage, exactly one Won and one Lost</span>} />
      <div className="space-y-2 p-5">
        {rows.map((r, i) => (
          <div key={r.id ?? `new-${i}`} className="grid grid-cols-12 items-end gap-2 rounded-2xl bg-slate-50 p-3">
            <div className="col-span-1 flex flex-col">
              <button type="button" className="text-slate-500 hover:text-slate-900 disabled:opacity-30" disabled={i === 0} onClick={() => moveRow(i, -1)} aria-label="Move up">
                <Icon name="keyboard_arrow_up" className="text-[18px]" />
              </button>
              <button type="button" className="text-slate-500 hover:text-slate-900 disabled:opacity-30" disabled={i === rows.length - 1} onClick={() => moveRow(i, 1)} aria-label="Move down">
                <Icon name="keyboard_arrow_down" className="text-[18px]" />
              </button>
            </div>
            <Field label="Name" className="col-span-3">
              <input className={fieldCls} value={r.name} onChange={(e) => set(i, { name: e.target.value })} />
            </Field>
            <Field label="ឈ្មោះ (ខ្មែរ)" className="col-span-2">
              <input className={fieldCls} value={r.nameKm ?? ''} onChange={(e) => set(i, { nameKm: e.target.value })} />
            </Field>
            <Field label="Probability %" className="col-span-1">
              <input className={fieldCls} type="number" min={0} max={100} value={r.probabilityPct} onChange={(e) => set(i, { probabilityPct: Math.min(100, Math.max(0, Number(e.target.value) || 0)) })} />
            </Field>
            <Field label="Kind" className="col-span-2">
              <select className={fieldCls} value={r.kind} onChange={(e) => set(i, { kind: e.target.value as Stage['kind'] })}>
                <option value="OPEN">Open</option>
                <option value="WON">Won</option>
                <option value="LOST">Lost</option>
              </select>
            </Field>
            <Field label="To enter this stage" className="col-span-2">
              <select className={fieldCls} value={r.requirement} onChange={(e) => set(i, { requirement: e.target.value as Stage['requirement'] })}>
                <option value="NONE">No requirement</option>
                <option value="QUOTATION">Needs a quotation</option>
                <option value="OUTCOME">Needs order or outcome note</option>
                <option value="LOSS_REASON">Needs a loss reason</option>
              </select>
            </Field>
            <button type="button" className="col-span-1 mb-1 text-slate-400 hover:text-rose-600" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))} aria-label={`Remove ${r.name}`}>
              <Icon name="delete" className="text-[18px]" />
            </button>
          </div>
        ))}
        <div className="flex justify-between pt-2">
          <button type="button" className={btnSecondary} onClick={() => setRows((rs) => [...rs.slice(0, -2), { name: 'New stage', nameKm: null, probabilityPct: 50, kind: 'OPEN', requirement: 'NONE' }, ...rs.slice(-2)])}>
            <Icon name="add" className="text-[16px]" /> Add stage
          </button>
          <button type="button" className={btnPrimary} disabled={save.isPending} onClick={() => save.mutate()}>
            Save pipeline
          </button>
        </div>
        <p className="text-[11px] text-slate-500">A stage that still holds opportunities cannot be removed — move them first. Renaming keeps every opportunity in place.</p>
      </div>
    </section>

    <UomAndConversionsSettings />
  </div>
  );
}

function UomAndConversionsSettings() {
  const qc = useQueryClient();
  const uomsQ = useQuery({
    queryKey: ['crm', 'uoms', 'all'],
    queryFn: () => api<{ items: UomItem[] }>('/crm/uoms?includeInactive=true'),
  });
  const prodsQ = useQuery({
    queryKey: ['crm', 'product-uoms'],
    queryFn: () => api<{ items: ProductWithUoms[] }>('/crm/product-uoms'),
  });

  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newNameKm, setNewNameKm] = useState('');
  const [newCategory, setNewCategory] = useState('COUNT');

  const [convProdId, setConvProdId] = useState('');
  const [convUom, setConvUom] = useState('box');
  const [convBaseQty, setConvBaseQty] = useState('12');
  const [convOverridePrice, setConvOverridePrice] = useState('');

  const addUomMut = useMutation({
    mutationFn: () =>
      api('/crm/uoms', {
        method: 'POST',
        body: { code: newCode.trim(), name: newName.trim(), nameKm: newNameKm.trim() || null, category: newCategory },
      }),
    onSuccess: () => {
      toast.success('Unit added');
      setNewCode('');
      setNewName('');
      setNewNameKm('');
      qc.invalidateQueries({ queryKey: ['crm', 'uoms'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const toggleUomMut = useMutation({
    mutationFn: ({ id, isActive }: { id: string; isActive: boolean }) => api(`/crm/uoms/${id}`, { method: 'PATCH', body: { isActive } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['crm', 'uoms'] }),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const saveConvMut = useMutation({
    mutationFn: () =>
      api('/crm/product-uoms', {
        method: 'POST',
        body: {
          productId: convProdId,
          uomCode: convUom,
          baseQty: Number(convBaseQty),
          overridePrice: convOverridePrice.trim() ? Number(convOverridePrice) : null,
        },
      }),
    onSuccess: () => {
      toast.success('Packaging conversion saved');
      setConvOverridePrice('');
      qc.invalidateQueries({ queryKey: ['crm', 'product-uoms'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const delConvMut = useMutation({
    mutationFn: (id: string) => api(`/crm/product-uoms/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Conversion removed');
      qc.invalidateQueries({ queryKey: ['crm', 'product-uoms'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const uoms = uomsQ.data?.items ?? [];
  const prods = prodsQ.data?.items ?? [];
  const selectedProd = prods.find((p) => p.id === convProdId);

  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
      {/* Units of Measure Manager */}
      <section className={cardCls}>
        <SectionTitle icon="straighten" title="Units of Measure (UOM)" />
        <div className="space-y-4 p-5 text-xs">
          <p className="text-slate-500">
            Manage available units shared across CRM Leads, Quotations, and Inventory (pcs, box, carton, pack, bottle, kg, g, L, mL, set, pair, hour, service).
          </p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <input value={newCode} onChange={(e) => setNewCode(e.target.value)} placeholder="Code (e.g. tray)" className={fieldCls} />
            <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Name (e.g. Tray)" className={fieldCls} />
            <input value={newNameKm} onChange={(e) => setNewNameKm(e.target.value)} placeholder="Khmer (optional)" className={fieldCls} />
            <div className="flex gap-1.5">
              <select value={newCategory} onChange={(e) => setNewCategory(e.target.value)} className={fieldCls}>
                <option value="COUNT">Count</option>
                <option value="PACKAGING">Packaging</option>
                <option value="WEIGHT">Weight</option>
                <option value="VOLUME">Volume</option>
                <option value="TIME">Time</option>
                <option value="SERVICE">Service</option>
              </select>
              <button
                type="button"
                disabled={!newCode.trim() || !newName.trim() || addUomMut.isPending}
                onClick={() => addUomMut.mutate()}
                className={btnPrimary}
              >
                Add
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {uoms.map((u) => (
              <button
                key={u.id}
                type="button"
                onClick={() => toggleUomMut.mutate({ id: u.id, isActive: !u.isActive })}
                className={cx(
                  'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11px] font-semibold transition-colors',
                  u.isActive ? 'border-blue-200 bg-blue-50 text-blue-800 hover:bg-blue-100' : 'border-slate-200 bg-slate-100 text-slate-400 line-through',
                )}
                title={u.isActive ? 'Click to disable' : 'Click to enable'}
              >
                <span className="font-code-mono font-bold">{u.code}</span>
                <span>{u.name}</span>
                {u.nameKm && <span className="font-khmer opacity-75">({u.nameKm})</span>}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Product Packaging Conversions Manager */}
      <section className={cardCls}>
        <SectionTitle icon="inventory" title="Product Packaging Conversions" />
        <div className="space-y-4 p-5 text-xs">
          <p className="text-slate-500">
            Define product-specific conversions (e.g. 1 box = 24 bottles) so selecting a packaging UOM automatically calculates price & base quantity.
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Field label="Product">
              <select value={convProdId} onChange={(e) => setConvProdId(e.target.value)} className={fieldCls}>
                <option value="">Select product…</option>
                {prods.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.sku} · base: {p.unit})
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Packaging Unit">
              <select value={convUom} onChange={(e) => setConvUom(e.target.value)} className={fieldCls}>
                {uoms.filter((u) => u.isActive).map((u) => (
                  <option key={u.code} value={u.code}>
                    {u.code} ({u.name}{u.nameKm ? ` · ${u.nameKm}` : ''})
                  </option>
                ))}
              </select>
            </Field>
            <Field label={`Base Units per 1 ${convUom} (${selectedProd?.unit ?? 'base unit'})`}>
              <input type="number" min={0.01} step="any" value={convBaseQty} onChange={(e) => setConvBaseQty(e.target.value)} className={fieldCls} />
            </Field>
            <Field label="Optional Packaging Price Override ($)">
              <input
                type="number"
                min={0}
                step="any"
                value={convOverridePrice}
                onChange={(e) => setConvOverridePrice(e.target.value)}
                placeholder="Auto = base price × qty"
                className={fieldCls}
              />
            </Field>
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              disabled={!convProdId || !Number(convBaseQty) || saveConvMut.isPending}
              onClick={() => saveConvMut.mutate()}
              className={btnPrimary}
            >
              Save Conversion
            </button>
          </div>

          <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            {prods.flatMap((p) => p.uomConversions.map((c) => ({ p, c }))).length === 0 ? (
              <div className="p-3 text-center text-slate-400">No product packaging conversions configured yet.</div>
            ) : (
              prods
                .flatMap((p) => p.uomConversions.map((c) => ({ p, c })))
                .map(({ p, c }) => (
                  <div key={c.id} className="flex items-center justify-between gap-2 px-3 py-2">
                    <div>
                      <span className="font-bold text-slate-900">{p.name}</span>:{' '}
                      <span className="font-code-mono font-semibold text-blue-700">
                        1 {c.uomCode} = {c.baseQty} {p.unit}
                      </span>
                      {c.overridePrice !== null && (
                        <span className="ml-2 text-emerald-700">(Price: ${c.overridePrice.toFixed(2)})</span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => delConvMut.mutate(c.id)}
                      className="rounded p-1 text-rose-600 hover:bg-rose-50"
                      title="Remove conversion"
                    >
                      <Icon name="delete" className="text-[15px]" />
                    </button>
                  </div>
                ))
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
