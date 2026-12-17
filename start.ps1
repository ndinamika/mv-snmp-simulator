# One-click Windows launcher for the Multi-Vendor SNMP Simulator
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not (Test-Path ".venv\Scripts\python.exe")) {
    Write-Host "Creating Python virtual environment..." -ForegroundColor Cyan
    python -m venv .venv
    .\.venv\Scripts\pip.exe install -r requirements.txt
}

if (-not (Test-Path "frontend\dist\index.html")) {
    Write-Host "Building React Web Dashboard..." -ForegroundColor Cyan
    npm --prefix frontend install
    npm --prefix frontend run build
}

Write-Host ""
Write-Host "=====================================================" -ForegroundColor Green
Write-Host " NetSim SNMP Simulator Starting" -ForegroundColor Green
Write-Host " Web Dashboard : http://localhost:8080" -ForegroundColor Yellow
Write-Host " REST API Docs : http://localhost:8080/docs" -ForegroundColor Yellow
Write-Host " Trap Receiver : UDP 127.0.0.1:1160" -ForegroundColor Yellow
Write-Host " SNMP Devices  : UDP 127.0.0.1:1161 - 1166" -ForegroundColor Yellow
Write-Host "=====================================================" -ForegroundColor Green
Write-Host ""

.\.venv\Scripts\python.exe -m backend.main
