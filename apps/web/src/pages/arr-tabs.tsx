import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import {
  CalendarDays,
  Check,
  CircleDashed,
  Download,
  History as HistoryIcon,
  Inbox,
  ListTodo,
  Search,
  Trash2,
  ArrowDownToLine,
  FileCheck2,
  OctagonX,
  Pencil,
  Ban,
  type LucideIcon,
} from 'lucide-react';
import type { Album, ArrImage, Author, Book, Episode, HistoryRecord, InstancePublic, Movie, QueueItem } from '@controlarr/shared';
import { api, errorText, svc } from '../lib/api';
import { coverUrl, TYPE_ACCENT } from '../lib/instances';
import { prefix, useCalendar, useCommand, useHistory, useMovieList, useQueue, useWanted, type ArrKind } from '../lib/arr';
import { airLabel, bytes, dayHeading, epCode, relative, time, timeleft } from '../lib/format';
import { Button, Card, Empty, Segmented, Skeleton, Toggle } from '../components/ui';
import { Dot, StatusBadge } from '../components/status';
import { Poster, ProgressBar } from '../components/media';
import { Confirm, Sheet } from '../components/sheet';
import { toast } from '../components/toast';

function ListSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <div className="card divide-y divide-line">
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="flex items-center gap-3 p-3">
          <Skeleton className="h-16 w-11 rounded-lg" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-3.5 w-1/2" />
            <Skeleton className="h-3 w-1/3" />
          </div>
        </div>
      ))}
    </div>
  );
}

function ErrorBox({ error }: { error: unknown }) {
  return <p className="card p-4 text-sm text-err">■ {errorText(error)}</p>;
}

// ------------------------------------------------------------------ Calendar (agenda)

export interface CalRow {
  key: string;
  date: string;
  title: string;
  sub: string;
  images?: ArrImage[];
  has: boolean;
  to: string;
  monitored: boolean;
  inst: InstancePublic;
  timed: boolean;
}

/** Readarr adds author/book to queue and history records. */
type BookQueueItem = QueueItem & { authorId?: number; bookId?: number; author?: Author; book?: Book };

export function toCalendarRows(inst: InstancePublic, kind: ArrKind, data: Array<Episode | Movie | Album | Book>): CalRow[] {
  return data.map((x) => {
      if (kind === 'readarr') {
        const b = x as Book;
        return { key: `b${inst.id}${b.id}`, date: b.releaseDate ?? '', title: b.author?.authorName ?? '', sub: `Book · ${b.title}`, images: b.images?.length ? b.images : b.author?.images, has: (b.statistics?.bookFileCount ?? 0) > 0, to: `/library/${inst.id}/author/${b.authorId}`, monitored: b.monitored, inst, timed: false };
      }
      if (kind === 'lidarr') {
        const a = x as Album;
        return { key: `a${inst.id}${a.id}`, date: a.releaseDate ?? '', title: a.artist?.artistName ?? '', sub: `${a.albumType ?? 'Album'} · ${a.title}`, images: a.images?.length ? a.images : a.artist?.images, has: (a.statistics?.trackFileCount ?? 0) > 0, to: `/library/${inst.id}/artist/${a.artistId}`, monitored: a.monitored, inst, timed: false };
      }
      if (kind === 'sonarr') {
        const e = x as Episode;
        return { key: `e${inst.id}${e.id}`, date: e.airDateUtc ?? e.airDate ?? '', title: e.series?.title ?? '', sub: `${epCode(e.seasonNumber, e.episodeNumber)} · ${e.title}`, images: e.series?.images, has: e.hasFile, to: `/library/${inst.id}/series/${e.seriesId}`, monitored: e.monitored, inst, timed: true };
      }
      const m = x as Movie;
      const now = Date.now();
      const dates: Array<[string, string | undefined]> = [
        ['In cinemas', m.inCinemas],
        ['Digital', m.digitalRelease],
        ['Physical', m.physicalRelease],
      ];
      const pick = dates.filter(([, d]) => d).sort((a, b) => Math.abs(new Date(a[1]!).getTime() - now) - Math.abs(new Date(b[1]!).getTime() - now))[0];
      return { key: `m${inst.id}${m.id}`, date: pick?.[1] ?? '', title: m.title, sub: `${pick?.[0] ?? 'Release'} · ${m.year}`, images: m.images, has: m.hasFile, to: `/library/${inst.id}/movie/${m.id}`, monitored: m.monitored, inst, timed: false };
    });
}

