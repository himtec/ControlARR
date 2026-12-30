/**
 * NZBGet JSON-RPC (POST /jsonrpc, basic auth added by Upstream). Written against NZBGet 21+
 * (nzbgetcom fork). editqueue uses the 3-argument form introduced in v18 (Command, Param, IDs);
 * very old releases used (Command, Offset, Text, IDs) and are not supported.
 */
import type { DlHistoryItem, DlItem, DlPriority, DlState } from '@controlarr/shared';
import type { Instance } from '../../store';
import { UpstreamError, type Upstream } from '../../upstream';
import { MB, badRequest, every, num, spreadSpeed, titleCase, type Driver, type Snapshot } from './common';

export interface NzbGroup {
  NZBID: number;
  NZBName?: string;
  NZBNicename?: string;
  Kind?: string;
  Category?: string;
  Status?: string;
  FileSizeLo?: number;
  FileSizeHi?: number;
  FileSizeMB?: number;
  RemainingSizeLo?: number;
  RemainingSizeHi?: number;
  RemainingSizeMB?: number;
  PausedSizeMB?: number;
  MaxPriority?: number;
  PostInfoText?: string;
  PostStageProgress?: number;
  Health?: number;
  CriticalHealth?: number;
  Parameters?: Array<{ Name: string; Value: string }>;
}

export interface NzbStatus {
  DownloadRate?: number;
  DownloadRateLo?: number;
  DownloadRateHi?: number;
  DownloadLimit?: number;
  DownloadPaused?: boolean;
  Download2Paused?: boolean;
  RemainingSizeLo?: number;
  RemainingSizeHi?: number;
  RemainingSizeMB?: number;
  FreeDiskSpaceLo?: number;
  FreeDiskSpaceHi?: number;
  FreeDiskSpaceMB?: number;
  ResumeTime?: number;
  ServerStandBy?: boolean;
}

export interface NzbHistory {
  NZBID: number;
  Name?: string;
  NZBName?: string;
  Kind?: string;
  Status?: string;
  Category?: string;
  FileSizeLo?: number;
  FileSizeHi?: number;
  FileSizeMB?: number;
  HistoryTime?: number;
  DestDir?: string;
}

let rpcId = 1;
async function rpc<T>(up: Upstream, inst: Instance, method: string, params: unknown[] = [], timeoutMs = 10_000): Promise<T> {
  const r = await up.json<{ result?: T; error?: { name?: string; message?: string; code?: number } | null }>(inst, '/jsonrpc', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version: '1.1', method, params, id: rpcId++ }),
    timeoutMs,
  });
  if (r?.error) throw new UpstreamError(`NZBGet: ${r.error.message ?? r.error.name ?? 'error'}`, 502);
  return r?.result as T;
}

/** NZBGet splits 64-bit sizes into Lo/Hi 32-bit halves; fall back to the MB field. */
export function big(lo: number | undefined, hi: number | undefined, mb?: number): number {
  if (lo !== undefined || hi !== undefined) return (hi ?? 0) * 2 ** 32 + ((lo ?? 0) >>> 0);
  return (mb ?? 0) * MB;
}

const POST_STATES = new Set(['PP_QUEUED', 'LOADING_PARS', 'VERIFYING_SOURCES', 'REPAIRING', 'VERIFYING_REPAIRED', 'RENAMING', 'UNPACKING', 'MOVING', 'EXECUTING_SCRIPT']);

const STATUS_LABEL: Record<string, string> = {
  PP_QUEUED: 'Waiting for post-processing',
  LOADING_PARS: 'Loading par files',
  VERIFYING_SOURCES: 'Verifying',
  VERIFYING_REPAIRED: 'Verifying repaired files',
  EXECUTING_SCRIPT: 'Running script',
  FETCHING: 'Fetching NZB',
  PP_FINISHED: 'Finished',
};

