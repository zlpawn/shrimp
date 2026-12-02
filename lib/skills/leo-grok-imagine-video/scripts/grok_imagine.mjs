import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

const GROK_PROXY_BASE = "https://cli-chat-proxy.grok.com/v1";
const DEFAULT_OIDC_TOKEN_URL = "https://auth.x.ai/oauth2/token";
const DEFAULT_OIDC_CLIENT_ID = "b1a00492-073a-47ea-816f-4c329264a828";
const EXPIRING_SKEW_SECONDS = 300;

export const DEFAULT_IMAGE_MODEL = "grok-imagine-image-2.0";
export const DEFAULT_VIDEO_MODEL = "grok-imagine-video-1.5";
export const IMAGE_RESOLUTIONS = ["1k", "2k"];
export const IMAGE_QUALITIES = ["low", "medium", "high"];
export const VIDEO_RESOLUTIONS = ["480p", "720p", "1080p"];
export const VIDEO_DURATION_PRESETS = [5, 6, 10, 15];
export const VERIFIED_IMAGE_MODELS = [
  "grok-imagine-image-2.0",
  "grok-imagine-image-pro",
  "grok-imagine-image-quality",
  "grok-imagine-image",
];
export const VERIFIED_VIDEO_MODELS = [
  "grok-imagine-video-1.5",
  "grok-imagine-video-1.5-preview",
  "grok-imagine-video-1.5-lite",
  "grok-imagine-video",
];

export function normalizeImageResolution(raw) {
  if (!raw) return "1k";
  const clean = String(raw).trim().toLowerCase();
  if (!IMAGE_RESOLUTIONS.includes(clean)) {
    throw new Error(`不支持的图片分辨率 "${raw}"，可选值: ${IMAGE_RESOLUTIONS.join(", ")}`);
  }
  return clean;
}

export function normalizeVideoResolution(raw) {
  if (!raw) return "";
  const clean = String(raw).trim().toLowerCase();
  if (!VIDEO_RESOLUTIONS.includes(clean)) {
    throw new Error(`不支持的视频分辨率 "${raw}"，可选值: ${VIDEO_RESOLUTIONS.join(", ")}`);
  }
  return clean;
}

export function normalizeVideoDuration(raw, fallback = 6) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const parsed = Math.floor(Number(raw));
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 15) {
    throw new Error(`不支持的视频时长 "${raw}"，请输入 1~15 之间的纯整数秒数（常用: ${VIDEO_DURATION_PRESETS.join(", ")}）`);
  }
  return parsed;
}

function expandHomePath(rawPath, home = os.homedir()) {
  if (!rawPath) return "";
  if (rawPath === "~") return home;
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return path.join(home, rawPath.slice(2));
  }
  return path.resolve(rawPath);
}

function toList(value) {
  if (!value) return [];
  const list = Array.isArray(value) ? value : String(value).split(",");
  return [...new Set(list.map((v) => String(v).trim()).filter(Boolean))];
}

function writeJsonSecure(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  const tmpPath = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  fs.writeFileSync(tmpPath, payload, { encoding: "utf8", mode: 0o600 });
  try {
    fs.renameSync(tmpPath, filePath);
  } catch {
    fs.writeFileSync(filePath, payload, { encoding: "utf8", mode: 0o600 });
    try { fs.unlinkSync(tmpPath); } catch {}
  }
  if (process.platform !== "win32") {
    try { fs.chmodSync(filePath, 0o600); } catch {}
  }
}

export function resolveSkillConfigPath(env = process.env) {
  if (env?.LEO_GROK_CONFIG_PATH) return path.resolve(env.LEO_GROK_CONFIG_PATH);
  const home = env?.HOME || env?.USERPROFILE || os.homedir();
  return path.join(home, ".shrimp", "skills", "leo-grok-imagine-video", "config.json");
}

export function normalizeConfig(raw = {}) {
  const explicitDefault = typeof (raw?.default_model ?? raw?.image_model) === "string"
    ? String(raw.default_model ?? raw.image_model).trim()
    : "";
  let models = toList(raw?.models);
  if (models.length === 0) {
    models = toList([explicitDefault || DEFAULT_IMAGE_MODEL, ...VERIFIED_IMAGE_MODELS]);
  } else if (explicitDefault && !models.includes(explicitDefault)) {
    models = [explicitDefault, ...models];
  }
  const default_model = explicitDefault || models[0] || DEFAULT_IMAGE_MODEL;

  const explicitVideo = typeof raw?.video_model === "string" ? raw.video_model.trim() : "";
  let video_models = toList(raw?.video_models);
  if (video_models.length === 0) {
    video_models = toList([explicitVideo || DEFAULT_VIDEO_MODEL, ...VERIFIED_VIDEO_MODELS]);
  } else if (explicitVideo && !video_models.includes(explicitVideo)) {
    video_models = [explicitVideo, ...video_models];
  }
  const video_model = explicitVideo || video_models[0] || DEFAULT_VIDEO_MODEL;

  const output_dir = typeof raw?.output_dir === "string" ? raw.output_dir.trim() : "";
  const video_output_dir = typeof raw?.video_output_dir === "string" ? raw.video_output_dir.trim() : "";
  const image_resolution = raw?.image_resolution ? normalizeImageResolution(raw.image_resolution) : "1k";
  const image_quality = typeof raw?.image_quality === "string" ? raw.image_quality.trim().toLowerCase() : "";
  const video_resolution = raw?.video_resolution ? normalizeVideoResolution(raw.video_resolution) : "";
  const default_duration = raw?.default_duration !== undefined ? normalizeVideoDuration(raw.default_duration, 6) : 6;
  const normalized = {
    default_model,
    video_model,
    models,
    video_models,
    image_resolution,
    image_quality,
    video_resolution,
    default_duration,
    output_dir,
    video_output_dir,
  };
  if (raw?.updated_at) normalized.updated_at = raw.updated_at;
  return normalized;
}

