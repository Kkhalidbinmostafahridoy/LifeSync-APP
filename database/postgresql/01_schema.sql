-- ============================================================================
-- LifeSync Employee Attendance, Shift Management & Time Management System
-- PostgreSQL Schema for existing database: lifesync
-- Timezone standard: All timestamps stored as TIMESTAMPTZ (UTC internally)
--                    and displayed in Asia/Dhaka (UTC+6).
-- ============================================================================

-- Run against the existing database:
--   psql -U postgres -d lifesync -f 01_schema.sql

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;

SET timezone = 'Asia/Dhaka';

-- ----------------------------------------------------------------------------
-- 1. departments
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS departments (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code            VARCHAR(32)  NOT NULL UNIQUE,
    name            VARCHAR(120) NOT NULL UNIQUE,
    description     TEXT         NOT NULL DEFAULT '',
    is_active       BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 2. employees
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS employees (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_code       VARCHAR(40)  NOT NULL UNIQUE,
    full_name           VARCHAR(150) NOT NULL,
    email               VARCHAR(255) NOT NULL UNIQUE,
    phone               VARCHAR(32),
    department_id       UUID         REFERENCES departments(id) ON DELETE SET NULL,
    designation         VARCHAR(120) NOT NULL DEFAULT 'Employee',
    default_shift_id    UUID, -- FK added after shifts table creation
    joining_date        DATE         NOT NULL DEFAULT CURRENT_DATE,
    employment_status   VARCHAR(24)  NOT NULL DEFAULT 'active'
        CHECK (employment_status IN ('active', 'on_leave', 'inactive', 'terminated')),
    timezone            VARCHAR(64)  NOT NULL DEFAULT 'Asia/Dhaka',
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CONSTRAINT employees_email_format_chk
        CHECK (email ~* '^[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}$')
);

CREATE INDEX IF NOT EXISTS idx_employees_department ON employees(department_id);
CREATE INDEX IF NOT EXISTS idx_employees_status ON employees(employment_status);

-- ----------------------------------------------------------------------------
-- 3. users
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id     UUID         REFERENCES employees(id) ON DELETE SET NULL,
    username        VARCHAR(80)  UNIQUE,
    email           VARCHAR(255) NOT NULL UNIQUE,
    password_hash   TEXT         NOT NULL,
    role            VARCHAR(24)  NOT NULL DEFAULT 'employee'
        CHECK (role IN ('admin', 'manager', 'hr', 'employee')),
    is_active       BOOLEAN      NOT NULL DEFAULT TRUE,
    last_login_at   TIMESTAMPTZ,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_employee ON users(employee_id);

-- ----------------------------------------------------------------------------
-- 4. shifts (Predefined: Morning, Evening, Night)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shifts (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code                    VARCHAR(32)  NOT NULL UNIQUE
        CHECK (code IN ('MORNING', 'EVENING', 'NIGHT') OR code ~ '^[A-Z0-9_]+$'),
    name                    VARCHAR(100) NOT NULL UNIQUE,
    start_time              TIME         NOT NULL,
    end_time                TIME         NOT NULL,
    is_overnight            BOOLEAN      NOT NULL DEFAULT FALSE,
    break_minutes           INTEGER      NOT NULL DEFAULT 60
        CHECK (break_minutes >= 0 AND break_minutes <= 240),
    expected_net_minutes    INTEGER      NOT NULL DEFAULT 480
        CHECK (expected_net_minutes > 0 AND expected_net_minutes <= 960),
    grace_minutes           INTEGER      NOT NULL DEFAULT 10
        CHECK (grace_minutes >= 0 AND grace_minutes <= 120),
    color_hex               CHAR(7)      NOT NULL DEFAULT '#2563eb'
        CHECK (color_hex ~ '^#[0-9A-Fa-f]{6}$'),
    is_active               BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CONSTRAINT shifts_overnight_consistency_chk
        CHECK (
            (is_overnight = FALSE AND end_time > start_time)
            OR (is_overnight = TRUE AND end_time <= start_time)
        )
);

-- Link employees.default_shift_id -> shifts.id
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'fk_employees_default_shift'
    ) THEN
        ALTER TABLE employees
            ADD CONSTRAINT fk_employees_default_shift
            FOREIGN KEY (default_shift_id) REFERENCES shifts(id) ON DELETE SET NULL;
    END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 5. employee_shifts (Scheduled Shift Assignments with Non-Overlapping Guard)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS employee_shifts (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id         UUID         NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    shift_id            UUID         NOT NULL REFERENCES shifts(id) ON DELETE RESTRICT,
    shift_date          DATE         NOT NULL,
    scheduled_start_at  TIMESTAMPTZ  NOT NULL,
    scheduled_end_at    TIMESTAMPTZ  NOT NULL,
    status              VARCHAR(24)  NOT NULL DEFAULT 'scheduled'
        CHECK (status IN ('scheduled', 'active', 'completed', 'cancelled', 'off')),
    changed_from_shift_id UUID       REFERENCES shifts(id) ON DELETE SET NULL,
    change_reason       TEXT         NOT NULL DEFAULT '',
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CONSTRAINT employee_shifts_window_chk
        CHECK (scheduled_end_at > scheduled_start_at),
    CONSTRAINT employee_shifts_unique_day_shift
        UNIQUE (employee_id, shift_date),
    -- Prevent any overlapping active/scheduled shift windows (handles midnight/overnight shifts!)
    CONSTRAINT employee_shifts_no_overlap_excl
        EXCLUDE USING gist (
            employee_id WITH =,
            tstzrange(scheduled_start_at, scheduled_end_at, '[)') WITH &&
        )
        WHERE (status IN ('scheduled', 'active', 'completed'))
);

