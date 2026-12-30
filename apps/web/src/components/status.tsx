import clsx from 'clsx';
import {
  CircleCheck,
  TriangleAlert,
  OctagonX,
  Info,
  CircleDashed,
  ArrowDownToLine,
  Pause,
  ArrowUpFromLine,
  Clock,
  type LucideIcon,
} from 'lucide-react';
import type { Severity, TorrentState } from '@controlarr/shared';

/**
 * Status is always shape + icon + text, never colour alone (red-green colour blindness).
 *   ● ✓ OK      ▲ ! Warning      ■ ✕ Error      ◆ i Info      ◌ Muted
 */
export type Tone = Severity | 'muted' | 'accent';

const TONE: Record<Tone, { text: string; bg: string; icon: LucideIcon; shape: string }> = {
  ok: { text: 'text-ok', bg: 'bg-ok/12 border-ok/30', icon: CircleCheck, shape: 'rounded-full' },
  warn: { text: 'text-warn', bg: 'bg-warn/12 border-warn/35', icon: TriangleAlert, shape: 'rounded-[3px] rotate-45 scale-75' },
  err: { text: 'text-err', bg: 'bg-err/12 border-err/35', icon: OctagonX, shape: 'rounded-[1px]' },
  info: { text: 'text-info', bg: 'bg-info/10 border-info/30', icon: Info, shape: 'rounded-[2px] rotate-45 scale-75' },
  muted: { text: 'text-muted', bg: 'bg-muted/10 border-muted/25', icon: CircleDashed, shape: 'rounded-full border-2 border-current bg-transparent' },
  accent: { text: 'text-accent', bg: 'bg-accent/12 border-accent/30', icon: ArrowDownToLine, shape: 'rounded-full' },
};

export function StatusBadge({
  tone,
  label,
  icon,
  size = 'md',
  pulse,
  className,
}: {
  tone: Tone;
  label: string;
  icon?: LucideIcon;
  size?: 'sm' | 'md' | 'lg';
  pulse?: boolean;
  className?: string;
}) {
  const t = TONE[tone];
  const Icon = icon ?? t.icon;
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1.5 rounded-full border font-semibold whitespace-nowrap',
        t.bg,
        t.text,
        size === 'sm' && 'h-6 px-2 text-[11.5px]',
        size === 'md' && 'h-7 px-2.5 text-[12.5px]',
        size === 'lg' && 'h-10 px-4 text-[15px]',
        className,
      )}
    >
      <Icon className={clsx(size === 'lg' ? 'size-[18px]' : 'size-3.5', pulse && 'animate-pulse-ring rounded-full')} aria-hidden />
      {label}
    </span>
  );
}

/** Tiny shape marker for dense lists (still paired with a text label nearby). */
export function Dot({ tone, className }: { tone: Tone; className?: string }) {
  const t = TONE[tone];
  return <span aria-hidden className={clsx('inline-block size-2.5 shrink-0 bg-current', t.text, t.shape, className)} />;
}

export function torrentTone(state: TorrentState): { tone: Tone; label: string; icon: LucideIcon } {
  switch (state) {
    case 'downloading':
    case 'forcedDL':
    case 'metaDL':
    case 'forcedMetaDL':
      return { tone: 'accent', label: state === 'metaDL' || state === 'forcedMetaDL' ? 'Metadata' : state === 'forcedDL' ? 'Forced' : 'Downloading', icon: ArrowDownToLine };
    case 'uploading':
    case 'forcedUP':
      return { tone: 'ok', label: 'Seeding', icon: ArrowUpFromLine };
    case 'stalledUP':
      return { tone: 'ok', label: 'Seeding (idle)', icon: ArrowUpFromLine };
    case 'stalledDL':
      return { tone: 'warn', label: 'Stalled', icon: TriangleAlert };
    case 'pausedDL':
    case 'pausedUP':
    case 'stoppedDL':
    case 'stoppedUP':
      return { tone: 'muted', label: state.endsWith('UP') ? 'Completed · Paused' : 'Paused', icon: Pause };
    case 'queuedDL':
    case 'queuedUP':
      return { tone: 'info', label: 'Queued', icon: Clock };
    case 'checkingDL':
    case 'checkingUP':
    case 'checkingResumeData':
      return { tone: 'info', label: 'Checking', icon: Clock };
    case 'moving':
      return { tone: 'info', label: 'Moving', icon: Clock };
    case 'allocating':
      return { tone: 'info', label: 'Allocating', icon: Clock };
    case 'error':
    case 'missingFiles':
      return { tone: 'err', label: state === 'missingFiles' ? 'Missing files' : 'Error', icon: OctagonX };
    default:
      return { tone: 'muted', label: 'Unknown', icon: CircleDashed };
  }
}
