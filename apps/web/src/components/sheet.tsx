import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { X } from 'lucide-react';
import { Button } from './ui';

/**
 * Bottom sheet on phones (drag the handle down to dismiss), centred dialog on desktop.
 */
export function Sheet({
  open,
  onClose,
  title,
  subtitle,
  children,
  footer,
  size = 'md',
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
}) {
  const [drag, setDrag] = useState(0);
  const start = useRef<number | null>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panel.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  if (!open) return null;

  const onDown = (e: React.PointerEvent) => {
    start.current = e.clientY;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    if (start.current === null) return;
    setDrag(Math.max(0, e.clientY - start.current));
  };
  const onUp = () => {
    if (drag > 110) onClose();
    setDrag(0);
    start.current = null;
  };

  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-end justify-center lg:items-center" role="dialog" aria-modal="true">
      <div className="animate-fade-in absolute inset-0 bg-[var(--scrim)] backdrop-blur-[2px]" onClick={onClose} />
      <div
        ref={panel}
        tabIndex={-1}
        style={{ transform: drag ? `translateY(${drag}px)` : undefined, transition: drag ? 'none' : undefined }}
        className={clsx(
          'animate-sheet-up lg:animate-pop-in relative flex max-h-[92dvh] w-full max-w-full min-w-0 flex-col overflow-hidden rounded-t-[var(--radius-sheet)] border border-line-strong bg-surface shadow-[var(--shadow)] outline-none lg:max-h-[86dvh] lg:rounded-[var(--radius-sheet)]',
          size === 'sm' && 'lg:max-w-md',
          size === 'md' && 'lg:max-w-xl',
          size === 'lg' && 'lg:max-w-3xl',
        )}
      >
        <div
          className="flex shrink-0 touch-none justify-center pt-2.5 pb-1 lg:hidden"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
        >
          <span className="h-1.5 w-10 rounded-full bg-line-strong" />
        </div>
        {(title || subtitle) && (
          <div className="flex shrink-0 items-start gap-3 px-5 pt-2 pb-3 lg:pt-5">
            <div className="min-w-0 flex-1">
              {title && <h2 className="text-[17px] font-semibold tracking-tight">{title}</h2>}
              {subtitle && <div className="mt-0.5 text-[13px] text-fg-2">{subtitle}</div>}
            </div>
            <button onClick={onClose} aria-label="Close" className="press -mr-2 grid size-9 place-items-center rounded-full text-fg-3 hover:bg-raised hover:text-fg">
              <X className="size-5" />
            </button>
          </div>
        )}
        <div className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-5 pb-5">{children}</div>
        {footer && <div className="pb-safe shrink-0 border-t border-line px-5 py-3">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function Confirm({
  open,
  onClose,
  onConfirm,
  title,
  children,
  confirmLabel = 'Confirm',
  danger,
  loading,
}: {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
  children?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  loading?: boolean;
}) {
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      footer={
        <div className="flex gap-2">
          <Button className="flex-1" onClick={onClose}>
            Cancel
          </Button>
          <Button className="flex-1" variant={danger ? 'danger' : 'primary'} onClick={onConfirm} loading={loading}>
            {confirmLabel}
          </Button>
        </div>
      }
    >
      <div className="text-sm leading-relaxed text-fg-2">{children}</div>
    </Sheet>
  );
}
