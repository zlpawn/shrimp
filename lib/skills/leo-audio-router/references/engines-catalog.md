# Engines Catalog — 能力画像与路由决策矩阵

## 1. 引擎定位对比

| 引擎 ID | 底层 CLI | 核心强项 | 原生采样率 | 模型缓存子目录 (`~/project/AI-MODEL/...`) |
| :--- | :--- | :--- | :--- | :--- |
| `audio-separator` | `audio-separator` | 高保真音乐人声/伴奏分离（BS-RoFormer / Mel-Band RoFormer / MDX-Net / VR） | 44.1 / 48 kHz | `audio-separation/audio-separator/` (`--model_file_dir`) |
| `demucs` | `demucs` | 稳定快速的 4 轨（人声/鼓/贝斯/其他）与 6 轨（+吉他/钢琴）乐器分轨 | 44.1 / 48 kHz | `audio-separation/demucs/` (`TORCH_HOME`) |
| `deepfilter` | `deepFilter` / `deep-filter` | 轻量高效的纯语音环境降噪（键盘声、风声、底噪、混响抑制），适合 ASR 前处理 | 48 kHz | `audio-separation/deepfilter/` (`XDG_CACHE_HOME`) |

## 2. 动态路由原则

1. **人声 / 伴奏优先 `audio-separator`**：在人声与伴奏分离纯净度上，BS-RoFormer 和 Mel-Band RoFormer 显著优于经典 4 轨模型；仅需一轨时务必使用 `--single_stem`。
2. **多乐器拆轨优先 `demucs`**：需要同时拿齐 `vocals` / `drums` / `bass` / `other`（或 6 轨加吉他、钢琴）时用 `demucs`。
3. **纯语音去噪用 `deepfilter`**：说话录音、会议、播客、外录人声不要拿音乐分轨模型硬切，用 `deepFilter` 保留人声自然度且速度极快。
4. **复杂视频/混音人声走组合管线**：遇到既有背景音乐又有环境杂音的录音，优先走 `--task vocal+denoise`（`audio-separator` → `deepfilter`）。

## 3. 各引擎详细说明书

- [engines/audio-separator.md](engines/audio-separator.md)
- [engines/demucs.md](engines/demucs.md)
- [engines/deepfilter.md](engines/deepfilter.md)
