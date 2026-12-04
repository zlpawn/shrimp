---
name: leo-flow-video
description: 驱动 Google Flow (flow.google.com / Veo 视频工作台) 引擎进行 AI 视频生成、画幅与画质控制、单批次点数优化、渲染进度监听与本地媒体资产标准化归档。当用户提到 Google Flow、Flow 视频生成、flow.google.com、Veo 视频生成、下载 Flow 视频或使用 /leo-flow-video 时使用。
---

# Google Flow AI 视频生成与归档 Skill (`leo-flow-video`)

完全脱离外部付费网关、借助本机 Chrome 原生 CDP 通道直接驱动 Google 官方 AI 创意工作室与 Veo 视频工作台（`flow.google.com`）的自动化视频生成与全资产归档工具。

## 前置依赖：leo-lantern

本 skill 不内置浏览器驱动，所有页面操作都通过 **leo-lantern** 的 CLI 完成。
启动时会**自动查找**它的位置，顺序如下：

1. `PATH` 里的 `leo-lantern` 可执行文件；
2. 用户全局 skills 安装目录：`~/.agents`、`~/.claude`、`~/.shrimp`、`~/.gemini` 下的 `skills/leo-lantern`；
3. 扫描上述 skills 根目录，找带 `scripts/cli/index.mjs` 的 lantern 目录（容忍改名或自定义安装位置）。

**如果三处都找不到，脚本会抛出 `LEO_LANTERN_NOT_FOUND` 并停止。此时 agent 应当：**

- 主动告知用户「本功能需要 leo-lantern 提供的浏览器自动化能力」；
- 询问用户是否要安装 leo-lantern，**不要**自行猜测路径或跳过依赖；
- 用户确认安装后，确保其 CLI 位于 `<skill>/scripts/cli/index.mjs` 就能被自动发现；
- 若用户已装在非常规位置，可用环境变量 `LEO_LANTERN_CLI` 指向其入口文件。

> 换句话说：**leo-lantern 是明确的依赖，只是位置不写死**。先自己找，找不到再请用户决定。

## 核心设计与特性

1. **真实会话与免登录负担（Zero-Login）**：
   - 自动接管本机 Chrome 中已登录的 Google 账号（包括 Google One Pro 会员），100% 免疫人机验证；
   - 自动探测并复用当前标签页已打开的项目或指定项目 ID。
2. **精准省点数控制（Cost Optimization）**：
   - 自动在参数抽屉中将默认批次从 `x2`（消耗 120 点）强制纠偏为 **`x1`（单次消耗仅 60 点）**，点数消耗直降 50%。
3. **穿透 ProseMirror 编辑器注入**：
   - 无损穿透富文本输入框注入多行提示词，派发原生可信 InputEvent 激活底层 Angular 状态机与提交按钮。
4. **规范中文子目录结构（对齐抖音/短视频项目工程规范）**：
   - 默认存储于 `~/素材/google-flow/YYYY-MM-DD-flow_<提示词简写>/`；
   - 采用纯中文标准化分级子目录：`成片/原始版`、`成片/发布版`、`成片/封面`、`素材/视频分镜`、`音频`、`字幕`；
   - 规范沉淀 `脚本.md`、`交付记录.md`（含 B站/抖音/小红书 3-Pick 分发战术矩阵）以及 `生成事实.json`；
   - **纯净落盘**：无任何多余状态图/审核截图干扰。
5. **动态目录记忆与零硬编码路径**：
   - 默认存储于 `~/素材/google-flow`（动态解析至用户主目录下的 `素材/google-flow`），支持 CLI `--out` 动态指定并自动持久化记忆到 `~/.shrimp/skills/leo-flow-video/config.json`。
6. **提供 `--dry-run` 预览截停**：
   - 支持前置配置参数、注入提示词并核对后自动截停，**不扣除任何点数**。

---

## 目录结构

```text
leo-flow-video/
├── SKILL.md
├── package.json
├── references/
│   └── flow-modules.md          # 角色/场景模块实测探测记录与踩坑约束
└── scripts/
    ├── cli.mjs                  # 命令行入口 (leo-flow-video)
    └── lib/
        ├── config.mjs           # 配置持久化与路径解析 (~/.shrimp/skills/leo-flow-video/config.json)
        ├── flow-driver.mjs      # 动态嗅探 leo-lantern 并驱动 Google Flow
        ├── character-driver.mjs # 角色库导入（媒体选择器 → 命名 → 落库）
        └── archiver.mjs         # 规范工程目录规划与交付记录沉淀
```

---

## 快速上手与 CLI 命令

将 `<skillDir>` 解析为本 Skill 安装根目录，直接通过 Node.js 执行：`node <skillDir>/scripts/cli.mjs`。

