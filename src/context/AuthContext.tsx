import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { localSignIn, localSignUp } from '../services/localAuthService.ts';
import {
  apiRequest,
  isServerUnavailableResult,
  setInMemoryAuthToken,
  shouldUseLocalMode,
} from '../utils/apiClient.ts';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  createdAt: string;
  status?: string;
}

interface AuthResponsePayload {
  token: string;
  expiresAt: string;
  user: AuthUser;
}

interface AuthActionResult {
  ok: boolean;
  error?: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  token: string | null;
  authLoading: boolean;
  authNotice: string | null;
  signUp: (params: { name: string; email: string; password: string }) => Promise<AuthActionResult>;
  signIn: (params: { email: string; password: string }) => Promise<AuthActionResult>;
  signOut: () => Promise<void>;
  clearAuthNotice: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function syncAuthRouteHash(authenticated: boolean): void {
  if (typeof window === 'undefined') return;
  const target = authenticated ? '#/dashboard' : '#/auth';
  if (window.location.hash !== target) {
    try {
      window.history.replaceState(null, '', target);
    } catch {
      window.location.hash = target;
    }
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Session token kept strictly in JS memory + HttpOnly server cookie (never persisted to localStorage)
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authLoading, setAuthLoading] = useState<boolean>(() => !shouldUseLocalMode());
  const [authNotice, setAuthNotice] = useState<string | null>(null);

  // Restore active HttpOnly session across page refreshes & server restarts
  useEffect(() => {
    let cancelled = false;
    if (shouldUseLocalMode()) {
      setAuthLoading(false);
      return;
    }
    const restoreSession = async () => {
      try {
        const res = await apiRequest<{ user: AuthUser }>('/api/auth/me', { timeoutMs: 6000 });
        if (!cancelled && res.ok && res.data?.user) {
          setUser(res.data.user);
          syncAuthRouteHash(true);
        }
      } catch {
        // remain logged out
      } finally {
        if (!cancelled) {
          setAuthLoading(false);
        }
      }
    };
    void restoreSession();
    return () => {
      cancelled = true;
    };
  }, []);

  // Enforce private route protection whenever logged out
  useEffect(() => {
    if (typeof window === 'undefined' || authLoading) return;
    if (!user) {
      syncAuthRouteHash(false);
      const onHashChange = () => {
        if (window.location.hash !== '#/auth') {
          syncAuthRouteHash(false);
        }
      };
      window.addEventListener('hashchange', onHashChange);
      return () => window.removeEventListener('hashchange', onHashChange);
    }
    return undefined;
  }, [user, authLoading]);

  const clearAuthNotice = useCallback(() => {
    setAuthNotice(null);
  }, []);

  const signUp = useCallback(async (params: { name: string; email: string; password: string }) => {
    try {
      const tryLocal = async () => {
        const localRes = await localSignUp(params);
        if (!localRes.ok || !localRes.user || !localRes.token) {
          return { ok: false, error: localRes.error || 'Could not create account.' };
        }
        setInMemoryAuthToken(localRes.token);
        setToken(localRes.token);
        setUser(localRes.user);
        setAuthNotice(null);
        syncAuthRouteHash(true);
        return { ok: true };
      };

      if (shouldUseLocalMode()) {
        return await tryLocal();
      }

      const res = await apiRequest<AuthResponsePayload>('/api/auth/signup', {
        method: 'POST',
        body: JSON.stringify(params),
      });
      if (isServerUnavailableResult(res)) {
        return await tryLocal();
      }
      if (!res.ok || !res.data) {
        return {
          ok: false,
          error: res.error || 'Could not create account.',
        };
      }
      setInMemoryAuthToken(res.data.token);
      setToken(res.data.token);
      setUser(res.data.user);
      setAuthNotice(null);
      syncAuthRouteHash(true);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Could not create account.',
      };
    }
  }, []);

  const signIn = useCallback(async (params: { email: string; password: string }) => {
    try {
      const tryLocal = async () => {
        const localRes = await localSignIn(params);
        if (!localRes.ok || !localRes.user || !localRes.token) {
          return { ok: false, error: localRes.error || 'Invalid email or password.' };
        }
        setInMemoryAuthToken(localRes.token);
        setToken(localRes.token);
        setUser(localRes.user);
        setAuthNotice(null);
        syncAuthRouteHash(true);
        return { ok: true };
      };

      if (shouldUseLocalMode()) {
        return await tryLocal();
      }

      const res = await apiRequest<AuthResponsePayload>('/api/auth/signin', {
        method: 'POST',
        body: JSON.stringify(params),
      });
      if (isServerUnavailableResult(res)) {
        return await tryLocal();
      }
      if (!res.ok || !res.data) {
        return {
          ok: false,
          error: res.error || 'Could not sign in.',
        };
      }
      setInMemoryAuthToken(res.data.token);
      setToken(res.data.token);
      setUser(res.data.user);
      setAuthNotice(null);
      syncAuthRouteHash(true);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Could not sign in.',
      };
    }
  }, []);

  const signOut = useCallback(async () => {
    const currentToken = token;
    // Immediately clear session state and redirect to the dedicated authentication landing page
    setInMemoryAuthToken(null);
    setToken(null);
    setUser(null);
    setAuthNotice('Signed out successfully. Sign in with your account or create a new one.');
    syncAuthRouteHash(false);
    if (!shouldUseLocalMode() && !currentToken?.startsWith('local_')) {
      await apiRequest('/api/auth/signout', {
        method: 'POST',
        token: currentToken,
        timeoutMs: 3000,
      }).catch(() => undefined);
    }
  }, [token]);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        authLoading,
        authNotice,
        signUp,
        signIn,
        signOut,
        clearAuthNotice,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
