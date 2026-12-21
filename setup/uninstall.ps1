# Removes DeskHub for this Windows user: closes it, puts collected shortcuts back on the
# desktop, shows desktop icons again, and removes its Start menu, sign-in and Apps entries.
# Your DeskHub folder (with your tasks and settings in data\) is deleted only if you say so.
param([switch]$Yes)
$ErrorActionPreference = 'Stop'
$Dir = $PSScriptRoot
$vpy = Join-Path $Dir '.venv\Scripts\python.exe'

Write-Host "Uninstalling DeskHub from $Dir" -ForegroundColor Yellow
if (-not $Yes -and (Read-Host 'Continue? [Y/n]') -notmatch '^(|y|yes)$') { return }

Get-CimInstance Win32_Process -Filter "Name like 'python%'" |
    Where-Object { $_.CommandLine -and $_.CommandLine -like "*$Dir\deskhub.pyw*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Start-Sleep 1

# Undo what DeskHub did to the desktop, using its own code.
if (Test-Path $vpy) {
    & $vpy -c @"
import importlib.machinery, importlib.util, sys
sys.path.insert(0, r'$Dir')
ld = importlib.machinery.SourceFileLoader('dh', r'$Dir\deskhub.pyw')
m = importlib.util.module_from_spec(importlib.util.spec_from_loader('dh', ld)); ld.exec_module(m)
print('shortcuts put back on the desktop:', m.App.restore_desktop_shortcuts(None))
m.set_desktop_icons(True)
"@
}

$programs = [Environment]::GetFolderPath('Programs')
Remove-Item (Join-Path $programs 'DeskHub.lnk'), (Join-Path $programs 'Uninstall DeskHub.lnk') -ErrorAction SilentlyContinue
Remove-Item (Join-Path ([Environment]::GetFolderPath('Startup')) 'DeskHub.vbs') -ErrorAction SilentlyContinue
Remove-Item 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\DeskHub' -Recurse -ErrorAction SilentlyContinue
Write-Host 'Removed DeskHub from the Start menu, sign-in and Settings > Apps.'

if ($Yes -or (Read-Host "Also delete $Dir, including your tasks and settings? [y/N]") -match '^(y|yes)$') {
    Set-Location $env:TEMP
    Remove-Item $Dir -Recurse -Force
    Write-Host 'Deleted.'
} else {
    Write-Host "Kept $Dir (delete it yourself any time)."
}
