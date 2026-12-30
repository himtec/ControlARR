import type { MediaLibrary, MediaServerSummary, MediaSession, RecentlyAdded } from '@controlarr/shared';
import type { Instance } from '../store';
import type { Upstream } from '../upstream';

// ---------------------------------------------------------------- Plex

interface PlexMeta {
  ratingKey?: string;
  sessionKey?: string;
  title: string;
  grandparentTitle?: string;
  parentTitle?: string;
  parentIndex?: number;
  index?: number;
  type: string;
  thumb?: string;
  grandparentThumb?: string;
  parentThumb?: string;
  viewOffset?: number;
  duration?: number;
  addedAt?: number;
  year?: number;
  User?: { title?: string };
  Player?: { title?: string; product?: string; platform?: string; state?: string };
  Session?: { id?: string; bandwidth?: number };
  TranscodeSession?: { videoDecision?: string; audioDecision?: string; transcodeHwRequested?: boolean };
  Media?: Array<{ videoResolution?: string; bitrate?: number }>;
}

interface PlexContainer<T> {
  MediaContainer: T;
}

const pad = (n?: number) => String(n ?? 0).padStart(2, '0');

const plexImage = (inst: Instance, thumb?: string) =>
  thumb ? `/api/i/${inst.id}/photo/:/transcode?width=240&height=360&minSize=1&upscale=1&url=${encodeURIComponent(thumb)}` : undefined;

function plexSubtitle(m: PlexMeta): string | undefined {
  if (m.type === 'episode') return `${m.grandparentTitle} · S${pad(m.parentIndex)}E${pad(m.index)}`;
  if (m.type === 'track') return [m.grandparentTitle, m.parentTitle].filter(Boolean).join(' · ');
  return m.year ? String(m.year) : undefined;
}

async function plexSummary(up: Upstream, inst: Instance): Promise<MediaServerSummary> {
  const json = { headers: { Accept: 'application/json' } };
  const [identity, sessions, recent, sections] = await Promise.all([
    up.json<PlexContainer<{ version?: string }>>(inst, '/identity', json),
    up.json<PlexContainer<{ Metadata?: PlexMeta[] }>>(inst, '/status/sessions', json),
    up.json<PlexContainer<{ Metadata?: PlexMeta[] }>>(inst, '/library/recentlyAdded?X-Plex-Container-Start=0&X-Plex-Container-Size=20', json).catch(() => ({ MediaContainer: {} as { Metadata?: PlexMeta[] } })),
    up.json<PlexContainer<{ Directory?: Array<{ key: string; title: string; type: string }> }>>(inst, '/library/sections', json).catch(() => ({ MediaContainer: {} as { Directory?: [] } })),
  ]);
  const toSession = (m: PlexMeta): MediaSession => {
    const t = m.TranscodeSession;
    const decision: MediaSession['decision'] = !t ? 'direct' : t.videoDecision === 'transcode' || t.audioDecision === 'transcode' ? 'transcode' : 'copy';
    const state = m.Player?.state === 'paused' ? 'paused' : m.Player?.state === 'buffering' ? 'buffering' : 'playing';
    return {
      instanceId: inst.id,
      server: 'plex',
      serverName: inst.name,
      id: m.sessionKey ?? m.ratingKey ?? m.title,
      user: m.User?.title ?? 'Unknown',
      title: m.type === 'episode' ? m.title : m.type === 'track' ? m.title : m.title,
      subtitle: plexSubtitle(m),
      kind: m.type === 'movie' ? 'movie' : m.type === 'episode' ? 'episode' : m.type === 'track' ? 'track' : 'other',
      progress: m.duration ? (m.viewOffset ?? 0) / m.duration : 0,
      state,
      device: m.Player?.title ?? m.Player?.platform ?? 'Unknown device',
      product: m.Player?.product,
      decision,
      transcodeReason:
        decision === 'transcode'
          ? [t?.videoDecision === 'transcode' && 'video', t?.audioDecision === 'transcode' && 'audio'].filter(Boolean).join(' + ') + (t?.transcodeHwRequested ? ' (HW)' : '')
          : undefined,
      bandwidthKbps: m.Session?.bandwidth,
      quality: m.Media?.[0]?.videoResolution ? `${m.Media[0].videoResolution}${/^\d+$/.test(m.Media[0].videoResolution) ? 'p' : ''}` : undefined,
      image: plexImage(inst, m.grandparentThumb ?? m.parentThumb ?? m.thumb),
      stopId: m.Session?.id,
    };
  };
  const toRecent = (m: PlexMeta): RecentlyAdded => ({
    instanceId: inst.id,
    server: 'plex',
    id: m.ratingKey ?? m.title,
    title: m.type === 'season' ? (m.parentTitle ?? m.title) : m.type === 'album' ? (m.parentTitle ?? m.title) : m.title,
    subtitle: m.type === 'season' ? m.title : m.type === 'album' ? m.title : plexSubtitle(m),
    addedAt: new Date((m.addedAt ?? 0) * 1000).toISOString(),
    image: plexImage(inst, m.thumb ?? m.parentThumb),
  });
  return {
    instanceId: inst.id,
    name: inst.name,
    server: 'plex',
    reachable: true,
    version: identity.MediaContainer.version,
    sessions: (sessions.MediaContainer.Metadata ?? []).map(toSession),
    recent: (recent.MediaContainer.Metadata ?? []).map(toRecent),
    libraries: (sections.MediaContainer.Directory ?? []).map((d): MediaLibrary => ({ instanceId: inst.id, id: d.key, title: d.title, type: d.type })),
  };
}

