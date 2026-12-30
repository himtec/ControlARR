import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AppEvent, DigestSettings, Suggestion, UsageSample } from '@controlarr/shared';
import { evaluate, forecastDisks, localParts, updateHistory, type AdvisorContext, type AdvisorService } from '../src/advisor';
import { DEFAULT_ADVISOR, Store, type Instance } from '../src/store';
import { SecretBox } from '../src/crypto';
import { DigestService, buildDigest, digestDue } from '../src/digest';
import { aiRequestBody, buildAiPayload, runAi, scrub, updateAiSettings, aiSettings, AI_SECRET } from '../src/ai';

const DAY = 86_400_000;
// A made-up key in the shape of a real one, assembled here so secret scanners don't flag the file.
const FAKE_KEY = ['sk', 'ant', 'api03', 'supersecretkeyvalue1234567890'].join('-');
const NOW = Date.parse('2026-12-13T07:00:00Z'); // Sunday 18:00 at UTC+11 (Pacific/Noumea has no daylight saving)

const inst = (type: Instance['type'], over: Partial<Instance> = {}): Instance => ({ id: type, type, name: type, baseUrl: 'http://192.168.1.20:1', enabled: true, order: 0, options: {}, ...over });

function ctx(over: Partial<AdvisorContext> = {}): AdvisorContext {
  return {
    now: NOW,
    instances: [inst('agent'), inst('proxmox')],
    media: [],
    containers: [],
    customFormats: [],
    queueMessages: [],
    stalledNoSeeds: 0,
    mediaUsers: [],
    transcodes30d: 0,
    telegramOn: true,
    pushEnabled: new Set(),
    settings: { ...DEFAULT_ADVISOR, goals: [] },
    ...over,
  };
}

const ids = (c: AdvisorContext) => evaluate(c, {}).map((s) => s.id);
const TB = 1024 ** 4;
const GB = 1024 ** 3;

function samples(freeByDay: number[], extra: Partial<UsageSample> = {}): UsageSample[] {
  return freeByDay.map((free, i) => ({
    day: `2026-12-${String(1 + i).padStart(2, '0')}`,
    ts: NOW - (freeByDay.length - 1 - i) * DAY,
    disks: { '/data': { free, total: 4 * TB } },
    stalled: 0,
    failedImports: 0,
    vpnDrops: 0,
    transcodes: 0,
    ...extra,
  }));
}

const ev = (kind: AppEvent['kind'], ts: number): AppEvent => ({ id: String(ts) + kind, ts, kind, severity: 'warn', title: kind });

describe('Advisor v2: local time', () => {
  it('computes wall-clock time in the Advisor timezone without extra libraries', () => {
    expect(localParts(NOW, 'Pacific/Noumea')).toMatchObject({ day: '2026-12-13', weekday: 0, hour: 18 });
    expect(localParts(NOW, 'UTC')).toMatchObject({ day: '2026-12-13', hour: 7 });
    expect(localParts(NOW, 'Not/AZone').hour).toBe(7); // falls back to UTC
  });
});

