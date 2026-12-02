---
name: leo-grok-imagine-video
description: 使用用户的 Grok 订阅凭证，进行文生图、图生图（修改图）、文生视频、图生视频及多参考图动图生成。
---

# Grok Imagine Multi-Modal Skill

## 使用场景
当用户表达以下意图或在聊天中使用指令时触发：
- **文生图**: "用 Grok 画一张..." / "帮我生成一张图片" / "/imagine prompt: ..."
- **图生图 / 修改图**: "修改这张图片" / "基于这几张图合成一个..." / "给图中人物换个背景"
- **文生视频 / 图生视频**: "做一段视频" / "把这张图片变成动图" / "/imagine_video"
- **多参考图动图合成**: "用这几张图片合成一个动画视频"

## 依赖与前提条件
1. **鉴权凭证**: 本技能自动读取本地 `~/.grok/auth.json` 中的 `https://auth.x.ai` OIDC 凭证（在 `grok` 统一登录同时写入 `cursor::session` 时会自动跳过 `cursor::session`），并在 Token 过期或临期时自动使用 `refresh_token` 刷新并原子回写。
   - 若运行时提示 `[401 Unauthorized]` 或 `凭证未找到`，请提示用户先在系统终端执行 `grok`（选择 Sign in with Grok）完成登录与授权。
2. **模型与目录配置**: 持久化保存在 `~/.shrimp/skills/leo-grok-imagine-video/config.json`（权限 `0600`，未创建时使用内置默认模型）。
   - 默认生图模型：`grok-imagine-image-2.0`（同时支持 `grok-imagine-image-pro`、`grok-imagine-image-quality`、`grok-imagine-image`，可通过 `config.json` 的 `default_model` 或命令行 `--model` 覆盖）
   - 默认生视频模型：`grok-imagine-video-1.5`（同时支持 `grok-imagine-video-1.5-preview`、`grok-imagine-video-1.5-lite`、`grok-imagine-video`，可通过 `config.json` 的 `video_model` 或命令行 `--model` / `--video-model` 覆盖）
3. **执行环境**: 本技能包含标准 Node.js ES Module 脚本 `scripts/grok_imagine.mjs`。

## 交互提示与可选参数规范（使用前向用户展示）
当用户未明确指定分辨率、画质、时长等参数时，Agent 应先列出可选值让用户确认或告知当前将使用的默认值（支持对话中随时修改，如需长期记住可调用 `config set`）：
- **生图（`--type image`）**：
  - **模型 (`--model`)**：`grok-imagine-image-2.0`（默认推荐）/ `grok-imagine-image-pro` / `grok-imagine-image-quality` / `grok-imagine-image`
  - **图片分辨率 (`--resolution`)**：`1k`（默认）/ `2k`
  - **画质 (`--quality`，可选)**：`low` / `medium` / `high`
  - **画面比例 (`--aspect-ratio`)**：`16:9`（默认）/ `9:16` / `1:1` / `4:3` / `3:4` / `3:2` / `2:3`
- **生视频（`--type video`）**：
  - **模型 (`--model`)**：`grok-imagine-video-1.5`（默认推荐）/ `grok-imagine-video-1.5-preview` / `grok-imagine-video-1.5-lite` / `grok-imagine-video`
  - **视频分辨率 (`--resolution`)**：`480p` / `720p`（推荐）/ `1080p`
  - **视频时长 (`--duration`)**：`1`～`15` 秒纯整数（常用可选：`5` / `6`（默认）/ `10` / `15`）
  - **画面比例 (`--aspect-ratio`)**：`16:9`（默认）/ `9:16` / `1:1`
  - **项目主题 (`--topic`)**：用于 `YYYY-MM-DD-<主题>` 工程文件夹命名（未传时自动从 `--prompt` 提取）

## 🤖 大模型工具调用与参数规范 (LLM Call Constraints)
大模型 (Codex / Claude / Antigravity) 在构造 Shell 命令或工具调用参数时，**必须严格遵守以下类型规约**：
1. **纯整数格式 (Strict Integer Format)**：
   - 所有数值型参数（如视频时长 `--duration 6`、系统工具超时 `yield_time_ms: 120000`、`session_id` 等），**严禁写入带小数点的浮点数（例如禁止写 `6.0`, `120000.0`）**！
   - 必须使用纯整数字面量（Strict Integer），否则部分宿主客户端（如 Codex Rust 后端）会因 JSON 反序列化失败（`expected u64 / expected i32`）而中断。
2. **绝对路径规约**：
   - 图片与输出目录路径如果包含空格，必须使用双引号包裹，如 `--image "/path with space/cat.jpg"`。

