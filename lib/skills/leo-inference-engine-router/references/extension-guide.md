# Extension Guide — Engines & OS Adapters

`leo-inference-engine-router` separates **user state (`~/.shrimp/skills/leo-inference-engine-router/config.json`)**, **sizing/routing (`scripts/lib/sizing.mjs`)**, **OpenAI HTTP probing (`scripts/lib/http.mjs`)**, and **engine adapters (`scripts/lib/engines/*.mjs`)**.

## Engine Adapter Contract

Every adapter registered in `createEngineRegistry()` implements:

```js
{
  id: "llamacpp",            // stable CLI identifier (--engine <id>)
  defaultPort: 8080,
  defaultModel: "qwen2.5:3b",// default model if --model is omitted
  supportsMultiModel: false, // true if engine switches models without stopping process
  usesRawModelName: false,   // true if API model ID stays raw (e.g. Ollama tags) instead of alias
  healthPath: "/health",     // endpoint returning 2xx when ready
  supports: ["win32", "darwin", "linux"],

  async doctor(ctx) {},                   // read-only: { engine, os, mode, installed, version, ready, checks }
  async gpuStatus(ctx) {},                // { available, gpus: [{ name, usedMiB, totalMiB, utilPct }] }
  async installOrUpdate(ctx, { mode }) {},// mode: "install" | "update"
  async start(ctx, opts) {},              // idempotent start + wait until healthPath is 2xx
  async stop(ctx, opts) {},               // clean shutdown + GPU VRAM release
  async logs(ctx, opts) {},               // recent server log lines
  async listCachedModels(ctx) {},         // local cached weights/tags without downloading
  async probe(baseUrl) {},                // { healthy, models }
  async smokeTest(baseUrl, opts) {},      // { ok, model, content, completionTokens, elapsedSec, tokensPerSec }
}
```

## Good Next Extensions

1. **`llama.cpp` (`llama-server`)**: Native Windows/macOS/Linux GGUF serving with fine-grained `-ngl` GPU layer offloading and OpenAI `/v1/chat/completions`.
2. **`mlx-lm` (`mlx_lm.server`)**: Lightweight Apple Silicon local server when `vllm-metal` or full Xcode for SGLang isn't desired.
3. **Docker adapter**: `vllm/vllm-openai` or `lmsysorg/sglang` containers when Docker + NVIDIA Container Toolkit are preferred over WSL2 venvs.
4. **Remote SSH tunnel**: Forward `:8000` / `:30000` from a remote Linux GPU workstation when local hardware is CPU-only.

## Rules for New Adapters

- Never hardcode paths inside the skill; store user-chosen directories in `config.json` via `init`.
- Always probe read-only in `doctor` (never mutate system state during `doctor`).
- Use `node:http` / `node:https` directly for localhost endpoints so proxy environment variables never intercept local checks.
- On low-VRAM machines (`<= 12 GB`), `deploy` stops conflicting local GPU engines before starting another unless `--keep-others` is passed.
