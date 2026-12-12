# Extension Guide — Multi-OS & Runtime Adapters

`leo-vllm-runtime` isolates OS-specific installation, process management, and firewall/networking details behind a small adapter interface in `scripts/leo_vllm_runtime.mjs`. HTTP health, `/v1/models`, and `/v1/chat/completions` tests are shared across every adapter.

## Adapter Contract

Every adapter registered in `ADAPTERS` exposes:

```js
{
  id: "linux-native",           // stable kebab-case identifier (--adapter <id>)
  platforms: ["linux"],         // Node.js process.platform values auto-selected
  capabilities: {
    lifecycle: true,            // start / stop / logs
    gpuProbe: true,             // nvidia-smi / rocm-smi / metal probe
    localModelCache: true,      // list locally cached weights
  },
  async doctor(ctx) {},         // returns { ready, platform, gpu, checks, notes }
  async gpuStatus(ctx) {},      // returns { available, gpus: [{ name, usedMiB, totalMiB, utilPct }] }
  async start(ctx, opts) {},    // starts vllm serve and waits for /health
  async stop(ctx, opts) {},     // stops the runtime cleanly
  async logs(ctx, opts) {},     // returns recent log lines
  async listCachedModels(ctx) {}// returns cached model IDs/paths without downloading
}
```

## Stable JSON Result Envelope

All CLI commands with `--json` return:

```json
{
  "status": "success",
  "command": "status",
  "adapter": "win-wsl",
  "baseUrl": "http://localhost:8000",
  "data": {}
}
```

Error or unimplemented-adapter responses use `"status": "error"` or `"status": "unsupported"` with `"error"` and `"nextSteps"` so callers fail closed instead of guessing.

## Planned Extension Targets

### 1. Native Linux (`linux-native`)
- Built-in skeleton is already wired for `process.platform === "linux"`.
- Uses `uv` (`~/vllm-env`), `build-essential` + `python3-dev` (for Triton JIT), `VLLM_USE_MODELSCOPE=True` when configured, and `nohup vllm serve ... > ~/vllm-serve.log 2>&1 &`.
- No WSL, `.wslconfig`, or Hyper-V firewall rules needed.

### 2. Docker / Container Runtime (`docker`)
- Good fit when the host already runs Docker Desktop (Windows/macOS) or NVIDIA Container Toolkit (Linux).
- Map `start` to `docker run -d --rm --gpus all -p <port>:8000 -v <cache>:/root/.cache vllm/vllm-openai:latest ...` and `stop` to `docker stop <container>`.
- Add `"docker"` to `ADAPTERS` and probe `docker info` + `nvidia-container-runtime` inside `doctor`.

### 3. macOS (`macos`)
- Standard CUDA vLLM does not run natively on Apple Silicon.
- Recommended adapter strategy:
  - Detect `process.platform === "darwin"` and `process.arch === "arm64"`.
  - Route to `vllm-metal` / `mlx-lm.server` (which also exposes an OpenAI-compatible `/v1/chat/completions` endpoint on `:8000`), OR forward `--url` / SSH tunnel to a remote Linux GPU box (`remote` adapter).

### 4. Remote SSH / Cloud GPU (`remote`)
- Useful for AutoDL / cloud 4090 instances when local VRAM is insufficient.
- Manage an SSH local port forward (`ssh -N -L 8000:127.0.0.1:8000 <host>`) in `start`/`stop`, while reusing all shared HTTP `status`/`models`/`test` commands unchanged.

## Checklist Before Enabling a New Adapter

1. Probe dependencies read-only in `doctor` (never mutate system state during `doctor`).
2. Keep `start` idempotent when `/health` is already `200` for the same port.
3. Never bind `0.0.0.0` with external exposure unless explicitly requested; default loopback or WSL-local bridge.
4. Add unit tests with mocked `runCommand` / `httpRequest` in `tests/leo-vllm-runtime.test.mjs`.
