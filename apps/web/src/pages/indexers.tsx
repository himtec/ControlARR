import { useMemo, useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { ArrowDownToLine, FlaskConical, Globe, Lock, Magnet, Newspaper, Radar, RefreshCw, Search, ShieldAlert, Users, Wand2 } from 'lucide-react';
import type { IndexerStat, IndexerStatus, Paged, ProwlarrHistory, ProwlarrIndexer, SearchResult } from '@controlarr/shared';
import { api, errorText, svc } from '../lib/api';
import { useInstancesOf } from '../lib/instances';
import { addTorrents } from '../lib/qbit';
import { bytes, relative } from '../lib/format';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Chip, Empty, Field, Input, Segmented, Select, Skeleton, Tag, Toggle } from '../components/ui';
import { Dot, StatusBadge } from '../components/status';
import { ProgressBar } from '../components/media';
import { toast } from '../components/toast';
import { ServiceIcon } from '../components/service-icon';
import { LogsTab } from './logs';
import { JackettIndexersTab, JackettSearchTab, type JackettTab } from './jackett';

type Tab = 'search' | 'indexers' | 'stats' | 'history' | 'logs';

export function IndexersPage() {
  const { iid, tab = 'search' } = useParams();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const prowlarr = useInstancesOf('prowlarr');
  const jackett = useInstancesOf('jackett');
  // Prowlarr first (the main engine); Jackett is an alternative when configured.
  const list = [...prowlarr.list, ...jackett.list];
  if (prowlarr.isLoading) return null;
  if (!list.length)
    return (
      <>
        <TopBar back title="Indexers" />
        <Page>
          <Empty icon={Radar} title="No Prowlarr or Jackett connected" action={<Link to="/settings"><Button variant="primary">Add Prowlarr or Jackett</Button></Link>}>
            Add Prowlarr (or Jackett) in Settings to search every indexer at once.
          </Empty>
        </Page>
      </>
    );
  const inst = list.find((i) => i.id === iid);
  const qs = params.toString() ? `?${params}` : '';
  if (!inst) return <Navigate to={`/indexers/${list[0].id}${qs}`} replace />;
  const isJackett = inst.type === 'jackett';
  const jtab: JackettTab = tab === 'indexers' ? 'indexers' : 'search';
  return (
    <>
      <TopBar back="/more" title="Indexers" />
      <Page>
        {list.length > 1 && (
          <div className="scrollbar-none -mx-4 mb-3 flex gap-2 overflow-x-auto px-4" role="tablist" aria-label="Search engine">
            {list.map((i) => (
              <Chip key={i.id} active={i.id === inst.id} onClick={() => nav(`/indexers/${i.id}${params.get('q') ? `?q=${encodeURIComponent(params.get('q')!)}` : ''}`)}>
                <ServiceIcon type={i.type} size={18} /> {i.name}
              </Chip>
            ))}
          </div>
        )}
        {isJackett ? (
          <>
            <Segmented<JackettTab>
              value={jtab}
              onChange={(t) => nav(t === 'search' ? `/indexers/${inst.id}` : `/indexers/${inst.id}/${t}`)}
              className="mb-4"
              options={[
                { value: 'search', label: 'Search' },
                { value: 'indexers', label: 'Indexers' },
              ]}
            />
            {jtab === 'search' && <JackettSearchTab iid={inst.id} />}
            {jtab === 'indexers' && <JackettIndexersTab iid={inst.id} />}
          </>
        ) : (
          <>
            <Segmented<Tab>
              value={tab as Tab}
              onChange={(t) => nav(t === 'search' ? `/indexers/${inst.id}` : `/indexers/${inst.id}/${t}`)}
              className="mb-4"
              options={[
                { value: 'search', label: 'Search' },
                { value: 'indexers', label: 'Indexers' },
                { value: 'stats', label: 'Stats' },
                { value: 'history', label: 'History' },
                { value: 'logs', label: 'Logs' },
              ]}
            />
            {tab === 'search' && <SearchTab iid={inst.id} />}
            {tab === 'indexers' && <IndexersTab iid={inst.id} />}
            {tab === 'stats' && <StatsTab iid={inst.id} />}
            {tab === 'history' && <HistoryTab iid={inst.id} />}
            {tab === 'logs' && <LogsTab inst={inst} />}
          </>
        )}
      </Page>
    </>
  );
}

