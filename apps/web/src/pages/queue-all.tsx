import { useMemo } from 'react';
import { Link } from 'react-router';
import { useQueries } from '@tanstack/react-query';
import { Inbox, Lightbulb, OctagonX } from 'lucide-react';
import type { Author, Book, DlClientState, InstancePublic, QueueItem } from '@controlarr/shared';
import { fetchQueue, type ArrKind } from '../lib/arr';
import { TYPE_ACCENT, coverUrl, useInstancesOf } from '../lib/instances';
import { CLIENT_LABEL, barState, dlTone, joinQueue, useClients, whyStuck, type JoinedRow } from '../lib/clients';
import { api } from '../lib/api';
import { bytes, epCode, eta, speed, timeleft } from '../lib/format';
import { useOverview } from './home';
import { Page, TopBar } from '../components/shell';
import { Card, Empty, Skeleton } from '../components/ui';
import { StatusBadge } from '../components/status';
import { Poster, ProgressBar } from '../components/media';
import { ServiceIcon } from '../components/service-icon';

export { whyStuck, type StuckHint } from '../lib/clients';

/** Readarr queue items carry author/book (requested with includeAuthor/includeBook). */
type BookQueue = QueueItem & { authorId?: number; author?: Author; book?: Book };

function describe(inst: InstancePublic, item: QueueItem) {
  const q = item as BookQueue;
  const title = q.series?.title ?? q.movie?.title ?? q.artist?.artistName ?? q.author?.authorName ?? q.title;
  const sub = q.episode ? `${epCode(q.episode.seasonNumber, q.episode.episodeNumber)} · ${q.episode.title}` : q.movie ? String(q.movie.year) : (q.album?.title ?? q.book?.title ?? '');
  const to = q.seriesId ? `/library/${inst.id}/series/${q.seriesId}` : q.movieId ? `/library/${inst.id}/movie/${q.movieId}` : q.artistId ? `/library/${inst.id}/artist/${q.artistId}` : q.authorId ? `/library/${inst.id}/author/${q.authorId}` : undefined;
  return { title, sub, to };
}

/**
 * Every *arr queue item joined to its download-client item (qBittorrent, SABnzbd, NZBGet,
 * Transmission, Deluge), plus client downloads no app manages, with "why stuck?" hints.
 */
