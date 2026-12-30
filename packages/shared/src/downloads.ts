// Phase 5 shared types for: downloads (every download client, normalised).
import type { InstanceType } from './instances';

export const DOWNLOADER_TYPES = ['qbittorrent', 'sabnzbd', 'nzbget', 'transmission', 'deluge'] as const;
export type DownloaderType = (typeof DOWNLOADER_TYPES)[number];
export const isDownloader = (t: InstanceType): t is DownloaderType => (DOWNLOADER_TYPES as readonly string[]).includes(t);

export type DlProtocol = 'usenet' | 'torrent';
export const protocolOf = (t: DownloaderType): DlProtocol => (t === 'sabnzbd' || t === 'nzbget' ? 'usenet' : 'torrent');

/**
 * Normalised item state. `processing` = Usenet post-processing (verify / repair / unpack / move / script).
 */
export type DlState = 'downloading' | 'seeding' | 'paused' | 'queued' | 'checking' | 'stalled' | 'processing' | 'completed' | 'error' | 'unknown';

/** 'top' / 'bottom' move an item in the client's queue (Deluge, Transmission). */
export type DlPriority = 'force' | 'high' | 'normal' | 'low' | 'top' | 'bottom';

export interface DlItem {
  /** Id used for actions: SABnzbd nzo_id, NZBGet NZBID, torrent hash (lower case). */
  id: string;
  /** Other ids the *arr apps may use as downloadId (e.g. NZBGet "drone" parameter). Lower case. */
  altIds?: string[];
  name: string;
  state: DlState;
  /** The client's own wording, e.g. "Repairing", "Seeding", "QUEUED". */
  stateLabel: string;
  /** 0..1 */
  progress: number;
  size: number;
  left: number;
  dlSpeed: number;
  upSpeed: number;
  /** Seconds; -1 = unknown. */
  eta: number;
  category?: string;
  priority?: DlPriority;
  ratio?: number;
  seeds?: number;
  peers?: number;
  /** ms epoch */
  addedAt?: number;
  /** Error or warning text from the client (tracker error, failed repair…). */
  error?: string;
  /** Usenet: article health 0..1 (NZBGet). */
  health?: number;
  /** Post-processing stage text, e.g. "Unpacking 40%". */
  stage?: string;
}

export interface DlHistoryItem {
  id: string;
  name: string;
  status: 'completed' | 'failed' | 'processing' | 'deleted';
  /** Plain reason for a failure (SABnzbd fail_message / NZBGet status). */
  reason?: string;
  size: number;
  category?: string;
  /** ms epoch */
  completedAt?: number;
  path?: string;
}

export interface DlCounts {
  total: number;
  downloading: number;
  seeding: number;
  paused: number;
  queued: number;
  processing: number;
  errored: number;
  stalled: number;
}

export interface DlCapabilities {
  /** Alternative ("turtle") speed limits. */
  altSpeed: boolean;
  /** A single global download limit. */
  speedLimit: boolean;
  priorities: DlPriority[];
  /** Upload a file: .nzb (Usenet) or .torrent. */
  addFile: boolean;
  /** Add by URL / magnet. */
  addUrl: boolean;
  history: boolean;
  recheck: boolean;
  reannounce: boolean;
  /** Pause the whole client for N minutes. */
  pauseFor: boolean;
  categories: boolean;
}

export interface DlClientSummary {
  instanceId: string;
  type: DownloaderType;
  name: string;
  protocol: DlProtocol;
  reachable: boolean;
  error?: string;
  hint?: string;
  version?: string;
  dlSpeed: number;
  upSpeed: number;
  /** bytes/s; 0 = unlimited */
  dlLimit: number;
  /** bytes/s; 0 = unlimited (torrent clients) */
  upLimit: number;
  altSpeed: boolean;
  /** The whole client is paused (Usenet clients). */
  paused: boolean;
  /** SABnzbd/NZBGet: when a timed pause ends (ms epoch). */
  pausedUntil?: number;
  counts: DlCounts;
  /** Bytes left to download across the queue. */
  left: number;
  /** Free space on the download disk, when the client reports it. */
  diskFree?: number;
  /** Client warnings (SABnzbd warnings, NZBGet disk/health). */
  warnings: string[];
  /** Usenet: bytes downloaded per period (SABnzbd server_stats). */
  stats?: { day?: number; week?: number; month?: number; total?: number };
  /** [timestampMs, dlBytesPerSec, upBytesPerSec] */
  history: Array<[number, number, number]>;
  capabilities: DlCapabilities;
}

export interface DlClientState {
  summary: DlClientSummary;
  items: DlItem[];
  /** Usenet: recent failed downloads (verify / repair / unpack), to explain stuck *arr queue items. */
  recentFailed?: DlHistoryItem[];
}

export type DlItemAction = 'pause' | 'resume' | 'delete' | 'priority' | 'recheck' | 'reannounce' | 'retry' | 'deleteHistory';

export interface DlActionInput {
  action: DlItemAction;
  ids: string[];
  deleteFiles?: boolean;
  priority?: DlPriority;
}

export type DlGlobalAction = 'pause' | 'resume' | 'pauseFor' | 'alt' | 'limit';

export interface DlGlobalInput {
  action: DlGlobalAction;
  /** pauseFor: minutes */
  minutes?: number;
  /** alt: on/off */
  on?: boolean;
  /** limit: bytes/s, 0 = unlimited */
  dlLimit?: number;
}

export interface DlAddInput {
  url?: string;
  /** base64 file content (.nzb or .torrent) */
  file?: { name: string; data: string };
  category?: string;
  paused?: boolean;
}

// ------------------------------------------------------------------ qBittorrent RSS

export interface RssArticle {
  id: string;
  title: string;
  date?: string;
  link?: string;
  torrentURL?: string;
  isRead: boolean;
}

export interface RssFeed {
  /** Full item path, e.g. "TV/Show feed" (used by refreshItem). */
  path: string;
  name: string;
  url: string;
  uid?: string;
  lastBuildDate?: string;
  isLoading: boolean;
  hasError: boolean;
  articles: RssArticle[];
  unread: number;
}

export interface RssRule {
  name: string;
  enabled: boolean;
  mustContain: string;
  mustNotContain: string;
  useRegex: boolean;
  episodeFilter: string;
  affectedFeeds: string[];
  category: string;
  lastMatch: string;
  /** The rule definition as qBittorrent returned it (sent back on enable/disable). */
  raw: Record<string, unknown>;
}

export interface RssState {
  feeds: RssFeed[];
  rules: RssRule[];
}
