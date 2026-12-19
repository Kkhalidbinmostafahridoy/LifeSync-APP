from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

MIN_PROTECTED_SLEEP_MINUTES = 360


def _hhmm_to_min(hhmm: str) -> int:
    hh, mm = hhmm.split(":")
    return int(hh) * 60 + int(mm)


def _min_to_hhmm(minutes: int) -> str:
    wrapped = ((minutes % 1440) + 1440) % 1440
    return f"{wrapped // 60:02d}:{wrapped % 60:02d}"


def _add_days(date_str: str, delta: int) -> str:
    dt = datetime.strptime(date_str, "%Y-%m-%d").date() + timedelta(days=delta)
    return dt.strftime("%Y-%m-%d")


def _utc_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def default_routine_templates() -> list[dict[str, Any]]:
    now_iso = _utc_iso()
    return [
        {
            "id": "tpl_morning",
            "shiftId": "shift_morning",
            "shiftCode": "MORNING",
            "name": "Morning Shift Routine",
            "description": "08:15 AM – 05:15 PM office cycle with evening study sprints and overnight 6h+ sleep.",
            "commuteToOfficeMinutes": 60,
            "commuteHomeMinutes": 60,
            "minSleepMinutes": 360,
            "preferredSleepMinutes": 370,
            "postNightRecoveryMinutes": 0,
            "isActive": True,
            "updatedAt": now_iso,
            "activities": [
                {"id": "act_m_exercise", "templateId": "tpl_morning", "title": "Exercise & Physical Activity", "activityType": "exercise", "categoryId": "cat_health", "durationMinutes": 30, "priority": 2, "placement": "before_office", "sortOrder": 1, "isProtected": False, "isEnabled": True, "notes": "Morning mobility and cardio stretch"},
                {"id": "act_m_prep", "templateId": "tpl_morning", "title": "Breakfast & Office Preparation", "activityType": "prep", "categoryId": "cat_rest", "durationMinutes": 45, "priority": 1, "placement": "before_office", "sortOrder": 2, "isProtected": True, "isEnabled": True, "notes": "Breakfast, hygiene, and packing"},
                {"id": "act_m_com_to", "templateId": "tpl_morning", "title": "Commute to Office", "activityType": "commute_to", "categoryId": None, "durationMinutes": 60, "priority": 1, "placement": "before_office", "sortOrder": 3, "isProtected": True, "isEnabled": True, "notes": "Morning transit to office"},
                {"id": "act_m_office", "templateId": "tpl_morning", "title": "Office Working Hours (Morning Shift)", "activityType": "office", "categoryId": None, "durationMinutes": 540, "priority": 1, "placement": "during_office", "sortOrder": 4, "isProtected": True, "isEnabled": True, "notes": "08:15 AM – 05:15 PM including 1h break"},
                {"id": "act_m_com_home", "templateId": "tpl_morning", "title": "Commute Home", "activityType": "commute_home", "categoryId": None, "durationMinutes": 60, "priority": 1, "placement": "after_office", "sortOrder": 5, "isProtected": True, "isEnabled": True, "notes": "Evening commute home"},
                {"id": "act_m_recovery", "templateId": "tpl_morning", "title": "Post-Office Recovery & Refresh", "activityType": "recovery", "categoryId": "cat_rest", "durationMinutes": 45, "priority": 1, "placement": "after_office", "sortOrder": 6, "isProtected": True, "isEnabled": True, "notes": "Mental reset after commute"},
                {"id": "act_m_gov", "templateId": "tpl_morning", "title": "Government Job Preparation", "activityType": "gov_prep", "categoryId": "cat_gov", "durationMinutes": 75, "priority": 2, "placement": "after_office", "sortOrder": 7, "isProtected": False, "isEnabled": True, "notes": "BCS & Govt job syllabus block"},
                {"id": "act_m_meal", "templateId": "tpl_morning", "title": "Dinner & Personal Meal Time", "activityType": "meal", "categoryId": "cat_rest", "durationMinutes": 30, "priority": 1, "placement": "after_office", "sortOrder": 8, "isProtected": True, "isEnabled": True, "notes": "Evening dinner break"},
                {"id": "act_m_coding", "templateId": "tpl_morning", "title": "Coding & Programming Practice", "activityType": "coding", "categoryId": "cat_coding", "durationMinutes": 90, "priority": 2, "placement": "after_office", "sortOrder": 9, "isProtected": False, "isEnabled": True, "notes": "Deep engineering build"},
                {"id": "act_m_ai", "templateId": "tpl_morning", "title": "AI Engineering & MLOps Learning", "activityType": "ai_mlops", "categoryId": "cat_ai", "durationMinutes": 50, "priority": 3, "placement": "after_office", "sortOrder": 10, "isProtected": False, "isEnabled": True, "notes": "Model pipelines and RAG"},
                {"id": "act_m_family", "templateId": "tpl_morning", "title": "Family & Relaxation", "activityType": "family", "categoryId": "cat_family", "durationMinutes": 45, "priority": 4, "placement": "after_office", "sortOrder": 11, "isProtected": False, "isEnabled": True, "notes": "Family time"},
                {"id": "act_m_sleep", "templateId": "tpl_morning", "title": "Sleep and Recovery (6h+ Protected)", "activityType": "sleep", "categoryId": "cat_sleep", "durationMinutes": 370, "priority": 1, "placement": "overnight_sleep", "sortOrder": 12, "isProtected": True, "isEnabled": True, "notes": "Protected 6h+ sleep"},
            ],
        },
        {
            "id": "tpl_evening",
            "shiftId": "shift_evening",
            "shiftCode": "EVENING",
            "name": "Evening Shift Routine",
            "description": "02:00 PM – 10:30 PM office cycle with morning coding/study and overnight 6h+ sleep.",
            "commuteToOfficeMinutes": 60,
            "commuteHomeMinutes": 60,
            "minSleepMinutes": 360,
            "preferredSleepMinutes": 375,
            "postNightRecoveryMinutes": 0,
            "isActive": True,
            "updatedAt": now_iso,
            "activities": [
                {"id": "act_e_exercise", "templateId": "tpl_evening", "title": "Exercise & Physical Activity", "activityType": "exercise", "categoryId": "cat_health", "durationMinutes": 40, "priority": 2, "placement": "before_office", "sortOrder": 1, "isProtected": False, "isEnabled": True, "notes": "Morning workout"},
                {"id": "act_e_meal", "templateId": "tpl_evening", "title": "Breakfast & Meals", "activityType": "meal", "categoryId": "cat_rest", "durationMinutes": 35, "priority": 1, "placement": "before_office", "sortOrder": 2, "isProtected": True, "isEnabled": True, "notes": "Breakfast"},
                {"id": "act_e_coding", "templateId": "tpl_evening", "title": "Coding & Programming Practice", "activityType": "coding", "categoryId": "cat_coding", "durationMinutes": 105, "priority": 2, "placement": "before_office", "sortOrder": 3, "isProtected": False, "isEnabled": True, "notes": "Peak morning coding"},
                {"id": "act_e_gov", "templateId": "tpl_evening", "title": "Government Job Preparation", "activityType": "gov_prep", "categoryId": "cat_gov", "durationMinutes": 80, "priority": 2, "placement": "before_office", "sortOrder": 4, "isProtected": False, "isEnabled": True, "notes": "Morning exam prep"},
                {"id": "act_e_ai", "templateId": "tpl_evening", "title": "AI Engineering & MLOps Learning", "activityType": "ai_mlops", "categoryId": "cat_ai", "durationMinutes": 60, "priority": 3, "placement": "before_office", "sortOrder": 5, "isProtected": False, "isEnabled": True, "notes": "MLOps study"},
                {"id": "act_e_family", "templateId": "tpl_evening", "title": "Family & Relaxation", "activityType": "family", "categoryId": "cat_family", "durationMinutes": 25, "priority": 4, "placement": "before_office", "sortOrder": 6, "isProtected": False, "isEnabled": True, "notes": "Midday family check-in"},
                {"id": "act_e_prep", "templateId": "tpl_evening", "title": "Lunch & Office Preparation", "activityType": "prep", "categoryId": "cat_rest", "durationMinutes": 45, "priority": 1, "placement": "before_office", "sortOrder": 7, "isProtected": True, "isEnabled": True, "notes": "Lunch & pack"},
                {"id": "act_e_com_to", "templateId": "tpl_evening", "title": "Commute to Office", "activityType": "commute_to", "categoryId": None, "durationMinutes": 60, "priority": 1, "placement": "before_office", "sortOrder": 8, "isProtected": True, "isEnabled": True, "notes": "Afternoon commute"},
                {"id": "act_e_office", "templateId": "tpl_evening", "title": "Office Working Hours (Evening Shift)", "activityType": "office", "categoryId": None, "durationMinutes": 510, "priority": 1, "placement": "during_office", "sortOrder": 9, "isProtected": True, "isEnabled": True, "notes": "02:00 PM – 10:30 PM including 30m break"},
                {"id": "act_e_com_home", "templateId": "tpl_evening", "title": "Commute Home", "activityType": "commute_home", "categoryId": None, "durationMinutes": 60, "priority": 1, "placement": "after_office", "sortOrder": 10, "isProtected": True, "isEnabled": True, "notes": "Night commute home"},
                {"id": "act_e_recovery", "templateId": "tpl_evening", "title": "Post-Shift Dinner & Recovery", "activityType": "recovery", "categoryId": "cat_rest", "durationMinutes": 45, "priority": 1, "placement": "after_office", "sortOrder": 11, "isProtected": True, "isEnabled": True, "notes": "Dinner & wind-down"},
                {"id": "act_e_sleep", "templateId": "tpl_evening", "title": "Sleep and Recovery (6h+ Protected)", "activityType": "sleep", "categoryId": "cat_sleep", "durationMinutes": 375, "priority": 1, "placement": "overnight_sleep", "sortOrder": 12, "isProtected": True, "isEnabled": True, "notes": "Protected overnight sleep"},
            ],
        },
        {
            "id": "tpl_night",
            "shiftId": "shift_night",
            "shiftCode": "NIGHT",
            "name": "Night Shift Routine",
            "description": "10:30 PM – 08:00 AM (+1 day) overnight cycle with strictly protected daytime sleep.",
            "commuteToOfficeMinutes": 60,
            "commuteHomeMinutes": 60,
            "minSleepMinutes": 360,
            "preferredSleepMinutes": 375,
            "postNightRecoveryMinutes": 45,
            "isActive": True,
            "updatedAt": now_iso,
            "activities": [
                {"id": "act_n_com_home", "templateId": "tpl_night", "title": "Morning Commute Home (Post-Night Shift)", "activityType": "commute_home", "categoryId": None, "durationMinutes": 60, "priority": 1, "placement": "after_office", "sortOrder": 1, "isProtected": True, "isEnabled": True, "notes": "Post-night transit home"},
                {"id": "act_n_recovery", "templateId": "tpl_night", "title": "Post-Night Shift Recovery & Light Meal", "activityType": "recovery", "categoryId": "cat_rest", "durationMinutes": 45, "priority": 1, "placement": "after_office", "sortOrder": 2, "isProtected": True, "isEnabled": True, "notes": "Pre-sleep decompression"},
                {"id": "act_n_sleep", "templateId": "tpl_night", "title": "Protected Daytime Sleep (6h+)", "activityType": "sleep", "categoryId": "cat_sleep", "durationMinutes": 375, "priority": 1, "placement": "daytime_sleep", "sortOrder": 3, "isProtected": True, "isEnabled": True, "notes": "Daytime recovery sleep"},
                {"id": "act_n_exercise", "templateId": "tpl_night", "title": "Exercise & Physical Activity", "activityType": "exercise", "categoryId": "cat_health", "durationMinutes": 40, "priority": 2, "placement": "before_office", "sortOrder": 4, "isProtected": False, "isEnabled": True, "notes": "Afternoon workout"},
                {"id": "act_n_meal", "templateId": "tpl_night", "title": "Meals & Personal Refresh", "activityType": "meal", "categoryId": "cat_rest", "durationMinutes": 35, "priority": 1, "placement": "before_office", "sortOrder": 5, "isProtected": True, "isEnabled": True, "notes": "Afternoon meal"},
                {"id": "act_n_coding", "templateId": "tpl_night", "title": "Coding & Programming Practice", "activityType": "coding", "categoryId": "cat_coding", "durationMinutes": 80, "priority": 2, "placement": "before_office", "sortOrder": 6, "isProtected": False, "isEnabled": True, "notes": "Afternoon engineering"},
                {"id": "act_n_gov", "templateId": "tpl_night", "title": "Government Job Preparation", "activityType": "gov_prep", "categoryId": "cat_gov", "durationMinutes": 60, "priority": 2, "placement": "before_office", "sortOrder": 7, "isProtected": False, "isEnabled": True, "notes": "Evening exam prep"},
                {"id": "act_n_ai", "templateId": "tpl_night", "title": "AI Engineering & MLOps Learning", "activityType": "ai_mlops", "categoryId": "cat_ai", "durationMinutes": 45, "priority": 3, "placement": "before_office", "sortOrder": 8, "isProtected": False, "isEnabled": True, "notes": "MLOps study"},
                {"id": "act_n_family", "templateId": "tpl_night", "title": "Family & Relaxation", "activityType": "family", "categoryId": "cat_family", "durationMinutes": 35, "priority": 4, "placement": "before_office", "sortOrder": 9, "isProtected": False, "isEnabled": True, "notes": "Family dinner"},
                {"id": "act_n_prep", "templateId": "tpl_night", "title": "Office Preparation & Dinner Pack", "activityType": "prep", "categoryId": "cat_rest", "durationMinutes": 35, "priority": 1, "placement": "before_office", "sortOrder": 10, "isProtected": True, "isEnabled": True, "notes": "Night duty prep"},
                {"id": "act_n_com_to", "templateId": "tpl_night", "title": "Night Commute to Office", "activityType": "commute_to", "categoryId": None, "durationMinutes": 60, "priority": 1, "placement": "before_office", "sortOrder": 11, "isProtected": True, "isEnabled": True, "notes": "Transit to office"},
                {"id": "act_n_office", "templateId": "tpl_night", "title": "Office Working Hours (Night Shift Overnight)", "activityType": "office", "categoryId": None, "durationMinutes": 570, "priority": 1, "placement": "during_office", "sortOrder": 12, "isProtected": True, "isEnabled": True, "notes": "10:30 PM – 08:00 AM (+1d)"},
            ],
        },
    ]


