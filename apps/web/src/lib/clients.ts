/**
 * Every download client (qBittorrent, SABnzbd, NZBGet, Transmission, Deluge) through the gateway's
 * normalised /api/downloads endpoints, plus pure helpers for status badges and the *arr queue join.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, ArrowUpFromLine, CircleCheck, CircleDashed, Clock, OctagonX, Pause, TriangleAlert, Wrench, type LucideIcon } from 'lucide-react';
import type {
  DlActionInput,
  DlAddInput,
  DlClientState,
  DlClientSummary,
  DlGlobalInput,
  DlHistoryItem,
  DlItem,
  DlPriority,
} from '@controlarr/shared';
import { api, errorText } from './api';
import { toast } from '../components/toast';
import type { Tone } from '../components/status';

// ------------------------------------------------------------------ data hooks

export function useClients(enabled = true) {
  return useQuery({
    queryKey: ['dl', 'clients'],
    queryFn: () => api<DlClientSummary[]>('/api/downloads/clients'),
    refetchInterval: 3000,
    enabled,
  });
}

export function useClientState(iid: string | undefined) {
  return useQuery({
    queryKey: ['dl', iid, 'items'],
    queryFn: () => api<DlClientState>(`/api/downloads/${iid}/items`),
    enabled: Boolean(iid),
    refetchInterval: 2500,
  });
}

export function useClientHistory(iid: string, enabled: boolean) {
  return useQuery({
    queryKey: ['dl', iid, 'history'],
    queryFn: () => api<DlHistoryItem[]>(`/api/downloads/${iid}/history?limit=100`),
    enabled,
    refetchInterval: 10_000,
  });
}

export function useClientCategories(iid: string, enabled: boolean) {
  return useQuery({
    queryKey: ['dl', iid, 'categories'],
    queryFn: () => api<string[]>(`/api/downloads/${iid}/categories`),
    enabled,
    staleTime: 60_000,
  });
}

function useInvalidate(iid: string) {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ['dl', iid] });
    qc.invalidateQueries({ queryKey: ['dl', 'clients'] });
    qc.invalidateQueries({ queryKey: ['qbit', iid] });
  };
}

export function useClientAction(iid: string) {
  const done = useInvalidate(iid);
  return useMutation({
    mutationFn: (v: DlActionInput & { label?: string }) => {
      const { label: _label, ...body } = v;
      return api(`/api/downloads/${iid}/action`, { body: body as unknown as Record<string, unknown> });
    },
    onSuccess: (_d, v) => {
      if (v.label) toast.ok(v.label);
      done();
    },
    onError: (e) => toast.err(errorText(e)),
  });
}

export function useClientGlobal(iid: string) {
  const done = useInvalidate(iid);
  return useMutation({
    mutationFn: (v: DlGlobalInput & { label?: string }) => {
      const { label: _label, ...body } = v;
      return api(`/api/downloads/${iid}/global`, { body: body as unknown as Record<string, unknown> });
    },
    onSuccess: (_d, v) => {
      if (v.label) toast.ok(v.label);
      done();
    },
    onError: (e) => toast.err(errorText(e)),
  });
}

/** Read a File as base64 (without the data: prefix) for the JSON add endpoint. */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onerror = () => reject(r.error ?? new Error('Could not read the file'));
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.readAsDataURL(file);
  });
}

export async function addToClient(iid: string, v: { urls?: string; files?: File[]; category?: string; paused?: boolean }): Promise<number> {
  let n = 0;
  const base: Omit<DlAddInput, 'url' | 'file'> = { category: v.category || undefined, paused: v.paused || undefined };
  for (const url of (v.urls ?? '').split('\n').map((u) => u.trim()).filter(Boolean)) {
    await api(`/api/downloads/${iid}/add`, { body: { ...base, url } });
    n++;
  }
  for (const f of v.files ?? []) {
    await api(`/api/downloads/${iid}/add`, { body: { ...base, file: { name: f.name, data: await fileToBase64(f) } } });
    n++;
  }
  return n;
}

// ------------------------------------------------------------------ presentation helpers

export const PRIORITY_LABEL: Record<DlPriority, string> = { force: 'Force', high: 'High', normal: 'Normal', low: 'Low', top: 'Move to top', bottom: 'Move to bottom' };

export function dlTone(i: Pick<DlItem, 'state' | 'stateLabel' | 'progress'>): { tone: Tone; label: string; icon: LucideIcon } {
  const label = i.stateLabel || i.state;
  switch (i.state) {
    case 'downloading':
      return { tone: 'accent', label, icon: ArrowDownToLine };
    case 'seeding':
      return { tone: 'ok', label, icon: ArrowUpFromLine };
    case 'paused':
      return { tone: 'muted', label, icon: Pause };
    case 'queued':
    case 'checking':
      return { tone: 'info', label, icon: Clock };
    case 'processing':
      return { tone: 'info', label, icon: Wrench };
    case 'stalled':
      return { tone: 'warn', label, icon: TriangleAlert };
    case 'completed':
      return { tone: 'ok', label, icon: CircleCheck };
    case 'error':
      return { tone: 'err', label, icon: OctagonX };
    default:
      return { tone: 'muted', label, icon: CircleDashed };
  }
}

export function barState(i: Pick<DlItem, 'state' | 'progress'>): 'active' | 'paused' | 'error' | 'done' | 'warn' {
  if (i.state === 'error') return 'error';
  if (i.state === 'paused') return 'paused';
  if (i.state === 'stalled') return 'warn';
  if (i.progress >= 1) return 'done';
  return 'active';
}

export const CLIENT_LABEL: Record<DlClientSummary['type'], string> = { qbittorrent: 'qBittorrent', sabnzbd: 'SABnzbd', nzbget: 'NZBGet', transmission: 'Transmission', deluge: 'Deluge' };

export * from './dl-join';
