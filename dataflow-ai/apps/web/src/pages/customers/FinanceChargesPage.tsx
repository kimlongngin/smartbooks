import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { EmptyState, ErrorState, Icon, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany } from '@/stores';
import { Chip, Label, PageTitle, Panel, btnPrimary, btnSecondary, inputCls, money, shortDate } from './shared';

interface Preview {
  settings: { ratePct: number; minCharge: number; graceDays: number; defaultTermsDays: number };
  asOf: string;
  customers: { customerId: string; customerName: string; total: number; minApplied: boolean; lines: { orderId: string; orderNumber: string; dueDate: string; balance: number; days: number; charge: number }[] }[];
  total: number;
  canEdit: boolean;
}

/**
 * Payment terms (company default) and finance charges (QuickBooks "Assess Finance Charges"): interest on overdue
 * balances, made as a finance-charge invoice per customer (Dr A/R, Cr Other income).
 */
export default function FinanceChargesPage() {
  const { km, t } = useI18n();
  const company = useActiveCompany();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['customer-tools', 'finance-charges', company?.id], queryFn: () => api<Preview>('/commerce/customer-tools/finance-charges'), enabled: Boolean(company?.id) });
  const d = q.data;
  const [f, setF] = useState({ ratePct: '', minCharge: '', graceDays: '', defaultTermsDays: '0' });
  const [picked, setPicked] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (d) setF({ ratePct: String(d.settings.ratePct), minCharge: String(d.settings.minCharge), graceDays: String(d.settings.graceDays), defaultTermsDays: String(d.settings.defaultTermsDays) });
  }, [d?.settings.ratePct, d?.settings.minCharge, d?.settings.graceDays, d?.settings.defaultTermsDays]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = useMutation({
    mutationFn: () => api('/commerce/customer-tools/finance-charges/settings', { method: 'PUT', body: { ratePct: Number(f.ratePct) || 0, minCharge: Number(f.minCharge) || 0, graceDays: Number(f.graceDays) || 0, defaultTermsDays: Number(f.defaultTermsDays) || 0 } }),
    onSuccess: () => (toast.success(t('Saved', 'បានរក្សាទុក')), qc.invalidateQueries({ queryKey: ['customer-tools'] })),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const chosen = picked ?? new Set(d?.customers.map((c) => c.customerId) ?? []);
  const assess = useMutation({
    mutationFn: () => api<{ created: number; results: { name: string; ok: boolean; orderNumber?: string; error?: string }[] }>('/commerce/customer-tools/finance-charges/assess', { method: 'POST', body: { customerIds: [...chosen] } }),
    onSuccess: (r) => {
      toast.success(t(`${r.created} finance-charge invoices made`, `បានបង្កើតវិក្កយបត្រការប្រាក់ ${r.created}`));
      const bad = r.results.filter((x) => !x.ok);
      if (bad.length) toast.error(bad.map((b) => `${b.name}: ${b.error}`).join('\n'));
      setPicked(null);
      void qc.invalidateQueries({ queryKey: ['customer-tools'] });
      void qc.invalidateQueries({ queryKey: ['accounting'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const chosenTotal = d ? d.customers.filter((c) => chosen.has(c.customerId)).reduce((s, c) => s + c.total, 0) : 0;
  const dirty = d && (Number(f.ratePct) !== d.settings.ratePct || Number(f.minCharge) !== d.settings.minCharge || Number(f.graceDays) !== d.settings.graceDays || Number(f.defaultTermsDays) !== d.settings.defaultTermsDays);
  const canEdit = d?.canEdit ?? false;
  const monthly = (Number(f.ratePct) || 0) / 12;

  return (
    <UserShell breadcrumb={t('Terms & finance charges', 'លក្ខខណ្ឌ & ការប្រាក់')}>
      <div className="flex flex-col gap-4 py-5" style={km ? { fontFamily: "'Kantumruy Pro', Inter, sans-serif" } : undefined}>
        <PageTitle
          icon="percent"
          gradient="from-rose-500 to-orange-500"
          title={t('Payment terms & finance charges', 'លក្ខខណ្ឌបង់ប្រាក់ & ការប្រាក់')}
          subtitle={t('Set when invoices are due, and charge interest on balances that are paid late. Finance charges become a normal invoice on the customer’s account.', 'កំណត់ថ្ងៃត្រូវបង់ និងគិតការប្រាក់លើប្រាក់ដែលបង់យឺត។')}
          actions={
            <Link to="/app/customers/income-tracker" className={btnSecondary}>
              <Icon name="query_stats" className="text-[18px]" /> {t('Income Tracker', 'តាមដានចំណូល')}
            </Link>
          }
        />
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : !d ? (
          <Skeleton className="h-96 rounded-2xl" />
        ) : (
          <div className="grid gap-4 xl:grid-cols-[380px_1fr]">
            <Panel title={t('Settings', 'ការកំណត់')} icon="settings" className="self-start">
              <div className="flex flex-col gap-4">
                <div>
                  <Label hint={t('customers can have their own', 'អតិថិជនអាចមានផ្ទាល់ខ្លួន')}>{t('Default payment terms', 'លក្ខខណ្ឌបង់ប្រាក់លំនាំដើម')}</Label>
                  <div className="grid grid-cols-4 gap-1.5">
                    {['0', '7', '15', '30'].map((v) => (
                      <button key={v} type="button" disabled={!canEdit} onClick={() => setF((x) => ({ ...x, defaultTermsDays: v }))} className={cx('h-10 rounded-xl text-[13px] font-semibold transition', f.defaultTermsDays === v ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200')}>
                        {v === '0' ? t('On receipt', 'ពេលទទួល') : t(`Net ${v}`, `${v} ថ្ងៃ`)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="h-px bg-slate-100" />
                <div>
                  <Label hint={monthly ? t(`≈ ${monthly.toFixed(2)}% a month`, `≈ ${monthly.toFixed(2)}% ក្នុងមួយខែ`) : t('0 = off', '0 = បិទ')}>{t('Interest per year (%)', 'ការប្រាក់ក្នុងមួយឆ្នាំ (%)')}</Label>
                  <input className={inputCls} disabled={!canEdit} inputMode="decimal" value={f.ratePct} onChange={(e) => setF((x) => ({ ...x, ratePct: e.target.value.replace(/[^0-9.]/g, '') }))} placeholder="18" />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <Label>{t('Minimum charge $', 'អប្បបរមា $')}</Label>
                    <input className={inputCls} disabled={!canEdit} inputMode="decimal" value={f.minCharge} onChange={(e) => setF((x) => ({ ...x, minCharge: e.target.value.replace(/[^0-9.]/g, '') }))} />
                  </div>
                  <div>
                    <Label>{t('Grace days', 'ថ្ងៃអនុគ្រោះ')}</Label>
                    <input className={inputCls} disabled={!canEdit} inputMode="numeric" value={f.graceDays} onChange={(e) => setF((x) => ({ ...x, graceDays: e.target.value.replace(/\D/g, '') }))} />
                  </div>
                </div>
                <p className="rounded-xl bg-slate-50 px-3 py-2 text-[12px] text-slate-500">
                  {t('Charge = balance × yearly % × days late ÷ 365, counted from the due date (or the last charge). Finance charges are not charged interest again, and carry no VAT. Income goes to Other income (4300).', 'ការប្រាក់ = សមតុល្យ × % ក្នុងមួយឆ្នាំ × ថ្ងៃយឺត ÷ 365។ មិនគិតអាករ។ ចំណូលចូល ចំណូលផ្សេងៗ (4300)។')}
                </p>
                {canEdit ? (
                  <button type="button" className={btnPrimary} disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
                    <Icon name="save" className="text-[18px]" /> {t('Save settings', 'រក្សាទុក')}
                  </button>
                ) : (
                  <p className="text-[12px] text-slate-400">{t('Only an owner or admin can change these.', 'មានតែម្ចាស់ ឬអ្នកគ្រប់គ្រងអាចប្តូរ។')}</p>
                )}
              </div>
            </Panel>

            <Panel
              title={t(`Finance charges as of ${shortDate(d.asOf + 'T00:00:00')}`, `ការប្រាក់គិតត្រឹម ${shortDate(d.asOf + 'T00:00:00', true)}`)}
              icon="request_quote"
              right={
                canEdit &&
                d.customers.length > 0 && (
                  <button type="button" className={btnPrimary} disabled={!chosen.size || assess.isPending || d.settings.ratePct <= 0} onClick={() => window.confirm(t(`Charge ${chosen.size} customers ${money(chosenTotal)} in total?`, `គិតការប្រាក់អតិថិជន ${chosen.size} សរុប ${money(chosenTotal)}?`)) && assess.mutate()}>
                    <Icon name={assess.isPending ? 'progress_activity' : 'bolt'} className={cx('text-[18px]', assess.isPending && 'animate-spin')} /> {t(`Charge ${chosen.size} · ${money(chosenTotal)}`, `គិត ${chosen.size} · ${money(chosenTotal)}`)}
                  </button>
                )
              }
              bodyClass="p-0"
            >
              {d.settings.ratePct <= 0 ? (
                <EmptyState icon="percent" title={t('Finance charges are off', 'ការប្រាក់បានបិទ')} description={t('Set the interest per year on the left to see what overdue customers would be charged.', 'កំណត់ការប្រាក់ក្នុងមួយឆ្នាំនៅខាងឆ្វេង។')} />
              ) : d.customers.length === 0 ? (
                <EmptyState icon="celebration" title={t('Nothing to charge', 'គ្មានអ្វីត្រូវគិត')} description={t('No customer has an overdue balance past the grace days.', 'គ្មានអតិថិជនជំពាក់ហួសកំណត់។')} />
              ) : (
                <div className="divide-y divide-slate-100">
                  {d.customers.map((c) => (
                    <div key={c.customerId} className="px-4 py-3">
                      <label className="flex cursor-pointer items-center gap-3">
                        {canEdit && <input type="checkbox" className="h-4 w-4 accent-blue-600" checked={chosen.has(c.customerId)} onChange={(e) => { const n = new Set(chosen); if (e.target.checked) n.add(c.customerId); else n.delete(c.customerId); setPicked(n); }} />}
                        <span className="min-w-0 flex-1 text-[14px] font-bold text-slate-900">{c.customerName}</span>
                        {c.minApplied && <Chip tone="slate">{t('minimum', 'អប្បបរមា')}</Chip>}
                        <span className="font-metric-display text-[16px] font-bold tabular-nums text-rose-700">{money(c.total)}</span>
                      </label>
                      <div className="mt-1.5 flex flex-wrap gap-1.5 pl-7">
                        {c.lines.map((l) => (
                          <span key={l.orderId} className="rounded-lg bg-slate-50 px-2 py-1 text-[11px] text-slate-600">
                            <b className="font-code-mono">{l.orderNumber}</b> · {money(l.balance)} · {l.days} {t('days', 'ថ្ងៃ')} → <b className="text-rose-700">{money(l.charge)}</b>
                          </span>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Panel>
          </div>
        )}
      </div>
    </UserShell>
  );
}
