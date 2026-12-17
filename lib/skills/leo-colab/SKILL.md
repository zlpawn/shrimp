---
name: leo-colab
description: "用 uv 安装、检查更新、升级、回退、修复或卸载 Google Colab CLI。支持 Google 登录授权、退出、登录状态检查及网络诊断。通过官方 CLI 查询个人账号算力余额、管理 GPU/TPU 会话、远程运行 Python 或 Notebook、上传数据、下载结果和释放实例。适用于明确指定 Colab 的算力任务。跨平台选型交给 leo-gpu-cloud-router，AutoDL 生图视频交给 leo-autodl-imagine-video，Colab Enterprise 另走 Google Cloud。"
---

# Leo Colab

直接调用官方 colab，独立于网关运行。以下命令按 google-colab-cli 0.8.1 编写。参数变化时查 `colab <命令> --help` 和 `colab skill`。

## 管理本地 CLI

从技能目录调用 [scripts/cli.sh](scripts/cli.sh)，脚本使用 uv 管理的 colab。先执行 status，再按用户意图选择单项操作。仅管理 CLI 时无需登录 Google 或启动实例。

| 操作 | 命令 |
| --- | --- |
| 检查 uv、版本和 PATH | `bash scripts/cli.sh status` |
| 安装 | `bash scripts/cli.sh install` |
| 联网检查新版，不安装 | `bash scripts/cli.sh check` |
| 更新到最新稳定版 | `bash scripts/cli.sh update` |
| 安装指定版本或回退 | `bash scripts/cli.sh install 0.8.1` |
| 按当前版本重装 | `bash scripts/cli.sh repair` |
| 明确要求卸载时 | `bash scripts/cli.sh uninstall --confirm` |

记录变更前后版本。更新会解除指定版本限制。避免使用 colab update --install，它会绕过 uv 调用 pip。PATH 冲突时保留其他安装，后续用 `"$(uv tool dir --bin)/colab"` 替代 colab。卸载不会停止云端会话或撤销 Google 授权。

## 账号与诊断

从技能目录执行。账号操作使用默认 OAuth，不启动实例。

| 操作 | 命令 |
| --- | --- |
| 登录或验证已有授权 | `bash scripts/cli.sh login` |
| 验证能否查询会话 | `bash scripts/cli.sh auth-status` |
| 查询余额和消耗速率 | `bash scripts/cli.sh usage` |
| 检查 uv、CLI、PATH、网站和登录 | `bash scripts/cli.sh doctor` |
| 用户要求退出时清除本地凭据 | `bash scripts/cli.sh logout` |

## 新版 Colab API / MCP 模式（推荐，绕过旧版 `/tun/m/assign` 503）

当官方 `colab new` 走旧版 `/tun/m/assign` 返回 503 时，可使用集成的 [scripts/api.py](scripts/api.py) 直连 `https://colaboratory.googleapis.com/mcp`（复用 `colab` OAuth 凭据 + 已启用 `colaboratory.googleapis.com` 的 GCP 配额项目 `X-Goog-User-Project`）：

| 操作 | 命令 |
| --- | --- |
| 绑定默认 GCP 配额项目 | `bash scripts/cli.sh api set-project <GCP_PROJECT_ID>` |
| 查询可用硬件规格与资格 | `bash scripts/cli.sh api specs` |
| 列出当前活跃运行时 | `bash scripts/cli.sh api runtimes` |
| 创建 GPU 运行时 | `bash scripts/cli.sh api create --gpu L4`（支持 `A100` / `L4` / `T4` / `G4`，加 `--high-mem` 请求高内存；临时无库存时可加 `--wait --retries 10 --interval 15` 温和轮询） |
| 远程执行 Python 代码 | `bash scripts/cli.sh api exec <runtime> --code "..."` 或 `--file ./job.py` |
| 释放运行时 | `bash scripts/cli.sh api delete <runtime>` |

