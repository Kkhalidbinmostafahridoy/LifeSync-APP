import 'dotenv/config';
import { closePostgresPool, getPostgresConfigStatus, getPostgresPool } from '../src/db/postgresClient.ts';
import { REQUIRED_LIFESYNC_PG_TABLES } from '../src/db/postgresRepository.ts';

async function main() {
  const status = getPostgresConfigStatus();
  if (!status.configured) {
    console.error(
      'ERROR: PostgreSQL env vars missing. Set PGHOST, PGPORT, PGDATABASE=lifesync, PGUSER, and PGPASSWORD.',
    );
    process.exit(1);
  }

  const pool = getPostgresPool();
  const client = await pool.connect();
  const results: Array<{ check: string; ok: boolean; detail: string }> = [];

  try {
    // 1. Check all 12 tables exist
    const tblRes = await client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
    );
    const present = new Set(tblRes.rows.map((r) => r.table_name));
    const missing = REQUIRED_LIFESYNC_PG_TABLES.filter((t) => !present.has(t));
    results.push({
      check: 'All 12 tables present',
      ok: missing.length === 0,
      detail: missing.length === 0 ? 'All 12 tables verified' : `Missing: ${missing.join(', ')}`,
    });

    // 2. Check predefined 3 shifts (Morning, Evening, Night overnight)
    const shRes = await client.query<{ code: string; start_time: string; end_time: string; is_overnight: boolean }>(
      `SELECT code, start_time::text, end_time::text, is_overnight FROM shifts WHERE code IN ('MORNING','EVENING','NIGHT') ORDER BY code`,
    );
    results.push({
      check: 'Predefined 3 shifts',
      ok: shRes.rows.length === 3,
      detail: JSON.stringify(shRes.rows),
    });

    // 3. Test overnight shift calculation + check-in pause TM + check-out reactivate TM inside ROLLBACK transaction!
    await client.query('BEGIN');
    try {
      const empIns = await client.query<{ id: string }>(
        `INSERT INTO employees (employee_code, full_name, email, designation, employment_status)
         VALUES ('TEST-VERIFY-001', 'Verify Bot', 'verify_pg_test@example.com', 'QA', 'active')
         RETURNING id`,
      );
      const empId = empIns.rows[0].id;
      const nightId = (await client.query<{ id: string }>(`SELECT id FROM shifts WHERE code = 'NIGHT'`)).rows[0].id;

      // Assign Night shift on 2026-12-21 (22:30 -> 2026-12-22 08:00 Asia/Dhaka)
      await client.query(
        `INSERT INTO employee_shifts (employee_id, shift_id, shift_date, scheduled_start_at, scheduled_end_at, status)
         VALUES ($1::uuid, $2::uuid, DATE '2026-12-21', NOW(), NOW() + INTERVAL '1 hour', 'scheduled')`,
        [empId, nightId],
      );

      // Seed active pre-shift Time Management
      await client.query(
        `INSERT INTO time_management (employee_id, mode, status, started_at, trigger_reason)
         VALUES ($1::uuid, 'pre_shift', 'active', '2026-12-21T15:00:00Z', 'verify_test')`,
        [empId],
      );

      // Test A: Early check-in at 21:00 Dhaka MUST fail
      let earlyBlocked = false;
      try {
        await client.query('SAVEPOINT sp_early');
        await client.query(`SELECT fn_employee_check_in($1::uuid, '2026-12-21T15:00:00Z'::timestamptz, 'too early')`, [empId]);
      } catch {
        await client.query('ROLLBACK TO SAVEPOINT sp_early');
        earlyBlocked = true;
      }
      results.push({ check: 'Early check-in blocked', ok: earlyBlocked, detail: earlyBlocked ? 'Rejected before start' : 'FAILED' });

      // Test B: Valid check-in after midnight (01:00 AM Dhaka on 2026-12-22) pauses Time Management
      await client.query(`SELECT fn_employee_check_in($1::uuid, '2026-12-21T19:00:00Z'::timestamptz, 'overnight ok')`, [empId]);
      const tmPaused = await client.query<{ status: string }>(
        `SELECT status FROM time_management WHERE employee_id = $1::uuid ORDER BY created_at DESC LIMIT 1`,
        [empId],
      );
      results.push({
        check: 'Check-in pauses Time Management (overnight)',
        ok: tmPaused.rows[0]?.status === 'paused',
        detail: `TM status: ${tmPaused.rows[0]?.status}`,
      });

      // Test C: Duplicate check-in MUST fail
      let dupBlocked = false;
      try {
        await client.query('SAVEPOINT sp_dup');
        await client.query(`SELECT fn_employee_check_in($1::uuid, '2026-12-21T19:05:00Z'::timestamptz, 'dup')`, [empId]);
      } catch {
        await client.query('ROLLBACK TO SAVEPOINT sp_dup');
        dupBlocked = true;
      }
      results.push({ check: 'Duplicate check-in blocked', ok: dupBlocked, detail: dupBlocked ? 'Rejected duplicate' : 'FAILED' });

      // Test D: Check-out at 08:05 AM Dhaka on 2026-12-22 reactivates Time Management immediately
      const outRes = await client.query<{ net_working_minutes: number; late_minutes: number }>(
        `SELECT net_working_minutes, late_minutes FROM fn_employee_check_out($1::uuid, '2026-12-22T02:05:00Z'::timestamptz, 'done')`,
        [empId],
      );
      const tmAfter = await client.query<{ mode: string; status: string }>(
        `SELECT mode, status FROM time_management WHERE employee_id = $1::uuid AND status = 'active' LIMIT 1`,
        [empId],
      );
      results.push({
        check: 'Check-out reactivates Time Management',
        ok: tmAfter.rows[0]?.status === 'active' && tmAfter.rows[0]?.mode === 'post_shift',
        detail: `TM: ${JSON.stringify(tmAfter.rows[0])}, Net: ${outRes.rows[0]?.net_working_minutes}m, Late: ${outRes.rows[0]?.late_minutes}m`,
      });
    } finally {
      await client.query('ROLLBACK');
    }

    console.log(JSON.stringify(results, null, 2));
    const failed = results.filter((r) => !r.ok);
    if (failed.length > 0) process.exitCode = 1;
  } finally {
    client.release();
    await closePostgresPool();
  }
}

main().catch(async (err) => {
  console.error('Verification failed:', err);
  await closePostgresPool();
  process.exit(1);
});
