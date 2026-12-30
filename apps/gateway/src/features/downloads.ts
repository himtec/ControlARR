/**
 * Every download client behind one normalised API.
 *   GET  /api/downloads/clients            per-client summary (speeds, counts, sparkline) — qBittorrent included
 *   GET  /api/downloads/:id/items          summary + normalised items
 *   GET  /api/downloads/:id/history        Usenet history (completed / failed with reason)
 *   GET  /api/downloads/:id/categories
 *   POST /api/downloads/:id/action         pause / resume / delete / priority / recheck / reannounce / retry / deleteHistory
 *   POST /api/downloads/:id/global         pause all / resume all / pause for N min / alt speed / speed limit
 *   POST /api/downloads/:id/add            URL, magnet or .nzb/.torrent file
 *   GET  /api/qbit/:id/rss, POST /api/qbit/:id/rss/refresh, POST /api/qbit/:id/rss/rule
 * A background job polls SABnzbd/NZBGet/Transmission/Deluge for the speed graph and finished-download alerts.
 */
import { z } from 'zod';
import {
  INSTANCE_META,
  isDownloader,
  protocolOf,
  type DlClientState,
  type DlClientSummary,
  type DownloaderType,
  type RssState,
  type TestResult,
} from '@controlarr/shared';
import type { Instance } from '../store';
import { UpstreamError, type Upstream } from '../upstream';
import { registerAdapter, registerDemoSeed, registerFeature, registerJob, type FeatureDeps } from './registry';
import { DRIVERS, detectDone, newTracker, type DoneTracker, type Snapshot } from '../services/downloaders';
import { bust, countItems } from '../services/downloaders/common';
import { parseRssItems, parseRssRules, qbitAdd, qbitClientSummary, qbitGlobal, qbitItemAction } from '../services/downloaders/qbit';

const HISTORY_MS = 15 * 60 * 1000;

const fmtBytes = (n: number) => {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
};

type DriverType = keyof typeof DRIVERS;
const isDriverType = (t: string): t is DriverType => t in DRIVERS;

interface Entry {
  key: string;
  lastOk: number;
  lastError?: string;
  hint?: string;
  snap?: Snapshot;
  history: Array<[number, number, number]>;
  inflight?: Promise<Snapshot>;
  tracker: DoneTracker;
  stale: boolean;
}

/** Polls the non-qBittorrent clients and keeps their last state, speed history and completion tracker. */
export class DownloadsService {
  private entries = new Map<string, Entry>();

  constructor(
    private up: Upstream,
    private staleMs: number,
    private notify?: FeatureDeps['notifier'],
  ) {}

  private entry(inst: Instance): Entry {
    const key = `${inst.type}|${inst.baseUrl}`;
    let e = this.entries.get(inst.id);
    // A changed URL is a different server: start over (no bogus "finished" alerts).
    if (!e || e.key !== key) {
      e = { key, lastOk: 0, history: [], tracker: newTracker(), stale: true };
      this.entries.set(inst.id, e);
    }
    return e;
  }

  prune(liveIds: Set<string>) {
    for (const id of this.entries.keys()) if (!liveIds.has(id)) this.entries.delete(id);
  }

  invalidate(id: string) {
    const e = this.entries.get(id);
    if (e) e.stale = true;
    bust(id);
  }

