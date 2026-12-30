import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type Built } from '../src/app';
import { loadConfig } from '../src/config';
import { joinUrl } from '../src/upstream';

/** Minimal fake services for gateway tests. */
function fakeUpstreams() {
  const seen: Array<{ url: string; headers: http.IncomingHttpHeaders; body: string }> = [];
  const state = { scenario: 'ok' as 'ok' | 'leak' | 'down' };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ url: req.url!, headers: req.headers, body });
      const json = (code: number, v: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(v));
      };
      const u = req.url!;
      // Sonarr
      if (u.startsWith('/api/v3/')) {
        if (req.headers['x-api-key'] !== 'good') return json(401, { message: 'Unauthorized' });
        if (u.startsWith('/api/v3/system/status')) return json(200, { appName: 'Sonarr', version: '4.0.0' });
        return json(200, []);
      }
      // qBittorrent
      if (u === '/api/v2/auth/login') {
        if (body.includes('password=pw')) {
          res.writeHead(200, { 'set-cookie': 'SID=abc; HttpOnly' });
          return res.end('Ok.');
        }
        return res.end('Fails.');
      }
      if (u.startsWith('/api/v2/')) {
        if (!String(req.headers.cookie).includes('SID=abc')) {
          res.writeHead(403);
          return res.end('Forbidden');
        }
        if (u.startsWith('/api/v2/sync/maindata'))
          return json(200, { rid: 1, full_update: true, torrents: {}, server_state: { dl_info_speed: 5, up_info_speed: 1, last_external_address_v4: state.scenario === 'leak' ? '1.1.1.1' : '9.9.9.9' } });
        if (u.startsWith('/api/v2/app/version')) {
          res.writeHead(200);
          return res.end('v5.0.0');
        }
        res.writeHead(200);
        return res.end('');
      }
      // Gluetun
      if (u.startsWith('/v1/')) {
        if (req.headers['x-api-key'] !== 'gk') return json(401, {});
        if (u === '/v1/vpn/status') return json(200, { status: state.scenario === 'down' ? 'stopped' : 'running' });
        if (u === '/v1/publicip/ip') return json(200, { public_ip: '9.9.9.9', country: 'Netherlands' });
        if (u.startsWith('/v1/portforward')) return json(200, { port: 0 });
      }
      json(404, {});
    });
  });
  return { server, seen, state };
}

let built: Built;
let base: string;
let up: ReturnType<typeof fakeUpstreams>;
let upUrl: string;
const ids: Record<string, string> = {};

const W = { 'x-controlarr': '1', 'content-type': 'application/json' };

