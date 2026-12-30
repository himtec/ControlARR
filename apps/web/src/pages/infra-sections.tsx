/**
 * Server sections, shared by the Homelab page, the Home widget and the dedicated pages:
 * DNS blocking (Pi-hole / AdGuard), Uptime Kuma, Glances hosts, TrueNAS, Portainer and Autobrr summaries.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Activity, ChevronRight, Database, Gauge, HardDrive, Lock, ShieldBan, ShieldCheck, ShieldOff, Thermometer, Timer } from 'lucide-react';
import type { DnsSummary, GlancesHost, InfraBase, KumaMonitor, KumaStatus, KumaSummary, PortainerSummary, TruenasSummary } from '@controlarr/shared';
import { api, errorText } from '../lib/api';
import { bytes } from '../lib/format';
import { useInstancesOf } from '../lib/instances';
import { Button, Card, SectionTitle, Tag } from '../components/ui';
import { Dot, StatusBadge, type Tone } from '../components/status';
import { ProgressBar } from '../components/media';
import { Confirm } from '../components/sheet';
import { ServiceIcon } from '../components/service-icon';
import { toast } from '../components/toast';

// ------------------------------------------------------------------ queries

export const useDns = (enabled = true) => useQuery({ queryKey: ['infra', 'dns'], queryFn: () => api<DnsSummary[]>('/api/infra/dns'), refetchInterval: 15_000, enabled });
export const useUptime = (enabled = true) => useQuery({ queryKey: ['infra', 'uptime'], queryFn: () => api<KumaSummary[]>('/api/infra/uptime'), refetchInterval: 30_000, enabled });
export const useGlances = (enabled = true) => useQuery({ queryKey: ['infra', 'glances'], queryFn: () => api<GlancesHost[]>('/api/infra/glances'), refetchInterval: 10_000, enabled });
export const useTruenas = (enabled = true) => useQuery({ queryKey: ['infra', 'truenas'], queryFn: () => api<TruenasSummary[]>('/api/infra/truenas'), refetchInterval: 60_000, enabled });
export const usePortainer = (enabled = true) => useQuery({ queryKey: ['infra', 'portainer'], queryFn: () => api<PortainerSummary[]>('/api/infra/portainer'), refetchInterval: 15_000, enabled });

// ------------------------------------------------------------------ small helpers

const barState = (v: number) => (v > 0.9 ? 'error' : v > 0.8 ? 'warn' : 'done') as 'error' | 'warn' | 'done';

export function Meter({ label, value, sub }: { label: string; value: number; sub: string }) {
  return (
    <div className="min-w-0">
      <div className="mb-1 flex justify-between gap-2 text-[12.5px]">
        <span className="truncate font-medium">{label}</span>
        <span className="tabular shrink-0 text-fg-2">{sub}</span>
      </div>
      <ProgressBar value={value} state={barState(value)} height={7} />
    </div>
  );
}

/** Error card in the app's style: shape + text, with the fix hint when there is one. */
export function InfraError({ s }: { s: Pick<InfraBase, 'name' | 'error' | 'hint'> }) {
  return (
    <div className="card p-4 text-sm">
      <p className="text-err">■ {s.name}: {s.error}</p>
      {s.hint && <p className="mt-1 text-fg-2">{s.hint}</p>}
    </div>
  );
}

function Title({ type, name, version, extra }: { type: Parameters<typeof ServiceIcon>[0]['type']; name: string; version?: string; extra?: React.ReactNode }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <ServiceIcon type={type} size={28} />
      <span className="truncate">{name}</span>
      {version && <span className="shrink-0 text-[12px] font-normal text-fg-3">v{version.replace(/^v/, '')}</span>}
      {extra}
    </span>
  );
}

/** Re-render every `ms` (for countdowns). */
function useNow(ms = 1000) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

const countdown = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s >= 3600) return `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`;
  if (s >= 60) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
  return `${s} s`;
};

const uptimeText = (s: number) => {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  return d ? `${d}d ${h}h` : `${h}h ${Math.floor((s % 3600) / 60)}m`;
};

// ------------------------------------------------------------------ DNS blocking

const PAUSES = [5, 30, 60];

