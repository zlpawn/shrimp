# 配置结构、项目登记与路径解析

`SKILL.md` 只写通用的教学与查证规则，不写任何具体项目名或本机路径。路径、文档清单、项目登记都放在 `~/.shrimp/skills/leo-fe-transcoder/config.json`，统一用 `node <skill>/scripts/docs.mjs config` 查看、`config set` 修改（支持点号路径，如 `projects.<key>.repos.front=./web`；值写 `null` 表示清空；点号是分隔符，所以项目 key 里不要带 `.`）。

---

## 一、config.json 结构

```json
{
  "version": "1.0.0",
  "anchors": {
    "docs_root": "/path/to/docs",
    "java_sdk_root": "~/.sdkman/candidates/java/current",
    "obsidian_vault_root": "/path/to/obsidian-vault",
    "vault_subpath": "FE-Wiki",
    "learning_plan_subpath": "FE-Wiki/LEARNING.md"
  },
  "docs": {},
  "web_sources": {},
  "active_project": "<project-key>",
  "projects": {
    "<project-key>": {
      "name": "项目展示名",
      "workspace_root": "/path/to/workspace",
      "repos": {
        "front": "./web",
        "backend": "./server",
        "optional_external": "/optional/absolute/path"
      },
      "vault_subpath": "项目知识库子目录",
      "learning_plan_subpath": "项目知识库子目录/FE-LEARNING.md"
    }
  }
}
```

### 字段约定

| 字段 | 含义 | 何时写入 |
| :--- | :--- | :--- |
| `anchors.docs_root` | 官方框架文档的本地副本目录，每份文档一个子目录（目录名即文档 id） | 首次使用 |
| `anchors.java_sdk_root` | 运行 Java 对照代码用的 JDK | 首次使用（`config` 的 `detected` 给出候选） |
| `anchors.obsidian_vault_root` | Obsidian 知识库根目录 | 首次使用或首次沉淀 |
| `anchors.chrome_path` | 可选。`run_demo.mjs` 用的 Chrome / Chromium 可执行文件；不填时自动在常见安装位置查找 | 自动查找失败时 |
| `anchors.vault_subpath` | 通用前端知识卡片的子目录，相对 `obsidian_vault_root` | 首次沉淀时与用户确认 |
| `anchors.learning_plan_subpath` | 通用前端学习进度文件，相对 `obsidian_vault_root` | 首次沉淀时与用户确认 |
| `docs` | 按文档 id 覆盖或新增文档源，字段同 `docs.mjs` 的 `DEFAULT_DOCS`（`framework`、`minMajor`、`maxMajor`、`lang`、`repo`、`branch`、`paths`、`urlBase`、`strip`、`ext`，可选 `datedBlog`、`note`） | 需要换文档源时 |
| `web_sources` | 按 id 覆盖或新增联网查的可信站点，字段同 `docs.mjs` 的 `DEFAULT_WEB_SOURCES`（`name`、`domain`、`topics`，可选 `kind: "source"` 表示源码仓库；MDN 另有 `search`、`locales`）。例：加入团队内部的前端规范站 | 需要增减可信站点时 |
| `projects.<key>.workspace_root` | 项目工作区根目录 | 登记项目时 |
| `projects.<key>.repos` | 关联仓库。相对路径相对 `workspace_root` 解析；`front` 是前端仓库，`backend` 是后端仓库（讲前后端交界时去这里找代码） | 登记项目时 |
| `projects.<key>.vault_subpath`、`learning_plan_subpath` | 这个项目的前端卡片目录和学习进度文件，相对 `obsidian_vault_root` | 首次沉淀这个项目的内容时 |

所有知识库路径都相对 `obsidian_vault_root`，换电脑时只改这一项。

### 知识库路径的用途

本 skill 不预置字典和题库，这两样都从学习者的知识库里现取，所以下面的路径不只用于沉淀：

| 用途 | 读哪里 |
| :--- | :--- |
| 讲新概念前，查之前用过的类比，保持一致 | `vault_subpath`（通用）和当前项目的 `vault_subpath` 下的卡片，尤其是卡片开头的术语速查表 |
| 补充本轮用到的旧概念 | 同上，找这次要用到的旧概念在哪张卡片 |
| 继续学习 | 优先读当前项目的学习进度，缺失时读通用进度。确认目标、剩余预算、下一步、练习与复述偏好 |
| 面试演练出题、复习 | `learning_plan_subpath`（通用）和当前项目的 `learning_plan_subpath` 里的复习队列、易错点、出过的题 |

路径没配置或文件不存在时（第一次学），跳过这一步，不阻塞讲解。

---

## 二、确定当前项目

按顺序匹配，匹配到就停：

1. 当前工作目录落在某个项目的 `workspace_root` 或某个 `repos` 路径之下；
2. 用户在对话中点名了某个项目（按 `name` 或 key 匹配）；
3. 回退到 `active_project`。只学通用知识时不强制绑定项目。

确定前端仓库后，讲解前对它跑 `detect_stack.mjs`。同一个工作区里有多个前端仓库时，按用户正在看的文件所在仓库来定。

---

## 三、缺失与容错

- **项目未登记**：用户在某个前端仓库里学习或改代码，但 `projects` 里没有它，提醒用户登记。用 `detect_stack.mjs` 的 `name` 作为默认项目名，`root` 作为前端仓库路径给用户确认；再问一句有没有对应的后端仓库（可以跳过）。确认后用 `config set` 写入。
- **核心路径失效**（换了电脑、移动了目录）：`docs.mjs config` 的 `missing` 会列出来。用到这一项时，把 `detected` 里的候选给用户确认后写回；用不到的不打扰。
- **可选仓库缺失**：`repos` 里某个路径不存在或为 `null`（例如只拷贝了前端仓库），静默跳过，基于能看到的代码继续讲，不阻塞。讲到需要后端代码的地方，说明「尚未核实后端实现，这里按前端代码和接口约定推断」。
- **项目里没有 `node_modules`**：版本按锁文件判断（`detect_stack.mjs` 已处理）；不擅自安装依赖，需要在项目里运行代码时先问用户。

---

## 四、新增项目清单（不改 SKILL.md）

1. `node <skill>/scripts/detect_stack.mjs <前端仓库>`，确认技术栈和版本；
2. `node <skill>/scripts/docs.mjs config set projects.<key>.name=<名称> projects.<key>.workspace_root=<目录> projects.<key>.repos.front=<相对或绝对路径>`，需要时再加 `repos.backend`；
3. `node <skill>/scripts/docs.mjs resolve --project <前端仓库>`，确认对应版本的文档已下载，没有就 `sync`；
4. 首次沉淀这个项目的内容时，再与用户确认 `vault_subpath` 和 `learning_plan_subpath`。
