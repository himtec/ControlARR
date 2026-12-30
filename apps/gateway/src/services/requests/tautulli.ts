/**
 * Tautulli (/api/v2?cmd=…; the apikey query parameter is added by Upstream).
 * Every response is wrapped as { response: { result: 'success' | 'error', message, data } }.
 * Numbers often arrive as strings; everything is read defensively.
 */
import type { MediaSession, TautulliActivity, TautulliHistoryItem, TautulliStat, TautulliStatRow, TautulliSummary } from '@controlarr/shared';
import type { Instance } from '../../store';
import { UpstreamError, type Upstream } from '../../upstream';

interface Envelope<T> {
  response?: { result?: string; message?: string | null; data?: T };
}

export async function tautulli<T>(up: Upstream, inst: Instance, cmd: string, params: Record<string, string | number> = {}, timeoutMs = 15_000): Promise<T> {
  const qs = new URLSearchParams({ cmd, ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v)])) });
  const env = await up.json<Envelope<T>>(inst, `/api/v2?${qs}`, { timeoutMs });
  const r = env?.response;
  if (!r) throw new UpstreamError('Unexpected response from Tautulli', 502, 'Check the URL (Tautulli runs on :8181 by default).');
  if (r.result !== 'success') {
    const msg = r.message ?? 'Tautulli returned an error';
    throw new UpstreamError(msg, /apikey/i.test(msg) ? 401 : 502, /apikey/i.test(msg) ? 'Copy the API key from Tautulli → Settings → Web Interface.' : undefined);
  }
  return r.data as T;
}

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : NaN;
  return Number.isFinite(n) ? n : undefined;
};
const pad = (n: unknown) => String(num(n) ?? 0).padStart(2, '0');

/** Tautulli proxies Plex artwork; we load it through the gateway passthrough (API key injected there). */
export const tautulliImage = (inst: Instance, thumb?: string) =>
  thumb ? `/api/i/${inst.id}/api/v2?cmd=pms_image_proxy&img=${encodeURIComponent(thumb)}&width=240&height=360&fallback=poster` : undefined;

export interface RawSession {
  session_key?: string;
  session_id?: string;
  user?: string;
  friendly_name?: string;
  title?: string;
  full_title?: string;
  grandparent_title?: string;
  parent_title?: string;
  parent_media_index?: string | number;
  media_index?: string | number;
  media_type?: string;
  year?: string | number;
  progress_percent?: string | number;
  state?: string;
  player?: string;
  platform?: string;
  product?: string;
  transcode_decision?: string;
  video_decision?: string;
  audio_decision?: string;
  subtitle_decision?: string;
  transcode_hw_requested?: string | number | boolean;
  stream_video_full_resolution?: string;
  video_full_resolution?: string;
  bandwidth?: string | number;
  thumb?: string;
  grandparent_thumb?: string;
  parent_thumb?: string;
}

export function decisionOf(d?: string): MediaSession['decision'] {
  const s = (d ?? '').toLowerCase();
  if (s === 'transcode') return 'transcode';
  if (s === 'copy' || s === 'direct stream') return 'copy';
  return 'direct';
}

function subtitleOf(s: { media_type?: string; grandparent_title?: string; parent_title?: string; parent_media_index?: unknown; media_index?: unknown; year?: unknown }) {
  if (s.media_type === 'episode') return `${s.grandparent_title ?? ''} · S${pad(s.parent_media_index)}E${pad(s.media_index)}`;
  if (s.media_type === 'track') return [s.grandparent_title, s.parent_title].filter(Boolean).join(' · ') || undefined;
  return num(s.year) ? String(num(s.year)) : undefined;
}

