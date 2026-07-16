Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path -Path $PSScriptRoot -ChildPath 'tone-studio-common.ps1')

$context = Get-ToneStudioContext
$launcherMutex = $null
$exitCode = 0

try {
    $launcherMutex = Enter-ToneStudioLauncherLock
    $pidState = Read-ToneStudioPidRecord -Context $context

    if (-not $pidState.Exists) {
        $health = Get-ToneStudioHealth -Context $context
        $portState = Get-ToneStudioPortState -Context $context

        if ($health.IsHealthy) {
            throw "Tone Studio가 응답 중이지만 안전하게 확인할 PID 기록이 없습니다.`n프로세스를 임의로 종료하지 않았습니다."
        }

        if ($portState.IsOpen) {
            throw "127.0.0.1:4310 포트를 다른 프로세스가 사용 중입니다.`n해당 프로세스는 종료하지 않았습니다."
        }

        Write-Host 'Tone Studio는 이미 종료되어 있습니다.' -ForegroundColor Green
        return
    }

    if (-not $pidState.IsValid) {
        throw "PID 기록을 안전하게 확인할 수 없어 어떤 프로세스도 종료하지 않았습니다.`n$($pidState.Detail)`n파일을 확인해 주세요: $($context.PidFile)"
    }

    $managedProcess = Test-ToneStudioManagedProcess -Context $context -Record $pidState.Record
    if (-not $managedProcess.IsRunning) {
        Remove-ToneStudioPidRecord -Context $context
        Write-Host 'Tone Studio는 이미 종료되어 있습니다. 오래된 PID 기록을 정리했습니다.' -ForegroundColor Green
        return
    }

    if (-not $managedProcess.IsMatch) {
        throw "PID와 명령 경로가 Tone Studio 서버와 일치하지 않아 해당 프로세스를 종료하지 않았습니다.`n$($managedProcess.Detail)"
    }

    # Revalidate immediately before terminating to reduce the chance of acting on a reused PID.
    $managedProcess = Test-ToneStudioManagedProcess -Context $context -Record $pidState.Record
    if (-not ($managedProcess.IsRunning -and $managedProcess.IsMatch)) {
        throw "종료 직전 프로세스 상태가 바뀌어 안전을 위해 중단했습니다.`n$($managedProcess.Detail)"
    }

    # Stop only the revalidated Next.js host. Its stdio-backed Codex child exits
    # when the host closes its pipes; recursively killing the whole tree can
    # fail on short-lived Codex helper processes and leave the host running.
    try {
        Stop-Process -Id $pidState.Record.Pid -Force -ErrorAction Stop
    }
    catch {
        throw "검증된 Tone Studio 서버를 종료하지 못했습니다.`n$($_.Exception.Message)"
    }

    $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
    while ($stopwatch.Elapsed.TotalSeconds -lt 8 -and
        $null -ne (Get-Process -Id $pidState.Record.Pid -ErrorAction SilentlyContinue)) {
        Start-Sleep -Milliseconds 250
    }

    $remainingProcess = Get-Process -Id $pidState.Record.Pid -ErrorAction SilentlyContinue
    if ($null -ne $remainingProcess) {
        throw 'Tone Studio 서버를 종료하지 못했습니다. PID 기록은 유지했습니다.'
    }

    Remove-ToneStudioPidRecord -Context $context

    $portState = Get-ToneStudioPortState -Context $context
    if ($portState.IsOpen) {
        throw "기록된 Tone Studio 서버는 종료했지만 127.0.0.1:4310 포트가 여전히 사용 중입니다.`n새로 포트를 점유한 프로세스는 종료하지 않았습니다."
    }

    Write-Host 'Tone Studio를 종료했습니다.' -ForegroundColor Green
}
catch {
    $exitCode = 1
    [Console]::Error.WriteLine('')
    [Console]::Error.WriteLine("Tone Studio를 종료하지 못했습니다.`n$($_.Exception.Message)")
}
finally {
    if ($null -ne $launcherMutex) {
        Exit-ToneStudioLauncherLock -Mutex $launcherMutex
    }
}

exit $exitCode
