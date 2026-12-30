import type { AutobrrFilter, AutobrrNetwork, AutobrrRelease, AutobrrReleaseStatus, AutobrrSummary } from '@controlarr/shared';
import type { Instance } from '../../store';
import type { Upstream } from '../../upstream';
import { base, failure, num, str } from './util';

// Shapes from autobrr's web API (v1.x). Fields differ between releases, so everything is optional.

interface RawFilter {
  id?: number;
  name?: string;
  enabled?: boolean;
  priority?: number;
  updated_at?: string;
  indexers?: Array<{ name?: string; identifier?: string }> | null;
  actions_count?: number;
  actions?: unknown[] | null;
}

export function normaliseFilters(raw: unknown): AutobrrFilter[] {
  const list = (Array.isArray(raw) ? raw : []) as RawFilter[];
  return list
    .filter((f) => typeof f.id === 'number')
    .map((f) => ({
      id: f.id!,
      name: f.name ?? `Filter ${f.id}`,
      enabled: Boolean(f.enabled),
      priority: num(f.priority),
      indexers: (f.indexers ?? []).map((i) => i.name ?? i.identifier ?? '').filter(Boolean),
      actions: num(f.actions_count) ?? (Array.isArray(f.actions) ? f.actions.length : undefined),
      updatedAt: str(f.updated_at),
    }))
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || (b.priority ?? 0) - (a.priority ?? 0) || a.name.localeCompare(b.name));
}

interface RawAction {
  action?: string;
  type?: string;
  client?: string;
  status?: string;
  rejections?: string[] | null;
}

interface RawRelease {
  id?: number;
  filter_status?: string;
  rejections?: string[] | null;
  indexer?: string | { name?: string; identifier?: string };
  filter?: string;
  protocol?: string;
  timestamp?: string;
  name?: string;
  torrent_name?: string;
  title?: string;
  size?: number;
  action_status?: RawAction[] | null;
}

/** Autobrr statuses: FILTER_APPROVED/REJECTED/PENDING/ERROR and PUSH_APPROVED/REJECTED/ERROR/PENDING. */
export function releaseStatus(s: string | undefined): AutobrrReleaseStatus {
  const v = (s ?? '').toUpperCase();
  if (v.endsWith('APPROVED')) return 'approved';
  if (v.endsWith('REJECTED')) return 'rejected';
  if (v.endsWith('ERROR')) return 'error';
  if (v.endsWith('PENDING')) return 'pending';
  return 'unknown';
}

export function normaliseReleases(raw: unknown): AutobrrRelease[] {
  const list = ((raw as { data?: unknown })?.data ?? raw) as RawRelease[];
  if (!Array.isArray(list)) return [];
  return list
    .filter((r) => typeof r.id === 'number')
    .map((r) => {
      const actions = (r.action_status ?? []).map((a) => ({ name: a.action ?? a.type ?? 'action', client: str(a.client), status: releaseStatus(a.status) }));
      const actionReasons = (r.action_status ?? []).flatMap((a) => a.rejections ?? []);
      let status = releaseStatus(r.filter_status);
      // A release can pass the filter but be refused by the download client (e.g. Sonarr says no).
      if (status === 'approved' && actions.length && actions.every((a) => a.status === 'rejected')) status = 'rejected';
      if (actions.some((a) => a.status === 'error')) status = 'error';
      return {
        id: r.id!,
        title: r.torrent_name ?? r.name ?? r.title ?? `Release ${r.id}`,
        indexer: typeof r.indexer === 'string' ? str(r.indexer) : (r.indexer?.name ?? r.indexer?.identifier),
        filter: str(r.filter),
        protocol: str(r.protocol),
        size: num(r.size) || undefined,
        timestamp: str(r.timestamp),
        status,
        reasons: [...(r.rejections ?? []), ...actionReasons].filter(Boolean).slice(0, 6),
        actions,
      };
    });
}

interface RawChannel {
  name?: string;
  enabled?: boolean;
  monitoring?: boolean;
  last_announce?: string;
}

interface RawNetwork {
  id?: number;
  name?: string;
  server?: string;
  port?: number;
  enabled?: boolean;
  connected?: boolean;
  healthy?: boolean;
  connected_since?: string;
  current_nick?: string;
  nick?: string;
  connection_errors?: string[] | null;
  channels?: RawChannel[] | null;
  // Secrets the API also returns (pass, nickserv.password, invite_command…) are deliberately not read.
}

const zeroTime = (s?: string) => (s && !s.startsWith('0001-') ? s : undefined);

export function normaliseNetworks(raw: unknown): AutobrrNetwork[] {
  const list = (Array.isArray(raw) ? raw : []) as RawNetwork[];
  return list
    .filter((n) => typeof n.id === 'number')
    .map((n) => ({
      id: n.id!,
      name: n.name ?? n.server ?? `Network ${n.id}`,
      server: [n.server, n.port].filter(Boolean).join(':'),
      enabled: Boolean(n.enabled),
      connected: Boolean(n.connected),
      healthy: Boolean(n.healthy),
      connectedSince: zeroTime(n.connected_since),
      nick: str(n.current_nick) ?? str(n.nick),
      errors: (n.connection_errors ?? []).filter(Boolean).slice(0, 5),
      channels: (n.channels ?? []).map((c) => ({ name: c.name ?? '?', enabled: Boolean(c.enabled), monitoring: Boolean(c.monitoring), lastAnnounce: zeroTime(c.last_announce) })),
    }));
}

export async function autobrrVersion(up: Upstream, inst: Instance): Promise<string | undefined> {
  const c = await up.json<{ version?: string }>(inst, '/api/config', { timeoutMs: 8000 });
  return str(c?.version);
}

export async function autobrrSummary(up: Upstream, inst: Instance): Promise<AutobrrSummary> {
  const b = { ...base(inst), filters: [], releases: [], networks: [] };
  try {
    const [version, filters, releases, irc] = await Promise.all([
      autobrrVersion(up, inst).catch(() => undefined),
      up.json<unknown>(inst, '/api/filters'),
      up.json<unknown>(inst, '/api/release?limit=50').catch(() => []),
      up.json<unknown>(inst, '/api/irc').catch(() => []),
    ]);
    return { ...b, reachable: true, version, filters: normaliseFilters(filters), releases: normaliseReleases(releases), networks: normaliseNetworks(irc) };
  } catch (err) {
    const f = failure(err);
    if (/Unauthorised|Forbidden/.test(f.error)) f.hint = 'Create an API key in Autobrr (Settings → API keys).';
    return { ...b, ...f };
  }
}

export async function autobrrSetFilter(up: Upstream, inst: Instance, id: number, enabled: boolean): Promise<void> {
  await up.text(inst, `/api/filters/${id}/enabled`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }) });
}