  /**
   * One poll. Raises finished/failed events (when a notifier is set) whoever triggered the poll:
   * the background job or a page asking for fresh data — otherwise a transition could be lost.
   */
  poll(inst: Instance): Promise<Snapshot> {
    if (!isDriverType(inst.type)) return Promise.reject(new Error('Not a supported download client'));
    const e = this.entry(inst);
    if (e.inflight) return e.inflight;
    const driver = DRIVERS[inst.type];
    const p = (async () => {
      try {
        const snap = await driver.snapshot(this.up, inst);
        const now = Date.now();
        e.snap = snap;
        e.lastOk = now;
        e.lastError = undefined;
        e.hint = undefined;
        e.stale = false;
        e.history.push([now, snap.summary.dlSpeed, snap.summary.upSpeed]);
        while (e.history.length && e.history[0][0] < now - HISTORY_MS) e.history.shift();
        const done = detectDone(e.tracker, snap);
        if (this.notify) {
          for (const f of done.finished)
            await this.notify.emit({
              kind: 'torrent_done',
              severity: 'ok',
              title: `Finished: ${f.name}`,
              detail: `${fmtBytes(f.size)}${f.category ? ` · ${f.category}` : ''} · ${inst.name}`,
              instanceId: inst.id,
            });
          for (const f of done.failed)
            await this.notify.emit({
              kind: 'media_failed',
              severity: 'warn',
              title: `Download failed: ${f.name}`,
              detail: `${f.reason ?? 'No reason given'} · ${inst.name}`,
              instanceId: inst.id,
            });
        }
        return snap;
      } catch (err) {
        e.lastError = (err as Error).message;
        e.hint = err instanceof UpstreamError ? err.hint : undefined;
        throw err;
      } finally {
        e.inflight = undefined;
      }
    })();
    e.inflight = p;
    return p;
  }

  /** Cached state when fresh, otherwise a live poll. Never throws: errors end up in the summary. */
  async state(inst: Instance): Promise<DlClientState> {
    const e = this.entry(inst);
    if (e.stale || Date.now() - e.lastOk > this.staleMs) await this.poll(inst).catch(() => undefined);
    return this.build(inst);
  }

  build(inst: Instance): DlClientState {
    const type = inst.type as DriverType;
    const e = this.entry(inst);
    const fresh = Boolean(e.snap) && !e.lastError;
    const s = e.snap?.summary;
    const items = fresh ? (e.snap?.items ?? []) : [];
    const summary: DlClientSummary = {
      instanceId: inst.id,
      type,
      name: inst.name,
      protocol: protocolOf(type),
      reachable: fresh,
      error: fresh ? undefined : (e.lastError ?? 'No data yet'),
      hint: fresh ? undefined : e.hint,
      version: s?.version,
      dlSpeed: fresh ? (s?.dlSpeed ?? 0) : 0,
      upSpeed: fresh ? (s?.upSpeed ?? 0) : 0,
      dlLimit: s?.dlLimit ?? 0,
      upLimit: s?.upLimit ?? 0,
      altSpeed: Boolean(s?.altSpeed),
      paused: Boolean(s?.paused),
      pausedUntil: s?.pausedUntil,
      counts: countItems(items),
      left: s?.left ?? items.reduce((a, i) => a + i.left, 0),
      diskFree: s?.diskFree,
      warnings: s?.warnings ?? [],
      stats: s?.stats,
      history: e.history.slice(-300),
      capabilities: DRIVERS[type].capabilities,
    };
    const recentFailed = fresh ? e.snap?.recent?.filter((h) => h.status === 'failed').slice(0, 20) : undefined;
    return { summary, items, ...(recentFailed?.length ? { recentFailed } : {}) };
  }
}

// ------------------------------------------------------------------ adapters (Settings → Test, reachability)

function withHint(type: DownloaderType, fn: (up: Upstream, inst: Instance) => Promise<TestResult>) {
  return async (up: Upstream, inst: Instance): Promise<TestResult> => {
    try {
      return await fn(up, inst);
    } catch (err) {
      if (err instanceof UpstreamError && (err.status === 401 || err.status === 403) && !err.hint) throw new UpstreamError(err.message, err.status, INSTANCE_META[type].help);
      if (err instanceof UpstreamError && err.status === 409 && type === 'transmission')
        throw new UpstreamError('Transmission session handshake failed', 409, 'Check the URL (http://IP:9091) and the RPC whitelist / host whitelist.');
      throw err;
    }
  };
}

for (const type of Object.keys(DRIVERS) as DriverType[]) {
  const d = DRIVERS[type];
  registerAdapter(type, { test: withHint(type, d.test), ping: d.ping });
}

// ------------------------------------------------------------------ routes

