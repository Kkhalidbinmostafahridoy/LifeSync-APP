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
import { apiRequest, SERVER_URL_CHANGED_EVENT } from '../utils/apiClient.ts';
import { getDhakaDateStr } from '../utils/dhakaTime.ts';

const OFFLINE_STORE_KEY = 'lifesync_offline_store_v1';

function readOfflineStore(): LifeSyncStore | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(OFFLINE_STORE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as LifeSyncStore;
    if (parsed && Array.isArray(parsed.shifts) && parsed.settings) {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

function writeOfflineStore(next: LifeSyncStore): void {
  try {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem(OFFLINE_STORE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota errors
  }
}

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
  connectionMode: 'server' | 'local';
  needsServerConfig: boolean;
  serverNoticeDismissed: boolean;
  dismissServerNotice: () => void;
  retryConnection: () => Promise<{ ok: boolean; error?: string; isHtmlResponse?: boolean }>;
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
  const [store, setStore] = useState<LifeSyncStore>(() => readOfflineStore() ?? createBaseStore());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [connectionMode, setConnectionMode] = useState<'server' | 'local'>('server');
  const [needsServerConfig, setNeedsServerConfig] = useState(false);
  const [serverNoticeDismissed, setServerNoticeDismissed] = useState(false);
  const [activeModule, setActiveModule] = useState<ModuleId>('dashboard');
  const [now, setNow] = useState<Date>(() => new Date());
  const [activeRingingAlarm, setActiveRingingAlarm] = useState<SmartAlarm | null>(null);
  const storeRef = useRef(store);
  storeRef.current = store;
  const connectionModeRef = useRef(connectionMode);
  connectionModeRef.current = connectionMode;

  useEffect(() => {
    const isDark = store.settings.theme === 'dark';
    document.documentElement.classList.toggle('dark', isDark);
  }, [store.settings.theme]);

  const loadFromServer = useCallback(async () => {
    try {
      const res = await apiRequest<LifeSyncStore>('/api/store');
      if (!res.ok || !res.data) {
        if (res.isHtmlResponse) {
          setNeedsServerConfig(true);
          setConnectionMode('local');
          setError(null);
          const cached = readOfflineStore();
          if (cached) setStore(cached);
          return { ok: false, error: res.error, isHtmlResponse: true };
        }
        setError(res.error || 'Failed to load workspace from backend database');
        return { ok: false, error: res.error, isHtmlResponse: false };
      }

      let data = res.data;
      setConnectionMode('server');
      setNeedsServerConfig(false);
      setServerNoticeDismissed(false);
      setError(null);

      // Autonomous shift detection & routine activation on startup (effective-date rule)
      const evalState = evaluateAutonomousRoutineState(data, new Date());
      if (
        evalState.needsAutonomousSync &&
        !evalState.hasUnconfirmedShiftConflict &&
        data.settings.autoScheduleEnabled !== false
      ) {
        const syncRes = await apiRequest<{ store?: LifeSyncStore }>('/api/autonomous/sync', {
          method: 'POST',
          body: JSON.stringify({ triggerReason: 'startup_auto_sync' }),
        });
        if (syncRes.ok && syncRes.data?.store) {
          data = syncRes.data.store;
        }
      }

      setStore(data);
      writeOfflineStore(data);
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Database connection error';
      setError(msg);
      return { ok: false, error: msg, isHtmlResponse: false };
    } finally {
      setLoading(false);
    }
  }, []);

  // Single Source of Truth + Automatic Effective-Date Shift Detection on Startup
  useEffect(() => {
    void loadFromServer();
  }, [loadFromServer]);

  // Automatically reconnect when user saves a new live Server URL
  useEffect(() => {
    const onUrlChanged = () => {
      setLoading(true);
      setServerNoticeDismissed(false);
      void loadFromServer();
    };
    window.addEventListener(SERVER_URL_CHANGED_EVENT, onUrlChanged);
    return () => window.removeEventListener(SERVER_URL_CHANGED_EVENT, onUrlChanged);
  }, [loadFromServer]);

  const persistStore = useCallback(async (next: LifeSyncStore) => {
    setStore(next);
    writeOfflineStore(next);
    if (connectionModeRef.current === 'local') {
      return;
    }
    const res = await apiRequest<LifeSyncStore>('/api/store/sync', {
      method: 'PUT',
      body: JSON.stringify(next),
    });
    if (!res.ok || !res.data) {
      if (res.isHtmlResponse) {
        setNeedsServerConfig(true);
        setConnectionMode('local');
        return;
      }
      setError(res.error || 'Failed to persist changes to database');
      return;
    }
    setStore(res.data);
    writeOfflineStore(res.data);
  }, []);

  const updateStore = useCallback(
    async (updater: (prev: LifeSyncStore) => LifeSyncStore) => {
      const next = updater(storeRef.current);
      await persistStore(next);
    },
    [persistStore],
  );

  const syncAutonomousRoutine = useCallback(async (forceIfConfirmed = false) => {
    if (connectionModeRef.current === 'local') {
      return;
    }
    setError(null);
    const res = await apiRequest<{ store?: LifeSyncStore }>('/api/autonomous/sync', {
      method: 'POST',
      body: JSON.stringify({
        forceIfConfirmed,
        triggerReason: forceIfConfirmed ? 'manual_confirmed_sync' : 'autonomous_sync',
      }),
    });
    if (!res.ok) {
      if (res.isHtmlResponse) {
        setNeedsServerConfig(true);
        setConnectionMode('local');
        return;
      }
      setError(res.error || 'Failed to sync autonomous routine');
      return;
    }
    if (res.data?.store) {
      setStore(res.data.store);
      writeOfflineStore(res.data.store);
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
    const res = await apiRequest<{ store: LifeSyncStore }>('/api/attendance/checkin', {
      method: 'POST',
      body: JSON.stringify({ shiftId, notes }),
    });
    if (!res.ok || !res.data?.store) {
      const msg = res.error || 'Check-in failed';
      setError(msg);
      throw new Error(msg);
    }
    setStore(res.data.store);
    if (res.data.store.settings.soundAlertsEnabled) playSuccessTone();
  }, []);

  const checkOut = useCallback(async (notes?: string) => {
    setError(null);
    const res = await apiRequest<{ store: LifeSyncStore }>('/api/attendance/checkout', {
      method: 'POST',
      body: JSON.stringify({ notes }),
    });
    if (!res.ok || !res.data?.store) {
      const msg = res.error || 'Check-out failed';
      setError(msg);
      throw new Error(msg);
    }
    setStore(res.data.store);
    if (res.data.store.settings.soundAlertsEnabled) playSuccessTone();
  }, []);

  const confirmDailyAttendance = useCallback(async (date: string) => {
    setError(null);
    const res = await apiRequest<{ store: LifeSyncStore }>('/api/attendance/confirm', {
      method: 'POST',
      body: JSON.stringify({ date }),
    });
    if (res.ok && res.data?.store) setStore(res.data.store);
    else if (!res.ok) setError(res.error || 'Failed to confirm attendance');
  }, []);

  const startBreak = useCallback(async (label?: string) => {
    setError(null);
    const res = await apiRequest<{ store: LifeSyncStore }>('/api/attendance/break/start', {
      method: 'POST',
      body: JSON.stringify({ label }),
    });
    if (!res.ok || !res.data?.store) {
      setError(res.error || 'Failed to start break');
      return;
    }
    setStore(res.data.store);
  }, []);

  const endBreak = useCallback(async () => {
    setError(null);
    const res = await apiRequest<{ store: LifeSyncStore }>('/api/attendance/break/end', {
      method: 'POST',
    });
    if (!res.ok || !res.data?.store) {
      setError(res.error || 'Failed to end break');
      return;
    }
    setStore(res.data.store);
  }, []);

  const submitCorrection: LifeSyncContextValue['submitCorrection'] = useCallback(async (payload) => {
    setError(null);
    const res = await apiRequest<{ store: LifeSyncStore }>('/api/attendance/correct', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!res.ok || !res.data?.store) {
      const msg = res.error || 'Failed to apply correction';
      setError(msg);
      throw new Error(msg);
    }
    setStore(res.data.store);
  }, []);

  const reviewCorrection = useCallback(
    async (correctionId: string, decision: 'approved' | 'rejected') => {
      setError(null);
      const res = await apiRequest<{ store: LifeSyncStore }>('/api/attendance/correction-review', {
        method: 'POST',
        body: JSON.stringify({ correctionId, decision }),
      });
      if (res.ok && res.data?.store) setStore(res.data.store);
      else if (!res.ok) setError(res.error || 'Failed to review correction');
    },
    [],
  );

  const recordPcEvent = useCallback(
    async (eventType: PcSystemEvent['eventType'], details?: string) => {
      const res = await apiRequest<{ store: LifeSyncStore }>('/api/system/pc-event', {
        method: 'POST',
        body: JSON.stringify({ eventType, details }),
      });
      if (res.ok && res.data?.store) {
        setStore(res.data.store);
      }
    },
    [],
  );

  const triggerImHome = useCallback(async (commuteId?: string) => {
    setError(null);
    const res = await apiRequest<{ store: LifeSyncStore }>('/api/commute/im-home', {
      method: 'POST',
      body: JSON.stringify({ commuteId }),
    });
    if (res.ok && res.data?.store) {
      setStore(res.data.store);
      if (res.data.store.settings.soundAlertsEnabled) playSuccessTone();
    } else if (!res.ok) {
      setError(res.error || 'Failed to trigger home arrival');
    }
  }, []);

  const activateShiftRoutine: LifeSyncContextValue['activateShiftRoutine'] = useCallback(
    async (payload) => {
      setError(null);
      const res = await apiRequest<{
        requiresConfirmation?: boolean;
        impact: ShiftActivationImpact;
        plan?: PlannerGenerationResult | null;
        store?: LifeSyncStore;
      }>('/api/shifts/activate', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!res.ok || !res.data) {
        const msg = res.error || 'Failed to activate shift routine';
        setError(msg);
        throw new Error(msg);
      }
      if (!res.data.requiresConfirmation && res.data.store) {
        setStore(res.data.store);
      }
      return {
        requiresConfirmation: Boolean(res.data.requiresConfirmation),
        impact: res.data.impact,
        plan: res.data.plan ?? null,
      };
    },
    [],
  );

  const generateRoutinePlan: LifeSyncContextValue['generateRoutinePlan'] = useCallback(
    async (payload) => {
      setError(null);
      const res = await apiRequest<{ plan: PlannerGenerationResult; store?: LifeSyncStore }>(
        '/api/routines/generate',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
      if (!res.ok || !res.data) {
        const msg = res.error || 'Failed to generate daily schedule';
        setError(msg);
        throw new Error(msg);
      }
      if (res.data.store) setStore(res.data.store);
      return res.data.plan;
    },
    [],
  );

  const rescheduleWithException: LifeSyncContextValue['rescheduleWithException'] = useCallback(
    async (payload) => {
      setError(null);
      const res = await apiRequest<{
        plan: PlannerGenerationResult;
        rescheduleResult: RescheduleResponse['rescheduleResult'];
        store?: LifeSyncStore;
      }>('/api/routines/reschedule', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (!res.ok || !res.data) {
        const msg = res.error || 'Failed to rebalance schedule';
        setError(msg);
        throw new Error(msg);
      }
      if (res.data.store) setStore(res.data.store);
      return {
        plan: res.data.plan,
        rescheduleResult: res.data.rescheduleResult,
      };
    },
    [],
  );

  const saveRoutineTemplate = useCallback(
    async (template: ShiftRoutineTemplate, regenerateToday = true) => {
      setError(null);
      const res = await apiRequest<{ store?: LifeSyncStore }>(
        `/api/routines/templates/${encodeURIComponent(template.id)}`,
        {
          method: 'PUT',
          body: JSON.stringify({ ...template, regenerateToday }),
        },
      );
      if (!res.ok) {
        const msg = res.error || 'Failed to save routine template';
        setError(msg);
        throw new Error(msg);
      }
      if (res.data?.store) setStore(res.data.store);
    },
    [],
  );

  const resetRoutineTemplates = useCallback(async () => {
    setError(null);
    const res = await apiRequest<{ store?: LifeSyncStore }>('/api/routines/templates/reset', {
      method: 'POST',
    });
    if (res.ok && res.data?.store) {
      setStore(res.data.store);
    } else if (!res.ok) {
      setError(res.error || 'Failed to reset templates');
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
    const res = await apiRequest<LifeSyncStore>('/api/demo/load', { method: 'POST' });
    if (res.ok && res.data) setStore(res.data);
  }, []);

  const clearDemoData = useCallback(async () => {
    const res = await apiRequest<LifeSyncStore>('/api/demo/clear', { method: 'POST' });
    if (res.ok && res.data) setStore(res.data);
  }, []);

  const restoreSnapshot = useCallback(async (snapshot: LifeSyncStore) => {
    const res = await apiRequest<LifeSyncStore>('/api/backups/restore', {
      method: 'POST',
      body: JSON.stringify({ snapshot }),
    });
    if (res.ok && res.data) setStore(res.data);
  }, []);

  return (
    <LifeSyncContext.Provider
      value={{
        store,
        loading,
        error,
        connectionMode,
        needsServerConfig,
        serverNoticeDismissed,
        dismissServerNotice: () => setServerNoticeDismissed(true),
        retryConnection: loadFromServer,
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
