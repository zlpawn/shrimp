---
name: leo-shrimp-core
description: 独立轻量 AI 网关（Anthropic Messages / OpenAI Chat / OpenAI Responses 三协议互转）与其 agent-native CLI。用于配置端点与密钥、管理模型映射、启停网关进程、诊断路由问题；可完全脱离原 shrimp 网关独立运行，兼容现有 gateway.config.json。
---

# Leo Shrimp Core 网关

触发时机：用户要配置/查询 AI 网关的端点与模型、管理 API Key、启停网关、排查「某个模型请求打到了哪里」或「为什么 502/400」，或在没有 Web 面板的环境里运维网关。

## 定位

**一个目录 = 一个可运行的网关 + 它的 CLI**。

- 零运行时依赖（只用 `node:` 内置模块），Node ≥ 24
- 配置格式与原 shrimp 网关的 `gateway.config.json` / `gateway.secrets.json` 兼容，可直接接管或并行运行
- 不包含 Web 面板、统计、知识库等外围模块；这些已有独立实现

## 协议矩阵

客户端协议与端点协议解耦，9 种组合全部支持：

| 客户端请求 | Anthropic 端点 | Chat 端点 | Responses 端点 |
|---|---|---|---|
| `/v1/messages` | 直通 | 转换 | 转换 |
| `/v1/chat/completions` | 转换 | 直通 | 转换 |
| `/v1/responses` | 转换 | 转换 | 直通 |

**同协议字节直通，跨协议才经 Anthropic Messages 枢纽。** 直通会原样转发客户端 body（只重写 `model`），所以 system 提示、宿主工具、Responses 的 `instructions` 等供应商私有字段不会丢；跨协议时先把请求归一化到 Messages，再转成端点线协议，响应与流也先归一化成 Anthropic 事件再渲染成客户端方言——N 个协议只需 2N 个转换器，不是 N²。

端点类型映射到线协议（`lib/gateway/protocols.mjs`）：

| 端点 `type` | 线协议 |
|---|---|
| `anthropic` | anthropic |
| `openai-chat`、`workbuddy` | chat |
| `openai-responses`、`codex-subscription` | responses |

订阅型端点（`grok` / `antigravity` / `codex-subscription` / `official`）的 OAuth 与媒体能力**不在本 skill 范围内**，仍由原网关处理。

## 快速开始

```bash
S=lib/skills/leo-shrimp-core/scripts/cli.mjs

node $S init                       # 没有配置时先建最小配置
node $S endpoint add --client code --name deepseek \
  --type anthropic --base-url https://ark.cn-beijing.volces.com/api/plan/v1 \
  --models deepseek-v4.1-flash --default
node $S secret set --endpoint-id ep_xxx --api-key-env ARK_API_KEY
node $S config validate
node $S start
node $S status

node $S apply claude-code          # 把网关写进 Claude Code 的 settings.json
node $S apply codex                # 把网关写进 Codex 的 config.toml
```

客户端指向 `http://127.0.0.1:8787/<client>/v1`，三条协议路径都在其下。

## 命令面

| 组 | 命令 |
|---|---|
| config | `get` `set <path> <value>` `unset <path>` `validate` `paths` |
| endpoint | `list` `get` `add` `update` `remove` `default` `enable` `disable` |
| secret | `list` `get` `set` `unset` |
| client | `list` `get` `add` `rename` `remove` `copy` `slots get` `slots set` `apply <target>` |
| model | `list [--client]` `resolve <model> [--client]` |
| runtime | `start` `stop` `restart` `status` `logs` `reload` |

约定：

- 默认输出 JSON（给 agent）；`--pretty` 给人看
- 所有写操作支持 `--dry-run`；破坏性操作需要 `--yes`
- 全局参数：`--data-dir` `--config-file` `--secrets-file` `--port`
- 数据目录默认 `~/.shrimp`；当前目录已有 `gateway.config.json` 时优先用当前目录

## 端点 purpose 与必填字段

| purpose | 必填 | 说明 |
|---|---|---|
| `chat`（默认） | `type` `base_url`※ | 主力对话端点 |
| `embedding` | `type`（须 openai-*）`base_url` | 向量模型，`POST /v1/embeddings` |
| `vision_fallback` | `type` `base_url` `vision_model` | 视觉兜底，模型须在 `models` 内 |
| `web_search` | `provider`（目前 `tavily`） | 联网搜索注入 |
| `image_generation` / `video_generation` / `audio_tts` | `provider` | 媒体生成，provider 与 purpose 必须匹配 |

※ 订阅型 `type` 不需要 `base_url`（走 OAuth）。provider ↔ purpose 的合法组合见 `scripts/lib/config/schema.mjs` 的 `MEDIA_PROVIDER_PURPOSES`。

## 联网搜索注入

配置 `web_search` 端点后，网关对**纯搜索轮次**自动接手：按客户端方言注入 `web_search` 工具 → 拦截模型调用 → 查 Tavily → 把结果以该方言的工具结果形式回灌 → 最多 3 轮。模型同时调用了客户端自己的工具时，整轮原样交还客户端，绝不劫持。

