import type { DownloaderType, DlHistoryItem } from '@controlarr/shared';
import type { Driver, Snapshot } from './common';
import { sabnzbd } from './sabnzbd';
import { nzbget } from './nzbget';
import { transmission } from './transmission';
import { delugeDriver } from './deluge';

export type { Driver, Snapshot } from './common';

/** Drivers for every download client except qBittorrent (which has its own sync mirror). */
export const DRIVERS: Record<Exclude<DownloaderType, 'qbittorrent'>, Driver> = {
  sabnzbd,
  nzbget,
  transmission,
  deluge: delugeDriver,
};

export interface DoneTracker {
  init: boolean;
  /** Torrent progress per id at the last poll. */
  progress: Map<string, number>;
  /** Usenet history ids already seen in a final state. */
  seen: Set<string>;
}

export const newTracker = (): DoneTracker => ({ init: false, progress: new Map(), seen: new Set() });

export interface DoneEvents {
  finished: Array<{ name: string; size: number; category?: string }>;
  failed: Array<{ name: string; reason?: string }>;
}

/**
 * Compare a poll with the previous one: torrents whose progress crossed 100 %, and Usenet history
 * entries that newly appeared as completed or failed. The first poll only primes the tracker.
 */
export function detectDone(t: DoneTracker, snap: Snapshot): DoneEvents {
  const ev: DoneEvents = { finished: [], failed: [] };
  const next = new Map<string, number>();
  for (const i of snap.items) {
    if (i.state === 'processing') continue;
    next.set(i.id, i.progress);
    const before = t.progress.get(i.id);
    if (t.init && before !== undefined && before < 1 && i.progress >= 1 && !snap.recent) ev.finished.push({ name: i.name, size: i.size, category: i.category });
  }
  t.progress = next;
  if (snap.recent) {
    for (const h of snap.recent as DlHistoryItem[]) {
      if (h.status !== 'completed' && h.status !== 'failed') continue;
      if (t.seen.has(h.id)) continue;
      t.seen.add(h.id);
      if (!t.init) continue;
      if (h.status === 'completed') ev.finished.push({ name: h.name, size: h.size, category: h.category });
      else ev.failed.push({ name: h.name, reason: h.reason });
    }
    if (t.seen.size > 2000) t.seen = new Set([...t.seen].slice(-500));
  }
  t.init = true;
  return ev;
}
