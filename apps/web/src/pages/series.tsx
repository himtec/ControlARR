import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import {
  Bookmark,
  BookmarkCheck,
  ChevronDown,
  Pencil,
  Radar,
  RefreshCw,
  Search,
  Star,
  Trash2,
  Tv,
  Folder,
  HardDrive,
  Gauge,
} from 'lucide-react';
import type { Episode, InstancePublic, Season, Series } from '@controlarr/shared';
import { api, errorText, svc } from '../lib/api';
import { coverUrl, useInstance } from '../lib/instances';
import { hasFile, isAired, useCommand, useEpisodeMonitor, useEpisodes, useQualityProfiles, useSeries, useUpdateMedia } from '../lib/arr';
import { airLabel, bytes, dateShort, epCode, pad2, runtime } from '../lib/format';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Field, IconButton, Row, Select, Skeleton, Tag, Toggle } from '../components/ui';
import { Dot, StatusBadge } from '../components/status';
import { Backdrop, Poster, Ring } from '../components/media';
import { Confirm, Sheet } from '../components/sheet';
import { InteractiveSearch } from '../components/interactive-search';
import { toast } from '../components/toast';

export function SeriesPage() {
  const { iid = '', id = '0' } = useParams();
  const inst = useInstance(iid);
  const seriesId = Number(id);
  const { data: s, isLoading, error } = useSeries(iid, seriesId);
  const eps = useEpisodes(iid, seriesId);
  const profiles = useQualityProfiles(iid);
  const update = useUpdateMedia(iid, 'sonarr');
  const cmd = useCommand(iid);
  const [search, setSearch] = useState<{ params: string; label: string } | null>(null);
  const [episode, setEpisode] = useState<Episode | null>(null);
  const [edit, setEdit] = useState(false);
  const [del, setDel] = useState(false);

  if (error) return <><TopBar back title="Series" /><Page><p className="card p-4 text-sm text-err">■ {errorText(error)}</p></Page></>;
  if (isLoading || !s || !inst) return <DetailSkeleton />;

  const profile = profiles.data?.find((p) => p.id === s.qualityProfileId)?.name;
  const st = s.statistics;
  const seasons = [...s.seasons].sort((a, b) => b.seasonNumber - a.seasonNumber);

  const setSeasonMonitored = (season: Season, monitored: boolean) =>
    update.mutate({ ...s, seasons: s.seasons.map((x) => (x.seasonNumber === season.seasonNumber ? { ...x, monitored } : x)) });

  return (
    <div className="relative">
      <Backdrop src={coverUrl(inst, s.images, 'fanart')} />
      <TopBar back={`/library/${iid}`} title={<span className="lg:hidden">{s.title}</span>} />
      <Page className="relative">
        <div className="flex gap-4 lg:gap-8">
          <Poster
            src={coverUrl(inst, s.images, 'poster', 500)}
            alt={s.title}
            className="w-[116px] shrink-0 shadow-[var(--shadow)] lg:w-[220px]"
            style={{ viewTransitionName: `poster-${iid}-${s.id}` }}
          />
          <div className="min-w-0 flex-1 pt-1">
            <h1 className="text-2xl leading-tight font-bold tracking-tight lg:text-4xl">{s.title}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-fg-2">
              <span>{s.year}</span>·<span>{s.network}</span>
              {s.runtime ? <>·<span>{runtime(s.runtime)}</span></> : null}
              {s.certification && <Tag>{s.certification}</Tag>}
              {s.ratings?.value ? (
                <span className="inline-flex items-center gap-1">
                  <Star className="size-3.5 fill-current text-warn" aria-hidden /> {s.ratings.value.toFixed(1)}
                </span>
              ) : null}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <StatusBadge tone={s.status === 'continuing' ? 'ok' : s.status === 'upcoming' ? 'info' : 'muted'} label={s.status[0].toUpperCase() + s.status.slice(1)} size="sm" />
              {!s.monitored && <StatusBadge tone="muted" label="Unmonitored" size="sm" />}
              {s.nextAiring && <StatusBadge tone="info" label={`Next: ${airLabel(s.nextAiring)}`} size="sm" />}
            </div>
            <p className="mt-4 hidden max-w-2xl text-sm leading-relaxed text-fg-2 lg:block">{s.overview}</p>
            <ActionBar
              className="mt-5 hidden lg:flex"
              monitored={s.monitored}
              onMonitor={() => update.mutate({ ...s, monitored: !s.monitored })}
              onSearch={() => cmd.mutate({ name: 'SeriesSearch', seriesId: s.id, label: 'Searching all monitored episodes' })}
              onRefresh={() => cmd.mutate({ name: 'RefreshSeries', seriesId: s.id, label: 'Refresh & scan started' })}
              onEdit={() => setEdit(true)}
              onDelete={() => setDel(true)}
            />
          </div>
        </div>
        <ActionBar
          className="mt-5 lg:hidden"
          monitored={s.monitored}
          onMonitor={() => update.mutate({ ...s, monitored: !s.monitored })}
          onSearch={() => cmd.mutate({ name: 'SeriesSearch', seriesId: s.id, label: 'Searching all monitored episodes' })}
          onRefresh={() => cmd.mutate({ name: 'RefreshSeries', seriesId: s.id, label: 'Refresh & scan started' })}
          onEdit={() => setEdit(true)}
          onDelete={() => setDel(true)}
        />
        <p className="mt-4 text-sm leading-relaxed text-fg-2 lg:hidden">{s.overview}</p>

        <div className="mt-5 flex flex-wrap gap-2 text-[12.5px]">
          <Tag><Gauge className="size-3.5" aria-hidden /> {profile ?? '…'}</Tag>
          <Tag><HardDrive className="size-3.5" aria-hidden /> {bytes(st?.sizeOnDisk)}</Tag>
          <Tag><Tv className="size-3.5" aria-hidden /> {st?.episodeFileCount ?? 0}/{st?.episodeCount ?? 0} episodes</Tag>
          <Tag className="max-w-full"><Folder className="size-3.5 shrink-0" aria-hidden /> <span className="truncate font-mono text-[11px]">{s.path}</span></Tag>
          {s.genres?.map((g) => <Tag key={g}>{g}</Tag>)}
        </div>

        <h2 className="mt-8 mb-3 text-[15px] font-semibold">Seasons</h2>
        <div className="space-y-3">
          {seasons.map((season) => (
            <SeasonBlock
              key={season.seasonNumber}
              inst={inst}
              series={s}
              season={season}
              episodes={(eps.data ?? []).filter((e) => e.seasonNumber === season.seasonNumber)}
              loading={eps.isLoading}
              onMonitor={(m) => setSeasonMonitored(season, m)}
              onSearch={() => cmd.mutate({ name: 'SeasonSearch', seriesId: s.id, seasonNumber: season.seasonNumber, label: `Searching season ${season.seasonNumber}` })}
              onInteractive={() => setSearch({ params: `seriesId=${s.id}&seasonNumber=${season.seasonNumber}`, label: `Season ${season.seasonNumber} packs` })}
              onEpisode={setEpisode}
            />
          ))}
        </div>
      </Page>

      <EpisodeSheet
        inst={inst}
        series={s}
        episode={episode}
        onClose={() => setEpisode(null)}
        onInteractive={(e) => {
          setEpisode(null);
          setSearch({ params: `episodeId=${e.id}`, label: `${epCode(e.seasonNumber, e.episodeNumber)} · ${e.title}` });
        }}
      />
      <InteractiveSearch instanceId={iid} params={search?.params ?? null} title={s.title} subtitle={search?.label} onClose={() => setSearch(null)} />
      <EditSeriesSheet open={edit} onClose={() => setEdit(false)} series={s} inst={inst} />
      <DeleteMedia open={del} onClose={() => setDel(false)} inst={inst} kind="series" id={s.id} title={s.title} size={st?.sizeOnDisk} />
    </div>
  );
}

