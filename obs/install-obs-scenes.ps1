# Installs the Derecho OBS scene collection (7 scenes) into OBS.
# Run from the repo:  powershell -ExecutionPolicy Bypass -File obs\install-obs-scenes.ps1
# OBS must be closed. Any existing Derecho collection is backed up first.
$ErrorActionPreference = 'Stop'
$obsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
if (Get-Process obs64 -ErrorAction SilentlyContinue) { throw "Close OBS first, then run this again." }
$dest = Join-Path $env:APPDATA 'obs-studio\basic\scenes'
New-Item -ItemType Directory -Force $dest | Out-Null
$target = Join-Path $dest 'Derecho.json'
if (Test-Path $target) {
  $bak = "$target.bak-$(Get-Date -Format yyyyMMdd-HHmmss)"
  Copy-Item $target $bak
  Write-Host "Backed up the old Derecho collection to $bak"
}
$fwd = $obsDir -replace '\\', '/'
$text = (Get-Content (Join-Path $obsDir 'Derecho.json') -Raw).Replace('__DERECHO_OBS_DIR__', $fwd)
[IO.File]::WriteAllText($target, $text, (New-Object System.Text.UTF8Encoding $false))
foreach ($img in 'split-view','multi-cam','outlook','quiet-weather','standby') {
  if (-not (Test-Path (Join-Path $obsDir "images\$img.png"))) { Write-Warning "Missing image: images\$img.png" }
}
Write-Host "Installed $target"
Write-Host "Open OBS, then Scene Collection > Derecho."
