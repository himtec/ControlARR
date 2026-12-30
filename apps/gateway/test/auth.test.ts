import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp, type Built } from '../src/app';
import { loadConfig } from '../src/config';
import { GuessLimiter, SESSION_COOKIE, deviceLabel, hashPassword, verifyPassword, writeAuthChange } from '../src/auth';
import { Helper, PairState, createServer, loadHelperConfig, type DockerApi } from '../src/helper/helper';

const PASSWORD = 'correct horse battery';
const W = { 'content-type': 'application/json', 'x-controlarr': '1' };
/** For writes without a body. */
const X = { 'x-controlarr': '1' };

const open: Built[] = [];
const servers: http.Server[] = [];
afterEach(async () => {
  for (const b of open.splice(0)) await b.app.close();
  for (const s of servers.splice(0)) s.close();
});

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'controlarr-auth-'));

async function start(env: Record<string, string> = {}, dataDir = tmp()) {
  const config = {
    ...loadConfig({ CONTROLARR_DATA: dataDir, CONTROLARR_ALLOWED_NETWORKS: '127.0.0.1/32,::1/128', CONTROLARR_WEB_DIR: '/nonexistent', CONTROLARR_HELPER_SOCKET: path.join(dataDir, 'no-helper.sock'), ...env } as NodeJS.ProcessEnv),
    port: 0,
  };
  const built = await buildApp({ config, logger: false, startMonitor: false, auth: { wrongDelayMs: 0 } });
  open.push(built);
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  const login = (password: string, client: 'browser' | 'app' = 'browser') => fetch(`${base}/api/auth/login`, { method: 'POST', headers: W, body: JSON.stringify({ password, client }) });
  const cookieOf = (res: Response) => res.headers.getSetCookie()[0]?.split(';')[0] ?? '';
  return { built, base, dataDir, login, cookieOf };
}

describe('device names', () => {
  it('turns a User-Agent header into something a person recognises', () => {
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0')).toBe('Firefox on Windows');
    expect(deviceLabel('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15')).toBe('Safari on macOS');
    expect(deviceLabel('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36')).toBe('Chrome on Android');
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0')).toBe('Edge on Windows');
    expect(deviceLabel('curl/8.5.0')).toBe('');
  });
});

describe('password hashing', () => {
  it('verifies the right password only, and never stores it', async () => {
    const h = await hashPassword(PASSWORD);
    expect(h).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(h).not.toContain(PASSWORD);
    expect(await verifyPassword(PASSWORD, h)).toBe(true);
    expect(await verifyPassword(PASSWORD + 'x', h)).toBe(false);
    expect(await verifyPassword(PASSWORD, 'not-a-hash')).toBe(false);
    expect(await hashPassword(PASSWORD)).not.toBe(h);
  });
});

