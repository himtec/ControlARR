/**
 * Media mocks: Lidarr (18686), Prowlarr (19696), Plex (13240), Jellyfin (18096), ControlARR helper (18456).
 * Fictional data only.
 */
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { Album, Artist } from '@controlarr/shared';
import { posterSvg } from './data';

export interface SharedState {
  scenario: 'ok' | 'down' | 'leak' | 'detached';
}

const DAY = 86400_000;
const iso = (t: number) => new Date(t).toISOString();

function server(name: string): FastifyInstance {
  const app = Fastify({ logger: false });
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_r, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))));
  app.setNotFoundHandler((req, reply) => reply.code(404).send({ message: `${name} mock: no route ${req.method} ${req.url}` }));
  return app;
}

const paged = <T>(list: T[], q: Record<string, string>) => {
  const page = Number(q.page ?? 1);
  const pageSize = Number(q.pageSize ?? 20);
  return { page, pageSize, totalRecords: list.length, records: list.slice((page - 1) * pageSize, page * pageSize) };
};

function requireKey(key: string) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.url.startsWith('/MediaCover/')) return;
    const got = req.headers['x-api-key'] ?? (req.query as Record<string, string>).apikey;
    if (got !== key) return reply.code(401).send({ message: 'Unauthorized' });
  };
}

const svg = (reply: FastifyReply, key: string, title: string, wide = false) => {
  reply.header('Content-Type', 'image/svg+xml').header('Cache-Control', 'max-age=3600');
  return posterSvg(key, title, wide);
};

/** Webhook connection endpoints shared by the *arr mocks. Sends a Test event like the real apps do. */

/** Shared fake log stream for the *arr mocks. */
export function logs(app: FastifyInstance, api: string, appName: string) {
  const levels = ['info', 'info', 'info', 'debug', 'warn', 'info', 'error'];
  const msgs = [
    'RSS Sync Completed. Reports found: 120, Reports grabbed: 1',
    'Refreshing information for 16 items',
    'Import completed for Glass.Orbit.S03E05.1080p.WEB-DL-NTb',
    'Housekeeping: cleaned 12 unused records',
    'Indexer DemoIndexer returned HTTP 429, backing off for 15 minutes',
    'Download client qBittorrent: torrent added',
    'Unable to connect to indexer OpenTracker: blocked by CloudFlare Protection',
  ];
  app.get(`${api}/log`, async (req) => {
    const q = req.query as Record<string, string>;
    const all = Array.from({ length: 120 }, (_, i) => ({
      id: 1000 - i,
      time: new Date(Date.now() - i * 7 * 60_000).toISOString(),
      level: levels[i % levels.length],
      logger: `${appName}.${['RssSync', 'Refresh', 'Import', 'Housekeeping', 'Indexer', 'Download', 'Indexer'][i % 7]}Service`,
      message: msgs[i % msgs.length],
      exception: i % 7 === 6 ? 'System.Net.WebException: The remote server returned an error: (403) Forbidden.' : undefined,
    })).filter((r) => !q.level || q.level === 'all' || r.level === q.level || (q.level === 'warn' && r.level === 'error'));
    const page = Number(q.page ?? 1);
    const size = Number(q.pageSize ?? 50);
    return { page, pageSize: size, totalRecords: all.length, records: all.slice((page - 1) * size, page * size) };
  });
}

export function notifications(app: FastifyInstance, api: string) {
  const list: Array<Record<string, unknown>> = [];
  const schema = [
    {
      name: '',
      implementation: 'Webhook',
      configContract: 'WebhookSettings',
      onGrab: false,
      onDownload: false,
      onUpgrade: false,
      onHealthIssue: false,
      onHealthRestored: false,
      onManualInteractionRequired: false,
      onApplicationUpdate: false,
      includeHealthWarnings: false,
      fields: [
        { name: 'url', value: '' },
        { name: 'method', value: 1 },
        { name: 'username' },
        { name: 'password' },
      ],
    },
  ];
  const test = async (n: Record<string, unknown>) => {
    const url = (n.fields as Array<{ name: string; value: string }>).find((f) => f.name === 'url')?.value;
    if (url) await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ eventType: 'Test', instanceName: 'mock' }) }).catch(() => undefined);
  };
  app.get(`${api}/notification/schema`, async () => schema);
  app.get(`${api}/notification`, async () => list);
  app.post<{ Body: Record<string, unknown> }>(`${api}/notification`, async (req, reply) => {
    await test(req.body);
    const n = { ...req.body, id: list.length + 1 };
    list.push(n);
    return reply.code(201).send(n);
  });
  app.put<{ Params: { id: string }; Body: Record<string, unknown> }>(`${api}/notification/:id`, async (req) => {
    await test(req.body);
    const i = list.findIndex((n) => n.id === Number(req.params.id));
    list[i] = { ...req.body, id: Number(req.params.id) };
    return list[i];
  });
}