export function normaliseSession(inst: Instance, s: RawSession): MediaSession {
  const decision = decisionOf(s.transcode_decision);
  const reason =
    decision === 'transcode'
      ? [s.video_decision === 'transcode' && 'video', s.audio_decision === 'transcode' && 'audio', s.subtitle_decision === 'transcode' && 'subtitles'].filter(Boolean).join(' + ') +
        (s.transcode_hw_requested === true || s.transcode_hw_requested === 1 || s.transcode_hw_requested === '1' ? ' (HW)' : '')
      : undefined;
  const kind: MediaSession['kind'] = s.media_type === 'movie' ? 'movie' : s.media_type === 'episode' ? 'episode' : s.media_type === 'track' ? 'track' : 'other';
  return {
    instanceId: inst.id,
    server: 'plex', // Tautulli only monitors Plex
    serverName: inst.name,
    id: s.session_key ?? s.session_id ?? s.full_title ?? s.title ?? 'session',
    user: s.friendly_name || s.user || 'Unknown',
    title: s.title ?? s.full_title ?? 'Unknown',
    subtitle: subtitleOf(s),
    kind,
    progress: Math.min(1, Math.max(0, (num(s.progress_percent) ?? 0) / 100)),
    state: s.state === 'paused' ? 'paused' : s.state === 'buffering' ? 'buffering' : 'playing',
    device: s.player || s.platform || 'Unknown device',
    product: s.product,
    decision,
    transcodeReason: reason || undefined,
    bandwidthKbps: num(s.bandwidth),
    quality: s.stream_video_full_resolution || s.video_full_resolution || undefined,
    image: tautulliImage(inst, s.grandparent_thumb || s.parent_thumb || s.thumb),
    // terminate_session accepts session_id (preferred) or session_key.
    stopId: s.session_id || s.session_key,
  };
}

export interface RawActivity {
  stream_count?: string | number;
  stream_count_direct_play?: string | number;
  stream_count_direct_stream?: string | number;
  stream_count_transcode?: string | number;
  total_bandwidth?: string | number;
  lan_bandwidth?: string | number;
  wan_bandwidth?: string | number;
  sessions?: RawSession[];
}

export function normaliseActivity(inst: Instance, a: RawActivity): TautulliActivity {
  const sessions = (a.sessions ?? []).map((s) => normaliseSession(inst, s));
  return {
    streams: num(a.stream_count) ?? sessions.length,
    directPlay: num(a.stream_count_direct_play) ?? sessions.filter((s) => s.decision === 'direct').length,
    directStream: num(a.stream_count_direct_stream) ?? sessions.filter((s) => s.decision === 'copy').length,
    transcode: num(a.stream_count_transcode) ?? sessions.filter((s) => s.decision === 'transcode').length,
    bandwidth: num(a.total_bandwidth),
    lanBandwidth: num(a.lan_bandwidth),
    wanBandwidth: num(a.wan_bandwidth),
    sessions,
  };
}

export interface RawStat {
  stat_id?: string;
  stat_title?: string;
  rows?: Array<Record<string, unknown>>;
}

const STAT_META: Record<string, { title: string; unit: TautulliStat['unit'] }> = {
  top_movies: { title: 'Most watched movies', unit: 'plays' },
  popular_movies: { title: 'Most popular movies', unit: 'users' },
  top_tv: { title: 'Most watched TV', unit: 'plays' },
  popular_tv: { title: 'Most popular TV', unit: 'users' },
  top_music: { title: 'Most played music', unit: 'plays' },
  popular_music: { title: 'Most popular music', unit: 'users' },
  top_users: { title: 'Most active users', unit: 'plays' },
  top_platforms: { title: 'Most active platforms', unit: 'plays' },
  top_libraries: { title: 'Most active libraries', unit: 'plays' },
  most_concurrent: { title: 'Most concurrent streams', unit: 'streams' },
};

/** Tautulli home stats → a few readable lists. "last_watched" is skipped (history covers it). */
export function normaliseStats(inst: Instance, raw: RawStat[]): TautulliStat[] {
  const out: TautulliStat[] = [];
  for (const s of raw ?? []) {
    const id = s.stat_id ?? '';
    const meta = STAT_META[id];
    if (!meta) continue;
    const rows: TautulliStatRow[] = (s.rows ?? []).slice(0, 5).map((r) => {
      const str = (k: string) => (typeof r[k] === 'string' && r[k] ? (r[k] as string) : undefined);
      let title = str('title') ?? str('friendly_name') ?? str('user') ?? str('platform') ?? str('section_name') ?? '—';
      if (id === 'top_users') title = str('friendly_name') ?? str('user') ?? title;
      if (id === 'top_platforms') title = str('platform') ?? title;
      if (id === 'top_libraries') title = str('section_name') ?? title;
      const count = id === 'most_concurrent' ? num(r.count) : meta.unit === 'users' ? num(r.users_watched) : num(r.total_plays);
      const thumb = str('grandparent_thumb') ?? str('thumb');
      return {
        title,
        subtitle: id === 'most_concurrent' ? (num(r.started) ? new Date(num(r.started)! * 1000).toISOString().slice(0, 10) : undefined) : num(r.year) ? String(num(r.year)) : undefined,
        count,
        duration: num(r.total_duration),
        image: /movies|tv|music/.test(id) ? tautulliImage(inst, thumb) : undefined,
      };
    });
    if (rows.length) out.push({ id, title: s.stat_title ?? meta.title, unit: meta.unit, rows });
  }
  return out;
}

