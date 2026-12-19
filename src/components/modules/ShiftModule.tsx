import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  Check,
  Clock,
  History,
  Lock,
  RefreshCw,
  ShieldAlert,
  Unlock,
  XCircle,
} from 'lucide-react';
import { useLifeSync } from '../../context/LifeSyncContext.tsx';
import type { ShiftActivationImpact } from '../../services/plannerEngine.ts';
import type {
  EmployeeRecord,
  MonthlyShiftAssignment,
  ShiftChangeAuditEntry,
  TemporaryShiftChange,
} from '../../services/shiftGovernance.ts';
import {
  cancelLocalTemporaryShiftChange,
  createLocalTemporaryShiftChange,
  getLocalGovernanceOverview,
  saveLocalMonthlyShiftAssignment,
  type GovernanceOverview,
} from '../../services/localGovernanceService.ts';
import type { Shift } from '../../types/lifesync.ts';
import { apiRequest, isServerUnavailableResult, shouldUseLocalMode } from '../../utils/apiClient.ts';
import {
  addDaysToDateStr,
  formatDuration,
  formatHHMM12h,
  formatIsoToDhaka12h,
  getDhakaDateStr,
} from '../../utils/dhakaTime.ts';
import { ShiftConfirmDialog } from '../ShiftConfirmDialog.tsx';

