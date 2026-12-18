---
name: leo-audio-router
description: Standalone, extensible audio source separation and speech denoising router managing audio-separator (BS-RoFormer/MDX-Net), demucs, and deepFilter via isolated uv tool sandboxes. Supports classified model caching under ~/project/AI-MODEL, automatic environment probing (uv, ffmpeg, hardware), lifecycle management (install/update/repair/uninstall), capability-based routing, and multi-step pipelines without depending on any gateway.
---

# Leo Audio Router（独立可扩展音源分离与语音降噪路由）

面向 Agent 与终端的**独立、可插拔音频分离与降噪中枢**，统一管理 `audio-separator`、`demucs` 与 `deepFilter`。**零网关依赖**：可随 `SKILL.md` + `scripts/` 整体复制到任意 Agent 技能目录（如 `~/.agents/skills/`、`~/.claude/skills/` 或项目 `.agents/skills/`）独立运行。

---

## 核心契约

1. **先探测，再决策（`doctor`）**：在安装或执行前，先运行 `node <skill-dir>/scripts/router.mjs doctor --json` 检查 `uv`、`ffmpeg`/`ffprobe`、硬件（CUDA / Apple Silicon / CPU）及三个引擎的就绪状态。
2. **统一分类模型主目录（`~/project/AI-MODEL`）**：
   - 配置文件默认保存在 `~/.config/leo-audio-router/config.json`（可通过 `LEO_AUDIO_ROUTER_CONFIG` 环境变量或 `--config` 覆盖；若检测到旧版 `~/.shrimp/skills/leo-audio-router/config.json` 则平滑兼容）。
   - 所有音频模型统一落盘到 `model_cache_dir`（默认 `~/project/AI-MODEL`）下的 `audio-separation/<engine>/`，同时预留 `llm/`、`speech/`、`vision/` 与 `shared-cache/{huggingface,torch}/` 供其他模型技能共用。
3. **独立沙箱安装与用户确认**：三大工具通过 `uv tool` 各自独立隔离安装，避免 PyTorch/ONNX 依赖冲突；安装或升级 PyTorch 类包（体积较大）前，先向用户说明体量并确认后再执行。
4. **原文件保护红线**：对输入音频只读处理，输出统一归档到 `output_dir`（默认 `~/素材/audio/<任务>/<日期>/<音轨名>/`）或 `--output-dir` 指定路径，**绝不覆盖或删除原文件**。

---

## 快速命令清单

```bash
ROUTER="node <skill-dir>/scripts/router.mjs"

# 1. 初始化配置与 ~/project/AI-MODEL 分类目录（首次使用推荐）
$ROUTER init --json
$ROUTER init --model-cache-dir "~/project/AI-MODEL" --output-dir "~/素材/audio" --json

# 2. 环境与引擎健康检查（加 --check-updates 联网检查 PyPI 新版）
$ROUTER doctor --json
$ROUTER doctor --check-updates --json

# 3. 生命周期管理（按引擎隔离在 uv tool 沙箱）
$ROUTER install --engine audio-separator --json
$ROUTER install --engine demucs --json
$ROUTER install --engine deepfilter --json
$ROUTER update --engine all --json
$ROUTER repair --engine audio-separator --json
$ROUTER uninstall --engine demucs --confirm --json

# 4. 查看本地 ~/project/AI-MODEL 缓存权重与推荐模型
$ROUTER models --json

# 5. 路由规划（不执行）与实际运行（支持单步或组合管线）
$ROUTER route --task vocal --input "/path/to/song.mp3" --json
$ROUTER run --task vocal --input "/path/to/song.mp3" --json
$ROUTER run --task instrumental --input "/path/to/song.mp3" --format flac --json
$ROUTER run --task stems --input "/path/to/song.mp3" --model htdemucs_6s --json
$ROUTER run --task denoise --input "/path/to/voice.m4a" --json
$ROUTER run --task vocal+denoise --input "/path/to/video.mp4" --json
```

---

## 任务路由原则（详情见 [references/engines-catalog.md](references/engines-catalog.md)）

| 用户目标 | 默认路由 | 核心说明 |
| :--- | :--- | :--- |
| 提纯人声 / 消音伴奏 / 去 BGM | `audio-separator` | 默认 BS-RoFormer（`model_bs_roformer_ep_317_sdr_12.9755.ckpt`），串音最少；仅需单轨时自动传 `--single_stem` |
| 歌曲多轨拆分（4 轨 / 6 轨） | `demucs` | 默认 `htdemucs_ft`（4 轨）；需要吉他/钢琴独立轨时选 `htdemucs_6s` |
| 说话录音 / 会议 / ASR 前降噪 | `deepfilter` | 48kHz 语音降噪（`DeepFilterNet3`）；非 `.wav` 输入由脚本自动通过 `ffmpeg` 临时转 WAV |
| 带 BGM 且含环境噪的人声提取 | `vocal+denoise` 管线 | 先由 `audio-separator` 剥离 BGM 产出人声，再自动串接 `deepfilter` 去环境底噪 |

---

## 首次缺失工具处理协议

若 `doctor --json` 显示目标引擎 `installed: false`：
1. 不要直接报错退出，向用户汇报缺失的工具、预计体量及安装命令（`uv tool install ...`）；
2. 待用户确认后执行 `install --engine <id> --json`；
3. 若 `ffmpegInstalled: false`，提醒用户先通过系统包管理器安装 `ffmpeg`（如 macOS: `brew install ffmpeg`）。

---

## 扩展新引擎 / 新模型分类

本技能采用 Adapter + Registry 架构，扩展详情见 [references/extension-guide.md](references/extension-guide.md)：
- **代码级扩展**：在 `scripts/lib/engines/` 新增适配器并在 `scripts/lib/registry.mjs` 注册；
- **零代码声明式扩展**：直接在 `~/.config/leo-audio-router/custom-engines.json` 登记新 CLI 模板即可被 `doctor` / `route` / `run` 统一纳管。
