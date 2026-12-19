import { getPostgresPool, withPgTransaction } from './postgresClient.ts';

export const REQUIRED_LIFESYNC_PG_TABLES = [
  'departments',
  'employees',
  'users',
  'shifts',
  'employee_shifts',
  'attendance',
  'break_records',
  'time_management',
  'leave_requests',
  'holidays',
  'activity_logs',
  'system_settings',
] as const;

export interface PgShiftStatusRow {
  current_employee_shift_id: string | null;
  current_shift_id: string | null;
  current_shift_name: string | null;
  current_shift_date: string | null;
  current_start_at: string | null;
  current_end_at: string | null;
  current_is_overnight: boolean | null;
  current_shift_status: string;
  can_check_in: boolean;
  next_employee_shift_id: string | null;
  next_shift_name: string | null;
  next_start_at: string | null;
  next_end_at: string | null;
  seconds_until_next_start: string | number;
}

/**
 * Verifies live connectivity and checks whether all 12 required lifesync tables exist.
 */
export async function checkPostgresHealth() {
  try {
    const pool = getPostgresPool();
    const dbRes = await pool.query<{ db: string; tz: string; now_dhaka: string }>(
      `SELECT current_database() AS db,
              current_setting('TIMEZONE') AS tz,
              TO_CHAR(NOW() AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD HH12:MI:SS AM') AS now_dhaka`,
    );
    const tblRes = await pool.query<{ table_name: string }>(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public'`,
    );
    const existing = new Set(tblRes.rows.map((r) => r.table_name));
    const missingTables = REQUIRED_LIFESYNC_PG_TABLES.filter((t) => !existing.has(t));
    return {
      connected: true,
      database: dbRes.rows[0]?.db ?? null,
      nowDhaka: dbRes.rows[0]?.now_dhaka ?? null,
      missingTables,
      allTablesPresent: missingTables.length === 0,
    };
  } catch (err) {
    console.error('[PostgreSQL Health Check Failed]', err instanceof Error ? err.message : err);
    return {
      connected: false,
      database: null,
      nowDhaka: null,
      missingTables: [...REQUIRED_LIFESYNC_PG_TABLES],
      allTablesPresent: false,
      error: 'Unable to connect to PostgreSQL database.',
    };
  }
}

export async function pgGetPrimaryEmployeeId(): Promise<string | null> {
  const pool = getPostgresPool();
  const res = await pool.query<{ id: string }>(
    `SELECT id FROM employees WHERE employment_status = 'active' ORDER BY created_at ASC LIMIT 1`,
  );
  return res.rows[0]?.id ?? null;
}

export async function pgGetShiftStatus(employeeId: string) {
  const pool = getPostgresPool();
  const res = await pool.query<PgShiftStatusRow>(
    `SELECT * FROM fn_detect_current_and_next_shift($1::uuid, NOW())`,
    [employeeId],
  );
  const tmRes = await pool.query(
    `SELECT id, mode, status, started_at, ended_at, duration_minutes, trigger_reason, notes
       FROM time_management
      WHERE employee_id = $1::uuid AND status = 'active'
      ORDER BY started_at DESC
      LIMIT 1`,
    [employeeId],
  );
  return {
    shift: res.rows[0] ?? null,
    activeTimeManagement: tmRes.rows[0] ?? null,
  };
}

export async function pgCheckIn(employeeId: string, notes = '') {
  return withPgTransaction(async (client) => {
    const res = await client.query(
      `SELECT * FROM fn_employee_check_in($1::uuid, NOW(), $2::text)`,
      [employeeId, notes.slice(0, 500)],
    );
    return res.rows[0];
  });
}

export async function pgCheckOut(employeeId: string, notes = '') {
  return withPgTransaction(async (client) => {
    const res = await client.query(
      `SELECT * FROM fn_employee_check_out($1::uuid, NOW(), $2::text)`,
      [employeeId, notes.slice(0, 500)],
    );
    return res.rows[0];
  });
}

export async function pgGetAttendanceReport(params: {
  employeeId?: string;
  period: 'daily' | 'weekly' | 'monthly';
  refDate: string;
}) {
  const pool = getPostgresPool();
  const intervalClause =
    params.period === 'daily'
      ? `a.attendance_date = $1::date`
      : params.period === 'weekly'
        ? `a.attendance_date >= $1::date - 6 AND a.attendance_date <= $1::date`
        : `a.attendance_date >= DATE_TRUNC('month', $1::date)::date
           AND a.attendance_date < (DATE_TRUNC('month', $1::date) + INTERVAL '1 month')::date`;

  const values: string[] = [params.refDate];
  const empFilter = params.employeeId ? `AND a.employee_id = $2::uuid` : '';
  if (params.employeeId) values.push(params.employeeId);

  const res = await pool.query(
    `SELECT a.id, e.employee_code, e.full_name, s.name AS shift_name,
            a.attendance_date,
            TO_CHAR(a.scheduled_start_at AT TIME ZONE 'Asia/Dhaka', 'HH12:MI AM') AS scheduled_start,
            TO_CHAR(a.scheduled_end_at   AT TIME ZONE 'Asia/Dhaka', 'HH12:MI AM') AS scheduled_end,
            TO_CHAR(a.check_in_at        AT TIME ZONE 'Asia/Dhaka', 'HH12:MI:SS AM') AS actual_check_in,
            TO_CHAR(a.check_out_at       AT TIME ZONE 'Asia/Dhaka', 'HH12:MI:SS AM') AS actual_check_out,
            a.status, a.late_minutes, a.early_departure_minutes, a.break_minutes,
            a.net_working_minutes, a.overtime_minutes, a.deficit_minutes
       FROM attendance a
       JOIN employees e ON e.id = a.employee_id
       JOIN shifts s ON s.id = a.shift_id
      WHERE ${intervalClause} ${empFilter}
      ORDER BY a.attendance_date DESC, e.employee_code ASC`,
    values,
  );
  return res.rows;
}

export async function pgGetTimeManagementHistory(employeeId: string, limit = 30) {
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
  const pool = getPostgresPool();
  const res = await pool.query(
    `SELECT id, mode, status, attendance_id, next_employee_shift_id,
            started_at, ended_at, duration_minutes, trigger_reason, notes
       FROM time_management
      WHERE employee_id = $1::uuid
      ORDER BY started_at DESC
      LIMIT $2`,
    [employeeId, safeLimit],
  );
  return res.rows;
}
