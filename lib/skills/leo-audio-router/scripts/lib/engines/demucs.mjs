import path from "node:path";
import {
  executeEngineCommand,
  listCachedModelFiles,
  resolveAdapterModelPaths,
  standardDoctor,
  standardUvLifecycle,
} from "./base.mjs";

export const meta = {
  id: "demucs",
  displayName: "Demucs (Meta 4-Stem / 6-Stem Music Source Separation)",
  category: "audio_separation",
  subdir: "demucs",
  tasks: ["stems", "vocal", "instrumental"],
  binaries: ["demucs"],
  pypiPackage: "demucs",
  defaultPython: "3.11",
  recommendedModels: [
    { name: "htdemucs_ft", useCase: "Fine-tuned 4-stem (vocals, drums, bass, other)" },
    { name: "htdemucs", useCase: "Fast balanced 4-stem hybrid transformer" },
    { name: "htdemucs_6s", useCase: "6-stem (+ guitar, piano)" },
  ],
};

export async function doctor(ctx) {
  return standardDoctor(meta, ctx, { versionArgs: null });
}

export async function installOrUpdate(ctx, action, opts = {}) {
  return standardUvLifecycle(meta, ctx, action, opts);
}

export function listModels(ctx) {
  const paths = resolveAdapterModelPaths(meta, ctx.config);
  return {
    id: meta.id,
    modelDir: path.join(paths.engineDir, "hub", "checkpoints"),
    cached: listCachedModelFiles(paths.engineDir),
    recommended: meta.recommendedModels,
  };
}

export function buildCommand(ctx, req, doc) {
  const paths = resolveAdapterModelPaths(meta, ctx.config);
  const model = req.model || ctx.config.default_models?.demucs || "htdemucs_ft";
  const format = (req.format || "wav").toLowerCase();

  const args = ["-n", model, "-o", req.outputDir];

  if (req.task === "vocal" || req.task === "instrumental") {
    args.push("--two-stems", "vocals");
  } else if (req.stem) {
    args.push("--two-stems", req.stem.toLowerCase());
  }

  if (format === "mp3") {
    args.push("--mp3");
  } else if (format === "flac") {
    args.push("--flac");
  }

  if (Array.isArray(req.extraArgs) && req.extraArgs.length > 0) {
    args.push(...req.extraArgs);
  }
  args.push(req.inputPath);

  return {
    bin: doc.binPath || "demucs",
    args,
    model,
    modelDir: paths.engineDir,
    outputDir: req.outputDir,
    env: {
      TORCH_HOME: paths.engineDir,
      HF_HOME: paths.sharedHfDir,
    },
  };
}

export async function run(ctx, req) {
  return executeEngineCommand({ meta, doctor, buildCommand }, ctx, req);
}