def _act_to_block_type(act_type: str) -> str:
    if act_type == "office":
        return "office"
    if act_type in ("commute_to", "commute_home"):
        return "commute"
    if act_type in ("prep", "sleep", "meal", "recovery"):
        return act_type
    if act_type in ("coding", "ai_mlops", "gov_prep"):
        return "focus"
    return "personal"


def _make_interval(
    date: str,
    start_min: int,
    end_min: int,
    shift: Optional[dict[str, Any]],
    template_id: Optional[str],
    activity_type: str,
    title: str,
    category_id: Optional[str],
    priority: int = 2,
    is_protected: bool = False,
    source_shift_date: Optional[str] = None,
    notes: str = "",
) -> dict[str, Any]:
    spans_next = end_min > 1440 or (end_min == 1440 and start_min >= 1350)
    end_date = _add_days(date, 1) if end_min > 1440 else date
    return {
        "_startMin": start_min,
        "_endMin": end_min,
        "date": date,
        "endDate": end_date,
        "spansNextDay": spans_next,
        "sourceShiftDate": source_shift_date,
        "shiftId": shift["id"] if shift else None,
        "shiftCode": shift["code"] if shift else None,
        "templateId": template_id,
        "activityType": activity_type,
        "title": title,
        "categoryId": category_id,
        "blockType": _act_to_block_type(activity_type),
        "startTime": _min_to_hhmm(start_min),
        "endTime": _min_to_hhmm(end_min),
        "durationMinutes": max(1, end_min - start_min),
        "priority": priority,
        "isProtected": is_protected,
        "isLocked": is_protected,
        "isCompleted": False,
        "status": "scheduled",
        "actualMinutes": 0,
        "rescheduledFrom": None,
        "notes": notes,
    }


