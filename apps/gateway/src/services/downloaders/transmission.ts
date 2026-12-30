/**
 * Transmission RPC (POST /transmission/rpc). The 409 X-Transmission-Session-Id handshake and basic
 * auth are handled by Upstream. Uses the classic (pre-JSON-RPC-2.0) request format, which
 * Transmission 2.x–4.x all accept.
 */
import type { DlItem, DlPriority, DlState } from '@controlarr/shared';
import type { Instance } from '../../store';
import { UpstreamError, type Upstream } from '../../upstream';
import { badRequest, every, num, type Driver, type Snapshot } from './common';

export interface TrTorrent {
  id?: number;
  hashString: string;
  name?: string;
  status?: number;
  percentDone?: number;
  totalSize?: number;
  sizeWhenDone?: number;
  leftUntilDone?: number;
  rateDownload?: number;
  rateUpload?: number;
  eta?: number;
  uploadRatio?: number;
  error?: number;
  errorString?: string;
  addedDate?: number;
  labels?: string[];
  peersSendingToUs?: number;
  peersGettingFromUs?: number;
  peersConnected?: number;
  bandwidthPriority?: number;
  metadataPercentComplete?: number;
}

export interface TrSession {
  version?: string;
  'alt-speed-enabled'?: boolean;
  'speed-limit-down'?: number;
  'speed-limit-down-enabled'?: boolean;
  'speed-limit-up'?: number;
  'speed-limit-up-enabled'?: boolean;
  'download-dir'?: string;
  units?: { 'speed-bytes'?: number };
}

export const TR_FIELDS = [
  'id',
  'hashString',
  'name',
  'status',
  'percentDone',
  'totalSize',
  'sizeWhenDone',
  'leftUntilDone',
  'rateDownload',
  'rateUpload',
  'eta',
  'uploadRatio',
  'error',
  'errorString',
  'addedDate',
  'labels',
  'peersSendingToUs',
  'peersGettingFromUs',
  'peersConnected',
  'bandwidthPriority',
  'metadataPercentComplete',
];

