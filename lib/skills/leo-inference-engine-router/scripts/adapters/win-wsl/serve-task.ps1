<#
.SYNOPSIS
  Manage persistent WSL2 Python inference engines (vllm / sglang) via Windows Task Scheduler.
.EXAMPLE
  .\serve-task.ps1 start -Engine vllm -Model Qwen/Qwen2.5-1.5B-Instruct -Port 8000
  .\serve-task.ps1 start -Engine sglang -Model Qwen/Qwen2.5-1.5B-Instruct -Port 30000
#>
param(
    [Parameter(Position = 0)][ValidateSet('start', 'stop', 'status', 'logs', 'autostart-on', 'autostart-off')][string]$Action = 'status',
    [ValidateSet('vllm', 'sglang')][string]$Engine = 'vllm',
    [string]$Model = 'Qwen/Qwen2.5-1.5B-Instruct',
    [string]$Name = '',
    [int]$MaxLen = 4096,
    [double]$GpuUtil = 0.85,
    [int]$Port = 0,
    [string]$Extra = '',
    [string]$Distro = '',
    [string]$User = '',
    [string]$Venv = '',
    [int]$TimeoutSec = 600,
    [switch]$Autostart
)
$ErrorActionPreference = 'Stop'
$env:WSL_UTF8 = '1'
Push-Location $env:SystemDrive\

function Resolve-WslDistro {
    if ($Distro) { return $Distro }
    if ($env:VLLM_WSL_DISTRO) { return $env:VLLM_WSL_DISTRO }
    $list = @(wsl.exe -l -q 2>$null | ForEach-Object { $_.Trim() } | Where-Object { $_ -and $_ -notmatch '^docker-desktop' })
    $u = $list | Where-Object { $_ -like 'Ubuntu*' } | Select-Object -First 1
    if ($u) { return $u }
    if ($list.Count -gt 0) { return $list[0] }
    throw 'No WSL distribution found.'
}

function Resolve-WslUser([string]$targetDistro) {
    if ($User) { return $User }
    if ($env:VLLM_WSL_USER) { return $env:VLLM_WSL_USER }
    $ErrorActionPreference = 'Continue'
    $detected = (wsl.exe -d $targetDistro -- whoami 2>$null | ForEach-Object { "$_" } | Where-Object { $_ -notmatch 'Failed to translate' } | Select-Object -First 1)
    if ($detected -and $detected.Trim()) { return $detected.Trim() }
    return $env:USERNAME.ToLower()
}

