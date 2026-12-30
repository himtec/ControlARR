import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Plus, Search, SearchX } from 'lucide-react';
import type { Artist, Author, Movie, Series } from '@controlarr/shared';
import { api, errorText, svc } from '../lib/api';
import { coverUrl, useInstance } from '../lib/instances';
import { useArtistList, useAuthorList, useMetadataProfiles, useMovieList, useQualityProfiles, useRootFolders, useSeriesList } from '../lib/arr';
import { bytes } from '../lib/format';
import { useSettings, type AddDefaults } from '../lib/settings';
import { Page, TopBar } from '../components/shell';
import { Button, Empty, Field, Input, Select, Skeleton, Toggle } from '../components/ui';
import { Poster } from '../components/media';
import { Sheet } from '../components/sheet';
import { toast } from '../components/toast';
import { StatusBadge } from '../components/status';

type Lookup = (Series | Movie) & { remotePoster?: string };

/** Stable fallback: a fresh `{}` from a zustand selector re-renders forever (React error #185). */
const NO_DEFAULTS: AddDefaults = {};

function useDebounced<T>(v: T, ms = 400) {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = setTimeout(() => setD(v), ms);
    return () => clearTimeout(t);
  }, [v, ms]);
  return d;
}

export function AddMediaPage() {
  const { iid = '' } = useParams();
  const inst = useInstance(iid);
  if (inst?.type === 'lidarr') return <AddArtistPage iid={iid} />;
  if (inst?.type === 'readarr') return <AddAuthorPage iid={iid} />;
  return <AddTvMovie iid={iid} />;
}

