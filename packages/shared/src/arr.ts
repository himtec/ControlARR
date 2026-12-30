// Subsets of the Sonarr v4 / Radarr v5 API (api/v3) models that ControlARR uses.

export interface ArrImage {
  coverType: 'poster' | 'fanart' | 'banner' | 'screenshot' | 'headshot' | 'clearlogo' | string;
  url?: string;
  remoteUrl?: string;
}

export interface SeasonStatistics {
  episodeFileCount: number;
  episodeCount: number;
  totalEpisodeCount: number;
  sizeOnDisk: number;
  percentOfEpisodes: number;
  nextAiring?: string;
  previousAiring?: string;
}

export interface Season {
  seasonNumber: number;
  monitored: boolean;
  statistics?: SeasonStatistics;
}

export interface Series {
  id: number;
  title: string;
  sortTitle?: string;
  year: number;
  status: 'continuing' | 'ended' | 'upcoming' | 'deleted' | string;
  overview?: string;
  network?: string;
  runtime?: number;
  certification?: string;
  images: ArrImage[];
  seasons: Season[];
  monitored: boolean;
  qualityProfileId: number;
  path?: string;
  rootFolderPath?: string;
  genres?: string[];
  ratings?: { value: number; votes?: number };
  statistics?: SeasonStatistics & { seasonCount: number };
  added?: string;
  nextAiring?: string;
  previousAiring?: string;
  seriesType?: 'standard' | 'daily' | 'anime';
  seasonFolder?: boolean;
  tags?: number[];
  tvdbId?: number;
  imdbId?: string;
  remotePoster?: string;
}

export interface MediaInfo {
  videoCodec?: string;
  audioCodec?: string;
  audioChannels?: number;
  resolution?: string;
  audioLanguages?: string;
  subtitles?: string;
  videoDynamicRangeType?: string;
  runTime?: string;
}

export interface QualityWrapper {
  quality: { id?: number; name: string; resolution?: number; source?: string };
}

export interface EpisodeFile {
  id: number;
  relativePath?: string;
  path?: string;
  size: number;
  quality: QualityWrapper;
  mediaInfo?: MediaInfo;
  dateAdded?: string;
}

export interface Episode {
  id: number;
  seriesId: number;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  airDate?: string;
  airDateUtc?: string;
  overview?: string;
  hasFile: boolean;
  monitored: boolean;
  episodeFileId?: number;
  series?: Series;
  episodeFile?: EpisodeFile;
}

export interface MovieFile extends EpisodeFile {}

export interface Movie {
  id: number;
  title: string;
  sortTitle?: string;
  year: number;
  overview?: string;
  studio?: string;
  runtime?: number;
  certification?: string;
  images: ArrImage[];
  monitored: boolean;
  hasFile: boolean;
  isAvailable?: boolean;
  status: 'tba' | 'announced' | 'inCinemas' | 'released' | 'deleted' | string;
  qualityProfileId: number;
  path?: string;
  rootFolderPath?: string;
  sizeOnDisk?: number;
  genres?: string[];
  ratings?: { imdb?: { value: number }; tmdb?: { value: number } };
  movieFile?: MovieFile;
  added?: string;
  inCinemas?: string;
  digitalRelease?: string;
  physicalRelease?: string;
  tmdbId?: number;
  imdbId?: string;
  minimumAvailability?: 'announced' | 'inCinemas' | 'released';
  remotePoster?: string;
  tags?: number[];
}

export interface Release {
  guid: string;
  title: string;
  quality: QualityWrapper;
  size: number;
  age?: number;
  ageHours?: number;
  indexer: string;
  indexerId: number;
  protocol: 'usenet' | 'torrent' | string;
  seeders?: number;
  leechers?: number;
  approved?: boolean;
  rejected?: boolean;
  /** Sonarr v4 sends strings; older versions send objects with `reason`. */
  rejections?: Array<string | { reason: string }>;
  customFormatScore?: number;
  languages?: Array<{ name: string }>;
  infoUrl?: string;
  downloadAllowed?: boolean;
}

export interface StatusMessage {
  title: string;
  messages: string[];
}

export interface QueueItem {
  id: number;
  seriesId?: number;
  episodeId?: number;
  movieId?: number;
  title: string;
  status: string;
  trackedDownloadStatus?: 'ok' | 'warning' | 'error' | string;
  trackedDownloadState?: string;
  statusMessages?: StatusMessage[];
  errorMessage?: string;
  size: number;
  sizeleft: number;
  timeleft?: string;
  estimatedCompletionTime?: string;
  downloadClient?: string;
  downloadId?: string;
  protocol?: string;
  quality?: QualityWrapper;
  artistId?: number;
  albumId?: number;
  artist?: Artist;
  album?: Album;
  episode?: Episode;
  series?: Series;
  movie?: Movie;
}

export type HistoryEventType =
  | 'grabbed'
  | 'downloadFolderImported'
  | 'downloadFailed'
  | 'episodeFileDeleted'
  | 'episodeFileRenamed'
  | 'movieFileDeleted'
  | 'movieFileRenamed'
  | 'downloadIgnored'
  | string;

export interface HistoryRecord {
  id: number;
  eventType: HistoryEventType;
  date: string;
  sourceTitle: string;
  quality?: QualityWrapper;
  seriesId?: number;
  episodeId?: number;
  movieId?: number;
  series?: Series;
  episode?: Episode;
  movie?: Movie;
  artistId?: number;
  albumId?: number;
  artist?: Artist;
  album?: Album;
  data?: Record<string, string>;
}

