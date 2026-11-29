/**
 * 纯逻辑单测：参数解析、JSON 双流解析、脱敏、路径。
 * 与 router.test.mjs 互补：这里测 core 层，那里测路由层。
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { Command } from "../scripts/core/args.mjs";
import { parseJsonLoose, payload, errorMessage } from "../scripts/providers/radeon/rcc.mjs";
import { redact } from "../scripts/providers/radeon/console.mjs";
import { stateDir, providerPath } from "../scripts/core/paths.mjs";

test("参数解析：布尔、带值、等号、no- 前缀、位置参数", () => {
  const ctx = new Command(["up", "--env", "vLLM · Stable", "--use-pvc", "--json", "--interval=7", "--no-ssh", "extra"]);
  assert.equal(ctx.commandName, "up");
  assert.deepEqual(ctx.positional, ["extra"]);
  assert.equal(ctx.flags.env, "vLLM · Stable");
  assert.equal(ctx.flags["use-pvc"], true);
  assert.equal(ctx.flags.ssh, false);
  assert.equal(ctx.flags.interval, 7);
  assert.equal(ctx.json, true);
});

test("参数解析：-- 之后原样透传", () => {
  const ctx = new Command(["exec", "--", "rocm-smi", "--json"]);
  assert.deepEqual(ctx.positional, ["rocm-smi", "--json"]);
  assert.equal(ctx.json, false);
});

test("site 默认 cn，--site global 生效", () => {
  assert.equal(new Command(["doctor"]).site, "cn");
  assert.equal(new Command(["doctor", "--site", "global"]).site, "global");
});

test("parseJsonLoose 取最后一个非事件对象", () => {
  const text = '{"type":"event","stage":"x"}\n{"command":"status","data":{"credits":5}}';
  assert.deepEqual(parseJsonLoose(text).data.credits, 5);
});

test("parseJsonLoose 跳过不完整片段", () => {
  assert.deepEqual(parseJsonLoose('warn: {oops\n{"ok":true}'), { ok: true });
});

test("payload 优先取 data 契约字段", () => {
  assert.deepEqual(payload({ data: { data: { credits: 3 } } }), { credits: 3 });
  assert.deepEqual(payload({ data: { credits: 3 } }), { credits: 3 });
});

test("errorMessage 从 rcc 错误结构取原因", () => {
  assert.equal(errorMessage({ code: 2, data: { error: { message: "not logged in" } } }), "not logged in");
  assert.match(errorMessage({ code: 1, data: {}, stderr: '{"error":{"message":"boom"}}' }), /boom/);
});

test("redact 抹掉密钥字段", () => {
  const out = redact({ api_key: "sk-abc", nested: { api_token: "x", keep: 1 }, list: [{ password: "p" }] });
  assert.equal(out.api_key, "<redacted>");
  assert.equal(out.nested.api_token, "<redacted>");
  assert.equal(out.nested.keep, 1);
  assert.equal(out.list[0].password, "<redacted>");
});

test("状态目录固定在家目录下，按 provider 隔离", () => {
  assert.match(stateDir(), /\.shrimp[/\\]skills[/\\]leo-gpu-cloud-router$/);
  assert.match(providerPath("radeon", "cookies.json"), /leo-gpu-cloud-router[/\\]providers[/\\]radeon[/\\]cookies\.json$/);
});

test("resolveEndpoint 兼容 rcc 的 model 与控制台的 api_model", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { resolveEndpoint } = await import("../scripts/core/endpoint.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "leo-endpoint-"));

  // rcc credentials --output-file 的形态
  const fromRcc = path.join(dir, "rcc.json");
  fs.writeFileSync(fromRcc, JSON.stringify({
    api_base_url: "https://jupyter.example.com/inference/abc/v1",
    api_key: "sk-live",
    model: "Qwen3-8B",
    instance_id: "abc",
  }));
  const a = resolveEndpoint({ file: fromRcc });
  assert.equal(a.model, "Qwen3-8B");
  assert.equal(a.apiKey, "sk-live");

  // 控制台 wait 落盘的形态
  const fromConsole = path.join(dir, "console.json");
  fs.writeFileSync(fromConsole, JSON.stringify({
    api_base_url: "https://jupyter.example.com/inference/def/v1",
    api_key: "sk-live2",
    api_model: "MiniCPM5-2B",
  }));
  const b = resolveEndpoint({ file: fromConsole });
  assert.equal(b.model, "MiniCPM5-2B");

  // CLI 显式参数优先于文件
  const c = resolveEndpoint({ file: fromConsole, model: "override", apiKey: "sk-cli" });
  assert.equal(c.model, "override");
  assert.equal(c.apiKey, "sk-cli");

  fs.rmSync(dir, { recursive: true, force: true });
});
