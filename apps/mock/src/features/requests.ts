/**
 * Mocks (fictional data only): Overseerr 22055, Bazarr 22067, Tautulli 22081, Readarr 22087.
 * Start: cd apps/mock && npx tsx -e "import('./src/features/requests.ts').then(m => m.start('127.0.0.1'))"
 */
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { Author, Book } from '@controlarr/shared';
import { posterSvg } from '../data';
import { logs, notifications } from '../media';

export const PORTS = { overseerr: 22055, bazarr: 22067, tautulli: 22081, readarr: 22087 } as const;

const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString();

function server(name: string): FastifyInstance {
  const app = Fastify({ logger: false });
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_r, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))));
  app.setNotFoundHandler((req, reply) => reply.code(404).send({ message: `${name} mock: no route ${req.method} ${req.url}` }));
  return app;
}

const svg = (reply: FastifyReply, key: string, title: string, wide = false) => {
  reply.header('Content-Type', 'image/svg+xml').header('Cache-Control', 'max-age=3600');
  return posterSvg(key, title, wide);
};

const paged = <T>(list: T[], q: Record<string, string>) => {
  const page = Number(q.page ?? 1);
  const pageSize = Number(q.pageSize ?? 20);
  return { page, pageSize, totalRecords: list.length, records: list.slice((page - 1) * pageSize, page * pageSize) };
};

// ------------------------------------------------------------------ Overseerr (22055)

interface Title {
  id: number;
  type: 'movie' | 'tv';
  title: string;
  year: number;
  overview: string;
  vote: number;
  /** MediaStatus: 1 unknown … 5 available. */
  status: number;
}

const MOVIES = ['Lighthouse Protocol', 'The Amber Courier', 'Wolves of Dunmore', 'A Map of Small Rooms', 'Paper Comet', 'Thunder Bay Blues', 'The Ninth Lantern', 'Seven Bridges Down', 'Orbit of Salt', 'Glass Garden', 'The Last Ferryman', 'Copperhead Lane'];
const SHOWS = ['Kestrel Point', 'The Night Archive', 'Blue Meridian', 'Harbor Lights', 'Second Signal', 'Fox & Fable', 'Iron Orchard', 'Cold Open'];

function catalogue(): Title[] {
  const now = new Date().getFullYear();
  return [
    ...MOVIES.map((title, i): Title => ({ id: 91000 + i, type: 'movie', title, year: now - (i % 4) + (i > 9 ? 1 : 0), overview: `${title} is a fictional film used for the ControlARR demo.`, vote: 6 + (i % 4) * 0.6, status: [1, 5, 1, 3, 1, 5, 5, 1, 2, 1, 1, 1][i] })),
    ...SHOWS.map((title, i): Title => ({ id: 92000 + i, type: 'tv', title, year: now - (i % 5), overview: `${title} is a fictional series used for the ControlARR demo.`, vote: 7 + (i % 3) * 0.4, status: [1, 4, 1, 5, 2, 1, 3, 1][i] })),
  ];
}

interface Req {
  id: number;
  status: number;
  type: 'movie' | 'tv';
  tmdbId: number;
  user: string;
  createdAt: string;
  seasons: number[];
  is4k: boolean;
}

