/**
 * Feature module: server and network adapters.
 * Jackett · Autobrr · Pi-hole v6 / AdGuard Home · Uptime Kuma · Glances · Portainer · TrueNAS.
 *
 * Everything goes through normalising endpoints under /api/infra/… . The generic passthrough
 * (/api/i/<id>/…) is closed for the types whose raw API returns secrets (Jackett download links
 * carry its API key, Autobrr returns IRC/download-client passwords, Portainer returns container
 * and stack env, Pi-hole/AdGuard/TrueNAS expose full config).
 */
import { z } from 'zod';
import type { DnsSummary, GlancesHost, InstanceType, KumaSummary, PortainerSummary, TruenasSummary } from '@controlarr/shared';
import type { Instance, Store } from '../store';
import { UpstreamError } from '../upstream';
import { registerAdapter, registerDemoSeed, registerFeature, registerJob, type FeatureDeps } from './registry';
import { jackettGrab, jackettIndexers, jackettSearch, recall } from '../services/infra/jackett';
import { autobrrSetFilter, autobrrSummary, autobrrVersion } from '../services/infra/autobrr';
import { dnsRead, dnsSetBlocking } from '../services/infra/dns';
import { kumaSummary, step, type MonitorTrack } from '../services/infra/kuma';
import { glancesRead, glancesTest } from '../services/infra/glances';
import { DEFAULT_PROTECTED, portainerAction, portainerSummary, portainerVersion } from '../services/infra/portainer';
import { restPrefix, truenasInfo, truenasSummary } from '../services/infra/truenas';

const O = { timeoutMs: 8000 };

// ---------------------------------------------------------------- adapters (Settings → Test, reachability pings)

registerAdapter('jackett', {
  test: async (up, inst) => {
    if (!inst.apiKey) return { ok: false, message: 'API key is required', hint: 'Copy it from the top of the Jackett dashboard.' };
    const list = await jackettIndexers(up, inst);
    return { ok: true, message: `Connected to Jackett · ${list.length} indexer${list.length === 1 ? '' : 's'} configured` };
  },
  ping: (up, inst) => up.text(inst, '/api/v2.0/indexers/all/results/torznab/api?t=caps', O),
});

registerAdapter('autobrr', {
  test: async (up, inst) => {
    if (!inst.apiKey) return { ok: false, message: 'API key is required', hint: 'Autobrr → Settings → API keys.' };
    const version = await autobrrVersion(up, inst);
    const filters = await up.json<unknown[]>(inst, '/api/filters', O);
    return { ok: true, message: `Connected to Autobrr · ${Array.isArray(filters) ? filters.length : 0} filters`, version };
  },
  ping: (up, inst) => up.json(inst, '/api/config', O),
});

registerAdapter('pihole', {
  test: async (up, inst) => {
    up.reset(inst.id);
    const r = await dnsRead(up, inst);
    if (r.error) return { ok: false, message: r.error, hint: r.hint };
    return { ok: true, message: `Connected to Pi-hole · blocking ${r.blocking ? 'on' : r.blocking === false ? 'off' : 'unknown'}`, version: r.version };
  },
  ping: (up, inst) => up.json(inst, '/api/dns/blocking', O),
});

registerAdapter('adguard', {
  test: async (up, inst) => {
    const r = await dnsRead(up, inst);
    if (r.error) return { ok: false, message: r.error, hint: r.hint };
    return { ok: true, message: `Connected to AdGuard Home · protection ${r.blocking ? 'on' : r.blocking === false ? 'off' : 'unknown'}`, version: r.version };
  },
  ping: (up, inst) => up.json(inst, '/control/status', O),
});

registerAdapter('uptimekuma', {
  test: async (up, inst) => {
    if (!inst.apiKey) return { ok: false, message: 'API key is required', hint: 'Uptime Kuma → Settings → API Keys → Add.' };
    const r = await kumaSummary(up, inst);
    if (r.error) return { ok: false, message: r.error, hint: r.hint };
    return { ok: true, message: `Connected to Uptime Kuma · ${r.monitors.length} monitors` };
  },
  ping: (up, inst) => up.text(inst, '/metrics', O),
});

registerAdapter('glances', {
  test: async (up, inst) => {
    const r = await glancesTest(up, inst);
    return { ok: true, message: `Connected to Glances${r.host ? ` on ${r.host}` : ''} (REST API v${r.api})` };
  },
  ping: (up, inst) => glancesTest(up, inst),
});

