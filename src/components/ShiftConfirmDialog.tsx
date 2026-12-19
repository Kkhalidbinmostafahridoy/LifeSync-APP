import React from 'react';
import { AlertTriangle } from 'lucide-react';
import type { ShiftActivationImpact } from '../services/plannerEngine.ts';

interface Props {
  shiftName: string;
  impact: ShiftActivationImpact;
  onConfirmReplace: () => void;
  onKeepExisting: () => void;
  onCancel: () => void;
}

export const ShiftConfirmDialog: React.FC<Props> = ({
  shiftName,
  impact,
  onConfirmReplace,
  onKeepExisting,
  onCancel,
}) => {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-xs p-4">
      <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl shadow-2xl p-6 space-y-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-lg bg-amber-600 text-white flex items-center justify-center shrink-0">
            <AlertTriangle className="w-5 h-5" />
          </div>
          <div>
            <p className="text-xs font-medium text-amber-600 dark:text-amber-400">
              Active Schedule Confirmation
            </p>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white mt-0.5">
              Switch to {shiftName}?
            </h3>
          </div>
        </div>

        <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
          {impact.reason}
        </p>

        <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400 space-y-1 tabular-nums">
          <p>Existing blocks today: {impact.existingBlockCount}</p>
          <p>Completed schedule blocks preserved: {impact.completedBlockCount}</p>
          <p>Completed tasks preserved: {impact.completedTaskCount}</p>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onKeepExisting}
            className="px-3.5 py-2 text-xs font-medium rounded-lg border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Assign Shift Only
          </button>
          <button
            type="button"
            onClick={onConfirmReplace}
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
          >
            Preserve Completed &amp; Rebuild Routine
          </button>
        </div>
      </div>
    </div>
  );
};
