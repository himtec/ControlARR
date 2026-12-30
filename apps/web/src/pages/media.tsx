import { useState } from 'react';
import { Link } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MonitorPlay, Pause, Play, RefreshCw, Square, Users, Gauge, Loader } from 'lucide-react';
import type { MediaServerSummary, MediaSession } from '@controlarr/shared';
import { api, errorText } from '../lib/api';
import { relative } from '../lib/format';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Empty, Field, Input, SectionTitle, Skeleton, Tag } from '../components/ui';
import { StatusBadge } from '../components/status';
import { Poster, ProgressBar } from '../components/media';
import { Confirm } from '../components/sheet';
import { ServiceIcon } from '../components/service-icon';
import { toast } from '../components/toast';
import { useInstancesOf } from '../lib/instances';
import { TautulliSection, stopViaTautulli } from './tautulli';

export function useMediaServers(enabled = true) {
  return useQuery({ queryKey: ['media'], queryFn: () => api<MediaServerSummary[]>('/api/media'), refetchInterval: 5000, enabled });
}

const DECISION = {
  direct: { tone: 'ok' as const, label: 'Direct play' },
  copy: { tone: 'info' as const, label: 'Direct stream' },
  transcode: { tone: 'warn' as const, label: 'Transcode' },
};

export function SessionCard({ s, onStop }: { s: MediaSession; onStop?: (s: MediaSession) => void }) {
  const d = DECISION[s.decision];
  return (
    <div className="card flex gap-3 p-3">
      <Poster src={s.image} alt={s.title} className="w-[64px] shrink-0 self-start rounded-lg" />
      <div className="min-w-0 flex-1">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="truncate text-sm font-semibold">{s.title}</div>
            {s.subtitle && <div className="truncate text-[12px] text-fg-3">{s.subtitle}</div>}
          </div>
          {onStop && s.stopId && (
            <button onClick={() => onStop(s)} aria-label={`Stop ${s.user}'s stream`} className="press -mt-1 -mr-1 grid size-8 shrink-0 place-items-center rounded-lg text-fg-3 hover:bg-raised hover:text-err">
              <Square className="size-4" />
            </button>
          )}
        </div>
        <ProgressBar value={s.progress} state={s.state === 'paused' ? 'paused' : 'active'} height={4} className="mt-2" />
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[12px]">
          <StatusBadge
            tone={s.state === 'playing' ? 'accent' : s.state === 'buffering' ? 'info' : 'muted'}
            icon={s.state === 'playing' ? Play : s.state === 'buffering' ? Loader : Pause}
            label={s.state === 'playing' ? 'Playing' : s.state === 'buffering' ? 'Buffering' : 'Paused'}
            size="sm"
          />
          <StatusBadge tone={d.tone} label={s.transcodeReason ? `${d.label} · ${s.transcodeReason}` : d.label} size="sm" />
          <Tag><Users className="size-3" />{s.user}</Tag>
          <Tag>{s.device}</Tag>
          {s.quality && <Tag mono>{s.quality}</Tag>}
          {s.bandwidthKbps ? <Tag mono><Gauge className="size-3" />{(s.bandwidthKbps / 1000).toFixed(1)} Mbps</Tag> : null}
        </div>
      </div>
    </div>
  );
}