const useIndexers = (iid: string) => useQuery({ queryKey: [iid, 'indexers'], queryFn: () => api<ProwlarrIndexer[]>(svc(iid, '/api/v1/indexer')), staleTime: 60_000 });

// ------------------------------------------------------------------ Search

const CATS: Array<[string, string]> = [
  ['', 'All'],
  ['2000', 'Movies'],
  ['5000', 'TV'],
  ['3000', 'Music'],
  ['7000', 'Books'],
  ['8000', 'Other'],
];

function age(r: SearchResult) {
  const h = r.ageHours ?? (r.age ?? 0) * 24;
  if (h < 48) return `${Math.round(h)}h`;
  const d = Math.round(h / 24);
  return d > 365 ? `${(d / 365).toFixed(1)}y` : `${d}d`;
}

function SearchTab({ iid }: { iid: string }) {
  const [params, setParams] = useSearchParams();
  const [term, setTerm] = useState(params.get('q') ?? '');
  const q = params.get('q') ?? '';
  const cat = params.get('cat') ?? '';
  const [proto, setProto] = useState<'all' | 'torrent' | 'usenet'>('all');
  const [sort, setSort] = useState<'seeders' | 'age' | 'size' | 'grabs'>('seeders');
  const qbits = useInstancesOf('qbittorrent').list;
  const clients = useQuery({ queryKey: [iid, 'downloadclient'], queryFn: () => api<unknown[]>(svc(iid, '/api/v1/downloadclient')), staleTime: 300_000 });
  const results = useQuery({
    queryKey: [iid, 'search', q, cat],
    queryFn: ({ signal }) => api<SearchResult[]>(svc(iid, `/api/v1/search?query=${encodeURIComponent(q)}&type=search&limit=100&offset=0${cat ? `&categories=${cat}` : ''}`), { signal }),
    enabled: q.length >= 2,
    staleTime: 120_000,
    retry: false,
    meta: { persist: false },
  });
  const [sent, setSent] = useState<Set<string>>(new Set());
  const send = useMutation({
    mutationFn: async (r: SearchResult) => {
      if (r.protocol === 'torrent' && qbits[0]) return addTorrents(qbits[0].id, { urls: r.magnetUrl ?? r.downloadUrl });
      return api(svc(iid, '/api/v1/search'), { body: { guid: r.guid, indexerId: r.indexerId } });
    },
    onSuccess: (_d, r) => {
      setSent((s) => new Set(s).add(r.guid));
      toast.ok(r.protocol === 'torrent' && qbits[0] ? `Sent to ${qbits[0].name}` : 'Sent via Prowlarr');
    },
    onError: (e) => toast.err(errorText(e)),
  });
  const list = useMemo(() => {
    let l = [...(results.data ?? [])];
    if (proto !== 'all') l = l.filter((r) => r.protocol === proto);
    const cmp = {
      seeders: (a: SearchResult, b: SearchResult) => (b.seeders ?? -1) - (a.seeders ?? -1),
      age: (a: SearchResult, b: SearchResult) => (a.ageHours ?? 0) - (b.ageHours ?? 0),
      size: (a: SearchResult, b: SearchResult) => b.size - a.size,
      grabs: (a: SearchResult, b: SearchResult) => (b.grabs ?? 0) - (a.grabs ?? 0),
    }[sort];
    return l.sort(cmp);
  }, [results.data, proto, sort]);
  const prowlarrCanGrab = (clients.data?.length ?? 0) > 0;
  const submit = () => setParams((p) => {
    const n = new URLSearchParams(p);
    n.set('q', term.trim());
    return n;
  });

  return (
    <>
      <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="mb-3 flex gap-2">
        <Input data-search icon={Search} value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search all indexers…" className="min-w-0 flex-1" aria-label="Search all indexers" />
        <Button variant="primary" type="submit" disabled={term.trim().length < 2}>Search</Button>
      </form>
      <div className="scrollbar-none -mx-4 mb-4 flex gap-2 overflow-x-auto px-4">
        {CATS.map(([v, l]) => (
          <Chip key={v} active={cat === v} onClick={() => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set('cat', v); else n.delete('cat'); return n; })}>{l}</Chip>
        ))}
        <span className="mx-1 w-px shrink-0 bg-line" />
        <Chip active={proto === 'torrent'} icon={Magnet} onClick={() => setProto(proto === 'torrent' ? 'all' : 'torrent')}>Torrent</Chip>
        <Chip active={proto === 'usenet'} icon={Newspaper} onClick={() => setProto(proto === 'usenet' ? 'all' : 'usenet')}>Usenet</Chip>
        <Select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className="h-8 w-auto rounded-full text-[13px]" aria-label="Sort">
          <option value="seeders">Seeders</option>
          <option value="age">Newest</option>
          <option value="size">Size</option>
          <option value="grabs">Grabs</option>
        </Select>
      </div>
      {q.length < 2 && <Empty icon={Radar} title="Search every indexer at once">Results go straight to qBittorrent (torrents){prowlarrCanGrab ? ' or through Prowlarr' : ''}. Use this for things Sonarr/Radarr don&apos;t manage.</Empty>}
      {results.isFetching && !results.data && (
        <div className="space-y-2">
          <p className="flex items-center gap-2 text-sm text-fg-2"><Radar className="size-4 animate-spin text-accent" /> Searching all indexers…</p>
          {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-20 rounded-2xl" />)}
        </div>
      )}
      {results.error && <p className="card p-4 text-sm text-err">■ {errorText(results.error)}</p>}
      {results.data && !list.length && <Empty icon={Search} title="No results" />}
      <div className="space-y-2">
        {list.map((r) => {
          const canSend = r.protocol === 'torrent' ? qbits.length > 0 || prowlarrCanGrab : prowlarrCanGrab;
          return (
            <div key={r.guid} className="card flex items-start gap-3 p-3">
              <div className="min-w-0 flex-1">
                <div className="font-mono text-[12px] leading-snug break-all">{r.title}</div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <Tag mono>{bytes(r.size)}</Tag>
                  <Tag mono>{age(r)}</Tag>
                  <Tag>{r.protocol === 'torrent' ? <Magnet className="size-3" /> : <Newspaper className="size-3" />}{r.indexer}</Tag>
                  {r.protocol === 'torrent' && <Tag mono className={clsx((r.seeders ?? 0) < 3 && 'text-warn')}><Users className="size-3" />{r.seeders ?? 0}/{r.leechers ?? 0}</Tag>}
                  {r.grabs !== undefined && <Tag mono>{r.grabs} grabs</Tag>}
                  {r.categories?.[0] && <Tag>{r.categories[0].name}</Tag>}
                  {r.infoUrl && <a href={r.infoUrl} target="_blank" rel="noreferrer" className="text-[12px] text-accent">Info</a>}
                </div>
              </div>
              <Button
                size="sm"
                variant={sent.has(r.guid) ? 'secondary' : 'primary'}
                icon={ArrowDownToLine}
                disabled={!canSend || sent.has(r.guid)}
                title={!canSend ? (r.protocol === 'usenet' ? 'Add a download client in Prowlarr to grab usenet results' : 'Add qBittorrent in Settings') : undefined}
                loading={send.isPending && send.variables?.guid === r.guid}
                onClick={() => send.mutate(r)}
              >
                {sent.has(r.guid) ? 'Sent' : 'Grab'}
              </Button>
            </div>
          );
        })}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ Indexers (+ conditional FlareSolverr fix)

interface TestResult {
  id: number;
  isValid: boolean;
  validationFailures?: Array<{ errorMessage: string }>;
}

const CLOUDFLARE = /cloudflare|flaresolverr|ddos-guard/i;

function IndexersTab({ iid }: { iid: string }) {
  const qc = useQueryClient();
  const indexers = useIndexers(iid);
  const status = useQuery({ queryKey: [iid, 'indexerstatus'], queryFn: () => api<IndexerStatus[]>(svc(iid, '/api/v1/indexerstatus')), refetchInterval: 30_000 });
  const apps = useQuery({ queryKey: [iid, 'applications'], queryFn: () => api<Array<{ id: number; name: string; syncLevel: string }>>(svc(iid, '/api/v1/applications')), staleTime: 300_000 });
  const proxies = useQuery({ queryKey: [iid, 'indexerproxy'], queryFn: () => api<Array<{ implementation: string }>>(svc(iid, '/api/v1/indexerproxy')) });
  const [tests, setTests] = useState<Record<number, TestResult>>({});
  const toggle = useMutation({
    mutationFn: (ix: ProwlarrIndexer) => api(svc(iid, `/api/v1/indexer/${ix.id}`), { method: 'PUT', body: { ...ix, enable: !ix.enable } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: [iid, 'indexers'] }),
    onError: (e) => toast.err(errorText(e)),
  });
  const testAll = useMutation({
    mutationFn: () => api<TestResult[]>(svc(iid, '/api/v1/indexer/testall'), { method: 'POST' }),
    onSuccess: (r) => {
      setTests(Object.fromEntries(r.map((t) => [t.id, t])));
      const bad = r.filter((t) => !t.isValid).length;
      if (bad) toast.err(`${bad} indexer(s) failed the test`);
      else toast.ok('All enabled indexers passed');
    },
    onError: (e) => toast.err(errorText(e)),
  });
  const sync = useMutation({
    mutationFn: () => api(svc(iid, '/api/v1/command'), { body: { name: 'ApplicationIndexerSync' } }),
    onSuccess: () => toast.ok('Syncing indexers to your apps'),
    onError: (e) => toast.err(errorText(e)),
  });

  const failing = new Map((status.data ?? []).map((s) => [s.indexerId, s]));
  const cfFailures = Object.values(tests).filter((t) => !t.isValid && t.validationFailures?.some((f) => CLOUDFLARE.test(f.errorMessage)));
  const hasFlareSolverr = (proxies.data ?? []).some((p) => p.implementation === 'FlareSolverr');

  if (indexers.isLoading) return <Skeleton className="h-60 rounded-[var(--radius-card)]" />;
  if (indexers.error) return <p className="card p-4 text-sm text-err">■ {errorText(indexers.error)}</p>;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" icon={FlaskConical} loading={testAll.isPending} onClick={() => testAll.mutate()}>Test all</Button>
        <Button size="sm" icon={RefreshCw} loading={sync.isPending} onClick={() => sync.mutate()}>Sync to apps</Button>
        {apps.data && <span className="text-[12px] text-fg-3">Synced to: {apps.data.map((a) => a.name).join(', ') || 'none'}</span>}
      </div>

      {/* Only shown when indexers actually fail Cloudflare checks — quiet otherwise. */}
      {cfFailures.length > 0 && !hasFlareSolverr && <FlareSolverrFix iid={iid} failingIds={cfFailures.map((t) => t.id)} onDone={() => setTests({})} />}

      <Card className="divide-y divide-line overflow-hidden">
        {(indexers.data ?? []).map((ix) => {
          const st = failing.get(ix.id);
          const t = tests[ix.id];
          const disabledTill = st?.disabledTill && new Date(st.disabledTill).getTime() > Date.now();
          const tone = !ix.enable ? 'muted' : t && !t.isValid ? 'err' : disabledTill ? 'warn' : 'ok';
          const label = !ix.enable ? 'Disabled' : t && !t.isValid ? 'Test failed' : disabledTill ? `Paused until ${new Date(st!.disabledTill!).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` : 'Working';
          return (
            <div key={ix.id} className="px-4 py-3">
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    {ix.name}
                    {ix.privacy === 'private' ? <Lock className="size-3.5 text-fg-3" aria-label="Private" /> : <Globe className="size-3.5 text-fg-3" aria-label="Public" />}
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-fg-3">
                    <StatusBadge tone={tone} label={label} size="sm" />
                    <span>{ix.protocol === 'torrent' ? 'Torrent' : 'Usenet'}</span>
                    {ix.priority !== undefined && <span>· priority {ix.priority}</span>}
                    {st?.mostRecentFailure && <span>· last failure {relative(st.mostRecentFailure)}</span>}
                  </div>
                </div>
                <Toggle checked={ix.enable} onChange={() => toggle.mutate(ix)} label={`Enable ${ix.name}`} />
              </div>
              {t && !t.isValid && (
                <ul className="mt-2 space-y-1">
                  {t.validationFailures?.map((f, i) => <li key={i} className="text-[12.5px] text-err">■ {f.errorMessage}</li>)}
                </ul>
              )}
            </div>
          );
        })}
      </Card>
    </div>
  );
}

