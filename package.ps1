param(
  [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$manifestPath = Join-Path $root 'extension\manifest.json'
$manifest = Get-Content $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$version = ([string]$manifest.version).Trim()
if (-not $version) { throw 'extension\manifest.json: version is empty' }

$hostExe = Join-Path $root 'native\SigilHostXrayHost.exe'
$hostSrc = Join-Path $root 'native\Host.cs'
if (-not $SkipBuild) {
  $needBuild = -not (Test-Path $hostExe)
  if (-not $needBuild) {
    $needBuild = (Get-Item $hostSrc).LastWriteTimeUtc -gt (Get-Item $hostExe).LastWriteTimeUtc
  }
  if ($needBuild) { & (Join-Path $root 'native\build.ps1') }
}

foreach ($required in @($hostExe, (Join-Path $root 'xray\xray.exe'), $manifestPath)) {
  if (-not (Test-Path $required)) { throw "Required file not found: $required" }
}

$dist = Join-Path $root 'dist'
$stage = Join-Path $dist '_stage'
$zip = Join-Path $dist 'sigilhostbrowser.zip'
if (-not (Test-Path $dist)) { New-Item -ItemType Directory -Path $dist | Out-Null }
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage | Out-Null

function Copy-ProjectPath([string]$relative) {
  $src = Join-Path $root $relative
  if (-not (Test-Path -LiteralPath $src)) { throw "Required project file not found: $src" }
  $dst = Join-Path $stage $relative
  $parent = Split-Path $dst -Parent
  if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
  Copy-Item -Path $src -Destination $dst -Recurse -Force
}

# Документация и установка
foreach ($file in @(
  'install.cmd', 'install.ps1',
  'README.md', 'README.en.md', 'README.fa.md', 'README.tk.md', 'README.zh.md'
)) {
  Copy-ProjectPath $file
}

# В архиве нет папки docs с обложками, поэтому в локальных README убираем строку обложки.
foreach ($file in @('README.md', 'README.en.md', 'README.fa.md', 'README.tk.md', 'README.zh.md')) {
  $readmePath = Join-Path $stage $file
  $text = Get-Content -LiteralPath $readmePath -Raw -Encoding UTF8
  $text = $text -replace '^!\[SigilHost Browser\]\(docs/cover-[a-z]{2}\.png\)\r?\n\r?\n', ''
  [System.IO.File]::WriteAllText($readmePath, $text, (New-Object System.Text.UTF8Encoding($false)))
}

# Расширение целиком
Copy-ProjectPath 'extension'

# Локальный помощник: исходник, сборка и готовый exe.
# native\com.sigilhost.xray.json не кладём: он создаётся install.ps1 с абсолютным путём.
foreach ($file in @('native\Host.cs', 'native\build.ps1', 'native\SigilHostXrayHost.exe')) {
  Copy-ProjectPath $file
}

# Xray-core. Базы geoip.dat/geosite.dat в архив не входят:
# они скачиваются по ссылкам из подписки, а если их нет — помощник создаёт заглушки.
foreach ($file in @('xray\xray.exe', 'xray\LICENSE', 'xray\version.txt')) {
  Copy-ProjectPath $file
}

# Проверка, что в архиве есть всё, что требует автообновление
foreach ($rel in @('extension\manifest.json', 'native\SigilHostXrayHost.exe', 'xray\xray.exe')) {
  if (-not (Test-Path (Join-Path $stage $rel))) { throw "Staging is missing $rel" }
}

if (Test-Path $zip) { Remove-Item $zip -Force }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory(
  $stage,
  $zip,
  [System.IO.Compression.CompressionLevel]::Optimal,
  $false
)
Remove-Item $stage -Recurse -Force

$hash = (Get-FileHash -Path $zip -Algorithm SHA256).Hash.ToLowerInvariant()
$size = (Get-Item $zip).Length
Write-Host "Package:  $zip"
Write-Host "Version:  $version"
Write-Host "Size:     $([Math]::Round($size / 1MB, 2)) MB ($size bytes)"
Write-Host "SHA-256:  $hash"
Write-Host ''
Write-Host "Next: create a public GitHub release with tag v$version and upload dist\sigilhostbrowser.zip (see README2.md)."
