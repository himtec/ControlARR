import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ScrollText } from 'lucide-react';
import { ARR_API, type InstancePublic, type Paged } from '@controlarr/shared';
import { api, errorText, svc } from '../lib/api';
import { relative } from '../lib/format';
import { Button, Card, Chip, Empty, Skeleton } from '../components/ui';
import { StatusBadge } from '../components/status';

interface LogRecord {
  id: number;
  time: string;
  level: 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal' | string;
  logger?: string;
  message: string;
  exception?: string;
}

const TONE = { error: 'err', fatal: 'err', warn: 'warn', info: 'info', debug: 'muted', trace: 'muted' } as const;

/** Recent log lines from Sonarr/Radarr/Lidarr/Prowlarr (System → Logs), newest first. */
export function LogsTab({ inst }: { inst: InstancePublic }) {
  const [level, setLevel] = useState<'all' | 'warn' | 'error'>('all');
  const [size, setSize] = useState(50);
  const [open, setOpen] = useState<number | null>(null);
  const { data, isLoading, error, isFetching } = useQuery({
    queryKey: [inst.id, 'log', level, size],
    queryFn: () => api<Paged<LogRecord>>(svc(inst.id, `${ARR_API[inst.type]}/log?page=1&pageSize=${size}&sortKey=time&sortDirection=descending${level === 'all' ? '' : `&level=${level}`}`)),
    refetchInterval: 30_000,
    placeholderData: (p) => p,
    meta: { persist: false },
  });
  return (
    <div>
      <div className="mb-3 flex gap-2">
        <Chip active={level === 'all'} onClick={() => setLevel('all')}>All</Chip>
        <Chip active={level === 'warn'} onClick={() => setLevel('warn')}>Warnings & errors</Chip>
        <Chip active={level === 'error'} onClick={() => setLevel('error')}>Errors</Chip>
      </div>
      {isLoading && <Skeleton className="h-60 rounded-[var(--radius-card)]" />}
      {error && <p className="card p-4 text-sm text-err">■ {errorText(error)}</p>}
      {data && !data.records.length && <Empty icon={ScrollText} title="No log lines" />}
      {data && data.records.length > 0 && (
        <Card className="divide-y divide-line overflow-hidden">
          {data.records.map((r) => (
            <button key={r.id} className="block w-full px-3 py-2 text-left hover:bg-raised" onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id}>
              <div className="flex items-start gap-2">
                <StatusBadge tone={TONE[r.level as keyof typeof TONE] ?? 'muted'} label={r.level} size="sm" className="w-[64px] shrink-0 justify-center" />
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-[12px] leading-snug break-words">{r.message}</div>
                  <div className="mt-0.5 text-[11px] text-fg-3">
                    {relative(r.time)}
                    {r.logger ? ` · ${r.logger}` : ''}
                  </div>
                </div>
                {r.exception && <ChevronDown className={`size-4 shrink-0 text-fg-3 transition ${open === r.id ? 'rotate-180' : ''}`} aria-hidden />}
              </div>
              {open === r.id && r.exception && <pre className="mt-2 overflow-x-auto rounded-lg bg-bg p-2 font-mono text-[11px] whitespace-pre-wrap text-fg-2">{r.exception}</pre>}
            </button>
          ))}
        </Card>
      )}
      {data && data.totalRecords > size && (
        <div className="mt-3 flex justify-center">
          <Button loading={isFetching} onClick={() => setSize(size + 50)}>Load more</Button>
        </div>
      )}
    </div>
  );
}
