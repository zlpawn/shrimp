# AMD Radeon Cloud 能力与限制速览

来源：`github.com/amd-aim/radeon-cloud-docs`（官方文档源仓库，2026-11 版次）+ 对
`amd-oneclick-sdk 1.1.1` 的实测。

## 三种能力面，三种凭证

| 面 | 基础 URL | 凭证 | 花积分 |
|---|---|---|---|
| Token Factory（平台托管模型） | `developer.amd.com.cn/radeon/api/v1` | `rc-` Key | 否（有每日上限） |
| 模型服务（自己实例上的 vLLM） | 实例卡片上的 `.../inference/<id>/v1` | `sk-`，每次启动新生成 | 是 |
| CLI 接口 | `.../api/cli/...` | `rcc_` 令牌 | — |
| 平台接口（控制台） | `.../api/...` | 浏览器 session | — |

本 skill **不做 Token Factory**（用户明确排除），只做「自己 GPU」这一面。

## 硬约束

- **一个账号同时只能有一个实例**。启动前必须销毁旧的。
- 实例**按小时计费**：1 GPU = 1 积分/小时，就绪后一两分钟内扣第一小时，之后每开始一小时扣一次。
- 积分用完实例会被平台删除；中国站启动时**不检查余额**，扣不出第一小时会立即被删。
- 销毁后**只有持久化 `/workspace` 保留**；pip 装的包、家目录、`/workspace` 之外的一切都会消失。
- 持久化 25 GB 与 100 GB 是两块独立存储，混用看不到对方的数据。
- 镜像自带的 ROCm 版 PyTorch 不能被 `pip install torch` 覆盖，否则 PyTorch 看不到 GPU。
- 平台会把模型服务路由到实例的 **8000 端口**，必须 `--host 0.0.0.0 --port 8000`。

## 稳定镜像

| 镜像 | 主要内容 | 适合 |
|---|---|---|
| Base | ROCm 7.2.1 · Py3.12 · PyTorch 2.9.1 · vLLM 0.16.1 | 通用开发 |
| PyTorch · Stable | ROCm 7.14.1 · PyTorch 2.12.0 | 训练/微调/跑模型 |
| PyTorch · Latest | ROCm 10.1.0 · PyTorch 2.14.0 | 要更新的特性 |
| vLLM · Stable | ROCm 7.2.3 · vLLM 0.33.0 | 自己 `vllm serve` |
| vLLM · Latest | ROCm 10.0.0 · vLLM 0.33.0 | 试用新版 ROCm |
| SGLang | ROCm 7.2.4 · SGLang 0.5.19 | 用 SGLang 部署 |
| Unsloth · Fine-tuning | Unsloth 2026.7.2 | 微调 |
| llama.cpp | llama.cpp b9766 + Unsloth | GGUF 推理 |
| ComfyUI | ComfyUI 0.45.0 | 图像/视频工作流 |

镜像会原地更新（名称不变、内容变），别只看名字判断版本，进实例后确认：

```bash
rocm-smi
python -c "import torch; print(torch.__version__, torch.version.hip, torch.cuda.is_available())"
```

`hk-dsl` 可选加速 vLLM/SGLang 的 Radeon kernel：`pip install -U hk-dsl`，日志出现 `[hk] ... routes on:` 即生效，`HK_DISABLE=1` 关闭。

## rcc CLI（1.1.1）命令树

```text
status / doctor / capabilities / credits status
auth login|status|logout        account register|list|current|use|remove
catalog list|show|search
instance create|add-key|list|status|logs|open|ssh|delete
serve list|run|status|logs|credentials|probe      ← 审核目录 vLLM（API v2）
comfy list|run|status|logs|open                   ← 审核目录 ComfyUI
exec / cp / shell                                 ← 经 SSH
apply -f / diff -f / wait / operation status
ps / describe / events
```

要点：

- 全局参数（`--json`/`--output`/`-A`/`--api-mode`）必须在**子命令之前**。
- `exec` 的命令要在 `--` 之后：`rcc exec -- rocm-smi`。
- **失败时的错误 JSON 打在 stderr**，成功结果在 stdout —— 两个流都要解析。
- 退出码：`0` 成功、`1` 服务端/网络、`2` 用法/认证、`5` 本地等待超时（服务端可能仍在进行）、`130` 被中断。
- `serve credentials --output-file PATH` 由 rcc 以 0600 写盘且不打印密钥，这是推荐做法。
- 设备码登录：`auth login --no-browser` 打印 `verification_url` 后**阻塞轮询**；加 `--quiet` 会把该事件吞掉，因此握手时不要加。

