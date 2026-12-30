import { useMemo, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import clsx from 'clsx';
import { LayoutGrid, List, Plus, Search, Library as LibraryIcon, Tv, Clapperboard, ArrowUpDown, Music, CalendarDays, CheckSquare, X, BookOpen } from 'lucide-react';
import { BulkBar, SelMark, SelectionProvider, useSelProps, useSelection } from '../components/bulk';
import { LogsTab } from './logs';
import type { Artist, Author, InstancePublic, Movie, Series } from '@controlarr/shared';
import { useInstancesOf, coverUrl, TYPE_ACCENT } from '../lib/instances';
import { useArtistList, useAuthorList, useMovieList, useSeriesList } from '../lib/arr';
import { bytes, airLabel } from '../lib/format';
import { useSettings } from '../lib/settings';
import { Page, TopBar } from '../components/shell';
import { Button, Chip, Empty, IconButton, Input, Segmented, Select, Skeleton } from '../components/ui';
import { Poster, ProgressBar } from '../components/media';
import { Dot } from '../components/status';
import { CalendarTab, HistoryTab, QueueTab, WantedTab } from './arr-tabs';
import { errorText } from '../lib/api';

export function LibraryIndex() {
  const { list, isLoading } = useInstancesOf('sonarr', 'radarr', 'lidarr', 'readarr');
  if (isLoading) return null;
  if (!list.length)
    return (
      <>
        <TopBar title="Library" />
        <Page>
          <Empty icon={LibraryIcon} title="No Sonarr or Radarr yet" action={<Link to="/settings"><Button variant="primary">Add in Settings</Button></Link>}>
            Connect Sonarr for TV and Radarr for movies.
          </Empty>
        </Page>
      </>
    );
  return <Navigate to={`/library/${list[0].id}`} replace />;
}

const TABS = [
  { value: 'library', label: 'Library' },
  { value: 'calendar', label: 'Calendar' },
  { value: 'queue', label: 'Queue' },
  { value: 'history', label: 'History' },
  { value: 'wanted', label: 'Wanted' },
  { value: 'logs', label: 'Logs' },
] as const;
type TabId = (typeof TABS)[number]['value'];

export function LibraryPage() {
  const { iid = '', tab = 'library' } = useParams();
  const nav = useNavigate();
  const { list } = useInstancesOf('sonarr', 'radarr', 'lidarr', 'readarr');
  const inst = list.find((i) => i.id === iid);
  if (list.length && !inst) return <Navigate to="/library" replace />;
  if (!inst) return null;
  const kind = inst.type as 'sonarr' | 'radarr' | 'lidarr' | 'readarr';
  const addLabel = { sonarr: 'Add series', radarr: 'Add movie', lidarr: 'Add artist', readarr: 'Add author' }[kind];

  return (
    <>
      <TopBar
        title="Library"
        actions={
          <Link to={`/library/${iid}/add`} aria-label={addLabel} className="press grid size-10 place-items-center rounded-xl bg-accent text-accent-ink">
            <Plus className="size-5" />
          </Link>
        }
      />
      <Page>
        {list.length > 0 && (
          <div className="scrollbar-none -mx-4 mb-3 flex gap-2 overflow-x-auto px-4">
            <Chip onClick={() => nav('/calendar')} icon={CalendarDays}>
              All · Calendar
            </Chip>
            {list.map((i) => (
              <Chip key={i.id} active={i.id === iid} onClick={() => nav(`/library/${i.id}/${tab}`)} icon={i.type === 'sonarr' ? Tv : i.type === 'lidarr' ? Music : i.type === 'readarr' ? BookOpen : Clapperboard}>
                <span className="inline-block size-1.5 rounded-full" style={{ background: TYPE_ACCENT[i.type] }} aria-hidden />
                {i.name}
              </Chip>
            ))}
          </div>
        )}
        <div className="scrollbar-none -mx-4 mb-4 overflow-x-auto px-4">
          <Segmented<TabId>
            value={tab as TabId}
            onChange={(v) => nav(v === 'library' ? `/library/${iid}` : `/library/${iid}/${v}`)}
            options={TABS.map((t) => ({ ...t }))}
          />
        </div>
        {tab === 'library' && (
          <SelectionProvider key={inst.id}>
            {kind === 'sonarr' ? <SeriesGrid inst={inst} /> : kind === 'lidarr' ? <ArtistGrid inst={inst} /> : kind === 'readarr' ? <AuthorGrid inst={inst} /> : <MovieGrid inst={inst} />}
          </SelectionProvider>
        )}
        {tab === 'logs' && <LogsTab inst={inst} />}
        {tab === 'calendar' && <CalendarTab inst={inst} kind={kind} />}
        {tab === 'queue' && <QueueTab inst={inst} kind={kind} />}
        {tab === 'history' && <HistoryTab inst={inst} kind={kind} />}
        {tab === 'wanted' && <WantedTab inst={inst} kind={kind} />}
      </Page>
    </>
  );
}

// ------------------------------------------------------------------ shared grid chrome

type Filter = 'all' | 'monitored' | 'missing' | 'unmonitored' | 'continuing' | 'ended' | 'downloaded' | 'upcoming';

const POSTER_MIN = { sm: 92, md: 108, lg: 150 };

function Toolbar({
  q,
  setQ,
  sort,
  setSort,
  sorts,
  filter,
  setFilter,
  filters,
  count,
}: {
  q: string;
  setQ: (v: string) => void;
  sort: string;
  setSort: (v: string) => void;
  sorts: Array<[string, string]>;
  filter: Filter;
  setFilter: (f: Filter) => void;
  filters: Array<[Filter, string, number]>;
  count: number;
}) {
  const view = useSettings((s) => s.libraryView);
  const set = useSettings((s) => s.set);
  const selection = useSelection();
  return (
    <div className="mb-4 space-y-3">
      <div className="flex gap-2">
        <Input data-search icon={Search} placeholder={`Search ${count} titles`} value={q} onChange={(e) => setQ(e.target.value)} className="flex-1" aria-label="Search library" />
        <div className="relative w-[44px] shrink-0 sm:w-44">
          <ArrowUpDown className="pointer-events-none absolute top-1/2 left-3 z-10 size-4 -translate-y-1/2 text-fg-3 sm:hidden" aria-hidden />
          <Select value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort" className="text-transparent sm:text-fg">
            {sorts.map(([v, l]) => (
              <option key={v} value={v} className="text-fg">
                {l}
              </option>
            ))}
          </Select>
        </div>
        <IconButton icon={view === 'grid' ? List : LayoutGrid} label={view === 'grid' ? 'List view' : 'Grid view'} onClick={() => set({ libraryView: view === 'grid' ? 'list' : 'grid' })} className="border border-line bg-surface" />
        <IconButton icon={selection?.selecting ? X : CheckSquare} label={selection?.selecting ? 'Cancel selection' : 'Select (mass edit)'} active={selection?.selecting} onClick={() => (selection?.selecting ? selection.stop() : selection?.start())} className="border border-line bg-surface" />
      </div>
      <div className="scrollbar-none -mx-4 flex gap-2 overflow-x-auto px-4">
        {filters.map(([f, label, n]) => (
          <Chip key={f} active={filter === f} onClick={() => setFilter(f)} count={n}>
            {label}
          </Chip>
        ))}
      </div>
    </div>
  );
}

function GridSkeleton() {
  const size = useSettings((s) => s.posterSize);
  return (
    <div className="grid gap-x-3 gap-y-5" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${POSTER_MIN[size]}px, 1fr))` }}>
      {Array.from({ length: 18 }, (_, i) => (
        <div key={i}>
          <Skeleton className="aspect-[2/3] rounded-[var(--radius-poster)]" />
          <Skeleton className="mt-2 h-3 w-3/4" />
        </div>
      ))}
    </div>
  );
}

function MediaCollection<T extends { id: number }>({
  items,
  render,
}: {
  items: T[];
  render: (item: T, view: 'grid' | 'list') => React.ReactNode;
}) {
  const view = useSettings((s) => s.libraryView);
  const size = useSettings((s) => s.posterSize);
  if (view === 'list') return <div className="card divide-y divide-line overflow-hidden">{items.map((i) => render(i, 'list'))}</div>;
  return (
    <div className="grid gap-x-3 gap-y-5" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${POSTER_MIN[size]}px, 1fr))` }}>
      {items.map((i) => render(i, 'grid'))}
    </div>
  );
}

