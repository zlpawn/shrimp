#!/usr/bin/env node

/**
 * X (Twitter) & GitHub 多源 AI 前沿好用工具、新模型与 Agent 情报全景巡检哨兵
 * 
 * 基于 sentinel-base 通用基底构建，八轨中英双语全景覆盖（默认以 X top 热度流为主，兼顾 GitHub Trending 兜底）：
 * - 轨道一（EN·热度）：Coding Agent 工作台、Git Worktree 与终端编排客户端（T3 Code / Orca 类）
 * - 轨道二（EN·热度）：全球 AI 生产力工具、Agent 与多模态生成利器（语音/视频/3D/MCP）
 * - 轨道三（EN·热度）：顶尖机构基础大模型、多模态新模型与前沿突破（OpenAI, Anthropic, DeepSeek, Qwen 等）
 * - 轨道四（ZH·热度）：中文 Coding Agent 工作台、平替横评与开源工具实战（含中转站/抽奖降噪）
 * - 轨道五（ZH·热度）：中文新模型、多模态生成与本地部署硬核体验（含中转站/抽奖降噪）
 * - 轨道六（EN·热度）：本地端侧、私有化部署与推理加速生态（Ollama, vLLM, llama.cpp, MLX, GGUF）
 * - 轨道七（EN·热度）：独立黑客实操 Demo 与自动化工作流（开源 pipeline 与实操录屏）
 * - 轨道八（GitHub）：GitHub Trending 今日全球星标飙升榜（默认抓取前 20 名）
 */

import { runSentinel } from "./lib/sentinel-base.mjs";

// 轨道一（EN）：Coding Agent 工作台、Worktree 与多智能体客户端（捕捉 T3 Code / Orca 同类工具）
const DEFAULT_TRACK_1_QUERY = '("Claude Code" OR "Codex" OR "OpenCode" OR "Cursor") ("worktree" OR "workspace" OR "desktop" OR "GUI" OR "parallel" OR "client" OR "orchestration" OR "terminal") (GitHub OR "open source" OR launch OR released OR app)';

// 轨道二（EN）：生产力工具、Agent 与多模态生成
const DEFAULT_TRACK_2_QUERY = '("AI tool" OR "AI Agent" OR "coding agent" OR "voice AI" OR "video generation" OR "MCP server" OR "open-source AI" OR "developer tool") (GitHub OR "github.com" OR "just launched" OR "released" OR "open source" OR "tool")';

// 轨道三（EN）：顶尖实验室基础大模型与多模态重磅突破
const DEFAULT_TRACK_3_QUERY = '(OpenAI OR Anthropic OR "DeepMind" OR DeepSeek OR Qwen OR "Claude" OR "Sora" OR "Veo" OR "Kling" OR "Wan" OR "MiniMax" OR Grok OR Mistral) (model OR release OR weights OR "open source" OR benchmark OR "just dropped" OR paper)';

// 轨道四（ZH）：中文 Coding Agent 工作台、平替横评与开源工具推荐（负向词过滤广告/羊毛）
const DEFAULT_TRACK_4_QUERY = '("Claude Code" OR "Codex" OR "AI编程" OR "Cursor" OR "worktree" OR "工作台" OR "智能体") (开源 OR 平替 OR 对比 OR 实测 OR 发布 OR 神器 OR GitHub) -中转站 -返佣 -抽奖 -羊毛 -拼车';

// 轨道五（ZH）：中文新模型、多模态生成与本地部署硬核实战（负向词过滤广告/羊毛）
const DEFAULT_TRACK_5_QUERY = '("开源大模型" OR "新模型" OR "视频生成" OR "语音合成" OR "语音克隆" OR "本地部署" OR "Ollama" OR "MLX") (开源 OR 实测 OR 推荐 OR 发布 OR 体验) -中转站 -返佣 -抽奖 -羊毛 -拼车';

