import { forwardRef, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from 'react';
import clsx from 'clsx';
import { Loader2, type LucideIcon } from 'lucide-react';
import { hapticTick } from '../lib/native';

/** Callers may pass "hidden sm:inline-flex"; then the base display class must not override "hidden". */
const isHidden = (c?: string) => /(^|\s)hidden(\s|$)/.test(c ?? '');

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-accent text-accent-ink hover:brightness-110',
  secondary: 'bg-raised text-fg border border-line hover:border-line-strong',
  ghost: 'text-fg-2 hover:text-fg hover:bg-raised',
  danger: 'bg-err/15 text-err border border-err/30 hover:bg-err/25',
};

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: 'sm' | 'md' | 'lg';
  icon?: LucideIcon;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', icon: Icon, loading, className, children, disabled, ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      disabled={disabled || loading}
      className={clsx(
        'press select-none items-center justify-center gap-2 rounded-xl font-medium whitespace-nowrap disabled:opacity-50 disabled:pointer-events-none',
        !isHidden(className) && 'inline-flex',
        size === 'sm' && 'h-8 px-3 text-[13px]',
        size === 'md' && 'h-10 px-4 text-sm',
        size === 'lg' && 'h-12 px-5 text-[15px]',
        VARIANTS[variant],
        className,
      )}
      {...rest}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : Icon ? <Icon className="size-4" aria-hidden /> : null}
      {children}
    </button>
  );
});

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: LucideIcon;
  label: string;
  active?: boolean;
  tone?: 'default' | 'accent' | 'danger';
}

export function IconButton({ icon: Icon, label, active, tone = 'default', className, ...rest }: IconButtonProps) {
  return (
    <button
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={clsx(
        'press size-10 shrink-0 place-items-center rounded-xl',
        !isHidden(className) && 'grid',
        active ? 'bg-accent/20 text-accent' : tone === 'danger' ? 'text-err hover:bg-err/15' : 'text-fg-2 hover:bg-raised hover:text-fg',
        className,
      )}
      {...rest}
    >
      <Icon className="size-[18px]" aria-hidden />
    </button>
  );
}

export function Card({ className, children, ...rest }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={clsx('card', className)} {...rest}>
      {children}
    </div>
  );
}

export function SectionTitle({ children, action, className }: { children: ReactNode; action?: ReactNode; className?: string }) {
  return (
    <div className={clsx('mb-3 flex items-center justify-between gap-3', className)}>
      <h2 className="text-[15px] font-semibold tracking-tight">{children}</h2>
      {action}
    </div>
  );
}

export function Chip({
  children,
  active,
  onClick,
  count,
  icon: Icon,
  className,
}: {
  children: ReactNode;
  active?: boolean;
  onClick?: () => void;
  count?: number;
  icon?: LucideIcon;
  className?: string;
}) {
  const Tag = onClick ? 'button' : 'span';
  return (
    <Tag
      onClick={onClick}
      aria-pressed={onClick ? active : undefined}
      className={clsx(
        'press inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium whitespace-nowrap',
        active ? 'border-accent/50 bg-accent/15 text-fg' : 'border-line bg-surface text-fg-2 hover:text-fg',
        className,
      )}
    >
      {Icon && <Icon className="size-3.5" aria-hidden />}
      {children}
      {count !== undefined && (
        <span className={clsx('tabular rounded-full px-1.5 text-[11px]', active ? 'bg-accent/25' : 'bg-raised')}>{count}</span>
      )}
    </Tag>
  );
}