def _compute_free_gaps(
    occupied: list[dict[str, Any]], window_start: int, window_end: int
) -> list[list[int]]:
    if window_end <= window_start:
        return []
    clipped = sorted(
        [
            [max(window_start, o["_startMin"]), min(window_end, o["_endMin"])]
            for o in occupied
            if min(window_end, o["_endMin"]) > max(window_start, o["_startMin"])
        ],
        key=lambda seg: seg[0],
    )
    merged: list[list[int]] = []
    for seg in clipped:
        if not merged or seg[0] > merged[-1][1]:
            merged.append(seg)
        else:
            merged[-1][1] = max(merged[-1][1], seg[1])

    gaps: list[list[int]] = []
    cursor = window_start
    for seg in merged:
        if seg[0] > cursor:
            gaps.append([cursor, seg[0]])
        cursor = max(cursor, seg[1])
    if cursor < window_end:
        gaps.append([cursor, window_end])
    return gaps


def _pack_activities(
    date: str,
    shift: Optional[dict[str, Any]],
    template_id: Optional[str],
    activities: list[dict[str, Any]],
    gaps: list[list[int]],
    min_slice: int = 20,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    ordered = sorted(
        [a for a in activities if a.get("isEnabled", True) and int(a.get("durationMinutes", 0)) > 0],
        key=lambda a: (int(a.get("priority", 2)), int(a.get("sortOrder", 0))),
    )
    placed: list[dict[str, Any]] = []
    trimmed: list[dict[str, Any]] = []
    for act in ordered:
        rem = int(act["durationMinutes"])
        for gap in gaps:
            avail = gap[1] - gap[0]
            if avail < min_slice or rem <= 0:
                continue
            take = min(avail, rem)
            placed.append(
                _make_interval(
                    date=date,
                    start_min=gap[0],
                    end_min=gap[0] + take,
                    shift=shift,
                    template_id=template_id,
                    activity_type=act["activityType"],
                    title=act["title"],
                    category_id=act.get("categoryId"),
                    priority=int(act.get("priority", 2)),
                    is_protected=bool(act.get("isProtected", False)),
                    notes=act.get("notes") or "",
                )
            )
            gap[0] += take
            rem -= take
        if rem > 0:
            trimmed.append({"title": act["title"], "droppedMinutes": rem})
    return placed, trimmed


def _find_template(shift: dict[str, Any], templates: list[dict[str, Any]]) -> dict[str, Any]:
    for t in templates:
        if t.get("shiftId") == shift["id"] and t.get("isActive", True):
            return t
    for t in templates:
        if t.get("shiftCode") == shift["code"]:
            return t
    return default_routine_templates()[0]


def generate_shift_based_daily_plan(
    date: str,
    shift: Optional[dict[str, Any]],
    previous_day_shift: Optional[dict[str, Any]] = None,
    templates: Optional[list[dict[str, Any]]] = None,
    is_holiday_or_weekend: bool = False,
    settings: Optional[dict[str, Any]] = None,
    existing_tasks: Optional[list[dict[str, Any]]] = None,
    exceptions: Optional[list[dict[str, Any]]] = None,
    existing_day_blocks: Optional[list[dict[str, Any]]] = None,
    preserve_completed: bool = True,
) -> dict[str, Any]:
    tpl_list = templates or default_routine_templates()
    cfg = settings or {"commuteMinutes": 60, "sleepTargetMinutes": 360, "prepMinutes": 45, "nightRecoveryMinutes": 45}
    exc_list = exceptions or []
    tasks = existing_tasks or []
    warnings: list[str] = []

    day_exc = [e for e in exc_list if e.get("date") == date]
    prev_date = _add_days(date, -1)
    prev_ot = sum(int(e.get("extraMinutes", 0)) for e in exc_list if e.get("date") == prev_date and e.get("exceptionType") == "office_overtime")
    extra_commute = sum(int(e.get("extraMinutes", 0)) for e in day_exc if e.get("exceptionType") == "extra_commute")
    extra_ot = sum(int(e.get("extraMinutes", 0)) for e in day_exc if e.get("exceptionType") == "office_overtime")
    emergency_min = sum(int(e.get("extraMinutes", 0)) for e in day_exc if e.get("exceptionType") == "personal_emergency")
    has_illness = any(e.get("exceptionType") == "illness" for e in day_exc)

    tpl = _find_template(shift, tpl_list) if shift else None
    min_sleep = max(
        MIN_PROTECTED_SLEEP_MINUTES,
        int(tpl.get("minSleepMinutes", MIN_PROTECTED_SLEEP_MINUTES)) if tpl else MIN_PROTECTED_SLEEP_MINUTES,
        int(cfg.get("sleepTargetMinutes", MIN_PROTECTED_SLEEP_MINUTES)),
    )
    pref_sleep = max(min_sleep, int(tpl.get("preferredSleepMinutes", min_sleep)) if tpl else min_sleep)
    commute_to = int(tpl.get("commuteToOfficeMinutes", cfg.get("commuteMinutes", 60))) if tpl else int(cfg.get("commuteMinutes", 60))
    commute_home = (int(tpl.get("commuteHomeMinutes", cfg.get("commuteMinutes", 60))) if tpl else int(cfg.get("commuteMinutes", 60))) + extra_commute

    intervals: list[dict[str, Any]] = []
    if preserve_completed and existing_day_blocks:
        for blk in existing_day_blocks:
            if blk.get("isCompleted") and blk.get("date") == date:
                s_min = _hhmm_to_min(blk["startTime"])
                intervals.append(
                    {
                        **blk,
                        "_startMin": s_min,
                        "_endMin": s_min + int(blk["durationMinutes"]),
                        "isLocked": True,
                        "isProtected": True,
                    }
                )

    def _overlaps_protected_or_completed(s: int, e: int) -> bool:
        return any((b.get("isCompleted") or b.get("isProtected")) and b["_startMin"] < e and s < b["_endMin"] for b in intervals)

    def _add_if_clear(blk: dict[str, Any]) -> None:
        if not _overlaps_protected_or_completed(blk["_startMin"], blk["_endMin"]):
            intervals.append(blk)

    has_prev_night = bool(previous_day_shift and previous_day_shift.get("isOvernight"))
    morning_blocked_until = 0

    if has_prev_night and previous_day_shift:
        prev_tpl = _find_template(previous_day_shift, tpl_list)
        carry_end = _hhmm_to_min(previous_day_shift["endTime"]) + prev_ot
        post_com = int(prev_tpl.get("commuteHomeMinutes", 60)) + extra_commute
        post_rec = int(prev_tpl.get("postNightRecoveryMinutes", 45)) or 45

        _add_if_clear(_make_interval(date, 0, carry_end, previous_day_shift, prev_tpl["id"], "office", f"Office: {previous_day_shift['name']} (Overnight Cont. from {prev_date})", None, 1, True, prev_date))
        com_end = carry_end + post_com
        _add_if_clear(_make_interval(date, carry_end, com_end, previous_day_shift, prev_tpl["id"], "commute_home", "Morning Commute Home (Post-Night Shift)", None, 1, True, prev_date))
        rec_end = com_end + post_rec
        _add_if_clear(_make_interval(date, com_end, rec_end, previous_day_shift, prev_tpl["id"], "recovery", "Post-Night Shift Recovery & Light Meal", "cat_rest", 1, True, prev_date))
        day_sleep = max(min_sleep, int(prev_tpl.get("preferredSleepMinutes", min_sleep)))
        day_sleep_end = rec_end + day_sleep
        _add_if_clear(_make_interval(date, rec_end, day_sleep_end, previous_day_shift, prev_tpl["id"], "sleep", "Protected Daytime Sleep (6h+)", "cat_sleep", 1, True, prev_date))
        morning_blocked_until = day_sleep_end

    if has_illness:
        warnings.append("Illness / Recovery Exception active: Heavy study & coding cleared to protect recovery and 6h+ sleep.")
        if not has_prev_night:
            _add_if_clear(_make_interval(date, 0, pref_sleep, None, None, "sleep", "Protected Recovery Sleep (6h+)", "cat_sleep", 1, True))
            morning_blocked_until = pref_sleep
        for g in _compute_free_gaps(intervals, morning_blocked_until, 1440):
            intervals.append(_make_interval(date, g[0], g[1], None, None, "recovery", "Rest, Hydration & Health Recovery", "cat_health", 1, False))
    elif is_holiday_or_weekend or not shift or not tpl:
        if not has_prev_night:
            _add_if_clear(_make_interval(date, 0, pref_sleep, None, None, "sleep", "Protected Sleep Target (6h+)", "cat_sleep", 1, True))
            morning_blocked_until = pref_sleep
        hol_acts = [
            {"title": "Exercise & Physical Activity", "activityType": "exercise", "categoryId": "cat_health", "durationMinutes": 50, "priority": 2, "sortOrder": 1, "isEnabled": True},
            {"title": "Coding & Programming Practice", "activityType": "coding", "categoryId": "cat_coding", "durationMinutes": 150, "priority": 2, "sortOrder": 2, "isEnabled": True},
            {"title": "AI Engineering & MLOps Learning", "activityType": "ai_mlops", "categoryId": "cat_ai", "durationMinutes": 90, "priority": 2, "sortOrder": 3, "isEnabled": True},
            {"title": "Government Job Preparation", "activityType": "gov_prep", "categoryId": "cat_gov", "durationMinutes": 120, "priority": 2, "sortOrder": 4, "isEnabled": True},
            {"title": "Family & Relaxation", "activityType": "family", "categoryId": "cat_family", "durationMinutes": 150, "priority": 3, "sortOrder": 5, "isEnabled": True},
        ]
        placed, _ = _pack_activities(date, None, None, hol_acts, _compute_free_gaps(intervals, morning_blocked_until, 1410))
        intervals.extend(placed)
    elif shift.get("isOvernight") or shift.get("code") == "NIGHT":
        shift_start = _hhmm_to_min(shift["startTime"])
        shift_end_next = 1440 + _hhmm_to_min(shift["endTime"]) + extra_ot
        prep_dur = next((int(a["durationMinutes"]) for a in tpl["activities"] if a["activityType"] == "prep" and a.get("isEnabled", True)), 35)
        com_to_start = shift_start - commute_to
        prep_start = com_to_start - prep_dur

        if not has_prev_night:
            _add_if_clear(_make_interval(date, 0, pref_sleep, shift, tpl["id"], "sleep", "Pre-Night Shift Sleep (6h+ Protected)", "cat_sleep", 1, True))
            morning_blocked_until = pref_sleep

        if emergency_min > 0 and morning_blocked_until + emergency_min < prep_start:
            _add_if_clear(_make_interval(date, morning_blocked_until, morning_blocked_until + emergency_min, shift, tpl["id"], "personal", "Personal Emergency Buffer", "cat_rest", 1, True))

        _add_if_clear(_make_interval(date, prep_start, com_to_start, shift, tpl["id"], "prep", "Office Preparation & Dinner Pack", "cat_rest", 1, True))
        _add_if_clear(_make_interval(date, com_to_start, shift_start, shift, tpl["id"], "commute_to", "Night Commute to Office", None, 1, True))
        _add_if_clear(_make_interval(date, shift_start, shift_end_next, shift, tpl["id"], "office", f"Office: {shift['name']} (Overnight)", None, 1, True, date))

        packable = [a for a in tpl["activities"] if a["activityType"] not in ("office", "commute_to", "commute_home", "sleep", "prep", "recovery")]
        placed, trimmed = _pack_activities(date, shift, tpl["id"], packable, _compute_free_gaps(intervals, morning_blocked_until, prep_start))
        intervals.extend(placed)
        if trimmed:
            warnings.append(f"Protected daytime sleep ({min_sleep // 60}h+); trimmed {', '.join(t['title'] for t in trimmed)}.")
    elif shift.get("code") == "MORNING":
        shift_start = _hhmm_to_min(shift["startTime"])
        shift_end = _hhmm_to_min(shift["endTime"]) + extra_ot
        prep_dur = next((int(a["durationMinutes"]) for a in tpl["activities"] if a["activityType"] == "prep" and a.get("isEnabled", True)), 45)
        rec_dur = next((int(a["durationMinutes"]) for a in tpl["activities"] if a["activityType"] == "recovery" and a.get("isEnabled", True)), 45)
        meal_dur = next((int(a["durationMinutes"]) for a in tpl["activities"] if a["activityType"] == "meal" and a.get("isEnabled", True)), 30)
        ex_act = next((a for a in tpl["activities"] if a["activityType"] == "exercise" and a.get("placement") == "before_office" and a.get("isEnabled", True)), None)
        ex_dur = int(ex_act["durationMinutes"]) if ex_act else 0

        com_to_start = shift_start - commute_to
        prep_start = com_to_start - prep_dur
        com_home_end = shift_end + commute_home
        rec_end = com_home_end + rec_dur
        dinner_end = rec_end + meal_dur

        target_wake_next = 1440 + prep_start - ex_dur
        latest_sleep_start = target_wake_next - min_sleep
        desired_sleep_start = max(dinner_end, target_wake_next - pref_sleep)
        evening_end = max(dinner_end, min(desired_sleep_start, latest_sleep_start))
        actual_sleep = max(min_sleep, target_wake_next - evening_end)

        if has_prev_night and morning_blocked_until > com_to_start:
            warnings.append("Night-to-Morning transition conflict: daytime recovery sleep overrides overlapping morning commute/shift window.")

        effective_morning_start = max(shift_start, morning_blocked_until) if has_prev_night else shift_start
        if not has_prev_night or morning_blocked_until <= prep_start:
            _add_if_clear(_make_interval(date, prep_start, com_to_start, shift, tpl["id"], "prep", "Breakfast & Office Preparation", "cat_rest", 1, True))
            _add_if_clear(_make_interval(date, com_to_start, shift_start, shift, tpl["id"], "commute_to", "Commute to Office", None, 1, True))
        if shift_end > effective_morning_start:
            _add_if_clear(_make_interval(date, effective_morning_start, shift_end, shift, tpl["id"], "office", f"Office: {shift['name']}", None, 1, True))
        _add_if_clear(_make_interval(date, shift_end, com_home_end, shift, tpl["id"], "commute_home", "Commute Home", None, 1, True))

        post_rec_end = min(dinner_end, com_home_end + 30) if dinner_end > latest_sleep_start else rec_end
        _add_if_clear(_make_interval(date, com_home_end, post_rec_end, shift, tpl["id"], "recovery", "Post-Office Recovery & Refresh", "cat_rest", 1, True))

        free_start = post_rec_end
        if dinner_end <= latest_sleep_start:
            _add_if_clear(_make_interval(date, post_rec_end, dinner_end, shift, tpl["id"], "meal", "Dinner & Personal Meal Time", "cat_rest", 1, True))
            free_start = dinner_end

        if emergency_min > 0:
            em_end = min(evening_end, free_start + emergency_min)
            if em_end > free_start:
                _add_if_clear(_make_interval(date, free_start, em_end, shift, tpl["id"], "personal", "Personal Emergency Buffer", "cat_rest", 1, True))
                free_start = em_end

        sleep_start = max(free_start, evening_end)
        _add_if_clear(_make_interval(date, sleep_start, sleep_start + actual_sleep, shift, tpl["id"], "sleep", "Sleep and Recovery (6h+ Protected)", "cat_sleep", 1, True))

        if not has_prev_night and ex_act and prep_start >= ex_dur:
            _add_if_clear(_make_interval(date, prep_start - ex_dur, prep_start, shift, tpl["id"], "exercise", ex_act["title"], ex_act.get("categoryId"), int(ex_act.get("priority", 2)), False))

        packable = [a for a in tpl["activities"] if a.get("placement") == "after_office" and a["activityType"] not in ("commute_home", "recovery", "meal", "sleep", "office", "commute_to", "prep")]
        placed, trimmed = _pack_activities(date, shift, tpl["id"], packable, _compute_free_gaps(intervals, free_start, sleep_start))
        intervals.extend(placed)
        if trimmed:
            warnings.append(f"Protected 6h minimum sleep starting {_min_to_hhmm(sleep_start)}; trimmed {', '.join(t['title'] for t in trimmed)}.")
    else:
        shift_start = _hhmm_to_min(shift["startTime"])
        shift_end = _hhmm_to_min(shift["endTime"]) + extra_ot
        prep_dur = next((int(a["durationMinutes"]) for a in tpl["activities"] if a["activityType"] == "prep" and a.get("isEnabled", True)), 45)
        rec_dur = next((int(a["durationMinutes"]) for a in tpl["activities"] if a["activityType"] == "recovery" and a.get("isEnabled", True)), 45)

        com_to_start = shift_start - commute_to
        prep_start = com_to_start - prep_dur
        com_home_end = shift_end + commute_home
        post_rec_end = com_home_end + rec_dur

        wake_min = morning_blocked_until
        if not has_prev_night:
            prev_sleep_start = min(180, 15 + prev_ot)
            safe_end = min(prep_start - 60, prev_sleep_start + pref_sleep)
            actual_sleep = max(min_sleep, safe_end - prev_sleep_start)
            _add_if_clear(_make_interval(date, prev_sleep_start, prev_sleep_start + actual_sleep, shift, tpl["id"], "sleep", "Sleep and Recovery (6h+ Protected)", "cat_sleep", 1, True))
            wake_min = prev_sleep_start + actual_sleep

        if emergency_min > 0 and wake_min + emergency_min < prep_start:
            _add_if_clear(_make_interval(date, wake_min, wake_min + emergency_min, shift, tpl["id"], "personal", "Personal Emergency Buffer", "cat_rest", 1, True))

        if has_prev_night and morning_blocked_until > prep_start:
            warnings.append("Night-to-Evening transition: post-night daytime sleep protects recovery; evening prep/office adjusted cleanly.")

        if not has_prev_night or morning_blocked_until <= prep_start:
            _add_if_clear(_make_interval(date, prep_start, com_to_start, shift, tpl["id"], "prep", "Lunch & Office Preparation", "cat_rest", 1, True))
        effective_com_to = max(com_to_start, morning_blocked_until) if has_prev_night else com_to_start
        if shift_start > effective_com_to:
            _add_if_clear(_make_interval(date, effective_com_to, shift_start, shift, tpl["id"], "commute_to", "Afternoon Commute to Office", None, 1, True))
        effective_ev_start = max(shift_start, morning_blocked_until) if has_prev_night else shift_start
        if shift_end > effective_ev_start:
            _add_if_clear(_make_interval(date, effective_ev_start, shift_end, shift, tpl["id"], "office", f"Office: {shift['name']}", None, 1, True))
        _add_if_clear(_make_interval(date, shift_end, com_home_end, shift, tpl["id"], "commute_home", "Night Commute Home", None, 1, True))
        _add_if_clear(_make_interval(date, com_home_end, post_rec_end, shift, tpl["id"], "recovery", "Post-Shift Dinner & Recovery", "cat_rest", 1, True))

        packable = [a for a in tpl["activities"] if a.get("placement") == "before_office" and a["activityType"] not in ("prep", "commute_to", "office", "commute_home", "recovery", "sleep")]
        placed, trimmed = _pack_activities(date, shift, tpl["id"], packable, _compute_free_gaps(intervals, wake_min, prep_start))
        intervals.extend(placed)
        if trimmed:
            warnings.append(f"Protected 6h minimum sleep and shift prep; trimmed {', '.join(t['title'] for t in trimmed)}.")

    intervals.sort(key=lambda b: b["_startMin"])
    blocks = []
    for idx, b in enumerate(intervals):
        clean = {k: v for k, v in b.items() if not k.startswith("_")}
        if "id" not in clean or not clean["id"]:
            clean["id"] = f"blk_{date}_{idx}_{uuid.uuid4().hex[:6]}"
        blocks.append(clean)

    sleep_minutes = sum(b["durationMinutes"] for b in blocks if b["blockType"] == "sleep")
    focus_minutes = sum(b["durationMinutes"] for b in blocks if b["blockType"] == "focus")
    free_minutes = sum(b["durationMinutes"] for b in blocks if b["blockType"] in ("focus", "personal"))

    # Evaluate overflow tasks for this date
    prio_rank = {"high": 0, "medium": 1, "low": 2}
    day_tasks = sorted([t for t in tasks if t.get("date") == date and t.get("status") != "postponed"], key=lambda t: prio_rank.get(t.get("priority", "medium"), 1))
    rem_cap = free_minutes
    overflow: list[dict[str, Any]] = []
    for t in day_tasks:
        dur = int(t.get("durationMinutes", 0))
        if t.get("status") == "completed":
            rem_cap = max(0, rem_cap - dur)
        elif dur <= rem_cap:
            rem_cap -= dur
        else:
            overflow.append({
                "taskId": t["id"],
                "title": t["title"],
                "date": t["date"],
                "durationMinutes": dur,
                "priority": t.get("priority", "medium"),
                "reason": f"Requires {dur}m, but only {rem_cap}m free focus time remains on {date}.",
            })

    return {
        "blocks": blocks,
        "warnings": warnings,
        "availableFocusMinutes": focus_minutes,
        "scheduledFocusMinutes": focus_minutes,
        "availableFreeMinutes": free_minutes,
        "sleepMinutes": sleep_minutes,
        "templateId": tpl["id"] if tpl else None,
        "unscheduledOverflowTasks": overflow,
    }


def resolve_shift_for_date_store(store: dict[str, Any], date_str: str) -> tuple[Optional[dict[str, Any]], bool]:
    holidays = {h["date"] for h in store.get("holidays", [])}
    leaves = {l["date"] for l in store.get("leaveRecords", []) if l.get("status") != "cancelled"}
    special = next((sw for sw in store.get("specialWorkDays", []) if sw["date"] == date_str), None)
    weekends = set(store.get("weekendSettings", {}).get("weekdays", [5, 6]))

    # JS Date.getDay(): Sun=0..Sat=6; Python weekday(): Mon=0..Sun=6 -> (py+1)%7
    dt = datetime.strptime(date_str, "%Y-%m-%d").date()
    js_wd = (dt.weekday() + 1) % 7
    is_off = (date_str in holidays or date_str in leaves or js_wd in weekends) and special is None
    if is_off:
        return None, True

    shifts = store.get("shifts", [])
    if special:
        found = next((s for s in shifts if s["id"] == special["shiftId"]), None)
        if found:
            return found, False

    assign = next((a for a in store.get("shiftAssignments", []) if a["date"] == date_str), None)
    if assign:
        found = next((s for s in shifts if s["id"] == assign["shiftId"]), None)
        if found:
            return found, False

    effective_matches = sorted(
        [a for a in store.get("shiftAssignments", []) if a.get("effectiveDate") and a["effectiveDate"] <= date_str],
        key=lambda x: x["effectiveDate"],
        reverse=True,
    )
    if effective_matches:
        found = next((s for s in shifts if s["id"] == effective_matches[0]["shiftId"]), None)
        if found:
            return found, False

    default_id = store.get("settings", {}).get("defaultShiftId", "shift_morning")
    found = next((s for s in shifts if s["id"] == default_id), shifts[0] if shifts else None)
    return found, False


def resolve_day_plan_for_store(store: dict[str, Any], date_str: str, preserve_completed: bool = True) -> dict[str, Any]:
    prev_date = _add_days(date_str, -1)
    prev_shift, prev_off = resolve_shift_for_date_store(store, prev_date)
    active_shift, is_off = resolve_shift_for_date_store(store, date_str)
    existing_day = [b for b in store.get("dailySchedules", []) if b.get("date") == date_str]
    plan = generate_shift_based_daily_plan(
        date=date_str,
        shift=None if is_off else active_shift,
        previous_day_shift=None if prev_off else prev_shift,
        templates=store.get("shiftRoutineTemplates"),
        is_holiday_or_weekend=is_off,
        settings=store.get("settings"),
        existing_tasks=store.get("tasks"),
        exceptions=store.get("routineExceptions"),
        existing_day_blocks=existing_day,
        preserve_completed=preserve_completed,
    )
    return {**plan, "activeShift": active_shift, "isOffDay": is_off}


def smart_reschedule_store_tasks(
    store: dict[str, Any],
    from_date: str,
    trigger_type: str = "manual_reschedule",
    horizon_days: int = 7,
) -> dict[str, Any]:
    prio_rank = {"high": 0, "medium": 1, "low": 2}
    tasks = store.get("tasks", [])
    candidates = sorted(
        [t for t in tasks if t.get("date", "") <= from_date and t.get("status") in ("pending", "in_progress")],
        key=lambda t: (t.get("date", ""), prio_rank.get(t.get("priority", "medium"), 1)),
    )
    today_blocks = [b for b in store.get("dailySchedules", []) if b.get("date") == from_date]
    sleep_after = sum(b["durationMinutes"] for b in today_blocks if b.get("blockType") == "sleep") or MIN_PROTECTED_SLEEP_MINUTES

    if not candidates:
        summary = "All tasks up to date — nothing to reschedule."
        return {
            "updatedTasks": tasks,
            "movedCount": 0,
            "movedTasks": [],
            "overflowTasks": [],
            "summary": summary,
            "historyEntry": {
                "id": _uid("rs"),
                "date": from_date,
                "triggerType": trigger_type,
                "shiftId": next((b.get("shiftId") for b in today_blocks if b.get("shiftId")), None),
                "summary": summary,
                "movedTasks": [],
                "overflowTasks": [],
                "sleepMinutesAfter": sleep_after,
                "createdAtIso": _utc_iso(),
            },
        }

    slot_pool: list[dict[str, Any]] = []
    for offset in range(1, horizon_days + 1):
        target_date = _add_days(from_date, offset)
        day_blocks = [b for b in store.get("dailySchedules", []) if b.get("date") == target_date]
        if not day_blocks:
            day_blocks = resolve_day_plan_for_store(store, target_date, preserve_completed=False)["blocks"]
        for b in sorted(day_blocks, key=lambda x: _hhmm_to_min(x["startTime"])):
            if b.get("blockType") in ("focus", "personal") and not b.get("isCompleted") and not b.get("isLocked"):
                s_m = _hhmm_to_min(b["startTime"])
                slot_pool.append({"date": target_date, "startMin": s_m, "endMin": s_m + int(b["durationMinutes"])})

        for et in [t for t in tasks if t.get("date") == target_date and t.get("status") != "postponed"]:
            need = int(et.get("durationMinutes", 0))
            for sl in slot_pool:
                if sl["date"] != target_date or need <= 0:
                    continue
                avail = sl["endMin"] - sl["startMin"]
                if avail <= 0:
                    continue
                take = min(avail, need)
                sl["startMin"] += take
                need -= take

    moved_tasks: list[dict[str, Any]] = []
    overflow_tasks: list[dict[str, Any]] = []
    move_map: dict[str, dict[str, str]] = {}

    for t in candidates:
        dur = int(t.get("durationMinutes", 0))
        matched = next((sl for sl in slot_pool if sl["endMin"] - sl["startMin"] >= dur), None)
        if matched:
            st = _min_to_hhmm(matched["startMin"])
            et = _min_to_hhmm(matched["startMin"] + dur)
            matched["startMin"] += dur
            move_map[t["id"]] = {"date": matched["date"], "startTime": st, "endTime": et}
            moved_tasks.append({
                "taskId": t["id"],
                "title": t["title"],
                "fromDate": t["date"],
                "toDate": matched["date"],
                "newStartTime": st,
                "newEndTime": et,
            })
        else:
            overflow_tasks.append({
                "taskId": t["id"],
                "title": t["title"],
                "date": t["date"],
                "durationMinutes": dur,
                "priority": t.get("priority", "medium"),
                "reason": f"No free slot >= {dur}m available across next {horizon_days} day(s) without encroaching on office, commute, or 6h sleep.",
            })

    updated_tasks = []
    for t in tasks:
        mv = move_map.get(t["id"])
        if mv:
            updated_tasks.append({
                **t,
                "date": mv["date"],
                "startTime": mv["startTime"],
                "endTime": mv["endTime"],
                "status": "pending",
                "updatedAt": _utc_iso(),
            })
        else:
            updated_tasks.append(t)

    summary = (
        f"Smart Rescheduler moved {len(moved_tasks)} incomplete task(s) into open slots; {len(overflow_tasks)} overflow task(s)."
        if moved_tasks or overflow_tasks
        else "No tasks required rescheduling."
    )
    return {
        "updatedTasks": updated_tasks,
        "movedCount": len(moved_tasks),
        "movedTasks": moved_tasks,
        "overflowTasks": overflow_tasks,
        "summary": summary,
        "historyEntry": {
            "id": _uid("rs"),
            "date": from_date,
            "triggerType": trigger_type,
            "shiftId": next((b.get("shiftId") for b in today_blocks if b.get("shiftId")), None),
            "summary": summary,
            "movedTasks": moved_tasks,
            "overflowTasks": overflow_tasks,
            "sleepMinutesAfter": sleep_after,
            "createdAtIso": _utc_iso(),
        },
    }


def _uid(prefix: str) -> str:
    return f"{prefix}_{uuid.uuid4().hex[:8]}"


def apply_versioned_schedule_plan(
    store: dict[str, Any],
    date_str: str,
    plan: dict[str, Any],
    shift: Optional[dict[str, Any]],
    trigger_reason: str,
) -> int:
    versions = store.get("scheduleVersions", [])
    existing_nums = [int(v.get("versionNumber", 1)) for v in versions if v.get("date") == date_str]
    next_version = (max(existing_nums) + 1) if existing_nums else 1

    versioned_blocks = [{**b, "scheduleVersion": next_version} for b in plan["blocks"]]
    plan["blocks"] = versioned_blocks

    updated_versions = [
        {
            "id": f"sv_{date_str}_v{next_version}_{uuid.uuid4().hex[:4]}",
            "date": date_str,
            "versionNumber": next_version,
            "shiftId": shift["id"] if shift else None,
            "shiftCode": shift["code"] if shift else None,
            "templateId": plan.get("templateId"),
            "triggerReason": trigger_reason,
            "sleepMinutes": plan.get("sleepMinutes", MIN_PROTECTED_SLEEP_MINUTES),
            "availableFreeMinutes": plan.get("availableFreeMinutes", 0),
            "blocks": versioned_blocks,
            "createdAtIso": _utc_iso(),
            "isActive": True,
        }
    ] + [
        {**v, "isActive": False} if v.get("date") == date_str else v
        for v in versions
    ]

    store["scheduleVersions"] = updated_versions[:120]
    store["dailySchedules"] = [b for b in store.get("dailySchedules", []) if b.get("date") != date_str] + versioned_blocks
    return next_version


def check_alarm_sleep_protection(
    alarm_hhmm: str,
    alarm_type: str,
    date_str: str,
    daily_schedules: list[dict[str, Any]],
) -> tuple[bool, Optional[str]]:
    alarm_min = _hhmm_to_min(alarm_hhmm)
    prev_date = _add_days(date_str, -1)
    windows: list[tuple[int, int, str]] = []

    for b in daily_schedules:
        if b.get("date") == date_str:
            s = _hhmm_to_min(b["startTime"])
            e = s + int(b["durationMinutes"])
            if b.get("blockType") == "sleep":
                windows.append((max(0, s), min(1440, e), b["title"]))
            elif b.get("blockType") == "recovery" and (b.get("isProtected") or b.get("sourceShiftDate")):
                windows.append((max(0, s), min(1440, e), b["title"]))
        elif b.get("date") == prev_date and b.get("blockType") == "sleep":
            s = _hhmm_to_min(b["startTime"])
            e = s + int(b["durationMinutes"])
            if e > 1440:
                windows.append((0, e - 1440, f"{b['title']} (Overnight Cont.)"))

    for ws, we, title in windows:
        if ws <= alarm_min < we:
            if alarm_type == "wakeup":
                slept = (alarm_min - ws) + (120 if ws == 0 else 0)
                if slept >= MIN_PROTECTED_SLEEP_MINUTES:
                    continue
                return True, f"Wake-up alarm suppressed inside {title} to protect 6h+ sleep."
            return True, f"Alarm suppressed inside protected sleep/recovery window ({title})."
    return False, None


def evaluate_autonomous_routine_state(store: dict[str, Any], date_str: str, now_hhmm: str) -> dict[str, Any]:
    active_shift, is_off = resolve_shift_for_date_store(store, date_str)
    day_blocks = [b for b in store.get("dailySchedules", []) if b.get("date") == date_str]
    versions = [v for v in store.get("scheduleVersions", []) if v.get("date") == date_str]
    active_ver = next((v for v in versions if v.get("isActive")), versions[0] if versions else None)
    now_min = _hhmm_to_min(now_hhmm)

    rem_free = 0
    for b in day_blocks:
        if b.get("isCompleted") or b.get("blockType") not in ("focus", "personal"):
            continue
        bs = _hhmm_to_min(b["startTime"])
        be = bs + int(b["durationMinutes"])
        if be > now_min:
            rem_free += be - max(now_min, bs)

    rem_tasks = [t for t in store.get("tasks", []) if t.get("date", "") <= date_str and t.get("status") in ("pending", "in_progress")]
    rem_task_min = sum(int(t.get("durationMinutes", 0)) for t in rem_tasks)
    sleep_min = sum(int(b.get("durationMinutes", 0)) for b in day_blocks if b.get("blockType") == "sleep")

    return {
        "date": date_str,
        "nowHHMM": now_hhmm,
        "shiftId": active_shift["id"] if active_shift else None,
        "shiftName": active_shift["name"] if active_shift else "Off Day / Leave",
        "isOffDay": is_off,
        "activeVersionNumber": active_ver["versionNumber"] if active_ver else (1 if day_blocks else 0),
        "archivedVersionCount": len(versions),
        "remainingFreeMinutes": rem_free,
        "remainingTaskCount": len(rem_tasks),
        "remainingTaskMinutes": rem_task_min,
        "protectedSleepMinutes": sleep_min,
        "needsAutonomousSync": len(day_blocks) == 0 or len(versions) == 0,
    }

