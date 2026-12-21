# DeskHub setup: installs (or updates) DeskHub for the current Windows user. No admin needed.
#   - finds Python 3.10+ (offers to install Python 3.12 with winget if there is none)
#   - copies DeskHub to %USERPROFILE%\DeskHub (an update keeps your data and shortcuts)
#   - installs its libraries into a private environment there (.venv), so nothing else changes
#   - adds Start menu entries, optionally starts it at sign-in, and lists it in Settings > Apps
# Run "Install DeskHub.cmd", or:  powershell -ExecutionPolicy Bypass -File setup\setup.ps1 [-Dir path] [-Yes] [-NoStartup] [-NoLaunch]
param(
    [string]$Dir = (Join-Path $env:USERPROFILE 'DeskHub'),
    [switch]$Yes,        # answer yes to every question
    [switch]$NoStartup,  # don't start DeskHub at sign-in
    [switch]$NoLaunch,   # don't open DeskHub when done
    [switch]$NoShortcuts # files and libraries only: no Start menu, sign-in or Apps entries (for testing)
)
$ErrorActionPreference = 'Stop'
$pkg = Split-Path -Parent $PSScriptRoot
$app = Join-Path $pkg 'app'
if (-not (Test-Path (Join-Path $app 'deskhub.pyw'))) { throw "Can't find the DeskHub files next to this script ($app)." }
$version = (Get-Content (Join-Path $PSScriptRoot 'version.txt') -ErrorAction SilentlyContinue) -as [string]
if (-not $version) { $version = '1.0' }

function Ask($question) {
    if ($Yes) { return $true }
    $a = Read-Host "$question [Y/n]"
    return ($a -eq '' -or $a -match '^(y|yes)$')
}
function Step($text) { Write-Host "`n== $text" -ForegroundColor Cyan }

Write-Host "DeskHub setup $version" -ForegroundColor Green
Write-Host "Installs to: $Dir"

# ------------------------------------------------------------------ Python
function Find-Python {
    $tries = @(@('py', '-3.12'), @('py', '-3'), @('python'), @("$env:LOCALAPPDATA\Programs\Python\Python312\python.exe"))
    foreach ($t in $tries) {
        $exe = $t[0]; $pre = @($t | Select-Object -Skip 1)
        if (-not (Get-Command $exe -ErrorAction SilentlyContinue)) { continue }
        try {
            $out = & $exe @pre -c "import sys; print(sys.executable if sys.version_info >= (3, 10) else '')" 2>$null
            if ($LASTEXITCODE -eq 0 -and $out -and (Test-Path $out.Trim())) { return $out.Trim() }
        } catch {}
    }
    return $null
}

Step 'Checking for Python'
$py = Find-Python
if (-not $py) {
    Write-Host 'Python 3.10 or newer is not installed.'
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        throw 'Install Python 3.12 from https://www.python.org/downloads/ (tick "Add python.exe to PATH"), then run setup again.'
    }
    if (-not (Ask 'Install Python 3.12 now with winget (from python.org)?')) { throw 'DeskHub needs Python. Install it, then run setup again.' }
    winget install -e --id Python.Python.3.12 --scope user
    $py = Find-Python
    if (-not $py) { throw 'Python was installed but cannot be found yet. Close this window and run setup again.' }
}
Write-Host "Using $py"

# ------------------------------------------------------------------ stop a running copy (updates)
$running = Get-CimInstance Win32_Process -Filter "Name like 'python%'" |
    Where-Object { $_.CommandLine -and $_.CommandLine -like "*$Dir\deskhub.pyw*" }
if ($running) {
    Step 'Closing the running DeskHub so it can be updated'
    $running | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
    Start-Sleep 2
}

# ------------------------------------------------------------------ copy files
Step 'Copying DeskHub'
$update = Test-Path (Join-Path $Dir 'deskhub.pyw')
New-Item -ItemType Directory -Force $Dir | Out-Null
# /E all folders; data, shortcuts and the environment aren't in the package, so an update leaves them alone.
robocopy $app $Dir /E /NFL /NDL /NJH /NJS /NP /XD __pycache__ | Out-Null
if ($LASTEXITCODE -ge 8) { throw "Copying files failed (robocopy code $LASTEXITCODE)." }
Copy-Item (Join-Path $PSScriptRoot 'uninstall.ps1') $Dir -Force
Copy-Item (Join-Path $PSScriptRoot 'requirements.txt') $Dir -Force
Write-Host ($(if ($update) { 'Updated' } else { 'Installed' }) + " files in $Dir")

