import fs from 'node:fs';
import path from 'node:path';
import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AuthStatus, SessionInfo } from '@controlarr/shared';
import type { AppConfig } from './config';
import type { Store, StoredSession } from './store';
import { isApiRoute, isHookRoute, routeOf } from './guards';

/**
 * Password login.
 *
 * One password protects the whole app. A successful login creates a session:
 *  - browsers get it as an HttpOnly, SameSite=Strict cookie;
 *  - the Android app (and its widget and background checks) get a token and send it as
 *    "Authorization: Bearer <token>".
 * Only a hash of each session token is stored.
 *
 * There is deliberately no way to set the first password, or to reset a forgotten one, from
 * the browser: that is done on the server with `controlarr set-password`, so that reaching
 * the web page is never enough to take the app over.
 */

export const MIN_PASSWORD_LENGTH = 8;
export const SESSION_COOKIE = 'controlarr_session';
const DAY = 86_400_000;
/** A session ends after this long without being used. */
const IDLE_MS = { browser: 30 * DAY, app: 180 * DAY } as const;
const MAX_SESSIONS = 50;

// ---------------------------------------------------------------- password hashing

const SCRYPT = { N: 32768, r: 8, p: 1, keylen: 32 };

function scryptAsync(password: string, salt: Buffer, N: number, r: number, p: number, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) =>
    scrypt(password.normalize('NFKC'), salt, keylen, { N, r, p, maxmem: 256 * N * r }, (err, key) => (err ? reject(err) : resolve(key))),
  );
}

/** Stored format: scrypt$N$r$p$<salt base64>$<hash base64>. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, SCRYPT.N, SCRYPT.r, SCRYPT.p, SCRYPT.keylen);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, N, r, p, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  const want = Buffer.from(hash, 'base64');
  const params = [Number(N), Number(r), Number(p)];
  if (params.some((n) => !Number.isInteger(n) || n <= 0) || params[0] > 2 ** 20) return false;
  const got = await scryptAsync(password, Buffer.from(salt, 'base64'), params[0], params[1], params[2], want.length).catch(() => null);
  return Boolean(got) && got!.length === want.length && timingSafeEqual(got!, want);
}

export function passwordProblem(password: unknown): string | undefined {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password.length > 200) return 'Use at most 200 characters.';
  return undefined;
}

export type LoginResult = { token: string; session: StoredSession } | { error: string; status: number; retryAfter?: number };

// ---------------------------------------------------------------- slowing down wrong guesses

/**
 * Counts wrong guesses per address and overall. The first two are free; after that each new
 * wrong guess doubles the wait before the next try (1 s, 2 s, 4 s … up to 5 minutes).
 * The overall counter catches someone who spreads guesses over many addresses. Its wait is
 * short (at most 10 seconds), so one device guessing cannot lock every other device out.
 * A correct login clears the address's count; counts also fade after 15 quiet minutes.
 */
export class GuessLimiter {
  private entries = new Map<string, { count: number; last: number; until: number }>();

  constructor(
    private now: () => number = Date.now,
    private opts = { free: 2, maxWaitMs: 5 * 60_000, forgetMs: 15 * 60_000, globalFree: 10, globalMaxWaitMs: 10_000 },
  ) {}

  private get(key: string) {
    const e = this.entries.get(key);
    if (e && this.now() - e.last > this.opts.forgetMs) {
      this.entries.delete(key);
      return undefined;
    }
    return e;
  }

  /** Milliseconds this address still has to wait (0 = may try now). */
  waitMs(ip: string): number {
    const t = this.now();
    return Math.max(0, (this.get(`ip:${ip}`)?.until ?? 0) - t, (this.get('all')?.until ?? 0) - t);
  }

  private bump(key: string, free: number, maxWaitMs = this.opts.maxWaitMs) {
    const t = this.now();
    const e = this.get(key) ?? { count: 0, last: t, until: 0 };
    e.count += 1;
    e.last = t;
    const over = e.count - free;
    if (over > 0) e.until = t + Math.min(maxWaitMs, 1000 * 2 ** Math.min(over - 1, 30));
    this.entries.set(key, e);
    if (this.entries.size > 5000) for (const k of this.entries.keys()) if (!this.get(k)) this.entries.delete(k);
  }

  wrong(ip: string) {
    this.bump(`ip:${ip}`, this.opts.free);
    this.bump('all', this.opts.globalFree, this.opts.globalMaxWaitMs);
  }