function AddTvMovie({ iid }: { iid: string }) {
  const inst = useInstance(iid);
  const isTv = inst?.type === 'sonarr';
  const [params] = useSearchParams();
  const [term, setTerm] = useState(params.get('term') ?? '');
  const q = useDebounced(term.trim());
  const [picked, setPicked] = useState<Lookup | null>(null);
  const series = useSeriesList(iid, isTv);
  const movies = useMovieList(iid, Boolean(inst) && !isTv);

  const results = useQuery({
    queryKey: [iid, 'lookup', q],
    queryFn: ({ signal }) => api<Lookup[]>(svc(iid, `/api/v3/${isTv ? 'series' : 'movie'}/lookup?term=${encodeURIComponent(q)}`), { signal }),
    enabled: Boolean(inst) && q.length >= 2,
    staleTime: 300_000,
    meta: { persist: false },
  });

  const existing = useMemo(() => {
    const m = new Map<number, number>();
    if (isTv) {
      for (const s of series.data ?? []) if (s.tvdbId) m.set(s.tvdbId, s.id);
    } else {
      for (const mv of movies.data ?? []) if (mv.tmdbId) m.set(mv.tmdbId, mv.id);
    }
    return m;
  }, [isTv, series.data, movies.data]);

  if (!inst) return null;
  const extId = (r: Lookup) => (isTv ? (r as Series).tvdbId : (r as Movie).tmdbId) ?? 0;

  return (
    <>
      <TopBar back={`/library/${iid}`} title={isTv ? 'Add series' : 'Add movie'} />
      <Page>
        <Input
          autoFocus
          data-search
          icon={Search}
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          placeholder={isTv ? 'Search for a TV show…' : 'Search for a movie…'}
          aria-label="Search"
          className="mb-5"
        />
        {q.length < 2 && (
          <Empty icon={Search} title={`Find something to add to ${inst.name}`}>
            Type at least 2 characters. Tip: search by IMDb ID (tt…) or {isTv ? 'tvdb:12345' : 'tmdb:12345'} for an exact match.
          </Empty>
        )}
        {results.isFetching && !results.data && (
          <div className="space-y-3">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-28 rounded-[var(--radius-card)]" />)}</div>
        )}
        {results.error && <p className="card p-4 text-sm text-err">■ {errorText(results.error)}</p>}
        {results.data && !results.data.length && <Empty icon={SearchX} title="No results">Try a different spelling or the original title.</Empty>}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {results.data?.map((r) => {
            const inLib = existing.get(extId(r));
            return (
              <div key={extId(r) || r.title} className="card flex gap-3 p-3">
                <Poster src={coverUrl(inst, r.images, 'poster') ?? r.remotePoster} alt={r.title} className="w-[72px] shrink-0 self-start rounded-lg" />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">
                    {r.title} <span className="font-normal text-fg-3">({r.year})</span>
                  </div>
                  <div className="mt-0.5 text-[12px] text-fg-3">
                    {isTv ? [(r as Series).network, `${(r as Series).seasons?.length ?? 0} seasons`, (r as Series).status].filter(Boolean).join(' · ') : [(r as Movie).studio, (r as Movie).runtime ? `${(r as Movie).runtime}m` : ''].filter(Boolean).join(' · ')}
                  </div>
                  <p className="clamp-2 mt-1.5 text-[13px] text-fg-2">{r.overview}</p>
                  <div className="mt-2.5">
                    {inLib ? (
                      <Link to={`/library/${iid}/${isTv ? 'series' : 'movie'}/${inLib}`}>
                        <StatusBadge tone="ok" icon={Check} label="In library — open" size="sm" />
                      </Link>
                    ) : (
                      <Button size="sm" variant="primary" icon={Plus} onClick={() => setPicked(r)}>
                        Add
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </Page>
      {picked && <AddSheet iid={iid} isTv={isTv} item={picked} onClose={() => setPicked(null)} />}
    </>
  );
}

const SONARR_MONITOR = [
  ['all', 'All episodes'],
  ['future', 'Future episodes'],
  ['missing', 'Missing episodes'],
  ['existing', 'Existing episodes'],
  ['firstSeason', 'First season'],
  ['lastSeason', 'Latest season'],
  ['pilot', 'Pilot only'],
  ['none', 'None'],
];

function AddSheet({ iid, isTv, item, onClose }: { iid: string; isTv: boolean; item: Lookup; onClose: () => void }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const profiles = useQualityProfiles(iid);
  const roots = useRootFolders(iid);
  const defaults = useSettings((s) => s.addDefaults[iid] ?? NO_DEFAULTS);
  const setSettings = useSettings((s) => s.set);
  const allDefaults = useSettings((s) => s.addDefaults);
  const [qp, setQp] = useState<number | undefined>(defaults.qualityProfileId);
  const [root, setRoot] = useState<string | undefined>(defaults.rootFolderPath);
  const [monitor, setMonitor] = useState(defaults.monitor ?? (isTv ? 'all' : 'movieOnly'));
  const [seasonFolder, setSeasonFolder] = useState(defaults.seasonFolder ?? true);
  const [seriesType, setSeriesType] = useState(defaults.seriesType ?? (item as Series).seriesType ?? 'standard');
  const [avail, setAvail] = useState(defaults.minimumAvailability ?? 'released');
  const [searchNow, setSearchNow] = useState(defaults.searchNow ?? true);

  useEffect(() => {
    if (qp === undefined && profiles.data?.[0]) setQp(profiles.data[0].id);
    if (root === undefined && roots.data?.[0]) setRoot(roots.data[0].path);
  }, [profiles.data, roots.data, qp, root]);

  const add = useMutation({
    mutationFn: () => {
      const body = isTv
        ? { ...item, qualityProfileId: qp, rootFolderPath: root, monitored: monitor !== 'none', seasonFolder, seriesType, addOptions: { monitor, searchForMissingEpisodes: searchNow, searchForCutoffUnmetEpisodes: false } }
        : { ...item, qualityProfileId: qp, rootFolderPath: root, monitored: monitor !== 'none', minimumAvailability: avail, addOptions: { monitor, searchForMovie: searchNow } };
      return api<Series | Movie>(svc(iid, `/api/v3/${isTv ? 'series' : 'movie'}`), { body: body as unknown as Record<string, unknown> });
    },
    onSuccess: (created) => {
      setSettings({ addDefaults: { ...allDefaults, [iid]: { qualityProfileId: qp, rootFolderPath: root, monitor, seasonFolder, seriesType, minimumAvailability: avail, searchNow } } });
      toast.ok(`${item.title} added${searchNow ? ' — searching now' : ''}`);
      qc.invalidateQueries({ queryKey: [iid, isTv ? 'series' : 'movies'] });
      nav(`/library/${iid}/${isTv ? 'series' : 'movie'}/${created.id}`);
    },
    onError: (e) => toast.err(errorText(e)),
  });

  return (
    <Sheet
      open
      onClose={onClose}
      title={`Add ${item.title}`}
      subtitle={String(item.year)}
      footer={
        <Button variant="primary" className="w-full" size="lg" icon={Plus} loading={add.isPending} disabled={!qp || !root} onClick={() => add.mutate()}>
          {searchNow ? 'Add and search' : 'Add'}
        </Button>
      }
    >
      <div className="space-y-4">
        <Field label="Quality profile">
          <Select value={qp ?? ''} onChange={(e) => setQp(Number(e.target.value))}>
            {profiles.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Field label="Root folder">
          <Select value={root ?? ''} onChange={(e) => setRoot(e.target.value)}>
            {roots.data?.map((r) => (
              <option key={r.id} value={r.path}>
                {r.path}{r.freeSpace ? ` (${bytes(r.freeSpace)} free)` : ''}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Monitor">
          <Select value={monitor} onChange={(e) => setMonitor(e.target.value)}>
            {isTv
              ? SONARR_MONITOR.map(([v, l]) => <option key={v} value={v}>{l}</option>)
              : [
                  ['movieOnly', 'Movie only'],
                  ['movieAndCollection', 'Movie and collection'],
                  ['none', 'None'],
                ].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </Select>
        </Field>
        {isTv ? (
          <>
            <Field label="Series type">
              <Select value={seriesType} onChange={(e) => setSeriesType(e.target.value)}>
                <option value="standard">Standard</option>
                <option value="daily">Daily</option>
                <option value="anime">Anime</option>
              </Select>
            </Field>
            <label className="flex items-center justify-between text-sm">
              <span className="font-medium">Season folders</span>
              <Toggle checked={seasonFolder} onChange={setSeasonFolder} label="Season folders" />
            </label>
          </>
        ) : (
          <Field label="Minimum availability">
            <Select value={avail} onChange={(e) => setAvail(e.target.value)}>
              <option value="announced">Announced</option>
              <option value="inCinemas">In cinemas</option>
              <option value="released">Released</option>
            </Select>
          </Field>
        )}
        <label className="flex items-center justify-between gap-4 rounded-xl border border-line bg-raised p-3 text-sm">
          <span>
            <span className="block font-medium">Start search now</span>
            <span className="text-[12px] text-fg-3">{isTv ? 'Search for missing monitored episodes' : 'Search for the movie right away'}</span>
          </span>
          <Toggle checked={searchNow} onChange={setSearchNow} label="Start search now" />
        </label>
        <p className="text-[12px] text-fg-3">These choices are remembered for next time.</p>
      </div>
    </Sheet>
  );
}

// ------------------------------------------------------------------ Lidarr

function AddArtistPage({ iid }: { iid: string }) {
  const inst = useInstance(iid);
  const nav = useNavigate();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const [term, setTerm] = useState(params.get('term') ?? '');
  const q = useDebounced(term.trim());
  const [picked, setPicked] = useState<Artist | null>(null);
  const artists = useArtistList(iid);
  const qps = useQualityProfiles(iid, 'lidarr');
  const mps = useMetadataProfiles(iid);
  const roots = useRootFolders(iid, 'lidarr');
  const defaults = useSettings((s) => s.addDefaults[iid] ?? NO_DEFAULTS);
  const all = useSettings((s) => s.addDefaults);
  const setSettings = useSettings((s) => s.set);
  const [qp, setQp] = useState<number | undefined>(defaults.qualityProfileId);
  const [mp, setMp] = useState<number | undefined>(defaults.metadataProfileId);
  const [root, setRoot] = useState<string | undefined>(defaults.rootFolderPath);
  const [monitor, setMonitor] = useState(defaults.monitor ?? 'all');
  const [searchNow, setSearchNow] = useState(defaults.searchNow ?? true);
  useEffect(() => {
    if (qp === undefined && qps.data?.[0]) setQp(qps.data[0].id);
    if (mp === undefined && mps.data?.[0]) setMp(mps.data[0].id);
    if (root === undefined && roots.data?.[0]) setRoot(roots.data[0].path);
  }, [qps.data, mps.data, roots.data, qp, mp, root]);

  const results = useQuery({
    queryKey: [iid, 'lookup', q],
    queryFn: ({ signal }) => api<Artist[]>(svc(iid, `/api/v1/artist/lookup?term=${encodeURIComponent(q)}`), { signal }),
    enabled: q.length >= 2,
    staleTime: 300_000,
    meta: { persist: false },
  });
  const existing = useMemo(() => new Map((artists.data ?? []).map((a) => [a.foreignArtistId, a.id])), [artists.data]);
  const add = useMutation({
    mutationFn: () =>
      api<Artist>(svc(iid, '/api/v1/artist'), {
        body: { ...picked, qualityProfileId: qp, metadataProfileId: mp, rootFolderPath: root, monitored: monitor !== 'none', addOptions: { monitor, searchForMissingAlbums: searchNow } } as unknown as Record<string, unknown>,
      }),
    onSuccess: (created) => {
      setSettings({ addDefaults: { ...all, [iid]: { qualityProfileId: qp, metadataProfileId: mp, rootFolderPath: root, monitor, searchNow } } });
      toast.ok(`${picked?.artistName} added${searchNow ? ' — searching now' : ''}`);
      qc.invalidateQueries({ queryKey: [iid, 'artists'] });
      nav(`/library/${iid}/artist/${created.id}`);
    },
    onError: (e) => toast.err(errorText(e)),
  });
  if (!inst) return null;
  return (
    <>
      <TopBar back={`/library/${iid}`} title="Add artist" />
      <Page>
        <Input autoFocus data-search icon={Search} value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search for an artist…" aria-label="Search" className="mb-5" />
        {q.length < 2 && <Empty icon={Search} title={`Find an artist to add to ${inst.name}`}>Type at least 2 characters.</Empty>}
        {results.isFetching && !results.data && <div className="space-y-3">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-24 rounded-[var(--radius-card)]" />)}</div>}
        {results.error && <p className="card p-4 text-sm text-err">■ {errorText(results.error)}</p>}
        {results.data && !results.data.length && <Empty icon={SearchX} title="No results" />}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {results.data?.map((r) => {
            const inLib = existing.get(r.foreignArtistId);
            return (
              <div key={r.foreignArtistId ?? r.artistName} className="card flex gap-3 p-3">
                <Poster src={coverUrl(inst, r.images, 'poster') ?? r.remotePoster} alt={r.artistName} className="w-[72px] shrink-0 self-start rounded-lg" />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">{r.artistName}</div>
                  <div className="mt-0.5 text-[12px] text-fg-3">{[r.artistType, r.disambiguation, r.status].filter(Boolean).join(' · ')}</div>
                  <p className="clamp-2 mt-1.5 text-[13px] text-fg-2">{r.overview}</p>
                  <div className="mt-2.5">
                    {inLib ? (
                      <Link to={`/library/${iid}/artist/${inLib}`}>
                        <StatusBadge tone="ok" icon={Check} label="In library — open" size="sm" />
                      </Link>
                    ) : (
                      <Button size="sm" variant="primary" icon={Plus} onClick={() => setPicked(r)}>Add</Button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </Page>
      {picked && (
        <Sheet
          open
          onClose={() => setPicked(null)}
          title={`Add ${picked.artistName}`}
          footer={<Button variant="primary" size="lg" className="w-full" icon={Plus} loading={add.isPending} disabled={!qp || !mp || !root} onClick={() => add.mutate()}>{searchNow ? 'Add and search' : 'Add'}</Button>}
        >
          <div className="space-y-4">
            <Field label="Quality profile"><Select value={qp ?? ''} onChange={(e) => setQp(Number(e.target.value))}>{qps.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
            <Field label="Metadata profile"><Select value={mp ?? ''} onChange={(e) => setMp(Number(e.target.value))}>{mps.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
            <Field label="Root folder"><Select value={root ?? ''} onChange={(e) => setRoot(e.target.value)}>{roots.data?.map((r) => <option key={r.id} value={r.path}>{r.path}{r.freeSpace ? ` (${bytes(r.freeSpace)} free)` : ''}</option>)}</Select></Field>
            <Field label="Monitor">
              <Select value={monitor} onChange={(e) => setMonitor(e.target.value)}>
                {[['all', 'All albums'], ['future', 'Future albums'], ['missing', 'Missing albums'], ['existing', 'Existing albums'], ['latest', 'Latest album'], ['first', 'First album'], ['none', 'None']].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </Select>
            </Field>
            <label className="flex items-center justify-between gap-4 rounded-xl border border-line bg-raised p-3 text-sm">
              <span><span className="block font-medium">Start search now</span><span className="text-[12px] text-fg-3">Search for missing monitored albums</span></span>
              <Toggle checked={searchNow} onChange={setSearchNow} label="Start search now" />
            </label>
          </div>
        </Sheet>
      )}
    </>
  );
}

// ------------------------------------------------------------------ Readarr

const READARR_MONITOR = [
  ['all', 'All books'],
  ['future', 'Future books'],
  ['missing', 'Missing books'],
  ['existing', 'Existing books'],
  ['latest', 'Latest book'],
  ['first', 'First book'],
  ['none', 'None'],
];

function AddAuthorPage({ iid }: { iid: string }) {
  const inst = useInstance(iid);
  const nav = useNavigate();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const [term, setTerm] = useState(params.get('term') ?? '');
  const q = useDebounced(term.trim());
  const [picked, setPicked] = useState<Author | null>(null);
  const authors = useAuthorList(iid);
  const qps = useQualityProfiles(iid, 'readarr');
  const mps = useMetadataProfiles(iid);
  const roots = useRootFolders(iid, 'readarr');
  const defaults = useSettings((s) => s.addDefaults[iid] ?? NO_DEFAULTS);
  const all = useSettings((s) => s.addDefaults);
  const setSettings = useSettings((s) => s.set);
  const [qp, setQp] = useState<number | undefined>(defaults.qualityProfileId);
  const [mp, setMp] = useState<number | undefined>(defaults.metadataProfileId);
  const [root, setRoot] = useState<string | undefined>(defaults.rootFolderPath);
  const [monitor, setMonitor] = useState(defaults.monitor ?? 'all');
  const [searchNow, setSearchNow] = useState(defaults.searchNow ?? true);
  useEffect(() => {
    if (qp === undefined && qps.data?.[0]) setQp(qps.data[0].id);
    if (mp === undefined && mps.data?.[0]) setMp(mps.data[0].id);
    if (root === undefined && roots.data?.[0]) setRoot(roots.data[0].path);
  }, [qps.data, mps.data, roots.data, qp, mp, root]);

  const results = useQuery({
    queryKey: [iid, 'lookup', q],
    queryFn: ({ signal }) => api<Author[]>(svc(iid, `/api/v1/author/lookup?term=${encodeURIComponent(q)}`), { signal }),
    enabled: q.length >= 2,
    staleTime: 300_000,
    meta: { persist: false },
  });
  const existing = useMemo(() => new Map((authors.data ?? []).map((a) => [a.foreignAuthorId, a.id])), [authors.data]);
  const add = useMutation({
    mutationFn: () =>
      api<Author>(svc(iid, '/api/v1/author'), {
        body: { ...picked, qualityProfileId: qp, metadataProfileId: mp, rootFolderPath: root, monitored: monitor !== 'none', addOptions: { monitor, searchForMissingBooks: searchNow } } as unknown as Record<string, unknown>,
      }),
    onSuccess: (created) => {
      setSettings({ addDefaults: { ...all, [iid]: { qualityProfileId: qp, metadataProfileId: mp, rootFolderPath: root, monitor, searchNow } } });
      toast.ok(`${picked?.authorName} added${searchNow ? ' — searching now' : ''}`);
      qc.invalidateQueries({ queryKey: [iid, 'authors'] });
      nav(`/library/${iid}/author/${created.id}`);
    },
    onError: (e) => toast.err(errorText(e)),
  });
  if (!inst) return null;
  return (
    <>
      <TopBar back={`/library/${iid}`} title="Add author" />
      <Page>
        <Input autoFocus data-search icon={Search} value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search for an author…" aria-label="Search" className="mb-5" />
        {q.length < 2 && <Empty icon={Search} title={`Find an author to add to ${inst.name}`}>Type at least 2 characters.</Empty>}
        {results.isFetching && !results.data && <div className="space-y-3">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} className="h-24 rounded-[var(--radius-card)]" />)}</div>}
        {results.error && <p className="card p-4 text-sm text-err">■ {errorText(results.error)}</p>}
        {results.data && !results.data.length && <Empty icon={SearchX} title="No results">Try the author's full name.</Empty>}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {results.data?.map((r) => {
            const inLib = existing.get(r.foreignAuthorId);
            return (
              <div key={r.foreignAuthorId ?? r.authorName} className="card flex min-w-0 gap-3 p-3">
                <Poster src={coverUrl(inst, r.images, 'poster') ?? r.remotePoster} alt={r.authorName} className="w-[72px] shrink-0 self-start rounded-lg" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold">{r.authorName}</div>
                  <div className="mt-0.5 text-[12px] text-fg-3">{[r.disambiguation, r.status === 'ended' ? 'Ended' : r.status === 'continuing' ? 'Active' : r.status].filter(Boolean).join(' · ')}</div>
                  <p className="clamp-2 mt-1.5 text-[13px] text-fg-2">{r.overview}</p>
                  <div className="mt-2.5">
                    {inLib ? (
                      <Link to={`/library/${iid}/author/${inLib}`}>
                        <StatusBadge tone="ok" icon={Check} label="In library — open" size="sm" />
                      </Link>
                    ) : (
                      <Button size="sm" variant="primary" icon={Plus} onClick={() => setPicked(r)}>Add</Button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </Page>
      {picked && (
        <Sheet
          open
          onClose={() => setPicked(null)}
          title={`Add ${picked.authorName}`}
          footer={<Button variant="primary" size="lg" className="w-full" icon={Plus} loading={add.isPending} disabled={!qp || !mp || !root} onClick={() => add.mutate()}>{searchNow ? 'Add and search' : 'Add'}</Button>}
        >
          <div className="space-y-4">
            <Field label="Quality profile"><Select value={qp ?? ''} onChange={(e) => setQp(Number(e.target.value))}>{qps.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
            <Field label="Metadata profile" hint="Which books and editions Readarr tracks for this author."><Select value={mp ?? ''} onChange={(e) => setMp(Number(e.target.value))}>{mps.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
            <Field label="Root folder"><Select value={root ?? ''} onChange={(e) => setRoot(e.target.value)}>{roots.data?.map((r) => <option key={r.id} value={r.path}>{r.path}{r.freeSpace ? ` (${bytes(r.freeSpace)} free)` : ''}</option>)}</Select></Field>
            <Field label="Monitor">
              <Select value={monitor} onChange={(e) => setMonitor(e.target.value)}>
                {READARR_MONITOR.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </Select>
            </Field>
            <label className="flex items-center justify-between gap-4 rounded-xl border border-line bg-raised p-3 text-sm">
              <span><span className="block font-medium">Start search now</span><span className="text-[12px] text-fg-3">Search for missing monitored books</span></span>
              <Toggle checked={searchNow} onChange={setSearchNow} label="Start search now" />
            </label>
            <p className="text-[12px] text-fg-3">Readarr is retired upstream, so metadata lookups may be slow or fail.</p>
          </div>
        </Sheet>
      )}
    </>
  );
}