## 平台接口（控制台会话，官方文档 api/instances.md）

路径相对控制台地址。**只接受浏览器会话**。

| 操作 | Notebook | 模型服务 |
|---|---|---|
| 启动 | `POST /api/notebook/request` | `POST /api/inference` 或 `POST /api/templates/{id}/launch` |
| 状态 | `GET /api/notebook/status` | `GET /api/inference/current` |
| 日志 | `GET /api/notebook/logs` | `GET /api/inference/current/logs` |
| 销毁 | `DELETE /api/notebook/current` | `DELETE /api/inference/current` |
| 资源 | `GET /api/me/resource-labels` | — |
| 模板 | — | `GET /api/inference/templates` |
| 可挂载模型 | `GET /api/models/mountable` | — |
| 账号/积分 | `GET /api/me`（含 `credits`） | — |

`POST /api/inference` 请求体：

```json
{
  "api_model": "Qwen3-8B",
  "model_source": "modelscope",
  "start_command": "vllm serve Qwen/Qwen3-8B --host 0.0.0.0 --port 8000 --served-model-name Qwen3-8B",
  "pod_type": "one-click",
  "resource_template": "resource-16c55g1u"
}
```

`pod_type` / `resource_template` 的取值来自 `GET /api/me/resource-labels`：
`category: "resource-pool"` 的 `id` 是 `pod_type`，`category: "resource-template"` 的 `id` 是
`resource_template`。本 skill 未指定时会自动挑第一个可用项。

## 两种部署类型是互斥的（实测）

平台的「部署类型」决定你拿到什么，**二者不能同时得到**：

| | Notebook（`up`） | 模型 API（`deploy`） |
|---|---|---|
| 形态 | 带 JupyterLab 的机器 | 一个 OpenAI 兼容端点 |
| SSH | ✅ root | ❌ 没有 sshd，`exec` 报 `ssh_not_ready` |
| 控制台接口 | `/api/notebook/*` | `/api/inference/*` |
| 能跑什么 | 任何进程（训练、ComfyUI、SGLang、GGUF） | 只有 `vllm serve` |
| 托管层级 | IaaS | PaaS |

**实测证据**：用 `deploy` 起 MiniCPM5-1B 后执行 `exec "rocm-smi"` 返回
`ssh_not_ready`。这不是 bug —— `/api/inference` 起的实例根本不装 sshd。

反过来，Notebook 实例不会自动提供 OpenAI 端点。两者都要就得各起一次（各扣积分）。

## 能部署哪些模型

官方 FAQ 原话：**"vLLM 支持、并且装得进所选规格显存的模型都可以。"**

约束有两层：

1. **vLLM 是否支持该架构** —— 主流 LLM/VLM 基本都支持（`Qwen2ForCausalLM`、`LlamaForCausalLM` 等）
2. **权重能否装进显存** —— 你的账号规格 `resource-16c55g1u` 是 **1 GPU / 16 核 / 55Gi 内存**，
   GPU 为 **AMD Radeon PRO W7900，显存 48GB**

⚠️ 注意 `55Gi` 是**系统内存**，不是显存。实际显存上限 48GB。

粗略估算（bf16 每参数 2 字节，另需 KV cache，平台默认 `--gpu-memory-utilization 0.85`）：

| 规模 | bf16 权重 | 48GB |
|---|---|---|
| 7B | ~14GB | ✅ 宽裕 |
| 14B | ~28GB | ✅ 可以（已实测 MiniCPM5-1B；14B 需下载约 28GB） |
| 24B | ~48GB | ⚠️ 很紧 |
| 32B | ~64GB | ❌ 需 4-bit 量化 |
| 70B | ~140GB | ❌ 单卡不可能 |

平台审核目录里的 3 个模板（MiniCPM5-1B / MiniCPM5-2B / MiniCPM-V-4.6）都是验证过装得下的。

### 首次部署耗时（实测 Qwen2.5-14B-Instruct）

