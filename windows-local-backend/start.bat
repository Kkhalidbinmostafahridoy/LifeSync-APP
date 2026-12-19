@echo off
title LifeSync Personal OS (Asia/Dhaka - PostgreSQL 17)
echo Starting LifeSync Local Services...

REM 1. Start Python FastAPI + PostgreSQL 17 + APScheduler Windows Guardian on port 8000
if exist "windows-local-backend\.venv\Scripts\python.exe" (
  start "LifeSync FastAPI + PostgreSQL" cmd /k "cd windows-local-backend && .venv\Scripts\python.exe -m alembic upgrade head && .venv\Scripts\python.exe -m uvicorn main:app --host 127.0.0.1 --port 8000"
  timeout /t 3 /nobreak >nul
  start "LifeSync Windows Session Monitor" /min cmd /k "cd windows-local-backend && .venv\Scripts\python.exe windows_session_monitor.py"
)

REM 2. Start LifeSync Express + React Frontend wired to FastAPI PostgreSQL backend
start "LifeSync Web Workspace" cmd /k "set LIFESYNC_FASTAPI_URL=http://127.0.0.1:8000 && npm run start"

REM 3. Open browser automatically after 3 seconds
timeout /t 3 /nobreak >nul
start http://localhost:3000
