/**
 * Feature module: requests (Overseerr/Jellyseerr), subtitles (Bazarr), stats (Tautulli)
 * and books (Readarr — the web talks to it through the generic passthrough; only the adapter lives here).
 */
import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { InstanceType, SeerrSummary, SystemStatus, TautulliSummary, TestResult } from '@controlarr/shared';
import type { Instance } from '../store';
import { UpstreamError, type Upstream } from '../upstream';
import { registerAdapter, registerDemoSeed, registerFeature } from './registry';
import * as seerr from '../services/requests/seerr';
import * as bazarr from '../services/requests/bazarr';
import * as taut from '../services/requests/tautulli';

const SEERR_TYPES: InstanceType[] = ['overseerr', 'jellyseerr'];
const o8 = { timeoutMs: 8000 };

// ---------------------------------------------------------------- adapters

function seerrAdapter(label: string) {
  return {
    async test(up: Upstream, inst: Instance): Promise<TestResult> {
      if (!inst.apiKey) return { ok: false, message: 'API key is required', hint: 'Settings → General → API Key' };
      const st = await up.json<{ version?: string }>(inst, `${seerr.SEERR_API}/status`);
      // /status is public; /auth/me proves the key works.
      const me = await up.json<{ displayName?: string; username?: string; email?: string }>(inst, `${seerr.SEERR_API}/auth/me`).catch((e: unknown) => {
        if (e instanceof UpstreamError && (e.status === 401 || e.status === 403)) throw new UpstreamError('API key rejected', e.status, 'Copy it from Settings → General → API Key.');
        throw e;
      });
      return { ok: true, message: `Connected to ${label}${me?.displayName || me?.username ? ` as ${me.displayName || me.username}` : ''}`, version: st?.version };
    },
    ping: (up: Upstream, inst: Instance) => up.json(inst, `${seerr.SEERR_API}/auth/me`, o8),
  };
}
registerAdapter('overseerr', seerrAdapter('Overseerr'));
registerAdapter('jellyseerr', seerrAdapter('Jellyseerr'));

registerAdapter('bazarr', {
  async test(up, inst) {
    if (!inst.apiKey) return { ok: false, message: 'API key is required', hint: 'Settings → General → Security → API Key' };
    const st = await up.json<{ data?: { bazarr_version?: string; sonarr_version?: string; radarr_version?: string } }>(inst, '/api/system/status');
    const d = st?.data ?? {};
    const linked = [d.sonarr_version && 'Sonarr', d.radarr_version && 'Radarr'].filter(Boolean).join(' + ');
    return { ok: true, message: `Connected to Bazarr${linked ? ` · linked to ${linked}` : ''}`, version: d.bazarr_version };
  },
  ping: (up, inst) => up.json(inst, '/api/system/status', o8),
});

registerAdapter('tautulli', {
  async test(up, inst) {
    if (!inst.apiKey) return { ok: false, message: 'API key is required', hint: 'Settings → Web Interface → API Key' };
    const info = await taut.tautulli<{ tautulli_version?: string }>(up, inst, 'get_tautulli_info').catch(() => undefined);
    const server = await taut.tautulli<{ connected?: boolean }>(up, inst, 'server_status');
    return {
      ok: true,
      message: server?.connected === false ? 'Connected to Tautulli, but Tautulli cannot reach Plex' : 'Connected to Tautulli · Plex connected',
      version: info?.tautulli_version,
    };
  },
  ping: (up, inst) => taut.tautulli(up, inst, 'server_status', {}, 8000),
});

registerAdapter('readarr', {
  async test(up, inst) {
    if (!inst.apiKey) return { ok: false, message: 'API key is required', hint: 'Settings → General → API Key' };
    const s = await up.json<SystemStatus>(inst, '/api/v1/system/status');
    if (s?.appName && s.appName !== 'Readarr') return { ok: false, message: `That is ${s.appName}, not Readarr`, version: s.version };
    return { ok: true, message: 'Connected to Readarr (upstream retired; best-effort support)', version: s?.version };
  },
  ping: (up, inst) => up.json(inst, '/api/v1/system/status', o8),
});

// ---------------------------------------------------------------- demo seed (mocks in apps/mock/src/features/requests.ts)

registerDemoSeed((store, host) => {
  store.create({ type: 'overseerr', name: 'Overseerr', baseUrl: `http://${host}:22055`, apiKey: 'demo-overseerr' });
  store.create({ type: 'bazarr', name: 'Bazarr', baseUrl: `http://${host}:22067`, apiKey: 'demo-bazarr' });
  store.create({ type: 'tautulli', name: 'Tautulli', baseUrl: `http://${host}:22081`, apiKey: 'demo-tautulli' });
  store.create({ type: 'readarr', name: 'Readarr', baseUrl: `http://${host}:22087`, apiKey: 'demo-readarr' });
});

// ---------------------------------------------------------------- routes

