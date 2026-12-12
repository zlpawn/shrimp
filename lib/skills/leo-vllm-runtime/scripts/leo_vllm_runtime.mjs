#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.dirname(SCRIPT_DIR);
const WIN_WSL_DIR = path.join(SCRIPT_DIR, "adapters", "win-wsl");
const DEFAULT_PORT = 8000;
const DEFAULT_MODEL = "Qwen/Qwen2.5-1.5B-Instruct";

function camelCase(value) {
  return String(value).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

function parseValue(value) {
  if (value === "true") return true;
  if (value === "false") return false;
  return value;
}

const VALUE_FLAGS = new Set([
  "adapter",
  "port",
  "url",
  "model",
  "name",
  "maxLen",
  "gpuUtil",
  "extra",
  "prompt",
  "maxTokens",
  "lines",
  "distro",
  "user",
  "timeoutSec",
]);

export function parseCliArgs(argv = []) {
  const command = !argv[0] || argv[0].startsWith("-") ? "help" : argv[0];
  const options = {};
  const positionals = [];
  for (let i = command === "help" ? 0 : 1; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    const rawKey = token.slice(2, eq >= 0 ? eq : undefined);
    const key = camelCase(rawKey);
    const assign = (val) => {
      if (options[key] === undefined) options[key] = val;
      else if (Array.isArray(options[key])) options[key].push(val);
      else options[key] = [options[key], val];
    };
    if (eq >= 0) {
      assign(parseValue(token.slice(eq + 1)));
    } else if (argv[i + 1] !== undefined && (VALUE_FLAGS.has(key) || !argv[i + 1].startsWith("--"))) {
      assign(parseValue(argv[++i]));
    } else {
      assign(true);
    }
  }
  return { command, options, positionals };
}

export function recommendForVram(vramMiB) {
  const mib = Number(vramMiB);
  if (!Number.isFinite(mib) || mib <= 0) {
    return {
      tier: "unknown",
      suitable: false,
      summary: "未检测到可用 NVIDIA 显存",
      recommendedModels: [],
      recommendedFlags: "",
    };
  }
  if (mib < 4000) {
    return {
      tier: "<4GB",
      suitable: false,
      summary: "显存不足 4GB，不建议运行 vLLM；建议 Ollama/LM Studio (GGUF) 或云端 GPU",
      recommendedModels: [],
      recommendedFlags: "",
    };
  }
  if (mib <= 7500) {
    return {
      tier: "6GB",
      suitable: true,
      summary: "适合学习与轻量体验：0.5B–1.5B FP16 或 3B AWQ/GPTQ；7B+ 桌面对话建议 Ollama",
      recommendedModels: [
        "Qwen/Qwen2.5-0.5B-Instruct",
        "Qwen/Qwen2.5-1.5B-Instruct",
        "Qwen/Qwen2.5-3B-Instruct-AWQ",
      ],
      recommendedFlags: "--max-model-len 4096 --gpu-memory-utilization 0.85 --enforce-eager",
    };
  }
  if (mib <= 15000) {
    return {
      tier: "8-12GB",
      suitable: true,
      summary: "适合 7B AWQ/GPTQ 4-bit 模型与中等上下文服务",
      recommendedModels: [
        "Qwen/Qwen2.5-7B-Instruct-AWQ",
        "Qwen/Qwen2.5-3B-Instruct",
      ],
      recommendedFlags: "--max-model-len 4096 --gpu-memory-utilization 0.85",
    };
  }
  return {
    tier: "24GB+",
    suitable: true,
    summary: "适合 7B–14B FP16 或 32B AWQ 生产级推理服务",
    recommendedModels: [
      "Qwen/Qwen2.5-7B-Instruct",
      "Qwen/Qwen2.5-14B-Instruct-AWQ",
    ],
    recommendedFlags: "--gpu-memory-utilization 0.90",
  };
}

export function checkModelFit(modelId = "", totalVramMiB = 0) {
  const mib = Number(totalVramMiB);
  const name = String(modelId || "");
  const paramMatch = name.match(/(?:^|[-_/])(\d+(?:\.\d+)?)\s*b(?=$|[-_/.])/i);
  if (!paramMatch || !Number.isFinite(mib) || mib <= 0) {
    return { fit: "unknown", totalParamsB: paramMatch ? Number(paramMatch[1]) : null, estimatedMinGiB: null, reason: null };
  }
  const totalParamsB = Number(paramMatch[1]);
  const isMoe = /[-_]a\d+(?:\.\d+)?b(?=$|[-_/.])/i.test(name);
  const is4Bit = /(awq|gptq|int4|bnb-4bit|q4|4bit)/i.test(name);
  const is8Bit = !is4Bit && /(fp8|int8|q8|8bit)/i.test(name);
  const bytesPerParamGiB = is4Bit ? 0.65 : is8Bit ? 1.15 : 2.0;
  const estimatedMinGiB = Number((totalParamsB * bytesPerParamGiB + 1.2).toFixed(1));
  const vramGiB = Number((mib / 1024).toFixed(1));
  const moeNote = isMoe ? "（MoE 架构虽只激活部分参数，但全量权重仍需驻留显存/内存）" : "";

  if (estimatedMinGiB > vramGiB * 0.98) {
    return {
      fit: "unlikely",
      totalParamsB,
      estimatedMinGiB,
      vramGiB,
      reason: `${name} 约需至少 ${estimatedMinGiB} GiB 显存，超出当前 ${vramGiB} GiB${moeNote}`,
    };
  }
  if (estimatedMinGiB > vramGiB * 0.78) {
    return {
      fit: "tight",
      totalParamsB,
      estimatedMinGiB,
      vramGiB,
      reason: `${name} 约需 ${estimatedMinGiB} GiB，接近 ${vramGiB} GiB 上限，建议调小 --max-len 并加 --enforce-eager${moeNote}`,
    };
  }
  return { fit: "good", totalParamsB, estimatedMinGiB, vramGiB, reason: null };
}

export function parseNvidiaSmiCsv(output = "") {
  const lines = String(output)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const gpus = [];
  for (const line of lines) {
    const parts = line.split(",").map((p) => p.trim());
    if (parts.length < 3) continue;
    const totalMiB = Number.parseFloat(parts[2]);
    const usedMiB = Number.parseFloat(parts[1]);
    const utilPct = parts[3] !== undefined ? Number.parseFloat(parts[3]) : null;
    if (!Number.isFinite(totalMiB)) continue;
    gpus.push({
      name: parts[0],
      usedMiB: Number.isFinite(usedMiB) ? usedMiB : null,
      totalMiB,
      utilPct: Number.isFinite(utilPct) ? utilPct : null,
    });
  }
  return gpus;
}

function defaultRunSync(command, args = [], opts = {}) {
  const res = spawnSync(command, args, {
    encoding: "utf8",
    windowsHide: true,
    timeout: opts.timeoutMs ?? 15000,
    cwd: opts.cwd,
    input: opts.input,
    env: { ...process.env, WSL_UTF8: "1", ...opts.env },
  });
  return {
    status: res.status ?? 1,
    stdout: String(res.stdout || ""),
    stderr: String(res.stderr || ""),
    error: res.error ? res.error.message : null,
  };
}

// Direct node:http / node:https request so HTTP_PROXY/HTTPS_PROXY never hijack localhost calls.
export function httpRequest(targetUrl, { method = "GET", headers = {}, body = null, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const transport = parsed.protocol === "https:" ? https : http;
    const req = transport.request(
      parsed,
      { method, headers, timeout: timeoutMs },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error(`Request timeout after ${timeoutMs}ms: ${targetUrl}`));
    });
    req.on("error", reject);
    if (body !== null && body !== undefined) {
      req.write(typeof body === "string" ? body : JSON.stringify(body));
    }
    req.end();
  });
}

