import type {
  AttendanceRecord,
  AttendanceStatus,
  BreakRecord,
  FinePolicy,
  Holiday,
  LeaveRecord,
  OvertimePolicy,
  Shift,
  ShiftAssignment,
  SpecialWorkDay,
  WeekendSettings,
} from '../types/lifesync.ts';
import {
  dhakaDateAndTimeToIso,
  getDhakaDateStr,
  getMonthDateList,
  getWeekdayOfDateStr,
  minutesBetweenIso,
} from '../utils/dhakaTime.ts';

export function getShiftWindowForDate(dateStr: string, shift: Shift) {
  const scheduledStartIso = dhakaDateAndTimeToIso(dateStr, shift.startTime, 0);
  const scheduledEndIso = dhakaDateAndTimeToIso(
    dateStr,
    shift.endTime,
    shift.isOvernight ? 1 : 0,
  );
  return { scheduledStartIso, scheduledEndIso };
}

export function resolveShiftForDate(
  dateStr: string,
  shifts: Shift[],
  assignments: ShiftAssignment[],
  defaultShiftId: string,
): Shift {
  const assigned = assignments.find((a) => a.date === dateStr);
  if (assigned) {
    const found = shifts.find((s) => s.id === assigned.shiftId);
    if (found) return found;
  }
  // Effective-date fallback: find most recent assignment with effectiveDate <= dateStr
  const effectiveMatches = assignments
    .filter((a) => a.effectiveDate && a.effectiveDate <= dateStr)
    .sort((a, b) => (b.effectiveDate ?? '').localeCompare(a.effectiveDate ?? ''));
  if (effectiveMatches.length > 0) {
    const found = shifts.find((s) => s.id === effectiveMatches[0].shiftId);
    if (found) return found;
  }
  return shifts.find((s) => s.id === defaultShiftId) ?? shifts[0];
}

export function isDateHolidayOrWeekend(
  dateStr: string,
  holidays: Holiday[],
  weekendSettings: WeekendSettings,
  leaveRecords: LeaveRecord[] = [],
  specialWorkDays: SpecialWorkDay[] = [],
): {
  isHoliday: boolean;
  isWeekend: boolean;
  isLeave: boolean;
  isSpecialWorkDay: boolean;
  holiday?: Holiday;
  leave?: LeaveRecord;
  specialWorkDay?: SpecialWorkDay;
} {
  const holiday = holidays.find((h) => h.date === dateStr);
  const weekday = getWeekdayOfDateStr(dateStr);
  const isWeekend = weekendSettings.weekdays.includes(weekday);
  const leave = leaveRecords.find((l) => l.date === dateStr && l.status !== 'cancelled');
  const specialWorkDay = specialWorkDays.find((s) => s.date === dateStr);
  return {
    isHoliday: Boolean(holiday) && !specialWorkDay,
    isWeekend: isWeekend && !specialWorkDay,
    isLeave: Boolean(leave),
    isSpecialWorkDay: Boolean(specialWorkDay),
    holiday,
    leave,
    specialWorkDay,
  };
}

export function calculateAttendanceMetrics(params: {
  date: string;
  shift: Shift;
  checkInIso: string | null;
  checkOutIso: string | null;
  breakRecords: BreakRecord[];
  overrideBreakMinutes?: number | null;
  explicitStatus?: AttendanceStatus;
  overtimePolicy?: OvertimePolicy;
  isSpecialWorkDay?: boolean;
  nowIso?: string;
}): Pick<
  AttendanceRecord,
  | 'scheduledStartIso'
  | 'scheduledEndIso'
  | 'status'
  | 'lateMinutes'
  | 'earlyDepartureMinutes'
  | 'breakMinutes'
  | 'grossMinutes'
  | 'netWorkingMinutes'
  | 'expectedNetMinutes'
  | 'overtimeMinutes'
  | 'deficitMinutes'
  | 'isFinalized'
