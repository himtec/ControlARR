import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  NOTIFY_RULES,
  type AppEvent,
  type InstanceInput,
  type InstanceOptions,
  type InstancePublic,
  type InstanceType,
  type NotifyRule,
  type NotifySettingsInput,
  type NotifySettingsPublic,
  type AdvisorSettings,
  type SuggestionStatus,
} from '@controlarr/shared';
import type { SecretBox } from './crypto';

export interface StoredInstance {
  id: string;
  type: InstanceType;
  name: string;
  baseUrl: string;
  enabled: boolean;
  order: number;
  username?: string;
  apiKeyEnc?: string;
  passwordEnc?: string;
  options: InstanceOptions;
}

/** Decrypted view used only inside the gateway. */
export interface Instance extends Omit<StoredInstance, 'apiKeyEnc' | 'passwordEnc'> {
  apiKey?: string;
  password?: string;
}

interface StoredNotify {
  telegramEnabled: boolean;
  telegramChatId: string;
  telegramTokenEnc?: string;
  rules: Record<NotifyRule, boolean>;
}

interface StoreFile {
  version: 1;
  instances: StoredInstance[];
  notify: StoredNotify;
  /** Random token in webhook URLs (/api/hooks/<source>/<token>). */
  hookToken?: string;
  /** Proxmox node boot times (ms), keyed "<instanceId>:<node>". */
  boots?: Record<string, number[]>;
  /** Things ControlARR has seen over time, used by the Advisor. */
  observations?: { mediaUsers: Record<string, number>; transcodes: number[] };
  advisor?: { settings: AdvisorSettings; statuses: Record<string, { status: SuggestionStatus; until?: number }> };
  /** Instance ids whose app has a ControlARR webhook connection. */
  pushEnabled?: string[];
  /** Generic per-feature state (feature modules namespace their keys, e.g. "pipeline.history"). */
  kv?: Record<string, unknown>;
  /** Encrypted per-feature secrets (e.g. "advisor.anthropicKey"). */
  secrets?: Record<string, string>;
  /** Password login. Missing in files written before the login existed. */
  auth?: StoredAuth;
}

export interface StoredSession {
  /** Short public id, shown in Settings so a device can be signed out. */
  id: string;
  /** sha256 of the session token. The token itself is never stored. */
  hash: string;
  kind: 'browser' | 'app';
  label: string;
  created: number;
  lastSeen: number;
}

export interface StoredAuth {
  /** false = login turned off in Settings. Missing means on. */
  enabled?: boolean;
  /** scrypt hash, see auth.ts. */
  passwordHash?: string;
  sessions: StoredSession[];
}

