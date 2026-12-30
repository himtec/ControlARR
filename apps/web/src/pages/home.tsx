import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import {
  CalendarClock,
  HardDrive,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Plug,
  ListChecks,
  MonitorPlay,
} from 'lucide-react';
import type { Overview, UpcomingItem, RecentItem, InstancePublic } from '@controlarr/shared';
import { api, errorText } from '../lib/api';
import { coverUrl, useInstances, useInstancesOf } from '../lib/instances';
import { SessionCard, useMediaServers } from './media';
import { SetupSheet, SuggestionCard, useAdvisor } from './advisor';
import { featureHomeWidgets } from '../features/registry';
import type { Suggestion } from '@controlarr/shared';
import { airLabel, bytes, flag, relative } from '../lib/format';
import { useSettings } from '../lib/settings';
import { ClientsWidget } from './downloads-widget';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Empty, IconButton, SectionTitle, Skeleton } from '../components/ui';
import { Dot, StatusBadge } from '../components/status';
import { Poster, ProgressBar } from '../components/media';
import { toast } from '../components/toast';
import { Confirm } from '../components/sheet';
import { useState } from 'react';

export function useOverview() {
  return useQuery({ queryKey: ['overview'], queryFn: () => api<Overview>('/api/overview'), refetchInterval: 4000 });
}

export function HomePage() {
  const { data, isLoading } = useOverview();
  const instances = useInstances();
  const widgets = useSettings((s) => s.homeWidgets);
  const hour = new Date().getHours();
  const greeting = hour < 5 ? 'Late night' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';

  if (instances.data && instances.data.length === 0) {
    return (
      <>
        <TopBar title="Home" />
        <Page>
          <Card>
            <Empty
              icon={Plug}
              title="Connect your homelab"
              action={
                <Link to="/settings">
                  <Button variant="primary">Add a service</Button>
                </Link>
              }
            >
              Add Sonarr, Radarr, qBittorrent and Gluetun in Settings. Credentials stay on the ControlARR server.
            </Empty>
          </Card>
        </Page>
      </>
    );
  }

  const blocks: Record<string, React.ReactNode> = {
    vpn: <VpnWidget data={data} loading={isLoading} />,
    downloads: <DownloadsWidget data={data} loading={isLoading} />,
    playing: <NowPlayingWidget />,
    advisor: <AdvisorWidget />,
    upnext: <Shelf title="Up next" icon={CalendarClock} items={data?.upcoming} loading={isLoading} instances={instances.data} kind="upcoming" />,
    recent: <Shelf title="Recently imported" icon={Sparkles} items={data?.recent} loading={isLoading} instances={instances.data} kind="recent" />,
    health: <HealthWidget data={data} loading={isLoading} />,
  };

  return (
    <>
      <TopBar title={<span className="lg:hidden">Home</span>} />
      <Page className="space-y-6 lg:space-y-8">
        <div className="hidden lg:block">
          <p className="text-sm text-fg-3">{greeting}</p>
          <h1 className="text-3xl font-bold tracking-tight">Your homelab</h1>
        </div>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {widgets.filter((w) => w.visible && (w.id === 'vpn' || w.id === 'downloads')).map((w) => (
            <div key={w.id}>{blocks[w.id]}</div>
          ))}
        </div>
        {widgets
          .filter((w) => w.visible && w.id !== 'vpn' && w.id !== 'downloads' && blocks[w.id])
          .map((w) => (
            <div key={w.id}>{blocks[w.id]}</div>
          ))}
        {featureHomeWidgets.map(({ id, component: W }) => (
          <W key={id} />
        ))}
      </Page>
    </>
  );
}

// ------------------------------------------------------------------ VPN

