import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { cx } from '@/lib/format';
import { useI18n } from '@/lib/i18n';
import { toast, useActiveCompany, useAuth, useCompany, type CompanySummary } from '@/stores';
import { Icon } from './ui';

export function CompanyAvatar({ company, size = 'md' }: { company: Pick<CompanySummary, 'name' | 'displayName' | 'logoUrl'> | null; size?: 'sm' | 'md' | 'lg' }) {
  const [imgErr, setImgErr] = useState(false);
  const label = company?.displayName || company?.name || 'CO';
  const initials = label
    .split(/\s+/)
    .map((p) => p[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
  const dims = size === 'sm' ? 'h-7 w-7 text-label-sm' : size === 'lg' ? 'h-12 w-12 text-headline-sm' : 'h-9 w-9 text-label-md';

  useEffect(() => {
    setImgErr(false);
  }, [company?.logoUrl]);

  if (company?.logoUrl && !imgErr) {
    return (
      <img
        src={company.logoUrl}
        alt={`${label} logo`}
        onError={() => setImgErr(true)}
        className={cx('shrink-0 rounded-lg bg-surface-container-lowest object-cover ring-1 ring-outline-variant/30', dims)}
      />
    );
  }
  return (
    <span className={cx('flex shrink-0 items-center justify-center rounded-lg bg-primary/90 font-semibold text-on-primary shadow-sm', dims)}>
      {initials || 'CO'}
    </span>
  );
}

/** Interactive multi-company workspace switcher in the UserShell sidebar. */
export function CompanySelector({ collapsed }: { collapsed: boolean }) {
  const companies = useCompany((s) => s.companies);
  const active = useActiveCompany();
  const switchCompany = useCompany((s) => s.switchCompany);
  const nav = useNavigate();
  const loc = useLocation();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; bottom: number }>({ left: 116, bottom: 72 });
  const ref = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current?.contains(e.target as Node) || menuRef.current?.contains(e.target as Node)) return;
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

  const handleSwitch = async (c: CompanySummary) => {
    setOpen(false);
    if (c.id === active?.id) return;
    await switchCompany(c.id);
    toast.info(`Switched workspace to ${c.displayName || c.name}`);
    // If currently on a company-specific or record-specific route, navigate to the new company's overview or /app/overview
    if (loc.pathname.startsWith('/app/companies/')) {
      nav(`/app/companies/${c.id}/overview`);
    } else if (/^\/app\/(dashboards|analysis|etl)\/[^/]+/.test(loc.pathname)) {
      nav('/app/overview');
    }
  };

  if (collapsed) {
    const toggleRail = () => {
      if (open) {
        setOpen(false);
        return;
      }
      const rect = btnRef.current?.getBoundingClientRect();
      if (rect) {
        setPos({ left: rect.right + 12, bottom: Math.max(12, window.innerHeight - rect.bottom) });
      }
      setOpen(true);
    };
    return (
      <div className="relative flex w-full justify-center px-1.5" ref={ref}>
        <button
          ref={btnRef}
          type="button"
          title={active ? `${active.displayName || active.name} (${active.myRole ?? ''})` : 'Select company'}
          aria-label="Switch company"
          aria-haspopup="menu"
          aria-expanded={open}
          data-testid="company-selector-trigger"
          onClick={toggleRail}
          className={cx(
            'flex w-full flex-col items-center gap-1 rounded-xl px-1.5 py-1.5 transition-all',
            open ? 'bg-blue-50 ring-1 ring-blue-200' : 'hover:bg-white',
          )}
        >
          <CompanyAvatar company={active} size="md" />
          <span className="w-full truncate text-center text-[10.5px] font-semibold leading-tight text-slate-600" data-testid="active-company-name">
            {active ? active.displayName || active.name : 'Company'}
          </span>
        </button>
        {open &&
          createPortal(
            <div
              ref={menuRef}
              role="menu"
              data-testid="company-selector-menu"
              style={{ left: pos.left, bottom: pos.bottom }}
              className="fixed z-[80] w-72 rounded-2xl border border-slate-200/90 bg-white p-2 text-slate-900 shadow-2xl ring-1 ring-slate-900/5"
            >
              <CompanyMenuBody companies={companies} active={active} onSwitch={handleSwitch} onClose={() => setOpen(false)} />
            </div>,
            document.body,
          )}
      </div>
    );
  }

  return (
    <div className="relative px-3 py-2" ref={ref}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="company-selector-trigger"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 text-left text-slate-900 transition-colors hover:border-slate-300 hover:bg-slate-50"
      >
        <div className="flex min-w-0 items-center gap-2">
          <CompanyAvatar company={active} size="sm" />
          <div className="flex min-w-0 flex-col">
            <span className="truncate text-xs font-semibold text-slate-900" data-testid="active-company-name">
              {active ? active.displayName || active.name : 'Select company'}
            </span>
            {active?.myRole && <span className="font-code-mono text-[10px] font-medium text-slate-500">{active.myRole}</span>}
          </div>
        </div>
        <Icon name={open ? 'expand_less' : 'unfold_more'} className="shrink-0 text-[16px] text-slate-400" />
      </button>

      {open && (
        <div
          role="menu"
          data-testid="company-selector-menu"
          className="absolute left-3 right-3 top-full z-50 mt-1 rounded-xl border border-slate-200 bg-white p-1.5 text-slate-900 shadow-tier1"
        >
          <CompanyMenuBody companies={companies} active={active} onSwitch={handleSwitch} onClose={() => setOpen(false)} />
        </div>
      )}
    </div>
  );
}

