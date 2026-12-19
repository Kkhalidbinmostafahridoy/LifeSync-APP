@echo off
setlocal
if not exist "windows-local-backend\pg_backups" mkdir "windows-local-backend\pg_backups"
for /f "tokens=1-3 delims=/- " %%a in ("%date%") do set DATESTAMP=%%c-%%a-%%b
set PGPASSWORD=postgres
pg_dump -U postgres -h localhost -p 5432 -F c -b -v -f "windows-local-backend\pg_backups\lifesync_db_%DATESTAMP%.dump" lifesync_db
echo PostgreSQL backup created in windows-local-backend\pg_backups\
endlocal
