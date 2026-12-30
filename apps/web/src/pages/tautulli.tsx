/** Tautulli on the Now playing page: stream counts, home stats, play history, stop via Tautulli. */
import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftRight, Clapperboard, Gauge, History as HistoryIcon, MonitorPlay, Play, Shuffle, Users, Wifi } from 'lucide-react';
import type { MediaSession, TautulliStat, TautulliSummary } from '@controlarr/shared';
import { api, errorText } from '../lib/api';
import { duration, mbps, useTautulli, useTautulliHistory } from '../lib/requests';
import { relative } from '../lib/format';
import { Button, Card, Field, Input, SectionTitle } from '../components/ui';
import { StatusBadge } from '../components/status';
import { Poster } from '../components/media';
import { Confirm } from '../components/sheet';
import { ServiceIcon } from '../components/service-icon';
import { toast } from '../components/toast';
import { SessionCard } from './media';

const DECISION = {
  direct: { tone: 'ok' as const, label: 'Direct play', icon: Play },
  copy: { tone: 'info' as const, label: 'Direct stream', icon: ArrowLeftRight },
  transcode: { tone: 'warn' as const, label: 'Transcode', icon: Shuffle },
};

/** Stop a Plex session through Tautulli (matches by session key = Plex sessionKey). */
export function stopViaTautulli(tautulliId: string, b: { sessionId?: string; sessionKey?: string; message: string }) {
  return api(`/api/tautulli/${tautulliId}/terminate`, { body: b });
}

export function TautulliSection({ showStreams }: { showStreams: boolean }) {
  const { data } = useTautulli();
  if (!data?.length) return null;
  return (
    <>
      {data.map((t) => (
        <TautulliBlock key={t.instanceId} t={t} showStreams={showStreams} />
      ))}
    </>
  );
}

function Tile({ icon: Icon, label, value, tone }: { icon: typeof Play; label: string; value: string | number; tone?: string }) {
  return (
    <div className="card min-w-0 p-3">
      <div className="flex items-center gap-1.5 text-[12px] text-fg-3">
        <Icon className={`size-3.5 shrink-0 ${tone ?? ''}`} aria-hidden />
        <span className="truncate">{label}</span>
      </div>
      <div className="tabular mt-1 truncate text-lg font-semibold">{value}</div>
    </div>
  );
}

function TautulliBlock({ t, showStreams }: { t: TautulliSummary; showStreams: boolean }) {
  const qc = useQueryClient();
  const [stopping, setStopping] = useState<MediaSession | null>(null);
  const [reason, setReason] = useState('Stopped by the server admin');
  const stop = useMutation({
    mutationFn: (s: MediaSession) => stopViaTautulli(t.instanceId, { sessionId: s.stopId, message: reason }),
    onSuccess: () => {
      toast.ok('Stream stopped');
      setStopping(null);
      qc.invalidateQueries({ queryKey: ['tautulli'] });
      qc.invalidateQueries({ queryKey: ['media'] });
    },
    onError: (e) => toast.err(errorText(e)),
  });
  const a = t.activity;
  return (
    <section>
      <SectionTitle>
        <span className="inline-flex items-center gap-2.5">
          <ServiceIcon type="tautulli" size={28} />
          {t.name}
          {!t.reachable && <StatusBadge tone="err" label="Unreachable" size="sm" />}
          {t.reachable && t.plexConnected === false && <StatusBadge tone="warn" label="Plex not connected" size="sm" />}
        </span>
      </SectionTitle>
      {t.error && <p className="card mb-3 p-3 text-sm text-err">■ {t.error}</p>}
      {a && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Tile icon={MonitorPlay} label="Streams" value={a.streams} tone="text-accent" />
            <Tile icon={DECISION.direct.icon} label="Direct play" value={a.directPlay} tone="text-ok" />
            <Tile icon={DECISION.copy.icon} label="Direct stream" value={a.directStream} tone="text-info" />
            <Tile icon={DECISION.transcode.icon} label="Transcoding" value={a.transcode} tone="text-warn" />
          </div>
          {a.bandwidth ? (
            <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] text-fg-3">
              <span className="inline-flex items-center gap-1"><Gauge className="size-3.5" aria-hidden /> {mbps(a.bandwidth)} total</span>
              {a.lanBandwidth !== undefined && <span>LAN {mbps(a.lanBandwidth)}</span>}
              {a.wanBandwidth !== undefined && <span className="inline-flex items-center gap-1"><Wifi className="size-3.5" aria-hidden /> Remote {mbps(a.wanBandwidth)}</span>}
            </p>
          ) : null}
          {showStreams && a.sessions.length > 0 && (
            <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
              {a.sessions.map((s) => <SessionCard key={s.id} s={s} onStop={setStopping} />)}
            </div>
          )}
        </>
      )}
      {t.stats.length > 0 && (
        <>
          <h3 className="mt-6 mb-2 text-[13px] font-semibold text-fg-2">Last 30 days</h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {t.stats.map((s) => <StatCard key={s.id} s={s} />)}
          </div>
        </>
      )}
      {t.reachable && <RecentPlays iid={t.instanceId} />}
      <Confirm open={Boolean(stopping)} onClose={() => setStopping(null)} onConfirm={() => stopping && stop.mutate(stopping)} loading={stop.isPending} danger title={`Stop ${stopping?.user}'s stream?`} confirmLabel="Stop stream">
        <p className="mb-3">{stopping?.title} on {stopping?.device}. Tautulli asks Plex to stop it; Plex needs Plex Pass for this.</p>
        <Field label="Message shown to the viewer">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
      </Confirm>
    </section>
  );
}

