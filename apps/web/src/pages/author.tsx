import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { BookOpen, Folder, Gauge, HardDrive, Radar, Search } from 'lucide-react';
import type { Author, Book, InstancePublic } from '@controlarr/shared';
import { api, errorText, svc } from '../lib/api';
import { coverUrl, useInstance } from '../lib/instances';
import { useAuthor, useBookMonitor, useBooks, useCommand, useMetadataProfiles, useQualityProfiles, useUpdateMedia } from '../lib/arr';
import { bytes } from '../lib/format';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Field, IconButton, Select, Tag, Toggle } from '../components/ui';
import { StatusBadge } from '../components/status';
import { Backdrop, Poster } from '../components/media';
import { Confirm, Sheet } from '../components/sheet';
import { InteractiveSearch } from '../components/interactive-search';
import { toast } from '../components/toast';
import { ActionBar, DetailSkeleton } from './series';

/** Book status: shape + word, never colour alone. */
export function bookStatus(b: Book): { tone: 'ok' | 'err' | 'info' | 'muted'; label: string } {
  const have = (b.statistics?.bookFileCount ?? 0) > 0;
  if (have) return { tone: 'ok', label: 'Downloaded' };
  const future = b.releaseDate ? new Date(b.releaseDate).getTime() > Date.now() : !b.releaseDate;
  if (future) return { tone: 'info', label: 'Upcoming' };
  if (!b.monitored) return { tone: 'muted', label: 'Unmonitored' };
  return { tone: 'err', label: 'Missing' };
}

