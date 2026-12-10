# 内置风格：科技蓝产研风（`tech-blue-enterprise`）

面向企业级产研汇报、年度述职、技术架构评审、项目复盘与业务方案的**高密度、强层级、原生可编辑（✅ WPS / PowerPoint）** PPTX 设计体系。以蓝白科技感与浅蓝分层卡片为核心，开箱即用，无需安装外部技能，亦支持按需挂载本机品牌 Logo 资产包。

---

## 1. 画布与设计原则

- **画布尺寸**：严格使用 **`13.33" × 7.50"`（16:9 宽屏）**。在 PptxGenJS 中使用 `pptx.defineLayout({ name: "ENTERPRISE_16x9", width: 13.33, height: 7.5 }); pptx.layout = "ENTERPRISE_16x9";`（或 `LAYOUT_WIDE`），**禁止使用 `LAYOUT_16x9`**（其尺寸仅 `10" × 5.62"`，会导致所有坐标溢出）。
- **60-30-10 配色法则**：白色基底 60% + 蓝色层级系 30% + 数据/功能点缀色 10%。
- **去 AI 味规范**：
  - 禁止在标题下方添加装饰性下划线；
  - 禁止对文字做渐变填充；
  - 禁止混用体系外的随机蓝色；
  - 架构图用浅蓝背景色深浅分层，不用粗边框堆叠。

---

## 2. 配色体系（无 `#` 六位 Hex，直接用于 PptxGenJS）

### 主色（Brand Blue）

| 色值 | 常量名 | 用途 |
| --- | --- | --- |
| `0074FE` | `BRAND_BLUE` | 主色调、章节大色块、卡片标题文字、关键词高亮、进度条 |
| `2972F4` | `DEEP_BLUE` | 渐变起点、主实心标签、流程主节点、连接线 |
| `0055EF` | `GRADIENT_END` | 封面/结尾/标题栏蓝色渐变终点（`2972F4 → 0055EF`） |
| `00A3F5` | `BRIGHT_BLUE` | 目录偶数栏色块、次要标签、二级流程节点、分隔符 `/` |
| `0188FB` | `INTERACTIVE_BLUE` | 边框标签文字、小标徽章（如 `AI` 标记） |

### 浅蓝分层背景（由深到浅区分层级）

| 色值 | 常量名 | 用途 |
| --- | --- | --- |
| `DFEBFF` | `BLUE_BG_EMPHASIS` | 架构图核心层（如意图层/中枢层） |
| `E5EFFF` | `BLUE_BG_STANDARD` | **标准外层内容卡片底色**、双栏/三栏区块 |
| `E6F1FF` | `BLUE_BG_CARD` | 图库展示页卡片底色 |
| `E5F6FF` | `BLUE_BG_TAG` | 次级标签区、状态标签底色（如「已落地/检核」） |
| `E3F4FB` | `CYAN_BG_GATEWAY` | 架构图分发/网关层横条 |

### 中性色与数据点缀色

| 色值 | 常量名 | 用途 |
| --- | --- | --- |
| `0D0D0D` | `BLACK` | 标题、正文主文字（12pt 正文必须用此色） |
| `262626` / `333333` | `DARK_GRAY` / `MID_DARK` | 副标题、深色汇总横条底色 |
| `7F7F7F` | `MID_GRAY` | 10pt 说明文字、注释、待建设标签文字 |
| `F0F0F0` / `F2F2F2` | `CATEGORY_GRAY` / `VERY_LIGHT` | 左侧分类列、待建设标签底色 |
| `FFFFFF` | `WHITE` | 页面底色、内层白色卡片、深蓝底上的文字 |
| `E75200` | `ORANGE_DATA` | 关键数据指标高亮（如 `92%`、`↓40%`） |
| `0E2841` | `DATA_LABEL` | 数据指标标签（9pt Bold） |
| `FFE270` / `FFFF00` | `GOLD_NUM` / `YELLOW_METRIC` | 深色横条上的关键数字高亮 |
| `01C0B1` / `4CC2EE` | `TEAL_FUNC` / `SKY_BORDER` | 功能标签文字 / 边框标签描边 |

> 若用户同时指定 **③ Z1 公司品牌色**，可将主色 `BRAND_BLUE` / `DEEP_BLUE` / `GRADIENT_END` 替换为目标品牌主色及其深浅衍生色，其余中性色与卡片层级结构保持不变。

---

## 3. 字体与字号阶梯

- **默认字体族**：中文 `SimSun`（宋体，严谨产研风；也可按需切换 `Microsoft YaHei` / `PingFang SC`），西文与数字 `Arial`。
- **字重铁律**：**标题/编号/数据值加粗，12pt 正文严禁加粗**；关键词高亮只变色（`0074FE` 或 `E75200`），不改字重；中文严禁斜体。

