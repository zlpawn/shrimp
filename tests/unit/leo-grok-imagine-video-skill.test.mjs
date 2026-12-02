import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

import {
  DEFAULT_IMAGE_MODEL,
  DEFAULT_VIDEO_MODEL,
  VERIFIED_IMAGE_MODELS,
  VERIFIED_VIDEO_MODELS,
  normalizeImageResolution,
  normalizeVideoResolution,
  normalizeVideoDuration,
  getGrokAuthToken,
  readGrokAuthEntry,
  ensureFreshGrokAuthToken,
  resolveSkillConfigPath,
  loadSkillConfig,
  saveSkillConfig,
  registerSkillModel,
  formatVideoProjectFolderName,
  resolveVideoProjectPaths,
  resolveTargetOutputDir,
  generateSemanticFilename,
  slugifyPrompt,
  formatDateYYYYMMDDHHmmss,
  parseCliArgs,
} from "../../lib/skills/leo-grok-imagine-video/scripts/grok_imagine.mjs";
import { SkillInstaller } from "../../lib/session-sync/skill-installer.mjs";

test("Grok Imagine Skill - parseCliArgs parser test", () => {
  const rawArgs = [
    "--prompt", "Cyberpunk neon city",
    "--type", "video",
    "--images", "/img1.jpg,/img2.jpg",
    "--duration", "10",
    "--aspect-ratio", "9:16",
  ];
  const parsed = parseCliArgs(rawArgs);
  assert.equal(parsed.prompt, "Cyberpunk neon city");
  assert.equal(parsed.type, "video");
  assert.deepEqual(parsed.imagePaths, ["/img1.jpg", "/img2.jpg"]);
  assert.equal(parsed.duration, 10);
  assert.equal(parsed.aspectRatio, "9:16");
});

test("Grok Imagine Skill - semantic filename generator", () => {
  const prompt = "A cute fluffy kitten in space!";
  const slug = slugifyPrompt(prompt);
  assert.equal(slug, "a_cute_fluffy_kitten_in_space");

  const dateStr = formatDateYYYYMMDDHHmmss();
  assert.equal(/^\d{14}$/.test(dateStr), true); // YYYYMMDDHHmmss is 14 digits

  const filenameImg = generateSemanticFilename(prompt, "jpg");
  assert.equal(filenameImg.startsWith("grok_a_cute_fluffy_kitten_in_space_"), true);
  assert.equal(filenameImg.endsWith(".jpg"), true);
  assert.equal(filenameImg.includes("img"), false); // No "img" tag

  const filenameVideo = generateSemanticFilename(prompt, "mp4");
  assert.equal(filenameVideo.startsWith("grok_a_cute_fluffy_kitten_in_space_"), true);
  assert.equal(filenameVideo.endsWith(".mp4"), true);
  assert.equal(filenameVideo.includes("video"), false); // No "video" tag
});

test("Grok Imagine Skill - token reader helper", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "grok-token-test-"));
  const fakeAuthFile = path.join(tmpDir, "auth.json");

  fs.writeFileSync(
    fakeAuthFile,
    JSON.stringify({
      "https://auth.x.ai::client": {
        key: "test_jwt_secret_token_12345",
        user_id: "user_test",
      },
    }),
    "utf-8",
  );

  const token = getGrokAuthToken(fakeAuthFile);
  assert.equal(token, "test_jwt_secret_token_12345");

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("Grok Imagine Skill - SkillInstaller installation & symlink status", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "grok-skill-test-"));
  const skillName = "leo-grok-imagine-video";

  const initialStatus = SkillInstaller.getSymlinkStatus(tmpHome, skillName);
  assert.equal(initialStatus.antigravity, false);
  assert.equal(initialStatus.claude, false);
  assert.equal(initialStatus.codex, false);

  const centralDir = path.join(tmpHome, ".agents", "skills", skillName);
  const baseFile = SkillInstaller.installBaseSkill(centralDir, skillName);
  assert.equal(fs.existsSync(baseFile), true);

  const results = SkillInstaller.updateSymlinks(
    { antigravity: true, claude: true, codex: false },
    tmpHome,
    baseFile,
    skillName,
  );

  assert.equal(results.antigravity, true);
  assert.equal(results.claude, true);
  assert.equal(results.codex, false);

  const newStatus = SkillInstaller.getSymlinkStatus(tmpHome, skillName);
  assert.equal(newStatus.antigravity, true);
  assert.equal(newStatus.claude, true);
  assert.equal(newStatus.codex, true);

  fs.rmSync(tmpHome, { recursive: true, force: true });
});

