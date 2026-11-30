import fs from "node:fs";
import { resolveDataDir, resolveFilePaths } from "../config/paths.mjs";
import { loadWorkspace } from "../config/workspace.mjs";

/** Load `.env` from the data dir without overriding real environment values. */
export function loadDotEnv(envPath, env = process.env) {
  if (!fs.existsSync(envPath)) return;
  const text = fs.readFileSync(envPath, "utf8");
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!match) continue;
    const [, key, raw] = match;
    if (env[key] !== undefined) continue;
    env[key] = raw.replace(/^(['"])(.*)\1$/, "$2");
  }
}

/**
 * Command context: resolved paths + a workspace loader. Commands receive this
 * and never resolve paths themselves, so --data-dir/--config-file work uniformly.
 */
export function createContext({ globals, env = process.env, cwd = process.cwd() }) {
  const dataDir = resolveDataDir({ flag: globals.dataDir, env, cwd });
  const paths = resolveFilePaths({ dataDir, configFile: globals.configFile, secretsFile: globals.secretsFile });
  loadDotEnv(paths.envPath, env);
  return { dataDir, paths, env, cwd, openWorkspace: () => loadWorkspace(paths) };
}