CREATE INDEX IF NOT EXISTS idx_employee_shifts_emp_start
    ON employee_shifts(employee_id, scheduled_start_at);
CREATE INDEX IF NOT EXISTS idx_employee_shifts_emp_date
    ON employee_shifts(employee_id, shift_date DESC);

-- ----------------------------------------------------------------------------
-- 6. attendance (Append-Safe, Never Overwritten or Deleted)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS attendance (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id             UUID         NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
    employee_shift_id       UUID         REFERENCES employee_shifts(id) ON DELETE RESTRICT,
    shift_id                UUID         NOT NULL REFERENCES shifts(id) ON DELETE RESTRICT,
    attendance_date         DATE         NOT NULL,
    scheduled_start_at      TIMESTAMPTZ  NOT NULL,
    scheduled_end_at        TIMESTAMPTZ  NOT NULL,
    check_in_at             TIMESTAMPTZ,
    check_out_at            TIMESTAMPTZ,
    status                  VARCHAR(32)  NOT NULL DEFAULT 'scheduled'
        CHECK (status IN (
            'scheduled', 'present', 'late', 'early_departure',
            'late_and_early', 'absent', 'leave', 'holiday',
            'weekend', 'missing_checkout', 'missing_checkin'
        )),
    late_minutes            INTEGER      NOT NULL DEFAULT 0 CHECK (late_minutes >= 0),
    early_departure_minutes INTEGER      NOT NULL DEFAULT 0 CHECK (early_departure_minutes >= 0),
    break_minutes           INTEGER      NOT NULL DEFAULT 0 CHECK (break_minutes >= 0),
    gross_minutes           INTEGER      NOT NULL DEFAULT 0 CHECK (gross_minutes >= 0),
    net_working_minutes     INTEGER      NOT NULL DEFAULT 0 CHECK (net_working_minutes >= 0),
    expected_net_minutes    INTEGER      NOT NULL DEFAULT 480 CHECK (expected_net_minutes >= 0),
    overtime_minutes        INTEGER      NOT NULL DEFAULT 0 CHECK (overtime_minutes >= 0),
    deficit_minutes         INTEGER      NOT NULL DEFAULT 0 CHECK (deficit_minutes >= 0),
    is_finalized            BOOLEAN      NOT NULL DEFAULT FALSE,
    notes                   TEXT         NOT NULL DEFAULT '',
    created_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CONSTRAINT attendance_window_chk
        CHECK (scheduled_end_at > scheduled_start_at),
    CONSTRAINT attendance_checkout_after_checkin_chk
        CHECK (check_out_at IS NULL OR (check_in_at IS NOT NULL AND check_out_at >= check_in_at)),
    -- Prevent duplicate check-in for the same employee on the same shift date
    CONSTRAINT attendance_unique_emp_date
        UNIQUE (employee_id, attendance_date)
);

-- Prevent duplicate open check-ins (an employee cannot have 2 open sessions at once)
CREATE UNIQUE INDEX IF NOT EXISTS ux_attendance_single_open_session
    ON attendance(employee_id)
    WHERE check_in_at IS NOT NULL AND check_out_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_attendance_emp_date
    ON attendance(employee_id, attendance_date DESC);
CREATE INDEX IF NOT EXISTS idx_attendance_date_status
    ON attendance(attendance_date DESC, status);

