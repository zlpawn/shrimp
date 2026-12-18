import {
  executeEngineCommand,
  listCachedModelFiles,
  resolveAdapterModelPaths,
  standardDoctor,
  standardUvLifecycle,
} from "./base.mjs";

export const meta = {
  id: "audio-separator",
  displayName: "Audio Separator (UVR / BS-RoFormer / MDX-Net)",
  category: "audio_separation",
  subdir: "audio-separator",
  tasks: ["vocal", "instrumental", "stems"],
  binaries: ["audio-separator"],
  pypiPackage: "audio-separator",
  defaultPython: "3.11",
  recommendedModels: [
    {
      name: "model_bs_roformer_ep_317_sdr_12.9755.ckpt",
      useCase: "SOTA vocal & instrumental separation (highest clarity)",
    },
    {
      name: "mel_band_roformer_kim_ft_unwa.ckpt",
      useCase: "Alternative RoFormer vocal separation (very clean backing)",
    },
    {
      name: "UVR-MDX-NET-Inst_HQ_3.onnx",
      useCase: "Fast ONNX instrumental / vocal extraction",
    },
    {
      name: "htdemucs_ft.yaml",
      useCase: "4-stem Demucs inside audio-separator",
    },
  ],
  resolvePackageSpec(ctx, opts = {}) {
    if (opts.gpu) return "audio-separator[gpu]";
    if (opts.cpu) return "audio-separator[cpu]";
    return ctx.hardware?.hasCuda ? "audio-separator[gpu]" : "audio-separator[cpu]";
  },
};

function mapSingleStem(task, explicitStem) {
  if (explicitStem) return explicitStem;
  if (task === "vocal") return "Vocals";
  if (task === "instrumental") return "Instrumental";
  return null;
}

export async function doctor(ctx) {
  return standardDoctor(meta, ctx, { versionArgs: ["--version"] });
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
  const model = req.model || ctx.config.default_models?.["audio-separator"] || meta.recommendedModels[0].name;
  const format = (req.format || "wav").toUpperCase();
  const singleStem = mapSingleStem(req.task, req.stem);

  const args = [
    req.inputPath,
    "--model_filename",
    model,
    "--model_file_dir",
    paths.engineDir,
    "--output_dir",
    req.outputDir,
    "--output_format",
    format,
  ];

  if (singleStem) {
    args.push("--single_stem", singleStem);
  }
  if (Array.isArray(req.extraArgs) && req.extraArgs.length > 0) {
    args.push(...req.extraArgs);
  }

  return {
    bin: doc.binPath || "audio-separator",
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
