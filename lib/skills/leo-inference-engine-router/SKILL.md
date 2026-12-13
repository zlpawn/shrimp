---
name: leo-inference-engine-router
description: Use when the user wants to choose, install, update, start, stop, switch models, or troubleshoot a local LLM inference engine (Ollama, vLLM, or SGLang) across Windows, macOS, and Linux; asks whether their hardware can run a model locally; needs persistent user-specified storage under ~/.shrimp/skills/leo-inference-engine-router/config.json; or hits WSL2, Hyper-V firewall, proxy, or VRAM OOM issues.
---

# Leo Inference Engine Router

Unified local LLM inference engine router and lifecycle manager across **Ollama**, **vLLM**, and **SGLang** on **Windows**, **macOS**, and **Linux**.

## Core Contract

1. **User-specified storage first (`init`)**: Never hardcode drive letters, directories, or proxy ports inside the skill. On first use, check whether `~/.shrimp/skills/leo-inference-engine-router/config.json` exists via `doctor --json` or `init --json`. If uninitialized, present the detected OS, drives/free space, GPU, and proxy to the user, let them specify `<workspace-dir>` (and optional `--ollama-models` or `--mirror global|cn`), and persist it with:
   `node <skill-dir>/scripts/router.mjs init --workspace "<user-dir>" --json`
   On macOS/Linux, `<workspace-dir>` stores `ollama-models/`, `venvs/<engine>/`, `cache/{huggingface,modelscope}/`, and `logs/<engine>.log`. On Windows, it stores `ollama/`, `ollama-models/`, and `wsl/<distro>/ext4.vhdx`.
2. **Route before installing (`route` / `doctor`)**: Evaluate hardware + intent first (details in [references/engine-matrix.md](references/engine-matrix.md)):
   - **Desktop chat / 6 GB VRAM running 7B–9B / CPU offload / quick Mac setup** → **`ollama`** (native Windows/macOS/Linux, GGUF, `:11434/v1`).
   - **Standard high-throughput OpenAI serving / quantization benchmarks** → **`vllm`** (Windows WSL2 / Linux native / macOS `vllm-metal`, `:8000/v1`).
   - **Multi-turn Agent prefix reuse (RadixAttention) / structured JSON** → **`sglang`** (Windows WSL2 / Linux native / macOS MLX, `:30000/v1`).
   - **VRAM >= 24 GB / cloud-scale models (e.g. `35B-A3B`) on <= 8 GB laptop** → Refuse wasteful local download and point to `leo-gpu-cloud-router` instead.
3. **Honest MoE & VRAM gating**: `deploy` / `switch` checks total weights vs available GPU/RAM before stopping an existing server or downloading gigabytes of weights (`35B-A3B` requires memory for all 35B weights, not 3B active!). On `<= 12 GB` GPUs, `deploy` stops any other running local GPU engine automatically so they don't fight over VRAM.
4. **Keep Windows + WSL2 models on Linux ext4**: Store WSL2 virtual disks (`ext4.vhdx`) inside `<workspace-dir>\wsl\`, and keep vLLM/SGLang model caches inside Linux `~/.cache/` (not `/mnt/<drive>`) so weights stay on the user's chosen drive without slow 9p I/O.
5. **Never bypass elevation**: On Windows WSL2, Hyper-V firewall rules (`8000`, `30000`) require user-run Administrator PowerShell ([scripts/adapters/win-wsl/fix-access.ps1](scripts/adapters/win-wsl/fix-access.ps1)). Report the command cleanly and wait for the user.

## Unified CLI Commands

```bash
CLI="node <skill-dir>/scripts/router.mjs"

# 1. First-time user storage initialization (asks user for --workspace if omitted; use --mirror global outside China)
$CLI init --json
$CLI init --workspace "<user-chosen-dir>" --json

# 2. Inspect hardware, config, routing recommendation, and all 3 engines
$CLI doctor --json
$CLI route --intent "multi-turn agent with prefix cache" --json

# 3. Install or update an engine
$CLI install --engine ollama --json
$CLI update --engine vllm --json
$CLI install --engine sglang --json

# 4. Deploy / switch models (VRAM preflight + stop conflicting GPU engine + start + smoke test)
$CLI deploy --engine ollama --model qwen2.5:3b --verify --json
$CLI deploy --engine vllm --model Qwen/Qwen2.5-3B-Instruct-AWQ --max-len 2048 --gpu-util 0.9 --extra "--quantization awq --enforce-eager" --verify --json
$CLI deploy --engine sglang --model Qwen/Qwen2.5-1.5B-Instruct --max-len 4096 --gpu-util 0.85 --verify --json

# 5. Daily lifecycle (all OpenAI-compatible)
$CLI status --json
$CLI models --engine vllm --json
$CLI test --engine ollama --prompt "Hello" --json
$CLI logs --engine sglang --lines 40
$CLI stop --engine vllm
$CLI autostart on --engine vllm   # Windows WSL2 Task Scheduler logon autostart (off by default)
```

## OS Compatibility Summary

| Engine | Windows | macOS (Apple Silicon) | Linux |
|---|---|---|---|
| **Ollama** | Native (`OllamaSetup.exe` / `winget`) | Native (`brew` / `.dmg`) | Native (`install.sh`) |
| **vLLM** | WSL2 + NVIDIA GPU | `vllm-metal` (`brew`, MLX backend) | Native NVIDIA / ROCm |
| **SGLang** | WSL2 + NVIDIA GPU | Source + full Xcode (`SGLANG_USE_MLX=1`) | Native NVIDIA |

## References

- Engine selection, macOS/Windows/Linux differences, and VRAM tiers: [references/engine-matrix.md](references/engine-matrix.md)
- Windows + WSL2 setup & verified pitfalls (mirrored loopback, `hf-mirror`, Task Scheduler): [references/windows-wsl2-pitfalls.md](references/windows-wsl2-pitfalls.md)
- Adding new engines (`llama.cpp`, `mlx-lm`, `docker`, `remote`) or OS adapters: [references/extension-guide.md](references/extension-guide.md)
