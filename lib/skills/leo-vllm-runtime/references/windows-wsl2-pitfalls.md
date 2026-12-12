# Windows + WSL2 Setup & Verified Pitfalls

Reference tested on: **Windows 11 Home / Intel i5-12500H / 16 GB RAM / NVIDIA RTX 3060 Laptop 6 GB VRAM**.

## Directory Layout (Single User-Chosen Workspace)

Never hardcode a drive letter or directory path. Pick `<workspace-dir>` dynamically from `doctor --json` (`checks.drives`) and user preference (e.g. a drive with >= 40 GB free, or `%USERPROFILE%\vllm-lab` on single-drive machines):

```
<workspace-dir>\
├─ wsl\<distro>\ext4.vhdx        # Ubuntu virtual disk (vLLM venv + model cache inside)
├─ downloads\                    # Official .wsl image (can be deleted after import)
└─ scripts\                      # Optional standalone copies of vllm.ps1 / fix-access.ps1
```

Keep model caches inside the Linux filesystem (`~/.cache/modelscope` or `~/.cache/huggingface`), **not** `/mnt/<drive>`, because 9p cross-filesystem I/O slows model loading dramatically. Putting `ext4.vhdx` inside `<workspace-dir>\wsl\` keeps storage on the user's chosen drive without sacrificing ext4 I/O speed.

## First-Time Installation Sequence

1. **Detect local proxy** dynamically (from `doctor --json` `checks.proxy`, or registry):
   ```powershell
   Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' | Select ProxyEnable,ProxyServer
   ```
2. **Download & offline-import Ubuntu to `<workspace-dir>\wsl\<distro>`** (avoids `wsl --install` WinHTTP `0x80072f78` error; omit `-x <proxy>` if `ProxyEnable` is 0):
   ```powershell
   $j = curl.exe -s -x http://<proxy-host>:<port> https://raw.githubusercontent.com/microsoft/WSL/master/distributions/DistributionInfo.json | ConvertFrom-Json
   $d = $j.ModernDistributions.Ubuntu | Where-Object Name -eq 'Ubuntu-24.04'
   curl.exe -L -x http://<proxy-host>:<port> -o <workspace-dir>\downloads\ubuntu.wsl $d.Amd64Url.Url
   (Get-FileHash <workspace-dir>\downloads\ubuntu.wsl).Hash   # Verify against $d.Amd64Url.Sha256
   wsl --install --from-file <workspace-dir>\downloads\ubuntu.wsl --name <distro> --location <workspace-dir>\wsl\<distro> --no-launch
   ```
3. **Configure `%USERPROFILE%\.wslconfig`** (preserve any existing keys; size `memory` to ~65–75% of host RAM):
   ```ini
   [wsl2]
   memory=12GB
   swap=16GB
   networkingMode=mirrored

   [experimental]
   hostAddressLoopback=true
   ```
   Run `wsl --shutdown` for changes to take effect.
4. **Provision Ubuntu via `scripts/adapters/win-wsl/setup-ubuntu.sh`** (as root):
   - Creates non-root user with passwordless sudo and sets `[user] default=<user>`, `[interop] appendWindowsPath=false` in `/etc/wsl.conf`.
   - Installs `build-essential`, `python3.12-dev`, `python3.12-venv`, `curl` via Tsinghua Ubuntu mirror.
   - Writes `~/.vllm-lab.env` (proxy, `UV_INDEX_URL`, `VLLM_USE_MODELSCOPE=True`).
   - Installs `uv`, creates `~/vllm-env`, installs `vllm` and `modelscope`.
   - Do **not** install NVIDIA Linux drivers or CUDA toolkit inside WSL; WSL shares the Windows NVIDIA driver, and `uv` installs PyTorch with bundled CUDA runtime.
5. **Open Hyper-V firewall port 8000** (user must run in **Administrator PowerShell**):
   Run `scripts/adapters/win-wsl/fix-access.ps1`.

## Verified Pitfalls Table

| Symptom | Root Cause | Fix |
|---|---|---|
| `wsl --install` fails with `0x80072f78` | WinHTTP ignores user proxy settings | Download `.wsl` via `curl.exe -x <proxy>`, verify SHA256, `wsl --install --from-file ... --no-launch` |
| `curl` inside WSL to `127.0.0.1:<proxy>` returns `000` | NAT mode isolates WSL `127.0.0.1` from host | Set `networkingMode=mirrored` in `.wslconfig` and `wsl --shutdown` |
| `RuntimeError: Failed to find C compiler` | Triton JIT compiles kernels via `gcc` | `apt install build-essential python3.12-dev` |
| Windows `localhost:8000` refused while WSL `127.0.1.1:8000` works | Hyper-V firewall defaults `DefaultInboundAction=Block` | User runs `fix-access.ps1` as Administrator (`New-NetFirewallHyperVRule` for TCP 8000) |
| Piped `bash -s` from PS 5.1 fails on line 1 (`\ufeffset: command not found`) | PS 5.1 sends UTF-8 BOM on stdin | `$OutputEncoding = [Text.UTF8Encoding]::new($false)` |
| `/mnt/c` & `/mnt/<drive>` missing (`UtilConnectVsock ... 50002 failed 110`) | WSL cold-started from restricted agent token fails 9p socket | Run `wsl --shutdown` and launch Ubuntu once from user's own terminal / Start menu; set `appendWindowsPath=false` to eliminate `Failed to translate` noise |
| `pkill -f 'vllm serve'` kills caller shell | `pgrep`/`pkill -f` matches its own cmdline | Use bracket trick `'[v]llm serve'` |
| `setsid nohup` server vanishes seconds later | WSL auto-terminates idle distro with no attached `wsl.exe` | Keep `wsl.exe` running via Windows Task Scheduler (`conhost.exe --headless wsl.exe ... ~/.vllm-serve.sh`), detached from terminals and agent process trees |
| After switching models on same port, WSL `127.0.1.1:8000` works but Windows `localhost:8000` is unreachable | `mirrored` loopback port forwarding did not refresh on rapid restart | Run `wsl --shutdown` once, then `start` again |
| `CUDA out of memory` on 6 GB GPU | Context / weights exceed 6 GB budget | Lower `--max-model-len` (4096 → 2048), use `--enforce-eager`, switch to 1.5B FP16 or 3B AWQ, close GPU apps |
| `pin_memory` / `FlashInfer disabled` warnings | Normal on WSL2 without `nvcc` | Safe to ignore |

## Tested Baseline (RTX 3060 Laptop 6 GB)

- `Qwen/Qwen2.5-1.5B-Instruct` (`--max-model-len 4096 --gpu-memory-utilization 0.85 --enforce-eager`):
  - vLLM `0.35.0`, PyTorch `2.14.0+cu130`
  - VRAM used: `3725 MiB / 6144 MiB`
  - KV cache: `10,240 tokens` (~2.5x concurrency at 4096 length)
  - Throughput: ~22–33 tok/s single stream; warm startup ~50 s
- `Qwen/Qwen2.5-3B-Instruct-AWQ` (`--max-model-len 2048 --gpu-memory-utilization 0.9 --quantization awq --enforce-eager`):
  - Weights on disk: `2.6G` (ModelScope cache)
  - VRAM used: `3697 MiB / 6144 MiB`
  - Throughput: ~21.7 tok/s single stream; warm startup ~52 s
