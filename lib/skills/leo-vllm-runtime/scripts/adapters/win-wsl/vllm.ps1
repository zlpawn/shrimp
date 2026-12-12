<#
.SYNOPSIS
  在 Windows 上管理 WSL 中的 vLLM 常驻服务（start / stop / status / test / logs / autostart-on / autostart-off）。
  通过 Windows 任务计划程序（LeoVllmRuntime）无窗口托管运行，脱离终端与 Agent 进程树，随时启停。
.EXAMPLE
  .\vllm.ps1 start
  .\vllm.ps1 start -Model Qwen/Qwen2.5-3B-Instruct-AWQ -MaxLen 2048 -GpuUtil 0.9 -Extra "--quantization awq --enforce-eager"
  .\vllm.ps1 test
  .\vllm.ps1 stop
  .\vllm.ps1 autostart-on
#>
param(
    [Parameter(Position = 0)][ValidateSet('start', 'stop', 'status', 'test', 'logs', 'autostart-on', 'autostart-off')][string]$Action = 'status',
    [string]$Model = 'Qwen/Qwen2.5-1.5B-Instruct',
    [string]$Name = '',
    [int]$MaxLen = 4096,
    [double]$GpuUtil = 0.85,
    [int]$Port = 8000,
    [string]$Extra = '--enforce-eager',
    [string]$Distro = 'Ubuntu-24.04',
    [string]$User = $env:USERNAME.ToLower(),
    [int]$TimeoutSec = 600,
    [string]$TaskName = 'LeoVllmRuntime',
    [switch]$Autostart
)
$ErrorActionPreference = 'Stop'
$env:WSL_UTF8 = '1'
Push-Location $env:SystemDrive\   # 避免 WSL 翻译当前目录失败
if (-not $Name) { $Name = ($Model.Split('/')[-1]).ToLower() }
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
    $script = @"
#!/usr/bin/env bash
. ~/.vllm-lab.env
. ~/vllm-env/bin/activate
cd ~
exec vllm serve '$Model' --served-model-name '$Name' --max-model-len $MaxLen --gpu-memory-utilization $GpuUtil --host 0.0.0.0 --port $Port $Extra > ~/vllm-serve.log 2>&1
"@ -replace "`r",""
    $b64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($script))
    Invoke-Wsl "echo '$b64' | base64 -d > ~/.vllm-serve.sh && chmod +x ~/.vllm-serve.sh" | Out-Null
}
function Register-VllmTask([bool]$withLogonTrigger) {
    $arg = "--headless wsl.exe -d $Distro -u $User --cd / -- bash ~/.vllm-serve.sh"
    $act = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument $arg
    $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
    $prin = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive
    $params = @{ TaskName = $TaskName; Action = $act; Settings = $set; Principal = $prin; Force = $true }
    if ($withLogonTrigger) { $params.Trigger = (New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME") }
    Register-ScheduledTask @params | Out-Null
}
function Stop-VllmAll {
    Invoke-Wsl "pkill -f '[v]llm serve'; sleep 3; pkill -9 -f '[V]LLM::' 2>/dev/null; true" | Out-Null
    $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
    if ($t -and $t.State -eq 'Running') {
        Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        Start-Sleep 1
    }
    $left = Invoke-Wsl "pgrep -f '[v]llm serve' >/dev/null && echo still-running || echo stopped"
    return ($left -join "`n")
}