function groupState(status: string): DlState {
  if (status === 'DOWNLOADING') return 'downloading';
  if (status === 'PAUSED') return 'paused';
  if (status === 'QUEUED' || status === 'FETCHING') return 'queued';
  if (POST_STATES.has(status)) return 'processing';
  if (status === 'PP_FINISHED') return 'completed';
  return 'unknown';
}

export function nzbPriority(p: number | undefined): DlPriority | undefined {
  if (p === undefined) return undefined;
  if (p >= 900) return 'force';
  if (p >= 50) return 'high';
  if (p < 0) return 'low';
  return 'normal';
}

const PRIORITY_NUM: Record<string, number> = { force: 900, high: 50, normal: 0, low: -50 };

export function parseNzbGroups(groups: NzbGroup[] | undefined, rate: number): DlItem[] {
  const items: DlItem[] = (groups ?? []).map((g) => {
    const status = g.Status ?? 'UNKNOWN';
    const size = big(g.FileSizeLo, g.FileSizeHi, g.FileSizeMB);
    const left = big(g.RemainingSizeLo, g.RemainingSizeHi, g.RemainingSizeMB);
    const state = groupState(status);
    const health = g.Health !== undefined ? g.Health / 1000 : undefined;
    const critical = g.CriticalHealth !== undefined && g.Health !== undefined && g.Health < g.CriticalHealth;
    // Sonarr/Radarr store their own id in the "drone" post-processing parameter and use it as downloadId.
    const drone = g.Parameters?.find((p) => p.Name === 'drone')?.Value;
    const stage =
      state === 'processing'
        ? `${g.PostInfoText || STATUS_LABEL[status] || titleCase(status)}${g.PostStageProgress ? ` ${Math.round(g.PostStageProgress / 10)}%` : ''}`
        : undefined;
    return {
      id: String(g.NZBID),
      altIds: drone ? [drone.toLowerCase()] : undefined,
      name: g.NZBNicename || g.NZBName || `NZB ${g.NZBID}`,
      state: critical && state !== 'processing' ? 'error' : state,
      stateLabel: STATUS_LABEL[status] ?? titleCase(status),
      progress: state === 'processing' || state === 'completed' ? 1 : size > 0 ? Math.min(1, Math.max(0, (size - left) / size)) : 0,
      size,
      left: state === 'processing' ? 0 : left,
      dlSpeed: 0,
      upSpeed: 0,
      eta: -1,
      category: g.Category || undefined,
      priority: nzbPriority(g.MaxPriority),
      health,
      error: critical ? `Health ${(health! * 100).toFixed(1)}% is below critical — too many missing articles to repair` : undefined,
      stage,
    };
  });
  spreadSpeed(items, rate);
  return items;
}

const FAILURE_REASON: Record<string, string> = {
  PAR: 'Repair failed — not enough recovery blocks',
  UNPACK: 'Unpack failed (damaged archive or wrong password)',
  HEALTH: 'Too many missing articles (health check failed)',
  MOVE: 'Moving the files failed (disk full or permissions?)',
  SCAN: 'NZB scan failed',
  BAD: 'Bad or corrupted NZB',
  FETCH: 'Could not fetch the NZB from its URL',
  DISKSPACE: 'Not enough disk space',
  SCRIPT: 'Post-processing script failed',
};

const DELETED_REASON: Record<string, string> = {
  MANUAL: 'Deleted by hand',
  DUPE: 'Duplicate',
  HEALTH: 'Deleted: health too low',
  COPY: 'Duplicate (copy)',
  GOOD: 'Deleted: a good copy exists',
  BAD: 'Deleted: marked bad',
  SCAN: 'Deleted: NZB scan failed',
};

