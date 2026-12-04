#!/usr/bin/env node

/**
 * Google Flow (flow.google.com) AI 视频生成与自动归档 CLI
 * 支持一键文生视频、多比例/清晰度控制、B站存证规范目录归档。
 */

import fs from "node:fs";
import path from "node:path";
import { loadConfig, saveConfig, resolveOutputDir, getConfigPath } from "./lib/config.mjs";
import { FlowDriver, runLantern, sleep } from "./lib/flow-driver.mjs";
import { CharacterDriver } from "./lib/character-driver.mjs";
import { SceneDriver } from "./lib/scene-driver.mjs";
import { archiveVideoAsset, sanitizeTitle, formatDateTime } from "./lib/archiver.mjs";

function printHelp() {
  console.log(`
Google Flow AI 视频生成与归档 Skill (leo-flow-video)

用法:
  leo-flow-video --prompt "<描述>" [选项]
  leo-flow-video config [get | set]

主要选项:
  -p, --prompt <text>         视频生成提示词 (必填)
  -f, --prompt-file <file>    从外部文件读取提示词 (与 --prompt 二选一)
  -r, --ratio <16:9|9:16>     画面比例 (默认: 16:9，支持 16:9 / 9:16)
  --res, --resolution <720p>  视频清晰度 (默认: 720p，支持 720p / 360p)
  -m, --mode <video|image>    生成模式 (默认: video；image 产出定妆图，0 点数)
  -n, --count <1|2|3|4>       单次生成批次 (默认: 1，强制纠偏省点数)
  --with-characters <a,b>     在视频/图片生成前挂载已有角色资产（逗号分隔，首片段也可锁定人脸）
  -u, --project, --url <url>  指定 Flow 项目 URL 或 ID (缺省自动复用当前打开的项目)
  -o, --out <dir>             输出根目录 (默认: ~/素材/google-flow，会自动记住配置)
  -t, --timeout <sec>         最大生成等待时间 (秒，默认: 360)
  --character-generate        一步原生生成角色人像并命名落库（走 /character 页，0 点数）
  --character <name>          创建角色：把已生成的定妆图导入角色库并命名（0 点数）
  --personality <text>        配合 --character / --character-generate：角色的行为举止/人设描述（可选）
  --media <keyword>           配合 --character：指定素材标题关键词（缺省用 --prompt 前 20 字）
  --characters <a,b>          批量创建多个角色，可写 "名称:素材关键词"（0 点数）
  --character-list            列出项目内所有角色
  --character-rename <old>    重命名角色，需配合 --to <new>
  --to <new>                  配合 --character-rename：新名称
  --character-delete <name>   删除指定角色（移至回收站）
  --all                       配合 --character-delete：删除所有同名残留
  --scene-create              新建场景时间线（0 点数）
  --scene-clips <a,b>         追加片段：素材标题关键词，逗号分隔
  --scene-generate            在场景内就地生成片段（需配合 --prompt；默认走「延续镜头」）
  --scene-characters <a,b>    配合 --scene-generate：为片段挂载角色库资产（逗号分隔）
  --clip-index <n>            配合 --scene-generate：指定编辑/重绘第 n 个片段（0 起）
  --no-extend                 配合 --scene-generate：直接在当前末尾片段上操作，不新建槽位
  --scene-export              导出场景（下载到浏览器默认目录）
  --scene-list                列出项目内所有场景
  --scene-id <uuid>           在已有场景上操作（不新建）
  --dry-run                   预览模式：配置参数并填入提示词，核对后截停，不扣点数
  -h, --help                  显示帮助信息

配置命令:
  leo-flow-video config get
  leo-flow-video config set --output-dir "<dir>" --default-ratio "16:9" --default-resolution "720p"

示例:
  leo-flow-video --prompt "两只机械赛博猫在霓虹街道上跑酷，4k电影质感" --ratio 16:9
  leo-flow-video --prompt "林夏站在咖啡馆窗边微笑" --ratio 9:16 --with-characters "林夏" --dry-run
  leo-flow-video --prompt "雨滴落在荷叶上的微距特写" --ratio 9:16 --out ~/素材/google-flow
  leo-flow-video --prompt "太空飞船穿过星云" --dry-run
  leo-flow-video --character-generate --character "银渐层公猫" --prompt "四岁银渐层公猫定妆照，干净背景"
  leo-flow-video --character "银渐层公猫" --personality "四岁银渐层公猫，沉稳老练的拳手"
  leo-flow-video --characters "银渐层公猫,奶牛猫"
  leo-flow-video --character-list
  leo-flow-video --character-rename "旧名" --to "新名"
  leo-flow-video --character-delete "未命名的角色" --all
  leo-flow-video --scene-list
  leo-flow-video --scene-create --scene-clips "Cat standing,Cat wearing" --scene-export
  leo-flow-video --scene-id "<uuid>" --scene-generate --scene-characters "银渐层公猫,奶牛猫" --prompt "两只猫在擂台对峙" --dry-run
`);
}

