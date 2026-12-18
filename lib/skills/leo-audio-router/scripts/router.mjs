#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import {
  ensureModelLayout,
  getConfigPath,
  readConfig,
  resolveHome,
  resolveOutputDest,
  saveConfig,
} from "./lib/config.mjs";
import { probeAudioFile, probeFfmpeg } from "./lib/media.mjs";
import { createRegistry, routeTask } from "./lib/registry.mjs";
import { detectHardware, parseUvToolList, probeUv } from "./lib/uv.mjs";

function parseCliArgs(argv) {
  const positionals = [];
  const flags = {};
  const multi = {};

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const eqIdx = token.indexOf("=");
    if (eqIdx !== -1) {
      const k = token.slice(2, eqIdx);
      const v = token.slice(eqIdx + 1);
      flags[k] = v;
      continue;
    }
    const k = token.slice(2);
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      flags[k] = next;
      if (!multi[k]) multi[k] = [];
      multi[k].push(next);
      i++;
    } else {
      flags[k] = true;
    }
  }

  return { command: positionals[0] || "help", subcommand: positionals[1] || null, positionals, flags, multi };
}

function output(payload, asJson) {
  if (asJson) {
    console.log(JSON.stringify(payload, null, 2));
  } else if (typeof payload === "string") {
    console.log(payload);
  } else {
    console.log(JSON.stringify(payload, null, 2));
  }
}

function printHelp() {
  console.log(`leo-audio-router — Standalone Audio Separation & Denoising CLI Router

Usage:
  node scripts/router.mjs <command> [options]

Commands:
  init [--model-cache-dir <dir>] [--output-dir <dir>] [--json]
      Initialize config.json and classified ~/project/AI-MODEL subdirectories.

  config get|set|paths [--model-cache-dir <dir>] [--output-dir <dir>] [--json]
      Inspect or persist configuration.

  doctor [--engine <id>] [--check-updates] [--json]
      Read-only probe of uv, ffmpeg/ffprobe, hardware, model cache, and engines.

  route --task <vocal|instrumental|stems|denoise|vocal+denoise> [--input <file>] [--engine <id>] [--pipeline <a,b>] [--json]
      Recommend engine(s) and inspect media metadata without executing.

  install|update|repair --engine <id|all> [--python <ver>] [--version <ver>] [--gpu|--cpu] [--json]
  uninstall --engine <id> --confirm [--json]
      Manage engine lifecycles in isolated uv tool sandboxes.

  models [--engine <id>] [--json]
      List cached local weights under model_cache_dir and recommended models.

  run --input <file> [--task <vocal|instrumental|stems|denoise|vocal+denoise>] [--engine <id>] [--pipeline <a,b>] [--model <name>] [--format <wav|flac|mp3>] [--stem <name>] [--output-dir <dir>] [--dry-run] [--json]
      Execute single-engine separation/denoising or a multi-step pipeline.
`);
}

function selectTargetEngines(registry, engineFlag) {
  if (!engineFlag || engineFlag === "all") {
    return [...registry.keys()];
  }
  if (!registry.has(engineFlag)) {
    throw new Error(`Unknown engine '${engineFlag}'. Available: ${[...registry.keys()].join(", ")}`);
  }
  return [engineFlag];
}

async function handleInit(flags, configPath) {
  const patch = {};
  if (typeof flags["model-cache-dir"] === "string") {
    patch.model_cache_dir = flags["model-cache-dir"];
  }
  if (typeof flags["output-dir"] === "string") {
    patch.output_dir = flags["output-dir"];
  }
  const saved = saveConfig(patch, configPath);
  const registry = createRegistry(saved.config);
  const subdirs = [...registry.values()].map((a) => a.meta.subdir || a.meta.id);
  const layout = ensureModelLayout(saved.config, subdirs);
  return {
    ok: true,
    configPath: saved.configPath,
    config: saved.config,
    modelRoot: layout.rootDir,
    createdDirs: layout.created,
  };
}

