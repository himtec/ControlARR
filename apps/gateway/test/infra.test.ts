import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type Built } from '../src/app';
import { loadConfig } from '../src/config';
import type { Instance } from '../src/store';
import { certWarning, monitorsFromMetrics, parsePrometheus, step, type MonitorTrack } from '../src/services/infra/kuma';
import { normaliseIndexers, normaliseResults, parseTorznabIndexers } from '../src/services/infra/jackett';
import { adguardSummary, piholeSummary } from '../src/services/infra/dns';
import { normaliseFilters, normaliseNetworks, normaliseReleases } from '../src/services/infra/autobrr';
import { isProtected, normaliseContainers, normaliseStacks } from '../src/services/infra/portainer';
import { normaliseAlerts, normalisePools, restPrefix } from '../src/services/infra/truenas';
import { glancesHost } from '../src/services/infra/glances';

const inst = (type: Instance['type'], baseUrl = 'http://192.168.1.2:1'): Instance => ({ id: type, type, name: type, baseUrl, enabled: true, order: 0, options: {} });

// ------------------------------------------------------------------ Prometheus / Uptime Kuma

const METRICS = `# HELP monitor_cert_days_remaining The number of days remaining until the certificate expires
# TYPE monitor_cert_days_remaining gauge
monitor_cert_days_remaining{monitor_name="Public site",monitor_type="http",monitor_url="https://site.example",monitor_hostname="null",monitor_port="null"} 9
monitor_cert_is_valid{monitor_name="Public site",monitor_type="http",monitor_url="https://site.example",monitor_hostname="null",monitor_port="null"} 1
monitor_response_time{monitor_name="Public site",monitor_type="http",monitor_url="https://site.example",monitor_hostname="null",monitor_port="null"} 241
monitor_status{monitor_name="Public site",monitor_type="http",monitor_url="https://site.example",monitor_hostname="null",monitor_port="null"} 1
monitor_status{monitor_name="NAS \\"vault\\"",monitor_type="ping",monitor_url="null",monitor_hostname="10.0.0.9",monitor_port="null"} 0
monitor_response_time{monitor_name="NAS \\"vault\\"",monitor_type="ping",monitor_url="null",monitor_hostname="10.0.0.9",monitor_port="null"} -1
monitor_status{monitor_name="Plex",monitor_type="http",monitor_url="http://10.0.0.3:32400",monitor_hostname="null",monitor_port="null"} 2
monitor_status{monitor_name="Tdarr",monitor_type="http",monitor_url="http://10.0.0.4:8265",monitor_hostname="null",monitor_port="null"} 3
process_cpu_user_seconds_total 12.5
nodejs_heap_space_size_total_bytes{space="new"} 1048576 1700000000000
weird_value NaN
`;

describe('Prometheus parser', () => {
  it('parses names, labels with escapes, values and timestamps', () => {
    const s = parsePrometheus(METRICS);
    expect(s.find((x) => x.name === 'process_cpu_user_seconds_total')?.value).toBe(12.5);
    expect(s.find((x) => x.name === 'nodejs_heap_space_size_total_bytes')).toMatchObject({ labels: { space: 'new' }, value: 1048576 });
    expect(s.find((x) => x.labels.monitor_name === 'NAS "vault"')?.value).toBe(0);
    expect(Number.isNaN(s.find((x) => x.name === 'weird_value')!.value)).toBe(true);
    expect(s.some((x) => x.name.startsWith('#'))).toBe(false);
  });

  it('builds Uptime Kuma monitors, problems first', () => {
    const m = monitorsFromMetrics(METRICS);
    expect(m.map((x) => [x.name, x.status])).toEqual([
      ['NAS "vault"', 'down'],
      ['Plex', 'pending'],
      ['Tdarr', 'maintenance'],
      ['Public site', 'up'],
    ]);
    const site = m.find((x) => x.name === 'Public site')!;
    expect(site).toMatchObject({ responseMs: 241, certDaysRemaining: 9, certValid: true, url: 'https://site.example', type: 'http' });
    expect(m[0].url).toBeUndefined(); // "null" label
    expect(m[0].responseMs).toBeUndefined(); // -1 = no measurement
    expect(certWarning(site)).toBe('soon');
    expect(certWarning({ ...site, certDaysRemaining: 40 })).toBeUndefined();
    expect(certWarning({ ...site, certValid: false })).toBe('expired');
    expect(certWarning({ ...site, url: 'http://x' })).toBeUndefined();
  });
});

