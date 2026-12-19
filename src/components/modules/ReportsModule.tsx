import React, { useMemo, useState } from 'react';
import { Download, FileSpreadsheet, FileText, Settings2 } from 'lucide-react';
import { useLifeSync } from '../../context/LifeSyncContext.tsx';
import { computeMonthlyAttendanceSummary } from '../../services/attendanceEngine.ts';
import { exportMonthlyExcelReport, exportMonthlyPdfReport } from '../../services/exportService.ts';
import type { FinePolicy } from '../../types/lifesync.ts';
import { formatDuration, getDhakaParts } from '../../utils/dhakaTime.ts';

export const ReportsModule: React.FC = () => {
  const { store, updateStore } = useLifeSync();
  const { year: curY, month: curM } = getDhakaParts();
  const [monthValue, setMonthValue] = useState(
    `${curY}-${String(curM).padStart(2, '0')}`,
  );
  const [showPolicyEditor, setShowPolicyEditor] = useState(false);
  const [policyDraft, setPolicyDraft] = useState<FinePolicy>(store.settings.finePolicy);

  const [selYear, selMonth] = monthValue.split('-').map(Number);

  const summary = useMemo(
    () =>
      computeMonthlyAttendanceSummary({
        year: selYear,
        month1Based: selMonth,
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
    [selYear, selMonth, store],
  );

  const saveFinePolicy = (e: React.FormEvent) => {
    e.preventDefault();
    updateStore((prev) => ({
      ...prev,
      settings: {
        ...prev.settings,
        finePolicy: { ...policyDraft, isConfigured: true },
      },
    }));
    setShowPolicyEditor(false);
  };

  return (
    <div className="space-y-6">
      {/* Header & Exports */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <label className="text-xs font-medium text-slate-500">Report Month:</label>
          <input
            type="month"
            value={monthValue}
            onChange={(e) => setMonthValue(e.target.value)}
            className="px-3 py-1.5 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => setShowPolicyEditor((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Settings2 className="w-3.5 h-3.5" />
            <span>Configure Fine Policy</span>
          </button>

          <button
            type="button"
            onClick={() =>
              exportMonthlyExcelReport({
                summary,
                records: store.attendanceRecords,
                shifts: store.shifts,
                corrections: store.attendanceCorrections,
              })
            }
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Export Excel (.xlsx)</span>
          </button>

          <button
            type="button"
            onClick={() =>
              exportMonthlyPdfReport({
                summary,
                records: store.attendanceRecords,
                shifts: store.shifts,
                userName: store.settings.userName,
              })
            }
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
          >
            <FileText className="w-3.5 h-3.5" />
            <span>Export PDF</span>
          </button>
        </div>
      </div>

      {/* Configurable Fine Policy Editor */}
      {showPolicyEditor && (
        <form
          onSubmit={saveFinePolicy}
          className="bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-900 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Configure Office Fine / Penalty Rules
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Enter your organization&apos;s exact deduction rates. LifeSync never assumes penalty amounts without your configuration.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-4 gap-4 text-xs">
            <div>
              <label className="block text-slate-500 mb-1">Currency</label>
              <input
                type="text"
                value={policyDraft.currency}
                onChange={(e) => setPolicyDraft({ ...policyDraft, currency: e.target.value })}
                className="w-full px-3 py-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-500 mb-1">Late Rate (per minute)</label>
              <input
                type="number"
                step="0.01"
                min={0}
                value={policyDraft.latePerMinuteRate}
                onChange={(e) =>
                  setPolicyDraft({ ...policyDraft, latePerMinuteRate: Number(e.target.value) })
                }
                className="w-full px-3 py-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-500 mb-1">Flat Late Threshold (min)</label>
              <input
                type="number"
                min={0}
                value={policyDraft.flatLateAfterMinutes}
                onChange={(e) =>
                  setPolicyDraft({ ...policyDraft, flatLateAfterMinutes: Number(e.target.value) })
                }
                className="w-full px-3 py-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-500 mb-1">Flat Late Penalty</label>
              <input
                type="number"
                step="0.01"
                min={0}
                value={policyDraft.flatLateAmount}
                onChange={(e) =>
                  setPolicyDraft({ ...policyDraft, flatLateAmount: Number(e.target.value) })
                }
                className="w-full px-3 py-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-500 mb-1">Missing Check-In Penalty</label>
              <input
                type="number"
                step="0.01"
                min={0}
                value={policyDraft.missingCheckInPenalty}
                onChange={(e) =>
                  setPolicyDraft({ ...policyDraft, missingCheckInPenalty: Number(e.target.value) })
                }
                className="w-full px-3 py-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-500 mb-1">Missing Check-Out Penalty</label>
              <input
                type="number"
                step="0.01"
                min={0}
                value={policyDraft.missingCheckOutPenalty}
                onChange={(e) =>
                  setPolicyDraft({ ...policyDraft, missingCheckOutPenalty: Number(e.target.value) })
                }
                className="w-full px-3 py-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-500 mb-1">Deficit Rate (per hour)</label>
              <input
                type="number"
                step="0.01"
                min={0}
                value={policyDraft.deficitPerHourRate}
                onChange={(e) =>
                  setPolicyDraft({ ...policyDraft, deficitPerHourRate: Number(e.target.value) })
                }
                className="w-full px-3 py-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-500 mb-1">Unexcused Absent Penalty</label>
              <input
                type="number"
                step="0.01"
                min={0}
                value={policyDraft.absentDayPenalty}
                onChange={(e) =>
                  setPolicyDraft({ ...policyDraft, absentDayPenalty: Number(e.target.value) })
                }
                className="w-full px-3 py-2 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowPolicyEditor(false)}
              className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700"
            >
              Save Fine Policy
            </button>
          </div>
        </form>
      )}

      {/* Monthly Summary Metrics */}
      <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4">
        {[
          { label: 'Working Days', val: String(summary.totalWorkingDays) },
          { label: 'Present Days', val: String(summary.totalPresentDays) },
          { label: 'Absent Days', val: String(summary.totalAbsentDays) },
          { label: 'Late Days', val: String(summary.totalLateDays) },
          { label: 'Total Late Min', val: `${summary.totalLateMinutes}m` },
          { label: 'Early Departure', val: `${summary.totalEarlyDepartureMinutes}m` },
          { label: 'Expected Work', val: formatDuration(summary.totalExpectedMinutes) },
          { label: 'Actual Net Work', val: formatDuration(summary.totalActualMinutes) },
          { label: 'Hour Deficit', val: formatDuration(summary.totalDeficitMinutes) },
          { label: 'Total Overtime', val: formatDuration(summary.totalOvertimeMinutes) },
          { label: 'Missing Check-In', val: String(summary.missingCheckInCount) },
          { label: 'Missing Check-Out', val: String(summary.missingCheckOutCount) },
        ].map((item) => (
          <div
            key={item.label}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4"
          >
            <p className="text-xs text-slate-500 dark:text-slate-400">{item.label}</p>
            <p className="text-xl font-bold font-mono tabular-nums mt-1">{item.val}</p>
          </div>
        ))}
      </section>

      {/* Estimated Fine Breakdown */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Estimated Fine Calculator
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {summary.fines.isConfigured
                ? `Active policy currency: ${summary.fines.currency}`
                : 'Policy not yet configured. Click "Configure Fine Policy" above to enter your company rules.'}
            </p>
          </div>
          {!summary.fines.isConfigured && (
            <button
              type="button"
              onClick={() => setShowPolicyEditor(true)}
              className="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 text-white w-fit"
            >
              Set Penalty Rates
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div>
            <p className="text-xs text-slate-500">Total Estimated Fine</p>
            <p className="text-2xl font-bold font-mono tabular-nums mt-1 text-rose-600 dark:text-rose-400">
              {summary.fines.isConfigured
                ? `${summary.fines.currency} ${summary.fines.totalEstimatedFine}`
                : 'Not Configured'}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Due to Late Arrival</p>
            <p className="text-lg font-semibold font-mono tabular-nums mt-1">
              {summary.fines.isConfigured ? `${summary.fines.currency} ${summary.fines.lateFine}` : '—'}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Due to Missing Punch</p>
            <p className="text-lg font-semibold font-mono tabular-nums mt-1">
              {summary.fines.isConfigured ? `${summary.fines.currency} ${summary.fines.missingFine}` : '—'}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Due to Hour Deficits</p>
            <p className="text-lg font-semibold font-mono tabular-nums mt-1">
              {summary.fines.isConfigured ? `${summary.fines.currency} ${summary.fines.deficitFine}` : '—'}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Due to Absences</p>
            <p className="text-lg font-semibold font-mono tabular-nums mt-1">
              {summary.fines.isConfigured ? `${summary.fines.currency} ${summary.fines.absentFine}` : '—'}
            </p>
          </div>
        </div>
      </section>

      <div className="text-xs text-slate-500 dark:text-slate-400 flex items-center gap-2">
        <Download className="w-3.5 h-3.5" />
        <span>
          Excel exports include 4 sheets (Summary, Attendance Ledger, Audit Log). PDF exports format a printable monthly report in Asia/Dhaka time.
        </span>
      </div>
    </div>
  );
};
