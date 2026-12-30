import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { APP_VERSION } from '../version';

/**
 * The helper is the only part of ControlARR that talks to Docker. It runs as its own process
 * and offers a fixed list of actions (see ROUTES below); there is no way to run an arbitrary
 * Docker command through it.
 *
 * Two ways to run it:
 *  - local: next to the web part on the same machine, listening on a Unix socket that only the
 *    web part's user may open. No token and no network port.
 *  - remote ("helper mode"): on another machine, listening on TCP 8456. A ControlARR server
 *    pairs with it once, using a one-time code, and gets its own token.
 */

export const HELPER_VERSION = APP_VERSION;

export interface HelperConfig {
  /** Unix socket path (local mode). When set, the helper does not open a TCP port. */
  socketPath?: string;
  /** Group that may open the local socket (the web part's group). */
  socketGroup?: number;
  port: number;
  host: string;
  /** Where pairing state is kept (remote mode). */
  stateDir: string;
  /** Fixed token from the environment. Kept so helpers set up before pairing existed still work. */
  token?: string;
  dockerSocket: string;
  /** Compose file of the stack that holds qBittorrent. Read from the container's labels when unset. */
  composeFile?: string;
  composeProject?: string;
  gluetun: string;
  qbit: string;
  /** Compose service name of qBittorrent. Read from the container's labels when unset. */
  qbitService?: string;
  /** Containers the helper will never touch (restart included). */
  protectedNames: string[];
  /** If set, only these peer IPs may call the helper (remote mode). */
  allowedIps: string[];
}

export function loadHelperConfig(env: NodeJS.ProcessEnv = process.env): HelperConfig {
  const list = (v?: string) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  // CONTROLARR_HELPER_* are the current names. The short names are what the separate agent
  // image used, and they still work.
  // A name that is set but empty (as Compose passes an unset value) counts as not set.
  const pick = (name: string, old: string) => env[`CONTROLARR_HELPER_${name}`] || env[old];
  const token = pick('TOKEN', 'AGENT_TOKEN') || undefined;
  if (token !== undefined && token.length < 16) throw new Error('The helper token must be at least 16 characters. Leave it unset to pair with a one-time code instead.');
  const group = env.CONTROLARR_HELPER_SOCKET_GROUP;
  return {
    socketPath: env.CONTROLARR_HELPER_SOCKET || undefined,
    socketGroup: group && /^\d+$/.test(group) ? Number(group) : undefined,
    port: Number(pick('PORT', 'AGENT_PORT') || 8456),
    host: env.CONTROLARR_HELPER_HOST || '0.0.0.0',
    stateDir: path.resolve(env.CONTROLARR_HELPER_STATE || env.CONTROLARR_DATA || '/var/lib/controlarr-helper'),
    token,
    dockerSocket: pick('DOCKER_SOCKET', 'DOCKER_SOCKET') || '/var/run/docker.sock',
    composeFile: pick('COMPOSE_FILE', 'COMPOSE_FILE') || undefined,
    composeProject: pick('COMPOSE_PROJECT', 'COMPOSE_PROJECT') || undefined,
    gluetun: pick('GLUETUN_CONTAINER', 'GLUETUN_CONTAINER') || 'gluetun',
    qbit: pick('QBIT_CONTAINER', 'QBIT_CONTAINER') || 'qbittorrent',
    qbitService: pick('QBIT_SERVICE', 'QBIT_SERVICE') || undefined,
    protectedNames: list(pick('PROTECTED', 'PROTECTED')),
    allowedIps: list(pick('ALLOWED_IPS', 'AGENT_ALLOWED_IPS')),
  };
}

// ---------------------------------------------------------------- Docker Engine API (unix socket)

export interface DockerApi {
  get<T>(path: string): Promise<T>;
  post(path: string): Promise<void>;
}