function VpnWidget({ data, loading }: { data?: Overview; loading: boolean }) {
  const qc = useQueryClient();
  const [confirm, setConfirm] = useState<string | null>(null);
  const reconnect = useMutation({
    mutationFn: (id: string) => api(`/api/vpn/${id}/reconnect`, { method: 'POST' }),
    onSuccess: () => {
      toast.ok('VPN reconnecting… qBittorrent stays attached');
      setConfirm(null);
      setTimeout(() => qc.invalidateQueries({ queryKey: ['overview'] }), 3000);
    },
    onError: (e) => toast.err(errorText(e)),
  });
  if (loading) return <Skeleton className="h-[164px] rounded-[var(--radius-card)]" />;
  const list = data?.vpn ?? [];
  if (!list.length)
    return (
      <Card className="p-5">
        <div className="flex items-center gap-3 text-sm text-fg-2">
          <ShieldCheck className="size-5 text-fg-3" /> No Gluetun connected.{' '}
          <Link to="/settings" className="font-medium text-accent">
            Add it
          </Link>
        </div>
      </Card>
    );
  return (
    <>
      {list.map((v) => {
        const up = v.reachable && v.state === 'running';
        const leak = v.coupling?.match === false;
        const detached = up && v.coupling && (v.coupling.networkAttached === false || !v.coupling.qbitReachable);
        return (
          <Card key={v.instanceId} className="relative overflow-hidden p-5">
            <div
              className={clsx('pointer-events-none absolute -top-16 -right-16 size-48 rounded-full blur-3xl', up && !leak ? 'bg-ok/20' : 'bg-err/20')}
              aria-hidden
            />
            <div className="relative flex items-start justify-between gap-3">
              <Link to={`/vpn/${v.instanceId}`} className="min-w-0">
                <div className="flex items-center gap-2 text-[13px] font-medium text-fg-3">
                  <ShieldCheck className="size-4" aria-hidden /> {v.name}
                </div>
                <div className="mt-2">
                  {up ? (
                    <StatusBadge tone={leak ? 'err' : 'ok'} label={leak ? 'Possible IP leak' : 'VPN connected'} size="md" />
                  ) : (
                    <StatusBadge tone="err" label={v.reachable ? `VPN ${v.state}` : 'Gluetun unreachable'} />
                  )}
                </div>
              </Link>
              <IconButton icon={RefreshCw} label="Reconnect VPN" onClick={() => setConfirm(v.instanceId)} />
            </div>
            {up ? (
              <div className="relative mt-4">
                <div className="flex items-baseline gap-2">
                  <span className="text-2xl" aria-hidden>
                    {flag(v.country)}
                  </span>
                  <span className="font-mono text-xl font-semibold tracking-tight tabular">{v.publicIp ?? '—'}</span>
                </div>
                <div className="mt-1 text-[13px] text-fg-2">{[v.city, v.country, v.organization].filter(Boolean).join(' · ')}</div>
              </div>
            ) : (
              <p className="relative mt-4 text-sm text-fg-2">{v.error ?? 'Downloads are blocked by the kill switch until the VPN reconnects.'}</p>
            )}
            {v.coupling && (
              <div className="relative mt-4 flex flex-wrap gap-2 text-[12.5px]">
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-raised px-2.5 py-1">
                  <Dot tone={detached ? 'err' : v.coupling.qbitReachable ? 'ok' : 'muted'} />
                  {v.coupling.qbitName} {detached ? 'detached?' : v.coupling.qbitReachable ? 'attached' : 'unknown'}
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-raised px-2.5 py-1">
                  <Dot tone={v.coupling.match === true ? 'ok' : v.coupling.match === false ? 'err' : 'muted'} />
                  IP {v.coupling.match === true ? 'match ✓' : v.coupling.match === false ? 'MISMATCH ✕' : 'not reported'}
                </span>
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-raised px-2.5 py-1 text-fg-2">
                  Port fwd {v.forwardedPort ?? 'off'}
                </span>
              </div>
            )}
          </Card>
        );
      })}
      <Confirm
        open={Boolean(confirm)}
        onClose={() => setConfirm(null)}
        onConfirm={() => confirm && reconnect.mutate(confirm)}
        loading={reconnect.isPending}
        title="Reconnect VPN?"
        confirmLabel="Reconnect"
      >
        Restarts the VPN connection inside Gluetun (via its control server). The container itself is not restarted or recreated, so qBittorrent
        stays attached. Torrents pause for a few seconds while the tunnel comes back.
      </Confirm>
    </>
  );
}

// ------------------------------------------------------------------ Downloads

