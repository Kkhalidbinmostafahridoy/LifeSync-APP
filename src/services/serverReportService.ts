import fs from 'node:fs';
import path from 'node:path';
import * as XLSX from 'xlsx';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { RelationalStore } from '../db/sqliteStore.ts';
import type { LifeSyncStore } from '../types/lifesync.ts';
import { addDaysToDateStr, formatDuration, formatIsoToDhaka12h, getDhakaDateStr } from '../utils/dhakaTime.ts';
import type { GeneratedReportRecord } from './shiftGovernance.ts';

export const REPORT_TYPES = [
  'daily',
  'weekly',
  'monthly',
  'employee',
  'shift',
  'late',
  'overtime',
  'temporary_shifts',
  'breaks_leaves',
] as const;

export type ReportType = (typeof REPORT_TYPES)[number];

const REPORT_LABELS: Record<ReportType, string> = {
  daily: 'Daily Attendance Report',
  weekly: 'Weekly Attendance Report',
  monthly: 'Monthly Attendance Report',
  employee: 'Employee-wise Attendance Report',
  shift: 'Shift-wise Attendance Report',
  late: 'Late Arrival Report',
  overtime: 'Overtime Report',
  temporary_shifts: 'Temporary Shift Change Report',
  breaks_leaves: 'Break & Leave Report',
};

