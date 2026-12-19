import React, { useMemo, useState } from 'react';
import { AlertTriangle, CalendarPlus, Check, Clock, Play, Plus, Square, Target, Trash2 } from 'lucide-react';
import { useLifeSync } from '../../context/LifeSyncContext.tsx';
import { validateSlotAgainstProtectedBlocks } from '../../services/plannerEngine.ts';
import { evaluateShiftAndTimeManagement } from '../../services/shiftScheduler.ts';
import type {
  FocusSession,
  GoalMilestone,
  PersonalTask,
  TaskCategory,
  TaskPriority,
  TaskStatus,
} from '../../types/lifesync.ts';
import {
  addDaysToDateStr,
  formatDuration,
  formatIsoToDhaka12h,
  getDhakaDateStr,
  hhmmToMinutes,
  minutesBetweenIso,
} from '../../utils/dhakaTime.ts';

export const TimeAndTasksModule: React.FC<{ mode: 'time' | 'tasks' }> = ({ mode }) => {
  const { store, now, updateStore } = useLifeSync();
  const today = getDhakaDateStr(now);

  // Task form state
  const [title, setTitle] = useState('');
  const [categoryId, setCategoryId] = useState(store.taskCategories[0]?.id ?? 'cat_coding');
  const [date, setDate] = useState(today);
  const [startTime, setStartTime] = useState('20:30');
  const [endTime, setEndTime] = useState('22:00');
  const [priority, setPriority] = useState<TaskPriority>('high');
  const [reminderEnabled, setReminderEnabled] = useState(true);
  const [notes, setNotes] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | TaskStatus>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [slotError, setSlotError] = useState<{
    message: string;
    suggestedSlot: { startTime: string; endTime: string } | null;
  } | null>(null);

  // Category creation state
  const [newCatName, setNewCatName] = useState('');
  const [newCatTarget, setNewCatTarget] = useState(60);
  const [newCatColor, setNewCatColor] = useState('#2563eb');

  // Live Focus Timer form
  const [focusTaskId, setFocusTaskId] = useState<string>('');
  const [focusTitle, setFocusTitle] = useState('');
  const [focusCategoryId, setFocusCategoryId] = useState(
    store.taskCategories[0]?.id ?? 'cat_coding',
  );

  // Goal & Milestone form
  const [goalTitle, setGoalTitle] = useState('');
  const [goalCategoryId, setGoalCategoryId] = useState(
    store.taskCategories[0]?.id ?? 'cat_coding',
  );
  const [goalTimeframe, setGoalTimeframe] =
    useState<GoalMilestone['timeframe']>('weekly');
  const [goalTargetHours, setGoalTargetHours] = useState(12);

  const categoryMap = useMemo(
    () => new Map(store.taskCategories.map((c) => [c.id, c])),
    [store.taskCategories],
  );

  const shiftState = useMemo(() => evaluateShiftAndTimeManagement(store, now), [store, now]);
  const runningFocus = store.focusSessions.find((f) => f.status === 'running');
  const runningElapsedMin = runningFocus
    ? Math.max(0, minutesBetweenIso(runningFocus.startedAtIso, now.toISOString()))
    : 0;
  const runningElapsedSec = runningFocus
    ? Math.max(
        0,
        Math.floor((now.getTime() - new Date(runningFocus.startedAtIso).getTime()) / 1000),
      )
    : 0;

  const filteredTasks = useMemo(() => {
    return [...store.tasks]
      .sort((a, b) => `${b.date} ${a.startTime}`.localeCompare(`${a.date} ${b.startTime}`))
      .filter((t) => {
        if (statusFilter !== 'all' && t.status !== statusFilter) return false;
        if (categoryFilter !== 'all' && t.categoryId !== categoryFilter) return false;
        return true;
      });
  }, [store.tasks, statusFilter, categoryFilter]);

  // Time Debt Calculator: sum of max(0, planned - actual) on tasks up to today
  const timeDebtStats = useMemo(() => {
    const dueTasks = store.tasks.filter((t) => t.date <= today);
    let totalDebtMinutes = 0;
    const byCategory = new Map<string, number>();
    for (const t of dueTasks) {
      const debt = Math.max(0, t.durationMinutes - t.actualMinutes);
      if (debt > 0) {
        totalDebtMinutes += debt;
        byCategory.set(t.categoryId, (byCategory.get(t.categoryId) ?? 0) + debt);
      }
    }
    return {
      totalDebtMinutes,
      breakdown: Array.from(byCategory.entries()).map(([catId, mins]) => ({
        catId,
        name: categoryMap.get(catId)?.name ?? catId,
        mins,
      })),
    };
  }, [store.tasks, today, categoryMap]);

  const startFocusSession = (e: React.FormEvent) => {
    e.preventDefault();
    if (runningFocus || shiftState.isOnDuty) return;
    const linkedTask = store.tasks.find((t) => t.id === focusTaskId);
    const resolvedTitle = focusTitle.trim() || linkedTask?.title || 'Deep Work Session';
    const resolvedCatId = linkedTask?.categoryId || focusCategoryId;

    const session: FocusSession = {
      id: `foc_${Date.now()}`,
      taskId: linkedTask?.id ?? null,
      categoryId: resolvedCatId,
      title: resolvedTitle,
      date: today,
      startedAtIso: new Date().toISOString(),
      endedAtIso: null,
      durationMinutes: 0,
      status: 'running',
    };
    updateStore((prev) => ({
      ...prev,
      focusSessions: [session, ...prev.focusSessions],
    }));
    setFocusTitle('');
  };

  const stopFocusSession = () => {
    if (!runningFocus) return;
    const endedAtIso = new Date().toISOString();
    const mins = Math.max(1, minutesBetweenIso(runningFocus.startedAtIso, endedAtIso));

    updateStore((prev) => ({
      ...prev,
      focusSessions: prev.focusSessions.map((f) =>
        f.id === runningFocus.id
          ? { ...f, endedAtIso, durationMinutes: mins, status: 'completed' }
          : f,
      ),
      tasks: runningFocus.taskId
        ? prev.tasks.map((t) =>
            t.id === runningFocus.taskId
              ? {
                  ...t,
                  actualMinutes: t.actualMinutes + mins,
                  status: t.status === 'pending' ? 'in_progress' : t.status,
                  updatedAt: endedAtIso,
                }
              : t,
          )
        : prev.tasks,
      goals: prev.goals.map((g) =>
        g.status === 'active' && g.categoryId === runningFocus.categoryId
          ? {
              ...g,
              loggedMinutes: g.loggedMinutes + mins,
              status: g.loggedMinutes + mins >= g.targetMinutes ? 'completed' : 'active',
            }
          : g,
      ),
    }));
  };

  const createGoal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!goalTitle.trim()) return;
    const days = goalTimeframe === 'weekly' ? 7 : 30;
    const goal: GoalMilestone = {
      id: `goal_${Date.now()}`,
      title: goalTitle.trim(),
      categoryId: goalCategoryId,
      timeframe: goalTimeframe,
      targetMinutes: Math.max(60, goalTargetHours * 60),
      loggedMinutes: 0,
      startDate: today,
      endDate: addDaysToDateStr(today, days),
      status: 'active',
      notes: '',
    };
    updateStore((prev) => ({ ...prev, goals: [goal, ...prev.goals] }));
    setGoalTitle('');
  };

  const incrementGoalMinutes = (goalId: string, addMin: number) => {
    updateStore((prev) => ({
      ...prev,
      goals: prev.goals.map((g) => {
        if (g.id !== goalId) return g;
        const nextLogged = g.loggedMinutes + addMin;
        return {
          ...g,
          loggedMinutes: nextLogged,
          status: nextLogged >= g.targetMinutes ? 'completed' : 'active',
        };
      }),
    }));
  };

  const deleteGoal = (goalId: string) => {
    updateStore((prev) => ({ ...prev, goals: prev.goals.filter((g) => g.id !== goalId) }));
  };

  const createTask = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    const s = hhmmToMinutes(startTime);
    let eMin = hhmmToMinutes(endTime);
    if (eMin <= s) eMin += 1440;
    const duration = eMin - s;

    const guard = validateSlotAgainstProtectedBlocks({
      date,
      startTime,
      durationMinutes: duration,
      dailySchedules: store.dailySchedules,
    });
    if (!guard.valid) {
      setSlotError({
        message: guard.message || 'Task overlaps protected 6h+ sleep or recovery window.',
        suggestedSlot: guard.suggestedSlot,
      });
      return;
    }

    setSlotError(null);
    const nowIso = new Date().toISOString();

    const task: PersonalTask = {
      id: `tsk_${Date.now()}`,
      title: title.trim(),
      categoryId,
      date,
      startTime,
      endTime,
      durationMinutes: duration,
      priority,
      reminderEnabled,
      status: 'pending',
      actualMinutes: 0,
      notes: notes.trim(),
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    updateStore((prev) => ({
      ...prev,
      tasks: [task, ...prev.tasks],
    }));
    setTitle('');
    setNotes('');
  };

  const toggleStatus = (taskId: string) => {
    updateStore((prev) => ({
      ...prev,
      tasks: prev.tasks.map((t) => {
        if (t.id !== taskId) return t;
        const nextStatus: TaskStatus = t.status === 'completed' ? 'pending' : 'completed';
        return {
          ...t,
          status: nextStatus,
          actualMinutes:
            nextStatus === 'completed' && t.actualMinutes === 0 ? t.durationMinutes : t.actualMinutes,
          updatedAt: new Date().toISOString(),
        };
      }),
    }));
  };

  const postponeTask = (taskId: string) => {
    updateStore((prev) => ({
      ...prev,
      tasks: prev.tasks.map((t) =>
        t.id === taskId
          ? {
              ...t,
              date: addDaysToDateStr(t.date, 1),
              status: 'postponed',
              updatedAt: new Date().toISOString(),
            }
          : t,
      ),
    }));
  };

  const updateActualMinutes = (taskId: string, actualMinutes: number) => {
    updateStore((prev) => ({
      ...prev,
      tasks: prev.tasks.map((t) =>
        t.id === taskId
          ? { ...t, actualMinutes: Math.max(0, actualMinutes), updatedAt: new Date().toISOString() }
          : t,
      ),
    }));
  };

  const deleteTask = (taskId: string) => {
    updateStore((prev) => ({
      ...prev,
      tasks: prev.tasks.filter((t) => t.id !== taskId),
    }));
  };

  const addCategory = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCatName.trim()) return;
    const cat: TaskCategory = {
      id: `cat_${Date.now()}`,
      name: newCatName.trim(),
      color: newCatColor,
      targetDailyMinutes: newCatTarget,
      kind: 'custom',
    };
    updateStore((prev) => ({
      ...prev,
      taskCategories: [...prev.taskCategories, cat],
    }));
    setNewCatName('');
  };

  const formatTimer = (totalSeconds: number) => {
    const hrs = Math.floor(totalSeconds / 3600);
    const mins = Math.floor((totalSeconds % 3600) / 60);
    const secs = totalSeconds % 60;
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };

  return (
    <div className="space-y-6">
      {/* Live Focus Timer & Time Debt Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <section className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Live Focus Timer & Actual Effort Tracker
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Tracked sessions automatically update your task actual minutes and matching category goals.
              </p>
            </div>
            {runningFocus && (
              <span className="font-mono text-xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
                {formatTimer(runningElapsedSec)}
              </span>
            )}
          </div>

          {shiftState.isOnDuty ? (
            <div className="p-4 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs text-amber-900 dark:text-amber-200 flex items-start gap-3">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold">
                  Time Management Paused — Active Office Duty ({shiftState.currentShift.name})
                </p>
                <p className="mt-0.5 opacity-90">
                  Personal time tracking cannot run while you are checked in at the office. It will automatically reactivate the moment you check out.
                </p>
              </div>
            </div>
          ) : runningFocus ? (
            <div className="p-4 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-slate-900 dark:text-white">
                  Active Focus: {runningFocus.title}
                </p>
                <p className="text-xs text-slate-600 dark:text-slate-300 mt-0.5 tabular-nums">
                  {categoryMap.get(runningFocus.categoryId)?.name ?? 'General'} · Started at{' '}
                  {formatIsoToDhaka12h(runningFocus.startedAtIso)} · {runningElapsedMin}m elapsed
                </p>
              </div>
              <button
                type="button"
                onClick={stopFocusSession}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-rose-600 hover:bg-rose-700 text-white shrink-0"
              >
                <Square className="w-3.5 h-3.5" />
                <span>Stop & Log Session</span>
              </button>
            </div>
          ) : (
            <form onSubmit={startFocusSession} className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
              <select
                value={focusTaskId}
                onChange={(e) => {
                  setFocusTaskId(e.target.value);
                  const found = store.tasks.find((t) => t.id === e.target.value);
                  if (found) setFocusCategoryId(found.categoryId);
                }}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="">Link to task (optional)...</option>
                {store.tasks
                  .filter((t) => t.status !== 'completed')
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
              </select>
              <input
                type="text"
                placeholder="Focus session title..."
                value={focusTitle}
                onChange={(e) => setFocusTitle(e.target.value)}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <select
                value={focusCategoryId}
                onChange={(e) => setFocusCategoryId(e.target.value)}
                className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                {store.taskCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Start Focus</span>
              </button>
            </form>
          )}

          {store.focusSessions.filter((f) => f.status === 'completed').length > 0 && (
            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex flex-wrap gap-4 text-xs text-slate-500">
              <span className="font-medium text-slate-700 dark:text-slate-300">Recent Sessions:</span>
              {store.focusSessions
                .filter((f) => f.status === 'completed')
                .slice(0, 3)
                .map((s) => (
                  <span key={s.id} className="tabular-nums">
                    {s.title} ({s.durationMinutes}m)
                  </span>
                ))}
            </div>
          )}
        </section>

        {/* Time Debt Tracker */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Cumulative Time Debt (Planned vs Actual)
          </p>
          <p className="text-2xl font-bold font-mono tabular-nums text-amber-600 dark:text-amber-400">
            {formatDuration(timeDebtStats.totalDebtMinutes)}
          </p>
          {timeDebtStats.breakdown.length === 0 ? (
            <p className="text-xs text-emerald-600 dark:text-emerald-400">
              Zero unfulfilled planned task hours up to today.
            </p>
          ) : (
            <div className="space-y-1 text-xs text-slate-600 dark:text-slate-300">
              {timeDebtStats.breakdown.slice(0, 4).map((b) => (
                <div key={b.catId} className="flex justify-between tabular-nums">
                  <span className="truncate">{b.name}</span>
                  <span className="font-mono font-medium">-{formatDuration(b.mins)}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Category Goal Matrix & Weekly/30-Day Milestones (Shown prominently in Time Management mode) */}
      {mode === 'time' && (
        <>
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Goal & Milestone Tracker (Weekly / Monthly / 30-Day Challenges)
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Track multi-week coding, MLOps, or exam preparation milestones automatically or manually.
                </p>
              </div>
            </div>

            <form onSubmit={createGoal} className="grid grid-cols-1 sm:grid-cols-5 gap-3 text-xs">
              <input
                type="text"
                required
                placeholder="Goal title (e.g. 30-Day FastAPI + PostgreSQL Mastery)"
                value={goalTitle}
                onChange={(e) => setGoalTitle(e.target.value)}
                className="sm:col-span-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <select
                value={goalCategoryId}
                onChange={(e) => setGoalCategoryId(e.target.value)}
                className="px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                {store.taskCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <div className="flex gap-2">
                <select
                  value={goalTimeframe}
                  onChange={(e) => setGoalTimeframe(e.target.value as GoalMilestone['timeframe'])}
                  className="w-full px-2 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                >
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                  <option value="custom_30d">30-Day</option>
                </select>
                <input
                  type="number"
                  min={1}
                  max={300}
                  value={goalTargetHours}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    setGoalTargetHours(Number.isFinite(n) && n >= 1 ? n : 1);
                  }}
                  className="w-20 px-2 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  title="Target Hours"
                />
              </div>
              <button
                type="submit"
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 font-semibold rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900"
              >
                <Target className="w-3.5 h-3.5" />
                <span>Add Goal</span>
              </button>
            </form>

            {store.goals.length === 0 ? (
              <p className="text-xs text-slate-500">No active milestones added yet.</p>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {store.goals.map((g) => {
                  const pct = Math.min(
                    100,
                    Math.round((g.loggedMinutes / Math.max(1, g.targetMinutes)) * 100),
                  );
                  return (
                    <div
                      key={g.id}
                      className="p-4 rounded-lg border border-slate-200 dark:border-slate-800 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-semibold text-slate-900 dark:text-white">
                            {g.title}
                          </p>
                          <p className="text-xs text-slate-500 tabular-nums">
                            {categoryMap.get(g.categoryId)?.name ?? 'General'} · {g.timeframe} · Ends {g.endDate}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => deleteGoal(g.id)}
                          className="text-slate-400 hover:text-rose-600 p-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                        <span>
                          {formatDuration(g.loggedMinutes)} / {formatDuration(g.targetMinutes)}
                        </span>
                        <span>{pct}%</span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                        <div className="h-full bg-blue-600" style={{ width: `${pct}%` }} />
                      </div>
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => incrementGoalMinutes(g.id, 30)}
                          className="px-2.5 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          +30m Logged
                        </button>
                        <button
                          type="button"
                          onClick={() => incrementGoalMinutes(g.id, 60)}
                          className="px-2.5 py-1 text-[11px] font-medium rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          +1h Logged
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                  Life Goal Categories & Daily Targets
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Configure your coding, AI/MLOps, government exam prep, sleep (6h), health, and family targets
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {store.taskCategories.map((cat) => {
                const loggedToday = store.tasks
                  .filter((t) => t.categoryId === cat.id && t.date === today)
                  .reduce(
                    (acc, t) =>
                      acc + (t.actualMinutes || (t.status === 'completed' ? t.durationMinutes : 0)),
                    0,
                  );
                return (
                  <div
                    key={cat.id}
                    className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 space-y-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-slate-900 dark:text-white truncate">
                        {cat.name}
                      </span>
                      <span className="text-xs font-mono tabular-nums text-slate-500 shrink-0">
                        {formatDuration(loggedToday)} / {formatDuration(cat.targetDailyMinutes)}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      <span className="text-slate-500">Target (min/day):</span>
                      <input
                        type="number"
                        min={10}
                        max={720}
                        value={cat.targetDailyMinutes}
                        onChange={(e) => {
                          const raw = Number(e.target.value);
                          const val = Number.isFinite(raw) ? Math.max(10, raw) : cat.targetDailyMinutes;
                          updateStore((prev) => ({
                            ...prev,
                            taskCategories: prev.taskCategories.map((c) =>
                              c.id === cat.id ? { ...c, targetDailyMinutes: val } : c,
                            ),
                          }));
                        }}
                        className="w-20 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono tabular-nums"
                      />
                    </div>
                  </div>
                );
              })}
            </div>

            <form
              onSubmit={addCategory}
              className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-end gap-3"
            >
              <div>
                <label className="block text-xs text-slate-500 mb-1">New Category Name</label>
                <input
                  type="text"
                  placeholder="e.g., Open Source Contributions"
                  value={newCatName}
                  onChange={(e) => setNewCatName(e.target.value)}
                  className="px-3 py-1.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 w-60"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-500 mb-1">Daily Target (min)</label>
                <input
                  type="number"
                  min={10}
                  value={newCatTarget}
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    setNewCatTarget(Number.isFinite(n) && n >= 10 ? n : 10);
                  }}
                  className="px-3 py-1.5 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono w-28"
                />
              </div>
              <div>
                <label className="block text-xs text-slate-500 mb-1">Color</label>
                <input
                  type="color"
                  value={newCatColor}
                  onChange={(e) => setNewCatColor(e.target.value)}
                  className="h-9 w-12 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                />
              </div>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Add Category</span>
              </button>
            </form>
          </section>
        </>
      )}

      {/* Task Creation + Task Board */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* New Activity Form */}
        <form
          onSubmit={createTask}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3 h-fit"
        >
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            Schedule Activity / Task
          </h3>
          <div>
            <label className="block text-xs text-slate-500 mb-1">Task Name</label>
            <input
              type="text"
              required
              placeholder="e.g., Build FastAPI background worker"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">Category</label>
            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              {store.taskCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-500 mb-1">Date</label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full px-2.5 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">Priority</label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as TaskPriority)}
                className="w-full px-2.5 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="high">High</option>
                <option value="medium">Medium</option>
                <option value="low">Low</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-500 mb-1">Start Time</label>
              <input
                type="time"
                value={startTime}
                onChange={(e) => setStartTime(e.target.value)}
                className="w-full px-2.5 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-500 mb-1">End Time</label>
              <input
                type="time"
                value={endTime}
                onChange={(e) => setEndTime(e.target.value)}
                className="w-full px-2.5 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs text-slate-500 mb-1">Notes</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Objectives, references, or chapters..."
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
            <input
              type="checkbox"
              checked={reminderEnabled}
              onChange={(e) => setReminderEnabled(e.target.checked)}
            />
            <span>Enable reminder notification at start time</span>
          </label>
          {slotError && (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 text-xs text-rose-800 dark:text-rose-200 space-y-2">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{slotError.message}</span>
              </div>
              {slotError.suggestedSlot && (
                <button
                  type="button"
                  onClick={() => {
                    setStartTime(slotError.suggestedSlot!.startTime);
                    setEndTime(slotError.suggestedSlot!.endTime);
                    setSlotError(null);
                  }}
                  className="px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-700 text-white font-semibold"
                >
                  Use Suggested Free Slot ({slotError.suggestedSlot.startTime}–{slotError.suggestedSlot.endTime})
                </button>
              )}
            </div>
          )}
          <button
            type="submit"
            className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2.5 text-sm font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
          >
            <Plus className="w-4 h-4" />
            <span>Add Task</span>
          </button>
        </form>

        {/* Task List */}
        <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-950 rounded-lg border border-slate-200 dark:border-slate-800">
              {(['all', 'pending', 'completed', 'postponed'] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-3 py-1 text-xs font-medium rounded-md capitalize ${
                    statusFilter === st
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-500'
                  }`}
                >
                  {st}
                </button>
              ))}
            </div>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              <option value="all">All Categories</option>
              {store.taskCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {filteredTasks.length === 0 ? (
              <p className="py-10 text-center text-sm text-slate-500 dark:text-slate-400">
                No tasks match this filter.
              </p>
            ) : (
              filteredTasks.map((t) => {
                const cat = categoryMap.get(t.categoryId);
                return (
                  <div
                    key={t.id}
                    className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <button
                        type="button"
                        onClick={() => toggleStatus(t.id)}
                        className={`mt-0.5 w-5 h-5 rounded border flex items-center justify-center shrink-0 ${
                          t.status === 'completed'
                            ? 'bg-emerald-600 border-emerald-600 text-white'
                            : 'border-slate-300 dark:border-slate-600'
                        }`}
                        aria-label={`Toggle ${t.title}`}
                      >
                        {t.status === 'completed' && <Check className="w-3.5 h-3.5" />}
                      </button>
                      <div className="min-w-0">
                        <p
                          className={`text-sm font-medium ${
                            t.status === 'completed'
                              ? 'line-through text-slate-400'
                              : 'text-slate-900 dark:text-white'
                          }`}
                        >
                          {t.title}
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                          {cat?.name ?? 'General'} · {t.date} · {t.startTime}–{t.endTime} ({formatDuration(t.durationMinutes)}) · {t.priority}
                        </p>
                        {t.notes && (
                          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">{t.notes}</p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <label className="inline-flex items-center gap-1 text-xs text-slate-500">
                        <Clock className="w-3 h-3" />
                        <input
                          type="number"
                          min={0}
                          max={600}
                          value={t.actualMinutes}
                          onChange={(e) => {
                            const n = Number(e.target.value);
                            updateActualMinutes(t.id, Number.isFinite(n) && n >= 0 ? n : 0);
                          }}
                          className="w-14 px-1.5 py-1 text-xs font-mono rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                          title="Actual minutes spent"
                        />
                        <span>m</span>
                      </label>
                      <button
                        type="button"
                        onClick={() => postponeTask(t.id)}
                        title="Postpone to next day"
                        className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-amber-600"
                      >
                        <CalendarPlus className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteTask(t.id)}
                        className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-400 hover:text-rose-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
