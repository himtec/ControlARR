import { parse as parseYaml } from 'yaml';
import { INSTANCE_META, type InstanceType } from '@controlarr/shared';

export interface DashyPreset {
  preset: true;
  type: InstanceType;
  name: string;
  baseUrl: string;
  apiKey?: string;
  apiKeyFound: boolean;
}

interface DashyItem {
  title?: string;
  url?: string;
}
interface DashyConf {
  sections?: Array<{ name?: string; items?: DashyItem[]; widgets?: Array<{ type?: string; options?: Record<string, unknown> }> }>;
}

const KEYWORDS: Array<[RegExp, InstanceType]> = [
  [/sonarr/i, 'sonarr'],
  [/radarr/i, 'radarr'],
  [/lidarr/i, 'lidarr'],
  [/prowlarr/i, 'prowlarr'],
  [/qbit|qbittorrent/i, 'qbittorrent'],
  [/gluetun/i, 'gluetun'],
  [/plex/i, 'plex'],
  [/jellyfin/i, 'jellyfin'],
  [/audiobookshelf|\babs\b/i, 'audiobookshelf'],
  [/tdarr/i, 'tdarr'],
  [/immich/i, 'immich'],
  [/proxmox|\bpve\b/i, 'proxmox'],
];

/** Guess ControlARR services from a Dashy conf.yml: by title/URL keyword, then by default port. */
export function parseDashy(text: string): DashyPreset[] {
  const conf = parseYaml(text) as DashyConf;
  const keys = new Map<string, string>();
  for (const sec of conf?.sections ?? [])
    for (const w of sec.widgets ?? []) {
      const host = String(w.options?.hostname ?? w.options?.url ?? '');
      const key = w.options?.apiKey ?? w.options?.key ?? w.options?.token;
      if (host && typeof key === 'string') keys.set(host.replace(/\/+$/, ''), key);
    }
  const out: DashyPreset[] = [];
  for (const sec of conf?.sections ?? [])
    for (const it of sec.items ?? []) {
      if (!it.url || !/^https?:\/\//.test(it.url)) continue;
      let type = KEYWORDS.find(([re]) => re.test(`${it.title} ${it.url}`))?.[1];
      if (!type) {
        const port = Number(new URL(it.url).port);
        type = (Object.keys(INSTANCE_META) as InstanceType[]).find((t) => INSTANCE_META[t].defaultPort === port && t !== 'cloudflare');
      }
      if (!type) continue;
      const u = new URL(it.url);
      const baseUrl = `${u.origin}${u.pathname.replace(/\/+$/, '')}`;
      const apiKey = keys.get(baseUrl) ?? keys.get(u.origin);
      out.push({ preset: true, type, name: it.title ?? INSTANCE_META[type].label, baseUrl, apiKey, apiKeyFound: Boolean(apiKey) });
    }
  return out;
}

