from datetime import datetime, timezone
from typing import Any
from sqlalchemy.orm import Session

from models import (
    ActivityLog,
    ApplicationSetting,
    AttendanceCorrection,
    AttendanceRecord,
    BreakRecord,
    CommuteRecord,
    DailySchedule,
    FocusSession,
    GeneratedDailySchedule,
    GoalMilestone,
    Holiday,
    LeaveRecord,
    NotificationLog,
    PcSystemEvent,
    PersonalTask,
    RoutineActivity,
    RoutineException,
    ScheduleException,
    ScheduleReschedulingHistory,
    ScheduleVersion,
    Shift,
    ShiftAssignment,
    ShiftRoutineTemplate,
    SmartAlarm,
    SpecialWorkDay,
    TaskCategory,
    WeeklyReview,
)
from services.attendance_service import dhaka_date_str, parse_iso_utc
from services.routine_planner_service import default_routine_templates


def default_shifts() -> list[dict[str, Any]]:
    return [
        {
            "id": "shift_morning",
            "code": "MORNING",
            "name": "Morning Shift",
            "startTime": "08:15",
            "endTime": "17:15",
            "breakMinutes": 60,
            "expectedNetMinutes": 480,
            "graceMinutes": 10,
            "isOvernight": False,
            "color": "#2563eb",
        },
        {
            "id": "shift_evening",
            "code": "EVENING",
            "name": "Evening Shift",
            "startTime": "14:00",
            "endTime": "22:30",
            "breakMinutes": 30,
            "expectedNetMinutes": 480,
            "graceMinutes": 10,
            "isOvernight": False,
            "color": "#7c3aed",
        },
        {
            "id": "shift_night",
            "code": "NIGHT",
            "name": "Night Shift",
            "startTime": "22:30",
            "endTime": "08:00",
            "breakMinutes": 60,
            "expectedNetMinutes": 510,
            "graceMinutes": 10,
            "isOvernight": True,
            "color": "#0f766e",
        },
    ]


def default_categories() -> list[dict[str, Any]]:
    return [
        {
            "id": "cat_coding",
            "name": "Software Development & Coding",
            "color": "#2563eb",
            "targetDailyMinutes": 120,
            "kind": "coding",
        },
        {
            "id": "cat_ai",
            "name": "AI Engineering & MLOps",
            "color": "#7c3aed",
            "targetDailyMinutes": 60,
            "kind": "ai_mlops",
        },
        {
            "id": "cat_gov",
            "name": "Government Job Preparation",
            "color": "#d97706",
            "targetDailyMinutes": 90,
            "kind": "gov_prep",
        },
        {
            "id": "cat_sleep",
            "name": "Sleep (6h Protected)",
            "color": "#4f46e5",
            "targetDailyMinutes": 360,
            "kind": "sleep",
        },
        {
            "id": "cat_health",
            "name": "Health & Exercise",
            "color": "#059669",
            "targetDailyMinutes": 45,
            "kind": "health",
        },
        {
            "id": "cat_family",
            "name": "Family & Personal",
            "color": "#db2777",
            "targetDailyMinutes": 90,
            "kind": "family",
        },
    ]


def default_settings() -> dict[str, Any]:
    return {
        "userName": "Personal Workspace",
        "timezone": "Asia/Dhaka",
        "theme": "light",
        "defaultShiftId": "shift_morning",
        "commuteMinutes": 60,
        "sleepTargetMinutes": 360,
        "prepMinutes": 45,
        "nightRecoveryMinutes": 60,
        "defaultGraceMinutes": 10,
        "soundAlertsEnabled": True,
        "browserNotificationsEnabled": False,
        "autoBackupEnabled": True,
        "autoScheduleEnabled": True,
        "sleepAlarmProtectionEnabled": True,
        "finePolicy": {
            "isConfigured": False,
            "currency": "BDT",
            "latePerMinuteRate": 0,
            "flatLateAfterMinutes": 0,
            "flatLateAmount": 0,
            "missingCheckInPenalty": 0,
            "missingCheckOutPenalty": 0,
            "deficitPerHourRate": 0,
            "absentDayPenalty": 0,
        },
        "overtimePolicy": {
            "enabled": True,
            "minThresholdMinutes": 15,
            "weekendMultiplier": 1.5,
            "holidayMultiplier": 2.0,
        },
        "hasSampleData": False,
    }


