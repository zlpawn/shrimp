/**
 * rcc 官方 CLI 调用层（amd-oneclick-sdk）。
 *
 * 原则：**不重写 HTTP 客户端**。实例生命周期、审核目录模型部署、SSH exec/cp
 * 全部委托官方 rcc；这里只负责：
 *   1. 定位可执行文件（已安装 → 系统 PATH；未安装 → uv 临时环境）
 *   2. 解析 `--json` 统一外壳（data / error）
 *   3. 把退出码翻成可读结论
 *   4. 按需引导安装（pip / pipx / uv）
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const PACKAGE = "amd-oneclick-sdk";
export const BIN = "rcc";

export const EXIT_MEANING = {
  0: "本地执行成功（不代表实例状态正常，要同时看 JSON 的 status）",
  1: "服务端、网络、TLS 或协议错误",
  2: "用法错误、本地配置有误或认证失败",
  5: "本地等待超时；服务端操作可能仍在进行，用 status/logs 确认",
  130: "被中断；服务端操作不受影响",
};

export class RccError extends Error {
  constructor(message, { code = null, stdout = "", stderr = "" } = {}) {
    super(message);
    this.name = "RccError";
    this.code = code;
    this.stdout = stdout;
    this.stderr = stderr;
  }
}

function which(bin) {
  const paths = (process.env.PATH || "").split(path.delimiter);
  for (const dir of paths) {
    if (!dir) continue;
    const candidate = path.join(dir, bin);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      /* 继续找 */
    }
  }
  return null;
}

/** rcc 会把自己的登录令牌放在 ~/.radeon-cloud/config.json */
export function rccConfigPath() {
  return path.join(os.homedir(), ".radeon-cloud", "config.json");
}

/**
 * 决定用哪种方式执行 rcc。
 * - installed：系统里已有可执行 rcc
 * - uv：用 `uv run --with` 免安装运行（uv 自带缓存，第二次起几乎零开销）
 * - missing：两者都没有
 */
export function resolveRunner() {
  const installed = which(BIN);
  if (installed) return { mode: "installed", command: installed, prefix: [] };
  const uv = which("uv");
  if (uv) return { mode: "uv", command: uv, prefix: ["run", "--quiet", "--with", PACKAGE, BIN] };
  return { mode: "missing", command: null, prefix: [] };
}

/** 安装建议，供 SKILL.md 与 init 命令展示 */
export function installHints() {
  return {
    uv: {
      available: Boolean(which("uv")),
      command: ["uv", "tool", "install", PACKAGE],
      note: "推荐：装一次全局可用，之后不再走临时环境",
      recommended: true,
    },
    pipx: {
      available: Boolean(which("pipx")),
      command: ["pipx", "install", PACKAGE],
      note: "隔离安装到独立环境，不污染系统 Python",
    },
    pip: {
      available: true,
      command: [process.platform === "win32" ? "python" : "python3", "-m", "pip", "install", PACKAGE],
      note: "若报 externally-managed-environment，改用 uv 或 pipx",
    },
    docs: "https://amd-aim.github.io/radeon-cloud-docs/zh-cn/cli/install/",
  };
}

/**
 * 用户同意后真正执行安装。
 *
 * 默认优先 `uv tool install` —— 得到全局可用的 `rcc`，且与临时环境相比
 * 后续调用不再每次多几百毫秒。没有 uv 时按 pipx → pip 顺延。
 */
export async function installCli({ method = "uv", timeoutMs = 300_000 } = {}) {
  const hints = installHints();
  // 默认 uv 不可用时自动降级，避免"同意安装了却装不上"
  let chosen = method;
  if (chosen === "uv" && !hints.uv.available) chosen = hints.pipx.available ? "pipx" : "pip";
  const plan = hints[chosen];
  if (!plan) throw new RccError(`未知安装方式 ${chosen}，可选 uv / pipx / pip`);
  if (chosen !== "pip" && !plan.available) {
    throw new RccError(`没有找到 ${chosen}，改用: ${hints.pip.command.join(" ")}`);
  }
  const [cmd, ...args] = plan.command;
  const result = await execSyncCapture(cmd, args, timeoutMs);
  // PATH 里可能还没刷新 ulimit；直接看 uv 的 bin 目录
  const runner = resolveRunner();
  return {
    method: chosen,
    command: plan.command,
    ...result,
    installed: runner.mode === "installed",
    binary: runner.mode === "installed" ? runner.command : null,
  };
}

