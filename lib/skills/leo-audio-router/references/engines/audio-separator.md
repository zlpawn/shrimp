# audio-separator

封装 Ultimate Vocal Remover (UVR) 生态模型（BS-RoFormer、Mel-Band RoFormer、MDX-Net、VR Arch、Demucs）的纯 CLI 工具。

## 安装与依赖
- 非 CUDA（macOS / CPU）：`uv tool install "audio-separator[cpu]" --python 3.11`
- NVIDIA CUDA：`uv tool install "audio-separator[gpu]" --python 3.11`
- 系统依赖：`ffmpeg`（处理 `.mp3` / `.m4a` / `.mp4` 等）

## 常用模型
| 模型文件名 | 适用场景 |
| :--- | :--- |
| `model_bs_roformer_ep_317_sdr_12.9755.ckpt` | 综合最高质量人声 / 伴奏分离（默认） |
| `mel_band_roformer_kim_ft_unwa.ckpt` | 备选 RoFormer，伴奏极干净 |
| `UVR-MDX-NET-Inst_HQ_3.onnx` | ONNX 推理，速度更快 |
| `htdemucs_ft.yaml` | 在 `audio-separator` 内调用 4 轨 Demucs |

## 核心参数映射
- `--model_file_dir` → 自动指向 `~/project/AI-MODEL/audio-separation/audio-separator`（避免默认落到 `/tmp/audio-separator-models/` 重启丢失）
- `--model_filename` → 指定模型权重文件名
- `--output_dir` → 输出目录
- `--output_format` → `WAV` / `FLAC` / `MP3`
- `--single_stem` → `Vocals` 或 `Instrumental`（仅输出所需单轨）
