'use client';

import { API_BASE } from './config';

const KEY = 'suave_token';
const DEVICE_KEY = 'suave_device';

// localStorage throws in some private modes and sandboxed frames; a session
// that cannot be stored should read as signed out, not crash the page.
function store(): Storage | null {
  try { return typeof window === 'undefined' ? null : window.localStorage; } catch { return null; }
}

export const auth = {
  get: () => store()?.getItem(KEY) ?? null,
  set: (t: string) => store()?.setItem(KEY, t),
  clear: () => store()?.removeItem(KEY),
};

/** The "remember this device" token, exchanged for a session without a code. */
export const device = {
  get: () => store()?.getItem(DEVICE_KEY) ?? null,
  set: (t: string) => store()?.setItem(DEVICE_KEY, t),
  clear: () => store()?.removeItem(DEVICE_KEY),
};

export interface TokenClaims {
  sub: string;
  vendorId: string | null;
  roles: string[];
  act?: { email: string; agency: string } | null;
}

/** Display only: the server verifies the signature on every request. */
export function claims(): TokenClaims | null {
  const t = auth.get();
  if (!t) return null;
  try {
    return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
  } catch { return null; }
}

/** An authenticated call came back 401: the session is gone, so go to sign-in. */
function handleUnauthorized(status: number, hadToken: boolean): boolean {
  if (status !== 401 || !hadToken) return false;
  auth.clear();
  if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
    window.location.href = '/login';
  }
  return true;
}

export async function req<T = any>(path: string, opts: RequestInit = {}): Promise<T> {
  const token = auth.get();
  const res = await fetch(`${API_BASE}${path}`, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(opts.headers || {}),
    },
  });
  if (handleUnauthorized(res.status, !!token)) throw new Error('Your session has ended. Please sign in again.');
  if (!res.ok) {
    const body = await res.json().catch(() => ({ message: res.statusText }));
    const msg = Array.isArray(body.message) ? body.message.join(', ') : body.message;
    const err = new Error(msg || `Request failed (${res.status})`) as Error & { status?: number; code?: string };
    err.status = res.status;
    if (body?.code) err.code = body.code;
    throw err;
  }
  const text = await res.text();
  return (text ? JSON.parse(text) : null) as T;
}

export interface Session { accessToken: string; idleMinutes: number; deviceToken?: string }
export interface Me { id: string; name?: string | null; email?: string | null; phone?: string | null }

export const api = {
  requestOtp: (destination: string) =>
    req<{ sent: true }>('/auth/otp/request', { method: 'POST', body: JSON.stringify({ destination }) }),

  async verifyOtp(destination: string, code: string, remember: boolean): Promise<Session> {
    const s = await req<Session>('/auth/otp/verify', {
      method: 'POST', body: JSON.stringify({ destination, code, remember }),
    });
    if (s.deviceToken) device.set(s.deviceToken);
    return s;
  },

  /** Silent re-auth on a remembered device. Resolves null when there is none. */
  async deviceLogin(): Promise<Session | null> {
    const deviceToken = device.get();
    if (!deviceToken) return null;
    try {
      const s = await req<Session>('/auth/device/login', { method: 'POST', body: JSON.stringify({ deviceToken }) });
      // The token is rotated on every use; keeping the old one would fail next time.
      if (s.deviceToken) device.set(s.deviceToken);
      return s;
    } catch {
      device.clear();
      return null;
    }
  },

  me: () => req<Me>('/auth/me'),
  refresh: () => req<Session>('/auth/refresh', { method: 'POST' }),

  async logout(): Promise<void> {
    // Forget the device too: signing out on a shared front-desk machine must
    // not leave the next person a way back in without a code.
    const deviceToken = device.get() ?? undefined;
    try {
      await req('/auth/logout', { method: 'POST', body: JSON.stringify({ deviceToken }) });
    } finally {
      device.clear();
      auth.clear();
    }
  },
};
