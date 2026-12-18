import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const DEFAULT_MODEL_CACHE_DIR = "~/project/AI-MODEL";
export const DEFAULT_OUTPUT_DIR = "~/素材/audio";

export const DEFAULT_CATEGORY_DIRS = {
  audio_separation: "audio-separation",
  speech: "speech",
  llm: "llm",
  vision: "vision",
  shared_hf: path.join("shared-cache", "huggingface"),
  shared_torch: path.join("shared-cache", "torch"),
};

export const DEFAULT_CONFIG = {
  model_cache_dir: DEFAULT_MODEL_CACHE_DIR,
  category_dirs: { ...DEFAULT_CATEGORY_DIRS },
  output_dir: DEFAULT_OUTPUT_DIR,
  default_engines: {
    vocal: "audio-separator",
    instrumental: "audio-separator",
    stems: "demucs",
    denoise: "deepfilter",
  },
  default_models: {
    "audio-separator": "model_bs_roformer_ep_317_sdr_12.9755.ckpt",
    demucs: "htdemucs_ft",
    deepfilter: "DeepFilterNet3",
  },
  custom_engines_file: "~/.config/leo-audio-router/custom-engines.json",
  updated_at: null,
};

/**
 * Expand a leading '~' to the user's home directory, then resolve to an absolute path.
 */
export function resolveHome(filepath) {
  if (!filepath) return filepath;
  const home = os.homedir();
  if (filepath === "~") return home;
  if (filepath.startsWith("~/") || filepath.startsWith("~\\")) {
    return path.join(home, filepath.slice(2));
  }
  return path.resolve(filepath);
}

/**
 * Standalone-first config path resolution:
 * 1. Explicit --config path
 * 2. LEO_AUDIO_ROUTER_CONFIG environment variable
 * 3. ~/.config/leo-audio-router/config.json (standalone default)
 * 4. Fallback read-compat if legacy ~/.shrimp/skills/leo-audio-router/config.json exists
 */
export function getConfigPath(explicitPath = null) {
  if (explicitPath) {
    return resolveHome(explicitPath);
  }
  if (process.env.LEO_AUDIO_ROUTER_CONFIG) {
    return resolveHome(process.env.LEO_AUDIO_ROUTER_CONFIG);
  }
  const home = os.homedir();
  const standalonePath = path.join(home, ".config", "leo-audio-router", "config.json");
  const legacyShrimpPath = path.join(home, ".shrimp", "skills", "leo-audio-router", "config.json");
  if (!fs.existsSync(standalonePath) && fs.existsSync(legacyShrimpPath)) {
    return legacyShrimpPath;
  }
  return standalonePath;
}

function cloneDefaults() {
  return {
    ...DEFAULT_CONFIG,
    category_dirs: { ...DEFAULT_CATEGORY_DIRS },
    default_engines: { ...DEFAULT_CONFIG.default_engines },
    default_models: { ...DEFAULT_CONFIG.default_models },
  };
}

/**
 * Read configuration merged with defaults.
 */
export function readConfig(explicitPath = null) {
  const cfgPath = getConfigPath(explicitPath);
  const defaults = cloneDefaults();
  if (!fs.existsSync(cfgPath)) {
    return defaults;
  }
  try {
    const raw = fs.readFileSync(cfgPath, "utf-8").replace(/^\uFEFF/, "");
    const parsed = JSON.parse(raw);
    return {
      ...defaults,
      ...parsed,
      category_dirs: {
        ...defaults.category_dirs,
        ...(parsed.category_dirs || {}),
      },
      default_engines: {
        ...defaults.default_engines,
        ...(parsed.default_engines || {}),
      },
      default_models: {
        ...defaults.default_models,
        ...(parsed.default_models || {}),
      },
    };
  } catch (err) {
    throw new Error(`Failed to parse config at ${cfgPath}: ${err.message}`);
  }
}

/**
 * Persist a partial patch into config.json.
 */
export function saveConfig(patch = {}, explicitPath = null) {
  const cfgPath = getConfigPath(explicitPath);
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  const current = fs.existsSync(cfgPath) ? readConfig(cfgPath) : cloneDefaults();

  const updated = {
    ...current,
    ...patch,
    category_dirs: {
      ...current.category_dirs,
      ...(patch.category_dirs || {}),
    },
    default_engines: {
      ...current.default_engines,
      ...(patch.default_engines || {}),
    },
    default_models: {
      ...current.default_models,
      ...(patch.default_models || {}),
    },
    updated_at: new Date().toISOString(),
  };

  fs.writeFileSync(cfgPath, JSON.stringify(updated, null, 2) + "\n", {
    encoding: "utf-8",
    mode: 0o600,
  });
  return { configPath: cfgPath, config: updated };
}

/**
 * Resolve the root model cache directory and category subdirectories.
 */
export function resolveModelPaths(config, engineId = null, category = "audio_separation", subdir = null) {
  const rootDir = resolveHome(config.model_cache_dir || DEFAULT_MODEL_CACHE_DIR);
  const categoryMap = config.category_dirs || DEFAULT_CATEGORY_DIRS;
  const relCategory = categoryMap[category] || category;
  const categoryDir = path.isAbsolute(relCategory) ? relCategory : path.join(rootDir, relCategory);
  const engineDir = engineId ? path.join(categoryDir, subdir || engineId) : categoryDir;

  return {
    rootDir,
    categoryDir,
    engineDir,
    sharedHfDir: path.join(rootDir, categoryMap.shared_hf || DEFAULT_CATEGORY_DIRS.shared_hf),
    sharedTorchDir: path.join(rootDir, categoryMap.shared_torch || DEFAULT_CATEGORY_DIRS.shared_torch),
  };
}

/**
 * Create ~/project/AI-MODEL and classified subdirectories cleanly without touching existing weights.
 */
export function ensureModelLayout(config, engineSubdirs = ["audio-separator", "demucs", "deepfilter"]) {
  const rootDir = resolveHome(config.model_cache_dir || DEFAULT_MODEL_CACHE_DIR);
  const created = [];
  const categoryMap = config.category_dirs || DEFAULT_CATEGORY_DIRS;

  const dirs = [
    rootDir,
    ...Object.values(categoryMap).map((rel) => (path.isAbsolute(rel) ? rel : path.join(rootDir, rel))),
    ...engineSubdirs.map((sub) =>
      path.join(rootDir, categoryMap.audio_separation || "audio-separation", sub)
    ),
  ];

  for (const dir of dirs) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      created.push(dir);
    }
  }
  return { rootDir, created };
}

export function sanitizeSegment(str, fallback = "audio") {
  if (!str) return fallback;
  const clean = String(str)
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1F]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return clean || fallback;
}

export function formatDateYYYYMMDD(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function formatTimestampCompact(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

/**
 * Resolve output directory for a separation/denoise run so outputs never clutter CWD.
 */
export function resolveOutputDest(config, { inputPath, task = "audio", engine = "engine", explicitOutputDir = null } = {}) {
  const baseRoot = resolveHome(explicitOutputDir || config.output_dir || DEFAULT_OUTPUT_DIR);
  const dateFolder = formatDateYYYYMMDD();
  const baseName = sanitizeSegment(
    inputPath ? path.basename(inputPath, path.extname(inputPath)) : "track",
    "track"
  );
  const stamp = formatTimestampCompact();
  const runDir = explicitOutputDir
    ? path.join(baseRoot, `${baseName}_${engine}_${stamp}`)
    : path.join(baseRoot, sanitizeSegment(task, "audio"), dateFolder, `${baseName}_${engine}_${stamp}`);

  return { baseRoot, dateFolder, runDir };
}
