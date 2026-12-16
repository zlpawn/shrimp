# leo-ppt-brief (汇报与述职内容母本整理引擎)

> 一个模块化、可插拔场景 Profile 的上游内容策划 Skill：把杂乱的工作素材整理成强论证结构的「按页整理稿 + 逐页演讲稿」，并无缝交接给 **`leo-ppt-router`** 出片。

---

## 🌟 核心特性

1. **论证驱动而非流水账**：遵循「讲人而不是讲项目」「每条追问所以呢」「按实力与角度互补排序」「绝不编造数字」四大原则。
2. **双产物闭环交付**：
   - **按页整理稿（Brief）**：结论句标题 + 带数据短句要点 + 证据来源 + 缺口标注；
   - **逐页演讲稿（Speech）**：第一人称口语正文 + 过渡句 + 语速倒推时长 + 评委预判追问与回答要点。
3. **可插拔场景 Profile（高扩展架构）**：核心 7 步流程与场景结构完全解耦，内置 5 套成熟 Profile（`annual-review` 年度述职、`promotion-defense` 晋升答辩、`probation-review` 试用期转正、`quarterly-review` 季度复盘、`executive-briefing` 跨级汇报），新增场景只需在 `profiles/` 新增一个 `.md` 文件。
4. **实战工具箱全覆盖**：内置「深/广/潜力项目三角」「提炼表驱动成长/反思/规划」「无业务数据 5 阶证据梯子」「失败/被砍项目止损打法」「AI 探索五段式」及 9 类棘手场景 FAQ。
5. **与 `leo-ppt-router` 原生协同**：整理稿末尾自动生成标准交接卡片（携带场景、大纲路径与演讲稿 Speaker Notes），一键交给 `leo-ppt-router` 选风格（如内置 `S1 科技蓝产研风`、`ppt-master`、`dashi-ppt` 等）渲染成最终 PPTX / HTML。

---

## 📂 内置场景 Profile

| Profile | 适用场景 | 默认页数 |
| :--- | :--- | :--- |
| `annual-review` | 年度述职 / 年终总结（默认标准版） | 10 页 |
| `written-review` | 飞书述职 / 绩效自评 / 书面总结（纯文档） | 6 节 |
| `promotion-defense` | 晋升答辩（对标目标职级、加重潜力与跃迁） | 8–10 页 |
| `probation-review` | 试用期转正（交付、融入与前 3 个月规划） | 5–6 页 |
| `quarterly-review` | 季度 / 阶段复盘（短时高频、加重复盘） | 6 页 |
| `executive-briefing` | 跨级 / 高层汇报（业务语言、要决策与资源） | 5–7 页 |

---

## 💻 安装

在仓库根目录执行以下命令，将 `leo-ppt-brief` 复制到中央技能目录（`~/.agents/skills`）与 Antigravity 全局技能目录（`~/.gemini/config/skills`）：

### macOS / Linux (Bash)
```bash
mkdir -p ~/.agents/skills ~/.gemini/config/skills
cp -r "lib/skills/leo-ppt-brief" ~/.agents/skills/
cp -r "lib/skills/leo-ppt-brief" ~/.gemini/config/skills/
```

### Windows (PowerShell)
```powershell
Copy-Item -Path "lib\skills\leo-ppt-brief" -Destination "$HOME\.agents\skills\" -Recurse -Force
Copy-Item -Path "lib\skills\leo-ppt-brief" -Destination "$HOME\.gemini\config\skills\" -Recurse -Force
```

---

## 📄 许可协议 (License)
MIT License.
