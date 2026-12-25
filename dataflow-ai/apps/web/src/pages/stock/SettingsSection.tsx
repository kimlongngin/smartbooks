import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EmptyState, ErrorState, Icon, Modal, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtInt } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast } from '@/stores';
import { WAREHOUSE_TYPE_LABEL, btnDanger, btnPrimary, btnSecondary, cardCls, Field, fieldCls, money, useCompanyRole, type Branch, type TransferPolicy, type Warehouse } from './stockShared';

export function SettingsSection() {
  const { t } = useI18n();
  const { isManager } = useCompanyRole();
  return (
    <div className="flex flex-col gap-4">
      {!isManager && (
        <p className="rounded-xl bg-slate-50 p-3 text-[13px] text-slate-600">
          <Icon name="lock" className="mr-1 align-middle text-[16px]" />
          {t('Only owners and admins can change warehouses and approval policies.', 'មានតែម្ចាស់ និងអ្នកគ្រប់គ្រងប៉ុណ្ណោះអាចកែឃ្លាំង និងគោលការណ៍។')}
        </p>
      )}
      <WarehousesCard />
      <PoliciesCard />
    </div>
  );
}

// ───────────────────────── Warehouses ─────────────────────────

type WhForm = { id?: string; code: string; name: string; type: 'MAIN' | 'STORE' | 'DAMAGED'; branchId: string; address: string };