describe('Uptime transition debouncing', () => {
  const run = (seq: Array<'up' | 'down' | 'pending' | 'maintenance'>) => {
    let t: MonitorTrack | undefined;
    const events: string[] = [];
    for (const s of seq) {
      const r = step(t, s);
      t = r.track;
      if (r.event) events.push(r.event);
    }
    return events;
  };
  it('sets a baseline without alerting', () => expect(run(['down', 'down', 'down'])).toEqual([]));
  it('alerts after two consecutive checks', () => expect(run(['up', 'down', 'down', 'down'])).toEqual(['down']));
  it('ignores a single blip', () => expect(run(['up', 'down', 'up', 'down', 'up'])).toEqual([]));
  it('reports recovery', () => expect(run(['up', 'down', 'down', 'up', 'up'])).toEqual(['down', 'up']));
  it('treats pending/maintenance as no information', () => {
    expect(run(['up', 'down', 'pending', 'down'])).toEqual([]);
    expect(run(['up', 'maintenance', 'maintenance', 'up'])).toEqual([]);
    expect(run(['up', 'down', 'down', 'maintenance', 'down'])).toEqual(['down']);
  });
});

// ------------------------------------------------------------------ Jackett

describe('Jackett normaliser', () => {
  it('keeps download links (with the API key) out of the results', () => {
    const kept: string[] = [];
    const r = normaliseResults(
      'j',
      {
        Results: [
          { Title: 'A.1080p', Size: 100, Seeders: 10, Peers: 14, Tracker: 'EZTV', TrackerId: 'eztv', MagnetUri: 'magnet:?xt=urn:btih:abc', Link: null, PublishDate: '2026-12-01T00:00:00Z', CategoryDesc: 'TV/HD', Details: 'https://eztv.example/1' },
          { Title: 'B.2160p', Size: 200, Seeders: null, Peers: null, Tracker: 'Priv', Link: 'http://jackett:9117/dl/priv/?jackett_apikey=SECRET&path=x', Comments: 'http://jackett:9117/x?apikey=SECRET' },
          { Title: 'no link at all', Size: 1 },
        ],
        Indexers: [{ ID: 'eztv', Name: 'EZTV', Status: 2, Results: 1, Error: null }, { ID: 'nyaa', Name: 'Nyaa', Status: 1, Results: 0, Error: 'timeout' }],
      },
      (_iid, link) => {
        kept.push(link);
        return `ref${kept.length}`;
      },
    );
    expect(r.results).toHaveLength(2);
    expect(r.results[0]).toMatchObject({ ref: 'ref1', magnetUri: 'magnet:?xt=urn:btih:abc', hasLink: false, seeders: 10, peers: 14, category: 'TV/HD', infoUrl: 'https://eztv.example/1' });
    expect(r.results[1]).toMatchObject({ ref: 'ref2', hasLink: true, seeders: undefined, infoUrl: undefined });
    expect(JSON.stringify(r)).not.toContain('SECRET');
    expect(kept[1]).toContain('SECRET');
    expect(r.indexers).toEqual([{ id: 'eztv', name: 'EZTV', results: 1, error: undefined }, { id: 'nyaa', name: 'Nyaa', results: 0, error: 'timeout' }]);
  });

  it('reads configured indexers from JSON and Torznab XML', () => {
    expect(normaliseIndexers([{ id: 'b', name: 'Bee', type: 'private', configured: true }, { id: 'x', configured: false }, { id: 'a', name: 'Aye', type: 'public', last_error: 'boom' }])).toEqual([
      { id: 'a', name: 'Aye', privacy: 'public', language: undefined, siteLink: undefined, lastError: 'boom' },
      { id: 'b', name: 'Bee', privacy: 'private', language: undefined, siteLink: undefined, lastError: undefined },
    ]);
    const xml = `<?xml version="1.0"?><indexers><indexer id="eztv" configured="true"><title>EZTV &amp; co</title><type>public</type><language>en-US</language><link>https://eztv.example/</link><caps/></indexer><indexer id="off" configured="false"><title>Off</title></indexer></indexers>`;
    expect(parseTorznabIndexers(xml)).toEqual([{ id: 'eztv', name: 'EZTV & co', privacy: 'public', language: 'en-US', siteLink: 'https://eztv.example/' }]);
  });
});