registerAdapter('portainer', {
  test: async (up, inst) => {
    if (!inst.apiKey) return { ok: false, message: 'Access token is required', hint: 'Portainer → My account → Access tokens → Add.' };
    const version = await portainerVersion(up, inst);
    const eps = await up.json<unknown[]>(inst, '/api/endpoints', O);
    const n = Array.isArray(eps) ? eps.length : 0;
    return { ok: true, message: `Connected to Portainer · ${n} environment${n === 1 ? '' : 's'}`, version };
  },
  ping: (up, inst) => up.json(inst, '/api/endpoints', O),
});

registerAdapter('truenas', {
  test: async (up, inst) => {
    if (!inst.apiKey) return { ok: false, message: 'API key is required', hint: 'TrueNAS → user menu → API Keys → Add.' };
    const info = await truenasInfo(up, inst);
    return {
      ok: true,
      message: `Connected to TrueNAS${info.hostname ? ` (${info.hostname})` : ''} · REST API (deprecated in newer TrueNAS)`,
      version: info.version,
    };
  },
  ping: (up, inst) => up.json(inst, `${restPrefix(inst)}/system/info`, O),
});

// ---------------------------------------------------------------- helpers

/** Types whose raw API leaks secrets through the generic passthrough. */
export const PASSTHROUGH_BLOCKED: InstanceType[] = ['jackett', 'autobrr', 'portainer', 'pihole', 'adguard', 'truenas'];

const enabledOf = (store: Store, ...types: InstanceType[]) => store.list().filter((i) => i.enabled && types.includes(i.type));

const protectedKey = (iid: string) => `infra.portainer.protected.${iid}`;
export const protectedNamesOf = (store: Store, iid: string) => store.kvGet<string[]>(protectedKey(iid), DEFAULT_PROTECTED);

function needType(deps: FeatureDeps, id: string, ...types: InstanceType[]): Instance {
  const inst = deps.need(id);
  if (!types.includes(inst.type)) throw Object.assign(new Error(`That service is not ${types.join(' or ')}`), { statusCode: 400 });
  if (!inst.enabled) throw Object.assign(new Error(`${inst.name} is disabled`), { statusCode: 409 });
  return inst;
}

/** Short memo so several widgets polling at once don't hammer the services. */
function memo<T>(ms: number, fn: () => Promise<T>): { get: () => Promise<T>; clear: () => void } {
  let at = 0;
  let p: Promise<T> | undefined;
  return {
    get: () => {
      if (!p || Date.now() - at > ms) {
        at = Date.now();
        p = fn().catch((e) => {
          p = undefined;
          throw e;
        });
      }
      return p;
    },
    clear: () => (p = undefined),
  };
}

// ---------------------------------------------------------------- routes

const idParam = z.object({ id: z.string().min(1).max(40) });

