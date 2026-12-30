import { useMemo, useState, type ReactNode } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import clsx from 'clsx';
import {
  ArrowDown,
  ArrowUp,
  CheckSquare,
  Download,
  Gauge,
  Pause,
  Play,
  Plus,
  RotateCw,
  Search,
  Snail,
  Trash2,
  X,
  Zap,
  Tag as TagIcon,
  ShieldAlert,
  Users,
} from 'lucide-react';
import { DOWNLOADER_TYPES, matchesFilter, PAUSED_STATES, type InstancePublic, type Torrent, type TorrentFilter } from '@controlarr/shared';
import { useInstancesOf } from '../lib/instances';
import { useQbitAction, useQbitState, useTransferControls, useCategories } from '../lib/qbit';
import { bytes, eta, speed, speedParts } from '../lib/format';
import { errorText } from '../lib/api';
import { useOverview } from './home';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Chip, Empty, IconButton, Input, Segmented, Select, Skeleton } from '../components/ui';
import { UnifiedQueue } from './queue-all';
import { ClientView } from './client-view';
import { QbitRss } from './qbit-rss';
import { useClients } from '../lib/clients';
import { TYPE_ICON } from '../components/service-icon';
import { StatusBadge, torrentTone } from '../components/status';
import { ProgressBar, Sparkline } from '../components/media';
import { SwipeRow } from '../components/swipe';
import { Confirm } from '../components/sheet';
import { TorrentSheet } from './torrent-sheet';
import { AddTorrentSheet, LimitsSheet } from './torrent-forms';

const FILTERS: Array<[TorrentFilter, string]> = [
  ['all', 'All'],
  ['downloading', 'Downloading'],
  ['seeding', 'Seeding'],
  ['paused', 'Paused'],
  ['completed', 'Completed'],
  ['active', 'Active'],
  ['stalled', 'Stalled'],
  ['errored', 'Errored'],
];

const SORTS: Record<string, [string, (a: Torrent, b: Torrent) => number]> = {
  added: ['Recently added', (a, b) => b.added_on - a.added_on],
  name: ['Name', (a, b) => a.name.localeCompare(b.name)],
  progress: ['Progress', (a, b) => a.progress - b.progress],
  dlspeed: ['Download speed', (a, b) => b.dlspeed - a.dlspeed],
  upspeed: ['Upload speed', (a, b) => b.upspeed - a.upspeed],
  size: ['Size', (a, b) => b.size - a.size],
  ratio: ['Ratio', (a, b) => b.ratio - a.ratio],
  eta: ['Time left', (a, b) => a.eta - b.eta],
};

const isPaused = (t: Torrent) => PAUSED_STATES.includes(t.state);

export function DownloadsPage() {
  const { iid } = useParams();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const { list, isLoading } = useInstancesOf(...DOWNLOADER_TYPES);
  if (isLoading) return null;
  if (!list.length)
    return (
      <>
        <TopBar title="Downloads" />
        <Page>
          <Empty icon={Download} title="No download client" action={<Link to="/settings"><Button variant="primary">Add a download client</Button></Link>}>
            Connect qBittorrent, SABnzbd, NZBGet, Transmission or Deluge in Settings.
          </Empty>
        </Page>
      </>
    );
  const inst = list.find((i) => i.id === iid);
  if (!inst) return <Navigate to={`/downloads/${list[0].id}${params.get('view') === 'queue' ? '?view=all' : ''}`} replace />;
  const switcher = <ClientSwitcher list={list} current={inst.id} onSwitch={(id) => nav(`/downloads/${id}`)} />;
  return inst.type === 'qbittorrent' ? <QbitView key={inst.id} iid={inst.id} name={inst.name} switcher={switcher} /> : <ClientView key={inst.id} iid={inst.id} switcher={switcher} />;
}

