# GPU 云平台路由矩阵 (Routing Matrix)

面对用户的 GPU 需求，先判断**诉求**，再选 provider。当前已实现 `radeon`，
其余为规划位；矩阵里的"状态"一栏如实标注，不要把规划中的当可用。

## 一句话选型

| 诉求 | 首选 | 理由 | 状态 |
|---|---|---|---|
| 用 AMD ROCm / Radeon 卡 | **`radeon`** | 官方唯一入口 | ✅ 可用 |
| 要部署任意 HuggingFace / ModelScope 权重 | **`radeon`** | `POST /api/inference` 支持自定义 vLLM 命令 | ✅ 可用（需浏览器会话一次） |
| 要部署平台验证过的模型（最省事） | **`radeon`** | `serve run` 一条命令起服务 + 自动发 `sk-` 凭证 | ✅ 可用 |
| 要 SSH 进去跑训练/脚本 | **`radeon`** | Notebook + root SSH + `exec`/`cp` | ✅ 可用 |
| 要最便宜、按秒计费 | `vast` / `runpod` | radeon 按小时向上取整，短任务不划算 | ⏳ 未实现 |
| 要 Serverless / 冷启动即用 | `modal` | 无实例概念，按调用计费 | ⏳ 未实现 |
| 要国内网络直连、免信用卡 | `autodl` | 国内机房 | ⏳ 未实现（参考 `leo-autodl-imagine-video`） |

## 决策树

```mermaid
flowchart TD
    Req["用户提出 GPU 需求"] --> Q0{"是否明确指定了平台？"}
    Q0 -- "是" --> P["直接用该 provider<br>leo-gpu-cloud --provider <id> ..."]
    Q0 -- "否" --> Q1{"要跑的是平台没有的模型权重？"}
    Q1 -- "是" --> R1["radeon: deploy（控制台会话）<br>或 notebook 自起 vLLM + rc-tunnel"]
    Q1 -- "否，跑现成模型" --> Q2{"要不要 SSH 进去改代码？"}
    Q2 -- "要" --> R2["radeon: up + exec"]
    Q2 -- "不要，只要 API" --> Q3{"任务时长？"}
    Q3 -- "长（≥1h）" --> R3["radeon: serve（按小时，划算）"]
    Q3 -- "极短（分钟级）" --> R4["规划：vast/runpod 按秒计费<br>目前只能用 radeon，注意向上取整"]
```

## 能力对照

| 能力 | radeon | vast | runpod | modal | autodl |
|---|---|---|---|---|---|
| 计费粒度 | 小时（向上取整） | 秒 | 秒 | 按调用 | 小时 |
| 单价 | 1 积分/GPU·小时 | — | — | — | — |
| 并发实例 | **1**（硬限制） | 多 | 多 | 无实例 | 多 |
| 持久化磁盘 | 仅 `/workspace`（25/100GB） | — | — | — | — |
| 审核目录模型 | ✅ | — | — | — | — |
| 任意权重 | ✅（需会话） | — | — | — | — |
| SSH | ✅（仅密钥、无端口转发） | — | — | — | — |
| 状态 | **已实现** | 规划 | 规划 | 规划 | 规划 |

`—` 表示未实现/未调研，不要据此给用户承诺。

## 新增 provider 的步骤

1. `cp -r scripts/providers/radeon scripts/providers/<id>`，按需保留
2. 改 `capabilities.mjs`：先写清平台事实（计费、并发、持久化、部署方式），**再写实现**
3. 改 `index.mjs`：实现 `core/provider.mjs` 里列的全部方法；做不到的抛 `CapabilityError`
4. `scripts/providers/registry.mjs` 里 `register(<id>)`
5. 在 `tests/` 加一条 `validateProvider(<id>)` 断言
6. 更新本文件的能力对照表与决策树

`validateProvider()` 会在注册时强制校验，缺方法或缺能力字段会直接报错，
不会出现"注册上了但跑起来才发现没实现"。

## 选型的机器接口

```bash
leo-gpu-cloud route --arbitrary-weights      # 谁能部署任意权重
leo-gpu-cloud route --ssh --persistent       # 谁能 SSH + 持久化
leo-gpu-cloud route --cheapest               # 按单价排序
```

输出含 `chosen` / `reason` / `candidates`，agent 可直接转述，不需要自己推论。
