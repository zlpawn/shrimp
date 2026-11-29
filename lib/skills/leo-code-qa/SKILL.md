---
name: leo-code-qa
description: 面向全栈工程的高信噪比多模态代码质检中枢（移植 gstack qa-only / qa 核心方法论）。涵盖自动化测试环境部署构建、测试库数据预置与落库物理强验、E2E 浏览器黑盒联调、单元测试与 API 契约验证，按需自愈调度 leo-live-inspector，测前锁定 diff 范围，测中蒙眼黑盒，三端交叉核验，写操作强验落库，默认只测不改。
---

# Leo Code QA（代码质检与测试中枢）

`leo-code-qa` 是面向全栈软件工程的**多模态代码质检与自动化测试中枢**。

遵循**“借脑不借手”**架构哲学：
- **借脑**：深度吸收开源项目 `garrytan/gstack`（`qa-only` / `qa`）在软件工程质检中的工业级方法论——**测前划范围、测中蒙眼黑盒、三端交叉核验、写操作强验持久态、两遍复现定律、增量落盘防丢失、默认只查不改**；
- **不借手（生态解耦，不造轮子）**：彻底剥离 gstack 自带的 Playwright、内置 browse CLI 与环境遥测，底层统一依托专职技能 **`leo-live-inspector`** 收口全链路执行能力，减少冗余技能依赖：
  - **自动化部署与泳道就绪** $\rightarrow$ 调用 **`leo-live-inspector` 部署脚本**（`scripts/ci_deploy.js`、`scripts/feci_deploy.js`，识别 Git 分支、隔离合入 QA 分支、流水线构建并自动部署测试环境泳道）；
  - **测试库数据预置与物理强验** $\rightarrow$ 调用 **`leo-live-inspector` 数据库探查脚本**（`scripts/test_mysql_query.js`，前置造数/重置状态，写操作直连测试 MySQL 验证数据物理持久化）；
  - **E2E 浏览器测试与页面抓取** $\rightarrow$ 调用 **`leo-live-inspector` 内置浏览器 CLI**（`scripts/cli/index.mjs`，操作真实 Chrome、复用真实登录态、CDP 原生事件、极省 Token 的 DOM 树与网络抓包）；
  - **后端运行时与日志诊断** $\rightarrow$ 联动 **`leo-live-inspector`** 诊断脚本（排查服务端日志、异常堆栈与运行时探针）；
  - **研发流水线集成** $\rightarrow$ 完美作为 **`leo-code-pipeline` 的 `Slot 4: [test]` 门禁**。

---

## 1. 核心质检原则（六大铁律）

1. **测前划范围，测中蒙眼睛（Strict Black-Box Boundary）**：
   - **测前**：通过 `node scripts/scope_diff.mjs` 自动根据 `git diff` 锁定受影响的路由、Controller、API 与页面视图，生成定向测试清单；
   - **测中**：**严禁使用任何工具读取被测应用的业务源码**！必须站在真实用户的纯黑盒视角感知系统，从物理层面杜绝“看源码脑补功能合理性”。
2. **三端交叉核验与假成功拦截（Triple-Check Verification）**：
   - 交互后必须同步核验：① 浏览器控制台未捕获报错；② 网络抓包；③ 后端运行时日志（联动 `leo-live-inspector`）；
   - **重点拦截“假成功”**：HTTP 状态码返回 200，但响应体业务状态码异常（如 `code != 0/200` 或包含错误文案）一律定性为 Bug（详见 [fake-success-rules.md](references/fake-success-rules.md)）。
3. **写操作必须验持久态（Anti-Optimistic UI Guard）**：
   - 凡涉及**新建（C）、编辑（U）、删除（D）或状态流转**操作，在前端页面提示成功后，**必须强制刷新页面（`reload --bypass-cache`）或重新触发 API 查询**，戳破前端乐观 UI 幻觉；
   - **物理落库双重核验**：凡有测试数据库直连条件的场景，必须调用 `leo-live-inspector` 的 `test_mysql_query.js` 直接执行 `SELECT` 物理查库，确认数据已真实持久化并落表，杜绝事务未提交或静默丢数据。
