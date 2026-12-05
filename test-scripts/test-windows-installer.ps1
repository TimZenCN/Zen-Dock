param([Parameter(Mandatory = $true)][string]$Installer, [switch]$CheckDesktop)

$ErrorActionPreference = 'Stop'
$installerFile = (Resolve-Path -LiteralPath $Installer).Path
$testRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('Zen Dock setup test ' + [guid]::NewGuid())
$installRoot = Join-Path $testRoot 'app'
$dataRoot = Join-Path $testRoot 'data'
$configFile = Join-Path $dataRoot 'hub.config.json'
$oldData = $env:ZEN_DOCK_DATA_DIR
$oldPath = $env:PATH
$hub = $null
$desktopProcess = $null
$uninstaller = Join-Path $installRoot 'unins000.exe'
$registration = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\{83B0A10B-7E9F-4FA4-9A84-471BF74E257E}_is1'
if (Test-Path -LiteralPath $registration) { throw 'Run this test under a Windows user without an existing Zen-Dock installation.' }

function Invoke-Setup {
    $result = Start-Process -FilePath $installerFile -ArgumentList @(
        '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCLOSEAPPLICATIONS',
        '/TASKS=""', ('/DIR="{0}"' -f $installRoot), ('/LOG="{0}"' -f (Join-Path $testRoot 'setup.log'))
    ) -PassThru -Wait -WindowStyle Hidden
    if ($result.ExitCode -ne 0) {
        if (Test-Path -LiteralPath (Join-Path $testRoot 'setup.log')) {
            Get-Content -LiteralPath (Join-Path $testRoot 'setup.log') -Tail 25
        }
        throw "Setup exited with $($result.ExitCode)"
    }
}

