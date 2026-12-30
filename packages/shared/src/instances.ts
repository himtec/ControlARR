export const INSTANCE_TYPES = [
  'sonarr',
  'radarr',
  'lidarr',
  'prowlarr',
  'qbittorrent',
  'gluetun',
  'plex',
  'jellyfin',
  'audiobookshelf',
  'tdarr',
  'immich',
  'proxmox',
  'cloudflare',
  'agent',
  // Phase 5
  'sabnzbd',
  'nzbget',
  'transmission',
  'deluge',
  'overseerr',
  'jellyseerr',
  'bazarr',
  'tautulli',
  'readarr',
  'jackett',
  'autobrr',
  'pihole',
  'adguard',
  'uptimekuma',
  'glances',
  'portainer',
  'truenas',
] as const;
export type InstanceType = (typeof INSTANCE_TYPES)[number];

export interface InstanceMeta {
  label: string;
  defaultPort: number;
  /** Which credential fields the form shows. */
  fields: Array<'apiKey' | 'username' | 'password'>;
  apiKeyRequired: boolean;
  help: string;
}

export const INSTANCE_META: Record<InstanceType, InstanceMeta> = {
  sonarr: {
    label: 'Sonarr',
    defaultPort: 8989,
    fields: ['apiKey'],
    apiKeyRequired: true,
    help: 'Settings → General → Security → API Key',
  },
  radarr: {
    label: 'Radarr',
    defaultPort: 7878,
    fields: ['apiKey'],
    apiKeyRequired: true,
    help: 'Settings → General → Security → API Key',
  },
  qbittorrent: {
    label: 'qBittorrent',
    defaultPort: 8080,
    fields: ['username', 'password'],
    apiKeyRequired: false,
    help: 'Web UI username and password. Leave empty if auth is bypassed for the LAN subnet.',
  },
  lidarr: {
    label: 'Lidarr',
    defaultPort: 8686,
    fields: ['apiKey'],
    apiKeyRequired: true,
    help: 'Settings → General → Security → API Key',
  },
  prowlarr: {
    label: 'Prowlarr',
    defaultPort: 9696,
    fields: ['apiKey'],
    apiKeyRequired: true,
    help: 'Settings → General → Security → API Key',
  },
  plex: {
    label: 'Plex',
    defaultPort: 32400,
    fields: ['apiKey'],
    apiKeyRequired: true,
    help: 'Your X-Plex-Token (Plex Web → any item → Get Info → View XML → token in the URL).',
  },
  jellyfin: {
    label: 'Jellyfin',
    defaultPort: 8096,
    fields: ['apiKey'],
    apiKeyRequired: true,
    help: 'Dashboard → API Keys → +.',
  },
  audiobookshelf: {
    label: 'Audiobookshelf',
    defaultPort: 13378,
    fields: ['apiKey'],
    apiKeyRequired: true,
    help: 'Settings → API Keys → Add API key (Audiobookshelf 2.26+; legacy user tokens are deprecated). Older versions: Settings → Users → your user → API token.',
  },
  tdarr: {
    label: 'Tdarr',
    defaultPort: 8265,
    fields: ['apiKey'],
    apiKeyRequired: false,
    help: 'Only needed if Tdarr auth is enabled (Tools → API keys).',
  },
  immich: {
    label: 'Immich',
    defaultPort: 2283,
    fields: ['apiKey'],
    apiKeyRequired: true,
    help: 'Account settings → API keys. Use an admin user for server statistics.',
  },
  proxmox: {
    label: 'Proxmox VE',
    defaultPort: 8006,
    fields: ['apiKey'],
    apiKeyRequired: true,
    help: 'API token as USER@REALM!TOKENID=SECRET. Role PVEAuditor for read-only; add VM.PowerMgmt for start/stop.',
  },
  cloudflare: {
    label: 'Cloudflare (read-only)',
    defaultPort: 443,
    fields: ['apiKey'],
    apiKeyRequired: true,
    help: 'API token with Account → Cloudflare Tunnel: Read and Access: Apps and Policies: Read. URL: https://api.cloudflare.com/client/v4',
  },
  sabnzbd: { label: 'SABnzbd', defaultPort: 8080, fields: ['apiKey'], apiKeyRequired: true, help: 'Config → General → Security → API Key. (Often mapped to :8085 when qBittorrent uses 8080.)' },
  nzbget: { label: 'NZBGet', defaultPort: 6789, fields: ['username', 'password'], apiKeyRequired: false, help: 'Settings → Security → ControlUsername / ControlPassword.' },
  transmission: { label: 'Transmission', defaultPort: 9091, fields: ['username', 'password'], apiKeyRequired: false, help: 'RPC username and password (leave empty if RPC auth is off).' },
  deluge: { label: 'Deluge', defaultPort: 8112, fields: ['password'], apiKeyRequired: false, help: 'Deluge Web UI password.' },
  overseerr: { label: 'Overseerr', defaultPort: 5055, fields: ['apiKey'], apiKeyRequired: true, help: 'Settings → General → API Key.' },
  jellyseerr: { label: 'Jellyseerr', defaultPort: 5055, fields: ['apiKey'], apiKeyRequired: true, help: 'Settings → General → API Key.' },
  bazarr: { label: 'Bazarr', defaultPort: 6767, fields: ['apiKey'], apiKeyRequired: true, help: 'Settings → General → Security → API Key.' },
  tautulli: { label: 'Tautulli', defaultPort: 8181, fields: ['apiKey'], apiKeyRequired: true, help: 'Settings → Web Interface → API Key.' },
  readarr: { label: 'Readarr', defaultPort: 8787, fields: ['apiKey'], apiKeyRequired: true, help: 'Settings → General → Security → API Key. (Readarr upstream is retired; best-effort.)' },
  jackett: { label: 'Jackett', defaultPort: 9117, fields: ['apiKey'], apiKeyRequired: true, help: 'API Key shown at the top of the Jackett dashboard.' },
  autobrr: { label: 'Autobrr', defaultPort: 7474, fields: ['apiKey'], apiKeyRequired: true, help: 'Settings → API → Create API key.' },
  pihole: { label: 'Pi-hole', defaultPort: 80, fields: ['password'], apiKeyRequired: false, help: 'Pi-hole v6: an app password (Settings → Web interface / API → Configure app password).' },
  adguard: { label: 'AdGuard Home', defaultPort: 3000, fields: ['username', 'password'], apiKeyRequired: false, help: 'Your AdGuard Home login.' },
  uptimekuma: { label: 'Uptime Kuma', defaultPort: 3001, fields: ['apiKey'], apiKeyRequired: true, help: 'Settings → API Keys → Add (used for the /metrics endpoint).' },
  glances: { label: 'Glances', defaultPort: 61208, fields: ['username', 'password'], apiKeyRequired: false, help: 'Only if Glances runs with --password.' },
  portainer: { label: 'Portainer', defaultPort: 9443, fields: ['apiKey'], apiKeyRequired: true, help: 'My account → Access tokens → Add. HTTPS with a self-signed certificate by default.' },
  truenas: { label: 'TrueNAS', defaultPort: 443, fields: ['apiKey'], apiKeyRequired: true, help: 'Top-right user menu → API Keys → Add.' },
  agent: {
    label: 'ControlARR helper',
    defaultPort: 8456,
    fields: ['apiKey'],
    apiKeyRequired: true,
    help: 'Pair a helper from Settings → Container control instead of adding it here. A token is only typed by hand for a helper that was set up with a fixed token.',
  },
  gluetun: {
    label: 'Gluetun',
    defaultPort: 8000,
    fields: ['apiKey', 'username', 'password'],
    apiKeyRequired: false,
    help: 'Control server (port 8000). Use the API key from your Gluetun auth config role.',
  },
};

