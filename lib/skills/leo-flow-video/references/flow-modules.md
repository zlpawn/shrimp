# Google Flow 引擎模块探测记录（角色 / 场景）

> 探测时间：2026-11-30　探测方式：leo-lantern CDP 通道读取真实登录态页面
> 目标账号：Google One PRO（Flow 会员）

本文件记录 flow.google.com 三个核心内容模块的**真实路由与 DOM 结构**，
供 `leo-flow-video` 后续扩展"角色一致性 / 场景多片段"能力时直接复用，避免重复探测。

---

## 一、模块总览

| 模块 | 侧栏入口 | 路由 | 性质 |
| :--- | :--- | :--- | :--- |
| 视频（默认） | `videocam 视频` | `/project/<id>` | 即本 skill 当前使用的文生视频工作台 |
| 角色 | `accessibility_new 角色` | `/project/<id>/character` | 可复用的**角色一致性资产库** |
| 场景 | `movie 场景` | `/project/<id>`（**同路由视图切换**） | 多片段时间线编辑器 |

关键路由事实（已实测）：

| 路由 | 结果 |
| :--- | :--- |
| `/project/<id>/character` | ✅ 200 — **真正的角色创建页**（`flow-character-page`） |
| `/project/<id>/character/new` | ⚠️ **并非新建路由** — 被 `character/:characterId` 当成 ID `"new"` 挂载了编辑页 |
| `/project/<id>/character/<uuid>` | ✅ 200 — 已有角色编辑页（`flow-character-edit-page`） |
| `/project/<id>/scene/new` | ⚠️ **同样被 `scene/:sceneId` 当成 `"new"`**（坏的）；应走顶部 `+` → 新建场景 |
| `/project/<id>/scene` | ❌ 404 |
| `/project/<id>/scenes` | ❌ 404 |
| `/project/<id>/characters` | ❌ 404 |

### 为什么 `/scene`、`/scenes`、`/characters` 是 404

不是因为拼写凑巧，而是 Flow 的路由表**只收录了实际存在的页面**，Angular 匹配不到就整体跳到 `/404`：

1. **单数 vs 复数不是"别名"关系。** 路由表里只有 `/character`，
   `/characters` 并没有注册成重定向——SPA 不像 nginx 那样做 plural fallback。
2. **`/scene` 根本没有列表页路由。** 场景模块的列表是**在项目根路由 `/project/<id>` 里
   用视图状态渲染出来的**，不占独立 URL，所以 `/scene` 这个地址从来没被注册过。
   （`/scene/new` 存在，是因为"新建场景"确实是一个独立页面组件。）
3. **`/characters` 同理**：角色列表的地址是单数 `/character`，不是复数。

### 侧栏"场景"为什么不改 URL（关键）

实测：点击侧栏"场景"后

- `location.href` **保持** `/project/<id>`；
- `location.search` 与 `location.hash` 均为空；
- `history.pushState` / `replaceState` **一次都没被调用**（已挂钩探针验证）；
- 内容区被替换为空状态"开始创建或拖放媒体"。

说明侧栏这三项（所有媒体 / 视频 / 角色 / 场景）是**组件内部的视图切换（tab 式状态），
不是路由跳转**。角色之所以"看起来有路由"，是因为它的列表页碰巧也注册了
`/character` 这个地址；而从侧栏进去时走的其实是同一套内部状态。

> **实践结论**：判断当前处于哪个模块，绝不能读 URL，必须读 DOM（侧栏选中态 + 内容区特征）。
> 想稳定直达角色创建页，使用深链 **`/character`**（不要用 `/character/new`）；场景创建通过顶部 `+` →「新建场景」进入 `/scene/<uuid>`。

---

## 二、角色模块（Character）

### 2.1 列表页 `/project/<id>/character`

页面自述：*"创建并重复使用角色，制作风格一致的视频。"*

官方预设卡片（`preset-card`），可直接点选套用：

| 预设 | 卖点 |
| :--- | :--- |
| 古灵精怪 | 过目难忘的怪趣人物，自带抢镜魅力 |
| 精英人士 | 干净利落、谈吐得体、专业干练 |
| 百变角色 | 不局限于人类，万物皆可为角色 |
| 邻家面孔 | 真实接地气、引起共鸣 |
| 邪恶反派 | 气场强大的反派角色 |
| 幻境之灵 | 人类形态与神话传说的交融 |

