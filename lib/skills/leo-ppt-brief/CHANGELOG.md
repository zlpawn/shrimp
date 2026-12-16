# 变更记录

## 未发布

- PPT、飞书述职、绩效自评和演讲稿默认使用自然、具体的业务表达。新增交付前朗读检查，取消把“参与”改为“主导”的建议，避免夸大个人贡献。
- 新增 `profiles/written-review.md` 书面述职/绩效自评 Profile，解决纯文档场景无结构可依及与 `intake.md` 产出规则冲突的问题。
- 在 `sections.md` 与 `SKILL.md` 确立“先写重点项目、再回写开篇与概览”的自下而上起草顺序（支持多项目独立成稿再总装），并补齐防“产品功能说明书体”、防“脑补职责转型”和防“效果待验证式弱收尾”的质量红线。

## 2.1.0（2026-12-10）

- 升级命名为 `leo-ppt-brief`，定位为「汇报与述职内容母本整理引擎」，作为 `leo-ppt-router` 的官方上游内容搭档入库 `lib/skills/`。
- 将单一 `structure.md` 升级为可插拔 `profiles/` 场景包架构，首批拆出 `annual-review`、`promotion-defense`、`probation-review`、`quarterly-review`、`executive-briefing` 5 个独立 Profile，并新增 `references/profile-authoring.md` 扩展规范。
- 补齐 `SKILL.md` 标准 YAML frontmatter 与 `README.md`，移除过时的 2025 硬编码 PPTX 脚本，改为标准化交接上下文直连 `leo-ppt-router`。
- 修正 `references/methodology.md` 中「问题与复盘 / 能力成长」故事线顺序与主结构不一致的问题。

## 2.0.0（2026-12-10）

- 重构为可扩展结构，SKILL.md 瘦身为入口文件，只保留内核、流程总览、文件索引和维护规则。
- 拆分 `modules/` 五个按步加载模块，引入 `config.yaml` 参数化配置。

## 1.2.0（2026-12-10）

- 新增按输入材料类型处理、场景调整、标题措辞、数据口径和脱敏、失败项目及 `references/` 查阅资料、弱数据转换示例。

## 1.1.0（2026-12-10）

- 新增整理稿与演讲稿两份空白模板、完整转换示例、动手前确认清单与质量红线。

## 1.0.0（2026-12-10）

- 初版（原 `shuzhi_ppt`）：确立整理稿 + 演讲稿双产出，包含业绩概览、深广潜力项目三角、AI 探索、提炼表与证据梯子。
