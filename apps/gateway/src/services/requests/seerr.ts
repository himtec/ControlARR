/**
 * Overseerr / Jellyseerr (same API: /api/v1, X-Api-Key).
 * Field names are from Overseerr 1.33 / Jellyseerr 2.x; everything is read defensively.
 */
import type {
  AppEvent,
  DiscoverKind,
  MediaAvailability,
  RequestState,
  SeerrCounts,
  SeerrDiscoverPage,
  SeerrFilter,
  SeerrMediaItem,
  SeerrMediaType,
  SeerrRequest,
  SeerrRequestPage,
} from '@controlarr/shared';
import type { Instance } from '../../store';
import { UpstreamError, type Upstream } from '../../upstream';

export const SEERR_API = '/api/v1';
export const TMDB_IMG = 'https://image.tmdb.org/t/p/w300';

// ---------------------------------------------------------------- raw shapes

export interface RawSeerrMedia {
  id?: number;
  tmdbId?: number;
  tvdbId?: number;
  mediaType?: string;
  status?: number;
  status4k?: number;
  requests?: Array<{ status?: number }>;
}

export interface RawSeerrRequest {
  id: number;
  status?: number;
  type?: string;
  is4k?: boolean;
  createdAt?: string;
  media?: RawSeerrMedia;
  requestedBy?: { displayName?: string; username?: string; plexUsername?: string; jellyfinUsername?: string; email?: string };
  modifiedBy?: { displayName?: string; username?: string } | null;
  seasons?: Array<{ seasonNumber?: number }>;
}

export interface RawSeerrDetails {
  id?: number;
  title?: string;
  name?: string;
  originalTitle?: string;
  releaseDate?: string;
  firstAirDate?: string;
  posterPath?: string | null;
  overview?: string;
}

export interface RawSeerrResult extends RawSeerrDetails {
  mediaType?: string;
  voteAverage?: number;
  mediaInfo?: RawSeerrMedia;
}

// ---------------------------------------------------------------- normalisers

/** MediaRequestStatus: 1 pending, 2 approved, 3 declined, 4 failed, 5 completed (newer versions). */
export function requestState(n?: number): RequestState {
  return ({ 1: 'pending', 2: 'approved', 3: 'declined', 4: 'failed', 5: 'completed' } as Record<number, RequestState>)[n ?? 0] ?? 'unknown';
}

/** MediaStatus: 1 unknown, 2 pending, 3 processing, 4 partially available, 5 available, 6 deleted (Jellyseerr; "blacklisted" in some forks). */
export function mediaAvailability(n?: number): MediaAvailability {
  return ({ 1: 'unknown', 2: 'pending', 3: 'processing', 4: 'partial', 5: 'available', 6: 'deleted' } as Record<number, MediaAvailability>)[n ?? 0] ?? 'unknown';
}

