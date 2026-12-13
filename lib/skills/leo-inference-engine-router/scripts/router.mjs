#!/usr/bin/env node
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { getConfigPath, loadConfig, saveConfig } from "./lib/config.mjs";
import { createOllamaAdapter } from "./lib/engines/ollama.mjs";
import { createPythonEngineAdapter, defaultModelAlias, defaultRunSync, filterWslNoise, pickWslDistro } from "./lib/engines/wsl_python.mjs";
import { checkModelFit, parseNvidiaSmiCsv, recommendForVram, routeEngine } from "./lib/sizing.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.dirname(SCRIPT_DIR);

const VALUE_FLAGS = new Set([
  "engine",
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
  "workspace",
  "ollamaModels",
  "proxy",
  "mirror",
  "intent",
  "venv",
  "config",
]);

function camelCase(value) {
  return String(value).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

function parseValue(value) {
  if (value === "true") return true;
  if (value === "false") return false;
  return value;
}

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

export function createEngineRegistry({
  runSync = defaultRunSync,
  homeDir = os.homedir(),
  platform = process.platform,
  arch = process.arch,
} = {}) {
  return {
    ollama: createOllamaAdapter({ runSync, homeDir, platform, arch }),
    vllm: createPythonEngineAdapter({
      engine: "vllm",
      defaultPort: 8000,
      defaultModel: "Qwen/Qwen2.5-1.5B-Instruct",
      defaultVenv: "~/vllm-env",
      runSync,
      homeDir,
      platform,
      arch,
    }),
    sglang: createPythonEngineAdapter({
      engine: "sglang",
      defaultPort: 30000,
      defaultModel: "Qwen/Qwen2.5-1.5B-Instruct",
      defaultVenv: "~/sglang-env",
      runSync,
      homeDir,
      platform,
      arch,
    }),
  };
}

export function parseScutilProxy(output = "") {
  const kv = {};
  for (const raw of String(output).split(/\r?\n/)) {
    const m = raw.match(/^\s*([A-Za-z0-9_]+)\s*:\s*(.+?)\s*$/);
    if (m) kv[m[1]] = m[2];
  }
  if (kv.HTTPSEnable === "1" && kv.HTTPSProxy && kv.HTTPSPort) {
    return `http://${kv.HTTPSProxy}:${kv.HTTPSPort}`;
  }
  if (kv.HTTPEnable === "1" && kv.HTTPProxy && kv.HTTPPort) {
    return `http://${kv.HTTPProxy}:${kv.HTTPPort}`;
  }
  if (kv.SOCKSEnable === "1" && kv.SOCKSProxy && kv.SOCKSPort) {
    return `socks5://${kv.SOCKSProxy}:${kv.SOCKSPort}`;
  }
  return null;
}

export function parseDfOutput(output = "", { platform = process.platform } = {}) {
  const drives = [];
  const seen = new Set();
  for (const raw of String(output).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || /^Filesystem\s+/i.test(line)) continue;
    const parts = line.split(/\s+/);
    if (parts.length < 6) continue;
    const fsName = parts[0];
    if (!fsName.startsWith("/")) continue;
    const availKB = Number(parts[3]);
    if (!Number.isFinite(availKB) || availKB <= 0) continue;
    let pctIdx = -1;
    for (let i = 4; i < parts.length; i += 1) {
      if (/^\d+%$/.test(parts[i])) pctIdx = i;
    }
    if (pctIdx < 0 || pctIdx + 1 >= parts.length) continue;
    const mount = parts.slice(pctIdx + 1).join(" ");
    if (platform === "darwin") {
      if (mount !== "/" && !mount.startsWith("/Volumes/")) continue;
    } else if (/^\/(boot|snap|run|sys|proc|dev)(\/|$)/.test(mount)) {
      continue;
    }
    if (seen.has(mount)) continue;
    seen.add(mount);
    drives.push({ Name: mount, FreeGB: Number((availKB / (1024 * 1024)).toFixed(1)) });
  }
  return drives;
}

