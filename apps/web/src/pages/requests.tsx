import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { BellRing, Check, Clapperboard, Inbox, Plus, RotateCcw, Search, SearchX, Trash2, Tv, User, X } from 'lucide-react';
import type { InstancePublic, SeerrFilter, SeerrMediaItem, SeerrRequest, SeerrSummary } from '@controlarr/shared';
import { ApiError, api, errorText } from '../lib/api';
import { useInstancesOf, TYPE_ACCENT } from '../lib/instances';
import { DISCOVER_TABS, REQUEST_FILTERS, availabilityBadge, requestBadge, seasonsLabel, useDiscover, useRequestCounts, useRequests, useSeerrSummary } from '../lib/requests';
import { relative } from '../lib/format';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Chip, Empty, Input, Segmented, Skeleton, Tag } from '../components/ui';
import { StatusBadge } from '../components/status';
import { Poster } from '../components/media';
import { Confirm } from '../components/sheet';
import { SwipeRow } from '../components/swipe';
import { toast } from '../components/toast';

type Tab = 'pending' | 'all' | 'discover';
const SEERR = ['overseerr', 'jellyseerr'] as const;

export function RequestsIndex() {
  const { list, isLoading } = useInstancesOf(...SEERR);
  if (isLoading) return null;
  if (!list.length)
    return (
      <>
        <TopBar back="/more" title="Requests" />
        <Page>
          <Empty icon={Inbox} title="No request app connected" action={<Link to="/settings"><Button variant="primary">Add Overseerr or Jellyseerr</Button></Link>}>
            Family and friends ask for movies and shows in Overseerr or Jellyseerr; you approve them here.
          </Empty>
        </Page>
      </>
    );
  return <Navigate to={`/requests/${list[0].id}`} replace />;
}

export function RequestsPage() {
  const { iid = '', tab = 'pending' } = useParams();
  const nav = useNavigate();
  const { list } = useInstancesOf(...SEERR);
  const inst = list.find((i) => i.id === iid);
  const counts = useRequestCounts(iid);
  const summary = useSeerrSummary();
  if (list.length && !inst) return <Navigate to="/requests" replace />;
  if (!inst) return null;
  const mine = summary.data?.find((s) => s.instanceId === iid);
  return (
    <>
      <TopBar back="/more" title="Requests" />
      <Page>
        {list.length > 1 && (
          <div className="scrollbar-none -mx-4 mb-3 flex gap-2 overflow-x-auto px-4">
            {list.map((i) => (
              <Chip key={i.id} active={i.id === iid} onClick={() => nav(`/requests/${i.id}/${tab}`)} count={summary.data?.find((s) => s.instanceId === i.id)?.pending}>
                <span className="inline-block size-1.5 rounded-full" style={{ background: TYPE_ACCENT[i.type] }} aria-hidden />
                {i.name}
              </Chip>
            ))}
          </div>
        )}
        <div className="scrollbar-none -mx-4 mb-4 overflow-x-auto px-4">
          <Segmented<Tab>
            value={tab as Tab}
            onChange={(v) => nav(v === 'pending' ? `/requests/${iid}` : `/requests/${iid}/${v}`)}
            options={[
              { value: 'pending', label: <>Pending{counts.data?.pending ? <span className="tabular rounded-full bg-warn/20 px-1.5 text-[11px] text-warn">{counts.data.pending}</span> : null}</> },
              { value: 'all', label: 'All requests' },
              { value: 'discover', label: 'Discover' },
            ]}
          />
        </div>
        {mine && !mine.pushEnabled && tab !== 'discover' && <PushCard inst={inst} />}
        {tab === 'pending' && <RequestList inst={inst} filter="pending" />}
        {tab === 'all' && <AllRequests inst={inst} />}
        {tab === 'discover' && <Discover inst={inst} />}
      </Page>
    </>
  );
}

// ------------------------------------------------------------------ push events

