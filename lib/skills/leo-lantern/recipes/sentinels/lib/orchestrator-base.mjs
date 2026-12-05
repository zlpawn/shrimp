import fs from "node:fs/promises";
import syncFs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseSentinelArgs, findFactsJsonInDir } from "./sentinel-base.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveScriptPath(scriptPath) {
  if (path.isAbsolute(scriptPath)) return scriptPath;
  const skillRoot = path.resolve(__dirname, "../../../");
  return path.join(skillRoot, scriptPath);
}

function getItemIdentity(item, defaultPlatform) {
  if (item.repo) return `github:${item.repo}`;
  if (item.url && item.url.includes("linux.do")) return `linuxdo:${item.id || item.url}`;
  if (item.id && (defaultPlatform === "linux.do" || item.channel)) return `linuxdo:${item.id}`;
  if (item.id) return `x:${item.id}`;
  return item.url || "";
}

function detectItemPlatform(item, fallbackPlatform) {
  if (item.repo) return "github";
  if (item.url && item.url.includes("linux.do")) return "linux.do";
  if (item.channel && !item.author?.handle) return "linux.do";
  return fallbackPlatform || "x";
}

function formatUnifiedMarkdown(items, meta, childrenSummary) {
  let md = `# ${meta.sentinelName} 巡检候选事实\n\n`;
  md += `> **巡检时间**：${new Date().toLocaleString("zh-CN")}\n`;
  md += `> **原始采集**：${meta.totalRaw} 条 | **历史已收录**：${meta.alreadyArchivedCount} 条 | **未收录候选**：${items.length} 条\n`;
  md += `> **来源分布**：${childrenSummary.map((c) => `${c.name}(+${c.newCount})`).join(" · ")}\n`;
  md += `> **存储目录**：\`${meta.outputDir}\`\n\n`;
  md += `---\n\n`;

  if (items.length === 0) {
    md += `### ℹ️ 本次联合巡检未发现任何未收录的有效新条目。\n`;
    md += `所有平台抓取到的内容均已在存量档案中，无需进行增量追加，请严格保持静默。\n`;
    return md;
  }

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item.repo) {
      md += `## #${i + 1} [GitHub 星标爆发] ${item.repo}\n\n`;
      md += `- 🔗 **仓库链接**：[${item.repo}](${item.url})\n`;
      md += `- ⭐ **Star 爆发**：今日 \`${item.starsToday || "未知"}\` | 总 Star \`${item.stars || "0"}\`\n`;
      md += `- 💻 **主要语言**：\`${item.lang || "未知"}\`\n\n`;
      md += `### 📝 仓库描述与定位\n\n`;
      md += `\`\`\`text\n${(item.desc || "暂无描述").trim()}\n\`\`\`\n\n`;
    } else if (item.sourcePlatform === "linux.do") {
      const m = item.metrics || {};
      md += `## #${i + 1} [LINUX DO · ${item.channel || "topic"}] ${item.title || "无标题"}\n\n`;
      md += `- 🔗 **原帖链接**：[查看讨论](${item.url})\n`;
      md += `- 👤 **楼主作者**：\`${item.author || "未知"}\`\n`;
      md += `- 🕒 **发布时间**：\`${item.publishedAt || "未知"}\`\n`;
      if (Array.isArray(item.tags) && item.tags.length > 0) {
        md += `- 🏷️ **标签分类**：${item.tags.map((tag) => `\`#${tag}\``).join(" ")}\n`;
      }
      md += `- 📊 **互动数据**：👁️ 阅读 \`${m.views ?? 0}\` · ❤️ 点赞 \`${m.likes ?? 0}\` · 💬 回复 \`${m.replies ?? 0}\`\n\n`;
      md += `### 📝 楼主原文事实内容\n\n`;
      md += `\`\`\`text\n${(item.rawContent || item.rawText || "").trim()}\n\`\`\`\n\n`;
      if (Array.isArray(item.topReplies) && item.topReplies.length > 0) {
        md += `### 💡 社区高赞回复 (${item.topReplies.length} 条)\n\n`;
        for (const rep of item.topReplies) {
          md += `> 👤 **@${rep.user}** (获赞: ${rep.likes ?? 0})：\n>\n`;
          md += `> ${String(rep.text || "").replace(/\n/g, "\n> ")}\n\n`;
        }
      }
    } else {
      const m = item.metrics || {};
      md += `## #${i + 1} [X 社交前哨] ${item.author?.name || "未知"} (${item.author?.handle || ""})\n\n`;
      md += `- 🔗 **推文链接**：[查看推文](${item.url})\n`;
      md += `- 🕒 **发布时间**：\`${item.publishedAt || "未知"}\`\n`;
      md += `- 📊 **互动数据**：${m.rawString || "暂无"}\n\n`;
      md += `### 📝 原文事实内容\n\n`;
      md += `\`\`\`text\n${(item.rawText || "").trim()}\n\`\`\`\n\n`;
      if (item.quotedTweet) {
        md += `> 📌 **引用推文**：${item.quotedTweet.author} (${item.quotedTweet.handle})\n`;
        if (item.quotedTweet.url) md += `> 链接：${item.quotedTweet.url}\n`;
        md += `>\n> ${(item.quotedTweet.rawText || "").replace(/\n/g, "\n> ")}\n\n`;
      }
    }
    md += `---\n\n`;
  }

  return md;
}

