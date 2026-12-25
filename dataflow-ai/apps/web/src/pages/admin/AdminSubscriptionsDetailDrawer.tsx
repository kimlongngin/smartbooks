import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ErrorState, Icon, Skeleton, StatusPill } from '@/components/ui';
import { api } from '@/lib/api';
import { cx, fmtBytes, fmtInt, relativeTime } from '@/lib/format';

export interface WorkspaceDetailResp {
  company: {
    id: string;
    name: string;
    displayName: string | null;
    slug: string;
    industry: string | null;
    country: string | null;
    baseCurrency: string;
    createdAt: string;
    owner: { id: string; name: string; email: string };
  };
  canExtendTrial: boolean;
  subscription: {
    id: string;
    status: string;
    billingCycle: 'MONTHLY' | 'ANNUAL';
    readOnly: boolean;
    trialStartsAt: string | null;
    trialEndsAt: string | null;
    trialDaysRemaining: number;
    currentPeriodStart: string;
    currentPeriodEnd: string;
    gracePeriodEndsAt: string | null;
    cancelAtPeriodEnd: boolean;
    suspendReason: string | null;
    plan: { id: string; code: string; name: string; monthlyPriceCents: number; annualPriceCents: number };
  };
  entitlements: {
    maxWorkspaces: number;
    maxMembers: number;
    maxUploadsPerMonth: number;
    maxFileSizeMb: number;
    maxStorageMb: number;
    maxDashboards: number;
    maxAiRequestsPerMonth: number;
    maxEtlRunsPerMonth: number;
    scheduledRefreshes: boolean;
    apiConnections: boolean;
    exportFormats: string[];
    customDashboardEditing: boolean;
    advancedRbac: boolean;
  };
  usage: {
    periodKey: string;
    uploadsUsed: number;
    aiRequestsUsed: number;
    etlRunsUsed: number;
    storageBytes: number;
    dashboardsUsed: number;
    membersUsed: number;
  };
  invoices: {
    id: string;
    invoiceNumber: string;
    amountCents: number;
    status: string;
    billingCycle: string;
    planCode: string | null;
    paidAt: string | null;
    createdAt: string;
  }[];
  auditLogs: {
    id: number;
    action: string;
    entityType: string;
    details: Record<string, unknown> | null;
    createdAt: string;
    actor: { name: string; email: string } | null;
  }[];
}

