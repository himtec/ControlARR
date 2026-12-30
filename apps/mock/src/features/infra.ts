/**
 * Server and network mocks (fictional data only), ports 23001–23009:
 *   Jackett 23001 · Autobrr 23002 · Pi-hole v6 23003 · AdGuard Home 23004 · Uptime Kuma 23005
 *   Glances v4 23006 · Glances v3 (basic auth) 23007 · Portainer https 23008 · TrueNAS 23009
 * Start: npx tsx -e "import('./src/features/infra.ts').then(m => m.start('127.0.0.1'))"
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import Fastify, { type FastifyInstance } from 'fastify';

export const PORTS = { jackett: 23001, autobrr: 23002, pihole: 23003, adguard: 23004, uptimekuma: 23005, glances: 23006, glances3: 23007, portainer: 23008, truenas: 23009 } as const;

const GB = 1024 ** 3;
const TB = 1024 ** 4;
const now = () => Date.now();
const iso = (msAgo: number) => new Date(now() - msAgo).toISOString();
const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const basic = (u: string, p: string) => 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64');

function selfSigned(): { key: Buffer; cert: Buffer } | undefined {
  const dir = path.join(os.tmpdir(), 'controlarr-mock-tls-infra');
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  try {
    if (!fs.existsSync(cert)) {
      fs.mkdirSync(dir, { recursive: true });
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '3650', '-subj', '/CN=portainer.mock'], { stdio: 'ignore' });
    }
    return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  } catch {
    return undefined;
  }
}

// ------------------------------------------------------------------ Jackett

const TRACKERS = [
  { id: 'eztv', name: 'EZTV', type: 'public' },
  { id: 'thepiratebay', name: 'The Pirate Bay', type: 'public' },
  { id: 'nyaasi', name: 'Nyaa.si', type: 'public' },
  { id: 'demoprivate', name: 'DemoPrivate', type: 'private' },
];

/** Minimal valid bencoded single-file torrent (fictional). */
function fakeTorrent(name: string): Buffer {
  const enc = (s: string) => `${Buffer.byteLength(s)}:${s}`;
  const pieces = Buffer.alloc(20, 7);
  const head = `d8:announce${enc('http://tracker.example.invalid/announce')}4:infod6:lengthi1048576e4:name${enc(name)}12:piece lengthi262144e6:pieces20:`;
  return Buffer.concat([Buffer.from(head), pieces, Buffer.from('ee')]);
}