function overseerr(): FastifyInstance {
  const app = server('Overseerr');
  const titles = catalogue();
  const byId = (type: string, id: number) => titles.find((t) => t.type === type && t.id === id);
  const now = Date.now();
  let nextId = 40;
  let requests: Req[] = [
    { id: 31, status: 1, type: 'movie', tmdbId: 91000, user: 'Priya', createdAt: iso(now - 2 * 3600_000), seasons: [], is4k: false },
    { id: 30, status: 1, type: 'tv', tmdbId: 92000, user: 'Sam', createdAt: iso(now - 9 * 3600_000), seasons: [1, 2], is4k: false },
    { id: 29, status: 1, type: 'movie', tmdbId: 91004, user: 'Mum', createdAt: iso(now - 26 * 3600_000), seasons: [], is4k: false },
    { id: 28, status: 2, type: 'movie', tmdbId: 91003, user: 'Sam', createdAt: iso(now - 3 * DAY), seasons: [], is4k: false },
    { id: 27, status: 2, type: 'tv', tmdbId: 92006, user: 'Priya', createdAt: iso(now - 4 * DAY), seasons: [1], is4k: false },
    { id: 26, status: 2, type: 'movie', tmdbId: 91001, user: 'Mum', createdAt: iso(now - 6 * DAY), seasons: [], is4k: false },
    { id: 25, status: 2, type: 'tv', tmdbId: 92003, user: 'Sam', createdAt: iso(now - 8 * DAY), seasons: [1, 2, 3], is4k: false },
    { id: 24, status: 3, type: 'movie', tmdbId: 91007, user: 'Alex', createdAt: iso(now - 10 * DAY), seasons: [], is4k: false },
    { id: 23, status: 4, type: 'movie', tmdbId: 91008, user: 'Priya', createdAt: iso(now - 12 * DAY), seasons: [], is4k: false },
  ];
  // Like real Overseerr: an open request marks the media as pending (2) until it is processed.
  for (const r of requests) {
    const t = byId(r.type, r.tmdbId);
    if (t && (r.status === 1 || r.status === 2) && t.status < 2) t.status = 2;
  }
  let webhook: { enabled: boolean; types: number; options: { webhookUrl: string; authHeader: string; jsonPayload: string } } = { enabled: false, types: 0, options: { webhookUrl: '', authHeader: '', jsonPayload: '' } };
  const fire = (type: string, subject: string, user?: string) => {
    if (!webhook.enabled || !webhook.options.webhookUrl) return;
    const body = { notification_type: type, event: type, subject, message: '', media: { media_type: 'movie' }, request: user ? { request_id: '1', requestedBy_username: user } : null };
    fetch(webhook.options.webhookUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => undefined);
  };

  app.addHook('onRequest', async (req, reply) => {
    if (req.url === '/api/v1/status' || req.url.startsWith('/poster/')) return;
    if (req.headers['x-api-key'] !== 'demo-overseerr') return reply.code(403).send({ message: 'You do not have permission to access this endpoint' });
  });
  const posterPath = (req: FastifyRequest, t: Title) => `http://${req.headers.host}/poster/${t.type}-${t.id}.svg`; // real Overseerr returns TMDB paths like "/abc.jpg"
  app.get<{ Params: { file: string } }>('/poster/:file', async (req, reply) => {
    const [type, id] = req.params.file.replace('.svg', '').split('-');
    return svg(reply, `seerr-${id}`, byId(type, Number(id))?.title ?? 'Title');
  });
  app.get('/api/v1/status', async () => ({ version: '1.33.2', commitTag: 'mock', updateAvailable: false }));
  app.get('/api/v1/auth/me', async () => ({ id: 1, displayName: 'Admin', email: 'admin@example.invalid', permissions: 2 }));

  const mediaStatus = (r: Req) => byId(r.type, r.tmdbId)?.status ?? 1;
  const raw = (r: Req) => ({
    id: r.id,
    status: r.status,
    type: r.type,
    is4k: r.is4k,
    createdAt: r.createdAt,
    updatedAt: r.createdAt,
    media: { id: r.tmdbId, tmdbId: r.tmdbId, mediaType: r.type, status: mediaStatus(r), status4k: 1 },
    requestedBy: { id: 2, displayName: r.user, email: `${r.user.toLowerCase()}@example.invalid` },
    modifiedBy: r.status === 2 ? { id: 1, displayName: 'Admin' } : null,
    seasons: r.seasons.map((seasonNumber, i) => ({ id: i + 1, seasonNumber, status: r.status })),
  });
  const matches = (r: Req, f: string) => {
    const ms = mediaStatus(r);
    if (f === 'pending') return r.status === 1;
    if (f === 'approved') return r.status === 2;
    if (f === 'processing') return r.status === 2 && ms === 3;
    if (f === 'available') return ms === 5 || ms === 4;
    if (f === 'unavailable') return ms !== 5;
    if (f === 'failed') return r.status === 4;
    return true;
  };
  app.get<{ Querystring: { take?: string; skip?: string; filter?: string } }>('/api/v1/request', async (req) => {
    const take = Number(req.query.take ?? 10);
    const skip = Number(req.query.skip ?? 0);
    const list = requests.filter((r) => matches(r, req.query.filter ?? 'all'));
    return { pageInfo: { pages: Math.max(1, Math.ceil(list.length / take)), pageSize: take, results: list.length, page: Math.floor(skip / take) + 1 }, results: list.slice(skip, skip + take).map(raw) };
  });
  app.get('/api/v1/request/count', async () => ({
    total: requests.length,
    movie: requests.filter((r) => r.type === 'movie').length,
    tv: requests.filter((r) => r.type === 'tv').length,
    pending: requests.filter((r) => r.status === 1).length,
    approved: requests.filter((r) => r.status === 2).length,
    declined: requests.filter((r) => r.status === 3).length,
    processing: requests.filter((r) => matches(r, 'processing')).length,
    available: requests.filter((r) => matches(r, 'available')).length,
  }));
  app.post<{ Params: { id: string; action: string } }>('/api/v1/request/:id/:action', async (req, reply) => {
    const r = requests.find((x) => x.id === Number(req.params.id));
    if (!r) return reply.code(404).send({ message: 'Request not found' });
    if (req.params.action === 'approve') {
      r.status = 2;
      const t = byId(r.type, r.tmdbId);
      if (t && t.status < 3) t.status = 3;
      fire('MEDIA_APPROVED', t?.title ?? 'Title', r.user);
    } else if (req.params.action === 'decline') {
      r.status = 3;
      fire('MEDIA_DECLINED', byId(r.type, r.tmdbId)?.title ?? 'Title', r.user);
    } else if (req.params.action === 'retry') r.status = 2;
    else return reply.code(404).send({ message: 'Unknown action' });
    return raw(r);
  });
  app.delete<{ Params: { id: string } }>('/api/v1/request/:id', async (req, reply) => {
    requests = requests.filter((r) => r.id !== Number(req.params.id));
    return reply.code(204).send();
  });
  app.post<{ Body: { mediaType: 'movie' | 'tv'; mediaId: number; seasons?: number[] | 'all' } }>('/api/v1/request', async (req, reply) => {
    const t = byId(req.body.mediaType, req.body.mediaId);
    if (!t) return reply.code(404).send({ message: 'Media not found' });
    if (requests.some((r) => r.tmdbId === t.id && r.status !== 3)) return reply.code(409).send({ message: 'Request for this media already exists.' });
    const r: Req = { id: nextId++, status: 1, type: t.type, tmdbId: t.id, user: 'Admin', createdAt: iso(Date.now()), seasons: t.type === 'tv' ? (Array.isArray(req.body.seasons) ? req.body.seasons : [1, 2]) : [], is4k: false };
    requests.unshift(r);
    if (t.status < 2) t.status = 2;
    fire('MEDIA_PENDING', t.title, r.user);
    return reply.code(201).send(raw(r));
  });
  const details = (req: FastifyRequest, t: Title) =>
    t.type === 'movie'
      ? { id: t.id, title: t.title, releaseDate: `${t.year}-05-14`, posterPath: posterPath(req, t), overview: t.overview, mediaInfo: { status: t.status } }
      : { id: t.id, name: t.title, firstAirDate: `${t.year}-02-03`, posterPath: posterPath(req, t), overview: t.overview, numberOfSeasons: 3, mediaInfo: { status: t.status } };
  app.get<{ Params: { id: string } }>('/api/v1/movie/:id', async (req, reply) => {
    const t = byId('movie', Number(req.params.id));
    return t ? details(req, t) : reply.code(404).send({ message: 'Movie not found' });
  });
  app.get<{ Params: { id: string } }>('/api/v1/tv/:id', async (req, reply) => {
    const t = byId('tv', Number(req.params.id));
    return t ? details(req, t) : reply.code(404).send({ message: 'Series not found' });
  });
  const result = (req: FastifyRequest, t: Title) => ({
    ...details(req, t),
    mediaType: t.type,
    voteAverage: Math.round(t.vote * 10) / 10,
    mediaInfo: t.status > 1 ? { status: t.status, requests: requests.filter((r) => r.tmdbId === t.id).map((r) => ({ status: r.status })) } : undefined,
  });
  const page = (req: FastifyRequest, list: Title[]) => ({ page: 1, totalPages: 1, totalResults: list.length, results: list.map((t) => result(req, t)) });
  app.get('/api/v1/discover/trending', async (req) => page(req, [...titles].sort((a, b) => (a.id * 7) % 11 - (b.id * 7) % 11)));
  app.get('/api/v1/discover/movies', async (req) => page(req, titles.filter((t) => t.type === 'movie')));
  app.get('/api/v1/discover/tv', async (req) => page(req, titles.filter((t) => t.type === 'tv')));
  app.get('/api/v1/discover/movies/upcoming', async (req) => page(req, titles.filter((t) => t.type === 'movie' && t.year >= new Date().getFullYear())));
  app.get('/api/v1/discover/tv/upcoming', async (req) => page(req, titles.filter((t) => t.type === 'tv').slice(0, 3)));
  app.get<{ Querystring: { query?: string } }>('/api/v1/search', async (req) => {
    const q = (req.query.query ?? '').toLowerCase();
    const found = titles.filter((t) => t.title.toLowerCase().includes(q));
    return { ...page(req, found), results: [...found.map((t) => result(req, t)), { id: 5, mediaType: 'person', name: 'A Fictional Person' }] };
  });
  app.get('/api/v1/settings/notifications/webhook', async () => webhook);
  app.post<{ Body: typeof webhook }>('/api/v1/settings/notifications/webhook', async (req) => {
    webhook = req.body;
    fire('TEST_NOTIFICATION', 'Test Notification');
    return webhook;
  });
  return app;
}

