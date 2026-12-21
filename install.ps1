# Makes DeskHub start with Windows and adds it to the Start menu.
# Run:  powershell -ExecutionPolicy Bypass -File install.ps1      (add -Uninstall to undo)
param([switch]$Uninstall)

$dir     = Split-Path -Parent $MyInvocation.MyCommand.Path
$pyw     = (Get-Command pythonw -ErrorAction Stop).Source
$script  = Join-Path $dir 'deskhub.pyw'
$startup = [Environment]::GetFolderPath('Startup')
$menu    = Join-Path ([Environment]::GetFolderPath('Programs')) 'DeskHub.lnk'
$vbs     = Join-Path $startup 'DeskHub.vbs'

if ($Uninstall) {
    Remove-Item $vbs, $menu -ErrorAction SilentlyContinue
    Write-Host 'DeskHub removed from startup and the Start menu.'
    return
}

# Startup: a tiny VBS launcher so no console window flashes at sign-in.
"CreateObject(""WScript.Shell"").Run """"""$pyw"""" """"$script"""""", 0, False" |
    Set-Content -Path $vbs -Encoding ASCII

# Start menu entry.
$ws  = New-Object -ComObject WScript.Shell
$lnk = $ws.CreateShortcut($menu)
$lnk.TargetPath       = $pyw
$lnk.Arguments        = '"' + $script + '"'
$lnk.WorkingDirectory = $dir
$lnk.IconLocation     = "$env:SystemRoot\System32\imageres.dll,76"
$lnk.Description      = 'DeskHub desktop layer'
$lnk.Save()

# The old desktop launcher is no longer needed (DeskHub covers the desktop).
Remove-Item (Join-Path ([Environment]::GetFolderPath('Desktop')) 'DeskHub.lnk') -ErrorAction SilentlyContinue

Write-Host "Startup launcher: $vbs"
Write-Host "Start menu entry: $menu"
Get-Content $vbs
