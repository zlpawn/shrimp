---
name: leo-gpu-cloud-router
description: 多云 GPU 算力路由中枢。以官方 CLI 与开放接口为执行层，随时启停远程 GPU 实例、SSH 跑命令、部署平台审核模型或任意 HuggingFace/ModelScope 权重（vLLM），并直接调用部署好的 OpenAI 兼容端点。可插拔 provider 架构，当前接入 AMD Radeon Cloud，未来平滑扩展 RunPod / Modal / Vast / AutoDL。按时计费，任务收尾自动销毁停止扣费。
---

# leo-gpu-cloud-router

多云 GPU 算力路由中枢。**完全独立运行，不依赖网关**：只需 Node 18+，
各平台的官方 CLI 由 `uv` 免安装拉起，或经用户同意后安装。

## 触发时机

用户想：租 GPU 跑训练/推理/脚本、把模型部署成 API、调用自己部署的模型、关掉正在计费的实例，
或者问"哪个 GPU 平台适合我这个需求"。

## 1. 铁律（必读）

> [!IMPORTANT]
> 1. **先选型，再动手。** 用户没指定平台时，先 `route`（看 [references/routing-matrix.md](references/routing-matrix.md)），
>    不要默认用第一个 provider。选型结果要说明理由。
> 2. **不重造轮子：能用官方通道就用官方通道。** 平台有 CLI 就调 CLI，有开放接口就调接口；
>    只有平台确实没有的能力才自己写，并在 `references/providers/<id>.md` 里写清"为什么官方通道不行"。
> 3. **按时计费，收尾必须停机。** 每个任务结束跑 `finish`：成功且运行 ≤6h 时**自动销毁**；
>    失败、`--keep`、或超过 6h（长任务多半还在跑）只提醒并给出 `down --confirm`，**绝不偷偷销毁**。
> 4. **注意平台硬限制。** 例如 Radeon **每账号同时只能有一个实例**；启动前先确认旧实例已销毁。
> 5. **数据存活范围要交代清楚。** Radeon 销毁后只有持久化 `/workspace` 保留，其余全丢。
> 6. **密钥不出本机。** 端点 `sk-` Key 每次部署都会变，一律走 `credentials`（0600 落盘、不打印）。
> 7. **不猜参数。** 镜像 / 资源池 / 规格一律先 `catalog` 查。
> 8. **销毁要问过用户。** `finish` 默认只报告并询问，不自动销毁 —— 实例第一小时是
>    开机即预付，销毁与否都已扣费，而误销毁会丢任务和数据。用户明确同意才 `destroy --confirm`。
> 9. **缺依赖就找用户要，不要猜。** 第三方 CLI 路径等配置由用户提供后写入 `config.json`，
>    不加环境变量开关。

## 2. 先跑 `init`

```bash
CLI="node <本 skill 目录>/scripts/router.mjs"
$CLI init
```

`next` 会列出还缺什么。检查顺序：执行层 → 登录 → 浏览器会话（可选）→ 积分。

### 2.1 装 CLI：先问用户，同意就直接装

`init` / `doctor` 报"缺少 CLI"或"临时环境"时：

1. **先问用户**："需要我安装官方 CLI 吗？装好后全局可用，之后每次调用快几百毫秒。"
2. 用户同意 → **直接执行**，不要只把命令丢给用户：

   ```bash
   $CLI install-cli                    # 默认 uv tool install
   $CLI install-cli --method pipx      # 或指定 pipx / pip
   ```

3. 装完自检 `$CLI doctor`，确认"执行层: 已安装"。
4. 用户不同意 → 不装，自动退化为 `uv run --with`，功能一致，只是慢一点。

`install-cli` 幂等；`--uninstall` 卸载。

## 3. 三层能力与各自的登录要求

| 能力 | 通道 | 凭证 | 浏览器 |
|---|---|---|---|
| 启停实例 / SSH / 拷贝 | 平台官方 CLI | CLI 令牌 | 仅首次设备码批准 |
| 审核目录模型部署 | 平台 CLI 子命令 | 同上 | 无 |
| 任意 HF/ModelScope 权重 | 控制台接口 | 浏览器 session cookie | **需要** |

**为什么还有登录态**：平台通常没有"用密码换会话"的接口，所以控制台那一面只能从已登录的
Chrome 导出 cookie。这是**可降级**的：没有会话时前两项照常工作，只有任意权重部署会提示
`cookies --refresh`。

登录用设备码握手，不需要 agent 操作浏览器：

```bash
$CLI login --start      # 只取授权链接就返回
# → 把链接交给人类在浏览器批准
$CLI login              # 完成登录
```

## 4. 命令速查