> {
  const { scheduledStartIso, scheduledEndIso } = getShiftWindowForDate(params.date, params.shift);
  const expectedNetMinutes = params.shift.expectedNetMinutes;

  const loggedBreakMinutes = params.breakRecords.reduce((acc, b) => acc + b.durationMinutes, 0);
  const breakMinutes =
    params.overrideBreakMinutes !== undefined && params.overrideBreakMinutes !== null
      ? params.overrideBreakMinutes
      : params.breakRecords.length > 0
        ? loggedBreakMinutes
        : params.shift.breakMinutes;

  if (
    params.explicitStatus === 'holiday' ||
    params.explicitStatus === 'weekend' ||
    params.explicitStatus === 'leave' ||
    params.explicitStatus === 'absent'
  ) {
    return {
      scheduledStartIso,
      scheduledEndIso,
      status: params.explicitStatus,
      lateMinutes: 0,
      earlyDepartureMinutes: 0,
      breakMinutes: 0,
      grossMinutes: 0,
      netWorkingMinutes: 0,
      expectedNetMinutes:
        params.explicitStatus === 'leave' ||
        params.explicitStatus === 'holiday' ||
        params.explicitStatus === 'weekend'
          ? 0
          : expectedNetMinutes,
      overtimeMinutes: 0,
      deficitMinutes: params.explicitStatus === 'absent' ? expectedNetMinutes : 0,
      isFinalized: true,
    };
  }

  let lateMinutes = 0;
  if (params.checkInIso) {
    const rawLate = Math.round(
      (new Date(params.checkInIso).getTime() - new Date(scheduledStartIso).getTime()) / 60000,
    );
    if (rawLate > params.shift.graceMinutes) {
      lateMinutes = rawLate;
    }
  }

  if (params.checkInIso && !params.checkOutIso) {
    const nowIso = params.nowIso ?? new Date().toISOString();
    const isPastScheduledEnd =
      new Date(nowIso).getTime() > new Date(scheduledEndIso).getTime() + 60 * 60000;
    return {
      scheduledStartIso,
      scheduledEndIso,
      status: isPastScheduledEnd ? 'missing_checkout' : lateMinutes > 0 ? 'late' : 'present',
      lateMinutes,
      earlyDepartureMinutes: 0,
      breakMinutes: loggedBreakMinutes,
      grossMinutes: 0,
      netWorkingMinutes: 0,
      expectedNetMinutes,
      overtimeMinutes: 0,
      deficitMinutes: 0,
      isFinalized: false,
    };
  }

  if (!params.checkInIso && params.checkOutIso) {
    return {
      scheduledStartIso,
      scheduledEndIso,
      status: 'missing_checkin',
      lateMinutes: 0,
      earlyDepartureMinutes: 0,
      breakMinutes,
      grossMinutes: 0,
      netWorkingMinutes: 0,
      expectedNetMinutes,
      overtimeMinutes: 0,
      deficitMinutes: expectedNetMinutes,
      isFinalized: false,
    };
  }

  if (!params.checkInIso && !params.checkOutIso) {
    return {
      scheduledStartIso,
      scheduledEndIso,
      status: 'absent',
      lateMinutes: 0,
      earlyDepartureMinutes: 0,
      breakMinutes: 0,
      grossMinutes: 0,
      netWorkingMinutes: 0,
      expectedNetMinutes,
      overtimeMinutes: 0,
      deficitMinutes: expectedNetMinutes,
      isFinalized: false,
    };
  }

  // Both checkInIso and checkOutIso present
  const checkIn = params.checkInIso!;
  const checkOut = params.checkOutIso!;
  const grossMinutes = minutesBetweenIso(checkIn, checkOut);
  const netWorkingMinutes = Math.max(0, grossMinutes - breakMinutes);

  const earlyDepartureMinutes = Math.max(
    0,
    Math.round((new Date(scheduledEndIso).getTime() - new Date(checkOut).getTime()) / 60000),
  );

  const otThreshold = params.overtimePolicy?.enabled
    ? params.overtimePolicy.minThresholdMinutes
    : 0;
  const rawOvertime = params.isSpecialWorkDay
    ? netWorkingMinutes
    : Math.max(0, netWorkingMinutes - expectedNetMinutes);
  const overtimeMinutes = rawOvertime >= otThreshold ? rawOvertime : 0;
  const deficitMinutes = params.isSpecialWorkDay
    ? 0
    : Math.max(0, expectedNetMinutes - netWorkingMinutes);

  const status: AttendanceStatus = lateMinutes > 0 ? 'late' : 'present';

  return {
    scheduledStartIso,
    scheduledEndIso,
    status,
    lateMinutes,
    earlyDepartureMinutes,
    breakMinutes,
    grossMinutes,
    netWorkingMinutes,
    expectedNetMinutes,
    overtimeMinutes,
    deficitMinutes,
    isFinalized: true,
  };
}

export interface IntegrityIssue {
  id: string;
  date: string;
  issueType:
    | 'missing_checkout'
    | 'missing_checkin'
    | 'unlogged_past_workday'
    | 'invalid_sequence'
    | 'unconfirmed_day';
  severity: 'high' | 'medium' | 'low';
  description: string;
}