function parseArgs(args) {
  const flags = {
    prompt: null,
    promptFile: null,
    ratio: null,
    resolution: null,
    mode: null,
    count: null,
    withCharacters: null,
    project: null,
    out: null,
    timeout: null,
    character: null,
    characterGenerate: false,
    personality: null,
    media: null,
    characters: null,
    characterList: false,
    characterRename: null,
    characterDelete: null,
    to: null,
    all: false,
    sceneCreate: false,
    sceneClips: null,
    sceneGenerate: false,
    sceneCharacters: null,
    clipIndex: null,
    noExtend: false,
    sceneExport: false,
    sceneList: false,
    sceneId: null,
    dryRun: false,
    help: false,
    subcommand: null,
    action: null,
    subArgs: {}
  };

  if (args[0] === "config") {
    flags.subcommand = "config";
    flags.action = args[1] || "get";
    for (let i = 2; i < args.length; i++) {
      if (args[i] === "--output-dir" && args[i + 1]) flags.subArgs.output_dir = args[++i];
      if (args[i] === "--default-ratio" && args[i + 1]) flags.subArgs.default_ratio = args[++i];
      if (args[i] === "--default-resolution" && args[i + 1]) flags.subArgs.default_resolution = args[++i];
      if (args[i] === "--default-count" && args[i + 1]) flags.subArgs.default_count = parseInt(args[++i], 10);
      if (args[i] === "--timeout" && args[i + 1]) flags.subArgs.timeout_sec = parseInt(args[++i], 10);
    }
    return flags;
  }

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "-h" || arg === "--help") flags.help = true;
    else if ((arg === "-p" || arg === "--prompt") && args[i + 1]) flags.prompt = args[++i];
    else if (arg.startsWith("--prompt=")) flags.prompt = arg.slice(9);
    else if ((arg === "-f" || arg === "--prompt-file") && args[i + 1]) flags.promptFile = args[++i];
    else if ((arg === "-r" || arg === "--ratio" || arg === "--aspect") && args[i + 1]) flags.ratio = args[++i];
    else if ((arg === "--res" || arg === "--resolution") && args[i + 1]) flags.resolution = args[++i];
    else if ((arg === "-m" || arg === "--mode") && args[i + 1]) flags.mode = args[++i];
    else if ((arg === "-n" || arg === "--count") && args[i + 1]) flags.count = parseInt(args[++i], 10);
    else if ((arg === "--with-characters" || arg === "--ref-characters") && args[i + 1]) flags.withCharacters = args[++i];
    else if ((arg === "-u" || arg === "--project" || arg === "--url") && args[i + 1]) flags.project = args[++i];
    else if ((arg === "-o" || arg === "--out" || arg === "--out-dir") && args[i + 1]) flags.out = args[++i];
    else if ((arg === "-t" || arg === "--timeout") && args[i + 1]) flags.timeout = parseInt(args[++i], 10);
    else if (arg === "--character-generate") flags.characterGenerate = true;
    else if (arg === "--character" && args[i + 1]) flags.character = args[++i];
    else if (arg === "--personality" && args[i + 1]) flags.personality = args[++i];
    else if (arg === "--media" && args[i + 1]) flags.media = args[++i];
    else if (arg === "--characters" && args[i + 1]) flags.characters = args[++i];
    else if (arg === "--character-list") flags.characterList = true;
    else if (arg === "--character-rename" && args[i + 1]) flags.characterRename = args[++i];
    else if (arg === "--character-delete" && args[i + 1]) flags.characterDelete = args[++i];
    else if (arg === "--to" && args[i + 1]) flags.to = args[++i];
    else if (arg === "--all") flags.all = true;
    else if (arg === "--scene-create") flags.sceneCreate = true;
    else if (arg === "--scene-clips" && args[i + 1]) flags.sceneClips = args[++i];
    else if (arg === "--scene-generate") flags.sceneGenerate = true;
    else if (arg === "--scene-characters" && args[i + 1]) flags.sceneCharacters = args[++i];
    else if (arg === "--clip-index" && args[i + 1]) flags.clipIndex = parseInt(args[++i], 10);
    else if (arg === "--no-extend") flags.noExtend = true;
    else if (arg === "--scene-export") flags.sceneExport = true;
    else if (arg === "--scene-list") flags.sceneList = true;
    else if (arg === "--scene-id" && args[i + 1]) flags.sceneId = args[++i];
    else if (arg === "--dry-run") flags.dryRun = true;
  }

  return flags;
}

