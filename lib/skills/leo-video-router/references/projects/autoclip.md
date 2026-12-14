# autoclip

仓库：https://github.com/zhouxiaoka/autoclip

## 适合

- 长视频/播客/讲座/课程/直播回放的「高光切片与多平台发布包制作」（给定 YouTube/B 站链接或本地长视频路径，自动产生成片、封面、发布文案与 ZIP 发布包）。
- OBS 游戏录屏或直播回放的高光切片提取。
- 零 API Key 模式下由当前宿主 Agent 阅读 `autoclip ingest` 转写字幕并规划切片时间轴，再交由 `autoclip render` 使用本地模板与 3D 景深引擎出片。

## 不适合

- 真人口播去口癖精剪、多语配音本地化、参考视频复刻混剪或档案纪录片编排 → 交给 `OpenMontage`。
- 从零根据文本主题生成全新竖屏信息流混剪 → 交给 `MoneyPrinterTurbo`。
- 需要 AI 生成人物表演 → 交给 `hypit`。

## 安装

- **CLI 优先安装（推荐，无需下载桌面端、不启用 MCP）**：
  ```bash
  uv tool install autoclip-mcp
  ```
  注：`autoclip-mcp` 是 PyPI 发行包名，安装后会暴露 `autoclip`（CLI）与 `autoclip-mcp`（MCP）两个入口；日常仅使用 `autoclip` CLI 即可，无需挂载 MCP Server。依赖系统 `ffmpeg` / `ffprobe`。
- **源码仓库（可选）**：`git clone https://github.com/zhouxiaoka/autoclip.git <目录>`，默认目录 `~/.shrimp/leo-video-router/autoclip`（已有本地目录可用 `registry.py register autoclip <目录>` 登记）。
- 桌面端（可选）：可在 GitHub Releases 下载 macOS Apple Silicon (`.dmg`) 或 Windows x64 (`.exe`) 安装包。

## 更新

- 通过 `leo-video-router` 一键更新（自动同步源码 `git pull --ff-only` 与 `uv tool upgrade autoclip-mcp`）：
  ```bash
  python3 <本 skill 目录>/scripts/registry.py update autoclip
  ```
- 仅更新全局 CLI：`uv tool upgrade autoclip-mcp`。

## 交接

- 项目根目录取 `python3 <本 skill 目录>/scripts/registry.py locate autoclip`（Windows 用 `python`）输出的 `path`。
- 入口优先读项目内 `skills/autoclip/SKILL.md`（若仅需原始切片合集或 Upload-Post，改读 `skills/autoclip/references/legacy.md`）。
- 调用方式（默认直接走 CLI，不依赖 MCP）：
  1. 标准出片：`autoclip produce <source> --platform douyin --json` + `autoclip outputs <PROJECT_ID> --export-kits`；
  2. 零 API Key 两步模式：`autoclip ingest <source>`（本地下载+转写）→ 宿主 Agent 读字幕生成 `plan.json` → `autoclip render <project_id> --plan plan.json`；
  3. 单次只提交一条 `source`（不要并行提交多个任务）；CLI 未传 `--template` 时默认 `classic`，如需与桌面端默认杂志风一致需显式传 `--template editorial` 或具体目录模板 ID。

## 音频

- 保留原片人声与对话，不做外部 TTS 替换；本地转写优先使用内置 `faster-whisper` / `SenseVoice`。

## 注意

- 首次运行前建议检查 `autoclip --version`、`ffmpeg`、`ffprobe` 与模型配置（`AUTOCLIP_API_KEY` 或无 Key 两步模式）。
- 产物默认包含：平台成片 `.mp4`、封面图、发布文案及 ZIP 发布包，交接给 `leo-video-router` 时将成片归档至 `<工程目录>/成片/原始版/`（若 AutoClip 已烧录字幕，Step 7 不再重复压制）。
