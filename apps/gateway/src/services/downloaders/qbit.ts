/**
 * qBittorrent in the normalised download-client model, plus RSS. Torrent state comes from the
 * existing incremental sync mirror (services/qbit.ts); this file only maps it.
 */
import {
  DOWNLOADING_STATES,
  type DlActionInput,
  type DlAddInput,
  type DlCapabilities,
  type DlClientSummary,
  type DlGlobalInput,
  type DlItem,
  type DlState,
  type RssFeed,
  type RssRule,
  type Torrent,
} from '@controlarr/shared';
import type { Instance } from '../../store';
import { UpstreamError, type Upstream } from '../../upstream';
import type { QbitSync } from '../qbit';
import { countItems } from './common';

export const QBIT_CAPS: DlCapabilities = {
  altSpeed: true,
  speedLimit: true,
  priorities: ['top', 'bottom'],
  addFile: true,
  addUrl: true,
  history: false,
  recheck: true,
  reannounce: true,
  pauseFor: false,
  categories: true,
};

function qbitState(t: Torrent): { state: DlState; label: string } {
  const s = t.state;
  if (s === 'error' || s === 'missingFiles') return { state: 'error', label: s === 'missingFiles' ? 'Missing files' : 'Error' };
  if (s === 'stalledDL') return { state: 'stalled', label: 'Stalled' };
  if ((s === 'metaDL' || s === 'forcedMetaDL') && !t.num_seeds) return { state: 'stalled', label: 'Metadata' };
  if (DOWNLOADING_STATES.includes(s) && s !== 'queuedDL' && s !== 'checkingDL' && s !== 'allocating') return { state: 'downloading', label: s === 'forcedDL' ? 'Forced' : s.includes('meta') ? 'Metadata' : 'Downloading' };
  if (s === 'uploading' || s === 'forcedUP' || s === 'stalledUP') return { state: 'seeding', label: s === 'stalledUP' ? 'Seeding (idle)' : 'Seeding' };
  if (s === 'pausedDL' || s === 'stoppedDL') return { state: 'paused', label: 'Paused' };
  if (s === 'pausedUP' || s === 'stoppedUP') return { state: 'paused', label: 'Completed · Paused' };
  if (s === 'queuedDL' || s === 'queuedUP') return { state: 'queued', label: 'Queued' };
  if (s === 'checkingDL' || s === 'checkingUP' || s === 'checkingResumeData' || s === 'allocating' || s === 'moving') return { state: 'checking', label: s === 'moving' ? 'Moving' : 'Checking' };
  return { state: 'unknown', label: 'Unknown' };
}

export function torrentToItem(t: Torrent): DlItem {
  const { state, label } = qbitState(t);
  return {
    id: t.hash.toLowerCase(),
    name: t.name,
    state,
    stateLabel: label,
    progress: t.progress ?? 0,
    size: t.size ?? 0,
    left: t.amount_left ?? Math.max(0, (t.size ?? 0) * (1 - (t.progress ?? 0))),
    dlSpeed: t.dlspeed ?? 0,
    upSpeed: t.upspeed ?? 0,
    eta: t.eta !== undefined && t.eta < 8_640_000 ? t.eta : -1,
    category: t.category || undefined,
    ratio: t.ratio,
    seeds: t.num_seeds,
    peers: t.num_leechs,
    addedAt: t.added_on ? t.added_on * 1000 : undefined,
  };
}

export function qbitClientSummary(inst: Instance, sync: QbitSync, staleMs: number): { summary: DlClientSummary; items: DlItem[] } {
  const s = sync.summary(inst, staleMs);
  const items = [...sync.torrents.values()].map(torrentToItem);
  return {
    summary: {
      instanceId: inst.id,
      type: 'qbittorrent',
      name: inst.name,
      protocol: 'torrent',
      reachable: s.reachable,
      error: s.error,
      dlSpeed: s.dlSpeed,
      upSpeed: s.upSpeed,
      dlLimit: s.dlLimit,
      upLimit: s.upLimit,
      altSpeed: s.altSpeed,
      paused: false,
      counts: countItems(items),
      left: items.reduce((a, i) => a + (i.progress < 1 ? i.left : 0), 0),
      diskFree: typeof sync.server.free_space_on_disk === 'number' ? sync.server.free_space_on_disk : undefined,
      warnings: [],
      history: s.history,
      capabilities: QBIT_CAPS,
    },
    items,
  };
}

const form = (up: Upstream, inst: Instance, path: string, fields: Record<string, string> = {}) => up.form(inst, `/api/v2/${path}`, fields);

/** qBittorrent 5 renamed pause/resume to stop/start. */
async function startStop(up: Upstream, inst: Instance, modern: 'stop' | 'start', hashes: string) {
  try {
    await form(up, inst, `torrents/${modern}`, { hashes });
  } catch (e) {
    if (e instanceof UpstreamError && e.status === 404) await form(up, inst, `torrents/${modern === 'stop' ? 'pause' : 'resume'}`, { hashes });
    else throw e;
  }
}

