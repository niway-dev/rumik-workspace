# Copies the Microsoft C++ runtime of the installed Visual Studio to src-tauri/vc-runtime, where
# tauri.windows-installer.conf.json packs it next to the app. ONNX Runtime needs these DLLs, and
# Windows does not include them: without them the app does not open on a clean machine. Build
# machines always have them, so no test there notices.
$ErrorActionPreference = "Stop"

$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$visualStudio = & $vswhere -latest -products * -property installationPath
$runtime = Get-ChildItem "$visualStudio\VC\Redist\MSVC\*\x64\Microsoft.VC*.CRT" -Directory |
  Where-Object { $_.Parent.Parent.Name -as [version] } |
  Sort-Object { [version]$_.Parent.Parent.Name } |
  Select-Object -Last 1
if (-not $runtime) { throw "No C++ runtime found in '$visualStudio'" }

$target = Join-Path $PSScriptRoot "..\src-tauri\vc-runtime"
New-Item -ItemType Directory -Force $target | Out-Null
foreach ($dll in "msvcp140.dll", "msvcp140_1.dll", "vcruntime140.dll", "vcruntime140_1.dll") {
  Copy-Item (Join-Path $runtime.FullName $dll) $target
}
Write-Host "Staged the C++ runtime from $($runtime.FullName)"
