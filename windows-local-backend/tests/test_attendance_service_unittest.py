import os
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from services.attendance_service import (
    calculate_attendance_metrics,
    dhaka_hhmm_to_utc_iso,
    get_shift_window,
    minutes_between_iso,
)


class AttendanceServiceTests(unittest.TestCase):
    def test_dhaka_night_shift_cross_date_window(self):
        start_iso, end_iso = get_shift_window("2026-03-10", "22:30", "08:00", True)
        self.assertEqual(start_iso, "2026-03-10T16:30:00Z")
        self.assertEqual(end_iso, "2026-03-11T02:00:00Z")
        self.assertEqual(minutes_between_iso(start_iso, end_iso), 570)

    def test_morning_shift_late_and_breaks(self):
        in_iso = dhaka_hhmm_to_utc_iso("2026-03-11", "08:30", 0)
        out_iso = dhaka_hhmm_to_utc_iso("2026-03-11", "18:15", 0)
        m = calculate_attendance_metrics(
            date_str="2026-03-11",
            shift_start_time="08:15",
            shift_end_time="17:15",
            is_overnight=False,
            shift_break_minutes=60,
            expected_net_minutes=480,
            grace_minutes=10,
            check_in_iso=in_iso,
            check_out_iso=out_iso,
            break_durations=[35, 15],
            overtime_threshold_minutes=15,
        )
        self.assertEqual(m["status"], "late")
        self.assertEqual(m["late_minutes"], 15)
        self.assertEqual(m["break_minutes"], 50)
        self.assertEqual(m["net_working_minutes"], 535)
        self.assertEqual(m["overtime_minutes"], 55)
        self.assertEqual(m["deficit_minutes"], 0)
        self.assertTrue(m["is_finalized"])

    def test_overnight_deficit_and_early_departure(self):
        in_iso = dhaka_hhmm_to_utc_iso("2026-03-11", "22:30", 0)
        out_iso = dhaka_hhmm_to_utc_iso("2026-03-11", "07:00", 1)
        m = calculate_attendance_metrics(
            date_str="2026-03-11",
            shift_start_time="22:30",
            shift_end_time="08:00",
            is_overnight=True,
            shift_break_minutes=60,
            expected_net_minutes=510,
            grace_minutes=10,
            check_in_iso=in_iso,
            check_out_iso=out_iso,
        )
        self.assertEqual(m["status"], "present")
        self.assertEqual(m["early_departure_minutes"], 60)
        self.assertEqual(m["net_working_minutes"], 450)
        self.assertEqual(m["deficit_minutes"], 60)


if __name__ == "__main__":
    unittest.main()
