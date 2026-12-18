import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const ROOT = path.resolve(import.meta.dirname, "../..");
const SKILL_DIR = path.join(ROOT, "lib", "skills", "leo-audio-router");

const {
  DEFAULT_MODEL_CACHE_DIR,
  ensureModelLayout,
  getConfigPath,
  readConfig,
  resolveModelPaths,
  resolveOutputDest,
  saveConfig,
} = await import(path.join(SKILL_DIR, "scripts", "lib", "config.mjs"));

const { createRegistry, routeTask } = await import(
  path.join(SKILL_DIR, "scripts", "lib", "registry.mjs")
);

test("SKILL.md, references, and zero gateway dependencies are intact", () => {
  const skill = fs.readFileSync(path.join(SKILL_DIR, "SKILL.md"), "utf8");
  const catalog = fs.readFileSync(path.join(SKILL_DIR, "references", "engines-catalog.md"), "utf8");
  const extGuide = fs.readFileSync(path.join(SKILL_DIR, "references", "extension-guide.md"), "utf8");

  assert.match(skill, /^---\r?\nname: leo-audio-router\r?\ndescription: .+/);
  assert.ok(skill.includes("~/project/AI-MODEL"));
  assert.ok(skill.includes("references/engines-catalog.md"));
  assert.ok(skill.includes("references/extension-guide.md"));
  assert.ok(catalog.includes("audio-separator"));
  assert.ok(catalog.includes("demucs"));
  assert.ok(catalog.includes("deepfilter"));
  assert.ok(extGuide.includes("custom-engines.json"));

  // Ensure zero runtime imports from shrimp gateway directories
  const scriptsDir = path.join(SKILL_DIR, "scripts");
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".mjs")) {
        const content = fs.readFileSync(full, "utf8");
        assert.doesNotMatch(content, /gateway\.config|gateway\.db|shrimp\/lib/i);
      }
    }
  };
  walk(scriptsDir);
});

