import json
import os
import platform
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from io import BytesIO
from pathlib import Path
from typing import Any, Optional

import pandas as pd
from apscheduler.schedulers.background import BackgroundScheduler
from dotenv import load_dotenv
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from sqlalchemy.orm import Session

from database import SessionLocal, engine, get_db
from models import (
    ActivityLog,
    ApplicationSetting,
    AttendanceCorrection,
    AttendanceRecord,
    Base,
    BreakRecord,
    CommuteRecord,
    GoalMilestone,
    Holiday,
    LeaveRecord,
    NotificationLog,
    PcSystemEvent,
    PersonalTask,
    Shift,
    ShiftAssignment,
    SmartAlarm,
    SpecialWorkDay,
)
from services.attendance_service import (
    DHAKA_TZ,
    calculate_attendance_metrics,
    dhaka_date_str,
    minutes_between_iso,
    now_dhaka,
)
from services.routine_planner_service import (
    MIN_PROTECTED_SLEEP_MINUTES,
    apply_versioned_schedule_plan,
    check_alarm_sleep_protection,
    default_routine_templates,
    evaluate_autonomous_routine_state,
    generate_shift_based_daily_plan,
    resolve_day_plan_for_store,
    smart_reschedule_store_tasks,
)
from services.store_serializer import (
    apply_store_snapshot,
    default_settings,
    ensure_seed_defaults,
    serialize_store,
)
from services.notification_service import (
    process_offline_notification_queue_backend,
    queue_or_send_notification_backend,
)

load_dotenv()

BACKUP_DIR = Path(os.getenv("LIFESYNC_BACKUP_DIR", "./backups")).resolve()
BACKUP_DIR.mkdir(parents=True, exist_ok=True)


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:10]}"


def _utc_iso(dt: Optional[datetime] = None) -> str:
    target = dt or datetime.now(timezone.utc)
    return target.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def send_windows_toast(title: str, message: str) -> None:
    if platform.system() != "Windows":
        return
    try:
        from winotify import Notification, audio

        toast = Notification(app_id="LifeSync", title=title, msg=message, duration="short")
        toast.set_audio(audio.Default, loop=False)
        toast.show()
    except Exception as exc:
        print(f"Windows Toast skipped: {exc}")


def check_attendance_guardian_job(session_factory=SessionLocal) -> int:
    now_local = now_dhaka()
    today_str = now_local.strftime("%Y-%m-%d")
    hhmm = now_local.strftime("%H:%M")
    now_iso = _utc_iso()
    fired = 0

    with session_factory() as db:
        ensure_seed_defaults(db)
        store_snap = serialize_store(db)
        protect_sleep = store_snap.get("settings", {}).get("sleepAlarmProtectionEnabled", True)
        alarms = db.query(SmartAlarm).filter(SmartAlarm.enabled.is_(True)).all()
        for alm in alarms:
            if alm.time == hhmm and alm.last_triggered_date != today_str:
                if protect_sleep:
                    blocked, _ = check_alarm_sleep_protection(
                        alm.time, alm.alarm_type, today_str, store_snap.get("dailySchedules", [])
                    )
                    if blocked:
                        continue
                alm.last_triggered_date = today_str
                alm.snoozed_until_iso = None
                db.add(
                    NotificationLog(
                        id=_uid("notif"),
                        type=alm.alarm_type,
                        title=f"LifeSync Alarm: {alm.title}",
                        message=alm.notes or f"Scheduled for {alm.time} Asia/Dhaka",
                        severity="info",
                        created_at_iso=now_iso,
                        source="Windows APScheduler Guardian",
                    )
                )
                send_windows_toast(alm.title, alm.notes or f"Scheduled at {alm.time}")
                fired += 1
        db.commit()
    return fired


def reconcile_missed_alarms_on_startup(session_factory=SessionLocal) -> int:
    now_local = now_dhaka()
    today_str = now_local.strftime("%Y-%m-%d")
    hhmm = now_local.strftime("%H:%M")
    now_iso = _utc_iso()
    reconciled = 0

    with session_factory() as db:
        ensure_seed_defaults(db)
        alarms = db.query(SmartAlarm).filter(SmartAlarm.enabled.is_(True)).all()
        for alm in alarms:
            if alm.time < hhmm and alm.last_triggered_date != today_str:
                alm.last_triggered_date = today_str
                db.add(
                    NotificationLog(
                        id=_uid("notif_missed"),
                        type=alm.alarm_type,
                        title=f"Missed Reminder Reconciled: {alm.title}",
                        message=f"Scheduled for {alm.time} Asia/Dhaka while PC or backend was inactive.",
                        severity="warning",
                        created_at_iso=now_iso,
                        source="Startup Reconciliation",
                    )
                )
                reconciled += 1
        db.commit()
    return reconciled


def process_notification_queue_job(session_factory=SessionLocal) -> int:
    with session_factory() as db:
        store = serialize_store(db)
        queue = store.get("notificationQueue", [])
        has_actionable = any(
            item.get("status") in ["pending", "queued_offline"]
            or (item.get("status") == "failed" and item.get("retryCount", 0) < item.get("maxRetries", 5))
            for item in queue
        )
        if has_actionable:
            proc, fail = process_offline_notification_queue_backend(store)
            if proc > 0 or fail > 0:
                apply_store_snapshot(db, store)
                _append_log(db, "WORKER_QUEUE_DELIVERY", "notifications", f"APScheduler processed {proc}, failed {fail}")
                db.commit()
            return proc
    return 0


scheduler = BackgroundScheduler(timezone=DHAKA_TZ)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    Base.metadata.create_all(bind=engine)
    with SessionLocal() as db:
        ensure_seed_defaults(db)
    reconcile_missed_alarms_on_startup()
    if not scheduler.running:
        scheduler.add_job(
            check_attendance_guardian_job,
            "interval",
            seconds=30,
            id="guardian_tick",
            replace_existing=True,
        )
        scheduler.add_job(
            process_notification_queue_job,
            "interval",
            seconds=20,
            id="notification_delivery_tick",
            replace_existing=True,
        )
        scheduler.start()
    yield
    if scheduler.running:
        scheduler.shutdown(wait=False)


