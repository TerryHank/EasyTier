# Embedded in the GUI executable; no external setup script is required.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Import-Module ScheduledTasks -ErrorAction Stop
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$name = 'EasyTier-GUI-Autostart-' + $sid
$description = 'EasyTier GUI native silent autostart v1'
$task = Get-ScheduledTask -TaskPath '\' -TaskName $name -ErrorAction SilentlyContinue
if ($task -and $task.Description -ne $description) {
    throw 'A task with this name belongs to another application.'
}
switch ($env:EASYTIER_AUTOSTART_ACTION) {
    'get' {
        $enabled = $task -and $task.Settings.Enabled -and
            $task.Actions[0].Execute -eq $env:EASYTIER_AUTOSTART_EXE -and
            $task.Actions[0].Arguments -eq '--autostart'
    }
    'enable' {
        $exe = $env:EASYTIER_AUTOSTART_EXE
        if (-not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'GUI executable not found.' }
        $action = New-ScheduledTaskAction -Execute $exe -Argument '--autostart' -WorkingDirectory (Split-Path -Parent $exe)
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $sid
        $trigger.Delay = 'PT5S'
        $principal = New-ScheduledTaskPrincipal -UserId $sid -LogonType Interactive -RunLevel Highest
        $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero)
        Register-ScheduledTask -TaskPath '\' -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description $description -Force | Out-Null
        $check = Get-ScheduledTask -TaskPath '\' -TaskName $name
        if ($check.Actions[0].Execute -ne $exe -or $check.Actions[0].Arguments -ne '--autostart' -or
            [string]$check.Principal.RunLevel -ne 'Highest' -or [string]$check.Principal.LogonType -ne 'Interactive') {
            throw 'Windows logon startup verification failed.'
        }
        # Retire only the known task from the earlier one-click setup after the new task is verified.
        $legacy = Get-ScheduledTask -TaskPath '\' -TaskName ('EasyTier-GUI-Silent-' + $sid) -ErrorAction SilentlyContinue
        if ($legacy -and $legacy.Description -like 'EasyTierGuiSilentAutostart-v1 *') {
            Disable-ScheduledTask -InputObject $legacy | Out-Null
        }
        $enabled = $true
    }
    'disable' {
        if ($task) { Unregister-ScheduledTask -TaskPath '\' -TaskName $name -Confirm:$false }
        $enabled = $false
    }
    default { throw 'Unknown autostart operation.' }
}
if ($enabled) { [Console]::WriteLine('true') } else { [Console]::WriteLine('false') }
