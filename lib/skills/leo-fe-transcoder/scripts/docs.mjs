#!/usr/bin/env node
// 官方框架文档的本地副本：按 config 下载、更新、按项目版本选文档、关键词搜索。
// 用法：
//   node docs.mjs config                         查看配置
//   node docs.mjs config set anchors.docs_root=<目录> [k=v ...]
//   node docs.mjs status                         各文档是否已下载、提交号、是否过期
//   node docs.mjs sync [文档id ...]               下载缺失的、更新已有的（默认全部）
//   node docs.mjs resolve --project <项目目录>     按项目实际版本选文档
//   node docs.mjs resolve <react|vue> <版本>
//   node docs.mjs search <关键词> [--doc id,id] [--project 目录] [--limit 20]
//   node docs.mjs web <关键词> [--limit 8]          联网搜 MDN（中文优先，中文缺页时补英文），并列出其余可信站点
// 输出 JSON：成功 { ok: true, data }，失败 { ok: false, error: { code, message } }
// Web 平台类文档（MDN、HTML 规范、web.dev、OWASP 等）不下载，讲到时用 web 命令现查。
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { configExists, expandHome, fileOf, readConfig, readJson, updateConfig, writeJson } from "./lib/config.mjs";
import { detectStack } from "./detect_stack.mjs";
import { detectEnv } from "./lib/detect_env.mjs";
import { parseArgs } from "./lib/args.mjs";
import { httpGetJson } from "./lib/http.mjs";

const STALE_DAYS = 30;

// 默认文档清单；config.json 的 docs 字段可以按 id 覆盖或新增条目
export const DEFAULT_DOCS = {
  "react-19-zh": {
    framework: "react", minMajor: 19, lang: "zh",
    repo: "https://github.com/reactjs/zh-hans.react.dev.git", branch: "main",
    paths: ["src/content"], urlBase: "https://zh-hans.react.dev", strip: "src/content", ext: "",
  },
  "react-18": {
    framework: "react", minMajor: 18, maxMajor: 18, lang: "en",
    repo: "https://github.com/reactjs/react.dev.git", branch: "v18",
    paths: ["src/content"], urlBase: "https://18.react.dev", strip: "src/content", ext: "",
  },
  "react-legacy": {
    framework: "react", maxMajor: 17, lang: "en",
    repo: "https://github.com/reactjs/legacy.reactjs.org.git", branch: "main",
    paths: ["content/docs", "content/blog", "content/tutorial", "content/warnings"],
    urlBase: "https://legacy.reactjs.org", strip: "content", ext: ".html", datedBlog: true,
    note: "这份文档覆盖多个大版本：讲之前看页面里的版本标注，跟项目版本对不上的段落，到 blog/ 下对应版本的发布说明核对。",
  },
  "vue-3-zh": {
    framework: "vue", minMajor: 3, lang: "zh",
    repo: "https://github.com/vuejs-translations/docs-zh-cn.git", branch: "main",
    paths: ["src/guide", "src/api", "src/glossary", "src/style-guide", "src/error-reference"],
    urlBase: "https://cn.vuejs.org", strip: "src", ext: ".html",
  },
  "vue-2-zh": {
    framework: "vue", minMajor: 2, maxMajor: 2, lang: "zh",
    repo: "https://github.com/vuejs/v2.cn.vuejs.org.git", branch: "master",
    paths: ["src/v2"], urlBase: "https://v2.cn.vuejs.org", strip: "src", ext: ".html",
  },
};