export interface Paged<T> {
  page: number;
  pageSize: number;
  totalRecords: number;
  records: T[];
}

export interface QualityProfile {
  id: number;
  name: string;
}

export interface RootFolder {
  id: number;
  path: string;
  freeSpace?: number;
  accessible?: boolean;
}

export interface HealthItem {
  source: string;
  type: 'ok' | 'notice' | 'warning' | 'error';
  message: string;
  wikiUrl?: string;
}

export interface DiskSpace {
  path: string;
  label?: string;
  freeSpace: number;
  totalSpace: number;
}

export interface SystemStatus {
  appName?: string;
  version: string;
}

export function rejectionText(r: string | { reason: string }): string {
  return typeof r === 'string' ? r : r.reason;
}

// ---------------------------------------------------------------- Lidarr (api/v1)

export interface ArtistStatistics {
  albumCount?: number;
  trackFileCount: number;
  trackCount: number;
  totalTrackCount: number;
  sizeOnDisk: number;
  percentOfTracks: number;
}

export interface Artist {
  id: number;
  artistName: string;
  sortName?: string;
  status: 'continuing' | 'ended' | string;
  overview?: string;
  artistType?: string;
  disambiguation?: string;
  images: ArrImage[];
  monitored: boolean;
  qualityProfileId: number;
  metadataProfileId: number;
  path?: string;
  rootFolderPath?: string;
  genres?: string[];
  ratings?: { value: number };
  statistics?: ArtistStatistics;
  added?: string;
  foreignArtistId?: string;
  nextAlbum?: Album;
  lastAlbum?: Album;
  remotePoster?: string;
}

export interface Album {
  id: number;
  title: string;
  artistId: number;
  artist?: Artist;
  releaseDate?: string;
  albumType?: string;
  monitored: boolean;
  images: ArrImage[];
  statistics?: { trackFileCount: number; trackCount: number; totalTrackCount: number; sizeOnDisk: number; percentOfTracks: number };
  foreignAlbumId?: string;
  genres?: string[];
  duration?: number;
  overview?: string;
}

// ---------------------------------------------------------------- Prowlarr (api/v1)

export interface ProwlarrIndexer {
  id: number;
  name: string;
  enable: boolean;
  protocol: 'torrent' | 'usenet' | string;
  privacy?: 'public' | 'private' | 'semiPrivate' | string;
  priority?: number;
  tags?: number[];
  implementation?: string;
  definitionName?: string;
  added?: string;
  fields?: Array<{ name: string; value?: unknown }>;
  [k: string]: unknown;
}

export interface IndexerStatus {
  indexerId: number;
  disabledTill?: string;
  mostRecentFailure?: string;
  initialFailure?: string;
}

export interface IndexerStat {
  indexerId: number;
  indexerName: string;
  averageResponseTime: number;
  numberOfQueries: number;
  numberOfGrabs: number;
  numberOfFailedQueries: number;
  numberOfFailedGrabs: number;
  numberOfRssQueries?: number;
  numberOfAuthQueries?: number;
}

export interface SearchResult {
  guid: string;
  title: string;
  size: number;
  publishDate?: string;
  age?: number;
  ageHours?: number;
  indexer: string;
  indexerId: number;
  protocol: 'torrent' | 'usenet' | string;
  seeders?: number;
  leechers?: number;
  grabs?: number;
  categories?: Array<{ id: number; name: string }>;
  downloadUrl?: string;
  magnetUrl?: string;
  infoUrl?: string;
}

export interface ProwlarrHistory {
  id: number;
  indexerId: number;
  eventType: 'indexerQuery' | 'releaseGrabbed' | 'indexerRss' | 'indexerAuth' | 'indexerInfo' | string;
  successful: boolean;
  date: string;
  data?: Record<string, string>;
}

// ---------------------------------------------------------------- Readarr (api/v1, mirrors Lidarr)
// Readarr upstream is retired; field names follow the last v0.4 API and are read defensively.

export interface AuthorStatistics {
  bookFileCount: number;
  bookCount: number;
  availableBookCount?: number;
  totalBookCount: number;
  sizeOnDisk: number;
  percentOfBooks?: number;
}

export interface Author {
  id: number;
  authorName: string;
  sortName?: string;
  status: 'continuing' | 'ended' | string;
  overview?: string;
  disambiguation?: string;
  images: ArrImage[];
  monitored: boolean;
  qualityProfileId: number;
  metadataProfileId: number;
  path?: string;
  rootFolderPath?: string;
  genres?: string[];
  ratings?: { value: number; votes?: number };
  statistics?: AuthorStatistics;
  added?: string;
  foreignAuthorId?: string;
  nextBook?: Book;
  lastBook?: Book;
  remotePoster?: string;
}

export interface Book {
  id: number;
  title: string;
  authorId: number;
  author?: Author;
  releaseDate?: string;
  monitored: boolean;
  images: ArrImage[];
  statistics?: { bookFileCount: number; bookCount: number; totalBookCount: number; sizeOnDisk: number; percentOfBooks?: number };
  foreignBookId?: string;
  seriesTitle?: string;
  pageCount?: number;
  genres?: string[];
  overview?: string;
  ratings?: { value: number; votes?: number };
  grabbed?: boolean;
}
