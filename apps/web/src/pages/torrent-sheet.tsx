import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { ArrowDownToLine, ArrowUpToLine, Megaphone, Pause, Play, RotateCw, Trash2, Zap, Copy, FileVideo, File as FileIcon } from 'lucide-react';
import { PAUSED_STATES, type Torrent, type TorrentFile, type TorrentProperties, type TorrentTracker } from '@controlarr/shared';
import { useQbitAction, useTorrentDetail } from '../lib/qbit';
import { api, errorText, svc } from '../lib/api';
import { bytes, eta, relative, speed } from '../lib/format';
import { Sheet } from '../components/sheet';
import { Button, Row, Segmented, Select, Skeleton } from '../components/ui';
import { StatusBadge, torrentTone, Dot } from '../components/status';
import { ProgressBar } from '../components/media';
import { toast } from '../components/toast';

const FILE_PRIO: Record<number, string> = { 0: 'Skip', 1: 'Normal', 6: 'High', 7: 'Maximum' };
const TRACKER_STATUS: Record<number, { tone: 'ok' | 'warn' | 'err' | 'muted' | 'info'; label: string }> = {
  0: { tone: 'muted', label: 'Disabled' },
  1: { tone: 'info', label: 'Not contacted' },
  2: { tone: 'ok', label: 'Working' },
  3: { tone: 'info', label: 'Updating' },
  4: { tone: 'err', label: 'Not working' },
};

