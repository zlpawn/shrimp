---
name: leo-diagram-router
description: Use when the user wants to create technical diagrams, architecture diagrams, flowcharts, sequence diagrams, ER/database schemas, data visualizations, timelines, or redraw/beautify existing .drawio, Mermaid, .excalidraw, or PlantUML diagrams. Guides unclear requests with a compact numbered menu (purpose, delivery format, visual style, source material), routes high-precision vector HTML/SVG diagrams to diagram-design (with geometry verification and uv-bridged PNG/PDF export), generates clean Mermaid/PlantUML/Excalidraw/draw.io source files when requested, and archives deliverables to ~/素材/diagram/.
---

# Leo Diagram Router（智能图表路由、质检与归档中枢）

## 📖 核心定位

`leo-diagram-router` 是面向工程制图、业务流程、系统架构与定量数据可视化的**独立引导式路由与归档中枢**（不涉及 AI 位图生图，专注确定性、零错字、拓扑严谨的结构化图表）：

1. **交互式需求导航**：需求模糊时，用精简编号菜单帮用户快速拍板 **表达目的、交付形态、视觉皮肤、输入素材**；需求已明确时跳过菜单直出。
2. **智能分流与主力调度**：
   - **出版级矢量图表 / 旧图美学重绘** → 主力路由至 **`diagram-design`**（54 种视觉类型 + 9 种语义模式 + 正交连线与几何门禁）；
   - **文档原生源码图（Markdown / Git 友好）** → 输出规范的 **Mermaid / PlantUML**；
   - **白板 / 桌面端可拖拽源文件** → 输出标准的 **`.excalidraw` / `.drawio`**。
3. **动态探测与 JIT 安装**：运行时探测 `diagram-design` 及本地 Python / `uv` / Playwright 就绪状态；缺失时提供开源来源与安装命令引导，用户拒绝安装则走内置兜底模板。
4. **质量门禁与兼容桥接**：路由到 `diagram-design` 时强制串联 `self_check.py` 与 `verify_geometry.py` 自检，并在需要 PNG/PDF 导出时用 `uv` 隔离桥接 Python >= 3.10 + Playwright，避免污染或受限于系统自带 Python。
5. **统一记忆与分层归档**：通过 `scripts/config.mjs` 持久化偏好与输出路径，默认归档至 `~/素材/diagram/<图表大类>/YYYY-MM-DD/<主题>_<类型>_<时间戳>.<ext>`。

**非目标**：不负责 AI 艺术海报/手绘插画位图生成；不重复实现 `diagram-design` 的 54 份类型规范，交接时直接读取其官方参考文件。

---

## 🧭 工作流概览 (Workflow Pipeline)

```mermaid
flowchart TD
    A["用户提出制图 / 梳理代码 / 旧图重绘需求"] --> B{"意图与交付形态是否已明确？"}
    B -- "否（模糊需求 / 调用 /leo-diagram-router）" --> C["展示精简导航卡片（仅问缺失维度）"]
    C --> A
    B -- "是（或用户委托直出）" --> D["Step 1: 匹配图表大类、视觉类型与交付形态"]
    D --> E{"Step 2: 目标引擎分流"}
    E -- "②B Mermaid / PlantUML 源码" --> F["按 references/fallback-guide.md 生成纯文本源码"]
    E -- "②C .excalidraw / .drawio 源文件" --> G["按 references/fallback-guide.md 生成可编辑源文件"]
    E -- "②A 出版级 HTML/SVG 或 ②D 旧图重绘" --> H["Step 3: 运行 node scripts/probe.mjs 探测环境"]
    H -- "已安装 diagram-design" --> I["Step 4: 交接 diagram-design（含中文适配 + 几何门禁）"]
    H -- "未安装 diagram-design" --> J["Step 5: 输出 JIT 安装卡片询问用户"]
    J -- "同意安装" --> K["执行安装并验证 → 进入 Step 4"]
    J -- "暂不安装 / 直接出" --> L["按 references/fallback-guide.md 内置 HTML+SVG 兜底"]
    F --> M["Step 6: 归档至 ~/素材/diagram/ 并交付可点击链接"]
    G --> M
    I --> M
    L --> M
```