export function ActionBar({
  monitored,
  onMonitor,
  onSearch,
  onRefresh,
  onEdit,
  onDelete,
  onInteractive,
  className,
}: {
  monitored: boolean;
  onMonitor: () => void;
  onSearch: () => void;
  onRefresh: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onInteractive?: () => void;
  className?: string;
}) {
  return (
    <div className={clsx('scrollbar-none -mx-4 flex gap-2 overflow-x-auto px-4 lg:mx-0 lg:flex-wrap lg:px-0', className)}>
      <Button variant={monitored ? 'secondary' : 'primary'} icon={monitored ? BookmarkCheck : Bookmark} onClick={onMonitor} aria-pressed={monitored}>
        {monitored ? 'Monitored' : 'Monitor'}
      </Button>
      <Button icon={Search} onClick={onSearch}>
        Search
      </Button>
      {onInteractive && (
        <Button icon={Radar} onClick={onInteractive}>
          Interactive
        </Button>
      )}
      <IconButton icon={RefreshCw} label="Refresh & scan" onClick={onRefresh} className="border border-line bg-raised" />
      <IconButton icon={Pencil} label="Edit" onClick={onEdit} className="border border-line bg-raised" />
      <IconButton icon={Trash2} label="Delete" tone="danger" onClick={onDelete} className="border border-line bg-raised" />
    </div>
  );
}

