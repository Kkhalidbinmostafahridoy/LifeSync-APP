import type {
  DailyScheduleBlock,
  LifeSyncStore,
  PersonalTask,
  Shift,
} from '../types/lifesync.ts';
import {
  getDhakaDateStr,
  getDhakaTimeHHMM,
  hhmmToMinutes,
  minutesToHHMM,
} from '../utils/dhakaTime.ts';
import { isDateHolidayOrWeekend, resolveShiftForDate } from './attendanceEngine.ts';
import { getProtectedSleepWindows } from './guardianEngine.ts';
import {
  applyVersionedSchedulePlan,
  checkShiftActivationImpact,
  MIN_PROTECTED_SLEEP_MINUTES,
  resolveDayPlanForContext,
} from './plannerEngine.ts';

export type ShiftDetectionSource =
  | 'special_work_day'
  | 'off_day'
  | 'exact_assignment'
  | 'effective_date_assignment'
  | 'default_fallback';

export interface EffectiveShiftDetection {
  date: string;
  shift: Shift | null;
  isOffDay: boolean;
  detectionSource: ShiftDetectionSource;
  sourceLabel: string;
  effectiveDateUsed: string | null;
}

export interface AutonomousRoutineEvaluation {
  date: string;
  nowHHMM: string;
  shiftDetection: EffectiveShiftDetection;
  activeVersionNumber: number;
  archivedVersionCount: number;
  remainingFreeMinutes: number;
  remainingFocusMinutes: number;
  remainingTasks: PersonalTask[];
  remainingTaskMinutes: number;
  capacityDeficitMinutes: number;
  protectedSleepMinutes: number;
  sleepWindows: Array<{ startTime: string; endTime: string; title: string; isPostNightRecovery: boolean }>;
  restNeededNow: boolean;
  restReason: string;
  needsAutonomousSync: boolean;
  syncReason: string | null;
  hasUnconfirmedShiftConflict: boolean;
  nextRecommendedAction: string;
}

/**
 * Strictly determines the active shift for `date` from effective-date assignments,
 * special work days, and off-day rules. NEVER guesses shift from the clock time.
 */
export function detectEffectiveShiftContext(
  store: LifeSyncStore,
  date: string,
): EffectiveShiftDetection {
  const dayMeta = isDateHolidayOrWeekend(
    date,
    store.holidays,
    store.weekendSettings,
    store.leaveRecords,
    store.specialWorkDays,
  );

  if (dayMeta.isSpecialWorkDay && dayMeta.specialWorkDay) {
    const swShift =
      store.shifts.find((s) => s.id === dayMeta.specialWorkDay!.shiftId) ??
      resolveShiftForDate(
        date,
        store.shifts,
        store.shiftAssignments,
        store.settings.defaultShiftId,
      );
    return {
      date,
      shift: swShift,
      isOffDay: false,
      detectionSource: 'special_work_day',
      sourceLabel: `Special Work Day (${dayMeta.specialWorkDay.reason || swShift.name})`,
      effectiveDateUsed: date,
    };
  }

  if (dayMeta.isHoliday || dayMeta.isWeekend || dayMeta.isLeave) {
    const reason = dayMeta.isLeave
      ? `Approved Leave (${dayMeta.leave?.leaveType.toUpperCase()})`
      : dayMeta.holiday
        ? `Holiday (${dayMeta.holiday.name})`
        : 'Weekend Off Day';
    return {
      date,
      shift: null,
      isOffDay: true,
      detectionSource: 'off_day',
      sourceLabel: reason,
      effectiveDateUsed: null,
    };
  }

  const exactAssign = store.shiftAssignments.find((a) => a.date === date);
  if (exactAssign) {
    const found = store.shifts.find((s) => s.id === exactAssign.shiftId);
    if (found) {
      return {
        date,
        shift: found,
        isOffDay: false,
        detectionSource: 'exact_assignment',
        sourceLabel: `Assigned Shift (${exactAssign.effectiveDate || date})`,
        effectiveDateUsed: exactAssign.effectiveDate ?? date,
      };
    }
  }

  const effectiveMatches = store.shiftAssignments
    .filter((a) => a.effectiveDate && a.effectiveDate <= date)
    .sort((a, b) => (b.effectiveDate ?? '').localeCompare(a.effectiveDate ?? ''));

  if (effectiveMatches.length > 0) {
    const found = store.shifts.find((s) => s.id === effectiveMatches[0].shiftId);
    if (found) {
      return {
        date,
        shift: found,
        isOffDay: false,
        detectionSource: 'effective_date_assignment',
        sourceLabel: `Effective-Date Rule (since ${effectiveMatches[0].effectiveDate})`,
        effectiveDateUsed: effectiveMatches[0].effectiveDate ?? null,
      };
    }
  }

  const fallback =
    store.shifts.find((s) => s.id === store.settings.defaultShiftId) ?? store.shifts[0];
  return {
    date,
    shift: fallback,
    isOffDay: false,
    detectionSource: 'default_fallback',
    sourceLabel: `Default Shift (${fallback.name})`,
    effectiveDateUsed: null,
  };
}

