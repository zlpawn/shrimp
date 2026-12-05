# Leo Lantern 垂直业务哨兵开发体系 (Sentinels Architecture)

本目录为 `leo-lantern` 技能的**上层业务哨兵专区（Vertical Sentinels）**。用于承载各类面向特定业务、周期性巡检（Sidecar / Cron）或事件触发的情报监控脚本。

## 架构分层

```text
leo-lantern/
├── scripts/cli/                     # 1. 最底层：CDP 原生浏览器原子操作 (goto, click, eval, cookies...)
├── recipes/                         # 2. 中间层：通用平台事实采集与发布配方 (x-source, linuxdo-source, github-source...)
└── recipes/sentinels/               # 3. 顶层：垂直业务巡检哨兵体系 (Sentinels)
    ├── lib/
    │   ├── sentinel-base.mjs        # 原子哨兵通用基底（状态对比、跨轨去重、静默控制、标准产物）
    │   └── orchestrator-base.mjs    # 顶层编排器基底（串行调度多原子哨兵、防抢窗口、故障隔离、聚合落盘）
    ├── x-promo-sentinel.mjs         # 原子哨兵：X AI 羊毛与官方促销
    ├── x-agent-sentinel.mjs         # 原子哨兵：X + GitHub 前沿 AI 工具与新模型
    ├── linuxdo-sentinel.mjs         # 原子哨兵：LINUX DO（tech: news+develop / promo: welfare）
    ├── ai-agent-sentinel.mjs        # 顶层编排：前沿 AI 资讯联合哨兵 (x-agent + linuxdo tech)
    ├── ai-promo-sentinel.mjs        # 顶层编排：AI 福利羊毛联合哨兵 (x-promo + linuxdo promo)
    └── README.md                    # 本开发与扩展规范
```

---

## 哨兵核心生命周期

所有基于 `sentinel-base.mjs` 构建的哨兵自动具备以下标准闭环：

```mermaid
flowchart LR
    Init["1. 初始化与参数解析\n(parseSentinelArgs)"] --> Archive["2. 历史对比档案解析\n(提取存量 ID/URL)"]
    Archive --> Dispatch["3. 多轨/多源并行调度\n(调用平台通用 Recipe)"]
    Dispatch --> Dedup["4. 跨轨与存量去重\n(清洗出真正全新候选)"]
    Dedup --> Output["5. 标准产物落盘\n(帖子事实.json / .md)"]
    Output --> Decision{"是否有新候选？"}
    Decision -- "是" --> Notify["通知下游 Agent 分析"]
    Decision -- "否" --> Silent["优雅静默退出 (零噪音)"]
```

---

## 如何接入一个全新的垂直哨兵？（3 步极速模板）

只需在 `recipes/sentinels/` 下新建一个脚本（如 `github-ai-sentinel.mjs`），借助 `runSentinel` 声明业务逻辑即可，无需编写复杂的去重与文件操作：

```javascript
#!/usr/bin/env node
import { runSentinel } from "./lib/sentinel-base.mjs";

runSentinel({
  name: "GitHub Trending AI 新星项目哨兵",
  defaultArchive: "/Users/user/素材/GitHub/AI趋势汇总.md",
  defaultOut: "/Users/user/素材/GitHub/trending-latest",
  defaultLimit: 10,
  
  // 1. 历史档案去重正则（提取已收录的 GitHub 仓库全名）
  idExtractorRegex: /https:\/\/github\.com\/([a-zA-Z0-9_\-\.]+\/[a-zA-Z0-9_\-\.]+)/g,
  
  // 2. 采集项唯一标识提取
  idGetter: (item) => item.repoName || item.url,
  
  // 3. 声明本次巡检要跑的轨道/平台
  resolveTracks: (options) => [
    {
      name: "Python 热门 AI 库",
      recipe: "recipes/github-source.mjs",
      args: { mode: "trending", language: "python", limit: options.limit }
    },
    {
      name: "TypeScript 智能体项目",
      recipe: "recipes/github-source.mjs",
      args: { mode: "trending", language: "typescript", limit: options.limit }
    }
  ]
}).catch(console.error);
```

---

## 标准命令行参数支持

每个哨兵脚本默认自动继承以下标准 CLI 参数：

| 参数 | 简写 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `--archive` | `-a` | 哨兵定义默认值 | 历史对比档案路径，用于增量去重 |
| `--limit` | `-n` | `8` | 单轨抓取数量上限 |
| `--out` | `-o` | 哨兵定义默认值 | 产物目录（输出 `帖子事实.json` 与 `.md`） |
| `--skip-media` | - | `true` | 是否跳过大文件多媒体下载以提升巡检速度 |
| `--json` | - | `false` | 终端是否仅输出结构化 JSON 元数据 |
| `--type` | `-t` | `latest` | 搜索流模式（`latest` 或 `top`） |

---

## 下游 Agent 质量把关原则（必读）

哨兵脚本层只做「多源事实抓取 + 存量 ID/URL 去重」，不替代语义真伪判断。下游 Agent 在消费 `帖子事实.json` 准备归档时，必须遵守：

1. **拒绝无出处传闻**：无官方链接、无明确入口或无完整可复现路径的“网传/听说”线索一律剔除，不以「待核验」入库。
2. **高价值/大额福利先核实后入库**：涉及官方大额折扣、限时白嫖等异常福利，先检索官方定价/公告或平台页面交叉验证真伪。
3. **严格拦截噪音与高危信息**：剔除钓鱼引流、号商代充、商业硬广、机场分享、一次性失效共享 Key 及非目标领域水贴；全部候选均未过审时严格保持静默。
4. **AI 羊毛专项细则**：详见 [x-promo-sentinel.md](../../references/recipes/sentinels/x-promo-sentinel.md)。