export async function qbitGlobal(up: Upstream, inst: Instance, g: DlGlobalInput, altNow: boolean): Promise<void> {
  if (g.action === 'pause') return startStop(up, inst, 'stop', 'all');
  if (g.action === 'resume') return startStop(up, inst, 'start', 'all');
  if (g.action === 'alt') {
    if (g.on === undefined || g.on !== altNow) await form(up, inst, 'transfer/toggleSpeedLimitsMode');
    return;
  }
  if (g.action === 'limit') {
    await form(up, inst, 'transfer/setDownloadLimit', { limit: String(Math.max(0, Math.round(g.dlLimit ?? 0))) });
    return;
  }
  throw Object.assign(new Error('qBittorrent has no timed pause'), { statusCode: 400 });
}

export async function qbitItemAction(up: Upstream, inst: Instance, a: DlActionInput): Promise<void> {
  const hashes = a.ids.join('|');
  switch (a.action) {
    case 'pause':
      return startStop(up, inst, 'stop', hashes);
    case 'resume':
      return startStop(up, inst, 'start', hashes);
    case 'delete':
      await form(up, inst, 'torrents/delete', { hashes, deleteFiles: a.deleteFiles ? 'true' : 'false' });
      return;
    case 'recheck':
      await form(up, inst, 'torrents/recheck', { hashes });
      return;
    case 'reannounce':
      await form(up, inst, 'torrents/reannounce', { hashes });
      return;
    case 'priority':
      if (a.priority === 'top' || a.priority === 'bottom') {
        await form(up, inst, `torrents/${a.priority}Prio`, { hashes });
        return;
      }
  }
  throw Object.assign(new Error(`qBittorrent cannot ${a.action}${a.priority ? ` ${a.priority}` : ''}`), { statusCode: 400 });
}

/** Add by URL/magnet or .torrent file (base64) through the normalised endpoint. */
export async function qbitAdd(up: Upstream, inst: Instance, a: DlAddInput): Promise<void> {
  const fd = new FormData();
  if (a.url) fd.append('urls', a.url);
  if (a.file) fd.append('torrents', new Blob([Buffer.from(a.file.data, 'base64')], { type: 'application/x-bittorrent' }), a.file.name);
  if (a.category) fd.append('category', a.category);
  if (a.paused) {
    fd.append('paused', 'true');
    fd.append('stopped', 'true');
  }
  const r = await up.text(inst, '/api/v2/torrents/add', { method: 'POST', body: fd, timeoutMs: 30_000 });
  if (r.trim() === 'Fails.') throw new UpstreamError('qBittorrent rejected the torrent', 400);
}

// ------------------------------------------------------------------ RSS

interface RawArticle {
  id?: string;
  title?: string;
  date?: string;
  link?: string;
  torrentURL?: string;
  isRead?: boolean;
}

/**
 * /api/v2/rss/items?withData=true returns a tree: folders are plain objects, feeds are objects with
 * a `url`. qBittorrent joins item paths with a backslash ("Folder\Feed").
 */
export function parseRssItems(tree: unknown, prefix: string[] = []): RssFeed[] {
  if (!tree || typeof tree !== 'object') return [];
  const out: RssFeed[] = [];
  for (const [name, v] of Object.entries(tree as Record<string, unknown>)) {
    if (!v || typeof v !== 'object') continue;
    const o = v as Record<string, unknown>;
    if (typeof o.url === 'string') {
      const articles = (Array.isArray(o.articles) ? (o.articles as RawArticle[]) : []).map((a, i) => ({
        id: String(a.id ?? i),
        title: a.title ?? '(untitled)',
        date: a.date,
        link: a.link,
        torrentURL: a.torrentURL,
        isRead: Boolean(a.isRead),
      }));
      out.push({
        path: [...prefix, name].join('\\'),
        name: typeof o.title === 'string' && o.title ? o.title : name,
        url: o.url,
        uid: typeof o.uid === 'string' ? o.uid : undefined,
        lastBuildDate: typeof o.lastBuildDate === 'string' ? o.lastBuildDate : undefined,
        isLoading: Boolean(o.isLoading),
        hasError: Boolean(o.hasError),
        articles,
        unread: articles.filter((a) => !a.isRead).length,
      });
    } else out.push(...parseRssItems(o, [...prefix, name]));
  }
  return out;
}

export function parseRssRules(rules: unknown): RssRule[] {
  if (!rules || typeof rules !== 'object') return [];
  return Object.entries(rules as Record<string, Record<string, unknown>>).map(([name, r]) => {
    const tp = (r.torrentParams ?? {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    return {
      name,
      enabled: Boolean(r.enabled),
      mustContain: str(r.mustContain),
      mustNotContain: str(r.mustNotContain),
      useRegex: Boolean(r.useRegex),
      episodeFilter: str(r.episodeFilter),
      affectedFeeds: Array.isArray(r.affectedFeeds) ? r.affectedFeeds.map(String) : [],
      // qBittorrent ≥ 4.6 nests the category in torrentParams; older versions use assignedCategory.
      category: str(tp.category) || str(r.assignedCategory),
      lastMatch: str(r.lastMatch),
      raw: r,
    };
  });
}
