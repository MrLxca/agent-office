param([switch]$Remove)

$ErrorActionPreference = 'Stop'
$officeTaskName = 'Agent-Buero'

if ($Remove) {
    $officeTask = Get-ScheduledTask -TaskName $officeTaskName -ErrorAction SilentlyContinue
    if ($officeTask) {
        if ($officeTask.State -eq 'Running') { Stop-ScheduledTask -TaskName $officeTaskName }
        Unregister-ScheduledTask -TaskName $officeTaskName -Confirm:$false
    }
    return
}

$officeEntry = Join-Path $PSScriptRoot 'server.mjs'
$officeNode = (Get-Command node.exe).Source
if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'node_modules/@modelcontextprotocol/sdk'))) {
    throw 'Bitte zuerst npm ci im Ordner agent-buero ausführen.'
}

$officeUser = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$officeAction = New-ScheduledTaskAction -Execute $officeNode -Argument ('"{0}"' -f $officeEntry) -WorkingDirectory $PSScriptRoot
$officeTrigger = New-ScheduledTaskTrigger -AtLogOn -User $officeUser
$officePrincipal = New-ScheduledTaskPrincipal -UserId $officeUser -LogonType Interactive -RunLevel Limited
$officeSettings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask -TaskName $officeTaskName -Action $officeAction -Trigger $officeTrigger `
    -Principal $officePrincipal -Settings $officeSettings -Description 'Startet das lokale T3-Agent-Büro und seinen MCP-Endpunkt.' -Force | Out-Null
Start-ScheduledTask -TaskName $officeTaskName
