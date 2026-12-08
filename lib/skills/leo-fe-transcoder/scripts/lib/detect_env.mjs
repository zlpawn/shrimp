// 探测 JDK 与 Obsidian 知识库的候选路径，首次配置时给用户确认，不用用户自己去找。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const home = os.homedir();
const isWin = process.platform === "win32";

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

const realOrSelf = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
};

// 有 bin/java 和 release 文件才算 JDK；release 里读版本号
function inspectJdk(dir) {
  if (!dir) return null;
  const java = path.join(dir, "bin", isWin ? "java.exe" : "java");
  const release = path.join(dir, "release");
  if (!fs.existsSync(java) || !fs.existsSync(release)) return null;
  const m = fs.readFileSync(release, "utf8").match(/^JAVA_VERSION="?([^"\n]+)"?/m);
  return { version: m ? m[1] : null };
}

function javaOnPath() {
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    const bin = path.join(dir, isWin ? "java.exe" : "java");
    if (fs.existsSync(bin)) return path.dirname(path.dirname(realOrSelf(bin)));
  }
  return null;
}

function macJavaHome() {
  if (process.platform !== "darwin" || !fs.existsSync("/usr/libexec/java_home")) return null;
  const r = spawnSync("/usr/libexec/java_home", { encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

const expand = (p) => (typeof p === "string" && p.startsWith("~") ? path.join(home, p.slice(1)) : p);

function dedupe(list) {
  const seen = new Set();
  return list.filter((c) => {
    const key = realOrSelf(c.path);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function detectJdks() {
  const sdkman = path.join(process.env.SDKMAN_DIR || path.join(home, ".sdkman"), "candidates", "java", "current");
  const raw = [
    [process.env.JAVA_HOME, "环境变量 JAVA_HOME"],
    [sdkman, "SDKMAN 当前版本"],
    [javaOnPath(), "PATH 里的 java"],
    [macJavaHome(), "/usr/libexec/java_home"],
  ];
  const found = [];
  for (const [p, source] of raw) {
    const dir = expand(p);
    const info = inspectJdk(dir);
    if (info) found.push({ path: dir, source, version: info.version });
  }
  return dedupe(found);
}

function obsidianConfigFiles() {
  if (process.platform === "darwin") return [path.join(home, "Library", "Application Support", "obsidian", "obsidian.json")];
  if (isWin) return [path.join(process.env.APPDATA || path.join(home, "AppData", "Roaming"), "obsidian", "obsidian.json")];
  return [
    path.join(process.env.XDG_CONFIG_HOME || path.join(home, ".config"), "obsidian", "obsidian.json"),
    path.join(home, ".var", "app", "md.obsidian.Obsidian", "config", "obsidian", "obsidian.json"),
    path.join(home, "snap", "obsidian", "current", ".config", "obsidian", "obsidian.json"),
  ];
}

// Obsidian 自己在 obsidian.json 里记着打开过的知识库；有 .obsidian 目录才算有效
export function detectVaults() {
  const found = [];
  for (const file of obsidianConfigFiles()) {
    const vaults = readJsonSafe(file)?.vaults || {};
    for (const v of Object.values(vaults)) {
      if (!v?.path || !fs.existsSync(path.join(v.path, ".obsidian"))) continue;
      found.push({ path: v.path, source: "Obsidian 的知识库列表", open: Boolean(v.open), lastOpened: v.ts ? new Date(v.ts).toISOString().slice(0, 10) : null });
    }
  }
  found.sort((a, b) => Number(b.open) - Number(a.open) || String(b.lastOpened).localeCompare(String(a.lastOpened)));
  return dedupe(found);
}

export function detectEnv() {
  return { java_sdk_root: detectJdks(), obsidian_vault_root: detectVaults() };
}
