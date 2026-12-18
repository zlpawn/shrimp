# deepFilter (DeepFilterNet)

专注 48kHz 实时语音增强与背景降噪的轻量深度学习工具。

## 安装与变体
- Python CLI：`uv tool install deepfilternet --python 3.10`（提供 `deepFilter` 命令）
- Rust 原生二进制（可选）：若 PATH 中已安装 `deep-filter`，`doctor` 与 `run` 会自动识别并兼容调用。

## 常用模型
- `DeepFilterNet3`：效果最好的通用语音降噪（默认）
- `DeepFilterNet2`：经典轻量版

## 核心参数与预处理
- `-o <dir>` → 输出目录
- `-m <model>` → 指定模型名或模型目录
- 缓存环境变量：`XDG_CACHE_HOME` 与 `TORCH_HOME` 指向 `~/project/AI-MODEL/audio-separation/deepfilter`
- 格式兼容：若输入不是 `.wav`（例如 `.mp3` / `.m4a` / `.mp4`），`router.mjs` 会先通过 `ffmpeg` 在临时目录转为 48kHz 16-bit WAV 处理，结束后自动清理临时文件。