export const posterUrl = (p?: string | null) => (p ? (/^https?:\/\//.test(p) ? p : `${TMDB_IMG}${p.startsWith('/') ? '' : '/'}${p}`) : undefined);

const yearOf = (d?: string) => (d && /^\d{4}/.test(d) ? Number(d.slice(0, 4)) : undefined);

export function userName(u?: RawSeerrRequest['requestedBy'] | null): string {
  return u?.displayName || u?.username || u?.plexUsername || u?.jellyfinUsername || u?.email || 'Unknown user';
}

export function normaliseRequest(instanceId: string, r: RawSeerrRequest, d?: RawSeerrDetails): SeerrRequest {
  const type: SeerrMediaType = (r.type ?? r.media?.mediaType) === 'tv' ? 'tv' : 'movie';
  const is4k = Boolean(r.is4k);
  const tmdbId = r.media?.tmdbId;
  return {
    instanceId,
    id: r.id,
    type,
    tmdbId,
    title: d?.title ?? d?.name ?? d?.originalTitle ?? (tmdbId ? `TMDB ${tmdbId}` : `Request ${r.id}`),
    year: yearOf(d?.releaseDate ?? d?.firstAirDate),
    poster: posterUrl(d?.posterPath),
    overview: d?.overview,
    status: requestState(r.status),
    media: mediaAvailability(is4k ? r.media?.status4k : r.media?.status),
    requestedBy: userName(r.requestedBy),
    createdAt: r.createdAt,
    seasons: type === 'tv' ? (r.seasons ?? []).map((s) => s.seasonNumber).filter((n): n is number => typeof n === 'number').sort((a, b) => a - b) : undefined,
    is4k,
    modifiedBy: r.modifiedBy ? userName(r.modifiedBy) : undefined,
  };
}

export function normaliseResult(r: RawSeerrResult, fallbackType?: SeerrMediaType): SeerrMediaItem | null {
  const t = r.mediaType ?? fallbackType;
  if (t !== 'movie' && t !== 'tv') return null; // people, collections
  if (typeof r.id !== 'number') return null;
  const availability = mediaAvailability(r.mediaInfo?.status);
  return {
    type: t,
    tmdbId: r.id,
    title: r.title ?? r.name ?? r.originalTitle ?? `TMDB ${r.id}`,
    year: yearOf(r.releaseDate ?? r.firstAirDate),
    poster: posterUrl(r.posterPath),
    overview: r.overview,
    availability,
    requested: availability === 'pending' || availability === 'processing' || (r.mediaInfo?.requests ?? []).some((q) => q.status === 1 || q.status === 2),
    voteAverage: r.voteAverage,
  };
}

// ---------------------------------------------------------------- calls

/** Small TTL cache for TMDB details (titles/posters rarely change). */
const DETAILS_TTL = 6 * 3600_000;
const details = new Map<string, { at: number; v: RawSeerrDetails }>();

async function getDetails(up: Upstream, inst: Instance, type: SeerrMediaType, tmdbId: number): Promise<RawSeerrDetails | undefined> {
  const key = `${inst.id}:${type}:${tmdbId}`;
  const hit = details.get(key);
  if (hit && Date.now() - hit.at < DETAILS_TTL) return hit.v;
  try {
    const v = await up.json<RawSeerrDetails>(inst, `${SEERR_API}/${type}/${tmdbId}`, { timeoutMs: 10_000 });
    if (details.size > 2000) details.clear();
    details.set(key, { at: Date.now(), v });
    return v;
  } catch {
    return undefined; // TMDB lookups fail when Overseerr has no internet; still show the request.
  }
}

export async function listRequests(up: Upstream, inst: Instance, filter: SeerrFilter, take: number, skip: number): Promise<SeerrRequestPage> {
  const raw = await up.json<{ pageInfo?: { pages?: number; page?: number; results?: number }; results?: RawSeerrRequest[] }>(
    inst,
    `${SEERR_API}/request?take=${take}&skip=${skip}&filter=${filter}&sort=added`,
  );
  const list = raw.results ?? [];
  // Resolve titles/posters, at most 6 lookups at a time.
  const out: SeerrRequest[] = new Array(list.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(6, list.length) }, async () => {
      while (next < list.length) {
        const i = next++;
        const r = list[i];
        const type: SeerrMediaType = (r.type ?? r.media?.mediaType) === 'tv' ? 'tv' : 'movie';
        const d = r.media?.tmdbId ? await getDetails(up, inst, type, r.media.tmdbId) : undefined;
        out[i] = normaliseRequest(inst.id, r, d);
      }
    }),
  );
  return { results: out, page: raw.pageInfo?.page ?? Math.floor(skip / take) + 1, pages: raw.pageInfo?.pages ?? 1, total: raw.pageInfo?.results ?? out.length };
}

