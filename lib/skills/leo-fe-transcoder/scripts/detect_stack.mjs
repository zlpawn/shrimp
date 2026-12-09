#!/usr/bin/env node
// 探测前端项目的技术栈与实际版本。只输出从项目里读到的事实（依赖与版本、配置文件、入口、挂载点、源码用到了哪个框架），
// 不附带任何框架知识；跟版本有关的行为到对应版本的官方文档里查。
// 用法：node detect_stack.mjs [项目目录，默认当前目录]
// 输出 JSON：成功 { ok: true, data }，失败 { ok: false, error: { code, message } }
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CATEGORIES = {
  framework: ["react", "vue", "svelte", "solid-js", "preact", "@angular/core"],
  metaFramework: ["next", "nuxt", "umi", "@umijs/max", "dva", "@remix-run/react", "astro", "gatsby", "@sveltejs/kit"],
  build: ["vite", "webpack", "@rspack/core", "@rsbuild/core", "@vue/cli-service", "react-scripts", "@craco/craco", "parcel", "rollup", "esbuild", "turbo"],
  compiler: ["typescript", "@babel/core", "babel-core", "@swc/core", "swc-loader", "ts-loader", "vue-loader", "@vitejs/plugin-vue", "@vitejs/plugin-react", "@vitejs/plugin-react-swc"],
  router: ["react-router-dom", "react-router", "vue-router", "@tanstack/react-router"],
  state: ["redux", "@reduxjs/toolkit", "react-redux", "redux-saga", "redux-thunk", "mobx", "mobx-react", "zustand", "jotai", "recoil", "valtio", "vuex", "pinia"],
  data: ["axios", "swr", "@tanstack/react-query", "@tanstack/vue-query", "react-query", "umi-request", "ky", "ahooks"],
  ui: ["antd", "antd-mobile", "@ant-design/pro-components", "@arco-design/web-react", "@arco-design/web-vue", "element-ui", "element-plus", "ant-design-vue", "vant", "@mui/material", "@chakra-ui/react", "@radix-ui/react-slot", "@base-ui/react", "naive-ui", "tdesign-vue-next", "tdesign-react"],
  style: ["less", "sass", "node-sass", "stylus", "tailwindcss", "styled-components", "@emotion/react", "postcss", "postcss-pxtorem", "postcss-px-to-viewport"],
  test: ["jest", "vitest", "@testing-library/react", "@testing-library/vue", "@vue/test-utils", "@playwright/test", "cypress", "mocha"],
  lint: ["eslint", "prettier", "stylelint", "@biomejs/biome", "husky", "lint-staged"],
};

const CONFIG_FILES = {
  vite: /^vite\.config\.(js|mjs|cjs|ts|mts)$/,
  webpack: /^webpack(\.[\w-]+)*\.(js|cjs|mjs|ts)$/,
  "vue-cli": /^vue\.config\.(js|cjs|mjs|ts)$/,
  next: /^next\.config\.(js|mjs|cjs|ts)$/,
  nuxt: /^nuxt\.config\.(js|mjs|ts)$/,
  umi: /^\.umirc(\.\w+)?\.(js|ts)$/,
  rsbuild: /^rsbuild\.config\.(js|mjs|ts)$/,
  craco: /^craco\.config\.(js|ts)$/,
  tsconfig: /^tsconfig(\.[\w-]+)?\.json$/,
  tailwind: /^tailwind\.config\.(js|cjs|mjs|ts)$/,
};

const ENTRY_CANDIDATES = [
  "src/main.ts", "src/main.js", "src/main.tsx", "src/main.jsx",
  "src/index.tsx", "src/index.ts", "src/index.jsx", "src/index.js",
  "src/app.tsx", "src/app.ts", "src/App.tsx", "src/App.jsx", "src/App.vue",
  "app/layout.tsx", "src/app/layout.tsx", "pages/_app.tsx", "src/pages/_app.tsx", "app.vue",
];

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", ".nuxt", "coverage", ".turbo"]);

