---
name: leo-ppt-brief
description: 从周报、项目文档、OKR 和数据中整理年度述职、季度汇报、晋升答辩或项目复盘材料。按用户需要撰写 PPT 逐页内容、演讲稿、飞书述职或绩效自评，讲清业务变化、个人贡献和证据。需要制作幻灯片时可交接给 leo-ppt-router。
---

# Leo PPT Brief（汇报与述职内容母本整理引擎）

这是 `leo-ppt-brief` 的入口文件，只保留不变的方法论内核、7 步流程、可插拔场景 Profile 注册表、维护规则与下游交接约定。具体写法按流程走到哪一步就加载对应 `modules/`，不要一次性全读。

## 这个 Skill 是做什么的

- 把杂乱无章的原始工作素材（周报、OKR/KPI、项目文档、聊天记录、会议纪要、数据截图、随手记要点）整理成**强论证结构的汇报内容母本**，不要求用户事先整理。
- 产出两份标准内容产物：
  1. **按页整理稿（Brief）**：PPT 的内容母本，一页一个小节，含结论句标题、带数据的短句要点、证据来源、缺口标注；
  2. **逐页演讲稿（Speech）**：与整理稿逐页对应的第一人称口语讲稿，含过渡句、按语速倒推的建议时长、预判追问与回答要点。
- **职责边界**：本 Skill 只管内容论证与口述逻辑；视觉排版、风格选择与出片渲染统一交接给下游 **`leo-ppt-router`**（或任意演示类 Skill）。

## 核心原则

- **把汇报当论证而不是记录**：整理出来的内容讲的是人、判断与价值，项目和过程只是证据。
- **每条材料追问一句「所以呢」**：补出「做了什么 → 带来什么价值 → 谁因此受益」，补不出价值的材料降级或删掉。
- **只呈现精选，不呈现全集**：项目按实力与角度互补排序，不按时间平铺流水账，重复碎片在整理阶段合并。
- **绝不编造数据**：缺关键数据或口径冲突时先沿证据梯子找替代证据，找不到就统一列进缺口清单问用户，不用形容词代替数字。

## 默认写作要求｜说人话

所有场景都按本人向领导和同事汇报工作的口吻写。PPT、飞书述职、绩效自评和演讲稿都适用。用户只要文档或自评时，沿用指定格式和篇幅，跳过分页、讲稿和出片交接。

- 从听众关心的事讲起。谁原来遇到了什么麻烦，我做了什么判断或改动，现在对方能做什么。只有解释关键取舍、难点或效果时才展开技术细节。
- 贴合本人的岗位和实际职责。研发负责人可以讲自己做的取舍和带队交付的结果。区分个人实现、团队成果和已有能力，小需求一句带过，不拔高、不代领功劳。
- 用日常、专业、能当面说出口的中文。少用“赋能、抓手、闭环、沉淀、打通、深化、矩阵”等抽象词。遇到这类词，优先换成具体的人、动作和变化。必要的专业名词可以保留。
- 只把有助于理解结论的数字放进正文，说明范围与时间。区分实测、估算、目标和个人经验。没有效果数据时，写已验证的变化或交付进度。
- 交付前必须按 `modules/quality.md` 做朗读检查，包括只交付文字的场景。

## 整理流程总览（按步加载模块）

1. **第 1 步 · 接收材料与锁定 Profile**：确认汇报场景（匹配 `profiles/`）、听众、时长与公司固定模板，读全部原始材料 → 加载 `modules/intake.md` 与对应 `profiles/<id>.md`。
2. **第 2 步 · 分类归位**：将碎片合并归类进概览数据、项目候选、AI 探索、成长反思素材 → 加载 `modules/organizing.md`。
3. **第 3 步 · 项目排序与角度分配**：前三名分配「深度 / 广度 / 潜力」三角，**先给用户确认取舍**，其余进一览表 → 仍在 `modules/organizing.md`。
4. **第 4 步 · 拉提炼表与列缺口清单**：从项目反推成长/反思/规划三列，缺口汇总一次问清用户 → 仍在 `modules/organizing.md`。
5. **第 5 步 · 写整理稿（或述职文档）**：对照 `modules/sections.md` 与当前 Profile 撰写（**推荐起草顺序：先写透重点项目，再回写开篇定调与业绩概览**；PPT 场景按 `templates/brief-template.md`，纯书面场景按 `profiles/written-review.md`）。
6. **第 6 步 · 写逐页演讲稿**：整理稿确认后再动笔，加载 `modules/speech.md`，按 `templates/speech-template.md` 与 `config.yaml` 语速换算控时（`written-review` 跳过此步）。
7. **第 7 步 · 质量红线检查与交接**：交付前加载 `modules/quality.md` 逐项核验；PPT 场景通过后在整理稿末尾输出标准 **Handoff 卡片**，可直接交接给 `leo-ppt-router` 出片（`written-review` 跳过交接卡片）。