// ------------------------------------------------------------------ Lidarr

const ARTISTS = ['Ember & Ash', 'Harbor Kids', 'Solar Drift', 'Quiet Machines', 'Paper Satellites', 'Mira Vale', 'Low Tide Choir', 'The Copper Coast', 'Velvet Static', 'Northern Arcade'];
const ALBUM_WORDS = ['Afterglow', 'Signals', 'Paper Moons', 'Night Drive', 'Lowlands', 'Static Hearts', 'Blue Hour', 'Echoes', 'Wildflower', 'First Light', 'Undertow', 'Satellite'];

function lidarrDb() {
  const now = Date.now();
  const artists: Artist[] = [];
  const albums: Album[] = [];
  let albumId = 1;
  ARTISTS.forEach((name, i) => {
    const id = i + 1;
    const count = 2 + (i % 4);
    let files = 0;
    let tracks = 0;
    let size = 0;
    for (let k = 0; k < count; k++) {
      const aid = albumId++;
      const future = i % 4 === 1 && k === count - 1;
      const total = 8 + ((i + k) % 6);
      const have = future ? 0 : (i + k) % 5 === 3 ? Math.floor(total / 2) : total;
      files += have;
      tracks += future ? 0 : total;
      size += have * 9 * 1024 ** 2;
      albums.push({
        id: aid,
        title: ALBUM_WORDS[(i * 3 + k) % ALBUM_WORDS.length],
        artistId: id,
        releaseDate: iso(future ? now + (3 + i) * DAY : now - (k + 1) * 400 * DAY),
        albumType: k === 0 && i % 3 === 0 ? 'EP' : 'Album',
        monitored: true,
        images: [{ coverType: 'cover', url: `/MediaCover/Albums/${aid}/cover.jpg?lastWrite=1` }],
        statistics: { trackFileCount: have, trackCount: future ? 0 : total, totalTrackCount: total, sizeOnDisk: have * 9 * 1024 ** 2, percentOfTracks: total ? (have / total) * 100 : 0 },
        genres: ['Indie', 'Electronic'].slice(0, 1 + (i % 2)),
        duration: total * 210_000,
      });
    }
    artists.push({
      id,
      artistName: name,
      sortName: name.toLowerCase().replace(/^the /, ''),
      status: i % 3 === 2 ? 'ended' : 'continuing',
      overview: `${name} is a fictional artist used for the ControlARR demo.`,
      artistType: i % 2 ? 'Group' : 'Person',
      images: [
        { coverType: 'poster', url: `/MediaCover/${id}/poster.jpg?lastWrite=1` },
        { coverType: 'fanart', url: `/MediaCover/${id}/fanart.jpg?lastWrite=1` },
      ],
      monitored: i !== 6,
      qualityProfileId: 1,
      metadataProfileId: 1,
      path: `/data/media/music/${name}`,
      rootFolderPath: '/data/media/music',
      genres: ['Indie'],
      ratings: { value: 7 + (i % 3) * 0.5 },
      statistics: { albumCount: count, trackFileCount: files, trackCount: tracks, totalTrackCount: tracks, sizeOnDisk: size, percentOfTracks: tracks ? (files / tracks) * 100 : 0 },
      added: iso(now - (i + 1) * 30 * DAY),
      foreignArtistId: `mock-${id}`,
    });
  });
  return { artists, albums, nextId: 500 };
}

