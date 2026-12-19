import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Coffee,
  Download,
  Home,
  Laptop,
  LogIn,
  LogOut,
  Moon,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Timer,
} from 'lucide-react';
import { useLifeSync } from '../../context/LifeSyncContext.tsx';
import {
  computeMonthlyAttendanceSummary,
  getShiftWindowForDate,
  isDateHolidayOrWeekend,
  resolveShiftForDate,
} from '../../services/attendanceEngine.ts';
import {
  getCurrentAndNextActivities,
  type ShiftActivationImpact,
} from '../../services/plannerEngine.ts';
import { evaluateShiftAndTimeManagement } from '../../services/shiftScheduler.ts';
import {
  formatDhakaClock,
  formatDhakaLongDate,
  formatDhakaPartsHHMM,
  formatDuration,
  formatHHMM12h,
  formatIsoToDhaka12h,
  getDhakaDateStr,
  getDhakaGreeting,
  getDhakaParts,
  minutesBetweenIso,
} from '../../utils/dhakaTime.ts';
import { apiRequest, resolveApiUrl } from '../../utils/apiClient.ts';
import { CorrectionModal } from '../CorrectionModal.tsx';
import { ShiftConfirmDialog } from '../ShiftConfirmDialog.tsx';
import { StatusLabel } from '../StatusLabel.tsx';

