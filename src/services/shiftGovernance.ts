import type { Shift, ShiftAssignment } from '../types/lifesync.ts';
import { addDaysToDateStr, getDhakaDateStr, getDhakaParts } from '../utils/dhakaTime.ts';

export interface DepartmentRecord {
  id: string;
  code: string;
  name: string;
  description: string;
  createdAt: string;
}

export interface EmployeeRecord {
  id: string;
  employeeCode: string;
  fullName: string;
  email: string;
  departmentId: string;
  designation: string;
  defaultShiftId: string;
  status: string;
  createdAt: string;
  updatedAt: string;
}

export interface MonthlyShiftAssignment {
  id: string;
  employeeId: string;
  monthKey: string; // YYYY-MM
  shiftId: string;
  assignedBy: string;
  assignedAt: string;
  updatedBy: string;
  updatedAt: string;
  notes: string;
}

export interface TemporaryShiftChange {
  id: string;
  employeeId: string;
  originalShiftId: string;
  temporaryShiftId: string;
  startDate: string; // YYYY-MM-DD
  endDate: string;   // YYYY-MM-DD
  reason: string;
  approvedBy: string;
  status: 'active' | 'cancelled' | 'completed';
  createdAt: string;
  updatedAt: string;
}

export interface ShiftChangeAuditEntry {
  id: string;
  changeType: 'MONTHLY_ASSIGNED' | 'MONTHLY_UPDATED' | 'MONTHLY_LOCKED_BLOCKED' | 'TEMP_CREATED' | 'TEMP_CANCELLED';
  employeeId: string;
  monthKey: string | null;
  startDate: string | null;
  endDate: string | null;
  originalShiftId: string | null;
  newShiftId: string | null;
  actor: string;
  reason: string;
  createdAt: string;
}

export interface GeneratedReportRecord {
  id: string;
  reportType:
    | 'daily'
    | 'weekly'
    | 'monthly'
    | 'employee'
    | 'shift'
    | 'late'
    | 'overtime'
    | 'temporary_shifts'
    | 'breaks_leaves';
  periodKey: string;
  format: 'pdf' | 'xlsx';
  fileName: string;
  filePath: string;
  fileSizeBytes: number;
  recordCount: number;
  generatedBy: string;
  generatedAt: string;
  summaryJson: string;
}

export interface EffectiveShiftResolution {
  dateStr: string;
  effectiveShift: Shift;
  source: 'temporary' | 'monthly' | 'legacy_assignment' | 'default';
  regularMonthlyShift: Shift | null;
  activeTempChange: TemporaryShiftChange | null;
  remainingTempDays: number;
}

/**
 * Checks whether a regular monthly shift assignment for `monthKey` (YYYY-MM)
 * is open right now according to Asia/Dhaka date:
 * Rule: Regular monthly shift assignments can ONLY be created or modified
 * from the 1st through the 5th day of that month.
 */
export function evaluateMonthlyAssignmentWindow(
  monthKey: string,
  nowDate: Date = new Date(),
): {
  isOpen: boolean;
  currentDhakaDate: string;
  currentMonthKey: string;
  dayOfMonth: number;
  reason: string;
} {
  const parts = getDhakaParts(nowDate);
  const currentMonthKey = `${parts.year}-${String(parts.month).padStart(2, '0')}`;
  const currentDhakaDate = getDhakaDateStr(nowDate);
  const dayOfMonth = parts.day;

  if (monthKey !== currentMonthKey) {
    if (monthKey < currentMonthKey) {
      return {
        isOpen: false,
        currentDhakaDate,
        currentMonthKey,
        dayOfMonth,
        reason: `Regular monthly assignment for ${monthKey} is permanently locked (past month).`,
      };
    }
    return {
      isOpen: false,
      currentDhakaDate,
      currentMonthKey,
      dayOfMonth,
      reason: `Regular assignment for ${monthKey} will open from ${monthKey}-01 through ${monthKey}-05 (Asia/Dhaka).`,
    };
  }

  if (dayOfMonth < 1 || dayOfMonth > 5) {
    return {
      isOpen: false,
      currentDhakaDate,
      currentMonthKey,
      dayOfMonth,
      reason: `Regular monthly shift assignment for ${monthKey} is LOCKED after day 5 (today is day ${dayOfMonth} in Asia/Dhaka). Use Temporary Shift Change for mid-month adjustments.`,
    };
  }

  return {
    isOpen: true,
    currentDhakaDate,
    currentMonthKey,
    dayOfMonth,
    reason: `Assignment window is OPEN for ${monthKey} (day ${dayOfMonth} of 1–5 window).`,
  };
}

/**
 * Checks if a candidate temporary shift date range overlaps any existing ACTIVE temporary shift change
 * for the same employee. Inclusive date comparison: [startDate, endDate].
 */
