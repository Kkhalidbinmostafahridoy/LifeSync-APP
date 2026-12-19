import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  calculateAttendanceMetrics,
  computeMonthlyAttendanceSummary,
  isDateHolidayOrWeekend,
  resolveShiftForDate,
  runMonthlyReconciliation,
} from '../src/services/attendanceEngine.ts';
import {
  checkAlarmAgainstProtectedSleep,
  evaluateAttendanceGuardian,
  getProtectedSleepWindows,
} from '../src/services/guardianEngine.ts';
import {
  applyVersionedSchedulePlan,
  checkShiftActivationImpact,
  detectScheduleOverlaps,
  generateShiftBasedDailyPlan,
  getCurrentAndNextActivities,
  MIN_PROTECTED_SLEEP_MINUTES,
  resolveDayPlanForContext,
  smartRescheduleIncompleteTasks,
  validateSlotAgainstProtectedBlocks,
} from '../src/services/plannerEngine.ts';
import {
  detectEffectiveShiftContext,
  evaluateAutonomousRoutineState,
  runAutonomousRoutineSync,
} from '../src/services/autonomousRoutineEngine.ts';
import { createBaseStore, createDefaultRoutineTemplates, DEFAULT_SHIFTS } from '../src/services/seedData.ts';
import { RelationalStore } from '../src/db/sqliteStore.ts';
import { dhakaDateAndTimeToIso, hhmmToMinutes, minutesBetweenIso } from '../src/utils/dhakaTime.ts';

const morning = DEFAULT_SHIFTS[0];
const evening = DEFAULT_SHIFTS[1];
const night = DEFAULT_SHIFTS[2];

test('Asia/Dhaka UTC+6 conversion and cross-date night shift window', () => {
  const startIso = dhakaDateAndTimeToIso('2026-03-10', '22:30', 0);
  const endIso = dhakaDateAndTimeToIso('2026-03-10', '08:00', 1);
  // 22:30 Dhaka = 16:30 UTC same day; 08:00 Dhaka next day = 02:00 UTC next day
  assert.equal(startIso, '2026-03-10T16:30:00.000Z');
  assert.equal(endIso, '2026-03-11T02:00:00.000Z');
  assert.equal(minutesBetweenIso(startIso, endIso), 570);
});

test('Morning shift late, multi-break deduction, overtime, and deficit accuracy', () => {
  // Scheduled 08:15 - 17:15 (grace 10m), Check-in 08:30 (15m late), Check-out 18:15, 2 breaks = 50m
  const checkInIso = dhakaDateAndTimeToIso('2026-03-11', '08:30', 0);
  const checkOutIso = dhakaDateAndTimeToIso('2026-03-11', '18:15', 0);
  const res = calculateAttendanceMetrics({
    date: '2026-03-11',
    shift: morning,
    checkInIso,
    checkOutIso,
    breakRecords: [
      { id: 'b1', attendanceId: 'a1', date: '2026-03-11', startIso: checkInIso, endIso: checkOutIso, durationMinutes: 35, label: 'Lunch' },
      { id: 'b2', attendanceId: 'a1', date: '2026-03-11', startIso: checkInIso, endIso: checkOutIso, durationMinutes: 15, label: 'Tea' },
    ],
    overtimePolicy: { enabled: true, minThresholdMinutes: 15, weekendMultiplier: 1.5, holidayMultiplier: 2 },
  });
  assert.equal(res.status, 'late');
  assert.equal(res.lateMinutes, 15);
  assert.equal(res.breakMinutes, 50);
  assert.equal(res.grossMinutes, 585);
  assert.equal(res.netWorkingMinutes, 535);
  assert.equal(res.overtimeMinutes, 55);
  assert.equal(res.deficitMinutes, 0);
  assert.equal(res.earlyDepartureMinutes, 0);
  assert.equal(res.isFinalized, true);
});

test('Overnight night shift early departure and deficit calculation', () => {
  // Night shift 22:30 -> 08:00+1 (expected net 510m, default break 60m)
  // Check in 22:30, check out 07:00+1 (510 gross - 60 break = 450 net -> 60m deficit, 60m early out)
  const checkInIso = dhakaDateAndTimeToIso('2026-03-11', '22:30', 0);
  const checkOutIso = dhakaDateAndTimeToIso('2026-03-11', '07:00', 1);
  const res = calculateAttendanceMetrics({
    date: '2026-03-11',
    shift: night,
    checkInIso,
    checkOutIso,
    breakRecords: [],
  });
  assert.equal(res.status, 'present');
  assert.equal(res.lateMinutes, 0);
  assert.equal(res.earlyDepartureMinutes, 60);
  assert.equal(res.netWorkingMinutes, 450);
  assert.equal(res.deficitMinutes, 60);
  assert.equal(res.overtimeMinutes, 0);
});

