# SPDX-License-Identifier: MIT
# Build and publish a PS4Search update on GitHub Releases in one command.
# Installed copies check releases/latest/download/update.json once a day.
#
#   1. Bump VERSION (e.g. 0.1.0 -> 0.2.0) and commit.
#   2. powershell -ExecutionPolicy Bypass -File scripts\release-windows.ps1 -Notes "What changed"
#
# Needs: the GitHub CLI logged in (gh auth login), keys\update-private.pem
# (from: node tools/update-signing.js keygen), and WSL as for build-windows.ps1.
#
# After a successful build the Ubuntu build environment is removed again
# (about 34 GB back), so each release builds from scratch (roughly 1-1.5
# hours, unattended). Pass -KeepBuildTools to keep it for quick follow-up
# releases (a few minutes each); remove it later with: wsl --unregister Ubuntu-24.04
param(
  [string]$Notes = "",
  [string]$Repo = "hamburger101/PS4Search",
  [int]$Jobs = 8,
  [switch]$SkipBuild,   # publish the PKG already in dist\ (it must have been built with this repo's update URL)
  [switch]$KeepBuildTools
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$version = (Get-Content VERSION -Raw).Trim()
$tag = "v$version"
foreach ($f in "keys\update-private.pem", "keys\update-public.txt") {
  if (-not (Test-Path $f)) { Write-Error "$f is missing. Run: node tools/update-signing.js keygen (once, then back up the private key)." }
}
# Windows PowerShell turns a redirected native stderr line into an error under "Stop".
$ErrorActionPreference = "Continue"
gh release view $tag --repo $Repo 2>$null | Out-Null
$exists = $LASTEXITCODE -eq 0
$ErrorActionPreference = "Stop"
if ($exists) { Write-Error "Release $tag already exists. Bump VERSION first." }
if (git status --porcelain --untracked-files=no) { Write-Error "Commit your changes (including the VERSION bump) before releasing." }

if (-not $SkipBuild) {
  $env:PS4SEARCH_UPDATE_URL = "https://github.com/$Repo/releases/latest/download/update.json"
  $buildArgs = @("-Jobs", $Jobs); if (-not $KeepBuildTools) { $buildArgs += "-RemoveBuildTools" }
  & powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "build-windows.ps1") @buildArgs
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

$pkgUrl = "https://github.com/$Repo/releases/download/$tag/PS4Search.pkg"
node tools/update-signing.js publish --pkg dist/PS4Search.pkg --url $pkgUrl --notes $Notes
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

git push origin HEAD
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$releaseNotes = "PS4Search $version`n`n$Notes`n`nInstall: copy PS4Search.pkg to the PS4 and install it with GoldHEN's Package Installer. Installed copies with auto-update download this release automatically.`n`nSHA-256: $(((Get-Content dist\PS4Search.pkg.sha256 -Raw) -split '\s+')[0])"
gh release create $tag dist/PS4Search.pkg dist/update.json --repo $Repo --target (git rev-parse HEAD) --title "PS4Search $version" --notes $releaseNotes --latest
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
"Published https://github.com/$Repo/releases/tag/$tag"
