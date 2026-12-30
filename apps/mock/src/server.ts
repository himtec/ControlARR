/**
 * Server mocks: Proxmox (https, self-signed, 18006), Tdarr (18265), Audiobookshelf (13379),
 * Immich (12283), Cloudflare API (18443, /client/v4). Modelled on the target homelab, fictional data.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import Fastify, { type FastifyInstance } from 'fastify';
import { posterSvg } from './data';

const DAY = 86_400;
const now = () => Math.floor(Date.now() / 1000);
/** Fixed boot time so uptime grows like a real host (no fake reboots). */
const BOOT = now() - 3 * DAY - 4100;

function selfSigned(): { key: Buffer; cert: Buffer } | undefined {
  const dir = path.join(os.tmpdir(), 'controlarr-mock-tls');
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  try {
    if (!fs.existsSync(cert)) {
      fs.mkdirSync(dir, { recursive: true });
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '3650', '-subj', '/CN=pve.mock'], { stdio: 'ignore' });
    }
    return { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  } catch {
    return undefined; // no openssl: serve plain http
  }
}

// ------------------------------------------------------------------ Proxmox

function proxmox(): FastifyInstance {
  const tls = selfSigned();
  const app = Fastify({ logger: false, ...(tls ? { https: tls } : {}) }) as unknown as FastifyInstance;
  app.addHook('onRequest', async (req, reply) => {
    if (req.url === '/') return;
    if (req.headers.authorization !== 'PVEAPIToken=root@pam!controlarr=demo-secret') return reply.code(401).send({ data: null });
  });
  app.get('/', async (_r, reply) => reply.type('text/html').send('<html><head><title>pve - Proxmox Virtual Environment</title></head></html>'));
  const G = 1024 ** 3;
  const guests = [
    { vmid: 200, name: 'web', ip: '192.168.1.26', mem: 0.4, max: 1, unpriv: 1 },
    { vmid: 201, name: 'blog', ip: '192.168.1.27', mem: 0.7, max: 2, unpriv: 1 },
    { vmid: 202, name: 'dashy', ip: '192.168.1.28', mem: 0.2, max: 0.5, unpriv: 1 },
    { vmid: 203, name: 'plex', ip: '192.168.1.21', mem: 2.1, max: 4, unpriv: 1 },
    // In the demo every service runs on 127.0.0.1, so the media guest "owns" them.
    { vmid: 204, name: 'media', ip: '127.0.0.1', mem: 5.6, max: 6, unpriv: 1 },
    { vmid: 205, name: 'nas', ip: '192.168.1.24', mem: 0.3, max: 0.5, unpriv: 0 },
    { vmid: 206, name: 'jellyfin', ip: '192.168.1.22', mem: 1.4, max: 3, unpriv: 1 },
    { vmid: 207, name: 'immich', ip: '192.168.1.23', mem: 2.6, max: 4, unpriv: 1 },
    { vmid: 208, name: 'devbox', ip: '192.168.1.25', mem: 0.3, max: 1, unpriv: 1 },
  ];
  const state = new Map(guests.map((g) => [g.vmid, 'running']));
  const d = <T>(data: T) => ({ data });
  app.get('/api2/json/version', async () => d({ version: '9.2.1', release: '9.2' }));
  app.get('/api2/json/access/permissions', async () => d({ '/': { 'Sys.Audit': 1, 'VM.Audit': 1, 'VM.PowerMgmt': 1 } }));
  app.get('/api2/json/nodes', async () => d([{ node: 'pve', status: 'online', cpu: 0.31, maxcpu: 4, mem: 14.1 * G, maxmem: 15.5 * G, uptime: now() - BOOT }]));
  app.get('/api2/json/nodes/pve/status', async () =>
    d({ cpuinfo: { model: 'Intel(R) Core(TM) i5-4570 CPU @ 3.20GHz', cpus: 4 }, loadavg: ['1.42', '1.10', '0.95'], rootfs: { used: 21 * G, total: 58 * G }, pveversion: 'pve-manager/9.2.1/abcdef', kversion: 'Linux 6.14.8-2-pve', uptime: now() - BOOT }),
  );
  app.get('/api2/json/cluster/resources', async () =>
    d(
      guests.map((g) => ({
        vmid: g.vmid,
        name: g.name,
        type: 'lxc',
        status: state.get(g.vmid),
        node: 'pve',
        cpu: state.get(g.vmid) === 'running' ? 0.02 + (g.vmid % 7) / 50 : 0,
        maxcpu: g.vmid === 204 ? 4 : 2,
        mem: state.get(g.vmid) === 'running' ? g.mem * G : 0,
        maxmem: g.max * G,
        disk: (g.vmid % 9) * 2 * G + 3 * G,
        maxdisk: (g.vmid === 204 ? 48 : 16) * G,
        uptime: state.get(g.vmid) === 'running' ? 3 * DAY : 0,
        tags: g.vmid === 204 ? 'media;docker' : g.vmid === 201 ? 'web;do-not-touch' : '',
      })),
    ),
  );
  app.get<{ Params: { vmid: string } }>('/api2/json/nodes/pve/lxc/:vmid/config', async (req) => {
    const g = guests.find((x) => x.vmid === Number(req.params.vmid))!;
    return d({ hostname: g.name, unprivileged: g.unpriv, net0: `name=eth0,bridge=vmbr0,hwaddr=BC:24:11:00:00:${g.vmid},ip=${g.ip}/24,gw=192.168.1.1,type=veth` });
  });
  app.post<{ Params: { vmid: string; action: string } }>('/api2/json/nodes/pve/lxc/:vmid/status/:action', async (req) => {
    state.set(Number(req.params.vmid), req.params.action === 'shutdown' ? 'stopped' : 'running');
    return d(`UPID:pve:000:${req.params.action}`);
  });
  app.get('/api2/json/nodes/pve/storage', async () =>
    d([
      { storage: 'local', type: 'dir', used: 18 * G, total: 58 * G, active: 1, content: 'iso,vztmpl' },
      { storage: 'local-lvm', type: 'lvmthin', used: 96 * G, total: 151 * G, active: 1, content: 'rootdir,images' },
      { storage: 'backup', type: 'dir', used: 412 * G, total: 465 * G, active: 1, content: 'backup' },
      { storage: '4tbdata', type: 'dir', used: 2.52 * 1024 * G, total: 3.64 * 1024 * G, active: 1, content: 'rootdir' },
    ]),
  );
  app.get('/api2/json/nodes/pve/storage/backup/content', async () =>
    d(guests.filter((g) => g.vmid !== 208).flatMap((g) => [0, 1, 2].map((k) => ({ volid: `backup:backup/vzdump-lxc-${g.vmid}-${k}.tar.zst`, vmid: g.vmid, ctime: now() - k * DAY - 5 * 3600, size: (g.max * 2 + 1) * G })))),
  );
  app.get('/api2/json/nodes/pve/disks/list', async () =>
    d([
      { devpath: '/dev/sda', model: 'Samsung SSD 870 EVO 500GB', health: 'PASSED', wearout: 92, size: 500 * 1e9, type: 'ssd', used: 'LVM' },
      { devpath: '/dev/sdb', model: 'ORICO mSATA (USB)', health: 'PASSED', wearout: 38, size: 128 * 1e9, type: 'usb', used: 'BIOS boot' },
      { devpath: '/dev/sdc', model: 'WD Elements 4TB', health: 'UNKNOWN', size: 4e12, type: 'hdd', used: 'ntfs' },
    ]),
  );
  app.get('/api2/json/nodes/pve/tasks', async () =>
    d([
      { type: 'vzdump', starttime: now() - 6 * 3600 - 7200, endtime: now() - 6 * 3600, status: 'OK' },
      { type: 'vzdump', starttime: now() - 30 * 3600 - 7200, endtime: now() - 30 * 3600, status: 'OK' },
      { type: 'vzdump', id: '208', starttime: now() - 54 * 3600, endtime: now() - 54 * 3600 + 60, status: 'ERROR: Backup of VM 208 failed - unable to create temporary directory' },
      { type: 'vzstart', id: '204', starttime: now() - 3 * DAY, endtime: now() - 3 * DAY + 5, status: 'OK' },
    ]),
  );
  return app;
}

