# demucs

Meta Research 开源的混合波形 + 频谱 Transformer 音源分离工具。

## 安装与依赖
- 安装命令：`uv tool install demucs --python 3.11`
- 系统依赖：`ffmpeg`（读写非 WAV 音频）

## 常用模型
| 模型名称 | 适用场景 |
| :--- | :--- |
| `htdemucs_ft` | 微调版 4 轨分离（`vocals` / `drums` / `bass` / `other`），默认推荐 |
| `htdemucs` | 标准 4 轨模型，速度更快 |
| `htdemucs_6s` | 6 轨分离（额外包含 `guitar`、`piano`） |

## 核心参数与缓存映射
- `TORCH_HOME` 环境变量 → 自动注入为 `~/project/AI-MODEL/audio-separation/demucs`（权重落盘于 `hub/checkpoints/`）
- `-n <model>` → 指定模型
- `-o <dir>` → 输出根目录
- `--two-stems vocals` → 仅输出人声与伴奏两轨
- `--mp3` / `--flac` → 指定导出格式（默认 WAV）
