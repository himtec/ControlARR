import type { ArrImage, HealthItem, DiskSpace } from './arr';

export type VpnState = 'running' | 'stopped' | 'unknown';

export interface CouplingCheck {
  qbitInstanceId: string;
  qbitName: string;
  qbitReachable: boolean;
  qbitIp?: string;
  /** From the ControlARR agent: qBittorrent's network is pinned to the *current* gluetun container. */
  networkAttached?: boolean;
  /** true = same IP, false = mismatch (possible leak), null = qBittorrent didn't report an IP. */
  match: boolean | null;
}

export interface VpnSummary {
  instanceId: string;
  name: string;
  reachable: boolean;
  error?: string;
  state: VpnState;
  publicIp?: string;
  country?: string;
  region?: string;
  city?: string;
  organization?: string;
  timezone?: string;
  /** null = port forwarding not active / not supported by the provider. */
  forwardedPort: number | null;
  coupling?: CouplingCheck;
  checkedAt: number;
}

export interface DownloadSummary {
  instanceId: string;
  name: string;
  reachable: boolean;
  error?: string;
  dlSpeed: number;
  upSpeed: number;
  dlLimit: number;
  upLimit: number;
  altSpeed: boolean;
  connection?: string;
  counts: { total: number; downloading: number; seeding: number; paused: number; errored: number; stalled: number };
  /** [timestampMs, dlBytesPerSec, upBytesPerSec] */
  history: Array<[number, number, number]>;
}

export interface UpcomingItem {
  instanceId: string;
  kind: 'episode' | 'movie' | 'album' | 'book';
  /** Series id (episodes) or movie id. */
  mediaId: number;
  episodeId?: number;
  title: string;
  subtitle: string;
  date: string;
  hasFile: boolean;
  images: ArrImage[];
}

export interface RecentItem {
  instanceId: string;
  kind: 'episode' | 'movie' | 'album' | 'book';
  mediaId: number;
  title: string;
  subtitle: string;
  date: string;
  quality?: string;
  images: ArrImage[];
}

export interface HealthSummary {
  instanceId: string;
  name: string;
  type: string;
  reachable: boolean;
  error?: string;
  version?: string;
  issues: HealthItem[];
  disks: DiskSpace[];
  queueCount?: number;
}

export interface Overview {
  generatedAt: number;
  vpn: VpnSummary[];
  downloads: DownloadSummary[];
  upcoming: UpcomingItem[];
  recent: RecentItem[];
  health: HealthSummary[];
}

export interface QbitState {
  summary: DownloadSummary;
  torrents: import('./qbit').Torrent[];
}

export interface MediaSession {
  instanceId: string;
  server: 'plex' | 'jellyfin' | 'audiobookshelf';
  serverName: string;
  id: string;
  user: string;
  title: string;
  subtitle?: string;
  kind: 'movie' | 'episode' | 'track' | 'book' | 'other';
  progress: number;
  state: 'playing' | 'paused' | 'buffering';
  device: string;
  product?: string;
  decision: 'direct' | 'copy' | 'transcode';
  transcodeReason?: string;
  bandwidthKbps?: number;
  quality?: string;
  /** Gateway proxy path for the artwork. */
  image?: string;
  /** Plex needs Session.id to terminate; Jellyfin uses the session Id. */
  stopId?: string;
}

export interface RecentlyAdded {
  instanceId: string;
  server: 'plex' | 'jellyfin' | 'audiobookshelf';
  id: string;
  title: string;
  subtitle?: string;
  addedAt: string;
  image?: string;
}

export interface MediaLibrary {
  instanceId: string;
  id: string;
  title: string;
  type: string;
}

export interface MediaServerSummary {
  instanceId: string;
  name: string;
  server: 'plex' | 'jellyfin' | 'audiobookshelf';
  reachable: boolean;
  error?: string;
  version?: string;
  sessions: MediaSession[];
  recent: RecentlyAdded[];
  libraries: MediaLibrary[];
}

export interface AgentContainer {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  health?: 'healthy' | 'unhealthy' | 'starting' | 'none';
  startedAt?: string;
  restartCount?: number;
  networkMode?: string;
  protected: boolean;
  canRestart: boolean;
  /** Only for autoheal: its AUTOHEAL_* settings (no other env is ever returned). */
  autoheal?: Record<string, string>;
  /** The container's "autoheal" label; null when unset, absent from agents older than 0.5.1. */
  autohealLabel?: string | null;
}

export interface AgentCoupling {
  gluetun?: { id: string; health?: string; state: string };
  qbittorrent?: { state: string; networkMode?: string };
  attached: boolean | null;
}

export interface RecreateResult {
  ok: boolean;
  attached: boolean | null;
  gluetunIp?: string;
  qbitIp?: string;
  log: string[];
}
