import React, { useState } from 'react';
import { AlarmClock, BellRing, Info, Laptop, Plus, ShieldAlert, Trash2, Volume2 } from 'lucide-react';
import { useLifeSync } from '../../context/LifeSyncContext.tsx';
import { checkAlarmAgainstProtectedSleep } from '../../services/guardianEngine.ts';
import { playAlarmChime } from '../../services/soundService.ts';
import type { AlarmRepeatMode, AlarmType, SmartAlarm } from '../../types/lifesync.ts';
import { formatHHMM12h, formatIsoToDhaka12h, getDhakaDateStr } from '../../utils/dhakaTime.ts';

const ALARM_TYPES: Array<{ value: AlarmType; label: string }> = [
  { value: 'office_checkin', label: 'Office Check-In Reminder' },
  { value: 'office_checkout', label: 'Office Check-Out Reminder' },
  { value: 'missing_attendance', label: 'Missing Attendance Alert' },
  { value: 'commute', label: 'Commute Reminder' },
  { value: 'task_start', label: 'Task Start Reminder' },
  { value: 'task_end', label: 'Task Ending Reminder' },
  { value: 'study', label: 'Study / Gov Prep Reminder' },
  { value: 'coding', label: 'Coding Reminder' },
  { value: 'sleep', label: 'Sleep Reminder (6h Target)' },
  { value: 'wakeup', label: 'Wake-Up Alarm' },
  { value: 'break', label: 'Break Reminder' },
  { value: 'holiday', label: 'Holiday Notification' },
];

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const AlarmsModule: React.FC = () => {
  const { store, updateStore, guardian, recordPcEvent } = useLifeSync();
  const [title, setTitle] = useState('');
  const [alarmType, setAlarmType] = useState<AlarmType>('coding');
  const [time, setTime] = useState('20:30');
  const [repeatMode, setRepeatMode] = useState<AlarmRepeatMode>('daily');
  const [weekdays, setWeekdays] = useState<number[]>([0, 1, 2, 3, 4]);
  const [oneTimeDate, setOneTimeDate] = useState(getDhakaDateStr());
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [notes, setNotes] = useState('');
  const [sleepGuardWarning, setSleepGuardWarning] = useState<string | null>(null);

  const [permStatus, setPermStatus] = useState<string>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? Notification.permission : 'unsupported',
  );

  const requestBrowserPermission = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    const perm = await Notification.requestPermission();
    setPermStatus(perm);
    updateStore((prev) => ({
      ...prev,
      settings: { ...prev.settings, browserNotificationsEnabled: perm === 'granted' },
    }));
  };

  const createAlarm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    const alm: SmartAlarm = {
      id: `alm_${Date.now()}`,
      title: title.trim(),
      alarmType,
      time,
      repeatMode,
      weekdays: repeatMode === 'daily' ? [0, 1, 2, 3, 4, 5, 6] : weekdays,
      oneTimeDate: repeatMode === 'once' ? oneTimeDate : undefined,
      enabled: true,
      soundEnabled,
      notes: notes.trim(),
    };

    const targetDate = repeatMode === 'once' ? oneTimeDate : getDhakaDateStr();
    if (store.settings.sleepAlarmProtectionEnabled !== false) {
      const sleepCheck = checkAlarmAgainstProtectedSleep(alm, targetDate, store.dailySchedules);
      if (sleepCheck.blocked) {
        setSleepGuardWarning(
          sleepCheck.reason || 'Alarm cannot interrupt your 6h+ protected sleep or recovery window.',
        );
        return;
      }
    }

    setSleepGuardWarning(null);
    updateStore((prev) => ({ ...prev, alarms: [...prev.alarms, alm] }));
    setTitle('');
    setNotes('');
  };

  const toggleAlarm = (id: string) => {
    updateStore((prev) => ({
      ...prev,
      alarms: prev.alarms.map((a) => (a.id === id ? { ...a, enabled: !a.enabled } : a)),
    }));
  };

  const deleteAlarm = (id: string) => {
    updateStore((prev) => ({
      ...prev,
      alarms: prev.alarms.filter((a) => a.id !== id),
    }));
  };

  return (
    <div className="space-y-6">
      {/* Operational Truth & Audio/Browser Permissions */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <Info className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
          <div className="text-xs text-slate-600 dark:text-slate-300 space-y-1">
            <p className="font-semibold text-sm text-slate-900 dark:text-white">
              Browser Alerts vs. Windows Background Service
            </p>
            <p>
              <strong>Browser Mode:</strong> Web Audio chimes and Notification API alerts run while this tab is open.{' '}
              <strong>Windows Service Mode:</strong> Running <code className="font-mono">windows-local-backend/start.bat</code> enables APScheduler + Windows Toast notifications + <code className="font-mono">windows_session_monitor.py</code> lock/unlock hooks even when your browser is closed. If the PC is asleep or powered off, missed alarms are reconciled automatically on next startup.
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => playAlarmChime()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Volume2 className="w-3.5 h-3.5" />
            <span>Test Alarm Sound</span>
          </button>
          <button
            type="button"
            onClick={requestBrowserPermission}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
          >
            <BellRing className="w-3.5 h-3.5" />
            <span>
              {permStatus === 'granted' ? 'Browser Notifications Active' : 'Enable Browser Notifications'}
            </span>
          </button>
        </div>
      </section>

      {/* Active Guardian Findings & PC Session Monitor */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-2">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Live Guardian Checks ({guardian.alerts.length})
          </h3>
          {guardian.alerts.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No active attendance warnings right now.
            </p>
          ) : (
            guardian.alerts.map((a) => (
              <div key={a.key} className="text-xs text-slate-600 dark:text-slate-300">
                <span className="font-semibold">{a.title}:</span> {a.message}
              </div>
            ))
          )}
        </section>

        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Laptop className="w-4 h-4 text-slate-500" />
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                PC Startup & Lock/Unlock Events ({store.pcEvents.length})
              </h3>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => recordPcEvent('startup', 'Simulated PC Startup Guardian Check')}
                className="px-2.5 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Test Startup
              </button>
              <button
                type="button"
                onClick={() => recordPcEvent('unlock', 'Simulated PC Unlock Guardian Check')}
                className="px-2.5 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Test Unlock
              </button>
            </div>
          </div>
          {store.pcEvents.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No PC session events logged yet. On Windows, <code className="font-mono">windows_session_monitor.py</code> streams lock/unlock/logon events automatically.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-32 overflow-y-auto text-xs">
              {store.pcEvents.slice(0, 8).map((ev) => (
                <div key={ev.id} className="py-1.5 flex items-center justify-between gap-3">
                  <span className="truncate text-slate-700 dark:text-slate-300">
                    <strong className="uppercase font-mono">{ev.eventType}</strong> · {ev.details}
                    {ev.reminderTriggered ? ' (Reminder Sent)' : ''}
                  </span>
                  <span className="font-mono tabular-nums text-slate-400 shrink-0">
                    {formatIsoToDhaka12h(ev.timestampIso)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Create Alarm + Active Alarms Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <form
          onSubmit={createAlarm}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3 h-fit"
        >
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            New Smart Alarm
          </h3>
          <div>
            <label className="block text-xs text-slate-500 mb-1">Alarm Title</label>
            <input
              type="text"
              required
              placeholder="e.g., Night Shift Prep Reminder"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">Category / Trigger Type</label>
            <select
              value={alarmType}
              onChange={(e) => setAlarmType(e.target.value as AlarmType)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              {ALARM_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-500 mb-1">Time (Asia/Dhaka)</label>
              <input
                type="time"
                value={time}
                onChange={(e) => setTime(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">Repeat Mode</label>
              <select
                value={repeatMode}
                onChange={(e) => setRepeatMode(e.target.value as AlarmRepeatMode)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="daily">Daily</option>
                <option value="weekdays">Selected Weekdays</option>
                <option value="once">One-Time</option>
              </select>
            </div>
          </div>

          {repeatMode === 'weekdays' && (
            <div className="flex flex-wrap gap-1.5">
              {WEEKDAYS.map((day, idx) => {
                const active = weekdays.includes(idx);
                return (
                  <button
                    key={day}
                    type="button"
                    onClick={() =>
                      setWeekdays((prev) =>
                        prev.includes(idx) ? prev.filter((d) => d !== idx) : [...prev, idx],
                      )
                    }
                    className={`px-2.5 py-1 text-xs rounded border ${
                      active
                        ? 'bg-blue-600 border-blue-600 text-white'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {day}
                  </button>
                );
              })}
            </div>
          )}

          {repeatMode === 'once' && (
            <div>
              <label className="block text-xs text-slate-500 mb-1">Date</label>
              <input
                type="date"
                value={oneTimeDate}
                onChange={(e) => setOneTimeDate(e.target.value)}
                className="w-full px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
          )}

          <div>
            <label className="block text-xs text-slate-500 mb-1">Notes</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Optional reminder message..."
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              checked={soundEnabled}
              onChange={(e) => setSoundEnabled(e.target.checked)}
            />
            <span>Play audio chime alert</span>
          </label>

          {sleepGuardWarning && (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 text-xs text-rose-800 dark:text-rose-200 flex items-start gap-2">
              <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{sleepGuardWarning}</span>
            </div>
          )}

          <button
            type="submit"
            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-sm font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
          >
            <Plus className="w-4 h-4" />
            <span>Create Alarm</span>
          </button>
        </form>

        {/* Alarms List + Notification History */}
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white mb-4">
              Configured Alarms ({store.alarms.length})
            </h3>
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {store.alarms.map((alm) => {
                const todayStr = getDhakaDateStr();
                const sleepCheck = checkAlarmAgainstProtectedSleep(
                  alm,
                  todayStr,
                  store.dailySchedules,
                );
                return (
                  <div key={alm.id} className="py-3.5 flex items-center justify-between gap-4">
                    <div className="flex items-center gap-3 min-w-0">
                      <AlarmClock className="w-4 h-4 text-slate-400 shrink-0" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-base tabular-nums text-slate-900 dark:text-white">
                            {formatHHMM12h(alm.time)}
                          </span>
                          <span className="text-sm font-medium text-slate-800 dark:text-slate-200 truncate">
                            {alm.title}
                          </span>
                        </div>
                        <p className="text-xs text-slate-500 dark:text-slate-400">
                          {ALARM_TYPES.find((t) => t.value === alm.alarmType)?.label ?? alm.alarmType} ·{' '}
                          {alm.repeatMode === 'weekdays'
                            ? alm.weekdays.map((w) => WEEKDAYS[w]).join(', ')
                            : alm.repeatMode}
                          {alm.snoozedUntilIso ? ` · Snoozed until ${formatIsoToDhaka12h(alm.snoozedUntilIso)}` : ''}
                        </p>
                        {sleepCheck.blocked && (
                          <p className="text-[11px] font-medium text-amber-700 dark:text-amber-400 mt-0.5">
                            Silenced inside Protected Sleep ({sleepCheck.windowTitle})
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => toggleAlarm(alm.id)}
                        className={`px-3 py-1 text-xs font-medium rounded-lg border ${
                          alm.enabled
                            ? 'bg-emerald-50 dark:bg-emerald-950/30 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300'
                            : 'border-slate-200 dark:border-slate-700 text-slate-500'
                        }`}
                      >
                        {alm.enabled ? 'Enabled' : 'Disabled'}
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteAlarm(alm.id)}
                        className="p-1.5 rounded text-slate-400 hover:text-rose-600"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Notification History */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white mb-3">
              Notification History
            </h3>
            {store.notifications.length === 0 ? (
              <p className="text-sm text-slate-500 dark:text-slate-400">No notifications logged yet.</p>
            ) : (
              <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-64 overflow-y-auto">
                {store.notifications.slice(0, 25).map((n) => (
                  <div key={n.id} className="py-2.5 text-xs flex justify-between gap-4">
                    <div>
                      <p className="font-medium text-slate-900 dark:text-slate-100">{n.title}</p>
                      <p className="text-slate-500 dark:text-slate-400 mt-0.5">{n.message}</p>
                    </div>
                    <span className="font-mono tabular-nums text-slate-400 shrink-0">
                      {formatIsoToDhaka12h(n.createdAtIso)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
