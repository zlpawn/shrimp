import fs from "node:fs";
import path from "node:path";
import os from "node:os";

export const DEFAULT_OUTPUT_DIR = "~/素材/imagine";
export const VALID_FOLDER_STRUCTURES = new Set(["flat", "date"]);

/**
 * Expand leading '~' to the resolved home directory.
 */
export function resolveHome(filepath, homeDir = os.homedir()) {
  if (!filepath) return filepath;
  if (filepath === "~") return homeDir;
  if (filepath.startsWith("~/") || filepath.startsWith("~\\")) {
    return path.join(homeDir, filepath.slice(2));
  }
  return path.resolve(filepath);
}

/**
 * Resolve persistent config path: ~/.shrimp/skills/leo-gemini-api-cli/config.json
 */
export function resolveSkillConfigPath(env = process.env, homeDir = os.homedir()) {
  if (env?.LEO_GEMINI_API_CLI_CONFIG_PATH) {
    return resolveHome(env.LEO_GEMINI_API_CLI_CONFIG_PATH, homeDir);
  }
  return path.join(homeDir, ".shrimp", "skills", "leo-gemini-api-cli", "config.json");
}

/**
 * Normalize configuration fields to canonical defaults.
 */
export function normalizeConfig(raw = {}) {
  const folderStructure = VALID_FOLDER_STRUCTURES.has(raw.folder_structure)
    ? raw.folder_structure
    : "flat";
  const cfg = {
    output_dir: raw.output_dir ? String(raw.output_dir).trim() : DEFAULT_OUTPUT_DIR,
    folder_structure: folderStructure,
  };
  if (raw.updated_at) cfg.updated_at = raw.updated_at;
  return cfg;
}

/**
 * Load persistent config from ~/.shrimp/skills/leo-gemini-api-cli/config.json.
 * Falls back to leo-imagine-router output_dir if present, then ~/素材/imagine.
 */
export function loadSkillConfig({ env = process.env, homeDir = os.homedir() } = {}) {
  const configPath = resolveSkillConfigPath(env, homeDir);
  if (fs.existsSync(configPath)) {
    try {
      const raw = fs.readFileSync(configPath, "utf8").replace(/^\uFEFF/, "");
      return normalizeConfig(JSON.parse(raw) || {});
    } catch (err) {
      console.warn(`[leo-gemini-api-cli] 警告: 读取配置文件失败 (${configPath}): ${err.message}`);
    }
  }

  const routerCfgPath = path.join(homeDir, ".shrimp", "skills", "leo-imagine-router", "config.json");
  if (fs.existsSync(routerCfgPath)) {
    try {
      const rcfg = JSON.parse(fs.readFileSync(routerCfgPath, "utf8").replace(/^\uFEFF/, ""));
      if (rcfg?.output_dir) {
        return normalizeConfig({ output_dir: rcfg.output_dir });
      }
    } catch {
      // ignore invalid router config and fall back to default
    }
  }

  return normalizeConfig();
}

/**
 * Save normalized config to ~/.shrimp/skills/leo-gemini-api-cli/config.json (mode 0600).
 */
