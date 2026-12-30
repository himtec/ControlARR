import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { QbitState, TorrentFile, TorrentProperties, TorrentTracker } from '@controlarr/shared';
import { api, errorText, svc, ApiError } from './api';
import { toast } from '../components/toast';

export function useQbitState(iid: string | undefined) {
  return useQuery({
    queryKey: ['qbit', iid, 'state'],
    queryFn: () => api<QbitState>(`/api/qbit/${iid}/state`),
    enabled: Boolean(iid),
    refetchInterval: 2000,
  });
}

export function useTorrentDetail(iid: string, hash: string | undefined, part: 'properties' | 'files' | 'trackers') {
  return useQuery({
    queryKey: ['qbit', iid, part, hash],
    queryFn: () => api<TorrentProperties | TorrentFile[] | TorrentTracker[]>(svc(iid, `/api/v2/torrents/${part}?hash=${hash}`)),
    enabled: Boolean(hash),
    refetchInterval: part === 'trackers' ? 10_000 : 4000,
  });
}

export function useCategories(iid: string | undefined) {
  return useQuery({
    queryKey: ['qbit', iid, 'categories'],
    queryFn: () => api<Record<string, { name: string; savePath: string }>>(svc(iid!, '/api/v2/torrents/categories')),
    enabled: Boolean(iid),
    staleTime: 60_000,
  });
}

// qBittorrent 5 renamed pause/resume to stop/start. Remember which one works per instance.
const legacy = new Map<string, boolean>();

async function post(iid: string, path: string, form: Record<string, string | number | boolean>) {
  return api<string>(svc(iid, `/api/v2/${path}`), { form });
}

export async function qbitAction(
  iid: string,
  action: 'stop' | 'start' | 'recheck' | 'reannounce' | 'topPrio' | 'bottomPrio' | 'delete' | 'setForceStart' | 'setCategory',
  hashes: string[] | 'all',
  extra: Record<string, string | boolean> = {},
) {
  const h = hashes === 'all' ? 'all' : hashes.join('|');
  if (action === 'stop' || action === 'start') {
    const modern = action;
    const old = action === 'stop' ? 'pause' : 'resume';
    if (legacy.get(iid)) return post(iid, `torrents/${old}`, { hashes: h });
    try {
      return await post(iid, `torrents/${modern}`, { hashes: h });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        legacy.set(iid, true);
        return post(iid, `torrents/${old}`, { hashes: h });
      }
      throw e;
    }
  }
  return post(iid, `torrents/${action}`, { hashes: h, ...extra });
}

export function useQbitAction(iid: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { action: Parameters<typeof qbitAction>[1]; hashes: string[] | 'all'; extra?: Record<string, string | boolean>; label?: string }) =>
      qbitAction(iid, v.action, v.hashes, v.extra),
    onSuccess: (_d, v) => {
      if (v.label) toast.ok(v.label);
      qc.invalidateQueries({ queryKey: ['qbit', iid] });
    },
    onError: (e) => toast.err(errorText(e)),
  });
}

export function useTransferControls(iid: string) {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ['qbit', iid] });
  const toggleAlt = useMutation({
    mutationFn: () => post(iid, 'transfer/toggleSpeedLimitsMode', {}),
    onSuccess: done,
    onError: (e) => toast.err(errorText(e)),
  });
  const setLimits = useMutation({
    mutationFn: async (v: { dl: number; up: number }) => {
      await post(iid, 'transfer/setDownloadLimit', { limit: v.dl });
      await post(iid, 'transfer/setUploadLimit', { limit: v.up });
    },
    onSuccess: () => {
      toast.ok('Speed limits updated');
      done();
    },
    onError: (e) => toast.err(errorText(e)),
  });
  return { toggleAlt, setLimits };
}

export async function addTorrents(
  iid: string,
  v: { urls?: string; files?: File[]; category?: string; savepath?: string; paused?: boolean; sequential?: boolean },
) {
  const fd = new FormData();
  if (v.urls?.trim()) fd.append('urls', v.urls.trim());
  for (const f of v.files ?? []) fd.append('torrents', f, f.name);
  if (v.category) fd.append('category', v.category);
  if (v.savepath) fd.append('savepath', v.savepath);
  if (v.paused) {
    fd.append('paused', 'true'); // qBittorrent ≤ 4.x
    fd.append('stopped', 'true'); // qBittorrent 5.x
  }
  if (v.sequential) fd.append('sequentialDownload', 'true');
  const res = await api<string>(svc(iid, '/api/v2/torrents/add'), { body: fd });
  if (typeof res === 'string' && res.trim() === 'Fails.') throw new Error('qBittorrent rejected the torrent');
}
