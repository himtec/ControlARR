/** Jackett as an alternative search engine on the Indexers page (results go to the first qBittorrent). */
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useMutation, useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { ArrowDownToLine, Globe, Lock, Magnet, Radar, Search, Users } from 'lucide-react';
import type { JackettIndexer, JackettResult, JackettSearch } from '@controlarr/shared';
import { api, errorText } from '../lib/api';
import { useInstancesOf } from '../lib/instances';
import { addTorrents } from '../lib/qbit';
import { bytes } from '../lib/format';
import { Button, Card, Chip, Empty, Input, Select, Skeleton, Tag } from '../components/ui';
import { StatusBadge } from '../components/status';
import { toast } from '../components/toast';

export type JackettTab = 'search' | 'indexers';

const CATS: Array<[string, string]> = [
  ['', 'All'],
  ['2000', 'Movies'],
  ['5000', 'TV'],
  ['3000', 'Music'],
  ['7000', 'Books'],
  ['8000', 'Other'],
];

const useJackettIndexers = (iid: string) =>
  useQuery({ queryKey: ['infra', 'jackett', iid, 'indexers'], queryFn: () => api<JackettIndexer[]>(`/api/infra/jackett/${iid}/indexers`), staleTime: 300_000 });

function age(r: JackettResult) {
  if (!r.publishDate) return '—';
  const h = (Date.now() - new Date(r.publishDate).getTime()) / 3600_000;
  if (!Number.isFinite(h)) return '—';
  if (h < 48) return `${Math.max(0, Math.round(h))}h`;
  const d = Math.round(h / 24);
  return d > 365 ? `${(d / 365).toFixed(1)}y` : `${d}d`;
}