export function UnifiedQueue() {
  const arrs = useInstancesOf('sonarr', 'radarr', 'lidarr', 'readarr').list;
  const queues = useQueries({ queries: arrs.map((i) => ({ queryKey: [i.id, 'queue'], queryFn: () => fetchQueue(i.id, i.type as ArrKind), refetchInterval: 5000 })) });
  const clients = useClients();
  const states = useQueries({
    queries: (clients.data ?? []).map((c) => ({
      queryKey: ['dl', c.instanceId, 'items'],
      queryFn: () => api<DlClientState>(`/api/downloads/${c.instanceId}/items`),
      refetchInterval: 4000,
    })),
  });
  const { data: ov } = useOverview();

  const rows = useMemo(() => {
    const records = arrs.flatMap((inst, k) => (queues[k]?.data?.records ?? []).map((q) => ({ arr: inst, q, key: `${inst.id}-${q.id}` })));
    return joinQueue(
      records,
      states.map((s) => s.data).filter((s): s is DlClientState => Boolean(s)),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arrs, ...queues.map((q) => q.dataUpdatedAt), ...states.map((s) => s.dataUpdatedAt)]);

  const loading = queues.some((q) => q.isLoading) || clients.isLoading || states.some((s) => s.isLoading);
  if (loading) return <Skeleton className="h-60 rounded-[var(--radius-card)]" />;
  if (!rows.length) return <Empty icon={Inbox} title="Nothing in the queue">Sonarr, Radarr, Lidarr and your download clients have nothing downloading.</Empty>;
  return (
    <Card className="divide-y divide-line overflow-hidden">
      {rows.map((r) => (
        <QueueRow key={r.key} r={r} vpn={ov?.vpn.find((v) => v.coupling?.qbitInstanceId === r.match?.summary.instanceId) ?? ov?.vpn[0]} />
      ))}
    </Card>
  );
}

function QueueRow({ r, vpn }: { r: JoinedRow<InstancePublic>; vpn: Parameters<typeof whyStuck>[2] }) {
  const item = r.match?.item;
  const client = r.match?.summary;
  const failed = r.match?.failed;
  const d = r.arr && r.q ? describe(r.arr, r.q) : undefined;
  const title = d?.title ?? item?.name ?? '';
  const sub = d ? d.sub : client ? `${client.name} · ${item?.category ?? 'added manually'}` : '';
  const pct = item ? item.progress : r.q?.size ? 1 - r.q.sizeleft / r.q.size : 0;
  const tone = item ? dlTone(item) : undefined;
  const hint = whyStuck(r.q, r.match, vpn);
  const bq = r.q as BookQueue | undefined;
  const media = r.q?.series ?? r.q?.movie ?? r.q?.artist ?? bq?.author;
  const images = r.q?.album?.images?.length ? r.q.album.images : bq?.book?.images?.length ? bq.book.images : media?.images;
  const torrent = client ? client.protocol === 'torrent' : r.q?.protocol === 'torrent';
  const state = hint?.tone === 'err' || failed ? 'error' : hint?.tone === 'warn' ? 'warn' : item ? barState(item) : pct >= 1 ? 'done' : 'active';
  return (
    <div className="flex gap-3 p-3">
      {r.arr ? (
        <Poster src={coverUrl(r.arr, images, 'poster', 250)} alt={title} className="w-11 shrink-0 self-start rounded-lg" />
      ) : client ? (
        <div className="grid aspect-[2/3] w-11 shrink-0 place-items-center self-start rounded-lg bg-raised">
          <ServiceIcon type={client.type} size={30} />
        </div>
      ) : null}
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          {r.arr && <span className="inline-block size-1.5 shrink-0 rounded-full" style={{ background: TYPE_ACCENT[r.arr.type] }} aria-hidden />}
          {d?.to ? (
            <Link to={d.to} className="min-w-0 truncate text-sm font-semibold hover:underline">{title}</Link>
          ) : (
            <span className="min-w-0 truncate text-sm font-semibold">{title}</span>
          )}
        </div>
        <div className="truncate text-[12px] text-fg-3">
          {r.arr ? `${r.arr.name} · ` : ''}
          {sub}
          {r.q?.quality ? ` · ${r.q.quality.quality.name}` : ''}
          {r.arr && client ? ` · via ${client.name}` : r.arr && r.q?.downloadClient ? ` · via ${r.q.downloadClient}` : ''}
        </div>
        <ProgressBar value={pct} state={state} className="mt-2" height={5} />
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-fg-2">
          {failed ? <StatusBadge tone="err" label={`Failed in ${CLIENT_LABEL[client!.type]}`} icon={OctagonX} size="sm" /> : tone && <StatusBadge tone={tone.tone} label={tone.label} icon={tone.icon} size="sm" />}
          <span className="tabular">
            {(pct * 100).toFixed(pct < 1 ? 1 : 0)}%{item ? ` of ${bytes(item.size)}` : r.q ? ` of ${bytes(r.q.size)}` : ''}
          </span>
          {item && item.dlSpeed > 0 && <span className="tabular">↓ {speed(item.dlSpeed)}</span>}
          {(item ? item.progress < 1 : true) && <span className="tabular">ETA {item && item.eta >= 0 ? eta(item.eta) : timeleft(r.q?.timeleft)}</span>}
          {torrent && item?.seeds !== undefined && <span className="tabular">{item.seeds} seeds</span>}
        </div>
        {hint && (
          <p className={`mt-2 flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 text-[12.5px] ${hint.tone === 'err' ? 'bg-err/10 text-err' : hint.tone === 'warn' ? 'bg-warn/10 text-fg' : 'bg-info/10 text-fg-2'}`}>
            <Lightbulb className={`mt-0.5 size-3.5 shrink-0 ${hint.tone === 'warn' ? 'text-warn' : ''}`} aria-hidden />
            <span className="min-w-0 break-words">
              <b>{hint.tone === 'err' ? '■ Why stuck: ' : hint.tone === 'warn' ? '▲ Why stuck: ' : '◆ '}</b>
              {hint.text}
            </span>
          </p>
        )}
      </div>
    </div>
  );
}

/** Standalone page (More → Queue · all apps). */
export function UnifiedQueuePage() {
  return (
    <>
      <TopBar title="Queue · all apps" back="/more" />
      <Page>
        <UnifiedQueue />
      </Page>
    </>
  );
}
