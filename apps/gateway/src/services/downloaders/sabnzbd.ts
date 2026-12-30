/**
 * SABnzbd API (https://sabnzbd.org/wiki/configuration/4.3/api): GET /api?mode=…&output=json&apikey=…
 * The API key is added by Upstream as a query parameter. Written against SABnzbd 3.x/4.x; older
 * releases return numeric priorities and plain-string warnings, both handled below.
 */
import type { DlHistoryItem, DlItem, DlPriority, DlState } from '@controlarr/shared';
import type { Instance } from '../../store';
import { UpstreamError, type Upstream, type UpstreamInit } from '../../upstream';
import { MB, badRequest, clockToSeconds, every, num, spreadSpeed, type Driver, type Snapshot } from './common';

interface SabError {
  status?: boolean;
  error?: string;
}

export interface SabSlot {
  nzo_id: string;
  filename?: string;
  status?: string;
  mb?: string | number;
  mbleft?: string | number;
  percentage?: string | number;
  cat?: string;
  priority?: string | number;
  timeleft?: string;
  labels?: string[];
}

export interface SabQueue {
  status?: string;
  paused?: boolean;
  pause_int?: string;
  kbpersec?: string | number;
  speedlimit?: string | number;
  speedlimit_abs?: string | number;
  mbleft?: string | number;
  diskspace1?: string | number;
  have_warnings?: string | number;
  slots?: SabSlot[];
}

export interface SabHistorySlot {
  nzo_id: string;
  name?: string;
  status?: string;
  fail_message?: string;
  bytes?: number | string;
  category?: string;
  completed?: number;
  storage?: string;
  action_line?: string;
}

async function sab<T>(up: Upstream, inst: Instance, params: Record<string, string>, init?: UpstreamInit): Promise<T> {
  const qs = new URLSearchParams({ ...params, output: 'json' });
  const r = await up.json<T & SabError>(inst, `/api?${qs}`, init);
  if (r && typeof r === 'object' && r.status === false && r.error) {
    const key = /api key/i.test(r.error);
    throw new UpstreamError(`SABnzbd: ${r.error}`, key ? 401 : 502, key ? 'Copy the API key from Config → General → Security.' : undefined);
  }
  return r;
}

const PRIORITY_NUM: Record<string, number> = { force: 2, high: 1, normal: 0, low: -1 };

export function sabPriority(p: unknown): DlPriority | undefined {
  const s = String(p ?? '').toLowerCase();
  if (s === 'force' || s === '2') return 'force';
  if (s === 'high' || s === '1') return 'high';
  if (s === 'normal' || s === '0') return 'normal';
  if (s === 'low' || s === '-1') return 'low';
  return undefined;
}

function slotState(status: string): DlState {
  switch (status.toLowerCase()) {
    case 'downloading':
      return 'downloading';
    case 'paused':
      return 'paused';
    case 'checking':
    case 'quickcheck':
      return 'checking';
    case 'queued':
    case 'fetching':
    case 'grabbing':
    case 'propagating':
      return 'queued';
    default:
      return 'unknown';
  }
}

/** Queue → normalised items. Global speed is given to the single downloading item. */
export function parseSabQueue(q: SabQueue | undefined): { items: DlItem[]; speed: number } {
  const speed = num(q?.kbpersec) * 1024;
  const items: DlItem[] = (q?.slots ?? []).map((s) => {
    const size = num(s.mb) * MB;
    const left = num(s.mbleft) * MB;
    const status = s.status ?? 'Unknown';
    // Labels flag problems SABnzbd found in the NZB: DUPLICATE, ENCRYPTED, TOO LARGE, INCOMPLETE, …
    const labels = (s.labels ?? []).filter(Boolean);
    return {
      id: s.nzo_id,
      name: s.filename ?? s.nzo_id,
      state: slotState(status),
      stateLabel: status,
      progress: size > 0 ? Math.min(1, Math.max(0, (size - left) / size)) : num(s.percentage) / 100,
      size,
      left,
      dlSpeed: 0,
      upSpeed: 0,
      eta: status.toLowerCase() === 'downloading' ? clockToSeconds(s.timeleft) : -1,
      category: s.cat && s.cat !== '*' ? s.cat : undefined,
      priority: sabPriority(s.priority),
      error: labels.length ? labels.join(' · ') : undefined,
    };
  });
  spreadSpeed(items, speed);
  return { items, speed };
}

const FINAL = new Set(['completed', 'failed']);

