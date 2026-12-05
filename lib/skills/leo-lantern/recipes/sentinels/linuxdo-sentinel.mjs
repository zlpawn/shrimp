#!/usr/bin/env node

/**
 * LINUX DO 社区多板块增量巡检原子哨兵
 *
 * 基于 sentinel-base 通用基底构建，支持三种模式（--mode / -m）：
 * - tech (默认): 前沿快讯 (news) + 开发调优 (develop)，聚焦前沿 AI 资讯与开发者工具
 * - promo: 福利羊毛 (welfare)，聚焦官方活动、免费额度、公益站与优惠福利
 * - all: 合并抓取 news + develop + welfare 三板块
 */

import { runSentinel } from "./lib/sentinel-base.mjs";

const MODE_CONFIGS = {
  tech: {
    name: "LINUX DO 前沿 AI 资讯与开发调优原子哨兵",
    defaultArchive: "/Users/user/素材/X/AIAgent前沿工具与情报汇总.md",
    defaultOut: "/Users/user/素材/X/linuxdo-tech-latest",
    tracks: (options) => [
      {
        name: "LINUX DO · 前沿快讯 (news)",
        recipe: "recipes/linuxdo-source.mjs",
        args: {
          channel: "news",
          sort: "latest",
          limit: options.limit,
          ...(options.archive ? { archive: options.archive } : {})
        }
      },
      {
        name: "LINUX DO · 开发调优 (develop)",
        recipe: "recipes/linuxdo-source.mjs",
        args: {
          channel: "develop",
          sort: "latest",
          limit: options.limit,
          ...(options.archive ? { archive: options.archive } : {})
        }
      }
    ]
  },
  promo: {
    name: "LINUX DO 福利羊毛原子哨兵",
    defaultArchive: "/Users/user/素材/X/AI羊毛监控汇总.md",
    defaultOut: "/Users/user/素材/X/linuxdo-promo-latest",
    tracks: (options) => [
      {
        name: "LINUX DO · 福利羊毛 (welfare)",
        recipe: "recipes/linuxdo-source.mjs",
        args: {
          channel: "welfare",
          sort: "latest",
          limit: options.limit,
          ...(options.archive ? { archive: options.archive } : {})
        }
      }
    ]
  },
  all: {
    name: "LINUX DO 全量板块原子哨兵",
    defaultArchive: "",
    defaultOut: "/Users/user/素材/X/linuxdo-all-latest",
    tracks: (options) => [
      {
        name: "LINUX DO · 前沿快讯 (news)",
        recipe: "recipes/linuxdo-source.mjs",
        args: {
          channel: "news",
          sort: "latest",
          limit: options.limit,
          ...(options.archive ? { archive: options.archive } : {})
        }
      },
      {
        name: "LINUX DO · 开发调优 (develop)",
        recipe: "recipes/linuxdo-source.mjs",
        args: {
          channel: "develop",
          sort: "latest",
          limit: options.limit,
          ...(options.archive ? { archive: options.archive } : {})
        }
      },
      {
        name: "LINUX DO · 福利羊毛 (welfare)",
        recipe: "recipes/linuxdo-source.mjs",
        args: {
          channel: "welfare",
          sort: "latest",
          limit: options.limit,
          ...(options.archive ? { archive: options.archive } : {})
        }
      }
    ]
  }
};

function detectCliMode(argv = process.argv.slice(2)) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--mode" || arg === "-m") {
      return argv[i + 1] || "tech";
    }
    if (arg.startsWith("--mode=")) {
      return arg.slice("--mode=".length) || "tech";
    }
  }
  return "tech";
}

const activeMode = detectCliMode();
const modeCfg = MODE_CONFIGS[activeMode] || MODE_CONFIGS.tech;

runSentinel({
  name: modeCfg.name,
  defaultMode: activeMode,
  defaultArchive: modeCfg.defaultArchive,
  defaultOut: modeCfg.defaultOut,
  defaultLimit: 8,
  // 提取历史档案中已收录的 LINUX DO 主题 ID
  idExtractorRegex: /https:\/\/linux\.do\/t\/(?:[^\/\s)\]]+\/)?(\d+)/g,
  // 唯一标识提取
  idGetter: (topic) => (topic?.id ? String(topic.id) : topic?.url || ""),
  resolveTracks: (options) => {
    const m = options.mode || activeMode;
    const cfg = MODE_CONFIGS[m] || modeCfg;
    return cfg.tracks(options);
  },
  formatMarkdown: (candidates, meta, totalRaw, archivedCount) => {
    let md = `# ${modeCfg.name} 巡检候选事实\n\n`;
    md += `> **巡检时间**：${new Date().toLocaleString("zh-CN")}\n`;
    md += `> **原始采集**：${totalRaw} 篇 | **历史已收录**：${archivedCount} 篇 | **未收录候选**：${candidates.length} 篇\n`;
    md += `> **存储目录**：\`${meta.outputDir}\`\n\n`;
    md += `---\n\n`;

    if (candidates.length === 0) {
      md += `### ℹ️ 本次巡检未发现任何未收录的有效新主题。\n`;
      md += `所有抓取到的 LINUX DO 主题均已在存量档案中，无需进行增量追加，请严格保持静默。\n`;
      return md;
    }

    for (let i = 0; i < candidates.length; i++) {
      const t = candidates[i];
      const m = t.metrics || {};
      md += `## #${i + 1} [LINUX DO · ${t.channel || "topic"}] ${t.title || "无标题"}\n\n`;
      md += `- 🔗 **原帖链接**：[查看讨论](${t.url})\n`;
      md += `- 👤 **楼主作者**：\`${t.author || "未知"}\`\n`;
      md += `- 🕒 **发布时间**：\`${t.publishedAt || "未知"}\`\n`;
      if (Array.isArray(t.tags) && t.tags.length > 0) {
        md += `- 🏷️ **标签分类**：${t.tags.map((tag) => `\`#${tag}\``).join(" ")}\n`;
      }
      md += `- 📊 **互动数据**：👁️ 阅读 \`${m.views ?? 0}\` · ❤️ 点赞 \`${m.likes ?? 0}\` · 💬 回复 \`${m.replies ?? 0}\`\n\n`;
      md += `### 📝 楼主原文事实内容\n\n`;
      md += `\`\`\`text\n${(t.rawContent || t.rawText || "").trim()}\n\`\`\`\n\n`;

      if (Array.isArray(t.topReplies) && t.topReplies.length > 0) {
        md += `### 💡 社区高赞回复 (${t.topReplies.length} 条)\n\n`;
        for (const rep of t.topReplies) {
          md += `> 👤 **@${rep.user}** (获赞: ${rep.likes ?? 0})：\n>\n`;
          md += `> ${String(rep.text || "").replace(/\n/g, "\n> ")}\n\n`;
        }
      }
      md += `---\n\n`;
    }
    return md;
  }
}).catch((err) => {
  console.error("❌ [linuxdo-sentinel] 执行出错:", err);
  process.exit(1);
});