app = FastAPI(
    title="LifeSync Personal OS Backend (PostgreSQL 17 + Asia/Dhaka)",
    version="2.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:3000", "http://127.0.0.1:3000"],
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1|192\.168\.\d{1,3}\.\d{1,3}|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[0-1])\.\d{1,3}\.\d{1,3})(:\d+)?$",
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _append_log(db: Session, action: str, module: str, details: str, entity_id: str | None = None):
    db.add(
        ActivityLog(
            id=_uid("log"),
            timestamp_iso=_utc_iso(),
            action=action,
            module=module,
            details=details,
            entity_id=entity_id,
        )
    )


def _resolve_shift(db: Session, date_str: str, requested_shift_id: Optional[str] = None) -> Shift:
    if requested_shift_id:
        found = db.get(Shift, requested_shift_id)
        if found:
            return found
    special = db.query(SpecialWorkDay).filter(SpecialWorkDay.date == date_str).first()
    if special:
        found = db.get(Shift, special.shift_id)
        if found:
            return found
    assigned = db.query(ShiftAssignment).filter(ShiftAssignment.date == date_str).first()
    if assigned:
        found = db.get(Shift, assigned.shift_id)
        if found:
            return found
    settings_row = db.get(ApplicationSetting, "settings")
    default_id = (settings_row.value or {}).get("defaultShiftId", "shift_morning") if settings_row else "shift_morning"
    found = db.get(Shift, default_id)
    if found:
        return found
    first_shift = db.query(Shift).first()
    if not first_shift:
        raise HTTPException(status_code=500, detail="No shifts configured.")
    return first_shift


# --- Schemas ---
class CheckInRequest(BaseModel):
    date: Optional[str] = None
    shiftId: Optional[str] = None
    notes: str = ""


class CheckOutRequest(BaseModel):
    date: Optional[str] = None
    notes: str = ""


class ConfirmDayRequest(BaseModel):
    date: Optional[str] = None


class BreakStartRequest(BaseModel):
    label: str = "Office Break"


class CorrectionRequest(BaseModel):
    date: str
    shiftId: Optional[str] = None
    checkInIso: Optional[str] = None
    checkOutIso: Optional[str] = None
    breakMinutes: Optional[int] = None
    status: Optional[str] = None
    reason: str
    notes: Optional[str] = None
    approvalStatus: str = "approved"


class CorrectionReviewRequest(BaseModel):
    correctionId: str
    decision: str


class PcEventRequest(BaseModel):
    eventType: str = "startup"
    details: Optional[str] = None


class ImHomeRequest(BaseModel):
    commuteId: Optional[str] = None


class RestoreBackupRequest(BaseModel):
    backupName: Optional[str] = None
    snapshot: Optional[dict[str, Any]] = None


# --- Core Store Parity Endpoints (Used by Frontend & Express Proxy) ---
@app.get("/api/health")
def health(db: Session = Depends(get_db)):
    shift_count = db.query(Shift).count()
    return {
        "status": "ok",
        "engine": "fastapi-postgresql-sqlalchemy2",
        "timezone": "Asia/Dhaka",
        "dhaka_time": now_dhaka().isoformat(),
        "shifts_configured": shift_count,
    }


@app.get("/api/store")
def get_store(db: Session = Depends(get_db)):
    return serialize_store(db)


@app.put("/api/store/sync")
def sync_store(payload: dict[str, Any], db: Session = Depends(get_db)):
    apply_store_snapshot(db, payload)
    return serialize_store(db)


# --- Attendance Router ---
attendance_router = APIRouter(prefix="/api/attendance", tags=["attendance"])


@attendance_router.get("")
def list_attendance(db: Session = Depends(get_db)):
    return serialize_store(db)["attendanceRecords"]


@attendance_router.post("/checkin")
def check_in(payload: CheckInRequest, db: Session = Depends(get_db)):
    ensure_seed_defaults(db)
    date_str = payload.date or dhaka_date_str()
    now_iso = _utc_iso()

    existing = db.query(AttendanceRecord).filter(AttendanceRecord.date == date_str).first()
    if existing and existing.check_in_iso:
        raise HTTPException(
            status_code=409,
            detail=f"Duplicate check-in blocked: Already checked in on {date_str}. Use Manual Correction if needed.",
        )

    shift = _resolve_shift(db, date_str, payload.shiftId)
    is_special = db.query(SpecialWorkDay).filter(SpecialWorkDay.date == date_str).first() is not None
    settings_row = db.get(ApplicationSetting, "settings")
    ot_policy = (settings_row.value or {}).get("overtimePolicy", {}) if settings_row else {}
    ot_threshold = ot_policy.get("minThresholdMinutes", 0) if ot_policy.get("enabled", True) else 0

    assign = db.query(ShiftAssignment).filter(ShiftAssignment.date == date_str).first()
    if assign:
        if assign.shift_id != shift.id:
            assign.changed_from_shift_id = assign.shift_id
            assign.change_reason = "Updated at check-in"
        assign.shift_id = shift.id
        assign.effective_date = date_str
        assign.updated_at = datetime.now(timezone.utc)
    else:
        db.add(
            ShiftAssignment(
                id=f"sa_{date_str}",
                date=date_str,
                shift_id=shift.id,
                effective_date=date_str,
            )
        )

    metrics = calculate_attendance_metrics(
        date_str=date_str,
        shift_start_time=shift.start_time,
        shift_end_time=shift.end_time,
        is_overnight=shift.is_overnight,
        shift_break_minutes=shift.break_minutes,
        expected_net_minutes=shift.expected_net_minutes,
        grace_minutes=shift.grace_minutes,
        check_in_iso=now_iso,
        check_out_iso=None,
        overtime_threshold_minutes=ot_threshold,
        is_special_work_day=is_special,
    )

    if existing:
        existing.shift_id = shift.id
        existing.check_in_iso = now_iso
        existing.scheduled_start_iso = metrics["scheduled_start_iso"]
        existing.scheduled_end_iso = metrics["scheduled_end_iso"]
        existing.status = metrics["status"]
        existing.late_minutes = metrics["late_minutes"]
        existing.notes = payload.notes or existing.notes
        existing.updated_at = datetime.now(timezone.utc)
        rec = existing
    else:
        rec = AttendanceRecord(
            id=_uid(f"att_{date_str}"),
            date=date_str,
            shift_id=shift.id,
            scheduled_start_iso=metrics["scheduled_start_iso"],
            scheduled_end_iso=metrics["scheduled_end_iso"],
            check_in_iso=now_iso,
            check_out_iso=None,
            status=metrics["status"],
            late_minutes=metrics["late_minutes"],
            expected_net_minutes=shift.expected_net_minutes,
            notes=payload.notes,
        )
        db.add(rec)

    _append_log(db, "CHECK_IN", "attendance", f"Checked in for {shift.name} on {date_str}", rec.id)
    db.commit()
    store = serialize_store(db)
    rec_dict = next((r for r in store["attendanceRecords"] if r["id"] == rec.id), None)
    return {"record": rec_dict, "store": store}