export interface InstanceOptions {
  /** For gluetun: the qBittorrent instance that runs inside its network. */
  linkedQbitId?: string;
  /** Accept a self-signed HTTPS certificate (Proxmox on :8006 uses one by default). */
  insecureTls?: boolean;
  /** Proxmox guests ControlARR must never start/stop/reboot (for example a guest that hosts something you never want interrupted). */
  protectedVmids?: number[];
  /** Cloudflare account ID. */
  accountId?: string;
  /** For the helper: it runs on this machine and is reached over its Unix socket, not the network. */
  local?: boolean;
}

/** Types that speak the Servarr API, and which version prefix they use. */
export const ARR_API: Partial<Record<InstanceType, string>> = {
  sonarr: '/api/v3',
  radarr: '/api/v3',
  lidarr: '/api/v1',
  prowlarr: '/api/v1',
  readarr: '/api/v1',
};
export const isArrType = (t: InstanceType) => t in ARR_API;
export const ARR_APP_NAME: Partial<Record<InstanceType, string>> = { sonarr: 'Sonarr', radarr: 'Radarr', lidarr: 'Lidarr', prowlarr: 'Prowlarr', readarr: 'Readarr' };

/** What the browser sees. Secrets are never returned, only whether they are set. */
export interface InstancePublic {
  id: string;
  type: InstanceType;
  name: string;
  baseUrl: string;
  enabled: boolean;
  order: number;
  username?: string;
  hasApiKey: boolean;
  hasPassword: boolean;
  options: InstanceOptions;
}

