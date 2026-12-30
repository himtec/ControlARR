import {
  ARR_API,
  type AdvisorHistoryResponse,
  type AdvisorResponse,
  type AppEvent,
  type DiskForecast,
  type UsageSample,
  type AdvisorSettings,
  type AgentContainer,
  type Goal,
  type HomelabSummary,
  type Impact,
  type MediaServerSummary,
  type Overview,
  type ProwlarrIndexer,
  type QueueItem,
  type Suggestion,
  type SuggestionType,
} from '@controlarr/shared';
import type { Instance, Store } from './store';
import type { Upstream } from './upstream';
import type { Monitor } from './monitor';
import type { OverviewService } from './overview';

/** Everything the rules can look at. Each part may be missing if the service isn't connected. */
export interface AdvisorContext {
  now: number;
  instances: Instance[];
  overview?: Overview;
  homelab?: HomelabSummary;
  media: MediaServerSummary[];
  containers?: AgentContainer[];
  prowlarrIndexers?: ProwlarrIndexer[];
  customFormats: Array<{ name: string; count: number }>;
  queueMessages: string[];
  stalledNoSeeds: number;
  mediaUsers: string[];
  transcodes30d: number;
  telegramOn: boolean;
  pushEnabled: Set<string>;
  settings: AdvisorSettings;
  // --- Advisor v2 (usage history). Optional so older callers/tests keep working.
  /** Daily usage samples, oldest first (last 90 days). */
  history?: UsageSample[];
  /** Recent activity feed (newest first). */
  events?: AppEvent[];
  /** Torrents stalled right now (any seed count). */
  stalledNow?: number;
  /** *arr queue items whose import is blocked or failed right now. */
  failedImportsNow?: number;
}

type Draft = Omit<Suggestion, 'score' | 'status' | 'snoozedUntil'>;
type Rule = (c: AdvisorContext) => Draft | Draft[] | null;

const IMPACT: Record<Impact, number> = { critical: 100, high: 60, medium: 30, low: 12 };
const TYPE_BONUS: Record<SuggestionType, number> = { fix: 1.4, improve: 1, add: 0.8, info: 0.5 };
const has = (c: AdvisorContext, t: string) => c.instances.some((i) => i.enabled && i.type === t);
const container = (c: AdvisorContext, re: RegExp) => c.containers?.some((x) => re.test(x.name) || re.test(x.image));
const list = (xs: string[], max = 4) => (xs.length > max ? `${xs.slice(0, max).join(', ')} and ${xs.length - max} more` : xs.join(', '));
const days = (ms: number) => Math.round(ms / 86_400_000);
const pct = (n: number) => `${Math.round(n * 100)}%`;

// ---------------------------------------------------------------- compose snippets

function header(s: AdvisorSettings) {
  return `# Add under "services:" in your media stack compose file, then: docker compose up -d <service>\n# Uses your Advisor defaults: TZ=${s.tz}, PUID=${s.puid}, PGID=${s.pgid}, data=${s.dataPath}\n`;
}

const COMPOSE: Record<string, (s: AdvisorSettings, c: AdvisorContext) => string> = {
  unpackerr: (s, c) => `${header(s)}  unpackerr:
    image: golift/unpackerr
    container_name: unpackerr
    user: "${s.puid}:${s.pgid}"
    environment:
      - TZ=${s.tz}
${has(c, 'sonarr') ? '      - UN_SONARR_0_URL=http://sonarr:8989\n      - UN_SONARR_0_API_KEY=<sonarr api key>\n      - UN_SONARR_0_PATHS_0=/data/torrents\n' : ''}${has(c, 'radarr') ? '      - UN_RADARR_0_URL=http://radarr:7878\n      - UN_RADARR_0_API_KEY=<radarr api key>\n      - UN_RADARR_0_PATHS_0=/data/torrents\n' : ''}${has(c, 'lidarr') ? '      - UN_LIDARR_0_URL=http://lidarr:8686\n      - UN_LIDARR_0_API_KEY=<lidarr api key>\n      - UN_LIDARR_0_PATHS_0=/data/torrents\n' : ''}    volumes:
      - ${s.dataPath}:/data      # must be the same path the *arr apps and qBittorrent see
    restart: unless-stopped`,
  recyclarr: (s) => `${header(s)}  recyclarr:
    image: ghcr.io/recyclarr/recyclarr
    container_name: recyclarr
    user: "${s.puid}:${s.pgid}"
    environment:
      - TZ=${s.tz}
      - CRON_SCHEDULE=@daily
    volumes:
      - ${s.configPath}/recyclarr:/config
    restart: unless-stopped`,
  jellyseerr: (s) => `${header(s)}  jellyseerr:
    image: fallenbagel/jellyseerr:latest
    container_name: jellyseerr
    environment:
      - TZ=${s.tz}
    ports:
      - 5055:5055
    volumes:
      - ${s.configPath}/jellyseerr:/app/config
    restart: unless-stopped`,
  overseerr: (s) => `${header(s)}  overseerr:
    image: lscr.io/linuxserver/overseerr:latest
    container_name: overseerr
    environment:
      - PUID=${s.puid}
      - PGID=${s.pgid}
      - TZ=${s.tz}
    ports:
      - 5055:5055
    volumes:
      - ${s.configPath}/overseerr:/config
    restart: unless-stopped`,
  'uptime-kuma': (s) => `${header(s)}  uptime-kuma:
    image: louislam/uptime-kuma:1
    container_name: uptime-kuma
    ports:
      - 3001:3001
    volumes:
      - ${s.configPath}/uptime-kuma:/app/data
    restart: unless-stopped`,
  jellystat: (s) => `${header(s)}  jellystat-db:
    image: postgres:15
    container_name: jellystat-db
    environment:
      - POSTGRES_USER=jellystat
      - POSTGRES_PASSWORD=<choose a password>
    volumes:
      - ${s.configPath}/jellystat/db:/var/lib/postgresql/data
    restart: unless-stopped
  jellystat:
    image: cyfershepard/jellystat:latest
    container_name: jellystat
    environment:
      - POSTGRES_USER=jellystat
      - POSTGRES_PASSWORD=<same password>
      - POSTGRES_IP=jellystat-db
      - POSTGRES_PORT=5432
      - JWT_SECRET=<random string>
      - TZ=${s.tz}
    ports:
      - 3000:3000
    depends_on:
      - jellystat-db
    restart: unless-stopped`,
  'cross-seed': (s) => `${header(s)}  cross-seed:
    image: ghcr.io/cross-seed/cross-seed:6
    container_name: cross-seed
    user: "${s.puid}:${s.pgid}"
    command: daemon
    ports:
      - 2468:2468
    volumes:
      - ${s.configPath}/cross-seed:/config
      - ${s.dataPath}:/data
    restart: unless-stopped`,
  bazarr: (s) => `${header(s)}  bazarr:
    image: lscr.io/linuxserver/bazarr:latest
    container_name: bazarr
    environment:
      - PUID=${s.puid}
      - PGID=${s.pgid}
      - TZ=${s.tz}
    ports:
      - 6767:6767
    volumes:
      - ${s.configPath}/bazarr:/config
      - ${s.dataPath}/media:/data/media
    restart: unless-stopped`,
};

