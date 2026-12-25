import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { UserShell } from '@/components/shells';
import { ErrorState, Icon, Modal, Skeleton, StatusPill } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { toast, useAuth } from '@/stores';
import { CompanySubNav } from './CompanyOverviewPage';
import { SENSITIVE_MODULE_CODES } from '@dataflow/shared';

type PermLevel = 'NONE' | 'READ' | 'WRITE' | 'APPROVE';
type ModuleCode = (typeof PERM_MODULES)[number]['code'];

const PERM_MODULES = [
  { code: 'sales_commerce', label: 'Sales & Commerce' },
  { code: 'social_commerce', label: 'Social Commerce' },
  { code: 'crm', label: 'Smart CRM' },
  { code: 'accounting_finance', label: 'Accounting & Finance' },
  { code: 'payroll_hr', label: 'Payroll & HR' },
  { code: 'education', label: 'Education & Tuition' },
  { code: 'smart_forms', label: 'Smart Forms' },
  { code: 'document_studio', label: 'Document Studio' },
  { code: 'bi_analytics', label: 'BI & Dashboards' },
  { code: 'advanced_etl', label: 'Advanced ETL' },
  { code: 'ai_services', label: 'AI Services' },
  { code: 'api_integration', label: 'API Integration' },
  { code: 'meetings', label: 'Meetings & Transcripts' },
] as const;

const isSensitive = (code: string) => (SENSITIVE_MODULE_CODES as readonly string[]).includes(code);

/** Mirrors the server default (lib/entitlements defaultModulePermission): Members/Viewers get nothing until assigned. */
function defaultLevel(role: MemberRow['role'], _code: string): PermLevel {
  return role === 'OWNER' || role === 'ADMIN' ? 'APPROVE' : 'NONE';
}

/** One-click starting points; admins can still fine-tune each module afterwards. */
/** Products & stock inside Sales (server: MemberModulePermissions.stock). Unset: Sales APPROVE → APPROVE, else view only. */
const stockDefault = (role: MemberRow['role'], sales: PermLevel | undefined): PermLevel =>
  role === 'OWNER' || role === 'ADMIN' || sales === 'APPROVE' ? 'APPROVE' : sales && sales !== 'NONE' ? 'READ' : 'NONE';

const STOCK_LEVELS: { value: PermLevel; label: string }[] = [
  { value: 'NONE', label: 'NONE (Hidden)' },
  { value: 'READ', label: 'READ (See products & stock)' },
  { value: 'WRITE', label: 'WRITE (Stock keeper: add products, receive, remove, count)' },
  { value: 'APPROVE', label: 'APPROVE (Stock manager: opening stock, approve counts)' },
];