@attendance_router.post("/checkout")
def check_out(payload: CheckOutRequest, db: Session = Depends(get_db)):
    date_str = payload.date or dhaka_date_str()
    now_iso = _utc_iso()

    rec = (
        db.query(AttendanceRecord)
        .filter(
            AttendanceRecord.date == date_str,
            AttendanceRecord.check_in_iso.isnot(None),
            AttendanceRecord.check_out_iso.is_(None),
        )
        .first()
    )
    if not rec:
        rec = (
            db.query(AttendanceRecord)
            .filter(AttendanceRecord.check_in_iso.isnot(None), AttendanceRecord.check_out_iso.is_(None))
            .first()
        )
    if not rec or not rec.check_in_iso:
        raise HTTPException(status_code=400, detail="No active check-in found to check out from.")

    open_breaks = (
        db.query(BreakRecord)
        .filter(BreakRecord.attendance_id == rec.id, BreakRecord.end_iso.is_(None))
        .all()
    )
    for brk in open_breaks:
        brk.end_iso = now_iso
        brk.duration_minutes = minutes_between_iso(brk.start_iso, now_iso)
    db.flush()

    shift = db.get(Shift, rec.shift_id) or db.query(Shift).first()
    all_breaks = db.query(BreakRecord).filter(BreakRecord.attendance_id == rec.id).all()
    is_special = db.query(SpecialWorkDay).filter(SpecialWorkDay.date == rec.date).first() is not None
    settings_row = db.get(ApplicationSetting, "settings")
    settings_val = settings_row.value if settings_row else default_settings()
    ot_policy = settings_val.get("overtimePolicy", {})
    ot_threshold = ot_policy.get("minThresholdMinutes", 0) if ot_policy.get("enabled", True) else 0

    metrics = calculate_attendance_metrics(
        date_str=rec.date,
        shift_start_time=shift.start_time,
        shift_end_time=shift.end_time,
        is_overnight=shift.is_overnight,
        shift_break_minutes=shift.break_minutes,
        expected_net_minutes=shift.expected_net_minutes,
        grace_minutes=shift.grace_minutes,
        check_in_iso=rec.check_in_iso,
        check_out_iso=now_iso,
        break_durations=[b.duration_minutes for b in all_breaks],
        overtime_threshold_minutes=ot_threshold,
        is_special_work_day=is_special,
    )

    rec.check_out_iso = now_iso
    rec.status = metrics["status"]
    rec.late_minutes = metrics["late_minutes"]
    rec.early_departure_minutes = metrics["early_departure_minutes"]
    rec.break_minutes = metrics["break_minutes"]
    rec.gross_minutes = metrics["gross_minutes"]
    rec.net_working_minutes = metrics["net_working_minutes"]
    rec.overtime_minutes = metrics["overtime_minutes"]
    rec.deficit_minutes = metrics["deficit_minutes"]
    rec.is_finalized = True
    rec.updated_at = datetime.now(timezone.utc)
    if payload.notes:
        rec.notes = f"{rec.notes} | {payload.notes}" if rec.notes else payload.notes

    commute_mins = int(settings_val.get("commuteMinutes", 60))
    est_arrival = _utc_iso(datetime.now(timezone.utc) + timedelta(minutes=commute_mins))
    for active_com in db.query(CommuteRecord).filter(CommuteRecord.status == "active").all():
        active_com.status = "cancelled"

    commute = CommuteRecord(
        id=_uid("com"),
        date=rec.date,
        attendance_id=rec.id,
        departure_iso=now_iso,
        duration_minutes=commute_mins,
        estimated_arrival_iso=est_arrival,
        status="active",
    )
    db.add(commute)
    _append_log(db, "CHECK_OUT", "attendance", f"Checked out on {rec.date}. Net: {rec.net_working_minutes}m.", rec.id)
    db.commit()

    store = serialize_store(db)
    rec_dict = next((r for r in store["attendanceRecords"] if r["id"] == rec.id), None)
    return {"record": rec_dict, "store": store}


@attendance_router.post("/confirm")
def confirm_daily_attendance(payload: ConfirmDayRequest, db: Session = Depends(get_db)):
    date_str = payload.date or dhaka_date_str()
    rec = db.query(AttendanceRecord).filter(AttendanceRecord.date == date_str).first()
    if not rec:
        raise HTTPException(status_code=404, detail=f"No attendance record for {date_str}")
    rec.daily_confirmed = True
    rec.updated_at = datetime.now(timezone.utc)
    _append_log(db, "DAILY_CONFIRMED", "attendance", f"Confirmed attendance for {date_str}", rec.id)
    db.commit()
    return {"store": serialize_store(db)}


@attendance_router.post("/break/start")
def start_break(payload: BreakStartRequest, db: Session = Depends(get_db)):
    active = (
        db.query(AttendanceRecord)
        .filter(AttendanceRecord.check_in_iso.isnot(None), AttendanceRecord.check_out_iso.is_(None))
        .first()
    )
    if not active:
        raise HTTPException(status_code=400, detail="Check in first before starting a break.")
    open_brk = (
        db.query(BreakRecord)
        .filter(BreakRecord.attendance_id == active.id, BreakRecord.end_iso.is_(None))
        .first()
    )
    if open_brk:
        raise HTTPException(status_code=409, detail="A break is already in progress.")

    brk = BreakRecord(
        id=_uid("brk"),
        attendance_id=active.id,
        date=active.date,
        start_iso=_utc_iso(),
        label=payload.label or "Office Break",
    )
    db.add(brk)
    _append_log(db, "BREAK_START", "attendance", f"Started break ({brk.label})", brk.id)
    db.commit()
    return {"store": serialize_store(db)}


