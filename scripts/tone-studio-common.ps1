Set-StrictMode -Version Latest

function Get-ToneStudioContext {
    $projectRoot = [System.IO.Path]::GetFullPath((Join-Path -Path $PSScriptRoot -ChildPath '..'))
    $runtimeDirectory = Join-Path -Path $projectRoot -ChildPath 'data\runtime'

    [PSCustomObject]@{
        ProjectRoot      = $projectRoot
        RuntimeDirectory = $runtimeDirectory
        PidFile          = Join-Path -Path $runtimeDirectory -ChildPath 'tone-studio.pid.json'
        StdOutLog        = Join-Path -Path $runtimeDirectory -ChildPath 'server.stdout.log'
        StdErrLog        = Join-Path -Path $runtimeDirectory -ChildPath 'server.stderr.log'
        NextCli          = Join-Path -Path $projectRoot -ChildPath 'node_modules\next\dist\bin\next'
        BuildIdFile      = Join-Path -Path $projectRoot -ChildPath '.next\BUILD_ID'
        HostAddress      = '127.0.0.1'
        Port             = 4310
        BaseUrl          = 'http://127.0.0.1:4310'
        HealthUrl        = 'http://127.0.0.1:4310/api/health'
    }
}

function Enter-ToneStudioLauncherLock {
    $mutex = New-Object System.Threading.Mutex($false, 'Local\ToneStudio-4310-Launcher')

    try {
        if (-not $mutex.WaitOne(10000)) {
            throw '다른 Tone Studio 시작 또는 종료 작업이 진행 중입니다. 잠시 후 다시 시도해 주세요.'
        }
    }
    catch [System.Threading.AbandonedMutexException] {
        # The abandoned mutex is acquired by this thread, so it is safe to continue.
    }
    catch {
        $mutex.Dispose()
        throw
    }

    return $mutex
}

function Exit-ToneStudioLauncherLock {
    param(
        [Parameter(Mandatory = $true)]
        [System.Threading.Mutex]$Mutex
    )

    try {
        $Mutex.ReleaseMutex()
    }
    finally {
        $Mutex.Dispose()
    }
}

function Get-ToneStudioHealth {
    param(
        [Parameter(Mandatory = $true)]
        [PSCustomObject]$Context
    )

    try {
        $response = Invoke-WebRequest `
            -Uri $Context.HealthUrl `
            -Method Get `
            -Headers @{ Accept = 'application/json' } `
            -TimeoutSec 2 `
            -UseBasicParsing `
            -ErrorAction Stop

        if ([int]$response.StatusCode -ne 200) {
            return [PSCustomObject]@{
                IsHealthy = $false
                Detail    = "상태 확인이 HTTP $($response.StatusCode)을 반환했습니다."
            }
        }

        $payload = $response.Content | ConvertFrom-Json -ErrorAction Stop
        $propertyNames = @($payload.PSObject.Properties.Name)
        $hasExpectedShape = `
            $propertyNames -contains 'ok' -and `
            $propertyNames -contains 'app' -and `
            $payload.ok -is [bool] -and `
            $payload.ok -eq $true -and `
            $payload.app -is [string] -and `
            $payload.app -ceq 'tone-studio'

        if (-not $hasExpectedShape) {
            return [PSCustomObject]@{
                IsHealthy = $false
                Detail    = '4310 포트에서 응답은 받았지만 Tone Studio 상태 응답이 아닙니다.'
            }
        }

        return [PSCustomObject]@{
            IsHealthy = $true
            Detail    = 'Tone Studio가 정상 실행 중입니다.'
        }
    }
    catch {
        return [PSCustomObject]@{
            IsHealthy = $false
            Detail    = $_.Exception.Message
        }
    }
}

function Get-ToneStudioPortState {
    param(
        [Parameter(Mandatory = $true)]
        [PSCustomObject]$Context
    )

    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $connection = $client.ConnectAsync($Context.HostAddress, $Context.Port)
        if (-not $connection.Wait(700)) {
            return [PSCustomObject]@{
                IsOpen = $false
                Detail = '연결 시간이 초과되었습니다.'
            }
        }

        if ($connection.IsFaulted -or -not $client.Connected) {
            return [PSCustomObject]@{
                IsOpen = $false
                Detail = '포트가 열려 있지 않습니다.'
            }
        }

        return [PSCustomObject]@{
            IsOpen = $true
            Detail = '포트가 사용 중입니다.'
        }
    }
    catch {
        return [PSCustomObject]@{
            IsOpen = $false
            Detail = $_.Exception.Message
        }
    }
    finally {
        $client.Dispose()
    }
}