// ------------------------------------------------------------------ DNS

describe('Pi-hole and AdGuard summaries', () => {
  it('Pi-hole v6', () => {
    const s = piholeSummary(
      inst('pihole'),
      { queries: { total: 1000, blocked: 150, percent_blocked: 15.0123 }, clients: { active: 7 }, gravity: { domains_being_blocked: 123456 } },
      { blocking: 'disabled', timer: 300 },
      'v6.2',
      1_000_000,
    );
    expect(s).toMatchObject({ type: 'pihole', reachable: true, blocking: false, resumesAt: 1_300_000, queries: 1000, blocked: 150, blockedPercent: 15, listSize: 123456, clients: 7, version: 'v6.2' });
    expect(piholeSummary(inst('pihole'), {}, { blocking: 'enabled', timer: null }).blocking).toBe(true);
    expect(piholeSummary(inst('pihole'), {}, { blocking: 'failed' }).blocking).toBeUndefined();
    expect(piholeSummary(inst('pihole'), { queries: { total: 200, blocked: 50 } }, { blocking: 'enabled' }).blockedPercent).toBe(25);
  });

  it('AdGuard Home', () => {
    const s = adguardSummary(
      inst('adguard'),
      { version: 'v0.107.62', protection_enabled: false, protection_disabled_duration: 60_000 },
      { num_dns_queries: 2000, num_blocked_filtering: 180, num_replaced_safebrowsing: 15, num_replaced_parental: 5, num_replaced_safesearch: 99 },
      5000,
    );
    expect(s).toMatchObject({ type: 'adguard', version: '0.107.62', blocking: false, resumesAt: 65_000, queries: 2000, blocked: 200, blockedPercent: 10 });
    const on = adguardSummary(inst('adguard'), { protection_enabled: true, protection_disabled_duration: 0 }, { num_dns_queries: 0 });
    expect(on).toMatchObject({ blocking: true, resumesAt: undefined, blockedPercent: 0, blocked: undefined });
  });
});

// ------------------------------------------------------------------ Autobrr, Portainer, TrueNAS, Glances

describe('Autobrr normalisers', () => {
  it('drops IRC secrets and reads health', () => {
    const n = normaliseNetworks([
      { id: 1, name: 'Net', server: 'irc.example', port: 6697, enabled: true, connected: false, healthy: false, pass: 'SECRET', nickserv: { password: 'SECRET' }, invite_command: 'SECRET', connected_since: '0001-01-01T00:00:00Z', connection_errors: ['no such host'], channels: [{ name: '#a', enabled: true, monitoring: false }] },
    ]);
    expect(JSON.stringify(n)).not.toContain('SECRET');
    expect(n[0]).toMatchObject({ server: 'irc.example:6697', connected: false, connectedSince: undefined, errors: ['no such host'] });
  });

  it('marks releases refused by the download client as rejected', () => {
    const r = normaliseReleases({
      data: [
        { id: 1, filter_status: 'FILTER_APPROVED', torrent_name: 'A', indexer: { name: 'Idx' }, action_status: [{ action: 'Sonarr', status: 'PUSH_REJECTED', rejections: ['not an upgrade'] }] },
        { id: 2, filter_status: 'FILTER_APPROVED', name: 'B', indexer: 'idx2', action_status: [{ action: 'qbit', client: 'qBittorrent', status: 'PUSH_APPROVED' }] },
        { id: 3, filter_status: 'FILTER_REJECTED', name: 'C', rejections: ['size'] },
        { id: 4, filter_status: 'FILTER_APPROVED', name: 'D', action_status: [{ action: 'x', status: 'PUSH_ERROR', rejections: ['connection refused'] }] },
      ],
    });
    expect(r.map((x) => [x.title, x.status, x.indexer])).toEqual([
      ['A', 'rejected', 'Idx'],
      ['B', 'approved', 'idx2'],
      ['C', 'rejected', undefined],
      ['D', 'error', undefined],
    ]);
    expect(r[0].reasons).toEqual(['not an upgrade']);
    expect(normaliseFilters([{ id: 2, name: 'off', enabled: false }, { id: 1, name: 'on', enabled: true, indexers: [{ name: 'X' }], actions_count: 2 }]).map((f) => f.name)).toEqual(['on', 'off']);
  });
});

