// Feature module: the Android app (Capacitor). Registers routes, nav and widgets via ./registry.
//
// - <NativeGate> (mounted in main.tsx) shows the first-run "Connect" screen, wires share intents,
//   foreground notifications and the optional biometric lock. On the web it renders its children only.
// - /android (also /connect): gateway address, notifications, widget, app lock. Native only in nav.
// - /share: what was shared to the app (magnet, .torrent, IMDb/TMDB/TVDB links).
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SystemBars, SystemBarsStyle } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { BiometricAuth } from '@aparajita/capacitor-biometric-auth';
import { Bell, CheckCircle2, Fingerprint, Film, Lock, Magnet, Plug, Search, Server, Share2, Smartphone, TriangleAlert } from 'lucide-react';
import type { InstanceType } from '@controlarr/shared';
import { registerNav, registerRoutes } from './registry';
import { apiBase, errorText } from '../lib/api';
import { useSettings } from '../lib/settings';
import { addTorrents, useCategories } from '../lib/qbit';
import { useInstances } from '../lib/instances';
import { base64ToFile, classifyShared } from '../lib/share';
import {
  ControlArr,
  LocalNotifications,
  PREF,
  ensureChannel,
  getFlag,
  hapticNotify,
  isNative,
  normalizeServer,
  notificationsAllowed,
  pollEvents,
  reconcileServer,
  requestNotifications,
  saveServer,
  setFlag,
  testServer,
  type NativeIntent,
  type ServerTest,
} from '../lib/native';
import { Page, TopBar } from '../components/shell';
import { Button, Card, Field, Input, Select, SectionTitle, Spinner, Toggle } from '../components/ui';
import { toast } from '../components/toast';

const DEFAULT_SERVER = 'http://192.168.1.10:8455';
const POLL_MS = 30_000;
/** Re-lock with biometrics after the app was in the background this long. */
const LOCK_AFTER_MS = 60_000;

type Navigate = (to: string, opts?: { replace?: boolean }) => unknown;

// ================================================================ shared file hand-off

/** Shared .torrent files by id (?file=<id>), so a second share while on /share still updates the page. */
const sharedFiles = new Map<string, File>();
let sharedSeq = 0;
/** Mirror of PREF.biometric in localStorage: read synchronously so nothing shows before the lock. */
const LOCK_MIRROR = 'controlarr-app-lock';

// ================================================================ native shell

/**
 * Wraps the router in main.tsx. Native only: first-run connect screen, intents, notifications, lock.
 * `router` is passed in (not imported) to avoid an import cycle with router.tsx.
 */
export function NativeGate({ router, children }: { router: { navigate: Navigate }; children: ReactNode }) {
  if (!isNative()) return <>{children}</>;
  return <NativeShell navigate={(to, opts) => router.navigate(to, opts)}>{children}</NativeShell>;
}

function NativeShell({ navigate, children }: { navigate: Navigate; children: ReactNode }) {
  const [state, setState] = useState<'boot' | 'connect' | 'ready'>(() => (apiBase() ? 'ready' : 'boot'));
  const nav = useRef(navigate);
  nav.current = navigate;

  useEffect(() => {
    reconcileServer()
      .then((base) => setState(base ? 'ready' : 'connect'))
      .catch(() => setState(apiBase() ? 'ready' : 'connect'));
  }, []);

  useEffect(() => {
    if (state !== 'ready') return;
    return startNativeServices((to, opts) => nav.current(to, opts));
  }, [state]);

  const lock = useBiometricLock(state === 'ready');

  // Status-bar icons must stay readable on the app's theme (light icons on dark themes).
  const theme = useSettings((s) => s.theme);
  useEffect(() => {
    const style = theme === 'light' ? SystemBarsStyle.Light : theme === 'system' ? SystemBarsStyle.Default : SystemBarsStyle.Dark;
    void SystemBars.setStyle({ style }).catch(() => undefined);
  }, [theme]);

  if (state === 'boot') return <div className="grid min-h-dvh place-items-center bg-bg" />;
  if (state === 'connect')
    return (
      <div className="pt-safe min-h-dvh bg-bg px-4 py-10">
        <div className="mx-auto max-w-md space-y-6">
          <div className="flex items-center gap-3">
            <img src="/icon.svg" alt="" className="size-12 rounded-2xl" />
            <div>
              <h1 className="text-xl font-bold tracking-tight">Welcome to ControlARR</h1>
              <p className="text-sm text-fg-2">Connect to your ControlARR server.</p>
            </div>
          </div>
          <ConnectForm
            onSaved={async () => {
              await requestNotifications();
              setState('ready');
            }}
          />
        </div>
      </div>
    );
  return (
    <>
      {children}
      {lock.locked && <LockScreen onUnlock={lock.unlock} error={lock.error} />}
    </>
  );
}

