import test from "node:test";
import assert from "node:assert/strict";
import {
  checkModelFit,
  createAdapters,
  deployModel,
  parseCliArgs,
  parseNvidiaSmiCsv,
  probeEndpoint,
  recommendForVram,
  runSmokeTest,
  selectAdapterId,
} from "../scripts/leo_vllm_runtime.mjs";

test("parseCliArgs parses command, camelCase flags, equals syntax, and booleans", () => {
  const res = parseCliArgs([
    "start",
    "--model=Qwen/Qwen2.5-1.5B-Instruct",
    "--max-len",
    "4096",
    "--gpu-util",
    "0.85",
    "--extra",
    "--quantization awq --enforce-eager",
    "--json",
  ]);
  assert.equal(res.command, "start");
  assert.equal(res.options.model, "Qwen/Qwen2.5-1.5B-Instruct");
  assert.equal(res.options.maxLen, "4096");
  assert.equal(res.options.gpuUtil, "0.85");
  assert.equal(res.options.extra, "--quantization awq --enforce-eager");
  assert.equal(res.options.json, true);
});

test("recommendForVram classifies 6GB, <4GB, 12GB, and 24GB tiers accurately", () => {
  assert.equal(recommendForVram(2048).suitable, false);
  const sixGb = recommendForVram(6144);
  assert.equal(sixGb.tier, "6GB");
  assert.equal(sixGb.suitable, true);
  assert.ok(sixGb.recommendedModels.includes("Qwen/Qwen2.5-1.5B-Instruct"));
  assert.equal(recommendForVram(12288).tier, "8-12GB");
  assert.equal(recommendForVram(24576).tier, "24GB+");
});

test("parseNvidiaSmiCsv extracts GPU name, memory, and utilization", () => {
  const gpus = parseNvidiaSmiCsv("NVIDIA GeForce RTX 3060 Laptop GPU, 3725, 6144, 0\n");
  assert.equal(gpus.length, 1);
  assert.deepEqual(gpus[0], {
    name: "NVIDIA GeForce RTX 3060 Laptop GPU",
    usedMiB: 3725,
    totalMiB: 6144,
    utilPct: 0,
  });
});

test("selectAdapterId picks platform default and respects explicit override", () => {
  const adapters = createAdapters({ platform: "win32" });
  assert.equal(selectAdapterId(undefined, adapters, "win32"), "win-wsl");
  assert.equal(selectAdapterId(undefined, adapters, "linux"), "linux-native");
  assert.equal(selectAdapterId(undefined, adapters, "darwin"), "macos");
  assert.equal(selectAdapterId("docker", adapters, "win32"), "docker");
  assert.throws(() => selectAdapterId("nonexistent", adapters, "win32"), /Unknown adapter/);
});

test("extension-slot adapters fail closed with implemented:false and guidance", async () => {
  const adapters = createAdapters({
    platform: "darwin",
    arch: "arm64",
    runSync: () => ({ status: 1, stdout: "", stderr: "not installed" }),
  });
  const macDoctor = await adapters.macos.doctor({});
  assert.equal(macDoctor.implemented, false);
  assert.equal(macDoctor.ready, false);
  assert.ok(macDoctor.nextSteps.length > 0);

  const dockerDoctor = await adapters.docker.doctor({});
  assert.equal(dockerDoctor.implemented, false);
  assert.equal(dockerDoctor.ready, false);
});

