import { describe, expect, it } from 'vitest';
import { availabilityBadge, duration, langLabel, mbps, requestBadge, seasonsLabel } from '../src/lib/requests';

describe('request helpers', () => {
  it('labels seasons compactly', () => {
    expect(seasonsLabel(undefined)).toBeUndefined();
    expect(seasonsLabel([2])).toBe('Season 2');
    expect(seasonsLabel([3, 1, 2])).toBe('Seasons 1–3');
    expect(seasonsLabel([1, 3, 5, 3])).toBe('Seasons 1, 3, 5');
  });

  it('gives every status a word (never colour alone)', () => {
    expect(requestBadge({ status: 'pending', media: 'pending' })).toMatchObject({ tone: 'warn', label: 'Waiting for approval' });
    expect(requestBadge({ status: 'approved', media: 'processing' }).label).toBe('Downloading');
    expect(requestBadge({ status: 'approved', media: 'available' })).toMatchObject({ tone: 'ok', label: 'Available' });
    expect(requestBadge({ status: 'failed', media: 'unknown' })).toMatchObject({ tone: 'err', label: 'Failed' });
    expect(requestBadge({ status: 'declined', media: 'unknown' }).tone).toBe('muted');
  });

  it('only badges Discover cards that are not requestable', () => {
    expect(availabilityBadge('unknown')).toBeNull();
    expect(availabilityBadge('unknown', true)?.label).toBe('Requested');
    expect(availabilityBadge('partial')?.label).toBe('Partly available');
    expect(availabilityBadge('available')?.tone).toBe('ok');
  });

  it('formats languages, durations and bandwidth', () => {
    expect(langLabel({ name: 'English', forced: false, hi: true })).toBe('English · HI');
    expect(langLabel({ name: 'French', forced: true, hi: false })).toBe('French · forced');
    expect(duration(5400)).toBe('1h 30m');
    expect(duration(600)).toBe('10m');
    expect(duration(undefined)).toBe('—');
    expect(mbps(4200)).toBe('4.2 Mbps');
  });
});
