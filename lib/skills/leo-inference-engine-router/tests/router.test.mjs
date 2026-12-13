import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getConfigPath, loadConfig, normalizeConfig, saveConfig } from "../scripts/lib/config.mjs";
import { parseOllamaList } from "../scripts/lib/engines/ollama.mjs";
import { createPythonEngineAdapter, pickWslDistro } from "../scripts/lib/engines/wsl_python.mjs";
import { probeOpenAiEndpoint, runSmokeTest } from "../scripts/lib/http.mjs";
import { checkModelFit, parseNvidiaSmiCsv, recommendForVram, routeEngine } from "../scripts/lib/sizing.mjs";
import { createEngineRegistry, deployModel, main, parseCliArgs, parseDfOutput, parseScutilProxy, probeHostEnvironment } from "../scripts/router.mjs";

test("parseCliArgs handles engine, workspace, value flags starting with --, and booleans", () => {
  const res = parseCliArgs([
    "deploy",
    "--engine=vllm",
    "--workspace",
    "D:\\llm",
    "--extra",
    "--quantization awq --enforce-eager",
    "--verify",
    "--json",
  ]);
  assert.equal(res.command, "deploy");
  assert.equal(res.options.engine, "vllm");
  assert.equal(res.options.workspace, "D:\\llm");
  assert.equal(res.options.extra, "--quantization awq --enforce-eager");
  assert.equal(res.options.verify, true);
  assert.equal(res.options.json, true);
});

test("config persistence uses ~/.shrimp/skills/leo-inference-engine-router/config.json and returns null when uninitialized", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "leo-ier-cfg-"));
  const cfgPath = getConfigPath(tmpRoot);
  assert.ok(cfgPath.endsWith(path.join(".shrimp", "skills", "leo-inference-engine-router", "config.json")));
  assert.equal(loadConfig(cfgPath), null);

  const saved = saveConfig({
    workspaceDir: path.join(tmpRoot, "my-llm"),
    proxy: "http://127.0.0.1:7890",
    wsl: { distro: "Ubuntu-24.04", user: "alice" },
  }, cfgPath);
  assert.equal(saved.engines.ollama.modelsDir, path.join(tmpRoot, "my-llm", "ollama-models"));
  const reloaded = loadConfig(cfgPath);
  assert.equal(reloaded.wsl.user, "alice");
  assert.equal(reloaded.engines.sglang.port, 30000);
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test("sizing & routing evaluate VRAM, MoE traps, Apple Silicon, and engine choice", () => {
  assert.equal(recommendForVram(6144).tier, "6GB");
  assert.equal(recommendForVram(0, { platform: "darwin", arch: "arm64", systemRamGB: 32 }).tier, "apple-32gb+");

  const moeVllm = checkModelFit("Qwen4-35B-A3B", { totalVramMiB: 6144, systemRamGB: 16, engine: "vllm" });
  assert.equal(moeVllm.fit, "unlikely");
  assert.match(moeVllm.reason, /MoE/);

  const moeOllama = checkModelFit("qwen4:35b-a3b", { totalVramMiB: 6144, systemRamGB: 16, engine: "ollama" });
  assert.equal(moeOllama.fit, "unlikely");

  const sevenBOllama = checkModelFit("qwen2.5:7b", { totalVramMiB: 6144, systemRamGB: 16, engine: "ollama" });
  assert.equal(sevenBOllama.fit, "offload");

  assert.equal(routeEngine({ platform: "win32", vramMiB: 6144, intent: "multi-turn agent prefix" }).recommended, "sglang");
  assert.equal(routeEngine({ platform: "win32", vramMiB: 6144, intent: "high throughput serving" }).recommended, "vllm");
  assert.equal(routeEngine({ platform: "win32", vramMiB: 6144, intent: "desktop chat 7b" }).recommended, "ollama");
  assert.equal(routeEngine({ platform: "win32", vramMiB: 0, intent: "serving" }).recommended, "ollama");
});

test("parseNvidiaSmiCsv, parseOllamaList, and pickWslDistro parse cleanly", () => {
  assert.equal(parseNvidiaSmiCsv("RTX 3060, 3700, 6144, 0\n")[0].totalMiB, 6144);
  assert.equal(pickWslDistro("docker-desktop\nUbuntu-22.04\n"), "Ubuntu-22.04");
  const list = parseOllamaList("NAME          ID              SIZE      MODIFIED\nqwen2.5:3b    abc123def456    1.9 GB    2 minutes ago\n");
  assert.equal(list.length, 1);
  assert.equal(list[0].model, "qwen2.5:3b");
});

