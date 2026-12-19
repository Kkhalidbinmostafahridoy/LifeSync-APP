import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import type {
  AttendanceCorrection,
  AttendanceRecord,
  BreakRecord,
  CommuteRecord,
  DailyScheduleBlock,
  FocusSession,
  GoalMilestone,
  Holiday,
  LeaveRecord,
  LifeSyncStore,
  NotificationItem,
  PcSystemEvent,
  PersonalTask,
  RoutineActivity,
  RoutineException,
  ScheduleReschedulingHistory,
  ScheduleVersionSnapshot,
  Shift,
  ShiftAssignment,
  ShiftRoutineTemplate,
  SmartAlarm,
  SpecialWorkDay,
  TaskCategory,
  WeeklyReview,
} from '../types/lifesync.ts';
import { createBaseStore, createDefaultRoutineTemplates, createDemoSeededStore } from '../services/seedData.ts';
import type {
  DepartmentRecord,
  EmployeeRecord,
  GeneratedReportRecord,
  MonthlyShiftAssignment,
  ShiftChangeAuditEntry,
  TemporaryShiftChange,
} from '../services/shiftGovernance.ts';
import { getDhakaDateStr } from '../utils/dhakaTime.ts';

export class RelationalStore {
  public db: DatabaseSync;
  public dbPath: string;
  public backupDir: string;

  constructor(dataDir = path.resolve(process.cwd(), '.lifesync-data')) {
    if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
    this.backupDir = path.join(dataDir, 'backups');
    if (!fs.existsSync(this.backupDir)) fs.mkdirSync(this.backupDir, { recursive: true });

    this.dbPath = path.join(dataDir, 'lifesync.db');
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.initSchema();
    this.migrateLegacyJsonIfNeeded(path.join(dataDir, 'lifesync.json'));
  }

