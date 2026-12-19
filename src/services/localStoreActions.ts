import type {
  AttendanceCorrection,
  AttendanceRecord,
  BreakRecord,
  CommuteRecord,
  LifeSyncStore,
  PcSystemEvent,
  RoutineException,
  ShiftRoutineTemplate,
} from '../types/lifesync.ts';
import {
  addDaysToDateStr,
  formatIsoToDhaka12h,
  getDhakaDateStr,
  minutesBetweenIso,
} from '../utils/dhakaTime.ts';
import {
  calculateAttendanceMetrics,
  isDateHolidayOrWeekend,
  resolveShiftForDate,
} from './attendanceEngine.ts';
import { runAutonomousRoutineSync } from './autonomousRoutineEngine.ts';
import {
  applyVersionedSchedulePlan,
  checkShiftActivationImpact,
  generateShiftBasedDailyPlan,
  smartRescheduleIncompleteTasks,
  type PlannerGenerationResult,
  type ShiftActivationImpact,
} from './plannerEngine.ts';
import { createBaseStore, createDefaultRoutineTemplates, createDemoSeededStore } from './seedData.ts';
import {
  evaluateShiftAndTimeManagement,
  findOverlappingShiftWindow,
} from './shiftScheduler.ts';

function cloneStore(store: LifeSyncStore): LifeSyncStore {
  return JSON.parse(JSON.stringify(store)) as LifeSyncStore;
}

function appendLog(
  store: LifeSyncStore,
  action: string,
  module: string,
  details: string,
  entityId?: string,
) {
  store.activityLogs.unshift({
    id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    timestampIso: new Date().toISOString(),
    action,
    module,
    details,
    entityId,
  });
  if (store.activityLogs.length > 300) {
    store.activityLogs = store.activityLogs.slice(0, 300);
  }
}

export function localSyncAutonomousRoutine(
  current: LifeSyncStore,
  forceIfConfirmed = false,
): LifeSyncStore {
  const result = runAutonomousRoutineSync(cloneStore(current), new Date(), {
    forceIfConfirmed,
    triggerReason: forceIfConfirmed ? 'manual_confirmed_sync' : 'autonomous_sync',
  });
  if (result.synced) {
    result.store.lastUpdatedIso = new Date().toISOString();
    return result.store;
  }
  return result.store;
}

export function localCheckIn(
  current: LifeSyncStore,
  shiftId?: string,
  notes?: string,
): { ok: boolean; store?: LifeSyncStore; error?: string } {
  const store = cloneStore(current);
  const now = new Date();
  const nowIso = now.toISOString();
  const today = getDhakaDateStr(now);

  const openRecord = store.attendanceRecords.find((r) => r.checkInIso && !r.checkOutIso);
  if (openRecord) {
    return {
      ok: false,
      error: `Already checked in for ${openRecord.date}. Please check out before starting a new shift.`,
    };
  }

  const evalState = evaluateShiftAndTimeManagement(store, now, shiftId);
  if (!evalState.canCheckIn) {
    return {
      ok: false,
      error: evalState.checkInDisabledReason || 'Check-in is not allowed before your assigned shift starts.',
    };
  }

  const shift = evalState.currentShift;
  const targetDate = evalState.currentShiftDate || today;
  const overlap = findOverlappingShiftWindow(
    targetDate,
    shift,
    store.shifts,
    store.shiftAssignments,
    store.settings.defaultShiftId,
  );
  if (overlap) {
    return {
      ok: false,
      error: `Overlapping shift detected with ${overlap.conflictShiftName} on ${overlap.conflictDate}.`,
    };
  }

  const existing = store.attendanceRecords.find((r) => r.date === targetDate && r.shiftId === shift.id);
  if (existing && existing.checkInIso) {
    return {
      ok: false,
      error: 'Duplicate check-in blocked: you already checked in for this shift.',
    };
  }

  const { isSpecialWorkDay } = isDateHolidayOrWeekend(
    targetDate,
    store.holidays,
    store.weekendSettings,
    store.leaveRecords,
    store.specialWorkDays,
  );

  const metrics = calculateAttendanceMetrics({
    date: targetDate,
    shift,
    checkInIso: nowIso,
    checkOutIso: null,
    breakRecords: [],
    overtimePolicy: store.settings.overtimePolicy,
    isSpecialWorkDay,
    nowIso,
  });

  if (existing) {
    Object.assign(existing, metrics, {
      checkInIso: nowIso,
      notes: notes ?? existing.notes,
      updatedAt: nowIso,
    });
  } else {
    const newRecord: AttendanceRecord = {
      id: `att_${targetDate}_${Date.now()}`,
      date: targetDate,
      shiftId: shift.id,
      checkInIso: nowIso,
      checkOutIso: null,
      ...metrics,
      hasCorrections: false,
      dailyConfirmed: false,
      notes: notes ?? '',
      createdAt: nowIso,
      updatedAt: nowIso,
    };
    store.attendanceRecords.push(newRecord);
  }

  store.notifications.unshift({
    id: `notif_checkin_${Date.now()}`,
    type: 'office_checkin',
    title: `Checked In · ${shift.name}`,
    message: `Recorded at ${formatIsoToDhaka12h(nowIso)}. Automatic Time Management paused while on duty.`,
    severity: 'info',
    createdAtIso: nowIso,
    read: false,
    dismissed: false,
    source: 'Attendance Engine',
  });
  appendLog(store, 'CHECK_IN', 'attendance', `Checked in for ${shift.name} (${targetDate})`);
  store.lastUpdatedIso = nowIso;
  return { ok: true, store };
}