export function DnsCard({ d, compact }: { d: DnsSummary; compact?: boolean }) {
  const qc = useQueryClient();
  const now = useNow();
  const [ask, setAsk] = useState<number | null>(null);
  const set = useMutation({
    mutationFn: (v: { enabled: boolean; minutes?: number }) => api<DnsSummary>(`/api/infra/dns/${d.instanceId}/blocking`, { body: v }),
    onSuccess: (r, v) => {
      qc.setQueryData<DnsSummary[]>(['infra', 'dns'], (old) => old?.map((x) => (x.instanceId === r.instanceId ? r : x)));
      toast.ok(v.enabled ? `${d.name}: blocking is back on` : `${d.name}: blocking off for ${v.minutes} min`);
      setAsk(null);
    },
    onError: (e) => toast.err(errorText(e)),
  });
  // A timer that just ran out: refresh so the badge flips back to "on".
  useEffect(() => {
    if (d.resumesAt && d.resumesAt <= now) void qc.invalidateQueries({ queryKey: ['infra', 'dns'] });
  }, [d.resumesAt, now, qc]);

  if (d.error) return <InfraError s={d} />;
  const label = d.type === 'pihole' ? 'blocking' : 'protection';
  const badge =
    d.blocking === true ? (
      <StatusBadge tone="ok" icon={ShieldCheck} label={`Blocking on`} size="sm" />
    ) : d.blocking === false ? (
      <StatusBadge tone="warn" icon={ShieldOff} label={d.resumesAt ? `Off · back in ${countdown(d.resumesAt - now)}` : 'Blocking off'} size="sm" />
    ) : (
      <StatusBadge tone="muted" label="Unknown" size="sm" />
    );
  return (
    <Card className="p-4">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 text-[15px] font-semibold">
          <Title type={d.type} name={d.name} version={compact ? undefined : d.version} />
        </div>
        {badge}
      </div>
      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm">
        <span><b className="tabular">{d.queries?.toLocaleString() ?? '—'}</b> queries</span>
        <span><b className="tabular">{d.blocked?.toLocaleString() ?? '—'}</b> blocked</span>
        <span><b className="tabular">{d.blockedPercent !== undefined ? `${d.blockedPercent}%` : '—'}</b> blocked share</span>
        {!compact && d.listSize !== undefined && <span className="text-fg-3">{d.listSize.toLocaleString()} domains on lists</span>}
        {!compact && d.clients !== undefined && <span className="text-fg-3">{d.clients} active clients</span>}
      </div>
      {d.blockedPercent !== undefined && <ProgressBar value={d.blockedPercent / 100} state="idle" height={5} className="mt-2" />}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {d.blocking === false ? (
          <Button size="sm" variant="primary" icon={ShieldCheck} loading={set.isPending} onClick={() => set.mutate({ enabled: true })}>
            Turn {label} back on
          </Button>
        ) : (
          <>
            <span className="text-[12.5px] text-fg-2">Turn off for</span>
            {PAUSES.map((m) => (
              <Button key={m} size="sm" icon={Timer} disabled={d.blocking === undefined} onClick={() => setAsk(m)}>
                {m} min
              </Button>
            ))}
          </>
        )}
      </div>
      <Confirm
        open={ask !== null}
        onClose={() => setAsk(null)}
        onConfirm={() => ask && set.mutate({ enabled: false, minutes: ask })}
        loading={set.isPending}
        title={`Turn off ad blocking for ${ask} minutes?`}
        confirmLabel={`Turn off for ${ask} min`}
      >
        {d.name} stops blocking ads and trackers for every device on your network. It turns itself back on after {ask} minutes; you can also turn it back on here at any time.
      </Confirm>
    </Card>
  );
}

