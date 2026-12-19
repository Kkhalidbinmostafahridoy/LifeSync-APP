import type { DailyScheduleBlock, LifeSyncStore, NotificationItem, SmartAlarm } from '../types/lifesync.ts';
import {
  addDaysToDateStr,
  getDhakaDateStr,
  getDhakaTimeHHMM,
  getWeekdayOfDateStr,
  hhmmToMinutes,
} from '../utils/dhakaTime.ts';
import { isDateHolidayOrWeekend, resolveShiftForDate } from './attendanceEngine.ts';

export interface ProtectedSleepWindow {
  startMin: number;
  endMin: number;
  title: string;
  isPostNightRecovery: boolean;
}

export interface SuppressedAlarmInfo {
  alarm: SmartAlarm;
  reason: string;
  windowTitle: string;
}

export interface GuardianEvaluation {
  alerts: Array<{
    key: string;
    title: string;
    message: string;
    severity: 'info' | 'warning' | 'alert';
    actionTarget?: 'checkin' | 'checkout' | 'attendance';
  }>;
  triggeredAlarms: SmartAlarm[];
  suppressedAlarms: SuppressedAlarmInfo[];
  protectedSleepWindows: ProtectedSleepWindow[];
  newNotifications: NotificationItem[];
}

export function getProtectedSleepWindows(
  date: string,
  dailySchedules: DailyScheduleBlock[],
): ProtectedSleepWindow[] {
  const windows: ProtectedSleepWindow[] = [];
  const prevDate = addDaysToDateStr(date, -1);

  // 1. Sleep blocks and post-night protected recovery blocks anchored on `date`
  for (const b of dailySchedules) {
    if (b.date !== date) continue;
    const s = hhmmToMinutes(b.startTime);
    const e = s + b.durationMinutes;
    if (b.blockType === 'sleep') {
      // Clip to [0, 1440] on today's calendar timeline
      windows.push({
        startMin: Math.max(0, s),
        endMin: Math.min(1440, e),
        title: b.title,
        isPostNightRecovery: Boolean(b.sourceShiftDate),
      });
    } else if (b.blockType === 'recovery' && (b.isProtected || b.sourceShiftDate)) {
      windows.push({
        startMin: Math.max(0, s),
        endMin: Math.min(1440, e),
        title: b.title,
        isPostNightRecovery: Boolean(b.sourceShiftDate),
      });
    }
  }

  // 2. Overnight sleep blocks from `prevDate` spilling past midnight into `date`
  for (const b of dailySchedules) {
    if (b.date !== prevDate || b.blockType !== 'sleep') continue;
    const s = hhmmToMinutes(b.startTime);
    const e = s + b.durationMinutes;
    if (e > 1440) {
      windows.push({
        startMin: 0,
        endMin: e - 1440,
        title: `${b.title} (Overnight Cont.)`,
        isPostNightRecovery: Boolean(b.sourceShiftDate),
      });
    }
  }

  return windows;
}

export function checkAlarmAgainstProtectedSleep(
  alarm: SmartAlarm,
  date: string,
  dailySchedules: DailyScheduleBlock[],
): { blocked: boolean; reason: string | null; windowTitle: string | null } {
  const windows = getProtectedSleepWindows(date, dailySchedules);
  if (windows.length === 0) return { blocked: false, reason: null, windowTitle: null };

  const alarmMin = hhmmToMinutes(alarm.time);

  for (const win of windows) {
    // Strictly inside sleep/recovery window (allow alarm right AT win.endMin to wake up!)
    if (alarmMin >= win.startMin && alarmMin < win.endMin) {
      if (alarm.alarmType === 'wakeup') {
        const elapsedSleep = alarmMin - win.startMin;
        // Allow wakeup only if it doesn't cut short a <6h recovery unless sleep started yesterday
        const sleptIncludingOvernight = win.startMin === 0 ? elapsedSleep + 120 : elapsedSleep;
        if (sleptIncludingOvernight >= 360) {
          continue;
        }
        return {
          blocked: true,
          windowTitle: win.title,
          reason: `Wake-up alarm at ${alarm.time} blocked inside "${win.title}" to protect minimum 6h recovery sleep.`,
        };
      }

      return {
        blocked: true,
        windowTitle: win.title,
        reason: `Alarm "${alarm.title}" (${alarm.time}) suppressed during "${win.title}" — Sleep & recovery cannot be interrupted.`,
      };
    }
  }

  return { blocked: false, reason: null, windowTitle: null };
}