// ------------------------------------------------------------------ Bazarr (22067)

const BZ_SERIES = [
  { id: 1, title: 'The Glass Orbit' },
  { id: 2, title: 'Harbor Lights' },
  { id: 4, title: 'Copper & Pine' },
  { id: 7, title: 'Atlas Protocol' },
  { id: 9, title: 'The Long Tide' },
];
const BZ_MOVIES = [
  { id: 3, title: 'Echo Basin' },
  { id: 5, title: 'Last Train to Arden' },
  { id: 8, title: 'Brass Horizon' },
  { id: 12, title: 'Starling' },
];
const LANGS = {
  en: { name: 'English', code2: 'en', code3: 'eng', forced: false, hi: false },
  hi: { name: 'English', code2: 'en', code3: 'eng', forced: false, hi: true },
  es: { name: 'Spanish', code2: 'es', code3: 'spa', forced: false, hi: false },
  fr: { name: 'French', code2: 'fr', code3: 'fra', forced: true, hi: false },
};

function bazarrMock(): FastifyInstance {
  const app = server('Bazarr');
  app.addHook('onRequest', async (req, reply) => {
    if (req.headers['x-api-key'] !== 'demo-bazarr') return reply.code(401).send({ message: 'Unauthorized' });
  });
  let episodes = BZ_SERIES.flatMap((s, i) =>
    Array.from({ length: 2 + (i % 3) }, (_, k) => ({
      seriesTitle: s.title,
      episode_number: `${1 + (k % 2)}x${String(3 + k).padStart(2, '0')}`,
      episodeTitle: ['Undertow', 'Second Light', 'Ghost Signal', 'Open Water', 'The Ledger'][(i + k) % 5],
      missing_subtitles: k % 3 === 0 ? [LANGS.en, LANGS.es] : k % 3 === 1 ? [LANGS.en] : [LANGS.fr],
      sonarrSeriesId: s.id,
      sonarrEpisodeId: s.id * 100 + k,
      sceneName: `${s.title.replace(/[^A-Za-z]+/g, '.')}.S0${1 + (k % 2)}E0${3 + k}.1080p.WEB-DL-NTb`,
      tags: [],
      seriesType: 'standard',
    })),
  );
  let movies = BZ_MOVIES.map((m, i) => ({
    title: m.title,
    missing_subtitles: i % 2 ? [LANGS.hi] : [LANGS.en, LANGS.es],
    radarrId: m.id,
    sceneName: `${m.title.replace(/[^A-Za-z]+/g, '.')}.2023.1080p.BluRay-FLUX`,
    tags: [],
  }));
  const history: Array<Record<string, unknown>> = [];
  const now = Date.now();
  ['The Glass Orbit', 'Northbound', 'Signal Fire', 'Harbor Lights'].forEach((t, i) =>
    history.push({ seriesTitle: t, episode_number: `1x0${i + 1}`, episodeTitle: 'Pilot', action: 1, timestamp: iso(now - (i + 1) * 5 * 3600_000), parsed_timestamp: iso(now - (i + 1) * 5 * 3600_000), description: `English subtitles downloaded from ${i % 2 ? 'podnapisi' : 'opensubtitlescom'} with a score of ${92 - i * 3}%.`, language: LANGS.en, provider: i % 2 ? 'podnapisi' : 'opensubtitlescom', score: `${92 - i * 3}%` }),
  );
  const movieHistory = BZ_MOVIES.slice(0, 2).map((m, i) => ({ title: m.title, action: 3, timestamp: iso(now - (i + 2) * DAY), parsed_timestamp: iso(now - (i + 2) * DAY), description: 'English subtitles upgraded.', language: LANGS.en, provider: 'opensubtitlescom', score: '88%' }));
  let throttled = true;
  app.get('/api/system/status', async () => ({ data: { bazarr_version: '1.5.1', sonarr_version: '4.0.14', radarr_version: '5.21.1', operating_system: 'Linux', python_version: '3.12' } }));
  app.get('/api/badges', async () => ({ episodes: episodes.length, movies: movies.length, providers: throttled ? 1 : 0, status: 0, announcements: 0 }));
  app.get('/api/system/health', async () => ({ data: throttled ? [{ object: 'Provider podnapisi', issue: 'Throttled until tomorrow after too many requests.' }] : [] }));
  app.get('/api/providers', async () => ({
    data: [
      { name: 'opensubtitlescom', status: 'Good', retry: '-' },
      { name: 'podnapisi', status: throttled ? 'TooManyRequests' : 'Good', retry: throttled ? iso(now + DAY).slice(0, 16).replace('T', ' ') : '-' },
    ],
  }));
  app.post('/api/providers', async (req, reply) => {
    if ((req.query as Record<string, string>).action === 'reset') throttled = false;
    return reply.code(204).send();
  });
  const pageOf = <T>(list: T[], q: Record<string, string>) => ({ data: list.slice(Number(q.start ?? 0), Number(q.start ?? 0) + Number(q.length ?? 25)), total: list.length });
  app.get('/api/episodes/wanted', async (req) => pageOf(episodes, req.query as Record<string, string>));
  app.get('/api/movies/wanted', async (req) => pageOf(movies, req.query as Record<string, string>));
  app.get('/api/episodes/history', async (req) => pageOf(history, req.query as Record<string, string>));
  app.get('/api/movies/history', async (req) => pageOf(movieHistory, req.query as Record<string, string>));
  app.patch('/api/episodes/subtitles', async (req, reply) => {
    const q = req.query as Record<string, string>;
    await new Promise((r) => setTimeout(r, 900));
    const ep = episodes.find((e) => e.sonarrEpisodeId === Number(q.episodeid) && e.sonarrSeriesId === Number(q.seriesid));
    if (!ep) return reply.code(404).send({ message: 'Episode not found' });
    ep.missing_subtitles = ep.missing_subtitles.filter((l) => !(l.code2 === q.language && String(l.forced ? 'True' : 'False') === q.forced && String(l.hi ? 'True' : 'False') === q.hi));
    history.unshift({ seriesTitle: ep.seriesTitle, episode_number: ep.episode_number, episodeTitle: ep.episodeTitle, action: 2, timestamp: iso(Date.now()), parsed_timestamp: iso(Date.now()), description: `${q.language} subtitles downloaded from opensubtitlescom.`, language: Object.values(LANGS).find((l) => l.code2 === q.language), provider: 'opensubtitlescom', score: '90%' });
    episodes = episodes.filter((e) => e.missing_subtitles.length);
    return reply.code(204).send();
  });
  app.patch('/api/movies/subtitles', async (req, reply) => {
    const q = req.query as Record<string, string>;
    await new Promise((r) => setTimeout(r, 900));
    const m = movies.find((x) => x.radarrId === Number(q.radarrid));
    if (!m) return reply.code(404).send({ message: 'Movie not found' });
    m.missing_subtitles = m.missing_subtitles.filter((l) => !(l.code2 === q.language && (l.hi ? 'True' : 'False') === q.hi));
    movies = movies.filter((x) => x.missing_subtitles.length);
    return reply.code(204).send();
  });
  app.post('/api/system/tasks', async (_req, reply) => reply.code(204).send());
  return app;
}