@attendance_router.post("/break/end")
def end_break(db: Session = Depends(get_db)):
    open_brk = db.query(BreakRecord).filter(BreakRecord.end_iso.is_(None)).first()
    if not open_brk:
        raise HTTPException(status_code=400, detail="No active break found.")
    now_iso = _utc_iso()
    open_brk.end_iso = now_iso
    open_brk.duration_minutes = max(1, minutes_between_iso(open_brk.start_iso, now_iso))

    rec = db.get(AttendanceRecord, open_brk.attendance_id)
    if rec:
        all_breaks = db.query(BreakRecord).filter(BreakRecord.attendance_id == rec.id).all()
        rec.break_minutes = sum(b.duration_minutes for b in all_breaks)
        rec.updated_at = datetime.now(timezone.utc)

    _append_log(db, "BREAK_END", "attendance", f"Ended break ({open_brk.duration_minutes}m)", open_brk.id)
    db.commit()
    return {"store": serialize_store(db)}


@attendance_router.post("/correct")
def correct_attendance(payload: CorrectionRequest, db: Session = Depends(get_db)):
    if not payload.date or len(payload.reason.strip()) < 3:
        raise HTTPException(status_code=400, detail="Date and reason (min 3 chars) are required.")

    existing = db.query(AttendanceRecord).filter(AttendanceRecord.date == payload.date).first()
    shift = _resolve_shift(db, payload.date, payload.shiftId or (existing.shift_id if existing else None))
    att_id = existing.id if existing else _uid(f"att_{payload.date}")
    eff_approval = payload.approvalStatus if payload.approvalStatus in {"pending", "approved"} else "approved"
    now_iso = _utc_iso()

    if not existing:
        existing = AttendanceRecord(
            id=att_id,
            date=payload.date,
            shift_id=shift.id,
            scheduled_start_iso="",
            scheduled_end_iso="",
            status="absent",
            expected_net_minutes=shift.expected_net_minutes,
            notes=payload.notes or "",
        )
        db.add(existing)
        db.flush()

    diffs: list[tuple[str, str, str]] = []
    if payload.checkInIso is not None and payload.checkInIso != (existing.check_in_iso or "NONE"):
        diffs.append(("checkInIso", existing.check_in_iso or "NONE", payload.checkInIso or "NONE"))
    if payload.checkOutIso is not None and payload.checkOutIso != (existing.check_out_iso or "NONE"):
        diffs.append(("checkOutIso", existing.check_out_iso or "NONE", payload.checkOutIso or "NONE"))
    if payload.shiftId and payload.shiftId != existing.shift_id:
        diffs.append(("shiftId", existing.shift_id, payload.shiftId))
    if payload.status and payload.status != existing.status:
        diffs.append(("status", existing.status, payload.status))
    if payload.breakMinutes is not None and payload.breakMinutes != existing.break_minutes:
        diffs.append(("breakMinutes", str(existing.break_minutes), str(payload.breakMinutes)))

    for field, orig, next_val in diffs:
        db.add(
            AttendanceCorrection(
                id=_uid("cor"),
                attendance_id=existing.id,
                date=payload.date,
                field=field,
                original_value=orig,
                corrected_value=next_val,
                reason=payload.reason.strip(),
                approval_status=eff_approval,
                reviewed_at=now_iso if eff_approval == "approved" else None,
            )
        )

    if eff_approval == "approved":
        final_in = payload.checkInIso if payload.checkInIso is not None else existing.check_in_iso
        final_out = payload.checkOutIso if payload.checkOutIso is not None else existing.check_out_iso
        all_breaks = db.query(BreakRecord).filter(BreakRecord.attendance_id == existing.id).all()
        metrics = calculate_attendance_metrics(
            date_str=payload.date,
            shift_start_time=shift.start_time,
            shift_end_time=shift.end_time,
            is_overnight=shift.is_overnight,
            shift_break_minutes=shift.break_minutes,
            expected_net_minutes=shift.expected_net_minutes,
            grace_minutes=shift.grace_minutes,
            check_in_iso=final_in,
            check_out_iso=final_out,
            break_durations=[b.duration_minutes for b in all_breaks],
            override_break_minutes=payload.breakMinutes,
            explicit_status=payload.status if payload.status in {"leave", "holiday", "weekend", "absent"} else None,
        )
        existing.shift_id = shift.id
        existing.check_in_iso = final_in
        existing.check_out_iso = final_out
        existing.scheduled_start_iso = metrics["scheduled_start_iso"]
        existing.scheduled_end_iso = metrics["scheduled_end_iso"]
        existing.status = metrics["status"]
        existing.late_minutes = metrics["late_minutes"]
        existing.early_departure_minutes = metrics["early_departure_minutes"]
        existing.break_minutes = metrics["break_minutes"]
        existing.gross_minutes = metrics["gross_minutes"]
        existing.net_working_minutes = metrics["net_working_minutes"]
        existing.overtime_minutes = metrics["overtime_minutes"]
        existing.deficit_minutes = metrics["deficit_minutes"]
        existing.is_finalized = metrics["is_finalized"]
        existing.has_corrections = True
        existing.daily_confirmed = True
        if payload.notes is not None:
            existing.notes = payload.notes
        existing.updated_at = datetime.now(timezone.utc)

    _append_log(db, "MANUAL_CORRECTION", "attendance", f"Logged {eff_approval} correction on {payload.date}", existing.id)
    db.commit()
    return {"store": serialize_store(db)}


@attendance_router.post("/correction-review")
def review_correction(payload: CorrectionReviewRequest, db: Session = Depends(get_db)):
    corr = db.get(AttendanceCorrection, payload.correctionId)
    if not corr:
        raise HTTPException(status_code=404, detail="Correction not found.")
    if payload.decision not in {"approved", "rejected"}:
        raise HTTPException(status_code=400, detail="Decision must be approved or rejected.")

    corr.approval_status = payload.decision
    corr.reviewed_at = _utc_iso()

    if payload.decision == "approved":
        rec = db.get(AttendanceRecord, corr.attendance_id)
        if rec:
            if corr.field == "checkInIso":
                rec.check_in_iso = None if corr.corrected_value == "NONE" else corr.corrected_value
            elif corr.field == "checkOutIso":
                rec.check_out_iso = None if corr.corrected_value == "NONE" else corr.corrected_value
            elif corr.field == "shiftId":
                rec.shift_id = corr.corrected_value
            shift = db.get(Shift, rec.shift_id) or db.query(Shift).first()
            all_breaks = db.query(BreakRecord).filter(BreakRecord.attendance_id == rec.id).all()
            metrics = calculate_attendance_metrics(
                date_str=rec.date,
                shift_start_time=shift.start_time,
                shift_end_time=shift.end_time,
                is_overnight=shift.is_overnight,
                shift_break_minutes=shift.break_minutes,
                expected_net_minutes=shift.expected_net_minutes,
                grace_minutes=shift.grace_minutes,
                check_in_iso=rec.check_in_iso,
                check_out_iso=rec.check_out_iso,
                break_durations=[b.duration_minutes for b in all_breaks],
                override_break_minutes=int(corr.corrected_value) if corr.field == "breakMinutes" else None,
                explicit_status=corr.corrected_value if corr.field == "status" and corr.corrected_value in {"leave", "holiday", "weekend", "absent"} else None,
            )
            rec.scheduled_start_iso = metrics["scheduled_start_iso"]
            rec.scheduled_end_iso = metrics["scheduled_end_iso"]
            rec.status = metrics["status"]
            rec.late_minutes = metrics["late_minutes"]
            rec.early_departure_minutes = metrics["early_departure_minutes"]
            rec.break_minutes = metrics["break_minutes"]
            rec.gross_minutes = metrics["gross_minutes"]
            rec.net_working_minutes = metrics["net_working_minutes"]
            rec.overtime_minutes = metrics["overtime_minutes"]
            rec.deficit_minutes = metrics["deficit_minutes"]
            rec.is_finalized = metrics["is_finalized"]
            rec.has_corrections = True
            rec.updated_at = datetime.now(timezone.utc)

    _append_log(db, "CORRECTION_REVIEWED", "attendance", f"{payload.decision.upper()} correction for {corr.date}")
    db.commit()
    return {"store": serialize_store(db)}