function jackett(): FastifyInstance {
  const app = Fastify({ logger: false });
  app.addHook('onRequest', async (req, reply) => {
    const u = new URL(req.url, 'http://x');
    const key = u.searchParams.get('apikey') ?? u.searchParams.get('jackett_apikey');
    if (key !== 'demo-jackett') return reply.code(401).send({ error: 'Invalid API Key' });
  });
  app.get('/api/v2.0/indexers', async () =>
    TRACKERS.map((t) => ({ id: t.id, name: t.name, description: `${t.name} (fictional)`, type: t.type, configured: true, site_link: `https://${t.id}.example/`, language: 'en-US', last_error: t.id === 'nyaasi' ? 'Request timed out after 30s' : null, caps: [] })),
  );
  app.get('/api/v2.0/indexers/all/results/torznab/api', async (req, reply) => {
    const q = req.query as { t?: string };
    reply.type('application/xml');
    if (q.t === 'caps') return '<?xml version="1.0" encoding="UTF-8"?><caps><server title="Jackett" /><searching><search available="yes" supportedParams="q" /></searching></caps>';
    return `<?xml version="1.0" encoding="UTF-8"?><indexers>${TRACKERS.map((t) => `<indexer id="${t.id}" configured="true"><title>${t.name}</title><type>${t.type}</type><language>en-US</language><link>https://${t.id}.example/</link></indexer>`).join('')}</indexers>`;
  });
  app.get('/api/v2.0/indexers/all/results', async (req) => {
    const q = (req.query as { Query?: string }).Query ?? '';
    const host = req.headers.host ?? '127.0.0.1:23001';
    const base = q.replace(/[^\w ]/g, '').trim().replace(/\s+/g, '.') || 'Demo.Release';
    const variants = [
      ['1080p.WEB.h264-DEMO', 2.4, 812, 'TV/HD'],
      ['2160p.WEB-DL.DDP5.1.HEVC-FICT', 9.8, 133, 'TV/UHD'],
      ['720p.HDTV.x264-MOCK', 1.1, 41, 'TV/HD'],
      ['1080p.BluRay.x265-SAMPLE', 4.6, 7, 'Movies/HD'],
      ['480p.WEBRip-TINY', 0.4, 2, 'TV/SD'],
    ] as const;
    const Results = variants.flatMap(([tag, gb, seeds, cat], i) =>
      TRACKERS.filter((t, j) => t.id !== 'nyaasi' && (i + j) % 2 === 0).map((t, j) => {
        const title = `${base}.${tag}`;
        const magnet = t.type === 'public' && j % 2 === 0;
        return {
          Title: title,
          Guid: `https://${t.id}.example/t/${i}${j}`,
          Link: magnet ? null : `http://${host}/dl/${t.id}/?jackett_apikey=demo-jackett&path=${i}${j}&file=${encodeURIComponent(title)}`,
          Details: `https://${t.id}.example/t/${i}${j}`,
          PublishDate: iso((i * 30 + j * 7) * HOUR),
          Size: Math.round(gb * GB),
          Seeders: Math.max(0, seeds - j * 3),
          Peers: Math.max(0, seeds - j * 3) + 9,
          Grabs: seeds * 3,
          Tracker: t.name,
          TrackerId: t.id,
          CategoryDesc: cat,
          MagnetUri: magnet ? `magnet:?xt=urn:btih:${(i * 31 + j).toString(16).padStart(40, 'a')}&dn=${encodeURIComponent(title)}` : null,
        };
      }),
    );
    return {
      Results,
      Indexers: TRACKERS.map((t) => ({ ID: t.id, Name: t.name, Status: t.id === 'nyaasi' ? 1 : 2, Results: Results.filter((r) => r.TrackerId === t.id).length, Error: t.id === 'nyaasi' ? 'Request timed out after 30s' : null })),
    };
  });
  app.get('/dl/:tracker/', async (req, reply) => {
    const file = (req.query as { file?: string }).file ?? 'demo';
    reply.type('application/x-bittorrent');
    return fakeTorrent(file);
  });
  return app;
}

// ------------------------------------------------------------------ Autobrr

