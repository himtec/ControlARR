import http from 'node:http';
import { describe, expect, it } from 'vitest';
import type { AgentContainer, HomelabSummary, ProxmoxSummary } from '@controlarr/shared';
import { evaluate, RULES, type AdvisorContext } from '../src/advisor';
import { DEFAULT_ADVISOR, type Instance } from '../src/store';
import { ipsFromConfig } from '../src/services/proxmox';
import { discover, hostsOf, isPrivateV4 } from '../src/services/discover';

const inst = (type: Instance['type'], id = type): Instance => ({ id, type, name: type[0].toUpperCase() + type.slice(1), baseUrl: `http://192.168.1.20:1`, enabled: true, order: 0, options: {} });

function pve(over: Partial<ProxmoxSummary> = {}): ProxmoxSummary {
  return {
    instanceId: 'pve',
    name: 'pve',
    reachable: true,
    canPower: true,
    nodes: [{ node: 'pve', status: 'online', cpu: 0.2, maxcpu: 4, mem: 4, maxmem: 16, uptime: 1000, cpuModel: 'Intel(R) Core(TM) i5-4570 CPU @ 3.20GHz', bootsLast30d: 1 }],
    guests: [],
    storage: [],
    disks: [],
    backups: [],
    failedTasks: [],
    ...over,
  };
}

