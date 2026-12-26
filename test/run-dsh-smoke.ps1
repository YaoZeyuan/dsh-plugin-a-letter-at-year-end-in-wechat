[CmdletBinding()]
param(
    [ValidateRange(1024, 65535)][int] $Port = 3097,
    [string] $DshCommand = (Join-Path $env:USERPROFILE 'AppData/Local/Programs/DeepSeek Harness/resources/runtime/cli/bin/dsh.cmd'),
    [string] $Tarball,
    [string] $PlaywrightEntry,
    [string] $ChromiumExecutable,
    [switch] $ManualSource,
    [switch] $Open
)

$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$cliWrapper = (Resolve-Path -LiteralPath $DshCommand).Path
$appRoot = (Resolve-Path -LiteralPath (Join-Path (Split-Path -Parent $cliWrapper) '../../../..')).Path
$executable = Join-Path $appRoot 'DeepSeek Harness.exe'
$cliEntry = Join-Path $appRoot 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'
if (-not (Test-Path -LiteralPath $executable -PathType Leaf)) {
    throw '找不到 DSH 桌面版，请传入桌面安装目录中的 dsh.cmd。'
}
if ($PlaywrightEntry) {
    $PlaywrightEntry = (Resolve-Path -LiteralPath $PlaywrightEntry).Path
}
if ($ChromiumExecutable) {
    $ChromiumExecutable = (Resolve-Path -LiteralPath $ChromiumExecutable).Path
}
if ($Tarball) {
    $Tarball = (Resolve-Path -LiteralPath $Tarball).Path
}

