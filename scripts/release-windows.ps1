# SPDX-License-Identifier: MIT
# Build and publish a PS4Search update on GitHub Releases in one command.
# Installed copies check releases/latest/download/update.json once a day.
#
#   1. Bump VERSION (e.g. 0.2.0 -> 0.3.0) and commit.
#   2. powershell -ExecutionPolicy Bypass -File scripts\release-windows.ps1 -Notes "What changed"
#
# By default the PKG is built in the cloud by the "Build PKG" GitHub Actions
# workflow (.github/workflows/build.yml): nothing is installed on this PC.
# The script pushes, starts the workflow, waits for it (roughly 1.5-2.5 h),
# downloads the PKG, then signs update.json HERE with keys\update-private.pem
# (the signing key never leaves this PC) and publishes the release.
#
#   -Local            build in WSL on this PC instead (build-windows.ps1);
#                     the Ubuntu build environment is removed afterwards
#                     unless -KeepBuildTools is given
#   -SkipBuild        publish the PKG already in dist\ (it must have been
#                     built with this repo's update URL and this VERSION)
#   -RunId <id>       use the PKG from an earlier successful workflow run
#
# Needs: the GitHub CLI logged in (gh auth login) and keys\update-private.pem
# (from: node tools/update-signing.js keygen).
param(
  [string]$Notes = "",
  [string]$Repo = "hamburger101/PS4Search",
  [int]$Jobs = 8,
  [switch]$Local,
  [switch]$KeepBuildTools,
  [switch]$SkipBuild,
  [string]$RunId = ""
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

# Windows PowerShell turns redirected native stderr into errors under "Stop";
# run native commands whose stderr is only progress with this helper.
function Invoke-Native([scriptblock]$Command) {
  $previous = $ErrorActionPreference; $ErrorActionPreference = "Continue"
  try { & $Command 2>&1 | ForEach-Object { "$_" } } finally { $ErrorActionPreference = $previous }
}

$version = (Get-Content VERSION -Raw).Trim()
$tag = "v$version"
foreach ($f in "keys\update-private.pem", "keys\update-public.txt") {
  if (-not (Test-Path $f)) { Write-Error "$f is missing. Run: node tools/update-signing.js keygen (once, then back up the private key)." }
}
Invoke-Native { gh release view $tag --repo $Repo } | Out-Null
if ($LASTEXITCODE -eq 0) { Write-Error "Release $tag already exists. Bump VERSION first." }
if (git status --porcelain --untracked-files=no) { Write-Error "Commit your changes (including the VERSION bump) before releasing." }

$head = (git rev-parse HEAD).Trim()
Invoke-Native { git push origin HEAD }
if ($LASTEXITCODE -ne 0) { Write-Error "git push failed." }

$dist = Join-Path $root "dist"
New-Item -ItemType Directory -Force $dist | Out-Null

if ($SkipBuild) {
  Write-Host "==> Using the PKG already in dist\"
} elseif ($Local) {
  $env:PS4SEARCH_UPDATE_URL = "https://github.com/$Repo/releases/latest/download/update.json"
  $buildArgs = @("-Jobs", $Jobs); if (-not $KeepBuildTools) { $buildArgs += "-RemoveBuildTools" }
  & powershell -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot "build-windows.ps1") @buildArgs
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
  if (-not $RunId) {
    $branch = (git rev-parse --abbrev-ref HEAD).Trim()
    $started = (Get-Date).ToUniversalTime().AddSeconds(-30)
    Write-Host "==> Starting the cloud build of $($head.Substring(0,7)) ($branch)"
    Invoke-Native { gh workflow run build.yml --repo $Repo --ref $branch }
    if ($LASTEXITCODE -ne 0) { Write-Error "Could not start the Build PKG workflow." }
    # Find the run GitHub just created for this commit.
    for ($i = 0; $i -lt 30 -and -not $RunId; ++$i) {
      Start-Sleep -Seconds 5
      $runs = (Invoke-Native { gh run list --repo $Repo --workflow build.yml --branch $branch --limit 5 --json databaseId,headSha,createdAt,event }) -join "" | ConvertFrom-Json
      $match = $runs | Where-Object { $_.headSha -eq $head -and $_.event -eq "workflow_dispatch" -and ([datetime]$_.createdAt).ToUniversalTime() -ge $started } | Select-Object -First 1
      if ($match) { $RunId = "$($match.databaseId)" }
    }
    if (-not $RunId) { Write-Error "The Build PKG run did not appear on GitHub." }
  }
  Write-Host "==> Cloud build: https://github.com/$Repo/actions/runs/$RunId (roughly 1.5-2.5 hours)"
  Add-Type -Namespace PS4Search -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'
  [void][PS4Search.Power]::SetThreadExecutionState([uint32]"0x80000001")   # keep the PC awake while waiting
  try {
    do {
      Start-Sleep -Seconds 60
      $run = (Invoke-Native { gh run view $RunId --repo $Repo --json status,conclusion,headSha }) -join "" | ConvertFrom-Json
    } while ($run.status -ne "completed")
  } finally { [void][PS4Search.Power]::SetThreadExecutionState([uint32]"0x80000000") }
  if ($run.conclusion -ne "success") {
    Write-Host "Cloud build $($run.conclusion). Log: https://github.com/$Repo/actions/runs/$RunId (the build-log artifact has the full output)."
    exit 1
  }
  if ($run.headSha -ne $head) { Write-Error "Run $RunId built $($run.headSha), not this commit ($head)." }
  $download = Join-Path $dist "cloud-$RunId"
  if (Test-Path $download) { Remove-Item -Recurse -Force $download }
  Invoke-Native { gh run download $RunId --repo $Repo --name PS4Search-pkg --dir $download }
  if ($LASTEXITCODE -ne 0) { Write-Error "Could not download the PKG from run $RunId." }
  Copy-Item (Join-Path $download "PS4Search.pkg"), (Join-Path $download "PS4Search.pkg.sha256") $dist -Force
  Remove-Item -Recurse -Force $download
}

$expected = ((Get-Content (Join-Path $dist "PS4Search.pkg.sha256") -Raw) -split '\s+')[0]
$actual = (Get-FileHash (Join-Path $dist "PS4Search.pkg") -Algorithm SHA256).Hash.ToLower()
if ($expected -ne $actual) { Write-Error "PS4Search.pkg does not match its SHA-256 ($actual vs $expected)." }

$pkgUrl = "https://github.com/$Repo/releases/download/$tag/PS4Search.pkg"
node tools/update-signing.js publish --pkg dist/PS4Search.pkg --url $pkgUrl --notes $Notes
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$releaseNotes = "PS4Search $version`n`n$Notes`n`nInstall: copy PS4Search.pkg to the PS4 and install it with GoldHEN's Package Installer. Installed copies with auto-update download this release automatically.`n`nSHA-256: $actual"
Invoke-Native { gh release create $tag dist/PS4Search.pkg dist/update.json --repo $Repo --target $head --title "PS4Search $version" --notes $releaseNotes --latest }
if ($LASTEXITCODE -ne 0) { Write-Error "Could not create release $tag." }
"Published https://github.com/$Repo/releases/tag/$tag"
