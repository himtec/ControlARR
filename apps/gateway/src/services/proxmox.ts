import os from 'node:os';
import type { PveDisk, PveGuest, PveNode, PveStorage, PveTask, ProxmoxSummary } from '@controlarr/shared';
import type { Instance, Store } from '../store';
import { UpstreamError, type Upstream } from '../upstream';

const API = '/api2/json';

interface Wrapped<T> {
  data: T;
}

const get = async <T>(up: Upstream, inst: Instance, path: string, timeoutMs = 10_000) =>
  (await up.json<Wrapped<T>>(inst, `${API}${path}`, { timeoutMs })).data;

/** "name=eth0,bridge=vmbr0,ip=192.168.1.20/24,gw=…" → ["192.168.1.20"] */
export function ipsFromConfig(cfg: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(cfg)) {
    if (!/^(net|ipconfig)\d+$/.test(k) || typeof v !== 'string') continue;
    const m = v.match(/(?:^|,)ip=([\d.]+)(?:\/\d+)?/);
    if (m) out.push(m[1]);
  }
  return out;
}

/** IPv4 addresses of the machine ControlARR runs on (so we never power off ourselves). */
function ownIps(): Set<string> {
  const s = new Set<string>();
  for (const list of Object.values(os.networkInterfaces())) for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal) s.add(a.address);
  return s;
}

interface ClusterResource {
  vmid: number;
  name?: string;
  type: 'lxc' | 'qemu';
  status: string;
  node: string;
  cpu?: number;
  maxcpu?: number;
  mem?: number;
  maxmem?: number;
  disk?: number;
  maxdisk?: number;
  uptime?: number;
  tags?: string;
  template?: number;
}

const configCache = new Map<string, { at: number; cfg: Record<string, unknown> }>();

async function guestConfig(up: Upstream, inst: Instance, g: ClusterResource) {
  const key = `${inst.id}:${g.node}:${g.vmid}`;
  const hit = configCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.cfg;
  const cfg = await get<Record<string, unknown>>(up, inst, `/nodes/${g.node}/${g.type}/${g.vmid}/config`).catch(() => ({}) as Record<string, unknown>);
  configCache.set(key, { at: Date.now(), cfg });
  return cfg;
}