/** The server's own time zone (TZ variable or system setting); UTC when it can't be read. */
export function systemTimeZone(): string {
  try {
    return process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

export const DEFAULT_ADVISOR: AdvisorSettings = {
  goals: [],
  answered: false,
  tz: systemTimeZone(),
  puid: '1000',
  pgid: '1000',
  dataPath: '/data',
  configPath: '/opt/media/config',
  network: 'media_default',
};

const DAY = 86_400_000;

/** Defaults: problems only. Everyday events (imports, grabs, requests) are opt-in. Keep docs/DEPLOY.md §6 in sync. */
const DEFAULT_RULES: Record<NotifyRule, boolean> = {
  vpnDown: true,
  vpnUp: true,
  ipLeak: true,
  torrentDone: false,
  serviceDown: true,
  imported: false,
  grabbed: false,
  failed: true,
  arrHealth: true,
  appUpdate: false,
  requests: false,
};

const MAX_EVENTS = 300;

function writeAtomic(file: string, data: string) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export function normaliseBaseUrl(raw: string): string {
  let s = raw.trim();
  const scheme = s.match(/^([a-z][a-z0-9+.-]*):\/\//i)?.[1]?.toLowerCase();
  if (scheme && scheme !== 'http' && scheme !== 'https') throw new Error('Only http(s) URLs are supported');
  if (!scheme) s = 'http://' + s;
  const u = new URL(s);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('Only http(s) URLs are supported');
  return (u.origin + u.pathname).replace(/\/+$/, '');
}

export class Store {
  private file: string;
  private eventsFile: string;
  private data: StoreFile;
  private events: AppEvent[];

  constructor(
    private dataDir: string,
    private box: SecretBox,
  ) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.file = path.join(dataDir, 'config.json');
    this.eventsFile = path.join(dataDir, 'events.json');
    this.data = this.load();
    this.events = this.loadEvents();
  }

  private load(): StoreFile {
    if (fs.existsSync(this.file)) {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as StoreFile;
      parsed.notify = { ...this.defaultNotify(), ...parsed.notify, rules: { ...DEFAULT_RULES, ...parsed.notify?.rules } };
      parsed.instances ??= [];
      return parsed;
    }
    return { version: 1, instances: [], notify: this.defaultNotify() };
  }

  private loadEvents(): AppEvent[] {
    try {
      return JSON.parse(fs.readFileSync(this.eventsFile, 'utf8')) as AppEvent[];
    } catch {
      return [];
    }
  }

  private defaultNotify(): StoredNotify {
    return { telegramEnabled: false, telegramChatId: '', rules: { ...DEFAULT_RULES } };
  }

  private save() {
    writeAtomic(this.file, JSON.stringify(this.data, null, 2));
  }

  // ---------- instances ----------

  private decrypt(s: StoredInstance): Instance {
    const { apiKeyEnc, passwordEnc, ...rest } = s;
    return {
      ...rest,
      apiKey: apiKeyEnc ? this.box.decrypt(apiKeyEnc) : undefined,
      password: passwordEnc ? this.box.decrypt(passwordEnc) : undefined,
    };
  }

  toPublic(s: StoredInstance): InstancePublic {
    return {
      id: s.id,
      type: s.type,
      name: s.name,
      baseUrl: s.baseUrl,
      enabled: s.enabled,
      order: s.order,
      username: s.username,
      hasApiKey: Boolean(s.apiKeyEnc),
      hasPassword: Boolean(s.passwordEnc),
      options: s.options ?? {},
    };
  }

  listPublic(): InstancePublic[] {
    return [...this.data.instances].sort((a, b) => a.order - b.order).map((s) => this.toPublic(s));
  }

  list(type?: InstanceType): Instance[] {
    return [...this.data.instances]
      .filter((s) => !type || s.type === type)
      .sort((a, b) => a.order - b.order)
      .map((s) => this.decrypt(s));
  }

  get(id: string): Instance | undefined {
    const s = this.data.instances.find((i) => i.id === id);
    return s ? this.decrypt(s) : undefined;
  }

  /**
   * A stored key or password only ever goes to the server it was saved for. When the type or the
   * address (scheme, host, port) of a service changes, the secrets have to be typed in again;
   * otherwise "test" or "save" with a new address would hand the stored key to that address.
   */
  private checkSecretsStay(prev: Instance, input: InstanceInput) {
    let sameOrigin = false;
    try {
      sameOrigin = new URL(normaliseBaseUrl(input.baseUrl)).origin === new URL(prev.baseUrl).origin;
    } catch {
      /* an address that does not parse is not the same server */
    }
    if (sameOrigin && prev.type === input.type) return;
    const missing = (prev.apiKey && input.apiKey === undefined) || (prev.password && input.password === undefined);
    if (missing)
      throw Object.assign(new Error('The address or type changed. Enter the API key or password again: a saved one is only sent to the server it was saved for.'), {
        statusCode: 400,
      });
  }

  /** Build a (possibly unsaved) instance from input, falling back to stored secrets. */
  materialise(input: InstanceInput, existingId?: string): Instance {
    const prev = existingId ? this.get(existingId) : undefined;
    if (prev) this.checkSecretsStay(prev, input);
    const pick = (v: string | null | undefined, old?: string) => (v === undefined ? old : v || undefined);
    return {
      id: existingId ?? 'unsaved',
      type: input.type,
      name: input.name,
      baseUrl: normaliseBaseUrl(input.baseUrl),
      enabled: input.enabled ?? true,
      order: prev?.order ?? 0,
      username: pick(input.username, prev?.username),
      apiKey: pick(input.apiKey, prev?.apiKey),
      password: pick(input.password, prev?.password),
      options: input.options ?? prev?.options ?? {},
    };
  }

  private applySecrets(target: StoredInstance, input: InstanceInput) {
    if (input.apiKey !== undefined) target.apiKeyEnc = input.apiKey ? this.box.encrypt(input.apiKey) : undefined;
    if (input.password !== undefined) target.passwordEnc = input.password ? this.box.encrypt(input.password) : undefined;
    if (input.username !== undefined) target.username = input.username || undefined;
  }

  create(input: InstanceInput): InstancePublic {
    const s: StoredInstance = {
      id: randomUUID().slice(0, 8),
      type: input.type,
      name: input.name.trim(),
      baseUrl: normaliseBaseUrl(input.baseUrl),
      enabled: input.enabled ?? true,
      order: this.data.instances.length,
      options: input.options ?? {},
    };
    this.applySecrets(s, input);
    this.data.instances.push(s);
    this.save();
    return this.toPublic(s);
  }

  update(id: string, input: InstanceInput): InstancePublic | undefined {
    const s = this.data.instances.find((i) => i.id === id);
    if (!s) return undefined;
    this.checkSecretsStay(this.decrypt(s), input);
    s.type = input.type;
    s.name = input.name.trim();
    s.baseUrl = normaliseBaseUrl(input.baseUrl);
    if (input.enabled !== undefined) s.enabled = input.enabled;
    if (input.options) s.options = input.options;
    this.applySecrets(s, input);
    this.save();
    return this.toPublic(s);
  }

  remove(id: string): boolean {
    const before = this.data.instances.length;
    this.data.instances = this.data.instances.filter((i) => i.id !== id);
    for (const i of this.data.instances) if (i.options?.linkedQbitId === id) delete i.options.linkedQbitId;
    this.save();
    return this.data.instances.length < before;
  }

  reorder(ids: string[]) {
    ids.forEach((id, idx) => {
      const s = this.data.instances.find((i) => i.id === id);
      if (s) s.order = idx;
    });
    this.save();
  }

  hookToken(): string {
    if (!this.data.hookToken) {
      this.data.hookToken = randomUUID().replace(/-/g, '');
      this.save();
    }
    return this.data.hookToken;
  }

  // ---------- observations (Advisor inputs) ----------

  /** Record a node boot time; returns how many boots were seen in the last 30 days. */
  recordBoot(key: string, bootMs: number): number {
    this.data.boots ??= {};
    const list = this.data.boots[key] ?? [];
    // Uptime is reported in seconds and polled, so allow a few minutes of jitter.
    if (!list.some((t) => Math.abs(t - bootMs) < 5 * 60_000)) {
      list.push(bootMs);
      this.data.boots[key] = list.filter((t) => t > Date.now() - 90 * DAY).sort();
      this.save();
    }
    return (this.data.boots[key] ?? []).filter((t) => t > Date.now() - 30 * DAY).length;
  }

  private obsDirty = 0;
  observeMedia(users: string[], transcodes: number) {
    const o = (this.data.observations ??= { mediaUsers: {}, transcodes: [] });
    const now = Date.now();
    for (const u of users) o.mediaUsers[u] = now;
    for (let i = 0; i < transcodes; i++) o.transcodes.push(now);
    o.transcodes = o.transcodes.filter((t) => t > now - 30 * DAY).slice(-2000);
    for (const [u, t] of Object.entries(o.mediaUsers)) if (t < now - 90 * DAY) delete o.mediaUsers[u];
    if (now - this.obsDirty > 5 * 60_000) {
      this.obsDirty = now;
      this.save();
    }
  }

  observations() {
    return this.data.observations ?? { mediaUsers: {}, transcodes: [] };
  }

  // ---------- advisor ----------

  advisorSettings(): AdvisorSettings {
    return { ...DEFAULT_ADVISOR, ...this.data.advisor?.settings };
  }

  updateAdvisorSettings(patch: Partial<AdvisorSettings>): AdvisorSettings {
    const a = (this.data.advisor ??= { settings: { ...DEFAULT_ADVISOR }, statuses: {} });
    a.settings = { ...DEFAULT_ADVISOR, ...a.settings, ...patch };
    this.save();
    return a.settings;
  }

  suggestionStatuses() {
    return this.data.advisor?.statuses ?? {};
  }

  setSuggestionStatus(id: string, status: SuggestionStatus, until?: number) {
    const a = (this.data.advisor ??= { settings: { ...DEFAULT_ADVISOR }, statuses: {} });
    if (status === 'open') delete a.statuses[id];
    else a.statuses[id] = { status, until };
    this.save();
  }

  markPushEnabled(id: string) {
    const set = new Set(this.data.pushEnabled ?? []);
    set.add(id);
    this.data.pushEnabled = [...set];
    this.save();
  }

  pushEnabled(): Set<string> {
    return new Set(this.data.pushEnabled ?? []);
  }

  // ---------- login ----------

  /** Live login state. Call saveAuth() after changing it. */
  auth(): StoredAuth {
    const a = (this.data.auth ??= { sessions: [] });
    a.sessions ??= [];
    return a;
  }

  saveAuth() {
    this.save();
  }

  // ---------- generic feature state ----------

  kvGet<T>(key: string, fallback: T): T {
    return (this.data.kv?.[key] as T | undefined) ?? fallback;
  }

  /** Persists immediately; keep values small (this is the config file). */
  kvSet<T>(key: string, value: T) {
    (this.data.kv ??= {})[key] = value;
    this.save();
  }

  getSecret(key: string): string | undefined {
    const enc = this.data.secrets?.[key];
    return enc ? this.box.decrypt(enc) : undefined;
  }

  setSecret(key: string, value: string | null) {
    this.data.secrets ??= {};
    if (value) this.data.secrets[key] = this.box.encrypt(value);
    else delete this.data.secrets[key];
    this.save();
  }

  hasSecret(key: string): boolean {
    return Boolean(this.data.secrets?.[key]);
  }

  // ---------- notifications ----------

  notifyPublic(): NotifySettingsPublic {
    const n = this.data.notify;
    return {
      telegramEnabled: n.telegramEnabled,
      telegramChatId: n.telegramChatId,
      hasTelegramToken: Boolean(n.telegramTokenEnc),
      rules: { ...n.rules },
    };
  }

  notifyConfig(): { enabled: boolean; chatId: string; token?: string; rules: Record<NotifyRule, boolean> } {
    const n = this.data.notify;
    return {
      enabled: n.telegramEnabled,
      chatId: n.telegramChatId,
      token: n.telegramTokenEnc ? this.box.decrypt(n.telegramTokenEnc) : undefined,
      rules: { ...n.rules },
    };
  }

  updateNotify(input: NotifySettingsInput): NotifySettingsPublic {
    const n = this.data.notify;
    if (input.telegramEnabled !== undefined) n.telegramEnabled = input.telegramEnabled;
    if (input.telegramChatId !== undefined) n.telegramChatId = input.telegramChatId.trim();
    if (input.telegramToken !== undefined)
      n.telegramTokenEnc = input.telegramToken ? this.box.encrypt(input.telegramToken.trim()) : undefined;
    if (input.rules) {
      for (const r of NOTIFY_RULES) if (typeof input.rules[r] === 'boolean') n.rules[r] = input.rules[r]!;
    }
    this.save();
    return this.notifyPublic();
  }

  // ---------- events ----------

  addEvent(e: Omit<AppEvent, 'id' | 'ts'> & { ts?: number }): AppEvent {
    const ev: AppEvent = { id: randomUUID(), ts: e.ts ?? Date.now(), ...e };
    this.events.unshift(ev);
    if (this.events.length > MAX_EVENTS) this.events.length = MAX_EVENTS;
    writeAtomic(this.eventsFile, JSON.stringify(this.events));
    return ev;
  }

  listEvents(limit = 100): AppEvent[] {
    return this.events.slice(0, limit);
  }

  clearEvents() {
    this.events = [];
    writeAtomic(this.eventsFile, '[]');
  }
}
