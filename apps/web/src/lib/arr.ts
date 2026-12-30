import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type {
  Album,
  Artist,
  Author,
  Book,
  Episode,
  EpisodeFile,
  HistoryRecord,
  InstancePublic,
  Movie,
  Paged,
  QualityProfile,
  QueueItem,
  Release,
  RootFolder,
  Series,
} from '@controlarr/shared';
import { api, svc } from './api';
import { toast } from '../components/toast';
import { errorText } from './api';

export type ArrKind = 'sonarr' | 'radarr' | 'lidarr' | 'readarr';
export const isSonarr = (i?: Pick<InstancePublic, 'type'>) => i?.type === 'sonarr';

/** API prefix: Sonarr/Radarr use v3, Lidarr/Readarr v1. */
export const prefix = (kind: ArrKind) => (kind === 'lidarr' || kind === 'readarr' ? '/api/v1' : '/api/v3');

/** Which related objects to embed in queue/history/wanted responses. */
const includes = (kind: ArrKind) =>
  kind === 'sonarr'
    ? 'includeSeries=true&includeEpisode=true'
    : kind === 'lidarr'
      ? 'includeArtist=true&includeAlbum=true'
      : kind === 'readarr'
        ? 'includeAuthor=true&includeBook=true'
        : 'includeMovie=true';

const get = <T>(iid: string, path: string) => api<T>(svc(iid, path));

export function useSeriesList(iid: string, enabled = true) {
  return useQuery({ queryKey: [iid, 'series'], queryFn: () => get<Series[]>(iid, '/api/v3/series'), enabled, staleTime: 60_000 });
}
export function useMovieList(iid: string, enabled = true) {
  return useQuery({ queryKey: [iid, 'movies'], queryFn: () => get<Movie[]>(iid, '/api/v3/movie'), enabled, staleTime: 60_000 });
}
export function useArtistList(iid: string, enabled = true) {
  return useQuery({ queryKey: [iid, 'artists'], queryFn: () => get<Artist[]>(iid, '/api/v1/artist'), enabled, staleTime: 60_000 });
}
export function useAuthorList(iid: string, enabled = true) {
  return useQuery({ queryKey: [iid, 'authors'], queryFn: () => get<Author[]>(iid, '/api/v1/author'), enabled, staleTime: 60_000 });
}
export function useAuthor(iid: string, id: number) {
  return useQuery({ queryKey: [iid, 'author', id], queryFn: () => get<Author>(iid, `/api/v1/author/${id}`) });
}
export function useBooks(iid: string, authorId: number) {
  return useQuery({ queryKey: [iid, 'books', authorId], queryFn: () => get<Book[]>(iid, `/api/v1/book?authorId=${authorId}`) });
}
export function useSeries(iid: string, id: number) {
  return useQuery({ queryKey: [iid, 'series', id], queryFn: () => get<Series>(iid, `/api/v3/series/${id}`) });
}
export function useArtist(iid: string, id: number) {
  return useQuery({ queryKey: [iid, 'artist', id], queryFn: () => get<Artist>(iid, `/api/v1/artist/${id}`) });
}
export function useAlbums(iid: string, artistId: number) {
  return useQuery({ queryKey: [iid, 'albums', artistId], queryFn: () => get<Album[]>(iid, `/api/v1/album?artistId=${artistId}`) });
}
export function useEpisodes(iid: string, seriesId: number) {
  return useQuery({
    queryKey: [iid, 'episodes', seriesId],
    queryFn: async () => {
      const [eps, files] = await Promise.all([
        get<Episode[]>(iid, `/api/v3/episode?seriesId=${seriesId}`),
        get<EpisodeFile[]>(iid, `/api/v3/episodefile?seriesId=${seriesId}`).catch(() => [] as EpisodeFile[]),
      ]);
      const byId = new Map(files.map((f) => [f.id, f]));
      return eps.map((e) => ({ ...e, episodeFile: e.episodeFile ?? (e.episodeFileId ? byId.get(e.episodeFileId) : undefined) }));
    },
  });
}
export function useMovie(iid: string, id: number) {
  return useQuery({ queryKey: [iid, 'movie', id], queryFn: () => get<Movie>(iid, `/api/v3/movie/${id}`) });
}
export function useQualityProfiles(iid: string, kind: ArrKind = 'sonarr') {
  return useQuery({ queryKey: [iid, 'qualityprofile'], queryFn: () => get<QualityProfile[]>(iid, `${prefix(kind)}/qualityprofile`), staleTime: 300_000 });
}
export function useMetadataProfiles(iid: string) {
  return useQuery({ queryKey: [iid, 'metadataprofile'], queryFn: () => get<QualityProfile[]>(iid, '/api/v1/metadataprofile'), staleTime: 300_000 });
}
export function useRootFolders(iid: string, kind: ArrKind = 'sonarr') {
  return useQuery({ queryKey: [iid, 'rootfolder'], queryFn: () => get<RootFolder[]>(iid, `${prefix(kind)}/rootfolder`), staleTime: 300_000 });
}