---

## 💡 方案导航（需求引导）

### 触发条件（任一）
- 用户仅输入 `/leo-diagram-router` 或泛请求（如“帮我画张图”、“梳理一下这个架构”），未明确图表类型或交付形式；
- 用户提供了代码库/文章，但未说明需要 **HTML/SVG 成图**、**Markdown 内嵌 Mermaid** 还是 **可拖拽源文件**。

### 规则
- **已明确维度不再重复询问**，导航卡只保留未确定项；
- 若用户明确表示“**你定 / 直接画**”进入委托模式，取默认推荐：**① 按内容推断最匹配视觉类型、②A `diagram-design`（HTML+SVG）、③A 极简编辑浅色、④ 按当前输入/代码库解析**，并在交付时简述所做假设；
- 若用户直接给出 `.drawio` / `.mmd` / `.excalidraw` / `.puml` 文件并要求“美化/重绘/转换”，跳过导航卡，直接锁定 **②D → `diagram-design` 导入重绘流程**。

### 导航卡片模板

```markdown
📐 **Leo Diagram Router · 制图方案导航**
请按编号回复（例如 `1A 2A 3A 4B`），已说明的维度可跳过：

① 图表目的（详细 54 种类型见内置目录）
  A 系统与架构（架构图、演进对比 Delta、部署拓扑、依赖图）
  B 流程与交互（流程图、时序图、状态机、泳道图、服务蓝图）
  C 数据与模型（ER 图、物理库表 Schema、UML 类图、数据流、包结构）
  D 规划与决策（甘特图、时间线、Git 分支图、象限图、鱼骨图、Wardley Map）
  E 定量可视化（柱状/瀑布/折线/雷达/桑基/热力/树图/散点/单元网格）
  F 拆解与层级（层次堆叠、树状/组织架构、嵌套范围、轴测爆炸图/平面图）

② 交付形态（决定后续如何阅读与修改）
  A 出版级精排图表（单文件 HTML + 内联 SVG，可按需导出 PNG/SVG/PDF）→ 推荐
  B 文档源码图（Mermaid / PlantUML，直接贴进 Markdown 且方便 Git Diff）
  C 白板可拖拽源文件（.excalidraw / .drawio，方便后续手动拖拽调整）
  D 已有旧图美化重绘（导入 .drawio / .mmd / .excalidraw / .puml 升级）

③ 视觉风格（仅 ②A / ②D 需要）
  A 极简编辑浅色（默认暖白纸底 + 珊瑚重点高亮）
  B 暗黑高对比（深色文档 / 幻灯片汇报）
  C 长文专题版（full：主图 + 摘要卡片）
  D 终端极客风（terminal：CLI 窗口风格）
  E 品牌定制 / 沿用已保存 Profile（或直接沿用目标项目 .diagram-design）

④ 素材来源
  A 我直接描述需求   B 请读取当前代码库/文档自动梳理   C 我提供旧图文件重绘
```

---

## 🗂️ Step 1 & 2: 路由矩阵与类型速查

### 交付形态路由表

| 交付形态 | 目标引擎 / 规范 | 核心优势 | 适用场景 |
| :--- | :--- | :--- | :--- |
| **②A 出版级 HTML+SVG** | **`diagram-design`** | 54 种专精版式、4px 网格对齐、正交连线与防遮挡校验 | 技术方案评审、架构沉淀、汇报配图、长文插图 |
| **②D 旧图导入重绘** | **`diagram-design`** | 提取语义拓扑后弃用丑陋坐标，按设计系统重绘 | 将凌乱的 Mermaid / draw.io / Excalidraw 升级为出版级图表 |
| **②B 文档纯文本源码** | 内置 `Mermaid / PlantUML` | 零依赖、可直接嵌入 README / PR / Wiki | 日常开发文档、需求评审内嵌图 |
| **②C 白板/桌面源文件** | 内置 `.excalidraw / .drawio` | 可在 Excalidraw / draw.io 中自由拖拽手改 | 团队脑暴白板、需人工反复微调的草图 |
| **目标缺失且拒装** | 内置 `HTML+SVG` 兜底 | 无需外部 Skill 立即可用 | 离线或精简环境快速出图 |

