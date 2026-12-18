import fs from "node:fs";
import path from "node:path";
import {
  compareVersions,
  fetchPyPiLatestVersion,
  findExecutable,
  parseUvToolList,
  parseVersionToken,
  runCmd,
  runCmdAsync,
} from "../uv.mjs";
import { resolveModelPaths } from "../config.mjs";

const AUDIO_EXTS = new Set([".wav", ".flac", ".mp3", ".ogg", ".m4a", ".aac"]);
const MODEL_EXTS = new Set([".ckpt", ".onnx", ".pth", ".pt", ".safetensors", ".bin", ".th", ".tar.gz", ".yaml", ".json"]);

export function listFilesRecursive(rootDir, exts = null, maxDepth = 4) {
  if (!rootDir || !fs.existsSync(rootDir)) return [];
  const results = [];

  function walk(dir, depth) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, depth + 1);
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (!exts || [...exts].some((ext) => lower.endsWith(ext))) {
          const stat = fs.statSync(full);
          results.push({
            name: entry.name,
            path: full,
            relPath: path.relative(rootDir, full),
            sizeBytes: stat.size,
          });
        }
      }
    }
  }

  walk(rootDir, 0);
  return results.sort((a, b) => a.relPath.localeCompare(b.relPath));
}

export function listCachedModelFiles(modelDir) {
  return listFilesRecursive(modelDir, MODEL_EXTS, 4);
}

export function collectAudioOutputs(outputDir) {
  return listFilesRecursive(outputDir, AUDIO_EXTS, 4).filter((f) => f.sizeBytes > 0);
}

export function resolveAdapterModelPaths(meta, config) {
  return resolveModelPaths(config, meta.id, meta.category || "audio_separation", meta.subdir || meta.id);
}

export async function standardDoctor(meta, ctx, { versionArgs = ["--version"], customVersionFn = null } = {}) {
  const { config, checkUpdates = false, uvTools = null } = ctx;
  const toolMap = uvTools || parseUvToolList();
  const binPath = findExecutable(meta.binaries);
  const installedViaUv = meta.pypiPackage ? toolMap[meta.pypiPackage.toLowerCase()] || null : null;

  let version = installedViaUv;
  if (!version && binPath && customVersionFn) {
    version = customVersionFn(binPath);
  } else if (!version && binPath && versionArgs) {
    const res = runCmd(binPath, versionArgs, { timeoutMs: 4000 });
    if (res.ok && res.stdout) {
      version = parseVersionToken(res.stdout) || res.stdout;
    }
  }

  let latestVersion = null;
  let updateAvailable = null;
  let updateCheckError = null;
  if (checkUpdates && meta.pypiPackage) {
    const pypi = await fetchPyPiLatestVersion(meta.pypiPackage);
    if (pypi.ok && pypi.version) {
      latestVersion = pypi.version;
      if (version) {
        const cmp = compareVersions(version, latestVersion);
        updateAvailable = cmp !== null ? cmp < 0 : null;
      }
    } else {
      updateCheckError = pypi.error || "unavailable";
    }
  }

  const paths = resolveAdapterModelPaths(meta, config);
  const cachedModels = listCachedModelFiles(paths.engineDir);

  return {
    id: meta.id,
    displayName: meta.displayName,
    category: meta.category,
    tasks: meta.tasks,
    installed: Boolean(binPath),
    binPath,
    installedViaUv: Boolean(installedViaUv),
    version,
    latestVersion,
    updateAvailable,
    updateCheckError,
    modelDir: paths.engineDir,
    cachedModelCount: cachedModels.length,
    installPackage: meta.pypiPackage,
  };
}

export async function standardUvLifecycle(meta, ctx, action, opts = {}) {
  const { uv } = ctx;
  if (!uv?.installed) {
    return {
      ok: false,
      engine: meta.id,
      action,
      error: "uv is required to install/manage this tool. Install uv first: https://docs.astral.sh/uv/",
    };
  }

  if (action === "uninstall") {
    if (!opts.confirm) {
      return {
        ok: false,
        engine: meta.id,
        action,
        requiresConfirmation: true,
        error: `Refusing to uninstall ${meta.id} without --confirm.`,
      };
    }
    const res = await runCmdAsync(uv.binPath, ["tool", "uninstall", meta.pypiPackage], { timeoutMs: 120000 });
    return { ok: res.ok, engine: meta.id, action, command: [uv.binPath, "tool", "uninstall", meta.pypiPackage], ...res };
  }

  const pkgSpec = typeof meta.resolvePackageSpec === "function" ? meta.resolvePackageSpec(ctx, opts) : meta.pypiPackage;
  const pythonVer = opts.python || meta.defaultPython || null;

  let args;
  if (action === "update") {
    args = ["tool", "upgrade", meta.pypiPackage];
  } else if (action === "repair") {
    args = ["tool", "install", "--force", pkgSpec];
    if (pythonVer) args.push("--python", pythonVer);
  } else if (action === "install") {
    args = ["tool", "install", pkgSpec];
    if (pythonVer) args.push("--python", pythonVer);
    if (opts.version) {
      args[2] = `${pkgSpec}==${opts.version}`;
    }
  } else {
    return { ok: false, engine: meta.id, action, error: `Unsupported action: ${action}` };
  }

  const res = await runCmdAsync(uv.binPath, args, { timeoutMs: 900000 });
  return {
    ok: res.ok,
    engine: meta.id,
    action,
    packageSpec: pkgSpec,
    command: [uv.binPath, ...args],
    ...res,
  };
}

export async function executeEngineCommand(adapter, ctx, req) {
  const doc = await adapter.doctor(ctx);
  if (!doc.installed && !req.dryRun) {
    return {
      ok: false,
      engine: adapter.meta.id,
      installed: false,
      error: `${adapter.meta.id} is not installed. Run: node scripts/router.mjs install --engine ${adapter.meta.id}`,
    };
  }

  const built = await adapter.buildCommand(ctx, req, doc);
  if (req.dryRun) {
    return {
      ok: true,
      dryRun: true,
      installed: doc.installed,
      engine: adapter.meta.id,
      task: req.task,
      model: built.model || null,
      modelDir: built.modelDir,
      outputDir: built.outputDir,
      command: [built.bin, ...built.args],
      envOverrides: built.env,
      notes: built.notes || [],
    };
  }

  fs.mkdirSync(built.modelDir, { recursive: true });
  fs.mkdirSync(built.outputDir, { recursive: true });

  const startedAt = Date.now();
  const res = await runCmdAsync(built.bin, built.args, {
    timeoutMs: req.timeoutMs || 1800000,
    env: built.env,
    cwd: built.cwd,
  });

  if (typeof built.cleanup === "function") {
    built.cleanup();
  }

  const outputs = collectAudioOutputs(built.outputDir);
  return {
    ok: res.ok && outputs.length > 0,
    engine: adapter.meta.id,
    task: req.task,
    model: built.model || null,
    modelDir: built.modelDir,
    outputDir: built.outputDir,
    elapsedSec: Number(((Date.now() - startedAt) / 1000).toFixed(2)),
    command: [built.bin, ...built.args],
    outputs,
    exitCode: res.code,
    stderrTail: res.stderr ? res.stderr.split(/\r?\n/).slice(-15).join("\n") : "",
    error: !res.ok
      ? res.error || `Process exited with code ${res.code}`
      : outputs.length === 0
      ? "Command completed but produced no non-empty audio output files."
      : undefined,
  };
}