function lidarr() {
  const app = server('Lidarr');
  const db = lidarrDb();
  app.addHook('onRequest', requireKey('demo-lidarr'));
  app.get<{ Params: { id: string; file: string } }>('/MediaCover/:id/:file', async (req, reply) =>
    svg(reply, `artist-${req.params.id}`, db.artists.find((a) => String(a.id) === req.params.id)?.artistName ?? 'Artist', req.params.file.startsWith('fanart')),
  );
  app.get<{ Params: { id: string } }>('/MediaCover/Albums/:id/:file', async (req, reply) =>
    svg(reply, `album-${req.params.id}`, db.albums.find((a) => String(a.id) === req.params.id)?.title ?? 'Album'),
  );
  const withArtist = (a: Album) => ({ ...a, artist: db.artists.find((x) => x.id === a.artistId) });
  app.get('/api/v1/system/status', async () => ({ appName: 'Lidarr', version: '2.9.6.4552' }));
  app.get('/api/v1/health', async () => []);
  app.get('/api/v1/diskspace', async () => [{ path: '/data', label: 'data', freeSpace: 1.12 * 1024 ** 4, totalSpace: 3.64 * 1024 ** 4 }]);
  app.get('/api/v1/qualityprofile', async () => [{ id: 1, name: 'Lossless' }, { id: 2, name: 'Standard' }]);
  app.get('/api/v1/metadataprofile', async () => [{ id: 1, name: 'Standard' }, { id: 2, name: 'Albums only' }]);
  app.get('/api/v1/rootfolder', async () => [{ id: 1, path: '/data/media/music', freeSpace: 1.12 * 1024 ** 4, accessible: true }]);
  app.get('/api/v1/artist', async () => db.artists);
  app.get<{ Params: { id: string } }>('/api/v1/artist/:id', async (req, reply) => db.artists.find((a) => a.id === Number(req.params.id)) ?? reply.code(404).send({}));
  app.put<{ Params: { id: string }; Body: Artist }>('/api/v1/artist/:id', async (req) => {
    const i = db.artists.findIndex((a) => a.id === Number(req.params.id));
    db.artists[i] = { ...db.artists[i], ...req.body };
    return db.artists[i];
  });
  app.delete<{ Params: { id: string } }>('/api/v1/artist/:id', async (req) => {
    db.artists = db.artists.filter((a) => a.id !== Number(req.params.id));
    return {};
  });
  app.get<{ Querystring: { term?: string } }>('/api/v1/artist/lookup', async (req) =>
    ['Aurora Fields', 'The Night Ferry', 'Kingfisher Club'].map((artistName, i) => ({
      artistName: i === 0 && req.query.term ? req.query.term.replace(/\b\w/g, (c) => c.toUpperCase()) : artistName,
      overview: 'A fictional artist found through the demo lookup.',
      foreignArtistId: `lookup-${i}`,
      images: [{ coverType: 'poster', remoteUrl: `/MediaCover/lookup-${i}/poster.jpg` }],
      status: 'continuing',
      artistType: 'Group',
    })),
  );
  app.post<{ Body: Artist }>('/api/v1/artist', async (req, reply) => {
    const id = db.nextId++;
    const a: Artist = { ...req.body, id, images: [{ coverType: 'poster', url: `/MediaCover/${id}/poster.jpg` }], statistics: { albumCount: 0, trackFileCount: 0, trackCount: 0, totalTrackCount: 0, sizeOnDisk: 0, percentOfTracks: 0 } };
    db.artists.push(a);
    return reply.code(201).send(a);
  });
  app.get<{ Querystring: { artistId?: string } }>('/api/v1/album', async (req) => db.albums.filter((a) => !req.query.artistId || a.artistId === Number(req.query.artistId)));
  app.put<{ Body: { albumIds: number[]; monitored: boolean } }>('/api/v1/album/monitor', async (req) => {
    for (const a of db.albums) if (req.body.albumIds.includes(a.id)) a.monitored = req.body.monitored;
    return {};
  });
  app.get<{ Querystring: { start: string; end: string } }>('/api/v1/calendar', async (req) => {
    const s = new Date(req.query.start).getTime();
    const e = new Date(req.query.end).getTime();
    return db.albums.filter((a) => {
      const t = new Date(a.releaseDate!).getTime();
      return t >= s && t <= e;
    }).map(withArtist);
  });
  const queue = () =>
    db.albums
      .filter((a) => (a.statistics?.trackFileCount ?? 0) < (a.statistics?.trackCount ?? 0))
      .slice(0, 1)
      .map((a) => ({ id: 900, artistId: a.artistId, albumId: a.id, artist: db.artists.find((x) => x.id === a.artistId), album: a, title: `${a.title}.FLAC`, status: 'downloading', trackedDownloadStatus: 'ok', trackedDownloadState: 'downloading', size: 380 * 1024 ** 2, sizeleft: 120 * 1024 ** 2, timeleft: '00:04:10', downloadClient: 'qBittorrent', protocol: 'torrent', quality: { quality: { name: 'FLAC' } } }));
  app.get('/api/v1/queue', async (req) => paged(queue(), req.query as Record<string, string>));
  app.get('/api/v1/queue/status', async () => ({ totalCount: queue().length }));
  app.delete('/api/v1/queue/:id', async () => ({}));
  app.get('/api/v1/history', async (req) => {
    const recs = db.albums
      .filter((a) => (a.statistics?.trackFileCount ?? 0) > 0)
      .slice(0, 20)
      .flatMap((a, i) => {
        const t = Date.now() - (i * 11 + 2) * 3600_000;
        const base = { artistId: a.artistId, albumId: a.id, artist: db.artists.find((x) => x.id === a.artistId), album: a, quality: { quality: { name: 'FLAC' } }, sourceTitle: `${a.title} [FLAC]` };
        return [
          { ...base, id: i * 2 + 1, eventType: 'downloadImported', date: iso(t) },
          { ...base, id: i * 2 + 2, eventType: 'grabbed', date: iso(t - 3600_000) },
        ];
      });
    return paged(recs, req.query as Record<string, string>);
  });
  app.get('/api/v1/wanted/missing', async (req) =>
    paged(db.albums.filter((a) => a.monitored && (a.statistics?.trackFileCount ?? 0) === 0 && new Date(a.releaseDate!).getTime() < Date.now()).map(withArtist), req.query as Record<string, string>),
  );
  app.get('/api/v1/wanted/cutoff', async (req) =>
    paged(db.albums.filter((a) => a.monitored && (a.statistics?.percentOfTracks ?? 100) < 100 && (a.statistics?.trackFileCount ?? 0) > 0).map(withArtist), req.query as Record<string, string>),
  );
  app.get<{ Querystring: { albumId?: string } }>('/api/v1/release', async (req) => {
    await new Promise((r) => setTimeout(r, 700));
    const a = db.albums.find((x) => x.id === Number(req.query.albumId));
    const artist = db.artists.find((x) => x.id === a?.artistId)?.artistName ?? 'Artist';
    return ['FLAC', 'MP3-320', 'FLAC 24bit', 'MP3-V0'].map((q, i) => ({
      guid: `album-${a?.id}-${i}`,
      title: `${artist} - ${a?.title} (${2015 + i}) [${q}]`,
      quality: { quality: { name: q } },
      size: (q.startsWith('FLAC') ? 420 : 120) * 1024 ** 2,
      age: 30 * (i + 1),
      indexer: i % 2 ? 'Vinyl-mock' : 'NewsHarbor',
      indexerId: i + 1,
      protocol: i % 2 ? 'torrent' : 'usenet',
      seeders: i % 2 ? 40 : undefined,
      leechers: i % 2 ? 2 : undefined,
      approved: q !== 'FLAC 24bit',
      rejected: q === 'FLAC 24bit',
      rejections: q === 'FLAC 24bit' ? ['FLAC 24bit is not wanted in profile'] : [],
    }));
  });
  app.post('/api/v1/release', async () => ({}));
  app.post<{ Body: { name: string } }>('/api/v1/command', async (req) => ({ id: 1, name: req.body.name, status: 'queued' }));
  app.put<{ Body: { artistIds: number[]; monitored?: boolean; qualityProfileId?: number } }>('/api/v1/artist/editor', async (req) => {
    for (const a of db.artists) if (req.body.artistIds.includes(a.id)) Object.assign(a, req.body.monitored !== undefined ? { monitored: req.body.monitored } : {}, req.body.qualityProfileId ? { qualityProfileId: req.body.qualityProfileId } : {});
    return db.artists.filter((a) => req.body.artistIds.includes(a.id));
  });
  app.delete<{ Body: { artistIds: number[] } }>('/api/v1/artist/editor', async (req) => {
    db.artists = db.artists.filter((a) => !req.body.artistIds.includes(a.id));
    return {};
  });
  logs(app, '/api/v1', 'Lidarr');
  notifications(app, '/api/v1');
  return app;
}