export const ShiftModule: React.FC = () => {
  const { store, updateStore, activateShiftRoutine, connectionMode } = useLifeSync();
  const today = getDhakaDateStr();
  const currentMonthKey = today.slice(0, 7);

  const [editingShiftId, setEditingShiftId] = useState<string | null>(null);
  const [shiftDraft, setShiftDraft] = useState<Shift | null>(null);

  const [overview, setOverview] = useState<GovernanceOverview | null>(null);
  const [loadingGov, setLoadingGov] = useState(false);

  // Section 1: Regular Monthly Shift Assignment (1st–5th day lock)
  const [monthlyEmpId, setMonthlyEmpId] = useState('emp_primary');
  const [monthlyKey, setMonthlyKey] = useState(currentMonthKey);
  const [monthlyShiftId, setMonthlyShiftId] = useState(store.shifts[0]?.id ?? 'shift_morning');
  const [monthlyActor, setMonthlyActor] = useState(store.settings.userName || 'Admin');
  const [monthlyNotes, setMonthlyNotes] = useState('');
  const [monthlyMsg, setMonthlyMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [monthlyBusy, setMonthlyBusy] = useState(false);

  // Section 2: Temporary Shift Change (Independent — allowed even after day 5)
  const [tempEmpId, setTempEmpId] = useState('emp_primary');
  const [tempShiftId, setTempShiftId] = useState(store.shifts[1]?.id ?? 'shift_evening');
  const [tempStartDate, setTempStartDate] = useState(today);
  const [tempEndDate, setTempEndDate] = useState(addDaysToDateStr(today, 2));
  const [tempReason, setTempReason] = useState('');
  const [tempApprover, setTempApprover] = useState(store.settings.userName || 'Admin');
  const [tempMsg, setTempMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [tempBusy, setTempBusy] = useState(false);

  const [rosterError, setRosterError] = useState<string | null>(null);

  // Legacy daily roster confirmation dialog
  const [pendingActivation, setPendingActivation] = useState<{
    startDate: string;
    endDate: string;
    shiftId: string;
    shiftName: string;
    reason: string;
    impact: ShiftActivationImpact;
  } | null>(null);

  const loadGovernance = useCallback(async () => {
    setLoadingGov(true);
    try {
      const applyGov = (gov: GovernanceOverview) => {
        setOverview(gov);
        if (gov.employees.length > 0 && !gov.employees.some((e) => e.id === monthlyEmpId)) {
          setMonthlyEmpId(gov.employees[0].id);
          setTempEmpId(gov.employees[0].id);
        }
      };

      if (connectionMode === 'local' || shouldUseLocalMode()) {
        applyGov(getLocalGovernanceOverview(store));
        return;
      }

      const res = await apiRequest<GovernanceOverview>('/api/shift-governance/overview');
      if (isServerUnavailableResult(res)) {
        applyGov(getLocalGovernanceOverview(store));
        return;
      }
      if (res.ok && res.data) {
        applyGov(res.data);
      }
    } finally {
      setLoadingGov(false);
    }
  }, [connectionMode, monthlyEmpId, store]);

  useEffect(() => {
    void loadGovernance();
  }, [loadGovernance]);

  const startEditShift = (shift: Shift) => {
    setEditingShiftId(shift.id);
    setShiftDraft({ ...shift });
  };

  const saveShift = () => {
    if (!shiftDraft) return;
    const sanitized: Shift = {
      ...shiftDraft,
      breakMinutes: Number.isFinite(shiftDraft.breakMinutes) ? Math.max(0, shiftDraft.breakMinutes) : 0,
      expectedNetMinutes: Number.isFinite(shiftDraft.expectedNetMinutes)
        ? Math.max(60, shiftDraft.expectedNetMinutes)
        : 480,
      graceMinutes: Number.isFinite(shiftDraft.graceMinutes) ? Math.max(0, shiftDraft.graceMinutes) : 0,
    };
    updateStore((prev) => ({
      ...prev,
      shifts: prev.shifts.map((s) => (s.id === sanitized.id ? sanitized : s)),
      activityLogs: [
        {
          id: `log_${Date.now()}`,
          timestampIso: new Date().toISOString(),
          action: 'SHIFT_UPDATED',
          module: 'shifts',
          details: `Updated ${sanitized.name}: ${sanitized.startTime}–${sanitized.endTime}, grace ${sanitized.graceMinutes}m`,
        },
        ...prev.activityLogs,
      ],
    }));
    setEditingShiftId(null);
    setShiftDraft(null);
  };

  const submitMonthlyAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    setMonthlyMsg(null);
    setMonthlyBusy(true);
    try {
      const payload = {
        employeeId: monthlyEmpId,
        monthKey: monthlyKey,
        shiftId: monthlyShiftId,
        actor: monthlyActor.trim() || 'Admin',
        notes: monthlyNotes.trim(),
      };

      const runLocalMonthly = () => {
        const localRes = saveLocalMonthlyShiftAssignment(store, payload);
        if (!localRes.ok) {
          setMonthlyMsg({
            type: 'err',
            text: localRes.error || 'Monthly shift assignment is locked for this period.',
          });
        } else {
          setMonthlyMsg({
            type: 'ok',
            text: `Regular monthly shift ${localRes.isUpdate ? 'updated' : 'assigned'} for ${monthlyKey} (on-device).`,
          });
          setMonthlyNotes('');
        }
      };

      if (connectionMode === 'local' || shouldUseLocalMode()) {
        runLocalMonthly();
      } else {
        const res = await apiRequest<{ isUpdate?: boolean }>('/api/shift-governance/monthly', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (isServerUnavailableResult(res)) {
          runLocalMonthly();
        } else if (!res.ok) {
          setMonthlyMsg({
            type: 'err',
            text: res.error || 'Monthly shift assignment is locked for this period.',
          });
        } else {
          setMonthlyMsg({
            type: 'ok',
            text: `Regular monthly shift ${res.data?.isUpdate ? 'updated' : 'assigned'} for ${monthlyKey}.`,
          });
          setMonthlyNotes('');
        }
      }
      await loadGovernance();
    } catch {
      setMonthlyMsg({ type: 'err', text: 'Could not save monthly shift assignment.' });
    } finally {
      setMonthlyBusy(false);
    }
  };

  const submitTempChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setTempMsg(null);
    if (tempEndDate < tempStartDate) {
      setTempMsg({ type: 'err', text: 'End date cannot be earlier than start date.' });
      return;
    }
    if (tempReason.trim().length < 3) {
      setTempMsg({ type: 'err', text: 'Please enter a reason (at least 3 characters).' });
      return;
    }
    setTempBusy(true);
    try {
      const payload = {
        employeeId: tempEmpId,
        temporaryShiftId: tempShiftId,
        startDate: tempStartDate,
        endDate: tempEndDate,
        reason: tempReason.trim(),
        approvedBy: tempApprover.trim() || 'Admin',
      };

      const runLocalTemp = () => {
        const localRes = createLocalTemporaryShiftChange(store, payload);
        if (!localRes.ok) {
          setTempMsg({ type: 'err', text: localRes.error || 'Failed to save temporary shift change.' });
        } else {
          setTempMsg({
            type: 'ok',
            text: `Temporary shift applied (${tempStartDate} to ${tempEndDate}). Original monthly shift preserved and restores automatically afterward.`,
          });
          setTempReason('');
        }
      };

      if (connectionMode === 'local' || shouldUseLocalMode()) {
        runLocalTemp();
      } else {
        const res = await apiRequest('/api/shift-governance/temporary', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        if (isServerUnavailableResult(res)) {
          runLocalTemp();
        } else if (!res.ok) {
          setTempMsg({ type: 'err', text: res.error || 'Failed to save temporary shift change.' });
        } else {
          setTempMsg({
            type: 'ok',
            text: `Temporary shift applied (${tempStartDate} to ${tempEndDate}). Original monthly shift preserved and restores automatically afterward.`,
          });
          setTempReason('');
        }
      }
      await loadGovernance();
    } catch {
      setTempMsg({ type: 'err', text: 'Could not save temporary shift change.' });
    } finally {
      setTempBusy(false);
    }
  };

  const cancelTempChange = async (id: string) => {
    setTempMsg(null);
    const actor = tempApprover.trim() || 'Admin';
    const reason = 'Cancelled from Temporary Shift Change console — restored regular monthly shift';
    try {
      const runLocalCancel = () => {
        const localRes = cancelLocalTemporaryShiftChange(store, id, actor, reason);
        if (!localRes.ok) {
          setTempMsg({ type: 'err', text: localRes.error || 'Could not cancel temporary shift change.' });
        } else {
          setTempMsg({
            type: 'ok',
            text: 'Temporary shift cancelled. Regular monthly assigned shift restored automatically.',
          });
        }
      };

      if (connectionMode === 'local' || shouldUseLocalMode()) {
        runLocalCancel();
      } else {
        const res = await apiRequest(`/api/shift-governance/temporary/${encodeURIComponent(id)}/cancel`, {
          method: 'POST',
          body: JSON.stringify({ actor, reason }),
        });
        if (isServerUnavailableResult(res)) {
          runLocalCancel();
        } else if (!res.ok) {
          setTempMsg({ type: 'err', text: res.error || 'Could not cancel temporary shift change.' });
        } else {
          setTempMsg({
            type: 'ok',
            text: 'Temporary shift cancelled. Regular monthly assigned shift restored automatically.',
          });
        }
      }
      await loadGovernance();
    } catch {
      setTempMsg({ type: 'err', text: 'Error while cancelling temporary shift.' });
    }
  };

  const runActivation = async (
    startDate: string,
    endDate: string,
    shiftId: string,
    reason: string,
    confirmReplaceActive?: boolean,
  ) => {
    setRosterError(null);
    try {
      const res = await activateShiftRoutine({
        startDate,
        endDate,
        shiftId,
        reason,
        confirmReplaceActive,
      });
      const chosen = store.shifts.find((s) => s.id === shiftId);
      if (res.requiresConfirmation) {
        setPendingActivation({
          startDate,
          endDate,
          shiftId,
          shiftName: chosen?.name ?? shiftId,
          reason,
          impact: res.impact,
        });
        return;
      }
      setPendingActivation(null);
      await loadGovernance();
    } catch (err) {
      setRosterError(err instanceof Error ? err.message : 'Failed to update roster shift.');
    }
  };

  const upcomingDates = Array.from({ length: 14 }, (_, idx) => addDaysToDateStr(today, idx));
  const shiftMap = new Map(store.shifts.map((s) => [s.id, s.name]));
  const employees = overview?.employees ?? [];
  const empMap = new Map(employees.map((e) => [e.id, e.fullName]));
  const win = overview?.currentMonthWindow;
  const monthlyAssignments = overview?.monthlyAssignments ?? [];
  const temporaryChanges = overview?.temporaryChanges ?? [];
  const auditLogs = overview?.auditLogs ?? [];

  const getAuditTone = (type: ShiftChangeAuditEntry['changeType']) => {
    if (type === 'MONTHLY_LOCKED_BLOCKED') return 'text-rose-600 dark:text-rose-400';
    if (type === 'TEMP_CREATED') return 'text-amber-700 dark:text-amber-400';
    if (type === 'TEMP_CANCELLED') return 'text-slate-600 dark:text-slate-400';
    return 'text-emerald-700 dark:text-emerald-400';
  };

  return (
    <div className="space-y-6">
      {pendingActivation && (
        <ShiftConfirmDialog
          shiftName={pendingActivation.shiftName}
          impact={pendingActivation.impact}
          onConfirmReplace={() =>
            runActivation(
              pendingActivation.startDate,
              pendingActivation.endDate,
              pendingActivation.shiftId,
              pendingActivation.reason,
              true,
            )
          }
          onKeepExisting={() =>
            runActivation(
              pendingActivation.startDate,
              pendingActivation.endDate,
              pendingActivation.shiftId,
              pendingActivation.reason,
              false,
            )
          }
          onCancel={() => setPendingActivation(null)}
        />
      )}

      {/* Configurable Shift Definitions */}
      <section className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {store.shifts.map((shift) => {
          const isEditing = editingShiftId === shift.id && shiftDraft;
          return (
            <div
              key={shift.id}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-xs font-mono text-slate-500 dark:text-slate-400">
                    {shift.code} {shift.isOvernight ? '· Overnight (next day)' : ''}
                  </p>
                  <h3 className="text-lg font-semibold text-slate-900 dark:text-white mt-0.5">
                    {shift.name}
                  </h3>
                </div>
                {!isEditing ? (
                  <button
                    type="button"
                    onClick={() => startEditShift(shift)}
                    className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    Configure
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={saveShift}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Save</span>
                  </button>
                )}
              </div>

              {!isEditing ? (
                <div className="grid grid-cols-2 gap-3 text-xs pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Window</span>
                    <p className="font-mono font-semibold text-sm mt-0.5 tabular-nums">
                      {formatHHMM12h(shift.startTime)} – {formatHHMM12h(shift.endTime)}
                    </p>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Expected Net</span>
                    <p className="font-mono font-semibold text-sm mt-0.5 tabular-nums">
                      {formatDuration(shift.expectedNetMinutes)}
                    </p>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Standard Break</span>
                    <p className="font-mono font-medium mt-0.5 tabular-nums">
                      {shift.breakMinutes}m
                    </p>
                  </div>
                  <div>
                    <span className="text-slate-500 dark:text-slate-400">Grace Period</span>
                    <p className="font-mono font-medium mt-0.5 tabular-nums">
                      {shift.graceMinutes}m
                    </p>
                  </div>
                </div>
              ) : (
                <div className="space-y-3 pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-slate-500 mb-1">Start Time</label>
                      <input
                        type="time"
                        value={shiftDraft.startTime}
                        onChange={(e) => setShiftDraft({ ...shiftDraft, startTime: e.target.value })}
                        className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-500 mb-1">End Time</label>
                      <input
                        type="time"
                        value={shiftDraft.endTime}
                        onChange={(e) => setShiftDraft({ ...shiftDraft, endTime: e.target.value })}
                        className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                      />
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-slate-500 mb-1">Break (m)</label>
                      <input
                        type="number"
                        value={shiftDraft.breakMinutes}
                        onChange={(e) =>
                          setShiftDraft({ ...shiftDraft, breakMinutes: Number(e.target.value) })
                        }
                        className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-500 mb-1">Net (m)</label>
                      <input
                        type="number"
                        value={shiftDraft.expectedNetMinutes}
                        onChange={(e) =>
                          setShiftDraft({
                            ...shiftDraft,
                            expectedNetMinutes: Number(e.target.value),
                          })
                        }
                        className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-slate-500 mb-1">Grace (m)</label>
                      <input
                        type="number"
                        value={shiftDraft.graceMinutes}
                        onChange={(e) =>
                          setShiftDraft({ ...shiftDraft, graceMinutes: Number(e.target.value) })
                        }
                        className="w-full px-2 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                      />
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-slate-600 dark:text-slate-300">
                    <input
                      type="checkbox"
                      checked={shiftDraft.isOvernight}
                      onChange={(e) =>
                        setShiftDraft({ ...shiftDraft, isOvernight: e.target.checked })
                      }
                    />
                    <span>Overnight shift (ends next calendar day)</span>
                  </label>
                </div>
              )}
            </div>
          );
        })}
      </section>

      {/* SECTION 1: Regular Monthly Shift Assignment (1st–5th Day Lock Rule) */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Calendar className="w-5 h-5 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Monthly Shift Assignment (Regular Schedule)
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Can only be created or modified from the 1st through the 5th day of each month (Asia/Dhaka). Locked automatically after day 5.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span
              className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded-md border ${
                win?.isOpen
                  ? 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                  : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
              }`}
            >
              {win?.isOpen ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
              <span>{win?.isOpen ? 'Window OPEN (Day 1–5)' : `LOCKED (Day ${win?.dayOfMonth ?? '—'})`}</span>
            </span>
            <button
              type="button"
              onClick={() => void loadGovernance()}
              disabled={loadingGov}
              className="p-1.5 rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800"
              title="Refresh governance state"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingGov ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {win && !win.isOpen && (
          <div className="p-3 rounded-lg bg-rose-50/80 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 text-xs text-rose-800 dark:text-rose-200 flex items-start gap-2">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              {win.reason} Submissions after day 5 are strictly rejected and recorded in the audit log. Use the separate Temporary Shift Change section below for mid-month adjustments.
            </span>
          </div>
        )}

        <form onSubmit={submitMonthlyAssignment} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Employee
            </label>
            <select
              value={monthlyEmpId}
              onChange={(e) => setMonthlyEmpId(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              {employees.length > 0 ? (
                employees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.fullName} ({emp.employeeCode})
                  </option>
                ))
              ) : (
                <option value="emp_primary">Primary Employee</option>
              )}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Target Month
            </label>
            <input
              type="month"
              value={monthlyKey}
              onChange={(e) => setMonthlyKey(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Regular Shift
            </label>
            <select
              value={monthlyShiftId}
              onChange={(e) => setMonthlyShiftId(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              {store.shifts.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Assigned By
            </label>
            <input
              type="text"
              value={monthlyActor}
              onChange={(e) => setMonthlyActor(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Notes
            </label>
            <input
              type="text"
              placeholder="Optional note"
              value={monthlyNotes}
              onChange={(e) => setMonthlyNotes(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <button
            type="submit"
            disabled={monthlyBusy}
            className="px-4 py-2 text-sm font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-50"
          >
            {monthlyBusy ? 'Saving...' : 'Save Monthly Shift'}
          </button>
        </form>

        {monthlyMsg && (
          <p
            className={`text-xs font-medium ${
              monthlyMsg.type === 'ok'
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-rose-700 dark:text-rose-400'
            }`}
          >
            {monthlyMsg.text}
          </p>
        )}

        <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
          <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
            Saved Regular Monthly Assignments
          </p>
          {monthlyAssignments.length === 0 ? (
            <p className="text-xs text-slate-500">
              No monthly shift lock records saved yet. Current schedule falls back to the active roster/default shift.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="text-[11px] uppercase tracking-wider text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2 pr-3">Month</th>
                    <th className="py-2 pr-3">Employee</th>
                    <th className="py-2 pr-3">Assigned Shift</th>
                    <th className="py-2 pr-3">Assigned By</th>
                    <th className="py-2 pr-3">Updated</th>
                    <th className="py-2">Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {monthlyAssignments.map((m) => (
                    <tr key={m.id}>
                      <td className="py-2 pr-3 font-mono font-semibold">{m.monthKey}</td>
                      <td className="py-2 pr-3">{empMap.get(m.employeeId) ?? m.employeeId}</td>
                      <td className="py-2 pr-3 font-medium">{shiftMap.get(m.shiftId) ?? m.shiftId}</td>
                      <td className="py-2 pr-3">{m.updatedBy}</td>
                      <td className="py-2 pr-3 font-mono tabular-nums">{formatIsoToDhaka12h(m.updatedAt)}</td>
                      <td className="py-2 text-slate-500">{m.notes || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* SECTION 2: Temporary Shift Change (Independent Section — Allowed After Day 5) */}
      <section className="bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-900/70 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Temporary Shift Change
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Independent of regular monthly assignments. Authorized admins may override an employee&apos;s shift for selected dates even after the 5th day. Original regular shift is never modified and restores automatically after the end date.
              </p>
            </div>
          </div>
          {overview?.todayEffective.activeTempChange && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded-md bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800 shrink-0">
              Active Today · {overview.todayEffective.remainingTempDays}d remaining
            </span>
          )}
        </div>

        <form onSubmit={submitTempChange} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Employee
            </label>
            <select
              value={tempEmpId}
              onChange={(e) => setTempEmpId(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              {employees.length > 0 ? (
                employees.map((emp) => (
                  <option key={emp.id} value={emp.id}>
                    {emp.fullName}
                  </option>
                ))
              ) : (
                <option value="emp_primary">Primary Employee</option>
              )}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Temporary Shift
            </label>
            <select
              value={tempShiftId}
              onChange={(e) => setTempShiftId(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            >
              {store.shifts.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Start Date
            </label>
            <input
              type="date"
              value={tempStartDate}
              onChange={(e) => setTempStartDate(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              End Date
            </label>
            <input
              type="date"
              value={tempEndDate}
              onChange={(e) => setTempEndDate(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Reason (Required)
            </label>
            <input
              type="text"
              placeholder="e.g. Incident cover"
              value={tempReason}
              onChange={(e) => setTempReason(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Approved By
            </label>
            <input
              type="text"
              value={tempApprover}
              onChange={(e) => setTempApprover(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <div className="sm:col-span-2 lg:col-span-6 flex items-center justify-between gap-3">
            {tempMsg ? (
              <p
                className={`text-xs font-medium ${
                  tempMsg.type === 'ok'
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-rose-700 dark:text-rose-400'
                }`}
              >
                {tempMsg.text}
              </p>
            ) : (
              <span className="text-xs text-slate-500">
                Overlapping active temporary shift dates are automatically blocked.
              </span>
            )}
            <button
              type="submit"
              disabled={tempBusy}
              className="px-4 py-2 text-sm font-semibold rounded-lg bg-amber-600 hover:bg-amber-700 text-white disabled:opacity-50 shrink-0"
            >
              {tempBusy ? 'Applying...' : 'Apply Temporary Shift'}
            </button>
          </div>
        </form>

        <div className="pt-2 border-t border-slate-100 dark:border-slate-800">
          <p className="text-xs font-semibold text-slate-700 dark:text-slate-300 mb-2">
            Temporary Shift Change History
          </p>
          {temporaryChanges.length === 0 ? (
            <p className="text-xs text-slate-500">No temporary shift changes recorded.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="text-[11px] uppercase tracking-wider text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2 pr-3">Employee</th>
                    <th className="py-2 pr-3">Original</th>
                    <th className="py-2 pr-3">Temporary</th>
                    <th className="py-2 pr-3">Dates</th>
                    <th className="py-2 pr-3">Remaining</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">Reason / Approver</th>
                    <th className="py-2 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {temporaryChanges.map((tc) => (
                    <tr key={tc.id}>
                      <td className="py-2 pr-3 whitespace-nowrap">{empMap.get(tc.employeeId) ?? tc.employeeId}</td>
                      <td className="py-2 pr-3 whitespace-nowrap text-slate-500">
                        {shiftMap.get(tc.originalShiftId) ?? tc.originalShiftId}
                      </td>
                      <td className="py-2 pr-3 font-semibold whitespace-nowrap">
                        {shiftMap.get(tc.temporaryShiftId) ?? tc.temporaryShiftId}
                      </td>
                      <td className="py-2 pr-3 font-mono tabular-nums whitespace-nowrap">
                        {tc.startDate} → {tc.endDate}
                      </td>
                      <td className="py-2 pr-3 font-mono tabular-nums whitespace-nowrap">
                        {tc.status === 'active' ? `${tc.remainingDays ?? 0}d` : '—'}
                      </td>
                      <td className="py-2 pr-3 uppercase font-semibold whitespace-nowrap">
                        <span
                          className={
                            tc.status === 'active'
                              ? 'text-amber-700 dark:text-amber-400'
                              : 'text-slate-500'
                          }
                        >
                          {tc.status}
                        </span>
                      </td>
                      <td className="py-2 pr-3 max-w-xs">
                        <p className="truncate">{tc.reason}</p>
                        <p className="text-[11px] text-slate-500">
                          {tc.approvedBy} · {formatIsoToDhaka12h(tc.createdAt)}
                        </p>
                      </td>
                      <td className="py-2 text-right whitespace-nowrap">
                        {tc.status === 'active' ? (
                          <button
                            type="button"
                            onClick={() => void cancelTempChange(tc.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded border border-rose-200 dark:border-rose-800 text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/30"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            <span>Cancel &amp; Restore</span>
                          </button>
                        ) : (
                          <span className="text-[11px] text-slate-400">Restored</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* 14-Day Roster + Combined Shift Governance Audit Trail */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <section className="lg:col-span-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="flex items-center gap-2 mb-4">
            <Clock className="w-4 h-4 text-slate-500" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              14-Day Daily Roster
            </h3>
          </div>
          {rosterError && (
            <p className="text-xs text-rose-600 dark:text-rose-400 mb-2">{rosterError}</p>
          )}
          <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
            {upcomingDates.map((d) => {
              const assigned = store.shiftAssignments.find((a) => a.date === d);
              const currentId = assigned?.shiftId ?? store.settings.defaultShiftId;
              return (
                <div
                  key={d}
                  className="p-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex items-center justify-between gap-2"
                >
                  <span className="text-xs font-mono tabular-nums font-medium">{d}</span>
                  <select
                    value={currentId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      void runActivation(d, d, nextId, 'Direct roster change');
                    }}
                    className="px-2 py-1 text-xs rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    {store.shifts.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>
        </section>

        <section className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="flex items-center gap-2 mb-3">
            <History className="w-4 h-4 text-slate-500" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Shift Governance Audit Trail
            </h3>
          </div>
          {auditLogs.length === 0 ? (
            <p className="text-xs text-slate-500">
              No monthly or temporary shift governance events recorded yet.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto text-xs">
              {auditLogs.map((log) => (
                <div key={log.id} className="py-2.5 flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                  <div>
                    <p className={`font-mono font-semibold ${getAuditTone(log.changeType)}`}>
                      {log.changeType}
                      {log.monthKey ? ` · ${log.monthKey}` : ''}
                      {log.startDate && log.endDate ? ` · ${log.startDate} → ${log.endDate}` : ''}
                    </p>
                    <p className="text-slate-700 dark:text-slate-300 mt-0.5">{log.reason}</p>
                  </div>
                  <div className="text-[11px] text-slate-500 shrink-0 sm:text-right font-mono">
                    <p>{log.actor}</p>
                    <p>{formatIsoToDhaka12h(log.createdAt)}</p>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
