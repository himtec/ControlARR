import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { Preferences } from '@capacitor/preferences';
import type { AuthStatus } from '@controlarr/shared';
import { api, setSessionToken } from './api';
import { ControlArr, PREF, isNative } from './native';

export const AUTH_KEY = ['auth-status'] as const;

/** Whether the login is on, a password exists, and this browser or phone is signed in. */
export function useAuthStatus() {
  return useQuery({
    queryKey: AUTH_KEY,
    queryFn: () => api<AuthStatus>('/api/auth/status'),
    // Never from the offline cache: it decides whether anything else is shown.
    meta: { persist: false },
    staleTime: 60_000,
    retry: 1,
  });
}

/** The widget and the background worker are native code; they read the token from Preferences. */
async function shareTokenWithNative(token: string | null) {
  if (!isNative()) return;
  if (token) await Preferences.set({ key: PREF.token, value: token });
  else await Preferences.remove({ key: PREF.token });
  await ControlArr.syncBackground().catch(() => undefined);
  await ControlArr.refreshWidget().catch(() => undefined);
}

export async function signIn(password: string): Promise<void> {
  if (isNative()) {
    const r = await api<{ token: string; imageToken: string }>('/api/auth/login', { body: { password, client: 'app', label: 'Android app' } });
    setSessionToken(r.token, r.imageToken);
    await shareTokenWithNative(r.token);
  } else await api('/api/auth/login', { body: { password } });
}

/** Forget this device's session and everything cached from the server. */
export async function signOut(qc: QueryClient): Promise<void> {
  await api('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
  await forgetSession(qc);
}

export async function forgetSession(qc: QueryClient): Promise<void> {
  setSessionToken(null);
  await shareTokenWithNative(null);
  qc.clear();
  try {
    localStorage.removeItem('controlarr-cache');
  } catch {
    /* private mode */
  }
  await qc.invalidateQueries({ queryKey: AUTH_KEY });
}

export const useRefreshAuth = () => {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: AUTH_KEY });
};