const idsSchema = z.array(z.string().trim().min(1).max(200)).min(1).max(500);
const prioritySchema = z.enum(['force', 'high', 'normal', 'low', 'top', 'bottom']);
const actionSchema = z.object({
  action: z.enum(['pause', 'resume', 'delete', 'priority', 'recheck', 'reannounce', 'retry', 'deleteHistory']),
  ids: idsSchema,
  deleteFiles: z.boolean().optional(),
  priority: prioritySchema.optional(),
});
const globalSchema = z.object({
  action: z.enum(['pause', 'resume', 'pauseFor', 'alt', 'limit']),
  minutes: z.number().int().min(1).max(1440).optional(),
  on: z.boolean().optional(),
  dlLimit: z.number().min(0).max(1e11).optional(),
});
const addSchema = z
  .object({
    url: z
      .string()
      .trim()
      .max(8000)
      .regex(/^(magnet:\?|https?:\/\/)/i, 'Use a magnet link or an http(s) URL')
      .optional(),
    file: z.object({ name: z.string().trim().min(1).max(255), data: z.string().min(1).max(20_000_000) }).optional(),
    category: z.string().trim().max(100).optional(),
    paused: z.boolean().optional(),
  })
  .refine((v) => Boolean(v.url) !== Boolean(v.file), 'Give either a URL or a file');

const bad = (msg: string, statusCode = 400) => Object.assign(new Error(msg), { statusCode });

registerFeature((deps) => {
  const { app, store, up, monitor, config, need } = deps;
  const staleMs = Math.max(2000, config.pollFastMs * 2);
  const svc = new DownloadsService(up, staleMs, deps.notifier);
  services.set(app, svc);

  const downloader = (id: string): Instance => {
    const inst = need(id);
    if (!isDownloader(inst.type)) throw bad('Not a download client');
    if (!inst.enabled) throw bad(`${inst.name} is disabled`, 409);
    return inst;
  };

  const qbitState = async (inst: Instance): Promise<DlClientState> => {
    const sync = monitor.syncFor(inst);
    if (Date.now() - sync.lastOk > config.pollFastMs * 2) await sync.poll(up, inst).catch(() => undefined);
    return qbitClientSummary(inst, sync, config.pollSlowMs * 2);
  };

  const stateOf = (inst: Instance): Promise<DlClientState> => (inst.type === 'qbittorrent' ? qbitState(inst) : svc.state(inst));

  app.get('/api/downloads/clients', async () => {
    const list = store.list().filter((i) => i.enabled && isDownloader(i.type));
    const states = await Promise.all(list.map((i) => stateOf(i)));
    return states.map((s) => s.summary);
  });

  app.get<{ Params: { id: string } }>('/api/downloads/:id/items', async (req) => stateOf(downloader(req.params.id)));

  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>('/api/downloads/:id/history', async (req) => {
    const inst = downloader(req.params.id);
    const limit = Math.min(Math.max(Number(req.query.limit ?? 60) || 60, 1), 300);
    const d = isDriverType(inst.type) ? DRIVERS[inst.type] : undefined;
    if (!d?.history) throw bad(`${inst.name} keeps no download history`);
    return d.history(up, inst, limit);
  });

  app.get<{ Params: { id: string } }>('/api/downloads/:id/categories', async (req) => {
    const inst = downloader(req.params.id);
    if (inst.type === 'qbittorrent') return Object.keys((await up.json<Record<string, unknown>>(inst, '/api/v2/torrents/categories')) ?? {});
    const d = isDriverType(inst.type) ? DRIVERS[inst.type] : undefined;
    return d?.categories ? d.categories(up, inst) : [];
  });

  app.post<{ Params: { id: string } }>('/api/downloads/:id/action', async (req) => {
    const inst = downloader(req.params.id);
    const a = actionSchema.parse(req.body);
    if (a.action === 'priority' && !a.priority) throw bad('priority is required');
    if (inst.type === 'qbittorrent') await qbitItemAction(up, inst, a);
    else if (isDriverType(inst.type)) await DRIVERS[inst.type].action(up, inst, a);
    svc.invalidate(inst.id);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/downloads/:id/global', async (req) => {
    const inst = downloader(req.params.id);
    const g = globalSchema.parse(req.body);
    if (inst.type === 'qbittorrent') {
      if (g.action === 'alt' && g.on !== undefined) await monitor.syncFor(inst).poll(up, inst).catch(() => undefined);
      await qbitGlobal(up, inst, g, Boolean(monitor.syncFor(inst).server.use_alt_speed_limits));
      await monitor.syncFor(inst).poll(up, inst).catch(() => undefined);
    } else if (isDriverType(inst.type)) {
      const caps = DRIVERS[inst.type].capabilities;
      if (g.action === 'alt' && !caps.altSpeed) throw bad(`${inst.name} has no alternative speed mode`);
      if (g.action === 'pauseFor' && !caps.pauseFor) throw bad(`${inst.name} cannot pause for a set time`);
      await DRIVERS[inst.type].global(up, inst, g);
      svc.invalidate(inst.id);
    }
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/downloads/:id/add', async (req, reply) => {
    const inst = downloader(req.params.id);
    const a = addSchema.parse(req.body);
    const usenet = protocolOf(inst.type as DownloaderType) === 'usenet';
    if (usenet && a.url?.toLowerCase().startsWith('magnet:')) throw bad('Magnet links are for torrent clients, not Usenet');
    if (inst.type === 'qbittorrent') await qbitAdd(up, inst, a);
    else if (isDriverType(inst.type)) await DRIVERS[inst.type].add(up, inst, a);
    svc.invalidate(inst.id);
    return reply.code(201).send({ ok: true });
  });

  // ---------------- qBittorrent RSS ----------------
  const qbit = (id: string) => {
    const inst = need(id);
    if (inst.type !== 'qbittorrent') throw bad('Not a qBittorrent instance');
    return inst;
  };

  app.get<{ Params: { id: string } }>('/api/qbit/:id/rss', async (req): Promise<RssState> => {
    const inst = qbit(req.params.id);
    const [items, rules] = await Promise.all([up.json<unknown>(inst, '/api/v2/rss/items?withData=true'), up.json<unknown>(inst, '/api/v2/rss/rules')]);
    return { feeds: parseRssItems(items), rules: parseRssRules(rules) };
  });

  app.post<{ Params: { id: string } }>('/api/qbit/:id/rss/refresh', async (req) => {
    const inst = qbit(req.params.id);
    const { itemPath } = z.object({ itemPath: z.string().max(500) }).parse(req.body);
    await up.form(inst, '/api/v2/rss/refreshItem', { itemPath });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/qbit/:id/rss/rule', async (req) => {
    const inst = qbit(req.params.id);
    const { name, enabled } = z.object({ name: z.string().min(1).max(300), enabled: z.boolean() }).parse(req.body);
    const rules = parseRssRules(await up.json<unknown>(inst, '/api/v2/rss/rules'));
    const rule = rules.find((r) => r.name === name);
    if (!rule) throw bad('No such RSS rule', 404);
    await up.form(inst, '/api/v2/rss/setRule', { ruleName: name, ruleDef: JSON.stringify({ ...rule.raw, enabled }) });
    return { ok: true };
  });
});