/** Chips to switch between every configured download client (shown when there is more than one). */
function ClientSwitcher({ list, current, onSwitch }: { list: InstancePublic[]; current: string; onSwitch: (id: string) => void }) {
  const clients = useClients(list.length > 1);
  if (list.length < 2) return null;
  return (
    <div className="scrollbar-none -mx-4 mb-3 flex gap-2 overflow-x-auto px-4" role="tablist" aria-label="Download client">
      {list.map((o) => {
        const s = clients.data?.find((c) => c.instanceId === o.id);
        const down = s && !s.reachable;
        return (
          <Chip key={o.id} active={o.id === current} onClick={() => onSwitch(o.id)} icon={TYPE_ICON[o.type]}>
            {o.name}
            {down ? <span className="text-err">■ down</span> : s && s.dlSpeed > 0 ? <span className="tabular text-fg-3">↓ {speed(s.dlSpeed)}</span> : null}
          </Chip>
        );
      })}
    </div>
  );
}

function QbitView({ iid, name, switcher }: { iid: string; name: string; switcher: ReactNode }) {
  const { data, isLoading, error } = useQbitState(iid);
  const overview = useOverview();
  const cats = useCategories(iid);
  const act = useQbitAction(iid);
  const { toggleAlt } = useTransferControls(iid);
  const [filter, setFilter] = useState<TorrentFilter>('all');
  const [category, setCategory] = useState<string>('__all');
  const [sort, setSort] = useState('added');
  const [q, setQ] = useState('');
  const [selecting, setSelecting] = useState(false);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [limits, setLimits] = useState(false);
  const [deleting, setDeleting] = useState<string[] | null>(null);
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'all' || params.get('view') === 'queue' ? 'queue' : params.get('view') === 'rss' ? 'rss' : 'torrents';
  const [withFiles, setWithFiles] = useState(false);

  const torrents = data?.torrents ?? [];
  const counts = useMemo(() => Object.fromEntries(FILTERS.map(([f]) => [f, torrents.filter((t) => matchesFilter(t, f)).length])), [torrents]);
  const items = useMemo(() => {
    let l = torrents.filter((t) => matchesFilter(t, filter));
    if (category !== '__all') l = l.filter((t) => t.category === category);
    const term = q.trim().toLowerCase();
    if (term) l = l.filter((t) => t.name.toLowerCase().includes(term));
    return [...l].sort(SORTS[sort][1]);
  }, [torrents, filter, category, q, sort]);

  const s = data?.summary;
  const vpn = overview.data?.vpn.find((v) => v.coupling?.qbitInstanceId === iid);
  const vpnDown = vpn && (!vpn.reachable || vpn.state !== 'running');
  const [dv, du] = speedParts(s?.dlSpeed ?? 0);
  const [uv, uu] = speedParts(s?.upSpeed ?? 0);
  const selected = [...sel];
  const toggleSel = (h: string) =>
    setSel((x) => {
      const n = new Set(x);
      if (n.has(h)) n.delete(h);
      else n.add(h);
      return n;
    });
  const exitSelect = () => {
    setSelecting(false);
    setSel(new Set());
  };
  const bulk = (action: Parameters<typeof act.mutate>[0]['action'], label: string, extra?: Record<string, string | boolean>) =>
    act.mutate({ action, hashes: selected, label, extra }, { onSuccess: exitSelect });

  return (
    <>
      <TopBar
        title="Downloads"
        actions={
          <>
            <IconButton icon={Snail} label={s?.altSpeed ? 'Alternative speed limits ON' : 'Alternative speed limits off'} active={s?.altSpeed} onClick={() => toggleAlt.mutate()} />
            <IconButton icon={Gauge} label="Speed limits" onClick={() => setLimits(true)} />
            <button onClick={() => setAdding(true)} aria-label="Add torrent" className="press grid size-10 place-items-center rounded-xl bg-accent text-accent-ink">
              <Plus className="size-5" />
            </button>
          </>
        }
      />
      <Page>
        {switcher}

        {vpnDown && (
          <div role="alert" className="mb-4 flex items-start gap-3 rounded-[var(--radius-card)] border border-err/40 bg-err/12 p-4 text-sm">
            <ShieldAlert className="mt-0.5 size-5 shrink-0 text-err" aria-hidden />
            <div>
              <div className="font-semibold text-err">■ ✕ VPN down — {name} traffic is blocked</div>
              <div className="mt-0.5 text-fg-2">The kill switch stops all torrent traffic until Gluetun reconnects. <Link to="/vpn" className="font-medium text-accent">Open VPN</Link></div>
            </div>
          </div>
        )}
        {vpn?.coupling?.match === false && (
          <div role="alert" className="mb-4 rounded-[var(--radius-card)] border border-err/40 bg-err/12 p-4 text-sm font-medium text-err">
            ■ ✕ Possible IP leak: qBittorrent reports {vpn.coupling.qbitIp}, VPN is {vpn.publicIp}.
          </div>
        )}

        <Card className="mb-4 p-4 lg:p-5">
          <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
            <div>
              <div className="flex items-center gap-1 text-[12px] font-medium text-fg-3"><ArrowDown className="size-3.5 text-accent" /> Download</div>
              <div className="tabular text-3xl leading-none font-bold tracking-tight">{dv}<span className="ml-1 text-sm font-medium text-fg-2">{du}</span></div>
              <div className="mt-1 text-[12px] text-fg-3">Limit: {s?.dlLimit ? speed(s.dlLimit) : '∞'}</div>
            </div>
            <div>
              <div className="flex items-center gap-1 text-[12px] font-medium text-fg-3"><ArrowUp className="size-3.5 text-warn" /> Upload</div>
              <div className="tabular text-2xl leading-none font-semibold tracking-tight">{uv}<span className="ml-1 text-xs font-medium text-fg-2">{uu}</span></div>
              <div className="mt-1 text-[12px] text-fg-3">Limit: {s?.upLimit ? speed(s.upLimit) : '∞'}</div>
            </div>
            <div className="ml-auto flex gap-2">
              <Button size="sm" icon={Pause} onClick={() => act.mutate({ action: 'stop', hashes: 'all', label: 'All torrents paused' })}>Pause all</Button>
              <Button size="sm" icon={Play} onClick={() => act.mutate({ action: 'start', hashes: 'all', label: 'All torrents resumed' })}>Resume all</Button>
            </div>
          </div>
          <Sparkline data={s?.history ?? []} height={64} className="mt-3" />
          <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] whitespace-nowrap text-fg-3">
            <span className="inline-flex items-center gap-1.5"><span className="inline-block h-0.5 w-4 bg-accent" /> download</span>
            <span className="inline-flex items-center gap-1.5"><span className="inline-block w-4 border-t-2 border-dashed border-warn" /> upload</span>
            <span>last 15 min</span>
            {s?.connection && <span className="ml-auto">Connection: {s.connection}</span>}
          </div>
        </Card>

        <Segmented
          value={view}
          onChange={(v) => setParams(v === 'torrents' ? {} : { view: v === 'queue' ? 'all' : v })}
          className="mb-4"
          options={[
            { value: 'torrents', label: 'Torrents' },
            { value: 'rss', label: 'RSS' },
            { value: 'queue', label: 'Queue · all apps' },
          ]}
        />
        {view === 'queue' ? (
          <UnifiedQueue />
        ) : view === 'rss' ? (
          <QbitRss iid={iid} />
        ) : (
        <>
        <div className="mb-3 flex gap-2">
          <Input data-search icon={Search} placeholder="Filter torrents" value={q} onChange={(e) => setQ(e.target.value)} className="min-w-0 flex-1" aria-label="Filter torrents" />
          <Select value={sort} onChange={(e) => setSort(e.target.value)} className="w-[132px] shrink-0 sm:w-44" aria-label="Sort">
            {Object.entries(SORTS).map(([k, [l]]) => <option key={k} value={k}>{l}</option>)}
          </Select>
          <IconButton icon={selecting ? X : CheckSquare} label={selecting ? 'Cancel selection' : 'Select'} active={selecting} onClick={() => (selecting ? exitSelect() : setSelecting(true))} className="border border-line bg-surface" />
        </div>
        <div className="scrollbar-none -mx-4 mb-4 flex gap-2 overflow-x-auto px-4">
          {FILTERS.filter(([f]) => f === 'all' || counts[f] > 0 || f === filter).map(([f, label]) => (
            <Chip key={f} active={filter === f} onClick={() => setFilter(f)} count={counts[f]}>
              {label}
            </Chip>
          ))}
          {cats.data && Object.keys(cats.data).length > 0 && (
            <Select value={category} onChange={(e) => setCategory(e.target.value)} className="h-8 w-auto rounded-full text-[13px]" aria-label="Category">
              <option value="__all">All categories</option>
              <option value="">Uncategorised</option>
              {Object.keys(cats.data).map((c) => <option key={c} value={c}>{c}</option>)}
            </Select>
          )}
        </div>

        {error && <p className="card mb-4 p-4 text-sm text-err">■ {errorText(error)}</p>}
        {isLoading ? (
          <div className="space-y-2">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-[88px] rounded-[var(--radius-card)]" />)}</div>
        ) : items.length ? (
          <Card className="divide-y divide-line overflow-hidden">
            {items.map((t) => (
              <SwipeRow
                key={t.hash}
                left={{ icon: isPaused(t) ? Play : Pause, label: isPaused(t) ? 'Resume' : 'Pause', tone: 'accent', onTrigger: () => act.mutate({ action: isPaused(t) ? 'start' : 'stop', hashes: [t.hash], label: isPaused(t) ? 'Resumed' : 'Paused' }) }}
                right={{ icon: Trash2, label: 'Delete', tone: 'danger', onTrigger: () => setDeleting([t.hash]) }}
              >
                <TorrentRow
                  t={t}
                  selecting={selecting}
                  selected={sel.has(t.hash)}
                  onClick={() => (selecting ? toggleSel(t.hash) : setOpen(t.hash))}
                  onToggle={() => act.mutate({ action: isPaused(t) ? 'start' : 'stop', hashes: [t.hash] })}
                />
              </SwipeRow>
            ))}
          </Card>
        ) : (
          <Empty icon={Download} title={torrents.length ? 'Nothing matches' : 'No torrents'}>
            {torrents.length ? 'Try another filter.' : 'Add a magnet link or .torrent file with the + button.'}
          </Empty>
        )}
        <p className="mt-3 hidden text-center text-[12px] text-fg-3 max-lg:block">Tip: swipe right to pause/resume, left to delete.</p>
        </>
        )}
      </Page>

      {selecting && (
        <div className="fixed inset-x-0 bottom-[calc(64px+env(safe-area-inset-bottom))] z-40 border-t border-line bg-surface/95 backdrop-blur-xl lg:bottom-0 lg:left-64">
          <div className="scrollbar-none mx-auto flex max-w-6xl items-center gap-2 overflow-x-auto px-4 py-2.5">
            <span className="mr-1 shrink-0 text-sm font-semibold tabular">{sel.size} selected</span>
            <Button size="sm" onClick={() => setSel(new Set(items.map((t) => t.hash)))}>All</Button>
            <Button size="sm" icon={Pause} disabled={!sel.size} onClick={() => bulk('stop', 'Paused')}>Pause</Button>
            <Button size="sm" icon={Play} disabled={!sel.size} onClick={() => bulk('start', 'Resumed')}>Resume</Button>
            <Button size="sm" icon={Zap} disabled={!sel.size} onClick={() => bulk('setForceStart', 'Force started', { value: 'true' })}>Force</Button>
            <Button size="sm" icon={RotateCw} disabled={!sel.size} onClick={() => bulk('recheck', 'Rechecking')}>Recheck</Button>
            {cats.data && (
              <Select
                className="h-8 w-auto text-[13px]"
                value=""
                disabled={!sel.size}
                onChange={(e) => e.target.value !== '' && bulk('setCategory', 'Category set', { category: e.target.value === '__none' ? '' : e.target.value })}
                aria-label="Set category"
              >
                <option value="">Category…</option>
                <option value="__none">None</option>
                {Object.keys(cats.data).map((c) => <option key={c} value={c}>{c}</option>)}
              </Select>
            )}
            <Button size="sm" variant="danger" icon={Trash2} disabled={!sel.size} onClick={() => setDeleting(selected)}>Delete</Button>
          </div>
        </div>
      )}

      <TorrentSheet iid={iid} torrent={torrents.find((t) => t.hash === open)} onClose={() => setOpen(null)} onDelete={(h) => setDeleting([h])} categories={Object.keys(cats.data ?? {})} />
      <AddTorrentSheet iid={iid} open={adding} onClose={() => setAdding(false)} categories={Object.keys(cats.data ?? {})} />
      <LimitsSheet iid={iid} open={limits} onClose={() => setLimits(false)} dl={s?.dlLimit ?? 0} up={s?.upLimit ?? 0} />
      <Confirm
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        danger
        title={`Delete ${deleting?.length === 1 ? 'torrent' : `${deleting?.length} torrents`}?`}
        confirmLabel={withFiles ? 'Delete with files' : 'Delete'}
        loading={act.isPending}
        onConfirm={() =>
          act.mutate(
            { action: 'delete', hashes: deleting!, extra: { deleteFiles: withFiles ? 'true' : 'false' }, label: withFiles ? 'Deleted with files' : 'Deleted' },
            { onSuccess: () => { setDeleting(null); setOpen(null); exitSelect(); } },
          )
        }
      >
        {deleting?.length === 1 && <p className="mb-3 font-mono text-[12px] break-all">{torrents.find((t) => t.hash === deleting[0])?.name}</p>}
        <label className="flex items-center gap-3 rounded-xl border border-line bg-raised p-3">
          <input type="checkbox" checked={withFiles} onChange={(e) => setWithFiles(e.target.checked)} className="size-4 accent-[var(--err)]" />
          <span>
            <span className="block font-medium text-fg">Also delete downloaded files</span>
            <span className="text-[12px]">If Sonarr/Radarr hardlinked the file, the library copy stays.</span>
          </span>
        </label>
      </Confirm>
    </>
  );
}