function autobrr(): FastifyInstance {
  const app = Fastify({ logger: false });
  app.get('/api/healthz/liveness', async () => 'OK');
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/api/healthz')) return;
    if (req.headers['x-api-token'] !== 'demo-autobrr') return reply.code(401).send({ message: 'unauthorized' });
  });
  const filters = [
    { id: 1, name: 'TV · 1080p WEB', enabled: true, priority: 10, indexers: [{ name: 'DemoPrivate', identifier: 'demoprivate' }], actions_count: 1 },
    { id: 2, name: 'Movies · 2160p remux', enabled: true, priority: 5, indexers: [{ name: 'DemoPrivate', identifier: 'demoprivate' }, { name: 'FictionNet', identifier: 'fictionnet' }], actions_count: 2 },
    { id: 3, name: 'Freeleech only', enabled: false, priority: 1, indexers: [{ name: 'FictionNet', identifier: 'fictionnet' }], actions_count: 1 },
    { id: 4, name: 'Music · FLAC', enabled: true, priority: 0, indexers: [], actions_count: 0 },
  ];
  app.get('/api/config', async () => ({ host: '0.0.0.0', port: 7474, log_level: 'INFO', version: 'v1.48.0', commit: 'demo', date: '2026-11-01' }));
  app.get('/api/filters', async () => filters.map((f) => ({ ...f, created_at: iso(90 * DAY), updated_at: iso(3 * DAY) })));
  app.patch<{ Params: { id: string }; Body: { enabled?: boolean } }>('/api/filters/:id/enabled', async (req, reply) => {
    const f = filters.find((x) => x.id === Number(req.params.id));
    if (!f) return reply.code(404).send({ message: 'not found' });
    f.enabled = Boolean(req.body?.enabled);
    return reply.code(204).send();
  });
  app.get('/api/release', async () => {
    const mk = (id: number, name: string, status: string, filter: string, ago: number, extra: Record<string, unknown> = {}) => ({
      id,
      filter_status: status,
      rejections: status === 'FILTER_REJECTED' ? ['resolution not matching: 720p', 'size: 1.1 GB below minimum 1.5 GB'] : [],
      indexer: { id: 2, name: id % 3 ? 'DemoPrivate' : 'FictionNet', identifier: id % 3 ? 'demoprivate' : 'fictionnet' },
      filter,
      protocol: 'torrent',
      implementation: 'IRC',
      timestamp: iso(ago),
      torrent_name: name,
      size: Math.round((1 + (id % 5)) * 1.7 * GB),
      action_status: status === 'FILTER_APPROVED' ? [{ id, status: id === 4 ? 'PUSH_REJECTED' : 'PUSH_APPROVED', action: 'Send to Sonarr', type: 'SONARR', client: 'Sonarr', rejections: id === 4 ? ['Sonarr: not an upgrade for existing episode file'] : [], timestamp: iso(ago) }] : [],
      ...extra,
    });
    return {
      data: [
        mk(9, 'Harbour.Lights.S02E05.1080p.WEB.h264-DEMO', 'FILTER_APPROVED', 'TV · 1080p WEB', 6 * MIN),
        mk(8, 'Quiet.Orbit.2026.2160p.UHD.BluRay.REMUX-FICT', 'FILTER_APPROVED', 'Movies · 2160p remux', 41 * MIN),
        mk(7, 'Harbour.Lights.S02E05.720p.HDTV.x264-MOCK', 'FILTER_REJECTED', 'TV · 1080p WEB', 52 * MIN),
        mk(6, 'Paper.Lanterns.S01E01.1080p.WEB.h264-DEMO', 'FILTER_APPROVED', 'TV · 1080p WEB', 3 * HOUR),
        mk(5, 'Paper.Lanterns.S01E01.1080p.WEB.h264-OTHER', 'PENDING', 'TV · 1080p WEB', 3 * HOUR + 2 * MIN),
        mk(4, 'Velvet.Static.S03E09.1080p.WEB.h264-DEMO', 'FILTER_APPROVED', 'TV · 1080p WEB', 9 * HOUR),
        mk(3, 'The.Tidewatchers.2025.1080p.WEB.h264-SAMPLE', 'FILTER_REJECTED', 'Movies · 2160p remux', 20 * HOUR),
      ],
      count: 7,
      next_cursor: 0,
    };
  });
  app.get('/api/irc', async () => [
    {
      id: 1,
      name: 'DemoPrivate IRC',
      enabled: true,
      server: 'irc.demoprivate.example',
      port: 6697,
      tls: true,
      pass: 'should-never-reach-the-browser',
      nick: 'controlarr_demo',
      current_nick: 'controlarr_demo',
      nickserv: { account: 'controlarr_demo', password: 'should-never-reach-the-browser' },
      invite_command: 'SECRET-INVITE should-never-reach-the-browser',
      connected: true,
      connected_since: iso(2 * DAY + 3 * HOUR),
      healthy: true,
      connection_errors: [],
      channels: [{ id: 1, name: '#announce', enabled: true, monitoring: true, monitoring_since: iso(2 * DAY), last_announce: iso(6 * MIN) }],
    },
    {
      id: 2,
      name: 'FictionNet',
      enabled: true,
      server: 'irc.fictionnet.example',
      port: 6697,
      tls: true,
      pass: 'should-never-reach-the-browser',
      nick: 'ctl_demo',
      connected: false,
      connected_since: '0001-01-01T00:00:00Z',
      healthy: false,
      connection_errors: ['dial tcp: lookup irc.fictionnet.example: no such host'],
      channels: [{ id: 2, name: '#fn-announce', enabled: true, monitoring: false, last_announce: iso(3 * DAY) }],
    },
  ]);
  return app;
}

