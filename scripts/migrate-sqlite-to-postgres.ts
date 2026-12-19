import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { closePostgresPool, getPostgresConfigStatus, withPgTransaction } from '../src/db/postgresClient.ts';

async function main() {
  const status = getPostgresConfigStatus();
  if (!status.configured) {
    console.error(
      'ERROR: PostgreSQL env vars missing. Set PGHOST, PGPORT, PGDATABASE=lifesync, PGUSER, and PGPASSWORD before running migration.',
    );
    process.exit(1);
  }

  const sqlitePath = path.resolve(process.cwd(), '.lifesync-data', 'lifesync.db');
  if (!fs.existsSync(sqlitePath)) {
    console.error(`ERROR: SQLite database not found at ${sqlitePath}`);
    process.exit(1);
  }

  const sqlite = new DatabaseSync(sqlitePath, { open: true });

  const shifts = sqlite.prepare(`SELECT * FROM shifts`).all() as Array<Record<string, unknown>>;
  const assignments = sqlite.prepare(`SELECT * FROM shift_assignments ORDER BY date ASC`).all() as Array<Record<string, unknown>>;
  const attendance = sqlite.prepare(`SELECT * FROM attendance_records ORDER BY date ASC`).all() as Array<Record<string, unknown>>;
  const breaks = sqlite.prepare(`SELECT * FROM break_records ORDER BY start_iso ASC`).all() as Array<Record<string, unknown>>;
  const holidays = sqlite.prepare(`SELECT * FROM holidays ORDER BY date ASC`).all() as Array<Record<string, unknown>>;
  const leaves = sqlite.prepare(`SELECT * FROM leave_records ORDER BY date ASC`).all() as Array<Record<string, unknown>>;
  const logs = sqlite.prepare(`SELECT * FROM activity_logs ORDER BY timestamp_iso ASC`).all() as Array<Record<string, unknown>>;
  const users = sqlite.prepare(`SELECT * FROM users`).all() as Array<Record<string, unknown>>;
  const tmExists = sqlite
    .prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name='time_management_sessions'`)
    .get();
  const tmSessions = tmExists
    ? (sqlite.prepare(`SELECT * FROM time_management_sessions ORDER BY started_at ASC`).all() as Array<Record<string, unknown>>)
    : [];

  console.log('SQLite source row counts:', {
    shifts: shifts.length,
    assignments: assignments.length,
    attendance: attendance.length,
    breaks: breaks.length,
    holidays: holidays.length,
    leaves: leaves.length,
    logs: logs.length,
    users: users.length,
    timeManagementSessions: tmSessions.length,
  });

  const report = await withPgTransaction(async (client) => {
    // 1. Ensure primary employee exists
    const empRes = await client.query<{ id: string }>(
      `SELECT id FROM employees WHERE employment_status = 'active' ORDER BY created_at ASC LIMIT 1`,
    );
    if (empRes.rows.length === 0) {
      throw new Error('No active employee found in PostgreSQL lifesync database. Run 03_seed_data.sql first.');
    }
    const employeeId = empRes.rows[0].id;

    // 2. Map shift code -> PostgreSQL shift UUID
    const shiftMap = new Map<string, string>();
    for (const s of shifts) {
      const code = String(s.code || '').toUpperCase();
      const res = await client.query<{ id: string }>(
        `INSERT INTO shifts (code, name, start_time, end_time, is_overnight, break_minutes, expected_net_minutes, grace_minutes, color_hex)
         VALUES ($1, $2, $3::time, $4::time, $5, $6, $7, $8, $9)
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [
          code,
          String(s.name),
          String(s.start_time) + ':00',
          String(s.end_time) + ':00',
          Boolean(s.is_overnight),
          Number(s.break_minutes || 60),
          Number(s.expected_net_minutes || 480),
          Number(s.grace_minutes || 10),
          String(s.color || '#2563eb'),
        ],
      );
      shiftMap.set(String(s.id), res.rows[0].id);
    }

    // 3. Migrate shift assignments -> employee_shifts
    let migratedAssignments = 0;
    for (const a of assignments) {
      const pgShiftId = shiftMap.get(String(a.shift_id));
      if (!pgShiftId) continue;
      await client.query(
        `INSERT INTO employee_shifts (employee_id, shift_id, shift_date, scheduled_start_at, scheduled_end_at, status, change_reason)
         VALUES ($1::uuid, $2::uuid, $3::date, NOW(), NOW() + INTERVAL '1 hour', 'scheduled', $4)
         ON CONFLICT (employee_id, shift_date) DO NOTHING`,
        [employeeId, pgShiftId, String(a.date), String(a.change_reason || 'Migrated from SQLite')],
      );
      migratedAssignments++;
    }

    // 4. Migrate attendance records -> attendance (never overwrites existing records)
    const attIdMap = new Map<string, string>();
    let migratedAttendance = 0;
    for (const r of attendance) {
      const pgShiftId = shiftMap.get(String(r.shift_id));
      if (!pgShiftId) continue;
      const esRes = await client.query<{ id: string }>(
        `SELECT id FROM employee_shifts WHERE employee_id = $1::uuid AND shift_date = $2::date LIMIT 1`,
        [employeeId, String(r.date)],
      );
      const pgStatus = ['scheduled','present','late','early_departure','late_and_early','absent','leave','holiday','weekend','missing_checkout','missing_checkin'].includes(String(r.status))
        ? String(r.status)
        : 'present';
      const ins = await client.query<{ id: string }>(
        `INSERT INTO attendance (
           employee_id, employee_shift_id, shift_id, attendance_date,
           scheduled_start_at, scheduled_end_at, check_in_at, check_out_at,
           status, late_minutes, early_departure_minutes, break_minutes,
           gross_minutes, net_working_minutes, expected_net_minutes,
           overtime_minutes, deficit_minutes, is_finalized, notes
         )
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4::date, $5::timestamptz, $6::timestamptz, $7::timestamptz, $8::timestamptz,
                 $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
         ON CONFLICT (employee_id, attendance_date) DO NOTHING
         RETURNING id`,
        [
          employeeId,
          esRes.rows[0]?.id ?? null,
          pgShiftId,
          String(r.date),
          String(r.scheduled_start_iso),
          String(r.scheduled_end_iso),
          r.check_in_iso ? String(r.check_in_iso) : null,
          r.check_out_iso ? String(r.check_out_iso) : null,
          pgStatus,
          Number(r.late_minutes || 0),
          Number(r.early_departure_minutes || 0),
          Number(r.break_minutes || 0),
          Number(r.gross_minutes || 0),
          Number(r.net_working_minutes || 0),
          Number(r.expected_net_minutes || 480),
          Number(r.overtime_minutes || 0),
          Number(r.deficit_minutes || 0),
          Boolean(r.is_finalized),
          String(r.notes || ''),
        ],
      );
      if (ins.rows[0]) {
        attIdMap.set(String(r.id), ins.rows[0].id);
        migratedAttendance++;
      }
    }

    // 5. Migrate break records
    let migratedBreaks = 0;
    for (const b of breaks) {
      const pgAttId = attIdMap.get(String(b.attendance_id));
      if (!pgAttId) continue;
      await client.query(
        `INSERT INTO break_records (attendance_id, employee_id, label, start_at, end_at, duration_minutes)
         VALUES ($1::uuid, $2::uuid, $3, $4::timestamptz, $5::timestamptz, $6)`,
        [
          pgAttId,
          employeeId,
          String(b.label || 'Break'),
          String(b.start_iso),
          b.end_iso ? String(b.end_iso) : null,
          Number(b.duration_minutes || 0),
        ],
      );
      migratedBreaks++;
    }

    // 6. Migrate holidays
    let migratedHolidays = 0;
    for (const h of holidays) {
      await client.query(
        `INSERT INTO holidays (holiday_date, name, holiday_type, description)
         VALUES ($1::date, $2, 'public', $3)
         ON CONFLICT (holiday_date) DO NOTHING`,
        [String(h.date), String(h.name), String(h.notes || '')],
      );
      migratedHolidays++;
    }

    // 7. Migrate leave records -> leave_requests
    let migratedLeaves = 0;
    for (const l of leaves) {
      const lt = ['casual', 'sick', 'annual', 'emergency', 'unpaid'].includes(String(l.leave_type))
        ? String(l.leave_type)
        : 'casual';
      const ls = ['pending', 'approved', 'rejected', 'cancelled'].includes(String(l.status))
        ? String(l.status)
        : 'approved';
      await client.query(
        `INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, total_days, reason, status)
         VALUES ($1::uuid, $2, $3::date, $3::date, 1, $4, $5)`,
        [employeeId, lt, String(l.date), String(l.reason || 'Migrated leave record'), ls],
      );
      migratedLeaves++;
    }

    // 8. Migrate users
    let migratedUsers = 0;
    for (const u of users) {
      await client.query(
        `INSERT INTO users (employee_id, email, password_hash, role, is_active, created_at)
         VALUES ($1::uuid, $2, $3, 'employee', TRUE, $4::timestamptz)
         ON CONFLICT (email) DO NOTHING`,
        [employeeId, String(u.email), String(u.password_hash), String(u.created_at)],
      );
      migratedUsers++;
    }

    // 9. Migrate activity logs
    let migratedLogs = 0;
    for (const lg of logs) {
      await client.query(
        `INSERT INTO activity_logs (employee_id, action, entity_type, entity_id, details, created_at)
         VALUES ($1::uuid, $2, $3, $4, $5, $6::timestamptz)`,
        [
          employeeId,
          String(lg.action || 'MIGRATED_EVENT'),
          String(lg.module || 'system'),
          lg.entity_id ? String(lg.entity_id) : null,
          String(lg.details || ''),
          String(lg.timestamp_iso),
        ],
      );
      migratedLogs++;
    }

    return {
      employeeId,
      migratedAssignments,
      migratedAttendance,
      migratedBreaks,
      migratedHolidays,
      migratedLeaves,
      migratedUsers,
      migratedLogs,
    };
  });

  console.log('PostgreSQL migration completed successfully:', report);
  sqlite.close();
  await closePostgresPool();
}

main().catch(async (err) => {
  console.error('Migration failed:', err);
  await closePostgresPool();
  process.exit(1);
});
