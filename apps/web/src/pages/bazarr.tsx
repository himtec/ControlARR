import { useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Captions, Check, CircleCheck, Download, History as HistoryIcon, ListTodo, Loader2, RotateCcw, Search, TriangleAlert, Upload, Pencil, Trash2, CircleDashed, type LucideIcon } from 'lucide-react';
import type { BazarrWantedItem, InstancePublic, SubtitleLang } from '@controlarr/shared';
import { api, errorText } from '../lib/api';
import { useInstancesOf, TYPE_ACCENT } from '../lib/instances';
import { langLabel, useBazarrHistory, useBazarrStatus, useBazarrWanted } from '../lib/requests';
import { relative } from '../lib/format';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Chip, Empty, Segmented, Skeleton } from '../components/ui';
import { StatusBadge, type Tone } from '../components/status';
import { Confirm } from '../components/sheet';
import { toast } from '../components/toast';

type Tab = 'wanted' | 'history' | 'providers';
type Kind = 'episodes' | 'movies';

export function SubtitlesIndex() {
  const { list, isLoading } = useInstancesOf('bazarr');
  if (isLoading) return null;
  if (!list.length)
    return (
      <>
        <TopBar back="/more" title="Subtitles" />
        <Page>
          <Empty icon={Captions} title="Bazarr is not connected" action={<Link to="/settings"><Button variant="primary">Add Bazarr</Button></Link>}>
            Bazarr finds missing subtitles for everything in Sonarr and Radarr.
          </Empty>
        </Page>
      </>
    );
  return <Navigate to={`/subtitles/${list[0].id}`} replace />;
}

export function SubtitlesPage() {
  const { iid = '', tab = 'wanted' } = useParams();
  const nav = useNavigate();
  const { list } = useInstancesOf('bazarr');
  const inst = list.find((i) => i.id === iid);
  const status = useBazarrStatus(iid);
  if (list.length && !inst) return <Navigate to="/subtitles" replace />;
  if (!inst) return null;
  const throttled = status.data?.throttledProviders ?? 0;
  return (
    <>
      <TopBar back="/more" title="Subtitles" />
      <Page>
        {list.length > 1 && (
          <div className="scrollbar-none -mx-4 mb-3 flex gap-2 overflow-x-auto px-4">
            {list.map((i) => (
              <Chip key={i.id} active={i.id === iid} onClick={() => nav(`/subtitles/${i.id}/${tab}`)}>
                <span className="inline-block size-1.5 rounded-full" style={{ background: TYPE_ACCENT[i.type] }} aria-hidden />
                {i.name}
              </Chip>
            ))}
          </div>
        )}
        <div className="scrollbar-none -mx-4 mb-4 overflow-x-auto px-4">
          <Segmented<Tab>
            value={tab as Tab}
            onChange={(v) => nav(v === 'wanted' ? `/subtitles/${iid}` : `/subtitles/${iid}/${v}`)}
            options={[
              { value: 'wanted', label: 'Wanted' },
              { value: 'history', label: 'History' },
              { value: 'providers', label: <>Providers{throttled > 0 && <span className="tabular rounded-full bg-warn/20 px-1.5 text-[11px] text-warn">▲ {throttled}</span>}</> },
            ]}
          />
        </div>
        {tab === 'wanted' && <Wanted inst={inst} counts={{ episodes: status.data?.wantedEpisodes, movies: status.data?.wantedMovies }} />}
        {tab === 'history' && <History inst={inst} />}
        {tab === 'providers' && <Providers inst={inst} />}
      </Page>
    </>
  );
}

function KindSwitch({ kind, setKind, counts }: { kind: Kind; setKind: (k: Kind) => void; counts?: { episodes?: number; movies?: number } }) {
  return (
    <Segmented<Kind>
      value={kind}
      onChange={setKind}
      size="sm"
      options={[
        { value: 'episodes', label: `Episodes${counts?.episodes !== undefined ? ` (${counts.episodes})` : ''}` },
        { value: 'movies', label: `Movies${counts?.movies !== undefined ? ` (${counts.movies})` : ''}` },
      ]}
    />
  );
}

