import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DlClientState, DlClientSummary, DlHistoryItem, RssState } from '@controlarr/shared';
import { buildApp, type Built } from '../src/app';
import { loadConfig } from '../src/config';
import { clockToSeconds } from '../src/services/downloaders/common';
import { parseSabHistory, parseSabQueue, parseSabWarnings, sabLimit, sabPausedUntil, sabProcessingItems } from '../src/services/downloaders/sabnzbd';
import { big, nzbWarnings, parseNzbGroups, parseNzbHistory } from '../src/services/downloaders/nzbget';
import { parseTrTorrents, trLimits } from '../src/services/downloaders/transmission';
import { deLimit, parseDeTorrents } from '../src/services/downloaders/deluge';
import { parseRssItems, parseRssRules, torrentToItem } from '../src/services/downloaders/qbit';
import { detectDone, newTracker } from '../src/services/downloaders';

const GB = 1024 ** 3;

describe('SABnzbd parsing', () => {
  it('normalises queue slots and gives the global speed to the downloading item', () => {
    const { items, speed } = parseSabQueue({
      kbpersec: '2048',
      slots: [
        { nzo_id: 'SABnzbd_nzo_a', filename: 'A', status: 'Downloading', mb: '1000', mbleft: '250', cat: 'tv', priority: 'High', timeleft: '0:02:05' },
        { nzo_id: 'SABnzbd_nzo_b', filename: 'B', status: 'Paused', mb: '500', mbleft: '500', cat: '*', priority: '-1', labels: ['DUPLICATE'] },
        { nzo_id: 'SABnzbd_nzo_c', filename: 'C', status: 'Propagating', mb: '10', mbleft: '10', priority: 'Force' },
      ],
    });
    expect(speed).toBe(2048 * 1024);
    expect(items[0]).toMatchObject({ id: 'SABnzbd_nzo_a', state: 'downloading', progress: 0.75, eta: 125, category: 'tv', priority: 'high', dlSpeed: 2048 * 1024 });
    expect(items[1]).toMatchObject({ state: 'paused', category: undefined, priority: 'low', error: 'DUPLICATE', dlSpeed: 0 });
    expect(items[2]).toMatchObject({ state: 'queued', stateLabel: 'Propagating', priority: 'force' });
  });

  it('reads history with failure reasons and post-processing stages', () => {
    const slots = [
      { nzo_id: 'x', name: 'Done', status: 'Completed', bytes: 100, completed: 1700000000, category: 'movies' },
      { nzo_id: 'y', name: 'Bad', status: 'Failed', fail_message: 'Repair failed, not enough repair blocks (14 short)', bytes: 50 },
      { nzo_id: 'z', name: 'Busy', status: 'Extracting', action_line: 'Unpacking: 3/5', bytes: 70 },
    ];
    const h = parseSabHistory(slots);
    expect(h.map((x) => x.status)).toEqual(['completed', 'failed', 'processing']);
    expect(h[0].completedAt).toBe(1700000000 * 1000);
    expect(h[1].reason).toMatch(/Repair failed/);
    expect(sabProcessingItems(slots)).toEqual([expect.objectContaining({ id: 'z', state: 'processing', stage: 'Unpacking: 3/5', progress: 1 })]);
  });

  it('understands speed limits, timed pauses and both warning formats', () => {
    expect(sabLimit({ speedlimit: '100', speedlimit_abs: '10485760' })).toBe(0);
    expect(sabLimit({ speedlimit: '50', speedlimit_abs: '5242880' })).toBe(5242880);
    expect(sabPausedUntil({ pause_int: '0' })).toBeUndefined();
    expect(sabPausedUntil({ pause_int: '12:30' }, 0)).toBe(750_000);
    expect(parseSabWarnings([{ text: 'Server timed out', type: 'WARNING' }, 'Disk full'])).toEqual(['Disk full', 'Server timed out']);
    expect(clockToSeconds('1:00:00:05')).toBe(86405);
    expect(clockToSeconds('')).toBe(-1);
  });
});

