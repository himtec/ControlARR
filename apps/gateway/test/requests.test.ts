import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp, type Built } from '../src/app';
import { loadConfig } from '../src/config';
import type { Instance } from '../src/store';
import { mediaAvailability, normaliseRequest, normaliseResult, parseSeerrHook, posterUrl, requestState, SEERR_TYPES } from '../src/services/requests/seerr';
import { episodeCode, normaliseHistory, normaliseWantedEpisode, normaliseWantedMovie } from '../src/services/requests/bazarr';
import { decisionOf, normaliseActivity, normaliseHistoryRow, normaliseSession, normaliseStats } from '../src/services/requests/tautulli';
import { tokenOk } from '../src/features/requests';

const inst = (type: Instance['type'], id = type): Instance => ({ id, type, name: type[0].toUpperCase() + type.slice(1), baseUrl: 'http://192.168.1.20:1', enabled: true, order: 0, options: {} });

// ------------------------------------------------------------------ pure normalisers

describe('Overseerr normalisers', () => {
  it('maps request and media status codes', () => {
    expect([1, 2, 3, 4, 5, 9].map(requestState)).toEqual(['pending', 'approved', 'declined', 'failed', 'completed', 'unknown']);
    expect([1, 2, 3, 4, 5, 6, undefined].map((n) => mediaAvailability(n))).toEqual(['unknown', 'pending', 'processing', 'partial', 'available', 'deleted', 'unknown']);
  });

  it('builds TMDB poster URLs and passes absolute URLs through', () => {
    expect(posterUrl('/abc.jpg')).toBe('https://image.tmdb.org/t/p/w300/abc.jpg');
    expect(posterUrl(null)).toBeUndefined();
    expect(posterUrl('http://x/y.svg')).toBe('http://x/y.svg');
  });

  it('normalises a TV request with details, seasons and requester', () => {
    const r = normaliseRequest(
      'os',
      { id: 7, status: 1, type: 'tv', media: { tmdbId: 55, status: 3 }, requestedBy: { displayName: 'Sam' }, seasons: [{ seasonNumber: 2 }, { seasonNumber: 1 }], createdAt: '2026-01-01T00:00:00Z' },
      { name: 'Kestrel Point', firstAirDate: '2024-02-03', posterPath: '/k.jpg' },
    );
    expect(r).toMatchObject({ id: 7, type: 'tv', title: 'Kestrel Point', year: 2024, status: 'pending', media: 'processing', requestedBy: 'Sam', seasons: [1, 2], poster: 'https://image.tmdb.org/t/p/w300/k.jpg' });
  });

  it('falls back to a readable title when TMDB details are missing, and uses status4k for 4K requests', () => {
    const r = normaliseRequest('os', { id: 3, status: 2, is4k: true, media: { tmdbId: 9, mediaType: 'movie', status: 5, status4k: 3 } });
    expect(r).toMatchObject({ title: 'TMDB 9', type: 'movie', media: 'processing', requestedBy: 'Unknown user', seasons: undefined });
  });

  it('drops people from search results and marks requested titles', () => {
    expect(normaliseResult({ id: 1, mediaType: 'person', name: 'X' })).toBeNull();
    expect(normaliseResult({ id: 2, mediaType: 'movie', title: 'Paper Comet', releaseDate: '2025-01-01', mediaInfo: { status: 1, requests: [{ status: 1 }] } })).toMatchObject({ requested: true, availability: 'unknown', year: 2025 });
    expect(normaliseResult({ id: 3, name: 'Fox & Fable' }, 'tv')).toMatchObject({ type: 'tv', title: 'Fox & Fable', requested: false });
  });
});

