# 以管理员身份运行：右键 -> 使用 PowerShell 运行（或在管理员 PowerShell 中执行 D:\vllm-lab\scripts\fix-access.ps1）
# 作用：1) 在 Hyper-V 防火墙中只放行 WSL 的 8000 端口；2) 重启 WSL，让 C/D 盘重新挂载

$isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $isAdmin) { Write-Host "请用【管理员身份】运行此脚本" -ForegroundColor Red; Read-Host "按回车退出"; exit 1 }

$wslId = '{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}'
if (-not (Get-NetFirewallHyperVRule -Name vllm-8000 -ErrorAction SilentlyContinue)) {
    New-NetFirewallHyperVRule -Name vllm-8000 -DisplayName 'WSL vLLM 8000' -Direction Inbound -VMCreatorId $wslId -Protocol TCP -LocalPorts 8000 -Action Allow | Out-Null
}
Get-NetFirewallHyperVRule -Name vllm-8000 | Format-List Name, Enabled, Action, Direction, LocalPorts

Write-Host "重启 WSL ..." -ForegroundColor Cyan
wsl --shutdown
Start-Sleep 3
Write-Host "检查 Ubuntu 能否访问 D 盘：" -ForegroundColor Cyan
wsl -d Ubuntu-24.04 -- bash -c "ls /mnt/d | head -5 && echo MOUNT-OK || echo MOUNT-FAIL"
Read-Host "完成，按回车退出"