/** Starts listeners for intents, notification taps and the foreground event poll. Returns cleanup. */
function startNativeServices(navigate: Navigate): () => void {
  const handles: Array<Promise<{ remove: () => Promise<void> }>> = [];
  let timer: ReturnType<typeof setInterval> | undefined;
  let stopped = false;

  const poll = () => void pollEvents().catch(() => undefined);
  const startPolling = () => {
    if (timer || stopped) return;
    poll();
    timer = setInterval(poll, POLL_MS);
  };
  const stopPolling = () => {
    if (timer) clearInterval(timer);
    timer = undefined;
  };

  const takeIntent = async () => {
    const { item } = await ControlArr.takeIntent().catch(() => ({ item: undefined }));
    if (item) routeIntent(item, navigate);
  };

  void ensureChannel();
  void takeIntent();
  handles.push(ControlArr.addListener('intent', () => void takeIntent()));
  handles.push(
    LocalNotifications.addListener('localNotificationActionPerformed', (a) => {
      const path = (a.notification.extra as { path?: string } | undefined)?.path;
      navigate(path && path.startsWith('/') ? path : '/activity');
    }),
  );
  handles.push(
    CapApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) startPolling();
      else {
        stopPolling();
        // Leaving the app: give the home-screen widget fresh numbers.
        void ControlArr.refreshWidget().catch(() => undefined);
      }
    }),
  );
  startPolling();

  return () => {
    stopped = true;
    stopPolling();
    for (const h of handles) void h.then((x) => x.remove()).catch(() => undefined);
  };
}

function routeIntent(item: NativeIntent, navigate: Navigate) {
  if (item.kind === 'open') {
    navigate(item.path);
  } else if (item.kind === 'file') {
    if (!item.data) {
      toast.err(item.error ?? 'Could not read the shared file');
      return;
    }
    const id = String(++sharedSeq);
    sharedFiles.set(id, base64ToFile(item.data, item.name));
    navigate(`/share?file=${id}`);
  } else if (item.text.trim()) {
    navigate(`/share?text=${encodeURIComponent(item.text.trim())}`);
  }
}

// ================================================================ biometric lock

function useBiometricLock(active: boolean) {
  const [locked, setLocked] = useState(() => localStorage.getItem(LOCK_MIRROR) === '1');
  const [error, setError] = useState<string | undefined>();
  const authing = useRef(false);
  const pausedAt = useRef<number | null>(null);

  const unlock = async () => {
    if (authing.current) return;
    authing.current = true;
    setError(undefined);
    try {
      await BiometricAuth.authenticate({
        reason: 'Unlock ControlARR',
        androidTitle: 'Unlock ControlARR',
        androidSubtitle: 'Use your fingerprint, face or screen lock',
        allowDeviceCredential: true,
      });
      setLocked(false);
    } catch (e) {
      setError(errorText(e) || 'Not unlocked');
    } finally {
      authing.current = false;
      pausedAt.current = null;
    }
  };

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void getFlag(PREF.biometric, false).then((on) => {
      if (cancelled) return;
      if (on) localStorage.setItem(LOCK_MIRROR, '1');
      else localStorage.removeItem(LOCK_MIRROR);
      setLocked(on);
      if (on) void unlock();
    });
    const h = CapApp.addListener('appStateChange', ({ isActive }) => {
      // The biometric prompt itself pauses the activity: ignore state changes while it is open.
      if (authing.current) return;
      if (!isActive) {
        pausedAt.current = Date.now();
        return;
      }
      const away = pausedAt.current ? Date.now() - pausedAt.current : 0;
      pausedAt.current = null;
      if (away < LOCK_AFTER_MS) return;
      void getFlag(PREF.biometric, false).then((on) => {
        if (!on) return;
        setLocked(true);
        void unlock();
      });
    });
    return () => {
      cancelled = true;
      void h.then((x) => x.remove());
    };
  }, [active]);

  return { locked, error, unlock };
}

