import {
  computeRemainingTempDays,
  evaluateMonthlyAssignmentWindow,
  findOverlappingTemporaryChange,
  resolveEffectiveShift,
  type EmployeeRecord,
  type MonthlyShiftAssignment,
  type ShiftChangeAuditEntry,
  type TemporaryShiftChange,
} from './shiftGovernance.ts';
import { evaluateShiftAndTimeManagement } from './shiftScheduler.ts';
import type { LifeSyncStore, Shift } from '../types/lifesync.ts';
import { getDhakaDateStr } from '../utils/dhakaTime.ts';

const LOCAL_GOV_KEY = 'lifesync_local_governance_v1';

interface LocalGovernanceState {
  employees: EmployeeRecord[];
  monthlyAssignments: MonthlyShiftAssignment[];
  temporaryChanges: TemporaryShiftChange[];
  auditLogs: ShiftChangeAuditEntry[];
}

export interface TempChangeWithRemaining extends TemporaryShiftChange {
  remainingDays?: number;
}

export interface GovernanceOverview {
  todayStr: string;
  monthKey: string;
  employees: EmployeeRecord[];
  monthlyAssignments: MonthlyShiftAssignment[];
  temporaryChanges: TempChangeWithRemaining[];
  auditLogs: ShiftChangeAuditEntry[];
  currentMonthWindow: {
    isOpen: boolean;
    currentDhakaDate: string;
    currentMonthKey: string;
    dayOfMonth: number;
    reason: string;
  };
  todayEffective: {
    source: 'temporary' | 'monthly' | 'legacy_assignment' | 'default';
    effectiveShift: Shift;
    regularMonthlyShift: Shift | null;
    activeTempChange: TempChangeWithRemaining | null;
    remainingTempDays: number;
  };
  shiftLifecycle: {
    shiftStatus: string;
    shiftStatusLabel: string;
    nextShiftWindow: { date: string; shift: { name: string; startTime: string } } | null;
    countdownToNextFormatted: string;
  };
  attendanceSummary: {
    todayStatus: string;
    isOnDuty: boolean;
    dailyWorkingMinutes: number;
    monthlyWorkingMinutes: number;
    monthlyRecordsCount: number;
  };
  latestReports: {
    pdf: { id: string; reportType: string; generatedAt: string; fileName: string } | null;
    xlsx: { id: string; reportType: string; generatedAt: string; fileName: string } | null;
    totalStored: number;
  };
}

