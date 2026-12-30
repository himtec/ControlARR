/**
 * Mock homelab: fake Sonarr (18989), Radarr (17878), qBittorrent (18080), Gluetun (18000),
 * Lidarr (18686), Prowlarr (19696), Plex (13240), Jellyfin (18096) and the ControlARR agent (18456).
 * Fictional data only. Scenario switch: POST http://127.0.0.1:18000/mock/scenario?vpn=ok|down|leak|detached
 */
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { Episode, Movie, QueueItem, Series, Torrent } from '@controlarr/shared';
import { buildDb, lookupResults, makeReleases, posterSvg } from './data';
import { logs, notifications, startMedia } from './media';
import { startServerMocks } from './server';

/** Same hash formula as the qBittorrent mock, so *arr queue items join to torrents. */
const qbitHash = (i: number) => (i.toString(16).padStart(2, '0') + 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4').slice(0, 40).toUpperCase();

const HOST = process.env.MOCK_HOST ?? '127.0.0.1';
const db = buildDb();
const DAY = 86400_000;

const state = {
  vpn: 'running' as 'running' | 'stopped',
  vpnIp: '203.0.113.4',
  scenario: 'ok' as 'ok' | 'down' | 'leak' | 'detached',
  altSpeed: false,
  dlLimit: 0,
  upLimit: 0,
};

function server(name: string): FastifyInstance {
  const app = Fastify({ logger: false });
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_r, body, done) =>
    done(null, Object.fromEntries(new URLSearchParams(body as string))),
  );
  app.addContentTypeParser('multipart/form-data', { parseAs: 'string' }, (_r, body, done) => done(null, { raw: body }));
  app.setNotFoundHandler((req, reply) => reply.code(404).send({ message: `${name} mock: no route ${req.method} ${req.url}` }));
  return app;
}

function paged<T>(list: T[], q: Record<string, string>) {
  const page = Number(q.page ?? 1);
  const pageSize = Number(q.pageSize ?? 20);
  return { page, pageSize, totalRecords: list.length, records: list.slice((page - 1) * pageSize, page * pageSize) };
}

function requireKey(key: string) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    if (req.url.startsWith('/MediaCover/') || req.url.startsWith('/mock/')) return;
    const got = req.headers['x-api-key'] ?? (req.query as Record<string, string>).apikey;
    if (got !== key) return reply.code(401).send({ message: 'Unauthorized' });
  };
}

function covers(app: FastifyInstance, titleFor: (id: string) => string) {
  app.get<{ Params: { id: string; file: string } }>('/MediaCover/:id/:file', async (req, reply) => {
    const wide = req.params.file.startsWith('fanart');
    reply.header('Content-Type', 'image/svg+xml').header('Cache-Control', 'max-age=3600');
    return posterSvg(req.params.id, titleFor(req.params.id), wide);
  });
}

