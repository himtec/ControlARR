/**
 * One download client (SABnzbd, NZBGet, Transmission, Deluge) in the normalised model:
 * speed header, queue with status badges and actions, Usenet history, add, limits.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { useMutation } from '@tanstack/react-query';
import clsx from 'clsx';
import {
  ArrowDown,
  ArrowUp,
  CircleCheck,
  CircleDashed,
  Clock,
  Download,
  Gauge,
  HardDrive,
  History,
  Link2,
  Megaphone,
  OctagonX,
  Pause,
  Play,
  Plus,
  RotateCw,
  Search,
  Snail,
  Tag as TagIcon,
  Timer,
  Trash2,
  TriangleAlert,
  Upload,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import type { DlClientSummary, DlHistoryItem, DlItem, DlPriority, DlState } from '@controlarr/shared';
import {
  CLIENT_LABEL,
  PRIORITY_LABEL,
  addToClient,
  barState,
  dlTone,
  useClientAction,
  useClientCategories,
  useClientGlobal,
  useClientHistory,
  useClientState,
} from '../lib/clients';
import { bytes, eta, relative, speed, speedParts } from '../lib/format';
import { errorText } from '../lib/api';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Chip, Empty, Field, IconButton, Input, Row, Segmented, Select, Skeleton, Tag, Toggle } from '../components/ui';
import { StatusBadge, type Tone } from '../components/status';
import { ProgressBar, Sparkline } from '../components/media';
import { SwipeRow } from '../components/swipe';
import { Confirm, Sheet } from '../components/sheet';
import { toast } from '../components/toast';
import { UnifiedQueue } from './queue-all';

type Filter = 'all' | DlState;

const FILTERS: Array<[Filter, string]> = [
  ['all', 'All'],
  ['downloading', 'Downloading'],
  ['seeding', 'Seeding'],
  ['queued', 'Queued'],
  ['processing', 'Post-processing'],
  ['paused', 'Paused'],
  ['stalled', 'Stalled'],
  ['error', 'Errored'],
];

const matches = (i: DlItem, f: Filter) => f === 'all' || i.state === f || (f === 'queued' && i.state === 'checking');
const canResume = (i: DlItem) => i.state === 'paused';

export function ClientView({ iid, switcher }: { iid: string; switcher?: ReactNode }) {
  const { data, isLoading, error } = useClientState(iid);
  const s = data?.summary;
  const caps = s?.capabilities;
  const usenet = s?.protocol === 'usenet';
  const global = useClientGlobal(iid);
  const act = useClientAction(iid);
  const [params, setParams] = useSearchParams();
  const view = (['queue', 'history', 'all'] as const).find((v) => v === params.get('view')) ?? 'queue';
  const [filter, setFilter] = useState<Filter>('all');
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [limits, setLimits] = useState(false);
  const [deleting, setDeleting] = useState<DlItem | null>(null);
  const [withFiles, setWithFiles] = useState(false);

  const items = data?.items ?? [];
  const counts = useMemo(() => Object.fromEntries(FILTERS.map(([f]) => [f, items.filter((i) => matches(i, f)).length])), [items]);
  const list = useMemo(() => {
    const term = q.trim().toLowerCase();
    return items.filter((i) => matches(i, filter) && (!term || i.name.toLowerCase().includes(term)));
  }, [items, filter, q]);

  const label = s ? CLIENT_LABEL[s.type] : 'client';
  const [dv, du] = speedParts(s?.dlSpeed ?? 0);
  const [uv, uu] = speedParts(s?.upSpeed ?? 0);
  const anyRunning = items.some((i) => i.state !== 'paused');

  return (
    <>
      <TopBar
        title="Downloads"
        actions={
          <>
            {caps?.altSpeed && (
              <IconButton
                icon={Snail}
                label={s?.altSpeed ? 'Alternative speed limits ON' : 'Alternative speed limits off'}
                active={s?.altSpeed}
                onClick={() => global.mutate({ action: 'alt', on: !s?.altSpeed, label: s?.altSpeed ? 'Alternative speed off' : 'Alternative speed on' })}
              />
            )}
            {caps?.speedLimit && <IconButton icon={Gauge} label="Speed limit" onClick={() => setLimits(true)} />}
            {(caps?.addUrl || caps?.addFile) && (
              <button onClick={() => setAdding(true)} aria-label={usenet ? 'Add NZB' : 'Add torrent'} className="press grid size-10 place-items-center rounded-xl bg-accent text-accent-ink">
                <Plus className="size-5" />
              </button>
            )}
          </>
        }
      />
      <Page>
        {switcher}

        {s && !s.reachable && (
          <div role="alert" className="mb-4 flex items-start gap-3 rounded-[var(--radius-card)] border border-err/40 bg-err/12 p-4 text-sm">
            <OctagonX className="mt-0.5 size-5 shrink-0 text-err" aria-hidden />
            <div className="min-w-0">
              <div className="font-semibold text-err">■ {s.name} is unreachable</div>
              <div className="mt-0.5 break-words text-fg-2">
                {s.error}
                {s.hint ? `. ${s.hint}` : ''}
              </div>
            </div>
          </div>
        )}
        {error && !s && <p className="card mb-4 p-4 text-sm text-err">■ {errorText(error)}</p>}

        {isLoading ? (
          <Skeleton className="mb-4 h-[180px] rounded-[var(--radius-card)]" />
        ) : (
          s && (
            <Card className="mb-4 p-4 lg:p-5">
              <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
                <div>
                  <div className="flex items-center gap-1 text-[12px] font-medium text-fg-3"><ArrowDown className="size-3.5 text-accent" /> Download</div>
                  <div className="tabular text-3xl leading-none font-bold tracking-tight">{dv}<span className="ml-1 text-sm font-medium text-fg-2">{du}</span></div>
                  <div className="mt-1 text-[12px] text-fg-3">Limit: {s.dlLimit ? speed(s.dlLimit) : '∞'}</div>
                </div>
                {!usenet && (
                  <div>
                    <div className="flex items-center gap-1 text-[12px] font-medium text-fg-3"><ArrowUp className="size-3.5 text-warn" /> Upload</div>
                    <div className="tabular text-2xl leading-none font-semibold tracking-tight">{uv}<span className="ml-1 text-xs font-medium text-fg-2">{uu}</span></div>
                    <div className="mt-1 text-[12px] text-fg-3">Limit: {s.upLimit ? speed(s.upLimit) : '∞'}</div>
                  </div>
                )}
                {usenet && (
                  <div>
                    <div className="text-[12px] font-medium text-fg-3">Queue</div>
                    {s.paused ? (
                      <StatusBadge tone="muted" icon={Pause} label={s.pausedUntil ? `Paused until ${new Date(s.pausedUntil).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : 'Paused'} className="mt-1" />
                    ) : (
                      <StatusBadge tone={s.dlSpeed > 0 ? 'accent' : 'ok'} icon={s.dlSpeed > 0 ? ArrowDown : CircleCheck} label={s.dlSpeed > 0 ? 'Downloading' : 'Running'} className="mt-1" />
                    )}
                    <div className="mt-1 text-[12px] text-fg-3 tabular">{bytes(s.left)} left</div>
                  </div>
                )}
                <div className="flex w-full flex-wrap gap-2 sm:ml-auto sm:w-auto">
                  {usenet ? (
                    s.paused ? (
                      <Button size="sm" variant="primary" icon={Play} onClick={() => global.mutate({ action: 'resume', label: `${label} resumed` })}>Resume</Button>
                    ) : (
                      <Button size="sm" icon={Pause} onClick={() => global.mutate({ action: 'pause', label: `${label} paused` })}>Pause</Button>
                    )
                  ) : (
                    <>
                      <Button size="sm" icon={Pause} disabled={!anyRunning} onClick={() => global.mutate({ action: 'pause', label: 'All paused' })}>Pause all</Button>
                      <Button size="sm" icon={Play} onClick={() => global.mutate({ action: 'resume', label: 'All resumed' })}>Resume all</Button>
                    </>
                  )}
                  {caps?.pauseFor && !s.paused && (
                    <Select
                      className="h-8 w-auto text-[13px]"
                      value=""
                      aria-label="Pause for a while"
                      onChange={(e) => e.target.value && global.mutate({ action: 'pauseFor', minutes: Number(e.target.value), label: `Paused for ${e.target.selectedOptions[0].text.replace('for ', '')}` })}
                    >
                      <option value="">Pause for…</option>
                      <option value="15">for 15 min</option>
                      <option value="30">for 30 min</option>
                      <option value="60">for 1 hour</option>
                      <option value="180">for 3 hours</option>
                      <option value="720">for 12 hours</option>
                    </Select>
                  )}
                </div>
              </div>
              <Sparkline data={s.history} height={64} className="mt-3" />
              <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-fg-3">
                <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><span className="inline-block h-0.5 w-4 bg-accent" /> download</span>
                {!usenet && <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><span className="inline-block w-4 border-t-2 border-dashed border-warn" /> upload</span>}
                <span className="whitespace-nowrap">last 15 min</span>
                {s.diskFree !== undefined && (
                  <span className="inline-flex items-center gap-1 whitespace-nowrap"><HardDrive className="size-3" aria-hidden /> {bytes(s.diskFree)} free</span>
                )}
                {s.version && <span className="whitespace-nowrap sm:ml-auto">{label} {s.version}</span>}
              </div>
              {s.stats && (s.stats.day !== undefined || s.stats.total !== undefined) && (
                <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {(
                    [
                      ['Today', s.stats.day],
                      ['This week', s.stats.week],
                      ['This month', s.stats.month],
                      ['All time', s.stats.total],
                    ] as const
                  ).map(([k, v]) => (
                    <div key={k} className="rounded-xl bg-raised px-3 py-2">
                      <div className="text-[11.5px] text-fg-3">{k}</div>
                      <div className="tabular text-sm font-semibold">{bytes(v)}</div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          )
        )}

        {s && s.warnings.length > 0 && <Warnings name={s.name} warnings={s.warnings} />}

        <Segmented
          value={view}
          onChange={(v) => setParams(v === 'queue' ? {} : { view: v })}
          className="mb-4"
          options={[
            { value: 'queue', label: 'Queue' },
            ...(caps?.history ? [{ value: 'history' as const, label: 'History' }] : []),
            { value: 'all', label: 'Queue · all apps' },
          ]}
        />

        {view === 'all' ? (
          <UnifiedQueue />
        ) : view === 'history' && caps?.history ? (
          <HistoryList iid={iid} client={s!} />
        ) : (
          <>
            <div className="mb-3 flex gap-2">
              <Input data-search icon={Search} placeholder="Filter" value={q} onChange={(e) => setQ(e.target.value)} className="min-w-0 flex-1" aria-label="Filter downloads" />
            </div>
            <div className="scrollbar-none -mx-4 mb-4 flex gap-2 overflow-x-auto px-4">
              {FILTERS.filter(([f]) => f === 'all' || counts[f] > 0 || f === filter).map(([f, l]) => (
                <Chip key={f} active={filter === f} onClick={() => setFilter(f)} count={counts[f]}>
                  {l}
                </Chip>
              ))}
            </div>
            {isLoading ? (
              <div className="space-y-2">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-[88px] rounded-[var(--radius-card)]" />)}</div>
            ) : list.length ? (
              <Card className="divide-y divide-line overflow-hidden">
                {list.map((i) => (
                  <SwipeRow
                    key={i.id}
                    left={i.state === 'processing' ? undefined : { icon: canResume(i) ? Play : Pause, label: canResume(i) ? 'Resume' : 'Pause', tone: 'accent', onTrigger: () => act.mutate({ action: canResume(i) ? 'resume' : 'pause', ids: [i.id], label: canResume(i) ? 'Resumed' : 'Paused' }) }}
                    right={i.state === 'processing' ? undefined : { icon: Trash2, label: 'Delete', tone: 'danger', onTrigger: () => setDeleting(i) }}
                  >
                    <ItemRow i={i} usenet={usenet} onClick={() => setOpen(i.id)} onToggle={i.state === 'processing' ? undefined : () => act.mutate({ action: canResume(i) ? 'resume' : 'pause', ids: [i.id] })} />
                  </SwipeRow>
                ))}
              </Card>
            ) : (
              <Empty icon={Download} title={items.length ? 'Nothing matches' : 'Nothing in the queue'}>
                {items.length ? 'Try another filter.' : usenet ? 'Add an NZB with the + button, or let Sonarr/Radarr send one.' : 'Add a magnet link or .torrent file with the + button.'}
              </Empty>
            )}
            {list.length > 0 && <p className="mt-3 hidden text-center text-[12px] text-fg-3 max-lg:block">Tip: swipe right to pause/resume, left to delete.</p>}
          </>
        )}
      </Page>

      {s && (
        <>
          <ItemSheet
            iid={iid}
            client={s}
            item={items.find((i) => i.id === open)}
            onClose={() => setOpen(null)}
            onDelete={(i) => setDeleting(i)}
          />
          <AddSheet iid={iid} client={s} open={adding} onClose={() => setAdding(false)} />
          <LimitSheet iid={iid} client={s} open={limits} onClose={() => setLimits(false)} />
        </>
      )}
      <Confirm
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        danger
        title={`Delete from ${label}?`}
        confirmLabel={withFiles ? 'Delete with files' : 'Delete'}
        loading={act.isPending}
        onConfirm={() =>
          act.mutate(
            { action: 'delete', ids: [deleting!.id], deleteFiles: withFiles, label: withFiles ? 'Deleted with files' : 'Deleted' },
            { onSuccess: () => { setDeleting(null); setOpen(null); } },
          )
        }
      >
        <p className="mb-3 font-mono text-[12px] break-all">{deleting?.name}</p>
        {s?.type !== 'nzbget' ? (
          <label className="flex items-center gap-3 rounded-xl border border-line bg-raised p-3">
            <input type="checkbox" checked={withFiles} onChange={(e) => setWithFiles(e.target.checked)} className="size-4 accent-[var(--err)]" />
            <span>
              <span className="block font-medium text-fg">Also delete downloaded files</span>
              <span className="text-[12px]">If Sonarr/Radarr hardlinked the file, the library copy stays.</span>
            </span>
          </label>
        ) : (
          <p>NZBGet moves it to History as “deleted” and removes the partial files.</p>
        )}
      </Confirm>
    </>
  );
}

function Warnings({ name, warnings }: { name: string; warnings: string[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? warnings : warnings.slice(0, 2);
  return (
    <Card className="mb-4 border-warn/35 p-4" role="status">
      <div className="mb-2 flex items-center gap-2 text-sm font-semibold">
        <TriangleAlert className="size-4 text-warn" aria-hidden /> ▲ {warnings.length} warning{warnings.length > 1 ? 's' : ''} from {name}
      </div>
      <ul className="space-y-1.5 text-[12.5px] text-fg-2">
        {shown.map((w, k) => (
          <li key={k} className="break-words">· {w}</li>
        ))}
      </ul>
      {warnings.length > 2 && (
        <button className="mt-2 text-[12.5px] font-medium text-accent" onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show all ${warnings.length}`}
        </button>
      )}
    </Card>
  );
}

function ItemRow({ i, usenet, onClick, onToggle }: { i: DlItem; usenet: boolean; onClick: () => void; onToggle?: () => void }) {
  const st = dlTone(i);
  return (
    <div className="flex items-center gap-3 px-3 py-3">
      <button className="min-w-0 flex-1 text-left" onClick={onClick}>
        <div className="clamp-2 text-[13.5px] leading-snug font-medium break-all">{i.name}</div>
        <ProgressBar value={i.progress} state={barState(i)} className="mt-2" height={5} />
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-fg-2">
          <StatusBadge tone={st.tone} label={st.label} icon={st.icon} size="sm" />
          {i.state === 'processing' ? (
            i.stage && i.stage !== i.stateLabel && <span className="min-w-0 truncate">{i.stage}</span>
          ) : (
            <span className="tabular">{(i.progress * 100).toFixed(i.progress < 1 ? 1 : 0)}% of {bytes(i.size)}</span>
          )}
          {i.dlSpeed > 0 && <span className="tabular inline-flex items-center gap-0.5"><ArrowDown className="size-3 text-accent" />{speed(i.dlSpeed)}</span>}
          {i.upSpeed > 0 && <span className="tabular inline-flex items-center gap-0.5"><ArrowUp className="size-3 text-warn" />{speed(i.upSpeed)}</span>}
          {i.progress < 1 && i.eta >= 0 && <span className="tabular">ETA {eta(i.eta)}</span>}
          {!usenet && i.seeds !== undefined && <span className="tabular inline-flex items-center gap-1"><Users className="size-3" aria-hidden />{i.seeds}/{i.peers ?? 0}</span>}
          {!usenet && i.ratio !== undefined && <span className="tabular">R {i.ratio.toFixed(2)}</span>}
          {i.category && <span className="inline-flex items-center gap-1 text-fg-3"><TagIcon className="size-3" aria-hidden />{i.category}</span>}
          {i.priority && i.priority !== 'normal' && <Tag className="h-5 text-[11px]">{PRIORITY_LABEL[i.priority]}</Tag>}
        </div>
        {i.error && (
          <p className={clsx('mt-1.5 text-[12px] break-words', i.state === 'error' ? 'text-err' : 'text-fg-2')}>
            {i.state === 'error' ? '■ ' : '▲ '}
            {i.error}
          </p>
        )}
      </button>
      {onToggle && <IconButton icon={canResume(i) ? Play : Pause} label={canResume(i) ? 'Resume' : 'Pause'} onClick={onToggle} className="hidden sm:grid" />}
    </div>
  );
}

function ItemSheet({ iid, client, item: i, onClose, onDelete }: { iid: string; client: DlClientSummary; item?: DlItem; onClose: () => void; onDelete: (i: DlItem) => void }) {
  const act = useClientAction(iid);
  if (!i) return null;
  const st = dlTone(i);
  const caps = client.capabilities;
  const a = (action: 'pause' | 'resume' | 'recheck' | 'reannounce', label: string) => act.mutate({ action, ids: [i.id], label });
  const busy = i.state === 'processing';
  const levels = caps.priorities.filter((p) => p !== 'top' && p !== 'bottom');
  return (
    <Sheet open onClose={onClose} size="lg" title={<span className="font-mono text-[14px] leading-snug break-all">{i.name}</span>}>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <StatusBadge tone={st.tone} label={st.label} icon={st.icon} />
        <span className="tabular text-sm text-fg-2">{(i.progress * 100).toFixed(1)}% · {bytes(i.size)}</span>
      </div>
      <ProgressBar value={i.progress} state={barState(i)} height={8} />
      {i.error && <p className={clsx('mt-3 rounded-lg px-3 py-2 text-[13px] break-words', i.state === 'error' ? 'bg-err/10 text-err' : 'bg-warn/10 text-fg')}>{i.state === 'error' ? '■ ' : '▲ '}{i.error}</p>}
      {!busy && (
        <div className="mt-4 flex flex-wrap gap-2">
          <Button variant="primary" icon={canResume(i) ? Play : Pause} onClick={() => a(canResume(i) ? 'resume' : 'pause', canResume(i) ? 'Resumed' : 'Paused')}>
            {canResume(i) ? 'Resume' : 'Pause'}
          </Button>
          {caps.recheck && <Button icon={RotateCw} onClick={() => a('recheck', 'Rechecking')}>Recheck</Button>}
          {caps.reannounce && <Button icon={Megaphone} onClick={() => a('reannounce', 'Reannounced')}>Reannounce</Button>}
          {caps.priorities.includes('top') && <Button onClick={() => act.mutate({ action: 'priority', priority: 'top', ids: [i.id], label: 'Moved to top' })}>Top</Button>}
          {caps.priorities.includes('bottom') && <Button onClick={() => act.mutate({ action: 'priority', priority: 'bottom', ids: [i.id], label: 'Moved to bottom' })}>Bottom</Button>}
          <Button variant="danger" icon={Trash2} onClick={() => onDelete(i)}>Delete</Button>
        </div>
      )}
      <div className="mt-5 divide-y divide-line">
        {levels.length > 0 && !busy && (
          <Row label="Priority">
            <Select
              className="h-8 w-auto text-[13px]"
              value={i.priority ?? 'normal'}
              aria-label="Priority"
              onChange={(e) => act.mutate({ action: 'priority', priority: e.target.value as DlPriority, ids: [i.id], label: `Priority: ${PRIORITY_LABEL[e.target.value as DlPriority]}` })}
            >
              {levels.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
            </Select>
          </Row>
        )}
        <Row label="Status">{i.stateLabel}</Row>
        {i.stage && <Row label="Stage">{i.stage}</Row>}
        <Row label="Size">{bytes(i.size)}</Row>
        <Row label="Left">{bytes(i.left)}</Row>
        {i.eta >= 0 && <Row label="Time left">{eta(i.eta)}</Row>}
        {i.dlSpeed > 0 && <Row label="Download speed">{speed(i.dlSpeed)}</Row>}
        {i.upSpeed > 0 && <Row label="Upload speed">{speed(i.upSpeed)}</Row>}
        {i.ratio !== undefined && <Row label="Ratio">{i.ratio.toFixed(2)}</Row>}
        {i.seeds !== undefined && <Row label="Seeds / peers">{i.seeds} / {i.peers ?? 0}</Row>}
        {i.health !== undefined && <Row label="Article health">{(i.health * 100).toFixed(1)}%</Row>}
        {i.category && <Row label="Category">{i.category}</Row>}
        {i.addedAt && <Row label="Added">{relative(i.addedAt)}</Row>}
        <Row label="ID"><span className="font-mono text-[12px]">{i.id}</span></Row>
      </div>
    </Sheet>
  );
}

const HIST_TONE: Record<DlHistoryItem['status'], { tone: Tone; label: string; icon: typeof CircleCheck }> = {
  completed: { tone: 'ok', label: 'Completed', icon: CircleCheck },
  failed: { tone: 'err', label: 'Failed', icon: OctagonX },
  processing: { tone: 'info', label: 'Processing', icon: Wrench },
  deleted: { tone: 'muted', label: 'Deleted', icon: CircleDashed },
};

function HistoryList({ iid, client }: { iid: string; client: DlClientSummary }) {
  const { data, isLoading, error } = useClientHistory(iid, true);
  const act = useClientAction(iid);
  const [filter, setFilter] = useState<'all' | 'failed' | 'completed'>('all');
  const [removing, setRemoving] = useState<DlHistoryItem | null>(null);
  const list = (data ?? []).filter((h) => filter === 'all' || h.status === filter);
  const failed = (data ?? []).filter((h) => h.status === 'failed').length;
  if (isLoading) return <Skeleton className="h-60 rounded-[var(--radius-card)]" />;
  if (error) return <p className="card p-4 text-sm text-err">■ {errorText(error)}</p>;
  return (
    <>
      <div className="mb-4 flex gap-2">
        <Chip active={filter === 'all'} onClick={() => setFilter('all')} count={data?.length ?? 0}>All</Chip>
        <Chip active={filter === 'failed'} onClick={() => setFilter('failed')} count={failed}>Failed</Chip>
        <Chip active={filter === 'completed'} onClick={() => setFilter('completed')}>Completed</Chip>
      </div>
      {list.length ? (
        <Card className="divide-y divide-line overflow-hidden">
          {list.map((h) => {
            const t = HIST_TONE[h.status];
            return (
              <div key={h.id} className="flex items-start gap-3 px-3 py-3">
                <div className="min-w-0 flex-1">
                  <div className="clamp-2 text-[13.5px] leading-snug font-medium break-all">{h.name}</div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-fg-2">
                    <StatusBadge tone={t.tone} label={t.label} icon={t.icon} size="sm" />
                    <span className="tabular">{bytes(h.size)}</span>
                    {h.category && <span className="inline-flex items-center gap-1 text-fg-3"><TagIcon className="size-3" aria-hidden />{h.category}</span>}
                    {h.completedAt && <span className="inline-flex items-center gap-1 text-fg-3"><Clock className="size-3" aria-hidden />{relative(h.completedAt)}</span>}
                  </div>
                  {h.reason && (
                    <p className={clsx('mt-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] break-words', h.status === 'failed' ? 'bg-err/10 text-err' : 'bg-raised text-fg-2')}>
                      {h.status === 'failed' ? '■ Why: ' : ''}
                      {h.reason}
                    </p>
                  )}
                </div>
                <div className="flex shrink-0 flex-col gap-1">
                  {(h.status === 'failed' || h.status === 'deleted') && (
                    <IconButton icon={RotateCw} label="Retry" onClick={() => act.mutate({ action: 'retry', ids: [h.id], label: 'Sent back to the queue' })} />
                  )}
                  <IconButton icon={Trash2} label="Remove from history" tone="danger" onClick={() => setRemoving(h)} />
                </div>
              </div>
            );
          })}
        </Card>
      ) : (
        <Empty icon={History} title={filter === 'failed' ? 'No failed downloads' : 'No history yet'}>
          {filter === 'failed' ? 'Everything downloaded and unpacked cleanly.' : `${client.name} has not finished anything yet.`}
        </Empty>
      )}
      <Confirm
        open={Boolean(removing)}
        onClose={() => setRemoving(null)}
        danger
        title="Remove from history?"
        confirmLabel="Remove"
        loading={act.isPending}
        onConfirm={() => act.mutate({ action: 'deleteHistory', ids: [removing!.id], label: 'Removed from history' }, { onSuccess: () => setRemoving(null) })}
      >
        <p className="font-mono text-[12px] break-all">{removing?.name}</p>
        <p className="mt-2">Only the history entry is removed; downloaded files stay where they are.</p>
      </Confirm>
    </>
  );
}

function AddSheet({ iid, client, open, onClose }: { iid: string; client: DlClientSummary; open: boolean; onClose: () => void }) {
  const usenet = client.protocol === 'usenet';
  const caps = client.capabilities;
  const cats = useClientCategories(iid, open && caps.categories);
  const [urls, setUrls] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [category, setCategory] = useState('');
  const [paused, setPaused] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const add = useMutation({
    mutationFn: () => addToClient(iid, { urls, files, category, paused }),
    onSuccess: (n) => {
      toast.ok(`Added ${n} to ${client.name}`);
      setUrls('');
      setFiles([]);
      onClose();
    },
    onError: (e) => toast.err(errorText(e)),
  });
  useEffect(() => {
    if (!open || usenet) return;
    const onPaste = (e: ClipboardEvent) => {
      const text = e.clipboardData?.getData('text') ?? '';
      if (text.startsWith('magnet:') && !(e.target instanceof HTMLTextAreaElement)) setUrls((u) => (u ? `${u}\n${text}` : text));
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [open, usenet]);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={usenet ? 'Add NZB' : 'Add torrent'}
      footer={
        <Button variant="primary" size="lg" className="w-full" loading={add.isPending} disabled={!urls.trim() && !files.length} onClick={() => add.mutate()}>
          Add to {client.name}
        </Button>
      }
    >
      <div className="space-y-4">
        {caps.addUrl && (
          <Field label={usenet ? 'NZB links' : 'Magnet links or URLs'} hint="One per line.">
            <div className="relative">
              <Link2 className="pointer-events-none absolute top-3 left-3 size-4 text-fg-3" aria-hidden />
              <textarea
                value={urls}
                onChange={(e) => setUrls(e.target.value)}
                rows={3}
                placeholder={usenet ? 'https://indexer.example/getnzb/…' : 'magnet:?xt=urn:btih:…'}
                className="w-full rounded-xl border border-line bg-raised py-2.5 pr-3 pl-9 font-mono text-[12.5px] outline-none focus:border-accent/60"
              />
            </div>
          </Field>
        )}
        {caps.addFile && (
          <div>
            <input
              ref={fileInput}
              type="file"
              accept={usenet ? '.nzb,application/x-nzb' : '.torrent,application/x-bittorrent'}
              multiple
              hidden
              onChange={(e) => setFiles([...files, ...Array.from(e.target.files ?? [])])}
            />
            <Button icon={Upload} onClick={() => fileInput.current?.click()}>
              Choose {usenet ? '.nzb' : '.torrent'} files
            </Button>
            {files.length > 0 && (
              <ul className="mt-2 space-y-1">
                {files.map((f, k) => (
                  <li key={k} className="flex items-center justify-between gap-2 rounded-lg bg-raised px-3 py-1.5 font-mono text-[12px]">
                    <span className="min-w-0 truncate">{f.name}</span>
                    <button onClick={() => setFiles(files.filter((_, j) => j !== k))} aria-label={`Remove ${f.name}`} className="shrink-0 text-fg-3 hover:text-err">
                      <X className="size-4" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {caps.categories ? (
          <Field label="Category">
            <Select value={category} onChange={(e) => setCategory(e.target.value)}>
              <option value="">Default</option>
              {(cats.data ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          </Field>
        ) : (
          client.type === 'transmission' && (
            <Field label="Label (optional)" hint="Needs Transmission 4.0 or newer.">
              <Input value={category} onChange={(e) => setCategory(e.target.value)} placeholder="e.g. tv" />
            </Field>
          )
        )}
        <label className="flex items-center justify-between text-sm">
          <span className="font-medium">Add paused</span>
          <Toggle checked={paused} onChange={setPaused} label="Add paused" />
        </label>
      </div>
    </Sheet>
  );
}

const PRESETS = [0, 1, 2, 5, 10, 20, 50];

function LimitSheet({ iid, client, open, onClose }: { iid: string; client: DlClientSummary; open: boolean; onClose: () => void }) {
  const global = useClientGlobal(iid);
  const [d, setD] = useState(0);
  useEffect(() => {
    if (open) setD(Math.round((client.dlLimit / 1024 / 1024) * 10) / 10);
  }, [open, client.dlLimit]);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={`${client.name} speed limit`}
      size="sm"
      footer={
        <Button variant="primary" className="w-full" loading={global.isPending} onClick={() => global.mutate({ action: 'limit', dlLimit: Math.round(d * 1024 * 1024), label: d ? `Limited to ${d} MB/s` : 'Speed limit removed' }, { onSuccess: onClose })}>
          Apply
        </Button>
      }
    >
      <div className="space-y-4">
        <Field label="Download limit (MB/s, 0 = unlimited)">
          <Input type="number" min={0} step={0.5} value={d} onChange={(e) => setD(Math.max(0, Number(e.target.value)))} />
          <div className="mt-2 flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button key={p} onClick={() => setD(p)} className={`press rounded-lg border px-2.5 py-1 text-[12px] ${d === p ? 'border-accent bg-accent/15' : 'border-line bg-raised text-fg-2'}`}>
                {p === 0 ? '∞' : `${p} MB/s`}
              </button>
            ))}
          </div>
        </Field>
        <p className="flex items-start gap-1.5 text-[12px] text-fg-3">
          <Timer className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {client.type === 'sabnzbd'
            ? 'SABnzbd applies absolute limits best when a maximum line speed is set (Config → General).'
            : client.type === 'transmission'
              ? 'The snail button switches to Transmission’s alternative (turtle) limits.'
              : 'Applies to the whole client.'}
        </p>
      </div>
    </Sheet>
  );
}