describe('Portainer normalisers', () => {
  it('never passes on labels or env, and applies the protected list', () => {
    const c = normaliseContainers(
      [
        { Id: 'a'.repeat(64), Names: ['/Calibre'], Image: 'x', State: 'exited', Status: 'Exited (1)', Labels: { secret: 'SECRET', 'com.docker.compose.project': 'media' }, Env: ['TOKEN=SECRET'] },
        { Id: 'b'.repeat(64), Names: ['/media-qbit-1'], Image: 'y', State: 'running', Status: 'Up 2 hours (unhealthy)', Labels: { 'com.docker.compose.service': 'tvheadend' } },
        { Id: 'c'.repeat(64), Names: ['/sonarr'], Image: 'z', State: 'running', Status: 'Up 1 hour (healthy)' },
      ],
      ['calibre', 'tvheadend'],
    );
    expect(JSON.stringify(c)).not.toContain('SECRET');
    expect(c.map((x) => [x.name, x.protected, x.health ?? null])).toEqual([
      ['Calibre', true, null],
      ['media-qbit-1', true, 'unhealthy'],
      ['sonarr', false, 'healthy'],
    ]);
    expect(isProtected(['gluetun'], 'gluetun-1')).toBe(false);
    const s = normaliseStacks([{ Id: 1, Name: 'media', Type: 2, EndpointId: 1, Status: 1, Env: [{ name: 'PW', value: 'SECRET' }] }]);
    expect(JSON.stringify(s)).not.toContain('SECRET');
    expect(s[0]).toMatchObject({ type: 'compose', active: true });
  });
});

describe('TrueNAS and Glances normalisers', () => {
  it('pools, alerts and the REST prefix', () => {
    expect(normalisePools([{ name: 'tank', status: 'DEGRADED', healthy: false }])[0]).toMatchObject({ healthy: false, status: 'DEGRADED' });
    const a = normaliseAlerts([
      { uuid: '1', level: 'INFO', formatted: 'i', datetime: { $date: 3 } },
      { uuid: '2', level: 'CRITICAL', formatted: '<b>Pool</b> bad', datetime: { $date: 1 } },
      { uuid: '3', level: 'WARNING', formatted: 'w', dismissed: true },
    ]);
    expect(a.map((x) => [x.id, x.severity, x.text])).toEqual([
      ['2', 'err', 'Pool bad'],
      ['1', 'info', 'i'],
    ]);
    expect(restPrefix(inst('truenas', 'https://nas'))).toBe('/api/v2.0');
    expect(restPrefix(inst('truenas', 'https://nas/api/v2.0'))).toBe('');
  });

  it('Glances host: filters pseudo filesystems and duplicates, keeps temperatures', () => {
    const h = glancesHost(
      inst('glances'),
      {
        mem: { total: 100, available: 25 },
        load: { min1: 1, min5: 2, min15: 3, cpucore: 4 },
        fs: [
          { device_name: '/dev/sda1', fs_type: 'ext4', mnt_point: '/', size: 10, used: 5 },
          { device_name: '/dev/sda1', fs_type: 'ext4', mnt_point: '/etc/hosts', size: 10, used: 5 },
          { device_name: 'tmpfs', fs_type: 'tmpfs', mnt_point: '/run', size: 1, used: 0 },
        ],
        sensors: [{ label: 'Core 0', value: 81, type: 'temperature_core', warning: 80, critical: 95 }, { label: 'fan', value: 1200, type: 'fan_speed' }],
        uptime: '3 days, 1:02:03',
      },
      4,
    );
    expect(h).toMatchObject({ memUsed: 75, load: [1, 2, 3], cores: 4, uptime: '3 days, 1:02:03', api: 4 });
    expect(h.filesystems.map((f) => f.mount)).toEqual(['/']);
    expect(h.temps).toEqual([{ label: 'Core 0', value: 81, warning: 80, critical: 95 }]);
  });
});

// ------------------------------------------------------------------ gateway routes against fake services

