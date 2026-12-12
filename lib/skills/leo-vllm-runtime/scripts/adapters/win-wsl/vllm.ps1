<#
.SYNOPSIS
  在 Windows 上管理 WSL 中的 vLLM 服务（start / stop / status / test / logs）。
.EXAMPLE
  .\vllm.ps1 start
  .\vllm.ps1 start -Model Qwen/Qwen2.5-3B-Instruct-AWQ -MaxLen 2048 -GpuUtil 0.9
  .\vllm.ps1 test
  .\vllm.ps1 stop
#>
param(
    [Parameter(Position = 0)][ValidateSet('start', 'stop', 'status', 'test', 'logs')][string]$Action = 'status',
    [string]$Model = 'Qwen/Qwen2.5-1.5B-Instruct',
    [string]$Name = '',
    [int]$MaxLen = 4096,
    [double]$GpuUtil = 0.85,
    [int]$Port = 8000,
    [string]$Extra = '--enforce-eager',
    [string]$Distro = 'Ubuntu-24.04',
    [string]$User = $env:USERNAME.ToLower(),
    [int]$TimeoutSec = 600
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

try {
switch ($Action) {
    'start' {
        if (Test-Health) { Write-Host "vLLM 已在运行：$Base" -ForegroundColor Yellow; Invoke-Wsl "curl -s --noproxy '*' http://127.0.0.1:$Port/v1/models | head -c 300"; return }
        $serve = ". ~/.vllm-lab.env; . ~/vllm-env/bin/activate; cd ~; exec vllm serve $Model --served-model-name $Name --max-model-len $MaxLen --gpu-memory-utilization $GpuUtil --host 0.0.0.0 --port $Port $Extra > ~/vllm-serve.log 2>&1"
        # 用隐藏的 wsl.exe 前台挂住服务，避免 WSL 空闲自动关机把服务带走
        Start-Process wsl.exe -WindowStyle Hidden -ArgumentList @('-d', $Distro, '-u', $User, '--cd', '/', '--', 'bash', '-lc', "`"$serve`"")
        Write-Host "启动中：$Model（首次会从 ModelScope 下载模型）..." -ForegroundColor Cyan
        $sw = [Diagnostics.Stopwatch]::StartNew()
        while ($sw.Elapsed.TotalSeconds -lt $TimeoutSec) {
            Start-Sleep 5
            if (Test-Health) { Write-Host "就绪（$([int]$sw.Elapsed.TotalSeconds)s）：$Base/v1  模型名：$Name" -ForegroundColor Green; return }
            $alive = Invoke-Wsl "pgrep -f '[v]llm serve' >/dev/null && echo y || echo n"
            if ($alive -notcontains 'y') {
                Write-Host "启动失败，日志尾部：" -ForegroundColor Red
                Invoke-Wsl "grep -E 'Error|error|OOM|out of memory' ~/vllm-serve.log | tail -15"
                exit 1
            }
        }
        Write-Host "超时，用 .\vllm.ps1 logs 查看" -ForegroundColor Red; exit 1
    }
    'stop' {
        Invoke-Wsl "pkill -f '[v]llm serve'; sleep 3; pkill -9 -f '[V]LLM::' 2>/dev/null; pgrep -f '[v]llm serve' >/dev/null && echo still-running || echo stopped"
    }
    'status' {
        if (Test-Health) {
            Write-Host "运行中：$Base" -ForegroundColor Green
            curl.exe -s --noproxy '*' "$Base/v1/models"; Write-Host ""
        } else { Write-Host "未运行" -ForegroundColor Yellow }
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
