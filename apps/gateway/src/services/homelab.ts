import type { CloudflareRoute, CloudflareSummary, ImmichSummary, TdarrSummary } from '@controlarr/shared';
import type { Instance } from '../store';
import type { Upstream } from '../upstream';

// ---------------------------------------------------------------- Tdarr (v2 API)

interface TdarrStats {
  totalFileCount?: number;
  totalTranscodeCount?: number;
  totalHealthCheckCount?: number;
  sizeDiff?: number; // GB saved
  table1Count?: number; // transcode queue
  table3Count?: number; // transcode errors
  table4Count?: number; // health check queue
  table6Count?: number; // health check errors
}

interface TdarrNode {
  _id?: string;
  nodeName?: string;
  nodePaused?: boolean;
  workerLimits?: { transcodecpu?: number; transcodegpu?: number; healthcheckcpu?: number; healthcheckgpu?: number };
  workers?: Record<string, unknown>;
}

export async function tdarrSummary(up: Upstream, inst: Instance): Promise<TdarrSummary> {
  const base: TdarrSummary = { instanceId: inst.id, name: inst.name, reachable: false, nodes: [] };
  try {
    const json = { 'Content-Type': 'application/json' };
    const [status, stats, nodes] = await Promise.all([
      up.json<{ version?: string }>(inst, '/api/v2/status'),
      up
        .json<TdarrStats>(inst, '/api/v2/cruddb', {
          method: 'POST',
          headers: json,
          body: JSON.stringify({ data: { collection: 'StatisticsJSONDB', mode: 'getById', docID: 'statistics' } }),
        })
        .catch(() => ({}) as TdarrStats),
      up.json<Record<string, TdarrNode>>(inst, '/api/v2/get-nodes').catch(() => ({}) as Record<string, TdarrNode>),
    ]);
    return {
      ...base,
      reachable: true,
      version: status.version,
      files: stats.totalFileCount,
      transcodes: stats.totalTranscodeCount,
      healthChecks: stats.totalHealthCheckCount,
      savedBytes: stats.sizeDiff !== undefined ? Math.round(stats.sizeDiff * 1024 ** 3) : undefined,
      queued: (stats.table1Count ?? 0) + (stats.table4Count ?? 0),
      errored: (stats.table3Count ?? 0) + (stats.table6Count ?? 0),
      nodes: Object.entries(nodes).map(([id, n]) => ({
        id: n._id ?? id,
        name: n.nodeName ?? id,
        paused: Boolean(n.nodePaused),
        transcodeWorkers: (n.workerLimits?.transcodecpu ?? 0) + (n.workerLimits?.transcodegpu ?? 0),
        healthWorkers: (n.workerLimits?.healthcheckcpu ?? 0) + (n.workerLimits?.healthcheckgpu ?? 0),
        active: Object.keys(n.workers ?? {}).length,
      })),
    };
  } catch (err) {
    return { ...base, error: (err as Error).message };
  }
}

// ---------------------------------------------------------------- Immich

interface ImmichJob {
  jobCounts?: { active?: number; waiting?: number; failed?: number; delayed?: number; paused?: number };
  queueStatus?: { isActive?: boolean; isPaused?: boolean };
}

export async function immichSummary(up: Upstream, inst: Instance): Promise<ImmichSummary> {
  const base: ImmichSummary = { instanceId: inst.id, name: inst.name, reachable: false, jobs: [] };
  try {
    const [v, stats, jobs] = await Promise.all([
      up.json<{ major: number; minor: number; patch: number }>(inst, '/api/server/version'),
      up.json<{ photos?: number; videos?: number; usage?: number }>(inst, '/api/server/statistics').catch(() => ({}) as { photos?: number }),
      up.json<Record<string, ImmichJob>>(inst, '/api/jobs').catch(() => ({}) as Record<string, ImmichJob>),
    ]);
    return {
      ...base,
      reachable: true,
      version: `${v.major}.${v.minor}.${v.patch}`,
      photos: stats.photos,
      videos: (stats as { videos?: number }).videos,
      usageBytes: (stats as { usage?: number }).usage,
      jobs: Object.entries(jobs).map(([name, j]) => ({
        name,
        active: j.jobCounts?.active ?? 0,
        waiting: (j.jobCounts?.waiting ?? 0) + (j.jobCounts?.delayed ?? 0),
        failed: j.jobCounts?.failed ?? 0,
        paused: Boolean(j.queueStatus?.isPaused),
      })),
    };
  } catch (err) {
    return { ...base, error: (err as Error).message };
  }
}