function fakes() {
  const seen: Array<{ method: string; url: string; headers: http.IncomingHttpHeaders; body: string }> = [];
  let blocking = 'enabled';
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('latin1');
      const u = req.url!;
      seen.push({ method: req.method!, url: u, headers: req.headers, body });
      const json = (code: number, v: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(v));
      };
      // Pi-hole v6
      if (u === '/api/auth') return body.includes('"pw"') ? json(200, { session: { valid: true, sid: 'S1' } }) : json(401, { session: { valid: false } });
      if (u.startsWith('/api/stats/summary') || u.startsWith('/api/dns/blocking') || u.startsWith('/api/info/version')) {
        if (req.headers['x-ftl-sid'] !== 'S1') return json(401, {});
        if (u.startsWith('/api/stats')) return json(200, { queries: { total: 10, blocked: 1, percent_blocked: 10 } });
        if (u.startsWith('/api/info')) return json(200, { version: { core: { local: { version: 'v6.1' } } } });
        if (req.method === 'POST') blocking = JSON.parse(body).blocking ? 'enabled' : 'disabled';
        return json(200, { blocking, timer: blocking === 'disabled' ? 300 : null });
      }
      // Portainer
      if (u.startsWith('/api/endpoints') || u.startsWith('/api/stacks') || u.startsWith('/api/system')) {
        if (req.headers['x-api-key'] !== 'ptr') return json(401, {});
        if (u === '/api/endpoints') return json(200, [{ Id: 1, Name: 'local', Type: 1, Status: 1 }]);
        if (u.startsWith('/api/endpoints/1/docker/containers/json'))
          return json(200, [
            { Id: 'a'.repeat(64), Names: ['/calibre'], State: 'running', Status: 'Up', Env: ['X=SECRET'] },
            { Id: 'b'.repeat(64), Names: ['/sonarr'], State: 'running', Status: 'Up' },
          ]);
        if (/^\/api\/endpoints\/1\/docker\/containers\/b+\/restart$/.test(u) && req.method === 'POST') {
          res.writeHead(204);
          return res.end();
        }
        if (u === '/api/stacks') return json(200, []);
        if (u === '/api/system/status') return json(200, { Version: '2.27.0' });
      }
      // Jackett
      if (u.startsWith('/api/v2.0/indexers/all/results')) {
        if (!u.includes('apikey=jk')) return json(401, {});
        return json(200, { Results: [{ Title: 'Rel', Size: 5, Tracker: 'T', Link: `http://${req.headers.host}/dl/t/?jackett_apikey=jk&path=1` }], Indexers: [] });
      }
      if (u.startsWith('/dl/t/')) {
        res.writeHead(200, { 'content-type': 'application/x-bittorrent' });
        return res.end('d4:infod4:name3:Relee');
      }
      // qBittorrent
      if (u === '/api/v2/auth/login') {
        res.writeHead(200, { 'set-cookie': 'SID=q; HttpOnly' });
        return res.end('Ok.');
      }
      if (u === '/api/v2/torrents/add') {
        res.writeHead(200);
        return res.end('Ok.');
      }
      json(404, {});
    });
  });
  return { server, seen };
}