try {
$Distro = Resolve-WslDistro
$User = Resolve-WslUser $Distro
if ($Port -le 0) { $Port = if ($Engine -eq 'sglang') { 30000 } else { 8000 } }
if (-not $Venv) { $Venv = if ($Engine -eq 'sglang') { '~/sglang-env' } else { '~/vllm-env' } }
if (-not $Name) { $Name = ($Model.Split('/')[-1]).ToLower() }
$TaskName = "LeoInference-$Engine"
$ServeSh = "~/.leo-inference-$Engine.sh"
$LogFile = "~/leo-inference-$Engine.log"
$ProcPattern = if ($Engine -eq 'sglang') { '[s]glang.launch_server' } else { '[v]llm serve' }
$Base = "http://localhost:$Port"

function Invoke-Wsl([string]$cmd, [string]$as = $User) {
    $ErrorActionPreference = 'Continue'
    wsl.exe -d $Distro -u $as --cd / -- bash -lc $cmd 2>&1 | ForEach-Object { "$_" } | Where-Object { $_ -notmatch 'Failed to translate' }
}
function Test-Health {
    $code = curl.exe -s --noproxy '*' -m 3 -o NUL -w '%{http_code}' "$Base/health"
    return ($code -eq '200')
}
function Write-ServeScript {
    $launch = if ($Engine -eq 'sglang') {
        "export SGLANG_USE_MODELSCOPE=true; exec python -m sglang.launch_server --model-path '$Model' --served-model-name '$Name' --context-length $MaxLen --mem-fraction-static $GpuUtil --host 0.0.0.0 --port $Port $Extra > $LogFile 2>&1"
    } else {
        "exec vllm serve '$Model' --served-model-name '$Name' --max-model-len $MaxLen --gpu-memory-utilization $GpuUtil --host 0.0.0.0 --port $Port $Extra > $LogFile 2>&1"
    }
    $script = @"
#!/usr/bin/env bash
[ -f ~/.vllm-lab.env ] && . ~/.vllm-lab.env
[ -f ~/.leo-inference.env ] && . ~/.leo-inference.env
[ -f $Venv/bin/activate ] && . $Venv/bin/activate
cd ~
$launch
"@ -replace "`r",""
    $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($script))
    Invoke-Wsl "echo '$b64' | base64 -d > $ServeSh && chmod +x $ServeSh" | Out-Null
}
function Register-EngineTask([bool]$withLogonTrigger) {
    $arg = "--headless wsl.exe -d $Distro -u $User --cd / -- bash $ServeSh"
    $act = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument $arg
    $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
    $prin = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive
    $params = @{ TaskName = $TaskName; Action = $act; Settings = $set; Principal = $prin; Force = $true }
    if ($withLogonTrigger) { $params.Trigger = (New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME") }
    Register-ScheduledTask @params | Out-Null
}
function Stop-EngineAll {
    Invoke-Wsl "pkill -f '$ProcPattern'; sleep 3; pkill -9 -f '$ProcPattern' 2>/dev/null; pkill -9 -f '[V]LLM::' 2>/dev/null; pkill -9 -f '[s]glang::' 2>/dev/null; true" | Out-Null
    foreach ($tn in @($TaskName, 'LeoVllmRuntime')) {
        $t = Get-ScheduledTask -TaskName $tn -ErrorAction SilentlyContinue
        if ($t -and $t.State -eq 'Running') {
            Stop-ScheduledTask -TaskName $tn -ErrorAction SilentlyContinue
            Start-Sleep 1
        }
    }
    $left = Invoke-Wsl "pgrep -f '$ProcPattern' >/dev/null && echo still-running || echo stopped"
    return ($left -join "`n")
}

switch ($Action) {
    'start' {
        if (Test-Health) {
            Write-Host "$Engine already running: $Base" -ForegroundColor Yellow
            curl.exe -s --noproxy '*' "$Base/v1/models"; Write-Host ""
            return
        }
        Write-ServeScript
        $existingTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        $keepLogon = [bool]$Autostart -or ($existingTask -and ($existingTask.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' }))
        $useTask = $true
        try {
            Register-EngineTask -withLogonTrigger:$keepLogon
            Start-ScheduledTask -TaskName $TaskName
        } catch {
            $useTask = $false
            Write-Warning "Task Scheduler registration failed; falling back to hidden wsl.exe: $_"
            Start-Process wsl.exe -WindowStyle Hidden -ArgumentList @('-d', $Distro, '-u', $User, '--cd', '/', '--', 'bash', $ServeSh)
        }
        Write-Host "Starting $Engine ($Model) in $Distro on :$Port..." -ForegroundColor Cyan
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $loopbackResetDone = $false
        $wslReadyMisses = 0
        while ($sw.Elapsed.TotalSeconds -lt $TimeoutSec) {
            Start-Sleep 5
            if (Test-Health) {
                $mode = if ($useTask) { "task:$TaskName" } else { 'hidden-proc' }
                Write-Host "Ready ($([int]$sw.Elapsed.TotalSeconds)s, $mode): $Base/v1  model=$Name" -ForegroundColor Green
                return
            }
            $alive = Invoke-Wsl "pgrep -f '$ProcPattern' >/dev/null && echo y || echo n"
            if ($alive -notcontains 'y') {
                Write-Host "Startup failed for $Engine. Log tail:" -ForegroundColor Red
                Invoke-Wsl "grep -E 'Error|error|OOM|out of memory|Traceback|Exception' $LogFile | tail -20"
                exit 1
            }
            $wslHealth = (Invoke-Wsl "curl -s --noproxy '*' -m 2 -o /dev/null -w '%{http_code}' http://127.0.1.1:$Port/health") -join ''
            if ($wslHealth -eq '200' -and -not $loopbackResetDone) {
                $wslReadyMisses++
                if ($wslReadyMisses -ge 2) {
                    Write-Host 'Detected stale WSL localhost forwarding; resetting WSL network...' -ForegroundColor Yellow
                    $loopbackResetDone = $true
                    Stop-EngineAll | Out-Null
                    wsl.exe --shutdown
                    Start-Sleep 3
                    if ($useTask) { Start-ScheduledTask -TaskName $TaskName }
                    else { Start-Process wsl.exe -WindowStyle Hidden -ArgumentList @('-d', $Distro, '-u', $User, '--cd', '/', '--', 'bash', $ServeSh) }
                }
            }
        }
        Write-Host "Startup timed out for $Engine; inspect logs." -ForegroundColor Red; exit 1
    }
    'stop' {
        $res = Stop-EngineAll
        Write-Output $res
    }
    'autostart-on' {
        $hasScript = (Invoke-Wsl "[ -f $ServeSh ] && echo y || echo n") -join ''
        if ($hasScript -ne 'y') { Write-ServeScript }
        Register-EngineTask -withLogonTrigger:$true
        Write-Host "Autostart enabled at logon (task=$TaskName)." -ForegroundColor Green
    }
    'autostart-off' {
        $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        if ($t) { Register-EngineTask -withLogonTrigger:$false }
        Write-Host "Autostart disabled (task=$TaskName)." -ForegroundColor Yellow
    }
    'status' {
        $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        $taskInfo = if ($t) {
            $auto = if ($t.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' }) { 'autostart:on' } else { 'autostart:off' }
            "$TaskName=$($t.State) ($auto, distro=$Distro)"
        } else { "$TaskName=unregistered (distro=$Distro)" }
        if (Test-Health) {
            Write-Host "Running ($Engine): $Base  [$taskInfo]" -ForegroundColor Green
            curl.exe -s --noproxy '*' "$Base/v1/models"; Write-Host ""
        } else { Write-Host "Stopped ($Engine)  [$taskInfo]" -ForegroundColor Yellow }
        Invoke-Wsl "nvidia-smi --query-gpu=name,memory.used,memory.total,utilization.gpu --format=csv,noheader"
    }
    'logs' { Invoke-Wsl "grep -v -E 'it/s|s/it|B/s' $LogFile 2>/dev/null | tail -40" }
}
} finally { Pop-Location }
