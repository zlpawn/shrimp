import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const SERVICE_ID = "shrimp";
export const DEFAULT_PORT = 8787;
export const DEFAULT_DATA_DIR = path.join(os.homedir(), ".shrimp");

/**
 * Data directory resolution, most explicit first:
 *   1. --data-dir
 *   2. SHRIMP_DATA_DIR / GATEWAY_DATA_DIR
 *   3. cwd when it already holds gateway.config.json (running inside a project)
 *   4. ~/.shrimp
 */
export function resolveDataDir({ flag, env = process.env, cwd = process.cwd() } = {}) {
  if (flag) return path.resolve(flag);
  const fromEnv = env.SHRIMP_DATA_DIR || env.GATEWAY_DATA_DIR;
  if (fromEnv) return path.resolve(fromEnv);
  if (fs.existsSync(path.join(cwd, "gateway.config.json"))) return cwd;
  return DEFAULT_DATA_DIR;
}

export function resolveFilePaths({ dataDir, configFile, secretsFile } = {}) {
  const configPath = path.isAbsolute(configFile || "")
    ? configFile
    : path.join(dataDir, configFile || "gateway.config.json");
  const secretsPath = path.isAbsolute(secretsFile || "")
    ? secretsFile
    : path.join(dataDir, secretsFile || "gateway.secrets.json");
  return {
    dataDir,
    configPath,
    secretsPath,
    envPath: path.join(dataDir, ".env"),
    pidPath: path.join(dataDir, "gateway.pid.json"),
    logPath: path.join(dataDir, "gateway.log"),
    stdoutPath: path.join(dataDir, "gateway.stdout.log"),
    stderrPath: path.join(dataDir, "gateway.stderr.log"),
  };
}