export function SubscriptionDetailDrawer({
  companyId,
  lang,
  onClose,
  onExtendTrial,
  onChangePlan,
  onSuspend,
  onReactivate,
}: {
  companyId: string | null;
  lang: 'en' | 'km';
  onClose: () => void;
  onExtendTrial: (d: WorkspaceDetailResp) => void;
  onChangePlan: (d: WorkspaceDetailResp) => void;
  onSuspend: (d: WorkspaceDetailResp) => void;
  onReactivate: (d: WorkspaceDetailResp) => void;
}) {
  const [subTab, setSubTab] = useState<'overview' | 'invoices' | 'audit'>('overview');

  const q = useQuery({
    queryKey: ['admin', 'subscriptions', 'detail', companyId],
    queryFn: () => api<WorkspaceDetailResp>(`/admin/subscriptions/${companyId}/detail`),
    enabled: Boolean(companyId),
  });

  if (!companyId) return null;
  const d = q.data;
  const km = lang === 'km';

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-inverse-surface/40 backdrop-blur-xs" onClick={onClose}>
      <aside
        role="dialog"
        aria-label="Subscription details"
        onClick={(e) => e.stopPropagation()}
        className={cx(
          'flex h-full w-full max-w-2xl flex-col bg-surface-container-lowest shadow-tier2',
          km && 'font-khmer',
        )}
      >
        <div className="flex items-center justify-between border-b border-outline-variant/20 px-6 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-lg font-bold text-on-surface">
              {d ? d.company.displayName || d.company.name : km ? 'កំពុងផ្ទុក…' : 'Loading…'}
            </h2>
            {d && (
              <div className="truncate font-code-mono text-xs text-outline">
                {d.company.owner.name} · {d.company.owner.email}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close drawer"
            className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant hover:bg-surface-container"
          >
            <Icon name="close" className="text-[20px]" />
          </button>
        </div>

        {q.isLoading ? (
          <div className="space-y-4 p-6">
            <Skeleton className="h-24 rounded-2xl" />
            <Skeleton className="h-44 rounded-2xl" />
          </div>
        ) : q.isError || !d ? (
          <div className="p-6">
            <ErrorState error={q.error} onRetry={() => q.refetch()} />
          </div>
        ) : (
          <div className="flex flex-1 flex-col overflow-y-auto p-6 space-y-5">
            {/* Status & Quick Actions Bar */}
            <div className="rounded-2xl bg-gradient-to-br from-[#141b2d] to-[#232f54] p-5 text-white">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-xs text-white/70">{d.subscription.billingCycle}</div>
                  <div className="text-xl font-bold">{d.subscription.plan.name}</div>
                </div>
                <StatusPill
                  status={d.subscription.status === 'ACTIVE' ? 'READY' : d.subscription.status === 'TRIALING' ? 'QUEUED' : 'FAILED'}
                  label={d.subscription.status}
                />
              </div>

              <div className="mt-4 flex flex-wrap gap-2">
                {d.canExtendTrial && (
                  <button
                    type="button"
                    onClick={() => onExtendTrial(d)}
                    className="inline-flex h-8 items-center gap-1 rounded-full bg-sky-400/20 px-3 text-xs font-semibold text-sky-200 hover:bg-sky-400/30"
                  >
                    <Icon name="more_time" className="text-[15px]" /> {km ? 'បន្ថែមថ្ងៃសាកល្បង' : 'Extend Trial'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onChangePlan(d)}
                  className="inline-flex h-8 items-center gap-1 rounded-full bg-white px-3.5 text-xs font-bold text-[#141b2d] hover:opacity-95"
                >
                  <Icon name="swap_horiz" className="text-[15px]" /> {km ? 'ប្តូរកញ្ចប់' : 'Change Plan'}
                </button>
                {d.subscription.status === 'SUSPENDED' || d.subscription.status === 'CANCELED' || d.subscription.status === 'EXPIRED' ? (
                  <button
                    type="button"
                    onClick={() => onReactivate(d)}
                    className="inline-flex h-8 items-center gap-1 rounded-full bg-emerald-500 px-3.5 text-xs font-bold text-white hover:bg-emerald-600"
                  >
                    <Icon name="check_circle" className="text-[15px]" /> {km ? 'ដំណើរការឡើងវិញ' : 'Reactivate'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onSuspend(d)}
                    className="inline-flex h-8 items-center gap-1 rounded-full bg-rose-500/25 px-3.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/40"
                  >
                    <Icon name="block" className="text-[15px]" /> {km ? 'ផ្អាកគណនី' : 'Suspend'}
                  </button>
                )}
              </div>
            </div>

            {/* Sub-tabs */}
            <div className="flex gap-2 border-b border-outline-variant/15 pb-3">
              {[
                { key: 'overview' as const, icon: 'speed', label: km ? 'ទិដ្ឋភាព & កូតា' : 'Overview & Quotas' },
                { key: 'invoices' as const, icon: 'receipt_long', label: `${km ? 'វិក្កយបត្រ' : 'Invoices'} (${d.invoices.length})` },
                { key: 'audit' as const, icon: 'history', label: `${km ? 'កំណត់ត្រា' : 'Audit'} (${d.auditLogs.length})` },
              ].map((t) => (
                <button
                  key={t.key}
                  type="button"
                  onClick={() => setSubTab(t.key)}
                  className={cx(
                    'inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold',
                    subTab === t.key ? 'bg-primary text-on-primary' : 'bg-surface-container-low text-on-surface-variant hover:text-on-surface',
                  )}
                >
                  <Icon name={t.icon} className="text-[15px]" /> {t.label}
                </button>
              ))}
            </div>

            {subTab === 'overview' && (
              <div className="space-y-4">
                {/* Key Dates */}
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="rounded-xl bg-surface-container-low p-3">
                    <div className="text-outline">{km ? 'ថ្ងៃផុតកំណត់សាកល្បង' : 'Trial Ends'}</div>
                    <div className="mt-0.5 font-code-mono font-bold text-on-surface">
                      {d.subscription.trialEndsAt ? new Date(d.subscription.trialEndsAt).toLocaleDateString() : '—'}
                    </div>
                  </div>
                  <div className="rounded-xl bg-surface-container-low p-3">
                    <div className="text-outline">{km ? 'ថ្ងៃបន្តសុពលភាព' : 'Current Period End'}</div>
                    <div className="mt-0.5 font-code-mono font-bold text-on-surface">
                      {new Date(d.subscription.currentPeriodEnd).toLocaleDateString()}
                    </div>
                  </div>
                </div>

                {/* Usage Quotas */}
                <div className="space-y-2">
                  <div className="text-xs font-bold uppercase tracking-wider text-outline">{km ? 'ការប្រើប្រាស់ប្រចាំខែ' : `Usage (${d.usage.periodKey})`}</div>
                  {[
                    ['Uploads', d.usage.uploadsUsed, d.entitlements.maxUploadsPerMonth],
                    ['AI Requests', d.usage.aiRequestsUsed, d.entitlements.maxAiRequestsPerMonth],
                    ['ETL Runs', d.usage.etlRunsUsed, d.entitlements.maxEtlRunsPerMonth],
                    ['Dashboards', d.usage.dashboardsUsed, d.entitlements.maxDashboards],
                    ['Members', d.usage.membersUsed, d.entitlements.maxMembers],
                  ].map(([lbl, used, lim]) => {
                    const u = Number(used);
                    const l = Number(lim);
                    const pct = l < 0 ? 10 : Math.min(100, l > 0 ? Math.round((u / l) * 100) : 100);
                    return (
                      <div key={String(lbl)} className="rounded-xl bg-surface-container-low p-3">
                        <div className="flex justify-between text-xs font-semibold">
                          <span>{lbl}</span>
                          <span className="font-code-mono">{fmtInt(u)} / {l < 0 ? '∞' : fmtInt(l)}</span>
                        </div>
                        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-container-highest">
                          <div className={cx('h-full rounded-full', pct >= 85 && l >= 0 ? 'bg-error' : 'bg-primary')} style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                    );
                  })}
                  <div className="text-right font-code-mono text-xs text-outline">Storage: {fmtBytes(d.usage.storageBytes)}</div>
                </div>

                {/* Feature Entitlements */}
                <div className="space-y-2">
                  <div className="text-xs font-bold uppercase tracking-wider text-outline">{km ? 'សិទ្ធិមុខងារ' : 'Feature Entitlements'}</div>
                  <div className="flex flex-wrap gap-2">
                    {[
                      ['API Connections', d.entitlements.apiConnections],
                      ['Custom Studio', d.entitlements.customDashboardEditing],
                      ['Scheduled Refresh', d.entitlements.scheduledRefreshes],
                      ['Advanced RBAC', d.entitlements.advancedRbac],
                    ].map(([label, on]) => (
                      <span
                        key={String(label)}
                        className={cx(
                          'inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold',
                          on ? 'bg-secondary-fixed text-on-secondary-fixed' : 'bg-surface-container text-outline line-through',
                        )}
                      >
                        <Icon name={on ? 'check_circle' : 'cancel'} className="text-[14px]" /> {label}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {subTab === 'invoices' && (
              <div className="space-y-2">
                {d.invoices.length === 0 ? (
                  <div className="py-8 text-center text-xs text-outline">{km ? 'មិនទាន់មានវិក្កយបត្រ' : 'No invoices recorded'}</div>
                ) : (
                  d.invoices.map((inv) => (
                    <div key={inv.id} className="flex items-center justify-between rounded-xl bg-surface-container-low px-4 py-3 text-xs">
                      <div>
                        <div className="font-code-mono font-bold text-on-surface">{inv.invoiceNumber}</div>
                        <div className="text-outline">{inv.planCode ?? '—'} · {inv.billingCycle} · {relativeTime(inv.createdAt)}</div>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <span className="font-code-mono font-bold">${(inv.amountCents / 100).toFixed(2)}</span>
                        <StatusPill status={inv.status === 'PAID' ? 'READY' : inv.status === 'FAILED' ? 'FAILED' : 'QUEUED'} label={inv.status} />
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {subTab === 'audit' && (
              <div className="space-y-2">
                {d.auditLogs.length === 0 ? (
                  <div className="py-8 text-center text-xs text-outline">{km ? 'មិនទាន់មានកំណត់ត្រា' : 'No audit events yet'}</div>
                ) : (
                  d.auditLogs.map((a) => (
                    <div key={a.id} className="flex items-center justify-between gap-2 rounded-xl bg-surface-container-low px-4 py-2.5 text-xs">
                      <div className="min-w-0">
                        <div className="truncate font-code-mono font-semibold text-primary">{a.action}</div>
                        <div className="truncate text-outline">{a.actor ? a.actor.name : 'System'}</div>
                      </div>
                      <span className="shrink-0 font-code-mono text-outline">{relativeTime(a.createdAt)}</span>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}