describe('NZBGet parsing', () => {
  it('combines Lo/Hi sizes and maps statuses, priorities and the Sonarr "drone" id', () => {
    expect(big(5, 1)).toBe(2 ** 32 + 5);
    expect(big(undefined, undefined, 2)).toBe(2 * 1024 * 1024);
    const items = parseNzbGroups(
      [
        { NZBID: 7, NZBName: 'Show.S01E01', Status: 'DOWNLOADING', FileSizeMB: 1000, RemainingSizeMB: 400, MaxPriority: 50, Health: 1000, CriticalHealth: 900, Parameters: [{ Name: 'drone', Value: 'ABC123' }] },
        { NZBID: 8, NZBName: 'Movie', Status: 'UNPACKING', FileSizeMB: 100, RemainingSizeMB: 0, PostInfoText: 'Unpacking Movie', PostStageProgress: 400 },
        { NZBID: 9, NZBName: 'Broken', Status: 'QUEUED', FileSizeMB: 100, RemainingSizeMB: 100, Health: 700, CriticalHealth: 900, MaxPriority: 900 },
      ],
      1_000_000,
    );
    expect(items[0]).toMatchObject({ id: '7', altIds: ['abc123'], state: 'downloading', priority: 'high', progress: 0.6, dlSpeed: 1_000_000 });
    expect(items[0].eta).toBe(Math.round((400 * 1024 * 1024) / 1_000_000));
    expect(items[1]).toMatchObject({ state: 'processing', stage: 'Unpacking Movie 40%', progress: 1 });
    expect(items[2]).toMatchObject({ state: 'error', priority: 'force' });
    expect(items[2].error).toMatch(/below critical/);
  });

  it('turns history statuses into plain reasons', () => {
    const h = parseNzbHistory([
      { NZBID: 1, Name: 'Ok', Status: 'SUCCESS/ALL', HistoryTime: 10 },
      { NZBID: 2, Name: 'Par', Status: 'FAILURE/PAR' },
      { NZBID: 3, Name: 'Health', Status: 'FAILURE/HEALTH' },
      { NZBID: 4, Name: 'Dupe', Status: 'DELETED/DUPE' },
      { NZBID: 5, Name: 'Hidden', Status: 'SUCCESS/ALL', Kind: 'DUP' },
    ]);
    expect(h.map((x) => [x.status, x.reason])).toEqual([
      ['completed', undefined],
      ['failed', 'Repair failed — not enough recovery blocks'],
      ['failed', 'Too many missing articles (health check failed)'],
      ['deleted', 'Duplicate'],
    ]);
    expect(h[0].completedAt).toBe(10_000);
  });

  it('warns about a nearly full disk and recent log warnings', () => {
    const w = nzbWarnings({ FreeDiskSpaceMB: 1024 }, [{ Kind: 'INFO', Text: 'x' }, { Kind: 'WARNING', Time: 1000, Text: 'Article not found' }], 1_000_000);
    expect(w[0]).toMatch(/almost full: 1\.0 GB/);
    expect(w).toContain('Article not found');
  });
});

describe('Transmission and Deluge parsing', () => {
  it('maps Transmission status codes, errors and labels', () => {
    const items = parseTrTorrents([
      { hashString: 'ABCDEF', name: 'a', status: 4, percentDone: 0.5, sizeWhenDone: 100, leftUntilDone: 50, rateDownload: 10, peersSendingToUs: 2, eta: 5, labels: ['tv'], bandwidthPriority: 1 },
      { hashString: 'b', status: 4, percentDone: 0.1, rateDownload: 0, peersSendingToUs: 0 },
      { hashString: 'c', status: 0, percentDone: 1, eta: -1 },
      { hashString: 'd', status: 6, error: 2, errorString: 'Tracker 404' },
      { hashString: 'e', status: 6, error: 1, errorString: 'warning only', rateUpload: 1 },
    ]);
    expect(items[0]).toMatchObject({ id: 'abcdef', state: 'downloading', category: 'tv', priority: 'high', eta: 5 });
    expect(items[1]).toMatchObject({ state: 'stalled' });
    expect(items[2]).toMatchObject({ state: 'paused', stateLabel: 'Completed · Stopped', eta: -1 });
    expect(items[3]).toMatchObject({ state: 'error', error: 'Tracker 404' });
    expect(items[4]).toMatchObject({ state: 'seeding', error: 'warning only' });
    expect(trLimits({ 'speed-limit-down': 500, 'speed-limit-down-enabled': true })).toMatchObject({ dl: 500_000, up: 0 });
  });

  it('maps Deluge states and units', () => {
    const items = parseDeTorrents({
      AAA: { name: 'x', state: 'Downloading', progress: 25, total_wanted: 400, total_done: 100, download_payload_rate: 5, num_seeds: 3, eta: 0, label: 'tv', time_added: 1.5 },
      bbb: { name: 'y', state: 'Error', message: 'No space left on device' },
      ccc: { name: 'z', state: 'Paused', progress: 100 },
    });
    expect(items[0]).toMatchObject({ id: 'aaa', state: 'downloading', progress: 0.25, left: 300, eta: -1, category: 'tv', addedAt: 1500 });
    expect(items[1]).toMatchObject({ state: 'error', error: 'No space left on device' });
    expect(items[2]).toMatchObject({ state: 'paused', stateLabel: 'Completed · Paused' });
    expect(deLimit(-1)).toBe(0);
    expect(deLimit(100)).toBe(102400);
  });

  it('maps qBittorrent torrents too', () => {
    const t = torrentToItem({ hash: 'ABC', name: 'q', size: 10, progress: 0.5, dlspeed: 1, upspeed: 0, eta: 8640000, state: 'stalledDL', category: '', num_seeds: 0, num_leechs: 1, amount_left: 5 } as never);
    expect(t).toMatchObject({ id: 'abc', state: 'stalled', eta: -1, category: undefined, left: 5 });
  });
});

