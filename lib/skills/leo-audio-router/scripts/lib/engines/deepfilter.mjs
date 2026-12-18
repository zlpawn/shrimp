import fs from "node:fs";
import path from "node:path";
import { convertToWav } from "../media.mjs";
import {
  executeEngineCommand,
  listCachedModelFiles,
  resolveAdapterModelPaths,
  standardDoctor,
  standardUvLifecycle,
} from "./base.mjs";

export const meta = {
  id: "deepfilter",
  displayName: "DeepFilterNet (deepFilter / deep-filter Speech Denoising)",
  category: "audio_separation",
  subdir: "deepfilter",
  tasks: ["denoise"],
  binaries: ["deepFilter", "deep-filter"],
  pypiPackage: "deepfilternet",
  defaultPython: "3.10",
  recommendedModels: [
    { name: "DeepFilterNet3", useCase: "Best quality 48kHz speech noise suppression" },
    { name: "DeepFilterNet2", useCase: "Classic fast 48kHz speech noise suppression" },
  ],
};

export async function doctor(ctx) {
  const res = await standardDoctor(meta, ctx, { versionArgs: ["--version"] });
  const variant = res.binPath
    ? path.basename(res.binPath).toLowerCase().includes("deep-filter")
      ? "rust-cli"
      : "python-cli"
    : null;
  return { ...res, variant };
}

export async function installOrUpdate(ctx, action, opts = {}) {
  return standardUvLifecycle(meta, ctx, action, opts);
}

export function listModels(ctx) {
  const paths = resolveAdapterModelPaths(meta, ctx.config);
  return {
    id: meta.id,
    modelDir: paths.engineDir,
    cached: listCachedModelFiles(paths.engineDir),
    recommended: meta.recommendedModels,
  };
}

export function buildCommand(ctx, req, doc) {
  const paths = resolveAdapterModelPaths(meta, ctx.config);
  const model = req.model || ctx.config.default_models?.deepfilter || "DeepFilterNet3";
  const ext = path.extname(req.inputPath).toLowerCase();
  const needsWavPrep = ext !== ".wav" && !req.dryRun;

  let actualInput = req.inputPath;
  let tmpDir = null;
  const notes = [];

  if (ext !== ".wav") {
    notes.push(`Input ${ext} will be transcoded via ffmpeg to a temporary 48kHz WAV for DeepFilterNet.`);
  }

  if (needsWavPrep) {
    tmpDir = path.join(req.outputDir, "_tmp_deepfilter");
    fs.mkdirSync(tmpDir, { recursive: true });
    const baseName = path.basename(req.inputPath, path.extname(req.inputPath));
    actualInput = convertToWav(req.inputPath, path.join(tmpDir, `${baseName}.wav`), { sampleRate: 48000 });
  }

  const args = ["-o", req.outputDir];
  if (model) {
    args.push("-m", model);
  }
  if (Array.isArray(req.extraArgs) && req.extraArgs.length > 0) {
    args.push(...req.extraArgs);
  }
  args.push(actualInput);

  return {
    bin: doc.binPath || "deepFilter",
    args,
    model,
    modelDir: paths.engineDir,
    outputDir: req.outputDir,
    notes,
    env: {
      XDG_CACHE_HOME: paths.engineDir,
      TORCH_HOME: paths.engineDir,
      HF_HOME: paths.sharedHfDir,
    },
    cleanup() {
      if (tmpDir && fs.existsSync(tmpDir)) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  };
}

export async function run(ctx, req) {
  return executeEngineCommand({ meta, doctor, buildCommand }, ctx, req);
}