// ---------------------------------------------------------------- Jellyfin

interface JfItem {
  Id: string;
  Name: string;
  SeriesName?: string;
  SeriesId?: string;
  ParentIndexNumber?: number;
  IndexNumber?: number;
  Type: string;
  RunTimeTicks?: number;
  ProductionYear?: number;
  DateCreated?: string;
  Album?: string;
  AlbumArtist?: string;
  AlbumId?: string;
}

interface JfSession {
  Id: string;
  UserName?: string;
  Client?: string;
  DeviceName?: string;
  NowPlayingItem?: JfItem;
  PlayState?: { PositionTicks?: number; IsPaused?: boolean; PlayMethod?: string };
  TranscodingInfo?: { IsVideoDirect?: boolean; IsAudioDirect?: boolean; Bitrate?: number; TranscodeReasons?: string[]; HardwareAccelerationType?: string; Height?: number };
}

const jfImage = (inst: Instance, item: JfItem) => {
  const id = item.Type === 'Episode' && item.SeriesId ? item.SeriesId : item.Type === 'Audio' && item.AlbumId ? item.AlbumId : item.Id;
  return `/api/i/${inst.id}/Items/${id}/Images/Primary?fillHeight=360&quality=90`;
};

function jfSubtitle(i: JfItem): string | undefined {
  if (i.Type === 'Episode') return `${i.SeriesName} · S${pad(i.ParentIndexNumber)}E${pad(i.IndexNumber)}`;
  if (i.Type === 'Audio') return [i.AlbumArtist, i.Album].filter(Boolean).join(' · ');
  return i.ProductionYear ? String(i.ProductionYear) : undefined;
}

