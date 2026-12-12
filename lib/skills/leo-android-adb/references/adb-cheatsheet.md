# adb 与 ui_inspect 命令速查表（按场景分类）

前提：`ANDROID_HOME=~/android-sdk`，adb 在 `$ANDROID_HOME/platform-tools/adb`。  
过程数据（截图、`annotated.png`、`ui.xml`、`elements.json`）统一存放 `$WORK_DIR`（默认 `~/.shrimp/skills/leo-android-adb/`），任务完成后清理。

## 内置精准交互脚本（`scripts/ui_inspect.mjs`）

| 命令 | 说明 |
|---|---|
| `node "$SKILL_DIR/scripts/ui_inspect.mjs" inspect` | 采集截图 + 控件树 + Set-of-Mark 标号图 `annotated.png` + `elements.json` |
| `node "$SKILL_DIR/scripts/ui_inspect.mjs" inspect --grid` | 强制在 `annotated.png` 上叠加真实像素坐标网格（WebView/自绘页定位） |
| `node "$SKILL_DIR/scripts/ui_inspect.mjs" find --query "登录"` | 按文本/desc/resource-id 搜索元素及中心坐标（加 `--live` 实时重新采集） |
| `node "$SKILL_DIR/scripts/ui_inspect.mjs" tap --id 14 --clear-log` | 点击第 14 号元素，点前清空 logcat，点后自动验证 Activity/UI 是否变化 |
| `node "$SKILL_DIR/scripts/ui_inspect.mjs" tap --query "下单" --clear-log` | 按关键字匹配点击并自动验证 |
| `node "$SKILL_DIR/scripts/ui_inspect.mjs" tap --xy 540,1260` | 按 `annotated.png` 网格读出的真实像素坐标点击并验证 |
| `node "$SKILL_DIR/scripts/ui_inspect.mjs" tap --norm 0.5,0.8` | 按相对屏幕比例 `(0..1)` 自动乘 `wm size` 点击并验证 |
| `node "$SKILL_DIR/scripts/ui_inspect.mjs" input --query "账号" --text "demo" --clear` | 安全输入 ASCII（自动聚焦、清空、校验、丢字符重试） |
| `node "$SKILL_DIR/scripts/ui_inspect.mjs" annotate --xml ui.xml --png screen.png --out annotated.png` | 离线根据已有 XML 和截图生成标号图 |

## 设备管理

| 命令 | 说明 |
|---|---|
| `adb devices` | 列出已连接设备/模拟器 |
| `adb devices -l` | 详细信息（含型号） |
| `adb -s <serial> <命令>` | 指定某台设备执行（`ui_inspect.mjs` 传 `--serial <serial>`） |
| `adb wait-for-device` | 阻塞等待设备连上 |
| `adb emu kill` | 关闭模拟器 |

## 模拟器 / AVD

| 命令 | 说明 |
|---|---|
| `emulator -list-avds` | 列出所有 AVD |
| `emulator -avd <名称> -gpu host -no-audio -no-boot-anim &` | 推荐启动：硬件 GPU 加速、关音频和开机动画、走快照热启动 |
| `emulator -avd <名称> -gpu host -no-snapshot-load` | 冷启动（仅排错或快照损坏时使用） |
| `emulator -avd <名称> -gpu host -no-audio -no-boot-anim -no-window &` | 无界面后台启动（纯 Agent 自动化省资源） |
| `adb shell settings put global window_animation_scale 0` | 关闭窗口动画（配合 `transition_animation_scale 0`、`animator_duration_scale 0`） |
| `avdmanager list avd` | 列出 AVD 详情 |
| `echo no \| avdmanager create avd -n <名> -k "system-images;android-35;default;arm64-v8a" -d pixel_7 --force` | 创建 AVD |

## 应用与 APK 管理

