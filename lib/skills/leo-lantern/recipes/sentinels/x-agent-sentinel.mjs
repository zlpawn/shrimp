#!/usr/bin/env node

/**
 * X (Twitter) AI Agent 前沿工具与最新情报多轨巡检哨兵
 * 
 * 基于 sentinel-base 通用基底构建：
 * - 轨道一：全球开源 Agent 工具与工程基础设施（开放式覆盖所有好用开源 Agent、框架与工具链）
 * - 轨道二：顶尖机构/实验室与前沿范式突破（Anthropic, OpenAI, DeepMind, DeepSeek 等重大发布与论文）
 * - 轨道三：中文高质量开发者实战与项目推荐（高赞开源、实战架构、生产落地经验）
 */

import { runSentinel } from "./lib/sentinel-base.mjs";

// 开放式第一性原理检索词：不锁死特定子赛道，重点捕获“Agent + 开源/工具/发布”本质
const DEFAULT_TRACK_1_QUERY = '("AI Agent" OR "AI Agents" OR "agentic" OR "LLM agent" OR "coding agent" OR "autonomous agent") (GitHub OR "github.com" OR "open-source" OR "open source" OR "released" OR "just launched" OR "tool" OR "framework" OR "library")';

const DEFAULT_TRACK_2_QUERY = '(Anthropic OR OpenAI OR "DeepMind" OR DeepSeek OR "Claude" OR "Operator" OR Stanford OR "Meta AI") (Agent OR "Agentic" OR "tool use" OR "reasoning" OR "benchmark" OR paper OR architecture)';

const DEFAULT_TRACK_3_QUERY = '("AI Agent" OR 智能体 OR "多智能体" OR "Agent框架" OR "AI应用") (开源 OR 推荐 OR 工具 OR 架构 OR 落地 OR 框架 OR 新发布 OR 实战)';

runSentinel({
  name: "X (Twitter) AI Agent 前沿工具与情报多轨巡检哨兵",
  defaultArchive: "/Users/user/素材/X/AIAgent前沿工具与情报汇总.md",
  defaultOut: "/Users/user/素材/X/ai-agent-latest",
  defaultLimit: 8,
  // 提取历史 X 推文 ID 正则
  idExtractorRegex: /https:\/\/(?:x|twitter)\.com\/[a-zA-Z0-9_]+\/status\/(\d+)/g,
  // 提取推文对象中 ID 属性
  idGetter: (tweet) => tweet.id,
  // 解析巡检轨道
  resolveTracks: (options) => [
    {
      name: "轨道一：全球开源 Agent 工具与工程基础设施",
      recipe: "recipes/x-source.mjs",
      args: {
        mode: "search",
        query: options.extra.track1 || DEFAULT_TRACK_1_QUERY,
        type: options.type || "latest",
        limit: options.limit
      }
    },
    {
      name: "轨道二：顶尖机构与前沿突破/范式论文",
      recipe: "recipes/x-source.mjs",
      args: {
        mode: "search",
        query: options.extra.track2 || DEFAULT_TRACK_2_QUERY,
        type: options.type || "latest",
        limit: options.limit
      }
    },
    {
      name: "轨道三：中文高质量开发者实操与项目推荐",
      recipe: "recipes/x-source.mjs",
      args: {
        mode: "search",
        query: options.extra.track3 || DEFAULT_TRACK_3_QUERY,
        type: options.type || "latest",
        limit: options.limit
      }
    }
  ],
  // 针对推文特征的高保真 Markdown 格式化
  formatMarkdown: (candidates, meta, totalRaw, archivedCount) => {
    let md = `# X (Twitter) AI Agent 前沿工具与最新情报巡检候选事实\n\n`;
    md += `> **巡检时间**：${new Date().toLocaleString("zh-CN")}\n`;
    md += `> **原始采集**：${totalRaw} 条 | **历史已收录**：${archivedCount} 条 | **未收录候选**：${candidates.length} 条\n`;
    md += `> **存储目录**：\`${meta.outputDir}\`\n\n`;
    md += `---\n\n`;

    if (candidates.length === 0) {
      md += `### ℹ️ 本次巡检未发现任何未收录的有效新推文。\n`;
      md += `所有抓取到的推文均已在存量档案中，无需进行增量追加，请严格保持静默。\n`;
      return md;
    }

    for (let i = 0; i < candidates.length; i++) {
      const t = candidates[i];
      const m = t.metrics || {};
      md += `## #${i + 1} ${t.author?.name || "未知"} (${t.author?.handle || ""})\n\n`;
      md += `- 🔗 **推文链接**：[查看推文](${t.url})\n`;
      md += `- 🕒 **发布时间**：\`${t.publishedAt || "未知"}\`\n`;
      md += `- 📊 **互动数据**：${m.rawString || "暂无"}\n\n`;
      md += `### 📝 原文事实内容\n\n`;
      md += `\`\`\`text\n${(t.rawText || "").trim()}\n\`\`\`\n\n`;

      if (t.quotedTweet) {
        md += `> 📌 **引用推文**：${t.quotedTweet.author} (${t.quotedTweet.handle})\n`;
        if (t.quotedTweet.url) md += `> 链接：${t.quotedTweet.url}\n`;
        md += `>\n> ${(t.quotedTweet.rawText || "").replace(/\n/g, "\n> ")}\n\n`;
      }
      md += `---\n\n`;
    }
    return md;
  }
}).catch((err) => {
  console.error("❌ [x-agent-sentinel] 执行出错:", err);
  process.exit(1);
});
