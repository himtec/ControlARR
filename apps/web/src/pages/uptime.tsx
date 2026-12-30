import { useState } from 'react';
import { Link } from 'react-router';
import { Activity, Search } from 'lucide-react';
import { errorText } from '../lib/api';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Chip, Empty, Input, SectionTitle, Skeleton } from '../components/ui';
import { InfraError, MonitorRow, certIssue, kumaCounts, useUptime } from './infra-sections';

type Filter = 'all' | 'problems' | 'down' | 'certs';

export function UptimePage() {
  const q = useUptime();
  const [filter, setFilter] = useState<Filter>('all');
  const [term, setTerm] = useState('');
  const list = q.data ?? [];
  const c = kumaCounts(list);
  const match = (name: string, url?: string) => !term || `${name} ${url ?? ''}`.toLowerCase().includes(term.toLowerCase());
  return (
    <>
      <TopBar back="/more" title="Uptime" />
      <Page className="space-y-6">
        {q.isLoading && <Skeleton className="h-72 rounded-[var(--radius-card)]" />}
        {q.error && <p className="card p-4 text-sm text-err">■ {errorText(q.error)}</p>}
        {q.data && !list.length && (
          <Empty icon={Activity} title="No Uptime Kuma connected" action={<Link to="/settings"><Button variant="primary">Add Uptime Kuma</Button></Link>}>
            Connect Uptime Kuma with an API key to see your monitors and get alerts when one goes down.
          </Empty>
        )}
        {list.length > 0 && (
          <>
            <div className="flex flex-col gap-3">
              <Input icon={Search} value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Filter monitors…" aria-label="Filter monitors" />
              <div className="scrollbar-none -mx-4 flex gap-2 overflow-x-auto px-4">
                <Chip active={filter === 'all'} onClick={() => setFilter('all')} count={c.total}>All</Chip>
                <Chip active={filter === 'problems'} onClick={() => setFilter('problems')} count={c.down + c.pending + c.certs}>Needs attention</Chip>
                <Chip active={filter === 'down'} onClick={() => setFilter('down')} count={c.down}>Down</Chip>
                <Chip active={filter === 'certs'} onClick={() => setFilter('certs')} count={c.certs}>Certificates</Chip>
              </div>
            </div>
            {list.map((k) => {
              if (k.error) return <InfraError key={k.instanceId} s={k} />;
              const ms = k.monitors.filter(
                (m) =>
                  match(m.name, m.url) &&
                  (filter === 'all' ||
                    (filter === 'down' && m.status === 'down') ||
                    (filter === 'certs' && certIssue(m)) ||
                    (filter === 'problems' && (m.status === 'down' || m.status === 'pending' || certIssue(m)))),
              );
              return (
                <section key={k.instanceId}>
                  {list.length > 1 && <SectionTitle>{k.name}</SectionTitle>}
                  <Card className="divide-y divide-line overflow-hidden">
                    {ms.map((m) => <MonitorRow key={m.key} m={m} />)}
                    {!ms.length && <p className="px-4 py-3 text-sm text-fg-2">{filter === 'all' ? 'No monitors match.' : '● ✓ Nothing here.'}</p>}
                  </Card>
                </section>
              );
            })}
            <p className="text-[12px] text-fg-3">
              ControlARR checks Uptime Kuma every minute and alerts (feed + Telegram, rule “Service unreachable / recovered”) when a monitor stays down or comes back for two checks in a row.
            </p>
          </>
        )}
      </Page>
    </>
  );
}
