import React, { useEffect, useState } from 'react';
import { Database, Download, RotateCcw, Save, Trash2, Upload } from 'lucide-react';
import { useLifeSync } from '../../context/LifeSyncContext.tsx';
import type { LifeSyncStore } from '../../types/lifesync.ts';
import { apiRequest, isServerUnavailableResult, shouldUseLocalMode } from '../../utils/apiClient.ts';

interface BackupEntry {
  name: string;
  sizeBytes: number;
  createdAt: string;
}

function safeFinite(raw: string, fallback: number, min = 0): number {
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(min, n) : fallback;
}

export const SettingsModule: React.FC = () => {
  const { store, updateStore, loadDemoData, clearDemoData, restoreSnapshot, connectionMode } = useLifeSync();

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

  useEffect(() => {
    setUserName(store.settings.userName);
    setCommuteMinutes(store.settings.commuteMinutes);
    setSleepTargetMinutes(store.settings.sleepTargetMinutes);
    setPrepMinutes(store.settings.prepMinutes);
    setNightRecoveryMinutes(store.settings.nightRecoveryMinutes);
    setDefaultShiftId(store.settings.defaultShiftId);
    setSoundAlertsEnabled(store.settings.soundAlertsEnabled);
    setOtEnabled(store.settings.overtimePolicy.enabled);
    setOtMinThreshold(store.settings.overtimePolicy.minThresholdMinutes);
    setOtWeekendMult(store.settings.overtimePolicy.weekendMultiplier);
    setOtHolidayMult(store.settings.overtimePolicy.holidayMultiplier);
  }, [store.settings]);

  const [backups, setBackups] = useState<BackupEntry[]>([]);
  const [backupNotice, setBackupNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [confirmClearDemo, setConfirmClearDemo] = useState(false);

  const refreshBackups = async () => {
    if (connectionMode === 'local' || shouldUseLocalMode()) return;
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
    void refreshBackups();
  }, [connectionMode]);

  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    await updateStore((prev) => ({
      ...prev,
      settings: {
        ...prev.settings,
        userName: userName.trim() || 'Personal Workspace',
        commuteMinutes: Number.isFinite(commuteMinutes) ? Math.max(5, commuteMinutes) : 30,
        sleepTargetMinutes: Number.isFinite(sleepTargetMinutes) ? Math.max(360, sleepTargetMinutes) : 420,
        prepMinutes: Number.isFinite(prepMinutes) ? Math.max(15, prepMinutes) : 45,
        nightRecoveryMinutes: Number.isFinite(nightRecoveryMinutes) ? Math.max(30, nightRecoveryMinutes) : 45,
        defaultShiftId,
        soundAlertsEnabled,
        overtimePolicy: {
          enabled: otEnabled,
          minThresholdMinutes: Number.isFinite(otMinThreshold) ? Math.max(0, otMinThreshold) : 15,
          weekendMultiplier: Number.isFinite(otWeekendMult) ? Math.max(1, otWeekendMult) : 1.5,
          holidayMultiplier: Number.isFinite(otHolidayMult) ? Math.max(1, otHolidayMult) : 2.0,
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
    setBackupNotice({ type: 'ok', text: 'JSON backup downloaded to this device.' });
  };

  const createServerBackup = async () => {
    setBackupNotice(null);
    if (connectionMode === 'local' || shouldUseLocalMode()) {
      downloadJsonBackup();
      return;
    }
    try {
      const res = await apiRequest('/api/backups/create', { method: 'POST' });
      if (isServerUnavailableResult(res)) {
        downloadJsonBackup();
        return;
      }
      if (!res.ok) {
        setBackupNotice({ type: 'err', text: res.error || 'Could not create server snapshot.' });
      } else {
        setBackupNotice({ type: 'ok', text: 'Server snapshot created successfully.' });
        await refreshBackups();
      }
    } catch {
      setBackupNotice({ type: 'err', text: 'Failed to create server snapshot.' });
    }
  };

  const restoreServerBackup = async (backupName: string) => {
    setBackupNotice(null);
    try {
      const res = await apiRequest<LifeSyncStore>('/api/backups/restore', {
        method: 'POST',
        body: JSON.stringify({ backupName }),
      });
      if (!res.ok || !res.data) {
        setBackupNotice({ type: 'err', text: res.error || 'Could not restore server backup.' });
        return;
      }
      await restoreSnapshot(res.data);
      setBackupNotice({ type: 'ok', text: `Restored backup "${backupName}".` });
    } catch {
      setBackupNotice({ type: 'err', text: 'Failed to restore server backup.' });
    }
  };

  const handleUploadRestore = (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.target;
    const file = inputEl.files?.[0];
    if (!file) return;
    setBackupNotice(null);
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as LifeSyncStore;
        if (!parsed || !Array.isArray(parsed.shifts) || !parsed.settings) {
          setBackupNotice({ type: 'err', text: 'Invalid LifeSync backup file format.' });
          return;
        }
        await restoreSnapshot(parsed);
        setBackupNotice({ type: 'ok', text: `Restored backup from "${file.name}".` });
      } catch {
        setBackupNotice({ type: 'err', text: 'Could not read backup file — please choose a valid .json LifeSync backup.' });
      } finally {
        inputEl.value = '';
      }
    };
    reader.onerror = () => {
      setBackupNotice({ type: 'err', text: 'Failed to read the selected file.' });
      inputEl.value = '';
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
              onChange={(e) => setCommuteMinutes(safeFinite(e.target.value, 30, 5))}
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
              onChange={(e) => setSleepTargetMinutes(safeFinite(e.target.value, 420, 360))}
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
              onChange={(e) => setPrepMinutes(safeFinite(e.target.value, 45, 15))}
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
              onChange={(e) => setNightRecoveryMinutes(safeFinite(e.target.value, 45, 30))}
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
                onChange={(e) => setOtMinThreshold(safeFinite(e.target.value, 15, 0))}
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
                onChange={(e) => setOtWeekendMult(safeFinite(e.target.value, 1.5, 1))}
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
                onChange={(e) => setOtHolidayMult(safeFinite(e.target.value, 2.0, 1))}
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

        {backupNotice && (
          <p
            className={`text-xs font-medium ${
              backupNotice.type === 'ok'
                ? 'text-emerald-600 dark:text-emerald-400'
                : 'text-rose-600 dark:text-rose-400'
            }`}
          >
            {backupNotice.text}
          </p>
        )}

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