async function handleConfig(action, subArgs) {
  if (action === "get") {
    const cfg = loadConfig();
    console.log("当前 leo-flow-video 配置:");
    console.log(JSON.stringify(cfg, null, 2));
    console.log(`配置文件路径: ${getConfigPath()}`);
    return;
  }
  if (action === "set") {
    if (Object.keys(subArgs).length === 0) {
      console.warn("⚠️ 未提供要设置的配置项。示例: leo-flow-video config set --output-dir \"~/素材/google-flow\"");
      return;
    }
    const updated = saveConfig(subArgs);
    console.log("✅ 配置已更新:");
    console.log(JSON.stringify(updated, null, 2));
    return;
  }
  console.error(`未知子命令: config ${action}，支持: config get 或 config set`);
}

/**
 * 场景模块：新建场景 / 追加片段 / 挂载角色就地生成 / 导出 / 列举。
 */
async function runScene(flags) {
  const flow = new FlowDriver();
  await flow.ensureBridge();
  const projectUrl = await flow.attachProject(flags.project || undefined);
  const scene = new SceneDriver({ projectUrl });

  console.log("=================================================");
  console.log("  Google Flow 场景时间线 (leo-flow-video)         ");
  console.log("=================================================");

  try {
    if (flags.sceneList) {
      const scenes = await scene.listScenes();
      console.log(`📋 项目场景（共 ${scenes.length} 个）:`);
      for (const s of scenes) {
        console.log(`  - ${s.title}${s.clipCount != null ? `（${s.clipCount} 片段）` : ""}`);
      }
      console.log(JSON.stringify({
        ok: true,
        mode: "scene-list",
        total: scenes.length,
        scenes,
        projectUrl
      }, null, 2));
      return;
    }

    // 新建场景（或在指定场景上操作）
    let sceneInfo;
    if (flags.sceneId) {
      console.log(`📂 正在打开已有场景: ${flags.sceneId}...`);
      sceneInfo = await scene.openScene(flags.sceneId);
      console.log(`✅ 已进入场景: ${sceneInfo.href}`);
    } else {
      console.log("🎬 正在新建场景...");
      sceneInfo = await scene.createScene();
      console.log(`✅ 场景已创建: ${sceneInfo.href}`);
    }

    const results = [];

    // 追加片段（0 点数，复用素材库视频）
    if (flags.sceneClips) {
      const keywords = flags.sceneClips.split(",").map((s) => s.trim()).filter(Boolean);
      console.log(`✂️  待追加片段 (${keywords.length}): ${keywords.join(" | ")}`);

      for (const kw of keywords) {
        try {
          const r = await scene.addClipByKeyword(kw);
          console.log(`   ✅ 已追加「${r.title}」→ ${r.after.clips} 片段 / ${r.after.duration}`);
          results.push({ keyword: kw, ok: true, title: r.title, clips: r.after.clips, duration: r.after.duration });
        } catch (err) {
          console.error(`   ❌ 追加「${kw}」失败: ${err.message}`);
          results.push({ keyword: kw, ok: false, error: err.message });
        }
      }
    }

    // 场景内挂载角色并就地生成片段
    let generated = null;
    if (flags.sceneGenerate) {
      let scenePrompt = flags.prompt ? flags.prompt.trim() : "";
      if (!scenePrompt && flags.promptFile) {
        if (!fs.existsSync(flags.promptFile)) {
          throw new Error(`指定的提示词文件不存在: ${flags.promptFile}`);
        }
        scenePrompt = fs.readFileSync(path.resolve(flags.promptFile), "utf8").trim();
      }
      if (!scenePrompt) {
        throw new Error("--scene-generate 需要配合 --prompt 或 --prompt-file 使用");
      }

      const rawChars = flags.sceneCharacters || flags.characters || flags.character || "";
      const characters = String(rawChars).split(",").map((s) => s.trim()).filter(Boolean);
      if (characters.length) {
        console.log(`🦁 挂载角色资产: ${characters.join("、")}`);
      }
      console.log(`🎬 准备生成场景片段${flags.dryRun ? "（dry-run 预览）" : ""}...`);

      generated = await scene.generateClip({
        prompt: scenePrompt,
        characters,
        extend: !flags.noExtend,
        clipIndex: flags.clipIndex,
        ratio: flags.ratio,
        resolution: flags.resolution,
        dryRun: flags.dryRun,
        timeoutSec: flags.timeout || 360
      });

      if (flags.dryRun) {
        console.log("🔍 --dry-run：场景片段已就绪（角色已挂载、提示词已注入、生成按钮已激活），未扣点数且未保存。");
        console.log(JSON.stringify({
          ok: true,
          mode: "scene-generate-dry-run",
          sceneId: sceneInfo.sceneId,
          sceneUrl: sceneInfo.href,
          pointsCost: generated.pointsCost,
          generated,
          projectUrl
        }, null, 2));
        return;
      }

      console.log(`✅ 场景片段生成完成（消耗 ${generated.pointsCost} 点数）`);
    }

    const finalState = await scene.getStableSceneState();
    console.log(`📊 场景状态: ${finalState.clips} 片段 / 总时长 ${finalState.duration}`);

    // 导出
    let exported = null;
    if (flags.sceneExport) {
      console.log("⬇️  正在导出场景...");
      exported = await scene.exportScene({ timeoutSec: flags.timeout || 180 });
      console.log(exported.ok ? "✅ 场景已导出（文件落在浏览器默认下载目录）" : `⚠️ 导出未确认完成: ${exported.reason || ""}`);
    }

    // 保存场景（点击「完成场景编辑」，确保 Flow 服务端持久化）
    console.log("💾 正在保存并完成场景编辑...");
    const saved = await scene.saveScene();
    if (saved?.ok) {
      console.log("✅ 场景已成功持久化保存");
    } else {
      console.warn(`⚠️ 未能确认场景保存: ${saved?.reason || ""}`);
    }

    console.log(JSON.stringify({
      ok: true,
      mode: "scene",
      sceneId: sceneInfo.sceneId,
      sceneUrl: sceneInfo.href,
      clips: finalState.clips,
      duration: finalState.duration,
      pointsCost: generated ? generated.pointsCost : 0,
      addedClips: results,
      generated,
      exported,
      projectUrl
    }, null, 2));
  } finally {
    flow.endTask();
  }
}

