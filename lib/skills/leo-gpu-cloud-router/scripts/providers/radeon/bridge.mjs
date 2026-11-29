/**
 * 控制台写操作通道 —— 用 leo-lantern 在**页面上下文**里发请求。
 *
 * 为什么必须这样：控制台的写接口（POST /api/inference 等）有来源校验，
 * 检查的是浏览器自动带的 Origin/Referer。Node 里用 fetch 直接发只会得到
 * `403 Invalid request origin`；在页面里发就等同于用户手点按钮。
 *
 * 这不是绕过安全机制，而是从"假装是浏览器"改成"真的用浏览器发"。
 * 前提：本机 Chrome 已登录 developer.amd.com.cn，leo-lantern 扩展在线。
 *
 * 只用于写操作与需要会话的读操作；官方 rcc CLI 能做的仍然走 rcc。
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { globalConfigFile, readJson } from "../../core/paths.mjs";

export const CONSOLE_ORIGIN = "https://developer.amd.com.cn";
export const CONSOLE_PAGE = `${CONSOLE_ORIGIN}/radeon/`;

export class BridgeError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = "BridgeError";
    Object.assign(this, options);
  }
}

/**
 * 定位 leo-lantern CLI。
 *
 * 只做两件事，不猜目录：
 *   1. 读 config.json 里 agent 记录的 lanternPath（agent 自己会搜索 skill 目录）
 *   2. 试 PATH 上的全局命令（`npm i -g` 之类装过的场景）
 *
 * 为什么不在代码里列一堆 skill 根目录：那是在用代码猜 agent 的安装布局，
 * 既容易过时，也覆盖不全。谁更会找 —— agent 有文件搜索能力，交给它找，
 * 找到后写进 config.json，此后所有命令复用。
 */
export function findLantern() {
  try {
    const configured = readJson(globalConfigFile(), {}).lanternPath;
    if (configured && fs.existsSync(configured)) return configured;
  } catch {
    /* 配置损坏时继续走 PATH */
  }
  return which("leo-lantern");
}

/** 在 PATH 上找一个可执行文件 */
function which(bin) {
  const dirs = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = path.join(dir, bin);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      /* 继续 */
    }
  }
  return null;
}

function runLantern(args, { timeoutMs = 120_000 } = {}) {
  const lantern = findLantern();
  if (!lantern) {
    throw new BridgeError(
      "未配置 leo-lantern 的位置（控制台写操作如 deploy 需要它在真实 Chrome 里发请求）。\n" +
        "  请 agent 定位 leo-lantern 的 scripts/cli/index.mjs 后执行：\n" +
        "    leo-gpu-cloud lantern-path --set <找到的路径>\n" +
        `  记录到 ${globalConfigFile()} 后，所有命令复用，不再询问。\n` +
        "  没有安装就先运行 leo-lantern 的安装流程。",
    );
  }
  return new Promise((resolve, reject) => {
    execFile("node", [lantern, ...args], { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err?.killed) {
        reject(new BridgeError(`leo-lantern ${args[0]} 超时（${Math.round(timeoutMs / 1000)}s）`));
        return;
      }
      let parsed = null;
      try {
        parsed = JSON.parse(String(stdout || "").trim());
      } catch {
        /* 交给调用方判断 */
      }
      resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, data: parsed, stdout: String(stdout || ""), stderr: String(stderr || "") });
    });
  });
}

/**
 * 确保有活动任务组。
 *
 * leo-lantern 的 goto/eval 都作用于"当前任务"，没有任务时会报
 * `no_active_task`。这里幂等地拉起一个：已有任务就复用，没有就新建。
 */
export async function ensureTask() {
  const tasks = await runLantern(["tabs"], { timeoutMs: 30_000 });
  if (tasks.data?.ok) {
    const list = tasks.data.result?.tabs || tasks.data.tabs || [];
    if (list.length) return { reused: true };
  }
  const started = await runLantern(["start-task", "--title", "GPU 云控制台"], { timeoutMs: 90_000 });
  if (!started.data?.ok) {
    throw new BridgeError(
      `创建浏览器任务失败：${(started.stderr || started.stdout || "").slice(-300)}。` +
        "请确认 Chrome 已打开且 leo-lantern 扩展在线。",
    );
  }
  return { reused: false };
}

/** 确保桥接在线；未启动则拉起并等扩展连上 */
export async function ensureBridge() {
  const health = await runLantern(["health"], { timeoutMs: 20_000 });
  if (health.data?.ok) return { started: false };
  const started = await runLantern(["start"], { timeoutMs: 90_000 });
  if (!started.data?.ok) {
    throw new BridgeError(
      `leo-lantern 桥接启动失败：${(started.stderr || started.stdout || "").slice(-300)}。` +
        "请确认 Chrome 已打开且扩展在线。",
    );
  }
  return { started: true, extensionOnline: started.data.extensionOnline };
}

/**
 * 在页面上下文里发一次请求。
 *
 * 先确保有活动任务组（leo-lantern 的命令都作用于当前 task），再 goto 到控制台
 * 页面以取得正确 origin，最后 eval 一段 fetch。
 */
export async function pageFetch(method, apiPath, body = null, { timeoutMs = 120_000 } = {}) {
  await ensureBridge();
  await ensureTask();

  // 确认当前标签页已经在控制台域名下，否则 origin 不对
  const state = await runLantern(["content", "--max-chars=80"], { timeoutMs: 30_000 });
  const currentUrl = state.data?.result?.url || "";
  if (!currentUrl.startsWith(CONSOLE_ORIGIN)) {
    const nav = await runLantern(["goto", CONSOLE_PAGE], { timeoutMs: 90_000 });
    if (!nav.data?.ok) {
      throw new BridgeError(`打开控制台页面失败：${(nav.stderr || nav.stdout || "").slice(-300)}`);
    }
    await runLantern(["wait", "--idle", "--idle-ms", "1500", "--timeout-ms", "20000"], { timeoutMs: 30_000 });
  }

  const script = `
const __res = await fetch(${JSON.stringify(apiPath)}, {
  method: ${JSON.stringify(method)},
  headers: ${JSON.stringify({ Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) })},
  ${body ? `body: ${JSON.stringify(JSON.stringify(body))},` : ""}
  credentials: "same-origin",
});
const __text = await __res.text();
let __parsed;
try { __parsed = __text ? JSON.parse(__text) : {}; } catch { __parsed = __text; }
return { status: __res.status, body: __parsed };
`;

  const tmp = path.join(os.tmpdir(), `leo-gpu-console-${process.pid}-${Date.now()}.js`);
  fs.writeFileSync(tmp, script, "utf8");
  try {
    const result = await runLantern(["eval", "--file", tmp], { timeoutMs });
    if (result.code !== 0) {
      throw new BridgeError(`页面执行失败：${(result.stderr || result.stdout || "").slice(-400)}`);
    }
    const evalResult = result.data?.evalResult;
    if (!evalResult || typeof evalResult.status !== "number") {
      throw new BridgeError(`页面执行没有返回预期结构：${JSON.stringify(result.data).slice(0, 300)}`);
    }
    return { status: evalResult.status, body: evalResult.body };
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* 临时文件清理失败不影响结果 */
    }
  }
}

/** 结束本 skill 打开的 lantern 任务组（只清理自己建的标签页） */
export async function endTask() {
  try {
    await runLantern(["end-task"], { timeoutMs: 60_000 });
  } catch {
    /* 清理失败不抛 */
  }
}