describe('qBittorrent RSS parsing', () => {
  it('walks nested folders and joins paths with a backslash', () => {
    const feeds = parseRssItems({
      'Linux ISOs': { uid: '{1}', url: 'https://example.org/linux.xml', title: 'Linux', isLoading: false, hasError: false, articles: [{ id: 'a1', title: 'Distro 1', isRead: false }, { id: 'a2', title: 'Distro 2', isRead: true }] },
      TV: { Shows: { url: 'https://example.org/tv.xml', hasError: true } },
    });
    expect(feeds).toHaveLength(2);
    expect(feeds[0]).toMatchObject({ path: 'Linux ISOs', name: 'Linux', unread: 1, hasError: false });
    expect(feeds[1]).toMatchObject({ path: 'TV\\Shows', name: 'Shows', hasError: true, articles: [] });
  });

  it('reads rules from qBittorrent 4.x and 5.x', () => {
    const rules = parseRssRules({
      Old: { enabled: true, mustContain: '1080p', assignedCategory: 'tv', affectedFeeds: ['https://example.org/tv.xml'], useRegex: false },
      New: { enabled: false, mustContain: 'x', torrentParams: { category: 'movies' }, lastMatch: '' },
    });
    expect(rules[0]).toMatchObject({ name: 'Old', enabled: true, category: 'tv', affectedFeeds: ['https://example.org/tv.xml'] });
    expect(rules[1]).toMatchObject({ name: 'New', enabled: false, category: 'movies' });
    expect(rules[1].raw).toHaveProperty('torrentParams');
  });
});

describe('completion detection', () => {
  const item = (id: string, progress: number) => ({ id, name: id, state: 'downloading' as const, stateLabel: '', progress, size: 10, left: 0, dlSpeed: 0, upSpeed: 0, eta: -1 });
  const summary = { dlSpeed: 0, upSpeed: 0, dlLimit: 0, upLimit: 0, altSpeed: false, paused: false, warnings: [] };

  it('primes on the first poll, then reports torrents crossing 100 %', () => {
    const t = newTracker();
    expect(detectDone(t, { summary, items: [item('a', 0.5), item('b', 1)] }).finished).toEqual([]);
    const ev = detectDone(t, { summary, items: [item('a', 1), item('b', 1), item('c', 1)] });
    expect(ev.finished.map((f) => f.name)).toEqual(['a']);
  });

  it('reports new Usenet history entries once, failures separately', () => {
    const t = newTracker();
    const h = (id: string, status: DlHistoryItem['status'], reason?: string): DlHistoryItem => ({ id, name: id, status, size: 1, reason });
    detectDone(t, { summary, items: [], recent: [h('old', 'completed'), h('pp', 'processing')] });
    const ev = detectDone(t, { summary, items: [], recent: [h('pp', 'completed'), h('new', 'failed', 'Unpack failed'), h('old', 'completed')] });
    expect(ev.finished.map((f) => f.name)).toEqual(['pp']);
    expect(ev.failed).toEqual([{ name: 'new', reason: 'Unpack failed' }]);
    expect(detectDone(t, { summary, items: [], recent: [h('pp', 'completed')] }).finished).toEqual([]);
  });
});

// ------------------------------------------------------------------ gateway routes against fake clients