/**
 * 角色库管理：列举 / 重命名 / 删除。
 * 全部为 0 点数操作，只读写项目里的角色资产。
 */
async function runCharacterAdmin(flags) {
  const flow = new FlowDriver();
  await flow.ensureBridge();
  const projectUrl = await flow.attachProject(flags.project || undefined);
  const driver = new CharacterDriver({ projectUrl });

  try {
    if (flags.characterList) {
      const result = await driver.listWithMeta();
      console.log(`📋 项目角色（共 ${result.total} 个）:`);
      for (const c of result.characters) {
        console.log(`  - ${c.name}${c.count > 1 ? ` ×${c.count}` : ""}`);
      }
      console.log(JSON.stringify({
        ok: true,
        mode: "character-list",
        total: result.total,
        characters: result.characters,
        projectUrl
      }, null, 2));
      return;
    }

    if (flags.characterRename) {
      if (!flags.to) {
        console.error("❌ --character-rename 需要配合 --to \"新名称\" 使用");
        process.exit(1);
      }
      console.log(`✏️  重命名角色: ${flags.characterRename} → ${flags.to}`);
      const r = await driver.renameCharacter({ from: flags.characterRename, to: flags.to });
      if (!r.renamed) {
        console.warn(`⚠️ 未在列表中确认到新名称。当前角色: ${JSON.stringify(r.names)}`);
      } else {
        console.log("✅ 重命名已生效");
      }
      console.log(JSON.stringify({
        ok: true,
        mode: "character-rename",
        from: flags.characterRename,
        to: flags.to,
        renamed: r.renamed,
        characterId: r.characterId,
        characters: r.names,
        projectUrl
      }, null, 2));
      return;
    }

    if (flags.characterDelete) {
      console.log(`🗑️  删除角色: ${flags.characterDelete}${flags.all ? "（删除全部同名）" : ""}`);
      const r = await driver.deleteCharacter(flags.characterDelete, { all: flags.all });
      if (r.stillExists) {
        console.warn(`⚠️ 角色「${flags.characterDelete}」仍存在于列表中`);
      } else {
        console.log(`✅ 已删除 ${r.deleted.length} 个`);
      }
      console.log(JSON.stringify({
        ok: true,
        mode: "character-delete",
        name: flags.characterDelete,
        deletedCount: r.deleted.length,
        deletedIds: r.deleted,
        stillExists: r.stillExists,
        characters: r.remaining,
        projectUrl
      }, null, 2));
      return;
    }
  } finally {
    flow.endTask();
  }
}

