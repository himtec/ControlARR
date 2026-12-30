/** qBittorrent RSS: feeds with their latest articles, and download rules you can switch on/off. */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { ChevronDown, CircleCheck, Clock, OctagonX, RefreshCw, Rss } from 'lucide-react';
import type { RssFeed, RssRule, RssState } from '@controlarr/shared';
import { api, errorText } from '../lib/api';
import { relative } from '../lib/format';
import { Button, Card, Empty, IconButton, SectionTitle, Skeleton, Toggle } from '../components/ui';
import { StatusBadge } from '../components/status';
import { toast } from '../components/toast';

export function useRss(iid: string) {
  return useQuery({ queryKey: ['qbit', iid, 'rss'], queryFn: () => api<RssState>(`/api/qbit/${iid}/rss`), refetchInterval: 30_000, retry: 1 });
}

export function QbitRss({ iid }: { iid: string }) {
  const qc = useQueryClient();
  const { data, isLoading, error } = useRss(iid);
  const refresh = useMutation({
    mutationFn: async (paths: string[]) => {
      for (const itemPath of paths) await api(`/api/qbit/${iid}/rss/refresh`, { body: { itemPath } });
    },
    onSuccess: (_d, paths) => {
      toast.ok(paths.length === 1 ? 'Feed refresh requested' : `Refreshing ${paths.length} feeds`);
      setTimeout(() => qc.invalidateQueries({ queryKey: ['qbit', iid, 'rss'] }), 1500);
    },
    onError: (e) => toast.err(errorText(e)),
  });
  const rule = useMutation({
    mutationFn: (v: { name: string; enabled: boolean }) => api(`/api/qbit/${iid}/rss/rule`, { body: v }),
    onSuccess: (_d, v) => {
      toast.ok(`${v.name}: ${v.enabled ? 'enabled' : 'disabled'}`);
      qc.invalidateQueries({ queryKey: ['qbit', iid, 'rss'] });
    },
    onError: (e) => toast.err(errorText(e)),
  });

  if (isLoading) return <Skeleton className="h-60 rounded-[var(--radius-card)]" />;
  if (error)
    return (
      <Card className="p-4 text-sm">
        <StatusBadge tone="err" label="RSS unavailable" />
        <p className="mt-2 break-words text-fg-2">{errorText(error)}</p>
        <p className="mt-1 text-[12.5px] text-fg-3">The RSS reader needs qBittorrent 4.1 or newer with RSS enabled (Tools → Options → RSS).</p>
      </Card>
    );
  const feeds = data?.feeds ?? [];
  const rules = data?.rules ?? [];
  if (!feeds.length && !rules.length)
    return (
      <Empty icon={Rss} title="No RSS feeds">
        Add feeds and download rules in qBittorrent (RSS tab → New subscription, then RSS Downloader). They show up here.
      </Empty>
    );
  return (
    <div className="space-y-6">
      <section>
        <SectionTitle
          action={
            feeds.length > 0 && (
              <Button size="sm" icon={RefreshCw} loading={refresh.isPending} onClick={() => refresh.mutate(feeds.map((f) => f.path))}>
                Refresh all
              </Button>
            )
          }
        >
          Feeds <span className="text-fg-3 tabular">({feeds.length})</span>
        </SectionTitle>
        {feeds.length ? (
          <Card className="divide-y divide-line overflow-hidden">
            {feeds.map((f) => (
              <FeedRow key={f.path} f={f} onRefresh={() => refresh.mutate([f.path])} />
            ))}
          </Card>
        ) : (
          <p className="text-sm text-fg-3">No feeds yet.</p>
        )}
      </section>
      <section>
        <SectionTitle>
          Download rules <span className="text-fg-3 tabular">({rules.length})</span>
        </SectionTitle>
        {rules.length ? (
          <Card className="divide-y divide-line overflow-hidden">
            {rules.map((r) => (
              <RuleRow key={r.name} r={r} feeds={feeds} busy={rule.isPending} onToggle={(enabled) => rule.mutate({ name: r.name, enabled })} />
            ))}
          </Card>
        ) : (
          <p className="text-sm text-fg-3">No download rules. Create them in qBittorrent’s RSS Downloader.</p>
        )}
      </section>
    </div>
  );
}