export function dockerApi(socket: string): DockerApi {
  const call = (method: string, path: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const req = http.request({ socketPath: socket, path: `/v1.41${path}`, method, timeout: 30_000 }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on('error', reject);
      req.on('timeout', () => req.destroy(new Error('Docker API timeout')));
      req.end();
    });
  return {
    async get<T>(path: string) {
      const r = await call('GET', path);
      if (r.status >= 400) throw new Error(`Docker ${r.status}: ${r.body.slice(0, 200)}`);
      return JSON.parse(r.body) as T;
    },
    async post(path: string) {
      const r = await call('POST', path);
      if (r.status >= 400) throw new Error(`Docker ${r.status}: ${r.body.slice(0, 200)}`);
    },
  };
}

interface ListEntry {
  Id: string;
  Names: string[];
  Image: string;
  State: string;
  Status: string;
  HostConfig?: { NetworkMode?: string };
  /** Only the "autoheal" label is ever returned to callers. */
  Labels?: Record<string, string>;
}

interface Inspect {
  Id: string;
  Name: string;
  RestartCount?: number;
  State: { Status: string; StartedAt?: string; Health?: { Status: string } };
  HostConfig?: { NetworkMode?: string };
  // Config.Env holds VPN credentials and tokens. It is only ever read for the autoheal
  // container, and then filtered to AUTOHEAL_* keys before leaving this process.
  Config?: { Env?: string[]; Image?: string; Labels?: Record<string, string> };
}

export interface ContainerInfo {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  health?: 'healthy' | 'unhealthy' | 'starting' | 'none';
  networkMode?: string;
  protected: boolean;
  canRestart: boolean;
  autoheal?: Record<string, string>;
  /** Value of this container's "autoheal" label (null when unset). No other label is returned. */
  autohealLabel: string | null;
}

/** Only AUTOHEAL_* settings, from the autoheal container. Nothing else from any Env is returned. */
export function autohealEnv(env: string[] = []): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of env) {
    const i = line.indexOf('=');
    const k = line.slice(0, i);
    if (/^AUTOHEAL_[A-Z_]+$/.test(k)) out[k] = line.slice(i + 1).slice(0, 100);
  }
  return out;
}

function healthFromStatus(status: string): ContainerInfo['health'] {
  if (/\(healthy\)/.test(status)) return 'healthy';
  if (/\(unhealthy\)/.test(status)) return 'unhealthy';
  if (/health: starting/.test(status)) return 'starting';
  return 'none';
}

export type Exec = (cmd: string, args: string[], timeoutMs: number) => Promise<string>;

const realExec: Exec = (cmd, args, timeoutMs) =>
  new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim().slice(0, 500)));
      else resolve(stdout.trim());
    });
  });

const fail = (status: number, message: string) => Object.assign(new Error(message), { status });

// ---------------------------------------------------------------- Helper

export class Helper {
  private busy = false;

  constructor(
    private cfg: HelperConfig,
    private docker: DockerApi = dockerApi(cfg.dockerSocket),
    private exec: Exec = realExec,
    private fileExists: (p: string) => boolean = fs.existsSync,
    /** Inside a container the hostname is the start of the container's own id. */
    private selfId: string = os.hostname(),
  ) {}

  /** ControlARR's own container is never restarted through the helper: that would cut the request off half way. */
  private isSelf(id: string): boolean {
    return /^[0-9a-f]{12,64}$/.test(this.selfId) && id.startsWith(this.selfId);
  }