// ------------------------------------------------------------------ Prowlarr

function prowlarr() {
  const app = server('Prowlarr');
  app.addHook('onRequest', requireKey('demo-prowlarr'));
  const indexers = [
    { id: 1, name: 'NewsHarbor', protocol: 'usenet', privacy: 'private', enable: true, priority: 25, tags: [] as number[], implementation: 'Newznab', definitionName: 'nzbgeek' },
    { id: 2, name: 'Tidepool', protocol: 'torrent', privacy: 'private', enable: true, priority: 25, tags: [], implementation: 'Cardigann', definitionName: 'torrentleech' },
    { id: 3, name: 'Ironwood', protocol: 'torrent', privacy: 'private', enable: true, priority: 20, tags: [], implementation: 'Cardigann', definitionName: 'iptorrents' },
    { id: 4, name: 'OpenTracker', protocol: 'torrent', privacy: 'public', enable: true, priority: 30, tags: [], implementation: 'Cardigann', definitionName: 'OpenTracker' },
    { id: 5, name: 'PublicShelf', protocol: 'torrent', privacy: 'public', enable: false, priority: 40, tags: [], implementation: 'Cardigann', definitionName: 'therarbg' },
    { id: 6, name: 'SlowPost', protocol: 'usenet', privacy: 'private', enable: true, priority: 25, tags: [], implementation: 'Newznab', definitionName: 'drunkenslug' },
  ];
  const proxies: Array<Record<string, unknown>> = [];
  const tags: Array<{ id: number; label: string }> = [];
  const failing = new Set([4]);
  app.get('/api/v1/system/status', async () => ({ appName: 'Prowlarr', version: '1.30.2.4939' }));
  app.get('/api/v1/health', async () =>
    failing.size ? [{ source: 'IndexerStatusCheck', type: 'warning', message: 'Indexers unavailable due to failures: OpenTracker', wikiUrl: 'https://wiki.servarr.com/prowlarr/system#indexers-are-unavailable-due-to-failures' }] : [],
  );
  app.get('/api/v1/indexer', async () => indexers);
  app.put<{ Params: { id: string }; Body: (typeof indexers)[number] }>('/api/v1/indexer/:id', async (req) => {
    const i = indexers.findIndex((x) => x.id === Number(req.params.id));
    indexers[i] = { ...indexers[i], ...req.body };
    return indexers[i];
  });
  app.get('/api/v1/indexerstatus', async () =>
    [...failing].map((id) => ({ indexerId: id, disabledTill: iso(Date.now() + 3600_000), mostRecentFailure: iso(Date.now() - 600_000), initialFailure: iso(Date.now() - 8 * 3600_000) })),
  );
  const testOne = (id: number) =>
    failing.has(id) && !proxies.length
      ? { id, isValid: false, validationFailures: [{ propertyName: '', errorMessage: 'Unable to access opentracker.example, blocked by CloudFlare Protection. FlareSolverr is required.' }] }
      : { id, isValid: true, validationFailures: [] };
  app.post<{ Body: { id: number } }>('/api/v1/indexer/test', async (req, reply) => {
    const r = testOne(req.body.id);
    return r.isValid ? {} : reply.code(400).send(r.validationFailures);
  });
  app.post('/api/v1/indexer/testall', async () => indexers.filter((i) => i.enable).map((i) => testOne(i.id)));
  app.get('/api/v1/indexerstats', async () => ({
    indexers: indexers.map((i, k) => ({ indexerId: i.id, indexerName: i.name, averageResponseTime: 240 + k * 130, numberOfQueries: 1200 - k * 150, numberOfGrabs: 140 - k * 20, numberOfFailedQueries: failing.has(i.id) ? 312 : k * 3, numberOfFailedGrabs: k % 2, numberOfRssQueries: 800, numberOfAuthQueries: 2 })),
  }));
  app.get<{ Querystring: { query?: string; categories?: string } }>('/api/v1/search', async (req) => {
    await new Promise((r) => setTimeout(r, 800));
    const q = (req.query.query ?? 'demo').replace(/\s+/g, '.');
    return Array.from({ length: 16 }, (_, k) => {
      const idx = indexers.filter((i) => i.enable && !failing.has(i.id))[k % 4];
      const res = [2160, 1080, 720][k % 3];
      return {
        guid: `search-${q}-${k}`,
        title: `${q}.${k % 2 ? 'S01E0' + ((k % 8) + 1) + '.' : '2024.'}${res}p.${k % 3 ? 'WEB-DL' : 'BluRay'}.x26${k % 2 ? 5 : 4}-GRP${k}`,
        size: (res === 2160 ? 14 : res === 1080 ? 4.2 : 1.1) * 1024 ** 3 * (0.7 + (k % 5) * 0.15),
        publishDate: iso(Date.now() - k * 2 * DAY),
        age: k * 2,
        ageHours: k * 48 + 3,
        indexer: idx.name,
        indexerId: idx.id,
        protocol: idx.protocol,
        seeders: idx.protocol === 'torrent' ? 300 - k * 17 : undefined,
        leechers: idx.protocol === 'torrent' ? 20 - k : undefined,
        grabs: 50 + k * 3,
        categories: [{ id: k % 2 ? 5000 : 2000, name: k % 2 ? 'TV' : 'Movies' }],
        magnetUrl: idx.protocol === 'torrent' ? `magnet:?xt=urn:btih:${'f'.repeat(40)}&dn=${q}.${k}` : undefined,
        downloadUrl: `http://127.0.0.1:19696/${idx.id}/download?link=x`,
      };
    });
  });
  app.post('/api/v1/search', async () => ({}));
  app.get('/api/v1/downloadclient', async () => []);
  app.get('/api/v1/history', async (req) =>
    paged(
      Array.from({ length: 40 }, (_, k) => ({
        id: k + 1,
        indexerId: indexers[k % indexers.length].id,
        eventType: k % 4 === 0 ? 'releaseGrabbed' : k % 4 === 1 ? 'indexerRss' : 'indexerQuery',
        successful: !(failing.has(indexers[k % indexers.length].id) && k % 4 !== 0),
        date: iso(Date.now() - k * 37 * 60_000),
        data: { query: k % 4 === 2 ? 'Glass Orbit S03E05' : '', source: k % 3 ? 'Sonarr' : 'Radarr', queryResults: String(20 + k), elapsedTime: String(200 + k * 10) },
      })),
      req.query as Record<string, string>,
    ),
  );
  app.get('/api/v1/applications', async () => [
    { id: 1, name: 'Sonarr', syncLevel: 'fullSync', implementation: 'Sonarr' },
    { id: 2, name: 'Radarr', syncLevel: 'fullSync', implementation: 'Radarr' },
    { id: 3, name: 'Lidarr', syncLevel: 'addOnly', implementation: 'Lidarr' },
  ]);
  app.get('/api/v1/indexerproxy', async () => proxies);
  app.get('/api/v1/indexerproxy/schema', async () => [
    { implementation: 'FlareSolverr', implementationName: 'FlareSolverr', configContract: 'FlareSolverrSettings', name: '', tags: [], fields: [{ name: 'host', value: 'http://localhost:8191/' }, { name: 'requestTimeout', value: 60 }] },
    { implementation: 'Http', implementationName: 'Http', configContract: 'HttpSettings', name: '', tags: [], fields: [{ name: 'host' }, { name: 'port' }] },
  ]);
  app.post<{ Body: Record<string, unknown> }>('/api/v1/indexerproxy', async (req, reply) => {
    const p = { ...req.body, id: proxies.length + 1 };
    proxies.push(p);
    failing.clear();
    return reply.code(201).send(p);
  });
  app.get('/api/v1/tag', async () => tags);
  app.post<{ Body: { label: string } }>('/api/v1/tag', async (req, reply) => {
    const t = { id: tags.length + 1, label: req.body.label };
    tags.push(t);
    return reply.code(201).send(t);
  });
  app.post<{ Body: { name: string } }>('/api/v1/command', async (req) => ({ id: 1, name: req.body.name, status: 'queued' }));
  logs(app, '/api/v1', 'Prowlarr');
  notifications(app, '/api/v1');
  return app;
}

