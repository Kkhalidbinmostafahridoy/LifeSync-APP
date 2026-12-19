from datetime import datetime, timezone
from typing import Any, Optional
from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Base(DeclarativeBase):
    pass


class Shift(Base):
    __tablename__ = "shifts"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    code: Mapped[str] = mapped_column(String(16), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(64), nullable=False)
    start_time: Mapped[str] = mapped_column(String(5), nullable=False)
    end_time: Mapped[str] = mapped_column(String(5), nullable=False)
    break_minutes: Mapped[int] = mapped_column(Integer, default=60)
    expected_net_minutes: Mapped[int] = mapped_column(Integer, default=480)
    grace_minutes: Mapped[int] = mapped_column(Integer, default=10)
    is_overnight: Mapped[bool] = mapped_column(Boolean, default=False)
    color: Mapped[str] = mapped_column(String(16), default="#2563eb")


class ShiftAssignment(Base):
    __tablename__ = "shift_assignments"
    __table_args__ = (
        UniqueConstraint("date", name="uq_shift_assignment_date"),
        Index("idx_shift_assign_effective", "effective_date"),
    )

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    date: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    shift_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("shifts.id", onupdate="CASCADE"), nullable=False
    )
    effective_date: Mapped[Optional[str]] = mapped_column(String(10), nullable=True)
    changed_from_shift_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    change_reason: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    notes: Mapped[str] = mapped_column(Text, default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class AttendanceRecord(Base):
    __tablename__ = "attendance_records"
    __table_args__ = (UniqueConstraint("date", name="uq_attendance_date"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    date: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    shift_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("shifts.id", onupdate="CASCADE"), nullable=False
    )
    scheduled_start_iso: Mapped[str] = mapped_column(String(48), nullable=False)
    scheduled_end_iso: Mapped[str] = mapped_column(String(48), nullable=False)
    check_in_iso: Mapped[Optional[str]] = mapped_column(String(48), nullable=True)
    check_out_iso: Mapped[Optional[str]] = mapped_column(String(48), nullable=True)
    status: Mapped[str] = mapped_column(String(32), nullable=False, default="absent")
    late_minutes: Mapped[int] = mapped_column(Integer, default=0)
    early_departure_minutes: Mapped[int] = mapped_column(Integer, default=0)
    break_minutes: Mapped[int] = mapped_column(Integer, default=0)
    gross_minutes: Mapped[int] = mapped_column(Integer, default=0)
    net_working_minutes: Mapped[int] = mapped_column(Integer, default=0)
    expected_net_minutes: Mapped[int] = mapped_column(Integer, default=480)
    overtime_minutes: Mapped[int] = mapped_column(Integer, default=0)
    deficit_minutes: Mapped[int] = mapped_column(Integer, default=0)
    is_finalized: Mapped[bool] = mapped_column(Boolean, default=False)
    has_corrections: Mapped[bool] = mapped_column(Boolean, default=False)
    daily_confirmed: Mapped[bool] = mapped_column(Boolean, default=False)
    notes: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    breaks: Mapped[list["BreakRecord"]] = relationship(
        back_populates="attendance", cascade="all, delete-orphan"
    )
    corrections: Mapped[list["AttendanceCorrection"]] = relationship(
        back_populates="attendance", cascade="all, delete-orphan"
    )


class BreakRecord(Base):
    __tablename__ = "break_records"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    attendance_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("attendance_records.id", ondelete="CASCADE"), nullable=False, index=True
    )
    date: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    start_iso: Mapped[str] = mapped_column(String(48), nullable=False)
    end_iso: Mapped[Optional[str]] = mapped_column(String(48), nullable=True)
    duration_minutes: Mapped[int] = mapped_column(Integer, default=0)
    label: Mapped[str] = mapped_column(String(64), default="Office Break")

    attendance: Mapped["AttendanceRecord"] = relationship(back_populates="breaks")


class AttendanceCorrection(Base):
    __tablename__ = "attendance_corrections"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    attendance_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("attendance_records.id", ondelete="CASCADE"), nullable=False, index=True
    )
    date: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    field: Mapped[str] = mapped_column(String(32), nullable=False)
    original_value: Mapped[str] = mapped_column(Text, nullable=False)
    corrected_value: Mapped[str] = mapped_column(Text, nullable=False)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    approval_status: Mapped[str] = mapped_column(String(16), default="approved")
    reviewed_at: Mapped[Optional[str]] = mapped_column(String(48), nullable=True)
    corrected_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    attendance: Mapped["AttendanceRecord"] = relationship(back_populates="corrections")