beforeAll(async () => {
  up = fakeUpstreams();
  await new Promise<void>((r) => up.server.listen(0, '127.0.0.1', () => r()));
  upUrl = `http://127.0.0.1:${(up.server.address() as { port: number }).port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'controlarr-app-'));
  const config = { ...loadConfig({ CONTROLARR_DATA: dataDir, CONTROLARR_AUTH: 'off', CONTROLARR_ALLOWED_NETWORKS: '127.0.0.1/32,::1/128', CONTROLARR_WEB_DIR: '/nonexistent' } as NodeJS.ProcessEnv), port: 0 };
  built = await buildApp({ config, startMonitor: false, logger: false });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  for (const [type, extra] of [
    ['sonarr', { apiKey: 'good' }],
    ['qbittorrent', { username: 'admin', password: 'pw' }],
    ['gluetun', { apiKey: 'gk' }],
  ] as const) {
    const res = await fetch(`${base}/api/instances`, { method: 'POST', headers: W, body: JSON.stringify({ type, name: type, baseUrl: upUrl, ...extra }) });
    ids[type] = ((await res.json()) as { id: string }).id;
  }
});

afterAll(async () => {
  await built.app.close();
  up.server.close();
});

describe('joinUrl', () => {
  it('never changes origin', () => {
    expect(new URL(joinUrl('http://10.0.0.5:8989', '//evil.com/x')).host).toBe('10.0.0.5:8989');
    expect(new URL(joinUrl('http://10.0.0.5:8989/sonarr', '/api/v3/series')).pathname).toBe('/sonarr/api/v3/series');
    expect(new URL(joinUrl('http://10.0.0.5:8989', 'http://evil.com/')).host).toBe('10.0.0.5:8989');
  });
});

describe('guards', () => {
  it('rejects writes without the X-ControlARR header', async () => {
    const res = await fetch(`${base}/api/instances`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(403);
  });

  it('rejects cross-origin writes', async () => {
    const res = await fetch(`${base}/api/notify`, { method: 'PUT', headers: { ...W, origin: 'http://evil.example' }, body: '{}' });
    expect(res.status).toBe(403);
  });

  it('rejects unknown Host names (DNS rebinding)', async () => {
    const res = await new Promise<number>((resolve) => {
      const u = new URL(base);
      http.get({ host: u.hostname, port: u.port, path: '/api/instances', headers: { host: 'evil.example' } }, (r) => resolve(r.statusCode!));
    });
    expect(res).toBe(421);
  });

  it('answers /api/health to the Docker host but guards everything else', async () => {
    const from = { remoteAddress: '172.18.0.1', headers: { host: '192.168.1.10:8455' } };
    const health = await built.app.inject({ method: 'GET', url: '/api/health', ...from });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({ ok: true });
    expect((await built.app.inject({ method: 'GET', url: '/api/instances', ...from })).statusCode).toBe(403);
    expect((await built.app.inject({ method: 'GET', url: '/api/health/../instances', ...from })).statusCode).toBe(403);
  });

  it('records alert-rule changes in Activity with the caller', async () => {
    await fetch(`${base}/api/notify`, { method: 'PUT', headers: W, body: JSON.stringify({ rules: { torrentDone: true } }) });
    // Re-sending the same value is not a change.
    await fetch(`${base}/api/notify`, { method: 'PUT', headers: W, body: JSON.stringify({ rules: { torrentDone: true } }) });
    const events = (await (await fetch(`${base}/api/events`)).json()) as { title: string; detail?: string }[];
    const audit = events.filter((e) => e.title.startsWith('Alert rules changed'));
    expect(audit).toHaveLength(1);
    expect(audit[0].title).toContain('Torrent finished on');
    expect(audit[0].detail).toContain('127.0.0.1');
    await fetch(`${base}/api/notify`, { method: 'PUT', headers: W, body: JSON.stringify({ rules: { torrentDone: false } }) });
  });

  it('allows same-origin writes', async () => {
    const res = await fetch(`${base}/api/notify`, { method: 'PUT', headers: { ...W, origin: base }, body: JSON.stringify({ telegramChatId: '42' }) });
    expect(res.status).toBe(200);
  });
});

describe('instances', () => {
  it('never returns secrets', async () => {
    const text = await (await fetch(`${base}/api/instances`)).text();
    expect(text).not.toContain('"good"');
    expect(text).not.toContain('"pw"');
    expect(text).toContain('"hasApiKey":true');
  });

  it('tests a connection and explains failures', async () => {
    const ok = await (await fetch(`${base}/api/instances/${ids.sonarr}/test`, { method: 'POST', headers: { 'x-controlarr': '1' } })).json();
    expect(ok).toMatchObject({ ok: true, version: '4.0.0' });
    const bad = await (
      await fetch(`${base}/api/instances/test`, { method: 'POST', headers: W, body: JSON.stringify({ type: 'sonarr', name: 'x', baseUrl: upUrl, apiKey: 'wrong' }) })
    ).json();
    expect(bad.ok).toBe(false);
    expect(bad.hint).toMatch(/API key/);
  });
});

describe('proxy', () => {
  it('injects the Sonarr API key server-side', async () => {
    const res = await fetch(`${base}/api/i/${ids.sonarr}/api/v3/system/status`);
    expect(res.status).toBe(200);
    expect(up.seen.at(-1)!.headers['x-api-key']).toBe('good');
  });

  it('logs into qBittorrent and forwards form posts with CSRF headers', async () => {
    const res = await fetch(`${base}/api/i/${ids.qbittorrent}/api/v2/torrents/stop`, {
      method: 'POST',
      headers: { 'x-controlarr': '1', 'content-type': 'application/x-www-form-urlencoded' },
      body: 'hashes=all',
    });
    expect(res.status).toBe(200);
    const last = up.seen.at(-1)!;
    expect(last.body).toBe('hashes=all');
    expect(last.headers.cookie).toContain('SID=abc');
    expect(last.headers.referer).toBe(`${upUrl}/`);
  });

  it('does not forward browser cookies or origin', async () => {
    await fetch(`${base}/api/i/${ids.sonarr}/api/v3/series`, { headers: { cookie: 'mine=1' } });
    expect(up.seen.at(-1)!.headers.cookie).toBeUndefined();
  });

  it('keeps crafted paths on the service origin', async () => {
    const before = up.seen.length;
    const res = await fetch(`${base}/api/i/${ids.sonarr}/%2F%2Fevil.example/x`);
    // Refused outright: nothing is sent anywhere.
    expect(res.status).toBe(403);
    expect(up.seen.length).toBe(before);
  });
});

describe('VPN coupling', () => {
  it('reports a match when qBittorrent and Gluetun share the IP', async () => {
    await built.monitor.fast();
    const v = await (await fetch(`${base}/api/vpn/${ids.gluetun}`)).json();
    expect(v).toMatchObject({ state: 'running', publicIp: '9.9.9.9', forwardedPort: null });
    expect(v.coupling).toMatchObject({ qbitReachable: true, qbitIp: '9.9.9.9', match: true });
  });

  it('raises one leak event after two mismatching checks', async () => {
    up.state.scenario = 'leak';
    await built.monitor.fast();
    await built.monitor.slow();
    await built.monitor.slow();
    await built.monitor.slow();
    const events = (await (await fetch(`${base}/api/events`)).json()) as Array<{ kind: string }>;
    expect(events.filter((e) => e.kind === 'ip_leak')).toHaveLength(1);
    up.state.scenario = 'ok';
  });

  it('raises a VPN-down event on transition', async () => {
    await built.monitor.slow();
    up.state.scenario = 'down';
    await built.monitor.slow();
    const events = (await (await fetch(`${base}/api/events`)).json()) as Array<{ kind: string }>;
    expect(events.some((e) => e.kind === 'vpn_down')).toBe(true);
    up.state.scenario = 'ok';
  });
});

describe('passthrough policy', async () => {
  const { passthroughDenied } = await import('../src/passthrough-policy');
  it('closes secret-bearing services and endpoints', () => {
    expect(passthroughDenied('sabnzbd', 'api')).toBeTruthy();
    expect(passthroughDenied('portainer', 'api/endpoints')).toBeTruthy();
    expect(passthroughDenied('qbittorrent', 'api/v2/app/preferences')).toBeTruthy();
    expect(passthroughDenied('sonarr', 'api/v3/config/host')).toBeTruthy();
    expect(passthroughDenied('qbittorrent', 'api/v2/torrents/info')).toBeUndefined();
    expect(passthroughDenied('sonarr', 'api/v3/series')).toBeUndefined();
  });
});
