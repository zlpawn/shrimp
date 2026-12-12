import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import {
  DEFAULT_OUTPUT_DIR,
  resolveHome,
  resolveSkillConfigPath,
  loadSkillConfig,
  saveSkillConfig,
  slugifyTopic,
  resolveOutputTarget,
} from "../../lib/skills/leo-gemini-api-cli/scripts/config.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const SKILL_DIR = path.join(ROOT, "lib", "skills", "leo-gemini-api-cli");
const SKILL_MD = path.join(SKILL_DIR, "SKILL.md");
const CONFIG_SCRIPT = path.join(SKILL_DIR, "scripts", "config.mjs");

test("leo-gemini-api-cli SKILL.md and scripts/config.mjs match repo contract", () => {
  const md = fs.readFileSync(SKILL_MD, "utf8");
  const script = fs.readFileSync(CONFIG_SCRIPT, "utf8");

  assert.match(md, /^---\r?\nname: leo-gemini-api-cli\r?\n/);
  assert.match(md, /~\/\.shrimp\/skills\/leo-gemini-api-cli\/config\.json/);
  assert.match(md, /~\/素材\/imagine/);
  assert.match(md, /scripts\/config\.mjs/);
  assert.doesNotMatch(md, /\/Users\/[A-Za-z0-9_.-]+/);
  assert.doesNotMatch(script, /\/Users\/[A-Za-z0-9_.-]+/);
});

test("loadSkillConfig defaults to ~/素材/imagine and falls back to leo-imagine-router", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-cli-cfg-"));
  try {
    const defCfg = loadSkillConfig({ env: {}, homeDir: tmpHome });
    assert.equal(defCfg.output_dir, DEFAULT_OUTPUT_DIR);
    assert.equal(defCfg.folder_structure, "flat");

    const routerCfgPath = path.join(tmpHome, ".shrimp", "skills", "leo-imagine-router", "config.json");
    fs.mkdirSync(path.dirname(routerCfgPath), { recursive: true });
    fs.writeFileSync(routerCfgPath, JSON.stringify({ output_dir: "~/custom/router-out" }), "utf8");

    const routerFallback = loadSkillConfig({ env: {}, homeDir: tmpHome });
    assert.equal(routerFallback.output_dir, "~/custom/router-out");

    const saved = saveSkillConfig({ output_dir: "~/素材/gemini-out", folder_structure: "date" }, { env: {}, homeDir: tmpHome });
    assert.equal(saved.output_dir, "~/素材/gemini-out");
    assert.equal(saved.folder_structure, "date");

    const ownPath = resolveSkillConfigPath({}, tmpHome);
    assert.equal(ownPath, path.join(tmpHome, ".shrimp", "skills", "leo-gemini-api-cli", "config.json"));
    const mode = fs.statSync(ownPath).mode & 0o777;
    assert.equal(mode, 0o600);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("resolveOutputTarget handles single file, bundle, date structure, and explicit override", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-cli-out-"));
  try {
    const fixedDate = new Date(2026, 11, 9, 18, 30, 5);
    const single = resolveOutputTarget({
      topic: "玉龙雪山 日照金山",
      ext: "jpg",
      date: fixedDate,
      env: {},
      homeDir: tmpHome,
    });
    assert.equal(single.outputDir, path.join(tmpHome, "素材", "imagine"));
    assert.equal(single.filename, "玉龙雪山_日照金山_20261209_183005.jpg");
    assert.equal(single.fullPath, path.join(tmpHome, "素材", "imagine", "玉龙雪山_日照金山_20261209_183005.jpg"));
    assert.equal(single.isBundle, false);

    saveSkillConfig({ folder_structure: "date" }, { env: {}, homeDir: tmpHome });
    const bundle = resolveOutputTarget({
      topic: "Yulong SVG Layers",
      bundle: true,
      date: fixedDate,
      env: {},
      homeDir: tmpHome,
    });
    assert.equal(bundle.outputDir, path.join(tmpHome, "素材", "imagine", "2026-12-09"));
    assert.equal(bundle.bundleDir, path.join(tmpHome, "素材", "imagine", "2026-12-09", "yulong_svg_layers_20261209_183005"));
    assert.equal(bundle.outArg, bundle.bundleDir + path.sep);
    assert.equal(bundle.isBundle, true);

    const override = resolveOutputTarget({
      topic: "test",
      explicitOutputDir: "~/override/dir",
      date: fixedDate,
      env: {},
      homeDir: tmpHome,
    });
    assert.equal(override.baseDir, resolveHome("~/override/dir", tmpHome));
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("config.mjs CLI supports set, get, and resolve", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "gemini-cli-bin-"));
  try {
    const cfgPath = path.join(tmpHome, ".shrimp", "skills", "leo-gemini-api-cli", "config.json");
    const env = { ...process.env, HOME: tmpHome, LEO_GEMINI_API_CLI_CONFIG_PATH: cfgPath };

    const setOut = JSON.parse(
      execFileSync("node", [CONFIG_SCRIPT, "set", "--output-dir", "~/素材/imagine"], { env, encoding: "utf8" })
    );
    assert.equal(setOut.output_dir, "~/素材/imagine");
    assert.equal(setOut.resolved_output_dir, path.join(tmpHome, "素材", "imagine"));

    const getOut = JSON.parse(
      execFileSync("node", [CONFIG_SCRIPT, "get"], { env, encoding: "utf8" })
    );
    assert.equal(getOut.output_dir, "~/素材/imagine");
    assert.equal(getOut.folder_structure, "flat");

    const resOut = JSON.parse(
      execFileSync("node", [CONFIG_SCRIPT, "resolve", "--topic", "svg海报", "--bundle", "--mkdir"], { env, encoding: "utf8" })
    );
    assert.equal(resOut.isBundle, true);
    assert.ok(fs.existsSync(resOut.bundleDir));
    assert.equal(slugifyTopic("svg海报"), "svg海报");
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});