function filterWslNoise(text = "") {
  return String(text)
    .split(/\r?\n/)
    .filter((line) => !line.includes("Failed to translate"))
    .join("\n")
    .trim();
}

function defaultWslUser(ctxUser) {
  if (ctxUser) return String(ctxUser);
  try {
    const u = process.env.USERNAME || process.env.USER || os.userInfo().username;
    if (u) return String(u).toLowerCase();
  } catch {}
  return "vllm";
}

export function pickWslDistro(listOutput = "") {
  const names = String(listOutput)
    .replace(/\u0000/g, "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !/^docker-desktop/i.test(s));
  return names.find((n) => /^ubuntu/i.test(n)) || names[0] || null;
}

function defaultModelAlias(modelId = DEFAULT_MODEL) {
  const tail = String(modelId).split("/").pop() || modelId;
  return tail.toLowerCase();
}

function parseCachedDirs(output = "") {
  const seen = new Set();
  const list = [];
  for (const raw of String(output).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const [source, model, size] = line.split("\t");
    const key = `${source}:${model}`;
    if (seen.has(key)) continue;
    seen.add(key);
    list.push({ source, model, size: size || null });
  }
  return list;
}

const CACHE_LIST_CMD = [
  "for d in ~/.cache/modelscope/models/*--*; do [ -d \"$d\" ] && printf 'modelscope\\t%s\\t%s\\n' \"$(basename \"$d\" | sed 's/--/\\//')\" \"$(du -shL \"$d\" 2>/dev/null | cut -f1)\"; done",
  "for d in ~/.cache/modelscope/hub/models/*/*; do [ -e \"$d\" ] && printf 'modelscope\\t%s\\t%s\\n' \"$(basename \"$(dirname \"$d\")\")/$(basename \"$d\")\" \"$(du -shL \"$d\" 2>/dev/null | cut -f1)\"; done",
  "for d in ~/.cache/huggingface/hub/models--*; do [ -d \"$d\" ] && printf 'huggingface\\t%s\\t%s\\n' \"$(basename \"$d\" | sed 's/^models--//; s/--/\\//')\" \"$(du -shL \"$d\" 2>/dev/null | cut -f1)\"; done",
  "true",
].join("; ");

export function createAdapters({
  runSync = defaultRunSync,
  homeDir = os.homedir(),
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const safeWslCwd = platform === "win32" ? `${process.env.SystemDrive || "C:"}\\` : "/";

  function runWslBash(distro, user, bashScript, timeoutMs = 15000) {
    return runSync(
      "wsl.exe",
      ["-d", distro, "-u", user, "--cd", "/", "--", "bash", "-s"],
      { cwd: safeWslCwd, timeoutMs, input: `${bashScript}\n` },
    );
  }

  function resolveWslTarget(ctx = {}) {
    let distro = ctx.distro || process.env.VLLM_WSL_DISTRO || null;
    if (!distro) {
      const listRes = runSync("wsl.exe", ["-l", "-q"], { cwd: safeWslCwd });
      distro = pickWslDistro(listRes.stdout);
    }
    let user = ctx.user || process.env.VLLM_WSL_USER || null;
    if (!user && distro) {
      const who = runSync("wsl.exe", ["-d", distro, "--", "whoami"], { cwd: safeWslCwd });
      const clean = filterWslNoise(who.stdout).split(/\r?\n/)[0]?.trim();
      if (clean && !clean.includes(" ")) user = clean;
    }
    return { distro, user: user || defaultWslUser() };
  }

  function buildVllmPs1Args(action, target, opts = {}, { includeModel = true } = {}) {
    const script = path.join(WIN_WSL_DIR, "vllm.ps1");
    const args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, action];
    if (includeModel) {
      const model = opts.model || DEFAULT_MODEL;
      args.push(
        "-Model", model,
        "-Name", opts.name || defaultModelAlias(model),
        "-MaxLen", String(opts.maxLen || 4096),
        "-GpuUtil", String(opts.gpuUtil || 0.85),
      );
      if (opts.extra) args.push("-Extra", String(opts.extra));
    }
    args.push("-Port", String(opts.port || DEFAULT_PORT));
    if (target.distro) args.push("-Distro", target.distro);
    if (target.user) args.push("-User", target.user);
    if (opts.autostart && action === "start") args.push("-Autostart");
    return args;
  }

  return {
    "win-wsl": {
      id: "win-wsl",
      label: "Windows via WSL2 (Linux distro)",
      platforms: ["win32"],
      capabilities: { lifecycle: true, gpuProbe: true, localModelCache: true },

      async doctor(ctx) {
        const { distro, user } = resolveWslTarget(ctx);
        const port = Number(ctx.port || DEFAULT_PORT);
        const smi = runSync("nvidia-smi", [
          "--query-gpu=name,memory.used,memory.total,utilization.gpu",
          "--format=csv,noheader,nounits",
        ]);
        const gpus = parseNvidiaSmiCsv(smi.stdout);
        const primaryVram = gpus[0]?.totalMiB ?? 0;

        const wslList = runSync("wsl.exe", ["-l", "-v"], { cwd: safeWslCwd });
        const distroInstalled = Boolean(distro && wslList.stdout.includes(distro));

        const wslConfigPath = path.join(homeDir, ".wslconfig");
        const wslConfigExists = fs.existsSync(wslConfigPath);

        const winEnvRes = runSync("powershell.exe", [
          "-NoProfile",
          "-Command",
          "$p=(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings' -ErrorAction SilentlyContinue)|Select ProxyEnable,ProxyServer; $d=@(Get-PSDrive -PSProvider FileSystem|Where-Object{$_.Free -gt 0}|Select Name,@{n='FreeGB';e={[math]::Round($_.Free/1GB,1)}}); [pscustomobject]@{proxy=$p;drives=$d;ramGB=[math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory/1GB,1)}|ConvertTo-Json -Depth 4 -Compress",
        ]);
        let winEnv = {};
        try {
          winEnv = JSON.parse(winEnvRes.stdout.trim() || "{}");
        } catch {}
        const proxy = winEnv.proxy || null;

        const fwRes = runSync("powershell.exe", [
          "-NoProfile",
          "-Command",
          `if (Get-NetFirewallHyperVRule -Name 'vllm-${port}' -ErrorAction SilentlyContinue) { 'present' } else { 'missing' }`,
        ]);

        let wslVllm = null;
        let hasGcc = false;
        if (distroInstalled) {
          const probe = runWslBash(
            distro,
            user,
            "command -v gcc >/dev/null && echo gcc:yes || echo gcc:no; [ -x ~/vllm-env/bin/python ] && ~/vllm-env/bin/python -c 'import vllm; print(\"vllm:\" + vllm.__version__)' 2>/dev/null || echo vllm:missing",
          );
          const text = filterWslNoise(probe.stdout);
          hasGcc = text.includes("gcc:yes");
          const m = text.match(/vllm:([^\r\n]+)/);
          wslVllm = m && m[1] !== "missing" ? m[1].trim() : null;
        }

        const fwStatus = fwRes.stdout.trim() || "unknown";
        const ready = Boolean(gpus.length && distroInstalled && wslVllm && hasGcc && fwStatus === "present");

        return {
          adapter: "win-wsl",
          os: `${platform}/${arch}`,
          ready,
          gpus,
          sizing: recommendForVram(primaryVram),
          checks: {
            distro,
            user,
            distroInstalled,
            wslConfigExists,
            wslConfigPath,
            systemRamGB: winEnv.ramGB || null,
            drives: winEnv.drives || [],
            proxy: proxy ? { enabled: Boolean(proxy.ProxyEnable), server: proxy.ProxyServer || null } : null,
            [`hyperVFirewall${port}`]: fwStatus,
            gccInWsl: hasGcc,
            vllmVersion: wslVllm,
          },
          scripts: {
            vllmPs1: path.join(WIN_WSL_DIR, "vllm.ps1"),
            setupUbuntuSh: path.join(WIN_WSL_DIR, "setup-ubuntu.sh"),
            fixAccessPs1: path.join(WIN_WSL_DIR, "fix-access.ps1"),
          },
        };
      },

      async gpuStatus() {
        const smi = runSync("nvidia-smi", [
          "--query-gpu=name,memory.used,memory.total,utilization.gpu",
          "--format=csv,noheader,nounits",
        ]);
        const gpus = parseNvidiaSmiCsv(smi.stdout);
        return { available: gpus.length > 0, gpus };
      },

      async start(ctx, opts) {
        const target = resolveWslTarget(ctx);
        const args = buildVllmPs1Args("start", target, opts, { includeModel: true });
        const res = runSync("powershell.exe", args, { timeoutMs: (opts.timeoutSec || 600) * 1000 });
        return { ok: res.status === 0, output: filterWslNoise(res.stdout + "\n" + res.stderr) };
      },

      async autostart(ctx, opts) {
        const target = resolveWslTarget(ctx);
        const enable = opts.on || opts.enable || opts.positional === "on";
        const action = enable ? "autostart-on" : "autostart-off";
        const args = buildVllmPs1Args(action, target, opts, { includeModel: true });
        const res = runSync("powershell.exe", args);
        return { ok: res.status === 0, enabled: Boolean(enable), output: filterWslNoise(res.stdout + "\n" + res.stderr) };
      },

      async stop(ctx, opts) {
        const target = resolveWslTarget(ctx);
        const args = buildVllmPs1Args("stop", target, opts, { includeModel: false });
        const res = runSync("powershell.exe", args);
        return { ok: res.status === 0, output: filterWslNoise(res.stdout + "\n" + res.stderr) };
      },

      async logs(ctx, opts) {
        const lines = Number(opts.lines) || 40;
        const { distro, user } = resolveWslTarget(ctx);
        if (!distro) return { ok: false, output: "No WSL distribution found." };
        const res = runWslBash(distro, user, `grep -v -E 'it/s|s/it|B/s' ~/vllm-serve.log 2>/dev/null | tail -n ${lines}`);
        return { ok: res.status === 0, output: filterWslNoise(res.stdout) };
      },

      async listCachedModels(ctx) {
        const { distro, user } = resolveWslTarget(ctx);
        if (!distro) return [];
        const res = runWslBash(distro, user, CACHE_LIST_CMD, 20000);
        return parseCachedDirs(filterWslNoise(res.stdout));
      },
    },

    "linux-native": {
      id: "linux-native",
      label: "Native Linux (NVIDIA / uv)",
      platforms: ["linux"],
      capabilities: { lifecycle: true, gpuProbe: true, localModelCache: true },

      async doctor() {
        const smi = runSync("nvidia-smi", [
          "--query-gpu=name,memory.used,memory.total,utilization.gpu",
          "--format=csv,noheader,nounits",
        ]);
        const gpus = parseNvidiaSmiCsv(smi.stdout);
        const primaryVram = gpus[0]?.totalMiB ?? 0;
        const gcc = runSync("bash", ["-lc", "command -v gcc >/dev/null && gcc --version | head -1 || echo missing"]);
        const uv = runSync("bash", ["-lc", "command -v uv >/dev/null && uv --version || echo missing"]);
        const vllmCheck = runSync("bash", [
          "-lc",
          "([ -x ~/vllm-env/bin/python ] && ~/vllm-env/bin/python || python3) -c 'import vllm; print(vllm.__version__)' 2>/dev/null || echo missing",
        ]);
        const vllmVersion = vllmCheck.stdout.trim() === "missing" ? null : vllmCheck.stdout.trim();
        const hasGcc = !gcc.stdout.includes("missing");
        return {
          adapter: "linux-native",
          os: `${platform}/${arch}`,
          ready: Boolean(gpus.length && vllmVersion && hasGcc),
          gpus,
          sizing: recommendForVram(primaryVram),
          checks: {
            gcc: hasGcc ? gcc.stdout.trim() : null,
            uv: uv.stdout.includes("missing") ? null : uv.stdout.trim(),
            vllmVersion,
          },
        };
      },

      async gpuStatus() {
        const smi = runSync("nvidia-smi", [
          "--query-gpu=name,memory.used,memory.total,utilization.gpu",
          "--format=csv,noheader,nounits",
        ]);
        const gpus = parseNvidiaSmiCsv(smi.stdout);
        return { available: gpus.length > 0, gpus };
      },

      async start(ctx, opts) {
        const model = opts.model || DEFAULT_MODEL;
        const name = opts.name || defaultModelAlias(model);
        const port = Number(opts.port || DEFAULT_PORT);
        const maxLen = Number(opts.maxLen || 4096);
        const gpuUtil = Number(opts.gpuUtil || 0.85);
        const extra = opts.extra !== undefined ? String(opts.extra) : "--enforce-eager";
        const logFile = path.join(homeDir, "vllm-serve.log");
        const vllmBin = fs.existsSync(path.join(homeDir, "vllm-env", "bin", "vllm"))
          ? path.join(homeDir, "vllm-env", "bin", "vllm")
          : "vllm";

        const outFd = fs.openSync(logFile, "a");
        const child = spawn(
          vllmBin,
          [
            "serve",
            model,
            "--served-model-name",
            name,
            "--max-model-len",
            String(maxLen),
            "--gpu-memory-utilization",
            String(gpuUtil),
            "--host",
            "127.0.0.1",
            "--port",
            String(port),
            ...extra.split(/\s+/).filter(Boolean),
          ],
          { detached: true, stdio: ["ignore", outFd, outFd], env: { ...process.env } },
        );
        child.unref();

        const deadline = Date.now() + (opts.timeoutSec || 600) * 1000;
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 3000));
          try {
            const res = await httpRequest(`${ctx.baseUrl}/health`, { timeoutMs: 2500 });
            if (res.statusCode === 200) {
              return { ok: true, output: `ready at ${ctx.baseUrl}/v1 (model=${name})` };
            }
          } catch {}
        }
        return { ok: false, output: `Timed out waiting for ${ctx.baseUrl}/health; check ${logFile}` };
      },

      async stop() {
        const res = runSync("bash", ["-lc", "pkill -f '[v]llm serve' || true; sleep 2; pgrep -f '[v]llm serve' >/dev/null && echo still-running || echo stopped"]);
        return { ok: !res.stdout.includes("still-running"), output: res.stdout.trim() };
      },

      async logs(_ctx, opts) {
        const lines = Number(opts.lines) || 40;
        const res = runSync("bash", ["-lc", `grep -v -E 'it/s|s/it|B/s' ~/vllm-serve.log 2>/dev/null | tail -n ${lines}`]);
        return { ok: res.status === 0, output: res.stdout.trim() };
      },

      async listCachedModels() {
        const res = runSync("bash", ["-lc", CACHE_LIST_CMD]);
        return parseCachedDirs(res.stdout);
      },
    },

    docker: {
      id: "docker",
      label: "Docker Container (Extension Slot)",
      platforms: [],
      capabilities: { lifecycle: false, gpuProbe: false, localModelCache: false },
      async doctor() {
        const res = runSync("docker", ["--version"]);
        return {
          adapter: "docker",
          os: `${platform}/${arch}`,
          ready: false,
          implemented: false,
          dockerCli: res.status === 0 ? res.stdout.trim() : null,
          nextSteps: [
            "Docker adapter is an extension slot. See references/extension-guide.md to wire vllm/vllm-openai container lifecycle.",
          ],
        };
      },
    },

    macos: {
      id: "macos",
      label: "macOS (Apple Silicon / Remote Adapter Slot)",
      platforms: ["darwin"],
      capabilities: { lifecycle: false, gpuProbe: false, localModelCache: false },
      async doctor() {
        return {
          adapter: "macos",
          os: `${platform}/${arch}`,
          ready: false,
          implemented: false,
          sizing: {
            tier: "macos",
            suitable: false,
            summary: "macOS 无原生 NVIDIA CUDA；建议扩展接入 vllm-metal / mlx-lm，或用 --url 连接远程 Linux GPU 服务",
            recommendedModels: [],
            recommendedFlags: "",
          },
          nextSteps: [
            "For local Apple Silicon inference, extend references/extension-guide.md with mlx-lm.server or vllm-metal.",
            "To inspect/test a remote vLLM server from macOS, run: status --url http://<host>:8000 --json",
          ],
        };
      },
    },
  };
}

