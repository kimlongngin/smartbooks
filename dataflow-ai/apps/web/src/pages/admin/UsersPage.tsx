import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { AdminShell } from '@/components/shells';
import { AdminHero } from '@/components/AdminHero';
import { Button, EmptyState, ErrorState, Icon, Modal, Pagination, Skeleton } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { cx, fmtInt, relativeTime } from '@/lib/format';
import { toast, useAuth } from '@/stores';

interface AdminUser {
  id: string;
  email: string;
  name: string;
  title: string | null;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  role: { name: 'USER' | 'ADMIN' };
  _count: { datasets: number; dashboards: number; uploadedFiles: number; sessions: number };
}
interface UsersResp {
  items: AdminUser[];
  total: number;
  page: number;
  pageSize: number;
  summary: { role: string; isActive: boolean; count: number }[];
}
interface AuditItem {
  id: number;
  action: string;
  entityType: string;
  entityId: string | null;
  details: unknown;
  createdAt: string;
  actor: { name: string } | null;
}

const ROLE_INFO = {
  ADMIN: {
    label: 'System Administrator',
    cls: 'bg-primary text-on-primary',
    perms: ['Manage users, roles and activation', 'Inspect all datasets, uploads and ETL jobs', 'Retry / cancel any ETL job and inspect quarantine', 'Build, publish and share dashboards; manage templates', 'Read-only PostgreSQL metadata, lineage, migration previews', 'Edit system settings and review logs'],
  },
  USER: {
    label: 'Business User',
    cls: 'bg-secondary-fixed text-on-secondary-fixed',
    perms: ['Upload Excel / CSV files', 'Profile datasets and approve transformation rules', 'Run, retry and cancel own ETL jobs', 'View own and explicitly shared dashboards', 'Export authorized dashboard data'],
  },
} as const;

const initials = (n: string) =>
  n
    .split(' ')
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();

const createSchema = z.object({
  name: z.string().min(2, 'At least 2 characters').max(120),
  email: z.string().email('Enter a valid email'),
  title: z.string().max(120).optional(),
  role: z.enum(['USER', 'ADMIN']),
  password: z.string().min(10, 'At least 10 characters').regex(/[A-Za-z]/, 'Must contain a letter').regex(/[0-9]/, 'Must contain a digit'),
});
type CreateForm = z.infer<typeof createSchema>;

