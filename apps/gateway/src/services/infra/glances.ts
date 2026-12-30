import type { GlancesHost } from '@controlarr/shared';
import type { Instance } from '../../store';
import { UpstreamError, type Upstream } from '../../upstream';
import { base, failure, num, str } from './util';

/** Which REST API version answered last time, per instance (Glances 4 → /api/4, Glances 3 → /api/3). */
const apiVersion = new Map<string, number>();

interface GCpu { total?: number; cpucore?: number }
interface GMem { total?: number; used?: number; available?: number; percent?: number }
interface GLoad { min1?: number; min5?: number; min15?: number; cpucore?: number }
interface GFs { device_name?: string; fs_type?: string; mnt_point?: string; size?: number; used?: number; percent?: number }
interface GSensor { label?: string; value?: number; unit?: string; type?: string; warning?: number | null; critical?: number | null }
interface GSystem { hostname?: string; hr_name?: string; os_name?: string; linux_distro?: string; os_version?: string }
interface GQuick { cpu_name?: string }

/** Pseudo / container filesystems that only add noise. */
const SKIP_FS = /^(tmpfs|devtmpfs|overlay|squashfs|proc|sysfs|nsfs|fuse\..*|autofs)$/;

export function glancesHost(
  inst: Instance,
  d: { system?: GSystem; cpu?: GCpu; mem?: GMem; load?: GLoad; fs?: GFs[]; sensors?: GSensor[]; uptime?: unknown; quicklook?: GQuick },
  api: number,
): GlancesHost {
  const memTotal = num(d.mem?.total);
  const memUsed = num(d.mem?.used) ?? (memTotal !== undefined && num(d.mem?.available) !== undefined ? memTotal - num(d.mem!.available)! : undefined);
  const load = d.load && [num(d.load.min1), num(d.load.min5), num(d.load.min15)];
  const fsSeen = new Set<string>();
  return {
    ...base(inst),
    reachable: true,
    api,
    hostname: str(d.system?.hostname),
    os: str(d.system?.hr_name) ?? ([d.system?.linux_distro ?? d.system?.os_name, d.system?.os_version].filter(Boolean).join(' ') || undefined),
    cpuName: str(d.quicklook?.cpu_name),
    cpuPercent: num(d.cpu?.total),
    cores: num(d.load?.cpucore) ?? num(d.cpu?.cpucore),
    memTotal,
    memUsed,
    memPercent: num(d.mem?.percent),
    load: load && load.every((x) => x !== undefined) ? (load as [number, number, number]) : undefined,
    // Glances 4 returns uptime as a JSON string ("3 days, 4:05:06"); some builds return a number of seconds.
    uptime: typeof d.uptime === 'string' ? d.uptime : typeof d.uptime === 'number' ? `${Math.floor(d.uptime / 86400)} days` : undefined,
    filesystems: (d.fs ?? [])
      .filter((f) => f.mnt_point && f.size && !SKIP_FS.test(f.fs_type ?? ''))
      .filter((f) => {
        // The same device mounted twice (bind mounts in containers) is shown once.
        const k = `${f.device_name}|${f.size}`;
        if (fsSeen.has(k)) return false;
        fsSeen.add(k);
        return true;
      })
      .map((f) => ({ mount: f.mnt_point!, device: f.device_name, fsType: f.fs_type, size: f.size!, used: f.used ?? 0, percent: num(f.percent) ?? (f.size ? ((f.used ?? 0) / f.size) * 100 : 0) })),
    temps: (d.sensors ?? [])
      .filter((s) => (s.type ?? '').startsWith('temperature') && typeof s.value === 'number' && s.value > 0)
      .map((s) => ({ label: s.label ?? 'sensor', value: s.value!, warning: num(s.warning) , critical: num(s.critical) })),
  };
}

export async function glancesRead(up: Upstream, inst: Instance): Promise<GlancesHost> {
  const b = { ...base(inst), filesystems: [], temps: [] };
  const tryApi = async (v: number) => {
    const get = <T>(p: string) => up.json<T>(inst, `/api/${v}/${p}`, { timeoutMs: 8000 });
    const system = await get<GSystem>('system'); // throws 404 when this API version doesn't exist
    const [cpu, mem, load, fs, sensors, uptime, quicklook] = await Promise.all([
      get<GCpu>('cpu').catch(() => undefined),
      get<GMem>('mem').catch(() => undefined),
      get<GLoad>('load').catch(() => undefined),
      get<GFs[]>('fs').catch(() => undefined),
      get<GSensor[]>('sensors').catch(() => undefined),
      // JSON string in v4 ("3 days, 4:05:06"); read as text so a bare string also works.
      up
        .text(inst, `/api/${v}/uptime`, { timeoutMs: 8000 })
        .then((t): unknown => {
          try {
            return JSON.parse(t);
          } catch {
            return t.trim() || undefined;
          }
        })
        .catch(() => undefined),
      get<GQuick>('quicklook').catch(() => undefined),
    ]);
    return glancesHost(inst, { system, cpu, mem, load, fs, sensors, uptime, quicklook }, v);
  };
  const first = apiVersion.get(inst.id) ?? 4;
  try {
    try {
      return await tryApi(first);
    } catch (err) {
      if (!(err instanceof UpstreamError) || err.status !== 404) throw err;
      const other = first === 4 ? 3 : 4;
      const r = await tryApi(other);
      apiVersion.set(inst.id, other);
      return r;
    }
  } catch (err) {
    const f = failure(err);
    if (/Not found/.test(f.error)) f.hint = 'Start Glances in web server mode (glances -w) and use its port (61208).';
    return { ...b, ...f };
  }
}

/** Version for the connection test. */
export async function glancesTest(up: Upstream, inst: Instance): Promise<{ api: number; host?: string }> {
  for (const v of [4, 3]) {
    try {
      const s = await up.json<GSystem>(inst, `/api/${v}/system`);
      apiVersion.set(inst.id, v);
      return { api: v, host: s?.hostname };
    } catch (err) {
      if (!(err instanceof UpstreamError) || err.status !== 404) throw err;
    }
  }
  throw new UpstreamError('No Glances REST API found', 404, 'Start Glances in web server mode (glances -w).');
}
