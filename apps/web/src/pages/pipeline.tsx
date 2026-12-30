import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import {
  Captions,
  CircleCheck,
  CircleDashed,
  Download,
  Eye,
  Inbox,
  Minus,
  MonitorPlay,
  OctagonX,
  PackageCheck,
  Search,
  Workflow,
  type LucideIcon,
} from 'lucide-react';
import { PIPELINE_STAGE_LABELS, type PipelineItem, type PipelineResponse, type PipelineStage, type PipelineStageId, type PipelineStageState } from '@controlarr/shared';
import { api, errorText } from '../lib/api';
import { coverUrl, useInstances } from '../lib/instances';
import { relative } from '../lib/format';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Chip, Empty, Skeleton } from '../components/ui';
import { StatusBadge, type Tone } from '../components/status';
import { Poster } from '../components/media';
import { Sheet } from '../components/sheet';

export function usePipeline(limit = 30) {
  return useQuery({ queryKey: ['pipeline', limit], queryFn: () => api<PipelineResponse>(`/api/pipeline?limit=${limit}`), refetchInterval: 15_000 });
}

const STAGE_ICON: Record<PipelineStageId, LucideIcon> = {
  requested: Inbox,
  grabbed: Search,
  downloading: Download,
  imported: PackageCheck,
  subtitles: Captions,
  available: MonitorPlay,
  watched: Eye,
};

/** Short labels for the compact stepper (full labels are in the detail sheet). */
const SHORT: Record<PipelineStageId, string> = {
  requested: 'Request',
  grabbed: 'Grab',
  downloading: 'Download',
  imported: 'Import',
  subtitles: 'Subs',
  available: 'Ready',
  watched: 'Watch',
};

/** Every state has its own icon AND shape AND word, never colour alone (red-green safe). */
const STATE: Record<PipelineStageState, { word: string; icon?: LucideIcon; cls: string }> = {
  done: { word: 'Done', icon: CircleCheck, cls: 'rounded-full text-ok bg-ok/12 border-ok/40' },
  active: { word: 'Now', cls: 'rounded-full text-accent bg-accent/15 border-accent border-2' },
  waiting: { word: 'Waiting', icon: CircleDashed, cls: 'rounded-full text-fg-3 border-dashed border-line-strong' },
  failed: { word: 'Failed', icon: OctagonX, cls: 'rounded-[4px] text-err bg-err/12 border-err/45' },
  skipped: { word: 'Skipped', icon: Minus, cls: 'rounded-full text-fg-3 border-line' },
};

const STATUS: Record<PipelineItem['status'], { tone: Tone; label: string; icon?: LucideIcon }> = {
  in_progress: { tone: 'accent', label: 'In progress', icon: Download },
  done: { tone: 'ok', label: 'Done' },
  failed: { tone: 'err', label: 'Failed' },
};

type Filter = 'all' | PipelineItem['status'];

function StageIcon({ s, size = 'sm' }: { s: PipelineStage; size?: 'sm' | 'md' }) {
  const st = STATE[s.state];
  const Icon = st.icon ?? STAGE_ICON[s.stage];
  return (
    <span className={clsx('relative z-10 grid shrink-0 place-items-center border bg-surface', st.cls, size === 'sm' ? 'size-7' : 'size-9')}>
      <Icon className={clsx(size === 'sm' ? 'size-3.5' : 'size-4', s.state === 'active' && 'animate-pulse')} aria-hidden />
    </span>
  );
}

/** The most useful single line: the failure, else what is happening now, else the latest step. */
function headline(item: PipelineItem): PipelineStage | undefined {
  const real = item.stages.filter((s) => s.state !== 'skipped');
  return real.find((s) => s.state === 'failed') ?? [...real].reverse().find((s) => s.state === 'active') ?? [...real].reverse().find((s) => s.state === 'done');
}

export function Stepper({ stages }: { stages: PipelineStage[] }) {
  return (
    <ol className="grid" style={{ gridTemplateColumns: `repeat(${stages.length}, minmax(0, 1fr))` }}>
      {stages.map((s, i) => (
        <li key={s.stage} className="relative flex min-w-0 flex-col items-center" aria-label={`${PIPELINE_STAGE_LABELS[s.stage]}: ${STATE[s.state].word}${s.detail ? `, ${s.detail}` : ''}`}>
          {i < stages.length - 1 && (
            // Connector: solid once this step is done, dashed otherwise (shape, not colour).
            <span aria-hidden className={clsx('absolute top-[13px] left-1/2 w-full border-t-2', s.state === 'done' ? 'border-ok/50' : 'border-dashed border-line-strong')} />
          )}
          <StageIcon s={s} />
          <span className={clsx('mt-1 w-full truncate text-center text-[10.5px] leading-tight', s.state === 'skipped' ? 'text-fg-3' : 'text-fg-2', s.state === 'failed' && 'font-semibold text-err')}>
            {SHORT[s.stage]}
          </span>
          <span className="sr-only">{STATE[s.state].word}</span>
        </li>
      ))}
    </ol>
  );
}

function Legend() {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1.5 text-[11.5px] text-fg-3">
      {(['done', 'active', 'waiting', 'failed', 'skipped'] as PipelineStageState[]).map((k) => (
        <span key={k} className="inline-flex items-center gap-1.5">
          <StageIcon s={{ stage: 'downloading', state: k }} />
          {STATE[k].word}
        </span>
      ))}
    </div>
  );
}

function mediaLink(item: PipelineItem): string {
  const kind = item.app === 'sonarr' ? 'series' : item.app === 'radarr' ? 'movie' : 'artist';
  return `/library/${item.instanceId}/${kind}/${item.mediaId}`;
}