export function AuthorPage() {
  const { iid = '', id = '0' } = useParams();
  const inst = useInstance(iid);
  const authorId = Number(id);
  const { data: a, isLoading, error } = useAuthor(iid, authorId);
  const books = useBooks(iid, authorId);
  const profiles = useQualityProfiles(iid, 'readarr');
  const update = useUpdateMedia(iid, 'readarr');
  const cmd = useCommand(iid, 'readarr');
  const monitor = useBookMonitor(iid, authorId);
  const [search, setSearch] = useState<Book | null>(null);
  const [edit, setEdit] = useState(false);
  const [del, setDel] = useState(false);

  /** Group by series when Readarr knows it; standalone books last. Newest first inside a group. */
  const groups = useMemo(() => {
    const m = new Map<string, Book[]>();
    for (const b of books.data ?? []) {
      const key = b.seriesTitle?.replace(/\s*#\d+.*$/, '') || '';
      m.set(key, [...(m.get(key) ?? []), b]);
    }
    for (const list of m.values()) list.sort((x, y) => (y.releaseDate ?? '').localeCompare(x.releaseDate ?? ''));
    return [...m.entries()].sort(([x], [y]) => (x === '' ? 1 : y === '' ? -1 : x.localeCompare(y)));
  }, [books.data]);

  if (error) return <><TopBar back title="Author" /><Page><p className="card p-4 text-sm text-err">■ {errorText(error)}</p></Page></>;
  if (isLoading || !a || !inst) return <DetailSkeleton />;
  const st = a.statistics;
  const profile = profiles.data?.find((p) => p.id === a.qualityProfileId)?.name;
  const actions = {
    monitored: a.monitored,
    onMonitor: () => update.mutate({ ...a, monitored: !a.monitored }),
    onSearch: () => cmd.mutate({ name: 'AuthorSearch', authorId: a.id, label: 'Searching all monitored books' }),
    onRefresh: () => cmd.mutate({ name: 'RefreshAuthor', authorId: a.id, label: 'Refresh & scan started' }),
    onEdit: () => setEdit(true),
    onDelete: () => setDel(true),
  };

  return (
    <div className="relative">
      <Backdrop src={coverUrl(inst, a.images, 'fanart')} />
      <TopBar back={`/library/${iid}`} title={<span className="lg:hidden">{a.authorName}</span>} />
      <Page className="relative">
        <div className="flex gap-4 lg:gap-8">
          <Poster src={coverUrl(inst, a.images, 'poster', 500)} alt={a.authorName} className="w-[116px] shrink-0 shadow-[var(--shadow)] lg:w-[220px]" style={{ viewTransitionName: `poster-${iid}-${a.id}` }} />
          <div className="min-w-0 flex-1 pt-1">
            <h1 className="text-2xl leading-tight font-bold tracking-tight break-words lg:text-4xl">{a.authorName}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-2 text-[13px] text-fg-2">
              {a.disambiguation && <span>{a.disambiguation} ·</span>}
              <span>{st?.totalBookCount ?? st?.bookCount ?? 0} books</span>
              {a.genres?.length ? <span>· {a.genres.slice(0, 2).join(', ')}</span> : null}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <StatusBadge tone={a.status === 'continuing' ? 'ok' : 'muted'} label={a.status === 'continuing' ? 'Active' : 'Ended'} size="sm" />
              {!a.monitored && <StatusBadge tone="muted" label="Unmonitored" size="sm" />}
            </div>
            <p className="mt-4 hidden max-w-2xl text-sm leading-relaxed text-fg-2 lg:block">{a.overview}</p>
            <ActionBar className="mt-5 hidden lg:flex" {...actions} />
          </div>
        </div>
        <ActionBar className="mt-5 lg:hidden" {...actions} />
        <p className="mt-4 text-sm leading-relaxed text-fg-2 lg:hidden">{a.overview}</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Tag><Gauge className="size-3.5" aria-hidden /> {profile ?? '…'}</Tag>
          <Tag><HardDrive className="size-3.5" aria-hidden /> {bytes(st?.sizeOnDisk)}</Tag>
          <Tag><BookOpen className="size-3.5" aria-hidden /> {st?.bookFileCount ?? 0}/{st?.bookCount ?? 0} books</Tag>
          <Tag className="max-w-full"><Folder className="size-3.5 shrink-0" aria-hidden /> <span className="truncate font-mono text-[11px]">{a.path}</span></Tag>
        </div>

        {books.error && <p className="card mt-6 p-4 text-sm text-err">■ {errorText(books.error)}</p>}
        {groups.map(([series, list]) => (
          <section key={series || 'standalone'}>
            <h2 className="mt-8 mb-3 text-[15px] font-semibold">{series ? `${series} series` : groups.length > 1 ? 'Standalone books' : 'Books'}</h2>
            <Card className="divide-y divide-line overflow-hidden">
              {list.map((b) => {
                const s = bookStatus(b);
                return (
                  <div key={b.id} className={clsx('flex items-center gap-3 px-3 py-2.5', !b.monitored && 'opacity-60')}>
                    <Poster src={coverUrl(inst, b.images, 'cover', 250)} alt={b.title} className="w-11 shrink-0 rounded-md" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold">{b.title}</div>
                      <div className="truncate text-[12px] text-fg-3">
                        {b.releaseDate?.slice(0, 4) ?? 'TBA'}
                        {b.seriesTitle && <span> · {b.seriesTitle}</span>}
                        {b.pageCount ? <span className="hidden sm:inline"> · {b.pageCount} pages</span> : null}
                      </div>
                      <div className="mt-1">
                        <StatusBadge tone={s.tone} label={s.tone === 'ok' && b.statistics?.sizeOnDisk ? `${s.label} · ${bytes(b.statistics.sizeOnDisk)}` : s.label} size="sm" />
                      </div>
                    </div>
                    <IconButton icon={Search} label={`Search ${b.title}`} onClick={() => cmd.mutate({ name: 'BookSearch', bookIds: [b.id], label: `Searching ${b.title}` })} />
                    <IconButton icon={Radar} label={`Interactive search ${b.title}`} onClick={() => setSearch(b)} />
                    <Toggle size="sm" checked={b.monitored} label={`Monitor ${b.title}`} onChange={(m) => monitor.mutate({ bookIds: [b.id], monitored: m })} />
                  </div>
                );
              })}
            </Card>
          </section>
        ))}
      </Page>
      <InteractiveSearch kind="readarr" instanceId={iid} params={search ? `bookId=${search.id}` : null} title={a.authorName} subtitle={search?.title} onClose={() => setSearch(null)} />
      <EditAuthorSheet open={edit} onClose={() => setEdit(false)} author={a} inst={inst} />
      <DeleteAuthor open={del} onClose={() => setDel(false)} inst={inst} author={a} />
    </div>
  );
}

function EditAuthorSheet({ open, onClose, author, inst }: { open: boolean; onClose: () => void; author: Author; inst: InstancePublic }) {
  const qps = useQualityProfiles(inst.id, 'readarr');
  const mps = useMetadataProfiles(inst.id);
  const update = useUpdateMedia(inst.id, 'readarr');
  const [qp, setQp] = useState(author.qualityProfileId);
  const [mp, setMp] = useState(author.metadataProfileId);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={`Edit ${author.authorName}`}
      size="sm"
      footer={
        <Button variant="primary" className="w-full" loading={update.isPending} onClick={() => update.mutate({ ...author, qualityProfileId: qp, metadataProfileId: mp }, { onSuccess: () => { toast.ok('Saved'); onClose(); } })}>
          Save
        </Button>
      }
    >
      <div className="space-y-4">
        <Field label="Quality profile">
          <Select value={qp} onChange={(e) => setQp(Number(e.target.value))}>
            {qps.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Field label="Metadata profile" hint="Which books and editions Readarr tracks.">
          <Select value={mp} onChange={(e) => setMp(Number(e.target.value))}>
            {mps.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
      </div>
    </Sheet>
  );
}

function DeleteAuthor({ open, onClose, inst, author }: { open: boolean; onClose: () => void; inst: InstancePublic; author: Author }) {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [files, setFiles] = useState(false);
  const del = useMutation({
    mutationFn: () => api(svc(inst.id, `/api/v1/author/${author.id}?deleteFiles=${files}&addImportListExclusion=false`), { method: 'DELETE' }),
    onSuccess: () => {
      toast.ok(`${author.authorName} deleted${files ? ' with files' : ''}`);
      qc.invalidateQueries({ queryKey: [inst.id, 'authors'] });
      nav(`/library/${inst.id}`, { replace: true });
    },
    onError: (e) => toast.err(errorText(e)),
  });
  return (
    <Confirm open={open} onClose={onClose} onConfirm={() => del.mutate()} loading={del.isPending} title={`Delete ${author.authorName}?`} confirmLabel={files ? 'Delete with files' : 'Delete'} danger>
      <p>Removes the author and their books from {inst.name}.</p>
      <label className="mt-4 flex items-center justify-between gap-4 rounded-xl border border-line bg-raised p-3">
        <span>
          <span className="block font-medium text-fg">Also delete files</span>
          <span className="text-[12px]">{bytes(author.statistics?.sizeOnDisk)} on disk. This cannot be undone.</span>
        </span>
        <Toggle checked={files} onChange={setFiles} label="Delete files" />
      </label>
    </Confirm>
  );
}