function DownloadsWidget(_props: { data?: Overview; loading: boolean }) {
  // Every download client (qBittorrent, SABnzbd, NZBGet, Transmission, Deluge): see ./downloads-widget.
  return <ClientsWidget />;
}

// ------------------------------------------------------------------ Shelves

function Shelf({
  title,
  icon: Icon,
  items,
  loading,
  instances,
  kind,
}: {
  title: string;
  icon: typeof CalendarClock;
  items?: Array<UpcomingItem | RecentItem>;
  loading: boolean;
  instances?: InstancePublic[];
  kind: 'upcoming' | 'recent';
}) {
  return (
    <section>
      <SectionTitle>
        <span className="inline-flex items-center gap-2">
          <Icon className="size-4 text-accent" aria-hidden /> {title}
        </span>
      </SectionTitle>
      <div className="scrollbar-none -mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-1 lg:-mx-8 lg:px-8">
        {loading &&
          Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="w-[120px] shrink-0 lg:w-[140px]">
              <Skeleton className="aspect-[2/3] rounded-[var(--radius-poster)]" />
              <Skeleton className="mt-2 h-3 w-3/4" />
            </div>
          ))}
        {!loading && !items?.length && (
          <p className="py-6 text-sm text-fg-3">{kind === 'upcoming' ? 'Nothing airing or releasing in the next 7 days.' : 'Nothing imported recently.'}</p>
        )}
        {items?.map((it, i) => {
          const inst = instances?.find((x) => x.id === it.instanceId);
          const to = `/library/${it.instanceId}/${it.kind === 'episode' ? 'series' : it.kind === 'album' ? 'artist' : it.kind === 'book' ? 'author' : 'movie'}/${it.mediaId}`;
          const up = it as UpcomingItem;
          return (
            <Link key={`${it.instanceId}-${it.mediaId}-${i}`} to={to} viewTransition className="press group w-[120px] shrink-0 snap-start lg:w-[140px]">
              <Poster src={coverUrl(inst, it.images, 'poster', 250)} alt={it.title} className="transition group-hover:brightness-110">
                <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent px-2 pt-6 pb-1.5 text-[11px] font-semibold text-white">
                  {kind === 'upcoming' ? airLabel(it.date) : relative(it.date)}
                </span>
                {kind === 'upcoming' && up.hasFile && (
                  <span className="absolute top-1.5 right-1.5 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold text-white">✓ Got it</span>
                )}
              </Poster>
              <div className="mt-2 truncate text-[13px] font-semibold">{it.title}</div>
              <div className="truncate text-[12px] text-fg-3">{(it as RecentItem).quality ? `${(it as RecentItem).quality} · ` : ''}{it.subtitle}</div>
            </Link>
          );
        })}
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ Health