// ------------------------------------------------------------------ Tautulli (22081)

function tautulliMock(): FastifyInstance {
  const app = server('Tautulli');
  const ok = (data: unknown) => ({ response: { result: 'success', message: null, data } });
  const now = () => Math.floor(Date.now() / 1000);
  let sessions = [
    { session_key: '41', session_id: 'tz8n2k', user: 'sam', friendly_name: 'Sam', title: 'Second Light', full_title: 'Harbor Lights - Second Light', grandparent_title: 'Harbor Lights', parent_media_index: '2', media_index: '4', media_type: 'episode', year: '2024', progress_percent: '37', state: 'playing', player: 'Living Room TV', platform: 'Android', product: 'Plex for Android (TV)', transcode_decision: 'transcode', video_decision: 'transcode', audio_decision: 'copy', subtitle_decision: 'burn', transcode_hw_requested: '0', stream_video_full_resolution: '720p', bandwidth: '4200', thumb: '/library/metadata/41/thumb', grandparent_thumb: '/library/metadata/40/thumb' },
    { session_key: '42', session_id: 'q1w2e3', user: 'priya', friendly_name: 'Priya', title: 'Echo Basin', full_title: 'Echo Basin', media_type: 'movie', year: '2023', progress_percent: '72', state: 'paused', player: 'iPad', platform: 'iOS', product: 'Plex for iOS', transcode_decision: 'direct play', video_decision: 'direct play', audio_decision: 'direct play', stream_video_full_resolution: '1080p', bandwidth: '9800', thumb: '/library/metadata/77/thumb' },
  ];
  const names: Record<string, string> = { '/library/metadata/40/thumb': 'Harbor Lights', '/library/metadata/41/thumb': 'Harbor Lights', '/library/metadata/77/thumb': 'Echo Basin' };
  const history = Array.from({ length: 30 }, (_, i) => {
    const ep = i % 3 !== 1;
    const show = ['The Glass Orbit', 'Northbound', 'Signal Fire', 'Harbor Lights'][i % 4];
    const movie = ['Saltwater Kings', 'Velvet Hour', 'Coldwater', 'Starling'][i % 4];
    const date = now() - (i + 1) * 3 * 3600;
    return {
      row_id: 5000 - i,
      id: 5000 - i,
      date,
      started: date,
      duration: 1500 + (i % 5) * 600,
      play_duration: 1500 + (i % 5) * 600,
      friendly_name: ['Sam', 'Priya', 'Mum', 'Alex'][i % 4],
      user: ['sam', 'priya', 'mum', 'alex'][i % 4],
      title: ep ? ['Pilot', 'Undertow', 'Open Water', 'The Ledger'][i % 4] : movie,
      full_title: ep ? `${show} - Pilot` : movie,
      grandparent_title: ep ? show : '',
      media_type: ep ? 'episode' : 'movie',
      parent_media_index: ep ? 1 + (i % 3) : '',
      media_index: ep ? 1 + (i % 8) : '',
      year: 2020 + (i % 5),
      player: ['Living Room TV', 'iPad', 'Chrome', 'Pixel 7'][i % 4],
      platform: ['Android', 'iOS', 'Chrome', 'Android'][i % 4],
      transcode_decision: ['direct play', 'transcode', 'copy', 'direct play'][i % 4],
      percent_complete: i % 5 === 2 ? 34 : 100,
      watched_status: i % 5 === 2 ? 0 : 1,
      thumb: `/library/metadata/${100 + i}/thumb`,
      grandparent_thumb: ep ? `/library/metadata/${200 + (i % 4)}/thumb` : '',
    };
  });
  for (const h of history) {
    names[h.thumb] = h.media_type === 'movie' ? h.title : h.grandparent_title;
    if (h.grandparent_thumb) names[h.grandparent_thumb] = h.grandparent_title;
  }
  app.get('/api/v2', async (req, reply) => {
    const q = req.query as Record<string, string>;
    if (q.apikey !== 'demo-tautulli') return { response: { result: 'error', message: 'Invalid apikey', data: {} } };
    switch (q.cmd) {
      case 'get_tautulli_info':
        return ok({ tautulli_version: 'v2.15.2', tautulli_install_type: 'docker' });
      case 'server_status':
        return ok({ result: 'success', connected: true });
      case 'get_activity': {
        const count = (d: string) => sessions.filter((s) => s.transcode_decision === d).length;
        const bw = sessions.reduce((a, s) => a + Number(s.bandwidth), 0);
        return ok({ stream_count: String(sessions.length), stream_count_direct_play: count('direct play'), stream_count_direct_stream: count('copy'), stream_count_transcode: count('transcode'), total_bandwidth: bw, lan_bandwidth: 9800, wan_bandwidth: bw - 9800 > 0 ? bw - 9800 : 0, sessions });
      }
      case 'get_home_stats': {
        const top = (rows: Array<[string, number]>, extra: (i: number) => Record<string, unknown> = () => ({})) => rows.map(([title, plays], i) => ({ title, total_plays: plays, total_duration: plays * 2400, ...extra(i) }));
        return ok([
          { stat_id: 'top_movies', stat_type: 'total_plays', rows: top([['Saltwater Kings', 9], ['Velvet Hour', 7], ['Coldwater', 4]], (i) => ({ thumb: `/library/metadata/${101 + i}/thumb`, year: 2021 + i })) },
          { stat_id: 'top_tv', stat_type: 'total_plays', rows: top([['The Glass Orbit', 31], ['Harbor Lights', 22], ['Northbound', 12]], (i) => ({ grandparent_thumb: `/library/metadata/${200 + i}/thumb`, year: 2022 })) },
          { stat_id: 'popular_tv', stat_type: 'users_watched', rows: [{ title: 'Harbor Lights', users_watched: 3 }, { title: 'The Glass Orbit', users_watched: 2 }] },
          { stat_id: 'top_users', stat_type: 'total_plays', rows: [{ friendly_name: 'Sam', user: 'sam', total_plays: 38, total_duration: 91000 }, { friendly_name: 'Priya', user: 'priya', total_plays: 24, total_duration: 60000 }, { friendly_name: 'Mum', user: 'mum', total_plays: 11, total_duration: 30000 }] },
          { stat_id: 'top_platforms', stat_type: 'total_plays', rows: [{ platform: 'Android', total_plays: 40 }, { platform: 'iOS', total_plays: 21 }, { platform: 'Chrome', total_plays: 12 }] },
          { stat_id: 'last_watched', rows: [] },
          { stat_id: 'most_concurrent', rows: [{ title: 'Concurrent Streams', count: 3, started: now() - 5 * 86400 }, { title: 'Concurrent Transcodes', count: 2, started: now() - 9 * 86400 }] },
        ]);
      }
      case 'get_history': {
        const start = Number(q.start ?? 0);
        const length = Number(q.length ?? 25);
        return ok({ recordsTotal: history.length, recordsFiltered: history.length, draw: 1, data: history.slice(start, start + length) });
      }
      case 'terminate_session': {
        const before = sessions.length;
        sessions = sessions.filter((s) => s.session_id !== q.session_id && s.session_key !== q.session_key);
        return before === sessions.length ? { response: { result: 'error', message: 'No session found', data: {} } } : ok({});
      }
      case 'pms_image_proxy':
        return svg(reply, `tautulli-${q.img}`, names[q.img] ?? 'Plex');
      default:
        return { response: { result: 'error', message: `Unknown command: ${q.cmd}`, data: {} } };
    }
  });
  return app;
}

