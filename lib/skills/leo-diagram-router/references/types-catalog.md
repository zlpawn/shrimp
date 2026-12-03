# 图表类型与语义模式路由字典（`diagram-design` 54+9 映射表）

在路由到 `diagram-design`（②A / ②D）时查阅本字典，先匹配**语义模式**（若行为/约束/状态是核心），再匹配**视觉类型**，最后加载 `diagram-design` 安装目录下的对应 `references/type-*.md`。

---

## 一、9 种高信号语义模式（优先判定）

当图表表达的核心是**行为约束、权限、风控、队列或状态流转**时，先定语义模式，再落到对应基础视觉类型：

| 业务信号 / 触发场景 | 语义模式 | 落位基础类型 |
| :--- | :--- | :--- |
| 扇入聚合、队列深度、有限容量、背压与瓶颈 | **Fan-in queue / bottleneck** | Data flow (`type-data-flow.md`) |
| 多阶段重复包含「问题 / 输入 / 治理 / 输出」固定槽位 | **Stage framework with semantic slots** | Process (`type-process.md`) |
| 对话、工单或非结构化输入沉淀为持久化结构化产物 | **Unstructured input → structured artifact** | Data flow (`type-data-flow.md`) |
| 两条策略/规则评估链路对比（pass/fail/skipped/首个分歧点） | **Paired policy-evaluation traces** | Flowchart (`type-flowchart.md`) |
| 信任边界 + 允许/禁止的入口与发布路径 | **Secure paved road** | Architecture (`type-architecture.md`) |
| 按执行位置分组的控制清单与治理域 | **Governance / control catalog** | Layer stack (`type-layers.md`) |
| 多层防御逐级补偿前序缺口并传递残余风险 | **Compensating security layers** | Layer stack (`type-layers.md`) |
| 带稳定 ID 的层级模块拆解（含单块输入输出、约束、代码锚点） | **Traceable block decomposition** | Tree (`type-tree.md`) |
| 单一主体经历阶段、等待、重试、取消与终态 | **Lifecycle phase map** | State Machine (`type-state.md`) |

---

## 二、54 种视觉类型分组速查（按导航 ① A~F 分类）

### A. 系统与架构（归档大类：`系统架构`）

| 场景描述 | 视觉类型 | `diagram-design` 参考文件 |
| :--- | :--- | :--- |
| 组件与连接快照；嵌套管理域与流量域 | **Architecture** | `type-architecture.md` |
| 同步对照改造前 / 改造后拓扑，附变更台账（Changes Ledger） | **Architecture delta** | `type-architecture-delta.md` |
| 按部门或阶段展示遗留 IT 现状（*Before* 状态） | **IT current-state** | `type-it-state.md` |
| 容器集群上的端到端数据栈总览 | **High-Level** | `type-high-level.md` |
| 数据平台集成拓扑（数据源 → 核心 → 消费方） | **DP integration** | `type-dp-integration.md` |
| 软件运行位置：网络域、主机、制品、副本数、端口 | **Deployment** | `type-deployment.md` |
| 含扇入和循环的模块依赖关系；或线性弧线跨度图（Arc diagram） | **Dependency graph** | `type-dependency.md` |

### B. 流程与交互（归档大类：`流程与交互`）

| 场景描述 | 视觉类型 | `diagram-design` 参考文件 |
| :--- | :--- | :--- |
| 带分支判断的逻辑流 | **Flowchart** | `type-flowchart.md` |
| 参与者之间按时间顺序的消息往返 | **Sequence** | `type-sequence.md` |
| 状态、转移与守卫条件（Guards） | **State machine** | `type-state.md` |
| 带编号与图标的简短有序方法步骤 | **Steps** | `type-steps.md` |
| 跨部门/跨角色的泳道交接流程 | **Swimlane** | `type-swimlane.md` |
| 多角色顺序流程与数据交接 | **Process** | `type-process.md` |
| 人物角色在体验各阶段的行为与情绪曲线 | **User journey** | `type-journey.md` |
| 客户可见行为 vs 后台隐藏服务（含可见性分界线） | **Service blueprint** | `type-service-blueprint.md` |
| 命令、产生事件与读模型跨阶段排列（CQRS/Event Storming） | **Event modeling** | `type-event-modeling.md` |
| 行政/审批单据流转、延迟、检查与归档（AFMAN 38-102 符号） | **Procedure chart** | `type-procedure-chart.md` |

### C. 数据与模型（归档大类：`数据与模型`）

