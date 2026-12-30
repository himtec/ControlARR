// Fictional demo data. No real titles.
import type { Episode, EpisodeFile, Movie, Release, Series } from '@controlarr/shared';

const SERIES_TITLES = [
  ['The Glass Orbit', 'Nebula+', 'continuing'],
  ['Harbor Lights', 'Channel 9', 'continuing'],
  ['Northbound', 'Streamline', 'ended'],
  ['Copper & Pine', 'Nebula+', 'continuing'],
  ['Signal Fire', 'Arcwave', 'continuing'],
  ['Midnight Kitchen', 'Taste TV', 'ended'],
  ['Atlas Protocol', 'Arcwave', 'continuing'],
  ['Quiet Valley', 'Channel 9', 'ended'],
  ['The Long Tide', 'Streamline', 'continuing'],
  ['Paper Tigers', 'Nebula+', 'ended'],
  ['Neon Fields', 'Arcwave', 'continuing'],
  ['Ridge Line', 'Outback One', 'continuing'],
  ['Static Bloom', 'Streamline', 'upcoming'],
  ['Iron Meridian', 'Channel 9', 'ended'],
  ['Lantern Street', 'Taste TV', 'continuing'],
  ['Deep Current', 'Outback One', 'continuing'],
] as const;

const MOVIE_TITLES = [
  'Saltwater Kings',
  'The Ninth Lantern',
  'Echo Basin',
  'Velvet Hour',
  'Last Train to Arden',
  'Coldwater',
  'Moonlit Divide',
  'Brass Horizon',
  'The Cartographer',
  'Small Fires',
  'Hollow Peak',
  'Starling',
  'Red Desert Road',
  'A Quiet Engine',
  'Glasshouse',
  'Tidewater',
  'The Orchard Thief',
  'Kite Season',
  'Northern Static',
  'Summer of Wires',
];

const GENRES = ['Drama', 'Thriller', 'Comedy', 'Sci-Fi', 'Mystery', 'Adventure', 'Crime', 'Animation'];
const QUALITIES = [
  { id: 3, name: 'WEBDL-1080p', resolution: 1080 },
  { id: 7, name: 'Bluray-1080p', resolution: 1080 },
  { id: 4, name: 'HDTV-720p', resolution: 720 },
  { id: 18, name: 'WEBDL-2160p', resolution: 2160 },
];

const DAY = 86400_000;
const iso = (t: number) => new Date(t).toISOString();
const dateOnly = (t: number) => iso(t).slice(0, 10);

let seed = 42;
const rand = () => {
  seed = (seed * 16807) % 2147483647;
  return (seed - 1) / 2147483646;
};
const pick = <T>(a: readonly T[]) => a[Math.floor(rand() * a.length)];

function images(kind: 'series' | 'movie', id: number) {
  return [
    { coverType: 'poster', url: `/MediaCover/${id}/poster.jpg?lastWrite=1`, remoteUrl: `/MediaCover/${id}/poster.jpg` },
    { coverType: 'fanart', url: `/MediaCover/${id}/fanart.jpg?lastWrite=1`, remoteUrl: `/MediaCover/${id}/fanart.jpg` },
  ].map((i) => ({ ...i, coverType: i.coverType, key: `${kind}-${id}` }));
}

function mediaFile(id: number, size: number, q = pick(QUALITIES)): EpisodeFile {
  return {
    id,
    size,
    quality: { quality: q },
    relativePath: `file-${id}.mkv`,
    dateAdded: iso(Date.now() - rand() * 60 * DAY),
    mediaInfo: {
      videoCodec: pick(['x264', 'x265', 'h264']),
      audioCodec: pick(['EAC3', 'AAC', 'DTS', 'TrueHD']),
      audioChannels: pick([2, 5.1, 7.1]),
      resolution: q.resolution === 2160 ? '3840x2160' : q.resolution === 1080 ? '1920x1080' : '1280x720',
      audioLanguages: 'English',
      subtitles: pick(['English', 'English/Spanish', '']),
      videoDynamicRangeType: q.resolution === 2160 ? 'HDR10' : '',
    },
  };
}

export interface Db {
  series: Series[];
  episodes: Episode[];
  episodeFiles: EpisodeFile[];
  movies: Movie[];
  nextId: number;
}

