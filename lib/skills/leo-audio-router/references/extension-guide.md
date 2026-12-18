# Extension Guide — 扩展新引擎、管线与模型分类

`leo-audio-router` 将 **用户状态与分类模型路径 (`scripts/lib/config.mjs`)**、**注册表与路由 (`scripts/lib/registry.mjs`)** 和 **引擎适配器 (`scripts/lib/engines/*.mjs`)** 完全解耦。

## 方式一：零代码声明式扩展（`custom-engines.json`）

无需修改 skill 源码，只需在 `~/.config/leo-audio-router/custom-engines.json` 添加自定义 CLI 定义，例如接入 `whisper-cli` 或自定义 `audiosep` 包装脚本：

```json
[
  {
    "id": "audiosep-cli",
    "displayName": "AudioSep Text-Prompted Separator",
    "category": "audio_separation",
    "subdir": "audiosep",
    "tasks": ["text-sep"],
    "binaries": ["audiosep-cli"],
    "defaultModel": "audiosep_base_4M_steps.ckpt",
    "argsTemplate": [
      "--audio", "{input}",
      "--output", "{outputDir}",
      "--model-dir", "{modelDir}",
      "--prompt", "{stem}"
    ],
    "env": {
      "HF_HOME": "{sharedHfDir}"
    }
  }
]
```

支持的模板变量：`{input}`、`{outputDir}`、`{modelDir}`、`{sharedHfDir}`、`{model}`、`{format}`、`{stem}`、`{task}`。

## 方式二：代码级 Adapter 扩展

1. 在 `scripts/lib/engines/<id>.mjs` 新建适配器，导出：
   - `meta`：`id`、`displayName`、`category`、`subdir`、`tasks`、`binaries`、`pypiPackage`、`defaultPython`、`recommendedModels`
   - `doctor(ctx)`
   - `installOrUpdate(ctx, action, opts)`
   - `listModels(ctx)`
   - `buildCommand(ctx, req, doc)`
   - `run(ctx, req)`
2. 复用 `scripts/lib/engines/base.mjs` 中的 `standardDoctor`、`standardUvLifecycle`、`executeEngineCommand`，避免重复实现探测、超时和输出校验逻辑。
3. 在 `scripts/lib/registry.mjs` 的 `BUILTIN_ENGINES` 中加入该模块，并在 `references/engines/` 补充对应文档。

## 新增 `~/project/AI-MODEL` 分类目录

如果新接入的工具属于语音识别、TTS 或其他领域，只需：
1. 在 `config.json` 的 `category_dirs` 添加（或复用）对应键，例如 `"speech": "speech"`；
2. 将新适配器的 `meta.category` 设为 `"speech"`；
3. 运行 `node scripts/router.mjs init --json` 自动创建新分类目录。
