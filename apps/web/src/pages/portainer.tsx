import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Boxes, Layers, Lock, Play, Plus, RotateCw, Search, Settings2, Square, X } from 'lucide-react';
import type { PortainerAction, PortainerContainer, PortainerEndpoint, PortainerSummary } from '@controlarr/shared';
import { api, errorText } from '../lib/api';
import { relative } from '../lib/format';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Chip, Empty, IconButton, Input, SectionTitle, Skeleton, Tag } from '../components/ui';
import { StatusBadge, type Tone } from '../components/status';
import { Confirm, Sheet } from '../components/sheet';
import { toast } from '../components/toast';
import { InfraError, usePortainer } from './infra-sections';

function stateTone(c: PortainerContainer): { tone: Tone; label: string } {
  if (c.state === 'running') {
    if (c.health === 'unhealthy') return { tone: 'err', label: 'Unhealthy' };
    if (c.health === 'starting') return { tone: 'info', label: 'Starting' };
    return { tone: 'ok', label: c.health === 'healthy' ? 'Healthy' : 'Running' };
  }
  if (c.state === 'restarting') return { tone: 'warn', label: 'Restarting' };
  if (c.state === 'paused') return { tone: 'muted', label: 'Paused' };
  if (c.state === 'dead') return { tone: 'err', label: 'Dead' };
  return { tone: 'muted', label: c.state === 'exited' ? 'Stopped' : c.state };
}

const ACTION_LABEL: Record<PortainerAction, string> = { start: 'Start', stop: 'Stop', restart: 'Restart' };

/** Homelab-specific notes for the confirm dialog (Gluetun ↔ qBittorrent coupling). */
function actionNote(c: PortainerContainer, a: PortainerAction): string | null {
  const n = c.name.toLowerCase();
  if (n.includes('gluetun')) {
    if (a === 'stop') return '▲ qBittorrent runs inside Gluetun’s network: it loses all connectivity until Gluetun is started again.';
    if (a === 'restart') return 'A restart keeps the container ID, so qBittorrent stays attached to Gluetun.';
  }
  if (n.includes('qbittorrent') && a === 'restart') return 'A restart keeps qBittorrent attached to Gluetun (only a recreate would detach it).';
  return null;
}

export function PortainerPage() {
  const q = usePortainer();
  const [params, setParams] = useSearchParams();
  const list = q.data ?? [];
  const envs = list.flatMap((p) => p.endpoints.map((e) => ({ p, e, key: `${p.instanceId}:${e.id}` })));
  const sel = envs.find((x) => x.key === params.get('env')) ?? envs.find((x) => x.e.containers.length) ?? envs[0];
  return (
    <>
      <TopBar back="/more" title="Portainer" />
      <Page className="space-y-6">
        {q.isLoading && <Skeleton className="h-72 rounded-[var(--radius-card)]" />}
        {q.error && <p className="card p-4 text-sm text-err">■ {errorText(q.error)}</p>}
        {q.data && !list.length && (
          <Empty icon={Boxes} title="No Portainer connected" action={<Link to="/settings"><Button variant="primary">Add Portainer</Button></Link>}>
            Connect Portainer with an access token to start, stop and restart containers on every Docker host.
          </Empty>
        )}
        {list.filter((p) => p.error).map((p) => <InfraError key={p.instanceId} s={p} />)}
        {envs.length > 1 && (
          <div className="scrollbar-none -mx-4 flex gap-2 overflow-x-auto px-4">
            {envs.map((x) => (
              <Chip key={x.key} active={sel?.key === x.key} onClick={() => setParams({ env: x.key })} count={x.e.containers.length || undefined}>
                {x.e.name}
              </Chip>
            ))}
          </div>
        )}
        {sel && <Environment key={sel.key} p={sel.p} e={sel.e} />}
        {list.map((p) => <Stacks key={p.instanceId} p={p} />)}
      </Page>
    </>
  );
}