describe('Overseerr webhook parser', () => {
  const os = inst('overseerr');
  it('turns pending/available/failed into events', () => {
    expect(parseSeerrHook(os, { notification_type: 'MEDIA_PENDING', subject: 'Paper Comet (2025)', request: { requestedBy_username: 'Priya' } })).toMatchObject({
      kind: 'request',
      severity: 'warn',
      title: 'Request waiting for approval: Paper Comet (2025)',
      detail: expect.stringContaining('by Priya'),
      instanceId: 'overseerr',
    });
    expect(parseSeerrHook(os, { notification_type: 'MEDIA_AVAILABLE', subject: 'Paper Comet' })).toMatchObject({ kind: 'media_imported', severity: 'ok', title: 'Now available: Paper Comet' });
    expect(parseSeerrHook(os, { notification_type: 'MEDIA_FAILED', subject: 'X' })).toMatchObject({ kind: 'media_failed', severity: 'err' });
    expect(parseSeerrHook(os, { notification_type: 'MEDIA_AUTO_APPROVED', subject: 'X' })?.title).toBe('Request auto-approved: X');
    expect(parseSeerrHook(undefined, { notification_type: 'TEST_NOTIFICATION' })?.title).toBe('Overseerr: webhook test received');
  });
  it('ignores issues and unknown types', () => {
    expect(parseSeerrHook(os, { notification_type: 'ISSUE_CREATED', subject: 'X' })).toBeNull();
    expect(parseSeerrHook(os, {})).toBeNull();
  });
  it('subscribes to the request notifications only', () => {
    expect(SEERR_TYPES).toBe(2 | 4 | 8 | 16 | 64 | 128);
  });
  it('compares tokens safely', () => {
    expect(tokenOk('abc', 'abc')).toBe(true);
    expect(tokenOk('abd', 'abc')).toBe(false);
    expect(tokenOk('ab', 'abc')).toBe(false);
  });
});

describe('Bazarr normalisers', () => {
  it('formats episode codes and languages', () => {
    expect(episodeCode('1x05')).toBe('S01E05');
    expect(episodeCode('12x101')).toBe('S12E101');
    expect(episodeCode('weird')).toBe('weird');
    const e = normaliseWantedEpisode({ seriesTitle: 'Harbor Lights', episode_number: '2x04', episodeTitle: 'Second Light', sonarrSeriesId: 2, sonarrEpisodeId: 204, missing_subtitles: [{ name: 'English', code2: 'en', hi: 'True' }, { name: 'French', code2: 'fr', forced: true }] });
    expect(e).toMatchObject({ kind: 'episode', seriesId: 2, episodeId: 204, title: 'Harbor Lights', subtitle: 'S02E04 · Second Light' });
    expect(e.missing).toEqual([{ code2: 'en', name: 'English', forced: false, hi: true }, { code2: 'fr', name: 'French', forced: true, hi: false }]);
    expect(normaliseWantedMovie({ title: 'Echo Basin', radarrId: 3 })).toMatchObject({ kind: 'movie', radarrId: 3, missing: [] });
  });
  it('labels history actions', () => {
    const h = normaliseHistory('episode', { seriesTitle: 'S', episode_number: '1x01', action: 3, language: { name: 'English', code2: 'en', forced: false, hi: true }, score: 88 });
    expect(h).toMatchObject({ action: 'Upgraded', title: 'S', subtitle: 'S01E01', language: 'English (HI)', score: '88' });
  });
});