describe('Advisor v2: usage history', () => {
  it('adds one sample per day, keeps 90 days and back-fills VPN drops and transcodes per local day', () => {
    const old = samples([3 * TB]).map((s) => ({ ...s, day: '2026-08-01', ts: NOW - 100 * DAY }));
    const today: UsageSample = { day: '2026-12-13', ts: NOW, disks: {}, stalled: 1, failedImports: 0, vpnDrops: 0, transcodes: 0 };
    const events = [ev('vpn_down', NOW - 1000), ev('vpn_down', NOW - 2000), ev('vpn_up', NOW - 500)];
    const out = updateHistory(old, today, events, [NOW - 10], 'Pacific/Noumea', NOW);
    expect(out.map((s) => s.day)).toEqual(['2026-12-13']);
    expect(out[0]).toMatchObject({ vpnDrops: 2, transcodes: 1 });
    // Taking a second sample on the same day changes nothing.
    expect(updateHistory(out, { ...today, stalled: 9 }, events, [NOW - 10], 'Pacific/Noumea', NOW)).toEqual(out);
  });

  it('forecasts "full in N days" only for a real downward trend over ≥3 days', () => {
    const f = forecastDisks(samples([1000 * GB, 950 * GB, 900 * GB, 850 * GB]));
    expect(f[0]).toMatchObject({ path: '/data', daysToFull: 17, samples: 4 });
    expect(forecastDisks(samples([1000 * GB, 950 * GB]))).toEqual([]); // too few days
    expect(forecastDisks(samples([1000 * GB, 1001 * GB, 999 * GB, 1000 * GB]))[0].daysToFull).toBeNull(); // flat noise
    expect(forecastDisks(samples([800 * GB, 900 * GB, 1000 * GB]))[0].daysToFull).toBeNull(); // growing free space
  });

  it('raises a disk-forecast Fix with the evidence, ranked by urgency', () => {
    const s = evaluate(ctx({ history: samples([1300 * GB, 1200 * GB, 1100 * GB, 1000 * GB]) }), {}).find((x) => x.id === 'disk-forecast')!;
    expect(s.type).toBe('fix');
    expect(s.impact).toBe('high');
    expect(s.title).toBe('A disk will be full in about 10 days');
    expect(s.why).toMatch(/\/data loses about 100 GB a day/);
    const urgent = evaluate(ctx({ history: samples([500 * GB, 400 * GB, 300 * GB, 200 * GB]) }), {}).find((x) => x.id === 'disk-forecast')!;
    expect(urgent.impact).toBe('critical');
    expect(ids(ctx({ history: samples([3 * TB, 3 * TB, 3 * TB]) }))).not.toContain('disk-forecast');
  });

  it('flags recurring VPN drops (≥3 in 7 days) but not older ones', () => {
    const drops = [1, 2, 3].map((d) => ev('vpn_down', NOW - d * DAY + 3600_000));
    expect(ids(ctx({ events: drops }))).toContain('vpn-recurring-drops');
    expect(ids(ctx({ events: drops.slice(0, 2) }))).not.toContain('vpn-recurring-drops');
    expect(ids(ctx({ events: [1, 2, 3].map((d) => ev('vpn_down', NOW - (8 + d) * DAY)) }))).not.toContain('vpn-recurring-drops');
  });

  it('flags growing failed imports and torrents stalled for days', () => {
    const h = samples([TB, TB, TB]).map((s, i) => ({ ...s, failedImports: [1, 2, 4][i], stalled: [3, 4, 3][i] }));
    const got = ids(ctx({ history: h }));
    expect(got).toContain('failed-imports-growing');
    expect(got).toContain('stalled-persistent');
    const flat = samples([TB, TB, TB]).map((s) => ({ ...s, failedImports: 4, stalled: 1 }));
    expect(ids(ctx({ history: flat }))).not.toContain('failed-imports-growing');
    expect(ids(ctx({ history: flat }))).not.toContain('stalled-persistent');
  });

  it('treats connected request apps, Bazarr and Usenet clients as "have it"', () => {
    const base = { mediaUsers: ['a', 'b', 'c'], stalledNoSeeds: 5, settings: { ...DEFAULT_ADVISOR, goals: ['quality' as const] } };
    const without = ids(ctx({ ...base, instances: [inst('agent'), inst('proxmox'), inst('sonarr')] }));
    expect(without).toEqual(expect.arrayContaining(['request-app', 'bazarr', 'usenet']));
    const withAll = ids(ctx({ ...base, instances: [inst('agent'), inst('proxmox'), inst('sonarr'), inst('jellyseerr'), inst('bazarr'), inst('sabnzbd')] }));
    expect(withAll).not.toContain('request-app');
    expect(withAll).not.toContain('bazarr');
    expect(withAll).not.toContain('usenet');
    expect(ids(ctx({ ...base, instances: [inst('agent'), inst('proxmox'), inst('overseerr'), inst('nzbget')] }))).not.toEqual(expect.arrayContaining(['request-app']));
  });

  it('stays quiet with no history', () => {
    expect(ids(ctx())).toEqual([]);
  });
});