| 场景描述 | 视觉类型 | `diagram-design` 参考文件 |
| :--- | :--- | :--- |
| 逻辑实体、字段与基数关系 | **ER / data model** | `type-er.md` |
| 物理表结构：SQL 类型、约束、索引、列级外键 | **Database schema** | `type-db-schema.md` |
| 类属性、方法、继承与组合关系 | **UML class** | `type-uml-class.md` |
| 多层数仓存储（Bronze/Silver/Gold 质量等级与访问策略） | **Medallion** | `type-medallion.md` |
| 按角色划分的流水线数据流转（谁在每步做什么） | **Data flow** | `type-data-flow.md` |
| 按角色 / 组件划分的权限矩阵 | **DP security matrix** | `type-dp-security-matrix.md` |
| 生物过程二分图（物种/过程节点） | **SBGN** | `type-sbgn.md` |
| 按比特偏移量与长度精确划分的数据包/协议头结构 | **Packet structure** | `type-packet-structure.md` |

### D. 规划与决策（归档大类：`规划与决策`）

| 场景描述 | 视觉类型 | `diagram-design` 参考文件 |
| :--- | :--- | :--- |
| 按时间轴定位的关键事件 | **Timeline** | `type-timeline.md` |
| Git 分支模型、发布与热修复、Rebase vs Merge | **Git graph** | `type-git-graph.md` |
| 任务排期与阶段甘特图 | **Gantt** | `type-gantt.md` |
| 任务前后置依赖、关键路径与总浮动时间（PERT/CPM） | **Schedule network** | `type-schedule-network.md` |
| 双轴四象限优先级定位（含麦肯锡/BCG 2×2 矩阵变体） | **Quadrant** | `type-quadrant.md` |
| 价值链与演进阶段（自研 vs 外购 vs 演进方向） | **Wardley map** | `type-wardley.md` |
| 在制品看板（含 WIP 上限与阻塞项） | **Kanban** | `type-kanban.md` |
| 用户故事地图与版本发布切片线（Release Cut Line） | **Story map** | `type-story-map.md` |
| 因果鱼骨图（根因分析） | **Fishbone** | `type-fishbone.md` |
| 需求 ID → 设计元素 → 测试用例双向追溯矩阵（显式标出缺口） | **Requirement traceability** | `type-requirement-traceability.md` |

### E. 定量可视化（归档大类：`定量可视化`）

| 场景描述 | 视觉类型 | `diagram-design` 参考文件 |
| :--- | :--- | :--- |
| 分类数值对比（含哑铃图 Dumbbell 变体） | **Bar chart** | `type-bar.md` |
| 起始值到终值的正负增减桥接（预算/人头/利润桥） | **Waterfall** | `type-waterfall.md` |
| 连续趋势；或两点对比斜率图（Slopegraph）、山脊图（Ridgeline）、河流图（Streamgraph）、排名变化（Bump） | **Line chart** | `type-line.md` |
| 双变量分布；或气泡图（3 变量）、蜂群图（1 变量单点）、箱线图（五数概括） | **Scatter plot** | `type-scatter.md` |
| 多实体在 3–5 个定量维度上的对比 | **Radar / Spider** | `type-radar.md` |
| 周期性分类的极坐标棒棒糖/径向图 | **Polar chart** | `type-polar.md` |
| 跨阶段流量的分流与合流（带宽编码数值） | **Sankey** | `type-sankey.md` |
| 矩形树图 / Marimekko 面积占比图 | **Treemap** | `type-treemap.md` |
| 二维交叉矩阵热力图 | **Heatmap** | `type-heatmap.md` |
| 百分比离散方格图（100 格计数） | **Unit Grid** | `type-unit-grid.md` |

### F. 拆解与层级（归档大类：`拆解与层级`）

| 场景描述 | 视觉类型 | `diagram-design` 参考文件 |
| :--- | :--- | :--- |
| 堆叠抽象层级（如协议栈、技术分层） | **Layer stack** | `type-layers.md` |
| 通过包含关系表达层级作用域 | **Nested** | `type-nested.md` |
| 父子节点树状结构 | **Tree** | `type-tree.md` |
| 人员 / Agent / 团队汇报与升级路由结构 | **Org chart** | `type-org-chart.md` |
| 强化闭环飞轮（末步回流首步 + 中心状态累积） | **Loop** | `type-loop.md` |
| 集合交集关系 | **Venn** | `type-venn.md` |
| 层级金字塔或转化漏斗 | **Pyramid / funnel** | `type-pyramid.md` |
| 单体沿单轴拉开的轴测爆炸拆解图（硬件拆解/组装顺序） | **Exploded axonometric** | `type-exploded.md` |
| 斜俯视空间/楼层/园区轴测平面图 | **Axonometric plan** | `type-axonometric-plan.md` |

---

## 三、快速排除原则（什么时候不该硬画）

- **纯列表 / 3 列对照表能说清的** → 建议用户直接用 Markdown 表格，不要硬画盒线图；
- **纯属性对比（无拓扑变化）** → 用对比表；只有拓扑连接发生变化时才用 `Architecture delta`；
- **单张图超过 9 个节点 / 12 条连线** → 在 `balanced` / `doc-inline` 下必须拆为「总览图 + 子域细节图」（仅 `faithful` 导入模式允许分区放宽至 24 节点）。