底部还有 `upload 上传` 与 `add 从项目中添加` 两个入口。

> 对"两只猫"这类需求，**"百变角色"（万物皆可为角色）** 是官方给出的口子——
> 意味着非人类主体可以注册为角色资产，这是解决跨镜头猫咪一致性的正路。

### 2.2 角色编辑页 `/project/<id>/character/<uuid>`（误用 `/character/new` 的真相）

> **2026-12-03 源码与实测修正**：Flow 路由表只有 `character` 与 `character/:characterId`，**没有 `character/new`**。直接访问 `/character/new` 会把 `"new"` 当成 `:characterId` 打开编辑页。

页面结构（从上到下）：

1. 顶栏：`返回` / `收藏` / `移至回收站` / `完成`
2. 名称：`input.name-input`（占位符"角色名称"）
3. 语音：`voice_selection 选择语音`（配 TTS 用）
4. **角色信息（可选）**：官方文案 —— *"Flow 智能体可以利用此信息，帮助您根据角色创作场景。"*
   - `textarea.personality-textarea`，占位符"描述角色的行为举止…"
5. 角色图片槽位：
   - `upload 上传`（本地图片）
   - `add 从项目中添加`（复用已有素材）
   - `portrait 生成人像` / `accessibility_new 生成全身像`：**这两个按钮是槽位切换 Tab（`flow-slot-chip-button`），不是生成按钮**；默认已在 `portrait` 槽位，`body` 槽位在人像未生成前处于 `disabled`。
6. 提示词：`div.ProseMirror`，占位符"描述您的角色…"
7. 格式选择器：`🍌 Nano Banana 2.1`（图像模型系列）
8. 生成：`button[aria-label="开始生成"]`（`button.generate-icon-button`）

**生成产物是图片（角色定妆图），不是视频。** 在 `/project/<id>/character` 创建页点击 `开始生成` 时，前端会自动先调 `C4BZMd`（`create_entity`）拿到真实 UUID，再发 `ogiZ0b`（`generate_image_into_entity`）并跳转到 `/character/<uuid>` 出图。

> **计费**：该页设置浮层显示 **"生成将消耗 0 个点数"** —— 角色定妆图生成是**免费**的
> （与视频模块每次 60 点完全不同），所以可以放心迭代。

---

## 六、角色生成实测失败记录（2026-11-30）

端到端试跑一次"银渐层公猫"角色创建，**未能产出图片**，过程与根因如下，供后续封装时避开。

### 6.1 必须用 CDP 真实点击（关键）

| 点击方式 | 结果 |
| :--- | :--- |
| `element.click()` / dispatchEvent（合成事件） | ❌ 点击事件能捕获到，但 **零网络请求**，Angular 静默忽略 |
| `leo-lantern click`（默认，`method: scripting`） | ❌ 同上 |
| `leo-lantern click --cdp`（`method: cdp`） | ✅ **请求真正发出** |

**根因**：Angular 表单在 `submit` 路径上校验 `event.isTrusted`，合成事件被丢弃且**不报错**。
这是本 skill 封装角色模块时的硬约束：**所有生成类按钮必须走 `--cdp`**。
之前视频模块能跑通，是因为视频的生成按钮没有这层校验。

### 6.2 表单本身是有效的

- `input.name-input` 必须用**原生 setter + input/change 事件**赋值才生效
  （直接 `el.value = x` 不会触发 Angular 变更检测）
- `div.ProseMirror` 用 `leo-lantern fill`（自带验证回读）可正常落值
- 填好后 `开始生成` 按钮 `disabled=false`，表单无 `ng-invalid`

### 6.3 服务端返回错误

CDP 点击后，网络层确实发出了真正的 RPC：

```text
POST https://flow.google.com/_/AiSandboxAngularFrontend/data/batchexecute?rpcids=ogiZ0b
→ 200
)]}'
[[["wrb.fr","ogiZ0b",null,null,null,[5],"generic"],["di",18417],["af.httprm",...]]
25
[[["e",4,null,null,145]]]
```

- `rpcids=ogiZ0b` 是角色图生成 RPC
- 状态码 `[5]` / 错误 `[["e",4,...]]` 是**服务端侧错误**，与应用内校验无关
- 尝试过的组合：`生成人像` chip 默认态、提示词中英混写、重填后重试 —— 均返回同一错误
- 排除项：非欠费（页面显示 0 点）、非权限（账号为 Google One PRO）

