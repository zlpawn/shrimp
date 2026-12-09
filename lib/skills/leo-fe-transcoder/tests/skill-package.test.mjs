// 离线测试：不联网、不启动 Chrome。联网与浏览器行为靠手动实测（见 SKILL.md 第一节第 5 条）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { SkillInstaller } from "../../../session-sync/skill-installer.mjs";
import { detectStack } from "../scripts/detect_stack.mjs";

const SKILL_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(SKILL_DIR, rel), "utf8");
const FILES = [
  "SKILL.md",
  "scripts/detect_stack.mjs",
  "scripts/docs.mjs",
  "scripts/run_demo.mjs",
  "scripts/lib/args.mjs",
  "scripts/lib/config.mjs",
  "scripts/lib/detect_env.mjs",
  "scripts/lib/http.mjs",
  "references/teaching-examples.md",
  "references/project-extension-protocol.md",
];

const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const writeJson = (file, data) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
};

function runCli(script, args, env = {}) {
  const r = spawnSync(process.execPath, [path.join(SKILL_DIR, "scripts", script), ...args], {
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
  return { status: r.status, json: JSON.parse(r.stdout) };
}

test("安装后包含全部脚本和参考资料", () => {
  const dir = path.join(tmp("fe-install-"), ".agents", "skills", "leo-fe-transcoder");
  SkillInstaller.installBaseSkill(dir, "leo-fe-transcoder");
  for (const rel of FILES) assert.ok(fs.existsSync(path.join(dir, rel)), `missing ${rel}`);
});

test("SKILL.md 的 frontmatter 和引用的文件都存在", () => {
  const skill = read("SKILL.md");
  assert.match(skill, /^---\nname: leo-fe-transcoder\ndescription: "[^"]+"\n---\n/);
  const refs = new Set([...skill.matchAll(/`((?:scripts|references)\/[\w./-]+)/g)].map((m) => m[1]));
  for (const rel of refs) assert.ok(fs.existsSync(path.join(SKILL_DIR, rel)), `SKILL.md 引用了不存在的文件 ${rel}`);
  for (const cmd of ["docs.mjs config", "docs.mjs status", "docs.mjs sync", "docs.mjs resolve", "docs.mjs search", "docs.mjs web", "detect_stack.mjs", "run_demo.mjs"]) {
    assert.ok(skill.includes(cmd), `SKILL.md 缺少命令 ${cmd}`);
  }
});

test("不预置前端知识：没有字典、题库、链接索引，也不再输出版本说明", () => {
  for (const rel of ["references/java-mental-model-dictionary.md", "references/interview-bank.md", "references/doc-index.md"]) {
    assert.ok(!fs.existsSync(path.join(SKILL_DIR, rel)), `不应存在 ${rel}`);
  }
  assert.ok(!read("scripts/detect_stack.mjs").includes("versionNotes"));
  assert.ok(!read("SKILL.md").includes("versionNotes"));
});

test("detect_stack：版本取锁文件，报告冲突、未用到的框架和未分类依赖", () => {
  const root = tmp("fe-proj-");
  writeJson(path.join(root, "package.json"), {
    name: "demo",
    dependencies: { react: "^18.2.0", "react-dom": "^18.2.0", vue: "^2.6.0", "@corp/build-cli": "1.0.0" },
  });
  writeJson(path.join(root, "package-lock.json"), {
    lockfileVersion: 3,
    packages: {
      "node_modules/react": { version: "18.3.1" },
      "node_modules/react-dom": { version: "18.3.1" },
      "node_modules/vue": { version: "2.6.14" },
    },
  });
  fs.writeFileSync(path.join(root, "pnpm-lock.yaml"), "importers:\n  .:\n    dependencies:\n      react:\n        specifier: ^18.2.0\n        version: 18.2.0\n");
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "main.tsx"), "import { createRoot } from 'react-dom/client';\ncreateRoot(document.getElementById('root')).render(null);\n");

  const d = detectStack(root);
  const dep = Object.fromEntries(d.dependencies.map((x) => [x.name, x]));
  assert.equal(dep.react.version, "18.3.1");
  assert.equal(dep.react.conflicts[0].version, "18.2.0");
  assert.equal(dep["@corp/build-cli"].category, null);
  assert.equal(dep["@corp/build-cli"].source, "declared-only");
  assert.equal(d.frameworkUsage.vue, 0);
  assert.deepEqual(d.mountPoints, [{ file: "src/main.tsx", calls: ["createRoot"] }]);
  const warnings = d.warnings.join("\n");
  assert.match(warnings, /react 的版本不一致/);
  assert.match(warnings, /声明了 vue，但扫描的源码里没有文件 import 它/);
  assert.match(warnings, /没有识别出构建工具/);
  assert.equal(d.versionNotes, undefined);
});

test("detect_stack：Vue 的 TSX 不算 React；源码不在 src/ 也能扫到", () => {
  const vueTsx = tmp("fe-vuetsx-");
  writeJson(path.join(vueTsx, "package.json"), { dependencies: { vue: "3.4.0" }, devDependencies: { "@vitejs/plugin-vue-jsx": "3.0.0", vite: "5.0.0" } });
  fs.mkdirSync(path.join(vueTsx, "src"));
  fs.writeFileSync(path.join(vueTsx, "src", "App.tsx"), "import { defineComponent } from 'vue';\nexport default defineComponent(() => () => <div />);\n");
  fs.writeFileSync(path.join(vueTsx, "src", "Item.tsx"), "export const Item = () => <i />;\n");
  fs.writeFileSync(path.join(vueTsx, "vite.config.ts"), "import vue from 'vue';\n");
  const a = detectStack(vueTsx);
  assert.equal(a.frameworkUsage.react, 0);
  assert.equal(a.frameworkUsage.vue, 1, "根目录的 vite.config.ts 不算业务源码");
  assert.ok(!a.warnings.some((w) => /同时用到 React/.test(w)));

  const client = tmp("fe-client-");
  writeJson(path.join(client, "package.json"), { dependencies: { react: "18.3.1", "react-dom": "18.3.1" } });
  fs.mkdirSync(path.join(client, "client", "views"), { recursive: true });
  fs.writeFileSync(path.join(client, "client", "main.jsx"), "import { createRoot } from 'react-dom/client';\ncreateRoot(el).render(<App />);\n");
  fs.writeFileSync(path.join(client, "client", "views", "Home.jsx"), "export default () => <b />;\n");
  const b = detectStack(client);
  assert.equal(b.frameworkUsage.react, 2);
  assert.deepEqual(b.scanned.dirs, ["client"]);
  assert.equal(b.mountPoints[0].file, "client/main.jsx");
  assert.ok(!b.warnings.some((w) => /遗留依赖/.test(w)));
});

test("docs.mjs config：缺失项、探测候选与点号写入", () => {
  const home = tmp("fe-home-");
  const fakeHome = tmp("fe-user-");
  const jdk = path.join(fakeHome, "jdk");
  fs.mkdirSync(path.join(jdk, "bin"), { recursive: true });
  fs.writeFileSync(path.join(jdk, "bin", process.platform === "win32" ? "java.exe" : "java"), "");
  fs.writeFileSync(path.join(jdk, "release"), 'JAVA_VERSION="21.0.1"\n');
  const env = { FE_TRANSCODER_HOME: home, HOME: fakeHome, USERPROFILE: fakeHome, JAVA_HOME: jdk, SDKMAN_DIR: path.join(fakeHome, "none") };

  const first = runCli("docs.mjs", ["config"], env).json;
  assert.equal(first.data.exists, false);
  assert.deepEqual(first.data.missing, ["docs_root", "java_sdk_root", "obsidian_vault_root"]);
  assert.equal(first.data.detected.java_sdk_root[0].path, jdk);
  assert.equal(first.data.detected.java_sdk_root[0].version, "21.0.1");

  const set = runCli("docs.mjs", ["config", "set", `anchors.docs_root=${home}`, "projects.p1.repos.front=./web", "projects.p1.repos.backend=null"], env);
  assert.equal(set.status, 0);
  const cfg = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8"));
  assert.equal(cfg.anchors.docs_root, home);
  assert.deepEqual(cfg.projects.p1.repos, { front: "./web", backend: null });
  assert.ok(cfg.created_at && cfg.updated_at);
});

test("docs.mjs resolve：按主版本选文档，未用到的框架标记 unused", () => {
  const env = { FE_TRANSCODER_HOME: tmp("fe-home-") };
  const pick = (fw, v) => runCli("docs.mjs", ["resolve", fw, v], env).json.data[0].doc;
  assert.equal(pick("react", "19.2.0"), "react-19-zh");
  assert.equal(pick("react", "18.3.1"), "react-18");
  assert.equal(pick("react", "16.11.0"), "react-legacy");
  assert.equal(pick("vue", "3.4.22"), "vue-3-zh");
  assert.equal(pick("vue", "2.6.12"), "vue-2-zh");

  const root = tmp("fe-proj-");
  writeJson(path.join(root, "package.json"), { dependencies: { react: "17.0.2", vue: "2.6.12" } });
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "a.jsx"), "export default () => null;\n");
  const byFw = Object.fromEntries(runCli("docs.mjs", ["resolve", "--project", root], env).json.data.map((r) => [r.framework, r]));
  assert.equal(byFw.react.doc, "react-legacy");
  assert.equal(byFw.vue.unused, true);
});

test("run_demo.mjs：参数错误在启动 Chrome 之前就报出", () => {
  assert.equal(runCli("run_demo.mjs", []).json.error.code, "usage");
  assert.equal(runCli("run_demo.mjs", [path.join(os.tmpdir(), "no-such-demo.js")]).json.error.code, "not_found");
  const jsx = path.join(tmp("fe-demo-"), "a.jsx");
  fs.writeFileSync(jsx, "export default 1;\n");
  assert.equal(runCli("run_demo.mjs", [jsx]).json.error.code, "needs_react");
});

test("docs.mjs resolve：解析不出版本号时提示去问用户", () => {
  const env = { FE_TRANSCODER_HOME: tmp("fe-home-") };
  const r = runCli("docs.mjs", ["resolve", "react", "workspace:*"], env).json.data[0];
  assert.equal(r.doc, null);
  assert.match(r.message, /解析不出版本号/);
});

test("独立性：不读取其他 skill 的配置；源码站点标了 kind", () => {
  for (const rel of ["scripts/lib/detect_env.mjs", "scripts/docs.mjs", "scripts/detect_stack.mjs", "scripts/run_demo.mjs"]) {
    assert.doesNotMatch(read(rel), /leo-(ai|lc)-transcoder/, `${rel} 不应引用其他 skill`);
  }
  const text = read("scripts/docs.mjs");
  for (const id of ["react-src", "vue3-src", "vue2-src"]) assert.match(text, new RegExp(`"${id}": \\{[^}]*kind: "source"`));
});

test("通过软链接调用脚本也有输出（~/.kiro/skills 指向 ~/.agents/skills 的装法）", () => {
  const link = path.join(tmp("fe-link-"), "leo-fe-transcoder");
  fs.symlinkSync(SKILL_DIR, link, "dir");
  const root = tmp("fe-proj-");
  writeJson(path.join(root, "package.json"), { dependencies: { vue: "3.4.0" } });
  for (const [script, args] of [["detect_stack.mjs", [root]], ["docs.mjs", ["resolve", "vue", "3.4.0"]], ["run_demo.mjs", []]]) {
    const r = spawnSync(process.execPath, [path.join(link, "scripts", script), ...args], {
      encoding: "utf8",
      env: { ...process.env, FE_TRANSCODER_HOME: tmp("fe-home-") },
    });
    assert.ok(r.stdout.trim().startsWith("{"), `${script} 经软链接调用没有输出 JSON`);
  }
});
