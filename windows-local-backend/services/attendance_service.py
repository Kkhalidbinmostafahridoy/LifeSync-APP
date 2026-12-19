from datetime import datetime, timedelta, timezone
from typing import Iterable, Optional
from zoneinfo import ZoneInfo

DHAKA_TZ = ZoneInfo("Asia/Dhaka")


def now_dhaka() -> datetime:
    return datetime.now(DHAKA_TZ)


def dhaka_date_str(dt: Optional[datetime] = None) -> str:
    target = dt.astimezone(DHAKA_TZ) if dt else now_dhaka()
    return target.strftime("%Y-%m-%d")


def dhaka_hhmm_to_utc_iso(date_str: str, hhmm: str, day_offset: int = 0) -> str:
    year, month, day = map(int, date_str.split("-"))
    hour, minute = map(int, hhmm.split(":"))
    local_dt = datetime(year, month, day, hour, minute, 0, tzinfo=DHAKA_TZ) + timedelta(
        days=day_offset
    )
    return local_dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def parse_iso_utc(iso_str: str) -> datetime:
    normalized = iso_str.replace("Z", "+00:00")
    dt = datetime.fromisoformat(normalized)
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def minutes_between_iso(start_iso: str, end_iso: str) -> int:
    diff_sec = (parse_iso_utc(end_iso) - parse_iso_utc(start_iso)).total_seconds()
    return max(0, round(diff_sec / 60))


def get_shift_window(date_str: str, start_time: str, end_time: str, is_overnight: bool) -> tuple[str, str]:
    scheduled_start = dhaka_hhmm_to_utc_iso(date_str, start_time, 0)
    scheduled_end = dhaka_hhmm_to_utc_iso(date_str, end_time, 1 if is_overnight else 0)
    return scheduled_start, scheduled_end


def calculate_attendance_metrics(
    *,
    date_str: str,
    shift_start_time: str,
    shift_end_time: str,
    is_overnight: bool,
    shift_break_minutes: int,
    expected_net_minutes: int,
    grace_minutes: int,
    check_in_iso: Optional[str],
    check_out_iso: Optional[str],
    break_durations: Iterable[int] = (),
    override_break_minutes: Optional[int] = None,
    explicit_status: Optional[str] = None,
    overtime_threshold_minutes: int = 0,
    is_special_work_day: bool = False,
    now_utc: Optional[datetime] = None,
) -> dict:
    scheduled_start_iso, scheduled_end_iso = get_shift_window(
        date_str, shift_start_time, shift_end_time, is_overnight
    )

    break_list = list(break_durations)
    logged_break = sum(break_list)
    if override_break_minutes is not None:
        break_minutes = override_break_minutes
    elif len(break_list) > 0:
        break_minutes = logged_break
    else:
        break_minutes = shift_break_minutes

    if explicit_status in {"holiday", "weekend", "leave", "absent"}:
        exp = 0 if explicit_status in {"holiday", "weekend", "leave"} else expected_net_minutes
        return {
            "scheduled_start_iso": scheduled_start_iso,
            "scheduled_end_iso": scheduled_end_iso,
            "status": explicit_status,
            "late_minutes": 0,
            "early_departure_minutes": 0,
            "break_minutes": 0,
            "gross_minutes": 0,
            "net_working_minutes": 0,
            "expected_net_minutes": exp,
            "overtime_minutes": 0,
            "deficit_minutes": expected_net_minutes if explicit_status == "absent" else 0,
            "is_finalized": True,
        }

    late_minutes = 0
    if check_in_iso:
        raw_late = round(
            (parse_iso_utc(check_in_iso) - parse_iso_utc(scheduled_start_iso)).total_seconds()
            / 60
        )
        if raw_late > grace_minutes:
            late_minutes = raw_late

    if check_in_iso and not check_out_iso:
        current_utc = now_utc or datetime.now(timezone.utc)
        past_end = current_utc > parse_iso_utc(scheduled_end_iso) + timedelta(minutes=60)
        return {
            "scheduled_start_iso": scheduled_start_iso,
            "scheduled_end_iso": scheduled_end_iso,
            "status": "missing_checkout" if past_end else ("late" if late_minutes > 0 else "present"),
            "late_minutes": late_minutes,
            "early_departure_minutes": 0,
            "break_minutes": logged_break,
            "gross_minutes": 0,
            "net_working_minutes": 0,
            "expected_net_minutes": expected_net_minutes,
            "overtime_minutes": 0,
            "deficit_minutes": 0,
            "is_finalized": False,
        }

    if not check_in_iso and check_out_iso:
        return {
            "scheduled_start_iso": scheduled_start_iso,
            "scheduled_end_iso": scheduled_end_iso,
            "status": "missing_checkin",
            "late_minutes": 0,
            "early_departure_minutes": 0,
            "break_minutes": break_minutes,
            "gross_minutes": 0,
            "net_working_minutes": 0,
            "expected_net_minutes": expected_net_minutes,
            "overtime_minutes": 0,
            "deficit_minutes": expected_net_minutes,
            "is_finalized": False,
        }

    if not check_in_iso and not check_out_iso:
        return {
            "scheduled_start_iso": scheduled_start_iso,
            "scheduled_end_iso": scheduled_end_iso,
            "status": "absent",
            "late_minutes": 0,
            "early_departure_minutes": 0,
            "break_minutes": 0,
            "gross_minutes": 0,
            "net_working_minutes": 0,
            "expected_net_minutes": expected_net_minutes,
            "overtime_minutes": 0,
            "deficit_minutes": expected_net_minutes,
            "is_finalized": False,
        }

    gross_minutes = minutes_between_iso(check_in_iso, check_out_iso)
    net_working_minutes = max(0, gross_minutes - break_minutes)
    early_departure_minutes = max(
        0,
        round(
            (parse_iso_utc(scheduled_end_iso) - parse_iso_utc(check_out_iso)).total_seconds() / 60
        ),
    )

    raw_ot = (
        net_working_minutes
        if is_special_work_day
        else max(0, net_working_minutes - expected_net_minutes)
    )
    overtime_minutes = raw_ot if raw_ot >= overtime_threshold_minutes else 0
    deficit_minutes = 0 if is_special_work_day else max(0, expected_net_minutes - net_working_minutes)

    return {
        "scheduled_start_iso": scheduled_start_iso,
        "scheduled_end_iso": scheduled_end_iso,
        "status": "late" if late_minutes > 0 else "present",
        "late_minutes": late_minutes,
        "early_departure_minutes": early_departure_minutes,
        "break_minutes": break_minutes,
        "gross_minutes": gross_minutes,
        "net_working_minutes": net_working_minutes,
        "expected_net_minutes": expected_net_minutes,
        "overtime_minutes": overtime_minutes,
        "deficit_minutes": deficit_minutes,
        "is_finalized": True,
    }