/** 卸载（用户想清理时用） */
export async function uninstallCli({ method = "uv", timeoutMs = 180_000 } = {}) {
  const command =
    method === "pipx"
      ? ["pipx", "uninstall", PACKAGE]
      : method === "pip"
        ? [process.platform === "win32" ? "python" : "python3", "-m", "pip", "uninstall", "-y", PACKAGE]
        : ["uv", "tool", "uninstall", PACKAGE];
  const [cmd, ...args] = command;
  return { method, command, ...(await execSyncCapture(cmd, args, timeoutMs)) };
}

function execSyncCapture(command, args, timeoutMs) {
  return new Promise((resolve) => {
    execFile(command, args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err?.code ?? 0, stdout: String(stdout || ""), stderr: String(stderr || "") });
    });
  });
}

/**
 * 执行 rcc 子命令。`--json` 必须放在子命令前，rcc 的全局参数才生效。
 */
export function runRcc(args, { timeoutMs = 600_000, account = null, apiMode = null, siteUrl = null } = {}) {
  const runner = resolveRunner();
  if (runner.mode === "missing") {
    throw new RccError(
      `没有找到 rcc，也没有找到 uv。安装其一后重试：\n` +
        `  uv tool install ${PACKAGE}\n` +
        `  pipx install ${PACKAGE}\n` +
        `  python3 -m pip install ${PACKAGE}\n` +
        `文档：${installHints().docs}`,
    );
  }
  const argv = [...runner.prefix, "--json", "--quiet"];
  if (account) argv.push("-A", account);
  if (apiMode) argv.push("--api-mode", apiMode);
  argv.push(...args);

  return new Promise((resolve, reject) => {
    execFile(
      runner.command,
      argv,
      {
        timeout: timeoutMs,
        maxBuffer: 32 * 1024 * 1024,
        env: {
          ...process.env,
          PYTHONUNBUFFERED: "1",
          ...(siteUrl ? { RCC_URL: siteUrl } : {}),
        },
      },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
        if (err?.killed) {
          reject(
            new RccError(
              `rcc ${args.join(" ")} 超过 ${Math.round(timeoutMs / 1000)}s 未返回。` +
                `创建类命令可能仍在服务端进行，请用 status 确认后再决定。`,
              { code: 5, stdout, stderr },
            ),
          );
          return;
        }
        // 成功结果在 stdout；**错误对象的 JSON 在 stderr**（rcc 把诊断信息写 stderr）。
        // 两个流都要解析，否则失败时只剩一个空洞的退出码。
        let data = parseJsonLoose(stdout);
        if (!data || !Object.keys(data).length) {
          const fromErr = parseJsonLoose(stderr);
          if (fromErr && Object.keys(fromErr).length) data = fromErr;
        }
        resolve({ code, data, stdout: String(stdout || ""), stderr: String(stderr || ""), mode: runner.mode });
      },
    );
  });
}

/**
 * rcc 的 stdout 可能是一串 NDJSON 事件（进度 + 最终结果），也可能被进度行包裹。
 *
 * 规则：按行解析所有完整 JSON 对象，取**最后一个非事件对象**；事件对象带
 * `type: "event"`，最终结果带 `command` + `data`。都取不到就按前缀扫描兜底。
 */
