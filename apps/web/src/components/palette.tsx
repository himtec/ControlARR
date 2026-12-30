import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router';
import { useQueries } from '@tanstack/react-query';
import clsx from 'clsx';
import { ArrowRight, CornerDownLeft, Inbox, Pause, Play, Plus, Radar, Search, Snail, type LucideIcon } from 'lucide-react';
import type { Artist, Author, InstancePublic, Movie, Series } from '@controlarr/shared';
import { abs, api, errorText, svc } from '../lib/api';
import { coverUrl, useInstancesOf } from '../lib/instances';
import { useAgent } from '../lib/containers';
import { qbitAction } from '../lib/qbit';
import { toast } from './toast';
import { featureNav } from '../features/registry';

interface Cmd {
  id: string;
  group: 'Library' | 'Actions' | 'Go to';
  title: string;
  sub?: string;
  icon?: LucideIcon;
  image?: string;
  run: () => void;
}

let openPalette: () => void = () => {};
export const showPalette = () => openPalette();

const PAGES: Array<[string, string]> = [
  ['Home', '/'],
  ['Library', '/library'],
  ['Calendar', '/calendar'],
  ['Downloads', '/downloads'],
  ['VPN', '/vpn'],
  ['Indexers (Prowlarr)', '/indexers'],
  ['Now playing', '/media'],
  ['Homelab (Proxmox)', '/homelab'],
  ['Advisor', '/advisor'],
  ['Containers', '/containers'],
  ['Health', '/health'],
  ['Activity', '/activity'],
  ['Settings', '/settings'],
];

/** Library list per *arr type: query cache key (shared with the Library pages), API path, detail route. */
const LIB = {
  sonarr: { key: 'series', path: '/api/v3/series', route: 'series' },
  radarr: { key: 'movies', path: '/api/v3/movie', route: 'movie' },
  lidarr: { key: 'artists', path: '/api/v1/artist', route: 'artist' },
  readarr: { key: 'authors', path: '/api/v1/author', route: 'author' },
} as const;

