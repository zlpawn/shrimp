import fs from "node:fs";
import { resolveHome } from "./config.mjs";
import * as audioSeparator from "./engines/audio-separator.mjs";
import * as demucs from "./engines/demucs.mjs";
import * as deepfilter from "./engines/deepfilter.mjs";
import {
  executeEngineCommand,
  listCachedModelFiles,
  resolveAdapterModelPaths,
  standardDoctor,
  standardUvLifecycle,
} from "./engines/base.mjs";

const BUILTIN_ENGINES = [audioSeparator, demucs, deepfilter];

function interpolateToken(token, vars) {
  return String(token).replace(/\{([a-zA-Z0-9_]+)\}/g, (_, key) =>
    vars[key] !== undefined && vars[key] !== null ? String(vars[key]) : ""
  );
}

/**
 * Wrap a declarative JSON entry from custom-engines.json into a full engine adapter.
 */
function createDeclarativeAdapter(def) {
  const meta = {
    id: def.id,
    displayName: def.displayName || def.id,
    category: def.category || "audio_separation",
    subdir: def.subdir || def.id,
    tasks: Array.isArray(def.tasks) ? def.tasks : ["custom"],
    binaries: Array.isArray(def.binaries) ? def.binaries : [def.binary || def.id],
    pypiPackage: def.pypiPackage || null,
    defaultPython: def.defaultPython || null,
    recommendedModels: Array.isArray(def.recommendedModels) ? def.recommendedModels : [],
    isCustom: true,
  };

  async function doctor(ctx) {
    return standardDoctor(meta, ctx, { versionArgs: def.versionArgs || ["--version"] });
  }

  async function installOrUpdate(ctx, action, opts = {}) {
    if (!meta.pypiPackage) {
      return {
        ok: false,
        engine: meta.id,
        action,
        error: `Custom engine '${meta.id}' has no pypiPackage configured; manage it manually.`,
      };
    }
    return standardUvLifecycle(meta, ctx, action, opts);
  }

  function listModels(ctx) {
    const paths = resolveAdapterModelPaths(meta, ctx.config);
    return {
      id: meta.id,
      modelDir: paths.engineDir,
      cached: listCachedModelFiles(paths.engineDir),
      recommended: meta.recommendedModels,
    };
  }

  function buildCommand(ctx, req, doc) {
    const paths = resolveAdapterModelPaths(meta, ctx.config);
    const model = req.model || def.defaultModel || "";
    const vars = {
      input: req.inputPath,
      outputDir: req.outputDir,
      modelDir: paths.engineDir,
      sharedHfDir: paths.sharedHfDir,
      model,
      format: req.format || "wav",
      stem: req.stem || "",
      task: req.task || "",
    };

    const rawArgs = Array.isArray(def.argsTemplate) ? def.argsTemplate : ["{input}"];
    const args = rawArgs.map((t) => interpolateToken(t, vars)).filter((v) => v.length > 0);
    if (Array.isArray(req.extraArgs) && req.extraArgs.length > 0) {
      args.push(...req.extraArgs);
    }

    const env = {};
    if (def.env && typeof def.env === "object") {
      for (const [k, v] of Object.entries(def.env)) {
        env[k] = interpolateToken(v, vars);
      }
    }

    return {
      bin: doc.binPath || meta.binaries[0],
      args,
      model,
      modelDir: paths.engineDir,
      outputDir: req.outputDir,
      env,
    };
  }

  async function run(ctx, req) {
    return executeEngineCommand({ meta, doctor, buildCommand }, ctx, req);
  }

  return { meta, doctor, installOrUpdate, listModels, buildCommand, run };
}

