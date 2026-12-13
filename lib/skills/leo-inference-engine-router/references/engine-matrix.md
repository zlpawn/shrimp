# Engine Selection & Cross-OS Matrix

## 1. Choosing Between Ollama, vLLM, and SGLang

| Criterion | Ollama | vLLM | SGLang |
|---|---|---|---|
| **Best for** | Desktop chat, quick setup, low-VRAM CPU+GPU offload, GGUF models | High-throughput OpenAI API serving, AWQ/GPTQ/FP8 serving, standard benchmarks | Multi-turn agents, shared system prompts (RadixAttention prefix cache), structured JSON |
| **Memory model** | Flexible: fits GPU first, offloads overflow layers to system RAM | Strict GPU VRAM pre-allocation (`--gpu-memory-utilization`) for weights + PagedAttention KV cache | Strict GPU VRAM pre-allocation (`--mem-fraction-static`) for weights + RadixTree KV cache |
| **6 GB VRAM ceiling** | 4B Q4 fast on GPU; **7B–9B Q4** with partial RAM offload | **1.5B FP16** or **3B AWQ/GPTQ** | **1.5B FP16** or **3B AWQ/GPTQ** |
| **Default port** | `11434` (`http://localhost:11434/v1`) | `8000` (`http://localhost:8000/v1`) | `30000` (`http://localhost:30000/v1`) |
| **Model format** | GGUF / Ollama library tags (`qwen2.5:3b`, `qwen3.5:4b`, `gemma4:e4b`) | HuggingFace / ModelScope Safetensors | HuggingFace / ModelScope Safetensors |

## 2. Operating System Support Details

### Windows 10/11
- **Ollama**: Native Windows app (`OllamaSetup.exe` / `winget install Ollama.Ollama`). Configure `OLLAMA_MODELS` user environment variable to store models inside the user's chosen `<workspace-dir>\ollama-models` instead of `C:\Users\<user>\.ollama`.
- **vLLM & SGLang**: Neither supports bare-metal Windows officially. Both run inside **WSL2 Ubuntu** using separate `uv` virtual environments (`~/vllm-env` and `~/sglang-env`), sharing ModelScope/HF caches inside the WSL2 `ext4.vhdx` located under `<workspace-dir>\wsl\`. Persistent start/stop without a terminal window is handled by Windows Task Scheduler (`LeoInference-vllm`, `LeoInference-sglang`).

### macOS (Apple Silicon M1–M4)
- **Ollama**: Native (`brew install ollama` or `.dmg`), uses Metal + Unified Memory automatically.
- **vLLM**: Supported on Apple Silicon (macOS 15+) via `vllm-metal` (`brew tap vllm-project/vllm-metal && brew install vllm-project/vllm-metal/vllm-metal`), powered by MLX + vLLM V1 scheduler. Intel Macs are unsupported.
- **SGLang**: Supported on Apple Silicon (macOS 14+) via MLX/MPS (`SGLANG_USE_MLX=1`), requiring full **Xcode** (Command Line Tools alone cannot compile Metal shaders) and source build. Intel Macs are unsupported.

### Linux (Native)
- **Ollama**: `curl -fsSL https://ollama.com/install.sh | sh`
- **vLLM / SGLang**: Native `uv venv` + `uv pip install vllm` / `uv pip install --prerelease=allow "sglang[all]"` with `build-essential` and `python3.12-dev`. No WSL2 or Hyper-V firewall rules needed.

## 3. MoE Models Trap (e.g. `Qwen4-35B-A3B`)

An MoE label like `35B-A3B` means only **3B parameters are active per token** (fast compute), **NOT** 3B memory footprint. All 35B parameters (plus any n-gram / engram tables) still occupy VRAM/RAM:
- 4-bit quantized: ~20–22 GB weights (+ host RAM for lookup tables) → needs a 24 GB GPU + 32 GB RAM.
- On 6–8 GB VRAM laptops with 16 GB RAM, neither vLLM, SGLang, nor Ollama can run 35B+ MoE models cleanly; route those workloads to `leo-gpu-cloud-router`.

## 4. Tested Baseline on RTX 3060 Laptop (6 GB VRAM / 15.7 GB RAM / Windows 11)

| Engine | Model Tested | VRAM Used | Throughput | Notes |
|---|---|---|---|---|
| **Ollama 0.33.3** (Windows native) | `modelscope.cn/Qwen/Qwen2.5-3B-Instruct-GGUF:Q4_K_M` | `2189 MiB / 6144 MiB` | `44–80 tok/s` | Fastest startup & lowest VRAM; great for 3B–9B GGUF |
| **vLLM 0.35.0** (WSL2) | `Qwen/Qwen2.5-3B-Instruct-AWQ` (`max-len 2048`) | `3697 MiB / 6144 MiB` | `20.6–21.7 tok/s` | Standard OpenAI serving; `1.5B FP16` reaches `22–33 tok/s` |
| **SGLang 1.0.0** (WSL2) | `Qwen/Qwen2.5-1.5B-Instruct` (`max-len 4096`) | `4617 MiB / 6144 MiB` | `34.8 tok/s` (warm) | Uses Triton attention + PyTorch sampling flags in WSL2 |
