/** Home → Downloads: every download client with speeds, counts and pause/resume. */
import { Link } from 'react-router';
import { ArrowDown, ArrowUp, ChevronRight, Pause, Play, Snail } from 'lucide-react';
import type { DlClientSummary } from '@controlarr/shared';
import { CLIENT_LABEL, useClientGlobal, useClients } from '../lib/clients';
import { speed, speedParts } from '../lib/format';
import { errorText } from '../lib/api';
import { Card, IconButton, Skeleton } from '../components/ui';
import { Dot, StatusBadge } from '../components/status';
import { Sparkline } from '../components/media';
import { ServiceIcon } from '../components/service-icon';

export function ClientsWidget() {
  const { data, isLoading, error } = useClients();
  if (isLoading) return <Skeleton className="h-[164px] rounded-[var(--radius-card)]" />;
  if (error && !data) return <Card className="p-5 text-sm text-err">■ Downloads: {errorText(error)}</Card>;
  const list = data ?? [];
  if (!list.length)
    return (
      <Card className="p-5 text-sm text-fg-2">
        No download client connected.{' '}
        <Link to="/settings" className="font-medium text-accent">
          Add one
        </Link>
      </Card>
    );
  if (list.length <= 2) return <>{list.map((d) => <ClientCard key={d.instanceId} d={d} />)}</>;
  const down = list.reduce((a, c) => a + c.dlSpeed, 0);
  const up = list.reduce((a, c) => a + c.upSpeed, 0);
  const [dv, du] = speedParts(down);
  return (
    <Card className="p-5">
      <div className="flex items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="text-[13px] font-medium text-fg-3">Downloads · {list.length} clients</div>
          <div className="mt-1 flex items-end gap-4">
            <div className="tabular text-[28px] leading-none font-bold tracking-tight">
              <ArrowDown className="mr-0.5 inline size-4 text-accent" aria-label="Download" />
              {dv}
              <span className="ml-1 text-sm font-medium text-fg-2">{du}</span>
            </div>
            <div className="tabular pb-0.5 text-[15px] font-semibold text-fg-2">
              <ArrowUp className="mr-0.5 inline size-3.5 text-warn" aria-label="Upload" />
              {speed(up)}
            </div>
          </div>
        </div>
        <Link to="/queue" className="shrink-0 text-[12.5px] font-medium text-accent">Queue →</Link>
      </div>
      <div className="mt-3 divide-y divide-line">
        {list.map((d) => (
          <ClientLine key={d.instanceId} d={d} />
        ))}
      </div>
    </Card>
  );
}

/** "3 downloading · 12 seeding", plus problem counts with shape markers. */
function Counts({ d }: { d: DlClientSummary }) {
  const c = d.counts;
  const usenet = d.protocol === 'usenet';
  return (
    <>
      <span>
        <b className="text-fg tabular">{c.downloading}</b> downloading
      </span>
      {usenet ? (
        <>
          <span>
            <b className="text-fg tabular">{c.queued}</b> queued
          </span>
          {c.processing > 0 && (
            <span>
              <b className="text-fg tabular">{c.processing}</b> post-processing
            </span>
          )}
        </>
      ) : (
        <span>
          <b className="text-fg tabular">{c.seeding}</b> seeding
        </span>
      )}
      {c.stalled > 0 && (
        <span className="inline-flex items-center gap-1">
          <Dot tone="warn" />
          <b className="text-fg tabular">{c.stalled}</b> stalled
        </span>
      )}
      {c.errored > 0 && (
        <span className="inline-flex items-center gap-1">
          <Dot tone="err" />
          <b className="text-fg tabular">{c.errored}</b> errored
        </span>
      )}
    </>
  );
}

