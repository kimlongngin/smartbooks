import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, ErrorState, Icon, Modal, NotAvailableNote, Spinner } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtDateTime, fmtInt } from '@/lib/format';
import { toast } from '@/stores';

interface PermissionItem {
  id: string;
  userId: string;
  permission: 'VIEW' | 'EDIT';
  user: { id: string; name: string; email: string };
}

interface PublicLinkItem {
  id: string;
  token: string;
  label: string | null;
  expiresAt: string | null;
  allowFilters: boolean;
  viewCount: number;
  lastViewedAt: string | null;
  createdAt: string;
  isExpired: boolean;
}

const EXPIRY_PRESETS = [
  { key: '1h', label: '1 Hour', hours: 1 },
  { key: '24h', label: '24 Hours', hours: 24 },
  { key: '7d', label: '7 Days', hours: 24 * 7 },
  { key: '30d', label: '30 Days', hours: 24 * 30 },
  { key: 'custom', label: 'Custom Date', hours: null },
  { key: 'never', label: 'No Expiry', hours: null },
] as const;

function expiryBadgeText(expiresAt: string | null, isExpired: boolean): string {
  if (!expiresAt) return 'No expiry';
  if (isExpired) return 'Expired';
  const diffMs = new Date(expiresAt).getTime() - Date.now();
  const hrs = Math.max(1, Math.round(diffMs / 3600000));
  if (hrs < 24) return `Expires in ${hrs}h`;
  const days = Math.round(hrs / 24);
  return `Expires in ${days}d`;
}