在确定 ②A / ②D 后，**先读取 [`references/types-catalog.md`](references/types-catalog.md)** 精确匹配 **语义模式（9 种）** 与 **视觉类型（54 种）**，避免将状态机画成普通流程图、或把架构演进对比画成两张孤立静态图。

---

## ⚡ Step 3: 运行期动态探测 (Runtime Detection)

路由到 `diagram-design` 时，执行以下探测（或直接运行 `node scripts/probe.mjs`）：

1. 检查上下文 `Available skills:` 是否包含 `diagram-design`；
2. 检查标准安装路径是否存在 `SKILL.md`：
   - macOS / Linux：`~/.agents/skills/diagram-design/SKILL.md`、`~/.gemini/config/skills/diagram-design/SKILL.md`
   - Windows：`%USERPROFILE%\.agents\skills\diagram-design\SKILL.md`
   - 当前工作区：`./lib/skills/diagram-design/SKILL.md` 或 `./.agents/skills/diagram-design/SKILL.md`
3. 同步探测 Python 版本、`uv` 与 `playwright` 可用性（供后续 PNG/PDF 导出判断）。

- **已安装**：记录 `diagram-design` 根路径，进入 **Step 4**。
- **未安装**：进入 **Step 5 JIT 安装引导**。

---

## 🤝 Step 4: `diagram-design` 交接与强化规范

调用 `diagram-design` 时，**必须完整读取其 `SKILL.md` 与对应 `references/type-*.md`**，并叠加以下 Router 级保障：

1. **透传已选参数，避免二次打断**：
   - 将已确认的视觉类型、风格变体（`light` / `dark` / `full` / `terminal`）、输出尺寸（如 `doc-inline` / `slide-16x9`）与内容范围直接传递给后续执行；
   - 若用户在本 Router 中已选定视觉风格（如 ③A~D），且工作区没有 `.diagram-design` 配置文件，**视为用户已显式确认皮肤选择**，不再在同一次对话中重复触发默认样式确认；若用户选 ③E 品牌定制，则严格按 `diagram-design` 的 `references/onboarding.md` 与 `references/profiles.md` 执行。
2. **中文化排版与防截断强化**：
   - 节点名称、子标签、箭头标注使用中文或中英混排时，遵守 `diagram-design` 的字体回退规范（[style-guide.md](../../.agents/skills/diagram-design/references/style-guide.md) 或其安装目录下的 `references/style-guide.md`），并适当放宽标签遮罩 `rect` 宽度以防止 CJK 字符左右贴边；
   - 严格守住复杂度预算（单图默认 ≤ 9 节点、≤ 12 条连线、≤ 2 个强调色焦点），超限则主动拆分为「总览图 + 细化图」。
3. **旧图导入重绘守则（②D）**：
   - 使用 `diagram-design` 自带的提取脚本（`drawio_extract.py` / `mermaid_extract.py` / `excalidraw_extract.py` / `plantuml_extract.py`）先提取语义结构；
   - 交付时**必须输出保真度说明（Fidelity Ledger）**：明确列出保留、合并、简化的节点与边，绝不静默丢弃组件。
4. **强制几何与无障碍自检（不可跳过）**：
   生成 `.html` 后，在 `diagram-design` 安装目录下执行：
   ```bash
   python3 scripts/self_check.py "<output_html_path>"
   python3 scripts/verify_geometry.py "<output_html_path>"
   ```
   若任一脚本报错，必须按提示坐标修复后再重新校验，直至两者均零报错通过。