### 6.4 结论与根因定位（2026-12-03 源码与实测完全查明）

#### 根因定位

| 现象 | 真正原因 |
| :--- | :--- |
| 点「生成人像」不出图 | `flow-slot-chip-button` 只是 `portrait`/`body` 槽位切换 Tab，默认已激活 `portrait`；真正提交按钮是 `button[aria-label="开始生成"]` |
| `/character/new` 点「开始生成」发 `ogiZ0b` 返 `[5]` | Flow 未注册 `character/new`，`"new"` 被当成 `:characterId`；向服务端传 `entityId: "new"` 触发 gRPC `NOT_FOUND (5)` |
| `WuwhI` 返回 `"[]"` | `WuwhI` 是页面埋点上报 RPC（`PAGE_VIEW`），返回空数组属于正常埋点响应，与角色查询无关 |
| `/project/<id>/character` 点「开始生成」 | ✅ **原生链路完全可用**：先发 `C4BZMd`（`create_entity`）创建真实 UUID，再发 `ogiZ0b` 生成 `1376×768` 人像并解锁「生成全身像」 |

> **两种可用方案**：
> 1. **原生一步生成（`--character-generate`）**：进入 `/project/<id>/character`（不带 `/new`）填提示词并 CDP 点击「开始生成」，0 点数直出人像与角色实体；
> 2. **两步素材导入（`--mode image` + `--character`）**：先在项目页「图片」模式出图并归档，再在 `/character` 点「从项目中添加」绑定命名，适合多候选图筛选场景。

#### 原先的绕行方案（同样可用）：先 `--mode image` 再 `--character` 导入

```text
1. 在项目根路由 /project/<id> 的设置浮层里把模式切到「图片」（Nano Banana 2.1，0 点）
2. 用 CDP 点击「开始生成」出图
3. 图片落入项目素材库（侧栏会出现「图片」模块）
4. 回到角色页，用「从项目中添加」引用该图完成角色落库
```

实测证据（`ogiZ0b` 成功响应）：

```text
)]}'

1391
[["wrb.fr","ogiZ0b","[[[\"50957a34-94ee-4aa7-8ad0-caa7d7d8ca3e\",null,
  \"0c73fc2b-5e78-4f36-b0aa-8bbf9fc45f85\",...
  \"a silver shaded British Shorthair cat standing in a boxing ring, portrait...\"
```

返回了任务 UUID + prompt 回显 = 任务已受理。随后进度条 21% → 28% → 完成，
素材库图片数 1 → 2。

#### 「图片」模式的关键参数

设置浮层切换后，参数面板变为：

| 项 | 可选值 | 说明 |
| :--- | :--- | :--- |
| 类型 | `图片` / `视频` / `帧` / `素材` | 切到"图片"即进入出图模式 |
| 画幅 | 16:9 / 4:3 / 1:1 / 3:4 / 9:16 | 5 档 |
| 模型 | `🍌 Nano Banana 2.1` | |
| 思考等级 | 低 / 中 / 高 / 深入透彻 | 出图质量档位 |
| 批次 | x1 / x2 / x3 / x4 | |
| **消耗** | **0 个点数** | 图片生成免费 |

#### 仍未解决的问题

「从项目中添加」的选择器默认只列**图片**类型素材，而本项目素材库里目前是
**视频**（那 2 个 film tile）。若刚生成的图还未被识别为图片资源，
该入口会显示"未找到资源"。可行替代：

- 把生成的图片先通过 `下载` 落到本地，再用角色页的 `upload 上传` 本地导入；
- 或直接在「图片」模块里生成时就把 prompt 写成定妆图规格，一次出图即达意。

---

### 6.5 对 `--cdp` 的强制要求（不变）

无论走哪条路，**生成类按钮必须 `leo-lantern click --cdp`**，
合成事件会被 Angular 静默丢弃。这条约束已由两处独立实验证实。

---

## 八、✅ 角色导入已封装为 `--character`（2026-11-30 验证通过）

角色库的"生成"链路（`character/new` 的自带生成按钮）服务端不可用，
但**"导入"链路完全可用**，已封装进 CLI：