function CompanyMenuBody({
  companies,
  active,
  onSwitch,
  onClose,
}: {
  companies: CompanySummary[];
  active: CompanySummary | null;
  onSwitch: (c: CompanySummary) => void;
  onClose: () => void;
}) {
  const platformAdmin = useAuth((st) => st.user?.role === 'ADMIN');
  const { t } = useI18n();
  const manages = (c: CompanySummary | null) => platformAdmin || c?.myRole === 'OWNER' || c?.myRole === 'ADMIN';
  const managesActive = manages(active);
  const managesAny = platformAdmin || companies.some(manages);
  return (
    <div className="flex flex-col gap-1">
      <div className="px-space-sm py-1 font-label-sm text-label-sm uppercase tracking-wider text-outline">
        {t('Your Companies', 'ក្រុមហ៊ុនរបស់អ្នក')} ({companies.length})
      </div>
      <div className="max-h-56 space-y-0.5 overflow-y-auto">
        {companies.length === 0 && (
          <div className="px-space-sm py-space-sm text-body-sm text-on-surface-variant">No companies yet. Create your first workspace below.</div>
        )}
        {companies.map((c) => {
          const isCurrent = c.id === active?.id;
          return (
            <button
              key={c.id}
              type="button"
              role="menuitem"
              data-testid={`company-option-${c.slug}`}
              onClick={() => onSwitch(c)}
              className={cx(
                'flex w-full items-center justify-between gap-space-sm rounded-lg px-space-sm py-space-sm text-left transition-colors',
                isCurrent ? 'bg-primary-fixed/50 text-primary' : 'hover:bg-surface-container-low text-on-surface',
              )}
            >
              <div className="flex min-w-0 items-center gap-space-sm">
                <CompanyAvatar company={c} size="sm" />
                <div className="min-w-0">
                  <div className="truncate text-body-sm font-semibold">{c.displayName || c.name}</div>
                  <div className="truncate font-code-mono text-[11px] text-outline">
                    {c.myRole ?? 'ACCESS'} · {c.counts?.datasets ?? 0} datasets
                  </div>
                </div>
              </div>
              {isCurrent && <Icon name="check" className="shrink-0 text-[18px] text-primary" />}
            </button>
          );
        })}
      </div>

      {active && managesActive && (
        <div className="mt-1 border-t border-outline-variant/20 pt-1">
          <div className="grid grid-cols-3 gap-1 px-1">
            <Link
              to={`/app/companies/${active.id}/profile`}
              onClick={onClose}
              className="flex flex-col items-center rounded-lg py-1.5 text-[11px] font-medium text-on-surface-variant hover:bg-surface-container-low hover:text-primary"
            >
              <Icon name="badge" className="text-[16px]" />
              {t('Profile', 'ប្រវត្តិរូប')}
            </Link>
            <Link
              to={`/app/companies/${active.id}/members`}
              onClick={onClose}
              className="flex flex-col items-center rounded-lg py-1.5 text-[11px] font-medium text-on-surface-variant hover:bg-surface-container-low hover:text-primary"
            >
              <Icon name="group" className="text-[16px]" />
              {t('Members', 'សមាជិក')}
            </Link>
            <Link
              to={`/app/companies/${active.id}/settings`}
              onClick={onClose}
              className="flex flex-col items-center rounded-lg py-1.5 text-[11px] font-medium text-on-surface-variant hover:bg-surface-container-low hover:text-primary"
            >
              <Icon name="settings" className="text-[16px]" />
              {t('Settings', 'ការកំណត់')}
            </Link>
          </div>
        </div>
      )}

      <div className="mt-1 border-t border-outline-variant/20 pt-1">
        <Link
          role="menuitem"
          to="/app/companies/new"
          onClick={onClose}
          className="flex items-center gap-space-sm rounded-lg px-space-sm py-space-sm text-body-sm font-semibold text-primary hover:bg-primary-fixed/40"
        >
          <Icon name="add_business" className="text-[18px]" /> {t('Add Company', 'បន្ថែមក្រុមហ៊ុន')}
        </Link>
        {managesAny && (
          <Link
            role="menuitem"
            to="/app/companies"
            onClick={onClose}
            className="flex items-center gap-space-sm rounded-lg px-space-sm py-space-sm text-body-sm text-on-surface-variant hover:bg-surface-container-low hover:text-on-surface"
          >
            <Icon name="domain" className="text-[18px]" /> {t('Manage Companies', 'គ្រប់គ្រងក្រុមហ៊ុន')}
          </Link>
        )}
      </div>
    </div>
  );
}
