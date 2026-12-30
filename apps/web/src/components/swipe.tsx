import { useRef, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import type { LucideIcon } from 'lucide-react';
import { hapticTick } from '../lib/native';

export interface SwipeAction {
  icon: LucideIcon;
  label: string;
  tone: 'accent' | 'danger' | 'neutral';
  onTrigger: () => void;
}

const TONES = {
  accent: 'bg-accent text-accent-ink',
  danger: 'bg-err text-white',
  neutral: 'bg-overlay text-fg',
};

/**
 * Swipe a row left/right past the threshold to trigger an action (with a haptic tick).
 * Only engages on horizontal drags so vertical scrolling stays smooth.
 */
export function SwipeRow({ children, left, right, className }: { children: ReactNode; left?: SwipeAction; right?: SwipeAction; className?: string }) {
  const [dx, setDx] = useState(0);
  const start = useRef<{ x: number; y: number; locked?: 'h' | 'v' } | null>(null);
  const armed = useRef(false);
  const THRESHOLD = 88;

  const onDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse') return;
    start.current = { x: e.clientX, y: e.clientY };
  };
  const onMove = (e: React.PointerEvent) => {
    const s = start.current;
    if (!s) return;
    const mx = e.clientX - s.x;
    const my = e.clientY - s.y;
    if (!s.locked) {
      if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
      s.locked = Math.abs(mx) > Math.abs(my) ? 'h' : 'v';
    }
    if (s.locked !== 'h') return;
    let v = mx;
    if ((v > 0 && !left) || (v < 0 && !right)) v = 0;
    v = Math.sign(v) * Math.min(Math.abs(v), 140);
    const nowArmed = Math.abs(v) > THRESHOLD;
    if (nowArmed !== armed.current) {
      armed.current = nowArmed;
      if (nowArmed) hapticTick();
    }
    setDx(v);
  };
  const onUp = () => {
    if (armed.current) {
      if (dx > 0) left?.onTrigger();
      else right?.onTrigger();
    }
    armed.current = false;
    start.current = null;
    setDx(0);
  };

  const action = dx > 0 ? left : dx < 0 ? right : undefined;
  const Icon = action?.icon;
  return (
    <div className={clsx('relative overflow-hidden', className)}>
      {action && Icon && (
        <div
          className={clsx('absolute inset-0 flex items-center px-6 text-sm font-semibold', TONES[action.tone], dx > 0 ? 'justify-start' : 'justify-end')}
          style={{ opacity: Math.min(1, Math.abs(dx) / THRESHOLD) }}
        >
          <span className={clsx('flex items-center gap-2 transition-transform', Math.abs(dx) > THRESHOLD && 'scale-110')}>
            <Icon className="size-5" aria-hidden /> {action.label}
          </span>
        </div>
      )}
      <div
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
        style={{ transform: dx ? `translateX(${dx}px)` : undefined, transition: dx ? 'none' : 'transform .25s cubic-bezier(.2,.9,.25,1)', touchAction: 'pan-y' }}
        className="relative bg-surface"
      >
        {children}
      </div>
    </div>
  );
}
