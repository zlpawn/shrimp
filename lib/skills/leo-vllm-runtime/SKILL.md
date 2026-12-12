---
name: leo-vllm-runtime
description: Use when the user wants to evaluate hardware for, install, deploy, start, stop, test, or troubleshoot a local vLLM inference runtime across operating systems (currently Windows via WSL2, extensible to native Linux, Docker, macOS, or remote SSH), asks how to serve or connect to local vLLM models, or hits errors such as wsl --install 0x80072f78, Triton "Failed to find C compiler", Hyper-V localhost port blocks, or WSL drive mount failures.
---

# Leo vLLM Runtime

Operate local vLLM inference runtimes behind one stable CLI contract and an OS-adapter boundary. Keep platform-specific setup (Windows WSL2, native Linux, containers, macOS alternatives, remote SSH) inside adapters so workflows stay consistent across machines.

## Core contract

- **Start with `doctor --json`** via the bundled CLI before proposing installation or model sizes:
  `node <skill-dir>/scripts/leo_vllm_runtime.mjs doctor --json`
- **Honest hardware gating**: vLLM pre-allocates `gpu-memory-utilization` (default `0.9`) for weights + KV cache. On 6 GB VRAM, real weight budget is ~3–4 GB (`0.5B–1.5B` FP16 or `3B` AWQ/GPTQ). For MoE models (e.g. `35B-A3B`), active params per token do **not** equal memory footprint—total weights still dictate VRAM/RAM requirements. If the user only wants casual desktop chat for 7B+ models on <= 6 GB VRAM, recommend Ollama / LM Studio (GGUF + CPU offload) instead of forcing vLLM.
- **Adapter boundary**: Dispatch OS operations through `--adapter <id>` (`win-wsl`, `linux-native`, or future `docker` / `macos` / `remote`). Never inline one-off OS hacks into callers when an adapter handles them.
- **Keep user workspaces isolated & never hardcode paths**: Inspect available drives/free space via `doctor --json` and agree on one `<workspace-dir>` with the user (for example on a non-system drive with enough free space, or `%USERPROFILE%\vllm-lab` if only `C:` exists). Keep model weights inside the Linux filesystem (not `/mnt/<drive>`) to avoid 9p I/O bottlenecks. All skill scripts run directly from `<skill-dir>/scripts/`; only copy shortcut scripts to `<workspace-dir>/scripts/` if the user wants standalone copies.
- **Never bypass system elevation**: On Windows, adding Hyper-V firewall rules requires user-run Administrator PowerShell. Report the exact script/command for the user to run.

## Platform / Adapter Matrix

| Adapter | Target OS | Status | Notes |
|---|---|---|---|
| `win-wsl` | Windows 10/11 + NVIDIA GPU (via WSL2) | Tested & Complete | Uses [vllm.ps1](scripts/adapters/win-wsl/vllm.ps1), [setup-ubuntu.sh](scripts/adapters/win-wsl/setup-ubuntu.sh), [fix-access.ps1](scripts/adapters/win-wsl/fix-access.ps1) |
| `linux-native` | Linux + NVIDIA / ROCm | Built-in CLI + Guide | Native `uv` + `vllm serve` without WSL or Hyper-V firewall |
| `docker` | Windows / Linux / macOS | Extension slot | See [references/extension-guide.md](references/extension-guide.md) |
| `macos` / `remote` | Apple Silicon / Remote GPU | Extension slot | Native CUDA vLLM unavailable on macOS; route to `vllm-metal` / `mlx-lm` or remote SSH tunnel |

## Unified CLI Commands

