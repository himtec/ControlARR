import fs from 'node:fs';
import { cleanSubPath, passthroughDenied } from './passthrough-policy';
import { timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { z } from 'zod';
import { INSTANCE_TYPES, NOTIFY_RULE_LABELS, NOTIFY_RULES, type InstanceInput } from '@controlarr/shared';
import { APP_VERSION, type AppConfig } from './config';
import { SecretBox, resolveSecret } from './crypto';
import { Store } from './store';
import { Upstream, UpstreamError, describeFetchError, joinUrl } from './upstream';
import { Notifier, sendTelegram } from './notifier';
import { Monitor } from './monitor';
import { OverviewService } from './overview';
import { registerGuards } from './guards';
import { AuthService, IMAGE_PARAM, rawQuery, registerAuth, type AuthOptions } from './auth';
import { CONTROL_OFF_REASON, containerControlOn } from './features/containers';
import { testInstance } from './services/test';
import { reconnectVpn } from './services/gluetun';
import { scanLibrary, stopSession } from './services/media';
import { guestPower } from './services/proxmox';
import { parseWebhook, registerWebhook } from './webhooks';
import { GOALS, isArrType } from '@controlarr/shared';
import { AdvisorService } from './advisor';
import { FEATURES, JOBS, type FeatureDeps } from './features';
import { discover, hostsOf, isPrivateV4, localSubnets } from './services/discover';

const secretField = z.string().max(500).nullable().optional();

const instanceSchema = z.object({
  type: z.enum(INSTANCE_TYPES),
  name: z.string().trim().min(1).max(60),
  baseUrl: z.string().trim().min(3).max(300),
  enabled: z.boolean().optional(),
  apiKey: secretField,
  username: secretField,
  password: secretField,
  options: z
    .object({
      linkedQbitId: z.string().max(40).optional(),
      insecureTls: z.boolean().optional(),
      protectedVmids: z.array(z.number().int().min(1).max(999_999_999)).max(100).optional(),
      accountId: z.string().regex(/^[a-f0-9]{32}$/i, 'Cloudflare account ID is 32 hex characters').optional(),
      local: z.boolean().optional(),
    })
    .optional(),
});

const notifySchema = z.object({
  telegramEnabled: z.boolean().optional(),
  telegramChatId: z.string().max(100).optional(),
  telegramToken: z.string().max(200).nullable().optional(),
  rules: z.partialRecord(z.enum(NOTIFY_RULES), z.boolean()).optional(),
});

/** Request headers forwarded to services. Everything else (cookies, Origin…) is dropped. */
const FORWARD_REQ_HEADERS = ['content-type', 'accept'];
const FORWARD_RES_HEADERS = ['content-type', 'last-modified', 'etag'];

export interface BuildOptions {
  config: AppConfig;
  sendTelegram?: typeof sendTelegram;
  startMonitor?: boolean;
  logger?: boolean;
  auth?: AuthOptions;
}

export interface Built {
  app: FastifyInstance;
  store: Store;
  monitor: Monitor;
  auth: AuthService;
  up: Upstream;
  secretGenerated: boolean;
}

export async function buildApp(opts: BuildOptions): Promise<Built> {
  const { config } = opts;
  const app = Fastify({
    logger: opts.logger === false ? false : { level: process.env.LOG_LEVEL ?? 'info' },
    bodyLimit: 25 * 1024 * 1024,
    trustProxy: false,
  });

  // The UI polls every few seconds; per-request logs would drown real problems (LOG_REQUESTS=1 to see them).
  if (process.env.LOG_REQUESTS !== '1')
    app.addHook('onRoute', (route) => {
      if (!route.logLevel) route.logLevel = 'warn';
    });

  const { secret, generated } = resolveSecret(config.dataDir, config.secret);
  const store = new Store(config.dataDir, new SecretBox(secret));
  const auth = new AuthService(store, config, secret, opts.auth);
  await auth.init();
  const up = new Upstream();
  up.setLocalHelper(config.helperSocket);
  // The helper is never contacted, not even for status, unless container control is on.
  up.gate = (inst) => (inst.type === 'agent' && !containerControlOn(store, auth) ? CONTROL_OFF_REASON : undefined);
  const notifier = new Notifier(store, app.log, opts.sendTelegram);
  const monitor = new Monitor(store, up, notifier, { fastMs: config.pollFastMs, slowMs: config.pollSlowMs });
  const overview = new OverviewService(store, up, monitor, config.pollSlowMs * 2);
  const advisor = new AdvisorService(store, up, monitor, overview);

  registerGuards(app, { allowedNetworks: config.allowedNetworks, allowedHosts: config.allowedHosts });
  registerAuth(app, auth);

  // Keep non-JSON bodies (form posts, multipart torrent uploads) as raw buffers for the proxy.
  app.addContentTypeParser('*', { parseAs: 'buffer' }, (_req, body, done) => done(null, body));

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof UpstreamError) return reply.code(err.status ?? 502).send({ error: err.message, hint: err.hint });
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'Invalid input', issues: err.issues });
    const e = err as Error & { statusCode?: number };
    const status = e.statusCode ?? 500;
    if (status >= 500) req.log.error(e);
    return reply.code(status).send({ error: e.message });
  });

  const need = (id: string) => {
    const inst = store.get(id);
    if (!inst) throw Object.assign(new Error('Service not found'), { statusCode: 404 });
    return inst;
  };

  // ---------------- meta ----------------
  app.get('/api/health', async () => ({ ok: true, version: APP_VERSION }));

  // ---------------- instances ----------------
  app.get('/api/instances', async () => store.listPublic());

  app.post('/api/instances', async (req, reply) => {
    const input = instanceSchema.parse(req.body) as InstanceInput;
    const created = store.create(input);
    overview.invalidate();
    return reply.code(201).send(created);
  });

  app.put<{ Params: { id: string } }>('/api/instances/:id', async (req) => {
    need(req.params.id);
    const input = instanceSchema.parse(req.body) as InstanceInput;
    const updated = store.update(req.params.id, input);
    // Drop any signed-in session with the service: it belongs to the old address.
    up.reset(req.params.id);
    monitor.forget(req.params.id);
    overview.invalidate();
    return updated;
  });

  app.delete<{ Params: { id: string } }>('/api/instances/:id', async (req, reply) => {
    need(req.params.id);
    store.remove(req.params.id);
    up.reset(req.params.id);
    monitor.forget(req.params.id);
    overview.invalidate();
    return reply.code(204).send();
  });

  app.put('/api/instances-order', async (req) => {
    const { ids } = z.object({ ids: z.array(z.string()).max(100) }).parse(req.body);
    store.reorder(ids);
    return store.listPublic();
  });

  /** Test a saved instance, or unsaved form values (optionally reusing a saved instance's secrets). */
  app.post<{ Querystring: { id?: string } }>('/api/instances/test', async (req) => {
    const input = instanceSchema.parse(req.body) as InstanceInput;
    if (req.query.id) need(req.query.id);
    const inst = store.materialise(input, req.query.id);
    if (req.query.id) inst.id = `test-${req.query.id}`;
    return testInstance(up, inst);
  });

  app.post<{ Params: { id: string } }>('/api/instances/:id/test', async (req) => testInstance(up, need(req.params.id)));

  // ---------------- passthrough proxy ----------------
  app.all<{ Params: { id: string; '*': string } }>('/api/i/:id/*', async (req, reply) => {
    const inst = need(req.params.id);
    if (!inst.enabled) return reply.code(409).send({ error: `${inst.name} is disabled` });
    // A picture token (Android <img> tags) may only fetch pictures: read-only, and checked again below.
    if (req.imageOnly && req.method !== 'GET') return reply.code(401).send({ error: 'Sign in first', login: true });
    // Forward the query string untouched, minus our own picture token.
    const kept = rawQuery(req.url).split('&').filter((kv) => kv && kv.split('=')[0] !== IMAGE_PARAM).join('&');
    const qs = kept ? `?${kept}` : '';
    const denied = passthroughDenied(inst.type, req.params['*'], req.method, new URLSearchParams(kept), req.imageOnly === true);
    if (denied) {
      // A picture token learns nothing about what exists: it gets the same answer as no token.
      if (req.imageOnly) return reply.code(401).send({ error: 'Sign in first', login: true });
      return reply.code(403).send({ error: `ControlARR does not pass this request on to ${inst.name}`, hint: denied });
    }
    // Last check on the address that is really sent: its path must be the checked path, unchanged.
    const sub = cleanSubPath(req.params['*'])!;
    const target = new URL(joinUrl(inst.baseUrl, `/${sub}`));
    if (target.pathname !== `${new URL(inst.baseUrl).pathname.replace(/\/+$/, '')}/${sub}`) return reply.code(403).send({ error: `ControlARR does not pass this request on to ${inst.name}`, hint: 'This path is not valid.' });
    const headers: Record<string, string> = {};
    for (const h of FORWARD_REQ_HEADERS) {
      const v = req.headers[h];
      if (typeof v === 'string') headers[h] = v;
    }
    let body: Buffer | string | undefined;
    if (req.body !== undefined && req.method !== 'GET' && req.method !== 'HEAD') {
      body = Buffer.isBuffer(req.body) ? req.body : typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    }
    // Interactive release search queries every indexer and can take a while.
    // Release/indexer searches query every indexer; helper actions re-create containers.
    const slow = (/(^|\/)(release|search)$/.test(sub) && req.method === 'GET') || /^v1\/actions\//.test(sub) || /indexer\/testall$/.test(sub);
    let res: Response;
    try {
      res = await up.request(inst, `/${sub}${qs}`, {
        method: req.method,
        headers,
        body: body as BodyInit | undefined,
        timeoutMs: slow ? 180_000 : 30_000,
      });
    } catch (err) {
      throw describeFetchError(err);
    }
    if (req.imageOnly && !(res.headers.get('content-type') ?? '').toLowerCase().startsWith('image/')) {
      await res.body?.cancel().catch(() => undefined);
      return reply.code(401).send({ error: 'Sign in first', login: true });
    }
    reply.code(res.status);
    for (const h of FORWARD_RES_HEADERS) {
      const v = res.headers.get(h);
      if (v) reply.header(h, v);
    }
    // A service's own pages must never run as part of ControlARR in the browser.
    reply.header('Content-Security-Policy', "sandbox; default-src 'none'");
    const isCover = /MediaCover\//i.test(sub);
    reply.header('Cache-Control', isCover && res.ok ? 'private, max-age=86400' : 'no-store');
    if (res.status >= 300 && res.status < 400) {
      return reply.code(502).send({ error: 'Service redirected (login page?)', hint: 'Check the API key / URL base.' });
    }
    return reply.send(Buffer.from(await res.arrayBuffer()));
  });

  // ---------------- aggregates ----------------
  app.get('/api/overview', async () => overview.build());

  app.get<{ Params: { id: string } }>('/api/vpn/:id', async (req) => {
    const inst = need(req.params.id);
    if (inst.type !== 'gluetun') throw Object.assign(new Error('Not a Gluetun instance'), { statusCode: 400 });
    return monitor.summarise(inst);
  });

  app.post<{ Params: { id: string } }>('/api/vpn/:id/reconnect', async (req) => {
    const inst = need(req.params.id);
    if (inst.type !== 'gluetun') throw Object.assign(new Error('Not a Gluetun instance'), { statusCode: 400 });
    await reconnectVpn(up, inst);
    store.addEvent({ kind: 'info', severity: 'info', title: `VPN reconnect requested (${inst.name})`, instanceId: inst.id });
    return { ok: true };
  });

  /** qBittorrent state from the incremental sync mirror: one cheap call for the Downloads page. */
  app.get<{ Params: { id: string } }>('/api/qbit/:id/state', async (req) => {
    const inst = need(req.params.id);
    if (inst.type !== 'qbittorrent') throw Object.assign(new Error('Not a qBittorrent instance'), { statusCode: 400 });
    const sync = monitor.syncFor(inst);
    if (Date.now() - sync.lastOk > config.pollFastMs * 2) await sync.poll(up, inst);
    return { summary: sync.summary(inst, config.pollSlowMs * 2), torrents: [...sync.torrents.values()] };
  });

  // ---------------- media servers ----------------
  app.get('/api/media', async () => overview.media());

  app.post<{ Params: { id: string } }>('/api/media/:id/scan', async (req) => {
    const inst = need(req.params.id);
    const { libraryId } = z.object({ libraryId: z.string().max(100).optional() }).parse(req.body ?? {});
    await scanLibrary(up, inst, libraryId);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/media/:id/stop', async (req) => {
    const inst = need(req.params.id);
    const { stopId, reason } = z.object({ stopId: z.string().min(1).max(200), reason: z.string().max(200).default('Stopped by the server admin') }).parse(req.body);
    await stopSession(up, inst, stopId, reason);
    overview.invalidate();
    return { ok: true };
  });

  // ---------------- advisor ----------------
  app.get('/api/advisor', async () => advisor.get());

  app.put('/api/advisor/settings', async (req) => {
    const patch = z
      .object({
        goals: z.array(z.enum(GOALS)).max(GOALS.length).optional(),
        answered: z.boolean().optional(),
        tz: z.string().max(60).optional(),
        puid: z.string().regex(/^\d{1,6}$/).optional(),
        pgid: z.string().regex(/^\d{1,6}$/).optional(),
        dataPath: z.string().max(200).optional(),
        configPath: z.string().max(200).optional(),
        network: z.string().max(100).optional(),
      })
      .parse(req.body);
    const s = store.updateAdvisorSettings(patch);
    advisor.invalidate();
    return s;
  });

  app.post<{ Params: { id: string } }>('/api/advisor/:id/status', async (req) => {
    const { status, days } = z.object({ status: z.enum(['open', 'snoozed', 'dismissed', 'have']), days: z.number().int().min(1).max(365).default(30) }).parse(req.body);
    store.setSuggestionStatus(req.params.id.slice(0, 60), status, status === 'snoozed' ? Date.now() + days * 86_400_000 : undefined);
    advisor.invalidate();
    return { ok: true };
  });

  // ---------------- discovery ----------------
  /** Find services on Proxmox guests (if connected) or a private /24. Credentials are never sent. */
  app.post('/api/discover', async (req) => {
    const { subnet } = z.object({ subnet: z.string().max(40).optional() }).parse(req.body ?? {});
    const known = store.list().map((i) => ({ type: i.type, baseUrl: i.baseUrl }));
    let hosts: Array<{ ip: string; guest?: string }> = [];
    let source: 'proxmox' | 'subnet' = 'subnet';
    if (subnet) hosts = hostsOf(subnet).map((ip) => ({ ip }));
    else {
      const hl = await overview.homelab().catch(() => undefined);
      const guests = (hl?.proxmox ?? []).flatMap((p) => [
        ...p.guests.filter((g) => g.status === 'running').flatMap((g) => g.ips.filter(isPrivateV4).map((ip) => ({ ip, guest: `${g.type === 'lxc' ? 'CT' : 'VM'} ${g.vmid} ${g.name}` }))),
      ]);
      if (guests.length) {
        hosts = guests;
        source = 'proxmox';
        // The Proxmox host itself (for :8006).
        for (const p of hl!.proxmox) {
          const h = store.get(p.instanceId)?.baseUrl;
          if (h) hosts.push({ ip: new URL(h).hostname, guest: 'Proxmox host' });
        }
      } else hosts = localSubnets().flatMap((c) => hostsOf(c).map((ip) => ({ ip })));
    }
    if (!hosts.length) throw Object.assign(new Error('No private network found to scan. Enter a subnet like 192.168.1.0/24.'), { statusCode: 400 });
    return { source, scanned: hosts.length, found: await discover(hosts, known, undefined, source) };
  });

  // ---------------- homelab (Proxmox, Tdarr, Immich, Cloudflare) ----------------
  app.get('/api/homelab', async () => overview.homelab());

  app.post<{ Params: { id: string; node: string; type: string; vmid: string; action: string } }>(
    '/api/proxmox/:id/guest/:node/:type/:vmid/:action',
    async (req) => {
      const inst = need(req.params.id);
      if (inst.type !== 'proxmox') throw Object.assign(new Error('Not a Proxmox instance'), { statusCode: 400 });
      const p = z
        .object({ node: z.string().regex(/^[\w.-]{1,64}$/), type: z.enum(['lxc', 'qemu']), vmid: z.coerce.number().int().min(100), action: z.enum(['start', 'shutdown', 'reboot']) })
        .parse(req.params);
      await guestPower(up, inst, p.node, p.type, p.vmid, p.action);
      store.addEvent({ kind: 'info', severity: 'info', title: `${p.type.toUpperCase()} ${p.vmid}: ${p.action} requested`, instanceId: inst.id });
      overview.invalidate();
      return { ok: true };
    },
  );

  // ---------------- webhooks (push events from Sonarr/Radarr/Lidarr/Prowlarr) ----------------
  /** Register (or update) a Webhook connection in the app that points at this gateway. */
  app.post<{ Params: { id: string } }>('/api/instances/:id/webhook', async (req) => {
    const inst = need(req.params.id);
    if (!isArrType(inst.type)) throw Object.assign(new Error('Push events are only for Sonarr, Radarr, Lidarr and Prowlarr'), { statusCode: 400 });
    const { origin } = z.object({ origin: z.string().url() }).parse(req.body);
    const host = new URL(origin).hostname;
    if (host === 'localhost' || host.startsWith('127.'))
      throw Object.assign(new Error('Open ControlARR by its LAN IP first, so the app can reach it (not localhost)'), { statusCode: 400 });
    const url = `${new URL(origin).origin}/api/hooks/${inst.type}/${store.hookToken()}?i=${inst.id}`;
    const r = await registerWebhook(up, inst, url);
    store.markPushEnabled(inst.id);
    store.addEvent({ kind: 'info', severity: 'info', title: `${inst.name}: push events ${r.created ? 'enabled' : 'updated'}`, instanceId: inst.id });
    return { ok: true, ...r };
  });

  app.post<{ Params: { source: string; token: string }; Querystring: { i?: string } }>('/api/hooks/:source/:token', { bodyLimit: 1024 * 1024 }, async (req, reply) => {
    const expected = store.hookToken();
    const a = Buffer.from(req.params.token);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return reply.code(404).send({ error: 'Not found' });
    const inst = req.query.i ? store.get(req.query.i) : store.list().find((x) => x.type === req.params.source);
    const ev = parseWebhook(req.params.source, inst, (req.body ?? {}) as Record<string, unknown>);
    if (ev) await notifier.emit(ev);
    if (ev && ev.kind !== 'info') overview.invalidate();
    return { ok: true };
  });

  // ---------------- events & notifications ----------------
  app.get<{ Querystring: { limit?: string } }>('/api/events', async (req) =>
    store.listEvents(Math.min(Number(req.query.limit ?? 100) || 100, 300)),
  );
  app.delete('/api/events', async (_req, reply) => {
    store.clearEvents();
    return reply.code(204).send();
  });

  app.get('/api/notify', async () => store.notifyPublic());
  app.put('/api/notify', async (req) => {
    const input = notifySchema.parse(req.body);
    const before = store.notifyPublic().rules;
    const out = store.updateNotify(input);
    // Audit trail: every rule change shows in Activity with the address that made it.
    const changed = NOTIFY_RULES.filter((r) => before[r] !== out.rules[r]);
    if (changed.length)
      store.addEvent({
        kind: 'info',
        severity: 'info',
        title: `Alert rules changed: ${changed.map((r) => `${NOTIFY_RULE_LABELS[r]} ${out.rules[r] ? 'on' : 'off'}`).join(', ')}`,
        detail: `From ${req.socket.remoteAddress ?? 'unknown'}${req.headers['user-agent'] ? ` · ${String(req.headers['user-agent']).slice(0, 80)}` : ''}`,
      });
    return out;
  });
  app.post('/api/notify/test', async () => {
    await notifier.test();
    return { ok: true };
  });

  // ---------------- web app ----------------
  if (fs.existsSync(path.join(config.webDir, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: config.webDir,
      wildcard: false,
      setHeaders(reply, file) {
        if (file.includes(`${path.sep}assets${path.sep}`)) reply.header('Cache-Control', 'public, max-age=31536000, immutable');
        else reply.header('Cache-Control', 'no-cache');
      },
    });
    app.get('/*', async (req, reply) => {
      const rel = (req.params as { '*': string })['*'];
      if (rel.startsWith('api/')) return reply.code(404).send({ error: `Not found: ${req.method} ${req.url}` });
      const file = path.join(config.webDir, rel);
      if (rel && file.startsWith(config.webDir) && fs.existsSync(file) && fs.statSync(file).isFile()) return reply.sendFile(rel);
      return reply.sendFile('index.html');
    });
  }

  // ---------------- feature modules (src/features/*) ----------------
  const deps: FeatureDeps = { app, config, store, up, monitor, overview, notifier, advisor, auth, need };
  for (const f of FEATURES) await f(deps);
  const stopJobs: Array<() => void> = [];
  if (opts.startMonitor !== false) {
    app.addHook('onReady', async () => {
      for (const j of JOBS) stopJobs.push(j(deps));
    });
    app.addHook('onClose', async () => stopJobs.forEach((s) => s()));
  }

  app.setNotFoundHandler((req, reply) => reply.code(404).send({ error: `Not found: ${req.method} ${req.url}` }));

  if (opts.startMonitor !== false) {
    app.addHook('onReady', async () => monitor.start());
    app.addHook('onClose', async () => monitor.stop());
  }

  return { app, store, monitor, auth, up, secretGenerated: generated };
}
