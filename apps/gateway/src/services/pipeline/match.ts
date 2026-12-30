/**
 * Pipeline view: merge *arr history + queue, qBittorrent torrents, request apps, Bazarr and
 * media servers into one journey per download. Pure functions only, so the matching is testable.
 */
import type {
  ArrImage,
  HistoryRecord,
  MediaServerSummary,
  PipelineItem,
  PipelineStage,
  PipelineStatus,
  QueueItem,
  Torrent,
} from '@controlarr/shared';

export type ArrApp = 'sonarr' | 'radarr' | 'lidarr';

export interface ArrSource {
  instanceId: string;
  app: ArrApp;
  history: HistoryRecord[];
  queue: QueueItem[];
}

/** Overseerr / Jellyseerr request (subset of GET /api/v1/request). */
export interface SeerrRequest {
  id: number;
  /** 1 pending approval, 2 approved, 3 declined (4 failed, 5 completed in newer versions). */
  status: number;
  createdAt: string;
  type?: 'movie' | 'tv' | string;
  media?: { tmdbId?: number; tvdbId?: number; mediaType?: string };
}

/** Wanted (missing) subtitles from Bazarr, by Sonarr episode id / Radarr movie id. */
export interface BazarrWanted {
  episodes: Map<number, string[]>;
  movies: Map<number, string[]>;
}

export interface PipelineInput {
  now: number;
  arrs: ArrSource[];
  /** All qBittorrent torrents, keyed by lowercase hash. */
  torrents: Map<string, Torrent>;
  /** null = no request app connected; undefined entries are ignored. */
  requests: { source: string; list: SeerrRequest[] } | null;
  /** null = no Bazarr; 'error' = Bazarr didn't answer. */
  bazarr: BazarrWanted | null | 'error';
  /** null = no Plex/Jellyfin connected. */
  media: MediaServerSummary[] | null;
  limit: number;
}

const IMPORT_EVENTS = new Set(['downloadFolderImported', 'downloadImported', 'trackFileImported', 'movieFileImported', 'episodeFileImported']);
const FAIL_EVENTS = new Set(['downloadFailed', 'importFailed', 'albumImportIncomplete', 'downloadIgnored']);

interface Group {
  key: string;
  src: ArrSource;
  kind: PipelineItem['kind'];
  mediaId: number;
  itemIds: Set<number>;
  title: string;
  images: ArrImage[];
  tvdbId?: number;
  tmdbId?: number;
  year?: number;
  /** Episode labels, e.g. "S01E02". */
  episodes: Array<{ season: number; episode: number; title?: string }>;
  albumArtist?: string;
  grabbed?: HistoryRecord;
  imported?: HistoryRecord;
  failed?: HistoryRecord;
  queue?: QueueItem;
  downloadId?: string;
}

const t = (d?: string) => (d ? new Date(d).getTime() || 0 : 0);
const latest = (a: HistoryRecord | undefined, b: HistoryRecord) => (!a || t(b.date) > t(a.date) ? b : a);
const pad = (n: number) => String(n).padStart(2, '0');

/** Lowercase, strip accents/punctuation and a leading article; used to match titles across apps. */
export function normTitle(s: string | undefined): string {
  return (s ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/^(the|a|an) /, '')
    .trim();
}

function downloadIdOf(r: { downloadId?: string; data?: Record<string, string> }): string | undefined {
  const id = (r as { downloadId?: string }).downloadId ?? r.data?.downloadId;
  return id ? id.toLowerCase() : undefined;
}

function itemIdOf(app: ArrApp, r: { episodeId?: number; movieId?: number; albumId?: number }): number | undefined {
  return app === 'sonarr' ? r.episodeId : app === 'radarr' ? r.movieId : r.albumId;
}

function groupKey(src: ArrSource, r: HistoryRecord | QueueItem): string | undefined {
  const dl = downloadIdOf(r);
  if (dl) return `${src.instanceId}:${dl}`;
  const id = itemIdOf(src.app, r);
  return id === undefined ? undefined : `${src.instanceId}:${src.app}:${id}`;
}

