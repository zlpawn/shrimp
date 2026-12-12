---
name: leo-gemini-api-cli
description: >
  安装与更新本机 gemini-api CLI，并用 gemini-api install-skill 安装与该二进制同版本的官方 gemini-api-cli skill。
  用户要调用 Gemini API CLI（生文、生图、视频、音乐、语音、分析、转写、Deep Research、托管 agent）时，先用本机 CLI 现查模型目录和思考档位，出示选择卡等用户选定，再读取官方 skill 执行。
  本 skill 不写调用命令。触发：/leo-gemini-api-cli、安装 gemini-api、更新 gemini api cli、安装官方 gemini skill、有哪些模型、思考档位。
---

# Leo Gemini API CLI

本 skill 只做三件事：安装或更新 `gemini-api`、用该二进制安装官方 skill、在每次调用前让用户选定模型和思考档位。调用方式只读官方 `gemini-api-cli` 的 `SKILL.md`。

不要在这里记录子命令、媒体参数、轮询或请求体示例。不要运行 `gemini-api configure` 或 `gemini-api auth login`。不要向用户索取 API key，也不要在命令或对话里写入 key。不要从 GitHub `main` 复制官方 skill；那份文本可能和已安装的 CLI 不一致。官方 skill 以当前二进制里 `install-skill` 写出的文件为准。

## 1. 探测 CLI

```bash
command -v gemini-api
gemini-api version -o json
curl -fsSL https://api.github.com/repos/google-gemini/gemini-api-cli/releases/latest
```

本地版本与发布标签对比时去掉标签前缀 `v`。网络失败时说明查不到最新版，不要假装已是最新。

## 2. 安装或更新 CLI

用户要求安装、更新，或调用时发现命令不存在、本地版本低于最新发布，先说明将执行的命令和目标目录，得到同意再装。用户本轮已经明确说「安装」或「更新」时，直接执行。

已有二进制时，装回它所在的目录，避免另装一份：

```bash
export GEMINI_INSTALL_DIR="$(dirname "$(command -v gemini-api)")"
curl -fsSL https://raw.githubusercontent.com/google-gemini/gemini-api-cli/main/scripts/install.sh | bash
```

尚未安装时不要设置 `GEMINI_INSTALL_DIR`，让官方脚本自己选择目录。只有用户要求固定版本时才设置 `GEMINI_VERSION`。

装完后重新执行 `gemini-api version`。若脚本提示不在 `PATH` 中，把安装目录告诉用户，并给出需要写入 shell 配置的那一行；用户没要求改 shell 配置时不要改。

CLI 一旦升级，接着做第 3 节，用新二进制覆盖官方 skill。

## 3. 安装官方 skill

先看帮助和将要写入的路径，不要手抄 agent 名单：

```bash
gemini-api install-skill --help
gemini-api install-skill --agent all --global --dry-run
```

默认方案是 `gemini-api install-skill --agent all --global`。它把二进制内嵌的 skill 写到各 agent 的用户目录。其中 Codex 的全局路径是 `~/.agents/skills/gemini-api-cli/SKILL.md`，本环境从这里加载。用户只要其中几家 agent，或只要当前仓库时，改用 `--help` 里的 `--agent`，并去掉 `--global`。

官方 skill 缺失、或 CLI 刚升级过时，展示 dry-run 路径。用户本轮已经要求安装官方 skill 时直接执行；否则等用户同意再执行。

交接时读取的文件，按这个顺序取第一份存在的：

1. `~/.agents/skills/gemini-api-cli/SKILL.md`
2. dry-run 刚刚打印的其他 `SKILL.md`

读完再执行。文件不存在就先完成本节，不要凭记忆调用。

## 4. 认证

```bash
gemini-api whoami
```

API key 未设置时停下来。告诉用户到 <https://aistudio.google.com/docs/api-key> 自己创建，然后在自己的终端运行 `gemini-api configure`。创建完成前不要发调用请求。

`whoami` 会打码显示来源。环境变量会压过钥匙串；来源不是用户预期的那个时，告诉用户是 `[env]`、`[keyring]` 还是 `[config]`，不要复述密钥内容。

## 5. 选择卡

用户只要求安装或更新 CLI、或只要求安装官方 skill 时，跳过本节。

