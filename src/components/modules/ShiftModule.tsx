import React, { useState } from 'react';
import { Calendar, Check, Clock, History } from 'lucide-react';
import { useLifeSync } from '../../context/LifeSyncContext.tsx';
import type { ShiftActivationImpact } from '../../services/plannerEngine.ts';
import type { Shift } from '../../types/lifesync.ts';
import {
  addDaysToDateStr,
  formatDuration,
  formatHHMM12h,
  formatIsoToDhaka12h,
  getDhakaDateStr,
} from '../../utils/dhakaTime.ts';
import { ShiftConfirmDialog } from '../ShiftConfirmDialog.tsx';

export const ShiftModule: React.FC = () => {
  const { store, updateStore, activateShiftRoutine } = useLifeSync();
  const today = getDhakaDateStr();

  const [editingShiftId, setEditingShiftId] = useState<string | null>(null);
  const [shiftDraft, setShiftDraft] = useState<Shift | null>(null);

  const [assignStartDate, setAssignStartDate] = useState(today);
  const [assignEndDate, setAssignEndDate] = useState(addDaysToDateStr(today, 6));
  const [assignShiftId, setAssignShiftId] = useState(store.shifts[0]?.id ?? 'shift_morning');
  const [assignReason, setAssignReason] = useState('Scheduled rotation');
  const [assignNotice, setAssignNotice] = useState<string | null>(null);

  const [pendingActivation, setPendingActivation] = useState<{
    startDate: string;
    endDate: string;
    shiftId: string;
    shiftName: string;
    reason: string;
    impact: ShiftActivationImpact;
  } | null>(null);

  const startEditShift = (shift: Shift) => {
    setEditingShiftId(shift.id);
    setShiftDraft({ ...shift });
  };

  const saveShift = () => {
    if (!shiftDraft) return;
    updateStore((prev) => ({
      ...prev,
      shifts: prev.shifts.map((s) => (s.id === shiftDraft.id ? shiftDraft : s)),
      activityLogs: [
        {
          id: `log_${Date.now()}`,
          timestampIso: new Date().toISOString(),
          action: 'SHIFT_UPDATED',
          module: 'shifts',
          details: `Updated ${shiftDraft.name}: ${shiftDraft.startTime}–${shiftDraft.endTime}, grace ${shiftDraft.graceMinutes}m`,
        },
        ...prev.activityLogs,
      ],
    }));
    setEditingShiftId(null);
    setShiftDraft(null);
  };

  const runActivation = async (
    startDate: string,
    endDate: string,
    shiftId: string,
    reason: string,
    confirmReplaceActive?: boolean,
  ) => {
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
    setAssignNotice(
      `Assigned ${chosen?.name} effective ${startDate}${endDate !== startDate ? ` – ${endDate}` : ''} and synced routine template.`,
    );
    setTimeout(() => setAssignNotice(null), 5000);
  };

  const applyRangeAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (assignEndDate < assignStartDate) return;
    await runActivation(
      assignStartDate,
      assignEndDate,
      assignShiftId,
      assignReason.trim() || 'Manual assignment',
    );
  };

  const upcomingDates = Array.from({ length: 14 }, (_, idx) => addDaysToDateStr(today, idx));
  const shiftChanges = store.shiftAssignments
    .filter((a) => a.changedFromShiftId)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const shiftMap = new Map(store.shifts.map((s) => [s.id, s.name]));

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
                    {shift.code} {shift.isOvernight ? '· Overnight' : ''}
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

      {/* Bulk Shift Assignment with Effective Date & Reason */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Calendar className="w-4 h-4 text-blue-600 dark:text-blue-400" />
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            Assign Shifts by Effective Date Range
          </h3>
        </div>

        <form onSubmit={applyRangeAssignment} className="grid grid-cols-1 sm:grid-cols-5 gap-3 items-end">
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Effective From
            </label>
            <input
              type="date"
              value={assignStartDate}
              onChange={(e) => setAssignStartDate(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Through Date
            </label>
            <input
              type="date"
              value={assignEndDate}
              onChange={(e) => setAssignEndDate(e.target.value)}
              className="w-full px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-600 dark:text-slate-400 mb-1">
              Shift
            </label>
            <select
              value={assignShiftId}
              onChange={(e) => setAssignShiftId(e.target.value)}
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
              Change Reason
            </label>
            <input
              type="text"
              value={assignReason}
              onChange={(e) => setAssignReason(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
          </div>
          <button
            type="submit"
            className="px-4 py-2 text-sm font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
          >
            Assign Shift
          </button>
        </form>

        {assignNotice && (
          <p className="text-xs font-medium text-emerald-600 dark:text-emerald-400">{assignNotice}</p>
        )}
      </section>

      {/* 14-Day Roster + Shift Change History */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <section className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="flex items-center gap-2 mb-4">
            <Clock className="w-4 h-4 text-slate-500" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              14-Day Shift Roster
            </h3>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {upcomingDates.map((d) => {
              const assigned = store.shiftAssignments.find((a) => a.date === d);
              const currentId = assigned?.shiftId ?? store.settings.defaultShiftId;
              return (
                <div
                  key={d}
                  className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex items-center justify-between gap-2"
                >
                  <span className="text-xs font-mono tabular-nums font-medium">{d}</span>
                  <select
                    value={currentId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      runActivation(d, d, nextId, 'Direct roster change');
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

        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
          <div className="flex items-center gap-2 mb-3">
            <History className="w-4 h-4 text-slate-500" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Shift Change History
            </h3>
          </div>
          {shiftChanges.length === 0 ? (
            <p className="text-xs text-slate-500">No shift changes recorded yet.</p>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-80 overflow-y-auto text-xs">
              {shiftChanges.slice(0, 15).map((ch) => (
                <div key={ch.id} className="py-2.5">
                  <p className="font-mono font-medium">
                    {ch.date} · {shiftMap.get(ch.changedFromShiftId ?? '') ?? ch.changedFromShiftId} →{' '}
                    {shiftMap.get(ch.shiftId) ?? ch.shiftId}
                  </p>
                  <p className="text-slate-500 mt-0.5">
                    {ch.changeReason || 'Updated'} · {formatIsoToDhaka12h(ch.updatedAt)}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
