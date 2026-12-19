-- ============================================================================
-- LifeSync PostgreSQL Seed Data (Predefined Shifts, Settings, Sample Roster)
-- ============================================================================

-- 1. System Settings
INSERT INTO system_settings (key, value_json, description) VALUES
    ('timezone', '"Asia/Dhaka"'::jsonb, 'Primary timezone for all shift & attendance evaluations'),
    ('allow_early_checkin', 'false'::jsonb, 'Strictly block check-in before assigned shift start time'),
    ('allow_time_mgmt_during_duty', 'false'::jsonb, 'Pause/block personal Time Management while checked in'),
    ('auto_reactivate_time_mgmt_on_checkout', 'true'::jsonb, 'Automatically start post-shift Time Management on check-out'),
    ('overtime_threshold_minutes', '15'::jsonb, 'Minimum extra minutes after expected net hours to count as OT'),
    ('commute_minutes', '60'::jsonb, 'Default commute duration after check-out'),
    ('sleep_target_minutes', '360'::jsonb, 'Minimum protected sleep target (6 hours)')
ON CONFLICT (key) DO NOTHING;

-- 2. Departments
INSERT INTO departments (code, name, description) VALUES
    ('ENG', 'Software Engineering', 'Product development, backend, and mobile systems'),
    ('OPS', 'Operations & Support', '24/7 shift-based monitoring and operations'),
    ('HR',  'Human Resources', 'People operations, attendance policies, and payroll')
ON CONFLICT (code) DO NOTHING;

-- 3. Three Predefined Shifts (exact user specifications)
INSERT INTO shifts (
    code, name, start_time, end_time, is_overnight,
    break_minutes, expected_net_minutes, grace_minutes, color_hex
) VALUES
    ('MORNING', 'Morning Shift', '08:15:00', '17:15:00', FALSE, 60, 480, 10, '#2563eb'),
    ('EVENING', 'Evening Shift', '14:00:00', '22:30:00', FALSE, 30, 480, 10, '#d97706'),
    ('NIGHT',   'Night Shift',   '22:30:00', '08:00:00', TRUE,  60, 510, 10, '#7c3aed')
ON CONFLICT (code) DO UPDATE SET
    start_time           = EXCLUDED.start_time,
    end_time             = EXCLUDED.end_time,
    is_overnight         = EXCLUDED.is_overnight,
    break_minutes        = EXCLUDED.break_minutes,
    expected_net_minutes = EXCLUDED.expected_net_minutes,
    grace_minutes        = EXCLUDED.grace_minutes,
    color_hex            = EXCLUDED.color_hex;

-- 4. Sample Employees
INSERT INTO employees (
    employee_code, full_name, email, phone, department_id,
    designation, default_shift_id, joining_date, employment_status
)
SELECT
    'EMP-001',
    'Khalid Bin Mostafa Hridoy',
    'hridoymn183@gmail.com',
    '+8801700000001',
    (SELECT id FROM departments WHERE code = 'ENG'),
    'Software Engineer',
    (SELECT id FROM shifts WHERE code = 'NIGHT'),
    DATE '2025-01-01',
    'active'
WHERE NOT EXISTS (SELECT 1 FROM employees WHERE email = 'hridoymn183@gmail.com');

INSERT INTO employees (
    employee_code, full_name, email, phone, department_id,
    designation, default_shift_id, joining_date, employment_status
)
SELECT
    'EMP-002',
    'Nusrat Jahan',
    'nusrat.jahan@example.com',
    '+8801700000002',
    (SELECT id FROM departments WHERE code = 'OPS'),
    'Shift Lead',
    (SELECT id FROM shifts WHERE code = 'MORNING'),
    DATE '2025-03-15',
    'active'
WHERE NOT EXISTS (SELECT 1 FROM employees WHERE email = 'nusrat.jahan@example.com');

-- 5. Sample Users (password hashes MUST be generated server-side via scrypt/argon2/bcrypt in production)
INSERT INTO users (employee_id, username, email, password_hash, role, is_active)
SELECT
    e.id, 'hridoy', e.email, 'REPLACE_WITH_SCRYPT_OR_ARGON2_HASH', 'admin', TRUE
FROM employees e
WHERE e.email = 'hridoymn183@gmail.com'
ON CONFLICT (email) DO NOTHING;

-- 6. Sample Employee Shift Roster (Evening through Dec 20, Night Shift starting Dec 21!)
INSERT INTO employee_shifts (
    employee_id, shift_id, shift_date, scheduled_start_at, scheduled_end_at, status, change_reason
)
SELECT
    e.id,
    s.id,
    d::DATE,
    NOW(), NOW() + INTERVAL '1 hour', -- Replaced automatically by trg_populate_employee_shift_window
    CASE WHEN d::DATE < CURRENT_DATE THEN 'completed' ELSE 'scheduled' END,
    CASE WHEN d::DATE <= DATE '2026-12-20' THEN 'Evening shift roster through Dec 20' ELSE 'Night shift roster starting Dec 21' END
FROM generate_series(DATE '2026-12-16', DATE '2026-12-31', INTERVAL '1 day') AS d
JOIN employees e ON e.employee_code = 'EMP-001'
JOIN shifts s ON s.code = CASE WHEN d::DATE <= DATE '2026-12-20' THEN 'EVENING' ELSE 'NIGHT' END
ON CONFLICT (employee_id, shift_date) DO NOTHING;

-- 7. Sample Holidays (Bangladesh 2026)
INSERT INTO holidays (holiday_date, name, holiday_type, is_recurring, description) VALUES
    ('2026-02-21', 'International Mother Language Day', 'public', TRUE, 'National holiday'),
    ('2026-03-26', 'Independence Day', 'public', TRUE, 'National holiday'),
    ('2026-05-01', 'May Day', 'public', TRUE, 'International Workers Day'),
    ('2026-12-16', 'Victory Day', 'public', TRUE, 'National Victory Day')
ON CONFLICT (holiday_date) DO NOTHING;

-- 8. Initial active Pre-Shift Time Management record for EMP-001
INSERT INTO time_management (
    employee_id, next_employee_shift_id, mode, status, started_at, trigger_reason, notes
)
SELECT
    e.id,
    (SELECT es.id FROM employee_shifts es
      WHERE es.employee_id = e.id AND es.status = 'scheduled' AND es.scheduled_start_at > NOW()
      ORDER BY es.scheduled_start_at ASC LIMIT 1),
    'pre_shift',
    'active',
    NOW(),
    'seed_initial_state',
    'Active before assigned shift begins — pauses automatically on check-in.'
FROM employees e
WHERE e.employee_code = 'EMP-001'
  AND NOT EXISTS (
      SELECT 1 FROM time_management tm WHERE tm.employee_id = e.id AND tm.status = 'active'
  );
