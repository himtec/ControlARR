// Phase 5 shared types for: pipeline (one title's journey from request to watched).
import type { ArrImage } from './arr';

export const PIPELINE_STAGES = ['requested', 'grabbed', 'downloading', 'imported', 'subtitles', 'available', 'watched'] as const;
export type PipelineStageId = (typeof PIPELINE_STAGES)[number];

export const PIPELINE_STAGE_LABELS: Record<PipelineStageId, string> = {
  requested: 'Requested',
  grabbed: 'Grabbed',
  downloading: 'Downloading',
  imported: 'Imported',
  subtitles: 'Subtitles',
  available: 'Available',
  watched: 'Watched',
};

/** done = finished · active = happening now · waiting = not reached yet · failed · skipped = not applicable. */
export type PipelineStageState = 'done' | 'active' | 'waiting' | 'failed' | 'skipped';

export interface PipelineStage {
  stage: PipelineStageId;
  state: PipelineStageState;
  /** ISO time the stage happened (when known). */
  at?: string;
  /** Short plain-language detail, e.g. "42% · 12 min left" or "Waiting for approval". */
  detail?: string;
}

export type PipelineStatus = 'in_progress' | 'done' | 'failed';

export interface PipelineItem {
  /** Stable row id: "<instanceId>:<downloadId or kind:id>". */
  key: string;
  instanceId: string;
  app: 'sonarr' | 'radarr' | 'lidarr';
  kind: 'episode' | 'movie' | 'album';
  /** Series, movie or artist id in the *arr app (for links). */
  mediaId: number;
  title: string;
  subtitle?: string;
  images: ArrImage[];
  status: PipelineStatus;
  /** Latest event time (ISO), used for sorting. */
  updatedAt: string;
  stages: PipelineStage[];
}

export interface PipelineResponse {
  generatedAt: number;
  items: PipelineItem[];
  /** Which optional sources were available (so the UI can explain skipped stages). */
  sources: { requests: boolean; subtitles: boolean; mediaServers: boolean; downloadClient: boolean };
  /** Sources that failed to answer this time (instance names). */
  errors: string[];
}