const sug = (over: Partial<Suggestion>): Suggestion => ({ id: 'x', type: 'fix', impact: 'high', title: 'T', why: 'w', benefit: 'b', effort: 'minutes', goals: [], score: 10, status: 'open', ...over });

describe('Advisor v2: weekly digest', () => {
  it('is due once, on the chosen weekday and hour in the Advisor timezone', () => {
    const s: DigestSettings = { enabled: true, weekday: 0, hour: 18 };
    expect(digestDue(s, NOW, 'Pacific/Noumea')).toBe(true);
    expect(digestDue({ ...s, enabled: false }, NOW, 'Pacific/Noumea')).toBe(false);
    expect(digestDue({ ...s, lastSentDay: '2026-12-13' }, NOW, 'Pacific/Noumea')).toBe(false);
    expect(digestDue(s, NOW - 3600_000, 'Pacific/Noumea')).toBe(false); // 17:00
    expect(digestDue(s, NOW + 4 * 3600_000, 'Pacific/Noumea')).toBe(false); // past the grace window
    expect(digestDue(s, NOW, 'UTC')).toBe(false); // 07:00 UTC
  });

  it('summarises fixes, top suggestions, imports, VPN drops and the disk forecast', () => {
    const { text, html } = buildDigest({
      now: NOW,
      suggestions: [sug({ id: 'a', title: 'Admin page <open>', score: 90 }), sug({ id: 'b', type: 'add', title: 'Add Bazarr', score: 20 }), sug({ id: 'c', title: 'Hidden', status: 'dismissed', score: 99 })],
      events: [ev('media_imported', NOW - DAY), ev('media_imported', NOW - 2 * DAY), ev('media_imported', NOW - 9 * DAY), ev('vpn_down', NOW - DAY)],
      forecasts: [{ path: '/data', free: 1, total: 2, perDay: -1, daysToFull: 12, samples: 5 }],
    });
    expect(text).toContain('⚠️ 1 open Fix suggestion');
    expect(text).toContain('1. [Fix] Admin page <open>');
    expect(text).toContain('2. [Add] Add Bazarr');
    expect(text).not.toContain('Hidden');
    expect(text).toContain('Imports this week: 2');
    expect(text).toContain('VPN drops this week: 1');
    expect(text).toContain('/data: full in about 12 days');
    expect(html).toContain('Admin page &lt;open&gt;');
  });

  it('sends through Telegram once per week, and explains when Telegram is not set up', async () => {
    const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'controlarr-digest-')), new SecretBox('k'));
    const sent: string[] = [];
    const advisor = { get: async () => ({ generatedAt: NOW, settings: DEFAULT_ADVISOR, suggestions: [sug({ title: 'Do the thing' })] }), history: () => ({ samples: [], forecasts: [] }) } as unknown as AdvisorService;
    const svc = new DigestService(store, advisor, async (_t, _c, html) => void sent.push(html));
    expect(svc.settings()).toMatchObject({ enabled: false, weekday: 0, hour: 18 });
    await expect(svc.sendNow(NOW)).rejects.toThrow(/Telegram isn’t set up/);
    store.updateNotify({ telegramToken: 'tok', telegramChatId: '42' });
    // The schedule follows the time zone in the Advisor settings, not the one of the machine running this test.
    store.updateAdvisorSettings({ tz: 'Pacific/Noumea' });
    svc.update({ enabled: true });
    expect(await svc.tick(NOW)).toBe(true);
    expect(await svc.tick(NOW + 15 * 60_000)).toBe(false); // already sent today
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('Do the thing');
    expect(await svc.tick(NOW + 7 * DAY)).toBe(true); // next Sunday
  });
});

