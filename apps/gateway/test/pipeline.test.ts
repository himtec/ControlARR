import { describe, expect, it } from 'vitest';
import type { HistoryRecord, MediaServerSummary, Movie, QueueItem, Series, Episode, Torrent } from '@controlarr/shared';
import { buildPipeline, groupDownloads, mediaMatches, normTitle, type PipelineInput } from '../src/services/pipeline/match';

const NOW = Date.parse('2026-12-13T10:00:00Z');
const iso = (hoursAgo: number) => new Date(NOW - hoursAgo * 3600_000).toISOString();

const series: Series = { id: 7, title: 'Harbor Lights', year: 2024, status: 'continuing', images: [{ coverType: 'poster', url: '/MediaCover/7/poster.jpg' }], seasons: [], monitored: true, qualityProfileId: 1, tvdbId: 555 };
const ep = (n: number): Episode => ({ id: 100 + n, seriesId: 7, seasonNumber: 3, episodeNumber: n, title: `Ep ${n}`, hasFile: true, monitored: true });
const movie: Movie = { id: 9, title: 'The Long Night', year: 2025, images: [], monitored: true, hasFile: true, status: 'released', qualityProfileId: 1, tmdbId: 4242 };

const HASH_A = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const HASH_B = 'BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';

function hist(over: Partial<HistoryRecord> & { downloadId?: string }): HistoryRecord {
  return { id: Math.floor(Math.random() * 1e6), eventType: 'grabbed', date: iso(1), sourceTitle: 'x', ...over } as HistoryRecord;
}

function torrent(hash: string, over: Partial<Torrent> = {}): Torrent {
  return {
    hash: hash.toLowerCase(),
    name: 't',
    size: 1,
    progress: 0.42,
    dlspeed: 1000,
    upspeed: 0,
    eta: 600,
    state: 'downloading',
    category: 'tv',
    tags: '',
    ratio: 0,
    num_seeds: 12,
    num_leechs: 1,
    num_complete: 0,
    num_incomplete: 0,
    added_on: 0,
    completion_on: 0,
    save_path: '/data',
    amount_left: 1,
    downloaded: 0,
    uploaded: 0,
    priority: 0,
    force_start: false,
    seq_dl: false,
    tracker: '',
    ...over,
  };
}

function input(over: Partial<PipelineInput> = {}): PipelineInput {
  return { now: NOW, arrs: [], torrents: new Map(), requests: null, bazarr: null, media: null, limit: 30, ...over };
}

const stateOf = (item: { stages: Array<{ stage: string; state: string }> }, stage: string) => item.stages.find((s) => s.stage === stage)?.state;