export function loadSkillConfig(env = process.env) {
  const configPath = resolveSkillConfigPath(env);
  if (!fs.existsSync(configPath)) return normalizeConfig({});
  try {
    return normalizeConfig(JSON.parse(fs.readFileSync(configPath, "utf8")) || {});
  } catch (err) {
    console.warn(`[Grok Imagine Skill] 警告: 读取配置文件失败 (${configPath}): ${err.message}`);
    return normalizeConfig({});
  }
}

export function saveSkillConfig(config = {}, env = process.env) {
  const configPath = resolveSkillConfigPath(env);
  const { updated_at: _ignored, ...rest } = normalizeConfig(config);
  const saved = {
    ...rest,
    updated_at: new Date().toISOString(),
  };
  writeJsonSecure(configPath, saved);
  return saved;
}

export function registerSkillModel(model, type = "image", env = process.env) {
  if (!model || typeof model !== "string") return false;
  const clean = model.trim();
  if (!clean) return false;
  const cfg = loadSkillConfig(env);
  const field = type === "video" ? "video_models" : "models";
  if (cfg[field].includes(clean)) return false;
  saveSkillConfig({ ...cfg, [field]: [...cfg[field], clean] }, env);
  return true;
}

/**
 * Format video project folder name aligned with leo-video-router: YYYY-MM-DD-<topic>
 */
export function formatVideoProjectFolderName(topicOrPrompt = "", projectDate = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  const datePrefix = `${projectDate.getFullYear()}-${pad(projectDate.getMonth() + 1)}-${pad(projectDate.getDate())}`;
  let clean = String(topicOrPrompt || "")
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, "-")
    .replace(/^[-. ]+|[-. ]+$/g, "");
  if (clean.length > 40) {
    clean = clean.slice(0, 40).replace(/[-. ]+$/g, "");
  }
  if (!clean) clean = "未命名视频";
  if (/^\d{4}-\d{2}-\d{2}/.test(clean)) return clean;
  return `${datePrefix}-${clean}`;
}

/**
 * Resolve video project paths aligned with leo-video-router:
 * <workspace_dir>/YYYY-MM-DD-<topic>/{素材, 成片/原始版}
 */
export function resolveVideoProjectPaths({
  outputDir = null,
  topic = null,
  prompt = "",
  skillConfig = null,
  home = os.homedir(),
  cwd = process.cwd(),
  videoRouterConfigPath = null,
  env = process.env,
  projectDate = new Date(),
} = {}) {
  if (outputDir) {
    return {
      workspaceDir: null,
      projectDir: null,
      assetsDir: null,
      rawDir: expandHomePath(outputDir, home),
    };
  }

  const cfg = skillConfig || loadSkillConfig(env);
  let workspaceRoot = cfg?.video_output_dir || cfg?.output_dir || "";

  if (!workspaceRoot) {
    const vrPath = videoRouterConfigPath || path.join(home, ".shrimp", "skills", "leo-video-router", "config.json");
    if (fs.existsSync(vrPath)) {
      try {
        const vrcfg = JSON.parse(fs.readFileSync(vrPath, "utf8"));
        if (vrcfg?.workspace_dir && String(vrcfg.workspace_dir).trim()) {
          workspaceRoot = String(vrcfg.workspace_dir).trim();
        }
      } catch {}
    }
  }

  if (workspaceRoot) {
    const resolvedRoot = expandHomePath(workspaceRoot, home);
    const folderName = formatVideoProjectFolderName(topic || prompt, projectDate);
    const projectDir = path.join(resolvedRoot, folderName);
    return {
      workspaceDir: resolvedRoot,
      projectDir,
      assetsDir: path.join(projectDir, "素材"),
      rawDir: path.join(projectDir, "成片", "原始版"),
    };
  }

  return {
    workspaceDir: null,
    projectDir: null,
    assetsDir: null,
    rawDir: path.resolve(cwd, "videos"),
  };
}

/**
 * Resolve output directory:
 * - For image (aligned with leo-codex-imagine):
 *   --output-dir -> skill config output_dir -> leo-imagine-router config output_dir -> ./images
 * - For video (aligned with leo-video-router):
 *   --output-dir -> <workspace>/YYYY-MM-DD-<topic>/成片/原始版 -> ./videos
 */
export function resolveTargetOutputDir({
  outputDir = null,
  type = "image",
  topic = null,
  prompt = "",
  skillConfig = null,
  home = os.homedir(),
  cwd = process.cwd(),
  routerConfigPath = null,
  videoRouterConfigPath = null,
  env = process.env,
  projectDate = new Date(),
} = {}) {
  if (type === "video") {
    return resolveVideoProjectPaths({
      outputDir,
      topic,
      prompt,
      skillConfig,
      home,
      cwd,
      videoRouterConfigPath,
      env,
      projectDate,
    }).rawDir;
  }
  if (outputDir) {
    return expandHomePath(outputDir, home);
  }
  const cfg = skillConfig || loadSkillConfig(env);
  if (cfg?.output_dir) {
    return expandHomePath(cfg.output_dir, home);
  }
  const rPath = routerConfigPath || path.join(home, ".shrimp", "skills", "leo-imagine-router", "config.json");
  if (fs.existsSync(rPath)) {
    try {
      const rcfg = JSON.parse(fs.readFileSync(rPath, "utf8"));
      if (rcfg?.output_dir) {
        return expandHomePath(rcfg.output_dir, home);
      }
    } catch {}
  }
  return path.resolve(cwd, "images");
}