循环始终在**客户端协议**上工作（`adapters/search-turns.mjs`），所以 chat 客户端看到的是 `choices[0].message.tool_calls` 与 `role:"tool"`，Responses 客户端看到的是 `function_call` / `function_call_output`，跨协议时由 `serve.mjs` 负责转换，不会多绕一次枢纽。

密钥解析顺序：`secrets[<endpoint id>]` → 端点 `api_key`（支持 `env:NAME`）→ 端点 `api_key_env` → `TAVILY_API_KEY`。搜索端点的 `base_url` 可指向自建 Tavily，未设置时用官方地址。

## 视觉兜底

当路由到的模型看不了图时，网关先用 `vision_fallback` 端点把图片转成文字描述，再发给原模型。两个触发条件（都在端点上声明）：

```jsonc
{ "model_capabilities": { "<model>": { "image": false } } }        // 该模型是盲的
{ "capabilities": { "input_modalities": ["text"] } }               // 该端点不支持图
```

未声明时保持乐观（不预处理）。描述失败不会让用户请求失败，而是原样转发，同时记一条 `vision_fallback_failed` 日志（带 `reason` 与 `endpoint`）——否则「模型没看图」无法与「兜底自己坏了」区分。

| `image` 在 `model_capabilities` 中 | `image: false` 触发视觉兜底 |
| `capabilities.input_modalities` | 不含 `image` 时触发视觉兜底 |

兜底端点本身需要能拿到密钥，否则会以 `transport_error` / `upstream_status` 失败并被跳过。

## 排障

```bash
node $S config validate            # 配置问题（带 path 与 code）
node $S model resolve <model>      # 这个模型会打到哪个端点、上游模型名是什么
node $S logs --lines 50            # 结构化 JSON 行日志
node $S status                     # 进程 + /health
```

常见错误码：

- `no_route`：该 client 没有能服务这个模型的 chat 端点
- `unknown_client`：路径里的 client 没在配置里
- `dry_run_unsupported`：该命令不支持预演
- `confirmation_required`：需要补 `--yes`
- `upstream_error` 且带 `upstream_code`：上游在 HTTP 200 里返回了错误信封（部分 Responses 供应商的鉴权失败就是这样），已按真实状态码转出
- 日志里 `vision_fallback_failed`：视觉兜底端点调用失败，请求已按原样转发
- 日志里 `pass_through: false` 而客户端与端点协议相同：说明发生了搜索注入或视觉兜底，这是正常的

## 改配置后如何生效

网关只在启动时与 `POST /v1/config/save` 时重读配置。CLI 写盘后执行：

```bash
node $S reload            # 自动：先试 config/save，失败再重启
node $S reload --mode restart
```

## 架构

```
scripts/
├── cli.mjs                  唯一入口
├── server/main.mjs          网关进程入口
├── routes.mjs               路径路由（/health /v1/models /v1/messages /v1/chat/completions /v1/responses /v1/embeddings）
└── lib/
    ├── cli/                 args · errors · output · registry · context
    ├── commands/            每组命令一个文件（含 apply.mjs）
    ├── config/              schema · store · workspace · compile · mutations · paths
    ├── gateway/             serve · protocols · server-factory · router · upstream · proxy · sse · http · vision
    │   └── search/          web_search 注入 + 工具循环 + provider
    └── adapters/            每种协议转换一个文件（含 search-turns：循环所用的方言拼装）
```

设计约束：

- **单一职责**：每个文件只说一件事。协议转换按「入站请求 / 出站请求 / 响应 / 流」拆开，不写两两组合
- **同协议不往返**：客户端与端点协议相同时字节直通，只有需要改写（视觉兜底、搜索注入、模型别名）才动 body——这是私有字段不丢的前提
- **流是生成器**：`chat→anthropic`、`responses→anthropic` 产出 Anthropic 事件生成器，`anthropic→chat`、`anthropic→responses` 消费它，所以跨协议串联不重复解析 SSE
- **工具参数永不透传**：`input_json_delta` 只在完整且合法时发出（`adapters/tool-arguments.mjs`），因为 Anthropic 客户端遇到坏 JSON 会中断整轮
- **上游错误不装成功**：HTTP 200 里的错误信封、以及本该是流却返回 JSON 的响应，都按真实错误转出；流里的 `error` 事件转成客户端的失败信号（chat 的 `finish_reason: "error"`、Responses 的 `response.failed`），不让客户端以为拿到了空答案
- **凭据在 upstream 层解析**：`api_keys[]` + `key_strategy`、端点 `api_key` / `api_key_env`、客户端自带的 key 三级回退；`failover` 遇到 401/403/429 自动换下一个
- **纯函数优先**：`config/*` 与 `gateway/router` 不碰 I/O，方便测试
- **契约集中**：配置结构、purpose 规则只在 `config/schema.mjs` 一处定义

参考 `references/config-schema.md` 了解完整配置字段。