async function jellyfinSummary(up: Upstream, inst: Instance): Promise<MediaServerSummary> {
  const [info, sessions, recent, libs] = await Promise.all([
    up.json<{ ServerName?: string; Version?: string }>(inst, '/System/Info'),
    up.json<JfSession[]>(inst, '/Sessions?activeWithinSeconds=960'),
    up
      .json<{ Items: JfItem[] }>(inst, '/Items?SortBy=DateCreated&SortOrder=Descending&Recursive=true&IncludeItemTypes=Movie,Episode&Limit=20&Fields=DateCreated')
      .catch(() => ({ Items: [] as JfItem[] })),
    up.json<Array<{ Name: string; ItemId: string; CollectionType?: string }>>(inst, '/Library/VirtualFolders').catch(() => []),
  ]);
  return {
    instanceId: inst.id,
    name: inst.name,
    server: 'jellyfin',
    reachable: true,
    version: info.Version,
    sessions: sessions
      .filter((s) => s.NowPlayingItem)
      .map((s): MediaSession => {
        const it = s.NowPlayingItem!;
        const method = s.PlayState?.PlayMethod;
        const decision: MediaSession['decision'] = method === 'Transcode' ? 'transcode' : method === 'DirectStream' ? 'copy' : 'direct';
        return {
          instanceId: inst.id,
          server: 'jellyfin',
          serverName: inst.name,
          id: s.Id,
          user: s.UserName ?? 'Unknown',
          title: it.Name,
          subtitle: jfSubtitle(it),
          kind: it.Type === 'Movie' ? 'movie' : it.Type === 'Episode' ? 'episode' : it.Type === 'Audio' ? 'track' : 'other',
          progress: it.RunTimeTicks ? (s.PlayState?.PositionTicks ?? 0) / it.RunTimeTicks : 0,
          state: s.PlayState?.IsPaused ? 'paused' : 'playing',
          device: s.DeviceName ?? 'Unknown device',
          product: s.Client,
          decision,
          transcodeReason: decision === 'transcode' ? (s.TranscodingInfo?.TranscodeReasons ?? []).join(', ') || 'transcoding' : undefined,
          bandwidthKbps: s.TranscodingInfo?.Bitrate ? Math.round(s.TranscodingInfo.Bitrate / 1000) : undefined,
          quality: s.TranscodingInfo?.Height ? `${s.TranscodingInfo.Height}p` : undefined,
          image: jfImage(inst, it),
          stopId: s.Id,
        };
      }),
    recent: recent.Items.map((i) => ({
      instanceId: inst.id,
      server: 'jellyfin' as const,
      id: i.Id,
      title: i.Type === 'Episode' ? (i.SeriesName ?? i.Name) : i.Name,
      subtitle: i.Type === 'Episode' ? `S${pad(i.ParentIndexNumber)}E${pad(i.IndexNumber)} · ${i.Name}` : jfSubtitle(i),
      addedAt: i.DateCreated ?? '',
      image: jfImage(inst, i),
    })),
    libraries: libs.map((l) => ({ instanceId: inst.id, id: l.ItemId, title: l.Name, type: l.CollectionType ?? 'mixed' })),
  };
}

// ---------------------------------------------------------------- Audiobookshelf

interface AbsSession {
  id?: string;
  userId?: string;
  libraryItemId?: string;
  displayTitle?: string;
  displayAuthor?: string;
  currentTime?: number;
  duration?: number;
  deviceInfo?: { deviceName?: string; clientName?: string; osName?: string; browserName?: string };
}

async function absSummary(up: Upstream, inst: Instance): Promise<MediaServerSummary> {
  const [status, libs, online] = await Promise.all([
    up.json<{ serverVersion?: string }>(inst, '/status'),
    up.json<{ libraries: Array<{ id: string; name: string; mediaType: string }> }>(inst, '/api/libraries'),
    up
      .json<{ usersOnline?: Array<{ id: string; username: string; session?: AbsSession }>; openSessions?: AbsSession[] }>(inst, '/api/users/online')
      .catch(() => ({ usersOnline: [], openSessions: [] })),
  ]);
  const names = new Map((online.usersOnline ?? []).map((u) => [u.id, u.username]));
  const sessions = [...(online.openSessions ?? []), ...(online.usersOnline ?? []).map((u) => (u.session ? { ...u.session, userId: u.id } : undefined)).filter(Boolean)] as AbsSession[];
  const seen = new Set<string>();
  const recentLists = await Promise.all(
    libs.libraries.map((l) =>
      up
        .json<{ results: Array<{ id: string; addedAt: number; media?: { metadata?: { title?: string; authorName?: string } } }> }>(inst, `/api/libraries/${l.id}/items?sort=addedAt&desc=1&limit=10`)
        .catch(() => ({ results: [] })),
    ),
  );
  return {
    instanceId: inst.id,
    name: inst.name,
    server: 'audiobookshelf',
    reachable: true,
    version: status.serverVersion,
    sessions: sessions
      .filter((s) => s.id && !seen.has(s.id) && seen.add(s.id))
      .map(
        (s): MediaSession => ({
          instanceId: inst.id,
          server: 'audiobookshelf',
          serverName: inst.name,
          id: s.id!,
          user: names.get(s.userId ?? '') ?? 'Listener',
          title: s.displayTitle ?? 'Unknown',
          subtitle: s.displayAuthor,
          kind: 'book',
          progress: s.duration ? (s.currentTime ?? 0) / s.duration : 0,
          state: 'playing',
          device: s.deviceInfo?.deviceName ?? s.deviceInfo?.browserName ?? s.deviceInfo?.osName ?? 'Unknown device',
          product: s.deviceInfo?.clientName,
          decision: 'direct',
          image: s.libraryItemId ? `/api/i/${inst.id}/api/items/${s.libraryItemId}/cover?width=240` : undefined,
        }),
      ),
    recent: recentLists
      .flatMap((r) => r.results)
      .sort((a, b) => b.addedAt - a.addedAt)
      .slice(0, 16)
      .map((i) => ({
        instanceId: inst.id,
        server: 'audiobookshelf' as const,
        id: i.id,
        title: i.media?.metadata?.title ?? 'Untitled',
        subtitle: i.media?.metadata?.authorName,
        addedAt: new Date(i.addedAt).toISOString(),
        image: `/api/i/${inst.id}/api/items/${i.id}/cover?width=240`,
      })),
    libraries: libs.libraries.map((l) => ({ instanceId: inst.id, id: l.id, title: l.name, type: l.mediaType })),
  };
}

