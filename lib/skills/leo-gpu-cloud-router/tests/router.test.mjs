/**
 * 路由层单测：provider 契约、注册表、能力选型、生命周期护栏。
 * 全部离线，不触网、不调用 rcc。
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { validateProvider, CapabilityError, CAPABILITY_KEYS } from "../scripts/core/provider.mjs";
import { decideAutoDown, estimateCost, AUTO_DOWN_MAX_HOURS } from "../scripts/core/lifecycle.mjs";
import * as registry from "../scripts/providers/registry.mjs";
import radeon from "../scripts/providers/radeon/index.mjs";

const baseCaps = Object.fromEntries(CAPABILITY_KEYS.map((k) => [k, true]));

function fakeProvider(overrides = {}) {
  const methods = [
    "detect", "status", "catalog", "up", "down", "finish",
    "ssh", "exec", "cp", "serveList", "serve", "deploy",
    "wait", "credentials", "probe", "chat", "models",
  ];
  const provider = { id: "fake", label: "Fake", capabilities: { ...baseCaps }, ...overrides };
  for (const m of methods) if (typeof provider[m] !== "function") provider[m] = async () => ({});
  return provider;
}

test("契约校验：完整 provider 通过", () => {
  assert.deepEqual(validateProvider(fakeProvider()), []);
});

test("契约校验：缺方法缺能力都要报出来", () => {
  const broken = { id: "x", label: "X", capabilities: { billing: "hourly" } };
  const problems = validateProvider(broken);
  assert.ok(problems.some((p) => p.includes("未实现方法 up")));
  assert.ok(problems.some((p) => p.includes("capabilities 缺少")));
});

test("radeon 实现符合契约", () => {
  assert.deepEqual(validateProvider(radeon), []);
  assert.equal(radeon.id, "radeon");
  assert.equal(radeon.capabilities.billing, "hourly");
  assert.equal(radeon.capabilities.creditsPerGpuHour, 1);
});

test("注册表：radeon 已注册，未知 id 抛错", () => {
  assert.ok(registry.has("radeon"));
  assert.deepEqual(registry.ids(), ["radeon"]);
  assert.throws(() => registry.get("nope"), /未知 provider/);
});

test("注册表：按能力筛选", () => {
  const sshCapable = registry.filterByCapability((caps) => caps.sshExec);
  assert.equal(sshCapable.length, 1);
  const none = registry.filterByCapability((caps) => caps.billing === "per-second");
  assert.equal(none.length, 0);
});

test("注册表：坏 provider 拒绝注册", () => {
  assert.throws(() => registry.register({ id: "bad", label: "Bad" }), /不符合契约/);
});

test("CapabilityError 携带 provider 与能力名", () => {
  const err = new CapabilityError("nope", { provider: "radeon", capability: "deployArbitraryWeights" });
  assert.equal(err.name, "CapabilityError");
  assert.equal(err.provider, "radeon");
  assert.equal(err.capability, "deployArbitraryWeights");
});

test("成本估算：hourly 按开始的小时向上取整", () => {
  const lease = { startedAt: new Date(Date.now() - 90 * 60 * 1000).toISOString() };
  const cost = estimateCost(lease, { billing: "hourly", ratePerGpuHour: 1 });
  assert.equal(cost.hours, 2);
  assert.equal(cost.credits, 2);
});

test("成本估算：per-second 保留小数", () => {
  const lease = { startedAt: new Date(Date.now() - 90 * 60 * 1000).toISOString() };
  const cost = estimateCost(lease, { billing: "per-second", ratePerGpuHour: 1 });
  assert.ok(cost.hours > 1.4 && cost.hours < 1.6);
});

test("成本估算：多卡按卡数倍增", () => {
  const lease = { startedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString() };
  const cost = estimateCost(lease, { gpus: 4, billing: "hourly", ratePerGpuHour: 2 });
  assert.equal(cost.credits, 8);
});

test("护栏常量与函数形态", () => {
  assert.ok(AUTO_DOWN_MAX_HOURS >= 1);
  assert.equal(typeof decideAutoDown, "function");
});

test("护栏：默认 finish 只询问，不直接销毁", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  // 用真实状态目录结构测试：把 lease 写进当前用户状态目录再清掉
  const { providerPath } = await import("../scripts/core/paths.mjs");
  const leaseFile = providerPath("radeon", "lease.json");
  const backup = fs.existsSync(leaseFile) ? fs.readFileSync(leaseFile, "utf8") : null;
  fs.mkdirSync(path.dirname(leaseFile), { recursive: true });
  fs.writeFileSync(
    leaseFile,
    JSON.stringify({ startedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(), kind: "instance" }),
  );

  const lifecycle = await import(`../scripts/core/lifecycle.mjs?cache=${Date.now()}`);

  // 默认：只询问
  const ask = lifecycle.decideAutoDown("radeon", { success: true });
  assert.equal(ask.action, "confirm");
  assert.ok(ask.question.includes("销毁"));
  assert.ok(ask.options.length >= 2, "应给出销毁/保留两个选项");
  assert.ok(ask.remainingMinutes > 0 && ask.remainingMinutes <= 60, "应告知本小时剩余分钟");

  // 显式 autoConfirm 才销毁
  const forced = lifecycle.decideAutoDown("radeon", { success: true, autoConfirm: true });
  assert.equal(forced.action, "destroy");

  // --keep 保留
  const kept = lifecycle.decideAutoDown("radeon", { success: true, keep: true });
  assert.equal(kept.action, "keep");

  // 任务失败不销毁
  const failed = lifecycle.decideAutoDown("radeon", { success: false });
  assert.equal(failed.action, "remind");

  // 还原
  if (backup === null) fs.rmSync(leaseFile, { force: true });
  else fs.writeFileSync(leaseFile, backup);
});

test("findLantern 只认配置与 PATH，不靠代码猜目录", async () => {
  const bridge = await import("../scripts/providers/radeon/bridge.mjs");
  // 简化后不再导出目录探测函数 —— 目录搜索由 agent 负责
  assert.equal(bridge.skillRoots, undefined);
  assert.equal(bridge.findSkillCli, undefined);
  assert.equal(typeof bridge.findLantern, "function");
  // 未配置时应返回 null 或 PATH 上的命令，不应抛错
  const found = bridge.findLantern();
  assert.ok(found === null || typeof found === "string");
});