export interface RawHistoryRow {
  id?: number | string | null;
  row_id?: number | string;
  reference_id?: number | string;
  date?: number | string;
  started?: number | string;
  duration?: number | string;
  play_duration?: number | string;
  friendly_name?: string;
  user?: string;
  title?: string;
  full_title?: string;
  grandparent_title?: string;
  parent_title?: string;
  media_type?: string;
  parent_media_index?: number | string;
  media_index?: number | string;
  year?: number | string;
  player?: string;
  platform?: string;
  transcode_decision?: string;
  percent_complete?: number | string;
  watched_status?: number | string;
  thumb?: string;
  grandparent_thumb?: string;
}

export function normaliseHistoryRow(inst: Instance, h: RawHistoryRow, i: number): TautulliHistoryItem {
  const ts = num(h.date) ?? num(h.started) ?? 0;
  return {
    id: String(h.row_id ?? h.id ?? h.reference_id ?? `${ts}-${i}`),
    date: new Date(ts * 1000).toISOString(),
    user: h.friendly_name || h.user || 'Unknown',
    title: h.media_type === 'episode' || h.media_type === 'track' ? (h.title ?? h.full_title ?? 'Unknown') : (h.full_title ?? h.title ?? 'Unknown'),
    subtitle: subtitleOf(h),
    player: h.player || h.platform || undefined,
    decision: decisionOf(h.transcode_decision),
    duration: num(h.play_duration) ?? num(h.duration),
    percent: num(h.percent_complete),
    watched: num(h.watched_status) === 1,
    image: tautulliImage(inst, h.grandparent_thumb || h.thumb),
  };
}

export async function summary(up: Upstream, inst: Instance): Promise<TautulliSummary> {
  const base: TautulliSummary = { instanceId: inst.id, name: inst.name, reachable: false, stats: [] };
  try {
    const [activity, stats, server] = await Promise.all([
      tautulli<RawActivity>(up, inst, 'get_activity'),
      tautulli<RawStat[]>(up, inst, 'get_home_stats', { time_range: 30, stats_count: 5 }).catch(() => [] as RawStat[]),
      tautulli<{ connected?: boolean }>(up, inst, 'server_status').catch(() => undefined),
    ]);
    return { ...base, reachable: true, plexConnected: server?.connected, activity: normaliseActivity(inst, activity), stats: normaliseStats(inst, stats) };
  } catch (err) {
    const e = err as UpstreamError;
    return { ...base, error: e.hint ? `${e.message}. ${e.hint}` : e.message };
  }
}

export async function historyPage(up: Upstream, inst: Instance, start: number, length: number): Promise<{ total: number; items: TautulliHistoryItem[] }> {
  const d = await tautulli<{ recordsFiltered?: number; recordsTotal?: number; data?: RawHistoryRow[] }>(up, inst, 'get_history', { start, length, order_column: 'date', order_dir: 'desc' });
  return { total: d?.recordsFiltered ?? d?.recordsTotal ?? 0, items: (d?.data ?? []).map((h, i) => normaliseHistoryRow(inst, h, i)) };
}

/** Stop a Plex stream through Tautulli (Plex itself still needs Plex Pass for this). */
export async function terminate(up: Upstream, inst: Instance, b: { sessionId?: string; sessionKey?: string; message: string }): Promise<void> {
  const params: Record<string, string> = { message: b.message };
  if (b.sessionId) params.session_id = b.sessionId;
  else if (b.sessionKey) params.session_key = b.sessionKey;
  else throw new UpstreamError('No session to stop', 400);
  await tautulli(up, inst, 'terminate_session', params);
}
