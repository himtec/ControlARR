import { Agent as UndiciAgent, fetch as undiciFetch } from 'undici';
import type { Instance } from './store';

/** Only used for instances where the user ticked "accept self-signed certificate" (e.g. Proxmox :8006). */
const insecureAgent = new UndiciAgent({ connect: { rejectUnauthorized: false } });

export class UpstreamError extends Error {
  constructor(
    message: string,
    public status?: number,
    public hint?: string,
  ) {
    super(message);
  }
}

export interface UpstreamInit {
  method?: string;
  headers?: Record<string, string>;
  body?: BodyInit | null;
  timeoutMs?: number;
}

export function joinUrl(base: string, path: string): string {
  const b = base.replace(/\/+$/, '');
  const p = path.replace(/^\/+/, '');
  const full = new URL(`${b}/${p}`);
  // Never let a crafted path escape the configured origin, or the URL base below it
  // (another app behind the same reverse proxy must never receive this service's key).
  const root = new URL(b);
  const basePath = root.pathname.replace(/\/+$/, '');
  if (full.origin !== root.origin) throw new UpstreamError('Path escapes instance origin', 400);
  if (basePath && full.pathname !== basePath && !full.pathname.startsWith(`${basePath}/`)) throw new UpstreamError('Path escapes instance URL base', 400);
  return full.toString();
}

/** Turn low-level fetch failures into messages a person can act on. */
export function describeFetchError(err: unknown): UpstreamError {
  if (err instanceof UpstreamError) return err;
  const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } };
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError')
    return new UpstreamError('Timed out', 504, 'The service did not answer in time. Is it running?');
  const code = e?.cause?.code;
  switch (code) {
    case 'ECONNREFUSED':
      return new UpstreamError('Connection refused', 502, 'Nothing is listening on that IP/port. Check the address.');
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return new UpstreamError('Host unreachable', 502, 'Check the IP address and that the container/LXC is up.');
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return new UpstreamError('Hostname not found', 502, 'Use an IP address or a hostname your DNS can resolve.');
    case 'ECONNRESET':
      return new UpstreamError('Connection reset', 502);
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'SELF_SIGNED_CERT_IN_CHAIN':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
      return new UpstreamError('Self-signed certificate', 502, 'Tick "Accept self-signed certificate" for this service (normal for Proxmox on the LAN).');
  }
  return new UpstreamError(e?.cause?.message ?? e?.message ?? 'Request failed', 502);
}

/**
 * Makes authenticated requests to configured services. Credentials are injected here
 * and never leave the gateway.
 */
/** Services that take their API key as a query parameter. */
const QUERY_KEY: Partial<Record<Instance['type'], string>> = { sabnzbd: 'apikey', tautulli: 'apikey', jackett: 'apikey' };

const basic = (user: string, pass: string) => 'Basic ' + Buffer.from(`${user}:${pass}`).toString('base64');

/** Placeholder address stored for the helper on this machine; requests go to its Unix socket instead. */
export const LOCAL_HELPER_URL = 'http://local-helper';

export class Upstream {
  /** Set by the app: returns a reason when calls to this instance are not allowed right now. */
  gate?: (inst: Instance) => string | undefined;
  /** Unix socket of the local helper. */
  private localSocket?: string;
  private localAgent?: UndiciAgent;

  setLocalHelper(socketPath: string) {
    this.localSocket = socketPath;
    this.localAgent = new UndiciAgent({ connect: { socketPath } });
  }

  private qbitCookies = new Map<string, string>();
  private qbitLogins = new Map<string, Promise<void>>();
  /** Other session-based services: Transmission (session id), Deluge (cookie), Pi-hole v6 (sid). */
  private sessions = new Map<string, string>();
  private sessionLogins = new Map<string, Promise<void>>();

  /** Forget cached sessions (e.g. after the instance is edited). */
  reset(instanceId: string) {
    this.qbitCookies.delete(instanceId);
    this.qbitLogins.delete(instanceId);
    this.sessions.delete(instanceId);
    this.sessionLogins.delete(instanceId);
  }