export function runMonthlyReconciliation(params: {
  year: number;
  month1Based: number;
  records: AttendanceRecord[];
  holidays: Holiday[];
  weekendSettings: WeekendSettings;
  leaveRecords: LeaveRecord[];
  specialWorkDays: SpecialWorkDay[];
  todayStr?: string;
}): IntegrityIssue[] {
  const today = params.todayStr ?? getDhakaDateStr();
  const dates = getMonthDateList(params.year, params.month1Based);
  const issues: IntegrityIssue[] = [];

  for (const d of dates) {
    if (d >= today) continue;
    const rec = params.records.find((r) => r.date === d);
    const dayMeta = isDateHolidayOrWeekend(
      d,
      params.holidays,
      params.weekendSettings,
      params.leaveRecords,
      params.specialWorkDays,
    );

    if (rec) {
      if (rec.checkInIso && !rec.checkOutIso) {
        issues.push({
          id: `iss_noout_${d}`,
          date: d,
          issueType: 'missing_checkout',
          severity: 'high',
          description: `Checked in on ${d} without a recorded Check-Out.`,
        });
      } else if (!rec.checkInIso && rec.checkOutIso) {
        issues.push({
          id: `iss_noin_${d}`,
          date: d,
          issueType: 'missing_checkin',
          severity: 'high',
          description: `Checked out on ${d} without a recorded Check-In.`,
        });
      } else if (
        rec.checkInIso &&
        rec.checkOutIso &&
        new Date(rec.checkOutIso).getTime() <= new Date(rec.checkInIso).getTime()
      ) {
        issues.push({
          id: `iss_seq_${d}`,
          date: d,
          issueType: 'invalid_sequence',
          severity: 'high',
          description: `Check-out timestamp is earlier than or equal to check-in on ${d}.`,
        });
      } else if (
        (rec.status === 'present' || rec.status === 'late') &&
        !rec.dailyConfirmed
      ) {
        issues.push({
          id: `iss_conf_${d}`,
          date: d,
          issueType: 'unconfirmed_day',
          severity: 'low',
          description: `Completed attendance on ${d} awaiting your daily confirmation.`,
        });
      }
    } else if (!dayMeta.isHoliday && !dayMeta.isWeekend && !dayMeta.isLeave) {
      issues.push({
        id: `iss_unlogged_${d}`,
        date: d,
        issueType: 'unlogged_past_workday',
        severity: 'medium',
        description: `Working day ${d} has no check-in, leave, or holiday record.`,
      });
    }
  }

  return issues;
}

export interface MonthlyAttendanceSummary {
  monthKey: string;
  totalCalendarDays: number;
  totalWorkingDays: number;
  totalPresentDays: number;
  totalAbsentDays: number;
  totalLeaveDays: number;
  totalHolidayOrWeekendDays: number;
  totalSpecialWorkDays: number;
  totalLateDays: number;
  totalLateMinutes: number;
  totalEarlyDepartureMinutes: number;
  totalOvertimeMinutes: number;
  totalExpectedMinutes: number;
  totalActualMinutes: number;
  totalDeficitMinutes: number;
  missingCheckInCount: number;
  missingCheckOutCount: number;
  fines: {
    isConfigured: boolean;
    currency: string;
    lateFine: number;
    missingFine: number;
    deficitFine: number;
    absentFine: number;
    totalEstimatedFine: number;
  };
}