const byTitle = (a: { sortTitle?: string; title: string }, b: { sortTitle?: string; title: string }) =>
  (a.sortTitle ?? a.title).localeCompare(b.sortTitle ?? b.title);

// ------------------------------------------------------------------ TV

function seriesStatus(s: Series): { tone: 'ok' | 'err' | 'muted' | 'info'; label: string; missing: number; pct: number } {
  const st = s.statistics;
  const have = st?.episodeFileCount ?? 0;
  const aired = st?.episodeCount ?? 0;
  const missing = Math.max(0, aired - have);
  const pct = aired ? have / aired : 0;
  if (!s.monitored) return { tone: 'muted', label: 'Unmonitored', missing, pct };
  if (missing > 0) return { tone: 'err', label: `${missing} missing`, missing, pct };
  if (aired === 0) return { tone: 'info', label: 'Not aired', missing, pct };
  return { tone: 'ok', label: 'Complete', missing, pct };
}

function SeriesGrid({ inst }: { inst: InstancePublic }) {
  const sel = useSelProps();
  const { data, isLoading, error } = useSeriesList(inst.id);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('title');
  const [filter, setFilter] = useState<Filter>('all');

  const counts = useMemo(() => {
    const l = data ?? [];
    return {
      all: l.length,
      monitored: l.filter((s) => s.monitored).length,
      missing: l.filter((s) => s.monitored && seriesStatus(s).missing > 0).length,
      unmonitored: l.filter((s) => !s.monitored).length,
      continuing: l.filter((s) => s.status === 'continuing').length,
      ended: l.filter((s) => s.status === 'ended').length,
    };
  }, [data]);

  const items = useMemo(() => {
    let l = [...(data ?? [])];
    const t = q.trim().toLowerCase();
    if (t) l = l.filter((s) => s.title.toLowerCase().includes(t) || s.network?.toLowerCase().includes(t));
    if (filter === 'monitored') l = l.filter((s) => s.monitored);
    if (filter === 'unmonitored') l = l.filter((s) => !s.monitored);
    if (filter === 'missing') l = l.filter((s) => s.monitored && seriesStatus(s).missing > 0);
    if (filter === 'continuing') l = l.filter((s) => s.status === 'continuing');
    if (filter === 'ended') l = l.filter((s) => s.status === 'ended');
    const cmp: Record<string, (a: Series, b: Series) => number> = {
      title: byTitle,
      added: (a, b) => (b.added ?? '').localeCompare(a.added ?? ''),
      next: (a, b) => (a.nextAiring ?? '9999').localeCompare(b.nextAiring ?? '9999'),
      year: (a, b) => b.year - a.year,
      size: (a, b) => (b.statistics?.sizeOnDisk ?? 0) - (a.statistics?.sizeOnDisk ?? 0),
      rating: (a, b) => (b.ratings?.value ?? 0) - (a.ratings?.value ?? 0),
    };
    return l.sort(cmp[sort] ?? byTitle);
  }, [data, q, sort, filter]);

  return (
    <>
      <Toolbar
        q={q}
        setQ={setQ}
        sort={sort}
        setSort={setSort}
        count={counts.all}
        sorts={[
          ['title', 'Title'],
          ['added', 'Recently added'],
          ['next', 'Next airing'],
          ['year', 'Year'],
          ['size', 'Size on disk'],
          ['rating', 'Rating'],
        ]}
        filter={filter}
        setFilter={setFilter}
        filters={[
          ['all', 'All', counts.all],
          ['missing', 'Missing', counts.missing],
          ['monitored', 'Monitored', counts.monitored],
          ['unmonitored', 'Unmonitored', counts.unmonitored],
          ['continuing', 'Continuing', counts.continuing],
          ['ended', 'Ended', counts.ended],
        ]}
      />
      <BulkBar inst={inst} allIds={items.map((x) => x.id)} />
      {error && <p className="card p-4 text-sm text-err">■ {errorText(error)}</p>}
      {isLoading ? (
        <GridSkeleton />
      ) : items.length ? (
        <MediaCollection
          items={items}
          render={(s, view) => {
            const st = seriesStatus(s);
            const to = `/library/${inst.id}/series/${s.id}`;
            if (view === 'list')
              return (
                <Link key={s.id} to={to} viewTransition {...sel(s.id)} className="press flex items-center gap-3 px-3 py-2.5 hover:bg-raised">
                  <SelMark id={s.id} className="static shrink-0" />
                  <Poster src={coverUrl(inst, s.images, 'poster', 250)} alt={s.title} className="w-11 shrink-0 rounded-lg" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold">{s.title}</div>
                    <div className="truncate text-[12px] text-fg-3">
                      {s.year} · {s.network} · {s.statistics?.seasonCount} seasons · {bytes(s.statistics?.sizeOnDisk)}
                    </div>
                    <ProgressBar value={st.pct} state={st.tone === 'err' ? 'warn' : st.tone === 'muted' ? 'idle' : 'done'} height={3} className="mt-1.5 max-w-48" />
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-[12px] font-medium text-fg-2">
                    <Dot tone={st.tone} /> {st.label}
                  </span>
                </Link>
              );
            return (
              <Link key={s.id} to={to} viewTransition {...sel(s.id)} className={clsx('press group block', !s.monitored && 'opacity-60')}>
                <Poster src={coverUrl(inst, s.images, 'poster', 250)} alt={s.title} style={{ viewTransitionName: `poster-${inst.id}-${s.id}` }} className="transition group-hover:brightness-110">
                  <SelMark id={s.id} />
                  {st.tone !== 'ok' && (
                    <span className="absolute top-1.5 left-1.5 inline-flex items-center gap-1 rounded-md bg-black/75 px-1.5 py-0.5 text-[10.5px] font-semibold text-white">
                      <Dot tone={st.tone} className="size-2" /> {st.label}
                    </span>
                  )}
                  {s.nextAiring && (
                    <span className="absolute inset-x-0 bottom-1.5 flex px-1.5">
                      <span className="truncate rounded-md bg-black/75 px-1.5 py-0.5 text-[10.5px] font-medium whitespace-nowrap text-white">{airLabel(s.nextAiring)}</span>
                    </span>
                  )}
                  <span className="absolute inset-x-0 bottom-0 h-1 bg-black/40">
                    <span className={clsx('block h-full', st.tone === 'err' ? 'bg-warn' : 'bg-ok')} style={{ width: `${st.pct * 100}%` }} />
                  </span>
                </Poster>
                <div className="mt-2 truncate text-[13px] font-semibold">{s.title}</div>
                <div className="truncate text-[12px] text-fg-3">
                  {s.year} · {s.statistics?.episodeFileCount ?? 0}/{s.statistics?.episodeCount ?? 0} eps
                </div>
              </Link>
            );
          }}
        />
      ) : (
        <Empty icon={Search} title="Nothing matches">
          Try another search or filter.
        </Empty>
      )}
    </>
  );
}

