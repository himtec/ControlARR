/**
 * Download client mocks. SABnzbd (21080, apikey demo-sab), NZBGet (21067, nzbget/demo),
 * Transmission (21091, admin/demo, session-id handshake), Deluge Web UI (21012, password demo).
 * Fictional data only. The downloading item of each client makes progress over time and finishes,
 * so the "Finished:" alerts can be seen in the demo.
 */
import Fastify, { type FastifyInstance } from 'fastify';

const MB = 1024 * 1024;
const GB = 1024 * MB;
const now = () => Math.floor(Date.now() / 1000);

function server(name: string): FastifyInstance {
  const app = Fastify({ logger: false, bodyLimit: 30 * MB });
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_r, body, done) => done(null, Object.fromEntries(new URLSearchParams(body as string))));
  app.addContentTypeParser('multipart/form-data', { parseAs: 'buffer' }, (_r, body, done) => done(null, { raw: body }));
  app.setNotFoundHandler((req, reply) => reply.code(404).send({ message: `${name} mock: no route ${req.method} ${req.url}` }));
  return app;
}

const hex = (seed: number) => {
  let s = '';
  let x = seed * 2654435761;
  for (let i = 0; i < 40; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    s += (x >>> 16).toString(16).slice(-1);
  }
  return s;
};

/** Fictional release names; a finished download is replaced by the next one so the demo keeps moving. */
const POOL = [
  'Harbour.Lights.S02E10.1080p.WEB.h264-MOCK',
  'Quiet.Hours.S01E04.1080p.WEB-DL-DEMO',
  'Northbound.S01E08.720p.HDTV.x264-FICTION',
  'Saltmarsh.2024.1080p.WEB-DL.DDP5.1-MOCK',
  'Lumen.Park.S02E02.1080p.WEB-DL-DEMO',
  'Tidewater.Extended.2022.2160p.WEB-DL-FICTION',
  'Paper.Lanterns.S01E03.1080p.WEB.h264-MOCK',
];
let poolIdx = 0;
const nextName = (tag: string) => `${POOL[poolIdx++ % POOL.length]}${poolIdx > POOL.length ? `.R${Math.floor(poolIdx / POOL.length)}` : ''}${tag}`;

/** A downloading item: bytes left shrink at `rate` while not paused. */
interface Live {
  size: number;
  done: number;
  rate: number;
  paused: boolean;
  last: number;
}
function advance(l: Live, globalPaused = false, limit = 0) {
  const t = Date.now();
  const dt = (t - l.last) / 1000;
  l.last = t;
  if (l.paused || globalPaused) return 0;
  const rate = limit > 0 ? Math.min(limit, l.rate) : l.rate;
  const jitter = rate * (0.85 + Math.random() * 0.3);
  l.done = Math.min(l.size, l.done + jitter * dt);
  return l.done < l.size ? jitter : 0;
}

// ------------------------------------------------------------------ SABnzbd