/**
 * 多角色批量导入：一次建多个角色（含可选体型比例关系）。
 *
 * 用法：
 *   --characters "银渐层公猫,奶牛猫" --personality "…" --media "Cat standing"
 *
 * 每项支持 `名称` 或 `名称:关键词`，后者为该角色单独指定素材关键词。
 */
async function runCharacterBatch(flags) {
  const specs = String(flags.characters || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const idx = s.indexOf(":");
      return idx > 0
        ? { name: s.slice(0, idx).trim(), media: s.slice(idx + 1).trim() }
        : { name: s, media: null };
    });

  if (!specs.length) {
    console.error("❌ --characters 需要至少一个角色名，如 --characters \"银渐层公猫,奶牛猫\"");
    process.exit(1);
  }

  console.log("=================================================");
  console.log("  Google Flow 多角色批量导入 (leo-flow-video)     ");
  console.log("=================================================");
  console.log(`🦁 待创建角色 (${specs.length}): ${specs.map((s) => s.name).join("、")}`);

  const flow = new FlowDriver();
  await flow.ensureBridge();
  const projectUrl = await flow.attachProject(flags.project || undefined);
  const driver = new CharacterDriver({ projectUrl });
  const results = [];

  try {
    for (const spec of specs) {
      console.log(`\n--- 创建角色: ${spec.name} ---`);
      try {
        await driver.openCharacterPage();
        const itemCount = await driver.openMediaPicker();
        const keyword = spec.media || flags.media || spec.name;
        console.log(`   媒体选择器已打开（${itemCount} 个素材），匹配关键词: ${keyword}`);
        const pickedTitle = await driver.pickMediaByKeyword(keyword);
        console.log(`   已添加素材: ${pickedTitle}`);

        await driver.fillCharacterProfile({
          name: spec.name,
          personality: flags.personality || ""
        });

        if (flags.dryRun) {
          console.log(`   🔍 dry-run：资料已就绪，未落库`);
          results.push({ name: spec.name, ok: true, dryRun: true, pickedMedia: pickedTitle });
          continue;
        }

        const saved = await driver.saveCharacter({ name: spec.name });
        console.log(`   ✅ 已落库`);

        // 创建页的「完成」不提交名称字段，必须在编辑页补改名
        let namedCorrectly = false;
        if (saved.characterId) {
          namedCorrectly = await driver.renameCharacterById({
            characterId: saved.characterId,
            to: spec.name
          });
          console.log(`   ${namedCorrectly ? "✅ 名称已生效" : "⚠️ 名称补正未成功"}`);
        }

        results.push({
          name: spec.name,
          ok: true,
          dryRun: false,
          pickedMedia: pickedTitle,
          characterId: saved.characterId || null,
          namedCorrectly
        });
      } catch (err) {
        console.error(`   ❌ 失败: ${err.message}`);
        results.push({ name: spec.name, ok: false, error: err.message });
      }
    }

    const okCount = results.filter((r) => r.ok).length;
    console.log(`\n✨ 批量导入完成: ${okCount}/${results.length} 成功`);
    console.log(JSON.stringify({
      ok: okCount === results.length,
      mode: flags.dryRun ? "characters-dry-run" : "characters",
      total: results.length,
      succeeded: okCount,
      pointsCost: 0,
      results,
      projectUrl,
      characterUrl: `${projectUrl}/character`
    }, null, 2));
  } finally {
    flow.endTask();
  }
}

