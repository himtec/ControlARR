import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export { APP_VERSION } from './version';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The built web app: next to the program in a release, in the web package when run from source. */
function defaultWebDir(): string {
  const packaged = path.join(here, 'web');
  return fs.existsSync(path.join(packaged, 'index.html')) ? packaged : path.join(here, '../../web/dist');
}

function list(v: string | undefined, fallback: string[]): string[] {
  if (!v) return fallback;
  return v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export interface AppConfig {
  port: number;
  host: string;
  dataDir: string;
  secret?: string;
  allowedNetworks: string[];
  allowedHosts: string[];
  webDir: string;
  seedDemo: boolean;
  pollFastMs: number;
  pollSlowMs: number;
  /**
   * 'off' turns the password login off no matter what is saved in Settings.
   * Unset: login is on unless it was turned off in Settings.
   */
  authOverride?: 'on' | 'off';
  /** Used once, on a server that has no password yet. */
  initialPassword?: string;
  initialPasswordFile?: string;
  /** Unix socket of the helper process on this machine, when there is one. */
  helperSocket: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const auth = env.CONTROLARR_AUTH?.trim().toLowerCase();
  return {
    port: Number(env.CONTROLARR_PORT ?? 8455),
    host: env.CONTROLARR_HOST ?? '0.0.0.0',
    dataDir: path.resolve(env.CONTROLARR_DATA ?? '/data'),
    secret: env.CONTROLARR_SECRET || undefined,
    // Default: the private IPv4/IPv6 ranges, the CGNAT range that mesh VPNs such as Tailscale
    // use, and loopback. Narrow it to your own network in the environment file.
    allowedNetworks: list(env.CONTROLARR_ALLOWED_NETWORKS, [
      '10.0.0.0/8',
      '172.16.0.0/12',
      '192.168.0.0/16',
      '100.64.0.0/10',
      '127.0.0.0/8',
      '::1/128',
      'fc00::/7',
    ]),
    allowedHosts: list(env.CONTROLARR_ALLOWED_HOSTS, []).map((h) => h.toLowerCase()),
    webDir: path.resolve(env.CONTROLARR_WEB_DIR ?? defaultWebDir()),
    seedDemo: env.CONTROLARR_SEED_DEMO === '1',
    pollFastMs: Number(env.CONTROLARR_POLL_FAST_MS ?? 3000),
    pollSlowMs: Number(env.CONTROLARR_POLL_SLOW_MS ?? 15000),
    authOverride: auth === 'off' || auth === 'on' ? auth : undefined,
    initialPassword: env.CONTROLARR_INITIAL_PASSWORD || undefined,
    initialPasswordFile: env.CONTROLARR_INITIAL_PASSWORD_FILE || undefined,
    helperSocket: env.CONTROLARR_HELPER_SOCKET ?? '/run/controlarr/helper.sock',
  };
}
