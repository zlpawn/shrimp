#!/usr/bin/env node
// 在无头 Chrome 里运行一个前端小 demo，按真实时间执行（不快进定时器），取回 console 输出和报错。
// 框架按项目实际版本（或指定版本）从 CDN 加载，开发构建为默认。
//
// 用法：
//   node run_demo.mjs <demo 文件> [--project <项目目录>] [--react <版本>] [--vue <版本>]
//                     [--prod] [--wait 1000] [--timeout 30000] [--keep-all]
//
// demo 文件：
//   .js / .mjs  直接作为 ES 模块运行；.jsx / .tsx / .ts 先在页面里用 Babel 转换
//   可以 import 'react'、'react-dom'、'react-dom/client'（React 18+）、'react/jsx-runtime'、'vue'
//   页面里有 <div id="root"></div> 和 <div id="app"></div> 可供挂载
//   Vue demo 用 JS 写组件（template 选项或渲染函数），不支持 .vue 单文件
//   调用 window.__done() 可提前结束；否则模块执行完后再等 --wait 毫秒
//
// 版本：--react / --vue 可写精确版本、范围（如 ^18.2.0）或 latest；--project 时按 detect_stack 的实际版本，
//      源码里没用到的框架不加载。不给任何版本时只跑纯 JS（适合事件循环、DOM 事件这类浏览器行为）。
// 输出 JSON：成功 { ok: true, data }，失败 { ok: false, error: { code, message } }
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { pathToFileURL } from "node:url";
import { detectStack } from "./detect_stack.mjs";
import { parseArgs } from "./lib/args.mjs";
import { expandHome, fileOf, readConfig } from "./lib/config.mjs";
import { httpGetJson } from "./lib/http.mjs";

const BABEL_URL = "https://cdn.jsdelivr.net/npm/@babel/standalone@7/babel.min.js";
// 框架在开发构建里打印的固定提示，与 demo 无关；--keep-all 时保留
const NOISE = /^(Download the (React|Vue) Devtools|You are running (a development build of Vue|Vue in development mode))/i;

class CliError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const isExact = (v) => /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(String(v));

// 某个版本的包里实际有哪些文件（jsDelivr 的文件列表）。用它判断能提供哪些入口，不按版本号猜
const fileCache = new Map();
function packageFiles(name, version) {
  const key = `${name}@${version}`;
  if (!fileCache.has(key)) {
    const data = httpGetJson(`https://data.jsdelivr.com/v1/packages/npm/${key}?structure=flat`);
    fileCache.set(key, new Set((data.files || []).map((f) => f.name)));
  }
  return fileCache.get(key);
}
const hasFile = (name, version, file) => packageFiles(name, version).has(file);
const hasJsxRuntime = (version) => hasFile("react", version, "/jsx-runtime.js");

function resolveVersion(name, spec) {
  const s = spec === true || !spec ? "latest" : String(spec).trim();
  if (isExact(s)) return s;
  const data = httpGetJson(`https://data.jsdelivr.com/v1/packages/npm/${name}/resolved?specifier=${encodeURIComponent(s)}`);
  if (!data?.version) throw new CliError("version_not_found", `npm 上找不到 ${name}@${s}`);
  return data.version;
}