| 层级 | 字号 | 字重 | 颜色 | 典型位置 |
| --- | --- | --- | --- | --- |
| 章节大编号 | 91pt | Bold | 半透明白（transparency 75） | 章节分隔页背景装饰 |
| 封面/章节主标题 | 44pt | Bold | `FFFFFF` | 封面页、章节分隔页 |
| 目录卡片编号 | 48pt | Bold | 半透明白 | 四栏目录卡片背景 |
| 顶栏页标题 | 20pt | Bold | `FFFFFF` | 内容页全宽渐变标题栏 |
| 数据结论行 / 副标题 | 18pt | Bold | `0D0D0D`（关键词 `0074FE`） | 数据页结论、章节子标题 |
| 卡片标题（含编号） | 14pt | Bold | `0074FE` | 外层浅蓝卡片顶部 |
| 正文 / 表格内容 | 12pt | Regular | `0D0D0D` | 内层白色卡片正文（可按内容量上调至 13–14pt） |
| 说明 / 脚注 | 10pt | Regular | `7F7F7F` | 辅助说明、页脚 |
| 标签 / 数据标签 | 9pt | Bold | `0188FB` / `0E2841` | Pill 标签、指标名 |

---

## 4. 间距、组件与 8 类页面模板

### 通用坐标基准

- 左右边距 `0.50"`，标准内容区宽度 `12.33"`（或 `12.15"`）；卡片间距 `0.25"`；页脚基线 `y = 6.87"`。
- **双栏**：每栏 `6.05"`（间距 `0.23"–0.26"`）；**三栏**：每栏 `3.88"`（间距 `0.23"`）；**五栏图库**：每栏 `2.30"–2.45"`（间距 `0.17"`）。
- **内容页顶部渐变标题栏**：**必须从 `x = 0.00, y = 0.00` 铺满全宽 `w = 13.33", h = 0.76"`**（不可留左右白边），使用程序生成的纯蓝渐变 PNG（`1333×76px`，`#2972F4 → #0055EF`，零水印），标题文字位于 `x = 0.50", y = 0.12", w = 11.0"`。内容区从 `y = 1.11"` 起排。

### 核心组件：双层嵌套内容卡片（`addContentCard`）

标题必须直接写在外层浅蓝底（`E5EFFF`）顶部，正文写在嵌套的内层白色卡片（`FFFFFF`）中；严禁把标题放进白色卡片或另做蓝色条。

```js
function addContentCard(slide, pptx, title, x, y, w, h, renderInner) {
  // 1. 外层浅蓝卡片
  slide.addShape(pptx.shapes.ROUNDED_RECTANGLE, {
    x, y, w, h, fill: { color: "E5EFFF" }, rectRadius: 0.08, line: { color: "E5EFFF" },
  });
  // 2. 标题在外层浅蓝区域顶部
  slide.addText(title, {
    x: x + 0.20, y: y + 0.16, w: w - 0.40, h: 0.36,
    fontFace: "SimSun", fontSize: 14, bold: true, color: "0074FE",
  });
  // 3. 内层白色卡片（外层 h 需 >= 标题区 0.62 + 内容高度 + 底部余量 0.16）
  const innerX = x + 0.13, innerY = y + 0.62, innerW = w - 0.26, innerH = h - 0.78;
  slide.addShape(pptx.shapes.ROUNDED_RECTANGLE, {
    x: innerX, y: innerY, w: innerW, h: innerH,
    fill: { color: "FFFFFF" }, rectRadius: 0.05, line: { color: "FFFFFF" },
  });
  if (renderInner) renderInner(innerX, innerY, innerW, innerH);
}
```

### 8 类标准版式速查

1. **封面页（Cover）**：蓝色渐变背景 `2972F4 → 0055EF`（后处理注入），左侧大标题 44pt 白色 + 汇报人/日期 18pt 白色；左上/右上为可选品牌 Logo/英文标识槽位。
2. **目录页（Contents）**：白底，左上 `目录 Contents`（20pt Bold）；中间四栏彩色圆角卡片（奇数 `0074FE` / 偶数 `00A3F5`），含 48pt 半透明编号 + 18pt 白色标题 + 12pt 说明 + 底部倒置白色等腰三角形（`ISOSCELES_TRIANGLE` + `flipV: true`）。
3. **章节分隔页（Section Divider）**：白底 + 中上部大蓝色矩形（`0074FE`, `x=0.50, y=0.61, w=12.33, h=4.30`），左侧 44pt 章节名 + 下方 18pt 子标题（`/` 用 `00A3F5`），右侧 91pt 半透明编号。
4. **内容通用页（Content）**：全宽渐变标题栏 + 单栏/双栏/三栏 `addContentCard` + 页脚基线。
5. **数据展示页（Data）**：顶部标题栏 + `y=1.12"` 18pt 数据结论行 + `y=1.58"` 12pt 说明行 + `y=2.02"` 原生 `addChart` / 浅蓝表头 `addTable`。
6. **图库展示页（Gallery）**：顶部标题栏 + 2–5 列 `E6F1FF` 浅蓝卡片（上标题 12pt Bold `0074FE` + 中间图片位）+ 底部 18pt 总结行。
7. **架构图页（Architecture）**：左侧灰色分类列 `F0F0F0`（宽 `1.18"`）+ 右侧多层浅蓝背景（`DFEBFF` / `E3F4FB` / `E5F6FF`）+ 边框标签（白底 `4CC2EE` 边、`0188FB` 9pt）+ 深色汇总横条（`333333` 底、白字 + `FFFF00` 数字）。
8. **结尾页（Ending）**：蓝色渐变背景 `2972F4 → 0055EF`（与封面呼应），居中白色大字 `THANK YOU` / 副标题（文本框宽度用绝对英寸值，宁宽勿窄）。