export function parseNzbHistory(list: NzbHistory[] | undefined): DlHistoryItem[] {
  return (list ?? [])
    .filter((h) => h.Kind !== 'DUP')
    .map((h) => {
      const [kind, detail = ''] = (h.Status ?? '').toUpperCase().split('/');
      const base = {
        id: String(h.NZBID),
        name: h.Name || h.NZBName || `NZB ${h.NZBID}`,
        size: big(h.FileSizeLo, h.FileSizeHi, h.FileSizeMB),
        category: h.Category || undefined,
        completedAt: h.HistoryTime ? h.HistoryTime * 1000 : undefined,
        path: h.DestDir || undefined,
      };
      if (kind === 'SUCCESS') return { ...base, status: 'completed' as const };
      if (kind === 'WARNING') return { ...base, status: 'completed' as const, reason: `Warning: ${FAILURE_REASON[detail] ?? titleCase(detail)}` };
      if (kind === 'DELETED') return { ...base, status: 'deleted' as const, reason: DELETED_REASON[detail] ?? titleCase(detail || 'deleted') };
      if (kind === 'FAILURE') return { ...base, status: 'failed' as const, reason: FAILURE_REASON[detail] ?? titleCase(detail || 'failed') };
      return { ...base, status: 'processing' as const, reason: h.Status };
    });
}

/** Free disk under 2 GB stops downloads; NZBGet log warnings/errors from the last day. */
export function nzbWarnings(st: NzbStatus | undefined, log: Array<{ Kind?: string; Time?: number; Text?: string }> | undefined, now = Date.now()): string[] {
  const out: string[] = [];
  const free = st ? big(st.FreeDiskSpaceLo, st.FreeDiskSpaceHi, st.FreeDiskSpaceMB) : 0;
  if (st && (st.FreeDiskSpaceLo !== undefined || st.FreeDiskSpaceMB !== undefined) && free < 2 * 1024 ** 3) out.push(`Download disk almost full: ${(free / 1024 ** 3).toFixed(1)} GB free`);
  for (const l of [...(log ?? [])].reverse()) {
    if ((l.Kind === 'WARNING' || l.Kind === 'ERROR') && l.Text && (!l.Time || now - l.Time * 1000 < 86_400_000)) out.push(l.Text);
    if (out.length >= 8) break;
  }
  return out;
}

export function nzbRate(st: NzbStatus | undefined): number {
  if (!st) return 0;
  if (st.DownloadRateLo !== undefined || st.DownloadRateHi !== undefined) return big(st.DownloadRateLo, st.DownloadRateHi);
  return num(st.DownloadRate);
}

const edit = (up: Upstream, inst: Instance, cmd: string, ids: string[], param = '') =>
  rpc<boolean>(up, inst, 'editqueue', [cmd, param, ids.map(Number).filter(Number.isFinite)]).then((ok) => {
    if (ok === false) throw new UpstreamError(`NZBGet refused ${cmd}`, 502);
  });

