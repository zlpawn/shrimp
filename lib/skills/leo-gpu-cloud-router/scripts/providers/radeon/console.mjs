/**
 * 控制台会话接口 —— 官方 CLI 覆盖不到的那一面。
 *
 * 为什么需要：`rcc serve run` 只能部署审核目录里的模型（`rcc serve list`）。
 * 任意 HuggingFace / ModelScope 权重只有两条路：
 *   1. 控制台 `POST /api/inference`（本模块，只认浏览器会话 cookie）
 *   2. Notebook 里自己 vllm serve + rc-tunnel 暴露
 *
 * 这不是重造 HTTP 客户端：端点都是控制台自己在用的公开接口，路径取自
 * github.com/amd-aim/radeon-cloud-docs 的 api/instances.md。唯一绕不开的是认证 ——
 * 平台没有"用密码换会话"的接口，只能从已登录的 Chrome 导出 cookie。
 */

import { providerPath, readJson } from "../../core/paths.mjs";
import * as bridge from "./bridge.mjs";

export const cookiesFile = () => providerPath("radeon", "cookies.json");

/**
 * pageRequest —— 走浏览器页面上下文的请求。
 *
 * 读操作在 Node 侧用 cookie 能成功；**写操作不行**，会被来源校验拒绝。
 * 这里统一委托给 bridge.mjs，保证 Origin/Referer 由浏览器自动带上。
 */
const pageRequest = (method, apiPath, body = null) => bridge.pageFetch(method, apiPath, body);
export { pageRequest };

export const SITES = {
  cn: "https://developer.amd.com.cn",
  global: "https://radeon-global.anruicloud.com",
};
export const CONSOLE_PREFIX = "/radeon";

const SECRET_KEYS = new Set([
  "api_key",
  "api_token",
  "password",
  "opencode_password",
  "browser_handoff_assertion_field",
  "cookie",
]);

export class ConsoleError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = "ConsoleError";
    Object.assign(this, options);
  }
}

export function siteBase(site = "cn") {
  const base = SITES[site];
  if (!base) throw new ConsoleError(`未知站点 ${site}，可选 ${Object.keys(SITES).join(" / ")}`);
  return base;
}

export function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = SECRET_KEYS.has(key) && val ? "<redacted>" : redact(val);
    }
    return out;
  }
  return value;
}

/** 读控制台会话。只认 cookies.json —— 不做环境变量覆盖，配置必须可见可追溯。 */
export function loadCookieHeader() {
  const file = cookiesFile();
  const data = readJson(file, null);
  if (!data) {
    throw new ConsoleError(
      `缺少控制台会话（${file} 不存在）。运行 \`leo-radeon cookies --refresh\` 从本机 Chrome 导出。`,
    );
  }
  if (data.cookie_header) return String(data.cookie_header);
  const nested = data.result && typeof data.result === "object" ? data.result.cookies : null;
  const cookies = nested || data.cookies || [];
  const pairs = cookies
    .filter((c) => c && c.name && c.value !== undefined && c.value !== null)
    .map((c) => `${c.name}=${c.value}`);
  if (!pairs.length) {
    throw new ConsoleError(`控制台会话文件 ${file} 里没有可用 cookie；重新运行 --cookie-refresh。`);
  }
  return pairs.join("; ");
}

export function hasConsoleSession() {
  try {
    loadCookieHeader();
    return true;
  } catch {
    return false;
  }
}

/**
 * 带控制台会话发一次请求。返回 { status, body }。
 */
