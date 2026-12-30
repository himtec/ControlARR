import { describe, expect, it } from 'vitest';
import type { DlClientState, DlClientSummary, DlItem, QueueItem, VpnSummary } from '@controlarr/shared';
import { isActiveItem, joinQueue, whyStuck } from '../src/lib/dl-join';

const caps = { altSpeed: false, speedLimit: true, priorities: [], addFile: true, addUrl: true, history: true, recheck: false, reannounce: false, pauseFor: true, categories: true };

function summary(type: DlClientSummary['type'], over: Partial<DlClientSummary> = {}): DlClientSummary {
  return {
    instanceId: type,
    type,
    name: type === 'sabnzbd' ? 'SABnzbd' : type === 'nzbget' ? 'NZBGet' : type === 'qbittorrent' ? 'qBittorrent' : type,
    protocol: type === 'sabnzbd' || type === 'nzbget' ? 'usenet' : 'torrent',
    reachable: true,
    dlSpeed: 0,
    upSpeed: 0,
    dlLimit: 0,
    upLimit: 0,
    altSpeed: false,
    paused: false,
    counts: { total: 0, downloading: 0, seeding: 0, paused: 0, queued: 0, processing: 0, errored: 0, stalled: 0 },
    left: 0,
    warnings: [],
    history: [],
    capabilities: caps,
    ...over,
  };
}

const item = (id: string, over: Partial<DlItem> = {}): DlItem => ({ id, name: id, state: 'downloading', stateLabel: 'Downloading', progress: 0.5, size: 100, left: 50, dlSpeed: 1, upSpeed: 0, eta: 10, ...over });
const q = (id: number, downloadId: string | undefined, over: Partial<QueueItem> = {}): QueueItem => ({ id, title: `q${id}`, status: 'downloading', size: 100, sizeleft: 50, downloadId, ...over });

describe('joinQueue', () => {
  const clients: DlClientState[] = [
    { summary: summary('sabnzbd'), items: [item('SABnzbd_nzo_abc'), item('SABnzbd_nzo_manual')], recentFailed: [{ id: 'SABnzbd_nzo_dead', name: 'dead', status: 'failed', reason: 'Unpack failed', size: 1 }] },
    { summary: summary('nzbget'), items: [item('42', { altIds: ['drone9'] })] },
    { summary: summary('transmission'), items: [item('aabbcc'), item('seeding1', { state: 'seeding', progress: 1 })] },
    { summary: summary('qbittorrent'), items: [item('ffee00', { state: 'paused', progress: 1 })] },
  ];

  it('matches SABnzbd nzo_id, NZBGet drone/NZBID and torrent hashes in any case', () => {
    const rows = joinQueue(
      [
        { arr: 'sonarr', q: q(1, 'SABnzbd_nzo_abc'), key: 'a' },
        { arr: 'radarr', q: q(2, 'DRONE9'), key: 'b' },
        { arr: 'radarr', q: q(3, 'AABBCC'), key: 'c' },
        { arr: 'sonarr', q: q(4, 'SABnzbd_nzo_dead'), key: 'd' },
        { arr: 'sonarr', q: q(5, undefined), key: 'e' },
      ],
      clients,
    );
    expect(rows.find((r) => r.key === 'a')?.match?.summary.type).toBe('sabnzbd');
    expect(rows.find((r) => r.key === 'b')?.match?.item?.id).toBe('42');
    expect(rows.find((r) => r.key === 'c')?.match?.summary.type).toBe('transmission');
    expect(rows.find((r) => r.key === 'd')?.match?.failed?.reason).toBe('Unpack failed');
    expect(rows.find((r) => r.key === 'e')?.match).toBeUndefined();
    // Unmanaged items still downloading are appended; seeding and completed ones are not.
    expect(rows.filter((r) => !r.arr).map((r) => r.match?.item?.id)).toEqual(['SABnzbd_nzo_manual']);
  });

  it('knows which items are still active', () => {
    expect(isActiveItem(item('x', { state: 'processing', progress: 1 }))).toBe(true);
    expect(isActiveItem(item('x', { state: 'paused', progress: 1 }))).toBe(false);
    expect(isActiveItem(item('x', { state: 'queued', progress: 0 }))).toBe(true);
  });
});

