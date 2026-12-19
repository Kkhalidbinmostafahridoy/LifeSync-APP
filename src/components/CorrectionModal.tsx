import React, { useState } from 'react';
import { History, X } from 'lucide-react';
import { useLifeSync } from '../context/LifeSyncContext.tsx';
import type {
  AttendanceCorrection,
  AttendanceRecord,
  AttendanceStatus,
} from '../types/lifesync.ts';
import {
  addDaysToDateStr,
  dhakaDateAndTimeToIso,
  formatIsoToDhaka12h,
  isoToDhakaTimeHHMM,
} from '../utils/dhakaTime.ts';

interface CorrectionModalProps {
  date: string;
  existingRecord?: AttendanceRecord;
  onClose: () => void;
}

export const CorrectionModal: React.FC<CorrectionModalProps> = ({
  date,
  existingRecord,
  onClose,
}) => {
  const { store, submitCorrection } = useLifeSync();

  const defaultShift =
    existingRecord?.shiftId ??
    store.shiftAssignments.find((a) => a.date === date)?.shiftId ??
    store.settings.defaultShiftId;

  const [shiftId, setShiftId] = useState(defaultShift);
  const [checkInTime, setCheckInTime] = useState(
    existingRecord?.checkInIso ? isoToDhakaTimeHHMM(existingRecord.checkInIso) : '08:15',
  );
  const [hasCheckIn, setHasCheckIn] = useState(Boolean(existingRecord?.checkInIso ?? true));
  const [checkOutTime, setCheckOutTime] = useState(
    existingRecord?.checkOutIso ? isoToDhakaTimeHHMM(existingRecord.checkOutIso) : '17:15',
  );
  const [hasCheckOut, setHasCheckOut] = useState(Boolean(existingRecord?.checkOutIso ?? true));
  const [breakMinutes, setBreakMinutes] = useState<number>(
    existingRecord?.breakMinutes ??
      store.shifts.find((s) => s.id === defaultShift)?.breakMinutes ??
      60,
  );
  const [statusOverride, setStatusOverride] = useState<'auto' | AttendanceStatus>(
    existingRecord?.status === 'leave' ||
      existingRecord?.status === 'absent' ||
      existingRecord?.status === 'holiday'
      ? existingRecord.status
      : 'auto',
  );
  const [approvalStatus, setApprovalStatus] =
    useState<AttendanceCorrection['approvalStatus']>('approved');
  const [reason, setReason] = useState('');
  const [notes, setNotes] = useState(existingRecord?.notes ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const selectedShift = store.shifts.find((s) => s.id === shiftId) ?? store.shifts[0];
  const history = store.attendanceCorrections.filter((c) => c.date === date);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (reason.trim().length < 3) {
      setLocalError('Please enter a clear audit reason (minimum 3 characters).');
      return;
    }
    setSubmitting(true);
    setLocalError(null);
    try {
      const checkInIso =
        statusOverride === 'auto' && hasCheckIn ? dhakaDateAndTimeToIso(date, checkInTime, 0) : null;
      const checkOutAddDay =
        selectedShift.isOvernight && checkOutTime < checkInTime ? 1 : 0;
      const checkOutIso =
        statusOverride === 'auto' && hasCheckOut
          ? dhakaDateAndTimeToIso(date, checkOutTime, checkOutAddDay)
          : null;

      await submitCorrection({
        date,
        shiftId,
        checkInIso,
        checkOutIso,
        breakMinutes,
        status: statusOverride === 'auto' ? undefined : statusOverride,
        reason: reason.trim(),
        notes,
        approvalStatus,
      });
      onClose();
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Failed to save correction');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
      <div className="w-full max-w-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-xl overflow-hidden max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800">
          <div>
            <h3 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
              Documented Attendance Correction
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
              Date: {date} · Asia/Dhaka · Original timestamps preserved in audit history
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5 overflow-y-auto">
          {localError && (
            <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-sm text-rose-700 dark:text-rose-300">
              {localError}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                Assigned Shift
              </label>
              <select
                value={shiftId}
                onChange={(e) => {
                  const nextShift = store.shifts.find((s) => s.id === e.target.value);
                  setShiftId(e.target.value);
                  if (nextShift) setBreakMinutes(nextShift.breakMinutes);
                }}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              >
                {store.shifts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.startTime}–{s.endTime})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                Record Mode
              </label>
              <select
                value={statusOverride}
                onChange={(e) => setStatusOverride(e.target.value as 'auto' | AttendanceStatus)}
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              >
                <option value="auto">Calculate from Punches</option>
                <option value="leave">Approved Leave</option>
                <option value="absent">Mark Absent</option>
                <option value="holiday">Mark Holiday</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                Approval Workflow
              </label>
              <select
                value={approvalStatus}
                onChange={(e) =>
                  setApprovalStatus(e.target.value as AttendanceCorrection['approvalStatus'])
                }
                className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              >
                <option value="approved">Apply Immediately (Approved)</option>
                <option value="pending">Save as Pending Review</option>
              </select>
            </div>
          </div>

          {statusOverride === 'auto' && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 p-4 rounded-lg bg-slate-50 dark:bg-slate-950/60 border border-slate-200 dark:border-slate-800">
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-medium text-slate-600 dark:text-slate-400">
                    Check-In Time
                  </label>
                  <input
                    type="checkbox"
                    checked={hasCheckIn}
                    onChange={(e) => setHasCheckIn(e.target.checked)}
                    aria-label="Include check-in"
                  />
                </div>
                <input
                  type="time"
                  disabled={!hasCheckIn}
                  value={checkInTime}
                  onChange={(e) => setCheckInTime(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 disabled:opacity-40"
                />
                {existingRecord?.checkInIso && (
                  <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                    Original: {formatIsoToDhaka12h(existingRecord.checkInIso)}
                  </p>
                )}
              </div>

              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label className="text-xs font-medium text-slate-600 dark:text-slate-400">
                    Check-Out Time{' '}
                    {selectedShift.isOvernight && checkOutTime < checkInTime
                      ? `(${addDaysToDateStr(date, 1)})`
                      : ''}
                  </label>
                  <input
                    type="checkbox"
                    checked={hasCheckOut}
                    onChange={(e) => setHasCheckOut(e.target.checked)}
                    aria-label="Include check-out"
                  />
                </div>
                <input
                  type="time"
                  disabled={!hasCheckOut}
                  value={checkOutTime}
                  onChange={(e) => setCheckOutTime(e.target.value)}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 disabled:opacity-40"
                />
                {existingRecord?.checkOutIso && (
                  <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                    Original: {formatIsoToDhaka12h(existingRecord.checkOutIso)}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
                  Break Duration (min)
                </label>
                <input
                  type="number"
                  min={0}
                  max={240}
                  value={breakMinutes}
                  onChange={(e) => setBreakMinutes(Number(e.target.value))}
                  className="w-full px-3 py-2 text-sm font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                />
                <p className="text-[11px] text-slate-500 mt-1 tabular-nums">
                  Shift default: {selectedShift.breakMinutes}m
                </p>
              </div>
            </div>
          )}

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
              Reason for Correction (Required for Audit Log)
            </label>
            <input
              type="text"
              required
              placeholder="e.g., Forgot to click Check Out before leaving office at 17:20"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1.5">
              Notes (Optional)
            </label>
            <input
              type="text"
              placeholder="Additional context..."
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
            />
          </div>

          {history.length > 0 && (
            <div className="border-t border-slate-200 dark:border-slate-800 pt-4">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
                <History className="w-3.5 h-3.5" />
                <span>Previous Audit Modifications ({history.length})</span>
              </div>
              <div className="space-y-2 max-h-36 overflow-y-auto">
                {history.map((h) => (
                  <div
                    key={h.id}
                    className="text-xs p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
                  >
                    <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 tabular-nums">
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        {h.field} · {h.approvalStatus}
                      </span>
                      <span>{formatIsoToDhaka12h(h.correctedAt)}</span>
                    </div>
                    <p className="mt-1 text-slate-600 dark:text-slate-300 font-mono text-[11px] break-all">
                      {h.originalValue} → {h.correctedValue}
                    </p>
                    <p className="mt-0.5 text-slate-500 dark:text-slate-400">Reason: {h.reason}</p>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-sm font-medium rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50 transition-colors"
            >
              {submitting ? 'Saving...' : 'Save Audit Correction'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
