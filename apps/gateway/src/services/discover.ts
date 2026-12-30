import net from 'node:net';
import os from 'node:os';
import { Agent as UndiciAgent, fetch as undiciFetch } from 'undici';
import type { DiscoveredService, InstanceType } from '@controlarr/shared';
import { parseCidr, inCidr } from '../net';

interface Probe {
  type: InstanceType;
  port: number;
  https?: boolean;
  /** Returns a version string (or '') on a match, null when it's something else. */
  identify: (get: (path: string, json?: boolean) => Promise<{ status: number; body: string }>) => Promise<{ version?: string; confidence: 'high' | 'medium' } | null>;
}

const title = (html: string) => html.match(/<title>([^<]*)<\/title>/i)?.[1]?.trim() ?? '';
const tryJson = (s: string): Record<string, unknown> | null => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

const arrProbe = (type: InstanceType, port: number, name: string): Probe => ({
  type,
  port,
  identify: async (get) => {
    const r = await get('/');
    return new RegExp(`\\b${name}\\b`, 'i').test(title(r.body)) || new RegExp(`${name}`, 'i').test(r.body.slice(0, 4000)) ? { confidence: 'high' } : null;
  },
});

export const PROBES: Probe[] = [
  arrProbe('sonarr', 8989, 'Sonarr'),
  arrProbe('radarr', 7878, 'Radarr'),
  arrProbe('lidarr', 8686, 'Lidarr'),
  arrProbe('prowlarr', 9696, 'Prowlarr'),
  {
    type: 'qbittorrent',
    port: 8080,
    identify: async (get) => ((await get('/')).body.match(/qBittorrent/i) ? { confidence: 'high' } : null),
  },
  {
    type: 'gluetun',
    port: 8000,
    identify: async (get) => {
      const r = await get('/v1/publicip/ip', true);
      if (r.status === 200 && tryJson(r.body)?.public_ip !== undefined) return { confidence: 'high' };
      return r.status === 401 && /unauthori[sz]ed/i.test(r.body) ? { confidence: 'medium' } : null;
    },
  },
  {
    type: 'plex',
    port: 32400,
    identify: async (get) => {
      const j = tryJson((await get('/identity', true)).body) as { MediaContainer?: { version?: string; machineIdentifier?: string } } | null;
      return j?.MediaContainer?.machineIdentifier ? { confidence: 'high', version: j.MediaContainer.version } : null;
    },
  },
  {
    type: 'jellyfin',
    port: 8096,
    identify: async (get) => {
      const j = tryJson((await get('/System/Info/Public', true)).body) as { ProductName?: string; Version?: string } | null;
      return j?.ProductName?.includes('Jellyfin') ? { confidence: 'high', version: j.Version } : null;
    },
  },
  {
    type: 'audiobookshelf',
    port: 13378,
    identify: async (get) => {
      const j = tryJson((await get('/status', true)).body) as { app?: string; serverVersion?: string } | null;
      return j?.app === 'audiobookshelf' ? { confidence: 'high', version: j.serverVersion } : null;
    },
  },
  {
    type: 'tdarr',
    port: 8265,
    identify: async (get) => {
      const j = tryJson((await get('/api/v2/status', true)).body) as { status?: string; version?: string } | null;
      return j?.status ? { confidence: 'high', version: j.version } : null;
    },
  },
  {
    type: 'immich',
    port: 2283,
    identify: async (get) => (tryJson((await get('/api/server/ping', true)).body)?.res === 'pong' ? { confidence: 'high' } : null),
  },
  {
    type: 'agent',
    port: 8456,
    identify: async (get) => {
      const j = tryJson((await get('/health', true)).body) as { ok?: boolean; version?: string } | null;
      return j?.ok === true && j.version ? { confidence: 'high', version: j.version } : null;
    },
  },
  {
    type: 'proxmox',
    port: 8006,
    https: true,
    identify: async (get) => (/proxmox|pve/i.test((await get('/')).body.slice(0, 6000)) ? { confidence: 'high' } : null),
  },
];