function LockScreen({ onUnlock, error }: { onUnlock: () => void; error?: string }) {
  return (
    <div role="dialog" aria-modal="true" aria-label="ControlARR is locked" className="pt-safe fixed inset-0 z-[100] grid place-items-center bg-bg px-6">
      <div className="flex max-w-sm flex-col items-center text-center">
        <div className="mb-4 grid size-16 place-items-center rounded-2xl bg-raised text-fg-2">
          <Lock className="size-7" aria-hidden />
        </div>
        <h1 className="text-lg font-semibold">ControlARR is locked</h1>
        <p className="mt-1.5 text-sm text-fg-2">Unlock with your fingerprint, face or screen lock.</p>
        {error && (
          <p className="mt-3 flex items-center gap-1.5 text-sm text-warn">
            <TriangleAlert className="size-4" aria-hidden /> {error}
          </p>
        )}
        <Button variant="primary" size="lg" icon={Fingerprint} className="mt-6" onClick={onUnlock}>
          Unlock
        </Button>
      </div>
    </div>
  );
}

// ================================================================ connect form

function ConnectForm({ onSaved, compact }: { onSaved: () => void | Promise<void>; compact?: boolean }) {
  const [url, setUrl] = useState(() => apiBase() || DEFAULT_SERVER);
  const [result, setResult] = useState<ServerTest | null>(null);
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const normalized = normalizeServer(url);

  const runTest = async (): Promise<ServerTest> => {
    if (!normalized) {
      const r = { ok: false, message: "That doesn't look like an address. Example: http://192.168.1.10:8455" };
      setResult(r);
      return r;
    }
    const r = await testServer(normalized);
    setResult(r);
    hapticNotify(r.ok ? 'success' : 'error');
    return r;
  };

  return (
    <Card className="space-y-4 p-4">
      <Field
        label="Server address"
        hint={
          compact
            ? 'The address you open ControlARR at in a browser.'
            : 'The address you open ControlARR at in a browser, e.g. http://192.168.1.10:8455. Away from home, connect your VPN to the home network first.'
        }
      >
        <Input
          icon={Server}
          value={url}
          inputMode="url"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          placeholder={DEFAULT_SERVER}
          onChange={(e) => {
            setUrl(e.target.value);
            setResult(null);
          }}
        />
      </Field>
      {result && (
        <div role="status" className={`flex items-start gap-2 rounded-xl border p-3 text-sm ${result.ok ? 'border-ok/30 bg-ok/10' : 'border-warn/40 bg-warn/10'}`}>
          {result.ok ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ok" aria-hidden /> : <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />}
          <span>
            <span className="font-semibold">{result.ok ? 'OK · ' : 'Problem · '}</span>
            {result.message}
          </span>
        </div>
      )}
      <div className="flex gap-2">
        <Button
          icon={Plug}
          loading={busy === 'test'}
          disabled={busy !== null}
          onClick={async () => {
            setBusy('test');
            await runTest();
            setBusy(null);
          }}
        >
          Test
        </Button>
        <Button
          variant="primary"
          className="flex-1"
          loading={busy === 'save'}
          disabled={busy !== null || !url.trim()}
          onClick={async () => {
            setBusy('save');
            const r = await runTest();
            if (r.ok && normalized) {
              await saveServer(normalized);
              await onSaved();
            }
            setBusy(null);
          }}
        >
          Save & connect
        </Button>
      </div>
    </Card>
  );
}

// ================================================================ /android settings page

function useNativeFlag(key: string, def: boolean) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['native-flag', key], queryFn: () => getFlag(key, def), meta: { persist: false }, staleTime: Infinity });
  const set = async (v: boolean) => {
    await setFlag(key, v);
    qc.setQueryData(['native-flag', key], v);
  };
  return [q.data ?? def, set] as const;
}