4. **两遍复现定律（Two-Pass Repro）**：
   - 任何疑似 Bug 必须原样重跑第二遍，排除网络微小抖动与脏数据，只有 100% 稳定复现才定性为 Bug；
   - 严禁抓取非功能性 CSS 样式问题凑数，严禁抓取老代码遗留无关警告。
5. **增量追加落盘防丢（Live-Append Reporting）**：
   - 任务启动即在 `~/.shrimp/skills/leo-code-qa/reports/` 初始化 Markdown 报告；
   - **每确认一条 Bug，立即通过 `scripts/report_collector.mjs` 追加写入本地磁盘**，即使长会话中断也绝不丢失任何证据。
6. **默认只查不改，修复强制加护栏**：
   - 默认以 `qa-only` 模式运行（严禁触碰业务代码，纯出具证据报告）；
   - 显式触发修复（`qa` 模式）时强制执行三层熔断护栏：**单 Bug 单次修 $\rightarrow$ 相邻路径防回归复测 $\rightarrow$ 连续 2 次修复失败或引入新报错立即 `git checkout` 回滚并停机**。

---

## 2. 架构与依赖自愈体系

```mermaid
flowchart TD
    User["用户测试诉求 / leo-code-pipeline Slot 4"] --> ModeRouter{"Step 0: 模式识别与依赖检查"}
    
    ModeRouter --> DepCheck["scripts/ensure_dependencies.mjs<br/>(JIT 按需补齐依赖技能: leo-live-inspector)"]
    DepCheck --> Scope["Step 1: scripts/scope_diff.mjs<br/>(静态分析 git diff 影响面)"]
    
    Scope --> PreDeploy{"需测试环境联调或合流？"}
    PreDeploy -- "是" --> DeployRunner["自动化部署: leo-live-inspector<br/>(ci_deploy.js / feci_deploy.js 部署泳道)"]
    PreDeploy -- "否 / 本地服务已就绪" --> Exec{"Step 2: 针对性执行模式"}
    DeployRunner --> Exec
    
    Exec -- "数据造数 / 数据库强验" --> DBRunner["数据预置与落库校验: leo-live-inspector<br/>(test_mysql_query.js 直连测试库)"]
    Exec -- "E2E 浏览器联调" --> E2ERunner["加载 references/e2e-methodology.md<br/>(黑盒蒙眼 + 持久态验证)"]
    E2ERunner --> LiveBrowser["底层浏览器驱动: leo-live-inspector<br/>(scripts/cli/index.mjs / 真实 Chrome / CDP)"]
    
    Exec -- "后端/接口异常深入诊断" --> LiveRunner["后端运行时排查: leo-live-inspector<br/>(服务端日志 / 运行时探针)"]
    Exec -- "单元测试 / 接口契约" --> UnitRunner["加载 references/unit-test-standards.md<br/>(Vitest / Jest / Pytest / Maven)"]
    
    DBRunner --> TripleCheck["多端交叉核验 (Console + Network假成功 + 日志 + DB真实落表)"]
    LiveBrowser --> TripleCheck
    LiveRunner --> TripleCheck
    UnitRunner --> TripleCheck
    
    TripleCheck --> Repro{"异常是否稳定复现？"}
    Repro -- "是 (两遍通过)" --> Append["Step 3: scripts/report_collector.mjs<br/>(实时追加写入本地 Markdown 报告)"]
    Repro -- "否 (偶发抖动)" --> Discard["剔除并继续后续测试"]
    
    Append --> Delivery["Step 4: 对话窗口交付全中文【动态质量体检卡】<br/>(references/quality-card-template.md)"]
    Discard --> Delivery
```

---

## 3. 标准执行流程