const bad = (msg: string) => Object.assign(new Error(msg), { statusCode: 400 });

/** Compare the URL token with the stored one in constant time. */
export function tokenOk(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

registerFeature((d) => {
  const { app, store, up, need, notifier } = d;
  const needOf = (id: string, types: InstanceType[], label: string) => {
    const inst = need(id);
    if (!types.includes(inst.type)) throw bad(`Not a ${label} instance`);
    if (!inst.enabled) throw Object.assign(new Error(`${inst.name} is disabled`), { statusCode: 409 });
    return inst;
  };
  const seerrInst = (id: string) => needOf(id, SEERR_TYPES, 'Overseerr/Jellyseerr');

  // ---------------- Overseerr / Jellyseerr ----------------

  app.get('/api/requests/summary', async (): Promise<SeerrSummary[]> => {
    const pushed = store.pushEnabled();
    const list = store.list().filter((i) => i.enabled && SEERR_TYPES.includes(i.type));
    return Promise.all(
      list.map(async (i) => {
        try {
          const c = await seerr.requestCounts(up, i);
          return { instanceId: i.id, name: i.name, reachable: true, pending: c.pending, pushEnabled: pushed.has(i.id) };
        } catch (err) {
          return { instanceId: i.id, name: i.name, reachable: false, error: (err as Error).message, pending: 0, pushEnabled: pushed.has(i.id) };
        }
      }),
    );
  });

  app.get<{ Params: { id: string } }>('/api/requests/:id', async (req) => {
    const inst = seerrInst(req.params.id);
    const q = z
      .object({
        filter: z.enum(['all', 'pending', 'approved', 'processing', 'available', 'unavailable', 'failed']).default('pending'),
        take: z.coerce.number().int().min(1).max(100).default(20),
        skip: z.coerce.number().int().min(0).max(100_000).default(0),
      })
      .parse(req.query);
    return seerr.listRequests(up, inst, q.filter, q.take, q.skip);
  });

  app.get<{ Params: { id: string } }>('/api/requests/:id/count', async (req) => seerr.requestCounts(up, seerrInst(req.params.id)));

  app.get<{ Params: { id: string } }>('/api/requests/:id/discover', async (req) => {
    const inst = seerrInst(req.params.id);
    const q = z
      .object({
        kind: z.enum(['trending', 'movies', 'tv', 'upcoming', 'upcoming-tv', 'search']).default('trending'),
        page: z.coerce.number().int().min(1).max(500).default(1),
        query: z.string().trim().max(100).optional(),
      })
      .parse(req.query);
    return seerr.discover(up, inst, q.kind, q.page, q.query);
  });

  app.post<{ Params: { id: string } }>('/api/requests/:id/request', async (req) => {
    const inst = seerrInst(req.params.id);
    const b = z
      .object({
        mediaType: z.enum(['movie', 'tv']),
        mediaId: z.number().int().positive(),
        seasons: z.union([z.literal('all'), z.array(z.number().int().min(0).max(500)).max(100)]).optional(),
        is4k: z.boolean().optional(),
      })
      .parse(req.body);
    const r = await seerr.createRequest(up, inst, b);
    return { ok: true, id: r?.id, status: seerr.requestState(r?.status) };
  });

  app.post<{ Params: { id: string; rid: string; action: string } }>('/api/requests/:id/:rid/:action', async (req) => {
    const inst = seerrInst(req.params.id);
    const p = z.object({ rid: z.coerce.number().int().positive(), action: z.enum(['approve', 'decline', 'retry']) }).parse(req.params);
    await up.json(inst, `${seerr.SEERR_API}/request/${p.rid}/${p.action}`, { method: 'POST' });
    return { ok: true };
  });

  app.delete<{ Params: { id: string; rid: string } }>('/api/requests/:id/:rid', async (req, reply) => {
    const inst = seerrInst(req.params.id);
    const { rid } = z.object({ rid: z.coerce.number().int().positive() }).parse(req.params);
    await up.request(inst, `${seerr.SEERR_API}/request/${rid}`, { method: 'DELETE' }).then(async (r) => {
      if (!r.ok && r.status !== 404) throw new UpstreamError(`${inst.name}: HTTP ${r.status}`, r.status);
    });
    return reply.code(204).send();
  });

  /** One-tap push events: point Overseerr's webhook agent at this gateway. */
  app.post<{ Params: { id: string } }>('/api/requests/:id/webhook', async (req) => {
    const inst = seerrInst(req.params.id);
    const { origin, force } = z.object({ origin: z.string().url(), force: z.boolean().optional() }).parse(req.body);
    const host = new URL(origin).hostname;
    if (host === 'localhost' || host.startsWith('127.')) throw bad('Open ControlARR by its LAN IP first, so the app can reach it (not localhost)');
    const url = `${new URL(origin).origin}/api/hooks/seerr/${store.hookToken()}?i=${inst.id}`;
    const r = await seerr.registerSeerrWebhook(up, inst, url, force);
    store.markPushEnabled(inst.id);
    store.addEvent({ kind: 'info', severity: 'info', title: `${inst.name}: push events ${r.created ? 'enabled' : 'updated'}`, instanceId: inst.id });
    return { ok: true, ...r };
  });

  /**
   * Webhook intake. Static "seerr" segment beats the core /api/hooks/:source/:token route in
   * find-my-way, and the guards already exempt /api/hooks/ from the CSRF header (token authenticates).
   */
  app.post<{ Params: { token: string }; Querystring: { i?: string } }>('/api/hooks/seerr/:token', { bodyLimit: 1024 * 1024 }, async (req, reply) => {
    if (!tokenOk(req.params.token, store.hookToken())) return reply.code(404).send({ error: 'Not found' });
    const inst = req.query.i ? store.get(req.query.i) : store.list().find((x) => SEERR_TYPES.includes(x.type));
    const ev = seerr.parseSeerrHook(inst && SEERR_TYPES.includes(inst.type) ? inst : undefined, (req.body ?? {}) as seerr.SeerrHookPayload);
    if (ev) await notifier.emit(ev);
    return { ok: true };
  });

  // ---------------- Bazarr ----------------

  const kindQ = z.enum(['episodes', 'movies']).default('episodes');

  app.get<{ Params: { id: string } }>('/api/bazarr/:id/wanted', async (req) => {
    const inst = needOf(req.params.id, ['bazarr'], 'Bazarr');
    const q = z.object({ kind: kindQ, start: z.coerce.number().int().min(0).default(0), length: z.coerce.number().int().min(1).max(200).default(50) }).parse(req.query);
    return bazarr.wanted(up, inst, q.kind, q.start, q.length);
  });

  app.get<{ Params: { id: string } }>('/api/bazarr/:id/history', async (req) => {
    const inst = needOf(req.params.id, ['bazarr'], 'Bazarr');
    const q = z.object({ kind: kindQ, length: z.coerce.number().int().min(1).max(200).default(40) }).parse(req.query);
    return bazarr.history(up, inst, q.kind, q.length);
  });

  app.get<{ Params: { id: string } }>('/api/bazarr/:id/status', async (req) => bazarr.status(up, needOf(req.params.id, ['bazarr'], 'Bazarr')));

  app.post<{ Params: { id: string } }>('/api/bazarr/:id/search', async (req) => {
    const inst = needOf(req.params.id, ['bazarr'], 'Bazarr');
    const b = z
      .object({
        kind: z.enum(['episode', 'movie']),
        seriesId: z.number().int().positive().optional(),
        episodeId: z.number().int().positive().optional(),
        radarrId: z.number().int().positive().optional(),
        language: z.string().regex(/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/, 'Language code like "en" or "pt-BR"'),
        forced: z.boolean().default(false),
        hi: z.boolean().default(false),
      })
      .refine((v) => (v.kind === 'episode' ? v.seriesId && v.episodeId : v.radarrId), 'Missing the series/episode or movie id')
      .parse(req.body);
    await bazarr.searchSubtitle(up, inst, b);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/bazarr/:id/search-all', async (req) => {
    const inst = needOf(req.params.id, ['bazarr'], 'Bazarr');
    const { kind } = z.object({ kind: z.enum(['episodes', 'movies']) }).parse(req.body);
    await bazarr.searchAllWanted(up, inst, kind);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/bazarr/:id/providers/reset', async (req) => {
    await bazarr.resetProviders(up, needOf(req.params.id, ['bazarr'], 'Bazarr'));
    return { ok: true };
  });

  // ---------------- Tautulli ----------------

  app.get('/api/tautulli', async (): Promise<TautulliSummary[]> =>
    Promise.all(store.list().filter((i) => i.enabled && i.type === 'tautulli').map((i) => taut.summary(up, i))),
  );

  app.get<{ Params: { id: string } }>('/api/tautulli/:id/history', async (req) => {
    const inst = needOf(req.params.id, ['tautulli'], 'Tautulli');
    const q = z.object({ start: z.coerce.number().int().min(0).default(0), length: z.coerce.number().int().min(1).max(100).default(25) }).parse(req.query);
    return taut.historyPage(up, inst, q.start, q.length);
  });

  app.post<{ Params: { id: string } }>('/api/tautulli/:id/terminate', async (req) => {
    const inst = needOf(req.params.id, ['tautulli'], 'Tautulli');
    const b = z
      .object({
        sessionId: z.string().max(200).optional(),
        sessionKey: z.string().max(50).optional(),
        message: z.string().max(200).default('Stopped by the server admin'),
      })
      .parse(req.body);
    await taut.terminate(up, inst, b);
    d.overview.invalidate();
    store.addEvent({ kind: 'info', severity: 'info', title: `Stream stopped via ${inst.name}`, detail: b.message, instanceId: inst.id });
    return { ok: true };
  });
});
