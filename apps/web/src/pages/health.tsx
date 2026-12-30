import { useQueries } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Activity, Container, HardDrive, HeartPulse, ShieldCheck, Download } from 'lucide-react';
import type { InstancePublic, TestResult } from '@controlarr/shared';
import { api } from '../lib/api';
import { useInstances } from '../lib/instances';
import { bytes } from '../lib/format';
import { useOverview } from './home';
import { useAgent, useContainers } from './containers';
import { Page, TopBar } from '../components/shell';
import { Card, SectionTitle, Skeleton } from '../components/ui';
import { Dot, StatusBadge, type Tone } from '../components/status';
import { ProgressBar } from '../components/media';
import { ServiceIcon } from '../components/service-icon';

/** Connection test for every enabled service (cached 30 s). */
export function useServiceTests(list: InstancePublic[]) {
  return useQueries({
    queries: list.map((i) => ({
      queryKey: ['test', i.id],
      queryFn: () => api<TestResult>(`/api/instances/${i.id}/test`, { method: 'POST' }),
      staleTime: 30_000,
      refetchInterval: 60_000,
      meta: { persist: false },
    })),
  });
}

export function HealthPage() {
  const { data: instances } = useInstances();
  const enabled = (instances ?? []).filter((i) => i.enabled);
  const tests = useServiceTests(enabled);
  const { data: ov, isLoading } = useOverview();
  const agent = useAgent();
  const containers = useContainers(agent);

  const issues = (ov?.health ?? []).flatMap((h) => h.issues.filter((i) => i.type !== 'ok').map((i) => ({ ...i, app: h.name, instanceId: h.instanceId })));
  const down = tests.filter((t) => t.data && !t.data.ok).length;
  const badContainers = (containers.data ?? []).filter((c) => c.state !== 'running' || c.health === 'unhealthy');
  const vpnProblems = (ov?.vpn ?? []).filter((v) => !v.reachable || v.state !== 'running' || v.coupling?.match === false || v.coupling?.networkAttached === false);
  const qbitProblems = (ov?.downloads ?? []).filter((d) => !d.reachable || d.counts.errored > 0);
  const disks = new Map<string, { path: string; free: number; total: number }>();
  for (const h of ov?.health ?? []) for (const d of h.disks) if (d.totalSpace > 0) disks.set(`${d.path}-${d.totalSpace}`, { path: d.path, free: d.freeSpace, total: d.totalSpace });
  const fullDisks = [...disks.values()].filter((d) => 1 - d.free / d.total > 0.85);
  const total = down + issues.length + badContainers.length + vpnProblems.length + qbitProblems.length + fullDisks.length;

  return (
    <>
      <TopBar back="/more" title="Health" />
      <Page className="space-y-6">
        <Card className="flex items-center gap-4 p-5">
          <span className={`grid size-14 place-items-center rounded-2xl ${total ? 'bg-warn/15 text-warn' : 'bg-ok/15 text-ok'}`}>
            <HeartPulse className="size-7" aria-hidden />
          </span>
          <div>
            <StatusBadge tone={total ? 'warn' : 'ok'} label={total ? `${total} thing${total > 1 ? 's' : ''} need attention` : 'Everything looks healthy'} size="lg" />
            <p className="mt-1.5 text-[13px] text-fg-2">
              {enabled.length} services · {issues.length} app warning{issues.length === 1 ? '' : 's'} · {badContainers.length} container problem{badContainers.length === 1 ? '' : 's'}
            </p>
          </div>
        </Card>

        <section>
          <SectionTitle><span className="inline-flex items-center gap-2"><Activity className="size-4 text-accent" /> Services</span></SectionTitle>
          <Card className="divide-y divide-line">
            {enabled.map((i, k) => {
              const t = tests[k];
              const tone: Tone = !t?.data ? 'muted' : t.data.ok ? 'ok' : 'err';
              return (
                <div key={i.id} className="flex items-center gap-3 px-4 py-2.5">
                  <ServiceIcon type={i.type} size={32} />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium">{i.name}</div>
                    <div className="truncate text-[12px] text-fg-3">{t?.data ? `${t.data.message}${t.data.hint ? ` — ${t.data.hint}` : ''}` : 'Checking…'}</div>
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-[12px] text-fg-2">
                    <Dot tone={tone} />
                    {tone === 'ok' ? `${t?.data?.latencyMs ?? '–'} ms` : tone === 'err' ? 'Down' : '…'}
                  </span>
                </div>
              );
            })}
          </Card>
        </section>

        {(vpnProblems.length > 0 || qbitProblems.length > 0) && (
          <section>
            <SectionTitle><span className="inline-flex items-center gap-2"><ShieldCheck className="size-4 text-accent" /> VPN & downloads</span></SectionTitle>
            <Card className="divide-y divide-line">
              {vpnProblems.map((v) => (
                <Link key={v.instanceId} to={`/vpn/${v.instanceId}`} className="flex items-center gap-3 px-4 py-3 text-sm hover:bg-raised">
                  <StatusBadge tone="err" label={!v.reachable ? 'Unreachable' : v.state !== 'running' ? 'VPN down' : v.coupling?.networkAttached === false ? 'Detached' : 'IP leak'} size="sm" />
                  <span>{v.name}</span>
                </Link>
              ))}
              {qbitProblems.map((d) => (
                <Link key={d.instanceId} to={`/downloads/${d.instanceId}`} className="flex items-center gap-3 px-4 py-3 text-sm hover:bg-raised">
                  <Download className="size-4 text-fg-3" aria-hidden />
                  <span className="flex-1">{d.name}</span>
                  <StatusBadge tone="err" label={!d.reachable ? 'Unreachable' : `${d.counts.errored} errored`} size="sm" />
                </Link>
              ))}
            </Card>
          </section>
        )}

        <section>
          <SectionTitle><span className="inline-flex items-center gap-2"><HeartPulse className="size-4 text-accent" /> App health checks</span></SectionTitle>
          {isLoading ? (
            <Skeleton className="h-24 rounded-[var(--radius-card)]" />
          ) : issues.length ? (
            <Card className="divide-y divide-line">
              {issues.map((i, k) => (
                <div key={k} className="flex items-start gap-3 px-4 py-3 text-[13px]">
                  <StatusBadge tone={i.type === 'error' ? 'err' : i.type === 'warning' ? 'warn' : 'info'} label={i.type === 'error' ? 'Error' : i.type === 'warning' ? 'Warning' : 'Notice'} size="sm" />
                  <div className="min-w-0 flex-1">
                    <span className="text-fg-3">{i.app}: </span>
                    {i.message}
                    {i.wikiUrl && <a href={i.wikiUrl} target="_blank" rel="noreferrer" className="ml-1 text-accent">How to fix</a>}
                  </div>
                </div>
              ))}
            </Card>
          ) : (
            <Card className="p-4 text-sm text-fg-2">● ✓ No warnings from Sonarr, Radarr, Lidarr or Prowlarr.</Card>
          )}
        </section>

        {agent && (
          <section>
            <SectionTitle action={<Link to="/containers" className="text-[13px] font-medium text-accent">All containers</Link>}>
              <span className="inline-flex items-center gap-2"><Container className="size-4 text-accent" /> Containers</span>
            </SectionTitle>
            <Card className="divide-y divide-line">
              {badContainers.length ? (
                badContainers.map((c) => (
                  <div key={c.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                    <StatusBadge tone="err" label={c.state !== 'running' ? 'Stopped' : 'Unhealthy'} size="sm" />
                    <span className="font-medium">{c.name}</span>
                    <span className="truncate text-[12px] text-fg-3">{c.status}</span>
                  </div>
                ))
              ) : (
                <div className="p-4 text-sm text-fg-2">● ✓ All {containers.data?.length ?? 0} containers running.</div>
              )}
            </Card>
          </section>
        )}

        <section>
          <SectionTitle><span className="inline-flex items-center gap-2"><HardDrive className="size-4 text-accent" /> Storage</span></SectionTitle>
          <Card className="space-y-4 p-4">
            {[...disks.values()].map((d) => {
              const used = 1 - d.free / d.total;
              return (
                <div key={d.path + d.total}>
                  <div className="mb-1.5 flex justify-between text-[13px]">
                    <span className="font-medium">{d.path}</span>
                    <span className="tabular text-fg-2">{bytes(d.free)} free of {bytes(d.total)}</span>
                  </div>
                  <ProgressBar value={used} state={used > 0.9 ? 'error' : used > 0.85 ? 'warn' : 'done'} height={8} />
                </div>
              );
            })}
            {!disks.size && <p className="text-sm text-fg-3">No disk information yet.</p>}
          </Card>
        </section>
      </Page>
    </>
  );
}
