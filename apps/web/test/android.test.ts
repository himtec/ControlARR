import { describe, expect, it } from 'vitest';
import { classifyShared, firstLink } from '../src/lib/share';
import { normalizeServer, notificationId, notificationTitle, shouldNotify } from '../src/lib/native';

describe('classifyShared', () => {
  it('recognises magnet links, also inside other text', () => {
    const m = 'magnet:?xt=urn:btih:abc123&dn=Some+Show';
    expect(classifyShared(m)).toEqual({ kind: 'torrent', url: m });
    expect(classifyShared(`Look: ${m}`)).toEqual({ kind: 'torrent', url: m });
  });

  it('recognises .torrent URLs', () => {
    expect(classifyShared('https://example.org/files/x.torrent')).toEqual({ kind: 'torrent', url: 'https://example.org/files/x.torrent' });
  });

  it('maps IMDb links to Radarr and Sonarr lookups', () => {
    const t = classifyShared('Watch this https://m.imdb.com/title/tt0944947/?ref_=x');
    expect(t).toMatchObject({ kind: 'media', term: 'imdb:tt0944947', types: ['radarr', 'sonarr'] });
  });

  it('maps TMDB movie and tv links', () => {
    expect(classifyShared('https://www.themoviedb.org/movie/603-the-matrix')).toMatchObject({ kind: 'media', term: 'tmdb:603', types: ['radarr'] });
    expect(classifyShared('https://www.themoviedb.org/tv/1399-game-of-thrones')).toMatchObject({ kind: 'media', term: 'tmdb:1399', types: ['sonarr'] });
  });

  it('maps TVDB ids and slugs', () => {
    expect(classifyShared('https://thetvdb.com/?tab=series&id=121361')).toMatchObject({ kind: 'media', term: 'tvdb:121361', types: ['sonarr'] });
    expect(classifyShared('https://thetvdb.com/series/game-of-thrones')).toMatchObject({ kind: 'media', term: 'game of thrones', types: ['sonarr'] });
  });

  it('maps MusicBrainz artists to Lidarr', () => {
    expect(classifyShared('https://musicbrainz.org/artist/a74b1b7f-71a5-4011-9441-d0b5e4122711')).toMatchObject({
      kind: 'media',
      term: 'lidarr:a74b1b7f-71a5-4011-9441-d0b5e4122711',
      types: ['lidarr'],
    });
  });

  it('falls back to text', () => {
    expect(classifyShared('  The Expanse  ')).toEqual({ kind: 'text', text: 'The Expanse' });
    expect(firstLink('see (https://example.org/a).')).toBe('https://example.org/a');
  });
});

describe('normalizeServer', () => {
  it('adds http:// and strips trailing slashes and /api', () => {
    expect(normalizeServer('192.168.1.10:8455')).toBe('http://192.168.1.10:8455');
    expect(normalizeServer('http://192.168.1.10:8455/')).toBe('http://192.168.1.10:8455');
    expect(normalizeServer('http://controlarr.lan:8455/api')).toBe('http://controlarr.lan:8455');
    expect(normalizeServer('https://ctl.example/sub/')).toBe('https://ctl.example/sub');
  });
  it('rejects non-addresses', () => {
    expect(normalizeServer('')).toBeNull();
    expect(normalizeServer('not an address')).toBeNull();
    expect(normalizeServer('ftp://x')).toBeNull();
  });
});

describe('notifications', () => {
  it('notifies alerts and imports per the phone toggles and gateway rules', () => {
    expect(shouldNotify({ kind: 'vpn_down', severity: 'err' }, undefined, true, false)).toBe(true);
    expect(shouldNotify({ kind: 'vpn_down', severity: 'err' }, undefined, false, true)).toBe(false);
    expect(shouldNotify({ kind: 'media_imported', severity: 'ok' }, undefined, true, true)).toBe(true);
    expect(shouldNotify({ kind: 'media_imported', severity: 'ok' }, undefined, true, false)).toBe(false);
    expect(shouldNotify({ kind: 'media_grabbed', severity: 'info' }, undefined, true, true)).toBe(false);
    expect(shouldNotify({ kind: 'media_failed', severity: 'warn' }, undefined, true, true)).toBe(true);
    expect(shouldNotify({ kind: 'ip_leak', severity: 'err' }, { ipLeak: false }, true, true)).toBe(false);
    expect(shouldNotify({ kind: 'service_up', severity: 'ok' }, undefined, true, true)).toBe(false);
  });
  it('titles carry words, not just colour', () => {
    expect(notificationTitle({ severity: 'err', title: 'VPN down' })).toBe('⛔ DOWN · VPN down');
    expect(notificationTitle({ severity: 'warn', title: 'x' })).toContain('WARNING');
  });
  it('ids are stable positive ints', () => {
    const a = notificationId('6f1c2a9e-0000-4000-8000-000000000000');
    expect(a).toBe(notificationId('6f1c2a9e-0000-4000-8000-000000000000'));
    expect(a).toBeGreaterThan(0);
    expect(a).toBeLessThan(2 ** 31);
  });
});
