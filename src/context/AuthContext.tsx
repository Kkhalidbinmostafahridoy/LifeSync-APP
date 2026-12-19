import React, { createContext, useCallback, useContext, useState } from 'react';
import { localSignIn, localSignUp } from '../services/localAuthService.ts';
import { apiRequest, getApiBaseUrl, setApiBaseUrl } from '../utils/apiClient.ts';

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  createdAt: string;
}

interface AuthResponsePayload {
  token: string;
  expiresAt: string;
  user: AuthUser;
}

interface AuthActionResult {
  ok: boolean;
  error?: string;
  isHtmlResponse?: boolean;
}

interface AuthContextValue {
  user: AuthUser | null;
  token: string | null;
  authModalOpen: boolean;
  authModalMode: 'signin' | 'signup';
  authNotice: string | null;
  serverUrl: string;
  saveServerUrl: (url: string) => { ok: boolean; error?: string };
  openAuthModal: (mode?: 'signin' | 'signup', notice?: string | null) => void;
  closeAuthModal: () => void;
  signUp: (params: { name: string; email: string; password: string }) => Promise<AuthActionResult>;
  signIn: (params: { email: string; password: string }) => Promise<AuthActionResult>;
  signOut: () => Promise<void>;
  checkConnection: () => Promise<{ ok: boolean; message: string; isHtmlResponse?: boolean }>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Keep bearer token strictly in React memory (never persisted to localStorage/sessionStorage)
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'signin' | 'signup'>('signin');
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [serverUrl, setServerUrl] = useState<string>(() => getApiBaseUrl());

  const saveServerUrl = useCallback((raw: string) => {
    const res = setApiBaseUrl(raw);
    if (res.ok) setServerUrl(res.value);
    return { ok: res.ok, error: res.error };
  }, []);

  const openAuthModal = useCallback((mode: 'signin' | 'signup' = 'signin', notice: string | null = null) => {
    setAuthModalMode(mode);
    setAuthNotice(notice);
    setAuthModalOpen(true);
  }, []);

  const closeAuthModal = useCallback(() => {
    setAuthModalOpen(false);
    setAuthNotice(null);
  }, []);

  const signUp = useCallback(async (params: { name: string; email: string; password: string }) => {
    const res = await apiRequest<AuthResponsePayload>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(params),
    });
    if (res.isHtmlResponse) {
      const localRes = await localSignUp(params);
      if (!localRes.ok || !localRes.user || !localRes.token) {
        return { ok: false, error: localRes.error || 'Could not create account.' };
      }
      setToken(localRes.token);
      setUser(localRes.user);
      setAuthNotice(null);
      setAuthModalOpen(false);
      return { ok: true };
    }
    if (!res.ok || !res.data) {
      return {
        ok: false,
        error: res.error || 'Could not create account.',
      };
    }
    setToken(res.data.token);
    setUser(res.data.user);
    setAuthNotice(null);
    setAuthModalOpen(false);
    return { ok: true };
  }, []);

  const signIn = useCallback(async (params: { email: string; password: string }) => {
    const res = await apiRequest<AuthResponsePayload>('/api/auth/signin', {
      method: 'POST',
      body: JSON.stringify(params),
    });
    if (res.isHtmlResponse) {
      const localRes = await localSignIn(params);
      if (!localRes.ok || !localRes.user || !localRes.token) {
        return { ok: false, error: localRes.error || 'Invalid email or password.' };
      }
      setToken(localRes.token);
      setUser(localRes.user);
      setAuthNotice(null);
      setAuthModalOpen(false);
      return { ok: true };
    }
    if (!res.ok || !res.data) {
      return {
        ok: false,
        error: res.error || 'Could not sign in.',
      };
    }
    setToken(res.data.token);
    setUser(res.data.user);
    setAuthNotice(null);
    setAuthModalOpen(false);
    return { ok: true };
  }, []);

  const signOut = useCallback(async () => {
    const currentToken = token;
    // Immediately clear session state so logout always works instantaneously on phones
    setToken(null);
    setUser(null);
    setAuthModalMode('signin');
    setAuthNotice('Signed out successfully. Sign in with another account or create a new one.');
    setAuthModalOpen(true);
    if (currentToken && !currentToken.startsWith('local_')) {
      void apiRequest('/api/auth/signout', {
        method: 'POST',
        token: currentToken,
        timeoutMs: 4000,
      });
    }
  }, [token]);

  const checkConnection = useCallback(async () => {
    const res = await apiRequest<{ status: string }>('/api/health', { timeoutMs: 8000 });
    if (res.ok && res.data?.status === 'ok') {
      return { ok: true, message: 'Live server connected — syncing across devices.' };
    }
    if (res.isHtmlResponse) {
      return {
        ok: true,
        message: 'Running smoothly in on-device mode. Add a Server URL only if you want remote sync.',
        isHtmlResponse: true,
      };
    }
    return {
      ok: false,
      message: res.error || 'Could not reach the server.',
      isHtmlResponse: res.isHtmlResponse,
    };
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        authModalOpen,
        authModalMode,
        authNotice,
        serverUrl,
        saveServerUrl,
        openAuthModal,
        closeAuthModal,
        signUp,
        signIn,
        signOut,
        checkConnection,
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
