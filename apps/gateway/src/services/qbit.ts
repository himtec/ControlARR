import {
  matchesFilter,
  type DownloadSummary,
  type Torrent,
} from '@controlarr/shared';
import type { Instance } from '../store';
import type { Upstream } from '../upstream';

export interface ServerState {
  dl_info_speed?: number;
  up_info_speed?: number;
  dl_rate_limit?: number;
  up_rate_limit?: number;
  use_alt_speed_limits?: boolean;
  connection_status?: string;
  last_external_address_v4?: string;
  last_external_address_v6?: string;
  [k: string]: unknown;
}

interface MainData {
  rid: number;
  full_update?: boolean;
  torrents?: Record<string, Partial<Torrent>>;
  torrents_removed?: string[];
  server_state?: ServerState;
}

const HISTORY_MS = 15 * 60 * 1000;

/**
 * Keeps an incremental mirror of qBittorrent state via /api/v2/sync/maindata.
 * Each poll only transfers what changed since the last `rid`.
 */
export class QbitSync {
  rid = 0;
  torrents = new Map<string, Torrent>();
  server: ServerState = {};
  history: Array<[number, number, number]> = [];
  lastOk = 0;
  lastError?: string;
  private initialised = false;

  constructor(public instanceId: string) {}

  /** Returns torrents that finished downloading during this poll. */
  async poll(up: Upstream, inst: Instance): Promise<Torrent[]> {
    let data: MainData;
    try {
      data = await up.json<MainData>(inst, `/api/v2/sync/maindata?rid=${this.rid}`, { timeoutMs: 8000 });
    } catch (err) {
      this.lastError = (err as Error).message;
      throw err;
    }
    const finished: Torrent[] = [];
    if (data.full_update) {
      const fresh = new Map<string, Torrent>();
      for (const [hash, t] of Object.entries(data.torrents ?? {})) {
        const prev = this.torrents.get(hash);
        const next = { ...(t as Torrent), hash };
        if (this.initialised && prev && prev.progress < 1 && next.progress >= 1) finished.push(next);
        fresh.set(hash, next);
      }
      this.torrents = fresh;
      this.server = { ...(data.server_state ?? {}) };
    } else {
      for (const [hash, patch] of Object.entries(data.torrents ?? {})) {
        const prev = this.torrents.get(hash);
        const next = { ...(prev ?? ({} as Torrent)), ...patch, hash } as Torrent;
        if (this.initialised && prev && prev.progress < 1 && next.progress >= 1) finished.push(next);
        this.torrents.set(hash, next);
      }
      for (const h of data.torrents_removed ?? []) this.torrents.delete(h);
      Object.assign(this.server, data.server_state ?? {});
    }
    this.rid = data.rid;
    this.initialised = true;
    this.lastOk = Date.now();
    this.lastError = undefined;
    const now = Date.now();
    this.history.push([now, this.server.dl_info_speed ?? 0, this.server.up_info_speed ?? 0]);
    while (this.history.length && this.history[0][0] < now - HISTORY_MS) this.history.shift();
    return finished;
  }

  externalIp(): string | undefined {
    const v4 = this.server.last_external_address_v4;
    return typeof v4 === 'string' && v4 ? v4 : undefined;
  }

  summary(inst: Instance, staleMs: number): DownloadSummary {
    const list = [...this.torrents.values()];
    const fresh = Date.now() - this.lastOk < staleMs;
    return {
      instanceId: inst.id,
      name: inst.name,
      reachable: fresh,
      error: fresh ? undefined : (this.lastError ?? 'No data yet'),
      dlSpeed: fresh ? (this.server.dl_info_speed ?? 0) : 0,
      upSpeed: fresh ? (this.server.up_info_speed ?? 0) : 0,
      dlLimit: this.server.dl_rate_limit ?? 0,
      upLimit: this.server.up_rate_limit ?? 0,
      altSpeed: Boolean(this.server.use_alt_speed_limits),
      connection: this.server.connection_status,
      counts: {
        total: list.length,
        downloading: list.filter((t) => matchesFilter(t, 'downloading')).length,
        seeding: list.filter((t) => matchesFilter(t, 'seeding')).length,
        paused: list.filter((t) => matchesFilter(t, 'paused')).length,
        errored: list.filter((t) => matchesFilter(t, 'errored')).length,
        stalled: list.filter((t) => matchesFilter(t, 'stalled')).length,
      },
      history: this.history.slice(-300),
    };
  }
}
