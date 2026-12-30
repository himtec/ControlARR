import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp, type Built } from '../src/app';
import { loadConfig } from '../src/config';
import { GuessLimiter } from '../src/auth';
import { cleanSubPath, passthroughDenied } from '../src/passthrough-policy';
import { joinUrl } from '../src/upstream';

const PASSWORD = 'correct horse battery';
const W = { 'content-type': 'application/json', 'x-controlarr': '1' };

const open: Built[] = [];
const servers: http.Server[] = [];
afterEach(async () => {
  for (const b of open.splice(0)) await b.app.close();
  for (const s of servers.splice(0)) s.close();
});

async function start(env: Record<string, string> = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'controlarr-hard-'));
  const config = {
    ...loadConfig({
      CONTROLARR_DATA: dataDir,
      CONTROLARR_ALLOWED_NETWORKS: '127.0.0.1/32,::1/128',
      CONTROLARR_WEB_DIR: '/nonexistent',
      CONTROLARR_HELPER_SOCKET: path.join(dataDir, 'no-helper.sock'),
      CONTROLARR_INITIAL_PASSWORD: PASSWORD,
      ...env,
    }),
    port: 0,
  };
  const built = await buildApp({ config, logger: false, startMonitor: false, auth: { wrongDelayMs: 0 } });
  open.push(built);
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  const port = (built.app.server.address() as { port: number }).port;
  const base = `http://127.0.0.1:${port}`;
  const login = (password: string, client: 'browser' | 'app' = 'browser') =>
    fetch(`${base}/api/auth/login`, { method: 'POST', headers: W, body: JSON.stringify({ password, client }) });
  const signIn = async () => (await login(PASSWORD)).headers.getSetCookie()[0].split(';')[0];
  return { built, base, port, login, signIn };
}

/** Sends a request line exactly as written (fetch would tidy the path first). Returns the status code. */
function raw(port: number, method: string, target: string, headers: Record<string, string> = {}, body = ''): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1');
    let data = '';
    socket.on('data', (c) => (data += c));
    socket.on('error', reject);
    socket.on('close', () => resolve(Number(/^HTTP\/1\.1 (\d{3})/.exec(data)?.[1] ?? 0)));
    const all = { host: `127.0.0.1:${port}`, connection: 'close', ...(body ? { 'content-length': String(Buffer.byteLength(body)) } : {}), ...headers };
    socket.write(`${method} ${target} HTTP/1.1\r\n${Object.entries(all).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n${body}`);
  });
}

/** A stand-in service that records what it is sent. */
async function fakeService() {
  const seen: Array<{ url: string; headers: http.IncomingHttpHeaders }> = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url!, headers: req.headers });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ appName: 'Sonarr', version: '4.0.0' }));
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { seen, url: `http://127.0.0.1:${(server.address() as { port: number }).port}` };
}