/**
 * Computes real-time autonomous routine telemetry: active shift source, remaining time,
 * remaining tasks, sleep/recovery need, and whether the day needs auto-sync.
 */
export function evaluateAutonomousRoutineState(
  store: LifeSyncStore,
  now: Date = new Date(),
): AutonomousRoutineEvaluation {
  const date = getDhakaDateStr(now);
  const nowHHMM = getDhakaTimeHHMM(now);
  const nowMin = hhmmToMinutes(nowHHMM);
  const shiftDetection = detectEffectiveShiftContext(store, date);

  const dayBlocks = store.dailySchedules.filter((b) => b.date === date);
  const versionsForDate = (store.scheduleVersions ?? []).filter((v) => v.date === date);
  const activeVersion = versionsForDate.find((v) => v.isActive) ?? versionsForDate[0];
  const activeVersionNumber =
    activeVersion?.versionNumber ??
    dayBlocks.find((b) => typeof b.scheduleVersion === 'number')?.scheduleVersion ??
    (dayBlocks.length > 0 ? 1 : 0);

  let remainingFreeMinutes = 0;
  let remainingFocusMinutes = 0;
  for (const b of dayBlocks) {
    if (b.isCompleted) continue;
    if (b.blockType !== 'focus' && b.blockType !== 'personal') continue;
    const bStart = hhmmToMinutes(b.startTime);
    const bEnd = bStart + b.durationMinutes;
    if (bEnd <= nowMin) continue;
    const rem = bEnd - Math.max(nowMin, bStart);
    remainingFreeMinutes += rem;
    if (b.blockType === 'focus') {
      remainingFocusMinutes += rem;
    }
  }

  const remainingTasks = store.tasks.filter(
    (t) => t.date <= date && (t.status === 'pending' || t.status === 'in_progress'),
  );
  const remainingTaskMinutes = remainingTasks.reduce((s, t) => s + t.durationMinutes, 0);
  const capacityDeficitMinutes = Math.max(0, remainingTaskMinutes - remainingFreeMinutes);

  const protectedSleepMinutes = dayBlocks
    .filter((b) => b.blockType === 'sleep')
    .reduce((s, b) => s + b.durationMinutes, 0);

  const sleepWindowsRaw = getProtectedSleepWindows(date, store.dailySchedules);
  const sleepWindows = sleepWindowsRaw.map((w) => ({
    startTime: minutesToHHMM(w.startMin),
    endTime: minutesToHHMM(w.endMin),
    title: w.title,
    isPostNightRecovery: w.isPostNightRecovery,
  }));

  const currentSleepWin = sleepWindowsRaw.find(
    (w) => nowMin >= w.startMin && nowMin < w.endMin,
  );
  const upcomingSleepWin = sleepWindowsRaw.find(
    (w) => w.startMin > nowMin && w.startMin - nowMin <= 30,
  );
  const currentBlock = dayBlocks.find((b) => {
    const s = hhmmToMinutes(b.startTime);
    return nowMin >= s && nowMin < s + b.durationMinutes;
  });
  const hasDayOvertime = store.routineExceptions.some(
    (e) => e.date === date && (e.exceptionType === 'office_overtime' || e.exceptionType === 'illness'),
  );

  let restNeededNow = false;
  let restReason = 'Active waking window — protected sleep & recovery scheduled cleanly.';
  if (currentSleepWin) {
    restNeededNow = true;
    restReason = currentSleepWin.isPostNightRecovery
      ? `Post-Night Recovery & Daytime Sleep active until ${minutesToHHMM(currentSleepWin.endMin)} — tasks and alarms silenced.`
      : `Protected 6h+ Sleep active until ${minutesToHHMM(currentSleepWin.endMin)} — tasks and alarms locked.`;
  } else if (currentBlock?.blockType === 'recovery') {
    restNeededNow = true;
    restReason = `${currentBlock.title} active until ${currentBlock.endTime} — decompress before focused study.`;
  } else if (upcomingSleepWin) {
    restNeededNow = true;
    restReason = `Sleep wind-down in ${upcomingSleepWin.startMin - nowMin}m (${minutesToHHMM(upcomingSleepWin.startMin)}) to protect 6h+ rest.`;
  } else if (hasDayOvertime) {
    restReason = 'Overtime or recovery exception recorded today — sleep minimum (6h+) remains protected.';
  }

  // Check if today's schedule matches effective-date shift assignment
  const todayOfficeOrTemplateShiftId =
    dayBlocks.find((b) => b.activityType === 'office' && !b.sourceShiftDate)?.shiftId ??
    dayBlocks.find((b) => b.shiftId && !b.sourceShiftDate)?.shiftId ??
    null;
  const targetShiftId = shiftDetection.shift?.id ?? null;

  const shiftMismatch =
    dayBlocks.length > 0 &&
    ((targetShiftId !== null &&
      todayOfficeOrTemplateShiftId !== null &&
      todayOfficeOrTemplateShiftId !== targetShiftId) ||
      (targetShiftId === null && todayOfficeOrTemplateShiftId !== null) ||
      (targetShiftId !== null && dayBlocks.every((b) => !b.shiftId && !b.sourceShiftDate) && !shiftDetection.isOffDay));

  const impact = checkShiftActivationImpact({
    date,
    existingSchedules: store.dailySchedules,
    existingTasks: store.tasks,
  });

  const hasUnconfirmedShiftConflict = shiftMismatch && impact.requiresConfirmation;
  let needsAutonomousSync = false;
  let syncReason: string | null = null;

  if (dayBlocks.length === 0) {
    needsAutonomousSync = true;
    syncReason = `No schedule generated yet for ${date}; ready to build ${shiftDetection.shift?.name ?? 'Off-Day'} routine.`;
  } else if (versionsForDate.length === 0) {
    needsAutonomousSync = true;
    syncReason = `Recording initial schedule version v1 for ${date}.`;
  } else if (shiftMismatch && !impact.requiresConfirmation) {
    needsAutonomousSync = true;
    syncReason = `Effective-date shift changed to ${shiftDetection.shift?.name ?? 'Off-Day'} — auto-switching unstarted schedule.`;
  }

  let nextRecommendedAction = 'Routine aligned with effective shift and protected sleep.';
  if (hasUnconfirmedShiftConflict) {
    nextRecommendedAction = `Shift changed to ${shiftDetection.shift?.name ?? 'Off Day'}, but completed blocks exist today — confirm replacement in Shifts or Daily Planner.`;
  } else if (needsAutonomousSync) {
    nextRecommendedAction = syncReason!;
  } else if (capacityDeficitMinutes > 0) {
    nextRecommendedAction = `${remainingTasks.length} pending task(s) exceed remaining free time by ${capacityDeficitMinutes}m — run Smart Reschedule.`;
  } else if (currentBlock) {
    nextRecommendedAction = `Continue "${currentBlock.title}" until ${currentBlock.endTime}.`;
  }

  return {
    date,
    nowHHMM,
    shiftDetection,
    activeVersionNumber,
    archivedVersionCount: versionsForDate.length,
    remainingFreeMinutes,
    remainingFocusMinutes,
    remainingTasks,
    remainingTaskMinutes,
    capacityDeficitMinutes,
    protectedSleepMinutes: Math.max(protectedSleepMinutes, dayBlocks.length === 0 ? MIN_PROTECTED_SLEEP_MINUTES : protectedSleepMinutes),
    sleepWindows,
    restNeededNow,
    restReason,
    needsAutonomousSync,
    syncReason,
    hasUnconfirmedShiftConflict,
    nextRecommendedAction,
  };
}

