# AeroTwin AI - one-command start (Windows PowerShell)
# Optional: $env:OPENAQ_API_KEY = "your-key"   # real CPCB/OpenAQ station data instead of simulation
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
if (-not (Test-Path ".venv")) {
    python -m venv .venv
    .\.venv\Scripts\python -m pip install -r requirements.txt
}
Write-Host "AeroTwin AI running at http://127.0.0.1:8000  (Ctrl+C to stop)"
.\.venv\Scripts\python -m uvicorn backend.api:app --host 127.0.0.1 --port 8000