// ------------------------------------------------------------------ Readarr (22087)

const AUTHORS = ['Imogen Hart', 'Tobias Wren', 'Ada Okafor', 'Lucien Marsh', 'Nadia Solberg', 'Ezra Whitlock', 'Mei Takahara', 'Rowan Ashby', 'Clara Veil'];
const BOOK_WORDS = ['The Salt Archive', 'Lanterns at Dusk', 'A Field of Clocks', 'The Weaver’s Road', 'Glass Harbour', 'Northern Letters', 'The Quiet Engine', 'Moth & Meridian', 'Winter Atlas', 'The Copper Queen', 'Small Gods of Rain', 'Ninefold'];

function readarrDb() {
  const now = Date.now();
  const authors: Author[] = [];
  const books: Book[] = [];
  let bookId = 1;
  AUTHORS.forEach((name, i) => {
    const id = i + 1;
    const count = 2 + (i % 4);
    let files = 0;
    let total = 0;
    let size = 0;
    for (let k = 0; k < count; k++) {
      const bid = bookId++;
      const future = i % 4 === 1 && k === count - 1;
      const have = !future && (i + k) % 4 !== 3;
      if (have) files++;
      if (!future) total++;
      size += have ? 3.2 * 1024 ** 2 : 0;
      books.push({
        id: bid,
        title: BOOK_WORDS[(i * 3 + k) % BOOK_WORDS.length],
        authorId: id,
        releaseDate: iso(future ? now + (5 + i) * DAY : now - (k + 1) * 500 * DAY),
        monitored: !(i === 5 && k === 0),
        images: [{ coverType: 'cover', url: `/MediaCover/Books/${bid}/cover.jpg?lastWrite=1` }],
        statistics: { bookFileCount: have ? 1 : 0, bookCount: future ? 0 : 1, totalBookCount: 1, sizeOnDisk: have ? 3.2 * 1024 ** 2 : 0, percentOfBooks: have ? 100 : 0 },
        seriesTitle: k < 2 && i % 2 === 0 ? `${name.split(' ')[1]} Chronicles #${k + 1}` : undefined,
        pageCount: 220 + ((i + k) % 7) * 40,
        genres: ['Fiction', 'Fantasy', 'Mystery'].slice(0, 1 + (i % 3)),
        overview: 'A fictional book used for the ControlARR demo.',
        ratings: { value: 3.5 + (k % 3) * 0.4, votes: 120 },
      });
    }
    authors.push({
      id,
      authorName: name,
      sortName: name.split(' ').reverse().join(', ').toLowerCase(),
      status: i % 3 === 2 ? 'ended' : 'continuing',
      overview: `${name} is a fictional author used for the ControlARR demo.`,
      images: [
        { coverType: 'poster', url: `/MediaCover/${id}/poster.jpg?lastWrite=1` },
        { coverType: 'fanart', url: `/MediaCover/${id}/fanart.jpg?lastWrite=1` },
      ],
      monitored: i !== 6,
      qualityProfileId: 1,
      metadataProfileId: 1,
      path: `/data/media/books/${name}`,
      rootFolderPath: '/data/media/books',
      genres: ['Fiction'],
      ratings: { value: 4 },
      statistics: { bookFileCount: files, bookCount: total, availableBookCount: total, totalBookCount: count, sizeOnDisk: size, percentOfBooks: total ? (files / total) * 100 : 0 },
      added: iso(now - (i + 1) * 40 * DAY),
      foreignAuthorId: `mock-author-${id}`,
    });
  });
  return { authors, books, nextId: 700 };
}