function SeasonBlock({
  inst,
  series,
  season,
  episodes,
  loading,
  onMonitor,
  onSearch,
  onInteractive,
  onEpisode,
}: {
  inst: InstancePublic;
  series: Series;
  season: Season;
  episodes: Episode[];
  loading: boolean;
  onMonitor: (m: boolean) => void;
  onSearch: () => void;
  onInteractive: () => void;
  onEpisode: (e: Episode) => void;
}) {
  const st = season.statistics;
  const have = st?.episodeFileCount ?? 0;
  const aired = st?.episodeCount ?? 0;
  const [open, setOpen] = useState(() => season.seasonNumber === Math.max(...series.seasons.map((x) => x.seasonNumber)));
  const monitorEp = useEpisodeMonitor(inst.id, series.id);
  const cmd = useCommand(inst.id);
  const sorted = useMemo(() => [...episodes].sort((a, b) => b.episodeNumber - a.episodeNumber), [episodes]);
  const missing = Math.max(0, aired - have);

  return (
    <Card className={clsx('overflow-hidden', !season.monitored && 'opacity-75')}>
      <div className="flex items-center gap-3 p-3">
        <button className="flex min-w-0 flex-1 items-center gap-3 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
          <Ring value={aired ? have / aired : 0} label={`${have}`} tone={missing && season.monitored ? 'warn' : 'ok'} />
          <div className="min-w-0">
            <div className="font-semibold">{season.seasonNumber === 0 ? 'Specials' : `Season ${season.seasonNumber}`}</div>
            <div className="text-[12px] text-fg-3">
              {have}/{aired} episodes · {bytes(st?.sizeOnDisk)}
              {missing > 0 && season.monitored && <span className="text-err"> · ■ {missing} missing</span>}
            </div>
          </div>
          <ChevronDown className={clsx('ml-auto size-5 text-fg-3 transition', open && 'rotate-180')} aria-hidden />
        </button>
        <Toggle checked={season.monitored} onChange={onMonitor} label={`Monitor season ${season.seasonNumber}`} size="sm" />
      </div>
      {open && (
        <div className="border-t border-line">
          <div className="flex gap-2 px-3 py-2">
            <Button size="sm" icon={Search} onClick={onSearch}>
              Search season
            </Button>
            <Button size="sm" icon={Radar} onClick={onInteractive}>
              Season packs
            </Button>
          </div>
          {loading && <Skeleton className="m-3 h-24" />}
          <div className="divide-y divide-line">
            {sorted.map((e) => {
              const got = hasFile(e);
              const aired = isAired(e);
              const tone = got ? 'ok' : !aired ? 'info' : e.monitored ? 'err' : 'muted';
              const label = got ? (e.episodeFile?.quality.quality.name ?? 'Downloaded') : !aired ? airLabel(e.airDateUtc) : e.monitored ? 'Missing' : 'Unmonitored';
              return (
                <div key={e.id} className={clsx('flex items-center gap-3 px-3 py-2.5', !e.monitored && 'opacity-60')}>
                  <button className="flex min-w-0 flex-1 items-center gap-3 text-left" onClick={() => onEpisode(e)}>
                    <span className="tabular w-7 shrink-0 text-center text-[13px] font-semibold text-fg-3">{pad2(e.episodeNumber)}</span>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium">{e.title}</div>
                      <div className="flex items-center gap-1.5 text-[12px] text-fg-3">
                        <Dot tone={tone} className="size-2" /> {label}
                        {aired && <span>· {dateShort(e.airDateUtc)}</span>}
                      </div>
                    </div>
                  </button>
                  {!got && aired && (
                    <IconButton icon={Search} label={`Search ${epCode(e.seasonNumber, e.episodeNumber)}`} onClick={() => cmd.mutate({ name: 'EpisodeSearch', episodeIds: [e.id], label: `Searching ${epCode(e.seasonNumber, e.episodeNumber)}` })} />
                  )}
                  <Toggle size="sm" checked={e.monitored} label={`Monitor ${epCode(e.seasonNumber, e.episodeNumber)}`} onChange={(m) => monitorEp.mutate({ episodeIds: [e.id], monitored: m })} />
                </div>
              );
            })}
          </div>
        </div>
      )}
    </Card>
  );
}