// ------------------------------------------------------------------ Pi-hole v6

function pihole(): FastifyInstance {
  const app = Fastify({ logger: false });
  const sids = new Set<string>();
  let blocking = true;
  let resumeAt = 0;
  const state = () => {
    if (!blocking && resumeAt && now() >= resumeAt) {
      blocking = true;
      resumeAt = 0;
    }
    return { blocking: blocking ? 'enabled' : 'disabled', timer: !blocking && resumeAt ? Math.round((resumeAt - now()) / 1000) : null, took: 0.0001 };
  };
  app.post<{ Body: { password?: string } }>('/api/auth', async (req, reply) => {
    if (req.body?.password !== 'demo-pihole') return reply.code(401).send({ session: { valid: false, sid: null, message: 'password incorrect' } });
    const sid = Math.random().toString(36).slice(2);
    sids.add(sid);
    return { session: { valid: true, totp: false, sid, csrf: 'demo', validity: 1800 } };
  });
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/api/auth')) return;
    if (!sids.has(String(req.headers['x-ftl-sid'] ?? ''))) return reply.code(401).send({ error: { key: 'unauthorized', message: 'Unauthorized' } });
  });
  app.get('/api/info/version', async () => ({ version: { core: { local: { version: 'v6.2.1' } }, web: { local: { version: 'v6.2.1' } }, ftl: { local: { version: 'v6.3' } } } }));
  app.get('/api/stats/summary', async () => ({
    queries: { total: 48213, blocked: 6911, percent_blocked: 14.334, unique_domains: 3120, forwarded: 25110, cached: 16192 },
    clients: { active: 17, total: 23 },
    gravity: { domains_being_blocked: 162345, last_update: Math.floor((now() - 2 * DAY) / 1000) },
    took: 0.002,
  }));
  app.get('/api/dns/blocking', async () => state());
  app.post<{ Body: { blocking?: boolean; timer?: number | null } }>('/api/dns/blocking', async (req) => {
    blocking = Boolean(req.body?.blocking);
    resumeAt = !blocking && req.body?.timer ? now() + req.body.timer * 1000 : 0;
    return state();
  });
  return app;
}

// ------------------------------------------------------------------ AdGuard Home

function adguard(): FastifyInstance {
  const app = Fastify({ logger: false });
  let enabled = true;
  let resumeAt = 0;
  app.addHook('onRequest', async (req, reply) => {
    if (req.headers.authorization !== basic('admin', 'demo-adguard')) return reply.code(401).send('Unauthorized');
  });
  const tick = () => {
    if (!enabled && resumeAt && now() >= resumeAt) {
      enabled = true;
      resumeAt = 0;
    }
  };
  app.get('/control/status', async () => {
    tick();
    return { version: 'v0.107.62', language: 'en', dns_addresses: ['192.168.1.53'], dns_port: 53, http_port: 3000, protection_enabled: enabled, protection_disabled_duration: !enabled && resumeAt ? resumeAt - now() : 0, running: true };
  });
  app.get('/control/stats', async () => ({
    time_units: 'hours',
    num_dns_queries: 30544,
    num_blocked_filtering: 3870,
    num_replaced_safebrowsing: 12,
    num_replaced_safesearch: 40,
    num_replaced_parental: 3,
    avg_processing_time: 0.021,
  }));
  app.post<{ Body: { enabled?: boolean; duration?: number } }>('/control/protection', async (req) => {
    enabled = Boolean(req.body?.enabled);
    resumeAt = !enabled && req.body?.duration ? now() + req.body.duration : 0;
    return '';
  });
  return app;
}

// ------------------------------------------------------------------ Uptime Kuma