export async function requestCounts(up: Upstream, inst: Instance): Promise<SeerrCounts> {
  const c = await up.json<Partial<SeerrCounts>>(inst, `${SEERR_API}/request/count`, { timeoutMs: 8000 });
  const n = (v: unknown) => (typeof v === 'number' ? v : 0);
  return { total: n(c.total), movie: n(c.movie), tv: n(c.tv), pending: n(c.pending), approved: n(c.approved), declined: n(c.declined), processing: n(c.processing), available: n(c.available) };
}

const DISCOVER_PATH: Record<Exclude<DiscoverKind, 'search'>, { path: string; type?: SeerrMediaType }> = {
  trending: { path: '/discover/trending' },
  movies: { path: '/discover/movies', type: 'movie' },
  tv: { path: '/discover/tv', type: 'tv' },
  upcoming: { path: '/discover/movies/upcoming', type: 'movie' },
  'upcoming-tv': { path: '/discover/tv/upcoming', type: 'tv' },
};

export async function discover(up: Upstream, inst: Instance, kind: DiscoverKind, page: number, query?: string): Promise<SeerrDiscoverPage> {
  let path: string;
  let type: SeerrMediaType | undefined;
  if (kind === 'search') {
    if (!query) return { results: [], page: 1, pages: 0 };
    // Overseerr rejects some reserved characters unless they are percent-encoded.
    path = `${SEERR_API}/search?query=${encodeURIComponent(query).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}&page=${page}`;
  } else {
    path = `${SEERR_API}${DISCOVER_PATH[kind].path}?page=${page}`;
    type = DISCOVER_PATH[kind].type;
  }
  const raw = await up.json<{ page?: number; totalPages?: number; results?: RawSeerrResult[] }>(inst, path, { timeoutMs: 20_000 });
  return {
    results: (raw.results ?? []).map((r) => normaliseResult(r, type)).filter((x): x is SeerrMediaItem => Boolean(x)),
    page: raw.page ?? page,
    pages: raw.totalPages ?? 1,
  };
}