// 决定加载哪些框架、什么版本；返回 { react, "react-dom", vue } 中实际需要的项
function planFrameworks(flags) {
  const plan = {};
  const notes = [];
  if (flags.project) {
    const stack = detectStack(String(flags.project));
    const deps = Object.fromEntries(stack.dependencies.map((d) => [d.name, d]));
    for (const fw of ["react", "vue"]) {
      const d = deps[fw];
      if (!d) continue;
      if (stack.frameworkUsage[fw] === 0) {
        notes.push(`${fw} 在 package.json 里声明了，但源码没有用到，不加载`);
        continue;
      }
      plan[fw] = { spec: d.version || d.declared, source: d.version ? `项目 ${d.source}` : "项目 package.json 声明的范围" };
      if (d.conflicts) notes.push(`${fw} 在多个锁文件里版本不一致，按 ${d.version}（${d.source}）加载`);
    }
    const dom = deps["react-dom"];
    if (plan.react && dom) plan["react-dom"] = { spec: dom.version || dom.declared, source: dom.version ? `项目 ${dom.source}` : "项目 package.json 声明的范围" };
  }
  if (flags.react) {
    plan.react = { spec: flags.react, source: "--react" };
    delete plan["react-dom"];
  }
  if (flags.vue) plan.vue = { spec: flags.vue, source: "--vue" };
  if (plan.react && !plan["react-dom"]) plan["react-dom"] = { spec: plan.react.spec, source: "与 react 同版本" };
  for (const [name, p] of Object.entries(plan)) p.version = resolveVersion(name, p.spec);
  return { plan, notes };
}

function buildImports(plan, dev) {
  const imports = {};
  const scripts = [];
  if (plan.react) {
    const r = plan.react.version;
    const d = plan["react-dom"].version;
    const q = (external) => `?${dev ? "dev&" : ""}external=${external}`;
    imports.react = `https://esm.sh/react@${r}${dev ? "?dev" : ""}`;
    if (hasJsxRuntime(r)) imports["react/jsx-runtime"] = `https://esm.sh/react@${r}/jsx-runtime${q("react")}`;
    imports["react-dom"] = `https://esm.sh/react-dom@${d}${q("react")}`;
    if (hasFile("react-dom", d, "/client.js")) imports["react-dom/client"] = `https://esm.sh/react-dom@${d}/client${q("react,react-dom")}`;
  }
  if (plan.vue) {
    const v = plan.vue.version;
    const base = `https://cdn.jsdelivr.net/npm/vue@${v}/dist`;
    // 按这个版本的包里实际有的浏览器构建来选：ES 模块构建（两种命名）优先，没有就退回全局版
    const pick = (...names) => names.find((n) => hasFile("vue", v, `/dist/${n}`));
    const esm = dev ? pick("vue.esm-browser.js", "vue.esm.browser.js") : pick("vue.esm-browser.prod.js", "vue.esm.browser.min.js");
    if (esm) imports.vue = `${base}/${esm}`;
    else {
      const global = dev ? pick("vue.js", "vue.global.js") : pick("vue.min.js", "vue.global.prod.js");
      if (!global) throw new CliError("no_browser_build", `vue@${v} 的包里没有找到浏览器能直接加载的构建`);
      // 没有浏览器 ES 模块构建：先用 <script> 加载全局版，再把 'vue' 映射成导出 window.Vue 的模块
      scripts.push(`${base}/${global}`);
      imports.vue = "data:text/javascript,export default window.Vue;";
    }
  }
  return { imports, scripts };
}

function babelOptions(file, plan) {
  const ext = path.extname(file).toLowerCase();
  if (ext === ".js" || ext === ".mjs") return null;
  const presets = [];
  if (ext === ".ts" || ext === ".tsx") presets.push(["typescript", { isTSX: ext === ".tsx", allExtensions: true }]);
  if (ext === ".jsx" || ext === ".tsx") {
    if (!plan.react) throw new CliError("needs_react", "JSX demo 需要 React：加 --project 或 --react <版本>（Vue 的 JSX 不支持，改用 template 或渲染函数）");
    presets.push(["react", { runtime: hasJsxRuntime(plan.react.version) ? "automatic" : "classic" }]);
  }
  if (!presets.length) throw new CliError("unsupported_ext", `不支持的文件类型 ${ext}：用 .js / .mjs / .jsx / .ts / .tsx`);
  return { presets, filename: path.basename(file) };
}

const safeJson = (v) => JSON.stringify(v).replace(/</g, "\\u003c");