export class DetectError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function fail(code, message) {
  throw new DetectError(code, message);
}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function readJson(file) {
  const text = readText(file);
  if (text == null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

// 按「实际装上的 → 锁文件 → package.json 声明的范围」的顺序取版本
function makeResolver(root) {
  const npmLock = readJson(path.join(root, "package-lock.json"));
  const pnpmLock = readText(path.join(root, "pnpm-lock.yaml"));
  const yarnLock = readText(path.join(root, "yarn.lock"));

  function fromLockfiles(name) {
    const found = [];
    if (npmLock) {
      const v = npmLock.packages?.[`node_modules/${name}`]?.version || npmLock.dependencies?.[name]?.version;
      if (v) found.push({ version: v, source: `package-lock.json(v${npmLock.lockfileVersion})` });
    }
    if (pnpmLock) {
      const re = new RegExp(`\\n\\s+'?${escapeRe(name)}'?:\\n\\s+specifier: [^\\n]+\\n\\s+version: '?([^\\s('\\n]+)`);
      const m = pnpmLock.match(re);
      if (m) found.push({ version: m[1], source: "pnpm-lock.yaml" });
    }
    if (yarnLock) {
      const re = new RegExp(`^"?${escapeRe(name)}@[^\\n]*:\\n\\s+version:? "?([^"\\n]+)"?`, "m");
      const m = yarnLock.match(re);
      if (m) found.push({ version: m[1], source: "yarn.lock" });
    }
    return found;
  }

  return function resolve(name) {
    const locked = fromLockfiles(name);
    const installed = readJson(path.join(root, "node_modules", ...name.split("/"), "package.json"));
    const primary = installed?.version ? { version: installed.version, source: "node_modules" } : locked[0];
    if (!primary) return { version: null, source: "declared-only" };
    const conflicts = locked.filter((l) => l.version !== primary.version);
    return conflicts.length ? { ...primary, conflicts } : primary;
  };
}

const major = (v) => {
  const m = String(v || "").match(/(\d+)(?:\.(\d+))?/);
  return m ? { major: Number(m[1]), minor: Number(m[2] || 0) } : null;
};

function listConfigFiles(root) {
  const names = fs.readdirSync(root);
  const found = {};
  for (const [kind, re] of Object.entries(CONFIG_FILES)) {
    const hits = names.filter((n) => re.test(n));
    if (hits.length) found[kind] = hits;
  }
  // 有的项目把 webpack 配置放在 webpack/ 或 build/ 目录里
  for (const dir of ["webpack", "build", "config"]) {
    const full = path.join(root, dir);
    if (!fs.existsSync(full) || !fs.statSync(full).isDirectory()) continue;
    const hits = fs.readdirSync(full).filter((n) => /\.(js|cjs|mjs|ts)$/.test(n) && (dir === "webpack" || /webpack|vite/i.test(n)));
    if (hits.length) found[`${dir}/`] = hits;
  }
  return found;
}

function listDirs(root, rel, depth) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) return [];
  const out = [];
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    if (!entry.isDirectory() || SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
    const child = path.posix.join(rel, entry.name);
    out.push(child);
    if (depth > 1) out.push(...listDirs(root, child, depth - 1));
  }
  return out;
}

