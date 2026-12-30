import {
  ARR_API,
  type Album,
  type DiskSpace,
  type Episode,
  type HealthItem,
  type HealthSummary,
  type HistoryRecord,
  type Movie,
  type Paged,
  type RecentItem,
  type SystemStatus,
  type UpcomingItem,
} from '@controlarr/shared';
import type { Instance } from '../store';
import type { Upstream } from '../upstream';

const pad = (n: number) => String(n).padStart(2, '0');
const epCode = (e: { seasonNumber: number; episodeNumber: number }) => `S${pad(e.seasonNumber)}E${pad(e.episodeNumber)}`;

/** API prefix for a Servarr app (v3 for Sonarr/Radarr, v1 for Lidarr/Prowlarr). */
export const api = (inst: Instance) => ARR_API[inst.type] ?? '/api/v3';

export async function upcoming(up: Upstream, inst: Instance, days = 7): Promise<UpcomingItem[]> {
  const start = new Date(Date.now() - 6 * 3600_000);
  const end = new Date(Date.now() + days * 86400_000);
  const q = `start=${start.toISOString()}&end=${end.toISOString()}`;
  if (inst.type === 'sonarr') {
    const eps = await up.json<Episode[]>(inst, `/api/v3/calendar?${q}&includeSeries=true&unmonitored=false`);
    return eps.map((e) => ({
      instanceId: inst.id,
      kind: 'episode' as const,
      mediaId: e.seriesId,
      episodeId: e.id,
      title: e.series?.title ?? 'Unknown series',
      subtitle: `${epCode(e)} · ${e.title}`,
      date: e.airDateUtc ?? e.airDate ?? '',
      hasFile: e.hasFile,
      images: e.series?.images ?? [],
    }));
  }
  if (inst.type === 'lidarr') {
    const albums = await up.json<Album[]>(inst, `/api/v1/calendar?${q}&includeArtist=true&unmonitored=false`);
    return albums.map((a) => ({
      instanceId: inst.id,
      kind: 'album' as const,
      mediaId: a.artistId,
      title: a.artist?.artistName ?? 'Unknown artist',
      subtitle: `${a.albumType ?? 'Album'} · ${a.title}`,
      date: a.releaseDate ?? '',
      hasFile: (a.statistics?.trackFileCount ?? 0) > 0,
      images: a.images?.length ? a.images : (a.artist?.images ?? []),
    }));
  }
  if (inst.type === 'readarr') {
    // Readarr v0.4: calendar returns books; includeAuthor embeds the author.
    const books = await up.json<ReadarrBook[]>(inst, `/api/v1/calendar?${q}&includeAuthor=true&unmonitored=false`);
    return books.map((b) => ({
      instanceId: inst.id,
      kind: 'book' as const,
      mediaId: b.authorId,
      title: b.author?.authorName ?? 'Unknown author',
      subtitle: b.title,
      date: b.releaseDate ?? '',
      hasFile: (b.statistics?.bookFileCount ?? 0) > 0,
      images: b.images?.length ? b.images : (b.author?.images ?? []),
    }));
  }
  const movies = await up.json<Movie[]>(inst, `/api/v3/calendar?${q}&unmonitored=false`);
  const inRange = (d?: string) => d && new Date(d) >= start && new Date(d) <= end;
  return movies.map((m) => {
    const [label, date] = inRange(m.digitalRelease)
      ? ['Digital release', m.digitalRelease!]
      : inRange(m.physicalRelease)
        ? ['Physical release', m.physicalRelease!]
        : ['In cinemas', m.inCinemas ?? ''];
    return {
      instanceId: inst.id,
      kind: 'movie' as const,
      mediaId: m.id,
      title: m.title,
      subtitle: `${label} · ${m.year}`,
      date,
      hasFile: m.hasFile,
      images: m.images ?? [],
    };
  });
}

const IMPORT_EVENTS = new Set(['downloadFolderImported', 'downloadImported', 'trackFileImported', 'bookFileImported']);

interface ReadarrBook {
  id: number;
  authorId: number;
  title: string;
  releaseDate?: string;
  images?: { coverType: string; url?: string; remoteUrl?: string }[];
  statistics?: { bookFileCount?: number };
  author?: { authorName: string; images?: { coverType: string; url?: string; remoteUrl?: string }[] };
}