### Step 0: 模式识别与依赖 JIT 自愈
1. **模式判断**：
   - **部署模式 (`deploy`)**：需将修改代码构建并发布到测试环境/大禹泳道时激活；
   - **数据模式 (`db`)**：用例执行前需预置数据，或需直连测试库核验物理落表时激活；
   - **E2E 模式 (`e2e`)**：涉及网页端功能、交互流程、表单提交流程时激活；
   - **单测模式 (`unit`)**：涉及业务逻辑函数、算法、SDK、模型类改动时激活；
   - **接口模式 (`api`)**：涉及微服务接口、纯后端端点变动时激活；
   - **全量质检 (`full`)**：用户未明确指定时，根据改动文件自动组合激活。
2. **依赖检查与自愈**：
   - 执行 `node scripts/ensure_dependencies.mjs`（返回 `leo-live-inspector` 的本地安装目录 `<leo-live-inspector-dir>`）；
   - 若激活 E2E 模式、需要排查后端问题、需要自动化部署或需要直连测试库造数查数，且缺少 `leo-live-inspector` $\rightarrow$ 自动触发 `npx -y skills add zlpawn/leo-live-runner -g --skill leo-live-inspector`。

### Step 1: 测前范围划定 (Scope Locking)
运行范围分析探针：
```bash
node ./scripts/scope_diff.mjs [base-branch]
```
提取受影响的前端路由、后端 Controller、API 接口列表，并在 `~/.shrimp/skills/leo-code-qa/reports/` 初始化增量报告。

### Step 2: 模式化执行与三端核验

#### 场景 0: 自动化部署与测试泳道就绪（依托 `leo-live-inspector`）
当测试需在远端测试环境执行、需验证新代码在大禹泳道容器的效果，或需要将当前特性分支合入最新联调分支（如 `qa-YYYY-MM`）时，Agent **必须主动调度 `leo-live-inspector` 执行自动化部署**：
1. **执行命令**：
   - **后端微服务部署**：
     ```bash
     node "<leo-live-inspector-dir>/scripts/ci_deploy.js" [--merge-from <devBranch>]
     ```
     （自动识别 Git 分支，支持通过隔离 worktree 安全合流最新 QA 联调分支并触发流水线构建发布）；
   - **前端工程部署**：
     ```bash
     node "<leo-live-inspector-dir>/scripts/feci_deploy.js"
     ```
2. **两阶段安全防线**：
   - **阶段 1 (Dry-run)**：先输出部署预审信息（目标分支、微服务名、目标泳道与 Diff 摘要），向用户推送部署确认卡片；
   - **阶段 2 (确认后正式部署)**：在用户确认后，后台正式触发构建部署并轮询状态直至 Pod 启动热生效。

#### 场景 A: E2E 浏览器联调（依托 `leo-live-inspector` 内置浏览器 CLI，严格黑盒）
0. **优先检索并复用页面操作沉淀**：
   - 在动手盲探页面前，先借助 `leo-live-inspector` 的页面手册能力检索目标域名/路由/功能模块是否已有历史沉淀（含稳定选择器、入口路径、加载与防抖特征、已知坑）；
   - 命中则直接沿用其页面导航与定位方式，仅对本次 `scope_diff.mjs` 涉及的改动做增量验证（避免从零反复 `state`/`find` 试错）。
1. 开启独立窗口并导航（复用真实登录态，不干扰工作）：
   > 注：统一通过 `leo-live-inspector` 内置浏览器 CLI 执行（完整指令见 `<leo-live-inspector-dir>/references/browser-guide.md`），下面以 `cli` 简写代表 `node <leo-live-inspector-dir>/scripts/cli/index.mjs`。
   ```bash
   cli() { node "<leo-live-inspector-dir>/scripts/cli/index.mjs" "$@"; }
   cli start-task --title="qa-e2e"
   cli goto "<target-url>"
   ```
2. 执行三端核验循环（**严禁读取业务源码**）：
   - 启动网络监听：`cli net-start`；
   - 定位元素：`cli state`（读取带有 `ref` 的紧凑 DOM，极省 Token）；
   - 物理输入与点击：`cli fill --ref <N> --val "<text>" --blur`、`cli click --ref <N>`；
   - 提取网络响应：`cli net-get --grep="api"` $\rightarrow$ `cli net-stop`；
   - **假成功排查**：检查 HTTP 200 响应体是否含 `code !== 0` 或失败文案（参考 [fake-success-rules.md](references/fake-success-rules.md)）；
   - **写操作强验落库**：执行 `cli reload --bypass-cache`，刷新后再次 `cli state` 核实数据是否依然存在。

