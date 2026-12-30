import { useEffect, useMemo } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BellOff, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { dayHeading, time } from '../lib/format';
import { useSettings } from '../lib/settings';
import { Page, TopBar, useEvents } from '../components/shell';
import { Button, Card, Empty, Skeleton } from '../components/ui';
import { StatusBadge } from '../components/status';

const LABEL = { ok: 'OK', warn: 'Warning', err: 'Problem', info: 'Info' } as const;

export function ActivityPage() {
  const { data, isLoading } = useEvents();
  const set = useSettings((s) => s.set);
  const qc = useQueryClient();
  const clear = useMutation({ mutationFn: () => api('/api/events', { method: 'DELETE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['events'] }) });

  useEffect(() => {
    set({ eventsSeenAt: Date.now() });
  }, [set, data]);

  const groups = useMemo(() => {
    const m = new Map<string, NonNullable<typeof data>>();
    for (const e of data ?? []) {
      const d = new Date(e.ts);
      const k = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      m.set(k, [...(m.get(k) ?? []), e]);
    }
    return [...m.values()];
  }, [data]);

  return (
    <>
      <TopBar back title="Activity" actions={data?.length ? <Button size="sm" variant="ghost" icon={Trash2} onClick={() => clear.mutate()}>Clear</Button> : undefined} />
      <Page className="space-y-5">
        {isLoading && <Skeleton className="h-60 rounded-[var(--radius-card)]" />}
        {!isLoading && !groups.length && (
          <Empty icon={BellOff} title="All quiet">VPN changes, leaks, finished torrents and unreachable services show up here, and in Telegram if you turn it on.</Empty>
        )}
        {groups.map((g) => (
          <section key={g[0].id}>
            <h3 className="mb-2 text-[13px] font-semibold text-fg-2">{dayHeading(new Date(g[0].ts))}</h3>
            <Card className="divide-y divide-line">
              {g.map((e) => (
                <div key={e.id} className="flex items-start gap-3 px-4 py-3">
                  <StatusBadge tone={e.severity} label={LABEL[e.severity]} size="sm" className="mt-0.5 w-[88px] justify-center" />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium [overflow-wrap:anywhere]">{e.title}</div>
                    {e.detail && <div className="mt-0.5 text-[12.5px] leading-snug text-fg-2 [overflow-wrap:anywhere]">{e.detail}</div>}
                  </div>
                  <span className="tabular shrink-0 text-[12px] text-fg-3">{time(e.ts)}</span>
                </div>
              ))}
            </Card>
          </section>
        ))}
      </Page>
    </>
  );
}