registerFeature((deps) => {
  const { app, store, up } = deps;

  // Close the generic passthrough for secret-bearing types (hooks also apply to routes registered earlier).
  app.addHook('onRequest', async (req, reply) => {
    const m = /^\/api\/i\/([^/?]+)\//.exec(req.url);
    if (!m) return;
    const inst = store.get(decodeURIComponent(m[1]));
    if (inst && PASSTHROUGH_BLOCKED.includes(inst.type))
      return reply.code(403).send({ error: `Direct access to ${inst.name} is disabled`, hint: 'ControlARR reads this service through /api/infra so its secrets never reach the browser.' });
  });

  const dns = memo<DnsSummary[]>(3000, () => Promise.all(enabledOf(store, 'pihole', 'adguard').map((i) => dnsRead(up, i))));
  const kuma = memo<KumaSummary[]>(5000, () => Promise.all(enabledOf(store, 'uptimekuma').map((i) => kumaSummary(up, i))));
  const glances = memo<GlancesHost[]>(5000, () => Promise.all(enabledOf(store, 'glances').map((i) => glancesRead(up, i))));
  const truenas = memo<TruenasSummary[]>(10_000, () => Promise.all(enabledOf(store, 'truenas').map((i) => truenasSummary(up, i))));
  const portainer = memo<PortainerSummary[]>(4000, () => Promise.all(enabledOf(store, 'portainer').map((i) => portainerSummary(up, i, protectedNamesOf(store, i.id)))));

  // ---- DNS blocking (Pi-hole v6, AdGuard Home)
  app.get('/api/infra/dns', async () => dns.get());

  app.post('/api/infra/dns/:id/blocking', async (req) => {
    const { id } = idParam.parse(req.params);
    const inst = needType(deps, id, 'pihole', 'adguard');
    const body = z.object({ enabled: z.boolean(), minutes: z.number().int().min(1).max(24 * 60).optional() }).parse(req.body);
    await dnsSetBlocking(up, inst, body.enabled, body.enabled ? undefined : body.minutes ? body.minutes * 60 : undefined);
    dns.clear();
    return dnsRead(up, inst);
  });

  // ---- Uptime Kuma
  app.get('/api/infra/uptime', async () => kuma.get());

  // ---- Glances
  app.get('/api/infra/glances', async () => glances.get());

  // ---- TrueNAS
  app.get('/api/infra/truenas', async () => truenas.get());

  // ---- Portainer
  app.get('/api/infra/portainer', async () => portainer.get());

  app.post('/api/infra/portainer/:id/endpoints/:eid/containers/:cid/:action', async (req) => {
    const p = z
      .object({ id: z.string().min(1).max(40), eid: z.coerce.number().int().min(0).max(1e9), cid: z.string().regex(/^[a-f0-9]{12,64}$/i, 'Invalid container id'), action: z.enum(['start', 'stop', 'restart']) })
      .parse(req.params);
    const inst = needType(deps, p.id, 'portainer');
    const r = await portainerAction(up, inst, p.eid, p.cid, p.action, protectedNamesOf(store, inst.id));
    portainer.clear();
    return { ok: true, name: r.name, action: p.action };
  });

  app.put('/api/infra/portainer/:id/protected', async (req) => {
    const { id } = idParam.parse(req.params);
    const inst = needType(deps, id, 'portainer');
    const { names } = z.object({ names: z.array(z.string().trim().min(1).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/, 'Container names use letters, digits, _ . -')).max(100) }).parse(req.body);
    const uniq = [...new Set(names.map((n) => n.toLowerCase()))];
    store.kvSet(protectedKey(inst.id), uniq);
    portainer.clear();
    return { names: uniq };
  });

  // ---- Autobrr
  app.get('/api/infra/autobrr/:id', async (req) => {
    const { id } = idParam.parse(req.params);
    return autobrrSummary(up, needType(deps, id, 'autobrr'));
  });

  app.put('/api/infra/autobrr/:id/filters/:fid', async (req) => {
    const p = z.object({ id: z.string().min(1).max(40), fid: z.coerce.number().int().min(1).max(1e9) }).parse(req.params);
    const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
    await autobrrSetFilter(up, needType(deps, p.id, 'autobrr'), p.fid, enabled);
    return { ok: true, id: p.fid, enabled };
  });

  // ---- Jackett
  app.get('/api/infra/jackett/:id/indexers', async (req) => {
    const { id } = idParam.parse(req.params);
    return jackettIndexers(up, needType(deps, id, 'jackett'));
  });

  app.get('/api/infra/jackett/:id/search', async (req) => {
    const { id } = idParam.parse(req.params);
    const q = z
      .object({
        q: z.string().trim().min(2).max(200),
        cat: z.string().regex(/^\d{4,6}(,\d{4,6})*$/).optional(),
        tracker: z.string().regex(/^[\w.-]{1,80}$/).optional(),
      })
      .parse(req.query);
    return jackettSearch(up, needType(deps, id, 'jackett'), q.q, { categories: q.cat?.split(',').map(Number), trackers: q.tracker ? [q.tracker] : undefined });
  });

  app.post('/api/infra/jackett/:id/grab', async (req) => {
    const { id } = idParam.parse(req.params);
    const jackett = needType(deps, id, 'jackett');
    const body = z.object({ ref: z.string().uuid(), qbitId: z.string().min(1).max(40).optional() }).parse(req.body);
    const link = recall(jackett.id, body.ref);
    if (!link) throw new UpstreamError('That search result has expired', 410, 'Search again, then grab.');
    const qbit = body.qbitId ? needType(deps, body.qbitId, 'qbittorrent') : enabledOf(store, 'qbittorrent')[0];
    if (!qbit) throw new UpstreamError('No qBittorrent connected', 409, 'Add qBittorrent in Settings.');
    const how = await jackettGrab(up, jackett, qbit, link);
    return { ok: true, via: how, client: qbit.name };
  });
});