export function parseJsonLoose(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return {};

  // 1) 整段就是一个 JSON 文档
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object") return parsed;
    return { data: parsed };
  } catch {
    /* 按行继续 */
  }

  // 2) 逐行解析，跳过事件，保留最后一个结果对象
  const objects = [];
  for (const line of trimmed.split("\n")) {
    const candidate = line.trim();
    if (!candidate.startsWith("{")) continue;
    try {
      const obj = JSON.parse(candidate);
      if (obj && typeof obj === "object") objects.push(obj);
    } catch {
      /* 该行不完整，交给第 3 步 */
    }
  }
  const results = objects.filter((obj) => obj.type !== "event");
  if (results.length) return results[results.length - 1];
  if (objects.length) return objects[0];

  // 3) 兜底：扫描第一个能完整解析的对象（处理跨行 JSON）
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] !== "{") continue;
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let j = i; j < trimmed.length; j += 1) {
      const ch = trimmed[j];
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === "{") depth += 1;
      else if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          try {
            return JSON.parse(trimmed.slice(i, j + 1));
          } catch {
            break;
          }
        }
      }
    }
  }
  return {};
}

/** 统一取业务数据：rcc 把契约字段放在 data 下 */
export function payload(result) {
  if (result?.data && typeof result.data.data === "object" && result.data.data !== null) {
    return result.data.data;
  }
  return result?.data || {};
}

/** 失败即抛，消息里带退出码语义与 rcc 原始错误 */
export function check(result, what) {
  if (result.code === 0) return payload(result);
  const error = result.data?.error;
  const hint = typeof error === "object" && error ? error.message : error;
  const meaning = EXIT_MEANING[result.code] || `退出码 ${result.code}`;
  throw new RccError(
    `${what}失败：${meaning}${hint ? `（${hint}）` : ""}`,
    { code: result.code, stdout: result.stdout, stderr: result.stderr },
  );
}

/** 从 rcc 的失败响应里取出可读原因；已登录但业务失败时也能用 */
export function errorMessage(result) {
  const error = result?.data?.error;
  if (error && typeof error === "object") {
    return error.message || error.code || "未知错误";
  }
  if (typeof error === "string" && error) return error;
  const raw = String(result?.stderr || "").trim();
  if (raw) {
    const parsed = parseJsonLoose(raw);
    if (parsed?.error?.message) return parsed.error.message;
    return raw.slice(-400);
  }
  return `退出码 ${result?.code ?? "?"}`;
}

// ---------------------------- 语义化封装 ---------------------------- //

export const doctor = (opts) => runRcc(["doctor"], opts);
export const authStatus = (opts) => runRcc(["auth", "status"], opts);
export const authLogin = ({ noBrowser = false, account = null, site = "china", timeoutMs = 330_000 } = {}) =>
  runRcc(
    ["auth", "login", ...(noBrowser ? ["--no-browser"] : []), ...(site ? ["--site", site] : []), ...(account ? ["-A", account] : [])],
    { timeoutMs },
  );

/**
 * 设备码登录：只取一次性授权链接，不阻塞等待批准。
 *
 * rcc 的 auth login 会打印 verification_url 后一直轮询；这里设短超时拿到链接就
 * 中断，交给人类在浏览器里批准，之后另起一次 login 完成轮询即可。
 */
