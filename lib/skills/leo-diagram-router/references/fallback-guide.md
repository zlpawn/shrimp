# 源码交付与内置兜底规范（Fallback & Source Guide）

当用户选择 **②B（Mermaid / PlantUML 源码）**、**②C（`.excalidraw` / `.drawio` 可编辑源文件）**，或环境未安装 `diagram-design` 且用户选择“直接出”时，按本文件规范生成。

---

## 1. ②B：文档纯文本源码（Mermaid / PlantUML）

### Mermaid 最佳实践
1. **语法版本兼容**：优先使用通用性最高的语法（`flowchart TD/LR`、`sequenceDiagram`、`stateDiagram-v2`、`erDiagram`、`gantt`、`classDiagram`、`gitGraph`），避免实验性或冷门渲染器不支持的语法；
2. **中文标签加双引号**：节点文本含空格、括号、冒号、斜杠或中文标点时，一律用双引号包裹，如 `A["API 网关 (Nginx)"]`；
3. **控制单图密度**：超过 12 个节点时优先用 `subgraph` 分域或拆分为多张图；
4. **交付方式**：
   - 按 `scripts/config.mjs resolve` 落盘为 `.mmd` 文件（如 `支付网关_flowchart_20261203.mmd`）；
   - 同时在回复正文中附上完整 ```mermaid 代码块，方便用户直接复制或预览。

### PlantUML 最佳实践（用户明确指定时使用）
1. 必须包含 `@startuml` 与 `@enduml`；
2. 明确 `!theme plain` 或简洁皮肤参数（`skinparam shadowing false`、`skinparam roundcorner 8`），避免默认渐变黄底红框；
3. 落盘为 `.puml` 文件并在回复附上 ```plantuml 代码块。

---

## 2. ②C：白板与桌面端可编辑源文件（Excalidraw / draw.io）

### Excalidraw (`.excalidraw`) 生成规范
生成合法的 Excalidraw v2 JSON 文件（可直接拖入 https://excalidraw.com 或本地 Excalidraw 插件打开二次拖拽编辑）：

```json
{
  "type": "excalidraw",
  "version": 2,
  "source": "https://excalidraw.com",
  "elements": [
    {
      "id": "node-1",
      "type": "rectangle",
      "x": 100,
      "y": 100,
      "width": 180,
      "height": 72,
      "angle": 0,
      "strokeColor": "#2d3142",
      "backgroundColor": "#ffffff",
      "fillStyle": "solid",
      "strokeWidth": 2,
      "strokeStyle": "solid",
      "roughness": 1,
      "opacity": 100,
      "roundness": { "type": 3 },
      "boundElements": [{ "id": "node-1-text", "type": "text" }],
      "seed": 101,
      "version": 1,
      "isDeleted": false
    },
    {
      "id": "node-1-text",
      "type": "text",
      "x": 116,
      "y": 124,
      "width": 148,
      "height": 25,
      "text": "API 网关",
      "fontSize": 18,
      "fontFamily": 1,
      "textAlign": "center",
      "verticalAlign": "middle",
      "containerId": "node-1",
      "originalText": "API 网关",
      "strokeColor": "#2d3142",
      "seed": 102,
      "version": 1,
      "isDeleted": false
    }
  ],
  "appState": {
    "gridSize": 20,
    "viewBackgroundColor": "#f5f5f5"
  },
  "files": {}
}
```

**关键对齐规则**：
- 每个带文字的矩形/椭圆必须成对建立 `boundElements` 与 `containerId` 双向绑定，确保用户在 Excalidraw 里拖动盒子时文字跟随移动；
- 每条连线（`type: "arrow"`）尽量配置 `startBinding` / `endBinding`（`elementId` + `focus: 0` + `gap: 8`）并在两端节点的 `boundElements` 中登记该箭头 `id`；
- 节点间距至少留出 `80px–120px` 给箭头和文字标签，禁止重叠。

### draw.io (`.drawio`) 生成规范
生成标准 uncompressed `mxfile` XML（可用桌面版 draw.io / VS Code Draw.io Integration / diagrams.net 直接打开编辑）：

- 外层结构：`<mxfile host="app.diagrams.net"><diagram id="diagram-1" name="Page-1"><mxGraphModel dx="1200" dy="800" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="1169" pageHeight="827"><root><mxCell id="0"/><mxCell id="1" parent="0"/> ... </root></mxGraphModel></diagram></mxfile>`
- 节点与连线一律使用 `rounded=1;whiteSpace=wrap;html=1;` 与 `edgeStyle=orthogonalEdgeStyle;rounded=1;orthogonalLoop=1;jettySize=auto;html=1;` 保证正交拐角与自动换行；
- XML 文本中的 `<`、`>`、`&`、`"` 必须正确转义；
- 保存为 `.drawio` 文件，并在交付时提示可直接在 draw.io / VS Code 中打开拖曳修改。

---

## 3. 内置 HTML+SVG 兜底规范（未安装 `diagram-design` 时）

当环境缺少 `diagram-design` 且用户选择“直接出”时，按以下极简高质感标准生成单文件 `.html`：

1. **单文件自包含**：内联 CSS + 内联 `<svg viewBox="0 0 W H">`，不依赖外部 JS 或图片资源；
2. **编辑风克制配色**：
   - 浅色底 `#f5f5f5`、容器底 `#ececec`、主墨色 `#2d3142`、次级线条 `#4f5d75`、焦点强调色 `#bf4520`（每图最多 1~2 处）；
   - 禁止霓虹紫/青赛博暗黑发光、禁止 `box-shadow` 滥用。
3. **几何与连线底线**：
   - SVG 包裹在 `overflow-x: auto` 容器中，设 `min-width` 等于 `viewBox` 宽度；
   - 绘制顺序严格为：`背景 → 分域框 → 连线 → 遮罩标签 → 节点盒`；
   - 仅使用正交折线（`L` 或 `Q` 圆角），箭头文字下方垫与底色同色的 `<rect>` 遮罩，避免穿线干扰阅读；
   - `<svg>` 带 `role="img"`、`aria-labelledby`，首子节点放 `<title>` 与 `<desc>`。
4. **交付透明说明**：告知用户“当前由 `leo-diagram-router` 内置兜底模板生成；如需 54 种完整版式与严格几何自动校验，可随时回复安装 `diagram-design`”。
