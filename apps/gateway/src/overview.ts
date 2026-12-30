import { isArrType, type HealthSummary, type MediaServerSummary, type Overview, type RecentItem, type UpcomingItem } from '@controlarr/shared';
import type { Store } from './store';
import type { Upstream } from './upstream';
import type { Monitor } from './monitor';
import { health, recentImports, upcoming } from './services/arr';
import { mediaSummary } from './services/media';
import { proxmoxSummary } from './services/proxmox';
import { cloudflareSummary, immichSummary, tdarrSummary } from './services/homelab';
import type { HomelabSummary } from '@controlarr/shared';

interface Cached<T> {
  at: number;
  value: Promise<T>;
}

/** Small TTL memo so many open tabs don't multiply load on the *arr apps. */
class Memo {
  private map = new Map<string, Cached<unknown>>();
  get<T>(key: string, ttlMs: number, fn: () => Promise<T>): Promise<T> {
    const hit = this.map.get(key) as Cached<T> | undefined;
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;
    const value = fn();
    this.map.set(key, { at: Date.now(), value });
    value.catch(() => this.map.delete(key));
    return value;
  }
  clear() {
    this.map.clear();
  }
}

export class OverviewService {
  private memo = new Memo();

  constructor(
    private store: Store,
    private up: Upstream,
    private monitor: Monitor,
    private staleMs: number,
  ) {}

  invalidate() {
    this.memo.clear();
  }

  /** Now playing + recently added for every Plex/Jellyfin server. */
  async media(): Promise<MediaServerSummary[]> {
    const servers = this.store.list().filter((i) => i.enabled && (i.type === 'plex' || i.type === 'jellyfin' || i.type === 'audiobookshelf'));
    const list = await Promise.all(servers.map((s) => this.memo.get(`media:${s.id}`, 4000, () => mediaSummary(this.up, s))));
    // Remember who watches and how often things transcode (inputs for the Advisor).
    const sessions = list.flatMap((m) => m.sessions).filter((s) => s.server !== 'audiobookshelf');
    const fresh = sessions.filter((s) => !this.seenSessions.has(`${s.instanceId}:${s.id}`));
    for (const s of sessions) this.seenSessions.add(`${s.instanceId}:${s.id}`);
    if (this.seenSessions.size > 5000) this.seenSessions.clear();
    this.store.observeMedia([...new Set(sessions.map((s) => s.user))], fresh.filter((s) => s.decision === 'transcode').length);
    return list;
  }

  private seenSessions = new Set<string>();

  /** Proxmox, Tdarr, Immich and Cloudflare in one call (cached 15 s). */
  async homelab(): Promise<HomelabSummary> {
    const all = this.store.list().filter((i) => i.enabled);
    const of = (t: string) => all.filter((i) => i.type === t);
    const [proxmox, tdarr, immich, cloudflare] = await Promise.all([
      Promise.all(of('proxmox').map((i) => this.memo.get(`pve:${i.id}`, 15_000, () => proxmoxSummary(this.up, i, this.store)))),
      Promise.all(of('tdarr').map((i) => this.memo.get(`tdarr:${i.id}`, 15_000, () => tdarrSummary(this.up, i)))),
      Promise.all(of('immich').map((i) => this.memo.get(`immich:${i.id}`, 30_000, () => immichSummary(this.up, i)))),
      Promise.all(of('cloudflare').map((i) => this.memo.get(`cf:${i.id}`, 120_000, () => cloudflareSummary(this.up, i)))),
    ]);
    return { generatedAt: Date.now(), proxmox, tdarr, immich, cloudflare };
  }

  async build(): Promise<Overview> {
    const all = this.store.list().filter((i) => i.enabled);
    const arrs = all.filter((i) => i.type === 'sonarr' || i.type === 'radarr' || i.type === 'lidarr' || i.type === 'readarr');
    const healthOf = all.filter((i) => isArrType(i.type));
    const gluetuns = this.store.list('gluetun').filter((i) => i.enabled);
    const qbits = this.store.list('qbittorrent').filter((i) => i.enabled);

    const [up, recent, healthList, vpn] = await Promise.all([
      Promise.all(
        arrs.map((i) => this.memo.get(`up:${i.id}`, 60_000, () => upcoming(this.up, i)).catch(() => [] as UpcomingItem[])),
      ),
      Promise.all(
        arrs.map((i) =>
          this.memo.get(`recent:${i.id}`, 60_000, () => recentImports(this.up, i)).catch(() => [] as RecentItem[]),
        ),
      ),
      Promise.all(healthOf.map((i) => this.memo.get<HealthSummary>(`health:${i.id}`, 30_000, () => health(this.up, i)))),
      Promise.all(
        gluetuns.map((g) => {
          const cached = this.monitor.vpn.get(g.id);
          return cached && Date.now() - cached.checkedAt < this.staleMs ? cached : this.monitor.summarise(g);
        }),
      ),
    ]);

    return {
      generatedAt: Date.now(),
      vpn,
      downloads: qbits.map((q) => this.monitor.syncFor(q).summary(q, this.staleMs)),
      upcoming: up.flat().sort((a, b) => a.date.localeCompare(b.date)),
      recent: recent
        .flat()
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, 16),
      health: healthList,
    };
  }
}
