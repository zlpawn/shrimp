# 场景路由矩阵与开放编排体系

Router 负责识别用户场景意图并调度最匹配的下游编排工程。采用开放式接入卡驱动机制（Plugin & Registry），执行方式完全由对应接入卡及其入口文档决定。

---

## 预置编排项目矩阵

| 场景 | 触发词 | 预置项目 | 画面来源 | 音频类型 | 接入卡 |
|---|---|---|---|---|---|
| 给个主题，快速或批量出「旁白 + 素材混剪 + 字幕 + BGM」的竖屏信息流短视频 | 批量、快速出一条、信息流、混剪、矩阵号、给个主题就行、抖音/小红书/TikTok 竖屏 | MoneyPrinterTurbo | 素材库关键词匹配，可选生成模型 | 内生 | [接入卡](projects/MoneyPrinterTurbo.md) |
| 已有素材的加工：真人口播剪辑、长视频切短、播客转视频、多语字幕与配音、录屏演示、档案素材纪录片、预告片、主题讲解、数字人口播 | 剪辑我的素材、长视频切片、播客转视频、翻译配音、多语字幕、录屏演示、纪录片混剪、预告片、数字人口播 | OpenMontage | 素材优先，Python 工具 + 13 条 pipeline | 内生 | [接入卡](projects/OpenMontage.md) |
| 用 AI 生成的人物表演：UGC 口播、短剧、双人播客、街头采访、排行榜、讲解员 + MG、旁白带货 | AI 人物出镜、UGC 口播、短剧、双人播客、街头采访、排行榜、讲解员、复刻这条社媒视频 | hypit | 生成优先，以词为锚的时间轴 | 内生 | [接入卡](projects/hypit.md) |
| 指定风格的代码短片（66 种风格，含「剪辑与纪实」「实证影像」），保存自己的风格 | 点名库里的风格（油画厚涂、浮世绘、卫星简报、产品拆解……）、有哪些风格、存成我的风格 | lemo-opuscar | 代码逐帧 | 内生（可外配） | [接入卡](projects/lemo-opuscar.md) |
| 不限风格的代码视频：先出三个方案加预览、按用户音乐卡点、绿幕人物 + 代码场景、Manim、只要提示词 | 用代码做视频、先给几个方案、按我的音乐卡点、绿幕人物、Manim、只要提示词 | xilo-opus-video | 代码逐帧 | 可选 | [接入卡](projects/xilo-opus-video.md) |
| 中文知识口播（15–60 秒）→ 风格讲解动画，可直接拖进剪映 | 把这段口播做成动画、手绘笔记/扁平流程图/复古报刊等 7 套风格、拖进剪映 | dashi-animationstyle | 代码逐帧 | **必须先有口播** | [接入卡](projects/dashi-animationstyle.md) |
| 具名艺术家笔法、名画穿越、YouTube 解说语法（Vox / 3b1b / Kurzgesagt / 白板 / 财经） | 梵高/莫奈等具名艺术家、名画穿越、艺术史、Vox/3b1b/Kurzgesagt/白板/财经解说 | huashu-art-motion | 代码 + 生成帧 | 可选 | [接入卡](projects/huashu-art-motion.md) |
| 用真实网页做产品宣传片（镜头卡、Ink Press 模板、导出剪映工程），或给已有视频配音效 | 产品宣传片、给我的网站/App 做片、Ink Press、给视频配音效 | video-shotcraft | 真实页面截图 + Remotion | 无旁白 | [接入卡](projects/video-shotcraft.md) |
| 物理手绘工艺（32 种）、逐笔绘画延时动画、纯代码作曲、网页交互组件 | 真实笔触手绘（圆珠笔/蓝晒/水墨/版画/粉笔）、画画过程延时、纯代码算术配乐、网页交互 (<ani-doodle>) | anidoodle | 代码纯函数 | 纯代码实时合成 | [接入卡](projects/anidoodle.md) |
| 小说/长篇剧本漫剧改编、角色一致性短剧、多宫格分镜、导出剪映工程精修 | 小说改漫剧、网文改编、角色一致性、短剧、多宫格分镜、导出剪映草稿、剪映工程精修 | ArcReel | 生成优先 (Asset Sheet + 多宫格切片 + 视频) | 内生/外配 | [接入卡](projects/ArcReel.md) |
| 长视频/播客/讲座/B站或YouTube链接/OBS录屏自动高光切片、封面与多端发布包 | 长切短、播客切片、高光剪辑、直播回放切片、从这个链接做短视频、ZIP发布包 | autoclip | 原片切片优先（本地 FFmpeg + 29+ 模板/景深） | 保留原声 | [接入卡](projects/autoclip.md) |