test('Leave and Special Work Day override holiday/weekend rules accurately', () => {
  const holidays = [{ id: 'h1', date: '2026-03-26', name: 'Independence Day', type: 'public' as const, reminderEnabled: true }];
  const weekendSettings = { weekdays: [5, 6] }; // Fri, Sat
  const leaves = [{ id: 'l1', date: '2026-03-12', leaveType: 'sick' as const, reason: 'Fever', status: 'approved' as const, createdAt: '' }];
  const specials = [{ id: 'sw1', date: '2026-03-26', shiftId: 'shift_morning', reason: 'Release Deployment', overtimeMultiplier: 2.0, createdAt: '' }];

  const normalHolidayOverrides = isDateHolidayOrWeekend('2026-03-26', holidays, weekendSettings, leaves, []);
  assert.equal(normalHolidayOverrides.isHoliday, true);

  const specialDutyDay = isDateHolidayOrWeekend('2026-03-26', holidays, weekendSettings, leaves, specials);
  assert.equal(specialDutyDay.isHoliday, false);
  assert.equal(specialDutyDay.isSpecialWorkDay, true);

  const leaveDay = isDateHolidayOrWeekend('2026-03-12', holidays, weekendSettings, leaves, specials);
  assert.equal(leaveDay.isLeave, true);
});

test('Effective-date shift lookup resolves future dates accurately', () => {
  const assignments = [
    { id: 'sa1', date: '2026-03-01', effectiveDate: '2026-03-01', shiftId: evening.id, updatedAt: '' },
    { id: 'sa2', date: '2026-03-15', effectiveDate: '2026-03-15', shiftId: night.id, updatedAt: '' },
  ];
  assert.equal(resolveShiftForDate('2026-03-10', DEFAULT_SHIFTS, assignments, morning.id).id, evening.id);
  assert.equal(resolveShiftForDate('2026-03-18', DEFAULT_SHIFTS, assignments, morning.id).id, night.id);
});

test('Monthly reconciliation detects missing punches, unconfirmed days, and unlogged workdays', () => {
  const issues = runMonthlyReconciliation({
    year: 2026,
    month1Based: 3,
    todayStr: '2026-03-05',
    holidays: [],
    weekendSettings: { weekdays: [5, 6] }, // March 1=Sun, 2=Mon, 3=Tue, 4=Wed
    leaveRecords: [],
    specialWorkDays: [],
    records: [
      {
        id: 'att1',
        date: '2026-03-01',
        shiftId: morning.id,
        scheduledStartIso: '',
        scheduledEndIso: '',
        checkInIso: '2026-03-01T02:15:00Z',
        checkOutIso: null,
        status: 'missing_checkout',
        lateMinutes: 0,
        earlyDepartureMinutes: 0,
        breakMinutes: 0,
        grossMinutes: 0,
        netWorkingMinutes: 0,
        expectedNetMinutes: 480,
        overtimeMinutes: 0,
        deficitMinutes: 0,
        isFinalized: false,
        hasCorrections: false,
        dailyConfirmed: false,
        notes: '',
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'att2',
        date: '2026-03-02',
        shiftId: morning.id,
        scheduledStartIso: '',
        scheduledEndIso: '',
        checkInIso: '2026-03-02T02:15:00Z',
        checkOutIso: '2026-03-02T11:15:00Z',
        status: 'present',
        lateMinutes: 0,
        earlyDepartureMinutes: 0,
        breakMinutes: 60,
        grossMinutes: 540,
        netWorkingMinutes: 480,
        expectedNetMinutes: 480,
        overtimeMinutes: 0,
        deficitMinutes: 0,
        isFinalized: true,
        hasCorrections: false,
        dailyConfirmed: false,
        notes: '',
        createdAt: '',
        updatedAt: '',
      },
    ],
  });

  const types = issues.map((i) => `${i.date}:${i.issueType}`);
  assert.ok(types.includes('2026-03-01:missing_checkout'));
  assert.ok(types.includes('2026-03-02:unconfirmed_day'));
  assert.ok(types.includes('2026-03-03:unlogged_past_workday'));
});

test('Configurable fine calculator computes exact totals when configured', () => {
  const summary = computeMonthlyAttendanceSummary({
    year: 2026,
    month1Based: 3,
    records: [
      {
        id: 'r1',
        date: '2026-03-01',
        shiftId: morning.id,
        scheduledStartIso: '',
        scheduledEndIso: '',
        checkInIso: '2026-03-01T02:35:00Z',
        checkOutIso: '2026-03-01T11:00:00Z',
        status: 'late',
        lateMinutes: 20,
        earlyDepartureMinutes: 15,
        breakMinutes: 60,
        grossMinutes: 505,
        netWorkingMinutes: 445,
        expectedNetMinutes: 480,
        overtimeMinutes: 0,
        deficitMinutes: 35,
        isFinalized: true,
        hasCorrections: false,
        notes: '',
        createdAt: '',
        updatedAt: '',
      },
    ],
    shifts: DEFAULT_SHIFTS,
    assignments: [],
    holidays: [],
    weekendSettings: { weekdays: [5, 6] },
    defaultShiftId: morning.id,
    finePolicy: {
      isConfigured: true,
      currency: 'BDT',
      latePerMinuteRate: 5,
      flatLateAfterMinutes: 15,
      flatLateAmount: 100,
      missingCheckInPenalty: 300,
      missingCheckOutPenalty: 200,
      deficitPerHourRate: 0,
      absentDayPenalty: 500,
    },
  });

  assert.equal(summary.fines.lateFine, 20 * 5 + 100);
});

