/**
 * Classify text shared to the Android app ("Share → ControlARR") into something ControlARR can act on.
 * Pure functions: unit-tested in test/share.test.ts.
 */
import type { InstanceType } from '@controlarr/shared';

export type SharedTarget =
  /** A magnet link or a URL to a .torrent file: add to qBittorrent. */
  | { kind: 'torrent'; url: string }
  /** A movie/series/artist id: open "Add" in the matching *arr with this lookup term. */
  | { kind: 'media'; term: string; label: string; types: InstanceType[] }
  /** Anything else: offer a library search with the text. */
  | { kind: 'text'; text: string };

const URL_RE = /\b(?:https?:\/\/|magnet:\?)[^\s<>"']+/i;

/** Shared text often wraps the link ("Check this out: https://…"). Take the first link, else the text. */
export function firstLink(text: string): string | undefined {
  return text.match(URL_RE)?.[0].replace(/[).,;!?]+$/, '');
}

export function classifyShared(raw: string): SharedTarget {
  const text = raw.trim();
  const link = firstLink(text) ?? text;

  if (/^magnet:\?/i.test(link)) return { kind: 'torrent', url: link };

  let url: URL | undefined;
  try {
    url = new URL(link);
  } catch {
    /* not a URL */
  }
  if (url && /^https?:$/.test(url.protocol)) {
    const host = url.hostname.replace(/^(www|m)\./, '').toLowerCase();
    const path = url.pathname;

    if (/\.torrent$/i.test(path)) return { kind: 'torrent', url: url.toString() };

    // IMDb: movies and series share the tt id space, so offer both Radarr and Sonarr.
    const imdb = /imdb\.com$/.test(host) && path.match(/\/title\/(tt\d+)/i);
    if (imdb) return { kind: 'media', term: `imdb:${imdb[1].toLowerCase()}`, label: `IMDb ${imdb[1]}`, types: ['radarr', 'sonarr'] };

    if (host === 'themoviedb.org') {
      const m = path.match(/\/(movie|tv)\/(\d+)/);
      if (m) {
        return m[1] === 'movie'
          ? { kind: 'media', term: `tmdb:${m[2]}`, label: `TMDB movie ${m[2]}`, types: ['radarr'] }
          : { kind: 'media', term: `tmdb:${m[2]}`, label: `TMDB series ${m[2]}`, types: ['sonarr'] };
      }
    }

    if (host === 'thetvdb.com') {
      const id = url.searchParams.get('id') ?? path.match(/\/(?:series|dereferrer\/series)\/(\d+)(?:\/|$)/)?.[1];
      if (id && /^\d+$/.test(id)) return { kind: 'media', term: `tvdb:${id}`, label: `TVDB ${id}`, types: ['sonarr'] };
      const slug = path.match(/\/series\/([a-z0-9-]+)/i)?.[1];
      if (slug) return { kind: 'media', term: slug.replace(/-/g, ' '), label: `TVDB “${slug}”`, types: ['sonarr'] };
      const movie = path.match(/\/movies\/([a-z0-9-]+)/i)?.[1];
      if (movie) return { kind: 'media', term: movie.replace(/-/g, ' '), label: `TVDB “${movie}”`, types: ['radarr'] };
    }

    if (host === 'musicbrainz.org') {
      const mb = path.match(/\/artist\/([0-9a-f-]{36})/i);
      if (mb) return { kind: 'media', term: `lidarr:${mb[1].toLowerCase()}`, label: `MusicBrainz artist`, types: ['lidarr'] };
    }
  }

  return { kind: 'text', text: text.slice(0, 500) };
}

/** Decode the base64 payload of a shared .torrent file into a File for addTorrents(). */
export function base64ToFile(b64: string, name: string): File {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const fileName = /\.torrent$/i.test(name) ? name : `${name || 'shared'}.torrent`;
  return new File([bytes], fileName, { type: 'application/x-bittorrent' });
}
