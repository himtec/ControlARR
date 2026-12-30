/** Pure helpers: join *arr queue records to download-client items and explain stuck downloads. */
import type { DlClientState, DlClientSummary, DlHistoryItem, DlItem, QueueItem, VpnSummary } from '@controlarr/shared';

export const isActiveItem = (i: DlItem) => i.state !== 'seeding' && i.state !== 'completed' && !(i.state === 'paused' && i.progress >= 1) && (i.progress < 1 || i.state === 'processing' || i.state === 'checking');

// ------------------------------------------------------------------ *arr queue ↔ client join

export interface ClientMatch {
  summary: DlClientSummary;
  item?: DlItem;
  /** The download already failed in the client (Usenet history). */
  failed?: DlHistoryItem;
}

export interface JoinedRow<I> {
  key: string;
  arr?: I;
  q?: QueueItem;
  match?: ClientMatch;
}

/**
 * Join *arr queue records (downloadId) to download-client items: SABnzbd nzo_id, NZBGet NZBID or
 * the Sonarr "drone" parameter, torrent info-hash (any case). Client items nobody manages that are
 * still downloading are appended as their own rows.
 */
export function joinQueue<I>(records: Array<{ arr: I; q: QueueItem; key: string }>, clients: DlClientState[]): JoinedRow<I>[] {
  const index = new Map<string, ClientMatch>();
  for (const c of clients) {
    for (const f of c.recentFailed ?? []) index.set(f.id.toLowerCase(), { summary: c.summary, failed: f });
    for (const item of c.items) {
      const m = { summary: c.summary, item };
      index.set(item.id.toLowerCase(), m);
      for (const a of item.altIds ?? []) index.set(a.toLowerCase(), m);
    }
  }
  const used = new Set<DlItem>();
  const rows: JoinedRow<I>[] = records.map(({ arr, q, key }) => {
    const match = q.downloadId ? index.get(q.downloadId.toLowerCase()) : undefined;
    if (match?.item) used.add(match.item);
    return { key, arr, q, match };
  });
  for (const c of clients)
    for (const item of c.items) if (!used.has(item) && isActiveItem(item)) rows.push({ key: `${c.summary.instanceId}:${item.id}`, match: { summary: c.summary, item } });
  return rows;
}

export interface StuckHint {
  tone: 'warn' | 'err' | 'info';
  text: string;
}

const until = (ms?: number) => (ms ? new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : undefined);

/** Plain-language reason why an item is not progressing (or null if it's fine). */
export function whyStuck(q: QueueItem | undefined, m: ClientMatch | undefined, vpn: VpnSummary | undefined): StuckHint | null {
  const s = m?.summary;
  const item = m?.item;
  const name = s?.name ?? 'the download client';
  const torrent = s ? s.protocol === 'torrent' : q?.protocol === 'torrent';
  const behindVpn = s ? s.type === 'qbittorrent' && (!vpn?.coupling || vpn.coupling.qbitInstanceId === s.instanceId) : torrent;
  if (vpn && behindVpn && torrent && (!vpn.reachable || vpn.state !== 'running'))
    return { tone: 'err', text: 'VPN is down — the kill switch blocks all torrent traffic until Gluetun reconnects.' };
  if (vpn && behindVpn && torrent && vpn.coupling?.networkAttached === false) return { tone: 'err', text: 'qBittorrent is detached from Gluetun. Re-attach it from the VPN or Containers page.' };

  const msgs = q?.statusMessages?.flatMap((x) => x.messages) ?? [];
  if (q?.trackedDownloadState?.startsWith('import') && (q.trackedDownloadStatus === 'warning' || q.trackedDownloadState === 'importBlocked'))
    return { tone: 'warn', text: `Import blocked: ${msgs[0] ?? 'the app cannot import this download yet'}. Open the app's queue for a manual import.` };
  if (m?.failed) return { tone: 'err', text: `${name}: ${m.failed.reason ?? 'the download failed'}. Retry it from ${name}'s History tab, or pick another release with Interactive search.` };
  if (q?.trackedDownloadStatus === 'error' || q?.errorMessage) return { tone: 'err', text: q.errorMessage ?? msgs[0] ?? 'The download failed.' };

  if (s && item) {
    const hint = s.protocol === 'usenet' ? usenetHint(item, s) : torrentHint(item, s);
    if (hint) return hint;
  }
  if (q?.trackedDownloadStatus === 'warning' && msgs.length) return { tone: 'warn', text: msgs[0] };
  return null;
}