export function localCheckOut(
  current: LifeSyncStore,
  notes?: string,
): { ok: boolean; store?: LifeSyncStore; error?: string } {
  const store = cloneStore(current);
  const nowIso = new Date().toISOString();
  const record = [...store.attendanceRecords]
    .sort((a, b) => b.date.localeCompare(a.date))
    .find((r) => r.checkInIso && !r.checkOutIso);

  if (!record) {
    return { ok: false, error: 'No active check-in session found to check out.' };
  }

  for (const brk of store.breakRecords) {
    if (brk.attendanceId === record.id && !brk.endIso) {
      brk.endIso = nowIso;
      brk.durationMinutes = Math.max(0, minutesBetweenIso(brk.startIso, nowIso));
    }
  }

  const shift = store.shifts.find((s) => s.id === record.shiftId) ?? store.shifts[0];
  const breaks = store.breakRecords.filter((b) => b.attendanceId === record.id);
  const { isSpecialWorkDay } = isDateHolidayOrWeekend(
    record.date,
    store.holidays,
    store.weekendSettings,
    store.leaveRecords,
    store.specialWorkDays,
  );

  const metrics = calculateAttendanceMetrics({
    date: record.date,
    shift,
    checkInIso: record.checkInIso,
    checkOutIso: nowIso,
    breakRecords: breaks,
    overtimePolicy: store.settings.overtimePolicy,
    isSpecialWorkDay,
    nowIso,
  });

  Object.assign(record, metrics, {
    checkOutIso: nowIso,
    notes: notes ?? record.notes,
    updatedAt: nowIso,
  });

  const commuteMinutes = store.settings.commuteMinutes || 45;
  const estIso = new Date(Date.now() + commuteMinutes * 60 * 1000).toISOString();
  store.commuteRecords.forEach((c) => {
    if (c.status === 'active') c.status = 'arrived';
  });
  const commute: CommuteRecord = {
    id: `com_${Date.now()}`,
    date: record.date,
    attendanceId: record.id,
    departureIso: nowIso,
    durationMinutes: commuteMinutes,
    estimatedArrivalIso: estIso,
    actualArrivalIso: null,
    status: 'active',
  };
  store.commuteRecords.unshift(commute);

  store.notifications.unshift({
    id: `notif_checkout_${Date.now()}`,
    type: 'office_checkout',
    title: `Checked Out · ${shift.name}`,
    message: `Net worked: ${Math.floor(metrics.netWorkingMinutes / 60)}h ${metrics.netWorkingMinutes % 60}m. Time Management reactivated.`,
    severity: 'info',
    createdAtIso: nowIso,
    read: false,
    dismissed: false,
    source: 'Attendance Engine',
  });
  appendLog(store, 'CHECK_OUT', 'attendance', `Checked out from ${shift.name} (${record.date})`);
  store.lastUpdatedIso = nowIso;
  return { ok: true, store };
}