export function probeHostEnvironment({
  runSync = defaultRunSync,
  homeDir = os.homedir(),
  platform = process.platform,
  arch = process.arch,
  env = process.env,
} = {}) {
  let gpus = [];
  if (platform !== "darwin") {
    const smi = runSync("nvidia-smi", [
      "--query-gpu=name,memory.used,memory.total,utilization.gpu",
      "--format=csv,noheader,nounits",
    ]);
    gpus = parseNvidiaSmiCsv(smi.stdout);
  }
  let systemRamGB = Number((os.totalmem() / 1024 ** 3).toFixed(1));
  let drives = [];
  let proxy = null;
  let wsl = { distro: null, user: null };

  if (platform === "win32") {
    const res = runSync("powershell.exe", [
      "-NoProfile",
      "-Command",
      "$p=(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings' -ErrorAction SilentlyContinue)|Select ProxyEnable,ProxyServer; $d=@(Get-PSDrive -PSProvider FileSystem|Where-Object{$_.Free -gt 0}|Select Name,@{n='FreeGB';e={[math]::Round($_.Free/1GB,1)}}); [pscustomobject]@{proxy=$p;drives=$d;ramGB=[math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory/1GB,1)}|ConvertTo-Json -Depth 4 -Compress",
    ]);
    try {
      const parsed = JSON.parse(res.stdout.trim() || "{}");
      if (parsed.ramGB) systemRamGB = parsed.ramGB;
      if (Array.isArray(parsed.drives)) drives = parsed.drives;
      if (parsed.proxy?.ProxyEnable && parsed.proxy?.ProxyServer) {
        const srv = String(parsed.proxy.ProxyServer).trim();
        proxy = srv.startsWith("http") ? srv : `http://${srv}`;
      }
    } catch {}

    const listRes = runSync("wsl.exe", ["-l", "-q"], { cwd: `${env.SystemDrive || "C:"}\\` });
    const distro = pickWslDistro(listRes.stdout);
    let user = null;
    if (distro) {
      const who = runSync("wsl.exe", ["-d", distro, "--", "whoami"], { cwd: `${env.SystemDrive || "C:"}\\` });
      const clean = filterWslNoise(who.stdout).split(/\r?\n/)[0]?.trim();
      if (clean && !clean.includes(" ")) user = clean;
    }
    wsl = { distro, user };
  } else {
    const dfRes = runSync("df", ["-kP"]);
    drives = parseDfOutput(dfRes.stdout, { platform });
    const envProxy = env.HTTPS_PROXY || env.HTTP_PROXY || env.https_proxy || env.http_proxy || null;
    if (envProxy) {
      proxy = String(envProxy).trim();
    } else if (platform === "darwin") {
      const scRes = runSync("scutil", ["--proxy"]);
      proxy = parseScutilProxy(scRes.stdout);
    }
  }

  return {
    os: `${platform}/${arch}`,
    platform,
    arch,
    systemRamGB,
    gpus,
    primaryVramMiB: gpus[0]?.totalMiB ?? 0,
    drives,
    proxy,
    wsl,
    wslConfigPath: platform === "win32" ? path.join(homeDir, ".wslconfig") : null,
  };
}

export function resolveEngineUrl(engineObj, config, options = {}) {
  if (options.url) return String(options.url).replace(/\/+$/, "");
  const port = Number(options.port || config?.engines?.[engineObj.id]?.port || engineObj.defaultPort);
  return `http://localhost:${port}`;
}