const diskWarning = (s: DlClientSummary) => s.warnings.find((w) => /disk|space|full|write/i.test(w));

export function usenetHint(item: DlItem, s: DlClientSummary): StuckHint | null {
  if (s.diskFree !== undefined && s.diskFree < 2 * 1024 ** 3 && item.state !== 'processing')
    return { tone: 'err', text: `The download disk is almost full (${(s.diskFree / 1024 ** 3).toFixed(1)} GB free). ${s.name} pauses until there is space.` };
  const disk = diskWarning(s);
  if (disk) return { tone: 'err', text: `${s.name} warns: ${disk}` };
  if (item.state === 'error') return { tone: 'err', text: item.error ?? `${s.name} reports a problem with this NZB.` };
  if (s.paused && item.state !== 'processing') {
    const t = until(s.pausedUntil);
    return { tone: 'info', text: `${s.name} is paused${t ? ` until ${t}` : ''}. Resume the queue to continue.` };
  }
  if (item.state === 'paused') return { tone: 'info', text: `Paused in ${s.name}. Resume it to continue.` };
  if (item.state === 'processing') {
    const stage = (item.stage ?? item.stateLabel).toLowerCase();
    if (/repair/.test(stage)) return { tone: 'info', text: `Repairing missing articles with par2 (${item.stage ?? item.stateLabel}). This can take a while on big releases.` };
    if (/verif|check|par/.test(stage)) return { tone: 'info', text: `Verifying the download (${item.stage ?? item.stateLabel}).` };
    if (/unpack|extract|unrar/.test(stage)) return { tone: 'info', text: `Unpacking (${item.stage ?? item.stateLabel}). The app imports it right after.` };
    return null;
  }
  if (item.error) return { tone: 'warn', text: `${s.name} flagged this NZB: ${item.error}.` };
  const server = s.warnings.find((w) => /server|timed out|connect|login|auth/i.test(w));
  if (item.state === 'queued' && s.dlSpeed === 0 && s.counts.downloading === 0 && server) return { tone: 'warn', text: `Nothing is downloading. Usenet server problem? ${server}` };
  if (item.health !== undefined && item.health < 0.98) return { tone: 'warn', text: `Article health is ${(item.health * 100).toFixed(1)}% — some parts are missing; repair may be needed.` };
  return null;
}

export function torrentHint(item: DlItem, s: DlClientSummary): StuckHint | null {
  if (item.state === 'error') return { tone: 'err', text: item.error ?? `${s.name} reports an error — usually disk space or folder permissions.` };
  if (item.state === 'paused' && item.progress < 1) return { tone: 'info', text: `Paused in ${s.name}. Resume it to continue.` };
  if (item.state === 'stalled' && item.stateLabel === 'Metadata') return { tone: 'warn', text: 'Waiting for metadata — no peers have shared it yet.' };
  if (item.state === 'stalled' && !item.seeds) return { tone: 'warn', text: 'No seeders right now. Wait, or pick a better-seeded release with Interactive search.' };
  if (item.state === 'stalled') return { tone: 'warn', text: 'Stalled — peers are connected but not sending data.' };
  if (item.state === 'queued') return { tone: 'info', text: `Queued: ${s.name}'s maximum active downloads is reached.` };
  if (item.error) return { tone: 'warn', text: item.error };
  return null;
}
