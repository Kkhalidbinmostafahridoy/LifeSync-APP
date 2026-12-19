import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  evaluateAutonomousRoutineState,
  type AutonomousRoutineEvaluation,
} from '../services/autonomousRoutineEngine.ts';
import { evaluateAttendanceGuardian, type GuardianEvaluation } from '../services/guardianEngine.ts';
import { type PlannerGenerationResult, type ShiftActivationImpact } from '../services/plannerEngine.ts';
import { createBaseStore } from '../services/seedData.ts';
import { playAlarmChime, playSuccessTone, sendBrowserNotification } from '../services/soundService.ts';
import type {
  AttendanceCorrection,
  AttendanceRecord,
  LifeSyncStore,
  ModuleId,
  PcSystemEvent,
  RoutineException,
  ScheduleReschedulingHistory,
  ShiftRoutineTemplate,
  SmartAlarm,
  UnscheduledOverflowTask,
} from '../types/lifesync.ts';
import { getDhakaDateStr } from '../utils/dhakaTime.ts';

export interface ShiftActivationResponse {
  requiresConfirmation: boolean;
  impact: ShiftActivationImpact;
  plan?: PlannerGenerationResult | null;
}

export interface RescheduleResponse {
  plan: PlannerGenerationResult;
  rescheduleResult: {
    movedCount: number;
    movedTasks: ScheduleReschedulingHistory['movedTasks'];
    overflowTasks: UnscheduledOverflowTask[];
    summary: string;
  } | null;
}

interface LifeSyncContextValue {
  store: LifeSyncStore;
  loading: boolean;
  error: string | null;
  activeModule: ModuleId;
  setActiveModule: (m: ModuleId) => void;
  now: Date;
  guardian: GuardianEvaluation;
  autonomous: AutonomousRoutineEvaluation;
  syncAutonomousRoutine: (forceIfConfirmed?: boolean) => Promise<void>;
  activeRingingAlarm: SmartAlarm | null;
  dismissRingingAlarm: () => void;
  snoozeRingingAlarm: (minutes?: number) => void;
  toggleTheme: () => void;
  checkIn: (shiftId?: string, notes?: string) => Promise<void>;
  checkOut: (notes?: string) => Promise<void>;
  confirmDailyAttendance: (date: string) => Promise<void>;
  startBreak: (label?: string) => Promise<void>;
  endBreak: () => Promise<void>;
  submitCorrection: (payload: {
    date: string;
    shiftId?: string;
    checkInIso?: string | null;
    checkOutIso?: string | null;
    breakMinutes?: number | null;
    status?: AttendanceRecord['status'];
    reason: string;
    notes?: string;
    approvalStatus?: AttendanceCorrection['approvalStatus'];
  }) => Promise<void>;
  reviewCorrection: (correctionId: string, decision: 'approved' | 'rejected') => Promise<void>;
  recordPcEvent: (eventType: PcSystemEvent['eventType'], details?: string) => Promise<void>;
  triggerImHome: (commuteId?: string) => Promise<void>;
  activateShiftRoutine: (payload: {
    startDate?: string;
    endDate?: string;
    shiftId: string;
    reason?: string;
    confirmReplaceActive?: boolean;
  }) => Promise<ShiftActivationResponse>;
  generateRoutinePlan: (payload: {
    date?: string;
    preserveCompleted?: boolean;
    forceShiftId?: string;
  }) => Promise<PlannerGenerationResult>;
  rescheduleWithException: (payload: {
    date?: string;
    exceptionType?: RoutineException['exceptionType'];
    extraMinutes?: number;
    notes?: string;
    smartRescheduleTasks?: boolean;
  }) => Promise<RescheduleResponse>;
  saveRoutineTemplate: (
    template: ShiftRoutineTemplate,
    regenerateToday?: boolean,
  ) => Promise<void>;
  resetRoutineTemplates: () => Promise<void>;
  updateStore: (updater: (prev: LifeSyncStore) => LifeSyncStore) => Promise<void>;
  loadDemoData: () => Promise<void>;
  clearDemoData: () => Promise<void>;
  restoreSnapshot: (snapshot: LifeSyncStore) => Promise<void>;
  clearError: () => void;
}

const LifeSyncContext = createContext<LifeSyncContextValue | null>(null);

