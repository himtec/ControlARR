import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Container, Lock, RotateCw, Link2, Search } from 'lucide-react';
import type { AgentContainer, AgentCoupling, InstancePublic, RecreateResult } from '@controlarr/shared';
import { api, errorText, svc } from '../lib/api';
import { useAgent } from '../lib/containers';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Chip, Empty, Input, Skeleton } from '../components/ui';
import { Dot, StatusBadge, type Tone } from '../components/status';
import { Confirm, Sheet } from '../components/sheet';
import { toast } from '../components/toast';

export { useAgent };

export function useContainers(agent?: InstancePublic) {
  return useQuery({
    queryKey: ['agent', agent?.id, 'containers'],
    queryFn: () => api<AgentContainer[]>(svc(agent!.id, '/v1/containers')),
    enabled: Boolean(agent),
    refetchInterval: 10_000,
  });
}

/** "Re-attach qBittorrent" through the helper: compose up --force-recreate --no-deps qbittorrent + verify. */
export function useReattach(agent?: InstancePublic) {
  const qc = useQueryClient();
  const [result, setResult] = useState<RecreateResult | null>(null);
  const m = useMutation({
    mutationFn: () => api<RecreateResult>(svc(agent!.id, '/v1/actions/recreate-qbittorrent'), { method: 'POST' }),
    onSuccess: (r) => {
      setResult(r);
      if (r.ok) toast.ok('qBittorrent re-attached to Gluetun and verified');
      else toast.err('Re-attach finished but verification failed — see the log');
      qc.invalidateQueries({ queryKey: ['agent'] });
      qc.invalidateQueries({ queryKey: ['vpn'] });
      qc.invalidateQueries({ queryKey: ['overview'] });
    },
    onError: (e) => toast.err(errorText(e)),
  });
  return { ...m, result, clear: () => setResult(null) };
}

export function ReattachLog({ result, onClose }: { result: RecreateResult | null; onClose: () => void }) {
  return (
    <Sheet open={Boolean(result)} onClose={onClose} title="Re-attach result" size="md">
      {result && (
        <>
          <StatusBadge tone={result.ok ? 'ok' : 'err'} label={result.ok ? 'Attached and verified' : 'Needs attention'} />
          <pre className="mt-3 overflow-x-auto rounded-xl bg-bg p-3 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap">{result.log.join('\n')}</pre>
        </>
      )}
    </Sheet>
  );
}

const healthTone = (c: AgentContainer): { tone: Tone; label: string } => {
  if (c.state !== 'running') return { tone: 'err', label: c.state === 'exited' ? 'Stopped' : c.state };
  if (c.health === 'unhealthy') return { tone: 'err', label: 'Unhealthy' };
  if (c.health === 'starting') return { tone: 'info', label: 'Starting' };
  if (c.health === 'healthy') return { tone: 'ok', label: 'Healthy' };
  return { tone: 'ok', label: 'Running' };
};

const RESTART_NOTE: Record<string, string> = {
  gluetun: 'Restarting keeps the same container ID, so qBittorrent stays attached. The VPN drops for a few seconds and torrents pause.',
  qbittorrent: 'Torrents stop briefly. qBittorrent keeps its link to Gluetun (a restart is not a recreate).',
};