const ROLE_PRESETS: { key: string; label: string; icon: string; hint: string; grants: Partial<Record<ModuleCode, PermLevel>>; stock: PermLevel }[] = [
  {
    key: 'hr',
    label: 'HR / Payroll officer',
    icon: 'badge',
    hint: 'Employees, attendance, leave and payroll runs. No accounting or sales.',
    grants: { payroll_hr: 'WRITE', document_studio: 'WRITE', smart_forms: 'WRITE', bi_analytics: 'READ' },
    stock: 'NONE',
  },
  {
    key: 'accountant',
    label: 'Accountant',
    icon: 'account_balance',
    hint: 'Books, tax and bank. Can see sales orders; cannot see salaries.',
    grants: { accounting_finance: 'WRITE', sales_commerce: 'READ', document_studio: 'WRITE', bi_analytics: 'READ' },
    stock: 'READ',
  },
  {
    key: 'sales_manager',
    label: 'Sales manager',
    icon: 'storefront',
    hint: 'Orders, refunds, discounts, payment settings, products and reports. Add them as Manager in Sales teams to see every seller’s leads.',
    grants: { sales_commerce: 'APPROVE', social_commerce: 'WRITE', document_studio: 'WRITE', smart_forms: 'WRITE', bi_analytics: 'READ' },
    stock: 'WRITE',
  },
  {
    key: 'seller',
    label: 'Seller',
    icon: 'support_agent',
    hint: 'Sells (POS, inbox, orders) and sees stock. Cannot add products, change prices or stock, refund, or cancel paid orders.',
    grants: { sales_commerce: 'WRITE', social_commerce: 'WRITE' },
    stock: 'READ',
  },
  {
    key: 'stock_manager',
    label: 'Stock manager',
    icon: 'inventory_2',
    hint: 'Adds products, receives, removes, counts and approves stock. Sees sales but does not sell.',
    grants: { sales_commerce: 'READ', bi_analytics: 'READ' },
    stock: 'APPROVE',
  },
  {
    key: 'stock_keeper',
    label: 'Stock keeper',
    icon: 'warehouse',
    hint: 'Adds products, receives, removes and counts stock. A stock manager approves counts.',
    grants: { sales_commerce: 'READ' },
    stock: 'WRITE',
  },
  {
    key: 'viewer',
    label: 'Read-only',
    icon: 'visibility',
    hint: 'Can look at everything except payroll and accounting. Cannot change anything.',
    grants: Object.fromEntries(PERM_MODULES.map((pm) => [pm.code, isSensitive(pm.code) ? 'NONE' : 'READ'])) as Partial<Record<ModuleCode, PermLevel>>,
    stock: 'READ',
  },
];

/** Fills every module from a preset. Viewers are view-only, so their access is capped at READ. */
const presetDraft = (grants: Partial<Record<ModuleCode, PermLevel>>, role?: string) =>
  Object.fromEntries(
    PERM_MODULES.map((pm) => {
      const level = grants[pm.code] ?? 'NONE';
      return [pm.code, role === 'VIEWER' && level !== 'NONE' ? 'READ' : level];
    }),
  ) as Record<string, PermLevel>;

interface MemberRow {
  id: string;
  role: 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';
  status: 'ACTIVE' | 'SUSPENDED';
  seatClass?: 'BUSINESS' | 'EMPLOYEE_SELF_SERVICE';
  modulePermissions?: { modules?: Record<string, PermLevel>; stock?: PermLevel; canManageBilling?: boolean; canManageMembers?: boolean; canExportData?: boolean } | null;
  joinedAt: string;
  user: { id: string; name: string; email: string; title: string | null; lastLoginAt: string | null };
}
interface InvitationRow {
  id: string;
  email: string;
  role: string;
  expiresAt: string;
  createdAt: string;
  invitedBy: { name: string; email: string };
}

