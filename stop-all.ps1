#!/usr/bin/env pwsh
<#
.SYNOPSIS
    Stops all Derecho processes: agents, segment writer, live server, Docker services.
.DESCRIPTION
    Kills all node processes, PowerShell agent windows, and stops Docker containers.
#>

Write-Host "Stopping all Derecho processes..." -ForegroundColor Cyan

# Kill all agent, segment-writer and live-server Node processes
$nodeProcesses = Get-Process node -ErrorAction SilentlyContinue
foreach ($proc in $nodeProcesses) {
    try { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue } catch {}
}
Write-Host "Killed node processes" -ForegroundColor Green

# Kill PowerShell agent windows (by title)
$psWindows = Get-Process powershell -ErrorAction SilentlyContinue | Where-Object { 
    $_.MainWindowTitle -like "*derecho*" -or $_.MainWindowTitle -like "*npm*" -or $_.MainWindowTitle -like "*node*" 
}
foreach ($proc in $psWindows) {
    try { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue } catch {}
}
Write-Host "Killed PowerShell agent windows" -ForegroundColor Green

# Stop Docker services
Write-Host "Stopping Docker services..." -ForegroundColor Cyan
docker compose down 2>&1 | Out-Null
Write-Host "Docker services stopped" -ForegroundColor Green

# Verify all ports free
$ports = 2101,2102,2103,2104,2105,3001,3002,3003,4455,8077,8880
$busy = Get-NetTCPConnection -LocalPort $ports -State Listen -ErrorAction SilentlyContinue
if ($busy) {
    Write-Host "WARNING: Some ports still listening:" -ForegroundColor Yellow
    $busy | Select-Object LocalPort, State
} else {
    Write-Host "All ports free" -ForegroundColor Green
}

Write-Host "`nAll stopped." -ForegroundColor Cyan
