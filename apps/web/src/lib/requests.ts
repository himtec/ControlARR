/**
 * Requests (Overseerr/Jellyseerr), subtitles (Bazarr) and stats (Tautulli): queries and pure helpers.
 * Status helpers return a tone + word (+ icon) — never colour alone.
 */
import { useQuery } from '@tanstack/react-query';
import { Ban, CircleCheck, CircleDashed, Clock, Hourglass, Loader, OctagonX, PackageCheck, type LucideIcon } from 'lucide-react';
import type {
  BazarrHistoryItem,
  BazarrStatus,
  BazarrWantedPage,
  DiscoverKind,
  MediaAvailability,
  SeerrCounts,
  SeerrDiscoverPage,
  SeerrFilter,
  SeerrRequest,
  SeerrRequestPage,
  SeerrSummary,
  SubtitleLang,
  TautulliHistoryItem,
  TautulliSummary,
} from '@controlarr/shared';
import type { Tone } from '../components/status';
import { api } from './api';

export interface Badge {
  tone: Tone;
  label: string;
  icon: LucideIcon;
}

// ---------------------------------------------------------------- pure helpers

/** Availability badge for Discover cards. `requested` covers requests not yet processing. */
export function availabilityBadge(a: MediaAvailability, requested = false): Badge | null {
  switch (a) {
    case 'available':
      return { tone: 'ok', label: 'Available', icon: CircleCheck };
    case 'partial':
      return { tone: 'info', label: 'Partly available', icon: PackageCheck };
    case 'processing':
      return { tone: 'accent', label: 'Processing', icon: Loader };
    case 'pending':
      return { tone: 'warn', label: 'Requested', icon: Hourglass };
    case 'deleted':
      return { tone: 'muted', label: 'Removed', icon: CircleDashed };
    default:
      return requested ? { tone: 'warn', label: 'Requested', icon: Hourglass } : null;
  }
}

/** Badge for a request row: what the person needs to know first. */
export function requestBadge(r: Pick<SeerrRequest, 'status' | 'media'>): Badge {
  if (r.status === 'pending') return { tone: 'warn', label: 'Waiting for approval', icon: Hourglass };
  if (r.status === 'declined') return { tone: 'muted', label: 'Declined', icon: Ban };
  if (r.status === 'failed') return { tone: 'err', label: 'Failed', icon: OctagonX };
  if (r.media === 'available' || r.status === 'completed') return { tone: 'ok', label: 'Available', icon: CircleCheck };
  if (r.media === 'partial') return { tone: 'info', label: 'Partly available', icon: PackageCheck };
  if (r.media === 'processing') return { tone: 'accent', label: 'Downloading', icon: Loader };
  return { tone: 'info', label: 'Approved', icon: Clock };
}

/** "Season 2", "Seasons 1–3", "Seasons 1, 3, 5". */
export function seasonsLabel(seasons?: number[]): string | undefined {
  if (!seasons?.length) return undefined;
  const s = [...new Set(seasons)].sort((a, b) => a - b);
  if (s.length === 1) return `Season ${s[0]}`;
  const contiguous = s.every((n, i) => i === 0 || n === s[i - 1] + 1);
  return contiguous ? `Seasons ${s[0]}–${s[s.length - 1]}` : `Seasons ${s.join(', ')}`;
}

/** Subtitle language with flags spelled out: "English · HI", "French · forced". */
export function langLabel(l: Pick<SubtitleLang, 'name' | 'forced' | 'hi'>): string {
  return [l.name, l.forced && 'forced', l.hi && 'HI'].filter(Boolean).join(' · ');
}

/** 5400 → "1h 30m", 600 → "10m". */
export function duration(sec?: number): string {
  if (!sec || sec < 60) return sec ? `${Math.round(sec)}s` : '—';
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  if (h >= 48) return `${Math.round(h / 24)}d`;
  return h ? `${h}h ${m}m` : `${m}m`;
}

