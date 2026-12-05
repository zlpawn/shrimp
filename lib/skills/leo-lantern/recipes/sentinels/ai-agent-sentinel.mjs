#!/usr/bin/env node

/**
 * AI 前沿资讯、新模型与开发工具多源联合哨兵（顶层编排）
 *
 * 串行调度两个独立原子哨兵，合并去重后统一落盘：
 * 1. x-agent-sentinel.mjs (X 社交前哨 + GitHub Trending)
 * 2. linuxdo-sentinel.mjs --mode tech (LINUX DO 前沿快讯 + 开发调优)
 */

import { runOrchestrator } from "./lib/orchestrator-base.mjs";

runOrchestrator({
  name: "AI 前沿资讯、新模型与开发工具多源联合哨兵 (X + GitHub + LINUX DO)",
  defaultArchive: "/Users/user/素材/X/AIAgent前沿工具与情报汇总.md",
  defaultOut: "/Users/user/素材/X/ai-agent-latest",
  defaultLimit: 8,
  defaultType: "top",
  children: [
    {
      key: "x",
      name: "X & GitHub 前沿工具哨兵",
      script: "recipes/sentinels/x-agent-sentinel.mjs",
      platform: "x"
    },
    {
      key: "linuxdo",
      name: "LINUX DO 前沿快讯与开发调优哨兵",
      script: "recipes/sentinels/linuxdo-sentinel.mjs",
      platform: "linux.do",
      extraArgs: ["--mode", "tech"]
    }
  ]
}).catch((err) => {
  console.error("❌ [ai-agent-sentinel] 执行出错:", err);
  process.exit(1);
});
