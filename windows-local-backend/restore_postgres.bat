@echo off
setlocal
if "%~1"=="" (
  echo Usage: restore_postgres.bat path\to\lifesync_db_backup.dump
  exit /b 1
)
set PGPASSWORD=postgres
pg_restore -U postgres -h localhost -p 5432 -d lifesync_db --clean --if-exists "%~1"
echo PostgreSQL database restored from %~1
endlocal
