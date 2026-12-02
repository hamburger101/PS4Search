# SPDX-License-Identifier: MIT
# Build dist\PS4Search.pkg from Windows with one command. The build itself
# runs inside WSL2 (Ubuntu 24.04), in a Linux copy of this folder
# (~/PS4Search), which keeps the compiled engine between builds.
#
#   powershell -ExecutionPolicy Bypass -File scripts\build-windows.ps1
#   powershell -ExecutionPolicy Bypass -File scripts\build-windows.ps1 -Jobs 4
#   powershell -ExecutionPolicy Bypass -File scripts\build-windows.ps1 -RemoveBuildTools
#
# If the Ubuntu build environment is missing, it is created automatically
# (needs the WSL feature, which `wsl --install` enables once, plus a restart).
# -RemoveBuildTools deletes the whole Ubuntu build environment after a
# successful build (about 34 GB back); the next build then starts from
# scratch (roughly 1-1.5 hours). -CleanObjects only deletes the compiled
# engine objects (about 14 GB). The PC is kept awake while the build runs.
# Set $env:PS4SEARCH_UPDATE_URL first to build with auto-update (see README).
param(
  [string]$Distro = "Ubuntu-24.04",
  [int]$Jobs = 8,
  [switch]$CleanObjects,
  [switch]$RemoveBuildTools
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$env:WSL_UTF8 = 1
$user = "ps4search"

function Get-Distros { @((wsl.exe -l -q) -replace "`0", "" | ForEach-Object { $_.Trim() } | Where-Object { $_ }) }

if ((Get-Distros) -notcontains $Distro) {
  Write-Host "==> Creating the $Distro build environment (one-time download, a few minutes)"
  wsl.exe --install -d $Distro --no-launch
  if ($LASTEXITCODE -ne 0 -or (Get-Distros) -notcontains $Distro) {
    Write-Error "Could not install WSL distro '$Distro'. If WSL itself is missing, run 'wsl --install' in an Administrator PowerShell, restart Windows once (Start > Power > Restart), and try again."
  }
  # Build user with passwordless sudo (the build installs packages with sudo),
  # made the default user; Windows PATH entries are kept out of the build.
  # Ubuntu's own /etc/wsl.conf settings (e.g. systemd) are kept.
  $provision = @"
set -e
id -u $user >/dev/null 2>&1 || useradd -m -s /bin/bash $user
echo '$user ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/$user
chmod 440 /etc/sudoers.d/$user
touch /etc/wsl.conf
grep -q '^\[user\]' /etc/wsl.conf || printf '\n[user]\ndefault=$user\n' >> /etc/wsl.conf
grep -q '^appendWindowsPath' /etc/wsl.conf || printf '\n[interop]\nappendWindowsPath=false\n' >> /etc/wsl.conf
"@
  # Sent as base64: piping text into wsl.exe from Windows PowerShell can
  # prepend a byte-order mark that breaks the first command.
  $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes(($provision -replace "`r", "")))
  wsl.exe -d $Distro -u root -- bash -c "echo $encoded | base64 -d | bash"
  if ($LASTEXITCODE -ne 0) { Write-Error "Could not set up the build user in $Distro." }
  wsl.exe --terminate $Distro | Out-Null   # apply /etc/wsl.conf
  $who = ((wsl.exe -d $Distro -- whoami) -join "").Trim()
  if ($who -ne $user) { Write-Error "Build user setup did not take effect in $Distro (default user is '$who')." }
}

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
  Write-Host "Build failed (exit $code). Full log: dist\build.log (and ~/ps4search-build.log in WSL). The build environment is kept so a retry is fast."
  exit $code
}

# wsl-sync-build.sh has copied the PKG, its checksum and the log into dist\.
$dist = Join-Path $root "dist"
$expected = ((Get-Content (Join-Path $dist "PS4Search.pkg.sha256") -Raw) -split '\s+')[0]
$actual = (Get-FileHash (Join-Path $dist "PS4Search.pkg") -Algorithm SHA256).Hash.ToLower()
if ($expected -ne $actual) { Write-Error "Copied PS4Search.pkg does not match its SHA-256 ($actual vs $expected)." }
Get-ChildItem $dist | Select-Object Name, Length, LastWriteTime
"PS4Search.pkg is ready in $dist"

if ($RemoveBuildTools) {
  Write-Host "==> Removing the $Distro build environment to free disk space"
  wsl.exe --shutdown
  wsl.exe --unregister $Distro
  "C: free: $([math]::Round((Get-PSDrive C).Free / 1GB, 1)) GB"
}