async function handleConfig(subcommand, flags, configPath) {
  const action = subcommand || "get";
  if (action === "paths") {
    const cfg = readConfig(configPath);
    return {
      ok: true,
      configPath: getConfigPath(configPath),
      modelCacheDir: resolveHome(cfg.model_cache_dir),
      outputDir: resolveHome(cfg.output_dir),
      customEnginesFile: resolveHome(cfg.custom_engines_file),
    };
  }
  if (action === "set") {
    const patch = {};
    if (typeof flags["model-cache-dir"] === "string") patch.model_cache_dir = flags["model-cache-dir"];
    if (typeof flags["output-dir"] === "string") patch.output_dir = flags["output-dir"];
    if (typeof flags["default-vocal-engine"] === "string") {
      patch.default_engines = { vocal: flags["default-vocal-engine"] };
    }
    if (typeof flags["default-stems-engine"] === "string") {
      patch.default_engines = { ...(patch.default_engines || {}), stems: flags["default-stems-engine"] };
    }
    if (typeof flags["default-denoise-engine"] === "string") {
      patch.default_engines = { ...(patch.default_engines || {}), denoise: flags["default-denoise-engine"] };
    }
    const saved = saveConfig(patch, configPath);
    return { ok: true, configPath: saved.configPath, config: saved.config };
  }
  const cfg = readConfig(configPath);
  return { ok: true, configPath: getConfigPath(configPath), config: cfg };
}

async function handleDoctor(flags, configPath) {
  const cfg = readConfig(configPath);
  const registry = createRegistry(cfg);
  const uv = probeUv();
  const media = probeFfmpeg();
  const hardware = detectHardware();
  const uvTools = uv.installed ? parseUvToolList() : {};
  const checkUpdates = Boolean(flags["check-updates"]);
  const targets = selectTargetEngines(registry, typeof flags.engine === "string" ? flags.engine : null);

  const ctx = { config: cfg, uv, media, hardware, uvTools, checkUpdates };
  const engines = {};
  for (const id of targets) {
    engines[id] = await registry.get(id).doctor(ctx);
  }

  const modelRoot = resolveHome(cfg.model_cache_dir);
  return {
    ok: true,
    configPath: getConfigPath(configPath),
    configExists: fs.existsSync(getConfigPath(configPath)),
    modelCacheDir: modelRoot,
    modelCacheExists: fs.existsSync(modelRoot),
    uv,
    media,
    hardware,
    engines,
  };
}

async function handleLifecycle(action, flags, configPath) {
  const cfg = readConfig(configPath);
  const registry = createRegistry(cfg);
  const uv = probeUv();
  const hardware = detectHardware();
  const targets = selectTargetEngines(registry, typeof flags.engine === "string" ? flags.engine : null);

  if (action === "uninstall" && targets.length > 1) {
    throw new Error("Uninstall requires a single --engine <id>.");
  }

  const ctx = { config: cfg, uv, hardware };
  const results = [];
  for (const id of targets) {
    const res = await registry.get(id).installOrUpdate(ctx, action, {
      python: typeof flags.python === "string" ? flags.python : null,
      version: typeof flags.version === "string" ? flags.version : null,
      gpu: Boolean(flags.gpu),
      cpu: Boolean(flags.cpu),
      confirm: Boolean(flags.confirm),
    });
    results.push(res);
  }

  const allOk = results.every((r) => r.ok);
  return { ok: allOk, action, results };
}

function handleModels(flags, configPath) {
  const cfg = readConfig(configPath);
  const registry = createRegistry(cfg);
  const targets = selectTargetEngines(registry, typeof flags.engine === "string" ? flags.engine : null);
  const ctx = { config: cfg };
  const models = {};
  for (const id of targets) {
    models[id] = registry.get(id).listModels(ctx);
  }
  return { ok: true, modelCacheDir: resolveHome(cfg.model_cache_dir), engines: models };
}

function handleRoute(flags, configPath) {
  const cfg = readConfig(configPath);
  const registry = createRegistry(cfg);
  const task = typeof flags.task === "string" ? flags.task : "vocal";
  const preferEngine = typeof flags.engine === "string" ? flags.engine : null;
  const pipeline =
    typeof flags.pipeline === "string"
      ? flags.pipeline
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : null;

  const plan = routeTask({ task, preferEngine, pipeline, config: cfg, registry });
  const inputMeta = typeof flags.input === "string" ? probeAudioFile(resolveHome(flags.input)) : null;

  const warnings = [];
  if (inputMeta?.durationSec && inputMeta.durationSec > 900) {
    warnings.push(
      `Long audio detected (${Math.round(inputMeta.durationSec)}s). Separation on CPU/MPS may take several minutes; ensure generous timeout.`
    );
  }

  return { ok: true, ...plan, inputMeta, warnings };
}