export async function deployModel(
  engineId,
  engines,
  ctx,
  opts = {},
  { envInfo = null } = {},
) {
  const adapter = engines[engineId];
  const model = String(opts.model || adapter.defaultModel || "Qwen/Qwen2.5-1.5B-Instruct");
  const alias = String(opts.name || defaultModelAlias(model));
  const servedName = adapter.usesRawModelName ? model : alias;
  const baseUrl = resolveEngineUrl(adapter, ctx.config, opts);
  const endpoint = await adapter.probe(baseUrl);

  const alreadyServing = endpoint.healthy && endpoint.models.some(
    (m) => m.root === model || m.id === model || m.id === alias,
  );
  if (alreadyServing && !opts.recreate) {
    const active = endpoint.models.find((m) => m.root === model || m.id === model || m.id === alias) || endpoint.models[0];
    return {
      ok: true,
      action: "reused",
      engine: engineId,
      baseUrl,
      model: active?.id || servedName,
      root: active?.root || model,
    };
  }

  const gpu = envInfo?.gpus?.length ? { gpus: envInfo.gpus } : await adapter.gpuStatus(ctx);
  const totalVramMiB = gpu.gpus?.[0]?.totalMiB ?? 0;
  const systemRamGB = envInfo?.systemRamGB || Number((os.totalmem() / 1024 ** 3).toFixed(1));
  const fitCheck = checkModelFit(model, { totalVramMiB, systemRamGB, engine: engineId });
  if (fitCheck.fit === "unlikely" && !opts.force) {
    return {
      ok: false,
      action: "rejected_by_vram_preflight",
      engine: engineId,
      baseUrl,
      fitCheck,
      error: `${fitCheck.reason}。为避免无效下载与大概率 OOM 已拦截；若确要强行尝试，请加 --force`,
    };
  }

  // On <= 12 GB GPUs, stop any other running local GPU engine before starting a new one.
  if (!opts.keepOthers && totalVramMiB > 0 && totalVramMiB <= 14000) {
    for (const [otherId, otherAdapter] of Object.entries(engines)) {
      if (otherId === engineId) continue;
      const otherUrl = resolveEngineUrl(otherAdapter, ctx.config, {});
      const otherEp = await otherAdapter.probe(otherUrl);
      if (otherEp.healthy) {
        await otherAdapter.stop({ ...ctx, baseUrl: otherUrl }, {});
      }
    }
  }

  if (endpoint.healthy && !adapter.supportsMultiModel) {
    const stopRes = await adapter.stop(ctx, opts);
    if (!stopRes.ok) {
      return { ok: false, action: "stop_failed", error: `Failed to stop previous ${engineId}: ${stopRes.output}` };
    }
  }

  const startRes = await adapter.start({ ...ctx, baseUrl }, { ...opts, model, name: alias });
  if (!startRes.ok) {
    return { ok: false, action: "start_failed", engine: engineId, baseUrl, error: startRes.output };
  }

  let smoke = null;
  if (opts.verify) {
    smoke = await adapter.smokeTest(baseUrl, { model: servedName });
  }
  return {
    ok: true,
    action: endpoint.healthy ? "switched" : "deployed",
    engine: engineId,
    baseUrl,
    model: servedName,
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
    console.error(`[${obj.status}] ${obj.error || "failed"}`);
    return;
  }
  console.log(JSON.stringify(obj, null, 2));
}