def ensure_seed_defaults(db: Session) -> None:
    if db.query(Shift).count() == 0:
        for s in default_shifts():
            db.add(
                Shift(
                    id=s["id"],
                    code=s["code"],
                    name=s["name"],
                    start_time=s["startTime"],
                    end_time=s["endTime"],
                    break_minutes=s["breakMinutes"],
                    expected_net_minutes=s["expectedNetMinutes"],
                    grace_minutes=s["graceMinutes"],
                    is_overnight=s["isOvernight"],
                    color=s["color"],
                )
            )
    if db.query(TaskCategory).count() == 0:
        for c in default_categories():
            db.add(
                TaskCategory(
                    id=c["id"],
                    name=c["name"],
                    color=c["color"],
                    target_daily_minutes=c["targetDailyMinutes"],
                    kind=c["kind"],
                )
            )
    if db.query(ShiftRoutineTemplate).count() == 0:
        for tpl in default_routine_templates():
            db.add(
                ShiftRoutineTemplate(
                    id=tpl["id"],
                    shift_id=tpl["shiftId"],
                    shift_code=tpl["shiftCode"],
                    name=tpl["name"],
                    description=tpl["description"],
                    commute_to_office_minutes=tpl["commuteToOfficeMinutes"],
                    commute_home_minutes=tpl["commuteHomeMinutes"],
                    min_sleep_minutes=tpl["minSleepMinutes"],
                    preferred_sleep_minutes=tpl["preferredSleepMinutes"],
                    post_night_recovery_minutes=tpl["postNightRecoveryMinutes"],
                    is_active=tpl["isActive"],
                )
            )
            db.flush()
            for act in tpl["activities"]:
                db.add(
                    RoutineActivity(
                        id=act["id"],
                        template_id=tpl["id"],
                        title=act["title"],
                        activity_type=act["activityType"],
                        category_id=act.get("categoryId"),
                        duration_minutes=act["durationMinutes"],
                        priority=act["priority"],
                        placement=act["placement"],
                        sort_order=act["sortOrder"],
                        is_protected=act["isProtected"],
                        is_enabled=act["isEnabled"],
                        notes=act.get("notes", ""),
                    )
                )
    if not db.get(ApplicationSetting, "settings"):
        db.add(ApplicationSetting(key="settings", value=default_settings()))
    if not db.get(ApplicationSetting, "weekendSettings"):
        db.add(ApplicationSetting(key="weekendSettings", value={"weekdays": [5, 6]}))
    now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    if not db.get(ApplicationSetting, "lastUpdatedIso"):
        db.add(ApplicationSetting(key="lastUpdatedIso", value=now_iso))
    if not db.get(ApplicationSetting, "lastHeartbeatIso"):
        db.add(ApplicationSetting(key="lastHeartbeatIso", value=now_iso))
    db.commit()


