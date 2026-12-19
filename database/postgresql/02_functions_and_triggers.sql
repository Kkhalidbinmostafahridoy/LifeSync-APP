-- ============================================================================
-- LifeSync PostgreSQL Functions, Triggers & Transactional Attendance Engine
-- All time evaluations strictly use Asia/Dhaka timezone & server DB time.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- Generic updated_at trigger
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_touch_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'departments', 'employees', 'users', 'shifts',
        'employee_shifts', 'attendance', 'time_management',
        'leave_requests', 'system_settings'
    ]
    LOOP
        EXECUTE format('DROP TRIGGER IF EXISTS trg_%I_updated_at ON %I', tbl, tbl);
        EXECUTE format(
            'CREATE TRIGGER trg_%I_updated_at BEFORE UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION fn_touch_updated_at()',
            tbl, tbl
        );
    END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- Protect attendance records from accidental deletion (Rule 8)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_prevent_attendance_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'Attendance records are audit-protected and cannot be deleted (record id: %).', OLD.id;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_attendance_delete ON attendance;
CREATE TRIGGER trg_prevent_attendance_delete
    BEFORE DELETE ON attendance
    FOR EACH ROW
    EXECUTE FUNCTION fn_prevent_attendance_delete();

-- ----------------------------------------------------------------------------
-- Calculate exact shift start/end TIMESTAMPTZ in Asia/Dhaka
-- Automatically pushes overnight shift end_date to shift_date + 1 day!
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_shift_window(
    p_shift_date DATE,
    p_shift_id   UUID
)
RETURNS TABLE (
    scheduled_start_at TIMESTAMPTZ,
    scheduled_end_at   TIMESTAMPTZ,
    is_overnight       BOOLEAN
)
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_shift shifts%ROWTYPE;
    v_end_date DATE;
BEGIN
    SELECT * INTO v_shift FROM shifts WHERE id = p_shift_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Shift not found: %', p_shift_id;
    END IF;

    v_end_date := CASE WHEN v_shift.is_overnight THEN p_shift_date + 1 ELSE p_shift_date END;

    scheduled_start_at := ((p_shift_date + v_shift.start_time) AT TIME ZONE 'Asia/Dhaka');
    scheduled_end_at   := ((v_end_date   + v_shift.end_time)   AT TIME ZONE 'Asia/Dhaka');
    is_overnight       := v_shift.is_overnight;
    RETURN NEXT;
END;
$$;

-- ----------------------------------------------------------------------------
-- Auto-compute scheduled_start_at and scheduled_end_at on employee_shifts write
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_populate_employee_shift_window()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_start TIMESTAMPTZ;
    v_end   TIMESTAMPTZ;
BEGIN
    SELECT scheduled_start_at, scheduled_end_at
      INTO v_start, v_end
      FROM fn_shift_window(NEW.shift_date, NEW.shift_id);

    NEW.scheduled_start_at := v_start;
    NEW.scheduled_end_at   := v_end;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_populate_employee_shift_window ON employee_shifts;
CREATE TRIGGER trg_populate_employee_shift_window
    BEFORE INSERT OR UPDATE OF shift_date, shift_id ON employee_shifts
    FOR EACH ROW
    EXECUTE FUNCTION fn_populate_employee_shift_window();

-- ----------------------------------------------------------------------------
-- Automatic Shift Detection (supports overnight shifts & midnight transitions)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_detect_current_and_next_shift(
    p_employee_id UUID,
    p_now         TIMESTAMPTZ DEFAULT NOW()
)
RETURNS TABLE (
    current_employee_shift_id UUID,
    current_shift_id          UUID,
    current_shift_name        VARCHAR,
    current_shift_date        DATE,
    current_start_at          TIMESTAMPTZ,
    current_end_at            TIMESTAMPTZ,
    current_is_overnight      BOOLEAN,
    current_shift_status      VARCHAR,
    can_check_in              BOOLEAN,
    next_employee_shift_id    UUID,
    next_shift_name           VARCHAR,
    next_start_at             TIMESTAMPTZ,
    next_end_at               TIMESTAMPTZ,
    seconds_until_next_start  BIGINT
)
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_open_att      attendance%ROWTYPE;
    v_cur           RECORD;
    v_next          RECORD;
