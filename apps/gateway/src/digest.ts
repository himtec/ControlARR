/** Advisor v2: weekly digest sent to the configured Telegram chat. Off by default. */
import type { AppEvent, DigestResponse, DigestSettings, DiskForecast, Suggestion } from '@controlarr/shared';
import type { Store } from './store';
import type { AdvisorService } from './advisor';
import { diskLabel, localParts } from './advisor';
import { sendTelegram } from './notifier';

export const DIGEST_KEY = 'advisor.digest';
export const DEFAULT_DIGEST: DigestSettings = { enabled: false, weekday: 0, hour: 18 };
/** A scheduled digest may still go out this many hours after its slot (e.g. after a restart). */
const GRACE_HOURS = 3;
const WEEK = 7 * 86_400_000;

const TYPE_WORD: Record<Suggestion['type'], string> = { fix: 'Fix', improve: 'Improve', add: 'Add', info: 'Info' };
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export interface DigestInput {
  now: number;
  suggestions: Suggestion[];
  events: AppEvent[];
  forecasts: DiskForecast[];
}

interface Line {
  text: string;
  bold?: boolean;
}

/** Build the digest. Shape + word on every status (red-green safe). Pure. */
export function buildDigest(d: DigestInput): { text: string; html: string } {
  const open = d.suggestions.filter((s) => s.status === 'open').sort((a, b) => b.score - a.score);
  const fixes = open.filter((s) => s.type === 'fix').length;
  const week = d.events.filter((e) => e.ts > d.now - WEEK);
  const imports = week.filter((e) => e.kind === 'media_imported');
  const drops = week.filter((e) => e.kind === 'vpn_down').length;
  const soon = d.forecasts.filter((f) => f.daysToFull !== null).sort((a, b) => a.daysToFull! - b.daysToFull!);

  const lines: Line[] = [{ text: '📋 Weekly homelab digest', bold: true }, { text: '' }];
  lines.push({ text: fixes ? `⚠️ ${fixes} open Fix suggestion${fixes > 1 ? 's' : ''}` : '✅ No open Fix suggestions' });
  if (open.length) {
    lines.push({ text: 'Top suggestions:' });
    open.slice(0, 3).forEach((s, i) => lines.push({ text: `${i + 1}. [${TYPE_WORD[s.type]}] ${s.title}` }));
  }
  lines.push({ text: '' });
  lines.push({ text: `📥 Imports this week: ${imports.length}` });
  lines.push({ text: drops ? `⛔ VPN drops this week: ${drops}` : '✅ VPN drops this week: none' });
  if (soon.length) for (const f of soon.slice(0, 3)) lines.push({ text: `💾 ${diskLabel(f.path)}: full in about ${f.daysToFull} days at the current rate` });
  else if (d.forecasts.length) lines.push({ text: '💾 No disk is trending towards full' });
  else lines.push({ text: '💾 Disk forecast: not enough history yet (needs 3 days)' });

  const text = lines.map((l) => l.text).join('\n');
  const html = [...lines.map((l) => (l.bold ? `<b>${escapeHtml(l.text)}</b>` : escapeHtml(l.text))), '<i>— ControlARR</i>'].join('\n');
  return { text, html };
}

/** Is the scheduled digest due at this moment? */
export function digestDue(s: DigestSettings, now: number, tz: string): boolean {
  if (!s.enabled) return false;
  const p = localParts(now, tz);
  return p.weekday === s.weekday && p.hour >= s.hour && p.hour < s.hour + GRACE_HOURS && s.lastSentDay !== p.day;
}

export class DigestService {
  constructor(
    private store: Store,
    private advisor: AdvisorService,
    private send: typeof sendTelegram = sendTelegram,
  ) {}

  settings(): DigestSettings {
    return { ...DEFAULT_DIGEST, ...this.store.kvGet<Partial<DigestSettings>>(DIGEST_KEY, {}) };
  }

  update(patch: Partial<Pick<DigestSettings, 'enabled' | 'weekday' | 'hour'>>): DigestSettings {
    const next = { ...this.settings(), ...patch };
    this.store.kvSet(DIGEST_KEY, next);
    return next;
  }

  private telegram() {
    const cfg = this.store.notifyConfig();
    return cfg.token && cfg.chatId ? { token: cfg.token, chatId: cfg.chatId } : undefined;
  }

  async compose(now = Date.now()) {
    const advice = await this.advisor.get().catch(() => undefined);
    return buildDigest({ now, suggestions: advice?.suggestions ?? [], events: this.store.listEvents(300), forecasts: this.advisor.history().forecasts });
  }

  async view(now = Date.now()): Promise<DigestResponse> {
    return { settings: this.settings(), tz: this.store.advisorSettings().tz, telegramReady: Boolean(this.telegram()), preview: (await this.compose(now)).text };
  }

  /** Send now. Throws a clear 400 when Telegram is not configured. */
  async sendNow(now = Date.now(), scheduled = false): Promise<void> {
    const tg = this.telegram();
    if (!tg) throw Object.assign(new Error('Telegram isn’t set up. Add a bot token and chat ID in Settings → Notifications first.'), { statusCode: 400 });
    const { html } = await this.compose(now);
    await this.send(tg.token, tg.chatId, html);
    const s = this.settings();
    this.store.kvSet(DIGEST_KEY, { ...s, lastSentAt: now, ...(scheduled ? { lastSentDay: localParts(now, this.store.advisorSettings().tz).day } : {}) });
  }

  /** Called every 15 minutes; sends at most once per scheduled day. */
  async tick(now = Date.now()): Promise<boolean> {
    const s = this.settings();
    if (!digestDue(s, now, this.store.advisorSettings().tz) || !this.telegram()) return false;
    await this.sendNow(now, true);
    return true;
  }
}
