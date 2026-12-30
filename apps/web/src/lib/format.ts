const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

export function bytes(n: number | undefined, digits = 1): string {
  if (n === undefined || n === null || Number.isNaN(n)) return '—';
  if (n < 1) return '0 B';
  let i = 0;
  let v = n;
  while (v >= 1024 && i < UNITS.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(i === 0 ? 0 : v >= 100 ? 0 : digits)} ${UNITS[i]}`;
}

export function speed(n: number | undefined): string {
  if (!n) return '0 B/s';
  return `${bytes(n)}/s`;
}

/** Split for big numeric displays: ["12.4", "MB/s"] */
export function speedParts(n: number): [string, string] {
  const [v, u] = speed(n).split(' ');
  return [v, u];
}

export function eta(seconds: number | undefined): string {
  if (seconds === undefined || seconds < 0 || seconds >= 8640000) return '∞';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

/** Sonarr/Radarr "timeleft" is "hh:mm:ss" or "d.hh:mm:ss". */
export function timeleft(s?: string): string {
  if (!s) return '—';
  const m = s.match(/^(?:(\d+)\.)?(\d+):(\d+):(\d+)/);
  if (!m) return s;
  const secs = Number(m[1] ?? 0) * 86400 + Number(m[2]) * 3600 + Number(m[3]) * 60 + Number(m[4]);
  return secs === 0 ? 'done' : eta(secs);
}

const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

export function relative(input: string | number | Date | undefined): string {
  if (!input) return '—';
  const t = new Date(input).getTime();
  const diff = (t - Date.now()) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return rtf.format(Math.round(diff), 'second');
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), 'day');
  if (abs < 86400 * 365) return rtf.format(Math.round(diff / (86400 * 30)), 'month');
  return rtf.format(Math.round(diff / (86400 * 365)), 'year');
}

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const fullFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

function startOfDay(d: Date) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

/** "Tonight 9:00 pm", "Tomorrow 8:30 pm", "Fri 9:00 pm", "12 Jan" */
export function airLabel(input: string | undefined): string {
  if (!input) return 'TBA';
  const d = new Date(input);
  const days = Math.round((startOfDay(d) - startOfDay(new Date())) / 86400_000);
  const time = timeFmt.format(d);
  if (days === 0) return d.getHours() >= 17 ? `Tonight ${time}` : `Today ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  if (days === -1) return `Yesterday ${time}`;
  if (days > 1 && days < 7) return `${dayFmt.format(d)} ${time}`;
  return dateFmt.format(d);
}

export function dayHeading(input: string | Date): string {
  const d = new Date(input);
  const days = Math.round((startOfDay(d) - startOfDay(new Date())) / 86400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  if (days === -1) return 'Yesterday';
  return fullFmt.format(d);
}

export function dateShort(input?: string): string {
  return input ? dateFmt.format(new Date(input)) : '—';
}

export function time(input: string | number): string {
  return timeFmt.format(new Date(input));
}

export const pad2 = (n: number) => String(n).padStart(2, '0');
export const epCode = (s: number, e: number) => `S${pad2(s)}E${pad2(e)}`;

export function percent(n: number, digits = 0): string {
  return `${(n * 100).toFixed(digits)}%`;
}

export function runtime(min?: number): string {
  if (!min) return '';
  const h = Math.floor(min / 60);
  return h ? `${h}h ${min % 60}m` : `${min}m`;
}

/** Country name → flag emoji for the countries Gluetun commonly reports. */
const COUNTRY_CODES: Record<string, string> = {
  Australia: 'AU', 'New Zealand': 'NZ', 'United States': 'US', Canada: 'CA', 'United Kingdom': 'GB', Netherlands: 'NL',
  Germany: 'DE', France: 'FR', Switzerland: 'CH', Sweden: 'SE', Norway: 'NO', Denmark: 'DK', Finland: 'FI', Japan: 'JP',
  Singapore: 'SG', 'Hong Kong': 'HK', India: 'IN', Spain: 'ES', Italy: 'IT', Poland: 'PL', Ireland: 'IE', Belgium: 'BE',
  Austria: 'AT', Romania: 'RO', 'Czech Republic': 'CZ', Brazil: 'BR', Mexico: 'MX', Iceland: 'IS', Portugal: 'PT',
  'South Korea': 'KR', Taiwan: 'TW', Israel: 'IL', 'South Africa': 'ZA', Luxembourg: 'LU', Malaysia: 'MY',
};

export function flag(country?: string): string {
  const code = country ? COUNTRY_CODES[country] : undefined;
  if (!code) return '🌐';
  return String.fromCodePoint(...[...code].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
}
