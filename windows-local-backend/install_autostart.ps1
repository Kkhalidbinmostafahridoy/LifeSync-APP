# Run as Administrator in PowerShell to register LifeSync auto-start when Windows logs in
$RepoPath = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$Action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c `"$RepoPath\windows-local-backend\start.bat`"" -WorkingDirectory $RepoPath
$Trigger = New-ScheduledTaskTrigger -AtLogOn
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
Register-ScheduledTask -TaskName "LifeSyncPersonalOS" -Action $Action -Trigger $Trigger -Settings $Settings -Force
Write-Host "LifeSync auto-start scheduled task registered successfully."