export function calendarRange(daysBack: number, daysAhead: number) {
  return {
    start: new Date(Date.now() - daysBack * 86400_000).toISOString(),
    end: new Date(Date.now() + daysAhead * 86400_000).toISOString(),
  };
}

export function fetchCalendar(iid: string, kind: ArrKind, daysBack = 1, daysAhead = 30) {
  const { start, end } = calendarRange(daysBack, daysAhead);
  const extra = kind === 'sonarr' ? '&includeSeries=true' : kind === 'lidarr' ? '&includeArtist=true' : kind === 'readarr' ? '&includeAuthor=true' : '';
  return get<Array<Episode | Movie | Album | Book>>(iid, `${prefix(kind)}/calendar?start=${start}&end=${end}&unmonitored=true${extra}`);
}

export function useCalendar(iid: string, kind: ArrKind, daysBack = 1, daysAhead = 30) {
  return useQuery({ queryKey: [iid, 'calendar', daysBack, daysAhead], queryFn: () => fetchCalendar(iid, kind, daysBack, daysAhead), staleTime: 120_000 });
}

export function fetchQueue(iid: string, kind: ArrKind) {
  return get<Paged<QueueItem>>(iid, `${prefix(kind)}/queue?page=1&pageSize=100&${includes(kind)}`);
}

export function useQueue(iid: string, kind: ArrKind) {
  return useQuery({ queryKey: [iid, 'queue'], queryFn: () => fetchQueue(iid, kind), refetchInterval: 5000 });
}

export function useHistory(iid: string, kind: ArrKind, page: number) {
  return useQuery({
    queryKey: [iid, 'history', page],
    queryFn: () => get<Paged<HistoryRecord & { artist?: Artist; album?: Album; author?: Author; book?: Book }>>(iid, `${prefix(kind)}/history?page=${page}&pageSize=30&sortKey=date&sortDirection=descending&${includes(kind)}`),
    placeholderData: (prev) => prev,
  });
}

export function useWanted(iid: string, which: 'missing' | 'cutoff', page: number, kind: ArrKind = 'sonarr') {
  const extra =
    kind === 'sonarr'
      ? '&sortKey=airDateUtc&sortDirection=descending&includeSeries=true'
      : kind === 'lidarr'
        ? '&sortKey=releaseDate&sortDirection=descending&includeArtist=true'
        : kind === 'readarr'
          ? '&sortKey=releaseDate&sortDirection=descending&includeAuthor=true'
          : '';
  return useQuery({
    queryKey: [iid, 'wanted', which, page],
    queryFn: () => get<Paged<Episode & Movie & Album>>(iid, `${prefix(kind)}/wanted/${which}?page=${page}&pageSize=50&monitored=true${extra}`),
    placeholderData: (prev) => prev,
  });
}

export function useReleases(iid: string, params: string | null, kind: ArrKind = 'sonarr') {
  return useQuery({
    queryKey: [iid, 'release', params],
    queryFn: ({ signal }) => api<Release[]>(svc(iid, `${prefix(kind)}/release?${params}`), { signal }),
    enabled: Boolean(params),
    staleTime: 120_000,
    gcTime: 300_000,
    retry: false,
  });
}

/** Run an *arr command (SeriesSearch, EpisodeSearch, MoviesSearch, AlbumSearch, RefreshArtist…). */
export function useCommand(iid: string, kind: ArrKind = 'sonarr') {
  return useMutation({
    mutationFn: ({ name, ...body }: { name: string; label?: string; [k: string]: unknown }) =>
      api(svc(iid, `${prefix(kind)}/command`), { body: { name, ...Object.fromEntries(Object.entries(body).filter(([k]) => k !== 'label')) } }),
    onSuccess: (_d, v) => toast.ok(v.label ?? `${v.name} started`),
    onError: (e) => toast.err(errorText(e)),
  });
}

