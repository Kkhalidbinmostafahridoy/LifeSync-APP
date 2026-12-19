import type {
  AttendanceRecord,
  Holiday,
  LeaveRecord,
  LifeSyncStore,
  Shift,
  ShiftAssignment,
  SpecialWorkDay,
  WeekendSettings,
} from '../types/lifesync.ts';
import {
  addDaysToDateStr,
  formatHHMM12h,
  getDhakaDateStr,
} from '../utils/dhakaTime.ts';
import {
  getShiftWindowForDate,
  isDateHolidayOrWeekend,
  resolveShiftForDate,
} from './attendanceEngine.ts';
import {
  resolveEffectiveShift,
  type MonthlyShiftAssignment,
  type TemporaryShiftChange,
} from './shiftGovernance.ts';

export interface ShiftGovernanceContext {
  employeeId?: string;
  monthlyAssignments?: MonthlyShiftAssignment[];
  temporaryChanges?: TemporaryShiftChange[];
}

export type ShiftLifecycleStatus =
  | 'before_shift'
  | 'active_window'
  | 'on_duty'
  | 'completed'
  | 'missed'
  | 'off_day';

export type TimeManagementMode =
  | 'pre_shift'
  | 'paused_on_duty'
  | 'post_shift'
  | 'off_day';

export interface ShiftWindowInfo {
  date: string;
  shift: Shift;
  scheduledStartIso: string;
  scheduledEndIso: string;
}

export interface LiveShiftAndTimeState {
  nowIso: string;
  todayDateStr: string;
  activeRecord: AttendanceRecord | null;
  currentShiftDate: string;
  currentShift: Shift;
  scheduledStartIso: string;
  scheduledEndIso: string;
  shiftStatus: ShiftLifecycleStatus;
  shiftStatusLabel: string;
  canCheckIn: boolean;
  canCheckOut: boolean;
  checkInDisabledReason: string | null;
  isOnDuty: boolean;
  isOffDay: boolean;
  secondsUntilShiftStart: number;
  countdownToStartFormatted: string;
  nextShiftWindow: ShiftWindowInfo | null;
  secondsUntilNextShift: number;
  countdownToNextFormatted: string;
  effectiveSource: 'temporary' | 'monthly' | 'legacy_assignment' | 'default';
  regularMonthlyShift: Shift | null;
  activeTempChange: TemporaryShiftChange | null;
  remainingTempDays: number;
  timeManagement: {
    mode: TimeManagementMode;
    isActive: boolean;
    label: string;
    reason: string;
    sinceIso: string | null;
    elapsedSeconds: number;
    elapsedFormatted: string;
  };
}