function SettingRow({ title, sub, children }: { title: string; sub?: ReactNode; children: ReactNode }) {
  return (
    <label className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
      <span>
        <span className="block font-medium">{title}</span>
        {sub && <span className="block text-[12.5px] text-fg-3">{sub}</span>}
      </span>
      {children}
    </label>
  );
}

function AndroidPage() {
  const native = isNative();
  const [alerts, setAlerts] = useNativeFlag(PREF.notifyAlerts, true);
  const [imports, setImports] = useNativeFlag(PREF.notifyImports, true);
  const [background, setBackground] = useNativeFlag(PREF.background, true);
  const [biometric, setBiometric] = useNativeFlag(PREF.biometric, false);
  const perm = useQuery({ queryKey: ['native-notify-perm'], queryFn: notificationsAllowed, enabled: native, meta: { persist: false } });
  const qc = useQueryClient();

  if (!native)
    return (
      <>
        <TopBar title="Android app" back="/more" />
        <Page>
          <Card className="p-5 text-sm text-fg-2">
            These settings are only available in the ControlARR Android app. See <span className="font-mono">docs/ANDROID.md</span> for how to install it.
          </Card>
        </Page>
      </>
    );

  const toggleBiometric = async (on: boolean) => {
    if (!on) {
      localStorage.removeItem(LOCK_MIRROR);
      return setBiometric(false);
    }
    try {
      const b = await BiometricAuth.checkBiometry();
      if (!b.isAvailable && !b.deviceIsSecure) {
        toast.err('Set up a screen lock or fingerprint on this phone first');
        return;
      }
      await BiometricAuth.authenticate({ reason: 'Turn on app lock', androidTitle: 'Turn on app lock', allowDeviceCredential: true });
      await setBiometric(true);
      localStorage.setItem(LOCK_MIRROR, '1');
      toast.ok('App lock on');
    } catch (e) {
      toast.err(errorText(e) || 'App lock not turned on');
    }
  };

  return (
    <>
      <TopBar title="Android app" back="/more" />
      <Page className="space-y-6">
        <section>
          <SectionTitle>Server</SectionTitle>
          <p className="mb-3 text-[13px] text-fg-2">
            Connected to <span className="font-mono">{apiBase() || 'nothing yet'}</span>
          </p>
          <ConnectForm
            compact
            onSaved={() => {
              // Different gateway: drop cached data from the old one and start fresh.
              localStorage.removeItem('controlarr-cache');
              location.replace('/');
            }}
          />
        </section>

        <section>
          <SectionTitle>Notifications</SectionTitle>
          <Card className="divide-y divide-line overflow-hidden">
            {perm.data === false && (
              <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <span className="flex items-start gap-2">
                  <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warn" aria-hidden />
                  <span>Notifications are off for ControlARR on this phone.</span>
                </span>
                <Button
                  size="sm"
                  icon={Bell}
                  onClick={async () => {
                    const ok = await requestNotifications();
                    qc.setQueryData(['native-notify-perm'], ok);
                    if (!ok) toast.info('Allow notifications in Android Settings → Apps → ControlARR');
                  }}
                >
                  Allow
                </Button>
              </div>
            )}
            <SettingRow title="Alerts" sub="VPN down, IP leak, qBittorrent detached, service down, other warnings">
              <Toggle checked={alerts} onChange={(v) => void setAlerts(v)} label="Alerts" />
            </SettingRow>
            <SettingRow title="Imports" sub="A movie, episode or album was imported">
              <Toggle checked={imports} onChange={(v) => void setImports(v)} label="Imports" />
            </SettingRow>
            <SettingRow title="Check in the background" sub="Every 15 minutes (Android's minimum) while the app is closed">
              <Toggle checked={background} onChange={(v) => void setBackground(v)} label="Check in the background" />
            </SettingRow>
          </Card>
          <p className="mt-2 text-[12.5px] leading-snug text-fg-3">
            While the app is open it checks every 30 seconds. Telegram stays the instant channel for alerts; the per-event rules in{' '}
            <Link to="/settings" className="text-accent">
              Settings → Notifications
            </Link>{' '}
            apply here too.
          </p>
        </section>

        <section>
          <SectionTitle>Security</SectionTitle>
          <Card className="overflow-hidden">
            <SettingRow title="App lock" sub="Ask for fingerprint, face or screen lock when opening ControlARR">
              <Toggle checked={biometric} onChange={(v) => void toggleBiometric(v)} label="App lock" />
            </SettingRow>
          </Card>
        </section>

        <section>
          <SectionTitle>Home-screen widget & sharing</SectionTitle>
          <Card className="space-y-2 p-4 text-[13px] text-fg-2">
            <p>
              <span className="font-semibold text-fg">Widget:</span> long-press your home screen → Widgets → ControlARR status. It shows VPN state, public IP
              country, speeds and active downloads, and refreshes every 15 minutes or when you tap ↻.
            </p>
            <p>
              <span className="font-semibold text-fg">Share:</span> share a magnet link, a .torrent file, or an IMDb / TMDB / TVDB page to ControlARR to add it.
            </p>
            <Button size="sm" icon={Smartphone} onClick={() => void ControlArr.refreshWidget().then(() => toast.ok('Widget refresh requested'))}>
              Refresh widget now
            </Button>
          </Card>
        </section>
      </Page>
    </>
  );
}