// ------------------------------------------------------------------ Sonarr
function sonarr() {
  const app = server('Sonarr');
  app.addHook('onRequest', requireKey('demo-sonarr'));
  covers(app, (id) => db.series.find((s) => String(s.id) === id)?.title ?? 'New Series');
  const withSeries = (e: Episode) => ({ ...e, series: db.series.find((s) => s.id === e.seriesId) });
  const withFile = (e: Episode) => ({ ...e, episodeFile: db.episodeFiles.find((f) => f.id === e.episodeFileId) });
  const now = () => Date.now();

  app.get('/api/v3/system/status', async () => ({ appName: 'Sonarr', version: '4.0.14.2939' }));
  app.get('/api/v3/health', async () => [
    { source: 'IndexerStatusCheck', type: 'warning', message: 'Indexers unavailable due to failures for more than 6 hours: DemoIndexer', wikiUrl: 'https://wiki.servarr.com/sonarr/system#indexers-are-unavailable-due-to-failures' },
  ]);
  app.get('/api/v3/diskspace', async () => [
    { path: '/data', label: 'data', freeSpace: 1.12 * 1024 ** 4, totalSpace: 3.64 * 1024 ** 4 },
    { path: '/', label: 'root', freeSpace: 21 * 1024 ** 3, totalSpace: 48 * 1024 ** 3 },
  ]);
  app.get('/api/v3/qualityprofile', async () => [
    { id: 1, name: 'HD-1080p' },
    { id: 2, name: 'Any' },
    { id: 3, name: 'Ultra-HD' },
  ]);
  app.get('/api/v3/rootfolder', async () => [{ id: 1, path: '/data/media/tv', freeSpace: 1.12 * 1024 ** 4, accessible: true }]);
  app.get('/api/v3/tag', async () => []);
  app.get('/api/v3/series', async () => db.series);
  app.get<{ Querystring: { term?: string } }>('/api/v3/series/lookup', async (req) => lookupResults('tv', req.query.term ?? ''));
  app.get<{ Params: { id: string } }>('/api/v3/series/:id', async (req, reply) => {
    const s = db.series.find((x) => x.id === Number(req.params.id));
    return s ?? reply.code(404).send({ message: 'NotFound' });
  });
  app.put<{ Params: { id: string }; Body: Series }>('/api/v3/series/:id', async (req) => {
    const i = db.series.findIndex((x) => x.id === Number(req.params.id));
    db.series[i] = { ...db.series[i], ...req.body };
    // Cascade season monitoring to episodes like Sonarr does.
    for (const season of db.series[i].seasons)
      for (const e of db.episodes) if (e.seriesId === db.series[i].id && e.seasonNumber === season.seasonNumber) e.monitored = season.monitored && db.series[i].monitored;
    return db.series[i];
  });
  app.delete<{ Params: { id: string } }>('/api/v3/series/:id', async (req) => {
    db.series = db.series.filter((x) => x.id !== Number(req.params.id));
    return {};
  });
  app.post<{ Body: Series & { addOptions?: unknown } }>('/api/v3/series', async (req, reply) => {
    const id = db.nextId++;
    const s: Series = {
      ...req.body,
      id,
      images: [
        { coverType: 'poster', url: `/MediaCover/${id}/poster.jpg`, remoteUrl: `/MediaCover/${id}/poster.jpg` },
        { coverType: 'fanart', url: `/MediaCover/${id}/fanart.jpg`, remoteUrl: `/MediaCover/${id}/fanart.jpg` },
      ],
      added: new Date().toISOString(),
      statistics: { seasonCount: req.body.seasons?.length ?? 0, episodeFileCount: 0, episodeCount: 0, totalEpisodeCount: 0, sizeOnDisk: 0, percentOfEpisodes: 0 },
    };
    db.series.push(s);
    return reply.code(201).send(s);
  });
  app.get<{ Querystring: { seriesId?: string; includeEpisodeFile?: string } }>('/api/v3/episode', async (req) => {
    const list = db.episodes.filter((e) => e.seriesId === Number(req.query.seriesId));
    return req.query.includeEpisodeFile === 'true' ? list.map(withFile) : list;
  });
  app.put<{ Body: { episodeIds: number[]; monitored: boolean } }>('/api/v3/episode/monitor', async (req) => {
    for (const e of db.episodes) if (req.body.episodeIds.includes(e.id)) e.monitored = req.body.monitored;
    return db.episodes.filter((e) => req.body.episodeIds.includes(e.id));
  });
  app.get<{ Querystring: { seriesId?: string } }>('/api/v3/episodefile', async (req) => {
    const ids = new Set(db.episodes.filter((e) => e.seriesId === Number(req.query.seriesId)).map((e) => e.episodeFileId));
    return db.episodeFiles.filter((f) => ids.has(f.id));
  });
  app.get<{ Querystring: { start: string; end: string } }>('/api/v3/calendar', async (req) => {
    const s = new Date(req.query.start).getTime();
    const e = new Date(req.query.end).getTime();
    return db.episodes
      .filter((ep) => {
        const t = new Date(ep.airDateUtc!).getTime();
        return t >= s && t <= e && db.series.some((x) => x.id === ep.seriesId);
      })
      .map(withSeries);
  });
  const queue = (): QueueItem[] =>
    db.episodes
      .filter((e) => !e.hasFile && new Date(e.airDateUtc!).getTime() < now() && e.monitored)
      .slice(0, 3)
      .map((e, i) => {
        const size = 2.4 * 1024 ** 3;
        return {
          id: 300 + i,
          seriesId: e.seriesId,
          episodeId: e.id,
          title: `${db.series.find((s) => s.id === e.seriesId)?.title.replace(/ /g, '.')}.S0${e.seasonNumber}E0${e.episodeNumber}.1080p.WEB-DL`,
          status: i === 2 ? 'completed' : 'downloading',
          trackedDownloadStatus: i === 2 ? 'warning' : 'ok',
          trackedDownloadState: i === 2 ? 'importPending' : 'downloading',
          statusMessages: i === 2 ? [{ title: 'Import pending', messages: ['No files found are eligible for import in /data/torrents/tv-sonarr (release is a RAR archive)'] }] : [],
          size,
          sizeleft: i === 2 ? 0 : size * (0.3 + 0.3 * i),
          timeleft: i === 2 ? '00:00:00' : `00:${12 + i * 9}:41`,
          downloadClient: 'qBittorrent',
          downloadId: qbitHash([0, 5, 7][i]),
          protocol: 'torrent',
          quality: { quality: { name: 'WEBDL-1080p' } },
          episode: e,
          series: db.series.find((s) => s.id === e.seriesId),
        };
      });
  app.get('/api/v3/queue', async (req) => paged(queue(), req.query as Record<string, string>));
  app.get('/api/v3/queue/status', async () => ({ totalCount: queue().length, count: queue().length, errors: false, warnings: true }));
  app.delete('/api/v3/queue/:id', async () => ({}));
  app.get('/api/v3/history', async (req) => {
    const q = req.query as Record<string, string>;
    const withFiles = db.episodes.filter((e) => e.hasFile && db.series.some((s) => s.id === e.seriesId)).slice(-40).reverse();
    const recs = withFiles.flatMap((e, i) => {
      const s = db.series.find((x) => x.id === e.seriesId)!;
      const t = now() - i * 7 * 3600_000;
      const base = { seriesId: s.id, episodeId: e.id, series: s, episode: e, quality: { quality: { name: 'WEBDL-1080p' } }, sourceTitle: `${s.title.replace(/ /g, '.')}.S0${e.seasonNumber}E0${e.episodeNumber}.1080p.WEB-DL-NTb` };
      return [
        { ...base, id: i * 2 + 1, eventType: 'downloadFolderImported', date: new Date(t).toISOString() },
        { ...base, id: i * 2 + 2, eventType: i % 9 === 4 ? 'downloadFailed' : 'grabbed', date: new Date(t - 1800_000).toISOString() },
      ];
    });
    const filtered = q.eventType === '3' ? recs.filter((r) => r.eventType === 'downloadFolderImported') : recs;
    return paged(filtered, q);
  });
  app.get('/api/v3/wanted/missing', async (req) =>
    paged(
      db.episodes.filter((e) => !e.hasFile && e.monitored && new Date(e.airDateUtc!).getTime() < now()).map(withSeries),
      req.query as Record<string, string>,
    ),
  );
  app.get('/api/v3/wanted/cutoff', async (req) =>
    paged(
      db.episodes.filter((e) => e.hasFile && e.monitored && e.id % 11 === 0).map(withSeries),
      req.query as Record<string, string>,
    ),
  );
  app.get<{ Querystring: { episodeId?: string; seriesId?: string } }>('/api/v3/release', async (req) => {
    await new Promise((r) => setTimeout(r, 900));
    const e = db.episodes.find((x) => x.id === Number(req.query.episodeId));
    const s = db.series.find((x) => x.id === (e?.seriesId ?? Number(req.query.seriesId)));
    return makeReleases('tv', s?.title ?? 'Unknown');
  });
  app.post('/api/v3/release', async () => ({}));
  app.post<{ Body: { name: string } }>('/api/v3/command', async (req) => ({ id: Math.floor(Math.random() * 1e5), name: req.body.name, status: 'queued' }));
  app.get('/api/v3/customformat', async () => []);
  app.put<{ Body: { seriesIds: number[]; monitored?: boolean; qualityProfileId?: number } }>('/api/v3/series/editor', async (req) => {
    for (const s of db.series) if (req.body.seriesIds.includes(s.id)) Object.assign(s, req.body.monitored !== undefined ? { monitored: req.body.monitored } : {}, req.body.qualityProfileId ? { qualityProfileId: req.body.qualityProfileId } : {});
    return db.series.filter((s) => req.body.seriesIds.includes(s.id));
  });
  app.delete<{ Body: { seriesIds: number[] } }>('/api/v3/series/editor', async (req) => {
    db.series = db.series.filter((s) => !req.body.seriesIds.includes(s.id));
    return {};
  });
  logs(app, '/api/v3', 'Sonarr');
  notifications(app, '/api/v3');
  return app;
}

