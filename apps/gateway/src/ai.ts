/**
 * Advisor v2: optional AI mode (off by default). Sends an ANONYMISED inventory to the Claude API
 * with the user's own key and returns free-form ideas. The payload holds only service types,
 * versions, counts, rule ids/titles and goals: no IPs, hostnames, URLs, usernames, media titles,
 * file paths or keys. The exact payload can be previewed before anything is sent.
 */
import { INSTANCE_TYPES, type AiPayload, type AiRunResponse, type AiSettingsPublic, type Suggestion } from '@controlarr/shared';
import type { Store } from './store';
import { forecastDisks, type AdvisorContext } from './advisor';

export const AI_KEY = 'advisor.ai';
export const AI_SECRET = 'advisor.anthropicKey';
export const DEFAULT_MODEL = 'claude-sonnet-5-5';
export const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';

// ---------------------------------------------------------------- settings

export function aiSettings(store: Store): AiSettingsPublic {
  const s = store.kvGet<{ enabled?: boolean; model?: string }>(AI_KEY, {});
  return { enabled: Boolean(s.enabled), model: s.model || DEFAULT_MODEL, hasKey: store.hasSecret(AI_SECRET) };
}

export function updateAiSettings(store: Store, patch: { enabled?: boolean; model?: string; apiKey?: string | null }): AiSettingsPublic {
  const cur = aiSettings(store);
  if (patch.enabled !== undefined || patch.model !== undefined)
    store.kvSet(AI_KEY, { enabled: patch.enabled ?? cur.enabled, model: (patch.model ?? cur.model).trim() || DEFAULT_MODEL });
  if (patch.apiKey !== undefined) store.setSecret(AI_SECRET, patch.apiKey ? patch.apiKey.trim() : null);
  return aiSettings(store);
}

// ---------------------------------------------------------------- anonymiser