BEGIN
    -- 1. If employee currently has an open check-in (including overnight from yesterday), return it first
    SELECT * INTO v_open_att
      FROM attendance
     WHERE employee_id = p_employee_id
       AND check_in_at IS NOT NULL
       AND check_out_at IS NULL
     ORDER BY check_in_at DESC
     LIMIT 1;

    IF FOUND THEN
        SELECT es.id, es.shift_id, s.name, es.shift_date,
               v_open_att.scheduled_start_at, v_open_att.scheduled_end_at, s.is_overnight
          INTO v_cur
          FROM shifts s
          LEFT JOIN employee_shifts es ON es.id = v_open_att.employee_shift_id
         WHERE s.id = v_open_att.shift_id;

        SELECT es.id, s.name, es.scheduled_start_at, es.scheduled_end_at
          INTO v_next
          FROM employee_shifts es
          JOIN shifts s ON s.id = es.shift_id
         WHERE es.employee_id = p_employee_id
           AND es.status = 'scheduled'
           AND es.scheduled_start_at > v_open_att.scheduled_end_at
         ORDER BY es.scheduled_start_at ASC
         LIMIT 1;

        current_employee_shift_id := v_cur.id;
        current_shift_id          := v_cur.shift_id;
        current_shift_name        := v_cur.name;
        current_shift_date        := v_open_att.attendance_date;
        current_start_at          := v_open_att.scheduled_start_at;
        current_end_at            := v_open_att.scheduled_end_at;
        current_is_overnight      := v_cur.is_overnight;
        current_shift_status      := 'on_duty';
        can_check_in              := FALSE;
        next_employee_shift_id    := v_next.id;
        next_shift_name           := v_next.name;
        next_start_at             := v_next.scheduled_start_at;
        next_end_at               := v_next.scheduled_end_at;
        seconds_until_next_start  := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (COALESCE(v_next.scheduled_start_at, p_now) - p_now)))::BIGINT);
        RETURN NEXT;
        RETURN;
    END IF;

    -- 2. Otherwise find the currently active scheduled shift window (handles overnight spanning midnight!)
    SELECT es.id, es.shift_id, s.name, es.shift_date,
           es.scheduled_start_at, es.scheduled_end_at, s.is_overnight, es.status
      INTO v_cur
      FROM employee_shifts es
      JOIN shifts s ON s.id = es.shift_id
     WHERE es.employee_id = p_employee_id
       AND es.status IN ('scheduled', 'active')
       AND p_now >= es.scheduled_start_at
       AND p_now <  es.scheduled_end_at
     ORDER BY es.scheduled_start_at ASC
     LIMIT 1;

    IF FOUND THEN
        -- Check if already checked in & out for this shift date
        IF EXISTS (
            SELECT 1 FROM attendance
             WHERE employee_id = p_employee_id
               AND attendance_date = v_cur.shift_date
               AND check_in_at IS NOT NULL
        ) THEN
            current_shift_status := 'completed';
            can_check_in         := FALSE;
        ELSE
            current_shift_status := 'active_window';
            can_check_in         := TRUE;
        END IF;

        SELECT es.id, s.name, es.scheduled_start_at, es.scheduled_end_at
          INTO v_next
          FROM employee_shifts es
          JOIN shifts s ON s.id = es.shift_id
         WHERE es.employee_id = p_employee_id
           AND es.status = 'scheduled'
           AND es.scheduled_start_at > v_cur.scheduled_start_at
         ORDER BY es.scheduled_start_at ASC
         LIMIT 1;

        current_employee_shift_id := v_cur.id;
        current_shift_id          := v_cur.shift_id;
        current_shift_name        := v_cur.name;
        current_shift_date        := v_cur.shift_date;
        current_start_at          := v_cur.scheduled_start_at;
        current_end_at            := v_cur.scheduled_end_at;
        current_is_overnight      := v_cur.is_overnight;
        next_employee_shift_id    := v_next.id;
        next_shift_name           := v_next.name;
        next_start_at             := v_next.scheduled_start_at;
        next_end_at               := v_next.scheduled_end_at;
        seconds_until_next_start  := CASE
            WHEN can_check_in THEN 0
            ELSE GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (COALESCE(v_next.scheduled_start_at, p_now) - p_now)))::BIGINT)
        END;
        RETURN NEXT;
        RETURN;
    END IF;

    -- 3. Before next scheduled shift starts — Check-In MUST stay disabled
    SELECT es.id, es.shift_id, s.name, es.shift_date,
           es.scheduled_start_at, es.scheduled_end_at, s.is_overnight
      INTO v_next
      FROM employee_shifts es
      JOIN shifts s ON s.id = es.shift_id
     WHERE es.employee_id = p_employee_id
       AND es.status = 'scheduled'
       AND es.scheduled_start_at > p_now
     ORDER BY es.scheduled_start_at ASC
     LIMIT 1;

    IF FOUND THEN
        current_employee_shift_id := v_next.id;
        current_shift_id          := v_next.shift_id;
        current_shift_name        := v_next.name;
        current_shift_date        := v_next.shift_date;
        current_start_at          := v_next.scheduled_start_at;
        current_end_at            := v_next.scheduled_end_at;
        current_is_overnight      := v_next.is_overnight;
        current_shift_status      := 'before_shift';
        can_check_in              := FALSE;
        next_employee_shift_id    := v_next.id;
        next_shift_name           := v_next.name;
        next_start_at             := v_next.scheduled_start_at;
        next_end_at               := v_next.scheduled_end_at;
        seconds_until_next_start  := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_next.scheduled_start_at - p_now)))::BIGINT);
        RETURN NEXT;
        RETURN;
    END IF;

    -- 4. No upcoming assigned shift
    current_shift_status     := 'off_day';
    can_check_in             := FALSE;
    seconds_until_next_start := 0;
    RETURN NEXT;