export const DashboardModule: React.FC = () => {
  const {
    store,
    now,
    guardian,
    autonomous,
    syncAutonomousRoutine,
    checkIn,
    checkOut,
    confirmDailyAttendance,
    startBreak,
    endBreak,
    triggerImHome,
    recordPcEvent,
    setActiveModule,
    activateShiftRoutine,
  } = useLifeSync();

  const today = getDhakaDateStr(now);
  const { year, month } = getDhakaParts(now);
  const { isHoliday, isWeekend, isLeave, isSpecialWorkDay, holiday, leave, specialWorkDay } =
    isDateHolidayOrWeekend(
      today,
      store.holidays,
      store.weekendSettings,
      store.leaveRecords,
      store.specialWorkDays,
    );

  const assignedShift = specialWorkDay
    ? store.shifts.find((s) => s.id === specialWorkDay.shiftId) ??
      resolveShiftForDate(
        today,
        store.shifts,
        store.shiftAssignments,
        store.settings.defaultShiftId,
      )
    : resolveShiftForDate(
        today,
        store.shifts,
        store.shiftAssignments,
        store.settings.defaultShiftId,
      );

  const [selectedShiftId, setSelectedShiftId] = useState(assignedShift.id);
  useEffect(() => {
    setSelectedShiftId(assignedShift.id);
  }, [assignedShift.id]);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [showCorrectModal, setShowCorrectModal] = useState(false);
  const [pendingShiftConfirm, setPendingShiftConfirm] = useState<{
    shiftId: string;
    shiftName: string;
    impact: ShiftActivationImpact;
  } | null>(null);

  interface DashboardGovSnapshot {
    todayEffective: {
      source: 'temporary' | 'monthly' | 'legacy_assignment' | 'default';
      effectiveShift: { id: string; name: string; startTime: string; endTime: string; isOvernight: boolean };
      regularMonthlyShift: { id: string; name: string } | null;
      activeTempChange: {
        startDate: string;
        endDate: string;
        reason: string;
        remainingDays: number;
      } | null;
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
  const [govSnap, setGovSnap] = useState<DashboardGovSnapshot | null>(null);

  // Authoritative live Shift Detection, Check-In Gate & Automatic Time Management state
  const shiftState = useMemo(
    () => evaluateShiftAndTimeManagement(store, now, selectedShiftId),
    [store, now, selectedShiftId],
  );
  const recentAttendanceHistory = useMemo(
    () =>
      [...store.attendanceRecords]
        .sort((a, b) => b.date.localeCompare(a.date))
        .slice(0, 7),
    [store.attendanceRecords],
  );

  useEffect(() => {
    let active = true;
    apiRequest<DashboardGovSnapshot>('/api/shift-governance/overview')
      .then((res) => {
        if (active && res.ok && res.data) setGovSnap(res.data);
      })
      .catch(() => {
        // keep last snapshot
      });
    return () => {
      active = false;
    };
  }, [store.attendanceRecords.length, store.lastUpdatedIso, selectedShiftId]);

  // Check active overnight shift from yesterday if today has no record yet
  const openOvernightRecord = store.attendanceRecords.find(
    (r) => r.date !== today && r.checkInIso && !r.checkOutIso,
  );
  const todayRecord = store.attendanceRecords.find((r) => r.date === today);
  const activeRecord = todayRecord ?? openOvernightRecord;

  const activeShift = activeRecord
    ? store.shifts.find((s) => s.id === activeRecord.shiftId) ?? assignedShift
    : store.shifts.find((s) => s.id === selectedShiftId) ?? assignedShift;

  const { scheduledStartIso, scheduledEndIso } = getShiftWindowForDate(
    activeRecord?.date ?? today,
    activeShift,
  );

  const activeBreak = store.breakRecords.find(
    (b) => activeRecord && b.attendanceId === activeRecord.id && !b.endIso,
  );
  const todayBreaks = activeRecord
    ? store.breakRecords.filter((b) => b.attendanceId === activeRecord.id)
    : [];
  const loggedBreakMinutes = todayBreaks.reduce(
    (sum, b) =>
      sum + (b.endIso ? b.durationMinutes : minutesBetweenIso(b.startIso, now.toISOString())),
    0,
  );

  const isCheckedIn = Boolean(activeRecord?.checkInIso);
  const isCheckedOut = Boolean(activeRecord?.checkOutIso);

  // Live working metrics while checked in
  const liveGrossMinutes =
    isCheckedIn && activeRecord?.checkInIso
      ? isCheckedOut && activeRecord.checkOutIso
        ? activeRecord.grossMinutes
        : minutesBetweenIso(activeRecord.checkInIso, now.toISOString())
      : 0;

  const liveNetMinutes =
    isCheckedIn
      ? isCheckedOut && activeRecord
        ? activeRecord.netWorkingMinutes
        : Math.max(0, liveGrossMinutes - loggedBreakMinutes)
      : 0;

  const remainingOfficeMinutes =
    isCheckedIn && !isCheckedOut
      ? Math.max(0, Math.round((new Date(scheduledEndIso).getTime() - now.getTime()) / 60000))
      : 0;

  const liveOvertimeMinutes =
    isCheckedIn
      ? isCheckedOut && activeRecord
        ? activeRecord.overtimeMinutes
        : Math.max(0, liveNetMinutes - activeShift.expectedNetMinutes)
      : 0;

  const progressPct = Math.min(
    100,
    Math.round((liveNetMinutes / Math.max(1, activeShift.expectedNetMinutes)) * 100),
  );

  // Home Arrival Trigger state
  const activeCommute = store.commuteRecords.find((c) => c.status === 'active');
  const commuteRemainingMin = activeCommute
    ? Math.max(
        0,
        Math.round((new Date(activeCommute.estimatedArrivalIso).getTime() - now.getTime()) / 60000),
      )
    : 0;

  // Running live focus session
  const runningFocus = store.focusSessions.find((f) => f.status === 'running');
  const runningFocusMinutes = runningFocus
    ? Math.max(0, minutesBetweenIso(runningFocus.startedAtIso, now.toISOString()))
    : 0;

  // Today's personal life schedule & tasks
  const todayBlocks = store.dailySchedules
    .filter((b) => b.date === today)
    .sort((a, b) => a.startTime.localeCompare(b.startTime));
  const { currentBlock, nextBlock, remainingMinutes } = useMemo(
    () => getCurrentAndNextActivities(todayBlocks, formatDhakaPartsHHMM(now)),
    [todayBlocks, now],
  );
  const todayTasks = store.tasks.filter((t) => t.date === today);
  const completedTasksCount = todayTasks.filter((t) => t.status === 'completed').length;
  const nextTask = todayTasks.find((t) => t.status === 'pending' || t.status === 'in_progress');
  const nextAlarm = store.alarms.find((a) => a.enabled);

  // Monthly analytics & Life Progress Score
  const monthlySummary = useMemo(
    () =>
      computeMonthlyAttendanceSummary({
        year,
        month1Based: month,
        records: store.attendanceRecords,
        shifts: store.shifts,
        assignments: store.shiftAssignments,
        holidays: store.holidays,
        weekendSettings: store.weekendSettings,
        leaveRecords: store.leaveRecords,
        specialWorkDays: store.specialWorkDays,
        defaultShiftId: store.settings.defaultShiftId,
        finePolicy: store.settings.finePolicy,
      }),
    [year, month, store],
  );

  const attendanceRate =
    monthlySummary.totalWorkingDays > 0
      ? Math.round((monthlySummary.totalPresentDays / monthlySummary.totalWorkingDays) * 100)
      : 100;

  const allCompletedTasks = store.tasks.filter((t) => t.status === 'completed').length;
  const totalTasks = store.tasks.length;
  const taskCompletionPct = totalTasks > 0 ? Math.round((allCompletedTasks / totalTasks) * 100) : 0;

  const sleepBlockToday = todayBlocks.find((b) => b.blockType === 'sleep');
  const sleepMinutesPlanned = sleepBlockToday?.durationMinutes ?? store.settings.sleepTargetMinutes;
  const sleepProtected = sleepMinutesPlanned >= 360;

  const activeGoals = store.goals.filter((g) => g.status === 'active');
  const goalCompletionPct =
    activeGoals.length > 0
      ? Math.min(
          100,
          Math.round(
            (activeGoals.reduce((s, g) => s + g.loggedMinutes, 0) /
              Math.max(
                1,
                activeGoals.reduce((s, g) => s + g.targetMinutes, 0),
              )) *
              100,
          ),
        )
      : 100;

  const lifeProgressScore = Math.round(
    attendanceRate * 0.4 + taskCompletionPct * 0.3 + goalCompletionPct * 0.2 + (sleepProtected ? 10 : 0),
  );

  const pendingCorrectionsCount = store.attendanceCorrections.filter(
    (c) => c.approvalStatus === 'pending',
  ).length;
  const latestPcEvent = store.pcEvents[0];

  const handleCheckIn = async () => {
    setActionError(null);
    if (!shiftState.canCheckIn) {
      setActionError(
        shiftState.checkInDisabledReason || 'Check-in is locked until your assigned shift starts.',
      );
      return;
    }
    setBusyAction('checkin');
    try {
      await checkIn(selectedShiftId);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Check-in failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCheckOut = async () => {
    setActionError(null);
    setBusyAction('checkout');
    try {
      await checkOut();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Check-out failed');
    } finally {
      setBusyAction(null);
    }
  };

  const handleShiftSwitch = async (newShiftId: string, confirmReplaceActive?: boolean) => {
    const res = await activateShiftRoutine({
      startDate: today,
      endDate: today,
      shiftId: newShiftId,
      reason: 'Switched on Dashboard',
      confirmReplaceActive,
    });
    if (res.requiresConfirmation) {
      const target = store.shifts.find((s) => s.id === newShiftId);
      setPendingShiftConfirm({
        shiftId: newShiftId,
        shiftName: target?.name ?? newShiftId,
        impact: res.impact,
      });
      return;
    }
    setPendingShiftConfirm(null);
    setSelectedShiftId(newShiftId);
  };

  return (
    <div className="space-y-6">
      {/* Top Greeting & Live Dhaka Clock */}
      <section className="flex flex-col md:flex-row md:items-end justify-between gap-4 pb-5 border-b border-slate-200 dark:border-slate-800">
        <div>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {formatDhakaLongDate(today)} · Asia/Dhaka
          </p>
          <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-white mt-1">
            {getDhakaGreeting(now)}
          </h2>
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600 dark:text-slate-300 mt-2">
            {isLeave ? (
              <span>On Leave ({leave?.leaveType}): {leave?.reason}</span>
            ) : isSpecialWorkDay ? (
              <span>
                Special Duty ({specialWorkDay?.overtimeMultiplier}x OT): {specialWorkDay?.reason}
              </span>
            ) : isHoliday ? (
              <span>Holiday Mode: {holiday?.name}</span>
            ) : isWeekend ? (
              <span>Configured Weekend · Personal Schedule Active</span>
            ) : (
              <span>Assigned Shift: {activeShift.name}</span>
            )}
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">
              {formatHHMM12h(activeShift.startTime)} – {formatHHMM12h(activeShift.endTime)}
            </span>
            {activeShift.isOvernight && (
              <>
                <span aria-hidden="true">·</span>
                <span>Overnight Shift</span>
              </>
            )}
          </div>
        </div>

        <div className="flex flex-col items-start md:items-end">
          <div className="text-3xl sm:text-4xl font-bold font-mono tabular-nums tracking-tight text-slate-900 dark:text-white">
            {formatDhakaClock(now)}
          </div>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            Grace: {activeShift.graceMinutes}m · Target: {formatDuration(activeShift.expectedNetMinutes)} · Life Score: {lifeProgressScore}/100
          </p>
        </div>
      </section>

      {/* Attendance Guardian Alert Strip */}
      {guardian.alerts.length > 0 && (
        <section className="space-y-2">
          {guardian.alerts.map((al) => (
            <div
              key={al.key}
              className={`p-3.5 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                al.severity === 'alert'
                  ? 'bg-rose-50 dark:bg-rose-950/30 border-rose-200 dark:border-rose-900 text-rose-900 dark:text-rose-100'
                  : al.severity === 'warning'
                    ? 'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900 text-amber-900 dark:text-amber-100'
                    : 'bg-sky-50 dark:bg-sky-950/30 border-sky-200 dark:border-sky-900 text-sky-900 dark:text-sky-100'
              }`}
            >
              <div className="flex items-start gap-3">
                <ShieldAlert className="w-5 h-5 shrink-0 mt-0.5" />
                <div>
                  <p className="text-sm font-semibold">{al.title}</p>
                  <p className="text-xs opacity-90 mt-0.5">{al.message}</p>
                </div>
              </div>
              {al.actionTarget === 'attendance' && (
                <button
                  type="button"
                  onClick={() => setActiveModule('attendance')}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 whitespace-nowrap shrink-0"
                >
                  Review Records
                </button>
              )}
              {al.actionTarget === 'checkin' && shiftState.canCheckIn && (
                <button
                  type="button"
                  onClick={handleCheckIn}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg bg-rose-600 text-white hover:bg-rose-700 whitespace-nowrap shrink-0"
                >
                  Check In Now
                </button>
              )}
            </div>
          ))}
        </section>
      )}

      {/* Smart Daily Briefing & Command Center Strip */}
      <section className="bg-slate-50/80 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1 text-xs text-slate-600 dark:text-slate-300">
          <p className="font-semibold text-sm text-slate-900 dark:text-white">
            Smart Daily Briefing
          </p>
          <p className="tabular-nums">
            {todayTasks.length - completedTasksCount} open tasks today ·{' '}
            {activeGoals.length} active goals ({goalCompletionPct}% progress) ·{' '}
            {pendingCorrectionsCount > 0
              ? `${pendingCorrectionsCount} pending correction review(s)`
              : 'All audit entries reviewed'}
            {activeShift.code === 'NIGHT'
              ? ` · Night shift daytime recovery (${store.settings.nightRecoveryMinutes}m) active`
              : ''}
          </p>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            Last PC Guardian check:{' '}
            {latestPcEvent
              ? `${latestPcEvent.eventType} at ${formatIsoToDhaka12h(latestPcEvent.timestampIso)}`
              : 'None recorded yet'}{' '}
            (Reminders only — PC boot never fabricates attendance)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {runningFocus ? (
            <button
              type="button"
              onClick={() => setActiveModule('time')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-emerald-600 text-white"
            >
              <Timer className="w-3.5 h-3.5" />
              <span className="font-mono tabular-nums">
                Focus: {runningFocus.title} ({runningFocusMinutes}m)
              </span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setActiveModule('time')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <Play className="w-3.5 h-3.5 text-blue-600" />
              <span>Start Focus Timer</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => recordPcEvent('unlock', 'Manual PC unlock guardian verification')}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Laptop className="w-3.5 h-3.5" />
            <span>Run PC Guardian Check</span>
          </button>
        </div>
      </section>

      {/* Autonomous Daily Routine Engine Telemetry */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <ShieldCheck className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Autonomous Daily Routine Engine · Schedule v{autonomous.activeVersionNumber || 1}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {autonomous.nextRecommendedAction}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={async () => {
                setBusyAction('autosync');
                try {
                  await syncAutonomousRoutine(autonomous.hasUnconfirmedShiftConflict);
                } finally {
                  setBusyAction(null);
                }
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>
                {autonomous.hasUnconfirmedShiftConflict ? 'Confirm & Sync Shift' : 'Sync Routine'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveModule('planner')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <span>View Versions ({autonomous.archivedVersionCount})</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs">
          <div>
            <p className="text-slate-500 dark:text-slate-400">Effective-Date Detection</p>
            <p className="font-semibold text-slate-900 dark:text-white mt-0.5">
              {autonomous.shiftDetection.shift?.name ?? 'Off-Day / Personal'}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              {autonomous.shiftDetection.sourceLabel}
            </p>
          </div>

          <div>
            <p className="text-slate-500 dark:text-slate-400">Remaining Free Time vs Tasks</p>
            <p className="font-semibold font-mono tabular-nums text-slate-900 dark:text-white mt-0.5">
              {formatDuration(autonomous.remainingFreeMinutes)} free / {autonomous.remainingTasks.length} task(s)
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              {autonomous.capacityDeficitMinutes > 0
                ? `${formatDuration(autonomous.capacityDeficitMinutes)} exceeds today's free slots`
                : `${formatDuration(autonomous.remainingTaskMinutes)} pending task load`}
            </p>
          </div>

          <div>
            <p className="text-slate-500 dark:text-slate-400">Sleep &amp; Rest Guard</p>
            <p className="font-semibold text-emerald-700 dark:text-emerald-400 mt-0.5 tabular-nums">
              6h+ Protected ({formatDuration(autonomous.protectedSleepMinutes)})
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              {autonomous.restNeededNow ? 'Rest / wind-down window active' : 'Tasks & alarms locked inside sleep'}
            </p>
          </div>

          <div>
            <p className="text-slate-500 dark:text-slate-400">Rest &amp; Recovery Guidance</p>
            <p className="font-medium text-slate-800 dark:text-slate-200 mt-0.5">
              {autonomous.restReason}
            </p>
          </div>
        </div>
      </section>

      {/* Main Focal Section: Smart Attendance Command Center */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-6">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              <h3 className="text-lg font-semibold text-slate-900 dark:text-white">
                Today&apos;s Office Attendance
              </h3>
              {activeRecord ? (
                <StatusLabel status={activeRecord.status} />
              ) : isLeave ? (
                <StatusLabel status="leave" />
              ) : isHoliday ? (
                <StatusLabel status="holiday" />
              ) : isWeekend ? (
                <StatusLabel status="weekend" />
              ) : (
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Awaiting Check-In
                </span>
              )}
            </div>

            {!isCheckedIn && (
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <label className="text-xs font-medium text-slate-600 dark:text-slate-400">
                  Confirm Shift:
                </label>
                <select
                  value={selectedShiftId}
                  onChange={(e) => handleShiftSwitch(e.target.value)}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                >
                  {store.shifts.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({formatHHMM12h(s.startTime)} – {formatHHMM12h(s.endTime)})
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>

          {/* Primary Check-In / Check-Out Action Buttons */}
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={!shiftState.canCheckIn || busyAction !== null}
              title={shiftState.checkInDisabledReason ?? 'Check in for your active shift'}
              onClick={handleCheckIn}
              className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-lg font-semibold text-sm bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
            >
              <LogIn className="w-4 h-4" />
              <span>
                {isCheckedIn
                  ? 'CHECKED IN'
                  : shiftState.shiftStatus === 'before_shift'
                    ? `LOCKED (${shiftState.countdownToStartFormatted})`
                    : shiftState.shiftStatus === 'completed'
                      ? 'COMPLETED'
                      : 'CHECK IN'}
              </span>
            </button>

            <button
              type="button"
              disabled={!shiftState.canCheckOut || busyAction !== null}
              onClick={handleCheckOut}
              className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-lg font-semibold text-sm bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
            >
              <LogOut className="w-4 h-4" />
              <span>{isCheckedOut ? 'CHECKED OUT' : 'CHECK OUT'}</span>
            </button>

            {isCheckedIn && !isCheckedOut && (
              <button
                type="button"
                onClick={() => (activeBreak ? endBreak() : startBreak())}
                className={`inline-flex items-center gap-2 px-4 py-3 rounded-lg font-medium text-sm border transition-colors whitespace-nowrap shrink-0 ${
                  activeBreak
                    ? 'border-amber-500 text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/30'
                    : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                <Coffee className="w-4 h-4" />
                <span>{activeBreak ? 'End Break' : 'Start Break'}</span>
              </button>
            )}

            {activeRecord && isCheckedOut && !activeRecord.dailyConfirmed && (
              <button
                type="button"
                onClick={() => confirmDailyAttendance(activeRecord.date)}
                className="inline-flex items-center gap-1.5 px-3.5 py-3 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white whitespace-nowrap shrink-0"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>Confirm Day</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setShowCorrectModal(true)}
              className="px-3.5 py-3 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              Manual Correction
            </button>
          </div>
        </div>

        {/* Inline Server Validation Error */}
        {actionError && (
          <div className="p-3 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/30 text-xs text-rose-800 dark:text-rose-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{actionError}</span>
          </div>
        )}

        {/* Automatic Time Management & Next Shift Countdown Strip */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 text-xs">
          <div>
            <p className="text-slate-500 dark:text-slate-400">Shift Lifecycle Status</p>
            <p className="font-semibold text-slate-900 dark:text-white mt-0.5">
              {shiftState.shiftStatusLabel}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              {shiftState.checkInDisabledReason ?? 'Shift start reached — check-in button is active.'}
            </p>
          </div>
          <div>
            <p className="text-slate-500 dark:text-slate-400">Automatic Time Management</p>
            <p
              className={`font-semibold mt-0.5 ${
                shiftState.timeManagement.isActive
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-amber-700 dark:text-amber-400'
              }`}
            >
              {shiftState.timeManagement.label}
              {shiftState.timeManagement.sinceIso
                ? ` · ${shiftState.timeManagement.elapsedFormatted}`
                : ''}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              {shiftState.timeManagement.reason}
            </p>
          </div>
          <div>
            <p className="text-slate-500 dark:text-slate-400">
              {shiftState.shiftStatus === 'before_shift' ? 'Countdown to Shift Start' : 'Next Shift Countdown'}
            </p>
            <p className="font-mono font-bold text-base tabular-nums text-blue-700 dark:text-blue-400 mt-0.5">
              {shiftState.nextShiftWindow ? shiftState.countdownToNextFormatted : '—'}
            </p>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
              {shiftState.nextShiftWindow
                ? `${shiftState.nextShiftWindow.shift.name} · ${shiftState.nextShiftWindow.date} at ${formatHHMM12h(shiftState.nextShiftWindow.shift.startTime)}`
                : 'No upcoming shift scheduled'}
            </p>
          </div>
        </div>

        {/* Attendance Telemetry Grid */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 pt-4 border-t border-slate-200 dark:border-slate-800">
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">Scheduled Check-In</p>
            <p className="text-base font-semibold font-mono tabular-nums mt-1">
              {formatIsoToDhaka12h(scheduledStartIso)}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">Actual Check-In</p>
            <p className="text-base font-semibold font-mono tabular-nums mt-1">
              {formatIsoToDhaka12h(activeRecord?.checkInIso)}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">Expected Check-Out</p>
            <p className="text-base font-semibold font-mono tabular-nums mt-1">
              {formatIsoToDhaka12h(scheduledEndIso)}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">Late Minutes</p>
            <p
              className={`text-base font-semibold font-mono tabular-nums mt-1 ${
                (activeRecord?.lateMinutes ?? 0) > 0
                  ? 'text-amber-600 dark:text-amber-400'
                  : 'text-emerald-600 dark:text-emerald-400'
              }`}
            >
              {activeRecord?.lateMinutes ?? 0}m
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {isCheckedOut ? 'Net Worked' : 'Remaining Shift'}
            </p>
            <p className="text-base font-semibold font-mono tabular-nums mt-1">
              {isCheckedOut
                ? formatDuration(activeRecord?.netWorkingMinutes ?? 0)
                : isCheckedIn
                  ? formatDuration(remainingOfficeMinutes)
                  : formatDuration(activeShift.expectedNetMinutes)}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500 dark:text-slate-400">Break / Overtime</p>
            <p className="text-base font-semibold font-mono tabular-nums mt-1">
              {activeRecord?.breakMinutes ?? loggedBreakMinutes}m / +{formatDuration(liveOvertimeMinutes)}
            </p>
          </div>
        </div>

        {/* Working-Hour Progress Bar */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 tabular-nums">
            <span>
              Working-hour progress ({formatDuration(liveNetMinutes)} / {formatDuration(activeShift.expectedNetMinutes)})
            </span>
            <span className="font-mono font-medium">{progressPct}%</span>
          </div>
          <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className="h-full bg-blue-600 transition-all duration-300"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        </div>
      </section>

      {/* Shift Governance, Working Hours & Latest Report Status Panel */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Shift Governance &amp; Report Status
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Priority: Active Temporary Shift Change → Regular Monthly Assignment (1st–5th lock) → Roster Default
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setActiveModule('shifts')}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Manage Shifts
            </button>
            <button
              type="button"
              onClick={() => setActiveModule('reports')}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Reports Hub
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 text-xs pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="p-3 rounded-lg bg-slate-50/70 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800">
            <p className="text-slate-500 dark:text-slate-400">Current Effective Shift</p>
            <p className="font-semibold text-sm text-slate-900 dark:text-white mt-0.5">
              {govSnap?.todayEffective.effectiveShift.name ?? activeShift.name}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5 uppercase font-mono">
              Source: {govSnap?.todayEffective.source ?? 'roster'}
            </p>
          </div>

          <div className="p-3 rounded-lg bg-slate-50/70 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800">
            <p className="text-slate-500 dark:text-slate-400">Regular Monthly Shift</p>
            <p className="font-semibold text-sm text-slate-900 dark:text-white mt-0.5">
              {govSnap?.todayEffective.regularMonthlyShift?.name ?? 'Roster / Default'}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {govSnap?.todayEffective.regularMonthlyShift ? 'Locked after day 5' : 'Set on days 1–5'}
            </p>
          </div>

          <div className="p-3 rounded-lg bg-slate-50/70 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800">
            <p className="text-slate-500 dark:text-slate-400">Temporary Shift Status</p>
            <p
              className={`font-semibold text-sm mt-0.5 ${
                govSnap?.todayEffective.activeTempChange
                  ? 'text-amber-700 dark:text-amber-400'
                  : 'text-slate-900 dark:text-white'
              }`}
            >
              {govSnap?.todayEffective.activeTempChange ? 'ACTIVE' : 'None Active'}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {govSnap?.todayEffective.activeTempChange
                ? `${govSnap.todayEffective.remainingTempDays} day(s) remaining`
                : 'Regular schedule active'}
            </p>
          </div>

          <div className="p-3 rounded-lg bg-slate-50/70 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800">
            <p className="text-slate-500 dark:text-slate-400">Temp Shift Dates</p>
            <p className="font-mono font-semibold text-xs text-slate-900 dark:text-white mt-1 tabular-nums">
              {govSnap?.todayEffective.activeTempChange
                ? `${govSnap.todayEffective.activeTempChange.startDate} → ${govSnap.todayEffective.activeTempChange.endDate}`
                : '—'}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5 truncate">
              {govSnap?.todayEffective.activeTempChange?.reason ?? 'No active override'}
            </p>
          </div>

          <div className="p-3 rounded-lg bg-slate-50/70 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800">
            <p className="text-slate-500 dark:text-slate-400">Next Shift Info</p>
            <p className="font-semibold text-sm text-slate-900 dark:text-white mt-0.5">
              {govSnap?.shiftLifecycle.nextShiftWindow?.shift.name ??
                shiftState.nextShiftWindow?.shift.name ??
                '—'}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5 font-mono tabular-nums">
              {govSnap?.shiftLifecycle.nextShiftWindow
                ? `${govSnap.shiftLifecycle.nextShiftWindow.date} · ${formatHHMM12h(govSnap.shiftLifecycle.nextShiftWindow.shift.startTime)}`
                : shiftState.nextShiftWindow
                  ? `${shiftState.nextShiftWindow.date} · ${formatHHMM12h(shiftState.nextShiftWindow.shift.startTime)}`
                  : 'None scheduled'}
            </p>
          </div>

          <div className="p-3 rounded-lg bg-slate-50/70 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800">
            <p className="text-slate-500 dark:text-slate-400">Attendance Status</p>
            <p className="font-semibold text-sm uppercase text-slate-900 dark:text-white mt-0.5">
              {activeRecord?.status ?? govSnap?.attendanceSummary.todayStatus ?? 'Pending'}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {shiftState.isOnDuty ? 'Currently checked in' : shiftState.shiftStatusLabel}
            </p>
          </div>

          <div className="p-3 rounded-lg bg-slate-50/70 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800">
            <p className="text-slate-500 dark:text-slate-400">Daily Working Hours</p>
            <p className="font-mono font-bold text-base text-slate-900 dark:text-white mt-0.5 tabular-nums">
              {formatDuration(
                isCheckedIn
                  ? liveNetMinutes
                  : (govSnap?.attendanceSummary.dailyWorkingMinutes ?? 0),
              )}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">Target: {formatDuration(activeShift.expectedNetMinutes)}</p>
          </div>

          <div className="p-3 rounded-lg bg-slate-50/70 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800">
            <p className="text-slate-500 dark:text-slate-400">Monthly Working Hours</p>
            <p className="font-mono font-bold text-base text-slate-900 dark:text-white mt-0.5 tabular-nums">
              {formatDuration(
                govSnap?.attendanceSummary.monthlyWorkingMinutes ?? monthlySummary.totalActualMinutes,
              )}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
              {govSnap?.attendanceSummary.monthlyRecordsCount ?? monthlySummary.totalPresentDays} record(s) this month
            </p>
          </div>

          <div className="p-3 rounded-lg bg-slate-50/70 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800">
            <p className="text-slate-500 dark:text-slate-400">Latest PDF Report</p>
            {govSnap?.latestReports.pdf ? (
              <>
                <p className="font-semibold text-xs text-blue-700 dark:text-blue-400 mt-0.5 uppercase">
                  {govSnap.latestReports.pdf.reportType}
                </p>
                <div className="flex items-center justify-between gap-2 mt-1">
                  <span className="text-[11px] text-slate-500 font-mono truncate">
                    {formatIsoToDhaka12h(govSnap.latestReports.pdf.generatedAt)}
                  </span>
                  <a
                    href={resolveApiUrl(`/api/reports/download/${encodeURIComponent(govSnap.latestReports.pdf.id)}`)}
                    className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-blue-700 dark:text-blue-300 hover:underline shrink-0"
                  >
                    <Download className="w-3 h-3" />
                    <span>PDF</span>
                  </a>
                </div>
              </>
            ) : (
              <p className="text-xs text-slate-500 mt-1">Generating soon</p>
            )}
          </div>

          <div className="p-3 rounded-lg bg-slate-50/70 dark:bg-slate-950/60 border border-slate-200/70 dark:border-slate-800">
            <p className="text-slate-500 dark:text-slate-400">Latest Excel Report</p>
            {govSnap?.latestReports.xlsx ? (
              <>
                <p className="font-semibold text-xs text-emerald-700 dark:text-emerald-400 mt-0.5 uppercase">
                  {govSnap.latestReports.xlsx.reportType}
                </p>
                <div className="flex items-center justify-between gap-2 mt-1">
                  <span className="text-[11px] text-slate-500 font-mono truncate">
                    {formatIsoToDhaka12h(govSnap.latestReports.xlsx.generatedAt)}
                  </span>
                  <a
                    href={resolveApiUrl(`/api/reports/download/${encodeURIComponent(govSnap.latestReports.xlsx.id)}`)}
                    className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 hover:underline shrink-0"
                  >
                    <Download className="w-3 h-3" />
                    <span>XLSX</span>
                  </a>
                </div>
              </>
            ) : (
              <p className="text-xs text-slate-500 mt-1">Generating soon</p>
            )}
          </div>
        </div>
      </section>

      {/* Home Arrival Trigger Banner (Active after Check-Out) */}
      {activeCommute && (
        <section className="bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <div className="w-10 h-10 rounded-lg bg-indigo-600 text-white flex items-center justify-center shrink-0">
              <Home className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Home Arrival Trigger · Commute Countdown Active
              </h3>
              <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 tabular-nums">
                Estimated arrival: {formatIsoToDhaka12h(activeCommute.estimatedArrivalIso)} ·{' '}
                {commuteRemainingMin > 0
                  ? `${commuteRemainingMin}m remaining (${activeCommute.durationMinutes}m commute)`
                  : 'Countdown completed — ready to start personal schedule'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => triggerImHome(activeCommute.id)}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold whitespace-nowrap shrink-0"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>I&apos;m Home</span>
          </button>
        </section>
      )}

      {/* 4-Column Analytics Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Monthly Attendance Rate</p>
          <p className="text-2xl font-bold font-mono tabular-nums mt-1">{attendanceRate}%</p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            {monthlySummary.totalPresentDays} present · {monthlySummary.totalLateDays} late · {monthlySummary.totalLeaveDays} leave
          </p>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Working-Hour Deficit</p>
          <p className="text-2xl font-bold font-mono tabular-nums mt-1">
            {formatDuration(monthlySummary.totalDeficitMinutes)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            Overtime: +{formatDuration(monthlySummary.totalOvertimeMinutes)}
          </p>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Task Completion</p>
          <p className="text-2xl font-bold font-mono tabular-nums mt-1">{taskCompletionPct}%</p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            {allCompletedTasks} of {totalTasks} personal tasks done
          </p>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <p className="text-xs text-slate-500 dark:text-slate-400">Sleep Target</p>
          <p className="text-2xl font-bold font-mono tabular-nums mt-1">
            {formatDuration(sleepMinutesPlanned)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
            {sleepProtected ? '6h Sleep Protected' : 'Below 6h target'}
          </p>
        </div>
      </section>

      {/* Personal Life & Today's Schedule Split */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Today's Shift-Adapted Timeline */}
        <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Today&apos;s Shift-Adapted Schedule
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {currentBlock
                  ? `Now: ${currentBlock.title} (${formatDuration(remainingMinutes)} left)`
                  : `Built around ${isHoliday || isWeekend || isLeave ? 'Personal Day' : activeShift.name}`}
                {nextBlock ? ` · Next: ${nextBlock.title} at ${nextBlock.startTime}` : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActiveModule('planner')}
              className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
            >
              <span>Open Routine Dashboard</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {todayBlocks.length === 0 ? (
            <div className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
              No schedule blocks generated for today yet. Visit Daily Planner to generate.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800">
              {todayBlocks.slice(0, 7).map((blk) => (
                <div key={blk.id} className="py-2.5 flex items-center justify-between gap-4">
                  <div className="flex items-center gap-4 min-w-0">
                    <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 w-28 shrink-0">
                      {blk.startTime} – {blk.endTime}
                    </span>
                    <span className="text-sm font-medium text-slate-900 dark:text-slate-100 truncate">
                      {blk.title}
                    </span>
                  </div>
                  <span className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums shrink-0">
                    {formatDuration(blk.durationMinutes)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Next Task, Upcoming Alarm & Daily Progress */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-5">
          <div>
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Next Personal Task</p>
            {nextTask ? (
              <div className="mt-1.5">
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  {nextTask.title}
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                  {nextTask.startTime} – {nextTask.endTime} · {nextTask.priority} priority
                </p>
              </div>
            ) : (
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
                No pending tasks scheduled for today.
              </p>
            )}
          </div>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800">
            <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Upcoming Alarm</p>
            {nextAlarm ? (
              <div className="mt-1.5 flex items-center justify-between">
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    {nextAlarm.title}
                  </p>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Repeats {nextAlarm.repeatMode}
                  </p>
                </div>
                <span className="text-base font-mono font-semibold tabular-nums text-blue-600 dark:text-blue-400">
                  {formatHHMM12h(nextAlarm.time)}
                </span>
              </div>
            ) : (
              <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">All alarms disabled</p>
            )}
          </div>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800">
            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span>Today&apos;s Task Progress</span>
              <span className="font-mono tabular-nums">
                {completedTasksCount}/{todayTasks.length}
              </span>
            </div>
            <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 mt-2 overflow-hidden">
              <div
                className="h-full bg-emerald-600"
                style={{
                  width: `${todayTasks.length ? Math.round((completedTasksCount / todayTasks.length) * 100) : 0}%`,
                }}
              />
            </div>
            <div className="flex items-center gap-2 mt-3 text-xs text-slate-500 dark:text-slate-400">
              {!activeCommute && (
                <button
                  type="button"
                  onClick={() => triggerImHome()}
                  className="inline-flex items-center gap-1.5 text-indigo-600 dark:text-indigo-400 font-medium hover:underline"
                >
                  <Moon className="w-3.5 h-3.5" />
                  <span>Activate Evening Personal Schedule</span>
                </button>
              )}
              {guardian.alerts.some((a) => a.severity === 'alert') && (
                <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400">
                  <AlertTriangle className="w-3.5 h-3.5" />
                  <span>Action needed</span>
                </span>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* Recent Attendance History */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Recent Attendance History
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Latest records in Asia/Dhaka timezone (protected audit history)
            </p>
          </div>
          <button
            type="button"
            onClick={() => setActiveModule('reports')}
            className="inline-flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
          >
            <span>Daily / Weekly / Monthly Reports</span>
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
        {recentAttendanceHistory.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400">
            No attendance records recorded yet. Check in when your shift starts to begin tracking.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="py-2 pr-3">Date</th>
                  <th className="py-2 pr-3">Shift</th>
                  <th className="py-2 pr-3">Check In</th>
                  <th className="py-2 pr-3">Check Out</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3 text-right">Late / Early</th>
                  <th className="py-2 pr-3 text-right">Worked</th>
                  <th className="py-2 text-right">OT</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {recentAttendanceHistory.map((rec) => {
                  const recShift = store.shifts.find((s) => s.id === rec.shiftId);
                  return (
                    <tr key={rec.id}>
                      <td className="py-2.5 pr-3 font-mono tabular-nums whitespace-nowrap">{rec.date}</td>
                      <td className="py-2.5 pr-3 whitespace-nowrap">{recShift?.name ?? rec.shiftId}</td>
                      <td className="py-2.5 pr-3 font-mono tabular-nums whitespace-nowrap">
                        {formatIsoToDhaka12h(rec.checkInIso)}
                      </td>
                      <td className="py-2.5 pr-3 font-mono tabular-nums whitespace-nowrap">
                        {formatIsoToDhaka12h(rec.checkOutIso)}
                      </td>
                      <td className="py-2.5 pr-3 whitespace-nowrap">
                        <StatusLabel status={rec.status} />
                      </td>
                      <td className="py-2.5 pr-3 font-mono tabular-nums text-right whitespace-nowrap">
                        {rec.lateMinutes}m / {rec.earlyDepartureMinutes}m
                      </td>
                      <td className="py-2.5 pr-3 font-mono tabular-nums text-right whitespace-nowrap">
                        {formatDuration(rec.netWorkingMinutes)}
                      </td>
                      <td className="py-2.5 font-mono tabular-nums text-right whitespace-nowrap">
                        +{formatDuration(rec.overtimeMinutes)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {showCorrectModal && (
        <CorrectionModal
          date={activeRecord?.date ?? today}
          existingRecord={activeRecord}
          onClose={() => setShowCorrectModal(false)}
        />
      )}

      {pendingShiftConfirm && (
        <ShiftConfirmDialog
          shiftName={pendingShiftConfirm.shiftName}
          impact={pendingShiftConfirm.impact}
          onConfirmReplace={() => handleShiftSwitch(pendingShiftConfirm.shiftId, true)}
          onKeepExisting={() => handleShiftSwitch(pendingShiftConfirm.shiftId, false)}
          onCancel={() => setPendingShiftConfirm(null)}
        />
      )}
    </div>
  );
};