function WarehousesCard() {
  const { t, km } = useI18n();
  const qc = useQueryClient();
  const { company, isManager } = useCompanyRole();
  const [form, setForm] = useState<WhForm | null>(null);
  const q = useQuery({
    queryKey: ['stock', 'warehouses', company?.id, 'all'],
    queryFn: () => api<{ items: Warehouse[] }>('/commerce/warehouses', { query: { includeInactive: true } }),
    enabled: Boolean(company?.id),
  });
  const toggle = useMutation({
    mutationFn: (w: Warehouse) => api(`/commerce/warehouses/${w.id}`, { method: 'PATCH', body: { isActive: !w.isActive } }),
    onSuccess: () => {
      toast.success(t('Warehouse updated', 'បានធ្វើបច្ចុប្បន្នភាពឃ្លាំង'));
      qc.invalidateQueries({ queryKey: ['stock'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <section className={cardCls}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-4">
        <div>
          <h2 className="text-base font-bold text-slate-900">{t('Warehouses', 'ឃ្លាំង')}</h2>
          <p className="text-[12px] text-slate-500">{t('Each warehouse can belong to a branch. “In Transit” is managed by the system.', 'ឃ្លាំងនីមួយៗអាចភ្ជាប់នឹងសាខា។ “កំពុងដឹក” គ្រប់គ្រងដោយប្រព័ន្ធ។')}</p>
        </div>
        {isManager && (
          <button type="button" className={btnPrimary} onClick={() => setForm({ code: '', name: '', type: 'STORE', branchId: '', address: '' })}>
            <Icon name="add" className="text-[18px]" /> {t('Add warehouse', 'បន្ថែមឃ្លាំង')}
          </button>
        )}
      </div>
      {q.isError ? (
        <div className="p-4">
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </div>
      ) : !q.data ? (
        <div className="space-y-2 p-4">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-10" />
          ))}
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[760px] text-sm">
            <thead>
              <tr className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500">
                <th className="px-4 py-2.5">{t('Code', 'កូដ')}</th>
                <th className="px-3 py-2.5">{t('Name', 'ឈ្មោះ')}</th>
                <th className="px-3 py-2.5">{t('Type', 'ប្រភេទ')}</th>
                <th className="px-3 py-2.5">{t('Branch', 'សាខា')}</th>
                <th className="px-3 py-2.5 text-right">{t('Units', 'ឯកតា')}</th>
                <th className="px-3 py-2.5 text-right">{t('Value', 'តម្លៃ')}</th>
                <th className="px-3 py-2.5">{t('Status', 'ស្ថានភាព')}</th>
                <th className="px-3 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {q.data!.items.map((w) => (
                <tr key={w.id} className={cx('border-t border-slate-100', !w.isActive && 'opacity-60')}>
                  <td className="px-4 py-2.5 font-mono font-semibold">{w.code}</td>
                  <td className="px-3 py-2.5">
                    <div className="font-semibold text-slate-900">{w.name}</div>
                    {w.address && <div className="text-[11px] text-slate-500">{w.address}</div>}
                  </td>
                  <td className="px-3 py-2.5">{km ? WAREHOUSE_TYPE_LABEL[w.type].km : WAREHOUSE_TYPE_LABEL[w.type].en}</td>
                  <td className="px-3 py-2.5">{w.branch?.name ?? <span className="text-slate-400">—</span>}</td>
                  <td className="px-3 py-2.5 text-right font-mono">{fmtInt(w.stats.totalUnits)}</td>
                  <td className="px-3 py-2.5 text-right font-mono">{money(w.stats.valuation)}</td>
                  <td className="px-3 py-2.5">
                    <span className={cx('rounded-full px-2 py-0.5 text-[11px] font-semibold', w.isActive ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500')}>
                      {w.isActive ? t('Active', 'សកម្ម') : t('Inactive', 'អសកម្ម')}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    {isManager && w.type !== 'TRANSIT' && (
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          className="rounded-lg px-2 py-1 text-[12px] font-semibold text-blue-700 hover:bg-blue-50"
                          onClick={() => setForm({ id: w.id, code: w.code, name: w.name, type: w.type as WhForm['type'], branchId: w.branchId ?? '', address: w.address ?? '' })}
                        >
                          {t('Edit', 'កែ')}
                        </button>
                        <button type="button" className="rounded-lg px-2 py-1 text-[12px] font-semibold text-slate-600 hover:bg-slate-100" disabled={toggle.isPending} onClick={() => toggle.mutate(w)}>
                          {w.isActive ? t('Deactivate', 'បិទ') : t('Reactivate', 'បើកវិញ')}
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {form && <WarehouseModal initial={form} onClose={() => setForm(null)} />}
    </section>
  );
}

function WarehouseModal({ initial, onClose }: { initial: WhForm; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { company } = useCompanyRole();
  const [f, setF] = useState(initial);
  const branchesQ = useQuery({
    queryKey: ['stock', 'branches', company?.id],
    queryFn: () => api<{ items: Branch[] }>('/commerce/warehouses/branches'),
    enabled: Boolean(company?.id),
  });
  const save = useMutation({
    mutationFn: () => {
      const body = { code: f.code.trim(), name: f.name.trim(), type: f.type, branchId: f.branchId || null, address: f.address.trim() || null };
      return f.id ? api(`/commerce/warehouses/${f.id}`, { method: 'PATCH', body }) : api('/commerce/warehouses', { method: 'POST', body });
    },
    onSuccess: () => {
      toast.success(f.id ? t('Warehouse saved', 'បានរក្សាទុក') : t('Warehouse created', 'បានបង្កើតឃ្លាំង'));
      qc.invalidateQueries({ queryKey: ['stock'] });
      qc.invalidateQueries({ queryKey: ['commerce'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const valid = /^[A-Za-z0-9-]{1,24}$/.test(f.code.trim()) && f.name.trim().length >= 2;
  return (
    <Modal
      open
      onClose={onClose}
      title={f.id ? t('Edit warehouse', 'កែឃ្លាំង') : t('New warehouse', 'ឃ្លាំងថ្មី')}
      footer={
        <>
          <button type="button" className={btnSecondary} onClick={onClose}>
            {t('Cancel', 'បោះបង់')}
          </button>
          <button type="button" className={btnPrimary} disabled={!valid || save.isPending} onClick={() => save.mutate()}>
            {t('Save', 'រក្សាទុក')}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid grid-cols-3 gap-3">
          <Field label={t('Code', 'កូដ')} hint={t('Letters, digits, dashes', 'អក្សរ លេខ សញ្ញា -')}>
            <input className={cx(fieldCls, 'font-mono uppercase')} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} maxLength={24} />
          </Field>
          <div className="col-span-2">
            <Field label={t('Name', 'ឈ្មោះ')} hint={f.id ? t('Renaming updates past movements too.', 'ការប្តូរឈ្មោះនឹងកែប្រវត្តិផងដែរ។') : undefined}>
              <input className={fieldCls} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={80} />
            </Field>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('Type', 'ប្រភេទ')}>
            <select className={fieldCls} value={f.type} onChange={(e) => setF({ ...f, type: e.target.value as WhForm['type'] })}>
              <option value="MAIN">{t('Main warehouse', 'ឃ្លាំងមេ')}</option>
              <option value="STORE">{t('Store / shop', 'ហាង')}</option>
              <option value="DAMAGED">{t('Damaged goods', 'ទំនិញខូច')}</option>
            </select>
          </Field>
          <Field label={t('Branch', 'សាខា')}>
            <select className={fieldCls} value={f.branchId} onChange={(e) => setF({ ...f, branchId: e.target.value })}>
              <option value="">{t('No branch', 'គ្មានសាខា')}</option>
              {(branchesQ.data?.items ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.code} — {b.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label={t('Address', 'អាសយដ្ឋាន')}>
          <input className={fieldCls} value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} maxLength={300} />
        </Field>
      </div>
    </Modal>
  );
}

// ───────────────────────── Approval policies ─────────────────────────

const ROLES = ['OWNER', 'ADMIN', 'MEMBER'] as const;
type PolicyForm = {
  id?: string;
  name: string;
  isActive: boolean;
  priority: string;
  fromWarehouseId: string;
  toWarehouseId: string;
  minTotalValue: string;
  minTotalQty: string;
  approverRoles: string[];
  allowSelfApproval: boolean;
};

function PoliciesCard() {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { company, isManager } = useCompanyRole();
  const [form, setForm] = useState<PolicyForm | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<TransferPolicy | null>(null);
  const q = useQuery({
    queryKey: ['stock', 'policies', company?.id],
    queryFn: () => api<{ items: TransferPolicy[] }>('/commerce/stock-transfer-policies'),
    enabled: Boolean(company?.id),
  });
  const del = useMutation({
    mutationFn: (id: string) => api(`/commerce/stock-transfer-policies/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success(t('Policy deleted', 'បានលុបគោលការណ៍'));
      setConfirmDelete(null);
      qc.invalidateQueries({ queryKey: ['stock', 'policies'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  return (
    <section className={cardCls}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-4">
        <div>
          <h2 className="text-base font-bold text-slate-900">{t('Transfer approval policies', 'គោលការណ៍អនុម័តការផ្ទេរ')}</h2>
          <p className="text-[12px] text-slate-500">
            {t('A transfer needs approval when its value or quantity reaches a threshold. With no matching policy it is approved automatically.', 'ការផ្ទេរត្រូវការអនុម័តនៅពេលតម្លៃ ឬបរិមាណដល់កម្រិត។ បើគ្មានគោលការណ៍ត្រូវគ្នា នឹងអនុម័តស្វ័យប្រវត្តិ។')}
          </p>
        </div>
        {isManager && (
          <button
            type="button"
            className={btnPrimary}
            onClick={() => setForm({ name: '', isActive: true, priority: '100', fromWarehouseId: '', toWarehouseId: '', minTotalValue: '', minTotalQty: '', approverRoles: ['OWNER', 'ADMIN'], allowSelfApproval: false })}
          >
            <Icon name="add" className="text-[18px]" /> {t('Add policy', 'បន្ថែមគោលការណ៍')}
          </button>
        )}
      </div>
      {q.isError ? (
        <div className="p-4">
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        </div>
      ) : !q.data ? (
        <div className="space-y-2 p-4">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </div>
      ) : q.data!.items.length === 0 ? (
        <EmptyState icon="policy" title={t('No approval policy yet', 'មិនទាន់មានគោលការណ៍')} description={t('Every submitted transfer is approved automatically until you add one.', 'ការផ្ទេរទាំងអស់នឹងអនុម័តស្វ័យប្រវត្តិ រហូតដល់អ្នកបន្ថែមគោលការណ៍។')} />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-sm">
            <thead>
              <tr className="bg-slate-50 text-left text-[11px] uppercase tracking-wide text-slate-500">
                <th className="px-4 py-2.5">{t('Policy', 'គោលការណ៍')}</th>
                <th className="px-3 py-2.5">{t('Applies to', 'អនុវត្តលើ')}</th>
                <th className="px-3 py-2.5">{t('Needs approval when', 'ត្រូវការអនុម័តពេល')}</th>
                <th className="px-3 py-2.5">{t('Approvers', 'អ្នកអនុម័ត')}</th>
                <th className="px-3 py-2.5 text-right">{t('Priority', 'អាទិភាព')}</th>
                <th className="px-3 py-2.5" />
              </tr>
            </thead>
            <tbody>
              {q.data!.items.map((p) => (
                <tr key={p.id} className={cx('border-t border-slate-100', !p.isActive && 'opacity-60')}>
                  <td className="px-4 py-2.5">
                    <div className="font-semibold text-slate-900">{p.name}</div>
                    {!p.isActive && <div className="text-[11px] text-slate-500">{t('Inactive', 'អសកម្ម')}</div>}
                  </td>
                  <td className="px-3 py-2.5 text-[12px]">
                    {p.fromWarehouse?.name ?? t('Any warehouse', 'គ្រប់ឃ្លាំង')} → {p.toWarehouse?.name ?? t('any warehouse', 'គ្រប់ឃ្លាំង')}
                  </td>
                  <td className="px-3 py-2.5 text-[12px]">
                    {[p.minTotalValue != null && `${t('value', 'តម្លៃ')} ≥ ${money(p.minTotalValue)}`, p.minTotalQty != null && `${t('qty', 'ចំនួន')} ≥ ${fmtInt(p.minTotalQty)}`].filter(Boolean).join(t(' or ', ' ឬ ')) ||
                      t('always', 'ជានិច្ច')}
                  </td>
                  <td className="px-3 py-2.5 text-[12px]">
                    {p.approverRoles.join(' / ')}
                    {p.allowSelfApproval && <div className="text-amber-700">{t('Self-approval allowed', 'អាចអនុម័តខ្លួនឯង')}</div>}
                  </td>
                  <td className="px-3 py-2.5 text-right font-mono">{p.priority}</td>
                  <td className="px-3 py-2.5 text-right">
                    {isManager && (
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          className="rounded-lg px-2 py-1 text-[12px] font-semibold text-blue-700 hover:bg-blue-50"
                          onClick={() =>
                            setForm({
                              id: p.id,
                              name: p.name,
                              isActive: p.isActive,
                              priority: String(p.priority),
                              fromWarehouseId: p.fromWarehouseId ?? '',
                              toWarehouseId: p.toWarehouseId ?? '',
                              minTotalValue: p.minTotalValue?.toString() ?? '',
                              minTotalQty: p.minTotalQty?.toString() ?? '',
                              approverRoles: p.approverRoles,
                              allowSelfApproval: p.allowSelfApproval,
                            })
                          }
                        >
                          {t('Edit', 'កែ')}
                        </button>
                        <button type="button" className="rounded-lg px-2 py-1 text-[12px] font-semibold text-rose-600 hover:bg-rose-50" onClick={() => setConfirmDelete(p)}>
                          {t('Delete', 'លុប')}
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {form && <PolicyModal initial={form} onClose={() => setForm(null)} />}
      {confirmDelete && (
        <Modal
          open
          onClose={() => setConfirmDelete(null)}
          title={t('Delete policy?', 'លុបគោលការណ៍?')}
          footer={
            <>
              <button type="button" className={btnSecondary} onClick={() => setConfirmDelete(null)}>
                {t('Keep it', 'រក្សាទុក')}
              </button>
              <button type="button" className={btnDanger} disabled={del.isPending} onClick={() => del.mutate(confirmDelete.id)}>
                {t('Delete', 'លុប')}
              </button>
            </>
          }
        >
          <p className="text-sm text-slate-700">
            {t('“{name}” will stop applying to new transfers. Transfers already waiting keep their approval requirement. To pause it instead, edit it and untick Active.', '“{name}” នឹងឈប់អនុវត្តលើការផ្ទេរថ្មី។').replace('{name}', confirmDelete.name)}
          </p>
        </Modal>
      )}
    </section>
  );
}

function PolicyModal({ initial, onClose }: { initial: PolicyForm; onClose: () => void }) {
  const { t } = useI18n();
  const qc = useQueryClient();
  const { company } = useCompanyRole();
  const [f, setF] = useState(initial);
  const whQ = useQuery({
    queryKey: ['stock', 'warehouses', company?.id],
    queryFn: () => api<{ items: Warehouse[] }>('/commerce/warehouses'),
    enabled: Boolean(company?.id),
  });
  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: f.name.trim(),
        isActive: f.isActive,
        priority: Math.trunc(Number(f.priority) || 0),
        fromWarehouseId: f.fromWarehouseId || null,
        toWarehouseId: f.toWarehouseId || null,
        minTotalValue: f.minTotalValue === '' ? null : Number(f.minTotalValue),
        minTotalQty: f.minTotalQty === '' ? null : Math.trunc(Number(f.minTotalQty)),
        approverRoles: f.approverRoles,
        allowSelfApproval: f.allowSelfApproval,
      };
      return f.id ? api(`/commerce/stock-transfer-policies/${f.id}`, { method: 'PATCH', body }) : api('/commerce/stock-transfer-policies', { method: 'POST', body });
    },
    onSuccess: () => {
      toast.success(t('Policy saved', 'បានរក្សាទុកគោលការណ៍'));
      qc.invalidateQueries({ queryKey: ['stock', 'policies'] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const whs = (whQ.data?.items ?? []).filter((w) => w.type !== 'TRANSIT');
  const valid = f.name.trim().length >= 2 && f.approverRoles.length > 0 && (f.minTotalValue !== '' || f.minTotalQty !== '');
  return (
    <Modal
      open
      onClose={onClose}
      title={f.id ? t('Edit approval policy', 'កែគោលការណ៍') : t('New approval policy', 'គោលការណ៍ថ្មី')}
      footer={
        <>
          <button type="button" className={btnSecondary} onClick={onClose}>
            {t('Cancel', 'បោះបង់')}
          </button>
          <button type="button" className={btnPrimary} disabled={!valid || save.isPending} onClick={() => save.mutate()}>
            {t('Save', 'រក្សាទុក')}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label={t('Name', 'ឈ្មោះ')}>
          <input className={fieldCls} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} maxLength={120} placeholder={t('e.g. High-value transfers', 'ឧ. ការផ្ទេរតម្លៃខ្ពស់')} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('Needs approval at value ≥ ($)', 'តម្លៃ ≥ ($)')}>
            <input className={fieldCls} type="number" min={0} step="any" value={f.minTotalValue} onChange={(e) => setF({ ...f, minTotalValue: e.target.value })} />
          </Field>
          <Field label={t('…or total quantity ≥', '…ឬចំនួន ≥')}>
            <input className={fieldCls} type="number" min={1} value={f.minTotalQty} onChange={(e) => setF({ ...f, minTotalQty: e.target.value })} />
          </Field>
        </div>
        <p className="-mt-1 text-[11px] text-slate-500">{t('Fill at least one threshold. Use 0 to require approval for every transfer.', 'បំពេញយ៉ាងហោចណាស់មួយ។ ប្រើ 0 ដើម្បីតម្រូវការអនុម័តគ្រប់ការផ្ទេរ។')}</p>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('From warehouse', 'ពីឃ្លាំង')}>
            <select className={fieldCls} value={f.fromWarehouseId} onChange={(e) => setF({ ...f, fromWarehouseId: e.target.value })}>
              <option value="">{t('Any', 'គ្រប់ឃ្លាំង')}</option>
              {whs.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('To warehouse', 'ទៅឃ្លាំង')}>
            <select className={fieldCls} value={f.toWarehouseId} onChange={(e) => setF({ ...f, toWarehouseId: e.target.value })}>
              <option value="">{t('Any', 'គ្រប់ឃ្លាំង')}</option>
              {whs.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <fieldset>
          <legend className="mb-1 text-[12px] font-semibold text-slate-700">{t('Who can approve', 'អ្នកអាចអនុម័ត')}</legend>
          <div className="flex flex-wrap gap-3">
            {ROLES.map((r) => (
              <label key={r} className="inline-flex items-center gap-1.5 text-sm">
                <input
                  type="checkbox"
                  checked={f.approverRoles.includes(r)}
                  onChange={(e) => setF({ ...f, approverRoles: e.target.checked ? [...f.approverRoles, r] : f.approverRoles.filter((x) => x !== r) })}
                />
                {r === 'OWNER' ? t('Owner', 'ម្ចាស់') : r === 'ADMIN' ? t('Admin', 'អ្នកគ្រប់គ្រង') : t('Member', 'សមាជិក')}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="grid grid-cols-2 gap-3">
          <Field label={t('Priority (lower wins)', 'អាទិភាព (តូចឈ្នះ)')}>
            <input className={fieldCls} type="number" min={0} max={10000} value={f.priority} onChange={(e) => setF({ ...f, priority: e.target.value })} />
          </Field>
          <div className="flex flex-col justify-end gap-2 pb-1">
            <label className="inline-flex items-center gap-1.5 text-sm">
              <input type="checkbox" checked={f.isActive} onChange={(e) => setF({ ...f, isActive: e.target.checked })} /> {t('Active', 'សកម្ម')}
            </label>
            <label className="inline-flex items-center gap-1.5 text-sm">
              <input type="checkbox" checked={f.allowSelfApproval} onChange={(e) => setF({ ...f, allowSelfApproval: e.target.checked })} /> {t('Requester may approve own', 'អ្នកស្នើអាចអនុម័តខ្លួនឯង')}
            </label>
          </div>
        </div>
      </div>
    </Modal>
  );
}