  private initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS shifts (
        id TEXT PRIMARY KEY,
        code TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        break_minutes INTEGER NOT NULL,
        expected_net_minutes INTEGER NOT NULL,
        grace_minutes INTEGER NOT NULL,
        is_overnight INTEGER NOT NULL DEFAULT 0,
        color TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS shift_assignments (
        id TEXT PRIMARY KEY,
        date TEXT UNIQUE NOT NULL,
        shift_id TEXT NOT NULL REFERENCES shifts(id) ON UPDATE CASCADE,
        effective_date TEXT,
        changed_from_shift_id TEXT,
        change_reason TEXT,
        notes TEXT,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_shift_assign_date ON shift_assignments(date);

      CREATE TABLE IF NOT EXISTS attendance_records (
        id TEXT PRIMARY KEY,
        date TEXT UNIQUE NOT NULL,
        shift_id TEXT NOT NULL REFERENCES shifts(id) ON UPDATE CASCADE,
        scheduled_start_iso TEXT NOT NULL,
        scheduled_end_iso TEXT NOT NULL,
        check_in_iso TEXT,
        check_out_iso TEXT,
        status TEXT NOT NULL,
        late_minutes INTEGER NOT NULL DEFAULT 0,
        early_departure_minutes INTEGER NOT NULL DEFAULT 0,
        break_minutes INTEGER NOT NULL DEFAULT 0,
        gross_minutes INTEGER NOT NULL DEFAULT 0,
        net_working_minutes INTEGER NOT NULL DEFAULT 0,
        expected_net_minutes INTEGER NOT NULL DEFAULT 480,
        overtime_minutes INTEGER NOT NULL DEFAULT 0,
        deficit_minutes INTEGER NOT NULL DEFAULT 0,
        is_finalized INTEGER NOT NULL DEFAULT 0,
        has_corrections INTEGER NOT NULL DEFAULT 0,
        daily_confirmed INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_att_date ON attendance_records(date);

      CREATE TABLE IF NOT EXISTS break_records (
        id TEXT PRIMARY KEY,
        attendance_id TEXT NOT NULL REFERENCES attendance_records(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        start_iso TEXT NOT NULL,
        end_iso TEXT,
        duration_minutes INTEGER NOT NULL DEFAULT 0,
        label TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_break_att ON break_records(attendance_id);

      CREATE TABLE IF NOT EXISTS attendance_corrections (
        id TEXT PRIMARY KEY,
        attendance_id TEXT NOT NULL REFERENCES attendance_records(id) ON DELETE CASCADE,
        date TEXT NOT NULL,
        field TEXT NOT NULL,
        original_value TEXT NOT NULL,
        corrected_value TEXT NOT NULL,
        reason TEXT NOT NULL,
        approval_status TEXT NOT NULL DEFAULT 'approved',
        reviewed_at TEXT,
        corrected_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_corr_date ON attendance_corrections(date);

      CREATE TABLE IF NOT EXISTS holidays (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        name TEXT NOT NULL,
        type TEXT NOT NULL,
        reminder_enabled INTEGER NOT NULL DEFAULT 1,
        notes TEXT DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS leave_records (
        id TEXT PRIMARY KEY,
        date TEXT UNIQUE NOT NULL,
        leave_type TEXT NOT NULL,
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'approved',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS special_work_days (
        id TEXT PRIMARY KEY,
        date TEXT UNIQUE NOT NULL,
        shift_id TEXT NOT NULL REFERENCES shifts(id) ON UPDATE CASCADE,
        reason TEXT NOT NULL,
        overtime_multiplier REAL NOT NULL DEFAULT 1.5,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS task_categories (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        color TEXT NOT NULL,
        target_daily_minutes INTEGER NOT NULL,
        kind TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        category_id TEXT NOT NULL REFERENCES task_categories(id) ON UPDATE CASCADE,
        date TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        duration_minutes INTEGER NOT NULL,
        priority TEXT NOT NULL,
        reminder_enabled INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL,
        actual_minutes INTEGER NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_date ON tasks(date);

      CREATE TABLE IF NOT EXISTS goals (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        category_id TEXT NOT NULL REFERENCES task_categories(id) ON UPDATE CASCADE,
        timeframe TEXT NOT NULL,
        target_minutes INTEGER NOT NULL,
        logged_minutes INTEGER NOT NULL DEFAULT 0,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active',
        notes TEXT DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS focus_sessions (
        id TEXT PRIMARY KEY,
        task_id TEXT,
        category_id TEXT NOT NULL,
        title TEXT NOT NULL,
        date TEXT NOT NULL,
        started_at_iso TEXT NOT NULL,
        ended_at_iso TEXT,
        duration_minutes INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'running'
      );

      CREATE TABLE IF NOT EXISTS routine_exceptions (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        exception_type TEXT NOT NULL,
        extra_minutes INTEGER NOT NULL DEFAULT 0,
        notes TEXT DEFAULT '',
        applied_at_iso TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS schedule_exceptions (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        exception_type TEXT NOT NULL,
        extra_minutes INTEGER NOT NULL DEFAULT 0,
        notes TEXT DEFAULT '',
        applied_at_iso TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sched_exc_date ON schedule_exceptions(date);

      CREATE TABLE IF NOT EXISTS shift_routine_templates (
        id TEXT PRIMARY KEY,
        shift_id TEXT NOT NULL REFERENCES shifts(id) ON UPDATE CASCADE,
        shift_code TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        commute_to_office_minutes INTEGER NOT NULL DEFAULT 60,
        commute_home_minutes INTEGER NOT NULL DEFAULT 60,
        min_sleep_minutes INTEGER NOT NULL DEFAULT 360,
        preferred_sleep_minutes INTEGER NOT NULL DEFAULT 375,
        post_night_recovery_minutes INTEGER NOT NULL DEFAULT 45,
        is_active INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS routine_activities (
        id TEXT PRIMARY KEY,
        template_id TEXT NOT NULL REFERENCES shift_routine_templates(id) ON DELETE CASCADE,
        title TEXT NOT NULL,
        activity_type TEXT NOT NULL,
        category_id TEXT,
        duration_minutes INTEGER NOT NULL,
        priority INTEGER NOT NULL DEFAULT 2,
        placement TEXT NOT NULL DEFAULT 'before_office',
        sort_order INTEGER NOT NULL DEFAULT 1,
        is_protected INTEGER NOT NULL DEFAULT 0,
        is_enabled INTEGER NOT NULL DEFAULT 1,
        notes TEXT DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_routine_act_tpl ON routine_activities(template_id);

      CREATE TABLE IF NOT EXISTS schedule_rescheduling_history (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        trigger_type TEXT NOT NULL,
        shift_id TEXT,
        summary TEXT NOT NULL,
        moved_tasks_json TEXT NOT NULL DEFAULT '[]',
        overflow_tasks_json TEXT NOT NULL DEFAULT '[]',
        sleep_minutes_after INTEGER NOT NULL DEFAULT 360,
        created_at_iso TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_resched_hist_date ON schedule_rescheduling_history(date);

      CREATE TABLE IF NOT EXISTS weekly_reviews (
        id TEXT PRIMARY KEY,
        week_start_date TEXT NOT NULL,
        week_end_date TEXT NOT NULL,
        wins TEXT NOT NULL,
        misses TEXT NOT NULL,
        next_week_focus TEXT NOT NULL,
        life_score INTEGER NOT NULL DEFAULT 0,
        created_at_iso TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS pc_events (
        id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        timestamp_iso TEXT NOT NULL,
        reminder_triggered INTEGER NOT NULL DEFAULT 0,
        details TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS daily_schedules (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        shift_id TEXT,
        title TEXT NOT NULL,
        category_id TEXT,
        block_type TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        duration_minutes INTEGER NOT NULL,
        is_locked INTEGER NOT NULL DEFAULT 0,
        is_completed INTEGER NOT NULL DEFAULT 0,
        actual_minutes INTEGER NOT NULL DEFAULT 0,
        notes TEXT DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_sched_date ON daily_schedules(date);

      CREATE TABLE IF NOT EXISTS generated_daily_schedules (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        end_date TEXT,
        spans_next_day INTEGER NOT NULL DEFAULT 0,
        source_shift_date TEXT,
        shift_id TEXT,
        shift_code TEXT,
        template_id TEXT,
        schedule_version INTEGER NOT NULL DEFAULT 1,
        activity_type TEXT,
        title TEXT NOT NULL,
        category_id TEXT,
        block_type TEXT NOT NULL,
        start_time TEXT NOT NULL,
        end_time TEXT NOT NULL,
        duration_minutes INTEGER NOT NULL,
        priority INTEGER NOT NULL DEFAULT 2,
        is_protected INTEGER NOT NULL DEFAULT 0,
        is_locked INTEGER NOT NULL DEFAULT 0,
        is_completed INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'scheduled',
        actual_minutes INTEGER NOT NULL DEFAULT 0,
        rescheduled_from TEXT,
        notes TEXT DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_gen_sched_date ON generated_daily_schedules(date);

      CREATE TABLE IF NOT EXISTS schedule_versions (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        version_number INTEGER NOT NULL,
        shift_id TEXT,
        shift_code TEXT,
        template_id TEXT,
        trigger_reason TEXT NOT NULL,
        sleep_minutes INTEGER NOT NULL DEFAULT 360,
        available_free_minutes INTEGER NOT NULL DEFAULT 0,
        blocks_json TEXT NOT NULL DEFAULT '[]',
        created_at_iso TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 1
      );
      CREATE INDEX IF NOT EXISTS idx_sched_ver_date ON schedule_versions(date, version_number);

      CREATE TABLE IF NOT EXISTS alarms (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        alarm_type TEXT NOT NULL,
        time TEXT NOT NULL,
        repeat_mode TEXT NOT NULL,
        weekdays_json TEXT NOT NULL,
        one_time_date TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        sound_enabled INTEGER NOT NULL DEFAULT 1,
        snoozed_until_iso TEXT,
        last_triggered_date TEXT,
        notes TEXT DEFAULT ''
      );

      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        title TEXT NOT NULL,
        message TEXT NOT NULL,
        severity TEXT NOT NULL,
        created_at_iso TEXT NOT NULL,
        read INTEGER NOT NULL DEFAULT 0,
        dismissed INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS commute_records (
        id TEXT PRIMARY KEY,
        date TEXT NOT NULL,
        attendance_id TEXT NOT NULL REFERENCES attendance_records(id) ON DELETE CASCADE,
        departure_iso TEXT NOT NULL,
        duration_minutes INTEGER NOT NULL,
        estimated_arrival_iso TEXT NOT NULL,
        actual_arrival_iso TEXT,
        status TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS application_settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS activity_logs (
        id TEXT PRIMARY KEY,
        timestamp_iso TEXT NOT NULL,
        action TEXT NOT NULL,
        module TEXT NOT NULL,
        details TEXT NOT NULL,
        entity_id TEXT
      );

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active'
      );
      CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
      CREATE UNIQUE INDEX IF NOT EXISTS ux_users_email_nocase ON users(LOWER(email));

      CREATE TABLE IF NOT EXISTS user_sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);

      CREATE TABLE IF NOT EXISTS time_management_sessions (
        id TEXT PRIMARY KEY,
        mode TEXT NOT NULL,
        status TEXT NOT NULL,
        attendance_id TEXT,
        next_shift_name TEXT,
        next_shift_start_iso TEXT,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        duration_minutes INTEGER NOT NULL DEFAULT 0,
        trigger_reason TEXT NOT NULL DEFAULT 'auto',
        notes TEXT NOT NULL DEFAULT ''
      );
      CREATE UNIQUE INDEX IF NOT EXISTS ux_tm_single_active
        ON time_management_sessions(status) WHERE status = 'active';
      CREATE INDEX IF NOT EXISTS idx_tm_started_at
        ON time_management_sessions(started_at DESC);

      CREATE TABLE IF NOT EXISTS departments (
        id TEXT PRIMARY KEY,
        code TEXT UNIQUE NOT NULL,
        name TEXT UNIQUE NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS employees_profile (
        id TEXT PRIMARY KEY,
        employee_code TEXT UNIQUE NOT NULL,
        full_name TEXT NOT NULL,
        email TEXT UNIQUE NOT NULL,
        department_id TEXT NOT NULL REFERENCES departments(id),
        designation TEXT NOT NULL DEFAULT 'Employee',
        default_shift_id TEXT NOT NULL DEFAULT 'shift_evening',
        status TEXT NOT NULL DEFAULT 'active',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS monthly_shift_assignments (
        id TEXT PRIMARY KEY,
        employee_id TEXT NOT NULL,
        month_key TEXT NOT NULL,
        shift_id TEXT NOT NULL,
        assigned_by TEXT NOT NULL,
        assigned_at TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        notes TEXT NOT NULL DEFAULT '',
        UNIQUE(employee_id, month_key)
      );
      CREATE INDEX IF NOT EXISTS idx_monthly_shift_emp_month
        ON monthly_shift_assignments(employee_id, month_key DESC);

      CREATE TABLE IF NOT EXISTS temporary_shift_changes (
        id TEXT PRIMARY KEY,
        employee_id TEXT NOT NULL,
        original_shift_id TEXT NOT NULL,
        temporary_shift_id TEXT NOT NULL,
        start_date TEXT NOT NULL,
        end_date TEXT NOT NULL,
        reason TEXT NOT NULL,
        approved_by TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled','completed')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (end_date >= start_date)
      );
      CREATE INDEX IF NOT EXISTS idx_temp_shift_emp_dates
        ON temporary_shift_changes(employee_id, status, start_date, end_date);

      CREATE TABLE IF NOT EXISTS shift_change_audit_logs (
        id TEXT PRIMARY KEY,
        change_type TEXT NOT NULL,
        employee_id TEXT NOT NULL,
        month_key TEXT,
        start_date TEXT,
        end_date TEXT,
        original_shift_id TEXT,
        new_shift_id TEXT,
        actor TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_shift_audit_created
        ON shift_change_audit_logs(created_at DESC);

      CREATE TABLE IF NOT EXISTS generated_reports (
        id TEXT PRIMARY KEY,
        report_type TEXT NOT NULL,
        period_key TEXT NOT NULL,
        format TEXT NOT NULL CHECK (format IN ('pdf','xlsx')),
        file_name TEXT NOT NULL,
        file_path TEXT NOT NULL,
        file_size_bytes INTEGER NOT NULL DEFAULT 0,
        record_count INTEGER NOT NULL DEFAULT 0,
        generated_by TEXT NOT NULL DEFAULT 'auto',
        generated_at TEXT NOT NULL,
        summary_json TEXT NOT NULL DEFAULT '{}'
      );
      CREATE INDEX IF NOT EXISTS idx_generated_reports_type_date
        ON generated_reports(report_type, period_key, generated_at DESC);
    `);

    const cols = this.db.prepare('PRAGMA table_info(generated_daily_schedules)').all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'schedule_version')) {
      this.db.exec('ALTER TABLE generated_daily_schedules ADD COLUMN schedule_version INTEGER NOT NULL DEFAULT 1');
    }

    const userCols = this.db.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
    if (!userCols.some((c) => c.name === 'status')) {
      this.db.exec(`ALTER TABLE users ADD COLUMN status TEXT NOT NULL DEFAULT 'active'`);
    }

    // Seed default departments & primary employee if empty
    const nowIso = new Date().toISOString();
    const deptCnt = this.db.prepare('SELECT COUNT(*) AS cnt FROM departments').get() as { cnt: number };
    if (deptCnt.cnt === 0) {
      const insDept = this.db.prepare(
        `INSERT OR IGNORE INTO departments (id, code, name, description, created_at) VALUES (?, ?, ?, ?, ?)`,
      );
      insDept.run('dept_eng', 'ENG', 'Software Engineering', 'Product development and systems engineering', nowIso);
      insDept.run('dept_ops', 'OPS', 'Operations & Support', '24/7 shift-based operations', nowIso);
      insDept.run('dept_hr', 'HR', 'Human Resources', 'People ops and attendance administration', nowIso);
    }

    const empCnt = this.db.prepare('SELECT COUNT(*) AS cnt FROM employees_profile').get() as { cnt: number };
    if (empCnt.cnt === 0) {
      this.db
        .prepare(
          `INSERT OR IGNORE INTO employees_profile
             (id, employee_code, full_name, email, department_id, designation, default_shift_id, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
        )
        .run(
          'emp_primary',
          'EMP-001',
          'Khalid Bin Mostafa Hridoy',
          'hridoymn183@gmail.com',
          'dept_eng',
          'Software Engineer',
          'shift_night',
          nowIso,
          nowIso,
        );
    }
  }

  public createUser(params: {
    id: string;
    name: string;
    email: string;
    passwordHash: string;
    createdAt: string;
    status?: string;
  }) {
    const normalizedEmail = params.email.trim().toLowerCase();
    const status = params.status || 'active';
    this.db
      .prepare(
        `INSERT INTO users (id, name, email, password_hash, created_at, status) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(params.id, params.name.trim(), normalizedEmail, params.passwordHash, params.createdAt, status);
  }

  public findUserByEmail(
    email: string,
  ): { id: string; name: string; email: string; password_hash: string; created_at: string; status: string } | undefined {
    const normalized = email.trim().toLowerCase();
    return this.db
      .prepare(
        `SELECT id, name, email, password_hash, created_at, COALESCE(status, 'active') AS status
           FROM users
          WHERE LOWER(email) = LOWER(?)`,
      )
      .get(normalized) as
      | { id: string; name: string; email: string; password_hash: string; created_at: string; status: string }
      | undefined;
  }

  public countUsers(): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS cnt FROM users`).get() as { cnt: number };
    return row.cnt;
  }

  public createSession(params: { tokenHash: string; userId: string; createdAt: string; expiresAt: string }) {
    this.db
      .prepare(`DELETE FROM user_sessions WHERE expires_at <= ?`)
      .run(params.createdAt);
    this.db
      .prepare(`INSERT INTO user_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`)
      .run(params.tokenHash, params.userId, params.createdAt, params.expiresAt);
  }

  public getSessionUser(
    tokenHash: string,
    nowIso: string,
  ): { id: string; name: string; email: string; createdAt: string; status: string } | undefined {
    const row = this.db
      .prepare(
        `SELECT u.id, u.name, u.email, u.created_at, COALESCE(u.status, 'active') AS status
         FROM user_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ? AND COALESCE(u.status, 'active') = 'active'`,
      )
      .get(tokenHash, nowIso) as
      | { id: string; name: string; email: string; created_at: string; status: string }
      | undefined;
    if (!row) return undefined;
    return { id: row.id, name: row.name, email: row.email, createdAt: row.created_at, status: row.status };
  }

  public deleteSession(tokenHash: string) {
    this.db.prepare(`DELETE FROM user_sessions WHERE token_hash = ?`).run(tokenHash);
  }

  public getActiveTimeManagementSession(): {
    id: string;
    mode: string;
    status: string;
    attendanceId: string | null;
    nextShiftName: string | null;
    nextShiftStartIso: string | null;
    startedAt: string;
    endedAt: string | null;
    durationMinutes: number;
    triggerReason: string;
    notes: string;
  } | null {
    const row = this.db
      .prepare(
        `SELECT id, mode, status, attendance_id, next_shift_name, next_shift_start_iso,
                started_at, ended_at, duration_minutes, trigger_reason, notes
           FROM time_management_sessions
          WHERE status = 'active'
          ORDER BY started_at DESC
          LIMIT 1`,
      )
      .get() as
      | {
          id: string;
          mode: string;
          status: string;
          attendance_id: string | null;
          next_shift_name: string | null;
          next_shift_start_iso: string | null;
          started_at: string;
          ended_at: string | null;
          duration_minutes: number;
          trigger_reason: string;
          notes: string;
        }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      mode: row.mode,
      status: row.status,
      attendanceId: row.attendance_id,
      nextShiftName: row.next_shift_name,
      nextShiftStartIso: row.next_shift_start_iso,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      durationMinutes: row.duration_minutes,
      triggerReason: row.trigger_reason,
      notes: row.notes,
    };
  }

  public pauseActiveTimeManagement(nowIso: string, note = 'Paused automatically on office check-in') {
    const active = this.getActiveTimeManagementSession();
    if (!active) return null;
    const durationMinutes = Math.max(
      0,
      Math.round((new Date(nowIso).getTime() - new Date(active.startedAt).getTime()) / 60000),
    );
    const mergedNotes = active.notes ? `${active.notes} | ${note}` : note;
    this.db
      .prepare(
        `UPDATE time_management_sessions
            SET status = 'paused', ended_at = ?, duration_minutes = ?, notes = ?
          WHERE id = ?`,
      )
      .run(nowIso, durationMinutes, mergedNotes, active.id);
    return { ...active, status: 'paused', endedAt: nowIso, durationMinutes, notes: mergedNotes };
  }

  public startTimeManagementSession(params: {
    id: string;
    mode: 'pre_shift' | 'post_shift' | 'off_day';
    attendanceId?: string | null;
    nextShiftName?: string | null;
    nextShiftStartIso?: string | null;
    startedAt: string;
    triggerReason: string;
    notes?: string;
  }) {
    const active = this.getActiveTimeManagementSession();
    if (active) {
      const dur = Math.max(
        0,
        Math.round((new Date(params.startedAt).getTime() - new Date(active.startedAt).getTime()) / 60000),
      );
      this.db
        .prepare(
          `UPDATE time_management_sessions
              SET status = 'completed', ended_at = ?, duration_minutes = ?
            WHERE id = ?`,
        )
        .run(params.startedAt, dur, active.id);
    }
    this.db
      .prepare(
        `INSERT INTO time_management_sessions
           (id, mode, status, attendance_id, next_shift_name, next_shift_start_iso,
            started_at, ended_at, duration_minutes, trigger_reason, notes)
         VALUES (?, ?, 'active', ?, ?, ?, ?, NULL, 0, ?, ?)`,
      )
      .run(
        params.id,
        params.mode,
        params.attendanceId ?? null,
        params.nextShiftName ?? null,
        params.nextShiftStartIso ?? null,
        params.startedAt,
        params.triggerReason,
        params.notes ?? '',
      );
    return this.getActiveTimeManagementSession();
  }

  public listTimeManagementSessions(limit = 30) {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT id, mode, status, attendance_id, next_shift_name, next_shift_start_iso,
                started_at, ended_at, duration_minutes, trigger_reason, notes
           FROM time_management_sessions
          ORDER BY started_at DESC
          LIMIT ?`,
      )
      .all(safeLimit) as Array<{
      id: string;
      mode: string;
      status: string;
      attendance_id: string | null;
      next_shift_name: string | null;
      next_shift_start_iso: string | null;
      started_at: string;
      ended_at: string | null;
      duration_minutes: number;
      trigger_reason: string;
      notes: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      mode: row.mode,
      status: row.status,
      attendanceId: row.attendance_id,
      nextShiftName: row.next_shift_name,
      nextShiftStartIso: row.next_shift_start_iso,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      durationMinutes: row.duration_minutes,
      triggerReason: row.trigger_reason,
      notes: row.notes,
    }));
  }

  public listDepartments(): DepartmentRecord[] {
    const rows = this.db
      .prepare(`SELECT id, code, name, description, created_at FROM departments ORDER BY name ASC`)
      .all() as Array<{ id: string; code: string; name: string; description: string; created_at: string }>;
    return rows.map((r) => ({ id: r.id, code: r.code, name: r.name, description: r.description, createdAt: r.created_at }));
  }

  public listEmployees(): EmployeeRecord[] {
    const rows = this.db
      .prepare(
        `SELECT id, employee_code, full_name, email, department_id, designation, default_shift_id, status, created_at, updated_at
           FROM employees_profile ORDER BY employee_code ASC`,
      )
      .all() as Array<{
      id: string;
      employee_code: string;
      full_name: string;
      email: string;
      department_id: string;
      designation: string;
      default_shift_id: string;
      status: string;
      created_at: string;
      updated_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      employeeCode: r.employee_code,
      fullName: r.full_name,
      email: r.email,
      departmentId: r.department_id,
      designation: r.designation,
      defaultShiftId: r.default_shift_id,
      status: r.status,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  public listMonthlyShiftAssignments(employeeId?: string): MonthlyShiftAssignment[] {
    const rows = employeeId
      ? (this.db
          .prepare(
            `SELECT id, employee_id, month_key, shift_id, assigned_by, assigned_at, updated_by, updated_at, notes
               FROM monthly_shift_assignments WHERE employee_id = ? ORDER BY month_key DESC`,
          )
          .all(employeeId) as Array<Record<string, string>>)
      : (this.db
          .prepare(
            `SELECT id, employee_id, month_key, shift_id, assigned_by, assigned_at, updated_by, updated_at, notes
               FROM monthly_shift_assignments ORDER BY month_key DESC, employee_id ASC`,
          )
          .all() as Array<Record<string, string>>);
    return rows.map((r) => ({
      id: r.id,
      employeeId: r.employee_id,
      monthKey: r.month_key,
      shiftId: r.shift_id,
      assignedBy: r.assigned_by,
      assignedAt: r.assigned_at,
      updatedBy: r.updated_by,
      updatedAt: r.updated_at,
      notes: r.notes,
    }));
  }

  public upsertMonthlyShiftAssignment(params: {
    id: string;
    employeeId: string;
    monthKey: string;
    shiftId: string;
    actor: string;
    notes: string;
    nowIso: string;
  }): { record: MonthlyShiftAssignment; isUpdate: boolean; previousShiftId: string | null } {
    const existing = this.db
      .prepare(
        `SELECT id, shift_id, assigned_by, assigned_at FROM monthly_shift_assignments
          WHERE employee_id = ? AND month_key = ?`,
      )
      .get(params.employeeId, params.monthKey) as
      | { id: string; shift_id: string; assigned_by: string; assigned_at: string }
      | undefined;

    if (existing) {
      this.db
        .prepare(
          `UPDATE monthly_shift_assignments
              SET shift_id = ?, updated_by = ?, updated_at = ?, notes = ?
            WHERE id = ?`,
        )
        .run(params.shiftId, params.actor, params.nowIso, params.notes, existing.id);
      return {
        record: {
          id: existing.id,
          employeeId: params.employeeId,
          monthKey: params.monthKey,
          shiftId: params.shiftId,
          assignedBy: existing.assigned_by,
          assignedAt: existing.assigned_at,
          updatedBy: params.actor,
          updatedAt: params.nowIso,
          notes: params.notes,
        },
        isUpdate: true,
        previousShiftId: existing.shift_id,
      };
    }

    this.db
      .prepare(
        `INSERT INTO monthly_shift_assignments
           (id, employee_id, month_key, shift_id, assigned_by, assigned_at, updated_by, updated_at, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        params.id,
        params.employeeId,
        params.monthKey,
        params.shiftId,
        params.actor,
        params.nowIso,
        params.actor,
        params.nowIso,
        params.notes,
      );
    return {
      record: {
        id: params.id,
        employeeId: params.employeeId,
        monthKey: params.monthKey,
        shiftId: params.shiftId,
        assignedBy: params.actor,
        assignedAt: params.nowIso,
        updatedBy: params.actor,
        updatedAt: params.nowIso,
        notes: params.notes,
      },
      isUpdate: false,
      previousShiftId: null,
    };
  }

  public listTemporaryShiftChanges(employeeId?: string): TemporaryShiftChange[] {
    const rows = employeeId
      ? (this.db
          .prepare(
            `SELECT id, employee_id, original_shift_id, temporary_shift_id, start_date, end_date,
                    reason, approved_by, status, created_at, updated_at
               FROM temporary_shift_changes WHERE employee_id = ? ORDER BY start_date DESC, created_at DESC`,
          )
          .all(employeeId) as Array<Record<string, string>>)
      : (this.db
          .prepare(
            `SELECT id, employee_id, original_shift_id, temporary_shift_id, start_date, end_date,
                    reason, approved_by, status, created_at, updated_at
               FROM temporary_shift_changes ORDER BY start_date DESC, created_at DESC`,
          )
          .all() as Array<Record<string, string>>);
    return rows.map((r) => ({
      id: r.id,
      employeeId: r.employee_id,
      originalShiftId: r.original_shift_id,
      temporaryShiftId: r.temporary_shift_id,
      startDate: r.start_date,
      endDate: r.end_date,
      reason: r.reason,
      approvedBy: r.approved_by,
      status: r.status as TemporaryShiftChange['status'],
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  public createTemporaryShiftChange(tc: TemporaryShiftChange): TemporaryShiftChange {
    this.db
      .prepare(
        `INSERT INTO temporary_shift_changes
           (id, employee_id, original_shift_id, temporary_shift_id, start_date, end_date,
            reason, approved_by, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        tc.id,
        tc.employeeId,
        tc.originalShiftId,
        tc.temporaryShiftId,
        tc.startDate,
        tc.endDate,
        tc.reason,
        tc.approvedBy,
        tc.status,
        tc.createdAt,
        tc.updatedAt,
      );
    return tc;
  }

  public cancelTemporaryShiftChange(id: string, nowIso: string): TemporaryShiftChange | null {
    const existing = this.listTemporaryShiftChanges().find((t) => t.id === id);
    if (!existing) return null;
    this.db
      .prepare(`UPDATE temporary_shift_changes SET status = 'cancelled', updated_at = ? WHERE id = ?`)
      .run(nowIso, id);
    return { ...existing, status: 'cancelled', updatedAt: nowIso };
  }

  public appendShiftAuditLog(entry: ShiftChangeAuditEntry) {
    this.db
      .prepare(
        `INSERT INTO shift_change_audit_logs
           (id, change_type, employee_id, month_key, start_date, end_date,
            original_shift_id, new_shift_id, actor, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        entry.changeType,
        entry.employeeId,
        entry.monthKey,
        entry.startDate,
        entry.endDate,
        entry.originalShiftId,
        entry.newShiftId,
        entry.actor,
        entry.reason,
        entry.createdAt,
      );
  }

  public listShiftAuditLogs(limit = 50): ShiftChangeAuditEntry[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT id, change_type, employee_id, month_key, start_date, end_date,
                original_shift_id, new_shift_id, actor, reason, created_at
           FROM shift_change_audit_logs ORDER BY created_at DESC LIMIT ?`,
      )
      .all(safeLimit) as Array<Record<string, string | null>>;
    return rows.map((r) => ({
      id: r.id ?? '',
      changeType: (r.change_type ?? 'MONTHLY_ASSIGNED') as ShiftChangeAuditEntry['changeType'],
      employeeId: r.employee_id ?? 'emp_primary',
      monthKey: r.month_key,
      startDate: r.start_date,
      endDate: r.end_date,
      originalShiftId: r.original_shift_id,
      newShiftId: r.new_shift_id,
      actor: r.actor ?? 'Admin',
      reason: r.reason ?? '',
      createdAt: r.created_at ?? '',
    }));
  }

  public saveGeneratedReportRecord(rec: GeneratedReportRecord) {
    this.db
      .prepare(
        `INSERT INTO generated_reports
           (id, report_type, period_key, format, file_name, file_path, file_size_bytes,
            record_count, generated_by, generated_at, summary_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        rec.id,
        rec.reportType,
        rec.periodKey,
        rec.format,
        rec.fileName,
        rec.filePath,
        rec.fileSizeBytes,
        rec.recordCount,
        rec.generatedBy,
        rec.generatedAt,
        rec.summaryJson,
      );
    return rec;
  }

  public listGeneratedReports(limit = 60): GeneratedReportRecord[] {
    const safeLimit = Math.max(1, Math.min(300, Math.floor(limit)));
    const rows = this.db
      .prepare(
        `SELECT id, report_type, period_key, format, file_name, file_path, file_size_bytes,
                record_count, generated_by, generated_at, summary_json
           FROM generated_reports ORDER BY generated_at DESC LIMIT ?`,
      )
      .all(safeLimit) as Array<Record<string, string | number>>;
    return rows.map((r) => ({
      id: String(r.id),
      reportType: String(r.report_type) as GeneratedReportRecord['reportType'],
      periodKey: String(r.period_key),
      format: String(r.format) as 'pdf' | 'xlsx',
      fileName: String(r.file_name),
      filePath: String(r.file_path),
      fileSizeBytes: Number(r.file_size_bytes),
      recordCount: Number(r.record_count),
      generatedBy: String(r.generated_by),
      generatedAt: String(r.generated_at),
      summaryJson: String(r.summary_json),
    }));
  }

  public getGeneratedReportById(id: string): GeneratedReportRecord | null {
    const r = this.db
      .prepare(
        `SELECT id, report_type, period_key, format, file_name, file_path, file_size_bytes,
                record_count, generated_by, generated_at, summary_json
           FROM generated_reports WHERE id = ?`,
      )
      .get(id) as Record<string, string | number> | undefined;
    if (!r) return null;
    return {
      id: String(r.id),
      reportType: String(r.report_type) as GeneratedReportRecord['reportType'],
      periodKey: String(r.period_key),
      format: String(r.format) as 'pdf' | 'xlsx',
      fileName: String(r.file_name),
      filePath: String(r.file_path),
      fileSizeBytes: Number(r.file_size_bytes),
      recordCount: Number(r.record_count),
      generatedBy: String(r.generated_by),
      generatedAt: String(r.generated_at),
      summaryJson: String(r.summary_json),
    };
  }

  public createSafeSqliteBackup(reason = 'manual'): {
    fileName: string;
    filePath: string;
    sizeBytes: number;
    createdAt: string;
    reason: string;
  } {
    const todayKey = getDhakaDateStr();
    const safeReason = reason.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'backup';
    const fileName =
      safeReason === 'daily_auto'
        ? `lifesync_auto_${todayKey}.db`
        : `lifesync_${safeReason}_${todayKey}_${Date.now()}.db`;
    const filePath = path.join(this.backupDir, fileName);
    if (safeReason === 'daily_auto' && fs.existsSync(filePath)) {
      return {
        fileName,
        filePath,
        sizeBytes: fs.statSync(filePath).size,
        createdAt: fs.statSync(filePath).mtime.toISOString(),
        reason: safeReason,
      };
    }
    this.db.exec(`VACUUM INTO '${filePath.replace(/'/g, "''")}'`);
    // Keep up to 30 daily auto backups
    const autos = fs
      .readdirSync(this.backupDir)
      .filter((f) => f.startsWith('lifesync_auto_') && f.endsWith('.db'))
      .sort();
    if (autos.length > 30) {
      for (const old of autos.slice(0, autos.length - 30)) {
        try {
          fs.unlinkSync(path.join(this.backupDir, old));
        } catch {
          // ignore
        }
      }
    }
    return {
      fileName,
      filePath,
      sizeBytes: fs.statSync(filePath).size,
      createdAt: new Date().toISOString(),
      reason: safeReason,
    };
  }

  public listSqliteBackups() {
    if (!fs.existsSync(this.backupDir)) return [];
    return fs
      .readdirSync(this.backupDir)
      .filter((f) => f.endsWith('.db'))
      .map((name) => {
        const full = path.join(this.backupDir, name);
        const st = fs.statSync(full);
        return {
          fileName: name,
          sizeBytes: st.size,
          createdAt: st.mtime.toISOString(),
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private migrateLegacyJsonIfNeeded(legacyJsonPath: string) {
    const countRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM shifts').get() as { cnt: number };
    if (countRow.cnt > 0) {
      // Preserve existing DB data while backfilling new normalized routine/schedule tables if empty
      const tplCount = this.db.prepare('SELECT COUNT(*) AS cnt FROM shift_routine_templates').get() as { cnt: number };
      if (tplCount.cnt === 0) {
        const defaults = createDefaultRoutineTemplates();
        const insTpl = this.db.prepare(
          `INSERT INTO shift_routine_templates (id, shift_id, shift_code, name, description, commute_to_office_minutes, commute_home_minutes, min_sleep_minutes, preferred_sleep_minutes, post_night_recovery_minutes, is_active, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        const insAct = this.db.prepare(
          `INSERT INTO routine_activities (id, template_id, title, activity_type, category_id, duration_minutes, priority, placement, sort_order, is_protected, is_enabled, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const tpl of defaults) {
          insTpl.run(
            tpl.id,
            tpl.shiftId,
            tpl.shiftCode,
            tpl.name,
            tpl.description,
            tpl.commuteToOfficeMinutes,
            tpl.commuteHomeMinutes,
            tpl.minSleepMinutes,
            tpl.preferredSleepMinutes,
            tpl.postNightRecoveryMinutes,
            tpl.isActive ? 1 : 0,
            tpl.updatedAt,
          );
          for (const act of tpl.activities) {
            insAct.run(
              act.id,
              tpl.id,
              act.title,
              act.activityType,
              act.categoryId,
              act.durationMinutes,
              act.priority,
              act.placement,
              act.sortOrder,
              act.isProtected ? 1 : 0,
              act.isEnabled ? 1 : 0,
              act.notes ?? '',
            );
          }
        }
      }
      const genCount = this.db.prepare('SELECT COUNT(*) AS cnt FROM generated_daily_schedules').get() as { cnt: number };
      if (genCount.cnt === 0) {
        this.db.exec(`
          INSERT OR IGNORE INTO generated_daily_schedules (id, date, end_date, spans_next_day, shift_id, title, category_id, block_type, start_time, end_time, duration_minutes, is_locked, is_completed, status, actual_minutes, notes)
          SELECT id, date, date, 0, shift_id, title, category_id, block_type, start_time, end_time, duration_minutes, is_locked, is_completed, CASE WHEN is_completed = 1 THEN 'completed' ELSE 'scheduled' END, actual_minutes, notes FROM daily_schedules
        `);
      }
      const excCount = this.db.prepare('SELECT COUNT(*) AS cnt FROM schedule_exceptions').get() as { cnt: number };
      if (excCount.cnt === 0) {
        this.db.exec(`
          INSERT OR IGNORE INTO schedule_exceptions (id, date, exception_type, extra_minutes, notes, applied_at_iso)
          SELECT id, date, exception_type, extra_minutes, notes, applied_at_iso FROM routine_exceptions
        `);
      }
      return;
    }

    if (fs.existsSync(legacyJsonPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(legacyJsonPath, 'utf-8')) as Partial<LifeSyncStore>;
        const base = createBaseStore();
        const merged: LifeSyncStore = {
          ...base,
          ...parsed,
          shiftRoutineTemplates: parsed.shiftRoutineTemplates ?? base.shiftRoutineTemplates,
          reschedulingHistory: parsed.reschedulingHistory ?? [],
          leaveRecords: parsed.leaveRecords ?? [],
          specialWorkDays: parsed.specialWorkDays ?? [],
          goals: parsed.goals ?? [],
          focusSessions: parsed.focusSessions ?? [],
          routineExceptions: parsed.routineExceptions ?? [],
          weeklyReviews: parsed.weeklyReviews ?? [],
          pcEvents: parsed.pcEvents ?? [],
          settings: {
            ...base.settings,
            ...(parsed.settings ?? {}),
            overtimePolicy: parsed.settings?.overtimePolicy ?? base.settings.overtimePolicy,
          },
        };
        this.writeStore(merged, false);
        fs.renameSync(legacyJsonPath, `${legacyJsonPath}.migrated.bak`);
        return;
      } catch (err) {
        console.warn('Legacy JSON migration skipped due to parse error:', err);
      }
    }

    this.writeStore(createDemoSeededStore(), false);
  }

  public runInTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public readStore(): LifeSyncStore {
    const base = createBaseStore();
    const getSetting = <T>(key: string, fallback: T): T => {
      const row = this.db
        .prepare('SELECT value_json FROM application_settings WHERE key = ?')
        .get(key) as { value_json: string } | undefined;
      return row ? (JSON.parse(row.value_json) as T) : fallback;
    };

    const shifts = (this.db.prepare('SELECT * FROM shifts').all() as Array<Record<string, unknown>>).map(
      (r): Shift => ({
        id: String(r.id),
        code: r.code as Shift['code'],
        name: String(r.name),
        startTime: String(r.start_time),
        endTime: String(r.end_time),
        breakMinutes: Number(r.break_minutes),
        expectedNetMinutes: Number(r.expected_net_minutes),
        graceMinutes: Number(r.grace_minutes),
        isOvernight: Boolean(r.is_overnight),
        color: String(r.color),
      }),
    );

    const shiftAssignments = (
      this.db.prepare('SELECT * FROM shift_assignments ORDER BY date ASC').all() as Array<
        Record<string, unknown>
      >
    ).map(
      (r): ShiftAssignment => ({
        id: String(r.id),
        date: String(r.date),
        shiftId: String(r.shift_id),
        effectiveDate: r.effective_date ? String(r.effective_date) : undefined,
        changedFromShiftId: r.changed_from_shift_id ? String(r.changed_from_shift_id) : null,
        changeReason: r.change_reason ? String(r.change_reason) : undefined,
        notes: r.notes ? String(r.notes) : undefined,
        updatedAt: String(r.updated_at),
      }),
    );

    const attendanceRecords = (
      this.db.prepare('SELECT * FROM attendance_records ORDER BY date DESC').all() as Array<
        Record<string, unknown>
      >
    ).map(
      (r): AttendanceRecord => ({
        id: String(r.id),
        date: String(r.date),
        shiftId: String(r.shift_id),
        scheduledStartIso: String(r.scheduled_start_iso),
        scheduledEndIso: String(r.scheduled_end_iso),
        checkInIso: r.check_in_iso ? String(r.check_in_iso) : null,
        checkOutIso: r.check_out_iso ? String(r.check_out_iso) : null,
        status: r.status as AttendanceRecord['status'],
        lateMinutes: Number(r.late_minutes),
        earlyDepartureMinutes: Number(r.early_departure_minutes),
        breakMinutes: Number(r.break_minutes),
        grossMinutes: Number(r.gross_minutes),
        netWorkingMinutes: Number(r.net_working_minutes),
        expectedNetMinutes: Number(r.expected_net_minutes),
        overtimeMinutes: Number(r.overtime_minutes),
        deficitMinutes: Number(r.deficit_minutes),
        isFinalized: Boolean(r.is_finalized),
        hasCorrections: Boolean(r.has_corrections),
        dailyConfirmed: Boolean(r.daily_confirmed),
        notes: String(r.notes ?? ''),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      }),
    );

    const breakRecords = (
      this.db.prepare('SELECT * FROM break_records ORDER BY start_iso DESC').all() as Array<
        Record<string, unknown>
      >
    ).map(
      (r): BreakRecord => ({
        id: String(r.id),
        attendanceId: String(r.attendance_id),
        date: String(r.date),
        startIso: String(r.start_iso),
        endIso: r.end_iso ? String(r.end_iso) : null,
        durationMinutes: Number(r.duration_minutes),
        label: String(r.label),
      }),
    );

    const attendanceCorrections = (
      this.db
        .prepare('SELECT * FROM attendance_corrections ORDER BY corrected_at DESC')
        .all() as Array<Record<string, unknown>>
    ).map(
      (r): AttendanceCorrection => ({
        id: String(r.id),
        attendanceId: String(r.attendance_id),
        date: String(r.date),
        field: r.field as AttendanceCorrection['field'],
        originalValue: String(r.original_value),
        correctedValue: String(r.corrected_value),
        reason: String(r.reason),
        approvalStatus: (r.approval_status as AttendanceCorrection['approvalStatus']) ?? 'approved',
        reviewedAt: r.reviewed_at ? String(r.reviewed_at) : null,
        correctedAt: String(r.corrected_at),
      }),
    );

    const holidays = (
      this.db.prepare('SELECT * FROM holidays ORDER BY date ASC').all() as Array<
        Record<string, unknown>
      >
    ).map(
      (r): Holiday => ({
        id: String(r.id),
        date: String(r.date),
        name: String(r.name),
        type: r.type as Holiday['type'],
        reminderEnabled: Boolean(r.reminder_enabled),
        notes: String(r.notes ?? ''),
      }),
    );

    const leaveRecords = (
      this.db.prepare('SELECT * FROM leave_records ORDER BY date DESC').all() as Array<
        Record<string, unknown>
      >
    ).map(
      (r): LeaveRecord => ({
        id: String(r.id),
        date: String(r.date),
        leaveType: r.leave_type as LeaveRecord['leaveType'],
        reason: String(r.reason),
        status: r.status as LeaveRecord['status'],
        createdAt: String(r.created_at),
      }),
    );

    const specialWorkDays = (
      this.db.prepare('SELECT * FROM special_work_days ORDER BY date DESC').all() as Array<
        Record<string, unknown>
      >
    ).map(
      (r): SpecialWorkDay => ({
        id: String(r.id),
        date: String(r.date),
        shiftId: String(r.shift_id),
        reason: String(r.reason),
        overtimeMultiplier: Number(r.overtime_multiplier),
        createdAt: String(r.created_at),
      }),
    );

    const taskCategories = (
      this.db.prepare('SELECT * FROM task_categories').all() as Array<Record<string, unknown>>
    ).map(
      (r): TaskCategory => ({
        id: String(r.id),
        name: String(r.name),
        color: String(r.color),
        targetDailyMinutes: Number(r.target_daily_minutes),
        kind: r.kind as TaskCategory['kind'],
      }),
    );

    const tasks = (
      this.db.prepare('SELECT * FROM tasks ORDER BY date DESC, start_time ASC').all() as Array<
        Record<string, unknown>
      >
    ).map(
      (r): PersonalTask => ({
        id: String(r.id),
        title: String(r.title),
        categoryId: String(r.category_id),
        date: String(r.date),
        startTime: String(r.start_time),
        endTime: String(r.end_time),
        durationMinutes: Number(r.duration_minutes),
        priority: r.priority as PersonalTask['priority'],
        reminderEnabled: Boolean(r.reminder_enabled),
        status: r.status as PersonalTask['status'],
        actualMinutes: Number(r.actual_minutes),
        notes: String(r.notes ?? ''),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      }),
    );

    const goals = (
      this.db.prepare('SELECT * FROM goals ORDER BY end_date ASC').all() as Array<
        Record<string, unknown>
      >
    ).map(
      (r): GoalMilestone => ({
        id: String(r.id),
        title: String(r.title),
        categoryId: String(r.category_id),
        timeframe: r.timeframe as GoalMilestone['timeframe'],
        targetMinutes: Number(r.target_minutes),
        loggedMinutes: Number(r.logged_minutes),
        startDate: String(r.start_date),
        endDate: String(r.end_date),
        status: r.status as GoalMilestone['status'],
        notes: String(r.notes ?? ''),
      }),
    );

    const focusSessions = (
      this.db.prepare('SELECT * FROM focus_sessions ORDER BY started_at_iso DESC').all() as Array<
        Record<string, unknown>
      >
    ).map(
      (r): FocusSession => ({
        id: String(r.id),
        taskId: r.task_id ? String(r.task_id) : null,
        categoryId: String(r.category_id),
        title: String(r.title),
        date: String(r.date),
        startedAtIso: String(r.started_at_iso),
        endedAtIso: r.ended_at_iso ? String(r.ended_at_iso) : null,
        durationMinutes: Number(r.duration_minutes),
        status: r.status as FocusSession['status'],
      }),
    );

    const excRows = this.db
      .prepare('SELECT * FROM schedule_exceptions ORDER BY applied_at_iso DESC')
      .all() as Array<Record<string, unknown>>;
    const legacyExcRows =
      excRows.length > 0
        ? excRows
        : (this.db
            .prepare('SELECT * FROM routine_exceptions ORDER BY applied_at_iso DESC')
            .all() as Array<Record<string, unknown>>);

    const routineExceptions = legacyExcRows.map(
      (r): RoutineException => ({
        id: String(r.id),
        date: String(r.date),
        exceptionType: r.exception_type as RoutineException['exceptionType'],
        extraMinutes: Number(r.extra_minutes),
        notes: String(r.notes ?? ''),
        appliedAtIso: String(r.applied_at_iso),
      }),
    );

    const tplRows = this.db
      .prepare('SELECT * FROM shift_routine_templates ORDER BY shift_code ASC')
      .all() as Array<Record<string, unknown>>;
    const actRows = this.db
      .prepare('SELECT * FROM routine_activities ORDER BY sort_order ASC')
      .all() as Array<Record<string, unknown>>;
    const shiftRoutineTemplates: ShiftRoutineTemplate[] =
      tplRows.length > 0
        ? tplRows.map((t) => ({
            id: String(t.id),
            shiftId: String(t.shift_id),
            shiftCode: t.shift_code as Shift['code'],
            name: String(t.name),
            description: String(t.description ?? ''),
            commuteToOfficeMinutes: Number(t.commute_to_office_minutes),
            commuteHomeMinutes: Number(t.commute_home_minutes),
            minSleepMinutes: Math.max(360, Number(t.min_sleep_minutes)),
            preferredSleepMinutes: Math.max(360, Number(t.preferred_sleep_minutes)),
            postNightRecoveryMinutes: Number(t.post_night_recovery_minutes),
            isActive: Boolean(t.is_active),
            updatedAt: String(t.updated_at),
            activities: actRows
              .filter((a) => String(a.template_id) === String(t.id))
              .map(
                (a): RoutineActivity => ({
                  id: String(a.id),
                  templateId: String(a.template_id),
                  title: String(a.title),
                  activityType: a.activity_type as RoutineActivity['activityType'],
                  categoryId: a.category_id ? String(a.category_id) : null,
                  durationMinutes: Number(a.duration_minutes),
                  priority: Number(a.priority),
                  placement: a.placement as RoutineActivity['placement'],
                  sortOrder: Number(a.sort_order),
                  isProtected: Boolean(a.is_protected),
                  isEnabled: Boolean(a.is_enabled),
                  notes: String(a.notes ?? ''),
                }),
              ),
          }))
        : createDefaultRoutineTemplates();

    const reschedulingHistory = (
      this.db
        .prepare('SELECT * FROM schedule_rescheduling_history ORDER BY created_at_iso DESC LIMIT 100')
        .all() as Array<Record<string, unknown>>
    ).map(
      (r): ScheduleReschedulingHistory => ({
        id: String(r.id),
        date: String(r.date),
        triggerType: r.trigger_type as ScheduleReschedulingHistory['triggerType'],
        shiftId: r.shift_id ? String(r.shift_id) : null,
        summary: String(r.summary),
        movedTasks: JSON.parse(String(r.moved_tasks_json || '[]')),
        overflowTasks: JSON.parse(String(r.overflow_tasks_json || '[]')),
        sleepMinutesAfter: Number(r.sleep_minutes_after || 360),
        createdAtIso: String(r.created_at_iso),
      }),
    );

    const weeklyReviews = (
      this.db.prepare('SELECT * FROM weekly_reviews ORDER BY created_at_iso DESC').all() as Array<
        Record<string, unknown>
      >
    ).map(
      (r): WeeklyReview => ({
        id: String(r.id),
        weekStartDate: String(r.week_start_date),
        weekEndDate: String(r.week_end_date),
        wins: String(r.wins),
        misses: String(r.misses),
        nextWeekFocus: String(r.next_week_focus),
        lifeScore: Number(r.life_score),
        createdAtIso: String(r.created_at_iso),
      }),
    );

    const pcEvents = (
      this.db.prepare('SELECT * FROM pc_events ORDER BY timestamp_iso DESC LIMIT 100').all() as Array<
        Record<string, unknown>
      >
    ).map(
      (r): PcSystemEvent => ({
        id: String(r.id),
        eventType: r.event_type as PcSystemEvent['eventType'],
        timestampIso: String(r.timestamp_iso),
        reminderTriggered: Boolean(r.reminder_triggered),
        details: String(r.details),
      }),
    );

    const genRows = this.db
      .prepare('SELECT * FROM generated_daily_schedules ORDER BY date DESC, start_time ASC')
      .all() as Array<Record<string, unknown>>;
    const schedSourceRows =
      genRows.length > 0
        ? genRows
        : (this.db
            .prepare('SELECT * FROM daily_schedules ORDER BY date DESC, start_time ASC')
            .all() as Array<Record<string, unknown>>);

    const dailySchedules = schedSourceRows.map(
      (r): DailyScheduleBlock => ({
        id: String(r.id),
        date: String(r.date),
        endDate: r.end_date ? String(r.end_date) : String(r.date),
        spansNextDay: Boolean(r.spans_next_day),
        sourceShiftDate: r.source_shift_date ? String(r.source_shift_date) : undefined,
        shiftId: r.shift_id ? String(r.shift_id) : null,
        shiftCode: (r.shift_code as Shift['code']) ?? null,
        templateId: r.template_id ? String(r.template_id) : null,
        scheduleVersion: r.schedule_version !== undefined ? Number(r.schedule_version) : 1,
        activityType: r.activity_type as DailyScheduleBlock['activityType'],
        title: String(r.title),
        categoryId: r.category_id ? String(r.category_id) : null,
        blockType: r.block_type as DailyScheduleBlock['blockType'],
        startTime: String(r.start_time),
        endTime: String(r.end_time),
        durationMinutes: Number(r.duration_minutes),
        priority: r.priority !== undefined ? Number(r.priority) : 2,
        isProtected: Boolean(r.is_protected),
        isLocked: Boolean(r.is_locked),
        isCompleted: Boolean(r.is_completed),
        status: (r.status as DailyScheduleBlock['status']) ?? (Boolean(r.is_completed) ? 'completed' : 'scheduled'),
        actualMinutes: Number(r.actual_minutes),
        rescheduledFrom: r.rescheduled_from ? String(r.rescheduled_from) : null,
        notes: String(r.notes ?? ''),
      }),
    );

    const scheduleVersions = (
      this.db
        .prepare('SELECT * FROM schedule_versions ORDER BY date DESC, version_number DESC LIMIT 120')
        .all() as Array<Record<string, unknown>>
    ).map(
      (r): ScheduleVersionSnapshot => ({
        id: String(r.id),
        date: String(r.date),
        versionNumber: Number(r.version_number),
        shiftId: r.shift_id ? String(r.shift_id) : null,
        shiftCode: (r.shift_code as Shift['code']) ?? null,
        templateId: r.template_id ? String(r.template_id) : null,
        triggerReason: String(r.trigger_reason),
        sleepMinutes: Number(r.sleep_minutes),
        availableFreeMinutes: Number(r.available_free_minutes),
        blocks: JSON.parse(String(r.blocks_json || '[]')) as DailyScheduleBlock[],
        createdAtIso: String(r.created_at_iso),
        isActive: Boolean(r.is_active),
      }),
    );

    const alarms = (
      this.db.prepare('SELECT * FROM alarms ORDER BY time ASC').all() as Array<Record<string, unknown>>
    ).map(
      (r): SmartAlarm => ({
        id: String(r.id),
        title: String(r.title),
        alarmType: r.alarm_type as SmartAlarm['alarmType'],
        time: String(r.time),
        repeatMode: r.repeat_mode as SmartAlarm['repeatMode'],
        weekdays: JSON.parse(String(r.weekdays_json)) as number[],
        oneTimeDate: r.one_time_date ? String(r.one_time_date) : undefined,
        enabled: Boolean(r.enabled),
        soundEnabled: Boolean(r.sound_enabled),
        snoozedUntilIso: r.snoozed_until_iso ? String(r.snoozed_until_iso) : null,
        lastTriggeredDate: r.last_triggered_date ? String(r.last_triggered_date) : null,
        notes: String(r.notes ?? ''),
      }),
    );

    const notifications = (
      this.db
        .prepare('SELECT * FROM notifications ORDER BY created_at_iso DESC LIMIT 150')
        .all() as Array<Record<string, unknown>>
    ).map(
      (r): NotificationItem => ({
        id: String(r.id),
        type: r.type as NotificationItem['type'],
        title: String(r.title),
        message: String(r.message),
        severity: r.severity as NotificationItem['severity'],
        createdAtIso: String(r.created_at_iso),
        read: Boolean(r.read),
        dismissed: Boolean(r.dismissed),
        source: String(r.source),
      }),
    );

    const commuteRecords = (
      this.db.prepare('SELECT * FROM commute_records ORDER BY departure_iso DESC').all() as Array<
        Record<string, unknown>
      >
    ).map(
      (r): CommuteRecord => ({
        id: String(r.id),
        date: String(r.date),
        attendanceId: String(r.attendance_id),
        departureIso: String(r.departure_iso),
        durationMinutes: Number(r.duration_minutes),
        estimatedArrivalIso: String(r.estimated_arrival_iso),
        actualArrivalIso: r.actual_arrival_iso ? String(r.actual_arrival_iso) : null,
        status: r.status as CommuteRecord['status'],
      }),
    );

    const activityLogs = (
      this.db
        .prepare('SELECT * FROM activity_logs ORDER BY timestamp_iso DESC LIMIT 300')
        .all() as Array<Record<string, unknown>>
    ).map((r) => ({
      id: String(r.id),
      timestampIso: String(r.timestamp_iso),
      action: String(r.action),
      module: String(r.module),
      details: String(r.details),
      entityId: r.entity_id ? String(r.entity_id) : undefined,
    }));

    return {
      version: 3,
      lastUpdatedIso: getSetting('lastUpdatedIso', base.lastUpdatedIso),
      lastHeartbeatIso: getSetting('lastHeartbeatIso', base.lastHeartbeatIso),
      shifts: shifts.length ? shifts : base.shifts,
      shiftAssignments,
      shiftRoutineTemplates,
      attendanceRecords,
      breakRecords,
      attendanceCorrections,
      holidays,
      leaveRecords,
      specialWorkDays,
      weekendSettings: getSetting('weekendSettings', base.weekendSettings),
      taskCategories: taskCategories.length ? taskCategories : base.taskCategories,
      tasks,
      goals,
      focusSessions,
      routineExceptions,
      reschedulingHistory,
      weeklyReviews,
      pcEvents,
      dailySchedules,
      scheduleVersions,
      alarms,
      notifications,
      notificationPreferences: getSetting('notificationPreferences', base.notificationPreferences),
      notificationQueue: getSetting('notificationQueue', base.notificationQueue),
      notificationEventLogs: getSetting('notificationEventLogs', base.notificationEventLogs),
      commuteRecords,
      settings: getSetting('settings', base.settings),
      activityLogs,
    };
  }

  public writeStore(store: LifeSyncStore, createAutoBackup = true) {
    const nowIso = new Date().toISOString();
    store.lastUpdatedIso = nowIso;
    store.lastHeartbeatIso = nowIso;

    this.runInTransaction(() => {
      const clearTables = [
        'commute_records',
        'break_records',
        'attendance_corrections',
        'special_work_days',
        'shift_assignments',
        'attendance_records',
        'holidays',
        'leave_records',
        'tasks',
        'goals',
        'focus_sessions',
        'routine_exceptions',
        'schedule_exceptions',
        'schedule_rescheduling_history',
        'weekly_reviews',
        'pc_events',
        'daily_schedules',
        'generated_daily_schedules',
        'schedule_versions',
        'routine_activities',
        'shift_routine_templates',
        'alarms',
        'notifications',
        'activity_logs',
        'task_categories',
        'shifts',
      ];
      for (const tbl of clearTables) {
        this.db.exec(`DELETE FROM ${tbl}`);
      }

      const insShift = this.db.prepare(
        `INSERT INTO shifts (id, code, name, start_time, end_time, break_minutes, expected_net_minutes, grace_minutes, is_overnight, color) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const s of store.shifts) {
        insShift.run(
          s.id,
          s.code,
          s.name,
          s.startTime,
          s.endTime,
          s.breakMinutes,
          s.expectedNetMinutes,
          s.graceMinutes,
          s.isOvernight ? 1 : 0,
          s.color,
        );
      }

      const insAssign = this.db.prepare(
        `INSERT OR REPLACE INTO shift_assignments (id, date, shift_id, effective_date, changed_from_shift_id, change_reason, notes, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const a of store.shiftAssignments) {
        insAssign.run(
          a.id,
          a.date,
          a.shiftId,
          a.effectiveDate ?? a.date,
          a.changedFromShiftId ?? null,
          a.changeReason ?? '',
          a.notes ?? '',
          a.updatedAt,
        );
      }

      const insAtt = this.db.prepare(
        `INSERT OR REPLACE INTO attendance_records (id, date, shift_id, scheduled_start_iso, scheduled_end_iso, check_in_iso, check_out_iso, status, late_minutes, early_departure_minutes, break_minutes, gross_minutes, net_working_minutes, expected_net_minutes, overtime_minutes, deficit_minutes, is_finalized, has_corrections, daily_confirmed, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const r of store.attendanceRecords) {
        insAtt.run(
          r.id,
          r.date,
          r.shiftId,
          r.scheduledStartIso,
          r.scheduledEndIso,
          r.checkInIso,
          r.checkOutIso,
          r.status,
          r.lateMinutes,
          r.earlyDepartureMinutes,
          r.breakMinutes,
          r.grossMinutes,
          r.netWorkingMinutes,
          r.expectedNetMinutes,
          r.overtimeMinutes,
          r.deficitMinutes,
          r.isFinalized ? 1 : 0,
          r.hasCorrections ? 1 : 0,
          r.dailyConfirmed ? 1 : 0,
          r.notes ?? '',
          r.createdAt,
          r.updatedAt,
        );
      }

      const attIds = new Set(store.attendanceRecords.map((r) => r.id));

      const insBreak = this.db.prepare(
        `INSERT INTO break_records (id, attendance_id, date, start_iso, end_iso, duration_minutes, label) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const b of store.breakRecords) {
        if (attIds.has(b.attendanceId)) {
          insBreak.run(b.id, b.attendanceId, b.date, b.startIso, b.endIso, b.durationMinutes, b.label);
        }
      }

      const insCorr = this.db.prepare(
        `INSERT INTO attendance_corrections (id, attendance_id, date, field, original_value, corrected_value, reason, approval_status, reviewed_at, corrected_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const c of store.attendanceCorrections) {
        if (attIds.has(c.attendanceId)) {
          insCorr.run(
            c.id,
            c.attendanceId,
            c.date,
            c.field,
            c.originalValue,
            c.correctedValue,
            c.reason,
            c.approvalStatus ?? 'approved',
            c.reviewedAt ?? null,
            c.correctedAt,
          );
        }
      }

      const insHol = this.db.prepare(
        `INSERT INTO holidays (id, date, name, type, reminder_enabled, notes) VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const h of store.holidays) {
        insHol.run(h.id, h.date, h.name, h.type, h.reminderEnabled ? 1 : 0, h.notes ?? '');
      }

      const insLeave = this.db.prepare(
        `INSERT OR REPLACE INTO leave_records (id, date, leave_type, reason, status, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const l of store.leaveRecords ?? []) {
        insLeave.run(l.id, l.date, l.leaveType, l.reason, l.status, l.createdAt);
      }

      const insSpec = this.db.prepare(
        `INSERT OR REPLACE INTO special_work_days (id, date, shift_id, reason, overtime_multiplier, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const sw of store.specialWorkDays ?? []) {
        insSpec.run(sw.id, sw.date, sw.shiftId, sw.reason, sw.overtimeMultiplier, sw.createdAt);
      }

      const insCat = this.db.prepare(
        `INSERT INTO task_categories (id, name, color, target_daily_minutes, kind) VALUES (?, ?, ?, ?, ?)`,
      );
      for (const c of store.taskCategories) {
        insCat.run(c.id, c.name, c.color, c.targetDailyMinutes, c.kind);
      }

      const insTask = this.db.prepare(
        `INSERT INTO tasks (id, title, category_id, date, start_time, end_time, duration_minutes, priority, reminder_enabled, status, actual_minutes, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const t of store.tasks) {
        insTask.run(
          t.id,
          t.title,
          t.categoryId,
          t.date,
          t.startTime,
          t.endTime,
          t.durationMinutes,
          t.priority,
          t.reminderEnabled ? 1 : 0,
          t.status,
          t.actualMinutes,
          t.notes ?? '',
          t.createdAt,
          t.updatedAt,
        );
      }

      const insGoal = this.db.prepare(
        `INSERT INTO goals (id, title, category_id, timeframe, target_minutes, logged_minutes, start_date, end_date, status, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const g of store.goals ?? []) {
        insGoal.run(
          g.id,
          g.title,
          g.categoryId,
          g.timeframe,
          g.targetMinutes,
          g.loggedMinutes,
          g.startDate,
          g.endDate,
          g.status,
          g.notes ?? '',
        );
      }

      const insFocus = this.db.prepare(
        `INSERT INTO focus_sessions (id, task_id, category_id, title, date, started_at_iso, ended_at_iso, duration_minutes, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const f of store.focusSessions ?? []) {
        insFocus.run(
          f.id,
          f.taskId,
          f.categoryId,
          f.title,
          f.date,
          f.startedAtIso,
          f.endedAtIso,
          f.durationMinutes,
          f.status,
        );
      }

      const insTpl = this.db.prepare(
        `INSERT INTO shift_routine_templates (id, shift_id, shift_code, name, description, commute_to_office_minutes, commute_home_minutes, min_sleep_minutes, preferred_sleep_minutes, post_night_recovery_minutes, is_active, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insAct = this.db.prepare(
        `INSERT INTO routine_activities (id, template_id, title, activity_type, category_id, duration_minutes, priority, placement, sort_order, is_protected, is_enabled, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const tpl of store.shiftRoutineTemplates ?? createDefaultRoutineTemplates()) {
        insTpl.run(
          tpl.id,
          tpl.shiftId,
          tpl.shiftCode,
          tpl.name,
          tpl.description ?? '',
          tpl.commuteToOfficeMinutes ?? 60,
          tpl.commuteHomeMinutes ?? 60,
          Math.max(360, tpl.minSleepMinutes ?? 360),
          Math.max(360, tpl.preferredSleepMinutes ?? 360),
          tpl.postNightRecoveryMinutes ?? 45,
          tpl.isActive ? 1 : 0,
          tpl.updatedAt || nowIso,
        );
        for (const act of tpl.activities ?? []) {
          insAct.run(
            act.id,
            tpl.id,
            act.title,
            act.activityType,
            act.categoryId ?? null,
            act.durationMinutes,
            act.priority ?? 2,
            act.placement ?? 'before_office',
            act.sortOrder ?? 1,
            act.isProtected ? 1 : 0,
            act.isEnabled ? 1 : 0,
            act.notes ?? '',
          );
        }
      }

      const insExc = this.db.prepare(
        `INSERT INTO routine_exceptions (id, date, exception_type, extra_minutes, notes, applied_at_iso) VALUES (?, ?, ?, ?, ?, ?)`,
      );
      const insSchedExc = this.db.prepare(
        `INSERT INTO schedule_exceptions (id, date, exception_type, extra_minutes, notes, applied_at_iso) VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const ex of store.routineExceptions ?? []) {
        insExc.run(ex.id, ex.date, ex.exceptionType, ex.extraMinutes, ex.notes, ex.appliedAtIso);
        insSchedExc.run(ex.id, ex.date, ex.exceptionType, ex.extraMinutes, ex.notes, ex.appliedAtIso);
      }

      const insHist = this.db.prepare(
        `INSERT INTO schedule_rescheduling_history (id, date, trigger_type, shift_id, summary, moved_tasks_json, overflow_tasks_json, sleep_minutes_after, created_at_iso) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const rh of (store.reschedulingHistory ?? []).slice(0, 100)) {
        insHist.run(
          rh.id,
          rh.date,
          rh.triggerType,
          rh.shiftId ?? null,
          rh.summary,
          JSON.stringify(rh.movedTasks ?? []),
          JSON.stringify(rh.overflowTasks ?? []),
          rh.sleepMinutesAfter ?? 360,
          rh.createdAtIso,
        );
      }

      const insRev = this.db.prepare(
        `INSERT INTO weekly_reviews (id, week_start_date, week_end_date, wins, misses, next_week_focus, life_score, created_at_iso) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const rv of store.weeklyReviews ?? []) {
        insRev.run(
          rv.id,
          rv.weekStartDate,
          rv.weekEndDate,
          rv.wins,
          rv.misses,
          rv.nextWeekFocus,
          rv.lifeScore,
          rv.createdAtIso,
        );
      }

      const insPc = this.db.prepare(
        `INSERT INTO pc_events (id, event_type, timestamp_iso, reminder_triggered, details) VALUES (?, ?, ?, ?, ?)`,
      );
      for (const ev of (store.pcEvents ?? []).slice(0, 100)) {
        insPc.run(ev.id, ev.eventType, ev.timestampIso, ev.reminderTriggered ? 1 : 0, ev.details);
      }

      const insSched = this.db.prepare(
        `INSERT INTO daily_schedules (id, date, shift_id, title, category_id, block_type, start_time, end_time, duration_minutes, is_locked, is_completed, actual_minutes, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const insGenSched = this.db.prepare(
        `INSERT INTO generated_daily_schedules (id, date, end_date, spans_next_day, source_shift_date, shift_id, shift_code, template_id, schedule_version, activity_type, title, category_id, block_type, start_time, end_time, duration_minutes, priority, is_protected, is_locked, is_completed, status, actual_minutes, rescheduled_from, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const b of store.dailySchedules) {
        insSched.run(
          b.id,
          b.date,
          b.shiftId,
          b.title,
          b.categoryId,
          b.blockType,
          b.startTime,
          b.endTime,
          b.durationMinutes,
          b.isLocked ? 1 : 0,
          b.isCompleted ? 1 : 0,
          b.actualMinutes,
          b.notes ?? '',
        );
        insGenSched.run(
          b.id,
          b.date,
          b.endDate ?? b.date,
          b.spansNextDay ? 1 : 0,
          b.sourceShiftDate ?? null,
          b.shiftId,
          b.shiftCode ?? null,
          b.templateId ?? null,
          b.scheduleVersion ?? 1,
          b.activityType ?? null,
          b.title,
          b.categoryId,
          b.blockType,
          b.startTime,
          b.endTime,
          b.durationMinutes,
          b.priority ?? 2,
          b.isProtected ? 1 : 0,
          b.isLocked ? 1 : 0,
          b.isCompleted ? 1 : 0,
          b.status ?? (b.isCompleted ? 'completed' : 'scheduled'),
          b.actualMinutes,
          b.rescheduledFrom ?? null,
          b.notes ?? '',
        );
      }

      const insVer = this.db.prepare(
        `INSERT INTO schedule_versions (id, date, version_number, shift_id, shift_code, template_id, trigger_reason, sleep_minutes, available_free_minutes, blocks_json, created_at_iso, is_active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const sv of (store.scheduleVersions ?? []).slice(0, 120)) {
        insVer.run(
          sv.id,
          sv.date,
          sv.versionNumber,
          sv.shiftId ?? null,
          sv.shiftCode ?? null,
          sv.templateId ?? null,
          sv.triggerReason,
          sv.sleepMinutes ?? 360,
          sv.availableFreeMinutes ?? 0,
          JSON.stringify(sv.blocks ?? []),
          sv.createdAtIso,
          sv.isActive ? 1 : 0,
        );
      }

      const insAlm = this.db.prepare(
        `INSERT INTO alarms (id, title, alarm_type, time, repeat_mode, weekdays_json, one_time_date, enabled, sound_enabled, snoozed_until_iso, last_triggered_date, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const a of store.alarms) {
        insAlm.run(
          a.id,
          a.title,
          a.alarmType,
          a.time,
          a.repeatMode,
          JSON.stringify(a.weekdays),
          a.oneTimeDate ?? null,
          a.enabled ? 1 : 0,
          a.soundEnabled ? 1 : 0,
          a.snoozedUntilIso ?? null,
          a.lastTriggeredDate ?? null,
          a.notes ?? '',
        );
      }

      const insNotif = this.db.prepare(
        `INSERT INTO notifications (id, type, title, message, severity, created_at_iso, read, dismissed, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const n of store.notifications.slice(0, 150)) {
        insNotif.run(
          n.id,
          n.type,
          n.title,
          n.message,
          n.severity,
          n.createdAtIso,
          n.read ? 1 : 0,
          n.dismissed ? 1 : 0,
          n.source,
        );
      }

      const insCom = this.db.prepare(
        `INSERT INTO commute_records (id, date, attendance_id, departure_iso, duration_minutes, estimated_arrival_iso, actual_arrival_iso, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const cm of store.commuteRecords) {
        if (attIds.has(cm.attendanceId)) {
          insCom.run(
            cm.id,
            cm.date,
            cm.attendanceId,
            cm.departureIso,
            cm.durationMinutes,
            cm.estimatedArrivalIso,
            cm.actualArrivalIso,
            cm.status,
          );
        }
      }

      const insLog = this.db.prepare(
        `INSERT INTO activity_logs (id, timestamp_iso, action, module, details, entity_id) VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const l of store.activityLogs.slice(0, 300)) {
        insLog.run(l.id, l.timestampIso, l.action, l.module, l.details, l.entityId ?? null);
      }

      const upsertSetting = this.db.prepare(
        `INSERT OR REPLACE INTO application_settings (key, value_json) VALUES (?, ?)`,
      );
      upsertSetting.run('settings', JSON.stringify(store.settings));
      upsertSetting.run('weekendSettings', JSON.stringify(store.weekendSettings));
      upsertSetting.run('notificationPreferences', JSON.stringify(store.notificationPreferences));
      upsertSetting.run('notificationQueue', JSON.stringify(store.notificationQueue));
      upsertSetting.run('notificationEventLogs', JSON.stringify(store.notificationEventLogs));
      upsertSetting.run('lastUpdatedIso', JSON.stringify(store.lastUpdatedIso));
      upsertSetting.run('lastHeartbeatIso', JSON.stringify(store.lastHeartbeatIso));
    });

    if (createAutoBackup && store.settings.autoBackupEnabled) {
      const todayKey = getDhakaDateStr();
      const dailyName = `lifesync_auto_${todayKey}.json`;
      const dailyPath = path.join(this.backupDir, dailyName);
      if (!fs.existsSync(dailyPath)) {
        fs.writeFileSync(dailyPath, JSON.stringify(store, null, 2), 'utf-8');
        const autos = fs
          .readdirSync(this.backupDir)
          .filter((f) => f.startsWith('lifesync_auto_'))
          .sort();
        if (autos.length > 14) {
          for (const old of autos.slice(0, autos.length - 14)) {
            fs.unlinkSync(path.join(this.backupDir, old));
          }
        }
      }
    }
  }
}