5. **导出 PNG / SVG / PDF 的环境桥接**：
   - 仅在用户要求导出位图/PDF/纯 SVG（或需要视觉渲染检查）时执行导出；
   - **SVG 导出**：可直接运行 `python3 scripts/export_svg.py <html_file> <out.svg>`；
   - **PNG / PDF 导出（依赖 Playwright 与 Python >= 3.10）**：
     - 先看 `probe.mjs` 结果；若当前默认 `python3` 版本低于 `3.10` 或缺少 `playwright` 模块，**严禁使用 `pip install` 污染全局**，优先检测并使用 `uv` 临时环境执行：
       ```bash
       uv run --python 3.12 --with playwright python scripts/export_png.py "<html_file>" "<out.png>" 2
       ```
     - 若环境中既无 `playwright` 也没有已安装的 Chromium 浏览器缓存导致导出失败，如实向用户报告“HTML/SVG 与自动化几何校验已全部通过，PNG 导出需先安装 Playwright Chromium 浏览器”，不伪造视觉检查结论。

---

## 📦 Step 5: 缺失技能引导与内置兜底

### 5.1 JIT 安装引导模板（当 `diagram-design` 未安装时）

```text
💡 **方案推荐**：您的制图需求最适合由 **【diagram-design】** 完成（支持 54 种工程与数据图表、6 条正交连线与防遮挡几何校验、以及 .drawio / Mermaid / Excalidraw / PlantUML 语义重绘）。

当前检测到您的环境中尚未安装该技能：
* **开源地址**：https://github.com/cathrynlavery/diagram-design
* **标准命令**：`npx skills add cathrynlavery/diagram-design -g`

**请问是否需要我帮您安装？**
* 回复 **“安装”**：我将为您执行全局安装并在完成后直接生成图表；
* 回复 **“直接出”**：我将立即使用内置兜底引擎为您生成（高质量单文件 HTML+SVG 或 Mermaid）。
```

用户确认“安装”后，执行安装命令并验证 `SKILL.md` 就绪，随后直接携带已确认维度进入 **Step 4**，无需用户重复描述需求。

### 5.2 内置兜底规范（`built-in-fallback`）

当用户选择 ②B（Mermaid/PlantUML）、②C（`.excalidraw`/`.drawio`），或拒绝安装 `diagram-design` 选择“直接出”时，读取 [`references/fallback-guide.md`](references/fallback-guide.md) 按对应格式规范生成产物。

---

## 💾 Step 6: 记忆配置与标准归档交付

遵循 Shrimp 生态统一归档规范（对齐 `leo-imagine-router` 与 `leo-md-router`）：

- **持久化配置文件**：`~/.shrimp/skills/leo-diagram-router/config.json`
- **默认输出根目录**：`~/素材/diagram`（若用户显式指定 `--dir` / 输出路径，立即采用并通过 `node scripts/config.mjs set --dir "<path>"` 回写记忆；若用户指定保存到当前项目文档目录如 `./docs/diagrams/`，则按用户当前工程要求写入而不强制覆盖全局默认，并在交付时说明）
- **两级分层归档路径**：
  ```text
  <output_dir>/<图表大类>/YYYY-MM-DD/<主题>_<类型>_<时间戳>.<ext>
  ```
  - 推荐 `<图表大类>` 目录名：`系统架构`、`流程与交互`、`数据与模型`、`规划与决策`、`定量可视化`、`拆解与层级`、`旧图重绘`
  - 示例：`~/素材/diagram/系统架构/2026-12-03/支付网关重构_architecture-delta_20261203_180512.html`
- **路径解析工具**：
  ```bash
  node scripts/config.mjs resolve --cat "<图表大类>" --topic "<主题>" --type "<类型>" --ext html
  ```
- **交付清单（每次必须包含）**：
  1. 产物的可点击 `file://` 链接（HTML 主文件，以及按需导出的 `.svg` / `.png` / `.pdf` / `.mmd` / `.excalidraw` / `.drawio`）；
  2. 本次选用的 **路由引擎 / 视觉类型 / 语义模式（如有）**；
  3. **校验状态**：`self_check.py` 与 `verify_geometry.py` 的真实运行结果（如走兜底或未做视觉截图则如实说明）；
  4. **保真度或假设说明**：旧图导入时的合并/删减明细，或委托模式下的默认假设；
  5. 若输出为 `.html`，附一句提示：*“可在浏览器直接打开预览与打印；如需 PNG/SVG/PDF 导出或品牌换肤，直接告知即可。”*
