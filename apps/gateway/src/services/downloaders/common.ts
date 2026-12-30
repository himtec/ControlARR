import type {
  DlActionInput,
  DlAddInput,
  DlCapabilities,
  DlClientSummary,
  DlCounts,
  DlGlobalInput,
  DlHistoryItem,
  DlItem,
  TestResult,
} from '@controlarr/shared';
import type { Instance } from '../../store';
import type { Upstream } from '../../upstream';

/** What one poll of a client returns. */
export interface Snapshot {
  summary: Pick<DlClientSummary, 'dlSpeed' | 'upSpeed' | 'dlLimit' | 'upLimit' | 'altSpeed' | 'paused' | 'warnings'> &
    Partial<Pick<DlClientSummary, 'version' | 'pausedUntil' | 'diskFree' | 'stats' | 'left'>>;
  items: DlItem[];
  /** Recent history (Usenet), used to detect finished / failed downloads. */
  recent?: DlHistoryItem[];
}

/** One download client implementation (SABnzbd, NZBGet, Transmission, Deluge). */
export interface Driver {
  capabilities: DlCapabilities;
  snapshot(up: Upstream, inst: Instance): Promise<Snapshot>;
  history?(up: Upstream, inst: Instance, limit: number): Promise<DlHistoryItem[]>;
  action(up: Upstream, inst: Instance, a: DlActionInput): Promise<void>;
  global(up: Upstream, inst: Instance, g: DlGlobalInput): Promise<void>;
  add(up: Upstream, inst: Instance, a: DlAddInput): Promise<void>;
  categories?(up: Upstream, inst: Instance): Promise<string[]>;
  test(up: Upstream, inst: Instance): Promise<TestResult>;
  ping(up: Upstream, inst: Instance): Promise<unknown>;
}

export const num = (v: unknown, d = 0): number => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : d;
};

export const MB = 1024 * 1024;

/** "1:02:03" / "0:12:34" / "2:01:02:03" (d:h:m:s) → seconds. -1 when unknown. */
export function clockToSeconds(s: unknown): number {
  if (typeof s !== 'string' || !s.trim()) return -1;
  const parts = s.trim().split(':').map(Number);
  if (parts.some((p) => !Number.isFinite(p))) return -1;
  const mult = [1, 60, 3600, 86400];
  return parts.reverse().reduce((acc, p, i) => acc + p * (mult[i] ?? 0), 0);
}

export function countItems(items: DlItem[]): DlCounts {
  const c: DlCounts = { total: items.length, downloading: 0, seeding: 0, paused: 0, queued: 0, processing: 0, errored: 0, stalled: 0 };
  for (const i of items) {
    if (i.state === 'downloading') c.downloading++;
    else if (i.state === 'seeding') c.seeding++;
    else if (i.state === 'paused') c.paused++;
    else if (i.state === 'queued' || i.state === 'checking') c.queued++;
    else if (i.state === 'processing') c.processing++;
    else if (i.state === 'error') c.errored++;
    else if (i.state === 'stalled') c.stalled++;
  }
  return c;
}

/** Usenet clients only report one global speed; give it to the item that is actually downloading. */
export function spreadSpeed(items: DlItem[], speed: number): void {
  const active = items.filter((i) => i.state === 'downloading');
  if (active.length === 1 && speed > 0) {
    active[0].dlSpeed = speed;
    if (active[0].eta < 0 && active[0].left > 0) active[0].eta = Math.round(active[0].left / speed);
  }
}

/** Tiny per-key TTL cache for calls that do not need to run every poll (warnings, disk space, version). */
const slowCache = new Map<string, { at: number; value: Promise<unknown> }>();
export function every<T>(key: string, ms: number, fn: () => Promise<T>): Promise<T> {
  const hit = slowCache.get(key);
  if (hit && Date.now() - hit.at < ms) return hit.value as Promise<T>;
  const value = fn();
  slowCache.set(key, { at: Date.now(), value });
  value.catch(() => slowCache.delete(key));
  return value;
}

/** Drop cached slow calls for one instance (after a setting changed). */
export function bust(instanceId: string): void {
  for (const k of slowCache.keys()) if (k.endsWith(`:${instanceId}`)) slowCache.delete(k);
}

export const titleCase = (s: string) =>
  s
    .toLowerCase()
    .split(/[_\s]+/)
    .filter(Boolean)
    .map((w, i) => (i === 0 ? w[0].toUpperCase() + w.slice(1) : w))
    .join(' ');

export function badRequest(message: string): Error {
  return Object.assign(new Error(message), { statusCode: 400 });
}