// ------------------------------------------------------------------ Tdarr

function tdarr(): FastifyInstance {
  const app = Fastify({ logger: false });
  let paused = false;
  app.get('/api/v2/status', async () => ({ status: 'good', isProduction: true, os: 'linux', version: '2.45.01', uptime: 180000 }));
  app.post<{ Body: { data?: { collection?: string } } }>('/api/v2/cruddb', async (req) =>
    req.body?.data?.collection === 'StatisticsJSONDB'
      ? { totalFileCount: 4820, totalTranscodeCount: 612, totalHealthCheckCount: 4790, sizeDiff: 812.4, table1Count: 214, table2Count: 612, table3Count: 9, table4Count: 0, table5Count: 4790, table6Count: 3 }
      : {},
  );
  app.get('/api/v2/get-nodes', async () => ({
    'node-1': { _id: 'node-1', nodeName: 'MediaNode', nodePaused: paused, workerLimits: { transcodecpu: 1, transcodegpu: 1, healthcheckcpu: 2, healthcheckgpu: 0 }, workers: paused ? {} : { w1: {}, w2: {} } },
  }));
  app.post<{ Body: { data?: { nodeUpdates?: { nodePaused?: boolean } } } }>('/api/v2/update-node', async (req) => {
    paused = Boolean(req.body?.data?.nodeUpdates?.nodePaused);
    return 'OK';
  });
  return app;
}