$root = Join-Path ([IO.Path]::GetTempPath()) ('dsh-year-end-package-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root | Out-Null
$homePath = Join-Path $root 'dsh-home'
$dataPath = Join-Path $root 'letter-data'
$patch = Join-Path $root 'smoke.patch.yml'
$stdout = Join-Path $root 'dsh.stdout.log'
$stderr = Join-Path $root 'dsh.stderr.log'
$baseUrl = 'http://127.0.0.1:' + $Port
$envNames = @(
    'DSH_HOME', 'ELECTRON_RUN_AS_NODE', 'YEAR_END_LETTER_SMOKE_DATA',
    'YEAR_END_LETTER_PLAYWRIGHT', 'YEAR_END_LETTER_CHROMIUM', 'YEAR_END_LETTER_SMOKE_COOKIE'
)
$prior = @{}
foreach ($varName in $envNames) { $prior[$varName] = [Environment]::GetEnvironmentVariable($varName, 'Process') }
$process = $null

function Get-DshOwnerCookie {
    $prefix = [regex]::Escape($baseUrl)
    $startup = Get-Content -LiteralPath $stdout | Where-Object {
        $_ -match "^dsh web: $prefix/\?token=[A-Za-z0-9_-]{43}$"
    } | Select-Object -Last 1
    if (-not $startup) { return }
    $uri = [uri]($startup.Substring('dsh web: '.Length))
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $client = [Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(3)
    try {
        $response = $client.GetAsync($uri).GetAwaiter().GetResult()
        try {
            if ([int]$response.StatusCode -ne 303) { throw 'DSH 测试登录未返回预期的重定向。' }
            $cookie = $response.Headers.GetValues('Set-Cookie') | Select-Object -First 1
            return ($cookie -split ';', 2)[0]
        } finally { $response.Dispose() }
    } finally { $client.Dispose() }
}

function Show-RedactedLog ([string] $Path, [int] $Tail) {
    if (Test-Path -LiteralPath $Path) {
        Get-Content -LiteralPath $Path -Tail $Tail | ForEach-Object {
            $_ -replace '(?i)(token=)[A-Za-z0-9_-]+', '$1[已隐藏]' -replace '(?i)(cookie\s*[:=]).*', '$1[已隐藏]'
        }
    }
}

Push-Location -LiteralPath $project
try {
    if (-not $Tarball) {
        $manifest = Get-Content -LiteralPath (Join-Path $project 'package.json') -Raw | ConvertFrom-Json
        $Tarball = Join-Path $root ($manifest.name + '-' + $manifest.version + '.tgz')
        & corepack pnpm pack --pack-destination $root
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $Tarball -PathType Leaf)) {
            throw '岁末来信打包失败。'
        }
    }

    Set-Location -LiteralPath $root
    $env:DSH_HOME = $homePath
    $env:YEAR_END_LETTER_SMOKE_DATA = $dataPath
    $env:YEAR_END_LETTER_SMOKE_COOKIE = $null
    if ($PlaywrightEntry) { $env:YEAR_END_LETTER_PLAYWRIGHT = $PlaywrightEntry }
    if ($ChromiumExecutable) { $env:YEAR_END_LETTER_CHROMIUM = $ChromiumExecutable }

    & $cliWrapper --version
    if ($LASTEXITCODE -ne 0) { throw '无法读取本机 DSH 版本。' }
    & $cliWrapper web --dump-config | Out-Null
    if ($LASTEXITCODE -ne 0) { throw '无法初始化隔离的 DSH Web 配置。' }
    & $cliWrapper plugin --profile web add $Tarball
    if ($LASTEXITCODE -ne 0) { throw 'DSH 未能安装岁末来信 npm 包。' }

    $modelPath = ConvertTo-Json -InputObject (Join-Path $PSScriptRoot 'model-fixture.mjs') -Compress
    $dataJson = ConvertTo-Json -InputObject $dataPath -Compress
    [IO.File]::WriteAllLines($patch, [string[]] @(
        '- insert:'
        '    - id: year-end-letter-scripted-model'
        "      name: $modelPath"
        '- id: agent-default-model'
        '  config:'
        '    provider: year-end-letter-fixture'
        '    model: scripted'
        '- id: session-log-deepseek'
        '  config:'
        '    enabled: false'
        '- id: a-letter-at-year-end-in-wechat-host'
        '  config:'
        "    dataDir: $dataJson"
        '    scanLocal: false'
        '    automaticKeys: false'
    ), [Text.UTF8Encoding]::new($false))

    # Run the desktop installation's CLI directly so the returned process is the one we started.
    $probe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, $Port)
    try { $probe.Start() } catch { throw "端口 $Port 已被占用，请选择另一个测试端口。" } finally { $probe.Stop() }
    $env:ELECTRON_RUN_AS_NODE = '1'
    $process = Start-Process -FilePath $executable -ArgumentList @(
        '--expose-internals', ('"' + $cliEntry + '"'), 'web', '--patch', ('"' + $patch + '"'),
        '--host', '127.0.0.1', '--port', $Port, '--no-open'
    ) -WorkingDirectory $root -WindowStyle Hidden -PassThru -RedirectStandardOutput $stdout -RedirectStandardError $stderr
    $deadline = [DateTime]::UtcNow.AddSeconds(50)
    $isReady = $false
    while ([DateTime]::UtcNow -lt $deadline -and -not $process.HasExited) {
        try {
            # This one-time link comes from the isolated process we started.
            if (-not $env:YEAR_END_LETTER_SMOKE_COOKIE) {
                $env:YEAR_END_LETTER_SMOKE_COOKIE = Get-DshOwnerCookie
            }
            if ($env:YEAR_END_LETTER_SMOKE_COOKIE) {
                $reply = Invoke-RestMethod -Uri ($baseUrl + '/dsh/wechat-year-end-letter/api/state') -TimeoutSec 1 -Headers @{
                    Cookie = $env:YEAR_END_LETTER_SMOKE_COOKIE
                }
                if ($reply.running -eq $false) { $isReady = $true; break }
            }
        } catch { }
        Start-Sleep -Milliseconds 250
    }
    if (-not $isReady) {
        Show-RedactedLog $stdout 12
        Show-RedactedLog $stderr 20
        throw 'DSH 中的岁末来信未在规定时间内进入待启动页。'
    }

    $env:ELECTRON_RUN_AS_NODE = $prior['ELECTRON_RUN_AS_NODE']
    $runner = if ($PlaywrightEntry) { 'browser-smoke.mjs' } else { 'dsh-smoke.mjs' }
    $runArgs = @((Join-Path $PSScriptRoot $runner), $baseUrl)
    if ($ManualSource -and $PlaywrightEntry) { $runArgs += '--manual-source' }
    if ($Open) { $runArgs += '--open' }
    & node @runArgs
    if ($LASTEXITCODE -ne 0) { throw '岁末来信端到端验证失败。' }
} finally {
    if ($null -ne $process -and -not $process.HasExited) {
        Stop-Process -InputObject $process -ErrorAction SilentlyContinue
        $null = $process.WaitForExit(5000)
    }
    foreach ($log in @($stdout, $stderr)) {
        if (Test-Path -LiteralPath $log) {
            $redacted = Show-RedactedLog $log ([int]::MaxValue)
            [IO.File]::WriteAllLines($log, [string[]]@($redacted), [Text.UTF8Encoding]::new($false))
        }
    }
    foreach ($varName in $envNames) { [Environment]::SetEnvironmentVariable($varName, $prior[$varName], 'Process') }
    Pop-Location
    Write-Host "验收报告与合成来信保留在 $root"
}