export function selectAdapterId(requested, adapters, platform = process.platform) {
  if (requested) {
    if (!adapters[requested]) {
      throw new Error(`Unknown adapter '${requested}'. Available: ${Object.keys(adapters).join(", ")}`);
    }
    return requested;
  }
  const match = Object.values(adapters).find((a) => Array.isArray(a.platforms) && a.platforms.includes(platform));
  return match ? match.id : "linux-native";
}

export async function probeEndpoint(baseUrl, requestFn = httpRequest) {
  let healthy = false;
  let models = [];
  try {
    const h = await requestFn(`${baseUrl}/health`, { timeoutMs: 2500 });
    healthy = h.statusCode === 200;
  } catch {}
  if (healthy) {
    try {
      const m = await requestFn(`${baseUrl}/v1/models`, { timeoutMs: 3000 });
      if (m.statusCode === 200) {
        const parsed = JSON.parse(m.body);
        models = Array.isArray(parsed.data) ? parsed.data : [];
      }
    } catch {}
  }
  return { healthy, models };
}

export async function runSmokeTest(baseUrl, { model, prompt, maxTokens } = {}, requestFn = httpRequest) {
  const endpoint = await probeEndpoint(baseUrl, requestFn);
  if (!endpoint.healthy) {
    return {
      ok: false,
      error: `vLLM is not reachable at ${baseUrl}/health`,
    };
  }
  const modelId = model || endpoint.models[0]?.id;
  if (!modelId) {
    return {
      ok: false,
      error: `No served model returned by ${baseUrl}/v1/models`,
    };
  }
  const t0 = Date.now();
  const payload = JSON.stringify({
    model: modelId,
    messages: [{ role: "user", content: prompt || "用两句话介绍一下你自己" }],
    max_tokens: Number(maxTokens) || 128,
  });
  const res = await requestFn(`${baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Content-Length": String(Buffer.byteLength(payload)),
    },
    body: payload,
    timeoutMs: 120000,
  });
  const elapsedSec = Math.max((Date.now() - t0) / 1000, 0.001);
  if (res.statusCode !== 200) {
    return { ok: false, error: `HTTP ${res.statusCode}: ${res.body.slice(0, 300)}` };
  }
  const json = JSON.parse(res.body);
  const content = json.choices?.[0]?.message?.content || "";
  const completionTokens = json.usage?.completion_tokens ?? null;
  const tokensPerSec = completionTokens ? Number((completionTokens / elapsedSec).toFixed(1)) : null;
  return {
    ok: true,
    model: modelId,
    content,
    completionTokens,
    elapsedSec: Number(elapsedSec.toFixed(2)),
    tokensPerSec,
  };
}

export async function deployModel(
  adapter,
  ctx,
  opts = {},
  { probeFn = probeEndpoint, smokeFn = runSmokeTest } = {},
) {
  const model = String(opts.model || DEFAULT_MODEL);
  const alias = String(opts.name || defaultModelAlias(model));
  const endpoint = await probeFn(ctx.baseUrl);
  const alreadyServing = endpoint.healthy && endpoint.models.some(
    (m) => m.root === model || m.id === model || m.id === alias,
  );
  if (alreadyServing && !opts.recreate) {
    const active = endpoint.models[0];
    return {
      ok: true,
      action: "reused",
      model: active?.id || alias,
      root: active?.root || model,
    };
  }

  const gpu = adapter.gpuStatus ? await adapter.gpuStatus(ctx) : { available: false, gpus: [] };
  const totalVramMiB = gpu.gpus?.[0]?.totalMiB ?? 0;
  const fitCheck = checkModelFit(model, totalVramMiB);
  if (fitCheck.fit === "unlikely" && !opts.force) {
    return {
      ok: false,
      action: "rejected_by_vram_preflight",
      fitCheck,
      error: `${fitCheck.reason}。为避免无效下载和大概率 OOM 已拦截；若确要强行尝试，请加 --force`,
    };
  }

  if (typeof adapter.stop !== "function" || typeof adapter.start !== "function") {
    return {
      ok: false,
      unsupported: true,
      error: `Adapter '${adapter.id}' does not implement start/stop lifecycle. See references/extension-guide.md.`,
    };
  }

  if (endpoint.healthy) {
    const stopRes = await adapter.stop(ctx, opts);
    if (!stopRes.ok) {
      return { ok: false, action: "stop_failed", error: `Failed to stop previous server: ${stopRes.output}` };
    }
  }

  const startRes = await adapter.start(ctx, { ...opts, model, name: alias });
  if (!startRes.ok) {
    return { ok: false, action: "start_failed", error: startRes.output };
  }

  let smoke = null;
  if (opts.verify) {
    smoke = await smokeFn(ctx.baseUrl, { model: alias });
  }
  return {
    ok: true,
    action: endpoint.healthy ? "switched" : "deployed",
    model: alias,
    root: model,
    fitCheck,
    output: startRes.output,
    smoke,
  };
}

function printOutput(obj, asJson) {
  if (asJson) {
    console.log(JSON.stringify(obj, null, 2));
    return;
  }
  if (obj.status === "error" || obj.status === "unsupported") {
    console.error(`[${obj.status}] ${obj.error || obj.data?.nextSteps?.join("; ") || "failed"}`);
    return;
  }
  if (obj.command === "status") {
    const ep = obj.data.endpoint;
    console.log(ep.healthy ? `运行中: ${obj.baseUrl}/v1` : `未运行 (${obj.baseUrl})`);
    for (const m of ep.models || []) {
      console.log(`  model: ${m.id} (root=${m.root || "-"}, max_len=${m.max_model_len || "-"})`);
    }
    for (const g of obj.data.gpu?.gpus || []) {
      console.log(`  GPU: ${g.name} | ${g.usedMiB}/${g.totalMiB} MiB | util ${g.utilPct ?? "-"}%`);
    }
    return;
  }
  if (obj.command === "test") {
    console.log(obj.data.content);
    console.log(`--- ${obj.data.model}: ${obj.data.completionTokens ?? "?"} tokens / ${obj.data.elapsedSec}s = ${obj.data.tokensPerSec ?? "?"} tok/s`);
    return;
  }
  console.log(JSON.stringify(obj, null, 2));
}

export async function main(argv = process.argv.slice(2)) {
  const { command, options, positionals } = parseCliArgs(argv);
  const port = Number(options.port || DEFAULT_PORT);
  const baseUrl = String(options.url || `http://localhost:${port}`).replace(/\/+$/, "");
  const asJson = Boolean(options.json);

  if (command === "help" || options.help) {
    console.log(`leo-vllm-runtime CLI (${SKILL_DIR})
Usage:
  node leo_vllm_runtime.mjs <doctor|status|models|test|deploy|switch|start|stop|logs|autostart> [options]

Options:
  --adapter <win-wsl|linux-native|docker|macos>
  --port <8000>          --url <http://localhost:8000>
  --model <repo/id>      --name <served-alias>
  --max-len <4096>       --gpu-util <0.85>      --extra "<flags>"
  --verify               --force                --recreate
  --autostart            --on / --off           --prompt "<text>"
  --lines <40>           --json`);
    return 0;
  }

  const adapters = createAdapters();
  const adapterId = selectAdapterId(options.adapter, adapters);
  const adapter = adapters[adapterId];
  const ctx = {
    baseUrl,
    port,
    distro: options.distro,
    user: options.user,
  };

  if (command === "doctor") {
    const data = await adapter.doctor(ctx);
    const status = data.implemented === false ? "unsupported" : "success";
    printOutput({ status, command, adapter: adapterId, baseUrl, data }, asJson);
    return status === "unsupported" ? 2 : 0;
  }

  if (command === "status") {
    const [endpoint, gpu] = await Promise.all([
      probeEndpoint(baseUrl),
      adapter.gpuStatus ? adapter.gpuStatus(ctx) : Promise.resolve({ available: false, gpus: [] }),
    ]);
    printOutput({ status: "success", command, adapter: adapterId, baseUrl, data: { endpoint, gpu } }, asJson);
    return 0;
  }

  if (command === "models") {
    const [endpoint, cached] = await Promise.all([
      probeEndpoint(baseUrl),
      adapter.listCachedModels ? adapter.listCachedModels(ctx) : Promise.resolve([]),
    ]);
    printOutput({
      status: "success",
      command,
      adapter: adapterId,
      baseUrl,
      data: { served: endpoint.models, cached },
    }, asJson);
    return 0;
  }

  if (command === "test") {
    const data = await runSmokeTest(baseUrl, options);
    const status = data.ok ? "success" : "error";
    printOutput({ status, command, adapter: adapterId, baseUrl, data, error: data.error }, asJson);
    return data.ok ? 0 : 1;
  }

  if (command === "deploy" || command === "switch") {
    const data = await deployModel(adapter, ctx, options);
    const status = data.unsupported ? "unsupported" : data.ok ? "success" : "error";
    printOutput({ status, command, adapter: adapterId, baseUrl, data, error: data.error }, asJson);
    return data.unsupported ? 2 : data.ok ? 0 : 1;
  }

  if (["start", "stop", "logs", "autostart"].includes(command)) {
    if (typeof adapter[command] !== "function") {
      printOutput({
        status: "unsupported",
        command,
        adapter: adapterId,
        baseUrl,
        error: `Adapter '${adapterId}' does not implement '${command}' yet. See references/extension-guide.md.`,
      }, asJson);
      return 2;
    }
    const data = await adapter[command](ctx, { ...options, positional: positionals[0] });
    const status = data.ok ? "success" : "error";
    printOutput({ status, command, adapter: adapterId, baseUrl, data }, asJson);
    return data.ok ? 0 : 1;
  }

  printOutput({ status: "error", command, adapter: adapterId, baseUrl, error: `Unknown command: ${command}` }, asJson);
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().then((code) => {
    process.exitCode = code;
  }).catch((err) => {
    console.error(err?.stack || String(err));
    process.exitCode = 1;
  });
}
