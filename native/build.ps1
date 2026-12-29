$ErrorActionPreference = 'Stop'

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) {
  throw "csc.exe (.NET Framework 4.x) not found: $csc"
}

$source = Join-Path $PSScriptRoot 'Host.cs'
$output = Join-Path $PSScriptRoot 'SigilHostXrayHost.exe'

& $csc /nologo /codepage:65001 /target:exe /optimize+ "/out:$output" `
  /r:System.dll /r:System.Core.dll /r:System.Web.Extensions.dll /r:System.Net.Http.dll /r:System.IO.Compression.dll /r:System.IO.Compression.FileSystem.dll /r:System.Management.dll "$source"
if ($LASTEXITCODE -ne 0) {
  throw "csc failed with exit code $LASTEXITCODE"
}
Write-Host "Built $output"
