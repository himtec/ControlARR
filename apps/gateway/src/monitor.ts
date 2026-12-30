import { ARR_API, type AgentCoupling, type SystemStatus, type VpnSummary } from '@controlarr/shared';
import type { Instance, Store } from './store';
import type { Upstream } from './upstream';
import type { Notifier } from './notifier';
import { QbitSync } from './services/qbit';
import { ADAPTERS } from './features/registry';
import { getForwardedPort, getPublicIp, getVpnState } from './services/gluetun';

const fmtBytes = (n: number) => {
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
};

interface Track {
  failures: number;
  down: boolean;
}

/**
 * Background polling:
 *  - fast loop: qBittorrent incremental sync (speeds, history, finished torrents)
 *  - slow loop: Gluetun status/IP + coupling check, *arr reachability
 * Raises events (and Telegram alerts) on state changes, debounced over 2 checks.
 */
export class Monitor {
  qbit = new Map<string, QbitSync>();
  vpn = new Map<string, VpnSummary>();
  private track = new Map<string, Track>();
  private vpnPrev = new Map<string, { state: string; ip?: string; mismatches: number; leakRaised: boolean }>();
  private timers: NodeJS.Timeout[] = [];
  private slowRunning = false;
  private fastRunning = false;

  constructor(
    private store: Store,
    private up: Upstream,
    private notifier: Notifier,
    private opts: { fastMs: number; slowMs: number },
  ) {}

  start() {
    this.timers.push(setInterval(() => void this.fast(), this.opts.fastMs));
    this.timers.push(setInterval(() => void this.slow(), this.opts.slowMs));
    // First qBittorrent sync before the first VPN check, so coupling has data.
    void this.fast().finally(() => void this.slow());
  }

  stop() {
    this.timers.forEach(clearInterval);
    this.timers = [];
  }

  syncFor(inst: Instance): QbitSync {
    let s = this.qbit.get(inst.id);
    if (!s) {
      s = new QbitSync(inst.id);
      this.qbit.set(inst.id, s);
    }
    return s;
  }

  /** Called when an instance is edited/removed so stale state is dropped. */
  forget(id: string) {
    this.qbit.delete(id);
    this.vpn.delete(id);
    this.track.delete(id);
    this.vpnPrev.delete(id);
    this.up.reset(id);
  }

  async fast() {
    if (this.fastRunning) return;
    this.fastRunning = true;
    try {
      await Promise.all(
        this.store
          .list('qbittorrent')
          .filter((i) => i.enabled)
          .map(async (inst) => {
            const sync = this.syncFor(inst);
            try {
              const finished = await sync.poll(this.up, inst);
              await this.reachable(inst, true);
              for (const t of finished)
                await this.notifier.emit({
                  kind: 'torrent_done',
                  severity: 'ok',
                  title: `Finished: ${t.name}`,
                  detail: `${fmtBytes(t.size)}${t.category ? ` · ${t.category}` : ''}`,
                  instanceId: inst.id,
                });
            } catch (err) {
              await this.reachable(inst, false, (err as Error).message);
            }
          }),
      );
    } finally {
      this.fastRunning = false;
    }
  }

  async slow() {
    if (this.slowRunning) return;
    this.slowRunning = true;
    try {
      const all = this.store.list().filter((i) => i.enabled && !this.up.gate?.(i));
      await Promise.all([
        ...all.filter((i) => i.type === 'gluetun').map((i) => this.checkVpn(i)),
        ...all
          .filter((i) => i.type !== 'gluetun' && i.type !== 'qbittorrent')
          .map(async (i) => {
            try {
              await this.ping(i);
              await this.reachable(i, true);
            } catch (err) {
              await this.reachable(i, false, (err as Error).message);
            }
          }),
      ]);
    } finally {
      this.slowRunning = false;
    }
  }

