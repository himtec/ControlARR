// Phase 5 shared types for: requests (Overseerr/Jellyseerr), subtitles (Bazarr), stats (Tautulli).
// Readarr types live in ./arr.ts next to Lidarr's.
import type { MediaSession } from './overview';

// ---------------------------------------------------------------- Overseerr / Jellyseerr

/** Request state (Overseerr MediaRequestStatus 1–5). */
export type RequestState = 'pending' | 'approved' | 'declined' | 'failed' | 'completed' | 'unknown';

/** Availability of the media itself (Overseerr MediaStatus 1–6). */
export type MediaAvailability = 'unknown' | 'pending' | 'processing' | 'partial' | 'available' | 'deleted';

export type SeerrMediaType = 'movie' | 'tv';

export interface SeerrRequest {
  instanceId: string;
  id: number;
  type: SeerrMediaType;
  tmdbId?: number;
  title: string;
  year?: number;
  /** Absolute TMDB image URL (loaded by the browser, not through the gateway). */
  poster?: string;
  overview?: string;
  status: RequestState;
  media: MediaAvailability;
  requestedBy: string;
  createdAt?: string;
  /** Requested season numbers (TV only). */
  seasons?: number[];
  is4k: boolean;
  modifiedBy?: string;
}

export interface SeerrRequestPage {
  results: SeerrRequest[];
  page: number;
  pages: number;
  total: number;
}

export type SeerrFilter = 'all' | 'pending' | 'approved' | 'processing' | 'available' | 'unavailable' | 'failed';

export interface SeerrCounts {
  total: number;
  movie: number;
  tv: number;
  pending: number;
  approved: number;
  declined: number;
  processing: number;
  available: number;
}

export interface SeerrMediaItem {
  type: SeerrMediaType;
  tmdbId: number;
  title: string;
  year?: number;
  poster?: string;
  overview?: string;
  availability: MediaAvailability;
  /** True when a request already exists (pending/approved) even if not yet processing. */
  requested: boolean;
  voteAverage?: number;
}

export type DiscoverKind = 'trending' | 'movies' | 'tv' | 'upcoming' | 'upcoming-tv' | 'search';

export interface SeerrDiscoverPage {
  results: SeerrMediaItem[];
  page: number;
  pages: number;
}

/** Pending-request counts for every Overseerr/Jellyseerr instance (Home widget, chips). */
export interface SeerrSummary {
  instanceId: string;
  name: string;
  reachable: boolean;
  error?: string;
  pending: number;
  pushEnabled: boolean;
}

// ---------------------------------------------------------------- Bazarr

export interface SubtitleLang {
  code2: string;
  name: string;
  forced: boolean;
  hi: boolean;
}

export interface BazarrWantedItem {
  kind: 'episode' | 'movie';
  /** Sonarr series id (episodes) — Bazarr uses the Sonarr ids. */
  seriesId?: number;
  /** Sonarr episode id (episodes). */
  episodeId?: number;
  /** Radarr movie id (movies). */
  radarrId?: number;
  title: string;
  /** "S01E05 · Episode title" for episodes. */
  subtitle?: string;
  missing: SubtitleLang[];
  sceneName?: string;
}

export interface BazarrWantedPage {
  total: number;
  items: BazarrWantedItem[];
}

export interface BazarrHistoryItem {
  kind: 'episode' | 'movie';
  title: string;
  subtitle?: string;
  date?: string;
  action: string;
  description?: string;
  language?: string;
  provider?: string;
  score?: string;
}

export interface BazarrProvider {
  name: string;
  status: string;
  retry?: string;
}

export interface BazarrStatus {
  version?: string;
  wantedEpisodes?: number;
  wantedMovies?: number;
  throttledProviders: number;
  providers: BazarrProvider[];
  health: Array<{ object: string; issue: string }>;
}

// ---------------------------------------------------------------- Tautulli

export interface TautulliStatRow {
  title: string;
  subtitle?: string;
  /** Plays, users or concurrent streams, depending on the stat. */
  count?: number;
  /** Total watch time in seconds, where provided. */
  duration?: number;
  image?: string;
}

export interface TautulliStat {
  id: string;
  title: string;
  /** Unit for `count`: plays, users or streams. */
  unit: 'plays' | 'users' | 'streams';
  rows: TautulliStatRow[];
}

export interface TautulliHistoryItem {
  id: string;
  date: string;
  user: string;
  title: string;
  subtitle?: string;
  player?: string;
  decision: MediaSession['decision'];
  /** Seconds watched. */
  duration?: number;
  /** 0–100. */
  percent?: number;
  watched: boolean;
  image?: string;
}

export interface TautulliActivity {
  streams: number;
  directPlay: number;
  directStream: number;
  transcode: number;
  /** kbps */
  bandwidth?: number;
  lanBandwidth?: number;
  wanBandwidth?: number;
  sessions: MediaSession[];
}

export interface TautulliSummary {
  instanceId: string;
  name: string;
  reachable: boolean;
  error?: string;
  /** Whether Tautulli can reach its Plex server. */
  plexConnected?: boolean;
  activity?: TautulliActivity;
  stats: TautulliStat[];
}
