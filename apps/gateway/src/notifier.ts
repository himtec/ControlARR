import type { AppEvent, EventKind, NotifyRule } from '@controlarr/shared';
import type { Store } from './store';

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

// Shape + word, never colour alone (red-green safe).
const SEVERITY_PREFIX: Record<AppEvent['severity'], string> = {
  ok: '✅ OK',
  info: 'ℹ️',
  warn: '⚠️ WARNING',
  err: '⛔ DOWN',
};

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function formatTelegram(e: AppEvent): string {
  const lines = [`${SEVERITY_PREFIX[e.severity]} <b>${escapeHtml(e.title)}</b>`];
  if (e.detail) lines.push(escapeHtml(e.detail));
  lines.push('<i>— ControlARR</i>');
  return lines.join('\n');
}

export async function sendTelegram(token: string, chatId: string, html: string): Promise<void> {
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text: html, parse_mode: 'HTML', disable_web_page_preview: true }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { description?: string };
    throw new Error(`Telegram: ${body.description ?? `HTTP ${res.status}`}`);
  }
}

/** Records events and forwards the ones enabled in notification rules to Telegram. */
export class Notifier {
  constructor(
    private store: Store,
    private log: { warn: (o: unknown, msg?: string) => void },
    private send: typeof sendTelegram = sendTelegram,
  ) {}

  async emit(e: Omit<AppEvent, 'id' | 'ts'>): Promise<AppEvent> {
    const ev = this.store.addEvent(e);
    const cfg = this.store.notifyConfig();
    const rule = KIND_TO_RULE[ev.kind];
    if (cfg.enabled && cfg.token && cfg.chatId && rule && cfg.rules[rule]) {
      try {
        await this.send(cfg.token, cfg.chatId, formatTelegram(ev));
      } catch (err) {
        this.log.warn({ err: (err as Error).message }, 'telegram send failed');
      }
    }
    return ev;
  }

  async test(): Promise<void> {
    const cfg = this.store.notifyConfig();
    if (!cfg.token || !cfg.chatId) throw new Error('Set a bot token and chat ID first');
    await this.send(
      cfg.token,
      cfg.chatId,
      formatTelegram({ id: 'test', ts: Date.now(), kind: 'info', severity: 'ok', title: 'Test notification', detail: 'Telegram alerts are working.' }),
    );
  }
}
