#!/usr/bin/env node

/**
 * lark-doc-diff.mjs
 *
 * 通用飞书单文档章节级增量 Diff 追踪与两阶段发布引擎（归属 leo-article-relay）：
 * - 所有私有文档 URL、SSH 主机名、目标仓库/部署路径均保存在仓库外的
 *   `~/.shrimp/skills/leo-article-relay/doc-diff-sources.json`，代码零硬编码；
 * - 防风控节流：源级冷却门控（minIntervalHours）、周末 0 请求跳过、本地随机抖动（--local-jitter）、
 *   先轻量 `wiki +node-get` 探测 `obj_edit_time`（无变化不拉正文）；
 * - 代码块感知的 Markdown 章节解析器：按 `# 分类` + `## 条目` 切分，剥离飞书布局标签与
 *   AI 自动生成的图片 alt-text，确保条目级 SHA-256 哈希稳定零误报；
 * - 两阶段状态机：`check` 生成 `pending-diff.md` 交由 AI 或人工精编合入目标文件，
 *   待 `publish`（可选镜像部署 + 限定范围 Git 提交推送）成功后才推进已同步基线水位。
 */

import crypto from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_MIN_INTERVAL_HOURS = 48;
export const DEFAULT_TIMEZONE = "Asia/Shanghai";

// ================= 路径与多源注册表（仓库外隔离） =================

export function resolveHome(filepath) {
  if (!filepath) return filepath;
  if (filepath === "~") return os.homedir();
  if (filepath.startsWith("~/") || filepath.startsWith("~\\")) {
    return path.join(os.homedir(), filepath.slice(2));
  }
  return path.resolve(filepath);
}

export function getBaseDir() {
  if (process.env.LARK_DOC_DIFF_DIR) {
    return resolveHome(process.env.LARK_DOC_DIFF_DIR);
  }
  return path.join(os.homedir(), ".shrimp", "skills", "leo-article-relay");
}

export function getSourcesConfigPath() {
  return path.join(getBaseDir(), "doc-diff-sources.json");
}

export function getSourceStateDir(sourceId) {
  const safeId = String(sourceId || "default").replace(/[^a-zA-Z0-9._-]+/g, "_");
  return path.join(getBaseDir(), "doc-diff-state", safeId);
}

export function getSourceStatePath(sourceId) {
  return path.join(getSourceStateDir(sourceId), "state.json");
}

export function getSourceSnapshotsDir(sourceId) {
  return path.join(getSourceStateDir(sourceId), "snapshots");
}

export function readSourcesRegistry() {
  const cfgPath = getSourcesConfigPath();
  if (!fs.existsSync(cfgPath)) return { version: 1, sources: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8").replace(/^\uFEFF/, ""));
    return {
      version: 1,
      sources: parsed?.sources && typeof parsed.sources === "object" ? parsed.sources : {},
    };
  } catch {
    return { version: 1, sources: {} };
  }
}