function readarr(): FastifyInstance {
  const app = server('Readarr');
  const db = readarrDb();
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/MediaCover/')) return;
    const got = req.headers['x-api-key'] ?? (req.query as Record<string, string>).apikey;
    if (got !== 'demo-readarr') return reply.code(401).send({ message: 'Unauthorized' });
  });
  app.get<{ Params: { id: string; file: string } }>('/MediaCover/:id/:file', async (req, reply) =>
    svg(reply, `author-${req.params.id}`, db.authors.find((a) => String(a.id) === req.params.id)?.authorName ?? 'Author', req.params.file.startsWith('fanart')),
  );
  app.get<{ Params: { id: string } }>('/MediaCover/Books/:id/:file', async (req, reply) => svg(reply, `book-${req.params.id}`, db.books.find((b) => String(b.id) === req.params.id)?.title ?? 'Book'));
  const withAuthor = (b: Book) => ({ ...b, author: db.authors.find((a) => a.id === b.authorId) });
  app.get('/api/v1/system/status', async () => ({ appName: 'Readarr', version: '0.4.18.2805' }));
  app.get('/api/v1/health', async () => [{ source: 'ReleaseBranchCheck', type: 'warning', message: 'Readarr is retired upstream; no further updates are expected.', wikiUrl: '' }]);
  app.get('/api/v1/diskspace', async () => [{ path: '/data', label: 'data', freeSpace: 1.12 * 1024 ** 4, totalSpace: 3.64 * 1024 ** 4 }]);
  app.get('/api/v1/qualityprofile', async () => [{ id: 1, name: 'eBook' }, { id: 2, name: 'Spoken' }]);
  app.get('/api/v1/metadataprofile', async () => [{ id: 1, name: 'Standard' }, { id: 2, name: 'None' }]);
  app.get('/api/v1/rootfolder', async () => [{ id: 1, path: '/data/media/books', freeSpace: 1.12 * 1024 ** 4, accessible: true }]);
  app.get('/api/v1/author', async () => db.authors);
  app.get<{ Params: { id: string } }>('/api/v1/author/:id', async (req, reply) => db.authors.find((a) => a.id === Number(req.params.id)) ?? reply.code(404).send({}));
  app.put<{ Params: { id: string }; Body: Author }>('/api/v1/author/:id', async (req) => {
    const i = db.authors.findIndex((a) => a.id === Number(req.params.id));
    db.authors[i] = { ...db.authors[i], ...req.body };
    return db.authors[i];
  });
  app.delete<{ Params: { id: string } }>('/api/v1/author/:id', async (req) => {
    db.authors = db.authors.filter((a) => a.id !== Number(req.params.id));
    return {};
  });
  app.get<{ Querystring: { term?: string } }>('/api/v1/author/lookup', async (req) =>
    ['Harriet Vane-Ollis', 'Osric Pell', 'June Albright'].map((authorName, i) => ({
      authorName: i === 0 && req.query.term ? req.query.term.replace(/\b\w/g, (c) => c.toUpperCase()) : authorName,
      overview: 'A fictional author found through the demo lookup.',
      foreignAuthorId: i === 2 ? 'mock-author-1' : `lookup-author-${i}`,
      images: [{ coverType: 'poster', remoteUrl: `/MediaCover/lookup-${i}/poster.jpg` }],
      status: 'continuing',
    })),
  );
  app.post<{ Body: Author }>('/api/v1/author', async (req, reply) => {
    const id = db.nextId++;
    const a: Author = { ...req.body, id, images: [{ coverType: 'poster', url: `/MediaCover/${id}/poster.jpg` }], statistics: { bookFileCount: 0, bookCount: 0, totalBookCount: 0, sizeOnDisk: 0, percentOfBooks: 0 } };
    db.authors.push(a);
    return reply.code(201).send(a);
  });
  app.get<{ Querystring: { authorId?: string } }>('/api/v1/book', async (req) => db.books.filter((b) => !req.query.authorId || b.authorId === Number(req.query.authorId)));
  app.put<{ Body: { bookIds: number[]; monitored: boolean } }>('/api/v1/book/monitor', async (req) => {
    for (const b of db.books) if (req.body.bookIds.includes(b.id)) b.monitored = req.body.monitored;
    return {};
  });
  app.get<{ Querystring: { start: string; end: string } }>('/api/v1/calendar', async (req) => {
    const s = new Date(req.query.start).getTime();
    const e = new Date(req.query.end).getTime();
    return db.books.filter((b) => {
      const t = new Date(b.releaseDate!).getTime();
      return t >= s && t <= e;
    }).map(withAuthor);
  });
  const queue = () =>
    db.books
      .filter((b) => (b.statistics?.bookFileCount ?? 0) === 0 && new Date(b.releaseDate!).getTime() < Date.now())
      .slice(0, 1)
      .map((b) => ({ id: 950, authorId: b.authorId, bookId: b.id, author: db.authors.find((a) => a.id === b.authorId), book: b, title: `${b.title}.EPUB`, status: 'downloading', trackedDownloadStatus: 'ok', trackedDownloadState: 'downloading', size: 4 * 1024 ** 2, sizeleft: 1.5 * 1024 ** 2, timeleft: '00:00:40', downloadClient: 'qBittorrent', protocol: 'torrent', quality: { quality: { name: 'EPUB' } } }));
  app.get('/api/v1/queue', async (req) => paged(queue(), req.query as Record<string, string>));
  app.get('/api/v1/queue/status', async () => ({ totalCount: queue().length }));
  app.delete('/api/v1/queue/:id', async () => ({}));
  app.get('/api/v1/history', async (req) => {
    const recs = db.books
      .filter((b) => (b.statistics?.bookFileCount ?? 0) > 0)
      .slice(0, 15)
      .flatMap((b, i) => {
        const t = Date.now() - (i * 13 + 3) * 3600_000;
        const base = { authorId: b.authorId, bookId: b.id, author: db.authors.find((a) => a.id === b.authorId), book: b, quality: { quality: { name: 'EPUB' } }, sourceTitle: `${b.title} [EPUB]` };
        return [
          { ...base, id: i * 2 + 1, eventType: 'bookFileImported', date: iso(t) },
          { ...base, id: i * 2 + 2, eventType: 'grabbed', date: iso(t - 3600_000) },
        ];
      });
    return paged(recs, req.query as Record<string, string>);
  });
  app.get('/api/v1/wanted/missing', async (req) =>
    paged(db.books.filter((b) => b.monitored && (b.statistics?.bookFileCount ?? 0) === 0 && new Date(b.releaseDate!).getTime() < Date.now()).map(withAuthor), req.query as Record<string, string>),
  );
  app.get('/api/v1/wanted/cutoff', async (req) => paged(db.books.filter((b) => b.id % 7 === 0 && (b.statistics?.bookFileCount ?? 0) > 0).map(withAuthor), req.query as Record<string, string>));
  app.get<{ Querystring: { bookId?: string } }>('/api/v1/release', async (req) => {
    await new Promise((r) => setTimeout(r, 700));
    const b = db.books.find((x) => x.id === Number(req.query.bookId));
    const author = db.authors.find((x) => x.id === b?.authorId)?.authorName ?? 'Author';
    return ['EPUB', 'AZW3', 'MOBI', 'PDF'].map((q, i) => ({
      guid: `book-${b?.id}-${i}`,
      title: `${author} - ${b?.title} (${2016 + i}) [${q}]`,
      quality: { quality: { name: q } },
      size: (q === 'PDF' ? 18 : 3) * 1024 ** 2,
      age: 40 * (i + 1),
      indexer: i % 2 ? 'Bookshelf-mock' : 'NewsHarbor',
      indexerId: i + 1,
      protocol: i % 2 ? 'torrent' : 'usenet',
      seeders: i % 2 ? 12 : undefined,
      leechers: i % 2 ? 1 : undefined,
      approved: q !== 'PDF',
      rejected: q === 'PDF',
      rejections: q === 'PDF' ? ['PDF is not wanted in profile'] : [],
    }));
  });
  app.post('/api/v1/release', async () => ({}));
  app.post<{ Body: { name: string } }>('/api/v1/command', async (req) => ({ id: 1, name: req.body.name, status: 'queued' }));
  app.put<{ Body: { authorIds: number[]; monitored?: boolean; qualityProfileId?: number } }>('/api/v1/author/editor', async (req) => {
    for (const a of db.authors) if (req.body.authorIds.includes(a.id)) Object.assign(a, req.body.monitored !== undefined ? { monitored: req.body.monitored } : {}, req.body.qualityProfileId ? { qualityProfileId: req.body.qualityProfileId } : {});
    return db.authors.filter((a) => req.body.authorIds.includes(a.id));
  });
  app.delete<{ Body: { authorIds: number[] } }>('/api/v1/author/editor', async (req) => {
    db.authors = db.authors.filter((a) => !req.body.authorIds.includes(a.id));
    return {};
  });
  logs(app, '/api/v1', 'Readarr');
  notifications(app, '/api/v1');
  return app;
}

// ------------------------------------------------------------------ start

export async function start(host: string): Promise<void> {
  const servers: Array<[string, FastifyInstance, number]> = [
    ['Overseerr', overseerr(), PORTS.overseerr],
    ['Bazarr', bazarrMock(), PORTS.bazarr],
    ['Tautulli', tautulliMock(), PORTS.tautulli],
    ['Readarr', readarr(), PORTS.readarr],
  ];
  for (const [name, app, port] of servers) {
    await app.listen({ port, host });
    console.log(`mock ${name.padEnd(12)} http://${host}:${port}`);
  }
}