class Holiday(Base):
    __tablename__ = "holidays"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    date: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    type: Mapped[str] = mapped_column(String(24), default="public")
    reminder_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    notes: Mapped[str] = mapped_column(Text, default="")


class LeaveRecord(Base):
    __tablename__ = "leave_records"
    __table_args__ = (UniqueConstraint("date", name="uq_leave_date"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    date: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    leave_type: Mapped[str] = mapped_column(String(24), nullable=False)
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="approved")
    created_at: Mapped[str] = mapped_column(String(48), nullable=False)


class SpecialWorkDay(Base):
    __tablename__ = "special_work_days"
    __table_args__ = (UniqueConstraint("date", name="uq_special_work_date"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    date: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    shift_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("shifts.id", onupdate="CASCADE"), nullable=False
    )
    reason: Mapped[str] = mapped_column(Text, nullable=False)
    overtime_multiplier: Mapped[float] = mapped_column(Float, default=1.5)
    created_at: Mapped[str] = mapped_column(String(48), nullable=False)


class TaskCategory(Base):
    __tablename__ = "task_categories"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    color: Mapped[str] = mapped_column(String(16), default="#2563eb")
    target_daily_minutes: Mapped[int] = mapped_column(Integer, default=60)
    kind: Mapped[str] = mapped_column(String(32), default="custom")


class PersonalTask(Base):
    __tablename__ = "tasks"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    category_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("task_categories.id", onupdate="CASCADE"), nullable=False
    )
    date: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    start_time: Mapped[str] = mapped_column(String(5), nullable=False)
    end_time: Mapped[str] = mapped_column(String(5), nullable=False)
    duration_minutes: Mapped[int] = mapped_column(Integer, nullable=False)
    priority: Mapped[str] = mapped_column(String(16), default="medium")
    reminder_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    status: Mapped[str] = mapped_column(String(24), default="pending")
    actual_minutes: Mapped[int] = mapped_column(Integer, default=0)
    notes: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class GoalMilestone(Base):
    __tablename__ = "goals"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    category_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("task_categories.id", onupdate="CASCADE"), nullable=False
    )
    timeframe: Mapped[str] = mapped_column(String(24), nullable=False)
    target_minutes: Mapped[int] = mapped_column(Integer, nullable=False)
    logged_minutes: Mapped[int] = mapped_column(Integer, default=0)
    start_date: Mapped[str] = mapped_column(String(10), nullable=False)
    end_date: Mapped[str] = mapped_column(String(10), nullable=False)
    status: Mapped[str] = mapped_column(String(24), default="active")
    notes: Mapped[str] = mapped_column(Text, default="")