---

## 动态接入新项目规范 (Pluggable Registry)

Router **绝不锁死项目上限**：
- **接入卡即协议**：任何未来新开源项目（如最新的长视频剧集引擎、3D 空间合成工具、数字人管线等），只要在 `references/projects/<新项目名>.md` 放置一份接入卡（规范见下），并执行 `registry.py register <新项目名> <本地路径>`，Router 将**自动将该项目纳入场景感知与智能路由**；
- 接入卡标准内容：必须包含 `## 适合`、`## 不适合`、`## 安装`、`## 交接`、`## 音频` 章节。

---

## 编排工程与底层生成服务商的正交协同架构

编排项目（如 OpenMontage、hypit、lemo 等）决定**全片剪辑逻辑、时序轨道与表现形式**；
生成工具（如 `leo-autodl-imagine-video`、`voicestudio` / `omnivoice`）作为**无版权原创资产服务商**。

- **协同机制**：
  当编排工程在制作过程中发现：
  1. 原始素材缺失；
  2. 原始素材含明星真人肖像、侵权切片或大面积水印台标；
  3. 需要高画质原创 AI 电影级镜头；
  编排工程可向 `leo-autodl-imagine-video` 下发分镜渲染请求，将生成的 8K 镜头生肉存入 `<工程目录>/素材/`，再由编排工程统一完成时间线多轨组装与混音。

---

## 重叠项目的区分规则

下面规则里的简称：huashu = huashu-art-motion，lemo = lemo-opuscar（「lemo 目录」指它的 66 种风格库），dashi = dashi-animationstyle，xilo = xilo-opus-video。

- 手绘延时与物理工艺：需要真实的绘画下笔过程（Timelapse/画法教学）、32 种物理工艺（圆珠笔/蓝晒/水墨/版画/粉笔等）、纯代码实时配乐/音效、或轻量网页组件（<ani-doodle>/离线 HTML）一律 → anidoodle。
- 小说改编漫剧/连贯剧情短剧、多宫格分镜、需要导出剪映草稿精修一律 → ArcReel。
- 要 AI 生成人物表演 → hypit；加工已有素材 → OpenMontage。两者都能复刻参考视频：社媒真人表演类 → hypit，混剪 / 预告 / 讲解类 → OpenMontage。
- 从长视频/播客/YouTube或B站链接/OBS录屏中自动提取高光切片并输出平台成片、封面、文案与 ZIP 发布包 → autoclip；已有成片/口播精剪、多语配音或参考视频混剪 → OpenMontage。
- 「批量」「快速出一条」「信息流」「矩阵号」「给个主题就行」 → MoneyPrinterTurbo；要镜头设计和风格 → 代码视频类或 OpenMontage。
- 点名艺术家或要「穿越」 → huashu；风格在 lemo 目录里 → lemo。
- 已有或要生成口播的中文讲解 → dashi。
- 没指定风格、想先看几个方案、要绿幕合成或 Manim → xilo。
- 产品宣传片一律 → video-shotcraft。

## 歧义处理

先按上面的「重叠项目的区分规则」判断；规则仍判断不了、且命中两个及以上项目时，再给出最多 2 个候选和一句话区别，让用户选。
没有命中任何触发词时（比如「我想做个视频」），回到 SKILL.md 展示场景导航卡片；用户描述需求后仍然一个都不命中，按 references/fallback.md 处理。

## 已移除

- `mg-styles-15`：只有 15 份提示词，不是 skill，固定 10 秒；风格被 lemo-opuscar 覆盖，自由创作被 xilo-opus-video 覆盖。
