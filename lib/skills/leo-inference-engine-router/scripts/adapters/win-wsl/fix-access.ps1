<#
.SYNOPSIS
  Run as Administrator on Windows to allow inbound localhost/WSL traffic on inference engine ports
  (e.g. 8000 for vLLM, 30000 for SGLang) and restart WSL to verify drive mounting.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File .\fix-access.ps1
  powershell -ExecutionPolicy Bypass -File .\fix-access.ps1 -Ports 8000,30000
#>
param(
    [int[]]$Ports = @(8000, 30000),
    [string]$Distro = '',
    [string]$CheckDrive = 'c'
)

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) {
    Write-Host 'Please run this script in an Administrator PowerShell window.' -ForegroundColor Red
    Read-Host 'Press Enter to exit'
    exit 1
}

$env:WSL_UTF8 = '1'
if (-not $Distro) {
    $distros = @(wsl.exe -l -q 2>$null | ForEach-Object { $_.Trim() } | Where-Object { $_ -and $_ -notmatch '^docker-desktop' })
    $Distro = ($distros | Where-Object { $_ -like 'Ubuntu*' } | Select-Object -First 1)
    if (-not $Distro) { $Distro = $distros | Select-Object -First 1 }
}

$wslId = '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}'
foreach ($p in $Ports) {
    $ruleName = "vllm-$p"
    if (-not (Get-NetFirewallHyperVRule -Name $ruleName -ErrorAction SilentlyContinue)) {
        New-NetFirewallHyperVRule -Name $ruleName -DisplayName "WSL Inference $p" -Direction Inbound -VMCreatorId $wslId -Protocol TCP -LocalPorts $p -Action Allow | Out-Null
    }
    Get-NetFirewallHyperVRule -Name $ruleName | Format-List Name, Enabled, Action, Direction, LocalPorts
}

Write-Host 'Restarting WSL ...' -ForegroundColor Cyan
wsl.exe --shutdown
Start-Sleep 3
if ($Distro) {
    $drv = $CheckDrive.ToLower().TrimEnd(':')
    Write-Host "Checking WSL ($Distro) access to /mnt/$drv ..." -ForegroundColor Cyan
    wsl.exe -d $Distro -- bash -c "ls /mnt/$drv >/dev/null 2>&1 && echo MOUNT-OK || echo MOUNT-FAIL"
}
Read-Host 'Done. Press Enter to exit'
