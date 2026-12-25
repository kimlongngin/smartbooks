import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { cx } from '@/lib/format';
import { useAuth, useActiveCompany, useCompany, useUi } from '@/stores';
import { Icon } from './ui';
import { CompanySelector } from './CompanySelector';
import { NotificationsMenu } from './NotificationsMenu';
import { AskAiButton } from './AskAiPanel';
import './FontSizeControl';
import { TOP_MENU_PAGES, TopHorizontalMenu, uniqueWork } from './TopHorizontalMenu';
import { orderSoundOn, playOrderAlert, type OrderAttention } from '@/lib/orderAlertSound';
import { useBranding } from '@/lib/branding';
import { GROUP_KM, LanguageSwitcher, NAV_KM, useI18n } from '@/lib/i18n';

export interface NavItem {
  to: string;
  label: string;
  icon: string;
  hint?: string;
  match?: string[]; // extra path prefixes that mark the item active
  exact?: boolean; // active only on this exact path (not its sub-pages)
  group?: string;
  moduleCode?: string;
}

// Short names under the rail icons [English, Khmer]
const GROUP_SHORT: Record<string, [string, string]> = {
  'Employee Portal': ['Portal', 'បុគ្គលិក'],
  'Sales & Commerce': ['Sales', 'លក់'],
  CRM: ['CRM', 'CRM'],
  'Customers & Billing': ['Billing', 'វិក្កយបត្រ'],
  'Stock Management': ['Stock', 'ស្តុក'],
  Education: ['Courses', 'វគ្គសិក្សា'],
  'Accounting & Finance': ['Accounts', 'គណនេយ្យ'],
  'Payroll & HR': ['HR', 'ប្រាក់ខែ'],
  'Data & Analytics': ['Data', 'ទិន្នន័យ'],
  Meetings: ['Meetings', 'ប្រជុំ'],
  Documents: ['Docs', 'ឯកសារ'],
  Workspace: ['Settings', 'ការកំណត់'],
  Tools: ['Tools', 'ឧបករណ៍'],
};

// Modules reached from the header menus instead of the left rail (the rail still shows them on small screens)
const HEADER_GROUPS = new Set(['Sales & Commerce', 'Customers & Billing']);

const GROUP_META: Record<string, { icon: string; tone: string }> = {
  'Employee Portal': { icon: 'badge', tone: 'text-indigo-500' },
  'Sales & Commerce': { icon: 'storefront', tone: 'text-rose-500' },
  CRM: { icon: 'handshake', tone: 'text-violet-500' },
  'Customers & Billing': { icon: 'request_quote', tone: 'text-blue-600' },
  'Stock Management': { icon: 'warehouse', tone: 'text-amber-600' },
  Education: { icon: 'school', tone: 'text-teal-500' },
  'Accounting & Finance': { icon: 'account_balance', tone: 'text-emerald-600' },
  'Payroll & HR': { icon: 'groups', tone: 'text-indigo-500' },
  'Data & Analytics': { icon: 'analytics', tone: 'text-violet-500' },
  Meetings: { icon: 'record_voice_over', tone: 'text-violet-500' },
  Documents: { icon: 'description', tone: 'text-indigo-500' },
  Workspace: { icon: 'tune', tone: 'text-slate-500' },
  Tools: { icon: 'build', tone: 'text-amber-600' },
};

function useHealth() {
  return useQuery({
    queryKey: ['health'],
    queryFn: () => api<{ status: string; db: boolean; redis: boolean; dbLatencyMs: number | null }>('/health'),
    refetchInterval: 30000,
  });
}

function ProfileMenu({ subtitle, placement = 'header' }: { subtitle: string; placement?: 'header' | 'rail' }) {
  const { user, logout } = useAuth();
  const { t } = useI18n();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; bottom?: number; top?: number }>({ left: 116, bottom: 16 });
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (btnRef.current?.contains(e.target as Node) || menuRef.current?.contains(e.target as Node)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const initials = (user?.name ?? '?')
    .split(' ')
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
  const isRail = placement === 'rail';

  const toggle = () => {
    if (open) {
      setOpen(false);
      return;
    }
    const rect = btnRef.current?.getBoundingClientRect();
    if (rect) {
      if (isRail) {
        setPos({ left: rect.right + 12, bottom: Math.max(12, window.innerHeight - rect.bottom) });
      } else {
        setPos({ left: Math.max(12, rect.right - 240), top: rect.bottom + 8 });
      }
    }
    setOpen(true);
  };

  return (
    <div className="relative flex justify-center">
      <button
        ref={btnRef}
        type="button"
        title={`${user?.name ?? ''} · ${subtitle}`}
        aria-label={user?.name ?? 'Account menu'}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={toggle}
        className={cx(
          'relative flex h-10 w-10 items-center justify-center rounded-full bg-gradient-to-br from-slate-800 to-slate-950 text-[12px] font-bold tracking-wide text-white shadow-sm transition-all duration-150',
          open ? 'ring-2 ring-blue-500 ring-offset-2' : 'ring-2 ring-slate-200/80 hover:ring-blue-300',
        )}
      >
        {initials}
        <span className="absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-emerald-500 ring-2 ring-white" />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            role="menu"
            style={{ left: pos.left, top: pos.top, bottom: pos.bottom }}
            className="fixed z-[80] w-60 rounded-2xl border border-slate-200/90 bg-white p-1.5 shadow-2xl ring-1 ring-slate-900/5"
          >
            <div className="flex items-center gap-2.5 border-b border-slate-100 px-2.5 py-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-slate-800 to-slate-950 text-xs font-bold text-white">
                {initials}
              </span>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[13px] font-bold text-slate-900">{user?.name}</div>
                <div className="truncate font-code-mono text-[11px] text-slate-500">{user?.email}</div>
              </div>
            </div>
            <Link role="menuitem" to="/app/settings" className="mt-1 flex items-center gap-2.5 rounded-xl px-2.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50" onClick={() => setOpen(false)}>
              <Icon name="tune" className="text-[17px] text-slate-400" /> {t('Settings', 'ការកំណត់')}
            </Link>
            <button
              role="menuitem"
              type="button"
              className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-xs font-semibold text-rose-600 transition-colors hover:bg-rose-50"
              onClick={async () => {
                await logout();
                nav('/login');
              }}
            >
              <Icon name="logout" className="text-[17px]" /> {t('Sign out', 'ចាកចេញ')}
            </button>
          </div>,
          document.body,
        )}
    </div>
  );
}

function SearchBox({ placeholder, target }: { placeholder: string; target: string }) {
  const nav = useNavigate();
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        ref.current?.focus();
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  return (
    <form
      role="search"
      className="relative hidden w-60 md:block xl:w-72"
      onSubmit={(e) => {
        e.preventDefault();
        const q = ref.current?.value.trim();
        if (q) nav(`${target}?q=${encodeURIComponent(q)}`);
      }}
    >
      <Icon name="search" className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[16px] text-slate-400" />
      <input ref={ref} aria-label="Search" className="h-8 w-full rounded-lg border border-slate-200 bg-slate-50/70 pl-8 pr-14 text-xs text-slate-800 placeholder:text-slate-400 focus:border-blue-400 focus:bg-white focus:outline-none" placeholder={placeholder} type="search" />
      <kbd className="absolute right-2 top-1/2 -translate-y-1/2 rounded border border-slate-200 bg-white px-1.5 py-0.5 font-code-mono text-[10px] text-slate-400">⌘K</kbd>
    </form>
  );
}

export interface ModuleTab {
  to: string;
  label: string;
  title: string;
  icon: string;
  count: number;
  alert: boolean;
  locked: boolean;
  active: boolean;
}

/**
 * The pages of the module chosen on the left rail, as big tabs under the header.
 * Tabs that do not fit go under "More ▾" (the open page always stays visible).
 */