| 命令 | 说明 |
|---|---|
| `unzip -l <apk> \| grep -E "lib/.*/.*\.so"` | 安装前查看 APK 支持的原生 ABI（是否含 `arm64-v8a`） |
| `adb install [-r] <apk>` | 安装（`-r` 覆盖；降级报错需先 `adb uninstall`） |
| `adb install-multiple <apk>...` | 分包安装 |
| `adb uninstall <包名>` | 卸载 |
| `adb shell pm list packages -3` | 列第三方包 |
| `adb shell pm path <包名>` | 查 APK 安装路径 |
| `adb shell cmd package resolve-activity --brief -c android.intent.category.LAUNCHER <包名>` | 查启动 Activity |
| `adb shell am start -n <包名>/<Activity>` | 显式启动 App |
| `adb shell am force-stop <包名>` | 强制停止 |

## 本地后端联调与网络

| 命令 | 说明 |
|---|---|
| `adb reverse tcp:8080 tcp:8080` | 模拟器内 `localhost:8080` → 宿主机 `localhost:8080` |
| `adb reverse --list` | 查看当前所有反向端口映射 |
| `adb reverse --remove tcp:8080` | 移除单条映射 |
| `adb reverse --remove-all` | 清空全部反向映射 |
| `10.0.2.2:<port>` | Android Emulator 内置访问宿主机 `127.0.0.1:<port>` 的专用 IP |
| `adb shell ping -c 2 <host>` | 测模拟器网络连通性（可能卡住，外层设超时） |
| `adb shell settings get global http_proxy` | 查代理设置 |
| `adb shell svc wifi enable/disable` | 开关 WiFi |

## 原始界面感知与操作（底层 adb）

| 命令 | 说明 |
|---|---|
| `adb exec-out screencap -p > "$WORK_DIR/screen.png"` | 截图到本机 |
| `adb shell uiautomator dump --compressed /sdcard/ui.xml && adb shell cat /sdcard/ui.xml` | 导出压缩控件树（动画页更稳） |
| `adb shell "dumpsys activity activities \| grep -E 'topResumedActivity\|ResumedActivity'"` | 当前前台 Activity |
| `adb shell wm size` | 屏幕物理/覆盖分辨率 |
| `adb shell input tap <x> <y>` | 点击真实像素坐标 |
| `adb shell input text "ascii"` | 输入（仅 ASCII，无空格，会丢字符需验证） |
| `adb shell input keyevent <code>` | 按键：`4`=BACK `3`=HOME `66`=ENTER `67`=退格 `123`=光标到末尾 |
| `adb shell input swipe <x1> <y1> <x2> <y2> [ms]` | 滑动（例如上滑：`540 1600 540 500 300`） |
| `adb shell input keyevent --longpress 4` | 长按返回 |

## 增量日志排查

| 命令 | 说明 |
|---|---|
| `adb logcat -c` | 清空历史日志缓冲（操作前先执行，再抓本次触发的新日志） |
| `adb logcat -d --pid="$(adb shell pidof -s <包名>)" \| tail -120` | 按目标 App 进程抓取最近 120 行日志 |
| `adb logcat -d \| grep -iE "FATAL\|Exception\|OkHttp\|Retrofit\|HTTP"` | 过滤崩溃与网络请求报错 |
| `adb logcat -d -t 500` | 最近 500 行全量日志 |

## 文件传输

| 命令 | 说明 |
|---|---|
| `adb push <本地> <设备路径>` | 电脑 → 设备 |
| `adb pull <设备路径> <本地>` | 设备 → 电脑 |

## 常用组合套路

```bash
# 完整启动 + 关动画 + 本地联调 + 精准点击 + 增量日志闭环
emulator -avd pixel_test -gpu host -no-audio -no-boot-anim &
adb wait-for-device
adb shell 'while [[ -z $(getprop sys.boot_completed) ]]; do sleep 2; done; echo BOOTED'
adb shell settings put global window_animation_scale 0
adb shell settings put global transition_animation_scale 0
adb shell settings put global animator_duration_scale 0
adb reverse tcp:8080 tcp:8080

adb install -r app.apk
LAUNCH=$(adb shell cmd package resolve-activity --brief -c android.intent.category.LAUNCHER com.example.app | tail -1)
adb shell am start -n "$LAUNCH"

node "$SKILL_DIR/scripts/ui_inspect.mjs" inspect
node "$SKILL_DIR/scripts/ui_inspect.mjs" tap --id 14 --clear-log
adb logcat -d --pid="$(adb shell pidof -s com.example.app)" | tail -100
```
