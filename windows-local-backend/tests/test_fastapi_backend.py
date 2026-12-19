"""Full FastAPI + SQLAlchemy 2.0 integration tests (run on Windows/local venv via pytest)."""

import os
import tempfile
from pathlib import Path
import sys

tmp_db = tempfile.NamedTemporaryFile(suffix=".db", delete=False)
tmp_db.close()
os.environ["LIFESYNC_DATABASE_URL"] = f"sqlite:///{tmp_db.name}"

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402
from main import app  # noqa: E402


def test_checkin_duplicate_guard_breaks_checkout_and_corrections():
    with TestClient(app) as client:
        r_health = client.get("/api/health")
        assert r_health.status_code == 200
        assert r_health.json()["timezone"] == "Asia/Dhaka"

        # First check-in succeeds
        r_in = client.post("/api/attendance/checkin", json={"date": "2026-03-15", "shiftId": "shift_morning"})
        assert r_in.status_code == 200
        assert r_in.json()["record"]["date"] == "2026-03-15"

        # Duplicate check-in is blocked cleanly with HTTP 409
        r_dup = client.post("/api/attendance/checkin", json={"date": "2026-03-15", "shiftId": "shift_morning"})
        assert r_dup.status_code == 409

        # PC unlock event only logs reminder when not checked in on another day; never fabricates attendance
        r_pc = client.post("/api/system/pc-event", json={"eventType": "unlock", "details": "Test unlock"})
        assert r_pc.status_code == 200

        # Manual correction with pending approval status + explicit review
        r_corr = client.post(
            "/api/attendance/correct",
            json={
                "date": "2026-03-15",
                "reason": "Forgot morning punch adjustment test",
                "breakMinutes": 45,
                "approvalStatus": "pending",
            },
        )
        assert r_corr.status_code == 200
        corrs = r_corr.json()["store"]["attendanceCorrections"]
        assert len(corrs) >= 1
        assert corrs[0]["approvalStatus"] == "pending"

        r_rev = client.post(
            "/api/attendance/correction-review",
            json={"correctionId": corrs[0]["id"], "decision": "approved"},
        )
        assert r_rev.status_code == 200
        assert r_rev.json()["store"]["attendanceCorrections"][0]["approvalStatus"] == "approved"


def test_dynamic_shift_routines_and_smart_rescheduling_endpoints():
    with TestClient(app) as client:
        r_tpl = client.get("/api/routines/templates")
        assert r_tpl.status_code == 200
        assert len(r_tpl.json()["templates"]) == 3

        r_act = client.post(
            "/api/shifts/activate",
            json={"startDate": "2026-04-06", "endDate": "2026-04-07", "shiftId": "shift_night"},
        )
        assert r_act.status_code == 200
        assert r_act.json()["requiresConfirmation"] is False

        r_gen = client.post("/api/routines/generate", json={"date": "2026-04-07"})
        assert r_gen.status_code == 200
        plan = r_gen.json()["plan"]
        assert plan["sleepMinutes"] >= 360

        r_resched = client.post(
            "/api/routines/reschedule",
            json={"date": "2026-04-07", "exceptionType": "office_overtime", "extraMinutes": 120},
        )
        assert r_resched.status_code == 200
        assert r_resched.json()["plan"]["sleepMinutes"] >= 360