function fakeClients() {
  const calls: Array<{ path: string; body: string }> = [];
  const st = { sabExtra: [] as unknown[], delugeLoggedIn: 0, delugeConnected: false, delugeExpireOnce: true, trAlt: false };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = new URL(req.url!, 'http://x');
      calls.push({ path: req.url!, body });
      const json = (code: number, v: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(code, { 'content-type': 'application/json', ...headers });
        res.end(JSON.stringify(v));
      };
      // SABnzbd
      if (url.pathname === '/api') {
        if (url.searchParams.get('apikey') !== 'sabkey') return json(200, { status: false, error: 'API Key Incorrect' });
        const mode = url.searchParams.get('mode');
        if (mode === 'version') return json(200, { version: '4.3.3' });
        if (mode === 'queue' && !url.searchParams.get('name'))
          return json(200, { queue: { paused: false, kbpersec: '1024', speedlimit: '100', mbleft: '100', diskspace1: '10', slots: [{ nzo_id: 'SABnzbd_nzo_q1', filename: 'Show.S01E01', status: 'Downloading', mb: '200', mbleft: '100', cat: 'tv', priority: 'Normal', timeleft: '0:01:40' }] } });
        if (mode === 'history') return json(200, { history: { slots: [...st.sabExtra, { nzo_id: 'SABnzbd_nzo_h1', name: 'Old', status: 'Failed', fail_message: 'Out of retention', bytes: 5 }] } });
        if (mode === 'warnings') return json(200, { warnings: [] });
        if (mode === 'server_stats') return json(200, { day: 1, week: 2, month: 3, total: 4 });
        if (mode === 'get_cats') return json(200, { categories: ['*', 'tv'] });
        return json(200, { status: true, nzo_ids: ['SABnzbd_nzo_new'] });
      }
      // NZBGet
      if (url.pathname === '/jsonrpc') {
        if (req.headers.authorization !== 'Basic ' + Buffer.from('nzb:pw').toString('base64')) return json(401, {});
        const { method, id } = JSON.parse(body);
        const r = (result: unknown) => json(200, { version: '1.1', id, result });
        if (method === 'version') return r('24.3');
        if (method === 'status') return r({ DownloadRate: 500, DownloadLimit: 0, DownloadPaused: true, FreeDiskSpaceMB: 50_000 });
        if (method === 'listgroups') return r([{ NZBID: 12, NZBName: 'Movie.2020', Status: 'QUEUED', FileSizeMB: 10, RemainingSizeMB: 10, MaxPriority: 0, Parameters: [{ Name: 'drone', Value: 'DRONE1' }] }]);
        if (method === 'history') return r([]);
        if (method === 'log') return r([]);
        if (method === 'editqueue') return r(true);
        if (method === 'append') return r(42);
        return r(true);
      }
      // Transmission
      if (url.pathname === '/transmission/rpc') {
        if (req.headers['x-transmission-session-id'] !== 'sid1') return json(409, {}, { 'X-Transmission-Session-Id': 'sid1' });
        const { method, arguments: args } = JSON.parse(body);
        const ok = (a: unknown = {}) => json(200, { result: 'success', arguments: a });
        if (method === 'session-get') return ok({ version: '4.0.6', 'alt-speed-enabled': st.trAlt, 'speed-limit-down': 100, 'speed-limit-down-enabled': true, 'download-dir': '/dl' });
        if (method === 'session-set') {
          st.trAlt = Boolean(args['alt-speed-enabled']);
          return ok();
        }
        if (method === 'session-stats') return ok({ downloadSpeed: 300, uploadSpeed: 20 });
        if (method === 'free-space') return ok({ 'size-bytes': 5 * GB });
        if (method === 'torrent-get') return ok({ torrents: [{ hashString: 'AAAA1111', name: 'Distro.iso', status: 4, percentDone: 0.5, sizeWhenDone: 100, leftUntilDone: 50, rateDownload: 300, peersSendingToUs: 3, eta: 10 }] });
        if (method === 'torrent-add') return ok({ 'torrent-duplicate': { hashString: 'x' } });
        return ok();
      }
      // Deluge
      if (url.pathname === '/json') {
        const { method, params, id } = JSON.parse(body);
        const ok = (result: unknown, headers: Record<string, string> = {}) => json(200, { id, result, error: null }, headers);
        if (method === 'auth.login') {
          st.delugeLoggedIn++;
          return params[0] === 'dpw' ? ok(true, { 'set-cookie': `_session_id=s${st.delugeLoggedIn}; Path=/json` }) : ok(false);
        }
        const cookie = String(req.headers.cookie ?? '');
        // First authenticated call pretends the session expired, to exercise the re-login.
        if (!cookie.startsWith('_session_id=') || (st.delugeExpireOnce && cookie === '_session_id=s1')) {
          st.delugeExpireOnce = false;
          return json(200, { id, result: null, error: { message: 'Not authenticated', code: 1 } });
        }
        if (method === 'web.connected') return ok(st.delugeConnected);
        if (method === 'web.get_hosts') return ok([['host1', '127.0.0.1', 58846, 'Offline']]);
        if (method === 'web.connect') {
          st.delugeConnected = params[0] === 'host1';
          return ok(null);
        }
        if (method === 'daemon.info') return ok('2.1.1');
        if (method === 'web.update_ui')
          return ok(st.delugeConnected ? { connected: true, torrents: { bbbb2222: { name: 'Album', state: 'Seeding', progress: 100, total_wanted: 10, total_done: 10, upload_payload_rate: 4 } }, stats: { download_rate: 0, upload_rate: 4, max_download: -1, free_space: GB } } : { connected: false, torrents: null, stats: {} });
        if (method === 'core.pause_torrents') return json(200, { id, result: null, error: { message: 'Unknown method', code: 2 } });
        return ok(null);
      }
      // qBittorrent RSS (auth bypassed for the subnet: no username/password)
      if (url.pathname === '/api/v2/rss/items') return json(200, { Feeds: { Linux: { uid: '1', url: 'https://example.org/l.xml', articles: [{ id: '1', title: 'Distro', isRead: false }] } } });
      if (url.pathname === '/api/v2/rss/rules') return json(200, { 'Linux 1080p': { enabled: true, mustContain: 'iso', affectedFeeds: ['https://example.org/l.xml'], torrentParams: { category: 'linux' } } });
      if (url.pathname === '/api/v2/rss/setRule' || url.pathname === '/api/v2/rss/refreshItem') {
        res.writeHead(200);
        return res.end('');
      }
      json(404, {});
    });
  });
  return { server, calls, st };
}