// ---------------------------------------------------------------- usage history (Advisor v2)

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const HISTORY_KEY = 'advisor.history';
export const HISTORY_DAYS = 90;

export interface LocalParts {
  /** YYYY-MM-DD */
  day: string;
  /** 0 = Sunday */
  weekday: number;
  hour: number;
  minute: number;
}

/** Wall-clock parts of a time in an IANA timezone (falls back to UTC for an unknown zone). */
export function localParts(ts: number, tz: string): LocalParts {
  let fmt: Intl.DateTimeFormat;
  const opts: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' };
  try {
    fmt = new Intl.DateTimeFormat('en-US', { ...opts, timeZone: tz });
  } catch {
    fmt = new Intl.DateTimeFormat('en-US', { ...opts, timeZone: 'UTC' });
  }
  const p = Object.fromEntries(fmt.formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, weekday: WEEKDAYS.indexOf(p.weekday), hour: Number(p.hour) % 24, minute: Number(p.minute) };
}

export const diskLabel = (path: string) => (path.startsWith('pve:') ? `Proxmox storage ${path.slice(4)}` : path);
const gb = (n: number) => (Math.abs(n) >= 1024 ** 4 ? `${(n / 1024 ** 4).toFixed(1)} TB` : `${Math.round(n / 1024 ** 3)} GB`);

/** Free space per disk from *arr disk reports and Proxmox storage pools. */
export function diskSnapshot(c: Pick<AdvisorContext, 'overview' | 'homelab'>): UsageSample['disks'] {
  const out: UsageSample['disks'] = {};
  for (const h of c.overview?.health ?? []) for (const d of h.disks) if (d.totalSpace > 0 && !out[d.path]) out[d.path] = { free: d.freeSpace, total: d.totalSpace };
  for (const p of c.homelab?.proxmox ?? []) for (const st of p.storage) if (st.total > 0 && !out[`pve:${st.storage}`]) out[`pve:${st.storage}`] = { free: Math.max(0, st.total - st.used), total: st.total };
  // Keep the config file small.
  return Object.fromEntries(Object.entries(out).slice(0, 16));
}

/** Count events/timestamps per local day. */
function perDay(times: number[], tz: string): Map<string, number> {
  const m = new Map<string, number>();
  for (const ts of times) {
    const d = localParts(ts, tz).day;
    m.set(d, (m.get(d) ?? 0) + 1);
  }
  return m;
}

/**
 * Add today's sample (if missing) and refresh the per-day VPN drop and transcode counts from the
 * event feed. Counts only ever grow, because the feed itself is capped. Pure; returns a new list.
 */
export function updateHistory(history: UsageSample[], today: UsageSample | null, events: AppEvent[], transcodes: number[], tz: string, now: number): UsageSample[] {
  let list = history.filter((s) => s.ts > now - HISTORY_DAYS * 86_400_000);
  if (today && !list.some((s) => s.day === today.day)) list = [...list, today];
  const drops = perDay(events.filter((e) => e.kind === 'vpn_down').map((e) => e.ts), tz);
  const tc = perDay(transcodes, tz);
  return list
    .map((s) => ({ ...s, vpnDrops: Math.max(s.vpnDrops, drops.get(s.day) ?? 0), transcodes: Math.max(s.transcodes, tc.get(s.day) ?? 0) }))
    .sort((a, b) => a.day.localeCompare(b.day))
    .slice(-HISTORY_DAYS);
}

/** Linear-regression forecast of free space per disk. Needs samples on at least 3 different days. */
export function forecastDisks(samples: UsageSample[]): DiskForecast[] {
  const last = samples[samples.length - 1];
  if (!last) return [];
  const out: DiskForecast[] = [];
  for (const path of Object.keys(last.disks)) {
    const pts = samples.filter((s) => s.disks[path]).map((s) => ({ x: s.ts / 86_400_000, y: s.disks[path].free }));
    if (new Set(samples.filter((s) => s.disks[path]).map((s) => s.day)).size < 3) continue;
    const mx = pts.reduce((a, p) => a + p.x, 0) / pts.length;
    const my = pts.reduce((a, p) => a + p.y, 0) / pts.length;
    const sxx = pts.reduce((a, p) => a + (p.x - mx) ** 2, 0);
    if (!sxx) continue;
    const slope = pts.reduce((a, p) => a + (p.x - mx) * (p.y - my), 0) / sxx;
    const { free, total } = last.disks[path];
    // Only a real downward trend counts (more than 0.05% of the disk per day).
    const down = slope < 0 && -slope > total * 0.0005;
    out.push({ path, free, total, perDay: Math.round(slope), daysToFull: down ? Math.max(0, Math.round(free / -slope)) : null, samples: pts.length });
  }
  return out;
}

// ---------------------------------------------------------------- rules