export async function recentImports(up: Upstream, inst: Instance, size = 12): Promise<RecentItem[]> {
  if (inst.type === 'lidarr') {
    const page = await up.json<Paged<HistoryRecord & { artistId?: number; artist?: { artistName: string; images: [] }; album?: Album }>>(
      inst,
      `/api/v1/history?page=1&pageSize=${size * 3}&sortKey=date&sortDirection=descending&includeArtist=true&includeAlbum=true`,
    );
    const seen = new Set<number>();
    return page.records
      .filter((r) => IMPORT_EVENTS.has(r.eventType) && r.album && !seen.has(r.album.id) && seen.add(r.album.id))
      .slice(0, size)
      .map((r) => ({
        instanceId: inst.id,
        kind: 'album' as const,
        mediaId: r.artistId ?? r.album?.artistId ?? 0,
        title: r.artist?.artistName ?? r.sourceTitle,
        subtitle: r.album?.title ?? '',
        date: r.date,
        quality: r.quality?.quality.name,
        images: r.album?.images?.length ? r.album.images : (r.artist?.images ?? []),
      }));
  }
  if (inst.type === 'readarr') {
    const page = await up.json<Paged<HistoryRecord & { authorId?: number; author?: ReadarrBook['author']; book?: ReadarrBook }>>(
      inst,
      `/api/v1/history?page=1&pageSize=${size * 3}&sortKey=date&sortDirection=descending&includeAuthor=true&includeBook=true`,
    );
    const seen = new Set<number>();
    return page.records
      .filter((r) => IMPORT_EVENTS.has(r.eventType) && r.book && !seen.has(r.book.id) && seen.add(r.book.id))
      .slice(0, size)
      .map((r) => ({
        instanceId: inst.id,
        kind: 'book' as const,
        mediaId: r.authorId ?? r.book?.authorId ?? 0,
        title: r.author?.authorName ?? r.sourceTitle,
        subtitle: r.book?.title ?? '',
        date: r.date,
        quality: r.quality?.quality.name,
        images: r.book?.images?.length ? r.book.images : (r.author?.images ?? []),
      }));
  }
  const include = inst.type === 'sonarr' ? 'includeSeries=true&includeEpisode=true' : 'includeMovie=true';
  // eventType 3 = downloadFolderImported in both Sonarr and Radarr
  const page = await up.json<Paged<HistoryRecord>>(
    inst,
    `/api/v3/history?page=1&pageSize=${size}&sortKey=date&sortDirection=descending&eventType=3&${include}`,
  );
  return page.records.map((r) => {
    if (inst.type === 'sonarr') {
      return {
        instanceId: inst.id,
        kind: 'episode' as const,
        mediaId: r.seriesId ?? r.series?.id ?? 0,
        title: r.series?.title ?? r.sourceTitle,
        subtitle: r.episode ? `${epCode(r.episode)} · ${r.episode.title}` : r.sourceTitle,
        date: r.date,
        quality: r.quality?.quality.name,
        images: r.series?.images ?? [],
      };
    }
    return {
      instanceId: inst.id,
      kind: 'movie' as const,
      mediaId: r.movieId ?? r.movie?.id ?? 0,
      title: r.movie?.title ?? r.sourceTitle,
      subtitle: r.movie ? String(r.movie.year) : '',
      date: r.date,
      quality: r.quality?.quality.name,
      images: r.movie?.images ?? [],
    };
  });
}

export async function health(up: Upstream, inst: Instance): Promise<HealthSummary> {
  const base: HealthSummary = { instanceId: inst.id, name: inst.name, type: inst.type, reachable: false, issues: [], disks: [] };
  const a = api(inst);
  try {
    const [status, issues, disks, queue] = await Promise.all([
      up.json<SystemStatus>(inst, `${a}/system/status`),
      up.json<HealthItem[]>(inst, `${a}/health`),
      inst.type === 'prowlarr' ? Promise.resolve([] as DiskSpace[]) : up.json<DiskSpace[]>(inst, `${a}/diskspace`).catch(() => [] as DiskSpace[]),
      inst.type === 'prowlarr' ? Promise.resolve(undefined) : up.json<{ totalCount: number }>(inst, `${a}/queue/status`).catch(() => undefined),
    ]);
    return { ...base, reachable: true, version: status.version, issues, disks, queueCount: queue?.totalCount };
  } catch (err) {
    return { ...base, error: (err as Error).message };
  }
}
