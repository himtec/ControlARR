import { useState } from 'react';
import { useParams } from 'react-router';
import { Star, Gauge, HardDrive, Folder, Clapperboard } from 'lucide-react';
import type { InstancePublic, Movie } from '@controlarr/shared';
import { errorText } from '../lib/api';
import { coverUrl, useInstance } from '../lib/instances';
import { useCommand, useMovie, useQualityProfiles, useUpdateMedia } from '../lib/arr';
import { bytes, dateShort, runtime } from '../lib/format';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Field, Row, Select, Tag } from '../components/ui';
import { StatusBadge } from '../components/status';
import { Backdrop, Poster } from '../components/media';
import { Sheet } from '../components/sheet';
import { InteractiveSearch } from '../components/interactive-search';
import { toast } from '../components/toast';
import { ActionBar, DeleteMedia, DetailSkeleton } from './series';
import { movieStatus } from './library';

export function MoviePage() {
  const { iid = '', id = '0' } = useParams();
  const inst = useInstance(iid);
  const { data: m, isLoading, error } = useMovie(iid, Number(id));
  const profiles = useQualityProfiles(iid);
  const update = useUpdateMedia(iid, 'radarr');
  const cmd = useCommand(iid);
  const [search, setSearch] = useState(false);
  const [edit, setEdit] = useState(false);
  const [del, setDel] = useState(false);

  if (error) return <><TopBar back title="Movie" /><Page><p className="card p-4 text-sm text-err">■ {errorText(error)}</p></Page></>;
  if (isLoading || !m || !inst) return <DetailSkeleton />;
  const st = movieStatus(m);
  const profile = profiles.data?.find((p) => p.id === m.qualityProfileId)?.name;
  const rating = m.ratings?.imdb?.value ?? m.ratings?.tmdb?.value;
  const f = m.movieFile;
  const actions = {
    monitored: m.monitored,
    onMonitor: () => update.mutate({ ...m, monitored: !m.monitored }),
    onSearch: () => cmd.mutate({ name: 'MoviesSearch', movieIds: [m.id], label: 'Automatic search started' }),
    onInteractive: () => setSearch(true),
    onRefresh: () => cmd.mutate({ name: 'RefreshMovie', movieIds: [m.id], label: 'Refresh & scan started' }),
    onEdit: () => setEdit(true),
    onDelete: () => setDel(true),
  };

  return (
    <div className="relative">
      <Backdrop src={coverUrl(inst, m.images, 'fanart')} />
      <TopBar back={`/library/${iid}`} title={<span className="lg:hidden">{m.title}</span>} />
      <Page className="relative">
        <div className="flex gap-4 lg:gap-8">
          <Poster src={coverUrl(inst, m.images, 'poster', 500)} alt={m.title} className="w-[116px] shrink-0 shadow-[var(--shadow)] lg:w-[220px]" style={{ viewTransitionName: `poster-${iid}-${m.id}` }} />
          <div className="min-w-0 flex-1 pt-1">
            <h1 className="text-2xl leading-tight font-bold tracking-tight lg:text-4xl">{m.title}</h1>
            <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-fg-2">
              <span>{m.year}</span>
              {m.runtime ? <>·<span>{runtime(m.runtime)}</span></> : null}
              {m.studio && <>·<span>{m.studio}</span></>}
              {m.certification && <Tag>{m.certification}</Tag>}
              {rating ? (
                <span className="inline-flex items-center gap-1">
                  <Star className="size-3.5 fill-current text-warn" aria-hidden /> {rating.toFixed(1)}
                </span>
              ) : null}
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              <StatusBadge tone={st.tone} label={st.tone === 'ok' ? `Downloaded · ${st.label}` : st.label} size="sm" />
              {!m.monitored && st.tone !== 'muted' && <StatusBadge tone="muted" label="Unmonitored" size="sm" />}
            </div>
            <p className="mt-4 hidden max-w-2xl text-sm leading-relaxed text-fg-2 lg:block">{m.overview}</p>
            <ActionBar className="mt-5 hidden lg:flex" {...actions} />
          </div>
        </div>
        <ActionBar className="mt-5 lg:hidden" {...actions} />
        <p className="mt-4 text-sm leading-relaxed text-fg-2 lg:hidden">{m.overview}</p>

        <div className="mt-5 flex flex-wrap gap-2">
          <Tag><Gauge className="size-3.5" aria-hidden /> {profile ?? '…'}</Tag>
          <Tag><HardDrive className="size-3.5" aria-hidden /> {bytes(m.sizeOnDisk)}</Tag>
          <Tag className="max-w-full"><Folder className="size-3.5 shrink-0" aria-hidden /> <span className="truncate font-mono text-[11px]">{m.path}</span></Tag>
          {m.genres?.map((g) => <Tag key={g}>{g}</Tag>)}
        </div>

        <div className="mt-8 grid gap-4 lg:grid-cols-2">
          <Card className="p-4">
            <h2 className="mb-1 flex items-center gap-2 text-[14px] font-semibold"><Clapperboard className="size-4 text-accent" /> Release dates</h2>
            <div className="divide-y divide-line">
              <Row label="In cinemas">{dateShort(m.inCinemas)}</Row>
              <Row label="Digital">{dateShort(m.digitalRelease)}</Row>
              <Row label="Physical">{dateShort(m.physicalRelease)}</Row>
              <Row label="Minimum availability">{m.minimumAvailability ?? '—'}</Row>
            </div>
          </Card>
          <Card className="p-4">
            <h2 className="mb-1 text-[14px] font-semibold">File</h2>
            {f ? (
              <div className="divide-y divide-line">
                <Row label="Quality">{f.quality.quality.name}</Row>
                <Row label="Size">{bytes(f.size)}</Row>
                <Row label="Video">{[f.mediaInfo?.videoCodec, f.mediaInfo?.resolution, f.mediaInfo?.videoDynamicRangeType].filter(Boolean).join(' · ') || '—'}</Row>
                <Row label="Audio">{[f.mediaInfo?.audioCodec, f.mediaInfo?.audioChannels, f.mediaInfo?.audioLanguages].filter(Boolean).join(' · ') || '—'}</Row>
                <Row label="Subtitles">{f.mediaInfo?.subtitles || '—'}</Row>
              </div>
            ) : (
              <p className="py-2 text-sm text-fg-3">◌ No file yet. Use Search or Interactive.</p>
            )}
          </Card>
        </div>
      </Page>
      <InteractiveSearch instanceId={iid} params={search ? `movieId=${m.id}` : null} title={m.title} subtitle={String(m.year)} onClose={() => setSearch(false)} />
      <EditMovieSheet open={edit} onClose={() => setEdit(false)} movie={m} inst={inst} />
      <DeleteMedia open={del} onClose={() => setDel(false)} inst={inst} kind="movie" id={m.id} title={m.title} size={m.sizeOnDisk} />
    </div>
  );
}

function EditMovieSheet({ open, onClose, movie, inst }: { open: boolean; onClose: () => void; movie: Movie; inst: InstancePublic }) {
  const profiles = useQualityProfiles(inst.id);
  const update = useUpdateMedia(inst.id, 'radarr');
  const [qp, setQp] = useState(movie.qualityProfileId);
  const [avail, setAvail] = useState(movie.minimumAvailability ?? 'released');
  return (
    <Sheet
      open={open}
      onClose={onClose}
      title={`Edit ${movie.title}`}
      size="sm"
      footer={
        <Button variant="primary" className="w-full" loading={update.isPending} onClick={() => update.mutate({ ...movie, qualityProfileId: qp, minimumAvailability: avail }, { onSuccess: () => { toast.ok('Saved'); onClose(); } })}>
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
        <Field label="Minimum availability" hint="When Radarr starts looking for a release.">
          <Select value={avail} onChange={(e) => setAvail(e.target.value as 'released')}>
            <option value="announced">Announced</option>
            <option value="inCinemas">In cinemas</option>
            <option value="released">Released</option>
          </Select>
        </Field>
      </div>
    </Sheet>
  );
}