export function groupByDay(rows: CalRow[]): CalRow[][] {
    rows = [...rows].sort((a, b) => a.date.localeCompare(b.date));
    const map = new Map<string, typeof rows>();
    for (const r of rows) {
      const d = new Date(r.date);
      const k = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      map.set(k, [...(map.get(k) ?? []), r]);
    }
    return [...map.values()];
}

export function CalendarTab({ inst, kind }: { inst: InstancePublic; kind: ArrKind }) {
  const { data, isLoading, error } = useCalendar(inst.id, kind, 1, 30);
  const groups = useMemo(() => groupByDay(toCalendarRows(inst, kind, data ?? [])), [data, kind, inst]);
  if (isLoading) return <ListSkeleton />;
  if (error) return <ErrorBox error={error} />;
  return <Agenda groups={groups} />;
}

export function Agenda({ groups, showApp }: { groups: CalRow[][]; showApp?: boolean }) {
  if (!groups.length) return <Empty icon={CalendarDays} title="Nothing coming up">No releases in the next 30 days.</Empty>;
  return (
    <div className="space-y-5">
      {groups.map((g) => (
        <section key={g[0].date}>
          <h3 className="sticky top-14 z-10 -mx-4 mb-2 bg-bg/90 px-4 py-1.5 text-[13px] font-semibold text-fg-2 backdrop-blur lg:top-16">{dayHeading(g[0].date)}</h3>
          <Card className="divide-y divide-line overflow-hidden">
            {g.map((r) => (
              <Link key={r.key} to={r.to} className={clsx('press flex items-center gap-3 px-3 py-2.5 hover:bg-raised', !r.monitored && 'opacity-60')}>
                <Poster src={coverUrl(r.inst, r.images, 'poster', 250)} alt={r.title} className="w-10 shrink-0 rounded-lg" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-semibold">{r.title}</div>
                  <div className="truncate text-[12px] text-fg-3">
                    {showApp && <span className="mr-1 inline-block size-1.5 rounded-full align-middle" style={{ background: TYPE_ACCENT[r.inst.type] }} aria-hidden />}
                    {showApp && <span className="mr-1">{r.inst.name} ·</span>}
                    {r.sub}
                  </div>
                </div>
                <div className="shrink-0 text-right text-[12px]">
                  <div className="tabular font-medium">{r.timed ? time(r.date) : ''}</div>
                  <span className="inline-flex items-center gap-1 text-fg-2">
                    <Dot tone={r.has ? 'ok' : new Date(r.date).getTime() < Date.now() ? 'err' : 'info'} />
                    {r.has ? 'Downloaded' : new Date(r.date).getTime() < Date.now() ? 'Missing' : 'Upcoming'}
                  </span>
                </div>
              </Link>
            ))}
          </Card>
        </section>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ Queue

function queueTone(q: QueueItem): { tone: 'ok' | 'warn' | 'err' | 'info' | 'accent'; label: string } {
  if (q.trackedDownloadStatus === 'error' || q.status === 'failed') return { tone: 'err', label: 'Failed' };
  if (q.trackedDownloadStatus === 'warning') return { tone: 'warn', label: q.trackedDownloadState === 'importPending' ? 'Import pending' : 'Needs attention' };
  if (q.trackedDownloadState === 'importing') return { tone: 'info', label: 'Importing' };
  if (q.status === 'queued' || q.status === 'delay') return { tone: 'info', label: q.status === 'delay' ? 'Delayed' : 'Queued' };
  if (q.status === 'paused') return { tone: 'info', label: 'Paused' };
  if (q.status === 'completed') return { tone: 'ok', label: 'Completed' };
  return { tone: 'accent', label: 'Downloading' };
}

export function QueueTab({ inst, kind }: { inst: InstancePublic; kind: ArrKind }) {
  const { data, isLoading, error } = useQueue(inst.id, kind);
  const [removing, setRemoving] = useState<QueueItem | null>(null);
  if (isLoading) return <ListSkeleton rows={3} />;
  if (error) return <ErrorBox error={error} />;
  const items = data?.records ?? [];
  if (!items.length) return <Empty icon={Inbox} title="Queue is empty">Nothing is downloading for {inst.name} right now.</Empty>;
  return (
    <>
      <Card className="divide-y divide-line overflow-hidden">
        {(items as BookQueueItem[]).map((q) => {
          const st = queueTone(q);
          const media = q.series ?? q.movie ?? q.artist ?? q.author;
          const mediaTitle = q.series?.title ?? q.movie?.title ?? q.artist?.artistName ?? q.author?.authorName;
          const pct = q.size ? 1 - q.sizeleft / q.size : 0;
          const to = q.seriesId
            ? `/library/${inst.id}/series/${q.seriesId}`
            : q.movieId
              ? `/library/${inst.id}/movie/${q.movieId}`
              : q.artistId
                ? `/library/${inst.id}/artist/${q.artistId}`
                : q.authorId
                  ? `/library/${inst.id}/author/${q.authorId}`
                  : undefined;
          const childImages = q.album?.images?.length ? q.album.images : q.book?.images?.length ? q.book.images : undefined;
          return (
            <div key={q.id} className="flex gap-3 p-3">
              <Poster src={coverUrl(inst, childImages ?? media?.images, 'poster', 250)} alt={mediaTitle ?? q.title} className="w-12 shrink-0 self-start rounded-lg" />
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    {to ? (
                      <Link to={to} className="block truncate text-sm font-semibold hover:underline">
                        {mediaTitle ?? q.title}
                      </Link>
                    ) : (
                      <div className="truncate text-sm font-semibold">{q.title}</div>
                    )}
                    <div className="truncate text-[12px] text-fg-3">
                      {q.episode ? `${epCode(q.episode.seasonNumber, q.episode.episodeNumber)} · ${q.episode.title}` : q.movie ? q.movie.year : q.album ? q.album.title : q.book ? q.book.title : ''} · {q.quality?.quality.name}
                    </div>
                  </div>
                  <button onClick={() => setRemoving(q)} aria-label="Remove from queue" className="press -mt-1 -mr-1 grid size-8 shrink-0 place-items-center rounded-lg text-fg-3 hover:bg-raised hover:text-err">
                    <Trash2 className="size-4" />
                  </button>
                </div>
                <div className="mt-2 flex items-center gap-2">
                  <StatusBadge tone={st.tone} label={st.label} size="sm" />
                  <span className="tabular text-[12px] text-fg-2">
                    {bytes(q.size - q.sizeleft)} / {bytes(q.size)} · {timeleft(q.timeleft)}
                  </span>
                </div>
                <ProgressBar value={pct} state={st.tone === 'err' ? 'error' : st.tone === 'warn' ? 'warn' : st.tone === 'ok' ? 'done' : 'active'} className="mt-2" />
                {q.statusMessages?.flatMap((m) => m.messages).map((m, i) => (
                  <p key={i} className="mt-1.5 text-[12px] text-warn">
                    ▲ {m}
                  </p>
                ))}
                {q.errorMessage && <p className="mt-1.5 text-[12px] text-err">■ {q.errorMessage}</p>}
                <div className="mt-1 truncate font-mono text-[11px] text-fg-3">{q.title}</div>
              </div>
            </div>
          );
        })}
      </Card>
      <RemoveQueueSheet inst={inst} item={removing} onClose={() => setRemoving(null)} />
    </>
  );
}

function RemoveQueueSheet({ inst, item, onClose }: { inst: InstancePublic; item: QueueItem | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [fromClient, setFromClient] = useState(true);
  const [blocklist, setBlocklist] = useState(false);
  const del = useMutation({
    mutationFn: () => api(svc(inst.id, `${prefix(inst.type as ArrKind)}/queue/${item!.id}?removeFromClient=${fromClient}&blocklist=${blocklist}`), { method: 'DELETE' }),
    onSuccess: () => {
      toast.ok(blocklist ? 'Removed and blocklisted' : 'Removed from queue');
      qc.invalidateQueries({ queryKey: [inst.id, 'queue'] });
      onClose();
    },
    onError: (e) => toast.err(errorText(e)),
  });
  return (
    <Sheet
      open={Boolean(item)}
      onClose={onClose}
      title="Remove from queue"
      subtitle={<span className="font-mono text-[12px] break-all">{item?.title}</span>}
      size="sm"
      footer={
        <div className="flex gap-2">
          <Button className="flex-1" onClick={onClose}>
            Cancel
          </Button>
          <Button className="flex-1" variant="danger" icon={Trash2} loading={del.isPending} onClick={() => del.mutate()}>
            Remove
          </Button>
        </div>
      }
    >
      <div className="divide-y divide-line">
        <label className="flex items-center justify-between gap-4 py-3 text-sm">
          <span>
            <span className="font-medium">Remove from download client</span>
            <span className="block text-[12px] text-fg-3">Also delete the torrent and its data</span>
          </span>
          <Toggle checked={fromClient} onChange={setFromClient} label="Remove from download client" />
        </label>
        <label className="flex items-center justify-between gap-4 py-3 text-sm">
          <span>
            <span className="font-medium">Blocklist release</span>
            <span className="block text-[12px] text-fg-3">Never grab this release again, then search for another</span>
          </span>
          <Toggle checked={blocklist} onChange={setBlocklist} label="Blocklist release" />
        </label>
      </div>
    </Sheet>
  );
}

// ------------------------------------------------------------------ History

const EVENT_META: Record<string, { label: string; icon: LucideIcon; tone: 'ok' | 'err' | 'info' | 'accent' | 'muted' | 'warn' }> = {
  grabbed: { label: 'Grabbed', icon: ArrowDownToLine, tone: 'accent' },
  downloadFolderImported: { label: 'Imported', icon: FileCheck2, tone: 'ok' },
  downloadFailed: { label: 'Failed', icon: OctagonX, tone: 'err' },
  episodeFileDeleted: { label: 'Deleted', icon: Trash2, tone: 'muted' },
  movieFileDeleted: { label: 'Deleted', icon: Trash2, tone: 'muted' },
  episodeFileRenamed: { label: 'Renamed', icon: Pencil, tone: 'info' },
  movieFileRenamed: { label: 'Renamed', icon: Pencil, tone: 'info' },
  downloadIgnored: { label: 'Ignored', icon: Ban, tone: 'warn' },
  downloadImported: { label: 'Imported', icon: FileCheck2, tone: 'ok' },
  trackFileImported: { label: 'Track imported', icon: FileCheck2, tone: 'ok' },
  albumImportIncomplete: { label: 'Incomplete', icon: OctagonX, tone: 'warn' },
  trackFileDeleted: { label: 'Deleted', icon: Trash2, tone: 'muted' },
  trackFileRenamed: { label: 'Renamed', icon: Pencil, tone: 'info' },
  trackFileRetagged: { label: 'Retagged', icon: Pencil, tone: 'info' },
  bookFileImported: { label: 'Imported', icon: FileCheck2, tone: 'ok' },
  bookImportIncomplete: { label: 'Incomplete', icon: OctagonX, tone: 'warn' },
  bookFileDeleted: { label: 'Deleted', icon: Trash2, tone: 'muted' },
  bookFileRenamed: { label: 'Renamed', icon: Pencil, tone: 'info' },
  bookFileRetagged: { label: 'Retagged', icon: Pencil, tone: 'info' },
};

export function HistoryTab({ inst, kind }: { inst: InstancePublic; kind: ArrKind }) {
  const [page, setPage] = useState(1);
  const [pages, setPages] = useState<Array<HistoryRecord & { author?: Author; book?: Book }>[]>([]);
  const { data, isLoading, error, isFetching } = useHistory(inst.id, kind, page);
  const all = useMemo(() => {
    const merged = [...pages];
    if (data) merged[page - 1] = data.records;
    return merged.flat();
  }, [pages, data, page]);
  if (isLoading && !all.length) return <ListSkeleton />;
  if (error) return <ErrorBox error={error} />;
  if (!all.length) return <Empty icon={HistoryIcon} title="No history yet" />;
  const more = data ? data.page * data.pageSize < data.totalRecords : false;
  return (
    <>
      <Card className="divide-y divide-line overflow-hidden">
        {all.map((h) => {
          const meta = EVENT_META[h.eventType] ?? { label: h.eventType, icon: CircleDashed, tone: 'muted' as const };
          const media = { title: h.series?.title ?? h.movie?.title ?? h.artist?.artistName ?? h.author?.authorName };
          return (
            <div key={h.id} className="flex items-center gap-3 px-3 py-2.5">
              <StatusBadge tone={meta.tone} label={meta.label} icon={meta.icon} size="sm" className="w-[104px] justify-center" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-medium">
                  {media?.title ?? h.sourceTitle}
                  {h.episode && <span className="text-fg-3"> · {epCode(h.episode.seasonNumber, h.episode.episodeNumber)}</span>}
                  {h.album && <span className="text-fg-3"> · {h.album.title}</span>}
                  {h.book && <span className="text-fg-3"> · {h.book.title}</span>}
                </div>
                <div className="truncate font-mono text-[11px] text-fg-3">{h.sourceTitle}</div>
              </div>
              <div className="shrink-0 text-right text-[12px] text-fg-2">
                <div>{h.quality?.quality.name}</div>
                <div className="text-fg-3">{relative(h.date)}</div>
              </div>
            </div>
          );
        })}
      </Card>
      {more && (
        <div className="mt-4 flex justify-center">
          <Button
            loading={isFetching}
            onClick={() => {
              setPages((p) => {
                const n = [...p];
                n[page - 1] = data!.records;
                return n;
              });
              setPage(page + 1);
            }}
          >
            Load more
          </Button>
        </div>
      )}
    </>
  );
}

// ------------------------------------------------------------------ Wanted

export function WantedTab({ inst, kind }: { inst: InstancePublic; kind: ArrKind }) {
  const [which, setWhich] = useState<'missing' | 'cutoff'>('missing');
  return (
    <div>
      <Segmented
        value={which}
        onChange={setWhich}
        size="sm"
        className="mb-4"
        options={[
          { value: 'missing', label: 'Missing' },
          { value: 'cutoff', label: 'Cutoff unmet' },
        ]}
      />
      {kind === 'sonarr' ? (
        <SonarrWanted inst={inst} which={which} />
      ) : kind === 'lidarr' ? (
        <LidarrWanted inst={inst} which={which} />
      ) : kind === 'readarr' ? (
        <ReadarrWanted inst={inst} which={which} />
      ) : (
        <RadarrWanted inst={inst} which={which} />
      )}
    </div>
  );
}

function SelectBar({ count, onSearch, onAll, allLabel, busy }: { count: number; onSearch: () => void; onAll: () => void; allLabel: string; busy: boolean }) {
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2">
      <Button size="sm" variant="primary" icon={Search} disabled={!count} loading={busy} onClick={onSearch}>
        Search {count || ''} selected
      </Button>
      <Button size="sm" icon={ListTodo} onClick={onAll}>
        {allLabel}
      </Button>
    </div>
  );
}

function SonarrWanted({ inst, which }: { inst: InstancePublic; which: 'missing' | 'cutoff' }) {
  const { data, isLoading, error } = useWanted(inst.id, which, 1);
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [confirmAll, setConfirmAll] = useState(false);
  const cmd = useCommand(inst.id);
  if (isLoading) return <ListSkeleton />;
  if (error) return <ErrorBox error={error} />;
  const list = (data?.records ?? []) as Episode[];
  if (!list.length) return <Empty icon={Check} title="Nothing wanted">Every monitored episode is downloaded.</Empty>;
  const toggle = (id: number) => setSel((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  return (
    <>
      <SelectBar
        count={sel.size}
        busy={cmd.isPending}
        onSearch={() => cmd.mutate({ name: 'EpisodeSearch', episodeIds: [...sel], label: `Searching ${sel.size} episode(s)` }, { onSuccess: () => setSel(new Set()) })}
        onAll={() => setConfirmAll(true)}
        allLabel={which === 'missing' ? `Search all missing (${data?.totalRecords})` : `Search all cutoff unmet (${data?.totalRecords})`}
      />
      <Card className="divide-y divide-line overflow-hidden">
        {list.map((e) => (
          <label key={e.id} className="press flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-raised">
            <input type="checkbox" checked={sel.has(e.id)} onChange={() => toggle(e.id)} className="size-4 accent-[var(--accent)]" />
            <Poster src={coverUrl(inst, e.series?.images, 'poster', 250)} alt={e.series?.title ?? ''} className="w-9 shrink-0 rounded-md" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">{e.series?.title}</div>
              <div className="truncate text-[12px] text-fg-3">
                {epCode(e.seasonNumber, e.episodeNumber)} · {e.title}
              </div>
            </div>
            <span className="shrink-0 text-[12px] text-fg-2">{airLabel(e.airDateUtc)}</span>
          </label>
        ))}
      </Card>
      <Confirm
        open={confirmAll}
        onClose={() => setConfirmAll(false)}
        title={which === 'missing' ? 'Search all missing episodes?' : 'Search all cutoff unmet?'}
        confirmLabel="Start search"
        onConfirm={() => {
          cmd.mutate({ name: which === 'missing' ? 'MissingEpisodeSearch' : 'CutoffUnmetEpisodeSearch', label: 'Search started for all wanted episodes' });
          setConfirmAll(false);
        }}
      >
        This queries every indexer for {data?.totalRecords} episodes. On large libraries it can hit indexer API limits.
      </Confirm>
    </>
  );
}

function RadarrWanted({ inst, which }: { inst: InstancePublic; which: 'missing' | 'cutoff' }) {
  const movies = useMovieList(inst.id);
  const cutoff = useWanted(inst.id, 'cutoff', 1, 'radarr');
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [confirmAll, setConfirmAll] = useState(false);
  const cmd = useCommand(inst.id);
  const list: Movie[] =
    which === 'missing'
      ? (movies.data ?? []).filter((m) => m.monitored && !m.hasFile && m.isAvailable !== false)
      : ((cutoff.data?.records ?? []) as Movie[]);
  const loading = which === 'missing' ? movies.isLoading : cutoff.isLoading;
  const err = which === 'missing' ? movies.error : cutoff.error;
  if (loading) return <ListSkeleton />;
  if (err) return <ErrorBox error={err} />;
  if (!list.length) return <Empty icon={Check} title="Nothing wanted">Every monitored, released movie is downloaded.</Empty>;
  const toggle = (id: number) => setSel((s) => {
    const n = new Set(s);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    return n;
  });
  return (
    <>
      <SelectBar
        count={sel.size}
        busy={cmd.isPending}
        onSearch={() => cmd.mutate({ name: 'MoviesSearch', movieIds: [...sel], label: `Searching ${sel.size} movie(s)` }, { onSuccess: () => setSel(new Set()) })}
        onAll={() => setConfirmAll(true)}
        allLabel={`Search all (${list.length})`}
      />
      <Card className="divide-y divide-line overflow-hidden">
        {list.map((m) => (
          <label key={m.id} className="press flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-raised">
            <input type="checkbox" checked={sel.has(m.id)} onChange={() => toggle(m.id)} className="size-4 accent-[var(--accent)]" />
            <Poster src={coverUrl(inst, m.images, 'poster', 250)} alt={m.title} className="w-9 shrink-0 rounded-md" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">{m.title}</div>
              <div className="truncate text-[12px] text-fg-3">
                {m.year} · {m.movieFile?.quality.quality.name ?? 'No file'}
              </div>
            </div>
            <Download className="size-4 shrink-0 text-fg-3" aria-hidden />
          </label>
        ))}
      </Card>
      <Confirm
        open={confirmAll}
        onClose={() => setConfirmAll(false)}
        title="Search all wanted movies?"
        confirmLabel="Start search"
        onConfirm={() => {
          cmd.mutate(
            which === 'missing'
              ? { name: 'MissingMoviesSearch', label: 'Search started for all missing movies' }
              : { name: 'CutOffUnmetMoviesSearch', label: 'Search started for cutoff unmet movies' },
          );
          setConfirmAll(false);
        }}
      >
        This queries every indexer for {list.length} movies.
      </Confirm>
    </>
  );
}


function LidarrWanted({ inst, which }: { inst: InstancePublic; which: 'missing' | 'cutoff' }) {
  const { data, isLoading, error } = useWanted(inst.id, which, 1, 'lidarr');
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [confirmAll, setConfirmAll] = useState(false);
  const cmd = useCommand(inst.id, 'lidarr');
  if (isLoading) return <ListSkeleton />;
  if (error) return <ErrorBox error={error} />;
  const list = (data?.records ?? []) as Album[];
  if (!list.length) return <Empty icon={Check} title="Nothing wanted">Every monitored album is complete.</Empty>;
  const toggle = (id: number) =>
    setSel((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  return (
    <>
      <SelectBar
        count={sel.size}
        busy={cmd.isPending}
        onSearch={() => cmd.mutate({ name: 'AlbumSearch', albumIds: [...sel], label: `Searching ${sel.size} album(s)` }, { onSuccess: () => setSel(new Set()) })}
        onAll={() => setConfirmAll(true)}
        allLabel={`Search all (${data?.totalRecords})`}
      />
      <Card className="divide-y divide-line overflow-hidden">
        {list.map((a) => (
          <label key={a.id} className="press flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-raised">
            <input type="checkbox" checked={sel.has(a.id)} onChange={() => toggle(a.id)} className="size-4 accent-[var(--accent)]" />
            <Poster src={coverUrl(inst, a.images, 'poster', 250)} alt={a.title} className="w-9 shrink-0 rounded-md !aspect-square" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">{a.title}</div>
              <div className="truncate text-[12px] text-fg-3">
                {a.artist?.artistName} · {a.statistics?.trackFileCount ?? 0}/{a.statistics?.totalTrackCount ?? 0} tracks
              </div>
            </div>
            <span className="shrink-0 text-[12px] text-fg-2">{a.releaseDate?.slice(0, 4)}</span>
          </label>
        ))}
      </Card>
      <Confirm
        open={confirmAll}
        onClose={() => setConfirmAll(false)}
        title={which === 'missing' ? 'Search all missing albums?' : 'Search all cutoff unmet albums?'}
        confirmLabel="Start search"
        onConfirm={() => {
          cmd.mutate({ name: which === 'missing' ? 'MissingAlbumSearch' : 'CutoffUnmetAlbumSearch', label: 'Search started' });
          setConfirmAll(false);
        }}
      >
        This queries every indexer for {data?.totalRecords} albums.
      </Confirm>
    </>
  );
}

function ReadarrWanted({ inst, which }: { inst: InstancePublic; which: 'missing' | 'cutoff' }) {
  const { data, isLoading, error } = useWanted(inst.id, which, 1, 'readarr');
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [confirmAll, setConfirmAll] = useState(false);
  const cmd = useCommand(inst.id, 'readarr');
  if (isLoading) return <ListSkeleton />;
  if (error) return <ErrorBox error={error} />;
  const list = (data?.records ?? []) as unknown as Book[];
  if (!list.length) return <Empty icon={Check} title="Nothing wanted">Every monitored book is downloaded.</Empty>;
  const toggle = (id: number) =>
    setSel((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  return (
    <>
      <SelectBar
        count={sel.size}
        busy={cmd.isPending}
        onSearch={() => cmd.mutate({ name: 'BookSearch', bookIds: [...sel], label: `Searching ${sel.size} book(s)` }, { onSuccess: () => setSel(new Set()) })}
        onAll={() => setConfirmAll(true)}
        allLabel={`Search all (${data?.totalRecords})`}
      />
      <Card className="divide-y divide-line overflow-hidden">
        {list.map((b) => (
          <label key={b.id} className="press flex cursor-pointer items-center gap-3 px-3 py-2.5 hover:bg-raised">
            <input type="checkbox" checked={sel.has(b.id)} onChange={() => toggle(b.id)} className="size-4 accent-[var(--accent)]" />
            <Poster src={coverUrl(inst, b.images?.length ? b.images : b.author?.images, 'poster', 250)} alt={b.title} className="w-9 shrink-0 rounded-md" />
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold">{b.title}</div>
              <div className="truncate text-[12px] text-fg-3">
                {b.author?.authorName}
                {b.seriesTitle ? ` · ${b.seriesTitle}` : ''}
              </div>
            </div>
            <span className="shrink-0 text-[12px] text-fg-2">{b.releaseDate?.slice(0, 4)}</span>
          </label>
        ))}
      </Card>
      <Confirm
        open={confirmAll}
        onClose={() => setConfirmAll(false)}
        title={which === 'missing' ? 'Search all missing books?' : 'Search all cutoff unmet books?'}
        confirmLabel="Start search"
        onConfirm={() => {
          cmd.mutate({ name: which === 'missing' ? 'MissingBookSearch' : 'CutoffUnmetBookSearch', label: 'Search started' });
          setConfirmAll(false);
        }}
      >
        This queries every indexer for {data?.totalRecords} books.
      </Confirm>
    </>
  );
}