test("http probeOpenAiEndpoint and runSmokeTest normalize OpenAI completions", async () => {
  const fakeReq = async (url) => {
    if (url.endsWith("/api/version")) return { statusCode: 200, body: '{"version":"0.40.22"}' };
    if (url.endsWith("/v1/models")) return { statusCode: 200, body: '{"data":[{"id":"qwen2.5:3b"}]}' };
    if (url.endsWith("/v1/chat/completions")) {
      return { statusCode: 200, body: '{"choices":[{"message":{"content":"hi"}}],"usage":{"completion_tokens":10}}' };
    }
    return { statusCode: 404, body: "" };
  };
  const ep = await probeOpenAiEndpoint("http://localhost:11434", { healthPath: "/api/version", requestFn: fakeReq });
  assert.equal(ep.healthy, true);
  const smoke = await runSmokeTest("http://localhost:11434", { healthPath: "/api/version", prompt: "yo" }, fakeReq);
  assert.equal(smoke.ok, true);
  assert.equal(smoke.model, "qwen2.5:3b");
});

test("createPythonEngineAdapter supports win32 WSL2, linux native, and darwin modes", async () => {
  const calls = [];
  const winVllm = createPythonEngineAdapter({
    engine: "sglang",
    defaultPort: 30000,
    defaultModel: "Qwen/Qwen2.5-1.5B-Instruct",
    defaultVenv: "~/sglang-env",
    platform: "win32",
    runSync: (cmd, args) => {
      calls.push({ cmd, args });
      if (cmd === "wsl.exe" && args.includes("-q")) return { status: 0, stdout: "Ubuntu-24.04\n", stderr: "" };
      if (cmd === "wsl.exe" && args.includes("whoami")) return { status: 0, stdout: "devuser\n", stderr: "" };
      return { status: 0, stdout: "ok", stderr: "" };
    },
  });
  await winVllm.stop({}, { port: 30000 });
  const ps = calls.find((c) => c.cmd === "powershell.exe");
  assert.ok(ps.args.includes("sglang"));
  assert.ok(ps.args.includes("devuser"));

  const macSglang = createPythonEngineAdapter({
    engine: "sglang",
    defaultPort: 30000,
    defaultModel: "Qwen/Qwen2.5-1.5B-Instruct",
    defaultVenv: "~/sglang-env",
    platform: "darwin",
    arch: "arm64",
    runSync: () => ({ status: 1, stdout: "missing", stderr: "" }),
  });
  const macDoc = await macSglang.doctor({});
  assert.equal(macDoc.mode, "sglang-mlx");
  assert.equal(macDoc.ready, false);
});

test("deployModel stops conflicting GPU engine on <=12GB VRAM before starting target engine", async () => {
  const stopped = [];
  const started = [];
  const fakeEngines = {
    vllm: {
      id: "vllm",
      defaultPort: 8000,
      async probe() { return { healthy: true, models: [{ id: "qwen2.5-3b-instruct-awq" }] }; },
      async stop() { stopped.push("vllm"); return { ok: true, output: "stopped" }; },
      async start() { return { ok: true }; },
    },
    sglang: {
      id: "sglang",
      defaultPort: 30000,
      async probe() { return { healthy: false, models: [] }; },
      async gpuStatus() { return { available: true, gpus: [{ totalMiB: 6144 }] }; },
      async stop() { stopped.push("sglang"); return { ok: true }; },
      async start(_ctx, opts) { started.push(opts.model); return { ok: true, output: "ready" }; },
      async smokeTest() { return { ok: true, model: "qwen2.5-1.5b-instruct", tokensPerSec: 25 }; },
    },
    ollama: {
      id: "ollama",
      defaultPort: 11434,
      async probe() { return { healthy: false, models: [] }; },
      async stop() { stopped.push("ollama"); return { ok: true }; },
    },
  };

  const res = await deployModel("sglang", fakeEngines, { config: null }, { model: "Qwen/Qwen2.5-1.5B-Instruct", verify: true });
  assert.equal(res.ok, true);
  assert.deepEqual(stopped, ["vllm"]);
  assert.deepEqual(started, ["Qwen/Qwen2.5-1.5B-Instruct"]);
  assert.equal(res.smoke.tokensPerSec, 25);
});

test("main requires user init before mutating operations when config is missing", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "leo-ier-main-"));
  const cfgPath = path.join(tmpRoot, "config.json");
  const exit = await main(["deploy", "--engine", "ollama", "--model", "qwen2.5:1.5b", "--config", cfgPath, "--json"]);
  assert.equal(exit, 2);
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test("createEngineRegistry exposes all three engines with adapter metadata", () => {
  const reg = createEngineRegistry();
  assert.deepEqual(Object.keys(reg).sort(), ["ollama", "sglang", "vllm"]);
  assert.equal(reg.ollama.supportsMultiModel, true);
  assert.equal(reg.ollama.usesRawModelName, true);
  assert.equal(reg.vllm.supportsMultiModel, false);
  assert.equal(reg.sglang.usesRawModelName, false);
});