export function JackettSearchTab({ iid }: { iid: string }) {
  const [params, setParams] = useSearchParams();
  const [term, setTerm] = useState(params.get('q') ?? '');
  const q = params.get('q') ?? '';
  const cat = params.get('cat') ?? '';
  const [tracker, setTracker] = useState('');
  const [sort, setSort] = useState<'seeders' | 'age' | 'size'>('seeders');
  const qbits = useInstancesOf('qbittorrent').list;
  const indexers = useJackettIndexers(iid);
  const results = useQuery({
    queryKey: ['infra', 'jackett', iid, 'search', q, cat, tracker],
    queryFn: ({ signal }) =>
      api<JackettSearch>(`/api/infra/jackett/${iid}/search?q=${encodeURIComponent(q)}${cat ? `&cat=${cat}` : ''}${tracker ? `&tracker=${encodeURIComponent(tracker)}` : ''}`, { signal }),
    enabled: q.length >= 2,
    staleTime: 120_000,
    retry: false,
    meta: { persist: false },
  });
  const [sent, setSent] = useState<Set<string>>(new Set());
  const send = useMutation({
    mutationFn: async (r: JackettResult) => {
      const qbit = qbits[0];
      if (!qbit) throw new Error('Add qBittorrent in Settings first');
      // Magnets carry no ControlARR secret: send them straight to qBittorrent. Download links hold
      // Jackett's API key, so the gateway fetches those itself.
      if (r.magnetUri) return addTorrents(qbit.id, { urls: r.magnetUri });
      return api(`/api/infra/jackett/${iid}/grab`, { body: { ref: r.ref, qbitId: qbit.id } });
    },
    onSuccess: (_d, r) => {
      setSent((s) => new Set(s).add(r.ref));
      toast.ok(`Sent to ${qbits[0]?.name ?? 'qBittorrent'}`);
    },
    onError: (e) => toast.err(errorText(e)),
  });
  const list = useMemo(() => {
    const l = [...(results.data?.results ?? [])];
    const cmp = {
      seeders: (a: JackettResult, b: JackettResult) => (b.seeders ?? -1) - (a.seeders ?? -1),
      age: (a: JackettResult, b: JackettResult) => new Date(b.publishDate ?? 0).getTime() - new Date(a.publishDate ?? 0).getTime(),
      size: (a: JackettResult, b: JackettResult) => b.size - a.size,
    }[sort];
    return l.sort(cmp);
  }, [results.data, sort]);
  const failed = results.data?.indexers.filter((i) => i.error) ?? [];
  const submit = () =>
    setParams((p) => {
      const n = new URLSearchParams(p);
      n.set('q', term.trim());
      return n;
    });

  return (
    <>
      <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="mb-3 flex gap-2">
        <Input data-search icon={Search} value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Search with Jackett…" className="min-w-0 flex-1" aria-label="Search with Jackett" />
        <Button variant="primary" type="submit" disabled={term.trim().length < 2}>Search</Button>
      </form>
      <div className="scrollbar-none -mx-4 mb-4 flex gap-2 overflow-x-auto px-4">
        {CATS.map(([v, l]) => (
          <Chip key={v} active={cat === v} onClick={() => setParams((p) => { const n = new URLSearchParams(p); if (v) n.set('cat', v); else n.delete('cat'); return n; })}>{l}</Chip>
        ))}
        <span className="mx-1 w-px shrink-0 bg-line" />
        <Select value={tracker} onChange={(e) => setTracker(e.target.value)} className="h-8 w-auto max-w-[180px] rounded-full text-[13px]" aria-label="Indexer">
          <option value="">All indexers</option>
          {(indexers.data ?? []).map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
        </Select>
        <Select value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className="h-8 w-auto rounded-full text-[13px]" aria-label="Sort">
          <option value="seeders">Seeders</option>
          <option value="age">Newest</option>
          <option value="size">Size</option>
        </Select>
      </div>
      {q.length < 2 && <Empty icon={Radar} title="Search every Jackett indexer at once">Torrents go straight to {qbits[0]?.name ?? 'qBittorrent'}. Use this for things Sonarr/Radarr don&apos;t manage.</Empty>}
      {results.isFetching && !results.data && (
        <div className="space-y-2">
          <p className="flex items-center gap-2 text-sm text-fg-2"><Radar className="size-4 animate-spin text-accent" /> Searching all Jackett indexers…</p>
          {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-20 rounded-2xl" />)}
        </div>
      )}
      {results.error && <p className="card p-4 text-sm text-err">■ {errorText(results.error)}</p>}
      {failed.length > 0 && (
        <p className="mb-3 text-[12.5px] text-warn">
          ▲ {failed.length} indexer{failed.length > 1 ? 's' : ''} failed: {failed.map((f) => `${f.name}${f.error ? ` (${f.error})` : ''}`).join(', ')}
        </p>
      )}
      {results.data && !list.length && <Empty icon={Search} title="No results" />}
      <div className="space-y-2">
        {list.map((r) => {
          const leech = r.peers !== undefined && r.seeders !== undefined ? Math.max(0, r.peers - r.seeders) : undefined;
          return (
            <div key={r.ref} className="card flex items-start gap-3 p-3">
              <div className="min-w-0 flex-1">
                <div className="font-mono text-[12px] leading-snug break-all">{r.title}</div>
                <div className="mt-2 flex flex-wrap items-center gap-1.5">
                  <Tag mono>{bytes(r.size)}</Tag>
                  <Tag mono>{age(r)}</Tag>
                  <Tag className="max-w-full truncate">{r.magnetUri ? <Magnet className="size-3" /> : <ArrowDownToLine className="size-3" />}{r.tracker}</Tag>
                  {r.seeders !== undefined && <Tag mono className={clsx(r.seeders < 3 && 'text-warn')}><Users className="size-3" />{r.seeders}/{leech ?? '?'}</Tag>}
                  {r.grabs !== undefined && <Tag mono>{r.grabs} grabs</Tag>}
                  {r.category && <Tag className="max-w-full truncate">{r.category}</Tag>}
                  {r.infoUrl && <a href={r.infoUrl} target="_blank" rel="noreferrer" className="text-[12px] text-accent">Info</a>}
                </div>
              </div>
              <Button
                size="sm"
                variant={sent.has(r.ref) ? 'secondary' : 'primary'}
                icon={ArrowDownToLine}
                disabled={!qbits.length || sent.has(r.ref)}
                title={!qbits.length ? 'Add qBittorrent in Settings' : undefined}
                loading={send.isPending && send.variables?.ref === r.ref}
                onClick={() => send.mutate(r)}
              >
                {sent.has(r.ref) ? 'Sent' : 'Grab'}
              </Button>
            </div>
          );
        })}
      </div>
    </>
  );
}

export function JackettIndexersTab({ iid }: { iid: string }) {
  const q = useJackettIndexers(iid);
  if (q.isLoading) return <Skeleton className="h-60 rounded-[var(--radius-card)]" />;
  if (q.error) return <p className="card p-4 text-sm text-err">■ {errorText(q.error)}</p>;
  const list = q.data ?? [];
  return (
    <>
      <Card className="divide-y divide-line overflow-hidden">
        {list.map((ix) => (
          <div key={ix.id} className="px-4 py-3">
            <div className="flex min-w-0 items-center gap-2 text-sm font-semibold">
              <span className="truncate">{ix.name}</span>
              {ix.privacy === 'public' ? <Globe className="size-3.5 shrink-0 text-fg-3" aria-label="Public" /> : <Lock className="size-3.5 shrink-0 text-fg-3" aria-label={ix.privacy ?? 'Private'} />}
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[12px] text-fg-3">
              <StatusBadge tone={ix.lastError ? 'warn' : 'ok'} label={ix.lastError ? 'Last search failed' : 'Configured'} size="sm" />
              {ix.privacy && <span>{ix.privacy}</span>}
              {ix.language && <span>· {ix.language}</span>}
            </div>
            {ix.lastError && <p className="mt-1.5 text-[12.5px] break-words text-fg-2">▲ {ix.lastError}</p>}
          </div>
        ))}
        {!list.length && <p className="p-4 text-sm text-fg-2">No indexers configured in Jackett yet.</p>}
      </Card>
      <p className="mt-3 text-[12px] text-fg-3">Add, remove and test indexers in the Jackett dashboard.</p>
    </>
  );
}