export function evaluateAttendanceGuardian(store: LifeSyncStore, now: Date = new Date()): GuardianEvaluation {
  const today = getDhakaDateStr(now);
  const nowHHMM = getDhakaTimeHHMM(now);
  const nowMinutes = hhmmToMinutes(nowHHMM);
  const nowIso = now.toISOString();
  const weekday = getWeekdayOfDateStr(today);

  const alerts: GuardianEvaluation['alerts'] = [];
  const newNotifications: NotificationItem[] = [];
  const protectedSleepWindows = getProtectedSleepWindows(today, store.dailySchedules);
  const suppressedAlarms: SuppressedAlarmInfo[] = [];

  // 1. Check historical missing check-in or missing check-out
  const incompleteRecords = store.attendanceRecords.filter(
    (r) =>
      r.date < today &&
      (r.status === 'missing_checkout' ||
        r.status === 'missing_checkin' ||
        (r.checkInIso && !r.checkOutIso)),
  );

  for (const inc of incompleteRecords) {
    alerts.push({
      key: `incomplete_${inc.date}`,
      title: `Incomplete Attendance on ${inc.date}`,
      message: !inc.checkOutIso
        ? 'Checked in without a recorded Check-Out. Review and submit a documented correction.'
        : 'Missing Check-In timestamp.',
      severity: 'warning',
      actionTarget: 'attendance',
    });
  }

  // 2. Check today's shift and attendance status (honoring Holidays, Weekends, Leaves, and Special Work Days)
  const { isHoliday, isWeekend, isLeave, isSpecialWorkDay, holiday, leave, specialWorkDay } =
    isDateHolidayOrWeekend(
      today,
      store.holidays,
      store.weekendSettings,
      store.leaveRecords ?? [],
      store.specialWorkDays ?? [],
    );

  if (isLeave && leave) {
    alerts.push({
      key: `leave_${today}`,
      title: `Approved Leave (${leave.leaveType.toUpperCase()})`,
      message: `${leave.reason || 'Personal leave active today.'} Mandatory office check-in alerts are paused.`,
      severity: 'info',
    });
  } else if (!isHoliday && !isWeekend) {
    const todayShift = specialWorkDay
      ? store.shifts.find((s) => s.id === specialWorkDay.shiftId) ??
        resolveShiftForDate(today, store.shifts, store.shiftAssignments, store.settings.defaultShiftId)
      : resolveShiftForDate(today, store.shifts, store.shiftAssignments, store.settings.defaultShiftId);

    const todayRec = store.attendanceRecords.find((r) => r.date === today);
    const shiftStartMin = hhmmToMinutes(todayShift.startTime);
    const shiftEndMin = hhmmToMinutes(todayShift.endTime);

    if (!todayRec || !todayRec.checkInIso) {
      if (nowMinutes >= shiftStartMin) {
        const minsPast = nowMinutes - shiftStartMin;
        alerts.push({
          key: `missing_checkin_${today}`,
          title: isSpecialWorkDay ? 'Special Work Day: Check-In Reminder' : 'Missed Check-In Alert',
          message: `Your ${todayShift.name} started at ${todayShift.startTime} (${minsPast}m ago) and you haven't checked in yet. PC activity never auto-checks you in—please click Check In.`,
          severity: 'alert',
          actionTarget: 'checkin',
        });
      } else if (shiftStartMin - nowMinutes <= 15) {
        alerts.push({
          key: `upcoming_checkin_${today}`,
          title: 'Shift Starting Soon',
          message: `${todayShift.name} starts in ${shiftStartMin - nowMinutes} minutes (${todayShift.startTime}).`,
          severity: 'info',
          actionTarget: 'checkin',
        });
      }
    } else if (todayRec.checkInIso && !todayRec.checkOutIso && !todayShift.isOvernight) {
      if (nowMinutes >= shiftEndMin) {
        alerts.push({
          key: `overdue_checkout_${today}`,
          title: 'Check-Out Reminder',
          message: `Your ${todayShift.name} ended at ${todayShift.endTime}. Remember to click Check Out so your net hours and commute countdown start.`,
          severity: 'warning',
          actionTarget: 'checkout',
        });
      } else if (shiftEndMin - nowMinutes <= 15) {
        alerts.push({
          key: `approaching_checkout_${today}`,
          title: 'Check-Out Approaching',
          message: `Expected shift end is in ${shiftEndMin - nowMinutes} minutes (${todayShift.endTime}).`,
          severity: 'info',
          actionTarget: 'checkout',
        });
      }
    }
  } else if (holiday?.reminderEnabled) {
    alerts.push({
      key: `holiday_${today}`,
      title: `Holiday Mode: ${holiday.name}`,
      message: 'Mandatory office check-in alerts are paused. Personal Productivity Schedule is active.',
      severity: 'info',
    });
  }

  // 3. Evaluate Smart Alarms (exact minute or missed since lastHeartbeatIso) + Enforce Sleep Protection!
  const triggeredAlarms: SmartAlarm[] = [];
  const lastHbDate = getDhakaDateStr(new Date(store.lastHeartbeatIso || nowIso));
  const lastHbMin = hhmmToMinutes(getDhakaTimeHHMM(new Date(store.lastHeartbeatIso || nowIso)));
  const protectSleep = store.settings.sleepAlarmProtectionEnabled !== false;

  for (const alarm of store.alarms) {
    if (!alarm.enabled) continue;
    if (alarm.lastTriggeredDate === today) continue;
    if (alarm.snoozedUntilIso && new Date(alarm.snoozedUntilIso).getTime() > now.getTime()) {
      continue;
    }

    const matchesDay =
      alarm.repeatMode === 'daily' ||
      (alarm.repeatMode === 'weekdays' && alarm.weekdays.includes(weekday)) ||
      (alarm.repeatMode === 'once' && alarm.oneTimeDate === today);

    if (!matchesDay) continue;

    if (
      (isHoliday || isWeekend || isLeave) &&
      !isSpecialWorkDay &&
      (alarm.alarmType === 'office_checkin' || alarm.alarmType === 'office_checkout')
    ) {
      continue;
    }

    const alarmMin = hhmmToMinutes(alarm.time);
    const isDueNow = nowHHMM === alarm.time;
    const wasMissedWhileClosed =
      lastHbDate === today && alarmMin > lastHbMin && alarmMin < nowMinutes && nowMinutes - alarmMin <= 180;

    if (isDueNow || wasMissedWhileClosed) {
      if (protectSleep) {
        const sleepCheck = checkAlarmAgainstProtectedSleep(alarm, today, store.dailySchedules);
        if (sleepCheck.blocked) {
          suppressedAlarms.push({
            alarm,
            reason: sleepCheck.reason || 'Protected 6h+ sleep window',
            windowTitle: sleepCheck.windowTitle || 'Sleep Protection',
          });
          continue;
        }
      }

      triggeredAlarms.push(alarm);
      newNotifications.push({
        id: `notif_alm_${alarm.id}_${today}_${Date.now()}`,
        type: alarm.alarmType,
        title: wasMissedWhileClosed ? `Reconciled Reminder: ${alarm.title}` : `Alarm: ${alarm.title}`,
        message: wasMissedWhileClosed
          ? `Scheduled for ${alarm.time} (reconciled upon LifeSync startup). ${alarm.notes || ''}`
          : `Scheduled for ${alarm.time}. ${alarm.notes || ''}`,
        severity: alarm.alarmType === 'missing_attendance' ? 'alert' : 'info',
        createdAtIso: nowIso,
        read: false,
        dismissed: false,
        source: 'Smart Alarm Engine',
      });
    }
  }

  // 4. Active commute countdown completion check
  const activeCommute = store.commuteRecords.find((c) => c.status === 'active');
  if (activeCommute && new Date(nowIso).getTime() >= new Date(activeCommute.estimatedArrivalIso).getTime()) {
    alerts.push({
      key: `commute_arrived_${activeCommute.id}`,
      title: 'Home Arrival Trigger Ready',
      message: 'Your estimated commute time has elapsed. Click "I\'m Home" to activate your personal daily schedule.',
      severity: 'info',
    });
  }

  return {
    alerts,
    triggeredAlarms,
    suppressedAlarms,
    protectedSleepWindows,
    newNotifications,
  };
}

