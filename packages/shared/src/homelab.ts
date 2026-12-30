import type { InstanceType } from './instances';

// ---------------------------------------------------------------- Proxmox

export interface PveNode {
  node: string;
  status: string;
  cpu: number;
  maxcpu: number;
  mem: number;
  maxmem: number;
  uptime: number;
  loadavg?: number[];
  cpuModel?: string;
  pveVersion?: string;
  kernel?: string;
  rootfs?: { used: number; total: number };
  /** Boots observed by ControlARR in the last 30 days (from uptime resets). */
  bootsLast30d?: number;
}

export interface PveGuest {
  vmid: number;
  name: string;
  type: 'lxc' | 'qemu';
  status: string;
  node: string;
  cpu: number;
  maxcpu: number;
  mem: number;
  maxmem: number;
  disk: number;
  maxdisk: number;
  uptime: number;
  tags: string[];
  ips: string[];
  unprivileged?: boolean;
  lastBackup?: string;
  protected: boolean;
  /** ControlARR services whose URL points at this guest. */
  services: Array<{ id: string; name: string; type: InstanceType }>;
}

export interface PveStorage {
  node: string;
  storage: string;
  type: string;
  used: number;
  total: number;
  active: boolean;
  content?: string;
}

export interface PveDisk {
  node: string;
  devpath: string;
  model?: string;
  health?: string;
  wearout?: number | string;
  size: number;
  type?: string;
  used?: string;
}

export interface PveTask {
  node: string;
  vmid?: number;
  type: string;
  start: number;
  end?: number;
  status?: string;
  ok: boolean;
}

export interface ProxmoxSummary {
  instanceId: string;
  name: string;
  reachable: boolean;
  error?: string;
  version?: string;
  canPower: boolean;
  nodes: PveNode[];
  guests: PveGuest[];
  storage: PveStorage[];
  disks: PveDisk[];
  backups: PveTask[];
  failedTasks: PveTask[];
}

// ---------------------------------------------------------------- Tdarr / Immich / Cloudflare

export interface TdarrSummary {
  instanceId: string;
  name: string;
  reachable: boolean;
  error?: string;
  version?: string;
  files?: number;
  transcodes?: number;
  healthChecks?: number;
  savedBytes?: number;
  queued?: number;
  errored?: number;
  nodes: Array<{ id: string; name: string; paused: boolean; transcodeWorkers: number; healthWorkers: number; active: number }>;
}

export interface ImmichSummary {
  instanceId: string;
  name: string;
  reachable: boolean;
  error?: string;
  version?: string;
  photos?: number;
  videos?: number;
  usageBytes?: number;
  jobs: Array<{ name: string; active: number; waiting: number; failed: number; paused: boolean }>;
}

export interface CloudflareRoute {
  hostname: string;
  service: string;
  tunnel: string;
  /** Covered by a Cloudflare Access application. */
  protected: boolean;
  /** Looks like an admin UI (Proxmox, Portainer, dashboards…). */
  sensitive: boolean;
}

export interface CloudflareSummary {
  instanceId: string;
  name: string;
  reachable: boolean;
  error?: string;
  tunnels: Array<{ id: string; name: string; status: string; connections: number }>;
  routes: CloudflareRoute[];
}

export interface HomelabSummary {
  generatedAt: number;
  proxmox: ProxmoxSummary[];
  tdarr: TdarrSummary[];
  immich: ImmichSummary[];
  cloudflare: CloudflareSummary[];
}

// ---------------------------------------------------------------- Advisor

export const GOALS = ['automation', 'family', 'space', 'quality', 'privacy', 'monitoring', 'backups', 'speed'] as const;
export type Goal = (typeof GOALS)[number];
export const GOAL_LABELS: Record<Goal, string> = {
  automation: 'More automation',
  family: 'Family sharing',
  space: 'Save disk space',
  quality: 'Better quality',
  privacy: 'Privacy & security',
  monitoring: 'Monitoring & alerts',
  backups: 'Backups',
  speed: 'Faster downloads',
};

export type SuggestionType = 'fix' | 'improve' | 'add' | 'info';
export type Impact = 'critical' | 'high' | 'medium' | 'low';
export type SuggestionStatus = 'open' | 'snoozed' | 'dismissed' | 'have';

export interface Suggestion {
  id: string;
  type: SuggestionType;
  impact: Impact;
  title: string;
  /** Evidence from your homelab: why this is suggested. */
  why: string;
  benefit: string;
  effort: string;
  goals: Goal[];
  score: number;
  link?: { label: string; to: string };
  setup?: { steps: string[]; compose?: string };
  status: SuggestionStatus;
  snoozedUntil?: number;
}

export interface AdvisorSettings {
  goals: Goal[];
  answered: boolean;
  tz: string;
  puid: string;
  pgid: string;
  dataPath: string;
  configPath: string;
  network: string;
}

export interface AdvisorResponse {
  generatedAt: number;
  settings: AdvisorSettings;
  suggestions: Suggestion[];
}

// ---------------------------------------------------------------- Advisor v2 (usage history, digest, AI)

/** One day of usage, stored by the gateway (last 90 days). */
export interface UsageSample {
  /** Local day in the Advisor timezone, YYYY-MM-DD. */
  day: string;
  ts: number;
  /** Free/total bytes per disk path (*arr disks) or "pve:<storage>" (Proxmox storage). */
  disks: Record<string, { free: number; total: number }>;
  stalled: number;
  failedImports: number;
  vpnDrops: number;
  transcodes: number;
}

export interface DiskForecast {
  path: string;
  free: number;
  total: number;
  /** Bytes per day (negative = shrinking free space). */
  perDay: number;
  /** Days until full at the current trend; null when not trending down. */
  daysToFull: number | null;
  samples: number;
}

export interface AdvisorHistoryResponse {
  samples: UsageSample[];
  forecasts: DiskForecast[];
}

export interface DigestSettings {
  enabled: boolean;
  /** 0 = Sunday … 6 = Saturday, in the Advisor timezone. */
  weekday: number;
  /** 0-23, in the Advisor timezone. */
  hour: number;
  lastSentAt?: number;
  /** Local day (YYYY-MM-DD) of the last scheduled send. */
  lastSentDay?: string;
}

export interface DigestResponse {
  settings: DigestSettings;
  tz: string;
  telegramReady: boolean;
  /** Plain-text preview of what the next digest would say. */
  preview: string;
}

export interface AiSettingsPublic {
  enabled: boolean;
  model: string;
  /** The key itself is write-only and never returned. */
  hasKey: boolean;
}

/** Exactly what AI mode sends: anonymised, no IPs, hostnames, URLs, usernames, titles, paths or keys. */
export interface AiPayload {
  goals: string[];
  services: Array<{ type: string; count: number; versions: string[] }>;
  counts: Record<string, number>;
  host: { cpu?: string; memoryGb?: number; proxmoxNodes?: number };
  suggestions: Array<{ id: string; type: string; impact: string; title: string; status: string }>;
}

export interface AiRunResponse {
  model: string;
  text: string;
  truncated: boolean;
}

// ---------------------------------------------------------------- Discovery

export interface DiscoveredService {
  type: InstanceType;
  name: string;
  baseUrl: string;
  confidence: 'high' | 'medium';
  version?: string;
  alreadyAdded: boolean;
  source: 'proxmox' | 'subnet' | 'manual';
  guest?: string;
}
