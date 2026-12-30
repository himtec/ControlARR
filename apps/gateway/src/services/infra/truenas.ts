import type { TruenasAlert, TruenasPool, TruenasSummary } from '@controlarr/shared';
import type { Instance } from '../../store';
import { UpstreamError, type Upstream } from '../../upstream';
import { base, failure, num, str } from './util';

/**
 * TrueNAS REST API v2.0. It is deprecated since TrueNAS 25.04 in favour of JSON-RPC 2.0 over a
 * WebSocket and is planned to be removed; this adapter is best-effort and says so when it is gone.
 */
export const restPrefix = (inst: Instance) => (/\/api\/v2\.0\/?$/.test(inst.baseUrl) ? '' : '/api/v2.0');

const REMOVED_HINT = 'This TrueNAS version no longer answers the REST API (/api/v2.0). ControlARR does not speak the newer JSON-RPC WebSocket API yet.';

interface RawInfo {
  version?: string;
  hostname?: string;
  uptime_seconds?: number;
  physmem?: number;
  model?: string;
  system_product?: string;
}

interface RawPool {
  name?: string;
  status?: string;
  healthy?: boolean;
  size?: number;
  allocated?: number;
  free?: number;
  scan?: { function?: string; state?: string; end_time?: { $date?: number } | null } | null;
}

interface RawAlert {
  uuid?: string;
  id?: string;
  level?: string;
  formatted?: string | null;
  text?: string;
  dismissed?: boolean;
  datetime?: { $date?: number } | number;
}

const LEVEL: Record<string, TruenasAlert['severity']> = {
  INFO: 'info',
  NOTICE: 'info',
  WARNING: 'warn',
  ERROR: 'err',
  CRITICAL: 'err',
  ALERT: 'err',
  EMERGENCY: 'err',
};

export function normalisePools(raw: unknown): TruenasPool[] {
  return ((Array.isArray(raw) ? raw : []) as RawPool[]).map((p) => {
    const scrubEnd = p.scan?.function === 'SCRUB' && p.scan?.state === 'FINISHED' ? num(p.scan.end_time?.$date) : undefined;
    return {
      name: p.name ?? '?',
      status: p.status ?? 'UNKNOWN',
      healthy: p.healthy ?? p.status === 'ONLINE',
      size: num(p.size),
      allocated: num(p.allocated),
      free: num(p.free),
      lastScrub: scrubEnd ? new Date(scrubEnd).toISOString() : undefined,
    };
  });
}

export function normaliseAlerts(raw: unknown): TruenasAlert[] {
  const rank = { err: 0, warn: 1, info: 2 };
  return ((Array.isArray(raw) ? raw : []) as RawAlert[])
    .filter((a) => !a.dismissed)
    .map((a) => {
      const level = (a.level ?? 'INFO').toUpperCase();
      const at = typeof a.datetime === 'number' ? a.datetime : num(a.datetime?.$date);
      return {
        id: a.uuid ?? a.id ?? `${level}-${at}`,
        level,
        severity: LEVEL[level] ?? 'info',
        text: (a.formatted ?? a.text ?? 'Alert').replace(/<[^>]+>/g, '').trim(),
        at,
      };
    })
    .sort((a, b) => rank[a.severity] - rank[b.severity] || (b.at ?? 0) - (a.at ?? 0));
}

export async function truenasInfo(up: Upstream, inst: Instance): Promise<RawInfo> {
  try {
    return await up.json<RawInfo>(inst, `${restPrefix(inst)}/system/info`, { timeoutMs: 10_000 });
  } catch (err) {
    if (err instanceof UpstreamError && (err.status === 404 || err.status === 410)) throw new UpstreamError('REST API not available', err.status, REMOVED_HINT);
    throw err;
  }
}

export async function truenasSummary(up: Upstream, inst: Instance): Promise<TruenasSummary> {
  const b = { ...base(inst), pools: [], alerts: [], diskTemps: [] };
  const p = restPrefix(inst);
  try {
    const info = await truenasInfo(up, inst);
    const [pools, alerts, temps] = await Promise.all([
      up.json<unknown>(inst, `${p}/pool`),
      up.json<unknown>(inst, `${p}/alert/list`).catch(() => []),
      // Best effort: POST /disk/temperatures {names: []} → { sda: 34, ... } on SCALE 22–24.
      up
        .json<Record<string, number | null>>(inst, `${p}/disk/temperatures`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ names: [] }), timeoutMs: 10_000 })
        .catch(() => ({}) as Record<string, number | null>),
    ]);
    return {
      ...b,
      reachable: true,
      version: str(info.version),
      hostname: str(info.hostname),
      model: str(info.system_product) ?? str(info.model),
      uptimeSeconds: num(info.uptime_seconds),
      memory: num(info.physmem),
      pools: normalisePools(pools),
      alerts: normaliseAlerts(alerts),
      diskTemps: Object.entries(temps && typeof temps === 'object' ? temps : {})
        .filter(([, v]) => typeof v === 'number' && v > 0)
        .map(([disk, v]) => ({ disk, celsius: Math.round(v as number) }))
        .sort((a, b) => a.disk.localeCompare(b.disk)),
    };
  } catch (err) {
    const f = failure(err);
    if (/Unauthorised|Forbidden/.test(f.error)) f.hint = 'Create an API key in TrueNAS (user menu → API Keys).';
    return { ...b, ...f };
  }
}
