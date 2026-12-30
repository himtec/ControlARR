import type { PortainerContainer, PortainerEndpoint, PortainerStack, PortainerSummary } from '@controlarr/shared';
import type { Instance } from '../../store';
import { UpstreamError, type Upstream } from '../../upstream';
import { base, failure, num, str } from './util';

/** Containers ControlARR never starts, stops or restarts. Empty until you add names in the Portainer view. */
export const DEFAULT_PROTECTED: string[] = [];

interface RawEndpoint {
  Id?: number;
  Name?: string;
  /** 1 Docker, 2 Agent, 3 Azure ACI, 4 Edge agent, 5 Kubernetes, 6 Kubernetes agent, 7 Edge Kubernetes. */
  Type?: number;
  /** 1 up, 2 down. */
  Status?: number;
  Snapshots?: Array<{ RunningContainerCount?: number; StoppedContainerCount?: number }>;
}

interface RawContainer {
  Id?: string;
  Names?: string[];
  Image?: string;
  State?: string;
  Status?: string;
  Created?: number;
  Labels?: Record<string, string>;
  // Env is not part of the list API; Labels are read for the compose project/service only and never passed on.
}

interface RawStack {
  Id?: number;
  Name?: string;
  Type?: number;
  EndpointId?: number;
  Status?: number;
  UpdateDate?: number;
  CreationDate?: number;
  // Env (stack variables) is intentionally never read.
}

const DOCKER_TYPES = new Set([1, 2, 4]);

export const containerName = (c: RawContainer) => (c.Names?.[0] ?? c.Id?.slice(0, 12) ?? '?').replace(/^\//, '');

export function isProtected(names: string[], name: string, composeService?: string): boolean {
  const n = name.toLowerCase();
  const s = composeService?.toLowerCase();
  return names.some((p) => {
    const q = p.trim().toLowerCase();
    return q && (q === n || q === s);
  });
}

export function normaliseContainers(raw: unknown, protectedNames: string[]): PortainerContainer[] {
  const list = (Array.isArray(raw) ? raw : []) as RawContainer[];
  return list
    .filter((c) => c.Id)
    .map((c) => {
      const name = containerName(c);
      const status = c.Status ?? '';
      const health = /\(healthy\)/.test(status) ? 'healthy' : /\(unhealthy\)/.test(status) ? 'unhealthy' : /health: starting/.test(status) ? 'starting' : undefined;
      return {
        id: c.Id!,
        name,
        image: c.Image ?? '',
        state: c.State ?? 'unknown',
        status,
        health,
        stack: str(c.Labels?.['com.docker.compose.project']) ?? str(c.Labels?.['com.docker.stack.namespace']),
        created: num(c.Created),
        protected: isProtected(protectedNames, name, c.Labels?.['com.docker.compose.service']),
      } satisfies PortainerContainer;
    })
    // Grouped by Compose project; standalone containers last.
    .sort((a, b) => Number(!a.stack) - Number(!b.stack) || (a.stack ?? '').localeCompare(b.stack ?? '') || a.name.localeCompare(b.name));
}

export function normaliseStacks(raw: unknown): PortainerStack[] {
  const list = (Array.isArray(raw) ? raw : []) as RawStack[];
  const TYPE: Record<number, PortainerStack['type']> = { 1: 'swarm', 2: 'compose', 3: 'kubernetes' };
  return list
    .filter((s) => typeof s.Id === 'number')
    .map((s) => ({ id: s.Id!, name: s.Name ?? `Stack ${s.Id}`, endpointId: s.EndpointId ?? 0, active: s.Status === 1, type: TYPE[s.Type ?? 0] ?? 'unknown', updatedAt: num(s.UpdateDate) || num(s.CreationDate) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function portainerVersion(up: Upstream, inst: Instance): Promise<string | undefined> {
  // /api/system/status (2.x newer) with /api/status as the older fallback.
  const s = await up.json<{ Version?: string }>(inst, '/api/system/status', { timeoutMs: 8000 }).catch(async (err) => {
    if (err instanceof UpstreamError && err.status === 404) return up.json<{ Version?: string }>(inst, '/api/status', { timeoutMs: 8000 });
    throw err;
  });
  return str(s?.Version);
}

export async function portainerSummary(up: Upstream, inst: Instance, protectedNames: string[]): Promise<PortainerSummary> {
  const b = { ...base(inst), endpoints: [], stacks: [], protectedNames };
  try {
    const [version, eps, stacks] = await Promise.all([
      portainerVersion(up, inst).catch(() => undefined),
      up.json<RawEndpoint[]>(inst, '/api/endpoints'),
      up.json<unknown>(inst, '/api/stacks').catch(() => []),
    ]);
    const endpoints: PortainerEndpoint[] = await Promise.all(
      (Array.isArray(eps) ? eps : []).map(async (e) => {
        const ep: PortainerEndpoint = {
          id: e.Id ?? 0,
          name: e.Name ?? `Environment ${e.Id}`,
          up: e.Status === 1,
          docker: DOCKER_TYPES.has(e.Type ?? 0),
          running: num(e.Snapshots?.[0]?.RunningContainerCount),
          stopped: num(e.Snapshots?.[0]?.StoppedContainerCount),
          containers: [],
        };
        if (!ep.docker) return { ...ep, error: 'Kubernetes environments are not supported' };
        if (!ep.up) return { ...ep, error: 'Environment is down' };
        try {
          const raw = await up.json<unknown>(inst, `/api/endpoints/${ep.id}/docker/containers/json?all=1`);
          const containers = normaliseContainers(raw, protectedNames);
          return { ...ep, containers, running: containers.filter((c) => c.state === 'running').length, stopped: containers.filter((c) => c.state !== 'running').length };
        } catch (err) {
          return { ...ep, error: failure(err).error };
        }
      }),
    );
    return { ...b, reachable: true, version, endpoints, stacks: normaliseStacks(stacks) };
  } catch (err) {
    const f = failure(err);
    if (/Unauthorised|Forbidden/.test(f.error)) f.hint = 'Create an access token in Portainer (My account → Access tokens).';
    return { ...b, ...f };
  }
}

/** Look up a container's current name (for the protected check), then run the action. */
export async function portainerAction(up: Upstream, inst: Instance, endpointId: number, containerId: string, action: 'start' | 'stop' | 'restart', protectedNames: string[]): Promise<{ name: string }> {
  const raw = await up.json<unknown>(inst, `/api/endpoints/${endpointId}/docker/containers/json?all=1`);
  const c = normaliseContainers(raw, protectedNames).find((x) => x.id === containerId);
  if (!c) throw new UpstreamError('Container not found', 404, 'It may have been removed or recreated. Refresh the list.');
  if (c.protected) throw new UpstreamError(`${c.name} is protected`, 403, 'Remove it from the protected list first if you really want ControlARR to touch it.');
  const res = await up.request(inst, `/api/endpoints/${endpointId}/docker/containers/${encodeURIComponent(containerId)}/${action}`, { method: 'POST', timeoutMs: 60_000 });
  // Docker: 204 done, 304 already in that state.
  if (!res.ok && res.status !== 304) {
    const body = await res.text().catch(() => '');
    let msg = body;
    try {
      msg = (JSON.parse(body) as { message?: string }).message ?? body;
    } catch {
      /* keep text */
    }
    throw new UpstreamError(`Docker refused to ${action} ${c.name}${msg ? `: ${msg.slice(0, 160)}` : ''}`, res.status >= 400 ? res.status : 502);
  }
  await res.arrayBuffer().catch(() => undefined);
  return { name: c.name };
}
