import React, { useMemo, useState } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Flame, Plus } from 'lucide-react';
import { useLifeSync } from '../../context/LifeSyncContext.tsx';
import type { WeeklyReview } from '../../types/lifesync.ts';
import { addDaysToDateStr, formatDuration, getDhakaDateStr } from '../../utils/dhakaTime.ts';

export const AnalyticsModule: React.FC = () => {
  const { store, updateStore } = useLifeSync();
  const [range, setRange] = useState<'week' | 'month'>('week');
  const today = getDhakaDateStr();

  // Weekly / Sunday Review Form State
  const [wins, setWins] = useState('');
  const [misses, setMisses] = useState('');
  const [nextFocus, setNextFocus] = useState('');

  const cutoffDate = useMemo(
    () => (range === 'week' ? addDaysToDateStr(today, -6) : `${today.slice(0, 8)}01`),
    [range, today],
  );

  const periodTasks = useMemo(
    () => store.tasks.filter((t) => t.date >= cutoffDate && t.date <= today),
    [store.tasks, cutoffDate, today],
  );

  const periodAttendance = useMemo(
    () => store.attendanceRecords.filter((r) => r.date >= cutoffDate && r.date <= today),
    [store.attendanceRecords, cutoffDate, today],
  );

  const categoryMap = useMemo(
    () => new Map(store.taskCategories.map((c) => [c.id, c])),
    [store.taskCategories],
  );

  const metrics = useMemo(() => {
    const sumActualByKind = (kinds: string[]) =>
      periodTasks
        .filter((t) => kinds.includes(categoryMap.get(t.categoryId)?.kind ?? ''))
        .reduce((acc, t) => acc + t.actualMinutes, 0);

    const codingMin = sumActualByKind(['coding']);
    const learningMin = sumActualByKind(['learning', 'ai_mlops']);
    const govPrepMin = sumActualByKind(['gov_prep']);
    const personalMin = sumActualByKind(['personal_dev', 'health', 'family']);
    const completedCount = periodTasks.filter((t) => t.status === 'completed').length;
    const incompleteCount = periodTasks.filter((t) => t.status !== 'completed').length;
    const completionPct =
      periodTasks.length > 0 ? Math.round((completedCount / periodTasks.length) * 100) : 0;

    const timeDebtMin = periodTasks.reduce(
      (sum, t) => sum + Math.max(0, t.durationMinutes - t.actualMinutes),
      0,
    );

    const sleepBlocks = store.dailySchedules.filter(
      (b) => b.date >= cutoffDate && b.date <= today && b.blockType === 'sleep',
    );
    const avgSleepMin =
      sleepBlocks.length > 0
        ? Math.round(sleepBlocks.reduce((s, b) => s + b.durationMinutes, 0) / sleepBlocks.length)
        : store.settings.sleepTargetMinutes;

    // Productivity & Attendance Streaks (consecutive days backwards from today/yesterday)
    let attendanceStreak = 0;
    for (let offset = 0; offset < 30; offset++) {
      const d = addDaysToDateStr(today, -offset);
      const rec = store.attendanceRecords.find((r) => r.date === d);
      if (rec && (rec.status === 'present' || rec.status === 'late')) {
        attendanceStreak++;
      } else if (offset > 0) {
        break;
      }
    }

    let studyStreak = 0;
    for (let offset = 0; offset < 30; offset++) {
      const d = addDaysToDateStr(today, -offset);
      const hasCompleted = store.tasks.some((t) => t.date === d && t.status === 'completed');
      const hasFocus = store.focusSessions.some((f) => f.date === d && f.status === 'completed');
      if (hasCompleted || hasFocus) {
        studyStreak++;
      } else if (offset > 0) {
        break;
      }
    }

    const attRate =
      periodAttendance.length > 0
        ? Math.round(
            (periodAttendance.filter((r) => r.status === 'present' || r.status === 'late').length /
              periodAttendance.length) *
              100,
          )
        : 100;
    const sleepScore = avgSleepMin >= 360 ? 10 : 4;
    const lifeScore = Math.min(100, Math.round(attRate * 0.45 + completionPct * 0.45 + sleepScore));

    return {
      codingMin,
      learningMin,
      govPrepMin,
      personalMin,
      completedCount,
      incompleteCount,
      completionPct,
      avgSleepMin,
      timeDebtMin,
      attendanceStreak,
      studyStreak,
      lifeScore,
    };
  }, [
    periodTasks,
    categoryMap,
    store.dailySchedules,
    store.settings.sleepTargetMinutes,
    store.attendanceRecords,
    store.tasks,
    store.focusSessions,
    periodAttendance,
    cutoffDate,
    today,
  ]);

  // Planned vs Actual Chart Data by Category
  const plannedVsActualData = useMemo(() => {
    const map = new Map<string, { name: string; plannedHrs: number; actualHrs: number }>();
    for (const t of periodTasks) {
      const cat = categoryMap.get(t.categoryId);
      const key = cat?.id ?? 'other';
      const existing = map.get(key) ?? {
        name: cat?.name.split('&')[0].trim() ?? 'Other',
        plannedHrs: 0,
        actualHrs: 0,
      };
      existing.plannedHrs += t.durationMinutes / 60;
      existing.actualHrs += t.actualMinutes / 60;
      map.set(key, existing);
    }
    return Array.from(map.values()).map((r) => ({
      name: r.name,
      Planned: Number(r.plannedHrs.toFixed(1)),
      Actual: Number(r.actualHrs.toFixed(1)),
    }));
  }, [periodTasks, categoryMap]);

  // Honest 24h-normalized Life Time Distribution
  const timeDistributionData = useMemo(() => {
    const daysCount = range === 'week' ? 7 : Math.max(1, Number(today.slice(8, 10)));
    const totalWindowMin = daysCount * 1440;

    const officeAndCommuteMin = periodAttendance.reduce(
      (sum, r) => sum + r.grossMinutes + (r.checkOutIso ? store.settings.commuteMinutes * 2 : 0),
      0,
    );
    const restAndSleepMin = daysCount * (store.settings.sleepTargetMinutes + 90);
    const focusMin = metrics.codingMin + metrics.learningMin + metrics.govPrepMin;
    const personalMin = metrics.personalMin;
    const untrackedMin = Math.max(
      0,
      totalWindowMin - (officeAndCommuteMin + restAndSleepMin + focusMin + personalMin),
    );

    return [
      { name: 'Office & Commute', value: Math.round(officeAndCommuteMin / 60), color: '#3b82f6' },
      { name: 'Sleep & Daily Rest', value: Math.round(restAndSleepMin / 60), color: '#6366f1' },
      { name: 'Coding / AI / Gov Prep', value: Math.round(focusMin / 60), color: '#10b981' },
      { name: 'Personal & Family', value: Math.round(personalMin / 60), color: '#ec4899' },
      { name: 'Genuinely Untracked', value: Math.round(untrackedMin / 60), color: '#94a3b8' },
    ].filter((d) => d.value > 0);
  }, [range, today, periodAttendance, store.settings, metrics]);

  const saveWeeklyReview = (e: React.FormEvent) => {
    e.preventDefault();
    if (!wins.trim() && !nextFocus.trim()) return;
    const rev: WeeklyReview = {
      id: `rev_${Date.now()}`,
      weekStartDate: addDaysToDateStr(today, -6),
      weekEndDate: today,
      wins: wins.trim() || 'Maintained attendance discipline',
      misses: misses.trim() || 'None logged',
      nextWeekFocus: nextFocus.trim() || 'Sustain coding + exam prep targets',
      lifeScore: metrics.lifeScore,
      createdAtIso: new Date().toISOString(),
    };
    updateStore((prev) => ({
      ...prev,
      weeklyReviews: [rev, ...prev.weeklyReviews],
    }));
    setWins('');
    setMisses('');
    setNextFocus('');
  };

  return (
    <div className="space-y-6">
      {/* Period Switch */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            Personal Productivity, Streaks & Life Audit
          </h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Computed directly from logged tasks, focus sessions, sleep targets, and office records ({cutoffDate} to {today})
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg w-fit">
          <button
            type="button"
            onClick={() => setRange('week')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md ${
              range === 'week'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-500'
            }`}
          >
            Last 7 Days
          </button>
          <button
            type="button"
            onClick={() => setRange('month')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md ${
              range === 'month'
                ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                : 'text-slate-500'
            }`}
          >
            This Month
          </button>
        </div>
      </div>

      {/* KPI Row + Streaks & Life Progress Score */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <p className="text-xs text-slate-500">Life Progress Score</p>
          <p className="text-xl font-bold font-mono tabular-nums mt-1 text-blue-600 dark:text-blue-400">
            {metrics.lifeScore}/100
          </p>
          <p className="text-[11px] text-slate-500 tabular-nums">
            <Flame className="w-3 h-3 inline text-amber-500 mr-1" />
            {metrics.attendanceStreak}d work · {metrics.studyStreak}d study streak
          </p>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <p className="text-xs text-slate-500">Coding Hours</p>
          <p className="text-xl font-bold font-mono tabular-nums mt-1">
            {formatDuration(metrics.codingMin)}
          </p>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <p className="text-xs text-slate-500">AI & Tech Learning</p>
          <p className="text-xl font-bold font-mono tabular-nums mt-1">
            {formatDuration(metrics.learningMin)}
          </p>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <p className="text-xs text-slate-500">Govt Exam Prep</p>
          <p className="text-xl font-bold font-mono tabular-nums mt-1">
            {formatDuration(metrics.govPrepMin)}
          </p>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <p className="text-xs text-slate-500">Avg Sleep / Time Debt</p>
          <p className="text-xl font-bold font-mono tabular-nums mt-1">
            {formatDuration(metrics.avgSleepMin)}
          </p>
          <p className="text-[11px] text-amber-600 dark:text-amber-400 tabular-nums">
            Debt: {formatDuration(metrics.timeDebtMin)}
          </p>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4">
          <p className="text-xs text-slate-500">Task Completion</p>
          <p className="text-xl font-bold font-mono tabular-nums mt-1">
            {metrics.completionPct}%
          </p>
          <p className="text-[11px] text-slate-500 tabular-nums">
            {metrics.completedCount} done · {metrics.incompleteCount} open
          </p>
        </div>
      </div>

      {/* Charts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-white mb-1">
            Planned vs. Actual Hours by Focus Area
          </h4>
          <p className="text-xs text-slate-500 mb-4">
            Compare scheduled estimates against actual logged minutes
          </p>
          {plannedVsActualData.length === 0 ? (
            <div className="h-64 flex items-center justify-center text-sm text-slate-500">
              No tasks logged in this period yet.
            </div>
          ) : (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={plannedVsActualData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.2)" />
                  <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} unit="h" />
                  <Tooltip />
                  <Legend />
                  <Bar dataKey="Planned" fill="#94a3b8" radius={[4, 4, 0, 0]} />
                  <Bar dataKey="Actual" fill="#2563eb" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-white mb-1">
            Time Distribution (Rest Separated from Untracked)
          </h4>
          <p className="text-xs text-slate-500 mb-4">
            Sleep (6h) and meals/rest are explicitly protected and never labeled as wasted time
          </p>
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie
                  data={timeDistributionData}
                  dataKey="value"
                  nameKey="name"
                  cx="50%"
                  cy="50%"
                  innerRadius={52}
                  outerRadius={88}
                  paddingAngle={2}
                >
                  {timeDistributionData.map((entry) => (
                    <Cell key={entry.name} fill={entry.color} />
                  ))}
                </Pie>
                <Tooltip formatter={(val) => `${val ?? 0} hrs`} />
                <Legend />
              </PieChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Weekly / Sunday Review & Monthly Life Audit */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <form
          onSubmit={saveWeeklyReview}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3"
        >
          <div>
            <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
              Weekly / Sunday Self-Review
            </h4>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Reflect on your week&apos;s coding/study wins, time debt causes, and next week&apos;s top focus.
            </p>
          </div>
          <div className="space-y-2.5 text-xs">
            <input
              type="text"
              placeholder="Key Wins (e.g. Zero late check-ins, finished FastAPI module)"
              value={wins}
              onChange={(e) => setWins(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
            <input
              type="text"
              placeholder="Misses / Time Debt Drivers"
              value={misses}
              onChange={(e) => setMisses(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
            <input
              type="text"
              placeholder="Next Week Primary Priority"
              value={nextFocus}
              onChange={(e) => setNextFocus(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <button
            type="submit"
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Save Weekly Review (Score: {metrics.lifeScore})</span>
          </button>
        </form>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
          <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
            Weekly Review & Monthly Life Audit History ({store.weeklyReviews.length})
          </h4>
          {store.weeklyReviews.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No weekly reviews recorded yet. Log your Sunday review on the left to build your personal progress archive.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-56 overflow-y-auto">
              {store.weeklyReviews.map((rv) => (
                <div key={rv.id} className="py-2.5 text-xs space-y-1">
                  <div className="flex justify-between font-medium text-slate-900 dark:text-white tabular-nums">
                    <span>
                      {rv.weekStartDate} – {rv.weekEndDate}
                    </span>
                    <span className="font-mono text-blue-600 dark:text-blue-400">
                      Score {rv.lifeScore}/100
                    </span>
                  </div>
                  <p className="text-slate-600 dark:text-slate-300">Wins: {rv.wins}</p>
                  <p className="text-slate-500">Next Focus: {rv.nextWeekFocus}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