// ------------------------------------------------------------------ Radarr
function radarr() {
  const app = server('Radarr');
  app.addHook('onRequest', requireKey('demo-radarr'));
  covers(app, (id) => db.movies.find((m) => String(m.id) === id)?.title ?? 'New Movie');
  const now = () => Date.now();
  app.get('/api/v3/system/status', async () => ({ appName: 'Radarr', version: '5.21.1.9799' }));
  app.get('/api/v3/health', async () => []);
  app.get('/api/v3/diskspace', async () => [{ path: '/data', label: 'data', freeSpace: 1.12 * 1024 ** 4, totalSpace: 3.64 * 1024 ** 4 }]);
  app.get('/api/v3/qualityprofile', async () => [
    { id: 1, name: 'HD-1080p' },
    { id: 2, name: 'Any' },
    { id: 3, name: 'Ultra-HD' },
  ]);
  app.get('/api/v3/rootfolder', async () => [{ id: 1, path: '/data/media/movies', freeSpace: 1.12 * 1024 ** 4, accessible: true }]);
  app.get('/api/v3/tag', async () => []);
  app.get('/api/v3/movie', async () => db.movies);
  app.get<{ Querystring: { term?: string } }>('/api/v3/movie/lookup', async (req) => lookupResults('movie', req.query.term ?? ''));
  app.get<{ Params: { id: string } }>('/api/v3/movie/:id', async (req, reply) => db.movies.find((m) => m.id === Number(req.params.id)) ?? reply.code(404).send({}));
  app.put<{ Params: { id: string }; Body: Movie }>('/api/v3/movie/:id', async (req) => {
    const i = db.movies.findIndex((x) => x.id === Number(req.params.id));
    db.movies[i] = { ...db.movies[i], ...req.body };
    return db.movies[i];
  });
  app.delete<{ Params: { id: string } }>('/api/v3/movie/:id', async (req) => {
    db.movies = db.movies.filter((x) => x.id !== Number(req.params.id));
    return {};
  });
  app.post<{ Body: Movie }>('/api/v3/movie', async (req, reply) => {
    const id = db.nextId++;
    const m: Movie = {
      ...req.body,
      id,
      hasFile: false,
      images: [
        { coverType: 'poster', url: `/MediaCover/${id}/poster.jpg` },
        { coverType: 'fanart', url: `/MediaCover/${id}/fanart.jpg` },
      ],
      added: new Date().toISOString(),
    };
    db.movies.push(m);
    return reply.code(201).send(m);
  });
  app.get<{ Querystring: { start: string; end: string } }>('/api/v3/calendar', async (req) => {
    const s = new Date(req.query.start).getTime();
    const e = new Date(req.query.end).getTime();
    const inR = (d?: string) => d && new Date(d).getTime() >= s && new Date(d).getTime() <= e;
    return db.movies.filter((m) => inR(m.inCinemas) || inR(m.digitalRelease) || inR(m.physicalRelease));
  });
  const queue = (): QueueItem[] =>
    db.movies
      .filter((m) => !m.hasFile && m.isAvailable && m.monitored)
      .slice(0, 2)
      .map((m, i) => ({
        id: 700 + i,
        movieId: m.id,
        title: `${m.title.replace(/ /g, '.')}.${m.year}.2160p.WEB-DL`,
        status: i === 1 ? 'warning' : 'downloading',
        trackedDownloadStatus: i === 1 ? 'warning' : 'ok',
        trackedDownloadState: 'downloading',
        statusMessages: i === 1 ? [{ title: 'Stalled', messages: ['The download is stalled with no connections'] }] : [],
        size: 14 * 1024 ** 3,
        sizeleft: 14 * 1024 ** 3 * (i === 1 ? 0.92 : 0.41),
        timeleft: i === 1 ? undefined : '00:41:10',
        downloadClient: 'qBittorrent',
        downloadId: qbitHash([1, 6][i]),
        protocol: 'torrent',
        quality: { quality: { name: 'WEBDL-2160p' } },
        movie: m,
      }));
  app.get('/api/v3/queue', async (req) => paged(queue(), req.query as Record<string, string>));
  app.get('/api/v3/queue/status', async () => ({ totalCount: queue().length }));
  app.delete('/api/v3/queue/:id', async () => ({}));
  app.get('/api/v3/history', async (req) => {
    const q = req.query as Record<string, string>;
    const recs = db.movies
      .filter((m) => m.hasFile)
      .flatMap((m, i) => {
        const t = now() - (i * 19 + 3) * 3600_000;
        const base = { movieId: m.id, movie: m, quality: m.movieFile?.quality, sourceTitle: `${m.title.replace(/ /g, '.')}.${m.year}.1080p.BluRay.x264-SPARKS` };
        return [
          { ...base, id: i * 2 + 1, eventType: 'downloadFolderImported', date: new Date(t).toISOString() },
          { ...base, id: i * 2 + 2, eventType: 'grabbed', date: new Date(t - 2 * 3600_000).toISOString() },
        ];
      })
      .sort((a, b) => b.date.localeCompare(a.date));
    return paged(q.eventType === '3' ? recs.filter((r) => r.eventType === 'downloadFolderImported') : recs, q);
  });
  app.get('/api/v3/wanted/cutoff', async (req) => paged(db.movies.filter((m) => m.hasFile && m.id % 4 === 0), req.query as Record<string, string>));
  app.get('/api/v3/release', async (req) => {
    await new Promise((r) => setTimeout(r, 900));
    const m = db.movies.find((x) => x.id === Number((req.query as Record<string, string>).movieId));
    return makeReleases('movie', m?.title ?? 'Unknown');
  });
  app.post('/api/v3/release', async () => ({}));
  app.post<{ Body: { name: string } }>('/api/v3/command', async (req) => ({ id: Math.floor(Math.random() * 1e5), name: req.body.name, status: 'queued' }));
  void DAY;
  app.get('/api/v3/customformat', async () => [{ id: 1, name: 'HDR' }, { id: 2, name: 'x265 (HD)' }]);
  app.put<{ Body: { movieIds: number[]; monitored?: boolean; qualityProfileId?: number } }>('/api/v3/movie/editor', async (req) => {
    for (const m of db.movies) if (req.body.movieIds.includes(m.id)) Object.assign(m, req.body.monitored !== undefined ? { monitored: req.body.monitored } : {}, req.body.qualityProfileId ? { qualityProfileId: req.body.qualityProfileId } : {});
    return db.movies.filter((m) => req.body.movieIds.includes(m.id));
  });
  app.delete<{ Body: { movieIds: number[] } }>('/api/v3/movie/editor', async (req) => {
    db.movies = db.movies.filter((m) => !req.body.movieIds.includes(m.id));
    return {};
  });
  logs(app, '/api/v3', 'Radarr');
  notifications(app, '/api/v3');
  return app;
}