describe('Tautulli normalisers', () => {
  const t = inst('tautulli');
  it('maps transcode decisions', () => {
    expect(['direct play', 'copy', 'transcode', 'Direct Stream', undefined].map((d) => decisionOf(d))).toEqual(['direct', 'copy', 'transcode', 'copy', 'direct']);
  });
  it('normalises a session with reason, progress and a proxied image', () => {
    const s = normaliseSession(t, { session_key: '41', session_id: 'abc', friendly_name: 'Sam', title: 'Second Light', grandparent_title: 'Harbor Lights', parent_media_index: '2', media_index: '4', media_type: 'episode', progress_percent: '37', state: 'paused', player: 'TV', transcode_decision: 'transcode', video_decision: 'transcode', audio_decision: 'copy', subtitle_decision: 'transcode', bandwidth: '4200', grandparent_thumb: '/library/metadata/40/thumb' });
    expect(s).toMatchObject({ id: '41', stopId: 'abc', user: 'Sam', subtitle: 'Harbor Lights · S02E04', progress: 0.37, state: 'paused', decision: 'transcode', transcodeReason: 'video + subtitles', bandwidthKbps: 4200 });
    expect(s.image).toBe('/api/i/tautulli/api/v2?cmd=pms_image_proxy&img=%2Flibrary%2Fmetadata%2F40%2Fthumb&width=240&height=360&fallback=poster');
  });
  it('reads counts as strings and falls back to session tallies', () => {
    const a = normaliseActivity(t, { stream_count: '1', total_bandwidth: '9800', sessions: [{ title: 'Echo Basin', media_type: 'movie', transcode_decision: 'direct play' }] });
    expect(a).toMatchObject({ streams: 1, directPlay: 1, directStream: 0, transcode: 0, bandwidth: 9800 });
  });
  it('keeps known home stats with the right unit and skips last_watched', () => {
    const stats = normaliseStats(t, [
      { stat_id: 'top_users', rows: [{ friendly_name: 'Sam', total_plays: 38, total_duration: 91000 }] },
      { stat_id: 'popular_tv', rows: [{ title: 'Harbor Lights', users_watched: 3 }] },
      { stat_id: 'last_watched', rows: [{ title: 'x' }] },
      { stat_id: 'top_movies', rows: [] },
    ]);
    expect(stats.map((s) => s.id)).toEqual(['top_users', 'popular_tv']);
    expect(stats[0].rows[0]).toMatchObject({ title: 'Sam', count: 38, duration: 91000 });
    expect(stats[1]).toMatchObject({ unit: 'users', rows: [{ title: 'Harbor Lights', count: 3 }] });
  });
  it('normalises history rows', () => {
    const h = normaliseHistoryRow(t, { row_id: 9, date: 1_700_000_000, friendly_name: 'Mum', title: 'Pilot', grandparent_title: 'Northbound', media_type: 'episode', parent_media_index: 1, media_index: 1, transcode_decision: 'copy', percent_complete: 100, watched_status: 1, play_duration: 1500 }, 0);
    expect(h).toMatchObject({ id: '9', user: 'Mum', title: 'Pilot', subtitle: 'Northbound · S01E01', decision: 'copy', watched: true, duration: 1500, date: new Date(1_700_000_000_000).toISOString() });
  });
});

// ------------------------------------------------------------------ routes against fake services

interface Seen {
  method: string;
  url: string;
  body: string;
}

function fakes() {
  const seen: Seen[] = [];
  let webhook: Record<string, unknown> = { enabled: false, types: 0, options: { webhookUrl: '' } };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      seen.push({ method: req.method!, url: req.url!, body });
      const json = (code: number, v: unknown) => {
        res.writeHead(code, { 'content-type': 'application/json' });
        res.end(JSON.stringify(v));
      };
      const u = req.url!;
      const key = req.headers['x-api-key'];
      // Overseerr
      if (u === '/api/v1/status') return json(200, { version: '1.33.2' });
      if (u.startsWith('/api/v1/') && !u.startsWith('/api/v1/system') && key === 'bad') return json(403, { message: 'no' });
      if (u === '/api/v1/auth/me') return json(200, { displayName: 'Admin' });
      if (u.startsWith('/api/v1/request?'))
        return json(200, { pageInfo: { pages: 1, results: 1, page: 1 }, results: [{ id: 31, status: 1, type: 'movie', media: { tmdbId: 91000, status: 1 }, requestedBy: { displayName: 'Priya' } }] });
      if (u === '/api/v1/request/count') return json(200, { total: 5, pending: 2, movie: 3, tv: 2 });
      if (u === '/api/v1/movie/91000') return json(200, { title: 'Lighthouse Protocol', releaseDate: '2026-05-14', posterPath: '/lp.jpg' });
      if (/^\/api\/v1\/request\/\d+\/(approve|decline)$/.test(u) && req.method === 'POST') return json(200, {});
      if (u === '/api/v1/request' && req.method === 'POST') return json(201, { id: 40, status: 1 });
      if (u.startsWith('/api/v1/discover/trending')) return json(200, { page: 1, totalPages: 3, results: [{ id: 1, mediaType: 'movie', title: 'A' }, { id: 2, mediaType: 'person', name: 'P' }] });
      if (u === '/api/v1/settings/notifications/webhook' && req.method === 'GET') return json(200, webhook);
      if (u === '/api/v1/settings/notifications/webhook' && req.method === 'POST') {
        webhook = JSON.parse(body);
        return json(200, webhook);
      }
      // Readarr
      if (u === '/api/v1/system/status') return json(200, { appName: 'Readarr', version: '0.4.18' });
      // Bazarr
      if (u === '/api/system/status') return json(200, { data: { bazarr_version: '1.5.1', sonarr_version: '4' } });
      if (u.startsWith('/api/episodes/wanted')) return json(200, { total: 1, data: [{ seriesTitle: 'Harbor Lights', episode_number: '2x04', sonarrSeriesId: 2, sonarrEpisodeId: 204, missing_subtitles: [{ name: 'English', code2: 'en' }] }] });
      if (u.startsWith('/api/episodes/subtitles') && req.method === 'PATCH') {
        res.writeHead(204);
        return res.end();
      }
      if (u === '/api/providers') return json(200, { data: [{ name: 'opensubtitlescom', status: 'Good', retry: '-' }, { name: 'podnapisi', status: 'TooManyRequests', retry: 'tomorrow' }] });
      if (u === '/api/system/health') return json(200, { data: [] });
      if (u === '/api/badges') return json(500, {});
      // Tautulli
      if (u.startsWith('/api/v2?')) {
        const q = new URL(u, 'http://x').searchParams;
        const ok = (data: unknown) => json(200, { response: { result: 'success', message: null, data } });
        if (q.get('apikey') !== 't') return json(200, { response: { result: 'error', message: 'Invalid apikey', data: {} } });
        if (q.get('cmd') === 'server_status') return ok({ connected: true });
        if (q.get('cmd') === 'get_tautulli_info') return ok({ tautulli_version: 'v2.15.2' });
        if (q.get('cmd') === 'get_activity') return ok({ stream_count: '1', sessions: [{ session_key: '41', session_id: 'abc', friendly_name: 'Sam', title: 'Pilot', media_type: 'movie', transcode_decision: 'transcode' }] });
        if (q.get('cmd') === 'get_home_stats') return ok([{ stat_id: 'top_users', rows: [{ friendly_name: 'Sam', total_plays: 3 }] }]);
        if (q.get('cmd') === 'terminate_session') return q.get('session_id') === 'abc' ? ok({}) : json(200, { response: { result: 'error', message: 'No session found' } });
      }
      json(404, {});
    });
  });
  return { server, seen, webhook: () => webhook, setWebhook: (w: Record<string, unknown>) => (webhook = w) };
}

