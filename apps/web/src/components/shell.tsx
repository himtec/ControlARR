import { useEffect, useRef, useState, type ReactNode } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { Bell, Download, House, Library, Settings, ShieldCheck, WifiOff, ArrowLeft, LayoutGrid, Search, CalendarDays, Radar, MonitorPlay, Container, HeartPulse, Activity, Server, Sparkles } from 'lucide-react';
import { showPalette } from './palette';
import { featureNav } from '../features/registry';
import { useAgent } from '../lib/containers';
import { useInstances } from '../lib/instances';
import type { AppEvent } from '@controlarr/shared';
import { api } from '../lib/api';
import { useSettings } from '../lib/settings';
import { time } from '../lib/format';

/** Phone bottom tabs. */
const NAV = [
  { to: '/', label: 'Home', icon: House, end: true },
  { to: '/library', label: 'Library', icon: Library },
  { to: '/downloads', label: 'Downloads', icon: Download },
  { to: '/vpn', label: 'VPN', icon: ShieldCheck },
  { to: '/more', label: 'More', icon: LayoutGrid },
];

/** Desktop sidebar: everything, one click away. */
const SIDEBAR = [
  { to: '/', label: 'Home', icon: House, end: true },
  { to: '/library', label: 'Library', icon: Library },
  { to: '/calendar', label: 'Calendar', icon: CalendarDays },
  { to: '/downloads', label: 'Downloads', icon: Download },
  { to: '/vpn', label: 'VPN', icon: ShieldCheck },
  { to: '/indexers', label: 'Indexers', icon: Radar },
  { to: '/media', label: 'Now playing', icon: MonitorPlay },
  { to: '/homelab', label: 'Homelab', icon: Server },
  { to: '/containers', label: 'Containers', icon: Container },
  { to: '/advisor', label: 'Advisor', icon: Sparkles },
  { to: '/health', label: 'Health', icon: HeartPulse },
  { to: '/activity', label: 'Activity', icon: Activity },
  { to: '/settings', label: 'Settings', icon: Settings },
];

const MORE_PATHS_CORE = ['/more', '/calendar', '/indexers', '/media', '/containers', '/health', '/activity', '/settings', '/homelab', '/advisor'];

/** Tracks whether the gateway answers; remembers since when it has been unreachable. */
function useGatewayStatus() {
  const since = useRef<number | null>(null);
  const q = useQuery({
    queryKey: ['gateway-health'],
    queryFn: () => api<{ ok: boolean; version: string }>('/api/health'),
    refetchInterval: 10_000,
    retry: 1,
    meta: { persist: false },
  });
  if (q.isError && since.current === null) since.current = Date.now();
  if (q.isSuccess && !q.isFetching) since.current = null;
  return { offline: q.isError, since: since.current, version: q.data?.version };
}

export function useEvents() {
  return useQuery({ queryKey: ['events'], queryFn: () => api<AppEvent[]>('/api/events?limit=100'), refetchInterval: 15_000 });
}

function Logo({ compact }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-2.5">
      <img src="/icon.svg" alt="" className="size-8 rounded-[10px]" />
      {!compact && (
        <div className="leading-tight">
          <div className="text-[15px] font-bold tracking-tight">ControlARR</div>
          <div className="text-[11px] font-medium text-fg-3">Launch control</div>
        </div>
      )}
    </div>
  );
}

function BellButton() {
  const { data } = useEvents();
  const seen = useSettings((s) => s.eventsSeenAt);
  const unread = (data ?? []).filter((e) => e.ts > seen && e.severity !== 'info').length;
  return (
    <NavLink
      to="/activity"
      aria-label={`Activity${unread ? `, ${unread} new` : ''}`}
      className="press relative grid size-10 place-items-center rounded-xl text-fg-2 hover:bg-raised hover:text-fg"
    >
      <Bell className="size-[19px]" />
      {unread > 0 && (
        <span className="tabular absolute top-1 right-1 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-err px-1 text-[10px] font-bold text-white">
          {unread > 9 ? '9+' : unread}
        </span>
      )}
    </NavLink>
  );
}

export function TopBar({ title, back, actions }: { title?: ReactNode; back?: boolean | string; actions?: ReactNode }) {
  const nav = useNavigate();
  return (
    <header className="glass pt-safe sticky top-0 z-30 border-b border-line lg:border-none lg:bg-transparent lg:backdrop-blur-none">
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-2 px-4 lg:h-16 lg:px-8">
        {back ? (
          <button
            onClick={() => (typeof back === 'string' ? nav(back, { viewTransition: true }) : history.length > 1 ? nav(-1) : nav('/'))}
            aria-label="Back"
            className="press -ml-2 grid size-10 place-items-center rounded-xl text-fg-2 hover:bg-raised hover:text-fg"
          >
            <ArrowLeft className="size-5" />
          </button>
        ) : (
          <div className="lg:hidden">
            <Logo compact />
          </div>
        )}
        <h1 className="min-w-0 flex-1 truncate text-[17px] font-semibold tracking-tight lg:text-[22px]">{title}</h1>
        <div className="flex items-center gap-1">
          {actions}
          <button onClick={showPalette} aria-label="Search (Ctrl K)" title="Search (Ctrl K)" className="press grid size-10 place-items-center rounded-xl text-fg-2 hover:bg-raised hover:text-fg">
            <Search className="size-[19px]" />
          </button>
          <BellButton />
        </div>
      </div>
    </header>
  );
}