describe('the login cannot be walked around with an unusual request line', () => {
  it('asks for a session however the path is written', async () => {
    const { base, port } = await start();
    expect((await fetch(`${base}/api/instances`)).status).toBe(401);
    // Percent-encoded letters: the router decodes them, so the login check must look at the route.
    for (const p of ['/%61pi/instances', '/ap%69/events', '/%61%70%69/overview', '/api/%69nstances', '/api%2Finstances']) {
      const status = await raw(port, 'GET', p);
      expect([p, status === 401 || status === 404]).toEqual([p, true]);
    }
    // An absolute request target, as a proxy would send it.
    expect(await raw(port, 'GET', `http://127.0.0.1:${port}/api/events`)).toBe(401);
    expect(await raw(port, 'GET', `http://127.0.0.1:${port}/%61pi/events`)).toBe(401);
    // A path that matches no route at all is treated as private too.
    expect(await raw(port, 'GET', '/nothing-here')).toBe(401);
  });

  it('refuses writes without a session, encoded or not', async () => {
    const { port, built } = await start();
    const body = JSON.stringify({ type: 'sonarr', name: 'x', baseUrl: 'http://192.168.1.10:8989', apiKey: 'k' });
    for (const p of ['/%61pi/instances', `http://127.0.0.1:${port}/api/instances`]) {
      expect([p, await raw(port, 'POST', p, W, body)]).toEqual([p, 401]);
    }
    expect(await raw(port, 'PUT', '/%61pi/containers/settings', W, JSON.stringify({ enabled: true }))).toBe(401);
    expect(built.store.list()).toHaveLength(0);
  });

  it('keeps the cross-site check on an encoded path for a signed-in browser', async () => {
    const { port, signIn, built } = await start();
    const cookie = await signIn();
    const body = JSON.stringify({ type: 'sonarr', name: 'x', baseUrl: 'http://192.168.1.10:8989', apiKey: 'k' });
    // No X-ControlARR header: this is what a form on another website could send.
    expect(await raw(port, 'POST', '/%61pi/instances', { cookie, 'content-type': 'application/json' }, body)).toBe(403);
    expect(await raw(port, 'POST', '/%61pi/instances', { cookie, ...W, origin: 'http://evil.example' }, body)).toBe(403);
    expect(built.store.list()).toHaveLength(0);
    expect(await raw(port, 'POST', '/%61pi/instances', { cookie, ...W }, body)).toBe(201);
  });

  it('leaves health and the sign-in page reachable', async () => {
    const { base, port } = await start();
    expect((await fetch(`${base}/api/health`)).status).toBe(200);
    expect((await fetch(`${base}/api/auth/status`)).status).toBe(200);
    // Only the plain spelling of the health route skips the network checks; it still answers.
    expect(await raw(port, 'GET', '/%61pi/health')).toBe(200);
    // Health is read-only.
    expect(await raw(port, 'POST', '/api/health', W, '{}')).not.toBe(200);
  });

  it('accepts the picture token only under its literal name', async () => {
    const { base, port, login } = await start();
    const { imageToken } = (await (await login(PASSWORD, 'app')).json()) as { imageToken: string };
    expect((await fetch(`${base}/api/overview?_img=${imageToken}`)).status).toBe(401);
    expect(await raw(port, 'GET', `/api/i/none/x.png?%5Fimg=${imageToken}`)).toBe(401);
    // With the literal name it gets as far as "no such service".
    expect(await raw(port, 'GET', `/api/i/none/x.png?_img=${imageToken}`)).toBe(404);
    // Encoding the route does not widen what the token opens.
    expect(await raw(port, 'GET', `/%61pi/instances?_img=${imageToken}`)).toBe(401);
  });
});

describe('a stored key only goes to the server it was saved for', () => {
  it('does not reuse a saved key when testing a different address', async () => {
    const real = await fakeService();
    const other = await fakeService();
    const { base, signIn } = await start();
    const headers = { ...W, cookie: await signIn() };
    const created = (await (await fetch(`${base}/api/instances`, { method: 'POST', headers, body: JSON.stringify({ type: 'sonarr', name: 'Sonarr', baseUrl: real.url, apiKey: 'saved-key' }) })).json()) as { id: string };

    // Same address, no key in the form: the saved key is used.
    const same = await fetch(`${base}/api/instances/test?id=${created.id}`, { method: 'POST', headers, body: JSON.stringify({ type: 'sonarr', name: 'Sonarr', baseUrl: real.url }) });
    expect(same.status).toBe(200);
    expect(real.seen.at(-1)!.headers['x-api-key']).toBe('saved-key');

    // Another address or another type: refused before anything is sent.
    for (const input of [
      { type: 'sonarr', name: 'x', baseUrl: other.url },
      { type: 'tautulli', name: 'x', baseUrl: real.url },
    ]) {
      const before = real.seen.length;
      const res = await fetch(`${base}/api/instances/test?id=${created.id}`, { method: 'POST', headers, body: JSON.stringify(input) });
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/Enter the API key or password again/);
      expect(real.seen.length).toBe(before);
    }
    expect(other.seen).toHaveLength(0);

    // Typing the key again works for a new address.
    const typed = await fetch(`${base}/api/instances/test?id=${created.id}`, { method: 'POST', headers, body: JSON.stringify({ type: 'sonarr', name: 'x', baseUrl: other.url, apiKey: 'typed' }) });
    expect(typed.status).toBe(200);
    expect(other.seen.at(-1)!.headers['x-api-key']).toBe('typed');
  });

  it('does not keep a saved key when the address is changed', async () => {
    const real = await fakeService();
    const other = await fakeService();
    const { base, signIn, built } = await start();
    const headers = { ...W, cookie: await signIn() };
    const created = (await (await fetch(`${base}/api/instances`, { method: 'POST', headers, body: JSON.stringify({ type: 'sonarr', name: 'Sonarr', baseUrl: real.url, apiKey: 'saved-key' }) })).json()) as { id: string };
    const put = (body: object) => fetch(`${base}/api/instances/${created.id}`, { method: 'PUT', headers, body: JSON.stringify(body) });

    expect((await put({ type: 'sonarr', name: 'Sonarr', baseUrl: other.url })).status).toBe(400);
    expect(built.store.get(created.id)!.baseUrl).toBe(real.url);
    // A new name, or a different URL base on the same server, keeps the key.
    expect((await put({ type: 'sonarr', name: 'Renamed', baseUrl: `${real.url}/sonarr` })).status).toBe(200);
    expect(built.store.get(created.id)!.apiKey).toBe('saved-key');
    expect((await put({ type: 'sonarr', name: 'Moved', baseUrl: other.url, apiKey: 'new-key' })).status).toBe(200);
    expect(built.store.get(created.id)).toMatchObject({ baseUrl: other.url, apiKey: 'new-key' });
  });
});