// 页面里先包一层 console：把参数格式化成一行文本（含 %s 等占位符），对象按 JSON 显示
const BOOTSTRAP = `(() => {
  const fmt = (v) => {
    if (typeof v === "string") return v;
    if (v instanceof Error) return v.stack || String(v);
    if (typeof v === "function") return "[Function " + (v.name || "anonymous") + "]";
    if (v === undefined) return "undefined";
    if (typeof v === "symbol") return String(v);
    if (typeof v === "bigint") return v + "n";
    try {
      const seen = new WeakSet();
      return JSON.stringify(v, (k, x) => {
        if (typeof x === "object" && x !== null) {
          if (seen.has(x)) return "[Circular]";
          seen.add(x);
          if (typeof Node !== "undefined" && x instanceof Node) return "<" + x.nodeName.toLowerCase() + ">";
          if (x instanceof Map) return { Map: [...x] };
          if (x instanceof Set) return { Set: [...x] };
        }
        if (typeof x === "function") return "[Function " + (x.name || "anonymous") + "]";
        if (x === undefined) return "undefined";
        if (typeof x === "bigint") return x + "n";
        return x;
      });
    } catch (e) { return String(v); }
  };
  const format = (args) => {
    if (typeof args[0] === "string" && /%[sdifoOc]/.test(args[0])) {
      let i = 1;
      const head = args[0].replace(/%([sdifoOc%])/g, (m, c) => {
        if (c === "%") return "%";
        if (i >= args.length) return m;
        const a = args[i++];
        if (c === "c") return "";
        if (c === "d" || c === "i") return String(parseInt(a, 10));
        if (c === "f") return String(parseFloat(a));
        return fmt(a);
      });
      return [head, ...args.slice(i).map(fmt)].join(" ");
    }
    return args.map(fmt).join(" ");
  };
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    const orig = console[level].bind(console);
    console[level] = (...args) => orig(format(args));
  }
  window.__done = () => console.debug("__demo_done__");
})();`;