let built: Built;
let base: string;
let f: ReturnType<typeof fakes>;
const ids: Record<string, string> = {};
const W = { 'x-controlarr': '1', 'content-type': 'application/json' };

beforeAll(async () => {
  f = fakes();
  await new Promise<void>((r) => f.server.listen(0, '127.0.0.1', () => r()));
  const up = `http://127.0.0.1:${(f.server.address() as { port: number }).port}`;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'controlarr-req-'));
  const config = { ...loadConfig({ CONTROLARR_DATA: dataDir, CONTROLARR_AUTH: 'off', CONTROLARR_ALLOWED_NETWORKS: '127.0.0.1/32', CONTROLARR_WEB_DIR: '/nonexistent' } as NodeJS.ProcessEnv), port: 0 };
  built = await buildApp({ config, startMonitor: false, logger: false });
  await built.app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(built.app.server.address() as { port: number }).port}`;
  for (const [type, key] of [['overseerr', 'k'], ['bazarr', 'b'], ['tautulli', 't'], ['readarr', 'r'], ['sonarr', 's'], ['jellyseerr', 'bad']] as const) {
    const r = await fetch(`${base}/api/instances`, { method: 'POST', headers: W, body: JSON.stringify({ type, name: type, baseUrl: up, apiKey: key }) });
    ids[type] = ((await r.json()) as { id: string }).id;
  }
});

afterAll(async () => {
  await built.app.close();
  f.server.close();
});

const post = (p: string, body: unknown, headers: Record<string, string> = W) => fetch(`${base}${p}`, { method: 'POST', headers, body: JSON.stringify(body) });

describe('adapters (Settings → Test)', () => {
  it('connects to every new service type', async () => {
    const test = async (t: string) => (await (await post(`/api/instances/${ids[t]}/test`, {})).json()) as { ok: boolean; message: string; version?: string };
    expect(await test('overseerr')).toMatchObject({ ok: true, message: 'Connected to Overseerr as Admin', version: '1.33.2' });
    expect(await test('bazarr')).toMatchObject({ ok: true, version: '1.5.1', message: expect.stringContaining('linked to Sonarr') });
    expect(await test('tautulli')).toMatchObject({ ok: true, version: 'v2.15.2' });
    expect(await test('readarr')).toMatchObject({ ok: true, version: '0.4.18' });
  });
  it('explains a rejected Jellyseerr key', async () => {
    const r = (await (await post(`/api/instances/${ids.jellyseerr}/test`, {})).json()) as { ok: boolean; message: string; hint?: string };
    expect(r).toMatchObject({ ok: false, message: 'API key rejected' });
  });
});

describe('requests API', () => {
  it('lists requests with titles and posters from TMDB details', async () => {
    const r = (await (await fetch(`${base}/api/requests/${ids.overseerr}?filter=pending`)).json()) as { results: Array<Record<string, unknown>>; total: number };
    expect(r.total).toBe(1);
    expect(r.results[0]).toMatchObject({ id: 31, title: 'Lighthouse Protocol', year: 2026, status: 'pending', requestedBy: 'Priya', poster: 'https://image.tmdb.org/t/p/w300/lp.jpg' });
  });
  it('rejects an unknown filter and the wrong instance type', async () => {
    expect((await fetch(`${base}/api/requests/${ids.overseerr}?filter=nope`)).status).toBe(400);
    expect((await fetch(`${base}/api/requests/${ids.sonarr}`)).status).toBe(400);
  });
  it('summarises pending counts and reports unreachable keys', async () => {
    const s = (await (await fetch(`${base}/api/requests/summary`)).json()) as Array<{ instanceId: string; pending: number; reachable: boolean }>;
    expect(s.find((x) => x.instanceId === ids.overseerr)).toMatchObject({ pending: 2, reachable: true });
    expect(s.find((x) => x.instanceId === ids.jellyseerr)).toMatchObject({ reachable: false });
  });
  it('approves via the gateway (CSRF header required) and validates ids', async () => {
    expect((await post(`/api/requests/${ids.overseerr}/31/approve`, {}, { 'content-type': 'application/json' })).status).toBe(403);
    expect((await post(`/api/requests/${ids.overseerr}/31/approve`, {})).status).toBe(200);
    expect(f.seen.some((s) => s.method === 'POST' && s.url === '/api/v1/request/31/approve')).toBe(true);
    expect((await post(`/api/requests/${ids.overseerr}/abc/approve`, {})).status).toBe(400);
    expect((await post(`/api/requests/${ids.overseerr}/31/nuke`, {})).status).toBe(400);
  });
  it('creates a request with all seasons for TV by default', async () => {
    expect((await post(`/api/requests/${ids.overseerr}/request`, { mediaType: 'tv', mediaId: 92000 })).status).toBe(200);
    const sent = f.seen.filter((s) => s.method === 'POST' && s.url === '/api/v1/request').at(-1)!;
    expect(JSON.parse(sent.body)).toEqual({ mediaType: 'tv', mediaId: 92000, seasons: 'all' });
  });
  it('drops people from discover results', async () => {
    const r = (await (await fetch(`${base}/api/requests/${ids.overseerr}/discover?kind=trending`)).json()) as { results: unknown[]; pages: number };
    expect(r.results).toHaveLength(1);
    expect(r.pages).toBe(3);
  });
});

describe('Overseerr push events', () => {
  it('refuses localhost, registers the webhook, and will not silently replace a foreign one', async () => {
    expect((await post(`/api/requests/${ids.overseerr}/webhook`, { origin: 'http://localhost:8455' })).status).toBe(400);
    const r = await post(`/api/requests/${ids.overseerr}/webhook`, { origin: 'http://192.168.1.10:8455' });
    expect(await r.json()).toMatchObject({ ok: true, created: true });
    const wh = f.webhook() as { enabled: boolean; types: number; options: { webhookUrl: string; jsonPayload: string } };
    expect(wh.enabled).toBe(true);
    expect(wh.types).toBe(SEERR_TYPES);
    expect(wh.options.webhookUrl).toMatch(new RegExp(`^http://192\\.168\\.1\\.10:8455/api/hooks/seerr/[a-f0-9]{32}\\?i=${ids.overseerr}$`));
    expect(JSON.parse(Buffer.from(wh.options.jsonPayload, 'base64').toString())).toHaveProperty('notification_type', '{{notification_type}}');
    // Updating our own webhook is fine.
    expect(await (await post(`/api/requests/${ids.overseerr}/webhook`, { origin: 'http://192.168.1.10:8455' })).json()).toMatchObject({ created: false });
    // Someone else's webhook needs explicit confirmation.
    f.setWebhook({ enabled: true, types: 2, options: { webhookUrl: 'http://notifiarr.lan/hook' } });
    const clash = await post(`/api/requests/${ids.overseerr}/webhook`, { origin: 'http://192.168.1.10:8455' });
    expect(clash.status).toBe(409);
    expect(((await clash.json()) as { hint: string }).hint).toContain('notifiarr.lan');
    expect(await (await post(`/api/requests/${ids.overseerr}/webhook`, { origin: 'http://192.168.1.10:8455', force: true })).json()).toMatchObject({ replaced: 'http://notifiarr.lan/hook' });
  });

  it('accepts hooks without the CSRF header, checks the token, and leaves the core hook route intact', async () => {
    const token = built.store.hookToken();
    const h = { 'content-type': 'application/json' };
    expect((await post(`/api/hooks/seerr/wrong`, {}, h)).status).toBe(404);
    const r = await post(`/api/hooks/seerr/${token}?i=${ids.overseerr}`, { notification_type: 'MEDIA_PENDING', subject: 'Paper Comet', request: { requestedBy_username: 'Priya' } }, h);
    expect(r.status).toBe(200);
    let events = (await (await fetch(`${base}/api/events`)).json()) as Array<{ title: string; instanceId?: string }>;
    expect(events[0]).toMatchObject({ title: 'Request waiting for approval: Paper Comet', instanceId: ids.overseerr });
    // The core Sonarr intake still answers on /api/hooks/:source/:token.
    expect((await post(`/api/hooks/sonarr/${token}?i=${ids.sonarr}`, { eventType: 'Test' }, h)).status).toBe(200);
    events = (await (await fetch(`${base}/api/events`)).json()) as Array<{ title: string }>;
    expect(events[0].title).toBe('sonarr: webhook test received');
  });
});