function ListSkeleton() {
  return (
    <div className="card divide-y divide-line">
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="space-y-2 p-3">
          <Skeleton className="h-3.5 w-1/2" />
          <Skeleton className="h-3 w-1/3" />
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ wanted

const itemKey = (it: BazarrWantedItem) => `${it.kind}-${it.seriesId ?? ''}-${it.episodeId ?? it.radarrId}`;

function Wanted({ inst, counts }: { inst: InstancePublic; counts: { episodes?: number; movies?: number } }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<Kind>('episodes');
  const [length, setLength] = useState(50);
  const [confirmAll, setConfirmAll] = useState(false);
  const { data, isLoading, error, isFetching } = useBazarrWanted(inst.id, kind, length);
  const search = useMutation({
    mutationFn: ({ it, l }: { it: BazarrWantedItem; l: SubtitleLang }) =>
      api(`/api/bazarr/${inst.id}/search`, { body: { kind: it.kind, seriesId: it.seriesId, episodeId: it.episodeId, radarrId: it.radarrId, language: l.code2, forced: l.forced, hi: l.hi } }),
    onSuccess: (_d, { it, l }) => {
      toast.ok(`Searched providers for ${langLabel(l)} · ${it.title}. If it is still listed, no subtitle matched.`);
      qc.invalidateQueries({ queryKey: [inst.id, 'bazarr-wanted'] });
      qc.invalidateQueries({ queryKey: [inst.id, 'bazarr-history'] });
      qc.invalidateQueries({ queryKey: [inst.id, 'bazarr-status'] });
    },
    onError: (e) => toast.err(errorText(e)),
  });
  const all = useMutation({
    mutationFn: () => api(`/api/bazarr/${inst.id}/search-all`, { body: { kind } }),
    onSuccess: () => {
      setConfirmAll(false);
      toast.ok(`Bazarr is searching all wanted ${kind}. This runs in the background.`);
    },
    onError: (e) => toast.err(errorText(e)),
  });
  const running = (it: BazarrWantedItem, l: SubtitleLang) =>
    search.isPending && itemKey(search.variables.it) === itemKey(it) && search.variables.l.code2 === l.code2 && search.variables.l.hi === l.hi && search.variables.l.forced === l.forced;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <KindSwitch kind={kind} setKind={(k) => { setKind(k); setLength(50); }} counts={counts} />
        <Button size="sm" icon={ListTodo} onClick={() => setConfirmAll(true)} disabled={!data?.total}>
          Search all
        </Button>
      </div>
      {isLoading ? (
        <ListSkeleton />
      ) : error ? (
        <p className="card p-4 text-sm text-err">■ {errorText(error)}</p>
      ) : !data?.items.length ? (
        <Empty icon={Check} title="No subtitles missing">Every {kind === 'episodes' ? 'episode' : 'movie'} has the languages in its profile.</Empty>
      ) : (
        <>
          <p className="mb-2 text-[12px] text-fg-3">Tap a language to search the providers and download the best match.</p>
          <Card className="divide-y divide-line overflow-hidden">
            {data.items.map((it) => (
              <div key={itemKey(it)} className="min-w-0 px-3 py-2.5">
                <div className="truncate text-sm font-semibold">{it.title}</div>
                {it.subtitle && <div className="truncate text-[12px] text-fg-3">{it.subtitle}</div>}
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {it.missing.map((l) => (
                    <button
                      key={`${l.code2}-${l.forced}-${l.hi}`}
                      onClick={() => search.mutate({ it, l })}
                      disabled={search.isPending}
                      aria-label={`Search ${langLabel(l)} subtitles for ${it.title}${it.subtitle ? ` ${it.subtitle}` : ''}`}
                      className="press inline-flex h-7 items-center gap-1.5 rounded-full border border-line bg-raised px-2.5 text-[12px] font-medium text-fg-2 hover:border-accent/50 hover:text-fg disabled:opacity-60"
                    >
                      {running(it, l) ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Search className="size-3.5" aria-hidden />}
                      {langLabel(l)}
                    </button>
                  ))}
                </div>
                {it.sceneName && <div className="mt-1.5 truncate font-mono text-[11px] text-fg-3">{it.sceneName}</div>}
              </div>
            ))}
          </Card>
          {data.total > data.items.length && (
            <div className="mt-4 flex justify-center">
              <Button loading={isFetching} onClick={() => setLength((l) => Math.min(200, l + 50))} disabled={length >= 200}>
                {length >= 200 ? `Showing 200 of ${data.total}` : `Load more (${data.total - data.items.length} more)`}
              </Button>
            </div>
          )}
        </>
      )}
      <Confirm open={confirmAll} onClose={() => setConfirmAll(false)} onConfirm={() => all.mutate()} loading={all.isPending} title={`Search all wanted ${kind}?`} confirmLabel="Start search">
        Bazarr queries every subtitle provider for {data?.total ?? 'all'} {kind}. Some providers limit how many searches you can make per day.
      </Confirm>
    </>
  );
}

// ------------------------------------------------------------------ history

const ACTION_META: Record<string, { tone: Tone; icon: LucideIcon }> = {
  Downloaded: { tone: 'ok', icon: Download },
  'Manual download': { tone: 'ok', icon: Download },
  Upgraded: { tone: 'info', icon: CircleCheck },
  Uploaded: { tone: 'info', icon: Upload },
  Synced: { tone: 'info', icon: RotateCcw },
  Translated: { tone: 'info', icon: Pencil },
  Deleted: { tone: 'muted', icon: Trash2 },
};

function History({ inst }: { inst: InstancePublic }) {
  const [kind, setKind] = useState<Kind>('episodes');
  const { data, isLoading, error } = useBazarrHistory(inst.id, kind);
  return (
    <>
      <div className="mb-4">
        <KindSwitch kind={kind} setKind={setKind} />
      </div>
      {isLoading ? (
        <ListSkeleton />
      ) : error ? (
        <p className="card p-4 text-sm text-err">■ {errorText(error)}</p>
      ) : !data?.items.length ? (
        <Empty icon={HistoryIcon} title="No subtitle history yet" />
      ) : (
        <Card className="divide-y divide-line overflow-hidden">
          {data.items.map((h, i) => {
            const m = ACTION_META[h.action] ?? { tone: 'muted' as const, icon: CircleDashed };
            return (
              <div key={i} className="flex min-w-0 items-start gap-3 px-3 py-2.5">
                <StatusBadge tone={m.tone} icon={m.icon} label={h.action} size="sm" className="mt-0.5 w-[118px] shrink-0 justify-center" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">
                    {h.title}
                    {h.subtitle && <span className="text-fg-3"> · {h.subtitle}</span>}
                  </div>
                  <div className="truncate text-[12px] text-fg-3">{[h.language, h.provider, h.score && `score ${h.score}`].filter(Boolean).join(' · ')}</div>
                  {h.description && <div className="clamp-2 text-[12px] text-fg-3">{h.description}</div>}
                </div>
                <div className="shrink-0 text-[12px] text-fg-3">{h.date ? relative(h.date) : ''}</div>
              </div>
            );
          })}
        </Card>
      )}
    </>
  );
}

// ------------------------------------------------------------------ providers & health

function Providers({ inst }: { inst: InstancePublic }) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useBazarrStatus(inst.id);
  const reset = useMutation({
    mutationFn: () => api(`/api/bazarr/${inst.id}/providers/reset`, { body: {} }),
    onSuccess: () => {
      toast.ok('Provider throttling cleared');
      qc.invalidateQueries({ queryKey: [inst.id, 'bazarr-status'] });
    },
    onError: (e) => toast.err(errorText(e)),
  });
  if (isLoading) return <ListSkeleton />;
  if (error) return <p className="card p-4 text-sm text-err">■ {errorText(error)}</p>;
  if (!data) return null;
  return (
    <div className="space-y-6">
      <Card className="flex flex-wrap items-center gap-3 p-4">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">{inst.name}</div>
          <div className="text-[12px] text-fg-3">{data.version ? `Version ${data.version}` : 'Version unknown'}</div>
        </div>
        {data.throttledProviders > 0 ? (
          <StatusBadge tone="warn" label={`${data.throttledProviders} provider${data.throttledProviders > 1 ? 's' : ''} throttled`} />
        ) : (
          <StatusBadge tone="ok" label="All providers working" />
        )}
      </Card>
      <section>
        <div className="mb-2 flex items-center justify-between gap-3">
          <h2 className="text-[15px] font-semibold">Providers</h2>
          <Button size="sm" icon={RotateCcw} loading={reset.isPending} onClick={() => reset.mutate()} disabled={!data.throttledProviders}>
            Reset throttling
          </Button>
        </div>
        {data.providers.length ? (
          <Card className="divide-y divide-line overflow-hidden">
            {data.providers.map((p) => {
              const good = /^good$/i.test(p.status);
              return (
                <div key={p.name} className="flex min-w-0 items-center gap-3 px-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{p.name}</div>
                    {!good && p.retry && <div className="truncate text-[12px] text-fg-3">Retries after {p.retry}</div>}
                  </div>
                  <StatusBadge tone={good ? 'ok' : 'warn'} label={good ? 'Working' : p.status} size="sm" className="max-w-[55%] truncate" />
                </div>
              );
            })}
          </Card>
        ) : (
          <Card className="p-4 text-sm text-fg-3">● No provider is throttled.</Card>
        )}
      </section>
      <section>
        <h2 className="mb-2 text-[15px] font-semibold">Health</h2>
        {data.health.length ? (
          <Card className="divide-y divide-line overflow-hidden">
            {data.health.map((h, i) => (
              <div key={i} className="flex items-start gap-3 px-3 py-2.5 text-sm">
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
                <div className="min-w-0">
                  <div className="font-medium">{h.object}</div>
                  <div className="text-[12px] text-fg-3">{h.issue}</div>
                </div>
              </div>
            ))}
          </Card>
        ) : (
          <Card className="p-4 text-sm text-fg-3">● No health issues reported.</Card>
        )}
      </section>
    </div>
  );
}