function buildHtml({ source, file, imports, scripts, babel }) {
  const tags = [
    `<script type="importmap">${safeJson({ imports })}</script>`,
    `<script>${BOOTSTRAP}</script>`,
    ...scripts.map((s) => `<script src="${s}"></script>`),
    ...(babel ? [`<script src="${BABEL_URL}"></script>`] : []),
  ];
  const run = `
const SRC = ${safeJson(source)};
const FILE = ${safeJson(path.basename(file))};
const BABEL = ${safeJson(babel)};
const PRELOAD = ${safeJson(Object.keys(imports))};
try {
  // 先把框架模块和 Babel 转换做完，再标记开始：at 从 demo 代码开始执行时算起，不含 CDN 下载时间
  await Promise.all(PRELOAD.map((s) => import(s)));
  const code = BABEL ? Babel.transform(SRC, BABEL).code : SRC;
  const url = URL.createObjectURL(new Blob([code + "\\n//# sourceURL=" + FILE], { type: "text/javascript" }));
  console.debug("__demo_start__");
  await import(url);
  console.debug("__demo_loaded__");
} catch (e) {
  console.debug("__demo_start__");
  console.error(e && e.stack ? e.stack : String(e));
  console.debug("__demo_failed__");
}`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>demo</title>
${tags.join("\n")}
</head><body><div id="root"></div><div id="app"></div>
<script type="module">${run}</script>
</body></html>`;
}

function findChrome() {
  const cfgPath = expandHome(readConfig().anchors?.chrome_path);
  const candidates = [process.env.CHROME_PATH, cfgPath];
  if (process.platform === "darwin") {
    for (const app of ["Google Chrome", "Chromium", "Google Chrome Canary", "Microsoft Edge"]) {
      candidates.push(`/Applications/${app}.app/Contents/MacOS/${app}`, path.join(os.homedir(), `Applications/${app}.app/Contents/MacOS/${app}`));
    }
  } else if (process.platform === "win32") {
    for (const base of [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA]) {
      if (base) candidates.push(path.join(base, "Google", "Chrome", "Application", "chrome.exe"), path.join(base, "Microsoft", "Edge", "Application", "msedge.exe"));
    }
  } else {
    for (const dir of (process.env.PATH || "").split(path.delimiter)) {
      for (const bin of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"]) candidates.push(path.join(dir, bin));
    }
  }
  const found = candidates.find((c) => c && fs.existsSync(c));
  if (!found) throw new CliError("no_chrome", "找不到 Chrome / Chromium：安装后重试，或设置环境变量 CHROME_PATH，或 docs.mjs config set anchors.chrome_path=<路径>");
  return found;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForFile(file, timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (fs.existsSync(file)) {
      const lines = fs.readFileSync(file, "utf8").trim().split(/\r?\n/);
      if (lines[0]) return lines;
    }
    await sleep(50);
  }
  throw new CliError("chrome_start_timeout", "Chrome 启动超时：没有拿到调试端口");
}

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.listeners = [];
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString("utf8"));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners) fn(msg);
      }
    });
  }

  static connect(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.addEventListener("open", () => resolve(new Cdp(ws)), { once: true });
      ws.addEventListener("error", () => reject(new CliError("cdp_connect", `连不上 Chrome 调试端口：${url}`)), { once: true });
    });
  }

  send(method, params = {}) {
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  on(fn) {
    this.listeners.push(fn);
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // 已经断开
    }
  }
}

async function runInChrome(html, { wait, timeout, keepAll }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fe-demo-"));
  const profile = path.join(tmp, "profile");
  const htmlFile = path.join(tmp, "demo.html");
  fs.writeFileSync(htmlFile, html, "utf8");
  const proxy = process.env.https_proxy || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.HTTP_PROXY;
  // 配置目录（profile）每次新建，避免多次运行互相干扰；HTTP 缓存放在状态目录里复用，CDN 上的框架和 Babel 不用每次重新下载
  const cacheDir = fileOf("chrome-cache");
  fs.mkdirSync(cacheDir, { recursive: true });
  const args = [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-background-networking", "--disable-component-update",
    "--remote-debugging-port=0", `--user-data-dir=${profile}`, `--disk-cache-dir=${cacheDir}`,
    ...(proxy ? [`--proxy-server=${proxy}`] : []),
    "about:blank",
  ];
  const child = spawn(findChrome(), args, { stdio: ["ignore", "ignore", "ignore"] });
  const exited = new Promise((r) => child.once("exit", r));

  try {
    const [port] = await waitForFile(path.join(profile, "DevToolsActivePort"), 15000);
    const base = `http://127.0.0.1:${port}`;
    const version = await (await fetch(`${base}/json/version`)).json();
    const pages = await (await fetch(`${base}/json/list`)).json();
    const page = pages.find((p) => p.type === "page");
    if (!page) throw new CliError("no_page", "Chrome 没有可用的页面");
    const cdp = await Cdp.connect(page.webSocketDebuggerUrl);

    const logs = [];
    const errors = [];
    const browserErrors = [];
    let ignored = 0;
    let startTs = null;
    let settle;
    const finished = new Promise((r) => { settle = r; });
    const at = (ts) => (startTs == null ? null : Math.round((ts - startTs) * 10) / 10);

    cdp.on((msg) => {
      if (msg.method === "Runtime.consoleAPICalled") {
        const p = msg.params;
        const text = (p.args || []).map((a) => a.value ?? a.unserializableValue ?? a.description ?? "").join(" ");
        if (text === "__demo_start__") { if (startTs == null) startTs = p.timestamp; return; }
        if (text === "__demo_loaded__") { setTimeout(() => settle("wait"), wait); return; }
        if (text === "__demo_failed__") { setTimeout(() => settle("failed"), 100); return; }
        if (text === "__demo_done__") { setTimeout(() => settle("done"), 20); return; }
        if (!keepAll && NOISE.test(text)) { ignored += 1; return; }
        logs.push({ level: p.type === "warning" ? "warn" : p.type, text, at: at(p.timestamp) });
      } else if (msg.method === "Runtime.exceptionThrown") {
        const d = msg.params.exceptionDetails;
        errors.push({ text: d.exception?.description || d.text, at: at(msg.params.timestamp) });
      } else if (msg.method === "Log.entryAdded") {
        const e = msg.params.entry;
        if (e.level === "error") browserErrors.push({ source: e.source, text: e.text, url: e.url || null });
      }
    });
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Page.navigate", { url: pathToFileURL(htmlFile).href });

    const started = Date.now();
    let timer;
    const timedOut = new Promise((r) => { timer = setTimeout(() => r("timeout"), timeout); });
    const finishedBy = await Promise.race([finished, timedOut]);
    clearTimeout(timer);
    cdp.close();
    if (finishedBy === "timeout" && startTs == null) {
      throw new CliError("load_timeout", `${timeout} 毫秒内页面没有开始执行 demo，多半是 CDN 加载失败：${JSON.stringify(browserErrors.slice(0, 3))}`);
    }
    return { chrome: version.Browser, finishedBy, durationMs: Date.now() - started, logs, errors, browserErrors, ignoredNoise: ignored };
  } finally {
    child.kill();
    let killTimer;
    await Promise.race([exited, new Promise((r) => { killTimer = setTimeout(r, 3000); })]);
    clearTimeout(killTimer);
    if (child.exitCode == null && child.signalCode == null) child.kill("SIGKILL");
    for (let i = 0; i < 5; i += 1) {
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
        break;
      } catch {
        await sleep(200);
      }
    }
  }
}

