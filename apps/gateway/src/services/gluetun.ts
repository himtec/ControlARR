import type { VpnState } from '@controlarr/shared';
import type { Instance } from '../store';
import { UpstreamError, type Upstream } from '../upstream';

export interface PublicIpInfo {
  public_ip?: string;
  region?: string;
  country?: string;
  city?: string;
  location?: string;
  organization?: string;
  timezone?: string;
}

/** Gluetun renamed /v1/openvpn/* to /v1/vpn/* (and /v1/portforward) in newer releases; try both. */
async function firstOk<T>(up: Upstream, inst: Instance, paths: string[]): Promise<{ path: string; data: T }> {
  let lastErr: unknown;
  for (const p of paths) {
    try {
      return { path: p, data: await up.json<T>(inst, p, { timeoutMs: 8000 }) };
    } catch (err) {
      lastErr = err;
      if (err instanceof UpstreamError && err.status === 404) continue;
      throw err;
    }
  }
  throw lastErr;
}

const STATUS_PATHS = ['/v1/vpn/status', '/v1/openvpn/status'];
const PORT_PATHS = ['/v1/portforward', '/v1/openvpn/portforwarded'];

export async function getVpnState(up: Upstream, inst: Instance): Promise<{ state: VpnState; path: string }> {
  const { path, data } = await firstOk<{ status?: string }>(up, inst, STATUS_PATHS);
  const s = (data?.status ?? '').toLowerCase();
  return { state: s === 'running' ? 'running' : s === 'stopped' ? 'stopped' : 'unknown', path };
}

export async function getPublicIp(up: Upstream, inst: Instance): Promise<PublicIpInfo> {
  return up.json<PublicIpInfo>(inst, '/v1/publicip/ip', { timeoutMs: 8000 });
}

export async function getForwardedPort(up: Upstream, inst: Instance): Promise<number | null> {
  try {
    const { data } = await firstOk<{ port?: number; ports?: number[] }>(up, inst, PORT_PATHS);
    const port = data?.port ?? data?.ports?.[0] ?? 0;
    return port > 0 ? port : null;
  } catch {
    return null;
  }
}

/**
 * Reconnect = stop and start the VPN *process* through the control server.
 * The container is not restarted or recreated, so its ID stays the same and
 * qBittorrent (network_mode: service:gluetun) stays attached.
 */
export async function reconnectVpn(up: Upstream, inst: Instance): Promise<void> {
  const { path } = await getVpnState(up, inst);
  const put = (status: string) =>
    up.text(inst, path, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
      timeoutMs: 20_000,
    });
  await put('stopped');
  await new Promise((r) => setTimeout(r, 1500));
  await put('running');
}