def _dt_to_iso(dt: datetime | str | None) -> str:
    if dt is None:
        return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
    if isinstance(dt, str):
        return dt
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def serialize_store(db: Session) -> dict[str, Any]:
    ensure_seed_defaults(db)

    def get_setting(key: str, fallback: Any) -> Any:
        row = db.get(ApplicationSetting, key)
        return row.value if row else fallback

    return {
        "version": 3,
        "lastUpdatedIso": get_setting("lastUpdatedIso", _dt_to_iso(None)),
        "lastHeartbeatIso": get_setting("lastHeartbeatIso", _dt_to_iso(None)),
        "shifts": [
            {
                "id": s.id,
                "code": s.code,
                "name": s.name,
                "startTime": s.start_time,
                "endTime": s.end_time,
                "breakMinutes": s.break_minutes,
                "expectedNetMinutes": s.expected_net_minutes,
                "graceMinutes": s.grace_minutes,
                "isOvernight": s.is_overnight,
                "color": s.color,
            }
            for s in db.query(Shift).all()
        ],
        "shiftAssignments": [
            {
                "id": a.id,
                "date": a.date,
                "shiftId": a.shift_id,
                "effectiveDate": a.effective_date,
                "changedFromShiftId": a.changed_from_shift_id,
                "changeReason": a.change_reason,
                "notes": a.notes,
                "updatedAt": _dt_to_iso(a.updated_at),
            }
            for a in db.query(ShiftAssignment).order_by(ShiftAssignment.date.asc()).all()
        ],
        "shiftRoutineTemplates": [
            {
                "id": t.id,
                "shiftId": t.shift_id,
                "shiftCode": t.shift_code,
                "name": t.name,
                "description": t.description,
                "commuteToOfficeMinutes": t.commute_to_office_minutes,
                "commuteHomeMinutes": t.commute_home_minutes,
                "minSleepMinutes": t.min_sleep_minutes,
                "preferredSleepMinutes": t.preferred_sleep_minutes,
                "postNightRecoveryMinutes": t.post_night_recovery_minutes,
                "isActive": t.is_active,
                "updatedAt": _dt_to_iso(t.updated_at),
                "activities": [
                    {
                        "id": act.id,
                        "templateId": act.template_id,
                        "title": act.title,
                        "activityType": act.activity_type,
                        "categoryId": act.category_id,
                        "durationMinutes": act.duration_minutes,
                        "priority": act.priority,
                        "placement": act.placement,
                        "sortOrder": act.sort_order,
                        "isProtected": act.is_protected,
                        "isEnabled": act.is_enabled,
                        "notes": act.notes,
                    }
                    for act in sorted(t.activities, key=lambda x: x.sort_order)
                ],
            }
            for t in db.query(ShiftRoutineTemplate).all()
        ],
        "attendanceRecords": [
            {
                "id": r.id,
                "date": r.date,
                "shiftId": r.shift_id,
                "scheduledStartIso": r.scheduled_start_iso,
                "scheduledEndIso": r.scheduled_end_iso,
                "checkInIso": r.check_in_iso,
                "checkOutIso": r.check_out_iso,
                "status": r.status,
                "lateMinutes": r.late_minutes,
                "earlyDepartureMinutes": r.early_departure_minutes,
                "breakMinutes": r.break_minutes,
                "grossMinutes": r.gross_minutes,
                "netWorkingMinutes": r.net_working_minutes,
                "expectedNetMinutes": r.expected_net_minutes,
                "overtimeMinutes": r.overtime_minutes,
                "deficitMinutes": r.deficit_minutes,
                "isFinalized": r.is_finalized,
                "hasCorrections": r.has_corrections,
                "dailyConfirmed": r.daily_confirmed,
                "notes": r.notes,
                "createdAt": _dt_to_iso(r.created_at),
                "updatedAt": _dt_to_iso(r.updated_at),
            }
            for r in db.query(AttendanceRecord).order_by(AttendanceRecord.date.desc()).all()
        ],
        "breakRecords": [
            {
                "id": b.id,
                "attendanceId": b.attendance_id,
                "date": b.date,
                "startIso": b.start_iso,
                "endIso": b.end_iso,
                "durationMinutes": b.duration_minutes,
                "label": b.label,
            }
            for b in db.query(BreakRecord).order_by(BreakRecord.start_iso.desc()).all()
        ],
        "attendanceCorrections": [
            {
                "id": c.id,
                "attendanceId": c.attendance_id,
                "date": c.date,
                "field": c.field,
                "originalValue": c.original_value,
                "correctedValue": c.corrected_value,
                "reason": c.reason,
                "approvalStatus": c.approval_status,
                "reviewedAt": c.reviewed_at,
                "correctedAt": _dt_to_iso(c.corrected_at),
            }
            for c in db.query(AttendanceCorrection)
            .order_by(AttendanceCorrection.corrected_at.desc())
            .all()
        ],
        "holidays": [
            {
                "id": h.id,
                "date": h.date,
                "name": h.name,
                "type": h.type,
                "reminderEnabled": h.reminder_enabled,
                "notes": h.notes,
            }
            for h in db.query(Holiday).order_by(Holiday.date.asc()).all()
        ],
        "leaveRecords": [
            {
                "id": l.id,
                "date": l.date,
                "leaveType": l.leave_type,
                "reason": l.reason,
                "status": l.status,
                "createdAt": l.created_at,
            }
            for l in db.query(LeaveRecord).order_by(LeaveRecord.date.desc()).all()
        ],
        "specialWorkDays": [
            {
                "id": sw.id,
                "date": sw.date,
                "shiftId": sw.shift_id,
                "reason": sw.reason,
                "overtimeMultiplier": sw.overtime_multiplier,
                "createdAt": sw.created_at,
            }
            for sw in db.query(SpecialWorkDay).order_by(SpecialWorkDay.date.desc()).all()
        ],
        "weekendSettings": get_setting("weekendSettings", {"weekdays": [5, 6]}),
        "taskCategories": [
            {
                "id": c.id,
                "name": c.name,
                "color": c.color,
                "targetDailyMinutes": c.target_daily_minutes,
                "kind": c.kind,
            }
            for c in db.query(TaskCategory).all()
        ],
        "tasks": [
            {
                "id": t.id,
                "title": t.title,
                "categoryId": t.category_id,
                "date": t.date,
                "startTime": t.start_time,
                "endTime": t.end_time,
                "durationMinutes": t.duration_minutes,
                "priority": t.priority,
                "reminderEnabled": t.reminder_enabled,
                "status": t.status,
                "actualMinutes": t.actual_minutes,
                "notes": t.notes,
                "createdAt": _dt_to_iso(t.created_at),
                "updatedAt": _dt_to_iso(t.updated_at),
            }
            for t in db.query(PersonalTask)
            .order_by(PersonalTask.date.desc(), PersonalTask.start_time.asc())
            .all()
        ],
        "goals": [
            {
                "id": g.id,
                "title": g.title,
                "categoryId": g.category_id,
                "timeframe": g.timeframe,
                "targetMinutes": g.target_minutes,
                "loggedMinutes": g.logged_minutes,
                "startDate": g.start_date,
                "endDate": g.end_date,
                "status": g.status,
                "notes": g.notes,
            }
            for g in db.query(GoalMilestone).all()
        ],
        "focusSessions": [
            {
                "id": f.id,
                "taskId": f.task_id,
                "categoryId": f.category_id,
                "title": f.title,
                "date": f.date,
                "startedAtIso": f.started_at_iso,
                "endedAtIso": f.ended_at_iso,
                "durationMinutes": f.duration_minutes,
                "status": f.status,
            }
            for f in db.query(FocusSession).order_by(FocusSession.started_at_iso.desc()).all()
        ],
        "routineExceptions": [
            {
                "id": ex.id,
                "date": ex.date,
                "exceptionType": ex.exception_type,
                "extraMinutes": ex.extra_minutes,
                "notes": ex.notes,
                "appliedAtIso": ex.applied_at_iso,
            }
            for ex in (
                db.query(ScheduleException).order_by(ScheduleException.applied_at_iso.desc()).all()
                or db.query(RoutineException).order_by(RoutineException.applied_at_iso.desc()).all()
            )
        ],
        "reschedulingHistory": [
            {
                "id": rh.id,
                "date": rh.date,
                "triggerType": rh.trigger_type,
                "shiftId": rh.shift_id,
                "summary": rh.summary,
                "movedTasks": rh.moved_tasks or [],
                "overflowTasks": rh.overflow_tasks or [],
                "sleepMinutesAfter": rh.sleep_minutes_after,
                "createdAtIso": rh.created_at_iso,
            }
            for rh in db.query(ScheduleReschedulingHistory)
            .order_by(ScheduleReschedulingHistory.created_at_iso.desc())
            .limit(100)
            .all()
        ],
        "weeklyReviews": [
            {
                "id": rv.id,
                "weekStartDate": rv.week_start_date,
                "weekEndDate": rv.week_end_date,
                "wins": rv.wins,
                "misses": rv.misses,
                "nextWeekFocus": rv.next_week_focus,
                "lifeScore": rv.life_score,
                "createdAtIso": rv.created_at_iso,
            }
            for rv in db.query(WeeklyReview).order_by(WeeklyReview.created_at_iso.desc()).all()
        ],
        "pcEvents": [
            {
                "id": ev.id,
                "eventType": ev.event_type,
                "timestampIso": ev.timestamp_iso,
                "reminderTriggered": ev.reminder_triggered,
                "details": ev.details,
            }
            for ev in db.query(PcSystemEvent)
            .order_by(PcSystemEvent.timestamp_iso.desc())
            .limit(100)
            .all()
        ],
        "dailySchedules": (
            [
                {
                    "id": b.id,
                    "date": b.date,
                    "endDate": b.end_date,
                    "spansNextDay": b.spans_next_day,
                    "sourceShiftDate": b.source_shift_date,
                    "shiftId": b.shift_id,
                    "shiftCode": b.shift_code,
                    "templateId": b.template_id,
                    "scheduleVersion": b.schedule_version,
                    "activityType": b.activity_type,
                    "title": b.title,
                    "categoryId": b.category_id,
                    "blockType": b.block_type,
                    "startTime": b.start_time,
                    "endTime": b.end_time,
                    "durationMinutes": b.duration_minutes,
                    "priority": b.priority,
                    "isProtected": b.is_protected,
                    "isLocked": b.is_locked,
                    "isCompleted": b.is_completed,
                    "status": b.status,
                    "actualMinutes": b.actual_minutes,
                    "rescheduledFrom": b.rescheduled_from,
                    "notes": b.notes,
                }
                for b in db.query(GeneratedDailySchedule)
                .order_by(GeneratedDailySchedule.date.desc(), GeneratedDailySchedule.start_time.asc())
                .all()
            ]
            or [
                {
                    "id": b.id,
                    "date": b.date,
                    "shiftId": b.shift_id,
                    "title": b.title,
                    "categoryId": b.category_id,
                    "blockType": b.block_type,
                    "startTime": b.start_time,
                    "endTime": b.end_time,
                    "durationMinutes": b.duration_minutes,
                    "isLocked": b.is_locked,
                    "isCompleted": b.is_completed,
                    "actualMinutes": b.actual_minutes,
                    "notes": b.notes,
                }
                for b in db.query(DailySchedule)
                .order_by(DailySchedule.date.desc(), DailySchedule.start_time.asc())
                .all()
            ]
        ),
        "scheduleVersions": [
            {
                "id": sv.id,
                "date": sv.date,
                "versionNumber": sv.version_number,
                "shiftId": sv.shift_id,
                "shiftCode": sv.shift_code,
                "templateId": sv.template_id,
                "triggerReason": sv.trigger_reason,
                "sleepMinutes": sv.sleep_minutes,
                "availableFreeMinutes": sv.available_free_minutes,
                "blocks": sv.blocks_json or [],
                "createdAtIso": sv.created_at_iso,
                "isActive": sv.is_active,
            }
            for sv in db.query(ScheduleVersion)
            .order_by(ScheduleVersion.date.desc(), ScheduleVersion.version_number.desc())
            .limit(120)
            .all()
        ],
        "alarms": [
            {
                "id": a.id,
                "title": a.title,
                "alarmType": a.alarm_type,
                "time": a.time,
                "repeatMode": a.repeat_mode,
                "weekdays": a.weekdays,
                "oneTimeDate": a.one_time_date,
                "enabled": a.enabled,
                "soundEnabled": a.sound_enabled,
                "snoozedUntilIso": a.snoozed_until_iso,
                "lastTriggeredDate": a.last_triggered_date,
                "notes": a.notes,
            }
            for a in db.query(SmartAlarm).order_by(SmartAlarm.time.asc()).all()
        ],
        "notifications": [
            {
                "id": n.id,
                "type": n.type,
                "title": n.title,
                "message": n.message,
                "severity": n.severity,
                "createdAtIso": n.created_at_iso,
                "read": n.read,
                "dismissed": n.dismissed,
                "source": n.source,
            }
            for n in db.query(NotificationLog)
            .order_by(NotificationLog.created_at_iso.desc())
            .limit(150)
            .all()
        ],
        "commuteRecords": [
            {
                "id": c.id,
                "date": c.date,
                "attendanceId": c.attendance_id,
                "departureIso": c.departure_iso,
                "durationMinutes": c.duration_minutes,
                "estimatedArrivalIso": c.estimated_arrival_iso,
                "actualArrivalIso": c.actual_arrival_iso,
                "status": c.status,
            }
            for c in db.query(CommuteRecord).order_by(CommuteRecord.departure_iso.desc()).all()
        ],
        "settings": get_setting("settings", default_settings()),
        "activityLogs": [
            {
                "id": l.id,
                "timestampIso": l.timestamp_iso,
                "action": l.action,
                "module": l.module,
                "details": l.details,
                "entityId": l.entity_id,
            }
            for l in db.query(ActivityLog)
            .order_by(ActivityLog.timestamp_iso.desc())
            .limit(300)
            .all()
        ],
    }


