import type {
  ApplicationSettings,
  DailyScheduleBlock,
  GoalMilestone,
  Holiday,
  LeaveRecord,
  PersonalTask,
  RoutineActivity,
  RoutineActivityType,
  RoutineException,
  ScheduleBlockType,
  ScheduleReschedulingHistory,
  ScheduleVersionSnapshot,
  Shift,
  ShiftAssignment,
  ShiftRoutineTemplate,
  SpecialWorkDay,
  TaskCategory,
  UnscheduledOverflowTask,
  WeekendSettings,
} from '../types/lifesync.ts';
import { addDaysToDateStr, hhmmToMinutes, minutesToHHMM } from '../utils/dhakaTime.ts';
import { isDateHolidayOrWeekend, resolveShiftForDate } from './attendanceEngine.ts';
import { createDefaultRoutineTemplates } from './seedData.ts';

export const MIN_PROTECTED_SLEEP_MINUTES = 360; // Strict 6-hour minimum sleep invariant

export interface PlannerGenerationResult {
  blocks: DailyScheduleBlock[];
  warnings: string[];
  availableFocusMinutes: number;
  scheduledFocusMinutes: number;
  availableFreeMinutes: number;
  sleepMinutes: number;
  templateId: string | null;
  unscheduledOverflowTasks: UnscheduledOverflowTask[];
}

export interface ShiftActivationImpact {
  hasExistingSchedule: boolean;
  existingBlockCount: number;
  completedBlockCount: number;
  completedTaskCount: number;
  requiresConfirmation: boolean;
  reason: string;
}

interface InternalIntervalBlock {
  startMin: number; // minutes from 00:00 of `date` (can exceed 1440 for overnight)
  endMin: number;
  date: string;
  endDate: string;
  spansNextDay: boolean;
  sourceShiftDate?: string;
  shiftId: string | null;
  shiftCode: Shift['code'] | null;
  templateId: string | null;
  activityType: RoutineActivityType;
  title: string;
  categoryId: string | null;
  blockType: ScheduleBlockType;
  priority: number;
  isProtected: boolean;
  isLocked: boolean;
  isCompleted: boolean;
  notes?: string;
}

function activityTypeToBlockType(t: RoutineActivityType): ScheduleBlockType {
  switch (t) {
    case 'office':
      return 'office';
    case 'commute_to':
    case 'commute_home':
      return 'commute';
    case 'prep':
      return 'prep';
    case 'sleep':
      return 'sleep';
    case 'meal':
      return 'meal';
    case 'recovery':
      return 'recovery';
    case 'coding':
    case 'ai_mlops':
    case 'gov_prep':
      return 'focus';
    default:
      return 'personal';
  }
}

function buildIntervalBlock(params: {
  date: string;
  startMin: number;
  endMin: number;
  shiftId: string | null;
  shiftCode: Shift['code'] | null;
  templateId: string | null;
  activityType: RoutineActivityType;
  title: string;
  categoryId: string | null;
  blockType?: ScheduleBlockType;
  priority?: number;
  isProtected?: boolean;
  sourceShiftDate?: string;
  notes?: string;
}): InternalIntervalBlock {
  const spansNextDay = params.endMin > 1440 || (params.endMin === 1440 && params.startMin >= 1350);
  const endDate = params.endMin > 1440 ? addDaysToDateStr(params.date, 1) : params.date;
  return {
    startMin: params.startMin,
    endMin: params.endMin,
    date: params.date,
    endDate,
    spansNextDay,
    sourceShiftDate: params.sourceShiftDate,
    shiftId: params.shiftId,
    shiftCode: params.shiftCode,
    templateId: params.templateId,
    activityType: params.activityType,
    title: params.title,
    categoryId: params.categoryId,
    blockType: params.blockType ?? activityTypeToBlockType(params.activityType),
    priority: params.priority ?? 2,
    isProtected: Boolean(params.isProtected),
    isLocked: Boolean(params.isProtected),
    isCompleted: false,
    notes: params.notes,
  };
}