export async function mediaSummary(up: Upstream, inst: Instance): Promise<MediaServerSummary> {
  try {
    return inst.type === 'plex' ? await plexSummary(up, inst) : inst.type === 'audiobookshelf' ? await absSummary(up, inst) : await jellyfinSummary(up, inst);
  } catch (err) {
    return {
      instanceId: inst.id,
      name: inst.name,
      server: inst.type as 'plex' | 'jellyfin' | 'audiobookshelf',
      reachable: false,
      error: (err as Error).message,
      sessions: [],
      recent: [],
      libraries: [],
    };
  }
}

/** Scan one library (or all). */
export async function scanLibrary(up: Upstream, inst: Instance, libraryId?: string) {
  if (inst.type === 'audiobookshelf') {
    const ids = libraryId ? [libraryId] : (await up.json<{ libraries: Array<{ id: string }> }>(inst, '/api/libraries')).libraries.map((l) => l.id);
    await Promise.all(ids.map((id) => up.text(inst, `/api/libraries/${encodeURIComponent(id)}/scan`, { method: 'POST' })));
    return '';
  }
  if (inst.type === 'plex') {
    const json = { headers: { Accept: 'application/json' } };
    if (libraryId) return up.text(inst, `/library/sections/${encodeURIComponent(libraryId)}/refresh`, json);
    const secs = await up.json<PlexContainer<{ Directory?: Array<{ key: string }> }>>(inst, '/library/sections', json);
    await Promise.all((secs.MediaContainer.Directory ?? []).map((d) => up.text(inst, `/library/sections/${d.key}/refresh`, json)));
    return '';
  }
  if (libraryId) return up.text(inst, `/Items/${encodeURIComponent(libraryId)}/Refresh?Recursive=true&MetadataRefreshMode=Default&ImageRefreshMode=Default`, { method: 'POST' });
  return up.text(inst, '/Library/Refresh', { method: 'POST' });
}

/** Stop a playback session (Plex needs Plex Pass for this). */
export async function stopSession(up: Upstream, inst: Instance, stopId: string, reason: string) {
  if (inst.type === 'plex')
    return up.text(inst, `/status/sessions/terminate?sessionId=${encodeURIComponent(stopId)}&reason=${encodeURIComponent(reason)}`);
  await up
    .text(inst, `/Sessions/${encodeURIComponent(stopId)}/Message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ Header: 'Playback stopped', Text: reason, TimeoutMs: 8000 }),
    })
    .catch(() => undefined);
  return up.text(inst, `/Sessions/${encodeURIComponent(stopId)}/Playing/Stop`, { method: 'POST' });
}
