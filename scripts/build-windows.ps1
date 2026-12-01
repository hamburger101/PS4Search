# SPDX-License-Identifier: MIT
# Build dist\PS4Search.pkg from Windows with one command. The build itself
# runs inside WSL2 (Ubuntu 24.04), in a Linux copy of this folder
# (~/PS4Search), which keeps the compiled engine between builds.
#
#   powershell -ExecutionPolicy Bypass -File scripts\build-windows.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\build-windows.ps1 -Jobs 4
#   powershell -ExecutionPolicy Bypass -File scripts\build-windows.ps1 -CleanObjects
#
# Set $env:PS4SEARCH_UPDATE_URL first to build with auto-update (see README).
# The PC is kept awake while the build runs.
param(
  [string]$Distro = "Ubuntu-24.04",
  [int]$Jobs = 8,
  [switch]$CleanObjects
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot

$distros = (wsl.exe -l -q) -replace "`0", "" | Where-Object { $_.Trim() }
if ($distros -notcontains $Distro) {
  Write-Error "WSL distro '$Distro' is not installed. In an Administrator PowerShell run: wsl --install -d $Distro  (then restart Windows once)."
}

$env:WSL_UTF8 = 1
# Pass the update URL and job count into WSL (WSLENV forwards these names).
$env:JOBS = "$Jobs"
$env:WSLENV = "JOBS/u:PS4SEARCH_UPDATE_URL/u"
$wslRoot = (wsl.exe -d $Distro -- wslpath -a ($root -replace '\\', '/')).Trim()
$buildArgs = @()
if ($CleanObjects) { $buildArgs += "--clean-objects" }

Add-Type -Namespace PS4Search -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'
[void][PS4Search.Power]::SetThreadExecutionState([uint32]"0x80000001")   # ES_CONTINUOUS | ES_SYSTEM_REQUIRED
$start = Get-Date
try {
  # Not "bash -l": see the note in wsl-sync-build.sh.
  wsl.exe -d $Distro -- bash "$wslRoot/scripts/wsl-sync-build.sh" $wslRoot @buildArgs
  $code = $LASTEXITCODE
} finally {
  [void][PS4Search.Power]::SetThreadExecutionState([uint32]"0x80000000")
}
"Elapsed: $((Get-Date) - $start)"
if ($code -ne 0) {
  Write-Host "Build failed (exit $code). Full log inside WSL: ~/ps4search-build.log"
  exit $code
}

# wsl-sync-build.sh has copied the PKG and its checksum into dist\.
$dist = Join-Path $root "dist"
$expected = ((Get-Content (Join-Path $dist "PS4Search.pkg.sha256") -Raw) -split '\s+')[0]
$actual = (Get-FileHash (Join-Path $dist "PS4Search.pkg") -Algorithm SHA256).Hash.ToLower()
if ($expected -ne $actual) { Write-Error "Copied PS4Search.pkg does not match its SHA-256 ($actual vs $expected)." }
Get-ChildItem $dist | Select-Object Name, Length, LastWriteTime
"PS4Search.pkg is ready in $dist"
