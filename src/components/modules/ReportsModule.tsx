import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Database,
  Download,
  FileSpreadsheet,
  FileText,
  HardDrive,
  RefreshCw,
  Settings2,
} from 'lucide-react';
import { useLifeSync } from '../../context/LifeSyncContext.tsx';
import { computeMonthlyAttendanceSummary } from '../../services/attendanceEngine.ts';
import { exportMonthlyExcelReport, exportMonthlyPdfReport } from '../../services/exportService.ts';
import type { GeneratedReportRecord } from '../../services/shiftGovernance.ts';
import type { FinePolicy } from '../../types/lifesync.ts';
import { apiRequest, isServerUnavailableResult, resolveApiUrl, shouldUseLocalMode } from '../../utils/apiClient.ts';
import { formatDuration, formatIsoToDhaka12h, getDhakaParts } from '../../utils/dhakaTime.ts';

interface SqliteBackupEntry {
  fileName: string;
  sizeBytes: number;
  createdAt: string;
}

const REPORT_TYPE_META: Array<{ key: GeneratedReportRecord['reportType']; label: string; desc: string }> = [
  { key: 'daily', label: 'Daily Attendance', desc: 'Today’s punches, late/early, net worked & OT' },
  { key: 'weekly', label: 'Weekly Attendance', desc: 'Last 7 days summary in Asia/Dhaka' },
  { key: 'monthly', label: 'Monthly Attendance', desc: 'Full selected month ledger & regular shift' },
  { key: 'employee', label: 'Employee-wise Report', desc: 'Employee attendance totals & hours' },
  { key: 'shift', label: 'Shift-wise Report', desc: 'Morning, Evening & Night breakdown' },
  { key: 'late', label: 'Late Arrival Report', desc: 'Filtered dates with late minutes > 0' },
  { key: 'overtime', label: 'Overtime Report', desc: 'Filtered dates with overtime > 0' },
  { key: 'temporary_shifts', label: 'Temporary Shift Changes', desc: 'Overrides, reasons, approvers & dates' },
  { key: 'breaks_leaves', label: 'Break & Leave Report', desc: 'Office breaks & leave history' },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function safePositiveNumber(raw: string, fallback = 0): number {
  const num = Number(raw);
  return Number.isFinite(num) && num >= 0 ? num : fallback;
}

export const ReportsModule: React.FC = () => {
  const { store, updateStore, connectionMode } = useLifeSync();
  const { year: curY, month: curM } = getDhakaParts();
  const [monthValue, setMonthValue] = useState(
    `${curY}-${String(curM).padStart(2, '0')}`,
  );
  const [showPolicyEditor, setShowPolicyEditor] = useState(false);
  const [policyDraft, setPolicyDraft] = useState<FinePolicy>(store.settings.finePolicy);

  useEffect(() => {
    setPolicyDraft(store.settings.finePolicy);
  }, [store.settings.finePolicy]);

  const [latestByType, setLatestByType] = useState<
    Record<string, { pdf: GeneratedReportRecord | null; xlsx: GeneratedReportRecord | null }>
  >({});
  const [backups, setBackups] = useState<SqliteBackupEntry[]>([]);
  const [busyType, setBusyType] = useState<string | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [hubNotice, setHubNotice] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [parsedYear, parsedMonth] = monthValue.split('-').map(Number);
  const selYear = Number.isFinite(parsedYear) && parsedYear > 2000 ? parsedYear : curY;
  const selMonth = Number.isFinite(parsedMonth) && parsedMonth >= 1 && parsedMonth <= 12 ? parsedMonth : curM;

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

  const loadHub = useCallback(async () => {
    if (connectionMode === 'local' || shouldUseLocalMode()) {
      return;
    }
    try {
      const [rptRes, bakRes] = await Promise.all([
        apiRequest<{
          latestByType: Record<string, { pdf: GeneratedReportRecord | null; xlsx: GeneratedReportRecord | null }>;
        }>('/api/reports/generated?limit=120'),
        apiRequest<{ backups: SqliteBackupEntry[] }>('/api/backups/sqlite'),
      ]);
      if (rptRes.ok && rptRes.data) {
        setLatestByType(rptRes.data.latestByType || {});
      }
      if (bakRes.ok && bakRes.data) {
        setBackups(bakRes.data.backups || []);
      }
    } catch {
      // keep existing UI state
    }
  }, [connectionMode]);

  useEffect(() => {
    void loadHub();
  }, [loadHub]);

  const exportOnDevicePair = () => {
    exportMonthlyExcelReport({
      summary,
      records: store.attendanceRecords,
      shifts: store.shifts,
      corrections: store.attendanceCorrections,
    });
    exportMonthlyPdfReport({
      summary,
      records: store.attendanceRecords,
      shifts: store.shifts,
      userName: store.settings.userName,
    });
    setHubNotice({
      type: 'ok',
      text: `Exported Excel (.xlsx) and PDF attendance report directly on this device for ${monthValue}.`,
    });
  };

  const generateServerReport = async (reportType: string) => {
    setHubNotice(null);
    if (connectionMode === 'local' || shouldUseLocalMode()) {
      exportOnDevicePair();
      return;
    }
    setBusyType(reportType);
    try {
      const periodKey =
        reportType === 'daily' || reportType === 'weekly' ? undefined : monthValue;
      const res = await apiRequest<{ created?: GeneratedReportRecord[] }>('/api/reports/generate', {
        method: 'POST',
        body: JSON.stringify({
          reportType,
          periodKey,
          actor: store.settings.userName || 'Manual',
        }),
      });
      if (isServerUnavailableResult(res)) {
        exportOnDevicePair();
        return;
      }
      if (!res.ok) {
        setHubNotice({ type: 'err', text: res.error || 'Failed to generate report files.' });
      } else {
        setHubNotice({
          type: 'ok',
          text:
            reportType === 'all'
              ? `Generated ${res.data?.created?.length ?? 0} PDF & Excel report files successfully.`
              : `Generated PDF & Excel pair for "${reportType}". Ready to download below.`,
        });
      }
      await loadHub();
    } catch {
      setHubNotice({ type: 'err', text: 'Could not reach server to generate reports.' });
    } finally {
      setBusyType(null);
    }
  };

  const downloadOnDeviceBackup = () => {
    const json = JSON.stringify(store, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LifeSync_Device_Backup_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setHubNotice({
      type: 'ok',
      text: `Downloaded full LifeSync JSON backup (${formatBytes(blob.size)}) cleanly on this device.`,
    });
  };

  const triggerSqliteBackup = async () => {
    setHubNotice(null);
    if (connectionMode === 'local' || shouldUseLocalMode()) {
      downloadOnDeviceBackup();
      return;
    }
    setBackupBusy(true);
    try {
      const res = await apiRequest<{ backup?: SqliteBackupEntry }>('/api/backups/sqlite/create', {
        method: 'POST',
        body: JSON.stringify({ reason: 'manual' }),
      });
      if (isServerUnavailableResult(res)) {
        downloadOnDeviceBackup();
        return;
      }
      if (!res.ok) {
        setHubNotice({ type: 'err', text: res.error || 'Backup failed.' });
      } else if (res.data?.backup) {
        setHubNotice({
          type: 'ok',
          text: `Safe SQLite backup created: ${res.data.backup.fileName} (${formatBytes(res.data.backup.sizeBytes)}).`,
        });
      }
      await loadHub();
    } catch {
      setHubNotice({ type: 'err', text: 'Could not create backup.' });
    } finally {
      setBackupBusy(false);
    }
  };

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
      {/* Header & Quick Client Exports */}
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
            <span>Quick Excel (.xlsx)</span>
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
            <span>Quick PDF</span>
          </button>
        </div>
      </div>

      {/* Automatic PDF & Excel Reports Hub (9 Permanent Server-Side Reports) */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Automatic PDF &amp; Excel Reports Hub
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Reports automatically refresh on check-in, check-out, shift changes, and daily rollover. Stored permanently with real .pdf and .xlsx downloads.
            </p>
          </div>
          <button
            type="button"
            disabled={busyType !== null}
            onClick={() => void generateServerReport('all')}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-50 shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busyType === 'all' ? 'animate-spin' : ''}`} />
            <span>{busyType === 'all' ? 'Generating All...' : 'Generate All 9 Reports'}</span>
          </button>
        </div>

        {hubNotice && (
          <p
            className={`text-xs font-medium ${
              hubNotice.type === 'ok'
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-rose-700 dark:text-rose-400'
            }`}
          >
            {hubNotice.text}
          </p>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="text-[11px] uppercase tracking-wider text-slate-500 border-b border-slate-200 dark:border-slate-800">
              <tr>
                <th className="py-2 pr-3">Report Type</th>
                <th className="py-2 pr-3">Latest Generated</th>
                <th className="py-2 pr-3">Records</th>
                <th className="py-2 pr-3">Downloads</th>
                <th className="py-2 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {REPORT_TYPE_META.map((meta) => {
                const pair = latestByType[meta.key];
                const pdf = pair?.pdf ?? null;
                const xlsx = pair?.xlsx ?? null;
                const latestTs = pdf?.generatedAt || xlsx?.generatedAt || null;
                const recCount = pdf?.recordCount ?? xlsx?.recordCount ?? null;
                return (
                  <tr key={meta.key}>
                    <td className="py-2.5 pr-3">
                      <p className="font-semibold text-slate-900 dark:text-white">{meta.label}</p>
                      <p className="text-[11px] text-slate-500">{meta.desc}</p>
                    </td>
                    <td className="py-2.5 pr-3 font-mono tabular-nums whitespace-nowrap text-slate-600 dark:text-slate-300">
                      {latestTs ? formatIsoToDhaka12h(latestTs) : 'Not generated yet'}
                    </td>
                    <td className="py-2.5 pr-3 font-mono tabular-nums whitespace-nowrap">
                      {recCount !== null ? recCount : '—'}
                    </td>
                    <td className="py-2.5 pr-3 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        {pdf ? (
                          <a
                            href={resolveApiUrl(`/api/reports/download/${encodeURIComponent(pdf.id)}`)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/30 font-medium"
                          >
                            <Download className="w-3 h-3" />
                            <span>PDF</span>
                          </a>
                        ) : (
                          <span className="text-slate-400">PDF —</span>
                        )}
                        {xlsx ? (
                          <a
                            href={resolveApiUrl(`/api/reports/download/${encodeURIComponent(xlsx.id)}`)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/30 font-medium"
                          >
                            <Download className="w-3 h-3" />
                            <span>Excel</span>
                          </a>
                        ) : (
                          <span className="text-slate-400">Excel —</span>
                        )}
                      </div>
                    </td>
                    <td className="py-2.5 text-right whitespace-nowrap">
                      <button
                        type="button"
                        disabled={busyType !== null}
                        onClick={() => void generateServerReport(meta.key)}
                        className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 font-medium"
                      >
                        {busyType === meta.key ? 'Working...' : 'Regenerate'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Permanent SQLite Storage & Safe Daily Backups */}
      <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <Database className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Permanent Data Storage &amp; Safe SQLite Backups
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                All attendance, shifts, overrides, breaks, leaves, and reports are stored permanently in SQLite with automatic daily safe backups (up to 30 retained).
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={backupBusy}
            onClick={() => void triggerSqliteBackup()}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white disabled:opacity-50 shrink-0"
          >
            <HardDrive className="w-3.5 h-3.5" />
            <span>{backupBusy ? 'Creating Backup...' : 'Create Backup Now'}</span>
          </button>
        </div>

        {backups.length === 0 ? (
          <p className="text-xs text-slate-500">No SQLite backup files found yet.</p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
            {backups.slice(0, 9).map((bk) => (
              <div
                key={bk.fileName}
                className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-950/60"
              >
                <p className="font-mono font-medium truncate" title={bk.fileName}>
                  {bk.fileName}
                </p>
                <p className="text-[11px] text-slate-500 mt-1 font-mono tabular-nums">
                  {formatBytes(bk.sizeBytes)} · {formatIsoToDhaka12h(bk.createdAt)}
                </p>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Configurable Fine Policy Editor */}
      {showPolicyEditor && (
        <form
          onSubmit={saveFinePolicy}
          className="bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-900 rounded-xl p-5 space-y-4"
        >
          <div>
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Configure Office Fine / Penalty Rules
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Enter your organization&apos;s exact deduction rates. LifeSync never assumes penalty amounts without your configuration.
            </p>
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
                  setPolicyDraft({ ...policyDraft, latePerMinuteRate: safePositiveNumber(e.target.value) })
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
                  setPolicyDraft({ ...policyDraft, flatLateAfterMinutes: safePositiveNumber(e.target.value) })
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
                  setPolicyDraft({ ...policyDraft, flatLateAmount: safePositiveNumber(e.target.value) })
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
                  setPolicyDraft({ ...policyDraft, missingCheckInPenalty: safePositiveNumber(e.target.value) })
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
                  setPolicyDraft({ ...policyDraft, missingCheckOutPenalty: safePositiveNumber(e.target.value) })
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
                  setPolicyDraft({ ...policyDraft, deficitPerHourRate: safePositiveNumber(e.target.value) })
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
                  setPolicyDraft({ ...policyDraft, absentDayPenalty: safePositiveNumber(e.target.value) })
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
    </div>
  );
};