# --- System / PC Session Hooks (Reminder Only - Never Auto-Check-In) ---
@app.post("/api/system/pc-event")
def record_pc_event(payload: PcEventRequest, db: Session = Depends(get_db)):
    ensure_seed_defaults(db)
    today_str = dhaka_date_str()
    now_iso = _utc_iso()

    is_holiday = db.query(Holiday).filter(Holiday.date == today_str).first() is not None
    is_leave = (
        db.query(LeaveRecord)
        .filter(LeaveRecord.date == today_str, LeaveRecord.status != "cancelled")
        .first()
        is not None
    )
    today_rec = db.query(AttendanceRecord).filter(AttendanceRecord.date == today_str).first()
    reminder_triggered = False

    if (
        not is_holiday
        and not is_leave
        and (not today_rec or not today_rec.check_in_iso)
        and payload.eventType in {"startup", "unlock"}
    ):
        reminder_triggered = True
        msg = "You have not checked in for today yet. PC activity never fabricates attendance — open LifeSync and click CHECK IN."
        db.add(
            NotificationLog(
                id=_uid("notif_pc"),
                type="missing_attendance",
                title=f"PC {payload.eventType.title()} Guardian Check",
                message=msg,
                severity="warning",
                created_at_iso=now_iso,
                source="Windows Session Monitor",
            )
        )
        send_windows_toast(f"LifeSync Attendance Check ({payload.eventType})", msg)

    db.add(
        PcSystemEvent(
            id=_uid("pc"),
            event_type=payload.eventType,
            timestamp_iso=now_iso,
            reminder_triggered=reminder_triggered,
            details=payload.details or f"PC {payload.eventType} event recorded",
        )
    )
    db.commit()
    return {"reminderTriggered": reminder_triggered, "store": serialize_store(db)}


@app.post("/api/commute/im-home")
def im_home(payload: ImHomeRequest, db: Session = Depends(get_db)):
    now_iso = _utc_iso()
    commute = (
        db.get(CommuteRecord, payload.commuteId)
        if payload.commuteId
        else db.query(CommuteRecord).filter(CommuteRecord.status == "active").first()
    )
    if commute:
        commute.status = "arrived"
        commute.actual_arrival_iso = now_iso

    db.add(
        NotificationLog(
            id=_uid("notif_home"),
            type="commute",
            title="Welcome Home! Personal Schedule Activated",
            message="Your evening personal schedule is now active.",
            severity="success",
            created_at_iso=now_iso,
            source="Home Arrival Trigger",
        )
    )
    _append_log(db, "HOME_ARRIVAL", "planner", "Triggered I'm Home personal schedule transition.")
    db.commit()
    return {"store": serialize_store(db)}


# --- Domain Read Endpoints & Pandas Report Export ---
@app.get("/api/shifts")
def list_shifts(db: Session = Depends(get_db)):
    return serialize_store(db)["shifts"]


@app.get("/api/holidays")
def list_holidays(db: Session = Depends(get_db)):
    return serialize_store(db)["holidays"]


@app.get("/api/leaves")
def list_leaves(db: Session = Depends(get_db)):
    return serialize_store(db)["leaveRecords"]


@app.get("/api/tasks")
def list_tasks(db: Session = Depends(get_db)):
    return serialize_store(db)["tasks"]


@app.get("/api/goals")
def list_goals(db: Session = Depends(get_db)):
    return serialize_store(db)["goals"]


@app.get("/api/alarms")
def list_alarms(db: Session = Depends(get_db)):
    return serialize_store(db)["alarms"]


@app.get("/api/notifications")
def list_notifications(db: Session = Depends(get_db)):
    return serialize_store(db)["notifications"]


@app.get("/api/notifications/diagnostics")
def notification_diagnostics(db: Session = Depends(get_db)):
    store = serialize_store(db)
    prefs = store.get("notificationPreferences", {})
    smtp_cfg = prefs.get("smtpConfig", {})
    wa_cfg = prefs.get("whatsappConfig", {})

    smtp_user = smtp_cfg.get("user") or os.getenv("SMTP_USER", "")
    smtp_pass = smtp_cfg.get("pass") or os.getenv("SMTP_PASS", "")
    smtp_host = smtp_cfg.get("host") or os.getenv("SMTP_HOST", "smtp.gmail.com")
    smtp_port = int(smtp_cfg.get("port") or os.getenv("SMTP_PORT", 587))

    wa_token = wa_cfg.get("token") or os.getenv("WHATSAPP_TOKEN", "")
    wa_phone_id = wa_cfg.get("phoneNumberId") or os.getenv("WHATSAPP_PHONE_NUMBER_ID", "")

    queue = store.get("notificationQueue", [])
    logs = store.get("notificationEventLogs", [])

    return {
        "emailSmtp": {
            "configured": bool(smtp_user and smtp_pass),
            "host": smtp_host,
            "port": smtp_port,
            "senderUser": f"{smtp_user[:3]}***@{smtp_user.split('@')[1]}" if "@" in smtp_user else "(not configured)",
            "hasAppPassword": bool(smtp_pass),
            "recipient": prefs.get("emailAddress", "khalidbenmostafahridoy@gmail.com"),
            "channelEnabled": prefs.get("channelsEnabled", {}).get("email", True),
        },
        "whatsappApi": {
            "configured": bool(wa_token and wa_phone_id),
            "phoneNumberId": f"{wa_phone_id[:4]}***" if len(wa_phone_id) > 4 else "(not configured)",
            "hasToken": bool(wa_token),
            "recipientNumber": prefs.get("whatsappNumber", "01756959451"),
            "channelEnabled": prefs.get("channelsEnabled", {}).get("whatsapp", True),
        },
        "backgroundWorker": {
            "active": scheduler.running,
            "type": "APScheduler Windows Worker (Asia/Dhaka)",
            "intervalSeconds": 20,
            "tickCount": 1,
            "lastTickIso": now_dhaka().isoformat(),
            "queueSummary": {
                "total": len(queue),
                "pending": len([q for q in queue if q.get("status") in ["pending", "queued_offline"]]),
                "failed": len([q for q in queue if q.get("status") == "failed"]),
                "delivered": len([l for l in logs if l.get("overallStatus") == "delivered"]),
            },
        },
        "simulationMode": bool(prefs.get("simulationMode", False)),
        "recentLogs": logs[:15],
    }