const MEDIA_PATH: Record<ArrKind, { one: string; item: string; list: string; children: string }> = {
  sonarr: { one: 'series', item: 'series', list: 'series', children: 'episodes' },
  radarr: { one: 'movie', item: 'movie', list: 'movies', children: 'movie' },
  lidarr: { one: 'artist', item: 'artist', list: 'artists', children: 'albums' },
  readarr: { one: 'author', item: 'author', list: 'authors', children: 'books' },
};

type LibraryItem = Series | Movie | Artist | Author;

/** PUT a full Series/Movie/Artist/Author object with optimistic cache update. */
export function useUpdateMedia(iid: string, kind: ArrKind) {
  const qc = useQueryClient();
  const m = MEDIA_PATH[kind];
  const listKey = [iid, m.list];
  return useMutation({
    mutationFn: (item: LibraryItem) =>
      api<LibraryItem>(svc(iid, `${prefix(kind)}/${m.one}/${item.id}`), { method: 'PUT', body: item as unknown as Record<string, unknown> }),
    onMutate: async (item) => {
      const key = [iid, m.item, item.id];
      const prev = qc.getQueryData(key);
      qc.setQueryData(key, item);
      qc.setQueryData<LibraryItem[]>(listKey, (old) => old?.map((x) => (x.id === item.id ? item : x)));
      return { prev, key };
    },
    onError: (e, _v, ctx) => {
      if (ctx) qc.setQueryData(ctx.key, ctx.prev);
      toast.err(errorText(e));
    },
    onSettled: (_d, _e, item) => {
      qc.invalidateQueries({ queryKey: [iid, m.children, item.id] });
      qc.invalidateQueries({ queryKey: listKey });
    },
  });
}

export function useEpisodeMonitor(iid: string, seriesId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { episodeIds: number[]; monitored: boolean }) => api(svc(iid, '/api/v3/episode/monitor'), { method: 'PUT', body: v }),
    onMutate: (v) => {
      qc.setQueryData<Episode[]>([iid, 'episodes', seriesId], (old) => old?.map((e) => (v.episodeIds.includes(e.id) ? { ...e, monitored: v.monitored } : e)));
    },
    onError: (e) => {
      toast.err(errorText(e));
      qc.invalidateQueries({ queryKey: [iid, 'episodes', seriesId] });
    },
  });
}

export function useAlbumMonitor(iid: string, artistId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { albumIds: number[]; monitored: boolean }) => api(svc(iid, '/api/v1/album/monitor'), { method: 'PUT', body: v }),
    onMutate: (v) => {
      qc.setQueryData<Album[]>([iid, 'albums', artistId], (old) => old?.map((a) => (v.albumIds.includes(a.id) ? { ...a, monitored: v.monitored } : a)));
    },
    onError: (e) => {
      toast.err(errorText(e));
      qc.invalidateQueries({ queryKey: [iid, 'albums', artistId] });
    },
  });
}

export function useBookMonitor(iid: string, authorId: number) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { bookIds: number[]; monitored: boolean }) => api(svc(iid, '/api/v1/book/monitor'), { method: 'PUT', body: v }),
    onMutate: (v) => {
      qc.setQueryData<Book[]>([iid, 'books', authorId], (old) => old?.map((b) => (v.bookIds.includes(b.id) ? { ...b, monitored: v.monitored } : b)));
    },
    onError: (e) => {
      toast.err(errorText(e));
      qc.invalidateQueries({ queryKey: [iid, 'books', authorId] });
    },
  });
}

export function useGrab(iid: string, kind: ArrKind = 'sonarr') {
  return useMutation({
    mutationFn: (r: Release) => api(svc(iid, `${prefix(kind)}/release`), { body: { guid: r.guid, indexerId: r.indexerId } }),
    onSuccess: () => toast.ok('Sent to download client'),
    onError: (e) => toast.err(errorText(e)),
  });
}

export function hasFile(e: Episode) {
  return e.hasFile || Boolean(e.episodeFileId);
}

export function isAired(e: Episode) {
  return Boolean(e.airDateUtc) && new Date(e.airDateUtc!).getTime() < Date.now();
}

/** Library title for any *arr item (series, movie, artist, author). */
export const itemTitle = (x: { title?: string; artistName?: string; authorName?: string }) => x.title ?? x.artistName ?? x.authorName ?? '';