  correct(ip: string) {
    this.entries.delete(`ip:${ip}`);
  }
}

// ---------------------------------------------------------------- changes made from the server's command line

/**
 * `controlarr set-password` and `controlarr auth on|off` run as a separate process while the
 * server may be running, so they do not edit config.json. They leave a small request file in
 * the data folder; the server applies it at start-up and before the next request it answers.
 */
export interface AuthChange {
  passwordHash?: string;
  enabled?: boolean;
}

const changeFile = (dataDir: string) => path.join(dataDir, 'auth-change.json');

export function writeAuthChange(dataDir: string, change: AuthChange) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = changeFile(dataDir);
  let pending: AuthChange = {};
  try {
    pending = JSON.parse(fs.readFileSync(file, 'utf8')) as AuthChange;
  } catch {
    /* none waiting */
  }
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ ...pending, ...change }), { mode: 0o600 });
  // Run by root (sudo, docker exec) while the server runs as a limited user: hand the file to
  // whoever owns the data folder, or the server could neither read nor remove it.
  if (process.getuid?.() === 0) {
    const owner = fs.statSync(dataDir);
    if (owner.uid !== 0) fs.chownSync(tmp, owner.uid, owner.gid);
  }
  fs.renameSync(tmp, file);
}

/** "Firefox on Windows" from a User-Agent header, for the list of signed-in devices. Empty when unknown. */
export function deviceLabel(userAgent: string): string {
  const ua = userAgent;
  // Order matters: Edge and Opera also say "Chrome", and Chrome also says "Safari".
  const browser = /Firefox\//.test(ua) ? 'Firefox' : /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  const system = /Android/.test(ua) ? 'Android' : /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Windows/.test(ua) ? 'Windows' : /Mac OS X/.test(ua) ? 'macOS' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : '';
  if (browser && system) return `${browser} on ${system}`;
  return browser || system;
}

// ---------------------------------------------------------------- service

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