try {
switch ($Action) {
    'start' {
        if (Test-Health) {
            Write-Host "vLLM 已在运行：$Base" -ForegroundColor Yellow
            curl.exe -s --noproxy '*' "$Base/v1/models"; Write-Host ""
            return
        }
        Write-ServeScript
        $existingTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        $keepLogon = [bool]$Autostart -or ($existingTask -and ($existingTask.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' }))
        $useTaskScheduler = $true
        try {
            Register-VllmTask -withLogonTrigger:$keepLogon
            Start-ScheduledTask -TaskName $TaskName
        } catch {
            $useTaskScheduler = $false
            Write-Warning "任务计划程序注册失败，回退为隐藏进程模式：$_"
            Start-Process wsl.exe -WindowStyle Hidden -ArgumentList @('-d', $Distro, '-u', $User, '--cd', '/', '--', 'bash', '~/.vllm-serve.sh')
        }
        Write-Host "启动中：$Model（首次会从 ModelScope 下载模型）..." -ForegroundColor Cyan
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $loopbackResetDone = $false
        $wslReadyMisses = 0
        while ($sw.Elapsed.TotalSeconds -lt $TimeoutSec) {
            Start-Sleep 5
            if (Test-Health) {
                $mode = if ($useTaskScheduler) { "常驻托管:$TaskName" } else { "隐藏进程" }
                Write-Host "就绪（$([int]$sw.Elapsed.TotalSeconds)s，$mode）：$Base/v1  模型名：$Name" -ForegroundColor Green
                return
            }
            $alive = Invoke-Wsl "pgrep -f '[v]llm serve' >/dev/null && echo y || echo n"
            if ($alive -notcontains 'y') {
                Write-Host "启动失败，日志尾部：" -ForegroundColor Red
                Invoke-Wsl "grep -E 'Error|error|OOM|out of memory|Traceback' ~/vllm-serve.log | tail -15"
                exit 1
            }
            # 若 WSL 内部已就绪但 Windows localhost 仍不通，说明 mirrored 端口转发需重置
            $wslHealth = (Invoke-Wsl "curl -s --noproxy '*' -m 2 -o /dev/null -w '%{http_code}' http://127.0.1.1:$Port/health") -join ''
            if ($wslHealth -eq '200' -and -not $loopbackResetDone) {
                $wslReadyMisses++
                if ($wslReadyMisses -ge 2) {
                    Write-Host "检测到 WSL 端口转发未刷新，自动重置 WSL 网络后重拉..." -ForegroundColor Yellow
                    $loopbackResetDone = $true
                    Stop-VllmAll | Out-Null
                    wsl.exe --shutdown
                    Start-Sleep 3
                    if ($useTaskScheduler) { Start-ScheduledTask -TaskName $TaskName }
                    else { Start-Process wsl.exe -WindowStyle Hidden -ArgumentList @('-d', $Distro, '-u', $User, '--cd', '/', '--', 'bash', '~/.vllm-serve.sh') }
                }
            }
        }
        Write-Host "超时，用 .\vllm.ps1 logs 查看" -ForegroundColor Red; exit 1
    }
    'stop' {
        $res = Stop-VllmAll
        Write-Output $res
    }
    'autostart-on' {
        $hasScript = (Invoke-Wsl "[ -f ~/.vllm-serve.sh ] && echo y || echo n") -join ''
        if ($hasScript -ne 'y') { Write-ServeScript }
        Register-VllmTask -withLogonTrigger:$true
        Write-Host "已开启开机登录自启（任务：$TaskName，可用 .\vllm.ps1 autostart-off 关闭）" -ForegroundColor Green
    }
    'autostart-off' {
        $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        if ($t) { Register-VllmTask -withLogonTrigger:$false }
        Write-Host "已关闭开机登录自启（保留手动 .\vllm.ps1 start / stop）" -ForegroundColor Yellow
    }
    'status' {
        $t = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
        $taskInfo = if ($t) {
            $auto = if ($t.Triggers | Where-Object { $_.CimClass.CimClassName -eq 'MSFT_TaskLogonTrigger' }) { '自启:开' } else { '自启:关' }
            "$TaskName=$($t.State) ($auto)"
        } else { "$TaskName=未注册" }
        if (Test-Health) {
            Write-Host "运行中：$Base  [$taskInfo]" -ForegroundColor Green
            curl.exe -s --noproxy '*' "$Base/v1/models"; Write-Host ""
        } else { Write-Host "未运行  [$taskInfo]" -ForegroundColor Yellow }
        Invoke-Wsl "nvidia-smi --query-gpu=name,memory.used,memory.total,utilization.gpu --format=csv,noheader"
    }
    'test' {
        $m = (curl.exe -s --noproxy '*' -m 5 "$Base/v1/models" | ConvertFrom-Json).data[0].id
        $body = @{ model = $m; messages = @(@{ role = 'user'; content = '用两句话介绍一下你自己' }); max_tokens = 200 } | ConvertTo-Json -Depth 5 -Compress
        $tmp = Join-Path $env:TEMP 'vllm-test.json'
        [IO.File]::WriteAllText($tmp, $body, [Text.UTF8Encoding]::new($false))
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $raw = curl.exe -s --noproxy '*' -m 120 "$Base/v1/chat/completions" -H 'Content-Type: application/json' --data-binary "@$tmp"
        $sec = $sw.Elapsed.TotalSeconds
        $r = [Text.Encoding]::UTF8.GetString([Text.Encoding]::Default.GetBytes(($raw -join "`n"))) | ConvertFrom-Json
        Write-Host $r.choices[0].message.content
        $n = $r.usage.completion_tokens
        Write-Host ("--- {0}: {1} tokens / {2:N2}s = {3:N1} tok/s" -f $m, $n, $sec, ($n / $sec)) -ForegroundColor Cyan
    }
    'logs' { Invoke-Wsl "grep -v -E 'it/s|s/it|B/s' ~/vllm-serve.log | tail -40" }
}
} finally { Pop-Location }