class NotificationTestRequest(BaseModel):
    channel: str = "both"


@app.post("/api/notifications/test")
def test_notification_dispatch(payload: NotificationTestRequest, db: Session = Depends(get_db)):
    store = serialize_store(db)
    channel = payload.channel or "both"
    channels_to_test = ["email", "whatsapp"] if channel == "both" else [channel]
    results = []
    all_delivered = True
    channel_statuses = {}

    for ch in channels_to_test:
        recipient = (
            store.get("notificationPreferences", {}).get("emailAddress")
            if ch == "email"
            else store.get("notificationPreferences", {}).get("whatsappNumber")
        )
        dispatch = queue_or_send_notification_backend(
            store=store,
            category="attendance_checkin",
            title=f"Test Notification ({ch.upper()})",
            message=f"LifeSync Windows test dispatched via {ch} to {recipient} (Asia/Dhaka).",
            priority="high",
            is_online=True,
            target_channels_override=[ch],
        )

        delivery = next((d for d in dispatch.get("deliveries", []) if d.get("channel") == ch), None)
        is_deliv = delivery and delivery.get("status") == "delivered"
        if not is_deliv:
            all_delivered = False

        channel_statuses[ch] = {
            "channel": ch,
            "status": delivery.get("status", "failed") if delivery else "failed",
            "expectedStatus": "delivered",
            "recipient": recipient,
            "providerResponse": delivery.get("providerResponse") if delivery else None,
            "error": delivery.get("error") if delivery else "Delivery failed",
        }
        results.append({"channel": ch, "result": dispatch})

    apply_store_snapshot(db, store)
    _append_log(db, "NOTIFICATION_TEST_DISPATCH", "notifications", f"Test dispatch {channel}: allDelivered={all_delivered}")
    db.commit()

    if channel == "both":
        e = channel_statuses.get("email", {})
        w = channel_statuses.get("whatsapp", {})
        if e.get("status") == "delivered" and w.get("status") == "delivered":
            summary = f"Both Email ({e.get('recipient')}) and WhatsApp ({w.get('recipient')}) delivered successfully!"
        elif e.get("status") == "delivered" and w.get("status") != "delivered":
            summary = f"Email Sent ({e.get('recipient')}), WhatsApp Failed: {w.get('error')}"
        elif e.get("status") != "delivered" and w.get("status") == "delivered":
            summary = f"WhatsApp Sent ({w.get('recipient')}), Email Failed: {e.get('error')}"
        else:
            summary = f"Both Failed: Email ({e.get('error')}), WhatsApp ({w.get('error')})"
    else:
        s = channel_statuses.get(channel, {})
        summary = f"{channel.upper()} delivered successfully." if s.get("status") == "delivered" else f"{channel.upper()} Failed: {s.get('error')}"

    return {
        "success": all_delivered,
        "overallStatus": "delivered" if all_delivered else ("partial_failed" if channel == "both" and (channel_statuses.get("email", {}).get("status") == "delivered" or channel_statuses.get("whatsapp", {}).get("status") == "delivered") else "failed"),
        "message": summary,
        "channelStatuses": channel_statuses,
        "results": results,
        "store": serialize_store(db),
    }


class NotificationRetryRequest(BaseModel):
    queueItemId: Optional[str] = None


@app.post("/api/notifications/retry")
def retry_notification_queue(payload: NotificationRetryRequest, db: Session = Depends(get_db)):
    store = serialize_store(db)
    proc, fail = process_offline_notification_queue_backend(store)
    apply_store_snapshot(db, store)
    _append_log(db, "NOTIFICATION_QUEUE_RETRY", "notifications", f"Retried queue: processed {proc}, failed {fail}")
    db.commit()
    return {"success": True, "processedCount": proc, "failedCount": fail, "store": serialize_store(db)}



@app.get("/api/reports/excel")
def export_excel_pandas(month: Optional[str] = None, db: Session = Depends(get_db)):
    store = serialize_store(db)
    target_month = month or dhaka_date_str()[:7]
    rows = [r for r in store["attendanceRecords"] if r["date"].startswith(target_month)]
    df = pd.DataFrame(rows or [{"notice": f"No attendance records found for {target_month}"}])
    buffer = BytesIO()
    with pd.ExcelWriter(buffer, engine="openpyxl") as writer:
        df.to_excel(writer, index=False, sheet_name="Attendance")
    return Response(
        content=buffer.getvalue(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f"attachment; filename=LifeSync_{target_month}.xlsx"},
    )