function ctx(over: Partial<AdvisorContext> = {}): AdvisorContext {
  return {
    now: Date.now(),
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

const homelab = (p: ProxmoxSummary, cf: HomelabSummary['cloudflare'] = []): HomelabSummary => ({ generatedAt: 0, proxmox: [p], tdarr: [], immich: [], cloudflare: cf });
const ids = (c: AdvisorContext) => evaluate(c, {}).map((s) => s.id);

describe('Advisor rules', () => {
  it('is quiet for a healthy, fully-connected homelab', () => {
    expect(ids(ctx({ homelab: homelab(pve()) }))).toEqual([]);
  });

  it('flags an admin page published without Cloudflare Access, but not public websites', () => {
    const cf = [
      {
        instanceId: 'cf',
        name: 'cf',
        reachable: true,
        tunnels: [],
        routes: [
          { hostname: 'proxmox.example.net', service: 'https://192.168.1.5:8006', tunnel: 't', protected: false, sensitive: true },
          { hostname: 'example.org', service: 'http://localhost:3000', tunnel: 't', protected: false, sensitive: false },
        ],
      },
    ];
    const s = evaluate(ctx({ homelab: homelab(pve(), cf) }), {});
    expect(s[0]).toMatchObject({ id: 'cf-public-admin', type: 'fix', impact: 'critical' });
    expect(s[0].why).toContain('proxmox.example.net');
    expect(s[0].why).not.toContain('example.org');
  });

  it('spots reboots, USB boot disks, missing backups and full storage', () => {
    const p = pve({
      nodes: [{ ...pve().nodes[0], bootsLast30d: 3 }],
      disks: [{ node: 'pve', devpath: '/dev/sdb', size: 1, type: 'usb', health: 'PASSED' }],
      guests: [{ vmid: 208, name: 'devbox', type: 'lxc', status: 'running', node: 'pve', cpu: 0, maxcpu: 1, mem: 1, maxmem: 10, disk: 0, maxdisk: 1, uptime: 1, tags: [], ips: [], protected: false, services: [] }],
      storage: [{ node: 'pve', storage: 'backup', type: 'dir', used: 96, total: 100, active: true }],
    });
    const s = evaluate(ctx({ homelab: homelab(p) }), {});
    const reboot = s.find((x) => x.id === 'pve-reboots')!;
    expect(reboot.why).toMatch(/3× in 30 days.*\/dev\/sdb.*USB/);
    expect(s.find((x) => x.id === 'pve-no-backup')?.why).toContain('CT 208 devbox (never)');
    expect(s.find((x) => x.id === 'storage-full')).toMatchObject({ impact: 'critical' });
  });

  it('knows a 4th-gen Intel cannot encode HEVC in hardware (only when Tdarr is in use)', () => {
    expect(ids(ctx({ homelab: homelab(pve()) }))).not.toContain('tdarr-hevc-cpu');
    const s = evaluate(ctx({ instances: [inst('agent'), inst('proxmox'), inst('tdarr')], homelab: homelab(pve()) }), {});
    expect(s.find((x) => x.id === 'tdarr-hevc-cpu')?.why).toContain('4th gen');
    const modern = pve({ nodes: [{ ...pve().nodes[0], cpuModel: 'Intel(R) Core(TM) i5-10400 CPU' }] });
    expect(ids(ctx({ instances: [inst('agent'), inst('proxmox'), inst('tdarr')], homelab: homelab(modern) }))).not.toContain('tdarr-hevc-cpu');
  });

  it('reads autoheal settings and unhealthy containers from the agent', () => {
    const containers: AgentContainer[] = [
      { id: '1', name: 'autoheal', image: 'willfarrell/autoheal', state: 'running', status: 'Up', health: 'healthy', protected: false, canRestart: true, autoheal: { AUTOHEAL_CONTAINER_LABEL: 'all', AUTOHEAL_INTERVAL: '5' } },
      { id: '2', name: 'tdarr', image: 'tdarr', state: 'running', status: 'Up (unhealthy)', health: 'unhealthy', protected: false, canRestart: true },
    ];
    const s = evaluate(ctx({ containers }), {});
    expect(s.find((x) => x.id === 'autoheal-start-period')?.why).toContain('not set (0)');
    expect(s.find((x) => x.id === 'unhealthy-container')?.why).toMatch(/tdarr.*restarting in a loop/);
    // A proper start period silences it.
    containers[0].autoheal!.AUTOHEAL_START_PERIOD = '300';
    expect(ids(ctx({ containers }))).not.toContain('autoheal-start-period');
  });

  it('warns when autoheal can restart gluetun, only with label data from the agent', () => {
    const ah: AgentContainer = { id: '1', name: 'autoheal', image: 'willfarrell/autoheal', state: 'running', status: 'Up', health: 'healthy', protected: false, canRestart: true, autoheal: { AUTOHEAL_CONTAINER_LABEL: 'all', AUTOHEAL_INTERVAL: '5' } };
    const g = (autohealLabel?: string | null): AgentContainer => ({ id: '2', name: 'gluetun', image: 'qmcgaw/gluetun', state: 'running', status: 'Up', health: 'healthy', protected: false, canRestart: true, ...(autohealLabel !== undefined ? { autohealLabel } : {}) });
    expect(evaluate(ctx({ containers: [ah, g(null)] }), {}).find((x) => x.id === 'autoheal-gluetun')?.why).toContain('AUTH_FAILED');
    expect(ids(ctx({ containers: [ah, g('False')] }))).not.toContain('autoheal-gluetun');
    // Older agent (no label data): stay quiet rather than guess.
    expect(ids(ctx({ containers: [ah, g(undefined)] }))).not.toContain('autoheal-gluetun');
    // autoheal only watching labelled containers: fine.
    expect(ids(ctx({ containers: [{ ...ah, autoheal: { AUTOHEAL_CONTAINER_LABEL: 'autoheal' } }, g(null)] }))).not.toContain('autoheal-gluetun');
  });

  it('suggests a request app only once several people watch, with a filled-in compose snippet', () => {
    expect(ids(ctx({ mediaUsers: ['Mum'] }))).not.toContain('request-app');
    const s = evaluate(ctx({ instances: [inst('agent'), inst('proxmox'), inst('jellyfin')], mediaUsers: ['Mum', 'Sam'], settings: { ...DEFAULT_ADVISOR, tz: 'Pacific/Noumea', goals: ['family'] } }), {});
    const r = s.find((x) => x.id === 'request-app')!;
    expect(r.title).toContain('Jellyseerr');
    expect(r.setup?.compose).toContain('TZ=Pacific/Noumea');
    expect(r.setup?.compose).toContain('/opt/media/config/jellyseerr');
  });

  it('ranks matching goals higher and honours dismiss/snooze', () => {
    const base = ctx({ telegramOn: false, instances: [inst('proxmox')] });
    const noGoal = evaluate(base, {}).find((x) => x.id === 'telegram-off')!.score;
    const withGoal = evaluate({ ...base, settings: { ...base.settings, goals: ['monitoring'] } }, {}).find((x) => x.id === 'telegram-off')!.score;
    expect(withGoal).toBeGreaterThan(noGoal);
    expect(evaluate(base, { 'telegram-off': { status: 'dismissed' } }).find((x) => x.id === 'telegram-off')?.status).toBe('dismissed');
    expect(evaluate(base, { 'telegram-off': { status: 'snoozed', until: base.now - 1 } }).find((x) => x.id === 'telegram-off')?.status).toBe('open');
  });

  it('never lets one broken rule break the Advisor', () => {
    const original = RULES['telegram-off'];
    RULES['telegram-off'] = () => {
      throw new Error('boom');
    };
    try {
      expect(() => evaluate(ctx({ telegramOn: false }), {})).not.toThrow();
    } finally {
      RULES['telegram-off'] = original;
    }
  });
});

describe('Proxmox helpers', () => {
  it('reads guest IPs from net/ipconfig lines', () => {
    expect(ipsFromConfig({ net0: 'name=eth0,bridge=vmbr0,ip=192.168.1.20/24,gw=192.168.1.1', ipconfig0: 'ip=10.0.0.5/24', hostname: 'x', net1: 'ip=dhcp' })).toEqual(['192.168.1.20', '10.0.0.5']);
  });
});

describe('discovery', () => {
  it('only scans private ranges of /24 or smaller', () => {
    expect(hostsOf('192.168.1.0/24')).toHaveLength(254);
    expect(hostsOf('192.168.1.48/30')).toEqual(['192.168.1.49', '192.168.1.50']);
    expect(() => hostsOf('198.51.100.0/24')).toThrow();
    expect(() => hostsOf('192.168.0.0/16')).toThrow();
    expect(isPrivateV4('100.64.1.1')).toBe(false);
  });

  it('fingerprints services on open ports and skips closed ones', async () => {
    const jf = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(req.url === '/System/Info/Public' ? JSON.stringify({ ProductName: 'Jellyfin Server', Version: '10.10.7' }) : '{}');
    });
    await new Promise<void>((r) => jf.listen(0, '127.0.0.1', () => r()));
    const port = (jf.address() as { port: number }).port;
    const probes = [
      { type: 'jellyfin' as const, port, identify: async (get: (p: string, j?: boolean) => Promise<{ body: string }>) => (JSON.parse((await get('/System/Info/Public', true)).body).ProductName ? { confidence: 'high' as const, version: '10.10.7' } : null) },
      { type: 'sonarr' as const, port: 1, identify: async () => ({ confidence: 'high' as const }) },
    ];
    const found = await discover([{ ip: '127.0.0.1', guest: 'CT 206 jellyfin' }], [], probes, 'proxmox');
    jf.close();
    expect(found).toEqual([
      { type: 'jellyfin', name: 'Jellyfin (CT 206 jellyfin)', baseUrl: `http://127.0.0.1:${port}`, confidence: 'high', version: '10.10.7', alreadyAdded: false, source: 'proxmox', guest: 'CT 206 jellyfin' },
    ]);
  });
});