```bash
CLI="node <本 skill 目录>/scripts/router.mjs"

# —— 选型与 provider 管理 ——
$CLI providers                      # 已注册平台 + 各自能力
$CLI route --arbitrary-weights      # 谁能部署任意权重
$CLI route --ssh --persistent       # 谁能 SSH + 持久化
$CLI use radeon                     # 切换默认平台
$CLI capabilities [--server]        # 平台能力与限制

# —— 体检与账号 ——
$CLI init / doctor
$CLI install-cli [--method uv] [--uninstall]
$CLI login [--start]
$CLI status
$CLI catalog [--kind environment|resource_pool|resource_template] [--search X]

# —— 实例生命周期 ——
$CLI up --env 'vLLM · Stable' [--pod-type P] [--resource-template T] [--use-pvc]
$CLI ssh
$CLI exec "rocm-smi"
$CLI cp ./data.tar.gz instance:/workspace/
$CLI cp instance:/workspace/out ./out -r
$CLI down --confirm
$CLI finish                         # 任务收尾（自动销毁护栏）

# —— 部署与调用 ——
$CLI serve-list                              # 审核目录模型
$CLI serve MiniCPM5-2B
$CLI deploy Qwen/Qwen3-8B --source modelscope --dry-run
$CLI deploy Qwen/Qwen3-8B --source modelscope
$CLI wait [--timeout 900]                    # 等就绪 + 落盘端点
$CLI credentials / probe
$CLI chat "用一句话解释 ROCm" [--stream]
$CLI models
```

指定平台：任何命令都可加 `--provider <id>`，不带则用默认（`use` 设置）或唯一已注册的那个。

## 5. 架构：加一个平台要改什么

```
scripts/
  core/                    平台无关
    provider.mjs           契约 + validateProvider 强制校验
    lifecycle.mjs          租约、成本、自动销毁护栏
    endpoint.mjs           OpenAI 兼容调用（多数平台通用）
    paths.mjs / config.mjs 状态目录、全局配置
  providers/
    registry.mjs           注册表，路由的唯一入口
    radeon/                已实现
      capabilities.mjs     平台事实：计费、并发、持久化、镜像、失败模式
      rcc.mjs              官方 CLI 执行层
      console.mjs          控制台会话（任意权重）
      index.mjs            把上面组合成契约接口
  router.mjs               CLI 入口
```

新增平台：

1. 照抄 [references/providers/_template.mjs.txt](references/providers/_template.mjs.txt)
2. **先写 `capabilities.mjs`**（平台事实），再写实现
3. 做不到的能力抛 `CapabilityError`，不要静默返回空
4. `registry.mjs` 里 `register(<id>)`；`validateProvider` 会强制检查
5. 加一条 `validateProvider(<id>)` 单测
6. 更新 [references/routing-matrix.md](references/routing-matrix.md)

## 6. 排错

各平台的失败模式写在 `scripts/providers/<id>/capabilities.mjs` 的 `failureModes` 里。
Radeon 常见问题：

| 现象 | 原因 / 处理 |
|---|---|
| `not logged in` | `login`（设备码） |
| `Each user can only have one active instance` | 先 `down --confirm` 再启动 |
| `No matching Node has enough free CPU...` | 资源池满了：换池 / 换小规格 / 稍后 |
| 积分 0 | 中国站：开发者积分 → 兑取算力 → 优惠码 → 控制台兑换 |
| 端点 403 / 502 | Key 不对 / vLLM 未就绪；重新 `credentials` 或看 `logs` |
| 销毁后文件没了 | 只在持久化 `/workspace` 保留；下次 `--use-pvc` |

平台细节见 [references/providers/radeon.md](references/providers/radeon.md)。

## 7. 状态目录（固定位置，不做环境变量覆盖）

`~/.shrimp/skills/leo-gpu-cloud-router/`（`os.homedir()`，跨平台自动适配）

```
config.json                    默认 provider、各平台默认参数、leo-lantern 路径
providers/<id>/endpoints.json  端点凭证（0600）
providers/<id>/cookies.json    浏览器会话（0600）
providers/<id>/lease.json      未销毁实例的租约
providers/<id>/journal.ndjson  启动/部署/销毁审计
providers/<id>/ssh/id_ed25519  专属 SSH 密钥（0600）
```

**没有环境变量开关。** 需要调整的东西一律写进 `config.json`：
可见、可改、可追溯。配错环境变量没人看得见，配置文件打开就能看。

缺依赖时**提示用户提供**，再由 agent 写入配置，例如：

```bash
$CLI lantern-path                             # 自动查找
$CLI lantern-path --set <path/to/index.mjs>   # 用户给出后记录
```

### 依赖定位：agent 负责找，找到后写进配置

`leo-lantern` 这类第三方 CLI 的位置**不写进代码**。代码只认两处：

1. `config.json` 里的 `lanternPath`
2. `PATH` 上的全局命令

都没有时命令会明确报错并告诉你该做什么。这时**请用你的文件搜索能力去找**，
不要靠猜某个固定路径：

```
在 skills 目录下搜索 leo-lantern/scripts/cli/index.mjs
```

常见位置（供参考，不保证存在，也别写死在代码里）：
`~/.agents/skills`、`~/.claude/skills`、`~/.gemini/config/skills`，
以及 `~/.codex`、`~/.cursor`、`~/.windsurf`、`~/.continue` 下的 skills 目录。

找到后记录一次：

```bash
$CLI lantern-path --set <找到的路径>
```

写进 `config.json` 后，所有后续命令复用，不再询问。
