/**
 * Deluge Web UI JSON-RPC (POST /json). Upstream logs in with auth.login and keeps the cookie.
 * The Web UI must also be connected to a daemon (web.connect); we connect to the first host when it
 * is not. Deluge 2.x has pause_torrents/resume_torrents (lists); 1.3 only pause_torrent(list).
 */
import type { DlItem, DlState } from '@controlarr/shared';
import type { Instance } from '../../store';
import { UpstreamError, type Upstream } from '../../upstream';
import { badRequest, every, num, type Driver, type Snapshot } from './common';

export interface DeTorrent {
  name?: string;
  state?: string;
  progress?: number;
  total_wanted?: number;
  total_size?: number;
  total_done?: number;
  download_payload_rate?: number;
  upload_payload_rate?: number;
  eta?: number;
  ratio?: number;
  num_seeds?: number;
  num_peers?: number;
  time_added?: number;
  label?: string;
  message?: string;
  tracker_status?: string;
}

export interface DeStats {
  download_rate?: number;
  upload_rate?: number;
  max_download?: number;
  max_upload?: number;
  free_space?: number;
}

export interface DeUi {
  connected?: boolean;
  torrents?: Record<string, DeTorrent> | null;
  stats?: DeStats;
}

export const DE_KEYS = [
  'name',
  'state',
  'progress',
  'total_wanted',
  'total_size',
  'total_done',
  'download_payload_rate',
  'upload_payload_rate',
  'eta',
  'ratio',
  'num_seeds',
  'num_peers',
  'time_added',
  'label',
  'message',
  'tracker_status',
];

let rpcId = 1;

export async function deluge<T>(up: Upstream, inst: Instance, method: string, params: unknown[] = [], retried = false, timeoutMs = 10_000): Promise<T> {
  const r = await up.json<{ result?: T; error?: { message?: string; code?: number } | null }>(inst, '/json', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ method, params, id: rpcId++ }),
    timeoutMs,
  });
  if (r?.error) {
    // Code 1 = "Not authenticated": the session cookie expired. Log in again once.
    if (r.error.code === 1 && !retried) {
      up.reset(inst.id);
      return deluge<T>(up, inst, method, params, true, timeoutMs);
    }
    if (r.error.code === 1) throw new UpstreamError('Deluge login failed', 401, 'Check the Deluge Web UI password.');
    throw new UpstreamError(`Deluge: ${r.error.message ?? 'error'}`, 502);
  }
  return r?.result as T;
}

/** Connect the Web UI to its first daemon when it is not connected (common after a restart). */
async function ensureConnected(up: Upstream, inst: Instance): Promise<void> {
  if (await deluge<boolean>(up, inst, 'web.connected')) return;
  const hosts = await deluge<Array<[string, string, number, ...unknown[]]>>(up, inst, 'web.get_hosts');
  if (!hosts?.length) throw new UpstreamError('Deluge Web UI has no daemon configured', 502, 'Open the Deluge Web UI → Connection Manager and add the daemon.');
  await deluge(up, inst, 'web.connect', [hosts[0][0]]);
}

export function deState(t: DeTorrent): { state: DlState; label: string } {
  const st = t.state ?? 'Unknown';
  switch (st) {
    case 'Downloading':
      if (!t.download_payload_rate && !t.num_seeds) return { state: 'stalled', label: 'Stalled' };
      return { state: 'downloading', label: 'Downloading' };
    case 'Seeding':
      return { state: 'seeding', label: t.upload_payload_rate ? 'Seeding' : 'Seeding (idle)' };
    case 'Paused':
      return { state: 'paused', label: (t.progress ?? 0) >= 100 ? 'Completed · Paused' : 'Paused' };
    case 'Checking':
      return { state: 'checking', label: 'Checking' };
    case 'Queued':
      return { state: 'queued', label: 'Queued' };
    case 'Moving':
    case 'Allocating':
      return { state: 'checking', label: st };
    case 'Error':
      return { state: 'error', label: 'Error' };
  }
  return { state: 'unknown', label: st };
}

export function parseDeTorrents(torrents: Record<string, DeTorrent> | null | undefined): DlItem[] {
  return Object.entries(torrents ?? {}).map(([hash, t]) => {
    const { state, label } = deState(t);
    const size = num(t.total_wanted) || num(t.total_size);
    const msg = t.message && t.message !== 'OK' ? t.message : undefined;
    return {
      id: hash.toLowerCase(),
      name: t.name ?? hash,
      state,
      stateLabel: label,
      progress: Math.max(0, Math.min(1, num(t.progress) / 100)),
      size,
      left: Math.max(0, size - num(t.total_done)),
      dlSpeed: num(t.download_payload_rate),
      upSpeed: num(t.upload_payload_rate),
      // Deluge reports 0 when there is no estimate.
      eta: num(t.eta) > 0 ? num(t.eta) : -1,
      category: t.label || undefined,
      ratio: t.ratio !== undefined && t.ratio >= 0 ? t.ratio : undefined,
      seeds: t.num_seeds,
      peers: t.num_peers,
      addedAt: t.time_added ? Math.round(t.time_added * 1000) : undefined,
      error: msg ?? (state === 'error' ? t.tracker_status : undefined),
    };
  });
}

