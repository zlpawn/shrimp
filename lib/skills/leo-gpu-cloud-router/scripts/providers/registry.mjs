/**
 * Provider 注册表。
 *
 * 新增平台：写一个 providers/<id>/index.mjs 导出 provider 对象，
 * 在这里 register 一行即可。router 不认平台硬编码，只认 core/provider.mjs 的契约。
 *
 * 当前已注册：radeon（AMD Radeon Cloud）。
 * 规划中（未实现，仅占位说明，见 references/routing-matrix.md）：
 *   runpod / modal / vast / autodl
 */

import { validateProvider } from "../core/provider.mjs";
import radeon from "./radeon/index.mjs";

const registry = new Map();

export function register(provider) {
  const problems = validateProvider(provider);
  if (problems.length) {
    throw new Error(`provider ${provider?.id || "<unknown>"} 不符合契约：${problems.join("；")}`);
  }
  registry.set(provider.id, provider);
  return provider;
}

export function list() {
  return [...registry.values()];
}

export function ids() {
  return [...registry.keys()];
}

export function get(id) {
  const provider = registry.get(id);
  if (!provider) {
    throw new Error(`未知 provider ${id}。已注册：${ids().join(", ") || "（无）"}`);
  }
  return provider;
}

export function has(id) {
  return registry.has(id);
}

/** 按能力筛选 provider，供 router 选型 */
export function filterByCapability(predicate) {
  return list().filter((provider) => {
    try {
      return predicate(provider.capabilities, provider);
    } catch {
      return false;
    }
  });
}

register(radeon);
