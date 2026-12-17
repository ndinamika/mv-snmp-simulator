# One-command Windows updater for the Multi-Vendor SNMP Simulator
# Usage: .\update.ps1 [-Start]
param(
    [switch]$Start
)

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

Write-Host "Checking local changes..." -ForegroundColor Cyan
$dirty = git status --porcelain
$stashed = $false
if ($dirty) {
    Write-Host "Stashing local changes (e.g. config/ or profiles/) before pulling..." -ForegroundColor Yellow
    git stash push -u -m "pre-update-auto-stash" | Out-Null
    $stashed = $true
}

try {
    Write-Host "Pulling latest updates from origin..." -ForegroundColor Cyan
    git pull --ff-only
} finally {
    if ($stashed) {
        Write-Host "Restoring local changes..." -ForegroundColor Yellow
        git stash pop
    }
}

if (-not (Test-Path ".venv\Scripts\python.exe")) {
    Write-Host "Creating Python virtual environment..." -ForegroundColor Cyan
    python -m venv .venv
}

Write-Host "Updating Python dependencies..." -ForegroundColor Cyan
.\.venv\Scripts\pip.exe install -r requirements.txt

Write-Host "Rebuilding React Web Dashboard..." -ForegroundColor Cyan
npm --prefix frontend install
npm --prefix frontend run build

Write-Host ""
Write-Host "Update complete!" -ForegroundColor Green
if ($Start) {
    .\start.ps1
} else {
    Write-Host "Run .\start.ps1 to start the updated simulator." -ForegroundColor Yellow
}