  private authHeaders(inst: Instance): Record<string, string> {
    const h: Record<string, string> = {};
    switch (inst.type) {
      case 'sonarr':
      case 'radarr':
      case 'lidarr':
      case 'prowlarr':
        if (inst.apiKey) h['X-Api-Key'] = inst.apiKey;
        break;
      case 'plex':
        if (inst.apiKey) h['X-Plex-Token'] = inst.apiKey;
        h['X-Plex-Client-Identifier'] = 'controlarr';
        h['X-Plex-Product'] = 'ControlARR';
        break;
      case 'jellyfin':
        h['Authorization'] =
          `MediaBrowser Client="ControlARR", Device="Gateway", DeviceId="controlarr", Version="0.2.0"${inst.apiKey ? `, Token="${inst.apiKey}"` : ''}`;
        break;
      case 'agent':
        if (inst.apiKey) h['X-Agent-Token'] = inst.apiKey;
        break;
      case 'proxmox':
        if (inst.apiKey) h['Authorization'] = `PVEAPIToken=${inst.apiKey}`;
        break;
      case 'tdarr':
      case 'immich':
        if (inst.apiKey) h['x-api-key'] = inst.apiKey;
        break;
      case 'audiobookshelf':
      case 'cloudflare':
      case 'truenas':
        if (inst.apiKey) h['Authorization'] = `Bearer ${inst.apiKey}`;
        break;
      case 'overseerr':
      case 'jellyseerr':
      case 'readarr':
        if (inst.apiKey) h['X-Api-Key'] = inst.apiKey;
        break;
      case 'bazarr':
        if (inst.apiKey) h['X-API-KEY'] = inst.apiKey;
        break;
      case 'portainer':
        if (inst.apiKey) h['X-API-Key'] = inst.apiKey;
        break;
      case 'autobrr':
        if (inst.apiKey) h['X-API-Token'] = inst.apiKey;
        break;
      case 'nzbget':
      case 'adguard':
      case 'glances':
        if (inst.username || inst.password) h['Authorization'] = basic(inst.username ?? '', inst.password ?? '');
        break;
      case 'uptimekuma':
        // /metrics: empty username, API key as password.
        if (inst.apiKey) h['Authorization'] = basic('', inst.apiKey);
        break;
      case 'transmission': {
        if (inst.username || inst.password) h['Authorization'] = basic(inst.username ?? '', inst.password ?? '');
        const sid = this.sessions.get(inst.id);
        if (sid) h['X-Transmission-Session-Id'] = sid;
        break;
      }
      case 'deluge': {
        const cookie = this.sessions.get(inst.id);
        if (cookie) h['Cookie'] = cookie;
        break;
      }
      case 'pihole': {
        const sid = this.sessions.get(inst.id);
        if (sid) h['X-FTL-SID'] = sid;
        break;
      }
      case 'gluetun':
        if (inst.apiKey) h['X-API-Key'] = inst.apiKey;
        else if (inst.username && inst.password)
          h['Authorization'] = 'Basic ' + Buffer.from(`${inst.username}:${inst.password}`).toString('base64');
        break;
      case 'qbittorrent': {
        // qBittorrent's CSRF protection compares Referer/Origin with its own host.
        const origin = new URL(inst.baseUrl).origin;
        h['Referer'] = origin + '/';
        h['Origin'] = origin;
        const cookie = this.qbitCookies.get(inst.id);
        if (cookie) h['Cookie'] = cookie;
        break;
      }
    }
    return h;
  }