describe('download client routes', () => {
  let built: Built;
  let base: string;
  let fake: ReturnType<typeof fakeClients>;
  const ids: Record<string, string> = {};
  const W = { 'x-controlarr': '1', 'content-type': 'application/json' };
  const get = async <T>(p: string) => (await fetch(`${base}${p}`)).json() as Promise<T>;
  const post = (p: string, body: unknown) => fetch(`${base}${p}`, { method: 'POST', headers: W, body: JSON.stringify(body) });

  beforeAll(async () => {
    fake = fakeClients();
    await new Promise<void>((r) => fake.server.listen(0, '127.0.0.1', () => r()));
    const url = `http://127.0.0.1:${(fake.server.address() as { port: number }).port}`;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'controlarr-dl-'));
    const config = { ...loadConfig({ CONTROLARR_DATA: dataDir, CONTROLARR_AUTH: 'off', CONTROLARR_ALLOWED_NETWORKS: '127.0.0.1/32,::1/128', CONTROLARR_WEB_DIR: '/nonexistent' } as NodeJS.ProcessEnv), port: 0 };
    built = await buildApp({ config, startMonitor: false, logger: false });
    await built.app.listen({ port: 0, host: '127.0.0.1' });
    base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
    for (const [type, extra] of [
      ['sabnzbd', { apiKey: 'sabkey' }],
      ['nzbget', { username: 'nzb', password: 'pw' }],
      ['transmission', { baseUrl: `${url}/transmission/rpc` }],
      ['deluge', { password: 'dpw' }],
      ['qbittorrent', {}],
    ] as const) {
      const res = await post('/api/instances', { type, name: type, baseUrl: url, ...extra });
      ids[type] = ((await res.json()) as { id: string }).id;
    }
  });

  afterAll(async () => {
    await built.app.close();
    fake.server.close();
  });

  it('summarises every client in one call', async () => {
    const list = await get<DlClientSummary[]>('/api/downloads/clients');
    const by = Object.fromEntries(list.map((c) => [c.type, c]));
    expect(by.sabnzbd).toMatchObject({ reachable: true, protocol: 'usenet', dlSpeed: 1024 * 1024, version: '4.3.3', counts: { downloading: 1, total: 1 }, stats: { day: 1 } });
    expect(by.nzbget).toMatchObject({ reachable: true, paused: true, dlSpeed: 500, counts: { queued: 1 } });
    expect(by.transmission).toMatchObject({ reachable: true, protocol: 'torrent', dlSpeed: 300, dlLimit: 100_000, diskFree: 5 * GB, capabilities: { altSpeed: true } });
    // Deluge: re-login after "Not authenticated", then connect to the first daemon.
    expect(by.deluge).toMatchObject({ reachable: true, upSpeed: 4, counts: { seeding: 1 }, dlLimit: 0 });
    expect(fake.st.delugeLoggedIn).toBe(2);
    expect(fake.st.delugeConnected).toBe(true);
    // Secrets are never echoed.
    expect(JSON.stringify(list)).not.toMatch(/sabkey|dpw/);
  });

  it('returns normalised items with the ids the *arr apps use', async () => {
    const nzb = await get<DlClientState>(`/api/downloads/${ids.nzbget}/items`);
    expect(nzb.items[0]).toMatchObject({ id: '12', altIds: ['drone1'], name: 'Movie.2020' });
    const tr = await get<DlClientState>(`/api/downloads/${ids.transmission}/items`);
    expect(tr.items[0]).toMatchObject({ id: 'aaaa1111', state: 'downloading', progress: 0.5 });
  });

  it('serves Usenet history and refuses it for torrent clients', async () => {
    const h = await get<DlHistoryItem[]>(`/api/downloads/${ids.sabnzbd}/history`);
    expect(h[0]).toMatchObject({ status: 'failed', reason: 'Out of retention' });
    expect((await fetch(`${base}/api/downloads/${ids.deluge}/history`)).status).toBe(400);
  });

  it('sends item actions in each client dialect', async () => {
    fake.calls.length = 0;
    expect((await post(`/api/downloads/${ids.sabnzbd}/action`, { action: 'priority', ids: ['SABnzbd_nzo_q1'], priority: 'force' })).status).toBe(200);
    expect(fake.calls.some((c) => c.path.includes('mode=queue') && c.path.includes('name=priority') && c.path.includes('value2=2'))).toBe(true);
    await post(`/api/downloads/${ids.nzbget}/action`, { action: 'retry', ids: ['12'] });
    expect(fake.calls.some((c) => c.body.includes('"HistoryRedownload"') && c.body.includes('[12]'))).toBe(true);
    await post(`/api/downloads/${ids.transmission}/action`, { action: 'delete', ids: ['aaaa1111'], deleteFiles: true });
    expect(fake.calls.some((c) => c.body.includes('"torrent-remove"') && c.body.includes('"delete-local-data":true'))).toBe(true);
    // Deluge 1.3 fallback when pause_torrents is unknown.
    expect((await post(`/api/downloads/${ids.deluge}/action`, { action: 'pause', ids: ['bbbb2222'] })).status).toBe(200);
    expect(fake.calls.some((c) => c.body.includes('"core.pause_torrent"'))).toBe(true);
  });

  it('validates input and explains unsupported actions', async () => {
    expect((await post(`/api/downloads/${ids.sabnzbd}/action`, { action: 'explode', ids: ['x'] })).status).toBe(400);
    expect((await post(`/api/downloads/${ids.sabnzbd}/action`, { action: 'pause', ids: [] })).status).toBe(400);
    const r = await post(`/api/downloads/${ids.sabnzbd}/global`, { action: 'alt' });
    expect(r.status).toBe(400);
    expect(((await r.json()) as { error: string }).error).toMatch(/no alternative speed/);
    expect((await post(`/api/downloads/${ids.sabnzbd}/add`, { url: 'magnet:?xt=urn:btih:abc' })).status).toBe(400);
    expect((await post(`/api/downloads/${ids.sabnzbd}/add`, { url: 'javascript:alert(1)' })).status).toBe(400);
    expect((await fetch(`${base}/api/downloads/${ids.sabnzbd}/action`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(403);
  });

  it('adds downloads and toggles alternative speed', async () => {
    expect((await post(`/api/downloads/${ids.sabnzbd}/add`, { url: 'https://indexer.example/get/1.nzb', category: 'tv' })).status).toBe(201);
    expect(fake.calls.some((c) => c.path.includes('mode=addurl') && c.path.includes('cat=tv'))).toBe(true);
    expect((await post(`/api/downloads/${ids.nzbget}/add`, { file: { name: 'x.nzb', data: Buffer.from('<nzb/>').toString('base64') } })).status).toBe(201);
    const dup = await post(`/api/downloads/${ids.transmission}/add`, { url: 'magnet:?xt=urn:btih:abc' });
    expect(dup.status).toBe(409);
    expect((await post(`/api/downloads/${ids.transmission}/global`, { action: 'alt', on: true })).status).toBe(200);
    expect(fake.st.trAlt).toBe(true);
    const tr = await get<DlClientState>(`/api/downloads/${ids.transmission}/items`);
    expect(tr.summary.altSpeed).toBe(true);
  });

  it('raises Finished / failed events for new Usenet history entries', async () => {
    await get(`/api/downloads/${ids.sabnzbd}/items`);
    fake.st.sabExtra.push(
      { nzo_id: 'SABnzbd_nzo_new1', name: 'Fresh.Episode', status: 'Completed', bytes: 2 * GB, category: 'tv' },
      { nzo_id: 'SABnzbd_nzo_new2', name: 'Broken.Movie', status: 'Failed', fail_message: 'Unpacking failed, CRC error', bytes: 1 },
    );
    // Force a fresh poll (an action marks the cache stale).
    await post(`/api/downloads/${ids.sabnzbd}/action`, { action: 'pause', ids: ['SABnzbd_nzo_q1'] });
    await get(`/api/downloads/${ids.sabnzbd}/items`);
    const events = await get<Array<{ kind: string; title: string; detail?: string }>>('/api/events');
    expect(events.find((e) => e.title === 'Finished: Fresh.Episode')).toMatchObject({ kind: 'torrent_done', detail: '2.0 GB · tv · sabnzbd' });
    expect(events.find((e) => e.title === 'Download failed: Broken.Movie')).toMatchObject({ kind: 'media_failed', detail: 'Unpacking failed, CRC error · sabnzbd' });
    expect(events.filter((e) => e.title.includes('Old'))).toEqual([]);
  });

  it('tests connections with fix hints', async () => {
    const ok = await (await fetch(`${base}/api/instances/${ids.sabnzbd}/test`, { method: 'POST', headers: { 'x-controlarr': '1' } })).json();
    expect(ok).toMatchObject({ ok: true, version: '4.3.3' });
    const bad = await (await post('/api/instances/test', { type: 'nzbget', name: 'x', baseUrl: `http://127.0.0.1:${(fake.server.address() as { port: number }).port}`, username: 'nzb', password: 'wrong' })).json();
    expect(bad).toMatchObject({ ok: false });
    expect(bad.hint).toMatch(/ControlUsername/);
    const de = await (await fetch(`${base}/api/instances/${ids.deluge}/test`, { method: 'POST', headers: { 'x-controlarr': '1' } })).json();
    expect(de).toMatchObject({ ok: true, version: '2.1.1' });
  });

  it('reads qBittorrent RSS and enables/disables rules with the full definition', async () => {
    expect((await fetch(`${base}/api/qbit/${ids.sabnzbd}/rss`)).status).toBe(400);
    const rss = await get<RssState>(`/api/qbit/${ids.qbittorrent}/rss`);
    expect(rss.feeds[0]).toMatchObject({ path: 'Feeds\\Linux', unread: 1 });
    expect(rss.rules[0]).toMatchObject({ name: 'Linux 1080p', enabled: true, category: 'linux' });
    fake.calls.length = 0;
    expect((await post(`/api/qbit/${ids.qbittorrent}/rss/rule`, { name: 'Linux 1080p', enabled: false })).status).toBe(200);
    const set = fake.calls.find((c) => c.path === '/api/v2/rss/setRule')!;
    const form = new URLSearchParams(set.body);
    expect(form.get('ruleName')).toBe('Linux 1080p');
    expect(JSON.parse(form.get('ruleDef')!)).toMatchObject({ enabled: false, mustContain: 'iso', torrentParams: { category: 'linux' } });
    expect((await post(`/api/qbit/${ids.qbittorrent}/rss/rule`, { name: 'Nope', enabled: true })).status).toBe(404);
    expect((await post(`/api/qbit/${ids.qbittorrent}/rss/refresh`, { itemPath: 'Feeds\\Linux' })).status).toBe(200);
    expect(new URLSearchParams(fake.calls.at(-1)!.body).get('itemPath')).toBe('Feeds\\Linux');
  });
});
