Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

. (Join-Path -Path $PSScriptRoot -ChildPath 'tone-studio-common.ps1')

$context = Get-ToneStudioContext
$launcherMutex = $null
$exitCode = 0

try {
    $launcherMutex = Enter-ToneStudioLauncherLock

    $health = Get-ToneStudioHealth -Context $context
    if ($health.IsHealthy) {
        Write-Host 'Tone Studio가 이미 실행 중입니다. 브라우저를 엽니다.' -ForegroundColor Green
        Open-ToneStudioBrowser -Context $context
        return
    }

    $pidState = Read-ToneStudioPidRecord -Context $context
    if ($pidState.Exists) {
        if (-not $pidState.IsValid) {
            throw "기존 PID 기록을 안전하게 확인할 수 없습니다. 다른 프로세스는 종료하지 않았습니다.`n$($pidState.Detail)`n파일을 확인해 주세요: $($context.PidFile)"
        }

        $managedProcess = Test-ToneStudioManagedProcess -Context $context -Record $pidState.Record
        if ($managedProcess.IsRunning -and -not $managedProcess.IsMatch) {
            throw "PID 기록과 현재 프로세스가 일치하지 않습니다. 해당 프로세스는 종료하지 않았습니다.`n$($managedProcess.Detail)`n파일을 확인해 주세요: $($context.PidFile)"
        }

        if ($managedProcess.IsRunning -and $managedProcess.IsMatch) {
            Write-Host 'Tone Studio 서버가 준비되는 중입니다. 잠시 기다립니다...'
            $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
            while ($stopwatch.Elapsed.TotalSeconds -lt 15) {
                Start-Sleep -Milliseconds 500
                $health = Get-ToneStudioHealth -Context $context
                if ($health.IsHealthy) {
                    Write-Host 'Tone Studio가 준비되었습니다. 브라우저를 엽니다.' -ForegroundColor Green
                    Open-ToneStudioBrowser -Context $context
                    return
                }

                if ($null -eq (Get-Process -Id $pidState.Record.Pid -ErrorAction SilentlyContinue)) {
                    break
                }
            }

            throw "기록된 Tone Studio 프로세스가 정상 상태가 아닙니다. 중복 실행하지 않았습니다.`n'Tone Studio 종료'를 실행한 뒤 다시 시도해 주세요."
        }

        Remove-ToneStudioPidRecord -Context $context
        Write-Host '종료된 서버의 오래된 PID 기록을 정리했습니다.'
    }

    $portState = Get-ToneStudioPortState -Context $context
    if ($portState.IsOpen) {
        throw "127.0.0.1:4310 포트를 다른 프로세스가 사용 중이거나 정상 상태가 아닌 서버가 응답 중입니다.`n안전을 위해 해당 프로세스를 종료하거나 새 서버를 시작하지 않았습니다."
    }

    $nodeModulesDirectory = Join-Path -Path $context.ProjectRoot -ChildPath 'node_modules'
    if (-not (Test-Path -LiteralPath $nodeModulesDirectory -PathType Container)) {
        throw "필요한 프로그램 파일(node_modules)이 없습니다.`n먼저 Tone Studio 폴더에서 'npm install'을 실행해 주세요."
    }

    if (-not (Test-Path -LiteralPath $context.NextCli -PathType Leaf)) {
        throw "Next.js 실행 파일을 찾을 수 없습니다.`nTone Studio 폴더에서 'npm install'을 다시 실행해 주세요."
    }

    $nextBuildDirectory = Join-Path -Path $context.ProjectRoot -ChildPath '.next'
    if (-not (Test-Path -LiteralPath $nextBuildDirectory -PathType Container) -or
        -not (Test-Path -LiteralPath $context.BuildIdFile -PathType Leaf)) {
        throw "실행용 화면 파일(.next)이 준비되지 않았습니다.`nTone Studio 폴더에서 'npm run build'를 먼저 실행해 주세요."
    }

    try {
        $nodeCommand = Get-Command -Name 'node.exe' -CommandType Application -ErrorAction Stop |
            Select-Object -First 1
    }
    catch {
        throw "Node.js를 찾을 수 없습니다. Node.js를 설치한 뒤 다시 시도해 주세요.`n원인: $($_.Exception.Message)"
    }
    if ($null -eq $nodeCommand -or [string]::IsNullOrWhiteSpace([string]$nodeCommand.Path)) {
        throw "Node.js를 찾을 수 없습니다.`nNode.js를 설치한 뒤 다시 시도해 주세요."
    }
    $nodeExecutable = [System.IO.Path]::GetFullPath([string]$nodeCommand.Path)

    [System.IO.Directory]::CreateDirectory($context.RuntimeDirectory) | Out-Null

    # Do not let machine-level API settings change this app from ChatGPT account auth to API billing.
    $blockedApiSettings = @(
        'OPENAI_API_KEY',
        'CODEX_API_KEY',
        'OPENAI_BASE_URL',
        'OPENAI_ORG_ID',
        'OPENAI_PROJECT_ID'
    )
    foreach ($settingName in $blockedApiSettings) {
        $settingPath = 'Env:' + $settingName
        if (Test-Path -LiteralPath $settingPath) {
            Remove-Item -LiteralPath $settingPath -ErrorAction Stop
        }
        if (Test-Path -LiteralPath $settingPath) {
            throw "API 비용 방지를 위해 $settingName 값을 실행 환경에서 제거하지 못했습니다."
        }
    }

    $quotedNextCli = '"' + $context.NextCli + '"'
    $serverArguments = "$quotedNextCli start --hostname $($context.HostAddress) --port $($context.Port)"
    $serverProcess = Start-Process `
        -FilePath $nodeExecutable `
        -ArgumentList $serverArguments `
        -WorkingDirectory $context.ProjectRoot `
        -WindowStyle Hidden `
        -RedirectStandardOutput $context.StdOutLog `
        -RedirectStandardError $context.StdErrLog `
        -PassThru `
        -ErrorAction Stop

    try {
        Write-ToneStudioPidRecord `
            -Context $context `
            -Process $serverProcess `
            -NodeExecutable $nodeExecutable
    }
    catch {
        if ($null -ne (Get-Process -Id $serverProcess.Id -ErrorAction SilentlyContinue)) {
            Stop-Process -Id $serverProcess.Id -Force -ErrorAction SilentlyContinue
        }
        throw "서버 PID 기록을 저장하지 못해 방금 시작한 서버를 중단했습니다.`n$($_.Exception.Message)"
    }

    Write-Host 'Tone Studio를 시작하고 있습니다...'
    $stopwatch = [System.Diagnostics.Stopwatch]::StartNew()
    $lastHealthDetail = $health.Detail

    while ($stopwatch.Elapsed.TotalSeconds -lt 45) {
        Start-Sleep -Milliseconds 500
        $health = Get-ToneStudioHealth -Context $context
        $lastHealthDetail = $health.Detail

        if ($health.IsHealthy) {
            Write-Host 'Tone Studio가 준비되었습니다. 브라우저를 엽니다.' -ForegroundColor Green
            Open-ToneStudioBrowser -Context $context
            return
        }

        if ($null -eq (Get-Process -Id $serverProcess.Id -ErrorAction SilentlyContinue)) {
            Remove-ToneStudioPidRecord -Context $context
            $errorTail = ''
            if (Test-Path -LiteralPath $context.StdErrLog -PathType Leaf) {
                $errorTail = (Get-Content -LiteralPath $context.StdErrLog -Tail 8 -ErrorAction SilentlyContinue) -join [Environment]::NewLine
            }

            if ([string]::IsNullOrWhiteSpace($errorTail)) {
                $errorTail = '서버 오류 기록이 비어 있습니다.'
            }
            throw "Tone Studio 서버가 시작 직후 종료되었습니다.`n$errorTail"
        }
    }

    throw "서버 프로세스는 실행 중이지만 45초 안에 준비되지 않았습니다. 자동 종료하거나 재시작하지 않았습니다.`n최근 상태: $lastHealthDetail`n오류 기록: $($context.StdErrLog)"
}
catch {
    $exitCode = 1
    [Console]::Error.WriteLine('')
    [Console]::Error.WriteLine("Tone Studio를 시작하지 못했습니다.`n$($_.Exception.Message)")
}
finally {
    if ($null -ne $launcherMutex) {
        Exit-ToneStudioLauncherLock -Mutex $launcherMutex
    }
}

exit $exitCode
