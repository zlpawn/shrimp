import os from "node:os";
import path from "node:path";
import https from "node:https";
import { execFileSync, spawn } from "node:child_process";

let cachedUvBinDir = null;

/**
 * Build PATH including ~/.local/bin, ~/.cargo/bin, and `uv tool dir --bin` (cached).
 */
export function getCommandEnv(extraEnv = {}) {
  const home = os.homedir();
  const sep = process.platform === "win32" ? ";" : ":";
  const extraBins = [
    path.join(home, ".local", "bin"),
    path.join(home, ".cargo", "bin"),
  ];
  if (cachedUvBinDir) {
    extraBins.unshift(cachedUvBinDir);
  }
  const currentPath = process.env.PATH || "";
  const mergedPath = [...new Set([...extraBins, ...currentPath.split(sep).filter(Boolean)])].join(sep);

  return {
    ...process.env,
    ...extraEnv,
    PATH: mergedPath,
  };
}

export function runCmd(cmd, args = [], { timeoutMs = 10000, env = {}, cwd = undefined } = {}) {
  try {
    const out = execFileSync(cmd, args, {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: timeoutMs,
      env: getCommandEnv(env),
      cwd,
    });
    return { ok: true, code: 0, stdout: out.trim(), stderr: "" };
  } catch (err) {
    return {
      ok: false,
      code: typeof err.status === "number" ? err.status : 1,
      stdout: (err.stdout || "").toString().trim(),
      stderr: (err.stderr || "").toString().trim(),
      error: err.message,
    };
  }
}

export function runCmdAsync(cmd, args = [], { timeoutMs = 0, env = {}, cwd = undefined } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: getCommandEnv(env),
      cwd,
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let timer = null;

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
      }, timeoutMs);
    }

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf-8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf-8");
    });

    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      resolve({ ok: false, code: 1, stdout: stdout.trim(), stderr: stderr.trim(), error: err.message });
    });

    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolve({
        ok: code === 0 && !timedOut,
        code: code ?? 1,
        timedOut,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        error: timedOut ? `Command timed out after ${timeoutMs}ms` : undefined,
      });
    });
  });
}

export function getUvBinDir() {
  if (cachedUvBinDir !== null) return cachedUvBinDir;
  const res = runCmd("uv", ["tool", "dir", "--bin"], { timeoutMs: 4000 });
  cachedUvBinDir = res.ok && res.stdout ? res.stdout.split(/\r?\n/)[0].trim() : "";
  return cachedUvBinDir;
}

export function probeUv() {
  const bin = findExecutable(["uv"]);
  if (!bin) return { installed: false, binPath: null, version: null, toolBinDir: null };
  const ver = runCmd(bin, ["--version"], { timeoutMs: 4000 });
  const toolBinDir = getUvBinDir();
  return {
    installed: true,
    binPath: bin,
    version: parseVersionToken(ver.stdout) || ver.stdout,
    toolBinDir: toolBinDir || null,
  };
}

export function findExecutable(candidates = []) {
  const list = Array.isArray(candidates) ? candidates : [candidates];
  const finder = process.platform === "win32" ? "where" : "which";
  const uvBin = getUvBinDir();

  for (const name of list) {
    if (uvBin) {
      const exeName = process.platform === "win32" && !name.endsWith(".exe") ? `${name}.exe` : name;
      const directPath = path.join(uvBin, exeName);
      const check = runCmd(finder, [directPath], 2000);
      if (check.ok && check.stdout) {
        return check.stdout.split(/\r?\n/)[0].trim();
      }
    }
    const res = runCmd(finder, [name], 2500);
    if (res.ok && res.stdout) {
      return res.stdout.split(/\r?\n/)[0].trim();
    }
  }
  return null;
}

export function parseUvToolList() {
  const res = runCmd("uv", ["tool", "list"], { timeoutMs: 5000 });
  if (!res.ok) return {};
  const tools = {};
  for (const line of res.stdout.split(/\r?\n/)) {
    const m = line.match(/^([a-zA-Z0-9._-]+)\s+v([0-9][^\s]*)/);
    if (m) {
      tools[m[1].toLowerCase()] = m[2];
    }
  }
  return tools;
}

export function parseVersionToken(raw) {
  if (!raw) return null;
  const m = String(raw).match(/(\d+\.\d+(?:\.\d+)?(?:[a-zA-Z0-9.-]*)?)/);
  return m ? m[1] : null;
}

export function compareVersions(a, b) {
  if (!a || !b) return null;
  const toNums = (v) =>
    String(v)
      .split(/[^0-9]+/)
      .filter(Boolean)
      .map((n) => Number.parseInt(n, 10));
  const pa = toNums(a);
  const pb = toNums(b);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const na = pa[i] ?? 0;
    const nb = pb[i] ?? 0;
    if (na < nb) return -1;
    if (na > nb) return 1;
  }
  return 0;
}

export function fetchPyPiLatestVersion(pkgName, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const req = https.get(
      `https://pypi.org/pypi/${encodeURIComponent(pkgName)}/json`,
      { timeout: timeoutMs },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          resolve({ ok: false, version: null, error: `HTTP ${res.statusCode}` });
          return;
        }
        let body = "";
        res.on("data", (d) => {
          body += d;
        });
        res.on("end", () => {
          try {
            const parsed = JSON.parse(body);
            resolve({ ok: true, version: parsed?.info?.version || null });
          } catch (err) {
            resolve({ ok: false, version: null, error: err.message });
          }
        });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      resolve({ ok: false, version: null, error: "timeout" });
    });
    req.on("error", (err) => {
      resolve({ ok: false, version: null, error: err.message });
    });
  });
}

export function detectHardware() {
  const platform = process.platform;
  const arch = process.arch;
  const nvidia = runCmd("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader"], {
    timeoutMs: 3000,
  });
  const hasCuda = nvidia.ok && Boolean(nvidia.stdout);
  const isAppleSilicon = platform === "darwin" && arch === "arm64";
  return {
    platform,
    arch,
    hasCuda,
    cudaGpus: hasCuda ? nvidia.stdout.split(/\r?\n/).filter(Boolean) : [],
    isAppleSilicon,
  };
}