/** Deluge speeds are KiB/s with -1 = unlimited. */
export const deLimit = (kib: number | undefined) => (kib !== undefined && kib > 0 ? kib * 1024 : 0);

async function updateUi(up: Upstream, inst: Instance, keys: string[]): Promise<DeUi> {
  let ui = await deluge<DeUi>(up, inst, 'web.update_ui', [keys, {}], false, 8000);
  if (ui && ui.connected === false) {
    await ensureConnected(up, inst);
    ui = await deluge<DeUi>(up, inst, 'web.update_ui', [keys, {}], false, 8000);
  }
  return ui ?? {};
}

/** Try the Deluge 2 list method, fall back to the 1.3 name. */
async function listCall(up: Upstream, inst: Instance, v2: string, v1: string, ids: string[]) {
  try {
    await deluge(up, inst, v2, [ids]);
  } catch (e) {
    if (e instanceof UpstreamError && e.status === 401) throw e;
    await deluge(up, inst, v1, [ids]);
  }
}

export const delugeDriver: Driver = {
  capabilities: {
    altSpeed: false,
    speedLimit: true,
    priorities: ['top', 'bottom'],
    addFile: true,
    addUrl: true,
    history: false,
    recheck: true,
    reannounce: true,
    pauseFor: false,
    categories: false,
  },

  async snapshot(up, inst): Promise<Snapshot> {
    const ui = await updateUi(up, inst, DE_KEYS);
    const items = parseDeTorrents(ui.torrents);
    const version = await every(`de-ver:${inst.id}`, 3_600_000, () => deluge<string>(up, inst, 'daemon.info')).catch(() => undefined);
    const s = ui.stats ?? {};
    return {
      summary: {
        version: typeof version === 'string' ? version : undefined,
        dlSpeed: num(s.download_rate),
        upSpeed: num(s.upload_rate),
        dlLimit: deLimit(s.max_download),
        upLimit: deLimit(s.max_upload),
        altSpeed: false,
        paused: false,
        left: items.reduce((a, i) => a + i.left, 0),
        diskFree: s.free_space !== undefined && s.free_space >= 0 ? s.free_space : undefined,
        warnings: [],
      },
      items,
    };
  },

  async action(up, inst, a) {
    switch (a.action) {
      case 'pause':
        return listCall(up, inst, 'core.pause_torrents', 'core.pause_torrent', a.ids);
      case 'resume':
        return listCall(up, inst, 'core.resume_torrents', 'core.resume_torrent', a.ids);
      case 'delete':
        for (const id of a.ids) await deluge(up, inst, 'core.remove_torrent', [id, Boolean(a.deleteFiles)]);
        return;
      case 'recheck':
        await deluge(up, inst, 'core.force_recheck', [a.ids]);
        return;
      case 'reannounce':
        await deluge(up, inst, 'core.force_reannounce', [a.ids]);
        return;
      case 'priority':
        if (a.priority === 'top') await deluge(up, inst, 'core.queue_top', [a.ids]);
        else if (a.priority === 'bottom') await deluge(up, inst, 'core.queue_bottom', [a.ids]);
        else throw badRequest('Deluge can move items to the top or bottom of the queue');
        return;
    }
    throw badRequest(`Deluge cannot ${a.action}`);
  },

  async global(up, inst, g) {
    if (g.action === 'pause' || g.action === 'resume') {
      const ui = await updateUi(up, inst, ['name']);
      const ids = Object.keys(ui.torrents ?? {});
      if (ids.length) await delugeDriver.action(up, inst, { action: g.action, ids });
    } else if (g.action === 'limit') {
      const b = Math.max(0, g.dlLimit ?? 0);
      await deluge(up, inst, 'core.set_config', [{ max_download_speed: b > 0 ? Math.max(1, Math.round(b / 1024)) : -1 }]);
    } else throw badRequest(g.action === 'alt' ? 'Deluge has no alternative speed mode (use the Scheduler plugin)' : 'Deluge has no timed pause');
  },

  async add(up, inst, a) {
    const options = { add_paused: Boolean(a.paused) };
    if (a.file) await deluge(up, inst, 'core.add_torrent_file', [a.file.name, a.file.data, options], false, 30_000);
    else if (a.url?.startsWith('magnet:')) await deluge(up, inst, 'core.add_torrent_magnet', [a.url, options], false, 30_000);
    else if (a.url) await deluge(up, inst, 'core.add_torrent_url', [a.url, options], false, 30_000);
    else throw badRequest('Give a magnet link, a URL or a .torrent file');
  },

  async test(up, inst) {
    up.reset(inst.id);
    await ensureConnected(up, inst);
    const version = await deluge<string>(up, inst, 'daemon.info').catch(() => undefined);
    return { ok: true, message: 'Connected to Deluge (daemon online)', version: typeof version === 'string' ? version : undefined };
  },

  ping: (up, inst) => deluge(up, inst, 'web.connected', [], false, 8000),
};
