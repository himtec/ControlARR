import { randomUUID } from 'node:crypto';
import type { JackettIndexer, JackettResult, JackettSearch } from '@controlarr/shared';
import type { Instance } from '../../store';
import { UpstreamError, type Upstream } from '../../upstream';
import { num, str } from './util';

// ---------------------------------------------------------------- indexers

interface RawIndexer {
  id?: string;
  name?: string;
  type?: string;
  configured?: boolean;
  site_link?: string;
  language?: string;
  last_error?: string;
}

export function normaliseIndexers(raw: RawIndexer[]): JackettIndexer[] {
  return (Array.isArray(raw) ? raw : [])
    .filter((r) => r.id && r.configured !== false)
    .map((r) => ({ id: r.id!, name: r.name ?? r.id!, privacy: str(r.type), language: str(r.language), siteLink: str(r.site_link), lastError: str(r.last_error) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const xmlDecode = (s: string) =>
  s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** Torznab `t=indexers` XML (works with only the API key, even when an admin password is set). */
export function parseTorznabIndexers(xml: string): JackettIndexer[] {
  const out: JackettIndexer[] = [];
  for (const m of xml.matchAll(/<indexer\b([^>]*)>([\s\S]*?)<\/indexer>/g)) {
    const attrs = m[1];
    const body = m[2];
    const id = attrs.match(/\bid="([^"]+)"/)?.[1];
    if (!id || /\bconfigured="false"/.test(attrs)) continue;
    const tag = (t: string) => {
      const v = body.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`))?.[1];
      return v !== undefined ? xmlDecode(v).trim() || undefined : undefined;
    };
    out.push({ id, name: tag('title') ?? id, privacy: tag('type'), language: tag('language'), siteLink: tag('link') });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export async function jackettIndexers(up: Upstream, inst: Instance): Promise<JackettIndexer[]> {
  try {
    // JSON endpoint used by Jackett's own UI. With an admin password set it may require the UI cookie and redirect.
    return normaliseIndexers(await up.json<RawIndexer[]>(inst, '/api/v2.0/indexers?configured=true'));
  } catch (err) {
    if (!(err instanceof UpstreamError) || (err.status ?? 0) >= 500) throw err;
    const xml = await up.text(inst, '/api/v2.0/indexers/all/results/torznab/api?t=indexers&configured=true');
    return parseTorznabIndexers(xml);
  }
}

// ---------------------------------------------------------------- search

interface RawResult {
  Title?: string;
  Guid?: string;
  Link?: string | null;
  Details?: string | null;
  Comments?: string | null;
  PublishDate?: string;
  Size?: number;
  Seeders?: number | null;
  Peers?: number | null;
  Grabs?: number | null;
  Tracker?: string;
  TrackerId?: string;
  MagnetUri?: string | null;
  CategoryDesc?: string | null;
}

interface RawSearch {
  Results?: RawResult[];
  Indexers?: Array<{ ID?: string; Name?: string; Status?: number; Results?: number; Error?: string | null }>;
}

/** Download links stay in the gateway: they carry Jackett's API key. ref → { instance, link }. */
const LINKS = new Map<string, { iid: string; link: string; at: number }>();
const LINK_TTL = 2 * 3600_000;
const LINK_MAX = 5000;

function remember(iid: string, link: string): string {
  const now = Date.now();
  if (LINKS.size >= LINK_MAX) {
    for (const [k, v] of LINKS) if (now - v.at > LINK_TTL || LINKS.size >= LINK_MAX) LINKS.delete(k);
  }
  const ref = randomUUID();
  LINKS.set(ref, { iid, link, at: now });
  return ref;
}

export function recall(iid: string, ref: string): string | undefined {
  const v = LINKS.get(ref);
  if (!v || v.iid !== iid || Date.now() - v.at > LINK_TTL) return undefined;
  return v.link;
}

/** Peers in Torznab/Jackett include seeders; we show leechers = peers − seeders. */
export function normaliseResults(iid: string, raw: RawSearch, keep: (iid: string, link: string) => string = remember): JackettSearch {
  const results: JackettResult[] = (raw.Results ?? [])
    .filter((r) => r.Title && (r.Link || r.MagnetUri))
    .map((r) => {
      const magnet = str(r.MagnetUri ?? undefined);
      const link = str(r.Link ?? undefined);
      const info = str(r.Details ?? undefined) ?? str(r.Comments ?? undefined);
      return {
        ref: keep(iid, link ?? magnet!),
        title: r.Title!,
        size: num(r.Size) ?? 0,
        seeders: num(r.Seeders),
        peers: num(r.Peers),
        grabs: num(r.Grabs),
        tracker: r.Tracker ?? r.TrackerId ?? 'Unknown',
        trackerId: str(r.TrackerId),
        magnetUri: magnet,
        hasLink: Boolean(link),
        publishDate: str(r.PublishDate),
        category: str(r.CategoryDesc ?? undefined),
        // Only plain web pages; a Jackett-proxied URL could carry the API key.
        infoUrl: info && /^https?:\/\//.test(info) && !/apikey=/i.test(info) ? info : undefined,
      };
    });
  const indexers = (raw.Indexers ?? []).map((i) => ({ id: i.ID ?? '', name: i.Name ?? i.ID ?? '', results: num(i.Results) ?? 0, error: str(i.Error ?? undefined) }));
  return { results, indexers };
}

export async function jackettSearch(up: Upstream, inst: Instance, query: string, opts: { categories?: number[]; trackers?: string[] } = {}): Promise<JackettSearch> {
  const qs = new URLSearchParams({ Query: query });
  for (const c of opts.categories ?? []) qs.append('Category[]', String(c));
  for (const t of opts.trackers ?? []) qs.append('Tracker[]', t);
  // Searching every indexer can take a while (Jackett waits for the slowest one).
  const raw = await up.json<RawSearch>(inst, `/api/v2.0/indexers/all/results?${qs}`, { timeoutMs: 120_000 });
  return normaliseResults(inst.id, raw);
}

// ---------------------------------------------------------------- grab → qBittorrent

/**
 * Send a result to qBittorrent. Magnets go as URLs. For download links the gateway fetches the
 * .torrent from Jackett itself (qBittorrent sits behind the VPN and may not reach the LAN), and
 * falls back to handing qBittorrent the link if that fails.
 */
export async function jackettGrab(up: Upstream, jackett: Instance, qbit: Instance, link: string): Promise<'magnet' | 'file' | 'url'> {
  const add = async (fd: FormData) => {
    const res = await up.request(qbit, '/api/v2/torrents/add', { method: 'POST', body: fd, timeoutMs: 30_000 });
    const text = await res.text();
    if (!res.ok) throw new UpstreamError(`qBittorrent: HTTP ${res.status}`, res.status);
    if (text.trim() === 'Fails.') throw new UpstreamError('qBittorrent rejected the torrent', 422, 'It may already be in the list, or the file is not a valid torrent.');
  };
  const addUrl = async (u: string) => {
    const fd = new FormData();
    fd.append('urls', u);
    await add(fd);
  };
  if (link.startsWith('magnet:')) {
    await addUrl(link);
    return 'magnet';
  }
  let file: Buffer | undefined;
  let magnet: string | undefined;
  try {
    const u = new URL(link);
    if (u.origin === new URL(jackett.baseUrl).origin) {
      const res = await up.request(jackett, u.pathname.replace(new URL(jackett.baseUrl).pathname.replace(/\/+$/, ''), '') + u.search, { timeoutMs: 60_000 });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location') ?? '';
        if (loc.startsWith('magnet:')) magnet = loc;
      } else if (res.ok) {
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf[0] === 0x64 /* 'd' — bencoded dictionary */) file = buf;
      }
    }
  } catch {
    /* fall back to letting qBittorrent fetch the link */
  }
  if (magnet) {
    await addUrl(magnet);
    return 'magnet';
  }
  if (file) {
    const fd = new FormData();
    fd.append('torrents', new Blob([new Uint8Array(file)], { type: 'application/x-bittorrent' }), 'release.torrent');
    await add(fd);
    return 'file';
  }
  await addUrl(link);
  return 'url';
}