// ---------------------------------------------------------------- Uptime Kuma → alerts (debounced over 2 checks)

registerJob((deps) => {
  const { store, up, notifier } = deps;
  const tracks = new Map<string, Map<string, MonitorTrack>>();
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      for (const inst of enabledOf(store, 'uptimekuma')) {
        const s = await kumaSummary(up, inst);
        if (!s.reachable) continue; // the reachability monitor already reports Kuma itself being down
        // Confirmed states survive restarts, so a change during downtime still alerts once.
        const saved = store.kvGet<Record<string, 'up' | 'down'>>(`infra.kuma.${inst.id}`, {});
        const src = /uptime ?kuma/i.test(inst.name) ? inst.name : `Uptime Kuma (${inst.name})`;
        const mine = tracks.get(inst.id) ?? new Map(Object.entries(saved).map(([k, v]) => [k, { confirmed: v, count: 0 } as MonitorTrack]));
        const next = new Map<string, MonitorTrack>();
        let changed = false;
        for (const m of s.monitors) {
          const { track, event } = step(mine.get(m.key), m.status);
          next.set(m.key, track);
          if (track.confirmed !== mine.get(m.key)?.confirmed) changed = true;
          if (event === 'down')
            await notifier.emit({ kind: 'service_down', severity: 'err', title: `${m.name} is down`, detail: `${src}${m.url ? ` · ${m.url}` : ''}`, instanceId: inst.id });
          if (event === 'up')
            await notifier.emit({ kind: 'service_up', severity: 'ok', title: `${m.name} is back up`, detail: `${src}${m.responseMs ? ` · ${m.responseMs} ms` : ''}`, instanceId: inst.id });
        }
        if (next.size !== mine.size) changed = true;
        tracks.set(inst.id, next);
        if (changed) {
          const out: Record<string, 'up' | 'down'> = {};
          for (const [k, t] of next) if (t.confirmed) out[k] = t.confirmed;
          store.kvSet(`infra.kuma.${inst.id}`, out);
        }
      }
    } catch {
      /* next tick */
    } finally {
      running = false;
    }
  };
  const every = Math.max(30_000, deps.config.pollSlowMs * 4);
  const first = setTimeout(tick, 5000);
  const timer = setInterval(tick, every);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
});

// ---------------------------------------------------------------- demo seed (mocks: apps/mock/src/features/infra.ts)

export const INFRA_MOCK_PORTS = { jackett: 23001, autobrr: 23002, pihole: 23003, adguard: 23004, uptimekuma: 23005, glances: 23006, glances3: 23007, portainer: 23008, truenas: 23009 } as const;

registerDemoSeed((store, host) => {
  const P = INFRA_MOCK_PORTS;
  store.create({ type: 'jackett', name: 'Jackett', baseUrl: `http://${host}:${P.jackett}`, apiKey: 'demo-jackett' });
  store.create({ type: 'autobrr', name: 'Autobrr', baseUrl: `http://${host}:${P.autobrr}`, apiKey: 'demo-autobrr' });
  store.create({ type: 'pihole', name: 'Pi-hole', baseUrl: `http://${host}:${P.pihole}`, password: 'demo-pihole' });
  store.create({ type: 'adguard', name: 'AdGuard Home', baseUrl: `http://${host}:${P.adguard}`, username: 'admin', password: 'demo-adguard' });
  store.create({ type: 'uptimekuma', name: 'Uptime Kuma', baseUrl: `http://${host}:${P.uptimekuma}`, apiKey: 'demo-kuma' });
  store.create({ type: 'glances', name: 'pve (Glances)', baseUrl: `http://${host}:${P.glances}` });
  store.create({ type: 'glances', name: 'smb (Glances 3)', baseUrl: `http://${host}:${P.glances3}`, username: 'glances', password: 'demo-glances' });
  store.create({ type: 'portainer', name: 'Portainer', baseUrl: `https://${host}:${P.portainer}`, apiKey: 'ptr_demo-portainer', options: { insecureTls: true } });
  store.create({ type: 'truenas', name: 'TrueNAS', baseUrl: `http://${host}:${P.truenas}`, apiKey: 'demo-truenas' });
});