// ------------------------------------------------------------------ Audiobookshelf

function abs(): FastifyInstance {
  const app = Fastify({ logger: false });
  app.addHook('onRequest', async (req, reply) => {
    if (req.url === '/status' || req.url.includes('/cover')) return;
    if (req.headers.authorization !== 'Bearer demo-abs') return reply.code(401).send('Unauthorized');
  });
  const books = ['The Quiet Harbour', 'Northern Lines', 'A Year of Small Fires', 'The Salt Cartographer', 'Paper Lanterns', 'Ironbark'];
  const start = Date.now();
  app.get('/status', async () => ({ app: 'audiobookshelf', serverVersion: '2.21.0', isInit: true }));
  app.get('/api/me', async () => ({ username: 'admin', type: 'root' }));
  app.get('/api/libraries', async () => ({ libraries: [{ id: 'lib-books', name: 'Audiobooks', mediaType: 'book' }, { id: 'lib-pods', name: 'Podcasts', mediaType: 'podcast' }] }));
  app.get('/api/users/online', async () => ({
    usersOnline: [{ id: 'u1', username: 'Dad' }],
    openSessions: [{ id: 's1', userId: 'u1', libraryItemId: 'b0', displayTitle: books[0], displayAuthor: 'E. Marlowe', currentTime: 9100 + (Date.now() - start) / 1000, duration: 36000, deviceInfo: { deviceName: 'Pixel 8', clientName: 'Abs Android' } }],
  }));
  app.get<{ Params: { id: string } }>('/api/libraries/:id/items', async (req) => ({
    results: req.params.id === 'lib-books' ? books.map((t, i) => ({ id: `b${i}`, addedAt: Date.now() - i * 2 * DAY * 1000, media: { metadata: { title: t, authorName: ['E. Marlowe', 'J. Okafor', 'R. Lindqvist'][i % 3] } } })) : [],
  }));
  app.post('/api/libraries/:id/scan', async () => 'OK');
  app.get<{ Params: { id: string } }>('/api/items/:id/cover', async (req, reply) => {
    reply.header('Content-Type', 'image/svg+xml');
    return posterSvg(`abs-${req.params.id}`, books[Number(req.params.id.slice(1)) || 0], false);
  });
  return app;
}

// ------------------------------------------------------------------ Immich