export async function proxmoxSummary(up: Upstream, inst: Instance, store: Store): Promise<ProxmoxSummary> {
  const base: ProxmoxSummary = { instanceId: inst.id, name: inst.name, reachable: false, canPower: false, nodes: [], guests: [], storage: [], disks: [], backups: [], failedTasks: [] };
  try {
    const [version, nodesRaw, resources, perms] = await Promise.all([
      get<{ version: string }>(up, inst, '/version'),
      get<Array<Omit<PveNode, 'loadavg'>>>(up, inst, '/nodes'),
      get<ClusterResource[]>(up, inst, '/cluster/resources?type=vm'),
      get<Record<string, Record<string, number>>>(up, inst, '/access/permissions').catch(() => ({}) as Record<string, Record<string, number>>),
    ]);
    const canPower = Object.values(perms).some((p) => p['VM.PowerMgmt'] === 1);

    const nodes: PveNode[] = [];
    const storage: PveStorage[] = [];
    const disks: PveDisk[] = [];
    const tasks: PveTask[] = [];
    const backupTimes = new Map<number, number>();

    await Promise.all(
      nodesRaw
        .filter((n) => n.status === 'online')
        .map(async (n) => {
          const [st, stor, dl, tl] = await Promise.all([
            get<{ cpuinfo?: { model?: string }; loadavg?: string[]; rootfs?: { used: number; total: number }; pveversion?: string; kversion?: string; uptime?: number }>(up, inst, `/nodes/${n.node}/status`).catch(() => undefined),
            get<Array<{ storage: string; type: string; used?: number; total?: number; active?: number; content?: string }>>(up, inst, `/nodes/${n.node}/storage`).catch(() => []),
            get<Array<{ devpath: string; model?: string; health?: string; wearout?: number | string; size: number; type?: string; used?: string }>>(up, inst, `/nodes/${n.node}/disks/list`).catch(() => []),
            get<Array<{ type: string; id?: string; starttime: number; endtime?: number; status?: string }>>(up, inst, `/nodes/${n.node}/tasks?limit=100`).catch(() => []),
          ]);
          const uptime = st?.uptime ?? n.uptime;
          const boots = store.recordBoot(`${inst.id}:${n.node}`, Date.now() - uptime * 1000);
          nodes.push({
            ...n,
            uptime,
            loadavg: st?.loadavg?.map(Number),
            cpuModel: st?.cpuinfo?.model,
            pveVersion: st?.pveversion,
            kernel: st?.kversion,
            rootfs: st?.rootfs,
            bootsLast30d: boots,
          });
          for (const s of stor) storage.push({ node: n.node, storage: s.storage, type: s.type, used: s.used ?? 0, total: s.total ?? 0, active: s.active === 1, content: s.content });
          for (const d of dl) disks.push({ node: n.node, ...d });
          for (const t of tl)
            tasks.push({ node: n.node, type: t.type, vmid: t.id && /^\d+$/.test(t.id) ? Number(t.id) : undefined, start: t.starttime, end: t.endtime, status: t.status, ok: !t.status || t.status === 'OK' });
          // Latest backup per guest, from every active storage that holds backups.
          await Promise.all(
            stor
              .filter((s) => s.active === 1 && (s.content ?? '').split(',').includes('backup'))
              .map(async (s) => {
                const items = await get<Array<{ vmid?: number; ctime?: number }>>(up, inst, `/nodes/${n.node}/storage/${encodeURIComponent(s.storage)}/content?content=backup`).catch(() => []);
                for (const b of items) if (b.vmid && b.ctime && b.ctime > (backupTimes.get(b.vmid) ?? 0)) backupTimes.set(b.vmid, b.ctime);
              }),
          );
        }),
    );

    const own = ownIps();
    const protectedIds = new Set(inst.options?.protectedVmids ?? []);
    const services = store.list().map((i) => ({ id: i.id, name: i.name, type: i.type, host: safeHost(i.baseUrl) }));
    const guests: PveGuest[] = await Promise.all(
      resources
        .filter((r) => !r.template)
        .map(async (r) => {
          const cfg = await guestConfig(up, inst, r);
          const ips = ipsFromConfig(cfg);
          const self = ips.some((ip) => own.has(ip));
          return {
            vmid: r.vmid,
            name: r.name ?? `${r.type} ${r.vmid}`,
            type: r.type,
            status: r.status,
            node: r.node,
            cpu: r.cpu ?? 0,
            maxcpu: r.maxcpu ?? 0,
            mem: r.mem ?? 0,
            maxmem: r.maxmem ?? 0,
            disk: r.disk ?? 0,
            maxdisk: r.maxdisk ?? 0,
            uptime: r.uptime ?? 0,
            tags: (r.tags ?? '').split(/[;,\s]+/).filter(Boolean),
            ips,
            unprivileged: r.type === 'lxc' ? cfg.unprivileged === 1 || cfg.unprivileged === '1' : undefined,
            lastBackup: backupTimes.has(r.vmid) ? new Date(backupTimes.get(r.vmid)! * 1000).toISOString() : undefined,
            protected: protectedIds.has(r.vmid) || self,
            services: services.filter((s) => s.host && ips.includes(s.host)).map(({ id, name, type }) => ({ id, name, type })),
          } satisfies PveGuest;
        }),
    );
    guests.sort((a, b) => a.vmid - b.vmid);
    tasks.sort((a, b) => b.start - a.start);
    return {
      ...base,
      reachable: true,
      version: version.version,
      canPower,
      nodes,
      guests,
      storage: storage.sort((a, b) => a.storage.localeCompare(b.storage)),
      disks,
      backups: tasks.filter((t) => t.type === 'vzdump').slice(0, 20),
      failedTasks: tasks.filter((t) => !t.ok && t.end).slice(0, 20),
    };
  } catch (err) {
    return { ...base, error: (err as Error).message };
  }
}

function safeHost(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

/** Start/shutdown/reboot a guest. Refuses protected guests and the guest running ControlARR. */
export async function guestPower(up: Upstream, inst: Instance, node: string, type: 'lxc' | 'qemu', vmid: number, action: 'start' | 'shutdown' | 'reboot') {
  if (inst.options?.protectedVmids?.includes(vmid)) throw new UpstreamError(`Guest ${vmid} is protected in ControlARR`, 403);
  const cfg = await get<Record<string, unknown>>(up, inst, `/nodes/${encodeURIComponent(node)}/${type}/${vmid}/config`);
  const own = ownIps();
  if (ipsFromConfig(cfg).some((ip) => own.has(ip)))
    throw new UpstreamError('That guest runs ControlARR itself — use the Proxmox UI for it', 403);
  return up.json(inst, `${API}/nodes/${encodeURIComponent(node)}/${type}/${vmid}/status/${action}`, { method: 'POST', timeoutMs: 30_000 });
}