  /** Cheapest call that proves a service is up and our credentials work. */
  private async ping(i: Instance) {
    const o = { timeoutMs: 8000 };
    const adapter = ADAPTERS[i.type];
    if (adapter?.ping) return adapter.ping(this.up, i);
    const arr = ARR_API[i.type];
    if (arr) return this.up.json<SystemStatus>(i, `${arr}/system/status`, o);
    if (i.type === 'plex') return this.up.json(i, '/identity', { ...o, headers: { Accept: 'application/json' } });
    if (i.type === 'jellyfin') return this.up.json(i, '/System/Info', o);
    if (i.type === 'agent') return this.up.json(i, '/v1/containers', o);
    if (i.type === 'proxmox') return this.up.json(i, '/api2/json/version', o);
    if (i.type === 'tdarr') return this.up.json(i, '/api/v2/status', o);
    if (i.type === 'audiobookshelf') return this.up.json(i, '/status', o);
    if (i.type === 'immich') return this.up.json(i, '/api/server/version', o);
    if (i.type === 'cloudflare') return this.up.json(i, '/user/tokens/verify', o);
  }

  private agent(): Instance | undefined {
    return this.store.list('agent').find((a) => a.enabled && !this.up.gate?.(a));
  }

  private linkedQbit(gluetun: Instance): Instance | undefined {
    const qbits = this.store.list('qbittorrent').filter((q) => q.enabled);
    if (gluetun.options?.linkedQbitId) return qbits.find((q) => q.id === gluetun.options.linkedQbitId);
    return qbits.length === 1 ? qbits[0] : undefined;
  }

  /** Fresh VPN summary for one Gluetun instance (also used by GET /api/vpn/:id). */
  async summarise(inst: Instance): Promise<VpnSummary> {
    const base: VpnSummary = {
      instanceId: inst.id,
      name: inst.name,
      reachable: false,
      state: 'unknown',
      forwardedPort: null,
      checkedAt: Date.now(),
    };
    let summary: VpnSummary;
    try {
      const { state } = await getVpnState(this.up, inst);
      const [ip, port] = await Promise.all([
        state === 'running' ? getPublicIp(this.up, inst).catch(() => ({}) as Record<string, string>) : Promise.resolve({}),
        state === 'running' ? getForwardedPort(this.up, inst) : Promise.resolve(null),
      ]);
      const info = ip as Awaited<ReturnType<typeof getPublicIp>>;
      summary = {
        ...base,
        reachable: true,
        state,
        publicIp: info.public_ip || undefined,
        country: info.country || undefined,
        region: info.region || undefined,
        city: info.city || undefined,
        organization: info.organization || undefined,
        timezone: info.timezone || undefined,
        forwardedPort: port,
      };
    } catch (err) {
      summary = { ...base, error: (err as Error).message };
    }

    const q = this.linkedQbit(inst);
    if (q) {
      const sync = this.qbit.get(q.id);
      const qbitReachable = Boolean(sync && Date.now() - sync.lastOk < this.opts.slowMs * 2);
      const qbitIp = qbitReachable ? sync!.externalIp() : undefined;
      summary.coupling = {
        qbitInstanceId: q.id,
        qbitName: q.name,
        qbitReachable,
        qbitIp,
        match: qbitIp && summary.publicIp ? qbitIp === summary.publicIp : null,
      };
      // With a helper we can check the real thing: NetworkMode == container:<gluetun id>.
      const agent = this.agent();
      if (agent) {
        try {
          const c = await this.up.json<AgentCoupling>(agent, '/v1/coupling', { timeoutMs: 6000 });
          if (c.attached !== null) summary.coupling.networkAttached = c.attached;
        } catch {
          /* helper down: fall back to reachability */
        }
      }
    }
    this.vpn.set(inst.id, summary);
    return summary;
  }

