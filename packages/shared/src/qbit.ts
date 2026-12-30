// Subset of the qBittorrent WebUI API v2 models.

export type TorrentState =
  | 'error'
  | 'missingFiles'
  | 'uploading'
  | 'pausedUP'
  | 'stoppedUP'
  | 'queuedUP'
  | 'stalledUP'
  | 'checkingUP'
  | 'forcedUP'
  | 'allocating'
  | 'downloading'
  | 'metaDL'
  | 'forcedMetaDL'
  | 'pausedDL'
  | 'stoppedDL'
  | 'queuedDL'
  | 'stalledDL'
  | 'checkingDL'
  | 'forcedDL'
  | 'checkingResumeData'
  | 'moving'
  | 'unknown';

export interface Torrent {
  hash: string;
  name: string;
  size: number;
  total_size?: number;
  progress: number;
  dlspeed: number;
  upspeed: number;
  eta: number;
  state: TorrentState;
  category: string;
  tags: string;
  ratio: number;
  num_seeds: number;
  num_leechs: number;
  num_complete: number;
  num_incomplete: number;
  added_on: number;
  completion_on: number;
  save_path: string;
  amount_left: number;
  downloaded: number;
  uploaded: number;
  priority: number;
  force_start: boolean;
  seq_dl: boolean;
  tracker: string;
}

export interface TransferInfo {
  dl_info_speed: number;
  up_info_speed: number;
  dl_info_data: number;
  up_info_data: number;
  dl_rate_limit: number;
  up_rate_limit: number;
  connection_status: 'connected' | 'firewalled' | 'disconnected' | string;
}

export interface TorrentFile {
  index?: number;
  name: string;
  size: number;
  progress: number;
  priority: number;
}

export interface TorrentTracker {
  url: string;
  status: number;
  msg: string;
  num_seeds: number;
  num_peers: number;
}

export interface TorrentProperties {
  save_path: string;
  creation_date: number;
  comment: string;
  total_size: number;
  addition_date: number;
  completion_date: number;
  share_ratio: number;
  seeding_time: number;
  time_elapsed: number;
  nb_connections: number;
  dl_speed_avg: number;
  up_speed_avg: number;
  pieces_num: number;
  piece_size: number;
}

export type TorrentFilter =
  | 'all'
  | 'downloading'
  | 'seeding'
  | 'completed'
  | 'paused'
  | 'active'
  | 'stalled'
  | 'errored';

export const DOWNLOADING_STATES: TorrentState[] = [
  'downloading',
  'metaDL',
  'forcedMetaDL',
  'forcedDL',
  'stalledDL',
  'queuedDL',
  'checkingDL',
  'allocating',
];
export const SEEDING_STATES: TorrentState[] = ['uploading', 'forcedUP', 'stalledUP', 'queuedUP', 'checkingUP'];
export const PAUSED_STATES: TorrentState[] = ['pausedUP', 'pausedDL', 'stoppedUP', 'stoppedDL'];
export const ERROR_STATES: TorrentState[] = ['error', 'missingFiles', 'unknown'];

export function matchesFilter(t: Torrent, f: TorrentFilter): boolean {
  switch (f) {
    case 'all':
      return true;
    case 'downloading':
      return DOWNLOADING_STATES.includes(t.state);
    case 'seeding':
      return SEEDING_STATES.includes(t.state);
    case 'completed':
      return t.progress >= 1;
    case 'paused':
      return PAUSED_STATES.includes(t.state);
    case 'active':
      return t.dlspeed > 0 || t.upspeed > 0;
    case 'stalled':
      return t.state === 'stalledDL' || t.state === 'stalledUP';
    case 'errored':
      return ERROR_STATES.includes(t.state);
  }
}