export async function request(method, apiPath, { site = "cn", body = null, cookie = null, timeoutMs = 60_000 } = {}) {
  const header = cookie ?? loadCookieHeader();
  const url = `${siteBase(site)}${CONSOLE_PREFIX}${apiPath}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method,
      headers: {
        Accept: "application/json",
        Cookie: header,
        ...(body ? { "Content-Type": "application/json" } : {}),
        "User-Agent": "leo-radeon-cloud/0.1 (console-session)",
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    let parsed = text;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      /* 非 JSON 原样返回 */
    }
    if (res.status === 401) {
      throw new ConsoleError(
        `控制台会话已失效（401）。在 Chrome 重新登录 ${siteBase(site)}${CONSOLE_PREFIX}/，然后运行 --cookie-refresh。`,
      );
    }
    if (res.status === 403) {
      throw new ConsoleError(`权限不足（403）：${String(text).slice(0, 300)}`);
    }
    return { status: res.status, body: parsed };
  } catch (err) {
    if (err instanceof ConsoleError) throw err;
    if (err?.name === "AbortError") {
      throw new ConsoleError(`${method} ${apiPath} 超时（${Math.round(timeoutMs / 1000)}s）`);
    }
    throw new ConsoleError(`${method} ${apiPath} 网络失败：${err.message}`);
  } finally {
    clearTimeout(timer);
  }
}

// ---------------------------- 只读探测 ---------------------------- //

export const me = ({ site = "cn" } = {}) => request("GET", "/api/me", { site }).then((r) => r.body);
export const resourceLabels = ({ site = "cn" } = {}) =>
  request("GET", "/api/me/resource-labels", { site }).then((r) => r.body);
export const inferenceTemplates = ({ site = "cn" } = {}) =>
  request("GET", "/api/inference/templates", { site }).then((r) => r.body);
export const mountableModels = ({ site = "cn" } = {}) =>
  request("GET", "/api/models/mountable", { site }).then((r) => r.body);
export const inferenceCurrent = ({ site = "cn" } = {}) =>
  request("GET", "/api/inference/current", { site }).then((r) => r.body);
export const notebookStatus = ({ site = "cn" } = {}) =>
  request("GET", "/api/notebook/status", { site }).then((r) => r.body);

/**
 * 把日志里带 ANSI 转义与 \r 进度条的内容清洗成可读纯文本。
 *
 * vLLM 的下载进度用 \r 不断覆盖同一行，直接打印会得到几百行残缺进度条。
 * 规则：去掉 ANSI 转义；同一行内只保留 \r 之后的内容（即最终状态）；
 * 丢弃下载/图捕获这类进度行（它们的最终状态没有信息量）。
 */
export function cleanLogs(raw) {
  const text = String(raw || "")
    // 去掉 ANSI 控制序列
    .replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
  const lines = [];
  for (const rawLine of text.split("\n")) {
    // 一行里有多段 \r 时，取最后一段（进度条的真实现状）
    const segments = rawLine.split("\r");
    const line = segments[segments.length - 1].trimEnd();
    if (!line.trim()) continue;
    // 进度条行没有保留价值：真正有价值的是它结束后的总结行
    if (/\d+%\|/.test(line) && /\d+(\.\d+)?(MB|GB)\/s\]/.test(line)) continue;
    if (/^(Downloading|Loading safetensors|Capturing CUDA graphs|Fetching)\b/.test(line) && /\d+\/\d+/.test(line)) continue;
    lines.push(line);
  }
  return lines.join("\n");
}

export const inferenceLogs = async ({ site = "cn", maxChars = 20_000, clean = true } = {}) => {
  const { body } = await request("GET", "/api/inference/current/logs", { site });
  let text;
  if (typeof body === "string") {
    text = body;
  } else if (body && typeof body.container === "string") {
    // 控制台返回 { events: [], container: "..." }；events 一般是空的
    const events = Array.isArray(body.events) && body.events.length
      ? body.events.map((e) => `[${e.timestamp || e.at || ""}] ${e.message || JSON.stringify(e)}`).join("\n")
      : "";
    text = [events, clean ? cleanLogs(body.container) : body.container].filter(Boolean).join("\n");
  } else {
    text = JSON.stringify(body, null, 2);
  }
  // 取末尾：日志最有价值的是最后发生的事
  return text.length > maxChars ? `…（已截断前 ${text.length - maxChars} 字符）\n` + text.slice(-maxChars) : text;
};

// ---------------------------- SSH 公钥管理 ---------------------------- //

/** 列出账号已登记的公钥（不含公钥本身，只有标题与指纹） */
export async function listSshKeys({ site = "cn" } = {}) {
  const { status, body } = await request("GET", "/api/profile/ssh-keys", { site });
  if (status !== 200) throw new ConsoleError(`读取 SSH 公钥失败（HTTP ${status}）`);
  return body.keys || [];
}

/**
 * 删除一个已登记的公钥。id 取自 listSshKeys()。
 * rcc 没有删密钥的命令，只能走控制台接口。
 */
export async function deleteSshKey(id, { site = "cn" } = {}) {
  if (!id) throw new ConsoleError("deleteSshKey 需要密钥 id");
  const { status, body } = await pageRequest("DELETE", `/api/profile/ssh-keys/${encodeURIComponent(id)}`);
  if (![200, 202, 204].includes(status)) {
    throw new ConsoleError(`删除 SSH 公钥失败（HTTP ${status}）：${JSON.stringify(body).slice(0, 300)}`);
  }
  return body;
}

// ---------------------------- 部署任意权重 ---------------------------- //

/** 未显式指定时，从账号 resource-labels 里挑第一个可用资源池与规格 */
export async function pickResource({ site = "cn", podType = null, resourceTemplate = null } = {}) {
  if (podType && resourceTemplate) return { podType, resourceTemplate };
  const labels = (await resourceLabels({ site })).labels || [];
  const pools = labels.filter((l) => l.category === "resource-pool");
  const templates = labels.filter((l) => l.category === "resource-template");
  const chosenPool = podType || (pools[0] && pools[0].id);
  const chosenTemplate = resourceTemplate || (templates[0] && templates[0].id);
  if (!chosenPool || !chosenTemplate) {
    throw new ConsoleError(
      "账号没有已分配的资源池或规格（resource-labels 为空）。请先在控制台确认账号可用的 GPU 资源。",
    );
  }
  return { podType: chosenPool, resourceTemplate: chosenTemplate };
}

/**
 * 用任意 HuggingFace / ModelScope 权重启动 vLLM 模型服务。
 *
 * startCommand 必须是监听 0.0.0.0:8000 的 vllm serve，否则平台路由不通；
 * served model name 必须与 apiModel 一致。
 */
export async function deployCustomModel({
  apiModel,
  startCommand,
  modelSource = "huggingface",
  podType = null,
  resourceTemplate = null,
  site = "cn",
}) {
  const resource = await pickResource({ site, podType, resourceTemplate });
  const body = {
    api_model: apiModel,
    model_source: modelSource,
    start_command: startCommand,
    pod_type: resource.podType,
    resource_template: resource.resourceTemplate,
  };
  // 写操作必须走页面上下文：Node 侧 fetch 会被来源校验拒绝（403 Invalid request origin）
  const { status, body: response } = await pageRequest("POST", "/api/inference", body);
  if (![200, 201, 202].includes(status)) {
    throw new ConsoleError(`启动自定义模型失败（HTTP ${status}）：${JSON.stringify(response).slice(0, 600)}`);
  }
  return { request: body, response, status };
}

/** 用控制台公开模板启动（模板自带经验证的模型、规格与启动命令） */
export async function launchTemplate(templateId, { site = "cn", sshEnabled = false } = {}) {
  const { status, body } = await pageRequest("POST", `/api/templates/${templateId}/launch`, {
    ssh_enabled: sshEnabled,
  });
  if (![200, 201, 202].includes(status)) {
    throw new ConsoleError(`启动模板 ${templateId} 失败（HTTP ${status}）：${JSON.stringify(body).slice(0, 600)}`);
  }
  return body;
}

/** 控制台视角销毁当前模型服务实例（CLI 令牌失效时的兜底） */
export const destroyInference = async ({ site = "cn" } = {}) => {
  const { status, body } = await pageRequest("DELETE", "/api/inference/current");
  if (![200, 202, 204].includes(status)) {
    throw new ConsoleError(`销毁模型服务失败（HTTP ${status}）：${JSON.stringify(body).slice(0, 400)}`);
  }
  return body;
};

/**
 * 轮询到 ready=true。返回实例卡片（含 api_base_url / api_model）。
 */
export async function waitReady({ site = "cn", timeoutMs = 900_000, intervalMs = 5000, poll = inferenceCurrent, onTick = null } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = {};
  while (Date.now() < deadline) {
    last = await poll({ site });
    if (onTick) onTick(last);
    if (last.ready === true) return last;
    if (String(last.status || "") === "failed") {
      throw new ConsoleError(
        `实例启动失败：${last.message || last.reason || "未知原因"}（错误码 ${last.error_code || "无"}）`,
      );
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new ConsoleError(
    `等待实例就绪超时（${Math.round(timeoutMs / 1000)}s），最后状态：${last.status || "未知"}。` +
      `用 logs 查看卡在哪里。实例可能仍在计费，确认后决定是否销毁。`,
  );
}

