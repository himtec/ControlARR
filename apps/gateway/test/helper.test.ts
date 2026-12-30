import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Helper, PAIR_MAX_TRIES, PairState, ROUTES, createServer, isHelperRoute, listen, loadHelperConfig, type DockerApi } from '../src/helper/helper';
import { passthroughDenied } from '../src/passthrough-policy';

const GLUETUN_ID = 'a'.repeat(64);
const OLD_ID = 'b'.repeat(64);

function fakeDocker(state: { qbitMode: string; gluetunHealth?: string; composeLabels?: boolean }): DockerApi & { posts: string[] } {
  const posts: string[] = [];
  return {
    posts,
    async get<T>(path: string) {
      if (path.startsWith('/containers/json'))
        return [
          { Id: GLUETUN_ID, Names: ['/gluetun'], Image: 'qmcgaw/gluetun', State: 'running', Status: 'Up 2 hours (healthy)', HostConfig: { NetworkMode: 'media_default' }, Labels: { autoheal: 'False', 'com.docker.compose.project': 'media', secret_label: 'secret' } },
          { Id: 'c'.repeat(64), Names: ['/qbittorrent'], Image: 'lscr.io/linuxserver/qbittorrent', State: 'running', Status: 'Up 2 hours', HostConfig: { NetworkMode: state.qbitMode } },
          { Id: 'd'.repeat(64), Names: ['/calibre'], Image: 'calibre', State: 'running', Status: 'Up 3 days', HostConfig: {} },
          { Id: 'e'.repeat(64), Names: ['/autoheal'], Image: 'willfarrell/autoheal', State: 'running', Status: 'Up 3 days (healthy)', HostConfig: {} },
        ] as T;
      if (path.includes('/' + 'e'.repeat(64) + '/json'))
        return { Id: 'e'.repeat(64), State: { Status: 'running' }, Config: { Env: ['AUTOHEAL_CONTAINER_LABEL=all', 'AUTOHEAL_INTERVAL=5', 'TELEGRAM_TOKEN=secret-token', 'PATH=/usr/bin'] } } as T;
      if (path.includes('/gluetun/json'))
        return { Id: GLUETUN_ID, Name: '/gluetun', State: { Status: 'running', Health: { Status: state.gluetunHealth ?? 'healthy' } }, Config: { Env: ['OPENVPN_PASSWORD=secret'] } } as T;
      if (path.includes('/qbittorrent/json'))
        return {
          Id: 'c'.repeat(64),
          Name: '/qbittorrent',
          State: { Status: 'running' },
          HostConfig: { NetworkMode: state.qbitMode },
          Config: { Labels: state.composeLabels === false ? {} : { 'com.docker.compose.project.config_files': '/srv/stack/compose.yml', 'com.docker.compose.project': 'stack', 'com.docker.compose.service': 'qbit' } },
        } as T;
      throw new Error('404');
    },
    async post(path: string) {
      posts.push(path);
    },
  };
}

const cfg = loadHelperConfig({ AGENT_TOKEN: 'x'.repeat(24), PROTECTED: 'calibre,tvheadend' } as NodeJS.ProcessEnv);
const yes = () => true;

