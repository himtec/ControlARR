import { useState, type CSSProperties, type ReactNode } from 'react';
import clsx from 'clsx';
import { Film } from 'lucide-react';
import { abs } from '../lib/api';

export function Poster({
  src,
  alt,
  className,
  style,
  children,
  rounded = true,
}: {
  src?: string;
  alt: string;
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
  rounded?: boolean;
}) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div
      className={clsx('relative aspect-[2/3] overflow-hidden bg-raised', rounded && 'rounded-[var(--radius-poster)]', className)}
      style={style}
    >
      {!loaded && !failed && src && <div className="skeleton absolute inset-0" />}
      {src && !failed ? (
        <img
          src={abs(src)}
          alt={alt}
          loading="lazy"
          decoding="async"
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className={clsx('absolute inset-0 size-full object-cover transition-opacity duration-500', loaded ? 'opacity-100' : 'opacity-0')}
        />
      ) : (
        <div className="absolute inset-0 grid place-items-center p-3 text-center">
          <div>
            <Film className="mx-auto mb-2 size-6 text-fg-3" aria-hidden />
            <span className="clamp-2 text-xs font-medium text-fg-2">{alt}</span>
          </div>
        </div>
      )}
      <div className="pointer-events-none absolute inset-0 rounded-[inherit] ring-1 ring-white/10 ring-inset" />
      {children}
    </div>
  );
}

/** Blurred backdrop hero used on detail pages. */
export function Backdrop({ src, className }: { src?: string; className?: string }) {
  return (
    <div className={clsx('pointer-events-none absolute inset-x-0 top-0 h-[420px] overflow-hidden', className)} aria-hidden>
      {src && <img src={abs(src)} alt="" className="size-full scale-110 object-cover opacity-60 blur-[2px]" />}
      <div className="absolute inset-0 bg-gradient-to-b from-bg/30 via-bg/70 to-bg" />
      <div className="absolute inset-0 bg-gradient-to-r from-bg/60 via-transparent to-transparent" />
    </div>
  );
}

/** Ring showing completion (e.g. episodes downloaded) with the number in the middle. */
export function Ring({ value, size = 36, stroke = 3.5, label, tone = 'ok' }: { value: number; size?: number; stroke?: number; label?: string; tone?: 'ok' | 'warn' | 'err' | 'accent' }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(1, value));
  return (
    <div className="relative grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line-strong)" strokeWidth={stroke} />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={`var(--${tone === 'accent' ? 'accent' : tone})`}
          strokeWidth={stroke}
          strokeDasharray={c}
          strokeDashoffset={c * (1 - v)}
          strokeLinecap="round"
          className="transition-[stroke-dashoffset] duration-700"
        />
      </svg>
      {label && <span className="tabular absolute text-[10px] font-semibold">{label}</span>}
    </div>
  );
}

export function ProgressBar({
  value,
  state = 'active',
  className,
  height = 6,
}: {
  value: number;
  state?: 'active' | 'paused' | 'error' | 'done' | 'idle' | 'warn';
  className?: string;
  height?: number;
}) {
  const v = Math.max(0, Math.min(1, value));
  return (
    <div
      className={clsx('w-full overflow-hidden rounded-full bg-raised', className)}
      style={{ height }}
      role="progressbar"
      aria-valuenow={Math.round(v * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <div
        className={clsx(
          'h-full rounded-full transition-[width] duration-700 ease-out',
          state === 'active' && 'bar-active',
          state === 'paused' && 'bar-paused',
          state === 'error' && 'bar-error',
          state === 'done' && 'bg-ok',
          state === 'idle' && 'bg-fg-3',
          state === 'warn' && 'bg-warn',
        )}
        style={{ width: `${Math.max(v * 100, v > 0 ? 2 : 0)}%` }}
      />
    </div>
  );
}

/** Live speed graph: download = solid area, upload = dashed line (distinct without colour). */
export function Sparkline({
  data,
  height = 64,
  className,
}: {
  data: Array<[number, number, number]>;
  height?: number;
  className?: string;
}) {
  const w = 300;
  const pts = data.slice(-120);
  if (pts.length < 2) return <div className={clsx('skeleton rounded-xl', className)} style={{ height }} />;
  const max = Math.max(1, ...pts.map((p) => Math.max(p[1], p[2]))) * 1.15;
  const x = (i: number) => (i / (pts.length - 1)) * w;
  const y = (v: number) => height - (v / max) * (height - 4) - 2;
  const line = (k: 1 | 2) => pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`).join(' ');
  const area = `${line(1)} L${w},${height} L0,${height} Z`;
  return (
    <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" className={clsx('w-full', className)} style={{ height }} aria-label="Speed history">
      <defs>
        <linearGradient id="spark-dl" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="var(--accent)" stopOpacity="0.45" />
          <stop offset="1" stopColor="var(--accent)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill="url(#spark-dl)" />
      <path d={line(1)} fill="none" stroke="var(--accent)" strokeWidth="2" vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
      <path d={line(2)} fill="none" stroke="var(--warn)" strokeWidth="1.6" strokeDasharray="4 3" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
