# 扩展指南：如何新增一个汇报场景 Profile

`leo-ppt-brief` 将「通用论证引擎（`modules/`）」与「场景结构定义（`profiles/`）」彻底解耦。新增一个汇报场景（例如 `team-review` 团队管理述职、`project-retro` 项目结项复盘、`proposal-pitch` 方案立项答辩）不需要修改核心流程。

## 新增步骤（4 步完成）

1. **在 `profiles/` 下新建 `<profile-id>.md`**，写清以下 5 个区块：
   - **适用场景与核心命题**：一句话说明听众是谁、最关心什么；
   - **下游 `leo-ppt-router` 场景映射**：指定对应 `leo-ppt-router` 的 `①` 场景编号（如 `①A` / `①B` / `①G`）；
   - **默认页数与汇报时长**；
   - **页序总览与逐页定义**：每页的「目的 / 必填字段 / 演讲稿时长占比」；
   - **专属写作规则**：与默认 `annual-review` 不同的增删规则、追问重点或术语口径。
2. **在 `SKILL.md` 的「可插拔场景 Profile」表格登记一行**（Profile ID、适用场景、默认规模、文件路径）。
3. **如引入全新页面模块**，在 `modules/sections.md` 末尾补充该模块的写法；如引入新红线，补充到 `modules/quality.md`。
4. **在 `CHANGELOG.md` 记一行变更原因**，并在单元测试里补充新 Profile 存在性校验。

## 预留可扩展 Profile 方向示例

- `team-review`（TL / 管理者述职：业务结果 + 组织机制 + 梯队建设 + 跨团队协同）
- `project-retro`（大型项目结项复盘：目标达成 + 关键决策回放 + 踩坑根因 + 资产沉淀）
- `proposal-pitch`（技术/业务立项答辩：痛点规模 + 方案对比 + ROI 与里程碑 + 资源诉求）