const KUMA = [
  { name: 'Plex', type: 'http', url: 'http://192.168.1.21:32400/identity', status: 1, ms: 38 },
  { name: 'Jellyfin', type: 'http', url: 'http://192.168.1.22:8096/health', status: 1, ms: 22 },
  { name: 'Sonarr', type: 'http', url: 'http://192.168.1.20:8989/ping', status: 1, ms: 15 },
  { name: 'Radarr', type: 'http', url: 'http://192.168.1.20:7878/ping', status: 1, ms: 17 },
  { name: 'Immich', type: 'http', url: 'https://photos.example.invalid', status: 1, ms: 211, cert: 9 },
  { name: 'Public website', type: 'http', url: 'https://www.example.invalid', status: 1, ms: 342, cert: 61 },
  { name: 'Backup mirror (SMB)', type: 'port', url: null, status: 0, ms: -1 },
  { name: 'tvheadend', type: 'http', url: 'http://192.168.1.21:5004', status: 2, ms: 1800 },
  { name: 'Tdarr', type: 'http', url: 'http://192.168.1.20:8265', status: 3, ms: 0 },
  { name: 'Router "Gateway"', type: 'ping', url: null, status: 1, ms: 3 },
];

function kuma(): FastifyInstance {
  const app = Fastify({ logger: false });
  // Test helper (no auth, mock only): flip a monitor between up and down.
  app.post<{ Querystring: { name?: string } }>('/mock/flip', async (req) => {
    const m = KUMA.find((x) => x.name === req.query.name);
    if (m) m.status = m.status === 1 ? 0 : 1;
    return { ok: Boolean(m), status: m?.status };
  });
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/mock/')) return;
    if (req.headers.authorization !== basic('', 'demo-kuma')) return reply.code(401).header('WWW-Authenticate', 'Basic').send('Unauthorized');
  });
  app.get('/metrics', async (_req, reply) => {
    const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const lbl = (m: (typeof KUMA)[number]) => `monitor_name="${esc(m.name)}",monitor_type="${m.type}",monitor_url="${m.url ?? 'null'}",monitor_hostname="null",monitor_port="null"`;
    const lines = [
      '# HELP monitor_cert_days_remaining The number of days remaining until the certificate expires',
      '# TYPE monitor_cert_days_remaining gauge',
      ...KUMA.filter((m) => m.cert !== undefined).map((m) => `monitor_cert_days_remaining{${lbl(m)}} ${m.cert}`),
      '# HELP monitor_cert_is_valid Is the certificate still valid? (1 = Yes, 0= No)',
      '# TYPE monitor_cert_is_valid gauge',
      ...KUMA.filter((m) => m.cert !== undefined).map((m) => `monitor_cert_is_valid{${lbl(m)}} 1`),
      '# HELP monitor_response_time Monitor Response Time (ms)',
      '# TYPE monitor_response_time gauge',
      ...KUMA.map((m) => `monitor_response_time{${lbl(m)}} ${m.status === 1 ? Math.round(m.ms * (0.85 + Math.random() * 0.3)) : m.ms}`),
      '# HELP monitor_status Monitor Status (1 = UP, 0= DOWN, 2= PENDING, 3= MAINTENANCE)',
      '# TYPE monitor_status gauge',
      ...KUMA.map((m) => `monitor_status{${lbl(m)}} ${m.status}`),
      '# HELP process_cpu_user_seconds_total Total user CPU time spent in seconds.',
      '# TYPE process_cpu_user_seconds_total counter',
      'process_cpu_user_seconds_total 1234.5',
    ];
    reply.type('text/plain; version=0.0.4; charset=utf-8');
    return lines.join('\n') + '\n';
  });
  return app;
}

// ------------------------------------------------------------------ Glances (v4 and v3)