export function MediaPage() {
  const qc = useQueryClient();
  const { data, isLoading } = useMediaServers();
  const tautulli = useInstancesOf('tautulli').list[0];
  const hasPlex = useInstancesOf('plex').list.length > 0;
  const [stopping, setStopping] = useState<MediaSession | null>(null);
  const [reason, setReason] = useState('Stopped by the server admin');
  const stop = useMutation({
    mutationFn: async (s: MediaSession): Promise<'direct' | 'tautulli'> => {
      try {
        await api(`/api/media/${s.instanceId}/stop`, { body: { stopId: s.stopId, reason } });
        return 'direct';
      } catch (err) {
        // Plex refused (no Plex Pass / token scope): try Tautulli, which matches by session key.
        if (s.server !== 'plex' || !tautulli) throw err;
        await stopViaTautulli(tautulli.id, { sessionKey: s.id, message: reason });
        return 'tautulli';
      }
    },
    onSuccess: (via) => {
      toast.ok(via === 'tautulli' ? `Stream stopped via ${tautulli?.name ?? 'Tautulli'}` : 'Stream stopped');
      setStopping(null);
      qc.invalidateQueries({ queryKey: ['media'] });
      qc.invalidateQueries({ queryKey: ['tautulli'] });
    },
    onError: (e) => toast.err(errorText(e)),
  });
  const scan = useMutation({
    mutationFn: (v: { id: string; libraryId?: string; label: string }) => api(`/api/media/${v.id}/scan`, { body: v.libraryId ? { libraryId: v.libraryId } : {} }),
    onSuccess: (_d, v) => toast.ok(`Scanning ${v.label}`),
    onError: (e) => toast.err(errorText(e)),
  });

  return (
    <>
      <TopBar back="/more" title="Now playing" />
      <Page className="space-y-8">
        {isLoading && <Skeleton className="h-48 rounded-[var(--radius-card)]" />}
        {data && !data.length && !tautulli && (
          <Empty icon={MonitorPlay} title="No media server connected" action={<Link to="/settings"><Button variant="primary">Add Plex or Jellyfin</Button></Link>} />
        )}
        {data?.map((m) => (
          <section key={m.instanceId}>
            <SectionTitle
              action={
                <Button size="sm" variant="ghost" icon={RefreshCw} loading={scan.isPending && scan.variables?.id === m.instanceId && !scan.variables.libraryId} onClick={() => scan.mutate({ id: m.instanceId, label: `all ${m.name} libraries` })}>
                  Scan all
                </Button>
              }
            >
              <span className="inline-flex items-center gap-2.5">
                <ServiceIcon type={m.server} size={28} />
                {m.name}
                {m.version && <span className="text-[12px] font-normal text-fg-3">v{m.version}</span>}
                {!m.reachable && <StatusBadge tone="err" label="Unreachable" size="sm" />}
              </span>
            </SectionTitle>
            {m.error && <p className="card mb-3 p-3 text-sm text-err">■ {m.error}</p>}
            {m.reachable && (
              <>
                <h3 className="mb-2 text-[13px] font-semibold text-fg-2">
                  {m.sessions.length ? `${m.sessions.length} stream${m.sessions.length > 1 ? 's' : ''}` : 'Nobody is watching'}
                  {m.sessions.some((s) => s.decision === 'transcode') && <span className="ml-2 text-warn">▲ {m.sessions.filter((s) => s.decision === 'transcode').length} transcoding</span>}
                </h3>
                <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                  {m.sessions.map((s) => <SessionCard key={s.id} s={s} onStop={setStopping} />)}
                </div>
                {m.recent.length > 0 && (
                  <>
                    <h3 className="mt-6 mb-2 text-[13px] font-semibold text-fg-2">Recently added</h3>
                    <div className="scrollbar-none -mx-4 flex gap-3 overflow-x-auto px-4 lg:-mx-8 lg:px-8">
                      {m.recent.map((r) => (
                        <div key={r.id} className="w-[110px] shrink-0">
                          <Poster src={r.image} alt={r.title}>
                            <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 to-transparent px-2 pt-6 pb-1.5 text-[11px] font-semibold text-white">{relative(r.addedAt)}</span>
                          </Poster>
                          <div className="mt-2 truncate text-[13px] font-semibold">{r.title}</div>
                          {r.subtitle && <div className="truncate text-[12px] text-fg-3">{r.subtitle}</div>}
                        </div>
                      ))}
                    </div>
                  </>
                )}
                {m.libraries.length > 0 && (
                  <>
                    <h3 className="mt-6 mb-2 text-[13px] font-semibold text-fg-2">Libraries</h3>
                    <Card className="divide-y divide-line">
                      {m.libraries.map((l) => (
                        <div key={l.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                          <span>
                            {l.title} <span className="text-[12px] text-fg-3">· {l.type}</span>
                          </span>
                          <Button size="sm" variant="ghost" icon={RefreshCw} loading={scan.isPending && scan.variables?.libraryId === l.id} onClick={() => scan.mutate({ id: m.instanceId, libraryId: l.id, label: l.title })}>
                            Scan
                          </Button>
                        </div>
                      ))}
                    </Card>
                  </>
                )}
              </>
            )}
          </section>
        ))}
        <TautulliSection showStreams={!hasPlex} />
      </Page>
      <Confirm open={Boolean(stopping)} onClose={() => setStopping(null)} onConfirm={() => stopping && stop.mutate(stopping)} loading={stop.isPending} danger title={`Stop ${stopping?.user}'s stream?`} confirmLabel="Stop stream">
        <p className="mb-3">
          {stopping?.title} on {stopping?.device}. {stopping?.server === 'plex' ? `Plex needs Plex Pass to stop streams remotely.${tautulli ? ` If Plex refuses, ControlARR tries ${tautulli.name}.` : ''}` : ''}
        </p>
        <Field label="Message shown to the viewer">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </Confirm>
    </>
  );
}