  async containers(): Promise<ContainerInfo[]> {
    const list = await this.docker.get<ListEntry[]>('/containers/json?all=1');
    const ah = list.find((c) => c.Names.some((n) => /autoheal/i.test(n)) || /autoheal/i.test(c.Image));
    const ahEnv = ah ? await this.docker.get<Inspect>(`/containers/${ah.Id}/json`).then((i) => autohealEnv(i.Config?.Env), () => undefined) : undefined;
    return list
      .map((c) => {
        const name = c.Names[0]?.replace(/^\//, '') ?? c.Id.slice(0, 12);
        const prot = this.cfg.protectedNames.includes(name) || this.isSelf(c.Id);
        return {
          id: c.Id.slice(0, 12),
          name,
          image: c.Image,
          state: c.State,
          status: c.Status,
          health: healthFromStatus(c.Status),
          networkMode: c.HostConfig?.NetworkMode?.startsWith('container:') ? `container:${c.HostConfig.NetworkMode.slice(10, 22)}` : c.HostConfig?.NetworkMode,
          protected: prot,
          canRestart: !prot,
          autohealLabel: c.Labels?.autoheal?.slice(0, 20) ?? null,
          ...(c === ah && ahEnv ? { autoheal: ahEnv } : {}),
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async coupling() {
    const [g, q] = await Promise.all([
      this.docker.get<Inspect>(`/containers/${encodeURIComponent(this.cfg.gluetun)}/json`).catch(() => undefined),
      this.docker.get<Inspect>(`/containers/${encodeURIComponent(this.cfg.qbit)}/json`).catch(() => undefined),
    ]);
    return {
      gluetun: g ? { id: g.Id.slice(0, 12), health: g.State.Health?.Status, state: g.State.Status } : undefined,
      qbittorrent: q ? { state: q.State.Status, networkMode: q.HostConfig?.NetworkMode?.replace(/^container:(.{12}).*/, 'container:$1') } : undefined,
      attached: g && q ? q.HostConfig?.NetworkMode === `container:${g.Id}` : null,
    };
  }

  async restart(name: string): Promise<void> {
    if (this.cfg.protectedNames.includes(name)) throw fail(403, `${name} is protected and is never restarted by ControlARR`);
    const list = await this.containers();
    const target = list.find((c) => c.name === name);
    if (!target) throw fail(404, `No container named ${name}`);
    if (target.protected) throw fail(403, `${name} is ControlARR itself and is never restarted from here`);
    await this.docker.post(`/containers/${encodeURIComponent(name)}/restart?t=15`);
  }

  /**
   * Where the qBittorrent service is defined. Explicit settings win; otherwise the labels that
   * Docker Compose puts on the container say which file, project and service created it.
   */
  private async composeTarget(): Promise<{ file: string; project?: string; service: string }> {
    const labels = await this.docker
      .get<Inspect>(`/containers/${encodeURIComponent(this.cfg.qbit)}/json`)
      .then((i) => i.Config?.Labels ?? {}, () => ({}) as Record<string, string>);
    const file = this.cfg.composeFile ?? labels['com.docker.compose.project.config_files']?.split(',')[0];
    const service = this.cfg.qbitService ?? labels['com.docker.compose.service'] ?? this.cfg.qbit;
    const project = this.cfg.composeProject ?? (this.cfg.composeFile ? undefined : labels['com.docker.compose.project']);
    if (!file) throw fail(409, `${this.cfg.qbit} was not started by Docker Compose, so it cannot be re-created from here. Set CONTROLARR_HELPER_COMPOSE_FILE if it was.`);
    if (!this.fileExists(file))
      throw fail(409, `The compose file ${file} is not visible to ControlARR. Mount its folder read-only at the same path (see the README, "Re-attach qBittorrent").`);
    return { file, project, service };
  }

  /**
   * Re-attach qBittorrent to the current Gluetun container:
   *   docker compose up -d --force-recreate --no-deps <qbit service>
   * then verify NetworkMode and that both report the same public IP.
   * Gluetun itself is never touched (--no-deps).
   */
  async recreateQbit(): Promise<{ ok: boolean; attached: boolean | null; gluetunIp?: string; qbitIp?: string; log: string[] }> {
    if (this.busy) throw fail(409, 'Another action is already running');
    this.busy = true;
    const log: string[] = [];
    try {
      const before = await this.coupling();
      if (!before.gluetun) throw fail(409, `Container ${this.cfg.gluetun} not found`);
      const gHealth = before.gluetun.health;
      if (before.gluetun.state !== 'running' || (gHealth && gHealth !== 'healthy'))
        throw fail(409, `Gluetun is not healthy yet (${gHealth ?? before.gluetun.state}). Wait for it, then retry.`);
      log.push(`Gluetun ${before.gluetun.id} is ${gHealth ?? 'running'}`);
      const target = await this.composeTarget();
      const args = ['compose', '-f', target.file];
      if (target.project) args.push('-p', target.project);
      args.push('up', '-d', '--force-recreate', '--no-deps', target.service);
      log.push(`$ docker ${args.join(' ')}`);
      const out = await this.exec('docker', args, 180_000);
      if (out) log.push(out);
      await new Promise((r) => setTimeout(r, 3000));
      const after = await this.coupling();
      log.push(after.attached ? 'NetworkMode points at the current Gluetun ✓' : 'NetworkMode does NOT point at the current Gluetun ✕');
      const ip = (c: string) => this.exec('docker', ['exec', c, 'wget', '-qO-', '-T', '10', 'https://api.ipify.org'], 20_000).catch(() => undefined);
      const [gluetunIp, qbitIp] = await Promise.all([ip(this.cfg.gluetun), ip(this.cfg.qbit)]);
      log.push(`Public IP — gluetun: ${gluetunIp ?? 'n/a'}, qbittorrent: ${qbitIp ?? 'n/a'}`);
      const ipOk = gluetunIp && qbitIp ? gluetunIp === qbitIp : true;
      return { ok: Boolean(after.attached) && ipOk, attached: after.attached, gluetunIp, qbitIp, log };
    } finally {
      this.busy = false;
    }
  }
}

// ---------------------------------------------------------------- pairing (remote mode)

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Letters and digits that are hard to mix up when read aloud or typed on a phone. */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const PAIR_CODE_TTL_MS = 15 * 60_000;
export const PAIR_MAX_TRIES = 5;

export function newPairCode(): string {
  let s = '';
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

const normaliseCode = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, '');

interface PairStateFile {
  /** sha256 of each token handed out by pairing. The tokens themselves are never stored here. */
  tokens: Array<{ hash: string; created: number; label?: string }>;
  code?: { hash: string; expires: number; tries: number };
}

/**
 * Pairing state lives in one small file so the `pair-code` command (a separate process) and
 * the running helper see the same thing. It is re-read on every use.
 */
export class PairState {
  private file: string;

  constructor(dir: string, private now: () => number = Date.now) {
    this.file = path.join(dir, 'helper.json');
  }

  private read(): PairStateFile {
    try {
      const d = JSON.parse(fs.readFileSync(this.file, 'utf8')) as PairStateFile;
      return { tokens: d.tokens ?? [], code: d.code };
    } catch {
      return { tokens: [] };
    }
  }

  private write(d: PairStateFile) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(d, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  paired(): boolean {
    return this.read().tokens.length > 0;
  }

  /** Create a fresh one-time code. Any earlier unused code stops working. */
  newCode(): string {
    const code = newPairCode();
    const d = this.read();
    d.code = { hash: sha256(normaliseCode(code)), expires: this.now() + PAIR_CODE_TTL_MS, tries: 0 };
    this.write(d);
    return code;
  }

  /** Trade a valid code for a token. The code is used up, right or wrong after too many tries. */
  redeem(code: string, label?: string): { token: string } | { error: string; status: number } {
    const d = this.read();
    if (!d.code) return { status: 409, error: 'This helper has no pairing code waiting. Create one on the helper machine: controlarr helper pair-code' };
    if (this.now() > d.code.expires) {
      delete d.code;
      this.write(d);
      return { status: 410, error: 'The pairing code has expired. Create a new one on the helper machine: controlarr helper pair-code' };
    }
    if (!safeEqual(sha256(normaliseCode(code)), d.code.hash)) {
      d.code.tries += 1;
      const left = PAIR_MAX_TRIES - d.code.tries;
      if (left <= 0) delete d.code;
      this.write(d);
      return left <= 0
        ? { status: 410, error: 'Too many wrong codes. Create a new pairing code on the helper machine: controlarr helper pair-code' }
        : { status: 403, error: `Wrong pairing code (${left} ${left === 1 ? 'try' : 'tries'} left).` };
    }
    const token = randomBytes(32).toString('base64url');
    delete d.code;
    d.tokens.push({ hash: sha256(token), created: this.now(), label: label?.slice(0, 80) });
    this.write(d);
    return { token };
  }

  accepts(token: string): boolean {
    if (!token) return false;
    const h = sha256(token);
    return this.read().tokens.some((t) => safeEqual(t.hash, h));
  }

  /** Forget every paired server. They must pair again. */
  unpairAll() {
    this.write({ tokens: [] });
  }
}

// ---------------------------------------------------------------- HTTP server

/**
 * Everything the helper can be asked to do. A request that does not match one of these
 * lines gets a 404; nothing is passed through to Docker.
 */
export const ROUTES: ReadonlyArray<{ method: 'GET' | 'POST'; path: RegExp; describe: string }> = [
  { method: 'GET', path: /^\/v1\/containers$/, describe: 'List containers (name, image, state, health)' },
  { method: 'GET', path: /^\/v1\/coupling$/, describe: 'Is qBittorrent attached to the current Gluetun container' },
  { method: 'POST', path: /^\/v1\/actions\/restart\/([\w.-]{1,64})$/, describe: 'Restart one container that is not protected' },
  { method: 'POST', path: /^\/v1\/actions\/recreate-qbittorrent$/, describe: 'Re-create qBittorrent so it joins the current Gluetun network' },
];

export function isHelperRoute(method: string, pathname: string): boolean {
  return ROUTES.some((r) => r.method === method && r.path.test(pathname));
}

function readBody(req: http.IncomingMessage, limit = 4096): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > limit) {
        reject(fail(413, 'Request too large'));
        req.destroy();
      }
    });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

export function createServer(cfg: HelperConfig, helper: Helper, pair?: PairState) {
  const local = Boolean(cfg.socketPath);
  const authorised = (req: http.IncomingMessage) => {
    // The local socket is protected by file permissions: only the web part's user can open it.
    if (local) return true;
    const given = String(req.headers['x-agent-token'] ?? '');
    if (cfg.token && safeEqual(given, cfg.token)) return true;
    return Boolean(pair?.accepts(given));
  };
  return http.createServer(async (req, res) => {
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    const peer = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
    const url = new URL(req.url ?? '/', 'http://helper');
    const method = req.method ?? 'GET';
    if (url.pathname === '/health') return send(200, { ok: true, version: HELPER_VERSION });
    if (!local && cfg.allowedIps.length && !cfg.allowedIps.includes(peer) && peer !== '127.0.0.1') return send(403, { error: 'Forbidden' });
    try {
      if (!local && pair && method === 'POST' && url.pathname === '/v1/pair') {
        const body = JSON.parse((await readBody(req)) || '{}') as { code?: unknown; label?: unknown };
        if (typeof body.code !== 'string' || !body.code) return send(400, { error: 'Missing pairing code' });
        const r = pair.redeem(body.code, typeof body.label === 'string' ? body.label : undefined);
        if ('error' in r) return send(r.status, { error: r.error });
        return send(200, { token: r.token, version: HELPER_VERSION });
      }
      if (!authorised(req)) return send(401, { error: 'Unauthorized' });
      if (!isHelperRoute(method, url.pathname)) return send(404, { error: 'Not found' });
      if (method === 'GET' && url.pathname === '/v1/containers') return send(200, await helper.containers());
      if (method === 'GET' && url.pathname === '/v1/coupling') return send(200, await helper.coupling());
      if (url.pathname === '/v1/actions/recreate-qbittorrent') return send(200, await helper.recreateQbit());
      const m = url.pathname.match(/^\/v1\/actions\/restart\/([\w.-]{1,64})$/);
      await helper.restart(m![1]);
      return send(200, { ok: true });
    } catch (err) {
      const e = err as Error & { status?: number };
      return send(e.status ?? (e instanceof SyntaxError ? 400 : 500), { error: e.message });
    }
  });
}

/** Start listening: on the Unix socket in local mode, else on TCP. */
export function listen(server: http.Server, cfg: HelperConfig): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    if (cfg.socketPath) {
      const p = cfg.socketPath;
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.rmSync(p, { force: true });
      // Create the socket closed to everyone, then open it to the web part's group only.
      const old = process.umask(0o177);
      server.listen(p, () => {
        process.umask(old);
        try {
          if (cfg.socketGroup !== undefined) fs.chownSync(p, process.getuid?.() ?? 0, cfg.socketGroup);
          fs.chmodSync(p, cfg.socketGroup !== undefined ? 0o660 : 0o600);
        } catch (err) {
          return reject(err);
        }
        resolve();
      });
    } else server.listen(cfg.port, cfg.host, () => resolve());
  });
}