export function parseSabHistory(slots: SabHistorySlot[] | undefined): DlHistoryItem[] {
  return (slots ?? []).map((h) => {
    const st = (h.status ?? '').toLowerCase();
    return {
      id: h.nzo_id,
      name: h.name ?? h.nzo_id,
      status: st === 'completed' ? 'completed' : st === 'failed' ? 'failed' : 'processing',
      reason: st === 'failed' ? h.fail_message || 'Failed (no reason given)' : st === 'completed' ? undefined : h.action_line || h.status,
      size: num(h.bytes),
      category: h.category && h.category !== '*' ? h.category : undefined,
      completedAt: h.completed ? h.completed * 1000 : undefined,
      path: h.storage || undefined,
    };
  });
}

/** History entries still being verified / repaired / unpacked are shown as queue items. */
export function sabProcessingItems(slots: SabHistorySlot[] | undefined): DlItem[] {
  return (slots ?? [])
    .filter((h) => !FINAL.has((h.status ?? '').toLowerCase()))
    .map((h) => ({
      id: h.nzo_id,
      name: h.name ?? h.nzo_id,
      state: 'processing' as const,
      stateLabel: h.status ?? 'Processing',
      progress: 1,
      size: num(h.bytes),
      left: 0,
      dlSpeed: 0,
      upSpeed: 0,
      eta: -1,
      category: h.category && h.category !== '*' ? h.category : undefined,
      stage: h.action_line || h.status,
    }));
}

/** Warnings are objects in SABnzbd 3+ ({text,type,time}) and strings in older releases. */
export function parseSabWarnings(w: unknown): string[] {
  const list = Array.isArray(w) ? w : [];
  return list
    .map((x) => (typeof x === 'string' ? x : x && typeof x === 'object' ? String((x as { text?: string }).text ?? '') : ''))
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(-8)
    .reverse();
}

/** speedlimit is a percentage of the configured line speed; speedlimit_abs is bytes/s. */
export function sabLimit(q: SabQueue | undefined): number {
  const pct = num(q?.speedlimit, 100);
  const abs = num(q?.speedlimit_abs);
  return pct > 0 && pct < 100 && abs > 0 ? abs : 0;
}

/** pause_int is "minutes:seconds" left of a timed pause, or "0". */
export function sabPausedUntil(q: SabQueue | undefined, now = Date.now()): number | undefined {
  const s = q?.pause_int;
  if (!s || s === '0') return undefined;
  const secs = clockToSeconds(s);
  return secs > 0 ? now + secs * 1000 : undefined;
}