function finalizeBlocks(intervals: InternalIntervalBlock[]): DailyScheduleBlock[] {
  const sorted = [...intervals].sort((a, b) => a.startMin - b.startMin);
  return sorted.map((b, idx) => ({
    id: `blk_${b.date}_${minutesToHHMM(b.startMin).replace(':', '')}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
    date: b.date,
    endDate: b.endDate,
    spansNextDay: b.spansNextDay,
    sourceShiftDate: b.sourceShiftDate,
    shiftId: b.shiftId,
    shiftCode: b.shiftCode,
    templateId: b.templateId,
    activityType: b.activityType,
    title: b.title,
    categoryId: b.categoryId,
    blockType: b.blockType,
    startTime: minutesToHHMM(b.startMin),
    endTime: minutesToHHMM(b.endMin),
    durationMinutes: Math.max(1, b.endMin - b.startMin),
    priority: b.priority,
    isProtected: b.isProtected,
    isLocked: b.isLocked,
    isCompleted: b.isCompleted,
    status: b.isCompleted ? 'completed' : 'scheduled',
    actualMinutes: b.isCompleted ? Math.max(1, b.endMin - b.startMin) : 0,
    rescheduledFrom: null,
    notes: b.notes,
  }));
}

function findTemplateForShift(
  shift: Shift,
  templates?: ShiftRoutineTemplate[],
): ShiftRoutineTemplate {
  const list = templates && templates.length > 0 ? templates : createDefaultRoutineTemplates();
  return (
    list.find((t) => t.shiftId === shift.id && t.isActive) ??
    list.find((t) => t.shiftCode === shift.code && t.isActive) ??
    list.find((t) => t.shiftCode === shift.code) ??
    createDefaultRoutineTemplates()[0]
  );
}

function computeFreeGaps(
  occupied: Array<{ startMin: number; endMin: number }>,
  windowStart: number,
  windowEnd: number,
): Array<{ startMin: number; endMin: number }> {
  if (windowEnd <= windowStart) return [];
  const clipped = occupied
    .map((o) => ({
      startMin: Math.max(windowStart, o.startMin),
      endMin: Math.min(windowEnd, o.endMin),
    }))
    .filter((o) => o.endMin > o.startMin)
    .sort((a, b) => a.startMin - b.startMin);

  const merged: Array<{ startMin: number; endMin: number }> = [];
  for (const seg of clipped) {
    if (merged.length === 0 || seg.startMin > merged[merged.length - 1].endMin) {
      merged.push({ ...seg });
    } else {
      merged[merged.length - 1].endMin = Math.max(merged[merged.length - 1].endMin, seg.endMin);
    }
  }

  const gaps: Array<{ startMin: number; endMin: number }> = [];
  let cursor = windowStart;
  for (const seg of merged) {
    if (seg.startMin > cursor) {
      gaps.push({ startMin: cursor, endMin: seg.startMin });
    }
    cursor = Math.max(cursor, seg.endMin);
  }
  if (cursor < windowEnd) {
    gaps.push({ startMin: cursor, endMin: windowEnd });
  }
  return gaps;
}

/**
 * Packs optional / goal activities by priority into open gaps without exceeding bounds or creating overlaps.
 */
function packActivitiesIntoGaps(params: {
  date: string;
  shift: Shift | null;
  templateId: string | null;
  activities: RoutineActivity[];
  gaps: Array<{ startMin: number; endMin: number }>;
  minSliceMinutes?: number;
}): { placed: InternalIntervalBlock[]; trimmed: Array<{ title: string; droppedMinutes: number }> } {
  const minSlice = params.minSliceMinutes ?? 20;
  // Sort by priority (lower number = higher priority), then sortOrder
  const ordered = [...params.activities]
    .filter((a) => a.isEnabled && a.durationMinutes > 0)
    .sort((a, b) => a.priority - b.priority || a.sortOrder - b.sortOrder);

  const mutableGaps = params.gaps.map((g) => ({ ...g }));
  const placed: InternalIntervalBlock[] = [];
  const trimmed: Array<{ title: string; droppedMinutes: number }> = [];

  for (const act of ordered) {
    let remaining = act.durationMinutes;
    for (const gap of mutableGaps) {
      const avail = gap.endMin - gap.startMin;
      if (avail < minSlice || remaining <= 0) continue;
      const take = Math.min(avail, remaining);
      placed.push(
        buildIntervalBlock({
          date: params.date,
          startMin: gap.startMin,
          endMin: gap.startMin + take,
          shiftId: params.shift?.id ?? null,
          shiftCode: params.shift?.code ?? null,
          templateId: params.templateId,
          activityType: act.activityType,
          title: act.title,
          categoryId: act.categoryId,
          priority: act.priority,
          isProtected: act.isProtected,
          notes: take < act.durationMinutes ? `${act.notes ? `${act.notes} · ` : ''}Trimmed from ${act.durationMinutes}m` : act.notes,
        }),
      );
      gap.startMin += take;
      remaining -= take;
    }
    if (remaining > 0) {
      trimmed.push({ title: act.title, droppedMinutes: remaining });
    }
  }

  return { placed, trimmed };
}

/**
 * Resolves shift transition impact for a target date when user switches shift.
 */
export function checkShiftActivationImpact(params: {
  date: string;
  existingSchedules: DailyScheduleBlock[];
  existingTasks: PersonalTask[];
}): ShiftActivationImpact {
  const dayBlocks = params.existingSchedules.filter((b) => b.date === params.date);
  const completedBlockCount = dayBlocks.filter((b) => b.isCompleted).length;
  const completedTaskCount = params.existingTasks.filter(
    (t) => t.date === params.date && t.status === 'completed',
  ).length;
  const hasExistingSchedule = dayBlocks.length > 0;
  const requiresConfirmation = completedBlockCount > 0 || completedTaskCount > 0;

  return {
    hasExistingSchedule,
    existingBlockCount: dayBlocks.length,
    completedBlockCount,
    completedTaskCount,
    requiresConfirmation,
    reason: requiresConfirmation
      ? `Today (${params.date}) already has ${completedBlockCount} completed schedule block(s) and ${completedTaskCount} completed task(s). Confirm before regenerating remaining blocks.`
      : hasExistingSchedule
        ? `Today's schedule has ${dayBlocks.length} unstarted blocks that can be cleanly updated.`
        : 'No active blocks yet for this date.',
  };
}

/**
 * Generates a dynamic, overlap-free, sleep-protected schedule for a single date from its active shift template.
 */
export function generateShiftBasedDailyPlan(params: {
  date: string;
  shift: Shift | null; // null when holiday/weekend/leave
  previousDayShift?: Shift | null;
  templates?: ShiftRoutineTemplate[];
  isHolidayOrWeekend: boolean;
  holidayName?: string;
  settings: ApplicationSettings;
  categories: TaskCategory[];
  existingTasks: PersonalTask[];
  goals?: GoalMilestone[];
  exceptions?: RoutineException[];
  existingDayBlocks?: DailyScheduleBlock[];
  preserveCompleted?: boolean;
}): PlannerGenerationResult {
  const { date, shift, previousDayShift, isHolidayOrWeekend, settings, categories } = params;
  const warnings: string[] = [];

  const catId = (kind: TaskCategory['kind']) =>
    categories.find((c) => c.kind === kind)?.id ?? null;

  const dayExceptions = (params.exceptions ?? []).filter((e) => e.date === date);
  const prevDate = addDaysToDateStr(date, -1);
  const prevDayOvertime = (params.exceptions ?? [])
    .filter((e) => e.date === prevDate && e.exceptionType === 'office_overtime')
    .reduce((s, e) => s + e.extraMinutes, 0);

  const extraCommute = dayExceptions
    .filter((e) => e.exceptionType === 'extra_commute')
    .reduce((s, e) => s + e.extraMinutes, 0);
  const extraOvertime = dayExceptions
    .filter((e) => e.exceptionType === 'office_overtime')
    .reduce((s, e) => s + e.extraMinutes, 0);
  const emergencyMinutes = dayExceptions
    .filter((e) => e.exceptionType === 'personal_emergency')
    .reduce((s, e) => s + e.extraMinutes, 0);
  const hasIllness = dayExceptions.some((e) => e.exceptionType === 'illness');

  const template = shift ? findTemplateForShift(shift, params.templates) : null;
  const minSleepRequired = Math.max(
    MIN_PROTECTED_SLEEP_MINUTES,
    template?.minSleepMinutes ?? MIN_PROTECTED_SLEEP_MINUTES,
    settings.sleepTargetMinutes >= MIN_PROTECTED_SLEEP_MINUTES
      ? settings.sleepTargetMinutes
      : MIN_PROTECTED_SLEEP_MINUTES,
  );
  const preferredSleep = Math.max(
    minSleepRequired,
    template?.preferredSleepMinutes ?? minSleepRequired,
  );

  const baseCommuteTo = template?.commuteToOfficeMinutes ?? settings.commuteMinutes ?? 60;
  const baseCommuteHome = template?.commuteHomeMinutes ?? settings.commuteMinutes ?? 60;
  const effectiveCommuteHome = baseCommuteHome + extraCommute;

  const intervals: InternalIntervalBlock[] = [];

  // Preserve completed blocks if requested
  if (params.preserveCompleted && params.existingDayBlocks && params.existingDayBlocks.length > 0) {
    for (const blk of params.existingDayBlocks) {
      if (blk.isCompleted && blk.date === date) {
        const sMin = hhmmToMinutes(blk.startTime);
        intervals.push({
          startMin: sMin,
          endMin: sMin + blk.durationMinutes,
          date: blk.date,
          endDate: blk.endDate ?? blk.date,
          spansNextDay: Boolean(blk.spansNextDay),
          sourceShiftDate: blk.sourceShiftDate,
          shiftId: blk.shiftId,
          shiftCode: blk.shiftCode ?? null,
          templateId: blk.templateId ?? null,
          activityType: blk.activityType ?? 'personal',
          title: blk.title,
          categoryId: blk.categoryId,
          blockType: blk.blockType,
          priority: blk.priority ?? 1,
          isProtected: true,
          isLocked: true,
          isCompleted: true,
          notes: blk.notes ? `${blk.notes} · Preserved` : 'Completed block preserved',
        });
      }
    }
  }

  const overlapsProtectedOrCompleted = (startMin: number, endMin: number) =>
    intervals.some(
      (ex) => (ex.isCompleted || ex.isProtected) && ex.startMin < endMin && startMin < ex.endMin,
    );

  const addProtectedIfClear = (blk: InternalIntervalBlock) => {
    if (!overlapsProtectedOrCompleted(blk.startMin, blk.endMin)) {
      intervals.push(blk);
    }
  };

  // --- Special Night Shift Carryover from Previous Calendar Day (D-1 22:30 -> D 08:00) ---
  const hasPrevOvernightCarryover = Boolean(previousDayShift?.isOvernight);
  let morningBlockedUntil = 0;

  if (hasPrevOvernightCarryover && previousDayShift) {
    const carryoverEndMin = hhmmToMinutes(previousDayShift.endTime) + prevDayOvertime; // e.g., 480 (08:00) + OT
    const prevNightTpl = findTemplateForShift(previousDayShift, params.templates);
    const postNightCommute = (prevNightTpl.commuteHomeMinutes ?? settings.commuteMinutes ?? 60) + extraCommute;
    const postNightRecovery = prevNightTpl.postNightRecoveryMinutes || settings.nightRecoveryMinutes || 45;

    addProtectedIfClear(
      buildIntervalBlock({
        date,
        startMin: 0,
        endMin: carryoverEndMin,
        shiftId: previousDayShift.id,
        shiftCode: previousDayShift.code,
        templateId: prevNightTpl.id,
        activityType: 'office',
        title: `Office: ${previousDayShift.name} (Overnight Cont. from ${prevDate})`,
        categoryId: null,
        priority: 1,
        isProtected: true,
        sourceShiftDate: prevDate,
        notes: `Second calendar half of ${prevDate} overnight shift ending ${minutesToHHMM(carryoverEndMin)}`,
      }),
    );

    const comEnd = carryoverEndMin + postNightCommute;
    addProtectedIfClear(
      buildIntervalBlock({
        date,
        startMin: carryoverEndMin,
        endMin: comEnd,
        shiftId: previousDayShift.id,
        shiftCode: previousDayShift.code,
        templateId: prevNightTpl.id,
        activityType: 'commute_home',
        title: 'Morning Commute Home (Post-Night Shift)',
        categoryId: null,
        priority: 1,
        isProtected: true,
        sourceShiftDate: prevDate,
        notes: `${postNightCommute}m transit home after overnight duty`,
      }),
    );

    const recEnd = comEnd + postNightRecovery;
    addProtectedIfClear(
      buildIntervalBlock({
        date,
        startMin: comEnd,
        endMin: recEnd,
        shiftId: previousDayShift.id,
        shiftCode: previousDayShift.code,
        templateId: prevNightTpl.id,
        activityType: 'recovery',
        title: 'Post-Night Shift Recovery & Light Meal',
        categoryId: catId('rest'),
        priority: 1,
        isProtected: true,
        sourceShiftDate: prevDate,
        notes: 'Decompression buffer before daytime sleep — no morning tasks scheduled',
      }),
    );

    const sleepDuration = prevNightTpl.preferredSleepMinutes >= minSleepRequired
      ? prevNightTpl.preferredSleepMinutes
      : minSleepRequired;
    const daySleepEnd = recEnd + sleepDuration;
    addProtectedIfClear(
      buildIntervalBlock({
        date,
        startMin: recEnd,
        endMin: daySleepEnd,
        shiftId: previousDayShift.id,
        shiftCode: previousDayShift.code,
        templateId: prevNightTpl.id,
        activityType: 'sleep',
        title: 'Protected Daytime Sleep (6h+)',
        categoryId: catId('sleep'),
        priority: 1,
        isProtected: true,
        sourceShiftDate: prevDate,
        notes: `Protected ${Math.round(sleepDuration / 60 * 10) / 10}h daytime recovery sleep after night shift`,
      }),
    );

    morningBlockedUntil = daySleepEnd;
  }

  if (hasIllness) {
    warnings.push(
      'Illness / Recovery Exception active: Heavy study & coding blocks cleared to protect recovery and 6h+ sleep.',
    );
    if (!hasPrevOvernightCarryover) {
      addProtectedIfClear(
        buildIntervalBlock({
          date,
          startMin: 0,
          endMin: preferredSleep,
          shiftId: null,
          shiftCode: null,
          templateId: null,
          activityType: 'sleep',
          title: 'Protected Recovery Sleep (6h+)',
          categoryId: catId('sleep'),
          priority: 1,
          isProtected: true,
        }),
      );
      morningBlockedUntil = preferredSleep;
    }
    const gaps = computeFreeGaps(intervals, morningBlockedUntil, 1440);
    for (const g of gaps) {
      intervals.push(
        buildIntervalBlock({
          date,
          startMin: g.startMin,
          endMin: g.endMin,
          shiftId: null,
          shiftCode: null,
          templateId: null,
          activityType: 'recovery',
          title: 'Rest, Hydration & Health Recovery',
          categoryId: catId('health'),
          priority: 1,
          isProtected: false,
          notes: 'Illness recovery window',
        }),
      );
    }
  } else if (isHolidayOrWeekend || !shift || !template) {
    // Holiday / Weekend / Leave routine (respecting any post-night carryover sleep from D-1!)
    if (!hasPrevOvernightCarryover) {
      addProtectedIfClear(
        buildIntervalBlock({
          date,
          startMin: 0,
          endMin: preferredSleep,
          shiftId: null,
          shiftCode: null,
          templateId: null,
          activityType: 'sleep',
          title: 'Protected Sleep Target (6h+)',
          categoryId: catId('sleep'),
          priority: 1,
          isProtected: true,
        }),
      );
      morningBlockedUntil = preferredSleep;
    }

    const personalDayActivities: RoutineActivity[] = [
      { id: 'hol_ex', templateId: 'hol', title: 'Exercise & Physical Activity', activityType: 'exercise', categoryId: catId('health'), durationMinutes: 50, priority: 2, placement: 'before_office', sortOrder: 1, isProtected: false, isEnabled: true },
      { id: 'hol_bk', templateId: 'hol', title: 'Breakfast & Planning', activityType: 'meal', categoryId: catId('rest'), durationMinutes: 40, priority: 1, placement: 'before_office', sortOrder: 2, isProtected: true, isEnabled: true },
      { id: 'hol_cd', templateId: 'hol', title: 'Coding & Programming Practice', activityType: 'coding', categoryId: catId('coding'), durationMinutes: 150, priority: 2, placement: 'before_office', sortOrder: 3, isProtected: false, isEnabled: true },
      { id: 'hol_ai', templateId: 'hol', title: 'AI Engineering & MLOps Learning', activityType: 'ai_mlops', categoryId: catId('ai_mlops'), durationMinutes: 90, priority: 2, placement: 'before_office', sortOrder: 4, isProtected: false, isEnabled: true },
      { id: 'hol_ln', templateId: 'hol', title: 'Lunch & Midday Rest', activityType: 'meal', categoryId: catId('rest'), durationMinutes: 75, priority: 1, placement: 'before_office', sortOrder: 5, isProtected: true, isEnabled: true },
      { id: 'hol_gv', templateId: 'hol', title: 'Government Job Preparation', activityType: 'gov_prep', categoryId: catId('gov_prep'), durationMinutes: 120, priority: 2, placement: 'before_office', sortOrder: 6, isProtected: false, isEnabled: true },
      { id: 'hol_fm', templateId: 'hol', title: 'Family & Relaxation', activityType: 'family', categoryId: catId('family'), durationMinutes: 150, priority: 3, placement: 'before_office', sortOrder: 7, isProtected: false, isEnabled: true },
      { id: 'hol_dn', templateId: 'hol', title: 'Dinner & Wind-Down', activityType: 'meal', categoryId: catId('rest'), durationMinutes: 60, priority: 1, placement: 'before_office', sortOrder: 8, isProtected: true, isEnabled: true },
    ];

    const gaps = computeFreeGaps(intervals, morningBlockedUntil, 1440 - 30);
    const packed = packActivitiesIntoGaps({
      date,
      shift: null,
      templateId: null,
      activities: personalDayActivities,
      gaps,
    });
    intervals.push(...packed.placed);
  } else if (shift.isOvernight || shift.code === 'NIGHT') {
    // --- NIGHT SHIFT (22:30 D -> 08:00 D+1) ---
    const shiftStartMin = hhmmToMinutes(shift.startTime); // 1350 (22:30)
    const shiftEndNextDayMin = 1440 + hhmmToMinutes(shift.endTime) + extraOvertime; // 1920 (08:00+1)

    const prepAct = template.activities.find((a) => a.activityType === 'prep' && a.isEnabled);
    const prepDur = prepAct?.durationMinutes ?? settings.prepMinutes ?? 35;

    const comToStart = shiftStartMin - baseCommuteTo; // e.g., 21:30
    const prepStart = comToStart - prepDur; // e.g., 20:55

    // If yesterday was NOT overnight (first transition INTO Night Shift), anchor morning overnight sleep (00:00 -> 06:15)
    // and reserve a pre-night power rest window before dinner/prep so night duty starts rested!
    if (!hasPrevOvernightCarryover) {
      const sleepAct = template.activities.find((a) => a.activityType === 'sleep' && a.isEnabled);
      const firstNightSleep = Math.max(minSleepRequired, sleepAct?.durationMinutes ?? preferredSleep);
      addProtectedIfClear(
        buildIntervalBlock({
          date,
          startMin: 0,
          endMin: firstNightSleep,
          shiftId: shift.id,
          shiftCode: shift.code,
          templateId: template.id,
          activityType: 'sleep',
          title: 'Pre-Night Shift Sleep (6h+ Protected)',
          categoryId: catId('sleep'),
          priority: 1,
          isProtected: true,
          notes: 'Transition night sleep before starting 10:30 PM Night Shift',
        }),
      );
      morningBlockedUntil = firstNightSleep;
    }

    // Reserve emergency block right after daytime wake if emergency exception occurred
    if (emergencyMinutes > 0 && morningBlockedUntil + emergencyMinutes < prepStart) {
      addProtectedIfClear(
        buildIntervalBlock({
          date,
          startMin: morningBlockedUntil,
          endMin: morningBlockedUntil + emergencyMinutes,
          shiftId: shift.id,
          shiftCode: shift.code,
          templateId: template.id,
          activityType: 'personal',
          title: 'Personal Emergency Buffer',
          categoryId: catId('rest'),
          priority: 1,
          isProtected: true,
          notes: `Reserved ${emergencyMinutes}m exception buffer`,
        }),
      );
    }

    // Protected Office Preparation, Night Commute to Office, and Overnight Office Working Hours (D 22:30 -> D+1 08:00)
    addProtectedIfClear(
      buildIntervalBlock({
        date,
        startMin: prepStart,
        endMin: comToStart,
        shiftId: shift.id,
        shiftCode: shift.code,
        templateId: template.id,
        activityType: 'prep',
        title: prepAct?.title ?? 'Office Preparation & Dinner Pack',
        categoryId: prepAct?.categoryId ?? catId('rest'),
        priority: 1,
        isProtected: true,
      }),
    );

    addProtectedIfClear(
      buildIntervalBlock({
        date,
        startMin: comToStart,
        endMin: shiftStartMin,
        shiftId: shift.id,
        shiftCode: shift.code,
        templateId: template.id,
        activityType: 'commute_to',
        title: 'Night Commute to Office',
        categoryId: null,
        priority: 1,
        isProtected: true,
        notes: `${baseCommuteTo}m transit to Night Shift`,
      }),
    );

    addProtectedIfClear(
      buildIntervalBlock({
        date,
        startMin: shiftStartMin,
        endMin: shiftEndNextDayMin,
        shiftId: shift.id,
        shiftCode: shift.code,
        templateId: template.id,
        activityType: 'office',
        title: `Office: ${shift.name} (Overnight${extraOvertime ? ` +${extraOvertime}m OT` : ''})`,
        categoryId: null,
        priority: 1,
        isProtected: true,
        sourceShiftDate: date,
        notes: `Spans ${date} ${shift.startTime} to ${addDaysToDateStr(date, 1)} ${minutesToHHMM(shiftEndNextDayMin)} (${shift.breakMinutes}m break)`,
      }),
    );

    // Pack template's daytime/evening activities (Exercise, Meal, Coding, Gov Prep, AI/MLOps, Family) strictly into open gaps AFTER protected daytime sleep and BEFORE prepStart!
    const packable = template.activities.filter(
      (a) =>
        a.isEnabled &&
        !['office', 'commute_to', 'commute_home', 'sleep', 'prep', 'recovery'].includes(a.activityType),
    );
    const openGaps = computeFreeGaps(intervals, morningBlockedUntil, prepStart);
    const packed = packActivitiesIntoGaps({
      date,
      shift,
      templateId: template.id,
      activities: packable,
      gaps: openGaps,
    });
    intervals.push(...packed.placed);

    if (packed.trimmed.length > 0) {
      warnings.push(
        `Protected daytime sleep (${Math.round(minSleepRequired / 60)}h+) and post-shift recovery; trimmed ${packed.trimmed.map((t) => `${t.title} (-${t.droppedMinutes}m)`).join(', ')}.`,
      );
    }
  } else if (shift.code === 'MORNING') {
    // --- MORNING SHIFT (08:15 – 17:15) ---
    const shiftStartMin = hhmmToMinutes(shift.startTime); // 495 (08:15)
    const shiftEndMin = hhmmToMinutes(shift.endTime) + extraOvertime; // 1035 (17:15) + OT

    const prepAct = template.activities.find((a) => a.activityType === 'prep' && a.isEnabled);
    const prepDur = prepAct?.durationMinutes ?? settings.prepMinutes ?? 45;
    const recoveryAct = template.activities.find((a) => a.activityType === 'recovery' && a.isEnabled);
    const recoveryDur = recoveryAct?.durationMinutes ?? 45;
    const dinnerAct = template.activities.find((a) => a.activityType === 'meal' && a.isEnabled);
    const dinnerDur = dinnerAct?.durationMinutes ?? 30;
    const sleepAct = template.activities.find((a) => a.activityType === 'sleep' && a.isEnabled);
    const targetSleep = Math.max(minSleepRequired, sleepAct?.durationMinutes ?? preferredSleep);

    const comToStart = shiftStartMin - baseCommuteTo; // 07:15
    const prepStart = comToStart - prepDur; // 06:30
    const comHomeEnd = shiftEndMin + effectiveCommuteHome; // 18:15 + OT + extraCommute
    const recoveryEnd = comHomeEnd + recoveryDur;
    const dinnerEnd = recoveryEnd + dinnerDur;

    // Protect sleep before next day's wake time (default wake 06:00 next day = 1800, or if pre-office exercise disabled, prepStart)
    const morningExAct = template.activities.find(
      (a) => a.activityType === 'exercise' && a.placement === 'before_office' && a.isEnabled,
    );
    const targetWakeNextDay = 1440 + prepStart - (morningExAct?.durationMinutes ?? 0);
    // Strict minimum 6h sleep protection: sleep MUST be >= minSleepRequired (360m)!
    const latestSleepStart = targetWakeNextDay - minSleepRequired;
    const desiredSleepStart = Math.max(dinnerEnd, targetWakeNextDay - targetSleep);
    const actualSleepStart = Math.min(desiredSleepStart, latestSleepStart);
    const eveningWindowEnd = Math.max(dinnerEnd, actualSleepStart);
    const actualSleepDuration = Math.max(minSleepRequired, targetWakeNextDay - eveningWindowEnd);

    if (hasPrevOvernightCarryover && morningBlockedUntil > comToStart) {
      warnings.push(
        `Night-to-Morning Transition Conflict: Overnight duty, recovery & 6h protected daytime sleep run until ${minutesToHHMM(morningBlockedUntil)}, overriding overlapping morning commute/shift window.`,
      );
    }

    const effectiveMorningStart = hasPrevOvernightCarryover
      ? Math.max(shiftStartMin, morningBlockedUntil)
      : shiftStartMin;

    // Morning prep + commute_to (only if clear of post-night carryover sleep)
    if (!hasPrevOvernightCarryover || morningBlockedUntil <= prepStart) {
      addProtectedIfClear(
        buildIntervalBlock({
          date,
          startMin: prepStart,
          endMin: comToStart,
          shiftId: shift.id,
          shiftCode: shift.code,
          templateId: template.id,
          activityType: 'prep',
          title: prepAct?.title ?? 'Breakfast & Office Preparation',
          categoryId: prepAct?.categoryId ?? catId('rest'),
          priority: 1,
          isProtected: true,
        }),
      );

      addProtectedIfClear(
        buildIntervalBlock({
          date,
          startMin: comToStart,
          endMin: shiftStartMin,
          shiftId: shift.id,
          shiftCode: shift.code,
          templateId: template.id,
          activityType: 'commute_to',
          title: 'Commute to Office',
          categoryId: null,
          priority: 1,
          isProtected: true,
          notes: `${baseCommuteTo}m morning commute`,
        }),
      );
    }

    if (shiftEndMin > effectiveMorningStart) {
      addProtectedIfClear(
        buildIntervalBlock({
          date,
          startMin: effectiveMorningStart,
          endMin: shiftEndMin,
          shiftId: shift.id,
          shiftCode: shift.code,
          templateId: template.id,
          activityType: 'office',
          title: `Office: ${shift.name}${extraOvertime ? ` (+${extraOvertime}m OT)` : ''}`,
          categoryId: null,
          priority: 1,
          isProtected: true,
          notes:
            effectiveMorningStart > shiftStartMin
              ? `Adjusted post-night transition start (${minutesToHHMM(effectiveMorningStart)}–${minutesToHHMM(shiftEndMin)})`
              : `Includes ${shift.breakMinutes}m break`,
        }),
      );
    }

    addProtectedIfClear(
      buildIntervalBlock({
        date,
        startMin: shiftEndMin,
        endMin: comHomeEnd,
        shiftId: shift.id,
        shiftCode: shift.code,
        templateId: template.id,
        activityType: 'commute_home',
        title: 'Commute Home',
        categoryId: null,
        priority: 1,
        isProtected: true,
        notes: `${effectiveCommuteHome}m commute home`,
      }),
    );

    // If heavy overtime pushes home arrival very late, protect sleep immediately after a short 30m meal
    const postHomeRecoveryEnd =
      dinnerEnd > latestSleepStart ? Math.min(dinnerEnd, comHomeEnd + 30) : recoveryEnd;
    addProtectedIfClear(
      buildIntervalBlock({
        date,
        startMin: comHomeEnd,
        endMin: postHomeRecoveryEnd,
        shiftId: shift.id,
        shiftCode: shift.code,
        templateId: template.id,
        activityType: 'recovery',
        title: dinnerEnd > latestSleepStart ? 'Quick Dinner & Sleep Wind-Down' : (recoveryAct?.title ?? 'Post-Office Recovery & Refresh'),
        categoryId: catId('rest'),
        priority: 1,
        isProtected: true,
      }),
    );

    let freeAfterHomeStart = postHomeRecoveryEnd;
    if (dinnerEnd <= latestSleepStart && dinnerAct) {
      addProtectedIfClear(
        buildIntervalBlock({
          date,
          startMin: postHomeRecoveryEnd,
          endMin: dinnerEnd,
          shiftId: shift.id,
          shiftCode: shift.code,
          templateId: template.id,
          activityType: 'meal',
          title: dinnerAct.title,
          categoryId: dinnerAct.categoryId,
          priority: 1,
          isProtected: true,
        }),
      );
      freeAfterHomeStart = dinnerEnd;
    }

    if (emergencyMinutes > 0) {
      const emEnd = Math.min(eveningWindowEnd, freeAfterHomeStart + emergencyMinutes);
      if (emEnd > freeAfterHomeStart) {
        addProtectedIfClear(
          buildIntervalBlock({
            date,
            startMin: freeAfterHomeStart,
            endMin: emEnd,
            shiftId: shift.id,
            shiftCode: shift.code,
            templateId: template.id,
            activityType: 'personal',
            title: 'Personal Emergency Buffer',
            categoryId: catId('rest'),
            priority: 1,
            isProtected: true,
          }),
        );
        freeAfterHomeStart = emEnd;
      }
    }

    // Protected Sleep Block (>= 360m guaranteed!)
    const sleepStartFinal = Math.max(freeAfterHomeStart, eveningWindowEnd);
    const sleepEndFinal = sleepStartFinal + actualSleepDuration;
    addProtectedIfClear(
      buildIntervalBlock({
        date,
        startMin: sleepStartFinal,
        endMin: sleepEndFinal,
        shiftId: shift.id,
        shiftCode: shift.code,
        templateId: template.id,
        activityType: 'sleep',
        title: 'Sleep and Recovery (6h+ Protected)',
        categoryId: catId('sleep'),
        priority: 1,
        isProtected: true,
        notes: `Protected ${Math.round((actualSleepDuration / 60) * 10) / 10}h sleep`,
      }),
    );

    // Morning pre-office optional activity (e.g. Exercise 06:00-06:30)
    if (!hasPrevOvernightCarryover && morningExAct && prepStart >= morningExAct.durationMinutes) {
      const exStart = prepStart - morningExAct.durationMinutes;
      addProtectedIfClear(
        buildIntervalBlock({
          date,
          startMin: exStart,
          endMin: prepStart,
          shiftId: shift.id,
          shiftCode: shift.code,
          templateId: template.id,
          activityType: morningExAct.activityType,
          title: morningExAct.title,
          categoryId: morningExAct.categoryId,
          priority: morningExAct.priority,
          isProtected: false,
        }),
      );
    }

    // Pack after-office study, coding, AI/MLOps, family into [freeAfterHomeStart, sleepStartFinal]
    const eveningPackable = template.activities.filter(
      (a) =>
        a.isEnabled &&
        a.placement === 'after_office' &&
        !['commute_home', 'recovery', 'meal', 'sleep', 'office', 'commute_to', 'prep'].includes(
          a.activityType,
        ),
    );
    const eveningGaps = computeFreeGaps(intervals, freeAfterHomeStart, sleepStartFinal);
    const packed = packActivitiesIntoGaps({
      date,
      shift,
      templateId: template.id,
      activities: eveningPackable,
      gaps: eveningGaps,
    });
    intervals.push(...packed.placed);

    if (packed.trimmed.length > 0) {
      warnings.push(
        `Protected 6h minimum sleep starting ${minutesToHHMM(sleepStartFinal)}; trimmed or dropped ${packed.trimmed.map((t) => `${t.title} (-${t.droppedMinutes}m)`).join(', ')}.`,
      );
    }
  } else {
    // --- EVENING SHIFT (14:00 – 22:30) ---
    const shiftStartMin = hhmmToMinutes(shift.startTime); // 840 (14:00)
    const shiftEndMin = hhmmToMinutes(shift.endTime) + extraOvertime; // 1350 (22:30) + OT

    const prepAct = template.activities.find((a) => a.activityType === 'prep' && a.isEnabled);
    const prepDur = prepAct?.durationMinutes ?? settings.prepMinutes ?? 45;
    const recoveryAct = template.activities.find((a) => a.activityType === 'recovery' && a.isEnabled);
    const recoveryDur = recoveryAct?.durationMinutes ?? 45;
    const sleepAct = template.activities.find((a) => a.activityType === 'sleep' && a.isEnabled);
    const targetSleep = Math.max(minSleepRequired, sleepAct?.durationMinutes ?? preferredSleep);

    const comToStart = shiftStartMin - baseCommuteTo; // 13:00
    const prepStart = comToStart - prepDur; // 12:15
    const comHomeEnd = shiftEndMin + effectiveCommuteHome; // 23:30 + OT + extraCommute
    const postRecoveryEnd = comHomeEnd + recoveryDur; // 00:15+1 + OT

    // Anchor morning sleep block if not coming off a night shift carryover
    let morningWakeMin = morningBlockedUntil;
    if (!hasPrevOvernightCarryover) {
      // Yesterday's post-evening recovery would have ended around 00:15 (15m into today + prevDayOvertime)
      const prevSleepStart = Math.min(180, 15 + prevDayOvertime);
      const safeSleepEnd = Math.min(prepStart - 60, prevSleepStart + targetSleep);
      const actualMorningSleep = Math.max(minSleepRequired, safeSleepEnd - prevSleepStart);
      addProtectedIfClear(
        buildIntervalBlock({
          date,
          startMin: prevSleepStart,
          endMin: prevSleepStart + actualMorningSleep,
          shiftId: shift.id,
          shiftCode: shift.code,
          templateId: template.id,
          activityType: 'sleep',
          title: 'Sleep and Recovery (6h+ Protected)',
          categoryId: catId('sleep'),
          priority: 1,
          isProtected: true,
          notes: `Protected ${Math.round((actualMorningSleep / 60) * 10) / 10}h sleep before morning focus`,
        }),
      );
      morningWakeMin = prevSleepStart + actualMorningSleep;
    }

    if (emergencyMinutes > 0 && morningWakeMin + emergencyMinutes < prepStart) {
      addProtectedIfClear(
        buildIntervalBlock({
          date,
          startMin: morningWakeMin,
          endMin: morningWakeMin + emergencyMinutes,
          shiftId: shift.id,
          shiftCode: shift.code,
          templateId: template.id,
          activityType: 'personal',
          title: 'Personal Emergency Buffer',
          categoryId: catId('rest'),
          priority: 1,
          isProtected: true,
        }),
      );
    }

    if (hasPrevOvernightCarryover && morningBlockedUntil > prepStart) {
      warnings.push(
        `Night-to-Evening Transition: Post-night daytime sleep ends ${minutesToHHMM(morningBlockedUntil)}; evening shift blocks trimmed cleanly to prevent overlap.`,
      );
    }

    if (!hasPrevOvernightCarryover || morningBlockedUntil <= prepStart) {
      addProtectedIfClear(
        buildIntervalBlock({
          date,
          startMin: prepStart,
          endMin: comToStart,
          shiftId: shift.id,
          shiftCode: shift.code,
          templateId: template.id,
          activityType: 'prep',
          title: prepAct?.title ?? 'Lunch & Office Preparation',
          categoryId: prepAct?.categoryId ?? catId('rest'),
          priority: 1,
          isProtected: true,
        }),
      );
    }

    const effectiveComToStart = hasPrevOvernightCarryover
      ? Math.max(comToStart, morningBlockedUntil)
      : comToStart;
    if (shiftStartMin > effectiveComToStart) {
      addProtectedIfClear(
        buildIntervalBlock({
          date,
          startMin: effectiveComToStart,
          endMin: shiftStartMin,
          shiftId: shift.id,
          shiftCode: shift.code,
          templateId: template.id,
          activityType: 'commute_to',
          title: 'Afternoon Commute to Office',
          categoryId: null,
          priority: 1,
          isProtected: true,
        }),
      );
    }

    const effectiveEveningStart = hasPrevOvernightCarryover
      ? Math.max(shiftStartMin, morningBlockedUntil)
      : shiftStartMin;
    if (shiftEndMin > effectiveEveningStart) {
      addProtectedIfClear(
        buildIntervalBlock({
          date,
          startMin: effectiveEveningStart,
          endMin: shiftEndMin,
          shiftId: shift.id,
          shiftCode: shift.code,
          templateId: template.id,
          activityType: 'office',
          title: `Office: ${shift.name}${extraOvertime ? ` (+${extraOvertime}m OT)` : ''}`,
          categoryId: null,
          priority: 1,
          isProtected: true,
          notes: `Includes ${shift.breakMinutes}m break`,
        }),
      );
    }

    addProtectedIfClear(
      buildIntervalBlock({
        date,
        startMin: shiftEndMin,
        endMin: comHomeEnd,
        shiftId: shift.id,
        shiftCode: shift.code,
        templateId: template.id,
        activityType: 'commute_home',
        title: 'Night Commute Home',
        categoryId: null,
        priority: 1,
        isProtected: true,
      }),
    );

    addProtectedIfClear(
      buildIntervalBlock({
        date,
        startMin: comHomeEnd,
        endMin: postRecoveryEnd,
        shiftId: shift.id,
        shiftCode: shift.code,
        templateId: template.id,
        activityType: 'recovery',
        title: recoveryAct?.title ?? 'Post-Shift Dinner & Recovery',
        categoryId: recoveryAct?.categoryId ?? catId('rest'),
        priority: 1,
        isProtected: true,
      }),
    );

    // Pack morning activities (Exercise, Breakfast, Coding, Gov Prep, AI/MLOps, Family) cleanly between morningWakeMin and prepStart
    const morningPackable = template.activities.filter(
      (a) =>
        a.isEnabled &&
        a.placement === 'before_office' &&
        !['prep', 'commute_to', 'office', 'commute_home', 'recovery', 'sleep'].includes(a.activityType),
    );
    const morningGaps = computeFreeGaps(intervals, morningWakeMin, prepStart);
    const packed = packActivitiesIntoGaps({
      date,
      shift,
      templateId: template.id,
      activities: morningPackable,
      gaps: morningGaps,
    });
    intervals.push(...packed.placed);

    if (packed.trimmed.length > 0) {
      warnings.push(
        `Protected 6h minimum sleep and shift prep; trimmed ${packed.trimmed.map((t) => `${t.title} (-${t.droppedMinutes}m)`).join(', ')}.`,
      );
    }
    if (extraOvertime > 0 || extraCommute > 0) {
      warnings.push(
        `Post-shift home recovery shifted to ${minutesToHHMM(postRecoveryEnd)} (+1d); next day's wake-up window will auto-shift to protect 6h minimum sleep.`,
      );
    }
  }

  // Evaluate existing PersonalTasks for `date` against actual available focus/personal slots
  const dayTasks = params.existingTasks
    .filter((t) => t.date === date && t.status !== 'postponed')
    .sort((a, b) => {
      const p = { high: 0, medium: 1, low: 2 };
      return p[a.priority] - p[b.priority];
    });

  const focusAndPersonalCapacity = intervals
    .filter((b) => b.blockType === 'focus' || b.blockType === 'personal')
    .reduce((acc, b) => acc + (b.endMin - b.startMin), 0);
  const focusOnlyCapacity = intervals
    .filter((b) => b.blockType === 'focus')
    .reduce((acc, b) => acc + (b.endMin - b.startMin), 0);

  const unscheduledOverflowTasks: UnscheduledOverflowTask[] = [];
  let remainingCapacity = focusAndPersonalCapacity;

  for (const task of dayTasks) {
    if (task.status === 'completed') {
      remainingCapacity = Math.max(0, remainingCapacity - task.durationMinutes);
      continue;
    }
    if (task.durationMinutes <= remainingCapacity) {
      remainingCapacity -= task.durationMinutes;
    } else {
      unscheduledOverflowTasks.push({
        taskId: task.id,
        title: task.title,
        date: task.date,
        durationMinutes: task.durationMinutes,
        priority: task.priority,
        reason: `Requires ${task.durationMinutes}m, but only ${remainingCapacity}m of non-office/non-sleep free focus time remains on ${date}.`,
      });
    }
  }

  if (unscheduledOverflowTasks.length > 0) {
    warnings.push(
      `${unscheduledOverflowTasks.length} task(s) cannot fit on ${date} without cutting protected 6h sleep, office hours, or commute (${unscheduledOverflowTasks.map((t) => t.title).join(', ')}). Use Smart Reschedule to move them to the next suitable free slot.`,
    );
  }

  const sleepMinutes = intervals
    .filter((b) => b.blockType === 'sleep')
    .reduce((acc, b) => acc + (b.endMin - b.startMin), 0);

  const finalBlocks = finalizeBlocks(intervals);
  const availableFreeMinutes = finalBlocks
    .filter((b) => b.blockType === 'focus' || b.blockType === 'personal')
    .reduce((acc, b) => acc + b.durationMinutes, 0);

  return {
    blocks: finalBlocks,
    warnings,
    availableFocusMinutes: focusOnlyCapacity,
    scheduledFocusMinutes: focusOnlyCapacity,
    availableFreeMinutes,
    sleepMinutes,
    templateId: template?.id ?? null,
    unscheduledOverflowTasks,
  };
}

/**
 * Generates or inspects a candidate day's schedule using full shift/holiday/weekend/leave context.
 */
export function resolveDayPlanForContext(params: {
  date: string;
  shifts: Shift[];
  shiftAssignments: ShiftAssignment[];
  templates?: ShiftRoutineTemplate[];
  holidays: Holiday[];
  weekendSettings: WeekendSettings;
  leaveRecords: LeaveRecord[];
  specialWorkDays: SpecialWorkDay[];
  settings: ApplicationSettings;
  categories: TaskCategory[];
  tasks: PersonalTask[];
  exceptions: RoutineException[];
  existingSchedules?: DailyScheduleBlock[];
  preserveCompleted?: boolean;
}): PlannerGenerationResult & { activeShift: Shift | null; isOffDay: boolean } {
  const prevDate = addDaysToDateStr(params.date, -1);
  const prevMeta = isDateHolidayOrWeekend(
    prevDate,
    params.holidays,
    params.weekendSettings,
    params.leaveRecords,
    params.specialWorkDays,
  );
  const prevShift =
    prevMeta.isSpecialWorkDay && prevMeta.specialWorkDay
      ? params.shifts.find((s) => s.id === prevMeta.specialWorkDay!.shiftId) ?? null
      : prevMeta.isHoliday || prevMeta.isWeekend || prevMeta.isLeave
        ? null
        : resolveShiftForDate(
            prevDate,
            params.shifts,
            params.shiftAssignments,
            params.settings.defaultShiftId,
          );

  const dayMeta = isDateHolidayOrWeekend(
    params.date,
    params.holidays,
    params.weekendSettings,
    params.leaveRecords,
    params.specialWorkDays,
  );

  const isOffDay =
    (dayMeta.isHoliday || dayMeta.isWeekend || dayMeta.isLeave) && !dayMeta.isSpecialWorkDay;
  const activeShift = isOffDay
    ? null
    : dayMeta.isSpecialWorkDay && dayMeta.specialWorkDay
      ? params.shifts.find((s) => s.id === dayMeta.specialWorkDay!.shiftId) ??
        resolveShiftForDate(
          params.date,
          params.shifts,
          params.shiftAssignments,
          params.settings.defaultShiftId,
        )
      : resolveShiftForDate(
          params.date,
          params.shifts,
          params.shiftAssignments,
          params.settings.defaultShiftId,
        );

  const result = generateShiftBasedDailyPlan({
    date: params.date,
    shift: activeShift,
    previousDayShift: prevShift,
    templates: params.templates,
    isHolidayOrWeekend: isOffDay,
    holidayName: dayMeta.holiday?.name ?? dayMeta.leave?.reason,
    settings: params.settings,
    categories: params.categories,
    existingTasks: params.tasks,
    exceptions: params.exceptions,
    existingDayBlocks: params.existingSchedules?.filter((b) => b.date === params.date),
    preserveCompleted: params.preserveCompleted,
  });

  return { ...result, activeShift, isOffDay };
}

/**
 * Finds real open free slots across future days (never overlapping office, commute, or sleep)
 * and relocates incomplete / overflowing tasks cleanly while surfacing tasks that cannot fit.
 */
export function smartRescheduleIncompleteTasks(params: {
  tasks: PersonalTask[];
  fromDate: string;
  schedules: DailyScheduleBlock[];
  shifts?: Shift[];
  shiftAssignments?: ShiftAssignment[];
  templates?: ShiftRoutineTemplate[];
  holidays?: Holiday[];
  weekendSettings?: WeekendSettings;
  leaveRecords?: LeaveRecord[];
  specialWorkDays?: SpecialWorkDay[];
  settings?: ApplicationSettings;
  categories?: TaskCategory[];
  exceptions?: RoutineException[];
  horizonDays?: number;
  triggerType?: ScheduleReschedulingHistory['triggerType'];
}): {
  updatedTasks: PersonalTask[];
  movedCount: number;
  movedTasks: ScheduleReschedulingHistory['movedTasks'];
  overflowTasks: UnscheduledOverflowTask[];
  historyEntry: ScheduleReschedulingHistory;
  summary: string;
} {
  const priorityOrder = { high: 0, medium: 1, low: 2 };
  const horizonDays = params.horizonDays ?? 7;

  // Identify incomplete tasks on or before fromDate, OR overflowing beyond today's capacity
  const candidates = params.tasks
    .filter((t) => t.date <= params.fromDate && (t.status === 'pending' || t.status === 'in_progress'))
    .sort((a, b) => a.date.localeCompare(b.date) || priorityOrder[a.priority] - priorityOrder[b.priority]);

  const todayBlocks = params.schedules.filter((b) => b.date === params.fromDate);
  const sleepMinutesAfter =
    todayBlocks
      .filter((b) => b.blockType === 'sleep')
      .reduce((acc, b) => acc + b.durationMinutes, 0) || MIN_PROTECTED_SLEEP_MINUTES;

  if (candidates.length === 0) {
    const summary = 'All tasks up to date — nothing to reschedule.';
    return {
      updatedTasks: params.tasks,
      movedCount: 0,
      movedTasks: [],
      overflowTasks: [],
      historyEntry: {
        id: `rs_${Date.now()}`,
        date: params.fromDate,
        triggerType: params.triggerType ?? 'manual_reschedule',
        shiftId: todayBlocks.find((b) => b.shiftId)?.shiftId ?? null,
        summary,
        movedTasks: [],
        overflowTasks: [],
        sleepMinutesAfter,
        createdAtIso: new Date().toISOString(),
      },
      summary,
    };
  }

  // Build available focus/personal slot pools across D+1 .. D+horizonDays (respecting generated/assigned shift schedules!)
  type FreeSlot = { date: string; startMin: number; endMin: number };
  const slotPool: FreeSlot[] = [];

  for (let offset = 1; offset <= horizonDays; offset++) {
    const targetDate = addDaysToDateStr(params.fromDate, offset);
    let dayBlocks = params.schedules.filter((b) => b.date === targetDate);

    if (
      dayBlocks.length === 0 &&
      params.shifts &&
      params.settings &&
      params.categories
    ) {
      const resolved = resolveDayPlanForContext({
        date: targetDate,
        shifts: params.shifts,
        shiftAssignments: params.shiftAssignments ?? [],
        templates: params.templates,
        holidays: params.holidays ?? [],
        weekendSettings: params.weekendSettings ?? { weekdays: [5, 6] },
        leaveRecords: params.leaveRecords ?? [],
        specialWorkDays: params.specialWorkDays ?? [],
        settings: params.settings,
        categories: params.categories,
        tasks: [],
        exceptions: params.exceptions ?? [],
      });
      dayBlocks = resolved.blocks;
    }

    const focusSlots = dayBlocks
      .filter(
        (b) =>
          (b.blockType === 'focus' || b.blockType === 'personal') &&
          !b.isCompleted &&
          !b.isLocked,
      )
      .sort((a, b) => hhmmToMinutes(a.startTime) - hhmmToMinutes(b.startTime));

    if (focusSlots.length > 0) {
      for (const s of focusSlots) {
        const startMin = hhmmToMinutes(s.startTime);
        slotPool.push({
          date: targetDate,
          startMin,
          endMin: startMin + s.durationMinutes,
        });
      }
    } else if (!params.shifts) {
      // Minimal fallback ONLY if caller omitted shift context
      slotPool.push({ date: targetDate, startMin: 19 * 60, endMin: 22 * 60 });
    }

    // Subtract any already-scheduled tasks on targetDate from that day's slot pool
    const existingTargetTasks = params.tasks.filter(
      (t) => t.date === targetDate && t.status !== 'postponed',
    );
    for (const et of existingTargetTasks) {
      let need = et.durationMinutes;
      for (const slot of slotPool) {
        if (slot.date !== targetDate || need <= 0) continue;
        const avail = slot.endMin - slot.startMin;
        if (avail <= 0) continue;
        const consume = Math.min(avail, need);
        slot.startMin += consume;
        need -= consume;
      }
    }
  }

  const movedTasks: ScheduleReschedulingHistory['movedTasks'] = [];
  const overflowTasks: UnscheduledOverflowTask[] = [];
  const moveMap = new Map<string, { date: string; startTime: string; endTime: string }>();

  for (const task of candidates) {
    const matchedSlot = slotPool.find(
      (slot) => slot.endMin - slot.startMin >= task.durationMinutes,
    );

    if (matchedSlot) {
      const startTime = minutesToHHMM(matchedSlot.startMin);
      const endTime = minutesToHHMM(matchedSlot.startMin + task.durationMinutes);
      matchedSlot.startMin += task.durationMinutes;

      moveMap.set(task.id, { date: matchedSlot.date, startTime, endTime });
      movedTasks.push({
        taskId: task.id,
        title: task.title,
        fromDate: task.date,
        toDate: matchedSlot.date,
        newStartTime: startTime,
        newEndTime: endTime,
      });
    } else {
      overflowTasks.push({
        taskId: task.id,
        title: task.title,
        date: task.date,
        durationMinutes: task.durationMinutes,
        priority: task.priority,
        reason: `No free slot >= ${task.durationMinutes}m available across next ${horizonDays} day(s) without encroaching on office, commute, or 6h sleep.`,
      });
    }
  }

  const updatedTasks = params.tasks.map((t) => {
    const target = moveMap.get(t.id);
    if (!target) return t;
    return {
      ...t,
      date: target.date,
      startTime: target.startTime,
      endTime: target.endTime,
      status: 'pending' as const,
      notes: t.notes
        ? `${t.notes} · Auto-rescheduled to ${target.date} ${target.startTime}`
        : `Auto-rescheduled to ${target.date} ${target.startTime}`,
      updatedAt: new Date().toISOString(),
    };
  });

  const summary =
    movedTasks.length > 0 && overflowTasks.length === 0
      ? `Smart Rescheduler moved ${movedTasks.length} incomplete task(s) into shift-compatible free focus slots without overlapping office, commute, or 6h sleep.`
      : movedTasks.length > 0 && overflowTasks.length > 0
        ? `Moved ${movedTasks.length} task(s) into open slots; ${overflowTasks.length} task(s) could not fit inside the next ${horizonDays} days.`
        : `0 tasks moved — ${overflowTasks.length} task(s) could not fit without cutting into protected sleep, office, or commute.`;

  const historyEntry: ScheduleReschedulingHistory = {
    id: `rs_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    date: params.fromDate,
    triggerType: params.triggerType ?? 'manual_reschedule',
    shiftId: todayBlocks.find((b) => b.shiftId)?.shiftId ?? null,
    summary,
    movedTasks,
    overflowTasks,
    sleepMinutesAfter,
    createdAtIso: new Date().toISOString(),
  };

  return {
    updatedTasks,
    movedCount: movedTasks.length,
    movedTasks,
    overflowTasks,
    historyEntry,
    summary,
  };
}

export function detectScheduleOverlaps(
  blocks: DailyScheduleBlock[],
): Array<[DailyScheduleBlock, DailyScheduleBlock]> {
  const overlaps: Array<[DailyScheduleBlock, DailyScheduleBlock]> = [];
  const toRange = (b: DailyScheduleBlock) => {
    const s = hhmmToMinutes(b.startTime);
    const e = s + b.durationMinutes;
    return [s, e];
  };
  for (let i = 0; i < blocks.length; i++) {
    for (let j = i + 1; j < blocks.length; j++) {
      // Only compare blocks anchored on the same calendar date
      if (blocks[i].date !== blocks[j].date) continue;
      const [s1, e1] = toRange(blocks[i]);
      const [s2, e2] = toRange(blocks[j]);
      if (s1 < e2 && s2 < e1) {
        overlaps.push([blocks[i], blocks[j]]);
      }
    }
  }
  return overlaps;
}

/**
 * Resolves Current Activity & Next Activity for the Shift-Based Routine Dashboard
 * using the current Asia/Dhaka clock time.
 */
export function getCurrentAndNextActivities(
  blocks: DailyScheduleBlock[],
  nowHHMM: string,
): {
  currentBlock: DailyScheduleBlock | null;
  nextBlock: DailyScheduleBlock | null;
  remainingMinutes: number;
  minutesUntilNext: number;
} {
  const sorted = [...blocks].sort(
    (a, b) => hhmmToMinutes(a.startTime) - hhmmToMinutes(b.startTime),
  );
  const nowMin = hhmmToMinutes(nowHHMM);

  let currentBlock: DailyScheduleBlock | null = null;
  let remainingMinutes = 0;

  for (const blk of sorted) {
    const s = hhmmToMinutes(blk.startTime);
    const e = s + blk.durationMinutes;
    if (nowMin >= s && nowMin < e) {
      currentBlock = blk;
      remainingMinutes = e - nowMin;
      break;
    }
  }

  let nextBlock: DailyScheduleBlock | null = null;
  let minutesUntilNext = 0;
  for (const blk of sorted) {
    const s = hhmmToMinutes(blk.startTime);
    if (s > nowMin) {
      nextBlock = blk;
      minutesUntilNext = s - nowMin;
      break;
    }
  }

  return { currentBlock, nextBlock, remainingMinutes, minutesUntilNext };
}

/**
 * Records a new immutable schedule version for `date` while keeping prior versions archived.
 */
export function applyVersionedSchedulePlan(params: {
  dailySchedules: DailyScheduleBlock[];
  scheduleVersions: ScheduleVersionSnapshot[];
  date: string;
  plan: PlannerGenerationResult;
  shift: Shift | null;
  triggerReason: string;
}): {
  dailySchedules: DailyScheduleBlock[];
  scheduleVersions: ScheduleVersionSnapshot[];
  versionNumber: number;
  versionSnapshot: ScheduleVersionSnapshot;
  versionedBlocks: DailyScheduleBlock[];
} {
  const existingForDate = params.scheduleVersions.filter((v) => v.date === params.date);
  const nextVersion =
    existingForDate.length > 0
      ? Math.max(...existingForDate.map((v) => v.versionNumber)) + 1
      : 1;

  const versionedBlocks = params.plan.blocks.map((b) => ({
    ...b,
    scheduleVersion: nextVersion,
  }));

  const primaryBlockShift = versionedBlocks.find((b) => b.shiftId && !b.sourceShiftDate);
  const versionSnapshot: ScheduleVersionSnapshot = {
    id: `sv_${params.date}_v${nextVersion}_${Date.now().toString(36)}`,
    date: params.date,
    versionNumber: nextVersion,
    shiftId: params.shift?.id ?? primaryBlockShift?.shiftId ?? null,
    shiftCode: params.shift?.code ?? primaryBlockShift?.shiftCode ?? null,
    templateId: params.plan.templateId,
    triggerReason: params.triggerReason,
    sleepMinutes: params.plan.sleepMinutes,
    availableFreeMinutes: params.plan.availableFreeMinutes,
    blocks: versionedBlocks,
    createdAtIso: new Date().toISOString(),
    isActive: true,
  };

  const updatedVersions = [
    versionSnapshot,
    ...params.scheduleVersions.map((v) =>
      v.date === params.date ? { ...v, isActive: false } : v,
    ),
  ].slice(0, 120);

  const updatedSchedules = [
    ...params.dailySchedules.filter((b) => b.date !== params.date),
    ...versionedBlocks,
  ];

  return {
    dailySchedules: updatedSchedules,
    scheduleVersions: updatedVersions,
    versionNumber: nextVersion,
    versionSnapshot,
    versionedBlocks,
  };
}

/**
 * Validates that a manual task or custom block does NOT interrupt protected sleep (6h+),
 * post-night recovery sleep, office working hours, or commute.
 */
export function validateSlotAgainstProtectedBlocks(params: {
  date: string;
  startTime: string;
  durationMinutes: number;
  dailySchedules: DailyScheduleBlock[];
}): {
  valid: boolean;
  conflictType: 'sleep' | 'recovery' | 'office' | 'commute' | null;
  conflictBlock: DailyScheduleBlock | null;
  message: string | null;
  suggestedSlot: { startTime: string; endTime: string } | null;
} {
  const sMin = hhmmToMinutes(params.startTime);
  const eMin = sMin + Math.max(1, params.durationMinutes);
  const dayBlocks = params.dailySchedules
    .filter((b) => b.date === params.date)
    .sort((a, b) => hhmmToMinutes(a.startTime) - hhmmToMinutes(b.startTime));

  // Also check yesterday's overnight sleep/office block spilling into today (00:00 -> end)
  const prevDate = addDaysToDateStr(params.date, -1);
  const overnightSpillBlocks = params.dailySchedules.filter(
    (b) => b.date === prevDate && b.spansNextDay && b.endDate === params.date,
  );

  const protectedIntervals: Array<{
    type: 'sleep' | 'recovery' | 'office' | 'commute';
    startMin: number;
    endMin: number;
    block: DailyScheduleBlock;
  }> = [];

  for (const b of dayBlocks) {
    const bStart = hhmmToMinutes(b.startTime);
    const bEnd = bStart + b.durationMinutes;
    if (b.blockType === 'sleep') {
      protectedIntervals.push({ type: 'sleep', startMin: bStart, endMin: bEnd, block: b });
    } else if (b.blockType === 'recovery' && (b.isProtected || b.sourceShiftDate)) {
      protectedIntervals.push({ type: 'recovery', startMin: bStart, endMin: bEnd, block: b });
    } else if (b.blockType === 'office') {
      protectedIntervals.push({ type: 'office', startMin: bStart, endMin: bEnd, block: b });
    } else if (b.blockType === 'commute') {
      protectedIntervals.push({ type: 'commute', startMin: bStart, endMin: bEnd, block: b });
    }
  }

  for (const b of overnightSpillBlocks) {
    const bEnd = hhmmToMinutes(b.endTime);
    if (bEnd > 0) {
      const type =
        b.blockType === 'sleep'
          ? 'sleep'
          : b.blockType === 'office'
            ? 'office'
            : b.blockType === 'commute'
              ? 'commute'
              : null;
      if (type) {
        protectedIntervals.push({ type, startMin: 0, endMin: bEnd, block: b });
      }
    }
  }

  const conflict = protectedIntervals.find((p) => sMin < p.endMin && p.startMin < eMin);
  if (!conflict) {
    return {
      valid: true,
      conflictType: null,
      conflictBlock: null,
      message: null,
      suggestedSlot: null,
    };
  }

  // Suggest next open free focus/personal slot >= durationMinutes on that day
  const openSlot = dayBlocks.find(
    (b) =>
      (b.blockType === 'focus' || b.blockType === 'personal') &&
      !b.isProtected &&
      b.durationMinutes >= params.durationMinutes,
  );
  const suggestedSlot = openSlot
    ? {
        startTime: openSlot.startTime,
        endTime: minutesToHHMM(hhmmToMinutes(openSlot.startTime) + params.durationMinutes),
      }
    : null;

  const label =
    conflict.type === 'sleep'
      ? 'Protected 6h+ Sleep Window'
      : conflict.type === 'recovery'
        ? 'Post-Night Shift Recovery Window'
        : conflict.type === 'office'
          ? 'Office Working Hours'
          : 'Commute Window';

  return {
    valid: false,
    conflictType: conflict.type,
    conflictBlock: conflict.block,
    message: `Cannot schedule during ${label} ("${conflict.block.title}", ${conflict.block.startTime}–${conflict.block.endTime}).${suggestedSlot ? ` Suggested free slot: ${suggestedSlot.startTime}–${suggestedSlot.endTime}.` : ''}`,
    suggestedSlot,
  };
}

