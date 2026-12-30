import { Link } from 'react-router';
import { Activity, CalendarDays, ChevronRight, Container, HeartPulse, MonitorPlay, Radar, Server, Settings, Sparkles, type LucideIcon } from 'lucide-react';
import { useAdvisor } from './advisor';
import { featureNav } from '../features/registry';
import { useInstancesOf } from '../lib/instances';
import { useAgent } from '../lib/containers';
import { INSTANCE_TYPES } from '@controlarr/shared';
import { useEvents, Page, TopBar } from '../components/shell';
import { Card } from '../components/ui';
import { useOverview } from './home';
import { useMediaServers } from './media';

function Item({ to, icon: Icon, title, sub, badge }: { to: string; icon: LucideIcon; title: string; sub: string; badge?: string }) {
  return (
    <Link to={to} className="press flex items-center gap-3 px-4 py-3.5 hover:bg-raised">
      <span className="grid size-10 place-items-center rounded-xl bg-accent/12 text-accent">
        <Icon className="size-5" aria-hidden />
      </span>
      <div className="min-w-0 flex-1">
        <div className="text-sm font-semibold">{title}</div>
        <div className="truncate text-[12.5px] text-fg-3">{sub}</div>
      </div>
      {badge && <span className="rounded-full bg-raised px-2 py-0.5 text-[12px] font-medium text-fg-2">{badge}</span>}
      <ChevronRight className="size-4 text-fg-3" aria-hidden />
    </Link>
  );
}

export function MorePage() {
  const prowlarr = useInstancesOf('prowlarr', 'jackett').list;
  const media = useInstancesOf('plex', 'jellyfin', 'audiobookshelf').list;
  const agent = useAgent();
  const servers = useMediaServers(media.length > 0);
  const { data: ov } = useOverview();
  const events = useEvents();
  const streams = (servers.data ?? []).reduce((n, s) => n + s.sessions.length, 0);
  const advisor = useAdvisor();
  const fixes = (advisor.data?.suggestions ?? []).filter((s) => s.status === 'open' && s.type === 'fix').length;
  const pve = useInstancesOf('proxmox', 'tdarr', 'immich', 'cloudflare').list;
  const types = new Set(useInstancesOf(...INSTANCE_TYPES).list.map((i) => i.type));
  const issues = (ov?.health ?? []).reduce((n, h) => n + h.issues.filter((i) => i.type !== 'ok').length + (h.reachable ? 0 : 1), 0);
  return (
    <>
      <TopBar title="More" />
      <Page className="space-y-4">
        <Card className="divide-y divide-line overflow-hidden">
          <Item to="/calendar" icon={CalendarDays} title="Calendar" sub="Everything airing and releasing, all apps" />
          <Item to="/indexers" icon={Radar} title="Indexers" sub={prowlarr.length ? 'Search every indexer, indexer health, stats' : 'Connect Prowlarr or Jackett'} />
          <Item to="/media" icon={MonitorPlay} title="Now playing" sub={media.length ? 'Plex, Jellyfin & Audiobookshelf: streams, recently added, scans' : 'Connect Plex, Jellyfin or Audiobookshelf'} badge={streams ? `${streams} playing` : undefined} />
          <Item to="/advisor" icon={Sparkles} title="Advisor" sub="Suggestions for your homelab, with the evidence" badge={fixes ? `${fixes} to fix` : undefined} />
          <Item to="/homelab" icon={Server} title="Homelab" sub={pve.length ? 'Proxmox host & guests, backups, disks, Tdarr, Immich, public routes' : 'Connect Proxmox'} />
          {agent && <Item to="/containers" icon={Container} title="Containers" sub="Container health, restart, re-attach qBittorrent" />}
          <Item to="/health" icon={HeartPulse} title="Health" sub="All services, warnings, containers and disks" badge={issues ? `${issues} issue${issues > 1 ? 's' : ''}` : undefined} />
          {featureNav
            .filter((n) => !n.types || n.types.some((t) => types.has(t)))
            .map((n) => <Item key={n.to} to={n.to} icon={n.icon} title={n.label} sub={n.sub} />)}
          <Item to="/activity" icon={Activity} title="Activity" sub="VPN, imports, grabs, alerts" badge={events.data?.length ? String(events.data.length) : undefined} />
        </Card>
        <Card className="overflow-hidden">
          <Item to="/settings" icon={Settings} title="Settings" sub="Services, sign-in, container control, notifications, appearance" />
        </Card>
      </Page>
    </>
  );
}