/**
 * 顶层多哨兵串行编排器
 *
 * 串行调度多个底层原子哨兵（避免抢占 Leo Lantern Chrome 专属窗口），
 * 聚合跨平台未收录候选事实，并支持单源容错隔离。
 */
export async function runOrchestrator(config) {
  const options = parseSentinelArgs(config);
  const startTime = Date.now();
  const onlyKey = typeof options.extra.only === "string" ? options.extra.only.trim() : "";

  const activeChildren = onlyKey
    ? config.children.filter((c) => c.key === onlyKey)
    : config.children;

  console.log(`======================================================`);
  console.log(`🧭 [Orchestrator] ${config.name} 启动`);
  console.log(`📁 聚合目录: ${options.out}`);
  console.log(`📚 对比档案: ${options.archive || "(未指定档案，不执行存量去重)"}`);
  console.log(`🎯 单轨上限: ${options.limit}`);
  console.log(`🧩 调度原子哨兵: ${activeChildren.map((c) => c.name).join(" -> ")}`);
  console.log(`======================================================\n`);

  const cacheBase = path.join(os.tmpdir(), `orchestrator_${Date.now()}_${Math.random().toString(36).slice(2)}`);
  await fs.mkdir(cacheBase, { recursive: true });

  const mergedItems = [];
  const seenKeys = new Set();
  const childrenSummary = [];
  let totalRaw = 0;
  let totalArchived = 0;

  try {
    for (let i = 0; i < activeChildren.length; i++) {
      const child = activeChildren[i];
      const childOutDir = path.join(cacheBase, `child_${i + 1}_${child.key}`);
      await fs.mkdir(childOutDir, { recursive: true });

      const childScript = resolveScriptPath(child.script);
      if (!syncFs.existsSync(childScript)) {
        console.warn(`⚠️ [${child.name}] 找不到脚本: ${childScript}，已跳过`);
        childrenSummary.push({ key: child.key, name: child.name, ok: false, rawCount: 0, archivedCount: 0, newCount: 0 });
        continue;
      }

      const childArgs = [
        childScript,
        "--out", childOutDir,
        "--limit", String(options.limit),
        "--json"
      ];
      if (options.archive) childArgs.push("--archive", options.archive);
      if (options.skipMedia) childArgs.push("--skip-media");
      else childArgs.push("--no-skip-media");
      if (options.type) childArgs.push("--type", options.type);
      if (Array.isArray(child.extraArgs)) childArgs.push(...child.extraArgs);

      console.log(`🚀 [${i + 1}/${activeChildren.length}] 串行执行原子哨兵: 【${child.name}】...`);
      const res = spawnSync("node", childArgs, {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"]
      });

      let childMeta = null;
      const stdoutLines = (res.stdout || "").trim().split(/\r?\n/).filter(Boolean);
      const lastLine = stdoutLines[stdoutLines.length - 1] || "";
      try {
        childMeta = JSON.parse(lastLine);
      } catch {}

      const facts = await findFactsJsonInDir(childOutDir);
      const items = facts?.items || facts?.tweets || facts?.topics || [];

      if (res.status !== 0 && items.length === 0) {
        console.warn(`⚠️ 【${child.name}】执行异常 (exit=${res.status}): ${(res.stderr || res.stdout || "").trim()}`);
      }

      const rawCount = childMeta?.totalRaw ?? items.length;
      const archivedCount = childMeta?.alreadyArchivedCount ?? 0;
      totalRaw += rawCount;
      totalArchived += archivedCount;

      let addedFromChild = 0;
      for (const item of items) {
        const enriched = {
          ...item,
          sourcePlatform: detectItemPlatform(item, child.platform)
        };
        const dedupKey = getItemIdentity(enriched, child.platform);
        if (dedupKey && seenKeys.has(dedupKey)) continue;
        if (dedupKey) seenKeys.add(dedupKey);
        mergedItems.push(enriched);
        addedFromChild++;
      }

      childrenSummary.push({
        key: child.key,
        name: child.name,
        ok: res.status === 0,
        rawCount,
        archivedCount,
        newCount: addedFromChild
      });

      console.log(`✅ 【${child.name}】完成：原始 ${rawCount} 条 | 已收录 ${archivedCount} 条 | 新候选 ${addedFromChild} 条\n`);
    }

    const targetDir = path.resolve(options.out);
    await fs.mkdir(targetDir, { recursive: true });

    const finalJsonPath = path.join(targetDir, "帖子事实.json");
    const finalMdPath = path.join(targetDir, "帖子事实.md");

    const metadata = {
      sentinelName: config.name,
      capturedAt: new Date().toISOString(),
      elapsedMs: Date.now() - startTime,
      totalRaw,
      alreadyArchivedCount: totalArchived,
      newCandidateCount: mergedItems.length,
      outputDir: targetDir,
      sources: childrenSummary
    };

    const resultPayload = {
      metadata,
      tweets: mergedItems,
      items: mergedItems
    };

    await fs.writeFile(finalJsonPath, JSON.stringify(resultPayload, null, 2), "utf8");
    const mdContent = formatUnifiedMarkdown(mergedItems, metadata, childrenSummary);
    await fs.writeFile(finalMdPath, mdContent, "utf8");

    if (options.jsonOutput) {
      console.log(JSON.stringify(metadata));
      return;
    }

    console.log(`------------------------------------------------------`);
    console.log(`📊 联合巡检汇总:`);
    console.log(`- 原始采集总数: ${totalRaw} 条`);
    console.log(`- 历史档案已收录: ${totalArchived} 条`);
    console.log(`- 🆕 未收录新候选: ${mergedItems.length} 条`);
    console.log(`------------------------------------------------------\n`);

    if (mergedItems.length === 0) {
      console.log(`✅ [Sentinel] 巡检完成：未发现任何未收录的新内容。`);
      console.log(`🤫 历史档案已覆盖全部最新内容，保持静默退出。`);
    } else {
      console.log(`🎉 [Sentinel] 巡检完成！发现 ${mergedItems.length} 条新候选：`);
      console.log(`📄 事实文档: ${finalMdPath}`);
      console.log(`📋 机器数据: ${finalJsonPath}`);
      console.log(`➡️ 请 Agent 读取上述产物，执行深度甄别并追加至档案。`);
    }
  } finally {
    try {
      await fs.rm(cacheBase, { recursive: true, force: true });
    } catch {}
  }
}