function glances(api: 3 | 4, auth?: { user: string; pass: string }, host = 'pve'): FastifyInstance {
  const app = Fastify({ logger: false });
  if (auth)
    app.addHook('onRequest', async (req, reply) => {
      if (req.headers.authorization !== basic(auth.user, auth.pass)) return reply.code(401).send({ detail: 'Unauthorized' });
    });
  const p = `/api/${api}`;
  const big = host === 'pve';
  const jitter = (v: number, d: number) => Math.round((v + (Math.random() - 0.5) * d) * 10) / 10;
  app.get(`${p}/system`, async () => ({ os_name: 'Linux', hostname: host, platform: '64bit', linux_distro: big ? 'Debian GNU/Linux 13' : 'Debian GNU/Linux 12', os_version: '6.14.8-2-pve', hr_name: big ? 'Debian GNU/Linux 13 64bit' : 'Debian GNU/Linux 12 64bit' }));
  app.get(`${p}/cpu`, async () => ({ total: jitter(big ? 31 : 4, 8), user: 20.1, system: 6.3, idle: 68.9, cpucore: big ? 4 : 1 }));
  app.get(`${p}/mem`, async () => (big ? { total: 16.6e9, available: 2.1e9, percent: 87.4, used: 14.5e9, free: 0.6e9 } : { total: 0.53e9, available: 0.31e9, percent: 41.5, used: 0.22e9, free: 0.2e9 }));
  app.get(`${p}/load`, async () => (big ? { min1: jitter(1.9, 0.4), min5: 1.62, min15: 1.41, cpucore: 4 } : { min1: 0.08, min5: 0.05, min15: 0.01, cpucore: 1 }));
  app.get(`${p}/fs`, async () =>
    big
      ? [
          { device_name: '/dev/mapper/pve-root', fs_type: 'ext4', mnt_point: '/', size: 68.5e9, used: 21.3e9, free: 43.7e9, percent: 31.1 },
          { device_name: '/dev/mapper/pve-root', fs_type: 'ext4', mnt_point: '/etc/hosts', size: 68.5e9, used: 21.3e9, free: 43.7e9, percent: 31.1 },
          { device_name: 'tmpfs', fs_type: 'tmpfs', mnt_point: '/run', size: 1.6e9, used: 0.002e9, percent: 0.1 },
          { device_name: '/dev/sdb1', fs_type: 'ext4', mnt_point: '/mnt/backup', size: 0.98e12, used: 0.89e12, free: 0.09e12, percent: 90.8 },
        ]
      : [
          { device_name: '/dev/sdc1', fs_type: 'fuseblk', mnt_point: '/srv/media1', size: 4e12, used: 3.1e12, percent: 77.5 },
          { device_name: '/dev/sdd1', fs_type: 'ntfs3', mnt_point: '/srv/media2', size: 2e12, used: 0.8e12, percent: 40 },
        ],
  );
  app.get(`${p}/sensors`, async () =>
    big
      ? [
          { label: 'Package id 0', value: jitter(58, 6), unit: 'C', type: 'temperature_core', warning: 80, critical: 100 },
          { label: 'Core 0', value: jitter(55, 6), unit: 'C', type: 'temperature_core', warning: 80, critical: 100 },
          { label: 'acpitz 1', value: 27.8, unit: 'C', type: 'temperature_core', warning: null, critical: null },
          { label: 'nvme Composite', value: 49, unit: 'C', type: 'temperature_core', warning: 70, critical: 85 },
          { label: 'cpu_fan', value: 1420, unit: 'R', type: 'fan_speed' },
        ]
      : [],
  );
  app.get(`${p}/uptime`, async (_r, reply) => reply.type('application/json').send(JSON.stringify(big ? '3 days, 1:08:20' : '41 days, 7:30:02')));
  app.get(`${p}/quicklook`, async () => ({ cpu_name: big ? 'Intel(R) Core(TM) i5-4570 CPU @ 3.20GHz' : 'Intel(R) Celeron(R) J4105 CPU @ 1.50GHz', percent: 30 }));
  return app;
}

// ------------------------------------------------------------------ Portainer (https, self-signed)