test("normalizeConfig places non-Windows venvs inside workspaceDir and respects mirror", () => {
  const macCfg = normalizeConfig({ workspaceDir: "/Users/test/llm-runtime", mirror: "global" }, { platform: "darwin" });
  assert.equal(macCfg.mirror, "global");
  assert.equal(macCfg.engines.vllm.venv, path.join(path.resolve("/Users/test/llm-runtime"), "venvs", "vllm"));
  assert.equal(macCfg.engines.sglang.venv, path.join(path.resolve("/Users/test/llm-runtime"), "venvs", "sglang"));

  const winCfg = normalizeConfig({ workspaceDir: "D:\\llm-runtime" }, { platform: "win32" });
  assert.equal(winCfg.mirror, "cn");
  assert.equal(winCfg.engines.vllm.venv, "~/vllm-env");
});

test("parseScutilProxy, parseDfOutput, and probeHostEnvironment work on macOS and Linux", () => {
  assert.equal(
    parseScutilProxy("<dictionary> {\n  HTTPEnable : 1\n  HTTPPort : 7890\n  HTTPProxy : 127.0.0.1\n}"),
    "http://127.0.0.1:7890",
  );
  assert.equal(parseScutilProxy("HTTPEnable : 0"), null);

  const macDf = [
    "Filesystem 1024-blocks Used Available Capacity Mounted on",
    "/dev/disk3s1s1 482797652 10000000 209715200 50% /",
    "devfs 200 200 0 100% /dev",
    "/dev/disk4s1 976762584 50000000 524288000 10% /Volumes/External SSD",
  ].join("\n");
  const macDrives = parseDfOutput(macDf, { platform: "darwin" });
  assert.deepEqual(macDrives, [
    { Name: "/", FreeGB: 200 },
    { Name: "/Volumes/External SSD", FreeGB: 500 },
  ]);

  const macEnv = probeHostEnvironment({
    platform: "darwin",
    arch: "arm64",
    env: {},
    runSync: (cmd) => {
      if (cmd === "df") return { status: 0, stdout: macDf, stderr: "" };
      if (cmd === "scutil") return { status: 0, stdout: "HTTPSEnable : 1\nHTTPSProxy : 127.0.0.1\nHTTPSPort : 8888\n", stderr: "" };
      return { status: 1, stdout: "", stderr: "" };
    },
  });
  assert.equal(macEnv.proxy, "http://127.0.0.1:8888");
  assert.equal(macEnv.drives.length, 2);

  const linuxEnv = probeHostEnvironment({
    platform: "linux",
    arch: "x64",
    env: { HTTPS_PROXY: "http://127.0.0.1:1080" },
    runSync: (cmd) => {
      if (cmd === "df") return { status: 0, stdout: "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/nvme0n1p2 500000000 100000000 104857600 20% /\n", stderr: "" };
      if (cmd === "nvidia-smi") return { status: 0, stdout: "RTX 4090, 100, 24576, 0\n", stderr: "" };
      return { status: 1, stdout: "", stderr: "" };
    },
  });
  assert.equal(linuxEnv.proxy, "http://127.0.0.1:1080");
  assert.equal(linuxEnv.drives[0].FreeGB, 100);
  assert.equal(linuxEnv.primaryVramMiB, 24576);
});

test("linux installOrUpdate runs rootless without --wsl-root and passes workspace venv + mirror", async () => {
  const calls = [];
  const linuxVllm = createPythonEngineAdapter({
    engine: "vllm",
    defaultPort: 8000,
    defaultModel: "Qwen/Qwen2.5-1.5B-Instruct",
    defaultVenv: "~/vllm-env",
    platform: "linux",
    arch: "x64",
    runSync: (cmd, args) => {
      calls.push({ cmd, args });
      return { status: 0, stdout: "SETUP-OK:vllm:install", stderr: "" };
    },
  });
  const res = await linuxVllm.installOrUpdate({
    config: { workspaceDir: "/data/llm", mirror: "global", proxy: "" },
  }, { mode: "install" });
  assert.equal(res.ok, true);
  assert.equal(calls[0].cmd, "bash");
  assert.ok(!calls[0].args.includes("--wsl-root"));
  assert.ok(calls[0].args.includes(path.join("/data/llm", "venvs", "vllm")));
  assert.ok(calls[0].args.includes("global"));
});

test("deployModel uses adapter metadata instead of hardcoded engine names", async () => {
  const stopped = [];
  let smokedModel = null;
  const customEngines = {
    customMulti: {
      id: "customMulti",
      defaultPort: 19999,
      defaultModel: "my-default:3b",
      supportsMultiModel: true,
      usesRawModelName: true,
      async probe() { return { healthy: true, models: [{ id: "other:1b" }] }; },
      async gpuStatus() { return { available: true, gpus: [{ totalMiB: 16384 }] }; },
      async stop() { stopped.push("customMulti"); return { ok: true }; },
      async start() { return { ok: true, output: "ok" }; },
      async smokeTest(_url, opts) { smokedModel = opts.model; return { ok: true, model: opts.model }; },
    },
  };
  const res = await deployModel("customMulti", customEngines, { config: null }, { verify: true });
  assert.equal(res.ok, true);
  assert.deepEqual(stopped, []);
  assert.equal(res.model, "my-default:3b");
  assert.equal(smokedModel, "my-default:3b");
});
