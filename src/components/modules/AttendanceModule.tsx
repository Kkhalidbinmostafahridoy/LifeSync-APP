import React, { useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Coffee,
  Edit3,
  History,
  Plus,
  Search,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useLifeSync } from '../../context/LifeSyncContext.tsx';
import { runMonthlyReconciliation } from '../../services/attendanceEngine.ts';
import type { AttendanceRecord } from '../../types/lifesync.ts';
import {
  formatDuration,
  formatIsoToDhaka12h,
  getDhakaDateStr,
  getDhakaParts,
} from '../../utils/dhakaTime.ts';
import { CorrectionModal } from '../CorrectionModal.tsx';
import { StatusLabel } from '../StatusLabel.tsx';

export const AttendanceModule: React.FC = () => {
  const { store, confirmDailyAttendance, reviewCorrection } = useLifeSync();
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [editingDate, setEditingDate] = useState<string | null>(null);
  const [addDate, setAddDate] = useState(getDhakaDateStr());
  const { year, month } = getDhakaParts();

  const shiftMap = useMemo(
    () => new Map(store.shifts.map((s) => [s.id, s])),
    [store.shifts],
  );

  const reconciliationIssues = useMemo(
    () =>
      runMonthlyReconciliation({
        year,
        month1Based: month,
        records: store.attendanceRecords,
        holidays: store.holidays,
        weekendSettings: store.weekendSettings,
        leaveRecords: store.leaveRecords,
        specialWorkDays: store.specialWorkDays,
      }),
    [year, month, store],
  );

  const pendingCorrections = useMemo(
    () => store.attendanceCorrections.filter((c) => c.approvalStatus === 'pending'),
    [store.attendanceCorrections],
  );

  const filteredRecords = useMemo(() => {
    return [...store.attendanceRecords]
      .sort((a, b) => b.date.localeCompare(a.date))
      .filter((r) => {
        if (statusFilter === 'missing') {
          if (r.status !== 'missing_checkin' && r.status !== 'missing_checkout') return false;
        } else if (statusFilter !== 'all' && r.status !== statusFilter) {
          return false;
        }
        if (searchQuery.trim()) {
          const q = searchQuery.toLowerCase();
          const shiftName = shiftMap.get(r.shiftId)?.name.toLowerCase() ?? '';
          return (
            r.date.includes(q) ||
            shiftName.includes(q) ||
            r.notes.toLowerCase().includes(q)
          );
        }
        return true;
      });
  }, [store.attendanceRecords, statusFilter, searchQuery, shiftMap]);

  const editingRecord: AttendanceRecord | undefined = editingDate
    ? store.attendanceRecords.find((r) => r.date === editingDate)
    : undefined;

  return (
    <div className="space-y-6">
      {/* Monthly Reconciliation & Integrity Scanner */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Monthly Reconciliation & Integrity Scan
            </h3>
          </div>
          <span className="text-xs font-mono tabular-nums text-slate-500">
            {reconciliationIssues.length} item(s) to review
          </span>
        </div>

        {reconciliationIssues.length === 0 ? (
          <p className="text-xs text-emerald-700 dark:text-emerald-400">
            All working days this month are verified with valid punch sequences and confirmations.
          </p>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-56 overflow-y-auto">
            {reconciliationIssues.map((iss) => (
              <div
                key={iss.id}
                className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
              >
                <div>
                  <span
                    className={`font-semibold ${
                      iss.severity === 'high'
                        ? 'text-rose-600 dark:text-rose-400'
                        : iss.severity === 'medium'
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {iss.date}
                  </span>
                  <span className="mx-2 text-slate-400">·</span>
                  <span className="text-slate-700 dark:text-slate-200">{iss.description}</span>
                </div>

                {iss.issueType === 'unconfirmed_day' ? (
                  <button
                    type="button"
                    onClick={() => confirmDailyAttendance(iss.date)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 text-white font-medium whitespace-nowrap w-fit"
                  >
                    <CheckCircle2 className="w-3 h-3" />
                    <span>Confirm Day</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setEditingDate(iss.date)}
                    className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 font-medium hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap w-fit"
                  >
                    Reconcile / Fix
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Pending Corrections Queue */}
      {pendingCorrections.length > 0 && (
        <section className="bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900 rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Pending Correction Approvals ({pendingCorrections.length})
          </h3>
          <div className="divide-y divide-amber-200/60 dark:divide-amber-900/60">
            {pendingCorrections.map((c) => (
              <div key={c.id} className="py-2.5 flex items-center justify-between gap-3 text-xs">
                <div>
                  <span className="font-mono font-semibold">{c.date}</span> · {c.field}:{' '}
                  <span className="font-mono">
                    {c.originalValue} → {c.correctedValue}
                  </span>
                  <p className="text-slate-600 dark:text-slate-300 mt-0.5">Reason: {c.reason}</p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => reviewCorrection(c.id, 'approved')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-600 text-white font-medium"
                  >
                    <Check className="w-3 h-3" />
                    <span>Approve</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => reviewCorrection(c.id, 'rejected')}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-rose-600 text-white font-medium"
                  >
                    <X className="w-3 h-3" />
                    <span>Reject</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Toolbar */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg">
          {[
            { id: 'all', label: 'All' },
            { id: 'present', label: 'Present' },
            { id: 'late', label: 'Late' },
            { id: 'missing', label: 'Missing Punch' },
            { id: 'leave', label: 'Leave' },
            { id: 'absent', label: 'Absent' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                statusFilter === tab.id
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              placeholder="Search date, shift, notes..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 w-56"
            />
          </div>

          <div className="flex items-center gap-2">
            <input
              type="date"
              value={addDate}
              onChange={(e) => setAddDate(e.target.value)}
              className="px-2.5 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
            />
            <button
              type="button"
              onClick={() => setEditingDate(addDate)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Log / Correct Date</span>
            </button>
          </div>
        </div>
      </div>

      {/* Attendance Ledger Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs font-medium text-slate-500 dark:text-slate-400">
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4">Shift</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Check-In</th>
                <th className="py-3 px-4">Check-Out</th>
                <th className="py-3 px-4 text-right">Late</th>
                <th className="py-3 px-4 text-right">Break</th>
                <th className="py-3 px-4 text-right">Net Work</th>
                <th className="py-3 px-4 text-right">OT / Deficit</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
              {filteredRecords.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-12 text-center text-slate-500 dark:text-slate-400">
                    No attendance records match your current filter.
                  </td>
                </tr>
              ) : (
                filteredRecords.map((r) => {
                  const shift = shiftMap.get(r.shiftId);
                  const breaksCount = store.breakRecords.filter((b) => b.attendanceId === r.id).length;
                  return (
                    <tr
                      key={r.id}
                      className="hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                    >
                      <td className="py-3 px-4 font-mono tabular-nums text-xs font-medium">
                        {r.date}
                        {r.hasCorrections && (
                          <span className="ml-1.5 text-[11px] text-blue-600 dark:text-blue-400 font-sans">
                            (Edited)
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">
                        {shift?.name ?? r.shiftId}
                      </td>
                      <td className="py-3 px-4">
                        <StatusLabel status={r.status} compact />
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-xs">
                        {formatIsoToDhaka12h(r.checkInIso)}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-xs">
                        {formatIsoToDhaka12h(r.checkOutIso)}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-xs text-right">
                        {r.lateMinutes > 0 ? (
                          <span className="text-amber-600 dark:text-amber-400">{r.lateMinutes}m</span>
                        ) : (
                          '0m'
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-xs text-right">
                        {r.breakMinutes}m{breaksCount > 0 ? ` (${breaksCount})` : ''}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-xs text-right font-medium">
                        {formatDuration(r.netWorkingMinutes)}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-xs text-right">
                        {r.overtimeMinutes > 0 ? (
                          <span className="text-emerald-600 dark:text-emerald-400">
                            +{formatDuration(r.overtimeMinutes)}
                          </span>
                        ) : r.deficitMinutes > 0 ? (
                          <span className="text-rose-600 dark:text-rose-400">
                            -{formatDuration(r.deficitMinutes)}
                          </span>
                        ) : (
                          '0m'
                        )}
                      </td>
                      <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                        {!r.dailyConfirmed && r.isFinalized && (
                          <button
                            type="button"
                            onClick={() => confirmDailyAttendance(r.date)}
                            className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium rounded bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800"
                          >
                            <Check className="w-3 h-3" />
                            <span>Confirm</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setEditingDate(r.date)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          <Edit3 className="w-3 h-3" />
                          <span>Correct</span>
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Multiple Break Sessions Log & Audit Trail */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="flex items-center gap-2 mb-3">
            <Coffee className="w-4 h-4 text-slate-500" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Recorded Break Sessions ({store.breakRecords.length})
            </h3>
          </div>
          {store.breakRecords.length === 0 ? (
            <p className="text-xs text-slate-500">
              No individual break sessions logged yet. Use &ldquo;Start Break&rdquo; on the Dashboard to track multiple office breaks accurately.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-56 overflow-y-auto text-xs">
              {store.breakRecords.map((b) => (
                <div key={b.id} className="py-2 flex items-center justify-between">
                  <div>
                    <span className="font-mono font-medium">{b.date}</span> · {b.label}
                  </div>
                  <span className="font-mono tabular-nums text-slate-500">
                    {formatIsoToDhaka12h(b.startIso)} – {formatIsoToDhaka12h(b.endIso)} ({b.durationMinutes}m)
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="flex items-center gap-2 mb-3">
            <History className="w-4 h-4 text-slate-500" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Manual Correction Audit Log ({store.attendanceCorrections.length})
            </h3>
          </div>

          {store.attendanceCorrections.length === 0 ? (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No manual attendance corrections recorded. All original check-in/check-out punches are unaltered.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-56 overflow-y-auto">
              {store.attendanceCorrections.slice(0, 20).map((c) => (
                <div key={c.id} className="py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="font-mono font-semibold text-slate-900 dark:text-white">
                      {c.date}
                    </span>
                    <span className="mx-2 text-slate-400">·</span>
                    <span className="font-medium text-blue-600 dark:text-blue-400">
                      {c.field} ({c.approvalStatus})
                    </span>
                    <p className="font-mono text-slate-600 dark:text-slate-300 text-[11px]">
                      {c.originalValue} → {c.correctedValue}
                    </p>
                    <p className="text-slate-500 dark:text-slate-400">Reason: {c.reason}</p>
                  </div>
                  <span className="text-slate-400 font-mono tabular-nums shrink-0">
                    {formatIsoToDhaka12h(c.correctedAt)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {editingDate && (
        <CorrectionModal
          date={editingDate}
          existingRecord={editingRecord}
          onClose={() => setEditingDate(null)}
        />
      )}
    </div>
  );
};
