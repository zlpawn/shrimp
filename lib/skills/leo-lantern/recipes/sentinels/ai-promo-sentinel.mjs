#!/usr/bin/env node

/**
 * AI 羊毛与官方福利多源联合哨兵（顶层编排）
 *
 * 串行调度两个独立原子哨兵，合并去重后统一落盘：
 * 1. x-promo-sentinel.mjs (X 平台四轨羊毛促销与公益站)
 * 2. linuxdo-sentinel.mjs --mode promo (LINUX DO 福利羊毛板块)
 */

import { runOrchestrator } from "./lib/orchestrator-base.mjs";

runOrchestrator({
  name: "AI 羊毛与官方福利多源联合哨兵 (X + LINUX DO)",
  defaultArchive: "/Users/user/素材/X/AI羊毛监控汇总.md",
  defaultOut: "/Users/user/素材/X/ai-promo-latest",
  defaultLimit: 8,
  defaultType: "latest",
  children: [
    {
      key: "x",
      name: "X AI 羊毛与促销哨兵",
      script: "recipes/sentinels/x-promo-sentinel.mjs",
      platform: "x"
    },
    {
      key: "linuxdo",
      name: "LINUX DO 福利羊毛哨兵",
      script: "recipes/sentinels/linuxdo-sentinel.mjs",
      platform: "linux.do",
      extraArgs: ["--mode", "promo"]
    }
  ]
}).catch((err) => {
  console.error("❌ [ai-promo-sentinel] 执行出错:", err);
  process.exit(1);
});