function describe(g: Group, r: HistoryRecord | QueueItem) {
  if (g.src.app === 'sonarr') {
    const s = r.series;
    if (s) {
      g.mediaId ||= s.id;
      g.title ||= s.title;
      if (!g.images.length) g.images = s.images ?? [];
      g.tvdbId ??= s.tvdbId;
      g.year ??= s.year;
    }
    g.mediaId ||= r.seriesId ?? 0;
    const e = r.episode;
    if (e && !g.episodes.some((x) => x.season === e.seasonNumber && x.episode === e.episodeNumber))
      g.episodes.push({ season: e.seasonNumber, episode: e.episodeNumber, title: e.title });
  } else if (g.src.app === 'radarr') {
    const m = r.movie;
    if (m) {
      g.mediaId ||= m.id;
      g.title ||= m.title;
      if (!g.images.length) g.images = m.images ?? [];
      g.tmdbId ??= m.tmdbId;
      g.year ??= m.year;
    }
    g.mediaId ||= r.movieId ?? 0;
  } else {
    const a = r.album;
    const ar = r.artist;
    g.mediaId ||= ar?.id ?? r.artistId ?? 0;
    if (a) {
      g.title ||= a.title;
      const imgs = (a as { images?: ArrImage[] }).images;
      if (!g.images.length && imgs?.length) g.images = imgs;
    }
    if (ar) {
      g.albumArtist ??= ar.artistName;
      if (!g.images.length) g.images = ar.images ?? [];
    }
  }
  if (!g.title && 'sourceTitle' in r) g.title = r.sourceTitle;
  if (!g.title && 'title' in r) g.title = (r as QueueItem).title;
}

function subtitleOf(g: Group): string | undefined {
  if (g.kind === 'movie') return g.year ? String(g.year) : undefined;
  if (g.kind === 'album') return g.albumArtist;
  const eps = [...g.episodes].sort((a, b) => a.season - b.season || a.episode - b.episode);
  if (!eps.length) return undefined;
  if (eps.length === 1) return `S${pad(eps[0].season)}E${pad(eps[0].episode)}${eps[0].title ? ` · ${eps[0].title}` : ''}`;
  const seasons = [...new Set(eps.map((e) => e.season))];
  return seasons.length === 1 ? `S${pad(seasons[0])} · ${eps.length} episodes` : `${eps.length} episodes`;
}

/** Group history + queue records into one entry per download. */
export function groupDownloads(arrs: ArrSource[]): Group[] {
  const groups = new Map<string, Group>();
  // Records without a downloadId still belong to the download of the same item (e.g. older history).
  const byItem = new Map<string, string>();
  const get = (src: ArrSource, r: HistoryRecord | QueueItem): Group | undefined => {
    const id = itemIdOf(src.app, r);
    const itemKey = id === undefined ? undefined : `${src.instanceId}:${src.app}:${id}`;
    let key = groupKey(src, r);
    if (!key) return undefined;
    if (!downloadIdOf(r) && itemKey && byItem.has(itemKey)) key = byItem.get(itemKey)!;
    let g = groups.get(key);
    if (!g) {
      g = { key, src, kind: src.app === 'sonarr' ? 'episode' : src.app === 'radarr' ? 'movie' : 'album', mediaId: 0, itemIds: new Set(), title: '', images: [], episodes: [] };
      groups.set(key, g);
    }
    if (id !== undefined) {
      g.itemIds.add(id);
      if (itemKey && downloadIdOf(r)) byItem.set(itemKey, key);
    }
    g.downloadId ??= downloadIdOf(r);
    describe(g, r);
    return g;
  };
  for (const src of arrs) {
    // Oldest first, so a later re-grab of the same item starts a new download.
    const hist = [...src.history].sort((a, b) => t(a.date) - t(b.date));
    // First pass: records with a downloadId define the downloads.
    for (const r of hist) if (downloadIdOf(r)) get(src, r);
    for (const q of src.queue) if (downloadIdOf(q)) get(src, q);
    for (const r of hist) {
      const g = get(src, r);
      if (!g) continue;
      if (r.eventType === 'grabbed') g.grabbed = latest(g.grabbed, r);
      else if (IMPORT_EVENTS.has(r.eventType)) g.imported = latest(g.imported, r);
      else if (FAIL_EVENTS.has(r.eventType)) g.failed = latest(g.failed, r);
    }
    for (const q of src.queue) {
      const g = get(src, q);
      if (g) g.queue = q;
    }
  }
  return [...groups.values()];
}

