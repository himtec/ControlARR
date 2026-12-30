import { describe, expect, it } from 'vitest';
import { parseDashy } from '../src/lib/dashy';

const conf = `
pageInfo:
  title: Home
sections:
  - name: Media
    items:
      - title: Sonarr
        url: http://192.168.1.20:8989/
      - title: Movies
        url: http://192.168.1.20:7878
      - title: Torrents
        url: http://192.168.1.20:8080
      - title: Router
        url: http://192.168.1.1
      - title: Proxmox
        url: https://192.168.1.5:8006
    widgets:
      - type: sonarr-calendar
        options:
          hostname: http://192.168.1.20:8989
          apiKey: abc123
`;

describe('parseDashy', () => {
  it('finds services by name or default port', () => {
    const r = parseDashy(conf);
    expect(r.map((x) => [x.type, x.baseUrl])).toEqual([
      ['sonarr', 'http://192.168.1.20:8989'],
      ['radarr', 'http://192.168.1.20:7878'],
      ['qbittorrent', 'http://192.168.1.20:8080'],
      ['proxmox', 'https://192.168.1.5:8006'],
    ]);
  });
  it('picks up API keys from widgets for the matching host', () => {
    const r = parseDashy(conf);
    expect(r[0]).toMatchObject({ apiKey: 'abc123', apiKeyFound: true });
    expect(r[1].apiKeyFound).toBe(false);
  });
  it('ignores files without sections', () => {
    expect(parseDashy('pageInfo: {}')).toEqual([]);
  });
});