/**
 * Create/update payload. For secret fields: `undefined` keeps the stored value,
 * `null` or `''` clears it, any other string replaces it.
 */
export interface InstanceInput {
  type: InstanceType;
  name: string;
  baseUrl: string;
  enabled?: boolean;
  apiKey?: string | null;
  username?: string | null;
  password?: string | null;
  options?: InstanceOptions;
}

export interface TestResult {
  ok: boolean;
  message: string;
  version?: string;
  latencyMs?: number;
  hint?: string;
}

export type Severity = 'ok' | 'warn' | 'err' | 'info';

export type EventKind =
  | 'vpn_down'
  | 'vpn_up'
  | 'ip_leak'
  | 'ip_changed'
  | 'qbit_detached'
  | 'torrent_done'
  | 'service_down'
  | 'service_up'
  | 'media_imported'
  | 'media_grabbed'
  | 'media_failed'
  | 'arr_health'
  | 'app_update'
  | 'request'
  | 'info';

export interface AppEvent {
  id: string;
  ts: number;
  kind: EventKind;
  severity: Severity;
  title: string;
  detail?: string;
  instanceId?: string;
}

export const NOTIFY_RULES = ['vpnDown', 'vpnUp', 'ipLeak', 'torrentDone', 'serviceDown', 'imported', 'grabbed', 'failed', 'arrHealth', 'appUpdate', 'requests'] as const;
export type NotifyRule = (typeof NOTIFY_RULES)[number];

export const NOTIFY_RULE_LABELS: Record<NotifyRule, string> = {
  vpnDown: 'VPN down / qBittorrent detached',
  vpnUp: 'VPN recovered',
  ipLeak: 'IP leak (qBittorrent IP ≠ VPN IP)',
  torrentDone: 'Torrent finished',
  serviceDown: 'Service unreachable / recovered',
  imported: 'Imported / upgraded (Sonarr, Radarr, Lidarr, Readarr)',
  grabbed: 'Release grabbed',
  failed: 'Download failed / manual import needed',
  arrHealth: 'Health issues reported by the *arr apps',
  appUpdate: 'App updated',
  requests: 'Media requests (Overseerr / Jellyseerr)',
};

export interface NotifySettingsPublic {
  telegramEnabled: boolean;
  telegramChatId: string;
  hasTelegramToken: boolean;
  rules: Record<NotifyRule, boolean>;
}

export interface NotifySettingsInput {
  telegramEnabled?: boolean;
  telegramChatId?: string;
  telegramToken?: string | null;
  rules?: Partial<Record<NotifyRule, boolean>>;
}