  private async qbitLogin(inst: Instance): Promise<void> {
    if (!inst.username && !inst.password) return; // auth bypassed for the subnet
    const pending = this.qbitLogins.get(inst.id);
    if (pending) return pending;
    const p = (async () => {
      const origin = new URL(inst.baseUrl).origin;
      let res: Response;
      try {
        res = await fetch(joinUrl(inst.baseUrl, '/api/v2/auth/login'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: origin + '/', Origin: origin },
          body: new URLSearchParams({ username: inst.username ?? '', password: inst.password ?? '' }),
          signal: AbortSignal.timeout(10_000),
          redirect: 'manual',
        });
      } catch (err) {
        throw describeFetchError(err);
      }
      const text = await res.text();
      if (res.status === 403)
        throw new UpstreamError(
          'qBittorrent refused the login',
          403,
          'Too many failed logins (IP banned for a while) or Host header validation is on.',
        );
      if (!res.ok || text.trim() !== 'Ok.')
        throw new UpstreamError('qBittorrent login failed', 401, 'Check the Web UI username and password.');
      const cookies = res.headers
        .getSetCookie()
        .map((c) => c.split(';')[0])
        .filter(Boolean);
      if (cookies.length) this.qbitCookies.set(inst.id, cookies.join('; '));
    })();
    this.qbitLogins.set(inst.id, p);
    try {
      await p;
    } finally {
      this.qbitLogins.delete(inst.id);
    }
  }

  /** Log in to session-based services (Deluge cookie, Pi-hole v6 sid). Transmission uses its 409 handshake instead. */
  private async sessionLogin(inst: Instance): Promise<void> {
    if (inst.type !== 'deluge' && inst.type !== 'pihole') return;
    if (!inst.password) return;
    const pending = this.sessionLogins.get(inst.id);
    if (pending) return pending;
    const p = (async () => {
      const f = (inst.options?.insecureTls ? undiciFetch : fetch) as typeof fetch;
      const extra = inst.options?.insecureTls ? { dispatcher: insecureAgent } : {};
      let res: Response;
      try {
        res =
          inst.type === 'deluge'
            ? await f(joinUrl(inst.baseUrl, '/json'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ method: 'auth.login', params: [inst.password], id: 1 }),
                signal: AbortSignal.timeout(10_000),
                redirect: 'manual',
                ...extra,
              } as RequestInit)
            : await f(joinUrl(inst.baseUrl, '/api/auth'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ password: inst.password }),
                signal: AbortSignal.timeout(10_000),
                redirect: 'manual',
                ...extra,
              } as RequestInit);
      } catch (err) {
        throw describeFetchError(err);
      }
      const body = (await res.json().catch(() => ({}))) as { result?: boolean; session?: { valid?: boolean; sid?: string } };
      if (inst.type === 'deluge') {
        if (!res.ok || body.result !== true) throw new UpstreamError('Deluge login failed', 401, 'Check the Deluge Web UI password.');
        const cookies = res.headers.getSetCookie().map((c) => c.split(';')[0]).filter(Boolean);
        if (cookies.length) this.sessions.set(inst.id, cookies.join('; '));
      } else {
        if (!res.ok || !body.session?.valid || !body.session.sid) throw new UpstreamError('Pi-hole login failed', 401, 'Use a Pi-hole v6 app password.');
        this.sessions.set(inst.id, body.session.sid);
      }
    })();
    this.sessionLogins.set(inst.id, p);
    try {
      await p;
    } finally {
      this.sessionLogins.delete(inst.id);
    }
  }

  async request(inst: Instance, path: string, init: UpstreamInit = {}): Promise<Response> {
    const blocked = this.gate?.(inst);
    if (blocked) throw new UpstreamError(blocked, 403);
    const local = inst.type === 'agent' && inst.options?.local === true;
    if (local && !this.localAgent) throw new UpstreamError('No helper is running on this machine', 503, 'Container control on this machine needs the Docker install with the Docker socket mounted.');
    let url = joinUrl(inst.baseUrl, path);
    const qk = QUERY_KEY[inst.type];
    if (qk && inst.apiKey) {
      const u = new URL(url);
      u.searchParams.set(qk, inst.apiKey);
      url = u.toString();
    }
    const doFetch = async () => {
      try {
        // Self-signed instances use undici's own fetch with a relaxed agent; everything else uses Node's fetch.
        const f = (inst.options?.insecureTls || local ? undiciFetch : fetch) as typeof fetch;
        return await f(url, {
          method: init.method ?? 'GET',
          headers: { Accept: 'application/json, */*', ...init.headers, ...this.authHeaders(inst) },
          body: init.body ?? undefined,
          signal: AbortSignal.timeout(init.timeoutMs ?? 15_000),
          redirect: 'manual',
          ...(local ? { dispatcher: this.localAgent } : inst.options?.insecureTls ? { dispatcher: insecureAgent } : {}),
        } as RequestInit);
      } catch (err) {
        throw describeFetchError(err);
      }
    };

    if (inst.type === 'qbittorrent' && !this.qbitCookies.has(inst.id)) await this.qbitLogin(inst);
    if ((inst.type === 'deluge' || inst.type === 'pihole') && !this.sessions.has(inst.id)) await this.sessionLogin(inst);
    let res = await doFetch();
    if (inst.type === 'qbittorrent' && res.status === 403 && (inst.username || inst.password)) {
      this.qbitCookies.delete(inst.id);
      await this.qbitLogin(inst);
      res = await doFetch();
    }
    // Transmission CSRF handshake: 409 carries the session id to use.
    if (inst.type === 'transmission' && res.status === 409) {
      const sid = res.headers.get('X-Transmission-Session-Id');
      if (sid) {
        this.sessions.set(inst.id, sid);
        res = await doFetch();
      }
    }
    // Pi-hole session expired.
    if (inst.type === 'pihole' && res.status === 401 && inst.password) {
      this.sessions.delete(inst.id);
      await this.sessionLogin(inst);
      res = await doFetch();
    }
    return res;
  }

  async json<T>(inst: Instance, path: string, init: UpstreamInit = {}): Promise<T> {
    const res = await this.request(inst, path, init);
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new UpstreamError(statusMessage(inst, res.status, body), res.status, statusHint(inst, res.status));
    }
    const text = await res.text();
    try {
      return (text ? JSON.parse(text) : undefined) as T;
    } catch {
      throw new UpstreamError(
        'Unexpected response (not JSON)',
        502,
        'The URL may point at a web page instead of the API. Check the URL base (e.g. /sonarr).',
      );
    }
  }

  async text(inst: Instance, path: string, init: UpstreamInit = {}): Promise<string> {
    const res = await this.request(inst, path, init);
    const body = await res.text();
    if (!res.ok) throw new UpstreamError(statusMessage(inst, res.status, body), res.status, statusHint(inst, res.status));
    return body;
  }

  /** POST form-encoded (qBittorrent style). */
  async form(inst: Instance, path: string, fields: Record<string, string>): Promise<string> {
    return this.text(inst, path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields),
    });
  }
}