除此之外，每次即将调用模型前都先出示选择卡，包括用户已经说了模型和任务的情况。用上一轮的选择时，卡片上标出「沿用」，用户回复沿用即可，不要再追问一遍。

模型目录用离线目录，不要手写模型表：

```bash
gemini-api models
```

思考档位用当前 CLI 的 schema，不要手写枚举：

```bash
gemini-api generate --schema | jq -r '
  .["$defs"].ThinkingLevel as $t | .["$defs"].ThinkingSummaries as $s
  | "THINKING",
    ([$t.enum, $t["x-google-enum-descriptions"]] | transpose[] | "  \(.[0]): \(.[1])"),
    "SUMMARIES",
    ([$s.enum, $s["x-google-enum-descriptions"]] | transpose[] | "  \(.[0]): \(.[1])")
'
```

卡片保持 CLI 原来的分组和每行说明。目录里标了 `(default)` 的项作为建议项标出。思考档位与摘要原样列出。

用户选定或沿用一个模型后，先查这一条再交给官方 skill：

```bash
gemini-api models get <id> -o json --jq '{name,displayName,description,thinking,inputTokenLimit,outputTokenLimit,supportedGenerationMethods}'
```

`thinking` 为 false 时，不要为这个模型询问思考档位。为 true 时，卡片上的档位必须有一个被选定或沿用。不要对目录里的每个模型都调用 `models get`。

用户还没选定，也没说沿用时，不要发调用请求。

## 6. 输出目录与配置持久化（参考 `leo-codex-imagine`）

本 skill 采用与 `leo-codex-imagine` 一致的轻量目录结构与持久化配置：

```text
leo-gemini-api-cli/
├── SKILL.md
└── scripts/
    └── config.mjs   # ~/.shrimp/skills/leo-gemini-api-cli/config.json (0600) 读写与落盘路径解析
```

* **配置文件**：`~/.shrimp/skills/leo-gemini-api-cli/config.json`（权限 `0600`）
* **默认输出根目录**：`~/素材/imagine`（支持 `~` 自动展开为当前用户家目录；未配置本文件时，会依次尝试复用 `~/.shrimp/skills/leo-imagine-router/config.json` 的 `output_dir`，最后兜底 `~/素材/imagine`）
* **配置结构**：
  ```json
  {
    "output_dir": "~/素材/imagine",
    "folder_structure": "flat"
  }
  ```
  `folder_structure` 默认为 `flat`（直接落在 `output_dir` 下，与 `leo-codex-imagine` 一致）；也支持设为 `date`（按 `YYYY-MM-DD` 建子目录）。
* **路径解析与管理**（执行产图、SVG 分层、音频、音乐、视频、转写等落盘任务前运行）：
  ```bash
  # 查看当前配置与实际展开后的目录
  node <skillDir>/scripts/config.mjs get
  # 修改并持久化默认输出目录（若用户明确要求改默认目录时使用）
  node <skillDir>/scripts/config.mjs set --output-dir "<path>"
  # 解析单文件落盘路径（或加 --bundle 解析多文件目录，如 svg_layering）
  node <skillDir>/scripts/config.mjs resolve --topic "<主题>" --ext png --mkdir
  node <skillDir>/scripts/config.mjs resolve --topic "<主题>" --bundle --mkdir
  ```
* 用户在对话中临时指定了目录时，通过 `--output-dir "<path>"` 优先使用该目录；仅当用户要求记住新目录时才调用 `config.mjs set` 回写持久化。

## 7. 交接

读取第 3 节的官方 `SKILL.md`，只按那份文件执行。传给它的选择包括：

- 模型 id
- 用户选了思考档位时，`generation_config.thinking_level`
- 用户选了摘要时，`generation_config.thinking_summaries`
- 涉及文件产出时，先由第 6 节的 `scripts/config.mjs resolve` 计算落盘路径（`outArg`），再按官方 `SKILL.md` 的输出方式写入该目标，避免散落在当前仓库或临时目录。

官方 skill 已说明 `--body` 可以带 `generation_config`。按它的合并方式传入上述字段。官方 skill 没写到的参数，先看对应子命令的 `--help`，不要在本 skill 里补调用说明。

## 8. 只做安装时怎么回报

报告二进制路径、本地版本、最新发布标签、官方 skill 的写入路径，以及 `whoami` 的来源标签。不要附带选择卡。