describe('login', () => {
  it('is on for a new install, and nothing works until a password exists', async () => {
    const { base, login } = await start();
    expect(await (await fetch(`${base}/api/auth/status`)).json()).toEqual({ enabled: true, passwordSet: false, loggedIn: false, fixed: false });
    expect((await fetch(`${base}/api/instances`)).status).toBe(401);
    // There is no way to choose the first password from the browser.
    expect((await login(PASSWORD)).status).toBe(409);
    for (const p of ['/api/auth/setup', '/api/auth/password', '/api/auth/enabled']) {
      const res = await fetch(base + p, { method: p.endsWith('enabled') ? 'PUT' : 'POST', headers: W, body: JSON.stringify({ password: PASSWORD, next: PASSWORD, current: '', enabled: false }) });
      expect([p, res.status === 401 || res.status === 404]).toEqual([p, true]);
    }
    // Health stays open for install scripts and Docker.
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
  });

  it('takes the first password from the environment, once', async () => {
    const dataDir = tmp();
    const first = await start({ CONTROLARR_INITIAL_PASSWORD: PASSWORD }, dataDir);
    expect((await first.login(PASSWORD)).status).toBe(200);
    await first.built.app.close();
    open.length = 0;
    // A later start with a different value does not overwrite the saved password.
    const second = await start({ CONTROLARR_INITIAL_PASSWORD: 'something else entirely' }, dataDir);
    expect((await second.login('something else entirely')).status).toBe(401);
    expect((await second.login(PASSWORD)).status).toBe(200);
    expect(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')).not.toContain(PASSWORD);
  });

  it('refuses an initial password that is too short', async () => {
    await expect(start({ CONTROLARR_INITIAL_PASSWORD: 'short' })).rejects.toThrow(/at least 8/);
  });

  it('signs a browser in with a cookie that scripts cannot read', async () => {
    const { base, login, cookieOf } = await start({ CONTROLARR_INITIAL_PASSWORD: PASSWORD });
    expect((await login('wrong password')).status).toBe(401);
    const res = await login(PASSWORD);
    expect(res.status).toBe(200);
    const raw = res.headers.getSetCookie()[0];
    expect(raw).toMatch(new RegExp(`^${SESSION_COOKIE}=[\\w-]{40,}; Path=/; HttpOnly; SameSite=Strict; Max-Age=\\d+$`));
    expect(await res.json()).toEqual({ ok: true }); // the token is not in the body for browsers
    const cookie = cookieOf(res);
    expect((await fetch(`${base}/api/instances`, { headers: { cookie } })).status).toBe(200);
    expect(await (await fetch(`${base}/api/auth/status`, { headers: { cookie } })).json()).toMatchObject({ loggedIn: true });
    // Signing out ends the session on the server, not just in the browser.
    await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { ...X, cookie } });
    expect((await fetch(`${base}/api/instances`, { headers: { cookie } })).status).toBe(401);
  });

  it('signs the Android app in with a token (app, widget and background checks)', async () => {
    const { base, login } = await start({ CONTROLARR_INITIAL_PASSWORD: PASSWORD });
    const res = await login(PASSWORD, 'app');
    expect(res.headers.getSetCookie()).toEqual([]);
    const { token, imageToken } = (await res.json()) as { token: string; imageToken: string };
    const bearer = { authorization: `Bearer ${token}` };
    // What the widget and the background worker call.
    for (const p of ['/api/overview', '/api/events?limit=20', '/api/notify']) expect([p, (await fetch(base + p, { headers: bearer })).status]).toEqual([p, 200]);
    expect((await fetch(`${base}/api/overview`, { headers: { authorization: 'Bearer nope' } })).status).toBe(401);
    expect(await (await fetch(`${base}/api/auth/status`, { headers: bearer })).json()).toMatchObject({ loggedIn: true, imageToken });
    // The picture token is not a login.
    expect((await fetch(`${base}/api/overview?_img=${imageToken}`)).status).toBe(401);
    expect((await fetch(`${base}/api/overview`, { headers: { authorization: `Bearer ${imageToken}` } })).status).toBe(401);
  });

  it('keeps only a hash of each session on disk', async () => {
    const { login, cookieOf, dataDir, built } = await start({ CONTROLARR_INITIAL_PASSWORD: PASSWORD });
    const token = cookieOf(await login(PASSWORD)).split('=')[1];
    built.store.saveAuth();
    const file = fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8');
    expect(file).not.toContain(token);
    expect(JSON.parse(file).auth.sessions).toHaveLength(1);
  });

  it('lists devices, signs one out, and signs the others out on a password change', async () => {
    const { base, login, cookieOf } = await start({ CONTROLARR_INITIAL_PASSWORD: PASSWORD });
    const a = cookieOf(await login(PASSWORD));
    const b = cookieOf(await login(PASSWORD));
    const phone = ((await (await login(PASSWORD, 'app')).json()) as { token: string }).token;
    const list = (await (await fetch(`${base}/api/auth/sessions`, { headers: { cookie: a } })).json()) as Array<{ id: string; kind: string; current: boolean }>;
    expect(list).toHaveLength(3);
    expect(list.filter((s) => s.current)).toHaveLength(1);
    const phoneId = list.find((s) => s.kind === 'app')!.id;
    expect((await fetch(`${base}/api/auth/sessions/${phoneId}`, { method: 'DELETE', headers: { ...X, cookie: a } })).status).toBe(204);
    expect((await fetch(`${base}/api/overview`, { headers: { authorization: `Bearer ${phone}` } })).status).toBe(401);

    const change = (current: string, next: string) => fetch(`${base}/api/auth/password`, { method: 'POST', headers: { ...W, cookie: a }, body: JSON.stringify({ current, next }) });
    expect((await change('wrong', 'a new long password')).status).toBe(400);
    expect((await change(PASSWORD, 'short')).status).toBe(400);
    expect((await change(PASSWORD, 'a new long password')).status).toBe(200);
    expect((await fetch(`${base}/api/instances`, { headers: { cookie: a } })).status).toBe(200);
    expect((await fetch(`${base}/api/instances`, { headers: { cookie: b } })).status).toBe(401);
    expect((await login(PASSWORD)).status).toBe(401);
    expect((await login('a new long password')).status).toBe(200);
  });

  it('still applies the write and cross-site checks to a signed-in browser', async () => {
    const { base, login, cookieOf } = await start({ CONTROLARR_INITIAL_PASSWORD: PASSWORD });
    const cookie = cookieOf(await login(PASSWORD));
    expect((await fetch(`${base}/api/notify`, { method: 'PUT', headers: { 'content-type': 'application/json', cookie }, body: '{}' })).status).toBe(403);
    expect((await fetch(`${base}/api/notify`, { method: 'PUT', headers: { ...W, cookie, origin: 'http://evil.example' }, body: '{}' })).status).toBe(403);
    // Login itself is a write: a form on another website cannot submit it.
    expect((await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) })).status).toBe(403);
  });

  it('lets webhooks in by their own URL token, not by the login', async () => {
    const { base, built } = await start({ CONTROLARR_INITIAL_PASSWORD: PASSWORD });
    const hook = (token: string) => fetch(`${base}/api/hooks/sonarr/${token}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"eventType":"Test"}' });
    expect((await hook(built.store.hookToken())).status).toBe(200);
    expect((await hook('0'.repeat(32))).status).toBe(404);
  });
});

describe('wrong guesses are slowed down', () => {
  it('doubles the wait after the first two, per address', () => {
    let now = 0;
    const l = new GuessLimiter(() => now);
    l.wrong('a');
    l.wrong('a');
    expect(l.waitMs('a')).toBe(0);
    l.wrong('a');
    expect(l.waitMs('a')).toBe(1000);
    l.wrong('a');
    expect(l.waitMs('a')).toBe(2000);
    for (let i = 0; i < 20; i++) l.wrong('a');
    expect(l.waitMs('a')).toBe(5 * 60_000); // capped
    expect(l.waitMs('b')).toBeGreaterThan(0); // so many failures also trip the overall limit
    now += 16 * 60_000;
    expect(l.waitMs('a')).toBe(0); // forgotten after a quiet spell
  });

  it('slows everyone briefly when guesses come from many addresses', () => {
    let now = 0;
    const l = new GuessLimiter(() => now);
    for (let i = 0; i < 10; i++) l.wrong(`host-${i}`);
    expect(l.waitMs('fresh')).toBe(0);
    l.wrong('host-10');
    expect(l.waitMs('fresh')).toBe(1000);
  });

  it('clears an address after a correct login', () => {
    const l = new GuessLimiter(() => 0);
    for (let i = 0; i < 3; i++) l.wrong('a');
    l.correct('a');
    expect(l.waitMs('a')).toBe(0);
  });

  it('answers 429 with Retry-After, even for the right password, until the wait is over', async () => {
    const { login, built } = await start({ CONTROLARR_INITIAL_PASSWORD: PASSWORD });
    for (let i = 0; i < 3; i++) expect((await login('wrong password')).status).toBe(401);
    const blocked = await login(PASSWORD);
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
    expect(((await blocked.json()) as { error: string }).error).toMatch(/Try again in/);
    // Each wrong password is also written to Activity.
    expect(built.store.listEvents().filter((e) => e.title === 'Wrong password at login')).toHaveLength(3);
    await new Promise((r) => setTimeout(r, 1100));
    expect((await login(PASSWORD)).status).toBe(200);
  });
});

describe('changes from the server command line', () => {
  it('resets a forgotten password and signs every device out', async () => {
    const { base, login, cookieOf, dataDir } = await start({ CONTROLARR_INITIAL_PASSWORD: PASSWORD });
    const cookie = cookieOf(await login(PASSWORD));
    // What `controlarr set-password` leaves behind while the server is running.
    writeAuthChange(dataDir, { passwordHash: await hashPassword('reset from the server') });
    expect((await login(PASSWORD)).status).toBe(401);
    expect((await fetch(`${base}/api/instances`, { headers: { cookie } })).status).toBe(401);
    expect((await login('reset from the server')).status).toBe(200);
    expect(fs.existsSync(path.join(dataDir, 'auth-change.json'))).toBe(false);
  });

  it('signs every device out at once, without anyone using the login page first', async () => {
    const { base, login, cookieOf, dataDir } = await start({ CONTROLARR_INITIAL_PASSWORD: PASSWORD });
    const cookie = cookieOf(await login(PASSWORD));
    expect((await fetch(`${base}/api/instances`, { headers: { cookie } })).status).toBe(200);
    writeAuthChange(dataDir, { passwordHash: await hashPassword('reset from the server') });
    expect((await fetch(`${base}/api/instances`, { headers: { cookie } })).status).toBe(401);
  });

  it('is applied at start-up when the server was stopped', async () => {
    const dataDir = tmp();
    writeAuthChange(dataDir, { passwordHash: await hashPassword(PASSWORD) });
    expect(fs.statSync(path.join(dataDir, 'auth-change.json')).mode & 0o077).toBe(0);
    const { login } = await start({}, dataDir);
    expect((await login(PASSWORD)).status).toBe(200);
  });

  it('turns the login off and on', async () => {
    const { base, dataDir } = await start({ CONTROLARR_INITIAL_PASSWORD: PASSWORD });
    writeAuthChange(dataDir, { enabled: false });
    expect(await (await fetch(`${base}/api/auth/status`)).json()).toMatchObject({ enabled: false });
    expect((await fetch(`${base}/api/instances`)).status).toBe(200);
    writeAuthChange(dataDir, { enabled: true });
    await fetch(`${base}/api/auth/status`);
    expect((await fetch(`${base}/api/instances`)).status).toBe(401);
  });
});

describe('turning the login off in Settings', () => {
  it('needs a session and the password again', async () => {
    const { base, login, cookieOf } = await start({ CONTROLARR_INITIAL_PASSWORD: PASSWORD });
    const put = (enabled: boolean, password: string, cookie = '') => fetch(`${base}/api/auth/enabled`, { method: 'PUT', headers: { ...W, cookie }, body: JSON.stringify({ enabled, password }) });
    expect((await put(false, PASSWORD)).status).toBe(401);
    const cookie = cookieOf(await login(PASSWORD));
    expect((await put(false, 'wrong password', cookie)).status).toBe(400);
    expect((await put(false, PASSWORD, cookie)).status).toBe(200);
    expect((await fetch(`${base}/api/instances`)).status).toBe(200);
    // Back on: no session exists to check, so the password is the proof.
    expect((await put(true, 'wrong password')).status).toBe(400);
    expect((await put(true, PASSWORD)).status).toBe(200);
    expect((await fetch(`${base}/api/instances`)).status).toBe(401);
  });

  it('cannot be changed in Settings when CONTROLARR_AUTH fixes it', async () => {
    const { base } = await start({ CONTROLARR_INITIAL_PASSWORD: PASSWORD, CONTROLARR_AUTH: 'off' });
    expect(await (await fetch(`${base}/api/auth/status`)).json()).toMatchObject({ enabled: false, fixed: true });
    const res = await fetch(`${base}/api/auth/enabled`, { method: 'PUT', headers: W, body: JSON.stringify({ enabled: true, password: PASSWORD }) });
    expect(res.status).toBe(400);
  });
});

describe('network limits come before the login', () => {
  it('refuses an address outside the allowed networks, password or not', async () => {
    const { built, login, cookieOf } = await start({ CONTROLARR_INITIAL_PASSWORD: PASSWORD, CONTROLARR_ALLOWED_NETWORKS: '127.0.0.1/32,192.168.1.0/24' });
    const cookie = cookieOf(await login(PASSWORD));
    const from = (remoteAddress: string, url: string, method: 'GET' | 'POST' = 'GET', payload?: unknown) =>
      built.app.inject({ method, url, remoteAddress, headers: { host: '192.168.1.10:8455', cookie, ...(method === 'POST' ? W : {}) }, payload: payload as never });
    expect((await from('192.168.1.50', '/api/instances')).statusCode).toBe(200);
    for (const outside of ['192.168.2.50', '10.0.0.7', '203.0.113.9', '::ffff:203.0.113.9', '2001:db8::1']) {
      expect([outside, (await from(outside, '/api/instances')).statusCode]).toEqual([outside, 403]);
      expect([outside, (await from(outside, '/api/auth/status')).statusCode]).toEqual([outside, 403]);
      expect([outside, (await from(outside, '/api/auth/login', 'POST', { password: PASSWORD })).statusCode]).toEqual([outside, 403]);
      expect([outside, (await from(outside, '/')).statusCode]).toEqual([outside, 403]);
    }
    // Only the health probe answers everyone, and it says nothing but ok + version.
    expect((await from('203.0.113.9', '/api/health')).json()).toEqual({ ok: true, version: expect.any(String) });
  });

  it('checks the Host header before the login as well', async () => {
    const { built } = await start({ CONTROLARR_INITIAL_PASSWORD: PASSWORD, CONTROLARR_ALLOWED_HOSTS: 'controlarr.lan' });
    const host = (h: string) => built.app.inject({ method: 'GET', url: '/api/auth/status', remoteAddress: '127.0.0.1', headers: { host: h } });
    expect((await host('evil.example')).statusCode).toBe(421);
    expect((await host('controlarr.lan:8455')).statusCode).toBe(200);
    expect((await host('192.168.1.10:8455')).statusCode).toBe(200);
  });

  it('loopback is always allowed, so the health check inside a container works', async () => {
    const { built } = await start({ CONTROLARR_ALLOWED_NETWORKS: '192.168.1.0/24' });
    expect((await built.app.inject({ method: 'GET', url: '/api/auth/status', remoteAddress: '127.0.0.1', headers: { host: 'localhost' } })).statusCode).toBe(200);
  });
});

// ---------------------------------------------------------------- container control

const fakeDocker: DockerApi & { posts: string[] } = {
  posts: [],
  async get<T>(p: string) {
    if (p.startsWith('/containers/json')) return [{ Id: 'a'.repeat(64), Names: ['/sonarr'], Image: 'sonarr', State: 'running', Status: 'Up 1 hour', HostConfig: {} }] as T;
    throw new Error('404');
  },
  async post(p: string) {
    this.posts.push(p);
  },
};

async function startHelper() {
  const cfg = loadHelperConfig({} as NodeJS.ProcessEnv);
  const pair = new PairState(tmp());
  const server = createServer(cfg, new Helper(cfg, fakeDocker, async () => '', () => true), pair);
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return { pair, address: `127.0.0.1:${(server.address() as { port: number }).port}` };
}

describe('container control', () => {
  it('is off by default and cannot be turned on without the login', async () => {
    const { base } = await start({ CONTROLARR_AUTH: 'off' });
    expect(await (await fetch(`${base}/api/containers/settings`)).json()).toEqual({ enabled: false, loginOk: false, localAvailable: false, helpers: [] });
    const on = await fetch(`${base}/api/containers/settings`, { method: 'PUT', headers: W, body: JSON.stringify({ enabled: true }) });
    expect(on.status).toBe(403);
    const pair = await fetch(`${base}/api/containers/pair`, { method: 'POST', headers: W, body: JSON.stringify({ address: '127.0.0.1:1', code: 'AAAA-AAAA' }) });
    expect(pair.status).toBe(403);
  });

  it('pairs with a helper by one-time code, then forwards only the fixed actions', async () => {
    const h = await startHelper();
    const { base, login, cookieOf, built, dataDir } = await start({ CONTROLARR_INITIAL_PASSWORD: PASSWORD });
    const cookie = cookieOf(await login(PASSWORD));
    const auth = { ...W, cookie };
    const pairWith = (code: string) => fetch(`${base}/api/containers/pair`, { method: 'POST', headers: auth, body: JSON.stringify({ address: h.address, code, name: 'Media box' }) });

    expect((await pairWith('AAAA-AAAA')).status).toBe(400); // no code waiting yet
    const code = h.pair.newCode();
    const wrong = await pairWith('ZZZZ-ZZZZ');
    expect(wrong.status).toBe(400);
    expect(((await wrong.json()) as { error: string }).error).toMatch(/Wrong pairing code/);
    const ok = await pairWith(code);
    expect(ok.status).toBe(200);
    const { helper } = (await ok.json()) as { helper: { id: string; hasApiKey: boolean } };
    expect(helper.hasApiKey).toBe(true);
    expect((await pairWith(code)).status).toBe(409); // already paired

    // The token the helper issued is stored encrypted, and never sent to the browser.
    const saved = fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8');
    expect(JSON.parse(saved).instances[0].apiKeyEnc).toMatch(/^v1:/);
    expect(await (await fetch(`${base}/api/containers/settings`, { headers: { cookie } })).json()).toMatchObject({ enabled: true, loginOk: true, helpers: [{ name: 'Media box', local: false }] });

    const via = (method: string, sub: string) => fetch(`${base}/api/i/${helper.id}/${sub}`, { method, headers: { ...X, cookie } });
    expect(((await (await via('GET', 'v1/containers')).json()) as Array<{ name: string }>)[0].name).toBe('sonarr');
    expect((await via('POST', 'v1/actions/restart/sonarr')).status).toBe(200);
    expect(fakeDocker.posts).toEqual(['/containers/sonarr/restart?t=15']);
    for (const [m, sub] of [['POST', 'v1/actions/stop/sonarr'], ['POST', 'v1/pair'], ['GET', 'health'], ['DELETE', 'v1/containers'], ['POST', 'containers/sonarr/kill']] as const)
      expect([m, sub, (await via(m, sub)).status]).toEqual([m, sub, 403]);
    expect(fakeDocker.posts).toHaveLength(1);

    // Switching container control off stops every call to the helper, status included.
    await fetch(`${base}/api/containers/settings`, { method: 'PUT', headers: auth, body: JSON.stringify({ enabled: false }) });
    expect((await via('GET', 'v1/containers')).status).toBe(403);
    expect((await via('POST', 'v1/actions/restart/sonarr')).status).toBe(403);
    expect(fakeDocker.posts).toHaveLength(1);
    await fetch(`${base}/api/containers/settings`, { method: 'PUT', headers: auth, body: JSON.stringify({ enabled: true }) });
    expect((await via('GET', 'v1/containers')).status).toBe(200);

    // So does switching the login off.
    expect((await fetch(`${base}/api/auth/enabled`, { method: 'PUT', headers: auth, body: JSON.stringify({ enabled: false, password: PASSWORD }) })).status).toBe(200);
    expect((await via('GET', 'v1/containers')).status).toBe(403);
    expect(built.store.listEvents().map((e) => e.title)).toEqual(expect.arrayContaining(['Container control turned on', 'Container control turned off']));
  });

  it('explains an address where no helper answers', async () => {
    const { base, login, cookieOf } = await start({ CONTROLARR_INITIAL_PASSWORD: PASSWORD });
    const cookie = cookieOf(await login(PASSWORD));
    const res = await fetch(`${base}/api/containers/pair`, { method: 'POST', headers: { ...W, cookie }, body: JSON.stringify({ address: '127.0.0.1:1', code: 'AAAA-AAAA' }) });
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toMatch(/Cannot reach a helper/);
  });

  it('uses the helper on this machine through its socket: no address, no token', async () => {
    const dataDir = tmp();
    const sock = path.join(dataDir, 'helper.sock');
    const cfg = { ...loadHelperConfig({} as NodeJS.ProcessEnv), socketPath: sock };
    const local = createServer(cfg, new Helper(cfg, fakeDocker, async () => '', () => true));
    servers.push(local);
    await new Promise<void>((r) => local.listen(sock, () => r()));

    const { base, login, cookieOf } = await start({ CONTROLARR_INITIAL_PASSWORD: PASSWORD, CONTROLARR_HELPER_SOCKET: sock }, dataDir);
    const cookie = cookieOf(await login(PASSWORD));
    const auth = { ...W, cookie };
    expect(await (await fetch(`${base}/api/containers/settings`, { headers: { cookie } })).json()).toMatchObject({ enabled: false, localAvailable: true, helpers: [] });
    const on = (await (await fetch(`${base}/api/containers/settings`, { method: 'PUT', headers: auth, body: JSON.stringify({ enabled: true }) })).json()) as { helpers: Array<{ id: string; local: boolean; address: string }> };
    expect(on.helpers).toEqual([{ id: expect.any(String), name: 'This machine', address: 'This machine', local: true }]);
    const list = (await (await fetch(`${base}/api/i/${on.helpers[0].id}/v1/containers`, { headers: { cookie } })).json()) as Array<{ name: string }>;
    expect(list[0].name).toBe('sonarr');
    // Turning it on twice does not add a second entry.
    const again = (await (await fetch(`${base}/api/containers/settings`, { method: 'PUT', headers: auth, body: JSON.stringify({ enabled: true }) })).json()) as { helpers: unknown[] };
    expect(again.helpers).toHaveLength(1);
  });
});

describe('settings written by the version without a login', () => {
  /** The shape of config.json before the login and the container switch existed. */
  function oldSettings(dataDir: string) {
    const secret = 'old-install-secret';
    return import('../src/crypto').then(({ SecretBox }) => {
      const box = new SecretBox(secret);
      fs.writeFileSync(
        path.join(dataDir, 'config.json'),
        JSON.stringify({
          version: 1,
          instances: [
            { id: 'aaaa1111', type: 'sonarr', name: 'Sonarr', baseUrl: 'http://192.168.1.20:8989', enabled: true, order: 0, apiKeyEnc: box.encrypt('sonarr-key'), options: {} },
            { id: 'bbbb2222', type: 'agent', name: 'Media agent', baseUrl: 'http://192.168.1.20:8456', enabled: true, order: 1, apiKeyEnc: box.encrypt('fixed-agent-token-0123456789'), options: {} },
            { id: 'cccc3333', type: 'proxmox', name: 'pve', baseUrl: 'https://192.168.1.5:8006', enabled: true, order: 2, apiKeyEnc: box.encrypt('root@pam!x=y'), options: { insecureTls: true, protectedVmids: [201] } },
          ],
          notify: { telegramEnabled: true, telegramChatId: '-100123', telegramTokenEnc: box.encrypt('tg-token'), rules: { vpnDown: true, torrentDone: true } },
          hookToken: 'f'.repeat(32),
          pushEnabled: ['aaaa1111'],
          advisor: { settings: { goals: ['family'], answered: true, tz: 'Europe/Amsterdam', puid: '1000', pgid: '1000', dataPath: '/data', configPath: '/srv/config', network: 'media_default' }, statuses: { 'no-proxmox': { status: 'dismissed' } } },
          kv: { 'infra.portainer.protected.zzzz': ['calibre'] },
          secrets: { 'advisor.anthropicKey': box.encrypt('ai-key') },
        }),
      );
      fs.writeFileSync(path.join(dataDir, 'events.json'), JSON.stringify([{ id: 'e1', ts: 1, kind: 'info', severity: 'info', title: 'Old event' }]));
      return secret;
    });
  }

  it('loads unchanged, asks for a password, and keeps container control once there is one', async () => {
    const dataDir = tmp();
    const secret = await oldSettings(dataDir);
    const { base, login, cookieOf, built } = await start({ CONTROLARR_SECRET: secret }, dataDir);

    // Login is on; the first visit says a password is needed.
    expect(await (await fetch(`${base}/api/auth/status`)).json()).toMatchObject({ enabled: true, passwordSet: false });
    expect((await fetch(`${base}/api/instances`)).status).toBe(401);

    // Everything saved is still there and still decrypts.
    expect(built.store.list().map((i) => [i.type, i.name, i.apiKey])).toEqual([
      ['sonarr', 'Sonarr', 'sonarr-key'],
      ['agent', 'Media agent', 'fixed-agent-token-0123456789'],
      ['proxmox', 'pve', 'root@pam!x=y'],
    ]);
    expect(built.store.notifyConfig()).toMatchObject({ enabled: true, chatId: '-100123', token: 'tg-token', rules: { vpnDown: true, torrentDone: true, ipLeak: true } });
    expect(built.store.hookToken()).toBe('f'.repeat(32));
    expect(built.store.advisorSettings()).toMatchObject({ tz: 'Europe/Amsterdam', configPath: '/srv/config', goals: ['family'] });
    expect(built.store.suggestionStatuses()).toEqual({ 'no-proxmox': { status: 'dismissed' } });
    expect(built.store.kvGet('infra.portainer.protected.zzzz', [])).toEqual(['calibre']);
    expect(built.store.getSecret('advisor.anthropicKey')).toBe('ai-key');
    expect(built.store.pushEnabled().has('aaaa1111')).toBe(true);
    expect(built.store.listEvents()).toHaveLength(1);

    // A helper was already in use, so the switch counts as on, but it waits for the password.
    expect(built.up.gate?.(built.store.get('bbbb2222')!)).toMatch(/Container control is off/);
    writeAuthChange(dataDir, { passwordHash: await hashPassword(PASSWORD) });
    const cookie = cookieOf(await login(PASSWORD));
    expect(await (await fetch(`${base}/api/containers/settings`, { headers: { cookie } })).json()).toMatchObject({ enabled: true, loginOk: true, helpers: [{ id: 'bbbb2222', address: 'http://192.168.1.20:8456', local: false }] });
    expect(built.up.gate?.(built.store.get('bbbb2222')!)).toBeUndefined();
  });

  it('a helper still accepts the fixed token such a server has saved', async () => {
    const cfg = loadHelperConfig({ AGENT_TOKEN: 'fixed-agent-token-0123456789' } as NodeJS.ProcessEnv);
    const server = createServer(cfg, new Helper(cfg, fakeDocker, async () => '', () => true), new PairState(tmp()));
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1/containers`;
    expect((await fetch(url, { headers: { 'x-agent-token': 'fixed-agent-token-0123456789' } })).status).toBe(200);
    expect((await fetch(url, { headers: { 'x-agent-token': 'something-else-0123456789012' } })).status).toBe(401);
  });
});