/** Accept base URLs with or without /transmission or /transmission/rpc. */
function rpcInst(inst: Instance): Instance {
  return { ...inst, baseUrl: inst.baseUrl.replace(/\/transmission(\/rpc|\/web)?\/*$/, '') };
}

async function trpc<T>(up: Upstream, inst: Instance, method: string, args: Record<string, unknown> = {}, timeoutMs = 10_000): Promise<T> {
  const r = await up.json<{ result?: string; arguments?: T }>(rpcInst(inst), '/transmission/rpc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, arguments: args }),
    timeoutMs,
  });
  if (r?.result !== 'success') throw new UpstreamError(`Transmission: ${r?.result ?? 'no answer'}`, 502);
  return (r.arguments ?? {}) as T;
}

export function trState(t: TrTorrent): { state: DlState; label: string } {
  const done = (t.percentDone ?? 0) >= 1;
  if (t.error === 2 || t.error === 3) return { state: 'error', label: t.error === 3 ? 'Local error' : 'Tracker error' };
  switch (t.status) {
    case 0:
      return { state: 'paused', label: done ? 'Completed · Stopped' : 'Stopped' };
    case 1:
      return { state: 'checking', label: 'Queued for check' };
    case 2:
      return { state: 'checking', label: 'Checking' };
    case 3:
      return { state: 'queued', label: 'Queued' };
    case 4:
      if ((t.metadataPercentComplete ?? 1) < 1) return { state: 'stalled', label: 'Metadata' };
      if (!t.rateDownload && !t.peersSendingToUs) return { state: 'stalled', label: 'Stalled' };
      return { state: 'downloading', label: 'Downloading' };
    case 5:
      return { state: 'queued', label: 'Queued to seed' };
    case 6:
      return { state: 'seeding', label: t.rateUpload ? 'Seeding' : 'Seeding (idle)' };
  }
  return { state: 'unknown', label: 'Unknown' };
}

const trPriority = (p?: number): DlPriority | undefined => (p === 1 ? 'high' : p === -1 ? 'low' : p === 0 ? 'normal' : undefined);

export function parseTrTorrents(list: TrTorrent[] | undefined): DlItem[] {
  return (list ?? []).map((t) => {
    const { state, label } = trState(t);
    return {
      id: t.hashString.toLowerCase(),
      name: t.name ?? t.hashString,
      state,
      stateLabel: label,
      progress: Math.max(0, Math.min(1, t.percentDone ?? 0)),
      size: num(t.sizeWhenDone) || num(t.totalSize),
      left: num(t.leftUntilDone),
      dlSpeed: num(t.rateDownload),
      upSpeed: num(t.rateUpload),
      eta: num(t.eta, -1) >= 0 ? num(t.eta) : -1,
      category: t.labels?.[0] || undefined,
      priority: trPriority(t.bandwidthPriority),
      ratio: t.uploadRatio !== undefined && t.uploadRatio >= 0 ? t.uploadRatio : undefined,
      seeds: t.peersSendingToUs,
      peers: t.peersConnected,
      addedAt: t.addedDate ? t.addedDate * 1000 : undefined,
      error: t.error && t.errorString ? t.errorString : undefined,
    };
  });
}

/** Speed limits are in kB/s; Transmission's speed unit is 1000 bytes unless `units` says otherwise. */
export function trLimits(s: TrSession | undefined): { dl: number; up: number; unit: number } {
  const unit = num(s?.units?.['speed-bytes'], 1000) || 1000;
  return {
    dl: s?.['speed-limit-down-enabled'] ? num(s['speed-limit-down']) * unit : 0,
    up: s?.['speed-limit-up-enabled'] ? num(s['speed-limit-up']) * unit : 0,
    unit,
  };
}

const ids = (list: string[]) => ({ ids: list });

export const transmission: Driver = {
  capabilities: {
    altSpeed: true,
    speedLimit: true,
    priorities: ['high', 'normal', 'low', 'top', 'bottom'],
    addFile: true,
    addUrl: true,
    history: false,
    recheck: true,
    reannounce: true,
    pauseFor: false,
    categories: false,
  },

  async snapshot(up, inst): Promise<Snapshot> {
    const [tg, session, stats] = await Promise.all([
      trpc<{ torrents?: TrTorrent[] }>(up, inst, 'torrent-get', { fields: TR_FIELDS }, 8000),
      every(`tr-session:${inst.id}`, 10_000, () => trpc<TrSession>(up, inst, 'session-get')),
      trpc<{ downloadSpeed?: number; uploadSpeed?: number }>(up, inst, 'session-stats', {}, 8000).catch(() => undefined),
    ]);
    const items = parseTrTorrents(tg.torrents);
    const dir = session?.['download-dir'];
    const free = dir
      ? await every(`tr-free:${inst.id}`, 60_000, () => trpc<{ 'size-bytes'?: number }>(up, inst, 'free-space', { path: dir })).catch(() => undefined)
      : undefined;
    const lim = trLimits(session);
    return {
      summary: {
        version: session?.version,
        dlSpeed: stats?.downloadSpeed ?? items.reduce((a, i) => a + i.dlSpeed, 0),
        upSpeed: stats?.uploadSpeed ?? items.reduce((a, i) => a + i.upSpeed, 0),
        dlLimit: lim.dl,
        upLimit: lim.up,
        altSpeed: Boolean(session?.['alt-speed-enabled']),
        paused: false,
        left: items.reduce((a, i) => a + i.left, 0),
        diskFree: free?.['size-bytes'] !== undefined && free['size-bytes'] >= 0 ? free['size-bytes'] : undefined,
        warnings: [],
      },
      items,
    };
  },

  async action(up, inst, a) {
    switch (a.action) {
      case 'pause':
        await trpc(up, inst, 'torrent-stop', ids(a.ids));
        return;
      case 'resume':
        await trpc(up, inst, 'torrent-start', ids(a.ids));
        return;
      case 'delete':
        await trpc(up, inst, 'torrent-remove', { ...ids(a.ids), 'delete-local-data': Boolean(a.deleteFiles) });
        return;
      case 'recheck':
        await trpc(up, inst, 'torrent-verify', ids(a.ids));
        return;
      case 'reannounce':
        await trpc(up, inst, 'torrent-reannounce', ids(a.ids));
        return;
      case 'priority':
        if (a.priority === 'top') await trpc(up, inst, 'queue-move-top', ids(a.ids));
        else if (a.priority === 'bottom') await trpc(up, inst, 'queue-move-bottom', ids(a.ids));
        else if (a.priority === 'high' || a.priority === 'normal' || a.priority === 'low')
          await trpc(up, inst, 'torrent-set', { ...ids(a.ids), bandwidthPriority: a.priority === 'high' ? 1 : a.priority === 'low' ? -1 : 0 });
        else throw badRequest('Transmission priorities: high, normal, low, top, bottom');
        return;
    }
    throw badRequest(`Transmission cannot ${a.action}`);
  },

  async global(up, inst, g) {
    // torrent-stop / torrent-start without ids apply to every torrent.
    if (g.action === 'pause') await trpc(up, inst, 'torrent-stop');
    else if (g.action === 'resume') await trpc(up, inst, 'torrent-start');
    else if (g.action === 'alt') {
      let on = g.on;
      if (on === undefined) on = !(await trpc<TrSession>(up, inst, 'session-get'))['alt-speed-enabled'];
      await trpc(up, inst, 'session-set', { 'alt-speed-enabled': on });
    } else if (g.action === 'limit') {
      const unit = trLimits(await trpc<TrSession>(up, inst, 'session-get')).unit;
      const kb = Math.round(Math.max(0, g.dlLimit ?? 0) / unit);
      await trpc(up, inst, 'session-set', kb > 0 ? { 'speed-limit-down': kb, 'speed-limit-down-enabled': true } : { 'speed-limit-down-enabled': false });
    } else throw badRequest('Transmission has no timed pause');
  },

  async add(up, inst, a) {
    const args: Record<string, unknown> = { paused: Boolean(a.paused) };
    if (a.file) args.metainfo = a.file.data;
    else if (a.url) args.filename = a.url;
    else throw badRequest('Give a magnet link, a URL or a .torrent file');
    // `labels` on torrent-add needs Transmission 4.0+; older versions ignore it.
    if (a.category) args.labels = [a.category];
    const r = await trpc<{ 'torrent-added'?: unknown; 'torrent-duplicate'?: unknown }>(up, inst, 'torrent-add', args, 30_000);
    if (r['torrent-duplicate'] && !r['torrent-added']) throw Object.assign(new Error('Transmission already has this torrent'), { statusCode: 409 });
  },

  async test(up, inst) {
    const s = await trpc<TrSession>(up, inst, 'session-get');
    return { ok: true, message: `Connected to Transmission${s['alt-speed-enabled'] ? ' · alternative speed on' : ''}`, version: s.version };
  },

  ping: (up, inst) => trpc(up, inst, 'session-stats', {}, 8000),
};