export const nzbget: Driver = {
  capabilities: {
    altSpeed: false,
    speedLimit: true,
    priorities: ['force', 'high', 'normal', 'low'],
    addFile: true,
    addUrl: true,
    history: true,
    recheck: false,
    reannounce: false,
    pauseFor: true,
    categories: true,
  },

  async snapshot(up, inst): Promise<Snapshot> {
    const [st, groups, hist, log, version] = await Promise.all([
      rpc<NzbStatus>(up, inst, 'status', [], 8000),
      rpc<NzbGroup[]>(up, inst, 'listgroups', [0], 8000),
      rpc<NzbHistory[]>(up, inst, 'history', [false], 8000).catch(() => undefined),
      every(`nzb-log:${inst.id}`, 30_000, () => rpc<Array<{ Kind?: string; Time?: number; Text?: string }>>(up, inst, 'log', [0, 50])).catch(() => undefined),
      every(`nzb-ver:${inst.id}`, 3_600_000, () => rpc<string>(up, inst, 'version')).catch(() => undefined),
    ]);
    const rate = nzbRate(st);
    return {
      summary: {
        version,
        dlSpeed: rate,
        upSpeed: 0,
        dlLimit: num(st?.DownloadLimit),
        upLimit: 0,
        altSpeed: false,
        paused: Boolean(st?.DownloadPaused || st?.Download2Paused),
        pausedUntil: st?.ResumeTime ? st.ResumeTime * 1000 : undefined,
        left: big(st?.RemainingSizeLo, st?.RemainingSizeHi, st?.RemainingSizeMB),
        diskFree: st && (st.FreeDiskSpaceLo !== undefined || st.FreeDiskSpaceMB !== undefined) ? big(st.FreeDiskSpaceLo, st.FreeDiskSpaceHi, st.FreeDiskSpaceMB) : undefined,
        warnings: nzbWarnings(st, log),
      },
      items: parseNzbGroups(groups, rate),
      recent: parseNzbHistory(hist?.slice(0, 30)),
    };
  },

  async history(up, inst, limit) {
    const h = await rpc<NzbHistory[]>(up, inst, 'history', [false]);
    return parseNzbHistory(h).slice(0, limit);
  },

  async action(up, inst, a) {
    switch (a.action) {
      case 'pause':
        return edit(up, inst, 'GroupPause', a.ids);
      case 'resume':
        return edit(up, inst, 'GroupResume', a.ids);
      case 'delete':
        // GroupDelete moves the item to history as "deleted"; NZBGet cleans up partial files itself.
        return edit(up, inst, 'GroupDelete', a.ids);
      case 'priority': {
        const p = a.priority ? PRIORITY_NUM[a.priority] : undefined;
        if (p === undefined) throw badRequest('NZBGet priorities: force, high, normal, low');
        return edit(up, inst, 'GroupSetPriority', a.ids, String(p));
      }
      case 'retry':
        return edit(up, inst, 'HistoryRedownload', a.ids);
      case 'deleteHistory':
        return edit(up, inst, 'HistoryDelete', a.ids);
    }
    throw badRequest(`NZBGet cannot ${a.action}`);
  },

  async global(up, inst, g) {
    if (g.action === 'pause') await rpc(up, inst, 'pausedownload');
    else if (g.action === 'resume') await rpc(up, inst, 'resumedownload');
    else if (g.action === 'pauseFor') {
      await rpc(up, inst, 'pausedownload');
      await rpc(up, inst, 'scheduleresume', [Math.max(60, Math.round((g.minutes ?? 30) * 60))]);
    } else if (g.action === 'limit') await rpc(up, inst, 'rate', [Math.round(Math.max(0, g.dlLimit ?? 0) / 1024)]);
    else throw badRequest('NZBGet has no alternative speed mode');
  },

  async add(up, inst, a) {
    let name = '';
    let content = '';
    if (a.file) {
      name = a.file.name;
      content = a.file.data;
    } else if (a.url) content = a.url;
    else throw badRequest('Give a URL or an .nzb file');
    // append(NZBFilename, Content, Category, Priority, AddToTop, AddPaused, DupeKey, DupeScore, DupeMode, PPParameters) — v16+
    const id = await rpc<number>(up, inst, 'append', [name, content, a.category ?? '', 0, false, Boolean(a.paused), '', 0, 'SCORE', []], 60_000);
    if (!(num(id) > 0)) throw new UpstreamError('NZBGet rejected the NZB', 400);
  },

  async categories(up, inst) {
    const cfg = await every(`nzb-cfg:${inst.id}`, 300_000, () => rpc<Array<{ Name: string; Value: string }>>(up, inst, 'config'));
    return (cfg ?? []).filter((o) => /^Category\d+\.Name$/i.test(o.Name) && o.Value).map((o) => o.Value);
  },

  async test(up, inst) {
    const version = await rpc<string>(up, inst, 'version');
    const st = await rpc<NzbStatus>(up, inst, 'status');
    return { ok: true, message: `Connected to NZBGet${st?.DownloadPaused ? ' · downloads paused' : ''}`, version };
  },

  ping: (up, inst) => rpc(up, inst, 'version', [], 8000),
};