```bash
# 第 1 步：先出定妆图（0 点数）
node scripts/cli.mjs --prompt "银渐层公猫定妆照，银白色短毛，脸型清瘦" --mode image

# 第 2 步：把这张图导入角色库并命名
node scripts/cli.mjs --character "银渐层公猫" \
  --personality "四岁银渐层公猫，沉稳老练的拳手" \
  --media "Cat standing in boxing ring"
```

第 2 步产出 `pointsCost: 0`，角色会出现在项目侧栏角色列表。

### 8.1 完整操作序列（`character-driver.mjs`）

```text
① goto /project/<id>            → 先回项目根，避免停在子页导致求值上下文错位
② goto /project/<id>/character  → 角色创建页（侧栏点「角色」不改 URL，必须走深链）
③ JS click「从项目中添加」        → 打开媒体选择器
④ JS click 目标素材行            → 只改变选中态
⑤ JS click「添加媒体」           → 真正挂载图片并关闭面板
⑥ 原生 setter 写 name-input      → 再派发 input/change/blur
⑦ 原生 setter 写 personality     → 同上
⑧ click「完成」                  → 落库，跳转 /character/<uuid>
```

### 8.2 六条硬约束（每一条都曾导致静默失败）

| # | 约束 | 错误做法 | 现象 |
| :-- | :--- | :--- | :--- |
| 1 | 「从项目中添加」/素材行/「添加媒体」必须用**原生 `el.click()`** | `click --cdp` | CDP 点击后零 overlay，菜单根本不弹 |
| 2 | 「完成」用**CDP 点击** | 原生 click | 原生 click 有时无响应，CDP 稳定 |
| 3 | 素材行点击**不等于**添加 | 只点素材行 | 面板关闭但角色仍为空，必须再点「添加媒体」 |
| 4 | 名称必须用 `input.name-input[placeholder="角色名称"]` | `input.name-input` | 页面上有两个 input，命中错的那个 |
| 5 | 写输入框必须用**原生 setter + input/change/blur** | `fill --sel="...带引号..."` | shell 吃掉引号，选错元素或静默失败 |
| 6 | 步骤 ① 必须先回项目根 | 直接 goto /character | 求值读到上一个文档，按钮找不到 |

> **注意第 1 条与生成按钮的矛盾**：`--mode video/image` 的「开始生成」
> **必须 CDP**，而角色页的这三个按钮**必须原生 click**。
> 同一个页面里两种规则并存，不要想当然套用。

### 8.3 素材定位

素材列表按**时间正序**（最老在前），且标题是 flow 自动生成的英文摘要
（如 `Cat standing in boxing ring`）。所以用 `--media <关键词>` 做**标题子串匹配**，
不要用下标。匹配不到时会列出全部可用标题，便于纠正关键词。

### 8.4 已知遗留

（已解决，见 8.5）

---

## 九、✅ 角色库管理（列举 / 改名 / 删除）2026-11-30 验证通过

```bash
node scripts/cli.mjs --character-list                    # 列出所有角色
node scripts/cli.mjs --character-rename "旧名" --to "新名"  # 重命名
node scripts/cli.mjs --character-delete "名称" --all       # 删除（含所有同名残留）
node scripts/cli.mjs --characters "甲:素材词,乙:素材词"      # 批量创建
```

全部 0 点数。

### 9.1 五个必须照做的新约束

这一轮踩的坑比第八节更隐蔽，因为**每一步都"看起来成功"**：

| # | 约束 | 错误做法 | 现象 |
| :-- | :--- | :--- | :--- |
| 1 | 「移至回收站」必须**原生 `el.click()`** | `click --cdp` | URL 不变、无确认框、无报错，角色纹丝不动 |
| 2 | 改名必须先点「修改名称」进编辑态 | 直接写 input.value | DOM 上看着改了，点完成也发了 RPC（`mrlkwd` 返 200），但服务端收到的是旧名字 |
| 3 | **创建页的「完成」不提交名称字段** | 在创建页填名称后直接点完成 | 角色建出来恒为「未命名的角色」 |
| 4 | 角色流程不能调 `prepareProject` | 复用视频流程的 `prepareProject` | 它会把 URL 归一化到项目根页，角色名称输入框随之消失 |
| 5 | 输入框要用 `execCommand('insertText')` | 原生 setter 或 `fill --sel` | setter 只改 DOM 值，Angular form state 不更新 |

### 9.2 可靠的角色创建流程（两段式）

约束 3 决定了创建必须分两段，代码里已封装为：

