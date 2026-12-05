# zen-dock.ps1 - start the Zen-Dock local panel
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File ".\zen-dock.ps1"
#   ... -Restart          stop the old instance on the same port first
#   ... -NoOpen           do not open the browser
#   ... --port 7718       extra args are passed through to node index.mjs
#
# Two hard rules for PowerShell 5.1 (same as run-relay.ps1):
#   1. always use $PSScriptRoot, never hard-code a path containing non-ASCII
#      characters - a BOM-less .ps1 is decoded as GBK and would lose the anchor;
#   2. keep runtime strings ASCII, non-ASCII only in comments.
# This file is intentionally all-ASCII so it survives any code page.

param(
  [switch]$Restart,
  [switch]$NoOpen,
  [Parameter(ValueFromRemainingArguments = $true)] $RestArgs
)

$ErrorActionPreference = "Stop"
$toolDir = $PSScriptRoot
$entry = Join-Path $toolDir "index.mjs"
$nodeCmd = "node"

if (-not (Test-Path $entry)) {
  Write-Host "[zen-dock] index.mjs not found in $toolDir" -ForegroundColor Red
  Read-Host "Press Enter to close"
  exit 1
}

$nodeVersion = & $nodeCmd --version 2>$null
if (-not $nodeVersion) {
  Write-Host "[zen-dock] node not found in PATH. Install Node.js 20+ first." -ForegroundColor Red
  Read-Host "Press Enter to close"
  exit 1
}

$nodeArgs = @($entry)
if ($NoOpen) { $nodeArgs += "--no-open" }
if ($RestArgs.Count -gt 0) { $nodeArgs += $RestArgs }

if ($RestArgs -contains "--help" -or $RestArgs -contains "-h") {
  & $nodeCmd @nodeArgs
  exit $LASTEXITCODE
}

$prepareArgs = @(Join-Path $toolDir "bin/prepare-hub.mjs")
if ($Restart) { $prepareArgs += "--stop" }
else { $prepareArgs += "--open-existing" }
if ($NoOpen) { $prepareArgs += "--no-open" }
if ($RestArgs.Count -gt 0) { $prepareArgs += $RestArgs }
$status = & $nodeCmd @prepareArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if ($status -contains "running") {
  Write-Host "[zen-dock] reusing the running hub." -ForegroundColor Cyan
  exit 0
}

Write-Host "[zen-dock] node $nodeVersion, starting..." -ForegroundColor Cyan
& $nodeCmd @nodeArgs
$exitCode = $LASTEXITCODE

Write-Host ""
Write-Host "[zen-dock] stopped." -ForegroundColor DarkGray
exit $exitCode