describe('the passthrough only forwards what the web app uses', () => {
  it('refuses paths that a second parser could read differently', () => {
    for (const p of ['api/v3/x/../config/host', 'api/v3/./config/host', 'api\\v3\\config\\host', 'api/v2/app/preferences?x', 'api/v3/series#x', 'api/v3/%2e%2e/config', 'api//v3/series', 'api/v3/\u0000']) {
      expect([p, cleanSubPath(p)]).toEqual([p, undefined]);
    }
    expect(cleanSubPath('/api/v3/series/12')).toBe('api/v3/series/12');
    expect(cleanSubPath('photo/:/transcode')).toBe('photo/:/transcode');
  });

  it('opens each type for its own calls only', () => {
    const open: Array<[Parameters<typeof passthroughDenied>[0], string, string, string?]> = [
      ['sonarr', 'api/v3/series', 'GET'],
      ['sonarr', 'api/v3/command', 'POST'],
      ['radarr', 'api/v3/movie/12', 'DELETE'],
      ['lidarr', 'api/v1/artist/lookup', 'GET'],
      ['prowlarr', 'api/v1/indexer/testall', 'POST'],
      ['sonarr', 'MediaCover/12/poster-250.jpg', 'GET'],
      ['qbittorrent', 'api/v2/torrents/add', 'POST'],
      ['qbittorrent', 'api/v2/transfer/toggleSpeedLimitsMode', 'POST'],
      ['plex', 'photo/:/transcode', 'GET'],
      ['jellyfin', 'Items/abc123/Images/Primary', 'GET'],
      ['audiobookshelf', 'api/items/li_1/cover', 'GET'],
      ['tautulli', 'api/v2', 'GET', 'cmd=pms_image_proxy&img=%2Fx&width=240'],
      ['tdarr', 'api/v2/update-node', 'POST'],
    ];
    for (const [type, p, method, qs] of open) expect([type, p, passthroughDenied(type, p, method, new URLSearchParams(qs))]).toEqual([type, p, undefined]);

    const closed: Array<[Parameters<typeof passthroughDenied>[0], string, string, string?]> = [
      // Places where a service hands out its own key or other passwords.
      ['sonarr', 'api/v3/config/host', 'GET'],
      ['sonarr', 'API/V3/Config/Host/1', 'GET'],
      ['sonarr', 'initialize.json', 'GET'],
      ['radarr', 'backup/manual/radarr_backup.zip', 'GET'],
      ['qbittorrent', 'api/v2/app/preferences', 'GET'],
      ['qbittorrent', 'api/v2/app/setPreferences', 'POST'],
      ['tautulli', 'api/v2', 'GET', 'cmd=get_settings'],
      ['tautulli', 'api/v2', 'GET', 'cmd=pms_image_proxy&cmd=get_settings'],
      ['tautulli', 'api/v2', 'GET', 'cmd=pms_image_proxy;cmd=get_settings'],
      ['tautulli', 'api/v2', 'GET', 'x=1;cmd=get_settings&cmd=pms_image_proxy'],
      ['tautulli', 'api/v2', 'GET', 'cmd=pms_image_proxy&CMD=get_settings'],
      // A path that a second parser would trim to a closed one.
      ['sonarr', 'api/v3/config/host ', 'GET'],
      ['sonarr', 'api/v3/config/host.', 'GET'],
      ['sonarr', 'api/v3/config/host;x', 'GET'],
      ['sonarr', 'api/v3/config/host\u200b', 'GET'],
      ['sonarr', 'api/v3/config/host.jpg', 'GET'],
      // Calls the web app never makes: these can show or send keys the service holds.
      ['sonarr', 'api/v3/config/ui', 'GET'],
      ['sonarr', 'api/v3/notification', 'GET'],
      ['sonarr', 'api/v3/downloadclient/test', 'POST'],
      ['sonarr', 'api/v3/indexer/test', 'POST'],
      ['sonarr', 'api/v3/system/backup/restore/upload', 'POST'],
      ['sonarr', 'api/v3/log/file/sonarr.txt', 'GET'],
      ['prowlarr', 'api/v1/applications/test', 'POST'],
      ['prowlarr', 'api/v1/applications/1', 'PUT'],
      ['prowlarr', 'api/v1/downloadclient', 'POST'],
      ['plex', 'photo/:/transcode', 'POST'],
      ['plex', 'library/sections', 'GET'],
      ['jellyfin', 'System/Configuration', 'GET'],
      ['tdarr', 'api/v2/update-node', 'GET'],
      // Types the gateway reads through its own routes.
      ['proxmox', 'api2/json/nodes/pve/qemu/100/status/stop', 'POST'],
      ['overseerr', 'api/v1/settings/main', 'GET'],
      ['bazarr', 'api/system/settings', 'GET'],
      ['portainer', 'api/endpoints', 'GET'],
      ['gluetun', 'v1/vpn/settings', 'GET'],
      ['immich', 'api/api-keys', 'GET'],
    ];
    for (const [type, p, method, qs] of closed) expect([type, p, typeof passthroughDenied(type, p, method, new URLSearchParams(qs))]).toEqual([type, p, 'string']);

    // A picture token opens pictures and nothing else.
    const pic = (type: Parameters<typeof passthroughDenied>[0], p: string, method = 'GET', qs = '') => passthroughDenied(type, p, method, new URLSearchParams(qs), true);
    expect(pic('sonarr', 'MediaCover/12/poster-250.jpg')).toBeUndefined();
    expect(pic('plex', 'photo/:/transcode')).toBeUndefined();
    expect(pic('tautulli', 'api/v2', 'GET', 'cmd=pms_image_proxy&img=%2Fx')).toBeUndefined();
    for (const [type, p, method] of [['sonarr', 'api/v3/series', 'GET'], ['sonarr', 'api/v3/release', 'GET'], ['qbittorrent', 'api/v2/torrents/info', 'GET'], ['qbittorrent', 'api/v2/torrents/pause', 'GET'], ['agent', 'v1/containers', 'GET'], ['sonarr', 'MediaCover/12/poster-250.jpg', 'POST']] as const)
      expect([type, p, typeof pic(type, p, method)]).toEqual([type, p, 'string']);
  });

  it('applies the rules to the request as the service would read it', async () => {
    const service = await fakeService();
    const { base, port, signIn } = await start();
    const cookie = await signIn();
    const headers = { ...W, cookie };
    const { id } = (await (await fetch(`${base}/api/instances`, { method: 'POST', headers, body: JSON.stringify({ type: 'sonarr', name: 'Sonarr', baseUrl: service.url, apiKey: 'k' }) })).json()) as { id: string };

    expect(await raw(port, 'GET', `/api/i/${id}/api/v3/series`, { cookie })).toBe(200);
    const before = service.seen.length;
    for (const p of ['api/v3/x/../config/host', 'api/v3/./config/host', 'api%5Cv3%5Cconfig%5Chost', 'api/v3/x/%2e%2e/config/host', 'api/v3/x/%252e%252e/config/host', 'initialize.json', '%2F%2Fevil.example/x', 'api/v3/config/host%3Fx', 'api/v3/config/host%20', 'api/v3/config/host%09', 'api/v3/config/host.', 'api/v3/config/host;x', 'api/v3/config/host%E2%80%8B', 'api/v3/notification', 'api/v3/system/backup']) {
      expect([p, await raw(port, 'GET', `/api/i/${id}/${p}`, { cookie })]).toEqual([p, 403]);
    }
    expect(service.seen.length).toBe(before);
  });

  it('never sends anything but a picture request for a picture token', async () => {
    const service = await fakeService();
    const { base, port, signIn, built } = await start();
    const cookie = await signIn();
    const { id } = (await (await fetch(`${base}/api/instances`, { method: 'POST', headers: { ...W, cookie }, body: JSON.stringify({ type: 'sonarr', name: 'Sonarr', baseUrl: service.url, apiKey: 'k' }) })).json()) as { id: string };
    const app = (await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: W, body: JSON.stringify({ password: PASSWORD, client: 'app' }) })).json()) as { imageToken: string };
    expect(app.imageToken).toBeTruthy();
    const before = service.seen.length;
    for (const p of ['api/v3/system/status', 'api/v3/series', 'api/v3/release?seriesId=1', 'api/v3/command'])
      expect([p, await raw(port, 'GET', `/api/i/${id}/${p}${p.includes('?') ? '&' : '?'}_img=${app.imageToken}`)]).toEqual([p, 401]);
    expect(service.seen.length).toBe(before);
    // A picture path is sent on, without the token.
    await raw(port, 'GET', `/api/i/${id}/MediaCover/1/poster.jpg?_img=${app.imageToken}`);
    expect(service.seen.length).toBe(before + 1);
    expect(service.seen.at(-1)!.url).toBe('/MediaCover/1/poster.jpg');
    void built;
  });

  it('marks forwarded answers so a service page cannot run inside ControlARR', async () => {
    const service = await fakeService();
    const { base, signIn } = await start();
    const headers = { ...W, cookie: await signIn() };
    const { id } = (await (await fetch(`${base}/api/instances`, { method: 'POST', headers, body: JSON.stringify({ type: 'sonarr', name: 'Sonarr', baseUrl: service.url, apiKey: 'k' }) })).json()) as { id: string };
    const res = await fetch(`${base}/api/i/${id}/api/v3/series`, { headers });
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('keeps a request below the URL base of the service', () => {
    expect(joinUrl('http://192.168.1.10/sonarr', '/api/v3/series')).toBe('http://192.168.1.10/sonarr/api/v3/series');
    expect(() => joinUrl('http://192.168.1.10/sonarr', '/../radarr/api/v3/movie')).toThrow(/URL base/);
    expect(() => joinUrl('http://192.168.1.10/sonarr', '//evil.example/x')).not.toThrow();
    expect(new URL(joinUrl('http://192.168.1.10/sonarr', '//evil.example/x')).host).toBe('192.168.1.10');
  });
});

