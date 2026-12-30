import { useState } from 'react';
import { Link, Navigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Copy, RefreshCw, ShieldCheck, ShieldAlert, ShieldOff, Network, Waypoints, Link2, Globe2, Clock3 } from 'lucide-react';
import type { VpnSummary } from '@controlarr/shared';
import { api, errorText } from '../lib/api';
import { useInstancesOf } from '../lib/instances';
import { flag, relative, time } from '../lib/format';
import { Page, TopBar, useEvents } from '../components/shell';
import { Button, Card, Chip, Empty, Row, Skeleton } from '../components/ui';
import { Dot, StatusBadge } from '../components/status';
import { Confirm } from '../components/sheet';
import { toast } from '../components/toast';
import { ReattachLog, useAgent, useReattach } from './containers';

function copyText(t: string) {
  if (navigator.clipboard && window.isSecureContext) void navigator.clipboard.writeText(t);
  else {
    const ta = document.createElement('textarea');
    ta.value = t;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast.ok('Copied');
}

export function VpnPage() {
  const { iid } = useParams();
  const { list, isLoading } = useInstancesOf('gluetun');
  if (isLoading) return null;
  if (!list.length)
    return (
      <>
        <TopBar title="VPN" />
        <Page>
          <Empty icon={ShieldCheck} title="No Gluetun connected" action={<Link to="/settings"><Button variant="primary">Add Gluetun</Button></Link>}>
            Add your Gluetun control server (port 8000) in Settings.
          </Empty>
        </Page>
      </>
    );
  const inst = list.find((i) => i.id === iid);
  if (!inst) return <Navigate to={`/vpn/${list[0].id}`} replace />;
  return <VpnView id={inst.id} others={list} />;
}

function VpnView({ id, others }: { id: string; others: Array<{ id: string; name: string }> }) {
  const qc = useQueryClient();
  const { data: v, isLoading, refetch, isFetching } = useQuery({ queryKey: ['vpn', id], queryFn: () => api<VpnSummary>(`/api/vpn/${id}`), refetchInterval: 10_000 });
  const events = useEvents();
  const agent = useAgent();
  const reattach = useReattach(agent);
  const [confirm, setConfirm] = useState(false);
  const reconnect = useMutation({
    mutationFn: () => api(`/api/vpn/${id}/reconnect`, { method: 'POST' }),
    onSuccess: () => {
      toast.ok('Reconnecting… checking again in a few seconds');
      setConfirm(false);
      setTimeout(() => qc.invalidateQueries({ queryKey: ['vpn', id] }), 4000);
      setTimeout(() => qc.invalidateQueries({ queryKey: ['vpn', id] }), 10000);
    },
    onError: (e) => toast.err(errorText(e)),
  });

  const up = v?.reachable && v.state === 'running';
  const leak = v?.coupling?.match === false;
  const tone = !v ? 'muted' : leak ? 'err' : up ? 'ok' : 'err';
  const Icon = leak ? ShieldAlert : up ? ShieldCheck : ShieldOff;
  const vpnEvents = (events.data ?? []).filter((e) => e.instanceId === id || e.kind.startsWith('vpn') || e.kind === 'ip_leak' || e.kind === 'qbit_detached').slice(0, 12);

  return (
    <>
      <TopBar title="VPN" actions={<Button size="sm" variant="ghost" icon={RefreshCw} loading={isFetching} onClick={() => refetch()}>Check now</Button>} />
      <Page className="space-y-4">
        {others.length > 1 && (
          <div className="flex gap-2">
            {others.map((o) => (
              <Link key={o.id} to={`/vpn/${o.id}`}>
                <Chip active={o.id === id}>{o.name}</Chip>
              </Link>
            ))}
          </div>
        )}
        {isLoading || !v ? (
          <Skeleton className="h-72 rounded-[var(--radius-card)]" />
        ) : (
          <Card className="relative overflow-hidden p-6 text-center lg:p-10">
            <div className={clsx('pointer-events-none absolute top-1/2 left-1/2 size-80 -translate-x-1/2 -translate-y-1/2 rounded-full blur-3xl', tone === 'ok' ? 'bg-ok/15' : 'bg-err/15')} aria-hidden />
            <div className="relative">
              <div className={clsx('animate-pulse-ring mx-auto grid size-24 place-items-center rounded-full border-2', tone === 'ok' ? 'border-ok/50 bg-ok/12 text-ok' : 'border-err/50 bg-err/12 text-err')}>
                <Icon className="size-11" aria-hidden />
              </div>
              <div className="mt-4">
                <StatusBadge size="lg" tone={tone} label={leak ? 'Possible IP leak' : up ? 'Connected' : v.reachable ? `VPN ${v.state}` : 'Gluetun unreachable'} />
              </div>
              {up ? (
                <>
                  <div className="mt-5 flex items-center justify-center gap-3">
                    <span className="text-3xl" aria-hidden>{flag(v.country)}</span>
                    <button onClick={() => v.publicIp && copyText(v.publicIp)} className="press inline-flex items-center gap-2 font-mono text-2xl font-semibold tracking-tight tabular hover:text-accent lg:text-3xl" aria-label="Copy public IP">
                      {v.publicIp} <Copy className="size-4 text-fg-3" />
                    </button>
                  </div>
                  <p className="mt-1.5 text-sm text-fg-2">{[v.city, v.region, v.country].filter(Boolean).join(', ')}</p>
                </>
              ) : (
                <p className="mx-auto mt-4 max-w-md text-sm text-fg-2">{v.error ?? 'The VPN tunnel is down. qBittorrent traffic is blocked by the kill switch until it reconnects.'}</p>
              )}
              <div className="mt-6 flex justify-center gap-2">
                <Button variant="primary" icon={RefreshCw} onClick={() => setConfirm(true)}>Reconnect VPN</Button>
              </div>
              <p className="mt-2 text-[12px] text-fg-3">Last checked {relative(v.checkedAt)}</p>
            </div>
          </Card>
        )}

        {v && (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Card className="p-4">
              <h2 className="mb-1 flex items-center gap-2 text-[14px] font-semibold"><Globe2 className="size-4 text-accent" /> Connection</h2>
              <div className="divide-y divide-line">
                <Row label="Provider network">{v.organization ?? '—'}</Row>
                <Row label="Timezone">{v.timezone ?? '—'}</Row>
                <Row label="Port forwarding">
                  {v.forwardedPort ? (
                    <span className="font-mono">{v.forwardedPort}</span>
                  ) : (
                    <span className="text-fg-2">◌ Not active</span>
                  )}
                </Row>
              </div>
              {!v.forwardedPort && (
                <p className="mt-2 text-[12px] leading-snug text-fg-3">
                  Your provider may not support port forwarding (some providers don&apos;t). Fine for public trackers; only outgoing connections are made.
                </p>
              )}
            </Card>

            <Card className="p-4">
              <h2 className="mb-1 flex items-center gap-2 text-[14px] font-semibold"><Waypoints className="size-4 text-accent" /> VPN coupling</h2>
              {v.coupling ? (
                <div className="divide-y divide-line">
                  <Row label="Gluetun">
                    <span className="inline-flex items-center gap-1.5"><Dot tone={up ? 'ok' : 'err'} /> {up ? 'Healthy' : v.state}</span>
                  </Row>
                  <Row label="Network">
                    <span className="inline-flex items-center gap-1.5">
                      <Dot tone={v.coupling.networkAttached === true ? 'ok' : v.coupling.networkAttached === false ? 'err' : 'muted'} />
                      {v.coupling.networkAttached === true ? 'Pinned to current Gluetun ✓' : v.coupling.networkAttached === false ? 'Points at an OLD Gluetun ✕' : 'Unknown (no agent)'}
                    </span>
                  </Row>
                  <Row label={v.coupling.qbitName}>
                    <span className="inline-flex items-center gap-1.5">
                      <Dot tone={v.coupling.qbitReachable ? 'ok' : 'err'} /> {v.coupling.qbitReachable ? 'Attached, reachable' : 'Unreachable'}
                    </span>
                  </Row>
                  <Row label="Gluetun IP"><span className="font-mono">{v.publicIp ?? '—'}</span></Row>
                  <Row label="qBittorrent IP"><span className="font-mono">{v.coupling.qbitIp ?? 'not reported'}</span></Row>
                  <Row label="Match">
                    <span className="inline-flex items-center gap-1.5">
                      <Dot tone={v.coupling.match === true ? 'ok' : v.coupling.match === false ? 'err' : 'muted'} />
                      {v.coupling.match === true ? 'Same IP ✓' : v.coupling.match === false ? 'MISMATCH ✕' : 'Unknown'}
                    </span>
                  </Row>
                </div>
              ) : (
                <p className="py-2 text-sm text-fg-2">
                  <Link2 className="mr-1 inline size-4" /> Link a qBittorrent instance to this Gluetun in Settings to enable the leak check.
                </p>
              )}
              {v.coupling && up && (v.coupling.networkAttached === false || !v.coupling.qbitReachable) && (
                <div className="mt-3 rounded-xl border border-err/30 bg-err/10 p-3 text-[12.5px] leading-relaxed">
                  <b className="text-err">■ qBittorrent {v.coupling.networkAttached === false ? 'is' : 'may be'} detached</b> (happens after Gluetun is <i>recreated</i>).
                  {agent ? (
                    <Button size="sm" variant="primary" icon={Link2} className="mt-2" loading={reattach.isPending} onClick={() => reattach.mutate()}>
                      Re-attach qBittorrent
                    </Button>
                  ) : (
                    <>
                      {' '}On the media stack host run:
                      <code className="mt-1.5 block rounded-lg bg-bg p-2 font-mono text-[11.5px] break-all">docker compose up -d --force-recreate qbittorrent</code>
                    </>
                  )}
                </div>
              )}
              {v.coupling && agent && v.coupling.networkAttached !== false && v.coupling.qbitReachable && (
                <Button size="sm" variant="ghost" icon={Link2} className="mt-2" loading={reattach.isPending} onClick={() => reattach.mutate()}>
                  Re-attach &amp; verify anyway
                </Button>
              )}
            </Card>
          </div>
        )}

        <Card className="p-4">
          <h2 className="mb-2 flex items-center gap-2 text-[14px] font-semibold"><Network className="size-4 text-accent" /> Recent VPN events</h2>
          {vpnEvents.length ? (
            <ul className="divide-y divide-line">
              {vpnEvents.map((e) => (
                <li key={e.id} className="flex items-start gap-3 py-2.5 text-sm">
                  <Dot tone={e.severity} className="mt-1.5" />
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{e.title}</div>
                    {e.detail && <div className="text-[12.5px] text-fg-2">{e.detail}</div>}
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1 text-[12px] text-fg-3"><Clock3 className="size-3" />{time(e.ts)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-fg-3">No VPN events yet. Disconnects, IP changes and leaks appear here and go to Telegram.</p>
          )}
        </Card>
      </Page>

      <ReattachLog result={reattach.result} onClose={reattach.clear} />
      <Confirm open={confirm} onClose={() => setConfirm(false)} onConfirm={() => reconnect.mutate()} loading={reconnect.isPending} title="Reconnect VPN?" confirmLabel="Reconnect">
        Restarts the VPN connection inside Gluetun via its control server. The container is <b>not</b> restarted or recreated, so qBittorrent stays attached. Torrents pause for a few seconds.
      </Confirm>
    </>
  );
}
