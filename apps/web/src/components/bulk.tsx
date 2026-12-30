import { createContext, useContext, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Bookmark, BookmarkX, Check, Search, Trash2, X } from 'lucide-react';
import type { InstancePublic } from '@controlarr/shared';
import { api, errorText, svc } from '../lib/api';
import { prefix, useQualityProfiles, type ArrKind } from '../lib/arr';
import { Button, Select, Toggle } from './ui';
import { Confirm } from './sheet';
import { toast } from './toast';

interface Sel {
  selecting: boolean;
  selected: Set<number>;
  start: () => void;
  stop: () => void;
  toggle: (id: number) => void;
  setAll: (ids: number[]) => void;
}

const Ctx = createContext<Sel | null>(null);

export function SelectionProvider({ children }: { children: ReactNode }) {
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const value: Sel = {
    selecting,
    selected,
    start: () => setSelecting(true),
    stop: () => {
      setSelecting(false);
      setSelected(new Set());
    },
    toggle: (id) =>
      setSelected((s) => {
        const n = new Set(s);
        if (n.has(id)) n.delete(id);
        else n.add(id);
        return n;
      }),
    setAll: (ids) => setSelected(new Set(ids)),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSelection() {
  return useContext(Ctx);
}

/** Spread onto a library Link: while selecting, a tap toggles the item instead of opening it. */
export function useSelProps() {
  const sel = useSelection();
  return (id: number) => ({
    onClick: (e: React.MouseEvent) => {
      if (!sel?.selecting) return;
      e.preventDefault();
      sel.toggle(id);
    },
    'aria-pressed': sel?.selecting ? sel.selected.has(id) : undefined,
  });
}

export function SelMark({ id, className }: { id: number; className?: string }) {
  const sel = useSelection();
  if (!sel?.selecting) return null;
  const on = sel.selected.has(id);
  return (
    <span className={clsx('absolute top-1.5 right-1.5 z-10 grid size-6 place-items-center rounded-full border-2', on ? 'border-accent bg-accent text-accent-ink' : 'border-white/80 bg-black/50', className)} aria-hidden>
      {on && <Check className="size-3.5" strokeWidth={3} />}
    </span>
  );
}

const EDITOR: Record<ArrKind, { path: string; ids: string; list: string; search: (ids: number[]) => Array<Record<string, unknown>> }> = {
  sonarr: { path: 'series/editor', ids: 'seriesIds', list: 'series', search: (ids) => ids.map((seriesId) => ({ name: 'SeriesSearch', seriesId })) },
  radarr: { path: 'movie/editor', ids: 'movieIds', list: 'movies', search: (ids) => [{ name: 'MoviesSearch', movieIds: ids }] },
  lidarr: { path: 'artist/editor', ids: 'artistIds', list: 'artists', search: (ids) => ids.map((artistId) => ({ name: 'ArtistSearch', artistId })) },
  readarr: { path: 'author/editor', ids: 'authorIds', list: 'authors', search: (ids) => ids.map((authorId) => ({ name: 'AuthorSearch', authorId })) },
};

/** Bottom bar for bulk edits (Sonarr/Radarr/Lidarr/Readarr editor endpoints). */
export function BulkBar({ inst, allIds }: { inst: InstancePublic; allIds: number[] }) {
  const sel = useSelection();
  const qc = useQueryClient();
  const kind = inst.type as ArrKind;
  const ed = EDITOR[kind];
  const profiles = useQualityProfiles(inst.id, kind);
  const [del, setDel] = useState(false);
  const [files, setFiles] = useState(false);
  const ids = [...(sel?.selected ?? [])];
  const done = (msg: string) => {
    toast.ok(msg);
    qc.invalidateQueries({ queryKey: [inst.id, ed.list] });
    sel?.stop();
  };
  const edit = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api(svc(inst.id, `${prefix(kind)}/${ed.path}`), { method: 'PUT', body: { [ed.ids]: ids, ...patch } }),
    onSuccess: (_d, p) => done(p.monitored === true ? `${ids.length} monitored` : p.monitored === false ? `${ids.length} unmonitored` : `Quality profile set on ${ids.length}`),
    onError: (e) => toast.err(errorText(e)),
  });
  const search = useMutation({
    mutationFn: async () => {
      for (const body of ed.search(ids)) await api(svc(inst.id, `${prefix(kind)}/command`), { body });
    },
    onSuccess: () => done(`Search started for ${ids.length}`),
    onError: (e) => toast.err(errorText(e)),
  });
  const remove = useMutation({
    mutationFn: () => api(svc(inst.id, `${prefix(kind)}/${ed.path}`), { method: 'DELETE', body: { [ed.ids]: ids, deleteFiles: files, addImportListExclusion: false } }),
    onSuccess: () => {
      setDel(false);
      done(`${ids.length} deleted${files ? ' with files' : ''}`);
    },
    onError: (e) => toast.err(errorText(e)),
  });
  if (!sel?.selecting) return null;
  const busy = edit.isPending || search.isPending;
  return (
    <>
      <div className="fixed inset-x-0 bottom-[calc(64px+env(safe-area-inset-bottom))] z-40 border-t border-line bg-surface/95 backdrop-blur-xl lg:bottom-0 lg:left-64">
        <div className="scrollbar-none mx-auto flex max-w-6xl items-center gap-2 overflow-x-auto px-4 py-2.5">
          <span className="mr-1 shrink-0 text-sm font-semibold tabular">{ids.length} selected</span>
          <Button size="sm" onClick={() => sel.setAll(ids.length === allIds.length ? [] : allIds)}>{ids.length === allIds.length ? 'None' : 'All'}</Button>
          <Button size="sm" icon={Bookmark} disabled={!ids.length || busy} onClick={() => edit.mutate({ monitored: true })}>Monitor</Button>
          <Button size="sm" icon={BookmarkX} disabled={!ids.length || busy} onClick={() => edit.mutate({ monitored: false })}>Unmonitor</Button>
          <Select className="h-8 w-auto text-[13px]" value="" disabled={!ids.length || busy} onChange={(e) => e.target.value && edit.mutate({ qualityProfileId: Number(e.target.value) })} aria-label="Set quality profile">
            <option value="">Quality profile…</option>
            {profiles.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
          <Button size="sm" icon={Search} disabled={!ids.length || busy} onClick={() => search.mutate()}>Search</Button>
          <Button size="sm" variant="danger" icon={Trash2} disabled={!ids.length} onClick={() => setDel(true)}>Delete</Button>
          <Button size="sm" variant="ghost" icon={X} onClick={sel.stop} aria-label="Cancel selection" />
        </div>
      </div>
      <Confirm open={del} onClose={() => setDel(false)} onConfirm={() => remove.mutate()} loading={remove.isPending} danger title={`Delete ${ids.length} item${ids.length === 1 ? '' : 's'}?`} confirmLabel={files ? 'Delete with files' : 'Delete'}>
        <p>Removes them from {inst.name}.</p>
        <label className="mt-4 flex items-center justify-between gap-4 rounded-xl border border-line bg-raised p-3">
          <span>
            <span className="block font-medium text-fg">Also delete files</span>
            <span className="text-[12px]">This cannot be undone.</span>
          </span>
          <Toggle checked={files} onChange={setFiles} label="Delete files" />
        </label>
      </Confirm>
    </>
  );
}
