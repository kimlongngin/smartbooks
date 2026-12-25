import { useEffect, useId, useRef, useState } from 'react';
import { cx } from '@/lib/format';
import { Icon } from './ui';

export interface ExportItem {
  label: string;
  description?: string;
  icon: string;
  iconCls?: string;
  onSelect: () => void;
  disabled?: boolean;
}

/** Accessible dropdown used for data / dashboard exports. */
export function ExportDropdown({
  items,
  label = 'Export',
  compact,
  disabled,
  disabledReason,
  align = 'right',
}: {
  items: ExportItem[];
  label?: string;
  compact?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  align?: 'left' | 'right';
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuId = useId();
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return (
    <div className="relative inline-flex" ref={ref}>
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={compact ? label : undefined}
        title={disabled ? disabledReason : label}
        disabled={disabled}
        onClick={() => setOpen((o) => !o)}
        className={cx(
          'inline-flex items-center gap-1 rounded-lg font-body-sm text-body-sm transition-colors disabled:cursor-not-allowed disabled:opacity-40',
          compact ? 'p-1.5 text-on-surface-variant hover:bg-surface-container' : 'bg-surface-container-lowest px-space-md py-1.5 font-semibold text-on-surface shadow-sm ring-1 ring-inset ring-outline-variant/40 hover:bg-surface-container-low',
        )}
      >
        <Icon name="download" className={compact ? 'text-body-lg' : 'text-[18px]'} />
        {!compact && (
          <>
            <span>{label}</span>
            <Icon name="expand_more" className="text-[16px]" />
          </>
        )}
      </button>
      {open && (
        <div id={menuId} role="menu" className={cx('absolute top-full z-50 mt-1 w-64 rounded-xl bg-surface-container-lowest p-1 text-left shadow-tier2 ring-1 ring-outline-variant/40', align === 'right' ? 'right-0' : 'left-0')}>
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              disabled={it.disabled}
              onClick={() => {
                setOpen(false);
                it.onSelect();
              }}
              className="flex w-full items-start gap-space-sm rounded-lg px-space-md py-space-sm text-left hover:bg-surface-container-low disabled:cursor-not-allowed disabled:opacity-40"
            >
              <Icon name={it.icon} className={cx('mt-0.5 text-[18px]', it.iconCls ?? 'text-primary')} />
              <span className="flex flex-col">
                <span className="font-body-sm text-body-sm font-semibold text-on-surface">{it.label}</span>
                {it.description && <span className="font-label-sm text-label-sm text-on-surface-variant">{it.description}</span>}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