/** Global search + quick actions. Opens with Ctrl/⌘ K or the search button in the top bar. */
export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const nav = useNavigate();
  const arrs = useInstancesOf('sonarr', 'radarr', 'lidarr', 'readarr').list;
  const qbit = useInstancesOf('qbittorrent').list[0];
  const prowlarr = useInstancesOf('prowlarr').list[0];
  const seerr = useInstancesOf('overseerr', 'jellyseerr').list[0];
  const helper = useAgent();

  openPalette = () => setOpen(true);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (open) {
      setQ('');
      setSel(0);
      setTimeout(() => input.current?.focus(), 10);
    }
  }, [open]);

  // Library lists are usually already cached by the Library pages.
  const lists = useQueries({
    queries: arrs.map((i) => ({
      queryKey: [i.id, LIB[i.type as keyof typeof LIB].key],
      queryFn: () => api<Array<Series | Movie | Artist | Author>>(svc(i.id, LIB[i.type as keyof typeof LIB].path)),
      staleTime: 60_000,
      enabled: open,
    })),
  });

  const go = (to: string) => {
    setOpen(false);
    nav(to);
  };
  const act = (label: string, fn: () => Promise<unknown>) => () => {
    setOpen(false);
    fn().then(() => toast.ok(label), (e) => toast.err(errorText(e)));
  };

  const cmds = useMemo(() => {
    const term = q.trim().toLowerCase();
    const out: Cmd[] = [];
    if (term.length >= 2) {
      arrs.forEach((inst: InstancePublic, k) => {
        const items = (lists[k]?.data ?? []) as Array<Series & Movie & Artist & Author>;
        for (const it of items) {
          const name = it.title ?? it.artistName ?? it.authorName;
          if (!name?.toLowerCase().includes(term)) continue;
          const kind = LIB[inst.type as keyof typeof LIB].route;
          out.push({ id: `${inst.id}-${it.id}`, group: 'Library', title: name, sub: `${inst.name}${it.year ? ` · ${it.year}` : ''}`, image: coverUrl(inst, it.images, 'poster', 250), run: () => go(`/library/${inst.id}/${kind}/${it.id}`) });
          if (out.length > 12) break;
        }
      });
      if (prowlarr) out.push({ id: 'search-idx', group: 'Actions', title: `Search indexers for “${q.trim()}”`, icon: Radar, run: () => go(`/indexers/${prowlarr.id}?q=${encodeURIComponent(q.trim())}`) });
      if (seerr) out.push({ id: 'request', group: 'Actions', title: `Request “${q.trim()}” in ${seerr.name}`, icon: Inbox, run: () => go(`/requests/${seerr.id}/discover?q=${encodeURIComponent(q.trim())}`) });
      for (const inst of arrs) out.push({ id: `add-${inst.id}`, group: 'Actions', title: `Add “${q.trim()}” to ${inst.name}`, icon: Plus, run: () => go(`/library/${inst.id}/add?term=${encodeURIComponent(q.trim())}`) });
    }
    if (qbit) {
      out.push({ id: 'pause', group: 'Actions', title: 'Pause all torrents', icon: Pause, run: act('All torrents paused', () => qbitAction(qbit.id, 'stop', 'all')) });
      out.push({ id: 'resume', group: 'Actions', title: 'Resume all torrents', icon: Play, run: act('All torrents resumed', () => qbitAction(qbit.id, 'start', 'all')) });
      out.push({ id: 'alt', group: 'Actions', title: 'Toggle alternative speed limits', icon: Snail, run: act('Speed limit mode toggled', () => api(svc(qbit.id, '/api/v2/transfer/toggleSpeedLimitsMode'), { form: {} })) });
    }
    for (const [label, to] of [...PAGES.filter(([, t]) => t !== '/containers' || helper), ...featureNav.map((n) => [n.label, n.to] as [string, string])]) out.push({ id: `go-${to}`, group: 'Go to', title: label, icon: ArrowRight, run: () => go(to) });
    return term ? out.filter((c) => c.group !== 'Go to' || c.title.toLowerCase().includes(term)).filter((c) => c.group === 'Library' || c.id.startsWith('add-') || c.id === 'search-idx' || c.id === 'request' || c.title.toLowerCase().includes(term)) : out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, arrs, qbit, prowlarr, seerr, helper, ...lists.map((l) => l.dataUpdatedAt)]);

  useEffect(() => setSel(0), [q]);
  if (!open) return null;

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSel((s) => Math.min(s + 1, cmds.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSel((s) => Math.max(s - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      cmds[sel]?.run();
    } else if (e.key === 'Escape') setOpen(false);
  };

  let lastGroup = '';
  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-start justify-center p-3 pt-[8vh]" role="dialog" aria-modal="true" aria-label="Search">
      <div className="animate-fade-in absolute inset-0 bg-[var(--scrim)]" onClick={() => setOpen(false)} />
      <div className="animate-pop-in relative flex max-h-[75dvh] w-full max-w-xl flex-col overflow-hidden rounded-[var(--radius-sheet)] border border-line-strong bg-surface shadow-[var(--shadow)]">
        <div className="flex items-center gap-3 border-b border-line px-4">
          <Search className="size-5 text-fg-3" aria-hidden />
          <input
            ref={input}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKey}
            placeholder="Search library, run an action, jump to a page…"
            className="h-14 flex-1 bg-transparent text-[15px] outline-none placeholder:text-fg-3"
            aria-label="Search"
          />
          <kbd className="hidden rounded border border-line px-1.5 py-0.5 font-mono text-[11px] text-fg-3 sm:block">Esc</kbd>
        </div>
        <div className="overflow-y-auto p-2">
          {cmds.length === 0 && <p className="p-6 text-center text-sm text-fg-3">No matches.</p>}
          {cmds.map((c, i) => {
            const header = c.group !== lastGroup ? c.group : null;
            lastGroup = c.group;
            const Icon = c.icon;
            return (
              <div key={c.id}>
                {header && <div className="px-3 pt-3 pb-1 text-[11px] font-semibold tracking-wide text-fg-3 uppercase">{header}</div>}
                <button
                  onMouseEnter={() => setSel(i)}
                  onClick={c.run}
                  className={clsx('flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left', i === sel ? 'bg-accent/15' : 'hover:bg-raised')}
                >
                  {c.image ? (
                    <img src={abs(c.image)} alt="" className="h-10 w-7 shrink-0 rounded object-cover" />
                  ) : Icon ? (
                    <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-raised text-fg-2">
                      <Icon className="size-4" aria-hidden />
                    </span>
                  ) : null}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{c.title}</span>
                    {c.sub && <span className="block truncate text-[12px] text-fg-3">{c.sub}</span>}
                  </span>
                  {i === sel && <CornerDownLeft className="size-4 text-fg-3" aria-hidden />}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>,
    document.body,
  );
}