function HealthWidget({ data, loading }: { data?: Overview; loading: boolean }) {
  if (loading) return <Skeleton className="h-40 rounded-[var(--radius-card)]" />;
  const list = data?.health ?? [];
  if (!list.length) return null;
  const issues = list.flatMap((h) => h.issues.filter((i) => i.type !== 'ok').map((i) => ({ ...i, app: h.name })));
  const disks = new Map<string, { path: string; free: number; total: number }>();
  for (const h of list) for (const d of h.disks) if (d.totalSpace > 0) disks.set(`${d.path}-${d.totalSpace}`, { path: d.path, free: d.freeSpace, total: d.totalSpace });
  return (
    <section>
      <SectionTitle>
        <span className="inline-flex items-center gap-2">
          <ListChecks className="size-4 text-accent" aria-hidden /> Health
        </span>
      </SectionTitle>
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="divide-y divide-line">
          {list.map((h) => (
            <div key={h.instanceId} className="flex items-center gap-3 px-4 py-3">
              <Dot tone={!h.reachable ? 'err' : h.issues.some((i) => i.type === 'error') ? 'err' : h.issues.some((i) => i.type === 'warning') ? 'warn' : 'ok'} />
              <Link to={`/library/${h.instanceId}`} className="min-w-0 flex-1">
                <div className="text-sm font-medium">{h.name}</div>
                <div className="truncate text-[12px] text-fg-3">
                  {h.reachable ? `v${h.version} · ${h.issues.length ? `${h.issues.length} issue${h.issues.length > 1 ? 's' : ''}` : 'No issues'}` : h.error}
                </div>
              </Link>
              {h.queueCount ? (
                <Link to={`/library/${h.instanceId}/queue`} className="rounded-lg bg-raised px-2 py-1 text-[12px] font-medium text-fg-2">
                  {h.queueCount} in queue
                </Link>
              ) : null}
            </div>
          ))}
          {issues.map((i, idx) => (
            <div key={idx} className="flex items-start gap-3 px-4 py-3 text-[13px]">
              <StatusBadge tone={i.type === 'error' ? 'err' : i.type === 'warning' ? 'warn' : 'info'} label={i.type === 'error' ? 'Error' : i.type === 'warning' ? 'Warning' : 'Notice'} size="sm" />
              <div className="min-w-0 flex-1">
                <span className="text-fg-3">{i.app}: </span>
                {i.message}
                {i.wikiUrl && (
                  <a href={i.wikiUrl} target="_blank" rel="noreferrer" className="ml-1 text-accent">
                    How to fix
                  </a>
                )}
              </div>
            </div>
          ))}
        </Card>
        <Card className="space-y-4 p-4">
          {[...disks.values()].map((d) => {
            const used = 1 - d.free / d.total;
            return (
              <div key={d.path + d.total}>
                <div className="mb-1.5 flex items-center justify-between text-[13px]">
                  <span className="inline-flex items-center gap-2 font-medium">
                    <HardDrive className="size-4 text-fg-3" aria-hidden /> {d.path}
                  </span>
                  <span className="tabular text-fg-2">
                    {bytes(d.free)} free of {bytes(d.total)}
                  </span>
                </div>
                <ProgressBar value={used} state={used > 0.9 ? 'error' : used > 0.8 ? 'warn' : 'done'} height={8} />
                {used > 0.9 && <p className="mt-1 text-[12px] text-err">■ ✕ Over 90% full</p>}
                {used > 0.8 && used <= 0.9 && <p className="mt-1 text-[12px] text-warn">▲ Over 80% full</p>}
              </div>
            );
          })}
          {!disks.size && <p className="text-sm text-fg-3">No disk information.</p>}
        </Card>
      </div>
    </section>
  );
}

// ------------------------------------------------------------------ Now playing

function NowPlayingWidget() {
  const servers = useInstancesOf('plex', 'jellyfin', 'audiobookshelf').list;
  const { data } = useMediaServers(servers.length > 0);
  const sessions = (data ?? []).flatMap((m) => m.sessions);
  if (!servers.length || !data) return null;
  return (
    <section>
      <SectionTitle action={<Link to="/media" className="text-[13px] font-medium text-accent">All</Link>}>
        <span className="inline-flex items-center gap-2">
          <MonitorPlay className="size-4 text-accent" aria-hidden /> Now playing
          {sessions.length > 0 && <span className="rounded-full bg-accent/15 px-2 text-[12px] font-medium">{sessions.length}</span>}
        </span>
      </SectionTitle>
      {sessions.length ? (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">{sessions.slice(0, 4).map((s) => <SessionCard key={`${s.instanceId}-${s.id}`} s={s} />)}</div>
      ) : (
        <Card className="p-4 text-sm text-fg-3">◌ Nobody is watching right now.</Card>
      )}
    </section>
  );
}

// ------------------------------------------------------------------ Advisor

function AdvisorWidget() {
  const { data } = useAdvisor();
  const [setup, setSetup] = useState<Suggestion | null>(null);
  const top = (data?.suggestions ?? []).filter((s) => s.status === 'open').slice(0, 2);
  if (!top.length) return null;
  return (
    <section>
      <SectionTitle action={<Link to="/advisor" className="text-[13px] font-medium text-accent">All {data!.suggestions.filter((s) => s.status === 'open').length}</Link>}>
        <span className="inline-flex items-center gap-2">
          <Sparkles className="size-4 text-accent" aria-hidden /> Suggestions
        </span>
      </SectionTitle>
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">{top.map((s) => <SuggestionCard key={s.id} s={s} onSetup={setSetup} compact />)}</div>
      <SetupSheet s={setup} onClose={() => setSetup(null)} />
    </section>
  );
}
