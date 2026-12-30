import { ARR_API, ARR_APP_NAME, type SystemStatus, type TestResult } from '@controlarr/shared';
import type { Instance } from '../store';
import { UpstreamError, type Upstream } from '../upstream';
import { getPublicIp, getVpnState } from './gluetun';
import { ADAPTERS } from '../features/registry';

/** Connection test for the Settings form: version, latency and a fix hint on failure. */
export async function testInstance(up: Upstream, inst: Instance): Promise<TestResult> {
  const t0 = performance.now();
  const ms = () => Math.round(performance.now() - t0);
  try {
    const adapter = ADAPTERS[inst.type];
    if (adapter?.test) {
      const r = await adapter.test(up, inst);
      return { ...r, latencyMs: r.latencyMs ?? ms() };
    }
    switch (inst.type) {
      case 'sonarr':
      case 'radarr':
      case 'lidarr':
      case 'prowlarr': {
        if (!inst.apiKey) return { ok: false, message: 'API key is required', hint: 'Settings → General → API Key' };
        const s = await up.json<SystemStatus>(inst, `${ARR_API[inst.type]}/system/status`);
        const expected = ARR_APP_NAME[inst.type]!;
        if (s.appName && s.appName !== expected)
          return { ok: false, message: `That is ${s.appName}, not ${expected}`, version: s.version, latencyMs: ms() };
        return { ok: true, message: `Connected to ${s.appName ?? expected}`, version: s.version, latencyMs: ms() };
      }
      case 'qbittorrent': {
        up.reset(inst.id);
        const version = await up.text(inst, '/api/v2/app/version');
        const api = await up.text(inst, '/api/v2/app/webapiVersion').catch(() => '');
        return { ok: true, message: `Connected to qBittorrent${api ? ` (Web API ${api})` : ''}`, version: version.trim(), latencyMs: ms() };
      }
      case 'gluetun': {
        const { state } = await getVpnState(up, inst);
        const ip = await getPublicIp(up, inst).catch(() => undefined);
        return {
          ok: true,
          message: `Control server OK · VPN ${state}${ip?.public_ip ? ` · ${ip.public_ip}${ip.country ? ` (${ip.country})` : ''}` : ''}`,
          latencyMs: ms(),
        };
      }
      case 'plex': {
        const json = { headers: { Accept: 'application/json' } };
        // /status/sessions needs a valid token, unlike /identity.
        await up.json(inst, '/status/sessions', json);
        const id = await up.json<{ MediaContainer: { version?: string } }>(inst, '/identity', json);
        return { ok: true, message: 'Connected to Plex', version: id.MediaContainer.version, latencyMs: ms() };
      }
      case 'jellyfin': {
        const info = await up.json<{ ServerName?: string; Version?: string }>(inst, '/System/Info');
        return { ok: true, message: `Connected to Jellyfin${info.ServerName ? ` (${info.ServerName})` : ''}`, version: info.Version, latencyMs: ms() };
      }
      case 'proxmox': {
        const v = await up.json<{ data: { version: string } }>(inst, '/api2/json/version');
        const perms = await up.json<{ data: Record<string, Record<string, number>> }>(inst, '/api2/json/access/permissions').catch(() => ({ data: {} }));
        const power = Object.values(perms.data).some((p) => p['VM.PowerMgmt'] === 1);
        return { ok: true, message: `Connected to Proxmox VE${power ? ' · can start/stop guests' : ' · read-only'}`, version: v.data.version, latencyMs: ms() };
      }
      case 'tdarr': {
        const st = await up.json<{ version?: string; status?: string }>(inst, '/api/v2/status');
        return { ok: true, message: `Connected to Tdarr${st.status ? ` (${st.status})` : ''}`, version: st.version, latencyMs: ms() };
      }
      case 'audiobookshelf': {
        const st = await up.json<{ serverVersion?: string }>(inst, '/status');
        const me = await up.json<{ username?: string; type?: string }>(inst, '/api/me');
        const kind = absTokenKind(inst.apiKey);
        const legacy = kind === 'legacy' && versionAtLeast(st.serverVersion, 2, 26);
        return {
          ok: true,
          message: `Connected to Audiobookshelf as ${me.username ?? 'user'}${me.type ? ` (${me.type})` : ''}${kind === 'api' ? ' with an API key' : ''}${legacy ? ' · ⚠ legacy user token: create an API key in Settings → API Keys and use that instead' : ''}`,
          version: st.serverVersion,
          latencyMs: ms(),
        };
      }
      case 'immich': {
        const v = await up.json<{ major: number; minor: number; patch: number }>(inst, '/api/server/version');
        await up.json(inst, '/api/users/me');
        return { ok: true, message: 'Connected to Immich', version: `${v.major}.${v.minor}.${v.patch}`, latencyMs: ms() };
      }
      case 'cloudflare': {
        const t = await up.json<{ result?: { status?: string } }>(inst, '/user/tokens/verify');
        if (!inst.options?.accountId) return { ok: false, message: `Token ${t.result?.status ?? 'ok'}, but the account ID is missing`, hint: 'Dashboard → any domain → Overview → Account ID.', latencyMs: ms() };
        await up.json(inst, `/accounts/${inst.options.accountId}/cfd_tunnel?per_page=1`);
        return { ok: true, message: `Cloudflare token ${t.result?.status ?? 'active'} · tunnels readable`, latencyMs: ms() };
      }
      case 'agent': {
        const list = await up.json<unknown[]>(inst, '/v1/containers');
        const h = await up.json<{ version?: string }>(inst, '/health').catch(() => ({}) as { version?: string });
        return { ok: true, message: `Helper connected · ${list.length} containers`, version: h.version, latencyMs: ms() };
      }
    }
    return { ok: false, message: 'Unsupported service type' };
  } catch (err) {
    const e = err instanceof UpstreamError ? err : new UpstreamError((err as Error).message);
    return { ok: false, message: e.message, hint: e.hint, latencyMs: ms() };
  } finally {
    if (inst.id === 'unsaved') up.reset(inst.id);
  }
}

/**
 * Audiobookshelf 2.26+ issues API keys (JWT with type "api") and deprecates the legacy
 * per-user token (JWT with no type). Decodes the payload only; nothing is verified here.
 */
export function absTokenKind(token: string | undefined): 'api' | 'legacy' | 'unknown' {
  const part = token?.split('.')[1];
  if (!part) return 'unknown';
  try {
    const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as { type?: string; userId?: string };
    if (payload.type === 'api') return 'api';
    if (!payload.type && payload.userId) return 'legacy';
    return 'unknown';
  } catch {
    return 'unknown';
  }
}

export function versionAtLeast(v: string | undefined, major: number, minor: number): boolean {
  const m = /^v?(\d+)\.(\d+)/.exec(v ?? '');
  if (!m) return false;
  return Number(m[1]) > major || (Number(m[1]) === major && Number(m[2]) >= minor);
}