# --- Backups & Demo Endpoints ---
@app.get("/api/backups")
def list_backups():
    files = sorted(BACKUP_DIR.glob("*.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    return {
        "backups": [
            {
                "name": f.name,
                "sizeBytes": f.stat().st_size,
                "createdAt": datetime.fromtimestamp(f.stat().st_mtime, tz=timezone.utc).isoformat(),
            }
            for f in files
        ]
    }


@app.post("/api/backups/create")
def create_backup(db: Session = Depends(get_db)):
    store = serialize_store(db)
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H-%M-%S")
    name = f"lifesync_pg_snapshot_{stamp}.json"
    (BACKUP_DIR / name).write_text(json.dumps(store, indent=2), encoding="utf-8")
    _append_log(db, "BACKUP_CREATED", "backup", f"Created PostgreSQL JSON snapshot {name}")
    db.commit()
    return {"name": name, "store": serialize_store(db)}


@app.post("/api/backups/restore")
def restore_backup(payload: RestoreBackupRequest, db: Session = Depends(get_db)):
    snapshot = payload.snapshot
    if not snapshot and payload.backupName:
        target = BACKUP_DIR / Path(payload.backupName).name
        if target.exists():
            snapshot = json.loads(target.read_text(encoding="utf-8"))
    if not snapshot or "shifts" not in snapshot:
        raise HTTPException(status_code=400, detail="Invalid backup snapshot or filename.")
    apply_store_snapshot(db, snapshot)
    _append_log(db, "BACKUP_RESTORED", "backup", f"Restored database snapshot ({payload.backupName or 'uploaded'})")
    db.commit()
    return serialize_store(db)


@app.post("/api/demo/clear")
def clear_demo(db: Session = Depends(get_db)):
    apply_store_snapshot(db, {"settings": default_settings(), "weekendSettings": {"weekdays": [5, 6]}})
    _append_log(db, "DEMO_DATA_CLEARED", "settings", "Cleared sample data in PostgreSQL database.")
    db.commit()
    return serialize_store(db)


# --- Dynamic Shift-Based Routine & Smart Rescheduling Endpoints ---
class GenerateRoutineRequest(BaseModel):
    date: Optional[str] = None
    preserveCompleted: bool = True
    forceShiftId: Optional[str] = None


class RescheduleRoutineRequest(BaseModel):
    date: Optional[str] = None
    exceptionType: Optional[str] = None
    extraMinutes: int = 0
    notes: str = ""
    smartRescheduleTasks: bool = True


class ActivateShiftRequest(BaseModel):
    startDate: Optional[str] = None
    endDate: Optional[str] = None
    shiftId: str
    reason: str = "Shift routine activation"
    confirmReplaceActive: Optional[bool] = None


@app.get("/api/routines/templates")
def get_routine_templates(db: Session = Depends(get_db)):
    return {"templates": serialize_store(db)["shiftRoutineTemplates"]}


@app.put("/api/routines/templates/{template_id}")
def update_routine_template(template_id: str, payload: dict[str, Any], db: Session = Depends(get_db)):
    store = serialize_store(db)
    templates = store.get("shiftRoutineTemplates", [])
    idx = next((i for i, t in enumerate(templates) if t["id"] == template_id), -1)
    if idx < 0:
        raise HTTPException(status_code=404, detail=f"Routine template {template_id} not found")

    existing = templates[idx]
    min_sleep = max(MIN_PROTECTED_SLEEP_MINUTES, int(payload.get("minSleepMinutes", existing["minSleepMinutes"])))
    pref_sleep = max(min_sleep, int(payload.get("preferredSleepMinutes", existing["preferredSleepMinutes"])))
    updated = {
        **existing,
        "name": payload.get("name", existing["name"]),
        "description": payload.get("description", existing["description"]),
        "commuteToOfficeMinutes": max(0, min(240, int(payload.get("commuteToOfficeMinutes", existing["commuteToOfficeMinutes"])))),
        "commuteHomeMinutes": max(0, min(240, int(payload.get("commuteHomeMinutes", existing["commuteHomeMinutes"])))),
        "minSleepMinutes": min_sleep,
        "preferredSleepMinutes": pref_sleep,
        "postNightRecoveryMinutes": max(0, min(180, int(payload.get("postNightRecoveryMinutes", existing["postNightRecoveryMinutes"])))),
        "isActive": bool(payload.get("isActive", existing["isActive"])),
        "activities": payload.get("activities", existing["activities"]),
        "updatedAt": _utc_iso(),
    }
    templates[idx] = updated
    store["shiftRoutineTemplates"] = templates

    if payload.get("regenerateToday"):
        today_str = dhaka_date_str()
        plan = resolve_day_plan_for_store(store, today_str, preserve_completed=True)
        apply_versioned_schedule_plan(
            store, today_str, plan, plan.get("activeShift"), f"template_update:{updated['shiftCode']}"
        )

    apply_store_snapshot(db, store)
    _append_log(db, "ROUTINE_TEMPLATE_UPDATED", "planner", f"Updated template {updated['name']}", template_id)
    db.commit()
    return {"template": updated, "store": serialize_store(db)}


@app.post("/api/routines/templates/reset")
def reset_routine_templates(db: Session = Depends(get_db)):
    store = serialize_store(db)
    store["shiftRoutineTemplates"] = default_routine_templates()
    apply_store_snapshot(db, store)
    _append_log(db, "ROUTINE_TEMPLATES_RESET", "planner", "Reset routine templates to defaults")
    db.commit()
    return {"templates": store["shiftRoutineTemplates"], "store": serialize_store(db)}


@app.post("/api/routines/generate")
def generate_routine(payload: GenerateRoutineRequest, db: Session = Depends(get_db)):
    store = serialize_store(db)
    date_str = payload.date or dhaka_date_str()
    if payload.forceShiftId:
        forced = None if payload.forceShiftId == "HOLIDAY" else next((s for s in store["shifts"] if s["id"] == payload.forceShiftId), None)
        plan = generate_shift_based_daily_plan(
            date=date_str,
            shift=forced,
            templates=store["shiftRoutineTemplates"],
            is_holiday_or_weekend=forced is None,
            settings=store["settings"],
            existing_tasks=store["tasks"],
            exceptions=store["routineExceptions"],
            existing_day_blocks=[b for b in store["dailySchedules"] if b["date"] == date_str],
            preserve_completed=payload.preserveCompleted,
        )
    else:
        plan = resolve_day_plan_for_store(store, date_str, preserve_completed=payload.preserveCompleted)

    ver_num = apply_versioned_schedule_plan(
        store,
        date_str,
        plan,
        plan.get("activeShift") if isinstance(plan, dict) else None,
        f"manual_generate:{payload.forceShiftId}" if payload.forceShiftId else "manual_generate",
    )
    apply_store_snapshot(db, store)
    _append_log(db, "ROUTINE_GENERATED", "planner", f"Generated v{ver_num} ({len(plan['blocks'])} blocks) for {date_str}")
    db.commit()
    return {"plan": plan, "versionNumber": ver_num, "store": serialize_store(db)}


@app.post("/api/routines/reschedule")
def reschedule_routine(payload: RescheduleRoutineRequest, db: Session = Depends(get_db)):
    store = serialize_store(db)
    date_str = payload.date or dhaka_date_str()
    now_iso = _utc_iso()

    if payload.exceptionType:
        store["routineExceptions"].insert(0, {
            "id": _uid("exc"),
            "date": date_str,
            "exceptionType": payload.exceptionType,
            "extraMinutes": 0 if payload.exceptionType == "illness" else max(0, payload.extraMinutes),
            "notes": payload.notes or payload.exceptionType.replace("_", " "),
            "appliedAtIso": now_iso,
        })

    plan = resolve_day_plan_for_store(store, date_str, preserve_completed=True)
    apply_versioned_schedule_plan(
        store,
        date_str,
        plan,
        plan.get("activeShift"),
        f"exception:{payload.exceptionType}" if payload.exceptionType else "smart_reschedule",
    )

    rs_result = None
    if payload.smartRescheduleTasks:
        rs_result = smart_reschedule_store_tasks(store, date_str, trigger_type=payload.exceptionType or "manual_reschedule")
        store["tasks"] = rs_result["updatedTasks"]
        store["reschedulingHistory"].insert(0, rs_result["historyEntry"])

    apply_store_snapshot(db, store)
    _append_log(db, "SMART_RESCHEDULE", "planner", rs_result["summary"] if rs_result else f"Rebalanced {date_str}")
    db.commit()
    return {"plan": plan, "rescheduleResult": rs_result, "store": serialize_store(db)}


@app.post("/api/shifts/activate")
def activate_shift(payload: ActivateShiftRequest, db: Session = Depends(get_db)):
    store = serialize_store(db)
    today_str = dhaka_date_str()
    start_date = payload.startDate or today_str
    end_date = payload.endDate or start_date
    target_shift = next((s for s in store["shifts"] if s["id"] == payload.shiftId), None)
    if not target_shift:
        raise HTTPException(status_code=404, detail="Shift not found")

    dates: list[str] = []
    cur = datetime.strptime(start_date, "%Y-%m-%d").date()
    end_dt = datetime.strptime(end_date, "%Y-%m-%d").date()
    while cur <= end_dt and len(dates) < 62:
        dates.append(cur.strftime("%Y-%m-%d"))
        cur += timedelta(days=1)

    includes_today = today_str in dates
    day_blocks = [b for b in store["dailySchedules"] if b["date"] == today_str]
    completed_blocks = sum(1 for b in day_blocks if b.get("isCompleted"))
    completed_tasks = sum(1 for t in store["tasks"] if t.get("date") == today_str and t.get("status") == "completed")
    impact = {
        "hasExistingSchedule": len(day_blocks) > 0,
        "existingBlockCount": len(day_blocks),
        "completedBlockCount": completed_blocks,
        "completedTaskCount": completed_tasks,
        "requiresConfirmation": completed_blocks > 0 or completed_tasks > 0,
        "reason": "Completed items exist on active day." if (completed_blocks or completed_tasks) else "Clean switch.",
    }

    if includes_today and impact["requiresConfirmation"] and payload.confirmReplaceActive is None:
        return {"requiresConfirmation": True, "impact": impact, "targetShift": target_shift}

    now_iso = _utc_iso()
    assign_map = {a["date"]: a for a in store["shiftAssignments"]}
    for d in dates:
        old = assign_map.get(d)
        assign_map[d] = {
            "id": f"sa_{d}",
            "date": d,
            "shiftId": target_shift["id"],
            "effectiveDate": start_date,
            "changedFromShiftId": old["shiftId"] if old and old["shiftId"] != target_shift["id"] else (old.get("changedFromShiftId") if old else None),
            "changeReason": payload.reason,
            "updatedAt": now_iso,
        }
    store["shiftAssignments"] = sorted(assign_map.values(), key=lambda x: x["date"])

    plan = None
    if includes_today and payload.confirmReplaceActive is not False:
        plan = resolve_day_plan_for_store(store, today_str, preserve_completed=True)
        ver_num = apply_versioned_schedule_plan(
            store, today_str, plan, plan.get("activeShift"), f"shift_change:{target_shift['code']}"
        )
        store["reschedulingHistory"].insert(0, {
            "id": _uid("rs_shift"),
            "date": today_str,
            "triggerType": "shift_change",
            "shiftId": target_shift["id"],
            "summary": f"Activated {target_shift['name']} routine (v{ver_num} on {today_str})",
            "movedTasks": [],
            "overflowTasks": plan["unscheduledOverflowTasks"],
            "sleepMinutesAfter": plan["sleepMinutes"],
            "createdAtIso": now_iso,
        })

    apply_store_snapshot(db, store)
    _append_log(db, "SHIFT_ACTIVATED", "shifts", f"Activated {target_shift['name']} from {start_date} to {end_date}", target_shift["id"])
    db.commit()
    return {"requiresConfirmation": False, "impact": impact, "plan": plan, "store": serialize_store(db)}


@app.get("/api/autonomous/evaluate")
def evaluate_autonomous(db: Session = Depends(get_db)):
    store = serialize_store(db)
    now_local = now_dhaka()
    return {
        "evaluation": evaluate_autonomous_routine_state(
            store, now_local.strftime("%Y-%m-%d"), now_local.strftime("%H:%M")
        )
    }


@app.post("/api/autonomous/sync")
def sync_autonomous(db: Session = Depends(get_db)):
    store = serialize_store(db)
    now_local = now_dhaka()
    today_str = now_local.strftime("%Y-%m-%d")
    hhmm = now_local.strftime("%H:%M")
    ev = evaluate_autonomous_routine_state(store, today_str, hhmm)
    ver_num = ev["activeVersionNumber"]
    synced = False
    if ev["needsAutonomousSync"]:
        plan = resolve_day_plan_for_store(store, today_str, preserve_completed=True)
        ver_num = apply_versioned_schedule_plan(
            store, today_str, plan, plan.get("activeShift"), "autonomous_sync"
        )
        apply_store_snapshot(db, store)
        _append_log(db, "AUTONOMOUS_ROUTINE_SYNC", "planner", f"Autonomous sync created v{ver_num} for {today_str}")
        db.commit()
        synced = True
    return {
        "synced": synced,
        "versionNumber": ver_num,
        "evaluation": evaluate_autonomous_routine_state(serialize_store(db), today_str, hhmm),
        "store": serialize_store(db),
    }


app.include_router(attendance_router)