function FlareSolverrFix({ iid, failingIds, onDone }: { iid: string; failingIds: number[]; onDone: () => void }) {
  const qc = useQueryClient();
  // Prowlarr and FlareSolverr share the media stack's Docker network, so the container name works.
  const [host, setHost] = useState('http://flaresolverr:8191/');
  const indexers = useIndexers(iid);
  const fix = useMutation({
    mutationFn: async () => {
      const tags = await api<Array<{ id: number; label: string }>>(svc(iid, '/api/v1/tag'));
      const tag = tags.find((t) => t.label === 'flaresolverr') ?? (await api<{ id: number }>(svc(iid, '/api/v1/tag'), { body: { label: 'flaresolverr' } }));
      const schema = await api<Array<{ implementation: string; fields: Array<{ name: string; value?: unknown }> }>>(svc(iid, '/api/v1/indexerproxy/schema'));
      const tpl = schema.find((s) => s.implementation === 'FlareSolverr');
      if (!tpl) throw new Error('This Prowlarr version has no FlareSolverr proxy type');
      await api(svc(iid, '/api/v1/indexerproxy'), {
        body: { ...tpl, name: 'FlareSolverr', tags: [tag.id], fields: tpl.fields.map((f) => (f.name === 'host' ? { ...f, value: host } : f)) },
      });
      for (const ix of (indexers.data ?? []).filter((i) => failingIds.includes(i.id)))
        await api(svc(iid, `/api/v1/indexer/${ix.id}`), { method: 'PUT', body: { ...ix, tags: [...new Set([...(ix.tags ?? []), tag.id])] } });
    },
    onSuccess: () => {
      toast.ok('FlareSolverr added and tagged on the failing indexers. Run Test all again.');
      qc.invalidateQueries({ queryKey: [iid] });
      onDone();
    },
    onError: (e) => toast.err(errorText(e)),
  });
  return (
    <div className="rounded-[var(--radius-card)] border border-warn/40 bg-warn/10 p-4">
      <div className="flex items-start gap-3">
        <ShieldAlert className="mt-0.5 size-5 shrink-0 text-warn" aria-hidden />
        <div className="min-w-0 flex-1">
          <div className="font-semibold">▲ {failingIds.length} indexer(s) blocked by Cloudflare</div>
          <p className="mt-1 text-sm text-fg-2">
            FlareSolverr solves these challenges. You already run it in the media stack; this adds it to Prowlarr as an indexer proxy and tags only the failing indexers.
          </p>
          <Field label="FlareSolverr URL (as Prowlarr sees it)" className="mt-3">
            <Input value={host} onChange={(e) => setHost(e.target.value)} />
          </Field>
          <Button variant="primary" icon={Wand2} className="mt-3" loading={fix.isPending} onClick={() => fix.mutate()}>Add FlareSolverr</Button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Stats

function StatsTab({ iid }: { iid: string }) {
  const stats = useQuery({ queryKey: [iid, 'indexerstats'], queryFn: () => api<{ indexers: IndexerStat[] }>(svc(iid, '/api/v1/indexerstats')) });
  if (stats.isLoading) return <Skeleton className="h-60 rounded-[var(--radius-card)]" />;
  if (stats.error) return <p className="card p-4 text-sm text-err">■ {errorText(stats.error)}</p>;
  const list = [...(stats.data?.indexers ?? [])].sort((a, b) => b.numberOfGrabs - a.numberOfGrabs);
  const maxQ = Math.max(1, ...list.map((s) => s.numberOfQueries));
  return (
    <Card className="divide-y divide-line">
      {list.map((s) => {
        const failRate = s.numberOfQueries ? s.numberOfFailedQueries / s.numberOfQueries : 0;
        return (
          <div key={s.indexerId} className="px-4 py-3">
            <div className="flex items-center justify-between gap-3 text-sm">
              <span className="font-semibold">{s.indexerName}</span>
              <span className="tabular text-[12px] text-fg-2">{Math.round(s.averageResponseTime)} ms avg</span>
            </div>
            <ProgressBar value={s.numberOfQueries / maxQ} state={failRate > 0.2 ? 'warn' : 'done'} className="mt-2" height={5} />
            <div className="mt-1.5 flex flex-wrap gap-x-4 text-[12px] text-fg-2">
              <span><b className="text-fg tabular">{s.numberOfQueries}</b> queries</span>
              <span><b className="text-fg tabular">{s.numberOfGrabs}</b> grabs</span>
              <span className={clsx(failRate > 0.2 && 'text-warn')}>
                {failRate > 0.2 && <Dot tone="warn" className="mr-1" />}
                <b className="tabular">{s.numberOfFailedQueries}</b> failed ({Math.round(failRate * 100)}%)
              </span>
            </div>
          </div>
        );
      })}
    </Card>
  );
}

// ------------------------------------------------------------------ History

function HistoryTab({ iid }: { iid: string }) {
  const indexers = useIndexers(iid);
  const h = useQuery({ queryKey: [iid, 'phistory'], queryFn: () => api<Paged<ProwlarrHistory>>(svc(iid, '/api/v1/history?page=1&pageSize=50&sortKey=date&sortDirection=descending')) });
  if (h.isLoading) return <Skeleton className="h-60 rounded-[var(--radius-card)]" />;
  if (h.error) return <p className="card p-4 text-sm text-err">■ {errorText(h.error)}</p>;
  const name = (id: number) => indexers.data?.find((i) => i.id === id)?.name ?? `#${id}`;
  const LABEL: Record<string, string> = { indexerQuery: 'Search', releaseGrabbed: 'Grab', indexerRss: 'RSS', indexerAuth: 'Login', indexerInfo: 'Info' };
  return (
    <Card className="divide-y divide-line">
      {(h.data?.records ?? []).map((r) => (
        <div key={r.id} className="flex items-center gap-3 px-4 py-2.5">
          <StatusBadge tone={r.successful ? (r.eventType === 'releaseGrabbed' ? 'accent' : 'ok') : 'err'} label={r.successful ? (LABEL[r.eventType] ?? r.eventType) : 'Failed'} size="sm" className="w-[84px] justify-center" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{name(r.indexerId)}</div>
            <div className="truncate text-[12px] text-fg-3">
              {[r.data?.query && `“${r.data.query}”`, r.data?.source, r.data?.queryResults && `${r.data.queryResults} results`].filter(Boolean).join(' · ') || LABEL[r.eventType]}
            </div>
          </div>
          <span className="shrink-0 text-[12px] text-fg-3">{relative(r.date)}</span>
        </div>
      ))}
    </Card>
  );
}