function statusMessage(inst: Instance, status: number, body: string): string {
  if (status === 401) return 'Unauthorised';
  if (status === 403) return 'Forbidden';
  if (status === 404) return 'Not found';
  const snippet = body.slice(0, 200).replace(/\s+/g, ' ').trim();
  return `${inst.name}: HTTP ${status}${snippet ? ` — ${snippet}` : ''}`;
}

function statusHint(inst: Instance, status: number): string | undefined {
  if (status === 401 && ['sonarr', 'radarr', 'lidarr', 'prowlarr', 'readarr', 'overseerr', 'jellyseerr'].includes(inst.type))
    return 'API key rejected. Copy it from Settings → General.';
  if (status === 401 && inst.type === 'plex') return 'Plex token rejected. Get a fresh X-Plex-Token.';
  if (status === 401 && inst.type === 'jellyfin') return 'Jellyfin API key rejected. Create one in Dashboard → API Keys.';
  if (status === 401 && inst.type === 'agent') return 'The helper does not accept this server any more. Pair it again in Settings → Container control.';
  if (status === 401 && inst.type === 'proxmox') return 'Token rejected. Format: USER@REALM!TOKENID=SECRET, and the token needs at least PVEAuditor.';
  if (status === 401 && (inst.type === 'immich' || inst.type === 'audiobookshelf' || inst.type === 'tdarr')) return 'API key rejected.';
  if ((status === 401 || status === 403) && inst.type === 'cloudflare') return 'Token rejected or missing permissions (Tunnel: Read, Access: Apps Read).';
  if (status === 401 && inst.type === 'gluetun')
    return 'Gluetun control server needs auth. Add an API key role in its auth config.';
  if (status === 404) return 'Wrong URL base or an older/newer API version.';
  return undefined;
}
