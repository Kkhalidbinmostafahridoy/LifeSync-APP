# LifeSync — Personal Attendance & Intelligent Life Management System

Single-user personal Command Center for Windows PC built for **Asia/Dhaka (UTC+6)** shift attendance, audit-safe corrections, commute/home transitions, protected 6-hour sleep scheduling, focus time tracking, and goal analytics.

---

## Architecture

### 1. Live Preview Mode (AI Studio / Linux Sandbox)
- **Frontend**: React 19, TypeScript, Vite, Tailwind CSS, Recharts, Lucide Icons
- **Server & Relational Store**: Express (`server.ts`) backed by ACID relational SQLite (`node:sqlite` `DatabaseSync` in `.lifesync-data/lifesync.db`, `WAL` mode, foreign keys, unique constraints, transactions)
- **Source of Truth**: All workspace data loads from `/api/store` (no `localStorage` source of truth).

### 2. Local Windows Production Mode (PostgreSQL 17 + FastAPI + Alembic)
Located in `windows-local-backend/`:
- **Database**: PostgreSQL 17+ (`lifesync_db`) via SQLAlchemy 2.0 + `psycopg` 3 + Alembic migrations
- **Backend**: FastAPI (`main.py`) with `APScheduler` Attendance Guardian, startup missed-alarm reconciliation, Pandas + OpenPyXL Excel export, and Windows Toast alerts (`winotify`)
- **Workstation Session Hook**: `windows_session_monitor.py` listens to Win32 `WM_WTSSESSION_CHANGE` (`lock` / `unlock`) + `startup` events and triggers Guardian reminder checks without ever fabricating attendance timestamps
- **Unified Proxy**: Setting `LIFESYNC_FASTAPI_URL=http://127.0.0.1:8000` (handled automatically in `windows-local-backend/start.bat`) routes all `/api/*` calls through Express directly to FastAPI + PostgreSQL 17.

---

## Windows 11/10 + PostgreSQL 17 Setup Guide

### Prerequisites
1. **Node.js 22+** (`node -v`)
2. **Python 3.11+** (`python --version`)
3. **PostgreSQL 17+** installed locally on Windows

### Step 1: Create PostgreSQL Database
Open **pgAdmin** or **SQL Shell (psql)** and run:
```sql
CREATE DATABASE lifesync_db;
```
Copy `windows-local-backend\.env.example` to `windows-local-backend\.env` and update your PostgreSQL username/password if different from `postgres:postgres`.

### Step 2: Install Dependencies & Run Alembic Migrations
```bat
npm install
npm run build

cd windows-local-backend
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
alembic upgrade head
```

### Step 3: Launch LifeSync
Double-click `windows-local-backend\start.bat` (or run from repo root):
```bat
windows-local-backend\start.bat
```
This launches:
1. Alembic schema verification + FastAPI + APScheduler Guardian (`http://127.0.0.1:8000`)
2. Windows Lock/Unlock Session Monitor (`windows_session_monitor.py`)
3. Express + React workspace wired to PostgreSQL (`http://localhost:3000`)

### Step 4: Enable Automatic Windows Startup
Run PowerShell **as Administrator**:
```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
.\windows-local-backend\install_autostart.ps1
```

### Backups & Disaster Recovery
- **PostgreSQL native dump**: `windows-local-backend\backup_postgres.bat` (`pg_dump -F c`)
- **PostgreSQL restore**: `windows-local-backend\restore_postgres.bat path\to\backup.dump`
- **In-App JSON snapshots**: Settings -> Database Backup & Restore

---

## Operational Honesty (Alerts & Windows Sleep)
- **Browser Notifications & Audio Chimes** work while the LifeSync browser tab is open.
- **Windows Toast Notifications & Lock/Unlock Reminders** work even when the browser is closed, as long as `start.bat` (FastAPI + Session Monitor) is running and Windows is awake.
- **When Windows is asleep, hibernated, or powered off**, no background software can execute timers; on next boot/startup, `reconcile_missed_alarms_on_startup` and the Attendance Guardian automatically detect and report missed alarms and incomplete punches.
- **Zero Fabrication Guarantee**: PC startup or unlock events never fabricate Check-In or Check-Out records.

---

## Running Automated Tests
- **Frontend & Relational Store Tests (Node/TypeScript)**:
  ```bash
  npx tsx --test tests/lifesync.test.ts
  ```
- **FastAPI + SQLAlchemy Backend Tests (Python)**:
  ```bash
  cd windows-local-backend
  pytest -v tests/test_fastapi_backend.py
  ```
