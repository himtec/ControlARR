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
}

const READ = ['GET', 'HEAD'] as const;

/** Sonarr, Radarr, Lidarr, Readarr and Prowlarr share one API shape. */
const ARR_RULES: Rule[] = [
  { path: /^api\/v\d+\/[a-z]/i },
  { methods: READ, path: /^MediaCover\//i },
  // Cover art that the app reports with a path of its own.
  { methods: READ, path: /\.(jpe?g|png|webp|gif)$/i },
];
/** The host config holds the API key and the UI password. */
const ARR_DENIED = /^api\/v\d+\/config\/host(\/|$)/i;

const RULES: Partial<Record<InstanceType, Rule[]>> = {
  sonarr: ARR_RULES,
  radarr: ARR_RULES,
  lidarr: ARR_RULES,
  readarr: ARR_RULES,
  prowlarr: ARR_RULES,
  // Torrents and speed limits only: `app/…` holds preferences with proxy and mail passwords.
  qbittorrent: [{ path: /^api\/v2\/(torrents|transfer|sync)\/[A-Za-z]+$/ }],
  // Pictures.
  plex: [{ methods: READ, path: /^photo\/:\/transcode$/ }],
  jellyfin: [{ methods: READ, path: /^Items\/[\w-]+\/Images\/[A-Za-z]+(\/\d+)?$/ }],
  audiobookshelf: [{ methods: READ, path: /^api\/items\/[\w-]+\/cover$/ }],
  tautulli: [{ methods: READ, path: /^api\/v2$/, query: (q) => q.getAll('cmd').length === 1 && q.get('cmd') === 'pms_image_proxy' }],
  // Pause or resume a worker.
  tdarr: [{ methods: ['POST'], path: /^api\/v2\/update-node$/ }],
};

/**
 * The router has already decoded the path once. Anything that a second parser could read
 * differently (dot segments, encoded characters, a query or fragment inside the path) is refused
 * here, so the rules above see exactly the path the service will see.
 */
export function cleanSubPath(subPath: string): string | undefined {
  const path = subPath.replace(/^\/+/, '');
  if (/[\\?#%\u0000-\u001f\u007f]/.test(path)) return undefined;
  const segments = path.split('/');
  if (segments.some((s, i) => s === '.' || s === '..' || (s === '' && i !== segments.length - 1))) return undefined;
  return path;
}

/** Returns a reason when the passthrough must refuse this call, else undefined. */
export function passthroughDenied(type: InstanceType, subPath: string, method = 'GET', query = new URLSearchParams()): string | undefined {
  const path = cleanSubPath(subPath);
  if (path === undefined) return 'This path is not valid.';
  // The helper: nothing but its own fixed list of actions is ever forwarded.
  if (type === 'agent') return isHelperRoute(method, `/${path}`) ? undefined : 'The helper only accepts its fixed list of actions.';
  const rules = RULES[type];
  if (!rules) return 'ControlARR reads this service through its own routes so its secrets never reach the browser.';
  if (rules === ARR_RULES && ARR_DENIED.test(path)) return 'This endpoint returns credentials, so ControlARR does not pass it through.';
  const ok = rules.some((r) => (!r.methods || r.methods.includes(method)) && r.path.test(path) && (!r.query || r.query(query)));
  return ok ? undefined : 'ControlARR does not use this endpoint, so it does not pass it through.';
}