class FocusSession(Base):
    __tablename__ = "focus_sessions"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    task_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    category_id: Mapped[str] = mapped_column(String(64), nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    date: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    started_at_iso: Mapped[str] = mapped_column(String(48), nullable=False)
    ended_at_iso: Mapped[Optional[str]] = mapped_column(String(48), nullable=True)
    duration_minutes: Mapped[int] = mapped_column(Integer, default=0)
    status: Mapped[str] = mapped_column(String(24), default="running")


class RoutineException(Base):
    __tablename__ = "routine_exceptions"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    date: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    exception_type: Mapped[str] = mapped_column(String(32), nullable=False)
    extra_minutes: Mapped[int] = mapped_column(Integer, default=0)
    notes: Mapped[str] = mapped_column(Text, default="")
    applied_at_iso: Mapped[str] = mapped_column(String(48), nullable=False)


class WeeklyReview(Base):
    __tablename__ = "weekly_reviews"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    week_start_date: Mapped[str] = mapped_column(String(10), nullable=False)
    week_end_date: Mapped[str] = mapped_column(String(10), nullable=False)
    wins: Mapped[str] = mapped_column(Text, nullable=False)
    misses: Mapped[str] = mapped_column(Text, nullable=False)
    next_week_focus: Mapped[str] = mapped_column(Text, nullable=False)
    life_score: Mapped[int] = mapped_column(Integer, default=0)
    created_at_iso: Mapped[str] = mapped_column(String(48), nullable=False)


class PcSystemEvent(Base):
    __tablename__ = "pc_events"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    event_type: Mapped[str] = mapped_column(String(24), nullable=False)
    timestamp_iso: Mapped[str] = mapped_column(String(48), nullable=False, index=True)
    reminder_triggered: Mapped[bool] = mapped_column(Boolean, default=False)
    details: Mapped[str] = mapped_column(Text, nullable=False)


class DailySchedule(Base):
    __tablename__ = "daily_schedules"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    date: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    shift_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    category_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    block_type: Mapped[str] = mapped_column(String(24), nullable=False)
    start_time: Mapped[str] = mapped_column(String(5), nullable=False)
    end_time: Mapped[str] = mapped_column(String(5), nullable=False)
    duration_minutes: Mapped[int] = mapped_column(Integer, nullable=False)
    is_locked: Mapped[bool] = mapped_column(Boolean, default=False)
    is_completed: Mapped[bool] = mapped_column(Boolean, default=False)
    actual_minutes: Mapped[int] = mapped_column(Integer, default=0)
    notes: Mapped[str] = mapped_column(Text, default="")


class SmartAlarm(Base):
    __tablename__ = "alarms"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    title: Mapped[str] = mapped_column(String(160), nullable=False)
    alarm_type: Mapped[str] = mapped_column(String(32), nullable=False)
    time: Mapped[str] = mapped_column(String(5), nullable=False)
    repeat_mode: Mapped[str] = mapped_column(String(16), default="daily")
    weekdays: Mapped[list[int]] = mapped_column(JSON, default=lambda: [0, 1, 2, 3, 4, 5, 6])
    one_time_date: Mapped[Optional[str]] = mapped_column(String(10), nullable=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    sound_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    snoozed_until_iso: Mapped[Optional[str]] = mapped_column(String(48), nullable=True)
    last_triggered_date: Mapped[Optional[str]] = mapped_column(String(10), nullable=True)
    notes: Mapped[str] = mapped_column(Text, default="")


class NotificationLog(Base):
    __tablename__ = "notifications"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    type: Mapped[str] = mapped_column(String(32), nullable=False)
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    message: Mapped[str] = mapped_column(Text, nullable=False)
    severity: Mapped[str] = mapped_column(String(16), default="info")
    created_at_iso: Mapped[str] = mapped_column(String(48), nullable=False, index=True)
    read: Mapped[bool] = mapped_column(Boolean, default=False)
    dismissed: Mapped[bool] = mapped_column(Boolean, default=False)
    source: Mapped[str] = mapped_column(String(64), default="System")


class CommuteRecord(Base):
    __tablename__ = "commute_records"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    date: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    attendance_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("attendance_records.id", ondelete="CASCADE"), nullable=False
    )
    departure_iso: Mapped[str] = mapped_column(String(48), nullable=False)
    duration_minutes: Mapped[int] = mapped_column(Integer, default=60)
    estimated_arrival_iso: Mapped[str] = mapped_column(String(48), nullable=False)
    actual_arrival_iso: Mapped[Optional[str]] = mapped_column(String(48), nullable=True)
    status: Mapped[str] = mapped_column(String(24), default="active")


class ApplicationSetting(Base):
    __tablename__ = "application_settings"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[Any] = mapped_column(JSON, nullable=False)


class ActivityLog(Base):
    __tablename__ = "activity_logs"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    timestamp_iso: Mapped[str] = mapped_column(String(48), nullable=False, index=True)
    action: Mapped[str] = mapped_column(String(64), nullable=False)
    module: Mapped[str] = mapped_column(String(32), nullable=False)
    details: Mapped[str] = mapped_column(Text, nullable=False)
    entity_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)


