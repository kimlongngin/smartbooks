import type { ButtonHTMLAttributes } from 'react';
import { Icon } from '@/components/ui';
import { cx } from '@/lib/format';

/**
 * Buttons for the Short Courses pages: one shape (pill), clear colours by meaning, an icon on every
 * action, a spinner while saving, a focus ring for keyboard users and a small press effect.
 *
 *  primary  – the main action of a screen / dialog (Save, Add student)
 *  soft     – everyday actions (Edit, Roster, PDF)
 *  success  – accept / money in (Accept, Record payment)
 *  danger   – cancel / void / reject
 *  info     – waitlist actions
 *  violet   – certificates
 *  warning  – needs a look (student says they paid)
 *  ai       – AI writing
 *  light    – on the dark page header
 *  ghost    – quiet, text-like (Back)
 */
export type BtnTone = 'primary' | 'soft' | 'success' | 'successSoft' | 'danger' | 'info' | 'violet' | 'warning' | 'ai' | 'light' | 'ghost';
export type BtnSize = 'xs' | 'sm' | 'md' | 'lg';

const TONES: Record<BtnTone, string> = {
  primary: 'bg-primary text-white shadow-sm hover:bg-primary-container hover:shadow-md',
  soft: 'bg-surface-container-lowest text-on-surface ring-1 ring-inset ring-outline-variant/40 hover:bg-surface-container-low hover:text-primary hover:ring-primary/30',
  success: 'bg-emerald-600 text-white shadow-sm hover:bg-emerald-700 hover:shadow-md',
  successSoft: 'bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-200 hover:bg-emerald-100',
  danger: 'bg-surface-container-lowest text-error ring-1 ring-inset ring-red-200 hover:bg-red-50 hover:ring-red-300',
  info: 'bg-sky-50 text-sky-800 ring-1 ring-inset ring-sky-200 hover:bg-sky-100',
  violet: 'bg-indigo-50 text-indigo-800 ring-1 ring-inset ring-indigo-200 hover:bg-indigo-100',
  warning: 'bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200 hover:bg-amber-100',
  ai: 'bg-gradient-to-r from-violet-600 to-indigo-600 text-white shadow-sm hover:from-violet-700 hover:to-indigo-700 hover:shadow-md',
  light: 'bg-white text-primary shadow-sm hover:bg-white/90',
  ghost: 'text-on-surface-variant hover:bg-surface-container-low hover:text-primary',
};

const SIZES: Record<BtnSize, { box: string; square: string; icon: string }> = {
  xs: { box: 'h-7 gap-1 px-2.5 text-[11px]', square: 'h-7 w-7', icon: 'text-[15px]' },
  sm: { box: 'h-8 gap-1.5 px-3 text-[11px]', square: 'h-8 w-8', icon: 'text-[16px]' },
  md: { box: 'h-9 gap-1.5 px-4 text-xs', square: 'h-9 w-9', icon: 'text-[18px]' },
  lg: { box: 'h-12 gap-2 px-6 text-base', square: 'h-12 w-12', icon: 'text-[20px]' },
};

const BASE =
  'inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-full font-bold transition-all duration-150 active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-1 disabled:pointer-events-none disabled:opacity-45 disabled:shadow-none';

/** Class string for links (<a>) that should look like a button. */
export function btnClass({ tone = 'soft', size = 'sm', square = false, className }: { tone?: BtnTone; size?: BtnSize; square?: boolean; className?: string } = {}) {
  return cx(BASE, TONES[tone], square ? SIZES[size].square : SIZES[size].box, className);
}

export function BtnIcon({ name, size = 'sm' }: { name: string; size?: BtnSize }) {
  return <Icon name={name} className={SIZES[size].icon} />;
}

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  tone?: BtnTone;
  size?: BtnSize;
  /** Material Symbols name */
  icon?: string;
  /** Icon placed after the label (e.g. arrow_forward) */
  trailingIcon?: string;
  /** Shows a spinner and disables the button */
  loading?: boolean;
  /** Icon-only round button — give it an aria-label (or title) */
  square?: boolean;
}

export function Btn({ tone = 'soft', size = 'sm', icon, trailingIcon, loading, square, className, children, disabled, type = 'button', ...rest }: Props) {
  return (
    <button type={type} {...rest} disabled={disabled || loading} aria-busy={loading || undefined} className={btnClass({ tone, size, square, className })}>
      {loading ? <Icon name="progress_activity" className={cx('animate-spin', SIZES[size].icon)} /> : icon ? <Icon name={icon} className={SIZES[size].icon} /> : null}
      {children}
      {trailingIcon && !loading && <Icon name={trailingIcon} className={SIZES[size].icon} />}
    </button>
  );
}