export function authLoginStart({ site = "china", account = null } = {}) {
  return new Promise((resolve) => {
    const runner = resolveRunner();
    if (runner.mode === "missing") {
      resolve({
        ok: false,
        error:
          `没有找到 rcc，也没有找到 uv。安装：uv tool install ${PACKAGE}（或 pipx / pip）。` +
          `文档：${installHints().docs}`,
      });
      return;
    }
    // 两个坑：1) 不能加 --quiet，它会把 authorization_required 事件吞掉；
    // 2) 一次性授权链接打在 **stderr**（stdout 只留最终结果），所以两个流都要扫。
    const argv = [...runner.prefix, "--json", "auth", "login", "--no-browser", "--site", site, ...(account ? ["-A", account] : [])];
    let settled = false;
    const finish = (url) => {
      if (settled) return;
      settled = true;
      resolve({ ok: true, verificationUrl: url, mode: runner.mode });
      setTimeout(() => child.kill(), 100);
    };
    const findUrl = (buf) => (String(buf || "").match(/https?:\/\/[^\s"'\\]+/) || [])[0] || null;
    const child = execFile(
      runner.command,
      argv,
      { timeout: 20_000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, PYTHONUNBUFFERED: "1" } },
      (err, stdout, stderr) => {
        finish(findUrl(stderr) || findUrl(stdout));
      },
    );
    const onChunk = (chunk) => {
      const url = findUrl(chunk);
      if (url) finish(url);
    };
    child.stdout?.on("data", onChunk);
    child.stderr?.on("data", onChunk);
  });
}
export const status = (opts) => runRcc(["status"], opts);
export const credits = (opts) => runRcc(["credits", "status"], opts);
export const catalog = ({ kind = null, search = null, ...opts } = {}) =>
  search ? runRcc(["catalog", "search", search], opts) : runRcc(["catalog", "list", ...(kind ? ["--kind", kind] : [])], opts);
export const capabilities = (opts) => runRcc(["capabilities"], opts);
export const ps = (opts) => runRcc(["ps"], opts);
export const describe = (opts) => runRcc(["describe"], opts);
export const events = (opts) => runRcc(["events"], opts);

export const instanceCreate = (
  { env = null, podType = null, resourceTemplate = null, usePvc = null, noSsh = false, noWait = false, idempotencyKey = null } = {},
  opts = {},
) => {
  const args = ["instance", "create"];
  if (env) args.push("--env", env);
  if (podType) args.push("--pod-type", podType);
  if (resourceTemplate) args.push("--resource-template", resourceTemplate);
  if (usePvc === true) args.push("--use-pvc");
  if (usePvc === false) args.push("--no-pvc");
  if (noSsh) args.push("--no-ssh");
  if (noWait) args.push("--no-wait");
  if (idempotencyKey) args.push("--idempotency-key", idempotencyKey);
  return runRcc(args, { timeoutMs: 900_000, ...opts });
};

export const instanceStatus = ({ watch = false, interval = 3, timeout = 0 } = {}, opts = {}) => {
  const args = ["instance", "status"];
  if (watch) args.push("--watch", "--interval", String(interval), "--timeout", String(timeout));
  return runRcc(args, { timeoutMs: watch ? 0 : 120_000, ...opts });
};

export const instanceLogs = (opts) => runRcc(["instance", "logs"], opts);
export const instanceDelete = (opts) => runRcc(["instance", "delete", "--yes"], { timeoutMs: 300_000, ...opts });
export const instanceSshPrint = (opts) => runRcc(["instance", "ssh", "--print"], opts);

/**
 * 上传 SSH 公钥。必须在**启动实例之前**完成 —— 启动后再加不生效，
 * 需要重新启动实例才会带新密钥（官方文档明确）。
 */
export const instanceAddKey = ({ identityFile = null, ...opts } = {}) =>
  runRcc(["instance", "add-key", ...(identityFile ? ["--identity-file", identityFile] : [])], { timeoutMs: 120_000, ...opts });
export const instanceOpenPrint = (opts) => runRcc(["instance", "open", "--print"], opts);

/** 在实例上执行命令；命令必须在 `--` 之后，否则会被 rcc 解析器吃掉 */
export const execCommand = (command, opts = {}) => {
  const argv = ["exec", "--", ...(Array.isArray(command) ? command : [command])];
  return runRcc(argv, { timeoutMs: 300_000, ...opts });
};

/**
 * 真正在实例上执行命令并拿到 stdout。
 *
 * ⚠️ 必须**不带 `--json`**：rcc 在 --json 模式下对 exec 只返回 SSH 命令预览、
 * 不执行（源码 access_commands.py 里 `if args.json: ... return 0`）。
 * 所以这里直接用子进程跑 rcc，拿到真实输出。
 */
export const execCapture = (command, { timeoutMs = 300_000, tty = false } = {}) => {
  const runner = resolveRunner();
  if (runner.mode === "missing") {
    throw new RccError(
      `没有找到 rcc，也没有找到 uv。安装：uv tool install ${PACKAGE}。文档：${installHints().docs}`,
    );
  }
  // 用户传入的是一整条 shell 命令（可能含空格、引号、管道），
  // 必须让远端 shell 去解析它，所以包成 sh -lc '<command>'。
  // 直接把整串当单个 argv 传会导致 "df -h /workspace: command not found"。
  const remote = Array.isArray(command) ? command : [String(command)];
  // 单条字符串命令用 sh -lc 包一层，让远端 shell 解析空格/管道/引号
  const wrapped = Array.isArray(command) ? remote : ["sh", "-lc", remote[0]];
  const argv = [...runner.prefix, "exec", ...(tty ? ["-t"] : []), "--", ...wrapped];
  return new Promise((resolve, reject) => {
    execFile(
      runner.command,
      argv,
      { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, PYTHONUNBUFFERED: "1" } },
      (err, stdout, stderr) => {
        if (err?.killed) {
          reject(new RccError(`exec 超时（${Math.round(timeoutMs / 1000)}s）`, { stdout, stderr }));
          return;
        }
        const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
        resolve({ code, stdout: String(stdout || ""), stderr: String(stderr || "") });
      },
    );
  });
};

/** 本地与实例间拷贝；远端路径用 `instance:` 前缀 */
export const copyFile = (src, dst, { recursive = false, ...opts } = {}) =>
  runRcc(["cp", ...(recursive ? ["-r"] : []), src, dst], { timeoutMs: 1_800_000, ...opts });

/**
 * 真正执行 scp 传输。
 *
 * ⚠️ 与 exec 同样的问题：rcc 在 `--json` 下对 cp 只打印 scp 命令不执行
 * （源码 access_commands.py 里 `if args.json: ... return 0`）。必须不带 --json。
 */
export const copyFileReal = (src, dst, { recursive = false, timeoutMs = 1_800_000 } = {}) => {
  const runner = resolveRunner();
  if (runner.mode === "missing") {
    throw new RccError(`没有找到 rcc，也没有找到 uv。安装：uv tool install ${PACKAGE}`);
  }
  const argv = [...runner.prefix, "cp", ...(recursive ? ["-r"] : []), src, dst];
  return new Promise((resolve, reject) => {
    execFile(
      runner.command,
      argv,
      { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, PYTHONUNBUFFERED: "1" } },
      (err, stdout, stderr) => {
        if (err?.killed) {
          reject(new RccError(`cp 超时（${Math.round(timeoutMs / 1000)}s）`, { stdout, stderr }));
          return;
        }
        const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
        resolve({ code, stdout: String(stdout || ""), stderr: String(stderr || "") });
      },
    );
  });
};