export function buildDb(): Db {
  const now = Date.now();
  const series: Series[] = [];
  const episodes: Episode[] = [];
  const episodeFiles: EpisodeFile[] = [];
  let epId = 1000;
  let fileId = 5000;

  SERIES_TITLES.forEach(([title, network, status], idx) => {
    const id = idx + 1;
    const seasonsCount = status === 'upcoming' ? 1 : 1 + (idx % 3) + (idx % 2);
    const year = 2016 + (idx % 9);
    const s: Series = {
      id,
      title,
      sortTitle: title.toLowerCase().replace(/^the /, ''),
      year,
      status,
      overview: `${title} follows an unlikely crew as small decisions ripple into big consequences. A fictional series used for the ControlARR demo.`,
      network,
      runtime: 42 + (idx % 3) * 8,
      certification: pick(['TV-14', 'TV-MA', 'TV-PG']),
      images: images('series', id),
      seasons: [],
      monitored: idx % 7 !== 3,
      qualityProfileId: 1 + (idx % 2),
      path: `/data/media/tv/${title}`,
      rootFolderPath: '/data/media/tv',
      genres: [pick(GENRES), pick(GENRES)].filter((g, i, a) => a.indexOf(g) === i),
      ratings: { value: Math.round((6.5 + rand() * 3) * 10) / 10, votes: Math.round(rand() * 5000) },
      added: iso(now - (60 + idx * 20) * DAY),
      seriesType: 'standard',
      seasonFolder: true,
      tags: [],
      tvdbId: 900000 + id,
    };
    for (let sn = 1; sn <= seasonsCount; sn++) {
      const isLast = sn === seasonsCount;
      const epCount = 8;
      let files = 0;
      let size = 0;
      for (let en = 1; en <= epCount; en++) {
        // Last season of continuing shows straddles today so the calendar has entries.
        let air: number;
        if (status === 'upcoming') air = now + (en * 7 - 3) * DAY + idx * 3600_000;
        else if (isLast && status === 'continuing') air = now + ((en - 5) * 7 + (idx % 6)) * DAY + 20 * 3600_000;
        else air = now - ((seasonsCount - sn + 1) * 365 - en * 7) * DAY;
        const aired = air < now;
        const hasFile = aired && !(isLast && en === 4 && idx % 3 === 0) && !(idx === 4 && sn === 1 && en === 2);
        const ep: Episode = {
          id: epId++,
          seriesId: id,
          seasonNumber: sn,
          episodeNumber: en,
          title: pick(['Pilot', 'Undertow', 'The Ask', 'Crossings', 'Second Light', 'Ghost Signal', 'Open Water', 'The Ledger', 'Blind Spot', 'Homecoming']) + (en > 1 ? ` (${en})` : ''),
          airDate: dateOnly(air),
          airDateUtc: iso(air),
          overview: 'Plans shift when an old contact resurfaces with a proposal nobody can refuse.',
          hasFile,
          monitored: s.monitored,
        };
        if (hasFile) {
          const f = mediaFile(fileId++, Math.round((1.2 + rand() * 2.5) * 1024 ** 3));
          episodeFiles.push(f);
          ep.episodeFileId = f.id;
          files++;
          size += f.size;
        }
        episodes.push(ep);
      }
      const aired = episodes.filter((e) => e.seriesId === id && e.seasonNumber === sn && new Date(e.airDateUtc!).getTime() < now).length;
      s.seasons.push({
        seasonNumber: sn,
        monitored: s.monitored,
        statistics: {
          episodeFileCount: files,
          episodeCount: aired,
          totalEpisodeCount: epCount,
          sizeOnDisk: size,
          percentOfEpisodes: aired ? (files / aired) * 100 : 0,
        },
      });
    }
    const st = s.seasons.reduce(
      (a, x) => ({
        episodeFileCount: a.episodeFileCount + x.statistics!.episodeFileCount,
        episodeCount: a.episodeCount + x.statistics!.episodeCount,
        totalEpisodeCount: a.totalEpisodeCount + x.statistics!.totalEpisodeCount,
        sizeOnDisk: a.sizeOnDisk + x.statistics!.sizeOnDisk,
      }),
      { episodeFileCount: 0, episodeCount: 0, totalEpisodeCount: 0, sizeOnDisk: 0 },
    );
    s.statistics = { ...st, seasonCount: seasonsCount, percentOfEpisodes: st.episodeCount ? (st.episodeFileCount / st.episodeCount) * 100 : 0 };
    const future = episodes.filter((e) => e.seriesId === id && new Date(e.airDateUtc!).getTime() > now).sort((a, b) => a.airDateUtc!.localeCompare(b.airDateUtc!));
    if (future[0]) s.nextAiring = future[0].airDateUtc;
    series.push(s);
  });

  const movies: Movie[] = MOVIE_TITLES.map((title, idx) => {
    const id = idx + 1;
    const upcoming = idx % 6 === 5;
    const released = now - (30 + idx * 40) * DAY;
    const digital = upcoming ? now + (2 + idx) * DAY : released + 90 * DAY;
    const hasFile = !upcoming && idx % 5 !== 2;
    const q = pick(QUALITIES);
    const m: Movie = {
      id,
      title,
      sortTitle: title.toLowerCase().replace(/^(the|a) /, ''),
      year: new Date(released).getFullYear() - (idx % 4),
      overview: `In ${title}, a determined outsider stumbles onto a secret that changes everything. A fictional film used for the ControlARR demo.`,
      studio: pick(['Northlight Pictures', 'Blue Kettle', 'Harbor Films', 'Sixth Street']),
      runtime: 92 + (idx % 5) * 11,
      certification: pick(['PG', 'M', 'MA15+', 'PG-13', 'R']),
      images: images('movie', id),
      monitored: idx % 8 !== 6,
      hasFile,
      isAvailable: !upcoming,
      status: upcoming ? 'inCinemas' : 'released',
      qualityProfileId: 1 + (idx % 2),
      path: `/data/media/movies/${title}`,
      rootFolderPath: '/data/media/movies',
      genres: [pick(GENRES), pick(GENRES)].filter((g, i, a) => a.indexOf(g) === i),
      ratings: { imdb: { value: Math.round((5.8 + rand() * 3.5) * 10) / 10 }, tmdb: { value: Math.round((6 + rand() * 3) * 10) / 10 } },
      added: iso(now - (10 + idx * 9) * DAY),
      inCinemas: iso(released),
      digitalRelease: iso(digital),
      physicalRelease: iso(digital + 30 * DAY),
      tmdbId: 800000 + id,
      minimumAvailability: 'released',
      tags: [],
    };
    if (hasFile) {
      const f = mediaFile(9000 + id, Math.round((4 + rand() * 18) * 1024 ** 3), q);
      m.movieFile = f;
      m.sizeOnDisk = f.size;
    } else m.sizeOnDisk = 0;
    return m;
  });

  return { series, episodes, episodeFiles, movies, nextId: 100 };
}