describe('infra routes', () => {
  let built: Built;
  let base: string;
  let f: ReturnType<typeof fakes>;
  const ids: Record<string, string> = {};
  const W = { 'x-controlarr': '1', 'content-type': 'application/json' };

  beforeAll(async () => {
    f = fakes();
    await new Promise<void>((r) => f.server.listen(0, '127.0.0.1', () => r()));
    const upUrl = `http://127.0.0.1:${(f.server.address() as { port: number }).port}`;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'controlarr-infra-'));
    const config = { ...loadConfig({ CONTROLARR_DATA: dataDir, CONTROLARR_AUTH: 'off', CONTROLARR_ALLOWED_NETWORKS: '127.0.0.1/32,::1/128', CONTROLARR_WEB_DIR: '/nonexistent' } as NodeJS.ProcessEnv), port: 0 };
    built = await buildApp({ config, startMonitor: false, logger: false });
    await built.app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
    for (const [type, extra] of [
      ['pihole', { password: 'pw' }],
      ['portainer', { apiKey: 'ptr' }],
      ['jackett', { apiKey: 'jk' }],
      ['qbittorrent', { username: 'u', password: 'p' }],
    ] as const) {
      const res = await fetch(`${base}/api/instances`, { method: 'POST', headers: W, body: JSON.stringify({ type, name: type, baseUrl: upUrl, ...extra }) });
      ids[type] = ((await res.json()) as { id: string }).id;
    }
  });

  afterAll(async () => {
    await built.app.close();
    f.server.close();
  });

  it('closes the generic passthrough for secret-bearing services', async () => {
    const res = await fetch(`${base}/api/i/${ids.portainer}/api/endpoints/1/docker/containers/${'a'.repeat(64)}/json`);
    expect(res.status).toBe(403);
    expect(f.seen.some((s) => s.url.endsWith('/json') && s.url.includes('containers/aaaa'))).toBe(false);
  });

  it('logs in to Pi-hole and pauses blocking with a timer', async () => {
    const dns = (await (await fetch(`${base}/api/infra/dns`)).json()) as Array<{ blocking: boolean; version: string }>;
    expect(dns[0]).toMatchObject({ blocking: true, version: 'v6.1' });
    const res = await fetch(`${base}/api/infra/dns/${ids.pihole}/blocking`, { method: 'POST', headers: W, body: JSON.stringify({ enabled: false, minutes: 5 }) });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { blocking: boolean }).blocking).toBe(false);
    const post = f.seen.find((s) => s.method === 'POST' && s.url === '/api/dns/blocking')!;
    expect(JSON.parse(post.body)).toEqual({ blocking: false, timer: 300 });
    const bad = await fetch(`${base}/api/infra/dns/${ids.pihole}/blocking`, { method: 'POST', headers: W, body: JSON.stringify({ enabled: false, minutes: 0 }) });
    expect(bad.status).toBe(400);
  });

  it('lists Portainer containers without env, and refuses protected ones', async () => {
    const list = await (await fetch(`${base}/api/infra/portainer`)).text();
    expect(list).not.toContain('SECRET');
    // Nothing is protected until names are added.
    expect(await (await fetch(`${base}/api/infra/portainer/${ids.portainer}/protected`, { method: 'PUT', headers: W, body: JSON.stringify({ names: ['calibre'] }) })).json()).toEqual({ names: ['calibre'] });
    const prot = await fetch(`${base}/api/infra/portainer/${ids.portainer}/endpoints/1/containers/${'a'.repeat(64)}/restart`, { method: 'POST', headers: { 'x-controlarr': '1' } });
    expect(prot.status).toBe(403);
    const ok = await fetch(`${base}/api/infra/portainer/${ids.portainer}/endpoints/1/containers/${'b'.repeat(64)}/restart`, { method: 'POST', headers: { 'x-controlarr': '1' } });
    expect(await ok.json()).toEqual({ ok: true, name: 'sonarr', action: 'restart' });
    const put = await fetch(`${base}/api/infra/portainer/${ids.portainer}/protected`, { method: 'PUT', headers: W, body: JSON.stringify({ names: ['Sonarr'] }) });
    expect(await put.json()).toEqual({ names: ['sonarr'] });
    const now = await fetch(`${base}/api/infra/portainer/${ids.portainer}/endpoints/1/containers/${'b'.repeat(64)}/restart`, { method: 'POST', headers: { 'x-controlarr': '1' } });
    expect(now.status).toBe(403);
  });

  it('searches Jackett without leaking its key, and grabs through the gateway', async () => {
    const text = await (await fetch(`${base}/api/infra/jackett/${ids.jackett}/search?q=Rel`)).text();
    expect(text).not.toContain('jk');
    const { results } = JSON.parse(text) as { results: Array<{ ref: string; hasLink: boolean }> };
    expect(results[0].hasLink).toBe(true);
    const res = await fetch(`${base}/api/infra/jackett/${ids.jackett}/grab`, { method: 'POST', headers: W, body: JSON.stringify({ ref: results[0].ref }) });
    expect(await res.json()).toMatchObject({ ok: true, via: 'file' });
    const add = f.seen.find((s) => s.url === '/api/v2/torrents/add')!;
    expect(add.headers['content-type']).toMatch(/multipart\/form-data/);
    expect(add.body).toContain('name="torrents"');
    expect(add.body).toContain('d4:infod4:name3:Relee');
  });
});
