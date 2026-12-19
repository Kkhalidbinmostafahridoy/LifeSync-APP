"""Add normalized dynamic shift-based routine tables while preserving historical schedules

Revision ID: 0002_dynamic_shift_routines
Revises: 0001_initial_lifesync
Create Date: 2026-06-15 00:00:00.000000+00:00
"""

from alembic import op
import sqlalchemy as sa

revision = "0002_dynamic_shift_routines"
down_revision = "0001_initial_lifesync"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "shift_routine_templates",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column(
            "shift_id",
            sa.String(64),
            sa.ForeignKey("shifts.id", onupdate="CASCADE"),
            nullable=False,
        ),
        sa.Column("shift_code", sa.String(16), nullable=False),
        sa.Column("name", sa.String(128), nullable=False),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("commute_to_office_minutes", sa.Integer(), nullable=False, server_default="60"),
        sa.Column("commute_home_minutes", sa.Integer(), nullable=False, server_default="60"),
        sa.Column("min_sleep_minutes", sa.Integer(), nullable=False, server_default="360"),
        sa.Column("preferred_sleep_minutes", sa.Integer(), nullable=False, server_default="375"),
        sa.Column("post_night_recovery_minutes", sa.Integer(), nullable=False, server_default="45"),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False, server_default=sa.text("CURRENT_TIMESTAMP")),
        sa.UniqueConstraint("shift_code", name="uq_routine_template_shift_code"),
    )
    op.create_index("idx_routine_tpl_shift_code", "shift_routine_templates", ["shift_code"])

    op.create_table(
        "routine_activities",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column(
            "template_id",
            sa.String(64),
            sa.ForeignKey("shift_routine_templates.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("activity_type", sa.String(32), nullable=False),
        sa.Column("category_id", sa.String(64), nullable=True),
        sa.Column("duration_minutes", sa.Integer(), nullable=False),
        sa.Column("priority", sa.Integer(), nullable=False, server_default="2"),
        sa.Column("placement", sa.String(32), nullable=False),
        sa.Column("sort_order", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("is_protected", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("is_enabled", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("notes", sa.Text(), nullable=False, server_default=""),
    )
    op.create_index("idx_routine_act_tpl_sort", "routine_activities", ["template_id", "sort_order"])

    op.create_table(
        "generated_daily_schedules",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("date", sa.String(10), nullable=False),
        sa.Column("end_date", sa.String(10), nullable=False),
        sa.Column("spans_next_day", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("source_shift_date", sa.String(10), nullable=True),
        sa.Column("shift_id", sa.String(64), nullable=True),
        sa.Column("shift_code", sa.String(16), nullable=True),
        sa.Column("template_id", sa.String(64), nullable=True),
        sa.Column("activity_type", sa.String(32), nullable=False, server_default="personal"),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("category_id", sa.String(64), nullable=True),
        sa.Column("block_type", sa.String(24), nullable=False),
        sa.Column("start_time", sa.String(5), nullable=False),
        sa.Column("end_time", sa.String(5), nullable=False),
        sa.Column("duration_minutes", sa.Integer(), nullable=False),
        sa.Column("priority", sa.Integer(), nullable=False, server_default="2"),
        sa.Column("is_protected", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("is_locked", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("is_completed", sa.Boolean(), nullable=False, server_default=sa.text("false")),
        sa.Column("status", sa.String(24), nullable=False, server_default="scheduled"),
        sa.Column("actual_minutes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("rescheduled_from", sa.String(32), nullable=True),
        sa.Column("notes", sa.Text(), nullable=False, server_default=""),
    )
    op.create_index("idx_gen_sched_date_start", "generated_daily_schedules", ["date", "start_time"])

    op.create_table(
        "schedule_exceptions",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("date", sa.String(10), nullable=False),
        sa.Column("exception_type", sa.String(32), nullable=False),
        sa.Column("extra_minutes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("notes", sa.Text(), nullable=False, server_default=""),
        sa.Column("applied_at_iso", sa.String(48), nullable=False),
    )
    op.create_index("idx_sched_exc_date", "schedule_exceptions", ["date"])

    op.create_table(
        "schedule_rescheduling_history",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("date", sa.String(10), nullable=False),
        sa.Column("trigger_type", sa.String(32), nullable=False),
        sa.Column("shift_id", sa.String(64), nullable=True),
        sa.Column("summary", sa.Text(), nullable=False),
        sa.Column("moved_tasks", sa.JSON(), nullable=False),
        sa.Column("overflow_tasks", sa.JSON(), nullable=False),
        sa.Column("sleep_minutes_after", sa.Integer(), nullable=False, server_default="360"),
        sa.Column("created_at_iso", sa.String(48), nullable=False),
    )
    op.create_index("idx_resched_hist_date", "schedule_rescheduling_history", ["date"])
    op.create_index("idx_resched_hist_created", "schedule_rescheduling_history", ["created_at_iso"])

    # Preserve and migrate all existing historical schedules and routine exceptions cleanly
    op.execute(
        """
        INSERT INTO generated_daily_schedules (
            id, date, end_date, spans_next_day, source_shift_date, shift_id, shift_code,
            template_id, activity_type, title, category_id, block_type, start_time, end_time,
            duration_minutes, priority, is_protected, is_locked, is_completed, status,
            actual_minutes, rescheduled_from, notes
        )
        SELECT
            id,
            date,
            date AS end_date,
            CASE WHEN end_time < start_time THEN TRUE ELSE FALSE END AS spans_next_day,
            NULL AS source_shift_date,
            shift_id,
            NULL AS shift_code,
            NULL AS template_id,
            CASE
                WHEN block_type = 'office' THEN 'office'
                WHEN block_type = 'sleep' THEN 'sleep'
                WHEN block_type = 'commute' THEN 'commute_to'
                WHEN block_type = 'prep' THEN 'prep'
                WHEN block_type = 'meal' THEN 'meal'
                WHEN block_type = 'recovery' THEN 'recovery'
                WHEN block_type = 'focus' THEN 'coding'
                ELSE 'personal'
            END AS activity_type,
            title,
            category_id,
            block_type,
            start_time,
            end_time,
            duration_minutes,
            CASE WHEN is_locked THEN 1 ELSE 2 END AS priority,
            is_locked AS is_protected,
            is_locked,
            is_completed,
            CASE WHEN is_completed THEN 'completed' ELSE 'scheduled' END AS status,
            actual_minutes,
            NULL AS rescheduled_from,
            COALESCE(notes, '')
        FROM daily_schedules
        ON CONFLICT (id) DO NOTHING
        """
    )

    op.execute(
        """
        INSERT INTO schedule_exceptions (id, date, exception_type, extra_minutes, notes, applied_at_iso)
        SELECT id, date, exception_type, extra_minutes, COALESCE(notes, ''), applied_at_iso
        FROM routine_exceptions
        ON CONFLICT (id) DO NOTHING
        """
    )


def downgrade() -> None:
    op.drop_index("idx_resched_hist_created", table_name="schedule_rescheduling_history")
    op.drop_index("idx_resched_hist_date", table_name="schedule_rescheduling_history")
    op.drop_table("schedule_rescheduling_history")
    op.drop_index("idx_sched_exc_date", table_name="schedule_exceptions")
    op.drop_table("schedule_exceptions")
    op.drop_index("idx_gen_sched_date_start", table_name="generated_daily_schedules")
    op.drop_table("generated_daily_schedules")
    op.drop_index("idx_routine_act_tpl_sort", table_name="routine_activities")
    op.drop_table("routine_activities")
    op.drop_index("idx_routine_tpl_shift_code", table_name="shift_routine_templates")
    op.drop_table("shift_routine_templates")