### 1. 文生视频并全自动归档（标准 16:9，默认 720p，单批次 x1）
```bash
node <skillDir>/scripts/cli.mjs --prompt "两只机械赛博猫在霓虹街道上跑酷，4k电影质感"
```

### 2. 生成竖屏短视频（9:16，适合小红书/抖音/Reels）
```bash
node <skillDir>/scripts/cli.mjs --prompt "雨滴落在荷叶上的微距特写，电影质感慢动作" --ratio 9:16
```

### 3. 自定义归档根目录（会自动记忆）
```bash
node <skillDir>/scripts/cli.mjs --prompt "极光掠过雪山" --out ~/素材/google-flow
```

### 4. 预览核对模式（配置参数并填入提示词，不扣点数）
```bash
node <skillDir>/scripts/cli.mjs --prompt "太空飞船穿过星云" --dry-run
```

### 5. 查看与修改默认配置
```bash
# 查看当前配置
node <skillDir>/scripts/cli.mjs config get

# 修改默认输出目录或默认清晰度
node <skillDir>/scripts/cli.mjs config set --output-dir "~/素材/google-flow" --default-resolution "720p"
```

### 6. 出角色定妆图并入库（两种方式，均 0 点数）
```bash
# 方式 A：一步原生生成角色人像并命名落库（走 /character 页，0 点数）
node <skillDir>/scripts/cli.mjs --character-generate --character "银渐层公猫" \
  --prompt "银渐层公猫定妆照，银白色短毛，脸型清瘦" \
  --personality "四岁银渐层公猫，沉稳老练的拳手"

# 方式 B：两步（先在项目内出定妆图归档本地，再挑选导入角色库）
node <skillDir>/scripts/cli.mjs --prompt "银渐层公猫定妆照，银白色短毛，脸型清瘦" --mode image
node <skillDir>/scripts/cli.mjs --character "银渐层公猫" \
  --personality "四岁银渐层公猫，沉稳老练的拳手" \
  --media "Cat standing in boxing ring"
```

> 角色定妆图以「图片」模式生成，**不消耗点数**；导入角色库同样 0 点数。
> 跨镜头保持同一只猫的形象时走这条路，而不是重复跑文生视频。

### 7. 角色库管理（全部 0 点数）
```bash
# 列出项目内所有角色
node <skillDir>/scripts/cli.mjs --character-list

# 重命名
node <skillDir>/scripts/cli.mjs --character-rename "旧名称" --to "新名称"

# 删除（--all 清掉所有同名残留）
node <skillDir>/scripts/cli.mjs --character-delete "未命名的角色" --all

# 批量创建，用 "名称:素材关键词" 给每个角色指定不同素材
node <skillDir>/scripts/cli.mjs --characters "银渐层公猫:Cat standing in boxing ring,奶牛猫:Cat wearing Chinese martial arts"
```

---

## 参数说明

| 参数 | 简写 | 说明 | 默认值 |
| :--- | :--- | :--- | :--- |
| `--prompt` | `-p` | 视频生成提示词（必填） | - |
| `--prompt-file`| `-f` | 从外部文本读取提示词（与 `--prompt` 二选一） | - |
| `--ratio`, `--aspect` | `-r` | 画面比例：`16:9`（横屏）或 `9:16`（竖屏） | `16:9` |
| `--res`, `--resolution`| - | 视频清晰度：`720p` 或 `360p` | `720p` |
| `--count` | `-n` | 单次生成批次（默认 `1`，最省点数） | `1` |
| `--mode` | `-m` | 生成模式：`video`（15 秒视频，60 点）或 `image`（定妆图，**0 点**） | `video` |
| `--with-characters` | `--ref-characters` | 生成视频/图片前挂载已有角色资产（逗号分隔，首片段也可直接锁定人脸） | - |
| `--character-generate` | - | 一步原生创建角色并生成人像（走 `/character`，需配合 `--prompt`，**0 点**） | `false` |
| `--character` | - | 角色导入/命名：配合 `--character-generate` 指定角色名，或单独使用导入已有定妆图（**0 点**） | - |
| `--personality` | - | 配合 `--character`：角色行为举止/人设描述 | - |
| `--media` | - | 配合 `--character`：素材标题关键词（缺省取 `--prompt` 前 20 字） | - |
| `--characters` | - | 批量创建角色，`"名称:素材关键词,名称:素材关键词"` | - |
| `--character-list` | - | 列出项目内所有角色 | - |
| `--character-rename` | - | 重命名角色，需配合 `--to <新名>` | - |
| `--to` | - | 配合 `--character-rename`：新名称 | - |
| `--character-delete` | - | 删除指定角色（移至回收站） | - |
| `--all` | - | 配合 `--character-delete`：删除所有同名残留 | - |
| `--project`, `--url` | `-u` | 指定 Flow 项目 URL 或 ID（缺省自动接入当前打开的项目） | - |
| `--out` | `-o` | 资产归档根目录（支持环境变量 `LEO_FLOW_VIDEO_OUT` 覆盖） | `~/素材/google-flow` |
| `--timeout` | `-t` | 最大等待云端渲染时间（秒） | `360` |
| `--dry-run` | - | 仅校验参数与注入提示词，不触发真实生成，不扣点数 | `false` |
| `--help` | `-h` | 查看帮助文档 | - |