function eq(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export interface AuthOptions {
  /** Extra delay added to every wrong-password answer. Tests set it to 0. */
  wrongDelayMs?: number;
  now?: () => number;
}

const TOO_MANY = 'Too many wrong passwords. Try again shortly.';

export class AuthService {
  readonly limiter: GuessLimiter;
  private now: () => number;
  private wrongDelayMs: number;
  private dirtyAt = 0;

  constructor(
    private store: Store,
    private config: Pick<AppConfig, 'dataDir' | 'authOverride' | 'initialPassword' | 'initialPasswordFile'>,
    /** Server secret; used to derive the picture-only token from a session. */
    private secret: string,
    opts: AuthOptions = {},
  ) {
    this.now = opts.now ?? Date.now;
    this.wrongDelayMs = opts.wrongDelayMs ?? 400;
    this.limiter = new GuessLimiter(this.now);
  }

  /** Apply a waiting command-line change and the one-time initial password. */
  async init() {
    this.applyPendingChange();
    const a = this.store.auth();
    if (!a.passwordHash) {
      let initial = this.config.initialPassword;
      if (!initial && this.config.initialPasswordFile) initial = fs.readFileSync(this.config.initialPasswordFile, 'utf8').replace(/\r?\n$/, '');
      if (initial) {
        const problem = passwordProblem(initial);
        if (problem) throw new Error(`The initial password is not usable: ${problem}`);
        a.passwordHash = await hashPassword(initial);
        this.store.saveAuth();
      }
    }
  }

  applyPendingChange() {
    const file = changeFile(this.config.dataDir);
    if (!fs.existsSync(file)) return;
    let change: AuthChange;
    try {
      change = JSON.parse(fs.readFileSync(file, 'utf8')) as AuthChange;
    } catch {
      return;
    }
    fs.rmSync(file, { force: true });
    const a = this.store.auth();
    if (typeof change.passwordHash === 'string' && change.passwordHash.startsWith('scrypt$')) {
      a.passwordHash = change.passwordHash;
      // A password set from the server signs every device out: it is how a lost or leaked password is dealt with.
      a.sessions = [];
    }
    if (typeof change.enabled === 'boolean') a.enabled = change.enabled;
    this.store.saveAuth();
    this.store.addEvent({ kind: 'info', severity: 'info', title: 'Login settings changed from the server command line' });
  }

  /** Is the login switched on (whether or not a password exists yet)? */
  enabled(): boolean {
    if (this.config.authOverride) return this.config.authOverride === 'on';
    return this.store.auth().enabled !== false;
  }

  passwordSet(): boolean {
    return Boolean(this.store.auth().passwordHash);
  }

  /** True when requests must carry a valid session. */
  required(): boolean {
    return this.enabled();
  }

  /** Container control needs a working login: switched on and with a password. */
  protects(): boolean {
    return this.enabled() && this.passwordSet();
  }

  // ---------- sessions ----------

  private live(s: StoredSession): boolean {
    return this.now() - s.lastSeen < IDLE_MS[s.kind];
  }

  private prune() {
    const a = this.store.auth();
    const before = a.sessions.length;
    a.sessions = a.sessions.filter((s) => this.live(s));
    return a.sessions.length !== before;
  }

  private create(kind: StoredSession['kind'], label: string): { token: string; session: StoredSession } {
    const a = this.store.auth();
    this.prune();
    const token = randomBytes(32).toString('base64url');
    const session: StoredSession = { id: randomBytes(6).toString('hex'), hash: sha256(token), kind, label: label.slice(0, 80), created: this.now(), lastSeen: this.now() };
    a.sessions.push(session);
    // Oldest go first if someone signs in from a great many devices.
    if (a.sessions.length > MAX_SESSIONS) a.sessions = a.sessions.sort((x, y) => x.lastSeen - y.lastSeen).slice(-MAX_SESSIONS);
    this.store.saveAuth();
    return { token, session };
  }

  private find(token: string | undefined): StoredSession | undefined {
    if (!token) return undefined;
    const h = sha256(token);
    const s = this.store.auth().sessions.find((x) => eq(x.hash, h));
    if (!s || !this.live(s)) return undefined;
    return s;
  }

  private touch(s: StoredSession) {
    s.lastSeen = this.now();
    // lastSeen changes on every request; write it out at most every ten minutes.
    if (this.now() - this.dirtyAt > 10 * 60_000) {
      this.dirtyAt = this.now();
      this.store.saveAuth();
    }
  }

  /**
   * A second, weaker token derived from a session. It only ever unlocks pictures (posters,
   * covers) so that <img> tags in the Android app, which cannot send a header, still load.
   */
  imageToken(s: StoredSession): string {
    return createHmac('sha256', this.secret).update(`image:${s.hash}`).digest('base64url');
  }

  private byImageToken(token: string | undefined): StoredSession | undefined {
    if (!token) return undefined;
    return this.store.auth().sessions.find((s) => this.live(s) && eq(this.imageToken(s), token));
  }

  /** Which session, if any, does this request carry? */
  identify(req: FastifyRequest): { session: StoredSession; imageOnly: boolean } | undefined {
    const header = req.headers.authorization;
    const bearer = header && /^Bearer\s+(\S+)$/i.exec(header)?.[1];
    const cookie = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    const s = this.find(bearer || undefined) ?? this.find(cookie);
    if (s) {
      this.touch(s);
      return { session: s, imageOnly: false };
    }
    if (req.method === 'GET') {
      // Only the literal name counts, so the passthrough strips exactly what was accepted here.
      const img = this.byImageToken(rawQueryValue(req.url, IMAGE_PARAM));
      if (img) return { session: img, imageOnly: true };
    }
    return undefined;
  }

  // ---------- actions ----------

  /**
   * Every password check runs one at a time and through the limiter, so a burst of parallel
   * guesses cannot get ahead of it, whichever route the guesses come in on.
   */
  private checkQueue: Promise<unknown> = Promise.resolve();

  private oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.checkQueue.then(fn);
    this.checkQueue = run.catch(() => undefined);
    return run;
  }

  /** Checks a password for a caller that is already past the login. Counts wrong ones like the login does. */
  private async checkPassword(ip: string, password: string): Promise<'ok' | 'wrong' | 'wait' | 'none'> {
    const hash = this.store.auth().passwordHash;
    if (!hash) return 'none';
    if (this.limiter.waitMs(ip) > 0) return 'wait';
    if (await verifyPassword(password, hash)) return 'ok';
    this.limiter.wrong(ip);
    return 'wrong';
  }

  login(ip: string, password: string, kind: StoredSession['kind'], label: string): Promise<LoginResult> {
    return this.oneAtATime(() => this.loginNow(ip, password, kind, label));
  }

  private async loginNow(ip: string, password: string, kind: StoredSession['kind'], label: string): Promise<LoginResult> {
    this.applyPendingChange();
    const hash = this.store.auth().passwordHash;
    if (!hash) return { status: 409, error: 'No password has been set yet. Set one on the server: controlarr set-password' };
    const wait = this.limiter.waitMs(ip);
    if (wait > 0) {
      const secs = Math.ceil(wait / 1000);
      return { status: 429, error: `Too many wrong passwords. Try again in ${secs} second${secs === 1 ? '' : 's'}.`, retryAfter: secs };
    }
    if (!(await verifyPassword(password, hash))) {
      this.limiter.wrong(ip);
      this.store.addEvent({ kind: 'info', severity: 'warn', title: 'Wrong password at login', detail: `From ${ip}` });
      if (this.wrongDelayMs) await new Promise((r) => setTimeout(r, this.wrongDelayMs));
      return { status: 401, error: 'Wrong password.' };
    }
    this.limiter.correct(ip);
    this.store.addEvent({ kind: 'info', severity: 'info', title: 'New sign-in', detail: `${label} · from ${ip}` });
    return this.create(kind, label);
  }

  logout(s: StoredSession) {
    const a = this.store.auth();
    a.sessions = a.sessions.filter((x) => x.id !== s.id);
    this.store.saveAuth();
  }

  revoke(id: string): boolean {
    const a = this.store.auth();
    const before = a.sessions.length;
    a.sessions = a.sessions.filter((x) => x.id !== id);
    this.store.saveAuth();
    return a.sessions.length < before;
  }

  sessions(current?: StoredSession): SessionInfo[] {
    if (this.prune()) this.store.saveAuth();
    return this.store
      .auth()
      .sessions.map((s) => ({ id: s.id, kind: s.kind, label: s.label, created: s.created, lastSeen: s.lastSeen, current: s.id === current?.id }))
      .sort((a, b) => b.lastSeen - a.lastSeen);
  }

  /** Change the password from inside the app. Every other device is signed out. */
  changePassword(ip: string, current: StoredSession, oldPassword: string, next: string): Promise<string | undefined> {
    return this.oneAtATime(async () => {
      const check = await this.checkPassword(ip, oldPassword);
      if (check === 'wait') return TOO_MANY;
      if (check !== 'ok') return 'The current password is wrong.';
      const problem = passwordProblem(next);
      if (problem) return problem;
      const a = this.store.auth();
      a.passwordHash = await hashPassword(next);
      a.sessions = a.sessions.filter((s) => s.id === current.id);
      this.store.saveAuth();
      return undefined;
    });
  }

  setEnabled(ip: string, on: boolean, password: string): Promise<string | undefined> {
    return this.oneAtATime(async () => {
      if (this.config.authOverride) return 'The login is fixed by the CONTROLARR_AUTH setting on the server, so it cannot be changed here.';
      const check = await this.checkPassword(ip, password);
      if (check === 'none') return 'Set a password on the server first: controlarr set-password';
      if (check === 'wait') return TOO_MANY;
      if (check !== 'ok') return 'Wrong password.';
      const a = this.store.auth();
      a.enabled = on;
      this.store.saveAuth();
      return undefined;
    });
  }

  status(req: FastifyRequest): AuthStatus {
    this.applyPendingChange();
    const who = this.identify(req);
    const loggedIn = Boolean(who && !who.imageOnly);
    return {
      enabled: this.enabled(),
      passwordSet: this.passwordSet(),
      loggedIn,
      fixed: Boolean(this.config.authOverride),
      imageToken: loggedIn && who!.session.kind === 'app' ? this.imageToken(who!.session) : undefined,
    };
  }
}

