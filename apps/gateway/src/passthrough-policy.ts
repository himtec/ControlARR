import type { InstanceType } from '@controlarr/shared';
import { isHelperRoute } from './helper/helper';

/**
 * Types whose raw API hands out secrets (server passwords, API keys in download links,
 * container env, full configs). The web app talks to them only through normalised
 * gateway routes (/api/downloads, /api/infra), so the generic /api/i passthrough is closed.
 */
const NO_PASSTHROUGH = new Set<InstanceType>([
  'sabnzbd', 'nzbget', 'transmission', 'deluge',
  'jackett', 'autobrr', 'portainer', 'pihole', 'adguard', 'truenas',
]);

/** Individual endpoints that return credentials on otherwise-open types. */
const DENIED_PATHS: Partial<Record<InstanceType, RegExp>> = {
  // qBittorrent preferences include proxy and mail passwords.
  qbittorrent: /^api\/v2\/app\/preferences$/i,
  // *arr host config includes the API key and UI password.
  sonarr: /^api\/v3\/config\/host/i,
  radarr: /^api\/v3\/config\/host/i,
  lidarr: /^api\/v1\/config\/host/i,
  readarr: /^api\/v1\/config\/host/i,
  prowlarr: /^api\/v1\/config\/host/i,
};

/** Returns a reason when the passthrough must refuse this call, else undefined. */
export function passthroughDenied(type: InstanceType, subPath: string, method = 'GET'): string | undefined {
  // The helper: nothing but its own fixed list of actions is ever forwarded.
  if (type === 'agent') return isHelperRoute(method, `/${subPath.replace(/^\/+/, '')}`) ? undefined : 'The helper only accepts its fixed list of actions.';
  if (NO_PASSTHROUGH.has(type)) return 'ControlARR reads this service through its own routes so its secrets never reach the browser.';
  const path = subPath.replace(/^\/+/, '');
  if (DENIED_PATHS[type]?.test(path)) return 'This endpoint returns credentials, so ControlARR does not pass it through.';
  return undefined;
}