// ------------------------------------------------------------------ Plex

function plex() {
  const app = server('Plex');
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/identity')) return;
    const tok = req.headers['x-plex-token'] ?? (req.query as Record<string, string>)['X-Plex-Token'];
    if (tok !== 'demo-plex') return reply.code(401).send('Unauthorized');
  });
  const t0 = Date.now();
  app.get('/identity', async () => ({ MediaContainer: { machineIdentifier: 'mock-plex', version: '1.41.3.9314' } }));
  app.get('/status/sessions', async () => {
    const pos = ((Date.now() - t0) / 1000) * 1000;
    return {
      MediaContainer: {
        size: 2,
        Metadata: [
          {
            sessionKey: '12', type: 'episode', title: 'Open Water', grandparentTitle: 'Harbor Lights', parentIndex: 3, index: 5, grandparentThumb: '/library/metadata/2/thumb/1',
            viewOffset: 1_260_000 + pos, duration: 2_700_000, User: { title: 'Mum' }, Player: { title: 'Living Room TV', product: 'Plex for LG', platform: 'webOS', state: 'playing' },
            Session: { id: 'sess-a', bandwidth: 8400 }, Media: [{ videoResolution: '1080', bitrate: 8000 }],
          },
          {
            sessionKey: '13', type: 'movie', title: 'Echo Basin', year: 2023, thumb: '/library/metadata/40/thumb/1',
            viewOffset: 3_100_000, duration: 6_300_000, User: { title: 'Sam' }, Player: { title: 'iPhone', product: 'Plex for iOS', platform: 'iOS', state: 'paused' },
            Session: { id: 'sess-b', bandwidth: 3200 }, TranscodeSession: { videoDecision: 'transcode', audioDecision: 'copy', transcodeHwRequested: false }, Media: [{ videoResolution: '4k', bitrate: 24000 }],
          },
        ],
      },
    };
  });
  app.get('/library/recentlyAdded', async () => ({
    MediaContainer: {
      Metadata: ['Saltwater Kings', 'The Glass Orbit', 'Coldwater', 'Ridge Line', 'Velvet Hour', 'Echo Basin'].map((t, i) => ({
        ratingKey: String(100 + i), type: i % 2 ? 'season' : 'movie', title: i % 2 ? 'Season 3' : t, parentTitle: i % 2 ? t : undefined, year: 2024, thumb: `/library/metadata/${100 + i}/thumb/1`, addedAt: Math.floor((Date.now() - i * 5 * 3600_000) / 1000),
      })),
    },
  }));
  app.get('/library/sections', async () => ({ MediaContainer: { Directory: [{ key: '1', title: 'Movies', type: 'movie' }, { key: '2', title: 'TV Shows', type: 'show' }, { key: '3', title: 'Music', type: 'artist' }] } }));
  app.get('/library/sections/:key/refresh', async () => '');
  app.get('/status/sessions/terminate', async () => '');
  const plexTitles: Record<string, string> = { '2': 'Harbor Lights', '40': 'Echo Basin', '100': 'Saltwater Kings', '101': 'The Glass Orbit', '102': 'Coldwater', '103': 'Ridge Line', '104': 'Velvet Hour', '105': 'Echo Basin' };
  app.get<{ Querystring: { url?: string } }>('/photo/:/transcode', async (req, reply) => {
    const key = (req.query.url ?? '').match(/metadata\/(\d+)/)?.[1] ?? '0';
    return svg(reply, `plex-${key}`, plexTitles[key] ?? 'Plex');
  });
  return app;
}

