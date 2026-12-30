/** Gathers the inputs for the Pipeline view from every connected service (defensively). */
import type { HistoryRecord, MediaServerSummary, Paged, PipelineResponse, QueueItem, Torrent } from '@controlarr/shared';
import type { Instance, Store } from '../../store';
import type { Upstream } from '../../upstream';
import type { Monitor } from '../../monitor';
import type { OverviewService } from '../../overview';
import { buildPipeline, type ArrApp, type ArrSource, type BazarrWanted, type SeerrRequest } from './match';

const INCLUDES: Record<ArrApp, string> = {
  sonarr: 'includeSeries=true&includeEpisode=true',
  radarr: 'includeMovie=true',
  lidarr: 'includeArtist=true&includeAlbum=true',
};
const PREFIX: Record<ArrApp, string> = { sonarr: '/api/v3', radarr: '/api/v3', lidarr: '/api/v1' };

interface BazarrRow {
  sonarrEpisodeId?: number;
  radarrId?: number;
  missing_subtitles?: Array<{ name?: string; code2?: string } | string>;
}

const langs = (r: BazarrRow) => (r.missing_subtitles ?? []).map((m) => (typeof m === 'string' ? m : (m.code2 ?? m.name ?? '?'))).filter(Boolean);

export class PipelineService {
  private cache = new Map<string, { at: number; value: Promise<unknown> }>();

  constructor(
    private store: Store,
    private up: Upstream,
    private monitor: Monitor,
    private overview: OverviewService,
  ) {}

  private memo<T>(key: string, ttl: number, fn: () => Promise<T>): Promise<T> {
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < ttl) return hit.value as Promise<T>;
    const value = fn();
    this.cache.set(key, { at: Date.now(), value });
    value.catch(() => this.cache.delete(key));
    return value;
  }

  private async arr(inst: Instance, app: ArrApp): Promise<ArrSource> {
    const p = PREFIX[app];
    const [history, queue] = await Promise.all([
      this.memo(`h:${inst.id}`, 30_000, () =>
        this.up.json<Paged<HistoryRecord>>(inst, `${p}/history?page=1&pageSize=150&sortKey=date&sortDirection=descending&${INCLUDES[app]}`, { timeoutMs: 10_000 }),
      ),
      this.memo(`q:${inst.id}`, 8_000, () => this.up.json<Paged<QueueItem>>(inst, `${p}/queue?page=1&pageSize=100&${INCLUDES[app]}`, { timeoutMs: 10_000 })),
    ]);
    return { instanceId: inst.id, app, history: history.records ?? [], queue: queue.records ?? [] };
  }

  private async requests(list: Instance[]): Promise<{ source: string; list: SeerrRequest[] } | null> {
    if (!list.length) return null;
    const all = await Promise.all(
      list.map((i) =>
        this.memo(`r:${i.id}`, 60_000, () => this.up.json<{ results?: SeerrRequest[] }>(i, '/api/v1/request?take=50&sort=added', { timeoutMs: 8000 }))
          .then((r) => r.results ?? [])
          .catch(() => [] as SeerrRequest[]),
      ),
    );
    return { source: list.map((i) => i.name).join(' / '), list: all.flat() };
  }

  private async bazarr(inst: Instance | undefined): Promise<BazarrWanted | null | 'error'> {
    if (!inst) return null;
    try {
      const [eps, movies] = await Promise.all([
        this.memo(`be:${inst.id}`, 120_000, () => this.up.json<{ data?: BazarrRow[] }>(inst, '/api/episodes/wanted?start=0&length=500', { timeoutMs: 8000 })),
        this.memo(`bm:${inst.id}`, 120_000, () => this.up.json<{ data?: BazarrRow[] }>(inst, '/api/movies/wanted?start=0&length=500', { timeoutMs: 8000 })),
      ]);
      const out: BazarrWanted = { episodes: new Map(), movies: new Map() };
      for (const r of eps.data ?? []) if (r.sonarrEpisodeId) out.episodes.set(r.sonarrEpisodeId, langs(r));
      for (const r of movies.data ?? []) if (r.radarrId) out.movies.set(r.radarrId, langs(r));
      return out;
    } catch {
      return 'error';
    }
  }

  async get(limit: number): Promise<PipelineResponse> {
    const all = this.store.list().filter((i) => i.enabled);
    const of = (...types: string[]) => all.filter((i) => types.includes(i.type));
    const errors: string[] = [];
    const arrs = (
      await Promise.all(
        of('sonarr', 'radarr', 'lidarr').map((i) =>
          this.arr(i, i.type as ArrApp).catch(() => {
            errors.push(i.name);
            return undefined;
          }),
        ),
      )
    ).filter((x): x is ArrSource => Boolean(x));
    const mediaServers = of('plex', 'jellyfin');
    const [requests, bazarr, media] = await Promise.all([
      this.requests(of('overseerr', 'jellyseerr')),
      this.bazarr(of('bazarr')[0]),
      mediaServers.length
        ? this.overview
            .media()
            .then((m) => m.filter((s) => s.server !== 'audiobookshelf'))
            .catch(() => [] as MediaServerSummary[])
        : Promise.resolve(null),
    ]);
    const torrents = new Map<string, Torrent>();
    for (const s of this.monitor.qbit.values()) for (const [h, tor] of s.torrents) torrents.set(h.toLowerCase(), tor);
    const items = buildPipeline({ now: Date.now(), arrs, torrents, requests, bazarr, media, limit });
    return {
      generatedAt: Date.now(),
      items,
      sources: { requests: Boolean(requests), subtitles: bazarr !== null, mediaServers: media !== null, downloadClient: of('qbittorrent').length > 0 },
      errors,
    };
  }
}