---

## 资产归档规范 (参考抖音/短视频项目工程规范)

每个视频任务均会以独立中文文件夹沉淀，结构如下：
```text
~/素材/google-flow/
└── 2026-11-28-flow_两只机械赛博猫在霓虹街道/
    ├── 成片/
    │   ├── 原始版/
    │   │   └── 两只机械赛博猫在霓虹街道_16x9_720p.mp4   # Google Flow 原生生成并下载的原画视频
    │   ├── 发布版/                                  # 预留发布版（含字幕合成）
    │   └── 封面/                                    # 预留封面目录
    ├── 素材/
    │   └── 视频分镜/                                # 预留视频分镜资产
    ├── 音频/                                        # 预留音频/配音
    ├── 字幕/                                        # 预留字幕文件
    ├── 脚本.md                                      # 分镜规格与视听设想
    ├── 交付记录.md                                  # 交付存证报告与多平台 3-Pick 分发战术矩阵
    └── 生成事实.json                                # 机器可读结构化元数据
```

---

## Flow 引擎的三大内容模块（角色 / 场景 / 视频）

`flow.google.com` 同一项目下有三个内容模块，现已全部打通自动化驱动，详见 [`references/flow-modules.md`](references/flow-modules.md)：

| 模块 | 路由 | 用途 | CLI 支持 |
| :--- | :--- | :--- | :--- |
| 视频 | `/project/<id>` | 文生视频，单次 15 秒 | ✅ 已支持 |
| 图片 | `/project/<id>`（模式切「图片」） | 定妆图，Nano Banana 2.1，**免费** | ✅ 已支持 `--mode image` |
| 角色 | `/project/<id>/character` | 复用定妆图并落库，供跨镜头复用 | ✅ 已支持 `--character` / `--characters`（0 点数） |
| 场景 | 顶部 `+` → 「新建场景」 | 多片段时间线编辑器，串联成更长成片 | ✅ 已支持（`--scene-create` / `--scene-clips` / `--scene-generate` / `--scene-characters` / `--scene-export`） |

四个要点：

1. **点击侧栏"场景"不改变 URL**，只是同路由内切换视图；不能用 `location.href` 判断当前模块。
2. **角色模块产出的是图片（Nano Banana 2.1），不是视频**；官方文案明确它用于"制作风格一致的视频"。
3. 需要**跨镜头角色一致性**（如固定角色贯穿全片）时，正确路径是先建角色资产 →
   用 `--mode video --with-characters "银渐层公猫,奶牛猫" --prompt "..."` **第 1 个片段就能直接挂角色生成** → 拖入场景后，再用 `--scene-generate --scene-characters "银渐层公猫,奶牛猫" --prompt "..."` 走「延续镜头」逐片段生成。
4. **0 片段空场景下提示框为只读**：新建空场景时必须先有至少 1 个起始片段，才能解锁场景内提示词编辑与「延续镜头」；因此首片段建议直接带 `--with-characters` 在项目页生成好再加入场景。

---

## Agent 返回结果格式 (JSON)

执行成功时，标准输出将输出规范的 JSON 供上层 Agent 链式消费：

```json
{
  "ok": true,
  "videoPath": "<homeDir>/素材/google-flow/2026-11-28-flow_cyberpunk_cat/成片/原始版/cyberpunk_cat_16x9_720p.mp4",
  "saveDir": "<homeDir>/素材/google-flow/2026-11-28-flow_cyberpunk_cat",
  "fileSizeMB": "8.58",
  "prompt": "两只机械赛博猫在霓虹街道上跑酷，4k电影质感",
  "ratio": "16:9",
  "resolution": "720p",
  "count": 1,
  "pointsCost": 60,
  "metadataPath": "<homeDir>/素材/google-flow/2026-11-28-flow_cyberpunk_cat/生成事实.json",
  "deliveryReportPath": "<homeDir>/素材/google-flow/2026-11-28-flow_cyberpunk_cat/交付记录.md",
  "scriptPath": "<homeDir>/素材/google-flow/2026-11-28-flow_cyberpunk_cat/脚本.md"
}
```
