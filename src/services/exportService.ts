import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { AttendanceCorrection, AttendanceRecord, Shift } from '../types/lifesync.ts';
import type { MonthlyAttendanceSummary } from './attendanceEngine.ts';
import { formatDuration, formatIsoToDhaka12h } from '../utils/dhakaTime.ts';

export function exportMonthlyExcelReport(params: {
  summary: MonthlyAttendanceSummary;
  records: AttendanceRecord[];
  shifts: Shift[];
  corrections: AttendanceCorrection[];
}) {
  const { summary, records, shifts, corrections } = params;
  const shiftMap = new Map(shifts.map((s) => [s.id, s]));

  const summaryRows = [
    { Metric: 'Month', Value: summary.monthKey },
    { Metric: 'Total Working Days', Value: summary.totalWorkingDays },
    { Metric: 'Total Present Days', Value: summary.totalPresentDays },
    { Metric: 'Total Absent Days', Value: summary.totalAbsentDays },
    { Metric: 'Total Leave Days', Value: summary.totalLeaveDays },
    { Metric: 'Holidays / Weekends', Value: summary.totalHolidayOrWeekendDays },
    { Metric: 'Special Duty Days', Value: summary.totalSpecialWorkDays },
    { Metric: 'Total Late Days', Value: summary.totalLateDays },
    { Metric: 'Total Late Minutes', Value: summary.totalLateMinutes },
    { Metric: 'Total Early Departure Minutes', Value: summary.totalEarlyDepartureMinutes },
    { Metric: 'Total Overtime', Value: formatDuration(summary.totalOvertimeMinutes) },
    { Metric: 'Total Expected Hours', Value: (summary.totalExpectedMinutes / 60).toFixed(2) },
    { Metric: 'Total Actual Net Hours', Value: (summary.totalActualMinutes / 60).toFixed(2) },
    { Metric: 'Total Deficit Hours', Value: (summary.totalDeficitMinutes / 60).toFixed(2) },
    { Metric: 'Missing Check-In Count', Value: summary.missingCheckInCount },
    { Metric: 'Missing Check-Out Count', Value: summary.missingCheckOutCount },
    {
      Metric: 'Estimated Total Fine',
      Value: summary.fines.isConfigured
        ? `${summary.fines.currency} ${summary.fines.totalEstimatedFine}`
        : 'Not Configured',
    },
  ];

  const ledgerRows = records
    .filter((r) => r.date.startsWith(summary.monthKey))
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((r) => ({
      Date: r.date,
      Shift: shiftMap.get(r.shiftId)?.name ?? r.shiftId,
      Status: r.status.toUpperCase(),
      'Check-In (Dhaka)': formatIsoToDhaka12h(r.checkInIso),
      'Check-Out (Dhaka)': formatIsoToDhaka12h(r.checkOutIso),
      'Late (min)': r.lateMinutes,
      'Early Out (min)': r.earlyDepartureMinutes,
      'Break (min)': r.breakMinutes,
      'Net Work': formatDuration(r.netWorkingMinutes),
      Overtime: formatDuration(r.overtimeMinutes),
      Deficit: formatDuration(r.deficitMinutes),
      Confirmed: r.dailyConfirmed ? 'Yes' : 'No',
      Corrected: r.hasCorrections ? 'Yes' : 'No',
      Notes: r.notes,
    }));

  const correctionRows = corrections
    .filter((c) => c.date.startsWith(summary.monthKey))
    .map((c) => ({
      Date: c.date,
      Field: c.field,
      'Original Value': c.originalValue,
      'Corrected Value': c.correctedValue,
      Approval: c.approvalStatus.toUpperCase(),
      Reason: c.reason,
      'Corrected At (Dhaka)': formatIsoToDhaka12h(c.correctedAt),
    }));

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(summaryRows), 'Summary');
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(ledgerRows.length ? ledgerRows : [{ Notice: 'No attendance records for this month' }]),
    'Attendance Ledger',
  );
  XLSX.utils.book_append_sheet(
    wb,
    XLSX.utils.json_to_sheet(correctionRows.length ? correctionRows : [{ Notice: 'No manual corrections' }]),
    'Audit Log',
  );

  XLSX.writeFile(wb, `LifeSync_Attendance_${summary.monthKey}.xlsx`);
}

export function exportMonthlyPdfReport(params: {
  summary: MonthlyAttendanceSummary;
  records: AttendanceRecord[];
  shifts: Shift[];
  userName: string;
}) {
  const { summary, records, shifts, userName } = params;
  const shiftMap = new Map(shifts.map((s) => [s.id, s]));
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });

  doc.setFontSize(18);
  doc.text(`LifeSync Monthly Attendance Report — ${summary.monthKey}`, 40, 42);
  doc.setFontSize(10);
  doc.setTextColor(100);
  doc.text(`Personal Workspace: ${userName} · Timezone: Asia/Dhaka (UTC+6)`, 40, 60);

  autoTable(doc, {
    startY: 75,
    head: [['Working Days', 'Present', 'Absent', 'Late Days', 'Late Min', 'Expected Hrs', 'Actual Hrs', 'Deficit', 'Overtime', 'Est. Fine']],
    body: [[
      String(summary.totalWorkingDays),
      String(summary.totalPresentDays),
      String(summary.totalAbsentDays),
      String(summary.totalLateDays),
      String(summary.totalLateMinutes),
      (summary.totalExpectedMinutes / 60).toFixed(1),
      (summary.totalActualMinutes / 60).toFixed(1),
      formatDuration(summary.totalDeficitMinutes),
      formatDuration(summary.totalOvertimeMinutes),
      summary.fines.isConfigured
        ? `${summary.fines.currency} ${summary.fines.totalEstimatedFine}`
        : 'Not Configured',
    ]],
    theme: 'grid',
    headStyles: { fillColor: [30, 41, 59] },
  });

  const monthRecords = records
    .filter((r) => r.date.startsWith(summary.monthKey))
    .sort((a, b) => a.date.localeCompare(b.date));

  const finalY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 140;

  autoTable(doc, {
    startY: finalY + 18,
    head: [['Date', 'Shift', 'Status', 'Check-In', 'Check-Out', 'Late', 'Break', 'Net Work', 'Overtime', 'Deficit']],
    body: monthRecords.length
      ? monthRecords.map((r) => [
          r.date,
          shiftMap.get(r.shiftId)?.name ?? r.shiftId,
          r.status.toUpperCase(),
          formatIsoToDhaka12h(r.checkInIso),
          formatIsoToDhaka12h(r.checkOutIso),
          `${r.lateMinutes}m`,
          `${r.breakMinutes}m`,
          formatDuration(r.netWorkingMinutes),
          formatDuration(r.overtimeMinutes),
          formatDuration(r.deficitMinutes),
        ])
      : [['—', 'No records logged for this month', '', '', '', '', '', '', '', '']],
    styles: { fontSize: 8.5 },
    headStyles: { fillColor: [37, 99, 235] },
  });

  doc.save(`LifeSync_Attendance_${summary.monthKey}.pdf`);
}
