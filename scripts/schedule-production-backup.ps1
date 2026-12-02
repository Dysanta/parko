param(
    [string]$Distribution = 'Ubuntu',
    [string]$LinuxUser = 'dysantab',
    [string]$BackupScript = '/home/dysantab/Parking app/scripts/backup-production.sh',
    [string]$At = '22:00'
)

$ErrorActionPreference = 'Stop'
$taskName = 'PARKO - Sauvegarde quotidienne'
$wsl = (Get-Command wsl.exe).Source
$powershell = Join-Path $PSHOME 'powershell.exe'
$desktop = (Get-Process -Name 'Docker Desktop' -ErrorAction SilentlyContinue |
    Select-Object -First 1 -ExpandProperty Path)
if (-not $desktop) {
    $desktop = @(
        (Join-Path $env:LOCALAPPDATA 'Programs\DockerDesktop\Docker Desktop.exe'),
        (Join-Path $env:ProgramFiles 'Docker\Docker\Docker Desktop.exe')
    ) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (-not $desktop) { throw 'Docker Desktop est introuvable.' }

function Quote-PowerShell([string]$Value) { "'" + $Value.Replace("'", "''") + "'" }

$wslArg = Quote-PowerShell $wsl
$desktopArg = Quote-PowerShell $desktop
$distroArg = Quote-PowerShell $Distribution
$userArg = Quote-PowerShell $LinuxUser
$backupArg = Quote-PowerShell $BackupScript

$command = @"
& $wslArg -d $distroArg -u $userArg -- /usr/bin/bash -c 'timeout 5 docker info >/dev/null 2>&1'
if (`$LASTEXITCODE -ne 0) { Start-Process -FilePath $desktopArg }
& $wslArg -d $distroArg -u $userArg -- /usr/bin/bash $backupArg
exit `$LASTEXITCODE
"@
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
$action = New-ScheduledTaskAction -Execute $powershell `
    -Argument "-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand $encoded"
$time = [DateTime]::ParseExact($At, 'HH:mm', [Globalization.CultureInfo]::InvariantCulture)
$trigger = New-ScheduledTaskTrigger -Daily -At $time
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 2 `
    -RestartInterval (New-TimeSpan -Minutes 10) -ExecutionTimeLimit (New-TimeSpan -Hours 1)
$principal = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) `
    -LogonType Interactive -RunLevel Limited

Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger `
    -Settings $settings -Principal $principal -Description 'Sauvegarde chiffrée de PARKO depuis Ubuntu WSL.' -Force |
    Out-Null
Get-ScheduledTaskInfo -TaskName $taskName | Select-Object TaskName, NextRunTime
