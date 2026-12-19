import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from services.routine_planner_service import (  # noqa: E402
    MIN_PROTECTED_SLEEP_MINUTES,
    apply_versioned_schedule_plan,
    check_alarm_sleep_protection,
    default_routine_templates,
    evaluate_autonomous_routine_state,
    generate_shift_based_daily_plan,
    resolve_day_plan_for_store,
    resolve_shift_for_date_store,
    smart_reschedule_store_tasks,
)


def default_shifts():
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


def default_settings():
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
    }


class TestDynamicShiftRoutineService(unittest.TestCase):
    def setUp(self):
        self.shifts = default_shifts()
        self.morning = self.shifts[0]
        self.evening = self.shifts[1]
        self.night = self.shifts[2]
        self.templates = default_routine_templates()
        self.settings = default_settings()

    def test_three_independent_templates_have_11_categories(self):
        self.assertEqual(len(self.templates), 3)
        required = {
            "sleep", "prep", "commute_to", "office", "commute_home",
            "coding", "ai_mlops", "gov_prep", "exercise", "meal", "family",
        }
        for tpl in self.templates:
            self.assertGreaterEqual(tpl["minSleepMinutes"], MIN_PROTECTED_SLEEP_MINUTES)
            found_types = {a["activityType"] for a in tpl["activities"]}
            self.assertTrue(required.issubset(found_types))

    def test_night_shift_overnight_and_daytime_sleep_protection(self):
        plan_d1 = generate_shift_based_daily_plan(
            date="2026-04-06",
            shift=self.night,
            templates=self.templates,
            settings=self.settings,
        )
        night_office = next(b for b in plan_d1["blocks"] if b["activityType"] == "office")
        self.assertTrue(night_office["spansNextDay"])
        self.assertEqual(night_office["endDate"], "2026-04-07")

        plan_d2 = generate_shift_based_daily_plan(
            date="2026-04-07",
            shift=self.night,
            previous_day_shift=self.night,
            templates=self.templates,
            settings=self.settings,
        )
        self.assertGreaterEqual(plan_d2["sleepMinutes"], MIN_PROTECTED_SLEEP_MINUTES)
        sleep_blk = next(b for b in plan_d2["blocks"] if b.get("sourceShiftDate") == "2026-04-06" and b["activityType"] == "sleep")
        self.assertEqual(sleep_blk["startTime"], "09:45")
        # No morning focus block before daytime sleep ends
        for blk in plan_d2["blocks"]:
            if blk["blockType"] == "focus":
                self.assertGreaterEqual(blk["startTime"], sleep_blk["endTime"])

    def test_overtime_protects_6h_sleep_and_smart_rescheduler_moves_tasks(self):
        store = {
            "shifts": self.shifts,
            "shiftAssignments": [
                {"id": "sa1", "date": "2026-04-06", "shiftId": self.morning["id"]},
                {"id": "sa2", "date": "2026-04-07", "shiftId": self.morning["id"]},
            ],
            "shiftRoutineTemplates": self.templates,
            "holidays": [],
            "weekendSettings": {"weekdays": [5, 6]},
            "leaveRecords": [],
            "specialWorkDays": [],
            "settings": self.settings,
            "routineExceptions": [
                {"id": "ex1", "date": "2026-04-06", "exceptionType": "office_overtime", "extraMinutes": 240, "notes": "OT", "appliedAtIso": ""}
            ],
            "tasks": [
                {"id": "t1", "title": "API Coding", "categoryId": "cat_coding", "date": "2026-04-06", "startTime": "19:30", "endTime": "20:30", "durationMinutes": 60, "priority": "high", "status": "pending"},
                {"id": "t2", "title": "Impossible 12h Task", "categoryId": "cat_gov", "date": "2026-04-06", "startTime": "20:30", "endTime": "22:00", "durationMinutes": 720, "priority": "low", "status": "pending"},
            ],
            "dailySchedules": [],
        }
        plan = resolve_day_plan_for_store(store, "2026-04-06")
        self.assertGreaterEqual(plan["sleepMinutes"], MIN_PROTECTED_SLEEP_MINUTES)
        store["dailySchedules"] = plan["blocks"]
        rs = smart_reschedule_store_tasks(store, "2026-04-06", trigger_type="office_overtime")
        self.assertEqual(rs["movedCount"], 1)
        self.assertEqual(rs["movedTasks"][0]["toDate"], "2026-04-07")
        self.assertEqual(len(rs["overflowTasks"]), 1)
        self.assertEqual(rs["overflowTasks"][0]["taskId"], "t2")

    def test_night_to_morning_transition_non_overlap_and_effective_date_fallback(self):
        store = {
            "shifts": self.shifts,
            "shiftAssignments": [
                {"id": "sa1", "date": "2026-04-06", "effectiveDate": "2026-04-06", "shiftId": self.night["id"]},
                {"id": "sa2", "date": "2026-04-09", "effectiveDate": "2026-04-09", "shiftId": self.morning["id"]},
            ],
            "shiftRoutineTemplates": self.templates,
            "holidays": [],
            "weekendSettings": {"weekdays": [5, 6]},
            "leaveRecords": [],
            "specialWorkDays": [],
            "settings": self.settings,
            "routineExceptions": [],
            "tasks": [],
            "dailySchedules": [],
        }
        # Effective date fallback on 2026-04-08 must stay Night
        resolved_apr8, is_off_apr8 = resolve_shift_for_date_store(store, "2026-04-08")
        self.assertFalse(is_off_apr8)
        self.assertEqual(resolved_apr8["code"], "NIGHT")

        # Night -> Morning transition on 2026-04-09 must have zero overlaps and >= 360m sleep
        plan = resolve_day_plan_for_store(store, "2026-04-09")
        self.assertGreaterEqual(plan["sleepMinutes"], MIN_PROTECTED_SLEEP_MINUTES)
        blocks = sorted(plan["blocks"], key=lambda b: b["startTime"])
        for i in range(len(blocks) - 1):
            a_end = int(blocks[i]["startTime"][:2]) * 60 + int(blocks[i]["startTime"][3:]) + blocks[i]["durationMinutes"]
            b_start = int(blocks[i + 1]["startTime"][:2]) * 60 + int(blocks[i + 1]["startTime"][3:])
            self.assertLessEqual(a_end, b_start)

    def test_versioning_sleep_alarm_protection_and_autonomous_evaluation(self):
        store = {
            "shifts": self.shifts,
            "shiftAssignments": [
                {"id": "sa1", "date": "2026-04-06", "effectiveDate": "2026-04-06", "shiftId": self.morning["id"]},
            ],
            "shiftRoutineTemplates": self.templates,
            "holidays": [],
            "weekendSettings": {"weekdays": [5, 6]},
            "leaveRecords": [],
            "specialWorkDays": [],
            "settings": self.settings,
            "routineExceptions": [],
            "tasks": [
                {"id": "t1", "title": "System Design", "date": "2026-04-06", "durationMinutes": 60, "status": "pending"},
            ],
            "dailySchedules": [],
            "scheduleVersions": [],
        }
        plan_v1 = resolve_day_plan_for_store(store, "2026-04-06")
        ver_num = apply_versioned_schedule_plan(
            store,
            "2026-04-06",
            plan_v1,
            self.morning,
            "initial_test",
        )
        self.assertEqual(ver_num, 1)

        sleep_blk = next(b for b in store["dailySchedules"] if b["blockType"] == "sleep")
        blocked_night, _ = check_alarm_sleep_protection(
            "23:55",
            "study",
            "2026-04-06",
            store["dailySchedules"],
        )
        self.assertTrue(blocked_night)

        # Overnight sleep from 2026-04-06 spilling past midnight into 2026-04-07 must also block alarms at 01:00
        blocked_cont, _ = check_alarm_sleep_protection(
            "01:00",
            "coding",
            "2026-04-07",
            store["dailySchedules"],
        )
        self.assertTrue(blocked_cont)

        wake_blocked, _ = check_alarm_sleep_protection(
            sleep_blk["endTime"],
            "wakeup",
            "2026-04-07",
            store["dailySchedules"],
        )
        self.assertFalse(wake_blocked)

        ev = evaluate_autonomous_routine_state(store, "2026-04-06", "18:00")
        self.assertEqual(ev["activeVersionNumber"], 1)
        self.assertGreater(ev["remainingFreeMinutes"], 0)
        self.assertEqual(ev["remainingTaskMinutes"], 60)


if __name__ == "__main__":
    unittest.main()