function ModuleTabs({ items, moreLabel }: { items: ModuleTab[]; moreLabel: string }) {
  const outerRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const [fit, setFit] = useState(items.length);
  const [moreOpen, setMoreOpen] = useState(false);
  const loc = useLocation();
  const sig = items.map((i) => `${i.to}|${i.label}|${i.count}`).join('/');

  useLayoutEffect(() => {
    const outer = outerRef.current;
    const meas = measureRef.current;
    if (!outer || !meas) return;
    const calc = () => {
      const GAP = 4;
      const MORE = 132;
      const widths = Array.from(meas.children).map((c) => (c as HTMLElement).offsetWidth + GAP);
      const avail = outer.clientWidth;
      if (widths.reduce((a, b) => a + b, 0) <= avail) {
        setFit(widths.length);
        return;
      }
      let used = 0;
      let n = 0;
      for (const w of widths) {
        if (used + w > avail - MORE) break;
        used += w;
        n += 1;
      }
      setFit(Math.max(1, n));
    };
    calc();
    const ro = new ResizeObserver(calc);
    ro.observe(outer);
    return () => ro.disconnect();
  }, [sig]);

  useEffect(() => setMoreOpen(false), [loc.pathname, loc.search]);
  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMoreOpen(false);
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [moreOpen]);

  let shown = items.slice(0, fit);
  let rest = items.slice(fit);
  const activeIdx = items.findIndex((i) => i.active);
  if (activeIdx >= fit && fit > 0) {
    shown = [...items.slice(0, fit - 1), items[activeIdx]];
    rest = items.filter((_, i) => i >= fit - 1 && i !== activeIdx);
  }
  const restCount = rest.reduce((s, i) => s + (i.locked ? 0 : i.count), 0);
  const restAlert = rest.some((i) => i.alert && i.count > 0);

  const badge = (it: ModuleTab) =>
    it.locked ? (
      <Icon name="lock" className="shrink-0 text-[14px] text-amber-600" />
    ) : null;

  const tabCls = (it: ModuleTab) =>
    cx(
      'relative flex h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-xl px-3.5 text-[15px] transition-colors',
      it.active ? 'bg-blue-50 font-semibold text-blue-700 ring-1 ring-blue-200' : 'font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900',
      it.locked && 'opacity-60',
    );

  return (
    <div ref={outerRef} className="flex min-w-0 flex-1 items-center gap-1">
      <div className="relative flex min-w-0 items-center gap-1 overflow-hidden">
        {shown.map((it) => (
          <NavLink key={it.to} to={it.to} title={it.title} aria-current={it.active ? 'page' : undefined} className={tabCls(it)}>
            <Icon name={it.icon} className={cx('text-[20px]', it.active ? 'text-blue-600' : 'text-slate-400')} />
            <span>{it.label}</span>
            {badge(it)}
          </NavLink>
        ))}
        {/* invisible copy used to measure how many tabs fit */}
        <div ref={measureRef} aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 flex items-center gap-1">
          {items.map((it) => (
            <span key={it.to} className={tabCls(it)}>
              <Icon name={it.icon} className="text-[20px]" />
              <span>{it.label}</span>
              {badge(it)}
            </span>
          ))}
        </div>
      </div>
      {rest.length > 0 && (
        <div ref={moreRef} className="relative shrink-0">
          <button
            type="button"
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((v) => !v)}
            className={cx(
              'flex h-11 items-center gap-1.5 rounded-xl px-3.5 text-[15px] font-semibold transition-colors',
              moreOpen ? 'bg-blue-600 text-white' : 'text-slate-700 hover:bg-slate-100',
            )}
          >
            {moreLabel}
            <Icon name="expand_more" className={cx('text-[20px] transition-transform', moreOpen && 'rotate-180')} />
          </button>
          {moreOpen && (
            <div role="menu" className="absolute right-0 top-full z-50 mt-2 max-h-[70vh] w-72 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-2 shadow-2xl">
              {rest.map((it) => (
                <NavLink
                  key={it.to}
                  to={it.to}
                  role="menuitem"
                  title={it.title}
                  className={cx(
                    'flex items-center gap-3 rounded-xl px-3 py-2.5 text-[15px] transition-colors',
                    it.active ? 'bg-blue-50 font-semibold text-blue-700' : 'font-medium text-slate-700 hover:bg-slate-50',
                    it.locked && 'opacity-60',
                  )}
                >
                  <Icon name={it.icon} className="text-[20px] text-slate-400" />
                  <span className="min-w-0 flex-1 truncate">{it.label}</span>
                  {badge(it)}
                </NavLink>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function isActive(pathname: string, item: NavItem) {
  if (item.exact) return pathname === item.to || (item.match ?? []).some((p) => pathname === p || pathname.startsWith(`${p}/`));
  return [item.to, ...(item.match ?? [])].some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** A Member/Viewer whose admin hasn't assigned them any module yet. */
function NoAccessYetPanel() {
  return (
    <div className="flex min-h-[70vh] items-center justify-center p-6">
      <div className="max-w-md rounded-3xl bg-surface-container-lowest p-8 text-center shadow-md ring-1 ring-outline-variant/15">
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-indigo-50 text-indigo-600">
          <Icon name="hourglass_empty" className="text-[28px]" />
        </span>
        <h1 className="mt-4 text-lg font-bold text-on-surface">Nothing assigned to you yet</h1>
        <p className="mt-1.5 text-sm text-on-surface-variant">
          Your account is ready. Ask your company owner or admin to give you access to the areas you work in — they will appear in the menu.
        </p>
        <Link to="/app/settings" className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-surface-container-low px-5 py-2.5 text-sm font-semibold text-on-surface ring-1 ring-outline-variant/30 hover:bg-surface-container">
          <Icon name="person" className="text-[18px]" /> My Account
        </Link>
      </div>
    </div>
  );
}

/** Shown to Members/Viewers who open an Owner/Admin page (company setup, members, billing) directly. */
function AdminOnlyPanel() {
  return (
    <div className="flex min-h-[70vh] items-center justify-center p-6">
      <div className="max-w-md rounded-3xl bg-surface-container-lowest p-8 text-center shadow-md ring-1 ring-outline-variant/15">
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-slate-100 text-slate-600">
          <Icon name="admin_panel_settings" className="text-[28px]" />
        </span>
        <h1 className="mt-4 text-lg font-bold text-on-surface">Only owners and admins can open this page</h1>
        <p className="mt-1.5 text-sm text-on-surface-variant">Company setup, members and billing are managed by your company owner or admin.</p>
        <Link to="/app/settings" className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-surface-container-low px-5 py-2.5 text-sm font-semibold text-on-surface ring-1 ring-outline-variant/30 hover:bg-surface-container">
          <Icon name="person" className="text-[18px]" /> Go to My Account
        </Link>
      </div>
    </div>
  );
}

/** Shown instead of a module page the company hasn't paid for (or the member may not open). */
function ModuleLockedPanel({ label, module: mod, canUpgrade }: { label: string; module: { readAllowed?: boolean; reason: string | null }; canUpgrade: boolean }) {
  const { t } = useI18n();
  const planLocked = mod.readAllowed === false;
  return (
    <div className="flex min-h-[70vh] items-center justify-center p-6">
      <div className="max-w-md rounded-3xl bg-surface-container-lowest p-8 text-center shadow-md ring-1 ring-outline-variant/15">
        <span className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-amber-100 text-amber-700">
          <Icon name="lock" className="text-[28px]" />
        </span>
        <h1 className="mt-4 text-lg font-bold text-on-surface">{planLocked ? t(`${label} is not in your plan`, `${label} មិនមានក្នុងគម្រោងរបស់អ្នក`) : t(`You don't have access to ${label}`, `អ្នកមិនមានសិទ្ធិចូល ${label}`)}</h1>
        <p className="mt-1.5 text-sm text-on-surface-variant">
          {planLocked
            ? canUpgrade
              ? t(mod.reason || 'Upgrade your plan in Billing & Plan to use it. Your data is kept.', 'សូមដំឡើងគម្រោងនៅ វិក្កយបត្រ និងគម្រោង ដើម្បីប្រើ។ ទិន្នន័យរបស់អ្នកនៅដដែល។')
              : t('Your company plan does not include this. Ask your company owner or admin if you need it.', 'គម្រោងក្រុមហ៊ុនមិនមានមុខងារនេះទេ។ សូមសួរម្ចាស់ ឬអ្នកគ្រប់គ្រងក្រុមហ៊ុន។')
            : t('Ask your company admin to give you access on the Members & Roles page.', 'សូមស្នើអ្នកគ្រប់គ្រងក្រុមហ៊ុនផ្ដល់សិទ្ធិនៅទំព័រ សមាជិក និងតួនាទី។')}
        </p>
        {planLocked && canUpgrade && (
          <Link to="/app/billing" className="mt-5 inline-flex items-center gap-1.5 rounded-full bg-primary px-5 py-2.5 text-sm font-bold text-on-primary shadow-sm hover:bg-primary-container">
            <Icon name="workspace_premium" className="text-[18px]" /> {t('See plans', 'មើលគម្រោង')}
          </Link>
        )}
      </div>
    </div>
  );
}

/** User portal shell — clean Krumath-inspired light icon-first sidebar & minimal header. */
export function UserShell({ children, breadcrumb }: { children: ReactNode; breadcrumb?: ReactNode }) {
  const { user } = useAuth();
  const { km, t } = useI18n();
  const { companyName } = useBranding();
  const activeCompany = useActiveCompany();
  const companies = useCompany((st) => st.companies);
  // Owners/Admins of the active company (and platform admins) manage the workspace: setup, companies, billing.
  const isWorkspaceAdmin = user?.role === 'ADMIN' || activeCompany?.myRole === 'OWNER' || activeCompany?.myRole === 'ADMIN';
  const workspaceLabel = activeCompany ? activeCompany.displayName || activeCompany.name : companyName;
  const { sidebarCollapsed, toggleSidebar, mobileNavOpen, setMobileNav } = useUi();
  const loc = useLocation();
  const health = useHealth();
  const entQ = useQuery({
    queryKey: ['subscriptions', 'entitlements', activeCompany?.id],
    queryFn: () =>
      api<{
        subscription: { status: string; trialDaysRemaining: number; readOnly: boolean; planName: string };
        seatClass?: 'BUSINESS' | 'EMPLOYEE_SELF_SERVICE';
        employeeLinked?: boolean;
        quotas?: { aiVideoFlow?: boolean } & Record<string, unknown>;
        modules: Record<string, { enabled: boolean; readOnly: boolean; readAllowed?: boolean; canRead: boolean; canWrite: boolean; userPermission: string; reason: string | null }>;
      }>('/subscriptions/entitlements'),
    enabled: Boolean(activeCompany?.id),
    staleTime: 60_000,
    retry: false,
  });
  useEffect(() => setMobileNav(false), [loc.pathname, setMobileNav]);
  const isEssOnlySeat = entQ.data?.seatClass === 'EMPLOYEE_SELF_SERVICE';
  const navigate = useNavigate();
  // Employee Portal seats can only use the portal and their own account settings; the API refuses the rest.
  useEffect(() => {
    if (isEssOnlySeat && !/^\/app\/(ess|settings)(\/|$)/.test(loc.pathname)) navigate('/app/ess', { replace: true });
  }, [isEssOnlySeat, loc.pathname, navigate]);
  const items: (NavItem & { iconBg: string; group?: string })[] = isEssOnlySeat
    ? [
        { to: '/app/ess', label: 'My Dashboard', hint: 'Today’s shifts, requests & summary', icon: 'space_dashboard', iconBg: 'bg-indigo-600 text-white', group: 'Employee Portal' },
        { to: '/app/ess/checkin', label: 'Check-In & QR', hint: 'Scan QR or clock in/out', icon: 'qr_code_scanner', iconBg: 'bg-emerald-600 text-white', group: 'Employee Portal' },
        { to: '/app/ess/attendance', label: 'My Attendance', hint: 'Daily check-in logs & hours', icon: 'schedule', iconBg: 'bg-teal-600 text-white', group: 'Employee Portal' },
        { to: '/app/ess/schedule', label: 'My Schedule', hint: 'Upcoming work shifts', icon: 'calendar_month', iconBg: 'bg-sky-600 text-white', group: 'Employee Portal' },
        { to: '/app/ess/overtime', label: 'Overtime Requests', hint: 'Submit and track OT hours', icon: 'more_time', iconBg: 'bg-violet-600 text-white', group: 'Employee Portal' },
        { to: '/app/ess/leave', label: 'Leave Requests', hint: 'Request time off & balances', icon: 'event_busy', iconBg: 'bg-amber-600 text-white', group: 'Employee Portal' },
        { to: '/app/ess/payslips', label: 'My Payslips', hint: 'View and download salary slips', icon: 'description', iconBg: 'bg-rose-600 text-white', group: 'Employee Portal' },
        { to: '/app/ess/team', label: 'Team Approvals', hint: 'Approve team leave & OT', icon: 'supervisor_account', iconBg: 'bg-blue-600 text-white', group: 'Employee Portal' },
        { to: '/app/ess/profile', label: 'My Profile', hint: 'Personal details & contact', icon: 'person', iconBg: 'bg-slate-600 text-white', group: 'Employee Portal' },
        { to: '/app/settings', label: 'Account Settings', hint: 'Password & preferences', icon: 'tune', iconBg: 'bg-rose-500 text-white', group: 'Workspace' },
      ]
    : [
    // Overview is the data workspace home (uploads, datasets, dashboards), so it follows BI access
    { to: '/app/overview', label: 'Overview', hint: 'Workspace home & quick actions', icon: 'space_dashboard', iconBg: 'bg-blue-500 text-white', moduleCode: 'bi_analytics' },
    ...(isWorkspaceAdmin || entQ.data?.employeeLinked
      ? [{ to: '/app/ess', label: 'My Employee Portal', hint: 'Self-service check-in & payslips', icon: 'badge', iconBg: 'bg-indigo-600 text-white', match: ['/app/ess'] }]
      : []),

    // Meetings (near the top: used across every department)
    { to: '/app/meetings', label: 'All Meetings', hint: 'Folders, meetings & transcripts', icon: 'folder_shared', iconBg: 'bg-violet-600 text-white', group: 'Meetings', moduleCode: 'meetings', exact: true },
    { to: '/app/meetings/live', label: 'Live Transcription', hint: 'Record & transcribe as people talk', icon: 'mic', iconBg: 'bg-rose-600 text-white', group: 'Meetings', moduleCode: 'meetings' },
    { to: '/app/meetings/upload', label: 'Upload SRT / Audio', hint: 'Turn a recording or subtitles into text', icon: 'upload_file', iconBg: 'bg-sky-600 text-white', group: 'Meetings', moduleCode: 'meetings' },

    // Sales & Commerce
    { to: '/app/commerce', label: 'Sales & Commerce', hint: 'Products, stock & orders', icon: 'storefront', iconBg: 'bg-rose-600 text-white', group: 'Sales & Commerce', moduleCode: 'sales_commerce' },
    { to: '/app/sales-inbox', label: 'Sales Inbox', hint: 'Live customer chats & comments', icon: 'forum', iconBg: 'bg-indigo-600 text-white', group: 'Sales & Commerce', moduleCode: 'sales_commerce' },
    { to: '/app/sales/ai-agent', label: 'AI Sales Studio', hint: 'AI sales, RAG, orders & KHQR', icon: 'smart_toy', iconBg: 'bg-indigo-600 text-white', group: 'Sales & Commerce', moduleCode: 'sales_commerce' },
    // In no plan: shown only to a company whose custom entitlements turn it on
    ...(entQ.data?.quotas?.aiVideoFlow
      ? [{ to: '/app/sales/video-flow', label: 'AI Video Flow', hint: 'Node video editor & Gemini ads', icon: 'movie_filter', iconBg: 'bg-emerald-600 text-white', group: 'Sales & Commerce', moduleCode: 'sales_commerce' }]
      : []),
    { to: '/app/sales-invoices', label: 'Sales Invoices', hint: 'Create & print customer invoices', icon: 'receipt_long', iconBg: 'bg-emerald-600 text-white', group: 'Sales & Commerce', moduleCode: 'sales_commerce' },
    { to: '/app/reports/sales', label: 'Sales Report', hint: 'Sales, profit, products, customers & sellers', icon: 'monitoring', iconBg: 'bg-blue-600 text-white', group: 'Sales & Commerce', moduleCode: 'sales_commerce' },
    { to: '/app/social', label: 'Social Media Posts', hint: 'Publish posts & track comments', icon: 'campaign', iconBg: 'bg-blue-600 text-white', group: 'Sales & Commerce', moduleCode: 'social_commerce' },

    // CRM (own module on the left rail)
    { to: '/app/crm/overview', label: 'CRM Overview', hint: 'Sales KPIs & funnel health', icon: 'handshake', iconBg: 'bg-violet-600 text-white', group: 'CRM', moduleCode: 'crm', match: ['/app/crm/settings'] },
    { to: '/app/crm/leads', label: 'Leads', hint: 'Capture & qualify prospects', icon: 'person_search', iconBg: 'bg-sky-600 text-white', group: 'CRM', moduleCode: 'crm' },
    { to: '/app/crm/pipeline', label: 'Sales Pipeline', hint: 'Drag deals across stages', icon: 'view_kanban', iconBg: 'bg-amber-600 text-white', group: 'CRM', moduleCode: 'crm' },
    { to: '/app/crm/customers', label: 'Customers 360°', hint: 'Profiles, orders & history', icon: 'groups', iconBg: 'bg-teal-600 text-white', group: 'CRM', moduleCode: 'crm' },
    { to: '/app/crm/tasks', label: 'Tasks & Follow-ups', hint: 'Reminders & call checklists', icon: 'task_alt', iconBg: 'bg-fuchsia-600 text-white', group: 'CRM', moduleCode: 'crm' },

    // Customers & Billing (reached from the CUSTOMERS header menu)
    { to: '/app/customers/income-tracker', label: 'Income Tracker', hint: 'Not invoiced, unpaid, overdue & paid', icon: 'query_stats', iconBg: 'bg-emerald-600 text-white', group: 'Customers & Billing', moduleCode: 'sales_commerce' },
    { to: '/app/customers/statements', label: 'Customer Statements', hint: 'Account summary to print or send', icon: 'description', iconBg: 'bg-sky-600 text-white', group: 'Customers & Billing', moduleCode: 'sales_commerce' },
    { to: '/app/customers/batch-invoices', label: 'Batch Invoices', hint: 'Same charge to many customers', icon: 'library_add', iconBg: 'bg-indigo-600 text-white', group: 'Customers & Billing', moduleCode: 'sales_commerce' },
    { to: '/app/customers/finance-charges', label: 'Terms & Finance Charges', hint: 'Due dates & interest on late balances', icon: 'percent', iconBg: 'bg-rose-600 text-white', group: 'Customers & Billing', moduleCode: 'sales_commerce' },
    { to: '/app/customers/pricing', label: 'Prices & Promotions', hint: 'Price levels, promotions & bulk price change', icon: 'sell', iconBg: 'bg-fuchsia-600 text-white', group: 'Customers & Billing', moduleCode: 'sales_commerce' },
    { to: '/app/sales/fulfillment', label: 'Fulfillment Worksheet', hint: 'Which orders can ship with stock on hand', icon: 'inventory', iconBg: 'bg-amber-600 text-white', group: 'Customers & Billing', moduleCode: 'sales_commerce' },
    { to: '/app/sales/deliveries', label: 'Deliveries', hint: 'Send, track and confirm customer deliveries', icon: 'local_shipping', iconBg: 'bg-indigo-600 text-white', group: 'Customers & Billing', moduleCode: 'sales_commerce' },

    // Stock Management
    { to: '/app/stock', label: 'Stock Overview', hint: 'On hand by warehouse, low & out', icon: 'inventory_2', iconBg: 'bg-amber-600 text-white', group: 'Stock Management', moduleCode: 'sales_commerce', exact: true },
    { to: '/app/stock/products', label: 'Products', hint: 'Add & edit products, prices & cost prices', icon: 'category', iconBg: 'bg-emerald-600 text-white', group: 'Stock Management', moduleCode: 'sales_commerce' },
    { to: '/app/stock/inventory', label: 'Inventory & Counts', hint: 'Levels, reorder, stock count & movement history', icon: 'fact_check', iconBg: 'bg-orange-600 text-white', group: 'Stock Management', moduleCode: 'sales_commerce' },
    { to: '/app/stock/transfers', label: 'Stock Transfers', hint: 'Move stock between warehouses', icon: 'local_shipping', iconBg: 'bg-blue-600 text-white', group: 'Stock Management', moduleCode: 'sales_commerce' },
    { to: '/app/stock/approvals', label: 'Transfer Approvals', hint: 'Approve or reject requests', icon: 'approval', iconBg: 'bg-rose-600 text-white', group: 'Stock Management', moduleCode: 'sales_commerce' },
    { to: '/app/stock/reports', label: 'Stock Reports', hint: 'Print & export Excel / CSV', icon: 'summarize', iconBg: 'bg-emerald-600 text-white', group: 'Stock Management', moduleCode: 'sales_commerce' },
    { to: '/app/stock/settings', label: 'Warehouses & Policies', hint: 'Warehouses, branches & approval rules', icon: 'warehouse', iconBg: 'bg-slate-600 text-white', group: 'Stock Management', moduleCode: 'sales_commerce' },

    // Education & Courses (restricted to nginkimlong@gmail.com)
    ...(user?.email?.toLowerCase() === 'nginkimlong@gmail.com'
      ? [{ to: '/app/tuition', label: 'Short Courses', hint: 'Classes, rosters & tuition', icon: 'school', iconBg: 'bg-teal-600 text-white', group: 'Education', moduleCode: 'education' }]
      : []),

    // Accounting & Finance
    { to: '/app/accounting', label: 'Financial Overview', hint: 'Cashflow, P&L & balances', icon: 'grid_view', iconBg: 'bg-emerald-600 text-white', group: 'Accounting & Finance', moduleCode: 'accounting_finance' },
    { to: '/app/accounting/close', label: 'Month-End Close', hint: 'One click: sale → books → tax payment', icon: 'bolt', iconBg: 'bg-gradient-to-br from-blue-600 to-indigo-600 text-white', group: 'Accounting & Finance', moduleCode: 'accounting_finance' },
    { to: '/app/accounting/coa', label: 'Chart of Accounts', hint: 'Manage GL account codes', icon: 'menu_book', iconBg: 'bg-indigo-600 text-white', group: 'Accounting & Finance', moduleCode: 'accounting_finance' },
    { to: '/app/accounting/journals', label: 'Journal Entries', hint: 'Double-entry vouchers & logs', icon: 'edit_note', iconBg: 'bg-violet-600 text-white', group: 'Accounting & Finance', moduleCode: 'accounting_finance' },
    { to: '/app/accounting/ar', label: 'Accounts Receivable', hint: 'Customer invoices & aging', icon: 'groups', iconBg: 'bg-sky-600 text-white', group: 'Accounting & Finance', moduleCode: 'accounting_finance' },
    { to: '/app/accounting/ap', label: 'Accounts Payable', hint: 'Vendor bills & due dates', icon: 'request_quote', iconBg: 'bg-amber-600 text-white', group: 'Accounting & Finance', moduleCode: 'accounting_finance' },
    { to: '/app/accounting/bank', label: 'Cash & Bank', hint: 'Bank accounts & reconciliation', icon: 'account_balance', iconBg: 'bg-teal-600 text-white', group: 'Accounting & Finance', moduleCode: 'accounting_finance' },
    { to: '/app/accounting/expenses', label: 'Expense Management', hint: 'Record & categorize spending', icon: 'receipt_long', iconBg: 'bg-rose-600 text-white', group: 'Accounting & Finance', moduleCode: 'accounting_finance' },
    { to: '/app/accounting/ledger', label: 'General Ledger', hint: 'Detailed account movements', icon: 'library_books', iconBg: 'bg-blue-600 text-white', group: 'Accounting & Finance', moduleCode: 'accounting_finance' },
    { to: '/app/accounting/reports', label: 'Financial Reports', hint: 'Trial balance, P&L & balance sheet', icon: 'bar_chart', iconBg: 'bg-emerald-700 text-white', group: 'Accounting & Finance', moduleCode: 'accounting_finance' },
    { to: '/app/tax', label: 'Tax Center (GDT)', hint: 'Monthly VAT, WHT & GDT filings', icon: 'account_balance_wallet', iconBg: 'bg-amber-700 text-white', group: 'Accounting & Finance', moduleCode: 'accounting_finance' },
    { to: '/app/accounting/periods', label: 'Period Closing', hint: 'Lock closed accounting months', icon: 'event_available', iconBg: 'bg-slate-600 text-white', group: 'Accounting & Finance', moduleCode: 'accounting_finance' },
    { to: '/app/accounting/settings', label: 'Accounting Settings', hint: 'Fiscal year & default accounts', icon: 'tune', iconBg: 'bg-indigo-500 text-white', group: 'Accounting & Finance', moduleCode: 'accounting_finance' },

    // Payroll & HR
    { to: '/app/payroll', label: 'Payroll Overview', hint: 'Headcount & monthly payroll', icon: 'badge', iconBg: 'bg-indigo-600 text-white', group: 'Payroll & HR', moduleCode: 'payroll_hr' },
    { to: '/app/hr-config', label: 'HR Configuration', hint: 'Departments, branches & shifts', icon: 'account_tree', iconBg: 'bg-violet-700 text-white', group: 'Payroll & HR', moduleCode: 'payroll_hr' },
    { to: '/app/payroll/employees', label: 'Employee Directory', hint: 'Staff records & contracts', icon: 'groups', iconBg: 'bg-sky-600 text-white', group: 'Payroll & HR', moduleCode: 'payroll_hr' },
    { to: '/app/attendance', label: 'Attendance & OT', hint: 'Daily logs, QR & overtime', icon: 'schedule', iconBg: 'bg-teal-600 text-white', group: 'Payroll & HR', moduleCode: 'payroll_hr' },
    { to: '/app/payroll/leave', label: 'Leave Management', hint: 'Leave requests & entitlements', icon: 'event_busy', iconBg: 'bg-amber-600 text-white', group: 'Payroll & HR', moduleCode: 'payroll_hr' },
    { to: '/app/payroll/components', label: 'Salary Config', hint: 'Allowances & deductions', icon: 'tune', iconBg: 'bg-violet-600 text-white', group: 'Payroll & HR', moduleCode: 'payroll_hr' },
    { to: '/app/payroll/runs', label: 'Payroll Processing', hint: 'Calculate monthly pay runs', icon: 'payments', iconBg: 'bg-emerald-600 text-white', group: 'Payroll & HR', moduleCode: 'payroll_hr' },
    { to: '/app/payroll/approvals', label: 'Payroll Approvals', hint: 'Review & sign off pay runs', icon: 'verified_user', iconBg: 'bg-blue-600 text-white', group: 'Payroll & HR', moduleCode: 'payroll_hr' },
    { to: '/app/payroll/payments', label: 'Salary Payments', hint: 'Disbursement & bank export', icon: 'account_balance', iconBg: 'bg-emerald-700 text-white', group: 'Payroll & HR', moduleCode: 'payroll_hr' },
    { to: '/app/payroll/payslips', label: 'Payslips (PDF)', hint: 'Generate & share staff slips', icon: 'description', iconBg: 'bg-rose-600 text-white', group: 'Payroll & HR', moduleCode: 'payroll_hr' },
    { to: '/app/payroll/tax-nssf', label: 'Tax & NSSF', hint: 'TOS & NSSF compliance reports', icon: 'gavel', iconBg: 'bg-amber-700 text-white', group: 'Payroll & HR', moduleCode: 'payroll_hr' },
    { to: '/app/payroll/analytics', label: 'Payroll Analytics', hint: 'Labor cost trends & breakdown', icon: 'bar_chart', iconBg: 'bg-fuchsia-600 text-white', group: 'Payroll & HR', moduleCode: 'payroll_hr' },
    { to: '/app/automation', label: 'Automation & Reports', hint: 'Scheduled alerts & exports', icon: 'hub', iconBg: 'bg-indigo-700 text-white', group: 'Payroll & HR', moduleCode: 'bi_analytics' },
    { to: '/app/payroll/settings', label: 'Payroll Settings', hint: 'Pay cycles & tax rules', icon: 'settings', iconBg: 'bg-slate-600 text-white', group: 'Payroll & HR', moduleCode: 'payroll_hr' },

    // Data & BI Analytics
    { to: '/app/dashboards', label: 'Dashboards', hint: 'Interactive KPI boards', icon: 'analytics', iconBg: 'bg-violet-500 text-white', group: 'Data & Analytics', moduleCode: 'bi_analytics' },
    { to: '/app/datasets', label: 'Datasets', hint: 'Browse & query business tables', icon: 'database', iconBg: 'bg-emerald-500 text-white', group: 'Data & Analytics', moduleCode: 'bi_analytics' },
    { to: '/app/merge', label: 'Merge Excel', hint: 'Combine multiple workbooks', icon: 'merge', iconBg: 'bg-teal-500 text-white', group: 'Data & Analytics', moduleCode: 'advanced_etl' },
    { to: '/app/forms', label: 'Smart Forms', hint: 'Build intake & approval forms', icon: 'dynamic_form', iconBg: 'bg-fuchsia-600 text-white', group: 'Data & Analytics', moduleCode: 'smart_forms' },
    { to: '/app/ai-studio', label: 'AI Studio', hint: 'Auto-analyze schemas & insights', icon: 'auto_awesome', iconBg: 'bg-pink-500 text-white', group: 'Data & Analytics', moduleCode: 'ai_services' },
    { to: '/app/templates', label: 'Templates', hint: 'Ready-made dashboard layouts', icon: 'dashboard_customize', iconBg: 'bg-amber-500 text-white', group: 'Data & Analytics', moduleCode: 'bi_analytics' },
    { to: '/app/history', label: 'History', hint: 'Past uploads & ETL runs', icon: 'history_toggle_off', iconBg: 'bg-cyan-500 text-white', group: 'Data & Analytics', moduleCode: 'bi_analytics' },

    // Documents
    { to: '/app/documents', label: 'Document Studio', hint: 'Design & print branded docs', icon: 'print', iconBg: 'bg-indigo-600 text-white', group: 'Documents', moduleCode: 'document_studio' },

    // Workspace & Account
    { to: '/app/company-setup', label: 'Company Setup', hint: 'Branding, tax ID & settings', icon: 'domain', iconBg: 'bg-indigo-600 text-white', group: 'Workspace' },
    { to: '/app/companies', label: 'Companies', hint: 'Switch or create workspaces', icon: 'business', iconBg: 'bg-sky-500 text-white', group: 'Workspace' },
    { to: '/app/billing', label: 'Billing', hint: 'Plan, modules & invoices', icon: 'credit_card', match: ['/app/checkout'], iconBg: 'bg-emerald-600 text-white', group: 'Workspace' },
    { to: '/app/settings', label: 'My Account', hint: 'Profile & security settings', icon: 'person', iconBg: 'bg-rose-500 text-white', group: 'Workspace' },
  ];
  const [navFilter, setNavFilter] = useState('');
  const [closedGroups, setClosedGroups] = useState<Record<string, boolean>>(() => {
    try {
      const saved = window.localStorage.getItem('nexora-nav-closed-groups');
      return saved ? (JSON.parse(saved) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });
  const saveClosedGroups = (next: Record<string, boolean>) => {
    try {
      window.localStorage.setItem('nexora-nav-closed-groups', JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };
  const toggleGroup = (g: string) => {
    setClosedGroups((prev) => {
      const next = { ...prev, [g]: !prev[g] };
      saveClosedGroups(next);
      return next;
    });
  };
  // Keyboard shortcut: Cmd/Ctrl + B toggles sidebar smoothly
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleSidebar]);

  // Live numeric count badges across all key left-sidebar menu items
  const navCountsQ = useQuery({
    enabled: Boolean(activeCompany?.id) && !isEssOnlySeat,
    queryKey: ['me', 'nav-counts', activeCompany?.id],
    queryFn: () =>
      api<{
        counts: Record<string, number>;
        alerts: Record<string, boolean>;
        parts?: Record<string, Record<string, number>>;
        orders?: OrderAttention | null;
      }>('/me/nav-counts'),
    refetchInterval: 15_000,
    refetchIntervalInBackground: true,
    retry: false,
  });
  // Ring once for each new customer order or table round (not on first load, not for the seller's own POS sales).
  const lastOrderAt = useRef<string | null | undefined>(undefined);
  const latestOrder = navCountsQ.data?.orders?.latest ?? null;
  useEffect(() => {
    if (!navCountsQ.isSuccess) return;
    const at = latestOrder?.at ?? null;
    if (lastOrderAt.current !== undefined && at && (!lastOrderAt.current || at > lastOrderAt.current) && orderSoundOn()) {
      playOrderAlert(latestOrder!.kind, latestOrder!.table, latestOrder!.round);
    }
    lastOrderAt.current = at;
  }, [navCountsQ.isSuccess, latestOrder]);
  useEffect(() => {
    lastOrderAt.current = undefined;
  }, [activeCompany?.id]);
  const navCounts = navCountsQ.data?.counts ?? {};
  const navAlerts = navCountsQ.data?.alerts ?? {};
  const navParts = navCountsQ.data?.parts ?? {};
  // The menu shows only what this person was given: Owners/Admins see everything; Members/Viewers see the
  // modules an admin assigned them (module permission other than NONE).
  const visibleItems = items.filter((n) => {
    if ((n.group ?? '') === 'Workspace' && !isWorkspaceAdmin) return false;
    if (n.moduleCode && (entQ.isLoading || !entQ.data)) return false; // never flash items before permissions load
    if (n.moduleCode && (entQ.data?.modules?.[n.moduleCode]?.userPermission ?? 'NONE') === 'NONE') return false;
    return true;
  });
  const navGroups = [...new Set(items.map((n) => n.group ?? ''))];
  // Landing on Overview (the default after login) without access to it: go to the first page they were given
  const firstAllowed = visibleItems.find((n) => n.to !== '/app/overview');
  const overviewHidden = entQ.isSuccess && !visibleItems.some((n) => n.to === '/app/overview');
  const onOverview = loc.pathname === '/app/overview';
  useEffect(() => {
    if (onOverview && overviewHidden && firstAllowed) navigate(firstAllowed.to, { replace: true });
  }, [onOverview, overviewHidden, firstAllowed, navigate]);
  const nothingAssigned = onOverview && overviewHidden && !firstAllowed;
  // Owner/Admin pages opened directly by someone else
  const adminOnlyPage = (() => {
    if (user?.role === 'ADMIN') return false;
    const m = loc.pathname.match(/^\/app\/companies\/([0-9a-f-]{36})(\/|$)/i);
    if (m) {
      const role = companies.find((c) => c.id === m[1])?.myRole;
      return role !== 'OWNER' && role !== 'ADMIN';
    }
    return /^\/app\/(billing|company-setup)(\/|$)/.test(loc.pathname) && Boolean(activeCompany) && !isWorkspaceAdmin;
  })();
  // Opening a module page directly (bookmark, typed URL) when the plan or the member's role doesn't allow it
  const lockedPage = (() => {
    const hit = items.filter((n) => n.moduleCode && isActive(loc.pathname, n)).sort((a, b) => b.to.length - a.to.length)[0];
    const mod = hit?.moduleCode ? entQ.data?.modules?.[hit.moduleCode] : undefined;
    return hit && mod && !mod.canRead ? { label: hit.label, mod } : null;
  })();
  const w = 'lg:w-[84px]';
  const pl = 'lg:pl-[108px]';
  const filterQ = navFilter.trim().toLowerCase();
  const itemLabel = (it: NavItem) => (km ? (NAV_KM[it.to]?.label ?? it.label) : it.label);
  const itemHint = (it: NavItem) => (km ? (NAV_KM[it.to]?.hint ?? it.hint) : it.hint);
  const groupLabel = (g: string) => (km ? (GROUP_KM[g] ?? g) : g);
  const filteredVisibleItems = filterQ
    ? visibleItems.filter(
        (n) =>
          n.label.toLowerCase().includes(filterQ) ||
          itemLabel(n).toLowerCase().includes(filterQ) ||
          (n.hint ?? '').toLowerCase().includes(filterQ) ||
          (itemHint(n) ?? '').toLowerCase().includes(filterQ) ||
          (n.group ?? '').toLowerCase().includes(filterQ) ||
          groupLabel(n.group ?? '').toLowerCase().includes(filterQ),
      )
    : visibleItems;
  // The header box also finds the top-menu pages (Lists, Sales, Vendors…) that are not in the side rail
  const finderItems: NavItem[] = filterQ
    ? [
        ...filteredVisibleItems,
        ...TOP_MENU_PAGES.filter((e, i, all) => {
          if (all.findIndex((o) => o.to === e.to) !== i || items.some((n) => n.to === e.to)) return false;
          if (e.moduleCode && (entQ.data?.modules?.[e.moduleCode]?.userPermission ?? 'NONE') === 'NONE') return false;
          return [e.label, e.labelKm, e.hint, e.hintKm, e.menu, e.menuKm].some((x) => x.toLowerCase().includes(filterQ));
        }).map((e) => ({ to: e.to, label: km ? e.labelKm : e.label, icon: e.icon, group: km ? e.menuKm : e.menu })),
      ]
    : [];
  const namedGroups = navGroups.filter((g) => Boolean(g) && visibleItems.some((n) => (n.group ?? '') === g));
  const allGroupsClosed = namedGroups.length > 0 && namedGroups.every((g) => Boolean(closedGroups[g]));
  const toggleAllGroups = () => {
    const next: Record<string, boolean> = {};
    for (const g of namedGroups) next[g] = !allGroupsClosed;
    setClosedGroups(next);
    saveClosedGroups(next);
  };
  const navRef = useRef<HTMLElement>(null);
  const activeNavItem = visibleItems
    .filter((n) => isActive(loc.pathname, n))
    .sort((a, b) => b.to.length - a.to.length)[0];
  const activeGroup = activeNavItem?.group ?? '';
  // The rail shows one icon per module; the panel lists the pages of the module chosen on the rail.
  const [railGroup, setRailGroup] = useState('');
  useEffect(() => {
    if (activeGroup) setRailGroup(activeGroup);
  }, [activeGroup]);
  const shownGroup = railGroup && namedGroups.includes(railGroup) ? railGroup : activeGroup || namedGroups[0] || '';
  const groupCount = (g: string) => {
    const list = visibleItems.filter((n) => (n.group ?? '') === g);
    // Red: the work waiting in this module, each item once (the same overdue invoice shows on several pages).
    if (list.some((n) => navAlerts[n.to] && (navCounts[n.to] ?? 0) > 0)) return uniqueWork(list.map((n) => n.to), navParts, navCounts, navAlerts);
    return list.reduce((sum, n) => sum + (navCounts[n.to] ?? 0), 0);
  };
  const groupAlert = (g: string) => visibleItems.some((n) => (n.group ?? '') === g && navAlerts[n.to] && (navCounts[n.to] ?? 0) > 0);
  const groupShort = (g: string) => {
    const sh = GROUP_SHORT[g];
    return sh ? (km ? sh[1] : sh[0]) : groupLabel(g);
  };
  const railShort = (it: NavItem) => {
    if (it.to === '/app/overview') return t('Home', 'ដើម');
    if (it.to === '/app/ess') return t('Me', 'ខ្ញុំ');
    return itemLabel(it);
  };
  // Desktop: open the module's first page (its pages show as tabs under the header).
  // Small screens: show the module's pages in the slide-in list.
  const openRailGroup = (g: string) => {
    setNavFilter('');
    setRailGroup(g);
    const list = visibleItems.filter((n) => (n.group ?? '') === g);
    if (mobileNavOpen && list.length > 1) return;
    if (list.length > 0 && activeGroup !== g) navigate(list[0].to);
  };
  // Tabs under the header: the pages of the current module (or Home / Me on pages outside a module)
  const tabGroup = activeGroup || (activeNavItem ? '' : railGroup);
  const moduleTabs: ModuleTab[] = visibleItems
    .filter((n) => (n.group ?? '') === tabGroup)
    .map((it) => {
      const modState = it.moduleCode ? entQ.data?.modules?.[it.moduleCode] : undefined;
      const locked = Boolean(modState && !modState.enabled);
      const label = itemLabel(it);
      const hint = itemHint(it);
      return {
        to: locked && !modState?.canRead && isWorkspaceAdmin ? '/app/billing' : it.to,
        label,
        title: locked ? `${label} — ${modState?.reason || t('Upgrade in Billing', 'ដំឡើងគម្រោង')}` : hint ? `${label} — ${hint}` : label,
        icon: it.icon,
        count: navCounts[it.to] ?? 0,
        alert: Boolean(navAlerts[it.to]),
        locked,
        active: activeNavItem?.to === it.to,
      };
    });
  const finderRef = useRef<HTMLInputElement>(null);
  const [finderOpen, setFinderOpen] = useState(false);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        finderRef.current?.focus();
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  const renderNavItem = (it: NavItem & { iconBg: string }) => {
    const active = isActive(loc.pathname, it);
    const modState = it.moduleCode ? entQ.data?.modules?.[it.moduleCode] : undefined;
    const isLocked = Boolean(modState && !modState.enabled);
    const itemCount = navCounts[it.to] ?? 0;
    const isAlertBadge = Boolean(navAlerts[it.to]);
    const showCountBadge = !isLocked && itemCount > 0;
    const labelText = itemLabel(it);
    const hintText = itemHint(it);
    return (
      <NavLink
        key={it.to}
        to={isLocked && !modState?.canRead && isWorkspaceAdmin ? '/app/billing' : it.to}
        title={isLocked ? `${labelText} — ${modState?.reason || t('Upgrade in Billing', 'ដំឡើងគម្រោង')}` : hintText ? `${labelText} — ${hintText}` : labelText}
        aria-current={active ? 'page' : undefined}
        className={cx(
          'flex items-center gap-3 rounded-xl px-3 py-2.5 text-[15.5px] transition-colors duration-150',
          active ? 'bg-blue-50 font-semibold text-blue-700' : 'font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900',
          isLocked && 'opacity-60',
        )}
      >
        <Icon name={it.icon} className={cx('shrink-0 text-[22px]', active ? 'text-blue-600' : 'text-slate-400')} />
        <span className="min-w-0 flex-1 truncate leading-tight">{labelText}</span>
        {isLocked && <Icon name="lock" className="shrink-0 text-[13px] text-amber-600" />}
      </NavLink>
    );
  };
  // When navigating to a page in a different group, auto-open that group and scroll the active item into view
  // (manual clicks to hide a group while staying on that page still work cleanly!)
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const el = navRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
      el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [loc.pathname, activeGroup]);
  return (
    <div className="min-h-screen bg-slate-50 antialiased">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[300] focus:rounded focus:bg-blue-600 focus:px-3 focus:py-2 focus:text-white">
        Skip to content
      </a>
      <div
        className={cx(
          'fixed inset-0 z-40 bg-slate-900/30 transition-opacity duration-300 lg:hidden',
          mobileNavOpen ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0',
        )}
        onClick={() => setMobileNav(false)}
      />
      <aside
        className={cx(
          'sidebar-ease fixed left-0 top-0 z-50 flex h-screen w-[320px] overflow-hidden border-r border-slate-200 bg-white text-slate-900 transition-[width,transform] duration-300 will-change-[width,transform]',
          'lg:bottom-3 lg:left-3 lg:top-3 lg:h-auto lg:rounded-3xl lg:border lg:border-slate-200/80 lg:bg-white/95 lg:shadow-[0_14px_38px_-10px_rgba(15,23,42,0.18)] lg:backdrop-blur-md',
          w,
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0',
        )}
        aria-label="Primary navigation"
      >
        {/* Rail: one icon per module */}
        <div className="flex w-[84px] shrink-0 flex-col items-center border-r border-slate-200 bg-slate-50/80 lg:border-r-0 lg:bg-transparent">
          <Link to="/app/overview" className="flex h-16 w-full shrink-0 items-center justify-center border-b border-slate-200/70" title={companyName}>
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-md shadow-blue-600/25 transition-transform duration-150 hover:scale-105">
              <Icon name="hub" className="text-[24px]" />
            </span>
          </Link>
          <div className="scroll-thin flex w-full flex-1 flex-col items-center gap-1.5 overflow-y-auto py-2.5">
            {visibleItems
              .filter((n) => !n.group)
              .map((it) => {
                const active = isActive(loc.pathname, it);
                return (
                  <NavLink
                    key={it.to}
                    to={it.to}
                    title={itemLabel(it)}
                    aria-current={active ? 'page' : undefined}
                    className={cx(
                      'flex w-[68px] flex-col items-center gap-1 rounded-2xl py-2.5 transition-all duration-150',
                      active
                        ? 'bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-md shadow-blue-600/25'
                        : 'text-slate-500 hover:-translate-y-0.5 hover:bg-slate-100/80 hover:text-slate-900 hover:shadow-sm',
                    )}
                  >
                    <Icon name={it.icon} className="text-[25px]" />
                    <span className="w-full truncate px-0.5 text-center text-[11.5px] font-semibold leading-tight">{railShort(it)}</span>
                  </NavLink>
                );
              })}
            <div className="my-1 h-px w-8 bg-slate-200/80" />
            {namedGroups.map((g) => {
              const meta = GROUP_META[g] ?? { icon: 'folder', tone: 'text-slate-400' };
              const selected = mobileNavOpen ? shownGroup === g && !filterQ : activeGroup === g;
              const hasActive = activeGroup === g;
              const count = groupCount(g);
              const alert = groupAlert(g);
              return (
                <button
                  key={g}
                  type="button"
                  onClick={() => openRailGroup(g)}
                  title={groupLabel(g)}
                  aria-pressed={selected}
                  className={cx(
                    'relative flex w-[68px] flex-col items-center gap-1 rounded-2xl py-2.5 transition-all duration-150',
                    HEADER_GROUPS.has(g) && !isEssOnlySeat && 'lg:hidden',
                    selected
                      ? 'bg-blue-50/90 text-blue-700 shadow-sm ring-1 ring-blue-200/90'
                      : hasActive
                        ? 'text-blue-700 hover:-translate-y-0.5 hover:bg-slate-100/80'
                        : 'text-slate-500 hover:-translate-y-0.5 hover:bg-slate-100/80 hover:text-slate-900 hover:shadow-sm',
                  )}
                >
                  <Icon name={meta.icon} className={cx('text-[25px]', !selected && !hasActive && meta.tone)} />
                  <span className="w-full truncate px-0.5 text-center text-[11.5px] font-semibold leading-tight">{groupShort(g)}</span>
                  {hasActive && <span className="absolute -left-2 top-1/2 h-6 w-[4px] -translate-y-1/2 rounded-r-full bg-blue-600" />}
                </button>
              );
            })}
          </div>
          <div className="flex w-full flex-col items-center gap-2 border-t border-slate-200 py-2.5">
            <CompanySelector collapsed />
            <ProfileMenu placement="rail" subtitle={user?.role === 'ADMIN' ? t('Admin', 'អ្នកគ្រប់គ្រង') : t('User', 'អ្នកប្រើប្រាស់')} />
            {user?.role === 'ADMIN' && (
              <Link to="/admin/overview" title="Admin Portal" className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 hover:bg-white hover:text-slate-900">
                <Icon name="admin_panel_settings" className="text-[24px]" />
              </Link>
            )}
            <button
              type="button"
              onClick={() => setMobileNav(false)}
              aria-label="Close menu"
              className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 hover:bg-white hover:text-slate-900 lg:hidden"
            >
              <Icon name="close" className="text-[24px]" />
            </button>
            <span
              title={health.data?.db ? `Database ${health.data.dbLatencyMs}ms` : 'Database offline'}
              className="hidden items-center gap-1 text-[10px] font-semibold text-slate-400 lg:flex"
            >
              <span className={cx('h-2 w-2 rounded-full', health.data?.db ? 'bg-emerald-500' : 'bg-red-500')} />
              {health.data?.db ? `${health.data.dbLatencyMs}ms` : 'DB'}
            </span>
          </div>
        </div>

        {/* Panel: the pages of the chosen module */}
        <div className="flex w-[236px] min-w-0 shrink-0 flex-col lg:hidden">
          <div className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-slate-200 px-4">
            <span className="min-w-0 truncate text-[18px] font-bold tracking-tight text-slate-900" title={companyName}>
              {filterQ ? t('Search results', 'លទ្ធផលស្វែងរក') : shownGroup ? groupLabel(shownGroup) : companyName}
            </span>
          </div>
          <CompanySelector collapsed={false} />
          {entQ.data?.subscription && (entQ.data.subscription.status === 'TRIALING' || entQ.data.subscription.status === 'PAST_DUE' || entQ.data.subscription.readOnly) && (
            <Link
              to={isWorkspaceAdmin ? '/app/billing' : '#'}
              onClick={(e) => !isWorkspaceAdmin && e.preventDefault()}
              aria-disabled={!isWorkspaceAdmin}
              className={cx(
                'mx-3 mb-2 flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition-colors',
                entQ.data.subscription.readOnly
                  ? 'border-red-200 bg-red-50 text-red-700'
                  : entQ.data.subscription.status === 'PAST_DUE'
                    ? 'border-amber-200 bg-amber-50 text-amber-800'
                    : 'border-blue-200 bg-blue-50/70 text-blue-700',
              )}
            >
              <span className="inline-flex items-center gap-1.5">
                <Icon name={entQ.data.subscription.readOnly ? 'lock' : 'hourglass_top'} className="text-[14px]" />
                {entQ.data.subscription.readOnly
                  ? `${entQ.data.subscription.status} (${t('Read-Only', 'មើលបានប៉ុណ្ណោះ')})`
                  : entQ.data.subscription.status === 'PAST_DUE'
                    ? t('Payment due', 'ដល់ពេលបង់ប្រាក់')
                      : t(`Trial: ${entQ.data.subscription.trialDaysRemaining}d`, `សាកល្បង ${entQ.data.subscription.trialDaysRemaining} ថ្ងៃ`)}
              </span>
              {isWorkspaceAdmin && <span className="font-semibold underline">{t('Upgrade', 'ដំឡើង')}</span>}
            </Link>
          )}
          <div className="px-3 pb-2">
            <div className="relative">
              <Icon name="search" className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[18px] text-slate-400" />
              <input
                type="text"
                value={navFilter}
                onChange={(e) => setNavFilter(e.target.value)}
                placeholder={t('Find a page…', 'ស្វែងរកទំព័រ…')}
                aria-label="Find a page"
                className="h-10 w-full rounded-lg border border-slate-200 bg-slate-50/70 pl-9 pr-8 text-sm text-slate-800 placeholder:text-slate-400 focus:border-blue-400 focus:bg-white focus:outline-none"
              />
              {navFilter && (
                <button
                  type="button"
                  onClick={() => setNavFilter('')}
                  aria-label="Clear search"
                  className="absolute right-1.5 top-1/2 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
                >
                  <Icon name="close" className="text-[14px]" />
                </button>
              )}
            </div>
          </div>
          <nav ref={navRef} className="scroll-thin flex-1 space-y-1 overflow-y-auto px-2.5 pb-3">
            {filterQ ? (
              filteredVisibleItems.length === 0 ? (
                <div className="flex flex-col items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-5 text-center">
                  <Icon name="search_off" className="text-[20px] text-slate-400" />
                  <span className="text-xs font-medium text-slate-500">{t('No matches', 'រកមិនឃើញ')}</span>
                </div>
              ) : (
                navGroups.map((g) => {
                  const list = filteredVisibleItems.filter((n) => (n.group ?? '') === g);
                  if (list.length === 0) return null;
                  return (
                    <div key={g || 'root'} className="pt-1">
                      {g && <div className="px-3 pb-1 pt-2 text-[12px] font-bold uppercase tracking-wider text-slate-400">{groupLabel(g)}</div>}
                      {list.map(renderNavItem)}
                    </div>
                  );
                })
              )
            ) : (
              visibleItems.filter((n) => (n.group ?? '') === shownGroup).map(renderNavItem)
            )}
          </nav>
        </div>
      </aside>
      <div className={cx('sidebar-ease transition-[padding-left] duration-300', pl)}>
        <header className={cx('sidebar-ease fixed right-0 top-0 z-30 flex h-16 items-center justify-between border-b border-slate-200 bg-white px-4 transition-[left] duration-300 lg:px-6', 'left-0 lg:left-[108px]')}>
          <div className="flex min-w-0 items-center gap-3">
            <button type="button" className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 lg:hidden" aria-label="Open navigation" onClick={() => setMobileNav(true)}>
              <Icon name="menu" className="text-[20px]" />
            </button>
            {!isEssOnlySeat && Boolean(activeCompany) ? (
              <TopHorizontalMenu modules={entQ.data?.modules} entitlementsLoaded={entQ.isSuccess} canUpgrade={isWorkspaceAdmin} features={entQ.data?.quotas} counts={navCounts} alerts={navAlerts} parts={navParts} />
            ) : (
              <span className="hidden min-w-0 truncate text-[16px] font-bold text-slate-800 sm:inline">
                {km && activeNavItem ? itemLabel(activeNavItem) : (breadcrumb ?? workspaceLabel)}
              </span>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {/* Compact search icon that smoothly expands on click or ⌘K so all 6 menus and Company Selector never overlap */}
            <div className="relative hidden h-10 w-10 xl:block">
              <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 z-[45] -translate-y-1/2 text-[18px] text-slate-400" />
              <input
                ref={finderRef}
                type="text"
                value={navFilter}
                onChange={(e) => {
                  setNavFilter(e.target.value);
                  setFinderOpen(true);
                }}
                onFocus={() => setFinderOpen(true)}
                onBlur={() => window.setTimeout(() => setFinderOpen(false), 150)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && filterQ && finderItems[0]) {
                    navigate(finderItems[0].to);
                    setNavFilter('');
                    finderRef.current?.blur();
                  } else if (e.key === 'Escape') {
                    setNavFilter('');
                    finderRef.current?.blur();
                  }
                }}
                placeholder={t('Find a page…', 'ស្វែងរកទំព័រ…')}
                aria-label="Find a page"
                className="absolute right-0 top-0 h-10 w-10 cursor-pointer rounded-xl border border-slate-200 bg-slate-50/70 pl-9 text-sm text-slate-800 shadow-none transition-[width] duration-150 placeholder:text-transparent focus:z-40 focus:w-64 focus:cursor-text focus:border-blue-400 focus:bg-white focus:pl-9 focus:pr-3 focus:shadow-lg focus:outline-none focus:placeholder:text-slate-400"
              />
              {finderOpen && filterQ && (
                <div className="absolute right-0 top-full z-50 mt-2 max-h-[70vh] w-80 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-2 shadow-2xl">
                  {finderItems.length === 0 ? (
                    <div className="px-3 py-4 text-center text-sm text-slate-500">{t('No matches', 'រកមិនឃើញ')}</div>
                  ) : (
                    finderItems.slice(0, 10).map((it) => (
                      <button
                        key={it.to}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          navigate(it.to);
                          setNavFilter('');
                          finderRef.current?.blur();
                        }}
                        className="flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-slate-50"
                      >
                        <Icon name={it.icon} className="text-[20px] text-slate-400" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[14.5px] font-semibold text-slate-800">{itemLabel(it)}</span>
                          {it.group && <span className="block truncate text-[12px] text-slate-500">{groupLabel(it.group)}</span>}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>
            {activeCompany && <AskAiButton />}
            <LanguageSwitcher />
            <NotificationsMenu />
          </div>
        </header>
        <main id="main" data-shell="user" className="relative min-h-screen w-full pt-16" tabIndex={-1}>
          {nothingAssigned ? (
            <NoAccessYetPanel />
          ) : adminOnlyPage ? (
            <AdminOnlyPanel />
          ) : lockedPage && !(onOverview && overviewHidden && firstAllowed) ? (
            <ModuleLockedPanel label={lockedPage.label} module={lockedPage.mod} canUpgrade={isWorkspaceAdmin} />
          ) : (
            children
          )}
        </main>
      </div>
    </div>
  );
}

const ADMIN_NAV: (NavItem & { iconBg: string })[] = [
  { to: '/admin/overview', label: 'Overview', icon: 'grid_view', iconBg: 'bg-blue-500 text-white' },
  { to: '/admin/users', label: 'Users', icon: 'group', iconBg: 'bg-indigo-500 text-white' },
  { to: '/admin/upload-staging', label: 'Datasets', icon: 'folder_data', iconBg: 'bg-emerald-500 text-white' },
  { to: '/admin/pipelines', label: 'Pipelines', icon: 'schema', iconBg: 'bg-teal-500 text-white' },
  { to: '/admin/schema', label: 'DB Schema', icon: 'database', iconBg: 'bg-cyan-500 text-white' },
  { to: '/admin/dashboard-builder', label: 'Dashboards', icon: 'dashboard_customize', iconBg: 'bg-violet-500 text-white' },
  { to: '/admin/templates', label: 'Templates', icon: 'space_dashboard', iconBg: 'bg-amber-500 text-white' },
  { to: '/admin/forms', label: 'Smart Forms', icon: 'dynamic_form', iconBg: 'bg-fuchsia-600 text-white' },
  { to: '/admin/subscriptions', label: 'Billing & MRR', icon: 'payments', iconBg: 'bg-emerald-600 text-white' },
  { to: '/admin/settings?tab=logs', label: 'Logs', icon: 'receipt_long', iconBg: 'bg-pink-500 text-white' },
  { to: '/admin/settings', label: 'Settings', icon: 'settings', iconBg: 'bg-rose-500 text-white' },
  { to: '/admin/catalog', label: 'Catalog', icon: 'account_tree', group: 'Tools', iconBg: 'bg-sky-500 text-white' },
  { to: '/admin/schema-migrations', label: 'Migrations', icon: 'difference', group: 'Tools', iconBg: 'bg-orange-500 text-white' },
  { to: '/admin/widget-patches', label: 'Widgets', icon: 'healing', group: 'Tools', iconBg: 'bg-purple-500 text-white' },
  { to: '/admin/materialized-views/sales.mv_monthly_sales', label: 'Views', icon: 'view_timeline', group: 'Tools', match: ['/admin/materialized-views'], iconBg: 'bg-slate-600 text-white' },
];

/** Admin console shell — clean Krumath-inspired icon-first sidebar & minimal header. */
export function AdminShell({ children, section }: { children: ReactNode; section?: string }) {
  const { user } = useAuth();
  const { km, t } = useI18n();
  const { companyName } = useBranding();
  const { sidebarCollapsed, toggleSidebar, mobileNavOpen, setMobileNav } = useUi();
  const loc = useLocation();
  useEffect(() => setMobileNav(false), [loc.pathname, setMobileNav]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleSidebar]);
  const [closedGroups, setClosedGroups] = useState<Record<string, boolean>>({});
  const toggleGroup = (g: string) => setClosedGroups((prev) => ({ ...prev, [g]: !prev[g] }));
  const health = useQuery({
    queryKey: ['admin', 'health'],
    queryFn: () => api<{ db: { ok: boolean; latencyMs: number | null }; redis: { ok: boolean }; workers: unknown[]; queue: Record<string, number> | null }>('/admin/health'),
    refetchInterval: 15000,
  });
  const collapsed = sidebarCollapsed && !mobileNavOpen;
  const activeFor = (it: NavItem) => {
    const [path, qs] = it.to.split('?');
    if (qs) return loc.pathname === path && loc.search.includes(qs);
    if (it.to === '/admin/settings') return loc.pathname === path && !loc.search.includes('tab=logs');
    return isActive(loc.pathname, { ...it, to: path });
  };
  const groups = [...new Set(ADMIN_NAV.map((n) => n.group ?? ''))];
  const workers = health.data?.workers.length ?? 0;
  return (
    <div className="min-h-screen bg-slate-50 antialiased">
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[300] focus:rounded focus:bg-blue-600 focus:px-3 focus:py-2 focus:text-white">
        Skip to content
      </a>
      <div
        className={cx(
          'fixed inset-0 z-40 bg-slate-900/30 transition-opacity duration-300 lg:hidden',
          mobileNavOpen ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0',
        )}
        onClick={() => setMobileNav(false)}
      />
      <aside
        aria-label="Admin navigation"
        className={cx(
          'sidebar-ease fixed left-0 top-0 z-50 flex h-screen w-64 flex-col justify-between border-r border-slate-200 bg-white text-slate-900 transition-[width,transform] duration-300 will-change-[width,transform]',
          collapsed ? 'lg:w-[72px]' : 'lg:w-64',
          mobileNavOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0',
        )}
      >
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className={cx('flex h-14 shrink-0 items-center border-b border-slate-200 transition-[padding] duration-300', collapsed ? 'justify-center' : 'justify-between px-3.5')}>
            <Link to="/admin/overview" className="flex min-w-0 items-center gap-2.5">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-blue-600 text-white">
                <Icon name="hub" className="text-[18px]" />
              </span>
              {!collapsed && (
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-[15px] font-bold tracking-tight text-slate-900">{companyName}</span>
                  <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-blue-600">Admin</span>
                </span>
              )}
            </Link>
            {!collapsed && (
              <button
                type="button"
                onClick={mobileNavOpen ? () => setMobileNav(false) : toggleSidebar}
                aria-label="Hide menu"
                title="Hide menu (⌘B)"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
              >
                <Icon name="left_panel_close" className="text-[18px]" />
              </button>
            )}
          </div>
          {collapsed && (
            <button
              type="button"
              onClick={toggleSidebar}
              aria-label="Expand menu"
              title="Show menu (⌘B)"
              className="mx-auto my-2 flex h-8 w-8 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-blue-50 hover:text-blue-600"
            >
              <Icon name="left_panel_open" className="text-[18px]" />
            </button>
          )}
          <nav className={cx('scroll-thin flex-1 space-y-1 overflow-y-auto py-2', collapsed ? 'px-2' : 'px-2.5')}>
            {groups.map((g) => {
              const gItems = ADMIN_NAV.filter((n) => (n.group ?? '') === g);
              const isOpen = !g || collapsed || !closedGroups[g];
              return (
                <div key={g || 'main'} className="space-y-0.5">
                  {!collapsed && g && (
                    <button
                      type="button"
                      aria-expanded={isOpen}
                      onClick={() => toggleGroup(g)}
                      className="mt-1.5 flex w-full items-center justify-between rounded-md px-2 py-1 text-left text-slate-400 transition-colors hover:bg-slate-50 hover:text-slate-700"
                    >
                      <span className="text-[10px] font-semibold uppercase tracking-wider">{km ? (GROUP_KM[g] ?? g) : g}</span>
                      <Icon name="expand_more" className={cx('text-[15px] transition-transform duration-200', !isOpen && '-rotate-90')} />
                    </button>
                  )}
                  <div className={cx('grid transition-[grid-template-rows,opacity] duration-200 ease-out', isOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0')}>
                    <div className="min-h-0 overflow-hidden">
                      <div className="space-y-0.5 pb-0.5 pt-0.5">
                        {gItems.map((it) => {
                          const active = activeFor(it);
                          const lbl = km ? (NAV_KM[it.to]?.label ?? it.label) : it.label;
                          return (
                            <Link
                              key={it.to}
                              to={it.to}
                              title={lbl}
                              aria-current={active ? 'page' : undefined}
                              className={cx(
                                'group flex items-center gap-3 rounded-xl border py-2 text-[14px] transition-colors duration-150',
                                collapsed ? 'justify-center px-1.5' : 'px-2.5',
                                active ? 'border-blue-200 bg-blue-50 font-bold text-blue-700' : 'border-transparent font-medium text-slate-700 hover:bg-slate-50 hover:text-slate-900',
                              )}
                            >
                              <span
                                className={cx(
                                  'flex h-8 w-8 shrink-0 items-center justify-center rounded-xl transition-transform duration-150 group-hover:scale-105',
                                  it.iconBg,
                                  active && 'ring-2 ring-blue-300',
                                )}
                              >
                                <Icon name={it.icon} className="text-[18px]" />
                              </span>
                              {!collapsed && (
                                <span className="flex min-w-0 flex-1 items-center justify-between">
                                  <span className="truncate">{lbl}</span>
                                  {active && <Icon name="chevron_right" className="shrink-0 text-[16px] text-blue-500" />}
                                </span>
                              )}
                            </Link>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </nav>
        </div>
        <div className={cx('space-y-1.5 border-t border-slate-200 bg-white', collapsed ? 'p-2' : 'p-2.5')}>
          {!collapsed && (
            <div className="flex items-center justify-between rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px]">
              <span className="flex items-center gap-1.5 font-medium text-slate-500">
                <span className={cx('h-1.5 w-1.5 rounded-full', workers ? 'bg-emerald-500' : 'bg-red-500')} />
                Workers
              </span>
              <span className="font-code-mono font-medium text-slate-600">{health.isLoading ? '…' : workers}</span>
            </div>
          )}
          <Link
            to="/app/overview"
            title="User Portal"
            className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-100 hover:text-slate-900"
          >
            <Icon name="swap_horiz" className="text-[16px] text-slate-500" />
            {!collapsed && <span>User Portal</span>}
          </Link>
        </div>
      </aside>
      <div className={cx('sidebar-ease flex min-h-screen flex-col transition-[padding-left] duration-300', sidebarCollapsed ? 'lg:pl-[72px]' : 'lg:pl-64')}>
        <header className={cx('sidebar-ease fixed right-0 top-0 z-30 h-14 border-b border-slate-200 bg-white transition-[left] duration-300', sidebarCollapsed ? 'left-0 lg:left-[72px]' : 'left-0 lg:left-64')}>
          <div className="flex h-14 w-full items-center justify-between px-4 lg:px-5">
            <div className="flex min-w-0 items-center gap-2.5">
              <button type="button" className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 lg:hidden" aria-label="Open navigation" onClick={() => setMobileNav(true)}>
                <Icon name="menu" className="text-[18px]" />
              </button>
              <button
                type="button"
                onClick={toggleSidebar}
                aria-label={sidebarCollapsed ? 'Show sidebar menu' : 'Hide sidebar menu'}
                aria-expanded={!sidebarCollapsed}
                title={sidebarCollapsed ? 'Show menu (⌘B)' : 'Hide menu (⌘B)'}
                className="hidden h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition-colors hover:bg-slate-50 hover:text-slate-900 lg:flex"
              >
                <Icon name={sidebarCollapsed ? 'left_panel_open' : 'left_panel_close'} className="text-[18px]" />
              </button>
              <span className="truncate text-[15px] font-semibold text-slate-900">{section ?? 'Admin'}</span>
              <div className="hidden items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 font-code-mono text-[11px] text-slate-600 sm:flex">
                <span className={cx('h-1.5 w-1.5 rounded-full', health.data?.db.ok ? 'bg-emerald-500' : 'bg-red-500')} />
                <span>{health.data?.db.latencyMs ?? '—'}ms</span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <SearchBox placeholder={t('Search…', 'ស្វែងរក…')} target="/admin/users" />
              <LanguageSwitcher />
              <NotificationsMenu />
              <ProfileMenu subtitle={user?.title ?? t('Admin', 'អ្នកគ្រប់គ្រង')} />
            </div>
          </div>
        </header>
        {/* Ask Suosdey: floating launcher, bottom-right */}
        <AskAiButton />
        <main id="main" className="flex-1 pt-14" tabIndex={-1}>
          {children}
        </main>
      </div>
    </div>
  );
}
