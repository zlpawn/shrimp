# Leo Diagram Router

面向架构图、流程图、时序图、数据可视化与旧图重绘的独立智能图表路由器、质量门禁与归档中枢。

## 核心特性

1. **独立且纯粹的图表中心**：专注确定性、零错字、拓扑严谨的结构化制图（不混合 AI 位图生图）。
2. **引导式 4 维度导航**：需求不明确时提供精简编号菜单（目的 / 交付形态 / 视觉皮肤 / 素材来源），需求明确时直接跳过并出图。
3. **主力引擎深度整合（`diagram-design`）**：
   - 覆盖 54 种视觉类型与 9 种语义模式；
   - 强制串联 `self_check.py` + `verify_geometry.py` 消除文字遮罩遮挡与连线穿盒；
   - 支持 `.drawio` / Mermaid / `.excalidraw` / `.puml` 语义提取与出版级重绘；
   - 导出 PNG/PDF 时支持自动通过 `uv` 隔离桥接 Python `>=3.10` 与 Playwright。
4. **多格式原生交付**：除出版级 HTML+SVG 外，支持直接输出可嵌入文档的 Mermaid / PlantUML，或可拖拽编辑的 `.excalidraw` / `.drawio` 源文件。
5. **统一分层归档**：默认记忆配置位于 `~/.shrimp/skills/leo-diagram-router/config.json`，产物归档至 `~/素材/diagram/<图表大类>/YYYY-MM-DD/`。

## 目录结构

```text
leo-diagram-router/
├── SKILL.md                     # Agent 技能主规范与路由流水线
├── README.md                    # 本说明文档
├── package.json                 # 技能元数据与 npm scripts
├── references/
│   ├── types-catalog.md         # 54 种视觉类型 + 9 种语义模式中文路由字典
│   └── fallback-guide.md        # Mermaid / PlantUML / Excalidraw / draw.io / HTML+SVG 兜底规范
└── scripts/
    ├── config.mjs               # 记忆配置与 ~/素材/diagram/ 分层路径解析器
    └── probe.mjs                # 下游技能与 Python/uv/Playwright 运行环境探测器
```

## 常用 CLI 命令

在技能目录下执行：

```bash
# 探测 diagram-design 安装状态及本地 Python / uv / Playwright 环境
npm run probe
npm run probe:json

# 查看当前存储与偏好配置
node scripts/config.mjs get

# 修改默认归档根目录或默认皮肤/格式
node scripts/config.mjs set --dir "~/素材/diagram" --variant light --format html

# 预览目标归档目录与语义文件名
node scripts/config.mjs resolve --cat "系统架构" --topic "网关改造" --type "architecture-delta" --ext html
```