/** Request a movie or TV show. Seasons: "all" or a list. */
export async function createRequest(up: Upstream, inst: Instance, body: { mediaType: SeerrMediaType; mediaId: number; seasons?: number[] | 'all'; is4k?: boolean }) {
  const payload: Record<string, unknown> = { mediaType: body.mediaType, mediaId: body.mediaId };
  if (body.mediaType === 'tv') payload.seasons = body.seasons ?? 'all';
  if (body.is4k) payload.is4k = true;
  return up.json<RawSeerrRequest>(inst, `${SEERR_API}/request`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
}

// ---------------------------------------------------------------- webhooks

/** Overseerr Notification enum bits. */
export const SEERR_NOTIFY = {
  MEDIA_PENDING: 2,
  MEDIA_APPROVED: 4,
  MEDIA_AVAILABLE: 8,
  MEDIA_FAILED: 16,
  TEST_NOTIFICATION: 32,
  MEDIA_DECLINED: 64,
  MEDIA_AUTO_APPROVED: 128,
} as const;

export const SEERR_TYPES = SEERR_NOTIFY.MEDIA_PENDING | SEERR_NOTIFY.MEDIA_APPROVED | SEERR_NOTIFY.MEDIA_AVAILABLE | SEERR_NOTIFY.MEDIA_FAILED | SEERR_NOTIFY.MEDIA_DECLINED | SEERR_NOTIFY.MEDIA_AUTO_APPROVED;

/** Our JSON template (Overseerr substitutes the {{…}} variables; "{{media}}" keys become objects). */
export const SEERR_TEMPLATE = JSON.stringify(
  {
    notification_type: '{{notification_type}}',
    event: '{{event}}',
    subject: '{{subject}}',
    message: '{{message}}',
    '{{media}}': { media_type: '{{media_type}}', tmdbId: '{{media_tmdbid}}', status: '{{media_status}}', status4k: '{{media_status4k}}' },
    '{{request}}': { request_id: '{{request_id}}', requestedBy_username: '{{requestedBy_username}}' },
    '{{extra}}': [],
  },
  null,
  2,
);

interface WebhookSettings {
  enabled?: boolean;
  types?: number;
  options?: { webhookUrl?: string; authHeader?: string; jsonPayload?: string };
}

/**
 * Point Overseerr's single Webhook agent at this gateway. Refuses to overwrite a webhook
 * that points somewhere else unless `force` is set (Overseerr only has one).
 */
export async function registerSeerrWebhook(up: Upstream, inst: Instance, url: string, force = false): Promise<{ created: boolean; replaced?: string }> {
  const path = `${SEERR_API}/settings/notifications/webhook`;
  const cur = await up.json<WebhookSettings>(inst, path).catch((e: unknown) => {
    if (e instanceof UpstreamError && e.status === 403) throw new UpstreamError('This API key cannot change notification settings', 403, 'Use the API key from Settings → General (admin).');
    throw e;
  });
  const existing = cur?.options?.webhookUrl ?? '';
  const ours = existing.includes('/api/hooks/seerr/');
  if (cur?.enabled && existing && !ours && !force)
    throw new UpstreamError('Overseerr already sends its webhook somewhere else', 409, `It points at ${existing}. Overseerr has only one webhook; confirm to replace it.`);
  const body = {
    enabled: true,
    types: SEERR_TYPES,
    options: { webhookUrl: url, authHeader: cur?.options?.authHeader ?? '', jsonPayload: Buffer.from(SEERR_TEMPLATE).toString('base64') },
  };
  await up.json(inst, path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { created: !ours, replaced: existing && !ours ? existing : undefined };
}

type Ev = Omit<AppEvent, 'id' | 'ts'>;

export interface SeerrHookPayload {
  notification_type?: string;
  event?: string;
  subject?: string;
  message?: string;
  media?: { media_type?: string; tmdbId?: string; status?: string } | null;
  request?: { request_id?: string; requestedBy_username?: string } | null;
}

/**
 * Turn an Overseerr/Jellyseerr webhook into an app event.
 * Requests have no event kind of their own yet, so pending/approved/declined are 'info'
 * (feed only) while available/failed reuse the import/failed kinds (Telegram rules apply).
 */
export function parseSeerrHook(inst: Instance | undefined, p: SeerrHookPayload): Ev | null {
  const app = inst?.name ?? 'Overseerr';
  const instanceId = inst?.id;
  const title = (p.subject ?? '').trim() || 'a title';
  const who = p.request?.requestedBy_username?.trim();
  const by = who ? ` by ${who}` : '';
  switch (p.notification_type) {
    case 'TEST_NOTIFICATION':
      return { kind: 'info', severity: 'info', title: `${app}: webhook test received`, detail: 'Push events from this app are working.', instanceId };
    case 'MEDIA_PENDING':
      return { kind: 'request', severity: 'warn', title: `Request waiting for approval: ${title}`, detail: `Requested${by} · open Requests to approve or decline.`, instanceId };
    case 'MEDIA_APPROVED':
    case 'MEDIA_AUTO_APPROVED':
      return { kind: 'request', severity: 'info', title: `Request ${p.notification_type === 'MEDIA_AUTO_APPROVED' ? 'auto-approved' : 'approved'}: ${title}`, detail: who ? `Requested by ${who}` : undefined, instanceId };
    case 'MEDIA_DECLINED':
      return { kind: 'request', severity: 'info', title: `Request declined: ${title}`, detail: who ? `Requested by ${who}` : undefined, instanceId };
    case 'MEDIA_AVAILABLE':
      return { kind: 'media_imported', severity: 'ok', title: `Now available: ${title}`, detail: [who && `Requested by ${who}`, app].filter(Boolean).join(' · '), instanceId };
    case 'MEDIA_FAILED':
      return { kind: 'media_failed', severity: 'err', title: `Request failed: ${title}`, detail: p.message?.trim() || `${app} could not send it to Sonarr/Radarr.`, instanceId };
    default:
      return null; // issues, comments, auto-requests
  }
}
