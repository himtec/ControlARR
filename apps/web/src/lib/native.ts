/**
 * Android (Capacitor) helpers. Everything here is a no-op, or falls back to the browser API,
 * when the web app runs in a normal browser.
 *
 * Storage keys are shared with the native side (apps/mobile/android/.../Gateway.java):
 * @capacitor/preferences writes them to the SharedPreferences file "CapacitorStorage".
 */
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { Preferences } from '@capacitor/preferences';
import { LocalNotifications } from '@capacitor/local-notifications';
import type { AppEvent, EventKind, NotifyRule, NotifySettingsPublic, Severity } from '@controlarr/shared';
import { api, apiBase, setApiBase, setSessionToken } from './api';

export const isNative = (): boolean => Capacitor.isNativePlatform();

// ---------------------------------------------------------------- haptics

/** Light tick for toggles, swipes and selections. */
export function hapticTick() {
  if (isNative()) void Haptics.impact({ style: ImpactStyle.Light }).catch(() => undefined);
  else navigator.vibrate?.(8);
}

/** Result feedback (e.g. after an action succeeded or failed). */
export function hapticNotify(kind: 'success' | 'warning' | 'error') {
  if (!isNative()) return;
  const type = kind === 'success' ? NotificationType.Success : kind === 'warning' ? NotificationType.Warning : NotificationType.Error;
  void Haptics.notification({ type }).catch(() => undefined);
}

// ---------------------------------------------------------------- settings shared with native code

export const PREF = {
  server: 'controlarr-server',
  /** Session token from signing in; the widget and the background worker send it. */
  token: 'controlarr-token',
  /** Background checks (WorkManager, every 15 min). "true" | "false", default true. */
  background: 'controlarr-bg',
  notifyAlerts: 'controlarr-notify-alerts',
  notifyImports: 'controlarr-notify-imports',
  /** ts of the newest event already considered for a notification (shared with the worker). */
  notifiedTs: 'controlarr-notified-ts',
  biometric: 'controlarr-biometric',
} as const;

export async function getFlag(key: string, def: boolean): Promise<boolean> {
  if (!isNative()) return def;
  const { value } = await Preferences.get({ key });
  return value == null ? def : value !== 'false';
}

export async function setFlag(key: string, on: boolean) {
  if (!isNative()) return;
  await Preferences.set({ key, value: on ? 'true' : 'false' });
  if (key === PREF.background) await ControlArr.syncBackground().catch(() => undefined);
}

// ---------------------------------------------------------------- custom native plugin

export type NativeIntent =
  | { kind: 'text'; text: string }
  | { kind: 'file'; name: string; data?: string; error?: string }
  | { kind: 'open'; path: string };

interface ControlArrPlugin {
  takeIntent(): Promise<{ item?: NativeIntent }>;
  syncBackground(): Promise<void>;
  refreshWidget(): Promise<void>;
  addListener(event: 'intent', fn: () => void): Promise<PluginListenerHandle>;
}

export const ControlArr = registerPlugin<ControlArrPlugin>('ControlArr');

// ---------------------------------------------------------------- server address

/** "192.168.1.10:8455" → "http://192.168.1.10:8455". null when it can't be an address. */
export function normalizeServer(input: string): string | null {
  let s = input.trim();
  if (!s) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `http://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || !u.hostname || /\s/.test(input.trim())) return null;
  return `${u.origin}${u.pathname}`.replace(/\/+$/, '').replace(/\/api$/i, '');
}

export interface ServerTest {
  ok: boolean;
  message: string;
  version?: string;
}

/** GET <url>/api/health with a short timeout, explained in plain language. */
export async function testServer(url: string): Promise<ServerTest> {
  const host = (() => {
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  })();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 7000);
  let res: Response;
  try {
    res = await fetch(`${url}/api/health`, { headers: { Accept: 'application/json' }, signal: ctrl.signal });
  } catch {
    return {
      ok: false,
      message: `Can't reach ${host}. Check that this phone is on the same network as the server (or that your VPN to it is connected), and that the address and port are right.`,
    };
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 403)
    return { ok: false, message: "ControlARR answered but refused this phone's network. Add the network to CONTROLARR_ALLOWED_NETWORKS on the server." };
  if (res.status === 421)
    return { ok: false, message: 'ControlARR does not accept this host name. Use the IP address, or add the name to CONTROLARR_ALLOWED_HOSTS.' };
  if (!res.ok) return { ok: false, message: `Something answered at ${host}, but it isn't ControlARR (HTTP ${res.status}).` };
  const body = (await res.json().catch(() => null)) as { ok?: boolean; version?: string } | null;
  if (!body?.ok) return { ok: false, message: `Something answered at ${host}, but it isn't ControlARR.` };
  return { ok: true, message: `Connected to ControlARR${body.version ? ` ${body.version}` : ''}.`, version: body.version };
}

/** Keep localStorage (used by api.ts) and Preferences (read by the widget/worker) in sync. */
export async function reconcileServer(): Promise<string> {
  const local = apiBase();
  const { value } = await Preferences.get({ key: PREF.server });
  if (local) {
    if (value !== local) await Preferences.set({ key: PREF.server, value: local });
    return local;
  }
  if (value) {
    setApiBase(value);
    return apiBase();
  }
  return '';
}