function portainer(): FastifyInstance {
  const tls = selfSigned();
  const app = Fastify({ logger: false, ...(tls ? { https: tls } : {}) }) as unknown as FastifyInstance;
  app.addHook('onRequest', async (req, reply) => {
    if (req.headers['x-api-key'] !== 'ptr_demo-portainer') return reply.code(401).send({ message: 'Unauthorized', details: 'A valid authorisation token is missing' });
  });
  const id = (n: number) => n.toString(16).padStart(4, '0').repeat(16);
  const mk = (n: number, name: string, image: string, state: string, status: string, project?: string) => ({
    Id: id(n),
    Names: [`/${name}`],
    Image: image,
    State: state,
    Status: status,
    Created: Math.floor((now() - n * DAY) / 1000),
    Labels: { ...(project ? { 'com.docker.compose.project': project, 'com.docker.compose.service': name } : {}), 'demo.secret': 'should-never-reach-the-browser' },
    // Real Docker never puts Env in the list API; the mock adds one to prove it is dropped.
    Env: ['TELEGRAM_TOKEN=should-never-reach-the-browser'],
  });
  const containers: Record<number, Array<ReturnType<typeof mk>>> = {
    1: [
      mk(1, 'gluetun', 'qmcgaw/gluetun:latest', 'running', 'Up 3 days (healthy)', 'media'),
      mk(2, 'qbittorrent', 'lscr.io/linuxserver/qbittorrent:latest', 'running', 'Up 3 days', 'media'),
      mk(3, 'sonarr', 'lscr.io/linuxserver/sonarr:latest', 'running', 'Up 3 days (healthy)', 'media'),
      mk(4, 'radarr', 'lscr.io/linuxserver/radarr:latest', 'running', 'Up 3 days (healthy)', 'media'),
      mk(5, 'prowlarr', 'lscr.io/linuxserver/prowlarr:latest', 'running', 'Up 3 days', 'media'),
      mk(6, 'calibre', 'lscr.io/linuxserver/calibre:latest', 'exited', 'Exited (1) 2 days ago', 'media'),
      mk(7, 'flaresolverr', 'ghcr.io/flaresolverr/flaresolverr:latest', 'running', 'Up 3 days', 'media'),
      mk(8, 'tdarr', 'ghcr.io/haveagitgat/tdarr:latest', 'running', 'Up 2 hours (unhealthy)', 'media'),
      mk(9, 'autoheal', 'willfarrell/autoheal:latest', 'running', 'Up 3 days (healthy)', 'media'),
    ],
    2: [mk(10, 'tvheadend', 'lscr.io/linuxserver/tvheadend:latest', 'running', 'Up 12 days'), mk(11, 'portainer_agent', 'portainer/agent:2.27.0', 'running', 'Up 12 days')],
  };
  const statusFor = (state: string) => (state === 'running' ? 'Up Less than a second' : 'Exited (0) Less than a second ago');
  app.get('/api/system/status', async () => ({ Version: '2.27.0', InstanceID: 'demo-instance' }));
  app.get('/api/endpoints', async () => [
    { Id: 1, Name: 'media', Type: 1, URL: 'unix:///var/run/docker.sock', Status: 1, Snapshots: [{ RunningContainerCount: 8, StoppedContainerCount: 1 }] },
    { Id: 2, Name: 'plex', Type: 2, URL: 'tcp://192.168.1.21:9001', Status: 1, Snapshots: [{ RunningContainerCount: 2, StoppedContainerCount: 0 }] },
    { Id: 3, Name: 'old-laptop', Type: 2, URL: 'tcp://192.168.1.77:9001', Status: 2, Snapshots: [] },
  ]);
  app.get<{ Params: { eid: string } }>('/api/endpoints/:eid/docker/containers/json', async (req, reply) => {
    const list = containers[Number(req.params.eid)];
    if (!list) return reply.code(502).send({ message: 'Unable to reach the environment' });
    return list;
  });
  app.post<{ Params: { eid: string; cid: string; action: string } }>('/api/endpoints/:eid/docker/containers/:cid/:action', async (req, reply) => {
    const c = containers[Number(req.params.eid)]?.find((x) => x.Id === req.params.cid);
    if (!c) return reply.code(404).send({ message: 'No such container' });
    const a = req.params.action;
    if (a === 'start') {
      if (c.State === 'running') return reply.code(304).send();
      c.State = 'running';
    } else if (a === 'stop') {
      if (c.State !== 'running') return reply.code(304).send();
      c.State = 'exited';
    } else if (a === 'restart') c.State = 'running';
    else return reply.code(404).send({ message: 'page not found' });
    c.Status = statusFor(c.State);
    return reply.code(204).send();
  });
  app.get('/api/stacks', async () => [
    { Id: 1, Name: 'media', Type: 2, EndpointId: 1, Status: 1, CreationDate: Math.floor((now() - 200 * DAY) / 1000), UpdateDate: Math.floor((now() - 3 * DAY) / 1000), Env: [{ name: 'VPN_PASSWORD', value: 'should-never-reach-the-browser' }] },
    { Id: 2, Name: 'monitoring', Type: 2, EndpointId: 1, Status: 2, CreationDate: Math.floor((now() - 40 * DAY) / 1000), UpdateDate: 0, Env: [] },
  ]);
  return app;
}

