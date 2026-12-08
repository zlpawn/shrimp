// 用户级配置：~/.shrimp/skills/leo-fe-transcoder/（测试时用 FE_TRANSCODER_HOME 覆盖）
// skill 目录重装或同步时会被覆盖，这个目录不会。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const CONFIG_VERSION = "1.0.0";

export function homeDir() {
  return process.env.FE_TRANSCODER_HOME || path.join(os.homedir(), ".shrimp", "skills", "leo-fe-transcoder");
}

export const fileOf = (name) => path.join(homeDir(), name);

export function expandHome(p) {
  if (typeof p !== "string" || !p) return p;
  if (p === "~") return os.homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) return path.join(os.homedir(), p.slice(2));
  return p;
}

export function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw err;
  }
}

export function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

export const configExists = () => fs.existsSync(fileOf("config.json"));

export function readConfig() {
  const cfg = readJson(fileOf("config.json")) || {};
  return { version: CONFIG_VERSION, anchors: {}, docs: {}, projects: {}, ...cfg };
}

// 支持点号路径：anchors.docs_root=/path；值为 null 时写入 null
function setPath(obj, dotted, value) {
  const keys = dotted.split(".");
  let cur = obj;
  for (const k of keys.slice(0, -1)) {
    if (cur[k] == null || typeof cur[k] !== "object") cur[k] = {};
    cur = cur[k];
  }
  cur[keys.at(-1)] = value;
}

export function updateConfig(pairs) {
  const now = new Date().toISOString();
  const cfg = readConfig();
  for (const [key, raw] of pairs) {
    let value = raw;
    if (raw === "null") value = null;
    else if (/^[[{]/.test(raw)) {
      try {
        value = JSON.parse(raw);
      } catch {
        value = raw;
      }
    }
    setPath(cfg, key, value);
  }
  cfg.created_at ||= now;
  cfg.updated_at = now;
  writeJson(fileOf("config.json"), cfg);
  return cfg;
}