/** Kbps → "4.2 Mbps". */
export function mbps(kbps?: number): string {
  return kbps ? `${(kbps / 1000).toFixed(1)} Mbps` : '0 Mbps';
}

export const DISCOVER_TABS: Array<{ value: Exclude<DiscoverKind, 'search'>; label: string }> = [
  { value: 'trending', label: 'Trending' },
  { value: 'movies', label: 'Movies' },
  { value: 'tv', label: 'TV' },
  { value: 'upcoming', label: 'Upcoming' },
];

export const REQUEST_FILTERS: Array<{ value: SeerrFilter; label: string; count?: keyof SeerrCounts }> = [
  { value: 'all', label: 'All', count: 'total' },
  { value: 'pending', label: 'Pending', count: 'pending' },
  { value: 'approved', label: 'Approved', count: 'approved' },
  { value: 'processing', label: 'Processing', count: 'processing' },
  { value: 'available', label: 'Available', count: 'available' },
  { value: 'failed', label: 'Failed' },
];

// ---------------------------------------------------------------- queries

export function useSeerrSummary(enabled = true) {
  return useQuery({ queryKey: ['seerr-summary'], queryFn: () => api<SeerrSummary[]>('/api/requests/summary'), refetchInterval: 30_000, enabled });
}

export function useRequestCounts(iid: string) {
  return useQuery({ queryKey: [iid, 'request-count'], queryFn: () => api<SeerrCounts>(`/api/requests/${iid}/count`), refetchInterval: 30_000 });
}

export function useRequests(iid: string, filter: SeerrFilter, take: number) {
  return useQuery({
    queryKey: [iid, 'requests', filter, take],
    queryFn: () => api<SeerrRequestPage>(`/api/requests/${iid}?filter=${filter}&take=${take}&skip=0`),
    placeholderData: (prev) => prev,
    refetchInterval: 30_000,
  });
}

export function useDiscover(iid: string, kind: DiscoverKind, query: string, page = 1) {
  return useQuery({
    queryKey: [iid, 'discover', kind, query, page],
    queryFn: ({ signal }) => api<SeerrDiscoverPage>(`/api/requests/${iid}/discover?kind=${kind}&page=${page}${query ? `&query=${encodeURIComponent(query)}` : ''}`, { signal }),
    enabled: kind !== 'search' || query.length >= 2,
    staleTime: 120_000,
    placeholderData: (prev) => prev,
  });
}

export function useBazarrWanted(iid: string, kind: 'episodes' | 'movies', length: number) {
  return useQuery({ queryKey: [iid, 'bazarr-wanted', kind, length], queryFn: () => api<BazarrWantedPage>(`/api/bazarr/${iid}/wanted?kind=${kind}&length=${length}`), placeholderData: (prev) => prev });
}

export function useBazarrHistory(iid: string, kind: 'episodes' | 'movies') {
  return useQuery({ queryKey: [iid, 'bazarr-history', kind], queryFn: () => api<{ total: number; items: BazarrHistoryItem[] }>(`/api/bazarr/${iid}/history?kind=${kind}`) });
}

export function useBazarrStatus(iid: string) {
  return useQuery({ queryKey: [iid, 'bazarr-status'], queryFn: () => api<BazarrStatus>(`/api/bazarr/${iid}/status`), refetchInterval: 60_000 });
}

export function useTautulli(enabled = true) {
  return useQuery({ queryKey: ['tautulli'], queryFn: () => api<TautulliSummary[]>('/api/tautulli'), refetchInterval: 10_000, enabled });
}

export function useTautulliHistory(iid: string, length: number) {
  return useQuery({
    queryKey: [iid, 'tautulli-history', length],
    queryFn: () => api<{ total: number; items: TautulliHistoryItem[] }>(`/api/tautulli/${iid}/history?length=${length}`),
    placeholderData: (prev) => prev,
    staleTime: 60_000,
  });
}