export function createRegistry(config = {}) {
  const map = new Map();
  for (const adapter of BUILTIN_ENGINES) {
    map.set(adapter.meta.id, adapter);
  }

  const customPath = config.custom_engines_file ? resolveHome(config.custom_engines_file) : null;
  if (customPath && fs.existsSync(customPath)) {
    try {
      const raw = fs.readFileSync(customPath, "utf-8").replace(/^\uFEFF/, "");
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : parsed?.engines || [];
      for (const def of list) {
        if (def && def.id) {
          map.set(def.id, createDeclarativeAdapter(def));
        }
      }
    } catch {
      // Ignore malformed custom registry here; doctor surfaces custom registry warnings if needed.
    }
  }

  return map;
}

/**
 * Resolve a task string (including composite pipelines like "vocal+denoise") into ordered execution steps.
 */
export function routeTask({ task = "vocal", preferEngine = null, pipeline = null, config = {}, registry = null }) {
  const reg = registry || createRegistry(config);

  if (pipeline && pipeline.length > 0) {
    const steps = pipeline.map((engineId) => {
      const adapter = reg.get(engineId);
      if (!adapter) throw new Error(`Unknown engine in pipeline: ${engineId}`);
      return {
        engine: engineId,
        task: adapter.meta.tasks[0] || task,
        reason: `Explicit pipeline step (${engineId})`,
      };
    });
    return { mode: "pipeline", steps };
  }

  const normalized = String(task).trim().toLowerCase();
  if (normalized === "vocal+denoise" || normalized === "clean-vocal") {
    return {
      mode: "pipeline",
      steps: [
        {
          engine: preferEngine || config.default_engines?.vocal || "audio-separator",
          task: "vocal",
          reason: "Extract vocals from music/BGM first using high-clarity vocal separation.",
        },
        {
          engine: config.default_engines?.denoise || "deepfilter",
          task: "denoise",
          reason: "Suppress residual background/room noise on the extracted vocal stem.",
        },
      ],
    };
  }

  if (preferEngine) {
    const adapter = reg.get(preferEngine);
    if (!adapter) {
      throw new Error(`Unknown engine: ${preferEngine}. Available: ${[...reg.keys()].join(", ")}`);
    }
    return {
      mode: "single",
      steps: [{ engine: preferEngine, task: normalized, reason: `Explicitly selected engine '${preferEngine}'.` }],
    };
  }

  if (normalized === "vocal" || normalized === "vocals") {
    const engine = config.default_engines?.vocal || "audio-separator";
    return {
      mode: "single",
      steps: [{ engine, task: "vocal", reason: "BS-RoFormer/MDX-Net via audio-separator delivers cleanest vocal isolation." }],
    };
  }

  if (normalized === "instrumental" || normalized === "accompaniment" || normalized === "karaoke") {
    const engine = config.default_engines?.instrumental || "audio-separator";
    return {
      mode: "single",
      steps: [{ engine, task: "instrumental", reason: "audio-separator (BS-RoFormer) minimizes vocal bleed in accompaniment." }],
    };
  }

  if (normalized === "stems" || normalized === "4-stems" || normalized === "6-stems") {
    const engine = config.default_engines?.stems || "demucs";
    return {
      mode: "single",
      steps: [{ engine, task: "stems", reason: "demucs provides fast, stable 4-stem (htdemucs_ft) and 6-stem (htdemucs_6s) splits." }],
    };
  }

  if (normalized === "denoise" || normalized === "speech" || normalized === "clean") {
    const engine = config.default_engines?.denoise || "deepfilter";
    return {
      mode: "single",
      steps: [{ engine, task: "denoise", reason: "deepFilter is purpose-built for lightweight, natural 48kHz speech denoising." }],
    };
  }

  // Fallback: match any registered engine declaring capability for this task
  for (const [id, adapter] of reg.entries()) {
    if (adapter.meta.tasks.includes(normalized)) {
      return {
        mode: "single",
        steps: [{ engine: id, task: normalized, reason: `Matched registered engine capability for '${normalized}'.` }],
      };
    }
  }

  throw new Error(
    `Unsupported task '${task}'. Supported tasks: vocal, instrumental, stems, denoise, vocal+denoise.`
  );
}