/** Share dialog: public time-limited full-screen share links + per-user email access. */
export function ShareDialog({ id, open, onClose, status }: { id: string; open: boolean; onClose: () => void; status: string }) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<'public' | 'people'>('public');

  // Public link state
  const [label, setLabel] = useState('');
  const [preset, setPreset] = useState<(typeof EXPIRY_PRESETS)[number]['key']>('24h');
  const [customDate, setCustomDate] = useState('');
  const [allowFilters, setAllowFilters] = useState(true);

  // People share state
  const [email, setEmail] = useState('');
  const [permission, setPermission] = useState<'VIEW' | 'EDIT'>('VIEW');

  const publicLinksQ = useQuery({
    queryKey: ['dashboard', id, 'public-links'],
    queryFn: () => api<{ items: PublicLinkItem[] }>(`/dashboards/${id}/public-links`),
    enabled: open,
  });

  const list = useQuery({
    queryKey: ['dashboard', id, 'permissions'],
    queryFn: () => api<{ items: PermissionItem[] }>(`/dashboards/${id}/permissions`),
    enabled: open,
  });

  const createPublicLink = useMutation({
    mutationFn: () => {
      const selectedPreset = EXPIRY_PRESETS.find((p) => p.key === preset);
      const body: Record<string, unknown> = {
        label: label.trim() || null,
        allowFilters,
      };
      if (preset === 'custom') {
        if (!customDate) throw new Error('Please choose an expiration date and time');
        body.expiresAt = new Date(customDate).toISOString();
      } else if (selectedPreset?.hours) {
        body.expiresInHours = selectedPreset.hours;
      }
      return api<{ link: PublicLinkItem }>(`/dashboards/${id}/public-links`, { method: 'POST', body });
    },
    onSuccess: (res) => {
      const url = `${window.location.origin}/share/dashboard/${res.link.token}`;
      void navigator.clipboard.writeText(url).catch(() => {});
      toast.success('Public full-screen share link created & copied!');
      setLabel('');
      setCustomDate('');
      void qc.invalidateQueries({ queryKey: ['dashboard', id, 'public-links'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const revokePublicLink = useMutation({
    mutationFn: (linkId: string) => api(`/dashboards/${id}/public-links/${linkId}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.info('Public share link revoked');
      void qc.invalidateQueries({ queryKey: ['dashboard', id, 'public-links'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const add = useMutation({
    mutationFn: () => api(`/dashboards/${id}/permissions`, { method: 'POST', body: { email: email.trim(), permission } }),
    onSuccess: () => {
      toast.success(`Shared with ${email.trim()}`);
      setEmail('');
      void qc.invalidateQueries({ queryKey: ['dashboard', id, 'permissions'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const remove = useMutation({
    mutationFn: (userId: string) => api(`/dashboards/${id}/permissions/${userId}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.success('Access removed');
      void qc.invalidateQueries({ queryKey: ['dashboard', id, 'permissions'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const copyLink = async (token: string) => {
    const url = `${window.location.origin}/share/dashboard/${token}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Full-screen link copied to clipboard');
    } catch {
      toast.error('Could not copy link');
    }
  };

  return (
    <Modal open={open} onClose={onClose} title="Share Dashboard" wide footer={<Button variant="secondary" onClick={onClose}>Done</Button>}>
      {/* Mode Switch Tabs */}
      <div className="mb-4 inline-flex rounded-full bg-surface-container-low p-1">
        <button
          type="button"
          onClick={() => setTab('public')}
          className={cx('inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-bold transition-colors', tab === 'public' ? 'bg-primary text-white shadow-xs' : 'text-on-surface-variant hover:text-on-surface')}
        >
          <Icon name="public" className="text-[16px]" />
          Public Link (Full Screen)
        </button>
        <button
          type="button"
          onClick={() => setTab('people')}
          className={cx('inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-xs font-bold transition-colors', tab === 'people' ? 'bg-primary text-white shadow-xs' : 'text-on-surface-variant hover:text-on-surface')}
        >
          <Icon name="group" className="text-[16px]" />
          People &amp; Team
        </button>
      </div>

      {tab === 'public' ? (
        <div className="space-y-4">
          <div className="rounded-2xl bg-surface-container-low/70 p-4 ring-1 ring-outline-variant/15">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="text-xs font-bold text-on-surface">Create Time-Limited Public Link</div>
              <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-[10px] font-bold text-indigo-700">No login required · Full-screen view</span>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="text-[11px] font-bold text-on-surface-variant">Link Label (optional)</label>
                  <input
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="e.g. Board Meeting, Client Report"
                    className="mt-1 h-9 w-full rounded-xl bg-white px-3 text-xs ring-1 ring-outline-variant/20 focus:outline-none focus:ring-2 focus:ring-primary/40"
                  />
                </div>
                <div>
                  <label className="text-[11px] font-bold text-on-surface-variant">Link Expiration</label>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {EXPIRY_PRESETS.map((p) => (
                      <button
                        key={p.key}
                        type="button"
                        onClick={() => setPreset(p.key)}
                        className={cx(
                          'rounded-full px-2.5 py-1 text-[11px] font-bold transition-colors',
                          preset === p.key ? 'bg-primary text-white' : 'bg-white text-on-surface-variant ring-1 ring-outline-variant/20 hover:bg-surface-container',
                        )}
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {preset === 'custom' && (
                <div>
                  <label className="text-[11px] font-bold text-on-surface-variant">Custom Expiration Date &amp; Time</label>
                  <input
                    type="datetime-local"
                    value={customDate}
                    onChange={(e) => setCustomDate(e.target.value)}
                    className="mt-1 h-9 w-full rounded-xl bg-white px-3 text-xs ring-1 ring-outline-variant/20 focus:outline-none focus:ring-2 focus:ring-primary/40 sm:w-72"
                  />
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-on-surface-variant">
                  <input type="checkbox" checked={allowFilters} onChange={(e) => setAllowFilters(e.target.checked)} className="h-4 w-4 rounded" />
                  Allow viewers to use interactive filters &amp; drill-down
                </label>
                <Button type="button" icon="link" loading={createPublicLink.isPending} onClick={() => createPublicLink.mutate()}>
                  Generate Share Link
                </Button>
              </div>
            </div>
          </div>

          {/* Active Public Links List */}
          <div>
            <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wider text-outline">Active Public Links</h3>
            {publicLinksQ.isPending ? (
              <Spinner />
            ) : publicLinksQ.isError ? (
              <ErrorState error={publicLinksQ.error} onRetry={() => publicLinksQ.refetch()} />
            ) : publicLinksQ.data.items.length === 0 ? (
              <p className="rounded-2xl border border-dashed border-outline-variant/40 py-6 text-center text-xs text-outline">
                No public links created yet. Generate one above to share this dashboard full-screen.
              </p>
            ) : (
              <div className="space-y-2">
                {publicLinksQ.data.items.map((lk) => {
                  const fullUrl = `${window.location.origin}/share/dashboard/${lk.token}`;
                  return (
                    <div
                      key={lk.id}
                      className={cx(
                        'flex flex-wrap items-center justify-between gap-3 rounded-2xl p-3 text-xs ring-1',
                        lk.isExpired ? 'bg-rose-50/60 ring-rose-200' : 'bg-surface-container-lowest ring-outline-variant/15',
                      )}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-on-surface">{lk.label || 'Public Report Link'}</span>
                          <span
                            className={cx(
                              'rounded-full px-2 py-0.5 font-code-mono text-[10px] font-bold',
                              lk.isExpired ? 'bg-rose-100 text-rose-700' : lk.expiresAt ? 'bg-amber-100 text-amber-800' : 'bg-emerald-100 text-emerald-700',
                            )}
                            title={lk.expiresAt ? fmtDateTime(lk.expiresAt) : 'Never expires'}
                          >
                            {expiryBadgeText(lk.expiresAt, lk.isExpired)}
                          </span>
                          <span className="font-code-mono text-[10px] text-outline">{fmtInt(lk.viewCount)} views</span>
                        </div>
                        <div className="mt-1 truncate font-code-mono text-[11px] text-primary">{fullUrl}</div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => copyLink(lk.token)}
                          className="inline-flex h-8 items-center gap-1 rounded-full bg-surface-container-low px-3 text-[11px] font-bold text-on-surface hover:bg-surface-container"
                        >
                          <Icon name="content_copy" className="text-[14px]" /> Copy
                        </button>
                        <a
                          href={`/share/dashboard/${lk.token}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex h-8 items-center gap-1 rounded-full bg-primary-fixed px-3 text-[11px] font-bold text-primary hover:bg-primary/20"
                        >
                          <Icon name="fullscreen" className="text-[15px]" /> Open Full Screen
                        </a>
                        <button
                          type="button"
                          title="Revoke link"
                          disabled={revokePublicLink.isPending}
                          onClick={() => revokePublicLink.mutate(lk.id)}
                          className="flex h-8 w-8 items-center justify-center rounded-full text-error hover:bg-rose-100"
                        >
                          <Icon name="delete" className="text-[16px]" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        <div>
          <form
            className="flex flex-col gap-space-sm sm:flex-row sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              if (email.trim()) add.mutate();
            }}
          >
            <label className="flex flex-1 flex-col gap-1 font-body-sm text-body-sm text-on-surface-variant">
              User email
              <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="colleague@company.com" className="h-9 rounded-lg border-none bg-surface-container-low px-space-sm text-body-sm text-on-surface focus:ring-1 focus:ring-primary" />
            </label>
            <label className="flex flex-col gap-1 font-body-sm text-body-sm text-on-surface-variant">
              Access
              <select value={permission} onChange={(e) => setPermission(e.target.value as 'VIEW' | 'EDIT')} className="h-9 rounded-lg border-none bg-surface-container-low px-space-sm text-body-sm text-on-surface focus:ring-1 focus:ring-primary">
                <option value="VIEW">Can view</option>
                <option value="EDIT">Can edit</option>
              </select>
            </label>
            <Button type="submit" icon="person_add" loading={add.isPending}>
              Share
            </Button>
          </form>
          {status !== 'PUBLISHED' && <NotAvailableNote className="mt-space-md">This dashboard is {status.toLowerCase()}; shared users only see published dashboards in their list.</NotAvailableNote>}
          <h3 className="mb-space-xs mt-space-lg font-label-md text-label-md uppercase tracking-wider text-outline">People with access</h3>
          {list.isPending ? (
            <Spinner />
          ) : list.isError ? (
            <ErrorState error={list.error} onRetry={() => list.refetch()} />
          ) : list.data.items.length === 0 ? (
            <p className="font-body-sm text-body-sm text-outline">Not shared with anyone yet.</p>
          ) : (
            <ul className="flex flex-col divide-y divide-surface-container">
              {list.data.items.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-space-sm py-2">
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate font-body-sm text-body-sm font-semibold text-on-surface">{p.user.name}</span>
                    <span className="truncate font-code-mono text-label-sm text-outline">{p.user.email}</span>
                  </div>
                  <div className="flex items-center gap-space-sm">
                    <span className="rounded-full bg-surface-container px-2 py-0.5 font-code-mono text-label-sm text-on-surface-variant">{p.permission === 'EDIT' ? 'Can edit' : 'Can view'}</span>
                    <button type="button" onClick={() => remove.mutate(p.userId)} disabled={remove.isPending} className="rounded-lg p-1 text-outline hover:bg-error-container hover:text-error" aria-label={`Remove access for ${p.user.email}`}>
                      <Icon name="person_remove" className="text-[18px]" />
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Modal>
  );
}