---

## 5. 两阶段出片流程（生成渐变标题栏 + PptxGenJS + python-pptx 渐变注入）

> PptxGenJS 原生不支持幻灯片或形状渐变填充（`slide.background = { gradient }` 会静默失败变空白）。必须走**两阶段流程**：

1. **生成纯蓝渐变标题栏 PNG（无商标/无水印）**：用 Python Pillow 在构建目录动态生成 `title-bar-bg.png`（`1333×76px`，水平线性渐变 `#2972F4 → #0055EF`），供内容页 `addImage({ path: titleBarBg, x: 0, y: 0, w: 13.33, h: 0.76 })` 使用。
2. **PptxGenJS 生成原生 PPTX**：封面与结尾先设占位 `slide.background = { color: "FFFFFF" }`；正文、图表、表格、演讲备注（`addNotes`）全部原生写入；默认输出到 `~/.shrimp/skills/leo-ppt-router/output/`。
3. **python-pptx 后处理注入封面/结尾渐变 XML**（**必须先删旧 `<p:bg>` 再插入，否则白色背景会覆盖渐变**）：

```python
from lxml import etree
from pptx import Presentation
from pptx.oxml.ns import qn

prs = Presentation("output.pptx")
p_ns = "http://schemas.openxmlformats.org/presentationml/2006/main"
a_ns = "http://schemas.openxmlformats.org/drawingml/2006/main"

bg_xml = f'''<p:bg xmlns:p="{p_ns}" xmlns:a="{a_ns}">
  <p:bgPr>
    <a:gradFill>
      <a:gsLst>
        <a:gs pos="0"><a:srgbClr val="2972F4"/></a:gs>
        <a:gs pos="100000"><a:srgbClr val="0055EF"/></a:gs>
      </a:gsLst>
      <a:lin ang="0" scaled="0"/>
    </a:gradFill>
    <a:effectLst/>
  </p:bgPr>
</p:bg>'''

for idx in [0, len(prs.slides) - 1]:
    cSld = prs.slides[idx]._element.find(qn("p:cSld"))
    for old_bg in cSld.findall(qn("p:bg")):
        cSld.remove(old_bg)
    cSld.insert(0, etree.fromstring(bg_xml))

prs.save("output.pptx")
```

---

## 6. 可选本机品牌资产插槽（默认零第三方商标）

- **默认模式（脱敏通用）**：不嵌入任何公司 Logo 图片；封面右上可放汇报主题英文缩写，内容页底栏 `y = 6.87"` 放 10pt `#7F7F7F` 汇报标题/页码文本。
- **本机品牌包自动挂载（可选）**：当用户明确指定某公司品牌（如某内部品牌包）时，按以下顺序探测本机目录（**禁止把第三方商标图片提交进开源仓库**）：
  1. `~/.shrimp/skills/leo-ppt-router/brands/<brand>/`
  2. `~/.agents/skills/<brand>-ppt-style/assets/` 或 `~/.gemini/config/skills/<brand>-ppt-style/assets/`
  - 若探测到 `logo-white` / `brand-line` 等本地素材，自动按以下坐标贴入：
    - 封面左上白色横版 Logo：`x=0.67, y=0.78, w=1.10, h=0.39`
    - 内容页标题栏右侧白色 Logo：`x=11.94, y=0.20, w=0.93, h=0.33`
    - 章节分隔页蓝色块右上小 Logo：`x=11.20, y=0.85, w=1.03, h=0.37`
    - 页面底部品牌装饰线：`x=0.65, y=6.87, w=2.64, h=0.18`
  - 若未探测到本机品牌包，自动降级为默认脱敏模式并告知用户（不报错中断）。

---

## 7. 出片后规范审计清单

1. **配色审计**：外层卡片是否为 `E5EFFF`、正文是否为 `0D0D0D`、说明是否为 `7F7F7F`、数据标签是否为 `0E2841`（9pt）与 `E75200`（数据值）。
2. **字重审计**：除标题/编号/数据值/深底流程节点外，12pt 正文无多余 `bold: true`；关键词仅改色不加粗。
3. **布局防溢出**：标题栏全宽 `x=0, w=13.33`；卡片内层文字底部严格小于 `innerY + innerH`；英文大写文本框预留足够宽度不折行。
4. **渐变生效**：封面与结尾已通过 `python-pptx` 先删旧 `<p:bg>` 再插渐变 XML。