function TorrentRow({ t, selecting, selected, onClick, onToggle }: { t: Torrent; selecting: boolean; selected: boolean; onClick: () => void; onToggle: () => void }) {
  const st = torrentTone(t.state);
  const barState = st.tone === 'err' ? 'error' : st.tone === 'muted' ? 'paused' : t.progress >= 1 ? 'done' : st.tone === 'warn' ? 'warn' : 'active';
  return (
    <div className={clsx('flex items-center gap-3 px-3 py-3', selected && 'bg-accent/10')}>
      {selecting && <input type="checkbox" readOnly checked={selected} onClick={onClick} className="size-4 shrink-0 accent-[var(--accent)]" aria-label={`Select ${t.name}`} />}
      <button className="min-w-0 flex-1 text-left" onClick={onClick}>
        <div className="clamp-2 text-[13.5px] leading-snug font-medium break-all">{t.name}</div>
        <ProgressBar value={t.progress} state={barState} className="mt-2" height={5} />
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-fg-2">
          <StatusBadge tone={st.tone} label={st.label} icon={st.icon} size="sm" />
          <span className="tabular">{(t.progress * 100).toFixed(t.progress < 1 ? 1 : 0)}% of {bytes(t.size)}</span>
          {t.dlspeed > 0 && <span className="tabular inline-flex items-center gap-0.5"><ArrowDown className="size-3 text-accent" />{speed(t.dlspeed)}</span>}
          {t.upspeed > 0 && <span className="tabular inline-flex items-center gap-0.5"><ArrowUp className="size-3 text-warn" />{speed(t.upspeed)}</span>}
          {t.progress < 1 && t.eta < 8640000 && <span className="tabular">ETA {eta(t.eta)}</span>}
          <span className="tabular inline-flex items-center gap-1"><Users className="size-3" aria-hidden />{t.num_seeds}/{t.num_leechs}</span>
          <span className="tabular">R {t.ratio.toFixed(2)}</span>
          {t.category && <span className="inline-flex items-center gap-1 text-fg-3"><TagIcon className="size-3" aria-hidden />{t.category}</span>}
        </div>
      </button>
      {!selecting && (
        <IconButton icon={isPaused(t) ? Play : Pause} label={isPaused(t) ? 'Resume' : 'Pause'} onClick={onToggle} className="hidden sm:grid" />
      )}
    </div>
  );
}
