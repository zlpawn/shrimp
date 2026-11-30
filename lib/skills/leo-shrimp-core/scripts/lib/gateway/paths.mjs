import fs from "node:fs";
import path from "node:path";

/** Config discovery for the server process; env overrides everything. */
export function resolveServerPaths(env = process.env) {
  const dataDir = env.SHRIMP_DATA_DIR || env.GATEWAY_DATA_DIR || process.cwd();
  const configPath = env.SHRIMP_CONFIG_FILE || env.GATEWAY_CONFIG_FILE || path.join(dataDir, "gateway.config.json");
  const secretsPath = env.SHRIMP_SECRETS_FILE || env.GATEWAY_SECRETS_FILE || path.join(path.dirname(configPath), "gateway.secrets.json");
  return {
    dataDir,
    configPath,
    secretsPath,
    logFile: env.SHRIMP_LOG_FILE || env.LOG_FILE || path.join(dataDir, "gateway.log"),
  };
}

export function logPath(env = process.env) {
  return resolveServerPaths(env).logFile;
}

export function ensureLogDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  return filePath;
}