export function ContainersPage() {
  const agent = useAgent();
  const qc = useQueryClient();
  const { data, isLoading, error } = useContainers(agent);
  const coupling = useQuery({
    queryKey: ['agent', agent?.id, 'coupling'],
    queryFn: () => api<AgentCoupling>(svc(agent!.id, '/v1/coupling')),
    enabled: Boolean(agent),
    refetchInterval: 15_000,
  });
  const reattach = useReattach(agent);
  const [filter, setFilter] = useState<'all' | 'problems'>('all');
  const [q, setQ] = useState('');
  const [restarting, setRestarting] = useState<AgentContainer | null>(null);
  const [confirmReattach, setConfirmReattach] = useState(false);
  const restart = useMutation({
    mutationFn: (c: AgentContainer) => api(svc(agent!.id, `/v1/actions/restart/${encodeURIComponent(c.name)}`), { method: 'POST' }),
    onSuccess: (_d, c) => {
      toast.ok(`${c.name} restarting`);
      setRestarting(null);
      setTimeout(() => qc.invalidateQueries({ queryKey: ['agent'] }), 2000);
    },
    onError: (e) => toast.err(errorText(e)),
  });

  const problems = (data ?? []).filter((c) => healthTone(c).tone === 'err');
  const list = useMemo(() => {
    let l = filter === 'problems' ? problems : (data ?? []);
    if (q.trim()) l = l.filter((c) => c.name.includes(q.trim().toLowerCase()) || c.image.includes(q.trim().toLowerCase()));
    return l;
  }, [data, filter, problems, q]);

  if (!agent)
    return (
      <>
        <TopBar back="/more" title="Containers" />
        <Page>
          <Empty icon={Container} title="Container control is off" action={<Link to="/settings"><Button variant="primary">Open Settings</Button></Link>}>
            Turn it on in Settings → Container control to see container health, restart containers and re-attach qBittorrent.
          </Empty>
        </Page>
      </>
    );

  return (
    <>
      <TopBar back="/more" title="Containers" />
      <Page className="space-y-4">
        {coupling.data && (
          <Card className="flex flex-wrap items-center gap-3 p-4">
            <Link2 className="size-5 text-accent" aria-hidden />
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold">Gluetun ↔ qBittorrent</div>
              <div className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-fg-2">
                <Dot tone={coupling.data.attached ? 'ok' : coupling.data.attached === false ? 'err' : 'muted'} />
                {coupling.data.attached ? `Attached to current Gluetun (${coupling.data.gluetun?.id})` : coupling.data.attached === false ? 'Detached — points at an old Gluetun container' : 'Unknown'}
              </div>
            </div>
            <Button size="sm" variant={coupling.data.attached === false ? 'primary' : 'secondary'} icon={Link2} loading={reattach.isPending} onClick={() => setConfirmReattach(true)}>
              Re-attach
            </Button>
          </Card>
        )}
        <div className="flex gap-2">
          <Input data-search icon={Search} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter containers" className="min-w-0 flex-1" aria-label="Filter containers" />
        </div>
        <div className="flex gap-2">
          <Chip active={filter === 'all'} onClick={() => setFilter('all')} count={data?.length}>All</Chip>
          <Chip active={filter === 'problems'} onClick={() => setFilter('problems')} count={problems.length}>Problems</Chip>
        </div>
        {error && <p className="card p-4 text-sm text-err">■ {errorText(error)}</p>}
        {isLoading ? (
          <Skeleton className="h-72 rounded-[var(--radius-card)]" />
        ) : (
          <Card className="divide-y divide-line overflow-hidden">
            {list.map((c) => {
              const h = healthTone(c);
              return (
                <div key={c.id} className="flex items-center gap-3 px-4 py-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-sm font-semibold">
                      {c.name}
                      {c.protected && <Lock className="size-3.5 text-fg-3" aria-label="Protected: never touched by ControlARR" />}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[12px] text-fg-3">
                      <StatusBadge tone={h.tone} label={h.label} size="sm" />
                      <span className="truncate">{c.status}</span>
                    </div>
                    <div className="mt-1 truncate font-mono text-[11px] text-fg-3">
                      {c.image}
                      {c.networkMode?.startsWith('container:') && <span className="text-fg-2"> · net {c.networkMode}</span>}
                    </div>
                  </div>
                  <Button size="sm" icon={c.protected ? Lock : RotateCw} disabled={!c.canRestart} title={c.protected ? 'Protected: ControlARR never restarts this container' : `Restart ${c.name}`} onClick={() => setRestarting(c)}>
                    {c.protected ? 'Protected' : 'Restart'}
                  </Button>
                </div>
              );
            })}
          </Card>
        )}
        <p className="text-[12px] text-fg-3">ControlARR never pulls, updates or recreates images — your auto-updater, watchdog and autoheal stay in charge.</p>
      </Page>
      <Confirm open={Boolean(restarting)} onClose={() => setRestarting(null)} onConfirm={() => restarting && restart.mutate(restarting)} loading={restart.isPending} title={`Restart ${restarting?.name}?`} confirmLabel="Restart">
        {RESTART_NOTE[restarting?.name ?? ''] ?? 'The container stops and starts again. Its ID and settings stay the same.'}
      </Confirm>
      <Confirm
        open={confirmReattach}
        onClose={() => setConfirmReattach(false)}
        onConfirm={() => {
          setConfirmReattach(false);
          reattach.mutate();
        }}
        title="Re-attach qBittorrent to Gluetun?"
        confirmLabel="Re-attach"
      >
        Runs <code className="font-mono text-[12px]">docker compose up -d --force-recreate --no-deps qbittorrent</code> on the machine that runs your media apps, then checks that qBittorrent uses the current Gluetun network and the same public IP. Gluetun itself is not touched. Refused while Gluetun is unhealthy.
      </Confirm>
      <ReattachLog result={reattach.result} onClose={reattach.clear} />
    </>
  );
}
