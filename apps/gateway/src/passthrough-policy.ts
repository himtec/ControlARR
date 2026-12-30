import type { InstanceType } from '@controlarr/shared';
import { isHelperRoute } from './helper/helper';

/**
 * The passthrough (/api/i/<id>/…) forwards a request to a service with its stored key added.
 * It is closed unless a rule below opens it: each type lists the calls the web app really
 * makes. Everything else (settings, backups, host config, types read through the gateway's
 * own routes) is refused, so a signed-in browser can never read a stored key back.
 */
interface Rule {
  /** Allowed methods. Left out: any method. */
  methods?: readonly string[];
  path: RegExp;
  /** Extra check on the query string. */
  query?: (q: URLSearchParams) => boolean;
  /** A picture: the only kind of rule a picture token (Android <img> tags) may use. */
  picture?: true;
}

const READ = ['GET', 'HEAD'] as const;

const rx = (parts: string[]) => new RegExp(`^api/v\\d+/(${parts.join('|')})$`);

/**
 * Sonarr, Radarr, Lidarr, Readarr and Prowlarr share one API shape. Only the calls the web app
 * makes are open. Settings, notifications, backups, the host config and the "test" and
 * "save" calls of download clients, apps and connections stay closed: those are the places
 * where one of these apps can be made to show or send a key it holds.
 */
const ITEM = '(series|movie|artist|author)';
const ARR_RULES: Rule[] = [
  {
    methods: READ,
    path: rx([
      ITEM, `${ITEM}/\\d+`, `${ITEM}/lookup`, 'album', 'book', 'episode', 'episodefile', 'calendar', 'queue', 'history',
      'wanted/(missing|cutoff)', 'qualityprofile', 'metadataprofile', 'rootfolder', 'release', 'log', 'tag', 'command', 'command/\\d+',
      // Prowlarr
      'indexer', 'indexerstatus', 'indexerstats', 'indexerproxy', 'indexerproxy/schema', 'applications', 'downloadclient', 'search',
    ]),
  },
  { methods: ['POST'], path: rx([ITEM, 'command', 'release', 'search', 'tag', 'indexerproxy', 'indexer/testall']) },
  { methods: ['PUT'], path: rx([`${ITEM}/\\d+`, `${ITEM}/editor`, '(episode|album|book)/monitor', 'indexer/\\d+']) },
  { methods: ['DELETE'], path: rx([`${ITEM}/\\d+`, `${ITEM}/editor`, 'queue/\\d+']) },
  { methods: READ, path: /^(MediaCover\/|api\/v\d+\/mediacover\/)/i, picture: true },
  // Cover art that the app reports with a path of its own (never an API path).
  { methods: READ, path: /^(?!api\/).*\.(jpe?g|png|webp|gif)$/i, picture: true },
];

/** Tautulli takes its command from the query, so only the picture command with its own parameters passes. */
const TAUTULLI_PARAMS = new Set(['cmd', 'img', 'rating_key', 'width', 'height', 'fallback', 'opacity', 'background', 'blur', 'img_format', 'refresh']);
function tautulliPicture(q: URLSearchParams): boolean {
  const seen = new Set<string>();
  for (const [k, v] of q) {
    // One value per name, and no ";" (some parsers split a query on it).
    if (!TAUTULLI_PARAMS.has(k) || seen.has(k) || /[;\u0000-\u001f]/.test(v)) return false;
    seen.add(k);
  }
  return q.get('cmd') === 'pms_image_proxy';
}

const RULES: Partial<Record<InstanceType, Rule[]>> = {
  sonarr: ARR_RULES,
  radarr: ARR_RULES,
  lidarr: ARR_RULES,
  readarr: ARR_RULES,
  prowlarr: ARR_RULES,
  // Torrents and speed limits only: `app/…` holds preferences with proxy and mail passwords.
  qbittorrent: [{ path: /^api\/v2\/(torrents|transfer|sync)\/[A-Za-z]+$/ }],
  // Pictures.
  plex: [{ methods: READ, path: /^photo\/:\/transcode$/, picture: true }],
  jellyfin: [{ methods: READ, path: /^Items\/[\w-]+\/Images\/[A-Za-z]+(\/\d+)?$/, picture: true }],
  audiobookshelf: [{ methods: READ, path: /^api\/items\/[\w-]+\/cover$/, picture: true }],
  tautulli: [{ methods: READ, path: /^api\/v2$/, query: tautulliPicture, picture: true }],
  // Pause or resume a worker.
  tdarr: [{ methods: ['POST'], path: /^api\/v2\/update-node$/ }],
};

/**
 * The router has already decoded the path once. Only plain characters are let through, so no
 * second parser (ours when it builds the address, or the service's) can read the path
 * differently from the rules above: no encoded characters, spaces, ";", dot segments,
 * trailing dots, or a query or fragment inside the path.
 */
export function cleanSubPath(subPath: string): string | undefined {
  const path = subPath.replace(/^\/+/, '');
  const segments = path.split('/');
  const last = segments.length - 1;
  for (const [i, s] of segments.entries()) {
    if (s === '' && i === last && i > 0) continue; // one trailing slash
    if (!/^[A-Za-z0-9._~:@-]+$/.test(s) || /^\.+$/.test(s) || s.endsWith('.')) return undefined;
  }
  return path;
}

/**
 * Returns a reason when the passthrough must refuse this call, else undefined.
 * `pictureOnly`: the caller holds a picture token and no session.
 */
export function passthroughDenied(type: InstanceType, subPath: string, method = 'GET', query = new URLSearchParams(), pictureOnly = false): string | undefined {
  const path = cleanSubPath(subPath);
  if (path === undefined) return 'This path is not valid.';
  // The helper: nothing but its own fixed list of actions is ever forwarded.
  if (type === 'agent') return !pictureOnly && isHelperRoute(method, `/${path}`) ? undefined : 'The helper only accepts its fixed list of actions.';
  const rules = RULES[type];
  if (!rules) return 'ControlARR reads this service through its own routes so its secrets never reach the browser.';
  const ok = rules.some((r) => (!pictureOnly || r.picture) && (!r.methods || r.methods.includes(method)) && r.path.test(path) && (!r.query || r.query(query)));
  return ok ? undefined : 'ControlARR does not use this endpoint, so it does not pass it through.';
}