// ================================================================ /share page

const TYPE_TITLE: Partial<Record<InstanceType, string>> = { radarr: 'Radarr (movie)', sonarr: 'Sonarr (series)', lidarr: 'Lidarr (artist)' };

function magnetName(url: string): string | undefined {
  try {
    return new URL(url).searchParams.get('dn') ?? undefined;
  } catch {
    return undefined;
  }
}

function SharePage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const text = params.get('text') ?? '';
  const fileId = params.get('file');
  const file = fileId ? (sharedFiles.get(fileId) ?? null) : null;
  const target = useMemo(() => (text ? classifyShared(text) : null), [text]);
  const instances = useInstances();
  const all = (instances.data ?? []).filter((i) => i.enabled);

  let body: ReactNode;
  if (instances.isLoading) {
    body = (
      <div className="grid place-items-center py-16">
        <Spinner />
      </div>
    );
  } else if (file) {
    body = <AddTorrentCard key={fileId} files={[file]} label={file.name} />;
  } else if (target?.kind === 'torrent') {
    body = <AddTorrentCard key={target.url} urls={target.url} label={magnetName(target.url) ?? target.url} />;
  } else if (target?.kind === 'media') {
    const targets = all.filter((i) => target.types.includes(i.type));
    body = (
      <Card className="space-y-3 p-4">
        <div className="flex items-center gap-2 text-sm">
          <Film className="size-4 text-fg-3" aria-hidden />
          <span className="font-medium">{target.label}</span>
        </div>
        {targets.length === 0 && <p className="text-sm text-fg-2">Connect {target.types.map((t) => TYPE_TITLE[t] ?? t).join(' or ')} in Settings first.</p>}
        <div className="grid gap-2">
          {targets.map((i) => (
            <Button
              key={i.id}
              variant="primary"
              className="w-full"
              icon={Search}
              onClick={() => navigate(`/library/${i.id}/add?term=${encodeURIComponent(target.term)}`, { replace: true })}
            >
              Add with {i.name} · {TYPE_TITLE[i.type] ?? i.type}
            </Button>
          ))}
        </div>
      </Card>
    );
  } else if (target?.kind === 'text') {
    const arrs = all.filter((i) => i.type === 'sonarr' || i.type === 'radarr' || i.type === 'lidarr');
    const isUrl = /^https?:\/\//i.test(target.text);
    body = (
      <div className="space-y-4">
        <Card className="space-y-3 p-4">
          <p className="text-sm break-words text-fg-2">“{target.text}”</p>
          <p className="text-[13px] text-fg-3">This isn't a magnet link or a movie/series page ControlARR recognises. You can search for it:</p>
          <div className="grid gap-2">
            {arrs.map((i) => (
              <Button
                key={i.id}
                className="w-full"
                icon={Search}
                onClick={() => navigate(`/library/${i.id}/add?term=${encodeURIComponent(target.text.slice(0, 120))}`, { replace: true })}
              >
                Search {i.name}
              </Button>
            ))}
          </div>
        </Card>
        {isUrl && <AddTorrentCard urls={target.text} label={target.text} hint="Only if this link downloads a .torrent file." />}
      </div>
    );
  } else {
    body = (
      <Card className="p-5 text-sm text-fg-2">
        Nothing to add. Share a magnet link, a .torrent file or an IMDb / TMDB / TVDB link to ControlARR from another app.
      </Card>
    );
  }

  return (
    <>
      <TopBar title="Shared to ControlARR" back="/" />
      <Page className="space-y-4">{body}</Page>
    </>
  );
}

