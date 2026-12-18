# Deploys the portal and stamps a new version, so open portals update themselves.
# Use:  .\deploy.ps1 "What changed"
param([string]$Message = "Update")
Set-Location $PSScriptRoot

$version = Get-Date -Format "yyyyMMdd-HHmmss"

# The version the running code was built with (read by updater.js)
Set-Content -Path "js\version.js" -Value ('export const VERSION = "' + $version + '";') -Encoding utf8

# version: the update checks (app-update.js, updates.js) · v: older copies of the portal
# No file list: each device refreshes only the files its own page uses
@{ version = $version; v = $version } | ConvertTo-Json | Set-Content -Path version.json -Encoding UTF8

git add -A
git commit -m $Message
git push
Write-Host "Deployed version $version" -ForegroundColor Green