class ShiftRoutineTemplate(Base):
    __tablename__ = "shift_routine_templates"
    __table_args__ = (UniqueConstraint("shift_code", name="uq_routine_template_shift_code"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    shift_id: Mapped[str] = mapped_column(
        String(64), ForeignKey("shifts.id", onupdate="CASCADE"), nullable=False
    )
    shift_code: Mapped[str] = mapped_column(String(16), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    description: Mapped[str] = mapped_column(Text, default="")
    commute_to_office_minutes: Mapped[int] = mapped_column(Integer, default=60)
    commute_home_minutes: Mapped[int] = mapped_column(Integer, default=60)
    min_sleep_minutes: Mapped[int] = mapped_column(Integer, default=360)
    preferred_sleep_minutes: Mapped[int] = mapped_column(Integer, default=375)
    post_night_recovery_minutes: Mapped[int] = mapped_column(Integer, default=45)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    activities: Mapped[list["RoutineActivity"]] = relationship(
        back_populates="template", cascade="all, delete-orphan"
    )


class RoutineActivity(Base):
    __tablename__ = "routine_activities"
    __table_args__ = (Index("idx_routine_act_tpl_sort", "template_id", "sort_order"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    template_id: Mapped[str] = mapped_column(
        String(64),
        ForeignKey("shift_routine_templates.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    activity_type: Mapped[str] = mapped_column(String(32), nullable=False)
    category_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    duration_minutes: Mapped[int] = mapped_column(Integer, nullable=False)
    priority: Mapped[int] = mapped_column(Integer, default=2)
    placement: Mapped[str] = mapped_column(String(32), nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0)
    is_protected: Mapped[bool] = mapped_column(Boolean, default=False)
    is_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    notes: Mapped[str] = mapped_column(Text, default="")

    template: Mapped["ShiftRoutineTemplate"] = relationship(back_populates="activities")


class GeneratedDailySchedule(Base):
    __tablename__ = "generated_daily_schedules"
    __table_args__ = (Index("idx_gen_sched_date_start", "date", "start_time"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    date: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    end_date: Mapped[str] = mapped_column(String(10), nullable=False)
    spans_next_day: Mapped[bool] = mapped_column(Boolean, default=False)
    source_shift_date: Mapped[Optional[str]] = mapped_column(String(10), nullable=True)
    shift_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    shift_code: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    template_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    schedule_version: Mapped[int] = mapped_column(Integer, default=1)
    activity_type: Mapped[str] = mapped_column(String(32), default="personal")
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    category_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    block_type: Mapped[str] = mapped_column(String(24), nullable=False)
    start_time: Mapped[str] = mapped_column(String(5), nullable=False)
    end_time: Mapped[str] = mapped_column(String(5), nullable=False)
    duration_minutes: Mapped[int] = mapped_column(Integer, nullable=False)
    priority: Mapped[int] = mapped_column(Integer, default=2)
    is_protected: Mapped[bool] = mapped_column(Boolean, default=False)
    is_locked: Mapped[bool] = mapped_column(Boolean, default=False)
    is_completed: Mapped[bool] = mapped_column(Boolean, default=False)
    status: Mapped[str] = mapped_column(String(24), default="scheduled")
    actual_minutes: Mapped[int] = mapped_column(Integer, default=0)
    rescheduled_from: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    notes: Mapped[str] = mapped_column(Text, default="")


class ScheduleException(Base):
    __tablename__ = "schedule_exceptions"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    date: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    exception_type: Mapped[str] = mapped_column(String(32), nullable=False)
    extra_minutes: Mapped[int] = mapped_column(Integer, default=0)
    notes: Mapped[str] = mapped_column(Text, default="")
    applied_at_iso: Mapped[str] = mapped_column(String(48), nullable=False)


class ScheduleReschedulingHistory(Base):
    __tablename__ = "schedule_rescheduling_history"

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    date: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    trigger_type: Mapped[str] = mapped_column(String(32), nullable=False)
    shift_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    summary: Mapped[str] = mapped_column(Text, nullable=False)
    moved_tasks: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    overflow_tasks: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    sleep_minutes_after: Mapped[int] = mapped_column(Integer, default=360)
    created_at_iso: Mapped[str] = mapped_column(String(48), nullable=False, index=True)


class ScheduleVersion(Base):
    __tablename__ = "schedule_versions"
    __table_args__ = (Index("idx_sched_ver_date_num", "date", "version_number"),)

    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    date: Mapped[str] = mapped_column(String(10), nullable=False, index=True)
    version_number: Mapped[int] = mapped_column(Integer, nullable=False)
    shift_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    shift_code: Mapped[Optional[str]] = mapped_column(String(16), nullable=True)
    template_id: Mapped[Optional[str]] = mapped_column(String(64), nullable=True)
    trigger_reason: Mapped[str] = mapped_column(String(128), nullable=False)
    sleep_minutes: Mapped[int] = mapped_column(Integer, default=360)
    available_free_minutes: Mapped[int] = mapped_column(Integer, default=0)
    blocks_json: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    created_at_iso: Mapped[str] = mapped_column(String(48), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)


