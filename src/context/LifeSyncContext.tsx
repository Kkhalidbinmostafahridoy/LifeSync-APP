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
import {
  localActivateShiftRoutine,
  localCheckIn,
  localCheckOut,
  localClearDemoData,
  localConfirmDailyAttendance,
  localEndBreak,
  localGenerateRoutinePlan,
  localLoadDemoData,
  localRecordPcEvent,
  localRescheduleWithException,
  localResetRoutineTemplates,
  localReviewCorrection,
  localSaveRoutineTemplate,
  localStartBreak,
  localSubmitCorrection,
  localSyncAutonomousRoutine,
  localTriggerImHome,
} from '../services/localStoreActions.ts';
import {
  apiRequest,
  isServerUnavailableResult,
  SERVER_URL_CHANGED_EVENT,
  shouldUseLocalMode,
} from '../utils/apiClient.ts';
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
    const enterLocalMode = (reason?: string, isHtml = true) => {
      setNeedsServerConfig(true);
      setConnectionMode('local');
      setError(null);
      let base = readOfflineStore() ?? storeRef.current;
      const evalState = evaluateAutonomousRoutineState(base, new Date());
      if (
        evalState.needsAutonomousSync &&
        !evalState.hasUnconfirmedShiftConflict &&
        base.settings.autoScheduleEnabled !== false
      ) {
        base = localSyncAutonomousRoutine(base, false);
      }
      setStore(base);
      writeOfflineStore(base);
      return { ok: false, error: reason, isHtmlResponse: isHtml };
    };

    try {
      if (shouldUseLocalMode()) {
        return enterLocalMode('Running in on-device mode.', true);
      }

      const res = await apiRequest<LifeSyncStore>('/api/store');
      if (!res.ok || !res.data) {
        if (isServerUnavailableResult(res)) {
          return enterLocalMode(res.error, Boolean(res.isHtmlResponse));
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
    if (connectionModeRef.current === 'local' || shouldUseLocalMode()) {
      return;
    }
    const res = await apiRequest<LifeSyncStore>('/api/store/sync', {
      method: 'PUT',
      body: JSON.stringify(next),
    });
    if (!res.ok || !res.data) {
      if (isServerUnavailableResult(res)) {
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
    if (connectionModeRef.current === 'local' || shouldUseLocalMode()) {
      const next = localSyncAutonomousRoutine(storeRef.current, forceIfConfirmed);
      setStore(next);
      writeOfflineStore(next);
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
      if (isServerUnavailableResult(res)) {
        setNeedsServerConfig(true);
        setConnectionMode('local');
        const next = localSyncAutonomousRoutine(storeRef.current, forceIfConfirmed);
        setStore(next);
        writeOfflineStore(next);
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

  const applyLocalStore = useCallback((next: LifeSyncStore) => {
    setStore(next);
    writeOfflineStore(next);
  }, []);

  const checkIn = useCallback(async (shiftId?: string, notes?: string) => {
    setError(null);
    if ((connectionModeRef.current === 'local' || shouldUseLocalMode())) {
      const localRes = localCheckIn(storeRef.current, shiftId, notes);
      if (!localRes.ok || !localRes.store) {
        const msg = localRes.error || 'Check-in failed';
        setError(msg);
        throw new Error(msg);
      }
      applyLocalStore(localRes.store);
      if (localRes.store.settings.soundAlertsEnabled) playSuccessTone();
      return;
    }
    const res = await apiRequest<{ store: LifeSyncStore }>('/api/attendance/checkin', {
      method: 'POST',
      body: JSON.stringify({ shiftId, notes }),
    });
    if (isServerUnavailableResult(res)) {
      setNeedsServerConfig(true);
      setConnectionMode('local');
      const localRes = localCheckIn(storeRef.current, shiftId, notes);
      if (!localRes.ok || !localRes.store) {
        const msg = localRes.error || 'Check-in failed';
        setError(msg);
        throw new Error(msg);
      }
      applyLocalStore(localRes.store);
      if (localRes.store.settings.soundAlertsEnabled) playSuccessTone();
      return;
    }
    if (!res.ok || !res.data?.store) {
      const msg = res.error || 'Check-in failed';
      setError(msg);
      throw new Error(msg);
    }
    applyLocalStore(res.data.store);
    if (res.data.store.settings.soundAlertsEnabled) playSuccessTone();
  }, [applyLocalStore]);

  const checkOut = useCallback(async (notes?: string) => {
    setError(null);
    if ((connectionModeRef.current === 'local' || shouldUseLocalMode())) {
      const localRes = localCheckOut(storeRef.current, notes);
      if (!localRes.ok || !localRes.store) {
        const msg = localRes.error || 'Check-out failed';
        setError(msg);
        throw new Error(msg);
      }
      applyLocalStore(localRes.store);
      if (localRes.store.settings.soundAlertsEnabled) playSuccessTone();
      return;
    }
    const res = await apiRequest<{ store: LifeSyncStore }>('/api/attendance/checkout', {
      method: 'POST',
      body: JSON.stringify({ notes }),
    });
    if (isServerUnavailableResult(res)) {
      setNeedsServerConfig(true);
      setConnectionMode('local');
      const localRes = localCheckOut(storeRef.current, notes);
      if (!localRes.ok || !localRes.store) {
        const msg = localRes.error || 'Check-out failed';
        setError(msg);
        throw new Error(msg);
      }
      applyLocalStore(localRes.store);
      if (localRes.store.settings.soundAlertsEnabled) playSuccessTone();
      return;
    }
    if (!res.ok || !res.data?.store) {
      const msg = res.error || 'Check-out failed';
      setError(msg);
      throw new Error(msg);
    }
    applyLocalStore(res.data.store);
    if (res.data.store.settings.soundAlertsEnabled) playSuccessTone();
  }, [applyLocalStore]);

  const confirmDailyAttendance = useCallback(async (date: string) => {
    setError(null);
    if ((connectionModeRef.current === 'local' || shouldUseLocalMode())) {
      applyLocalStore(localConfirmDailyAttendance(storeRef.current, date));
      return;
    }
    const res = await apiRequest<{ store: LifeSyncStore }>('/api/attendance/confirm', {
      method: 'POST',
      body: JSON.stringify({ date }),
    });
    if (isServerUnavailableResult(res)) {
      setNeedsServerConfig(true);
      setConnectionMode('local');
      applyLocalStore(localConfirmDailyAttendance(storeRef.current, date));
    } else if (res.ok && res.data?.store) {
      applyLocalStore(res.data.store);
    } else if (!res.ok) {
      setError(res.error || 'Failed to confirm attendance');
    }
  }, [applyLocalStore]);

  const startBreak = useCallback(async (label?: string) => {
    setError(null);
    if ((connectionModeRef.current === 'local' || shouldUseLocalMode())) {
      const localRes = localStartBreak(storeRef.current, label);
      if (!localRes.ok || !localRes.store) {
        setError(localRes.error || 'Failed to start break');
        return;
      }
      applyLocalStore(localRes.store);
      return;
    }
    const res = await apiRequest<{ store: LifeSyncStore }>('/api/attendance/break/start', {
      method: 'POST',
      body: JSON.stringify({ label }),
    });
    if (isServerUnavailableResult(res)) {
      setNeedsServerConfig(true);
      setConnectionMode('local');
      const localRes = localStartBreak(storeRef.current, label);
      if (localRes.ok && localRes.store) applyLocalStore(localRes.store);
      else setError(localRes.error || 'Failed to start break');
      return;
    }
    if (!res.ok || !res.data?.store) {
      setError(res.error || 'Failed to start break');
      return;
    }
    applyLocalStore(res.data.store);
  }, [applyLocalStore]);

  const endBreak = useCallback(async () => {
    setError(null);
    if ((connectionModeRef.current === 'local' || shouldUseLocalMode())) {
      const localRes = localEndBreak(storeRef.current);
      if (!localRes.ok || !localRes.store) {
        setError(localRes.error || 'Failed to end break');
        return;
      }
      applyLocalStore(localRes.store);
      return;
    }
    const res = await apiRequest<{ store: LifeSyncStore }>('/api/attendance/break/end', {
      method: 'POST',
    });
    if (isServerUnavailableResult(res)) {
      setNeedsServerConfig(true);
      setConnectionMode('local');
      const localRes = localEndBreak(storeRef.current);
      if (localRes.ok && localRes.store) applyLocalStore(localRes.store);
      else setError(localRes.error || 'Failed to end break');
      return;
    }
    if (!res.ok || !res.data?.store) {
      setError(res.error || 'Failed to end break');
      return;
    }
    applyLocalStore(res.data.store);
  }, [applyLocalStore]);

  const submitCorrection: LifeSyncContextValue['submitCorrection'] = useCallback(async (payload) => {
    setError(null);
    if ((connectionModeRef.current === 'local' || shouldUseLocalMode())) {
      applyLocalStore(localSubmitCorrection(storeRef.current, payload));
      return;
    }
    const res = await apiRequest<{ store: LifeSyncStore }>('/api/attendance/correct', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (isServerUnavailableResult(res)) {
      setNeedsServerConfig(true);
      setConnectionMode('local');
      applyLocalStore(localSubmitCorrection(storeRef.current, payload));
      return;
    }
    if (!res.ok || !res.data?.store) {
      const msg = res.error || 'Failed to apply correction';
      setError(msg);
      throw new Error(msg);
    }
    applyLocalStore(res.data.store);
  }, [applyLocalStore]);

  const reviewCorrection = useCallback(
    async (correctionId: string, decision: 'approved' | 'rejected') => {
      setError(null);
      if ((connectionModeRef.current === 'local' || shouldUseLocalMode())) {
        applyLocalStore(localReviewCorrection(storeRef.current, correctionId, decision));
        return;
      }
      const res = await apiRequest<{ store: LifeSyncStore }>('/api/attendance/correction-review', {
        method: 'POST',
        body: JSON.stringify({ correctionId, decision }),
      });
      if (isServerUnavailableResult(res)) {
        setNeedsServerConfig(true);
        setConnectionMode('local');
        applyLocalStore(localReviewCorrection(storeRef.current, correctionId, decision));
      } else if (res.ok && res.data?.store) {
        applyLocalStore(res.data.store);
      } else if (!res.ok) {
        setError(res.error || 'Failed to review correction');
      }
    },
    [applyLocalStore],
  );

  const recordPcEvent = useCallback(
    async (eventType: PcSystemEvent['eventType'], details?: string) => {
      if ((connectionModeRef.current === 'local' || shouldUseLocalMode())) {
        applyLocalStore(localRecordPcEvent(storeRef.current, eventType, details));
        return;
      }
      const res = await apiRequest<{ store: LifeSyncStore }>('/api/system/pc-event', {
        method: 'POST',
        body: JSON.stringify({ eventType, details }),
      });
      if (isServerUnavailableResult(res)) {
        setNeedsServerConfig(true);
        setConnectionMode('local');
        applyLocalStore(localRecordPcEvent(storeRef.current, eventType, details));
      } else if (res.ok && res.data?.store) {
        applyLocalStore(res.data.store);
      }
    },
    [applyLocalStore],
  );

  const triggerImHome = useCallback(async (commuteId?: string) => {
    setError(null);
    if ((connectionModeRef.current === 'local' || shouldUseLocalMode())) {
      const next = localTriggerImHome(storeRef.current, commuteId);
      applyLocalStore(next);
      if (next.settings.soundAlertsEnabled) playSuccessTone();
      return;
    }
    const res = await apiRequest<{ store: LifeSyncStore }>('/api/commute/im-home', {
      method: 'POST',
      body: JSON.stringify({ commuteId }),
    });
    if (isServerUnavailableResult(res)) {
      setNeedsServerConfig(true);
      setConnectionMode('local');
      const next = localTriggerImHome(storeRef.current, commuteId);
      applyLocalStore(next);
      if (next.settings.soundAlertsEnabled) playSuccessTone();
    } else if (res.ok && res.data?.store) {
      applyLocalStore(res.data.store);
      if (res.data.store.settings.soundAlertsEnabled) playSuccessTone();
    } else if (!res.ok) {
      setError(res.error || 'Failed to trigger home arrival');
    }
  }, [applyLocalStore]);

  const activateShiftRoutine: LifeSyncContextValue['activateShiftRoutine'] = useCallback(
    async (payload) => {
      setError(null);
      if ((connectionModeRef.current === 'local' || shouldUseLocalMode())) {
        const localRes = localActivateShiftRoutine(storeRef.current, payload);
        if (!localRes.requiresConfirmation) applyLocalStore(localRes.store);
        return {
          requiresConfirmation: localRes.requiresConfirmation,
          impact: localRes.impact,
          plan: localRes.plan,
        };
      }
      const res = await apiRequest<{
        requiresConfirmation?: boolean;
        impact: ShiftActivationImpact;
        plan?: PlannerGenerationResult | null;
        store?: LifeSyncStore;
      }>('/api/shifts/activate', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (isServerUnavailableResult(res)) {
        setNeedsServerConfig(true);
        setConnectionMode('local');
        const localRes = localActivateShiftRoutine(storeRef.current, payload);
        if (!localRes.requiresConfirmation) applyLocalStore(localRes.store);
        return {
          requiresConfirmation: localRes.requiresConfirmation,
          impact: localRes.impact,
          plan: localRes.plan,
        };
      }
      if (!res.ok || !res.data) {
        const msg = res.error || 'Failed to activate shift routine';
        setError(msg);
        throw new Error(msg);
      }
      if (!res.data.requiresConfirmation && res.data.store) {
        applyLocalStore(res.data.store);
      }
      return {
        requiresConfirmation: Boolean(res.data.requiresConfirmation),
        impact: res.data.impact,
        plan: res.data.plan ?? null,
      };
    },
    [applyLocalStore],
  );

  const generateRoutinePlan: LifeSyncContextValue['generateRoutinePlan'] = useCallback(
    async (payload) => {
      setError(null);
      if ((connectionModeRef.current === 'local' || shouldUseLocalMode())) {
        const localRes = localGenerateRoutinePlan(storeRef.current, payload);
        applyLocalStore(localRes.store);
        return localRes.plan;
      }
      const res = await apiRequest<{ plan: PlannerGenerationResult; store?: LifeSyncStore }>(
        '/api/routines/generate',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        },
      );
      if (isServerUnavailableResult(res)) {
        setNeedsServerConfig(true);
        setConnectionMode('local');
        const localRes = localGenerateRoutinePlan(storeRef.current, payload);
        applyLocalStore(localRes.store);
        return localRes.plan;
      }
      if (!res.ok || !res.data) {
        const msg = res.error || 'Failed to generate daily schedule';
        setError(msg);
        throw new Error(msg);
      }
      if (res.data.store) applyLocalStore(res.data.store);
      return res.data.plan;
    },
    [applyLocalStore],
  );

  const rescheduleWithException: LifeSyncContextValue['rescheduleWithException'] = useCallback(
    async (payload) => {
      setError(null);
      if ((connectionModeRef.current === 'local' || shouldUseLocalMode())) {
        const localRes = localRescheduleWithException(storeRef.current, payload);
        applyLocalStore(localRes.store);
        return { plan: localRes.plan, rescheduleResult: localRes.rescheduleResult };
      }
      const res = await apiRequest<{
        plan: PlannerGenerationResult;
        rescheduleResult: RescheduleResponse['rescheduleResult'];
        store?: LifeSyncStore;
      }>('/api/routines/reschedule', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      if (isServerUnavailableResult(res)) {
        setNeedsServerConfig(true);
        setConnectionMode('local');
        const localRes = localRescheduleWithException(storeRef.current, payload);
        applyLocalStore(localRes.store);
        return { plan: localRes.plan, rescheduleResult: localRes.rescheduleResult };
      }
      if (!res.ok || !res.data) {
        const msg = res.error || 'Failed to rebalance schedule';
        setError(msg);
        throw new Error(msg);
      }
      if (res.data.store) applyLocalStore(res.data.store);
      return {
        plan: res.data.plan,
        rescheduleResult: res.data.rescheduleResult,
      };
    },
    [applyLocalStore],
  );

  const saveRoutineTemplate = useCallback(
    async (template: ShiftRoutineTemplate, regenerateToday = true) => {
      setError(null);
      if ((connectionModeRef.current === 'local' || shouldUseLocalMode())) {
        applyLocalStore(localSaveRoutineTemplate(storeRef.current, template, regenerateToday));
        return;
      }
      const res = await apiRequest<{ store?: LifeSyncStore }>(
        `/api/routines/templates/${encodeURIComponent(template.id)}`,
        {
          method: 'PUT',
          body: JSON.stringify({ ...template, regenerateToday }),
        },
      );
      if (isServerUnavailableResult(res)) {
        setNeedsServerConfig(true);
        setConnectionMode('local');
        applyLocalStore(localSaveRoutineTemplate(storeRef.current, template, regenerateToday));
        return;
      }
      if (!res.ok) {
        const msg = res.error || 'Failed to save routine template';
        setError(msg);
        throw new Error(msg);
      }
      if (res.data?.store) applyLocalStore(res.data.store);
    },
    [applyLocalStore],
  );

  const resetRoutineTemplates = useCallback(async () => {
    setError(null);
    if ((connectionModeRef.current === 'local' || shouldUseLocalMode())) {
      applyLocalStore(localResetRoutineTemplates(storeRef.current));
      return;
    }
    const res = await apiRequest<{ store?: LifeSyncStore }>('/api/routines/templates/reset', {
      method: 'POST',
    });
    if (isServerUnavailableResult(res)) {
      setNeedsServerConfig(true);
      setConnectionMode('local');
      applyLocalStore(localResetRoutineTemplates(storeRef.current));
    } else if (res.ok && res.data?.store) {
      applyLocalStore(res.data.store);
    } else if (!res.ok) {
      setError(res.error || 'Failed to reset templates');
    }
  }, [applyLocalStore]);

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
    setError(null);
    if (connectionModeRef.current === 'local' || shouldUseLocalMode()) {
      applyLocalStore(localLoadDemoData());
      return;
    }
    const res = await apiRequest<LifeSyncStore>('/api/demo/load', { method: 'POST' });
    if (isServerUnavailableResult(res)) {
      setNeedsServerConfig(true);
      setConnectionMode('local');
      applyLocalStore(localLoadDemoData());
    } else if (res.ok && res.data) {
      applyLocalStore(res.data);
    } else if (!res.ok) {
      setError(res.error || 'Failed to load sample demonstration data');
    }
  }, [applyLocalStore]);

  const clearDemoData = useCallback(async () => {
    setError(null);
    if (connectionModeRef.current === 'local' || shouldUseLocalMode()) {
      applyLocalStore(localClearDemoData());
      return;
    }
    const res = await apiRequest<LifeSyncStore>('/api/demo/clear', { method: 'POST' });
    if (isServerUnavailableResult(res)) {
      setNeedsServerConfig(true);
      setConnectionMode('local');
      applyLocalStore(localClearDemoData());
    } else if (res.ok && res.data) {
      applyLocalStore(res.data);
    } else if (!res.ok) {
      setError(res.error || 'Failed to clear sample data');
    }
  }, [applyLocalStore]);

  const restoreSnapshot = useCallback(async (snapshot: LifeSyncStore) => {
    setError(null);
    if (connectionModeRef.current === 'local' || shouldUseLocalMode()) {
      applyLocalStore(snapshot);
      return;
    }
    const res = await apiRequest<LifeSyncStore>('/api/backups/restore', {
      method: 'POST',
      body: JSON.stringify({ snapshot }),
    });
    if (isServerUnavailableResult(res)) {
      setNeedsServerConfig(true);
      setConnectionMode('local');
      applyLocalStore(snapshot);
    } else if (res.ok && res.data) {
      applyLocalStore(res.data);
    } else if (!res.ok) {
      setError(res.error || 'Failed to restore snapshot');
    }
  }, [applyLocalStore]);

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
