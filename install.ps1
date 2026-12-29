$ErrorActionPreference = 'Stop'

$root = $PSScriptRoot
# Файлы из скачанного архива помечены как «из интернета»: снимаем метку, чтобы Windows
# не показывала предупреждение безопасности при запуске помощника и xray.exe.
Get-ChildItem -LiteralPath $root -Recurse -File -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue
$extensionManifest = Join-Path $root 'extension\manifest.json'
$hostExe = Join-Path $root 'native\SigilHostXrayHost.exe'

if (-not (Test-Path $hostExe)) {
  Write-Host 'Host executable not found, building it...'
  & (Join-Path $root 'native\build.ps1')
  if (-not (Test-Path $hostExe)) {
    throw "Host executable not found after build: $hostExe"
  }
}

$manifest = Get-Content $extensionManifest -Raw -Encoding UTF8 | ConvertFrom-Json
if (-not $manifest.key) {
  throw 'extension\manifest.json has no "key": a stable extension ID is required for native messaging.'
}

$der = [Convert]::FromBase64String($manifest.key)
$sha = [System.Security.Cryptography.SHA256]::Create()
$hash = $sha.ComputeHash($der)
$hex = ([BitConverter]::ToString($hash, 0, 16) -replace '-', '').ToLowerInvariant()
$extensionId = -join ($hex.ToCharArray() | ForEach-Object { [char](97 + [Convert]::ToInt32([string]$_, 16)) })

$nativeManifestPath = Join-Path $root 'native\com.sigilhost.xray.json'
$nativeManifest = [ordered]@{
  name            = 'com.sigilhost.xray'
  description     = 'SigilHost Xray local helper'
  path            = $hostExe
  type            = 'stdio'
  allowed_origins = @("chrome-extension://$extensionId/")
}
$json = $nativeManifest | ConvertTo-Json -Depth 5
[System.IO.File]::WriteAllText($nativeManifestPath, $json + "`n", (New-Object System.Text.UTF8Encoding($false)))

$browsers = @('Google\Chrome', 'Microsoft\Edge', 'Chromium')
foreach ($browser in $browsers) {
  $registryPath = "HKCU:\Software\$browser\NativeMessagingHosts\com.sigilhost.xray"
  New-Item -Path $registryPath -Force | Out-Null
  Set-ItemProperty -Path $registryPath -Name '(default)' -Value $nativeManifestPath
}

Write-Host "Native host manifest: $nativeManifestPath"
Write-Host "Extension ID: $extensionId"
Write-Host "Native messaging host registered for: $($browsers -join ', ')"
Write-Host ''
Write-Host 'Next steps:'
Write-Host '  1. Open chrome://extensions in Chrome.'
Write-Host '  2. Enable "Developer mode" (top right).'
Write-Host '  3. Click "Load unpacked" and select the extension folder:'
Write-Host "     $(Join-Path $root 'extension')"
Write-Host '  4. Restart Chrome if the extension was already loaded before running this script.'