END;
$$;

-- ----------------------------------------------------------------------------
-- Transactional CHECK IN (Locks employee row, blocks early/duplicate check-in,
-- and immediately pauses active Time Management!)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_employee_check_in(
    p_employee_id UUID,
    p_now         TIMESTAMPTZ DEFAULT NOW(),
    p_notes       TEXT DEFAULT ''
)
RETURNS attendance
LANGUAGE plpgsql
AS $$
DECLARE
    v_emp           employees%ROWTYPE;
    v_shift_info    RECORD;
    v_shift         shifts%ROWTYPE;
    v_att           attendance%ROWTYPE;
    v_raw_late      INTEGER;
    v_late_mins     INTEGER := 0;
    v_status        VARCHAR(32);
BEGIN
    -- Row lock prevents concurrent duplicate check-in transactions
    SELECT * INTO v_emp
      FROM employees
     WHERE id = p_employee_id
       FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Employee not found: %', p_employee_id;
    END IF;

    -- Block duplicate open check-in
    IF EXISTS (
        SELECT 1 FROM attendance
         WHERE employee_id = p_employee_id
           AND check_in_at IS NOT NULL
           AND check_out_at IS NULL
    ) THEN
        RAISE EXCEPTION 'Duplicate check-in blocked: employee is already checked in.';
    END IF;

    -- Detect current / next shift on server using database timestamp
    SELECT * INTO v_shift_info
      FROM fn_detect_current_and_next_shift(p_employee_id, p_now);

    IF v_shift_info.current_shift_id IS NULL THEN
        RAISE EXCEPTION 'No assigned shift found for today.';
    END IF;

    -- Rule 1: Strictly disallow check-in BEFORE assigned shift starts
    IF p_now < v_shift_info.current_start_at THEN
        RAISE EXCEPTION 'Check-in is disabled before shift start (% Asia/Dhaka).',
            TO_CHAR(v_shift_info.current_start_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD HH12:MI AM');
    END IF;

    IF NOT v_shift_info.can_check_in THEN
        RAISE EXCEPTION 'Check-in is not available for shift status: %', v_shift_info.current_shift_status;
    END IF;

    SELECT * INTO v_shift FROM shifts WHERE id = v_shift_info.current_shift_id;

    -- Late arrival calculation (with grace period)
    v_raw_late := FLOOR(EXTRACT(EPOCH FROM (p_now - v_shift_info.current_start_at)) / 60)::INTEGER;
    IF v_raw_late > v_shift.grace_minutes THEN
        v_late_mins := v_raw_late;
        v_status := 'late';
    ELSE
        v_status := 'present';
    END IF;

    -- Insert immutable attendance check-in record
    INSERT INTO attendance (
        employee_id, employee_shift_id, shift_id, attendance_date,
        scheduled_start_at, scheduled_end_at, check_in_at,
        status, late_minutes, expected_net_minutes, is_finalized, notes
    )
    VALUES (
        p_employee_id, v_shift_info.current_employee_shift_id, v_shift.id, v_shift_info.current_shift_date,
        v_shift_info.current_start_at, v_shift_info.current_end_at, p_now,
        v_status, v_late_mins, v_shift.expected_net_minutes, FALSE, COALESCE(p_notes, '')
    )
    RETURNING * INTO v_att;

    -- Mark employee_shift active
    IF v_shift_info.current_employee_shift_id IS NOT NULL THEN
        UPDATE employee_shifts
           SET status = 'active'
         WHERE id = v_shift_info.current_employee_shift_id;
    END IF;

    -- Rule 4: Immediately pause / deactivate any active Time Management session
    UPDATE time_management
       SET status = 'paused',
           ended_at = p_now,
           duration_minutes = GREATEST(0, ROUND(EXTRACT(EPOCH FROM (p_now - started_at)) / 60)::INTEGER),
           notes = TRIM(CONCAT_WS(' | ', NULLIF(notes, ''), 'Paused automatically on office check-in'))
     WHERE employee_id = p_employee_id
       AND status = 'active';

    -- Audit log
    INSERT INTO activity_logs (employee_id, action, entity_type, entity_id, details, metadata)
    VALUES (
        p_employee_id,
        'CHECK_IN',
        'attendance',
        v_att.id::TEXT,
        format('Checked in for %s at %s Asia/Dhaka (late: %sm). Time Management paused.',
               v_shift.name,
               TO_CHAR(p_now AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD HH12:MI:SS AM'),
               v_late_mins),
        jsonb_build_object(
            'shift_id', v_shift.id,
            'late_minutes', v_late_mins,
            'time_management_status', 'paused'
        )
    );

    RETURN v_att;
END;
$$;

-- ----------------------------------------------------------------------------
-- Transactional CHECK OUT (Auto-closes breaks, calculates working hours/OT/
-- early departure, and IMMEDIATELY reactivates Time Management!)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION fn_employee_check_out(
    p_employee_id UUID,
    p_now         TIMESTAMPTZ DEFAULT NOW(),
    p_notes       TEXT DEFAULT ''
)
RETURNS attendance
LANGUAGE plpgsql
AS $$
DECLARE
    v_emp           employees%ROWTYPE;
    v_att           attendance%ROWTYPE;
    v_shift         shifts%ROWTYPE;
    v_break_mins    INTEGER := 0;
    v_gross_mins    INTEGER := 0;
    v_net_mins      INTEGER := 0;
    v_early_mins    INTEGER := 0;
    v_ot_mins       INTEGER := 0;
    v_deficit_mins  INTEGER := 0;
    v_status        VARCHAR(32);
    v_next_shift    RECORD;
BEGIN
    SELECT * INTO v_emp
      FROM employees
     WHERE id = p_employee_id
       FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Employee not found: %', p_employee_id;
    END IF;

    SELECT * INTO v_att
      FROM attendance
     WHERE employee_id = p_employee_id
       AND check_in_at IS NOT NULL
       AND check_out_at IS NULL
     ORDER BY check_in_at DESC
     LIMIT 1
       FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'No active check-in found to check out from.';
    END IF;

    IF p_now < v_att.check_in_at THEN
        RAISE EXCEPTION 'Check-out timestamp cannot be earlier than check-in timestamp.';
    END IF;

    SELECT * INTO v_shift FROM shifts WHERE id = v_att.shift_id;

    -- Auto-close any open break record
    UPDATE break_records
       SET end_at = p_now,
           duration_minutes = GREATEST(0, ROUND(EXTRACT(EPOCH FROM (p_now - start_at)) / 60)::INTEGER)
     WHERE attendance_id = v_att.id
       AND end_at IS NULL;

    SELECT COALESCE(SUM(duration_minutes), 0)
      INTO v_break_mins
      FROM break_records
     WHERE attendance_id = v_att.id;

    v_gross_mins := GREATEST(0, ROUND(EXTRACT(EPOCH FROM (p_now - v_att.check_in_at)) / 60)::INTEGER);
    v_net_mins   := GREATEST(0, v_gross_mins - v_break_mins);
    v_early_mins := GREATEST(0, ROUND(EXTRACT(EPOCH FROM (v_att.scheduled_end_at - p_now)) / 60)::INTEGER);
    v_ot_mins    := GREATEST(0, v_net_mins - v_att.expected_net_minutes);
    v_deficit_mins := GREATEST(0, v_att.expected_net_minutes - v_net_mins);

    IF v_att.late_minutes > 0 AND v_early_mins > 0 THEN
        v_status := 'late_and_early';
    ELSIF v_att.late_minutes > 0 THEN
        v_status := 'late';
    ELSIF v_early_mins > 0 THEN
        v_status := 'early_departure';
    ELSE
        v_status := 'present';
    END IF;

    UPDATE attendance
       SET check_out_at            = p_now,
           status                  = v_status,
           break_minutes           = v_break_mins,
           gross_minutes           = v_gross_mins,
           net_working_minutes     = v_net_mins,
           early_departure_minutes = v_early_mins,
           overtime_minutes        = v_ot_mins,
           deficit_minutes         = v_deficit_mins,
           is_finalized            = TRUE,
           notes                   = TRIM(CONCAT_WS(' | ', NULLIF(notes, ''), NULLIF(p_notes, '')))
     WHERE id = v_att.id
     RETURNING * INTO v_att;

    IF v_att.employee_shift_id IS NOT NULL THEN
        UPDATE employee_shifts
           SET status = 'completed'
         WHERE id = v_att.employee_shift_id;
    END IF;

    -- Rule 6: Detect next scheduled shift automatically
    SELECT es.id, s.name, es.scheduled_start_at
      INTO v_next_shift
      FROM employee_shifts es
      JOIN shifts s ON s.id = es.shift_id
     WHERE es.employee_id = p_employee_id
       AND es.status = 'scheduled'
       AND es.scheduled_start_at > v_att.scheduled_start_at
     ORDER BY es.scheduled_start_at ASC
     LIMIT 1;

    -- Rule 5: Immediately reactivate Time Management from exact checkout timestamp
    UPDATE time_management
       SET status = 'completed',
           ended_at = p_now,
           duration_minutes = GREATEST(0, ROUND(EXTRACT(EPOCH FROM (p_now - started_at)) / 60)::INTEGER)
     WHERE employee_id = p_employee_id
       AND status = 'active';

    INSERT INTO time_management (
        employee_id, attendance_id, next_employee_shift_id,
        mode, status, started_at, trigger_reason, notes
    )
    VALUES (
        p_employee_id,
        v_att.id,
        v_next_shift.id,
        'post_shift',
        'active',
        p_now,
        'auto_checkout_reactivation',
        CASE
            WHEN v_next_shift.id IS NOT NULL THEN
                format('Tracking personal time until next shift: %s (%s Asia/Dhaka)',
                       v_next_shift.name,
                       TO_CHAR(v_next_shift.scheduled_start_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD HH12:MI AM'))
            ELSE 'Tracking personal time (no upcoming shift scheduled).'
        END
    );

    INSERT INTO activity_logs (employee_id, action, entity_type, entity_id, details, metadata)
    VALUES (
        p_employee_id,
        'CHECK_OUT',
        'attendance',
        v_att.id::TEXT,
        format('Checked out at %s Asia/Dhaka. Net: %sm, OT: %sm, Early: %sm. Time Management reactivated.',
               TO_CHAR(p_now AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD HH12:MI:SS AM'),
               v_net_mins, v_ot_mins, v_early_mins),
        jsonb_build_object(
            'net_working_minutes', v_net_mins,
            'overtime_minutes', v_ot_mins,
            'early_departure_minutes', v_early_mins,
            'next_shift_start_at', v_next_shift.scheduled_start_at,
            'time_management_status', 'active'
        )
    );

    RETURN v_att;
END;
$$;
