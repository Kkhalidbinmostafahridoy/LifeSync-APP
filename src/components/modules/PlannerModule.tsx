import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CalendarClock,
  Check,
  History,
  Home,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
} from 'lucide-react';
import { useLifeSync } from '../../context/LifeSyncContext.tsx';
import { isDateHolidayOrWeekend, resolveShiftForDate } from '../../services/attendanceEngine.ts';
import {
  detectScheduleOverlaps,
  getCurrentAndNextActivities,
  MIN_PROTECTED_SLEEP_MINUTES,
  resolveDayPlanForContext,
  validateSlotAgainstProtectedBlocks,
} from '../../services/plannerEngine.ts';
import type {
  DailyScheduleBlock,
  RoutineActivity,
  RoutineActivityType,
  RoutineException,
  RoutinePlacement,
  ScheduleBlockType,
  ShiftRoutineTemplate,
  UnscheduledOverflowTask,
} from '../../types/lifesync.ts';
import {
  addDaysToDateStr,
  formatDhakaPartsHHMM,
  formatDuration,
  formatHHMM12h,
  formatIsoToDhaka12h,
  getDhakaDateStr,
  hhmmToMinutes,
} from '../../utils/dhakaTime.ts';

function formatBlockLabel(blk: DailyScheduleBlock): string {
  const parts: string[] = [blk.blockType, formatDuration(blk.durationMinutes)];
  if (blk.spansNextDay) parts.push('Spans Next Day (+1d)');
  if (blk.sourceShiftDate && blk.sourceShiftDate !== blk.date) {
    parts.push(`Carryover from ${blk.sourceShiftDate}`);
  }
  if (blk.isProtected) parts.push('Protected');
  if (blk.notes) parts.push(blk.notes);
  return parts.join(' · ');
}

const ACTIVITY_TYPES: Array<{ value: RoutineActivityType; label: string }> = [
  { value: 'sleep', label: 'Sleep & Recovery' },
  { value: 'prep', label: 'Office Preparation' },
  { value: 'commute_to', label: 'Commute to Office' },
  { value: 'office', label: 'Office Hours' },
  { value: 'commute_home', label: 'Commute Home' },
  { value: 'recovery', label: 'Post-Shift Recovery' },
  { value: 'coding', label: 'Coding & Programming' },
  { value: 'ai_mlops', label: 'AI Engineering & MLOps' },
  { value: 'gov_prep', label: 'Govt Job Preparation' },
  { value: 'exercise', label: 'Exercise & Health' },
  { value: 'meal', label: 'Meals & Personal' },
  { value: 'family', label: 'Family & Relaxation' },
  { value: 'personal', label: 'Personal Task' },
];

const PLACEMENT_OPTIONS: Array<{ value: RoutinePlacement; label: string }> = [
  { value: 'before_office', label: 'Before Office' },
  { value: 'during_office', label: 'During Office' },
  { value: 'after_office', label: 'After Office' },
  { value: 'daytime_sleep', label: 'Daytime Sleep' },
  { value: 'overnight_sleep', label: 'Overnight Sleep' },
];