const PRIVATE = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'].map(parseCidr);
export const isPrivateV4 = (ip: string) => net.isIPv4(ip) && PRIVATE.some((c) => inCidr(ip, c));

/** All hosts in a private IPv4 CIDR no larger than /24. */
export function hostsOf(cidr: string): string[] {
  const [addr, lenStr] = cidr.split('/');
  const len = Number(lenStr ?? 32);
  if (!isPrivateV4(addr) || !Number.isInteger(len) || len < 24 || len > 32) throw new Error('Use a private IPv4 range of /24 or smaller, e.g. 192.168.1.0/24');
  const base = addr.split('.').map(Number).reduce((a, b) => (a << 8) + b, 0) >>> 0;
  const size = 2 ** (32 - len);
  const start = (base & ~(size - 1)) >>> 0;
  const out: string[] = [];
  for (let i = size > 2 ? 1 : 0; i < (size > 2 ? size - 1 : size); i++) {
    const n = (start + i) >>> 0;
    out.push([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'));
  }
  return out;
}

/** The /24 of each private IPv4 address on this machine. */
export function localSubnets(): string[] {
  const out = new Set<string>();
  for (const list of Object.values(os.networkInterfaces()))
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal && isPrivateV4(a.address)) out.add(a.address.split('.').slice(0, 3).join('.') + '.0/24');
  return [...out];
}

function portOpen(host: string, port: number, timeoutMs = 450): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (v: boolean) => {
      s.destroy();
      resolve(v);
    };
    s.setTimeout(timeoutMs, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    }),
  );
  return out;
}

const insecure = new UndiciAgent({ connect: { rejectUnauthorized: false } });

/**
 * Find known services on the given hosts: fast TCP check of default ports first,
 * then an HTTP fingerprint on open ports only. Never sends credentials.
 */
export async function discover(
  hosts: Array<{ ip: string; guest?: string }>,
  known: Array<{ type: InstanceType; baseUrl: string }>,
  probes: Probe[] = PROBES,
  source: DiscoveredService['source'] = 'subnet',
): Promise<DiscoveredService[]> {
  const targets = hosts.flatMap((h) => probes.map((p) => ({ h, p })));
  const open = (await pool(targets, 128, async (t) => ((await portOpen(t.h.ip, t.p.port)) ? t : null))).filter(Boolean) as typeof targets;
  const found = await pool(open, 16, async ({ h, p }) => {
    const base = `${p.https ? 'https' : 'http'}://${h.ip}:${p.port}`;
    const get = async (path: string, json = false) => {
      const f = (p.https ? undiciFetch : fetch) as typeof fetch;
      const res = await f(base + path, {
        headers: json ? { Accept: 'application/json' } : {},
        signal: AbortSignal.timeout(2500),
        redirect: 'follow',
        ...(p.https ? { dispatcher: insecure } : {}),
      } as RequestInit);
      return { status: res.status, body: (await res.text()).slice(0, 20_000) };
    };
    try {
      const id = await p.identify(get);
      if (!id) return null;
      const alreadyAdded = known.some((k) => k.type === p.type && new URL(k.baseUrl).host === new URL(base).host);
      return { type: p.type, name: h.guest ? `${labelOf(p.type)} (${h.guest})` : labelOf(p.type), baseUrl: base, confidence: id.confidence, version: id.version, alreadyAdded, source, guest: h.guest } satisfies DiscoveredService;
    } catch {
      return null;
    }
  });
  return found.filter(Boolean) as DiscoveredService[];
}

const LABELS: Partial<Record<InstanceType, string>> = { qbittorrent: 'qBittorrent', audiobookshelf: 'Audiobookshelf', proxmox: 'Proxmox VE', agent: 'ControlARR helper' };
const labelOf = (t: InstanceType) => LABELS[t] ?? t.charAt(0).toUpperCase() + t.slice(1);
