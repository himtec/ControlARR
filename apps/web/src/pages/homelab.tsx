import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Cloud, Cpu, HardDrive, Images, Lock, MemoryStick, Pause, Play, Power, RotateCw, Server, ShieldAlert, ShieldCheck, Archive } from 'lucide-react';
import type { InstanceType, HomelabSummary, PveGuest, ProxmoxSummary, TdarrSummary } from '@controlarr/shared';
import { api, errorText, svc } from '../lib/api';
import { bytes, relative } from '../lib/format';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Chip, Empty, IconButton, SectionTitle, Skeleton, Tag } from '../components/ui';
import { Dot, StatusBadge } from '../components/status';
import { ProgressBar } from '../components/media';
import { Confirm } from '../components/sheet';
import { ServiceIcon } from '../components/service-icon';
import { toast } from '../components/toast';
import { useInstancesOf } from '../lib/instances';
import { AutobrrLink, DnsSection, GlancesSection, PortainerSection, TruenasSection, UptimeSection, useDns, useGlances, usePortainer, useTruenas, useUptime } from './infra-sections';

export function useHomelab() {
  return useQuery({ queryKey: ['homelab'], queryFn: () => api<HomelabSummary>('/api/homelab'), refetchInterval: 15_000 });
}

const uptime = (s: number) => {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  return d ? `${d}d ${h}h` : `${h}h ${Math.floor((s % 3600) / 60)}m`;
};
const usage = (u: number, t: number) => (t ? u / t : 0);
const barState = (v: number) => (v > 0.9 ? 'error' : v > 0.8 ? 'warn' : 'done') as 'error' | 'warn' | 'done';

function Meter({ label, value, sub }: { label: string; value: number; sub: string }) {
  return (
    <div>
      <div className="mb-1 flex justify-between text-[12.5px]">
        <span className="font-medium">{label}</span>
        <span className="tabular text-fg-2">{sub}</span>
      </div>
      <ProgressBar value={value} state={barState(value)} height={7} />
    </div>
  );
}

/** Server sections: each loads on its own, only when that service type is configured. */
function useInfra() {
  const types = new Set(useInstancesOf('pihole', 'adguard', 'uptimekuma', 'glances', 'truenas', 'portainer', 'autobrr').list.map((i) => i.type));
  const has = (...t: InstanceType[]) => t.some((x) => types.has(x));
  return {
    any: types.size > 0,
    dns: useDns(has('pihole', 'adguard')).data ?? [],
    uptime: useUptime(has('uptimekuma')).data ?? [],
    glances: useGlances(has('glances')).data ?? [],
    truenas: useTruenas(has('truenas')).data ?? [],
    portainer: usePortainer(has('portainer')).data ?? [],
  };
}