export function makeReleases(kind: 'tv' | 'movie', title: string): Release[] {
  const groups = ['NTb', 'FLUX', 'SPARKS', 'GalaxyRG', 'playWEB', 'EDITH', 'QxR'];
  const indexers = [
    { id: 1, name: 'NewsHarbor', protocol: 'usenet' },
    { id: 2, name: 'Tidepool', protocol: 'torrent' },
    { id: 3, name: 'Ironwood', protocol: 'torrent' },
    { id: 4, name: 'SlowPost', protocol: 'usenet' },
    { id: 5, name: 'OpenTracker', protocol: 'torrent' },
  ];
  const slug = title.replace(/[^a-z0-9]+/gi, '.');
  return Array.from({ length: 14 }, (_, i) => {
    const q = QUALITIES[i % QUALITIES.length];
    const idx = indexers[i % indexers.length];
    const sizeGb = q.resolution === 2160 ? 12 + rand() * 30 : q.resolution === 1080 ? 1.5 + rand() * 8 : 0.7 + rand() * 1.5;
    const rejections: string[] = [];
    if (q.resolution === 2160) rejections.push('Quality WEBDL-2160p is not wanted in profile');
    if (i % 6 === 4) rejections.push(`Size (${sizeGb.toFixed(1)} GB) is larger than the maximum allowed for this quality`);
    if (idx.protocol === 'torrent' && i % 7 === 3) rejections.push('Not enough seeders (1), minimum is 3');
    return {
      guid: `${kind}-${slug}-${i}`,
      title: `${slug}.${kind === 'tv' ? 'S01E04.' : ''}${q.resolution}p.${q.name.startsWith('Bluray') ? 'BluRay' : 'WEB-DL'}.${pick(['DDP5.1', 'AAC2.0', 'Atmos'])}.${pick(['H.264', 'H.265'])}-${groups[i % groups.length]}`,
      quality: { quality: q },
      size: Math.round(sizeGb * 1024 ** 3),
      age: Math.floor(rand() * 400),
      ageHours: rand() * 9000,
      indexer: idx.name,
      indexerId: idx.id,
      protocol: idx.protocol,
      seeders: idx.protocol === 'torrent' ? (i % 7 === 3 ? 1 : Math.floor(rand() * 400) + 3) : undefined,
      leechers: idx.protocol === 'torrent' ? Math.floor(rand() * 60) : undefined,
      approved: rejections.length === 0,
      rejected: rejections.length > 0,
      rejections,
      customFormatScore: [0, 50, 150, -10000, 25][i % 5],
      languages: [{ name: 'English' }],
      downloadAllowed: true,
    };
  });
}