function PipelineCard({ item, onOpen }: { item: PipelineItem; onOpen: () => void }) {
  const { data: instances } = useInstances();
  const inst = instances?.find((i) => i.id === item.instanceId);
  const st = STATUS[item.status];
  const head = headline(item);
  return (
    <Card className="min-w-0 p-3">
      <button className="press block w-full min-w-0 text-left" onClick={onOpen} aria-label={`${item.title}: ${st.label}. Show details`}>
        <div className="flex min-w-0 items-start gap-3">
          <Poster src={coverUrl(inst, item.images, 'poster', 250)} alt={item.title} className="w-11 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="truncate text-[14.5px] font-semibold">{item.title}</div>
                {item.subtitle && <div className="truncate text-[12.5px] text-fg-2">{item.subtitle}</div>}
              </div>
              <StatusBadge tone={st.tone} label={st.label} icon={st.icon} size="sm" className="shrink-0" />
            </div>
            {head && (
              <div className={clsx('mt-1 truncate text-[12px]', head.state === 'failed' ? 'text-err' : 'text-fg-3')}>
                {head.state === 'failed' ? `■ ${SHORT[head.stage]} failed` : PIPELINE_STAGE_LABELS[head.stage]}
                {head.detail ? ` · ${head.detail}` : ''}
                {head.at ? ` · ${relative(head.at)}` : ''}
              </div>
            )}
          </div>
        </div>
        <div className="mt-3">
          <Stepper stages={item.stages} />
        </div>
      </button>
    </Card>
  );
}

function DetailSheet({ item, onClose }: { item: PipelineItem | null; onClose: () => void }) {
  return (
    <Sheet open={Boolean(item)} onClose={onClose} title={item?.title} subtitle={item?.subtitle} size="sm">
      {item && (
        <div className="space-y-4">
          <ol className="space-y-3">
            {item.stages.map((s) => (
              <li key={s.stage} className="flex min-w-0 items-start gap-3">
                <StageIcon s={s} size="md" />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-[14px] font-semibold">{PIPELINE_STAGE_LABELS[s.stage]}</span>
                    <span className={clsx('text-[12px] font-medium', s.state === 'failed' ? 'text-err' : s.state === 'done' ? 'text-ok' : 'text-fg-3')}>{STATE[s.state].word}</span>
                    {s.at && <span className="text-[12px] text-fg-3">{relative(s.at)}</span>}
                  </div>
                  {s.detail && <p className="text-[13px] break-words text-fg-2">{s.detail}</p>}
                </div>
              </li>
            ))}
          </ol>
          {item.mediaId > 0 && (
            <Link to={mediaLink(item)} onClick={onClose}>
              <Button className="w-full">Open in library</Button>
            </Link>
          )}
        </div>
      )}
    </Sheet>
  );
}

export function PipelinePage() {
  const { data, isLoading, error } = usePipeline(40);
  const [filter, setFilter] = useState<Filter>('all');
  const [open, setOpen] = useState<PipelineItem | null>(null);
  const items = useMemo(() => (data?.items ?? []).filter((i) => filter === 'all' || i.status === filter), [data, filter]);
  const count = (f: PipelineItem['status']) => (data?.items ?? []).filter((i) => i.status === f).length;
  const missing = data
    ? [!data.sources.requests && 'a request app (Overseerr/Jellyseerr)', !data.sources.subtitles && 'Bazarr', !data.sources.mediaServers && 'Plex/Jellyfin'].filter(Boolean)
    : [];

  return (
    <>
      <TopBar back="/more" title="Pipeline" />
      <Page className="space-y-4">
        <p className="text-[13px] text-fg-2">Each recent download, from request to your media server. Tap one for details.</p>
        <Legend />
        <div className="scrollbar-none -mx-4 flex gap-2 overflow-x-auto px-4">
          <Chip active={filter === 'all'} onClick={() => setFilter('all')} count={data?.items.length}>All</Chip>
          <Chip active={filter === 'in_progress'} onClick={() => setFilter('in_progress')} count={count('in_progress')} icon={Download}>In progress</Chip>
          <Chip active={filter === 'done'} onClick={() => setFilter('done')} count={count('done')} icon={CircleCheck}>Done</Chip>
          <Chip active={filter === 'failed'} onClick={() => setFilter('failed')} count={count('failed')} icon={OctagonX}>Failed</Chip>
        </div>
        {missing.length > 0 && (
          <p className="text-[12px] text-fg-3">
            Not connected: {missing.join(', ')}. Those steps show as skipped.
          </p>
        )}
        {data?.errors.length ? <p className="card p-3 text-[13px] text-warn">▲ Couldn’t reach {data.errors.join(', ')}. Showing the rest.</p> : null}
        {isLoading && (
          <div className="space-y-3">
            {[0, 1, 2].map((i) => <Skeleton key={i} className="h-32 rounded-[var(--radius-card)]" />)}
          </div>
        )}
        {error && <p className="card p-4 text-sm text-err">■ {errorText(error)}</p>}
        {data && !items.length && (
          <Empty icon={Workflow} title={filter === 'all' ? 'Nothing in the pipeline' : 'Nothing here'}>
            {filter === 'all' ? 'Recent grabs and imports from Sonarr, Radarr and Lidarr show up here.' : 'Try another filter.'}
          </Empty>
        )}
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          {items.map((it) => <PipelineCard key={it.key} item={it} onOpen={() => setOpen(it)} />)}
        </div>
      </Page>
      <DetailSheet item={open} onClose={() => setOpen(null)} />
    </>
  );
}
