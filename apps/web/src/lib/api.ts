/**
 * Where the gateway is. Empty = same origin (the web app served by the gateway).
 * The Android app stores the gateway URL here (e.g. "http://192.168.1.10:8455").
 */
const SERVER_KEY = 'controlarr-server';
/** Android app only: the session token from signing in. Browsers use an HttpOnly cookie instead. */
const TOKEN_KEY = 'controlarr-token';
const IMAGE_TOKEN_KEY = 'controlarr-image-token';

const read = (key: string): string => {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
};

export function apiBase(): string {
  return read(SERVER_KEY).replace(/\/+$/, '');
}

export function setApiBase(url: string | null) {
  if (url) localStorage.setItem(SERVER_KEY, url.replace(/\/+$/, ''));
  else localStorage.removeItem(SERVER_KEY);
}

export const sessionToken = (): string => read(TOKEN_KEY);

export function setSessionToken(token: string | null, imageToken?: string | null) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
  if (imageToken) localStorage.setItem(IMAGE_TOKEN_KEY, imageToken);
  else if (!token || imageToken === null) localStorage.removeItem(IMAGE_TOKEN_KEY);
}

/**
 * Make a gateway-relative URL ("/api/…") absolute when a server base is set (images in the app).
 * An <img> tag cannot send the session header, so in the app the picture-only token is added.
 */
export function abs(url: string | undefined): string | undefined {
  if (!url || !url.startsWith('/api/')) return url;
  const img = read(IMAGE_TOKEN_KEY);
  return apiBase() + url + (img ? `${url.includes('?') ? '&' : '?'}_img=${encodeURIComponent(img)}` : '');
}

/** Fired when the server says the session is missing or over, so the sign-in screen can appear. */
export const AUTH_EVENT = 'controlarr:signed-out';

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public hint?: string,
  ) {
    super(message);
  }
}

type Body = BodyInit | Record<string, unknown> | unknown[] | undefined;

export interface RequestOpts {
  method?: string;
  body?: Body;
  /** Send as application/x-www-form-urlencoded (qBittorrent style). */
  form?: Record<string, string | number | boolean>;
  signal?: AbortSignal;
  raw?: boolean;
}

/** Fetch against the gateway. Write requests carry X-ControlARR (CSRF guard). */
export async function api<T = unknown>(path: string, opts: RequestOpts = {}): Promise<T> {
  const method = opts.method ?? (opts.body !== undefined || opts.form ? 'POST' : 'GET');
  const headers: Record<string, string> = { Accept: 'application/json' };
  let body: BodyInit | undefined;
  if (method !== 'GET' && method !== 'HEAD') headers['X-ControlARR'] = '1';
  const token = sessionToken();
  if (token && path.startsWith('/')) headers['Authorization'] = `Bearer ${token}`;
  if (opts.form) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(Object.entries(opts.form).map(([k, v]) => [k, String(v)]));
  } else if (opts.body instanceof FormData || opts.body instanceof Blob || typeof opts.body === 'string') {
    body = opts.body;
  } else if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  let res: Response;
  try {
    res = await fetch(path.startsWith('/') ? apiBase() + path : path, { method, headers, body, signal: opts.signal });
  } catch (err) {
    if ((err as Error).name === 'AbortError') throw err;
    throw new ApiError('Cannot reach ControlARR (is the server running?)', 0);
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown = text;
  if ((res.headers.get('content-type') ?? '').includes('json') && text) {
    try {
      data = JSON.parse(text);
    } catch {
      /* keep text */
    }
  }
  if (!res.ok) {
    const d = data as { error?: string; message?: string; hint?: string; login?: boolean } | string;
    if (res.status === 401 && typeof d !== 'string' && d.login) window.dispatchEvent(new Event(AUTH_EVENT));
    const msg = typeof d === 'string' ? d || `HTTP ${res.status}` : (d.error ?? d.message ?? `HTTP ${res.status}`);
    throw new ApiError(String(msg).slice(0, 300), res.status, typeof d === 'string' ? undefined : d.hint);
  }
  return data as T;
}

/** Path through the gateway's authenticated passthrough to one service instance. */
export const svc = (instanceId: string, path: string) => `/api/i/${instanceId}${path.startsWith('/') ? path : `/${path}`}`;

export function errorText(err: unknown): string {
  if (err instanceof ApiError) return err.hint ? `${err.message}. ${err.hint}` : err.message;
  return (err as Error)?.message ?? String(err);
}
