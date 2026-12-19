import React, { createContext, useCallback, useContext, useState } from 'react';
import { apiRequest } from '../utils/apiClient.ts';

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

interface AuthContextValue {
  user: AuthUser | null;
  token: string | null;
  authModalOpen: boolean;
  authModalMode: 'signin' | 'signup';
  openAuthModal: (mode?: 'signin' | 'signup') => void;
  closeAuthModal: () => void;
  signUp: (params: { name: string; email: string; password: string }) => Promise<{ ok: boolean; error?: string }>;
  signIn: (params: { email: string; password: string }) => Promise<{ ok: boolean; error?: string }>;
  signOut: () => Promise<void>;
  checkConnection: () => Promise<{ ok: boolean; message: string }>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  // Keep bearer token strictly in React memory (never persisted to localStorage/sessionStorage)
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'signin' | 'signup'>('signin');

  const openAuthModal = useCallback((mode: 'signin' | 'signup' = 'signin') => {
    setAuthModalMode(mode);
    setAuthModalOpen(true);
  }, []);

  const closeAuthModal = useCallback(() => {
    setAuthModalOpen(false);
  }, []);

  const signUp = useCallback(async (params: { name: string; email: string; password: string }) => {
    const res = await apiRequest<AuthResponsePayload>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(params),
    });
    if (!res.ok || !res.data) {
      return { ok: false, error: res.error || 'Could not create account.' };
    }
    setToken(res.data.token);
    setUser(res.data.user);
    setAuthModalOpen(false);
    return { ok: true };
  }, []);

  const signIn = useCallback(async (params: { email: string; password: string }) => {
    const res = await apiRequest<AuthResponsePayload>('/api/auth/signin', {
      method: 'POST',
      body: JSON.stringify(params),
    });
    if (!res.ok || !res.data) {
      return { ok: false, error: res.error || 'Could not sign in.' };
    }
    setToken(res.data.token);
    setUser(res.data.user);
    setAuthModalOpen(false);
    return { ok: true };
  }, []);

  const signOut = useCallback(async () => {
    if (token) {
      await apiRequest('/api/auth/signout', { method: 'POST', token });
    }
    setToken(null);
    setUser(null);
  }, [token]);

  const checkConnection = useCallback(async () => {
    const res = await apiRequest<{ status: string }>('/api/health', { timeoutMs: 8000 });
    if (res.ok && res.data?.status === 'ok') {
      return { ok: true, message: 'Server connection OK — ready for sign up and sign in.' };
    }
    return { ok: false, message: res.error || 'Could not reach the server.' };
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        token,
        authModalOpen,
        authModalMode,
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
