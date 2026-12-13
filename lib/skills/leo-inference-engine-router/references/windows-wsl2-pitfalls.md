# Windows + WSL2 Setup & Verified Pitfalls

## 1. User-Specified Storage (`~/.shrimp/skills/leo-inference-engine-router/config.json`)

Never hardcode drive letters or folders in the skill. On first use:
1. Run `node scripts/router.mjs init --json` to inspect host drives (`FreeGB`), system RAM, GPU, proxy, and WSL distros.
2. Ask the user where to store runtimes and weights (`<workspace-dir>`, e.g. on the drive with >= 40 GB free, or `%USERPROFILE%\llm-runtime` on single-drive PCs).
3. Persist via `node scripts/router.mjs init --workspace "<user-dir>" --json`.

Recommended directory layout inside `<workspace-dir>`:
```
<workspace-dir>\
├─ wsl\<distro>\ext4.vhdx     # Ubuntu virtual disk (vllm-env, sglang-env, ModelScope/HF caches)
├─ ollama-models\             # OLLAMA_MODELS target for Windows native Ollama
└─ downloads\                 # Temporary .wsl installer (deletable after import)
```

## 2. Windows + WSL2 First-Time Provisioning

1. **WSL Ubuntu import** (if `wsl --install` fails with `0x80072f78` because WinHTTP ignores user proxy):
   ```powershell
   $j = curl.exe -s -x <proxy-url> https://raw.githubusercontent.com/microsoft/WSL/master/distributions/DistributionInfo.json | ConvertFrom-Json
   $d = $j.ModernDistributions.Ubuntu | Where-Object Name -eq 'Ubuntu-24.04'
   curl.exe -L -x <proxy-url> -o <workspace-dir>\downloads\ubuntu.wsl $d.Amd64Url.Url
   (Get-FileHash <workspace-dir>\downloads\ubuntu.wsl).Hash   # Must match $d.Amd64Url.Sha256
   wsl --install --from-file <workspace-dir>\downloads\ubuntu.wsl --name <distro> --location <workspace-dir>\wsl\<distro> --no-launch
   ```
2. **`%USERPROFILE%\.wslconfig`** (preserve existing keys; allocate ~65–75% of host RAM):
   ```ini
   [wsl2]
   memory=12GB
   swap=16GB
   networkingMode=mirrored

   [experimental]
   hostAddressLoopback=true
   ```
   Run `wsl --shutdown` after editing.
3. **Install vLLM / SGLang inside WSL2**:
   `node scripts/router.mjs install --engine vllm` (or `--engine sglang`) runs `scripts/adapters/install-python-engine.sh --wsl-root`, creating separate venvs with `build-essential`, `python3-dev`, `uv`, and (when `mirror: "cn"`) `VLLM_USE_MODELSCOPE=True`, `SGLANG_USE_MODELSCOPE=true`, and `HF_ENDPOINT=https://hf-mirror.com`. Pass `--mirror global` during `init` outside China.
4. **Hyper-V firewall ports (`8000`, `30000`)** — user must run **Administrator PowerShell**:
   `powershell -ExecutionPolicy Bypass -File <skill-dir>\scripts\adapters\win-wsl\fix-access.ps1 -Ports 8000,30000`
   (Alternatively, pass `--port 8000` when starting SGLang if only port `8000` is opened.)

## 3. Verified Pitfalls Table

| Symptom | Root Cause | Fix |
|---|---|---|
| `wsl --install` fails `0x80072f78` / `winget` hangs on GitHub | WinHTTP / Delivery Optimization ignores user proxy | Download `.wsl` or `OllamaSetup.exe` via `curl.exe -x <proxy>` |
| WSL `curl` to `127.0.0.1:<proxy>` returns `000` | NAT mode isolates WSL `127.0.0.1` | Set `networkingMode=mirrored` and `hostAddressLoopback=true` in `.wslconfig` |
| Python `httpx`/`huggingface_hub` hits proxy SSL EOF on `hf-mirror.com` | `.hf-mirror.com` in `no_proxy` misses bare hostname `hf-mirror.com` | Include both `hf-mirror.com,.hf-mirror.com` in `no_proxy` and export `NO_PROXY="$no_proxy"` |
| `RuntimeError: Failed to find C compiler` | Triton / FlashInfer JIT needs `gcc` | `apt install build-essential python3-dev` |
| Windows `localhost:8000` or `:30000` refused while WSL `127.0.1.1` works | Hyper-V firewall defaults `DefaultInboundAction=Block`, or stale `mirrored` port forwarding | User runs `fix-access.ps1` as Admin; `serve-task.ps1` auto-resets `wsl --shutdown` once if loopback stalls |
| `setsid nohup` inside WSL exits ~60s later | WSL terminates idle distro when no `wsl.exe` client is attached | `serve-task.ps1` runs `conhost.exe --headless wsl.exe ...` inside Task Scheduler (`LeoInference-<engine>`), surviving terminal & agent exits |
| `.ps1` script with Chinese strings fails syntax in PS 5.1 after Git checkout | PS 5.1 reads BOM-less `.ps1` using ANSI codepage (e.g. GBK) | Keep `.ps1` scripts pure ASCII |
| `/mnt/c` missing when WSL cold-started by restricted agent | Agent token 9p vsock failure (`50002 failed 110`) | Launch once from Task Scheduler / user terminal (`wsl --shutdown` first); `appendWindowsPath=false` avoids `Failed to translate` noise |
| `CUDA out of memory` when switching between vLLM / SGLang / Ollama | Previous engine still holds VRAM | `deploy` automatically stops conflicting local GPU engines on `<= 12 GB` GPUs |
| SGLang FlashInfer JIT fails in WSL2 (`cuda_toolkit.h: incompatible` or `cannot find -lcudart`) | No full host CUDA toolkit inside WSL2, and `libcudart.so` lives in wheel `nvidia/cu13/lib/` | `install-python-engine.sh` symlinks `libcudart.so` into `$venv/lib64/`, and `win-wsl` defaults SGLang to `--attention-backend triton --sampling-backend pytorch --disable-decode-cuda-graph --disable-prefill-cuda-graph` |
| `OllamaSetup.exe` exits immediately / `existing instance found, exiting` blocks `ollama list` | InnoSetup spawns a child unpacker (`-Wait` required), and the GUI tray `ollama app.exe` locks `:11434` without always serving | Install with `Start-Process -Wait` + `/CURRENTUSER /DIR=<workspace>\ollama`, clear stale `ollama app` processes, and host `ollama.exe serve` via Task Scheduler (`LeoInference-ollama`) |
| `ollama pull` from `registry.ollama.ai` stalls in China | Overseas registry throttling | Pull GGUF models from ModelScope mirror: `ollama pull modelscope.cn/<org>/<repo>:<quant>` (e.g. `modelscope.cn/Qwen/Qwen2.5-3B-Instruct-GGUF:Q4_K_M`) |