try {
    New-Item -Type Directory -Path $testRoot | Out-Null
    $env:ZEN_DOCK_DATA_DIR = $dataRoot
    # The installed commands must work with no Node or Python on PATH.
    $env:PATH = "$env:SystemRoot\System32;$env:SystemRoot"
    Invoke-Setup
    $desktop = Join-Path $installRoot 'Zen-Dock.exe'
    $node = Join-Path $installRoot 'node.exe'
    $cli = Join-Path $installRoot 'zd.cmd'
    foreach ($file in @($desktop, $node, $cli, $uninstaller)) {
        if (-not (Test-Path -LiteralPath $file)) { throw "Packaging did not install $file" }
    }

    $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
    try { $listener.Start(); $port = $listener.LocalEndpoint.Port } finally { $listener.Stop() }
    & $cli list --hub-port $port | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Installed CLI could not create its own configuration' }
    $config = Get-Content -LiteralPath $configFile -Raw -Encoding UTF8 | ConvertFrom-Json
    $config.port = $port
    if ($CheckDesktop) { $config.settings | Add-Member -NotePropertyName hotkey -NotePropertyValue 'ctrl+shift+f12' -Force }
    [System.IO.File]::WriteAllText($configFile, ($config | ConvertTo-Json -Depth 20), [System.Text.UTF8Encoding]::new($false))

    $hub = Start-Process -FilePath $node -ArgumentList @('index.mjs', '--no-open') -WorkingDirectory $installRoot -PassThru -WindowStyle Hidden
    $deadline = [DateTime]::UtcNow.AddSeconds(20)
    do {
        if ($hub.HasExited) { throw "Installed hub exited with $($hub.ExitCode)" }
        try { $health = Invoke-RestMethod -Uri "http://127.0.0.1:$port/health" -TimeoutSec 1 } catch { $health = $null }
        if ($health) { break }
        Start-Sleep -Milliseconds 150
    } while ([DateTime]::UtcNow -lt $deadline)
    if ($health.product -ne 'zen-dock') { throw 'Installed hub health is unavailable' }
    $status = & $cli status --json | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or -not $status.online) { throw 'Installed CLI did not find its hub' }
    & $node (Join-Path $installRoot 'bin\prepare-hub.mjs') --port $port --stop --expected-pid $hub.Id
    if ($LASTEXITCODE -ne 0 -or -not $hub.WaitForExit(10000)) { throw 'Installed hub did not stop gracefully' }

    $marker = Join-Path $dataRoot 'logs\upgrade-check.txt'
    New-Item -Type Directory -Path (Split-Path -Parent $marker) -Force | Out-Null
    Set-Content -LiteralPath $marker -Value 'preserve-this' -Encoding Ascii
    $configHash = (Get-FileHash -LiteralPath $configFile).Hash
    Invoke-Setup
    if ((Get-FileHash -LiteralPath $configFile).Hash -ne $configHash -or (Get-Content -LiteralPath $marker) -ne 'preserve-this') {
        throw 'Upgrade modified application data'
    }
    if ($CheckDesktop) {
        $desktopLog = Join-Path $dataRoot 'shell\desktop.log'
        $instance = Join-Path $dataRoot 'shell\instance.json'
        $desktopProcess = Start-Process -FilePath $desktop -ArgumentList '--hidden --auto-close 22' -PassThru -WindowStyle Hidden
        $deadline = [DateTime]::UtcNow.AddSeconds(10)
        do {
            if ($desktopProcess.HasExited) { throw "Installed desktop exited with $($desktopProcess.ExitCode)" }
            $hidden = (Test-Path -LiteralPath $instance) -and (Test-Path -LiteralPath $desktopLog) -and
                (Select-String -LiteralPath $desktopLog -SimpleMatch '隐藏圆环预热完成' -Quiet)
            if ($hidden) { break }
            Start-Sleep -Milliseconds 150
        } while ([DateTime]::UtcNow -lt $deadline)
        $desktopProcess.Refresh()
        if (-not $hidden -or $desktopProcess.MainWindowHandle -ne [IntPtr]::Zero) { throw 'The installed desktop did not reach hidden startup' }
        foreach ($line in @('静默启动：主窗口延迟到第一次需要时创建', '托盘已启动', '热键已注册：ctrl+shift+f12')) {
            if (-not (Select-String -LiteralPath $desktopLog -SimpleMatch $line -Quiet)) { throw "Missing desktop log entry: $line" }
        }

        $wake = Start-Process -FilePath $desktop -PassThru -WindowStyle Hidden
        if (-not $wake.WaitForExit(7000) -or $wake.ExitCode -ne 0) { throw 'The second desktop launch did not exit after waking the first' }
        $deadline = [DateTime]::UtcNow.AddSeconds(9)
        do {
            $desktopProcess.Refresh()
            if ($desktopProcess.HasExited) { throw "The first desktop instance exited with $($desktopProcess.ExitCode)" }
            $shown = $desktopProcess.MainWindowHandle -ne 0 -and $desktopProcess.MainWindowTitle -eq 'Zen-Dock' -and
                (Test-Path -LiteralPath (Join-Path $dataRoot '.webview\EBWebView'))
            if ($shown) { break }
            Start-Sleep -Milliseconds 150
        } while ([DateTime]::UtcNow -lt $deadline)
        if (-not $shown) { throw 'The original desktop instance did not show a WebView2 window' }
        if (-not $desktopProcess.WaitForExit(24000) -or $desktopProcess.ExitCode -ne 0) { throw 'Desktop auto-close failed' }
        $status = & $cli status --json | ConvertFrom-Json
        if ($status.online) { throw 'The desktop left its own hub running on shutdown' }
        if (Select-String -LiteralPath $desktopLog -SimpleMatch '圆环坞线程异常' -Quiet) { throw 'The installed ring failed during desktop startup' }
        Write-Host 'Installed desktop hidden startup, tray, hotkey registration, ring prewarm, single-instance wake and WebView2 passed.'
    }
    Write-Host 'Installed runtime, CLI, hub shutdown and data-preserving upgrade passed.'
} catch {
    foreach ($part in @('shell\desktop.log', 'shell\server.log')) {
        $diagnostics = Join-Path $dataRoot $part
        if (Test-Path -LiteralPath $diagnostics) { Get-Content -LiteralPath $diagnostics -Encoding UTF8 -Tail 25 }
    }
    throw
} finally {
    if ($desktopProcess -and -not $desktopProcess.HasExited) { $desktopProcess.Kill(); $desktopProcess.WaitForExit() }
    if ($port -and $node -and (Test-Path -LiteralPath $node)) {
        & $node (Join-Path $installRoot 'bin\prepare-hub.mjs') --port $port --stop 2>$null | Out-Null
    }
    if ($hub -and -not $hub.HasExited) { $hub.Kill(); $hub.WaitForExit() }
    $env:PATH = $oldPath
    $env:ZEN_DOCK_DATA_DIR = $oldData
    if (Test-Path -LiteralPath $uninstaller) {
        $result = Start-Process -FilePath $uninstaller -ArgumentList '/VERYSILENT /SUPPRESSMSGBOXES /NORESTART' -PassThru -Wait -WindowStyle Hidden
        if ($result.ExitCode -ne 0) { throw "Test uninstall exited with $($result.ExitCode)" }
        if ($configHash -and -not (Test-Path -LiteralPath $configFile)) { throw 'Uninstall removed the user configuration' }
    }
    if (Test-Path -LiteralPath $testRoot) {
        $resolved = (Resolve-Path -LiteralPath $testRoot).Path
        $tempBase = [System.IO.Path]::GetFullPath([System.IO.Path]::GetTempPath()).TrimEnd('\') + '\'
        if ($resolved.StartsWith($tempBase + 'Zen Dock setup test ', [StringComparison]::OrdinalIgnoreCase)) {
            Remove-Item -LiteralPath $resolved -Recurse -Force
        }
    }
}