export function formatSecondsHMS(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatSecondsCompact(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const d = Math.floor(safe / 86400);
  const h = Math.floor((safe % 86400) / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = safe % 60;
  if (d > 0) return `${d}d ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function getEffectiveShiftForDate(
  dateStr: string,
  shifts: Shift[],
  assignments: ShiftAssignment[],
  defaultShiftId: string,
  holidays: Holiday[],
  weekendSettings: WeekendSettings,
  leaveRecords: LeaveRecord[],
  specialWorkDays: SpecialWorkDay[],
  governance?: ShiftGovernanceContext,
): {
  shift: Shift;
  isOffDay: boolean;
  source: 'temporary' | 'monthly' | 'legacy_assignment' | 'default';
  regularMonthlyShift: Shift | null;
  activeTempChange: TemporaryShiftChange | null;
  remainingTempDays: number;
} {
  const dayFlags = isDateHolidayOrWeekend(
    dateStr,
    holidays,
    weekendSettings,
    leaveRecords,
    specialWorkDays,
  );
  const resolved =
    governance &&
    ((governance.monthlyAssignments?.length ?? 0) > 0 ||
      (governance.temporaryChanges?.length ?? 0) > 0)
      ? resolveEffectiveShift({
          dateStr,
          employeeId: governance.employeeId ?? 'emp_primary',
          shifts,
          monthlyAssignments: governance.monthlyAssignments ?? [],
          temporaryChanges: governance.temporaryChanges ?? [],
          dailyAssignments: assignments,
          defaultShiftId,
        })
      : {
          dateStr,
          effectiveShift: resolveShiftForDate(dateStr, shifts, assignments, defaultShiftId),
          source: 'legacy_assignment' as const,
          regularMonthlyShift: null,
          activeTempChange: null,
          remainingTempDays: 0,
        };

  if (dayFlags.specialWorkDay) {
    const specialShift =
      shifts.find((s) => s.id === dayFlags.specialWorkDay!.shiftId) ?? resolved.effectiveShift;
    return {
      shift: specialShift,
      isOffDay: false,
      source: resolved.source,
      regularMonthlyShift: resolved.regularMonthlyShift,
      activeTempChange: resolved.activeTempChange,
      remainingTempDays: resolved.remainingTempDays,
    };
  }
  const isOffDay = dayFlags.isHoliday || dayFlags.isWeekend || dayFlags.isLeave;
  return {
    shift: resolved.effectiveShift,
    isOffDay,
    source: resolved.source,
    regularMonthlyShift: resolved.regularMonthlyShift,
    activeTempChange: resolved.activeTempChange,
    remainingTempDays: resolved.remainingTempDays,
  };
}

/**
 * Checks if assigning `candidateShift` on `candidateDate` overlaps any adjacent shift window
 * (handles overnight shifts crossing midnight in Asia/Dhaka).
 */
export function findOverlappingShiftWindow(
  candidateDate: string,
  candidateShift: Shift,
  shifts: Shift[],
  assignments: ShiftAssignment[],
  defaultShiftId: string,
): { conflictDate: string; conflictShiftName: string } | null {
  const candWin = getShiftWindowForDate(candidateDate, candidateShift);
  const candStart = new Date(candWin.scheduledStartIso).getTime();
  const candEnd = new Date(candWin.scheduledEndIso).getTime();

  for (const offset of [-1, 1]) {
    const adjDate = addDaysToDateStr(candidateDate, offset);
    const hasExplicit = assignments.some((a) => a.date === adjDate);
    if (!hasExplicit) continue;
    const adjShift = resolveShiftForDate(adjDate, shifts, assignments, defaultShiftId);
    const adjWin = getShiftWindowForDate(adjDate, adjShift);
    const adjStart = new Date(adjWin.scheduledStartIso).getTime();
    const adjEnd = new Date(adjWin.scheduledEndIso).getTime();
    if (candStart < adjEnd && adjStart < candEnd) {
      return { conflictDate: adjDate, conflictShiftName: adjShift.name };
    }
  }
  return null;
}

/**
 * Finds the next upcoming working shift window strictly after `afterMs`.
 */
export function findNextShiftWindow(
  store: LifeSyncStore,
  afterDateStr: string,
  afterMs: number,
  maxLookaheadDays = 14,
  governance?: ShiftGovernanceContext,
): ShiftWindowInfo | null {
  for (let offset = 0; offset <= maxLookaheadDays; offset++) {
    const dStr = addDaysToDateStr(afterDateStr, offset);
    const { shift, isOffDay } = getEffectiveShiftForDate(
      dStr,
      store.shifts,
      store.shiftAssignments,
      store.settings.defaultShiftId,
      store.holidays,
      store.weekendSettings,
      store.leaveRecords,
      store.specialWorkDays,
      governance,
    );
    if (isOffDay) continue;
    const win = getShiftWindowForDate(dStr, shift);
    const startMs = new Date(win.scheduledStartIso).getTime();
    if (startMs > afterMs) {
      return {
        date: dStr,
        shift,
        scheduledStartIso: win.scheduledStartIso,
        scheduledEndIso: win.scheduledEndIso,
      };
    }
  }
  return null;
}

/**
 * Authoritative shift detection, check-in gating, and automatic Time Management evaluator.
 * Used identically on both Express backend (validation) and React UI (live countdowns).
 */
export function evaluateShiftAndTimeManagement(
  store: LifeSyncStore,
  nowDate: Date = new Date(),
  overrideShiftId?: string,
  governance?: ShiftGovernanceContext,
): LiveShiftAndTimeState {
  const nowIso = nowDate.toISOString();
  const nowMs = nowDate.getTime();
  const todayStr = getDhakaDateStr(nowDate);
  const yesterdayStr = addDaysToDateStr(todayStr, -1);

  // 1. Check any open attendance session (handles overnight shift started yesterday!)
  const openRecord =
    store.attendanceRecords.find((r) => r.checkInIso && !r.checkOutIso) ?? null;

  if (openRecord && openRecord.checkInIso) {
    const shift =
      store.shifts.find((s) => s.id === openRecord.shiftId) ?? store.shifts[0];
    const win = getShiftWindowForDate(openRecord.date, shift);
    const openEff = getEffectiveShiftForDate(
      openRecord.date,
      store.shifts,
      store.shiftAssignments,
      store.settings.defaultShiftId,
      store.holidays,
      store.weekendSettings,
      store.leaveRecords,
      store.specialWorkDays,
      governance,
    );
    const nextWin = findNextShiftWindow(
      store,
      openRecord.date,
      new Date(win.scheduledEndIso).getTime() - 1,
      14,
      governance,
    );
    const secsToNext = nextWin
      ? Math.max(0, Math.floor((new Date(nextWin.scheduledStartIso).getTime() - nowMs) / 1000))
      : 0;
    const dutyElapsedSec = Math.max(
      0,
      Math.floor((nowMs - new Date(openRecord.checkInIso).getTime()) / 1000),
    );

    return {
      nowIso,
      todayDateStr: todayStr,
      activeRecord: openRecord,
      currentShiftDate: openRecord.date,
      currentShift: shift,
      scheduledStartIso: win.scheduledStartIso,
      scheduledEndIso: win.scheduledEndIso,
      shiftStatus: 'on_duty',
      shiftStatusLabel: 'On Duty (Checked In)',
      canCheckIn: false,
      canCheckOut: true,
      checkInDisabledReason: 'Already checked in — duplicate check-in blocked until check-out.',
      isOnDuty: true,
      isOffDay: false,
      secondsUntilShiftStart: 0,
      countdownToStartFormatted: '00:00:00',
      nextShiftWindow: nextWin,
      secondsUntilNextShift: secsToNext,
      countdownToNextFormatted: formatSecondsCompact(secsToNext),
      effectiveSource: openEff.source,
      regularMonthlyShift: openEff.regularMonthlyShift,
      activeTempChange: openEff.activeTempChange,
      remainingTempDays: openEff.remainingTempDays,
      timeManagement: {
        mode: 'paused_on_duty',
        isActive: false,
        label: 'PAUSED — On Office Duty',
        reason: `Automatically paused since check-in (${shift.name}). Resumes immediately after check-out.`,
        sinceIso: openRecord.checkInIso,
        elapsedSeconds: dutyElapsedSec,
        elapsedFormatted: formatSecondsHMS(dutyElapsedSec),
      },
    };
  }

  // 2. Check if yesterday's overnight shift window is STILL active right now (midnight transition!)
  const yestEff = getEffectiveShiftForDate(
    yesterdayStr,
    store.shifts,
    store.shiftAssignments,
    store.settings.defaultShiftId,
    store.holidays,
    store.weekendSettings,
    store.leaveRecords,
    store.specialWorkDays,
    governance,
  );
  const yestWin = getShiftWindowForDate(yesterdayStr, yestEff.shift);
  const yestRecord = store.attendanceRecords.find((r) => r.date === yesterdayStr) ?? null;
  const inYesterdayOvernightWindow =
    !yestEff.isOffDay &&
    yestEff.shift.isOvernight &&
    !yestRecord?.checkInIso &&
    nowMs >= new Date(yestWin.scheduledStartIso).getTime() &&
    nowMs < new Date(yestWin.scheduledEndIso).getTime();

  if (inYesterdayOvernightWindow) {
    const nextWin = findNextShiftWindow(
      store,
      todayStr,
      new Date(yestWin.scheduledEndIso).getTime() - 1,
      14,
      governance,
    );
    const secsToNext = nextWin
      ? Math.max(0, Math.floor((new Date(nextWin.scheduledStartIso).getTime() - nowMs) / 1000))
      : 0;
    return {
      nowIso,
      todayDateStr: todayStr,
      activeRecord: yestRecord,
      currentShiftDate: yesterdayStr,
      currentShift: yestEff.shift,
      scheduledStartIso: yestWin.scheduledStartIso,
      scheduledEndIso: yestWin.scheduledEndIso,
      shiftStatus: 'active_window',
      shiftStatusLabel: 'Overnight Shift Active — Ready',
      canCheckIn: true,
      canCheckOut: false,
      checkInDisabledReason: null,
      isOnDuty: false,
      isOffDay: false,
      secondsUntilShiftStart: 0,
      countdownToStartFormatted: '00:00:00',
      nextShiftWindow: nextWin,
      secondsUntilNextShift: secsToNext,
      countdownToNextFormatted: formatSecondsCompact(secsToNext),
      effectiveSource: yestEff.source,
      regularMonthlyShift: yestEff.regularMonthlyShift,
      activeTempChange: yestEff.activeTempChange,
      remainingTempDays: yestEff.remainingTempDays,
      timeManagement: {
        mode: 'pre_shift',
        isActive: true,
        label: 'ACTIVE — Awaiting Check-In',
        reason: 'Overnight shift window is live. Check-in will immediately pause Time Management.',
        sinceIso: null,
        elapsedSeconds: 0,
        elapsedFormatted: '00:00:00',
      },
    };
  }

  // 3. Today's shift resolution
  const todayEff = getEffectiveShiftForDate(
    todayStr,
    store.shifts,
    store.shiftAssignments,
    store.settings.defaultShiftId,
    store.holidays,
    store.weekendSettings,
    store.leaveRecords,
    store.specialWorkDays,
    governance,
  );
  const currentShift = overrideShiftId
    ? store.shifts.find((s) => s.id === overrideShiftId) ?? todayEff.shift
    : todayEff.shift;
  const todayWin = getShiftWindowForDate(todayStr, currentShift);
  const startMs = new Date(todayWin.scheduledStartIso).getTime();
  const endMs = new Date(todayWin.scheduledEndIso).getTime();
  const todayRecord = store.attendanceRecords.find((r) => r.date === todayStr) ?? null;

  // Most recent completed checkout (drives post-shift Time Management timer!)
  const latestCompletedCheckout = [...store.attendanceRecords]
    .filter((r) => Boolean(r.checkOutIso))
    .sort((a, b) => (b.checkOutIso ?? '').localeCompare(a.checkOutIso ?? ''))[0] ?? null;

  // Case 3A: Already checked in & checked out for today -> Completed -> Post-shift Time Management ACTIVE!
  if (todayRecord && todayRecord.checkInIso && todayRecord.checkOutIso) {
    const nextWin = findNextShiftWindow(store, addDaysToDateStr(todayStr, 1), nowMs, 14, governance);
    const secsToNext = nextWin
      ? Math.max(0, Math.floor((new Date(nextWin.scheduledStartIso).getTime() - nowMs) / 1000))
      : 0;
    const sinceIso = todayRecord.checkOutIso;
    const elapsedSec = Math.max(0, Math.floor((nowMs - new Date(sinceIso).getTime()) / 1000));

    return {
      nowIso,
      todayDateStr: todayStr,
      activeRecord: todayRecord,
      currentShiftDate: todayStr,
      currentShift: store.shifts.find((s) => s.id === todayRecord.shiftId) ?? currentShift,
      scheduledStartIso: todayWin.scheduledStartIso,
      scheduledEndIso: todayWin.scheduledEndIso,
      shiftStatus: 'completed',
      shiftStatusLabel: 'Shift Completed',
      canCheckIn: false,
      canCheckOut: false,
      checkInDisabledReason: nextWin
        ? `Today's shift is completed. Next shift (${nextWin.shift.name}) opens at ${formatHHMM12h(nextWin.shift.startTime)} on ${nextWin.date}.`
        : "Today's shift is already completed.",
      isOnDuty: false,
      isOffDay: false,
      secondsUntilShiftStart: secsToNext,
      countdownToStartFormatted: formatSecondsCompact(secsToNext),
      nextShiftWindow: nextWin,
      secondsUntilNextShift: secsToNext,
      countdownToNextFormatted: formatSecondsCompact(secsToNext),
      effectiveSource: todayEff.source,
      regularMonthlyShift: todayEff.regularMonthlyShift,
      activeTempChange: todayEff.activeTempChange,
      remainingTempDays: todayEff.remainingTempDays,
      timeManagement: {
        mode: 'post_shift',
        isActive: true,
        label: 'ACTIVE — Post-Shift Tracking',
        reason: 'Automatically reactivated at check-out and tracking until next valid office check-in.',
        sinceIso,
        elapsedSeconds: elapsedSec,
        elapsedFormatted: formatSecondsHMS(elapsedSec),
      },
    };
  }

  // Case 3B: Off-day / Holiday / Weekend / Leave
  if (todayEff.isOffDay) {
    const nextWin = findNextShiftWindow(store, addDaysToDateStr(todayStr, 1), nowMs, 14, governance);
    const secsToNext = nextWin
      ? Math.max(0, Math.floor((new Date(nextWin.scheduledStartIso).getTime() - nowMs) / 1000))
      : 0;
    const sinceIso = latestCompletedCheckout?.checkOutIso ?? null;
    const elapsedSec = sinceIso
      ? Math.max(0, Math.floor((nowMs - new Date(sinceIso).getTime()) / 1000))
      : 0;

    return {
      nowIso,
      todayDateStr: todayStr,
      activeRecord: todayRecord,
      currentShiftDate: todayStr,
      currentShift,
      scheduledStartIso: todayWin.scheduledStartIso,
      scheduledEndIso: todayWin.scheduledEndIso,
      shiftStatus: 'off_day',
      shiftStatusLabel: 'Off Day / Leave / Holiday',
      canCheckIn: false,
      canCheckOut: false,
      checkInDisabledReason: nextWin
        ? `Off day. Next shift (${nextWin.shift.name}) starts on ${nextWin.date} at ${formatHHMM12h(nextWin.shift.startTime)}.`
        : 'Today is an off day / holiday / leave.',
      isOnDuty: false,
      isOffDay: true,
      secondsUntilShiftStart: secsToNext,
      countdownToStartFormatted: formatSecondsCompact(secsToNext),
      nextShiftWindow: nextWin,
      secondsUntilNextShift: secsToNext,
      countdownToNextFormatted: formatSecondsCompact(secsToNext),
      effectiveSource: todayEff.source,
      regularMonthlyShift: todayEff.regularMonthlyShift,
      activeTempChange: todayEff.activeTempChange,
      remainingTempDays: todayEff.remainingTempDays,
      timeManagement: {
        mode: 'off_day',
        isActive: true,
        label: 'ACTIVE — Personal Off-Day',
        reason: 'Full personal/productivity time tracking is active.',
        sinceIso,
        elapsedSeconds: elapsedSec,
        elapsedFormatted: formatSecondsHMS(elapsedSec),
      },
    };
  }

  // Case 3C: BEFORE shift start — Check-In MUST be disabled; Time Management ACTIVE + countdown!
  if (nowMs < startMs) {
    const secsToStart = Math.max(0, Math.floor((startMs - nowMs) / 1000));
    const sinceIso = latestCompletedCheckout?.checkOutIso ?? null;
    const elapsedSec = sinceIso
      ? Math.max(0, Math.floor((nowMs - new Date(sinceIso).getTime()) / 1000))
      : 0;

    return {
      nowIso,
      todayDateStr: todayStr,
      activeRecord: todayRecord,
      currentShiftDate: todayStr,
      currentShift,
      scheduledStartIso: todayWin.scheduledStartIso,
      scheduledEndIso: todayWin.scheduledEndIso,
      shiftStatus: 'before_shift',
      shiftStatusLabel: 'Before Shift — Check-In Locked',
      canCheckIn: false,
      canCheckOut: false,
      checkInDisabledReason: `Check-in opens at ${formatHHMM12h(currentShift.startTime)} Asia/Dhaka (${formatSecondsCompact(secsToStart)} remaining).`,
      isOnDuty: false,
      isOffDay: false,
      secondsUntilShiftStart: secsToStart,
      countdownToStartFormatted: formatSecondsCompact(secsToStart),
      nextShiftWindow: {
        date: todayStr,
        shift: currentShift,
        scheduledStartIso: todayWin.scheduledStartIso,
        scheduledEndIso: todayWin.scheduledEndIso,
      },
      secondsUntilNextShift: secsToStart,
      countdownToNextFormatted: formatSecondsCompact(secsToStart),
      effectiveSource: todayEff.source,
      regularMonthlyShift: todayEff.regularMonthlyShift,
      activeTempChange: todayEff.activeTempChange,
      remainingTempDays: todayEff.remainingTempDays,
      timeManagement: {
        mode: sinceIso ? 'post_shift' : 'pre_shift',
        isActive: true,
        label: sinceIso ? 'ACTIVE — Until Next Shift' : 'ACTIVE — Pre-Shift Tracking',
        reason: `Active while waiting for ${currentShift.name} to begin at ${formatHHMM12h(currentShift.startTime)} Asia/Dhaka.`,
        sinceIso,
        elapsedSeconds: elapsedSec,
        elapsedFormatted: formatSecondsHMS(elapsedSec),
      },
    };
  }

  // Case 3D: Inside shift window — Check-In ENABLED!
  if (nowMs >= startMs && nowMs < endMs) {
    const nextWin = findNextShiftWindow(store, addDaysToDateStr(todayStr, 1), endMs - 1, 14, governance);
    const secsToNext = nextWin
      ? Math.max(0, Math.floor((new Date(nextWin.scheduledStartIso).getTime() - nowMs) / 1000))
      : 0;
    const sinceIso = latestCompletedCheckout?.checkOutIso ?? null;
    const elapsedSec = sinceIso
      ? Math.max(0, Math.floor((nowMs - new Date(sinceIso).getTime()) / 1000))
      : 0;

    return {
      nowIso,
      todayDateStr: todayStr,
      activeRecord: todayRecord,
      currentShiftDate: todayStr,
      currentShift,
      scheduledStartIso: todayWin.scheduledStartIso,
      scheduledEndIso: todayWin.scheduledEndIso,
      shiftStatus: 'active_window',
      shiftStatusLabel: 'Shift Active — Ready to Check In',
      canCheckIn: true,
      canCheckOut: false,
      checkInDisabledReason: null,
      isOnDuty: false,
      isOffDay: false,
      secondsUntilShiftStart: 0,
      countdownToStartFormatted: '00:00:00',
      nextShiftWindow: nextWin,
      secondsUntilNextShift: secsToNext,
      countdownToNextFormatted: formatSecondsCompact(secsToNext),
      effectiveSource: todayEff.source,
      regularMonthlyShift: todayEff.regularMonthlyShift,
      activeTempChange: todayEff.activeTempChange,
      remainingTempDays: todayEff.remainingTempDays,
      timeManagement: {
        mode: 'pre_shift',
        isActive: true,
        label: 'ACTIVE — Awaiting Check-In',
        reason: `Check-in is open for ${currentShift.name}. Time Management pauses immediately upon Check-In.`,
        sinceIso,
        elapsedSeconds: elapsedSec,
        elapsedFormatted: formatSecondsHMS(elapsedSec),
      },
    };
  }

  // Case 3E: Shift window already ended without check-in -> show next shift countdown
  const nextWin = findNextShiftWindow(store, addDaysToDateStr(todayStr, 1), nowMs, 14, governance);
  const secsToNext = nextWin
    ? Math.max(0, Math.floor((new Date(nextWin.scheduledStartIso).getTime() - nowMs) / 1000))
    : 0;
  const sinceIso = latestCompletedCheckout?.checkOutIso ?? null;
  const elapsedSec = sinceIso
    ? Math.max(0, Math.floor((nowMs - new Date(sinceIso).getTime()) / 1000))
    : 0;

  return {
    nowIso,
    todayDateStr: todayStr,
    activeRecord: todayRecord,
    currentShiftDate: todayStr,
    currentShift,
    scheduledStartIso: todayWin.scheduledStartIso,
    scheduledEndIso: todayWin.scheduledEndIso,
    shiftStatus: 'missed',
    shiftStatusLabel: 'Shift Ended (No Check-In)',
    canCheckIn: false,
    canCheckOut: false,
    checkInDisabledReason: nextWin
      ? `Shift ended. Next shift (${nextWin.shift.name}) starts on ${nextWin.date} at ${formatHHMM12h(nextWin.shift.startTime)}. Submit Manual Correction if needed.`
      : 'Today’s shift window has ended. Submit Manual Correction if needed.',
    isOnDuty: false,
    isOffDay: false,
    secondsUntilShiftStart: secsToNext,
    countdownToStartFormatted: formatSecondsCompact(secsToNext),
    nextShiftWindow: nextWin,
    secondsUntilNextShift: secsToNext,
    countdownToNextFormatted: formatSecondsCompact(secsToNext),
    effectiveSource: todayEff.source,
    regularMonthlyShift: todayEff.regularMonthlyShift,
    activeTempChange: todayEff.activeTempChange,
    remainingTempDays: todayEff.remainingTempDays,
    timeManagement: {
      mode: 'post_shift',
      isActive: true,
      label: 'ACTIVE — Tracking Until Next Shift',
      reason: 'Active between shifts until the next scheduled shift check-in.',
      sinceIso,
      elapsedSeconds: elapsedSec,
      elapsedFormatted: formatSecondsHMS(elapsedSec),
    },
  };
}
