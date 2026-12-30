import { useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Hash, Rss } from 'lucide-react';
import type { AutobrrFilter, AutobrrNetwork, AutobrrRelease, AutobrrReleaseStatus, AutobrrSummary } from '@controlarr/shared';
import { api, errorText } from '../lib/api';
import { bytes, relative } from '../lib/format';
import { useInstancesOf } from '../lib/instances';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Chip, Empty, Segmented, Skeleton, Tag, Toggle } from '../components/ui';
import { StatusBadge, type Tone } from '../components/status';
import { toast } from '../components/toast';
import { InfraError } from './infra-sections';

type Tab = 'releases' | 'filters' | 'irc';

const REL_TONE: Record<AutobrrReleaseStatus, { tone: Tone; label: string }> = {
  approved: { tone: 'ok', label: 'Sent' },
  rejected: { tone: 'muted', label: 'Rejected' },
  pending: { tone: 'info', label: 'Pending' },
  error: { tone: 'err', label: 'Error' },
  unknown: { tone: 'muted', label: 'Unknown' },
};

function netTone(n: AutobrrNetwork): { tone: Tone; label: string } {
  if (!n.enabled) return { tone: 'muted', label: 'Disabled' };
  if (!n.connected) return { tone: 'err', label: 'Disconnected' };
  if (!n.healthy) return { tone: 'warn', label: 'Connected, unhealthy' };
  return { tone: 'ok', label: 'Healthy' };
}

export function AutobrrPage() {
  const { iid } = useParams();
  const { list, isLoading } = useInstancesOf('autobrr');
  if (isLoading) return null;
  if (!list.length)
    return (
      <>
        <TopBar back="/more" title="Autobrr" />
        <Page>
          <Empty icon={Rss} title="No Autobrr connected" action={<Link to="/settings"><Button variant="primary">Add Autobrr</Button></Link>}>
            Connect Autobrr with an API key to manage IRC announce filters and see what it grabbed.
          </Empty>
        </Page>
      </>
    );
  const inst = list.find((i) => i.id === iid);
  if (!inst) return <Navigate to={`/autobrr/${list[0].id}`} replace />;
  return <AutobrrInstance iid={inst.id} others={list} />;
}

function AutobrrInstance({ iid, others }: { iid: string; others: Array<{ id: string; name: string }> }) {
  const nav = useNavigate();
  const [tab, setTab] = useState<Tab>('releases');
  const q = useQuery({ queryKey: ['infra', 'autobrr', iid], queryFn: () => api<AutobrrSummary>(`/api/infra/autobrr/${iid}`), refetchInterval: 20_000 });
  const s = q.data;
  const unhealthy = s?.networks.filter((n) => n.enabled && (!n.connected || !n.healthy)).length ?? 0;
  return (
    <>
      <TopBar back="/more" title="Autobrr" />
      <Page className="space-y-4">
        {others.length > 1 && (
          <div className="scrollbar-none -mx-4 flex gap-2 overflow-x-auto px-4">
            {others.map((o) => <Chip key={o.id} active={o.id === iid} onClick={() => nav(`/autobrr/${o.id}`)}>{o.name}</Chip>)}
          </div>
        )}
        {q.isLoading && <Skeleton className="h-72 rounded-[var(--radius-card)]" />}
        {q.error && <p className="card p-4 text-sm text-err">■ {errorText(q.error)}</p>}
        {s?.error && <InfraError s={s} />}
        {s?.reachable && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge tone="ok" label={`Running${s.version ? ` ${s.version}` : ''}`} size="sm" />
              <StatusBadge tone={s.filters.some((f) => f.enabled) ? 'ok' : 'warn'} label={`${s.filters.filter((f) => f.enabled).length} of ${s.filters.length} filters on`} size="sm" />
              {s.networks.length > 0 && (unhealthy ? <StatusBadge tone="err" label={`${unhealthy} IRC network${unhealthy > 1 ? 's' : ''} down`} size="sm" /> : <StatusBadge tone="ok" label="IRC healthy" size="sm" />)}
            </div>
            <Segmented<Tab>
              value={tab}
              onChange={setTab}
              options={[
                { value: 'releases', label: 'Releases' },
                { value: 'filters', label: 'Filters' },
                { value: 'irc', label: `IRC${unhealthy ? ` (${unhealthy})` : ''}` },
              ]}
            />
            {tab === 'releases' && <Releases list={s.releases} />}
            {tab === 'filters' && <Filters iid={iid} list={s.filters} />}
            {tab === 'irc' && <Networks list={s.networks} />}
          </>
        )}
      </Page>
    </>
  );
}