export async function saveServer(url: string) {
  const before = apiBase();
  setApiBase(url);
  const changed = before !== apiBase();
  // A session belongs to one server.
  if (changed) setSessionToken(null);
  if (!isNative()) return;
  await Preferences.set({ key: PREF.server, value: apiBase() });
  if (changed) {
    // A new server: don't replay its whole event history as notifications.
    await Preferences.remove({ key: PREF.notifiedTs });
    await Preferences.remove({ key: PREF.token });
  }
  await ControlArr.syncBackground().catch(() => undefined);
  await ControlArr.refreshWidget().catch(() => undefined);
}

// ---------------------------------------------------------------- notifications

export const CHANNEL_ID = 'controlarr-alerts';
const ALERT_KINDS = new Set<EventKind>(['vpn_down', 'ip_leak', 'qbit_detached', 'service_down']);
/** Mirrors KIND_TO_RULE in apps/gateway/src/notifier.ts. */
const KIND_TO_RULE: Partial<Record<EventKind, NotifyRule>> = {
  vpn_down: 'vpnDown',
  qbit_detached: 'vpnDown',
  vpn_up: 'vpnUp',
  ip_leak: 'ipLeak',
  torrent_done: 'torrentDone',
  service_down: 'serviceDown',
  service_up: 'serviceDown',
  media_imported: 'imported',
  media_grabbed: 'grabbed',
  media_failed: 'failed',
  arr_health: 'arrHealth',
  app_update: 'appUpdate',
  request: 'requests',
};

/**
 * Which events become phone notifications. Same logic as EventNotifier.shouldNotify (Java):
 * alerts = VPN down, IP leak, qBittorrent detached, service down, or any warning/error;
 * imports = media imported. The gateway's notification rules (Settings → Notifications) still apply.
 */
export function shouldNotify(
  e: Pick<AppEvent, 'kind' | 'severity'>,
  rules: Partial<Record<NotifyRule, boolean>> | undefined,
  alerts: boolean,
  imports: boolean,
): boolean {
  let wanted = false;
  if (e.kind === 'media_imported') wanted = imports;
  else if (ALERT_KINDS.has(e.kind) || e.severity === 'err' || e.severity === 'warn') wanted = alerts && e.kind !== 'info';
  if (!wanted) return false;
  const rule = KIND_TO_RULE[e.kind];
  return !rules || !rule || rules[rule] !== false;
}

/** Words + symbol, never colour alone (readable with colour blindness). Same as Telegram. */
export function notificationTitle(e: Pick<AppEvent, 'severity' | 'title'>): string {
  const prefix: Record<Severity, string> = { err: '⛔ DOWN · ', warn: '⚠️ WARNING · ', ok: '✅ ', info: '' };
  return prefix[e.severity] + e.title;
}

/** Stable 31-bit id per event (Android notification ids are ints). */
export function notificationId(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) | 0;
  return h & 0x7fffffff || 1;
}

export async function notificationsAllowed(): Promise<boolean> {
  if (!isNative()) return false;
  const p = await LocalNotifications.checkPermissions().catch(() => null);
  return p?.display === 'granted';
}

export async function requestNotifications(): Promise<boolean> {
  if (!isNative()) return false;
  const p = await LocalNotifications.requestPermissions().catch(() => null);
  return p?.display === 'granted';
}

export async function ensureChannel() {
  if (Capacitor.getPlatform() !== 'android') return;
  await LocalNotifications.createChannel({
    id: CHANNEL_ID,
    name: 'Server alerts',
    description: 'VPN down, IP leak, qBittorrent detached, service down, imports',
    importance: 4,
    visibility: 1,
  }).catch(() => undefined);
}

let rulesCache: { at: number; rules?: Partial<Record<NotifyRule, boolean>> } = { at: 0 };

/** One foreground poll of /api/events → local notifications for new important events. */
export async function pollEvents(): Promise<void> {
  if (!isNative() || !apiBase()) return;
  const [alerts, imports] = await Promise.all([getFlag(PREF.notifyAlerts, true), getFlag(PREF.notifyImports, true)]);
  if (!alerts && !imports) return;
  const events = await api<AppEvent[]>('/api/events?limit=20');
  if (Date.now() - rulesCache.at > 5 * 60_000) {
    const n = await api<NotifySettingsPublic>('/api/notify').catch(() => undefined);
    rulesCache = { at: Date.now(), rules: n?.rules };
  }
  const { value } = await Preferences.get({ key: PREF.notifiedTs });
  const last = value != null && /^\d+$/.test(value) ? Number(value) : -1;
  const fresh = events.filter((e) => e.ts > last).sort((a, b) => a.ts - b.ts);
  if (!fresh.length) return;
  const newest = fresh[fresh.length - 1].ts;
  // Record first, so the background worker doesn't post the same events.
  await Preferences.set({ key: PREF.notifiedTs, value: String(newest) });
  if (last < 0) return; // first run: don't replay history
  const show = fresh.filter((e) => shouldNotify(e, rulesCache.rules, alerts, imports));
  if (!show.length || !(await notificationsAllowed())) return;
  await LocalNotifications.schedule({
    notifications: show.map((e) => ({
      id: notificationId(e.id),
      title: notificationTitle(e),
      body: e.detail ?? '',
      largeBody: e.detail,
      channelId: CHANNEL_ID,
      smallIcon: 'ic_stat_controlarr',
      extra: { path: '/activity' },
    })),
  });
}

export { LocalNotifications };
