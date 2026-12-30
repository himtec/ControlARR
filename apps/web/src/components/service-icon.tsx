import { Clapperboard, Container, Download, Music, Radar, ShieldCheck, Tv, PlayCircle, Film, BookAudio, Cpu, Images, Server, Cloud, Newspaper, FileDown, ArrowDownUp, Droplets, Inbox, Captions, LineChart, BookOpen, ScanSearch, Rss, ShieldBan, Shield, Activity, Gauge, Boxes, Database, type LucideIcon } from 'lucide-react';
import type { InstanceType } from '@controlarr/shared';
import { TYPE_ACCENT } from '../lib/instances';

export const TYPE_ICON: Record<InstanceType, LucideIcon> = {
  sonarr: Tv,
  radarr: Clapperboard,
  lidarr: Music,
  prowlarr: Radar,
  qbittorrent: Download,
  gluetun: ShieldCheck,
  plex: PlayCircle,
  jellyfin: Film,
  agent: Container,
  audiobookshelf: BookAudio,
  tdarr: Cpu,
  immich: Images,
  proxmox: Server,
  cloudflare: Cloud,
  sabnzbd: Newspaper,
  nzbget: FileDown,
  transmission: ArrowDownUp,
  deluge: Droplets,
  overseerr: Inbox,
  jellyseerr: Inbox,
  bazarr: Captions,
  tautulli: LineChart,
  readarr: BookOpen,
  jackett: ScanSearch,
  autobrr: Rss,
  pihole: ShieldBan,
  adguard: Shield,
  uptimekuma: Activity,
  glances: Gauge,
  portainer: Boxes,
  truenas: Database,
};

export function ServiceIcon({ type, size = 40 }: { type: InstanceType; size?: number }) {
  const Icon = TYPE_ICON[type];
  return (
    <span
      className="grid shrink-0 place-items-center rounded-xl"
      style={{ width: size, height: size, background: `color-mix(in oklab, ${TYPE_ACCENT[type]} 18%, transparent)`, color: TYPE_ACCENT[type] }}
    >
      <Icon style={{ width: size * 0.5, height: size * 0.5 }} aria-hidden />
    </span>
  );
}