export const IMAGE_PARAM = '_img';
/** The one route the picture token may open. */
export const PASSTHROUGH_ROUTE = '/api/i/:id/*';

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      /* a cookie that is not valid percent-encoding is not ours */
    }
  }
  return out;
}

/** The query string of a request target, without the leading `?`. */
export function rawQuery(url: string): string {
  const i = url.indexOf('?');
  return i < 0 ? '' : url.slice(i + 1).split('#')[0];
}

/** The value of a query parameter whose name is written literally (not percent-encoded). */
export function rawQueryValue(url: string, name: string): string | undefined {
  for (const kv of rawQuery(url).split('&')) {
    const i = kv.indexOf('=');
    if (i > 0 && kv.slice(0, i) === name) return kv.slice(i + 1);
  }
  return undefined;
}

function sessionCookie(token: string | null): string {
  // No "Secure": ControlARR is normally opened over plain http on a home network.
  const base = `${SESSION_COOKIE}=${token ?? ''}; Path=/; HttpOnly; SameSite=Strict`;
  return token ? `${base}; Max-Age=${Math.floor(IDLE_MS.browser / 1000)}` : `${base}; Max-Age=0`;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set when the request carried only the picture token. */
    imageOnly?: boolean;
    session?: StoredSession;
  }
}