async function handleRun(flags, configPath) {
  if (typeof flags.input !== "string" || !flags.input.trim()) {
    throw new Error("--input <file> is required for 'run'.");
  }
  const inputPath = resolveHome(flags.input);
  const inputMeta = probeAudioFile(inputPath);
  if (!inputMeta.exists && !flags["dry-run"]) {
    throw new Error(`Input file not found: ${inputPath}`);
  }

  const cfg = readConfig(configPath);
  const registry = createRegistry(cfg);
  const task = typeof flags.task === "string" ? flags.task : "vocal";
  const preferEngine = typeof flags.engine === "string" ? flags.engine : null;
  const pipeline =
    typeof flags.pipeline === "string"
      ? flags.pipeline
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : null;

  const plan = routeTask({ task, preferEngine, pipeline, config: cfg, registry });
  const explicitOutputDir = typeof flags["output-dir"] === "string" ? flags["output-dir"] : null;
  const dest = resolveOutputDest(cfg, {
    inputPath,
    task,
    engine: plan.steps.map((s) => s.engine).join("+"),
    explicitOutputDir,
  });

  const uv = probeUv();
  const hardware = detectHardware();
  const ctx = { config: cfg, uv, hardware };

  let currentInput = inputPath;
  const stepResults = [];
  const dryRun = Boolean(flags["dry-run"]);

  for (let i = 0; i < plan.steps.length; i++) {
    const step = plan.steps[i];
    const adapter = registry.get(step.engine);
    const stepOutputDir =
      plan.steps.length > 1 ? path.join(dest.runDir, `step${i + 1}_${step.engine}`) : dest.runDir;

    const res = await adapter.run(ctx, {
      inputPath: currentInput,
      task: step.task,
      model: typeof flags.model === "string" && plan.steps.length === 1 ? flags.model : null,
      format: typeof flags.format === "string" ? flags.format : "wav",
      stem: typeof flags.stem === "string" && plan.steps.length === 1 ? flags.stem : null,
      outputDir: stepOutputDir,
      dryRun,
      timeoutMs: flags.timeout ? Number.parseInt(flags.timeout, 10) : undefined,
    });

    stepResults.push(res);
    if (!res.ok) {
      return { ok: false, plan, inputMeta, runDir: dest.runDir, stepResults, error: res.error };
    }
    if (!dryRun && res.outputs?.length > 0) {
      currentInput = res.outputs[0].path;
    } else if (dryRun) {
      currentInput = path.join(stepOutputDir, `<output_from_${step.engine}>.wav`);
    }
  }

  const finalOutputs = stepResults[stepResults.length - 1]?.outputs || [];
  return {
    ok: true,
    dryRun,
    plan,
    inputMeta,
    runDir: dest.runDir,
    stepResults,
    outputs: finalOutputs,
  };
}

async function main() {
  const { command, subcommand, flags } = parseCliArgs(process.argv.slice(2));
  const asJson = Boolean(flags.json);
  const configPath = typeof flags.config === "string" ? flags.config : null;

  try {
    switch (command) {
      case "help":
      case "--help":
      case "-h":
        printHelp();
        return;
      case "init":
        output(await handleInit(flags, configPath), asJson);
        return;
      case "config":
        output(await handleConfig(subcommand, flags, configPath), asJson);
        return;
      case "doctor":
        output(await handleDoctor(flags, configPath), asJson);
        return;
      case "route":
        output(handleRoute(flags, configPath), asJson);
        return;
      case "install":
      case "update":
      case "repair":
      case "uninstall": {
        const res = await handleLifecycle(command, flags, configPath);
        output(res, asJson);
        if (!res.ok) process.exitCode = 1;
        return;
      }
      case "models":
        output(handleModels(flags, configPath), asJson);
        return;
      case "run": {
        const res = await handleRun(flags, configPath);
        output(res, asJson);
        if (!res.ok) process.exitCode = 1;
        return;
      }
      default:
        throw new Error(`Unknown command '${command}'. Run with --help for usage.`);
    }
  } catch (err) {
    output({ ok: false, error: err.message }, asJson);
    process.exitCode = 1;
  }
}

main();