export function writeSourcesRegistry(registry) {
  const cfgPath = getSourcesConfigPath();
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  fs.writeFileSync(cfgPath, JSON.stringify(registry, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
}

export function upsertSource(sourceDef) {
  const id = String(sourceDef?.id || "").trim();
  if (!id) throw new Error("source.id 不能为空");
  if (!sourceDef?.docUrl) throw new Error("source.docUrl 不能为空");

  const registry = readSourcesRegistry();
  const prev = registry.sources[id] || {};
  const next = {
    id,
    name: sourceDef.name || prev.name || id,
    docUrl: sourceDef.docUrl,
    host: sourceDef.host ?? prev.host ?? null, // null 表示本机直跑 lark-cli；字符串表示通过 leo-workspace-router SSH
    minIntervalHours:
      sourceDef.minIntervalHours !== undefined
        ? Number(sourceDef.minIntervalHours)
        : (prev.minIntervalHours ?? DEFAULT_MIN_INTERVAL_HOURS),
    skipWeekends: sourceDef.skipWeekends !== undefined ? Boolean(sourceDef.skipWeekends) : (prev.skipWeekends ?? true),
    timezone: sourceDef.timezone || prev.timezone || DEFAULT_TIMEZONE,
    publish: sourceDef.publish !== undefined ? sourceDef.publish : (prev.publish ?? null),
    updatedAt: new Date().toISOString(),
  };

  registry.sources[id] = next;
  writeSourcesRegistry(registry);
  return next;
}

export function resolveSourceConfig(sourceId, overrides = {}) {
  const registry = readSourcesRegistry();
  const saved = sourceId ? registry.sources[sourceId] : null;

  if (!saved && !overrides.docUrl) {
    const available = Object.keys(registry.sources);
    throw new Error(
      sourceId
        ? `未找到同步源 "${sourceId}"。已注册源：${available.length ? available.join(", ") : "(空)"}。请先执行 add-source 注册。`
        : `请通过 --source <id> 指定已注册同步源（或显式传入 --doc-url）。`
    );
  }

  const base = saved || {
    id: sourceId || "adhoc",
    name: sourceId || "adhoc",
    docUrl: overrides.docUrl,
    host: null,
    minIntervalHours: DEFAULT_MIN_INTERVAL_HOURS,
    skipWeekends: true,
    timezone: DEFAULT_TIMEZONE,
    publish: null,
  };

  return {
    ...base,
    ...Object.fromEntries(Object.entries(overrides).filter(([, v]) => v !== undefined && v !== null)),
  };
}

export function readSourceState(sourceId) {
  const statePath = getSourceStatePath(sourceId);
  const empty = {
    version: 1,
    sourceId,
    lastAttemptAt: null,
    lastCheckedAt: null,
    lastSyncedAt: null,
    lastObjEditTime: null,
    lastRevisionId: null,
    lastTitle: null,
    entries: {},
    pending: null,
  };
  if (!fs.existsSync(statePath)) return empty;
  try {
    const parsed = JSON.parse(fs.readFileSync(statePath, "utf8").replace(/^\uFEFF/, ""));
    return {
      ...empty,
      ...parsed,
      entries: parsed?.entries && typeof parsed.entries === "object" ? parsed.entries : {},
    };
  } catch {
    return empty;
  }
}

export function writeSourceState(sourceId, state) {
  const statePath = getSourceStatePath(sourceId);
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
}

// ================= 时间、冷却与抖动 =================

export function isWeekendInTimezone(date = new Date(), timeZone = DEFAULT_TIMEZONE) {
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(date);
  return weekday === "Sat" || weekday === "Sun";
}

export function getCooldownStatus(lastCheckedAt, minIntervalHours, nowMs = Date.now()) {
  if (!lastCheckedAt || !minIntervalHours || minIntervalHours <= 0) {
    return { inCooldown: false, elapsedHours: null, remainingHours: 0 };
  }
  const lastMs = Date.parse(lastCheckedAt);
  if (!Number.isFinite(lastMs)) {
    return { inCooldown: false, elapsedHours: null, remainingHours: 0 };
  }
  const elapsedHours = (nowMs - lastMs) / (1000 * 60 * 60);
  const remainingHours = Math.max(0, minIntervalHours - elapsedHours);
  return {
    inCooldown: elapsedHours < minIntervalHours,
    elapsedHours: Number(elapsedHours.toFixed(2)),
    remainingHours: Number(remainingHours.toFixed(2)),
  };
}

export function parseJitterRangeMinutes(spec) {
  const m = String(spec || "").trim().match(/^(\d+(?:\.\d+)?)\s*[-~:]\s*(\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const minMin = Math.max(0, Number(m[1]));
  const maxMin = Math.max(minMin, Number(m[2]));
  return { minMin, maxMin };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ================= JSON 提取与错误分类 =================

export function extractFirstJson(text) {
  if (!text || typeof text !== "string") return null;
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first === -1 || last <= first) return null;
  try {
    return JSON.parse(text.slice(first, last + 1));
  } catch {
    return null;
  }
}

export function detectRemoteAbortReason(outputText = "") {
  const lower = String(outputText || "").toLowerCase();
  if (
    lower.includes("lark-cli: command not found") ||
    lower.includes("lark-cli not found") ||
    lower.includes("enoent")
  ) {
    return "PREFLIGHT_FAILED";
  }
  if (
    lower.includes("auth") &&
    (lower.includes("expired") ||
      lower.includes("login") ||
      lower.includes("unauthorized") ||
      lower.includes("invalid_token") ||
      lower.includes("not logged in") ||
      lower.includes("99991663") ||
      lower.includes("99991668"))
  ) {
    return "AUTH_EXPIRED";
  }
  if (
    lower.includes("429") ||
    lower.includes("rate limit") ||
    lower.includes("too many requests") ||
    lower.includes("frequency limit") ||
    lower.includes("99991400")
  ) {
    return "RATE_LIMIT";
  }
  if (
    lower.includes("connection refused") ||
    lower.includes("connection timed out") ||
    lower.includes("could not resolve hostname") ||
    lower.includes("permission denied (publickey")
  ) {
    return "SSH_ERROR";
  }
  return null;
}

// ================= 代码块感知的飞书 Markdown 清洗与解析 =================

export function sha256(text) {
  return crypto.createHash("sha256").update(String(text || ""), "utf8").digest("hex");
}

export function cleanHeadingTitle(raw) {
  return String(raw || "")
    .replace(/^#{1,6}\s+/, "")
    .replace(/\*\*/g, "")
    .replace(/__/g, "")
    .replace(/`/g, "")
    .trim();
}

export function cleanEntryMarkdown(rawBody) {
  const lines = String(rawBody || "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let inFence = false;

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (/^```/.test(trimmed)) {
      inFence = !inFence;
      out.push(raw);
      continue;
    }

    if (inFence) {
      out.push(raw);
      continue;
    }

    const cleaned = raw
      .replace(/<\/?(?:grid|column|callout|quote-container|tabs|tab)\b[^>]*>/gi, "")
      .replace(/<figure\b[^>]*>[\s\S]*?<\/figure>/gi, "")
      .replace(/<img\b[^>]*\/?>/gi, "")
      .replace(/<cite\b[^>]*>[\s\S]*?<\/cite>/gi, "")
      .replace(/!\[[^\]]*\]\(https?:\/\/[^)]*(?:feishu\.cn|larkoffice\.com)\/file\/[^)]*\)/gi, "")
      .replace(/<p\b[^>]*>/gi, "\n")
      .replace(/<\/p>/gi, "\n")
      .replace(/<br\s*\/?>/gi, "\n");

    for (const seg of cleaned.split("\n")) {
      if (seg.trim() === "---") continue;
      out.push(seg.trimEnd());
    }
  }

  return out
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function normalizeForHash(cleanText) {
  return String(cleanText || "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .join("\n");
}

export function parseFeishuDocSections(markdown) {
  const text = String(markdown || "").replace(/\r\n/g, "\n");
  const titleMatch = text.match(/<title>([^<]+)<\/title>/i);
  const docTitle = titleMatch ? titleMatch[1].trim() : null;

  const lines = text.split("\n");
  let inFence = false;
  let currentCategory = "未分类";
  let currentEntry = null;
  const rawEntries = [];

  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx];
    const trimmed = raw.trim();

    if (/^```/.test(trimmed)) {
      inFence = !inFence;
      if (currentEntry) currentEntry.lines.push(raw);
      continue;
    }

    if (!inFence && /^#\s+/.test(trimmed)) {
      if (currentEntry) {
        rawEntries.push(currentEntry);
        currentEntry = null;
      }
      currentCategory = cleanHeadingTitle(trimmed);
      continue;
    }

    if (!inFence && /^##\s+/.test(trimmed)) {
      if (currentEntry) {
        rawEntries.push(currentEntry);
      }
      currentEntry = {
        category: currentCategory,
        title: cleanHeadingTitle(trimmed),
        startLine: idx + 1,
        lines: [],
      };
      continue;
    }

    if (currentEntry) {
      currentEntry.lines.push(raw);
    }
  }

  if (currentEntry) {
    rawEntries.push(currentEntry);
  }

  const keyCounter = new Map();
  const entries = [];

  for (const item of rawEntries) {
    const cleanText = cleanEntryMarkdown(item.lines.join("\n"));
    if (!cleanText) continue;

    const baseKey = `${item.category}::${item.title}`;
    const seen = keyCounter.get(baseKey) || 0;
    keyCounter.set(baseKey, seen + 1);
    const key = seen === 0 ? baseKey : `${baseKey}#${seen + 1}`;
    const normalized = normalizeForHash(cleanText);
    const contentHash = sha256(normalized);

    entries.push({
      key,
      category: item.category,
      title: item.title,
      startLine: item.startLine,
      contentHash,
      charCount: cleanText.length,
      cleanText,
    });
  }

  return { docTitle, entries };
}

export function buildEntriesIndex(entries = []) {
  const index = {};
  for (const e of entries) {
    index[e.key] = {
      key: e.key,
      category: e.category,
      title: e.title,
      contentHash: e.contentHash,
      charCount: e.charCount,
    };
  }
  return index;
}

export function diffDocEntries(prevEntriesMap = {}, nextEntriesList = []) {
  const prevMap = prevEntriesMap || {};
  const nextKeys = new Set();

  const added = [];
  const modified = [];
  const unchanged = [];
  const removed = [];

  for (const next of nextEntriesList) {
    nextKeys.add(next.key);
    const prev = prevMap[next.key];
    if (!prev) {
      added.push(next);
    } else if ((prev.contentHash || prev.promptHash) !== next.contentHash) {
      modified.push({
        ...next,
        prevHash: prev.contentHash || prev.promptHash,
        prevCharCount: prev.charCount ?? null,
      });
    } else {
      unchanged.push(next);
    }
  }

  for (const [key, prev] of Object.entries(prevMap)) {
    if (!nextKeys.has(key)) {
      removed.push({
        key,
        category: prev.category,
        title: prev.title,
        prevHash: prev.contentHash || prev.promptHash,
      });
    }
  }

  return { added, modified, removed, unchanged };
}

export function renderPendingDiffMarkdown({
  sourceId,
  docTitle,
  objEditTime,
  revisionId,
  updatedAt,
  diff,
}) {
  const lines = [
    `# 飞书单文档增量变更清单 (Pending Diff)`,
    ``,
    `- **同步源**：\`${sourceId}\``,
    `- **文档标题**：${docTitle || sourceId}`,
    `- **obj_edit_time**：\`${objEditTime || "unknown"}\`（updated_at: \`${updatedAt || "unknown"}\`）`,
    `- **revision_id**：\`${revisionId ?? "unknown"}\``,
    `- **变更统计**：新增 **${diff.added.length}** 条 / 修改 **${diff.modified.length}** 条 / 移除 **${diff.removed.length}** 条 / 未变更 **${diff.unchanged.length}** 条`,
    ``,
  ];

  if (diff.added.length > 0) {
    lines.push(`## 一、新增条目 (${diff.added.length})`, ``);
    for (const item of diff.added) {
      lines.push(`### [新增] [${item.category}] ${item.title}`, ``, item.cleanText, ``, `---`, ``);
    }
  }

  if (diff.modified.length > 0) {
    lines.push(`## 二、修改条目 (${diff.modified.length})`, ``);
    for (const item of diff.modified) {
      lines.push(
        `### [修改] [${item.category}] ${item.title}`,
        ``,
        `- 字符数变化：${item.prevCharCount ?? "?"} -> ${item.charCount}`,
        ``,
        item.cleanText,
        ``,
        `---`,
        ``
      );
    }
  }

  if (diff.removed.length > 0) {
    lines.push(`## 三、源文档中已移除/更名条目 (${diff.removed.length})`, ``);
    for (const item of diff.removed) {
      lines.push(`- [${item.category}] ${item.title} (\`${item.key}\`)`);
    }
    lines.push(``);
  }

  return lines.join("\n");
}

// ================= 本机 / 远端 lark-cli 执行通道 =================

export async function loadRunRemoteCommand() {
  const candidates = [
    path.resolve(__dirname, "../../leo-workspace-router/scripts/core/remote-exec.mjs"),
    path.join(os.homedir(), ".agents", "skills", "leo-workspace-router", "scripts", "core", "remote-exec.mjs"),
    path.join(os.homedir(), ".gemini", "config", "skills", "leo-workspace-router", "scripts", "core", "remote-exec.mjs"),
    path.join(os.homedir(), ".shrimp", "skills", "leo-workspace-router", "scripts", "core", "remote-exec.mjs"),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      const mod = await import(`file://${p}`);
      if (typeof mod?.runRemoteCommand === "function") {
        return mod.runRemoteCommand;
      }
    }
  }
  throw new Error("未找到 leo-workspace-router 的 remote-exec.mjs，请确认已安装 leo-workspace-router。");
}

function shellQuote(arg) {
  return `'${String(arg).replace(/'/g, `'\\''`)}'`;
}

function buildRemoteLarkShell(larkArgs) {
  return [
    'export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.npm-global/bin:$PATH"',
    'if [ -d "$HOME/.nvm/versions/node" ]; then',
    '  NVM_BIN=$(ls -d "$HOME"/.nvm/versions/node/*/bin 2>/dev/null | tail -n 1)',
    '  [ -n "$NVM_BIN" ] && export PATH="$NVM_BIN:$PATH"',
    "fi",
    `lark-cli ${larkArgs.map(shellQuote).join(" ")}`,
  ].join("\n");
}

function execFileAsync(bin, args, options = {}) {
  return new Promise((resolve) => {
    execFile(bin, args, { maxBuffer: 20 * 1024 * 1024, ...options }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        code: error ? error.code ?? 1 : 0,
        stdout: String(stdout || "").trim(),
        stderr: String(stderr || "").trim(),
      });
    });
  });
}

async function execLarkCli(larkArgs, { host, timeoutMs = 60000, runRemoteCommand } = {}) {
  if (host) {
    const runner = runRemoteCommand || (await loadRunRemoteCommand());
    return runner(host, buildRemoteLarkShell(larkArgs), { timeoutMs });
  }
  return execFileAsync("lark-cli", larkArgs, { timeout: timeoutMs });
}

export function isWikiUrl(docUrl) {
  return String(docUrl || "").includes("/wiki/");
}

export async function fetchDocMeta(docUrl, execOpts = {}) {
  if (!isWikiUrl(docUrl)) {
    return { ok: true, supportedMeta: false, title: null, objEditTime: null, updatedAt: null };
  }
  const res = await execLarkCli(["wiki", "+node-get", "--node-token", docUrl, "--json"], {
    ...execOpts,
    timeoutMs: 45000,
  });
  const combined = `${res.stdout || ""}\n${res.stderr || ""}`;
  const abortedReason = detectRemoteAbortReason(combined);
  if (abortedReason) {
    return { ok: false, abortedReason, error: combined.trim().slice(0, 500) };
  }
  const json = extractFirstJson(res.stdout || "");
  if (!json || json.ok === false) {
    const errText = json?.error?.message || combined.trim() || "wiki +node-get failed";
    return {
      ok: false,
      abortedReason: detectRemoteAbortReason(errText) || "META_FETCH_FAILED",
      error: errText.slice(0, 500),
    };
  }
  const data = json.data?.node || json.data || {};
  return {
    ok: true,
    supportedMeta: true,
    title: data.title || null,
    nodeToken: data.node_token || null,
    objToken: data.obj_token || null,
    objType: data.obj_type || "docx",
    objEditTime: data.obj_edit_time ? String(data.obj_edit_time) : null,
    updatedAt: data.updated_at || null,
  };
}

export async function fetchDocMarkdown(docUrl, execOpts = {}) {
  const res = await execLarkCli(["docs", "+fetch", "--doc", docUrl, "--doc-format", "markdown", "--json"], {
    ...execOpts,
    timeoutMs: 90000,
  });
  const combined = `${res.stdout || ""}\n${res.stderr || ""}`;
  const abortedReason = detectRemoteAbortReason(combined);
  if (abortedReason) {
    return { ok: false, abortedReason, error: combined.trim().slice(0, 500) };
  }
  const json = extractFirstJson(res.stdout || "");
  if (!json || json.ok === false) {
    const errText = json?.error?.message || combined.trim() || "docs +fetch failed";
    return {
      ok: false,
      abortedReason: detectRemoteAbortReason(errText) || "DOC_FETCH_FAILED",
      error: errText.slice(0, 500),
    };
  }
  const doc = json.data?.document || json.document || {};
  return {
    ok: true,
    content: doc.content || "",
    documentId: doc.document_id || null,
    revisionId: doc.revision_id ?? null,
  };
}

// ================= 镜像部署 =================

export function syncDirectoryMirror(srcDir, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const srcEntries = fs.readdirSync(srcDir, { withFileTypes: true }).filter((e) => !e.name.startsWith("."));
  const srcNames = new Set(srcEntries.map((e) => e.name));

  let copiedFiles = 0;
  let removedEntries = 0;

  for (const existing of fs.readdirSync(destDir, { withFileTypes: true })) {
    if (existing.name.startsWith(".")) continue;
    if (!srcNames.has(existing.name)) {
      fs.rmSync(path.join(destDir, existing.name), { recursive: true, force: true });
      removedEntries++;
    }
  }

  for (const entry of srcEntries) {
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      const sub = syncDirectoryMirror(srcPath, destPath);
      copiedFiles += sub.copiedFiles;
      removedEntries += sub.removedEntries;
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
      const stat = fs.statSync(srcPath);
      fs.chmodSync(destPath, stat.mode);
      copiedFiles++;
    }
  }

  return { copiedFiles, removedEntries };
}

// ================= 核心子命令 =================

export async function runCheck(opts = {}) {
  const cfg = resolveSourceConfig(opts.source, {
    host: opts.host,
    docUrl: opts.docUrl,
    minIntervalHours: opts.minIntervalHours,
  });
  const state = readSourceState(cfg.id);
  const now = new Date();
  const nowIso = now.toISOString();

  // 1) 若存在尚未合并的 pending diff，直接复用（0 请求）
  if (state.pending && !opts.force && !opts.fromFile) {
    if (state.pending.pendingDiffPath && fs.existsSync(state.pending.pendingDiffPath)) {
      return {
        ok: true,
        sourceId: cfg.id,
        status: "HAS_CHANGES",
        fromPending: true,
        docTitle: state.pending.docTitle || state.lastTitle,
        objEditTime: state.pending.objEditTime,
        updatedAt: state.pending.updatedAt,
        revisionId: state.pending.revisionId,
        summary: state.pending.summary,
        addedTitles: state.pending.addedTitles,
        modifiedTitles: state.pending.modifiedTitles,
        removedTitles: state.pending.removedTitles,
        pendingDiffPath: state.pending.pendingDiffPath,
        snapshotPath: state.pending.snapshotPath,
        message: "检测到上次尚未合并的待处理变更清单，已直接复用（0 飞书请求）。",
      };
    }
  }

  // 2) 零请求前置门控：周末 & 冷却期
  if (!opts.force && !opts.fromFile) {
    if (cfg.skipWeekends && isWeekendInTimezone(now, cfg.timezone)) {
      return {
        ok: true,
        sourceId: cfg.id,
        status: "SKIPPED",
        reason: "WEEKEND",
        timezone: cfg.timezone,
        message: "当前为周末窗口，按防风控策略 0 请求跳过。",
      };
    }

    const cooldown = getCooldownStatus(state.lastCheckedAt, cfg.minIntervalHours, now.getTime());
    if (cooldown.inCooldown) {
      return {
        ok: true,
        sourceId: cfg.id,
        status: "SKIPPED",
        reason: "COOLDOWN",
        lastCheckedAt: state.lastCheckedAt,
        minIntervalHours: cfg.minIntervalHours,
        elapsedHours: cooldown.elapsedHours,
        remainingHours: cooldown.remainingHours,
        message: `仍在 ${cfg.minIntervalHours}h 冷却期内（距上次巡检 ${cooldown.elapsedHours}h，剩余 ${cooldown.remainingHours}h），本次 0 请求跳过。`,
      };
    }
  }

  let docTitle = state.lastTitle || cfg.name || null;
  let objEditTime = null;
  let updatedAt = null;
  let revisionId = null;
  let markdown = "";
  let jitterWaitedMin = 0;

  if (opts.fromFile) {
    markdown = fs.readFileSync(resolveHome(opts.fromFile), "utf8");
  } else {
    if (opts.localJitter && !opts.noJitter) {
      const range = parseJitterRangeMinutes(opts.localJitter);
      if (range && range.maxMin > 0) {
        const chosenMin = range.minMin + Math.random() * (range.maxMin - range.minMin);
        jitterWaitedMin = Number(chosenMin.toFixed(2));
        await sleep(Math.round(chosenMin * 60 * 1000));
      }
    }

    state.lastAttemptAt = nowIso;
    const execOpts = { host: cfg.host, runRemoteCommand: opts.runRemoteCommand };

    // 轻量元数据探测（1 次请求）
    const meta = await fetchDocMeta(cfg.docUrl, execOpts);
    if (!meta.ok) {
      writeSourceState(cfg.id, state);
      return {
        ok: false,
        sourceId: cfg.id,
        status: "ABORTED",
        abortedReason: meta.abortedReason,
        host: cfg.host || "local",
        error: meta.error,
        jitterWaitedMin,
        message: formatAbortMessage(meta.abortedReason, cfg.host, meta.error),
      };
    }

    if (meta.title) docTitle = meta.title;
    objEditTime = meta.objEditTime;
    updatedAt = meta.updatedAt;

    const hasBaseline = Object.keys(state.entries || {}).length > 0 && Boolean(state.lastObjEditTime);
    if (!opts.force && hasBaseline && objEditTime && objEditTime === state.lastObjEditTime) {
      state.lastCheckedAt = nowIso;
      state.lastTitle = docTitle;
      writeSourceState(cfg.id, state);
      return {
        ok: true,
        sourceId: cfg.id,
        status: "UNCHANGED",
        reason: "UNCHANGED_META",
        docTitle,
        objEditTime,
        updatedAt,
        trackedEntries: Object.keys(state.entries).length,
        jitterWaitedMin,
        message: "飞书文档 obj_edit_time 未变化，跳过正文拉取与合并。",
      };
    }

    const fetched = await fetchDocMarkdown(cfg.docUrl, execOpts);
    if (!fetched.ok) {
      writeSourceState(cfg.id, state);
      return {
        ok: false,
        sourceId: cfg.id,
        status: "ABORTED",
        abortedReason: fetched.abortedReason,
        host: cfg.host || "local",
        error: fetched.error,
        jitterWaitedMin,
        message: formatAbortMessage(fetched.abortedReason, cfg.host, fetched.error),
      };
    }

    markdown = fetched.content;
    revisionId = fetched.revisionId;
  }

  const parsed = parseFeishuDocSections(markdown);
  docTitle = parsed.docTitle || docTitle || cfg.name || cfg.id;
  const diff = diffDocEntries(state.entries, parsed.entries);
  const nextEntriesIndex = buildEntriesIndex(parsed.entries);

  const snapshotsDir = getSourceSnapshotsDir(cfg.id);
  fs.mkdirSync(snapshotsDir, { recursive: true });
  const snapshotPath = path.join(snapshotsDir, "latest-snapshot.md");
  fs.writeFileSync(snapshotPath, markdown, "utf8");

  const hasChanges = diff.added.length > 0 || diff.modified.length > 0 || diff.removed.length > 0;
  if (!hasChanges) {
    state.lastCheckedAt = nowIso;
    if (objEditTime) state.lastObjEditTime = objEditTime;
    if (revisionId !== null && revisionId !== undefined) state.lastRevisionId = revisionId;
    state.lastTitle = docTitle;
    state.pending = null;
    writeSourceState(cfg.id, state);
    return {
      ok: true,
      sourceId: cfg.id,
      status: "UNCHANGED",
      reason: "NO_CONTENT_DIFF",
      docTitle,
      objEditTime,
      updatedAt,
      revisionId,
      trackedEntries: parsed.entries.length,
      jitterWaitedMin,
      message: "文档元信息虽有更新，但正文章节哈希无实质变动，已更新检查水位。",
    };
  }

  const pendingDiffPath = path.join(snapshotsDir, "pending-diff.md");
  fs.writeFileSync(
    pendingDiffPath,
    renderPendingDiffMarkdown({
      sourceId: cfg.id,
      docTitle,
      objEditTime,
      revisionId,
      updatedAt,
      diff,
    }),
    "utf8"
  );

  const summary = {
    added: diff.added.length,
    modified: diff.modified.length,
    removed: diff.removed.length,
    unchanged: diff.unchanged.length,
    totalParsed: parsed.entries.length,
  };
  const addedTitles = diff.added.map((e) => `[${e.category}] ${e.title}`);
  const modifiedTitles = diff.modified.map((e) => `[${e.category}] ${e.title}`);
  const removedTitles = diff.removed.map((e) => `[${e.category}] ${e.title}`);

  state.lastCheckedAt = nowIso;
  state.pending = {
    detectedAt: nowIso,
    docTitle,
    objEditTime,
    updatedAt,
    revisionId,
    summary,
    addedTitles,
    modifiedTitles,
    removedTitles,
    pendingDiffPath,
    snapshotPath,
    entries: nextEntriesIndex,
  };
  writeSourceState(cfg.id, state);

  return {
    ok: true,
    sourceId: cfg.id,
    status: "HAS_CHANGES",
    fromPending: false,
    docTitle,
    objEditTime,
    updatedAt,
    revisionId,
    jitterWaitedMin,
    summary,
    addedTitles,
    modifiedTitles,
    removedTitles,
    pendingDiffPath,
    snapshotPath,
    publishConfigured: Boolean(cfg.publish),
    message: `检测到文档变更：新增 ${summary.added} 条、修改 ${summary.modified} 条、移除 ${summary.removed} 条。请阅读 pending-diff.md 完成精编合入，再运行 publish。`,
  };
}

function formatAbortMessage(reason, host, error) {
  const target = host || "本机";
  if (reason === "PREFLIGHT_FAILED" || reason === "AUTH_EXPIRED") {
    return `${target} 飞书授权或 CLI 状态异常（${reason}），请在 ${target} 重新执行 lark-cli auth login。`;
  }
  if (reason === "RATE_LIMIT") {
    return "触发飞书限流保护（RATE_LIMIT），本次巡检已安全熔断，将在下个到期窗口重试。";
  }
  return `拉取失败（${reason}）：${error}`;
}

export async function runSeed(opts = {}) {
  const cfg = resolveSourceConfig(opts.source, { host: opts.host, docUrl: opts.docUrl });
  const state = readSourceState(cfg.id);
  const nowIso = new Date().toISOString();

  let docTitle = state.lastTitle || cfg.name || null;
  let objEditTime = opts.objEditTime || null;
  let updatedAt = opts.updatedAt || null;
  let revisionId = opts.revisionId ?? null;
  let markdown = "";

  const execOpts = { host: cfg.host, runRemoteCommand: opts.runRemoteCommand };

  if (opts.fromFile) {
    markdown = fs.readFileSync(resolveHome(opts.fromFile), "utf8");
    if (!objEditTime && !opts.skipRemoteMeta) {
      try {
        const meta = await fetchDocMeta(cfg.docUrl, execOpts);
        if (meta.ok) {
          docTitle = meta.title || docTitle;
          objEditTime = meta.objEditTime;
          updatedAt = meta.updatedAt;
        }
      } catch {
        // 离线 seed 允许忽略远端 meta
      }
    }
  } else {
    const meta = await fetchDocMeta(cfg.docUrl, execOpts);
    if (!meta.ok) {
      return { ok: false, sourceId: cfg.id, status: "ABORTED", abortedReason: meta.abortedReason, error: meta.error };
    }
    docTitle = meta.title || docTitle;
    objEditTime = meta.objEditTime;
    updatedAt = meta.updatedAt;

    const fetched = await fetchDocMarkdown(cfg.docUrl, execOpts);
    if (!fetched.ok) {
      return {
        ok: false,
        sourceId: cfg.id,
        status: "ABORTED",
        abortedReason: fetched.abortedReason,
        error: fetched.error,
      };
    }
    markdown = fetched.content;
    revisionId = fetched.revisionId;
  }

  const parsed = parseFeishuDocSections(markdown);
  docTitle = parsed.docTitle || docTitle || cfg.name || cfg.id;
  const snapshotsDir = getSourceSnapshotsDir(cfg.id);
  fs.mkdirSync(snapshotsDir, { recursive: true });
  const snapshotPath = path.join(snapshotsDir, "latest-snapshot.md");
  fs.writeFileSync(snapshotPath, markdown, "utf8");

  state.lastAttemptAt = nowIso;
  state.lastCheckedAt = nowIso;
  state.lastSyncedAt = nowIso;
  if (objEditTime) state.lastObjEditTime = objEditTime;
  if (revisionId !== null && revisionId !== undefined) state.lastRevisionId = revisionId;
  state.lastTitle = docTitle;
  state.entries = buildEntriesIndex(parsed.entries);
  state.pending = null;
  writeSourceState(cfg.id, state);

  return {
    ok: true,
    sourceId: cfg.id,
    status: "SEEDED",
    docTitle,
    objEditTime: state.lastObjEditTime,
    updatedAt,
    revisionId: state.lastRevisionId,
    trackedEntries: parsed.entries.length,
    snapshotPath,
    statePath: getSourceStatePath(cfg.id),
  };
}

export async function runPublish(opts = {}) {
  const cfg = resolveSourceConfig(opts.source);
  const pub = cfg.publish || null;
  const dryRun = Boolean(opts.dryRun);
  const noPush = Boolean(opts.noPush);

  let deployInfo = null;
  let gitInfo = null;

  if (pub && pub.repoDir && pub.targetRelDir) {
    const repoDir = resolveHome(pub.repoDir);
    const targetAbsDir = path.join(repoDir, pub.targetRelDir);
    if (!fs.existsSync(targetAbsDir)) {
      return { ok: false, sourceId: cfg.id, status: "VALIDATION_FAILED", error: `目标目录不存在: ${targetAbsDir}` };
    }

    // 若目标目录下存在 .mjs 脚本，先做语法校验
    const scriptsDir = path.join(targetAbsDir, "scripts");
    if (fs.existsSync(scriptsDir)) {
      for (const f of fs.readdirSync(scriptsDir)) {
        if (!f.endsWith(".mjs")) continue;
        const chk = await execFileAsync(process.execPath, ["--check", path.join(scriptsDir, f)]);
        if (!chk.ok) {
          return {
            ok: false,
            sourceId: cfg.id,
            status: "VALIDATION_FAILED",
            error: `目标脚本语法校验失败 (${f}): ${chk.stderr}`,
          };
        }
      }
    }

    // 1) 可选镜像部署（如 ~/.agents/skills/<skill-name>）
    if (pub.deployDir) {
      const deployAbs = resolveHome(pub.deployDir);
      const result = dryRun ? { copiedFiles: 0, removedEntries: 0 } : syncDirectoryMirror(targetAbsDir, deployAbs);
      deployInfo = { deployedTo: deployAbs, ...result };
    }

    // 2) 限定范围 Git 提交与安全推送（绝不触碰仓库其他脏文件）
    const remote = pub.gitRemote || "origin";
    const branch = pub.gitBranch || "main";
    const statusRes = await execFileAsync("git", ["status", "--porcelain", "--", pub.targetRelDir], { cwd: repoDir });
    if (!statusRes.ok) {
      return { ok: false, sourceId: cfg.id, status: "GIT_ERROR", error: statusRes.stderr || "git status failed" };
    }

    const changedFiles = statusRes.stdout
      ? statusRes.stdout.split("\n").map((l) => l.trim()).filter(Boolean)
      : [];

    gitInfo = {
      repoDir,
      targetRelDir: pub.targetRelDir,
      changedFiles,
      committed: false,
      commitHash: null,
      pushed: false,
      remote,
      branch,
    };

    if (changedFiles.length > 0 && !dryRun) {
      const addRes = await execFileAsync("git", ["add", "--", pub.targetRelDir], { cwd: repoDir });
      if (!addRes.ok) {
        return { ok: false, sourceId: cfg.id, status: "GIT_ERROR", error: addRes.stderr || "git add failed", git: gitInfo };
      }

      const today = new Intl.DateTimeFormat("en-CA", { timeZone: cfg.timezone }).format(new Date());
      const prefix = pub.commitPrefix || `feat(${cfg.id}): sync incremental updates`;
      const commitMsg = opts.message || `${prefix} (${today})`;
      const commitRes = await execFileAsync("git", ["commit", "-m", commitMsg, "--", pub.targetRelDir], { cwd: repoDir });
      if (!commitRes.ok) {
        return {
          ok: false,
          sourceId: cfg.id,
          status: "GIT_ERROR",
          error: commitRes.stderr || commitRes.stdout || "git commit failed",
          git: gitInfo,
        };
      }
      gitInfo.committed = true;

      const hashRes = await execFileAsync("git", ["rev-parse", "--short", "HEAD"], { cwd: repoDir });
      if (hashRes.ok) gitInfo.commitHash = hashRes.stdout;

      if (!noPush) {
        const pullRes = await execFileAsync("git", ["pull", "--rebase", "--autostash", remote, branch], { cwd: repoDir });
        if (!pullRes.ok) {
          return {
            ok: false,
            sourceId: cfg.id,
            status: "GIT_PUSH_ERROR",
            error: `git pull --rebase 失败: ${pullRes.stderr || pullRes.stdout}`,
            deploy: deployInfo,
            git: gitInfo,
          };
        }
        const pushRes = await execFileAsync("git", ["push", remote, branch], { cwd: repoDir });
        if (!pushRes.ok) {
          return {
            ok: false,
            sourceId: cfg.id,
            status: "GIT_PUSH_ERROR",
            error: `git push 失败: ${pushRes.stderr || pushRes.stdout}`,
            deploy: deployInfo,
            git: gitInfo,
          };
        }
        gitInfo.pushed = true;
      }
    }
  }

  // 3) 推进 pending 状态为已同步基线
  let stateUpdated = false;
  if (!dryRun) {
    const state = readSourceState(cfg.id);
    const nowIso = new Date().toISOString();
    if (state.pending) {
      state.entries = state.pending.entries || state.entries;
      if (state.pending.objEditTime) state.lastObjEditTime = state.pending.objEditTime;
      if (state.pending.revisionId !== null && state.pending.revisionId !== undefined) {
        state.lastRevisionId = state.pending.revisionId;
      }
      if (state.pending.docTitle) state.lastTitle = state.pending.docTitle;
      state.lastSyncedAt = nowIso;
      state.pending = null;
      writeSourceState(cfg.id, state);
      stateUpdated = true;
    } else if (gitInfo?.committed) {
      state.lastSyncedAt = nowIso;
      writeSourceState(cfg.id, state);
      stateUpdated = true;
    }
  }

  return {
    ok: true,
    sourceId: cfg.id,
    status: dryRun ? "DRY_RUN" : "PUBLISHED",
    deploy: deployInfo,
    git: gitInfo,
    stateUpdated,
    message: dryRun
      ? `预览模式：检测到 ${gitInfo?.changedFiles?.length ?? 0} 个变更文件。`
      : gitInfo?.committed
        ? `已完成部署与提交 ${gitInfo.commitHash}${gitInfo.pushed ? ` 并推送至 ${gitInfo.remote}/${gitInfo.branch}` : ""}，同步水位已更新。`
        : "同步水位已推进（目标目录无新源码改动，跳过 git commit）。",
  };
}

export function runStatus(opts = {}) {
  if (!opts.source) {
    const registry = readSourcesRegistry();
    const list = Object.values(registry.sources).map((s) => {
      const st = readSourceState(s.id);
      return {
        id: s.id,
        name: s.name,
        host: s.host || "local",
        minIntervalHours: s.minIntervalHours,
        lastCheckedAt: st.lastCheckedAt,
        lastSyncedAt: st.lastSyncedAt,
        trackedEntries: Object.keys(st.entries || {}).length,
        hasPendingDiff: Boolean(st.pending),
        cooldown: getCooldownStatus(st.lastCheckedAt, s.minIntervalHours),
      };
    });
    return { ok: true, configPath: getSourcesConfigPath(), sources: list };
  }

  const cfg = resolveSourceConfig(opts.source);
  const state = readSourceState(cfg.id);
  return {
    ok: true,
    sourceId: cfg.id,
    config: {
      id: cfg.id,
      name: cfg.name,
      host: cfg.host || "local",
      minIntervalHours: cfg.minIntervalHours,
      skipWeekends: cfg.skipWeekends,
      timezone: cfg.timezone,
      publishConfigured: Boolean(cfg.publish),
    },
    state: {
      lastAttemptAt: state.lastAttemptAt,
      lastCheckedAt: state.lastCheckedAt,
      lastSyncedAt: state.lastSyncedAt,
      lastObjEditTime: state.lastObjEditTime,
      lastRevisionId: state.lastRevisionId,
      lastTitle: state.lastTitle,
      trackedEntries: Object.keys(state.entries || {}).length,
      hasPendingDiff: Boolean(state.pending),
      pendingSummary: state.pending?.summary || null,
      pendingDiffPath: state.pending?.pendingDiffPath || null,
    },
    cooldown: getCooldownStatus(state.lastCheckedAt, cfg.minIntervalHours),
    statePath: getSourceStatePath(cfg.id),
  };
}

// ================= CLI 入口 =================

function parseCliArgs(argv) {
  const cmd = argv[0] && !argv[0].startsWith("-") ? argv[0] : "status";
  const rest = argv[0] && !argv[0].startsWith("-") ? argv.slice(1) : argv;
  const opts = {
    json: false,
    force: false,
    noJitter: false,
    noPush: false,
    dryRun: false,
    skipRemoteMeta: false,
  };

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--json") opts.json = true;
    else if (a === "--force") opts.force = true;
    else if (a === "--no-jitter") opts.noJitter = true;
    else if (a === "--no-push") opts.noPush = true;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--skip-remote-meta") opts.skipRemoteMeta = true;
    else if (a === "--no-skip-weekends") opts.skipWeekends = false;
    else if (a === "--source" || a === "--id") opts.source = rest[++i];
    else if (a.startsWith("--source=")) opts.source = a.slice("--source=".length);
    else if (a.startsWith("--id=")) opts.source = a.slice("--id=".length);
    else if (a === "--name") opts.name = rest[++i];
    else if (a === "--url" || a === "--doc-url") opts.docUrl = rest[++i];
    else if (a.startsWith("--doc-url=")) opts.docUrl = a.slice("--doc-url=".length);
    else if (a === "--host") opts.host = rest[++i];
    else if (a.startsWith("--host=")) opts.host = a.slice("--host=".length);
    else if (a === "--local-jitter") opts.localJitter = rest[++i];
    else if (a.startsWith("--local-jitter=")) opts.localJitter = a.slice("--local-jitter=".length);
    else if (a === "--from-file") opts.fromFile = rest[++i];
    else if (a.startsWith("--from-file=")) opts.fromFile = a.slice("--from-file=".length);
    else if (a === "--message" || a === "-m") opts.message = rest[++i];
    else if (a === "--min-interval-hours") opts.minIntervalHours = Number(rest[++i]);
    else if (a === "--repo-dir") opts.repoDir = rest[++i];
    else if (a === "--target-rel-dir") opts.targetRelDir = rest[++i];
    else if (a === "--deploy-dir") opts.deployDir = rest[++i];
    else if (a === "--git-remote") opts.gitRemote = rest[++i];
    else if (a === "--git-branch") opts.gitBranch = rest[++i];
    else if (a === "--commit-prefix") opts.commitPrefix = rest[++i];
    else if (a === "-h" || a === "--help") opts.help = true;
  }

  return { cmd, opts };
}

function printHelp() {
  console.log(`
lark-doc-diff.mjs — 飞书持续更新单文档章节级增量 Diff 追踪与发布引擎

用法:
  node lark-doc-diff.mjs add-source --id <id> --url <feishuUrl> [--name <name>] [--host <sshAlias>] [--min-interval-hours 60]
                                    [--repo-dir <dir> --target-rel-dir <rel> --deploy-dir <dir> --commit-prefix <prefix>]
  node lark-doc-diff.mjs list-sources [--json]
  node lark-doc-diff.mjs status  [--source <id>] [--json]
  node lark-doc-diff.mjs seed    --source <id> [--from-file <md>] [--json]
  node lark-doc-diff.mjs check   --source <id> [--local-jitter 10-45] [--no-jitter] [--force] [--from-file <md>] [--json]
  node lark-doc-diff.mjs publish --source <id> [--message "<msg>"] [--no-push] [--dry-run] [--json]
`);
}

async function main() {
  const { cmd, opts } = parseCliArgs(process.argv.slice(2));
  if (opts.help || cmd === "help") {
    printHelp();
    process.exit(0);
  }

  let result;
  if (cmd === "add-source") {
    const publish =
      opts.repoDir && opts.targetRelDir
        ? {
            repoDir: opts.repoDir,
            targetRelDir: opts.targetRelDir,
            deployDir: opts.deployDir || null,
            gitRemote: opts.gitRemote || "origin",
            gitBranch: opts.gitBranch || "main",
            commitPrefix: opts.commitPrefix || null,
          }
        : undefined;
    const saved = upsertSource({
      id: opts.source,
      name: opts.name,
      docUrl: opts.docUrl,
      host: opts.host,
      minIntervalHours: opts.minIntervalHours,
      skipWeekends: opts.skipWeekends,
      publish,
    });
    result = { ok: true, status: "SOURCE_SAVED", source: saved, configPath: getSourcesConfigPath() };
  } else if (cmd === "list-sources" || cmd === "status") {
    result = runStatus(opts);
  } else if (cmd === "seed") {
    result = await runSeed(opts);
  } else if (cmd === "check") {
    result = await runCheck(opts);
  } else if (cmd === "publish") {
    result = await runPublish(opts);
  } else {
    console.error(`未知子命令: ${cmd}。使用 --help 查看帮助。`);
    process.exit(1);
  }

  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}

const isDirectRun =
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fs.realpathSync(__filename);

if (isDirectRun) {
  main().catch((err) => {
    console.error(JSON.stringify({ ok: false, status: "ERROR", error: err.message }, null, 2));
    process.exit(1);
  });
}