| 阶段 | 耗时 |
|---|---|
| 权重下载（28GB / 19 分片，50-60 MB/s） | 2 分 34 秒 |
| 加载进显存（实测 27.65 GiB） | 13 秒 |
| **torch.compile + CUDA graph 捕获** | **约 11 分钟** |
| 总计就绪 | 13.7 分钟 |

⚠️ **编译远比下载耗时**，这是 ROCm 上的主要等待项。只有 1 积分的场景要特别小心：
按小时计费时，首次部署 14B 会吃掉约 1/4 小时额度，之后调用才是"便宜"的。
小模型（MiniCPM5-1B）全程约 2.5 分钟就绪。

## 模型服务端点

- 中国站格式：`https://jupyter.anruicloud.com/inference/<instance-id>/v1`
- Key：`sk-...`，**每次启动都变**，实例 ID 变化时 URL 也会变。
- 只有实例所有者能调用；不能分享给别人。要公开就 `rc-tunnel` 并自己加鉴权。
- 错误：403 = Key 不对/未在服务；502 = vLLM 尚未接受连接。
- vLLM 直出，无网关过滤，所以 `/v1/completions`、`/v1/embeddings` 等都能用。

## ⚠️ rcc 的 --json「预览陷阱」（血泪教训）

`rcc` 的 `exec` 与 `cp` 在 `--json` 模式下**只打印将要执行的 SSH/scp 命令，并不执行**，
且退出码为 0。源码 `_cli/access_commands.py`：

```python
if args.json:
    _write_json({"ssh_command": command, "executed": False, ...}, out)
    return 0          # ← 直接返回，从不调用 _run(argv)
```

**造成的后果**：命令/文件传输从未发生，但调用方看到一个成功的 JSON，
里面 `executed: false` 极易被忽略。本 skill 曾因此误报成功三次。

**正确用法**：

| 用途 | 做法 |
|---|---|
| 只想预览 SSH 命令 | `rcc --json exec -- <cmd>`（此时 `executed: false` 是预期） |
| 真的要执行 | `rcc exec -- <cmd>`（**不带 --json**） |
| 要执行并拿结构化结果 | 用子进程跑 rcc，自己解析 stdout |

本 skill 已在 `rcc.mjs` 的 `execCapture()` / `copyFileReal()` 里按正确方式实现。

### 另一个坑：命令必须交给远端 shell

`rcc exec -- df -h /workspace` 会把整串当成单个可执行文件名，报
`df -h /workspace: command not found`。因为 rcc 用 `shlex.join()` 后作为单个
参数传给 ssh，远端不经过 shell 解析。

**解决**：包一层 `sh -lc '<command>'`，本 skill 的 `execCapture()` 已内置。

`cp` 同理：`rcc --json cp` 只打印 scp 命令，必须不带 `--json` 才真的传输。

## SSH

- 登录用户是 `root`，**只能密钥登录**，不支持密码。
- 公钥必须在**启动前**添加（控制台 设置 或 `rcc instance add-key`），启动后再加无效。
- **不支持端口转发**：`ssh -L/-R/-D`、跳板机都不可用，因此 VS Code / Cursor / JetBrains 远程开发无法使用。
  普通终端、`scp`、`sftp`、`rsync`、`rcc exec/ssh` 正常。
- 自带 sshd 的镜像：Base、PyTorch · Stable/Latest、vLLM · Stable/Latest、SGLang、ComfyUI。

## rc-tunnel（公开暴露 notebook 内的服务）

仅支持 notebook 内绑 `127.0.0.1`、端口 1024–65535 的 HTTP/WebSocket；每 pod 同时只能暴露一个端口；
域名固定格式 `rc-<random>.radeon.firstdg.ai`，不支持自定义；**无任何鉴权**。

```bash
/var/run/secrets/frp-self-service/install
"$HOME/.local/bin/rc-tunnel" expose --port 8081
```

## 积分（中国站）

1 开发者积分 = 1 小时算力，每天最多兑 20 个。链路：
开发者积分补给站（`points/devpoints`）→ 兑取算力（`points/redeem`）→ 拿到一长串优惠码（30 天有效）
→ 控制台「积分与用量 → 兑换积分」。优惠码不记名。