-- ----------------------------------------------------------------------------
-- 7. break_records
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS break_records (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    attendance_id       UUID         NOT NULL REFERENCES attendance(id) ON DELETE RESTRICT,
    employee_id         UUID         NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
    label               VARCHAR(80)  NOT NULL DEFAULT 'Break',
    start_at            TIMESTAMPTZ  NOT NULL,
    end_at              TIMESTAMPTZ,
    duration_minutes    INTEGER      NOT NULL DEFAULT 0 CHECK (duration_minutes >= 0),
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CONSTRAINT break_end_after_start_chk
        CHECK (end_at IS NULL OR end_at >= start_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_break_single_open_per_attendance
    ON break_records(attendance_id)
    WHERE end_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_break_attendance ON break_records(attendance_id);

-- ----------------------------------------------------------------------------
-- 8. time_management (Auto-switched by Check-In & Check-Out)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS time_management (
    id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id             UUID         NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    attendance_id           UUID         REFERENCES attendance(id) ON DELETE SET NULL,
    next_employee_shift_id  UUID         REFERENCES employee_shifts(id) ON DELETE SET NULL,
    mode                    VARCHAR(32)  NOT NULL
        CHECK (mode IN ('pre_shift', 'post_shift', 'off_day', 'paused_on_duty')),
    status                  VARCHAR(24)  NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'paused', 'completed')),
    started_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    ended_at                TIMESTAMPTZ,
    duration_minutes        INTEGER      NOT NULL DEFAULT 0 CHECK (duration_minutes >= 0),
    trigger_reason          VARCHAR(80)  NOT NULL DEFAULT 'auto',
    notes                   TEXT         NOT NULL DEFAULT '',
    created_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at              TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CONSTRAINT time_mgmt_end_after_start_chk
        CHECK (ended_at IS NULL OR ended_at >= started_at)
);

-- At most one active time_management session per employee at any moment
CREATE UNIQUE INDEX IF NOT EXISTS ux_time_mgmt_single_active
    ON time_management(employee_id)
    WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_time_mgmt_emp_started
    ON time_management(employee_id, started_at DESC);

-- ----------------------------------------------------------------------------
-- 9. leave_requests
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS leave_requests (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id     UUID         NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    leave_type      VARCHAR(32)  NOT NULL
        CHECK (leave_type IN ('casual', 'sick', 'annual', 'emergency', 'unpaid')),
    start_date      DATE         NOT NULL,
    end_date        DATE         NOT NULL,
    total_days      INTEGER      NOT NULL CHECK (total_days > 0),
    reason          TEXT         NOT NULL,
    status          VARCHAR(24)  NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
    reviewed_by     UUID         REFERENCES users(id) ON DELETE SET NULL,
    reviewed_at     TIMESTAMPTZ,
    review_note     TEXT         NOT NULL DEFAULT '',
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    CONSTRAINT leave_date_range_chk CHECK (end_date >= start_date)
);

CREATE INDEX IF NOT EXISTS idx_leave_emp_dates
    ON leave_requests(employee_id, start_date, end_date);

-- ----------------------------------------------------------------------------
-- 10. holidays
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS holidays (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    holiday_date    DATE         NOT NULL UNIQUE,
    name            VARCHAR(150) NOT NULL,
    holiday_type    VARCHAR(32)  NOT NULL DEFAULT 'public'
        CHECK (holiday_type IN ('public', 'company', 'optional', 'special')),
    is_recurring    BOOLEAN      NOT NULL DEFAULT FALSE,
    description     TEXT         NOT NULL DEFAULT '',
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 11. activity_logs (Immutable Audit Trail)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS activity_logs (
    id              BIGSERIAL PRIMARY KEY,
    employee_id     UUID         REFERENCES employees(id) ON DELETE SET NULL,
    actor_user_id   UUID         REFERENCES users(id) ON DELETE SET NULL,
    action          VARCHAR(64)  NOT NULL,
    entity_type     VARCHAR(48)  NOT NULL,
    entity_id       TEXT,
    details         TEXT         NOT NULL,
    metadata        JSONB        NOT NULL DEFAULT '{}'::jsonb,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_activity_logs_emp_created
    ON activity_logs(employee_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_action
    ON activity_logs(action, created_at DESC);

-- ----------------------------------------------------------------------------
-- 12. system_settings
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS system_settings (
    key             VARCHAR(80) PRIMARY KEY,
    value_json      JSONB       NOT NULL,
    description     TEXT        NOT NULL DEFAULT '',
    updated_by      UUID        REFERENCES users(id) ON DELETE SET NULL,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
