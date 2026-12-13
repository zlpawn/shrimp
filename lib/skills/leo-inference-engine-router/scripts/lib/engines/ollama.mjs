import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { httpRequest, probeOpenAiEndpoint, runSmokeTest } from "../http.mjs";
import { parseNvidiaSmiCsv } from "../sizing.mjs";
import { defaultRunSync } from "./wsl_python.mjs";

export function parseOllamaList(output = "") {
  const lines = String(output).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const models = [];
  for (const line of lines) {
    if (/^NAME\s+ID\s+SIZE/i.test(line)) continue;
    const parts = line.split(/\s{2,}/);
    if (parts.length >= 3) {
      models.push({ source: "ollama", model: parts[0], id: parts[1], size: parts[2] });
    }
  }
  return models;
}

export function createOllamaAdapter({
  runSync = defaultRunSync,
  homeDir = os.homedir(),
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const defaultPort = 11434;

  function resolveOllamaBin(ctx = {}) {
    if (platform === "win32") {
      const localAppData = process.env.LOCALAPPDATA || path.join(homeDir, "AppData", "Local");
      const programFiles = process.env.ProgramFiles || path.join(process.env.SystemDrive || "C:", "Program Files");
      const candidates = [
        ctx.config?.workspaceDir ? path.join(ctx.config.workspaceDir, "ollama", "ollama.exe") : null,
        path.join(localAppData, "Programs", "Ollama", "ollama.exe"),
        path.join(programFiles, "Ollama", "ollama.exe"),
      ].filter(Boolean);
      const hit = candidates.find((p) => fs.existsSync(p));
      return hit || "ollama.exe";
    }
    return "ollama";
  }

  function buildEnv(ctx = {}) {
    const modelsDir = ctx.config?.engines?.ollama?.modelsDir;
    const env = { ...process.env };
    if (modelsDir) env.OLLAMA_MODELS = modelsDir;
    if (ctx.port) env.OLLAMA_HOST = `127.0.0.1:${ctx.port}`;
    return env;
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

  return {
    id: "ollama",
    defaultPort,
    defaultModel: "qwen2.5:1.5b",
    supportsMultiModel: true,
    usesRawModelName: true,
    healthPath: "/api/version",
    supports: ["win32", "darwin", "linux"],

    async gpuStatus() {
      return probeGpu();
    },

    async doctor(ctx = {}) {
      const bin = resolveOllamaBin(ctx);
      const verRes = runSync(bin, ["--version"], { env: buildEnv(ctx) });
      const installed = verRes.status === 0;
      const version = installed ? verRes.stdout.trim() : null;
      const gpu = await probeGpu();
      const ep = await probeOpenAiEndpoint(ctx.baseUrl || `http://localhost:${defaultPort}`, { healthPath: "/api/version" });

      return {
        engine: "ollama",
        os: `${platform}/${arch}`,
        mode: `${platform}-native`,
        installed,
        version,
        ready: installed,
        running: ep.healthy,
        gpus: gpu.gpus,
        checks: {
          binary: bin,
          modelsDir: ctx.config?.engines?.ollama?.modelsDir || process.env.OLLAMA_MODELS || null,
          port: Number(ctx.port || defaultPort),
        },
      };
    },

    async installOrUpdate(ctx = {}, { mode = "install" } = {}) {
      const modelsDir = ctx.config?.engines?.ollama?.modelsDir;
      if (modelsDir) fs.mkdirSync(modelsDir, { recursive: true });

      if (platform === "win32") {
        if (modelsDir) {
          runSync("powershell.exe", [
            "-NoProfile",
            "-Command",
            `[Environment]::SetEnvironmentVariable('OLLAMA_MODELS', '${modelsDir.replace(/'/g, "''")}', 'User')`,
          ]);
        }
        const proxy = ctx.proxy || ctx.config?.proxy;
        const installDir = ctx.config?.workspaceDir ? path.join(ctx.config.workspaceDir, "ollama") : "";
        if (proxy && mode === "install") {
          const setupExe = path.join(os.tmpdir(), "OllamaSetup.exe");
          const dl = runSync("curl.exe", ["-C", "-", "-L", "--retry", "3", "-x", proxy, "-o", setupExe, "https://ollama.com/download/OllamaSetup.exe", "-s", "-S"], { timeoutMs: 600000 });
          if (dl.status === 0 && fs.existsSync(setupExe)) {
            const dirArg = installDir ? `,'/DIR=${installDir.replace(/'/g, "''")}'` : "";
            const inst = runSync("powershell.exe", [
              "-NoProfile",
              "-Command",
              `$s=Get-AuthenticodeSignature '${setupExe.replace(/'/g, "''")}'; if($s.Status -ne 'Valid' -or $s.SignerCertificate.Subject -notmatch 'Ollama'){throw 'Invalid OllamaSetup signature'}; Start-Process -FilePath '${setupExe.replace(/'/g, "''")}' -ArgumentList '/VERYSILENT','/NORESTART','/CURRENTUSER'${dirArg} -Wait`,
            ], { timeoutMs: 300000 });
            try { fs.unlinkSync(setupExe); } catch {}
            if (inst.status === 0) {
              const ver = runSync(resolveOllamaBin(ctx), ["--version"]);
              return { ok: ver.status === 0, output: (ver.stdout || "installed via OllamaSetup.exe").trim() };
            }
          }
        }
        const wingetCmd = mode === "update"
          ? ["upgrade", "-e", "--id", "Ollama.Ollama", "--accept-package-agreements", "--accept-source-agreements", "--silent"]
          : ["install", "-e", "--id", "Ollama.Ollama", "--accept-package-agreements", "--accept-source-agreements", "--silent"];
        const res = runSync("winget", wingetCmd, { timeoutMs: 600000 });
        return { ok: res.status === 0, output: (res.stdout + "\n" + res.stderr).trim() };
      }

      if (platform === "darwin") {
        const cmd = mode === "update" ? "brew upgrade ollama || brew upgrade --cask ollama" : "brew install ollama";
        const res = runSync("bash", ["-lc", cmd], { timeoutMs: 600000 });
        return { ok: res.status === 0, output: (res.stdout + "\n" + res.stderr).trim() };
      }

      const res = runSync("bash", ["-lc", "curl -fsSL https://ollama.com/install.sh | sh"], { timeoutMs: 600000 });
      return { ok: res.status === 0, output: (res.stdout + "\n" + res.stderr).trim() };
    },

    async start(ctx = {}, opts = {}) {
      const bin = resolveOllamaBin(ctx);
      const baseUrl = ctx.baseUrl || `http://localhost:${opts.port || defaultPort}`;
      const env = buildEnv(ctx);
      const ep = await probeOpenAiEndpoint(baseUrl, { healthPath: "/api/version" });

      if (!ep.healthy) {
        const logDir = ctx.config?.workspaceDir || path.join(homeDir, ".shrimp", "skills", "leo-inference-engine-router");
        fs.mkdirSync(logDir, { recursive: true });
        const logFile = path.join(logDir, "ollama-serve.log");

        if (platform === "win32") {
          // Clear any stale GUI tray instance that isn't serving :11434
          runSync("powershell.exe", [
            "-NoProfile",
            "-Command",
            "Get-Process ollama,'ollama app' -ErrorAction SilentlyContinue | Stop-Process -Force",
          ]);
          const modelsEnv = ctx.config?.engines?.ollama?.modelsDir || process.env.OLLAMA_MODELS || "";
          const hostEnv = `127.0.0.1:${Number(opts.port || ctx.port || defaultPort)}`;
          const psCmd = `$env:OLLAMA_HOST='${hostEnv}'; if ('${modelsEnv.replace(/'/g, "''")}') { $env:OLLAMA_MODELS='${modelsEnv.replace(/'/g, "''")}' }; & '${bin.replace(/'/g, "''")}' serve *>> '${logFile.replace(/'/g, "''")}'`;
          const b64 = Buffer.from(psCmd, "utf16le").toString("base64");
          const taskRes = runSync("powershell.exe", [
            "-NoProfile",
            "-Command",
            `$act=New-ScheduledTaskAction -Execute 'conhost.exe' -Argument '--headless powershell.exe -NoProfile -EncodedCommand ${b64}'; $set=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew; $prin=New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\\$env:USERNAME" -LogonType Interactive; Register-ScheduledTask -TaskName 'LeoInference-ollama' -Action $act -Settings $set -Principal $prin -Force | Out-Null; Start-ScheduledTask -TaskName 'LeoInference-ollama'`,
          ]);
          if (taskRes.status !== 0) {
            const outFd = fs.openSync(logFile, "a");
            const child = spawn(bin, ["serve"], { detached: true, windowsHide: true, stdio: ["ignore", outFd, outFd], env });
            child.unref();
          }
        } else {
          const outFd = fs.openSync(logFile, "a");
          const child = spawn(bin, ["serve"], { detached: true, windowsHide: true, stdio: ["ignore", outFd, outFd], env });
          child.unref();
        }

        let started = false;
        for (let i = 0; i < 20; i += 1) {
          await new Promise((r) => setTimeout(r, 1000));
          try {
            const r = await httpRequest(`${baseUrl}/api/version`, { timeoutMs: 2000 });
            if (r.statusCode === 200) {
              started = true;
              break;
            }
          } catch {}
        }
        if (!started) {
          return { ok: false, output: `Ollama serve did not become healthy at ${baseUrl}/api/version` };
        }
      }

      if (opts.model) {
        const pullRes = runSync(bin, ["pull", String(opts.model)], { env, timeoutMs: (opts.timeoutSec || 900) * 1000 });
        if (pullRes.status !== 0) {
          return { ok: false, output: (pullRes.stdout + "\n" + pullRes.stderr).trim() };
        }
        // Warm up model into memory/VRAM with minimal token generation
        await httpRequest(`${baseUrl}/api/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model: opts.model, prompt: "", keep_alive: "10m" }),
          timeoutMs: 120000,
        }).catch(() => {});
      }

      return { ok: true, output: `Ollama ready at ${baseUrl}/v1${opts.model ? ` (model=${opts.model})` : ""}` };
    },

    async stop(ctx = {}) {
      if (platform === "win32") {
        runSync("powershell.exe", [
          "-NoProfile",
          "-Command",
          "$t=Get-ScheduledTask -TaskName 'LeoInference-ollama' -ErrorAction SilentlyContinue; if($t -and $t.State -eq 'Running'){Stop-ScheduledTask -TaskName 'LeoInference-ollama' -ErrorAction SilentlyContinue}; Get-Process ollama,'ollama app' -ErrorAction SilentlyContinue | Stop-Process -Force",
        ]);
      } else {
        runSync("bash", ["-lc", "pkill -f '[o]llama serve' || true"]);
      }
      return { ok: true, output: "stopped" };
    },

    async logs(ctx = {}, opts = {}) {
      const lines = Number(opts.lines) || 40;
      const logDir = ctx.config?.workspaceDir || path.join(homeDir, ".shrimp", "skills", "leo-inference-engine-router");
      const candidates = [
        path.join(logDir, "ollama-serve.log"),
        path.join(process.env.LOCALAPPDATA || path.join(homeDir, "AppData", "Local"), "Ollama", "server.log"),
        path.join(homeDir, ".ollama", "logs", "server.log"),
      ];
      const hit = candidates.find((p) => fs.existsSync(p));
      if (!hit) return { ok: false, output: "No Ollama log file found." };
      const content = fs.readFileSync(hit, "utf8").split(/\r?\n/).slice(-lines).join("\n");
      return { ok: true, output: content };
    },

    async listCachedModels(ctx = {}) {
      const bin = resolveOllamaBin(ctx);
      const res = runSync(bin, ["list"], { env: buildEnv(ctx) });
      if (res.status !== 0) return [];
      return parseOllamaList(res.stdout);
    },

    async probe(baseUrl) {
      return probeOpenAiEndpoint(baseUrl, { healthPath: "/api/version" });
    },

    async smokeTest(baseUrl, opts = {}) {
      return runSmokeTest(baseUrl, { ...opts, healthPath: "/api/version" });
    },
  };
}