export function findOverlappingTemporaryChange(params: {
  employeeId: string;
  startDate: string;
  endDate: string;
  existingChanges: TemporaryShiftChange[];
  excludeId?: string;
}): TemporaryShiftChange | null {
  for (const tc of params.existingChanges) {
    if (tc.status !== 'active') continue;
    if (tc.employeeId !== params.employeeId) continue;
    if (params.excludeId && tc.id === params.excludeId) continue;
    if (params.startDate <= tc.endDate && tc.startDate <= params.endDate) {
      return tc;
    }
  }
  return null;
}

/**
 * Calculates inclusive remaining days for an active temporary shift change relative to `todayStr`.
 */
export function computeRemainingTempDays(
  tempChange: TemporaryShiftChange,
  todayStr: string,
): number {
  if (tempChange.status !== 'active') return 0;
  if (todayStr > tempChange.endDate) return 0;
  const start = todayStr > tempChange.startDate ? todayStr : tempChange.startDate;
  let count = 0;
  let cursor = start;
  while (cursor <= tempChange.endDate && count < 400) {
    count++;
    cursor = addDaysToDateStr(cursor, 1);
  }
  return count;
}

/**
 * Resolves the effective shift for a given date with strict priority:
 *  1. Active approved Temporary Shift Change covering `dateStr`
 *  2. Regular Monthly Shift Assignment for `dateStr.slice(0, 7)`
 *  3. Existing legacy daily shift assignment / defaultShiftId
 */
export function resolveEffectiveShift(params: {
  dateStr: string;
  employeeId?: string;
  shifts: Shift[];
  monthlyAssignments: MonthlyShiftAssignment[];
  temporaryChanges: TemporaryShiftChange[];
  dailyAssignments: ShiftAssignment[];
  defaultShiftId: string;
}): EffectiveShiftResolution {
  const {
    dateStr,
    employeeId = 'emp_primary',
    shifts,
    monthlyAssignments,
    temporaryChanges,
    dailyAssignments,
    defaultShiftId,
  } = params;

  const monthKey = dateStr.slice(0, 7);
  const monthlyRow =
    monthlyAssignments.find((m) => m.employeeId === employeeId && m.monthKey === monthKey) ??
    monthlyAssignments.find((m) => m.monthKey === monthKey) ??
    null;

  const regularMonthlyShift = monthlyRow
    ? shifts.find((s) => s.id === monthlyRow.shiftId) ?? null
    : null;

  // Priority 1: Active temporary shift change covering dateStr
  const activeTempChange =
    temporaryChanges.find(
      (t) =>
        t.status === 'active' &&
        (t.employeeId === employeeId || !employeeId) &&
        t.startDate <= dateStr &&
        dateStr <= t.endDate,
    ) ?? null;

  if (activeTempChange) {
    const tempShift = shifts.find((s) => s.id === activeTempChange.temporaryShiftId);
    if (tempShift) {
      return {
        dateStr,
        effectiveShift: tempShift,
        source: 'temporary',
        regularMonthlyShift,
        activeTempChange,
        remainingTempDays: computeRemainingTempDays(activeTempChange, dateStr),
      };
    }
  }

  // Priority 2: Regular monthly shift assignment
  if (regularMonthlyShift) {
    return {
      dateStr,
      effectiveShift: regularMonthlyShift,
      source: 'monthly',
      regularMonthlyShift,
      activeTempChange: null,
      remainingTempDays: 0,
    };
  }

  // Priority 3: Legacy daily assignment (preserves existing roster)
  const legacyExact = dailyAssignments.find((a) => a.date === dateStr);
  if (legacyExact) {
    const found = shifts.find((s) => s.id === legacyExact.shiftId);
    if (found) {
      return {
        dateStr,
        effectiveShift: found,
        source: 'legacy_assignment',
        regularMonthlyShift: null,
        activeTempChange: null,
        remainingTempDays: 0,
      };
    }
  }

  const effectiveMatches = dailyAssignments
    .filter((a) => a.effectiveDate && a.effectiveDate <= dateStr)
    .sort((a, b) => (b.effectiveDate ?? '').localeCompare(a.effectiveDate ?? ''));
  if (effectiveMatches.length > 0) {
    const found = shifts.find((s) => s.id === effectiveMatches[0].shiftId);
    if (found) {
      return {
        dateStr,
        effectiveShift: found,
        source: 'legacy_assignment',
        regularMonthlyShift: null,
        activeTempChange: null,
        remainingTempDays: 0,
      };
    }
  }

  const fallback = shifts.find((s) => s.id === defaultShiftId) ?? shifts[0];
  return {
    dateStr,
    effectiveShift: fallback,
    source: 'default',
    regularMonthlyShift: null,
    activeTempChange: null,
    remainingTempDays: 0,
  };
}