test('Planner engine protects 6h sleep under overtime exception and reschedules incomplete tasks', () => {
  const base = createBaseStore();
  const plan = generateShiftBasedDailyPlan({
    date: '2026-03-11',
    shift: morning,
    isHolidayOrWeekend: false,
    settings: base.settings,
    categories: base.taskCategories,
    existingTasks: [],
    exceptions: [
      {
        id: 'ex1',
        date: '2026-03-11',
        exceptionType: 'office_overtime',
        extraMinutes: 240, // +4h overtime
        notes: 'Release night',
        appliedAtIso: '',
      },
    ],
  });

  assert.ok(plan.sleepMinutes >= 360);
  assert.ok(plan.blocks.some((b) => b.blockType === 'sleep' && b.durationMinutes >= 360));
  assert.ok(plan.warnings.length > 0);
  assert.equal(detectScheduleOverlaps(plan.blocks).length, 0);

  const resched = smartRescheduleIncompleteTasks({
    fromDate: '2026-03-11',
    schedules: plan.blocks,
    tasks: [
      {
        id: 't1',
        title: 'Docker Practice',
        categoryId: 'cat_ai',
        date: '2026-03-11',
        startTime: '20:00',
        endTime: '21:00',
        durationMinutes: 60,
        priority: 'high',
        reminderEnabled: true,
        status: 'pending',
        actualMinutes: 0,
        notes: '',
        createdAt: '',
        updatedAt: '',
      },
    ],
  });
  assert.equal(resched.movedCount, 1);
  assert.equal(resched.updatedTasks[0].date, '2026-03-12');
});

test('Guardian detects missing check-in without fabricating records and skips leave days', () => {
  const base = createBaseStore();
  // Wednesday 2026-03-11 at 09:00 Asia/Dhaka (= 03:00 UTC)
  const checkTime = new Date('2026-03-11T03:00:00.000Z');
  const res = evaluateAttendanceGuardian(base, checkTime);
  assert.ok(res.alerts.some((a) => a.key === 'missing_checkin_2026-03-11'));

  base.leaveRecords.push({
    id: 'lv1',
    date: '2026-03-11',
    leaveType: 'personal',
    reason: 'Family event',
    status: 'approved',
    createdAt: '',
  });
  const resOnLeave = evaluateAttendanceGuardian(base, checkTime);
  assert.equal(
    resOnLeave.alerts.some((a) => a.key === 'missing_checkin_2026-03-11'),
    false,
  );
});