test("Grok Imagine Skill - prefers https://auth.x.ai over cursor::session and auto-refreshes", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "grok-oidc-test-"));
  const authPath = path.join(tmpDir, "auth.json");

  fs.writeFileSync(
    authPath,
    JSON.stringify({
      "cursor::session": {
        key: "cursor-session-jwt",
        expires_at: new Date(Date.now() + 86400 * 1000).toISOString(),
      },
      "https://auth.x.ai::b1a00492": {
        key: "expired-xai-jwt",
        refresh_token: "old-xai-refresh",
        oidc_client_id: "b1a00492",
        expires_at: new Date(Date.now() - 120 * 1000).toISOString(),
      },
    }),
    "utf8",
  );

  const entry = readGrokAuthEntry(authPath);
  assert.equal(entry.scope, "https://auth.x.ai::b1a00492");
  assert.equal(getGrokAuthToken(authPath), "expired-xai-jwt");

  let capturedUrl = "";
  let capturedBody = "";
  const freshToken = await ensureFreshGrokAuthToken(authPath, {
    fetchImpl: async (url, init) => {
      capturedUrl = url;
      capturedBody = init.body;
      return {
        ok: true,
        json: async () => ({
          access_token: "new-xai-jwt",
          refresh_token: "new-xai-refresh",
          expires_in: 3600,
        }),
      };
    },
  });

  assert.equal(capturedUrl, "https://auth.x.ai/oauth2/token");
  assert.match(capturedBody, /refresh_token=old-xai-refresh/);
  assert.equal(freshToken, "new-xai-jwt");

  const updated = JSON.parse(fs.readFileSync(authPath, "utf8"));
  assert.equal(updated["cursor::session"].key, "cursor-session-jwt");
  assert.equal(updated["https://auth.x.ai::b1a00492"].key, "new-xai-jwt");
  assert.equal(updated["https://auth.x.ai::b1a00492"].refresh_token, "new-xai-refresh");

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("Grok Imagine Skill - config.json persistence and model defaults", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "grok-cfg-test-"));
  const cfgPath = path.join(tmpDir, "config.json");
  const env = { LEO_GROK_CONFIG_PATH: cfgPath };

  assert.equal(resolveSkillConfigPath({ HOME: tmpDir }), path.join(tmpDir, ".shrimp", "skills", "leo-grok-imagine-video", "config.json"));

  const defaults = loadSkillConfig(env);
  assert.equal(defaults.default_model, DEFAULT_IMAGE_MODEL);
  assert.equal(defaults.video_model, DEFAULT_VIDEO_MODEL);

  saveSkillConfig({
    default_model: "grok-imagine-image-pro",
    video_model: "grok-imagine-video-2.0",
    output_dir: "~/custom/out",
  }, env);

  const loaded = loadSkillConfig(env);
  assert.equal(loaded.default_model, "grok-imagine-image-pro");
  assert.equal(loaded.video_model, "grok-imagine-video-2.0");
  assert.equal(loaded.output_dir, "~/custom/out");
  assert.equal(loaded.models.includes("grok-imagine-image-pro"), true);

  assert.equal(registerSkillModel("grok-imagine-image-fast", "image", env), true);
  assert.equal(registerSkillModel("grok-imagine-image-fast", "image", env), false);
  assert.equal(loadSkillConfig(env).models.includes("grok-imagine-image-fast"), true);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("Grok Imagine Skill - outputDir follows leo-codex-imagine priority", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "grok-outdir-test-"));
  const routerCfgPath = path.join(tmpHome, ".shrimp", "skills", "leo-imagine-router", "config.json");
  fs.mkdirSync(path.dirname(routerCfgPath), { recursive: true });
  fs.writeFileSync(routerCfgPath, JSON.stringify({ output_dir: "~/素材/imagine" }), "utf8");

  // 1. Explicit --output-dir wins
  assert.equal(
    resolveTargetOutputDir({
      outputDir: "~/explicit/dir",
      type: "image",
      skillConfig: { output_dir: "~/skill/dir" },
      home: tmpHome,
      routerConfigPath: routerCfgPath,
    }),
    path.join(tmpHome, "explicit", "dir"),
  );

  // 2. Skill config.json output_dir wins over router config
  assert.equal(
    resolveTargetOutputDir({
      type: "image",
      skillConfig: { output_dir: "~/skill/dir" },
      home: tmpHome,
      routerConfigPath: routerCfgPath,
    }),
    path.join(tmpHome, "skill", "dir"),
  );

  // 3. leo-imagine-router config.json used for images when skill output_dir is empty
  assert.equal(
    resolveTargetOutputDir({
      type: "image",
      skillConfig: { output_dir: "" },
      home: tmpHome,
      routerConfigPath: routerCfgPath,
    }),
    path.join(tmpHome, "素材", "imagine"),
  );

  // 4. Fallback ./images and ./videos when neither configured
  assert.equal(
    resolveTargetOutputDir({
      type: "image",
      skillConfig: { output_dir: "" },
      home: tmpHome,
      cwd: tmpHome,
      routerConfigPath: path.join(tmpHome, "nonexistent.json"),
    }),
    path.join(tmpHome, "images"),
  );
  assert.equal(
    resolveTargetOutputDir({
      type: "video",
      skillConfig: { output_dir: "" },
      home: tmpHome,
      cwd: tmpHome,
      routerConfigPath: routerCfgPath,
      videoRouterConfigPath: path.join(tmpHome, "nonexistent-video.json"),
    }),
    path.join(tmpHome, "videos"),
  );

  fs.rmSync(tmpHome, { recursive: true, force: true });
});

