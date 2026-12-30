# Installs the built Windows installer, opens the app and checks that it stays open and uses the
# C++ runtime it was shipped with.
$ErrorActionPreference = "Stop"

$bundle = Join-Path $PSScriptRoot "..\src-tauri\target\release\bundle\nsis"
$installer = Get-ChildItem "$bundle\*-setup.exe" | Select-Object -First 1
Start-Process $installer.FullName -ArgumentList "/S" -Wait
$folder = Join-Path $env:LOCALAPPDATA "Rumik"
Get-ChildItem $folder | Format-Table Name, Length
foreach ($dll in "msvcp140.dll", "msvcp140_1.dll", "vcruntime140.dll", "vcruntime140_1.dll") {
  if (-not (Test-Path (Join-Path $folder $dll))) { throw "The installer did not bring $dll" }
}

$app = Start-Process (Join-Path $folder "desktop-tauri.exe") -PassThru
Start-Sleep -Seconds 20
$app.Refresh()
if ($app.HasExited) { throw "The app closed on its own with exit code $($app.ExitCode)" }
Write-Host "Open after 20 seconds, window title: '$($app.MainWindowTitle)'"
$runtime = $app.Modules | Where-Object { $_.ModuleName -match "^(msvcp140|vcruntime140|directml)" }
$runtime | Format-Table ModuleName, FileName
$cpp = @($runtime | Where-Object { $_.ModuleName -match "^(msvcp140|vcruntime140)" })
$outside = $cpp | Where-Object { $_.FileName -notlike "$folder*" }
Stop-Process -Id $app.Id -Force
if (-not ($cpp.ModuleName -match "^msvcp140")) { throw "The app loaded no C++ runtime, so this check proves nothing" }
if ($outside) { throw "The app loaded a C++ runtime it does not ship" }