export const RULES: Record<string, Rule> = {
  // --- Security
  'cf-public-admin': (c) => {
    const bad = (c.homelab?.cloudflare ?? []).flatMap((cf) => cf.routes.filter((r) => r.sensitive && !r.protected));
    if (!bad.length) return null;
    return {
      id: 'cf-public-admin',
      type: 'fix',
      impact: 'critical',
      title: `Admin page${bad.length > 1 ? 's' : ''} open to the internet`,
      why: `${list(bad.map((r) => `${r.hostname} → ${r.service}`))} ${bad.length > 1 ? 'are' : 'is'} published through a Cloudflare tunnel with no Cloudflare Access policy in front.`,
      benefit: 'Anyone who finds the hostname can reach the login page. Access adds an identity check (your email) before the page even loads.',
      effort: '~10 min',
      goals: ['privacy'],
      link: { label: 'See public routes', to: '/homelab' },
      setup: {
        steps: [
          'Cloudflare dashboard → Zero Trust → Access → Applications → Add an application → Self-hosted.',
          `Application domain: ${bad[0].hostname}. Policy: Allow → Emails → your email address.`,
          'Or, if you never use it remotely, remove the public hostname from the tunnel (a VPN to your home network covers remote access).',
        ],
      },
    };
  },
  // --- Proxmox host
  'pve-disk-health': (c) => {
    const bad = (c.homelab?.proxmox ?? []).flatMap((p) => p.disks.filter((d) => d.health && !/^(passed|ok|unknown)$/i.test(d.health)));
    const worn = (c.homelab?.proxmox ?? []).flatMap((p) => p.disks.filter((d) => typeof d.wearout === 'number' && d.wearout <= 10));
    if (!bad.length && !worn.length) return null;
    return {
      id: 'pve-disk-health',
      type: 'fix',
      impact: bad.length ? 'critical' : 'high',
      title: bad.length ? 'A disk is failing its SMART check' : 'An SSD is nearly worn out',
      why: [...bad.map((d) => `${d.devpath} (${d.model ?? 'disk'}) SMART: ${d.health}`), ...worn.map((d) => `${d.devpath} has ${d.wearout}% life left`)].join('; ') + '.',
      benefit: 'Replace it before it fails and takes guests or data with it. Make sure backups are current first.',
      effort: 'hour+',
      goals: ['backups'],
      link: { label: 'Disks', to: '/homelab' },
    };
  },
  'pve-reboots': (c) => {
    const nodes = (c.homelab?.proxmox ?? []).flatMap((p) => p.nodes.filter((n) => (n.bootsLast30d ?? 0) >= 2));
    if (!nodes.length) return null;
    const usb = (c.homelab?.proxmox ?? []).flatMap((p) => p.disks.filter((d) => d.type === 'usb' || /usb/i.test(d.devpath)));
    return {
      id: 'pve-reboots',
      type: 'fix',
      impact: 'high',
      title: 'Proxmox host keeps rebooting',
      why: `${list(nodes.map((n) => `${n.node} booted ${n.bootsLast30d}× in 30 days`))}.${usb.length ? ` ${list(usb.map((d) => d.devpath))} is attached over USB — a common cause of hangs and kernel panics.` : ''}`,
      benefit: 'Every unexpected reboot drops downloads, streams and the VPN, and risks filesystem damage. Moving the boot disk to an internal SATA/NVMe SSD usually ends it.',
      effort: 'hour+',
      goals: ['backups', 'monitoring'],
      link: { label: 'Host', to: '/homelab' },
      setup: {
        steps: [
          'Check `journalctl -b -1 -p err` and `dmesg` on pve for disk/USB errors after the next reboot.',
          'Clone or reinstall Proxmox onto an internal SSD; restore guests from vzdump backups.',
          'Until then, keep the nightly backups going to a different disk.',
        ],
      },
    };
  },
  'pve-no-backup': (c) => {
    const stale = (c.homelab?.proxmox ?? []).flatMap((p) => p.guests.filter((g) => !g.lastBackup || c.now - new Date(g.lastBackup).getTime() > 7 * 86_400_000));
    if (!stale.length) return null;
    const never = stale.filter((g) => !g.lastBackup);
    return {
      id: 'pve-no-backup',
      type: 'fix',
      impact: never.length ? 'high' : 'medium',
      title: never.length ? `${never.length} guest${never.length > 1 ? 's have' : ' has'} no backup` : 'Some backups are more than a week old',
      why: list(stale.map((g) => `${g.type === 'lxc' ? 'CT' : 'VM'} ${g.vmid} ${g.name} (${g.lastBackup ? `last ${days(c.now - new Date(g.lastBackup).getTime())} days ago` : 'never'})`)) + '.',
      benefit: 'A failed disk or bad update is a 10-minute restore instead of a rebuild.',
      effort: 'minutes',
      goals: ['backups'],
      link: { label: 'Backups', to: '/homelab' },
      setup: { steps: ['Proxmox → Datacenter → Backup → edit your nightly job and include these guests (or "All").', 'Keep at least one copy on a different disk or Proxmox Backup Server.'] },
    };
  },
  'pve-failed-tasks': (c) => {
    const failed = (c.homelab?.proxmox ?? []).flatMap((p) => p.failedTasks.filter((t) => c.now / 1000 - t.start < 7 * 86400));
    if (!failed.length) return null;
    return {
      id: 'pve-failed-tasks',
      type: 'fix',
      impact: failed.some((t) => t.type === 'vzdump') ? 'high' : 'medium',
      title: `${failed.length} Proxmox task${failed.length > 1 ? 's' : ''} failed this week`,
      why: list(failed.map((t) => `${t.type}${t.vmid ? ` ${t.vmid}` : ''}: ${t.status}`), 3) + '.',
      benefit: 'Failed backup jobs mean you are not protected even though a schedule exists.',
      effort: 'minutes',
      goals: ['backups'],
      link: { label: 'Tasks', to: '/homelab' },
    };
  },
  'storage-full': (c) => {
    const full: string[] = [];
    for (const p of c.homelab?.proxmox ?? []) for (const s of p.storage) if (s.total && s.used / s.total > 0.85) full.push(`${s.storage} ${pct(s.used / s.total)}`);
    for (const h of c.overview?.health ?? []) for (const d of h.disks) if (d.totalSpace && 1 - d.freeSpace / d.totalSpace > 0.85) full.push(`${d.path} ${pct(1 - d.freeSpace / d.totalSpace)}`);
    const uniq = [...new Set(full)];
    if (!uniq.length) return null;
    return {
      id: 'storage-full',
      type: 'fix',
      impact: uniq.some((x) => Number(x.match(/(\d+)%$/)?.[1]) >= 95) ? 'critical' : 'high',
      title: 'Storage is filling up',
      why: `${list(uniq)} used.`,
      benefit: 'Full disks stop downloads, imports and backups, and can corrupt databases.',
      effort: '~30 min',
      goals: ['space'],
      setup: { steps: ['Clean old vzdump backups (Proxmox keeps the last 3 — check the storage).', 'Shrink media with Tdarr (H.265), or add Maintainerr rules for watched/unwatched media.', 'Add storage before it reaches 95%.'] },
    };
  },
  'guest-memory': (c) => {
    const hot = (c.homelab?.proxmox ?? []).flatMap((p) => p.guests.filter((g) => g.status === 'running' && g.maxmem && g.mem / g.maxmem > 0.9));
    if (!hot.length) return null;
    return {
      id: 'guest-memory',
      type: 'improve',
      impact: 'medium',
      title: 'A guest is close to its memory limit',
      why: list(hot.map((g) => `CT/VM ${g.vmid} ${g.name} at ${pct(g.mem / g.maxmem)}`)) + '.',
      benefit: 'Out-of-memory kills look like random container crashes (and trigger autoheal restarts).',
      effort: 'minutes',
      goals: ['monitoring'],
      link: { label: 'Guests', to: '/homelab' },
    };
  },
  'host-memory': (c) => {
    const hot = (c.homelab?.proxmox ?? []).flatMap((p) => p.nodes.filter((n) => n.maxmem && n.mem / n.maxmem > 0.9));
    if (!hot.length) return null;
    return {
      id: 'host-memory',
      type: 'improve',
      impact: 'medium',
      title: 'Proxmox host memory is almost full',
      why: list(hot.map((n) => `${n.node} at ${pct(n.mem / n.maxmem)}`)) + '.',
      benefit: 'Leave headroom so the host does not start swapping or killing guests.',
      effort: 'minutes',
      goals: ['monitoring'],
    };
  },
  'privileged-lxc': (c) => {
    const priv = (c.homelab?.proxmox ?? []).flatMap((p) => p.guests.filter((g) => g.type === 'lxc' && g.unprivileged === false));
    if (!priv.length) return null;
    return {
      id: 'privileged-lxc',
      type: 'info',
      impact: 'low',
      title: 'Privileged containers',
      why: `${list(priv.map((g) => `CT ${g.vmid} ${g.name}`))} run privileged.`,
      benefit: 'A compromise inside a privileged LXC is root on the host. Keep them only where required (e.g. USB/NTFS passthrough).',
      effort: '~30 min',
      goals: ['privacy'],
    };
  },
  // --- Media processing
  'tdarr-hevc-cpu': (c) => {
    if (!has(c, 'tdarr')) return null;
    const cpu = (c.homelab?.proxmox ?? []).flatMap((p) => p.nodes.map((n) => n.cpuModel)).find(Boolean);
    const m = cpu?.match(/i[3579]-(\d{4,5})/);
    if (!m) return null;
    const gen = m[1].length === 5 ? Number(m[1].slice(0, 2)) : Number(m[1][0]);
    if (gen >= 6) return null;
    return {
      id: 'tdarr-hevc-cpu',
      type: 'improve',
      impact: 'medium',
      title: 'Your CPU can’t encode HEVC in hardware',
      why: `${cpu} is Intel ${gen}th gen. Quick Sync encodes HEVC (H.265) only from 6th gen, so Tdarr shrinking runs on the CPU.`,
      benefit: 'Plan the shrinking: CPU HEVC overnight only, or add a small 8th-gen+ / N100 box as an extra Tdarr node for fast hardware HEVC.',
      effort: '~30 min',
      goals: ['space'],
      link: { label: 'Tdarr', to: '/homelab' },
      setup: { steps: ['Tdarr → Nodes → schedule: allow transcode workers only at night (e.g. 01:00–07:00).', 'Use a CPU HEVC flow (libx265, preset medium/slow, CRF ~22) and skip files that are already HEVC.', 'Optional: a Tdarr node on an Intel N100 mini PC with Quick Sync HEVC.'] },
    };
  },
  'many-transcodes': (c) => {
    if (c.transcodes30d < 3) return null;
    return {
      id: 'many-transcodes',
      type: 'improve',
      impact: 'medium',
      title: 'Streams are transcoding a lot',
      why: `${c.transcodes30d} transcoding streams seen in the last 30 days.`,
      benefit: 'Transcodes load the CPU (no HEVC hardware here) and can buffer. Direct play is smoother and cheaper.',
      effort: '~30 min',
      goals: ['quality'],
      link: { label: 'Now playing', to: '/media' },
      setup: { steps: ['Check the reason on Now playing (codec, subtitles, bandwidth).', 'Set clients to "Original/Maximum" quality on the LAN.', 'Prefer text subtitles (SRT) over image subtitles — Bazarr helps.', 'Pre-convert problem formats with Tdarr.'] },
    };
  },
  // --- Containers
  'unhealthy-container': (c) => {
    const bad = (c.containers ?? []).filter((x) => x.health === 'unhealthy' || (x.state !== 'running' && !x.protected));
    if (!bad.length) return null;
    const autohealAll = c.containers?.find((x) => x.autoheal)?.autoheal?.AUTOHEAL_CONTAINER_LABEL === 'all';
    return {
      id: 'unhealthy-container',
      type: 'fix',
      impact: 'high',
      title: `${bad.length} container${bad.length > 1 ? 's' : ''} unhealthy or stopped`,
      why: `${list(bad.map((x) => `${x.name} (${x.health === 'unhealthy' ? 'unhealthy' : x.state})`))}.${autohealAll ? ' autoheal restarts any unhealthy container, so this may be restarting in a loop.' : ''}`,
      benefit: 'Find the root cause instead of relying on restarts.',
      effort: 'minutes',
      goals: ['monitoring'],
      link: { label: 'Containers', to: '/containers' },
    };
  },
  'autoheal-start-period': (c) => {
    const ah = c.containers?.find((x) => x.autoheal)?.autoheal;
    if (!ah) return null;
    const sp = Number(ah.AUTOHEAL_START_PERIOD ?? 0);
    if (sp >= 60) return null;
    return {
      id: 'autoheal-start-period',
      type: 'improve',
      impact: 'medium',
      title: 'autoheal can restart slow-starting containers in a loop',
      why: `AUTOHEAL_START_PERIOD is ${ah.AUTOHEAL_START_PERIOD ?? 'not set (0)'}${ah.AUTOHEAL_INTERVAL ? `, interval ${ah.AUTOHEAL_INTERVAL}s` : ''}${ah.AUTOHEAL_CONTAINER_LABEL === 'all' ? ', watching all containers' : ''}.`,
      benefit: 'Containers that take a while to become healthy (Gluetun, Tdarr, databases) get restarted before they are ready.',
      effort: 'minutes',
      goals: ['automation'],
      setup: { steps: ['Add AUTOHEAL_START_PERIOD=300 to the autoheal service environment.', 'Recreate autoheal only: docker compose up -d autoheal'] },
    };
  },
  'autoheal-gluetun': (c) => {
    const ah = c.containers?.find((x) => x.autoheal)?.autoheal;
    const g = c.containers?.find((x) => /(^|[-_])gluetun($|[-_])/i.test(x.name));
    // Needs a helper that reports labels (autohealLabel present), else stay quiet.
    if (!ah || !g || g.autohealLabel === undefined) return null;
    if (ah.AUTOHEAL_CONTAINER_LABEL !== 'all') return null;
    if (String(g.autohealLabel).toLowerCase() === 'false') return null;
    const sp = Number(ah.AUTOHEAL_START_PERIOD ?? 0);
    return {
      id: 'autoheal-gluetun',
      type: 'fix',
      impact: 'high',
      title: 'Keep autoheal away from Gluetun',
      why: `autoheal watches all containers${sp < 60 ? ` with a start period of ${ah.AUTOHEAL_START_PERIOD ?? '0'}` : ''}, and ${g.name} has no autoheal=False label. A slow VPN connect makes gluetun unhealthy, autoheal restarts it, and every restart logs in to the VPN provider again until it rate-limits (AUTH_FAILED): a loop that keeps the VPN down.`,
      benefit: 'Gluetun recovers the tunnel itself (HEALTH_RESTART_VPN) without re-authenticating, so a slow connect no longer turns into a provider lockout.',
      effort: 'minutes',
      goals: ['automation'],
      setup: {
        steps: [
          'In the gluetun service of your compose file add:  labels: ["autoheal=False"]',
          'Apply it: docker compose up -d gluetun (this recreates gluetun).',
          'Re-attach qBittorrent afterwards: Containers → Re-attach qBittorrent (or docker compose up -d --force-recreate --no-deps qbittorrent).',
          'Do not change the gluetun image while doing this.',
        ],
      },
    };
  },
  // --- Indexers & downloads
  'prowlarr-cloudflare': (c) => {
    const msgs = (c.overview?.health ?? []).filter((h) => h.type === 'prowlarr').flatMap((h) => h.issues.map((i) => i.message)).filter((m) => /cloudflare|flaresolverr/i.test(m));
    if (!msgs.length) return null;
    return {
      id: 'prowlarr-cloudflare',
      type: 'fix',
      impact: 'medium',
      title: 'Indexers blocked by Cloudflare',
      why: msgs[0],
      benefit: 'Restores searches on those indexers. FlareSolverr is already in your stack — ControlARR can wire it in.',
      effort: 'minutes',
      goals: ['speed'],
      link: { label: 'Open Indexers → Test all', to: '/indexers' },
    };
  },
  unpackerr: (c) => {
    if (container(c, /unpackerr/i)) return null;
    const hits = c.queueMessages.filter((m) => /\brar\b|archive|unpack|no files found are eligible/i.test(m));
    if (!hits.length) return null;
    return {
      id: 'unpackerr',
      type: 'add',
      impact: 'medium',
      title: 'Add Unpackerr for archived releases',
      why: `Imports are stuck on archives: “${hits[0]}”.`,
      benefit: 'Extracts RAR releases automatically so Sonarr/Radarr/Lidarr can import them.',
      effort: '~10 min',
      goals: ['automation'],
      setup: { steps: ['Paste the service below, fill in the API keys, then start it.'], compose: COMPOSE.unpackerr(c.settings, c) },
    };
  },
  recyclarr: (c) => {
    const none = c.customFormats.filter((x) => x.count === 0).map((x) => x.name);
    if (!none.length) return null;
    return {
      id: 'recyclarr',
      type: 'improve',
      impact: 'medium',
      title: 'Use TRaSH Guides quality profiles (Recyclarr)',
      why: `${list(none)} ${none.length > 1 ? 'have' : 'has'} no custom formats, so releases are picked by quality name only.`,
      benefit: 'Better releases (proper groups, HDR/DV handling, no bloated or bad encodes) with profiles kept in sync automatically.',
      effort: '~30 min',
      goals: ['quality', 'space'],
      setup: {
        steps: [
          'Add the service below and start it.',
          'Create a config: docker compose run --rm recyclarr config create',
          'List templates: docker compose run --rm recyclarr config list templates — then edit /config/recyclarr.yml with your URLs and API keys.',
          'First sync: docker compose run --rm recyclarr sync',
        ],
        compose: COMPOSE.recyclarr(c.settings, c),
      },
    };
  },
  'cross-seed': (c) => {
    const priv = (c.prowlarrIndexers ?? []).filter((i) => i.enable && i.privacy === 'private' && i.protocol === 'torrent');
    if (!priv.length || !c.containers || container(c, /cross-?seed/i)) return null;
    return {
      id: 'cross-seed',
      type: 'add',
      impact: 'low',
      title: 'Add cross-seed for private trackers',
      why: `You use ${priv.length} private torrent tracker${priv.length > 1 ? 's' : ''} (${list(priv.map((i) => i.name), 3)}).`,
      benefit: 'Seeds the files you already have on other trackers too — free ratio with no extra disk space (hardlinks).',
      effort: '~30 min',
      goals: ['speed', 'automation'],
      setup: { steps: ['Paste the service below, then run it once to create config.js and add your Prowlarr Torznab URLs and qBittorrent details.'], compose: COMPOSE['cross-seed'](c.settings, c) },
    };
  },
  'vpn-port-forwarding': (c) => {
    const priv = (c.prowlarrIndexers ?? []).some((i) => i.enable && i.privacy === 'private' && i.protocol === 'torrent');
    const v = c.overview?.vpn[0];
    if (!priv || !v || v.state !== 'running' || v.forwardedPort) return null;
    return {
      id: 'vpn-port-forwarding',
      type: 'info',
      impact: 'low',
      title: 'No port forwarding on the VPN',
      why: `${v.organization ?? 'Your VPN provider'} gives no forwarded port, and you use private trackers.`,
      benefit: 'Without an open port you can only connect out, which can lower seeding ratio. Fine for public trackers. Providers with port forwarding include ProtonVPN, AirVPN and PIA.',
      effort: 'hour+',
      goals: ['speed'],
    };
  },
  usenet: (c) => {
    if (c.stalledNoSeeds < 3 || has(c, 'sabnzbd') || has(c, 'nzbget')) return null;
    return {
      id: 'usenet',
      type: 'add',
      impact: 'low',
      title: 'Consider Usenet for hard-to-find releases',
      why: `${c.stalledNoSeeds} torrents are stalled with no seeders.`,
      benefit: 'Usenet (SABnzbd + a paid provider and indexer) downloads at full line speed, even for old releases. ControlARR support is on the roadmap.',
      effort: 'hour+',
      goals: ['speed'],
    };
  },
  // --- Media & family
  'request-app': (c) => {
    if (c.mediaUsers.length < 2 || has(c, 'overseerr') || has(c, 'jellyseerr')) return null;
    if (!c.containers || container(c, /overseerr|jellyseerr|ombi/i)) return null;
    const jf = has(c, 'jellyfin');
    return {
      id: 'request-app',
      type: 'add',
      impact: 'medium',
      title: jf ? 'Let family request shows (Jellyseerr)' : 'Let family request shows (Overseerr)',
      why: `${c.mediaUsers.length} people watch on your servers (${list(c.mediaUsers, 3)}).`,
      benefit: 'They browse and request in a friendly app; requests go straight to Sonarr/Radarr, and you can approve them from ControlARR later.',
      effort: '~10 min',
      goals: ['family', 'automation'],
      setup: { steps: ['Paste the service below and start it, then open :5055 and sign in with your media server account.'], compose: (jf ? COMPOSE.jellyseerr : COMPOSE.overseerr)(c.settings, c) },
    };
  },
  jellystat: (c) => {
    if (!has(c, 'jellyfin') || !c.containers || container(c, /jellystat/i)) return null;
    return {
      id: 'jellystat',
      type: 'add',
      impact: 'low',
      title: 'Watch statistics for Jellyfin (Jellystat)',
      why: 'Jellyfin is connected, but there is no stats tool (Tautulli does this for Plex).',
      benefit: 'History of who watched what, popular titles and transcode reasons over time.',
      effort: '~10 min',
      goals: ['monitoring'],
      setup: { steps: ['Paste both services below and start them, then open :3000 and connect Jellyfin.'], compose: COMPOSE.jellystat(c.settings, c) },
    };
  },
  bazarr: (c) => {
    if (!c.settings.goals.includes('quality') && !c.settings.goals.includes('family')) return null;
    if (has(c, 'bazarr') || !c.containers || container(c, /bazarr/i) || !(has(c, 'sonarr') || has(c, 'radarr'))) return null;
    return {
      id: 'bazarr',
      type: 'add',
      impact: 'low',
      title: 'Automatic subtitles (Bazarr)',
      why: 'No subtitle manager is running alongside Sonarr/Radarr.',
      benefit: 'Downloads matching text subtitles automatically — also avoids transcodes caused by image subtitles.',
      effort: '~10 min',
      goals: ['quality', 'family'],
      setup: { steps: ['Paste the service below, start it, then connect Sonarr and Radarr in Bazarr settings.'], compose: COMPOSE.bazarr(c.settings, c) },
    };
  },
  'uptime-kuma': (c) => {
    if (!c.containers || container(c, /uptime-?kuma/i)) return null;
    if (!c.settings.goals.includes('monitoring')) return null;
    return {
      id: 'uptime-kuma',
      type: 'add',
      impact: 'low',
      title: 'Uptime monitoring (Uptime Kuma)',
      why: 'Monitoring is one of your goals and nothing checks your services from outside the server itself.',
      benefit: 'Alerts when a site or service goes down, with history. Can send to the same Telegram chat.',
      effort: '~10 min',
      goals: ['monitoring'],
      setup: { steps: ['Paste the service below and start it, then open :3001.'], compose: COMPOSE['uptime-kuma'](c.settings, c) },
    };
  },
  // --- ControlARR itself
  'telegram-off': (c) =>
    c.telegramOn
      ? null
      : {
          id: 'telegram-off',
          type: 'fix',
          impact: 'medium',
          title: 'Turn on Telegram alerts',
          why: 'ControlARR has no alert channel yet. Browsers block push notifications on plain-HTTP LAN access.',
          benefit: 'VPN down, leaks, detached qBittorrent and failed imports reach your phone.',
          effort: 'minutes',
          goals: ['monitoring'],
          link: { label: 'Settings', to: '/settings' },
        },
  'push-events': (c) => {
    const missing = c.instances.filter((i) => i.enabled && ARR_API[i.type] && !c.pushEnabled.has(i.id));
    if (!missing.length) return null;
    return {
      id: 'push-events',
      type: 'improve',
      impact: 'low',
      title: 'Enable push events',
      why: `${list(missing.map((i) => i.name))} ${missing.length > 1 ? "don't" : "doesn't"} send events to ControlARR yet.`,
      benefit: 'Imports, grabs and health issues arrive instantly instead of on the next poll.',
      effort: 'minutes',
      goals: ['automation', 'monitoring'],
      link: { label: 'Settings', to: '/settings' },
    };
  },
  'no-agent': (c) =>
    has(c, 'agent')
      ? null
      : {
          id: 'no-agent',
          type: 'add',
          impact: 'medium',
          title: 'Turn on container control',
          why: 'Without it ControlARR cannot see container health or re-attach qBittorrent, and several Advisor checks are skipped.',
          benefit: 'Container health, safe restarts, one-tap re-attach, and better suggestions.',
          effort: '~10 min',
          goals: ['monitoring', 'automation'],
          link: { label: 'Settings', to: '/settings' },
          setup: { steps: ['Settings → Container control. If your media apps run in Docker on another machine, start a helper there and pair it with the one-time code it shows.'] },
        },
  'no-proxmox': (c) =>
    has(c, 'proxmox')
      ? null
      : {
          id: 'no-proxmox',
          type: 'add',
          impact: 'medium',
          title: 'Connect Proxmox',
          why: 'ControlARR cannot see backups, disk health, memory or reboots without it.',
          benefit: 'Unlocks backup, SMART, storage and reboot checks.',
          effort: 'minutes',
          goals: ['backups', 'monitoring'],
          link: { label: 'Settings', to: '/settings' },
          setup: { steps: ['Proxmox → Datacenter → Permissions → API Tokens → Add (uncheck Privilege Separation, or give it PVEAuditor).', 'Settings → Add service → Proxmox VE: https://192.168.1.5:8006, token as USER@REALM!TOKENID=SECRET, tick "Accept self-signed certificate".'] },
        },
  // --- Usage history (Advisor v2)
  'disk-forecast': (c) => {
    const soon = forecastDisks(c.history ?? [])
      .filter((f) => f.daysToFull !== null && f.daysToFull <= 45)
      .sort((a, b) => a.daysToFull! - b.daysToFull!);
    if (!soon.length) return null;
    const first = soon[0];
    const n = first.daysToFull!;
    return {
      id: 'disk-forecast',
      type: 'fix',
      impact: n <= 7 ? 'critical' : n <= 14 ? 'high' : 'medium',
      title: n <= 1 ? 'A disk will be full within a day' : `A disk will be full in about ${n} days`,
      why: soon.map((f) => `${diskLabel(f.path)} loses about ${gb(-f.perDay)} a day (${gb(f.free)} free, trend over ${f.samples} days), so it is full in ~${f.daysToFull} days`).slice(0, 3).join('; ') + '.',
      benefit: 'Act before downloads, imports and backups start failing: clean up, shrink media or add storage while there is still room to work.',
      effort: '~30 min',
      goals: ['space', 'monitoring'],
      setup: { steps: ['Check what grew: large new downloads, old vzdump backups, or the Recycle Bin of Sonarr/Radarr.', 'Shrink media with Tdarr (H.265) or add Maintainerr rules for watched media.', 'Plan more storage if the trend continues.'] },
    };
  },
  'vpn-recurring-drops': (c) => {
    const drops = (c.events ?? []).filter((e) => e.kind === 'vpn_down' && e.ts > c.now - 7 * 86_400_000);
    if (drops.length < 3) return null;
    const dayNames = [...new Set(drops.map((e) => WEEKDAYS[localParts(e.ts, c.settings.tz).weekday]))];
    return {
      id: 'vpn-recurring-drops',
      type: 'fix',
      impact: drops.length >= 7 ? 'high' : 'medium',
      title: 'The VPN keeps dropping',
      why: `The VPN went down ${drops.length} times in the last 7 days (${list(dayNames, 7)}).`,
      benefit: 'Every drop pauses downloads and risks traffic leaving outside the tunnel. A steadier protocol or server usually fixes it.',
      effort: '~10 min',
      goals: ['privacy', 'speed'],
      link: { label: 'VPN', to: '/vpn' },
      setup: {
        steps: [
          'If your connection sometimes drops UDP, switch Gluetun to OpenVPN over TCP: OPENVPN_PROTOCOL=tcp (or try WireGuard/NordLynx if your provider supports it).',
          'Pin a closer or less busy server: SERVER_COUNTRIES / SERVER_CITIES in the Gluetun environment.',
          'Restart only the VPN process from ControlARR (VPN → Reconnect) — never recreate Gluetun, that detaches qBittorrent.',
        ],
      },
    };
  },
  'failed-imports-growing': (c) => {
    const h = (c.history ?? []).slice(-3);
    if (h.length < 3) return null;
    const [a, b, z] = h.map((s) => s.failedImports);
    if (!(z >= 3 && z > a && b >= a && z >= b)) return null;
    return {
      id: 'failed-imports-growing',
      type: 'fix',
      impact: 'medium',
      title: 'Failed imports are piling up',
      why: `Blocked or failed imports went from ${a} to ${z} over the last ${h.length} days.`,
      benefit: 'Stuck imports keep files in the download folder, use disk space twice and never reach your media server.',
      effort: 'minutes',
      goals: ['automation'],
      link: { label: 'Downloads', to: '/downloads' },
    };
  },
  'stalled-persistent': (c) => {
    const h = (c.history ?? []).filter((s) => s.ts > c.now - 4 * 86_400_000).slice(-3);
    if (h.length < 3 || !h.every((s) => s.stalled >= 3)) return null;
    return {
      id: 'stalled-persistent',
      type: 'improve',
      impact: 'low',
      title: 'Torrents stay stalled for days',
      why: `${h.map((s) => s.stalled).join(', ')} stalled torrents on each of the last ${h.length} days.`,
      benefit: 'Remove and blocklist dead releases so Sonarr/Radarr search for another one, instead of waiting forever.',
      effort: 'minutes',
      goals: ['speed', 'automation'],
      link: { label: 'Downloads', to: '/downloads' },
      setup: { steps: ['Downloads → filter Stalled → check seeds.', 'For releases with no seeds: Queue → Remove + blocklist, then search again.'] },
    };
  },
};