describe('Bazarr API', () => {
  it('normalises wanted episodes', async () => {
    const r = (await (await fetch(`${base}/api/bazarr/${ids.bazarr}/wanted?kind=episodes`)).json()) as { total: number; items: Array<Record<string, unknown>> };
    expect(r.items[0]).toMatchObject({ title: 'Harbor Lights', subtitle: 'S02E04', seriesId: 2, episodeId: 204 });
  });
  it('searches one subtitle with Bazarr-style flags and validates input', async () => {
    expect((await post(`/api/bazarr/${ids.bazarr}/search`, { kind: 'episode', seriesId: 2, episodeId: 204, language: 'en', hi: true })).status).toBe(200);
    expect(f.seen.some((s) => s.method === 'PATCH' && s.url === '/api/episodes/subtitles?seriesid=2&episodeid=204&language=en&forced=False&hi=True')).toBe(true);
    expect((await post(`/api/bazarr/${ids.bazarr}/search`, { kind: 'episode', language: 'en' })).status).toBe(400);
    expect((await post(`/api/bazarr/${ids.bazarr}/search`, { kind: 'movie', radarrId: 3, language: 'en;rm' })).status).toBe(400);
  });
  it('counts throttled providers when badges are unavailable', async () => {
    const s = (await (await fetch(`${base}/api/bazarr/${ids.bazarr}/status`)).json()) as { throttledProviders: number; providers: Array<{ retry?: string }> };
    expect(s.throttledProviders).toBe(1);
    expect(s.providers[0].retry).toBeUndefined();
  });
});

describe('Tautulli API', () => {
  it('summarises activity and stats', async () => {
    const [s] = (await (await fetch(`${base}/api/tautulli`)).json()) as Array<{ reachable: boolean; plexConnected: boolean; activity: { streams: number; sessions: Array<{ stopId: string }> }; stats: unknown[] }>;
    expect(s).toMatchObject({ reachable: true, plexConnected: true, activity: { streams: 1, sessions: [{ stopId: 'abc' }] } });
    expect(s.stats).toHaveLength(1);
  });
  it('terminates a session and surfaces Tautulli errors', async () => {
    expect((await post(`/api/tautulli/${ids.tautulli}/terminate`, { sessionId: 'abc', message: 'Bedtime' })).status).toBe(200);
    const r = await post(`/api/tautulli/${ids.tautulli}/terminate`, { sessionId: 'zzz' });
    expect(r.status).toBe(502);
    expect(((await r.json()) as { error: string }).error).toBe('No session found');
  });
});