```bash
# 1. Inspect OS, GPU/VRAM, proxy, and adapter readiness
node <skill-dir>/scripts/leo_vllm_runtime.mjs doctor --json

# 2. Check runtime status, served models, and GPU memory
node <skill-dir>/scripts/leo_vllm_runtime.mjs status --json

# 3. List served + locally cached models
node <skill-dir>/scripts/leo_vllm_runtime.mjs models --json

# 4. Run an end-to-end completion smoke test (latency + tok/s)
node <skill-dir>/scripts/leo_vllm_runtime.mjs test --json

# 5. Deploy or switch models (idempotent + VRAM preflight + stop previous + start + optional --verify)
node <skill-dir>/scripts/leo_vllm_runtime.mjs deploy --model Qwen/Qwen2.5-3B-Instruct-AWQ --max-len 2048 --gpu-util 0.9 --verify --json
node <skill-dir>/scripts/leo_vllm_runtime.mjs switch --model Qwen/Qwen2.5-1.5B-Instruct --json

# 6. Low-level lifecycle (start / stop / logs / optional autostart)
node <skill-dir>/scripts/leo_vllm_runtime.mjs start --model Qwen/Qwen2.5-1.5B-Instruct --max-len 4096 --gpu-util 0.85
node <skill-dir>/scripts/leo_vllm_runtime.mjs logs --lines 40
node <skill-dir>/scripts/leo_vllm_runtime.mjs stop
node <skill-dir>/scripts/leo_vllm_runtime.mjs autostart on   # optional: auto-start last served model at Windows logon (off by default)
```

Pass `--adapter <id>` to override auto-detection, and `--port <n>` / `--url <base>` for custom ports or remote endpoints.

## VRAM Sizing Guide

| VRAM | Recommended Models | Baseline Flags |
|---|---|---|
| 6 GB | `Qwen/Qwen2.5-0.5B-Instruct`, `Qwen/Qwen2.5-1.5B-Instruct`, `Qwen/Qwen2.5-3B-Instruct-AWQ` | `--max-model-len 2048~4096 --gpu-memory-utilization 0.85 --enforce-eager` |
| 8–12 GB | 7B AWQ / GPTQ 4-bit | `--max-model-len 4096~8192 --gpu-memory-utilization 0.85` |
| 24 GB+ | 7B–14B FP16 / 32B AWQ | Default flags |

## Workflow

1. **Assess**: Run `doctor --json`. Report GPU, VRAM tier, available disk drives, detected proxy, and whether vLLM fits the user's goal. Confirm `<workspace-dir>` with the user if installing for the first time.
2. **Install (first time)**:
   - **Windows (`win-wsl`)**: Configure `.wslconfig` (`memory`, `swap` sized to host RAM, `networkingMode=mirrored`), import Ubuntu `.wsl` into `<workspace-dir>\wsl\<distro>` via `curl.exe` + detected proxy if `wsl --install` fails (`0x80072f78`), run [setup-ubuntu.sh](scripts/adapters/win-wsl/setup-ubuntu.sh), and have the user run [fix-access.ps1](scripts/adapters/win-wsl/fix-access.ps1) as Administrator to allow the serving port. Detailed steps & all verified pitfalls: [references/windows-wsl2-pitfalls.md](references/windows-wsl2-pitfalls.md).
   - **Linux (`linux-native`)**: Install `uv`, `build-essential` (for Triton JIT), create `~/vllm-env` (`python 3.12`), and `uv pip install vllm modelscope`.
3. **Serve & Verify**: Run `start` with a model sized for available VRAM, then run `test --json` to verify OpenAI-compatible HTTP inference and measure `tok/s`.
4. **Access**: Point OpenAI-compatible clients (Cherry Studio, Open WebUI, Cursor, OpenAI Python/Node SDK) to `http://localhost:8000/v1` with any non-empty API key and the served model ID returned by `models --json`.

## Extending to Other Operating Systems

To add a new OS or runtime backend (`docker`, `macos`, `remote`, `rocm`), implement the adapter contract documented in [references/extension-guide.md](references/extension-guide.md) (`id`, `supports`, `doctor`, `start`, `stop`, `logs`, `listCachedModels`) without changing caller commands.