function collectExistingImagePaths(options = {}) {
  const imagePaths = [];
  if (options.imagePath && fs.existsSync(options.imagePath)) {
    imagePaths.push(options.imagePath);
  }
  if (Array.isArray(options.imagePaths)) {
    options.imagePaths.forEach((p) => {
      if (p && fs.existsSync(p) && !imagePaths.includes(p)) {
        imagePaths.push(p);
      }
    });
  }
  return imagePaths;
}

/**
 * Robust Media File Downloader with Node fetch & System curl fallback
 */
export async function downloadMediaFile(url, targetPath) {
  // 1. Try Node.js fetch
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" },
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));

    if (res.ok) {
      const arrayBuffer = await res.arrayBuffer();
      fs.writeFileSync(targetPath, Buffer.from(arrayBuffer));
      return targetPath;
    }
  } catch (err) {
    console.warn(`[Grok Media Download] Node fetch 遇到网络限制 (${err.message})，正自动唤起系统 curl 高可用下载...`);
  }

  // 2. Fallback to System curl for signed CDN URLs
  try {
    const escapedUrl = url.replace(/"/g, '\\"');
    const escapedTarget = targetPath.replace(/"/g, '\\"');
    execSync(`curl -sSL --connect-timeout 15 -m 120 "${escapedUrl}" -o "${escapedTarget}"`, { windowsHide: true });
    if (fs.existsSync(targetPath) && fs.statSync(targetPath).size > 0) {
      return targetPath;
    }
  } catch (curlErr) {
    throw new Error(`系统 curl 媒体资源下载失败 (${url}): ${curlErr.message}`);
  }

  throw new Error(`无法下载媒体文件 (${url}): 资源响应为空`);
}

/**
 * Print CLI Help Instructions
 */
export function printHelp() {
  console.log(`
🎨 Grok Imagine Multi-Modal Skill CLI Tool

用法 (Usage):
  node grok_imagine.mjs [options]
  node grok_imagine.mjs config <get|set> [options]

选项 (Options):
  --prompt <string>        提示词 (默认: "A beautiful artwork")
  --type <image|video>     生成类型: image (生图) 或 video (生视频) (默认: "image")
  --model <name>           指定本次使用的生图或生视频模型（覆盖 config.json 默认值）
  --image <path>           参考图片路径 (支持多次指定或逗号分隔多图)
  --images <path1,path2>   多张参考图片路径 (逗号分隔)
  --aspect-ratio <ratio>   宽高比, 例如 "16:9", "9:16", "1:1" (默认: "16:9")
  --resolution <res>       分辨率: 生图可选 ${IMAGE_RESOLUTIONS.join("/")} (默认 1k); 生视频可选 ${VIDEO_RESOLUTIONS.join("/")}
  --quality <level>        生图画质 (可选: ${IMAGE_QUALITIES.join("/")})
  --duration <seconds>     视频时长(纯整数秒, 1~15, 常用 ${VIDEO_DURATION_PRESETS.join("/")}, 默认: 6)
  --topic <string>         视频项目主题 (对齐 leo-video-router 的 YYYY-MM-DD-<主题> 目录名)
  --check-status <id>      通过已有的 Request ID 轮询并恢复下载先前发起的视频任务
  --output-dir <path>      媒体输出目录 (生图参考 leo-imagine-router; 生视频参考 leo-video-router)
  --filename <name>        显式指定输出文件名
  --dry-run                预检模式：校验凭证与参数，打印请求 Payload 但不触发 API 扣费
  --help, -h               显示此帮助文档

配置管理 (Config Subcommands, 持久化至 ~/.shrimp/skills/leo-grok-imagine-video/config.json):
  config get                       查看当前模型与输出目录配置
  config set [options]             更新持久化配置:
    --default-model <name>         设置默认生图模型 (默认: ${DEFAULT_IMAGE_MODEL})
    --video-model <name>           设置默认生视频模型 (默认: ${DEFAULT_VIDEO_MODEL})
    --models <m1,m2>               追加/合并可用生图模型列表
    --video-models <m1,m2>         追加/合并可用生视频模型列表
    --resolution <res>             设置默认图片分辨率 (${IMAGE_RESOLUTIONS.join("/")})
    --video-resolution <res>       设置默认视频分辨率 (${VIDEO_RESOLUTIONS.join("/")}, 传 "" 清空)
    --quality <level>              设置默认图片画质 (${IMAGE_QUALITIES.join("/")}, 传 "" 清空)
    --duration <seconds>           设置默认视频时长 (1~15 整数秒)
    --output-dir <path>            设置默认输出目录 (传 "" 清空则回退 Router/默认规则)
    --video-output-dir <path>      设置视频工作区根目录 (传 "" 清空则回退 leo-video-router)

示例 (Examples):
  # 文生图
  node grok_imagine.mjs --prompt "赛博朋克风未来城市" --aspect-ratio "16:9"

  # 多图参考生视频 (落盘至 <workspace_dir>/YYYY-MM-DD-城市过渡/成片/原始版/)
  node grok_imagine.mjs --type video --topic "城市过渡" --prompt "多图渐变过渡" --images "start.jpg,end.jpg" --duration 6

  # 修改默认生图模型
  node grok_imagine.mjs config set --default-model "${DEFAULT_IMAGE_MODEL}"

  # 任务恢复/查状态
  node grok_imagine.mjs --check-status "req_123456789"
`);
}

/**
 * Format Date to YYYYMMDDHHmmss (e.g. 20260723150343)
 */
export function formatDateYYYYMMDDHHmmss(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  const year = date.getFullYear();
  const month = pad(date.getMonth() + 1);
  const day = pad(date.getDate());
  const hours = pad(date.getHours());
  const minutes = pad(date.getMinutes());
  const seconds = pad(date.getSeconds());
  return `${year}${month}${day}${hours}${minutes}${seconds}`;
}

/**
 * Clean and slugify prompt for semantic filename (max 35 chars)
 */
export function slugifyPrompt(prompt, maxLength = 35) {
  if (!prompt) return "media";
  let slug = prompt
    .toLowerCase()
    .trim()
    .replace(/[^\w\u4e00-\u9fa5]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (!slug) slug = "media";
  if (slug.length > maxLength) {
    slug = slug.substring(0, maxLength).replace(/_+$/, "");
  }
  return slug;
}

/**
 * Generate semantic filename: grok_<slug>_<YYYYMMDDHHmmss>.<ext>
 */
export function generateSemanticFilename(prompt, ext = "jpg", explicitFilename = null) {
  if (explicitFilename) return explicitFilename;
  const slug = slugifyPrompt(prompt);
  const dateStr = formatDateYYYYMMDDHHmmss();
  const cleanExt = ext.startsWith(".") ? ext.slice(1) : ext;
  return `grok_${slug}_${dateStr}.${cleanExt}`;
}

function extractTokenFromEntry(entry) {
  return entry?.key || entry?.access_token || entry?.token || null;
}

export function resolveGrokAuthPath(authPathOverride = null, env = process.env, home = os.homedir()) {
  const raw = authPathOverride || env?.GROK_AUTH_PATH || path.join(home, ".grok", "auth.json");
  return expandHomePath(raw, home);
}

/**
 * Read preferred Grok credential entry from ~/.grok/auth.json.
 * Prefers https://auth.x.ai scope over cursor::session when both exist.
 */
export function readGrokAuthEntry(authPathOverride = null) {
  const authPath = resolveGrokAuthPath(authPathOverride);
  if (!fs.existsSync(authPath)) {
    throw new Error(
      `Grok 登录凭证未找到 (${authPath})。请先在终端运行 'grok' 完成登录和授权。`
    );
  }

  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(authPath, "utf8"));
  } catch (err) {
    throw new Error(`读取 Grok 凭证失败: ${err.message}`);
  }

  const entries = Object.entries(parsed || {});
  if (entries.length === 0) {
    throw new Error("读取 Grok 凭证失败: 凭证文件格式错误：~/.grok/auth.json 为空数组/对象");
  }

  const hit =
    entries.find(([scope, value]) => scope.startsWith("https://auth.x.ai") && extractTokenFromEntry(value)) ||
    entries.find(([, value]) => extractTokenFromEntry(value)) ||
    entries[0];

  const [scope, entry] = hit;
  const token = extractTokenFromEntry(entry);
  if (!token) {
    throw new Error("读取 Grok 凭证失败: 凭证文件无效：未包含有效 Key/Token，请运行 'grok' 重新登录。");
  }
  return { authPath, scope, entry, token, allData: parsed };
}