export default function CompanyMembersPage() {
  const { companyId = '' } = useParams();
  const me = useAuth((s) => s.user);
  const qc = useQueryClient();
  const [memberName, setMemberName] = useState('');
  const [memberEmail, setMemberEmail] = useState('');
  const [memberPassword, setMemberPassword] = useState('');
  const [memberTitle, setMemberTitle] = useState('');
  const [memberRole, setMemberRole] = useState<'ADMIN' | 'MEMBER' | 'VIEWER'>('MEMBER');
  const [memberPreset, setMemberPreset] = useState('');
  const [showPass, setShowPass] = useState(true);
  const [createdCreds, setCreatedCreds] = useState<{ name: string; email: string; password: string | null; role: string; createdNewAccount: boolean } | null>(null);
  const [permMember, setPermMember] = useState<MemberRow | null>(null);
  const [permDraft, setPermDraft] = useState<Record<string, PermLevel>>({});
  const [stockDraft, setStockDraft] = useState<PermLevel>('READ');
  const [resetMember, setResetMember] = useState<MemberRow | null>(null);
  const [resetPass, setResetPass] = useState('');

  const q = useQuery({
    queryKey: ['company', companyId, 'members'],
    queryFn: () =>
      api<{
        members: MemberRow[];
        invitations: InvitationRow[];
        myRole: string | null;
        canManage: boolean;
        isOwner: boolean;
        seatUsage?: { used: number; limit: number; extraSeats: number; overLimit: boolean; pendingInvitations: number };
      }>(`/companies/${companyId}/members`),
    enabled: Boolean(companyId),
  });

  const resetPwdMut = useMutation({
    mutationFn: () => api(`/companies/${companyId}/members/${resetMember!.id}/reset-password`, { method: 'POST', body: { password: resetPass } }),
    onSuccess: () => {
      toast.success('Member password reset successfully');
      setResetMember(null);
      setResetPass('');
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const createMember = useMutation({
    mutationFn: () =>
      api<{ member: MemberRow; createdNewAccount: boolean }>(`/companies/${companyId}/members`, {
        method: 'POST',
        body: {
          name: memberName.trim(),
          email: memberEmail.trim(),
          password: memberPassword || undefined,
          role: memberRole,
          title: memberTitle.trim() || undefined,
          // Members/Viewers only see what they are given; pick their access now or later under Permissions
          ...(memberRole !== 'ADMIN' && memberPreset
            ? (() => {
                const preset = ROLE_PRESETS.find((p) => p.key === memberPreset)!;
                const stock = memberRole === 'VIEWER' && preset.stock !== 'NONE' ? 'READ' : preset.stock;
                return { modulePermissions: { modules: presetDraft(preset.grants, memberRole), stock } };
              })()
            : {}),
        },
      }),
    onSuccess: (res) => {
      setCreatedCreds({
        name: res.member.user.name,
        email: res.member.user.email,
        password: res.createdNewAccount ? memberPassword : null,
        role: res.member.role,
        createdNewAccount: res.createdNewAccount,
      });
      setMemberName('');
      setMemberEmail('');
      setMemberPassword('');
      setMemberTitle('');
      setMemberPreset('');
      toast.success(res.createdNewAccount ? 'Account created and assigned to workspace' : 'Existing user added to workspace');
      void qc.invalidateQueries({ queryKey: ['company', companyId, 'members'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const generatePassword = () => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$';
    let out = 'Nx';
    for (let i = 0; i < 10; i++) out += chars[Math.floor(Math.random() * chars.length)];
    setMemberPassword(out);
    setShowPass(true);
  };

  const revoke = useMutation({
    mutationFn: (invId: string) => api(`/companies/${companyId}/invitations/${invId}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.info('Invitation revoked');
      void qc.invalidateQueries({ queryKey: ['company', companyId, 'members'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const updateMember = useMutation({
    mutationFn: ({ memberId, body }: { memberId: string; body: { role?: string; status?: string; seatClass?: 'BUSINESS' | 'EMPLOYEE_SELF_SERVICE'; modulePermissions?: { modules: Record<string, PermLevel>; stock?: PermLevel } | null } }) =>
      api(`/companies/${companyId}/members/${memberId}`, { method: 'PATCH', body }),
    onSuccess: () => {
      toast.success('Member role & permissions updated');
      setPermMember(null);
      void qc.invalidateQueries({ queryKey: ['company', companyId, 'members'] });
      void qc.invalidateQueries({ queryKey: ['subscriptions', 'entitlements'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const removeMember = useMutation({
    mutationFn: (memberId: string) => api(`/companies/${companyId}/members/${memberId}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast.info('Member removed');
      void qc.invalidateQueries({ queryKey: ['company', companyId, 'members'] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const data = q.data;

  return (
    <UserShell breadcrumb="Team Members">
      <div className="mx-auto flex max-w-5xl flex-col gap-space-xl p-space-lg lg:p-space-xl">
        <div>
          <h1 className="font-headline-xl text-headline-xl tracking-tight text-on-surface">Members &amp; Roles</h1>
          <p className="font-body-md text-body-md text-on-surface-variant">
            Owners and Admins control everything. Members and Viewers only see the areas you give them — nothing else appears in their menu.
            Employee Portal seats can only check in, request leave and see their own payslips.
          </p>
        </div>

        <CompanySubNav companyId={companyId} active="members" />

        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : q.isLoading || !data ? (
          <Skeleton className="h-72" />
        ) : (
          <>
            {/* Subscription Team Seat Quota Bar */}
            {data.seatUsage && (
              <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-surface-container-lowest px-space-xl py-space-md shadow-sm ring-1 ring-outline-variant/15">
                <div className="space-y-0.5 text-xs">
                  <div className="font-bold text-on-surface">
                    Team Seats: <span className="font-code-mono text-primary">{data.seatUsage.used}</span> /{' '}
                    <span className="font-code-mono">{data.seatUsage.limit < 0 ? '∞' : data.seatUsage.limit}</span>
                    {data.seatUsage.extraSeats > 0 && <span className="ml-1.5 text-outline">(+{data.seatUsage.extraSeats} add-on seats)</span>}
                  </div>
                  {data.seatUsage.limit > 0 && data.seatUsage.used >= data.seatUsage.limit && (
                    <div className="font-semibold text-amber-700">
                      Seat limit reached — add extra seats or upgrade in Billing &amp; Plan to activate more members.
                    </div>
                  )}
                </div>
                <Link to="/app/billing" className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-3.5 py-1.5 text-xs font-bold text-primary hover:bg-primary/20">
                  <Icon name="add_circle" className="text-[15px]" /> Manage Seats &amp; Plan →
                </Link>
              </section>
            )}

            {/* Direct Member Account Creation (Admin/Owner only) */}
            {data.canManage && (
              <section className="rounded-xl bg-surface-container-lowest p-space-xl shadow-sm">
                <h2 className="font-headline-md text-headline-md font-semibold text-on-surface">Create Member Account &amp; Assign Role</h2>
                <p className="mt-0.5 font-body-sm text-body-sm text-on-surface-variant">
                  Create a login account for your staff directly and assign their workspace role — no email invitation required. (If the email already exists in AutoBooks, they are added directly.)
                </p>
                <form
                  className="mt-space-md grid grid-cols-1 gap-space-sm sm:grid-cols-2 lg:grid-cols-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (memberName.trim() && memberEmail.trim()) createMember.mutate();
                  }}
                >
                  <input
                    type="text"
                    required
                    value={memberName}
                    onChange={(e) => setMemberName(e.target.value)}
                    placeholder="Full Name (e.g. Sokha Chan)"
                    className="h-10 rounded-lg bg-surface-container-low px-space-md font-body-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40 focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                  <input
                    type="email"
                    required
                    value={memberEmail}
                    onChange={(e) => setMemberEmail(e.target.value)}
                    placeholder="Email (e.g. staff@company.com)"
                    className="h-10 rounded-lg bg-surface-container-low px-space-md font-body-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40 focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                  <div className="flex gap-1.5">
                    <div className="relative flex-1">
                      <input
                        type={showPass ? 'text' : 'password'}
                        value={memberPassword}
                        onChange={(e) => setMemberPassword(e.target.value)}
                        placeholder="Password (min 8 chars)"
                        className="h-10 w-full rounded-lg bg-surface-container-low pl-space-md pr-9 font-body-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40 focus:outline-none focus:ring-2 focus:ring-primary"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPass((v) => !v)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-outline hover:text-on-surface"
                        aria-label="Toggle password visibility"
                      >
                        <Icon name={showPass ? 'visibility_off' : 'visibility'} className="text-[18px]" />
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={generatePassword}
                      className="h-10 shrink-0 rounded-lg bg-surface-container-low px-2.5 font-label-sm text-label-sm font-semibold text-primary ring-1 ring-outline-variant/40 hover:bg-surface-container"
                    >
                      Generate
                    </button>
                  </div>
                  <input
                    type="text"
                    value={memberTitle}
                    onChange={(e) => setMemberTitle(e.target.value)}
                    placeholder="Job Title (optional, e.g. Accountant)"
                    className="h-10 rounded-lg bg-surface-container-low px-space-md font-body-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40 focus:outline-none focus:ring-2 focus:ring-primary"
                  />
                  <select
                    value={memberRole}
                    onChange={(e) => setMemberRole(e.target.value as 'ADMIN' | 'MEMBER' | 'VIEWER')}
                    className="h-10 rounded-lg bg-surface-container-low px-space-md font-body-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40 focus:outline-none focus:ring-2 focus:ring-primary"
                  >
                    <option value="ADMIN">Admin — everything, incl. members &amp; billing</option>
                    <option value="MEMBER">Member — works in the areas you give them</option>
                    <option value="VIEWER">Viewer — can only look at the areas you give them</option>
                  </select>
                  {memberRole !== 'ADMIN' && (
                    <select
                      aria-label="Access"
                      value={memberPreset}
                      onChange={(e) => setMemberPreset(e.target.value)}
                      className="h-10 rounded-lg bg-surface-container-low px-space-md font-body-sm text-body-sm text-on-surface ring-1 ring-outline-variant/40 focus:outline-none focus:ring-2 focus:ring-primary"
                    >
                      <option value="">Access — none yet (set later)</option>
                      {ROLE_PRESETS.map((p) => (
                        <option key={p.key} value={p.key}>
                          Access — {p.label}
                        </option>
                      ))}
                    </select>
                  )}
                  <button
                    type="submit"
                    disabled={createMember.isPending}
                    className="inline-flex h-10 items-center justify-center gap-1.5 rounded-lg bg-primary px-space-lg font-label-md text-label-md font-semibold text-on-primary shadow-sm hover:bg-primary-container disabled:opacity-60"
                  >
                    <Icon name="person_add" className="text-[18px]" /> {createMember.isPending ? 'Creating…' : 'Create & Assign Role'}
                  </button>
                </form>

                {createdCreds && (
                  <div className="mt-space-md flex flex-wrap items-center justify-between gap-space-sm rounded-lg bg-secondary-fixed/40 px-space-md py-space-sm">
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="font-label-sm text-label-sm font-semibold text-on-secondary-fixed">
                        {createdCreds.createdNewAccount ? 'Member Account Created — Share Login Details' : 'Existing User Added to Workspace'}
                      </div>
                      <div className="font-code-mono text-label-sm text-on-surface">
                        Email: <b>{createdCreds.email}</b>
                        {createdCreds.password ? (
                          <>
                            {' '}• Password: <b>{createdCreds.password}</b>
                          </>
                        ) : (
                          ' • (Uses their existing password)'
                        )}{' '}
                        • Role: <b>{createdCreds.role}</b> • Login: <b>{window.location.origin}/login</b>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        const text = [
                          `AutoBooks Login: ${window.location.origin}/login`,
                          `Email: ${createdCreds.email}`,
                          createdCreds.password ? `Password: ${createdCreds.password}` : 'Password: (your existing password)',
                          `Role: ${createdCreds.role}`,
                        ].join('\n');
                        await navigator.clipboard.writeText(text);
                        toast.success('Login details copied');
                      }}
                      className="inline-flex items-center gap-1 rounded-lg bg-surface-container-lowest px-space-md py-1.5 font-label-md text-label-md font-semibold text-primary shadow-sm hover:bg-surface-container"
                    >
                      <Icon name="content_copy" className="text-[16px]" /> Copy Login Details
                    </button>
                  </div>
                )}
              </section>
            )}

            {/* Members table */}
            <section className="overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm">
              <div className="border-b border-outline-variant/20 px-space-xl py-space-md">
                <h2 className="font-headline-md text-headline-md font-semibold text-on-surface">
                  Active Members ({data.members.length})
                </h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="bg-surface-container-low font-label-sm text-label-sm uppercase tracking-wider text-outline">
                      <th className="px-space-xl py-space-sm">Member</th>
                      <th className="px-space-lg py-space-sm">Role</th>
                      <th className="px-space-lg py-space-sm">Seat</th>
                      <th className="px-space-lg py-space-sm">Status</th>
                      {data.canManage && <th className="px-space-xl py-space-sm text-right">Actions</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-outline-variant/15 text-body-sm">
                    {data.members.map((m) => {
                      const isSelf = m.user.id === me?.id;
                      const canEditRow = data.canManage && (data.isOwner || (m.role !== 'OWNER' && m.role !== 'ADMIN'));
                      const isPortalSeat = m.seatClass === 'EMPLOYEE_SELF_SERVICE';
                      return (
                        <tr key={m.id} className="hover:bg-surface-container-low/60">
                          <td className="px-space-xl py-space-md">
                            <div className="font-semibold text-on-surface">
                              {m.user.name} {isSelf && <span className="ml-1 font-code-mono text-label-sm text-primary">(you)</span>}
                            </div>
                            <div className="font-code-mono text-label-sm text-outline">{m.user.email}</div>
                            <div className="text-[11px] text-outline">Joined {fmtDateTime(m.joinedAt)}</div>
                          </td>
                          <td className="px-space-lg py-space-md">
                            {canEditRow && m.role !== 'OWNER' ? (
                              <select
                                aria-label={`Role for ${m.user.email}`}
                                value={m.role}
                                onChange={(e) => updateMember.mutate({ memberId: m.id, body: { role: e.target.value } })}
                                className="rounded-lg bg-surface-container-low px-2.5 py-1 font-code-mono text-label-md text-on-surface ring-1 ring-outline-variant/40"
                              >
                                {!isPortalSeat && <option value="ADMIN">ADMIN</option>}
                                <option value="MEMBER">MEMBER</option>
                                <option value="VIEWER">VIEWER</option>
                              </select>
                            ) : (
                              <StatusPill status={m.role === 'OWNER' ? 'READY' : 'PUBLISHED'} label={m.role} />
                            )}
                          </td>
                          <td className="px-space-lg py-space-md">
                            {isPortalSeat ? (
                              <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700" title="Employee Portal only: check-in, leave, overtime and own payslips. Does not use a team seat.">
                                <Icon name="badge" className="text-[13px]" /> Employee portal
                              </span>
                            ) : (
                              <span className="whitespace-nowrap rounded-full bg-surface-container-low px-2 py-0.5 text-[11px] font-semibold text-on-surface-variant">Business</span>
                            )}
                          </td>
                          <td className="px-space-lg py-space-md">
                            <StatusPill status={m.status === 'ACTIVE' ? 'SUCCEEDED' : 'FAILED'} label={m.status} />
                          </td>
                          {data.canManage && (
                            <td className="px-space-xl py-space-md text-right">
                              <div className="ml-auto flex max-w-[16rem] flex-wrap items-center justify-end gap-1.5 [&>button]:whitespace-nowrap [&_button]:whitespace-nowrap">
                                {canEditRow && m.role !== 'OWNER' && (
                                  <>
                                    {isPortalSeat ? (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          if (window.confirm(`Give ${m.user.name} a business seat? They keep their Employee Portal and can also use the modules you allow. This uses one team seat.`)) {
                                            updateMember.mutate({ memberId: m.id, body: { seatClass: 'BUSINESS' } });
                                          }
                                        }}
                                        className="whitespace-nowrap rounded-lg bg-indigo-50 px-2.5 py-1 font-label-sm text-label-sm font-semibold text-indigo-700 hover:bg-indigo-100"
                                      >
                                        Give business seat
                                      </button>
                                    ) : (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setPermMember(m);
                                          const cur = m.modulePermissions?.modules ?? {};
                                          const next: Record<string, PermLevel> = {};
                                          PERM_MODULES.forEach((pm) => {
                                            next[pm.code] = cur[pm.code] ?? defaultLevel(m.role, pm.code);
                                          });
                                          setPermDraft(next);
                                          setStockDraft(m.modulePermissions?.stock ?? stockDefault(m.role, next.sales_commerce));
                                        }}
                                        className="rounded-lg bg-indigo-50 px-2.5 py-1 font-label-sm text-label-sm font-semibold text-indigo-700 hover:bg-indigo-100"
                                      >
                                        Permissions
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setResetMember(m);
                                        setResetPass('');
                                      }}
                                      className="rounded-lg bg-surface-container-low px-2 py-1 font-label-sm text-label-sm font-semibold text-on-surface-variant hover:bg-surface-container"
                                    >
                                      Reset PW
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => updateMember.mutate({ memberId: m.id, body: { status: m.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE' } })}
                                      className="rounded-lg bg-amber-50 px-2 py-1 font-label-sm text-label-sm font-semibold text-amber-800 hover:bg-amber-100"
                                    >
                                      {m.status === 'ACTIVE' ? 'Suspend' : 'Activate'}
                                    </button>
                                  </>
                                )}
                                {data.isOwner && m.role !== 'OWNER' && m.status === 'ACTIVE' && !isPortalSeat && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (window.confirm(`Transfer company ownership to ${m.user.name}? Your role will become ADMIN.`)) {
                                        updateMember.mutate({ memberId: m.id, body: { role: 'OWNER' } });
                                      }
                                    }}
                                    className="rounded-lg px-2 py-1 font-label-sm text-label-sm font-semibold text-primary hover:bg-primary-fixed/40"
                                  >
                                    Transfer Ownership
                                  </button>
                                )}
                                {canEditRow && m.role !== 'OWNER' && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (window.confirm(`Remove ${m.user.name} from this company?`)) {
                                        removeMember.mutate(m.id);
                                      }
                                    }}
                                    className="rounded-lg px-2 py-1 font-label-sm text-label-sm font-semibold text-error hover:bg-error-container/40"
                                  >
                                    Remove
                                  </button>
                                )}
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Pending invitations */}
            {data.canManage && data.invitations.length > 0 && (
              <section className="overflow-hidden rounded-xl bg-surface-container-lowest shadow-sm">
                <div className="border-b border-outline-variant/20 px-space-xl py-space-md">
                  <h2 className="font-headline-md text-headline-md font-semibold text-on-surface">
                    Pending Invitations ({data.invitations.length})
                  </h2>
                </div>
                <div className="divide-y divide-outline-variant/15">
                  {data.invitations.map((inv) => (
                    <div key={inv.id} className="flex flex-wrap items-center justify-between gap-space-sm px-space-xl py-space-md">
                      <div>
                        <div className="font-body-sm text-body-sm font-semibold text-on-surface">{inv.email}</div>
                        <div className="font-code-mono text-label-sm text-outline">
                          Role: {inv.role} · Expires {fmtDateTime(inv.expiresAt)} · Invited by {inv.invitedBy.name}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => revoke.mutate(inv.id)}
                        className="rounded-lg px-space-md py-1.5 font-label-md text-label-md font-semibold text-error hover:bg-error-container/40"
                      >
                        Revoke
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </div>

      {/* Granular Module Permissions Modal */}
      <Modal open={!!permMember} onClose={() => setPermMember(null)} title={permMember ? `Module Permissions — ${permMember.user.name} (${permMember.role})` : 'Permissions'}>
        {permMember && (
          <div className="space-y-3 text-xs">
            <p className="text-on-surface-variant">
              Choose what this person can do in each module. Your plan still decides which modules the company has.
            </p>
            <div>
              <div className="mb-1.5 font-bold text-on-surface">Start from a job</div>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {ROLE_PRESETS.map((p) => (
                  <button
                    key={p.key}
                    type="button"
                    onClick={() => {
                      setPermDraft(presetDraft(p.grants, permMember.role));
                      setStockDraft(permMember.role === 'VIEWER' && p.stock !== 'NONE' ? 'READ' : p.stock);
                    }}
                    title={p.hint}
                    className="flex items-start gap-2 rounded-xl bg-surface-container-low px-3 py-2 text-left ring-1 ring-outline-variant/20 hover:bg-primary/5 hover:ring-primary/40"
                  >
                    <Icon name={p.icon} className="mt-0.5 text-[16px] text-primary" />
                    <span className="min-w-0">
                      <span className="block font-semibold text-on-surface">{p.label}</span>
                      <span className="block text-[10px] leading-snug text-outline">{p.hint}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>
            <div className="font-bold text-on-surface">Per module</div>
            <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
              {PERM_MODULES.map((pm) => (
                <div key={pm.code} className="flex items-center justify-between rounded-xl bg-surface-container-low px-3 py-2">
                  <span className="font-semibold text-on-surface">
                    {pm.label}
                    {isSensitive(pm.code) && <span className="ml-1.5 rounded bg-amber-100 px-1 py-px text-[9px] font-bold uppercase text-amber-800">Sensitive</span>}
                  </span>
                  <select
                    value={permDraft[pm.code] ?? 'READ'}
                    onChange={(e) => setPermDraft((prev) => ({ ...prev, [pm.code]: e.target.value as PermLevel }))}
                    className="rounded-lg bg-white px-2.5 py-1 font-code-mono text-[11px] font-bold text-on-surface ring-1 ring-outline-variant/30"
                  >
                    <option value="NONE">NONE (Hidden / Denied)</option>
                    <option value="READ">READ (View Only)</option>
                    <option value="WRITE">WRITE (Create &amp; Edit)</option>
                    <option value="APPROVE">APPROVE (Full Control)</option>
                  </select>
                </div>
              ))}
            </div>
            <div className="rounded-xl bg-indigo-50 px-3 py-2 ring-1 ring-indigo-200">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-on-surface">
                  <Icon name="inventory_2" className="mr-1 align-middle text-[15px] text-indigo-700" />
                  Products &amp; stock
                </span>
                <select
                  value={stockDraft}
                  onChange={(e) => setStockDraft(e.target.value as PermLevel)}
                  className="max-w-[60%] rounded-lg bg-white px-2.5 py-1 font-code-mono text-[11px] font-bold text-on-surface ring-1 ring-outline-variant/30"
                >
                  {STOCK_LEVELS.map((l) => (
                    <option key={l.value} value={l.value} disabled={permMember.role === 'VIEWER' && (l.value === 'WRITE' || l.value === 'APPROVE')}>
                      {l.label}
                    </option>
                  ))}
                </select>
              </div>
              <p className="mt-1 text-[10px] leading-snug text-indigo-900/70">
                Separate from selling inside Sales &amp; Commerce: who may add products, change prices, receive, remove, count and move stock.
                Sellers usually only see it.
              </p>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setPermMember(null)} className="rounded-xl px-4 py-2 font-semibold text-on-surface-variant">Cancel</button>
              <button
                type="button"
                disabled={updateMember.isPending}
                onClick={() => updateMember.mutate({ memberId: permMember.id, body: { modulePermissions: { modules: permDraft, stock: stockDraft } } })}
                className="rounded-xl bg-primary px-4 py-2 font-semibold text-white"
              >
                Save Permissions
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Reset Member Password Modal */}
      <Modal open={!!resetMember} onClose={() => setResetMember(null)} title={resetMember ? `Reset Password — ${resetMember.user.name}` : 'Reset Password'}>
        {resetMember && (
          <form className="space-y-3 text-xs" onSubmit={(e) => (e.preventDefault(), resetPwdMut.mutate())}>
            <p className="text-on-surface-variant">Set a new temporary password for <strong>{resetMember.user.email}</strong> (min 8 characters).</p>
            <input
              type="text"
              required
              minLength={8}
              value={resetPass}
              onChange={(e) => setResetPass(e.target.value)}
              placeholder="New temporary password"
              className="w-full rounded-xl border border-outline-variant/40 px-3 py-2 font-code-mono"
            />
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setResetMember(null)} className="rounded-xl px-4 py-2 font-semibold text-on-surface-variant">Cancel</button>
              <button type="submit" disabled={resetPwdMut.isPending} className="rounded-xl bg-primary px-4 py-2 font-semibold text-white">Update Password</button>
            </div>
          </form>
        )}
      </Modal>
    </UserShell>
  );
}