function EpisodeSheet({ inst, series, episode, onClose, onInteractive }: { inst: InstancePublic; series: Series; episode: Episode | null; onClose: () => void; onInteractive: (e: Episode) => void }) {
  const cmd = useCommand(inst.id);
  const monitor = useEpisodeMonitor(inst.id, series.id);
  if (!episode) return null;
  const f = episode.episodeFile;
  return (
    <Sheet open onClose={onClose} title={episode.title} subtitle={`${series.title} · ${epCode(episode.seasonNumber, episode.episodeNumber)} · ${airLabel(episode.airDateUtc)}`}>
      <p className="text-sm leading-relaxed text-fg-2">{episode.overview || 'No overview.'}</p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="primary" icon={Search} onClick={() => cmd.mutate({ name: 'EpisodeSearch', episodeIds: [episode.id], label: 'Automatic search started' })}>
          Automatic search
        </Button>
        <Button icon={Radar} onClick={() => onInteractive(episode)}>
          Interactive search
        </Button>
        <Button icon={episode.monitored ? BookmarkCheck : Bookmark} onClick={() => { monitor.mutate({ episodeIds: [episode.id], monitored: !episode.monitored }); onClose(); }}>
          {episode.monitored ? 'Unmonitor' : 'Monitor'}
        </Button>
      </div>
      <h3 className="mt-6 mb-1 text-[13px] font-semibold text-fg-2">File</h3>
      {f ? (
        <div className="divide-y divide-line">
          <Row label="Quality">{f.quality.quality.name}</Row>
          <Row label="Size">{bytes(f.size)}</Row>
          <Row label="Video">{[f.mediaInfo?.videoCodec, f.mediaInfo?.resolution, f.mediaInfo?.videoDynamicRangeType].filter(Boolean).join(' · ') || '—'}</Row>
          <Row label="Audio">{[f.mediaInfo?.audioCodec, f.mediaInfo?.audioChannels, f.mediaInfo?.audioLanguages].filter(Boolean).join(' · ') || '—'}</Row>
          <Row label="Subtitles">{f.mediaInfo?.subtitles || '—'}</Row>
          <Row label="Path"><span className="font-mono text-[11px]">{f.relativePath}</span></Row>
        </div>
      ) : (
        <p className="text-sm text-fg-3">◌ No file yet.</p>
      )}
    </Sheet>
  );
}