export function localConfirmDailyAttendance(current: LifeSyncStore, date: string): LifeSyncStore {
  const store = cloneStore(current);
  const rec = store.attendanceRecords.find((r) => r.date === date);
  if (rec) {
    rec.dailyConfirmed = true;
    rec.updatedAt = new Date().toISOString();
    appendLog(store, 'ATTENDANCE_CONFIRMED', 'attendance', `Confirmed daily record for ${date}`, rec.id);
    store.lastUpdatedIso = rec.updatedAt;
  }
  return store;
}

export function localStartBreak(
  current: LifeSyncStore,
  label = 'Office Break',
): { ok: boolean; store?: LifeSyncStore; error?: string } {
  const store = cloneStore(current);
  const rec = store.attendanceRecords.find((r) => r.checkInIso && !r.checkOutIso);
  if (!rec) return { ok: false, error: 'Check in first before starting a break.' };
  const openBreak = store.breakRecords.find((b) => b.attendanceId === rec.id && !b.endIso);
  if (openBreak) return { ok: false, error: 'A break is already running.' };
  const nowIso = new Date().toISOString();
  const brk: BreakRecord = {
    id: `brk_${Date.now()}`,
    attendanceId: rec.id,
    date: rec.date,
    startIso: nowIso,
    endIso: null,
    durationMinutes: 0,
    label,
  };
  store.breakRecords.push(brk);
  store.lastUpdatedIso = nowIso;
  return { ok: true, store };
}

export function localEndBreak(
  current: LifeSyncStore,
): { ok: boolean; store?: LifeSyncStore; error?: string } {
  const store = cloneStore(current);
  const openBreak = store.breakRecords.find((b) => !b.endIso);
  if (!openBreak) return { ok: false, error: 'No active break found.' };
  const nowIso = new Date().toISOString();
  openBreak.endIso = nowIso;
  openBreak.durationMinutes = Math.max(0, minutesBetweenIso(openBreak.startIso, nowIso));
  store.lastUpdatedIso = nowIso;
  return { ok: true, store };
}

export function localSubmitCorrection(
  current: LifeSyncStore,
  payload: {
    date: string;
    shiftId?: string;
    checkInIso?: string | null;
    checkOutIso?: string | null;
    breakMinutes?: number | null;
    status?: AttendanceRecord['status'];
    reason: string;
    notes?: string;
    approvalStatus?: AttendanceCorrection['approvalStatus'];
  },
): LifeSyncStore {
  const store = cloneStore(current);
  const nowIso = new Date().toISOString();
  const shift =
    (payload.shiftId ? store.shifts.find((s) => s.id === payload.shiftId) : undefined) ??
    resolveShiftForDate(payload.date, store.shifts, store.shiftAssignments, store.settings.defaultShiftId);
  const existing = store.attendanceRecords.find((r) => r.date === payload.date);
  const checkInIso = payload.checkInIso !== undefined ? payload.checkInIso : (existing?.checkInIso ?? null);
  const checkOutIso = payload.checkOutIso !== undefined ? payload.checkOutIso : (existing?.checkOutIso ?? null);

  const metrics = calculateAttendanceMetrics({
    date: payload.date,
    shift,
    checkInIso,
    checkOutIso,
    breakRecords: existing ? store.breakRecords.filter((b) => b.attendanceId === existing.id) : [],
    overrideBreakMinutes: payload.breakMinutes ?? null,
    explicitStatus: payload.status,
    overtimePolicy: store.settings.overtimePolicy,
    nowIso,
  });

  let attendanceId = existing?.id ?? `att_${payload.date}_${Date.now()}`;
  if (existing) {
    Object.assign(existing, metrics, {
      shiftId: shift.id,
      checkInIso,
      checkOutIso,
      hasCorrections: true,
      notes: payload.notes ?? existing.notes,
      updatedAt: nowIso,
    });
  } else {
    store.attendanceRecords.push({
      id: attendanceId,
      date: payload.date,
      shiftId: shift.id,
      checkInIso,
      checkOutIso,
      ...metrics,
      hasCorrections: true,
      dailyConfirmed: false,
      notes: payload.notes ?? '',
      createdAt: nowIso,
      updatedAt: nowIso,
    });
  }

  const approvalStatus = payload.approvalStatus ?? 'approved';
  const correction: AttendanceCorrection = {
    id: `corr_${Date.now()}`,
    attendanceId,
    date: payload.date,
    field:
      payload.checkInIso !== undefined
        ? 'checkInIso'
        : payload.checkOutIso !== undefined
          ? 'checkOutIso'
          : payload.breakMinutes !== undefined
            ? 'breakMinutes'
            : payload.status !== undefined
              ? 'status'
              : 'shiftId',
    originalValue: existing ? `${existing.checkInIso ?? '—'} → ${existing.checkOutIso ?? '—'}` : 'none',
    correctedValue: `${checkInIso ?? '—'} → ${checkOutIso ?? '—'} (${metrics.status})`,
    reason: payload.reason,
    approvalStatus,
    reviewedAt: approvalStatus === 'pending' ? null : nowIso,
    correctedAt: nowIso,
  };
  store.attendanceCorrections.unshift(correction);
  appendLog(store, 'CORRECTION_SUBMITTED', 'attendance', `Correction recorded for ${payload.date}: ${payload.reason}`);
  store.lastUpdatedIso = nowIso;
  return store;
}

