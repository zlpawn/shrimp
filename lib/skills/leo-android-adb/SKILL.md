---
name: leo-android-adb
description: 通过 adb CLI 与内置 Set-of-Mark 控件分析脚本搭建和操控 Android 模拟器：环境安装、AVD 创建、APK 安装启动、精准界面自动化（标号截图/控件树点击/安全输入/跳转验证）、本地后端接口联调（adb reverse）与增量日志排查。纯命令行零外部依赖方案，任何 Agent 均可使用。
---

# Leo Android ADB — Android 模拟器自动化与后端联调

触发时机：用户需要在 Android 模拟器（或 USB 真机）上安装/运行 APK、让 Agent 自动找页面点击测试、联调本机后端接口并查看增量日志、或从零搭建 Android 模拟器环境。

脚本路径约定：下文中 `$SKILL_DIR` 表示本 `SKILL.md` 所在目录（例如 `lib/skills/leo-android-adb` 或 `~/.agents/skills/leo-android-adb`），内置零依赖脚本位于 `$SKILL_DIR/scripts/ui_inspect.mjs`。

## 核心原则

- **零外部依赖，纯 `adb` + Node 内置模块完成**：无需安装 Android CLI 插件、MCP 服务或 Pillow 等第三方库，只要终端有 `adb` 和 `node` 即可运行。
- **严禁靠静态截图盲猜像素坐标**：即使用户发来页面截图让你“点进某个页面”，也**不要**直接从缩略图目测 `(x, y)` 去 `input tap`。必须先运行 `ui_inspect.mjs inspect` 获取实时**标号截图（`annotated.png`）**和**精确元素表（`elements.json`）**，按元素编号 `--id` 或关键字 `--query` 点击。
- **每次操作后必须验证**：`ui_inspect.mjs tap` 默认校验前台 Activity 和控件树是否变化；输入必须使用 `ui_inspect.mjs input`（或标准校验序列），防止 `input text` 丢字符/叠加（见 `references/pitfalls.md` §5）。
- **环境自检先行**：先 `adb version` 和 `adb devices` 确认工具与设备状态，再决定搭环境、启模拟器还是直接操作。
- **联网操作设超时**：涉及 App 联网请求（登录、接口拉取、下单等）设 15–20 秒超时，超时即止损排查网络或服务端日志。
- **过程数据集中存放、及时清理**：截图、`annotated.png`、`ui.xml`、`elements.json` 统一放在 `~/.shrimp/skills/leo-android-adb/`（下称 `$WORK_DIR`），任务完成后清理该目录，不污染 `/tmp`。

## 工作流

### 1. 环境检查（每次开始先做）

```bash
export WORK_DIR=~/.shrimp/skills/leo-android-adb && mkdir -p "$WORK_DIR"
adb version          # adb 是否可用
adb devices          # 是否有已连接的模拟器/真机
```

- `adb` 不可用 → 按第 2 步搭建环境
- `adb devices` 列表为空 → 按第 3 步启动模拟器（或连接真机）

### 2. 从零搭建环境（仅当本机无 Android SDK 时）

完整流程与踩坑（含 JDK 版本兼容）见 `references/pitfalls.md` §1–§3、§15。要点：

```bash
# ① 下载 Android command-line tools（约 150MB）并放置到：
#    ~/android-sdk/cmdline-tools/latest/bin/{sdkmanager,avdmanager}
#    （macOS 也可通过 Homebrew 安装 android-commandlinetools 后指向或复制，注意目录名必须为 latest）
# ② 接受许可并安装组件（约 2.3GB，执行前必须征得用户同意）
yes | sdkmanager --sdk_root="$HOME/android-sdk" --licenses
sdkmanager --sdk_root="$HOME/android-sdk" --install \
  "platform-tools" "emulator" "system-images;android-35;default;arm64-v8a" "platforms;android-35"
# ③ 创建 AVD（管道喂入 no 跳过自定义硬件交互；优先用纯净 default 镜像，避免 Play Store 后台耗资源）
echo no | avdmanager create avd -n pixel_test \
  -k "system-images;android-35;default;arm64-v8a" -d pixel_7 --force
# ④ 调优 AVD 性能（avdmanager 默认 RAM 仅 1.5–2GB 且可能关闭 GPU 加速，详见 pitfalls.md §16）
#    编辑 ~/.android/avd/pixel_test.avd/config.ini，写入或更新：
#    hw.ramSize=4096          # 16GB 宿主机推荐 4096；避免过大触发宿主机 Swap
#    hw.cpu.ncore=4
#    hw.gpu.enabled=yes
#    hw.gpu.mode=host         # 强制走宿主机 GPU 硬件加速
#    disk.dataPartition.size=8192M
# ⑤ 追加到 ~/.zshrc（勿覆盖已有内容）：
#    export ANDROID_HOME="$HOME/android-sdk"
#    export PATH="$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$PATH"
```