/**
 * Autonomously builds or updates today's schedule version when missing or cleanly out-of-sync,
 * strictly respecting effective-date assignments, completed blocks, and 6h+ protected sleep.
 */
export function runAutonomousRoutineSync(
  store: LifeSyncStore,
  now: Date = new Date(),
  options?: { forceIfConfirmed?: boolean; triggerReason?: string },
): {
  store: LifeSyncStore;
  synced: boolean;
  evaluation: AutonomousRoutineEvaluation;
  versionNumber: number;
} {
  const evaluation = evaluateAutonomousRoutineState(store, now);
  const allowAuto = store.settings.autoScheduleEnabled !== false;

  if (!allowAuto && !options?.forceIfConfirmed) {
    return {
      store,
      synced: false,
      evaluation,
      versionNumber: evaluation.activeVersionNumber,
    };
  }

  const shouldRun =
    Boolean(options?.forceIfConfirmed) ||
    (evaluation.needsAutonomousSync && !evaluation.hasUnconfirmedShiftConflict);

  if (!shouldRun) {
    return {
      store,
      synced: false,
      evaluation,
      versionNumber: evaluation.activeVersionNumber,
    };
  }

  const plan = resolveDayPlanForContext({
    date: evaluation.date,
    shifts: store.shifts,
    shiftAssignments: store.shiftAssignments,
    templates: store.shiftRoutineTemplates,
    holidays: store.holidays,
    weekendSettings: store.weekendSettings,
    leaveRecords: store.leaveRecords,
    specialWorkDays: store.specialWorkDays,
    settings: store.settings,
    categories: store.taskCategories,
    tasks: store.tasks,
    exceptions: store.routineExceptions,
    existingSchedules: store.dailySchedules,
    preserveCompleted: true,
  });

  const versioned = applyVersionedSchedulePlan({
    dailySchedules: store.dailySchedules,
    scheduleVersions: store.scheduleVersions ?? [],
    date: evaluation.date,
    plan,
    shift: plan.activeShift,
    triggerReason: options?.triggerReason ?? (evaluation.syncReason || 'autonomous_daily_sync'),
  });

  const updatedStore: LifeSyncStore = {
    ...store,
    dailySchedules: versioned.dailySchedules,
    scheduleVersions: versioned.scheduleVersions,
  };

  return {
    store: updatedStore,
    synced: true,
    evaluation: evaluateAutonomousRoutineState(updatedStore, now),
    versionNumber: versioned.versionNumber,
  };
}