test("probeEndpoint and runSmokeTest handle healthy OpenAI-compatible responses", async () => {
  const fakeRequest = async (url) => {
    if (url.endsWith("/health")) return { statusCode: 200, body: "" };
    if (url.endsWith("/v1/models")) {
      return {
        statusCode: 200,
        body: JSON.stringify({ data: [{ id: "qwen2.5-1.5b-instruct" }] }),
      };
    }
    if (url.endsWith("/v1/chat/completions")) {
      return {
        statusCode: 200,
        body: JSON.stringify({
          choices: [{ message: { content: "ok" } }],
          usage: { completion_tokens: 12 },
        }),
      };
    }
    return { statusCode: 404, body: "" };
  };

  const ep = await probeEndpoint("http://localhost:8000", fakeRequest);
  assert.equal(ep.healthy, true);
  assert.equal(ep.models[0].id, "qwen2.5-1.5b-instruct");

  const smoke = await runSmokeTest("http://localhost:8000", { prompt: "hi" }, fakeRequest);
  assert.equal(smoke.ok, true);
  assert.equal(smoke.model, "qwen2.5-1.5b-instruct");
  assert.equal(smoke.content, "ok");
  assert.equal(smoke.completionTokens, 12);
});

test("checkModelFit rejects oversized MoE models like Qwen4-35B-A3B on 6GB VRAM", () => {
  const moe = checkModelFit("Qwen4-35B-A3B", 6144);
  assert.equal(moe.fit, "unlikely");
  assert.equal(moe.totalParamsB, 35);
  assert.match(moe.reason, /MoE/);

  const small = checkModelFit("Qwen/Qwen2.5-1.5B-Instruct", 6144);
  assert.equal(small.fit, "good");

  const awq3b = checkModelFit("Qwen/Qwen2.5-3B-Instruct-AWQ", 6144);
  assert.equal(awq3b.fit, "good");
});

test("deployModel reuses matching model, blocks oversized model before stopping, and switches safely", async () => {
  let stopCalled = 0;
  let startCalled = 0;
  const fakeAdapter = {
    id: "win-wsl",
    async gpuStatus() {
      return { available: true, gpus: [{ name: "RTX 3060", usedMiB: 3725, totalMiB: 6144, utilPct: 0 }] };
    },
    async stop() {
      stopCalled += 1;
      return { ok: true, output: "stopped" };
    },
    async start(_ctx, opts) {
      startCalled += 1;
      return { ok: true, output: `started ${opts.model}` };
    },
  };
  const fakeProbe = async () => ({
    healthy: true,
    models: [{ id: "qwen2.5-1.5b-instruct", root: "Qwen/Qwen2.5-1.5B-Instruct" }],
  });

  const reused = await deployModel(fakeAdapter, { baseUrl: "http://localhost:8000" }, { model: "Qwen/Qwen2.5-1.5B-Instruct" }, { probeFn: fakeProbe });
  assert.equal(reused.ok, true);
  assert.equal(reused.action, "reused");
  assert.equal(stopCalled, 0);

  const blocked = await deployModel(fakeAdapter, { baseUrl: "http://localhost:8000" }, { model: "Qwen4-35B-A3B" }, { probeFn: fakeProbe });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.action, "rejected_by_vram_preflight");
  assert.equal(stopCalled, 0);

  const switched = await deployModel(
    fakeAdapter,
    { baseUrl: "http://localhost:8000" },
    { model: "Qwen/Qwen2.5-3B-Instruct-AWQ", verify: true },
    {
      probeFn: fakeProbe,
      smokeFn: async () => ({ ok: true, model: "qwen2.5-3b-instruct-awq", tokensPerSec: 21.5 }),
    },
  );
  assert.equal(switched.ok, true);
  assert.equal(switched.action, "switched");
  assert.equal(stopCalled, 1);
  assert.equal(startCalled, 1);
  assert.equal(switched.smoke.tokensPerSec, 21.5);
});

test("win-wsl adapter passes -Autostart when --autostart is provided and routes autostart command", async () => {
  const calls = [];
  const adapters = createAdapters({
    platform: "win32",
    runSync: (cmd, args) => {
      calls.push({ cmd, args });
      return { status: 0, stdout: "ok", stderr: "" };
    },
  });
  await adapters["win-wsl"].autostart({}, { positional: "on" });
  const call = calls[0];
  assert.equal(call.cmd, "powershell.exe");
  assert.ok(call.args.includes("autostart-on"));

  await adapters["win-wsl"].autostart({}, { off: true });
  assert.ok(calls[1].args.includes("autostart-off"));
});