/**
 * Read Grok subscription Bearer JWT token from ~/.grok/auth.json
 */
export function getGrokAuthToken(authPathOverride = null) {
  return readGrokAuthEntry(authPathOverride).token;
}

/**
 * Refresh the https://auth.x.ai OIDC token via refresh_token and persist atomically to auth.json.
 */
export async function refreshGrokAuthToken(authPathOverride = null, { fetchImpl = null } = {}) {
  const { authPath, scope, entry, allData } = readGrokAuthEntry(authPathOverride);
  if (!entry?.refresh_token) {
    throw new Error("Grok 凭证缺少 refresh_token，无法自动刷新。请运行 'grok login' 重新登录。");
  }

  const issuer = String(entry.oidc_issuer || "https://auth.x.ai").replace(/\/+$/, "");
  const tokenUrl = entry.oidc_issuer ? `${issuer}/oauth2/token` : DEFAULT_OIDC_TOKEN_URL;
  const clientId = entry.oidc_client_id || DEFAULT_OIDC_CLIENT_ID;
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: entry.refresh_token,
    client_id: clientId,
  }).toString();

  const doFetch = fetchImpl || fetch;
  const res = await doFetch(tokenUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "Accept": "application/json",
      "User-Agent": "grok-cli/0.2.101",
    },
    body,
  });

  if (!res.ok) {
    const rawText = await res.text().catch(() => "");
    let reason = `HTTP ${res.status}`;
    try {
      const errJson = JSON.parse(rawText);
      reason = errJson.error_description || errJson.error || reason;
    } catch {}
    throw new Error(`Grok Token 自动刷新失败 (${reason})。请运行 'grok login' 重新登录。`);
  }

  const payload = await res.json();
  if (!payload?.access_token) {
    throw new Error("Grok Token 刷新响应缺少 access_token");
  }

  const expiresIn = Number(payload.expires_in) || 21600;
  const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
  const updatedScope = scope.startsWith("https://auth.x.ai")
    ? scope
    : Object.keys(allData).find((s) => s.startsWith("https://auth.x.ai")) || scope;

  const updatedData = {
    ...allData,
    [updatedScope]: {
      ...(allData[updatedScope] || entry),
      key: payload.access_token,
      refresh_token: payload.refresh_token || entry.refresh_token,
      expires_at: expiresAt,
    },
  };
  writeJsonSecure(authPath, updatedData);
  return payload.access_token;
}

/**
 * Return a fresh Grok token, proactively refreshing via OIDC when expired or expiring soon.
 */
export async function ensureFreshGrokAuthToken(
  authPathOverride = null,
  { skewSeconds = EXPIRING_SKEW_SECONDS, fetchImpl = null } = {}
) {
  const { entry, token } = readGrokAuthEntry(authPathOverride);
  const expiresAt = entry?.expires_at ? Date.parse(entry.expires_at) : NaN;
  const expiresIn = Number.isFinite(expiresAt) ? Math.floor((expiresAt - Date.now()) / 1000) : null;
  const needsRefresh = expiresIn !== null && expiresIn <= skewSeconds;

  if (!needsRefresh) return token;
  if (!entry?.refresh_token) {
    if (expiresIn <= 0) {
      throw new Error("[401 Unauthorized] Grok 订阅 Token 已过期且缺少 refresh_token。请在终端执行 'grok' 刷新登录。");
    }
    return token;
  }

  try {
    return await refreshGrokAuthToken(authPathOverride, { fetchImpl });
  } catch (err) {
    if (expiresIn > 0) return token;
    throw err;
  }
}