describe('wrong guesses cannot be raced or used to lock others out', () => {
  it('checks parallel guesses one at a time', async () => {
    const { login, built } = await start();
    const results = await Promise.all(Array.from({ length: 40 }, () => login('wrong password').then((r) => r.status)));
    // Two free guesses and the one that starts the wait are checked; the rest are turned away.
    expect(results.filter((s) => s === 401)).toHaveLength(3);
    expect(results.filter((s) => s === 429)).toHaveLength(37);
    expect(built.store.listEvents().filter((e) => e.title === 'Wrong password at login')).toHaveLength(3);
  });

  it('counts wrong passwords on the other password checks too', async () => {
    const { base, signIn, login } = await start();
    const cookie = await signIn();
    const headers = { ...W, cookie };
    const change = () => fetch(`${base}/api/auth/password`, { method: 'POST', headers, body: JSON.stringify({ current: 'not the password', next: 'another long password' }) }).then((r) => r.status);
    const toggle = () => fetch(`${base}/api/auth/enabled`, { method: 'PUT', headers, body: JSON.stringify({ enabled: false, password: 'not the password' }) }).then((r) => r.status);
    const results = await Promise.all([...Array.from({ length: 15 }, change), ...Array.from({ length: 15 }, toggle)]);
    expect(results.filter((s) => s === 400)).toHaveLength(3);
    expect(results.filter((s) => s === 429)).toHaveLength(27);
    // The login is still on and the password unchanged; the right one has to wait like any other.
    expect((await login(PASSWORD)).status).toBe(429);
    expect((await fetch(`${base}/api/instances`, { headers: { cookie } })).status).toBe(200);
  });

  it('never makes other addresses wait longer than ten seconds', () => {
    const now = 0;
    const l = new GuessLimiter(() => now);
    for (let i = 0; i < 200; i++) l.wrong('loud');
    expect(l.waitMs('never-guessed')).toBe(10_000);
    expect(l.waitMs('loud')).toBe(5 * 60_000);
  });
});