function PushCard({ inst }: { inst: InstancePublic }) {
  const qc = useQueryClient();
  const [replace, setReplace] = useState<string | null>(null);
  const enable = useMutation({
    mutationFn: (force: boolean) => api<{ replaced?: string }>(`/api/requests/${inst.id}/webhook`, { body: { origin: window.location.origin, force } }),
    onSuccess: (r) => {
      setReplace(null);
      toast.ok(r.replaced ? `Push events enabled (replaced ${r.replaced})` : 'Push events enabled — new requests now show up instantly');
      qc.invalidateQueries({ queryKey: ['seerr-summary'] });
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409) setReplace(e.hint ?? e.message);
      else toast.err(errorText(e));
    },
  });
  return (
    <>
      <Card className="mb-4 flex flex-col gap-3 p-3 sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <BellRing className="mt-0.5 size-5 shrink-0 text-accent" aria-hidden />
          <div className="min-w-0 text-sm">
            <div className="font-semibold">Get new requests instantly</div>
            <div className="text-[12px] text-fg-3">Adds a webhook in {inst.name} that points at ControlARR, so requests appear in Activity (and on Telegram when they become available).</div>
          </div>
        </div>
        <Button size="sm" variant="primary" icon={BellRing} loading={enable.isPending && !replace} onClick={() => enable.mutate(false)} className="shrink-0">
          Enable push events
        </Button>
      </Card>
      <Confirm open={Boolean(replace)} onClose={() => setReplace(null)} onConfirm={() => enable.mutate(true)} loading={enable.isPending} title="Replace the existing webhook?" confirmLabel="Replace webhook">
        {replace}
      </Confirm>
    </>
  );
}

// ------------------------------------------------------------------ request lists

function useRequestAction(inst: InstancePublic) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ r, action }: { r: SeerrRequest; action: 'approve' | 'decline' | 'retry' | 'delete' }) =>
      action === 'delete' ? api(`/api/requests/${inst.id}/${r.id}`, { method: 'DELETE' }) : api(`/api/requests/${inst.id}/${r.id}/${action}`, { body: {} }),
    onSuccess: (_d, { r, action }) => {
      toast.ok(`${r.title}: ${{ approve: 'approved', decline: 'declined', retry: 'retrying', delete: 'request deleted' }[action]}`);
      qc.invalidateQueries({ queryKey: [inst.id, 'requests'] });
      qc.invalidateQueries({ queryKey: [inst.id, 'request-count'] });
      qc.invalidateQueries({ queryKey: ['seerr-summary'] });
    },
    onError: (e) => toast.err(errorText(e)),
  });
}

function AllRequests({ inst }: { inst: InstancePublic }) {
  const [filter, setFilter] = useState<SeerrFilter>('all');
  const counts = useRequestCounts(inst.id);
  return (
    <>
      <div className="scrollbar-none -mx-4 mb-4 flex gap-2 overflow-x-auto px-4">
        {REQUEST_FILTERS.map((f) => (
          <Chip key={f.value} active={filter === f.value} onClick={() => setFilter(f.value)} count={f.count ? counts.data?.[f.count] : undefined}>
            {f.label}
          </Chip>
        ))}
      </div>
      <RequestList key={filter} inst={inst} filter={filter} />
    </>
  );
}