function getStorage(): Storage | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function defaultEmployee(store: LifeSyncStore, nowIso: string): EmployeeRecord {
  return {
    id: 'emp_primary',
    employeeCode: 'EMP-001',
    fullName: store.settings.userName || 'Primary Employee',
    email: store.notificationPreferences?.emailAddress || 'employee@lifesync.local',
    departmentId: 'dept_eng',
    designation: 'Software Engineer',
    defaultShiftId: store.settings.defaultShiftId || 'shift_morning',
    status: 'active',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

function readState(store: LifeSyncStore): LocalGovernanceState {
  const nowIso = new Date().toISOString();
  const fallback: LocalGovernanceState = {
    employees: [defaultEmployee(store, nowIso)],
    monthlyAssignments: [],
    temporaryChanges: [],
    auditLogs: [],
  };
  const storage = getStorage();
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(LOCAL_GOV_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<LocalGovernanceState>;
    const employees =
      Array.isArray(parsed.employees) && parsed.employees.length > 0
        ? parsed.employees
        : fallback.employees;
    return {
      employees,
      monthlyAssignments: Array.isArray(parsed.monthlyAssignments) ? parsed.monthlyAssignments : [],
      temporaryChanges: Array.isArray(parsed.temporaryChanges) ? parsed.temporaryChanges : [],
      auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
    };
  } catch {
    return fallback;
  }
}

function writeState(state: LocalGovernanceState): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(LOCAL_GOV_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

export function getLocalGovernanceOverview(
  store: LifeSyncStore,
  nowDate: Date = new Date(),
): GovernanceOverview {
  const state = readState(store);
  const todayStr = getDhakaDateStr(nowDate);
  const monthKey = todayStr.slice(0, 7);
  const win = evaluateMonthlyAssignmentWindow(monthKey, nowDate);

  // Auto-mark expired active temporary changes as completed while preserving history
  let changed = false;
  const syncedTemps = state.temporaryChanges.map((tc) => {
    if (tc.status === 'active' && tc.endDate < todayStr) {
      changed = true;
      return { ...tc, status: 'completed' as const, updatedAt: nowDate.toISOString() };
    }
    return tc;
  });
  if (changed) {
    writeState({ ...state, temporaryChanges: syncedTemps });
  }

  const primaryEmpId = state.employees[0]?.id || 'emp_primary';
  const resolution = resolveEffectiveShift({
    dateStr: todayStr,
    employeeId: primaryEmpId,
    shifts: store.shifts,
    monthlyAssignments: state.monthlyAssignments,
    temporaryChanges: syncedTemps,
    dailyAssignments: store.shiftAssignments,
    defaultShiftId: store.settings.defaultShiftId,
  });

  const shiftEval = evaluateShiftAndTimeManagement(store, nowDate, resolution.effectiveShift.id);
  const todayRecord = store.attendanceRecords.find((r) => r.date === todayStr);
  const monthlyRecs = store.attendanceRecords.filter((r) => r.date.startsWith(monthKey));
  const monthlyWorkingMinutes = monthlyRecs.reduce((sum, r) => sum + (r.netWorkingMinutes || 0), 0);

  return {
    todayStr,
    monthKey,
    employees: state.employees,
    monthlyAssignments: state.monthlyAssignments,
    temporaryChanges: syncedTemps.map((tc) => ({
      ...tc,
      remainingDays: computeRemainingTempDays(tc, todayStr),
    })),
    auditLogs: state.auditLogs.slice(0, 100),
    currentMonthWindow: win,
    todayEffective: {
      source: resolution.source,
      effectiveShift: resolution.effectiveShift,
      regularMonthlyShift: resolution.regularMonthlyShift,
      activeTempChange: resolution.activeTempChange
        ? {
            ...resolution.activeTempChange,
            remainingDays: resolution.remainingTempDays,
          }
        : null,
      remainingTempDays: resolution.remainingTempDays,
    },
    shiftLifecycle: {
      shiftStatus: shiftEval.shiftStatus,
      shiftStatusLabel: shiftEval.shiftStatusLabel,
      nextShiftWindow: shiftEval.nextShiftWindow
        ? {
            date: shiftEval.nextShiftWindow.date,
            shift: {
              name: shiftEval.nextShiftWindow.shift.name,
              startTime: shiftEval.nextShiftWindow.shift.startTime,
            },
          }
        : null,
      countdownToNextFormatted: shiftEval.countdownToNextFormatted,
    },
    attendanceSummary: {
      todayStatus: todayRecord?.status ?? 'pending',
      isOnDuty: shiftEval.isOnDuty,
      dailyWorkingMinutes: todayRecord?.netWorkingMinutes ?? 0,
      monthlyWorkingMinutes,
      monthlyRecordsCount: monthlyRecs.length,
    },
    latestReports: {
      pdf: null,
      xlsx: null,
      totalStored: 0,
    },
  };
}

export function saveLocalMonthlyShiftAssignment(
  store: LifeSyncStore,
  payload: {
    employeeId: string;
    monthKey: string;
    shiftId: string;
    actor: string;
    notes?: string;
  },
  nowDate: Date = new Date(),
): { ok: boolean; isUpdate?: boolean; error?: string } {
  if (!/^\d{4}-\d{2}$/.test(payload.monthKey)) {
    return { ok: false, error: 'Invalid month format. Expected YYYY-MM.' };
  }
  const win = evaluateMonthlyAssignmentWindow(payload.monthKey, nowDate);
  const state = readState(store);
  const nowIso = nowDate.toISOString();
  const actor = payload.actor.trim() || 'Admin';

  if (!win.isOpen) {
    const blockedLog: ShiftChangeAuditEntry = {
      id: `audit_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      changeType: 'MONTHLY_LOCKED_BLOCKED',
      employeeId: payload.employeeId,
      monthKey: payload.monthKey,
      startDate: null,
      endDate: null,
      originalShiftId: null,
      newShiftId: payload.shiftId,
      actor,
      reason: win.reason,
      createdAt: nowIso,
    };
    writeState({
      ...state,
      auditLogs: [blockedLog, ...state.auditLogs].slice(0, 200),
    });
    return { ok: false, error: win.reason };
  }

  const existing = state.monthlyAssignments.find(
    (m) => m.employeeId === payload.employeeId && m.monthKey === payload.monthKey,
  );
  const isUpdate = Boolean(existing);
  const updatedAssignment: MonthlyShiftAssignment = existing
    ? {
        ...existing,
        shiftId: payload.shiftId,
        updatedBy: actor,
        updatedAt: nowIso,
        notes: payload.notes?.trim() ?? existing.notes,
      }
    : {
        id: `msa_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        employeeId: payload.employeeId,
        monthKey: payload.monthKey,
        shiftId: payload.shiftId,
        assignedBy: actor,
        assignedAt: nowIso,
        updatedBy: actor,
        updatedAt: nowIso,
        notes: payload.notes?.trim() ?? '',
      };

  const monthlyAssignments = existing
    ? state.monthlyAssignments.map((m) => (m.id === existing.id ? updatedAssignment : m))
    : [updatedAssignment, ...state.monthlyAssignments];

  const auditEntry: ShiftChangeAuditEntry = {
    id: `audit_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    changeType: isUpdate ? 'MONTHLY_UPDATED' : 'MONTHLY_ASSIGNED',
    employeeId: payload.employeeId,
    monthKey: payload.monthKey,
    startDate: null,
    endDate: null,
    originalShiftId: existing?.shiftId ?? null,
    newShiftId: payload.shiftId,
    actor,
    reason: payload.notes?.trim() || `Regular monthly shift ${isUpdate ? 'updated' : 'assigned'} during 1st–5th window`,
    createdAt: nowIso,
  };

  writeState({
    ...state,
    monthlyAssignments,
    auditLogs: [auditEntry, ...state.auditLogs].slice(0, 200),
  });

  return { ok: true, isUpdate };
}

export function createLocalTemporaryShiftChange(
  store: LifeSyncStore,
  payload: {
    employeeId: string;
    temporaryShiftId: string;
    startDate: string;
    endDate: string;
    reason: string;
    approvedBy: string;
  },
  nowDate: Date = new Date(),
): { ok: boolean; tempChange?: TemporaryShiftChange; error?: string } {
  if (payload.endDate < payload.startDate) {
    return { ok: false, error: 'End date cannot be earlier than start date.' };
  }
  if (payload.reason.trim().length < 3) {
    return { ok: false, error: 'Please provide a reason (at least 3 characters).' };
  }

  const state = readState(store);
  const overlap = findOverlappingTemporaryChange({
    employeeId: payload.employeeId,
    startDate: payload.startDate,
    endDate: payload.endDate,
    existingChanges: state.temporaryChanges,
  });
  if (overlap) {
    return {
      ok: false,
      error: `Overlaps with existing temporary shift change (${overlap.startDate} to ${overlap.endDate}). Cancel it first or pick non-overlapping dates.`,
    };
  }

  const baseResolution = resolveEffectiveShift({
    dateStr: payload.startDate,
    employeeId: payload.employeeId,
    shifts: store.shifts,
    monthlyAssignments: state.monthlyAssignments,
    temporaryChanges: [],
    dailyAssignments: store.shiftAssignments,
    defaultShiftId: store.settings.defaultShiftId,
  });

  const nowIso = nowDate.toISOString();
  const approver = payload.approvedBy.trim() || 'Admin';
  const tempChange: TemporaryShiftChange = {
    id: `tsc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    employeeId: payload.employeeId,
    originalShiftId: baseResolution.effectiveShift.id,
    temporaryShiftId: payload.temporaryShiftId,
    startDate: payload.startDate,
    endDate: payload.endDate,
    reason: payload.reason.trim(),
    approvedBy: approver,
    status: 'active',
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  const auditEntry: ShiftChangeAuditEntry = {
    id: `audit_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    changeType: 'TEMP_CREATED',
    employeeId: payload.employeeId,
    monthKey: payload.startDate.slice(0, 7),
    startDate: payload.startDate,
    endDate: payload.endDate,
    originalShiftId: baseResolution.effectiveShift.id,
    newShiftId: payload.temporaryShiftId,
    actor: approver,
    reason: payload.reason.trim(),
    createdAt: nowIso,
  };

  writeState({
    ...state,
    temporaryChanges: [tempChange, ...state.temporaryChanges],
    auditLogs: [auditEntry, ...state.auditLogs].slice(0, 200),
  });

  return { ok: true, tempChange };
}

export function cancelLocalTemporaryShiftChange(
  store: LifeSyncStore,
  id: string,
  actor: string,
  reason: string,
  nowDate: Date = new Date(),
): { ok: boolean; error?: string } {
  const state = readState(store);
  const existing = state.temporaryChanges.find((t) => t.id === id);
  if (!existing) {
    return { ok: false, error: 'Temporary shift change record not found.' };
  }
  const nowIso = nowDate.toISOString();
  const cleanActor = actor.trim() || 'Admin';
  const updated = state.temporaryChanges.map((t) =>
    t.id === id ? { ...t, status: 'cancelled' as const, updatedAt: nowIso } : t,
  );
  const auditEntry: ShiftChangeAuditEntry = {
    id: `audit_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    changeType: 'TEMP_CANCELLED',
    employeeId: existing.employeeId,
    monthKey: existing.startDate.slice(0, 7),
    startDate: existing.startDate,
    endDate: existing.endDate,
    originalShiftId: existing.temporaryShiftId,
    newShiftId: existing.originalShiftId,
    actor: cleanActor,
    reason: reason.trim() || 'Cancelled temporary shift change',
    createdAt: nowIso,
  };
  writeState({
    ...state,
    temporaryChanges: updated,
    auditLogs: [auditEntry, ...state.auditLogs].slice(0, 200),
  });
  return { ok: true };
}
