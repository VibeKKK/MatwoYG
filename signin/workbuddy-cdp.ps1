# workbuddy-cdp.ps1 -- relaunch WorkBuddy with the DevTools port open.
#
# Why this exists: since the 2026-11 build, WorkBuddy encrypts accessToken and
# refreshToken at rest ({ $wbEncrypted: 1, envelope: <AES-256-GCM> }) and the key
# lives only in the main process's credentialProtectionBootstrap. It is never
# written to disk, never handed to DPAPI, never in Credential Manager. So no
# file-side decryption exists for this version -- every 2026 community script
# that assumes a plaintext string is now a no-op.
#
# The only non-invasive door left is the renderer: launch with
# WORKBUDDY_REMOTE_DEBUGGING_PORT set and the app opens a CDP endpoint that can
# read the live token out of the page context. WorkBuddy only honours this env
# var at process start (a --remote-debugging-port flag is discarded -- verified
# against app.asar), hence a relaunch instead of an attach.
#
# Use it when you are fine with WorkBuddy restarting. Close unsaved chats first.
$ErrorActionPreference = 'Stop'
$port = 9224
$exe = 'D:\code app\ai code\WorkBuddy\WorkBuddy.exe'
if (-not (Test-Path $exe)) { Write-Host ('not found: ' + $exe); exit 1 }
$running = Get-Process -Name WorkBuddy -ErrorAction SilentlyContinue
if ($running) {
  Write-Host ('WorkBuddy is running (' + $running.Count + ' processes). Asking it to quit...')
  $running | Where-Object { $_.MainWindowHandle -ne 0 } | ForEach-Object { $_.CloseMainWindow() | Out-Null }
  Start-Sleep -Seconds 4
  Get-Process -Name WorkBuddy -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Seconds 2
}
$env:WORKBUDDY_REMOTE_DEBUGGING_PORT = [string]$port
Start-Process -FilePath $exe
Write-Host ('started with CDP on 127.0.0.1:' + $port)
for ($i = 0; $i -lt 40; $i++) {
  Start-Sleep -Milliseconds 750
  try {
    $r = Invoke-WebRequest -Uri ('http://127.0.0.1:' + $port + '/json/version') -UseBasicParsing -TimeoutSec 2 -Headers @{ Host = ('localhost:' + $port) }
    if ($r.StatusCode -eq 200) { Write-Host 'CDP is up.'; exit 0 }
  } catch { }
}
Write-Host 'CDP did not come up within 30s. Check the client version still honours the env var.'
exit 1