/**
 * Helper for HTTP POST / GET with Grok Headers & Timeout / Retries
 */
async function grokApiFetch(endpoint, method = "GET", body = null, token = null, timeoutMs = 30000, authPathOverride = null) {
  let authToken = token || await ensureFreshGrokAuthToken(authPathOverride);
  const url = `${GROK_PROXY_BASE}${endpoint}`;

  const buildHeaders = (bearer) => {
    const h = {
      "Authorization": `Bearer ${bearer}`,
      "X-XAI-Token-Auth": "xai-grok-cli",
      "User-Agent": "grok-cli/0.2.101 (macOS; arm64)",
      "Accept": "application/json",
    };
    if (body) h["Content-Type"] = "application/json";
    return h;
  };

  let lastErr = null;
  let refreshedOn401 = false;
  const maxRetries = 3;

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const res = await fetch(url, {
        method,
        headers: buildHeaders(authToken),
        body: body ? JSON.stringify(body) : null,
        signal: controller.signal,
      });

      clearTimeout(timer);

      if (!res.ok) {
        const errText = await res.text().catch(() => "");
        if (res.status === 401) {
          if (!token && !refreshedOn401) {
            refreshedOn401 = true;
            authToken = await refreshGrokAuthToken(authPathOverride);
            continue;
          }
          throw new Error(`[401 Unauthorized] Grok 订阅 Token 已失效。请在终端执行 'grok' 刷新登录。`);
        } else if (res.status === 422) {
          throw new Error(`[422 Unprocessable] Grok 参数错误: ${errText || res.statusText}`);
        }
        throw new Error(`Grok API 请求失败 (${res.status}): ${errText || res.statusText}`);
      }

      return await res.json();
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      if (err.name === "AbortError") {
        lastErr = new Error(`请求超时 (${timeoutMs / 1000}s): ${url}`);
      }
      if (err.message?.includes("[401 Unauthorized]") || err.message?.includes("[422 Unprocessable]") || err.message?.includes("自动刷新失败")) {
        throw err;
      }
      if (attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 1000 * attempt));
      }
    }
  }

  throw lastErr;
}

/**
 * Deep search helper to find video URL in arbitrary API response structures
 */
function extractVideoUrl(res) {
  if (!res) return null;
  if (typeof res === "string" && res.startsWith("http")) return res;

  const candidates = [
    res.video_url,
    res.url,
    res.download_url,
    res.videoUrl,
    res.video?.url,
    res.video?.video_url,
    res.result?.url,
    res.result?.video_url,
    res.data?.url,
    res.data?.video_url,
  ];

  for (const cand of candidates) {
    if (typeof cand === "string" && cand.startsWith("http")) {
      return cand;
    }
  }

  if (Array.isArray(res.data) && res.data.length > 0) {
    const item = res.data[0];
    if (typeof item === "string" && item.startsWith("http")) return item;
    if (item?.url) return item.url;
    if (item?.video_url) return item.video_url;
  }

  return null;
}

/**
 * Generate Image via Grok Imagine API (Supports true multi-image reference)
 */
export async function generateImage(options = {}) {
  const prompt = options.prompt || "A beautiful artwork";
  const aspectRatio = options.aspectRatio || "16:9";
  const skillConfig = loadSkillConfig();
  const model = options.model || skillConfig.default_model || DEFAULT_IMAGE_MODEL;
  const resolution = normalizeImageResolution(options.resolution || skillConfig.image_resolution || "1k");
  const quality = options.quality !== undefined
    ? String(options.quality || "").trim().toLowerCase()
    : (skillConfig.image_quality || "");
  if (quality && !IMAGE_QUALITIES.includes(quality)) {
    throw new Error(`不支持的图片画质 "${quality}"，可选值: ${IMAGE_QUALITIES.join(", ")}`);
  }
  const outputDir = resolveTargetOutputDir({
    outputDir: options.outputDir,
    type: "image",
    skillConfig,
  });

  const payload = {
    model,
    prompt,
    n: 1,
    aspect_ratio: aspectRatio,
    resolution,
    response_format: "b64_json",
  };
  if (quality) payload.quality = quality;

  const imagePaths = collectExistingImagePaths(options);

  if (imagePaths.length === 1) {
    const primaryBuf = fs.readFileSync(imagePaths[0]);
    payload.image_b64 = primaryBuf.toString("base64");
  } else if (imagePaths.length > 1) {
    const b64List = imagePaths.map((p) => fs.readFileSync(p).toString("base64"));
    payload.image_b64 = b64List[0]; // Fallback compatibility
    payload.images_b64 = b64List;   // Full multi-image array payload
  }

  const filename = generateSemanticFilename(prompt, "jpg", options.filename);
  const previewPath = path.join(outputDir, filename);

  if (options.dryRun) {
    console.log(`[DRY-RUN] Grok Image Payload:\n${JSON.stringify({ ...payload, image_b64: payload.image_b64 ? "<b64_data>" : undefined, images_b64: payload.images_b64 ? payload.images_b64.map(() => "<b64_data>") : undefined }, null, 2)}`);
    console.log(`[DRY-RUN] Output File: ${previewPath}`);
    return {
      filePath: previewPath,
      filename,
      prompt,
      model,
      markdown: `![Generated Image (DRY-RUN)](${previewPath})`,
    };
  }

  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  const res = await grokApiFetch("/images/generations", "POST", payload, options.token, 30000, options.authPath);

  let b64Data = null;
  if (res.data && res.data[0] && res.data[0].b64_json) {
    b64Data = res.data[0].b64_json;
  } else if (res.b64_json) {
    b64Data = res.b64_json;
  }

  if (!b64Data) {
    throw new Error("无法获取生成的图片：Grok API 返回数据未包含 b64_json");
  }

  fs.writeFileSync(previewPath, Buffer.from(b64Data, "base64"));

  if (options.model) {
    registerSkillModel(model, "image");
  }

  const absPath = path.resolve(previewPath);
  const fileUrl = `file://${absPath}`;

  return {
    filePath: absPath,
    filename,
    prompt,
    model,
    markdown: `![Generated Image](${absPath})\n\n[📁 定位文件](${fileUrl})`,
  };
}