// ------------------------------------------------------------------ Jellyfin

function jellyfin() {
  const app = server('Jellyfin');
  app.addHook('onRequest', async (req, reply) => {
    if (!String(req.headers.authorization ?? '').includes('Token="demo-jellyfin"')) return reply.code(401).send('Unauthorized');
  });
  app.get('/System/Info', async () => ({ ServerName: 'jellyfin', Version: '10.10.7' }));
  app.get('/Sessions', async () => [
    {
      Id: 'jf-1', UserName: 'Alex', Client: 'Jellyfin Android', DeviceName: 'Pixel 8',
      NowPlayingItem: { Id: 'm1', Name: 'Saltwater Kings', Type: 'Movie', RunTimeTicks: 72_000_000_000, ProductionYear: 2024 },
      PlayState: { PositionTicks: 21_000_000_000, IsPaused: false, PlayMethod: 'DirectPlay' },
    },
    { Id: 'jf-2', UserName: 'Alex', Client: 'Jellyfin Web', DeviceName: 'Firefox' },
  ]);
  app.get('/Items', async () => ({
    Items: ['Coldwater', 'Ridge Line', 'Brass Horizon', 'Neon Fields'].map((n, i) => ({
      Id: `it${i}`, Name: i % 2 ? 'Second Light' : n, SeriesName: i % 2 ? n : undefined, Type: i % 2 ? 'Episode' : 'Movie', ParentIndexNumber: 4, IndexNumber: 2, ProductionYear: 2023, DateCreated: iso(Date.now() - i * 7 * 3600_000),
    })),
  }));
  app.get('/Library/VirtualFolders', async () => [{ Name: 'Movies', ItemId: 'lib1', CollectionType: 'movies' }, { Name: 'Shows', ItemId: 'lib2', CollectionType: 'tvshows' }, { Name: 'Live TV', ItemId: 'lib3', CollectionType: 'livetv' }]);
  app.post('/Library/Refresh', async (_req, reply) => reply.code(204).send());
  app.post('/Items/:id/Refresh', async (_req, reply) => reply.code(204).send());
  app.post('/Sessions/:id/Playing/Stop', async (_req, reply) => reply.code(204).send());
  app.post('/Sessions/:id/Message', async (_req, reply) => reply.code(204).send());
  app.get<{ Params: { id: string } }>('/Items/:id/Images/Primary', async (req, reply) => svg(reply, req.params.id, { m1: 'Saltwater Kings', it0: 'Coldwater', it1: 'Ridge Line', it2: 'Brass Horizon', it3: 'Neon Fields' }[req.params.id] ?? 'Jellyfin'));
  return app;
}

