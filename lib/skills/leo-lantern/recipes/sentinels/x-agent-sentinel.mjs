#!/usr/bin/env node

/**
 * X (Twitter) & GitHub 多源 AI 前沿好用工具、新模型与 Agent 情报全景巡检哨兵
 * 
 * 基于 sentinel-base 通用基底构建，六轨全景覆盖：
 * - 轨道一：全球 AI 生产力工具、Agent 与多模态生成利器（Coding Agent, T3类开发工具, VoiceStudio类语音/视频生成等）
 * - 轨道二：顶尖机构基础大模型、多模态新模型与前沿突破（OpenAI, Anthropic, DeepSeek, DeepMind 等官方发布与权重）
 * - 轨道三：中文高质量开发者实战工具、新模型测评与硬核推荐
 * - 轨道四：本地端侧、私有化部署与推理加速生态（Ollama, vLLM, llama.cpp, MLX, GGUF/AWQ量化, 端侧大模型）
 * - 轨道五：独立黑客实操 Demo 与野路子工作流（独立黑客录屏 Demo, 自动化工作流, 开源 pipeline）
 * - 轨道六：GitHub Trending 今日全球星标飙升榜（跨源联动 GitHub 原生探针，代码级真金白银验证）
 */

import { runSentinel } from "./lib/sentinel-base.mjs";

// 轨道一：生产力工具、Agent 与媒体生成
const DEFAULT_TRACK_1_QUERY = '("AI tool" OR "AI Agent" OR "coding agent" OR "voice AI" OR "video generation" OR "text-to-video" OR "open-source AI" OR "developer tool") (GitHub OR "github.com" OR "just launched" OR "released" OR "open source" OR "tool")';

// 轨道二：顶尖实验室基础大模型与多模态重磅突破
const DEFAULT_TRACK_2_QUERY = '(OpenAI OR Anthropic OR "DeepMind" OR DeepSeek OR "Claude" OR "Sora" OR "Veo" OR "Kling" OR "Wan" OR "MiniMax" OR Grok OR Mistral) (model OR release OR weights OR "open source" OR benchmark OR "just dropped" OR paper OR API)';

// 轨道三：中文高口碑实战工具与新模型体验
const DEFAULT_TRACK_3_QUERY = '("AI工具" OR 智能体 OR "开源大模型" OR "视频生成" OR "语音合成" OR "开发工具" OR "Cursor" OR "Claude" OR "新模型") (开源 OR 推荐 OR 体验 OR 实战 OR 测评 OR 发布 OR 工具 OR 架构)';

// 轨道四：本地端侧、硬件加速与量化推理生态
const DEFAULT_TRACK_4_QUERY = '("Local AI" OR "Ollama" OR "vLLM" OR "llama.cpp" OR "MLX" OR "SGLang" OR "GGUF" OR "local LLM" OR "ExLlamaV2") (release OR update OR performance OR tool OR GitHub OR benchmark)';

// 轨道五：独立黑客实操 Demo 与野路子工作流
const DEFAULT_TRACK_5_QUERY = '("built this" OR "weekend project" OR "demo" OR "showcase" OR "my new tool" OR "open sourced") ("AI" OR "Agent" OR "workflow" OR "pipeline") (GitHub OR "github.com" OR "try it" OR link)';

runSentinel({
  name: "AI 前沿工具、新模型与 Agent 六轨全景巡检哨兵 (X & GitHub)",
  defaultArchive: "/Users/user/素材/X/AIAgent前沿工具与情报汇总.md",
  defaultOut: "/Users/user/素材/X/ai-agent-latest",
  defaultLimit: 8,
  // 提取历史推文 ID 与 GitHub 仓库全名
  idExtractorRegex: /(?:https:\/\/(?:x|twitter)\.com\/[a-zA-Z0-9_]+\/status\/(\d+)|https:\/\/github\.com\/([a-zA-Z0-9_\-\.]+\/[a-zA-Z0-9_\-\.]+))/g,
  // 提取唯一标识
  idGetter: (item) => item.id || item.repo || item.url,
  // 六轨动态调度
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
    },
    {
      name: "轨道四：本地端侧、私有化部署与推理加速生态",
      recipe: "recipes/x-source.mjs",
      args: {
        mode: "search",
        query: options.extra.track4 || DEFAULT_TRACK_4_QUERY,
        type: options.type || "latest",
        limit: options.limit
      }
    },
    {
      name: "轨道五：独立黑客实操 Demo 与野路子工作流",
      recipe: "recipes/x-source.mjs",
      args: {
        mode: "search",
        query: options.extra.track5 || DEFAULT_TRACK_5_QUERY,
        type: options.type || "latest",
        limit: options.limit
      }
    },
    {
      name: "轨道六：GitHub Trending 今日全球星标飙升榜",
      recipe: "recipes/github-source.mjs",
      args: {
        mode: "trending",
        since: "daily",
        limit: 5,
        "skip-media": true,
        "no-deep": true
      }
    }
  ],
  // 针对 X 推文与 GitHub 仓库双模高保真 Markdown 格式化
  formatMarkdown: (candidates, meta, totalRaw, archivedCount) => {
    let md = `# AI 前沿工具、新模型与 Agent 巡检候选事实 (X & GitHub)\n\n`;
    md += `> **巡检时间**：${new Date().toLocaleString("zh-CN")}\n`;
    md += `> **原始采集**：${totalRaw} 条 | **历史已收录**：${archivedCount} 条 | **未收录候选**：${candidates.length} 条\n`;
    md += `> **存储目录**：\`${meta.outputDir}\`\n\n`;
    md += `---\n\n`;

    if (candidates.length === 0) {
      md += `### ℹ️ 本次巡检未发现任何未收录的有效新推文或 GitHub 仓库。\n`;
      md += `所有抓取到的项目均已在存量档案中，无需进行增量追加，请严格保持静默。\n`;
      return md;
    }

    for (let i = 0; i < candidates.length; i++) {
      const item = candidates[i];
      if (item.repo) {
        // GitHub Trending 仓库事实
        md += `## #${i + 1} [GitHub 星标爆发] ${item.repo}\n\n`;
        md += `- 🔗 **仓库链接**：[${item.repo}](${item.url})\n`;
        md += `- ⭐ **Star 爆发**：今日 \`${item.starsToday || "未知"}\` | 总 Star \`${item.stars || "0"}\`\n`;
        md += `- 💻 **主要语言**：\`${item.lang || "未知"}\`\n\n`;
        md += `### 📝 仓库描述与定位\n\n`;
        md += `\`\`\`text\n${(item.desc || "暂无描述").trim()}\n\`\`\`\n\n`;
      } else {
        // X (Twitter) 推文事实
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
}).catch((err) => {
  console.error("❌ [x-agent-sentinel] 执行出错:", err);
  process.exit(1);
});
