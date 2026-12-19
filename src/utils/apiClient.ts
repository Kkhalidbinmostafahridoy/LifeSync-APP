export interface ApiRequestOptions extends Omit<RequestInit, 'headers'> {
  headers?: Record<string, string>;
  token?: string | null;
  timeoutMs?: number;
}

export async function apiRequest<T = unknown>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<{ ok: boolean; status: number; data?: T; error?: string }> {
  const { token, timeoutMs = 15000, headers = {}, ...rest } = options;

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      status: 0,
      error: 'No internet connection detected. Please turn on mobile data or Wi-Fi and try again.',
    };
  }

  // Always use same-origin relative /api/* paths so installed phones never hit localhost
  const url = path.startsWith('/') ? path : `/${path}`;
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

    const contentType = res.headers.get('content-type') || '';
    const rawText = await res.text();
    let parsed: Record<string, unknown> | null = null;

    if (rawText && contentType.includes('application/json')) {
      try {
        parsed = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
    }

    if (!res.ok) {
      if (parsed && typeof parsed.error === 'string') {
        return { ok: false, status: res.status, error: parsed.error };
      }
      if (res.status === 404) {
        return { ok: false, status: res.status, error: 'Server endpoint not found (404). Make sure the app is updated and running.' };
      }
      if (res.status >= 500) {
        return { ok: false, status: res.status, error: 'Server error. Please wait a moment and try again.' };
      }
      if (!contentType.includes('application/json')) {
        return {
          ok: false,
          status: res.status,
          error: 'Could not reach the LifeSync server (received a web login or proxy page instead of API data). Open the Shared App URL in your phone browser.',
        };
      }
      return { ok: false, status: res.status, error: `Request failed (HTTP ${res.status}).` };
    }

    if (!parsed) {
      return {
        ok: false,
        status: res.status,
        error: 'Unexpected response from server. Please refresh and try again.',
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
      error: 'Unable to connect to the server. Make sure you are using the live Shared App URL (not localhost) and have an active connection.',
    };
  } finally {
    clearTimeout(timer);
  }
}
