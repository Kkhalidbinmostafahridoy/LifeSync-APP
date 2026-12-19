import React, { useState } from 'react';
import { Briefcase, CalendarOff, Palmtree, Plus, Trash2 } from 'lucide-react';
import { useLifeSync } from '../../context/LifeSyncContext.tsx';
import type { Holiday, HolidayType, LeaveRecord, LeaveType, SpecialWorkDay } from '../../types/lifesync.ts';
import { getDhakaDateStr } from '../../utils/dhakaTime.ts';

const WEEKDAYS = [
  { idx: 0, label: 'Sunday' },
  { idx: 1, label: 'Monday' },
  { idx: 2, label: 'Tuesday' },
  { idx: 3, label: 'Wednesday' },
  { idx: 4, label: 'Thursday' },
  { idx: 5, label: 'Friday' },
  { idx: 6, label: 'Saturday' },
];

export const HolidaysModule: React.FC = () => {
  const { store, updateStore } = useLifeSync();
  const today = getDhakaDateStr();

  // Holiday form
  const [date, setDate] = useState(today);
  const [name, setName] = useState('');
  const [type, setType] = useState<HolidayType>('public');
  const [reminderEnabled, setReminderEnabled] = useState(true);
  const [notes, setNotes] = useState('');

  // Leave form
  const [leaveDate, setLeaveDate] = useState(today);
  const [leaveType, setLeaveType] = useState<LeaveType>('personal');
  const [leaveReason, setLeaveReason] = useState('');

  // Special Work Day form (duty on holiday/weekend)
  const [specDate, setSpecDate] = useState(today);
  const [specShiftId, setSpecShiftId] = useState(store.shifts[0]?.id ?? 'shift_morning');
  const [specReason, setSpecReason] = useState('');
  const [specMult, setSpecMult] = useState(1.5);

  const toggleWeekendDay = (dayIdx: number) => {
    updateStore((prev) => {
      const exists = prev.weekendSettings.weekdays.includes(dayIdx);
      const next = exists
        ? prev.weekendSettings.weekdays.filter((d) => d !== dayIdx)
        : [...prev.weekendSettings.weekdays, dayIdx].sort();
      return { ...prev, weekendSettings: { weekdays: next } };
    });
  };

  const addHoliday = (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    const h: Holiday = {
      id: `hol_${Date.now()}`,
      date,
      name: name.trim(),
      type,
      reminderEnabled,
      notes: notes.trim(),
    };
    updateStore((prev) => ({
      ...prev,
      holidays: [...prev.holidays, h].sort((a, b) => a.date.localeCompare(b.date)),
    }));
    setName('');
    setNotes('');
  };

  const removeHoliday = (id: string) => {
    updateStore((prev) => ({
      ...prev,
      holidays: prev.holidays.filter((h) => h.id !== id),
    }));
  };

  const addLeave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!leaveReason.trim()) return;
    const lv: LeaveRecord = {
      id: `lv_${Date.now()}`,
      date: leaveDate,
      leaveType,
      reason: leaveReason.trim(),
      status: 'approved',
      createdAt: new Date().toISOString(),
    };
    updateStore((prev) => ({
      ...prev,
      leaveRecords: [lv, ...prev.leaveRecords.filter((l) => l.date !== leaveDate)],
    }));
    setLeaveReason('');
  };

  const removeLeave = (id: string) => {
    updateStore((prev) => ({
      ...prev,
      leaveRecords: prev.leaveRecords.filter((l) => l.id !== id),
    }));
  };

  const addSpecialWorkDay = (e: React.FormEvent) => {
    e.preventDefault();
    if (!specReason.trim()) return;
    const sw: SpecialWorkDay = {
      id: `sw_${Date.now()}`,
      date: specDate,
      shiftId: specShiftId,
      reason: specReason.trim(),
      overtimeMultiplier: specMult,
      createdAt: new Date().toISOString(),
    };
    updateStore((prev) => ({
      ...prev,
      specialWorkDays: [sw, ...prev.specialWorkDays.filter((s) => s.date !== specDate)],
    }));
    setSpecReason('');
  };

  const removeSpecialWorkDay = (id: string) => {
    updateStore((prev) => ({
      ...prev,
      specialWorkDays: prev.specialWorkDays.filter((s) => s.id !== id),
    }));
  };

  return (
    <div className="space-y-6">
      {/* Configurable Weekend Days */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
        <h3 className="text-base font-semibold text-slate-900 dark:text-white">
          Configurable Weekly Weekends
        </h3>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Select your actual off-days rather than assuming fixed weekdays. On weekends, holidays, and approved leaves, LifeSync pauses mandatory check-in alerts unless overridden by a Special Work Day.
        </p>
        <div className="flex flex-wrap gap-2 pt-1">
          {WEEKDAYS.map((d) => {
            const active = store.weekendSettings.weekdays.includes(d.idx);
            return (
              <button
                key={d.idx}
                type="button"
                onClick={() => toggleWeekendDay(d.idx)}
                className={`px-3.5 py-2 text-xs font-medium rounded-lg border transition-colors ${
                  active
                    ? 'bg-blue-600 border-blue-600 text-white'
                    : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                }`}
              >
                {d.label}
              </button>
            );
          })}
        </div>
      </section>

      {/* Holidays + Leaves + Special Duty Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Holidays Card */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Palmtree className="w-4 h-4 text-sky-600 dark:text-sky-400" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Holidays ({store.holidays.length})
            </h3>
          </div>
          <form onSubmit={addHoliday} className="space-y-2.5 text-sm">
            <div className="grid grid-cols-2 gap-2">
              <input
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="px-2.5 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <select
                value={type}
                onChange={(e) => setType(e.target.value as HolidayType)}
                className="px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="public">Public</option>
                <option value="office">Office</option>
                <option value="personal">Personal</option>
                <option value="custom">Custom</option>
              </select>
            </div>
            <input
              type="text"
              required
              placeholder="Holiday name..."
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
            <input
              type="text"
              placeholder="Notes (optional)"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
            <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
              <input
                type="checkbox"
                checked={reminderEnabled}
                onChange={(e) => setReminderEnabled(e.target.checked)}
              />
              <span>Show holiday reminder</span>
            </label>
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Holiday</span>
            </button>
          </form>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-56 overflow-y-auto">
            {store.holidays.map((h) => (
              <div key={h.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                <div>
                  <p className="font-medium text-slate-900 dark:text-white">{h.name}</p>
                  <p className="text-slate-500 font-mono">
                    {h.date} · {h.type}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => removeHoliday(h.id)}
                  className="p-1 text-slate-400 hover:text-rose-600"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Leave Management Card (Personal / Sick / Unpaid) */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2">
            <CalendarOff className="w-4 h-4 text-violet-600 dark:text-violet-400" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Leave Management ({store.leaveRecords.length})
            </h3>
          </div>
          <form onSubmit={addLeave} className="space-y-2.5 text-sm">
            <div className="grid grid-cols-2 gap-2">
              <input
                type="date"
                required
                value={leaveDate}
                onChange={(e) => setLeaveDate(e.target.value)}
                className="px-2.5 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <select
                value={leaveType}
                onChange={(e) => setLeaveType(e.target.value as LeaveType)}
                className="px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="personal">Personal Leave</option>
                <option value="sick">Sick Leave</option>
                <option value="unpaid">Unpaid Leave</option>
              </select>
            </div>
            <input
              type="text"
              required
              placeholder="Reason for leave..."
              value={leaveReason}
              onChange={(e) => setLeaveReason(e.target.value)}
              className="w-full px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
            />
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-violet-600 hover:bg-violet-700 text-white"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Record Leave Day</span>
            </button>
          </form>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-56 overflow-y-auto">
            {store.leaveRecords.length === 0 ? (
              <p className="text-xs text-slate-500 py-4">No leave records logged.</p>
            ) : (
              store.leaveRecords.map((l) => (
                <div key={l.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                  <div>
                    <p className="font-medium text-slate-900 dark:text-white capitalize">
                      {l.leaveType} Leave
                    </p>
                    <p className="text-slate-500 font-mono">
                      {l.date} · {l.reason}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => removeLeave(l.id)}
                    className="p-1 text-slate-400 hover:text-rose-600"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Special Working Days on Holiday / Weekend */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Briefcase className="w-4 h-4 text-amber-600 dark:text-amber-400" />
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Special Office Duty ({store.specialWorkDays.length})
            </h3>
          </div>
          <p className="text-xs text-slate-500">
            Mark a weekend or holiday as a Special Working Day so attendance counts as extra overtime.
          </p>
          <form onSubmit={addSpecialWorkDay} className="space-y-2.5 text-sm">
            <div className="grid grid-cols-2 gap-2">
              <input
                type="date"
                required
                value={specDate}
                onChange={(e) => setSpecDate(e.target.value)}
                className="px-2.5 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <select
                value={specShiftId}
                onChange={(e) => setSpecShiftId(e.target.value)}
                className="px-2.5 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                {store.shifts.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <input
                type="text"
                required
                placeholder="Duty reason..."
                value={specReason}
                onChange={(e) => setSpecReason(e.target.value)}
                className="col-span-2 px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
              />
              <input
                type="number"
                step="0.25"
                min={1}
                max={3}
                value={specMult}
                onChange={(e) => setSpecMult(Number(e.target.value))}
                className="px-2.5 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950"
                title="Overtime multiplier"
              />
            </div>
            <button
              type="submit"
              className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg bg-amber-600 hover:bg-amber-700 text-white"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add Special Duty Day</span>
            </button>
          </form>

          <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-48 overflow-y-auto">
            {store.specialWorkDays.length === 0 ? (
              <p className="text-xs text-slate-500 py-4">No weekend/holiday special duties logged.</p>
            ) : (
              store.specialWorkDays.map((sw) => (
                <div key={sw.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                  <div>
                    <p className="font-medium text-slate-900 dark:text-white">
                      {sw.date} · {sw.overtimeMultiplier}x OT
                    </p>
                    <p className="text-slate-500">{sw.reason}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => removeSpecialWorkDay(sw.id)}
                    className="p-1 text-slate-400 hover:text-rose-600"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
