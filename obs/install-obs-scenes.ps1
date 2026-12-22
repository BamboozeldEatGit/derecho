# Installs the Derecho OBS scene collection (7 scenes, per-scene overlay sources,
# the Derecho stinger as the default transition) into OBS.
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
# Every __DERECHO_OBS_DIR__ (the Standby image and the stinger video) becomes this folder.
$text = (Get-Content (Join-Path $obsDir 'Derecho.json') -Raw).Replace('__DERECHO_OBS_DIR__', $fwd)
[IO.File]::WriteAllText($target, $text, (New-Object System.Text.UTF8Encoding $false))
foreach ($f in 'images\standby.png','stinger\derecho-stinger.webm') {
  if (-not (Test-Path (Join-Path $obsDir $f))) { Write-Warning "Missing file: $f" }
}
Write-Host "Installed $target"
Write-Host "Open OBS, then Scene Collection > Derecho."
Write-Host "Then, with the app and hub running: npm run scenes:setup (per-scene overlay configs, OBS mode)."
