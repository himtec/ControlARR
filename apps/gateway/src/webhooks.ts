import { ARR_API, type AppEvent } from '@controlarr/shared';
import type { Instance } from './store';
import { UpstreamError, type Upstream } from './upstream';

type Ev = Omit<AppEvent, 'id' | 'ts'>;

interface ArrPayload {
  eventType?: string;
  instanceName?: string;
  applicationUrl?: string;
  isUpgrade?: boolean;
  series?: { title?: string; year?: number };
  episodes?: Array<{ seasonNumber?: number; episodeNumber?: number; title?: string }>;
  movie?: { title?: string; year?: number };
  remoteMovie?: { title?: string; year?: number };
  artist?: { name?: string; artistName?: string };
  albums?: Array<{ title?: string }>;
  release?: { quality?: string; releaseTitle?: string; size?: number; indexer?: string };
  episodeFile?: { quality?: string };
  movieFile?: { quality?: string };
  downloadClient?: string;
  level?: string;
  message?: string;
  type?: string;
  wikiUrl?: string;
  previousVersion?: string;
  newVersion?: string;
  downloadStatusMessages?: Array<{ title?: string; messages?: string[] }>;
}

const pad = (n?: number) => String(n ?? 0).padStart(2, '0');

function mediaTitle(p: ArrPayload): string {
  if (p.series?.title) {
    const eps = p.episodes ?? [];
    const code = eps.length === 1 ? ` S${pad(eps[0].seasonNumber)}E${pad(eps[0].episodeNumber)}` : eps.length > 1 ? ` (${eps.length} episodes)` : '';
    return `${p.series.title}${code}`;
  }
  const m = p.movie ?? p.remoteMovie;
  if (m?.title) return `${m.title}${m.year ? ` (${m.year})` : ''}`;
  const artist = p.artist?.name ?? p.artist?.artistName;
  if (artist) return `${artist}${p.albums?.[0]?.title ? ` — ${p.albums[0].title}` : ''}`;
  return p.release?.releaseTitle ?? 'Unknown';
}

/** Turn a Sonarr/Radarr/Lidarr/Prowlarr webhook payload into an app event (or nothing). */
export function parseWebhook(source: string, inst: Instance | undefined, p: ArrPayload): Ev | null {
  const app = inst?.name ?? p.instanceName ?? source;
  const instanceId = inst?.id;
  const quality = p.release?.quality ?? p.episodeFile?.quality ?? p.movieFile?.quality;
  switch (p.eventType) {
    case 'Test':
      return { kind: 'info', severity: 'info', title: `${app}: webhook test received`, detail: 'Push events from this app are working.', instanceId };
    case 'Grab':
      return {
        kind: 'media_grabbed',
        severity: 'info',
        title: `Grabbed: ${mediaTitle(p)}`,
        detail: [quality, p.release?.indexer, p.downloadClient && `→ ${p.downloadClient}`].filter(Boolean).join(' · ') || undefined,
        instanceId,
      };
    case 'Download':
    case 'AlbumDownload':
      return {
        kind: 'media_imported',
        severity: 'ok',
        title: `${p.isUpgrade ? 'Upgraded' : 'Imported'}: ${mediaTitle(p)}`,
        detail: [quality, app].filter(Boolean).join(' · '),
        instanceId,
      };
    case 'ManualInteractionRequired':
      return {
        kind: 'media_failed',
        severity: 'warn',
        title: `Manual import needed: ${mediaTitle(p)}`,
        detail: p.downloadStatusMessages?.flatMap((m) => m.messages ?? []).join(' · ') || `Open ${app} → Activity → Queue.`,
        instanceId,
      };
    case 'DownloadFailed':
      return { kind: 'media_failed', severity: 'err', title: `Download failed: ${mediaTitle(p)}`, detail: p.message, instanceId };
    case 'Health':
      return {
        kind: 'arr_health',
        severity: p.level === 'error' ? 'err' : 'warn',
        title: `${app}: ${p.type ?? 'health issue'}`,
        detail: p.message,
        instanceId,
      };
    case 'HealthRestored':
      return { kind: 'arr_health', severity: 'ok', title: `${app}: resolved`, detail: p.message, instanceId };
    case 'ApplicationUpdate':
      return {
        kind: 'app_update',
        severity: 'info',
        title: `${app} updated${p.newVersion ? ` to ${p.newVersion}` : ''}`,
        detail: p.previousVersion ? `from ${p.previousVersion}` : undefined,
        instanceId,
      };
    default:
      return null; // Rename, SeriesAdd, … are not interesting enough to notify.
  }
}

interface Field {
  name: string;
  value?: unknown;
}
interface NotificationDef {
  id?: number;
  name: string;
  implementation: string;
  configContract?: string;
  fields: Field[];
  [k: string]: unknown;
}

const ON_FLAGS = [
  'onGrab',
  'onDownload',
  'onUpgrade',
  'onReleaseImport',
  'onAlbumDownload',
  'onHealthIssue',
  'onHealthRestored',
  'onManualInteractionRequired',
  'onDownloadFailure',
  'onImportFailure',
  'onApplicationUpdate',
  'includeHealthWarnings',
];

export const WEBHOOK_NAME = 'ControlARR';

/**
 * Create or update a Webhook connection in a Servarr app that points at this gateway.
 * Uses the app's own schema so field names match its version.
 */
export async function registerWebhook(up: Upstream, inst: Instance, url: string): Promise<{ created: boolean }> {
  const api = ARR_API[inst.type];
  if (!api) throw new UpstreamError('Push events are only for Sonarr, Radarr, Lidarr and Prowlarr', 400);
  const schema = await up.json<NotificationDef[]>(inst, `${api}/notification/schema`);
  const tpl = schema.find((s) => s.implementation === 'Webhook');
  if (!tpl) throw new UpstreamError('This app version has no Webhook connection type', 400);
  const existing = (await up.json<NotificationDef[]>(inst, `${api}/notification`)).find(
    (n) => n.implementation === 'Webhook' && (n.name === WEBHOOK_NAME || n.fields.some((f) => f.name === 'url' && String(f.value).includes('/api/hooks/'))),
  );
  const def: NotificationDef = { ...tpl, ...(existing ?? {}), name: WEBHOOK_NAME, implementation: 'Webhook', configContract: tpl.configContract };
  for (const flag of ON_FLAGS) if (flag in tpl) def[flag] = true;
  def.fields = tpl.fields.map((f) => {
    if (f.name === 'url') return { ...f, value: url };
    if (f.name === 'method') return { ...f, value: 1 }; // POST
    const old = existing?.fields.find((x) => x.name === f.name);
    return old ? { ...f, value: old.value } : f;
  });
  const body = JSON.stringify(def);
  const headers = { 'Content-Type': 'application/json' };
  if (existing?.id) await up.json(inst, `${api}/notification/${existing.id}`, { method: 'PUT', headers, body, timeoutMs: 30_000 });
  else await up.json(inst, `${api}/notification`, { method: 'POST', headers, body, timeoutMs: 30_000 });
  return { created: !existing };
}