export function DnsSection({ list }: { list: DnsSummary[] }) {
  if (!list.length) return null;
  return (
    <section>
      <SectionTitle><span className="inline-flex items-center gap-2"><ShieldBan className="size-4 text-accent" /> DNS blocking</span></SectionTitle>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {list.map((d) => <DnsCard key={d.instanceId} d={d} />)}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ Uptime Kuma

export const KUMA_TONE: Record<KumaStatus, { tone: Tone; label: string }> = {
  up: { tone: 'ok', label: 'Up' },
  down: { tone: 'err', label: 'Down' },
  pending: { tone: 'warn', label: 'Pending' },
  maintenance: { tone: 'info', label: 'Maintenance' },
  unknown: { tone: 'muted', label: 'Unknown' },
};

/** Same rule as the gateway: HTTPS monitors only. */
export function certIssue(m: KumaMonitor, days = 14): 'expired' | 'soon' | undefined {
  if (!m.url?.startsWith('https://') || m.certDaysRemaining === undefined) return undefined;
  if (m.certValid === false || m.certDaysRemaining < 0) return 'expired';
  return m.certDaysRemaining <= days ? 'soon' : undefined;
}

export function MonitorRow({ m }: { m: KumaMonitor }) {
  const t = KUMA_TONE[m.status];
  const cert = certIssue(m);
  return (
    <div className="flex items-center gap-3 px-4 py-2.5">
      <StatusBadge tone={t.tone} label={t.label} size="sm" className="w-[112px] shrink-0 justify-center" />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">{m.name}</div>
        <div className="truncate text-[12px] text-fg-3">{[m.type, m.url].filter(Boolean).join(' · ') || '—'}</div>
        {cert && (
          <div className={clsx('mt-0.5 text-[12px]', cert === 'expired' ? 'text-err' : 'text-warn')}>
            {cert === 'expired' ? '■ Certificate expired or invalid' : `▲ Certificate expires in ${m.certDaysRemaining} days`}
          </div>
        )}
      </div>
      <span className="tabular shrink-0 text-[12px] text-fg-2">{m.responseMs !== undefined ? `${m.responseMs} ms` : ''}</span>
    </div>
  );
}

export function kumaCounts(list: KumaSummary[]) {
  const all = list.flatMap((k) => k.monitors);
  return {
    total: all.length,
    up: all.filter((m) => m.status === 'up').length,
    down: all.filter((m) => m.status === 'down').length,
    pending: all.filter((m) => m.status === 'pending').length,
    maintenance: all.filter((m) => m.status === 'maintenance').length,
    certs: all.filter((m) => certIssue(m)).length,
  };
}

export function UptimeSection({ list }: { list: KumaSummary[] }) {
  if (!list.length) return null;
  const c = kumaCounts(list);
  const problems = list.flatMap((k) => k.monitors.filter((m) => m.status === 'down' || m.status === 'pending' || certIssue(m)));
  return (
    <section>
      <SectionTitle action={<Link to="/uptime" className="inline-flex items-center gap-0.5 text-[13px] font-medium text-accent">All monitors <ChevronRight className="size-4" /></Link>}>
        <span className="inline-flex items-center gap-2"><Activity className="size-4 text-accent" /> Uptime monitors</span>
      </SectionTitle>
      {list.filter((k) => k.error).map((k) => <InfraError key={k.instanceId} s={k} />)}
      {c.total > 0 && (
        <Card className="overflow-hidden">
          <div className="flex flex-wrap gap-2 px-4 py-3">
            <StatusBadge tone="ok" label={`${c.up} up`} size="sm" />
            {c.down > 0 && <StatusBadge tone="err" label={`${c.down} down`} size="sm" />}
            {c.pending > 0 && <StatusBadge tone="warn" label={`${c.pending} pending`} size="sm" />}
            {c.maintenance > 0 && <StatusBadge tone="info" label={`${c.maintenance} in maintenance`} size="sm" />}
            {c.certs > 0 && <StatusBadge tone="warn" icon={Lock} label={`${c.certs} certificate${c.certs > 1 ? 's' : ''} to renew`} size="sm" />}
          </div>
          {problems.length > 0 ? (
            <div className="divide-y divide-line border-t border-line">
              {problems.slice(0, 5).map((m) => <MonitorRow key={m.key} m={m} />)}
            </div>
          ) : (
            <p className="border-t border-line px-4 py-3 text-[12.5px] text-fg-2">● ✓ Every monitor is up.</p>
          )}
        </Card>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ Glances

function tempTone(t: GlancesHost['temps'][number]): 'err' | 'warn' | undefined {
  if (t.critical && t.value >= t.critical) return 'err';
  if (t.warning && t.value >= t.warning) return 'warn';
  return undefined;
}

export function GlancesCard({ h }: { h: GlancesHost }) {
  if (h.error) return <InfraError s={h} />;
  const mem = h.memTotal && h.memUsed !== undefined ? h.memUsed / h.memTotal : (h.memPercent ?? 0) / 100;
  const loadRatio = h.load && h.cores ? h.load[0] / h.cores : undefined;
  return (
    <Card className="min-w-0 space-y-4 p-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 text-[15px] font-semibold">
          <Title type="glances" name={h.hostname ? `${h.hostname}` : h.name} />
        </div>
        {h.uptime && <StatusBadge tone="ok" label={`Up ${h.uptime.replace(/,? \d+:\d+:\d+$/, '').replace(/ days?/, 'd')}`} size="sm" />}
      </div>
      <div className="flex flex-wrap gap-1.5 text-[12px]">
        {h.os && <Tag className="max-w-full truncate">{h.os}</Tag>}
        {h.cpuName && <Tag className="max-w-full truncate">{h.cpuName.replace(/\(R\)|\(TM\)|CPU /g, '').replace(/\s+/g, ' ')}</Tag>}
        {h.load && <Tag mono>load {h.load.map((x) => x.toFixed(2)).join(' ')}</Tag>}
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {h.cpuPercent !== undefined && <Meter label="CPU" value={h.cpuPercent / 100} sub={`${Math.round(h.cpuPercent)}%${h.cores ? ` of ${h.cores} cores` : ''}`} />}
        {(h.memTotal || h.memPercent !== undefined) && <Meter label="Memory" value={mem} sub={h.memTotal ? `${bytes(h.memUsed)} / ${bytes(h.memTotal)}` : `${Math.round(mem * 100)}%`} />}
        {loadRatio !== undefined && <Meter label="Load (1 min)" value={Math.min(1, loadRatio)} sub={`${Math.round(loadRatio * 100)}% of cores`} />}
        {h.filesystems.map((f) => <Meter key={f.mount} label={f.mount} value={f.percent / 100} sub={`${bytes(f.size - f.used)} free of ${bytes(f.size)}`} />)}
      </div>
      {h.temps.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {h.temps.map((t) => {
            const tone = tempTone(t);
            return (
              <Tag key={t.label} className={clsx(tone === 'err' && 'text-err', tone === 'warn' && 'text-warn')}>
                {tone ? <Dot tone={tone} className="size-2" /> : <Thermometer className="size-3" aria-hidden />}
                {t.label} {Math.round(t.value)}°C{tone === 'err' ? ' (critical)' : tone === 'warn' ? ' (hot)' : ''}
              </Tag>
            );
          })}
        </div>
      )}
    </Card>
  );
}

export function GlancesSection({ list }: { list: GlancesHost[] }) {
  if (!list.length) return null;
  return (
    <section>
      <SectionTitle><span className="inline-flex items-center gap-2"><Gauge className="size-4 text-accent" /> Hosts (Glances)</span></SectionTitle>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {list.map((h) => <GlancesCard key={h.instanceId} h={h} />)}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ TrueNAS

const ALERT_TONE: Record<TruenasSummary['alerts'][number]['severity'], Tone> = { err: 'err', warn: 'warn', info: 'info' };

export function TruenasCard({ t }: { t: TruenasSummary }) {
  if (t.error) return <InfraError s={t} />;
  return (
    <Card className="min-w-0 space-y-4 p-4">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1 text-[15px] font-semibold">
          <Title type="truenas" name={t.hostname ?? t.name} />
        </div>
        {t.uptimeSeconds !== undefined && <StatusBadge tone="ok" label={`Up ${uptimeText(t.uptimeSeconds)}`} size="sm" />}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {t.version && <Tag className="max-w-full truncate">{t.version}</Tag>}
        {t.model && <Tag className="max-w-full truncate">{t.model}</Tag>}
        {t.memory && <Tag>{bytes(t.memory)} RAM</Tag>}
      </div>
      <div className="divide-y divide-line rounded-xl border border-line">
        {t.pools.map((p) => (
          <div key={p.name} className="space-y-2 px-3 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <HardDrive className="size-4 shrink-0 text-fg-3" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-sm font-semibold">{p.name}</span>
              <StatusBadge tone={p.healthy ? 'ok' : 'err'} label={p.healthy ? 'Healthy' : p.status.charAt(0) + p.status.slice(1).toLowerCase()} size="sm" />
            </div>
            {p.size ? <Meter label="Used" value={(p.allocated ?? 0) / p.size} sub={`${bytes(p.free)} free of ${bytes(p.size)}`} /> : null}
          </div>
        ))}
        {!t.pools.length && <p className="px-3 py-2.5 text-sm text-fg-2">No pools.</p>}
      </div>
      {t.alerts.length > 0 && (
        <div className="space-y-1.5">
          {t.alerts.slice(0, 6).map((a) => (
            <div key={a.id} className="flex min-w-0 items-start gap-2 text-[12.5px]">
              <StatusBadge tone={ALERT_TONE[a.severity]} label={a.level.charAt(0) + a.level.slice(1).toLowerCase()} size="sm" className="w-[92px] shrink-0 justify-center" />
              <span className="min-w-0 flex-1 pt-0.5 break-words text-fg-2">{a.text}</span>
            </div>
          ))}
        </div>
      )}
      {t.diskTemps.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {t.diskTemps.map((d) => (
            <Tag key={d.disk} mono className={clsx(d.celsius >= 50 && 'text-warn')}>
              {d.celsius >= 50 ? <Dot tone="warn" className="size-2" /> : <Thermometer className="size-3" aria-hidden />}
              {d.disk} {d.celsius}°C
            </Tag>
          ))}
        </div>
      )}
    </Card>
  );
}

export function TruenasSection({ list }: { list: TruenasSummary[] }) {
  if (!list.length) return null;
  return (
    <section>
      <SectionTitle><span className="inline-flex items-center gap-2"><Database className="size-4 text-accent" /> NAS (TrueNAS)</span></SectionTitle>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {list.map((t) => <TruenasCard key={t.instanceId} t={t} />)}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ Portainer + Autobrr (summaries linking to their pages)

export function PortainerSection({ list }: { list: PortainerSummary[] }) {
  if (!list.length) return null;
  return (
    <section>
      <SectionTitle action={<Link to="/portainer" className="inline-flex items-center gap-0.5 text-[13px] font-medium text-accent">Manage <ChevronRight className="size-4" /></Link>}>
        <span className="inline-flex items-center gap-2"><ServiceIcon type="portainer" size={28} /> Docker (Portainer)</span>
      </SectionTitle>
      {list.map((p) =>
        p.error ? (
          <InfraError key={p.instanceId} s={p} />
        ) : (
          <Card key={p.instanceId} className="divide-y divide-line">
            {p.endpoints.map((e) => {
              const unhealthy = e.containers.filter((c) => c.health === 'unhealthy').length;
              return (
                <Link key={e.id} to={`/portainer?env=${p.instanceId}:${e.id}`} className="flex min-w-0 items-center gap-3 px-4 py-2.5 hover:bg-raised">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{e.name}</div>
                    <div className="truncate text-[12px] text-fg-3">{e.error ?? `${e.running ?? 0} running · ${e.stopped ?? 0} stopped`}</div>
                  </div>
                  {!e.up ? (
                    <StatusBadge tone="err" label="Down" size="sm" />
                  ) : unhealthy ? (
                    <StatusBadge tone="err" label={`${unhealthy} unhealthy`} size="sm" />
                  ) : e.error ? (
                    <StatusBadge tone="muted" label="Not readable" size="sm" />
                  ) : (
                    <StatusBadge tone="ok" label="Healthy" size="sm" />
                  )}
                  <ChevronRight className="size-4 shrink-0 text-fg-3" aria-hidden />
                </Link>
              );
            })}
          </Card>
        ),
      )}
    </section>
  );
}

export function AutobrrLink() {
  const { list } = useInstancesOf('autobrr');
  if (!list.length) return null;
  return (
    <section>
      <Link to="/autobrr" className="card flex min-w-0 items-center gap-3 p-4 hover:border-line-strong">
        <ServiceIcon type="autobrr" size={32} />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">Autobrr</div>
          <div className="truncate text-[12.5px] text-fg-3">IRC announce filters, recent releases and network health</div>
        </div>
        <ChevronRight className="size-4 shrink-0 text-fg-3" aria-hidden />
      </Link>
    </section>
  );
}

// ------------------------------------------------------------------ Home widget

export function InfraHomeWidget() {
  const { list } = useInstancesOf('pihole', 'adguard', 'uptimekuma');
  const hasDns = list.some((i) => i.type === 'pihole' || i.type === 'adguard');
  const hasKuma = list.some((i) => i.type === 'uptimekuma');
  const dns = useDns(hasDns);
  const kuma = useUptime(hasKuma);
  if (!hasDns && !hasKuma) return null;
  const c = kuma.data ? kumaCounts(kuma.data) : undefined;
  const down = kuma.data?.flatMap((k) => k.monitors.filter((m) => m.status === 'down')) ?? [];
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      {dns.data?.map((d) => <DnsCard key={d.instanceId} d={d} compact />)}
      {hasKuma && (
        <Link to="/uptime" className="card block min-w-0 p-4 hover:border-line-strong">
          <div className="flex min-w-0 items-center justify-between gap-2">
            <div className="min-w-0 text-[15px] font-semibold"><Title type="uptimekuma" name="Uptime" /></div>
            {c ? (
              c.down ? <StatusBadge tone="err" label={`${c.down} down`} size="sm" /> : <StatusBadge tone="ok" label={`All ${c.total} up`} size="sm" />
            ) : kuma.error ? (
              <StatusBadge tone="err" label="Unreachable" size="sm" />
            ) : null}
          </div>
          <p className="mt-2 truncate text-[12.5px] text-fg-2">
            {down.length ? `Down: ${down.map((m) => m.name).join(', ')}` : c ? `${c.up} up${c.pending ? ` · ${c.pending} pending` : ''}${c.certs ? ` · ${c.certs} certificate warning${c.certs > 1 ? 's' : ''}` : ''}` : 'Loading…'}
          </p>
        </Link>
      )}
    </div>
  );
}