function sabnzbd() {
  const app = server('SABnzbd');
  const st = { paused: false, pauseUntil: 0, limitPct: 100, nextId: 100 };
  type Slot = { nzo_id: string; filename: string; cat: string; priority: string; status: string; live: Live; labels?: string[] };
  const mk = (id: string, filename: string, cat: string, size: number, done: number, rate: number, status = 'Queued', priority = 'Normal'): Slot => ({
    nzo_id: `SABnzbd_nzo_${id}`,
    filename,
    cat,
    priority,
    status,
    live: { size, done, rate, paused: status === 'Paused', last: Date.now() },
  });
  let slots: Slot[] = [
    mk('k3x9qa', 'Glass.Orbit.S03E06.1080p.WEB-DL.DDP5.1.H.264-MOCK', 'tv', 2.6 * GB, 0.9 * GB, 9 * MB, 'Downloading', 'High'),
    mk('p7m2vd', 'Echo.Basin.2023.2160p.UHD.BluRay.x265-FICTION', 'movies', 18.4 * GB, 0, 9 * MB),
    mk('w1c8rt', 'Paper.Lanterns.S01E02.720p.HDTV.x264-DEMO', 'tv', 0.9 * GB, 0.2 * GB, 9 * MB, 'Paused', 'Low'),
  ];
  slots[2].labels = ['DUPLICATE'];
  const t0 = now();
  let history = [
    { nzo_id: 'SABnzbd_nzo_x0post', name: 'Harbour.Lights.S02E09.1080p.WEB.h264-MOCK', status: 'Extracting', fail_message: '', bytes: 1.4 * GB, category: 'tv', completed: 0, storage: '', action_line: 'Unpacking: 3/5' },
    { nzo_id: 'SABnzbd_nzo_a1done', name: 'Copper.Trail.2021.1080p.BluRay.x264-FICTION', status: 'Completed', fail_message: '', bytes: 9.1 * GB, category: 'movies', completed: t0 - 3600, storage: '/data/usenet/complete/movies/Copper.Trail.2021', action_line: '' },
    { nzo_id: 'SABnzbd_nzo_b2fail', name: 'Night.Market.S01E04.1080p.WEB-DL-DEMO', status: 'Failed', fail_message: 'Repair failed, not enough repair blocks (14 short)', bytes: 1.7 * GB, category: 'tv', completed: t0 - 7200, storage: '', action_line: '' },
    { nzo_id: 'SABnzbd_nzo_c3done', name: 'Mira.Vale-Signals-2024-FLAC', status: 'Completed', fail_message: '', bytes: 0.4 * GB, category: 'music', completed: t0 - 86400, storage: '/data/usenet/complete/music/Signals', action_line: '' },
    { nzo_id: 'SABnzbd_nzo_d4fail', name: 'Silent.Coast.2019.720p.WEB-DL-MOCK', status: 'Failed', fail_message: 'Aborted, cannot be completed - https://sabnzbd.org/not-complete', bytes: 3.2 * GB, category: 'movies', completed: t0 - 2 * 86400, storage: '', action_line: '' },
  ];
  // The post-processing item finishes after a while.
  setTimeout(() => {
    const h = history.find((x) => x.status === 'Extracting');
    if (h) Object.assign(h, { status: 'Completed', completed: now(), action_line: '', storage: '/data/usenet/complete/tv/Harbour.Lights.S02E09' });
  }, 45_000);

  const maxRate = () => (st.limitPct < 100 ? (9 * MB * st.limitPct) / 100 : 0);
  const tick = () => {
    if (st.paused && st.pauseUntil && Date.now() > st.pauseUntil) st.paused = false;
    let speed = 0;
    const active = slots.find((s) => s.status === 'Downloading');
    for (const s of slots) if (s !== active) s.live.last = Date.now();
    if (active) {
      speed = advance(active.live, st.paused, maxRate());
      if (active.live.done >= active.live.size) {
        slots = slots.filter((s) => s !== active);
        history.unshift({ nzo_id: active.nzo_id, name: active.filename, status: 'Completed', fail_message: '', bytes: active.live.size, category: active.cat, completed: now(), storage: `/data/usenet/complete/${active.cat}/${active.filename}`, action_line: '' });
        const next = slots.find((s) => s.status === 'Queued');
        if (next) next.status = 'Downloading';
        slots.push(mk(`z${st.nextId++}`, nextName(''), 'tv', (1 + Math.random() * 2) * GB, 0, 9 * MB));
      }
    } else {
      const next = slots.find((s) => s.status === 'Queued');
      if (next) next.status = 'Downloading';
    }
    return speed;
  };
  const clock = (secs: number) => {
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = Math.floor(secs % 60);
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  app.all('/api', async (req) => {
    const q = { ...(req.query as Record<string, string>) };
    if (q.apikey !== 'demo-sab') return { status: false, error: 'API Key Incorrect' };
    const mode = q.mode;
    const speed = tick();
    switch (mode) {
      case 'version':
        return { version: '4.3.3' };
      case 'queue': {
        if (q.name === 'pause' || q.name === 'resume') {
          for (const s of slots) if (s.nzo_id === q.value) {
            s.status = q.name === 'pause' ? 'Paused' : 'Queued';
            s.live.paused = q.name === 'pause';
          }
          return { status: true, nzo_ids: [q.value] };
        }
        if (q.name === 'delete') {
          const ids = (q.value ?? '').split(',');
          slots = slots.filter((s) => !ids.includes(s.nzo_id));
          return { status: true, nzo_ids: ids };
        }
        if (q.name === 'priority') {
          const names: Record<string, string> = { '2': 'Force', '1': 'High', '0': 'Normal', '-1': 'Low' };
          for (const s of slots) if (s.nzo_id === q.value) s.priority = names[q.value2] ?? s.priority;
          return { position: 0 };
        }
        const left = slots.reduce((a, s) => a + (s.live.size - s.live.done), 0);
        return {
          queue: {
            status: st.paused ? 'Paused' : speed > 0 ? 'Downloading' : 'Idle',
            paused: st.paused,
            pause_int: st.paused && st.pauseUntil ? clock((st.pauseUntil - Date.now()) / 1000).replace(/^0:/, '') : '0',
            kbpersec: (speed / 1024).toFixed(2),
            speed: `${(speed / MB).toFixed(1)} M`,
            speedlimit: String(st.limitPct),
            speedlimit_abs: String(Math.round(9 * MB * (st.limitPct / 100))),
            mbleft: (left / MB).toFixed(2),
            diskspace1: '412.37',
            diskspacetotal1: '1862.89',
            have_warnings: '1',
            noofslots_total: slots.length,
            slots: slots.slice(Number(q.start ?? 0), Number(q.start ?? 0) + Number(q.limit ?? 200)).map((s, index) => ({
              index,
              nzo_id: s.nzo_id,
              filename: s.filename,
              status: st.paused && s.status === 'Downloading' ? 'Queued' : s.status,
              mb: (s.live.size / MB).toFixed(2),
              mbleft: ((s.live.size - s.live.done) / MB).toFixed(2),
              percentage: String(Math.floor((s.live.done / s.live.size) * 100)),
              cat: s.cat,
              priority: s.priority,
              timeleft: s.status === 'Downloading' && speed > 0 ? clock((s.live.size - s.live.done) / speed) : '0:00:00',
              labels: s.labels ?? [],
            })),
          },
        };
      }
      case 'history':
        if (q.name === 'delete') {
          const ids = (q.value ?? '').split(',');
          history = history.filter((h) => !ids.includes(h.nzo_id));
          return { status: true };
        }
        return { history: { noofslots: history.length, slots: history.slice(0, Number(q.limit ?? 50)) } };
      case 'retry': {
        const h = history.find((x) => x.nzo_id === q.value);
        if (h) {
          history = history.filter((x) => x !== h);
          slots.push(mk(`r${st.nextId++}`, h.name, h.category, h.bytes, 0, 9 * MB));
        }
        return { status: true };
      }
      case 'pause':
        st.paused = true;
        st.pauseUntil = 0;
        return { status: true };
      case 'resume':
        st.paused = false;
        return { status: true };
      case 'config':
        if (q.name === 'speedlimit') {
          const v = q.value ?? '0';
          if (v === '0' || v === '100') st.limitPct = 100;
          else if (/k$/i.test(v)) st.limitPct = Math.max(1, Math.min(99, Math.round(((Number(v.slice(0, -1)) * 1024) / (9 * MB)) * 100)));
          else st.limitPct = Number(v);
        }
        if (q.name === 'set_pause') {
          st.paused = true;
          st.pauseUntil = Date.now() + Number(q.value) * 60_000;
        }
        return { status: true };
      case 'addurl':
      case 'addfile': {
        const id = `SABnzbd_nzo_n${st.nextId++}`;
        const name = mode === 'addurl' ? decodeURIComponent((q.name ?? 'nzb').split('/').pop() ?? 'nzb').replace(/\.nzb$/, '') : `Uploaded.NZB.${st.nextId}`;
        slots.push({ ...mk(id.slice(12), name, q.cat ?? 'tv', 1.2 * GB, 0, 9 * MB, q.priority === '-2' ? 'Paused' : 'Queued'), nzo_id: id });
        return { status: true, nzo_ids: [id] };
      }
      case 'get_cats':
        return { categories: ['*', 'movies', 'tv', 'music'] };
      case 'warnings':
        return { warnings: [{ text: 'Server news.mock-usenet.example:563 timed out, retrying in 60 s', type: 'WARNING', time: now() - 600 }] };
      case 'server_stats':
        return { day: 12.4 * GB, week: 88.1 * GB, month: 412.9 * GB, total: 9.8 * 1024 * GB, servers: {} };
    }
    return { status: false, error: `not implemented: ${mode}` };
  });
  return app;
}

// ------------------------------------------------------------------ NZBGet

function nzbget() {
  const app = server('NZBGet');
  const auth = 'Basic ' + Buffer.from('nzbget:demo').toString('base64');
  const st = { paused: false, resumeAt: 0, limit: 0, nextId: 40 };
  type Group = { NZBID: number; NZBName: string; Category: string; Status: string; MaxPriority: number; live: Live; PostInfoText?: string; PostStageProgress?: number; Health: number; drone?: string };
  let groups: Group[] = [
    { NZBID: 31, NZBName: 'Northbound.S01E07.1080p.WEB.H264-MOCK', Category: 'tv', Status: 'DOWNLOADING', MaxPriority: 0, Health: 1000, drone: 'b2c41e9d3f0a4e7c9e1d2a3b4c5d6e7f', live: { size: 3.1 * GB, done: 1.2 * GB, rate: 7 * MB, paused: false, last: Date.now() } },
    { NZBID: 32, NZBName: 'Tidewater.2022.1080p.BluRay.x264-FICTION', Category: 'movies', Status: 'QUEUED', MaxPriority: 50, Health: 1000, live: { size: 8.7 * GB, done: 0, rate: 7 * MB, paused: false, last: Date.now() } },
    { NZBID: 30, NZBName: 'Lumen.Park.S02E01.720p.WEB-DL-DEMO', Category: 'tv', Status: 'REPAIRING', MaxPriority: 0, Health: 968, PostInfoText: 'Repairing Lumen.Park.S02E01', PostStageProgress: 420, live: { size: 1.1 * GB, done: 1.1 * GB, rate: 0, paused: false, last: Date.now() } },
    { NZBID: 33, NZBName: 'Old.Reel.1958.DVDRip.x264-MOCK', Category: 'movies', Status: 'PAUSED', MaxPriority: -50, Health: 1000, live: { size: 1.4 * GB, done: 0.3 * GB, rate: 7 * MB, paused: true, last: Date.now() } },
  ];
  const t0 = now();
  let history = [
    { NZBID: 29, Name: 'Quiet.Hours.S01E03.1080p.WEB-DL-MOCK', Kind: 'NZB', Status: 'SUCCESS/ALL', Category: 'tv', FileSizeMB: 1650, HistoryTime: t0 - 5400, DestDir: '/data/usenet/complete/tv/Quiet.Hours.S01E03' },
    { NZBID: 28, Name: 'Amber.Fields.2020.1080p.WEB-DL-DEMO', Kind: 'NZB', Status: 'FAILURE/UNPACK', Category: 'movies', FileSizeMB: 6200, HistoryTime: t0 - 9000, DestDir: '' },
    { NZBID: 27, Name: 'Signal.Fire.S04E10.720p.HDTV-MOCK', Kind: 'NZB', Status: 'FAILURE/HEALTH', Category: 'tv', FileSizeMB: 900, HistoryTime: t0 - 30000, DestDir: '' },
    { NZBID: 26, Name: 'Glass.Orbit.S03E05.1080p.WEB-DL-MOCK', Kind: 'NZB', Status: 'DELETED/DUPE', Category: 'tv', FileSizeMB: 2400, HistoryTime: t0 - 50000, DestDir: '' },
  ];
  setTimeout(() => {
    const g = groups.find((x) => x.Status === 'REPAIRING');
    if (g) {
      groups = groups.filter((x) => x !== g);
      history.unshift({ NZBID: g.NZBID, Name: g.NZBName, Kind: 'NZB', Status: 'SUCCESS/PAR', Category: g.Category, FileSizeMB: Math.round(g.live.size / MB), HistoryTime: now(), DestDir: `/data/usenet/complete/${g.Category}/${g.NZBName}` });
    }
  }, 60_000);

  const tick = () => {
    if (st.paused && st.resumeAt && Date.now() > st.resumeAt * 1000) st.paused = false;
    const active = groups.find((g) => g.Status === 'DOWNLOADING');
    let rate = 0;
    for (const g of groups) if (g !== active) g.live.last = Date.now();
    if (active) {
      rate = advance(active.live, st.paused, st.limit);
      if (active.live.done >= active.live.size) {
        groups = groups.filter((g) => g !== active);
        history.unshift({ NZBID: active.NZBID, Name: active.NZBName, Kind: 'NZB', Status: 'SUCCESS/ALL', Category: active.Category, FileSizeMB: Math.round(active.live.size / MB), HistoryTime: now(), DestDir: `/data/usenet/complete/${active.Category}/${active.NZBName}` });
        groups.push({ NZBID: st.nextId++, NZBName: nextName(''), Category: 'tv', Status: 'QUEUED', MaxPriority: 0, Health: 1000, live: { size: (1 + Math.random() * 3) * GB, done: 0, rate: 7 * MB, paused: false, last: Date.now() } });
      }
    }
    if (!groups.some((g) => g.Status === 'DOWNLOADING')) {
      const next = groups.find((g) => g.Status === 'QUEUED');
      if (next) next.Status = 'DOWNLOADING';
    }
    return rate;
  };
  const split = (n: number) => ({ Lo: n % 2 ** 32, Hi: Math.floor(n / 2 ** 32), MB: Math.round(n / MB) });

  app.post('/jsonrpc', async (req, reply) => {
    if (req.headers.authorization !== auth) return reply.code(401).send('Unauthorized');
    const { method, params = [], id } = req.body as { method: string; params?: unknown[]; id?: number };
    const ok = (result: unknown) => ({ version: '1.1', id, result });
    const rate = tick();
    switch (method) {
      case 'version':
        return ok('24.3');
      case 'status': {
        const left = groups.reduce((a, g) => a + (g.live.size - g.live.done), 0);
        const free = split(380 * GB);
        const r = split(left);
        return ok({
          DownloadRate: Math.round(rate),
          DownloadLimit: st.limit,
          DownloadPaused: st.paused,
          Download2Paused: false,
          RemainingSizeLo: r.Lo,
          RemainingSizeHi: r.Hi,
          RemainingSizeMB: r.MB,
          FreeDiskSpaceLo: free.Lo,
          FreeDiskSpaceHi: free.Hi,
          FreeDiskSpaceMB: free.MB,
          ResumeTime: st.paused ? st.resumeAt : 0,
          ServerStandBy: rate === 0,
          UpTimeSec: 86400 * 3,
        });
      }
      case 'listgroups':
        return ok(
          groups.map((g) => {
            const size = split(g.live.size);
            const rem = split(g.live.size - g.live.done);
            return {
              NZBID: g.NZBID,
              NZBName: g.NZBName,
              NZBNicename: g.NZBName,
              Kind: 'NZB',
              Category: g.Category,
              Status: st.paused && g.Status === 'DOWNLOADING' ? 'QUEUED' : g.Status,
              FileSizeLo: size.Lo,
              FileSizeHi: size.Hi,
              FileSizeMB: size.MB,
              RemainingSizeLo: rem.Lo,
              RemainingSizeHi: rem.Hi,
              RemainingSizeMB: rem.MB,
              PausedSizeMB: g.Status === 'PAUSED' ? rem.MB : 0,
              MaxPriority: g.MaxPriority,
              PostInfoText: g.PostInfoText ?? '',
              PostStageProgress: g.PostStageProgress ?? 0,
              Health: g.Health,
              CriticalHealth: 900,
              Parameters: g.drone ? [{ Name: 'drone', Value: g.drone }] : [],
            };
          }),
        );
      case 'history':
        return ok(history);
      case 'log':
        return ok([
          { ID: 1, Kind: 'INFO', Time: now() - 900, Text: 'Collection Northbound.S01E07 added to queue' },
          { ID: 2, Kind: 'WARNING', Time: now() - 600, Text: 'news.mock-usenet.example: article 4410@mock not found, trying backup server' },
        ]);
      case 'config':
        return ok([
          { Name: 'Category1.Name', Value: 'movies' },
          { Name: 'Category2.Name', Value: 'tv' },
          { Name: 'Category3.Name', Value: 'music' },
          { Name: 'MainDir', Value: '/data/usenet' },
        ]);
      case 'editqueue': {
        const [cmd, param, ids] = params as [string, string, number[]];
        if (cmd === 'GroupPause' || cmd === 'GroupResume')
          for (const g of groups) if (ids.includes(g.NZBID) && g.Status !== 'REPAIRING') {
            g.Status = cmd === 'GroupPause' ? 'PAUSED' : 'QUEUED';
            g.live.paused = cmd === 'GroupPause';
          }
        if (cmd === 'GroupDelete' || cmd === 'GroupFinalDelete') {
          for (const g of groups.filter((x) => ids.includes(x.NZBID)))
            history.unshift({ NZBID: g.NZBID, Name: g.NZBName, Kind: 'NZB', Status: 'DELETED/MANUAL', Category: g.Category, FileSizeMB: Math.round(g.live.size / MB), HistoryTime: now(), DestDir: '' });
          groups = groups.filter((g) => !ids.includes(g.NZBID));
        }
        if (cmd === 'GroupSetPriority') for (const g of groups) if (ids.includes(g.NZBID)) g.MaxPriority = Number(param);
        if (cmd === 'HistoryRedownload') {
          for (const h of history.filter((x) => ids.includes(x.NZBID)))
            groups.push({ NZBID: st.nextId++, NZBName: h.Name, Category: h.Category, Status: 'QUEUED', MaxPriority: 0, Health: 1000, live: { size: h.FileSizeMB * MB, done: 0, rate: 7 * MB, paused: false, last: Date.now() } });
          history = history.filter((x) => !ids.includes(x.NZBID));
        }
        if (cmd === 'HistoryDelete' || cmd === 'HistoryFinalDelete') history = history.filter((x) => !ids.includes(x.NZBID));
        return ok(true);
      }
      case 'pausedownload':
        st.paused = true;
        st.resumeAt = 0;
        return ok(true);
      case 'resumedownload':
        st.paused = false;
        st.resumeAt = 0;
        return ok(true);
      case 'scheduleresume':
        st.resumeAt = now() + Number(params[0] ?? 0);
        return ok(true);
      case 'rate':
        st.limit = Number(params[0] ?? 0) * 1024;
        return ok(true);
      case 'append': {
        const [name, content, cat, , , paused] = params as [string, string, string, number, boolean, boolean];
        const nzbId = st.nextId++;
        const nice = (name || String(content).split('/').pop() || `NZB-${nzbId}`).replace(/\.nzb$/i, '');
        groups.push({ NZBID: nzbId, NZBName: nice, Category: cat || 'tv', Status: paused ? 'PAUSED' : 'QUEUED', MaxPriority: 0, Health: 1000, live: { size: 2 * GB, done: 0, rate: 7 * MB, paused: Boolean(paused), last: Date.now() } });
        return ok(nzbId);
      }
    }
    return { version: '1.1', id, error: { name: 'JsonRpcError', code: 1, message: `Method not found: ${method}` } };
  });
  return app;
}

// ------------------------------------------------------------------ Transmission

function transmission() {
  const app = server('Transmission');
  const auth = 'Basic ' + Buffer.from('admin:demo').toString('base64');
  const SID = 'mockSession0123456789abcdef';
  const sess = { alt: false, limit: 0, limitOn: false, nextId: 20 };
  type T = { id: number; hashString: string; name: string; status: number; live: Live; error: number; errorString: string; addedDate: number; labels: string[]; prio: number; seeds: number; uploadRatio: number; up: number };
  const t0 = now();
  let torrents: T[] = [
    { id: 1, hashString: hex(101), name: 'Open.Source.Linux.Distro.2026.04-amd64.iso', status: 4, live: { size: 4.4 * GB, done: 1.9 * GB, rate: 4.2 * MB, paused: false, last: Date.now() }, error: 0, errorString: '', addedDate: t0 - 1800, labels: ['linux'], prio: 0, seeds: 23, uploadRatio: 0.12, up: 140 * 1024 },
    { id: 2, hashString: hex(102), name: 'Creative.Commons.Film.Festival.2025.1080p', status: 6, live: { size: 7.2 * GB, done: 7.2 * GB, rate: 0, paused: false, last: Date.now() }, error: 0, errorString: '', addedDate: t0 - 86400 * 3, labels: ['movies'], prio: 0, seeds: 0, uploadRatio: 1.84, up: 610 * 1024 },
    { id: 3, hashString: hex(103), name: 'Public.Domain.Audiobooks.Collection.Vol3', status: 0, live: { size: 2.1 * GB, done: 0.7 * GB, rate: 2 * MB, paused: true, last: Date.now() }, error: 0, errorString: '', addedDate: t0 - 86400, labels: [], prio: -1, seeds: 0, uploadRatio: 0, up: 0 },
    { id: 4, hashString: hex(104), name: 'Indie.Game.Soundtrack.FLAC', status: 4, live: { size: 0.8 * GB, done: 0.3 * GB, rate: 0, paused: false, last: Date.now() }, error: 2, errorString: 'Tracker gave HTTP response code 404 (Not Found)', addedDate: t0 - 7200, labels: ['music'], prio: 1, seeds: 0, uploadRatio: 0.0, up: 0 },
  ];
  const lastRate = new Map<number, number>();
  const rateOf = (t: T) => {
    let r = 0;
    if (t.status === 4 && t.error === 0) {
      r = advance(t.live, false, sess.alt ? 512 * 1024 : sess.limitOn ? sess.limit * 1000 : 0);
      if (t.live.done >= t.live.size) {
        t.status = 6;
        const id = sess.nextId++;
        setTimeout(() => torrents.push({ id, hashString: hex(700 + id), name: `Open.Data.Release.${id}.tar`, status: 4, live: { size: (0.8 + Math.random() * 2) * GB, done: 0, rate: 4 * MB, paused: false, last: Date.now() }, error: 0, errorString: '', addedDate: now(), labels: [], prio: 0, seeds: 15, uploadRatio: 0, up: 80 * 1024 }), 0);
      }
    } else t.live.last = Date.now();
    lastRate.set(t.id, r);
    return r;
  };
  const sel = (ids: unknown) => (Array.isArray(ids) ? torrents.filter((t) => ids.includes(t.id) || ids.includes(t.hashString)) : torrents);

  app.post('/transmission/rpc', async (req, reply) => {
    if (req.headers.authorization !== auth) return reply.code(401).send('<h1>401: Unauthorized</h1>');
    if (req.headers['x-transmission-session-id'] !== SID) return reply.code(409).header('X-Transmission-Session-Id', SID).send('<h1>409: Conflict</h1>');
    const { method, arguments: args = {} } = req.body as { method: string; arguments?: Record<string, unknown> };
    const ok = (a: unknown = {}) => ({ result: 'success', arguments: a });
    switch (method) {
      case 'session-get':
        return ok({ version: '4.0.6 (38c164933e)', 'rpc-version': 17, 'alt-speed-enabled': sess.alt, 'alt-speed-down': 500, 'speed-limit-down': sess.limit, 'speed-limit-down-enabled': sess.limitOn, 'speed-limit-up': 0, 'speed-limit-up-enabled': false, 'download-dir': '/downloads/complete', units: { 'speed-bytes': 1000 } });
      case 'session-set':
        if ('alt-speed-enabled' in args) sess.alt = Boolean(args['alt-speed-enabled']);
        if ('speed-limit-down' in args) sess.limit = Number(args['speed-limit-down']);
        if ('speed-limit-down-enabled' in args) sess.limitOn = Boolean(args['speed-limit-down-enabled']);
        return ok();
      case 'session-stats': {
        const rates = torrents.map((t) => ({ d: lastRate.get(t.id) ?? 0, u: t.status === 6 || t.status === 4 ? t.up : 0 }));
        return ok({ downloadSpeed: Math.round(rates.reduce((a, r) => a + r.d, 0)), uploadSpeed: rates.reduce((a, r) => a + r.u, 0), torrentCount: torrents.length, activeTorrentCount: 2, pausedTorrentCount: 1 });
      }
      case 'free-space':
        return ok({ path: args.path, 'size-bytes': 512 * GB });
      case 'torrent-get':
        return ok({
          torrents: torrents.map((t) => {
            const r = rateOf(t);
            const left = t.live.size - t.live.done;
            return {
              id: t.id,
              hashString: t.hashString,
              name: t.name,
              status: t.status,
              percentDone: t.live.done / t.live.size,
              totalSize: t.live.size,
              sizeWhenDone: t.live.size,
              leftUntilDone: left,
              rateDownload: Math.round(r),
              rateUpload: t.status === 6 || t.status === 4 ? t.up : 0,
              eta: r > 0 ? Math.round(left / r) : left === 0 ? -1 : -2,
              uploadRatio: t.uploadRatio,
              error: t.error,
              errorString: t.errorString,
              addedDate: t.addedDate,
              labels: t.labels,
              peersSendingToUs: t.status === 4 && t.error === 0 ? t.seeds : 0,
              peersGettingFromUs: t.up ? 3 : 0,
              peersConnected: t.status === 0 ? 0 : t.seeds + 4,
              bandwidthPriority: t.prio,
              metadataPercentComplete: 1,
            };
          }),
        });
      case 'torrent-stop':
        for (const t of sel(args.ids)) {
          t.status = 0;
          t.live.paused = true;
        }
        return ok();
      case 'torrent-start':
      case 'torrent-start-now':
        for (const t of sel(args.ids)) {
          t.status = t.live.done >= t.live.size ? 6 : 4;
          t.live.paused = false;
        }
        return ok();
      case 'torrent-remove': {
        const gone = new Set(sel(args.ids).map((t) => t.id));
        torrents = torrents.filter((t) => !gone.has(t.id));
        return ok();
      }
      case 'torrent-verify':
      case 'torrent-reannounce':
      case 'queue-move-top':
      case 'queue-move-bottom':
        return ok();
      case 'torrent-set':
        for (const t of sel(args.ids)) if (typeof args.bandwidthPriority === 'number') t.prio = args.bandwidthPriority;
        return ok();
      case 'torrent-add': {
        const fn = String(args.filename ?? '');
        const dn = /[?&]dn=([^&]+)/.exec(fn)?.[1];
        const name = dn ? decodeURIComponent(dn.replace(/\+/g, ' ')) : args.metainfo ? `Uploaded.torrent.${sess.nextId}` : fn.split('/').pop() || 'torrent';
        const hashString = /btih:([a-f0-9]{40})/i.exec(fn)?.[1]?.toLowerCase() ?? hex(500 + sess.nextId);
        if (torrents.some((t) => t.hashString === hashString)) return ok({ 'torrent-duplicate': { hashString, name } });
        const id = sess.nextId++;
        torrents.push({ id, hashString, name, status: args.paused ? 0 : 4, live: { size: 1.5 * GB, done: 0, rate: 3 * MB, paused: Boolean(args.paused), last: Date.now() }, error: 0, errorString: '', addedDate: now(), labels: (args.labels as string[]) ?? [], prio: 0, seeds: 12, uploadRatio: 0, up: 0 });
        return ok({ 'torrent-added': { id, hashString, name } });
      }
    }
    return { result: `method name not recognized: ${method}` };
  });
  return app;
}

// ------------------------------------------------------------------ Deluge

function deluge() {
  const app = server('Deluge');
  const COOKIE = '_session_id=mockdeluge0123456789';
  const st = { connected: false, maxDown: -1, nextId: 1 };
  type D = { hash: string; name: string; state: string; live: Live; label: string; seeds: number; peers: number; ratio: number; added: number; up: number; message: string };
  const t0 = now();
  let torrents: D[] = [
    { hash: hex(201), name: 'Community.Radio.Archive.2025.MP3', state: 'Downloading', live: { size: 1.9 * GB, done: 0.6 * GB, rate: 2.8 * MB, paused: false, last: Date.now() }, label: 'music', seeds: 9, peers: 14, ratio: 0.05, added: t0 - 2400, up: 60 * 1024, message: 'OK' },
    { hash: hex(202), name: 'Open.Data.Satellite.Imagery.Set.B', state: 'Seeding', live: { size: 11.3 * GB, done: 11.3 * GB, rate: 0, paused: false, last: Date.now() }, label: '', seeds: 0, peers: 3, ratio: 2.41, added: t0 - 86400 * 9, up: 1.1 * MB, message: 'OK' },
    { hash: hex(203), name: 'Retro.Shareware.Games.Pack', state: 'Queued', live: { size: 0.6 * GB, done: 0, rate: 1 * MB, paused: false, last: Date.now() }, label: 'games', seeds: 0, peers: 0, ratio: 0, added: t0 - 600, up: 0, message: 'OK' },
    { hash: hex(204), name: 'Lecture.Series.Physics.101.720p', state: 'Paused', live: { size: 3.3 * GB, done: 3.3 * GB, rate: 0, paused: true, last: Date.now() }, label: '', seeds: 0, peers: 0, ratio: 1.02, added: t0 - 86400 * 2, up: 0, message: 'OK' },
  ];
  const view = (t: D) => {
    let r = 0;
    if (t.state === 'Downloading') {
      r = advance(t.live, false, st.maxDown > 0 ? st.maxDown * 1024 : 0);
      if (t.live.done >= t.live.size) {
        t.state = 'Seeding';
        const n = st.nextId++;
        setTimeout(() => torrents.push({ hash: hex(800 + n), name: `Community.Mixtape.Vol${n}.FLAC`, state: 'Downloading', live: { size: (0.5 + Math.random()) * GB, done: 0, rate: 2.8 * MB, paused: false, last: Date.now() }, label: 'music', seeds: 7, peers: 9, ratio: 0, added: now(), up: 30 * 1024, message: 'OK' }), 0);
      }
    } else t.live.last = Date.now();
    const left = t.live.size - t.live.done;
    return {
      name: t.name,
      state: t.state,
      progress: (t.live.done / t.live.size) * 100,
      total_wanted: t.live.size,
      total_size: t.live.size,
      total_done: t.live.done,
      download_payload_rate: Math.round(r),
      upload_payload_rate: t.state === 'Seeding' || t.state === 'Downloading' ? t.up : 0,
      eta: r > 0 ? Math.round(left / r) : 0,
      ratio: t.ratio,
      num_seeds: t.state === 'Downloading' ? t.seeds : 0,
      num_peers: t.peers,
      time_added: t.added,
      label: t.label,
      message: t.message,
      tracker_status: 'Announce OK',
    };
  };
  const ids = (p: unknown) => (Array.isArray(p) ? (p as string[]) : [String(p)]);

  app.post('/json', async (req, reply) => {
    const { method, params = [], id } = req.body as { method: string; params?: unknown[]; id: number };
    const ok = (result: unknown) => ({ id, result, error: null });
    if (method === 'auth.login') {
      if (params[0] !== 'demo') return ok(false);
      reply.header('Set-Cookie', `${COOKIE}; Path=/json`);
      return ok(true);
    }
    if (!String(req.headers.cookie ?? '').includes(COOKIE)) return { id, result: null, error: { message: 'Not authenticated', code: 1 } };
    switch (method) {
      case 'web.connected':
        return ok(st.connected);
      case 'web.get_hosts':
        return ok([['a1b2c3d4e5', '127.0.0.1', 58846, 'localclient']]);
      case 'web.connect':
        st.connected = true;
        return ok(null);
      case 'daemon.info':
        return ok('2.1.1');
      case 'web.update_ui': {
        if (!st.connected) return ok({ connected: false, torrents: null, filters: null, stats: {} });
        const tor = Object.fromEntries(torrents.map((t) => [t.hash, view(t)]));
        const down = Object.values(tor).reduce((a, t) => a + t.download_payload_rate, 0);
        const up = Object.values(tor).reduce((a, t) => a + t.upload_payload_rate, 0);
        return ok({ connected: true, torrents: tor, filters: {}, stats: { download_rate: down, upload_rate: up, max_download: st.maxDown, max_upload: -1, num_connections: 31, free_space: 1.2 * 1024 * GB, has_incoming_connections: true } });
      }
      case 'core.pause_torrents':
      case 'core.pause_torrent':
        for (const t of torrents) if (ids(params[0]).includes(t.hash)) {
          t.state = 'Paused';
          t.live.paused = true;
        }
        return ok(null);
      case 'core.resume_torrents':
      case 'core.resume_torrent':
        for (const t of torrents) if (ids(params[0]).includes(t.hash)) {
          t.state = t.live.done >= t.live.size ? 'Seeding' : 'Downloading';
          t.live.paused = false;
        }
        return ok(null);
      case 'core.remove_torrent':
        torrents = torrents.filter((t) => t.hash !== params[0]);
        return ok(true);
      case 'core.force_recheck':
      case 'core.force_reannounce':
      case 'core.queue_top':
      case 'core.queue_bottom':
        return ok(null);
      case 'core.set_config': {
        const cfg = params[0] as { max_download_speed?: number };
        if (cfg.max_download_speed !== undefined) st.maxDown = cfg.max_download_speed;
        return ok(null);
      }
      case 'core.add_torrent_magnet':
      case 'core.add_torrent_url':
      case 'core.add_torrent_file': {
        const src = String(params[0] ?? '');
        const dn = /[?&]dn=([^&]+)/.exec(src)?.[1];
        const hash = /btih:([a-f0-9]{40})/i.exec(src)?.[1]?.toLowerCase() ?? hex(600 + st.nextId++);
        const opts = (params[method === 'core.add_torrent_file' ? 2 : 1] ?? {}) as { add_paused?: boolean };
        const name = dn ? decodeURIComponent(dn.replace(/\+/g, ' ')) : src.split('/').pop()?.replace(/\.torrent$/, '') || 'torrent';
        torrents.push({ hash, name, state: opts.add_paused ? 'Paused' : 'Downloading', live: { size: 1.1 * GB, done: 0, rate: 2 * MB, paused: Boolean(opts.add_paused), last: Date.now() }, label: '', seeds: 6, peers: 8, ratio: 0, added: now(), up: 0, message: 'OK' });
        return ok(hash);
      }
    }
    return { id, result: null, error: { message: `Unknown method ${method}`, code: 2 } };
  });
  return app;
}

export async function start(host: string): Promise<void> {
  const servers: Array<[string, FastifyInstance, number]> = [
    ['SABnzbd', sabnzbd(), 21080],
    ['NZBGet', nzbget(), 21067],
    ['Transmission', transmission(), 21091],
    ['Deluge', deluge(), 21012],
  ];
  for (const [name, app, port] of servers) {
    await app.listen({ port, host });
    console.log(`mock ${name.padEnd(12)} http://${host}:${port}`);
  }
}