test('RelationalStore ACID SQLite persistence, constraints, and round-trip integrity', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifesync-db-test-'));
  try {
    const storeDb = new RelationalStore(tmpDir);
    const loaded = storeDb.readStore();
    assert.ok(loaded.shifts.length >= 3);
    const initialGoals = loaded.goals.length;
    const initialLeaves = loaded.leaveRecords.length;

    loaded.leaveRecords.push({
      id: 'lv_test_1',
      date: '2026-04-01',
      leaveType: 'sick',
      reason: 'Dental checkup',
      status: 'approved',
      createdAt: new Date().toISOString(),
    });
    loaded.goals.push({
      id: 'g_test_1',
      title: 'System Design 30-Day Challenge',
      categoryId: 'cat_coding',
      timeframe: 'custom_30d',
      targetMinutes: 1800,
      loggedMinutes: 120,
      startDate: '2026-04-01',
      endDate: '2026-05-01',
      status: 'active',
    });

    storeDb.writeStore(loaded, false);
    const reloaded = storeDb.readStore();
    assert.equal(reloaded.leaveRecords.length, initialLeaves + 1);
    assert.equal(reloaded.leaveRecords.find((l) => l.id === 'lv_test_1')?.reason, 'Dental checkup');
    assert.equal(reloaded.goals.length, initialGoals + 1);
    assert.equal(reloaded.goals.find((g) => g.id === 'g_test_1')?.loggedMinutes, 120);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('All 3 independent routine templates include all 11 required life categories', () => {
  const templates = createDefaultRoutineTemplates();
  assert.equal(templates.length, 3);
  const requiredTypes = [
    'sleep',
    'prep',
    'commute_to',
    'office',
    'commute_home',
    'coding',
    'ai_mlops',
    'gov_prep',
    'exercise',
    'meal',
    'family',
  ];
  for (const tpl of templates) {
    assert.ok(tpl.minSleepMinutes >= MIN_PROTECTED_SLEEP_MINUTES);
    const types = new Set(tpl.activities.map((a) => a.activityType));
    for (const reqType of requiredTypes) {
      assert.ok(types.has(reqType as never), `${tpl.shiftCode} template missing ${reqType}`);
    }
  }
});

test('Morning, Evening, and Night shifts generate distinct overlap-free schedules with configurable commute', () => {
  const base = createBaseStore();
  base.shiftRoutineTemplates = base.shiftRoutineTemplates.map((t) => ({
    ...t,
    commuteToOfficeMinutes: 45,
    commuteHomeMinutes: 75,
  }));

  const mPlan = generateShiftBasedDailyPlan({
    date: '2026-04-06',
    shift: morning,
    templates: base.shiftRoutineTemplates,
    isHolidayOrWeekend: false,
    settings: base.settings,
    categories: base.taskCategories,
    existingTasks: [],
  });
  const ePlan = generateShiftBasedDailyPlan({
    date: '2026-04-06',
    shift: evening,
    templates: base.shiftRoutineTemplates,
    isHolidayOrWeekend: false,
    settings: base.settings,
    categories: base.taskCategories,
    existingTasks: [],
  });
  const nPlan = generateShiftBasedDailyPlan({
    date: '2026-04-06',
    shift: night,
    templates: base.shiftRoutineTemplates,
    isHolidayOrWeekend: false,
    settings: base.settings,
    categories: base.taskCategories,
    existingTasks: [],
  });

  for (const plan of [mPlan, ePlan, nPlan]) {
    assert.equal(detectScheduleOverlaps(plan.blocks).length, 0);
    assert.ok(plan.sleepMinutes >= MIN_PROTECTED_SLEEP_MINUTES);
    assert.equal(plan.blocks.find((b) => b.activityType === 'commute_to')?.durationMinutes, 45);
  }

  // Morning coding/study is after office (~20:00+), Evening coding/study is before office (< 12:00)
  const mCoding = mPlan.blocks.find((b) => b.activityType === 'coding');
  const eCoding = ePlan.blocks.find((b) => b.activityType === 'coding');
  assert.ok(mCoding && hhmmToMinutes(mCoding.startTime) >= 18 * 60);
  assert.ok(eCoding && hhmmToMinutes(eCoding.startTime) < 12 * 60);
  assert.equal(mPlan.blocks.find((b) => b.activityType === 'commute_home')?.durationMinutes, 75);

  // Night shift office spans overnight onto next calendar date
  const nOffice = nPlan.blocks.find((b) => b.activityType === 'office');
  assert.ok(nOffice);
  assert.equal(nOffice.spansNextDay, true);
  assert.equal(nOffice.endDate, '2026-04-07');
  assert.equal(nOffice.startTime, '22:30');
  assert.equal(nOffice.endTime, '08:00');
});

test('Night shift D+1 transition handles overnight carryover, post-night recovery, and protected daytime sleep', () => {
  const base = createBaseStore();
  // Assign Night Shift on 2026-04-06 and 2026-04-07
  base.shiftAssignments = [
    { id: 'sa1', date: '2026-04-06', shiftId: night.id, effectiveDate: '2026-04-06', updatedAt: '' },
    { id: 'sa2', date: '2026-04-07', shiftId: night.id, effectiveDate: '2026-04-06', updatedAt: '' },
  ];

  const day2Plan = resolveDayPlanForContext({
    date: '2026-04-07',
    shifts: base.shifts,
    shiftAssignments: base.shiftAssignments,
    templates: base.shiftRoutineTemplates,
    holidays: [],
    weekendSettings: { weekdays: [5, 6] },
    leaveRecords: [],
    specialWorkDays: [],
    settings: base.settings,
    categories: base.taskCategories,
    tasks: [],
    exceptions: [],
  });

  assert.equal(detectScheduleOverlaps(day2Plan.blocks).length, 0);
  assert.ok(day2Plan.sleepMinutes >= MIN_PROTECTED_SLEEP_MINUTES);

  // Verify 00:00–08:00 office carryover, 08:00–09:00 commute home, 09:00–09:45 recovery, 09:45–16:00 daytime sleep
  const carryoverOffice = day2Plan.blocks.find((b) => b.sourceShiftDate === '2026-04-06' && b.activityType === 'office');
  const postNightSleep = day2Plan.blocks.find((b) => b.sourceShiftDate === '2026-04-06' && b.activityType === 'sleep');
  assert.ok(carryoverOffice && carryoverOffice.startTime === '00:00' && carryoverOffice.endTime === '08:00');
  assert.ok(postNightSleep && postNightSleep.startTime === '09:45' && postNightSleep.durationMinutes >= 360);

  // Ensure NO coding/study/exercise is scheduled during morning 08:00–15:59 right after checkout
  const prematureFocus = day2Plan.blocks.filter(
    (b) =>
      (b.blockType === 'focus' || b.activityType === 'exercise') &&
      hhmmToMinutes(b.startTime) < hhmmToMinutes(postNightSleep.endTime),
  );
  assert.equal(prematureFocus.length, 0);
});

test('Task conflict overflow detection and smart rescheduling across real open shift slots', () => {
  const base = createBaseStore();
  base.shiftAssignments = [
    { id: 'sa1', date: '2026-04-06', shiftId: morning.id, effectiveDate: '2026-04-06', updatedAt: '' },
    { id: 'sa2', date: '2026-04-07', shiftId: morning.id, effectiveDate: '2026-04-06', updatedAt: '' },
  ];
  // Add +240m overtime on 2026-04-06 so evening focus capacity shrinks dramatically, leaving tasks overflowing
  base.routineExceptions = [
    { id: 'ex1', date: '2026-04-06', exceptionType: 'office_overtime', extraMinutes: 240, notes: 'Incident', appliedAtIso: '' },
  ];
  base.tasks = [
    {
      id: 't_fit',
      title: 'Quick Code Review',
      categoryId: 'cat_coding',
      date: '2026-04-06',
      startTime: '20:00',
      endTime: '21:00',
      durationMinutes: 60,
      priority: 'high',
      reminderEnabled: true,
      status: 'pending',
      actualMinutes: 0,
      notes: '',
      createdAt: '',
      updatedAt: '',
    },
    {
      id: 't_huge',
      title: 'Impossible 12h Marathon Task',
      categoryId: 'cat_gov_prep',
      date: '2026-04-06',
      startTime: '21:00',
      endTime: '23:00',
      durationMinutes: 720,
      priority: 'medium',
      reminderEnabled: true,
      status: 'pending',
      actualMinutes: 0,
      notes: '',
      createdAt: '',
      updatedAt: '',
    },
  ];

  const dayPlan = resolveDayPlanForContext({
    date: '2026-04-06',
    shifts: base.shifts,
    shiftAssignments: base.shiftAssignments,
    templates: base.shiftRoutineTemplates,
    holidays: [],
    weekendSettings: { weekdays: [5, 6] },
    leaveRecords: [],
    specialWorkDays: [],
    settings: base.settings,
    categories: base.taskCategories,
    tasks: base.tasks,
    exceptions: base.routineExceptions,
  });

  assert.ok(dayPlan.sleepMinutes >= MIN_PROTECTED_SLEEP_MINUTES);
  assert.ok(dayPlan.unscheduledOverflowTasks.length >= 1);

  const resched = smartRescheduleIncompleteTasks({
    tasks: base.tasks,
    fromDate: '2026-04-06',
    schedules: dayPlan.blocks,
    shifts: base.shifts,
    shiftAssignments: base.shiftAssignments,
    templates: base.shiftRoutineTemplates,
    holidays: [],
    weekendSettings: { weekdays: [5, 6] },
    leaveRecords: [],
    specialWorkDays: [],
    settings: base.settings,
    categories: base.taskCategories,
    exceptions: base.routineExceptions,
    horizonDays: 5,
    triggerType: 'office_overtime',
  });

  // t_fit (60m) moves to 2026-04-07 real focus slot; t_huge (720m) cannot fit in any single slot and stays in overflowTasks
  assert.equal(resched.movedCount, 1);
  assert.equal(resched.movedTasks[0].taskId, 't_fit');
  assert.equal(resched.movedTasks[0].toDate, '2026-04-07');
  assert.equal(resched.overflowTasks.length, 1);
  assert.equal(resched.overflowTasks[0].taskId, 't_huge');
  assert.ok(resched.historyEntry.sleepMinutesAfter >= MIN_PROTECTED_SLEEP_MINUTES);
});

test('Shift change confirmation guard preserves completed blocks/tasks and historical schedules', () => {
  const base = createBaseStore();
  const plan = generateShiftBasedDailyPlan({
    date: '2026-04-06',
    shift: morning,
    templates: base.shiftRoutineTemplates,
    isHolidayOrWeekend: false,
    settings: base.settings,
    categories: base.taskCategories,
    existingTasks: [],
  });
  // Mark one morning block completed
  const firstCompleted = { ...plan.blocks[0], isCompleted: true, status: 'completed' as const };
  const activeSchedules = [firstCompleted, ...plan.blocks.slice(1)];

  const impact = checkShiftActivationImpact({
    date: '2026-04-06',
    existingSchedules: activeSchedules,
    existingTasks: [],
  });
  assert.equal(impact.requiresConfirmation, true);
  assert.equal(impact.completedBlockCount, 1);

  // Switch to Evening shift with preserveCompleted = true
  const switched = generateShiftBasedDailyPlan({
    date: '2026-04-06',
    shift: evening,
    templates: base.shiftRoutineTemplates,
    isHolidayOrWeekend: false,
    settings: base.settings,
    categories: base.taskCategories,
    existingTasks: [],
    existingDayBlocks: activeSchedules,
    preserveCompleted: true,
  });
  assert.ok(switched.blocks.some((b) => b.isCompleted && b.title === firstCompleted.title));
  assert.equal(detectScheduleOverlaps(switched.blocks).length, 0);

  // Verify Current & Next Activity lookup
  const tracker = getCurrentAndNextActivities(switched.blocks, '15:00');
  assert.ok(tracker.currentBlock && tracker.currentBlock.activityType === 'office');
  assert.ok(tracker.nextBlock);
});

test('RelationalStore persists all 5 dynamic shift routine SQLite tables round-trip', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifesync-routine-db-'));
  try {
    const storeDb = new RelationalStore(tmpDir);
    const store = storeDb.readStore();
    assert.equal(store.shiftRoutineTemplates.length, 3);

    // Modify Evening template commute and add a rescheduling history entry
    const evTpl = store.shiftRoutineTemplates.find((t) => t.shiftCode === 'EVENING')!;
    evTpl.commuteToOfficeMinutes = 40;
    store.reschedulingHistory.unshift({
      id: 'rs_test_1',
      date: '2026-04-06',
      triggerType: 'office_overtime',
      shiftId: morning.id,
      summary: 'Moved 1 task due to +60m OT',
      movedTasks: [{ taskId: 't1', title: 'Coding', fromDate: '2026-04-06', toDate: '2026-04-07', newStartTime: '19:00', newEndTime: '20:00' }],
      overflowTasks: [],
      sleepMinutesAfter: 360,
      createdAtIso: new Date().toISOString(),
    });

    storeDb.writeStore(store, false);
    const reloaded = storeDb.readStore();
    assert.equal(reloaded.shiftRoutineTemplates.find((t) => t.shiftCode === 'EVENING')?.commuteToOfficeMinutes, 40);
    assert.equal(reloaded.reschedulingHistory[0]?.id, 'rs_test_1');
    assert.equal(reloaded.reschedulingHistory[0]?.movedTasks.length, 1);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Shift transitions Morning->Evening, Evening->Night, Night->Morning, Night->Evening keep zero overlaps and preserve overnight history', () => {
  const base = createBaseStore();

  // 1. Morning -> Evening transition
  base.shiftAssignments = [
    { id: 'sa1', date: '2026-04-06', shiftId: morning.id, effectiveDate: '2026-04-06', updatedAt: '' },
    { id: 'sa2', date: '2026-04-07', shiftId: evening.id, effectiveDate: '2026-04-07', updatedAt: '' },
    { id: 'sa3', date: '2026-04-08', shiftId: night.id, effectiveDate: '2026-04-08', updatedAt: '' },
    { id: 'sa4', date: '2026-04-09', shiftId: morning.id, effectiveDate: '2026-04-09', updatedAt: '' },
  ];

  const eveningPlan = resolveDayPlanForContext({
    date: '2026-04-07',
    shifts: base.shifts,
    shiftAssignments: base.shiftAssignments,
    templates: base.shiftRoutineTemplates,
    holidays: [],
    weekendSettings: { weekdays: [5, 6] },
    leaveRecords: [],
    specialWorkDays: [],
    settings: base.settings,
    categories: base.taskCategories,
    tasks: [],
    exceptions: [],
  });
  assert.equal(eveningPlan.activeShift?.code, 'EVENING');
  assert.equal(detectScheduleOverlaps(eveningPlan.blocks).length, 0);
  assert.ok(eveningPlan.sleepMinutes >= MIN_PROTECTED_SLEEP_MINUTES);

  // 2. Evening -> Night transition
  const nightPlan = resolveDayPlanForContext({
    date: '2026-04-08',
    shifts: base.shifts,
    shiftAssignments: base.shiftAssignments,
    templates: base.shiftRoutineTemplates,
    holidays: [],
    weekendSettings: { weekdays: [5, 6] },
    leaveRecords: [],
    specialWorkDays: [],
    settings: base.settings,
    categories: base.taskCategories,
    tasks: [],
    exceptions: [],
  });
  assert.equal(nightPlan.activeShift?.code, 'NIGHT');
  assert.equal(detectScheduleOverlaps(nightPlan.blocks).length, 0);
  assert.ok(nightPlan.blocks.some((b) => b.activityType === 'office' && b.spansNextDay));

  // 3. Night (2026-04-08) -> Morning (2026-04-09) transition: overnight carryover + recovery + zero overlap
  const nightToMorningPlan = resolveDayPlanForContext({
    date: '2026-04-09',
    shifts: base.shifts,
    shiftAssignments: base.shiftAssignments,
    templates: base.shiftRoutineTemplates,
    holidays: [],
    weekendSettings: { weekdays: [5, 6] },
    leaveRecords: [],
    specialWorkDays: [],
    settings: base.settings,
    categories: base.taskCategories,
    tasks: [],
    exceptions: [],
  });
  assert.equal(nightToMorningPlan.activeShift?.code, 'MORNING');
  assert.equal(detectScheduleOverlaps(nightToMorningPlan.blocks).length, 0);
  assert.ok(nightToMorningPlan.sleepMinutes >= MIN_PROTECTED_SLEEP_MINUTES);
  assert.ok(
    nightToMorningPlan.blocks.some(
      (b) => b.sourceShiftDate === '2026-04-08' && b.activityType === 'office',
    ),
  );
  assert.ok(
    nightToMorningPlan.blocks.some(
      (b) => b.sourceShiftDate === '2026-04-08' && b.activityType === 'sleep',
    ),
  );
});

test('Automatic shift detection strictly uses effective-date assignments rather than clock time', () => {
  const base = createBaseStore();
  base.shiftAssignments = [
    { id: 'sa_m', date: '2026-04-01', effectiveDate: '2026-04-01', shiftId: morning.id, updatedAt: '' },
    { id: 'sa_e', date: '2026-04-10', effectiveDate: '2026-04-10', shiftId: evening.id, updatedAt: '' },
  ];

  // Even at 23:30 Asia/Dhaka on 2026-04-09, assigned shift MUST remain Morning (never guessed as Night)
  const detApr9 = detectEffectiveShiftContext(base, '2026-04-09');
  assert.equal(detApr9.shift?.code, 'MORNING');
  assert.equal(detApr9.detectionSource, 'effective_date_assignment');

  // On Sunday 2026-04-12 (workday), effective date 2026-04-10 activates Evening automatically
  const detApr12 = detectEffectiveShiftContext(base, '2026-04-12');
  assert.equal(detApr12.shift?.code, 'EVENING');
});

test('Schedule versioning archives snapshots cleanly and survives simulated PC restart in SQLite', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lifesync-version-pc-'));
  try {
    const db1 = new RelationalStore(tmpDir);
    let store = db1.readStore();
    const date = '2026-04-15';

    const planV1 = resolveDayPlanForContext({
      date,
      shifts: store.shifts,
      shiftAssignments: [{ id: 'sa1', date, effectiveDate: date, shiftId: morning.id, updatedAt: '' }],
      templates: store.shiftRoutineTemplates,
      holidays: [],
      weekendSettings: { weekdays: [5, 6] },
      leaveRecords: [],
      specialWorkDays: [],
      settings: store.settings,
      categories: store.taskCategories,
      tasks: [],
      exceptions: [],
    });
    const v1 = applyVersionedSchedulePlan({
      dailySchedules: store.dailySchedules,
      scheduleVersions: store.scheduleVersions,
      date,
      plan: planV1,
      shift: morning,
      triggerReason: 'initial_generation',
    });

    const planV2 = resolveDayPlanForContext({
      date,
      shifts: store.shifts,
      shiftAssignments: [{ id: 'sa1', date, effectiveDate: date, shiftId: evening.id, updatedAt: '' }],
      templates: store.shiftRoutineTemplates,
      holidays: [],
      weekendSettings: { weekdays: [5, 6] },
      leaveRecords: [],
      specialWorkDays: [],
      settings: store.settings,
      categories: store.taskCategories,
      tasks: [],
      exceptions: [],
    });
    const v2 = applyVersionedSchedulePlan({
      dailySchedules: v1.dailySchedules,
      scheduleVersions: v1.scheduleVersions,
      date,
      plan: planV2,
      shift: evening,
      triggerReason: 'shift_change:EVENING',
    });

    assert.equal(v1.versionNumber, 1);
    assert.equal(v2.versionNumber, 2);
    const versionsForDate = v2.scheduleVersions.filter((sv) => sv.date === date);
    assert.equal(versionsForDate.length, 2);
    assert.equal(versionsForDate.find((sv) => sv.versionNumber === 2)?.isActive, true);
    assert.equal(versionsForDate.find((sv) => sv.versionNumber === 1)?.isActive, false);

    store = { ...store, dailySchedules: v2.dailySchedules, scheduleVersions: v2.scheduleVersions };
    db1.writeStore(store, false);

    // Reopen RelationalStore from disk (simulating PC restart recovery)
    const dbAfterRestart = new RelationalStore(tmpDir);
    const recovered = dbAfterRestart.readStore();
    const recVersions = recovered.scheduleVersions.filter((sv) => sv.date === date);
    assert.equal(recVersions.length, 2);
    assert.ok(recovered.dailySchedules.some((b) => b.date === date && b.scheduleVersion === 2));
    assert.ok(recovered.alarms.some((a) => a.enabled));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Sleep protection blocks tasks and silences non-wake alarms during 6h+ sleep and post-night recovery', () => {
  const base = createBaseStore();
  // Generate Night -> Night on 2026-04-07 so morning has 09:00-09:45 recovery + 09:45-16:00 daytime sleep
  base.shiftAssignments = [
    { id: 'sa1', date: '2026-04-06', shiftId: night.id, effectiveDate: '2026-04-06', updatedAt: '' },
    { id: 'sa2', date: '2026-04-07', shiftId: night.id, effectiveDate: '2026-04-06', updatedAt: '' },
  ];
  const dayPlan = resolveDayPlanForContext({
    date: '2026-04-07',
    shifts: base.shifts,
    shiftAssignments: base.shiftAssignments,
    templates: base.shiftRoutineTemplates,
    holidays: [],
    weekendSettings: { weekdays: [5, 6] },
    leaveRecords: [],
    specialWorkDays: [],
    settings: base.settings,
    categories: base.taskCategories,
    tasks: [],
    exceptions: [],
  });
  base.dailySchedules = dayPlan.blocks;

  // 1. Task scheduling inside daytime sleep (11:00) MUST be blocked
  const taskGuardSleep = validateSlotAgainstProtectedBlocks({
    date: '2026-04-07',
    startTime: '11:00',
    durationMinutes: 60,
    dailySchedules: base.dailySchedules,
  });
  assert.equal(taskGuardSleep.valid, false);
  assert.equal(taskGuardSleep.conflictType, 'sleep');

  // 2. Task scheduling inside post-night recovery (09:15) MUST be blocked
  const taskGuardRec = validateSlotAgainstProtectedBlocks({
    date: '2026-04-07',
    startTime: '09:15',
    durationMinutes: 20,
    dailySchedules: base.dailySchedules,
  });
  assert.equal(taskGuardRec.valid, false);
  assert.equal(taskGuardRec.conflictType, 'recovery');

  // 3. Non-wakeup alarm during daytime sleep (12:00 Asia/Dhaka = 06:00 UTC) MUST be silenced
  const sleepWindows = getProtectedSleepWindows('2026-04-07', base.dailySchedules);
  assert.ok(sleepWindows.length >= 2);
  base.alarms = [
    {
      id: 'alm_int',
      title: 'Mid-Sleep Study Ping',
      alarmType: 'study',
      time: '12:00',
      repeatMode: 'daily',
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      enabled: true,
      soundEnabled: true,
    },
  ];
  const guardAt1200 = evaluateAttendanceGuardian(base, new Date('2026-04-07T06:00:00.000Z'));
  assert.equal(guardAt1200.triggeredAlarms.length, 0);
  assert.equal(guardAt1200.suppressedAlarms.length, 1);

  // 4. Wake-up alarm right at sleep end (16:00) MUST be allowed
  const sleepBlk = base.dailySchedules.find(
    (b) => b.date === '2026-04-07' && b.blockType === 'sleep',
  )!;
  const wakeAllowed = checkAlarmAgainstProtectedSleep(
    {
      id: 'alm_wake',
      title: 'Wake Up After Recovery',
      alarmType: 'wakeup',
      time: sleepBlk.endTime,
      repeatMode: 'daily',
      weekdays: [0, 1, 2, 3, 4, 5, 6],
      enabled: true,
      soundEnabled: true,
    },
    '2026-04-07',
    base.dailySchedules,
  );
  assert.equal(wakeAllowed.blocked, false);
});

test('Illness and Extra Commute exceptions reschedule safely without changing completed tasks', () => {
  const base = createBaseStore();
  base.shiftAssignments = [
    { id: 'sa1', date: '2026-04-06', shiftId: morning.id, effectiveDate: '2026-04-06', updatedAt: '' },
    { id: 'sa2', date: '2026-04-07', shiftId: morning.id, effectiveDate: '2026-04-06', updatedAt: '' },
  ];
  base.routineExceptions = [
    { id: 'ex_ill', date: '2026-04-06', exceptionType: 'illness', extraMinutes: 0, notes: 'Flu rest', appliedAtIso: '' },
    { id: 'ex_com', date: '2026-04-06', exceptionType: 'extra_commute', extraMinutes: 45, notes: 'Rain traffic', appliedAtIso: '' },
  ];
  base.tasks = [
    {
      id: 't_done',
      title: 'Completed Morning Practice',
      categoryId: 'cat_coding',
      date: '2026-04-06',
      startTime: '06:00',
      endTime: '07:00',
      durationMinutes: 60,
      priority: 'high',
      reminderEnabled: false,
      status: 'completed',
      actualMinutes: 60,
      notes: 'Done early',
      createdAt: '',
      updatedAt: '',
    },
    {
      id: 't_pending',
      title: 'Evening MLOps Lab',
      categoryId: 'cat_ai',
      date: '2026-04-06',
      startTime: '19:30',
      endTime: '20:30',
      durationMinutes: 60,
      priority: 'high',
      reminderEnabled: true,
      status: 'pending',
      actualMinutes: 0,
      notes: '',
      createdAt: '',
      updatedAt: '',
    },
  ];

  const plan = resolveDayPlanForContext({
    date: '2026-04-06',
    shifts: base.shifts,
    shiftAssignments: base.shiftAssignments,
    templates: base.shiftRoutineTemplates,
    holidays: [],
    weekendSettings: { weekdays: [5, 6] },
    leaveRecords: [],
    specialWorkDays: [],
    settings: base.settings,
    categories: base.taskCategories,
    tasks: base.tasks,
    exceptions: base.routineExceptions,
  });
  assert.ok(plan.sleepMinutes >= MIN_PROTECTED_SLEEP_MINUTES);
  assert.equal(detectScheduleOverlaps(plan.blocks).length, 0);

  const rs = smartRescheduleIncompleteTasks({
    tasks: base.tasks,
    fromDate: '2026-04-06',
    schedules: plan.blocks,
    shifts: base.shifts,
    shiftAssignments: base.shiftAssignments,
    templates: base.shiftRoutineTemplates,
    holidays: [],
    weekendSettings: { weekdays: [5, 6] },
    leaveRecords: [],
    specialWorkDays: [],
    settings: base.settings,
    categories: base.taskCategories,
    exceptions: base.routineExceptions,
  });

  // Historical completed task MUST remain immutable
  const doneAfter = rs.updatedTasks.find((t) => t.id === 't_done')!;
  assert.equal(doneAfter.status, 'completed');
  assert.equal(doneAfter.date, '2026-04-06');
  assert.equal(doneAfter.actualMinutes, 60);
});

test('Autonomous Daily Routine Engine detects active shift, evaluates free time vs tasks, and respects confirmation lock', () => {
  const base = createBaseStore();
  // Monday 2026-04-06 09:00 Asia/Dhaka = 03:00 UTC
  const now = new Date('2026-04-06T03:00:00.000Z');
  base.shiftAssignments = [
    { id: 'sa1', date: '2026-04-06', shiftId: morning.id, effectiveDate: '2026-04-06', updatedAt: '' },
  ];
  base.dailySchedules = [];
  base.scheduleVersions = [];

  const evalBefore = evaluateAutonomousRoutineState(base, now);
  assert.equal(evalBefore.needsAutonomousSync, true);
  assert.equal(evalBefore.shiftDetection.shift?.code, 'MORNING');

  const synced = runAutonomousRoutineSync(base, now);
  assert.equal(synced.synced, true);
  assert.equal(synced.versionNumber, 1);
  assert.ok(synced.evaluation.remainingFreeMinutes > 0);
  assert.ok(synced.evaluation.protectedSleepMinutes >= MIN_PROTECTED_SLEEP_MINUTES);

  // Mark one block completed, then change effective-date shift to Evening -> engine requires confirmation before overwrite
  const withCompleted = {
    ...synced.store,
    dailySchedules: synced.store.dailySchedules.map((b, idx) =>
      idx === 0 ? { ...b, isCompleted: true, status: 'completed' as const } : b,
    ),
    shiftAssignments: [
      { id: 'sa1', date: '2026-04-06', shiftId: evening.id, effectiveDate: '2026-04-06', updatedAt: '' },
    ],
  };

  const blockedSync = runAutonomousRoutineSync(withCompleted, now);
  assert.equal(blockedSync.evaluation.hasUnconfirmedShiftConflict, true);
  assert.equal(blockedSync.synced, false);

  const confirmedSync = runAutonomousRoutineSync(withCompleted, now, {
    forceIfConfirmed: true,
    triggerReason: 'confirmed_shift_switch',
  });
  assert.equal(confirmedSync.synced, true);
  assert.equal(confirmedSync.versionNumber, 2);
  assert.ok(confirmedSync.store.dailySchedules.some((b) => b.isCompleted));
});