#### 场景 B: 后端异常深度排查（同源 `leo-live-inspector`）
当接口返回 5xx、假成功或数据库报错时，直接调用已就绪的 `leo-live-inspector` 诊断脚本（如 `fast_query.js`、`test_log_query.js`）捕获服务端运行日志与异常调用栈，作为证据链。

#### 场景 C: 单元测试与接口集成
根据工程特征自动执行对应的测试套件（如 `npx vitest run`、`mvn test`），严格断言核心分支与边界条件（参考 [unit-test-standards.md](references/unit-test-standards.md)）。

#### 场景 D: 测试数据预置（造数）与数据库物理持久化强验（依托 `leo-live-inspector`）
为杜绝推诿用户手动造数并彻底戳破前端乐观 UI 虚假持久化，Agent **必须主动调度 `leo-live-inspector` 的 `test_mysql_query.js` 直连测试环境 MySQL**：
1. **测试前数据预置与状态重置（造数）**：
   - 当用例依赖特定前置数据（如特定状态的单据、房源、账号或参数配置）时，Agent 必须通过 SQL 在测试库快速完成数据就绪：
     ```bash
     # 插入测试数据
     node "<leo-live-inspector-dir>/scripts/test_mysql_query.js" <app> "INSERT INTO <table> (<fields>) VALUES (<values>)"
     # 重置测试数据状态（强制顶层 WHERE 条件保护）
     node "<leo-live-inspector-dir>/scripts/test_mysql_query.js" <app> "UPDATE <table> SET status = '<status>' WHERE <biz_id_col> = '<id>'"
     ```
2. **写操作物理持久化双重强验（Anti-Fake-Persistence）**：
   - 凡涉及**新建（C）、编辑（U）、删除（D）或状态流转**的操作，在前端页面提示成功或 API 返回 200 之后，**不仅要无缓存刷新页面，还必须直接执行 SQL 查库核验**：
     ```bash
     node "<leo-live-inspector-dir>/scripts/test_mysql_query.js" <app> "SELECT <fields> FROM <table> WHERE <biz_id_col> = '<id>' ORDER BY id DESC LIMIT 1"
     ```
   - 严格核验字段值是否真实入库。若页面/接口提示成功但数据库未见更新或记录丢失，直接定性为【虚假持久化 / 事务未落库高危缺陷】。

### Step 3: Bug 举证与实时追加落盘
当发现异常时：
1. **原样重走第二遍**，确保 100% 稳定复现；
2. 捕获现场截图存证（仅在确认 Bug 时截图，拒绝无脑截图浪费 Token）：
   ```bash
   cli screenshot --out="~/.shrimp/skills/leo-code-qa/reports/evidence-<id>.png"
   ```
3. 调用 `node scripts/report_collector.mjs` 立即将缺陷信息以追加模式写入磁盘报告文件。

### Step 4: 交付动态质量体检卡
测试结束时：
1. 释放 E2E 资源：`cli end-task`；
2. 按照 [quality-card-template.md](references/quality-card-template.md) 在对话窗口输出高信噪比的中文**【代码质检体检卡】**，并附上本地留底报告绝对路径；
3. 若本轮 E2E 摸索出了新的稳定页面入口、可复用定位器或页面踩坑，**严禁静默落盘**，必须在结尾向用户确认是否沉淀：
   - **优先卡片模式**：若当前宿主环境提供了用于向用户提问、选择或确认的原生交互工具，优先调用该工具列出拟保存的页面手册名称、复用要点与可点击选项（推荐项标注 `(Recommended)`；无交互卡片工具时降级输出 `1️⃣ / 2️⃣` 序号确认卡片）；
   - **确认后再沉淀**：仅在用户明确点击卡片或回复确认后，调用 `leo-live-inspector` 将通用页面操作保存/更新到其页面手册库中（仅存通用页面入口、选择器与已知坑，不写入一次性回归数据）。