test("config.mjs persists ~/project/AI-MODEL and classified subdirectories", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "leo-audio-cfg-"));
  const prevEnv = process.env.LEO_AUDIO_ROUTER_CONFIG;
  const cfgFile = path.join(tmpRoot, "config.json");
  process.env.LEO_AUDIO_ROUTER_CONFIG = cfgFile;

  try {
    assert.equal(getConfigPath(), cfgFile);
    const defaults = readConfig();
    assert.equal(defaults.model_cache_dir, DEFAULT_MODEL_CACHE_DIR);
    assert.equal(defaults.category_dirs.audio_separation, "audio-separation");
    assert.equal(defaults.category_dirs.llm, "llm");

    const customModelRoot = path.join(tmpRoot, "AI-MODEL");
    const saved = saveConfig({ model_cache_dir: customModelRoot, output_dir: path.join(tmpRoot, "out") });
    assert.equal(saved.config.model_cache_dir, customModelRoot);

    const layout = ensureModelLayout(saved.config);
    assert.equal(layout.rootDir, customModelRoot);
    assert.ok(fs.existsSync(path.join(customModelRoot, "llm")));
    assert.ok(fs.existsSync(path.join(customModelRoot, "speech")));
    assert.ok(fs.existsSync(path.join(customModelRoot, "vision")));
    assert.ok(fs.existsSync(path.join(customModelRoot, "audio-separation", "audio-separator")));
    assert.ok(fs.existsSync(path.join(customModelRoot, "audio-separation", "demucs")));
    assert.ok(fs.existsSync(path.join(customModelRoot, "audio-separation", "deepfilter")));
    assert.ok(fs.existsSync(path.join(customModelRoot, "shared-cache", "huggingface")));

    const sepPaths = resolveModelPaths(saved.config, "audio-separator", "audio_separation", "audio-separator");
    assert.equal(sepPaths.engineDir, path.join(customModelRoot, "audio-separation", "audio-separator"));

    const dest = resolveOutputDest(saved.config, {
      inputPath: "/tmp/my song (live).mp3",
      task: "vocal",
      engine: "audio-separator",
    });
    assert.ok(dest.runDir.includes(path.join("out", "vocal", dest.dateFolder, "my song (live)_audio-separator_")));
  } finally {
    if (prevEnv === undefined) delete process.env.LEO_AUDIO_ROUTER_CONFIG;
    else process.env.LEO_AUDIO_ROUTER_CONFIG = prevEnv;
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("registry routes tasks, composite pipelines, and declarative custom engines", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "leo-audio-reg-"));
  try {
    const customFile = path.join(tmpRoot, "custom-engines.json");
    fs.writeFileSync(
      customFile,
      JSON.stringify([
        {
          id: "audiosep-cli",
          displayName: "AudioSep Custom",
          category: "audio_separation",
          subdir: "audiosep",
          tasks: ["text-sep"],
          binaries: ["audiosep-cli"],
          defaultModel: "audiosep_base.ckpt",
          argsTemplate: ["--audio", "{input}", "--out", "{outputDir}", "--model-dir", "{modelDir}"],
          env: { HF_HOME: "{sharedHfDir}" },
        },
      ]),
      "utf8"
    );

    const cfg = {
      ...readConfig(),
      model_cache_dir: path.join(tmpRoot, "AI-MODEL"),
      custom_engines_file: customFile,
    };
    const reg = createRegistry(cfg);

    assert.equal(reg.has("audio-separator"), true);
    assert.equal(reg.has("demucs"), true);
    assert.equal(reg.has("deepfilter"), true);
    assert.equal(reg.has("audiosep-cli"), true);

    assert.equal(routeTask({ task: "vocal", config: cfg, registry: reg }).steps[0].engine, "audio-separator");
    assert.equal(routeTask({ task: "stems", config: cfg, registry: reg }).steps[0].engine, "demucs");
    assert.equal(routeTask({ task: "denoise", config: cfg, registry: reg }).steps[0].engine, "deepfilter");
    assert.equal(routeTask({ task: "text-sep", config: cfg, registry: reg }).steps[0].engine, "audiosep-cli");

    const pipe = routeTask({ task: "vocal+denoise", config: cfg, registry: reg });
    assert.equal(pipe.mode, "pipeline");
    assert.deepEqual(
      pipe.steps.map((s) => s.engine),
      ["audio-separator", "deepfilter"]
    );

    // Check adapter command construction and AI-MODEL injection
    const ctx = { config: cfg };
    const sepCmd = reg.get("audio-separator").buildCommand(
      ctx,
      { inputPath: "/tmp/song.mp3", task: "vocal", outputDir: "/tmp/out", dryRun: true },
      { binPath: "/usr/local/bin/audio-separator" }
    );
    assert.ok(sepCmd.args.includes("--model_file_dir"));
    assert.ok(sepCmd.args.includes(path.join(tmpRoot, "AI-MODEL", "audio-separation", "audio-separator")));
    assert.ok(sepCmd.args.includes("--single_stem"));
    assert.ok(sepCmd.args.includes("Vocals"));

    const demucsCmd = reg.get("demucs").buildCommand(
      ctx,
      { inputPath: "/tmp/song.mp3", task: "stems", outputDir: "/tmp/out", format: "mp3", dryRun: true },
      { binPath: "/usr/local/bin/demucs" }
    );
    assert.equal(demucsCmd.env.TORCH_HOME, path.join(tmpRoot, "AI-MODEL", "audio-separation", "demucs"));
    assert.ok(demucsCmd.args.includes("--mp3"));

    const customCmd = reg.get("audiosep-cli").buildCommand(
      ctx,
      { inputPath: "/tmp/mix.wav", task: "text-sep", outputDir: "/tmp/out", dryRun: true },
      { binPath: "/usr/local/bin/audiosep-cli" }
    );
    assert.deepEqual(customCmd.args, [
      "--audio",
      "/tmp/mix.wav",
      "--out",
      "/tmp/out",
      "--model-dir",
      path.join(tmpRoot, "AI-MODEL", "audio-separation", "audiosep"),
    ]);
    assert.equal(customCmd.env.HF_HOME, path.join(tmpRoot, "AI-MODEL", "shared-cache", "huggingface"));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("router.mjs runs cleanly when copied standalone outside the gateway repo", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "leo-audio-standalone-"));
  const standaloneDir = path.join(tmpRoot, "leo-audio-router");
  const cfgPath = path.join(tmpRoot, "standalone-config.json");
  const modelRoot = path.join(tmpRoot, "AI-MODEL");

  try {
    fs.cpSync(SKILL_DIR, standaloneDir, { recursive: true });
    const routerScript = path.join(standaloneDir, "scripts", "router.mjs");

    const initRaw = execFileSync(
      process.execPath,
      [routerScript, "init", "--config", cfgPath, "--model-cache-dir", modelRoot, "--json"],
      { encoding: "utf8" }
    );
    const initRes = JSON.parse(initRaw);
    assert.equal(initRes.ok, true);
    assert.equal(initRes.modelRoot, modelRoot);
    assert.ok(fs.existsSync(cfgPath));

    const doctorRaw = execFileSync(
      process.execPath,
      [routerScript, "doctor", "--config", cfgPath, "--json"],
      { encoding: "utf8" }
    );
    const doctorRes = JSON.parse(doctorRaw);
    assert.equal(doctorRes.ok, true);
    assert.equal(doctorRes.modelCacheDir, modelRoot);
    assert.ok(doctorRes.engines["audio-separator"]);
    assert.ok(doctorRes.engines.demucs);
    assert.ok(doctorRes.engines.deepfilter);

    const dryRunRaw = execFileSync(
      process.execPath,
      [
        routerScript,
        "run",
        "--config",
        cfgPath,
        "--task",
        "vocal+denoise",
        "--input",
        path.join(tmpRoot, "demo.mp4"),
        "--dry-run",
        "--json",
      ],
      { encoding: "utf8" }
    );
    const dryRunRes = JSON.parse(dryRunRaw);
    assert.equal(dryRunRes.ok, true);
    assert.equal(dryRunRes.dryRun, true);
    assert.equal(dryRunRes.stepResults.length, 2);
    assert.equal(dryRunRes.stepResults[0].engine, "audio-separator");
    assert.equal(dryRunRes.stepResults[1].engine, "deepfilter");
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
