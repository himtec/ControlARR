import type { KumaMonitor, KumaStatus, KumaSummary } from '@controlarr/shared';
import type { Instance } from '../../store';
import type { Upstream } from '../../upstream';
import { base, failure } from './util';

// ---------------------------------------------------------------- Prometheus text format

export interface PromSample {
  name: string;
  labels: Record<string, string>;
  value: number;
}

/**
 * Minimal parser for the Prometheus text exposition format (what Uptime Kuma serves on /metrics).
 * Handles comments, label escapes (\" \\ \n), NaN/Inf and optional timestamps.
 */
export function parsePrometheus(text: string): PromSample[] {
  const out: PromSample[] = [];
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    let i = 0;
    while (i < line.length && /[a-zA-Z0-9_:]/.test(line[i])) i++;
    const name = line.slice(0, i);
    if (!name) continue;
    const labels: Record<string, string> = {};
    if (line[i] === '{') {
      i++;
      while (i < line.length && line[i] !== '}') {
        while (line[i] === ' ' || line[i] === ',') i++;
        if (line[i] === '}') break;
        const eq = line.indexOf('=', i);
        if (eq < 0) break;
        const key = line.slice(i, eq).trim();
        i = eq + 1;
        if (line[i] !== '"') break;
        i++;
        let val = '';
        while (i < line.length && line[i] !== '"') {
          if (line[i] === '\\' && i + 1 < line.length) {
            const n = line[i + 1];
            val += n === 'n' ? '\n' : n;
            i += 2;
          } else val += line[i++];
        }
        i++; // closing quote
        labels[key] = val;
      }
      i++; // closing brace
    }
    const rest = line.slice(i).trim().split(/\s+/);
    const v = rest[0];
    const value = v === 'NaN' ? NaN : v === '+Inf' || v === 'Inf' ? Infinity : v === '-Inf' ? -Infinity : Number(v);
    if (v === undefined || (Number.isNaN(value) && v !== 'NaN')) continue;
    out.push({ name, labels, value });
  }
  return out;
}

// ---------------------------------------------------------------- Uptime Kuma monitors

const STATUS: Record<number, KumaStatus> = { 0: 'down', 1: 'up', 2: 'pending', 3: 'maintenance' };

/** Kuma labels "null" for missing values. */
const clean = (s: string | undefined) => (s && s !== 'null' ? s : undefined);

/** Stable key for a monitor: Kuma 2 adds monitor_id; Kuma 1 only has the name (+ type/url). */
export const monitorKey = (l: Record<string, string>) => (l.monitor_id ? `id:${l.monitor_id}` : `${l.monitor_name ?? ''}|${l.monitor_type ?? ''}|${l.monitor_url ?? ''}`);

export function monitorsFromMetrics(text: string): KumaMonitor[] {
  const byKey = new Map<string, KumaMonitor>();
  for (const s of parsePrometheus(text)) {
    if (!s.name.startsWith('monitor_') || s.labels.monitor_name === undefined) continue;
    const key = monitorKey(s.labels);
    let m = byKey.get(key);
    if (!m) {
      m = { key, name: s.labels.monitor_name, type: clean(s.labels.monitor_type), url: clean(s.labels.monitor_url), status: 'unknown' };
      byKey.set(key, m);
    }
    const finite = Number.isFinite(s.value);
    switch (s.name) {
      case 'monitor_status':
        m.status = STATUS[s.value] ?? 'unknown';
        break;
      case 'monitor_response_time':
        // Kuma reports -1 / 0 when there is no measurement yet.
        if (finite && s.value > 0) m.responseMs = Math.round(s.value);
        break;
      case 'monitor_cert_days_remaining':
        if (finite) m.certDaysRemaining = Math.round(s.value);
        break;
      case 'monitor_cert_is_valid':
        if (finite) m.certValid = s.value === 1;
        break;
    }
  }
  const rank: Record<KumaStatus, number> = { down: 0, pending: 1, unknown: 2, maintenance: 3, up: 4 };
  return [...byKey.values()].sort((a, b) => rank[a.status] - rank[b.status] || a.name.localeCompare(b.name));
}

/** Whether a monitor's certificate deserves a warning (HTTPS monitors only). */
export function certWarning(m: KumaMonitor, days = 14): 'expired' | 'soon' | undefined {
  if (!m.url?.startsWith('https://') || m.certDaysRemaining === undefined) return undefined;
  if (m.certValid === false || m.certDaysRemaining < 0) return 'expired';
  return m.certDaysRemaining <= days ? 'soon' : undefined;
}

export async function kumaSummary(up: Upstream, inst: Instance): Promise<KumaSummary> {
  const b = { ...base(inst), monitors: [] as KumaMonitor[] };
  try {
    const text = await up.text(inst, '/metrics', { headers: { Accept: 'text/plain' }, timeoutMs: 10_000 });
    if (!/monitor_|^# HELP/m.test(text)) return { ...b, error: 'That URL did not return Uptime Kuma metrics', hint: 'Use the Uptime Kuma address (e.g. http://192.168.1.x:3001).' };
    return { ...b, reachable: true, monitors: monitorsFromMetrics(text) };
  } catch (err) {
    const f = failure(err);
    if (/Unauthorised/.test(f.error)) f.hint = 'Create an API key in Uptime Kuma (Settings → API Keys) and paste it here.';
    return { ...b, ...f };
  }
}

// ---------------------------------------------------------------- Transition debouncing (for alerts)

export type Health = 'up' | 'down';

export interface MonitorTrack {
  /** Last confirmed state (alerts fire when this changes). */
  confirmed?: Health;
  /** A different state seen in the latest check(s), not yet confirmed. */
  candidate?: Health;
  count: number;
}

/**
 * Debounced transition: a new up/down state must be seen on `need` consecutive checks before it is
 * confirmed. The first observation only sets a baseline (no alert at start-up). Pending and
 * maintenance carry no up/down information: they reset a pending candidate but never alert.
 */
export function step(prev: MonitorTrack | undefined, status: KumaStatus, need = 2): { track: MonitorTrack; event?: Health } {
  const t: MonitorTrack = prev ? { ...prev } : { count: 0 };
  const h: Health | undefined = status === 'up' ? 'up' : status === 'down' ? 'down' : undefined;
  if (!h) return { track: { confirmed: t.confirmed, count: 0 } };
  if (t.confirmed === undefined) return { track: { confirmed: h, count: 0 } };
  if (h === t.confirmed) return { track: { confirmed: h, count: 0 } };
  const count = t.candidate === h ? t.count + 1 : 1;
  if (count >= need) return { track: { confirmed: h, count: 0 }, event: h };
  return { track: { confirmed: t.confirmed, candidate: h, count } };
}
