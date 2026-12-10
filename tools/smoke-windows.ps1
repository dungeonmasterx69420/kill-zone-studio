# Starts a built program once without a window (KZDS_SMOKE=1) and checks that it launched: the page
# loaded, the desktop bridge answers with the expected version and the local server returns the
# settings. Used by the GitHub Actions workflows.
#   pwsh tools/smoke-windows.ps1 -Exe "<path to Kill-Zone Demo Studio.exe>" -Version 1.0.0
param(
  [Parameter(Mandatory = $true)][string]$Exe,
  [Parameter(Mandatory = $true)][string]$Version
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path -LiteralPath $Exe)) { throw "Program not found: $Exe" }
$out = New-TemporaryFile
$err = New-TemporaryFile
$env:KZDS_SMOKE = '1'
try {
  $p = Start-Process -FilePath $Exe -RedirectStandardOutput $out.FullName -RedirectStandardError $err.FullName -PassThru
  if (-not $p.WaitForExit(180000)) { $p.Kill(); throw 'The program did not finish its smoke test within 3 minutes' }
} finally {
  Remove-Item Env:KZDS_SMOKE
}
$lines = Get-Content -LiteralPath $out.FullName
$line = $lines | Where-Object { $_ -like 'KZDS_SMOKE {*' } | Select-Object -First 1
if (-not $line) {
  Write-Host '--- stdout'; $lines | Write-Host
  Write-Host '--- stderr'; Get-Content -LiteralPath $err.FullName | Write-Host
  throw 'The program did not print its KZDS_SMOKE report'
}
$r = $line.Substring('KZDS_SMOKE '.Length) | ConvertFrom-Json
Write-Host "version:  $($r.version)"
Write-Host "title:    $($r.page.title)"
Write-Host "bridge:   $($r.page.bridge)"
Write-Host "dialogs:  $($r.page.dialogs -join ', ')"
Write-Host "config:   $($r.page.config | ConvertTo-Json -Compress)"
Write-Host 'console:'; $r.log | ForEach-Object { Write-Host "  $_" }
$problems = @()
if ($r.version -ne $Version) { $problems += "version is $($r.version), expected $Version" }
if ($r.page.error) { $problems += "page error: $($r.page.error)" }
if ($r.page.title -ne 'Kill-Zone Demo Studio') { $problems += "page title is '$($r.page.title)'" }
if ($r.page.bridge -ne $Version) { $problems += "desktop bridge answered '$($r.page.bridge)'" }
if (-not $r.page.config.outputDir) { $problems += 'the local server did not return the settings' }
if ($problems.Count) { throw ('Smoke test failed: ' + ($problems -join '; ')) }
Write-Host 'Smoke test passed.'