// 联网查的可信站点。config.json 的 web_sources 可按 id 覆盖或新增；
// 有 search 的站点由 web 命令直接调用搜索接口，其余只给出站点让 Agent 在站内搜（site:域名）。
export const DEFAULT_WEB_SOURCES = {
  mdn: { name: "MDN", domain: "developer.mozilla.org", search: "mdn", locales: ["zh-CN", "en-US"], topics: "JS 语言、Web API、HTTP、CSS、安全" },
  "html-spec": { name: "HTML 规范", domain: "html.spec.whatwg.org", topics: "事件循环等行为的规范定义（最终依据）" },
  webdev: { name: "web.dev", domain: "web.dev", topics: "性能指标与优化" },
  owasp: { name: "OWASP Cheat Sheet", domain: "cheatsheetseries.owasp.org", topics: "XSS、CSRF 等安全防御" },
  nodejs: { name: "Node.js", domain: "nodejs.org", topics: "node 的事件循环与 API" },
  vite: { name: "Vite", domain: "vite.dev", topics: "Vite 构建与开发服务器" },
  webpack: { name: "webpack", domain: "webpack.js.org", topics: "webpack 构建与开发服务器" },
  nextjs: { name: "Next.js", domain: "nextjs.org", topics: "Next.js" },
  "vue-router": { name: "Vue Router", domain: "router.vuejs.org", topics: "Vue Router（站点有版本切换，选与项目一致的版本）" },
  "react-router": { name: "React Router", domain: "reactrouter.com", topics: "React Router" },
  pinia: { name: "Pinia", domain: "pinia.vuejs.org", topics: "Pinia" },
  vuex: { name: "Vuex", domain: "vuex.vuejs.org", topics: "Vuex" },
  redux: { name: "Redux", domain: "redux.js.org", topics: "Redux / Redux Toolkit" },
  // 源码仓库：读与项目版本一致的标签。仓库搬迁后旧地址通常会跳转，以 GitHub 实际地址为准
  "react-src": { name: "React 源码", domain: "github.com/react/react", kind: "source", topics: "React 内部实现" },
  "vue3-src": { name: "Vue 3 源码", domain: "github.com/vuejs/core", kind: "source", topics: "Vue 3 内部实现" },
  "vue2-src": { name: "Vue 2 源码", domain: "github.com/vuejs/vue", kind: "source", topics: "Vue 2 内部实现" },
};

class CliError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const out = (data) => console.log(JSON.stringify({ ok: true, data }, null, 2));

function catalog(cfg) {
  const merged = {};
  for (const [id, entry] of Object.entries({ ...DEFAULT_DOCS, ...(cfg.docs || {}) })) {
    merged[id] = { ...(DEFAULT_DOCS[id] || {}), ...entry };
  }
  return merged;
}

function docsRoot(cfg, { required = true } = {}) {
  const root = expandHome(cfg.anchors?.docs_root);
  if (!root && required) {
    throw new CliError(
      configExists() ? "no_docs_root" : "no_config",
      "未配置文档目录：先向用户确认存放位置，再执行 node docs.mjs config set anchors.docs_root=<目录>",
    );
  }
  return root ? path.resolve(root) : null;
}

function git(args, cwd) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.error) throw new CliError("git_missing", `无法运行 git：${r.error.message}`);
  return { ok: r.status === 0, stdout: (r.stdout || "").trim(), stderr: (r.stderr || "").trim() };
}

function gitOrThrow(args, cwd, what) {
  const r = git(args, cwd);
  if (!r.ok) throw new CliError("git_failed", `${what}失败：${r.stderr.split("\n").slice(-3).join(" ")}（检查网络 / 代理）`);
  return r.stdout;
}

const stateFile = () => fileOf("docs-state.json");

function docStatus(id, entry, root, state) {
  const dir = path.join(root, id);
  const downloaded = fs.existsSync(path.join(dir, ".git"));
  const info = {
    id, framework: entry.framework, versions: versionLabel(entry), lang: entry.lang,
    dir, downloaded, site: entry.urlBase, ...(entry.note ? { note: entry.note } : {}),
  };
  if (!downloaded) return info;
  info.branch = entry.branch;
  info.commit = git(["rev-parse", "--short", "HEAD"], dir).stdout;
  info.commitDate = git(["log", "-1", "--format=%cs"], dir).stdout;
  info.syncedAt = state[id]?.synced_at || null;
  const age = info.syncedAt ? (Date.now() - Date.parse(info.syncedAt)) / 86400000 : Infinity;
  info.stale = age > STALE_DAYS;
  return info;
}

function versionLabel(e) {
  if (e.minMajor && e.maxMajor) return e.minMajor === e.maxMajor ? `${e.minMajor}.x` : `${e.minMajor}-${e.maxMajor}`;
  if (e.minMajor) return `>=${e.minMajor}`;
  if (e.maxMajor) return `<=${e.maxMajor}`;
  return "any";
}

