import os from 'node:os';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { NetworkAllowlist, isIpLiteral } from './net';

export interface GuardOptions {
  allowedNetworks: string[];
  allowedHosts: string[];
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * The route the router matched, such as `/api/instances/:id`. Every access decision uses this
 * and never the raw URL: the router decodes `%61pi` to `api` and accepts absolute request
 * targets, so a check on the raw text can be walked around.
 */
export function routeOf(req: FastifyRequest): string {
  return req.routeOptions?.url ?? '';
}

/** True for every API route, and for a request that matched no route at all (fail closed). */
export function isApiRoute(route: string): boolean {
  return route === '' || route === '/api' || route.startsWith('/api/');
}

/** Webhooks from Sonarr, Radarr and the others carry their own secret token in the URL. */
export function isHookRoute(route: string): boolean {
  return route.startsWith('/api/hooks/');
}

export function hostnameOf(hostHeader: string | undefined): string {
  if (!hostHeader) return '';
  const h = hostHeader.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  return h.split(':')[0];
}

/**
 * Checks that run before the login and before anything else:
 *  1. Network allowlist on the TCP peer address.
 *  2. Host header check — blocks DNS-rebinding (attacker domain → LAN IP).
 *  3. Write requests need `X-ControlARR: 1` and a same-origin `Origin` — blocks CSRF
 *     from other websites open in the same browser (no CORS is ever granted).
 */
export function registerGuards(app: FastifyInstance, opts: GuardOptions) {
  // Loopback is always allowed: the container healthcheck calls itself on 127.0.0.1.
  const nets = new NetworkAllowlist([...opts.allowedNetworks, '127.0.0.0/8', '::1/128']);
  const hosts = new Set(['localhost', os.hostname().toLowerCase(), ...opts.allowedHosts]);

  const hostAllowed = (host: string) => isIpLiteral(host) || hosts.has(host) || host.endsWith('.localhost');

  app.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
    // Liveness probe for deploy scripts on the Docker host (they arrive from the bridge
    // network). It only returns ok + version, so it skips the network and Host checks.
    const route = routeOf(req);
    if ((req.method === 'GET' || req.method === 'HEAD') && route === '/api/health') return;
    const peer = req.socket.remoteAddress;
    if (!nets.allows(peer)) {
      req.log.warn({ peer }, 'blocked: address not in allowed networks');
      return reply.code(403).send({ error: 'Forbidden: your network is not allowed' });
    }

    const host = hostnameOf(req.headers.host);
    if (!hostAllowed(host)) {
      req.log.warn({ host }, 'blocked: unexpected Host header');
      return reply.code(421).send({ error: 'Unknown host name. Add it to CONTROLARR_ALLOWED_HOSTS.' });
    }

    // Webhooks come from Sonarr/Radarr/… on the LAN; the secret token in the URL authenticates them.
    if (isApiRoute(route) && !isHookRoute(route) && !SAFE_METHODS.has(req.method)) {
      if (req.headers['x-controlarr'] !== '1') return reply.code(403).send({ error: 'Missing X-ControlARR header' });
      const origin = req.headers.origin;
      if (origin) {
        let originHost = '';
        try {
          originHost = new URL(origin).host.toLowerCase();
        } catch {
          /* invalid */
        }
        if (originHost !== (req.headers.host ?? '').toLowerCase())
          return reply.code(403).send({ error: 'Cross-origin request blocked' });
      }
    }
  });

  // Defence in depth: never allow framing or MIME sniffing.
  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Frame-Options', 'DENY');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
  });
}