export function localReviewCorrection(
  current: LifeSyncStore,
  correctionId: string,
  decision: 'approved' | 'rejected',
): LifeSyncStore {
  const store = cloneStore(current);
  const corr = store.attendanceCorrections.find((c) => c.id === correctionId);
  if (corr) {
    corr.approvalStatus = decision;
    corr.reviewedAt = new Date().toISOString();
    appendLog(store, 'CORRECTION_REVIEWED', 'attendance', `Correction ${decision} for ${corr.date}`, correctionId);
    store.lastUpdatedIso = corr.reviewedAt;
  }
  return store;
}

export function localRecordPcEvent(
  current: LifeSyncStore,
  eventType: PcSystemEvent['eventType'],
  details = 'Manual PC check',
): LifeSyncStore {
  const store = cloneStore(current);
  const nowIso = new Date().toISOString();
  store.pcEvents.unshift({
    id: `pc_${Date.now()}`,
    eventType,
    timestampIso: nowIso,
    reminderTriggered: false,
    details,
  });
  store.pcEvents = store.pcEvents.slice(0, 100);
  store.lastUpdatedIso = nowIso;
  return store;
}

export function localTriggerImHome(current: LifeSyncStore, commuteId?: string): LifeSyncStore {
  const store = cloneStore(current);
  const nowIso = new Date().toISOString();
  const target = commuteId
    ? store.commuteRecords.find((c) => c.id === commuteId)
    : store.commuteRecords.find((c) => c.status === 'active');
  if (target) {
    target.actualArrivalIso = nowIso;
    target.status = 'arrived';
    appendLog(store, 'HOME_ARRIVAL', 'commute', 'Marked arrived home — personal routine active');
  }
  store.lastUpdatedIso = nowIso;
  return store;
}

function buildPlanForDate(
  store: LifeSyncStore,
  date: string,
  shiftOverride?: LifeSyncStore['shifts'][number] | null,
  preserveCompleted = true,
) {
  const ctx = isDateHolidayOrWeekend(
    date,
    store.holidays,
    store.weekendSettings,
    store.leaveRecords,
    store.specialWorkDays,
  );
  const isOffDay = ctx.isHoliday || ctx.isWeekend || ctx.isLeave;
  const shift =
    shiftOverride !== undefined
      ? shiftOverride
      : isOffDay
        ? null
        : resolveShiftForDate(date, store.shifts, store.shiftAssignments, store.settings.defaultShiftId);

  const prevDate = addDaysToDateStr(date, -1);
  const prevCtx = isDateHolidayOrWeekend(
    prevDate,
    store.holidays,
    store.weekendSettings,
    store.leaveRecords,
    store.specialWorkDays,
  );
  const previousDayShift =
    prevCtx.isHoliday || prevCtx.isWeekend || prevCtx.isLeave
      ? null
      : resolveShiftForDate(prevDate, store.shifts, store.shiftAssignments, store.settings.defaultShiftId);

  const plan = generateShiftBasedDailyPlan({
    date,
    shift,
    previousDayShift,
    templates: store.shiftRoutineTemplates,
    isHolidayOrWeekend: isOffDay,
    holidayName: ctx.holiday?.name,
    settings: store.settings,
    categories: store.taskCategories,
    existingTasks: store.tasks,
    goals: store.goals,
    exceptions: store.routineExceptions,
    existingDayBlocks: store.dailySchedules.filter((b) => b.date === date),
    preserveCompleted,
  });

  return { shift, plan };
}

