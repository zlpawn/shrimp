#!/usr/bin/env node

/**
 * X (Twitter) AI 前沿好用工具、新模型与 Agent 情报多轨巡检哨兵
 * 
 * 基于 sentinel-base 通用基底构建，全景覆盖：
 * - 轨道一：全球 AI 生产力工具、Agent 与多模态生成利器（Coding Agent, T3类开发工具, VoiceStudio类语音/视频生成, 独立开发黑马）
 * - 轨道二：顶尖机构基础大模型、多模态新模型与前沿突破（OpenAI, Anthropic, DeepSeek, DeepMind, 视频生成/语音新模型等）
 * - 轨道三：中文高质量开发者实战工具、新模型测评与硬核推荐
 */

import { runSentinel } from "./lib/sentinel-base.mjs";

// 轨道一：覆盖开发工具、智能体、代码生成、语音/视频等生产力工具与开源黑马
const DEFAULT_TRACK_1_QUERY = '("AI tool" OR "AI Agent" OR "coding agent" OR "voice AI" OR "video generation" OR "text-to-video" OR "open-source AI" OR "developer tool") (GitHub OR "github.com" OR "just launched" OR "released" OR "open source" OR "tool")';

// 轨道二：覆盖顶尖实验室、基础大模型（LLM/推理）与多模态新模型（视频/语音）重磅发布
const DEFAULT_TRACK_2_QUERY = '(OpenAI OR Anthropic OR "DeepMind" OR DeepSeek OR "Claude" OR "Sora" OR "Veo" OR "Kling" OR "Wan" OR "MiniMax" OR Grok OR Mistral) (model OR release OR weights OR "open source" OR benchmark OR "just dropped" OR paper OR API)';

// 轨道三：覆盖中文高口碑实战工具、新模型体验与硬核项目推荐
const DEFAULT_TRACK_3_QUERY = '("AI工具" OR 智能体 OR "开源大模型" OR "视频生成" OR "语音合成" OR "开发工具" OR "Cursor" OR "Claude" OR "新模型") (开源 OR 推荐 OR 体验 OR 实战 OR 测评 OR 发布 OR 工具 OR 架构)';

runSentinel({
  name: "X (Twitter) AI 前沿工具、新模型与 Agent 多轨巡检哨兵",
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
      name: "轨道一：全球 AI 生产力工具与多模态生成利器",
      recipe: "recipes/x-source.mjs",
      args: {
        mode: "search",
        query: options.extra.track1 || DEFAULT_TRACK_1_QUERY,
        type: options.type || "latest",
        limit: options.limit
      }
    },
    {
      name: "轨道二：顶尖机构基础大模型与前沿多模态突破",
      recipe: "recipes/x-source.mjs",
      args: {
        mode: "search",
        query: options.extra.track2 || DEFAULT_TRACK_2_QUERY,
        type: options.type || "latest",
        limit: options.limit
      }
    },
    {
      name: "轨道三：中文高质量实战工具与新模型硬核推荐",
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
    let md = `# X (Twitter) AI 前沿工具、新模型与 Agent 巡检候选事实\n\n`;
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