export function saveSkillConfig(patch = {}, { env = process.env, homeDir = os.homedir() } = {}) {
  const configPath = resolveSkillConfigPath(env, homeDir);
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  const current = loadSkillConfig({ env, homeDir });
  const { updated_at: _ignored, ...merged } = normalizeConfig({ ...current, ...patch });
  const saved = { ...merged, updated_at: new Date().toISOString() };
  fs.writeFileSync(configPath, JSON.stringify(saved, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  return saved;
}

/**
 * Sanitize topic into a filesystem-safe slug (aligned with leo-codex-imagine).
 */
export function slugifyTopic(topic, maxLength = 40) {
  if (!topic) return "gemini_output";
  let slug = String(topic)
    .toLowerCase()
    .trim()
    .replace(/[^\w\u4e00-\u9fa5-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!slug) slug = "gemini_output";
  if (slug.length > maxLength) slug = slug.slice(0, maxLength).replace(/_+$/, "");
  return slug || "gemini_output";
}

export function formatDateYYYYMMDD(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function formatDateYYYYMMDDHHmmss(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}` +
    `${pad(date.getMonth() + 1)}` +
    `${pad(date.getDate())}_` +
    `${pad(date.getHours())}` +
    `${pad(date.getMinutes())}` +
    `${pad(date.getSeconds())}`
  );
}

/**
 * Resolve output destination (single file or multi-artifact bundle directory).
 */
export function resolveOutputTarget({
  topic = "gemini_output",
  ext = "png",
  bundle = false,
  explicitOutputDir = null,
  explicitFilename = null,
  date = new Date(),
  env = process.env,
  homeDir = os.homedir(),
} = {}) {
  const cfg = loadSkillConfig({ env, homeDir });
  const rawBase = explicitOutputDir && String(explicitOutputDir).trim()
    ? String(explicitOutputDir).trim()
    : cfg.output_dir;
  const baseDir = resolveHome(rawBase, homeDir);
  const outputDir = cfg.folder_structure === "date"
    ? path.join(baseDir, formatDateYYYYMMDD(date))
    : baseDir;

  const cleanTopic = slugifyTopic(topic);
  const stamp = formatDateYYYYMMDDHHmmss(date);
  const cleanExt = String(ext || "png").replace(/^\.+/, "");

  if (bundle) {
    const bundleName = `${cleanTopic}_${stamp}`;
    const bundleDir = path.join(outputDir, bundleName);
    return {
      configPath: resolveSkillConfigPath(env, homeDir),
      baseDir,
      outputDir,
      bundleDir,
      isBundle: true,
      outArg: bundleDir + path.sep,
    };
  }

  const filename = explicitFilename
    ? String(explicitFilename).trim()
    : `${cleanTopic}_${stamp}.${cleanExt}`;
  const fullPath = path.join(outputDir, filename);
  return {
    configPath: resolveSkillConfigPath(env, homeDir),
    baseDir,
    outputDir,
    filename,
    fullPath,
    isBundle: false,
    outArg: fullPath,
  };
}

function parseArgs(argv) {
  const cmd = argv[0] && !argv[0].startsWith("-") ? argv[0] : "help";
  const opts = { cmd, bundle: false, mkdir: false };
  for (let i = cmd === "help" ? 0 : 1; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === "--output-dir" || k === "--dir") { opts.outputDir = v; i++; }
    else if (k === "--folder-structure") { opts.folderStructure = v; i++; }
    else if (k === "--topic") { opts.topic = v; i++; }
    else if (k === "--ext") { opts.ext = v; i++; }
    else if (k === "--filename") { opts.filename = v; i++; }
    else if (k === "--bundle") { opts.bundle = true; }
    else if (k === "--mkdir") { opts.mkdir = true; }
    else if (k === "--help" || k === "-h") { opts.cmd = "help"; }
  }
  return opts;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.cmd === "help") {
    console.log(`leo-gemini-api-cli 输出目录配置工具

用法:
  node config.mjs get
  node config.mjs set --output-dir <path> [--folder-structure flat|date]
  node config.mjs resolve --topic <主题> [--ext png] [--bundle] [--output-dir <path>] [--mkdir]
`);
    process.exit(0);
  }

  if (opts.cmd === "get") {
    const cfgPath = resolveSkillConfigPath();
    const cfg = loadSkillConfig();
    console.log(JSON.stringify({ config_path: cfgPath, resolved_output_dir: resolveHome(cfg.output_dir), ...cfg }, null, 2));
    process.exit(0);
  }

  if (opts.cmd === "set") {
    if (!opts.outputDir && !opts.folderStructure) {
      console.error("错误: set 需要至少提供 --output-dir 或 --folder-structure");
      process.exit(1);
    }
    if (opts.folderStructure && !VALID_FOLDER_STRUCTURES.has(opts.folderStructure)) {
      console.error("错误: --folder-structure 仅支持 flat 或 date");
      process.exit(1);
    }
    const patch = {};
    if (opts.outputDir) patch.output_dir = opts.outputDir;
    if (opts.folderStructure) patch.folder_structure = opts.folderStructure;
    const saved = saveSkillConfig(patch);
    console.log(JSON.stringify({ config_path: resolveSkillConfigPath(), resolved_output_dir: resolveHome(saved.output_dir), ...saved }, null, 2));
    process.exit(0);
  }

  if (opts.cmd === "resolve") {
    const result = resolveOutputTarget({
      topic: opts.topic,
      ext: opts.ext,
      bundle: opts.bundle,
      explicitOutputDir: opts.outputDir,
      explicitFilename: opts.filename,
    });
    if (opts.mkdir) {
      fs.mkdirSync(result.isBundle ? result.bundleDir : result.outputDir, { recursive: true });
    }
    console.log(JSON.stringify(result, null, 2));
    process.exit(0);
  }

  console.error(`错误: 未知命令 ${opts.cmd}`);
  process.exit(1);
}