describe('Advisor v2: AI mode anonymiser', () => {
  const SECRETS = [
    '192.168.1.20',
    '192.168.1.5',
    '10.8.0.2',
    'mediabox.lan',
    'proxmox.example.net',
    'example.com',
    'http://',
    'https://',
    'grandma',
    'Grandma',
    'alice@example.com',
    'Harbor Lights',
    'The Long Night',
    'Open Water',
    '/mnt/media',
    '/opt/media',
    'mediabox',
    'pve-node-1',
    'my-sonarr',
    'ExampleVPN Amsterdam',
    FAKE_KEY,
    'tracker-private-x',
    'bob',
  ];

  function leakyContext(): AdvisorContext {
    return ctx({
      instances: [
        inst('sonarr', { id: 's1', name: 'my-sonarr', baseUrl: 'http://192.168.1.20:8989', apiKey: FAKE_KEY, username: 'bob' }),
        inst('plex', { id: 'p1', name: 'Plex', baseUrl: 'http://mediabox.lan:32400' }),
        inst('proxmox', { id: 'pve', name: 'pve-node-1', baseUrl: 'https://192.168.1.5:8006' }),
        inst('cloudflare', { id: 'cf', name: 'cf' }),
      ],
      mediaUsers: ['Grandma', 'alice@example.com'],
      media: [
        {
          instanceId: 'p1',
          name: 'Plex',
          server: 'plex',
          reachable: true,
          version: '1.41.3.9314',
          libraries: [{ instanceId: 'p1', id: '1', title: 'Movies', type: 'movie' }],
          recent: [{ instanceId: 'p1', server: 'plex', id: '1', title: 'The Long Night', addedAt: '' }],
          sessions: [{ instanceId: 'p1', server: 'plex', serverName: 'Plex', id: '1', user: 'Grandma', title: 'Open Water', subtitle: 'Harbor Lights', kind: 'episode', progress: 0.5, state: 'playing', device: 'Living room TV', decision: 'transcode' }],
        },
      ],
      overview: {
        generatedAt: 0,
        vpn: [{ instanceId: 'g', name: 'ExampleVPN Amsterdam', reachable: true, state: 'running', publicIp: '10.8.0.2', forwardedPort: null, checkedAt: 0 }],
        downloads: [],
        upcoming: [],
        recent: [{ instanceId: 's1', kind: 'episode', mediaId: 1, title: 'Harbor Lights', subtitle: 'S01E01', date: '', images: [] }],
        health: [{ instanceId: 's1', name: 'my-sonarr', type: 'sonarr', reachable: true, version: '4.0.11.2680', issues: [], disks: [{ path: '/mnt/media', freeSpace: 10, totalSpace: 100 }] }],
      },
      homelab: {
        generatedAt: 0,
        proxmox: [
          {
            instanceId: 'pve',
            name: 'pve-node-1',
            reachable: true,
            version: '9.2',
            canPower: true,
            nodes: [{ node: 'pve-node-1', status: 'online', cpu: 0, maxcpu: 4, mem: 1, maxmem: 16 * 1024 ** 3, uptime: 1, cpuModel: 'Intel(R) Core(TM) i5-4570 CPU @ 3.20GHz', bootsLast30d: 3 }],
            guests: [{ vmid: 204, name: 'mediabox', type: 'lxc', status: 'running', node: 'pve-node-1', cpu: 0, maxcpu: 2, mem: 1, maxmem: 2, disk: 0, maxdisk: 0, uptime: 0, tags: [], ips: ['192.168.1.20'], protected: false, services: [] }],
            storage: [],
            disks: [],
            backups: [],
            failedTasks: [],
          },
        ],
        tdarr: [],
        immich: [],
        cloudflare: [{ instanceId: 'cf', name: 'cf', reachable: true, tunnels: [], routes: [{ hostname: 'proxmox.example.net', service: 'https://192.168.1.5:8006', tunnel: 't', protected: false, sensitive: true }] }],
      },
      prowlarrIndexers: [{ id: 1, name: 'tracker-private-x', enable: true, privacy: 'private', protocol: 'torrent' } as never],
      settings: { ...DEFAULT_ADVISOR, goals: ['space', 'privacy'] },
    });
  }

  it('scrubs IPs, URLs, hostnames, e-mails, paths, long tokens and known names from free text', () => {
    const out = scrub(`Grandma at 192.168.1.20:8989 via https://proxmox.example.net/x mail alice@example.com path /opt/media/config key ${FAKE_KEY} on example.com and fe80::1:2:3`, ['Grandma']);
    for (const s of ['Grandma', '192.168', 'proxmox', 'alice', '/opt', 'sk-ant', 'example.net', 'fe80']) expect(out).not.toContain(s);
    expect(out).toContain('[ip]');
    expect(out).toContain('[name]');
  });

  it('builds a payload of types, versions, counts, rule ids/titles and goals only', () => {
    const c = leakyContext();
    const suggestions = [
      ...evaluate(c, {}),
      // A hostile title: every identifying thing at once.
      sug({ id: 'evil', title: 'Grandma watches Harbor Lights on proxmox.example.net (192.168.1.5) from /mnt/media as bob' }),
    ];
    const payload = buildAiPayload(c, suggestions);
    const json = JSON.stringify(payload);
    for (const s of SECRETS) expect(json, `leaked "${s}"`).not.toContain(s);
    expect(payload.goals).toEqual(['space', 'privacy']);
    expect(payload.services).toEqual(
      expect.arrayContaining([
        { type: 'sonarr', count: 1, versions: ['4.0.11.2680'] },
        { type: 'plex', count: 1, versions: ['1.41.3.9314'] },
        { type: 'proxmox', count: 1, versions: ['9.2'] },
      ]),
    );
    expect(payload.counts).toMatchObject({ mediaUsers: 2, publicAdminRoutesWithoutAccess: 1, hostReboots30d: 3, privateIndexers: 1, lowestDiskFreePercent: 10 });
    expect(payload.host).toMatchObject({ memoryGb: 16, proxmoxNodes: 1 });
    expect(payload.host.cpu).toContain('i5-4570');
    expect(payload.suggestions.find((s) => s.id === 'cf-public-admin')).toBeTruthy();
    expect(payload.suggestions.find((s) => s.id === 'evil')!.title).toMatch(/^\[name\] watches \[name\] on /);
    // Unknown names are still caught by pattern.
    expect(scrub('see nas.example.org at 172.16.0.9 in /srv/x')).toBe('see [host] at [ip] in [path]');
  });

  it('calls the Claude API with the key in a header, the payload in the body, and returns the text', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ model: 'claude-sonnet-5-5', stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '1. Do X.\n\n2. Do Y.' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
    const payload = buildAiPayload(leakyContext(), []);
    const res = await runAi(payload, { apiKey: 'sk-test', model: 'claude-sonnet-5-5', fetchImpl: fakeFetch });
    expect(res).toEqual({ model: 'claude-sonnet-5-5', text: '1. Do X.\n\n2. Do Y.', truncated: false });
    expect(calls[0].url).toBe('https://api.anthropic.com/v1/messages');
    const h = calls[0].init.headers as Record<string, string>;
    expect(h['x-api-key']).toBe('sk-test');
    expect(h['anthropic-version']).toBe('2023-06-01');
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.model).toBe('claude-sonnet-5-5');
    expect(body.max_tokens).toBeGreaterThan(1000);
    expect(body.messages[0].content).toContain(JSON.stringify(payload, null, 2));
    for (const s of SECRETS) expect(String(calls[0].init.body)).not.toContain(s);
    expect(aiRequestBody(payload, 'claude-haiku-4-5')).not.toHaveProperty('output_config');
  });

  it('turns API failures into clear errors', async () => {
    const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
    const p = buildAiPayload(ctx(), []);
    await expect(runAi(p, { apiKey: 'k', model: 'm', fetchImpl: reply(401, { error: { message: 'invalid x-api-key' } }) })).rejects.toThrow(/rejected the API key/);
    await expect(runAi(p, { apiKey: 'k', model: 'm', fetchImpl: reply(200, { stop_reason: 'refusal', content: [] }) })).rejects.toThrow(/declined/);
    const cut = await runAi(p, { apiKey: 'k', model: 'm', fetchImpl: reply(200, { stop_reason: 'max_tokens', content: [{ type: 'text', text: 'Partial' }] }) });
    expect(cut.truncated).toBe(true);
  });

  it('stores the key write-only (encrypted, never returned)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'controlarr-ai-'));
    const store = new Store(dir, new SecretBox('k'));
    expect(aiSettings(store)).toEqual({ enabled: false, model: 'claude-sonnet-5-5', hasKey: false });
    const pub = updateAiSettings(store, { enabled: true, apiKey: 'sk-ant-very-secret' });
    expect(pub).toEqual({ enabled: true, model: 'claude-sonnet-5-5', hasKey: true });
    expect(JSON.stringify(pub)).not.toContain('sk-ant');
    expect(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')).not.toContain('sk-ant-very-secret');
    expect(store.getSecret(AI_SECRET)).toBe('sk-ant-very-secret');
    expect(updateAiSettings(store, { apiKey: null }).hasKey).toBe(false);
  });
});