export default function UsersPage() {
  const me = useAuth((s) => s.user);
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') ?? '');
  const [role, setRole] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [tab, setTab] = useState<'members' | 'roles'>('members');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [confirm, setConfirm] = useState<null | { user: AdminUser; patch: { role?: 'USER' | 'ADMIN'; isActive?: boolean }; text: string }>(null);
  const [draftRole, setDraftRole] = useState<'USER' | 'ADMIN'>('USER');

  useEffect(() => setQ(params.get('q') ?? ''), [params]);

  const users = useQuery({
    queryKey: ['admin', 'users', { q, role, status, page, pageSize }],
    queryFn: () => api<UsersResp>('/admin/users', { query: { q, role, status, page, pageSize } }),
    placeholderData: (p) => p,
  });
  const totals = useQuery({ queryKey: ['admin', 'users', 'totals'], queryFn: () => api<UsersResp>('/admin/users', { query: { pageSize: 1 } }) });
  const overview = useQuery({ queryKey: ['admin', 'overview'], queryFn: () => api<{ users: { total: number; active: number; inactive: number; admins: number; newLast7d: number } }>('/admin/overview') });
  const selected = users.data?.items.find((u) => u.id === selectedId) ?? null;
  const audit = useQuery({ queryKey: ['admin', 'users', selectedId, 'audit'], queryFn: () => api<{ items: AuditItem[] }>(`/admin/users/${selectedId}/audit`), enabled: Boolean(selectedId) });

  useEffect(() => {
    if (selected) setDraftRole(selected.role.name);
  }, [selected]);

  const patch = useMutation({
    mutationFn: ({ id, body }: { id: string; body: object }) => api(`/admin/users/${id}`, { method: 'PATCH', body }),
    onSuccess: () => {
      toast.success('User updated (change audited)');
      void qc.invalidateQueries({ queryKey: ['admin', 'users'] });
      void qc.invalidateQueries({ queryKey: ['admin', 'overview'] });
      setConfirm(null);
    },
    onError: (e) => {
      toast.error(errorMessage(e));
      setConfirm(null);
    },
  });

  const form = useForm<CreateForm>({ resolver: zodResolver(createSchema), defaultValues: { role: 'USER' } });
  const create = useMutation({
    mutationFn: (v: CreateForm) => api('/admin/users', { body: { ...v, title: v.title || undefined } }),
    onSuccess: () => {
      toast.success('User created');
      setCreateOpen(false);
      form.reset({ role: 'USER' });
      void qc.invalidateQueries({ queryKey: ['admin', 'users'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const exportAudit = async () => {
    try {
      const r = await api<{ items: AuditItem[] }>('/admin/logs', { query: { source: 'audit', pageSize: 200 } });
      const esc = (v: unknown) => {
        const s = v === null || v === undefined ? '' : String(v);
        const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
        return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
      };
      const csv = ['time,actor,action,entity_type,entity_id,details', ...r.items.map((a) => [a.createdAt, a.actor?.name ?? 'system', a.action, a.entityType, a.entityId, JSON.stringify(a.details ?? {})].map(esc).join(','))].join('\n');
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      const el = document.createElement('a');
      el.href = url;
      el.download = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`;
      el.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  };

  const ov = overview.data?.users;
  const roleCount = (r: string) => (totals.data?.summary ?? []).filter((s) => s.role === r).reduce((a, s) => a + s.count, 0);
  const activeSessions = (users.data?.items ?? []).reduce((a, u) => a + u._count.sessions, 0);

  return (
    <AdminShell section="Users">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 p-space-lg lg:p-space-xl">
        <AdminHero
          icon="group"
          title="Users & Access"
          badge={<span className="rounded-full bg-white/15 px-3 py-0.5 font-code-mono text-xs font-semibold">RBAC</span>}
          actions={
            <>
              <button
                type="button"
                onClick={() => setCreateOpen(true)}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white px-4 text-xs font-bold text-[#141b2d] shadow-sm hover:opacity-95"
              >
                <Icon name="person_add" className="text-[17px]" /> Add User
              </button>
              <button
                type="button"
                onClick={exportAudit}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/15 px-4 text-xs font-semibold text-white hover:bg-white/25"
              >
                <Icon name="download" className="text-[17px]" /> Audit CSV
              </button>
            </>
          }
          stats={[
            { icon: 'group', label: 'Users', value: ov ? fmtInt(ov.total) : '…', color: 'bg-sky-500/20 text-sky-300' },
            { icon: 'check_circle', label: 'Active', value: ov ? fmtInt(ov.active) : '…', color: 'bg-emerald-500/20 text-emerald-300' },
            { icon: 'shield_person', label: 'Admins', value: fmtInt(roleCount('ADMIN')), color: 'bg-indigo-400/20 text-indigo-200' },
            { icon: 'devices', label: 'Sessions', value: fmtInt(activeSessions), color: 'bg-amber-500/20 text-amber-300' },
          ]}
        />

        {/* Tabs */}
        <section className="flex flex-wrap items-center gap-2" role="tablist">
          <TabBtn active={tab === 'members'} onClick={() => setTab('members')} icon="badge" label={`Members (${fmtInt(users.data?.total ?? 0)})`} />
          <TabBtn active={tab === 'roles'} onClick={() => setTab('roles')} icon="admin_panel_settings" label="Roles" />
          <Link to="/admin/settings?tab=logs" className="inline-flex items-center gap-1.5 rounded-full bg-surface-container-lowest px-4 py-2 text-xs font-semibold text-on-surface-variant shadow-sm ring-1 ring-outline-variant/20 hover:text-primary">
            <Icon name="history" className="text-[17px]" /> Audit Log
          </Link>
        </section>

        {tab === 'roles' && (
          <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {(['ADMIN', 'USER'] as const).map((r) => (
              <div key={r} className="rounded-2xl border border-dashed border-primary/30 bg-surface-container-lowest p-5 shadow-sm">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    <span className={cx('flex h-10 w-10 items-center justify-center rounded-xl text-white', r === 'ADMIN' ? 'bg-indigo-500' : 'bg-emerald-500')}>
                      <Icon name={r === 'ADMIN' ? 'admin_panel_settings' : 'person'} className="text-[20px]" />
                    </span>
                    <span className="text-base font-bold text-on-surface">{r === 'ADMIN' ? 'Admin' : 'User'}</span>
                  </div>
                  <span className="rounded-full bg-surface-container-low px-3 py-1 font-code-mono text-xs font-bold text-primary">{fmtInt(roleCount(r))}</span>
                </div>
                <div className="mt-4 flex flex-wrap gap-2">
                  {(r === 'ADMIN'
                    ? ['Users', 'Companies', 'Datasets', 'ETL', 'Dashboards', 'Templates', 'Schema', 'Settings']
                    : ['Upload', 'Merge', 'ETL', 'Dashboards', 'Export']
                  ).map((tag) => (
                    <span key={tag} className="inline-flex items-center gap-1 rounded-full bg-surface-container-low px-3 py-1 text-xs font-semibold text-on-surface">
                      <Icon name="check_circle" className="text-[14px] text-secondary" /> {tag}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </section>
        )}

        {/* Filters */}
        <section className="flex flex-wrap items-center gap-2.5 rounded-2xl bg-surface-container-lowest p-3.5 shadow-sm ring-1 ring-outline-variant/15">
          <label className="relative min-w-[220px] flex-1">
            <span className="sr-only">Search members</span>
            <Icon name="search" className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[18px] text-outline" />
            <input
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(1);
                setParams(e.target.value ? { q: e.target.value } : {}, { replace: true });
              }}
              placeholder="Search…"
              className="h-9 w-full rounded-full border-none bg-surface-container-low pl-10 pr-4 text-sm focus:outline-none focus:ring-2 focus:ring-primary/30"
            />
          </label>
          <select aria-label="Filter by role" value={role} onChange={(e) => (setRole(e.target.value), setPage(1))} className="h-9 rounded-full border-none bg-surface-container-low px-3.5 text-xs font-semibold">
            <option value="">All Roles</option>
            <option value="ADMIN">Admin</option>
            <option value="USER">User</option>
          </select>
          <select aria-label="Filter by status" value={status} onChange={(e) => (setStatus(e.target.value), setPage(1))} className="h-9 rounded-full border-none bg-surface-container-low px-3.5 text-xs font-semibold">
            <option value="">All Status</option>
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
          </select>
          <button type="button" aria-label="Clear filters" title="Reset" onClick={() => (setQ(''), setRole(''), setStatus(''), setPage(1), setParams({}))} className="flex h-9 w-9 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant hover:bg-primary hover:text-on-primary">
            <Icon name="filter_alt_off" className="text-[18px]" />
          </button>
        </section>

        {/* Table */}
        <section className="overflow-hidden rounded-2xl bg-surface-container-lowest shadow-sm ring-1 ring-outline-variant/15">
          {users.isError ? (
            <div className="p-space-lg">
              <ErrorState error={users.error} onRetry={() => users.refetch()} />
            </div>
          ) : users.isLoading ? (
            <div className="space-y-2 p-space-lg">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12" />)}</div>
          ) : !users.data?.items.length ? (
            <EmptyState icon="person_search" title="No users found" />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left">
                <thead className="border-b border-outline-variant/15 bg-surface-container-low/60 text-xs font-semibold uppercase tracking-wider text-outline">
                  <tr>
                    <th scope="col" className="px-5 py-3">User</th>
                    <th scope="col" className="px-4 py-3">Role</th>
                    <th scope="col" className="px-4 py-3">Assets</th>
                    <th scope="col" className="px-4 py-3">Status</th>
                    <th scope="col" className="px-4 py-3">Active</th>
                    <th scope="col" className="px-5 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/10 text-sm">
                  {users.data.items.map((u) => (
                    <tr key={u.id} className={cx('transition-colors hover:bg-surface-container-low/70', selectedId === u.id && 'bg-primary-fixed/30', !u.isActive && 'bg-error-container/15')}>
                      <td className="px-5 py-3.5">
                        <div className="flex items-center gap-3">
                          <span className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary text-xs font-bold text-on-primary">
                            {initials(u.name)}
                            <span className={cx('absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-surface-container-lowest', u.isActive ? (u._count.sessions ? 'bg-success' : 'bg-outline-variant') : 'bg-error')} />
                          </span>
                          <div className="min-w-0">
                            <div className="truncate font-semibold text-on-surface">
                              {u.name} {u.id === me?.id && <span className="font-code-mono text-xs text-primary">(you)</span>}
                            </div>
                            <div className="truncate font-code-mono text-xs text-outline">{u.email}</div>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <span className={cx('inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold', u.role.name === 'ADMIN' ? 'bg-indigo-100 text-indigo-700' : 'bg-emerald-100 text-emerald-700')}>
                          <Icon name={u.role.name === 'ADMIN' ? 'shield_person' : 'person'} className="text-[14px]" />
                          {u.role.name === 'ADMIN' ? 'Admin' : 'User'}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex items-center gap-2 font-code-mono text-xs text-on-surface-variant">
                          <span title="Files" className="inline-flex items-center gap-1 rounded-full bg-surface-container-low px-2 py-0.5"><Icon name="description" className="text-[14px] text-sky-500" />{u._count.uploadedFiles}</span>
                          <span title="Datasets" className="inline-flex items-center gap-1 rounded-full bg-surface-container-low px-2 py-0.5"><Icon name="database" className="text-[14px] text-emerald-500" />{u._count.datasets}</span>
                          <span title="Dashboards" className="inline-flex items-center gap-1 rounded-full bg-surface-container-low px-2 py-0.5"><Icon name="analytics" className="text-[14px] text-violet-500" />{u._count.dashboards}</span>
                        </div>
                      </td>
                      <td className="px-4 py-3.5">
                        <span className={cx('inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-semibold', u.isActive ? 'bg-secondary-fixed/60 text-on-secondary-fixed' : 'bg-error-container text-error')}>
                          <span className={cx('h-1.5 w-1.5 rounded-full', u.isActive ? 'bg-secondary' : 'bg-error')} />
                          {u.isActive ? 'Active' : 'Off'}
                        </span>
                      </td>
                      <td className="px-4 py-3.5 font-code-mono text-xs text-outline">{u.lastLoginAt ? relativeTime(u.lastLoginAt) : '—'}</td>
                      <td className="px-5 py-3.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <button type="button" aria-label={`Edit ${u.name}`} title="Edit" onClick={() => setSelectedId(u.id)} className="flex h-8 w-8 items-center justify-center rounded-full bg-surface-container-low text-on-surface-variant hover:bg-primary hover:text-on-primary">
                            <Icon name="manage_accounts" className="text-[18px]" />
                          </button>
                          {u.isActive ? (
                            <button type="button" disabled={u.id === me?.id} title="Deactivate" onClick={() => setConfirm({ user: u, patch: { isActive: false }, text: `Deactivate ${u.name}?` })} className="inline-flex h-8 items-center gap-1 rounded-full bg-error-container/60 px-3 text-xs font-semibold text-error hover:bg-error hover:text-white disabled:opacity-30">
                              <Icon name="block" className="text-[15px]" /> Off
                            </button>
                          ) : (
                            <button type="button" title="Reactivate" onClick={() => setConfirm({ user: u, patch: { isActive: true }, text: `Reactivate ${u.name}?` })} className="inline-flex h-8 items-center gap-1 rounded-full bg-secondary-fixed px-3 text-xs font-semibold text-on-secondary-fixed">
                              <Icon name="check_circle" className="text-[15px]" /> On
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {users.data && (
            <div className="flex flex-wrap items-center justify-between gap-space-md bg-surface-container-low/40 px-space-lg py-space-md">
              <label className="flex items-center gap-space-sm font-body-sm text-body-sm text-on-surface-variant">
                Rows:
                <select value={pageSize} onChange={(e) => (setPageSize(Number(e.target.value)), setPage(1))} className="rounded-lg border-none bg-surface-container-lowest px-space-sm py-1 text-body-sm">
                  {[10, 25, 50].map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
              <Pagination page={page} pageSize={pageSize} total={users.data.total} onPage={setPage} label="members" />
            </div>
          )}
        </section>

        {/* Detail */}
        {selected && (
          <section className="rounded-xl bg-surface-container-lowest p-space-lg shadow-sm" aria-label={`Access details for ${selected.name}`}>
            <div className="flex items-start justify-between">
              <div className="flex items-center gap-space-md">
                <span className="flex h-12 w-12 items-center justify-center rounded-lg bg-primary font-headline-sm text-headline-sm text-on-primary">{initials(selected.name)}</span>
                <div>
                  <div className="font-headline-md text-headline-md text-on-surface">{selected.name}</div>
                  <div className="font-body-sm text-body-sm text-on-surface-variant">{selected.title ?? '—'}</div>
                  <div className="font-code-mono text-label-sm text-primary">
                    #{selected.id.slice(0, 8)} • joined {relativeTime(selected.createdAt)}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-space-sm">
                <span className={cx('rounded px-space-sm py-0.5 font-label-sm text-label-sm', selected.isActive ? 'bg-secondary-fixed text-on-secondary-fixed' : 'bg-error-container text-on-error-container')}>{selected.isActive ? 'Active' : 'Deactivated'}</span>
                <button type="button" aria-label="Close details" onClick={() => setSelectedId(null)} className="rounded p-1 hover:bg-surface-container">
                  <Icon name="close" />
                </button>
              </div>
            </div>
            <div className="mt-space-lg grid grid-cols-1 gap-space-lg lg:grid-cols-2">
              <div className="space-y-space-md">
                <label className="block">
                  <span className="font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">Assigned security role</span>
                  <select value={draftRole} onChange={(e) => setDraftRole(e.target.value as 'USER' | 'ADMIN')} disabled={selected.id === me?.id} className="mt-1 h-10 w-full rounded-lg border border-outline-variant bg-surface-container-lowest px-space-md text-body-md">
                    <option value="ADMIN">System Administrator</option>
                    <option value="USER">Business User</option>
                  </select>
                  {selected.id === me?.id && <span className="text-label-sm text-outline">You cannot change your own role.</span>}
                </label>
                <div>
                  <div className="mb-1 flex items-center justify-between font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">
                    Effective permissions <span className="normal-case tracking-normal text-primary">Inherited via RBAC</span>
                  </div>
                  <ul className="space-y-1 rounded-lg bg-surface-container-low p-space-md font-body-sm text-body-sm">
                    {ROLE_INFO[draftRole].perms.map((p) => (
                      <li key={p} className="flex items-center gap-space-sm">
                        <Icon name="check_box" filled className="text-[16px] text-primary" /> {p}
                      </li>
                    ))}
                  </ul>
                </div>
                <div className="font-body-sm text-body-sm text-on-surface-variant">
                  Open sessions: <b>{selected._count.sessions}</b> · Last login: <b>{selected.lastLoginAt ? relativeTime(selected.lastLoginAt) : 'never'}</b>
                </div>
              </div>
              <div>
                <div className="mb-1 font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">Recent member audit trail</div>
                <div className="max-h-72 space-y-1 overflow-auto rounded-lg bg-surface-container-low p-space-md font-code-mono text-code-mono">
                  {audit.isLoading && <Skeleton className="h-16" />}
                  {audit.data?.items.length === 0 && <span className="text-outline">No audit events.</span>}
                  {audit.data?.items.map((a) => (
                    <div key={a.id} className="flex items-start gap-space-sm">
                      <span className={cx('mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full', a.action.startsWith('user.') ? 'bg-primary' : 'bg-secondary')} />
                      <span>
                        {a.action} {a.actor ? `by ${a.actor.name}` : ''} <span className="text-outline">({relativeTime(a.createdAt)})</span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className="mt-space-lg flex items-center justify-between">
              {selected.isActive ? (
                <button type="button" disabled={selected.id === me?.id} onClick={() => setConfirm({ user: selected, patch: { isActive: false }, text: `Deactivate ${selected.name}?` })} className="font-body-sm text-body-sm font-semibold text-error hover:underline disabled:opacity-30">
                  Deactivate Member
                </button>
              ) : (
                <button type="button" onClick={() => setConfirm({ user: selected, patch: { isActive: true }, text: `Reactivate ${selected.name}?` })} className="font-body-sm text-body-sm font-semibold text-secondary hover:underline">
                  Reactivate Member
                </button>
              )}
              <Button disabled={draftRole === selected.role.name} onClick={() => setConfirm({ user: selected, patch: { role: draftRole }, text: `Change ${selected.name}'s role to ${ROLE_INFO[draftRole].label}? Their sessions will be revoked.` })}>
                Save Role
              </Button>
            </div>
          </section>
        )}
      </div>

      <Modal
        open={Boolean(confirm)}
        onClose={() => setConfirm(null)}
        title="Confirm access change"
        footer={
          <>
            <Button variant="secondary" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button variant={confirm?.patch.isActive === false ? 'destructive' : 'primary'} loading={patch.isPending} onClick={() => confirm && patch.mutate({ id: confirm.user.id, body: confirm.patch })}>
              Confirm
            </Button>
          </>
        }
      >
        <p className="font-body-md text-body-md text-on-surface-variant">{confirm?.text}</p>
      </Modal>

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Add user">
        <form id="create-user" className="space-y-space-md" onSubmit={form.handleSubmit((v) => create.mutate(v))} noValidate>
          {(
            [
              ['name', 'Full name', 'text'],
              ['email', 'Email', 'email'],
              ['title', 'Job title (optional)', 'text'],
              ['password', 'Initial password', 'password'],
            ] as const
          ).map(([f, label, type]) => (
            <label key={f} className="block">
              <span className="font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">{label}</span>
              <input type={type} {...form.register(f)} className="mt-1 h-10 w-full rounded-lg border border-outline-variant px-space-md text-body-md focus:border-primary-container focus:outline-none" />
              {form.formState.errors[f] && <span className="text-body-sm text-error">{form.formState.errors[f]?.message}</span>}
            </label>
          ))}
          <label className="block">
            <span className="font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">Role</span>
            <select {...form.register('role')} className="mt-1 h-10 w-full rounded-lg border border-outline-variant px-space-md text-body-md">
              <option value="USER">Business User</option>
              <option value="ADMIN">System Administrator</option>
            </select>
          </label>
          <div className="flex justify-end gap-space-sm pt-space-sm">
            <Button variant="secondary" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={create.isPending}>
              Create user
            </Button>
          </div>
        </form>
      </Modal>
    </AdminShell>
  );
}

function Stat({ label, icon, value, sub, foot }: { label: string; icon: string; value: string; sub: string; foot: string }) {
  return (
    <div className="rounded-xl bg-surface-container-lowest p-space-lg shadow-sm">
      <div className="flex items-center justify-between">
        <span className="font-label-md text-label-md uppercase tracking-wider text-on-surface-variant">{label}</span>
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary-fixed text-primary">
          <Icon name={icon} className="text-[18px]" />
        </span>
      </div>
      <div className="mt-space-sm flex items-baseline gap-space-sm">
        <span className="font-metric-display text-metric-display text-on-surface">{value}</span>
        <span className="font-label-sm text-label-sm text-secondary">{sub}</span>
      </div>
      <div className="mt-space-xs font-code-mono text-label-sm text-on-surface-variant">{foot}</div>
    </div>
  );
}

function TabBtn({ active, onClick, icon, label }: { active: boolean; onClick: () => void; icon: string; label: string }) {
  return (
    <button type="button" role="tab" aria-selected={active} onClick={onClick} className={cx('flex items-center gap-space-sm rounded-lg px-space-md py-space-sm font-body-sm text-body-sm', active ? 'bg-primary text-on-primary' : 'text-on-surface-variant hover:bg-surface-container-low')}>
      <Icon name={icon} className="text-[18px]" /> {label}
    </button>
  );
}
