import React, { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Edit3 } from 'lucide-react';
import { useLifeSync } from '../../context/LifeSyncContext.tsx';
import { isDateHolidayOrWeekend, resolveShiftForDate } from '../../services/attendanceEngine.ts';
import type { AttendanceStatus } from '../../types/lifesync.ts';
import {
  formatDuration,
  formatIsoToDhaka12h,
  getDhakaDateStr,
  getDhakaParts,
  getMonthDateList,
  getWeekdayOfDateStr,
} from '../../utils/dhakaTime.ts';
import { CorrectionModal } from '../CorrectionModal.tsx';
import { StatusLabel } from '../StatusLabel.tsx';

const WEEKDAY_HEADERS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export const CalendarModule: React.FC = () => {
  const { store } = useLifeSync();
  const today = getDhakaDateStr();
  const { year: initY, month: initM } = getDhakaParts();

  const [viewYear, setViewYear] = useState(initY);
  const [viewMonth, setViewMonth] = useState(initM);
  const [selectedDate, setSelectedDate] = useState(today);
  const [correctingDate, setCorrectingDate] = useState<string | null>(null);

  const monthDates = useMemo(() => getMonthDateList(viewYear, viewMonth), [viewYear, viewMonth]);
  const leadingBlanks = useMemo(() => getWeekdayOfDateStr(monthDates[0]), [monthDates]);

  const prevMonth = () => {
    if (viewMonth === 1) {
      setViewYear((y) => y - 1);
      setViewMonth(12);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const nextMonth = () => {
    if (viewMonth === 12) {
      setViewYear((y) => y + 1);
      setViewMonth(1);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const getCellInfo = (dateStr: string) => {
    const rec = store.attendanceRecords.find((r) => r.date === dateStr);
    const { isHoliday, isWeekend, holiday } = isDateHolidayOrWeekend(
      dateStr,
      store.holidays,
      store.weekendSettings,
    );
    const shift = resolveShiftForDate(
      dateStr,
      store.shifts,
      store.shiftAssignments,
      store.settings.defaultShiftId,
    );

    let effectiveStatus: AttendanceStatus | 'upcoming' = 'upcoming';
    if (rec) {
      effectiveStatus = rec.status;
    } else if (isHoliday) {
      effectiveStatus = 'holiday';
    } else if (isWeekend) {
      effectiveStatus = 'weekend';
    } else if (dateStr < today) {
      effectiveStatus = 'absent';
    }

    return { rec, isHoliday, isWeekend, holiday, shift, effectiveStatus };
  };

  const selectedInfo = getCellInfo(selectedDate);
  const selectedCorrections = store.attendanceCorrections.filter((c) => c.date === selectedDate);
  const monthLabel = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(
    new Date(Date.UTC(viewYear, viewMonth - 1, 15)),
  );

  const cellStyleFor = (status: AttendanceStatus | 'upcoming', hasOvertime: boolean) => {
    if (hasOvertime) {
      return 'border-indigo-300 dark:border-indigo-800 bg-indigo-50/60 dark:bg-indigo-950/30';
    }
    switch (status) {
      case 'present':
        return 'border-emerald-200 dark:border-emerald-900 bg-emerald-50/50 dark:bg-emerald-950/20';
      case 'late':
        return 'border-amber-200 dark:border-amber-900 bg-amber-50/50 dark:bg-amber-950/20';
      case 'missing_checkin':
      case 'missing_checkout':
        return 'border-orange-300 dark:border-orange-800 bg-orange-50/60 dark:bg-orange-950/30';
      case 'absent':
        return 'border-rose-200 dark:border-rose-900 bg-rose-50/40 dark:bg-rose-950/20';
      case 'holiday':
        return 'border-sky-200 dark:border-sky-900 bg-sky-50/50 dark:bg-sky-950/20';
      case 'leave':
        return 'border-violet-200 dark:border-violet-900 bg-violet-50/50 dark:bg-violet-950/20';
      default:
        return 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900';
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      {/* Monthly Grid */}
      <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-lg font-semibold text-slate-900 dark:text-white">{monthLabel}</h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={prevMonth}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="Previous month"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => {
                setViewYear(initY);
                setViewMonth(initM);
                setSelectedDate(today);
              }}
              className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
            >
              Today
            </button>
            <button
              type="button"
              onClick={nextMonth}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="Next month"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Accessible Text+Color Legend */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600 dark:text-slate-400 pb-2 border-b border-slate-100 dark:border-slate-800">
          <StatusLabel status="present" compact />
          <StatusLabel status="late" compact />
          <StatusLabel status="absent" compact />
          <StatusLabel status="missing_checkout" compact />
          <StatusLabel status="holiday" compact />
          <StatusLabel status="weekend" compact />
          <StatusLabel status="leave" compact />
          <StatusLabel status="overtime" compact />
        </div>

        <div className="grid grid-cols-7 gap-2 text-center text-xs font-medium text-slate-500 dark:text-slate-400">
          {WEEKDAY_HEADERS.map((d) => (
            <div key={d} className="py-1">
              {d}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-2">
          {Array.from({ length: leadingBlanks }).map((_, idx) => (
            <div key={`blank_${idx}`} className="h-20 rounded-lg bg-slate-50/40 dark:bg-slate-950/30" />
          ))}

          {monthDates.map((dStr) => {
            const dayNum = Number(dStr.slice(8, 10));
            const info = getCellInfo(dStr);
            const isSelected = dStr === selectedDate;
            const hasOvertime = Boolean(info.rec && info.rec.overtimeMinutes > 0);
            const shortCode =
              info.effectiveStatus === 'present'
                ? hasOvertime
                  ? 'OT+'
                  : 'OK'
                : info.effectiveStatus === 'late'
                  ? `L ${info.rec?.lateMinutes ?? 0}m`
                  : info.effectiveStatus === 'missing_checkout'
                    ? 'No Out'
                    : info.effectiveStatus === 'missing_checkin'
                      ? 'No In'
                      : info.effectiveStatus === 'holiday'
                        ? 'Holiday'
                        : info.effectiveStatus === 'weekend'
                          ? 'Wknd'
                          : info.effectiveStatus === 'leave'
                            ? 'Leave'
                            : info.effectiveStatus === 'absent'
                              ? 'Absent'
                              : info.shift.code.slice(0, 3);

            return (
              <button
                key={dStr}
                type="button"
                onClick={() => setSelectedDate(dStr)}
                className={`h-20 p-2 rounded-lg border text-left flex flex-col justify-between transition-all ${cellStyleFor(
                  info.effectiveStatus,
                  hasOvertime,
                )} ${isSelected ? 'ring-2 ring-blue-600 dark:ring-blue-400' : ''}`}
              >
                <div className="flex items-center justify-between w-full">
                  <span
                    className={`text-xs font-mono tabular-nums font-semibold ${
                      dStr === today ? 'text-blue-600 dark:text-blue-400' : ''
                    }`}
                  >
                    {dayNum}
                  </span>
                  {info.rec?.hasCorrections && (
                    <span className="text-[10px] text-blue-600 dark:text-blue-400">Ed</span>
                  )}
                </div>
                <span className="text-[11px] font-medium truncate text-slate-700 dark:text-slate-200">
                  {shortCode}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Selected Date Inspector */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-200 dark:border-slate-800">
          <div>
            <p className="text-xs font-mono text-slate-500 dark:text-slate-400">{selectedDate}</p>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white mt-0.5">
              Daily Attendance Detail
            </h3>
          </div>
          <button
            type="button"
            onClick={() => setCorrectingDate(selectedDate)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
          >
            <Edit3 className="w-3.5 h-3.5" />
            <span>Review & Correct</span>
          </button>
        </div>

        <div className="space-y-3 text-sm">
          <div className="flex items-center justify-between">
            <span className="text-slate-500 dark:text-slate-400">Status</span>
            {selectedInfo.effectiveStatus === 'upcoming' ? (
              <span className="text-xs text-slate-500">Scheduled</span>
            ) : (
              <StatusLabel status={selectedInfo.effectiveStatus} />
            )}
          </div>

          <div className="flex items-center justify-between">
            <span className="text-slate-500 dark:text-slate-400">Assigned Shift</span>
            <span className="font-medium">{selectedInfo.shift.name}</span>
          </div>

          {selectedInfo.holiday && (
            <div className="flex items-center justify-between">
              <span className="text-slate-500 dark:text-slate-400">Holiday</span>
              <span className="font-medium text-sky-600 dark:text-sky-400">
                {selectedInfo.holiday.name}
              </span>
            </div>
          )}

          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2 text-xs">
            <div className="flex justify-between">
              <span className="text-slate-500">Check-In</span>
              <span className="font-mono tabular-nums">
                {formatIsoToDhaka12h(selectedInfo.rec?.checkInIso)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Check-Out</span>
              <span className="font-mono tabular-nums">
                {formatIsoToDhaka12h(selectedInfo.rec?.checkOutIso)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Late Minutes</span>
              <span className="font-mono tabular-nums">{selectedInfo.rec?.lateMinutes ?? 0}m</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Break Duration</span>
              <span className="font-mono tabular-nums">{selectedInfo.rec?.breakMinutes ?? 0}m</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Net Working Hours</span>
              <span className="font-mono tabular-nums font-semibold">
                {formatDuration(selectedInfo.rec?.netWorkingMinutes ?? 0)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Overtime / Deficit</span>
              <span className="font-mono tabular-nums">
                +{formatDuration(selectedInfo.rec?.overtimeMinutes ?? 0)} / -
                {formatDuration(selectedInfo.rec?.deficitMinutes ?? 0)}
              </span>
            </div>
          </div>

          {selectedInfo.rec?.notes && (
            <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 text-xs text-slate-600 dark:text-slate-300">
              {selectedInfo.rec.notes}
            </div>
          )}

          {selectedCorrections.length > 0 && (
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-2">
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Audit Corrections ({selectedCorrections.length})
              </p>
              {selectedCorrections.map((c) => (
                <div key={c.id} className="text-xs text-slate-500 dark:text-slate-400">
                  {c.field}: {c.reason}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {correctingDate && (
        <CorrectionModal
          date={correctingDate}
          existingRecord={store.attendanceRecords.find((r) => r.date === correctingDate)}
          onClose={() => setCorrectingDate(null)}
        />
      )}
    </div>
  );
};