export function HomelabPage() {
  const { data, isLoading } = useHomelab();
  const infra = useInfra();
  const empty = data && !infra.any && !data.proxmox.length && !data.tdarr.length && !data.immich.length && !data.cloudflare.length;
  return (
    <>
      <TopBar back="/more" title="Homelab" />
      <Page className="space-y-8">
        {isLoading && <Skeleton className="h-72 rounded-[var(--radius-card)]" />}
        {empty && (
          <Empty icon={Server} title="Nothing connected yet" action={<Link to="/settings"><Button variant="primary">Add Proxmox, Tdarr, Immich…</Button></Link>}>
            Connect Proxmox VE for host, guests, storage and backups. Glances, TrueNAS, Portainer, Uptime Kuma and Pi-hole/AdGuard show up here too.
          </Empty>
        )}
        {data?.cloudflare.map((c) => (
          <section key={c.instanceId}>
            <SectionTitle><span className="inline-flex items-center gap-2"><Cloud className="size-4 text-accent" /> Public routes (Cloudflare)</span></SectionTitle>
            {c.error ? (
              <p className="card p-4 text-sm text-err">■ {c.error}</p>
            ) : (
              <Card className="divide-y divide-line">
                {c.routes.map((r) => (
                  <div key={r.hostname} className="flex items-center gap-3 px-4 py-2.5">
                    {r.sensitive && !r.protected ? <ShieldAlert className="size-4 shrink-0 text-err" aria-hidden /> : <ShieldCheck className={clsx('size-4 shrink-0', r.protected ? 'text-ok' : 'text-fg-3')} aria-hidden />}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{r.hostname}</div>
                      <div className="truncate font-mono text-[11.5px] text-fg-3">→ {r.service} · {r.tunnel}</div>
                    </div>
                    {r.protected ? (
                      <StatusBadge tone="ok" label="Access" size="sm" />
                    ) : r.sensitive ? (
                      <StatusBadge tone="err" label="Admin, no Access" size="sm" />
                    ) : (
                      <StatusBadge tone="muted" label="Public" size="sm" />
                    )}
                  </div>
                ))}
                {!c.routes.length && <p className="p-4 text-sm text-fg-2">No public hostnames found (locally-managed tunnels can't be read).</p>}
              </Card>
            )}
          </section>
        ))}
        <UptimeSection list={infra.uptime} />
        <DnsSection list={infra.dns} />
        {data?.proxmox.map((p) => <ProxmoxSection key={p.instanceId} p={p} />)}
        <GlancesSection list={infra.glances} />
        <TruenasSection list={infra.truenas} />
        <PortainerSection list={infra.portainer} />
        {data?.tdarr.map((t) => <TdarrSection key={t.instanceId} t={t} />)}
        {data?.immich.map((m) => (
          <section key={m.instanceId}>
            <SectionTitle><span className="inline-flex items-center gap-2"><Images className="size-4 text-accent" /> {m.name}{m.version && <span className="text-[12px] font-normal text-fg-3">v{m.version}</span>}</span></SectionTitle>
            {m.error ? (
              <p className="card p-4 text-sm text-err">■ {m.error}</p>
            ) : (
              <Card className="p-4">
                <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
                  <span><b className="tabular">{m.photos?.toLocaleString() ?? '—'}</b> photos</span>
                  <span><b className="tabular">{m.videos?.toLocaleString() ?? '—'}</b> videos</span>
                  <span><b className="tabular">{bytes(m.usageBytes)}</b> used</span>
                </div>
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {m.jobs.filter((j) => j.active || j.waiting || j.failed || j.paused).map((j) => (
                    <Tag key={j.name} className={clsx(j.failed && 'text-err')}>
                      <Dot tone={j.failed ? 'err' : j.paused ? 'muted' : j.active ? 'accent' : 'info'} className="size-2" />
                      {j.name.replace(/([A-Z])/g, ' $1').toLowerCase()}: {j.active ? `${j.active} running, ` : ''}{j.waiting} waiting{j.failed ? `, ${j.failed} failed` : ''}{j.paused ? ' (paused)' : ''}
                    </Tag>
                  ))}
                  {!m.jobs.some((j) => j.active || j.waiting || j.failed) && <span className="text-[12.5px] text-fg-3">● ✓ All job queues idle.</span>}
                </div>
              </Card>
            )}
          </section>
        ))}
        <AutobrrLink />
      </Page>
    </>
  );
}

function ProxmoxSection({ p }: { p: ProxmoxSummary }) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<'all' | 'running' | 'stopped'>('all');
  const [action, setAction] = useState<{ g: PveGuest; a: 'start' | 'shutdown' | 'reboot' } | null>(null);
  const power = useMutation({
    mutationFn: (v: { g: PveGuest; a: string }) => api(`/api/proxmox/${p.instanceId}/guest/${v.g.node}/${v.g.type}/${v.g.vmid}/${v.a}`, { method: 'POST' }),
    onSuccess: (_d, v) => {
      toast.ok(`${v.g.type === 'lxc' ? 'CT' : 'VM'} ${v.g.vmid}: ${v.a} sent`);
      setAction(null);
      setTimeout(() => qc.invalidateQueries({ queryKey: ['homelab'] }), 3000);
    },
    onError: (e) => toast.err(errorText(e)),
  });
  if (p.error) return <p className="card p-4 text-sm text-err">■ {p.name}: {p.error}</p>;
  const guests = p.guests.filter((g) => filter === 'all' || (filter === 'running' ? g.status === 'running' : g.status !== 'running'));
  const backupStorage = p.storage.filter((s) => (s.content ?? '').includes('backup'));
  return (
    <>
      {p.nodes.map((n) => {
        const cpu = n.cpu;
        const mem = usage(n.mem, n.maxmem);
        return (
          <section key={n.node}>
            <SectionTitle>
              <span className="inline-flex items-center gap-2">
                <ServiceIcon type="proxmox" size={28} /> {n.node}
                <span className="text-[12px] font-normal text-fg-3">Proxmox VE {p.version}</span>
              </span>
            </SectionTitle>
            <Card className="space-y-4 p-4">
              <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-fg-2">
                <StatusBadge tone="ok" label={`Up ${uptime(n.uptime)}`} size="sm" />
                {(n.bootsLast30d ?? 0) >= 2 && <StatusBadge tone="warn" label={`${n.bootsLast30d} boots in 30 days`} size="sm" />}
                {n.cpuModel && <Tag><Cpu className="size-3" />{n.cpuModel.replace(/\(R\)|\(TM\)|CPU /g, '').replace(/\s+/g, ' ')}</Tag>}
                {n.loadavg && <Tag mono>load {n.loadavg.map((x) => x.toFixed(2)).join(' ')}</Tag>}
                {!p.canPower && <Tag><Lock className="size-3" />read-only token</Tag>}
              </div>
              <div className="grid gap-4 sm:grid-cols-3">
                <Meter label="CPU" value={cpu} sub={`${Math.round(cpu * 100)}% of ${n.maxcpu} cores`} />
                <Meter label="Memory" value={mem} sub={`${bytes(n.mem)} / ${bytes(n.maxmem)}`} />
                {n.rootfs && <Meter label="Root disk" value={usage(n.rootfs.used, n.rootfs.total)} sub={`${bytes(n.rootfs.used)} / ${bytes(n.rootfs.total)}`} />}
              </div>
            </Card>
          </section>
        );
      })}

      <section>
        <SectionTitle>
          <span className="inline-flex items-center gap-2"><Server className="size-4 text-accent" /> Guests</span>
        </SectionTitle>
        <div className="mb-3 flex gap-2">
          <Chip active={filter === 'all'} onClick={() => setFilter('all')} count={p.guests.length}>All</Chip>
          <Chip active={filter === 'running'} onClick={() => setFilter('running')} count={p.guests.filter((g) => g.status === 'running').length}>Running</Chip>
          <Chip active={filter === 'stopped'} onClick={() => setFilter('stopped')} count={p.guests.filter((g) => g.status !== 'running').length}>Stopped</Chip>
        </div>
        <Card className="divide-y divide-line overflow-hidden">
          {guests.map((g) => {
            const mem = usage(g.mem, g.maxmem);
            const backupAge = g.lastBackup ? Date.now() - new Date(g.lastBackup).getTime() : Infinity;
            return (
              <div key={g.vmid} className="px-4 py-3">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                      <span className="tabular text-fg-3">{g.type === 'lxc' ? 'CT' : 'VM'} {g.vmid}</span> {g.name}
                      {g.protected && <Lock className="size-3.5 text-fg-3" aria-label="Protected" />}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-fg-3">
                      <StatusBadge tone={g.status === 'running' ? 'ok' : 'muted'} label={g.status === 'running' ? `Running ${uptime(g.uptime)}` : g.status} size="sm" />
                      {g.ips[0] && <span className="font-mono">{g.ips[0]}</span>}
                      {g.unprivileged === false && <Tag className="h-5 text-[11px]">privileged</Tag>}
                      <span className={clsx('inline-flex items-center gap-1', backupAge > 7 * 86400_000 && 'text-err')}>
                        <Archive className="size-3" aria-hidden /> {g.lastBackup ? `backup ${relative(g.lastBackup)}` : '■ no backup'}
                      </span>
                    </div>
                    {g.services.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-1">
                        {g.services.map((s) => (
                          <span key={s.id} className="inline-flex items-center gap-1 rounded-md bg-raised px-1.5 py-0.5 text-[11px] text-fg-2">
                            <ServiceIcon type={s.type} size={14} /> {s.name}
                          </span>
                        ))}
                      </div>
                    )}
                    {g.status === 'running' && (
                      <div className="mt-2 grid max-w-md grid-cols-2 gap-3">
                        <div>
                          <div className="mb-0.5 flex items-center gap-1 text-[11px] text-fg-3"><MemoryStick className="size-3" /> {Math.round(mem * 100)}% of {bytes(g.maxmem)}</div>
                          <ProgressBar value={mem} state={barState(mem)} height={4} />
                        </div>
                        <div>
                          <div className="mb-0.5 flex items-center gap-1 text-[11px] text-fg-3"><HardDrive className="size-3" /> {bytes(g.disk)} / {bytes(g.maxdisk)}</div>
                          <ProgressBar value={usage(g.disk, g.maxdisk)} state={barState(usage(g.disk, g.maxdisk))} height={4} />
                        </div>
                      </div>
                    )}
                  </div>
                  {p.canPower && !g.protected && (
                    <div className="flex shrink-0">
                      {g.status === 'running' ? (
                        <>
                          <IconButton icon={RotateCw} label={`Reboot ${g.name}`} onClick={() => setAction({ g, a: 'reboot' })} />
                          <IconButton icon={Power} label={`Shut down ${g.name}`} tone="danger" onClick={() => setAction({ g, a: 'shutdown' })} />
                        </>
                      ) : (
                        <IconButton icon={Play} label={`Start ${g.name}`} onClick={() => setAction({ g, a: 'start' })} />
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </Card>
      </section>

      <section>
        <SectionTitle><span className="inline-flex items-center gap-2"><HardDrive className="size-4 text-accent" /> Storage & disks</span></SectionTitle>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card className="space-y-4 p-4">
            {p.storage.filter((s) => s.total).map((s) => (
              <Meter key={s.storage} label={`${s.storage}${s.content?.includes('backup') ? ' · backups' : ''}`} value={usage(s.used, s.total)} sub={`${bytes(s.total - s.used)} free of ${bytes(s.total)}`} />
            ))}
          </Card>
          <Card className="divide-y divide-line">
            {p.disks.map((d) => {
              const bad = d.health && !/^(passed|ok|unknown)$/i.test(d.health);
              return (
                <div key={d.devpath} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{d.model ?? d.devpath}</div>
                    <div className="text-[12px] text-fg-3">
                      {d.devpath} · {bytes(d.size)} · {d.type ?? 'disk'}{d.used ? ` · ${d.used}` : ''}
                      {d.type === 'usb' && <span className="text-warn"> · ▲ USB</span>}
                    </div>
                  </div>
                  {typeof d.wearout === 'number' && <Tag mono className={clsx(d.wearout <= 20 && 'text-warn')}>{d.wearout}% life</Tag>}
                  <StatusBadge tone={bad ? 'err' : d.health && /passed|ok/i.test(d.health) ? 'ok' : 'muted'} label={d.health ?? 'n/a'} size="sm" />
                </div>
              );
            })}
          </Card>
        </div>
      </section>

      <section>
        <SectionTitle><span className="inline-flex items-center gap-2"><Archive className="size-4 text-accent" /> Backups & tasks</span></SectionTitle>
        <Card className="divide-y divide-line">
          {!backupStorage.length && <p className="p-4 text-sm text-err">■ No storage holds backups.</p>}
          {p.backups.slice(0, 5).map((t) => (
            <div key={`${t.start}-${t.vmid}`} className="flex items-center gap-3 px-4 py-2.5 text-sm">
              <StatusBadge tone={t.ok ? 'ok' : 'err'} label={t.ok ? (t.end ? 'Backup OK' : 'Running') : 'Backup failed'} size="sm" className="w-[118px] justify-center" />
              <span className="min-w-0 flex-1 truncate text-fg-2">{t.vmid ? `Guest ${t.vmid}` : 'Scheduled job'}{!t.ok && t.status ? ` — ${t.status}` : ''}</span>
              <span className="shrink-0 text-[12px] text-fg-3">{relative(t.start * 1000)}</span>
            </div>
          ))}
          {p.failedTasks.filter((t) => t.type !== 'vzdump').slice(0, 5).map((t) => (
            <div key={`f${t.start}`} className="flex items-center gap-3 px-4 py-2.5 text-sm">
              <StatusBadge tone="err" label={t.type} size="sm" className="w-[118px] justify-center" />
              <span className="min-w-0 flex-1 truncate text-fg-2">{t.status}</span>
              <span className="shrink-0 text-[12px] text-fg-3">{relative(t.start * 1000)}</span>
            </div>
          ))}
        </Card>
      </section>

      <Confirm
        open={Boolean(action)}
        onClose={() => setAction(null)}
        onConfirm={() => action && power.mutate(action)}
        loading={power.isPending}
        danger={action?.a !== 'start'}
        title={`${action?.a === 'start' ? 'Start' : action?.a === 'reboot' ? 'Reboot' : 'Shut down'} ${action?.g.name}?`}
        confirmLabel={action?.a === 'start' ? 'Start' : action?.a === 'reboot' ? 'Reboot' : 'Shut down'}
      >
        {action?.g.services.length ? <p className="mb-2">This also takes down: {action.g.services.map((s) => s.name).join(', ')}.</p> : null}
        {action?.g.services.some((s) => s.type === 'gluetun' || s.type === 'qbittorrent') && (
          <p className="mb-2">▲ This guest runs your VPN or torrent client. A reboot keeps Docker container IDs, so qBittorrent stays attached to Gluetun.</p>
        )}
        Uses a clean shutdown (not a hard stop). Protected guests and the guest running ControlARR are never offered here.
      </Confirm>
    </>
  );
}

function TdarrSection({ t }: { t: TdarrSummary }) {
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: (n: { id: string; paused: boolean }) => api(svc(t.instanceId, '/api/v2/update-node'), { body: { data: { nodeID: n.id, nodeUpdates: { nodePaused: !n.paused } } } }),
    onSuccess: () => setTimeout(() => qc.invalidateQueries({ queryKey: ['homelab'] }), 500),
    onError: (e) => toast.err(errorText(e)),
  });
  return (
    <section>
      <SectionTitle><span className="inline-flex items-center gap-2"><ServiceIcon type="tdarr" size={28} /> {t.name}{t.version && <span className="text-[12px] font-normal text-fg-3">v{t.version}</span>}</span></SectionTitle>
      {t.error ? (
        <p className="card p-4 text-sm text-err">■ {t.error}</p>
      ) : (
        <Card className="p-4">
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <span><b className="tabular text-ok">{bytes(t.savedBytes)}</b> saved</span>
            <span><b className="tabular">{t.transcodes?.toLocaleString() ?? '—'}</b> transcoded</span>
            <span><b className="tabular">{t.queued?.toLocaleString() ?? '—'}</b> queued</span>
            <span className={clsx(t.errored ? 'text-err' : '')}>{t.errored ? '■ ' : ''}<b className="tabular">{t.errored ?? 0}</b> errors</span>
            <span className="text-fg-3">{t.files?.toLocaleString()} files in library</span>
          </div>
          <div className="mt-3 divide-y divide-line rounded-xl border border-line">
            {t.nodes.map((n) => (
              <div key={n.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <StatusBadge tone={n.paused ? 'muted' : n.active ? 'accent' : 'ok'} label={n.paused ? 'Paused' : n.active ? `${n.active} working` : 'Idle'} size="sm" />
                <span className="flex-1 font-medium">{n.name}</span>
                <span className="text-[12px] text-fg-3">{n.transcodeWorkers} transcode · {n.healthWorkers} health</span>
                <IconButton icon={n.paused ? Play : Pause} label={n.paused ? 'Resume node' : 'Pause node'} onClick={() => toggle.mutate(n)} />
              </div>
            ))}
          </div>
        </Card>
      )}
    </section>
  );
}
