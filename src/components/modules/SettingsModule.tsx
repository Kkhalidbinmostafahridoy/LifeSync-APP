import React, { useEffect, useState } from 'react';
import { Database, Download, RotateCcw, Save, Server, Trash2, Upload } from 'lucide-react';
import { useAuth } from '../../context/AuthContext.tsx';
import { useLifeSync } from '../../context/LifeSyncContext.tsx';
import type { LifeSyncStore } from '../../types/lifesync.ts';
import { apiRequest } from '../../utils/apiClient.ts';

interface BackupEntry {
  name: string;
  sizeBytes: number;
  createdAt: string;
}

export const SettingsModule: React.FC = () => {
  const { store, updateStore, loadDemoData, clearDemoData, restoreSnapshot, connectionMode } = useLifeSync();
  const { serverUrl, saveServerUrl, checkConnection } = useAuth();
  const [serverDraft, setServerDraft] = useState(serverUrl);
  const [serverStatus, setServerStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [testingServer, setTestingServer] = useState(false);

  useEffect(() => {
    setServerDraft(serverUrl);
  }, [serverUrl]);

  const handleSaveOptionalServer = async (e: React.FormEvent) => {
    e.preventDefault();
    setServerStatus(null);
    const saved = saveServerUrl(serverDraft);
    if (!saved.ok) {
      setServerStatus({ ok: false, text: saved.error || 'Enter a valid https:// server URL.' });
      return;
    }
    setTestingServer(true);
    try {
      const check = await checkConnection();
      setServerStatus({ ok: check.ok, text: check.message });
    } finally {
      setTestingServer(false);
    }
  };

  const [userName, setUserName] = useState(store.settings.userName);
  const [commuteMinutes, setCommuteMinutes] = useState(store.settings.commuteMinutes);
  const [sleepTargetMinutes, setSleepTargetMinutes] = useState(store.settings.sleepTargetMinutes);
  const [prepMinutes, setPrepMinutes] = useState(store.settings.prepMinutes);
  const [nightRecoveryMinutes, setNightRecoveryMinutes] = useState(
    store.settings.nightRecoveryMinutes,
  );
  const [defaultShiftId, setDefaultShiftId] = useState(store.settings.defaultShiftId);
  const [soundAlertsEnabled, setSoundAlertsEnabled] = useState(store.settings.soundAlertsEnabled);
  const [otEnabled, setOtEnabled] = useState(store.settings.overtimePolicy.enabled);
  const [otMinThreshold, setOtMinThreshold] = useState(
    store.settings.overtimePolicy.minThresholdMinutes,
  );
  const [otWeekendMult, setOtWeekendMult] = useState(
    store.settings.overtimePolicy.weekendMultiplier,
  );
  const [otHolidayMult, setOtHolidayMult] = useState(
    store.settings.overtimePolicy.holidayMultiplier,
  );
  const [savedNotice, setSavedNotice] = useState(false);

  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [confirmClearDemo, setConfirmClearDemo] = useState(false);

  const refreshBackups = async () => {
    try {
      const res = await apiRequest<{ backups?: BackupEntry[] }>('/api/backups');
      if (res.ok && res.data) {
        setBackups(res.data.backups || []);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    refreshBackups();
  }, []);

  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    await updateStore((prev) => ({
      ...prev,
      settings: {
        ...prev.settings,
        userName: userName.trim() || 'Personal Workspace',
        commuteMinutes,
        sleepTargetMinutes,
        prepMinutes,
        nightRecoveryMinutes,
        defaultShiftId,
        soundAlertsEnabled,
        overtimePolicy: {
          enabled: otEnabled,
          minThresholdMinutes: otMinThreshold,
          weekendMultiplier: otWeekendMult,
          holidayMultiplier: otHolidayMult,
        },
      },
    }));
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 3000);
  };

  const downloadJsonBackup = () => {
    const blob = new Blob([JSON.stringify(store, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LifeSync_Backup_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const createServerBackup = async () => {
    await apiRequest('/api/backups/create', { method: 'POST' });
    await refreshBackups();
  };

  const restoreServerBackup = async (backupName: string) => {
    const res = await apiRequest<LifeSyncStore>('/api/backups/restore', {
      method: 'POST',
      body: JSON.stringify({ backupName }),
    });
    if (res.ok && res.data) {
      await restoreSnapshot(res.data);
    }
  };

  const handleUploadRestore = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as LifeSyncStore;
        if (parsed && parsed.shifts && parsed.settings) {
          await restoreSnapshot(parsed);
        }
      } catch {
        // ignore invalid json
      }
    };
    reader.readAsText(file);
  };

  return (
    <div className="space-y-6">
      {/* Personal System Preferences */}
      <form
        onSubmit={saveSettings}
        className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-5"
      >
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Personal Configuration, Overtime Policy & Planner Defaults
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Timezone locked to Asia/Dhaka (UTC+6) · Database persisted cleanly
            </p>
          </div>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
          >
            <Save className="w-3.5 h-3.5" />
            <span>Save Preferences</span>
          </button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 text-sm">
          <div>
            <label className="block text-xs text-slate-500 mb-1">Workspace Label</label>
            <input
              type="text"
              value={userName}
              onChange={(e) => setUserName(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">Default Shift</label>
            <select
              value={defaultShiftId}
              onChange={(e) => setDefaultShiftId(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              {store.shifts.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">One-Way Commute (minutes)</label>
            <input
              type="number"
              min={5}
              max={240}
              value={commuteMinutes}
              onChange={(e) => setCommuteMinutes(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">Sleep Target (minutes)</label>
            <input
              type="number"
              min={360}
              max={600}
              value={sleepTargetMinutes}
              onChange={(e) => setSleepTargetMinutes(Math.max(360, Number(e.target.value)))}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">Office Prep Buffer (min)</label>
            <input
              type="number"
              min={15}
              max={120}
              value={prepMinutes}
              onChange={(e) => setPrepMinutes(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">
              Post-Night Recovery (min)
            </label>
            <input
              type="number"
              min={30}
              max={180}
              value={nightRecoveryMinutes}
              onChange={(e) => setNightRecoveryMinutes(Number(e.target.value))}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
            />
          </div>
        </div>

        {/* Overtime Rules */}
        <div className="pt-4 border-t border-slate-100 dark:border-slate-800 space-y-3">
          <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200">
            <input
              type="checkbox"
              checked={otEnabled}
              onChange={(e) => setOtEnabled(e.target.checked)}
            />
            <span>Enforce Minimum Overtime Threshold & Holiday Multipliers</span>
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
            <div>
              <label className="block text-slate-500 mb-1">OT Min Threshold (minutes)</label>
              <input
                type="number"
                min={0}
                max={120}
                value={otMinThreshold}
                onChange={(e) => setOtMinThreshold(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-500 mb-1">Weekend Multiplier</label>
              <input
                type="number"
                step="0.25"
                min={1}
                max={3}
                value={otWeekendMult}
                onChange={(e) => setOtWeekendMult(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-500 mb-1">Holiday Multiplier</label>
              <input
                type="number"
                step="0.25"
                min={1}
                max={3}
                value={otHolidayMult}
                onChange={(e) => setOtHolidayMult(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>
          </div>
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
          <input
            type="checkbox"
            checked={soundAlertsEnabled}
            onChange={(e) => setSoundAlertsEnabled(e.target.checked)}
          />
          <span>Enable synthesized audio chimes for check-in/out and smart alarms</span>
        </label>

        {savedNotice && (
          <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">
            Preferences saved to persistent database.
          </p>
        )}
      </form>

      {/* Backup & Restore */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Database Backup & Restore
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Daily automatic snapshots are stored locally; download or restore JSON backups anytime.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={createServerBackup}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Database className="w-3.5 h-3.5" />
              <span>Create Snapshot</span>
            </button>
            <button
              type="button"
              onClick={downloadJsonBackup}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download JSON</span>
            </button>
            <label className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800">
              <Upload className="w-3.5 h-3.5" />
              <span>Restore from File</span>
              <input
                type="file"
                accept=".json"
                className="hidden"
                onChange={handleUploadRestore}
              />
            </label>
          </div>
        </div>

        {backups.length > 0 && (
          <div className="divide-y divide-slate-100 dark:divide-slate-800 border-t border-slate-100 dark:border-slate-800">
            {backups.slice(0, 8).map((b) => (
              <div key={b.name} className="py-2.5 flex items-center justify-between text-xs">
                <div>
                  <span className="font-mono font-medium">{b.name}</span>
                  <span className="ml-2 text-slate-400 tabular-nums">
                    ({Math.round(b.sizeBytes / 1024)} KB)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => restoreServerBackup(b.name)}
                  className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 font-medium hover:underline"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>Restore</span>
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Optional Remote Server Sync */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Server className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Server Sync (Optional)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {connectionMode === 'server'
                  ? 'Connected to live server database.'
                  : 'Currently saving directly on this device. Enter a live HTTPS server URL only if you want multi-device sync.'}
              </p>
            </div>
          </div>
        </div>
        <form onSubmit={(e) => void handleSaveOptionalServer(e)} className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            inputMode="url"
            value={serverDraft}
            onChange={(e) => setServerDraft(e.target.value)}
            placeholder="https://your-lifesync-server.com"
            className="flex-1 min-w-0 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono"
          />
          <button
            type="submit"
            disabled={testingServer}
            className="px-4 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-semibold shrink-0 disabled:opacity-60"
          >
            {testingServer ? 'Testing...' : 'Save & Test'}
          </button>
        </form>
        {serverStatus && (
          <p className={`text-xs font-medium ${serverStatus.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'}`}>
            {serverStatus.text}
          </p>
        )}
      </section>

      {/* Sample Data Management & Windows Local Package Info */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            Sample Demonstration Data
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {store.settings.hasSampleData
              ? 'Demonstration attendance and task history is currently loaded. You can clear it cleanly to begin with a blank slate while keeping your shifts and life categories.'
              : 'Your workspace is running with clean personal records. You can optionally load sample demonstration records for testing.'}
          </p>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            {!confirmClearDemo ? (
              <button
                type="button"
                onClick={() => setConfirmClearDemo(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-rose-200 dark:border-rose-900 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Remove Sample Data</span>
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    await clearDemoData();
                    setConfirmClearDemo(false);
                  }}
                  className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-rose-600 text-white"
                >
                  Confirm Clear Sample History
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmClearDemo(false)}
                  className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700"
                >
                  Cancel
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={loadDemoData}
              className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Load Sample Demo Data
            </button>
          </div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-2 text-xs text-slate-600 dark:text-slate-300">
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            Windows PC Local Startup & FastAPI + PostgreSQL Bundle
          </h3>
          <p>
            A complete local Windows deployment bundle is included in <code className="font-mono">windows-local-backend/</code> with FastAPI routers, SQLAlchemy PostgreSQL/SQLite models, APScheduler background Attendance Guardian, Windows Toast notifications, <code className="font-mono">start.bat</code>, and Task Scheduler auto-start configuration.
          </p>
          <p className="text-slate-500 dark:text-slate-400">
            Note: Background alarms and Windows toast alerts run whenever the local service is active and your PC is awake.
          </p>
        </div>
      </section>
    </div>
  );
};