// ------------------------------------------------------------------ qBittorrent
function qbittorrent() {
  const app = server('qBittorrent');
  const sid = 'mocksid' + Math.random().toString(36).slice(2);
  const t0 = Date.now();
  const names = [
    ['Glass.Orbit.S03E05.1080p.WEB-DL.DDP5.1.H.264-NTb', 2.4, 'tv-sonarr'],
    ['Saltwater.Kings.2024.2160p.WEB-DL.DDP5.1.Atmos.H.265-FLUX', 18.2, 'radarr'],
    ['Harbor.Lights.S02.1080p.BluRay.x264-SPARKS', 31.5, 'tv-sonarr'],
    ['Echo.Basin.2023.1080p.BluRay.DTS.x264-EDITH', 9.8, 'radarr'],
    ['Linux.Distro.Live.ISO.x86_64', 3.1, ''],
    ['Neon.Fields.S01E08.720p.HDTV.x264-QxR', 0.9, 'tv-sonarr'],
    ['Velvet.Hour.2022.1080p.WEB-DL.AAC2.0.H.264-playWEB', 4.6, 'radarr'],
    ['Ridge.Line.S04E02.1080p.WEB-DL.DDP5.1.H.264-NTb', 2.1, 'tv-sonarr'],
    ['Open.Source.Docs.Archive', 1.2, ''],
    ['Coldwater.2021.1080p.BluRay.x264-GalaxyRG', 7.7, 'radarr'],
  ] as const;
  const torrents: Torrent[] = names.map(([name, gb, category], i) => ({
    hash: (i.toString(16).padStart(2, '0') + 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4').slice(0, 40),
    name,
    size: Math.round(gb * 1024 ** 3),
    total_size: Math.round(gb * 1024 ** 3),
    progress: [0.42, 0.08, 1, 1, 1, 0.97, 0, 0.66, 1, 1][i],
    dlspeed: 0,
    upspeed: 0,
    eta: 8640000,
    state: (['downloading', 'downloading', 'uploading', 'stalledUP', 'stoppedUP', 'downloading', 'stalledDL', 'stoppedDL', 'uploading', 'error'] as const)[i],
    category,
    tags: i % 3 === 0 ? 'private' : '',
    ratio: [0.1, 0, 2.31, 1.02, 4.5, 0.2, 0, 0.3, 0.8, 1.1][i],
    num_seeds: [42, 7, 0, 0, 0, 12, 0, 0, 0, 0][i],
    num_leechs: [3, 1, 6, 0, 0, 2, 0, 0, 2, 0][i],
    num_complete: [210, 33, 120, 8, 400, 80, 0, 50, 22, 10][i],
    num_incomplete: [12, 5, 4, 1, 3, 9, 2, 6, 1, 0][i],
    added_on: Math.floor((t0 - (i + 1) * 5 * 3600_000) / 1000),
    completion_on: 0,
    save_path: category ? `/data/torrents/${category}` : '/data/torrents',
    amount_left: 0,
    downloaded: 0,
    uploaded: 0,
    priority: i < 2 ? i + 1 : 0,
    force_start: false,
    seq_dl: false,
    tracker: i % 3 === 0 ? 'https://tracker.private.example/announce' : 'udp://tracker.opentrackr.example:1337/announce',
  }));
  let rid = 0;

  const tick = () => {
    const tSec = (Date.now() - t0) / 1000;
    for (const [i, t] of torrents.entries()) {
      if (t.state === 'downloading' || t.state === 'forcedDL') {
        const base = [9.5, 4.2, 0, 0, 0, 1.1][i] ?? 2;
        const speed = state.vpn === 'running' && state.scenario !== 'down' ? (base + Math.sin(tSec / 7 + i) * base * 0.35) * 1024 ** 2 : 0;
        t.dlspeed = Math.max(0, Math.round(state.altSpeed ? Math.min(speed, 2 * 1024 ** 2) : speed));
        t.progress = Math.min(1, t.progress + t.dlspeed / t.size / 3);
        if (t.progress >= 1) {
          t.state = 'uploading';
          t.completion_on = Math.floor(Date.now() / 1000);
          t.dlspeed = 0;
        }
        t.eta = t.dlspeed ? Math.round(((1 - t.progress) * t.size) / t.dlspeed) : 8640000;
        t.upspeed = Math.round(t.dlspeed * 0.08);
      } else if (t.state === 'uploading') {
        t.dlspeed = 0;
        t.upspeed = state.vpn === 'running' ? Math.round((0.6 + Math.abs(Math.sin(tSec / 9 + i))) * 1024 ** 2 * 0.5) : 0;
        t.eta = 8640000;
      } else {
        t.dlspeed = 0;
        t.upspeed = 0;
      }
      t.amount_left = Math.round((1 - t.progress) * t.size);
      t.downloaded = Math.round(t.progress * t.size);
    }
  };
  const serverState = () => {
    const dl = torrents.reduce((a, t) => a + t.dlspeed, 0);
    const ul = torrents.reduce((a, t) => a + t.upspeed, 0);
    return {
      dl_info_speed: dl,
      up_info_speed: ul,
      dl_info_data: 412 * 1024 ** 3,
      up_info_data: 96 * 1024 ** 3,
      dl_rate_limit: state.altSpeed ? 2 * 1024 ** 2 : state.dlLimit,
      up_rate_limit: state.altSpeed ? 512 * 1024 : state.upLimit,
      use_alt_speed_limits: state.altSpeed,
      connection_status: state.vpn === 'running' ? 'firewalled' : 'disconnected',
      last_external_address_v4: state.scenario === 'leak' ? '198.51.100.23' : state.vpn === 'running' ? state.vpnIp : '',
    };
  };

  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/api/v2/auth/login')) return;
    if (state.scenario === 'down') return reply.code(502).send('Bad gateway');
    if (!(req.headers.cookie ?? '').includes(`SID=${sid}`)) return reply.code(403).send('Forbidden');
  });
  app.post<{ Body: { username?: string; password?: string } }>('/api/v2/auth/login', async (req, reply) => {
    if (req.body?.username === 'admin' && req.body?.password === 'demo') {
      reply.header('Set-Cookie', `SID=${sid}; HttpOnly; path=/; SameSite=Strict`);
      return 'Ok.';
    }
    return 'Fails.';
  });
  app.get('/api/v2/app/version', async () => 'v5.0.4');
  app.get('/api/v2/app/webapiVersion', async () => '2.11.3');
  app.get('/api/v2/app/preferences', async () => ({ listen_port: 6881, save_path: '/data/torrents' }));
  app.get<{ Querystring: { rid?: string } }>('/api/v2/sync/maindata', async (req) => {
    tick();
    const full = Number(req.query.rid ?? 0) === 0;
    rid++;
    return {
      rid,
      full_update: full || undefined,
      torrents: Object.fromEntries(torrents.map((t) => [t.hash, full ? t : { progress: t.progress, dlspeed: t.dlspeed, upspeed: t.upspeed, eta: t.eta, state: t.state, amount_left: t.amount_left, ratio: t.ratio, num_seeds: t.num_seeds, category: t.category, priority: t.priority, force_start: t.force_start, name: t.name }])),
      torrents_removed: [],
      server_state: serverState(),
    };
  });
  app.get<{ Querystring: { filter?: string; category?: string } }>('/api/v2/torrents/info', async (req) => {
    tick();
    return torrents.filter((t) => req.query.category === undefined || t.category === req.query.category);
  });
  app.get('/api/v2/torrents/categories', async () => ({
    'tv-sonarr': { name: 'tv-sonarr', savePath: '/data/torrents/tv-sonarr' },
    radarr: { name: 'radarr', savePath: '/data/torrents/radarr' },
  }));
  app.get('/api/v2/torrents/tags', async () => ['private']);
  app.get('/api/v2/transfer/info', async () => {
    tick();
    const s = serverState();
    return { dl_info_speed: s.dl_info_speed, up_info_speed: s.up_info_speed, dl_info_data: s.dl_info_data, up_info_data: s.up_info_data, dl_rate_limit: s.dl_rate_limit, up_rate_limit: s.up_rate_limit, connection_status: s.connection_status };
  });
  app.get('/api/v2/transfer/speedLimitsMode', async () => (state.altSpeed ? '1' : '0'));
  app.post('/api/v2/transfer/toggleSpeedLimitsMode', async () => {
    state.altSpeed = !state.altSpeed;
    return '';
  });
  app.post<{ Body: { limit: string } }>('/api/v2/transfer/setDownloadLimit', async (req) => {
    state.dlLimit = Number(req.body.limit);
    return '';
  });
  app.post<{ Body: { limit: string } }>('/api/v2/transfer/setUploadLimit', async (req) => {
    state.upLimit = Number(req.body.limit);
    return '';
  });
  const byHashes = (h: string) => (h === 'all' ? torrents : torrents.filter((t) => h.split('|').includes(t.hash)));
  const setState = (dl: Torrent['state'], up: Torrent['state']) => async (req: FastifyRequest<{ Body: { hashes: string } }>) => {
    for (const t of byHashes(req.body.hashes)) t.state = t.progress >= 1 ? up : dl;
    return '';
  };
  app.post('/api/v2/torrents/stop', setState('stoppedDL', 'stoppedUP'));
  app.post('/api/v2/torrents/start', setState('downloading', 'uploading'));
  app.post('/api/v2/torrents/recheck', setState('checkingDL', 'checkingUP'));
  app.post('/api/v2/torrents/reannounce', async () => '');
  app.post<{ Body: { hashes: string; value: string } }>('/api/v2/torrents/setForceStart', async (req) => {
    for (const t of byHashes(req.body.hashes)) {
      t.force_start = req.body.value === 'true';
      t.state = t.progress >= 1 ? 'forcedUP' : 'forcedDL';
    }
    return '';
  });
  app.post<{ Body: { hashes: string; category: string } }>('/api/v2/torrents/setCategory', async (req) => {
    for (const t of byHashes(req.body.hashes)) t.category = req.body.category;
    return '';
  });
  app.post('/api/v2/torrents/topPrio', async () => '');
  app.post('/api/v2/torrents/bottomPrio', async () => '');
  app.post('/api/v2/torrents/filePrio', async () => '');
  app.post<{ Body: { hashes: string } }>('/api/v2/torrents/delete', async (req) => {
    for (const t of byHashes(req.body.hashes)) torrents.splice(torrents.indexOf(t), 1);
    return '';
  });
  app.post<{ Body: { urls?: string; raw?: string } }>('/api/v2/torrents/add', async (req) => {
    const raw = req.body?.urls ?? req.body?.raw ?? '';
    const m = raw.match(/dn=([^&\r\n]+)/);
    torrents.unshift({ ...torrents[0], hash: Math.random().toString(16).slice(2).padEnd(40, '0').slice(0, 40), name: m ? decodeURIComponent(m[1]) : 'New.Torrent', progress: 0, state: 'metaDL', added_on: Math.floor(Date.now() / 1000), category: '' });
    return 'Ok.';
  });
  app.get<{ Querystring: { hash: string } }>('/api/v2/torrents/properties', async (req) => {
    const t = torrents.find((x) => x.hash === req.query.hash)!;
    return { save_path: t.save_path, creation_date: t.added_on - 86400, comment: 'Demo torrent', total_size: t.size, addition_date: t.added_on, completion_date: t.completion_on || -1, share_ratio: t.ratio, seeding_time: 3600 * 5, time_elapsed: 3600 * 6, nb_connections: 14, dl_speed_avg: 3.2 * 1024 ** 2, up_speed_avg: 250 * 1024, pieces_num: 1200, piece_size: 4 * 1024 ** 2 };
  });
  app.get<{ Querystring: { hash: string } }>('/api/v2/torrents/files', async (req) => {
    const t = torrents.find((x) => x.hash === req.query.hash)!;
    return [
      { index: 0, name: `${t.name}/${t.name}.mkv`, size: t.size * 0.98, progress: t.progress, priority: 1 },
      { index: 1, name: `${t.name}/Sample/sample.mkv`, size: t.size * 0.015, progress: t.progress, priority: 0 },
      { index: 2, name: `${t.name}/${t.name}.nfo`, size: 4096, progress: 1, priority: 1 },
    ];
  });
  app.get('/api/v2/torrents/trackers', async () => [
    { url: '** [DHT] **', status: 2, msg: '', num_seeds: 12, num_peers: 30 },
    { url: 'https://tracker.private.example/announce', status: 2, msg: '', num_seeds: 40, num_peers: 5 },
    { url: 'udp://tracker.slow.example:6969/announce', status: 4, msg: 'Timed out', num_seeds: 0, num_peers: 0 },
  ]);
  return app;
}

