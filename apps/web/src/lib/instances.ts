import { useQuery } from '@tanstack/react-query';
import type { ArrImage, InstancePublic, InstanceType } from '@controlarr/shared';
import { api } from './api';

export function useInstances() {
  return useQuery({
    queryKey: ['instances'],
    queryFn: () => api<InstancePublic[]>('/api/instances'),
    staleTime: 30_000,
  });
}

export function useInstancesOf(...types: InstanceType[]) {
  const q = useInstances();
  return { ...q, list: (q.data ?? []).filter((i) => i.enabled && types.includes(i.type)) };
}

export function useInstance(id: string | undefined) {
  const q = useInstances();
  return q.data?.find((i) => i.id === id);
}

/**
 * Resolve a Sonarr/Radarr image to a URL the browser can load.
 * Local MediaCover paths go through the gateway (API key injected there) and use the
 * pre-resized variants (poster-250 / poster-500). Remote URLs are used as-is.
 */
export function coverUrl(
  inst: Pick<InstancePublic, 'id' | 'baseUrl'> | undefined,
  images: ArrImage[] | undefined,
  type: 'poster' | 'fanart' | 'banner' | 'cover',
  size?: 250 | 500 | 360,
): string | undefined {
  const img = images?.find((i) => i.coverType === type) ?? (type === 'poster' ? images?.find((i) => i.coverType === 'cover') : undefined);
  if (!img) return undefined;
  if (inst && img.url && img.url.includes('MediaCover')) {
    let path = img.url;
    const basePath = new URL(inst.baseUrl).pathname.replace(/\/$/, '');
    if (basePath && path.startsWith(basePath)) path = path.slice(basePath.length);
    if (size) path = path.replace(/\/(poster|fanart|banner|cover)\.jpg/, `/$1-${size}.jpg`);
    return `/api/i/${inst.id}${path}`;
  }
  if (img.remoteUrl?.startsWith('/') && inst) return `/api/i/${inst.id}${img.remoteUrl}`;
  return img.remoteUrl ?? img.url;
}

export const TYPE_ACCENT: Record<InstanceType, string> = {
  sonarr: 'var(--color-sonarr)',
  radarr: 'var(--color-radarr)',
  lidarr: 'var(--color-lidarr)',
  prowlarr: 'var(--color-prowlarr)',
  qbittorrent: 'var(--color-qbit)',
  gluetun: 'var(--color-gluetun)',
  plex: 'var(--color-plex)',
  jellyfin: 'var(--color-jellyfin)',
  agent: 'var(--color-agent)',
  audiobookshelf: 'var(--color-abs)',
  tdarr: 'var(--color-tdarr)',
  immich: 'var(--color-immich)',
  proxmox: 'var(--color-proxmox)',
  cloudflare: 'var(--color-cloudflare)',
  sabnzbd: 'var(--color-sabnzbd)',
  nzbget: 'var(--color-nzbget)',
  transmission: 'var(--color-transmission)',
  deluge: 'var(--color-deluge)',
  overseerr: 'var(--color-overseerr)',
  jellyseerr: 'var(--color-jellyseerr)',
  bazarr: 'var(--color-bazarr)',
  tautulli: 'var(--color-tautulli)',
  readarr: 'var(--color-readarr)',
  jackett: 'var(--color-jackett)',
  autobrr: 'var(--color-autobrr)',
  pihole: 'var(--color-pihole)',
  adguard: 'var(--color-adguard)',
  uptimekuma: 'var(--color-uptimekuma)',
  glances: 'var(--color-glances)',
  portainer: 'var(--color-portainer)',
  truenas: 'var(--color-truenas)',
};
