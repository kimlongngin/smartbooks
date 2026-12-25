import { useEffect, useRef, useState, type ReactNode } from 'react';
import { cx } from '@/lib/format';

/** Minimal accessible popover: toggles on trigger, closes on outside click / Escape. */
export function Popover({
  trigger,
  children,
  align = 'left',
  className,
  panelClassName,
}: {
  trigger: (p: { open: boolean; toggle: () => void; props: { 'aria-expanded': boolean; 'aria-haspopup': 'true' } }) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: 'left' | 'right';
  className?: string;
  panelClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', h);
    document.addEventListener('keydown', k);
    return () => {
      document.removeEventListener('mousedown', h);
      document.removeEventListener('keydown', k);
    };
  }, [open]);
  return (
    <div ref={ref} className={cx('relative', className)}>
      {trigger({ open, toggle: () => setOpen((o) => !o), props: { 'aria-expanded': open, 'aria-haspopup': 'true' } })}
      {open && (
        <div className={cx('absolute top-full z-40 mt-1 rounded-xl bg-surface-container-lowest p-1 shadow-xl', align === 'right' ? 'right-0' : 'left-0', panelClassName)}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}
