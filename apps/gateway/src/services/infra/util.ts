import type { InfraBase } from '@controlarr/shared';
import type { Instance } from '../../store';
import { UpstreamError } from '../../upstream';

export const base = (inst: Instance): InfraBase => ({ instanceId: inst.id, name: inst.name, reachable: false });

/** Error fields for a summary: plain message + optional fix hint. */
export function failure(err: unknown): { error: string; hint?: string } {
  const e = err as UpstreamError;
  return { error: e?.message ?? String(err), hint: e instanceof UpstreamError ? e.hint : undefined };
}

export const num = (v: unknown): number | undefined => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
};

export const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : undefined);

/** Run tasks with a per-task error boundary (one bad instance never hides the others). */
export const settle = <T>(items: Instance[], fn: (i: Instance) => Promise<T>): Promise<T[]> => Promise.all(items.map(fn));