export function localActivateShiftRoutine(
  current: LifeSyncStore,
  payload: {
    startDate?: string;
    endDate?: string;
    shiftId: string;
    reason?: string;
    confirmReplaceActive?: boolean;
  },
): { requiresConfirmation: boolean; impact: ShiftActivationImpact; plan: PlannerGenerationResult | null; store: LifeSyncStore } {
  const store = cloneStore(current);
  const today = getDhakaDateStr();
  const startDate = payload.startDate || today;
  const endDate = payload.endDate || startDate;
  const targetShift = store.shifts.find((s) => s.id === payload.shiftId);
  if (!targetShift) {
    throw new Error('Selected shift not found.');
  }
  const impact = checkShiftActivationImpact({
    date: startDate,
    existingSchedules: store.dailySchedules,
    existingTasks: store.tasks,
  });
  if (impact.requiresConfirmation && payload.confirmReplaceActive === undefined) {
    return { requiresConfirmation: true, impact, plan: null, store };
  }

  const nowIso = new Date().toISOString();
  let cursor = startDate;
  let guard = 0;
  while (cursor <= endDate && guard < 60) {
    const idx = store.shiftAssignments.findIndex((a) => a.date === cursor);
    const entry = {
      id: `sa_${cursor}_${Date.now()}_${guard}`,
      date: cursor,
      shiftId: targetShift.id,
      effectiveDate: cursor,
      notes: payload.reason || 'On-device shift assignment',
      updatedAt: nowIso,
    };
    if (idx >= 0) store.shiftAssignments[idx] = entry;
    else store.shiftAssignments.push(entry);
    cursor = addDaysToDateStr(cursor, 1);
    guard += 1;
  }

  let plan: PlannerGenerationResult | null = null;
  if (payload.confirmReplaceActive !== false) {
    const built = buildPlanForDate(store, startDate, targetShift, true);
    plan = built.plan;
    const versioned = applyVersionedSchedulePlan({
      dailySchedules: store.dailySchedules,
      scheduleVersions: store.scheduleVersions,
      date: startDate,
      plan: built.plan,
      shift: built.shift,
      triggerReason: payload.reason || 'shift_activated',
    });
    store.dailySchedules = versioned.dailySchedules;
    store.scheduleVersions = versioned.scheduleVersions;
  }
  store.lastUpdatedIso = nowIso;
  return { requiresConfirmation: false, impact, plan, store };
}

export function localGenerateRoutinePlan(
  current: LifeSyncStore,
  payload: { date?: string; preserveCompleted?: boolean; forceShiftId?: string },
): { plan: PlannerGenerationResult; store: LifeSyncStore } {
  const store = cloneStore(current);
  const date = payload.date || getDhakaDateStr();
  const shiftOverride = payload.forceShiftId
    ? (store.shifts.find((s) => s.id === payload.forceShiftId) ?? null)
    : undefined;
  const built = buildPlanForDate(store, date, shiftOverride, payload.preserveCompleted !== false);
  const versioned = applyVersionedSchedulePlan({
    dailySchedules: store.dailySchedules,
    scheduleVersions: store.scheduleVersions,
    date,
    plan: built.plan,
    shift: built.shift,
    triggerReason: 'manual_generate',
  });
  store.dailySchedules = versioned.dailySchedules;
  store.scheduleVersions = versioned.scheduleVersions;
  store.lastUpdatedIso = new Date().toISOString();
  return { plan: built.plan, store };
}