/**
 * 原生角色创建与人像生成（一步直达，0 点数）：
 * 在 `/project/<id>/character` 提交外貌描述，由前端自动 `create_entity` + `ogiZ0b` 出图并命名落库。
 */
async function runCharacterGenerate(flags) {
  let charPrompt = flags.prompt ? flags.prompt.trim() : "";
  if (!charPrompt && flags.promptFile) {
    if (!fs.existsSync(flags.promptFile)) {
      throw new Error(`指定的提示词文件不存在: ${flags.promptFile}`);
    }
    charPrompt = fs.readFileSync(path.resolve(flags.promptFile), "utf8").trim();
  }
  if (!charPrompt) {
    throw new Error("--character-generate 需要配合 --prompt 或 --prompt-file 使用");
  }

  console.log("=================================================");
  console.log("  Google Flow 原生角色生成 (leo-flow-video)       ");
  console.log("=================================================");
  if (flags.character) console.log(`🦁 角色名称: ${flags.character}`);
  if (flags.personality) console.log(`🧠 角色人设: ${flags.personality.slice(0, 60)}${flags.personality.length > 60 ? "…" : ""}`);
  console.log(`✍️  角色描述: ${charPrompt.slice(0, 80)}${charPrompt.length > 80 ? "…" : ""}`);

  const flow = new FlowDriver();
  await flow.ensureBridge();
  const resolvedProjectUrl = await flow.attachProject(flags.project || undefined);

  try {
    const driver = new CharacterDriver({ projectUrl: resolvedProjectUrl });
    const res = await driver.createAndGenerateCharacter({
      name: flags.character || "",
      prompt: charPrompt,
      personality: flags.personality || "",
      timeoutSec: flags.timeout || 180,
      dryRun: flags.dryRun
    });

    if (flags.dryRun) {
      console.log("🔍 --dry-run：角色页与提示词已就绪，未触发生成。");
      console.log(JSON.stringify({ ok: true, mode: "character-generate-dry-run", ...res, pointsCost: 0 }, null, 2));
      return;
    }

    console.log("\n✨ 原生角色人像生成完成:");
    console.log(JSON.stringify({
      mode: "character-generate",
      pointsCost: 0,
      projectUrl: resolvedProjectUrl,
      ...res
    }, null, 2));
  } finally {
    flow.endTask();
  }
}

/**
 * 角色导入：把项目素材库里已生成的定妆图挂到角色上并命名落库。
 *
 * 注：Flow 真正的创建页是 `/character`，而 `/character/new` 会被当成非法 ID 导致
 * `ogiZ0b` 返回 `[5]`。本路径走「`--mode image` 出定妆图 → `/character` 从项目中添加」，
 * 适合需要先挑图再建角色的场景；若需一步直出人像，可用 `--character-generate`。
 */
