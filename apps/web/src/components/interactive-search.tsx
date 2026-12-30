import { useMemo, useState } from 'react';
import clsx from 'clsx';
import { ArrowDownToLine, ChevronDown, Globe, Magnet, Newspaper, Radar, Users } from 'lucide-react';
import { rejectionText, type Release } from '@controlarr/shared';
import { useGrab, useReleases, type ArrKind } from '../lib/arr';
import { bytes } from '../lib/format';
import { errorText } from '../lib/api';
import { Sheet, Confirm } from './sheet';
import { Button, Chip, Select, Skeleton, Tag } from './ui';
import { StatusBadge } from './status';

type SortKey = 'score' | 'seeders' | 'size' | 'age' | 'quality';

function age(r: Release): string {
  const h = r.ageHours ?? (r.age ?? 0) * 24;
  if (h < 1) return `${Math.round(h * 60)}m`;
  if (h < 48) return `${Math.round(h)}h`;
  const d = Math.round(h / 24);
  return d > 365 ? `${(d / 365).toFixed(1)}y` : `${d}d`;
}

/** Plain-language rewrites of common Sonarr/Radarr rejection reasons. */
function friendly(reason: string): string {
  const r = reason.trim();
  if (/not wanted in profile/i.test(r)) return `${r} — your quality profile excludes this quality.`;
  if (/larger than maximum|larger than the maximum/i.test(r)) return `${r} — over your size limit for this quality.`;
  if (/smaller than minimum/i.test(r)) return `${r} — likely a sample or low quality.`;
  if (/seeders/i.test(r)) return `${r} — may download slowly or never finish.`;
  if (/existing file.*(meets|same)|already meets cutoff/i.test(r)) return `${r} — you already have this quality.`;
  if (/blocklist/i.test(r)) return `${r} — previously failed or blocked.`;
  if (/custom format score/i.test(r)) return `${r} — below your minimum custom format score.`;
  return r;
}

