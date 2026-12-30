import { useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { fetchCalendar, type ArrKind } from '../lib/arr';
import { TYPE_ACCENT, useInstancesOf } from '../lib/instances';
import { Page, TopBar } from '../components/shell';
import { Chip, Skeleton } from '../components/ui';
import { Agenda, groupByDay, toCalendarRows } from './arr-tabs';

/** One agenda across every Sonarr, Radarr, Lidarr and Readarr instance. */
export function CalendarPage() {
  const { list } = useInstancesOf('sonarr', 'radarr', 'lidarr', 'readarr');
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const results = useQueries({
    queries: list.map((i) => ({
      queryKey: [i.id, 'calendar', 1, 30],
      queryFn: () => fetchCalendar(i.id, i.type as ArrKind, 1, 30),
      staleTime: 120_000,
    })),
  });
  const loading = results.some((r) => r.isLoading);
  const groups = useMemo(
    () => groupByDay(list.flatMap((i, k) => (hidden.has(i.id) ? [] : toCalendarRows(i, i.type as ArrKind, results[k]?.data ?? [])))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [list, hidden, ...results.map((r) => r.dataUpdatedAt)],
  );
  return (
    <>
      <TopBar back title="Calendar" />
      <Page>
        <div className="scrollbar-none -mx-4 mb-4 flex gap-2 overflow-x-auto px-4">
          {list.map((i) => (
            <Chip
              key={i.id}
              active={!hidden.has(i.id)}
              onClick={() =>
                setHidden((h) => {
                  const n = new Set(h);
                  if (n.has(i.id)) n.delete(i.id);
                  else n.add(i.id);
                  return n;
                })
              }
            >
              <span className="inline-block size-2 rounded-full" style={{ background: TYPE_ACCENT[i.type] }} aria-hidden />
              {i.name}
            </Chip>
          ))}
        </div>
        {loading ? <Skeleton className="h-72 rounded-[var(--radius-card)]" /> : <Agenda groups={groups} showApp />}
      </Page>
    </>
  );
}