注意：Apple Silicon (`arm64`) Mac 必须使用 `arm64-v8a` 镜像；若高版本 JDK（如 JDK 23/25）导致 `sdkmanager` 报参数/类异常，可临时指定 JDK 17 运行（见 `references/pitfalls.md` §15）。

### 3. 启动模拟器并等待开机

```bash
# 推荐：宿主机 GPU 加速 + 关闭音频与开机动画（走快照热启动；仅排错或异常时加 -no-snapshot-load，纯后台自动化可加 -no-window）
emulator -avd <avd名> -gpu host -no-audio -no-boot-anim &
adb wait-for-device                            # 等 adb 连上
adb shell 'while [[ -z $(getprop sys.boot_completed) ]]; do sleep 2; done; echo BOOTED'  # 等系统开机完成（首次冷启动 1–2 分钟）

# 首次开机后执行一次即可持久化关闭系统过渡动画（明显减轻卡顿，并降低 uiautomator dump 超时率）
adb shell settings put global window_animation_scale 0
adb shell settings put global transition_animation_scale 0
adb shell settings put global animator_duration_scale 0
```

### 4. 安装与启动 App（含本地后端联调准备）

```bash
# 可选：安装前检查 APK 包含的原生架构（确认是否含 arm64-v8a）
unzip -l <path/to/app.apk> | grep -E "lib/.*/.*\.so" | head -20

# 安装与显式启动（不要用 monkey，见 pitfalls §6；遇到版本降级报错先 uninstall，见 pitfalls §11）
adb install -r <path/to/app.apk>
adb shell pm list packages -3
adb shell cmd package resolve-activity --brief -c android.intent.category.LAUNCHER <包名>
adb shell am start -n <包名>/<启动Activity>

# 后端本地联调：把模拟器内 localhost:<端口> 反向转发到宿主机本机服务（如 8080）
adb reverse tcp:8080 tcp:8080
adb reverse --list
```

> 补充：在官方 Android Emulator 中，宿主机 `127.0.0.1` 也可以通过特殊地址 `10.0.2.2:<端口>` 直接访问；若 App 硬编码请求 `localhost:<端口>`，使用 `adb reverse` 最省心。

### 5. 界面感知与精准点击（核心：彻底解决“点不进页面”）

**标准操作闭环：先 `inspect` 看标号图 → 再按 `--id` / `--query` 点击并自动校验 → 跳转后再 `inspect`。**

```bash
# ① 一次采集：真实分辨率 + 当前 Activity + screen.png + ui.xml（自动重试与 --compressed 降级）
#    + Set-of-Mark 标号截图 annotated.png + 紧凑元素清单 elements.json
node "$SKILL_DIR/scripts/ui_inspect.mjs" inspect

# ② 按文字/描述/resource-id 查找元素（可加 --live 实时重新采集）
node "$SKILL_DIR/scripts/ui_inspect.mjs" find --query "登录"

# ③ 按标号或关键字精准点击（默认自动校验 Activity/UI 是否变化；--clear-log 会在点击前清空旧日志）
node "$SKILL_DIR/scripts/ui_inspect.mjs" tap --id 14 --clear-log
node "$SKILL_DIR/scripts/ui_inspect.mjs" tap --query "订单列表" --clear-log

# ④ 安全输入 ASCII 文本（自动执行：点击聚焦 -> 输入 -> dump 校验 -> 丢字符则清空重试）
node "$SKILL_DIR/scripts/ui_inspect.mjs" input --query "用户名" --text "test_user" --clear
```

**查看图片指导**：用文件查看工具打开 `$WORK_DIR/annotated.png`（带编号方框），对照终端打印的 `[编号] "文本" (cx, cy)` 清单确认目标编号，再执行 `tap --id <编号>`。

#### 点不进去时的分层兜底决策树