const pct = (n: number) => `${Math.floor(Math.max(0, Math.min(1, n)) * 100)}%`;

function etaText(s: number): string {
  if (!s || s >= 8_640_000) return '';
  if (s < 3600) return ` · ${Math.max(1, Math.round(s / 60))} min left`;
  return ` · ${Math.round(s / 360) / 10} h left`;
}

function firstMessage(q?: QueueItem): string | undefined {
  return q?.statusMessages?.flatMap((m) => m.messages)[0] ?? q?.errorMessage ?? undefined;
}

function short(s: string | undefined, max = 160): string | undefined {
  if (!s) return s;
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

function downloadingStage(g: Group, torrent: Torrent | undefined, importedOk: boolean, failedAfter: boolean): PipelineStage {
  const q = g.queue;
  if (torrent) {
    if (torrent.state === 'error' || torrent.state === 'missingFiles')
      return { stage: 'downloading', state: 'failed', detail: torrent.state === 'error' ? 'qBittorrent reports an error' : 'Files are missing' };
    if (torrent.progress >= 1)
      return { stage: 'downloading', state: 'done', at: torrent.completion_on > 0 ? new Date(torrent.completion_on * 1000).toISOString() : undefined, detail: 'Completed' };
    if (torrent.state === 'stalledDL') return { stage: 'downloading', state: 'active', detail: `Stalled at ${pct(torrent.progress)} · ${torrent.num_seeds} seeds` };
    if (torrent.state === 'pausedDL' || torrent.state === 'stoppedDL') return { stage: 'downloading', state: 'active', detail: `Paused at ${pct(torrent.progress)}` };
    if (torrent.state === 'queuedDL') return { stage: 'downloading', state: 'waiting', detail: 'Queued in qBittorrent' };
    if (torrent.state === 'metaDL' || torrent.state === 'forcedMetaDL') return { stage: 'downloading', state: 'active', detail: 'Fetching metadata' };
    return { stage: 'downloading', state: 'active', detail: `${pct(torrent.progress)}${etaText(torrent.eta)}` };
  }
  if (importedOk) return { stage: 'downloading', state: 'done' };
  if (failedAfter) return { stage: 'downloading', state: 'failed', at: g.failed?.date, detail: short(g.failed?.data?.message) ?? (g.failed?.eventType === 'downloadIgnored' ? 'Ignored' : 'Download failed') };
  if (q) {
    if (q.trackedDownloadStatus === 'error' && !/import/i.test(q.trackedDownloadState ?? '')) return { stage: 'downloading', state: 'failed', detail: short(firstMessage(q)) ?? 'Download client error' };
    if (q.size > 0 && q.sizeleft <= 0) return { stage: 'downloading', state: 'done', detail: 'Completed' };
    const done = q.size > 0 ? 1 - q.sizeleft / q.size : 0;
    if (/stalled/i.test(firstMessage(q) ?? '')) return { stage: 'downloading', state: 'active', detail: `Stalled at ${pct(done)}` };
    return { stage: 'downloading', state: /queued|delay/i.test(q.status) ? 'waiting' : 'active', detail: q.status === 'delay' ? 'Delayed by profile' : pct(done) };
  }
  if (g.grabbed) return { stage: 'downloading', state: 'waiting', detail: 'Not in the download queue' };
  return { stage: 'downloading', state: 'waiting' };
}

function importStage(g: Group, importedOk: boolean, failedAfter: boolean): PipelineStage {
  if (importedOk) return { stage: 'imported', state: 'done', at: g.imported!.date, detail: g.imported!.quality?.quality.name };
  const q = g.queue;
  if (q) {
    const st = q.trackedDownloadState ?? '';
    const problem = q.trackedDownloadStatus === 'warning' || q.trackedDownloadStatus === 'error';
    if (/importPending|importBlocked|importFailed|failedPending/i.test(st) && problem) return { stage: 'imported', state: 'failed', detail: short(firstMessage(q)) ?? 'Import blocked' };
    if (/import/i.test(st)) return { stage: 'imported', state: 'active', detail: 'Importing' };
  }
  if (failedAfter && g.failed?.eventType !== 'downloadFailed' && g.failed?.eventType !== 'downloadIgnored')
    return { stage: 'imported', state: 'failed', at: g.failed?.date, detail: short(g.failed?.data?.message) ?? 'Import failed' };
  return { stage: 'imported', state: 'waiting' };
}

function requestStage(g: Group, requests: PipelineInput['requests'], at?: string): PipelineStage {
  if (!requests) return { stage: 'requested', state: 'skipped', detail: 'No request app' };
  if (g.kind === 'album') return { stage: 'requested', state: 'skipped', detail: 'Not requestable' };
  const match = requests.list
    .filter((r) => {
      const m = r.media ?? {};
      return g.kind === 'movie' ? Boolean(g.tmdbId) && m.tmdbId === g.tmdbId && r.type !== 'tv' : Boolean(g.tvdbId) && m.tvdbId === g.tvdbId && r.type !== 'movie';
    })
    // The newest request made before this download was grabbed (or any, if no grab time).
    .filter((r) => !at || t(r.createdAt) <= t(at) + 60_000)
    .sort((a, b) => t(b.createdAt) - t(a.createdAt))[0];
  if (!match) return { stage: 'requested', state: 'skipped', detail: 'Added directly' };
  if (match.status === 1) return { stage: 'requested', state: 'active', at: match.createdAt, detail: 'Waiting for approval' };
  if (match.status === 3) return { stage: 'requested', state: 'failed', at: match.createdAt, detail: 'Request declined' };
  return { stage: 'requested', state: 'done', at: match.createdAt, detail: `via ${requests.source}` };
}

function subtitleStage(g: Group, bazarr: PipelineInput['bazarr'], importedOk: boolean): PipelineStage {
  if (bazarr === null) return { stage: 'subtitles', state: 'skipped', detail: 'No Bazarr' };
  if (g.kind === 'album') return { stage: 'subtitles', state: 'skipped', detail: 'Not needed' };
  if (!importedOk) return { stage: 'subtitles', state: 'waiting' };
  if (bazarr === 'error') return { stage: 'subtitles', state: 'waiting', detail: 'Bazarr didn’t answer' };
  const wanted = g.kind === 'movie' ? bazarr.movies : bazarr.episodes;
  const missing = [...g.itemIds].flatMap((id) => wanted.get(id) ?? []);
  if (missing.length) return { stage: 'subtitles', state: 'active', detail: `Missing: ${[...new Set(missing)].slice(0, 3).join(', ')}` };
  return { stage: 'subtitles', state: 'done', detail: 'Found' };
}

const EP_CODE = /\bs(\d{1,2})\s*e(\d{1,3})\b/i;

/** Does a media-server entry look like this download? Title must match; for episodes, the SxxEyy too when shown. */
export function mediaMatches(g: Pick<Group, 'kind' | 'title' | 'episodes' | 'albumArtist'>, title: string, subtitle?: string): boolean {
  const want = normTitle(g.title);
  if (!want) return false;
  const hay = [normTitle(title), normTitle(subtitle)];
  const titleHit = hay[0] === want || (g.kind === 'episode' && hay[1].includes(want)) || (g.kind === 'album' && hay[1] === want);
  if (!titleHit) return false;
  if (g.kind !== 'episode' || !g.episodes.length) return true;
  const code = `${title} ${subtitle ?? ''}`.match(EP_CODE);
  if (!code) return true; // a season or show entry
  return g.episodes.some((e) => e.season === Number(code[1]) && e.episode === Number(code[2]));
}

function availableStage(g: Group, media: PipelineInput['media'], importedOk: boolean): PipelineStage {
  if (media === null) return { stage: 'available', state: 'skipped', detail: 'No media server' };
  if (!importedOk) return { stage: 'available', state: 'waiting' };
  const importedAt = t(g.imported?.date);
  const hit = media
    .flatMap((m) => m.recent.map((r) => ({ r, server: m.name })))
    .filter(({ r }) => mediaMatches(g, r.title, r.subtitle))
    // Ignore entries added long before this import (e.g. an earlier season of the same show).
    .filter(({ r }) => !importedAt || !r.addedAt || t(r.addedAt) >= importedAt - 12 * 3600_000)
    .sort((a, b) => t(a.r.addedAt) - t(b.r.addedAt))[0];
  if (hit) return { stage: 'available', state: 'done', at: hit.r.addedAt || undefined, detail: `On ${hit.server}` };
  return { stage: 'available', state: 'waiting', detail: 'Not in recently added yet' };
}

function watchedStage(g: Group, media: PipelineInput['media']): PipelineStage | undefined {
  const s = (media ?? []).flatMap((m) => m.sessions).find((x) => mediaMatches(g, x.title, x.subtitle) || (g.kind === 'episode' && mediaMatches(g, x.subtitle ?? '', x.title)));
  return s ? { stage: 'watched', state: 'active', detail: `Playing now on ${s.serverName}` } : undefined;
}

export function statusOf(stages: PipelineStage[]): PipelineStatus {
  if (stages.some((s) => s.state === 'failed')) return 'failed';
  return stages.find((s) => s.stage === 'imported')?.state === 'done' ? 'done' : 'in_progress';
}

/** Build the pipeline rows, newest first. */
export function buildPipeline(input: PipelineInput): PipelineItem[] {
  const items: PipelineItem[] = [];
  for (const g of groupDownloads(input.arrs)) {
    if (!g.grabbed && !g.imported && !g.queue && !g.failed) continue;
    const torrent = g.downloadId ? input.torrents.get(g.downloadId) : undefined;
    const lastFail = t(g.failed?.date);
    const importedOk = Boolean(g.imported) && t(g.imported!.date) >= lastFail;
    const failedAfter = Boolean(g.failed) && !importedOk && lastFail >= t(g.grabbed?.date);
    const grabbedAt = g.grabbed?.date;
    const stages: PipelineStage[] = [
      requestStage(g, input.requests, grabbedAt ?? g.imported?.date),
      g.grabbed
        ? { stage: 'grabbed', state: 'done', at: grabbedAt, detail: short(g.grabbed.data?.indexer ? `from ${g.grabbed.data.indexer}` : g.grabbed.quality?.quality.name) }
        : { stage: 'grabbed', state: 'done', detail: (g.queue as { indexer?: string } | undefined)?.indexer ? `from ${(g.queue as { indexer?: string }).indexer}` : 'Before recent history' },
      downloadingStage(g, torrent, importedOk, failedAfter),
      importStage(g, importedOk, failedAfter),
      subtitleStage(g, input.bazarr, importedOk),
      availableStage(g, input.media, importedOk),
    ];
    const w = importedOk ? watchedStage(g, input.media) : undefined;
    if (w) stages.push(w);
    const times = [grabbedAt, g.imported?.date, g.failed?.date, ...stages.map((s) => s.at)].map(t).filter(Boolean);
    const updated = g.queue && !importedOk ? input.now : Math.max(0, ...times);
    items.push({
      key: g.key,
      instanceId: g.src.instanceId,
      app: g.src.app,
      kind: g.kind,
      mediaId: g.mediaId,
      title: g.title || 'Unknown',
      subtitle: subtitleOf(g),
      images: g.images,
      status: statusOf(stages),
      updatedAt: new Date(updated || input.now).toISOString(),
      stages,
    });
  }
  return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, input.limit);
}