# ------------------------------------------------------------------ libraries
Step 'Installing libraries (first time takes a few minutes, about 300 MB)'
$venv = Join-Path $Dir '.venv'
if (-not (Test-Path (Join-Path $venv 'Scripts\python.exe'))) { & $py -m venv $venv; if ($LASTEXITCODE) { throw 'Could not create the Python environment.' } }
$vpy = Join-Path $venv 'Scripts\python.exe'
$vpyw = Join-Path $venv 'Scripts\pythonw.exe'
& $vpy -m pip install --disable-pip-version-check -q -r (Join-Path $Dir 'requirements.txt')
if ($LASTEXITCODE) { throw 'Installing libraries failed. Check your internet connection and run setup again.' }
& $vpy -c "import webview, PyQt6.QtWebEngineWidgets, PIL; print('libraries OK')"
if ($LASTEXITCODE) { throw 'The libraries installed but do not load.' }

# ------------------------------------------------------------------ shortcuts
$script = Join-Path $Dir 'deskhub.pyw'
if ($NoShortcuts) {
    Write-Host "`nInstalled files and libraries only (-NoShortcuts). Run with: `"$vpyw`" `"$script`"" -ForegroundColor Green
    return
}
Step 'Adding Start menu entries'
$programs = [Environment]::GetFolderPath('Programs')
$ws = New-Object -ComObject WScript.Shell
$lnk = $ws.CreateShortcut((Join-Path $programs 'DeskHub.lnk'))
$lnk.TargetPath = $vpyw; $lnk.Arguments = '"' + $script + '"'; $lnk.WorkingDirectory = $Dir
$lnk.IconLocation = "$env:SystemRoot\System32\imageres.dll,76"; $lnk.Description = 'DeskHub desktop layer'
$lnk.Save()
$un = $ws.CreateShortcut((Join-Path $programs 'Uninstall DeskHub.lnk'))
$un.TargetPath = 'powershell.exe'
$un.Arguments = '-NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $Dir 'uninstall.ps1') + '"'
$un.IconLocation = "$env:SystemRoot\System32\imageres.dll,84"; $un.Save()

$vbs = Join-Path ([Environment]::GetFolderPath('Startup')) 'DeskHub.vbs'
$startAtSignIn = $false
if (-not $NoStartup) {
    # An update keeps the earlier choice; a new install asks.
    $startAtSignIn = (Test-Path $vbs -PathType Leaf) -or (Ask 'Start DeskHub automatically when you sign in?')
}
if ($startAtSignIn) {
    "CreateObject(""WScript.Shell"").Run """"""$vpyw"""" """"$script"""""", 0, False" | Set-Content -Path $vbs -Encoding ASCII
    Write-Host 'Starts at sign-in (turn off in DeskHub > Settings > Start with Windows).'
}

# Settings > Apps entry, so it can be uninstalled like any app
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\DeskHub'
New-Item -Path $key -Force | Out-Null
$vals = @{
    DisplayName = 'DeskHub'; DisplayVersion = $version; Publisher = 'DeskHub'; InstallLocation = $Dir
    DisplayIcon = "$env:SystemRoot\System32\imageres.dll,76"
    UninstallString = 'powershell.exe -NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $Dir 'uninstall.ps1') + '"'
}
foreach ($k in $vals.Keys) { Set-ItemProperty -Path $key -Name $k -Value $vals[$k] }
Set-ItemProperty -Path $key -Name NoModify -Value 1 -Type DWord
Set-ItemProperty -Path $key -Name NoRepair -Value 1 -Type DWord

# ------------------------------------------------------------------ done
Write-Host "`nDeskHub is installed." -ForegroundColor Green
Write-Host 'Heads-up: DeskHub moves new desktop shortcuts into its Shortcuts drawer.'
Write-Host 'To keep them on the desktop, turn off Settings > Collect desktop shortcuts.'
if (-not $NoLaunch) { Start-Process -FilePath $vpyw -ArgumentList ('"' + $script + '"') -WorkingDirectory $Dir }
