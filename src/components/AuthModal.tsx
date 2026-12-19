import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  LogIn,
  RefreshCw,
  Server,
  UserPlus,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useLifeSync } from '../context/LifeSyncContext.tsx';
import { isLikelyStaticApkShell } from '../utils/apiClient.ts';

export const AuthModal: React.FC = () => {
  const {
    authModalOpen,
    authModalMode,
    authNotice,
    serverUrl,
    saveServerUrl,
    closeAuthModal,
    signIn,
    signUp,
    checkConnection,
  } = useAuth();
  const { needsServerConfig } = useLifeSync();
  const [mode, setMode] = useState<'signin' | 'signup'>(authModalMode);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connStatus, setConnStatus] = useState<{ ok: boolean; message: string } | null>(null);
  const [checkingConn, setCheckingConn] = useState(false);
  const [showServerConfig, setShowServerConfig] = useState(false);
  const [serverDraft, setServerDraft] = useState(serverUrl);
  const [serverSavedMsg, setServerSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    setMode(authModalMode);
    setError(null);
    setConnStatus(null);
    setServerDraft(serverUrl);
    setServerSavedMsg(null);
    if (isLikelyStaticApkShell() || needsServerConfig) {
      setShowServerConfig(true);
    }
  }, [authModalMode, authModalOpen, serverUrl, needsServerConfig]);

  if (!authModalOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setConnStatus(null);
    setSubmitting(true);
    try {
      const result =
        mode === 'signup'
          ? await signUp({ name: name.trim(), email: email.trim(), password })
          : await signIn({ email: email.trim(), password });

      if (!result.ok) {
        setError(result.error || 'Authentication failed. Please try again.');
        if (result.isHtmlResponse) {
          setShowServerConfig(true);
        }
      } else {
        setName('');
        setEmail('');
        setPassword('');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleTestConnection = async () => {
    setCheckingConn(true);
    setConnStatus(null);
    try {
      const status = await checkConnection();
      setConnStatus(status);
      if (status.isHtmlResponse) {
        setShowServerConfig(true);
      }
    } finally {
      setCheckingConn(false);
    }
  };

  const handleSaveServerUrl = async () => {
    setServerSavedMsg(null);
    setError(null);
    setConnStatus(null);
    const res = saveServerUrl(serverDraft);
    if (!res.ok) {
      setError(res.error || 'Invalid server URL.');
      return;
    }
    setServerSavedMsg(
      serverDraft.trim() ? 'Server URL saved. Testing connection...' : 'Reset to default server URL. Testing...',
    );
    setCheckingConn(true);
    try {
      const status = await checkConnection();
      setConnStatus(status);
      setServerSavedMsg(null);
    } finally {
      setCheckingConn(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4 overflow-y-auto">
      <div className="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden my-auto">
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">
              {mode === 'signup' ? 'Create LifeSync Account' : 'Sign In to LifeSync'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Works directly on desktop and installed phone apps
            </p>
          </div>
          <button
            type="button"
            onClick={closeAuthModal}
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 pt-4">
          <div className="grid grid-cols-2 p-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-xs font-semibold">
            <button
              type="button"
              onClick={() => {
                setMode('signin');
                setError(null);
              }}
              className={`py-2 rounded-md transition-colors ${
                mode === 'signin'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('signup');
                setError(null);
              }}
              className={`py-2 rounded-md transition-colors ${
                mode === 'signup'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200'
              }`}
            >
              Create Account
            </button>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          {authNotice && (
            <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 flex items-start gap-2 text-xs text-emerald-800 dark:text-emerald-200">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{authNotice}</span>
            </div>
          )}

          {mode === 'signup' && (
            <div className="space-y-1">
              <label htmlFor="auth-name" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Full Name
              </label>
              <input
                id="auth-name"
                type="text"
                required
                minLength={2}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Your name"
                autoComplete="name"
                className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>
          )}

          <div className="space-y-1">
            <label htmlFor="auth-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Email Address
            </label>
            <input
              id="auth-email"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              autoComplete="email"
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="space-y-1">
            <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Password
            </label>
            <div className="relative">
              <input
                id="auth-password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={mode === 'signup' ? 6 : 1}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'signup' ? 'At least 6 characters' : 'Enter password'}
                autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                className="w-full pl-3.5 pr-10 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {error && (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 flex items-start gap-2 text-xs text-rose-700 dark:text-rose-200">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {connStatus && (
            <div
              className={`p-3 rounded-lg border flex items-start gap-2 text-xs ${
                connStatus.ok
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-200'
                  : 'bg-amber-50 dark:bg-amber-950/40 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-200'
              }`}
            >
              {connStatus.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <span>{connStatus.message}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 py-2.5 text-sm font-semibold text-white transition-colors"
          >
            {submitting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : mode === 'signup' ? (
              <UserPlus className="w-4 h-4" />
            ) : (
              <LogIn className="w-4 h-4" />
            )}
            <span>{submitting ? 'Connecting...' : mode === 'signup' ? 'Create Account' : 'Sign In'}</span>
          </button>

          <div className="flex items-center justify-between gap-2 pt-1 text-xs">
            <button
              type="button"
              onClick={handleTestConnection}
              disabled={checkingConn}
              className="inline-flex items-center gap-1.5 py-1.5 font-medium text-slate-600 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingConn ? 'animate-spin' : ''}`} />
              <span>{checkingConn ? 'Testing...' : 'Test Connection'}</span>
            </button>

            <button
              type="button"
              onClick={() => setShowServerConfig((v) => !v)}
              className="inline-flex items-center gap-1.5 py-1.5 font-medium text-slate-600 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400"
            >
              <Server className="w-3.5 h-3.5" />
              <span>Configure Server URL</span>
            </button>
          </div>

          {showServerConfig && (
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 space-y-2">
              <label htmlFor="auth-server-url" className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                Live LifeSync Server URL (for installed Android APK)
              </label>
              <div className="flex gap-2">
                <input
                  id="auth-server-url"
                  type="text"
                  inputMode="url"
                  value={serverDraft}
                  onChange={(e) => setServerDraft(e.target.value)}
                  placeholder="https://your-lifesync-server.com"
                  className="flex-1 min-w-0 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-mono"
                />
                <button
                  type="button"
                  disabled={checkingConn}
                  onClick={() => void handleSaveServerUrl()}
                  className="px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold shrink-0 disabled:opacity-60"
                >
                  Save &amp; Test
                </button>
              </div>
              {serverSavedMsg && (
                <p className="text-[11px] text-emerald-700 dark:text-emerald-400">{serverSavedMsg}</p>
              )}
              <p className="text-[11px] text-slate-500">
                Leave blank when opening LifeSync directly in a phone browser (PWA).
              </p>
            </div>
          )}
        </form>
      </div>
    </div>
  );
};