export const serveList = (opts) => runRcc(["serve", "list"], { apiMode: "v2", ...opts });
export const serveRun = (model, { podType = null, resourceTemplate = null, ...opts } = {}) => {
  const args = ["serve", "run", model];
  if (podType) args.push("--pod-type", podType);
  if (resourceTemplate) args.push("--resource-template", resourceTemplate);
  return runRcc(args, { timeoutMs: 1_800_000, apiMode: "v2", ...opts });
};
export const serveStatus = ({ watch = false } = {}, opts = {}) =>
  runRcc(["serve", "status", ...(watch ? ["--watch"] : [])], { timeoutMs: watch ? 0 : 120_000, apiMode: "v2", ...opts });
export const serveLogs = (opts) => runRcc(["serve", "logs"], { apiMode: "v2", ...opts });
/** 传 outputFile 时由 rcc 以 0600 写盘且不打印密钥 —— 唯一安全的方式 */
export const serveCredentials = ({ outputFile = null, ...opts } = {}) =>
  runRcc(["serve", "credentials", ...(outputFile ? ["--output-file", outputFile] : [])], { apiMode: "v2", ...opts });
export const serveProbe = (opts) => runRcc(["serve", "probe"], { timeoutMs: 180_000, apiMode: "v2", ...opts });

export const applySpec = (file, { dryRun = false, ...opts } = {}) =>
  runRcc(["apply", "-f", file, ...(dryRun ? ["--dry-run"] : [])], { timeoutMs: 1_800_000, ...opts });
export const diffSpec = (file, opts = {}) => runRcc(["diff", "-f", file], opts);