function numberFlag(value, fallback, name) {
  if (value == null) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new CliError("usage", `--${name} 要写成不小于 0 的毫秒数：${value}`);
  return n;
}

async function main() {
  // 用的是 node 自带的 WebSocket（22 起默认可用）
  if (typeof WebSocket !== "function") throw new CliError("node_too_old", `需要 Node.js 22 或更高版本，当前是 ${process.version}`);
  const { positional, flags } = parseArgs(process.argv.slice(2), ["prod", "keep-all"]);
  const file = positional[0];
  if (!file) throw new CliError("usage", "用法：run_demo.mjs <demo 文件> [--project 目录] [--react 版本] [--vue 版本] [--prod] [--wait 毫秒] [--timeout 毫秒]（详见文件头注释）");
  const abs = path.resolve(file);
  if (!fs.existsSync(abs)) throw new CliError("not_found", `文件不存在：${abs}`);
  const dev = !flags.prod;
  const { plan, notes } = planFrameworks(flags);
  const babel = babelOptions(abs, plan);
  const { imports, scripts } = buildImports(plan, dev);
  const html = buildHtml({ source: fs.readFileSync(abs, "utf8"), file: abs, imports, scripts, babel });
  const result = await runInChrome(html, {
    wait: numberFlag(flags.wait, 1000, "wait"),
    timeout: numberFlag(flags.timeout, 30000, "timeout"),
    keepAll: Boolean(flags["keep-all"]),
  });
  const frameworks = Object.fromEntries(Object.entries(plan).map(([k, v]) => [k, { version: v.version, from: v.source }]));
  console.log(JSON.stringify({
    ok: true,
    data: {
      file: abs,
      mode: dev ? "development" : "production",
      frameworks,
      transform: babel ? babel.presets.map((p) => (Array.isArray(p) ? `${p[0]}${p[1]?.runtime ? `(${p[1].runtime})` : ""}` : p)).join("+") : null,
      availableImports: Object.keys(imports),
      notes,
      ...result,
    },
  }, null, 2));
}

main().catch((err) => {
  console.log(JSON.stringify({ ok: false, error: { code: err.code || "error", message: err.message } }, null, 2));
  process.exit(1);
});