test("Grok Imagine Skill - video outputDir follows leo-video-router project layout", () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "grok-vidlayout-test-"));
  const vrCfgPath = path.join(tmpHome, ".shrimp", "skills", "leo-video-router", "config.json");
  fs.mkdirSync(path.dirname(vrCfgPath), { recursive: true });
  fs.writeFileSync(vrCfgPath, JSON.stringify({ workspace_dir: "~/douyin-ws" }), "utf8");

  const fixedDate = new Date("2026-12-02T17:00:00");
  assert.equal(formatVideoProjectFolderName("赛博朋克 城市夜景!", fixedDate), "2026-12-02-赛博朋克-城市夜景!");

  const fromRouter = resolveVideoProjectPaths({
    topic: "赛博朋克城市",
    prompt: "cyberpunk city",
    skillConfig: { output_dir: "", video_output_dir: "" },
    home: tmpHome,
    videoRouterConfigPath: vrCfgPath,
    projectDate: fixedDate,
  });
  assert.equal(fromRouter.projectDir, path.join(tmpHome, "douyin-ws", "2026-12-02-赛博朋克城市"));
  assert.equal(fromRouter.assetsDir, path.join(tmpHome, "douyin-ws", "2026-12-02-赛博朋克城市", "素材"));
  assert.equal(fromRouter.rawDir, path.join(tmpHome, "douyin-ws", "2026-12-02-赛博朋克城市", "成片", "原始版"));

  const explicit = resolveVideoProjectPaths({
    outputDir: "~/direct/videos",
    topic: "赛博朋克城市",
    home: tmpHome,
    videoRouterConfigPath: vrCfgPath,
    projectDate: fixedDate,
  });
  assert.equal(explicit.rawDir, path.join(tmpHome, "direct", "videos"));
  assert.equal(explicit.assetsDir, null);

  assert.equal(VERIFIED_IMAGE_MODELS.includes(DEFAULT_IMAGE_MODEL), true);
  assert.equal(VERIFIED_VIDEO_MODELS.includes(DEFAULT_VIDEO_MODEL), true);

  fs.rmSync(tmpHome, { recursive: true, force: true });
});

test("Grok Imagine Skill - parseCliArgs supports config subcommand and model flags", () => {
  const cfgArgs = parseCliArgs([
    "config", "set",
    "--default-model", "grok-imagine-image-pro",
    "--video-model", "grok-imagine-video-1.5",
    "--output-dir", "",
    "--video-output-dir", "~/douyin",
  ]);
  assert.equal(cfgArgs.command, "config");
  assert.equal(cfgArgs.configAction, "set");
  assert.equal(cfgArgs.defaultModel, "grok-imagine-image-pro");
  assert.equal(cfgArgs.videoModel, "grok-imagine-video-1.5");
  assert.equal(cfgArgs.outputDir, "");
  assert.equal(cfgArgs.videoOutputDir, "~/douyin");

  const genArgs = parseCliArgs([
    "--type", "video",
    "--topic", "海浪夕阳",
    "--prompt", "sunset",
    "--model", "custom-grok-vid",
    "--resolution", "1080P",
    "--quality", "high",
    "--duration", "12",
  ]);
  assert.equal(genArgs.command, "generate");
  assert.equal(genArgs.topic, "海浪夕阳");
  assert.equal(genArgs.model, "custom-grok-vid");
  assert.equal(genArgs.resolution, "1080P");
  assert.equal(genArgs.quality, "high");
  assert.equal(genArgs.duration, 12);

  assert.equal(normalizeImageResolution("2K"), "2k");
  assert.throws(() => normalizeImageResolution("4k"), /不支持的图片分辨率/);
  assert.equal(normalizeVideoResolution("1080P"), "1080p");
  assert.throws(() => normalizeVideoResolution("4k"), /不支持的视频分辨率/);
  assert.equal(normalizeVideoDuration(10), 10);
  assert.throws(() => normalizeVideoDuration(20), /不支持的视频时长/);
});