// ------------------------------------------------------------------ Movies

export function movieStatus(m: Movie): { tone: 'ok' | 'err' | 'muted' | 'info'; label: string } {
  if (m.hasFile) return { tone: 'ok', label: m.movieFile?.quality.quality.name ?? 'Downloaded' };
  if (!m.monitored) return { tone: 'muted', label: 'Unmonitored' };
  if (m.isAvailable === false) return { tone: 'info', label: m.status === 'inCinemas' ? 'In cinemas' : 'Upcoming' };
  return { tone: 'err', label: 'Missing' };
}

function MovieGrid({ inst }: { inst: InstancePublic }) {
  const sel = useSelProps();
  const { data, isLoading, error } = useMovieList(inst.id);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('title');
  const [filter, setFilter] = useState<Filter>('all');

  const counts = useMemo(() => {
    const l = data ?? [];
    return {
      all: l.length,
      downloaded: l.filter((m) => m.hasFile).length,
      missing: l.filter((m) => movieStatus(m).tone === 'err').length,
      upcoming: l.filter((m) => movieStatus(m).tone === 'info').length,
      unmonitored: l.filter((m) => !m.monitored).length,
    };
  }, [data]);

  const items = useMemo(() => {
    let l = [...(data ?? [])];
    const t = q.trim().toLowerCase();
    if (t) l = l.filter((m) => m.title.toLowerCase().includes(t) || String(m.year).includes(t));
    if (filter === 'downloaded') l = l.filter((m) => m.hasFile);
    if (filter === 'missing') l = l.filter((m) => movieStatus(m).tone === 'err');
    if (filter === 'upcoming') l = l.filter((m) => movieStatus(m).tone === 'info');
    if (filter === 'unmonitored') l = l.filter((m) => !m.monitored);
    const cmp: Record<string, (a: Movie, b: Movie) => number> = {
      title: byTitle,
      added: (a, b) => (b.added ?? '').localeCompare(a.added ?? ''),
      year: (a, b) => b.year - a.year,
      size: (a, b) => (b.sizeOnDisk ?? 0) - (a.sizeOnDisk ?? 0),
      rating: (a, b) => (b.ratings?.imdb?.value ?? b.ratings?.tmdb?.value ?? 0) - (a.ratings?.imdb?.value ?? a.ratings?.tmdb?.value ?? 0),
      release: (a, b) => (b.digitalRelease ?? b.inCinemas ?? '').localeCompare(a.digitalRelease ?? a.inCinemas ?? ''),
    };
    return l.sort(cmp[sort] ?? byTitle);
  }, [data, q, sort, filter]);

  return (
    <>
      <Toolbar
        q={q}
        setQ={setQ}
        sort={sort}
        setSort={setSort}
        count={counts.all}
        sorts={[
          ['title', 'Title'],
          ['added', 'Recently added'],
          ['release', 'Release date'],
          ['year', 'Year'],
          ['size', 'Size on disk'],
          ['rating', 'Rating'],
        ]}
        filter={filter}
        setFilter={setFilter}
        filters={[
          ['all', 'All', counts.all],
          ['missing', 'Missing', counts.missing],
          ['downloaded', 'Downloaded', counts.downloaded],
          ['upcoming', 'Upcoming', counts.upcoming],
          ['unmonitored', 'Unmonitored', counts.unmonitored],
        ]}
      />
      <BulkBar inst={inst} allIds={items.map((x) => x.id)} />
      {error && <p className="card p-4 text-sm text-err">■ {errorText(error)}</p>}
      {isLoading ? (
        <GridSkeleton />
      ) : items.length ? (
        <MediaCollection
          items={items}
          render={(m, view) => {
            const st = movieStatus(m);
            const to = `/library/${inst.id}/movie/${m.id}`;
            if (view === 'list')
              return (
                <Link key={m.id} to={to} viewTransition {...sel(m.id)} className="press flex items-center gap-3 px-3 py-2.5 hover:bg-raised">
                  <SelMark id={m.id} className="static shrink-0" />
                  <Poster src={coverUrl(inst, m.images, 'poster', 250)} alt={m.title} className="w-11 shrink-0 rounded-lg" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold">{m.title}</div>
                    <div className="truncate text-[12px] text-fg-3">
                      {m.year} · {m.studio} · {bytes(m.sizeOnDisk)}
                    </div>
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-[12px] font-medium text-fg-2">
                    <Dot tone={st.tone} /> {st.label}
                  </span>
                </Link>
              );
            return (
              <Link key={m.id} to={to} viewTransition {...sel(m.id)} className={clsx('press group block', !m.monitored && 'opacity-60')}>
                <Poster src={coverUrl(inst, m.images, 'poster', 250)} alt={m.title} style={{ viewTransitionName: `poster-${inst.id}-${m.id}` }} className="transition group-hover:brightness-110">
                  <SelMark id={m.id} />
                  <span className="absolute top-1.5 left-1.5 inline-flex items-center gap-1 rounded-md bg-black/75 px-1.5 py-0.5 text-[10.5px] font-semibold text-white">
                    <Dot tone={st.tone} className="size-2" /> {st.label}
                  </span>
                </Poster>
                <div className="mt-2 truncate text-[13px] font-semibold">{m.title}</div>
                <div className="truncate text-[12px] text-fg-3">
                  {m.year}
                  {m.runtime ? ` · ${m.runtime}m` : ''}
                </div>
              </Link>
            );
          }}
        />
      ) : (
        <Empty icon={Search} title="Nothing matches">
          Try another search or filter.
        </Empty>
      )}
    </>
  );
}