/** Routes that answer without a session. Everything else under /api needs one when the login is on. */
function isOpen(method: string, route: string): boolean {
  if (route === '/api/health') return method === 'GET' || method === 'HEAD';
  if (isHookRoute(route)) return true;
  if (route === '/api/auth/status' && (method === 'GET' || method === 'HEAD')) return true;
  if (route === '/api/auth/login' && method === 'POST') return true;
  return false;
}

export function registerAuth(app: FastifyInstance, auth: AuthService) {
  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    const route = routeOf(req);
    if (!isApiRoute(route)) return; // the web app's own files: the login page has to load
    // A password reset on the server must end existing sessions at once, not at the next login.
    auth.applyPendingChange();
    if (isOpen(req.method, route)) return;
    const who = auth.identify(req);
    req.session = who?.session;
    req.imageOnly = who?.imageOnly;
    if (!auth.required()) return;
    if (!who) {
      reply.header('Cache-Control', 'no-store');
      return reply.code(401).send({ error: auth.passwordSet() ? 'Sign in first' : 'No password has been set yet', login: true });
    }
    // The picture token opens the service passthrough only; app.ts then checks the answer really is a picture.
    if (who.imageOnly && route !== PASSTHROUGH_ROUTE) return reply.code(401).send({ error: 'Sign in first', login: true });
  });

  app.get('/api/auth/status', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    return auth.status(req);
  });

  app.post('/api/auth/login', { bodyLimit: 4096 }, async (req, reply) => {
    const body = z.object({ password: z.string().max(500), client: z.enum(['browser', 'app']).default('browser'), label: z.string().max(80).optional() }).parse(req.body);
    const ip = req.socket.remoteAddress ?? 'unknown';
    const label = body.label?.trim() || deviceLabel(String(req.headers['user-agent'] ?? '')) || (body.client === 'app' ? 'Android app' : 'Browser');
    const r = await auth.login(ip, body.password, body.client, label);
    reply.header('Cache-Control', 'no-store');
    if ('error' in r) {
      if (r.retryAfter) reply.header('Retry-After', String(r.retryAfter));
      return reply.code(r.status).send({ error: r.error, retryAfter: r.retryAfter });
    }
    if (body.client === 'app') return { ok: true, token: r.token, imageToken: auth.imageToken(r.session) };
    reply.header('Set-Cookie', sessionCookie(r.token));
    return { ok: true };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    if (req.session) auth.logout(req.session);
    reply.header('Set-Cookie', sessionCookie(null));
    return { ok: true };
  });

  const needSession = (req: FastifyRequest) => {
    if (!req.session || req.imageOnly) throw Object.assign(new Error('Sign in first'), { statusCode: 401 });
    return req.session;
  };

  app.get('/api/auth/sessions', async (req) => auth.sessions(req.session));

  app.delete<{ Params: { id: string } }>('/api/auth/sessions/:id', async (req, reply) => {
    needSession(req);
    auth.revoke(req.params.id.slice(0, 40));
    return reply.code(204).send();
  });

  app.post('/api/auth/password', async (req, reply) => {
    const s = needSession(req);
    const body = z.object({ current: z.string().max(500), next: z.string().max(500) }).parse(req.body);
    const problem = await auth.changePassword(req.socket.remoteAddress ?? 'unknown', s, body.current, body.next);
    if (problem) return reply.code(problem === TOO_MANY ? 429 : 400).send({ error: problem });
    return { ok: true };
  });

  /** Turn the login off or on. Needs the password again, so a phone left unlocked cannot do it. */
  app.put('/api/auth/enabled', async (req, reply) => {
    const body = z.object({ enabled: z.boolean(), password: z.string().max(500) }).parse(req.body);
    // Turning it back on while it is off: there is no session to check, the password is the proof.
    if (auth.required()) needSession(req);
    const problem = await auth.setEnabled(req.socket.remoteAddress ?? 'unknown', body.enabled, body.password);
    if (problem) return reply.code(problem === TOO_MANY ? 429 : 400).send({ error: problem });
    return { ok: true, enabled: body.enabled };
  });
}