export function lookupResults(kind: 'tv' | 'movie', term: string) {
  const base = ['Aurora Station', 'The Salt Road', 'Kingfisher', 'Night Ferry', 'Wild Acre', 'Bright Static'];
  const t = term.trim().toLowerCase();
  const list = base.filter((b) => !t || b.toLowerCase().includes(t) || t.length < 3);
  const names = list.length ? list : [term.replace(/\b\w/g, (c) => c.toUpperCase()), `${term} Returns`];
  return names.map((title, i) => ({
    title,
    year: 2018 + i,
    overview: `${title}: a fictional ${kind === 'tv' ? 'series' : 'film'} found through the demo lookup.`,
    images: [{ coverType: 'poster', remoteUrl: `/MediaCover/lookup-${i}/poster.jpg` }],
    remotePoster: `/MediaCover/lookup-${i}/poster.jpg`,
    ...(kind === 'tv'
      ? { tvdbId: 700000 + i, status: 'continuing', network: 'Demo TV', seasons: [{ seasonNumber: 1, monitored: true }, { seasonNumber: 2, monitored: true }], seriesType: 'standard' }
      : { tmdbId: 600000 + i, status: 'released', studio: 'Demo Pictures', runtime: 101 }),
  }));
}

export function posterSvg(key: string, title: string, wide: boolean): string {
  let h = 0;
  for (const c of key + title) h = (h * 31 + c.charCodeAt(0)) % 360;
  const w = wide ? 1280 : 500;
  const ht = wide ? 720 : 750;
  const words = title.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w0 of words) {
    if ((cur + ' ' + w0).trim().length > 12 && cur) {
      lines.push(cur);
      cur = w0;
    } else cur = (cur + ' ' + w0).trim();
  }
  if (cur) lines.push(cur);
  const text = wide
    ? ''
    : lines
        .map((l, i) => `<text x="40" y="${560 + i * 56}" font-family="Inter,Arial,sans-serif" font-size="50" font-weight="800" fill="#fff">${l.replace(/&/g, '&amp;')}</text>`)
        .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${ht}" viewBox="0 0 ${w} ${ht}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${h},55%,38%)"/><stop offset="1" stop-color="hsl(${(h + 60) % 360},60%,14%)"/></linearGradient>
<radialGradient id="r" cx="0.75" cy="0.25" r="0.6"><stop offset="0" stop-color="hsl(${(h + 30) % 360},80%,70%)" stop-opacity=".55"/><stop offset="1" stop-color="#000" stop-opacity="0"/></radialGradient></defs>
<rect width="100%" height="100%" fill="url(#g)"/><rect width="100%" height="100%" fill="url(#r)"/>
<circle cx="${wide ? 980 : 360}" cy="${wide ? 220 : 210}" r="${wide ? 160 : 110}" fill="none" stroke="#fff" stroke-opacity=".18" stroke-width="18"/>
${text}</svg>`;
}
