---
name: leo-social-cli
description: >
  安装与更新内容平台的官方 CLI，并读取该 CLI 安装出的官方 skill 执行。
  当前只接入抖音开放平台 douyin-open-cli：本机没有命令或需要更新时，用官方安装脚本协助安装，然后读取 ~/.agents/skills/douyin-open-cli/SKILL.md。
  本 skill 不写平台子命令，不投稿，不抓取热榜，不下载视频。
  触发：/leo-social-cli、安装抖音 CLI、更新 douyin-open-cli、抖音开放平台登录、查自己的抖音作品、抖音作品文本、查抖音收藏。
---

# Leo Social CLI

本 skill 只做三件事：识别接入表里的平台、安装或更新它的官方 CLI、读取该 CLI 安装出来的官方 skill 并按其执行。

不要在这里记录平台子命令、请求字段、登录二维码或结果处理。那些只存在于对应官方 skill。不要把官方 skill 抄进本目录。不要改用户的 shell 配置，除非用户本轮要求。不要打印 token、私钥或完整认证请求。

投稿、定时发布、图文发布、热榜、搜索他人作品、下载视频不在本技能。这些仍由 `leo-lantern` 完成，本技能不安装也不改写它的配方。

## 1. 接入表

| 平台 | 命令 | 官方 skill | 安装 |
| --- | --- | --- | --- |
| 抖音开放平台 | `douyin-open-cli` | `~/.agents/skills/douyin-open-cli/SKILL.md` | 第 3 节的官方安装脚本 |

用户要的平台不在表里时，说明尚未接入，不要临时安装第三方 CLI。一次只处理表中的一个平台。

## 2. 探测

先解析实际路径。后续安装、更新和交接都用这一份可执行文件。

```bash
command -v douyin-open-cli
douyin-open-cli --version
douyin-open-cli self update --check
```

Windows 上命令不在 `PATH` 时，再看 `%LOCALAPPDATA%\douyin-open-cli\bin\douyin-open-cli.exe`。`self update --check` 只查询版本，不替换文件。网络失败时说明查不到最新版，不要假装已是最新。Windows 不支持 `self update` 时，跳过这一条，以安装脚本为准。

## 3. 安装或更新

用户要求安装、更新，或调用时发现命令不存在、`--check` 的 `update_available` 为 true，先说明将执行的命令，得到同意再装。用户本轮已经明确说「安装」或「更新」时，直接执行。

已安装且受官方安装器管理时，用 CLI 更新二进制和官方 skill：

```bash
douyin-open-cli self update
```

命令不存在、安装器拒绝更新，或当前系统不能 `self update` 时，运行官方脚本。脚本同时安装 CLI 和官方 skill。

macOS / Linux：

```sh
tmp_dir="$(mktemp -d)"
curl --fail --location --proto '=https' --proto-redir '=https' \
  'https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/install.sh' \
  --output "$tmp_dir/install.sh" &&
sh "$tmp_dir/install.sh"
```

Windows PowerShell 首次安装：

```powershell
$installer = Join-Path $env:TEMP "douyin-open-cli-install.ps1"
Invoke-WebRequest -UseBasicParsing "https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/install.ps1" -OutFile $installer
powershell.exe -NoProfile -ExecutionPolicy Bypass -File $installer -AddToPath
```

Windows 上更新已有安装时，在上一行命令末尾加上 `-Force`。

官方安装指南与上面的命令不一致时，以这份指南里的安装命令为准：<https://lf-aihub.douyinpic.com/obj/developer/douyin-open-cli/douyin-open-cli-installation-guide.md>。

装完后重新执行 `--version`。默认 CLI 在 `~/.local/bin/douyin-open-cli`，官方 skill 在 `~/.agents/skills/douyin-open-cli/SKILL.md`。命令找不到时，告诉用户安装目录，并给出要写入 shell 配置的那一行：`export PATH="$HOME/.local/bin:$PATH"`。

## 4. 交接

用户只要求安装或更新时，报告二进制路径、版本、`--check` 结果和官方 skill 路径，然后停止。

否则读取官方 skill，只按那份文件执行。按这个顺序取第一份存在的：

1. 安装脚本刚刚写明的 skill 路径
2. `~/.agents/skills/douyin-open-cli/SKILL.md`
3. Windows：`%USERPROFILE%\.agents\skills\douyin-open-cli\SKILL.md`

文件不存在就回到第 3 节安装，不要凭记忆调用。登录、查询和版本管理的步骤、参数、结果处理都以那份文件为准。