export const PlannerModule: React.FC = () => {
  const {
    store,
    now,
    autonomous,
    syncAutonomousRoutine,
    updateStore,
    triggerImHome,
    generateRoutinePlan,
    rescheduleWithException,
    saveRoutineTemplate,
    resetRoutineTemplates,
  } = useLifeSync();

  const [activeTab, setActiveTab] = useState<'dashboard' | 'templates'>('dashboard');
  const [selectedDate, setSelectedDate] = useState(getDhakaDateStr());
  const [inspectingVersionId, setInspectingVersionId] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [overflowTasks, setOverflowTasks] = useState<UnscheduledOverflowTask[]>([]);
  const [rescheduleBanner, setRescheduleBanner] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Manual block form
  const [newTitle, setNewTitle] = useState('');
  const [newType, setNewType] = useState<ScheduleBlockType>('focus');
  const [newCategoryId, setNewCategoryId] = useState(store.taskCategories[0]?.id ?? '');
  const [newStart, setNewStart] = useState('19:30');
  const [newEnd, setNewEnd] = useState('20:30');

  // Routine exception form
  const [excType, setExcType] =
    useState<RoutineException['exceptionType']>('office_overtime');
  const [excMinutes, setExcMinutes] = useState(60);
  const [excNotes, setExcNotes] = useState('');

  // Template editor state
  const [selectedTplId, setSelectedTplId] = useState(
    store.shiftRoutineTemplates[0]?.id ?? 'tpl_morning',
  );
  const [tplDraft, setTplDraft] = useState<ShiftRoutineTemplate | null>(() => {
    const found =
      store.shiftRoutineTemplates.find((t) => t.id === selectedTplId) ??
      store.shiftRoutineTemplates[0];
    return found ? structuredClone(found) : null;
  });
  const [tplSavedNotice, setTplSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    const found =
      store.shiftRoutineTemplates.find((t) => t.id === selectedTplId) ??
      store.shiftRoutineTemplates[0];
    if (found) setTplDraft(structuredClone(found));
  }, [selectedTplId, store.shiftRoutineTemplates]);

  const { isHoliday, isWeekend, isLeave, isSpecialWorkDay, holiday, leave, specialWorkDay } =
    isDateHolidayOrWeekend(
      selectedDate,
      store.holidays,
      store.weekendSettings,
      store.leaveRecords,
      store.specialWorkDays,
    );

  const assignedShift = specialWorkDay
    ? store.shifts.find((s) => s.id === specialWorkDay.shiftId) ??
      resolveShiftForDate(
        selectedDate,
        store.shifts,
        store.shiftAssignments,
        store.settings.defaultShiftId,
      )
    : resolveShiftForDate(
        selectedDate,
        store.shifts,
        store.shiftAssignments,
        store.settings.defaultShiftId,
      );

  const prevDate = addDaysToDateStr(selectedDate, -1);
  const prevShift = resolveShiftForDate(
    prevDate,
    store.shifts,
    store.shiftAssignments,
    store.settings.defaultShiftId,
  );

  const dayVersions = useMemo(
    () =>
      (store.scheduleVersions ?? [])
        .filter((v) => v.date === selectedDate)
        .sort((a, b) => b.versionNumber - a.versionNumber),
    [store.scheduleVersions, selectedDate],
  );

  const inspectedVersion = useMemo(
    () => (inspectingVersionId ? dayVersions.find((v) => v.id === inspectingVersionId) ?? null : null),
    [dayVersions, inspectingVersionId],
  );

  const dayBlocks = useMemo(
    () =>
      (inspectedVersion ? inspectedVersion.blocks : store.dailySchedules.filter((b) => b.date === selectedDate))
        .slice()
        .sort((a, b) => hhmmToMinutes(a.startTime) - hhmmToMinutes(b.startTime)),
    [store.dailySchedules, selectedDate, inspectedVersion],
  );

  const dayExceptions = useMemo(
    () => store.routineExceptions.filter((e) => e.date === selectedDate),
    [store.routineExceptions, selectedDate],
  );

  const dayTasks = useMemo(
    () => store.tasks.filter((t) => t.date === selectedDate),
    [store.tasks, selectedDate],
  );
  const completedTasksCount = dayTasks.filter((t) => t.status === 'completed').length;
  const pendingTasksCount = dayTasks.filter(
    (t) => t.status === 'pending' || t.status === 'in_progress',
  ).length;

  const overlaps = useMemo(() => detectScheduleOverlaps(dayBlocks), [dayBlocks]);
  const activeCommute = store.commuteRecords.find((c) => c.status === 'active');

  const nowHHMM = formatDhakaPartsHHMM(now);
  const { currentBlock, nextBlock, remainingMinutes, minutesUntilNext } = useMemo(
    () => getCurrentAndNextActivities(dayBlocks, nowHHMM),
    [dayBlocks, nowHHMM],
  );

  const liveAnalysis = useMemo(
    () =>
      resolveDayPlanForContext({
        date: selectedDate,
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
      }),
    [selectedDate, store],
  );

  const sleepTotal = dayBlocks
    .filter((b) => b.blockType === 'sleep')
    .reduce((sum, b) => sum + b.durationMinutes, 0);
  const freeTimeTotal = dayBlocks
    .filter((b) => b.blockType === 'focus' || b.blockType === 'personal')
    .reduce((sum, b) => sum + b.durationMinutes, 0);

  const activeTemplate =
    store.shiftRoutineTemplates.find((t) => t.shiftId === assignedShift.id) ??
    store.shiftRoutineTemplates[0];

  const handleGeneratePlan = async (forceShiftId?: string) => {
    setBusy(true);
    try {
      const plan = await generateRoutinePlan({
        date: selectedDate,
        preserveCompleted: true,
        forceShiftId,
      });
      setWarnings(plan.warnings);
      setOverflowTasks(plan.unscheduledOverflowTasks);
    } finally {
      setBusy(false);
    }
  };

  const handleSmartReschedule = async () => {
    setBusy(true);
    try {
      const res = await rescheduleWithException({
        date: selectedDate,
        smartRescheduleTasks: true,
      });
      setWarnings(res.plan.warnings);
      if (res.rescheduleResult) {
        setRescheduleBanner(res.rescheduleResult.summary);
        setOverflowTasks(res.rescheduleResult.overflowTasks);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleApplyException = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await rescheduleWithException({
        date: selectedDate,
        exceptionType: excType,
        extraMinutes: excType === 'illness' ? 0 : Math.max(0, excMinutes),
        notes: excNotes.trim() || excType.replace('_', ' '),
        smartRescheduleTasks: true,
      });
      setExcNotes('');
      setWarnings(res.plan.warnings);
      if (res.rescheduleResult) {
        setRescheduleBanner(res.rescheduleResult.summary);
        setOverflowTasks(res.rescheduleResult.overflowTasks);
      }
    } finally {
      setBusy(false);
    }
  };

  const removeRoutineException = async (excId: string) => {
    await updateStore((prev) => ({
      ...prev,
      routineExceptions: prev.routineExceptions.filter((e) => e.id !== excId),
    }));
    await handleGeneratePlan();
  };

  const addManualBlock = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;
    const s = hhmmToMinutes(newStart);
    let endMin = hhmmToMinutes(newEnd);
    if (endMin <= s) endMin += 1440;
    const dur = endMin - s;

    if (newType !== 'sleep') {
      const guard = validateSlotAgainstProtectedBlocks({
        date: selectedDate,
        startTime: newStart,
        durationMinutes: dur,
        dailySchedules: store.dailySchedules,
      });
      if (!guard.valid) {
        setWarnings([guard.message || 'Slot collides with protected sleep, recovery, office, or commute.']);
        return;
      }
    }

    const newBlock: DailyScheduleBlock = {
      id: `blk_manual_${Date.now()}`,
      date: selectedDate,
      endDate: endMin > 1440 ? addDaysToDateStr(selectedDate, 1) : selectedDate,
      spansNextDay: endMin > 1440,
      shiftId: isHoliday || isWeekend || isLeave ? null : assignedShift.id,
      shiftCode: isHoliday || isWeekend || isLeave ? null : assignedShift.code,
      activityType: newType === 'focus' ? 'coding' : 'personal',
      title: newTitle.trim(),
      categoryId: newCategoryId || null,
      blockType: newType,
      startTime: newStart,
      endTime: newEnd,
      durationMinutes: dur,
      priority: 3,
      isProtected: false,
      isLocked: false,
      isCompleted: false,
      status: 'scheduled',
      actualMinutes: 0,
    };

    const nextDayBlocks = [...dayBlocks, newBlock];
    const nextOverlaps = detectScheduleOverlaps(nextDayBlocks);
    if (nextOverlaps.length > 0) {
      setWarnings([
        `Overlap warning: "${newBlock.title}" (${newStart}–${newEnd}) collides with "${nextOverlaps[0][0].id === newBlock.id ? nextOverlaps[0][1].title : nextOverlaps[0][0].title}".`,
      ]);
    } else {
      setWarnings([]);
    }

    updateStore((prev) => ({
      ...prev,
      dailySchedules: [...prev.dailySchedules, newBlock],
    }));
    setNewTitle('');
  };

  const toggleBlockComplete = (blockId: string) => {
    updateStore((prev) => ({
      ...prev,
      dailySchedules: prev.dailySchedules.map((b) =>
        b.id === blockId
          ? {
              ...b,
              isCompleted: !b.isCompleted,
              status: !b.isCompleted ? 'completed' : 'scheduled',
              actualMinutes: !b.isCompleted ? b.durationMinutes : 0,
            }
          : b,
      ),
    }));
  };

  const deleteBlock = (blockId: string) => {
    updateStore((prev) => ({
      ...prev,
      dailySchedules: prev.dailySchedules.filter((b) => b.id !== blockId),
    }));
  };

  // --- Template Editor Helpers ---
  const updateActivityField = (idx: number, patch: Partial<RoutineActivity>) => {
    if (!tplDraft) return;
    const next = tplDraft.activities.map((a, i) => (i === idx ? { ...a, ...patch } : a));
    setTplDraft({ ...tplDraft, activities: next });
  };

  const moveActivity = (idx: number, dir: -1 | 1) => {
    if (!tplDraft) return;
    const target = idx + dir;
    if (target < 0 || target >= tplDraft.activities.length) return;
    const arr = [...tplDraft.activities];
    const [item] = arr.splice(idx, 1);
    arr.splice(target, 0, item);
    setTplDraft({
      ...tplDraft,
      activities: arr.map((a, i) => ({ ...a, sortOrder: i + 1 })),
    });
  };

  const addTemplateActivity = () => {
    if (!tplDraft) return;
    const newAct: RoutineActivity = {
      id: `act_${Date.now()}`,
      templateId: tplDraft.id,
      title: 'Custom Personal Activity',
      activityType: 'personal',
      categoryId: store.taskCategories[0]?.id ?? null,
      durationMinutes: 45,
      priority: 3,
      placement: tplDraft.shiftCode === 'MORNING' ? 'after_office' : 'before_office',
      sortOrder: tplDraft.activities.length + 1,
      isProtected: false,
      isEnabled: true,
      notes: '',
    };
    setTplDraft({ ...tplDraft, activities: [...tplDraft.activities, newAct] });
  };

  const deleteTemplateActivity = (idx: number) => {
    if (!tplDraft) return;
    setTplDraft({
      ...tplDraft,
      activities: tplDraft.activities
        .filter((_, i) => i !== idx)
        .map((a, i) => ({ ...a, sortOrder: i + 1 })),
    });
  };

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tplDraft) return;
    setBusy(true);
    try {
      await saveRoutineTemplate(tplDraft, true);
      setTplSavedNotice(`Saved ${tplDraft.name} and updated today's routine.`);
      setTimeout(() => setTplSavedNotice(null), 4000);
    } finally {
      setBusy(false);
    }
  };

  const displayedOverflow =
    overflowTasks.length > 0 ? overflowTasks : liveAnalysis.unscheduledOverflowTasks;
  const combinedWarnings = warnings.length > 0 ? warnings : liveAnalysis.warnings;

  return (
    <div className="space-y-6">
      {/* Sub-view Switcher */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('dashboard')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
              activeTab === 'dashboard'
                ? 'bg-blue-600 text-white'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            Routine Dashboard
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('templates')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-lg transition-colors ${
              activeTab === 'templates'
                ? 'bg-blue-600 text-white'
                : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>Routine Templates &amp; Preferences</span>
          </button>
        </div>

        <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
          Active Routine: {isHoliday || isWeekend || isLeave ? 'Personal Off-Day' : activeTemplate?.name} · Min Sleep Guard: 6h (360m)
        </p>
      </div>

      {activeTab === 'dashboard' ? (
        <>
          {/* Header Controls */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-3">
                <input
                  type="date"
                  value={selectedDate}
                  onChange={(e) => {
                    setSelectedDate(e.target.value);
                    setInspectingVersionId(null);
                    setWarnings([]);
                    setOverflowTasks([]);
                  }}
                  className="px-3 py-1.5 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
                />
                <span className="text-sm font-semibold text-slate-900 dark:text-white">
                  {isLeave
                    ? `Leave (${leave?.leaveType}): ${leave?.reason}`
                    : isSpecialWorkDay
                      ? `Special Duty (${assignedShift.name})`
                      : isHoliday
                        ? `Holiday: ${holiday?.name}`
                        : isWeekend
                          ? 'Weekend Personal Productivity Day'
                          : `${assignedShift.name} (${formatHHMM12h(assignedShift.startTime)} – ${formatHHMM12h(assignedShift.endTime)}${assignedShift.isOvernight ? ' +1d' : ''})`}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                Commute: {activeTemplate?.commuteToOfficeMinutes ?? store.settings.commuteMinutes}m to /{' '}
                {activeTemplate?.commuteHomeMinutes ?? store.settings.commuteMinutes}m home ·
                {prevShift.isOvernight ? ` Carryover from ${prevDate} Night Shift · ` : ' '}
                Break: {assignedShift.breakMinutes}m · Net Office Target: {formatDuration(assignedShift.expectedNetMinutes)}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => handleGeneratePlan()}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap disabled:opacity-50"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Generate Shift-Adapted Plan</span>
              </button>

              <button
                type="button"
                disabled={busy}
                onClick={handleSmartReschedule}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 whitespace-nowrap disabled:opacity-50"
              >
                <CalendarClock className="w-3.5 h-3.5" />
                <span>Smart Reschedule Incomplete</span>
              </button>

              <select
                aria-label="Preview template"
                defaultValue=""
                onChange={(e) => {
                  if (e.target.value) handleGeneratePlan(e.target.value);
                  e.target.value = '';
                }}
                className="px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="">Preview Template...</option>
                {store.shifts.map((s) => (
                  <option key={s.id} value={s.id}>
                    Template: {s.name}
                  </option>
                ))}
                <option value="HOLIDAY">Template: Holiday / Weekend</option>
              </select>

              {activeCommute && (
                <button
                  type="button"
                  onClick={() => triggerImHome(activeCommute.id)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white"
                >
                  <Home className="w-3.5 h-3.5" />
                  <span>I&apos;m Home</span>
                </button>
              )}
            </div>
          </div>

          {/* 4-Column Live Routine KPI Strip */}
          <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">Current Activity</p>
              <p className="text-sm font-semibold text-slate-900 dark:text-white mt-1 truncate">
                {currentBlock ? currentBlock.title : 'Between Blocks'}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">
                {currentBlock
                  ? `${currentBlock.startTime}–${currentBlock.endTime} · ${formatDuration(remainingMinutes)} left`
                  : `Dhaka time ${nowHHMM}`}
              </p>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">Next Activity</p>
              <p className="text-sm font-semibold text-slate-900 dark:text-white mt-1 truncate">
                {nextBlock ? nextBlock.title : 'End of Day'}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 font-mono tabular-nums">
                {nextBlock
                  ? `Starts ${nextBlock.startTime} (in ${formatDuration(minutesUntilNext)})`
                  : 'All blocks finished'}
              </p>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">Protected Sleep &amp; Free Time</p>
              <p className="text-lg font-bold font-mono tabular-nums mt-1 text-slate-900 dark:text-white">
                {formatDuration(sleepTotal)} sleep · {formatDuration(freeTimeTotal)} free
              </p>
              <p
                className={`text-xs mt-1 ${
                  sleepTotal >= MIN_PROTECTED_SLEEP_MINUTES
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : 'text-amber-600 dark:text-amber-400'
                }`}
              >
                {sleepTotal >= MIN_PROTECTED_SLEEP_MINUTES
                  ? 'Minimum 6h sleep invariant satisfied'
                  : 'Regenerate plan to enforce 6h sleep'}
              </p>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
              <p className="text-xs text-slate-500 dark:text-slate-400">Tasks ({selectedDate})</p>
              <p className="text-lg font-bold font-mono tabular-nums mt-1 text-slate-900 dark:text-white">
                {completedTasksCount} done · {pendingTasksCount} pending
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                {displayedOverflow.length > 0
                  ? `${displayedOverflow.length} task(s) overflow today's slots`
                  : 'All tasks fit within open slots'}
              </p>
            </div>
          </section>

          {rescheduleBanner && (
            <div className="p-3.5 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-900 dark:text-emerald-100 flex items-center justify-between gap-4">
              <span>{rescheduleBanner}</span>
              <button
                type="button"
                onClick={() => setRescheduleBanner(null)}
                className="text-xs font-semibold underline shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Overflow Tasks Notice (Tasks that cannot fit in available free slots) */}
          {displayedOverflow.length > 0 && (
            <div className="p-4 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 space-y-2 text-xs text-rose-900 dark:text-rose-100">
              <div className="flex items-center justify-between gap-2">
                <p className="font-semibold text-sm flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>Tasks That Cannot Fit in Available Time ({displayedOverflow.length})</span>
                </p>
                <button
                  type="button"
                  onClick={handleSmartReschedule}
                  className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold"
                >
                  Move to Next Free Slots
                </button>
              </div>
              <div className="divide-y divide-rose-200/70 dark:divide-rose-900/60">
                {displayedOverflow.map((ov) => (
                  <div key={ov.taskId} className="py-1.5 flex items-center justify-between gap-3">
                    <span>
                      <strong>{ov.title}</strong> ({formatDuration(ov.durationMinutes)} · {ov.priority})
                    </span>
                    <span className="opacity-85 text-right">{ov.reason}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Warnings (Insufficient Time or Overlaps) */}
          {(combinedWarnings.length > 0 || overlaps.length > 0) && (
            <div className="p-4 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 space-y-1.5 text-sm text-amber-900 dark:text-amber-100">
              {combinedWarnings.map((w, i) => (
                <div key={i} className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{w}</span>
                </div>
              ))}
              {overlaps.map(([a, b], i) => (
                <div key={`ov_${i}`} className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    Time Overlap: &ldquo;{a.title}&rdquo; ({a.startTime}–{a.endTime}) collides with &ldquo;{b.title}&rdquo; ({b.startTime}–{b.endTime}).
                  </span>
                </div>
              ))}
            </div>
          )}

          {/* Autonomous Rest Status & Schedule Version Selector */}
          <div className="bg-slate-50/80 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
              <div>
                <span className="font-semibold text-slate-900 dark:text-white">
                  Autonomous Routine Engine:
                </span>{' '}
                <span className="text-slate-600 dark:text-slate-300">
                  {autonomous.restReason} · {autonomous.nextRecommendedAction}
                </span>
              </div>
              {selectedDate === autonomous.date && autonomous.needsAutonomousSync && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => syncAutonomousRoutine(autonomous.hasUnconfirmedShiftConflict)}
                  className="px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold whitespace-nowrap shrink-0"
                >
                  Sync Autonomous Routine
                </button>
              )}
            </div>

            {dayVersions.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-800 text-xs">
                <span className="font-medium text-slate-600 dark:text-slate-400">
                  Schedule Versions ({dayVersions.length}):
                </span>
                {dayVersions.map((ver) => {
                  const isSelected = inspectedVersion
                    ? inspectedVersion.id === ver.id
                    : ver.isActive;
                  return (
                    <button
                      key={ver.id}
                      type="button"
                      onClick={() => setInspectingVersionId(ver.isActive ? null : ver.id)}
                      className={`px-2.5 py-1 rounded-md border font-mono tabular-nums transition-colors ${
                        isSelected
                          ? 'bg-blue-600 border-blue-600 text-white'
                          : 'bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      v{ver.versionNumber} {ver.isActive ? '(Active)' : '(Archived)'} · {ver.shiftCode ?? 'OFF'}
                    </button>
                  );
                })}
              </div>
            )}

            {inspectedVersion && (
              <div className="text-xs text-amber-800 dark:text-amber-300 flex items-center justify-between gap-2 pt-1">
                <span>
                  Viewing archived snapshot <strong>v{inspectedVersion.versionNumber}</strong> (read-only · trigger:{' '}
                  {inspectedVersion.triggerReason} · created {formatIsoToDhaka12h(inspectedVersion.createdAtIso)}).
                </span>
                <button
                  type="button"
                  onClick={() => setInspectingVersionId(null)}
                  className="font-semibold underline shrink-0"
                >
                  Return to Active Timetable
                </button>
              </div>
            )}
          </div>

          {/* Timeline + Exception / History / Manual Sidebar */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Daily Timetable ({dayBlocks.length} blocks{inspectedVersion ? ` · Archived v${inspectedVersion.versionNumber}` : ` · Active v${dayVersions.find((v) => v.isActive)?.versionNumber ?? 1}`})
                </h3>
                <span className="text-xs text-slate-500 dark:text-slate-400">
                  Zero overlaps · Office, commute &amp; 6h sleep locked
                </span>
              </div>

              {dayBlocks.length === 0 ? (
                <div className="py-12 text-center space-y-3">
                  <p className="text-sm text-slate-500 dark:text-slate-400">
                    No timetable blocks generated for {selectedDate} yet.
                  </p>
                  <button
                    type="button"
                    onClick={() => handleGeneratePlan()}
                    className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700"
                  >
                    Generate Timetable Now
                  </button>
                </div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {dayBlocks.map((blk) => {
                    const isCurrent = currentBlock?.id === blk.id;
                    return (
                      <div
                        key={blk.id}
                        className={`py-3 flex items-center justify-between gap-4 px-2.5 rounded-lg transition-colors ${
                          isCurrent
                            ? 'bg-blue-50/80 dark:bg-blue-950/30'
                            : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/30'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <button
                            type="button"
                            disabled={Boolean(inspectedVersion)}
                            onClick={() => toggleBlockComplete(blk.id)}
                            className={`w-5 h-5 rounded border flex items-center justify-center shrink-0 disabled:opacity-50 ${
                              blk.isCompleted
                                ? 'bg-emerald-600 border-emerald-600 text-white'
                                : 'border-slate-300 dark:border-slate-600'
                            }`}
                            aria-label={`Mark ${blk.title} completed`}
                          >
                            {blk.isCompleted && <Check className="w-3.5 h-3.5" />}
                          </button>
                          <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400 w-32 shrink-0">
                            {blk.startTime} – {blk.endTime}
                            {blk.spansNextDay ? ' (+1d)' : ''}
                          </span>
                          <div className="min-w-0">
                            <p
                              className={`text-sm font-medium truncate ${
                                blk.isCompleted
                                  ? 'line-through text-slate-400 dark:text-slate-500'
                                  : 'text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {blk.title}
                              {isCurrent ? ' (Active Now)' : ''}
                            </p>
                            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                              {formatBlockLabel(blk)}
                            </p>
                          </div>
                        </div>
                        {!inspectedVersion && (
                          <button
                            type="button"
                            onClick={() => deleteBlock(blk.id)}
                            className="p-1.5 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/30 shrink-0"
                            aria-label="Delete schedule block"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="space-y-6">
              {/* Routine Exception & Smart Rescheduling Manager */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                      Smart Exception Rescheduler
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400">
                      Recalculate remaining slots on overtime, delay, or illness while protecting 6h sleep.
                    </p>
                  </div>
                </div>

                <form onSubmit={handleApplyException} className="space-y-3 text-xs">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-slate-500 mb-1">Exception Type</label>
                      <select
                        value={excType}
                        onChange={(e) =>
                          setExcType(e.target.value as RoutineException['exceptionType'])
                        }
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="office_overtime">Office Overtime</option>
                        <option value="extra_commute">Extra Commute Delay</option>
                        <option value="illness">Illness / Recovery</option>
                        <option value="personal_emergency">Personal Emergency</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-slate-500 mb-1">Impact (min)</label>
                      <input
                        type="number"
                        min={0}
                        max={480}
                        disabled={excType === 'illness'}
                        value={excMinutes}
                        onChange={(e) => setExcMinutes(Number(e.target.value))}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                      />
                    </div>
                  </div>
                  <input
                    type="text"
                    placeholder="Reason (e.g. Production release or traffic)"
                    value={excNotes}
                    onChange={(e) => setExcNotes(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                  <button
                    type="submit"
                    disabled={busy}
                    className="w-full py-2 font-semibold rounded-lg bg-amber-600 hover:bg-amber-700 text-white disabled:opacity-50"
                  >
                    Apply Exception &amp; Smart Reschedule
                  </button>
                </form>

                {dayExceptions.length > 0 && (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 pt-2 border-t border-slate-100 dark:border-slate-800">
                    {dayExceptions.map((ex) => (
                      <div key={ex.id} className="py-2 flex items-center justify-between text-xs gap-2">
                        <div>
                          <p className="font-medium text-slate-900 dark:text-slate-100 capitalize">
                            {ex.exceptionType.replace('_', ' ')}
                            {ex.extraMinutes > 0 ? ` (+${ex.extraMinutes}m)` : ''}
                          </p>
                          <p className="text-slate-500">{ex.notes}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => removeRoutineException(ex.id)}
                          className="text-slate-400 hover:text-rose-600 p-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Rescheduling Notifications & History */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <History className="w-4 h-4 text-slate-500" />
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    Rescheduling History
                  </h3>
                </div>
                {store.reschedulingHistory.length === 0 ? (
                  <p className="text-xs text-slate-500">No rescheduling events logged yet.</p>
                ) : (
                  <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-56 overflow-y-auto text-xs">
                    {store.reschedulingHistory.slice(0, 8).map((rh) => (
                      <div key={rh.id} className="py-2 space-y-1">
                        <p className="font-medium text-slate-900 dark:text-slate-100">
                          {rh.summary}
                        </p>
                        <p className="text-slate-500 font-mono tabular-nums">
                          {rh.date} · {rh.triggerType} · Sleep: {formatDuration(rh.sleepMinutesAfter)} · {formatIsoToDhaka12h(rh.createdAtIso)}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Add Custom Schedule Block */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 h-fit space-y-4">
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Add Custom Schedule Block
                </h3>
                <form onSubmit={addManualBlock} className="space-y-3 text-sm">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                      Activity Title
                    </label>
                    <input
                      type="text"
                      required
                      placeholder="e.g., System Design Practice"
                      value={newTitle}
                      onChange={(e) => setNewTitle(e.target.value)}
                      className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                    />
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Block Type
                      </label>
                      <select
                        value={newType}
                        onChange={(e) => setNewType(e.target.value as ScheduleBlockType)}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        <option value="focus">Focus / Study</option>
                        <option value="personal">Personal / Family</option>
                        <option value="meal">Meal / Break</option>
                        <option value="recovery">Recovery / Rest</option>
                        <option value="sleep">Sleep</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Category
                      </label>
                      <select
                        value={newCategoryId}
                        onChange={(e) => setNewCategoryId(e.target.value)}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                      >
                        {store.taskCategories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                        Start Time
                      </label>
                      <input
                        type="time"
                        value={newStart}
                        onChange={(e) => setNewStart(e.target.value)}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
                        End Time
                      </label>
                      <input
                        type="time"
                        value={newEnd}
                        onChange={(e) => setNewEnd(e.target.value)}
                        className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                      />
                    </div>
                  </div>

                  <button
                    type="submit"
                    className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-sm font-semibold rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Insert into Timetable</span>
                  </button>
                </form>
              </div>
            </div>
          </div>
        </>
      ) : (
        /* Independent Shift Routine Templates & Preferences Editor */
        <section className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              {store.shiftRoutineTemplates.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => setSelectedTplId(tpl.id)}
                  className={`px-4 py-2 text-xs font-semibold rounded-lg transition-colors ${
                    tplDraft?.id === tpl.id
                      ? 'bg-blue-600 text-white'
                      : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                  }`}
                >
                  {tpl.name}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => resetRoutineTemplates()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Templates to Defaults</span>
            </button>
          </div>

          {tplSavedNotice && (
            <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-900 dark:text-emerald-100">
              {tplSavedNotice}
            </div>
          )}

          {tplDraft && (
            <form onSubmit={handleSaveTemplate} className="space-y-6">
              {/* Commute & Sleep Guardrails */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                      {tplDraft.name} ({tplDraft.shiftCode})
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {tplDraft.description}
                    </p>
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap shrink-0"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>Save &amp; Apply Template</span>
                  </button>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                  <div>
                    <label className="block text-slate-500 mb-1">Commute To Office (m)</label>
                    <input
                      type="number"
                      min={0}
                      max={240}
                      value={tplDraft.commuteToOfficeMinutes}
                      onChange={(e) =>
                        setTplDraft({ ...tplDraft, commuteToOfficeMinutes: Number(e.target.value) })
                      }
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 mb-1">Commute Home (m)</label>
                    <input
                      type="number"
                      min={0}
                      max={240}
                      value={tplDraft.commuteHomeMinutes}
                      onChange={(e) =>
                        setTplDraft({ ...tplDraft, commuteHomeMinutes: Number(e.target.value) })
                      }
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 mb-1">Min Sleep (min 360m)</label>
                    <input
                      type="number"
                      min={360}
                      max={600}
                      value={tplDraft.minSleepMinutes}
                      onChange={(e) =>
                        setTplDraft({
                          ...tplDraft,
                          minSleepMinutes: Math.max(360, Number(e.target.value)),
                        })
                      }
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 mb-1">Preferred Sleep (m)</label>
                    <input
                      type="number"
                      min={360}
                      max={600}
                      value={tplDraft.preferredSleepMinutes}
                      onChange={(e) =>
                        setTplDraft({
                          ...tplDraft,
                          preferredSleepMinutes: Math.max(360, Number(e.target.value)),
                        })
                      }
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-slate-500 mb-1">Post-Night Recovery (m)</label>
                    <input
                      type="number"
                      min={0}
                      max={180}
                      value={tplDraft.postNightRecoveryMinutes}
                      onChange={(e) =>
                        setTplDraft({
                          ...tplDraft,
                          postNightRecoveryMinutes: Number(e.target.value),
                        })
                      }
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                    />
                  </div>
                </div>
              </div>

              {/* Activity List */}
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Template Activities ({tplDraft.activities.length})
                  </h4>
                  <button
                    type="button"
                    onClick={addTemplateActivity}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add Activity</span>
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="text-slate-500 border-b border-slate-200 dark:border-slate-800">
                      <tr>
                        <th className="py-2 pr-2">On</th>
                        <th className="py-2 pr-2">Activity Title</th>
                        <th className="py-2 pr-2">Type</th>
                        <th className="py-2 pr-2">Placement</th>
                        <th className="py-2 pr-2">Duration (m)</th>
                        <th className="py-2 pr-2">Priority</th>
                        <th className="py-2 text-right">Order</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {tplDraft.activities.map((act, idx) => (
                        <tr key={act.id}>
                          <td className="py-2 pr-2">
                            <input
                              type="checkbox"
                              checked={act.isEnabled}
                              onChange={(e) =>
                                updateActivityField(idx, { isEnabled: e.target.checked })
                              }
                            />
                          </td>
                          <td className="py-2 pr-2 min-w-[200px]">
                            <input
                              type="text"
                              value={act.title}
                              onChange={(e) => updateActivityField(idx, { title: e.target.value })}
                              className="w-full px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                            />
                          </td>
                          <td className="py-2 pr-2">
                            <select
                              value={act.activityType}
                              onChange={(e) =>
                                updateActivityField(idx, {
                                  activityType: e.target.value as RoutineActivityType,
                                })
                              }
                              className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                            >
                              {ACTIVITY_TYPES.map((t) => (
                                <option key={t.value} value={t.value}>
                                  {t.label}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2 pr-2">
                            <select
                              value={act.placement}
                              onChange={(e) =>
                                updateActivityField(idx, {
                                  placement: e.target.value as RoutinePlacement,
                                })
                              }
                              className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                            >
                              {PLACEMENT_OPTIONS.map((p) => (
                                <option key={p.value} value={p.value}>
                                  {p.label}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2 pr-2 w-24">
                            <input
                              type="number"
                              min={5}
                              max={720}
                              value={act.durationMinutes}
                              onChange={(e) =>
                                updateActivityField(idx, {
                                  durationMinutes: Math.max(5, Number(e.target.value)),
                                })
                              }
                              className="w-20 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                            />
                          </td>
                          <td className="py-2 pr-2">
                            <select
                              value={act.priority}
                              onChange={(e) =>
                                updateActivityField(idx, { priority: Number(e.target.value) })
                              }
                              className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                            >
                              <option value={1}>P1 Core</option>
                              <option value={2}>P2 High</option>
                              <option value={3}>P3 Medium</option>
                              <option value={4}>P4 Flex</option>
                            </select>
                          </td>
                          <td className="py-2 text-right whitespace-nowrap">
                            <button
                              type="button"
                              onClick={() => moveActivity(idx, -1)}
                              className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white"
                              aria-label="Move activity up"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveActivity(idx, 1)}
                              className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white"
                              aria-label="Move activity down"
                            >
                              <ArrowDown className="w-3.5 h-3.5" />
                            </button>
                            {!act.isProtected && (
                              <button
                                type="button"
                                onClick={() => deleteTemplateActivity(idx)}
                                className="p-1 text-slate-400 hover:text-rose-600"
                                aria-label="Remove activity"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </form>
          )}
        </section>
      )}
    </div>
  );
};
