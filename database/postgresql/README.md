# LifeSync PostgreSQL (`lifesync`) Database Setup

This folder contains the complete PostgreSQL schema, transactional functions, triggers, seed data, and reporting queries for the **LifeSync Employee Attendance, Shift Management, and Automatic Time Management System**.

## Apply to your existing PostgreSQL `lifesync` database

```bash
psql -U postgres -d lifesync -f database/postgresql/01_schema.sql
psql -U postgres -d lifesync -f database/postgresql/02_functions_and_triggers.sql
psql -U postgres -d lifesync -f database/postgresql/03_seed_data.sql
```

## Run Dashboard & Attendance Reports

```bash
psql -U postgres -d lifesync \
  -v employee_id="'<EMPLOYEE_UUID>'" \
  -v report_date="'2026-12-19'" \
  -v week_start="'2026-12-14'" \
  -v month_start="'2026-12-01'" \
  -f database/postgresql/04_dashboard_and_reports.sql
```

## Included Tables (12)
1. `departments`
2. `employees`
3. `users`
4. `shifts` (Morning `08:15–17:15`, Evening `14:00–22:30`, Night `22:30–08:00` next day)
5. `employee_shifts` (with GiST non-overlapping constraint across midnight)
6. `attendance` (with single-open-session unique index and delete-protection trigger)
7. `break_records`
8. `time_management` (auto-paused on check-in, auto-reactivated on check-out)
9. `leave_requests`
10. `holidays`
11. `activity_logs`
12. `system_settings`

## Transactional Core Functions
- `fn_shift_window(shift_date, shift_id)` — Computes overnight-safe `TIMESTAMPTZ` in `Asia/Dhaka`.
- `fn_detect_current_and_next_shift(employee_id, now)` — Auto-detects active, overnight, upcoming shift & countdown.
- `fn_employee_check_in(employee_id, now, notes)` — Row-locked check-in; blocks early/duplicate check-in and pauses `time_management`.
- `fn_employee_check_out(employee_id, now, notes)` — Auto-closes breaks, calculates hours/late/early/overtime, detects next shift, and immediately reactivates `time_management`.
