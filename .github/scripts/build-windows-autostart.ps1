$ErrorActionPreference = 'Stop'
$token = $env:GH_PROGRESS_TOKEN
$env:GH_PROGRESS_TOKEN = $null
$api = 'https://api.github.com/repos/' + $env:GITHUB_REPOSITORY + '/check-runs'
$headers = @{
    Authorization = 'Bearer ' + $token
    Accept = 'application/vnd.github+json'
    'X-GitHub-Api-Version' = '2026-03-10'
}
$checkId = $null
try {
    $body = @{
        name = 'Windows compiler progress'
        head_sha = $env:GITHUB_SHA
        status = 'in_progress'
        output = @{ title = 'Starting native build'; summary = 'Compiler process telemetry will update every 30 seconds.' }
    } | ConvertTo-Json -Depth 5
    $check = Invoke-RestMethod -Uri $api -Method Post -Headers $headers -Body $body -ContentType 'application/json' -TimeoutSec 15
    $checkId = $check.id
} catch { Write-Warning ('Progress reporting could not start: ' + $_.Exception.Message) }

$outFile = Join-Path $env:RUNNER_TEMP 'easytier-build.stdout.log'
$errFile = Join-Path $env:RUNNER_TEMP 'easytier-build.stderr.log'
$started = [DateTime]::UtcNow
$previousCpu = @{}
$build = Start-Process -FilePath $env:ComSpec -ArgumentList '/d /c pnpm exec tauri build --target x86_64-pc-windows-msvc --bundles nsis --ci -- --locked' -WorkingDirectory (Join-Path $env:GITHUB_WORKSPACE 'easytier-gui') -WindowStyle Hidden -RedirectStandardOutput $outFile -RedirectStandardError $errFile -PassThru
do {
    $now = [DateTime]::UtcNow
    $processes = @(Get-Process -Name rustc,cargo,link,rust-lld,cl,cmake,node -ErrorAction SilentlyContinue)
    $cpuDelta = 0.0
    $rows = foreach ($item in $processes) {
        $cpu = $item.TotalProcessorTime.TotalSeconds
        if ($previousCpu.ContainsKey($item.Id)) { $cpuDelta += [Math]::Max(0, $cpu - $previousCpu[$item.Id]) }
        $previousCpu[$item.Id] = $cpu
        '| {0} | {1} | {2:N1} | {3:N0} |' -f $item.ProcessName, $item.Id, $cpu, ($item.WorkingSet64 / 1MB)
    }
    $logs = @(Get-Item -LiteralPath $outFile,$errFile -ErrorAction SilentlyContinue)
    $latest = $logs | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
    $logAge = if ($latest) { [Math]::Round(($now - $latest.LastWriteTimeUtc).TotalSeconds) } else { -1 }
    $free = [Math]::Round((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1MB, 2)
    $tail = ((@(Get-Content -LiteralPath $outFile -Tail 5 -ErrorAction SilentlyContinue) + @(Get-Content -LiteralPath $errFile -Tail 12 -ErrorAction SilentlyContinue)) -join "`n")
    if ($token) { $tail = $tail.Replace($token, '[redacted]') }
    $summary = @(
        ('UTC: ' + $now.ToString('s'))
        ('Elapsed minutes: {0:N1}; CPU seconds since previous sample: {1:N1}; free RAM: {2} GiB; last log write: {3}s ago.' -f ($now - $started).TotalMinutes, $cpuDelta, $free, $logAge)
        '| Process | PID | Total CPU seconds | RAM MiB |'
        '| --- | --- | --- | --- |'
        $rows
        ''
        'Latest build output:'
        $tail
    ) -join "`n"
    Write-Output $summary
    if ($checkId) {
        try {
            $body = @{ output = @{ title = 'Native build process heartbeat'; summary = $summary } } | ConvertTo-Json -Depth 5
            Invoke-RestMethod -Uri ($api + '/' + $checkId) -Method Patch -Headers $headers -Body $body -ContentType 'application/json' -TimeoutSec 15 | Out-Null
        } catch { Write-Warning ('Progress update failed: ' + $_.Exception.Message) }
    }
} until ($build.WaitForExit(30000))
$build.WaitForExit()
$code = $build.ExitCode
Get-Content -LiteralPath $outFile,$errFile -Tail 60
if ($checkId) {
    try {
        $body = @{
            status = 'completed'
            conclusion = $(if ($code -eq 0) { 'success' } else { 'failure' })
            output = @{ title = ('Compiler exited: ' + $code); summary = $summary }
        } | ConvertTo-Json -Depth 5
        Invoke-RestMethod -Uri ($api + '/' + $checkId) -Method Patch -Headers $headers -Body $body -ContentType 'application/json' -TimeoutSec 15 | Out-Null
    } catch { Write-Warning ('Final progress update failed: ' + $_.Exception.Message) }
}
exit $code