export function Tag({ children, className, mono }: { children: ReactNode; className?: string; mono?: boolean }) {
  return (
    <span
      className={clsx(
        'h-6 items-center gap-1 rounded-md bg-raised px-2 text-[12px] font-medium text-fg-2 whitespace-nowrap',
        !isHidden(className) && 'inline-flex',
        mono && 'font-mono tabular text-[11.5px]',
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  className,
  size = 'md',
}: {
  value: T;
  onChange: (v: T) => void;
  options: Array<{ value: T; label: ReactNode; icon?: LucideIcon }>;
  className?: string;
  size?: 'sm' | 'md';
}) {
  return (
    <div role="tablist" className={clsx('inline-flex rounded-xl border border-line bg-surface p-1', className)}>
      {options.map((o) => {
        const Icon = o.icon;
        const on = o.value === value;
        return (
          <button
            key={o.value}
            role="tab"
            aria-selected={on}
            onClick={() => onChange(o.value)}
            className={clsx(
              'press inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg font-medium whitespace-nowrap transition-colors',
              size === 'md' ? 'h-8 px-3 text-[13px]' : 'h-7 px-2.5 text-[12px]',
              on ? 'bg-raised text-fg shadow-sm' : 'text-fg-3 hover:text-fg',
            )}
          >
            {Icon && <Icon className="size-3.5" aria-hidden />}
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

export function Toggle({
  checked,
  onChange,
  label,
  disabled,
  size = 'md',
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
}) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
        hapticTick();
      }}
      className={clsx(
        'relative shrink-0 rounded-full border transition-colors disabled:opacity-50',
        size === 'md' ? 'h-7 w-12' : 'h-6 w-10',
        checked ? 'border-accent bg-accent' : 'border-line-strong bg-raised',
      )}
    >
      <span
        className={clsx(
          'absolute top-1/2 grid -translate-y-1/2 place-items-center rounded-full bg-white shadow transition-all',
          size === 'md' ? 'size-5' : 'size-4',
          checked ? (size === 'md' ? 'left-[22px]' : 'left-[18px]') : 'left-[3px]',
        )}
      >
        {/* Shape cue in addition to position/colour: bar = on, ring = off */}
        <span className={clsx('block rounded-full', checked ? 'h-2 w-0.5 bg-accent' : 'size-1.5 border border-fg-3')} />
      </span>
    </button>
  );
}

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { icon?: LucideIcon }>(function Input(
  { className, icon: Icon, ...rest },
  ref,
) {
  return (
    <div className={clsx('relative', className)}>
      {Icon && <Icon className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-3" aria-hidden />}
      <input
        ref={ref}
        className={clsx(
          'h-10 w-full rounded-xl border border-line bg-raised px-3 text-sm text-fg placeholder:text-fg-3 outline-none transition focus:border-accent/60 focus:bg-surface',
          Icon && 'pl-9',
        )}
        {...rest}
      />
    </div>
  );
});

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  const hasWidth = /(^|\s)(max-)?w-/.test(className ?? '');
  return (
    <select
      className={clsx(
        !hasWidth && 'w-full',
        'h-10 appearance-none rounded-xl border border-line bg-raised bg-[length:16px] bg-[right_10px_center] bg-no-repeat px-3 pr-8 text-sm text-fg outline-none focus:border-accent/60',
        className,
      )}
      style={{
        backgroundImage:
          "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23889' stroke-width='2'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E\")",
      }}
      {...rest}
    >
      {children}
    </select>
  );
}

export function Field({ label, hint, children, className }: { label: string; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <label className={clsx('block', className)}>
      <span className="mb-1.5 block text-[13px] font-medium text-fg-2">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-[12px] leading-snug text-fg-3">{hint}</span>}
    </label>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={clsx('skeleton rounded-lg', className)} aria-hidden />;
}

export function Empty({ icon: Icon, title, children, action }: { icon: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      <div className="mb-4 grid size-14 place-items-center rounded-2xl bg-raised text-fg-3">
        <Icon className="size-6" aria-hidden />
      </div>
      <h3 className="font-semibold">{title}</h3>
      {children && <p className="mt-1.5 max-w-sm text-sm text-fg-2">{children}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function Row({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={clsx('flex items-center justify-between gap-4 py-2.5 text-sm', className)}>
      <span className="text-fg-2">{label}</span>
      <span className="min-w-0 truncate text-right font-medium">{children}</span>
    </div>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={clsx('size-5 animate-spin text-fg-3', className)} aria-label="Loading" />;
}