async function runCharacterImport(flags) {
  const cfg = loadConfig();
  const projectUrl = flags.project
    ? (flags.project.startsWith("http")
        ? flags.project
        : `https://flow.google.com/project/${flags.project}`)
    : null;

  console.log("=================================================");
  console.log("  Google Flow 角色库导入 (leo-flow-video)         ");
  console.log("=================================================");
  console.log(`🦁 角色名称: ${flags.character}`);
  if (flags.personality) console.log(`🧠 角色人设: ${flags.personality.slice(0, 60)}${flags.personality.length > 60 ? "…" : ""}`);

  // 素材关键词：显式 --media 优先，否则用提示词前 20 字，最后退回角色名
  const mediaKeyword = flags.media || (flags.prompt ? sanitizeTitle(flags.prompt).slice(0, 20) : flags.character);
  console.log(`🖼️  匹配素材: ${mediaKeyword}`);

  const flow = new FlowDriver();
  await flow.ensureBridge();
  const resolvedProjectUrl = await flow.attachProject(flags.project || undefined);

  let characterId = null;
  try {
    const driver = new CharacterDriver({ projectUrl: resolvedProjectUrl });
    await driver.openCharacterPage();
    console.log("✅ 已打开角色创建页");

    const itemCount = await driver.openMediaPicker();
    console.log(`✅ 媒体选择器已打开（共 ${itemCount} 个图片素材）`);

    const pickedTitle = await driver.pickMediaByKeyword(mediaKeyword);
    console.log(`✅ 已添加素材: ${pickedTitle}`);

    await driver.fillCharacterProfile({
      name: flags.character,
      personality: flags.personality || ""
    });
    console.log("✅ 角色名称与人设已填写");

    if (flags.dryRun) {
      console.log("🔍 --dry-run：素材与资料已就绪，未点「完成」落库。");
      console.log(JSON.stringify({
        ok: true,
        mode: "character-dry-run",
        name: flags.character,
        personality: flags.personality || null,
        pickedMedia: pickedTitle,
        projectUrl: resolvedProjectUrl
      }, null, 2));
      return;
    }

    const saved = await driver.saveCharacter({ name: flags.character });
    console.log("✅ 角色已落库");

    // 创建页的「完成」不提交名称字段，必须在编辑页补一次改名
    let namedCorrectly = false;
    if (saved.characterId) {
      namedCorrectly = await driver.renameCharacterById({
        characterId: saved.characterId,
        to: flags.character
      });
      if (namedCorrectly) {
        console.log("✅ 角色名称已生效");
      } else {
        console.warn("⚠️ 角色已创建，但名称补正未成功，当前仍为「未命名的角色」");
      }
    }

    const listed = await driver.verifyInCharacterList({ name: flags.character });
    if (!listed.found) {
      console.warn("⚠️ 回到项目根后未在侧栏确认到该角色，建议手动核对。");
    } else {
      console.log("✅ 已在项目侧栏确认角色存在");
    }

    characterId = flags.character;
    console.log("\n✨ 角色导入完成:");
    console.log(JSON.stringify({
      ok: true,
      mode: "character",
      characterName: characterId,
      personality: flags.personality || null,
      pickedMedia: pickedTitle,
      listedInProject: listed.found,
      pointsCost: 0,
      projectUrl: resolvedProjectUrl,
      characterUrl: `${resolvedProjectUrl}/character`
    }, null, 2));
  } finally {
    flow.endTask();
  }
}