function immich(): FastifyInstance {
  const app = Fastify({ logger: false });
  app.addHook('onRequest', async (req, reply) => {
    if (req.url === '/api/server/ping') return;
    if (req.headers['x-api-key'] !== 'demo-immich') return reply.code(401).send({ message: 'Unauthorized' });
  });
  app.get('/api/server/ping', async () => ({ res: 'pong' }));
  app.get('/api/server/version', async () => ({ major: 1, minor: 135, patch: 3 }));
  app.get('/api/users/me', async () => ({ email: 'admin@example.invalid', isAdmin: true }));
  app.get('/api/server/statistics', async () => ({ photos: 48213, videos: 2140, usage: 612 * 1024 ** 3 }));
  app.get('/api/jobs', async () => ({
    thumbnailGeneration: { jobCounts: { active: 1, completed: 0, failed: 0, delayed: 0, waiting: 120, paused: 0 }, queueStatus: { isActive: true, isPaused: false } },
    metadataExtraction: { jobCounts: { active: 0, completed: 0, failed: 0, delayed: 0, waiting: 0, paused: 0 }, queueStatus: { isActive: false, isPaused: false } },
    videoConversion: { jobCounts: { active: 0, completed: 0, failed: 2, delayed: 0, waiting: 14, paused: 0 }, queueStatus: { isActive: false, isPaused: true } },
    smartSearch: { jobCounts: { active: 0, completed: 0, failed: 0, delayed: 0, waiting: 0, paused: 0 }, queueStatus: { isActive: false, isPaused: false } },
    faceDetection: { jobCounts: { active: 0, completed: 0, failed: 0, delayed: 0, waiting: 0, paused: 0 }, queueStatus: { isActive: false, isPaused: false } },
  }));
  return app;
}

// ------------------------------------------------------------------ Cloudflare

function cloudflare(): FastifyInstance {
  const app = Fastify({ logger: false });
  const ACC = '0123456789abcdef0123456789abcdef';
  app.addHook('onRequest', async (req, reply) => {
    if (req.headers.authorization !== 'Bearer demo-cloudflare') return reply.code(403).send({ success: false, errors: [{ message: 'Authentication error' }] });
  });
  const ok = <T>(result: T) => ({ success: true, errors: [], result });
  app.get('/client/v4/user/tokens/verify', async () => ok({ status: 'active' }));
  app.get(`/client/v4/accounts/${ACC}/cfd_tunnel`, async () =>
    ok([
      { id: 't-web', name: 'web', status: 'healthy', connections: [{}, {}, {}, {}] },
      { id: 't-blog', name: 'cloudflared-blog', status: 'healthy', connections: [{}, {}] },
    ]),
  );
  app.get<{ Params: { id: string } }>(`/client/v4/accounts/${ACC}/cfd_tunnel/:id/configurations`, async (req) =>
    ok({
      config: {
        ingress:
          req.params.id === 't-web'
            ? [
                { hostname: 'example.com', service: 'http://localhost:4321' },
                { hostname: 'deploy.example.com', service: 'http://192.168.1.25:9001' },
                { service: 'http_status:404' },
              ]
            : [
                { hostname: 'example.org', service: 'http://localhost:3000' },
                { hostname: 'www.example.org', service: 'http://localhost:3000' },
                { hostname: 'proxmox.example.net', service: 'https://192.168.1.5:8006' },
                { service: 'http_status:404' },
              ],
      },
    }),
  );
  app.get(`/client/v4/accounts/${ACC}/access/apps`, async () => ok([]));
  return app;
}

export async function startServerMocks(host: string) {
  const servers: Array<[string, FastifyInstance, number]> = [
    ['Proxmox', proxmox(), 18006],
    ['Tdarr', tdarr(), 18265],
    ['Audiobookshelf', abs(), 13379],
    ['Immich', immich(), 12283],
    ['Cloudflare', cloudflare(), 18443],
  ];
  for (const [name, app, port] of servers) {
    await app.listen({ port, host });
    console.log(`mock ${name.padEnd(12)} ${name === 'Proxmox' ? 'https' : 'http'}://${host}:${port}`);
  }
}