login 必须在用户可操作的交互终端运行。macOS 尝试打开 Google 页面，未自动打开时使用终端内的链接。让用户在 Google 页面授权并直接向终端粘贴授权码，输入隐藏。禁止在聊天中索取授权码。登录后会再次非交互查询会话，验证凭据可复用。logout 不会停止实例或撤销 Google 账号中的应用授权。

auth-status、usage 和 doctor 不进入交互登录。返回 3 表示需要授权，其他错误需检查网络、钥匙串或权限。不要把网络故障判断为未登录。已有 ADC 的用户明确指定时直接用 `colab --auth=adc sessions` 等命令。不要用 `colab auth` 做本地登录。

## 查询云端状态

在用户的任务目录运行 `colab sessions`，保持本地相对路径正确。

只查状态时到此为止。报告活跃会话、余额和消耗速率，缺失项标明未知。余额不能证明某张卡有库存。没有申请或运行授权时不要开机探测。

## 按任务选择执行方式

- 仅需控制台输出，或脚本自己把结果保存到已授权的持久存储时，用一次性任务。默认结束后释放，临时磁盘也随之丢失。
- 需要取回文件、多步调试或保留环境时，用具名会话。
- 用户要求复用时先查 `colab status -s "$session"`，确认目标和硬件。复用的会话默认保留。用户仅要求开机时报告名称和状态，保持运行。
- 示例中的 T4、脚本和路径替换为实际需求。按 `colab new --help` 核实型号。配额不足时报告原因，不循环抢占、购买额度或擅自升级规格。

### 一次性任务

```sh
colab run --gpu T4 train.py
```

如果本地命令中断，重新查询 sessions 确认是否已释放，避免重复提交。

### 具名会话

逐步执行，每步检查结果。把生成的会话名称记录到任务上下文，跨终端调用时重新设置变量。只上传任务所需且获准传输的文件，不上传整个项目、密钥或无关数据。

```sh
session="leo-$(uuidgen | tr '[:upper:]' '[:lower:]' | cut -c1-12)"
echo "$session"
colab new -s "$session" --gpu T4
colab status -s "$session"
echo '!nvidia-smi' | colab exec -s "$session"
```

如果创建超时，先核对 sessions 和目标状态，避免重复开机。下例假设 job.py 读取 /content/input.csv 并生成 /content/result.csv。按需调整文件名和校验方式。

```sh
colab upload -s "$session" ./input.csv /content/input.csv
colab exec -s "$session" -f ./job.py
colab download -s "$session" /content/result.csv "./result-$session.csv"
test -s "./result-$session.csv"
```

核对结果格式、数量或校验和。执行本地 .ipynb 时同样用 exec -f，并检查本地输出 Notebook。脚本依赖的数据文件需另行上传。

### 公网隧道与本机代理继承

在 Colab 实例内通过 `cloudflared`（`*.trycloudflare.com`）等 Cloudflare 隧道暴露服务时，本机直连可能因 TLS/SNI 阻断失败（如 `SSL_ERROR_SYSCALL`）。从本机（`curl`、脚本或网关）访问 Cloudflare 隧道地址时，**尽量继承用户电脑配置的代理**：
1. 优先读取环境变量 `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY`（及其小写形式）；
2. 若环境变量未设置，自动探测系统代理：macOS 通过 `scutil --proxy` 读取已启用的 `HTTPSProxy` / `HTTPProxy` / `SOCKSProxy`（`HTTPEnable=1` / `HTTPSEnable=1` / `SOCKSEnable=1`），Windows 读取注册表 `HKCU\Software\Microsoft\Windows\CurrentVersion\Internet Settings` 中 `ProxyEnable=1` 时的 `ProxyServer`。

## 释放和异常处理

仅释放本任务新建且无需保留的会话，或用户明确要求停止的目标。停止会删除临时文件。目标不清时先列出候选，不使用全量停止。下载失败时先重试取回，仍失败且有未保存成果时保留并提示消耗。任务失败且无待取回数据时也要清理本次临时会话。

```sh
colab stop -s "$session"
colab sessions
```

确认目标已消失再报告释放成功。汇报实际硬件、任务结果、本地路径、仍活跃的会话和已知费用信息。未验证的结果明确标记。