function copy(text: string) {
  // Clipboard API needs HTTPS; fall back for plain-HTTP LAN access.
  if (navigator.clipboard && window.isSecureContext) {
    void navigator.clipboard.writeText(text);
  } else {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  toast.ok('Copied');
}

export function TorrentSheet({ iid, torrent: t, onClose, onDelete, categories }: { iid: string; torrent?: Torrent; onClose: () => void; onDelete: (hash: string) => void; categories: string[] }) {
  const [tab, setTab] = useState<'info' | 'files' | 'trackers'>('info');
  const act = useQbitAction(iid);
  if (!t) return null;
  const st = torrentTone(t.state);
  const paused = PAUSED_STATES.includes(t.state);
  const a = (action: Parameters<typeof act.mutate>[0]['action'], label: string, extra?: Record<string, string | boolean>) => act.mutate({ action, hashes: [t.hash], label, extra });

  return (
    <Sheet open onClose={onClose} size="lg" title={<span className="font-mono text-[14px] leading-snug break-all">{t.name}</span>}>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <StatusBadge tone={st.tone} label={st.label} icon={st.icon} />
        <span className="tabular text-sm text-fg-2">{(t.progress * 100).toFixed(1)}% · {bytes(t.size)}</span>
      </div>
      <ProgressBar value={t.progress} state={st.tone === 'err' ? 'error' : paused ? 'paused' : t.progress >= 1 ? 'done' : 'active'} height={8} />
      <div className="mt-4 flex flex-wrap gap-2">
        <Button variant="primary" icon={paused ? Play : Pause} onClick={() => a(paused ? 'start' : 'stop', paused ? 'Resumed' : 'Paused')}>
          {paused ? 'Resume' : 'Pause'}
        </Button>
        <Button icon={Zap} onClick={() => a('setForceStart', t.force_start ? 'Force start off' : 'Force started', { value: t.force_start ? 'false' : 'true' })}>
          {t.force_start ? 'Unforce' : 'Force start'}
        </Button>
        <Button icon={RotateCw} onClick={() => a('recheck', 'Rechecking')}>Recheck</Button>
        <Button icon={Megaphone} onClick={() => a('reannounce', 'Reannounced')}>Reannounce</Button>
        <Button icon={ArrowUpToLine} onClick={() => a('topPrio', 'Moved to top')} aria-label="Top priority" />
        <Button icon={ArrowDownToLine} onClick={() => a('bottomPrio', 'Moved to bottom')} aria-label="Bottom priority" />
        <Button variant="danger" icon={Trash2} onClick={() => onDelete(t.hash)}>Delete</Button>
      </div>

      <Segmented
        value={tab}
        onChange={setTab}
        className="mt-5 mb-3 w-full"
        options={[
          { value: 'info', label: 'Info' },
          { value: 'files', label: 'Files' },
          { value: 'trackers', label: 'Trackers' },
        ]}
      />
      {tab === 'info' && <InfoTab iid={iid} t={t} categories={categories} />}
      {tab === 'files' && <FilesTab iid={iid} hash={t.hash} />}
      {tab === 'trackers' && <TrackersTab iid={iid} hash={t.hash} />}
    </Sheet>
  );
}

function InfoTab({ iid, t, categories }: { iid: string; t: Torrent; categories: string[] }) {
  const { data } = useTorrentDetail(iid, t.hash, 'properties');
  const p = data as TorrentProperties | undefined;
  const act = useQbitAction(iid);
  return (
    <div className="divide-y divide-line">
      <Row label="Download / upload">{speed(t.dlspeed)} / {speed(t.upspeed)}</Row>
      <Row label="Time left">{t.progress >= 1 ? 'Done' : eta(t.eta)}</Row>
      <Row label="Downloaded / uploaded">{bytes(t.downloaded)} / {bytes(t.uploaded)}</Row>
      <Row label="Ratio">{t.ratio.toFixed(2)}</Row>
      <Row label="Seeds / peers">{t.num_seeds} ({t.num_complete}) / {t.num_leechs} ({t.num_incomplete})</Row>
      <Row label="Connections">{p?.nb_connections ?? '—'}</Row>
      <Row label="Added">{relative(t.added_on * 1000)}</Row>
      {t.completion_on > 0 && <Row label="Completed">{relative(t.completion_on * 1000)}</Row>}
      <Row label="Category">
        <Select
          value={t.category}
          onChange={(e) => act.mutate({ action: 'setCategory', hashes: [t.hash], extra: { category: e.target.value }, label: 'Category set' })}
          className="h-8 w-44 text-[13px]"
          aria-label="Category"
        >
          <option value="">None</option>
          {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </Select>
      </Row>
      {t.tags && <Row label="Tags">{t.tags}</Row>}
      <Row label="Save path"><span className="font-mono text-[11.5px]">{t.save_path}</span></Row>
      <Row label="Hash">
        <button onClick={() => copy(t.hash)} className="inline-flex items-center gap-1.5 font-mono text-[11.5px] hover:text-accent">
          {t.hash.slice(0, 16)}… <Copy className="size-3.5" />
        </button>
      </Row>
      {p?.comment && <Row label="Comment">{p.comment}</Row>}
    </div>
  );
}

function FilesTab({ iid, hash }: { iid: string; hash: string }) {
  const { data, isLoading } = useTorrentDetail(iid, hash, 'files');
  const qc = useQueryClient();
  const prio = useMutation({
    mutationFn: (v: { id: number; priority: number }) => api(svc(iid, '/api/v2/torrents/filePrio'), { form: { hash, id: v.id, priority: v.priority } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['qbit', iid, 'files', hash] }),
    onError: (e) => toast.err(errorText(e)),
  });
  if (isLoading) return <Skeleton className="h-32" />;
  const files = (data as TorrentFile[] | undefined) ?? [];
  return (
    <div className="divide-y divide-line">
      {files.map((f, i) => {
        const id = f.index ?? i;
        const video = /\.(mkv|mp4|avi|m4v|ts)$/i.test(f.name);
        const Icon = video ? FileVideo : FileIcon;
        return (
          <div key={id} className={clsx('flex items-center gap-3 py-2.5', f.priority === 0 && 'opacity-55')}>
            <Icon className="size-4 shrink-0 text-fg-3" aria-hidden />
            <div className="min-w-0 flex-1">
              <div className="truncate font-mono text-[12px]">{f.name.split('/').pop()}</div>
              <div className="mt-1 flex items-center gap-2">
                <ProgressBar value={f.progress} state={f.priority === 0 ? 'paused' : f.progress >= 1 ? 'done' : 'active'} height={3} className="max-w-32" />
                <span className="tabular text-[11.5px] text-fg-3">{bytes(f.size)}</span>
              </div>
            </div>
            <Select value={f.priority} onChange={(e) => prio.mutate({ id, priority: Number(e.target.value) })} className="h-8 w-28 text-[12.5px]" aria-label="File priority">
              {Object.entries(FILE_PRIO).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
          </div>
        );
      })}
    </div>
  );
}

function TrackersTab({ iid, hash }: { iid: string; hash: string }) {
  const { data, isLoading } = useTorrentDetail(iid, hash, 'trackers');
  if (isLoading) return <Skeleton className="h-24" />;
  const list = (data as TorrentTracker[] | undefined) ?? [];
  return (
    <div className="divide-y divide-line">
      {list.map((tr) => {
        const s = TRACKER_STATUS[tr.status] ?? TRACKER_STATUS[1];
        return (
          <div key={tr.url} className="py-2.5">
            <div className="flex items-center gap-2">
              <Dot tone={s.tone} />
              <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{tr.url}</span>
              <span className="text-[12px] text-fg-2">{s.label}</span>
            </div>
            <div className="mt-1 pl-[18px] text-[12px] text-fg-3">
              {tr.num_seeds >= 0 ? `${tr.num_seeds} seeds · ${tr.num_peers} peers` : ''} {tr.msg && `· ${tr.msg}`}
            </div>
          </div>
        );
      })}
    </div>
  );
}