function OfflineBanner() {
  const { offline, since } = useGatewayStatus();
  const [, force] = useState(0);
  useEffect(() => {
    if (!offline) return;
    const t = setInterval(() => force((x) => x + 1), 30_000);
    return () => clearInterval(t);
  }, [offline]);
  if (!offline) return null;
  return (
    <div role="alert" className="sticky top-0 z-40 flex items-center justify-center gap-2 border-b border-err/40 bg-err/15 px-4 py-2 text-[13px] font-medium text-err">
      <WifiOff className="size-4" aria-hidden />
      <span>
        ■ Server unreachable{since ? ` since ${time(since)}` : ''} — showing last known data
      </span>
    </div>
  );
}

export function Shell() {
  const loc = useLocation();
  const { data: instances } = useInstances();
  const types = new Set((instances ?? []).filter((i) => i.enabled).map((i) => i.type));
  const extra = featureNav.filter((n) => !n.types || n.types.some((t) => types.has(t))).map((n) => ({ to: n.to, label: n.label, icon: n.icon, end: false }));
  const helper = useAgent();
  // Feature pages go before Activity/Settings. Containers only shows while container control is on.
  const sidebar = [...SIDEBAR.slice(0, -2), ...extra, ...SIDEBAR.slice(-2)].filter((n) => n.to !== '/containers' || helper);
  useEffect(() => {
    window.scrollTo({ top: 0 });
  }, [loc.pathname]);

  return (
    <div className="min-h-dvh lg:flex">
      {/* Desktop sidebar */}
      <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col border-r border-line px-4 py-6 lg:flex">
        <div className="px-2">
          <Logo />
        </div>
        <nav className="mt-8 flex flex-col gap-0.5 overflow-y-auto">
          {sidebar.map(({ to, label, icon: Icon, end }) => (
            <NavLink
              key={to}
              to={to}
              end={end}
              className={({ isActive }) =>
                clsx(
                  'press flex h-10 items-center gap-3 rounded-xl px-3 text-[14px] font-medium',
                  isActive ? 'bg-accent/15 text-fg' : 'text-fg-2 hover:bg-raised hover:text-fg',
                )
              }
            >
              {({ isActive }) => (
                <>
                  <Icon className={clsx('size-[19px]', isActive && 'text-accent')} aria-hidden />
                  {label}
                </>
              )}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto px-3 text-[12px] text-fg-3">
          <kbd className="rounded border border-line px-1.5 py-0.5 font-mono">Ctrl K</kbd> search ·{' '}
          <kbd className="rounded border border-line px-1.5 py-0.5 font-mono">g</kbd> then h/l/d/v
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        <OfflineBanner />
        <main className="pb-[calc(88px+env(safe-area-inset-bottom))] lg:pb-10">
          <Outlet />
        </main>
      </div>

      {/* Phone bottom tab bar */}
      <nav className="pb-safe fixed inset-x-0 bottom-0 z-40 border-t border-line bg-surface/95 backdrop-blur-xl lg:hidden" aria-label="Main">
        <div className="mx-auto grid h-[64px] max-w-lg grid-cols-5">
          {NAV.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end} className="press flex flex-col items-center justify-center gap-1">
              {({ isActive: active }) => {
                const isActive = active || (to === '/more' && [...MORE_PATHS_CORE, ...featureNav.map((n) => n.to)].some((p) => loc.pathname.startsWith(p)));
                return (
                <>
                  <span className={clsx('grid h-8 w-14 place-items-center rounded-full transition-colors', isActive && 'bg-accent/18')}>
                    <Icon className={clsx('size-[21px]', isActive ? 'text-accent' : 'text-fg-3')} strokeWidth={isActive ? 2.3 : 2} aria-hidden />
                  </span>
                  <span className={clsx('text-[11px] font-medium', isActive ? 'text-fg' : 'text-fg-3')}>{label}</span>
                </>
                );
              }}
            </NavLink>
          ))}
        </div>
      </nav>
    </div>
  );
}

export function Page({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={clsx('mx-auto max-w-6xl px-4 pt-4 lg:px-8', className)}>{children}</div>;
}