function RequestList({ inst, filter }: { inst: InstancePublic; filter: SeerrFilter }) {
  const [take, setTake] = useState(20);
  const { data, isLoading, error, isFetching } = useRequests(inst.id, filter, take);
  const act = useRequestAction(inst);
  const [declining, setDeclining] = useState<SeerrRequest | null>(null);
  const [deleting, setDeleting] = useState<SeerrRequest | null>(null);
  if (isLoading)
    return (
      <div className="space-y-3">
        {Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-32 rounded-[var(--radius-card)]" />)}
      </div>
    );
  if (error) return <p className="card p-4 text-sm text-err">■ {errorText(error)}</p>;
  const items = data?.results ?? [];
  if (!items.length)
    return filter === 'pending' ? (
      <Empty icon={Check} title="Nothing waiting for approval">New requests from {inst.name} show up here.</Empty>
    ) : (
      <Empty icon={Inbox} title="No requests here" />
    );
  const busy = (r: SeerrRequest, a: string) => act.isPending && act.variables?.r.id === r.id && act.variables.action === a;
  return (
    <>
      {filter === 'pending' && <p className="mb-3 text-[12px] text-fg-3 lg:hidden">Swipe right to approve, left to decline.</p>}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {items.map((r) => {
          const b = requestBadge(r);
          const row = (
            <div className="flex gap-3 p-3">
              <Poster src={r.poster} alt={r.title} className="w-[64px] shrink-0 self-start rounded-lg" />
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 truncate text-sm font-semibold">
                    {r.title} {r.year && <span className="font-normal text-fg-3">({r.year})</span>}
                  </div>
                  {filter !== 'pending' && (
                    <button onClick={() => setDeleting(r)} aria-label={`Delete request for ${r.title}`} className="press -mt-1 -mr-1 grid size-8 shrink-0 place-items-center rounded-lg text-fg-3 hover:bg-raised hover:text-err">
                      <Trash2 className="size-4" aria-hidden />
                    </button>
                  )}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <Tag>
                    {r.type === 'tv' ? <Tv className="size-3" aria-hidden /> : <Clapperboard className="size-3" aria-hidden />}
                    {r.type === 'tv' ? 'TV' : 'Movie'}
                  </Tag>
                  {seasonsLabel(r.seasons) && <Tag>{seasonsLabel(r.seasons)}</Tag>}
                  {r.is4k && <Tag mono>4K</Tag>}
                </div>
                <div className="mt-1.5 flex min-w-0 items-center gap-1 text-[12px] text-fg-3">
                  <User className="size-3 shrink-0" aria-hidden />
                  <span className="truncate">
                    {r.requestedBy}
                    {r.createdAt ? ` · ${relative(r.createdAt)}` : ''}
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <StatusBadge tone={b.tone} icon={b.icon} label={b.label} size="sm" />
                </div>
                {(r.status === 'pending' || r.status === 'failed') && (
                <div className="mt-2.5 flex flex-wrap gap-2">
                  {r.status === 'pending' && (
                    <>
                      <Button size="sm" variant="primary" icon={Check} loading={busy(r, 'approve')} onClick={() => act.mutate({ r, action: 'approve' })}>
                        Approve
                      </Button>
                      <Button size="sm" icon={X} onClick={() => setDeclining(r)}>
                        Decline
                      </Button>
                    </>
                  )}
                  {r.status === 'failed' && (
                    <Button size="sm" icon={RotateCcw} loading={busy(r, 'retry')} onClick={() => act.mutate({ r, action: 'retry' })}>
                      Retry
                    </Button>
                  )}
                </div>
                )}
              </div>
            </div>
          );
          return r.status === 'pending' ? (
            <SwipeRow
              key={r.id}
              className="card"
              left={{ icon: Check, label: 'Approve', tone: 'accent', onTrigger: () => act.mutate({ r, action: 'approve' }) }}
              right={{ icon: X, label: 'Decline', tone: 'danger', onTrigger: () => setDeclining(r) }}
            >
              {row}
            </SwipeRow>
          ) : (
            <div key={r.id} className="card">
              {row}
            </div>
          );
        })}
      </div>
      {data && data.total > items.length && (
        <div className="mt-4 flex justify-center">
          <Button loading={isFetching} onClick={() => setTake((t) => Math.min(100, t + 20))} disabled={take >= 100}>
            {take >= 100 ? `Showing the newest 100 of ${data.total}` : `Load more (${data.total - items.length} more)`}
          </Button>
        </div>
      )}
      <Confirm
        open={Boolean(declining)}
        onClose={() => setDeclining(null)}
        onConfirm={() => {
          if (declining) act.mutate({ r: declining, action: 'decline' });
          setDeclining(null);
        }}
        danger
        title={`Decline ${declining?.title}?`}
        confirmLabel="Decline request"
      >
        {declining?.requestedBy} will be told the request was declined. They can request it again later.
      </Confirm>
      <Confirm
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        onConfirm={() => {
          if (deleting) act.mutate({ r: deleting, action: 'delete' });
          setDeleting(null);
        }}
        danger
        title={`Delete the request for ${deleting?.title}?`}
        confirmLabel="Delete request"
      >
        Removes the request from {inst.name}. Files already downloaded by Sonarr/Radarr are not touched.
      </Confirm>
    </>
  );
}

// ------------------------------------------------------------------ discover

function useDebounced<T>(v: T, ms = 400) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

function Discover({ inst }: { inst: InstancePublic }) {
  const [params, setParams] = useSearchParams();
  const [term, setTerm] = useState(params.get('q') ?? '');
  const q = useDebounced(term.trim());
  const [kind, setKind] = useState<(typeof DISCOVER_TABS)[number]['value']>('trending');
  const searching = q.length >= 2;
  const { data, isLoading, error, isFetching } = useDiscover(inst.id, searching ? 'search' : kind, searching ? q : '');
  const [requested, setRequested] = useState<Set<string>>(new Set());
  const qc = useQueryClient();
  useEffect(() => {
    if (searching) setParams({ q }, { replace: true });
    else if (params.get('q')) setParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q]);
  const request = useMutation({
    mutationFn: (m: SeerrMediaItem) => api(`/api/requests/${inst.id}/request`, { body: { mediaType: m.type, mediaId: m.tmdbId, ...(m.type === 'tv' ? { seasons: 'all' } : {}) } }),
    onSuccess: (_d, m) => {
      setRequested((s) => new Set(s).add(`${m.type}-${m.tmdbId}`));
      toast.ok(`Requested ${m.title}${m.type === 'tv' ? ' (all seasons)' : ''}`);
      qc.invalidateQueries({ queryKey: [inst.id, 'requests'] });
      qc.invalidateQueries({ queryKey: [inst.id, 'request-count'] });
      qc.invalidateQueries({ queryKey: ['seerr-summary'] });
    },
    onError: (e) => toast.err(errorText(e)),
  });
  return (
    <>
      <Input data-search icon={Search} value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search movies and TV…" aria-label="Search movies and TV" className="mb-3" />
      {!searching && (
        <div className="scrollbar-none -mx-4 mb-4 flex gap-2 overflow-x-auto px-4">
          {DISCOVER_TABS.map((t) => (
            <Chip key={t.value} active={kind === t.value} onClick={() => setKind(t.value)}>
              {t.label}
            </Chip>
          ))}
        </div>
      )}
      {error && <p className="card p-4 text-sm text-err">■ {errorText(error)}</p>}
      {isLoading && (
        <div className="grid gap-x-3 gap-y-5" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(104px, 1fr))' }}>
          {Array.from({ length: 12 }, (_, i) => <Skeleton key={i} className="aspect-[2/3] rounded-[var(--radius-poster)]" />)}
        </div>
      )}
      {data && !data.results.length && <Empty icon={SearchX} title="No results">Try a different spelling or the original title.</Empty>}
      <div className={clsx('grid gap-x-3 gap-y-5 transition-opacity', isFetching && !isLoading && 'opacity-60')} style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(104px, 1fr))' }}>
        {data?.results.map((m) => {
          const mine = requested.has(`${m.type}-${m.tmdbId}`);
          const badge = availabilityBadge(m.availability, m.requested || mine);
          const canRequest = !badge;
          return (
            <div key={`${m.type}-${m.tmdbId}`} className="min-w-0">
              <Poster src={m.poster} alt={m.title}>
                {badge && (
                  <span className="absolute top-1.5 left-1.5 inline-flex max-w-[calc(100%-12px)] items-center gap-1 truncate rounded-md bg-black/75 px-1.5 py-0.5 text-[10.5px] font-semibold text-white">
                    <badge.icon className="size-3 shrink-0" aria-hidden /> {badge.label}
                  </span>
                )}
                <span className="absolute right-1.5 bottom-1.5 rounded-md bg-black/75 px-1.5 py-0.5 text-[10.5px] font-semibold text-white">{m.type === 'tv' ? 'TV' : 'Movie'}</span>
              </Poster>
              <div className="mt-2 truncate text-[13px] font-semibold" title={m.title}>
                {m.title}
              </div>
              <div className="truncate text-[12px] text-fg-3">{m.year ?? '—'}</div>
              {canRequest && (
                <Button
                  size="sm"
                  variant="primary"
                  icon={Plus}
                  className="mt-1.5 w-full"
                  loading={request.isPending && request.variables?.tmdbId === m.tmdbId}
                  onClick={() => request.mutate(m)}
                  aria-label={`Request ${m.title}`}
                >
                  Request
                </Button>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ Home widget

export function PendingRequestsWidget() {
  const { list } = useInstancesOf(...SEERR);
  const summary = useSeerrSummary(list.length > 0);
  if (!list.length || !summary.data) return null;
  const total = summary.data.reduce((a, s) => a + s.pending, 0);
  const first = summary.data.find((s) => s.pending > 0) ?? summary.data[0];
  return (
    <section>
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold tracking-tight">
          <span className="inline-flex items-center gap-2">
            <Inbox className="size-4 text-accent" aria-hidden /> Requests
            {total > 0 && <span className="tabular rounded-full bg-warn/20 px-2 text-[12px] font-medium text-warn">{total} waiting</span>}
          </span>
        </h2>
        {first && (
          <Link to={`/requests/${first.instanceId}`} className="text-[13px] font-medium text-accent">
            Open
          </Link>
        )}
      </div>
      {total > 0 && first ? <WidgetPending s={first} /> : <SummaryLine list={summary.data} />}
    </section>
  );
}

function SummaryLine({ list }: { list: SeerrSummary[] }) {
  const down = list.filter((s) => !s.reachable);
  if (down.length) return <Card className="p-4 text-sm text-err">■ {down.map((s) => s.name).join(', ')} unreachable: {down[0].error}</Card>;
  return <Card className="p-4 text-sm text-fg-3">● Nothing waiting for approval.</Card>;
}

function WidgetPending({ s }: { s: SeerrSummary }) {
  const { list } = useInstancesOf(...SEERR);
  const inst = list.find((i) => i.id === s.instanceId);
  const { data } = useRequests(s.instanceId, 'pending', 20);
  const act = useRequestAction(inst ?? ({ id: s.instanceId } as InstancePublic));
  const items = (data?.results ?? []).slice(0, 3);
  return (
    <Card className="divide-y divide-line overflow-hidden">
      {items.map((r) => (
        <div key={r.id} className="flex items-center gap-3 px-3 py-2.5">
          <Poster src={r.poster} alt={r.title} className="w-9 shrink-0 rounded-md" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold">{r.title}</div>
            <div className="truncate text-[12px] text-fg-3">
              {r.type === 'tv' ? seasonsLabel(r.seasons) ?? 'TV' : 'Movie'} · {r.requestedBy}
            </div>
          </div>
          <Button size="sm" variant="primary" icon={Check} loading={act.isPending && act.variables?.r.id === r.id} onClick={() => act.mutate({ r, action: 'approve' })} aria-label={`Approve ${r.title}`}>
            <span className="hidden sm:inline">Approve</span>
          </Button>
        </div>
      ))}
      {!items.length && <div className="p-4 text-sm text-fg-3">Loading…</div>}
    </Card>
  );
}