function syncOne(id, entry, root) {
  const dir = path.join(root, id);
  if (!fs.existsSync(path.join(dir, ".git"))) {
    if (fs.existsSync(dir) && fs.readdirSync(dir).length) {
      throw new CliError("dir_not_empty", `${dir} 已存在且不是本脚本下载的仓库，不覆盖；请换目录或手动处理`);
    }
    fs.mkdirSync(root, { recursive: true });
    gitOrThrow(["clone", "--quiet", "--depth", "1", "--filter=blob:none", "--sparse", "--branch", entry.branch, entry.repo, dir], root, `下载 ${id} `);
    gitOrThrow(["sparse-checkout", "set", ...entry.paths], dir, `检出 ${id} 的文档目录`);
    return "cloned";
  }
  // 读 config 里原样存的地址：remote get-url 会套用 url.insteadOf 改写，用镜像的机器会误判不一致
  const origin = git(["config", "--get", "remote.origin.url"], dir).stdout;
  if (origin !== entry.repo) throw new CliError("repo_mismatch", `${dir} 的远程是 ${origin}，与配置的 ${entry.repo} 不一致，不自动更新`);
  if (git(["status", "--porcelain"], dir).stdout) throw new CliError("dirty", `${dir} 有本地改动，不自动更新`);
  gitOrThrow(["sparse-checkout", "set", ...entry.paths], dir, `检出 ${id} 的文档目录`);
  const before = git(["rev-parse", "HEAD"], dir).stdout;
  gitOrThrow(["fetch", "--quiet", "--depth", "1", "origin", entry.branch], dir, `更新 ${id} `);
  const after = git(["rev-parse", "FETCH_HEAD"], dir).stdout;
  if (before === after) return "unchanged";
  gitOrThrow(["reset", "--quiet", "--keep", "FETCH_HEAD"], dir, `切换 ${id} 到最新提交`);
  return "updated";
}

function cmdSync(cfg, ids) {
  const root = docsRoot(cfg);
  const cat = catalog(cfg);
  const targets = ids.length ? ids : Object.keys(cat);
  const unknown = targets.filter((id) => !cat[id]);
  if (unknown.length) throw new CliError("unknown_doc", `未知文档 id：${unknown.join("、")}；可选：${Object.keys(cat).join("、")}`);
  const state = readJson(stateFile()) || {};
  const results = [];
  for (const id of targets) {
    try {
      const action = syncOne(id, cat[id], root);
      state[id] = { synced_at: new Date().toISOString(), commit: git(["rev-parse", "--short", "HEAD"], path.join(root, id)).stdout };
      results.push({ id, action, ...docStatus(id, cat[id], root, state) });
    } catch (err) {
      results.push({ id, action: "failed", code: err.code, message: err.message });
    }
  }
  writeJson(stateFile(), state);
  return { root, results, failed: results.filter((r) => r.action === "failed").length };
}

const majorOf = (v) => {
  const m = String(v || "").match(/(\d+)/);
  return m ? Number(m[1]) : null;
};

function pickDoc(cat, framework, version) {
  const major = majorOf(version);
  if (major == null) return null;
  return Object.entries(cat).find(([, e]) => e.framework === framework
    && (e.minMajor == null || major >= e.minMajor)
    && (e.maxMajor == null || major <= e.maxMajor))?.[0] || null;
}

function cmdResolve(cfg, positional, flags) {
  const cat = catalog(cfg);
  const root = docsRoot(cfg, { required: false });
  const state = readJson(stateFile()) || {};
  let wanted;
  if (flags.project) {
    const stack = detectStack(flags.project);
    const usage = stack.frameworkUsage || {};
    wanted = (stack.stack.framework || [])
      .filter((f) => ["react", "vue"].includes(f.name))
      .map((f) => ({ framework: f.name, version: f.version || f.declared, filesUsing: usage[f.name] ?? null }));
  } else {
    const [framework, version] = positional;
    if (!framework || !version) throw new CliError("usage", "用法：resolve --project <目录> 或 resolve <react|vue> <版本>");
    wanted = [{ framework, version }];
  }
  return wanted.map((w) => {
    const id = pickDoc(cat, w.framework, w.version);
    if (!id) {
      const message = majorOf(w.version) == null
        ? `解析不出版本号（${w.version}）：先问用户项目实际用的版本，或在装好依赖后再跑`
        : "没有对应这个版本的文档条目：联网查官方站点，或在 config 的 docs 里新增文档源";
      return { ...w, doc: null, message };
    }
    const entry = cat[id];
    const status = root ? docStatus(id, entry, root, state) : { downloaded: false };
    const unused = w.filesUsing === 0 ? { unused: true, message: "源码里没有文件用到这个框架，多半是遗留依赖，讲解时不按它的版本讲" } : {};
    return { ...w, doc: id, lang: entry.lang, site: entry.urlBase, downloaded: status.downloaded, dir: root ? path.join(root, id) : null, stale: status.stale ?? null, ...(entry.note ? { note: entry.note } : {}), ...unused };
  });
}

