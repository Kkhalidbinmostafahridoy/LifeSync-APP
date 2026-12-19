"""Initial normalized LifeSync PostgreSQL schema

Revision ID: 0001_initial_lifesync
Revises:
Create Date: 2026-03-01 00:00:00.000000+00:00
"""

from alembic import op
import sqlalchemy as sa

revision = "0001_initial_lifesync"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "shifts",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("code", sa.String(16), unique=True, nullable=False),
        sa.Column("name", sa.String(64), nullable=False),
        sa.Column("start_time", sa.String(5), nullable=False),
        sa.Column("end_time", sa.String(5), nullable=False),
        sa.Column("break_minutes", sa.Integer(), nullable=False, server_default="60"),
        sa.Column("expected_net_minutes", sa.Integer(), nullable=False, server_default="480"),
        sa.Column("grace_minutes", sa.Integer(), nullable=False, server_default="10"),
        sa.Column("is_overnight", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("color", sa.String(16), nullable=False, server_default="#2563eb"),
    )

    op.create_table(
        "shift_assignments",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("date", sa.String(10), nullable=False),
        sa.Column("shift_id", sa.String(64), sa.ForeignKey("shifts.id", onupdate="CASCADE"), nullable=False),
        sa.Column("effective_date", sa.String(10), nullable=True),
        sa.Column("changed_from_shift_id", sa.String(64), nullable=True),
        sa.Column("change_reason", sa.Text(), nullable=True),
        sa.Column("notes", sa.Text(), nullable=False, server_default=""),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("date", name="uq_shift_assignment_date"),
    )
    op.create_index("idx_shift_assign_date", "shift_assignments", ["date"])
    op.create_index("idx_shift_assign_effective", "shift_assignments", ["effective_date"])

    op.create_table(
        "attendance_records",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("date", sa.String(10), nullable=False),
        sa.Column("shift_id", sa.String(64), sa.ForeignKey("shifts.id", onupdate="CASCADE"), nullable=False),
        sa.Column("scheduled_start_iso", sa.String(48), nullable=False),
        sa.Column("scheduled_end_iso", sa.String(48), nullable=False),
        sa.Column("check_in_iso", sa.String(48), nullable=True),
        sa.Column("check_out_iso", sa.String(48), nullable=True),
        sa.Column("status", sa.String(32), nullable=False, server_default="absent"),
        sa.Column("late_minutes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("early_departure_minutes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("break_minutes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("gross_minutes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("net_working_minutes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("expected_net_minutes", sa.Integer(), nullable=False, server_default="480"),
        sa.Column("overtime_minutes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("deficit_minutes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("is_finalized", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("has_corrections", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("daily_confirmed", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("notes", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("date", name="uq_attendance_date"),
    )
    op.create_index("idx_attendance_date", "attendance_records", ["date"])

    op.create_table(
        "break_records",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("attendance_id", sa.String(64), sa.ForeignKey("attendance_records.id", ondelete="CASCADE"), nullable=False),
        sa.Column("date", sa.String(10), nullable=False),
        sa.Column("start_iso", sa.String(48), nullable=False),
        sa.Column("end_iso", sa.String(48), nullable=True),
        sa.Column("duration_minutes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("label", sa.String(64), nullable=False, server_default="Office Break"),
    )
    op.create_index("idx_break_att_id", "break_records", ["attendance_id"])

    op.create_table(
        "attendance_corrections",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("attendance_id", sa.String(64), sa.ForeignKey("attendance_records.id", ondelete="CASCADE"), nullable=False),
        sa.Column("date", sa.String(10), nullable=False),
        sa.Column("field", sa.String(32), nullable=False),
        sa.Column("original_value", sa.Text(), nullable=False),
        sa.Column("corrected_value", sa.Text(), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("approval_status", sa.String(16), nullable=False, server_default="approved"),
        sa.Column("reviewed_at", sa.String(48), nullable=True),
        sa.Column("corrected_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "holidays",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("date", sa.String(10), nullable=False),
        sa.Column("name", sa.String(128), nullable=False),
        sa.Column("type", sa.String(24), nullable=False, server_default="public"),
        sa.Column("reminder_enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("notes", sa.Text(), nullable=False, server_default=""),
    )

    op.create_table(
        "leave_records",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("date", sa.String(10), nullable=False),
        sa.Column("leave_type", sa.String(24), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("status", sa.String(24), nullable=False, server_default="approved"),
        sa.Column("created_at", sa.String(48), nullable=False),
        sa.UniqueConstraint("date", name="uq_leave_date"),
    )

    op.create_table(
        "special_work_days",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("date", sa.String(10), nullable=False),
        sa.Column("shift_id", sa.String(64), sa.ForeignKey("shifts.id", onupdate="CASCADE"), nullable=False),
        sa.Column("reason", sa.Text(), nullable=False),
        sa.Column("overtime_multiplier", sa.Float(), nullable=False, server_default="1.5"),
        sa.Column("created_at", sa.String(48), nullable=False),
        sa.UniqueConstraint("date", name="uq_special_work_date"),
    )

    op.create_table(
        "task_categories",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("name", sa.String(128), nullable=False),
        sa.Column("color", sa.String(16), nullable=False, server_default="#2563eb"),
        sa.Column("target_daily_minutes", sa.Integer(), nullable=False, server_default="60"),
        sa.Column("kind", sa.String(32), nullable=False, server_default="custom"),
    )

    op.create_table(
        "tasks",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("category_id", sa.String(64), sa.ForeignKey("task_categories.id", onupdate="CASCADE"), nullable=False),
        sa.Column("date", sa.String(10), nullable=False),
        sa.Column("start_time", sa.String(5), nullable=False),
        sa.Column("end_time", sa.String(5), nullable=False),
        sa.Column("duration_minutes", sa.Integer(), nullable=False),
        sa.Column("priority", sa.String(16), nullable=False, server_default="medium"),
        sa.Column("reminder_enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("status", sa.String(24), nullable=False, server_default="pending"),
        sa.Column("actual_minutes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("notes", sa.Text(), nullable=False, server_default=""),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "goals",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("category_id", sa.String(64), sa.ForeignKey("task_categories.id", onupdate="CASCADE"), nullable=False),
        sa.Column("timeframe", sa.String(24), nullable=False),
        sa.Column("target_minutes", sa.Integer(), nullable=False),
        sa.Column("logged_minutes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("start_date", sa.String(10), nullable=False),
        sa.Column("end_date", sa.String(10), nullable=False),
        sa.Column("status", sa.String(24), nullable=False, server_default="active"),
        sa.Column("notes", sa.Text(), nullable=False, server_default=""),
    )

    op.create_table(
        "focus_sessions",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("task_id", sa.String(64), nullable=True),
        sa.Column("category_id", sa.String(64), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("date", sa.String(10), nullable=False),
        sa.Column("started_at_iso", sa.String(48), nullable=False),
        sa.Column("ended_at_iso", sa.String(48), nullable=True),
        sa.Column("duration_minutes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("status", sa.String(24), nullable=False, server_default="running"),
    )

    op.create_table(
        "routine_exceptions",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("date", sa.String(10), nullable=False),
        sa.Column("exception_type", sa.String(32), nullable=False),
        sa.Column("extra_minutes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("notes", sa.Text(), nullable=False, server_default=""),
        sa.Column("applied_at_iso", sa.String(48), nullable=False),
    )

    op.create_table(
        "weekly_reviews",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("week_start_date", sa.String(10), nullable=False),
        sa.Column("week_end_date", sa.String(10), nullable=False),
        sa.Column("wins", sa.Text(), nullable=False),
        sa.Column("misses", sa.Text(), nullable=False),
        sa.Column("next_week_focus", sa.Text(), nullable=False),
        sa.Column("life_score", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at_iso", sa.String(48), nullable=False),
    )

    op.create_table(
        "pc_events",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("event_type", sa.String(24), nullable=False),
        sa.Column("timestamp_iso", sa.String(48), nullable=False),
        sa.Column("reminder_triggered", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("details", sa.Text(), nullable=False),
    )

    op.create_table(
        "daily_schedules",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("date", sa.String(10), nullable=False),
        sa.Column("shift_id", sa.String(64), nullable=True),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("category_id", sa.String(64), nullable=True),
        sa.Column("block_type", sa.String(24), nullable=False),
        sa.Column("start_time", sa.String(5), nullable=False),
        sa.Column("end_time", sa.String(5), nullable=False),
        sa.Column("duration_minutes", sa.Integer(), nullable=False),
        sa.Column("is_locked", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("is_completed", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("actual_minutes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("notes", sa.Text(), nullable=False, server_default=""),
    )

    op.create_table(
        "alarms",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("title", sa.String(160), nullable=False),
        sa.Column("alarm_type", sa.String(32), nullable=False),
        sa.Column("time", sa.String(5), nullable=False),
        sa.Column("repeat_mode", sa.String(16), nullable=False, server_default="daily"),
        sa.Column("weekdays", sa.JSON(), nullable=False),
        sa.Column("one_time_date", sa.String(10), nullable=True),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("sound_enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("snoozed_until_iso", sa.String(48), nullable=True),
        sa.Column("last_triggered_date", sa.String(10), nullable=True),
        sa.Column("notes", sa.Text(), nullable=False, server_default=""),
    )

    op.create_table(
        "notifications",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("type", sa.String(32), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("message", sa.Text(), nullable=False),
        sa.Column("severity", sa.String(16), nullable=False, server_default="info"),
        sa.Column("created_at_iso", sa.String(48), nullable=False),
        sa.Column("read", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("dismissed", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("source", sa.String(64), nullable=False, server_default="System"),
    )

    op.create_table(
        "commute_records",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("date", sa.String(10), nullable=False),
        sa.Column("attendance_id", sa.String(64), sa.ForeignKey("attendance_records.id", ondelete="CASCADE"), nullable=False),
        sa.Column("departure_iso", sa.String(48), nullable=False),
        sa.Column("duration_minutes", sa.Integer(), nullable=False, server_default="60"),
        sa.Column("estimated_arrival_iso", sa.String(48), nullable=False),
        sa.Column("actual_arrival_iso", sa.String(48), nullable=True),
        sa.Column("status", sa.String(24), nullable=False, server_default="active"),
    )

    op.create_table(
        "application_settings",
        sa.Column("key", sa.String(64), primary_key=True),
        sa.Column("value", sa.JSON(), nullable=False),
    )

    op.create_table(
        "activity_logs",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("timestamp_iso", sa.String(48), nullable=False),
        sa.Column("action", sa.String(64), nullable=False),
        sa.Column("module", sa.String(32), nullable=False),
        sa.Column("details", sa.Text(), nullable=False),
        sa.Column("entity_id", sa.String(64), nullable=True),
    )


def downgrade() -> None:
    for table in [
        "activity_logs",
        "application_settings",
        "commute_records",
        "notifications",
        "alarms",
        "daily_schedules",
        "pc_events",
        "weekly_reviews",
        "routine_exceptions",
        "focus_sessions",
        "goals",
        "tasks",
        "task_categories",
        "special_work_days",
        "leave_records",
        "holidays",
        "attendance_corrections",
        "break_records",
        "attendance_records",
        "shift_assignments",
        "shifts",
    ]:
        op.drop_table(table)
