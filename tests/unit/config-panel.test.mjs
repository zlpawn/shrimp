/**
 * Config panel regression tests.
 *
 * These cover the live UI sources: desktop/src/app.ts (JS, esbuild-bundled),
 * desktop/index.html (HTML shell), and desktop/src/styles/panel.css (styles).
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";

const ROOT = path.resolve(".");

// The panel is split across three live sources after the Electron shell removal:
// app.ts (JS, bundled by esbuild), index.html (HTML shell), panel.css (styles).
// Tests read them together so assertions can match content wherever it lives.
let _sourcesCache = null;
async function readSources() {
  if (_sourcesCache) return _sourcesCache;
  const [app, idx, css] = await Promise.all([
    readFile(path.join(ROOT, "desktop", "src", "app.ts"), "utf8"),
    readFile(path.join(ROOT, "desktop", "index.html"), "utf8"),
    readFile(path.join(ROOT, "desktop", "src", "styles", "panel.css"), "utf8"),
  ]);
  _sourcesCache = app + "\n" + idx + "\n" + css;
  return _sourcesCache;
}

test("config panel exposes Codex tools, reasoning, and image capabilities", async () => {
  const html = await readSources();
  assert.match(html, /Codex 能力/);
  assert.match(html, /capabilities-input-image/);
  assert.match(html, /capabilities-reasoning/);
  assert.match(html, /capabilities-tools/);
  assert.match(html, /wire_api = "responses"/);
});

test("Codex capability controls and active navigation use compact product styling", async () => {
  const html = await readSources();
  assert.match(html, /\.nav-item\.active\s*\{[^}]*box-shadow:\s*inset 2px 0 0/s);
  assert.match(html, /\.capability-options\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)/s);
  assert.match(html, /\.capability-option\s*\{[^}]*display:\s*flex[^}]*align-items:\s*center/s);
  assert.match(html, /\.capability-checkbox\s*\{[^}]*width:\s*16px[^}]*height:\s*16px[^}]*padding:\s*0/s);
  assert.match(html, /class="capability-option"/);
  assert.match(html, /class="capability-checkbox"/);
  assert.doesNotMatch(html, /class="checkbox-row"/);
});

test("config panel supports stable endpoint ids, secret status, exposure, and conflict suggestions", async () => {
  const html = await readSources();
  assert.match(html, /crypto\.randomUUID\(\)/);
  assert.match(html, /readonly[^>]*endpoint-id|endpoint-id[^>]*readonly/);
  assert.match(html, /has_api_key/);
  assert.match(html, /expose_models/);
  assert.match(html, /duplicate_public_model/);
  assert.match(html, /invalid_claude_model_name/);
  assert.match(html, /suggestion/);
  assert.match(html, /delete endpoint\.api_key/);
  assert.match(html, /createTemplateEndpoint/);
  assert.doesNotMatch(html, /codex:\s*\{\s*endpoints:\s*\[JSON\.parse/);
});

test("local CLI hub can install and uninstall managed global shell shims", async () => {
  const html = await readSources();
  assert.match(html, /cli-shim-path-status/);
  assert.match(html, /安装全局/);
  assert.match(html, /卸载全局/);
  assert.match(html, /\/v1\/cli\/shims/);
  assert.match(html, /~\/\.shrimp\/bin/);
  assert.match(html, /Git Bash/);
  assert.match(html, /zsh/);
});

test("Codex endpoint editor offers Anthropic Messages protocol and auth selection", async () => {
  const html = await readSources();
  assert.match(html, /Anthropic Messages 协议/);
  assert.match(
    html,
    /\['anthropic',\s*'openai-responses',\s*'openai-chat',\s*'workbuddy',\s*'ofm',\s*'grok',\s*'antigravity'\]/,
  );
  assert.match(html, /<label>鉴权方式<\/label>/);
  assert.match(html, /value="bearer"/);
  assert.match(html, /value="x-api-key"/);
});

test("endpoint detail provides an explicit manual save action", async () => {
  const html = await readSources();
  assert.match(html, /id="save-node-\$\{client\}-\$\{index\}"/);
  assert.match(html, /onclick="saveNode\('\$\{client\}', \$\{index\}\)"/);
  assert.match(html, /window\.saveNode\s*=\s*async function/);
  assert.match(html, /saveConfig\(\{\s*button:\s*btn,\s*client,\s*scope:\s*'node'/);
});

test("each client can add capability nodes from the grouped node menu", async () => {
  const html = await readSources();
  assert.match(html, /data-client="code"/);
  assert.match(html, /data-client="desktop"/);
  assert.match(html, /data-client="codex"/);
  assert.match(html, /title:\s*'聊天模型'/);
  assert.match(html, /title:\s*'视觉兜底'/);
  assert.match(html, /title:\s*'联网搜索'/);
  assert.match(html, /title:\s*'向量模型'/);
  assert.match(html, /onclick="addNodeByPurpose\('\$\{client\}', '\$\{option\.purpose\}'\)"/);
  assert.match(html, /purpose:\s*'vision_fallback'/);
  assert.match(html, /addWebSearchEndpoint/);
  assert.match(html, /purpose:\s*'web_search'/);
  assert.match(html, /purpose:\s*'embedding'/);
  assert.match(html, /type:\s*'openai-chat'/);
  assert.match(html, /OpenAI Embeddings 协议/);
  assert.match(html, /setAsDefaultEmbedding/);
  assert.match(html, /setAsDefaultWebSearch/);
  assert.match(html, /vision_fallback_enabled:\s*true/);
  assert.match(html, /视觉兜底模型/);
  assert.match(html, /vision_model/);
});

test("endpoint list renders chat and capability nodes in separate groups", async () => {
  const html = await readSources();
  assert.match(html, /function createEndpointGroupsHTML/);
  assert.match(html, /title:\s*'聊天模型'/);
  assert.match(html, /title:\s*'视觉兜底'/);
  assert.match(html, /title:\s*'联网搜索'/);
  assert.match(html, /title:\s*'向量模型'/);
  assert.match(html, /class="node-group-header"/);
  assert.match(html, /class="node-group-count"/);
});

test("new embedding node starts without preset models or task-level options", async () => {
  const html = await readSources();
  const addEmbeddingSource = html.match(
    /window\.addEmbeddingEndpoint = function\(client\) \{[\s\S]*?\n\}/,
  )?.[0] || "";

  assert.match(html, /输出维度（可选，留空使用模型默认值）/);
  assert.match(html, /updateEndpoint\('\$\{client\}', \$\{index\}, 'dimensions'/);
  assert.doesNotMatch(html, /批处理大小|batch_size/);
  assert.doesNotMatch(addEmbeddingSource, /dimensions/);
  assert.match(addEmbeddingSource, /models:\s*\[\]/);
  assert.match(addEmbeddingSource, /embedding_model:\s*""/);
  assert.match(addEmbeddingSource, /base_url:\s*""/);
  assert.doesNotMatch(addEmbeddingSource, /text-embedding-3-small|BAAI\/bge-m3/);
  assert.match(html, /请先填写向量模型节点的 Base URL/);
});

test("section header actions stay compact and wrap cleanly on narrow screens", async () => {
  const html = await readSources();
  assert.match(html, /\.section-header-actions\s*\{[^}]*flex:\s*0 0 auto/s);
  assert.match(html, /\.section-header-actions \.btn\s*\{[^}]*white-space:\s*nowrap/s);
  assert.match(html, /\.add-node-popover\s*\{[^}]*width:\s*292px/s);
  assert.match(html, /\.add-node-option\s*\{[^}]*grid-template-columns:\s*34px minmax\(0,\s*1fr\)/s);
  assert.match(html, /function createAddNodeOptionsHTML/);
  assert.match(html, /window\.toggleAddNodeMenu/);
  assert.doesNotMatch(html, /<select class="add-node-menu"/);
  assert.match(html, /@media\s*\(max-width:\s*760px\)[\s\S]*?\.section-header\s*\{[^}]*flex-direction:\s*column/s);
  assert.match(html, />\s*迁移历史会话\s*</);
});

test("each upstream model exposes vision capability, context window, and max tokens dropdowns", async () => {
  const html = await readSources();
  assert.match(html, /updateModelImageCapability/);
  assert.match(html, /支持视觉/);
  assert.match(html, /不支持视觉/);
  assert.match(html, /toggleCtxVisionMenu/);
  assert.match(html, /vision-dropdown/);
  assert.match(html, /toggleCtxWindowMenu/);
  assert.match(html, /toggleCtxMaxTokensMenu/);
  assert.match(html, /updateModelMaxTokens/);
  assert.match(html, /ctx-window-dropdown/);
  assert.match(html, /model_capabilities/);
  assert.match(html, /delete endpoint\.model_capabilities\[model\]/);
});

test("global and card save actions preserve the active client context", async () => {
  const html = await readSources();
  assert.match(html, /id="save-btn"/);
  assert.match(html, /onclick="saveCurrentConfig\(\)"/);
  assert.match(html, /let activeClient = 'code'/);
  assert.match(html, /activeClient = tabId/);
  assert.match(html, /window\.saveCurrentConfig\s*=\s*async function/);
  assert.match(html, /saveConfig\(\{\s*button:\s*btn,\s*client:\s*activeClient,\s*scope:\s*'global'/);
  assert.match(html, /window\.removeEndpoint\s*=\s*async function/);
  assert.match(html, /saveConfig\(\{\s*client,\s*scope:\s*'delete'/);
  assert.match(html, /window\.setAsDefault\s*=\s*async function/);
  assert.match(html, /saveConfig\(\{\s*client,\s*scope:\s*'default'/);
  assert.match(html, /options\.scope === 'default'/);
  assert.match(html, /options\.scope === 'global' && options\.client === 'desktop'/);
  assert.match(html, /options\.scope === 'global' && options\.client === 'codex'/);
});

test("Claude Code config exposes four default-endpoint model slot selectors", async () => {
  const html = await readSources();
  assert.match(html, /Claude Code 快捷模型/);
  assert.match(html, /\.model-slots-panel\s*\{/);
  assert.match(html, /\.model-slots-grid\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/s);
  assert.match(html, /@media\s*\(max-width:\s*1100px\)[^{]*\{[\s\S]*?\.model-slots-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(html, /model_slots/);
  assert.match(html, /opus/);
  assert.match(html, /sonnet/);
  assert.match(html, /haiku/);
  assert.match(html, /fable/);
  assert.match(html, /claudeCodeSync/);
  assert.match(html, /X-Gateway-Config-Client/);
});

test("Claude Code default chat endpoint excludes every capability purpose", async () => {
  const html = await readSources();
  const source = html.match(
    /function getClaudeCodeDefaultEndpoint\(\) \{[\s\S]*?\n\}/,
  )?.[0] || "";

  assert.match(html, /function isCapabilityEndpointPurpose\(purpose\)/);
  const updatedSource = html.match(
    /function getClaudeCodeDefaultEndpoint\([^)]*\) \{[\s\S]*?\n\}/,
  )?.[0] || "";
  assert.match(updatedSource, /\.filter\(endpoint => !isCapabilityEndpointPurpose\(endpoint\.purpose\)\)/);
});

test("Codex catalog sync is off unless the page switch is enabled", async () => {
  const html = await readSources();
  const codexSection = html.match(/<section id="section-codex"[\s\S]*?<\/section>/)?.[0] || "";
  assert.match(codexSection, /id="codex-catalog-sync-toggle"/);
  assert.match(codexSection, /已关闭（默认）/);
  assert.match(codexSection, /不会改写 ~\/\.codex\/config\.toml/);
  assert.match(html, /sync_catalog === true/);
  assert.match(html, /toggleCodexCatalogSync/);
});

test("Claude Code and Desktop guides describe automatic sync and restart only", async () => {
  const html = await readSources();
  const codeSection = html.match(/<section id="section-code"[\s\S]*?<\/section>/)?.[0] || "";
  const desktopSection = html.match(/<section id="section-desktop"[\s\S]*?<\/section>/)?.[0] || "";

  assert.match(codeSection, /自动同步到/);
  assert.match(codeSection, /完全退出并重新启动 Claude Code/);
  assert.doesNotMatch(codeSection, /ANTHROPIC_BASE_URL|ANTHROPIC_API_KEY|修改全局配置/);

  assert.match(desktopSection, /自动同步到/);
  assert.match(desktopSection, /完全退出并重新启动 Claude Desktop/);
  assert.doesNotMatch(desktopSection, /export ANTHROPIC_BASE_URL|open -a "Claude"|环境变量覆盖/);
});

test("endpoint cards expose a compact model visibility switch outside the detail form", async () => {
  const html = await readSources();
  assert.match(html, /\.detail-actions\s*\{[^}]*display:\s*flex[^}]*flex-wrap:\s*nowrap/s);
  assert.match(html, /class="detail-actions"/);
  assert.match(html, /class="node-card-switch"/);
  assert.match(html, /class="node-card-switch-track"/);
  assert.match(html, /toggleEndpointExposure\(event,\s*'\$\{client\}',\s*\$\{index\},\s*this\)/);
  assert.match(html, /window\.toggleEndpointExposure\s*=\s*async function/);
  assert.doesNotMatch(html, /class="form-group full model-exposure-setting"/);
  assert.doesNotMatch(html, /accent-color:\s*var\(--primary\)/);
});

test("Codex capability updates preserve unrelated fields and do not copy secrets", async () => {
  const sentinel = "sk-task7-ui-must-not-copy";
  const config = {
    future_root: { enabled: true },
    clients: {
      code: { endpoints: [{ name: "other-client", future: "keep" }] },
      codex: {
        future_client: "keep",
        endpoints: [
          {
            name: "target",
            api_key: sentinel,
            future_endpoint: { keep: true },
            capabilities: {
              input_modalities: ["text"],
              reasoning: false,
              tools: true,
              future_capability: "keep",
            },
          },
          { name: "other-endpoint", future: "keep" },
        ],
      },
    },
  };
  const otherClient = structuredClone(config.clients.code);
  const otherEndpoint = structuredClone(config.clients.codex.endpoints[1]);
  const html = await readSources();
  const updateSource = html.match(
    /window\.updateCodexCapability = function\(client, index, capability, enabled\) \{[\s\S]*?\n\}/,
  )?.[0];
  assert.equal(typeof updateSource, "string");
  const context = {
    config,
    window: {},
  };
  vm.runInNewContext(`${updateSource};
    window.updateCodexCapability("codex", 0, "image", true);
    window.updateCodexCapability("codex", 0, "reasoning", true);`, context);

  assert.equal(
    Array.from(
      config.clients.codex.endpoints[0].capabilities.input_modalities,
    ).join(","),
    "text,image",
  );
  assert.equal(config.clients.codex.endpoints[0].capabilities.reasoning, true);
  assert.equal(config.clients.codex.endpoints[0].future_endpoint.keep, true);
  assert.equal(config.clients.codex.endpoints[0].capabilities.future_capability, "keep");
  assert.deepEqual(config.clients.code, otherClient);
  assert.deepEqual(config.clients.codex.endpoints[1], otherEndpoint);
  assert.equal(config.clients.codex.endpoints[0].api_key, sentinel);
  assert.equal(JSON.stringify(config).split(sentinel).length - 1, 1);
});
const readHtml = () => readSources();



test("DeepTutor client has a nav tab and a node section mirroring Codex", async () => {
  const html = await readHtml();
  assert.match(html, /href="#deeptutor"[\s\S]*?DeepTutor 代理/);
  assert.match(html, /id="section-deeptutor"/);
  assert.match(html, /id="deeptutor-endpoints"/);
  assert.match(html, /data-client="deeptutor"/);
  assert.match(html, /toggleAddNodeMenu\('deeptutor'/);
});

test("DeepTutor section keeps a connection guide without generic client copy controls", async () => {
  const html = await readHtml();
  assert.match(html, /大语言模型 base_url[\s\S]*?\/deeptutor\//);
  assert.match(html, /向量模型 base_url[\s\S]*?\/deeptutor\/emb\/embeddings/);
  assert.doesNotMatch(html, /id="global-copy-panel"/);
  assert.doesNotMatch(html, /id="global-copy-btn"/);
  assert.doesNotMatch(html, /copyClientEndpointsGeneric/);
  assert.doesNotMatch(html, /copyClientFromCodex/);
  assert.doesNotMatch(html, /全局操作/);
});

test("DeepTutor is included in the render loop and default config", async () => {
  const html = await readHtml();
  assert.match(html, /\['code', 'desktop', 'codex', 'deeptutor'\]\.forEach/);
  assert.match(html, /deeptutor: \{ endpoints: \[\] \}/);
  // Deeptutor is preserved when merging fetched clients (now via mergeFetchedClients).
  assert.match(html, /deeptutor: fetched\.deeptutor \|\| \{ endpoints: \[\] \}/);
});

test("DeepTutor endpoints show the capability editor like Codex", async () => {
  const html = await readHtml();
  assert.match(html, /\(client === 'codex' \|\| client === 'deeptutor'\) && !isCapabilityNode/);
});

test("Preset CLI module has a nav group, a discovery section, and an install-history sub-tab", async () => {
  const html = await readHtml();
  assert.match(html, /id="nav-cli-group"/);
  assert.match(html, /href="#cli"[\s\S]*?本机 CLI/);
  assert.match(html, /href="#cli-install-history"/);
  assert.match(html, /id="section-cli"/);
  assert.match(html, /id="section-cli-install-history"/);
  assert.match(html, /refreshCliLibrary/);
  assert.match(html, /setCliView/);
  assert.match(html, /toggleCliFavorite/);
  assert.match(html, /\/v1\/cli\/favorite/);
  assert.match(html, /设为常用/);
  assert.match(html, /showFavoriteBtn/);
  assert.match(html, /取消常用/);
  assert.match(html, /cli-view-toggle/);
  assert.match(html, /viewParam/);
  assert.match(html, /推荐/);
  assert.match(html, /\/v1\/cli\/discover/);
  assert.match(html, /\/v1\/cli\/install-history/);
  assert.match(html, /\/v1\/cli\/install/);
  assert.match(html, /startCliInstallFromForm/);
});

test("CLI scan sources sub-tab and management endpoints exist", async () => {
  const html = await readHtml();
  assert.match(html, /href="#cli-sources"[\s\S]*?扫描来源/);
  assert.match(html, /id="section-cli-sources"/);
  assert.match(html, /refreshCliSources/);
  assert.match(html, /saveCliSources/);
  assert.match(html, /\/v1\/cli\/sources/);
  assert.match(html, /\/v1\/cli\/sources\/reset/);
  assert.match(html, /addCliSourceRow/);
});

test("tools tab nav item and section exist alongside skills", async () => {
  const html = await readSources();
  assert.match(html, /href="#tools"[\s\S]*onclick="switchTab\('tools'\)"/);
  assert.match(html, /<section id="section-tools" class="tab-section"/);
  assert.match(html, /迷你工具/);
});

test("tools cards list renders text embedding card", async () => {
  const html = await readSources();
  assert.match(html, /window\.renderToolsCards\s*=\s*function/);
  assert.match(html, /文本向量化/);
  assert.match(html, /'embedding':/);
  assert.match(html, /renderToolGroups/);
  assert.match(html, /tools-card/);
});

test("image generation mini-tool sends media request and renders local history", async () => {
  const html = await readSources();
  const firstDocument = html;
  assert.match(firstDocument, /'image-gen':/);
  assert.match(firstDocument, /toolCardHTML/);
  assert.match(firstDocument, /toolId === 'image-gen'/);
  assert.match(firstDocument, /window\.imageGenState\s*=\s*\{/);
  assert.match(firstDocument, /function getMediaEndpoints\(client, purpose\)/);
  assert.match(firstDocument, /window\.renderImageGenDetail\s*=\s*function/);
  assert.match(firstDocument, /window\.runImageGeneration\s*=\s*async function/);
  assert.match(firstDocument, /\/v1\/media\/image/);
  assert.match(firstDocument, /\/v1\/media\/history\?media_type=image/);
  assert.match(firstDocument, /DELETE.*\/v1\/media\/history\//s);
  assert.match(firstDocument, /image_paths/);
  assert.match(firstDocument, /file_path/);
  assert.match(firstDocument, /history_id/);
  assert.match(firstDocument, /historyLoaded/);
  assert.match(firstDocument, /主体\/风格\/构图\/光影\/约束/);
});

test("web search mini-tool sends search request and renders local history", async () => {
  const html = await readSources();
  const firstDocument = html;
  assert.match(firstDocument, /'web-search':/);
  assert.match(firstDocument, /toolId === 'web-search'/);
  assert.match(firstDocument, /window\.webSearchState\s*=\s*\{/);
  assert.match(firstDocument, /window\.renderWebSearchDetail\s*=\s*function/);
  assert.match(firstDocument, /window\.runWebSearch\s*=\s*async function/);
  assert.match(firstDocument, /\/v1\/web-search/);
  assert.match(firstDocument, /\/v1\/media\/history\?media_type=web_search/);
  assert.match(firstDocument, /registerMediaHistoryTool\('web_search'/);
  assert.match(firstDocument, /file_path/);
  assert.match(firstDocument, /history_id/);
  assert.match(firstDocument, /historyLoaded/);
});

test("image generation mini-tool keeps executable DOM action arguments safe", async () => {
  const html = await readSources();
  const firstDocument = html;
  assert.match(firstDocument, /JSON\.stringify\(entry\.id\)/);
  assert.match(firstDocument, /JSON\.stringify\(path\)/);
});

test("media previews use history-owned same-origin files and history actions use a registry", async () => {
  const html = await readSources();
  const firstDocument = html;
  assert.match(firstDocument, /\/v1\/media\/files\//);
  assert.doesNotMatch(firstDocument, /file:\/\//);
  assert.match(firstDocument, /MEDIA_HISTORY_TOOL_REGISTRY/);
  assert.match(firstDocument, /registry\.state\.client/);
  assert.match(firstDocument, /registry\.render\(\)/);
  assert.doesNotMatch(firstDocument, /deleteMediaHistoryEntry[\s\S]{0,800}imageGenState\.client/);
});

test("tools cards list renders classification metrics lab card", async () => {
  const html = await readSources();
  assert.match(html, /分类评估实验室/);
  assert.match(html, /toolId === 'classification-metrics'/);
  assert.match(html, /window\.renderClassificationMetricsDetail\s*=\s*function/);
  assert.match(html, /TP 真正例/);
  assert.match(html, /精准率 Precision/);
  assert.match(html, /召回率 Recall/);
  assert.match(html, /Accuracy vs Precision/);
  assert.match(html, /类别不平衡陷阱/);
  assert.match(html, /业务引导填写/);
  assert.match(html, /setMetricsInputMode\('guided'\)/);
  assert.match(html, /onMetricsGuidedInput/);
  assert.match(html, /系统已翻译成专家口径/);
  assert.match(html, /一共有多少样本/);
  assert.match(html, /其中有多少被判成目标/);
  assert.match(html, /updateMetricsLiveView/);
  assert.match(html, /metrics-input-body/);
  assert.match(html, /metrics-result-body/);
  assert.match(html, /metrics-count-tp/);
  assert.ok(html.includes(`metrics-metric-card' + toneClass + '">`));
});

test("text embedding tool detail renders form, mode switch, and similarity formula", async () => {
  const html = await readSources();
  assert.match(html, /window\.renderToolsDetail\s*=\s*function/);
  assert.match(html, /embed-client-select/);
  assert.match(html, /embed-node-select/);
  assert.match(html, /embed-model-select/);
  assert.match(html, /embed-dims-pill/);
  assert.match(html, /onEmbedCustomDimsToggle/);
  assert.match(html, /embed-mode-single/);
  assert.match(html, /embed-mode-similarity/);
  assert.match(html, /余弦相似度 = \(A·B\) \/ \(‖A‖ × ‖B‖\)/);
  assert.match(html, /范围 -1 到 1/);
});

test("cosine similarity and embedding request helpers exist", async () => {
  const html = await readSources();
  assert.match(html, /function cosineSimilarity\(a, b\)/);
  assert.match(html, /window\.runEmbedding\s*=\s*async function/);
  assert.match(html, /params\.set\('endpoint_id'/);
  assert.match(html, /X-Gateway-Client/);
});

test("agent-node create/remove UI is present and wired", async () => {
  const html = await readHtml();
  // Sidebar trigger + custom nav container.
  assert.match(html, /class="nav-create-client"/);
  assert.match(html, /id="nav-custom-clients"/);
  assert.match(html, /openClientCreateModal/);
  // Create modal with both modes.
  assert.match(html, /id="client-create-modal"/);
  assert.match(html, /id="client-create-display-name"/);
  assert.match(html, /id="client-create-slug"/);
  assert.match(html, /client-create-mode-empty/);
  assert.match(html, /client-create-mode-copy/);
  assert.match(html, /client-create-copy-config/);
  assert.match(html, /submitCreateClient/);
  // Custom agent-node section + per-block rendering.
  assert.match(html, /id="section-custom-clients"/);
  assert.match(html, /id="custom-clients-container"/);
  assert.match(html, /renderCustomClientNav/);
  assert.match(html, /renderCustomClientSections/);
  assert.match(html, /renameCustomClient/);
  assert.match(html, /removeCustomClient/);
  // Built-in clients are protected from removal.
  assert.match(html, /const BUILTIN_CLIENTS = \['code', 'desktop', 'codex', 'deeptutor'\]/);
  assert.match(html, /slugifyClientName/);
  assert.match(html, /\/v1\/config\/add-client/);
  assert.match(html, /\/v1\/config\/rename-client/);
  assert.match(html, /\/v1\/config\/remove-client/);
});

test("create modal copy-mode toggles the source picker visibility", async () => {
  const html = await readHtml();
  assert.match(html, /setClientCreateMode\('empty'\)/);
  assert.match(html, /onClientCreateModeChange/);
  assert.match(html, /copyConfig\.classList\.toggle\('is-visible', mode === 'copy'\)/);
});

test("create modal exposes a protocol picker synced to the copy source", async () => {
  const html = await readHtml();
  assert.match(html, /id="client-create-protocol"/);
  assert.match(html, /syncClientCreateProtocol/);
  assert.match(html, /clientProtocolFor/);
  // Both protocols are selectable (match without the trailing closing tag to
  // avoid regex-delimiter issues).
  assert.match(html, /<option value="anthropic">Anthropic Messages 协议/);
  assert.match(html, /<option value="openai">OpenAI 兼容协议/);
  // submitCreateClient forwards the chosen protocol.
  assert.match(html, /protocol = document\.getElementById\('client-create-protocol'\)\?\.value/);
});

test("custom agent-node blocks show the protocol and allow changing it inline", async () => {
  const html = await readHtml();
  assert.match(html, /protocolLabel/);
  assert.match(html, /setCustomClientProtocol/);
  assert.match(html, /custom-client-protocol-select/);
});


test("tools cards list renders antigravity subscribe card", async () => {
  const html = await readSources();
  assert.match(html, /接入 Antigravity 订阅/);
  assert.match(html, /toolId === 'antigravity-subscribe'/);
  assert.match(html, /window\.renderAntigravitySubscribeDetail/);
  assert.match(html, /\/v1\/subscription-auth\/antigravity\/status/);
  assert.match(html, /从本机提取/);
  assert.match(html, /一键登录/);
});

test("subscription tools render grok and remaining usage", async () => {
  const html = await readSources();
  assert.match(html, /tools: \['antigravity-subscribe', 'codex-subscribe', 'grok-subscribe'\]/);
  assert.match(html, /'grok-subscribe': { name: '接入 Grok 订阅'/);
  assert.match(html, /toolId === 'grok-subscribe'\) renderGrokSubscribeDetail/);
  assert.match(html, /v1\/subscription-auth\/grok\/status/);
  assert.match(html, /loadSubscriptionUsage/);
  assert.match(html, /订阅剩余用量/);
  assert.match(html, /formatSubscriptionUsage/);
});

test("subscription usage refresh handlers are exposed to inline onclick", async () => {
  const html = await readSources();
  assert.match(html, /window\.loadSubscriptionUsage\s*=\s*async function/);
  assert.match(html, /window\.loadGrokAuthStatus\s*=\s*async function/);
});

test("subscription detail pages auto-load usage and show loading state", async () => {
  const html = await readSources();
  assert.match(html, /usageLoading: false/);
  assert.match(html, /autoLoadUsage/);
  assert.match(html, /获取订阅剩余用量中/);
  assert.match(html, /最近更新/);
});

test("subscription usage formats ISO and epoch reset times", async () => {
  const html = await readSources();
  assert.match(html, /function formatUsageTime/);
  assert.match(html, /formatUsageTime\(usage\.reset_at\)/);
});

test("antigravity percentage usage does not fall into null credits branch", async () => {
  const html = await readSources();
  assert.match(html, /usage\.remaining_credits !== null && usage\.remaining_credits !== undefined/);
  assert.match(html, /usage\.reset_hint/);
});

test("antigravity usage renders every localized limit separately", async () => {
  const html = await readSources();
  assert.match(html, /function formatAntigravityUsageLimits/);
  assert.match(html, /周额度/);
  assert.match(html, /5 小时额度/);
});

test("endpoint type list includes antigravity google subscription label", async () => {
  const html = await readSources();
  assert.match(html, /value: "antigravity"/);
  assert.match(html, /Antigravity（Google 订阅）/);
  assert.match(html, /\['anthropic',\s*'openai-responses',\s*'openai-chat',\s*'workbuddy',\s*'ofm',\s*'grok',\s*'antigravity'\]/);
  assert.match(html, /Google v1internal gRPC/);
});

test("config panel includes video generation mini-tool card and detail", async () => {
  const html = await readSources();
  assert.match(html, /videoGenState/);
  assert.match(html, /renderVideoGenDetail/);
  assert.match(html, /toolId === 'video-gen'/);
  assert.match(html, /runVideoGeneration/);
  assert.match(html, /pollVideoTask/);
  assert.match(html, /\/v1\/media\/video/);
  assert.match(html, /\/v1\/media\/tasks\//);
  assert.match(html, /registerMediaHistoryTool\('video'/);
  assert.match(html, /media-gen-progress-bar/);
  assert.match(html, /applyVideoPromptSuggestion/);
  assert.match(html, /镜头1/);
});

test("config panel includes TTS mini-tool card and detail", async () => {
  const html = await readSources();
  assert.match(html, /ttsGenState/);
  assert.match(html, /renderTtsGenDetail/);
  assert.match(html, /toolId === 'tts-gen'/);
  assert.match(html, /runTtsGeneration/);
  assert.match(html, /\/v1\/media\/tts/);
  assert.match(html, /registerMediaHistoryTool\('tts'/);
  assert.match(html, /zh_female_qingxin/);
  assert.match(html, /speedRatio/);
});

test("media mini-tools use shared custom select popovers instead of native selects", async () => {
  const [html, selectModule] = await Promise.all([
    readSources(),
    readFile(
      path.join(ROOT, "desktop", "src", "components", "ui-select.ts"),
      "utf8",
    ),
  ]);
  assert.match(selectModule, /export function renderUiSelectHtml/);
  assert.match(selectModule, /\(window as any\)\.toggleUiSelect/);
  assert.match(selectModule, /\(window as any\)\.chooseUiSelectOption/);
  assert.match(html, /\.ui-select-dropdown/);
  assert.match(html, /id: 'image-gen-endpoint'/);
  assert.match(html, /id: 'video-gen-endpoint'/);
  assert.match(html, /id: 'tts-gen-voice'/);
  assert.doesNotMatch(html, /onImageGenClientChange\(this\.value\)/);
  assert.doesNotMatch(html, /onVideoGenClientChange\(this\.value\)/);
  assert.doesNotMatch(html, /onTtsGenClientChange\(this\.value\)/);
});

test("media mini-tools show full built-in client display names", async () => {
  const html = await readSources();
  const firstDocument = html;
  assert.match(firstDocument, /function clientDisplayName\(client\)/);
  assert.match(firstDocument, /code:\s*'Claude Code'/);
  assert.match(firstDocument, /desktop:\s*'Claude Desktop'/);
  assert.match(firstDocument, /label:\s*clientDisplayName\(client\)/);
});


test("chat model discovery suggestions and Claude catalog mini-tool are wired", async () => {
  const html = await readSources();
  const firstDocument = html;
  assert.match(firstDocument, /fetchEndpointModels/);
  assert.match(firstDocument, /Auto-discover when user focuses upstream model or mapping target fields/);
  assert.match(firstDocument, /refreshEndpointModels/);
  assert.match(firstDocument, /\/v1\/config\/endpoints\//);
  assert.match(firstDocument, /model-discovery-list/);
  assert.match(firstDocument, /map-target-list/);
  assert.match(firstDocument, /mergeClaudeOfficialModelsLocal/);
  assert.match(firstDocument, /availableClaudeDesktopMappingSources/);
  assert.match(firstDocument, /getUsedClaudeDesktopMappingSources/);
  assert.doesNotMatch(firstDocument, /'claude-sonnet'(?!,)/);
  assert.match(firstDocument, /'claude-opus-4-6'/);
  assert.match(firstDocument, /toolId === 'claude-model-catalog'/);
  assert.match(firstDocument, /renderClaudeModelCatalogDetail/);
  assert.doesNotMatch(firstDocument, /endpoint\.models\s*=\s*json\.models/);
});

test("command apps tab is integrated into system extensions", async () => {
  const html = await readSources();
  assert.match(html, /命令行程序 \(Command Apps\)/);
  assert.match(html, /section-command-apps/);
  assert.match(html, /command-apps-root/);
  assert.match(html, /command-apps/);
  assert.match(html, /重新扫描/);
  assert.match(html, /手动路径/);
});

test("command apps module renders complete action states", async () => {
  const source = await readFile(path.join(ROOT, "desktop", "src", "modules", "command-apps.ts"), "utf8");
  assert.match(source, /Antigravity/);
  assert.match(source, /启动/);
  assert.match(source, /停止/);
  assert.match(source, /正在检测/);
  assert.match(source, /当前系统暂不支持/);
  assert.match(source, /escapeHtml/);
  assert.match(source, /配置 LLM/);
  assert.match(source, /hindsight-embed/);
  assert.match(source, /Base URL/);
  assert.match(source, /网络与端口/);
  assert.match(source, /服务监听地址/);
  assert.match(source, /API 端口/);
  assert.match(source, /LLM 高级选项/);
  assert.match(source, /向量模型（Embedding）/);
  assert.match(source, /重排模型（Reranker）/);
  assert.match(source, /Reranker 用于对召回的记忆做二次精排/);
  assert.match(source, /使用网关模型/);
  assert.match(source, /自定义上游/);
  assert.match(source, /本地默认/);
  assert.match(source, /配置方式/);
  assert.match(source, /代理节点/);
  assert.match(source, /选择具体节点后，模型来自该节点映射模型和模型列表/);
});

test("Hindsight summary opens the auto-managed Control Plane page", async () => {
  const source = await readFile(path.join(ROOT, "desktop", "src", "modules", "command-apps.ts"), "utf8");
  assert.match(source, /__commandAppsOpenMemoryPage/);
  assert.match(source, /\/v1\/command-apps\/hindsight\/control-plane/);
  assert.match(source, /bankId/);
  assert.match(source, /window\.open\(data\.url/);
  assert.match(source, /打开记忆页面/);
});

test("Hindsight summary exposes uv installation and update controls", async () => {
  const source = await readFile(path.join(ROOT, "desktop", "src", "modules", "command-apps.ts"), "utf8");
  assert.match(source, /\/v1\/command-apps\/hindsight\/tool/);
  assert.match(source, /\/v1\/command-apps\/hindsight\/install/);
  assert.match(source, /\/v1\/command-apps\/hindsight\/update/);
  assert.match(source, /安装 Hindsight/);
  assert.match(source, /更新 Hindsight/);
  assert.match(source, /uv tool install hindsight-embed/);
  assert.match(source, /uv tool upgrade hindsight-embed/);
  assert.match(source, /api<HindsightToolStatus>\("\/v1\/command-apps\/hindsight\/tool"\)\.catch/);
  assert.match(source, /工具状态检测失败/);
  assert.match(source, /检测到非 uv 安装/);
  assert.match(source, /managedByUv/);
});

test("command apps llm save reports restart apply state", async () => {
  const source = await readFile(path.join(ROOT, "desktop", "src", "modules", "command-apps.ts"), "utf8");
  assert.match(source, /configApply\?\.restarted/);
  assert.match(source, /LLM 配置已保存并重启生效/);
  assert.match(source, /LLM 配置已保存，将在下次启动时生效/);
  assert.match(source, /error\?\.details\?\.configSaved/);
});

test("LangBot install and update actions use managed busy states", async () => {
  const source = await readFile(path.join(ROOT, "desktop", "src", "modules", "command-apps.ts"), "utf8");
  assert.match(source, /action: "launch" \| "restart" \| "stop" \| "rescan" \| "save" \| "save-llm" \| "install" \| "update"/);
  assert.match(source, /await runAction\(appId, action, async \(\) =>/);
  assert.match(source, /showToast\(action === "install" \? "LangBot 安装中" : "LangBot 更新中", "info"\)/);
});

test("command apps card supports Web API button and health status badge", async () => {
  const source = await readFile(path.join(ROOT, "desktop", "src", "modules", "command-apps.ts"), "utf8");
  assert.match(source, /status\.endpoints\?\.appUrl/);
  assert.match(source, /打开 Web API/);
  assert.match(source, /__commandAppsOpenAppUrl/);
  assert.match(source, /__commandAppsOpenVoiceStudio/);
  assert.match(source, /status\.healthy \? "服务就绪" : "启动中"/);
});

test("video kb ingest form includes collection field", async () => {
  const src = await readFile(path.join(ROOT, "desktop", "src", "modules", "video-kb.ts"), "utf8");
  assert.match(src, /vk-collection/);
  assert.match(src, /collection:/);
  assert.match(src, /iching-up/);
  assert.match(src, /VIDEO_KB_COLLECTIONS/);
  assert.match(src, /<select id="\$\{selectId\}"/);
  assert.match(src, /易经讲解/);
  assert.match(src, /通用资料/);
  assert.doesNotMatch(src, /placeholder="iching-up"/);
});

test("server exposes clip-anchor routes", async () => {
  const src = await readFile(path.join(ROOT, "server.js"), "utf8");
  assert.match(src, /\/v1\/clip-anchors/);
  assert.match(src, /for_display/);
});

test("panel mounts shared clip player", async () => {
  const html = await readFile(path.join(ROOT, "desktop", "index.html"), "utf8");
  const ts = await readFile(path.join(ROOT, "desktop", "src", "modules", "clip-player.ts"), "utf8");
  const css = await readFile(path.join(ROOT, "desktop", "src", "styles", "panel.css"), "utf8");
  assert.match(html, /id="clip-player-root"/);
  assert.match(ts, /clipPlayerOpen/);
  assert.match(css, /clip-player-bar/);
});

test("iching detail loads clip anchors for judgment and lines", async () => {
  const src = await readFile(path.join(ROOT, "desktop", "src", "modules", "iching.ts"), "utf8");
  const css = await readFile(path.join(ROOT, "desktop", "src", "styles", "panel.css"), "utf8");
  assert.match(src, /iching-up/);
  assert.match(src, /clip-anchors/);
  assert.match(src, /object_type/);
  assert.match(src, /hexagram/);
  assert.match(src, /clipPlayerOpen/);
  assert.match(src, /iching-explain-card/);
  assert.match(src, /暂无已确认的讲解切片/);
  assert.match(src, /暂无这一爻的讲解切片/);
  assert.match(css, /iching-explain-empty/);
});

test("clip player and iching explanation cards escape untrusted text", async () => {
  const player = await readFile(path.join(ROOT, "desktop", "src", "modules", "clip-player.ts"), "utf8");
  const iching = await readFile(path.join(ROOT, "desktop", "src", "modules", "iching.ts"), "utf8");
  assert.match(player, /function escapeHtml/);
  assert.match(player, /escapeHtml\(clip\.title/);
  assert.match(player, /escapeHtml\(clip\.quote/);
  assert.match(iching, /function escapeHtml/);
  assert.match(iching, /escapeHtml\(anchor\.quote/);
});

test("clientDisplayName resolves custom display_name, fallback to slug, and built-in names", async () => {
  const src = await readFile(path.join(ROOT, "desktop", "src", "app.ts"), "utf8");

  const displayNamesMatch = src.match(/const CLIENT_DISPLAY_NAMES = \{[\s\S]*?\};/)?.[0];
  const resolverMatch = src.match(/function clientDisplayName\(client\)\s*\{[\s\S]*?\n\}/)?.[0];

  assert.ok(displayNamesMatch, "CLIENT_DISPLAY_NAMES definition found");
  assert.ok(resolverMatch, "clientDisplayName function found");

  const config = {
    clients: {
      code: { endpoints: [] },
      desktop: { endpoints: [] },
      codex: { endpoints: [] },
      deeptutor: { endpoints: [] },
      "custom-agent": { display_name: "我的智能体", endpoints: [] },
      "fallback-agent": { endpoints: [] },
      "empty-name-agent": { display_name: "   ", endpoints: [] },
    },
  };

  const context = {
    config,
    CLIENT_DISPLAY_NAMES: undefined,
    clientDisplayName: undefined,
  };

  vm.runInNewContext(`${displayNamesMatch}\n${resolverMatch}\n`, context);

  // 1. Custom with display_name
  assert.equal(context.clientDisplayName("custom-agent"), "我的智能体");

  // 2. Custom fallback to slug (key) when display_name is missing or whitespace
  assert.equal(context.clientDisplayName("fallback-agent"), "fallback-agent");
  assert.equal(context.clientDisplayName("empty-name-agent"), "empty-name-agent");
  assert.equal(context.clientDisplayName("non-existent"), "non-existent");

  // 3. Built-in clients
  assert.equal(context.clientDisplayName("code"), "Claude Code");
  assert.equal(context.clientDisplayName("desktop"), "Claude Desktop");
  assert.equal(context.clientDisplayName("codex"), "Codex");
  assert.equal(context.clientDisplayName("deeptutor"), "DeepTutor");

  // Edge cases
  assert.equal(context.clientDisplayName(""), "");
  assert.equal(context.clientDisplayName(null), "");
  assert.equal(context.clientDisplayName(undefined), "");
});

test("custom agent nav and sections use clientDisplayName for titles and slug for routing", async () => {
  const html = await readSources();

  // renderCustomClientNav checks
  assert.match(
    html,
    /<span class="nav-item-name">\$\{escapeHtml\(clientDisplayName\(name\)\)\}<\/span>/,
  );
  assert.match(
    html,
    /<a href="#\$\{escapeHtml\(name\)\}" class="nav-item nav-item-custom" onclick="switchTab\('\$\{escapeHtml\(name\)\}'\)">/,
  );

  // renderCustomClientSections checks
  assert.match(
    html,
    /<h2>\$\{escapeHtml\(clientDisplayName\(client\)\)\}<\/h2>/,
  );
  assert.doesNotMatch(html, /rawName\.endsWith\('代理'\)/);
  assert.match(
    html,
    /接入协议：\$\{escapeHtml\(protocolLabel\(protocol\)\)\} · 路由标识 <code>\/\$\{escapeHtml\(client\)\}\/<\/code>/,
  );
  assert.match(
    html,
    /<p>\$\{escapeHtml\(clientDisplayName\(client\)\)\} 走 \$\{escapeHtml\(protocolLabel\(protocol\)\)\} 协议。把下面的地址填入客户端作为 API 入口：<\/p>/,
  );
  assert.match(
    html,
    /<p>\$\{escapeHtml\(clientDisplayName\(client\)\)\} 尚未配置任何节点。<\/p>/,
  );
  assert.match(
    html,
    /<span class="url-snippet-label">大语言模型 base_url<\/span>[\s\S]*?<pre class="snippet-url"[^>]*>http:\/\/<span class="cfg-host">127\.0\.0\.1<\/span>:<span class="cfg-port">8787<\/span>\/\$\{escapeHtml\(client\)\}\//,
  );
});

test("create client modal contains distinct display-name and slug fields with helper hints", async () => {
  const html = await readFile(path.join(ROOT, "desktop", "index.html"), "utf8");
  assert.match(html, /id="client-create-modal"[\s\S]*?<h3 class="skill-modal-title">新建代理节点<\/h3>\s*<div class="skill-modal-body"/);
  assert.match(html, /id="client-create-display-name"/);
  assert.match(html, /id="client-create-slug"/);
  assert.match(html, /for="client-create-display-name">显示名称<\/label>/);
  assert.match(html, /for="client-create-slug">路由标识 \(Slug\)<\/label>/);
  assert.match(html, /placeholder="例如：我的工作助手 或 Work Buddy"/);
  assert.match(html, /placeholder="例如：work-buddy"/);
  assert.match(html, /maxlength="60"/);
  assert.match(html, /maxlength="40"/);
  assert.match(html, /显示名称用于界面展示|用于界面展示/);
  assert.match(html, /http:\/\/127\.0\.0\.1:8787\/\{slug\}\/|http:\/\/127\.0\.0\.1:8787\//);
});

test("display name input updates slug unless slug was manually edited", async () => {
  const ts = await readFile(path.join(ROOT, "desktop", "src", "app.ts"), "utf8");
  assert.match(ts, /let clientCreateSlugManualEdited = false/);
  assert.match(ts, /function onClientCreateDisplayNameInput/);
  assert.match(ts, /function onClientCreateSlugInput/);
  assert.match(ts, /onClientCreateDisplayNameInput/);
  assert.match(ts, /onClientCreateSlugInput/);

  // Test linkage logic in vm
  const context = {
    clientCreateSlugManualEdited: false,
    slugInputVal: "",
    slugifyClientName: (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, ""),
    document: {
      getElementById: (id) => {
        if (id === "client-create-slug") {
          return {
            get value() { return context.slugInputVal; },
            set value(v) { context.slugInputVal = v; },
          };
        }
        return null;
      },
    },
  };

  const code = `
    function onClientCreateDisplayNameInput(val) {
        if (!clientCreateSlugManualEdited) {
            const slugInput = document.getElementById('client-create-slug');
            if (slugInput) {
                slugInput.value = slugifyClientName(val);
            }
        }
    }
    function onClientCreateSlugInput(val) {
        clientCreateSlugManualEdited = true;
    }
  `;
  vm.runInNewContext(code, context);

  // When not manually edited, display name input updates slug
  context.onClientCreateDisplayNameInput("My Bot 123");
  assert.equal(context.slugInputVal, "my-bot-123");

  // User manually edits slug
  context.onClientCreateSlugInput("custom-slug");
  context.slugInputVal = "custom-slug";
  assert.equal(context.clientCreateSlugManualEdited, true);

  // Subsequent display name input does NOT overwrite manual slug
  context.onClientCreateDisplayNameInput("Another Bot");
  assert.equal(context.slugInputVal, "custom-slug");
});

test("submitCreateClient sends client, displayName, protocol, and copy options", async () => {
  const ts = await readFile(path.join(ROOT, "desktop", "src", "app.ts"), "utf8");
  assert.match(ts, /submitCreateClient/);
  assert.match(ts, /client-create-display-name/);
  assert.match(ts, /client-create-slug/);
  assert.match(ts, /displayName:\s*displayName\s*\|\|\s*client/);
  assert.match(ts, /\/v1\/config\/add-client/);
});

test("custom client section header includes rename button and renameCustomClient action", async () => {
  const html = await readSources();
  assert.match(html, /renameCustomClient\('\$\{escapeHtml\(client\)\}'\)/);
  assert.match(html, /重命名/);
  assert.match(html, /window\.renameCustomClient\s*=\s*async function/);
  assert.match(html, /\/v1\/config\/rename-client/);
  assert.match(html, /displayName:\s*trimmed/);
  assert.match(html, /id="app-prompt-modal"/);
  assert.match(html, /id="app-prompt-input"/);
  assert.match(html, /showPromptModal/);
  assert.doesNotMatch(html, /const input = prompt\(/);
});

test("removeCustomClient confirmation prompt displays both display name and slug", async () => {
  const ts = await readFile(path.join(ROOT, "desktop", "src", "app.ts"), "utf8");
  assert.match(ts, /确定删除代理节点「\$\{clientDisplayName\(client\)\}\s*\(\$\{client\}\)」/);
});

test("Skill modal dynamically renders custom client work-buddy with display name WorkBuddy 代理", async () => {
  const [appTs, indexHtml] = await Promise.all([
    readFile(path.join(ROOT, "desktop", "src", "app.ts"), "utf8"),
    readFile(path.join(ROOT, "desktop", "index.html"), "utf8"),
  ]);

  // Check app.ts dynamically iterates over custom clients in skill detail mount list
  assert.match(appTs, /customClientNames/);
  assert.match(appTs, /linkSkillClient\('\$\{escapeHtml\(skill\.name\)\}','\$\{escapeHtml\(/);
  assert.match(appTs, /window\.toggleSkillClient\s*=\s*async function/);
  assert.match(appTs, /consolidate-custom-/);

  // Check consolidate panel support in index.html and app.ts
  assert.match(indexHtml, /id="consolidate-targets-container"|id="consolidate-panel"/);
  assert.match(appTs, /renderConsolidateTargets/);
});

test("renderClientList in MCP Hub dynamically renders custom client cards with status badge and path editor", async () => {
  const mcpTs = await readFile(path.join(ROOT, "desktop", "src", "modules", "mcp-management.ts"), "utf8");

  // Check renderClientList renders dynamically from state.data.clients
  assert.match(mcpTs, /function renderClientList\(\)/);
  assert.match(mcpTs, /clientDisplayName\(client\.client\)/);
  assert.match(mcpTs, /clientIcon\(client\.client\)/);
  assert.match(mcpTs, /\$\{client\.servers\.length\}\s*个已安装/);
  assert.match(mcpTs, /window\.__mcpSavePath\('\$\{escapeHtml\(client\.client\)\}'\)/);
  assert.match(mcpTs, /window\.__mcpImportServer\('\$\{escapeHtml\(client\.client\)\}'/);
  assert.match(mcpTs, /\/v1\/mcp-management\/client-path/);
  assert.match(mcpTs, /method:\s*"PUT"/);
});

test("Server distribution checklist in MCP Hub includes custom client checkbox with display name", async () => {
  const mcpTs = await readFile(path.join(ROOT, "desktop", "src", "modules", "mcp-management.ts"), "utf8");

  // Check dynamic distribution checkboxes in editor
  assert.match(mcpTs, /mcp-edit-\$\{escapeHtml\(cid\)\}/);
  assert.match(mcpTs, /window\.__mcpToggleDraft\('\$\{escapeHtml\(cid\)\}',\s*this\.checked\)/);
  assert.match(mcpTs, /clientDisplayName\(cid\)/);

  // Check distribution in collect() & server cards
  assert.match(mcpTs, /distribution\[k\]\s*=\s*Boolean\(v\)/);
  assert.match(mcpTs, /function clientIcon/);
  assert.match(mcpTs, /return "⚪"/);
});

test("custom client renders each proxy node on a separate page instead of stacking all nodes", async () => {
  const ts = await readFile(path.join(ROOT, "desktop", "src", "app.ts"), "utf8");

  // Verify submitCreateClient switches to the newly created client
  assert.match(ts, /switchTab\(client\);/);

  // Verify renderCustomClientSections selects targetClient rather than concatenating all clients
  assert.match(ts, /let targetClient = inDetail \? selectedEndpoint\.client : activeClient;/);
  assert.match(ts, /const client = targetClient;/);
  assert.doesNotMatch(ts, /container\.innerHTML = names\.map\(client =>/);

  // Verify removeCustomClient falls back to remaining client or code tab
  assert.match(ts, /const remaining = customClientNames\(\);/);
  assert.match(ts, /switchTab\(remaining\[0\]\);/);
});

test("URL snippet rows separate labels and pure URLs across Custom Clients, DeepTutor, and Codex", async () => {
  const [appTs, indexHtml, css] = await Promise.all([
    readFile(path.join(ROOT, "desktop", "src", "app.ts"), "utf8"),
    readFile(path.join(ROOT, "desktop", "index.html"), "utf8"),
    readFile(path.join(ROOT, "desktop", "src", "styles", "panel.css"), "utf8"),
  ]);

  // CSS styles
  assert.match(css, /\.url-snippet\s*\{/);
  assert.match(css, /\.url-snippet\s+\.url-snippet-label\s*\{/);
  assert.match(css, /user-select:\s*none/);
  assert.match(css, /\.url-snippet\s+\.snippet-url\s*\{/);
  assert.match(css, /user-select:\s*all/);

  // Custom clients in app.ts
  assert.match(appTs, /class="url-snippet code-snippet"/);
  assert.match(appTs, /<span class="url-snippet-label">大语言模型 base_url<\/span>/);
  assert.match(appTs, /<span class="url-snippet-label">向量模型 base_url<\/span>/);
  assert.match(appTs, /<pre class="snippet-url" \$\{preAttr\}>http:\/\/<span class="cfg-host">127\.0\.0\.1<\/span>:<span class="cfg-port">8787<\/span>\/\$\{escapeHtml\(client\)\}\/<\/pre>/);

  // DeepTutor in index.html
  assert.match(indexHtml, /id="section-deeptutor"[\s\S]*?<span class="url-snippet-label">大语言模型 base_url<\/span>[\s\S]*?<pre class="snippet-url"[^>]*>http:\/\/<span class="cfg-host">127\.0\.0\.1<\/span>:<span class="cfg-port">8787<\/span>\/deeptutor\/<\/pre>/);
  assert.match(indexHtml, /id="section-deeptutor"[\s\S]*?<span class="url-snippet-label">向量模型 base_url<\/span>[\s\S]*?<pre class="snippet-url"[^>]*>http:\/\/<span class="cfg-host">127\.0\.0\.1<\/span>:<span class="cfg-port">8787<\/span>\/deeptutor\/emb\/embeddings<\/pre>/);

  // Codex in index.html
  assert.match(indexHtml, /id="section-codex"[\s\S]*?<span class="url-snippet-label">Codex API base_url<\/span>[\s\S]*?<pre class="snippet-url"[^>]*>http:\/\/<span class="cfg-host">127\.0\.0\.1<\/span>:<span class="cfg-port">8787<\/span>\/codex\/v1<\/pre>/);

  // copyCodeSnippet extracts pure URL (.snippet-url) first
  assert.match(appTs, /window\.copyCodeSnippet = async function\(btn\)/);
  assert.match(appTs, /snippet\?\.querySelector\('\.snippet-url, pre\.url, code\.url'\)/);
});

test("custom client navigation dynamically renders distinctive icons per client name", async () => {
  const appTs = await readFile(path.join(ROOT, "desktop", "src", "app.ts"), "utf8");

  assert.match(appTs, /const CLIENT_ICON_SVGS/);
  assert.match(appTs, /brain:/);
  assert.match(appTs, /briefcase:/);
  assert.match(appTs, /function getCustomClientIcon/);
  assert.match(appTs, /renderCustomClientNav[\s\S]*?\$\{getCustomClientIcon\(name\)\}/);

  // Execute getCustomClientIcon in isolated context to verify naming rules
  const sandbox = {
    config: {
      clients: {
        hindsight: { display_name: "Hindsight" },
        "work-buddy": { display_name: "WorkBuddy" },
        "custom-emoji": { display_name: "Custom", icon: "🚀" },
      },
    },
    clientDisplayName: (c) => sandbox.config.clients[c]?.display_name || c,
    escapeHtml: (s) => s,
    window: {},
  };
  const scriptMatch = appTs.match(/const CLIENT_ICON_SVGS[\s\S]*?\nfunction getCustomClientIcon[\s\S]*?\n\}/);
  assert.ok(scriptMatch, "getCustomClientIcon implementation should be extractable");
  // Strip TypeScript type annotations for vm evaluation
  const jsCode = scriptMatch[0]
    .replace(/:\s*Record<string,\s*string>/g, "")
    .replace(/:\s*string/g, "");
  vm.createContext(sandbox);
  vm.runInContext(jsCode + "\nwindow.getCustomClientIcon = getCustomClientIcon;", sandbox);

  const hindsightIcon = sandbox.window.getCustomClientIcon("hindsight");
  const workbuddyIcon = sandbox.window.getCustomClientIcon("work-buddy");
  const emojiIcon = sandbox.window.getCustomClientIcon("custom-emoji");

  assert.match(hindsightIcon, /<svg/);
  assert.match(workbuddyIcon, /<svg/);
  assert.notEqual(hindsightIcon, workbuddyIcon, "Hindsight and WorkBuddy must receive distinct icons");
  assert.match(emojiIcon, /🚀/, "Explicit icon configuration should be rendered");
});

test("config panel includes WorkBuddy endpoint support and lifecycle controls", async () => {
  const html = await readSources();
  assert.match(html, /WorkBuddy 智能体池/);
  assert.match(html, /workbuddy2api/);
  assert.match(html, /triggerWorkbuddyLogin/);
  assert.match(html, /restartWorkbuddyService/);
  assert.match(html, /pollWorkbuddyStatus/);
  assert.match(html, /\/v1\/workbuddy\/status/);
  assert.match(html, /\/v1\/workbuddy\/ensure/);
  assert.match(html, /\/v1\/workbuddy\/login/);
});

test("config panel includes OFM endpoint support, channel login, and GitHub update controls", async () => {
  const html = await readSources();
  assert.match(html, /OFM 多渠道免费池/);
  assert.match(html, /pollOfmStatus/);
  assert.match(html, /checkOfmCoreUpdate/);
  assert.match(html, /applyOfmCoreUpdate/);
  assert.match(html, /triggerOfmAccountLogin/);
  assert.match(html, /\/v1\/ofm\/status/);
  assert.match(html, /\/v1\/ofm\/update\/check/);
  assert.match(html, /\/v1\/ofm\/update\/apply/);
  assert.match(html, /\/v1\/ofm\/login/);
});