function Environment({ p, e }: { p: PortainerSummary; e: PortainerEndpoint }) {
  const qc = useQueryClient();
  const [term, setTerm] = useState('');
  const [action, setAction] = useState<{ c: PortainerContainer; a: PortainerAction } | null>(null);
  const [editing, setEditing] = useState(false);
  const run = useMutation({
    mutationFn: (v: { c: PortainerContainer; a: PortainerAction }) => api(`/api/infra/portainer/${p.instanceId}/endpoints/${e.id}/containers/${v.c.id}/${v.a}`, { method: 'POST' }),
    onSuccess: (_d, v) => {
      toast.ok(`${v.c.name}: ${v.a} done`);
      setAction(null);
      void qc.invalidateQueries({ queryKey: ['infra', 'portainer'] });
    },
    onError: (err) => toast.err(errorText(err)),
  });
  const groups = useMemo(() => {
    const m = new Map<string, PortainerContainer[]>();
    for (const c of e.containers.filter((c) => !term || `${c.name} ${c.image}`.toLowerCase().includes(term.toLowerCase()))) {
      const k = c.stack ?? '';
      m.set(k, [...(m.get(k) ?? []), c]);
    }
    return [...m.entries()];
  }, [e.containers, term]);

  if (e.error && !e.containers.length) return <p className="card p-4 text-sm text-fg-2">{e.up ? '◌' : '■'} {e.name}: {e.error}</p>;
  return (
    <section>
      <SectionTitle action={<Button size="sm" variant="ghost" icon={Settings2} onClick={() => setEditing(true)}>Protected</Button>}>
        <span className="inline-flex min-w-0 items-center gap-2">
          <span className="truncate">{e.name}</span>
          <span className="shrink-0 text-[12px] font-normal text-fg-3">{e.running ?? 0} running · {e.stopped ?? 0} stopped</span>
        </span>
      </SectionTitle>
      <Input icon={Search} value={term} onChange={(ev) => setTerm(ev.target.value)} placeholder="Filter containers…" className="mb-3" aria-label="Filter containers" />
      <div className="space-y-4">
        {groups.map(([stack, cs]) => (
          <Card key={stack} className="divide-y divide-line overflow-hidden">
            {stack && (
              <div className="flex items-center gap-2 bg-raised/50 px-4 py-2 text-[12.5px] font-semibold text-fg-2">
                <Layers className="size-3.5" aria-hidden /> {stack}
              </div>
            )}
            {cs.map((c) => {
              const t = stateTone(c);
              const running = c.state === 'running';
              return (
                <div key={c.id} className="flex min-w-0 items-center gap-3 px-4 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5 text-sm font-semibold">
                      <span className="truncate">{c.name}</span>
                      {c.protected && <Lock className="size-3.5 shrink-0 text-fg-3" aria-label="Protected: never touched by ControlARR" />}
                    </div>
                    <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5 text-[12px] text-fg-3">
                      <StatusBadge tone={t.tone} label={t.label} size="sm" />
                      <span className="min-w-0 truncate font-mono">{c.image}</span>
                    </div>
                    <div className="mt-0.5 truncate text-[11.5px] text-fg-3">{c.status}</div>
                  </div>
                  {c.protected ? (
                    <Tag className="shrink-0"><Lock className="size-3" />Protected</Tag>
                  ) : (
                    <div className="flex shrink-0">
                      {running ? (
                        <>
                          <IconButton icon={RotateCw} label={`Restart ${c.name}`} onClick={() => setAction({ c, a: 'restart' })} />
                          <IconButton icon={Square} label={`Stop ${c.name}`} tone="danger" onClick={() => setAction({ c, a: 'stop' })} />
                        </>
                      ) : (
                        <IconButton icon={Play} label={`Start ${c.name}`} onClick={() => setAction({ c, a: 'start' })} />
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </Card>
        ))}
        {!groups.length && <p className="card p-4 text-sm text-fg-2">No containers match.</p>}
      </div>
      <Confirm
        open={Boolean(action)}
        onClose={() => setAction(null)}
        onConfirm={() => action && run.mutate(action)}
        loading={run.isPending}
        danger={action?.a !== 'start'}
        title={action ? `${ACTION_LABEL[action.a]} ${action.c.name}?` : ''}
        confirmLabel={action ? ACTION_LABEL[action.a] : 'Confirm'}
      >
        {action && actionNote(action.c, action.a) && <p className="mb-2">{actionNote(action.c, action.a)}</p>}
        {action?.a === 'stop'
          ? 'It stays stopped until you start it again (a restart policy or autoheal may start it on its own).'
          : `ControlARR only asks Docker to ${action?.a} it. It never pulls or recreates containers.`}
      </Confirm>
      {editing && <ProtectedEditor open onClose={() => setEditing(false)} p={p} />}
    </section>
  );
}

function ProtectedEditor({ open, onClose, p }: { open: boolean; onClose: () => void; p: PortainerSummary }) {
  const qc = useQueryClient();
  const [names, setNames] = useState<string[]>(p.protectedNames);
  const [add, setAdd] = useState('');
  const save = useMutation({
    mutationFn: () => api<{ names: string[] }>(`/api/infra/portainer/${p.instanceId}/protected`, { method: 'PUT', body: { names } }),
    onSuccess: () => {
      toast.ok('Protected list saved');
      void qc.invalidateQueries({ queryKey: ['infra', 'portainer'] });
      onClose();
    },
    onError: (e) => toast.err(errorText(e)),
  });
  const push = () => {
    const n = add.trim().toLowerCase();
    if (n && !names.includes(n)) setNames([...names, n]);
    setAdd('');
  };
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="Protected containers"
      subtitle={p.name}
      size="sm"
      footer={<Button variant="primary" className="w-full" loading={save.isPending} onClick={() => save.mutate()}>Save</Button>}
    >
      <p className="text-sm text-fg-2">ControlARR never starts, stops or restarts these. Matches the container name or its Compose service name.</p>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {names.map((n) => (
          <span key={n} className="inline-flex h-8 items-center gap-1 rounded-full border border-line bg-raised pr-1 pl-3 text-[13px]">
            <Lock className="size-3 text-fg-3" aria-hidden /> {n}
            <button className="grid size-6 place-items-center rounded-full hover:bg-surface" aria-label={`Remove ${n}`} onClick={() => setNames(names.filter((x) => x !== n))}>
              <X className="size-3.5" />
            </button>
          </span>
        ))}
        {!names.length && <span className="text-[12.5px] text-fg-3">Nothing protected.</span>}
      </div>
      <form className="mt-3 flex gap-2" onSubmit={(e) => { e.preventDefault(); push(); }}>
        <Input value={add} onChange={(e) => setAdd(e.target.value)} placeholder="container name" className="min-w-0 flex-1" aria-label="Container name to protect" />
        <Button type="submit" icon={Plus} disabled={!add.trim()}>Add</Button>
      </form>
    </Sheet>
  );
}

function Stacks({ p }: { p: PortainerSummary }) {
  if (!p.stacks.length) return null;
  const envName = (id: number) => p.endpoints.find((e) => e.id === id)?.name ?? `environment ${id}`;
  return (
    <section>
      <SectionTitle><span className="inline-flex items-center gap-2"><Layers className="size-4 text-accent" /> Stacks <span className="text-[12px] font-normal text-fg-3">read-only</span></span></SectionTitle>
      <Card className="divide-y divide-line">
        {p.stacks.map((s) => (
          <div key={s.id} className="flex min-w-0 items-center gap-3 px-4 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{s.name}</div>
              <div className="truncate text-[12px] text-fg-3">
                {s.type} · {envName(s.endpointId)}{s.updatedAt ? ` · updated ${relative(s.updatedAt * 1000)}` : ''}
              </div>
            </div>
            <StatusBadge tone={s.active ? 'ok' : 'muted'} label={s.active ? 'Active' : 'Inactive'} size="sm" />
          </div>
        ))}
      </Card>
    </section>
  );
}
