/**
 * 运行时状态目录 —— 固定位置，不做任何环境变量覆盖。
 *
 *   ~/.shrimp/skills/leo-gpu-cloud-router/
 *     config.json              默认 provider、各 provider 默认参数、工具路径
 *     providers/<id>/...       各 provider 自己的凭证、租约、流水
 *
 * 为什么不做覆盖开关：多一个环境变量就多一个"配错了没人看见"的地方。
 * 需要调整的配置（如第三方工具路径）一律写进 config.json，可见、可改、可追溯。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const SKILL_SLUG = "leo-gpu-cloud-router";

export function stateDir() {
  return path.join(os.homedir(), ".shrimp", "skills", SKILL_SLUG);
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function statePath(...parts) {
  return path.join(stateDir(), ...parts);
}

/** 某个 provider 的私有状态目录 */
export function providerDir(providerId) {
  if (!providerId) throw new Error("providerDir 需要一个 provider id");
  return statePath("providers", providerId);
}

export function providerPath(providerId, ...parts) {
  return path.join(providerDir(providerId), ...parts);
}

/** 全局配置（记录默认 provider 与各类路径） */
export const globalConfigFile = () => statePath("config.json");

export function writePrivateJson(file, payload) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, "w", 0o600);
  try {
    fs.writeFileSync(fd, JSON.stringify(payload, null, 2) + "\n", "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
  return file;
}

export function readJson(file, fallback = {}) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    if (err?.code === "ENOENT") return fallback;
    throw new Error(`${file} 不是合法 JSON（${err.message}），文件没有被改动。`);
  }
}

export function exists(file) {
  try {
    fs.accessSync(file);
    return true;
  } catch {
    return false;
  }
}

export function appendNdjson(file, entry) {
  ensureDir(path.dirname(file));
  fs.appendFileSync(file, JSON.stringify(entry) + "\n");
}