// ------------------------------------------------------------------ Music (Lidarr)

function artistStatus(a: Artist): { tone: 'ok' | 'err' | 'muted' | 'info'; label: string; pct: number } {
  const st = a.statistics;
  const have = st?.trackFileCount ?? 0;
  const total = st?.trackCount ?? 0;
  const pct = total ? have / total : 0;
  if (!a.monitored) return { tone: 'muted', label: 'Unmonitored', pct };
  if (total === 0) return { tone: 'info', label: 'No releases', pct };
  if (have < total) return { tone: 'err', label: `${total - have} tracks missing`, pct };
  return { tone: 'ok', label: 'Complete', pct };
}

function ArtistGrid({ inst }: { inst: InstancePublic }) {
  const sel = useSelProps();
  const { data, isLoading, error } = useArtistList(inst.id);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('title');
  const [filter, setFilter] = useState<Filter>('all');
  const counts = useMemo(() => {
    const l = data ?? [];
    return {
      all: l.length,
      missing: l.filter((a) => artistStatus(a).tone === 'err').length,
      monitored: l.filter((a) => a.monitored).length,
      unmonitored: l.filter((a) => !a.monitored).length,
    };
  }, [data]);
  const items = useMemo(() => {
    let l = [...(data ?? [])];
    const t = q.trim().toLowerCase();
    if (t) l = l.filter((a) => a.artistName.toLowerCase().includes(t));
    if (filter === 'missing') l = l.filter((a) => artistStatus(a).tone === 'err');
    if (filter === 'monitored') l = l.filter((a) => a.monitored);
    if (filter === 'unmonitored') l = l.filter((a) => !a.monitored);
    const cmp: Record<string, (a: Artist, b: Artist) => number> = {
      title: (a, b) => (a.sortName ?? a.artistName).localeCompare(b.sortName ?? b.artistName),
      added: (a, b) => (b.added ?? '').localeCompare(a.added ?? ''),
      size: (a, b) => (b.statistics?.sizeOnDisk ?? 0) - (a.statistics?.sizeOnDisk ?? 0),
      albums: (a, b) => (b.statistics?.albumCount ?? 0) - (a.statistics?.albumCount ?? 0),
    };
    return l.sort(cmp[sort] ?? cmp.title);
  }, [data, q, sort, filter]);
  return (
    <>
      <Toolbar
        q={q}
        setQ={setQ}
        sort={sort}
        setSort={setSort}
        count={counts.all}
        sorts={[
          ['title', 'Name'],
          ['added', 'Recently added'],
          ['albums', 'Albums'],
          ['size', 'Size on disk'],
        ]}
        filter={filter}
        setFilter={setFilter}
        filters={[
          ['all', 'All', counts.all],
          ['missing', 'Missing', counts.missing],
          ['monitored', 'Monitored', counts.monitored],
          ['unmonitored', 'Unmonitored', counts.unmonitored],
        ]}
      />
      <BulkBar inst={inst} allIds={items.map((x) => x.id)} />
      {error && <p className="card p-4 text-sm text-err">■ {errorText(error)}</p>}
      {isLoading ? (
        <GridSkeleton />
      ) : items.length ? (
        <MediaCollection
          items={items}
          render={(a, view) => {
            const st = artistStatus(a);
            const to = `/library/${inst.id}/artist/${a.id}`;
            if (view === 'list')
              return (
                <Link key={a.id} to={to} viewTransition {...sel(a.id)} className="press flex items-center gap-3 px-3 py-2.5 hover:bg-raised">
                  <SelMark id={a.id} className="static shrink-0" />
                  <Poster src={coverUrl(inst, a.images, 'poster', 250)} alt={a.artistName} className="w-11 shrink-0 rounded-lg" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold">{a.artistName}</div>
                    <div className="truncate text-[12px] text-fg-3">
                      {a.statistics?.albumCount ?? 0} albums · {bytes(a.statistics?.sizeOnDisk)}
                    </div>
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-[12px] font-medium text-fg-2">
                    <Dot tone={st.tone} /> {st.label}
                  </span>
                </Link>
              );
            return (
              <Link key={a.id} to={to} viewTransition {...sel(a.id)} className={clsx('press group block', !a.monitored && 'opacity-60')}>
                <Poster src={coverUrl(inst, a.images, 'poster', 250)} alt={a.artistName} style={{ viewTransitionName: `poster-${inst.id}-${a.id}` }} className="transition group-hover:brightness-110">
                  <SelMark id={a.id} />
                  {st.tone !== 'ok' && (
                    <span className="absolute top-1.5 left-1.5 inline-flex max-w-[calc(100%-12px)] items-center gap-1 truncate rounded-md bg-black/75 px-1.5 py-0.5 text-[10.5px] font-semibold text-white">
                      <Dot tone={st.tone} className="size-2" /> {st.label}
                    </span>
                  )}
                  <span className="absolute inset-x-0 bottom-0 h-1 bg-black/40">
                    <span className={clsx('block h-full', st.tone === 'err' ? 'bg-warn' : 'bg-ok')} style={{ width: `${st.pct * 100}%` }} />
                  </span>
                </Poster>
                <div className="mt-2 truncate text-[13px] font-semibold">{a.artistName}</div>
                <div className="truncate text-[12px] text-fg-3">{a.statistics?.albumCount ?? 0} albums</div>
              </Link>
            );
          }}
        />
      ) : (
        <Empty icon={Search} title="Nothing matches">
          Try another search or filter.
        </Empty>
      )}
    </>
  );
}