## 可插拔场景 Profile（单一结构来源）

页序、每页目的、必填字段与时长占比仅在 `profiles/` 定义，其他模块只引用不复制。按用户场景加载对应 Profile（未指定时默认 `annual-review`）：

| Profile ID | 适用场景 | 默认规模 | 定义文件 |
| --- | --- | --- | --- |
| `annual-review` | 年度述职 / 年终总结（默认标准版） | 10 页 | `profiles/annual-review.md` |
| `written-review` | 飞书述职 / 绩效自评 / 书面总结（纯文档） | 6 节 | `profiles/written-review.md` |
| `promotion-defense` | 晋升答辩（对照目标职级、加重潜力与跃迁） | 8–10 页 | `profiles/promotion-defense.md` |
| `probation-review` | 试用期转正（聚焦交付、融入与前 3 个月规划） | 5–6 页 | `profiles/probation-review.md` |
| `quarterly-review` | 季度 / 阶段复盘（短时高频、加重复盘） | 6 页 | `profiles/quarterly-review.md` |
| `executive-briefing` | 跨级 / 高层汇报（砍过程细节、要决策与资源） | 5–7 页 | `profiles/executive-briefing.md` |

> 公司有固定模板或评分维度时，以公司模板为骨架、必讲项优先，用本方法做选材与提炼。新增汇报类型（如团队 TL 述职、项目结项复盘、方案立项答辩）按 `references/profile-authoring.md` 在 `profiles/` 新增一个文件即可，无需改动内核模块。

## 文件索引

- `config.yaml`：可调参数唯一来源（精讲项目数、每页要点数、默认 Profile、演讲稿语速换算、下游路由器标识）。
- `profiles/*.md`：各场景页序、目的、必填字段、删减规则与时长占比的唯一来源。
- `modules/intake.md`：动手前确认清单与各类原始材料（周报/OKR/项目文档/聊天记录/数据截图）的读法。
- `modules/organizing.md`：分类归位、项目排序、提炼表与缺口清单。
- `modules/sections.md`：各模块写法（含无业务数据证据梯子、失败/被砍项目、AI 探索、标题强动词规则）。
- `modules/speech.md`：演讲稿口语化规则、时长控制与追问预判。
- `modules/quality.md`：数据口径与脱敏、交付前质量检查清单、红线与下游交接核验。
- `templates/brief-template.md` / `templates/speech-template.md`：整理稿与演讲稿空白骨架。
- `examples/example-transform.md` / `examples/example-weak-data.md`：完整转换示例（含弱数据/建能力项目）。
- `references/`：`methodology.md`（小抄）、`question-bank.md`（追问库）、`verbs-and-phrases.md`（动词句式库）、`faq.md`（9 类棘手场景）、`profile-authoring.md`（新增 Profile 扩展指南）。

## 与 `leo-ppt-router` 交接约定

整理稿与演讲稿通过第 7 步质检后，若用户需要做成 PPTX / HTML 演示文稿，直接携带以下上下文交接给 **`leo-ppt-router`**（跳过已确定维度，避免重复提问）：

- **① 用途场景**：映射自当前 Profile（默认 `A 工作汇报 / 述职 / 年终总结`）；
- **④ 素材**：已锁定为 `B 已有文档 / 大纲`（附整理稿路径，并同步把逐页演讲稿作为 Speaker Notes 输入）；
- **② 交付形态 / ③ 风格**：若用户尚未指定，由 `leo-ppt-router` 仅展示缺失维度（如推荐 `②A 可编辑 PPTX` + `③ S1 科技蓝产研风` 或 `ppt-master` / `Z2 公司模板`）。

## 单一来源与维护规则

- 页序和字段只在 `profiles/*.md` 定义；数字参数只在 `config.yaml` 定义；句式只在 `references/verbs-and-phrases.md` 定义。
- 新增汇报场景：在 `profiles/` 新增 `.md` 并登记到本文件 Profile 表；新增输入载体：只改 `modules/intake.md`；新增棘手情况：只改 `references/faq.md`；调参数：只改 `config.yaml`。
- 每次改动在 `CHANGELOG.md` 写清改了什么和为什么。