```text
第一段：/character → 从项目中添加 → 选图 → 填资料 → 点完成
        ↓ 此时角色已落库，但名字是「未命名的角色」
第二段：进 /character/<uuid> → 点「修改名称」 → 写新名 → 点完成
        ↓ 名字才真正生效
```

`saveCharacter()` 返回后拿到的 `characterId` 可能来自两个位置 —— 跳转到编辑页时从
URL 取，跳回项目根页时从「未命名的角色」卡片点进去再取。取到后再调
`renameCharacterById()` 完成第二段。

### 9.3 无 ID 时的死循环保护

按名称批量删除时，如果删除不生效，下一轮会再次命中同一个角色而无限循环。
`deleteCharacter` 里加了保护：**连续两轮拿到相同 characterId 就立即抛错**。
这个保护是必需的 —— 第一版没加，实测原地重复了 26 次。

### 9.4 侧栏视图切换

角色卡片在项目根页的媒体网格里。`attachProject()` 不做导航，所以
`listCharacters()` / `deleteCharacter()` 内部会自己 `goto` 项目根页再读卡片，
并等待列表**连续两次读数一致**才算稳定（删除后列表会异步重排，固定 sleep 会读到旧状态）。

---

## 三、场景模块（Scene）

### 3.1 侧栏"场景"视图

点击后内容区为**空状态**：*"开始创建或拖放媒体"*，且**没有创建按钮**。
这是场景列表（当前项目为空），不是创建入口。

### 3.2 时间线编辑器 `/project/<id>/scene/new`

页面结构：

- 顶栏：`返回` / `收藏` / `下载场景` / `移至回收站` / `完成场景编辑`
- 预览区：`切换宽高比`（16:9）、静音、播放控制、全屏、循环
- 时间轴：`添加片段`、`zoom_out` / `zoom_in`
- 片段编辑：`div.ProseMirror`，占位符**"选择要编辑的片段"**
- 生成区：`设置触发器` 显示默认 **`8 秒`** 片段时长；模型 `Omni 1.2 Flash`；`开始生成`

**与视频模块的差异（重要）**：

| 维度 | 视频模块 | 场景模块 |
| :--- | :--- | :--- |
| 单次时长 | 15 秒（可调 00-16 刻度） | **8 秒片段** |
| 结构 | 单条提示词出片 | 多片段拼接时间线 |
| 提示词框 | `ProseMirror` 描述整条视频 | `ProseMirror` 描述**选中的那个片段** |
| 缓存机制 | 无 | "隐藏历史记录"（版本历史） |
| 下载 | `下载媒体内容` | `下载场景` |

场景模块是**多镜头叙事**的正确工具：8 秒一片段，多片段拼成完整打斗戏，
且能挂载角色资产保证跨片段一致性。

> **2026-12-04 实测补充（第 1 条起始视频也可挂载角色）**：
> 项目根页底部的视频/图片提示框（`flow-base-prompt-box`）**同样自带「在提示框中添加素材」按钮**（`button.add-ingredient-button`）。在配置好画幅/分辨率/批次后挂载角色，界面会自动切入 `视频 · 素材` 子模式（保持 9:16/16:9、720p、x1，60 点）并直接激活「开始生成」。
> 已封装为 `--with-characters`（共用 `attachCharacterToPromptBox` 辅助函数）。

---

## 四、对 video 生成流水线的意义

当前 `leo-flow-video` 只驱动了**视频模块**（`/project/<id>`）。

若要做"两只猫对打 30 秒以上、且跨镜头毛色体型稳定"，纯文生视频做不到
（Veo 单次 15 秒、且每镜重新描述容易漂移）。正确路径是：

```
角色模块  →  生成/注册 银渐层 与 奶牛猫 两张角色定妆图
              ↓
场景模块  →  多个 8 秒片段，每个片段引用同一角色资产
              ↓
下载场景  →  整条时间线导出
```

这也解释了上一轮生成的短片里"体型差不够明显"的根因：
**没有角色资产锚定，纯靠文字描述，模型每镜自由发挥。**

---

## 五、DOM 选择器速查