// ------------------------------------------------------------------ Gluetun
function gluetun() {
  const app = server('Gluetun');
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/mock/')) return;
    if (req.headers['x-api-key'] !== 'demo-gluetun') return reply.code(401).send('Unauthorized');
  });
  const status = () => ({ status: state.scenario === 'down' ? 'stopped' : state.vpn });
  app.get('/v1/vpn/status', async () => status());
  app.put<{ Body: { status: 'running' | 'stopped' } }>('/v1/vpn/status', async (req) => {
    state.vpn = req.body.status;
    if (req.body.status === 'running') state.vpnIp = `203.0.113.${Math.floor(Math.random() * 200) + 2}`;
    return { outcome: 'ok' };
  });
  app.get('/v1/publicip/ip', async () =>
    status().status === 'running'
      ? { public_ip: state.vpnIp, region: 'North Holland', country: 'Netherlands', city: 'Amsterdam', location: '52.37,4.89', organization: 'Example VPN Hosting', postal_code: '1012', timezone: 'Europe/Amsterdam' }
      : { public_ip: '' },
  );
  // The demo provider has no port forwarding.
  app.get('/v1/portforward', async () => ({ port: 0 }));
  app.post<{ Querystring: { vpn?: 'ok' | 'down' | 'leak' | 'detached' } }>('/mock/scenario', async (req) => {
    state.scenario = req.query.vpn ?? 'ok';
    return { scenario: state.scenario };
  });
  return app;
}

const servers: Array<[string, FastifyInstance, number]> = [
  ['Sonarr', sonarr(), 18989],
  ['Radarr', radarr(), 17878],
  ['qBittorrent', qbittorrent(), 18080],
  ['Gluetun', gluetun(), 18000],
];
for (const [name, app, port] of servers) {
  await app.listen({ port, host: HOST });
  console.log(`mock ${name.padEnd(12)} http://${HOST}:${port}`);
}
await startMedia(HOST, state);
await startServerMocks(HOST);
// One module per feature.
for (const m of await Promise.all([import('./features/downloads'), import('./features/requests'), import('./features/infra'), import('./features/pipeline')])) await m.start(HOST);