function urlFor(entry, relFile, lines = []) {
  // 有的站点（如 legacy.reactjs.org）的线上地址由页面头部的 permalink 决定，与文件名不一致
  const permalink = lines.slice(0, 30).find((l) => /^permalink:\s*/.test(l));
  if (permalink) return `${entry.urlBase}/${permalink.replace(/^permalink:\s*/, "").replace(/^['"/]+|['"]$/g, "")}`;
  let rel = relFile.split(path.sep).join("/");
  const strip = `${entry.strip}/`;
  if (rel.startsWith(strip)) rel = rel.slice(strip.length);
  rel = rel.replace(/\.mdx?$/, "");
  if (entry.datedBlog) rel = rel.replace(/^blog\/(\d{4})-(\d{2})-(\d{2})-/, "blog/$1/$2/$3/");
  if (rel === "index" || rel.endsWith("/index")) return `${entry.urlBase}/${rel.replace(/\/?index$/, "")}${rel === "index" ? "" : "/"}`;
  return `${entry.urlBase}/${rel}${entry.ext}`;
}

function* walkMarkdown(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) yield* walkMarkdown(full);
    else if (/\.mdx?$/.test(e.name)) yield full;
  }
}

function cmdSearch(cfg, positional, flags) {
  const keyword = positional.join(" ").trim();
  if (!keyword) throw new CliError("usage", "用法：search <关键词> [--doc id,id] [--project 目录] [--limit 20]");
  const root = docsRoot(cfg);
  const cat = catalog(cfg);
  let ids;
  if (flags.doc) ids = String(flags.doc).split(",");
  else if (flags.project) ids = cmdResolve(cfg, [], flags).filter((r) => !r.unused).map((r) => r.doc).filter(Boolean);
  else ids = Object.keys(cat);
  const limit = Number(flags.limit) || 20;
  const needle = keyword.toLowerCase();
  const hits = [];
  const missing = [];
  for (const id of ids) {
    const entry = cat[id];
    if (!entry) throw new CliError("unknown_doc", `未知文档 id：${id}`);
    const dir = path.join(root, id);
    if (!fs.existsSync(path.join(dir, ".git"))) {
      missing.push(id);
      continue;
    }
    for (const sub of entry.paths) {
      const base = path.join(dir, sub);
      if (!fs.existsSync(base)) continue;
      for (const file of walkMarkdown(base)) {
        const lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
        const lineNos = [];
        lines.forEach((line, i) => {
          if (line.toLowerCase().includes(needle)) lineNos.push(i + 1);
        });
        if (!lineNos.length) continue;
        const rel = path.relative(dir, file);
        const fm = (lines.find((l) => /^title:\s*/.test(l)) || "").replace(/^title:\s*/, "").replace(/^['"]|['"]$/g, "");
        const heading = (lines.find((l) => /^#\s+/.test(l)) || "").replace(/^#\s+/, "").replace(/\s*\{#[^}]*\}\s*$/, "");
        const title = fm || heading;
        hits.push({
          doc: id, file, title: title || null, url: urlFor(entry, rel, lines), count: lineNos.length,
          lines: lineNos.slice(0, 3).map((n) => ({ line: n, text: lines[n - 1].trim().slice(0, 160) })),
        });
      }
    }
  }
  hits.sort((a, b) => b.count - a.count);
  const result = { keyword, docs: ids, missing, total: hits.length, hits: hits.slice(0, limit) };
  if (!ids.length) result.message = "没有可搜的文档：这个项目里没有识别出用到的框架，或对应版本没有文档条目；看 resolve --project 的输出";
  else if (missing.length === ids.length) result.message = `文档还没下载：${missing.join("、")}，确认后执行 docs.mjs sync`;
  return result;
}

function webSources(cfg) {
  const merged = {};
  for (const [id, entry] of Object.entries({ ...DEFAULT_WEB_SOURCES, ...(cfg.web_sources || {}) })) {
    merged[id] = { ...(DEFAULT_WEB_SOURCES[id] || {}), ...entry };
  }
  return merged;
}

// 每种语言都搜；后面语言的结果只保留前面语言里没有的页面（如 MDN 的 XSS 页只有英文版）
function searchMdn(source, keyword, limit) {
  const results = [];
  const errors = [];
  const seen = new Set();
  for (const locale of source.locales || ["en-US"]) {
    const url = `https://${source.domain}/api/v1/search?q=${encodeURIComponent(keyword)}&locale=${locale}&size=${limit}`;
    try {
      const data = httpGetJson(url);
      let kept = 0;
      for (const d of data.documents || []) {
        if (kept >= limit) break;
        const slug = String(d.mdn_url || "").replace(/^\/[^/]+\/docs\//, "").toLowerCase();
        if (seen.has(slug)) continue;
        seen.add(slug);
        kept += 1;
        results.push({ locale, title: d.title, url: `https://${source.domain}${d.mdn_url}`, summary: (d.summary || "").slice(0, 160) });
      }
    } catch (err) {
      errors.push({ locale, code: err.code, message: err.message });
    }
  }
  return { results, errors };
}

function cmdWeb(cfg, positional, flags) {
  const keyword = positional.join(" ").trim();
  if (!keyword) throw new CliError("usage", "用法：web <关键词> [--limit 8]");
  const limit = Number(flags.limit) || 8;
  const sources = webSources(cfg);
  const searched = {};
  for (const [id, s] of Object.entries(sources)) {
    if (s.search === "mdn") searched[id] = searchMdn(s, keyword, limit);
  }
  const others = Object.entries(sources)
    .filter(([, s]) => !s.search)
    .map(([id, s]) => ({ id, name: s.name, domain: s.domain, kind: s.kind || "docs", topics: s.topics, query: `site:${s.domain} ${keyword}` }));
  return { keyword, searched, others };
}

function main() {
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const [cmd, ...rest] = positional;
  const cfg = readConfig();
  switch (cmd) {
    case "config": {
      if (rest[0] === "set") {
        const pairs = rest.slice(1).map((kv) => {
          const i = kv.indexOf("=");
          if (i <= 0) throw new CliError("usage", `参数格式应为 key=value：${kv}`);
          return [kv.slice(0, i), kv.slice(i + 1)];
        });
        if (!pairs.length) throw new CliError("usage", "用法：config set anchors.docs_root=<目录> [k=v ...]");
        return out({ path: fileOf("config.json"), config: updateConfig(pairs) });
      }
      const anchors = cfg.anchors || {};
      const missing = ["docs_root", "java_sdk_root", "obsidian_vault_root"].filter((k) => !anchors[k] || !fs.existsSync(expandHome(anchors[k])));
      const env = detectEnv();
      const detected = Object.fromEntries(missing.filter((k) => env[k]).map((k) => [k, env[k]]));
      return out({ exists: configExists(), path: fileOf("config.json"), config: cfg, missing, detected, docs: catalog(cfg), web_sources: webSources(cfg) });
    }
    case "status": {
      const root = docsRoot(cfg);
      const state = readJson(stateFile()) || {};
      const cat = catalog(cfg);
      return out({ root, staleAfterDays: STALE_DAYS, docs: Object.entries(cat).map(([id, e]) => docStatus(id, e, root, state)) });
    }
    case "sync":
      return out(cmdSync(cfg, rest));
    case "resolve":
      return out(cmdResolve(cfg, rest, flags));
    case "search":
      return out(cmdSearch(cfg, rest, flags));
    case "web":
      return out(cmdWeb(cfg, rest, flags));
    default:
      throw new CliError("usage", "命令：config | config set | status | sync | resolve | search | web（详见文件头注释）");
  }
}

try {
  main();
} catch (err) {
  console.log(JSON.stringify({ ok: false, error: { code: err.code || "error", message: err.message } }, null, 2));
  process.exit(1);
}
