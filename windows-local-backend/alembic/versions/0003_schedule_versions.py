"""Add schedule_versions table and schedule_version column

Revision ID: 0003_schedule_versions
Revises: 0002_dynamic_shift_routines
Create Date: 2026-12-15
"""

from alembic import op
import sqlalchemy as sa


revision = "0003_schedule_versions"
down_revision = "0002_dynamic_shift_routines"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    existing_tables = set(inspector.get_table_names())

    if "generated_daily_schedules" in existing_tables:
        cols = {c["name"] for c in inspector.get_columns("generated_daily_schedules")}
        if "schedule_version" not in cols:
            op.add_column(
                "generated_daily_schedules",
                sa.Column("schedule_version", sa.Integer(), nullable=False, server_default="1"),
            )

    if "schedule_versions" not in existing_tables:
        op.create_table(
            "schedule_versions",
            sa.Column("id", sa.String(64), primary_key=True),
            sa.Column("date", sa.String(10), nullable=False),
            sa.Column("version_number", sa.Integer(), nullable=False),
            sa.Column("shift_id", sa.String(64), nullable=True),
            sa.Column("shift_code", sa.String(16), nullable=True),
            sa.Column("template_id", sa.String(64), nullable=True),
            sa.Column("trigger_reason", sa.String(128), nullable=False),
            sa.Column("sleep_minutes", sa.Integer(), nullable=False, server_default="360"),
            sa.Column("available_free_minutes", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("blocks_json", sa.JSON(), nullable=False),
            sa.Column("created_at_iso", sa.String(48), nullable=False),
            sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        )
        op.create_index("idx_sched_ver_date_num", "schedule_versions", ["date", "version_number"])


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    existing_tables = set(inspector.get_table_names())

    if "schedule_versions" in existing_tables:
        op.drop_index("idx_sched_ver_date_num", table_name="schedule_versions")
        op.drop_table("schedule_versions")
    if "generated_daily_schedules" in existing_tables:
        cols = {c["name"] for c in inspector.get_columns("generated_daily_schedules")}
        if "schedule_version" in cols:
            op.drop_column("generated_daily_schedules", "schedule_version")