const UNIT = { plays: 'plays', users: 'viewers', streams: 'streams' } as const;

function StatCard({ s }: { s: TautulliStat }) {
  const Icon = s.id === 'top_users' ? Users : s.id === 'most_concurrent' ? MonitorPlay : Clapperboard;
  return (
    <Card className="min-w-0 p-3">
      <div className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold">
        <Icon className="size-4 shrink-0 text-fg-3" aria-hidden />
        <span className="truncate">{s.title}</span>
      </div>
      <ol className="space-y-1.5">
        {s.rows.map((r, i) => (
          <li key={i} className="flex min-w-0 items-center gap-2 text-[13px]">
            <span className="tabular w-4 shrink-0 text-right text-[12px] text-fg-3">{i + 1}</span>
            <span className="min-w-0 flex-1 truncate">
              {r.title}
              {r.subtitle && <span className="text-fg-3"> · {r.subtitle}</span>}
            </span>
            <span className="tabular shrink-0 text-[12px] text-fg-2">
              {r.count ?? '—'} {UNIT[s.unit]}
              {r.duration ? <span className="hidden text-fg-3 sm:inline"> · {duration(r.duration)}</span> : null}
            </span>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function RecentPlays({ iid }: { iid: string }) {
  const [length, setLength] = useState(10);
  const { data, error, isFetching } = useTautulliHistory(iid, length);
  if (error) return <p className="card mt-6 p-3 text-sm text-err">■ {errorText(error)}</p>;
  if (!data?.items.length) return null;
  return (
    <>
      <h3 className="mt-6 mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-fg-2">
        <HistoryIcon className="size-3.5" aria-hidden /> Recent plays
      </h3>
      <Card className="divide-y divide-line overflow-hidden">
        {data.items.map((h) => {
          const d = DECISION[h.decision];
          return (
            <div key={h.id} className="flex min-w-0 items-center gap-3 px-3 py-2.5">
              <Poster src={h.image} alt={h.title} className="w-9 shrink-0 rounded-md" />
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm font-semibold">{h.title}</div>
                <div className="truncate text-[12px] text-fg-3">{[h.subtitle, h.user, h.player].filter(Boolean).join(' · ')}</div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <StatusBadge tone={d.tone} icon={d.icon} label={d.label} size="sm" />
                  <span className="text-[12px] text-fg-3">{h.watched ? '● Watched' : `◌ ${Math.round(h.percent ?? 0)}%`}</span>
                </div>
              </div>
              <div className="shrink-0 text-right text-[12px] text-fg-3">
                <div>{relative(h.date)}</div>
                <div className="tabular">{duration(h.duration)}</div>
              </div>
            </div>
          );
        })}
      </Card>
      {data.total > data.items.length && (
        <div className="mt-3 flex justify-center">
          <Button size="sm" loading={isFetching} onClick={() => setLength((l) => Math.min(100, l + 20))} disabled={length >= 100}>
            {length >= 100 ? 'Showing the latest 100' : 'Show more'}
          </Button>
        </div>
      )}
    </>
  );
}