## 脚本调度路径
请使用 `<skillDir>/scripts/grok_imagine.mjs` 调用脚本（在 Agent 环境中将 `<skillDir>` 解析为本 skill 的实际安装根路径）：

```bash
S=<skillDir>/scripts/grok_imagine.mjs
```

## 命令行参数与用法示例

### 1. 文生图 (Text to Image)
```bash
node $S --prompt "赛博朋克风的未来城市夜景，霓虹灯光" --aspect-ratio "16:9" --resolution "2k"
```

### 2. 多参考图图生图 / 修改图片 (Image Edit)
```bash
node $S --prompt "给图中的猫咪戴上一顶海盗帽" --images "/path/cat.jpg,/path/hat.jpg" --quality "high"
```

### 3. 文生视频 / 首帧图生视频 (Text/Image to Video)
```bash
node $S --type video --topic "海浪夕阳" --prompt "海浪拍打沙滩，夕阳余晖" --resolution "720p" --duration 6 --aspect-ratio "16:9"
```

### 4. 多参考图生成视频 / 动图 (Multi-Image Reference Video)
支持传入多张图片路径（逗号分隔）：
```bash
node $S --type video --prompt "多图连贯过渡动画" --images "/path/img1.jpg,/path/img2.jpg" --duration 10
```

### 5. 预检模式 (--dry-run) 与帮助 (--help)
```bash
# 查看完整 CLI 参数帮助
node $S --help

# 预检参数与凭证，打印 Payload 但不扣费
node $S --type video --prompt "测试" --dry-run
```

### 6. 任务恢复与进度补抓 (--check-status)
若因网络波动导致视频生成超时，可以从报错中复制 Request ID 并恢复查询下载：
```bash
node $S --check-status "req_123456789"
```

### 7. 配置管理 (`~/.shrimp/skills/leo-grok-imagine-video/config.json`)
```bash
# 查看当前持久化配置（模型与输出目录）
node $S config get

# 设置默认生图 / 生视频模型与输出目录
node $S config set --default-model "grok-imagine-image-2.0" --video-model "grok-imagine-video-1.5"
node $S config set --output-dir "~/素材/imagine" --video-output-dir "/Users/pa/project/RH/douyin"
```

## 输出目录与文件命名
1. **输出目录解析优先级**：
   - **图片**（对齐 `leo-codex-imagine`）：命令行 `--output-dir` → `~/.shrimp/skills/leo-grok-imagine-video/config.json` 中的 `output_dir` → `~/.shrimp/skills/leo-imagine-router/config.json` 中的 `output_dir` → 兜底 `./images/`。
   - **视频**（对齐 `leo-video-router`）：
     - 若命令行显式传 `--output-dir`，直接写入该目录；
     - 否则按 `config.json` 的 `video_output_dir` / `output_dir` → `~/.shrimp/skills/leo-video-router/config.json` 中的 `workspace_dir` 解析工作区根目录，并在其下创建 `<workspace_dir>/YYYY-MM-DD-<主题>/` 工程目录：
       - 生成视频落盘到 `成片/原始版/<文件名>.mp4`
       - 无参考图自动生成首帧基准图时，落盘到 `素材/<文件名>.jpg`
     - 若以上均未配置，兜底 `./videos/`。
2. **格式规约**：语义化提示词缩写 + `YYYYMMDDHHmmss` 时间戳（如 `grok_cyberpunk_city_20260723150412.jpg`），自动保持文件防重与可读性。

## Agent 回传与渲染规则 (必须执行)
1. **标准输出解析**: 脚本执行成功后会在控制台输出包含 Markdown 的文本段落。
2. **回传要求**: Agent **必须将控制台输出的原始 Markdown 语法块直接包含在回复给用户的 Message 中**（兼容 Codex / Antigravity / Claude 界面直接预览与点击播放）：
   - 图片格式：`![Generated Image](/absolute/path/to/image.jpg)`
   - 视频格式：`![Generated Video](/absolute/path/to/video.mp4)` 以及 `[▶️ 点击播放/预览视频](file:///absolute/path/to/video.mp4)`
   这样用户的 AI 客户端界面才能直接渲染预览与一键拉起播放器！

## 异常处理与恢复指引
- **401 Unauthorized / Token Missing**: 告知用户 `~/.grok/auth.json` 凭证缺失或过期，请运行 `grok` 命令重连。
- **422 Unprocessable Entity**: 检查提示词或传入的图片路径是否存在。
- **Video Poll Timeout**: 脚本会将 `Request ID` 附带在错误信息中，Agent 应告知用户，并自动调用 `--check-status "<request_id>"` 进行轮询恢复。