describe('whyStuck', () => {
  const vpnDown: VpnSummary = { instanceId: 'g', name: 'Gluetun', reachable: true, state: 'stopped', forwardedPort: null, checkedAt: 0, coupling: { qbitInstanceId: 'qbittorrent', qbitName: 'qBittorrent', qbitReachable: false, match: null } };

  it('blames the VPN only for the qBittorrent behind Gluetun', () => {
    expect(whyStuck(undefined, { summary: summary('qbittorrent'), item: item('h') }, vpnDown)?.text).toMatch(/VPN is down/);
    expect(whyStuck(undefined, { summary: summary('sabnzbd'), item: item('n') }, vpnDown)).toBeNull();
    expect(whyStuck(q(1, 'x', { protocol: 'torrent' }), undefined, vpnDown)?.tone).toBe('err');
  });

  it('explains Usenet problems: paused queue, failed repair, post-processing, disk full, server trouble', () => {
    const sab = summary('sabnzbd');
    expect(whyStuck(undefined, { summary: { ...sab, paused: true, pausedUntil: new Date(2030, 0, 1, 14, 30).getTime() }, item: item('a', { state: 'queued' }) }, undefined)?.text).toMatch(/paused until/);
    expect(whyStuck(q(1, 'x'), { summary: sab, failed: { id: 'x', name: 'x', status: 'failed', reason: 'Repair failed, not enough repair blocks', size: 1 } }, undefined)).toMatchObject({ tone: 'err', text: expect.stringMatching(/Repair failed.*History tab/) });
    expect(whyStuck(undefined, { summary: sab, item: item('a', { state: 'processing', stateLabel: 'Repairing', stage: 'Repairing 40%' }) }, undefined)?.text).toMatch(/Repairing missing articles/);
    expect(whyStuck(undefined, { summary: sab, item: item('a', { state: 'processing', stateLabel: 'Extracting', stage: 'Unpacking: 3/5' }) }, undefined)?.text).toMatch(/Unpacking/);
    expect(whyStuck(undefined, { summary: { ...sab, diskFree: 1024 ** 3 }, item: item('a') }, undefined)).toMatchObject({ tone: 'err', text: expect.stringMatching(/almost full \(1\.0 GB free\)/) });
    expect(whyStuck(undefined, { summary: { ...sab, warnings: ['Server news.example timed out'] }, item: item('a', { state: 'queued' }) }, undefined)?.text).toMatch(/Usenet server problem/);
    expect(whyStuck(undefined, { summary: sab, item: item('a', { state: 'error', error: 'Health below critical' }) }, undefined)).toMatchObject({ tone: 'err', text: 'Health below critical' });
  });

  it('keeps the *arr import messages and torrent hints', () => {
    const blocked = q(1, 'h', { trackedDownloadState: 'importBlocked', trackedDownloadStatus: 'warning', statusMessages: [{ title: 't', messages: ['Not an upgrade'] }] });
    expect(whyStuck(blocked, undefined, undefined)?.text).toMatch(/Import blocked: Not an upgrade/);
    const tr = summary('transmission');
    expect(whyStuck(undefined, { summary: tr, item: item('h', { state: 'stalled', seeds: 0 }) }, undefined)?.text).toMatch(/No seeders/);
    expect(whyStuck(undefined, { summary: tr, item: item('h', { state: 'stalled', stateLabel: 'Metadata' }) }, undefined)?.text).toMatch(/metadata/);
    expect(whyStuck(undefined, { summary: tr, item: item('h') }, undefined)).toBeNull();
  });
});