export function computeMonthlyAttendanceSummary(params: {
  year: number;
  month1Based: number;
  records: AttendanceRecord[];
  shifts: Shift[];
  assignments: ShiftAssignment[];
  holidays: Holiday[];
  weekendSettings: WeekendSettings;
  leaveRecords?: LeaveRecord[];
  specialWorkDays?: SpecialWorkDay[];
  defaultShiftId: string;
  finePolicy: FinePolicy;
}): MonthlyAttendanceSummary {
  const todayStr = getDhakaDateStr();
  const dates = getMonthDateList(params.year, params.month1Based);
  const monthKey = `${params.year}-${String(params.month1Based).padStart(2, '0')}`;
  const leaves = params.leaveRecords ?? [];
  const specials = params.specialWorkDays ?? [];

  let totalWorkingDays = 0;
  let totalPresentDays = 0;
  let totalAbsentDays = 0;
  let totalLeaveDays = 0;
  let totalHolidayOrWeekendDays = 0;
  let totalSpecialWorkDays = 0;
  let totalLateDays = 0;
  let totalLateMinutes = 0;
  let totalEarlyDepartureMinutes = 0;
  let totalOvertimeMinutes = 0;
  let totalExpectedMinutes = 0;
  let totalActualMinutes = 0;
  let totalDeficitMinutes = 0;
  let missingCheckInCount = 0;
  let missingCheckOutCount = 0;

  for (const dateStr of dates) {
    const rec = params.records.find((r) => r.date === dateStr);
    const { isHoliday, isWeekend, isLeave, isSpecialWorkDay } = isDateHolidayOrWeekend(
      dateStr,
      params.holidays,
      params.weekendSettings,
      leaves,
      specials,
    );
    const shift = resolveShiftForDate(
      dateStr,
      params.shifts,
      params.assignments,
      params.defaultShiftId,
    );

    if (isSpecialWorkDay) totalSpecialWorkDays++;

    if (rec) {
      if (rec.status === 'holiday' || rec.status === 'weekend') {
        totalHolidayOrWeekendDays++;
        continue;
      }
      if (rec.status === 'leave' || isLeave) {
        totalLeaveDays++;
        continue;
      }

      totalWorkingDays++;
      totalExpectedMinutes += isSpecialWorkDay ? 0 : rec.expectedNetMinutes;

      if (rec.status === 'present' || rec.status === 'late') {
        totalPresentDays++;
      } else if (rec.status === 'absent') {
        totalAbsentDays++;
      }

      if (rec.lateMinutes > 0 || rec.status === 'late') {
        totalLateDays++;
        totalLateMinutes += rec.lateMinutes;
      }

      if (rec.status === 'missing_checkin' || (!rec.checkInIso && rec.checkOutIso)) {
        missingCheckInCount++;
      }
      if (
        rec.status === 'missing_checkout' ||
        (rec.checkInIso && !rec.checkOutIso && dateStr < todayStr)
      ) {
        missingCheckOutCount++;
      }

      totalEarlyDepartureMinutes += rec.earlyDepartureMinutes;
      totalOvertimeMinutes += rec.overtimeMinutes;
      totalActualMinutes += rec.netWorkingMinutes;
      totalDeficitMinutes += rec.deficitMinutes;
    } else {
      if (isLeave) {
        totalLeaveDays++;
      } else if (isHoliday || isWeekend) {
        totalHolidayOrWeekendDays++;
      } else if (dateStr <= todayStr) {
        totalWorkingDays++;
        totalExpectedMinutes += shift.expectedNetMinutes;
        if (dateStr < todayStr) {
          totalAbsentDays++;
          totalDeficitMinutes += shift.expectedNetMinutes;
        }
      }
    }
  }

  const fp = params.finePolicy;
  let lateFine = 0;
  let missingFine = 0;
  let deficitFine = 0;
  let absentFine = 0;

  if (fp.isConfigured) {
    lateFine = totalLateMinutes * fp.latePerMinuteRate;
    if (fp.flatLateAfterMinutes > 0 && fp.flatLateAmount > 0) {
      const flatCount = params.records.filter(
        (r) => r.date.startsWith(monthKey) && r.lateMinutes >= fp.flatLateAfterMinutes,
      ).length;
      lateFine += flatCount * fp.flatLateAmount;
    }
    missingFine =
      missingCheckInCount * fp.missingCheckInPenalty +
      missingCheckOutCount * fp.missingCheckOutPenalty;
    deficitFine = (totalDeficitMinutes / 60) * fp.deficitPerHourRate;
    absentFine = totalAbsentDays * fp.absentDayPenalty;
  }

  return {
    monthKey,
    totalCalendarDays: dates.length,
    totalWorkingDays,
    totalPresentDays,
    totalAbsentDays,
    totalLeaveDays,
    totalHolidayOrWeekendDays,
    totalSpecialWorkDays,
    totalLateDays,
    totalLateMinutes,
    totalEarlyDepartureMinutes,
    totalOvertimeMinutes,
    totalExpectedMinutes,
    totalActualMinutes,
    totalDeficitMinutes,
    missingCheckInCount,
    missingCheckOutCount,
    fines: {
      isConfigured: fp.isConfigured,
      currency: fp.currency,
      lateFine: Math.round(lateFine * 100) / 100,
      missingFine: Math.round(missingFine * 100) / 100,
      deficitFine: Math.round(deficitFine * 100) / 100,
      absentFine: Math.round(absentFine * 100) / 100,
      totalEstimatedFine:
        Math.round((lateFine + missingFine + deficitFine + absentFine) * 100) / 100,
    },
  };
}
