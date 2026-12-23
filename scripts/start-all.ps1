#!/usr/bin/env pwsh
$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent $PSScriptRoot
$windowsPowerShell = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
$dryRun = $env:DERECHO_START_ALL_DRY_RUN -eq "1"
$jobs = @(
  @{ Name = "Docker services"; Command = "npm.cmd run services:up" },
  @{ Name = "Live app"; Command = "npm.cmd run start:live" },
  @{ Name = "Cheif presenter"; Command = "npm.cmd run dev:cheif-presenter -- --port 2101 --no-ui" },
  @{ Name = "Cheif meteorologist"; Command = "npm.cmd run dev:cheif-meteorologist -- --port 2103 --no-ui" },
  @{ Name = "Gale presenter"; Command = "npm.cmd run dev:gale-presenter -- --port 2102 --no-ui" },
  @{ Name = "Gale meteorologist"; Command = "npm.cmd run dev:gale-meteorologist -- --port 2104 --no-ui" },
  @{ Name = "Camera Scout"; Command = "npm.cmd run dev:camera-scout -- --port 2105 --no-ui" },
  @{ Name = "Segment writer"; Command = "npm.cmd run segment-writer" },
  @{ Name = "Standby watchdog"; Command = "while (`$true) { npm.cmd run standby:watchdog; Start-Sleep 5 }" }
)
foreach ($job in $jobs) {
  $command = "Set-Location -LiteralPath '$repoRoot'; $($job.Command)"
  if ($dryRun) { Write-Host "Would start $($job.Name): $($job.Command)"; continue }
  Start-Process -FilePath $windowsPowerShell -WindowStyle Hidden -ArgumentList @("-NoExit", "-Command", $command)
  Write-Host "Started $($job.Name)"
}

