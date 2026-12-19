const SERVER_URL_STORAGE_KEY = 'lifesync_server_url';
export const SERVER_URL_CHANGED_EVENT = 'lifesync:server-url-changed';

export interface ApiRequestOptions extends Omit<RequestInit, 'headers'> {
  headers?: Record<string, string>;
  token?: string | null;
  timeoutMs?: number;
}

export function normalizeServerOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = trimmed.includes('://') ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (!host || (!host.includes('.') && host !== 'localhost' && host !== '127.0.0.1')) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function getApiBaseUrl(): string {
  try {
    if (typeof window === 'undefined') return '';
    const stored = window.localStorage.getItem(SERVER_URL_STORAGE_KEY) || '';
    return normalizeServerOrigin(stored) || '';
  } catch {
    return '';
  }
}

export function setApiBaseUrl(raw: string): { ok: boolean; value: string; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem(SERVER_URL_STORAGE_KEY);
        window.dispatchEvent(new CustomEvent(SERVER_URL_CHANGED_EVENT, { detail: '' }));
      }
    } catch {
      // ignore storage errors
    }
    return { ok: true, value: '' };
  }
  const normalized = normalizeServerOrigin(trimmed);
  if (!normalized) {
    return {
      ok: false,
      value: '',
      error: 'Enter a valid server URL like https://your-lifesync-server.com.',
    };
  }
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(SERVER_URL_STORAGE_KEY, normalized);
      window.dispatchEvent(new CustomEvent(SERVER_URL_CHANGED_EVENT, { detail: normalized }));
    }
  } catch {
    return { ok: false, value: '', error: 'Could not save server URL on this device.' };
  }
  return { ok: true, value: normalized };
}

export function resolveApiUrl(path: string): string {
  const rel = path.startsWith('/') ? path : `/${path}`;
  const base = getApiBaseUrl();
  return base ? `${base}${rel}` : rel;
}

export function isLikelyStaticApkShell(): boolean {
  if (typeof window === 'undefined') return false;
  const proto = window.location.protocol;
  if (proto === 'capacitor:' || proto === 'file:') return true;
  const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
  if (cap && typeof cap.isNativePlatform === 'function' && cap.isNativePlatform()) {
    return !getApiBaseUrl() && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
  }
  return false;
}

export async function apiRequest<T = unknown>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<{ ok: boolean; status: number; data?: T; error?: string; isHtmlResponse?: boolean }> {
  const { token, timeoutMs = 15000, headers = {}, ...rest } = options;

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      status: 0,
      error: 'No internet connection detected. Please turn on mobile data or Wi-Fi and try again.',
    };
  }

  const url = resolveApiUrl(path);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const reqHeaders: Record<string, string> = {
    Accept: 'application/json',
    ...headers,
  };
  if (rest.body !== undefined && !reqHeaders['Content-Type']) {
    reqHeaders['Content-Type'] = 'application/json';
  }
  if (token) {
    reqHeaders.Authorization = `Bearer ${token}`;
  }

  try {
    const res = await fetch(url, {
      ...rest,
      headers: reqHeaders,
      signal: controller.signal,
    });

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const rawText = await res.text();
    const trimmed = rawText.trimStart();
    const looksLikeHtml =
      contentType.includes('text/html') ||
      trimmed.startsWith('<!doctype') ||
      trimmed.startsWith('<!DOCTYPE') ||
      trimmed.startsWith('<html');

    let parsed: Record<string, unknown> | null = null;
    if (rawText && !looksLikeHtml && (contentType.includes('application/json') || trimmed.startsWith('{') || trimmed.startsWith('['))) {
      try {
        parsed = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
    }

    if (looksLikeHtml) {
      return {
        ok: false,
        status: res.status,
        isHtmlResponse: true,
        error:
          'No live LifeSync server responded at this address (received a web page instead of API data). Enter your live HTTPS server URL to sync and sign in.',
      };
    }

    if (!res.ok) {
      if (parsed && typeof parsed.error === 'string') {
        return { ok: false, status: res.status, error: parsed.error };
      }
      if (res.status === 404) {
        return { ok: false, status: res.status, error: 'Server endpoint not found (404). Make sure the server is running and updated.' };
      }
      if (res.status >= 500) {
        return { ok: false, status: res.status, error: 'Server error. Please wait a moment and try again.' };
      }
      return { ok: false, status: res.status, error: `Request failed (HTTP ${res.status}).` };
    }

    if (!parsed) {
      return {
        ok: false,
        status: res.status,
        isHtmlResponse: true,
        error: 'Unexpected non-JSON response from server. Check your server URL and try again.',
      };
    }

    return { ok: true, status: res.status, data: parsed as T };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return {
        ok: false,
        status: 0,
        error: 'Connection timed out. Please check your phone network and try again.',
      };
    }
    return {
      ok: false,
      status: 0,
      error:
        'Unable to connect to the LifeSync server. Check your internet connection or configure your live Server URL.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function safeParseJson<T = Record<string, unknown>>(
  res: Response,
): Promise<{ data: T | null; isHtml: boolean }> {
  const contentType = (res.headers.get('content-type') || '').toLowerCase();
  const text = await res.text();
  const trimmed = text.trimStart();
  const isHtml =
    contentType.includes('text/html') ||
    trimmed.startsWith('<!doctype') ||
    trimmed.startsWith('<!DOCTYPE') ||
    trimmed.startsWith('<html');
  if (!text || isHtml) return { data: null, isHtml };
  try {
    return { data: JSON.parse(text) as T, isHtml: false };
  } catch {
    return { data: null, isHtml: false };
  }
}
