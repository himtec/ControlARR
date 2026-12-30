import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type Built } from '../src/app';
import { loadConfig } from '../src/config';
import { parseWebhook } from '../src/webhooks';

describe('parseWebhook', () => {
  it('turns a Sonarr import into an imported event', () => {
    const ev = parseWebhook('sonarr', undefined, {
      eventType: 'Download',
      isUpgrade: false,
      series: { title: 'The Glass Orbit' },
      episodes: [{ seasonNumber: 3, episodeNumber: 5, title: 'Open Water' }],
      episodeFile: { quality: 'WEBDL-1080p' },
    });
    expect(ev).toMatchObject({ kind: 'media_imported', severity: 'ok', title: 'Imported: The Glass Orbit S03E05' });
  });

  it('names upgrades, movies and albums', () => {
    expect(parseWebhook('radarr', undefined, { eventType: 'Download', isUpgrade: true, movie: { title: 'Echo Basin', year: 2023 } })?.title).toBe('Upgraded: Echo Basin (2023)');
    expect(parseWebhook('lidarr', undefined, { eventType: 'Download', artist: { name: 'Mira Vale' }, albums: [{ title: 'Signals' }] })?.title).toBe('Imported: Mira Vale — Signals');
  });

  it('maps health, manual import and grabs; ignores noise', () => {
    expect(parseWebhook('prowlarr', undefined, { eventType: 'Health', level: 'error', type: 'IndexerStatusCheck', message: 'x' })).toMatchObject({ kind: 'arr_health', severity: 'err' });
    expect(parseWebhook('sonarr', undefined, { eventType: 'ManualInteractionRequired', series: { title: 'S' } })).toMatchObject({ kind: 'media_failed', severity: 'warn' });
    expect(parseWebhook('sonarr', undefined, { eventType: 'Grab', series: { title: 'S' }, release: { quality: 'HDTV-720p' } })).toMatchObject({ kind: 'media_grabbed' });
    expect(parseWebhook('sonarr', undefined, { eventType: 'Rename' })).toBeNull();
  });
});

/** Fake Sonarr (notification endpoints), Plex and Jellyfin. */
function fakes() {
  const notifications: Array<Record<string, unknown>> = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const json = (code: number, v: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(v));
      };
      const u = req.url!;
      if (u === '/api/v3/notification/schema')
        return json(200, [{ implementation: 'Webhook', configContract: 'WebhookSettings', onGrab: false, onDownload: false, onHealthIssue: false, fields: [{ name: 'url', value: '' }, { name: 'method', value: 2 }] }]);
      if (u === '/api/v3/notification' && req.method === 'GET') return json(200, notifications);
      if (u === '/api/v3/notification' && req.method === 'POST') {
        notifications.push({ ...JSON.parse(body), id: 1 });
        return json(201, {});
      }
      if (u.startsWith('/api/v3/notification/') && req.method === 'PUT') {
        notifications[0] = JSON.parse(body);
        return json(200, {});
      }
      // Plex
      if (u === '/identity') return json(200, { MediaContainer: { version: '1.41' } });
      if (u === '/status/sessions')
        return json(200, {
          MediaContainer: {
            Metadata: [
              { sessionKey: '1', type: 'episode', title: 'Pilot', grandparentTitle: 'Show', parentIndex: 1, index: 1, viewOffset: 50, duration: 100, User: { title: 'Mum' }, Player: { title: 'TV', state: 'playing' }, Session: { id: 's1' }, TranscodeSession: { videoDecision: 'transcode', audioDecision: 'copy' } },
            ],
          },
        });
      if (u.startsWith('/library/')) return json(200, { MediaContainer: {} });
      // Jellyfin
      if (u === '/System/Info') return json(200, { Version: '10.10' });
      if (u.startsWith('/Sessions'))
        return json(200, [{ Id: 'j1', UserName: 'Alex', DeviceName: 'Phone', NowPlayingItem: { Id: 'm', Name: 'Movie', Type: 'Movie', RunTimeTicks: 100 }, PlayState: { PositionTicks: 25, PlayMethod: 'DirectStream' } }, { Id: 'j2' }]);
      if (u.startsWith('/Items')) return json(200, { Items: [] });
      if (u.startsWith('/Library/VirtualFolders')) return json(200, []);
      json(404, {});
    });
  });
  return { server, notifications };
}

let built: Built;
let base: string;
let f: ReturnType<typeof fakes>;
const ids: Record<string, string> = {};