// ------------------------------------------------------------------ Agent

function agentMock(shared: SharedState) {
  const app = server('Agent');
  let gluetunId = 'a1b2c3d4e5f6';
  let qbitMode = `container:${gluetunId}`;
  app.addHook('onRequest', async (req, reply) => {
    if (req.url === '/health') return;
    if (req.headers['x-agent-token'] !== 'demo-agent-token') return reply.code(401).send({ error: 'Unauthorized' });
  });
  app.get('/health', async () => ({ ok: true, version: '0.2.0-mock' }));
  const names = [
    ['gluetun', 'qmcgaw/gluetun', 'Up 3 hours (healthy)'],
    ['qbittorrent', 'lscr.io/linuxserver/qbittorrent', 'Up 3 hours'],
    ['sonarr', 'lscr.io/linuxserver/sonarr', 'Up 5 days'],
    ['radarr', 'lscr.io/linuxserver/radarr', 'Up 5 days'],
    ['lidarr', 'lscr.io/linuxserver/lidarr', 'Up 5 days'],
    ['prowlarr', 'lscr.io/linuxserver/prowlarr', 'Up 5 days'],
    ['flaresolverr', 'ghcr.io/flaresolverr/flaresolverr', 'Up 5 days'],
    ['tdarr', 'ghcr.io/haveagitgat/tdarr', 'Up 2 days (unhealthy)'],
    ['audiobookshelf', 'ghcr.io/advplyr/audiobookshelf', 'Up 5 days'],
    ['calibre', 'lscr.io/linuxserver/calibre', 'Up 5 days'],
    ['autoheal', 'willfarrell/autoheal', 'Up 5 days (healthy)'],
    ['controlarr-agent', 'controlarr-agent:local', 'Up 1 hour (healthy)'],
  ];
  app.get('/v1/containers', async () =>
    names.map(([name, image, status]) => ({
      id: name === 'gluetun' ? gluetunId : name.padEnd(12, '0').slice(0, 12),
      name,
      image,
      state: 'running',
      status,
      health: /\(healthy\)/.test(status) ? 'healthy' : /unhealthy/.test(status) ? 'unhealthy' : 'none',
      networkMode: name === 'qbittorrent' ? (shared.scenario === 'detached' ? 'container:0ldc0ntainer0' : qbitMode) : 'media_default',
      protected: name === 'calibre',
      canRestart: name !== 'calibre',
      ...(name === 'autoheal' ? { autoheal: { AUTOHEAL_CONTAINER_LABEL: 'all', AUTOHEAL_INTERVAL: '5' } } : {}),
    })),
  );
  app.get('/v1/coupling', async () => ({
    gluetun: { id: gluetunId, health: 'healthy', state: 'running' },
    qbittorrent: { state: 'running', networkMode: shared.scenario === 'detached' ? 'container:0ldc0ntainer0' : qbitMode },
    attached: shared.scenario !== 'detached',
  }));
  app.post<{ Params: { name: string } }>('/v1/actions/restart/:name', async (req, reply) => {
    if (req.params.name === 'calibre') return reply.code(403).send({ error: 'calibre is protected and is never restarted by ControlARR' });
    await new Promise((r) => setTimeout(r, 800));
    return { ok: true };
  });
  app.post('/v1/actions/recreate-qbittorrent', async () => {
    await new Promise((r) => setTimeout(r, 2500));
    shared.scenario = 'ok';
    qbitMode = `container:${gluetunId}`;
    return {
      ok: true,
      attached: true,
      gluetunIp: '203.0.113.4',
      qbitIp: '203.0.113.4',
      log: [`Gluetun ${gluetunId} is healthy`, '$ docker compose -f /opt/media/docker-compose.yml up -d --force-recreate --no-deps qbittorrent', ' Container qbittorrent  Recreated', 'NetworkMode points at the current Gluetun ✓', 'Public IP — gluetun: 203.0.113.4, qbittorrent: 203.0.113.4'],
    };
  });
  void gluetunId;
  gluetunId = 'a1b2c3d4e5f6';
  return app;
}

export async function startMedia(host: string, shared: SharedState) {
  const servers: Array<[string, FastifyInstance, number]> = [
    ['Lidarr', lidarr(), 18686],
    ['Prowlarr', prowlarr(), 19696],
    ['Plex', plex(), 13240],
    ['Jellyfin', jellyfin(), 18096],
    ['Agent', agentMock(shared), 18456],
  ];
  for (const [name, app, port] of servers) {
    await app.listen({ port, host });
    console.log(`mock ${name.padEnd(12)} http://${host}:${port}`);
  }
}
