# 配置字段参考

`gateway.config.json` 与 `gateway.secrets.json` 分离：前者可提交，后者含密钥（`0600`）。

## 顶层

```jsonc
{
  "server": {
    "host": "127.0.0.1",
    "port": 8787,
    "proxy": { "enabled": true, "protocol": "http", "host": "127.0.0.1", "port": 7897, "username": "", "password": "" }
  },
  "clients": {
    "<clientName>": {
      "protocol": "anthropic | openai | openai-responses",   // 可选，默认按名字推断
      "display_name": "显示名",            // 可选
      "model_slots": { "opus": "…", "sonnet": "…", "haiku": "…", "fable": "…" },
      "endpoints": [ … ]
    }
  }
}
```

## endpoint

全部字段（只有 `id` `name` 恒必填）：

| 字段 | 类型 | 说明 |
|---|---|---|
| `id` | string | `ep_<uuid>`，CLI 自动生成 |
| `name` | string | 显示名 |
| `type` | string | `anthropic` `openai-chat` `openai-responses` `workbuddy` `grok` `antigravity` `codex-subscription` `official` |
| `purpose` | string | 见下表，缺省为 `chat` |
| `provider` | string | 仅 capability 端点使用 |
| `base_url` | string | 三种写法都支持：`host`、`host/v1`、完整路径 |
| `models` | string[] | 该端点直接暴露的模型名 |
| `model_mapping` | object | `{ 公开名: 上游名 }`，优先级高于 `models` |
| `vision_model` | string | `vision_fallback` 专用，须在 `models` 内 |
| `embedding_model` / `dimensions` | string / number | `embedding` 专用 |
| `options` | object | 端点私有参数（如搜索深度、结果条数） |
| `enabled` | boolean | 默认 `true` |
| `is_default` | boolean | 同 purpose 内唯一 |
| `expose_models` | boolean | 是否对外暴露模型列表 |
| `proxy_mode` / `proxy_url` | string | `global` `custom` `disabled` |
| `key_strategy` | string | `failover` `round-robin` `random` |

## purpose 必填矩阵

| purpose | 必填 | provider 约束 |
|---|---|---|
| `chat` | `type` `base_url` | — |
| `embedding` | `type`（openai-*）`base_url` | — |
| `vision_fallback` | `type` `base_url` `vision_model` | — |
| `web_search` | `provider` | `tavily` |
| `image_generation` | `provider` | `grok-subscription` `codex-subscription` `antigravity` `huoshan-agentplan` |
| `video_generation` | `provider` | `grok-subscription` `huoshan-agentplan` |
| `audio_tts` | `provider` | `huoshan-agentplan` |

## 模型解析顺序

1. `anthropic.gateway.<endpointId>.<name>` 精确 id
2. 本 client 某端点的 `model_mapping` 命中
3. 本 client 某端点的 `models` 命中
4. 本 client 的默认 chat 端点（`is_default`，否则第一个启用的）

capability 端点（embedding / web_search / vision / media）永不承接 chat 流量。

## 密钥

```jsonc
{ "api_keys": { "ep_xxx": "sk-real-key", "ep_yyy": "env:ARK_API_KEY" } }
```

`env:` 前缀表示运行时从环境变量读取；`secret list` 只显示 `missing` / `stored` / `env:NAME`。