beforeAll(async () => {
  f = fakes();
  await new Promise<void>((r) => f.server.listen(0, '127.0.0.1', () => r()));
  const up = `http://127.0.0.1:${(f.server.address() as { port: number }).port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'controlarr-p2-'));
  const config = { ...loadConfig({ CONTROLARR_DATA: dataDir, CONTROLARR_AUTH: 'off', CONTROLARR_ALLOWED_NETWORKS: '127.0.0.1/32', CONTROLARR_WEB_DIR: '/nonexistent' } as NodeJS.ProcessEnv), port: 0 };
  built = await buildApp({ config, startMonitor: false, logger: false });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  const W = { 'x-controlarr': '1', 'content-type': 'application/json' };
  for (const [type, key] of [['sonarr', 's'], ['plex', 'p'], ['jellyfin', 'j']] as const) {
    const r = await fetch(`${base}/api/instances`, { method: 'POST', headers: W, body: JSON.stringify({ type, name: type, baseUrl: up, apiKey: key }) });
    ids[type] = ((await r.json()) as { id: string }).id;
  }
});

afterAll(async () => {
  await built.app.close();
  f.server.close();
});

describe('webhook intake', () => {
  it('rejects a wrong token', async () => {
    const r = await fetch(`${base}/api/hooks/sonarr/wrong`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(r.status).toBe(404);
  });

  it('accepts posts from the LAN without the CSRF header and records the event', async () => {
    const token = built.store.hookToken();
    const r = await fetch(`${base}/api/hooks/sonarr/${token}?i=${ids.sonarr}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ eventType: 'Download', series: { title: 'Show' }, episodes: [{ seasonNumber: 1, episodeNumber: 2 }] }),
    });
    expect(r.status).toBe(200);
    const events = (await (await fetch(`${base}/api/events`)).json()) as Array<{ kind: string; title: string; instanceId?: string }>;
    expect(events[0]).toMatchObject({ kind: 'media_imported', title: 'Imported: Show S01E02', instanceId: ids.sonarr });
  });

  it('still requires the CSRF header on other write routes', async () => {
    const r = await fetch(`${base}/api/notify`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(r.status).toBe(403);
  });
});

describe('webhook registration', () => {
  const W = { 'x-controlarr': '1', 'content-type': 'application/json' };
  it('refuses a localhost origin (the app could not reach it)', async () => {
    const r = await fetch(`${base}/api/instances/${ids.sonarr}/webhook`, { method: 'POST', headers: W, body: JSON.stringify({ origin: 'http://localhost:8455' }) });
    expect(r.status).toBe(400);
  });

  it('creates, then updates (no duplicates), with POST method and event flags', async () => {
    const body = JSON.stringify({ origin: 'http://192.168.1.10:8455' });
    const a = await (await fetch(`${base}/api/instances/${ids.sonarr}/webhook`, { method: 'POST', headers: W, body })).json();
    const b = await (await fetch(`${base}/api/instances/${ids.sonarr}/webhook`, { method: 'POST', headers: W, body })).json();
    expect(a).toMatchObject({ ok: true, created: true });
    expect(b).toMatchObject({ ok: true, created: false });
    expect(f.notifications).toHaveLength(1);
    const n = f.notifications[0] as { name: string; onGrab: boolean; onDownload: boolean; fields: Array<{ name: string; value: unknown }> };
    expect(n.name).toBe('ControlARR');
    expect(n.onDownload && n.onGrab).toBe(true);
    expect(n.fields.find((x) => x.name === 'method')?.value).toBe(1);
    expect(String(n.fields.find((x) => x.name === 'url')?.value)).toMatch(/^http:\/\/192\.168\.1\.10:8455\/api\/hooks\/sonarr\/[a-f0-9]{32}\?i=/);
  });
});

describe('media servers', () => {
  it('normalises Plex and Jellyfin sessions', async () => {
    const list = (await (await fetch(`${base}/api/media`)).json()) as Array<{ server: string; sessions: Array<Record<string, unknown>> }>;
    const plex = list.find((m) => m.server === 'plex')!;
    const jf = list.find((m) => m.server === 'jellyfin')!;
    expect(plex.sessions[0]).toMatchObject({ user: 'Mum', decision: 'transcode', progress: 0.5, subtitle: 'Show · S01E01', stopId: 's1' });
    expect(jf.sessions).toHaveLength(1); // idle session without NowPlayingItem is dropped
    expect(jf.sessions[0]).toMatchObject({ user: 'Alex', decision: 'copy', progress: 0.25 });
    expect(String(jf.sessions[0].image)).toContain(`/api/i/${ids.jellyfin}/Items/m/Images/Primary`);
  });
});
