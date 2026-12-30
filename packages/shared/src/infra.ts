// Phase 5 shared types for: infra (Jackett, Autobrr, Pi-hole/AdGuard, Uptime Kuma, Glances, Portainer, TrueNAS).
// Everything here is already normalised by the gateway: no credentials, no container env.

/** Common fields of every per-instance summary. */
export interface InfraBase {
  instanceId: string;
  name: string;
  reachable: boolean;
  /** Plain-language error when the service could not be read. */
  error?: string;
  hint?: string;
  version?: string;
}

// ---------------------------------------------------------------- Jackett

export interface JackettIndexer {
  id: string;
  name: string;
  /** public | private | semi-private */
  privacy?: string;
  language?: string;
  siteLink?: string;
  lastError?: string;
}

export interface JackettResult {
  /** Opaque reference used by POST /api/infra/jackett/:id/grab (the Jackett download link carries its API key, so it stays in the gateway). */
  ref: string;
  title: string;
  size: number;
  seeders?: number;
  peers?: number;
  grabs?: number;
  tracker: string;
  trackerId?: string;
  /** Magnet link when the indexer provides one. */
  magnetUri?: string;
  /** Whether a .torrent download link exists (kept in the gateway). */
  hasLink: boolean;
  publishDate?: string;
  category?: string;
  /** Indexer page for the release (Details/Comments), if any. */
  infoUrl?: string;
}

export interface JackettSearch {
  results: JackettResult[];
  /** Per-indexer outcome of this search. */
  indexers: Array<{ id: string; name: string; results: number; error?: string }>;
}

// ---------------------------------------------------------------- Autobrr

export interface AutobrrFilter {
  id: number;
  name: string;
  enabled: boolean;
  priority?: number;
  indexers: string[];
  actions?: number;
  updatedAt?: string;
}

export type AutobrrReleaseStatus = 'approved' | 'rejected' | 'pending' | 'error' | 'unknown';

export interface AutobrrRelease {
  id: number;
  title: string;
  indexer?: string;
  filter?: string;
  protocol?: string;
  size?: number;
  timestamp?: string;
  status: AutobrrReleaseStatus;
  /** Filter rejections or action errors, as reported by Autobrr. */
  reasons: string[];
  /** Where it was sent (download client / action names). */
  actions: Array<{ name: string; client?: string; status: AutobrrReleaseStatus }>;
}

export interface AutobrrChannel {
  name: string;
  enabled: boolean;
  monitoring: boolean;
  lastAnnounce?: string;
}

export interface AutobrrNetwork {
  id: number;
  name: string;
  server: string;
  enabled: boolean;
  connected: boolean;
  healthy: boolean;
  connectedSince?: string;
  nick?: string;
  errors: string[];
  channels: AutobrrChannel[];
}

export interface AutobrrSummary extends InfraBase {
  filters: AutobrrFilter[];
  releases: AutobrrRelease[];
  networks: AutobrrNetwork[];
}

// ---------------------------------------------------------------- DNS blocking (Pi-hole v6, AdGuard Home)

export interface DnsSummary extends InfraBase {
  type: 'pihole' | 'adguard';
  /** true = blocking on, false = off, undefined = unknown. */
  blocking?: boolean;
  /** When blocking is off with a timer: when it turns back on (ms epoch). */
  resumesAt?: number;
  queries?: number;
  blocked?: number;
  /** 0–100 */
  blockedPercent?: number;
  /** Pi-hole: domains on the blocklists. */
  listSize?: number;
  clients?: number;
}

// ---------------------------------------------------------------- Uptime Kuma

/** Kuma's monitor_status: 1 up, 0 down, 2 pending, 3 maintenance. */
export type KumaStatus = 'up' | 'down' | 'pending' | 'maintenance' | 'unknown';

export interface KumaMonitor {
  key: string;
  name: string;
  type?: string;
  url?: string;
  status: KumaStatus;
  responseMs?: number;
  certDaysRemaining?: number;
  certValid?: boolean;
}

export interface KumaSummary extends InfraBase {
  monitors: KumaMonitor[];
}

// ---------------------------------------------------------------- Glances

export interface GlancesHost extends InfraBase {
  hostname?: string;
  os?: string;
  cpuName?: string;
  /** 0–100 */
  cpuPercent?: number;
  cores?: number;
  memTotal?: number;
  memUsed?: number;
  /** 0–100 */
  memPercent?: number;
  load?: [number, number, number];
  uptime?: string;
  filesystems: Array<{ mount: string; device?: string; fsType?: string; size: number; used: number; percent: number }>;
  temps: Array<{ label: string; value: number; warning?: number; critical?: number }>;
  /** Which REST API answered: 4 or 3. */
  api?: number;
}

// ---------------------------------------------------------------- Portainer

export interface PortainerContainer {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  health?: 'healthy' | 'unhealthy' | 'starting';
  stack?: string;
  created?: number;
  protected: boolean;
}

export interface PortainerEndpoint {
  id: number;
  name: string;
  /** Portainer endpoint status: 1 up, 2 down. */
  up: boolean;
  docker: boolean;
  running?: number;
  stopped?: number;
  containers: PortainerContainer[];
  error?: string;
}

export interface PortainerStack {
  id: number;
  name: string;
  endpointId: number;
  active: boolean;
  type: 'swarm' | 'compose' | 'kubernetes' | 'unknown';
  updatedAt?: number;
}

export interface PortainerSummary extends InfraBase {
  endpoints: PortainerEndpoint[];
  stacks: PortainerStack[];
  protectedNames: string[];
}

export type PortainerAction = 'start' | 'stop' | 'restart';

// ---------------------------------------------------------------- TrueNAS

export interface TruenasPool {
  name: string;
  status: string;
  healthy: boolean;
  size?: number;
  allocated?: number;
  free?: number;
  lastScrub?: string;
}

export interface TruenasAlert {
  id: string;
  level: string;
  severity: 'err' | 'warn' | 'info';
  text: string;
  at?: number;
}

export interface TruenasSummary extends InfraBase {
  hostname?: string;
  model?: string;
  uptimeSeconds?: number;
  memory?: number;
  pools: TruenasPool[];
  alerts: TruenasAlert[];
  diskTemps: Array<{ disk: string; celsius: number }>;
}