describe('Advisor v2 + Pipeline routes', () => {
  it('serves the pipeline, digest and AI endpoints without ever returning the key', async () => {
    const { buildApp } = await import('../src/app');
    const { loadConfig } = await import('../src/config');
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'controlarr-p5-'));
    const config = { ...loadConfig({ CONTROLARR_DATA: dataDir, CONTROLARR_AUTH: 'off', CONTROLARR_ALLOWED_NETWORKS: '127.0.0.1/32,::1/128', CONTROLARR_WEB_DIR: '/nonexistent' } as NodeJS.ProcessEnv), port: 0 };
    const built = await buildApp({ config, startMonitor: false, logger: false });
    const W = { 'x-controlarr': '1', 'content-type': 'application/json' };
    try {
      const pipe = await built.app.inject({ method: 'GET', url: '/api/pipeline?limit=5' });
      expect(pipe.statusCode).toBe(200);
      expect(pipe.json()).toMatchObject({ items: [], sources: { requests: false, subtitles: false, mediaServers: false } });
      expect((await built.app.inject({ method: 'GET', url: '/api/pipeline?limit=999' })).statusCode).toBe(400);

      const dg = await built.app.inject({ method: 'GET', url: '/api/advisor/digest' });
      expect(dg.json()).toMatchObject({ settings: { enabled: false, weekday: 0, hour: 18 }, tz: expect.any(String), telegramReady: false });
      expect((await built.app.inject({ method: 'PUT', url: '/api/advisor/digest', payload: { hour: 9 } })).statusCode).toBe(403); // no X-ControlARR
      const put = await built.app.inject({ method: 'PUT', url: '/api/advisor/digest', headers: W, payload: { enabled: true, weekday: 5, hour: 9 } });
      expect(put.json().settings).toMatchObject({ enabled: true, weekday: 5, hour: 9 });
      const send = await built.app.inject({ method: 'POST', url: '/api/advisor/digest/send', headers: { 'x-controlarr': '1' } });
      expect(send.statusCode).toBe(400);
      expect(send.json().error).toMatch(/Telegram/);

      await built.app.inject({ method: 'PUT', url: '/api/advisor/ai', headers: W, payload: { apiKey: 'sk-ant-route-secret' } });
      const ai = await built.app.inject({ method: 'GET', url: '/api/advisor/ai' });
      expect(ai.json()).toEqual({ enabled: false, model: 'claude-sonnet-5-5', hasKey: true });
      expect(ai.body).not.toContain('sk-ant');
      const run = await built.app.inject({ method: 'POST', url: '/api/advisor/ai/run', headers: { 'x-controlarr': '1' } });
      expect(run.statusCode).toBe(400); // AI mode is off by default
      const prev = await built.app.inject({ method: 'POST', url: '/api/advisor/ai/preview', headers: { 'x-controlarr': '1' } });
      expect(prev.statusCode).toBe(200);
      expect(prev.body).not.toContain('sk-ant');
      expect(prev.json()).toHaveProperty('services');
      expect((await built.app.inject({ method: 'GET', url: '/api/advisor/history' })).json()).toEqual({ samples: [], forecasts: [] });
    } finally {
      await built.app.close();
    }
  });
});
