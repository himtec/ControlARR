/**
 * Bazarr (/api, X-API-KEY). Bazarr wraps most list responses as { data: [...], total }.
 * Field names follow Bazarr 1.4/1.5; everything is read defensively.
 */
import type { BazarrHistoryItem, BazarrStatus, BazarrWantedItem, BazarrWantedPage, SubtitleLang } from '@controlarr/shared';
import type { Instance } from '../../store';
import type { Upstream } from '../../upstream';

interface RawLang {
  name?: string;
  code2?: string;
  code3?: string;
  forced?: boolean | string;
  hi?: boolean | string;
}

export interface RawWantedEpisode {
  seriesTitle?: string;
  episode_number?: string;
  episodeTitle?: string;
  missing_subtitles?: RawLang[];
  sonarrSeriesId?: number;
  sonarrEpisodeId?: number;
  sceneName?: string;
}

export interface RawWantedMovie {
  title?: string;
  missing_subtitles?: RawLang[];
  radarrId?: number;
  sceneName?: string;
}

export interface RawHistory {
  seriesTitle?: string;
  episode_number?: string;
  episodeTitle?: string;
  title?: string;
  timestamp?: string;
  parsed_timestamp?: string;
  description?: string;
  language?: RawLang | null;
  provider?: string;
  score?: string | number;
  action?: number;
}

const truthy = (v: unknown) => v === true || v === 'True' || v === 'true' || v === 1;

export function lang(l: RawLang): SubtitleLang {
  return { code2: l.code2 ?? l.code3 ?? '', name: l.name ?? l.code2 ?? '?', forced: truthy(l.forced), hi: truthy(l.hi) };
}

/** Bazarr formats episode numbers as "1x05"; show them like the rest of the app (S01E05). */
export function episodeCode(n?: string): string | undefined {
  const m = /^(\d+)x(\d+)$/.exec(n ?? '');
  if (!m) return n || undefined;
  return `S${m[1].padStart(2, '0')}E${m[2].padStart(2, '0')}`;
}

export function normaliseWantedEpisode(e: RawWantedEpisode): BazarrWantedItem {
  const code = episodeCode(e.episode_number);
  return {
    kind: 'episode',
    seriesId: e.sonarrSeriesId,
    episodeId: e.sonarrEpisodeId,
    title: e.seriesTitle ?? 'Unknown series',
    subtitle: [code, e.episodeTitle].filter(Boolean).join(' · ') || undefined,
    missing: (e.missing_subtitles ?? []).map(lang),
    sceneName: e.sceneName || undefined,
  };
}

export function normaliseWantedMovie(m: RawWantedMovie): BazarrWantedItem {
  return { kind: 'movie', radarrId: m.radarrId, title: m.title ?? 'Unknown movie', missing: (m.missing_subtitles ?? []).map(lang), sceneName: m.sceneName || undefined };
}

/** Bazarr history action codes (best effort; the description is always shown too). */
const ACTIONS: Record<number, string> = { 0: 'Deleted', 1: 'Downloaded', 2: 'Manual download', 3: 'Upgraded', 4: 'Uploaded', 5: 'Synced', 6: 'Translated' };

export function normaliseHistory(kind: 'episode' | 'movie', h: RawHistory): BazarrHistoryItem {
  const code = episodeCode(h.episode_number);
  const l = h.language ? lang(h.language) : undefined;
  return {
    kind,
    title: (kind === 'episode' ? h.seriesTitle : h.title) ?? h.title ?? h.seriesTitle ?? 'Unknown',
    subtitle: kind === 'episode' ? [code, h.episodeTitle].filter(Boolean).join(' · ') || undefined : undefined,
    date: h.parsed_timestamp ?? h.timestamp,
    action: ACTIONS[h.action ?? -1] ?? 'Activity',
    description: h.description,
    language: l ? `${l.name}${l.forced ? ' (forced)' : ''}${l.hi ? ' (HI)' : ''}` : undefined,
    provider: h.provider || undefined,
    score: h.score !== undefined && h.score !== null && h.score !== '' ? String(h.score) : undefined,
  };
}