function usePauseToggle(d: DlClientSummary) {
  const g = useClientGlobal(d.instanceId);
  const usenet = d.protocol === 'usenet';
  // Usenet clients have a real global pause; for torrent clients "pause" means pause every torrent.
  const running = usenet ? !d.paused : d.counts.downloading + d.counts.seeding + d.counts.stalled > 0;
  const label = running ? (usenet ? `Pause ${d.name}` : 'Pause all') : usenet ? `Resume ${d.name}` : 'Resume all';
  const run = () => g.mutate({ action: running ? 'pause' : 'resume', label: running ? `${d.name}: paused` : `${d.name}: resumed` });
  return { g, running, label, run };
}

function StateBadges({ d }: { d: DlClientSummary }) {
  if (!d.reachable) return <StatusBadge tone="err" label="Unreachable" size="sm" />;
  if (d.paused) return <StatusBadge tone="muted" icon={Pause} label="Paused" size="sm" />;
  return null;
}

function ClientLine({ d }: { d: DlClientSummary }) {
  const { g, running, label, run } = usePauseToggle(d);
  return (
    <div className="flex items-center gap-3 py-2.5">
      <ServiceIcon type={d.type} size={32} />
      <Link to={`/downloads/${d.instanceId}`} className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate text-[13.5px] font-semibold">{d.name}</span>
          <StateBadges d={d} />
        </div>
        <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[12px] text-fg-2">
          <Counts d={d} />
        </div>
      </Link>
      <div className="shrink-0 text-right text-[12px] tabular">
        <div className="font-semibold">↓ {speed(d.dlSpeed)}</div>
        {d.protocol === 'torrent' && <div className="text-fg-3">↑ {speed(d.upSpeed)}</div>}
      </div>
      <IconButton icon={running ? Pause : Play} label={label} disabled={!d.reachable || g.isPending} onClick={run} />
    </div>
  );
}

export function ClientCard({ d }: { d: DlClientSummary }) {
  const { g, running, label, run } = usePauseToggle(d);
  const alt = useClientGlobal(d.instanceId);
  const [dv, du] = speedParts(d.dlSpeed);
  const [uv, uu] = speedParts(d.upSpeed);
  return (
    <Card className="p-5">
      <div className="flex items-start justify-between gap-3">
        <Link to={`/downloads/${d.instanceId}`} className="flex min-w-0 items-center gap-2 text-[13px] font-medium text-fg-3">
          <span className="truncate">{d.name}</span>
          {d.name !== CLIENT_LABEL[d.type] && <span className="hidden text-fg-3 sm:inline">· {CLIENT_LABEL[d.type]}</span>}
          <StateBadges d={d} />
          <ChevronRight className="size-4 shrink-0" />
        </Link>
        <div className="-mt-1 -mr-1 flex">
          {d.capabilities.altSpeed && (
            <IconButton
              icon={Snail}
              label={d.altSpeed ? 'Alternative speed limits ON' : 'Alternative speed limits off'}
              active={d.altSpeed}
              disabled={!d.reachable}
              onClick={() => alt.mutate({ action: 'alt', on: !d.altSpeed })}
            />
          )}
          <IconButton icon={running ? Pause : Play} label={label} disabled={!d.reachable || g.isPending} onClick={run} />
        </div>
      </div>
      <div className="mt-2 flex items-end gap-6">
        <div>
          <div className="flex items-center gap-1 text-[12px] font-medium text-fg-3">
            <ArrowDown className="size-3.5 text-accent" /> Down
          </div>
          <div className="tabular text-[28px] leading-none font-bold tracking-tight">
            {dv}
            <span className="ml-1 text-sm font-medium text-fg-2">{du}</span>
          </div>
        </div>
        {d.protocol === 'torrent' && (
          <div>
            <div className="flex items-center gap-1 text-[12px] font-medium text-fg-3">
              <ArrowUp className="size-3.5 text-warn" /> Up
            </div>
            <div className="tabular text-[20px] leading-none font-semibold tracking-tight">
              {uv}
              <span className="ml-1 text-xs font-medium text-fg-2">{uu}</span>
            </div>
          </div>
        )}
      </div>
      <Sparkline data={d.history} height={56} className="mt-3" />
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-fg-2">
        <Counts d={d} />
      </div>
    </Card>
  );
}