const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}(?::\d{1,5})?(?:\/\d{1,2})?\b/g;
const IPV6 = /\b[0-9a-f]{1,4}(?::{1,2}[0-9a-f]{0,4}){2,7}\b/gi;
const URL_RE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>)]+/gi;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const HOSTNAME = /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}\b/gi;
const UNIX_PATH = /(^|[\s(=:"'])(?:~|\.{1,2})?\/[^\s"'),;]+/g;
const WIN_PATH = /\b[a-z]:\\[^\s"'),;]+/gi;
const SECRETISH = /\b[A-Za-z0-9_-]{24,}\b/g;
const VERSION = /^v?\d+(?:\.\d+){0,4}(?:[-+][0-9A-Za-z.]{1,20})?$/;
/** Words that may be names in a homelab but identify nobody (software names, defaults). */
const GENERIC = new Set<string>([
  ...INSTANCE_TYPES,
  ...['admin', 'root', 'user', 'local', 'local-lvm', 'data', 'media', 'movies', 'music', 'tv', 'tv shows', 'shows', 'books', 'audiobooks', 'photos', 'default', 'backup', 'backups', 'storage', 'docker'],
  ...['autoheal', 'flaresolverr', 'unpackerr', 'recyclarr', 'cloudflared', 'watchtower', 'qbittorrent', 'controlarr', 'controlarr-agent', 'uptime-kuma', 'jellystat', 'tautulli', 'maintainerr'],
]);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Remove anything that could identify the homelab or its users from free text: IPs, URLs,
 * e-mail addresses, hostnames, file paths, long tokens, plus every known name (instances,
 * users, guests, containers, media titles, disk paths) passed in `sensitive`.
 */
export function scrub(text: string, sensitive: string[] = []): string {
  let out = text;
  // Longest first, so "mediabox-2" is removed before "mediabox". Generic words (app names,
  // "admin", "local"…) identify nobody and appear in rule titles, so they are kept.
  const names = [...new Set(sensitive.map((x) => x.trim()).filter((x) => x.length >= 3 && !GENERIC.has(x.toLowerCase())))];
  for (const s of names.sort((a, b) => b.length - a.length))
    out = out.replace(new RegExp(escapeRe(s), 'gi'), '[name]');
  return out
    .replace(URL_RE, '[url]')
    .replace(EMAIL, '[email]')
    .replace(IPV6, '[ip]')
    .replace(IPV4, '[ip]')
    .replace(WIN_PATH, '[path]')
    .replace(UNIX_PATH, '$1[path]')
    .replace(HOSTNAME, '[host]')
    .replace(SECRETISH, '[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

/** Every identifying string ControlARR knows about, used to scrub free text. */
export function sensitiveStrings(ctx: AdvisorContext): string[] {
  const out: string[] = [];
  for (const i of ctx.instances) {
    out.push(i.name);
    if (i.username) out.push(i.username);
    try {
      out.push(new URL(i.baseUrl).hostname);
    } catch {
      /* ignore */
    }
  }
  out.push(...ctx.mediaUsers);
  for (const m of ctx.media) {
    out.push(m.name);
    for (const s of m.sessions) out.push(s.user, s.title, s.subtitle ?? '', s.device);
    for (const r of m.recent) out.push(r.title, r.subtitle ?? '');
    for (const l of m.libraries) out.push(l.title);
  }
  for (const c of ctx.containers ?? []) out.push(c.name);
  for (const p of ctx.homelab?.proxmox ?? []) {
    out.push(p.name, ...p.nodes.map((n) => n.node), ...p.storage.map((s) => s.storage));
    for (const g of p.guests) out.push(g.name, ...g.ips, ...g.tags);
  }
  for (const cf of ctx.homelab?.cloudflare ?? []) {
    out.push(cf.name, ...cf.tunnels.map((t) => t.name));
    for (const r of cf.routes) out.push(r.hostname, r.service);
  }
  for (const h of ctx.overview?.health ?? []) {
    out.push(h.name);
    for (const d of h.disks) out.push(d.path, d.label ?? '');
  }
  for (const r of ctx.overview?.recent ?? []) out.push(r.title, r.subtitle);
  for (const u of ctx.overview?.upcoming ?? []) out.push(u.title, u.subtitle);
  for (const v of ctx.overview?.vpn ?? []) out.push(v.name, v.publicIp ?? '', v.city ?? '', v.region ?? '');
  for (const i of ctx.prowlarrIndexers ?? []) out.push(i.name);
  for (const s of Object.keys(ctx.history?.[ctx.history.length - 1]?.disks ?? {})) out.push(s.replace(/^pve:/, ''));
  return out.filter(Boolean);
}

const versionOk = (v?: string) => (v && VERSION.test(v.trim()) ? v.trim() : undefined);

/** The exact, anonymised payload AI mode sends. Pure. */
export function buildAiPayload(ctx: AdvisorContext, suggestions: Suggestion[]): AiPayload {
  const known = new Set<string>(INSTANCE_TYPES);
  const sens = sensitiveStrings(ctx);
  const versions = new Map<string, Set<string>>();
  const typeOf = new Map(ctx.instances.map((i) => [i.id, i.type]));
  const addVersion = (instanceId: string, v?: string) => {
    const t = typeOf.get(instanceId);
    const ok = versionOk(v);
    if (t && ok) (versions.get(t) ?? versions.set(t, new Set()).get(t)!).add(ok);
  };
  for (const h of ctx.overview?.health ?? []) addVersion(h.instanceId, h.version);
  for (const m of ctx.media) addVersion(m.instanceId, m.version);
  for (const p of ctx.homelab?.proxmox ?? []) addVersion(p.instanceId, p.version);
  for (const t of ctx.homelab?.tdarr ?? []) addVersion(t.instanceId, t.version);
  for (const i of ctx.homelab?.immich ?? []) addVersion(i.instanceId, i.version);

  const counts = new Map<string, number>();
  for (const i of ctx.instances) if (known.has(i.type)) counts.set(i.type, (counts.get(i.type) ?? 0) + 1);
  const services = [...counts].sort().map(([type, count]) => ({ type, count, versions: [...(versions.get(type) ?? [])].slice(0, 3) }));

  const pve = ctx.homelab?.proxmox ?? [];
  const nodes = pve.flatMap((p) => p.nodes);
  const guests = pve.flatMap((p) => p.guests);
  const routes = (ctx.homelab?.cloudflare ?? []).flatMap((c) => c.routes);
  const diskUse = (ctx.overview?.health ?? []).flatMap((h) => h.disks).filter((d) => d.totalSpace > 0).map((d) => d.freeSpace / d.totalSpace);
  const soon = forecastDisks(ctx.history ?? []).map((f) => f.daysToFull).filter((d): d is number => d !== null);
  const n: Record<string, number> = {
    mediaUsers: ctx.mediaUsers.length,
    mediaLibraries: ctx.media.reduce((a, m) => a + m.libraries.length, 0),
    transcodes30d: ctx.transcodes30d,
    stalledTorrents: ctx.stalledNow ?? ctx.stalledNoSeeds,
    stalledNoSeeds: ctx.stalledNoSeeds,
    failedImports: ctx.failedImportsNow ?? 0,
    queueWarnings: ctx.queueMessages.length,
    containers: ctx.containers?.length ?? 0,
    containersUnhealthy: (ctx.containers ?? []).filter((c) => c.health === 'unhealthy' || c.state !== 'running').length,
    indexers: ctx.prowlarrIndexers?.length ?? 0,
    privateIndexers: (ctx.prowlarrIndexers ?? []).filter((i) => i.privacy === 'private').length,
    qualityProfilesWithoutCustomFormats: ctx.customFormats.filter((c) => c.count === 0).length,
    proxmoxGuests: guests.length,
    guestsWithoutBackup: guests.filter((g) => !g.lastBackup).length,
    hostReboots30d: Math.max(0, ...nodes.map((x) => x.bootsLast30d ?? 0)),
    publicRoutes: routes.length,
    publicAdminRoutesWithoutAccess: routes.filter((r) => r.sensitive && !r.protected).length,
    vpnDrops7d: (ctx.events ?? []).filter((e) => e.kind === 'vpn_down' && e.ts > ctx.now - 7 * 86_400_000).length,
    telegramAlerts: ctx.telegramOn ? 1 : 0,
    usageHistoryDays: ctx.history?.length ?? 0,
  };
  if (diskUse.length) n.lowestDiskFreePercent = Math.round(Math.min(...diskUse) * 100);
  if (soon.length) n.soonestDiskFullDays = Math.min(...soon);
  if (ctx.overview?.vpn.length) n.vpnForwardedPort = ctx.overview.vpn.some((v) => v.forwardedPort) ? 1 : 0;

  const maxmem = Math.max(0, ...nodes.map((x) => x.maxmem));
  const cpu = nodes.map((x) => x.cpuModel).find(Boolean);
  return {
    goals: [...ctx.settings.goals],
    services,
    counts: n,
    host: {
      cpu: cpu ? scrub(cpu, sens) : undefined,
      memoryGb: maxmem ? (maxmem > 1e6 ? Math.round(maxmem / 1024 ** 3) : maxmem) : undefined,
      proxmoxNodes: nodes.length || undefined,
    },
    suggestions: suggestions.slice(0, 25).map((s) => ({ id: s.id.replace(/[^a-z0-9-]/gi, '').slice(0, 40), type: s.type, impact: s.impact, title: scrub(s.title, sens), status: s.status })),
  };
}

// ---------------------------------------------------------------- Claude API call

const SYSTEM = [
  'You are an experienced homelab advisor. The user self-hosts a media stack (for example Sonarr, Radarr, Lidarr, Prowlarr, qBittorrent behind a Gluetun VPN, Plex/Jellyfin) on Proxmox.',
  'You get an anonymised JSON inventory: service types and versions, counts, the user goals, and the suggestions a local rules engine already made.',
  'Give 5 to 8 prioritised, concrete ideas that build on what they already run and match their goals. Do not repeat the existing suggestions word for word; you may expand on them or explain trade-offs.',
  'Write plain text only: one short paragraph per idea, starting with its number. No markdown headings, tables or bold. Do not ask questions.',
].join(' ');

/** Models known to accept output_config.effort and server-side fallbacks. */
const EFFORT_MODELS = /^claude-(?:opus-4-[5-9]|opus-[5-9]|sonnet-4-6|sonnet-[5-9]|haiku-[5-9]|fable|mythos)/;
const FALLBACK_MODELS = /^claude-(?:sonnet-5-5|opus-5-5|opus-5|fable-5-[12])$/;

export interface AiRunOptions {
  apiKey: string;
  model: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

/** Build the exact HTTP request body (exported for tests). */
export function aiRequestBody(payload: AiPayload, model: string) {
  return {
    model,
    max_tokens: 2048,
    system: SYSTEM,
    messages: [{ role: 'user', content: `Here is my homelab inventory (anonymised):\n\n${JSON.stringify(payload, null, 2)}\n\nWhat should I do next?` }],
    // Short advice: keep thinking light so the answer fits in max_tokens.
    ...(EFFORT_MODELS.test(model) ? { output_config: { effort: 'low' } } : {}),
    // On a policy decline, let the API retry on a fallback model in the same call.
    ...(FALLBACK_MODELS.test(model) ? { fallbacks: 'default' } : {}),
  };
}

const httpError = (msg: string, statusCode = 502) => Object.assign(new Error(msg), { statusCode });

export async function runAi(payload: AiPayload, opts: AiRunOptions): Promise<AiRunResponse> {
  const f = opts.fetchImpl ?? fetch;
  const headers: Record<string, string> = { 'x-api-key': opts.apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' };
  if (FALLBACK_MODELS.test(opts.model)) headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
  let res: Response;
  try {
    res = await f(ANTHROPIC_URL, { method: 'POST', headers, body: JSON.stringify(aiRequestBody(payload, opts.model)), signal: AbortSignal.timeout(opts.timeoutMs ?? 90_000) });
  } catch (err) {
    throw httpError(`Could not reach the Claude API (${(err as Error).message}). Does the gateway have internet access?`);
  }
  const data = (await res.json().catch(() => ({}))) as {
    model?: string;
    stop_reason?: string;
    content?: Array<{ type: string; text?: string }>;
    error?: { type?: string; message?: string };
  };
  if (!res.ok) {
    if (res.status === 401) throw httpError('The Claude API rejected the API key. Check it and save it again.', 400);
    if (res.status === 429) throw httpError('The Claude API is rate limiting this key. Try again in a minute.', 429);
    throw httpError(`Claude API error ${res.status}: ${data.error?.message ?? 'unknown error'}`);
  }
  if (data.stop_reason === 'refusal') throw httpError('Claude declined to answer this request.');
  const text = (data.content ?? [])
    .filter((b) => b.type === 'text' && b.text)
    .map((b) => b.text!.trim())
    .join('\n\n')
    .trim();
  if (!text) throw httpError('The Claude API returned no text.');
  return { model: data.model ?? opts.model, text, truncated: data.stop_reason === 'max_tokens' };
}