export function localRescheduleWithException(
  current: LifeSyncStore,
  payload: {
    date?: string;
    exceptionType?: RoutineException['exceptionType'];
    extraMinutes?: number;
    notes?: string;
    smartRescheduleTasks?: boolean;
  },
) {
  const store = cloneStore(current);
  const date = payload.date || getDhakaDateStr();
  const nowIso = new Date().toISOString();
  const exc: RoutineException = {
    id: `exc_${Date.now()}`,
    date,
    exceptionType: payload.exceptionType || 'office_overtime',
    extraMinutes: payload.extraMinutes ?? 60,
    notes: payload.notes ?? '',
    appliedAtIso: nowIso,
  };
  store.routineExceptions.unshift(exc);

  const built = buildPlanForDate(store, date, undefined, true);
  const versioned = applyVersionedSchedulePlan({
    dailySchedules: store.dailySchedules,
    scheduleVersions: store.scheduleVersions,
    date,
    plan: built.plan,
    shift: built.shift,
    triggerReason: `exception_${exc.exceptionType}`,
  });
  store.dailySchedules = versioned.dailySchedules;
  store.scheduleVersions = versioned.scheduleVersions;

  let rescheduleResult: {
    movedCount: number;
    movedTasks: Array<{
      taskId: string;
      title: string;
      fromDate: string;
      toDate: string;
      newStartTime: string;
      newEndTime: string;
    }>;
    overflowTasks: PlannerGenerationResult['unscheduledOverflowTasks'];
    summary: string;
  } | null = null;

  if (payload.smartRescheduleTasks) {
    const r = smartRescheduleIncompleteTasks({
      tasks: store.tasks,
      fromDate: date,
      schedules: store.dailySchedules,
      shifts: store.shifts,
      shiftAssignments: store.shiftAssignments,
      templates: store.shiftRoutineTemplates,
      holidays: store.holidays,
      weekendSettings: store.weekendSettings,
      leaveRecords: store.leaveRecords,
      specialWorkDays: store.specialWorkDays,
      settings: store.settings,
      categories: store.taskCategories,
      exceptions: store.routineExceptions,
      triggerType: exc.exceptionType,
    });
    store.tasks = r.updatedTasks;
    rescheduleResult = {
      movedCount: r.movedCount,
      movedTasks: r.movedTasks,
      overflowTasks: r.overflowTasks,
      summary: r.summary,
    };
  }

  store.lastUpdatedIso = nowIso;
  return { plan: built.plan, rescheduleResult, store };
}

export function localSaveRoutineTemplate(
  current: LifeSyncStore,
  template: ShiftRoutineTemplate,
  regenerateToday = true,
): LifeSyncStore {
  const store = cloneStore(current);
  const idx = store.shiftRoutineTemplates.findIndex((t) => t.id === template.id);
  if (idx >= 0) store.shiftRoutineTemplates[idx] = template;
  else store.shiftRoutineTemplates.push(template);

  if (regenerateToday) {
    const today = getDhakaDateStr();
    const built = buildPlanForDate(store, today, undefined, true);
    const versioned = applyVersionedSchedulePlan({
      dailySchedules: store.dailySchedules,
      scheduleVersions: store.scheduleVersions,
      date: today,
      plan: built.plan,
      shift: built.shift,
      triggerReason: 'template_updated',
    });
    store.dailySchedules = versioned.dailySchedules;
    store.scheduleVersions = versioned.scheduleVersions;
  }
  store.lastUpdatedIso = new Date().toISOString();
  return store;
}

export function localResetRoutineTemplates(current: LifeSyncStore): LifeSyncStore {
  const store = cloneStore(current);
  store.shiftRoutineTemplates = createDefaultRoutineTemplates();
  store.lastUpdatedIso = new Date().toISOString();
  return store;
}

export function localLoadDemoData(): LifeSyncStore {
  return createDemoSeededStore();
}

export function localClearDemoData(): LifeSyncStore {
  return createBaseStore();
}