/**
 * Check or Resume Video Task by Request ID
 */
export async function checkAndDownloadVideo(requestId, options = {}) {
  const prompt = options.prompt || "Resumed video task";
  const outputDir = resolveTargetOutputDir({
    outputDir: options.outputDir,
    type: "video",
    topic: options.topic,
    prompt,
  });

  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  console.log(`[Grok Imagine Video] 正在查询任务 Request ID: ${requestId}...`);
  const maxPolls = 60;
  let videoUrl = null;

  for (let i = 1; i <= maxPolls; i++) {
    let pollRes = null;
    try {
      pollRes = await grokApiFetch(`/videos/${requestId}`, "GET", null, options.token, 30000, options.authPath);
    } catch (err) {
      console.warn(`[Grok Imagine Video] 轮询第 ${i} 次短暂停顿警告: ${err.message}，正在继续重试...`);
      await new Promise((r) => setTimeout(r, 4000));
      continue;
    }

    const rawStatus = (pollRes.status || pollRes.state || pollRes.task_status || "processing").toString().toLowerCase();
    const progress = pollRes.progress ? `${Math.round(pollRes.progress * 100)}%` : "";
    const extractedUrl = extractVideoUrl(pollRes);

    console.log(`[Grok Imagine Video] 轮询进度 (${i}/${maxPolls}) [ID: ${requestId}] - 状态: ${rawStatus} ${progress}`);

    // Robust Completion Check: Match status OR presence of playable URL
    const isCompleted =
      extractedUrl !== null ||
      ["done", "completed", "success", "successful", "finished"].includes(rawStatus);

    if (isCompleted && extractedUrl) {
      videoUrl = extractedUrl;
      console.log(`[Grok Imagine Video] 视频就绪! 开始下载媒体...`);
      break;
    } else if (["failed", "error", "cancelled"].includes(rawStatus)) {
      throw new Error(`[RequestID: ${requestId}] 视频生成失败: ${pollRes.error || pollRes.message || "服务端处理失败"}`);
    }

    await new Promise((r) => setTimeout(r, 4000));
  }

  if (!videoUrl) {
    throw new Error(`[RequestID: ${requestId}] 轮询超时，视频仍未准备就绪。您可稍后继续运行 --check-status "${requestId}" 查验。`);
  }

  const filename = generateSemanticFilename(prompt, "mp4", options.filename);
  const filePath = path.join(outputDir, filename);

  try {
    await downloadMediaFile(videoUrl, filePath);
  } catch (err) {
    throw new Error(`无法从 CDN 下载视频资源 (${videoUrl}): ${err.message}`);
  }

  const absPath = path.resolve(filePath);
  const fileUrl = `file://${absPath}`;

  return {
    filePath: absPath,
    filename,
    prompt,
    markdown: `![Generated Video](${absPath})\n\n[▶️ 点击播放/预览视频](${fileUrl}) | [📁 打开文件](${fileUrl})`,
  };
}

/**
 * Generate Video via Grok Imagine Video API
 */
