import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const SKILL_NAME = "leo-inference-engine-router";

export function getConfigPath(homeDir = os.homedir()) {
  if (process.env.LEO_INFERENCE_CONFIG) {
    return path.resolve(process.env.LEO_INFERENCE_CONFIG);
  }
  return path.join(homeDir, ".shrimp", "skills", SKILL_NAME, "config.json");
}

export function normalizeConfig(raw = {}, { platform = process.platform } = {}) {
  const workspaceDir = raw.workspaceDir ? path.resolve(String(raw.workspaceDir)) : null;
  const engines = raw.engines && typeof raw.engines === "object" ? raw.engines : {};
  const isWin = platform === "win32";
  const defaultVllmVenv = isWin
    ? "~/vllm-env"
    : workspaceDir
      ? path.join(workspaceDir, "venvs", "vllm")
      : "~/vllm-env";
  const defaultSglangVenv = isWin
    ? "~/sglang-env"
    : workspaceDir
      ? path.join(workspaceDir, "venvs", "sglang")
      : "~/sglang-env";

  return {
    version: 1,
    updatedAt: raw.updatedAt || null,
    workspaceDir,
    mirror: raw.mirror === "global" ? "global" : "cn",
    proxy: raw.proxy ? String(raw.proxy).trim() : null,
    wsl: {
      distro: raw.wsl?.distro ? String(raw.wsl.distro).trim() : null,
      user: raw.wsl?.user ? String(raw.wsl.user).trim() : null,
    },
    engines: {
      ollama: {
        port: Number(engines.ollama?.port) || 11434,
        modelsDir: engines.ollama?.modelsDir
          ? path.resolve(String(engines.ollama.modelsDir))
          : workspaceDir
            ? path.join(workspaceDir, "ollama-models")
            : null,
      },
      vllm: {
        port: Number(engines.vllm?.port) || 8000,
        venv: engines.vllm?.venv ? String(engines.vllm.venv) : defaultVllmVenv,
      },
      sglang: {
        port: Number(engines.sglang?.port) || 30000,
        venv: engines.sglang?.venv ? String(engines.sglang.venv) : defaultSglangVenv,
      },
    },
  };
}

export function loadConfig(configPath = getConfigPath(), opts = {}) {
  if (!fs.existsSync(configPath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, ""));
    return normalizeConfig(raw, opts);
  } catch (err) {
    throw new Error(`Invalid config file at ${configPath}: ${err.message}`);
  }
}

export function saveConfig(config, configPath = getConfigPath(), opts = {}) {
  const normalized = normalizeConfig({ ...config, updatedAt: new Date().toISOString() }, opts);
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(configPath, `${JSON.stringify(normalized, null, 2)}\n`, "utf8");
  return normalized;
}
