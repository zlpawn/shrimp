/**
 * 全局配置（平台无关）：记录默认 provider 与每个 provider 的默认启动参数。
 *
 * 结构：
 *   {
 *     "defaultProvider": "radeon",
 *     "providers": {
 *       "radeon": { "env": "...", "podType": "...", "resourceTemplate": "..." }
 *     }
 *   }
 */

import { globalConfigFile, readJson, writePrivateJson } from "./paths.mjs";

export const configFile = globalConfigFile;

export function loadConfig() {
  return readJson(globalConfigFile(), {});
}

export function saveConfig(config) {
  writePrivateJson(globalConfigFile(), config);
  return config;
}

/**
 * 点对点更新顶层字段，未提供（undefined/null/空串）的保持原样。
 * 用于记录各类路径等零散配置，例如 { lanternPath }。
 */
export function updateConfig(patch) {
  const config = loadConfig();
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || value === null || value === "") continue;
    config[key] = value;
  }
  return saveConfig(config);
}

export function getDefaultProviderId(fallbackId) {
  return loadConfig().defaultProvider || fallbackId;
}

export function setDefaultProviderId(id) {
  const config = loadConfig();
  config.defaultProvider = id;
  return saveConfig(config);
}

/** 某个 provider 的默认启动参数 */
export function getProviderDefaults(providerId) {
  const config = loadConfig();
  return (config.providers && config.providers[providerId]) || {};
}

export function setProviderDefaults(providerId, patch) {
  const config = loadConfig();
  config.providers = config.providers || {};
  const current = config.providers[providerId] || {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || value === null || value === "") continue;
    current[key] = value;
  }
  config.providers[providerId] = current;
  saveConfig(config);
  return current;
}
