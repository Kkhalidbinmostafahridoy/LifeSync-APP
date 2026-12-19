-- ============================================================================
-- LifeSync PostgreSQL Dashboard & Attendance Report Queries
-- Replace :employee_id, :report_date, :week_start, :month_start parameters
-- with bound query parameters in your backend service.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Live Employee Dashboard Query (all 10 required metrics in Asia/Dhaka)
-- ----------------------------------------------------------------------------
WITH now_ctx AS (
    SELECT NOW() AS ts
),
detected AS (
    SELECT * FROM fn_detect_current_and_next_shift(:'employee_id'::UUID, (SELECT ts FROM now_ctx))
),
latest_att AS (
    SELECT *
      FROM attendance
     WHERE employee_id = :'employee_id'::UUID
     ORDER BY attendance_date DESC, created_at DESC
     LIMIT 1
),
active_tm AS (
    SELECT *
      FROM time_management
     WHERE employee_id = :'employee_id'::UUID
       AND status = 'active'
     LIMIT 1
)
SELECT
    TO_CHAR((SELECT ts FROM now_ctx) AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD HH12:MI:SS AM') AS current_dhaka_datetime,
    d.current_shift_name                                                                   AS assigned_shift,
    TO_CHAR(d.current_start_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD HH12:MI AM')         AS shift_start_dhaka,
    TO_CHAR(d.current_end_at   AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD HH12:MI AM')         AS shift_end_dhaka,
    d.current_is_overnight                                                                 AS is_overnight,
    d.current_shift_status                                                                 AS shift_status,
    d.can_check_in                                                                         AS check_in_enabled,
    CASE WHEN la.check_in_at IS NOT NULL AND la.attendance_date = d.current_shift_date
         THEN TO_CHAR(la.check_in_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD HH12:MI:SS AM')
         ELSE NULL END                                                                     AS check_in_time_dhaka,
    CASE WHEN la.check_out_at IS NOT NULL AND la.attendance_date = d.current_shift_date
         THEN TO_CHAR(la.check_out_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD HH12:MI:SS AM')
         ELSE NULL END                                                                     AS check_out_time_dhaka,
    COALESCE(
        CASE WHEN la.check_in_at IS NOT NULL AND la.check_out_at IS NULL
             THEN GREATEST(0, ROUND(EXTRACT(EPOCH FROM ((SELECT ts FROM now_ctx) - la.check_in_at)) / 60)::INTEGER)
             WHEN la.attendance_date = d.current_shift_date THEN la.net_working_minutes
             ELSE 0 END,
        0
    )                                                                                      AS today_working_minutes,
    CASE WHEN d.current_shift_status = 'on_duty' THEN 'PAUSED (On Office Duty)'
         WHEN tm.id IS NOT NULL THEN UPPER(tm.mode) || ' (ACTIVE)'
         ELSE 'INACTIVE' END                                                               AS time_management_status,
    TO_CHAR(tm.started_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD HH12:MI AM')              AS time_management_started_at,
    d.next_shift_name                                                                      AS next_shift,
    TO_CHAR(d.next_start_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD HH12:MI AM')            AS next_shift_start_dhaka,
    d.seconds_until_next_start                                                             AS next_shift_countdown_seconds
FROM detected d
LEFT JOIN latest_att la ON TRUE
LEFT JOIN active_tm  tm ON TRUE;

-- ----------------------------------------------------------------------------
-- 2. Daily Attendance Report (Asia/Dhaka)
-- ----------------------------------------------------------------------------
SELECT
    e.employee_code,
    e.full_name,
    dept.name                                                                   AS department,
    s.name                                                                      AS shift_name,
    a.attendance_date,
    TO_CHAR(a.scheduled_start_at AT TIME ZONE 'Asia/Dhaka', 'HH12:MI AM')       AS scheduled_start,
    TO_CHAR(a.scheduled_end_at   AT TIME ZONE 'Asia/Dhaka', 'HH12:MI AM')       AS scheduled_end,
    TO_CHAR(a.check_in_at        AT TIME ZONE 'Asia/Dhaka', 'HH12:MI:SS AM')    AS actual_check_in,
    TO_CHAR(a.check_out_at       AT TIME ZONE 'Asia/Dhaka', 'HH12:MI:SS AM')    AS actual_check_out,
    a.status,
    a.late_minutes,
    a.early_departure_minutes,
    a.break_minutes,
    ROUND(a.net_working_minutes / 60.0, 2)                                      AS net_working_hours,
    ROUND(a.overtime_minutes / 60.0, 2)                                         AS overtime_hours
FROM attendance a
JOIN employees e ON e.id = a.employee_id
LEFT JOIN departments dept ON dept.id = e.department_id
JOIN shifts s ON s.id = a.shift_id
WHERE a.attendance_date = :'report_date'::DATE
ORDER BY e.employee_code;

-- ----------------------------------------------------------------------------
-- 3. Weekly Attendance Summary Report
-- ----------------------------------------------------------------------------
SELECT
    e.employee_code,
    e.full_name,
    DATE_TRUNC('week', a.attendance_date)::DATE                                 AS week_start,
    COUNT(*) FILTER (WHERE a.status IN ('present', 'late', 'early_departure', 'late_and_early')) AS days_present,
    COUNT(*) FILTER (WHERE a.status IN ('late', 'late_and_early'))              AS late_days,
    COUNT(*) FILTER (WHERE a.status IN ('early_departure', 'late_and_early'))   AS early_departure_days,
    COUNT(*) FILTER (WHERE a.status = 'absent')                                 AS absent_days,
    SUM(a.late_minutes)                                                         AS total_late_minutes,
    ROUND(SUM(a.net_working_minutes) / 60.0, 2)                                 AS total_working_hours,
    ROUND(SUM(a.overtime_minutes) / 60.0, 2)                                    AS total_overtime_hours
FROM attendance a
JOIN employees e ON e.id = a.employee_id
WHERE a.attendance_date >= :'week_start'::DATE
  AND a.attendance_date <  :'week_start'::DATE + 7
GROUP BY e.employee_code, e.full_name, DATE_TRUNC('week', a.attendance_date)::DATE
ORDER BY e.employee_code;

-- ----------------------------------------------------------------------------
-- 4. Monthly Attendance Report
-- ----------------------------------------------------------------------------
SELECT
    e.employee_code,
    e.full_name,
    TO_CHAR(DATE_TRUNC('month', a.attendance_date), 'YYYY-MM')                  AS month,
    COUNT(*)                                                                    AS total_records,
    COUNT(*) FILTER (WHERE a.status IN ('present', 'late', 'early_departure', 'late_and_early')) AS total_present,
    COUNT(*) FILTER (WHERE a.status IN ('late', 'late_and_early'))              AS total_late,
    COUNT(*) FILTER (WHERE a.status IN ('early_departure', 'late_and_early'))   AS total_early_departure,
    COUNT(*) FILTER (WHERE a.status = 'absent')                                 AS total_absent,
    COUNT(*) FILTER (WHERE a.status = 'leave')                                  AS total_leave,
    ROUND(SUM(a.net_working_minutes) / 60.0, 2)                                 AS total_working_hours,
    ROUND(SUM(a.overtime_minutes) / 60.0, 2)                                    AS total_overtime_hours,
    ROUND(SUM(a.deficit_minutes) / 60.0, 2)                                     AS total_deficit_hours
FROM attendance a
JOIN employees e ON e.id = a.employee_id
WHERE a.attendance_date >= DATE_TRUNC('month', :'month_start'::DATE)::DATE
  AND a.attendance_date <  (DATE_TRUNC('month', :'month_start'::DATE) + INTERVAL '1 month')::DATE
GROUP BY e.employee_code, e.full_name, DATE_TRUNC('month', a.attendance_date)
ORDER BY e.employee_code;

-- ----------------------------------------------------------------------------
-- 5. Time Management (Personal/Productivity Tracking) Summary
-- ----------------------------------------------------------------------------
SELECT
    e.employee_code,
    e.full_name,
    tm.mode,
    tm.status,
    TO_CHAR(tm.started_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD HH12:MI AM') AS started_dhaka,
    TO_CHAR(tm.ended_at   AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD HH12:MI AM') AS ended_dhaka,
    CASE WHEN tm.status = 'active'
         THEN GREATEST(0, ROUND(EXTRACT(EPOCH FROM (NOW() - tm.started_at)) / 60)::INTEGER)
         ELSE tm.duration_minutes
    END AS tracked_minutes,
    tm.trigger_reason
FROM time_management tm
JOIN employees e ON e.id = tm.employee_id
ORDER BY tm.started_at DESC
LIMIT 50;
