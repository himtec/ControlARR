import { useMemo, useState } from 'react';
import { useParams } from 'react-router';
import clsx from 'clsx';
import { Disc3, Folder, Gauge, HardDrive, Radar, Search } from 'lucide-react';
import type { Album, Artist, InstancePublic } from '@controlarr/shared';
import { errorText } from '../lib/api';
import { coverUrl, useInstance } from '../lib/instances';
import { useAlbumMonitor, useAlbums, useArtist, useCommand, useMetadataProfiles, useQualityProfiles, useUpdateMedia } from '../lib/arr';
import { bytes } from '../lib/format';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Field, IconButton, Select, Tag, Toggle } from '../components/ui';
import { StatusBadge } from '../components/status';
import { Backdrop, Poster, Ring } from '../components/media';
import { Sheet } from '../components/sheet';
import { InteractiveSearch } from '../components/interactive-search';
import { toast } from '../components/toast';
import { ActionBar, DeleteMedia, DetailSkeleton } from './series';

const TYPE_ORDER = ['Album', 'EP', 'Single', 'Broadcast', 'Other'];

export function ArtistPage() {
  const { iid = '', id = '0' } = useParams();
  const inst = useInstance(iid);
  const artistId = Number(id);
  const { data: a, isLoading, error } = useArtist(iid, artistId);
  const albums = useAlbums(iid, artistId);
  const profiles = useQualityProfiles(iid, 'lidarr');
  const update = useUpdateMedia(iid, 'lidarr');
  const cmd = useCommand(iid, 'lidarr');
  const monitor = useAlbumMonitor(iid, artistId);
  const [search, setSearch] = useState<Album | null>(null);
  const [edit, setEdit] = useState(false);
  const [del, setDel] = useState(false);

  const groups = useMemo(() => {
    const m = new Map<string, Album[]>();
    for (const al of albums.data ?? []) {
      const t = TYPE_ORDER.includes(al.albumType ?? '') ? al.albumType! : 'Other';
      m.set(t, [...(m.get(t) ?? []), al]);
    }
    for (const list of m.values()) list.sort((x, y) => (y.releaseDate ?? '').localeCompare(x.releaseDate ?? ''));
    return TYPE_ORDER.filter((t) => m.has(t)).map((t) => [t, m.get(t)!] as const);
  }, [albums.data]);

  if (error) return <><TopBar back title="Artist" /><Page><p className="card p-4 text-sm text-err">■ {errorText(error)}</p></Page></>;
  if (isLoading || !a || !inst) return <DetailSkeleton />;
  const st = a.statistics;
  const profile = profiles.data?.find((p) => p.id === a.qualityProfileId)?.name;

  return (
    <div className="relative">
      <Backdrop src={coverUrl(inst, a.images, 'fanart')} />
      <TopBar back={`/library/${iid}`} title={<span className="lg:hidden">{a.artistName}</span>} />
      <Page className="relative">
        <div className="flex gap-4 lg:gap-8">
          <Poster src={coverUrl(inst, a.images, 'poster', 500)} alt={a.artistName} className="w-[116px] shrink-0 shadow-[var(--shadow)] lg:w-[220px]" style={{ viewTransitionName: `poster-${iid}-${a.id}` }} />
          <div className="min-w-0 flex-1 pt-1">
            <h1 className="text-2xl leading-tight font-bold tracking-tight lg:text-4xl">{a.artistName}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-2 text-[13px] text-fg-2">
              {a.artistType && <span>{a.artistType}</span>}
              {a.disambiguation && <>·<span>{a.disambiguation}</span></>}
              <span>· {st?.albumCount ?? 0} releases</span>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <StatusBadge tone={a.status === 'continuing' ? 'ok' : 'muted'} label={a.status === 'continuing' ? 'Active' : 'Ended'} size="sm" />
              {!a.monitored && <StatusBadge tone="muted" label="Unmonitored" size="sm" />}
            </div>
            <p className="mt-4 hidden max-w-2xl text-sm leading-relaxed text-fg-2 lg:block">{a.overview}</p>
            <ActionBar
              className="mt-5 hidden lg:flex"
              monitored={a.monitored}
              onMonitor={() => update.mutate({ ...a, monitored: !a.monitored })}
              onSearch={() => cmd.mutate({ name: 'ArtistSearch', artistId: a.id, label: 'Searching all monitored albums' })}
              onRefresh={() => cmd.mutate({ name: 'RefreshArtist', artistId: a.id, label: 'Refresh & scan started' })}
              onEdit={() => setEdit(true)}
              onDelete={() => setDel(true)}
            />
          </div>
        </div>
        <ActionBar
          className="mt-5 lg:hidden"
          monitored={a.monitored}
          onMonitor={() => update.mutate({ ...a, monitored: !a.monitored })}
          onSearch={() => cmd.mutate({ name: 'ArtistSearch', artistId: a.id, label: 'Searching all monitored albums' })}
          onRefresh={() => cmd.mutate({ name: 'RefreshArtist', artistId: a.id, label: 'Refresh & scan started' })}
          onEdit={() => setEdit(true)}
          onDelete={() => setDel(true)}
        />
        <p className="mt-4 text-sm leading-relaxed text-fg-2 lg:hidden">{a.overview}</p>
        <div className="mt-5 flex flex-wrap gap-2">
          <Tag><Gauge className="size-3.5" aria-hidden /> {profile ?? '…'}</Tag>
          <Tag><HardDrive className="size-3.5" aria-hidden /> {bytes(st?.sizeOnDisk)}</Tag>
          <Tag><Disc3 className="size-3.5" aria-hidden /> {st?.trackFileCount ?? 0}/{st?.trackCount ?? 0} tracks</Tag>
          <Tag className="max-w-full"><Folder className="size-3.5 shrink-0" aria-hidden /> <span className="truncate font-mono text-[11px]">{a.path}</span></Tag>
        </div>

        {groups.map(([type, list]) => (
          <section key={type}>
            <h2 className="mt-8 mb-3 text-[15px] font-semibold">{type === 'Album' ? 'Albums' : `${type}s`}</h2>
            <Card className="divide-y divide-line overflow-hidden">
              {list.map((al) => {
                const s = al.statistics;
                const have = s?.trackFileCount ?? 0;
                const total = s?.totalTrackCount ?? 0;
                const future = al.releaseDate ? new Date(al.releaseDate).getTime() > Date.now() : false;
                return (
                  <div key={al.id} className={clsx('flex items-center gap-3 px-3 py-2.5', !al.monitored && 'opacity-60')}>
                    <Poster src={coverUrl(inst, al.images, 'cover', 250)} alt={al.title} className="w-14 shrink-0 rounded-lg !aspect-square" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold">{al.title}</div>
                      <div className="text-[12px] text-fg-3">
                        {al.releaseDate?.slice(0, 4) ?? 'TBA'} · {have}/{total} tracks<span className="hidden sm:inline"> · {bytes(s?.sizeOnDisk)}</span>
                        {future && <span className="text-info"> · ◆ Upcoming</span>}
                        {!future && have < total && al.monitored && <span className="text-err"> · ■ {total - have} missing</span>}
                      </div>
                    </div>
                    <span className="hidden sm:block">
                      <Ring value={total ? have / total : 0} size={30} stroke={3} tone={have < total ? 'warn' : 'ok'} />
                    </span>
                    <IconButton icon={Search} label={`Search ${al.title}`} onClick={() => cmd.mutate({ name: 'AlbumSearch', albumIds: [al.id], label: `Searching ${al.title}` })} />
                    <IconButton icon={Radar} label={`Interactive search ${al.title}`} onClick={() => setSearch(al)} />
                    <Toggle size="sm" checked={al.monitored} label={`Monitor ${al.title}`} onChange={(m) => monitor.mutate({ albumIds: [al.id], monitored: m })} />
                  </div>
                );
              })}
            </Card>
          </section>
        ))}
      </Page>
      <InteractiveSearch kind="lidarr" instanceId={iid} params={search ? `albumId=${search.id}` : null} title={a.artistName} subtitle={search?.title} onClose={() => setSearch(null)} />
      <EditArtistSheet open={edit} onClose={() => setEdit(false)} artist={a} inst={inst} />
      <DeleteMedia open={del} onClose={() => setDel(false)} inst={inst} kind="artist" id={a.id} title={a.artistName} size={st?.sizeOnDisk} />
    </div>
  );
}

function EditArtistSheet({ open, onClose, artist, inst }: { open: boolean; onClose: () => void; artist: Artist; inst: InstancePublic }) {
  const qps = useQualityProfiles(inst.id, 'lidarr');
  const mps = useMetadataProfiles(inst.id);
  const update = useUpdateMedia(inst.id, 'lidarr');
  const [qp, setQp] = useState(artist.qualityProfileId);
  const [mp, setMp] = useState(artist.metadataProfileId);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={`Edit ${artist.artistName}`}
      size="sm"
      footer={
        <Button variant="primary" className="w-full" loading={update.isPending} onClick={() => update.mutate({ ...artist, qualityProfileId: qp, metadataProfileId: mp }, { onSuccess: () => { toast.ok('Saved'); onClose(); } })}>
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
        <Field label="Metadata profile" hint="Which release types (albums, EPs, singles) Lidarr tracks.">
          <Select value={mp} onChange={(e) => setMp(Number(e.target.value))}>
            {mps.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
      </div>
    </Sheet>
  );
}