def apply_store_snapshot(db: Session, store: dict[str, Any]) -> None:
    for tbl in [
        CommuteRecord,
        BreakRecord,
        AttendanceCorrection,
        SpecialWorkDay,
        ShiftAssignment,
        RoutineActivity,
        ShiftRoutineTemplate,
        AttendanceRecord,
        Holiday,
        LeaveRecord,
        PersonalTask,
        GoalMilestone,
        FocusSession,
        ScheduleException,
        RoutineException,
        ScheduleReschedulingHistory,
        WeeklyReview,
        PcSystemEvent,
        ScheduleVersion,
        GeneratedDailySchedule,
        DailySchedule,
        SmartAlarm,
        NotificationLog,
        ActivityLog,
        TaskCategory,
        Shift,
    ]:
        db.query(tbl).delete()
    db.flush()

    for s in store.get("shifts", default_shifts()):
        db.add(
            Shift(
                id=s["id"],
                code=s["code"],
                name=s["name"],
                start_time=s["startTime"],
                end_time=s["endTime"],
                break_minutes=s["breakMinutes"],
                expected_net_minutes=s["expectedNetMinutes"],
                grace_minutes=s["graceMinutes"],
                is_overnight=bool(s.get("isOvernight", False)),
                color=s.get("color", "#2563eb"),
            )
        )
    db.flush()

    for tpl in store.get("shiftRoutineTemplates") or default_routine_templates():
        db.add(
            ShiftRoutineTemplate(
                id=tpl["id"],
                shift_id=tpl["shiftId"],
                shift_code=tpl["shiftCode"],
                name=tpl["name"],
                description=tpl.get("description") or "",
                commute_to_office_minutes=int(tpl.get("commuteToOfficeMinutes", 60)),
                commute_home_minutes=int(tpl.get("commuteHomeMinutes", 60)),
                min_sleep_minutes=max(360, int(tpl.get("minSleepMinutes", 360))),
                preferred_sleep_minutes=max(360, int(tpl.get("preferredSleepMinutes", 375))),
                post_night_recovery_minutes=int(tpl.get("postNightRecoveryMinutes", 45)),
                is_active=bool(tpl.get("isActive", True)),
                updated_at=parse_iso_utc(tpl.get("updatedAt") or _dt_to_iso(None)),
            )
        )
        db.flush()
        for idx, act in enumerate(tpl.get("activities", [])):
            db.add(
                RoutineActivity(
                    id=act["id"],
                    template_id=tpl["id"],
                    title=act["title"],
                    activity_type=act["activityType"],
                    category_id=act.get("categoryId"),
                    duration_minutes=int(act["durationMinutes"]),
                    priority=int(act.get("priority", 2)),
                    placement=act["placement"],
                    sort_order=int(act.get("sortOrder", idx + 1)),
                    is_protected=bool(act.get("isProtected", False)),
                    is_enabled=bool(act.get("isEnabled", True)),
                    notes=act.get("notes") or "",
                )
            )
    db.flush()

    for a in store.get("shiftAssignments", []):
        db.add(
            ShiftAssignment(
                id=a["id"],
                date=a["date"],
                shift_id=a["shiftId"],
                effective_date=a.get("effectiveDate"),
                changed_from_shift_id=a.get("changedFromShiftId"),
                change_reason=a.get("changeReason"),
                notes=a.get("notes") or "",
                updated_at=parse_iso_utc(a.get("updatedAt") or _dt_to_iso(None)),
            )
        )

    att_ids = set()
    for r in store.get("attendanceRecords", []):
        att_ids.add(r["id"])
        db.add(
            AttendanceRecord(
                id=r["id"],
                date=r["date"],
                shift_id=r["shiftId"],
                scheduled_start_iso=r["scheduledStartIso"],
                scheduled_end_iso=r["scheduledEndIso"],
                check_in_iso=r.get("checkInIso"),
                check_out_iso=r.get("checkOutIso"),
                status=r["status"],
                late_minutes=r.get("lateMinutes", 0),
                early_departure_minutes=r.get("earlyDepartureMinutes", 0),
                break_minutes=r.get("breakMinutes", 0),
                gross_minutes=r.get("grossMinutes", 0),
                net_working_minutes=r.get("netWorkingMinutes", 0),
                expected_net_minutes=r.get("expectedNetMinutes", 480),
                overtime_minutes=r.get("overtimeMinutes", 0),
                deficit_minutes=r.get("deficitMinutes", 0),
                is_finalized=bool(r.get("isFinalized", False)),
                has_corrections=bool(r.get("hasCorrections", False)),
                daily_confirmed=bool(r.get("dailyConfirmed", False)),
                notes=r.get("notes") or "",
                created_at=parse_iso_utc(r.get("createdAt") or _dt_to_iso(None)),
                updated_at=parse_iso_utc(r.get("updatedAt") or _dt_to_iso(None)),
            )
        )
    db.flush()

    for b in store.get("breakRecords", []):
        if b["attendanceId"] in att_ids:
            db.add(
                BreakRecord(
                    id=b["id"],
                    attendance_id=b["attendanceId"],
                    date=b["date"],
                    start_iso=b["startIso"],
                    end_iso=b.get("endIso"),
                    duration_minutes=b.get("durationMinutes", 0),
                    label=b.get("label", "Office Break"),
                )
            )

    for c in store.get("attendanceCorrections", []):
        if c["attendanceId"] in att_ids:
            db.add(
                AttendanceCorrection(
                    id=c["id"],
                    attendance_id=c["attendanceId"],
                    date=c["date"],
                    field=c["field"],
                    original_value=c["originalValue"],
                    corrected_value=c["correctedValue"],
                    reason=c["reason"],
                    approval_status=c.get("approvalStatus", "approved"),
                    reviewed_at=c.get("reviewedAt"),
                    corrected_at=parse_iso_utc(c.get("correctedAt") or _dt_to_iso(None)),
                )
            )

    for h in store.get("holidays", []):
        db.add(
            Holiday(
                id=h["id"],
                date=h["date"],
                name=h["name"],
                type=h.get("type", "public"),
                reminder_enabled=bool(h.get("reminderEnabled", True)),
                notes=h.get("notes") or "",
            )
        )

    for l in store.get("leaveRecords", []):
        db.add(
            LeaveRecord(
                id=l["id"],
                date=l["date"],
                leave_type=l["leaveType"],
                reason=l["reason"],
                status=l.get("status", "approved"),
                created_at=l.get("createdAt") or _dt_to_iso(None),
            )
        )

    for sw in store.get("specialWorkDays", []):
        db.add(
            SpecialWorkDay(
                id=sw["id"],
                date=sw["date"],
                shift_id=sw["shiftId"],
                reason=sw["reason"],
                overtime_multiplier=float(sw.get("overtimeMultiplier", 1.5)),
                created_at=sw.get("createdAt") or _dt_to_iso(None),
            )
        )

    for c in store.get("taskCategories", default_categories()):
        db.add(
            TaskCategory(
                id=c["id"],
                name=c["name"],
                color=c.get("color", "#2563eb"),
                target_daily_minutes=c.get("targetDailyMinutes", 60),
                kind=c.get("kind", "custom"),
            )
        )
    db.flush()

    for t in store.get("tasks", []):
        db.add(
            PersonalTask(
                id=t["id"],
                title=t["title"],
                category_id=t["categoryId"],
                date=t["date"],
                start_time=t["startTime"],
                end_time=t["endTime"],
                duration_minutes=t["durationMinutes"],
                priority=t.get("priority", "medium"),
                reminder_enabled=bool(t.get("reminderEnabled", True)),
                status=t.get("status", "pending"),
                actual_minutes=t.get("actualMinutes", 0),
                notes=t.get("notes") or "",
                created_at=parse_iso_utc(t.get("createdAt") or _dt_to_iso(None)),
                updated_at=parse_iso_utc(t.get("updatedAt") or _dt_to_iso(None)),
            )
        )

    for g in store.get("goals", []):
        db.add(
            GoalMilestone(
                id=g["id"],
                title=g["title"],
                category_id=g["categoryId"],
                timeframe=g["timeframe"],
                target_minutes=g["targetMinutes"],
                logged_minutes=g.get("loggedMinutes", 0),
                start_date=g["startDate"],
                end_date=g["endDate"],
                status=g.get("status", "active"),
                notes=g.get("notes") or "",
            )
        )

    for f in store.get("focusSessions", []):
        db.add(
            FocusSession(
                id=f["id"],
                task_id=f.get("taskId"),
                category_id=f["categoryId"],
                title=f["title"],
                date=f["date"],
                started_at_iso=f["startedAtIso"],
                ended_at_iso=f.get("endedAtIso"),
                duration_minutes=f.get("durationMinutes", 0),
                status=f.get("status", "completed"),
            )
        )

    for ex in store.get("routineExceptions", []):
        db.add(
            RoutineException(
                id=ex["id"],
                date=ex["date"],
                exception_type=ex["exceptionType"],
                extra_minutes=ex.get("extraMinutes", 0),
                notes=ex.get("notes") or "",
                applied_at_iso=ex["appliedAtIso"],
            )
        )
        db.add(
            ScheduleException(
                id=ex["id"],
                date=ex["date"],
                exception_type=ex["exceptionType"],
                extra_minutes=ex.get("extraMinutes", 0),
                notes=ex.get("notes") or "",
                applied_at_iso=ex["appliedAtIso"],
            )
        )

    for rh in store.get("reschedulingHistory", [])[:100]:
        db.add(
            ScheduleReschedulingHistory(
                id=rh["id"],
                date=rh["date"],
                trigger_type=rh["triggerType"],
                shift_id=rh.get("shiftId"),
                summary=rh["summary"],
                moved_tasks=rh.get("movedTasks", []),
                overflow_tasks=rh.get("overflowTasks", []),
                sleep_minutes_after=int(rh.get("sleepMinutesAfter", 360)),
                created_at_iso=rh["createdAtIso"],
            )
        )

    for rv in store.get("weeklyReviews", []):
        db.add(
            WeeklyReview(
                id=rv["id"],
                week_start_date=rv["weekStartDate"],
                week_end_date=rv["weekEndDate"],
                wins=rv["wins"],
                misses=rv["misses"],
                next_week_focus=rv["nextWeekFocus"],
                life_score=rv.get("lifeScore", 0),
                created_at_iso=rv["createdAtIso"],
            )
        )

    for ev in store.get("pcEvents", [])[:100]:
        db.add(
            PcSystemEvent(
                id=ev["id"],
                event_type=ev["eventType"],
                timestamp_iso=ev["timestampIso"],
                reminder_triggered=bool(ev.get("reminderTriggered", False)),
                details=ev["details"],
            )
        )

    for b in store.get("dailySchedules", []):
        db.add(
            DailySchedule(
                id=b["id"],
                date=b["date"],
                shift_id=b.get("shiftId"),
                title=b["title"],
                category_id=b.get("categoryId"),
                block_type=b["blockType"],
                start_time=b["startTime"],
                end_time=b["endTime"],
                duration_minutes=b["durationMinutes"],
                is_locked=bool(b.get("isLocked", False)),
                is_completed=bool(b.get("isCompleted", False)),
                actual_minutes=b.get("actualMinutes", 0),
                notes=b.get("notes") or "",
            )
        )
        db.add(
            GeneratedDailySchedule(
                id=b["id"],
                date=b["date"],
                end_date=b.get("endDate") or b["date"],
                spans_next_day=bool(b.get("spansNextDay", False)),
                source_shift_date=b.get("sourceShiftDate"),
                shift_id=b.get("shiftId"),
                shift_code=b.get("shiftCode"),
                template_id=b.get("templateId"),
                schedule_version=int(b.get("scheduleVersion", 1)),
                activity_type=b.get("activityType") or "personal",
                title=b["title"],
                category_id=b.get("categoryId"),
                block_type=b["blockType"],
                start_time=b["startTime"],
                end_time=b["endTime"],
                duration_minutes=b["durationMinutes"],
                priority=int(b.get("priority", 2)),
                is_protected=bool(b.get("isProtected", False)),
                is_locked=bool(b.get("isLocked", False)),
                is_completed=bool(b.get("isCompleted", False)),
                status=b.get("status") or ("completed" if b.get("isCompleted") else "scheduled"),
                actual_minutes=b.get("actualMinutes", 0),
                rescheduled_from=b.get("rescheduledFrom"),
                notes=b.get("notes") or "",
            )
        )

    for sv in store.get("scheduleVersions", [])[:120]:
        db.add(
            ScheduleVersion(
                id=sv["id"],
                date=sv["date"],
                version_number=int(sv["versionNumber"]),
                shift_id=sv.get("shiftId"),
                shift_code=sv.get("shiftCode"),
                template_id=sv.get("templateId"),
                trigger_reason=sv["triggerReason"],
                sleep_minutes=int(sv.get("sleepMinutes", 360)),
                available_free_minutes=int(sv.get("availableFreeMinutes", 0)),
                blocks_json=sv.get("blocks", []),
                created_at_iso=sv["createdAtIso"],
                is_active=bool(sv.get("isActive", True)),
            )
        )

    for a in store.get("alarms", []):
        db.add(
            SmartAlarm(
                id=a["id"],
                title=a["title"],
                alarm_type=a["alarmType"],
                time=a["time"],
                repeat_mode=a.get("repeatMode", "daily"),
                weekdays=a.get("weekdays", [0, 1, 2, 3, 4, 5, 6]),
                one_time_date=a.get("oneTimeDate"),
                enabled=bool(a.get("enabled", True)),
                sound_enabled=bool(a.get("soundEnabled", True)),
                snoozed_until_iso=a.get("snoozedUntilIso"),
                last_triggered_date=a.get("lastTriggeredDate"),
                notes=a.get("notes") or "",
            )
        )

    for n in store.get("notifications", [])[:150]:
        db.add(
            NotificationLog(
                id=n["id"],
                type=n["type"],
                title=n["title"],
                message=n["message"],
                severity=n.get("severity", "info"),
                created_at_iso=n["createdAtIso"],
                read=bool(n.get("read", False)),
                dismissed=bool(n.get("dismissed", False)),
                source=n.get("source", "System"),
            )
        )

    for cm in store.get("commuteRecords", []):
        if cm["attendanceId"] in att_ids:
            db.add(
                CommuteRecord(
                    id=cm["id"],
                    date=cm["date"],
                    attendance_id=cm["attendanceId"],
                    departure_iso=cm["departureIso"],
                    duration_minutes=cm.get("durationMinutes", 60),
                    estimated_arrival_iso=cm["estimatedArrivalIso"],
                    actual_arrival_iso=cm.get("actualArrivalIso"),
                    status=cm.get("status", "active"),
                )
            )

    for l in store.get("activityLogs", [])[:300]:
        db.add(
            ActivityLog(
                id=l["id"],
                timestamp_iso=l["timestampIso"],
                action=l["action"],
                module=l["module"],
                details=l["details"],
                entity_id=l.get("entityId"),
            )
        )

    now_iso = _dt_to_iso(None)
    for k, v in [
        ("settings", store.get("settings", default_settings())),
        ("weekendSettings", store.get("weekendSettings", {"weekdays": [5, 6]})),
        ("lastUpdatedIso", now_iso),
        ("lastHeartbeatIso", now_iso),
    ]:
        existing = db.get(ApplicationSetting, k)
        if existing:
            existing.value = v
        else:
            db.add(ApplicationSetting(key=k, value=v))

    db.commit()