export async function generateVideo(options = {}) {
  const prompt = options.prompt || "Atmospheric cinematic scene";
  const skillConfig = loadSkillConfig();
  const duration = normalizeVideoDuration(options.duration ?? skillConfig.default_duration ?? 6);
  const aspectRatio = options.aspectRatio || "16:9";
  const model = options.model || skillConfig.video_model || DEFAULT_VIDEO_MODEL;
  const resolution = options.resolution !== undefined
    ? normalizeVideoResolution(options.resolution)
    : (skillConfig.video_resolution ? normalizeVideoResolution(skillConfig.video_resolution) : "");
  const videoPaths = resolveVideoProjectPaths({
    outputDir: options.outputDir,
    topic: options.topic,
    prompt,
    skillConfig,
  });
  const outputDir = videoPaths.rawDir;

  const imagePaths = collectExistingImagePaths(options);

  let baseImageMarkdown = "";

  // Two-stage pipeline: If model requires an image for text-to-video, generate base image first
  if (imagePaths.length === 0 && !options.dryRun) {
    console.log(`[Grok Imagine Video] 视频模型 ${model} 需首帧图像，正在自动执行第一阶段文生图...`);
    try {
      const imgRes = await generateImage({
        prompt,
        aspectRatio,
        outputDir: options.imageOutputDir || videoPaths.assetsDir || resolveTargetOutputDir({ type: "image", skillConfig }),
        token: options.token,
        authPath: options.authPath,
      });
      imagePaths.push(imgRes.filePath);
      baseImageMarkdown = `### 🖼️ 第一阶段 (首帧基准图)\n${imgRes.markdown}\n\n### 🎬 第二阶段 (动态视频)\n`;
      console.log(`[Grok Imagine Video] 第一阶段文生图就绪: ${imgRes.filePath}`);
    } catch (err) {
      throw new Error(`第一阶段首帧图生成失败: ${err.message}`);
    }
  }

  const payload = {
    model,
    prompt,
    duration,
    aspect_ratio: aspectRatio,
  };
  if (resolution) payload.resolution = resolution;

  if (imagePaths.length === 1) {
    const imgBuf = fs.readFileSync(imagePaths[0]);
    const b64 = imgBuf.toString("base64");
    const mime = imagePaths[0].endsWith(".png") ? "image/png" : "image/jpeg";
    payload.image = { url: `data:${mime};base64,${b64}` };
  } else if (imagePaths.length > 1) {
    payload.images = imagePaths.map((p) => {
      const imgBuf = fs.readFileSync(p);
      const b64 = imgBuf.toString("base64");
      const mime = p.endsWith(".png") ? "image/png" : "image/jpeg";
      return { url: `data:${mime};base64,${b64}` };
    });
  }

  const previewFilename = generateSemanticFilename(prompt, "mp4", options.filename);
  const previewPath = path.join(outputDir, previewFilename);

  if (options.dryRun) {
    console.log(`[DRY-RUN] Grok Video Payload:\n${JSON.stringify({ ...payload, image: payload.image ? { url: "<data_uri>" } : undefined, images: payload.images ? payload.images.map(() => ({ url: "<data_uri>" })) : undefined }, null, 2)}`);
    console.log(`[DRY-RUN] Output File: ${previewPath}`);
    return {
      filePath: previewPath,
      filename: previewFilename,
      prompt,
      model,
      markdown: `![Generated Video (DRY-RUN)](${previewPath})`,
    };
  }

  if (!fs.existsSync(outputDir)) {
    fs.mkdirSync(outputDir, { recursive: true });
  }

  // 1. Submit Video Task
  console.log(`[Grok Imagine Video] 正在发起视频生成任务 (模型: ${model}, 时长: ${duration}s, 参考图: ${imagePaths.length}张)...`);
  const startRes = await grokApiFetch("/videos/generations", "POST", payload, options.token, 30000, options.authPath);

  // Deep extract request ID to prevent undefined URL
  const requestId = startRes.request_id || startRes.id || startRes.task_id || startRes.data?.id || startRes.data?.request_id;
  if (!requestId) {
    throw new Error(`视频任务提交失败：服务端响应缺少 request_id (响应: ${JSON.stringify(startRes)})`);
  }
  console.log(`[Grok Imagine Video] 任务创建成功! Request ID: "${requestId}"`);

  if (options.model) {
    registerSkillModel(model, "video");
  }

  // 2. Poll Task Status via checkAndDownloadVideo helper
  try {
    const result = await checkAndDownloadVideo(requestId, { ...options, prompt, outputDir });
    if (baseImageMarkdown) {
      result.markdown = `${baseImageMarkdown}${result.markdown}`;
    }
    return result;
  } catch (err) {
    throw new Error(`${err.message} [恢复提示: 您稍后可以通过 --check-status "${requestId}" 恢复查询与下载]`);
  }
}

/**
 * Robust CLI argument parser
 */
export function parseCliArgs(args) {
  const result = {
    command: "generate",
    configAction: null,
    prompt: "A beautiful landscape",
    type: "image",
    topic: null,
    model: null,
    models: null,
    defaultModel: null,
    videoModel: null,
    videoModels: null,
    imagePaths: [],
    aspectRatio: "16:9",
    resolution: null,
    videoResolution: null,
    quality: null,
    duration: null,
    checkStatus: null,
    outputDir: null,
    videoOutputDir: null,
    filename: null,
    dryRun: false,
    help: false,
  };

  let startIndex = 0;
  if (args[0] === "config") {
    result.command = "config";
    result.configAction = args[1] && !args[1].startsWith("-") ? args[1] : "get";
    startIndex = args[1] && !args[1].startsWith("-") ? 2 : 1;
  }

  for (let i = startIndex; i < args.length; i++) {
    const arg = args[i];
    const hasNext = i + 1 < args.length;
    const next = args[i + 1];

    if (arg === "--help" || arg === "-h") {
      result.help = true;
    } else if (arg === "--dry-run") {
      result.dryRun = true;
    } else if (arg === "--prompt" && hasNext) {
      result.prompt = next;
      i++;
    } else if (arg === "--type" && hasNext) {
      result.type = next;
      i++;
    } else if (arg === "--topic" && hasNext) {
      result.topic = next;
      i++;
    } else if (arg === "--model" && hasNext) {
      result.model = next;
      i++;
    } else if (arg === "--models" && hasNext) {
      result.models = next;
      i++;
    } else if (arg === "--default-model" && hasNext) {
      result.defaultModel = next;
      i++;
    } else if (arg === "--video-model" && hasNext) {
      result.videoModel = next;
      i++;
    } else if (arg === "--video-models" && hasNext) {
      result.videoModels = next;
      i++;
    } else if ((arg === "--image" || arg === "--images") && next) {
      const parts = next.split(",").map((s) => s.trim()).filter(Boolean);
      parts.forEach((p) => {
        if (!result.imagePaths.includes(p)) result.imagePaths.push(p);
      });
      i++;
    } else if (arg === "--aspect-ratio" && hasNext) {
      result.aspectRatio = next;
      i++;
    } else if (arg === "--resolution" && hasNext) {
      result.resolution = next;
      i++;
    } else if (arg === "--video-resolution" && hasNext) {
      result.videoResolution = next;
      i++;
    } else if (arg === "--quality" && hasNext) {
      result.quality = next;
      i++;
    } else if (arg === "--duration" && hasNext) {
      result.duration = Math.floor(parseFloat(next));
      i++;
    } else if (arg === "--check-status" && hasNext) {
      result.checkStatus = next;
      i++;
    } else if ((arg === "--output-dir" || arg === "--workspace") && hasNext) {
      result.outputDir = next;
      i++;
    } else if (arg === "--video-output-dir" && hasNext) {
      result.videoOutputDir = next;
      i++;
    } else if (arg === "--filename" && hasNext) {
      result.filename = next;
      i++;
    }
  }

  return result;
}