export const LifeSyncProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [store, setStore] = useState<LifeSyncStore>(() => createBaseStore());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeModule, setActiveModule] = useState<ModuleId>('dashboard');
  const [now, setNow] = useState<Date>(() => new Date());
  const [activeRingingAlarm, setActiveRingingAlarm] = useState<SmartAlarm | null>(null);
  const storeRef = useRef(store);
  storeRef.current = store;

  useEffect(() => {
    const isDark = store.settings.theme === 'dark';
    document.documentElement.classList.toggle('dark', isDark);
  }, [store.settings.theme]);

  // Single Source of Truth + Automatic Effective-Date Shift Detection on Startup
  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const res = await fetch('/api/store');
        if (!res.ok) throw new Error('Failed to load workspace from backend database');
        let data = (await res.json()) as LifeSyncStore;

        // Autonomous shift detection & routine activation on startup (effective-date rule)
        const evalState = evaluateAutonomousRoutineState(data, new Date());
        if (
          evalState.needsAutonomousSync &&
          !evalState.hasUnconfirmedShiftConflict &&
          data.settings.autoScheduleEnabled !== false
        ) {
          const syncRes = await fetch('/api/autonomous/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ triggerReason: 'startup_auto_sync' }),
          });
          if (syncRes.ok) {
            const syncData = await syncRes.json();
            if (syncData.store) {
              data = syncData.store as LifeSyncStore;
            }
          }
        }

        if (mounted) {
          setStore(data);
        }
      } catch (err) {
        if (mounted) {
          setError(err instanceof Error ? err.message : 'Database connection error');
        }
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const persistStore = useCallback(async (next: LifeSyncStore) => {
    setStore(next);
    try {
      const res = await fetch('/api/store/sync', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(errBody.error || 'Failed to persist changes to database');
      }
      const saved = (await res.json()) as LifeSyncStore;
      setStore(saved);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Database sync error');
    }
  }, []);

  const updateStore = useCallback(
    async (updater: (prev: LifeSyncStore) => LifeSyncStore) => {
      const next = updater(storeRef.current);
      await persistStore(next);
    },
    [persistStore],
  );

  const syncAutonomousRoutine = useCallback(async (forceIfConfirmed = false) => {
    setError(null);
    const res = await fetch('/api/autonomous/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        forceIfConfirmed,
        triggerReason: forceIfConfirmed ? 'manual_confirmed_sync' : 'autonomous_sync',
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Failed to sync autonomous routine');
      return;
    }
    if (data.store) {
      setStore(data.store);
    }
  }, []);

  const lastEvalMinuteRef = useRef<string>('');
  const lastDhakaDateRef = useRef<string>(getDhakaDateStr());
  useEffect(() => {
    const timer = setInterval(() => {
      const current = new Date();
      setNow(current);

      const currentDhakaDate = getDhakaDateStr(current);
      if (currentDhakaDate !== lastDhakaDateRef.current && !loading) {
        lastDhakaDateRef.current = currentDhakaDate;
        void syncAutonomousRoutine(false);
      }

      const minuteKey = current.toISOString().slice(0, 16);
      if (minuteKey !== lastEvalMinuteRef.current && !loading) {
        lastEvalMinuteRef.current = minuteKey;
        const evalRes = evaluateAttendanceGuardian(storeRef.current, current);
        if (evalRes.triggeredAlarms.length > 0 || evalRes.suppressedAlarms.length > 0) {
          if (evalRes.triggeredAlarms.length > 0) {
            const firstAlarm = evalRes.triggeredAlarms[0];
            setActiveRingingAlarm(firstAlarm);
            if (firstAlarm.soundEnabled && storeRef.current.settings.soundAlertsEnabled) {
              playAlarmChime();
            }
            if (storeRef.current.settings.browserNotificationsEnabled) {
              sendBrowserNotification(
                `LifeSync Alarm: ${firstAlarm.title}`,
                firstAlarm.notes || 'Scheduled reminder',
              );
            }
          }
          const today = getDhakaDateStr(current);
          const handledIds = new Set([
            ...evalRes.triggeredAlarms.map((a) => a.id),
            ...evalRes.suppressedAlarms.map((s) => s.alarm.id),
          ]);
          const suppressedNotifs = evalRes.suppressedAlarms.map((s) => ({
            id: `notif_suppressed_${s.alarm.id}_${today}_${Date.now()}`,
            type: 'system' as const,
            title: `Sleep Protection Silenced Alarm: ${s.alarm.title}`,
            message: s.reason,
            severity: 'info' as const,
            createdAtIso: current.toISOString(),
            read: false,
            dismissed: false,
            source: 'Sleep Protection Guard',
          }));
          updateStore((prev) => ({
            ...prev,
            alarms: prev.alarms.map((a) =>
              handledIds.has(a.id)
                ? { ...a, lastTriggeredDate: today, snoozedUntilIso: null }
                : a,
            ),
            notifications: [
              ...evalRes.newNotifications,
              ...suppressedNotifs,
              ...prev.notifications,
            ].slice(0, 150),
          }));
        }
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [loading, syncAutonomousRoutine, updateStore]);

  const guardian = useMemo(() => evaluateAttendanceGuardian(store, now), [store, now]);
  const autonomous = useMemo(() => evaluateAutonomousRoutineState(store, now), [store, now]);

  const checkIn = useCallback(async (shiftId?: string, notes?: string) => {
    setError(null);
    const res = await fetch('/api/attendance/checkin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ shiftId, notes }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Check-in failed');
      throw new Error(data.error || 'Check-in failed');
    }
    setStore(data.store);
    if (data.store.settings.soundAlertsEnabled) playSuccessTone();
  }, []);

  const checkOut = useCallback(async (notes?: string) => {
    setError(null);
    const res = await fetch('/api/attendance/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notes }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Check-out failed');
      throw new Error(data.error || 'Check-out failed');
    }
    setStore(data.store);
    if (data.store.settings.soundAlertsEnabled) playSuccessTone();
  }, []);

  const confirmDailyAttendance = useCallback(async (date: string) => {
    setError(null);
    const res = await fetch('/api/attendance/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date }),
    });
    const data = await res.json();
    if (res.ok) setStore(data.store);
  }, []);

  const startBreak = useCallback(async (label?: string) => {
    setError(null);
    const res = await fetch('/api/attendance/break/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label }),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Failed to start break');
      return;
    }
    setStore(data.store);
  }, []);

  const endBreak = useCallback(async () => {
    setError(null);
    const res = await fetch('/api/attendance/break/end', { method: 'POST' });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Failed to end break');
      return;
    }
    setStore(data.store);
  }, []);

  const submitCorrection: LifeSyncContextValue['submitCorrection'] = useCallback(async (payload) => {
    setError(null);
    const res = await fetch('/api/attendance/correct', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      setError(data.error || 'Failed to apply correction');
      throw new Error(data.error || 'Failed to apply correction');
    }
    setStore(data.store);
  }, []);

  const reviewCorrection = useCallback(
    async (correctionId: string, decision: 'approved' | 'rejected') => {
      setError(null);
      const res = await fetch('/api/attendance/correction-review', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ correctionId, decision }),
      });
      const data = await res.json();
      if (res.ok) setStore(data.store);
    },
    [],
  );

  const recordPcEvent = useCallback(
    async (eventType: PcSystemEvent['eventType'], details?: string) => {
      const res = await fetch('/api/system/pc-event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventType, details }),
      });
      if (res.ok) {
        const data = await res.json();
        setStore(data.store);
      }
    },
    [],
  );

  const triggerImHome = useCallback(async (commuteId?: string) => {
    setError(null);
    const res = await fetch('/api/commute/im-home', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ commuteId }),
    });
    const data = await res.json();
    if (res.ok) {
      setStore(data.store);
      if (data.store.settings.soundAlertsEnabled) playSuccessTone();
    }
  }, []);

  const activateShiftRoutine: LifeSyncContextValue['activateShiftRoutine'] = useCallback(
    async (payload) => {
      setError(null);
      const res = await fetch('/api/shifts/activate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to activate shift routine');
        throw new Error(data.error || 'Failed to activate shift routine');
      }
      if (!data.requiresConfirmation && data.store) {
        setStore(data.store);
      }
      return {
        requiresConfirmation: Boolean(data.requiresConfirmation),
        impact: data.impact,
        plan: data.plan ?? null,
      };
    },
    [],
  );

  const generateRoutinePlan: LifeSyncContextValue['generateRoutinePlan'] = useCallback(
    async (payload) => {
      setError(null);
      const res = await fetch('/api/routines/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to generate daily schedule');
        throw new Error(data.error || 'Failed to generate daily schedule');
      }
      if (data.store) setStore(data.store);
      return data.plan as PlannerGenerationResult;
    },
    [],
  );

  const rescheduleWithException: LifeSyncContextValue['rescheduleWithException'] = useCallback(
    async (payload) => {
      setError(null);
      const res = await fetch('/api/routines/reschedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to rebalance schedule');
        throw new Error(data.error || 'Failed to rebalance schedule');
      }
      if (data.store) setStore(data.store);
      return {
        plan: data.plan as PlannerGenerationResult,
        rescheduleResult: data.rescheduleResult,
      };
    },
    [],
  );

  const saveRoutineTemplate = useCallback(
    async (template: ShiftRoutineTemplate, regenerateToday = true) => {
      setError(null);
      const res = await fetch(`/api/routines/templates/${encodeURIComponent(template.id)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...template, regenerateToday }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || 'Failed to save routine template');
        throw new Error(data.error || 'Failed to save routine template');
      }
      if (data.store) setStore(data.store);
    },
    [],
  );

  const resetRoutineTemplates = useCallback(async () => {
    setError(null);
    const res = await fetch('/api/routines/templates/reset', { method: 'POST' });
    const data = await res.json();
    if (res.ok && data.store) {
      setStore(data.store);
    }
  }, []);

  const toggleTheme = useCallback(() => {
    updateStore((prev) => ({
      ...prev,
      settings: {
        ...prev.settings,
        theme: prev.settings.theme === 'dark' ? 'light' : 'dark',
      },
    }));
  }, [updateStore]);

  const dismissRingingAlarm = useCallback(() => {
    setActiveRingingAlarm(null);
  }, []);

  const snoozeRingingAlarm = useCallback(
    (minutes = 10) => {
      if (!activeRingingAlarm) return;
      const snoozeUntil = new Date(Date.now() + minutes * 60000).toISOString();
      const targetId = activeRingingAlarm.id;
      setActiveRingingAlarm(null);
      updateStore((prev) => ({
        ...prev,
        alarms: prev.alarms.map((a) =>
          a.id === targetId ? { ...a, snoozedUntilIso: snoozeUntil, lastTriggeredDate: null } : a,
        ),
      }));
    },
    [activeRingingAlarm, updateStore],
  );

  const loadDemoData = useCallback(async () => {
    const res = await fetch('/api/demo/load', { method: 'POST' });
    if (res.ok) setStore(await res.json());
  }, []);

  const clearDemoData = useCallback(async () => {
    const res = await fetch('/api/demo/clear', { method: 'POST' });
    if (res.ok) setStore(await res.json());
  }, []);

  const restoreSnapshot = useCallback(async (snapshot: LifeSyncStore) => {
    const res = await fetch('/api/backups/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ snapshot }),
    });
    if (res.ok) setStore(await res.json());
  }, []);

  return (
    <LifeSyncContext.Provider
      value={{
        store,
        loading,
        error,
        activeModule,
        setActiveModule,
        now,
        guardian,
        autonomous,
        syncAutonomousRoutine,
        activeRingingAlarm,
        dismissRingingAlarm,
        snoozeRingingAlarm,
        toggleTheme,
        checkIn,
        checkOut,
        confirmDailyAttendance,
        startBreak,
        endBreak,
        submitCorrection,
        reviewCorrection,
        recordPcEvent,
        triggerImHome,
        activateShiftRoutine,
        generateRoutinePlan,
        rescheduleWithException,
        saveRoutineTemplate,
        resetRoutineTemplates,
        updateStore,
        loadDemoData,
        clearDemoData,
        restoreSnapshot,
        clearError: () => setError(null),
      }}
    >
      {children}
    </LifeSyncContext.Provider>
  );
};

export function useLifeSync() {
  const ctx = useContext(LifeSyncContext);
  if (!ctx) throw new Error('useLifeSync must be used inside LifeSyncProvider');
  return ctx;
}