function Test-ToneStudioPathEqual {
    param(
        [Parameter(Mandatory = $true)]
        [string]$Left,

        [Parameter(Mandatory = $true)]
        [string]$Right
    )

    try {
        $normalizedLeft = [System.IO.Path]::GetFullPath($Left).TrimEnd('\')
        $normalizedRight = [System.IO.Path]::GetFullPath($Right).TrimEnd('\')
    }
    catch {
        return $false
    }

    return [string]::Equals(
        $normalizedLeft,
        $normalizedRight,
        [System.StringComparison]::OrdinalIgnoreCase
    )
}

function Read-ToneStudioPidRecord {
    param(
        [Parameter(Mandatory = $true)]
        [PSCustomObject]$Context
    )

    if (-not (Test-Path -LiteralPath $Context.PidFile -PathType Leaf)) {
        return [PSCustomObject]@{
            Exists  = $false
            IsValid = $false
            Detail  = 'PID 기록이 없습니다.'
            Record  = $null
        }
    }

    try {
        $record = Get-Content -LiteralPath $Context.PidFile -Raw -ErrorAction Stop |
            ConvertFrom-Json -ErrorAction Stop
        $propertyNames = @($record.PSObject.Properties.Name)
        $requiredProperties = @(
            'schemaVersion',
            'pid',
            'projectRoot',
            'nodeExecutable',
            'nextCli',
            'processStartUtc'
        )

        foreach ($requiredProperty in $requiredProperties) {
            if ($propertyNames -notcontains $requiredProperty) {
                throw "PID 기록에 '$requiredProperty' 값이 없습니다."
            }
        }

        $parsedPid = 0
        if (-not [int]::TryParse([string]$record.pid, [ref]$parsedPid) -or $parsedPid -le 0) {
            throw 'PID 기록의 프로세스 번호가 올바르지 않습니다.'
        }

        if ([int]$record.schemaVersion -ne 1) {
            throw '지원하지 않는 PID 기록 형식입니다.'
        }

        if (-not (Test-ToneStudioPathEqual -Left ([string]$record.projectRoot) -Right $Context.ProjectRoot)) {
            throw 'PID 기록의 프로젝트 경로가 현재 Tone Studio와 다릅니다.'
        }

        if (-not (Test-ToneStudioPathEqual -Left ([string]$record.nextCli) -Right $Context.NextCli)) {
            throw 'PID 기록의 Next.js 실행 경로가 현재 Tone Studio와 다릅니다.'
        }

        $processStartUtc = [DateTime]::Parse(
            [string]$record.processStartUtc,
            [System.Globalization.CultureInfo]::InvariantCulture,
            [System.Globalization.DateTimeStyles]::RoundtripKind
        ).ToUniversalTime()

        return [PSCustomObject]@{
            Exists  = $true
            IsValid = $true
            Detail  = 'PID 기록이 유효합니다.'
            Record  = [PSCustomObject]@{
                SchemaVersion   = 1
                Pid             = $parsedPid
                ProjectRoot     = [string]$record.projectRoot
                NodeExecutable  = [string]$record.nodeExecutable
                NextCli         = [string]$record.nextCli
                ProcessStartUtc = $processStartUtc
            }
        }
    }
    catch {
        return [PSCustomObject]@{
            Exists  = $true
            IsValid = $false
            Detail  = $_.Exception.Message
            Record  = $null
        }
    }
}

function Test-ToneStudioManagedProcess {
    param(
        [Parameter(Mandatory = $true)]
        [PSCustomObject]$Context,

        [Parameter(Mandatory = $true)]
        [PSCustomObject]$Record
    )

    try {
        $processInfo = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId = $($Record.Pid)" -ErrorAction Stop
    }
    catch {
        return [PSCustomObject]@{
            IsRunning = $false
            IsMatch   = $false
            Detail    = "프로세스 정보를 확인하지 못했습니다: $($_.Exception.Message)"
        }
    }

    if ($null -eq $processInfo) {
        return [PSCustomObject]@{
            IsRunning = $false
            IsMatch   = $false
            Detail    = '기록된 프로세스가 이미 종료되었습니다.'
        }
    }

    if ([string]::IsNullOrWhiteSpace([string]$processInfo.ExecutablePath)) {
        return [PSCustomObject]@{
            IsRunning = $true
            IsMatch   = $false
            Detail    = '실행 파일 경로를 확인할 수 없어 안전하게 처리할 수 없습니다.'
        }
    }

    if (-not (Test-ToneStudioPathEqual -Left ([string]$processInfo.ExecutablePath) -Right $Record.NodeExecutable)) {
        return [PSCustomObject]@{
            IsRunning = $true
            IsMatch   = $false
            Detail    = '같은 프로세스 번호를 다른 프로그램이 사용 중입니다.'
        }
    }

    if ([string]::IsNullOrWhiteSpace([string]$processInfo.CommandLine)) {
        return [PSCustomObject]@{
            IsRunning = $true
            IsMatch   = $false
            Detail    = '명령 실행 경로를 확인할 수 없어 안전하게 처리할 수 없습니다.'
        }
    }

    $normalizedCommandLine = ([string]$processInfo.CommandLine).Replace('/', '\')
    $normalizedNextCli = $Context.NextCli.Replace('/', '\')
    $hasExpectedCli = $normalizedCommandLine.IndexOf(
        $normalizedNextCli,
        [System.StringComparison]::OrdinalIgnoreCase
    ) -ge 0
    $hasStartCommand = $normalizedCommandLine -match '(?i)(?:^|\s)start(?:\s|$)'
    $hasHost = $normalizedCommandLine -match '(?i)--hostname\s+127\.0\.0\.1(?:\s|$)'
    $hasPort = $normalizedCommandLine -match '(?i)--port\s+4310(?:\s|$)'

    if (-not ($hasExpectedCli -and $hasStartCommand -and $hasHost -and $hasPort)) {
        return [PSCustomObject]@{
            IsRunning = $true
            IsMatch   = $false
            Detail    = '프로세스 명령이 이 Tone Studio 서버와 일치하지 않습니다.'
        }
    }

    $actualStartUtc = ([DateTime]$processInfo.CreationDate).ToUniversalTime()
    if ([Math]::Abs(($actualStartUtc - $Record.ProcessStartUtc).TotalSeconds) -gt 5) {
        return [PSCustomObject]@{
            IsRunning = $true
            IsMatch   = $false
            Detail    = '프로세스 시작 시각이 PID 기록과 일치하지 않습니다.'
        }
    }

    return [PSCustomObject]@{
        IsRunning = $true
        IsMatch   = $true
        Detail    = '관리 중인 Tone Studio 서버 프로세스입니다.'
    }
}

function Write-ToneStudioPidRecord {
    param(
        [Parameter(Mandatory = $true)]
        [PSCustomObject]$Context,

        [Parameter(Mandatory = $true)]
        [System.Diagnostics.Process]$Process,

        [Parameter(Mandatory = $true)]
        [string]$NodeExecutable
    )

    [System.IO.Directory]::CreateDirectory($Context.RuntimeDirectory) | Out-Null

    $record = [ordered]@{
        schemaVersion   = 1
        pid             = $Process.Id
        projectRoot     = $Context.ProjectRoot
        nodeExecutable  = $NodeExecutable
        nextCli         = $Context.NextCli
        processStartUtc = $Process.StartTime.ToUniversalTime().ToString('O')
    }
    $json = $record | ConvertTo-Json -Compress
    $temporaryPath = Join-Path -Path $Context.RuntimeDirectory -ChildPath (
        '.tone-studio.pid.{0}.{1}.tmp' -f $PID, [Guid]::NewGuid().ToString('N')
    )
    $utf8WithoutBom = New-Object System.Text.UTF8Encoding($false)

    try {
        [System.IO.File]::WriteAllText($temporaryPath, $json, $utf8WithoutBom)

        if (Test-Path -LiteralPath $Context.PidFile -PathType Leaf) {
            [System.IO.File]::Replace($temporaryPath, $Context.PidFile, $null)
        }
        else {
            [System.IO.File]::Move($temporaryPath, $Context.PidFile)
        }
    }
    finally {
        if (Test-Path -LiteralPath $temporaryPath -PathType Leaf) {
            Remove-Item -LiteralPath $temporaryPath -Force
        }
    }
}

function Remove-ToneStudioPidRecord {
    param(
        [Parameter(Mandatory = $true)]
        [PSCustomObject]$Context
    )

    if (Test-Path -LiteralPath $Context.PidFile -PathType Leaf) {
        Remove-Item -LiteralPath $Context.PidFile -Force -ErrorAction Stop
    }
}

function Open-ToneStudioBrowser {
    param(
        [Parameter(Mandatory = $true)]
        [PSCustomObject]$Context
    )

    Start-Process -FilePath $Context.BaseUrl -ErrorAction Stop | Out-Null
}