// ---------------------------------------------------------------- Cloudflare (read-only)

interface CfEnvelope<T> {
  success: boolean;
  result: T;
  errors?: Array<{ message: string }>;
}

const SENSITIVE_HOST = /(proxmox|pve|portainer|admin|dashy|homepage|router|unifi|truenas|nas|ssh|terminal|vault|grafana|controlarr)/i;
// Admin ports only (Proxmox, Portainer, SSH). Normal web apps on :3000/:4000 are not flagged.
const SENSITIVE_SERVICE = /:(8006|9443|9000|8443|22)\b|^ssh:|^rdp:/i;

function covered(hostname: string, domains: string[]): boolean {
  return domains.some((d) => {
    const dom = d.replace(/\/.*$/, '').toLowerCase();
    if (dom.startsWith('*.')) return hostname.toLowerCase().endsWith(dom.slice(1));
    return dom === hostname.toLowerCase();
  });
}

export async function cloudflareSummary(up: Upstream, inst: Instance): Promise<CloudflareSummary> {
  const base: CloudflareSummary = { instanceId: inst.id, name: inst.name, reachable: false, tunnels: [], routes: [] };
  const acc = inst.options?.accountId;
  if (!acc) return { ...base, error: 'Set the Cloudflare account ID in Settings' };
  try {
    const [tunnels, apps] = await Promise.all([
      up.json<CfEnvelope<Array<{ id: string; name: string; status: string; connections?: unknown[] }>>>(inst, `/accounts/${acc}/cfd_tunnel?is_deleted=false&per_page=50`),
      up
        .json<CfEnvelope<Array<{ domain?: string; self_hosted_domains?: string[]; destinations?: Array<{ uri?: string }> }>>>(inst, `/accounts/${acc}/access/apps?per_page=100`)
        .catch(() => ({ success: false, result: [] }) as CfEnvelope<[]>),
    ]);
    const domains = (apps.result ?? []).flatMap((a) => [a.domain, ...(a.self_hosted_domains ?? []), ...(a.destinations ?? []).map((d) => d.uri)].filter(Boolean) as string[]);
    const routes: CloudflareRoute[] = [];
    await Promise.all(
      (tunnels.result ?? []).map(async (t) => {
        const cfg = await up
          .json<CfEnvelope<{ config?: { ingress?: Array<{ hostname?: string; service: string }> } }>>(inst, `/accounts/${acc}/cfd_tunnel/${t.id}/configurations`)
          .catch(() => undefined);
        for (const r of cfg?.result?.config?.ingress ?? []) {
          if (!r.hostname) continue; // catch-all rule (http_status:404)
          routes.push({
            hostname: r.hostname,
            service: r.service,
            tunnel: t.name,
            protected: covered(r.hostname, domains),
            sensitive: SENSITIVE_HOST.test(r.hostname) || SENSITIVE_SERVICE.test(r.service),
          });
        }
      }),
    );
    return {
      ...base,
      reachable: true,
      tunnels: (tunnels.result ?? []).map((t) => ({ id: t.id, name: t.name, status: t.status, connections: t.connections?.length ?? 0 })),
      routes: routes.sort((a, b) => Number(b.sensitive && !b.protected) - Number(a.sensitive && !a.protected) || a.hostname.localeCompare(b.hostname)),
    };
  } catch (err) {
    return { ...base, error: (err as Error).message };
  }
}