/** The service per Fastify app (tests reach it here). */
export const services = new WeakMap<object, DownloadsService>();

// ------------------------------------------------------------------ background polling

registerJob((deps) => {
  const svc = services.get(deps.app);
  if (!svc) return () => {};
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const list = deps.store.list().filter((i) => i.enabled && isDriverType(i.type));
      svc.prune(new Set(list.map((i) => i.id)));
      await Promise.all(list.map((i) => svc.poll(i).catch(() => undefined)));
    } finally {
      running = false;
    }
  };
  const t = setInterval(() => void tick(), Math.max(2000, deps.config.pollFastMs));
  void tick();
  return () => clearInterval(t);
});

// ------------------------------------------------------------------ demo instances (apps/mock/src/features/downloads.ts)

registerDemoSeed((store, host) => {
  store.create({ type: 'sabnzbd', name: 'SABnzbd', baseUrl: `http://${host}:21080`, apiKey: 'demo-sab' });
  store.create({ type: 'nzbget', name: 'NZBGet', baseUrl: `http://${host}:21067`, username: 'nzbget', password: 'demo' });
  store.create({ type: 'transmission', name: 'Transmission', baseUrl: `http://${host}:21091`, username: 'admin', password: 'demo' });
  store.create({ type: 'deluge', name: 'Deluge', baseUrl: `http://${host}:21012`, password: 'demo' });
});

