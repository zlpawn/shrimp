import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { httpRequest, probeOpenAiEndpoint, runSmokeTest } from "../http.mjs";
import { parseNvidiaSmiCsv } from "../sizing.mjs";

const LIB_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SCRIPTS_DIR = path.dirname(LIB_DIR);
const ADAPTERS_DIR = path.join(SCRIPTS_DIR, "adapters");
const WIN_WSL_DIR = path.join(ADAPTERS_DIR, "win-wsl");
const INSTALL_SCRIPT = path.join(ADAPTERS_DIR, "install-python-engine.sh");

export function filterWslNoise(text = "") {
  return String(text)
    .split(/\r?\n/)
    .filter((line) => !line.includes("Failed to translate"))
    .join("\n")
    .trim();
}

export function pickWslDistro(listOutput = "") {
  const names = String(listOutput)
    .replace(/\u0000/g, "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s && !/^docker-desktop/i.test(s));
  return names.find((n) => /^ubuntu/i.test(n)) || names[0] || null;
}

export function defaultWslUser(ctxUser) {
  if (ctxUser) return String(ctxUser);
  try {
    const u = process.env.USERNAME || process.env.USER || os.userInfo().username;
    if (u) return String(u).toLowerCase();
  } catch {}
  return "vllm";
}

export function defaultRunSync(command, args = [], opts = {}) {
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

export function defaultModelAlias(modelId = "") {
  const tail = String(modelId).split("/").pop() || modelId;
  return tail.toLowerCase();
}

function shellQuote(value) {
  return `'${String(value).replace(/'/g, "'\\''")}'`;
}

function buildCacheListCmd({ msRoots = ["$HOME/.cache/modelscope"], hfRoots = ["$HOME/.cache/huggingface"] } = {}) {
  const parts = [];
  for (const root of msRoots) {
    const r = root.startsWith("$HOME") ? root : shellQuote(root);
    parts.push(
      `for d in ${r}/models/*--*; do [ -d "$d" ] && printf 'modelscope\\t%s\\t%s\\n' "$(basename "$d" | sed 's/--/\\//')" "$(du -shL "$d" 2>/dev/null | cut -f1)"; done`,
      `for d in ${r}/hub/models/*/*; do [ -e "$d" ] && printf 'modelscope\\t%s\\t%s\\n' "$(basename "$(dirname "$d")")/$(basename "$d")" "$(du -shL "$d" 2>/dev/null | cut -f1)"; done`,
    );
  }
  for (const root of hfRoots) {
    const r = root.startsWith("$HOME") ? root : shellQuote(root);
    parts.push(
      `for d in ${r}/hub/models--*; do [ -d "$d" ] && printf 'huggingface\\t%s\\t%s\\n' "$(basename "$d" | sed 's/^models--//; s/--/\\//')" "$(du -shL "$d" 2>/dev/null | cut -f1)"; done`,
    );
  }
  parts.push("true");
  return parts.join("; ");
}

const DEFAULT_CACHE_LIST_CMD = buildCacheListCmd();

export function parseCachedDirs(output = "") {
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

export function createPythonEngineAdapter({
  engine, // "vllm" | "sglang"
  defaultPort,
  defaultModel,
  defaultVenv,
  runSync = defaultRunSync,
  homeDir = os.homedir(),
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const safeWslCwd = platform === "win32" ? `${process.env.SystemDrive || "C:"}\\` : "/";
  const pkgModule = engine === "sglang" ? "sglang" : "vllm";
  const logName = `~/leo-inference-${engine}.log`;
  const procPattern = engine === "sglang" ? "[s]glang.launch_server" : "[v]llm serve";

  function runWslBash(distro, user, bashScript, timeoutMs = 15000) {
    return runSync(
      "wsl.exe",
      ["-d", distro, "-u", user, "--cd", "/", "--", "bash", "-s"],
      { cwd: safeWslCwd, timeoutMs, input: `${bashScript}\n` },
    );
  }

  function resolveWslTarget(ctx = {}) {
    let distro = ctx.distro || ctx.config?.wsl?.distro || process.env.VLLM_WSL_DISTRO || null;
    if (!distro) {
      const listRes = runSync("wsl.exe", ["-l", "-q"], { cwd: safeWslCwd });
      distro = pickWslDistro(listRes.stdout);
    }
    let user = ctx.user || ctx.config?.wsl?.user || process.env.VLLM_WSL_USER || null;
    if (!user && distro) {
      const who = runSync("wsl.exe", ["-d", distro, "--", "whoami"], { cwd: safeWslCwd });
      const clean = filterWslNoise(who.stdout).split(/\r?\n/)[0]?.trim();
      if (clean && !clean.includes(" ")) user = clean;
    }
    return { distro, user: user || defaultWslUser() };
  }

  function buildServeTaskArgs(action, target, opts = {}, { includeModel = true } = {}) {
    const script = path.join(WIN_WSL_DIR, "serve-task.ps1");
    const args = ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, action, "-Engine", engine];
    if (includeModel) {
      const model = opts.model || defaultModel;
      const defaultExtra = engine === "sglang"
        ? "--attention-backend triton --sampling-backend pytorch --disable-decode-cuda-graph --disable-prefill-cuda-graph"
        : "--enforce-eager";
      const extra = opts.extra !== undefined ? String(opts.extra) : defaultExtra;
      args.push(
        "-Model", model,
        "-Name", opts.name || defaultModelAlias(model),
        "-MaxLen", String(opts.maxLen || 4096),
        "-GpuUtil", String(opts.gpuUtil || 0.85),
      );
      if (extra) args.push("-Extra", extra);
    }
    args.push("-Port", String(opts.port || defaultPort));
    if (target.distro) args.push("-Distro", target.distro);
    if (target.user) args.push("-User", target.user);
    if (opts.venv) args.push("-Venv", String(opts.venv));
    if (opts.autostart && action === "start") args.push("-Autostart");
    return args;
  }

  async function probeGpu() {
    if (platform === "darwin") return { available: false, gpus: [] };
    const smi = runSync("nvidia-smi", [
      "--query-gpu=name,memory.used,memory.total,utilization.gpu",
      "--format=csv,noheader,nounits",
    ]);
    const gpus = parseNvidiaSmiCsv(smi.stdout);
    return { available: gpus.length > 0, gpus };
  }

  function resolveNativeWorkRoot(ctx = {}) {
    return ctx.config?.workspaceDir || path.join(homeDir, ".shrimp", "skills", "leo-inference-engine-router");
  }

  function resolveNativeVenv(ctx = {}) {
    const configured = ctx.config?.engines?.[engine]?.venv;
    if (configured) return String(configured).replace(/^~/, homeDir);
    if (ctx.config?.workspaceDir) return path.join(ctx.config.workspaceDir, "venvs", engine);
    return defaultVenv.replace(/^~/, homeDir);
  }

  function resolveNativeLogPath(ctx = {}) {
    return path.join(resolveNativeWorkRoot(ctx), "logs", `${engine}.log`);
  }

  function resolveNativeCacheDirs(ctx = {}) {
    const root = resolveNativeWorkRoot(ctx);
    return {
      hfHome: path.join(root, "cache", "huggingface"),
      msCache: path.join(root, "cache", "modelscope"),
    };
  }

  return {
    id: engine,
    defaultPort,
    defaultModel,
    supportsMultiModel: false,
    usesRawModelName: false,
    healthPath: "/health",
    supports: ["win32", "linux", "darwin"],

    async gpuStatus() {
      return probeGpu();
    },

    async doctor(ctx = {}) {
      const port = Number(ctx.port || defaultPort);
      if (platform === "darwin") {
        const isArm = arch === "arm64";
        const binCheck = engine === "vllm"
          ? runSync("bash", ["-lc", "command -v vllm >/dev/null && vllm --version 2>/dev/null || echo missing"])
          : runSync("bash", ["-lc", "python3 -c 'import sglang; print(sglang.__version__)' 2>/dev/null || echo missing"]);
        const installedVersion = binCheck.stdout.includes("missing") ? null : binCheck.stdout.trim();
        return {
          engine,
          os: `${platform}/${arch}`,
          mode: isArm ? (engine === "vllm" ? "vllm-metal" : "sglang-mlx") : "unsupported-intel-mac",
          installed: Boolean(installedVersion),
          version: installedVersion,
          ready: Boolean(isArm && installedVersion),
          notes: isArm
            ? engine === "vllm"
              ? ["macOS Apple Silicon uses vllm-metal (Homebrew: brew tap vllm-project/vllm-metal && brew install vllm-project/vllm-metal/vllm-metal)"]
              : ["macOS Apple Silicon uses SGLang MLX backend (requires full Xcode + SGLANG_USE_MLX=1 source install)"]
            : [`${engine} requires Apple Silicon on macOS; Intel Macs are not supported.`],
        };
      }

      if (platform === "linux") {
        const gpu = await probeGpu();
        const gcc = runSync("bash", ["-lc", "command -v gcc >/dev/null && gcc --version | head -1 || echo missing"]);
        const uv = runSync("bash", ["-lc", "command -v uv >/dev/null && uv --version || echo missing"]);
        const venvPath = resolveNativeVenv(ctx);
        const venvPy = path.join(venvPath, "bin", "python");
        const pyCheck = runSync("bash", [
          "-lc",
          `([ -x ${shellQuote(venvPy)} ] && ${shellQuote(venvPy)} || python3) -c 'import ${pkgModule}; print(${pkgModule}.__version__)' 2>/dev/null || echo missing`,
        ]);
        const version = pyCheck.stdout.includes("missing") ? null : pyCheck.stdout.trim();
        return {
          engine,
          os: `${platform}/${arch}`,
          mode: "linux-native",
          installed: Boolean(version),
          version,
          ready: Boolean(gpu.available && version && !gcc.stdout.includes("missing")),
          gpus: gpu.gpus,
          checks: {
            gcc: gcc.stdout.includes("missing") ? null : gcc.stdout.trim(),
            uv: uv.stdout.includes("missing") ? null : uv.stdout.trim(),
            venv: venvPath,
            workspaceDir: ctx.config?.workspaceDir || null,
          },
        };
      }

      // Windows (via WSL2)
      const gpu = await probeGpu();
      const { distro, user } = resolveWslTarget(ctx);
      const wslList = runSync("wsl.exe", ["-l", "-v"], { cwd: safeWslCwd });
      const distroInstalled = Boolean(distro && wslList.stdout.includes(distro));
      const fwRes = runSync("powershell.exe", [
        "-NoProfile",
        "-Command",
        `if (Get-NetFirewallHyperVRule -Name 'vllm-${port}' -ErrorAction SilentlyContinue) { 'present' } else { 'missing' }`,
      ]);
      const fwStatus = fwRes.stdout.trim() || "unknown";

      let version = null;
      let hasGcc = false;
      if (distroInstalled) {
        const venv = ctx.config?.engines?.[engine]?.venv || defaultVenv;
        const probe = runWslBash(
          distro,
          user,
          `command -v gcc >/dev/null && echo gcc:yes || echo gcc:no; [ -x ${venv}/bin/python ] && ${venv}/bin/python -c 'import ${pkgModule}; print("${pkgModule}:" + ${pkgModule}.__version__)' 2>/dev/null || echo ${pkgModule}:missing`,
        );
        const text = filterWslNoise(probe.stdout);
        hasGcc = text.includes("gcc:yes");
        const m = text.match(new RegExp(`${pkgModule}:([^\\r\\n]+)`));
        version = m && m[1] !== "missing" ? m[1].trim() : null;
      }

      return {
        engine,
        os: `${platform}/${arch}`,
        mode: "win-wsl",
        installed: Boolean(version),
        version,
        ready: Boolean(gpu.available && distroInstalled && version && hasGcc && fwStatus === "present"),
        gpus: gpu.gpus,
        checks: {
          distro,
          user,
          distroInstalled,
          venv: ctx.config?.engines?.[engine]?.venv || defaultVenv,
          [`hyperVFirewall${port}`]: fwStatus,
          gccInWsl: hasGcc,
        },
        scripts: {
          serveTaskPs1: path.join(WIN_WSL_DIR, "serve-task.ps1"),
          installPythonEngineSh: INSTALL_SCRIPT,
          fixAccessPs1: path.join(WIN_WSL_DIR, "fix-access.ps1"),
        },
      };
    },

    async installOrUpdate(ctx = {}, { mode = "install" } = {}) {
      if (platform === "darwin") {
        if (arch !== "arm64") {
          return { ok: false, error: `${engine} is only supported on Apple Silicon (arm64) Macs.` };
        }
        if (engine === "vllm") {
          const cmd = mode === "update"
            ? "brew upgrade vllm-project/vllm-metal/vllm-metal"
            : "brew tap vllm-project/vllm-metal https://github.com/vllm-project/vllm-metal && brew install vllm-project/vllm-metal/vllm-metal";
          const res = runSync("bash", ["-lc", cmd], { timeoutMs: 900000 });
          return { ok: res.status === 0, output: (res.stdout + "\n" + res.stderr).trim() };
        }
        return {
          ok: false,
          unsupported: true,
          error: "SGLang on macOS requires full Xcode + source build (SGLANG_USE_MLX=1). See references/engine-matrix.md.",
        };
      }

      const setupScript = fs.readFileSync(INSTALL_SCRIPT, "utf8").replace(/\r\n/g, "\n");
      const proxy = ctx.proxy || ctx.config?.proxy || "";
      const mirror = ctx.config?.mirror || "cn";
      if (platform === "win32") {
        const { distro, user } = resolveWslTarget(ctx);
        if (!distro) {
          return { ok: false, error: "No WSL distribution installed. Run init and install Ubuntu in WSL2 first." };
        }
        const venv = ctx.config?.engines?.[engine]?.venv || defaultVenv;
        const res = runSync(
          "wsl.exe",
          ["-d", distro, "-u", "root", "--cd", "/", "--", "bash", "-s", "--", "--wsl-root", engine, mode, venv, user, proxy, mirror],
          { cwd: safeWslCwd, timeoutMs: 900000, input: `${setupScript}\n` },
        );
        return { ok: res.status === 0, output: filterWslNoise(res.stdout + "\n" + res.stderr) };
      }

      const user = os.userInfo().username;
      const venv = resolveNativeVenv(ctx);
      const res = runSync("bash", ["-s", "--", engine, mode, venv, user, proxy, mirror], {
        timeoutMs: 900000,
        input: `${setupScript}\n`,
      });
      return { ok: res.status === 0, output: (res.stdout + "\n" + res.stderr).trim() };
    },

    async start(ctx = {}, opts = {}) {
      if (platform === "win32") {
        const target = resolveWslTarget(ctx);
        const args = buildServeTaskArgs("start", target, { ...opts, venv: ctx.config?.engines?.[engine]?.venv }, { includeModel: true });
        const res = runSync("powershell.exe", args, { timeoutMs: (opts.timeoutSec || 600) * 1000 });
        return { ok: res.status === 0, output: filterWslNoise(res.stdout + "\n" + res.stderr) };
      }

      const model = opts.model || defaultModel;
      const name = opts.name || defaultModelAlias(model);
      const port = Number(opts.port || defaultPort);
      const maxLen = Number(opts.maxLen || 4096);
      const gpuUtil = Number(opts.gpuUtil || 0.85);
      const extra = opts.extra ? String(opts.extra).split(/\s+/).filter(Boolean) : [];
      const venvBinDir = path.join(resolveNativeVenv(ctx), "bin");
      const { hfHome, msCache } = resolveNativeCacheDirs(ctx);
      const logPath = resolveNativeLogPath(ctx);
      fs.mkdirSync(path.dirname(logPath), { recursive: true });
      fs.mkdirSync(hfHome, { recursive: true });
      fs.mkdirSync(msCache, { recursive: true });
      const outFd = fs.openSync(logPath, "a");

      let cmdBin;
      let cmdArgs;
      if (engine === "sglang") {
        cmdBin = fs.existsSync(path.join(venvBinDir, "python")) ? path.join(venvBinDir, "python") : "python3";
        cmdArgs = [
          "-m", "sglang.launch_server",
          "--model-path", model, "--served-model-name", name,
          "--context-length", String(maxLen), "--mem-fraction-static", String(gpuUtil),
          "--host", "127.0.0.1", "--port", String(port), ...extra,
        ];
      } else {
        cmdBin = fs.existsSync(path.join(venvBinDir, "vllm")) ? path.join(venvBinDir, "vllm") : "vllm";
        cmdArgs = [
          "serve", model, "--served-model-name", name,
          "--max-model-len", String(maxLen), "--gpu-memory-utilization", String(gpuUtil),
          "--host", "127.0.0.1", "--port", String(port), ...extra,
        ];
      }
      const mirror = ctx.config?.mirror || "cn";
      const spawnEnv = {
        ...process.env,
        HF_HOME: process.env.HF_HOME || hfHome,
        MODELSCOPE_CACHE: process.env.MODELSCOPE_CACHE || msCache,
      };
      if (mirror === "cn") {
        spawnEnv.VLLM_USE_MODELSCOPE = "True";
        spawnEnv.SGLANG_USE_MODELSCOPE = "true";
        spawnEnv.HF_ENDPOINT = process.env.HF_ENDPOINT || "https://hf-mirror.com";
      }
      const proxy = ctx.proxy || ctx.config?.proxy;
      if (proxy) {
        spawnEnv.http_proxy = spawnEnv.http_proxy || proxy;
        spawnEnv.https_proxy = spawnEnv.https_proxy || proxy;
      }
      const child = spawn(cmdBin, cmdArgs, {
        detached: true,
        stdio: ["ignore", outFd, outFd],
        env: spawnEnv,
      });
      child.unref();

      const deadline = Date.now() + (opts.timeoutSec || 600) * 1000;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 3000));
        try {
          const r = await httpRequest(`${ctx.baseUrl}/health`, { timeoutMs: 2500 });
          if (r.statusCode === 200) return { ok: true, output: `ready at ${ctx.baseUrl}/v1 (model=${name})` };
        } catch {}
      }
      return { ok: false, output: `Timed out waiting for ${ctx.baseUrl}/health; check ${logPath}` };
    },

    async stop(ctx = {}, opts = {}) {
      if (platform === "win32") {
        const target = resolveWslTarget(ctx);
        const args = buildServeTaskArgs("stop", target, opts, { includeModel: false });
        const res = runSync("powershell.exe", args);
        return { ok: res.status === 0, output: filterWslNoise(res.stdout + "\n" + res.stderr) };
      }
      const res = runSync("bash", ["-lc", `pkill -f '${procPattern}' || true; sleep 2; pgrep -f '${procPattern}' >/dev/null && echo still-running || echo stopped`]);
      return { ok: !res.stdout.includes("still-running"), output: res.stdout.trim() };
    },

    async autostart(ctx = {}, opts = {}) {
      if (platform !== "win32") {
        return { ok: false, unsupported: true, error: `autostart via Task Scheduler is Windows-only; on ${platform} use systemd --user or launchd.` };
      }
      const target = resolveWslTarget(ctx);
      const enable = opts.on || opts.enable || opts.positional === "on";
      const action = enable ? "autostart-on" : "autostart-off";
      const args = buildServeTaskArgs(action, target, { ...opts, venv: ctx.config?.engines?.[engine]?.venv }, { includeModel: true });
      const res = runSync("powershell.exe", args);
      return { ok: res.status === 0, enabled: Boolean(enable), output: filterWslNoise(res.stdout + "\n" + res.stderr) };
    },

    async logs(ctx = {}, opts = {}) {
      const lines = Number(opts.lines) || 40;
      if (platform === "win32") {
        const fallbackLog = engine === "vllm" ? "~/vllm-serve.log" : "";
        const cmd = `grep -v -E 'it/s|s/it|B/s' ${logName} ${fallbackLog} 2>/dev/null | tail -n ${lines}`;
        const { distro, user } = resolveWslTarget(ctx);
        if (!distro) return { ok: false, output: "No WSL distribution found." };
        const res = runWslBash(distro, user, cmd);
        return { ok: res.status === 0, output: filterWslNoise(res.stdout) };
      }
      const candidates = [
        resolveNativeLogPath(ctx),
        path.join(homeDir, `leo-inference-${engine}.log`),
      ];
      const hit = candidates.find((p) => fs.existsSync(p));
      if (!hit) return { ok: false, output: `No ${engine} log file found.` };
      const content = fs.readFileSync(hit, "utf8")
        .split(/\r?\n/)
        .filter((l) => !/(it\/s|s\/it|B\/s)/.test(l))
        .slice(-lines)
        .join("\n");
      return { ok: true, output: content };
    },

    async listCachedModels(ctx = {}) {
      if (platform === "win32") {
        const { distro, user } = resolveWslTarget(ctx);
        if (!distro) return [];
        const res = runWslBash(distro, user, DEFAULT_CACHE_LIST_CMD, 20000);
        return parseCachedDirs(filterWslNoise(res.stdout));
      }
      const { hfHome, msCache } = resolveNativeCacheDirs(ctx);
      const cmd = buildCacheListCmd({
        msRoots: [msCache, "$HOME/.cache/modelscope"],
        hfRoots: [hfHome, "$HOME/.cache/huggingface"],
      });
      const res = runSync("bash", ["-lc", cmd]);
      return parseCachedDirs(res.stdout);
    },

    async probe(baseUrl) {
      return probeOpenAiEndpoint(baseUrl, { healthPath: "/health" });
    },

    async smokeTest(baseUrl, opts = {}) {
      return runSmokeTest(baseUrl, { ...opts, healthPath: "/health" });
    },
  };
}