export async function wanted(up: Upstream, inst: Instance, kind: 'episodes' | 'movies', start: number, length: number): Promise<BazarrWantedPage> {
  const raw = await up.json<{ data?: unknown[]; total?: number }>(inst, `/api/${kind}/wanted?start=${start}&length=${length}`);
  const data = raw.data ?? [];
  return {
    total: raw.total ?? data.length,
    items: kind === 'episodes' ? (data as RawWantedEpisode[]).map(normaliseWantedEpisode) : (data as RawWantedMovie[]).map(normaliseWantedMovie),
  };
}

export async function history(up: Upstream, inst: Instance, kind: 'episodes' | 'movies', length: number): Promise<{ total: number; items: BazarrHistoryItem[] }> {
  const raw = await up.json<{ data?: RawHistory[]; total?: number }>(inst, `/api/${kind}/history?start=0&length=${length}`);
  const data = raw.data ?? [];
  return { total: raw.total ?? data.length, items: data.map((h) => normaliseHistory(kind === 'episodes' ? 'episode' : 'movie', h)) };
}

/**
 * Search the providers and download the best subtitle for one item/language.
 * Bazarr: PATCH /api/episodes/subtitles?seriesid&episodeid&language&forced&hi
 *         PATCH /api/movies/subtitles?radarrid&language&forced&hi
 * forced/hi are parsed as the strings "True"/"False" by Bazarr's request parser.
 */
export async function searchSubtitle(
  up: Upstream,
  inst: Instance,
  b: { kind: 'episode' | 'movie'; seriesId?: number; episodeId?: number; radarrId?: number; language: string; forced: boolean; hi: boolean },
): Promise<void> {
  const flags = `language=${encodeURIComponent(b.language)}&forced=${b.forced ? 'True' : 'False'}&hi=${b.hi ? 'True' : 'False'}`;
  const path = b.kind === 'episode' ? `/api/episodes/subtitles?seriesid=${b.seriesId}&episodeid=${b.episodeId}&${flags}` : `/api/movies/subtitles?radarrid=${b.radarrId}&${flags}`;
  // Searching every provider can take a while.
  await up.text(inst, path, { method: 'PATCH', timeoutMs: 120_000 });
}

/** Run Bazarr's scheduled "search all wanted" task now. */
export async function searchAllWanted(up: Upstream, inst: Instance, kind: 'episodes' | 'movies'): Promise<void> {
  const taskid = kind === 'episodes' ? 'wanted_search_missing_subtitles_series' : 'wanted_search_missing_subtitles_movies';
  await up.text(inst, `/api/system/tasks?taskid=${taskid}`, { method: 'POST' });
}

export async function status(up: Upstream, inst: Instance): Promise<BazarrStatus> {
  const [sys, badges, providers, health] = await Promise.all([
    up.json<{ data?: { bazarr_version?: string } }>(inst, '/api/system/status').catch(() => undefined),
    up.json<{ episodes?: number; movies?: number; providers?: number }>(inst, '/api/badges').catch(() => undefined),
    up.json<{ data?: Array<{ name?: string; status?: string; retry?: string }> }>(inst, '/api/providers'),
    up.json<{ data?: Array<{ object?: string; issue?: string }> }>(inst, '/api/system/health').catch(() => ({ data: [] })),
  ]);
  const list = (providers.data ?? []).map((p) => ({ name: p.name ?? '?', status: p.status ?? 'unknown', retry: p.retry && p.retry !== '-' ? p.retry : undefined }));
  return {
    version: sys?.data?.bazarr_version,
    wantedEpisodes: badges?.episodes,
    wantedMovies: badges?.movies,
    // /api/providers lists only throttled providers in most versions; "Good" means healthy.
    throttledProviders: badges?.providers ?? list.filter((p) => !/^good$/i.test(p.status)).length,
    providers: list,
    health: (health.data ?? []).map((h) => ({ object: h.object ?? '', issue: h.issue ?? '' })),
  };
}

/** Clear provider throttling. */
export async function resetProviders(up: Upstream, inst: Instance): Promise<void> {
  await up.text(inst, '/api/providers?action=reset', { method: 'POST' });
}