export function InteractiveSearch({
  instanceId,
  params,
  title,
  subtitle,
  onClose,
  kind = 'sonarr',
}: {
  kind?: ArrKind;
  instanceId: string;
  /** e.g. "episodeId=12", "seriesId=3&seasonNumber=2", "movieId=7" */
  params: string | null;
  title: string;
  subtitle?: string;
  onClose: () => void;
}) {
  const { data, isLoading, error, refetch, isFetching } = useReleases(instanceId, params, kind);
  const grab = useGrab(instanceId, kind);
  const [sort, setSort] = useState<SortKey>('score');
  const [hideRejected, setHideRejected] = useState(false);
  const [proto, setProto] = useState<'all' | 'torrent' | 'usenet'>('all');
  const [open, setOpen] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Release | null>(null);
  const [grabbed, setGrabbed] = useState<Set<string>>(new Set());

  const list = useMemo(() => {
    let l = [...(data ?? [])];
    if (hideRejected) l = l.filter((r) => !r.rejected);
    if (proto !== 'all') l = l.filter((r) => r.protocol === proto);
    const cmp: Record<SortKey, (a: Release, b: Release) => number> = {
      score: (a, b) => Number(Boolean(a.rejected)) - Number(Boolean(b.rejected)) || (b.customFormatScore ?? 0) - (a.customFormatScore ?? 0) || (b.quality.quality.resolution ?? 0) - (a.quality.quality.resolution ?? 0),
      seeders: (a, b) => (b.seeders ?? -1) - (a.seeders ?? -1),
      size: (a, b) => b.size - a.size,
      age: (a, b) => (a.ageHours ?? (a.age ?? 0) * 24) - (b.ageHours ?? (b.age ?? 0) * 24),
      quality: (a, b) => (b.quality.quality.resolution ?? 0) - (a.quality.quality.resolution ?? 0),
    };
    return l.sort(cmp[sort]);
  }, [data, sort, hideRejected, proto]);

  const doGrab = (r: Release) =>
    grab.mutate(r, {
      onSuccess: () => {
        setGrabbed((s) => new Set(s).add(r.guid));
        setConfirm(null);
      },
    });

  const counts = { total: data?.length ?? 0, rejected: data?.filter((r) => r.rejected).length ?? 0 };

  return (
    <Sheet open={Boolean(params)} onClose={onClose} size="lg" title={<span className="inline-flex items-center gap-2"><Radar className="size-5 text-accent" /> Interactive search</span>} subtitle={`${title}${subtitle ? ` · ${subtitle}` : ''}`}>
      <div className="sticky top-0 z-10 -mx-5 mb-3 space-y-2 bg-surface px-5 pb-3">
        <div className="flex gap-2">
          <Select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="Sort releases" className="max-w-[180px]">
            <option value="score">Best match</option>
            <option value="quality">Quality</option>
            <option value="seeders">Seeders</option>
            <option value="size">Size</option>
            <option value="age">Newest</option>
          </Select>
          <Button size="md" variant="ghost" onClick={() => refetch()} loading={isFetching && !isLoading}>
            Search again
          </Button>
        </div>
        <div className="scrollbar-none flex gap-2 overflow-x-auto">
          <Chip active={proto === 'all'} onClick={() => setProto('all')} count={counts.total}>All</Chip>
          <Chip active={proto === 'torrent'} onClick={() => setProto('torrent')} icon={Magnet}>Torrent</Chip>
          <Chip active={proto === 'usenet'} onClick={() => setProto('usenet')} icon={Newspaper}>Usenet</Chip>
          <Chip active={hideRejected} onClick={() => setHideRejected(!hideRejected)} count={counts.rejected}>Hide rejected</Chip>
        </div>
      </div>

      {isLoading && (
        <div className="space-y-3">
          <p className="flex items-center gap-2 text-sm text-fg-2">
            <Radar className="size-4 animate-spin text-accent" /> Searching all indexers… this can take up to a minute.
          </p>
          {Array.from({ length: 5 }, (_, i) => (
            <Skeleton key={i} className="h-[76px] rounded-2xl" />
          ))}
        </div>
      )}
      {error && <p className="rounded-xl border border-err/30 bg-err/10 p-3 text-sm text-err">■ {errorText(error)}</p>}
      {!isLoading && !error && !list.length && <p className="py-10 text-center text-sm text-fg-2">No releases found.</p>}

      <div className="space-y-2">
        {list.map((r) => {
          const expanded = open === r.guid;
          const reasons = (r.rejections ?? []).map(rejectionText);
          const done = grabbed.has(r.guid);
          return (
            <div key={r.guid} className={clsx('rounded-2xl border p-3 transition', r.rejected ? 'border-line bg-raised/40' : 'border-line bg-raised', expanded && 'border-line-strong')}>
              <div className="flex items-start gap-3">
                <button className="min-w-0 flex-1 text-left" onClick={() => setOpen(expanded ? null : r.guid)} aria-expanded={expanded}>
                  <div className={clsx('font-mono text-[12px] leading-snug break-all', r.rejected ? 'text-fg-2' : 'text-fg')}>{r.title}</div>
                  <div className="mt-2 flex flex-wrap items-center gap-1.5">
                    <Tag className="bg-accent/15 text-fg">{r.quality.quality.name}</Tag>
                    <Tag mono>{bytes(r.size)}</Tag>
                    <Tag mono>{age(r)}</Tag>
                    <Tag>
                      {r.protocol === 'torrent' ? <Magnet className="size-3" aria-hidden /> : <Newspaper className="size-3" aria-hidden />}
                      {r.indexer}
                    </Tag>
                    {r.protocol === 'torrent' && (
                      <Tag mono className={clsx((r.seeders ?? 0) < 3 && 'text-warn')}>
                        <Users className="size-3" aria-hidden /> {r.seeders ?? 0}/{r.leechers ?? 0}
                      </Tag>
                    )}
                    {r.customFormatScore ? <Tag mono>CF {r.customFormatScore > 0 ? '+' : ''}{r.customFormatScore}</Tag> : null}
                    {r.languages?.[0] && (
                      <Tag>
                        <Globe className="size-3" aria-hidden /> {r.languages.map((l) => l.name).join(', ')}
                      </Tag>
                    )}
                    {r.rejected ? <StatusBadge tone="err" label={`Rejected (${reasons.length})`} size="sm" /> : <StatusBadge tone="ok" label="Accepted" size="sm" />}
                    {reasons.length > 0 && <ChevronDown className={clsx('size-4 text-fg-3 transition', expanded && 'rotate-180')} aria-hidden />}
                  </div>
                </button>
                <Button
                  size="sm"
                  variant={done ? 'secondary' : r.rejected ? 'secondary' : 'primary'}
                  icon={ArrowDownToLine}
                  disabled={done}
                  loading={grab.isPending && grab.variables?.guid === r.guid}
                  onClick={() => (r.rejected ? setConfirm(r) : doGrab(r))}
                  aria-label={`Grab ${r.title}`}
                >
                  {done ? 'Sent' : 'Grab'}
                </Button>
              </div>
              {expanded && reasons.length > 0 && (
                <ul className="mt-3 space-y-1.5 border-t border-line pt-3">
                  {reasons.map((x, i) => (
                    <li key={i} className="flex gap-2 text-[12.5px] leading-snug text-fg-2">
                      <span className="text-err" aria-hidden>■</span>
                      {friendly(x)}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          );
        })}
      </div>

      <Confirm open={Boolean(confirm)} onClose={() => setConfirm(null)} onConfirm={() => confirm && doGrab(confirm)} loading={grab.isPending} title="Grab a rejected release?" confirmLabel="Grab anyway">
        <ul className="mb-3 space-y-1">
          {(confirm?.rejections ?? []).map((x, i) => (
            <li key={i}>■ {friendly(rejectionText(x))}</li>
          ))}
        </ul>
        Sonarr/Radarr will download it anyway, and may replace it later if a better release appears.
      </Confirm>
    </Sheet>
  );
}
