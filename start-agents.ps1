#!/usr/bin/env pwsh
<#
.SYNOPSIS
    Starts the 5 Derecho agent dev servers and segment writer in separate PowerShell windows.
.DESCRIPTION
    Launches the 5 eve dev agents and segment writer in separate PowerShell windows:
    - Cheif Presenter (port 2101)
    - Gale Presenter (port 2102)
    - Cheif Meteorologist (port 2103)
    - Gale Meteorologist (port 2104)
    - Camera Scout (port 2105)
    - Segment Writer
#>

$repoRoot = "C:\Users\hrkad\OneDrive\OS\Documents\finalbuild\derecho"

$agents = @(
    @{ Name = "Cheif Presenter";    Command = "npm run dev:cheif-presenter -- --port 2101 --no-ui" },
    @{ Name = "Gale Presenter";     Command = "npm run dev:gale-presenter -- --port 2102 --no-ui" },
    @{ Name = "Cheif Meteorologist"; Command = "npm run dev:cheif-meteorologist -- --port 2103" },
    @{ Name = "Gale Meteorologist";  Command = "npm run dev:gale-meteorologist -- --port 2104" },
    @{ Name = "Camera Scout";       Command = "npm run dev:camera-scout -- --port 2105" },
    @{ Name = "Segment Writer";     Command = "npm run segment-writer" }
)

Write-Host "Starting 5 Derecho agents and segment writer in separate PowerShell windows..." -ForegroundColor Cyan

foreach ($agent in $agents) {
    # Extract port from command
    if ($agent.Command -match '--port (\d+)') {
        $port = $matches[1]
    } else {
        $port = "unknown"
    }
    Write-Host "Starting $($agent.Name) on port $port..." -ForegroundColor Green
    Start-Process powershell -ArgumentList "-NoExit", "-Command", "cd '$repoRoot'; $($agent.Command)"
    Start-Sleep -Milliseconds 500
}

Write-Host "`nAll agents and segment writer launched. Check the agent windows for '[DEV] ready at ...'" -ForegroundColor Cyan
Write-Host "Ports: 2101 (Cheif Presenter), 2102 (Gale Presenter), 2103 (Cheif Meteorologist), 2104 (Gale Meteorologist), 2105 (Camera Scout)" -ForegroundColor Gray