  private async checkVpn(inst: Instance) {
    const s = await this.summarise(inst);
    const prev = this.vpnPrev.get(inst.id);
    const okNow = s.reachable && s.state === 'running';
    const next = { state: okNow ? 'up' : 'down', ip: s.publicIp, mismatches: prev?.mismatches ?? 0, leakRaised: prev?.leakRaised ?? false };

    if (prev) {
      if (prev.state === 'up' && !okNow)
        await this.notifier.emit({
          kind: 'vpn_down',
          severity: 'err',
          title: `VPN down (${inst.name})`,
          detail: s.error ?? `Gluetun reports: ${s.state}. qBittorrent traffic is blocked by the kill switch.`,
          instanceId: inst.id,
        });
      if (prev.state === 'down' && okNow)
        await this.notifier.emit({
          kind: 'vpn_up',
          severity: 'ok',
          title: `VPN connected (${inst.name})`,
          detail: [s.publicIp, s.city, s.country].filter(Boolean).join(' · '),
          instanceId: inst.id,
        });
      if (okNow && prev.ip && s.publicIp && prev.ip !== s.publicIp)
        await this.notifier.emit({
          kind: 'ip_changed',
          severity: 'info',
          title: `VPN IP changed (${inst.name})`,
          detail: `${prev.ip} → ${s.publicIp}`,
          instanceId: inst.id,
        });
    }

    // Leak check, debounced: qBittorrent's external IP lags after a VPN reconnect.
    if (s.coupling?.match === false) next.mismatches += 1;
    else next.mismatches = 0;
    if (next.mismatches >= 2 && !next.leakRaised) {
      next.leakRaised = true;
      await this.notifier.emit({
        kind: 'ip_leak',
        severity: 'err',
        title: `Possible IP leak: ${s.coupling!.qbitName}`,
        detail: `qBittorrent reports ${s.coupling!.qbitIp}, VPN is ${s.publicIp}. Pause torrents and check the Gluetun ↔ qBittorrent coupling.`,
        instanceId: inst.id,
      });
    }
    if (next.mismatches === 0) next.leakRaised = false;

    // qBittorrent unreachable while the VPN is healthy → likely detached from gluetun's network.
    if (okNow && s.coupling && (s.coupling.networkAttached === false || !s.coupling.qbitReachable)) {
      const key = `detached:${s.coupling.qbitInstanceId}`;
      const t = this.track.get(key) ?? { failures: 0, down: false };
      t.failures += 1;
      if (t.failures >= 2 && !t.down) {
        t.down = true;
        await this.notifier.emit({
          kind: 'qbit_detached',
          severity: 'err',
          title:
            s.coupling.networkAttached === false
              ? `${s.coupling.qbitName} is detached from Gluetun`
              : `${s.coupling.qbitName} unreachable while VPN is up`,
          detail:
            s.coupling.networkAttached === false
              ? 'Its network points at an old Gluetun container. Open ControlARR → VPN → Re-attach, or run: docker compose up -d --force-recreate qbittorrent.'
              : 'qBittorrent may be detached from Gluetun (e.g. after a Gluetun recreate). Fix: docker compose up -d --force-recreate qbittorrent, then verify NetworkMode and IPs.',
          instanceId: s.coupling.qbitInstanceId,
        });
      }
      this.track.set(key, t);
    } else if (s.coupling) {
      this.track.delete(`detached:${s.coupling.qbitInstanceId}`);
    }

    this.vpnPrev.set(inst.id, next);
  }

  private isCoupled(qbitId: string): boolean {
    return this.store.list('gluetun').some((g) => g.enabled && this.linkedQbit(g)?.id === qbitId);
  }

  private async reachable(inst: Instance, ok: boolean, error?: string) {
    const t = this.track.get(inst.id) ?? { failures: 0, down: false };
    if (ok) {
      if (t.down && !(inst.type === 'qbittorrent' && this.isCoupled(inst.id)))
        await this.notifier.emit({ kind: 'service_up', severity: 'ok', title: `${inst.name} is reachable again`, instanceId: inst.id });
      this.track.set(inst.id, { failures: 0, down: false });
      return;
    }
    t.failures += 1;
    if (t.failures >= 2 && !t.down) {
      t.down = true;
      // A qBittorrent behind Gluetun is covered by the more specific VPN/detached alerts.
      if (inst.type === 'qbittorrent' && this.isCoupled(inst.id)) {
        this.track.set(inst.id, t);
        return;
      }
      await this.notifier.emit({
        kind: 'service_down',
        severity: 'err',
        title: `${inst.name} unreachable`,
        detail: error,
        instanceId: inst.id,
      });
    }
    this.track.set(inst.id, t);
  }
}