// ------------------------------------------------------------------ Books (Readarr)

export function authorStatus(a: Author): { tone: 'ok' | 'err' | 'muted' | 'info'; label: string; pct: number } {
  const st = a.statistics;
  const have = st?.bookFileCount ?? 0;
  const total = st?.bookCount ?? 0;
  const pct = total ? Math.min(1, have / total) : 0;
  if (!a.monitored) return { tone: 'muted', label: 'Unmonitored', pct };
  if (total === 0) return { tone: 'info', label: 'No books yet', pct };
  if (have < total) return { tone: 'err', label: `${total - have} missing`, pct };
  return { tone: 'ok', label: 'Complete', pct };
}

function AuthorGrid({ inst }: { inst: InstancePublic }) {
  const sel = useSelProps();
  const { data, isLoading, error } = useAuthorList(inst.id);
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('title');
  const [filter, setFilter] = useState<Filter>('all');
  const counts = useMemo(() => {
    const l = data ?? [];
    return {
      all: l.length,
      missing: l.filter((a) => authorStatus(a).tone === 'err').length,
      monitored: l.filter((a) => a.monitored).length,
      unmonitored: l.filter((a) => !a.monitored).length,
    };
  }, [data]);
  const items = useMemo(() => {
    let l = [...(data ?? [])];
    const t = q.trim().toLowerCase();
    if (t) l = l.filter((a) => a.authorName.toLowerCase().includes(t));
    if (filter === 'missing') l = l.filter((a) => authorStatus(a).tone === 'err');
    if (filter === 'monitored') l = l.filter((a) => a.monitored);
    if (filter === 'unmonitored') l = l.filter((a) => !a.monitored);
    const cmp: Record<string, (a: Author, b: Author) => number> = {
      title: (a, b) => (a.sortName ?? a.authorName).localeCompare(b.sortName ?? b.authorName),
      added: (a, b) => (b.added ?? '').localeCompare(a.added ?? ''),
      size: (a, b) => (b.statistics?.sizeOnDisk ?? 0) - (a.statistics?.sizeOnDisk ?? 0),
      books: (a, b) => (b.statistics?.bookCount ?? 0) - (a.statistics?.bookCount ?? 0),
    };
    return l.sort(cmp[sort] ?? cmp.title);
  }, [data, q, sort, filter]);
  return (
    <>
      <Toolbar
        q={q}
        setQ={setQ}
        sort={sort}
        setSort={setSort}
        count={counts.all}
        sorts={[
          ['title', 'Name'],
          ['added', 'Recently added'],
          ['books', 'Books'],
          ['size', 'Size on disk'],
        ]}
        filter={filter}
        setFilter={setFilter}
        filters={[
          ['all', 'All', counts.all],
          ['missing', 'Missing', counts.missing],
          ['monitored', 'Monitored', counts.monitored],
          ['unmonitored', 'Unmonitored', counts.unmonitored],
        ]}
      />
      <BulkBar inst={inst} allIds={items.map((x) => x.id)} />
      {error && <p className="card p-4 text-sm text-err">■ {errorText(error)}</p>}
      {isLoading ? (
        <GridSkeleton />
      ) : items.length ? (
        <MediaCollection
          items={items}
          render={(a, view) => {
            const st = authorStatus(a);
            const to = `/library/${inst.id}/author/${a.id}`;
            const books = `${a.statistics?.bookFileCount ?? 0}/${a.statistics?.bookCount ?? 0} books`;
            if (view === 'list')
              return (
                <Link key={a.id} to={to} viewTransition {...sel(a.id)} className="press flex items-center gap-3 px-3 py-2.5 hover:bg-raised">
                  <SelMark id={a.id} className="static shrink-0" />
                  <Poster src={coverUrl(inst, a.images, 'poster', 250)} alt={a.authorName} className="w-11 shrink-0 rounded-lg" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold">{a.authorName}</div>
                    <div className="truncate text-[12px] text-fg-3">
                      {books} · {bytes(a.statistics?.sizeOnDisk)}
                    </div>
                  </div>
                  <span className="inline-flex shrink-0 items-center gap-1.5 text-[12px] font-medium text-fg-2">
                    <Dot tone={st.tone} /> {st.label}
                  </span>
                </Link>
              );
            return (
              <Link key={a.id} to={to} viewTransition {...sel(a.id)} className={clsx('press group block', !a.monitored && 'opacity-60')}>
                <Poster src={coverUrl(inst, a.images, 'poster', 250)} alt={a.authorName} style={{ viewTransitionName: `poster-${inst.id}-${a.id}` }} className="transition group-hover:brightness-110">
                  <SelMark id={a.id} />
                  {st.tone !== 'ok' && (
                    <span className="absolute top-1.5 left-1.5 inline-flex max-w-[calc(100%-12px)] items-center gap-1 truncate rounded-md bg-black/75 px-1.5 py-0.5 text-[10.5px] font-semibold text-white">
                      <Dot tone={st.tone} className="size-2" /> {st.label}
                    </span>
                  )}
                  <span className="absolute inset-x-0 bottom-0 h-1 bg-black/40">
                    <span className={clsx('block h-full', st.tone === 'err' ? 'bg-warn' : 'bg-ok')} style={{ width: `${st.pct * 100}%` }} />
                  </span>
                </Poster>
                <div className="mt-2 truncate text-[13px] font-semibold">{a.authorName}</div>
                <div className="truncate text-[12px] text-fg-3">{books}</div>
              </Link>
            );
          }}
        />
      ) : (
        <Empty icon={Search} title="Nothing matches">
          Try another search or filter.
        </Empty>
      )}
    </>
  );
}