describe('pipeline matching', () => {
  it('normalises titles across apps', () => {
    expect(normTitle('The Long Night!')).toBe('long night');
    expect(normTitle('Amélie & Co.')).toBe('amelie and co');
  });

  it('groups a season pack (one downloadId, many episodes) into one row', () => {
    const recs = [1, 2, 3].map((n) => hist({ eventType: 'grabbed', episodeId: 100 + n, seriesId: 7, series, episode: ep(n), downloadId: HASH_A, date: iso(5) }));
    const groups = groupDownloads([{ instanceId: 's', app: 'sonarr', history: recs, queue: [] }]);
    expect(groups).toHaveLength(1);
    expect(groups[0].itemIds.size).toBe(3);
    const [item] = buildPipeline(input({ arrs: [{ instanceId: 's', app: 'sonarr', history: recs, queue: [] }] }));
    expect(item.subtitle).toBe('S03 · 3 episodes');
    expect(item.title).toBe('Harbor Lights');
  });

  it('follows a download from grab to qBittorrent progress via the queue downloadId', () => {
    const grab = hist({ eventType: 'grabbed', episodeId: 101, seriesId: 7, series, episode: ep(1), downloadId: HASH_A, date: iso(1), data: { indexer: 'NewsHarbor' } });
    const q: QueueItem = { id: 1, episodeId: 101, seriesId: 7, title: 'x', status: 'downloading', trackedDownloadStatus: 'ok', trackedDownloadState: 'downloading', size: 100, sizeleft: 58, downloadId: HASH_A, series, episode: ep(1) };
    const torrents = new Map([[HASH_A.toLowerCase(), torrent(HASH_A)]]);
    const [item] = buildPipeline(input({ arrs: [{ instanceId: 's', app: 'sonarr', history: [grab], queue: [q] }], torrents }));
    expect(item.status).toBe('in_progress');
    expect(item.stages.map((s) => [s.stage, s.state])).toEqual([
      ['requested', 'skipped'],
      ['grabbed', 'done'],
      ['downloading', 'active'],
      ['imported', 'waiting'],
      ['subtitles', 'skipped'],
      ['available', 'skipped'],
    ]);
    expect(item.stages[1].detail).toBe('from NewsHarbor');
    expect(item.stages[2].detail).toBe('42% · 10 min left');
    expect(item.subtitle).toBe('S03E01 · Ep 1');
  });

  it('marks a finished journey done and finds it on the media server by title + episode', () => {
    const recs = [
      hist({ eventType: 'grabbed', movieId: 9, movie, downloadId: HASH_B, date: iso(6) }),
      hist({ eventType: 'downloadFolderImported', movieId: 9, movie, downloadId: HASH_B, date: iso(4), quality: { quality: { name: 'Bluray-1080p' } } }),
    ];
    const media: MediaServerSummary[] = [
      { instanceId: 'p', name: 'Plex', server: 'plex', reachable: true, sessions: [], libraries: [], recent: [{ instanceId: 'p', server: 'plex', id: '1', title: 'The Long Night', subtitle: '2025', addedAt: iso(3.9) }] },
    ];
    const [item] = buildPipeline(input({ arrs: [{ instanceId: 'r', app: 'radarr', history: recs, queue: [] }], media, torrents: new Map([[HASH_B.toLowerCase(), torrent(HASH_B, { progress: 1, state: 'uploading' })]]) }));
    expect(item.status).toBe('done');
    expect(stateOf(item, 'downloading')).toBe('done');
    expect(stateOf(item, 'imported')).toBe('done');
    expect(item.stages.find((s) => s.stage === 'imported')?.detail).toBe('Bluray-1080p');
    expect(item.stages.find((s) => s.stage === 'available')).toMatchObject({ state: 'done', detail: 'On Plex' });
    expect(stateOf(item, 'watched')).toBeUndefined(); // no watch data → stage omitted
  });

  it('only matches the right episode, and ignores old entries of the same show', () => {
    const g = { kind: 'episode' as const, title: 'Harbor Lights', episodes: [{ season: 3, episode: 5 }] };
    expect(mediaMatches(g, 'Harbor Lights', 'S03E05 · Open Water')).toBe(true);
    expect(mediaMatches(g, 'Harbor Lights', 'S03E04 · Other')).toBe(false);
    expect(mediaMatches(g, 'Harbor Lights', 'Season 3')).toBe(true);
    expect(mediaMatches(g, 'Harbour Nights', 'S03E05')).toBe(false);
    const recs = [hist({ eventType: 'downloadFolderImported', episodeId: 105, series, episode: ep(5), date: iso(2) })];
    const media: MediaServerSummary[] = [
      { instanceId: 'j', name: 'Jellyfin', server: 'jellyfin', reachable: true, sessions: [], libraries: [], recent: [{ instanceId: 'j', server: 'jellyfin', id: '1', title: 'Harbor Lights', subtitle: 'Season 3', addedAt: iso(200) }] },
    ];
    const [item] = buildPipeline(input({ arrs: [{ instanceId: 's', app: 'sonarr', history: recs, queue: [] }], media }));
    expect(stateOf(item, 'available')).toBe('waiting');
  });

  it('shows a blocked import as failed with the *arr message', () => {
    const q: QueueItem = {
      id: 3,
      episodeId: 103,
      title: 'x',
      status: 'completed',
      trackedDownloadStatus: 'warning',
      trackedDownloadState: 'importPending',
      statusMessages: [{ title: 'Import pending', messages: ['No files found are eligible for import (release is a RAR archive)'] }],
      size: 100,
      sizeleft: 0,
      downloadId: HASH_A,
      series,
      episode: ep(3),
    };
    const [item] = buildPipeline(input({ arrs: [{ instanceId: 's', app: 'sonarr', history: [], queue: [q] }] }));
    expect(item.status).toBe('failed');
    expect(stateOf(item, 'downloading')).toBe('done');
    expect(item.stages.find((s) => s.stage === 'imported')).toMatchObject({ state: 'failed', detail: expect.stringContaining('RAR archive') });
  });

  it('a later import wins over an earlier failed download of the same item', () => {
    const recs = [
      hist({ eventType: 'downloadFailed', movieId: 9, movie, date: iso(5), data: { message: 'Connection lost' } }),
      hist({ eventType: 'downloadFolderImported', movieId: 9, movie, date: iso(2) }),
    ];
    const [item] = buildPipeline(input({ arrs: [{ instanceId: 'r', app: 'radarr', history: recs, queue: [] }] }));
    expect(item.status).toBe('done');
    const failedOnly = buildPipeline(input({ arrs: [{ instanceId: 'r', app: 'radarr', history: [recs[0]], queue: [] }] }))[0];
    expect(failedOnly.status).toBe('failed');
    expect(failedOnly.stages.find((s) => s.stage === 'downloading')).toMatchObject({ state: 'failed', detail: 'Connection lost' });
  });

  it('matches Overseerr/Jellyseerr requests by tmdbId (movies) and tvdbId (series)', () => {
    const grabM = hist({ eventType: 'grabbed', movieId: 9, movie, date: iso(3) });
    const grabS = hist({ eventType: 'grabbed', episodeId: 101, series, episode: ep(1), date: iso(2) });
    const requests = {
      source: 'Jellyseerr',
      list: [
        { id: 1, status: 2, createdAt: iso(10), type: 'movie', media: { tmdbId: 4242 } },
        { id: 2, status: 1, createdAt: iso(9), type: 'tv', media: { tvdbId: 555 } },
        { id: 3, status: 2, createdAt: iso(1), type: 'movie', media: { tmdbId: 1 } },
      ],
    };
    const items = buildPipeline(input({ requests, arrs: [{ instanceId: 'r', app: 'radarr', history: [grabM], queue: [] }, { instanceId: 's', app: 'sonarr', history: [grabS], queue: [] }] }));
    const m = items.find((i) => i.app === 'radarr')!;
    const s = items.find((i) => i.app === 'sonarr')!;
    expect(m.stages[0]).toMatchObject({ stage: 'requested', state: 'done', detail: 'via Jellyseerr' });
    expect(s.stages[0]).toMatchObject({ stage: 'requested', state: 'active', detail: 'Waiting for approval' });
    const none = buildPipeline(input({ requests: { source: 'Overseerr', list: [] }, arrs: [{ instanceId: 'r', app: 'radarr', history: [grabM], queue: [] }] }))[0];
    expect(none.stages[0]).toMatchObject({ state: 'skipped', detail: 'Added directly' });
  });

  it('uses Bazarr wanted lists for the subtitle stage, and skips it without Bazarr', () => {
    const recs = [hist({ eventType: 'downloadFolderImported', episodeId: 102, series, episode: ep(2), date: iso(1) })];
    const arrs = [{ instanceId: 's', app: 'sonarr' as const, history: recs, queue: [] }];
    expect(buildPipeline(input({ arrs, bazarr: { episodes: new Map([[102, ['en']]]), movies: new Map() } }))[0].stages[4]).toMatchObject({ state: 'active', detail: 'Missing: en' });
    expect(buildPipeline(input({ arrs, bazarr: { episodes: new Map(), movies: new Map() } }))[0].stages[4]).toMatchObject({ state: 'done' });
    expect(buildPipeline(input({ arrs, bazarr: null }))[0].stages[4]).toMatchObject({ state: 'skipped' });
    expect(buildPipeline(input({ arrs, bazarr: 'error' }))[0].stages[4].state).toBe('waiting');
  });

  it('adds a Watched stage only when someone is watching it', () => {
    const recs = [hist({ eventType: 'downloadFolderImported', episodeId: 105, series, episode: ep(5), date: iso(1) })];
    const media: MediaServerSummary[] = [
      {
        instanceId: 'p',
        name: 'Plex',
        server: 'plex',
        reachable: true,
        libraries: [],
        recent: [],
        sessions: [{ instanceId: 'p', server: 'plex', serverName: 'Plex', id: '1', user: 'u', title: 'Open Water', subtitle: 'Harbor Lights · S03E05', kind: 'episode', progress: 0.2, state: 'playing', device: 'TV', decision: 'direct' }],
      },
    ];
    const [item] = buildPipeline(input({ arrs: [{ instanceId: 's', app: 'sonarr', history: recs, queue: [] }], media }));
    expect(item.stages.at(-1)).toMatchObject({ stage: 'watched', state: 'active' });
  });

  it('sorts newest first and honours the limit', () => {
    const recs = [1, 2, 3, 4].map((n) => hist({ eventType: 'downloadFolderImported', episodeId: 100 + n, series, episode: ep(n), date: iso(n) }));
    const items = buildPipeline(input({ limit: 2, arrs: [{ instanceId: 's', app: 'sonarr', history: recs, queue: [] }] }));
    expect(items.map((i) => i.subtitle)).toEqual(['S03E01 · Ep 1', 'S03E02 · Ep 2']);
  });

  it('reports a stalled torrent as active with a plain explanation', () => {
    const q: QueueItem = { id: 1, movieId: 9, title: 'x', status: 'warning', size: 100, sizeleft: 90, downloadId: HASH_B, movie };
    const torrents = new Map([[HASH_B.toLowerCase(), torrent(HASH_B, { state: 'stalledDL', progress: 0.1, num_seeds: 0 })]]);
    const [item] = buildPipeline(input({ arrs: [{ instanceId: 'r', app: 'radarr', history: [], queue: [q] }], torrents }));
    expect(item.stages.find((s) => s.stage === 'downloading')).toMatchObject({ state: 'active', detail: 'Stalled at 10% · 0 seeds' });
  });
});