export function getReportsDir(): string {
  const dir = path.resolve(process.cwd(), '.lifesync-data', 'reports');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

interface ReportDataset {
  title: string;
  periodKey: string;
  headers: string[];
  rows: Array<Array<string | number>>;
  summary: Record<string, string | number>;
}

function buildDataset(
  reportType: ReportType,
  periodKey: string,
  store: LifeSyncStore,
  relationalStore: RelationalStore,
): ReportDataset {
  const shiftMap = new Map(store.shifts.map((s) => [s.id, s.name]));
  const employees = relationalStore.listEmployees();
  const primaryEmp = employees[0] ?? {
    employeeCode: 'EMP-001',
    fullName: store.settings.userName || 'Employee',
  };
  const departments = new Map(relationalStore.listDepartments().map((d) => [d.id, d.name]));
  const empDept = employees[0] ? departments.get(employees[0].departmentId) ?? 'General' : 'General';
  const tempChanges = relationalStore.listTemporaryShiftChanges();
  const monthlyAssignments = relationalStore.listMonthlyShiftAssignments();

  const sortedAtt = [...store.attendanceRecords].sort((a, b) => a.date.localeCompare(b.date));

  if (reportType === 'daily') {
    const targetDate = /^\d{4}-\d{2}-\d{2}$/.test(periodKey) ? periodKey : getDhakaDateStr();
    const list = sortedAtt.filter((r) => r.date === targetDate);
    return {
      title: `${REPORT_LABELS.daily} (${targetDate})`,
      periodKey: targetDate,
      headers: ['Date', 'Employee', 'Shift (Recorded)', 'Status', 'Check-In', 'Check-Out', 'Late', 'Early', 'Worked', 'OT'],
      rows: list.map((r) => [
        r.date,
        primaryEmp.fullName,
        shiftMap.get(r.shiftId) ?? r.shiftId,
        r.status.toUpperCase(),
        formatIsoToDhaka12h(r.checkInIso),
        formatIsoToDhaka12h(r.checkOutIso),
        `${r.lateMinutes}m`,
        `${r.earlyDepartureMinutes}m`,
        formatDuration(r.netWorkingMinutes),
        formatDuration(r.overtimeMinutes),
      ]),
      summary: {
        date: targetDate,
        records: list.length,
        totalWorkedMinutes: list.reduce((s, r) => s + r.netWorkingMinutes, 0),
        totalOvertimeMinutes: list.reduce((s, r) => s + r.overtimeMinutes, 0),
      },
    };
  }

  if (reportType === 'weekly') {
    const endDate = /^\d{4}-\d{2}-\d{2}$/.test(periodKey) ? periodKey : getDhakaDateStr();
    const startDate = addDaysToDateStr(endDate, -6);
    const list = sortedAtt.filter((r) => r.date >= startDate && r.date <= endDate);
    return {
      title: `${REPORT_LABELS.weekly} (${startDate} to ${endDate})`,
      periodKey: `${startDate}_${endDate}`,
      headers: ['Date', 'Shift (Recorded)', 'Status', 'Check-In', 'Check-Out', 'Late', 'Early', 'Break', 'Worked', 'OT'],
      rows: list.map((r) => [
        r.date,
        shiftMap.get(r.shiftId) ?? r.shiftId,
        r.status.toUpperCase(),
        formatIsoToDhaka12h(r.checkInIso),
        formatIsoToDhaka12h(r.checkOutIso),
        `${r.lateMinutes}m`,
        `${r.earlyDepartureMinutes}m`,
        `${r.breakMinutes}m`,
        formatDuration(r.netWorkingMinutes),
        formatDuration(r.overtimeMinutes),
      ]),
      summary: {
        startDate,
        endDate,
        records: list.length,
        totalWorkedMinutes: list.reduce((s, r) => s + r.netWorkingMinutes, 0),
        totalLateMinutes: list.reduce((s, r) => s + r.lateMinutes, 0),
        totalOvertimeMinutes: list.reduce((s, r) => s + r.overtimeMinutes, 0),
      },
    };
  }

  if (reportType === 'monthly') {
    const monthKey = /^\d{4}-\d{2}$/.test(periodKey) ? periodKey : getDhakaDateStr().slice(0, 7);
    const list = sortedAtt.filter((r) => r.date.startsWith(monthKey));
    const monthlyAssign = monthlyAssignments.find((m) => m.monthKey === monthKey);
    return {
      title: `${REPORT_LABELS.monthly} (${monthKey})`,
      periodKey: monthKey,
      headers: ['Date', 'Shift (Recorded)', 'Status', 'Check-In', 'Check-Out', 'Late', 'Early', 'Break', 'Worked', 'OT', 'Deficit'],
      rows: list.map((r) => [
        r.date,
        shiftMap.get(r.shiftId) ?? r.shiftId,
        r.status.toUpperCase(),
        formatIsoToDhaka12h(r.checkInIso),
        formatIsoToDhaka12h(r.checkOutIso),
        `${r.lateMinutes}m`,
        `${r.earlyDepartureMinutes}m`,
        `${r.breakMinutes}m`,
        formatDuration(r.netWorkingMinutes),
        formatDuration(r.overtimeMinutes),
        formatDuration(r.deficitMinutes),
      ]),
      summary: {
        month: monthKey,
        regularMonthlyShift: monthlyAssign ? (shiftMap.get(monthlyAssign.shiftId) ?? monthlyAssign.shiftId) : 'Roster/Default',
        records: list.length,
        presentDays: list.filter((r) => r.status === 'present' || r.status === 'late').length,
        lateDays: list.filter((r) => r.lateMinutes > 0).length,
        totalWorkedMinutes: list.reduce((s, r) => s + r.netWorkingMinutes, 0),
        totalOvertimeMinutes: list.reduce((s, r) => s + r.overtimeMinutes, 0),
        totalDeficitMinutes: list.reduce((s, r) => s + r.deficitMinutes, 0),
      },
    };
  }

  if (reportType === 'employee') {
    const monthKey = /^\d{4}-\d{2}$/.test(periodKey) ? periodKey : getDhakaDateStr().slice(0, 7);
    const list = sortedAtt.filter((r) => r.date.startsWith(monthKey));
    const present = list.filter((r) => r.status === 'present' || r.status === 'late').length;
    const late = list.filter((r) => r.lateMinutes > 0).length;
    const totalWorked = list.reduce((s, r) => s + r.netWorkingMinutes, 0);
    const totalOt = list.reduce((s, r) => s + r.overtimeMinutes, 0);
    return {
      title: `${REPORT_LABELS.employee} (${monthKey})`,
      periodKey: monthKey,
      headers: ['Code', 'Employee', 'Department', 'Records', 'Present', 'Late Days', 'Worked Hours', 'Overtime Hours'],
      rows: [
        [
          primaryEmp.employeeCode,
          primaryEmp.fullName,
          empDept,
          list.length,
          present,
          late,
          (totalWorked / 60).toFixed(2),
          (totalOt / 60).toFixed(2),
        ],
      ],
      summary: { month: monthKey, employees: employees.length || 1, totalWorkedMinutes: totalWorked, totalOvertimeMinutes: totalOt },
    };
  }

  if (reportType === 'shift') {
    const monthKey = /^\d{4}-\d{2}$/.test(periodKey) ? periodKey : getDhakaDateStr().slice(0, 7);
    const list = sortedAtt.filter((r) => r.date.startsWith(monthKey));
    const rows = store.shifts.map((sh) => {
      const sRecs = list.filter((r) => r.shiftId === sh.id);
      return [
        sh.name,
        `${sh.startTime}–${sh.endTime}${sh.isOvernight ? ' (+1d)' : ''}`,
        sRecs.length,
        sRecs.filter((r) => r.lateMinutes > 0).length,
        formatDuration(sRecs.reduce((s, r) => s + r.netWorkingMinutes, 0)),
        formatDuration(sRecs.reduce((s, r) => s + r.overtimeMinutes, 0)),
      ];
    });
    return {
      title: `${REPORT_LABELS.shift} (${monthKey})`,
      periodKey: monthKey,
      headers: ['Shift', 'Window', 'Days Logged', 'Late Days', 'Total Worked', 'Total Overtime'],
      rows,
      summary: { month: monthKey, totalShifts: store.shifts.length, records: list.length },
    };
  }

  if (reportType === 'late') {
    const monthKey = /^\d{4}-\d{2}$/.test(periodKey) ? periodKey : getDhakaDateStr().slice(0, 7);
    const list = sortedAtt.filter((r) => r.date.startsWith(monthKey) && r.lateMinutes > 0);
    return {
      title: `${REPORT_LABELS.late} (${monthKey})`,
      periodKey: monthKey,
      headers: ['Date', 'Shift (Recorded)', 'Scheduled Start', 'Actual Check-In', 'Late (min)', 'Status'],
      rows: list.map((r) => [
        r.date,
        shiftMap.get(r.shiftId) ?? r.shiftId,
        formatIsoToDhaka12h(r.scheduledStartIso),
        formatIsoToDhaka12h(r.checkInIso),
        r.lateMinutes,
        r.status.toUpperCase(),
      ]),
      summary: {
        month: monthKey,
        lateDays: list.length,
        totalLateMinutes: list.reduce((s, r) => s + r.lateMinutes, 0),
      },
    };
  }

  if (reportType === 'overtime') {
    const monthKey = /^\d{4}-\d{2}$/.test(periodKey) ? periodKey : getDhakaDateStr().slice(0, 7);
    const list = sortedAtt.filter((r) => r.date.startsWith(monthKey) && r.overtimeMinutes > 0);
    return {
      title: `${REPORT_LABELS.overtime} (${monthKey})`,
      periodKey: monthKey,
      headers: ['Date', 'Shift (Recorded)', 'Worked', 'Expected', 'Overtime (min)', 'Overtime'],
      rows: list.map((r) => [
        r.date,
        shiftMap.get(r.shiftId) ?? r.shiftId,
        formatDuration(r.netWorkingMinutes),
        formatDuration(r.expectedNetMinutes),
        r.overtimeMinutes,
        formatDuration(r.overtimeMinutes),
      ]),
      summary: {
        month: monthKey,
        overtimeDays: list.length,
        totalOvertimeMinutes: list.reduce((s, r) => s + r.overtimeMinutes, 0),
      },
    };
  }

  if (reportType === 'temporary_shifts') {
    return {
      title: REPORT_LABELS.temporary_shifts,
      periodKey: periodKey || getDhakaDateStr().slice(0, 7),
      headers: ['Employee', 'Original Shift', 'Temporary Shift', 'Start Date', 'End Date', 'Status', 'Reason', 'Approved By', 'Created'],
      rows: tempChanges.map((tc) => [
        tc.employeeId,
        shiftMap.get(tc.originalShiftId) ?? tc.originalShiftId,
        shiftMap.get(tc.temporaryShiftId) ?? tc.temporaryShiftId,
        tc.startDate,
        tc.endDate,
        tc.status.toUpperCase(),
        tc.reason,
        tc.approvedBy,
        formatIsoToDhaka12h(tc.createdAt),
      ]),
      summary: {
        totalChanges: tempChanges.length,
        activeChanges: tempChanges.filter((t) => t.status === 'active').length,
      },
    };
  }

  // breaks_leaves
  const monthKey = /^\d{4}-\d{2}$/.test(periodKey) ? periodKey : getDhakaDateStr().slice(0, 7);
  const brks = store.breakRecords.filter((b) => b.date.startsWith(monthKey));
  const lvs = store.leaveRecords.filter((l) => l.date.startsWith(monthKey));
  const rows: Array<Array<string | number>> = [
    ...brks.map((b) => ['BREAK', b.date, b.label, formatIsoToDhaka12h(b.startIso), formatIsoToDhaka12h(b.endIso), `${b.durationMinutes}m`]),
    ...lvs.map((l) => ['LEAVE', l.date, l.leaveType.toUpperCase(), l.status.toUpperCase(), l.reason, 'Full Day']),
  ];
  return {
    title: `${REPORT_LABELS.breaks_leaves} (${monthKey})`,
    periodKey: monthKey,
    headers: ['Type', 'Date', 'Label / Leave Type', 'Start / Status', 'End / Reason', 'Duration'],
    rows,
    summary: {
      month: monthKey,
      breaks: brks.length,
      totalBreakMinutes: brks.reduce((s, b) => s + b.durationMinutes, 0),
      leaves: lvs.length,
    },
  };
}

/**
 * Generates BOTH Excel (.xlsx) and PDF (.pdf) files on disk inside .lifesync-data/reports/
 * and saves immutable report metadata + JSON summary snapshot into SQLite `generated_reports`.
 */
export function generateReportPair(params: {
  reportType: ReportType;
  periodKey?: string;
  generatedBy: string;
  relationalStore: RelationalStore;
}): GeneratedReportRecord[] {
  const { reportType, generatedBy, relationalStore } = params;
  const store = relationalStore.readStore();
  const defaultPeriod =
    reportType === 'daily' || reportType === 'weekly'
      ? getDhakaDateStr()
      : getDhakaDateStr().slice(0, 7);
  const dataset = buildDataset(reportType, params.periodKey || defaultPeriod, store, relationalStore);
  const dir = getReportsDir();
  const stamp = new Date().toISOString();
  const safePeriod = dataset.periodKey.replace(/[^a-zA-Z0-9_-]/g, '_');
  const uniqueSuffix = Date.now();
  const baseName = `LifeSync_${reportType}_${safePeriod}_${uniqueSuffix}`;
  const summaryJson = JSON.stringify(dataset.summary);

  // 1. Generate Excel (.xlsx)
  const xlsxObjects = dataset.rows.length
    ? dataset.rows.map((row) =>
        Object.fromEntries(dataset.headers.map((h, i) => [h, row[i] ?? ''])),
      )
    : [{ Notice: 'No records found for this period' }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(
      Object.entries(dataset.summary).map(([Metric, Value]) => ({ Metric, Value })),
    ),
    'Summary',
  );
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(xlsxObjects), 'Data');
  const xlsxBuffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  const xlsxFileName = `${baseName}.xlsx`;
  const xlsxPath = path.join(dir, xlsxFileName);
  fs.writeFileSync(xlsxPath, xlsxBuffer);

  const xlsxRec = relationalStore.saveGeneratedReportRecord({
    id: `rpt_xlsx_${reportType}_${uniqueSuffix}`,
    reportType,
    periodKey: dataset.periodKey,
    format: 'xlsx',
    fileName: xlsxFileName,
    filePath: xlsxPath,
    fileSizeBytes: xlsxBuffer.byteLength,
    recordCount: dataset.rows.length,
    generatedBy,
    generatedAt: stamp,
    summaryJson,
  });

  // 2. Generate PDF (.pdf)
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  doc.setFontSize(16);
  doc.text(dataset.title, 40, 42);
  doc.setFontSize(9.5);
  doc.setTextColor(100);
  doc.text(
    `Timezone: Asia/Dhaka (UTC+6) · Generated: ${formatIsoToDhaka12h(stamp)} · By: ${generatedBy} · Historical shift recorded per day`,
    40,
    59,
  );
  autoTable(doc, {
    startY: 74,
    head: [dataset.headers],
    body: dataset.rows.length ? dataset.rows : [['No records found for this period']],
    styles: { fontSize: 8 },
    headStyles: { fillColor: [30, 58, 138] },
  });
  const pdfArrayBuffer = doc.output('arraybuffer');
  const pdfBuffer = Buffer.from(pdfArrayBuffer);
  const pdfFileName = `${baseName}.pdf`;
  const pdfPath = path.join(dir, pdfFileName);
  fs.writeFileSync(pdfPath, pdfBuffer);

  const pdfRec = relationalStore.saveGeneratedReportRecord({
    id: `rpt_pdf_${reportType}_${uniqueSuffix}`,
    reportType,
    periodKey: dataset.periodKey,
    format: 'pdf',
    fileName: pdfFileName,
    filePath: pdfPath,
    fileSizeBytes: pdfBuffer.byteLength,
    recordCount: dataset.rows.length,
    generatedBy,
    generatedAt: stamp,
    summaryJson,
  });

  return [xlsxRec, pdfRec];
}

/**
 * Safely triggers automatic report refreshes without blocking API responses on minor IO issues.
 */
export function refreshCoreReports(
  relationalStore: RelationalStore,
  generatedBy = 'auto_sync',
  types: ReportType[] = ['daily', 'monthly'],
): GeneratedReportRecord[] {
  const created: GeneratedReportRecord[] = [];
  for (const t of types) {
    try {
      const pair = generateReportPair({ reportType: t, generatedBy, relationalStore });
      created.push(...pair);
    } catch (err) {
      console.error(`[AutoReport Error] ${t}:`, err instanceof Error ? err.message : err);
    }
  }
  return created;
}
