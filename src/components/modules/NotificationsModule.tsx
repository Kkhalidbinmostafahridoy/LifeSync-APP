import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Bell,
  CheckCircle2,
  Clock,
  Cpu,
  Eye,
  EyeOff,
  HelpCircle,
  Key,
  Mail,
  MessageSquare,
  Play,
  RefreshCw,
  Send,
  Server,
  Settings2,
  Shield,
  Smartphone,
  Trash2,
  XCircle,
} from 'lucide-react';
import { useLifeSync } from '../../context/LifeSyncContext.tsx';
import type {
  NotificationChannelType,
  NotificationDiagnosticsData,
} from '../../types/notifications.ts';
import { apiRequest, isServerUnavailableResult, shouldUseLocalMode } from '../../utils/apiClient.ts';
import { formatIsoToDhaka12h } from '../../utils/dhakaTime.ts';

interface ChannelStatusDetail {
  channel: string;
  status: string;
  expectedStatus: string;
  recipient: string;
  providerResponse: string | null;
  error: string | null;
}

interface TestRunResult {
  success: boolean;
  overallStatus: string;
  message: string;
  channelStatuses: Record<string, ChannelStatusDetail>;
}

export const NotificationsModule: React.FC = () => {
  const { store, updateStore, connectionMode } = useLifeSync();
  const [activeSubTab, setActiveSubTab] = useState<'bench' | 'queue' | 'logs' | 'settings'>('bench');
  const [testChannel, setTestChannel] = useState<'both' | 'email' | 'whatsapp' | 'windows_toast'>('both');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestRunResult | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [workerTicking, setWorkerTicking] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [showToken, setShowToken] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);

  // Diagnostics State
  const [diagnostics, setDiagnostics] = useState<NotificationDiagnosticsData | null>(null);
  const [loadingDiag, setLoadingDiag] = useState(false);

  const prefs = store.notificationPreferences;
  const queue = store.notificationQueue || [];
  const logs = store.notificationEventLogs || [];
  const isLocalOnly = connectionMode === 'local' || shouldUseLocalMode();

  const fetchDiagnostics = async () => {
    if (isLocalOnly) {
      setDiagnostics(null);
      return;
    }
    setLoadingDiag(true);
    try {
      const res = await apiRequest<NotificationDiagnosticsData>('/api/notifications/diagnostics');
      if (res.ok && res.data) {
        setDiagnostics(res.data);
      }
    } catch {
      // keep existing diagnostics
    } finally {
      setLoadingDiag(false);
    }
  };

  useEffect(() => {
    if (isLocalOnly) {
      setDiagnostics(null);
      return;
    }
    void fetchDiagnostics();
    const interval = setInterval(() => void fetchDiagnostics(), 15000);
    return () => clearInterval(interval);
  }, [isLocalOnly]);

  const handleRunTest = async (channelOverride?: 'both' | 'email' | 'whatsapp' | 'windows_toast') => {
    const ch = channelOverride || testChannel;
    if (isLocalOnly) {
      setTestResult({
        success: false,
        overallStatus: 'offline_device_mode',
        message:
          'Running in on-device offline mode. Connect to the live LifeSync server to dispatch real SMTP Email or Meta WhatsApp API messages.',
        channelStatuses: {},
      });
      return;
    }
    setTesting(true);
    setTestResult(null);
    try {
      const res = await apiRequest<{
        success?: boolean;
        overallStatus?: string;
        message?: string;
        channelStatuses?: Record<string, ChannelStatusDetail>;
        store?: typeof store;
      }>('/api/notifications/test', {
        method: 'POST',
        body: JSON.stringify({ channel: ch }),
      });
      if (isServerUnavailableResult(res)) {
        setTestResult({
          success: false,
          overallStatus: 'offline_device_mode',
          message:
            'Backend notification service is currently unavailable. Please retry when connected.',
          channelStatuses: {},
        });
        return;
      }
      const data = res.data;
      setTestResult({
        success: Boolean(res.ok && data?.success),
        overallStatus: data?.overallStatus || (res.ok && data?.success ? 'delivered' : 'failed'),
        message: data?.message || res.error || 'Dispatch completed',
        channelStatuses: data?.channelStatuses || {},
      });

      if (data?.store) {
        await updateStore(() => data.store!);
      } else if (res.ok) {
        const storeRes = await apiRequest<typeof store>('/api/store');
        if (storeRes.ok && storeRes.data) {
          await updateStore(() => storeRes.data!);
        }
      }
      await fetchDiagnostics();
    } catch (err) {
      setTestResult({
        success: false,
        overallStatus: 'failed',
        message: err instanceof Error ? err.message : 'Network test error',
        channelStatuses: {},
      });
    } finally {
      setTesting(false);
    }
  };

  const handleTriggerWorkerTick = async () => {
    if (isLocalOnly) return;
    setWorkerTicking(true);
    try {
      const res = await apiRequest<{ store?: typeof store }>('/api/notifications/worker/tick', {
        method: 'POST',
      });
      if (res.ok && res.data) {
        if (res.data.store) await updateStore(() => res.data!.store!);
        await fetchDiagnostics();
      }
    } finally {
      setWorkerTicking(false);
    }
  };

  const handleRetryItem = async (itemId: string) => {
    if (isLocalOnly) return;
    setRetryingId(itemId);
    try {
      const res = await apiRequest<{ store?: typeof store }>('/api/notifications/retry', {
        method: 'POST',
        body: JSON.stringify({ queueItemId: itemId }),
      });
      if (res.ok && res.data) {
        if (res.data.store) await updateStore(() => res.data!.store!);
        await fetchDiagnostics();
      }
    } finally {
      setRetryingId(null);
    }
  };

  const handleClearQueue = () => {
    void updateStore((prev) => ({
      ...prev,
      notificationQueue: [],
    }));
  };

  const handleSaveCredentials = async () => {
    setSavingSettings(true);
    setSaveSuccess(false);
    try {
      await updateStore((prev) => prev);
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 4000);
      await fetchDiagnostics();
    } finally {
      setSavingSettings(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="text-xl font-bold tracking-tight text-slate-900 dark:text-white">
              Notification Center &amp; Provider Diagnostics
            </h2>
            {diagnostics?.backgroundWorker.active && (
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                Worker Running
              </span>
            )}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Real SMTP Email · Meta WhatsApp Cloud API · Windows Desktop Toast · 20s APScheduler Queue Delivery
          </p>
        </div>

        {/* Tab switcher */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveSubTab('bench')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
              activeSubTab === 'bench'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            Test Bench &amp; Health
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('queue')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
              activeSubTab === 'queue'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            Offline Queue ({queue.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('logs')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
              activeSubTab === 'logs'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            Delivery Logs ({logs.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveSubTab('settings')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
              activeSubTab === 'settings'
                ? 'bg-blue-600 text-white shadow-sm'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            Credentials &amp; Settings
          </button>
        </div>
      </div>

      {/* 5-POINT HEALTH & READINESS MATRIX (Always visible summary card) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 shadow-xs">
        <div className="flex items-center justify-between pb-3 mb-3 border-b border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <Cpu className="w-4 h-4 text-blue-600" />
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-200">
              5-Point Notification Health &amp; Readiness Checklist
            </h3>
          </div>
          <button
            type="button"
            onClick={fetchDiagnostics}
            disabled={loadingDiag}
            className="inline-flex items-center gap-1 text-[11px] text-slate-500 hover:text-blue-600 dark:hover:text-blue-400"
          >
            <RefreshCw className={`w-3 h-3 ${loadingDiag ? 'animate-spin' : ''}`} />
            <span>Refresh Diagnostics</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
          {/* 1. Email SMTP */}
          <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Mail className="w-3.5 h-3.5 text-amber-500" />
                1. Email SMTP
              </span>
              {diagnostics?.emailSmtp.configured ? (
                <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-0.5">
                  <CheckCircle2 className="w-3 h-3" /> Configured
                </span>
              ) : (
                <span className="text-[10px] font-semibold text-rose-500 dark:text-rose-400 flex items-center gap-0.5">
                  <XCircle className="w-3 h-3" /> Missing Keys
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight truncate">
              Host: {diagnostics?.emailSmtp.host || 'smtp.gmail.com'}:{diagnostics?.emailSmtp.port || 587}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight truncate">
              User: {diagnostics?.emailSmtp.senderUser || '(not configured)'}
            </p>
            <p className="text-[10px] text-slate-400">
              App Password: {diagnostics?.emailSmtp.hasAppPassword ? 'Present' : 'Not Set'}
            </p>
          </div>

          {/* 2. WhatsApp API */}
          <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <MessageSquare className="w-3.5 h-3.5 text-emerald-500" />
                2. WhatsApp API
              </span>
              {diagnostics?.whatsappApi.configured ? (
                <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-0.5">
                  <CheckCircle2 className="w-3 h-3" /> Configured
                </span>
              ) : (
                <span className="text-[10px] font-semibold text-rose-500 dark:text-rose-400 flex items-center gap-0.5">
                  <XCircle className="w-3 h-3" /> Missing Keys
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight truncate">
              Phone ID: {diagnostics?.whatsappApi.phoneNumberId || '(not configured)'}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight truncate">
              Token: {diagnostics?.whatsappApi.hasToken ? 'Bearer Active' : 'Not Set'}
            </p>
            <p className="text-[10px] text-slate-400 truncate">
              Recipient: {diagnostics?.whatsappApi.recipientNumber || 'Not Set'}
            </p>
          </div>

          {/* 3. Background Worker */}
          <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Activity className="w-3.5 h-3.5 text-blue-500" />
                3. Worker
              </span>
              {diagnostics?.backgroundWorker.active ? (
                <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-0.5">
                  <CheckCircle2 className="w-3 h-3" /> Active
                </span>
              ) : (
                <span className="text-[10px] font-semibold text-rose-500 dark:text-rose-400 flex items-center gap-0.5">
                  <XCircle className="w-3 h-3" /> Inactive
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight">
              APScheduler: 20s interval
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight">
              Tick Count: #{diagnostics?.backgroundWorker.tickCount ?? 0}
            </p>
            <button
              type="button"
              disabled={workerTicking}
              onClick={handleTriggerWorkerTick}
              className="text-[10px] font-medium text-blue-600 dark:text-blue-400 hover:underline flex items-center gap-1 pt-0.5"
            >
              <Play className={`w-2.5 h-2.5 ${workerTicking ? 'animate-spin' : ''}`} />
              <span>Tick Worker Now</span>
            </button>
          </div>

          {/* 4. Notification Queue */}
          <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-indigo-500" />
                4. Queue Status
              </span>
              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-200 dark:bg-slate-800">
                {diagnostics?.backgroundWorker.queueSummary.totalInQueue ?? queue.length} items
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight flex justify-between">
              <span>Pending / Queued:</span>
              <span className="font-semibold text-amber-600 dark:text-amber-400 font-mono">
                {diagnostics?.backgroundWorker.queueSummary.pending ?? 0}
              </span>
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight flex justify-between">
              <span>Failed Jobs:</span>
              <span className="font-semibold text-rose-600 dark:text-rose-400 font-mono">
                {diagnostics?.backgroundWorker.queueSummary.failed ?? 0}
              </span>
            </p>
            <p className="text-[10px] text-slate-400 flex justify-between">
              <span>Delivered Logs:</span>
              <span className="font-mono text-emerald-600">
                {diagnostics?.backgroundWorker.queueSummary.deliveredLogs ?? logs.length}
              </span>
            </p>
          </div>

          {/* 5. Provider Response & Simulation */}
          <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/40 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Server className="w-3.5 h-3.5 text-purple-500" />
                5. Provider Mode
              </span>
              {diagnostics?.simulationMode ? (
                <span className="text-[10px] font-semibold text-amber-600 dark:text-amber-400">
                  Sandbox Active
                </span>
              ) : (
                <span className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                  Live Dispatch
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-tight">
              {diagnostics?.simulationMode
                ? 'Mock ACK validation for testing pipelines'
                : 'Direct connection to real SMTP & Meta Cloud'}
            </p>
            <div className="pt-0.5">
              <button
                type="button"
                onClick={async () => {
                  await updateStore((prev) => ({
                    ...prev,
                    notificationPreferences: {
                      ...prev.notificationPreferences,
                      simulationMode: !prev.notificationPreferences.simulationMode,
                    },
                  }));
                  await fetchDiagnostics();
                }}
                className="text-[10px] font-medium text-purple-600 dark:text-purple-400 hover:underline"
              >
                {prefs.simulationMode || diagnostics?.simulationMode
                  ? 'Switch to Live Mode'
                  : 'Enable Sandbox Mode'}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* SUBTAB 1: TEST BENCH & LIVE CHANNEL DISPATCH */}
      {activeSubTab === 'bench' && (
        <div className="space-y-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Live Channel Delivery Test Bench
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Execute live transmission tests. Test Both Channels dispatches independent test packets to your Email and WhatsApp endpoints and reports raw provider delivery statuses.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <div className="flex-1 min-w-[240px]">
                <label className="block text-xs text-slate-500 mb-1">Target Channel</label>
                <select
                  value={testChannel}
                  onChange={(e) => setTestChannel(e.target.value as any)}
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-medium text-slate-900 dark:text-white"
                >
                  <option value="both">Test Both Channels (Email &amp; WhatsApp)</option>
                  <option value="email">Email Only ({prefs.emailAddress})</option>
                  <option value="whatsapp">WhatsApp Only ({prefs.whatsappNumber})</option>
                  <option value="windows_toast">Windows Desktop Toast Only</option>
                </select>
              </div>

              <div className="flex items-end gap-2 pt-5">
                <button
                  type="button"
                  disabled={testing}
                  onClick={() => handleRunTest('both')}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-xs font-bold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white shadow-sm disabled:opacity-50 transition-all cursor-pointer"
                >
                  <Send className={`w-3.5 h-3.5 ${testing ? 'animate-bounce' : ''}`} />
                  <span>{testing ? 'Dispatching & Verifying...' : 'Test Both Channels'}</span>
                </button>

                <button
                  type="button"
                  disabled={testing}
                  onClick={() => handleRunTest(testChannel)}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white shadow-sm disabled:opacity-50 transition-all cursor-pointer"
                >
                  <span>Test Selected ({testChannel})</span>
                </button>

                <button
                  type="button"
                  disabled={testing}
                  onClick={() => handleRunTest('windows_toast')}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                  title="Test local Windows Toast"
                >
                  <Smartphone className="w-3.5 h-3.5 text-slate-500" />
                  <span>Toast</span>
                </button>
              </div>
            </div>

            {/* Test Results Card with the EXACT requested table */}
            {testResult && (
              <div
                className={`p-4 rounded-xl border mt-4 space-y-4 ${
                  testResult.overallStatus === 'delivered'
                    ? 'bg-emerald-50/70 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-800'
                    : testResult.overallStatus === 'partial_failed'
                    ? 'bg-amber-50/70 dark:bg-amber-950/20 border-amber-200 dark:border-amber-800'
                    : 'bg-rose-50/70 dark:bg-rose-950/20 border-rose-200 dark:border-rose-800'
                }`}
              >
                {/* Result header */}
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    {testResult.overallStatus === 'delivered' ? (
                      <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                    ) : testResult.overallStatus === 'partial_failed' ? (
                      <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                    ) : (
                      <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
                    )}
                    <div>
                      <h4
                        className={`text-sm font-bold ${
                          testResult.overallStatus === 'delivered'
                            ? 'text-emerald-900 dark:text-emerald-200'
                            : testResult.overallStatus === 'partial_failed'
                            ? 'text-amber-900 dark:text-amber-200'
                            : 'text-rose-900 dark:text-rose-200'
                        }`}
                      >
                        {testResult.overallStatus === 'delivered'
                          ? 'All Channels Delivered Successfully'
                          : testResult.overallStatus === 'partial_failed'
                          ? 'Partial Delivery (One Channel Succeeded, One Failed)'
                          : 'Channel Delivery Failed (Provider Error)'}
                      </h4>
                      <p className="text-xs text-slate-700 dark:text-slate-300 mt-0.5">
                        {testResult.message}
                      </p>
                    </div>
                  </div>

                  <span
                    className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${
                      testResult.overallStatus === 'delivered'
                        ? 'bg-emerald-200 text-emerald-900 dark:bg-emerald-900 dark:text-emerald-100'
                        : testResult.overallStatus === 'partial_failed'
                        ? 'bg-amber-200 text-amber-900 dark:bg-amber-900 dark:text-amber-100'
                        : 'bg-rose-200 text-rose-900 dark:bg-rose-900 dark:text-rose-100'
                    }`}
                  >
                    {testResult.overallStatus}
                  </span>
                </div>

                {/* Delivery Status Table Requested by User */}
                {Object.keys(testResult.channelStatuses).length > 0 && (
                  <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900">
                    <table className="w-full text-left text-xs">
                      <thead className="bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 font-semibold uppercase text-[10px]">
                        <tr>
                          <th className="px-3.5 py-2.5">Channel</th>
                          <th className="px-3.5 py-2.5">Recipient</th>
                          <th className="px-3.5 py-2.5">Expected Status</th>
                          <th className="px-3.5 py-2.5">Actual Status</th>
                          <th className="px-3.5 py-2.5">Provider Response / Error Message</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                        {Object.values(testResult.channelStatuses).map((item) => (
                          <tr key={item.channel} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/40">
                            <td className="px-3.5 py-3 font-semibold uppercase font-mono text-[11px] text-slate-900 dark:text-white flex items-center gap-1.5">
                              {item.channel === 'email' ? (
                                <Mail className="w-3.5 h-3.5 text-amber-500" />
                              ) : item.channel === 'whatsapp' ? (
                                <MessageSquare className="w-3.5 h-3.5 text-emerald-500" />
                              ) : (
                                <Smartphone className="w-3.5 h-3.5 text-blue-500" />
                              )}
                              <span>{item.channel}</span>
                            </td>
                            <td className="px-3.5 py-3 text-slate-600 dark:text-slate-300 font-mono text-[11px]">
                              {item.recipient}
                            </td>
                            <td className="px-3.5 py-3 text-slate-500">
                              <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-mono">
                                Sent / Delivered
                              </span>
                            </td>
                            <td className="px-3.5 py-3">
                              <span
                                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                                  item.status === 'delivered'
                                    ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                                    : 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
                                }`}
                              >
                                {item.status === 'delivered' ? (
                                  <CheckCircle2 className="w-3 h-3" />
                                ) : (
                                  <XCircle className="w-3 h-3" />
                                )}
                                {item.status === 'delivered' ? 'Sent / Delivered' : 'Failed'}
                              </span>
                            </td>
                            <td className="px-3.5 py-3">
                              {item.status === 'delivered' ? (
                                <span className="text-emerald-700 dark:text-emerald-300 font-mono text-[11px]">
                                  {item.providerResponse || '200 OK Accepted'}
                                </span>
                              ) : (
                                <span className="text-rose-700 dark:text-rose-300 font-medium text-[11px]">
                                  {item.error || 'Provider rejected credentials'}
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {/* Helpful guidance if failed */}
                {testResult.overallStatus !== 'delivered' && (
                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 text-xs">
                    <p className="text-slate-600 dark:text-slate-300">
                      Configure your SMTP credentials or Meta WhatsApp Access Token in{' '}
                      <button
                        type="button"
                        onClick={() => setActiveSubTab('settings')}
                        className="font-semibold text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-1"
                      >
                        <span>Credentials &amp; Settings</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>{' '}
                      or enable Sandbox Mode for offline testing.
                    </p>
                    <button
                      type="button"
                      onClick={() => setActiveSubTab('settings')}
                      className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 text-white dark:bg-white dark:text-slate-900 hover:opacity-90"
                    >
                      Open Settings
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Quick FAQ / Diagnostic guide for the user */}
          <div className="bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
              <HelpCircle className="w-4 h-4 text-blue-500" />
              <span>Understanding Test Results &amp; Delivery States</span>
            </h4>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs text-slate-600 dark:text-slate-300">
              <div className="p-3 bg-white dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800 space-y-1">
                <p className="font-semibold text-slate-900 dark:text-white">
                  Why does it show &quot;Both Failed&quot;?
                </p>
                <p className="text-[11px] leading-relaxed text-slate-500">
                  Because real notifications require authentic provider credentials. For Gmail SMTP, enter your Gmail Address and 16-character App Password. For WhatsApp, enter your Meta Graph Cloud API Access Token and Phone Number ID.
                </p>
              </div>
              <div className="p-3 bg-white dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800 space-y-1">
                <p className="font-semibold text-slate-900 dark:text-white">
                  What does the Background Worker do?
                </p>
                <p className="text-[11px] leading-relaxed text-slate-500">
                  The background worker runs every 20 seconds. Any notifications queued while offline or during provider throttling are automatically re-attempted with exponential backoff until delivered.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUBTAB 2: OFFLINE QUEUE */}
      {activeSubTab === 'queue' && (
        <div className="space-y-4">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Pending &amp; Queued Notifications ({queue.length})
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Notifications queued while offline or pending provider credentials are held safely in persistent storage and delivered by the background worker.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={workerTicking}
                onClick={handleTriggerWorkerTick}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white shrink-0"
              >
                <Play className={`w-3.5 h-3.5 ${workerTicking ? 'animate-spin' : ''}`} />
                <span>Process Queue Now</span>
              </button>
              {queue.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearQueue}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                  <span>Clear Queue</span>
                </button>
              )}
            </div>
          </div>

          {queue.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-12 text-center space-y-2">
              <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" />
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                Notification Queue is Empty
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                All scheduled email, WhatsApp and local desktop notifications have been processed.
              </p>
            </div>
          ) : (
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden divide-y divide-slate-100 dark:divide-slate-800">
              {queue.map((item) => (
                <div key={item.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="uppercase font-mono text-[10px] font-semibold px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                        {item.channel}
                      </span>
                      <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                        {item.title}
                      </span>
                      <span
                        className={`text-[10px] font-medium px-2 py-0.5 rounded-full ${
                          item.status === 'failed'
                            ? 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200'
                            : 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200'
                        }`}
                      >
                        {item.status}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 dark:text-slate-300">{item.message}</p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                      Recipient: {item.recipient} · Retries: {item.retryCount}/{item.maxRetries} · Queued at {formatIsoToDhaka12h(item.createdAtIso)}
                      {item.lastError ? ` · Error: ${item.lastError}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={retryingId === item.id}
                    onClick={() => handleRetryItem(item.id)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${retryingId === item.id ? 'animate-spin' : ''}`} />
                    <span>Retry Item</span>
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SUBTAB 3: DELIVERY LOGS */}
      {activeSubTab === 'logs' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Notification Delivery Logs ({logs.length})
            </h3>
            <span className="text-xs text-slate-500">Chronological history with provider response codes</span>
          </div>
          {logs.length === 0 ? (
            <p className="text-xs text-slate-500 text-center py-8">No delivery logs recorded yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {logs.map((lg) => (
                <div key={lg.id} className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-slate-900 dark:text-white">{lg.title}</span>
                      <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800">
                        {lg.category}
                      </span>
                      <span
                        className={`text-[10px] font-medium px-2 py-0.5 rounded ${
                          lg.overallStatus === 'delivered' || lg.overallStatus === 'sent'
                            ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200'
                            : lg.overallStatus === 'partial_failed'
                            ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200'
                            : 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-200'
                        }`}
                      >
                        {lg.overallStatus}
                      </span>
                    </div>
                    <p className="text-slate-600 dark:text-slate-300">{lg.message}</p>
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                      <span>Channels: {lg.channelsAttempted.join(', ')}</span>
                      <span className="font-mono tabular-nums">{formatIsoToDhaka12h(lg.timestampIso)}</span>
                      {lg.deliveries?.map((d) => (
                        <span key={d.channel} className="text-[10px] font-mono">
                          [{d.channel}: {d.status} {d.providerResponse ? `(${d.providerResponse})` : ''} {d.error ? `Err: ${d.error}` : ''}]
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SUBTAB 4: CREDENTIALS & SETTINGS */}
      {activeSubTab === 'settings' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Main configuration */}
          <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-6">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Notification Recipient &amp; Provider Credentials
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Configure SMTP server authentication and Meta WhatsApp Cloud API credentials to enable real independent transmission.
              </p>
            </div>

            {/* Recipient Addresses */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
              <div>
                <label className="block text-slate-500 mb-1 font-medium">Default Email Recipient</label>
                <input
                  type="email"
                  value={prefs.emailAddress}
                  onChange={(e) =>
                    updateStore((prev) => ({
                      ...prev,
                      notificationPreferences: {
                        ...prev.notificationPreferences,
                        emailAddress: e.target.value,
                      },
                    }))
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-white"
                  placeholder="khalidbenmostafahridoy@gmail.com"
                />
              </div>
              <div>
                <label className="block text-slate-500 mb-1 font-medium">WhatsApp Recipient Number (with country code)</label>
                <input
                  type="text"
                  value={prefs.whatsappNumber}
                  onChange={(e) =>
                    updateStore((prev) => ({
                      ...prev,
                      notificationPreferences: {
                        ...prev.notificationPreferences,
                        whatsappNumber: e.target.value,
                      },
                    }))
                  }
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-white"
                  placeholder="+8801756959451"
                />
              </div>
            </div>

            {/* Enable Channels */}
            <div className="space-y-3 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs">
              <p className="font-semibold text-slate-900 dark:text-white">Active Channels</p>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <label className="flex items-center gap-2.5 p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prefs.channelsEnabled.windowsToast}
                    onChange={(e) =>
                      updateStore((prev) => ({
                        ...prev,
                        notificationPreferences: {
                          ...prev.notificationPreferences,
                          channelsEnabled: {
                            ...prev.notificationPreferences.channelsEnabled,
                            windowsToast: e.target.checked,
                          },
                        },
                      }))
                    }
                  />
                  <div className="flex items-center gap-2">
                    <Smartphone className="w-4 h-4 text-blue-600" />
                    <span className="font-medium text-slate-800 dark:text-slate-200">Windows Desktop</span>
                  </div>
                </label>

                <label className="flex items-center gap-2.5 p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prefs.channelsEnabled.email}
                    onChange={(e) =>
                      updateStore((prev) => ({
                        ...prev,
                        notificationPreferences: {
                          ...prev.notificationPreferences,
                          channelsEnabled: {
                            ...prev.notificationPreferences.channelsEnabled,
                            email: e.target.checked,
                          },
                        },
                      }))
                    }
                  />
                  <div className="flex items-center gap-2">
                    <Mail className="w-4 h-4 text-amber-600" />
                    <span className="font-medium text-slate-800 dark:text-slate-200">Email (SMTP)</span>
                  </div>
                </label>

                <label className="flex items-center gap-2.5 p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prefs.channelsEnabled.whatsapp}
                    onChange={(e) =>
                      updateStore((prev) => ({
                        ...prev,
                        notificationPreferences: {
                          ...prev.notificationPreferences,
                          channelsEnabled: {
                            ...prev.notificationPreferences.channelsEnabled,
                            whatsapp: e.target.checked,
                          },
                        },
                      }))
                    }
                  />
                  <div className="flex items-center gap-2">
                    <MessageSquare className="w-4 h-4 text-emerald-600" />
                    <span className="font-medium text-slate-800 dark:text-slate-200">WhatsApp Cloud</span>
                  </div>
                </label>
              </div>
            </div>

            {/* Email SMTP Provider Configuration Section */}
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <Mail className="w-4 h-4 text-amber-500" />
                  Email SMTP Server Credentials
                </span>
                <span className="text-[11px] text-slate-400">Works with Gmail, Outlook, Amazon SES</span>
              </div>

              {/* Quick auto-fill buttons */}
              <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-lg bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/70 dark:border-amber-900/40">
                <span className="text-[11px] font-semibold text-amber-900 dark:text-amber-200">
                  Quick Auto-Fill Gmail:
                </span>
                <button
                  type="button"
                  onClick={() => {
                    updateStore((prev) => ({
                      ...prev,
                      notificationPreferences: {
                        ...prev.notificationPreferences,
                        emailAddress: 'hridoymn183@gmail.com',
                        smtpConfig: {
                          host: 'smtp.gmail.com',
                          port: 587,
                          secure: false,
                          user: 'hridoymn183@gmail.com',
                          pass: prev.notificationPreferences.smtpConfig?.pass || '',
                          from: 'hridoymn183@gmail.com',
                        },
                      },
                    }));
                  }}
                  className="px-2.5 py-1 text-[11px] font-medium rounded-md bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 text-amber-900 dark:text-amber-200 hover:bg-amber-50 cursor-pointer shadow-xs"
                >
                  hridoymn183@gmail.com
                </button>
                <button
                  type="button"
                  onClick={() => {
                    updateStore((prev) => ({
                      ...prev,
                      notificationPreferences: {
                        ...prev.notificationPreferences,
                        emailAddress: 'khalidbenmostafahridoy@gmail.com',
                        smtpConfig: {
                          host: 'smtp.gmail.com',
                          port: 587,
                          secure: false,
                          user: 'khalidbenmostafahridoy@gmail.com',
                          pass: prev.notificationPreferences.smtpConfig?.pass || '',
                          from: 'khalidbenmostafahridoy@gmail.com',
                        },
                      },
                    }));
                  }}
                  className="px-2.5 py-1 text-[11px] font-medium rounded-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 cursor-pointer shadow-xs"
                >
                  khalidbenmostafahridoy@gmail.com
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-500 mb-1">SMTP Host</label>
                  <input
                    type="text"
                    value={prefs.smtpConfig?.host || ''}
                    onChange={(e) =>
                      updateStore((prev) => ({
                        ...prev,
                        notificationPreferences: {
                          ...prev.notificationPreferences,
                          smtpConfig: {
                            ...(prev.notificationPreferences.smtpConfig || {
                              host: 'smtp.gmail.com',
                              port: 587,
                              secure: false,
                              user: '',
                              pass: '',
                              from: '',
                            }),
                            host: e.target.value,
                          },
                        },
                      }))
                    }
                    placeholder="smtp.gmail.com"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-500 mb-1">SMTP Port</label>
                  <input
                    type="number"
                    value={prefs.smtpConfig?.port || 587}
                    onChange={(e) =>
                      updateStore((prev) => ({
                        ...prev,
                        notificationPreferences: {
                          ...prev.notificationPreferences,
                          smtpConfig: {
                            ...(prev.notificationPreferences.smtpConfig || {
                              host: 'smtp.gmail.com',
                              port: 587,
                              secure: false,
                              user: '',
                              pass: '',
                              from: '',
                            }),
                            port: Number.isFinite(Number(e.target.value)) && Number(e.target.value) > 0
                              ? Number(e.target.value)
                              : 587,
                          },
                        },
                      }))
                    }
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-white"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-500 mb-1">SMTP Username / Sender Email</label>
                  <input
                    type="email"
                    value={prefs.smtpConfig?.user || ''}
                    onChange={(e) =>
                      updateStore((prev) => ({
                        ...prev,
                        notificationPreferences: {
                          ...prev.notificationPreferences,
                          smtpConfig: {
                            ...(prev.notificationPreferences.smtpConfig || {
                              host: 'smtp.gmail.com',
                              port: 587,
                              secure: false,
                              user: '',
                              pass: '',
                              from: '',
                            }),
                            user: e.target.value,
                          },
                        },
                      }))
                    }
                    placeholder="your-email@gmail.com"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-500 mb-1 flex items-center justify-between">
                    <span>App Password (16-char for Gmail)</span>
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="text-[10px] text-blue-500 hover:underline flex items-center gap-0.5"
                    >
                      {showPassword ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                      <span>{showPassword ? 'Hide' : 'Show'}</span>
                    </button>
                  </label>
                  <input
                    type={showPassword ? 'text' : 'password'}
                    value={prefs.smtpConfig?.pass || ''}
                    onChange={(e) =>
                      updateStore((prev) => ({
                        ...prev,
                        notificationPreferences: {
                          ...prev.notificationPreferences,
                          smtpConfig: {
                            ...(prev.notificationPreferences.smtpConfig || {
                              host: 'smtp.gmail.com',
                              port: 587,
                              secure: false,
                              user: '',
                              pass: '',
                              from: '',
                            }),
                            pass: e.target.value,
                          },
                        },
                      }))
                    }
                    placeholder="xxxx xxxx xxxx xxxx"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-white"
                  />
                </div>
              </div>
            </div>

            {/* Meta WhatsApp Cloud API Provider Configuration Section */}
            <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <MessageSquare className="w-4 h-4 text-emerald-500" />
                  Meta WhatsApp Cloud API Credentials
                </span>
                <span className="text-[11px] text-slate-400">Meta Developer Console (Graph API v17+)</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-500 mb-1">Phone Number ID</label>
                  <input
                    type="text"
                    value={prefs.whatsappConfig?.phoneNumberId || ''}
                    onChange={(e) =>
                      updateStore((prev) => ({
                        ...prev,
                        notificationPreferences: {
                          ...prev.notificationPreferences,
                          whatsappConfig: {
                            ...(prev.notificationPreferences.whatsappConfig || {
                              token: '',
                              phoneNumberId: '',
                            }),
                            phoneNumberId: e.target.value,
                          },
                        },
                      }))
                    }
                    placeholder="e.g. 106548972314568"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block text-slate-500 mb-1 flex items-center justify-between">
                    <span>Meta Permanent / Temporary Access Token</span>
                    <button
                      type="button"
                      onClick={() => setShowToken(!showToken)}
                      className="text-[10px] text-blue-500 hover:underline flex items-center gap-0.5"
                    >
                      {showToken ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                      <span>{showToken ? 'Hide' : 'Show'}</span>
                    </button>
                  </label>
                  <input
                    type={showToken ? 'text' : 'password'}
                    value={prefs.whatsappConfig?.token || ''}
                    onChange={(e) =>
                      updateStore((prev) => ({
                        ...prev,
                        notificationPreferences: {
                          ...prev.notificationPreferences,
                          whatsappConfig: {
                            ...(prev.notificationPreferences.whatsappConfig || {
                              token: '',
                              phoneNumberId: '',
                            }),
                            token: e.target.value,
                          },
                        },
                      }))
                    }
                    placeholder="EAAGm0PX4ZCBO..."
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-slate-900 dark:text-white"
                  />
                </div>
              </div>
            </div>

            {/* Sandbox Simulation Toggle */}
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
              <label className="flex items-start gap-3 p-3 rounded-lg border border-purple-200 dark:border-purple-900 bg-purple-50/50 dark:bg-purple-950/20 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(prefs.simulationMode)}
                  onChange={(e) =>
                    updateStore((prev) => ({
                      ...prev,
                      notificationPreferences: {
                        ...prev.notificationPreferences,
                        simulationMode: e.target.checked,
                      },
                    }))
                  }
                  className="mt-0.5"
                />
                <div className="space-y-0.5 text-xs">
                  <span className="font-semibold text-purple-900 dark:text-purple-200">
                    Enable Sandbox Simulation Mode
                  </span>
                  <p className="text-[11px] text-purple-700 dark:text-purple-300">
                    When enabled, if live credentials are missing, LifeSync generates realistic provider simulation responses (SMTP 250 OK Sandbox / Meta 200 OK WAMID) so you can verify the queue, scheduler, and offline pipeline.
                  </p>
                </div>
              </label>
            </div>

            {/* Save Button */}
            <div className="flex items-center gap-3 pt-3">
              <button
                type="button"
                disabled={savingSettings}
                onClick={handleSaveCredentials}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-xs font-bold rounded-lg bg-blue-600 hover:bg-blue-700 text-white shadow-sm disabled:opacity-50 cursor-pointer"
              >
                <Key className="w-3.5 h-3.5" />
                <span>{savingSettings ? 'Saving...' : 'Save & Persist Configuration'}</span>
              </button>

              {saveSuccess && (
                <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="w-4 h-4" />
                  Configuration saved &amp; active!
                </span>
              )}
            </div>
          </div>

          {/* Quick instructions side panel */}
          <div className="space-y-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3 text-xs">
              <h4 className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Shield className="w-4 h-4 text-emerald-600" />
                <span>How to Get Credentials</span>
              </h4>

              <div className="space-y-2 text-slate-600 dark:text-slate-300 text-[11px]">
                <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 space-y-1">
                  <p className="font-semibold text-slate-900 dark:text-white">Gmail SMTP App Password:</p>
                  <ol className="list-decimal pl-4 space-y-0.5">
                    <li>Go to Google Account Security.</li>
                    <li>Enable 2-Step Verification.</li>
                    <li>Search &quot;App Passwords&quot;.</li>
                    <li>Create an app named &quot;LifeSync&quot;.</li>
                    <li>Copy the 16-character code here.</li>
                  </ol>
                </div>

                <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 space-y-1">
                  <p className="font-semibold text-slate-900 dark:text-white">Meta WhatsApp Cloud API:</p>
                  <ol className="list-decimal pl-4 space-y-0.5">
                    <li>Go to developers.facebook.com.</li>
                    <li>Create an App &gt; Select Other &gt; Business.</li>
                    <li>Add the WhatsApp product.</li>
                    <li>Copy Temporary Token and Phone Number ID from API Setup.</li>
                  </ol>
                </div>
              </div>
            </div>

            {/* AI Studio Secrets Guide Card */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3 text-xs">
              <h4 className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                <Key className="w-4 h-4 text-blue-600" />
                <span>AI Studio Secrets Setup Guide</span>
              </h4>
              <p className="text-[11px] text-slate-500 leading-relaxed">
                If configuring via AI Studio&apos;s Environment Variables panel, use these exact values:
              </p>
              <div className="overflow-x-auto text-[10px]">
                <table className="w-full border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-left font-semibold">
                      <th className="py-1 text-slate-600 dark:text-slate-300">Name</th>
                      <th className="py-1 text-slate-600 dark:text-slate-300">Value to Set</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800 font-mono">
                    <tr className="bg-rose-50/50 dark:bg-rose-950/20">
                      <td className="py-1.5 font-bold text-rose-600">LIFESYNC_FASTAPI_URL</td>
                      <td className="py-1.5 text-rose-700 dark:text-rose-300 font-sans font-medium">
                        DELETE this secret (optional for Windows local backend only)
                      </td>
                    </tr>
                    <tr>
                      <td className="py-1.5 text-slate-800 dark:text-slate-200">SMTP_HOST</td>
                      <td className="py-1.5 text-blue-600 dark:text-blue-400">smtp.gmail.com</td>
                    </tr>
                    <tr>
                      <td className="py-1.5 text-slate-800 dark:text-slate-200">SMTP_PORT</td>
                      <td className="py-1.5 text-blue-600 dark:text-blue-400">587</td>
                    </tr>
                    <tr>
                      <td className="py-1.5 text-slate-800 dark:text-slate-200">SMTP_USER</td>
                      <td className="py-1.5 text-blue-600 dark:text-blue-400">hridoymn183@gmail.com</td>
                    </tr>
                    <tr>
                      <td className="py-1.5 text-slate-800 dark:text-slate-200">SMTP_PASS</td>
                      <td className="py-1.5 text-amber-600 dark:text-amber-400">16-character App Password</td>
                    </tr>
                    <tr>
                      <td className="py-1.5 text-slate-800 dark:text-slate-200">SMTP_FROM</td>
                      <td className="py-1.5 text-blue-600 dark:text-blue-400">hridoymn183@gmail.com</td>
                    </tr>
                    <tr>
                      <td className="py-1.5 text-slate-800 dark:text-slate-200">WHATSAPP_TOKEN</td>
                      <td className="py-1.5 text-emerald-600 dark:text-emerald-400">Meta Access Token</td>
                    </tr>
                    <tr>
                      <td className="py-1.5 text-slate-800 dark:text-slate-200">WHATSAPP_PHONE_NUMBER_ID</td>
                      <td className="py-1.5 text-emerald-600 dark:text-emerald-400">Meta Phone Number ID</td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