function AddTorrentCard({ urls, files, label, hint }: { urls?: string; files?: File[]; label: string; hint?: string }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const qbits = (useInstances().data ?? []).filter((i) => i.enabled && i.type === 'qbittorrent');
  const [iid, setIid] = useState('');
  const current = iid || qbits[0]?.id || '';
  const cats = useCategories(current || undefined);
  const [category, setCategory] = useState('');
  const [paused, setPaused] = useState(false);

  const add = useMutation({
    mutationFn: () => addTorrents(current, { urls, files, category, paused }),
    onSuccess: () => {
      hapticNotify('success');
      toast.ok('Added to qBittorrent');
      qc.invalidateQueries({ queryKey: ['qbit', current] });
      navigate(`/downloads/${current}`, { replace: true });
    },
    onError: (e) => {
      hapticNotify('error');
      toast.err(errorText(e));
    },
  });

  if (!qbits.length)
    return <Card className="p-4 text-sm text-fg-2">Connect qBittorrent in Settings to add torrents.</Card>;

  return (
    <Card className="space-y-4 p-4">
      <div className="flex items-start gap-2 text-sm">
        {files ? <Share2 className="mt-0.5 size-4 shrink-0 text-fg-3" aria-hidden /> : <Magnet className="mt-0.5 size-4 shrink-0 text-fg-3" aria-hidden />}
        <span className="min-w-0 font-medium break-all">{label}</span>
      </div>
      {hint && <p className="text-[12.5px] text-fg-3">{hint}</p>}
      {qbits.length > 1 && (
        <Field label="qBittorrent">
          <Select value={current} onChange={(e) => setIid(e.target.value)}>
            {qbits.map((q) => (
              <option key={q.id} value={q.id}>
                {q.name}
              </option>
            ))}
          </Select>
        </Field>
      )}
      <Field label="Category">
        <Select value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">None</option>
          {Object.keys(cats.data ?? {}).map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </Select>
      </Field>
      <label className="flex items-center justify-between text-sm">
        <span className="font-medium">Add paused</span>
        <Toggle checked={paused} onChange={setPaused} label="Add paused" />
      </label>
      <Button variant="primary" size="lg" className="w-full" loading={add.isPending} onClick={() => add.mutate()}>
        Add to qBittorrent
      </Button>
    </Card>
  );
}

// ================================================================ registration

registerRoutes(
  { path: 'android', element: <AndroidPage /> },
  { path: 'connect', element: <AndroidPage /> },
  { path: 'share', element: <SharePage /> },
);

// The nav registry has no platform filter, so only register the entry inside the Android app.
if (isNative()) {
  registerNav({ to: '/android', label: 'Android app', sub: 'Server address, notifications, widget, app lock', icon: Smartphone });
}