function EditSeriesSheet({ open, onClose, series, inst }: { open: boolean; onClose: () => void; series: Series; inst: InstancePublic }) {
  const profiles = useQualityProfiles(inst.id);
  const update = useUpdateMedia(inst.id, 'sonarr');
  const [qp, setQp] = useState(series.qualityProfileId);
  const [type, setType] = useState(series.seriesType ?? 'standard');
  const [folder, setFolder] = useState(series.seasonFolder ?? true);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={`Edit ${series.title}`}
      size="sm"
      footer={
        <Button
          variant="primary"
          className="w-full"
          loading={update.isPending}
          onClick={() =>
            update.mutate({ ...series, qualityProfileId: qp, seriesType: type as Series['seriesType'], seasonFolder: folder }, { onSuccess: () => { toast.ok('Saved'); onClose(); } })
          }
        >
          Save
        </Button>
      }
    >
      <div className="space-y-4">
        <Field label="Quality profile">
          <Select value={qp} onChange={(e) => setQp(Number(e.target.value))}>
            {profiles.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Field label="Series type">
          <Select value={type} onChange={(e) => setType(e.target.value as 'standard')}>
            <option value="standard">Standard</option>
            <option value="daily">Daily</option>
            <option value="anime">Anime</option>
          </Select>
        </Field>
        <label className="flex items-center justify-between text-sm">
          <span className="font-medium">Season folders</span>
          <Toggle checked={folder} onChange={setFolder} label="Season folders" />
        </label>
      </div>
    </Sheet>
  );
}

export function DeleteMedia({ open, onClose, inst, kind, id, title, size }: { open: boolean; onClose: () => void; inst: InstancePublic; kind: 'series' | 'movie' | 'artist'; id: number; title: string; size?: number }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [files, setFiles] = useState(false);
  const del = useMutation({
    mutationFn: () => api(svc(inst.id, `${kind === 'artist' ? '/api/v1' : '/api/v3'}/${kind}/${id}?deleteFiles=${files}&addImportExclusion=false`), { method: 'DELETE' }),
    onSuccess: () => {
      toast.ok(`${title} deleted${files ? ' with files' : ''}`);
      qc.invalidateQueries({ queryKey: [inst.id, kind === 'series' ? 'series' : kind === 'artist' ? 'artists' : 'movies'] });
      nav(`/library/${inst.id}`, { replace: true });
    },
    onError: (e) => toast.err(errorText(e)),
  });
  return (
    <Confirm open={open} onClose={onClose} onConfirm={() => del.mutate()} loading={del.isPending} title={`Delete ${title}?`} confirmLabel={files ? 'Delete with files' : 'Delete'} danger>
      <p>Removes it from {inst.name}.</p>
      <label className="mt-4 flex items-center justify-between gap-4 rounded-xl border border-line bg-raised p-3">
        <span>
          <span className="block font-medium text-fg">Also delete files</span>
          <span className="text-[12px]">{bytes(size)} on disk. This cannot be undone.</span>
        </span>
        <Toggle checked={files} onChange={setFiles} label="Delete files" />
      </label>
    </Confirm>
  );
}

export function DetailSkeleton() {
  return (
    <>
      <TopBar back title="" />
      <Page>
        <div className="flex gap-4">
          <Skeleton className="aspect-[2/3] w-[116px] rounded-[var(--radius-poster)] lg:w-[220px]" />
          <div className="flex-1 space-y-3 pt-2">
            <Skeleton className="h-7 w-2/3" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-6 w-1/3" />
          </div>
        </div>
        <Skeleton className="mt-6 h-10 w-full" />
        <Skeleton className="mt-6 h-32 w-full" />
      </Page>
    </>
  );
}
