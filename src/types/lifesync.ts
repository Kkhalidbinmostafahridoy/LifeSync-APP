export type ShiftCode = 'MORNING' | 'EVENING' | 'NIGHT';

export interface Shift {
  id: string;
  code: ShiftCode;
  name: string;
  startTime: string; // HH:mm in Asia/Dhaka
  endTime: string; // HH:mm in Asia/Dhaka
  breakMinutes: number;
  expectedNetMinutes: number;
  graceMinutes: number;
  isOvernight: boolean;
  color: string;
}

export interface ShiftAssignment {
  id: string;
  date: string; // YYYY-MM-DD (Asia/Dhaka)
  shiftId: string;
  effectiveDate?: string;
  changedFromShiftId?: string | null;
  changeReason?: string;
  notes?: string;
  updatedAt: string;
}

export type AttendanceStatus =
  | 'present'
  | 'late'
  | 'absent'
  | 'missing_checkin'
  | 'missing_checkout'
  | 'holiday'
  | 'weekend'
  | 'leave';

export interface AttendanceRecord {
  id: string;
  date: string; // YYYY-MM-DD (Asia/Dhaka) - shift start calendar date
  shiftId: string;
  scheduledStartIso: string;
  scheduledEndIso: string;
  checkInIso: string | null;
  checkOutIso: string | null;
  status: AttendanceStatus;
  lateMinutes: number;
  earlyDepartureMinutes: number;
  breakMinutes: number;
  grossMinutes: number;
  netWorkingMinutes: number;
  expectedNetMinutes: number;
  overtimeMinutes: number;
  deficitMinutes: number;
  isFinalized: boolean;
  hasCorrections: boolean;
  dailyConfirmed?: boolean;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface BreakRecord {
  id: string;
  attendanceId: string;
  date: string;
  startIso: string;
  endIso: string | null;
  durationMinutes: number;
  label: string;
}

export type CorrectionApprovalStatus = 'pending' | 'approved' | 'rejected';

export interface AttendanceCorrection {
  id: string;
  attendanceId: string;
  date: string;
  field: 'checkInIso' | 'checkOutIso' | 'status' | 'shiftId' | 'breakMinutes';
  originalValue: string;
  correctedValue: string;
  reason: string;
  approvalStatus: CorrectionApprovalStatus;
  reviewedAt?: string | null;
  correctedAt: string;
}

export type HolidayType = 'public' | 'office' | 'personal' | 'custom';

export interface Holiday {
  id: string;
  date: string; // YYYY-MM-DD
  name: string;
  type: HolidayType;
  reminderEnabled: boolean;
  notes?: string;
}

export type LeaveType = 'personal' | 'sick' | 'unpaid';

export interface LeaveRecord {
  id: string;
  date: string; // YYYY-MM-DD
  leaveType: LeaveType;
  reason: string;
  status: 'approved' | 'pending' | 'cancelled';
  createdAt: string;
}

export interface SpecialWorkDay {
  id: string;
  date: string; // YYYY-MM-DD (holiday/weekend with special office duty)
  shiftId: string;
  reason: string;
  overtimeMultiplier: number;
  createdAt: string;
}

export interface WeekendSettings {
  weekdays: number[]; // 0 = Sun ... 6 = Sat
}

export interface TaskCategory {
  id: string;
  name: string;
  color: string;
  targetDailyMinutes: number;
  kind:
    | 'coding'
    | 'learning'
    | 'ai_mlops'
    | 'gov_prep'
    | 'sleep'
    | 'personal_dev'
    | 'health'
    | 'family'
    | 'rest'
    | 'custom';
}

export type TaskPriority = 'high' | 'medium' | 'low';
export type TaskStatus = 'pending' | 'in_progress' | 'completed' | 'postponed';

export interface PersonalTask {
  id: string;
  title: string;
  categoryId: string;
  date: string; // YYYY-MM-DD
  startTime: string; // HH:mm
  endTime: string; // HH:mm
  durationMinutes: number;
  priority: TaskPriority;
  reminderEnabled: boolean;
  status: TaskStatus;
  actualMinutes: number;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface GoalMilestone {
  id: string;
  title: string;
  categoryId: string;
  timeframe: 'weekly' | 'monthly' | 'custom_30d';
  targetMinutes: number;
  loggedMinutes: number;
  startDate: string;
  endDate: string;
  status: 'active' | 'completed';
  notes?: string;
}

export interface FocusSession {
  id: string;
  taskId: string | null;
  categoryId: string;
  title: string;
  date: string;
  startedAtIso: string;
  endedAtIso: string | null;
  durationMinutes: number;
  status: 'running' | 'completed';
}

export interface RoutineException {
  id: string;
  date: string;
  exceptionType: 'office_overtime' | 'extra_commute' | 'illness' | 'personal_emergency';
  extraMinutes: number;
  notes: string;
  appliedAtIso: string;
}

export type RoutineActivityType =
  | 'sleep'
  | 'recovery'
  | 'prep'
  | 'commute_to'
  | 'office'
  | 'commute_home'
  | 'coding'
  | 'ai_mlops'
  | 'gov_prep'
  | 'exercise'
  | 'meal'
  | 'family'
  | 'personal';

export type RoutinePlacement =
  | 'before_office'
  | 'during_office'
  | 'after_office'
  | 'daytime_sleep'
  | 'overnight_sleep';

export interface RoutineActivity {
  id: string;
  templateId: string;
  title: string;
  activityType: RoutineActivityType;
  categoryId: string | null;
  durationMinutes: number;
  priority: number; // 1 = Core/Protected, 2 = High Goal, 3 = Medium, 4 = Flexible
  placement: RoutinePlacement;
  sortOrder: number;
  isProtected: boolean;
  isEnabled: boolean;
  notes?: string;
}

export interface ShiftRoutineTemplate {
  id: string;
  shiftId: string;
  shiftCode: ShiftCode;
  name: string;
  description: string;
  commuteToOfficeMinutes: number;
  commuteHomeMinutes: number;
  minSleepMinutes: number; // Enforced >= 360 (6 hours)
  preferredSleepMinutes: number;
  postNightRecoveryMinutes: number;
  isActive: boolean;
  updatedAt: string;
  activities: RoutineActivity[];
}

export interface UnscheduledOverflowTask {
  taskId: string;
  title: string;
  date: string;
  durationMinutes: number;
  priority: TaskPriority;
  reason: string;
}

export interface ScheduleReschedulingHistory {
  id: string;
  date: string;
  triggerType:
    | 'office_overtime'
    | 'extra_commute'
    | 'illness'
    | 'personal_emergency'
    | 'shift_change'
    | 'manual_reschedule'
    | 'task_overflow';
  shiftId: string | null;
  summary: string;
  movedTasks: Array<{
    taskId: string;
    title: string;
    fromDate: string;
    toDate: string;
    newStartTime: string;
    newEndTime: string;
  }>;
  overflowTasks: UnscheduledOverflowTask[];
  sleepMinutesAfter: number;
  createdAtIso: string;
}

export interface WeeklyReview {
  id: string;
  weekStartDate: string;
  weekEndDate: string;
  wins: string;
  misses: string;
  nextWeekFocus: string;
  lifeScore: number;
  createdAtIso: string;
}

export interface PcSystemEvent {
  id: string;
  eventType: 'startup' | 'unlock' | 'lock' | 'app_resume';
  timestampIso: string;
  reminderTriggered: boolean;
  details: string;
}

export type ScheduleBlockType =
  | 'office'
  | 'commute'
  | 'prep'
  | 'sleep'
  | 'meal'
  | 'recovery'
  | 'focus'
  | 'personal';

export interface DailyScheduleBlock {
  id: string;
  date: string; // Primary schedule calendar date YYYY-MM-DD
  endDate?: string; // YYYY-MM-DD (next calendar date when overnight)
  spansNextDay?: boolean;
  sourceShiftDate?: string; // Original shift assignment date for overnight carryovers
  shiftId: string | null;
  shiftCode?: ShiftCode | null;
  templateId?: string | null;
  scheduleVersion?: number;
  activityType?: RoutineActivityType;
  title: string;
  categoryId: string | null;
  blockType: ScheduleBlockType;
  startTime: string; // HH:mm
  endTime: string; // HH:mm
  durationMinutes: number;
  priority?: number;
  isProtected?: boolean;
  isLocked: boolean;
  isCompleted: boolean;
  status?: 'scheduled' | 'in_progress' | 'completed' | 'skipped' | 'rescheduled';
  actualMinutes: number;
  rescheduledFrom?: string | null;
  notes?: string;
}

export interface ScheduleVersionSnapshot {
  id: string;
  date: string; // YYYY-MM-DD
  versionNumber: number;
  shiftId: string | null;
  shiftCode: ShiftCode | null;
  templateId: string | null;
  triggerReason: string;
  sleepMinutes: number;
  availableFreeMinutes: number;
  blocks: DailyScheduleBlock[];
  createdAtIso: string;
  isActive: boolean;
}

export type AlarmType =
  | 'task_start'
  | 'task_end'
  | 'office_checkin'
  | 'office_checkout'
  | 'commute'
  | 'study'
  | 'coding'
  | 'sleep'
  | 'wakeup'
  | 'break'
  | 'missing_attendance'
  | 'holiday';

export type AlarmRepeatMode = 'daily' | 'weekdays' | 'once';

export interface SmartAlarm {
  id: string;
  title: string;
  alarmType: AlarmType;
  time: string; // HH:mm
  repeatMode: AlarmRepeatMode;
  weekdays: number[]; // 0-6
  oneTimeDate?: string; // YYYY-MM-DD
  enabled: boolean;
  soundEnabled: boolean;
  snoozedUntilIso?: string | null;
  lastTriggeredDate?: string | null;
  notes?: string;
}

export interface NotificationItem {
  id: string;
  type: AlarmType | 'guardian' | 'system';
  title: string;
  message: string;
  severity: 'info' | 'warning' | 'alert' | 'success';
  createdAtIso: string;
  read: boolean;
  dismissed: boolean;
  source: string;
}

export interface CommuteRecord {
  id: string;
  date: string;
  attendanceId: string;
  departureIso: string;
  durationMinutes: number;
  estimatedArrivalIso: string;
  actualArrivalIso: string | null;
  status: 'active' | 'arrived' | 'cancelled';
}

export interface FinePolicy {
  isConfigured: boolean;
  currency: string;
  latePerMinuteRate: number;
  flatLateAfterMinutes: number;
  flatLateAmount: number;
  missingCheckInPenalty: number;
  missingCheckOutPenalty: number;
  deficitPerHourRate: number;
  absentDayPenalty: number;
}

export interface OvertimePolicy {
  enabled: boolean;
  minThresholdMinutes: number;
  weekendMultiplier: number;
  holidayMultiplier: number;
}

export interface ApplicationSettings {
  userName: string;
  timezone: 'Asia/Dhaka';
  theme: 'light' | 'dark';
  defaultShiftId: string;
  commuteMinutes: number;
  sleepTargetMinutes: number;
  prepMinutes: number;
  nightRecoveryMinutes: number;
  defaultGraceMinutes: number;
  soundAlertsEnabled: boolean;
  browserNotificationsEnabled: boolean;
  autoBackupEnabled: boolean;
  autoScheduleEnabled?: boolean;
  sleepAlarmProtectionEnabled?: boolean;
  finePolicy: FinePolicy;
  overtimePolicy: OvertimePolicy;
  hasSampleData: boolean;
}

export interface ActivityLog {
  id: string;
  timestampIso: string;
  action: string;
  module: string;
  details: string;
  entityId?: string;
}

export interface LifeSyncStore {
  version: number;
  lastUpdatedIso: string;
  lastHeartbeatIso: string;
  shifts: Shift[];
  shiftAssignments: ShiftAssignment[];
  shiftRoutineTemplates: ShiftRoutineTemplate[];
  attendanceRecords: AttendanceRecord[];
  breakRecords: BreakRecord[];
  attendanceCorrections: AttendanceCorrection[];
  holidays: Holiday[];
  leaveRecords: LeaveRecord[];
  specialWorkDays: SpecialWorkDay[];
  weekendSettings: WeekendSettings;
  taskCategories: TaskCategory[];
  tasks: PersonalTask[];
  goals: GoalMilestone[];
  focusSessions: FocusSession[];
  routineExceptions: RoutineException[];
  reschedulingHistory: ScheduleReschedulingHistory[];
  weeklyReviews: WeeklyReview[];
  pcEvents: PcSystemEvent[];
  dailySchedules: DailyScheduleBlock[];
  scheduleVersions: ScheduleVersionSnapshot[];
  alarms: SmartAlarm[];
  notifications: NotificationItem[];
  commuteRecords: CommuteRecord[];
  notificationPreferences: import('./notifications.ts').NotificationPreferences;
  notificationQueue: import('./notifications.ts').NotificationQueueItem[];
  notificationEventLogs: import('./notifications.ts').NotificationEventLog[];
  settings: ApplicationSettings;
  activityLogs: ActivityLog[];
}

export type ModuleId =
  | 'dashboard'
  | 'attendance'
  | 'shifts'
  | 'calendar'
  | 'time'
  | 'planner'
  | 'alarms'
  | 'tasks'
  | 'holidays'
  | 'analytics'
  | 'reports'
  | 'notifications'
  | 'settings';