// ------------------------------------------------------------------ TrueNAS (REST v2.0)

function truenas(): FastifyInstance {
  const app = Fastify({ logger: false });
  app.addHook('onRequest', async (req, reply) => {
    if (req.headers.authorization !== 'Bearer demo-truenas') return reply.code(401).send({ message: 'Not authenticated' });
  });
  const p = '/api/v2.0';
  app.get(`${p}/system/info`, async () => ({ version: 'TrueNAS-SCALE-24.10.2', hostname: 'vault', uptime_seconds: 19 * 86400 + 3600 * 5, physmem: 32 * GB, model: 'Intel(R) Xeon(R) E-2224', system_product: 'Fictional NAS 4-bay', cores: 4, loadavg: [0.2, 0.3, 0.3] }));
  app.get(`${p}/pool`, async () => [
    { id: 1, name: 'tank', status: 'ONLINE', healthy: true, size: 21.8 * TB, allocated: 14.2 * TB, free: 7.6 * TB, scan: { function: 'SCRUB', state: 'FINISHED', end_time: { $date: now() - 6 * DAY } } },
    { id: 2, name: 'scratch', status: 'DEGRADED', healthy: false, size: 0.93 * TB, allocated: 0.41 * TB, free: 0.52 * TB, scan: null },
  ]);
  app.get(`${p}/alert/list`, async () => [
    { uuid: 'a1', level: 'CRITICAL', klass: 'VolumeStatus', formatted: 'Pool scratch state is DEGRADED: One or more devices has been removed.', dismissed: false, datetime: { $date: now() - 5 * HOUR } },
    { uuid: 'a2', level: 'WARNING', klass: 'SMART', formatted: 'Device: /dev/sdd [SAT], 8 Currently unreadable (pending) sectors.', dismissed: false, datetime: { $date: now() - DAY } },
    { uuid: 'a3', level: 'INFO', klass: 'Update', formatted: 'Update available: TrueNAS-SCALE-25.04.0', dismissed: false, datetime: { $date: now() - 3 * DAY } },
    { uuid: 'a4', level: 'WARNING', klass: 'Old', formatted: 'Dismissed alert', dismissed: true, datetime: { $date: now() - 9 * DAY } },
  ]);
  app.post(`${p}/disk/temperatures`, async () => ({ sda: 34, sdb: 36, sdc: 41, sdd: 47, nvme0n1: null }));
  return app;
}

// ------------------------------------------------------------------ start

export async function start(host: string): Promise<void> {
  const servers: Array<[FastifyInstance, number, string]> = [
    [jackett(), PORTS.jackett, 'Jackett'],
    [autobrr(), PORTS.autobrr, 'Autobrr'],
    [pihole(), PORTS.pihole, 'Pi-hole'],
    [adguard(), PORTS.adguard, 'AdGuard Home'],
    [kuma(), PORTS.uptimekuma, 'Uptime Kuma'],
    [glances(4), PORTS.glances, 'Glances v4'],
    [glances(3, { user: 'glances', pass: 'demo-glances' }, 'smb'), PORTS.glances3, 'Glances v3'],
    [portainer(), PORTS.portainer, 'Portainer (https)'],
    [truenas(), PORTS.truenas, 'TrueNAS'],
  ];
  for (const [app, port, name] of servers) {
    await app.listen({ port, host });
    console.log(`mock ${name} on ${host}:${port}`);
  }
}