async function main() {
  const flags = parseArgs(process.argv.slice(2));
  if (flags.help) {
    printHelp();
    return;
  }

  if (flags.subcommand === "config") {
    await handleConfig(flags.action, flags.subArgs);
    return;
  }

  // 场景模块：新建 / 追加片段 / 挂载角色就地生成 / 导出 / 列举
  if (flags.sceneCreate || flags.sceneClips || flags.sceneGenerate || flags.sceneExport || flags.sceneList) {
    await runScene(flags);
    return;
  }

  // 角色库管理：列举 / 重命名 / 删除（0 点数）
  if (flags.characterList || flags.characterRename || flags.characterDelete) {
    await runCharacterAdmin(flags);
    return;
  }

  // 多角色批量导入（0 点数）
  if (flags.characters) {
    await runCharacterBatch(flags);
    return;
  }

  // --character-generate：在 /character 原生一步创建角色并生成人像（0 点数）
  if (flags.characterGenerate) {
    await runCharacterGenerate(flags);
    return;
  }

  // --character：把已生成的定妆图导入 Flow 角色库（不重新出图，0 点数）
  if (flags.character) {
    await runCharacterImport(flags);
    return;
  }

  // 1. 提取提示词
  let prompt = flags.prompt ? flags.prompt.trim() : "";
  if (!prompt && flags.promptFile) {
    if (fs.existsSync(flags.promptFile)) {
      prompt = fs.readFileSync(path.resolve(flags.promptFile), "utf8").trim();
    } else {
      console.error(`❌ 指定的提示词文件不存在: ${flags.promptFile}`);
      process.exit(1);
    }
  }

  if (!prompt) {
    console.error("❌ 必须提供提示词，通过 --prompt \"...\" 或 --prompt-file \"...\" 传入。使用 --help 查看帮助。");
    process.exit(1);
  }

  // 2. 加载配置并补全参数
  const cfg = loadConfig();
  const ratio = flags.ratio || cfg.default_ratio || "16:9";
  const resolution = flags.resolution || cfg.default_resolution || "720p";
  const genMode = flags.mode || "video";
  if (!["video", "image"].includes(genMode)) {
    console.error(`❌ --mode 仅支持 video 或 image，收到: ${genMode}`);
    process.exit(1);
  }
  const count = flags.count || cfg.default_count || 1;
  const timeoutSec = flags.timeout || cfg.timeout_sec || 360;
  const outputRoot = resolveOutputDir(flags.out);

  console.log("=================================================");
  console.log("  Google Flow AI 视频生成 Skill (leo-flow-video) ");
  console.log("=================================================");
  console.log(`📂 输出根目录: ${outputRoot}`);
  console.log(`🎛️  生成模式: ${genMode === "image" ? "图片（定妆图，0 点数）" : "视频"}`);

  const driver = new FlowDriver();

  // 3. 确保底层 bridge 就绪
  await driver.ensureBridge();

  // 4. 打开/接管 Google Flow 项目
  const projectUrl = await driver.prepareProject(flags.project);

  // 5. 配置参数 (模式、比例、清晰度、单批次省点数)
  const pointsCost = await driver.configureSettings({ ratio, resolution, count, mode: genMode });

  // 5.5 如指定了角色资产，先挂载角色胶囊（会自动进入 视频/素材 或参考生图态）
  const rawWithChars = flags.withCharacters || flags.sceneCharacters || "";
  const withCharacters = String(rawWithChars).split(",").map((s) => s.trim()).filter(Boolean);
  let attachedCharacters = [];
  if (withCharacters.length > 0) {
    attachedCharacters = await driver.attachCharacters(withCharacters);
  }

  // 6. 注入提示词
  await driver.injectPrompt(prompt);

  // 7. 处理 --dry-run 预览截停（纯净，无截图）
  const { dateStr } = formatDateTime();
  const safeTitle = sanitizeTitle(prompt);
  const plannedDir = path.join(outputRoot, `${dateStr}-flow_${safeTitle}`);

  if (flags.dryRun) {
    console.log("🔍 --dry-run 模式：参数配置与提示词已就绪，未触发真实生成与扣点。");
    console.log(JSON.stringify({
      ok: true,
      mode: "dry-run",
      genMode,
      prompt,
      ratio,
      resolution,
      count,
      pointsCost,
      ...(attachedCharacters.length ? { attachedCharacters } : {}),
      plannedDir
    }, null, 2));
    driver.endTask();
    return;
  }

  // 8. 触发真实生成并监听完成
  const beforeState = await driver.getMediaState();
  await driver.triggerGeneration();

  await driver.waitForVideoGeneration({
    beforeState,
    timeoutSec,
    pollIntervalMs: 3000,
    mode: genMode
  });

  // 9. 通过 Flow 编辑器下载捕获视频/图片 Buffer
  const downloadResult = await driver.downloadFromEditor({ mode: genMode });

  // 10. B 站存证规范落盘归档
  const archiveResult = await archiveVideoAsset({
    videoBuffer: downloadResult.buffer,
    prompt,
    ratio,
    resolution,
    count,
    pointsCost,
    projectUrl,
    baseOutputDir: outputRoot,
    mode: genMode,
    fileExt: (downloadResult.originalName || "").split(".").pop() || (genMode === "image" ? "png" : "mp4")
  });

  // 11. 重置页面提示框并退出任务组
  await driver.resetPrompt();
  driver.endTask();

  console.log(`\n🎉 Google Flow 视频生成已完成！`);
  console.log(`📁 归档工程目录: ${archiveResult.saveDir}`);
  console.log(`📹 原画成片路径: ${archiveResult.videoPath} (${archiveResult.fileSizeMB} MB)`);
  console.log(`📋 交付记录报告: ${archiveResult.mdPath}`);
  console.log(`📝 分镜脚本规格: ${archiveResult.scriptPath}`);
  console.log(`📊 结构化元数据: ${archiveResult.jsonPath}`);

  // 12. 纯净结构化 JSON 返回
  const output = {
    ok: true,
    videoPath: archiveResult.videoPath,
    saveDir: archiveResult.saveDir,
    fileSizeMB: archiveResult.fileSizeMB,
    prompt,
    ratio,
    resolution,
    count,
    mode: genMode,
    pointsCost,
    ...(attachedCharacters.length ? { attachedCharacters } : {}),
    metadataPath: archiveResult.jsonPath,
    deliveryReportPath: archiveResult.mdPath,
    scriptPath: archiveResult.scriptPath
  };

  console.log("\n✨ 生成完毕交付结果:");
  console.log(JSON.stringify(output, null, 2));
}

main().catch(err => {
  console.error("❌ 发生未捕获异常:", err.message || err);
  process.exit(1);
});