export const sabnzbd: Driver = {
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
    const [queue, history, warnings, stats, version] = await Promise.all([
      sab<{ queue: SabQueue }>(up, inst, { mode: 'queue', start: '0', limit: '200' }, { timeoutMs: 8000 }),
      sab<{ history: { slots?: SabHistorySlot[] } }>(up, inst, { mode: 'history', start: '0', limit: '20' }, { timeoutMs: 8000 }).catch(() => undefined),
      every(`sab-warn:${inst.id}`, 30_000, () => sab<{ warnings?: unknown }>(up, inst, { mode: 'warnings' })).catch(() => undefined),
      every(`sab-stats:${inst.id}`, 60_000, () => sab<{ day?: number; week?: number; month?: number; total?: number }>(up, inst, { mode: 'server_stats' })).catch(() => undefined),
      every(`sab-ver:${inst.id}`, 3_600_000, () => sab<{ version?: string }>(up, inst, { mode: 'version' })).catch(() => undefined),
    ]);
    const q = queue?.queue;
    const { items, speed } = parseSabQueue(q);
    const hist = history?.history?.slots;
    return {
      summary: {
        version: version?.version,
        dlSpeed: speed,
        upSpeed: 0,
        dlLimit: sabLimit(q),
        upLimit: 0,
        altSpeed: false,
        paused: Boolean(q?.paused) || (q?.status ?? '').toLowerCase() === 'paused',
        pausedUntil: sabPausedUntil(q),
        left: num(q?.mbleft) * MB,
        // diskspace1 is in GB (SABnzbd uses 1024³).
        diskFree: q?.diskspace1 !== undefined && q.diskspace1 !== '' ? num(q.diskspace1) * 1024 ** 3 : undefined,
        warnings: parseSabWarnings(warnings?.warnings),
        stats: stats ? { day: stats.day, week: stats.week, month: stats.month, total: stats.total } : undefined,
      },
      items: [...items, ...sabProcessingItems(hist)],
      recent: parseSabHistory(hist),
    };
  },

  async history(up, inst, limit) {
    const r = await sab<{ history: { slots?: SabHistorySlot[] } }>(up, inst, { mode: 'history', start: '0', limit: String(limit) });
    return parseSabHistory(r?.history?.slots);
  },

  async action(up, inst, a) {
    const ids = a.ids;
    switch (a.action) {
      case 'pause':
      case 'resume':
        for (const id of ids) await sab(up, inst, { mode: 'queue', name: a.action, value: id });
        return;
      case 'delete':
        await sab(up, inst, { mode: 'queue', name: 'delete', value: ids.join(','), del_files: a.deleteFiles ? '1' : '0' });
        return;
      case 'priority': {
        const p = a.priority ? PRIORITY_NUM[a.priority] : undefined;
        if (p === undefined) throw badRequest('SABnzbd priorities: force, high, normal, low');
        for (const id of ids) await sab(up, inst, { mode: 'queue', name: 'priority', value: id, value2: String(p) });
        return;
      }
      case 'retry':
        for (const id of ids) await sab(up, inst, { mode: 'retry', value: id });
        return;
      case 'deleteHistory':
        await sab(up, inst, { mode: 'history', name: 'delete', value: ids.join(','), del_files: a.deleteFiles ? '1' : '0' });
        return;
    }
    throw badRequest(`SABnzbd cannot ${a.action}`);
  },

  async global(up, inst, g) {
    if (g.action === 'pause') await sab(up, inst, { mode: 'pause' });
    else if (g.action === 'resume') await sab(up, inst, { mode: 'resume' });
    else if (g.action === 'pauseFor') await sab(up, inst, { mode: 'config', name: 'set_pause', value: String(Math.max(1, Math.round(g.minutes ?? 30))) });
    else if (g.action === 'limit') {
      // A plain number below 101 is read as a percentage of the line speed, so absolute limits need a K suffix.
      // "0" removes the limit. (Assumption from the SABnzbd API docs; absolute limits may need a line speed set.)
      const b = Math.max(0, Math.round(g.dlLimit ?? 0));
      await sab(up, inst, { mode: 'config', name: 'speedlimit', value: b > 0 ? `${Math.max(1, Math.round(b / 1024))}K` : '0' });
    } else throw badRequest('SABnzbd has no alternative speed mode');
  },

  async add(up, inst, a) {
    const extra: Record<string, string> = {};
    if (a.category) extra.cat = a.category;
    if (a.paused) extra.priority = '-2';
    let r: { status?: boolean; nzo_ids?: string[] };
    if (a.file) {
      const fd = new FormData();
      fd.append('name', new Blob([Buffer.from(a.file.data, 'base64')], { type: 'application/x-nzb' }), a.file.name);
      const qs = new URLSearchParams({ mode: 'addfile', output: 'json', ...extra });
      r = await up.json(inst, `/api?${qs}`, { method: 'POST', body: fd, timeoutMs: 60_000 });
    } else if (a.url) {
      r = await sab(up, inst, { mode: 'addurl', name: a.url, ...extra }, { timeoutMs: 30_000 });
    } else throw badRequest('Give a URL or an .nzb file');
    if (r?.status === false) throw new UpstreamError('SABnzbd rejected the NZB', 400);
  },

  async categories(up, inst) {
    const r = await sab<{ categories?: string[] }>(up, inst, { mode: 'get_cats' });
    return (r?.categories ?? []).filter((c) => c && c !== '*');
  },

  async test(up, inst) {
    if (!inst.apiKey) return { ok: false, message: 'API key is required', hint: 'Config → General → Security → API Key' };
    const v = await sab<{ version?: string }>(up, inst, { mode: 'version' });
    // mode=version works without a key; the queue call proves the key is right.
    const q = await sab<{ queue?: SabQueue }>(up, inst, { mode: 'queue', limit: '1' });
    if (!q?.queue) return { ok: false, message: 'Unexpected answer from SABnzbd', hint: 'Check the URL (and URL base, e.g. /sabnzbd).' };
    return { ok: true, message: `Connected to SABnzbd${q.queue.paused ? ' · queue paused' : ''}`, version: v?.version };
  },

  ping: (up, inst) => sab(up, inst, { mode: 'queue', limit: '1' }, { timeoutMs: 8000 }),
};