const SOURCE_EXTS = new Set([".vue", ".tsx", ".jsx", ".ts", ".js", ".mjs", ".less", ".scss", ".css"]);
const CODE_EXTS = new Set([".vue", ".tsx", ".jsx", ".ts", ".js", ".mjs"]);
const IMPORT_RE = {
  react: /(?:from\s+|require\(\s*|import\s+)['"](?:react|react-dom(?:\/client)?)['"]/,
  vue: /(?:from\s+|require\(\s*|import\s+)['"]vue['"]/,
};
const MOUNT_RE = /\b(createRoot|hydrateRoot|ReactDOM\.render|ReactDOM\.hydrate|new Vue|createApp|createSSRApp|app\.start)\s*\(/g;
const TEST_FILE_RE = /(\.(test|spec)\.[cm]?[jt]sx?$)|(\/__tests__\/)|(\/e2e\/)|(^e2e\/)/;
// 根目录下的构建 / 工具配置文件不算业务源码
const ROOT_CONFIG_RE = /\.config\.[cm]?[jt]s$|^\.?[\w-]*rc\.[cm]?js$|^(webpack|vite|rollup|babel|postcss|tailwind|jest|vitest|eslint|prettier)[\w.-]*\.[cm]?[jt]s$/;
const MAX_SCAN_FILES = 20000;

// 从项目根目录走一遍源码：按扩展名计数、统计各框架实际被 import 的文件数、找挂载点（应用真正的入口）
function scanSource(root, rel, acc) {
  const full = path.join(root, rel);
  if (!fs.existsSync(full)) return acc;
  for (const entry of fs.readdirSync(full, { withFileTypes: true })) {
    if (acc.scannedFiles >= MAX_SCAN_FILES) {
      acc.truncated = true;
      return acc;
    }
    if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
    const child = rel ? path.posix.join(rel, entry.name) : entry.name;
    if (entry.isDirectory()) {
      if (!rel) acc.scannedDirs.push(entry.name);
      scanSource(root, child, acc);
      continue;
    }
    const ext = path.extname(entry.name).toLowerCase();
    if (!SOURCE_EXTS.has(ext)) continue;
    if (!rel && ROOT_CONFIG_RE.test(entry.name)) continue;
    acc.scannedFiles += 1;
    acc.fileCounts[ext] = (acc.fileCounts[ext] || 0) + 1;
    if (!CODE_EXTS.has(ext)) continue;
    const text = readText(path.join(root, child)) || "";
    if (ext === ".vue" || IMPORT_RE.vue.test(text)) acc.usage.vue += 1;
    if (IMPORT_RE.react.test(text)) acc.usage.react += 1;
    else if (ext === ".jsx" || ext === ".tsx") acc.jsxWithoutReactImport += 1;
    if (TEST_FILE_RE.test(child)) continue;
    const calls = new Set([...text.matchAll(MOUNT_RE)].map((m) => m[1]));
    // app.start( 是 dva 的挂载写法，名字太常见，只在 import 了 dva 的文件里算
    if (calls.has("app.start") && !/['"]dva['"]/.test(text)) calls.delete("app.start");
    if (calls.size && acc.mountPoints.length < 20) acc.mountPoints.push({ file: child, calls: [...calls] });
  }
  return acc;
}

export function detectStack(dir) {
  const root = path.resolve(dir || process.cwd());
  if (!fs.existsSync(root)) fail("not_found", `目录不存在：${root}`);
  const pkg = readJson(path.join(root, "package.json"));
  if (!pkg) fail("no_package_json", `${root} 下没有可解析的 package.json；如果是 monorepo，请传入具体子应用的目录`);

  const resolve = makeResolver(root);
  const categoryOf = {};
  for (const [category, names] of Object.entries(CATEGORIES)) for (const n of names) categoryOf[n] = category;
  // 列出全部依赖；CATEGORIES 只给认识的包打分类标签，不认识的照样列出（category 为 null）
  const dependencies = [];
  for (const [kind, deps] of [["dependencies", pkg.dependencies], ["devDependencies", pkg.devDependencies], ["peerDependencies", pkg.peerDependencies]]) {
    for (const [name, range] of Object.entries(deps || {})) {
      if (dependencies.some((d) => d.name === name)) continue;
      dependencies.push({ name, kind, category: categoryOf[name] || null, declared: range, ...resolve(name) });
    }
  }
  const pkgs = Object.fromEntries(dependencies.map((d) => [d.name, d]));
  const stack = {};
  for (const category of Object.keys(CATEGORIES)) {
    const hits = CATEGORIES[category].filter((n) => pkgs[n]).map((n) => pkgs[n]);
    if (hits.length) stack[category] = hits;
  }

  const lockfiles = ["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock"].filter((f) => fs.existsSync(path.join(root, f)));
  const warnings = [];
  if (lockfiles.length > 1) warnings.push(`同时存在多个锁文件（${lockfiles.join("、")}），实际用哪个包管理器以团队约定或 CI 脚本为准，版本可能不一致。`);
  if (!fs.existsSync(path.join(root, "node_modules"))) warnings.push("没有 node_modules：版本取自锁文件或 package.json 声明的范围，未安装依赖时无法在本项目里直接运行代码验证。");
  const unknown = dependencies.filter((d) => d.source === "declared-only").map((d) => `${d.name}@${d.declared}`);
  if (unknown.length) warnings.push(`${unknown.length} 个包只找到声明的范围，实际版本未知：${unknown.slice(0, 8).join("、")}${unknown.length > 8 ? " 等" : ""}。`);
  for (const info of dependencies.filter((d) => d.conflicts)) {
    warnings.push(`${info.name} 的版本不一致：${[info, ...info.conflicts].map((c) => `${c.version}（${c.source}）`).join("、")}。`);
  }
  if (pkg.workspaces || fs.existsSync(path.join(root, "pnpm-workspace.yaml"))) warnings.push("这是 monorepo 根目录，各子包的技术栈可能不同，请对具体子包再跑一次。");

  const scan = { fileCounts: {}, usage: { react: 0, vue: 0 }, mountPoints: [], scannedDirs: [], scannedFiles: 0, truncated: false, jsxWithoutReactImport: 0 };
  scanSource(root, "", scan);
  // 不 import react 的 .jsx / .tsx：声明了 react 且没有用 Vue 写 JSX 的插件时才算 React 文件，否则单独报告
  const vueJsx = Boolean(pkgs["@vitejs/plugin-vue-jsx"] || pkgs["@vue/babel-plugin-jsx"] || pkgs["@vue/babel-preset-jsx"]);
  if (pkgs.react && !vueJsx) scan.usage.react += scan.jsxWithoutReactImport;
  if (scan.truncated) warnings.push(`源码文件超过 ${MAX_SCAN_FILES} 个，只扫描了前 ${MAX_SCAN_FILES} 个：frameworkUsage、mountPoints 可能不全，必要时对具体子目录再跑一次。`);
  if (!stack.build && !stack.metaFramework) warnings.push("分类表里没有识别出构建工具：看 scripts 里 dev / build 实际调用的命令，以及 dependencies 里 category 为 null 的包（可能是公司内部封装的 CLI）。");
  const mountCalls = [...new Set(scan.mountPoints.flatMap((m) => m.calls))];
  if (pkgs.react && mountCalls.includes("ReactDOM.render") && mountCalls.some((c) => c === "createRoot" || c === "hydrateRoot")) {
    warnings.push("源码里既有 ReactDOM.render 挂载，也有 createRoot / hydrateRoot 挂载：按 mountPoints 确认各页面用的是哪一种。");
  }
  for (const fw of ["react", "vue"]) {
    if (!pkgs[fw] || scan.usage[fw] > 0) continue;
    warnings.push(`package.json 声明了 ${fw}，但扫描的源码里没有文件 import 它：可能是遗留依赖，讲解前先确认项目实际用的是哪个框架。`);
  }
  if (scan.usage.react > 0 && scan.usage.vue > 0) warnings.push(`源码里同时用到 React（${scan.usage.react} 个文件）和 Vue（${scan.usage.vue} 个文件）：先按目录确认要看的代码属于哪个框架。`);

  const data = {
    root,
    name: pkg.name || path.basename(root),
    packageManager: pkg.packageManager || null,
    lockfiles,
    scripts: pkg.scripts || {},
    stack,
    dependencies,
    frameworkUsage: scan.usage,
    scanned: { dirs: scan.scannedDirs, files: scan.scannedFiles, truncated: scan.truncated },
    configFiles: listConfigFiles(root),
    entries: ENTRY_CANDIDATES.filter((f) => fs.existsSync(path.join(root, f))),
    mountPoints: scan.mountPoints,
    srcDirs: listDirs(root, "src", 2).slice(0, 60),
    fileCounts: scan.fileCounts,
    warnings,
  };
  return data;
}

// 比较真实路径：skill 常通过软链接调用（如 ~/.kiro/skills → ~/.agents/skills），node 加载时会解析软链接，argv[1] 不会
const realOrSelf = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};
const isMain = Boolean(process.argv[1]) && realOrSelf(process.argv[1]) === realOrSelf(fileURLToPath(import.meta.url));
if (isMain) {
  try {
    console.log(JSON.stringify({ ok: true, data: detectStack(process.argv[2]) }, null, 2));
  } catch (err) {
    console.log(JSON.stringify({ ok: false, error: { code: err.code || "error", message: err.message } }, null, 2));
    process.exit(1);
  }
}