function Releases({ list }: { list: AutobrrRelease[] }) {
  const [only, setOnly] = useState<'all' | 'sent' | 'problems'>('all');
  const shown = list.filter((r) => only === 'all' || (only === 'sent' ? r.status === 'approved' : r.status === 'error' || r.status === 'rejected'));
  if (!list.length) return <p className="card p-4 text-sm text-fg-2">No releases yet. They appear here as announces arrive on IRC.</p>;
  return (
    <>
      <div className="flex gap-2">
        <Chip active={only === 'all'} onClick={() => setOnly('all')} count={list.length}>All</Chip>
        <Chip active={only === 'sent'} onClick={() => setOnly('sent')} count={list.filter((r) => r.status === 'approved').length}>Sent</Chip>
        <Chip active={only === 'problems'} onClick={() => setOnly('problems')} count={list.filter((r) => r.status === 'error' || r.status === 'rejected').length}>Rejected</Chip>
      </div>
      <Card className="divide-y divide-line overflow-hidden">
        {shown.map((r) => {
          const t = REL_TONE[r.status];
          return (
            <div key={r.id} className="px-4 py-3">
              <div className="font-mono text-[12px] leading-snug break-all">{r.title}</div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[12px] text-fg-3">
                <StatusBadge tone={t.tone} label={t.label} size="sm" />
                {r.filter && <Tag className="max-w-full truncate">{r.filter}</Tag>}
                {r.indexer && <span>{r.indexer}</span>}
                {r.size && <span className="tabular">· {bytes(r.size)}</span>}
                {r.timestamp && <span>· {relative(r.timestamp)}</span>}
              </div>
              {r.actions.length > 0 && r.status !== 'rejected' && (
                <div className="mt-1 text-[12px] text-fg-2">→ {r.actions.map((a) => `${a.client ?? a.name}${a.status === 'approved' ? '' : ` (${REL_TONE[a.status].label.toLowerCase()})`}`).join(', ')}</div>
              )}
              {r.reasons.length > 0 && (
                <ul className="mt-1 space-y-0.5">
                  {r.reasons.map((x, i) => <li key={i} className="text-[12px] break-words text-fg-2">◌ {x}</li>)}
                </ul>
              )}
            </div>
          );
        })}
        {!shown.length && <p className="px-4 py-3 text-sm text-fg-2">Nothing here.</p>}
      </Card>
    </>
  );
}

function Filters({ iid, list }: { iid: string; list: AutobrrFilter[] }) {
  const qc = useQueryClient();
  const toggle = useMutation({
    mutationFn: (f: AutobrrFilter) => api(`/api/infra/autobrr/${iid}/filters/${f.id}`, { method: 'PUT', body: { enabled: !f.enabled } }),
    onMutate: (f) => {
      qc.setQueryData<AutobrrSummary>(['infra', 'autobrr', iid], (old) => old && { ...old, filters: old.filters.map((x) => (x.id === f.id ? { ...x, enabled: !f.enabled } : x)) });
    },
    onSuccess: (_d, f) => toast.ok(`${f.name}: ${f.enabled ? 'off' : 'on'}`),
    onError: (e) => {
      toast.err(errorText(e));
      void qc.invalidateQueries({ queryKey: ['infra', 'autobrr', iid] });
    },
  });
  if (!list.length) return <p className="card p-4 text-sm text-fg-2">No filters yet. Create them in Autobrr.</p>;
  return (
    <Card className="divide-y divide-line overflow-hidden">
      {list.map((f) => (
        <div key={f.id} className="flex min-w-0 items-center gap-3 px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold">{f.name}</div>
            <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5 text-[12px] text-fg-3">
              <StatusBadge tone={f.enabled ? 'ok' : 'muted'} label={f.enabled ? 'On' : 'Off'} size="sm" />
              {f.priority !== undefined && <span>priority {f.priority}</span>}
              {f.actions !== undefined && <span>· {f.actions} action{f.actions === 1 ? '' : 's'}</span>}
              {f.indexers.length > 0 && <span className="min-w-0 truncate">· {f.indexers.join(', ')}</span>}
            </div>
            {f.enabled && f.actions === 0 && <div className="mt-1 text-[12px] text-warn">▲ No actions: matches are not sent anywhere.</div>}
          </div>
          <Toggle checked={f.enabled} onChange={() => toggle.mutate(f)} label={`${f.enabled ? 'Turn off' : 'Turn on'} ${f.name}`} />
        </div>
      ))}
    </Card>
  );
}

function Networks({ list }: { list: AutobrrNetwork[] }) {
  if (!list.length) return <p className="card p-4 text-sm text-fg-2">No IRC networks configured.</p>;
  return (
    <div className="space-y-3">
      {list.map((n) => {
        const t = netTone(n);
        return (
          <Card key={n.id} className="p-4">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate text-sm font-semibold">{n.name}</div>
                <div className="truncate font-mono text-[11.5px] text-fg-3">{n.server}{n.nick ? ` · ${n.nick}` : ''}</div>
              </div>
              <StatusBadge tone={t.tone} label={t.label} size="sm" />
            </div>
            {n.connectedSince && n.connected && <p className="mt-1 text-[12px] text-fg-3">Connected {relative(n.connectedSince)}</p>}
            {n.errors.map((e, i) => <p key={i} className="mt-1 text-[12px] break-words text-err">■ {e}</p>)}
            {n.channels.length > 0 && (
              <div className="mt-2 divide-y divide-line rounded-xl border border-line">
                {n.channels.map((c) => (
                  <div key={c.name} className="flex min-w-0 items-center gap-2 px-3 py-2 text-[12.5px]">
                    <Hash className="size-3.5 shrink-0 text-fg-3" aria-hidden />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium">{c.name.replace(/^#/, '')}</div>
                      <div className="truncate text-[11.5px] text-fg-3">{c.lastAnnounce ? `Last announce ${relative(c.lastAnnounce)}` : 'No announces yet'}</div>
                    </div>
                    <StatusBadge tone={!c.enabled ? 'muted' : c.monitoring ? 'ok' : 'warn'} label={!c.enabled ? 'Off' : c.monitoring ? 'Listening' : 'Not joined'} size="sm" />
                  </div>
                ))}
              </div>
            )}
          </Card>
        );
      })}
    </div>
  );
}