describe('helper', () => {
  it('refuses a short fixed token, and reads both the current and the older setting names', () => {
    expect(() => loadHelperConfig({ AGENT_TOKEN: 'short' } as NodeJS.ProcessEnv)).toThrow();
    expect(loadHelperConfig({} as NodeJS.ProcessEnv)).toMatchObject({ token: undefined, port: 8456, protectedNames: [] });
    expect(loadHelperConfig({ CONTROLARR_HELPER_PORT: '9000', CONTROLARR_HELPER_PROTECTED: 'a, b' } as NodeJS.ProcessEnv)).toMatchObject({ port: 9000, protectedNames: ['a', 'b'] });
    expect(loadHelperConfig({ AGENT_PORT: '9001', PROTECTED: 'c' } as NodeJS.ProcessEnv)).toMatchObject({ port: 9001, protectedNames: ['c'] });
  });

  it('lists containers without environment variables', async () => {
    const a = new Helper(cfg, fakeDocker({ qbitMode: `container:${GLUETUN_ID}` }));
    const list = await a.containers();
    expect(JSON.stringify(list)).not.toContain('secret');
    expect(list.find((c) => c.name === 'gluetun')?.health).toBe('healthy');
    expect(list.find((c) => c.name === 'calibre')).toMatchObject({ protected: true, canRestart: false });
    // autoheal exposes only its AUTOHEAL_* settings
    expect(list.find((c) => c.name === 'autoheal')?.autoheal).toEqual({ AUTOHEAL_CONTAINER_LABEL: 'all', AUTOHEAL_INTERVAL: '5' });
    expect(JSON.stringify(list)).not.toContain('secret-token');
    expect(list.find((c) => c.name === 'sonarr')).toBeUndefined();
    // only the autoheal label leaves the agent
    expect(list.find((c) => c.name === 'gluetun')?.autohealLabel).toBe('False');
    expect(list.find((c) => c.name === 'calibre')?.autohealLabel).toBeNull();
    expect(JSON.stringify(list)).not.toContain('com.docker.compose.project');
  });

  it('detects a detached qBittorrent', async () => {
    expect((await new Helper(cfg, fakeDocker({ qbitMode: `container:${GLUETUN_ID}` })).coupling()).attached).toBe(true);
    expect((await new Helper(cfg, fakeDocker({ qbitMode: `container:${OLD_ID}` })).coupling()).attached).toBe(false);
  });

  it('refuses to restart protected containers', async () => {
    const d = fakeDocker({ qbitMode: '' });
    const a = new Helper(cfg, d);
    await expect(a.restart('calibre')).rejects.toThrow(/protected/);
    await a.restart('qbittorrent');
    expect(d.posts).toEqual(['/containers/qbittorrent/restart?t=15']);
  });

  it('re-attaches qBittorrent with compose --no-deps and verifies', async () => {
    const state = { qbitMode: `container:${OLD_ID}` };
    const calls: string[][] = [];
    const a = new Helper(cfg, fakeDocker(state), async (_cmd, args) => {
      calls.push(args);
      if (args[0] === 'compose') state.qbitMode = `container:${GLUETUN_ID}`;
      if (args[0] === 'exec') return '203.0.113.4';
      return '';
    }, yes);
    const r = await a.recreateQbit();
    // File, project and service come from the labels Docker Compose put on the container.
    expect(calls[0]).toEqual(['compose', '-f', '/srv/stack/compose.yml', '-p', 'stack', 'up', '-d', '--force-recreate', '--no-deps', 'qbit']);
    expect(r).toMatchObject({ ok: true, attached: true, gluetunIp: '203.0.113.4', qbitIp: '203.0.113.4' });
  }, 10_000);

  it('will not recreate while Gluetun is unhealthy', async () => {
    const a = new Helper(cfg, fakeDocker({ qbitMode: '', gluetunHealth: 'starting' }), async () => '');
    await expect(a.recreateQbit()).rejects.toThrow(/not healthy/);
  });

  it('uses explicit compose settings when given, and explains what is missing otherwise', async () => {
    const calls: string[][] = [];
    const exec = async (_c: string, args: string[]) => (calls.push(args), '');
    const fixed = loadHelperConfig({ COMPOSE_FILE: '/opt/media/docker-compose.yml', QBIT_SERVICE: 'qbittorrent' } as NodeJS.ProcessEnv);
    await new Helper(fixed, fakeDocker({ qbitMode: '' }), exec, yes).recreateQbit();
    expect(calls[0]).toEqual(['compose', '-f', '/opt/media/docker-compose.yml', 'up', '-d', '--force-recreate', '--no-deps', 'qbittorrent']);
    // Compose file not mounted into the container.
    await expect(new Helper(cfg, fakeDocker({ qbitMode: '' }), exec, () => false).recreateQbit()).rejects.toThrow(/not visible/);
    // Container not created by Compose at all.
    await expect(new Helper(cfg, fakeDocker({ qbitMode: '', composeLabels: false }), exec, yes).recreateQbit()).rejects.toThrow(/not started by Docker Compose/);
  }, 10_000);

  it('never restarts its own container', async () => {
    const d = fakeDocker({ qbitMode: '' });
    const self = new Helper(cfg, d, async () => '', yes, 'c'.repeat(12));
    expect((await self.containers()).find((c) => c.name === 'qbittorrent')).toMatchObject({ protected: true, canRestart: false });
    await expect(self.restart('qbittorrent')).rejects.toThrow(/ControlARR itself/);
    expect(d.posts).toEqual([]);
  });

  it('rejects requests without the token', async () => {
    const server = createServer(cfg, new Helper(cfg, fakeDocker({ qbitMode: '' })));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const port = (server.address() as { port: number }).port;
    expect((await fetch(`http://127.0.0.1:${port}/v1/containers`)).status).toBe(401);
    expect((await fetch(`http://127.0.0.1:${port}/v1/containers`, { headers: { 'x-agent-token': 'x'.repeat(24) } })).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
    server.close();
  });

  describe('fixed action list', () => {
    const start = async (pair?: PairState) => {
      const d = fakeDocker({ qbitMode: '' });
      const server = createServer(cfg, new Helper(cfg, d, async () => '', yes), pair);
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const call = (method: string, p: string, token = 'x'.repeat(24)) => fetch(base + p, { method, headers: { 'x-agent-token': token } });
      return { server, d, call, base };
    };

    it('is exactly four actions', () => {
      expect(ROUTES.map((r) => `${r.method} ${r.path.source}`)).toEqual([
        'GET ^\\/v1\\/containers$',
        'GET ^\\/v1\\/coupling$',
        'POST ^\\/v1\\/actions\\/restart\\/([\\w.-]{1,64})$',
        'POST ^\\/v1\\/actions\\/recreate-qbittorrent$',
      ]);
    });

    it('answers 404 to everything else, with a valid token, and never calls Docker for it', async () => {
      const { server, d, call } = await start();
      const others: Array<[string, string]> = [
        ['POST', '/v1/containers'],
        ['DELETE', '/v1/containers'],
        ['GET', '/v1/actions/restart/sonarr'],
        ['POST', '/v1/actions/stop/sonarr'],
        ['POST', '/v1/actions/remove/sonarr'],
        ['POST', '/v1/actions/exec'],
        ['POST', '/v1/actions/pull/sonarr'],
        ['POST', '/v1/actions/restart/a%2F..%2Fb'],
        ['POST', '/v1/actions/restart/sonarr/extra'],
        ['GET', '/containers/json'],
        ['POST', '/containers/sonarr/kill'],
        ['GET', '/v1/containers/sonarr/logs'],
        ['GET', '/v1/images'],
        ['PUT', '/v1/coupling'],
      ];
      for (const [m, p] of others) expect([m, p, (await call(m, p)).status]).toEqual([m, p, 404]);
      expect(d.posts).toEqual([]);
      expect((await call('POST', '/v1/actions/restart/sonarr', 'wrong-token-wrong-token-1')).status).toBe(401);
      server.close();
    });

    it('is also all the gateway will forward to a helper', () => {
      expect(passthroughDenied('agent', 'v1/containers', 'GET')).toBeUndefined();
      expect(passthroughDenied('agent', 'v1/actions/restart/sonarr', 'POST')).toBeUndefined();
      expect(passthroughDenied('agent', 'v1/actions/restart/sonarr', 'GET')).toBeTruthy();
      expect(passthroughDenied('agent', 'v1/pair', 'POST')).toBeTruthy();
      expect(passthroughDenied('agent', 'health', 'GET')).toBeTruthy();
      expect(isHelperRoute('POST', '/v1/actions/stop/sonarr')).toBe(false);
    });
  });

  describe('pairing with a one-time code', () => {
    const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'controlarr-helper-'));
    const paired = loadHelperConfig({} as NodeJS.ProcessEnv);
    const start = async (pair: PairState) => {
      const server = createServer(paired, new Helper(paired, fakeDocker({ qbitMode: '' }), async () => '', yes), pair);
      await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
      const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      const pairCall = (code: string) => fetch(`${base}/v1/pair`, { method: 'POST', body: JSON.stringify({ code }) });
      return { server, base, pairCall };
    };

    it('trades the code for a token once, and the token then works', async () => {
      const pair = new PairState(dir());
      const { server, base, pairCall } = await start(pair);
      expect((await fetch(`${base}/v1/containers`)).status).toBe(401);
      const code = pair.newCode();
      expect(code).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      // Typed in lower case and without the dash still counts.
      const res = await pairCall(code.toLowerCase().replace('-', ' '));
      expect(res.status).toBe(200);
      const { token } = (await res.json()) as { token: string };
      expect(token.length).toBeGreaterThan(30);
      expect((await fetch(`${base}/v1/containers`, { headers: { 'x-agent-token': token } })).status).toBe(200);
      // The code is used up.
      expect((await pairCall(code)).status).toBe(409);
      // Only a hash of the token is on disk.
      expect(fs.readFileSync(path.join((pair as unknown as { file: string }).file), 'utf8')).not.toContain(token);
      pair.unpairAll();
      expect((await fetch(`${base}/v1/containers`, { headers: { 'x-agent-token': token } })).status).toBe(401);
      server.close();
    });

    it('gives up on a code after a few wrong guesses', async () => {
      const pair = new PairState(dir());
      const { server, pairCall } = await start(pair);
      const code = pair.newCode();
      for (let i = 1; i < PAIR_MAX_TRIES; i++) expect((await pairCall('AAAA-AAAA')).status).toBe(403);
      expect((await pairCall('AAAA-AAAA')).status).toBe(410);
      // Even the right code is dead now.
      expect((await pairCall(code)).status).toBe(409);
      server.close();
    });

    it('lets a code expire', async () => {
      let now = 1_000_000;
      const pair = new PairState(dir(), () => now);
      const code = pair.newCode();
      now += 16 * 60_000;
      expect(pair.redeem(code)).toMatchObject({ status: 410 });
    });

    it('has no pairing and no token on the local socket, which only its group can open', async () => {
      const sock = path.join(dir(), 'helper.sock');
      const local = { ...paired, socketPath: sock, socketGroup: process.getgid?.() };
      const server = createServer(local, new Helper(local, fakeDocker({ qbitMode: '' }), async () => '', yes));
      await listen(server, local);
      expect((fs.statSync(sock).mode & 0o777).toString(8)).toBe('660');
      const { Agent, fetch: ufetch } = await import('undici');
      const dispatcher = new Agent({ connect: { socketPath: sock } });
      expect((await ufetch('http://local-helper/v1/containers', { dispatcher })).status).toBe(200);
      expect((await ufetch('http://local-helper/v1/pair', { method: 'POST', body: '{"code":"x"}', dispatcher })).status).toBe(404);
      server.close();
    });
  });
});