// Robust CLI runner when executed directly (realpath so symlinked installs still run)
const currentFilePath = fileURLToPath(import.meta.url);
const executedFilePath = process.argv[1]
  ? (fs.existsSync(process.argv[1]) ? fs.realpathSync(process.argv[1]) : path.resolve(process.argv[1]))
  : "";

if (currentFilePath === executedFilePath) {
  const parsedArgs = parseCliArgs(process.argv.slice(2));

  if (parsedArgs.help) {
    printHelp();
    process.exit(0);
  }

  if (parsedArgs.command === "config") {
    try {
      if (parsedArgs.configAction === "get") {
        const cfg = loadSkillConfig();
        console.log(`[Grok Imagine Skill] 当前配置 (${resolveSkillConfigPath()}):`);
        console.log(JSON.stringify(cfg, null, 2));
        process.exit(0);
      } else if (parsedArgs.configAction === "set") {
        const cfg = loadSkillConfig();
        const nextCfg = { ...cfg };
        if (parsedArgs.defaultModel || parsedArgs.model) {
          nextCfg.default_model = parsedArgs.defaultModel || parsedArgs.model;
        }
        if (parsedArgs.videoModel) {
          nextCfg.video_model = parsedArgs.videoModel;
        }
        if (parsedArgs.models) {
          nextCfg.models = toList([...cfg.models, ...toList(parsedArgs.models)]);
        }
        if (parsedArgs.videoModels) {
          nextCfg.video_models = toList([...cfg.video_models, ...toList(parsedArgs.videoModels)]);
        }
        if (parsedArgs.resolution !== null) {
          nextCfg.image_resolution = normalizeImageResolution(parsedArgs.resolution);
        }
        if (parsedArgs.videoResolution !== null) {
          nextCfg.video_resolution = normalizeVideoResolution(parsedArgs.videoResolution);
        }
        if (parsedArgs.quality !== null) {
          const q = parsedArgs.quality.trim().toLowerCase();
          if (q && !IMAGE_QUALITIES.includes(q)) {
            throw new Error(`不支持的图片画质 "${parsedArgs.quality}"，可选值: ${IMAGE_QUALITIES.join(", ")}`);
          }
          nextCfg.image_quality = q;
        }
        if (parsedArgs.duration !== null) {
          nextCfg.default_duration = normalizeVideoDuration(parsedArgs.duration);
        }
        if (parsedArgs.outputDir !== null) {
          nextCfg.output_dir = parsedArgs.outputDir;
        }
        if (parsedArgs.videoOutputDir !== null) {
          nextCfg.video_output_dir = parsedArgs.videoOutputDir;
        }
        const saved = saveSkillConfig(nextCfg);
        console.log(`[Grok Imagine Skill] 配置已保存至 ${resolveSkillConfigPath()}:`);
        console.log(JSON.stringify(saved, null, 2));
        process.exit(0);
      } else {
        console.error("错误: 未知 config 操作，请使用 'config get' 或 'config set'。");
        process.exit(1);
      }
    } catch (err) {
      console.error(`\nERROR: ${err.message}`);
      process.exit(1);
    }
  }

  if (parsedArgs.checkStatus) {
    try {
      const result = await checkAndDownloadVideo(parsedArgs.checkStatus, {
        prompt: parsedArgs.prompt,
        topic: parsedArgs.topic,
        outputDir: parsedArgs.outputDir,
        filename: parsedArgs.filename,
      });
      console.log(`\nSUCCESS:\n${result.markdown}`);
      process.exit(0);
    } catch (err) {
      console.error(`\nERROR: ${err.message}`);
      process.exit(1);
    }
  }

  const effectiveDuration = parsedArgs.duration ?? loadSkillConfig().default_duration ?? 6;
  console.log(
    `[Grok Imagine Skill] 开始执行 ${parsedArgs.type} 生成 (时长: ${effectiveDuration}s, 参考图: ${parsedArgs.imagePaths.length}张, dryRun: ${parsedArgs.dryRun})...`
  );

  try {
    if (parsedArgs.type === "video") {
      const result = await generateVideo({
        prompt: parsedArgs.prompt,
        topic: parsedArgs.topic,
        model: parsedArgs.videoModel || parsedArgs.model,
        resolution: parsedArgs.videoResolution ?? parsedArgs.resolution ?? undefined,
        imagePath: parsedArgs.imagePaths[0],
        imagePaths: parsedArgs.imagePaths,
        aspectRatio: parsedArgs.aspectRatio,
        duration: parsedArgs.duration ?? undefined,
        outputDir: parsedArgs.outputDir,
        filename: parsedArgs.filename,
        dryRun: parsedArgs.dryRun,
      });
      console.log(`\nSUCCESS:\n${result.markdown}`);
    } else {
      const result = await generateImage({
        prompt: parsedArgs.prompt,
        model: parsedArgs.model,
        resolution: parsedArgs.resolution ?? undefined,
        quality: parsedArgs.quality ?? undefined,
        imagePath: parsedArgs.imagePaths[0],
        imagePaths: parsedArgs.imagePaths,
        aspectRatio: parsedArgs.aspectRatio,
        outputDir: parsedArgs.outputDir,
        filename: parsedArgs.filename,
        dryRun: parsedArgs.dryRun,
      });
      console.log(`\nSUCCESS:\n${result.markdown}`);
    }
  } catch (err) {
    console.error(`\nERROR: ${err.message}`);
    process.exit(1);
  }
}
