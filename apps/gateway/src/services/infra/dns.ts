import type { DnsSummary } from '@controlarr/shared';
import type { Instance } from '../../store';
import type { Upstream } from '../../upstream';
import { base, failure, num, str } from './util';

const JSON_HDR = { 'Content-Type': 'application/json' };

// ---------------------------------------------------------------- Pi-hole v6 (/api, session via X-FTL-SID)

export interface PiholeStatsSummary {
  queries?: { total?: number; blocked?: number; percent_blocked?: number; unique_domains?: number };
  clients?: { active?: number; total?: number };
  gravity?: { domains_being_blocked?: number; last_update?: number };
}

export interface PiholeBlocking {
  /** "enabled" | "disabled" | "failed" | "unknown" */
  blocking?: string;
  /** Seconds until blocking flips back (null when no timer). */
  timer?: number | null;
}

export function piholeSummary(inst: Instance, stats: PiholeStatsSummary, blocking: PiholeBlocking, version?: string, now = Date.now()): DnsSummary {
  const q = stats.queries ?? {};
  const total = num(q.total);
  const blocked = num(q.blocked);
  const pct = num(q.percent_blocked) ?? (total && blocked !== undefined ? (blocked / total) * 100 : undefined);
  const on = blocking.blocking === 'enabled' ? true : blocking.blocking === 'disabled' ? false : undefined;
  const timer = num(blocking.timer);
  return {
    ...base(inst),
    type: 'pihole',
    reachable: true,
    version,
    blocking: on,
    resumesAt: on === false && timer && timer > 0 ? now + Math.round(timer * 1000) : undefined,
    queries: total,
    blocked,
    blockedPercent: pct !== undefined ? Math.round(pct * 10) / 10 : undefined,
    listSize: num(stats.gravity?.domains_being_blocked),
    clients: num(stats.clients?.active),
  };
}

async function piholeVersion(up: Upstream, inst: Instance): Promise<string | undefined> {
  // v6: { version: { core: { local: { version } }, ftl: { local: { version } } } } — shape varies a little by release.
  const v = await up.json<{ version?: { core?: { local?: { version?: string } }; ftl?: { local?: { version?: string } } } }>(inst, '/api/info/version').catch(() => undefined);
  return str(v?.version?.core?.local?.version) ?? str(v?.version?.ftl?.local?.version);
}

export async function piholeRead(up: Upstream, inst: Instance): Promise<DnsSummary> {
  try {
    const [stats, blocking, version] = await Promise.all([
      up.json<PiholeStatsSummary>(inst, '/api/stats/summary'),
      up.json<PiholeBlocking>(inst, '/api/dns/blocking'),
      piholeVersion(up, inst),
    ]);
    return piholeSummary(inst, stats, blocking, version);
  } catch (err) {
    const f = failure(err);
    if (/Not found/.test(f.error)) f.hint = 'ControlARR needs Pi-hole v6 (the /api endpoints). Pi-hole v5 is not supported.';
    return { ...base(inst), type: 'pihole', ...f };
  }
}

/** enabled=false + seconds = pause for a while; enabled=true resumes now. */
export async function piholeSetBlocking(up: Upstream, inst: Instance, enabled: boolean, seconds?: number): Promise<void> {
  await up.json(inst, '/api/dns/blocking', { method: 'POST', headers: JSON_HDR, body: JSON.stringify({ blocking: enabled, timer: enabled ? null : (seconds ?? null) }) });
}

// ---------------------------------------------------------------- AdGuard Home (/control, basic auth)

export interface AdguardStatus {
  version?: string;
  running?: boolean;
  protection_enabled?: boolean;
  /** Milliseconds left until protection turns back on (v0.107.25+). */
  protection_disabled_duration?: number;
}

export interface AdguardStats {
  num_dns_queries?: number;
  num_blocked_filtering?: number;
  num_replaced_safebrowsing?: number;
  num_replaced_parental?: number;
  num_replaced_safesearch?: number;
}

export function adguardSummary(inst: Instance, status: AdguardStatus, stats: AdguardStats, now = Date.now()): DnsSummary {
  const total = num(stats.num_dns_queries);
  // "Blocked" in AdGuard's dashboard = filtering + safe browsing + parental control (safe search is a rewrite, not a block).
  const parts = [stats.num_blocked_filtering, stats.num_replaced_safebrowsing, stats.num_replaced_parental].map(num);
  const blocked = parts.some((p) => p !== undefined) ? parts.reduce<number>((s, p) => s + (p ?? 0), 0) : undefined;
  const left = num(status.protection_disabled_duration);
  const on = typeof status.protection_enabled === 'boolean' ? status.protection_enabled : undefined;
  return {
    ...base(inst),
    type: 'adguard',
    reachable: true,
    version: str(status.version)?.replace(/^v/, ''),
    blocking: on,
    resumesAt: on === false && left && left > 0 ? now + left : undefined,
    queries: total,
    blocked,
    blockedPercent: total && blocked !== undefined ? Math.round((blocked / total) * 1000) / 10 : total === 0 ? 0 : undefined,
  };
}

export async function adguardRead(up: Upstream, inst: Instance): Promise<DnsSummary> {
  try {
    const [status, stats] = await Promise.all([up.json<AdguardStatus>(inst, '/control/status'), up.json<AdguardStats>(inst, '/control/stats')]);
    return adguardSummary(inst, status, stats);
  } catch (err) {
    const f = failure(err);
    if (/Unauthorised|Forbidden/.test(f.error)) f.hint = 'Check the AdGuard Home username and password.';
    return { ...base(inst), type: 'adguard', ...f };
  }
}

export async function adguardSetBlocking(up: Upstream, inst: Instance, enabled: boolean, seconds?: number): Promise<void> {
  // POST /control/protection exists since v0.107.25 (duration in ms; 0/absent = no timer).
  await up.text(inst, '/control/protection', {
    method: 'POST',
    headers: JSON_HDR,
    body: JSON.stringify(enabled ? { enabled: true } : { enabled: false, duration: (seconds ?? 0) * 1000 }),
  });
}

export const dnsRead = (up: Upstream, inst: Instance) => (inst.type === 'pihole' ? piholeRead(up, inst) : adguardRead(up, inst));
export const dnsSetBlocking = (up: Upstream, inst: Instance, enabled: boolean, seconds?: number) =>
  inst.type === 'pihole' ? piholeSetBlocking(up, inst, enabled, seconds) : adguardSetBlocking(up, inst, enabled, seconds);
