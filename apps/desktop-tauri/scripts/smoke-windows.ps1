# Installs the built Windows installer, opens the app and checks that it stays open and uses the
# C++ runtime it was shipped with.
$ErrorActionPreference = "Stop"

$bundle = Join-Path $PSScriptRoot "..\src-tauri\target\release\bundle\nsis"
$installer = Get-ChildItem "$bundle\*-setup.exe" | Select-Object -First 1
Start-Process $installer.FullName -ArgumentList "/S" -Wait
$folder = Join-Path $env:LOCALAPPDATA "Rumik"
Get-ChildItem $folder | Format-Table Name, Length

$app = Start-Process (Join-Path $folder "desktop-tauri.exe") -PassThru
Start-Sleep -Seconds 20
$app.Refresh()
if ($app.HasExited) { throw "The app closed on its own with exit code $($app.ExitCode)" }
Write-Host "Open after 20 seconds, window title: '$($app.MainWindowTitle)'"
$runtime = $app.Modules | Where-Object { $_.ModuleName -match "^(msvcp140|vcruntime140|directml)" }
$runtime | Format-Table ModuleName, FileName
$outside = $runtime | Where-Object { $_.ModuleName -match "^msvcp140" -and $_.FileName -notlike "$folder*" }
Stop-Process -Id $app.Id -Force
if ($outside) { throw "The app loaded a C++ runtime it does not ship" }