function FeedRow({ f, onRefresh }: { f: RssFeed; onRefresh: () => void }) {
  const [open, setOpen] = useState(false);
  const status = f.hasError ? { tone: 'err' as const, label: 'Error', icon: OctagonX } : f.isLoading ? { tone: 'info' as const, label: 'Updating', icon: Clock } : { tone: 'ok' as const, label: 'OK', icon: CircleCheck };
  return (
    <div className="px-3 py-3">
      <div className="flex items-center gap-2">
        <button className="min-w-0 flex-1 text-left" onClick={() => setOpen(!open)} aria-expanded={open}>
          <div className="flex min-w-0 items-center gap-2">
            <ChevronDown className={clsx('size-4 shrink-0 text-fg-3 transition-transform', !open && '-rotate-90')} aria-hidden />
            <span className="min-w-0 truncate text-[13.5px] font-medium">{f.name}</span>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 pl-6 text-[12px] text-fg-2">
            <StatusBadge tone={status.tone} label={status.label} icon={status.icon} size="sm" />
            <span className="tabular">{f.unread} unread · {f.articles.length} articles</span>
            {f.path.includes('\\') && <span className="text-fg-3">{f.path.split('\\').slice(0, -1).join(' / ')}</span>}
          </div>
          <div className="mt-0.5 truncate pl-6 font-mono text-[11.5px] text-fg-3">{f.url}</div>
        </button>
        <IconButton icon={RefreshCw} label={`Refresh ${f.name}`} onClick={onRefresh} />
      </div>
      {open && (
        <ul className="mt-2 space-y-1 pl-6">
          {f.articles.length ? (
            f.articles.slice(0, 15).map((a) => (
              <li key={a.id} className="flex min-w-0 items-start gap-2 text-[12.5px]">
                <span className={clsx('mt-1.5 inline-block size-2 shrink-0', a.isRead ? 'rounded-full border border-fg-3' : 'rounded-full bg-accent')} aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className={clsx('break-words', a.isRead ? 'text-fg-3' : 'text-fg')}>{a.title}</span>
                  <span className="ml-2 whitespace-nowrap text-fg-3">
                    {a.isRead ? 'read' : 'new'}
                    {a.date ? ` · ${relative(a.date)}` : ''}
                  </span>
                </span>
              </li>
            ))
          ) : (
            <li className="text-[12.5px] text-fg-3">No articles yet.</li>
          )}
        </ul>
      )}
    </div>
  );
}

function RuleRow({ r, feeds, busy, onToggle }: { r: RssRule; feeds: RssFeed[]; busy: boolean; onToggle: (on: boolean) => void }) {
  const feedNames = r.affectedFeeds.map((u) => feeds.find((f) => f.url === u)?.name ?? u);
  return (
    <div className="flex items-start gap-3 px-3 py-3">
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate text-[13.5px] font-medium">{r.name}</span>
          <StatusBadge tone={r.enabled ? 'ok' : 'muted'} label={r.enabled ? 'On' : 'Off'} size="sm" />
        </div>
        <div className="mt-1 space-y-0.5 text-[12px] text-fg-2">
          {r.mustContain && (
            <div className="break-words">
              Must contain: <span className="font-mono">{r.mustContain}</span>
              {r.useRegex ? ' (regex)' : ''}
            </div>
          )}
          {r.mustNotContain && <div className="break-words">Must not contain: <span className="font-mono">{r.mustNotContain}</span></div>}
          {r.episodeFilter && <div>Episodes: <span className="font-mono">{r.episodeFilter}</span></div>}
          <div className="text-fg-3">
            {r.category ? `Category ${r.category} · ` : ''}
            {feedNames.length ? `${feedNames.length} feed${feedNames.length > 1 ? 's' : ''}` : 'no feeds'}
            {r.lastMatch ? ` · last match ${relative(r.lastMatch)}` : ' · never matched'}
          </div>
        </div>
      </div>
      <Toggle checked={r.enabled} disabled={busy} onChange={onToggle} label={`${r.enabled ? 'Disable' : 'Enable'} rule ${r.name}`} />
    </div>
  );
}