export function score(d: Draft, goals: Goal[]): number {
  const goalHit = d.goals.some((g) => goals.includes(g));
  return Math.round(IMPACT[d.impact] * TYPE_BONUS[d.type] * (goalHit ? 1.5 : 1));
}

/** Evaluate all rules against a context. Pure: easy to test. */
export function evaluate(ctx: AdvisorContext, statuses: Record<string, { status: Suggestion['status']; until?: number }>): Suggestion[] {
  const out: Suggestion[] = [];
  for (const rule of Object.values(RULES)) {
    let r: ReturnType<Rule>;
    try {
      r = rule(ctx);
    } catch {
      continue; // one bad rule never breaks the Advisor
    }
    for (const d of r ? (Array.isArray(r) ? r : [r]) : []) {
      const st = statuses[d.id];
      const snoozed = st?.status === 'snoozed' && (st.until ?? 0) > ctx.now;
      out.push({ ...d, score: score(d, ctx.settings.goals), status: st && (st.status !== 'snoozed' || snoozed) ? st.status : 'open', snoozedUntil: snoozed ? st!.until : undefined });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

// ---------------------------------------------------------------- service

export class AdvisorService {
  private cache?: { at: number; value: Promise<AdvisorResponse> };
  private slow = new Map<string, { at: number; value: unknown }>();

  constructor(
    private store: Store,
    private up: Upstream,
    private monitor: Monitor,
    private overview: OverviewService,
  ) {}

  invalidate() {
    this.cache = undefined;
  }

  private async memo<T>(key: string, ttl: number, fn: () => Promise<T>): Promise<T> {
    const hit = this.slow.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.value as T;
    const value = await fn();
    this.slow.set(key, { at: Date.now(), value });
    return value;
  }

  async context(): Promise<AdvisorContext> {
    const instances = this.store.list().filter((i) => i.enabled);
    const of = (t: string) => instances.filter((i) => i.type === t);
    const safe = <T>(p: Promise<T>) => p.catch(() => undefined);
    const agent = of('agent')[0];
    const prowlarr = of('prowlarr')[0];
    const [overview, homelab, media, containers, prowlarrIndexers, customFormats, queues] = await Promise.all([
      safe(this.overview.build()),
      safe(this.overview.homelab()),
      safe(this.overview.media()),
      agent ? safe(this.up.json<AgentContainer[]>(agent, '/v1/containers', { timeoutMs: 8000 })) : Promise.resolve(undefined),
      prowlarr ? safe(this.memo(`idx:${prowlarr.id}`, 300_000, () => this.up.json<ProwlarrIndexer[]>(prowlarr, '/api/v1/indexer'))) : Promise.resolve(undefined),
      Promise.all(
        [...of('sonarr'), ...of('radarr')].map(async (i) => ({
          name: i.name,
          count: (await safe(this.memo(`cf:${i.id}`, 3_600_000, () => this.up.json<unknown[]>(i, '/api/v3/customformat'))))?.length ?? -1,
        })),
      ),
      Promise.all(
        [...of('sonarr'), ...of('radarr'), ...of('lidarr')].map((i) =>
          safe(this.up.json<{ records: QueueItem[] }>(i, `${ARR_API[i.type]}/queue?page=1&pageSize=100`, { timeoutMs: 8000 })),
        ),
      ),
    ]);
    const torrents = [...this.monitor.qbit.values()].flatMap((s) => [...s.torrents.values()]);
    const obs = this.store.observations();
    const notify = this.store.notifyConfig();
    return {
      now: Date.now(),
      instances,
      overview,
      homelab,
      media: media ?? [],
      containers,
      prowlarrIndexers,
      customFormats: customFormats.filter((x) => x.count >= 0),
      queueMessages: queues.flatMap((q) => q?.records ?? []).flatMap((r) => [...(r.statusMessages ?? []).flatMap((m) => m.messages), r.errorMessage ?? ''].filter(Boolean)),
      stalledNoSeeds: torrents.filter((t) => t.state === 'stalledDL' && t.num_seeds === 0).length,
      mediaUsers: Object.keys(obs.mediaUsers),
      transcodes30d: obs.transcodes.filter((t) => t > Date.now() - 30 * 86_400_000).length,
      telegramOn: Boolean(notify.enabled && notify.token && notify.chatId),
      pushEnabled: this.store.pushEnabled(),
      settings: this.store.advisorSettings(),
      history: this.store.kvGet<UsageSample[]>(HISTORY_KEY, []),
      events: this.store.listEvents(300),
      stalledNow: torrents.filter((t) => t.state === 'stalledDL').length,
      failedImportsNow: queues
        .flatMap((q) => q?.records ?? [])
        .filter((r) => (r.trackedDownloadStatus === 'warning' || r.trackedDownloadStatus === 'error') && /import|failedPending/i.test(r.trackedDownloadState ?? '')).length,
    };
  }

  /**
   * Daily usage snapshot (Advisor v2). Adds today's sample if there is none yet and refreshes the
   * per-day counts. Persists only when something changed. Returns the stored history.
   */
  async snapshot(now = Date.now()): Promise<UsageSample[]> {
    const tz = this.store.advisorSettings().tz;
    const day = localParts(now, tz).day;
    const before = this.store.kvGet<UsageSample[]>(HISTORY_KEY, []);
    let today: UsageSample | null = null;
    if (!before.some((s) => s.day === day)) {
      const ctx = await this.context();
      today = { day, ts: now, disks: diskSnapshot(ctx), stalled: ctx.stalledNow ?? 0, failedImports: ctx.failedImportsNow ?? 0, vpnDrops: 0, transcodes: 0 };
    }
    const after = updateHistory(before, today, this.store.listEvents(300), this.store.observations().transcodes, tz, now);
    if (JSON.stringify(after) !== JSON.stringify(before)) {
      this.store.kvSet(HISTORY_KEY, after);
      this.invalidate();
    }
    return after;
  }

  history(): AdvisorHistoryResponse {
    const samples = this.store.kvGet<UsageSample[]>(HISTORY_KEY, []);
    return { samples, forecasts: forecastDisks(samples) };
  }

  async get(): Promise<AdvisorResponse> {
    if (this.cache && Date.now() - this.cache.at < 60_000) return this.cache.value;
    const value = this.context().then((ctx) => ({ generatedAt: ctx.now, settings: ctx.settings, suggestions: evaluate(ctx, this.store.suggestionStatuses()) }));
    this.cache = { at: Date.now(), value };
    value.catch(() => (this.cache = undefined));
    return value;
  }
}