// 轨道六（EN）：本地端侧、硬件加速与量化推理生态
const DEFAULT_TRACK_6_QUERY = '("Local AI" OR "Ollama" OR "vLLM" OR "llama.cpp" OR "MLX" OR "SGLang" OR "GGUF" OR "local LLM" OR "ExLlamaV2") (release OR update OR performance OR tool OR GitHub OR benchmark)';

// 轨道七（EN）：独立黑客实操 Demo 与野路子工作流
const DEFAULT_TRACK_7_QUERY = '("built this" OR "weekend project" OR "demo" OR "showcase" OR "my new tool" OR "open sourced") ("AI" OR "Agent" OR "Claude Code" OR "Codex" OR "workflow") (GitHub OR "github.com" OR "try it" OR link)';

runSentinel({
  name: "AI 前沿工具、新模型与 Agent 八轨中英双语巡检哨兵 (X & GitHub)",
  defaultArchive: "/Users/user/素材/X/AIAgent前沿工具与情报汇总.md",
  defaultOut: "/Users/user/素材/X/ai-agent-latest",
  defaultLimit: 8,
  defaultType: "top",
  // 提取历史推文 ID 与 GitHub 仓库全名
  idExtractorRegex: /(?:https:\/\/(?:x|twitter)\.com\/[a-zA-Z0-9_]+\/status\/(\d+)|https:\/\/github\.com\/([a-zA-Z0-9_\-\.]+\/[a-zA-Z0-9_\-\.]+))/g,
  // 提取唯一标识
  idGetter: (item) => item.id || item.repo || item.url,
  // 八轨动态调度
  resolveTracks: (options) => [
    {
      name: "轨道一（英文）：Coding Agent 工作台与 Worktree 客户端",
      recipe: "recipes/x-source.mjs",
      args: {
        mode: "search",
        query: options.extra.track1 || DEFAULT_TRACK_1_QUERY,
        type: options.type || "top",
        limit: options.limit
      }
    },
    {
      name: "轨道二（英文）：全球 AI 生产力工具与多模态生成利器",
      recipe: "recipes/x-source.mjs",
      args: {
        mode: "search",
        query: options.extra.track2 || DEFAULT_TRACK_2_QUERY,
        type: options.type || "top",
        limit: options.limit
      }
    },
    {
      name: "轨道三（英文）：顶尖机构基础大模型与前沿多模态突破",
      recipe: "recipes/x-source.mjs",
      args: {
        mode: "search",
        query: options.extra.track3 || DEFAULT_TRACK_3_QUERY,
        type: options.type || "top",
        limit: options.limit
      }
    },
    {
      name: "轨道四（中文）：Coding Agent 工作台、平替横评与开源推荐",
      recipe: "recipes/x-source.mjs",
      args: {
        mode: "search",
        query: options.extra.track4 || DEFAULT_TRACK_4_QUERY,
        type: options.type || "top",
        limit: options.limit
      }
    },
    {
      name: "轨道五（中文）：新模型测评、多模态与本地部署实战",
      recipe: "recipes/x-source.mjs",
      args: {
        mode: "search",
        query: options.extra.track5 || DEFAULT_TRACK_5_QUERY,
        type: options.type || "top",
        limit: options.limit
      }
    },
    {
      name: "轨道六（英文）：本地端侧、私有化部署与推理加速生态",
      recipe: "recipes/x-source.mjs",
      args: {
        mode: "search",
        query: options.extra.track6 || DEFAULT_TRACK_6_QUERY,
        type: options.type || "top",
        limit: options.limit
      }
    },
    {
      name: "轨道七（英文）：独立黑客实操 Demo 与野路子工作流",
      recipe: "recipes/x-source.mjs",
      args: {
        mode: "search",
        query: options.extra.track7 || DEFAULT_TRACK_7_QUERY,
        type: options.type || "top",
        limit: options.limit
      }
    },
    {
      name: "轨道八：GitHub Trending 今日全球星标飙升榜",
      recipe: "recipes/github-source.mjs",
      args: {
        mode: "trending",
        since: "daily",
        limit: Math.max(options.limit || 8, 20),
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