export async function main(argv = process.argv.slice(2)) {
  const { command, options, positionals } = parseCliArgs(argv);
  const asJson = Boolean(options.json);
  const configPath = options.config ? path.resolve(String(options.config)) : getConfigPath();

  if (command === "help" || options.help) {
    console.log(`leo-inference-engine-router CLI (${SKILL_DIR})
Config: ${configPath}

Usage:
  node router.mjs <init|doctor|route|install|update|deploy|switch|start|stop|status|models|test|logs|autostart> [options]

Options:
  --engine <ollama|vllm|sglang>    --intent "<chat|agent|serving|gguf|...>"
  --workspace <dir>                --ollama-models <dir>    --mirror <cn|global>
  --proxy <http://127.0.0.1:port>  --distro <wsl-distro>    --user <wsl-user>
  --port <port>                    --url <http://localhost:port>
  --model <repo-or-tag>            --name <served-alias>
  --max-len <4096>                 --gpu-util <0.85>        --extra "<flags>"
  --verify                         --force                  --recreate
  --keep-others                    --autostart              --on / --off
  --prompt "<text>"                --lines <40>             --json`);
    return 0;
  }

  const engines = createEngineRegistry();
  const config = loadConfig(configPath);

  if (command === "init") {
    const envInfo = probeHostEnvironment();
    if (!options.workspace) {
      printOutput({
        status: "needs_input",
        command,
        configPath,
        data: {
          message: "首次初始化需要由用户指定存储目录（workspace），请向用户确认后传入 --workspace <dir>",
          detected: {
            os: envInfo.os,
            systemRamGB: envInfo.systemRamGB,
            gpus: envInfo.gpus,
            drives: envInfo.drives,
            proxy: envInfo.proxy,
            wsl: envInfo.wsl,
            suggestedDefault: envInfo.platform === "win32"
              ? `${(envInfo.drives.slice().sort((a, b) => b.FreeGB - a.FreeGB)[0]?.Name || "C")}:\\llm-runtime`
              : path.join(os.homedir(), "llm-runtime"),
          },
        },
      }, asJson);
      return 0;
    }

    const workspaceDir = path.resolve(String(options.workspace));
    fs.mkdirSync(workspaceDir, { recursive: true });
    const ollamaModelsDir = options.ollamaModels
      ? path.resolve(String(options.ollamaModels))
      : path.join(workspaceDir, "ollama-models");
    fs.mkdirSync(ollamaModelsDir, { recursive: true });

    const saved = saveConfig({
      workspaceDir,
      mirror: options.mirror === "global" ? "global" : "cn",
      proxy: options.proxy !== undefined ? String(options.proxy) : envInfo.proxy,
      wsl: {
        distro: options.distro || envInfo.wsl?.distro || null,
        user: options.user || envInfo.wsl?.user || null,
      },
      engines: {
        ollama: { port: 11434, modelsDir: ollamaModelsDir },
        vllm: { port: 8000 },
        sglang: { port: 30000 },
      },
    }, configPath, { platform: envInfo.platform });

    printOutput({ status: "success", command, configPath, data: { initialized: true, config: saved } }, asJson);
    return 0;
  }

  const envInfo = probeHostEnvironment();

  if (command === "route") {
    const rec = routeEngine({
      platform: envInfo.platform,
      arch: envInfo.arch,
      vramMiB: envInfo.primaryVramMiB,
      intent: options.intent || positionals.join(" ") || "general",
    });
    const sizing = recommendForVram(envInfo.primaryVramMiB, {
      platform: envInfo.platform,
      arch: envInfo.arch,
      systemRamGB: envInfo.systemRamGB,
    });
    printOutput({ status: "success", command, configPath, data: { routing: rec, sizing, hardware: envInfo } }, asJson);
    return 0;
  }

  if (command === "doctor") {
    const targetIds = options.engine ? [String(options.engine)] : Object.keys(engines);
    for (const id of targetIds) {
      if (!engines[id]) {
        printOutput({ status: "error", command, error: `Unknown engine '${id}'. Available: ${Object.keys(engines).join(", ")}` }, asJson);
        return 1;
      }
    }
    const engineReports = {};
    for (const id of targetIds) {
      const adapter = engines[id];
      const baseUrl = resolveEngineUrl(adapter, config, options);
      engineReports[id] = await adapter.doctor({
        config,
        baseUrl,
        port: Number(options.port || config?.engines?.[id]?.port || adapter.defaultPort),
        distro: options.distro,
        user: options.user,
      });
    }
    const sizing = recommendForVram(envInfo.primaryVramMiB, {
      platform: envInfo.platform,
      arch: envInfo.arch,
      systemRamGB: envInfo.systemRamGB,
    });
    const routing = routeEngine({
      platform: envInfo.platform,
      arch: envInfo.arch,
      vramMiB: envInfo.primaryVramMiB,
      intent: options.intent || "general",
    });
    printOutput({
      status: "success",
      command,
      configPath,
      data: {
        initialized: Boolean(config),
        config,
        hardware: envInfo,
        sizing,
        routing,
        engines: engineReports,
      },
    }, asJson);
    return 0;
  }

  // Commands below may target a specific engine or auto-pick the active/default one
  let engineId = options.engine ? String(options.engine) : null;
  if (engineId && !engines[engineId]) {
    printOutput({ status: "error", command, error: `Unknown engine '${engineId}'. Available: ${Object.keys(engines).join(", ")}` }, asJson);
    return 1;
  }

  if (command === "status" && !engineId) {
    const statuses = {};
    for (const [id, adapter] of Object.entries(engines)) {
      const baseUrl = resolveEngineUrl(adapter, config, {});
      statuses[id] = {
        baseUrl,
        ...(await adapter.probe(baseUrl)),
      };
    }
    printOutput({
      status: "success",
      command,
      configPath,
      data: {
        initialized: Boolean(config),
        gpus: envInfo.gpus,
        engines: statuses,
      },
    }, asJson);
    return 0;
  }

  // Require explicit user init for mutating lifecycle commands when config does not exist yet.
  if (["install", "update", "deploy", "switch", "start"].includes(command) && !config) {
    printOutput({
      status: "error",
      command,
      configPath,
      needsInit: true,
      error: `尚未初始化用户存储配置 (${configPath})。请先询问用户希望存放模型与运行时的目录，然后执行: node router.mjs init --workspace <用户指定目录>`,
    }, asJson);
    return 2;
  }

  if (!engineId) {
    // Auto-detect currently running engine for read/test/stop, or fall back to routed recommendation.
    for (const [id, adapter] of Object.entries(engines)) {
      const url = resolveEngineUrl(adapter, config, options);
      const ep = await adapter.probe(url);
      if (ep.healthy) {
        engineId = id;
        break;
      }
    }
    if (!engineId) {
      engineId = routeEngine({
        platform: envInfo.platform,
        arch: envInfo.arch,
        vramMiB: envInfo.primaryVramMiB,
        intent: options.intent || "general",
      }).recommended;
    }
  }

  const adapter = engines[engineId];
  const baseUrl = resolveEngineUrl(adapter, config, options);
  const ctx = {
    config,
    baseUrl,
    port: Number(options.port || config?.engines?.[engineId]?.port || adapter.defaultPort),
    distro: options.distro || config?.wsl?.distro,
    user: options.user || config?.wsl?.user,
    proxy: options.proxy || config?.proxy,
  };

  if (command === "install" || command === "update") {
    const data = await adapter.installOrUpdate(ctx, { mode: command });
    const status = data.unsupported ? "unsupported" : data.ok ? "success" : "error";
    printOutput({ status, command, engine: engineId, baseUrl, data, error: data.error }, asJson);
    return data.unsupported ? 2 : data.ok ? 0 : 1;
  }

  if (command === "status") {
    const [endpoint, gpu] = await Promise.all([adapter.probe(baseUrl), adapter.gpuStatus(ctx)]);
    printOutput({ status: "success", command, engine: engineId, baseUrl, data: { endpoint, gpu } }, asJson);
    return 0;
  }

  if (command === "models") {
    const [endpoint, cached] = await Promise.all([adapter.probe(baseUrl), adapter.listCachedModels(ctx)]);
    printOutput({ status: "success", command, engine: engineId, baseUrl, data: { served: endpoint.models, cached } }, asJson);
    return 0;
  }

  if (command === "test") {
    const data = await adapter.smokeTest(baseUrl, options);
    const status = data.ok ? "success" : "error";
    printOutput({ status, command, engine: engineId, baseUrl, data, error: data.error }, asJson);
    return data.ok ? 0 : 1;
  }

  if (command === "deploy" || command === "switch") {
    const data = await deployModel(engineId, engines, ctx, options, { envInfo });
    const status = data.unsupported ? "unsupported" : data.ok ? "success" : "error";
    printOutput({ status, command, engine: engineId, baseUrl, data, error: data.error }, asJson);
    return data.unsupported ? 2 : data.ok ? 0 : 1;
  }

  if (["start", "stop", "logs", "autostart"].includes(command)) {
    const data = await adapter[command](ctx, { ...options, positional: positionals[0] });
    const status = data.unsupported ? "unsupported" : data.ok ? "success" : "error";
    printOutput({ status, command, engine: engineId, baseUrl, data, error: data.error }, asJson);
    return data.unsupported ? 2 : data.ok ? 0 : 1;
  }

  printOutput({ status: "error", command, engine: engineId, error: `Unknown command: ${command}` }, asJson);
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