```text
# 侧栏导航（三项均为 button，无 href）
mat-mdc-list-item                        → 含文本 "角色" / "场景" / "视频"

# 角色列表
.character-page-content
.flow-character-preset-carousel-host
.preset-card                             → 预设卡片
.preset-card-title / .preset-card-description

# 角色创建
input.name-input                         → 角色名称
textarea.personality-textarea            → 行为举止
.editable-text-input                     → 未命名角色占位
button[aria-label="开始生成"]
button[aria-label="完成"]                → 保存落库

# 场景时间线
button[aria-label="添加片段"]
button[aria-label="下载场景"]
button[aria-label="完成场景编辑"]
button[aria-label="设置触发器"]           → 显示片段时长（8 秒）

# 通用
button.generate-icon-button               → 旧版生成按钮
button[aria-label="开始生成"]             → 新版生成按钮（当前有效）
```

> ⚠️ flow.google.com 启用了 **Trusted Types**，常规 `eval` 注入会被浏览器拦截，
> 必须走 CDP `Runtime.evaluate` 通道（`leo-lantern eval --cdp`）。

---

## 七、✅ 已落地的图片生成能力（2026-11-30 验证通过）

`--mode image` 已实现并端到端跑通：**生成 → 下载 → 归档全链路成功**。

```bash
node scripts/cli.mjs --prompt "银渐层公猫定妆照，银白色短毛，脸型清瘦，身体微胖" \
  --mode image --ratio 16:9
```

实测产物：`成片/原始版/<标题>_16x9.jpg`（0.70 MB），`pointsCost: 0`。

### 7.1 绕开 `/character/new` 的原因

`/project/<id>/character/new` 并非合法新建路由（`"new"` 会被当作角色 ID 导致 `ogiZ0b` 找不到实体返回 `[5]`）。若要在角色页直接出图，必须访问 **`/project/<id>/character`**（已封装为 `--character-generate`）；若要先出图再挑选导入，则用 `--mode image` + `--character` 组合。

### 7.2 五个必须照做的技术约束

按踩坑顺序排列，每一条都曾导致静默失败：

| # | 约束 | 错误做法 | 现象 |
| :-- | :--- | :--- | :--- |
| 1 | 生成按钮必须 `--cdp` | 合成 `el.click()` / `click --sel` | 事件到达但零请求，静默无报错 |
| 2 | 设置浮层选中态读 `mat-button-toggle` 的 `aria-checked` | 读内部 `<button>` 的 aria | 永远读到未选中，参数校验死循环 |
| 3 | 必须先回项目根页 | 停在 `/edit/`、`/character` 复跑 | 这些子页没有模式/画幅浮层 |
| 4 | 素材格按**正序**排列（最老在前） | 取 `tiles[0]` 当最新 | 下载到最老的图 |
| 5 | 「更多选项」是 `visibility:hidden` | 只派发 `mouseenter` | 按钮不可见，点不到 |

### 7.3 「更多选项」菜单的完整解法

这是最顽固的一处，两个条件缺一不可：

```js
// ① 强制显形（按钮默认 visibility:hidden，仅真实 hover 显示）
style.textContent = "[data-flow-target='1'] button[aria-label='更多选项']" +
                    "{visibility:visible!important;opacity:1!important;display:flex!important;}";

// ② 派发完整鼠标事件序列（Angular Material 菜单缺任一步都不开）
['pointerover','mouseover','pointerenter','mouseenter',
 'pointerdown','mousedown','pointerup','mouseup','click'].forEach(fire);
```

> ⚠️ 另注：CDP 求值对 `async` 返回值处理不可靠（实测返回 `null`），
> 这类 DOM 操作一律写成**同步 IIFE**。

### 7.4 刚生成完要重试菜单

生成结束后素材格仍在重排，首次打开菜单可能只挂出空壳（只有"更多"标题）。
代码里已加 5 次重试 + 每轮重新派发点击序列。

### 7.5 下载路径

**不走编辑页**。编辑页的 `下载媒体内容` 按钮点击后菜单常不展开，且容易进错图。
改走项目素材格：`最新 tile → 更多选项 → 下载 → 1K 原始尺寸`，稳定可用。

### 7.6 图片参数（设置浮层）

| 项 | 可选值 |
| :--- | :--- |
| 类型 | 图片 / 视频 / 帧 / 素材 |
| 画幅 | 16:9 / 4:3 / 1:1 / 3:4 / 9:16 |
| 模型 | 🍌 Nano Banana 2.1 |
| 思考等级 | 低 / 中 / 高 / 深入透彻 |
| 消耗 | **0 点数（免费）** |