当 `tap` 返回 `activityChanged=false` 且 `uiChanged=false`（或 `inspect` 提示 `UI dump FAILED` / `WebView/Canvas detected` / `Sparse UI`）时，按顺序处理，**禁止原地盲目重复点击同一坐标**：

1. **检查浮层遮挡**：重新 `inspect`，看是否弹出了系统权限框、隐私协议、广告或软键盘挡住了按钮；先点关闭/允许或 `adb shell input keyevent 4`（BACK）收起键盘。
2. **检查按钮状态与前置条件**：核对 `elements.json` 中目标的 `enabled`、`checked` 状态（例如未勾选协议导致提交按钮禁用，见 `pitfalls.md` §7）。
3. **目标不在当前可视区**：上滑滚动后再 `inspect` 查找：
   ```bash
   adb shell input swipe 540 1600 540 500 300
   node "$SKILL_DIR/scripts/ui_inspect.mjs" inspect
   ```
4. **WebView / Flutter / 动画页导致控件树缺失**：
   - `ui_inspect.mjs inspect` 检测到 `UI dump` 失败、WebView/Canvas 或元素过少时，会**自动在 `annotated.png` 上叠加真实设备像素坐标网格**（也可手动加 `--grid` 强制绘制）。
   - 查看 `annotated.png` 上的真实像素刻度线读出目标 `(x, y)`，再执行：
     ```bash
     node "$SKILL_DIR/scripts/ui_inspect.mjs" tap --xy 540,1260 --clear-log
     # 或按屏幕相对比例 (0..1) 点击（脚本自动按 wm size 换算为真实像素）：
     node "$SKILL_DIR/scripts/ui_inspect.mjs" tap --norm 0.50,0.52 --clear-log
     ```

### 6. 增量日志排查（后端接口联调推荐套路）

不要直接淹没在几千行历史日志里，推荐用“清日志 → 点击触发 → 抓本次增量日志”闭环：

```bash
# 方式 A：点击时带上 --clear-log，然后读取本次触发的日志
node "$SKILL_DIR/scripts/ui_inspect.mjs" tap --id 14 --clear-log
adb logcat -d --pid="$(adb shell pidof -s <包名>)" | tail -120

# 方式 B：按崩溃/网络/接口路径关键字过滤
adb logcat -d | grep -iE "FATAL|Exception|OkHttp|Retrofit|HTTP|/api/|<包名>" | tail -80

# 查看当前前台 Activity，确认页面跳转是否落到预期页
adb shell "dumpsys activity activities | grep -E 'topResumedActivity|ResumedActivity'"
```

### 7. 探索测试 vs 固定回归测试的边界

- **AI 自由探索 / 临时联调某个新页面**：直接使用本 skill 的 `ui_inspect.mjs` + `adb logcat` 闭环，零额外安装。
- **高频固定冒烟回归**（例如每次改完后端接口都想一键跑完“登录 → 列表 → 详情 → 断言文案”）：建议把稳定路径沉淀为 **Maestro** YAML 用例（按语义文案匹配，免去手工维护多步坐标），仅在需要时由用户决定安装。

### 8. 收尾

```bash
adb reverse --remove-all   # 如有配置本地端口映射，按需清理
adb emu kill               # 关闭模拟器（AVD 保留，下次可直接启动）
rm -rf "$WORK_DIR"         # 清理截图、annotated.png、ui.xml、elements.json 等过程数据
```

## 参考文档

- `scripts/ui_inspect.mjs` — 零依赖 Node.js 控件树解析、Set-of-Mark 标号截图、像素网格、安全输入与跳转验证工具
- `references/pitfalls.md` — 实战踩坑记录（环境搭建、输入丢字符、截图盲点失败、动画页 dump 报错、WebView 兜底、JDK 兼容等）
- `references/adb-cheatsheet.md` — adb + `ui_inspect.mjs` + `adb reverse` + 日志命令速查表

## 边界与注意事项

- 涉及**接受 SDK 许可协议、安装/下载大型镜像、删除 AVD、wipe 模拟器数据**等操作前，先征得用户同意
- App 联网请求卡住时，先排查模拟器网络（`adb shell ping`）与 `adb reverse --list`，再判断是网络、本机后端还是 App 自身问题
- 敏感信息（账号密码、Token）不要写入任何持久化文件，也不应打印在总结中
