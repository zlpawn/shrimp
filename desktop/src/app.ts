import { escapeHtml } from "./core/dom";
import { renderVideoKbDetail } from "./modules/video-kb";
import { renderIchingDetail } from "./modules/iching";
import { showToast } from "./core/ui";
import { runTabEnter, runTabLeave } from "./core/navigation";
import { getConfig, loadSyncStatus, fetchJson } from "./core/api";
import {
    closeUiSelects,
    renderUiSelectHtml,
} from "./components/ui-select";
import {
    getCopyProtocolHint,
    openCopyNodeModal,
} from "./modules/copy-node";
import {
    addCredential,
    clearCredentialPreviews,
    clearLegacyCredentialMark,
    loadCredentialPreviews,
    normalizeEndpointKeyLabels,
    removeCredential,
    renderEndpointKeyEditor,
    setCredentialLabel,
    setCredentialValue,
    setKeyStrategy,
} from "./modules/multi-key-editor";
import {
    applyEndpointDrafts,
    buildScopedSaveConfig,
    collectEndpointDrafts,
    discardEndpointDraft as discardEndpointDraftState,
    isEndpointDraft,
    reconcileWorkingConfigAfterSave,
} from "./modules/node-drafts.mjs";

let config = {
    server: { host: "127.0.0.1", port: 8787 },
    clients: { code: { endpoints: [], model_slots: {} }, desktop: { endpoints: [] }, codex: { endpoints: [] }, deeptutor: { endpoints: [] } }
};
let persistedConfig = structuredClone(config);
let codexModelCatalogPath = "~/.codex/gateway-model-catalog.json";

// Craft-style navigation: null = card list, {client,index} = detail editor
let selectedEndpoint = null;
let activeClient = 'code';
let toolsView = 'cards'; // 'cards' | 'embedding' | 'classification-metrics' | 'antigravity-subscribe' | 'codex-subscribe' | 'grok-subscribe' | 'video-kb' | 'deepseek-auto-continue'
let codexAuthState = {
    loading: false,
    busyAction: '',
    error: '',
    message: '',
    status: null,
};
let grokAuthState = {
    loading: false,
    busyAction: '',
    error: '',
    message: '',
    status: null,
    usage: null,
    usageLoading: false,
};
const subscriptionUsageState = {
    codex: null,
    antigravity: null,
    loading: {
        codex: false,
        antigravity: false,
    },
    autoLoaded: {
        codex: false,
        antigravity: false,
    },
};
let antigravityAuthState = {
    loading: false,
    busyAction: '',
    error: '',
    message: '',
    showManual: false,
    clientId: '',
    clientSecret: '',
    status: null,
    authUrl: '',
    sessionId: '',
    loginPollTimer: null,
    loginStartedAt: 0,
};
const metricsState = {
    scenario: 'spam',
    inputMode: 'guided',
    tp: 40,
    fp: 10,
    fn: 20,
    tn: 130,
    guided: {
        total: 200,
        selected: 50,
        selectedWrong: 10,
        missedActual: 20,
    },
};
const metricsScenarios = {
    spam: {
        id: 'spam',
        title: '垃圾邮件拦截',
        summary: '拦垃圾邮件时，误伤正常邮件和漏拦垃圾邮件都很常见。',
        lesson: '精准率低=正常邮件被误伤；召回率低=垃圾邮件漏进来。',
        counts: { tp: 40, fp: 10, fn: 20, tn: 130 },
    },
    disease: {
        id: 'disease',
        title: '疾病筛查',
        summary: '筛查场景通常更害怕漏诊，所以会更关注召回率。',
        lesson: '召回高但精准低，意味着少漏诊，但会有更多人被误报。',
        counts: { tp: 18, fp: 30, fn: 2, tn: 150 },
    },
    imbalance: {
        id: 'imbalance',
        title: '类别不平衡陷阱',
        summary: '正例很少时，全预测成负例也可能得到很高准确率。',
        lesson: '准确率 99% 也可能完全没用，因为真实正例一个都没抓到。',
        counts: { tp: 0, fp: 0, fn: 10, tn: 990 },
    },
};
window.embedState = {
    client: 'codex',
    endpointId: '',
    model: '',
    customDims: false,
    dimensions: '',
    mode: 'single', // 'single' | 'similarity'
    textA: '',
    textB: '',
    result: null,
    loading: false,
    error: ''
};
// Media-type state stays isolated so video/TTS can share only the generic helpers below.
window.imageGenState = {
    client: 'codex',
    endpointId: '',
    model: '',
    prompt: '',
    aspectRatio: 'auto',
    imagePaths: '',
    result: null,
    loading: false,
    error: '',
    history: [],
    historyLoading: false,
    historyLoaded: false,
    referenceNotice: ''
};
window.videoGenState = {
    client: 'codex',
    endpointId: '',
    model: '',
    prompt: '',
    aspectRatio: '16:9',
    duration: 5,
    imagePaths: '',
    taskId: null,
    pollStatus: '',
    pollProgress: null,
    result: null,
    loading: false,
    error: '',
    history: [],
    historyLoading: false,
    historyLoaded: false,
    referenceNotice: ''
};
window.ttsGenState = {
    client: 'codex',
    endpointId: '',
    model: '',
    text: '',
    voice: 'zh_female_qingxin',
    encoding: 'mp3',
    speedRatio: 1.0,
    result: null,
    loading: false,
    error: '',
    history: [],
    historyLoading: false,
    historyLoaded: false
};
window.webSearchState = {
    client: 'codex',
    endpointId: '',
    query: '',
    maxResults: 5,
    timeRange: '',
    result: null,
    loading: false,
    error: '',
    history: [],
    historyLoading: false,
    historyLoaded: false
};
const MEDIA_HISTORY_PATHS = {
    image: '/v1/media/history?media_type=image',
    video: '/v1/media/history?media_type=video',
    tts: '/v1/media/history?media_type=tts',
    web_search: '/v1/media/history?media_type=web_search'
};
// Tools register their own state/render pair, so history actions stay media-type neutral.
const MEDIA_HISTORY_TOOL_REGISTRY = new Map();
function registerMediaHistoryTool(mediaType, toolId, state, render) {
    MEDIA_HISTORY_TOOL_REGISTRY.set(mediaType, { toolId, state, render });
}
let lastLoadedSyncTargets = { antigravity: true, claude: true, codex: true };

const ENDPOINT_TYPES = [
    { value: "anthropic", label: "Anthropic Messages 协议" },
    { value: "openai-chat", label: "OpenAI Chat 补全格式" },
    { value: "openai-responses", label: "OpenAI Responses (实验性)" },
    { value: "workbuddy", label: "WorkBuddy 智能体池" },
    { value: "ofm", label: "OFM 多渠道免费池" },
    { value: "quick", label: "AWS Quick (Amazon Quick)" },
    { value: "grok", label: "Grok 订阅" },
    { value: "antigravity", label: "Antigravity（Google 订阅）" },
    { value: "codex-subscription", label: "Codex 订阅（ChatGPT）" }
];
const CODEX_ENDPOINT_TYPE_VALUES = ['anthropic', 'openai-responses', 'openai-chat', 'workbuddy', 'ofm', 'quick', 'grok', 'antigravity'];

// Media endpoints use purpose + provider; `type` remains exclusive to chat protocols.
const MEDIA_ENDPOINT_PURPOSES = [
    { purpose: 'image_generation', title: '图片生成节点', groupTitle: '图片生成', description: '配置图片生成服务商', icon: '<rect x="3" y="3" width="18" height="18" rx="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><path d="m21 15-5-5L5 21"></path>' },
    { purpose: 'video_generation', title: '视频生成节点', groupTitle: '视频生成', description: '配置视频生成服务商', icon: '<rect x="3" y="5" width="14" height="14" rx="2"></rect><path d="m17 10 4-2v8l-4-2z"></path>' },
    { purpose: 'audio_tts', title: 'TTS 节点', groupTitle: 'TTS 语音合成', description: '配置文本转语音服务商', icon: '<path d="M11 5 6 9H2v6h4l5 4z"></path><path d="M15.5 8.5a5 5 0 0 1 0 7"></path><path d="M19 5a10 10 0 0 1 0 14"></path>' },
];
const MEDIA_PROVIDERS = [
    { value: 'grok-subscription', label: 'Grok 订阅', baseUrl: 'https://cli-chat-proxy.grok.com/v1', subscription: true },
    { value: 'codex-subscription', label: 'Codex 订阅（ChatGPT）', baseUrl: 'https://chatgpt.com/backend-api/codex', subscription: true },
    { value: 'antigravity', label: 'Antigravity（Google 订阅）', baseUrl: 'https://daily-cloudcode-pa.googleapis.com', subscription: true },
    { value: 'huoshan-agentplan', label: '火山 AgentPlan', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', subscription: false },
];
const MEDIA_PRESET_MODELS = {
    'grok-subscription': {
        image_generation: ['grok-imagine-image-quality'],
        video_generation: ['grok-imagine-video-1.5-preview'],
        audio_tts: []
    },
    'codex-subscription': {
        image_generation: ['gpt-image-2'],
        video_generation: [],
        audio_tts: []
    },
    'antigravity': {
        image_generation: ['gemini-3.1-flash-image'],
        video_generation: [],
        audio_tts: []
    },
    'huoshan-agentplan': {
        image_generation: ['doubao-seedream-5-0-lite-260128'],
        video_generation: ['doubao-seedance-2-0-260128', 'doubao-seedance-2-0-fast-260128', 'doubao-seedance-2-0-mini-260615'],
        audio_tts: ['doubao-seed-tts-2.0']
    }
};
function mediaPresetModels(provider, purpose) {
    return MEDIA_PRESET_MODELS[provider]?.[purpose] || [];
}

const MEDIA_PRESET_VOICES = {
    'huoshan-agentplan': [
        { value: 'zh_female_qingxin', label: '清新女声' },
        { value: 'zh_male_wennuanshizhong', label: '温暖男声' },
        { value: 'zh_female_wanwanxiaohe', label: '湾湾小何' },
        { value: 'zh_female_shaoergushi', label: '少儿故事' },
        { value: 'zh_male_leidi', label: '雷迪' },
        { value: 'en_male_rm_emo', label: '英文情感男声' },
        { value: 'en_female_rm_emo', label: '英文情感女声' },
    ],
};

function mediaPresetVoices(provider) {
    return MEDIA_PRESET_VOICES[provider] || [];
}

function mediaPurposeDefinition(purpose) {
    return MEDIA_ENDPOINT_PURPOSES.find(item => item.purpose === purpose);
}

function isMediaEndpoint(endpoint) {
    return Boolean(mediaPurposeDefinition(endpoint?.purpose));
}

function isCapabilityEndpointPurpose(purpose) {
    return ['vision_fallback', 'web_search', 'embedding'].includes(purpose)
        || Boolean(mediaPurposeDefinition(purpose));
}

function mediaProviderDefinition(provider) {
    return MEDIA_PROVIDERS.find(item => item.value === provider) || MEDIA_PROVIDERS[0];
}

function mediaProviderBaseUrl(endpoint) {
    const provider = mediaProviderDefinition(endpoint?.provider);
    return provider.subscription ? provider.baseUrl : (endpoint?.base_url || provider.baseUrl);
}

// The four shipped agent-node groups; the sidebar lists them first and they cannot be removed.
const BUILTIN_CLIENTS = ['code', 'desktop', 'codex', 'deeptutor'];
const CLIENT_DISPLAY_NAMES = {
    code: 'Claude Code',
    desktop: 'Claude Desktop',
    codex: 'Codex',
    deeptutor: 'DeepTutor',
    claude: 'Claude Desktop',
    antigravity: 'Antigravity',
    claudeDesktop3p: 'Claude Desktop 3P',
    claude_code: 'Claude Code',
};

// Custom agent-node groups come from config.clients minus the built-ins.
function customClientNames() {
    const all = Object.keys(config.clients || {});
    return all.filter(name => !BUILTIN_CLIENTS.includes(name));
}

function isCustomClient(name) {
    return Boolean(name) && !BUILTIN_CLIENTS.includes(name) && Boolean(config.clients?.[name]);
}

function clientDisplayName(client) {
    const key = String(client || '').trim();
    if (!key) return '';
    const customName = config.clients?.[key]?.display_name;
    if (customName && typeof customName === 'string' && customName.trim()) {
        return customName.trim();
    }
    return CLIENT_DISPLAY_NAMES[key] || key;
}

const endpointModelDiscoveryState = new Map();
let suppressModelSuggestFocus = false;
const BUILTIN_CLAUDE_OFFICIAL_MODELS = [
    'claude-opus-4-8',
    'claude-opus-4-7',
    'claude-opus-4-6',
    'claude-sonnet-4-5',
    'claude-haiku-4-5',
    'claude-haiku-4-0',
];


const DEFAULT_DEEPSEEK_AUTO_CONTINUE_UI = {
    enabled: true,
    max_attempts: 1,
    require_agent_context: true,
    preserve_stage_text: true,
    prompt: '请立即直接调用工具执行下一步操作，禁止输出自然语言确认、开场白或阶段性总结。',
    inject_agent_rules: true,
};

function getDeepSeekAutoContinueConfig() {
    config.tools = config.tools || {};
    const current = config.tools.deepseek_auto_continue && typeof config.tools.deepseek_auto_continue === 'object'
        ? config.tools.deepseek_auto_continue
        : {};
    config.tools.deepseek_auto_continue = {
        enabled: current.enabled !== false,
        max_attempts: Math.max(0, Math.min(3, Number(current.max_attempts ?? 1) || 0)),
        require_agent_context: current.require_agent_context !== false,
        preserve_stage_text: current.preserve_stage_text !== false,
        prompt: String(current.prompt || DEFAULT_DEEPSEEK_AUTO_CONTINUE_UI.prompt).trim() || DEFAULT_DEEPSEEK_AUTO_CONTINUE_UI.prompt,
        inject_agent_rules: current.inject_agent_rules !== false,
    };
    return config.tools.deepseek_auto_continue;
}

let deepseekAutoContinueState = {
    loaded: false,
    loading: false,
    saving: false,
    evaluating: false,
    error: '',
    message: '',
    settings: { ...DEFAULT_DEEPSEEK_AUTO_CONTINUE_UI },
    defaults: { ...DEFAULT_DEEPSEEK_AUTO_CONTINUE_UI },
    env_overrides: {},
    sampleText: 'Plan 3 完成（203 tests 全绿）。现在进入 Plan 4：运行时静态隔离。',
    hasTools: true,
    decision: null,
};

function readDeepSeekAutoContinueForm() {
    const enabled = document.getElementById('dsac-enabled');
    const maxAttempts = document.getElementById('dsac-max-attempts');
    const requireAgent = document.getElementById('dsac-require-agent');
    const preserveStage = document.getElementById('dsac-preserve-stage');
    const prompt = document.getElementById('dsac-prompt');
    const sample = document.getElementById('dsac-sample-text');
    const hasTools = document.getElementById('dsac-has-tools');
    const injectAgentRules = document.getElementById('dsac-inject-agent-rules') as HTMLInputElement | null;
    return {
        enabled: enabled ? enabled.checked : deepseekAutoContinueState.settings.enabled,
        max_attempts: maxAttempts ? Math.max(0, Math.min(3, Number(maxAttempts.value || 0))) : deepseekAutoContinueState.settings.max_attempts,
        require_agent_context: requireAgent ? requireAgent.checked : deepseekAutoContinueState.settings.require_agent_context,
        preserve_stage_text: preserveStage ? preserveStage.checked : deepseekAutoContinueState.settings.preserve_stage_text,
        inject_agent_rules: injectAgentRules ? injectAgentRules.checked : deepseekAutoContinueState.settings.inject_agent_rules !== false,
        prompt: prompt ? String(prompt.value || '').trim() : deepseekAutoContinueState.settings.prompt,
        sampleText: sample ? String(sample.value || '') : deepseekAutoContinueState.sampleText,
        hasTools: hasTools ? hasTools.checked : deepseekAutoContinueState.hasTools,
    };
}

window.renderDeepSeekAutoContinueDetail = function() {
    const cards = document.getElementById('tools-cards');
    const detail = document.getElementById('tools-detail');
    if (!cards || !detail) return;
    cards.style.display = 'none';
    toolsView = 'deepseek-auto-continue';
    if (!deepseekAutoContinueState.loaded && !deepseekAutoContinueState.loading) {
        loadDeepSeekAutoContinueSettings();
    }

    const st = deepseekAutoContinueState.settings || DEFAULT_DEEPSEEK_AUTO_CONTINUE_UI;
    const decision = deepseekAutoContinueState.decision;
    const env = deepseekAutoContinueState.env_overrides || {};
    const envEntries = Object.entries(env).filter(([, v]) => v != null && String(v).trim() !== '');
    const enabled = st.enabled !== false && Number(st.max_attempts || 0) > 0;
    const statusBadge = enabled
        ? '<span class="badge badge-key-configured">已启用</span>'
        : '<span class="badge badge-key-missing">已关闭</span>';
    const modeBadge = st.require_agent_context !== false
        ? '<span class="badge">仅 agent/tool</span>'
        : '<span class="badge">全部 DeepSeek 请求</span>';
    const preserveBadge = st.preserve_stage_text !== false
        ? '<span class="badge">保留阶段总结</span>'
        : '<span class="badge">仅返回后续轮</span>';
    const rulesBadge = st.inject_agent_rules !== false
        ? '<span class="badge">注入 Agent 规范</span>'
        : '<span class="badge">原始指令纯净</span>';
    const attemptsBadge = `<span class="badge">最多 ${escapeHtml(String(st.max_attempts ?? 1))} 次</span>`;
    const busyText = deepseekAutoContinueState.loading
        ? '加载中…'
        : (deepseekAutoContinueState.saving
            ? '保存中…'
            : (deepseekAutoContinueState.evaluating ? '试判中…' : '配置可编辑'));

    const decisionCard = decision ? `
        <div class="node-card dsac-result-card ${decision.ok ? 'is-positive' : 'is-neutral'}" style="cursor:default; min-height:auto;">
            <div class="node-card-top">
                <div class="node-card-title-row">
                    <div class="node-card-title">${decision.ok ? '会触发自动续写' : '不会触发自动续写'}</div>
                    <span class="badge ${decision.ok ? 'badge-key-configured' : ''}">${escapeHtml(decision.reason || '')}</span>
                </div>
            </div>
            <div class="node-card-meta">
                <div class="node-card-row">
                    <span>${decision.ok ? '网关会在本轮后再补一次 continue 请求' : '按当前设置，这段回复会直接返回给客户端'}</span>
                </div>
                ${decision.text ? `<div class="node-card-row"><span class="mono" title="${escapeHtml(String(decision.text))}">${escapeHtml(String(decision.text).slice(0, 220))}${String(decision.text).length > 220 ? '…' : ''}</span></div>` : ''}
            </div>
        </div>
    ` : `
        <div class="usage-guide" style="margin:0;">
            <p style="margin:0;">填写一段 DeepSeek 纯文本回复，点「试判是否会续写」。不会真实请求模型，只做本地判定。</p>
        </div>
    `;

    const envCard = envEntries.length ? `
        <div class="form-group full">
            <label>环境变量覆盖</label>
            <div class="tags-list">
                ${envEntries.map(([k, v]) => `<span class="tag"><code>${escapeHtml(k)}</code>=${escapeHtml(String(v))}</span>`).join('')}
            </div>
            <div class="usage-guide" style="margin:8px 0 0;">
                <p style="margin:0;">环境变量优先级高于面板保存值，适合临时止血或调试。</p>
            </div>
        </div>
    ` : '';

    detail.innerHTML = `
        <div class="detail-view dsac-detail">
            <div class="detail-toolbar">
                <div class="detail-toolbar-left">
                    <button class="btn btn-sm" onclick="backToToolsCards()" title="返回迷你工具列表">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>
                        返回
                    </button>
                    <div>
                        <div class="detail-title">DeepSeek 自动续写</div>
                        <div class="detail-subtitle">
                            安全模式 · 仅处理中途停住
                            ${statusBadge}
                        </div>
                    </div>
                </div>
                <div class="detail-actions">
                    <button class="btn btn-sm" onclick="loadDeepSeekAutoContinueSettings(true)" ${deepseekAutoContinueState.loading ? 'disabled' : ''}>刷新</button>
                    <button class="btn btn-sm" onclick="resetDeepSeekAutoContinueSettings()" ${deepseekAutoContinueState.saving ? 'disabled' : ''}>恢复默认</button>
                    <button class="btn btn-sm btn-primary" onclick="saveDeepSeekAutoContinueSettings()" ${deepseekAutoContinueState.saving ? 'disabled' : ''}>
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg>
                        ${deepseekAutoContinueState.saving ? '保存中…' : '保存配置'}
                    </button>
                </div>
            </div>

            ${deepseekAutoContinueState.error ? `<div class="protocol-hint" role="alert" style="border-color: rgba(239,68,68,.35); background: rgba(239,68,68,.08);"><span>${escapeHtml(deepseekAutoContinueState.error)}</span></div>` : ''}
            ${deepseekAutoContinueState.message ? `<div class="protocol-hint" role="status"><span>${escapeHtml(deepseekAutoContinueState.message)}</span></div>` : ''}

            <div class="dsac-summary-grid">
                <div class="node-card" style="cursor:default; min-height:auto;">
                    <div class="node-card-top">
                        <div class="node-card-title-row">
                            <div class="node-card-title">当前生效策略</div>
                            ${statusBadge}
                        </div>
                    </div>
                    <div class="node-card-models">
                        ${attemptsBadge}
                        ${modeBadge}
                        ${preserveBadge}
                        ${rulesBadge}
                    </div>
                    <div class="node-card-footer">
                        <span>${escapeHtml(busyText)}</span>
                        <span class="node-card-cta">DeepSeek 专用策略</span>
                    </div>
                </div>
                <div class="node-card" style="cursor:default; min-height:auto;">
                    <div class="node-card-top">
                        <div class="node-card-title-row">
                            <div class="node-card-title">适用场景</div>
                            <span class="badge">DeepSeek Responses</span>
                        </div>
                    </div>
                    <div class="node-card-meta">
                        <div class="node-card-row"><span>agent/tool 任务中途只总结不调工具时，自动补一轮 continue</span></div>
                        <div class="node-card-row"><span>普通问答默认不触发，避免误继续</span></div>
                    </div>
                </div>
            </div>

            <div class="card">
                <div class="card-header">
                    <h3>基础配置</h3>
                </div>
                <div class="form-grid">
                    <div class="form-group full">
                        <label>策略开关</label>
                        <div class="capability-options dsac-capability-options">
                            <label class="capability-option">
                                <input class="capability-checkbox" id="dsac-enabled" type="checkbox" ${st.enabled ? 'checked' : ''}>
                                <span>启用自动续写</span>
                            </label>
                            <label class="capability-option">
                                <input class="capability-checkbox" id="dsac-require-agent" type="checkbox" ${st.require_agent_context ? 'checked' : ''}>
                                <span>仅 agent/tool 场景</span>
                            </label>
                            <label class="capability-option">
                                <input class="capability-checkbox" id="dsac-preserve-stage" type="checkbox" ${st.preserve_stage_text ? 'checked' : ''}>
                                <span>保留阶段总结</span>
                            </label>
                            <label class="capability-option">
                                <input class="capability-checkbox" id="dsac-inject-agent-rules" type="checkbox" ${st.inject_agent_rules !== false ? 'checked' : ''}>
                                <span>注入 Agent 执行规范</span>
                            </label>
                        </div>
                    </div>

                    <div class="form-group">
                        <label>最大续写次数（0-3）</label>
                        <input id="dsac-max-attempts" class="mono dsac-max-attempts" type="number" min="0" max="3" value="${escapeHtml(String(st.max_attempts ?? 1))}">
                    </div>
                    <div class="form-group full">
                        <label>续写提示词</label>
                        <textarea id="dsac-prompt" class="mono dsac-textarea" rows="3">${escapeHtml(st.prompt || '')}</textarea>
                        <div class="usage-guide" style="margin:0;">
                            <p style="margin:0;">这是网关内部塞给模型的合成 user 消息，用来催它继续执行，而不是只做阶段总结。</p>
                        </div>
                    </div>

                    ${envCard}
                </div>
            </div>

            <div class="card" style="margin-top:16px;">
                <div class="card-header">
                    <h3>试判面板</h3>
                </div>
                <div class="form-grid">
                    <div class="form-group full">
                        <label>模拟上下文</label>
                        <div class="capability-options" style="grid-template-columns: 1fr;">
                            <label class="capability-option">
                                <input class="capability-checkbox" id="dsac-has-tools" type="checkbox" ${deepseekAutoContinueState.hasTools ? 'checked' : ''}>
                                <span>请求带 tools / agent 上下文</span>
                            </label>
                        </div>
                    </div>
                    <div class="form-group full">
                        <label>模型纯文本回复样本</label>
                        <textarea id="dsac-sample-text" class="mono dsac-textarea" rows="5">${escapeHtml(deepseekAutoContinueState.sampleText || '')}</textarea>
                    </div>
                    <div class="form-group full">
                        <div class="detail-actions" style="justify-content:flex-start;">
                            <button class="btn btn-sm btn-primary" onclick="evaluateDeepSeekAutoContinueSample()" ${deepseekAutoContinueState.evaluating ? 'disabled' : ''}>
                                ${deepseekAutoContinueState.evaluating ? '试判中…' : '试判是否会续写'}
                            </button>
                        </div>
                    </div>
                    <div class="form-group full">
                        <label>判定结果</label>
                        ${decisionCard}
                    </div>
                </div>
            </div>
        </div>
    `;
};

window.loadDeepSeekAutoContinueSettings = async function(force = false) {
    if (deepseekAutoContinueState.loading) return;
    deepseekAutoContinueState.loading = true;
    deepseekAutoContinueState.error = '';
    if (toolsView === 'deepseek-auto-continue') renderDeepSeekAutoContinueDetail();
    try {
        const res = await fetch('/v1/tools/deepseek-auto-continue');
        const json = await res.json();
        if (!res.ok || json?.success === false) throw new Error(json?.error || ('加载失败 (' + res.status + ')'));
        deepseekAutoContinueState.settings = { ...DEFAULT_DEEPSEEK_AUTO_CONTINUE_UI, ...(json.settings || {}) };
        deepseekAutoContinueState.defaults = { ...DEFAULT_DEEPSEEK_AUTO_CONTINUE_UI, ...(json.defaults || {}) };
        deepseekAutoContinueState.env_overrides = json?.source?.env_overrides || {};
        config.tools = config.tools || {};
        config.tools.deepseek_auto_continue = { ...deepseekAutoContinueState.settings };
        deepseekAutoContinueState.loaded = true;
        deepseekAutoContinueState.message = force ? '已刷新生效配置' : '';
    } catch (err) {
        deepseekAutoContinueState.settings = { ...getDeepSeekAutoContinueConfig() };
        deepseekAutoContinueState.loaded = true;
        deepseekAutoContinueState.error = err.message || String(err);
    } finally {
        deepseekAutoContinueState.loading = false;
        if (toolsView === 'deepseek-auto-continue') renderDeepSeekAutoContinueDetail();
    }
};

window.saveDeepSeekAutoContinueSettings = async function() {
    const form = readDeepSeekAutoContinueForm();
    deepseekAutoContinueState.saving = true;
    deepseekAutoContinueState.error = '';
    deepseekAutoContinueState.message = '';
    deepseekAutoContinueState.sampleText = form.sampleText;
    deepseekAutoContinueState.hasTools = form.hasTools;
    if (toolsView === 'deepseek-auto-continue') renderDeepSeekAutoContinueDetail();
    try {
        const settings = {
            enabled: form.enabled,
            max_attempts: form.max_attempts,
            require_agent_context: form.require_agent_context,
            preserve_stage_text: form.preserve_stage_text,
            prompt: form.prompt || DEFAULT_DEEPSEEK_AUTO_CONTINUE_UI.prompt,
            inject_agent_rules: form.inject_agent_rules,
        };
        const res = await fetch('/v1/tools/deepseek-auto-continue', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ settings }),
        });
        const json = await res.json();
        if (!res.ok || json?.success === false) throw new Error(json?.error || ('保存失败 (' + res.status + ')'));
        deepseekAutoContinueState.settings = { ...DEFAULT_DEEPSEEK_AUTO_CONTINUE_UI, ...(json.settings || settings) };
        config.tools = config.tools || {};
        config.tools.deepseek_auto_continue = { ...deepseekAutoContinueState.settings };
        deepseekAutoContinueState.message = '已保存 DeepSeek 自动续写配置';
        showToast('DeepSeek 自动续写配置已保存', 'success');
    } catch (err) {
        deepseekAutoContinueState.error = err.message || String(err);
        showToast('保存失败: ' + deepseekAutoContinueState.error, 'danger');
    } finally {
        deepseekAutoContinueState.saving = false;
        if (toolsView === 'deepseek-auto-continue') renderDeepSeekAutoContinueDetail();
    }
};

window.resetDeepSeekAutoContinueSettings = function() {
    deepseekAutoContinueState.settings = { ...DEFAULT_DEEPSEEK_AUTO_CONTINUE_UI };
    deepseekAutoContinueState.decision = null;
    deepseekAutoContinueState.message = '已恢复默认值（尚未保存）';
    renderDeepSeekAutoContinueDetail();
};

window.evaluateDeepSeekAutoContinueSample = async function() {
    const form = readDeepSeekAutoContinueForm();
    deepseekAutoContinueState.evaluating = true;
    deepseekAutoContinueState.error = '';
    deepseekAutoContinueState.sampleText = form.sampleText;
    deepseekAutoContinueState.hasTools = form.hasTools;
    deepseekAutoContinueState.settings = {
        enabled: form.enabled,
        max_attempts: form.max_attempts,
        require_agent_context: form.require_agent_context,
        preserve_stage_text: form.preserve_stage_text,
        prompt: form.prompt || DEFAULT_DEEPSEEK_AUTO_CONTINUE_UI.prompt,
        inject_agent_rules: form.inject_agent_rules,
    };
    if (toolsView === 'deepseek-auto-continue') renderDeepSeekAutoContinueDetail();
    try {
        const res = await fetch('/v1/tools/deepseek-auto-continue/evaluate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                settings: deepseekAutoContinueState.settings,
                text: form.sampleText,
                has_tools: form.hasTools,
                model: 'DeepSeek-V4-Flash',
            }),
        });
        const json = await res.json();
        if (!res.ok || json?.success === false) throw new Error(json?.error || ('试判失败 (' + res.status + ')'));
        deepseekAutoContinueState.decision = json.decision || null;
        if (json.settings) deepseekAutoContinueState.settings = { ...deepseekAutoContinueState.settings, ...json.settings };
    } catch (err) {
        deepseekAutoContinueState.error = err.message || String(err);
        deepseekAutoContinueState.decision = null;
    } finally {
        deepseekAutoContinueState.evaluating = false;
        if (toolsView === 'deepseek-auto-continue') renderDeepSeekAutoContinueDetail();
    }
};

function getClaudeModelCatalogConfig() {
    config.tools = config.tools || {};
    config.tools.claude_model_catalog = config.tools.claude_model_catalog || { user_models: [], disabled_builtin_models: [] };
    const cat = config.tools.claude_model_catalog;
    if (!Array.isArray(cat.user_models)) cat.user_models = [];
    if (!Array.isArray(cat.disabled_builtin_models)) cat.disabled_builtin_models = [];
    return cat;
}

function mergeClaudeOfficialModelsLocal() {
    const cat = getClaudeModelCatalogConfig();
    const disabled = new Set(cat.disabled_builtin_models || []);
    const out = [];
    const seen = new Set();
    for (const id of [...BUILTIN_CLAUDE_OFFICIAL_MODELS, ...cat.user_models]) {
        const model = String(id || '').trim();
        if (!model || seen.has(model)) continue;
        if (disabled.has(model) && BUILTIN_CLAUDE_OFFICIAL_MODELS.includes(model) && !cat.user_models.includes(model)) continue;
        seen.add(model);
        out.push(model);
    }
    return out;
}

function getUsedClaudeDesktopMappingSources() {
    const used = new Set();
    const endpoints = config.clients?.desktop?.endpoints || [];
    for (const endpoint of endpoints) {
        const purpose = endpoint?.purpose;
        if (purpose && purpose !== 'chat') continue;
        for (const source of Object.keys(endpoint?.model_mapping || {})) {
            const id = String(source || '').trim();
            if (id) used.add(id);
        }
    }
    return used;
}
// Allocate a globally-unique claude public id for a Desktop mapping.
// Mirrors lib/config allocateClaudePublicId: first unused built-in id, then
// -max variants of the built-in pool (a real format Claude Desktop accepts),
// only falling back to versioned guesses as a last resort.
function nextClaudeVersionGuess(modelId, used) {
    const parsed = String(modelId || '').match(/^claude-([a-z0-9]+)-(\d+)(?:-(\d{1,2}))?/i);
    const family = parsed?.[1]?.toLowerCase() || 'opus';
    let major = Number(parsed?.[2] || 4);
    let minor = parsed?.[3] == null ? null : Number(parsed[3]);
    for (let attempt = 0; attempt < 100; attempt += 1) {
        const candidate = minor == null
            ? `claude-${family}-${major}`
            : `claude-${family}-${major}-${minor}`;
        if (!used.has(candidate)) return candidate;
        if (minor == null) {
            major = Math.max(1, major - 1);
        } else if (minor > 0) {
            minor -= 1;
        } else {
            major = Math.max(1, major - 1);
            minor = 9;
        }
    }
    return `claude-${family}-${major}-${minor ?? 1}`;
}

function allocateDesktopClaudeId() {
    const used = getUsedClaudeDesktopMappingSources();
    for (const candidate of BUILTIN_CLAUDE_OFFICIAL_MODELS) {
        if (!used.has(candidate)) return candidate;
    }
    // -max variants of the built-in pool: a real format Claude Desktop accepts,
    // unlike fabricated version increments such as claude-opus-4-9.
    for (const candidate of BUILTIN_CLAUDE_OFFICIAL_MODELS) {
        const maxVariant = `${candidate}-max`;
        if (!used.has(maxVariant)) return maxVariant;
    }
    const seed = BUILTIN_CLAUDE_OFFICIAL_MODELS[BUILTIN_CLAUDE_OFFICIAL_MODELS.length - 1];
    return nextClaudeVersionGuess(seed, used);
}


function availableClaudeDesktopMappingSources(query = '') {
    const q = String(query || '').trim().toLowerCase();
    const used = getUsedClaudeDesktopMappingSources();
    return mergeClaudeOfficialModelsLocal()
        .filter((id) => !used.has(id))
        .filter((id) => !q || id.toLowerCase().includes(q));
}

function discoveryKey(client, endpointId) {
    return `${client}::${endpointId}`;
}

function getDiscoveryState(client, endpointId) {
    const key = discoveryKey(client, endpointId);
    if (!endpointModelDiscoveryState.has(key)) {
        endpointModelDiscoveryState.set(key, {
            loading: false,
            error: '',
            notice: '',
            models: [],
            fetchedAt: '',
            source: '',
            strategy: '',
            requestId: 0,
        });
    }
    return endpointModelDiscoveryState.get(key);
}

async function fetchEndpointModels(client, endpointId, { refresh = false } = {}) {
    const state = getDiscoveryState(client, endpointId);
    const requestId = ++state.requestId;
    state.loading = true;
    state.error = '';
    updateDiscoveryMeta(client, endpointId);
    try {
        const qs = new URLSearchParams({ client: client || '', refresh: refresh ? '1' : '0' });
        const res = await fetch(`/v1/config/endpoints/${encodeURIComponent(endpointId)}/models?${qs.toString()}`, {
            headers: { 'X-Gateway-Config-Client': client || '' },
        });
        const json = await res.json().catch(() => ({}));
        if (requestId !== state.requestId) return state;
        if (!res.ok) throw new Error(json?.error?.message || `发现失败 (${res.status})`);
        state.models = Array.isArray(json.models) ? json.models : [];
        state.fetchedAt = json.fetched_at || '';
        state.source = json.source || '';
        state.strategy = json.strategy || '';
        state.error = json.error?.message || '';
        state.notice = json.notice || '';
    } catch (err) {
        if (requestId !== state.requestId) return state;
        state.error = err.message || String(err);
    } finally {
        if (requestId === state.requestId) {
            state.loading = false;
            updateDiscoveryMeta(client, endpointId);
            renderDiscoverySuggestions(client, endpointId);
        }
    }
    return state;
}

function updateDiscoveryMeta(client, endpointId) {
    const meta = document.getElementById(`model-discovery-meta-${client}-${endpointId}`);
    if (!meta) return;
    const state = getDiscoveryState(client, endpointId);
    if (state.loading) {
        meta.className = 'model-suggest-meta';
        meta.textContent = '正在获取上游模型列表...';
        return;
    }
    if (state.error && !state.models.length) {
        meta.className = 'model-suggest-meta is-error';
        meta.textContent = state.error;
        return;
    }
    meta.className = 'model-suggest-meta';
    if (!state.models.length) {
        meta.textContent = '暂无上游模型，可手动输入';
        return;
    }
    const notice = state.notice || (state.error && state.models.length ? state.error : '');
    meta.textContent = `已发现 ${state.models.length} 个模型`
      + (state.strategy ? ` · ${state.strategy}` : '')
      + (notice ? ` · ${notice}` : '');
}

window.renderDiscoverySuggestions = function(client, endpointId) {
    const list = document.getElementById(`model-discovery-list-${client}-${endpointId}`);
    if (!list) return;
    list.parentElement?.classList.add('is-open');
    const state = getDiscoveryState(client, endpointId);
    const index = getEndpointIndex(client, endpointId);
    const q = String(document.getElementById(`input-models-${client}-${index}`)?.value || '').trim().toLowerCase();
    const models = state.models.filter((m) => !q || String(m.id || '').toLowerCase().includes(q) || String(m.name || '').toLowerCase().includes(q) || String(m.domain || '').toLowerCase().includes(q));
    if (!models.length) {
        list.innerHTML = `<div class="ui-select-empty">${state.loading ? '加载中...' : '无匹配模型'}</div>`;
        return;
    }
    list.innerHTML = models.slice(0, 80).map((m) => {
        const id = escapeHtml(m.id || m.name || '');
        const name = escapeHtml(m.name || '');
        const displayText = (name && name !== id)
            ? `${id} <span style="opacity:0.65;font-size:11px">(${name})</span>`
            : id;
        const domainBadge = m.domain
            ? `<span class="model-domain-badge">${escapeHtml(m.domain)}</span>`
            : '';
        return `<button type="button" class="model-suggest-item" onmousedown="event.preventDefault()" title="${id}" onclick="selectModelForInput('${client}', ${index}, '${escapeHtml(m.id || m.name || '')}')"><span>${displayText}</span>${domainBadge}</button>`;
    }).join('');
}

function getEndpointIndex(client, endpointId) {
    const eps = config.clients?.[client]?.endpoints || [];
    return eps.findIndex((ep) => ep.id === endpointId);
}

window.selectModelForInput = function(client, index, modelId) {
    const input = document.getElementById(`input-models-${client}-${index}`);
    if (input) {
        input.value = modelId;
        suppressModelSuggestFocus = true;
        input.focus();
    }
    document.querySelectorAll('.model-suggest-wrap.is-open').forEach((el) => el.classList.remove('is-open'));
};

window.refreshEndpointModels = function(client, endpointId) {
    fetchEndpointModels(client, endpointId, { refresh: true });
};

window.addDiscoveredUpstreamModel = function(client, endpointId, modelId) {
    const index = getEndpointIndex(client, endpointId);
    if (index < 0 || !modelId) return;
    const ep = config.clients[client].endpoints[index];
    ep.models = Array.isArray(ep.models) ? ep.models : [];
    if (!ep.models.includes(modelId)) ep.models.push(modelId);
    render();
    // reopen detail
    setTimeout(() => {
        const card = document.getElementById(`ep-${client}-${index}`);
        if (card) openEndpointDetail(client, index);
    }, 0);
};

window.openModelSuggest = function(client, endpointId, which) {
    if (suppressModelSuggestFocus) {
        suppressModelSuggestFocus = false;
        return;
    }
    document.querySelectorAll('.model-suggest-wrap.is-open').forEach((el) => el.classList.remove('is-open'));
    const wrap = document.getElementById(`model-suggest-${which}-${client}-${endpointId}`);
    if (wrap) wrap.classList.add('is-open');
    // Auto-discover when user focuses upstream model or mapping target fields.
    if ((which === 'upstream' || which === 'map-target') && endpointId) {
        const state = getDiscoveryState(client, endpointId);
        if (!state.loading && (!state.models.length || !state.fetchedAt)) {
            fetchEndpointModels(client, endpointId, { refresh: false }).then(() => {
                if (which === 'upstream') renderDiscoverySuggestions(client, endpointId);
                if (which === 'map-target') renderMappingTargetSuggestions(client, endpointId);
            });
        }
    }
    if (which === 'upstream') renderDiscoverySuggestions(client, endpointId);
    if (which === 'map-target') renderMappingTargetSuggestions(client, endpointId);
    if (which === 'map-source') renderMappingSourceSuggestions(client, endpointId);
};

window.renderMappingTargetSuggestions = function(client, endpointId) {
    const list = document.getElementById(`map-target-list-${client}-${endpointId}`);
    if (!list) return;
    list.parentElement?.classList.add('is-open');
    const state = getDiscoveryState(client, endpointId);
    const index = getEndpointIndex(client, endpointId);
    const q = String(document.getElementById(`input-mapping-up-${client}-${index}`)?.value || '').trim().toLowerCase();
    const models = (state.models || []).filter((m) => !q || String(m.id || '').toLowerCase().includes(q) || String(m.name || '').toLowerCase().includes(q) || String(m.domain || '').toLowerCase().includes(q));
    list.innerHTML = models.length
        ? models.slice(0, 80).map((m) => {
            const id = escapeHtml(m.id || m.name || '');
            const name = escapeHtml(m.name || '');
            const displayText = (name && name !== id)
                ? `${id} <span style="opacity:0.65;font-size:11px">(${name})</span>`
                : id;
            const domainBadge = m.domain
                ? `<span class="model-domain-badge">${escapeHtml(m.domain)}</span>`
                : '';
            return `<button type="button" class="model-suggest-item" onmousedown="event.preventDefault()" title="${id}" onclick="fillMappingField('${client}', ${index}, 'up', '${escapeHtml(m.id || m.name || '')}')"><span>${displayText}</span>${domainBadge}</button>`;
        }).join('')
        : `<div class="ui-select-empty">${state.loading ? '加载中...' : '无匹配上游模型'}</div>`;
}

window.renderMappingSourceSuggestions = function(client, endpointId) {
    const list = document.getElementById(`map-source-list-${client}-${endpointId}`);
    if (!list) return;
    list.parentElement?.classList.add('is-open');
    const index = getEndpointIndex(client, endpointId);
    const q = String(document.getElementById(`input-mapping-req-${client}-${index}`)?.value || '').trim();
    // Desktop source suggestions are global across all Claude Desktop chat nodes.
    const models = client === 'desktop'
        ? availableClaudeDesktopMappingSources(q)
        : mergeClaudeOfficialModelsLocal().filter((id) => !q || id.toLowerCase().includes(q.toLowerCase()));
    list.innerHTML = models.length
        ? models.map((id) => `<button type="button" class="model-suggest-item" onmousedown="event.preventDefault()" onclick="fillMappingField('${client}', ${index}, 'req', '${escapeHtml(id)}')">${escapeHtml(id)}</button>`).join('')
        : `<div class="ui-select-empty">${client === 'desktop' ? '没有剩余可映射的 Claude 官方模型' : '无匹配 Claude 模型'}</div>`;
}

window.fillMappingField = function(client, index, side, value) {
    const id = side === 'req' ? `input-mapping-req-${client}-${index}` : `input-mapping-up-${client}-${index}`;
    const input = document.getElementById(id);
    if (input) {
        input.value = value;
        suppressModelSuggestFocus = true;
        input.focus();
    }
    document.querySelectorAll('.model-suggest-wrap.is-open').forEach((el) => el.classList.remove('is-open'));
};


function protocolLabel(protocol) {
    return protocol === 'openai' ? 'OpenAI 兼容' : 'Anthropic Messages';
}

// Update a custom agent-node group's protocol and persist it.
window.setCustomClientProtocol = async function(client, protocol) {
    if (!isCustomClient(client)) return;
    const previous = config.clients[client]?.protocol || 'anthropic';
    if (config.clients[client]) config.clients[client].protocol = protocol;
    render();
    const saved = await saveConfig({ client, scope: 'client' });
    if (!saved && config.clients[client]) config.clients[client].protocol = previous;
    render();
};

// Normalize a user-supplied agent-node name into a stable, filesystem-safe key.
// Mirrors server.js slugifyClientName so both sides agree on the canonical form.
function slugifyClientName(value) {
    return String(value || '')
        .trim()
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 40);
}

let clientCreateOpen = false;
let clientCreateSlugManualEdited = false;

window.openClientCreateModal = function(event) {
    event?.preventDefault?.();
    clientCreateOpen = true;
    const overlay = document.getElementById('client-create-modal');
    overlay?.classList.add('open');
    const displayNameInput = document.getElementById('client-create-display-name') as HTMLInputElement | null;
    const slugInput = document.getElementById('client-create-slug') as HTMLInputElement | null;
    if (displayNameInput) displayNameInput.value = '';
    if (slugInput) slugInput.value = '';
    clientCreateSlugManualEdited = false;
    // Pre-select empty mode and refresh the source dropdown.
    setClientCreateMode('empty');
    refreshClientCreateSources();
    // Reset the radio explicitly in case the DOM retained a prior selection.
    const emptyRadio = document.querySelector('input[name="client-create-mode"][value="empty"]') as HTMLInputElement | null;
    if (emptyRadio) emptyRadio.checked = true;
    // Default protocol follows the copy source when one is selected.
    syncClientCreateProtocol();
    setTimeout(() => displayNameInput?.focus(), 0);
};

function onClientCreateDisplayNameInput(val: string) {
    if (!clientCreateSlugManualEdited) {
        const slugInput = document.getElementById('client-create-slug') as HTMLInputElement | null;
        if (slugInput) {
            slugInput.value = slugifyClientName(val);
        }
    }
}
window.onClientCreateDisplayNameInput = onClientCreateDisplayNameInput;

function onClientCreateSlugInput(_val?: string) {
    clientCreateSlugManualEdited = true;
}
window.onClientCreateSlugInput = onClientCreateSlugInput;

// Keep the protocol picker in sync with the chosen source: codex/deeptutor
// imply OpenAI-compatible, everything else Anthropic.
function clientProtocolFor(clientName) {
    if (clientName === 'codex' || clientName === 'deeptutor') return 'openai';
    const configured = config.clients?.[clientName]?.protocol;
    return configured === 'openai' ? 'openai' : 'anthropic';
}

function syncClientCreateProtocol() {
    const select = document.getElementById('client-create-protocol');
    if (!select) return;
    const modeRadio = document.querySelector('input[name="client-create-mode"]:checked');
    const useCopy = modeRadio && modeRadio.value === 'copy';
    const source = document.getElementById('client-create-source')?.value || '';
    select.value = useCopy ? clientProtocolFor(source) : 'anthropic';
}

window.closeClientCreateModal = function() {
    clientCreateOpen = false;
    const overlay = document.getElementById('client-create-modal');
    overlay.classList.remove('open');
};

function setClientCreateMode(mode) {
    const emptyOpt = document.getElementById('client-create-mode-empty');
    const copyOpt = document.getElementById('client-create-mode-copy');
    const copyConfig = document.getElementById('client-create-copy-config');
    if (!emptyOpt || !copyOpt || !copyConfig) return;
    emptyOpt.classList.toggle('is-selected', mode === 'empty');
    copyOpt.classList.toggle('is-selected', mode === 'copy');
    copyConfig.classList.toggle('is-visible', mode === 'copy');
}

// Radio change handler (wired in init via addEventListener for reliability).
function onClientCreateModeChange(event) {
    setClientCreateMode(event.target.value);
}

function refreshClientCreateSources() {
    const select = document.getElementById('client-create-source');
    if (!select) return;
    const names = Object.keys(config.clients || {});
    select.innerHTML = names.map(name => {
        const label = clientDisplayName(name);
        const text = (label && label !== name) ? `${label} (${name})` : name;
        return `<option value="${escapeHtml(name)}">${escapeHtml(text)}</option>`;
    }).join('');
}

window.submitCreateClient = async function() {
    const displayNameInput = document.getElementById('client-create-display-name');
    const slugInput = document.getElementById('client-create-slug');
    const displayName = (displayNameInput ? displayNameInput.value : '').trim();
    const rawSlug = (slugInput ? slugInput.value : '').trim() || displayName;
    const client = slugifyClientName(rawSlug);
    if (!client) { showToast('请填写有效的路由标识（字母、数字、连字符）', 'error'); return; }
    const modeRadio = document.querySelector('input[name="client-create-mode"]:checked');
    const useCopy = modeRadio && modeRadio.value === 'copy';
    const copyFrom = useCopy ? (document.getElementById('client-create-source')?.value || '') : '';
    if (useCopy && !copyFrom) { showToast('请选择复制来源', 'error'); return; }
    if (useCopy && copyFrom === client) { showToast('复制来源不能和路由标识相同', 'error'); return; }

    const okBtn = document.getElementById('client-create-ok');
    const original = okBtn ? okBtn.innerHTML : '';
    if (okBtn) { okBtn.disabled = true; okBtn.innerHTML = '创建中...'; }
    try {
        const protocol = document.getElementById('client-create-protocol')?.value || 'anthropic';
        const body = useCopy
            ? { client, displayName: displayName || client, copyFrom, mode: 'replace', protocol }
            : { client, displayName: displayName || client, protocol };
        const res = await fetch('/v1/config/add-client', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            showToast(data.error || '创建代理节点失败', 'error');
            return;
        }
        await loadConfig();
        window.closeClientCreateModal();
        switchTab(client);
        const finalDisplayName = displayName || client;
        showToast(`已创建代理节点「${finalDisplayName}」`, 'success');
    } catch (e) {
        showToast('创建代理节点失败：网络错误', 'error');
    } finally {
        if (okBtn) { okBtn.disabled = false; okBtn.innerHTML = original; }
    }
};

interface PromptModalOptions {
    title?: string;
    message?: string;
    label?: string;
    defaultValue?: string;
    placeholder?: string;
    hint?: string;
    maxLength?: number;
    confirmText?: string;
    cancelText?: string;
}

let promptModalResolver: ((value: string | null) => void) | null = null;

function showPromptModal(options: PromptModalOptions | string, defaultVal = ''): Promise<string | null> {
    const opts: PromptModalOptions = typeof options === 'string'
        ? { title: '请输入', label: options, defaultValue: defaultVal }
        : (options || {});

    return new Promise((resolve) => {
        const titleEl = document.getElementById('app-prompt-title');
        const bodyEl = document.getElementById('app-prompt-body');
        const labelEl = document.getElementById('app-prompt-label');
        const inputEl = document.getElementById('app-prompt-input') as HTMLInputElement | null;
        const hintEl = document.getElementById('app-prompt-hint');
        const okBtn = document.getElementById('app-prompt-ok');
        const cancelBtn = document.querySelector('#app-prompt-modal .skill-modal-actions .btn:not(.btn-primary)');

        if (titleEl) titleEl.textContent = opts.title || '请输入';
        if (bodyEl) {
            bodyEl.textContent = opts.message || '';
            bodyEl.style.display = opts.message ? 'block' : 'none';
        }
        if (labelEl) {
            labelEl.textContent = opts.label || '';
            labelEl.style.display = opts.label ? 'block' : 'none';
        }
        if (hintEl) {
            hintEl.textContent = opts.hint || '';
            hintEl.style.display = opts.hint ? 'block' : 'none';
        }
        if (okBtn) okBtn.textContent = opts.confirmText || '确定';
        if (cancelBtn) cancelBtn.textContent = opts.cancelText || '取消';

        if (inputEl) {
            inputEl.value = opts.defaultValue ?? '';
            inputEl.placeholder = opts.placeholder ?? '';
            if (opts.maxLength) {
                inputEl.maxLength = opts.maxLength;
            } else {
                inputEl.removeAttribute('maxlength');
            }
        }

        const overlay = document.getElementById('app-prompt-modal');
        overlay?.classList.add('open');
        promptModalResolver = resolve;

        setTimeout(() => {
            if (inputEl) {
                inputEl.focus();
                inputEl.select();
            }
        }, 50);
    });
}
(window as any).showPromptModal = showPromptModal;

(window as any).closeAppPromptModal = function(val: string | null = null) {
    const overlay = document.getElementById('app-prompt-modal');
    overlay?.classList.remove('open');
    const resolver = promptModalResolver;
    promptModalResolver = null;
    if (resolver) resolver(val);
};

(window as any).submitAppPromptModal = function() {
    const inputEl = document.getElementById('app-prompt-input') as HTMLInputElement | null;
    const val = inputEl ? inputEl.value : '';
    (window as any).closeAppPromptModal(val);
};

window.renameCustomClient = async function(client: string) {
    if (!isCustomClient(client)) return;
    const currentName = config.clients?.[client]?.display_name || client;
    const input = await showPromptModal({
        title: '重命名代理节点',
        label: `请输入代理「${clientDisplayName(client)}」的新显示名称：`,
        defaultValue: currentName,
        placeholder: '例如：我的代理 或 DeepSeek 代理',
        hint: '显示名称用于界面与导航展示，支持中文、空格及任意字符（最多 60 字符）。',
        maxLength: 60,
    });
    if (input === null) return;
    const trimmed = input.trim();
    if (!trimmed) {
        showToast('显示名称不能为空', 'error');
        return;
    }
    if (trimmed.length > 60) {
        showToast('显示名称最多 60 个字符', 'error');
        return;
    }
    try {
        const res = await fetch('/v1/config/rename-client', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ client, displayName: trimmed }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            showToast(data.error || '重命名代理失败', 'error');
            return;
        }
        if (config.clients?.[client]) {
            config.clients[client].display_name = trimmed;
        }
        if (persistedConfig?.clients?.[client]) {
            persistedConfig.clients[client].display_name = trimmed;
        }
        render();
        showToast(`已将代理重命名为「${trimmed}」`, 'success');
    } catch (e) {
        showToast('重命名代理失败：网络错误', 'error');
    }
};

window.removeCustomClient = async function(client) {
    if (!isCustomClient(client)) return;
    if (!confirm(`确定删除代理节点「${clientDisplayName(client)} (${client})」吗？\n\n该代理组下的所有节点配置和密钥都会被移除，此操作不可撤销。`)) return;
    try {
        const res = await fetch('/v1/config/remove-client', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ client }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            showToast(data.error || '删除代理节点失败', 'error');
            return;
        }
        await loadConfig();
        const remaining = customClientNames();
        if (activeClient === client) {
            if (remaining.length) {
                switchTab(remaining[0]);
            } else {
                switchTab('code');
            }
        } else {
            render();
        }
        showToast(`已删除代理节点「${clientDisplayName(client)} (${client})」`, 'success');
    } catch (e) {
        showToast('删除代理节点失败：网络错误', 'error');
    }
};

// Built-in icon SVGs (14x14) styled identically to sidebar navigation icons.
const CLIENT_ICON_SVGS: Record<string, string> = {
    brain: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 8px; flex-shrink: 0;"><path d="M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z"></path><path d="M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z"></path><path d="M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4"></path><path d="M12 18v4"></path></svg>`,
    briefcase: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 8px; flex-shrink: 0;"><rect x="2" y="7" width="20" height="14" rx="2" ry="2"></rect><path d="M16 21V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v16"></path></svg>`,
    bot: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 8px; flex-shrink: 0;"><rect x="3" y="11" width="18" height="10" rx="2"></rect><circle cx="12" cy="5" r="2"></circle><path d="M12 7v4"></path><line x1="8" y1="16" x2="8" y2="16"></line><line x1="16" y1="16" x2="16" y2="16"></line></svg>`,
    zap: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 8px; flex-shrink: 0;"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon></svg>`,
    sparkles: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 8px; flex-shrink: 0;"><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"></path></svg>`,
    message: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 8px; flex-shrink: 0;"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>`,
    terminal: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 8px; flex-shrink: 0;"><polyline points="4 17 10 11 4 5"></polyline><line x1="12" y1="19" x2="20" y2="19"></line></svg>`,
    globe: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 8px; flex-shrink: 0;"><circle cx="12" cy="12" r="10"></circle><line x1="2" y1="12" x2="22" y2="12"></line><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path></svg>`,
    rocket: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 8px; flex-shrink: 0;"><path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"></path><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"></path></svg>`,
    shield: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 8px; flex-shrink: 0;"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>`,
    target: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 8px; flex-shrink: 0;"><circle cx="12" cy="12" r="10"></circle><circle cx="12" cy="12" r="6"></circle><circle cx="12" cy="12" r="2"></circle></svg>`,
    layers: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 8px; flex-shrink: 0;"><polygon points="12 2 2 7 12 12 22 7 12 2"></polygon><polyline points="2 17 12 22 22 17"></polyline><polyline points="2 12 12 17 22 12"></polyline></svg>`,
    gear: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right: 8px; flex-shrink: 0;"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>`
};

const ICON_FALLBACK_POOL = ['brain', 'briefcase', 'bot', 'zap', 'sparkles', 'message', 'terminal', 'globe', 'rocket', 'shield', 'target', 'layers'];

function getCustomClientIcon(client: string): string {
    const custom = config.clients?.[client]?.icon;
    if (custom) {
        if (CLIENT_ICON_SVGS[custom]) return CLIENT_ICON_SVGS[custom];
        return `<span style="display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;font-size:12px;margin-right:8px;flex-shrink:0;line-height:1;">${escapeHtml(custom)}</span>`;
    }

    const name = (clientDisplayName(client) || client).toLowerCase();
    const slug = (client || '').toLowerCase();
    const text = `${slug} ${name}`;

    if (/hindsight|mind|memory|thought|brain|think/.test(text)) return CLIENT_ICON_SVGS.brain;
    if (/work|buddy|workbuddy|job|office|corp|team/.test(text)) return CLIENT_ICON_SVGS.briefcase;
    if (/dify|agent|bot|robot|assistant|ai/.test(text)) return CLIENT_ICON_SVGS.bot;
    if (/cursor|zap|fast|speed|turbo|quick/.test(text)) return CLIENT_ICON_SVGS.zap;
    if (/cherry|spark|magic|star|creative|dream/.test(text)) return CLIENT_ICON_SVGS.sparkles;
    if (/chat|talk|dialog|message|nextchat|chatbox/.test(text)) return CLIENT_ICON_SVGS.message;
    if (/code|dev|terminal|cli|script|tool/.test(text)) return CLIENT_ICON_SVGS.terminal;
    if (/web|globe|net|api|online|portal/.test(text)) return CLIENT_ICON_SVGS.globe;
    if (/rocket|launch|boost|pilot/.test(text)) return CLIENT_ICON_SVGS.rocket;
    if (/guard|shield|safe|security|filter/.test(text)) return CLIENT_ICON_SVGS.shield;
    if (/target|aim|goal|task/.test(text)) return CLIENT_ICON_SVGS.target;
    if (/layer|stack|flow|pipe/.test(text)) return CLIENT_ICON_SVGS.layers;

    let hash = 0;
    for (let i = 0; i < slug.length; i++) {
        hash = (hash * 31 + slug.charCodeAt(i)) >>> 0;
    }
    const picked = ICON_FALLBACK_POOL[hash % ICON_FALLBACK_POOL.length];
    return CLIENT_ICON_SVGS[picked] || CLIENT_ICON_SVGS.gear;
}
(window as any).__getCustomClientIcon = getCustomClientIcon;

// Render the sidebar nav items for custom agent-node groups.
function renderCustomClientNav() {
    const container = document.getElementById('nav-custom-clients');
    if (!container) return;
    const names = customClientNames();
    if (!names.length) { container.innerHTML = ''; return; }
    container.innerHTML = names.map(name => `
        <a href="#${escapeHtml(name)}" class="nav-item nav-item-custom" onclick="switchTab('${escapeHtml(name)}')">
            ${getCustomClientIcon(name)}
            <span class="nav-item-name">${escapeHtml(clientDisplayName(name))}</span>
            <span class="nav-item-badge">自定义</span>
        </a>
    `).join('');
    const activeNav = container.querySelector(`.nav-item[href="#${activeClient}"]`);
    if (activeNav) activeNav.classList.add('active');
}

// Render the body of the custom-clients section: each custom group uses the
// same section-header + endpoints-grid layout as the built-in agents, so the
// visual treatment stays consistent across built-in and custom nodes.
function renderCustomClientSections() {
    const container = document.getElementById('custom-clients-container');
    if (!container) return;
    const names = customClientNames();
    const inDetail = selectedEndpoint && isCustomClient(selectedEndpoint.client);

    if (!names.length) {
        container.innerHTML = `
            <div class="empty-state">
                <p>还没有自定义代理节点。</p>
                <button class="btn" onclick="openClientCreateModal(event)">新建代理节点</button>
            </div>
        `;
        return;
    }

    let targetClient = inDetail ? selectedEndpoint.client : activeClient;
    if (!names.includes(targetClient)) {
        targetClient = names[0];
        activeClient = targetClient;
        history.replaceState(null, '', '#' + targetClient);
        document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
        document.querySelector(`.nav-item[href="#${targetClient}"]`)?.classList.add('active');
    }

    const client = targetClient;
    const eps = config.clients[client]?.endpoints || [];
    const protocol = config.clients[client]?.protocol || 'anthropic';
    const detailForThis = inDetail && selectedEndpoint.client === client;
    const header = `
        <div class="section-header custom-client-section-header" id="custom-client-block-${escapeHtml(client)}">
            <div>
                <h2>${escapeHtml(clientDisplayName(client))}</h2>
                <p>接入协议：${escapeHtml(protocolLabel(protocol))} · 路由标识 <code>/${escapeHtml(client)}/</code></p>
            </div>
            <div class="section-header-actions">
                <select class="custom-client-protocol-select" title="切换接入协议" onchange="setCustomClientProtocol('${escapeHtml(client)}', this.value)">
                    <option value="anthropic" ${protocol !== 'openai' ? 'selected' : ''}>Anthropic</option>
                    <option value="openai" ${protocol === 'openai' ? 'selected' : ''}>OpenAI 兼容</option>
                </select>
                <button
                    type="button"
                    class="btn copy-node-trigger"
                    style="${detailForThis ? 'display:none' : ''}"
                    onclick="openCopyNodeModalForClient('${escapeHtml(client)}')">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                    复制节点
                </button>
                <div class="add-node-dropdown" id="add-node-dropdown-${escapeHtml(client)}" style="${detailForThis ? 'display:none' : ''}">
                    <button type="button" class="btn add-node-trigger" aria-expanded="false" aria-haspopup="menu" onclick="toggleAddNodeMenu('${escapeHtml(client)}', event)">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
                        添加节点
                        <svg class="add-node-chevron" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
                    </button>
                    <div class="add-node-popover" role="menu" data-client="${escapeHtml(client)}"></div>
                </div>
                <button class="btn btn-sm" title="重命名此代理" onclick="renameCustomClient('${escapeHtml(client)}')" aria-label="重命名此代理">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>
                    重命名
                </button>
                <button class="btn btn-sm btn-danger" title="删除此代理节点" onclick="removeCustomClient('${escapeHtml(client)}')" aria-label="删除此代理节点">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                    删除代理节点
                </button>
            </div>
        </div>
    `;
    // Connection guide mirrors the built-in agents: show the base_url with
    // a copy button. Only render it in list view (hidden in detail mode).
    // Show a separate embedding base_url when the group has an embedding node.
    const showGuide = !detailForThis;
    const hasEmbedding = eps.some(ep => ep.purpose === 'embedding');
    const copyIcon = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
    const copyBtn = `<button type="button" class="code-snippet-copy" title="复制 URL" onclick="copyCodeSnippet(this)" aria-label="复制 URL">${copyIcon}</button>`;
    const preAttr = 'style="margin: 0; color: inherit; font-family: inherit; font-size: inherit; background: transparent; padding: 0; overflow-x: auto;"';
    const chatSnippet = `
        <div class="url-snippet code-snippet">
            <span class="url-snippet-label">大语言模型 base_url</span>
            <pre class="snippet-url" ${preAttr}>http://<span class="cfg-host">127.0.0.1</span>:<span class="cfg-port">8787</span>/${escapeHtml(client)}/</pre>
            ${copyBtn}
        </div>`;
    const embeddingSnippet = hasEmbedding ? `
        <div class="url-snippet code-snippet">
            <span class="url-snippet-label">向量模型 base_url</span>
            <pre class="snippet-url" ${preAttr}>http://<span class="cfg-host">127.0.0.1</span>:<span class="cfg-port">8787</span>/${escapeHtml(client)}/emb/embeddings</pre>
            ${copyBtn}
        </div>` : '';
    const guide = showGuide ? `
        <div class="usage-guide">
            <h3>🚀 如何连接此网关？</h3>
            <p>${escapeHtml(clientDisplayName(client))} 走 ${escapeHtml(protocolLabel(protocol))} 协议。把下面的地址填入客户端作为 API 入口：</p>
            <div style="display:flex; flex-direction:column; gap:8px; margin-top: 10px;">
                ${chatSnippet}
                ${embeddingSnippet}
            </div>
            <p style="font-size: 12px; margin-top: 8px; margin-bottom: 0; color: var(--text-secondary);">保存节点配置后即时生效。客户端若已连接，重启或重载后可见。${hasEmbedding ? '' : '尚未配置向量节点，向量模型路径暂不展示。'}</p>
        </div>
    ` : '';
    let body;
    const gridId = `${client}-endpoints`;
    if (detailForThis) {
        const ep = eps[selectedEndpoint.index];
        body = `<div id="${gridId}" class="node-groups">${ep ? createEndpointDetailHTML(client, selectedEndpoint.index, ep) : ''}</div>`;
    } else if (!eps.length) {
        body = guide + `
            <div id="${gridId}" class="node-groups">
                <div class="empty-state">
                    <p>${escapeHtml(clientDisplayName(client))} 尚未配置任何节点。</p>
                    <button class="btn" onclick="addEndpoint('${escapeHtml(client)}')">创建第一个节点</button>
                </div>
            </div>
        `;
    } else {
        body = guide + `<div id="${gridId}" class="node-groups">${createEndpointGroupsHTML(client, eps)}</div>`;
    }
    container.innerHTML = header + body;

    // Populate add-node popovers for the freshly rendered custom blocks.
    renderAddNodeMenus();
}

const ADD_NODE_OPTIONS = [
    {
        purpose: 'chat',
        title: '聊天模型',
        description: '配置普通对话与推理模型',
        icon: '<path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4z"></path>',
    },
    {
        purpose: 'vision_fallback',
        title: '视觉兜底',
        description: '为不支持图片的模型补充视觉理解',
        icon: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"></path><circle cx="12" cy="12" r="3"></circle>',
    },
    {
        purpose: 'web_search',
        title: '联网搜索',
        description: '接入实时搜索提供商',
        icon: '<circle cx="11" cy="11" r="7"></circle><line x1="20" y1="20" x2="16.65" y2="16.65"></line>',
    },
    {
        purpose: 'embedding',
        title: '向量模型',
        description: '配置 OpenAI 兼容 Embeddings 接口',
        icon: '<circle cx="5" cy="12" r="2"></circle><circle cx="12" cy="5" r="2"></circle><circle cx="19" cy="12" r="2"></circle><circle cx="12" cy="19" r="2"></circle><path d="M6.5 10.5l4-4M13.5 6.5l4 4M17.5 13.5l-4 4M10.5 17.5l-4-4"></path>',
    },
    ...MEDIA_ENDPOINT_PURPOSES,
];

function createAddNodeOptionsHTML(client) {
    return ADD_NODE_OPTIONS.map(option => `
        <button type="button" class="add-node-option" role="menuitem"
            onclick="addNodeByPurpose('${client}', '${option.purpose}')">
            <span class="add-node-option-icon" aria-hidden="true">
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
                    ${option.icon}
                </svg>
            </span>
            <span class="add-node-option-copy">
                <span class="add-node-option-title">${option.title}</span>
                <span class="add-node-option-description">${option.description}</span>
            </span>
        </button>
    `).join('');
}

function renderAddNodeMenus() {
    document.querySelectorAll('.add-node-popover[data-client]').forEach(popover => {
        popover.innerHTML = createAddNodeOptionsHTML(popover.dataset.client);
    });
}

function currentProxyFormValue() {
    return {
        enabled: Boolean(document.getElementById('proxy-enabled')?.checked),
        protocol: document.getElementById('proxy-protocol')?.value || 'http',
        host: document.getElementById('proxy-host')?.value.trim() || '127.0.0.1',
        port: Number(document.getElementById('proxy-port')?.value) || 7897,
        username: document.getElementById('proxy-username')?.value || '',
        password: document.getElementById('proxy-password')?.value || '',
    };
}

window.loadProxyConfig = async function() {
    try {
        const res = await fetch('/v1/config/proxy');
        const proxy = await res.json();
        if (!res.ok) throw new Error(proxy?.error?.message || `加载失败 (${res.status})`);
        document.getElementById('proxy-enabled').checked = proxy.enabled !== false;
        document.getElementById('proxy-protocol').value = proxy.protocol || 'http';
        document.getElementById('proxy-host').value = proxy.host || '127.0.0.1';
        document.getElementById('proxy-port').value = Number(proxy.port) || 7897;
        document.getElementById('proxy-username').value = proxy.username || '';
        document.getElementById('proxy-password').value = proxy.password || '';
        config.server ||= {};
        config.server.proxy = proxy;
        renderProxyEndpointsList();
    } catch (error) {
        showToast(`加载代理配置失败：${error.message || error}`, 'error');
    }
};

window.saveProxyConfig = async function(event) {
    event?.preventDefault();
    const submit = event?.submitter || document.querySelector('#proxy-config-form button[type="submit"]');
    const original = submit?.textContent || '';
    if (submit) {
        submit.disabled = true;
        submit.textContent = '保存中...';
    }
    try {
        const res = await fetch('/v1/config/proxy', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(currentProxyFormValue()),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.success === false) {
            throw new Error(data?.error?.message || data?.error || `保存失败 (${res.status})`);
        }
        config.server ||= {};
        config.server.proxy = data.proxy;
        renderProxyEndpointsList();
        showToast('代理配置已保存并即时生效', 'success');
    } catch (error) {
        showToast(`保存代理配置失败：${error.message || error}`, 'error');
    } finally {
        if (submit) {
            submit.disabled = false;
            submit.textContent = original;
        }
    }
};

window.testProxyConnection = async function() {
    const resultCard = document.getElementById('proxy-test-result');
    const content = document.getElementById('proxy-test-content');
    if (resultCard) resultCard.style.display = 'block';
    if (content) content.innerHTML = '<span style="color:var(--text-secondary)">正在通过当前表单代理测试 https://api.openai.com ...</span>';
    try {
        const res = await fetch('/v1/config/proxy/test', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                proxy: currentProxyFormValue(),
                target_url: 'https://api.openai.com',
            }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            throw new Error(data?.error?.message || data?.error || '代理连接失败');
        }
        if (content) {
            content.innerHTML = `<span style="color:#10b981;font-weight:600">连接成功</span>
                <span style="margin-left:12px;color:var(--text-secondary)">HTTP ${Number(data.status) || 0} · ${Number(data.latency_ms) || 0} ms</span>`;
        }
    } catch (error) {
        if (content) content.innerHTML = `<span style="color:#ef4444;font-weight:600">连接失败：</span>${escapeHtml(error.message || String(error))}`;
    }
};

window.renderProxyEndpointsList = function() {
    const container = document.getElementById('proxy-endpoints-list');
    if (!container) return;
    const globalProxy = config.server?.proxy || currentProxyFormValue();
    const globalEnabled = globalProxy.enabled !== false;
    const globalLabel = globalEnabled
        ? `${String(globalProxy.protocol || 'http').toUpperCase()}://${globalProxy.host || '127.0.0.1'}:${globalProxy.port || 7897}`
        : '已关闭';
    const items = Object.entries(config.clients || {}).flatMap(([client, body]) =>
        (body?.endpoints || []).map(endpoint => {
            const mode = String(endpoint.proxy_mode || 'global');
            const legacyProxy = typeof endpoint.proxy === 'string' ? endpoint.proxy : '';
            const isDirect = mode === 'disabled' || endpoint.proxy === '';
            const isCustom = (mode === 'custom' && endpoint.proxy_url) || Boolean(legacyProxy);
            const effectiveType = isDirect ? 'direct'
                : isCustom ? 'custom'
                : (globalEnabled ? 'global' : 'direct');
            const effectiveText = effectiveType === 'direct' ? '直连'
                : effectiveType === 'custom' ? `自定义 · ${endpoint.proxy_url || legacyProxy}`
                : '全局代理';
            let host = '';
            try { host = endpoint.base_url ? new URL(endpoint.base_url).host : (endpoint.type === 'codex-subscription' ? 'chatgpt.com' : endpoint.type === 'antigravity' ? 'cloudcode-pa.googleapis.com' : '—'); } catch { host = endpoint.base_url || '—'; }
            const action = (effectiveType === 'direct')
                ? `<button class="btn btn-xs" data-proxy-client="${client}" data-proxy-index="${(body.endpoints.indexOf(endpoint))}" onclick="setEndpointProxyMode(this, 'global')">恢复全局</button>`
                : `<button class="btn btn-xs btn-danger" data-proxy-client="${client}" data-proxy-index="${(body.endpoints.indexOf(endpoint))}" onclick="setEndpointProxyMode(this, 'disabled')">直连</button>`;
            return {
                effectiveType,
                html: `<tr>
                <td style="padding:9px 10px;border-bottom:1px solid var(--border-color)">${escapeHtml(client)}</td>
                <td style="padding:9px 10px;border-bottom:1px solid var(--border-color)">${escapeHtml(endpoint.name || endpoint.id || '未命名节点')}</td>
                <td style="padding:9px 10px;border-bottom:1px solid var(--border-color);font-family:var(--font-mono);font-size:12px;color:var(--text-secondary)">${escapeHtml(host)}</td>
                <td style="padding:9px 10px;border-bottom:1px solid var(--border-color);font-size:12px">${escapeHtml(effectiveText)}</td>
                <td style="padding:9px 10px;border-bottom:1px solid var(--border-color)">${action}</td>
            </tr>`
            };
        }),
    );
    const globalCount = items.filter(i => i.effectiveType === 'global').length;
    const directCount = items.filter(i => i.effectiveType === 'direct').length;
    const customCount = items.filter(i => i.effectiveType === 'custom').length;
    const summaryParts = [
        `${globalCount} 个走全局`,
        customCount > 0 ? `${customCount} 个自定义` : null,
        `${directCount} 个直连`
    ].filter(Boolean).join('、');
    container.innerHTML = items.length
        ? `<div style="font-size:12px;color:var(--text-secondary);margin-bottom:8px">全局代理：${escapeHtml(globalLabel)} · 共 ${items.length} 个节点（${summaryParts}）</div><div style="overflow:auto"><table style="width:100%;border-collapse:collapse;font-size:13px">
            <thead><tr><th style="text-align:left;padding:8px 10px">客户端</th><th style="text-align:left;padding:8px 10px">节点</th><th style="text-align:left;padding:8px 10px">上游域名</th><th style="text-align:left;padding:8px 10px">生效方式</th><th style="text-align:left;padding:8px 10px">操作</th></tr></thead>
            <tbody>${items.map(i => i.html).join('')}</tbody>
          </table></div>`
        : '<div style="color:var(--text-secondary);font-size:13px">暂无节点</div>';
};

window.setEndpointProxyMode = async function(btn, mode) {
    const client = btn.dataset.proxyClient;
    const index = Number(btn.dataset.proxyIndex);
    const ep = config.clients?.[client]?.endpoints?.[index];
    if (!ep) return;
    const original = btn.textContent;
    btn.disabled = true;
    btn.textContent = '...';
    try {
        if (mode === 'disabled') {
            ep.proxy_mode = 'disabled';
            delete ep.proxy_url;
        } else {
            delete ep.proxy_mode;
            delete ep.proxy_url;
        }
        const saved = await saveConfig({
            button: btn,
            client,
            scope: 'proxy',
            endpoint: endpointSelection(client, index),
        });
        if (!saved) {
            btn.textContent = original;
            btn.disabled = false;
            return;
        }
        renderProxyEndpointsList();
        showToast(mode === 'disabled' ? '该节点已切换为直连' : '该节点已恢复全局代理', 'success');
    } catch (e) {
        showToast('切换代理模式失败：' + (e.message || e), 'error');
        btn.textContent = original;
        btn.disabled = false;
    }
};

function formatUsageNumber(value) {
    return new Intl.NumberFormat('zh-CN').format(Number(value) || 0);
}

function renderAnalyticsChart(points) {
    const container = document.getElementById('analytics-chart-container');
    if (!container) return;
    if (!Array.isArray(points) || points.length === 0) {
        container.innerHTML = '<div style="color:var(--text-secondary);font-size:13px">暂无 Token 数据</div>';
        return;
    }
    const width = 960;
    const height = 240;
    const padding = { left: 54, right: 18, top: 18, bottom: 42 };
    const chartWidth = width - padding.left - padding.right;
    const chartHeight = height - padding.top - padding.bottom;
    const maxValue = Math.max(1, ...points.map(point => Number(point.total_tokens) || 0));
    const step = chartWidth / Math.max(1, points.length);
    const barWidth = Math.max(3, Math.min(28, step * 0.64));
    const bars = points.map((point, index) => {
        const value = Number(point.total_tokens) || 0;
        const barHeight = value / maxValue * chartHeight;
        const x = padding.left + index * step + (step - barWidth) / 2;
        const y = padding.top + chartHeight - barHeight;
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${barHeight.toFixed(1)}" rx="3" fill="#3b82f6">
            <title>${escapeHtml(point.time_key)} · ${formatUsageNumber(value)} Token</title>
        </rect>`;
    }).join('');
    const labelEvery = Math.max(1, Math.ceil(points.length / 8));
    const labels = points.map((point, index) => {
        if (index % labelEvery !== 0 && index !== points.length - 1) return '';
        const x = padding.left + index * step + step / 2;
        const label = String(point.time_key || '').replace(/^\d{4}-/, '');
        return `<text x="${x.toFixed(1)}" y="${height - 14}" text-anchor="middle" fill="currentColor" opacity=".62" font-size="10">${escapeHtml(label)}</text>`;
    }).join('');
    container.innerHTML = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Token 消耗趋势图" style="width:100%;height:auto;min-height:220px">
        <line x1="${padding.left}" y1="${padding.top + chartHeight}" x2="${width - padding.right}" y2="${padding.top + chartHeight}" stroke="currentColor" opacity=".16"/>
        <text x="8" y="${padding.top + 10}" fill="currentColor" opacity=".62" font-size="11">${formatUsageNumber(maxValue)}</text>
        ${bars}${labels}
    </svg>`;
}

const ANALYTICS_PURPOSE_LABELS = {
    chat: '聊天',
    embedding: '向量',
    image_generation: '图像生成',
    video_generation: '视频生成',
    audio_tts: '语音',
    tts: '语音',
    vision_fallback: '视觉兜底',
    web_search: '联网搜索',
};

function renderAnalyticsBreakdownTable(containerId, rows, nameKey, nameLabel, purposeCol = false) {
    const container = document.getElementById(containerId);
    if (!container) return;
    if (!Array.isArray(rows) || rows.length === 0) {
        container.innerHTML = '<div style="color:var(--text-secondary);font-size:13px">暂无数据</div>';
        return;
    }
    const heads = purposeCol
        ? `<th style="text-align:left;padding:8px 10px">${escapeHtml(nameLabel)}</th><th style="text-align:left;padding:8px 10px">类型</th><th style="text-align:right;padding:8px 10px">请求数</th><th style="text-align:right;padding:8px 10px">输入</th><th style="text-align:right;padding:8px 10px">输出</th><th style="text-align:right;padding:8px 10px">Token</th><th style="text-align:right;padding:8px 10px">花费</th>`
        : `<th style="text-align:left;padding:8px 10px">${escapeHtml(nameLabel)}</th><th style="text-align:right;padding:8px 10px">请求数</th><th style="text-align:right;padding:8px 10px">输入</th><th style="text-align:right;padding:8px 10px">输出</th><th style="text-align:right;padding:8px 10px">Token</th><th style="text-align:right;padding:8px 10px">花费</th>`;
    const body = rows.map(row => {
        const rawName = row[nameKey] || '其他';
        const name = escapeHtml(nameKey === 'purpose' ? (ANALYTICS_PURPOSE_LABELS[rawName] || rawName) : rawName);
        const purposeCell = purposeCol
            ? `<td style="padding:9px 10px;border-top:1px solid var(--border-color)">${escapeHtml(ANALYTICS_PURPOSE_LABELS[row.purpose] || row.purpose || '-')}</td>`
            : '';
        return `<tr>
            <td style="padding:9px 10px;border-top:1px solid var(--border-color)">${name}</td>
            ${purposeCell}
            <td style="padding:9px 10px;border-top:1px solid var(--border-color);text-align:right">${formatUsageNumber(row.requests)}</td>
            <td style="padding:9px 10px;border-top:1px solid var(--border-color);text-align:right">${formatUsageNumber(row.prompt_tokens)}</td>
            <td style="padding:9px 10px;border-top:1px solid var(--border-color);text-align:right">${formatUsageNumber(row.completion_tokens)}</td>
            <td style="padding:9px 10px;border-top:1px solid var(--border-color);text-align:right">${formatUsageNumber(row.total_tokens)}</td>
        <td style="padding:9px 10px;border-top:1px solid var(--border-color);text-align:right">${row.cost_usd ? `${row.native_currency === 'cny' ? '¥' : '$'}${Number(row.cost_usd).toFixed(4)}` : '-'}</td>
        </tr>`;
    }).join('');
    container.innerHTML = `<div style="overflow:auto"><table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead><tr>${heads}</tr></thead>
        <tbody>${body}</tbody>
    </table></div>`;
}

function renderAnalyticsBreakdown(rows) {
    renderAnalyticsBreakdownTable('analytics-breakdown-container', rows, 'purpose', '节点类型');
}

function renderAnalyticsClientBreakdown(rows) {
    renderAnalyticsBreakdownTable('analytics-client-breakdown-container', rows, 'client', '客户端');
}

function renderAnalyticsEndpointBreakdown(rows) {
    renderAnalyticsBreakdownTable('analytics-endpoint-breakdown-container', rows, 'endpoint_name', '节点', true);
}

function renderAnalyticsModelBreakdown(rows) {
    renderAnalyticsBreakdownTable('analytics-model-breakdown-container', rows, 'model', '模型', true);
}

function renderAnalyticsDetailBreakdown(rows) {
    const container = document.getElementById('analytics-detail-breakdown-container');
    if (!container) return;
    if (!Array.isArray(rows) || rows.length === 0) {
        container.innerHTML = '<div style="color:var(--text-secondary);font-size:13px">暂无数据</div>';
        return;
    }
    const heads = '<th style="text-align:left;padding:8px 10px">客户端</th>'
        + '<th style="text-align:left;padding:8px 10px">节点</th>'
        + '<th style="text-align:left;padding:8px 10px">类型</th>'
        + '<th style="text-align:left;padding:8px 10px">模型</th>'
        + '<th style="text-align:right;padding:8px 10px">请求数</th>'
        + '<th style="text-align:right;padding:8px 10px">输入</th>'
        + '<th style="text-align:right;padding:8px 10px">输出</th>'
        + '<th style="text-align:right;padding:8px 10px">Token</th>' + '<th style="text-align:right;padding:8px 10px">花费</th>'
    const body = rows.map(row => `<tr>
        <td style="padding:9px 10px;border-top:1px solid var(--border-color)">${escapeHtml(row.client || '-')}</td>
        <td style="padding:9px 10px;border-top:1px solid var(--border-color)">${escapeHtml(row.endpoint_name || '-')}</td>
        <td style="padding:9px 10px;border-top:1px solid var(--border-color)">${escapeHtml(ANALYTICS_PURPOSE_LABELS[row.purpose] || row.purpose || '-')}</td>
        <td style="padding:9px 10px;border-top:1px solid var(--border-color)">${escapeHtml(row.model || '-')}</td>
        <td style="padding:9px 10px;border-top:1px solid var(--border-color);text-align:right">${formatUsageNumber(row.requests)}</td>
        <td style="padding:9px 10px;border-top:1px solid var(--border-color);text-align:right">${formatUsageNumber(row.prompt_tokens)}</td>
        <td style="padding:9px 10px;border-top:1px solid var(--border-color);text-align:right">${formatUsageNumber(row.completion_tokens)}</td>
        <td style="padding:9px 10px;border-top:1px solid var(--border-color);text-align:right">${formatUsageNumber(row.total_tokens)}</td>
        ${row.cost_usd ? `<td style="padding:9px 10px;border-top:1px solid var(--border-color);text-align:right">${row.native_currency === 'cny' ? '¥' : '$'}${Number(row.cost_usd).toFixed(4)}</td>` : '<td style="padding:9px 10px;border-top:1px solid var(--border-color);text-align:right;color:var(--text-secondary)">-</td>'}
    </tr>`).join('');
    container.innerHTML = `<div style="overflow:auto;max-height:420px"><table style="width:100%;border-collapse:collapse;font-size:13px">
        <thead><tr>${heads}</tr></thead>
        <tbody>${body}</tbody>
    </table></div>`;
}

function updateAnalyticsClientOptions(rows, selectedValue) {
    const sel = document.getElementById('analytics-client');
    if (!sel) return;
    const known = Object.keys(config?.clients || {});
    const seen = new Set(rows.map(r => r.client).filter(Boolean));
    const clients = Array.from(new Set([...known, ...seen])).sort();
    const cur = selectedValue || sel.value || 'all';
    sel.innerHTML = '<option value="all"' + (cur === 'all' ? ' selected' : '') + '>全部客户端</option>'
        + clients.map(c => `<option value="${escapeHtml(c)}"${cur === c ? ' selected' : ''}>${escapeHtml(c)}</option>`).join('');
}

window.loadAnalyticsData = async function() {
    const params = new URLSearchParams({
        granularity: document.getElementById('analytics-granularity')?.value || 'hour',
        range: document.getElementById('analytics-range')?.value || '24h',
        purpose: document.getElementById('analytics-purpose')?.value || 'all',
        client: document.getElementById('analytics-client')?.value || 'all',
    });
    try {
        const res = await fetch(`/v1/analytics/token-usage?${params.toString()}`);
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error?.message || `加载失败 (${res.status})`);
        const summary = data.summary || {};
        document.getElementById('stat-total-tokens').textContent = formatUsageNumber(summary.total_tokens);
        document.getElementById('stat-prompt-tokens').textContent = formatUsageNumber(summary.prompt_tokens);
        document.getElementById('stat-completion-tokens').textContent = formatUsageNumber(summary.completion_tokens);
        document.getElementById('stat-total-requests').textContent = formatUsageNumber(summary.total_requests);
        document.getElementById('stat-cost-usd').textContent = '$' + Number(summary.cost_usd || 0).toFixed(4);
        document.getElementById('stat-cost-cny').textContent = '¥' + Number(summary.cost_cny_equivalent || 0).toFixed(2);
        const fxInfo = data.fx || {};
        const fxSub = fxInfo.source === 'api' ? `Rate $${fxInfo.usd_to_cny?.toFixed(2)} - updated ${new Date(fxInfo.updated_at || 0).toLocaleTimeString('zh-CN', {hour:'2-digit',minute:'2-digit'})}` : (fxInfo.source === 'cached' ? `Rate $${fxInfo.usd_to_cny?.toFixed(2)} (cached)` : 'Rate 7.25 (default)');
        const usdSub = document.getElementById('stat-cost-usd-sub');
        const cnySub = document.getElementById('stat-cost-cny-sub');
        if (usdSub) usdSub.textContent = fxSub;
        if (cnySub) cnySub.textContent = fxSub;
        renderAnalyticsChart(data.timeline || []);
        renderAnalyticsBreakdown(data.purpose_breakdown || []);
        renderAnalyticsClientBreakdown(data.client_breakdown || []);
        renderAnalyticsEndpointBreakdown(data.endpoint_breakdown || []);
        renderAnalyticsModelBreakdown(data.model_breakdown || []);
        renderAnalyticsDetailBreakdown(data.detail_breakdown || []);
        updateAnalyticsClientOptions(data.client_breakdown || [], params.get('client'));
    } catch (error) {
        renderAnalyticsChart([]);
        renderAnalyticsBreakdown([]);
        renderAnalyticsClientBreakdown([]);
        renderAnalyticsEndpointBreakdown([]);
        renderAnalyticsModelBreakdown([]);
        renderAnalyticsDetailBreakdown([]);
        showToast(`加载用量统计失败：${error.message || error}`, 'error');
    }
};;

// --- Analytics tab switching ---
window.switchAnalyticsTab = function(tabId, btn) {
    document.querySelectorAll('.analytics-tab-btn').forEach(b => b.classList.remove('active'));
    if (btn) btn.classList.add('active');
    document.querySelectorAll('.analytics-tab-panel').forEach(p => {
        p.style.display = 'none';
        p.classList.remove('active');
    });
    const panelMap = {
        'breakdown': 'analytics-breakdown-container',
        'client': 'analytics-client-breakdown-container',
        'endpoint': 'analytics-endpoint-breakdown-container',
        'model': 'analytics-model-breakdown-container',
        'detail': 'analytics-detail-breakdown-container',
    };
    const panelId = panelMap[tabId] || ('analytics-' + tabId + '-breakdown-container');
    const panel = document.getElementById(panelId);
    if (panel) {
        panel.style.display = 'block';
        panel.classList.add('active');
    }
};

// --- Pricing table ---
window.togglePricingTable = function() {
    const container = document.getElementById('pricing-table-container');
    const icon = document.getElementById('pricing-toggle-icon');
    if (!container) return;
    if (container.style.display === 'none') {
        container.style.display = 'block';
        if (icon) icon.textContent = '收起 ▲';
        loadPricingTable();
    } else {
        container.style.display = 'none';
        if (icon) icon.textContent = '展开 ▼';
    }
};

async function loadPricingTable() {
    try {
        const res = await fetch('/v1/analytics/pricing?configured_only=1');
        if (!res.ok) throw new Error('Failed to load pricing');
        const data = await res.json();
        const models = data.models || [];
        if (models.length === 0) {
            document.getElementById('pricing-table-container').innerHTML = '<div style="color:var(--text-secondary);font-size:13px;padding:8px">暂无价格数据</div>';
            return;
        }
        const rows = models.map(m => {
            const cur = m.currency === 'cny' ? '¥' : (m.currency === 'usd' ? '$' : '');
            const sourceLabel = { custom: '自定义', vendored: '内置CN', litellm: 'litellm', default: '默认' }[m.source] || m.source;
            return '<tr>' +
                '<td>' + escapeHtml(m.model) + '</td>' +
                '<td>' + escapeHtml(m.vendor || '-') + '</td>' +
                '<td>' + cur + m.prompt.toFixed(2) + '</td>' +
                '<td>' + cur + m.completion.toFixed(2) + '</td>' +
                (m.cache_creation > 0 ? '<td>' + cur + m.cache_creation.toFixed(2) + '</td>' : '<td style="color:var(--text-secondary)">-</td>') +
                (m.cache_read > 0 ? '<td>' + cur + m.cache_read.toFixed(2) + '</td>' : '<td style="color:var(--text-secondary)">-</td>') +
                '<td>' + escapeHtml(m.currency || '?') + '</td>' +
                '<td style="color:var(--text-secondary)">' + sourceLabel + '</td>' +
                '</tr>';
        }).join('');
        document.getElementById('pricing-table-container').innerHTML =
            '<div style="overflow:auto"><table>' +
            '<thead><tr><th>模型</th><th>厂商</th><th>输入/1M</th><th>输出/1M</th><th>缓存写入/1M</th><th>缓存读取/1M</th><th>币种</th><th>来源</th></tr></thead>' +
            '<tbody>' + rows + '</tbody>' +
            '</table></div>' +
            (data.stale ? '<div style="font-size:11px;color:var(--text-secondary);margin-top:8px">⚠ 价格缓存已过期（>7天），正在尝试刷新</div>' : '') +
            (data.vendored_version ? '<div style="font-size:11px;color:var(--text-secondary);margin-top:4px">内置CN价格表版本: ' + data.vendored_version + '</div>' : '');
    } catch (e) {
        document.getElementById('pricing-table-container').innerHTML = '<div style="color:var(--text-secondary);font-size:13px;padding:8px">加载价格表失败: ' + escapeHtml(e.message) + '</div>';
    }
}


async function loadDefaultTemplate() {
    if (!confirm('这会覆盖你当前的所有配置，确定要恢复默认模板吗？')) return;
    const previousConfig = config;
    const createTemplateEndpoint = () => ({
        id: `ep_${crypto.randomUUID()}`,
        name: "volcengine-anthropic",
        type: "anthropic",
        base_url: "https://ark.cn-beijing.volces.com/api/plan/v1",
        api_key: "env:ARK_API_KEY",
        model_mapping: {
            "glm-5.2": "glm-5.2",
            "minimax-m3": "minimax-m3",
            "deepseek-v4-pro": "deepseek-v4-pro",
            "claude-opus-4-8": "glm-5.2",
            "claude-fable": "glm-5.2",
            "fable": "glm-5.2",
            "claude-haiku-4-0": "glm-5.2",
            "claude-haiku": "glm-5.2",
            "haiku": "glm-5.2",
            "claude-opus-4-7": "minimax-m3",
            "claude-opus": "minimax-m3",
            "opus": "minimax-m3",
            "claude-sonnet-4-5": "deepseek-v4-pro",
            "claude-sonnet": "deepseek-v4-pro",
            "sonnet": "deepseek-v4-pro"
        }
    });
    const codeEndpoint = createTemplateEndpoint();
    const desktopEndpoint = {
        ...createTemplateEndpoint(),
        is_default: true,
        expose_models: true
    };
    config = {
        server: { host: "127.0.0.1", port: 8787 },
        clients: {
            code: {
                endpoints: [{ ...codeEndpoint, is_default: true }],
                model_slots: {
                    opus: "minimax-m3",
                    sonnet: "glm-5.2",
                    haiku: "deepseek-v4-pro",
                    fable: "deepseek-v4-pro"
                }
            },
            desktop: { endpoints: [desktopEndpoint] },
            codex: { endpoints: [] },
            deeptutor: { endpoints: [] }
        }
    };
    render();
    const saved = await saveConfig({ scope: 'template' });
    if (!saved) {
        config = previousConfig;
        render();
    }
}

// Merge fetched clients onto the local model, preserving the four built-in
// groups and any custom agent-node groups the user created.
function mergeFetchedClients(data) {
    const fetched = (data && data.clients) ? data.clients : {};
    const merged = {
        code: fetched.code || { endpoints: [], model_slots: {} },
        desktop: fetched.desktop || { endpoints: [] },
        codex: fetched.codex || { endpoints: [] },
        deeptutor: fetched.deeptutor || { endpoints: [] },
    };
    for (const [name, body] of Object.entries(fetched)) {
        if (!BUILTIN_CLIENTS.includes(name)) merged[name] = body || { endpoints: [] };
    }
    return merged;
}

// Reload the public config from the gateway and re-render.
async function loadConfig(preserveEndpointId = '') {
    const preserveClient = selectedEndpoint?.client || '';
    const drafts = collectEndpointDrafts(persistedConfig, config);
    try {
        const res = await fetch('/v1/config');
        if (res.ok) {
            const data = await res.json();
            if (data && data.clients) {
                const fetchedConfig = {
                    ...persistedConfig,
                    ...data,
                    clients: mergeFetchedClients(data),
                };
                persistedConfig = structuredClone(fetchedConfig);
                config = applyEndpointDrafts(fetchedConfig, drafts);
                if (data?.codex_model_catalog?.path_posix) {
                    codexModelCatalogPath = data.codex_model_catalog.path_posix;
                } else if (data?.codex_model_catalog?.path) {
                    codexModelCatalogPath = String(data.codex_model_catalog.path).replaceAll('\\', '/');
                }
            }
        }
    } catch (e) {
        console.warn('加载配置失败。');
    }
    if (preserveEndpointId && preserveClient) {
        const index = (config.clients?.[preserveClient]?.endpoints || [])
            .findIndex(endpoint => endpoint.id === preserveEndpointId);
        selectedEndpoint = index >= 0
            ? { client: preserveClient, index }
            : null;
    }
    render();
}

async function init() {
    try {
        const res = await fetch('/v1/config');
        if (res.ok) {
            const data = await res.json();
            if (data && data.clients) {
                config = {
                    ...config,
                    ...data,
                    clients: mergeFetchedClients(data),
                };
                persistedConfig = structuredClone(config);
            }
            if (data?.codex_model_catalog?.path_posix) {
                codexModelCatalogPath = data.codex_model_catalog.path_posix;
            } else if (data?.codex_model_catalog?.path) {
                codexModelCatalogPath = String(data.codex_model_catalog.path).replaceAll('\\', '/');
            }
        }
    } catch (e) {
        console.warn('加载初始配置失败，使用默认配置。');
    }
    await loadSyncStatus();
    const initialHash = window.location.hash.replace('#', '');
    const cleanInitialTab = initialHash ? initialHash.split('?')[0].split('/')[0] : '';
    if (cleanInitialTab && (cleanInitialTab !== 'code' || isCustomClient(cleanInitialTab))) {
        switchTab(cleanInitialTab);
    } else {
        render();
    }
}

function setDatePreset(preset) {
    const startInput = document.getElementById('sync-start-date');
    const endInput = document.getElementById('sync-end-date');
    const now = new Date();
    const formatDate = (d) => d.toISOString().slice(0, 10);

    if (preset === 'today') {
        startInput.value = formatDate(now);
        endInput.value = formatDate(now);
    } else if (preset === '7days') {
        const d = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        startInput.value = formatDate(d);
        endInput.value = formatDate(now);
    } else if (preset === '30days') {
        const d = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        startInput.value = formatDate(d);
        endInput.value = formatDate(now);
    } else if (preset === 'all') {
        startInput.value = '';
        endInput.value = '';
    }
}

function setSummaryMode(mode) {
    const hiddenVal = document.getElementById('sync-summary-mode-val');
    if (hiddenVal) hiddenVal.value = mode;

    const ruleCard = document.getElementById('card-mode-rule');
    const llmCard = document.getElementById('card-mode-llm');
    const container = document.getElementById('summary-model-container');

    if (mode === 'llm') {
        if (ruleCard) ruleCard.classList.remove('active');
        if (llmCard) llmCard.classList.add('active');
        if (container) container.style.display = 'block';
    } else {
        if (ruleCard) ruleCard.classList.add('active');
        if (llmCard) llmCard.classList.remove('active');
        if (container) container.style.display = 'none';
    }
}


// ---- Skills library state ----
// ===== Skills: nav collapsible =====
window.toggleNavGroup = function(groupId, event) {
    if (event) event.stopPropagation();
    const g = document.getElementById(groupId);
    if (g) g.classList.toggle('open');
};

// ===== Skills: unify to central =====
window.unifySkillToCentral = async function(skillName) {
    const name = String(skillName || '').trim();
    if (!name) return false;
    const call = (overwrite) => fetch('/v1/skills/unify', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ skill: name, overwrite })
    }).then(r => r.json());
    let data = await call(false);
    if (data.needsConfirm) {
        const ok = await showSkillConfirmModal(
            '统一到中央目录',
            '中央目录已存在「' + name + '」。确认用其他目录的内容<strong>覆盖</strong>中央目录，并把其他目录软链到中央？'
        );
        if (!ok) return false;
        data = await call(true);
    }
    if (!data.success) { showToast('统一失败: ' + (data.error || ''), 'danger'); return false; }
    await refreshSkillsLibrary(true);
    showToast('已统一 ' + name + ' 到中央目录', 'success');
    return true;
};

window.unifyAllSkills = async function() {
    const ok = await showSkillConfirmModal(
        '一键统一',
        '把所有"未统一到中央"的 skill 复制到中央目录 <code>~/.agents/skills/</code>，并把其他目录软链到中央？仅处理中央目录缺失的 skill。'
    );
    if (!ok) return;
    try {
        const res = await fetch('/v1/skills/unify-all', { method: 'POST' });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '失败');
        const done = (data.results || []).filter(r => r.unified).length;
        const failed = (data.results || []).filter(r => r.error).length;
        await refreshSkillsLibrary(true);
        showToast('统一完成：成功 ' + done + (failed ? (' / 失败 ' + failed) : ''), failed ? 'danger' : 'success');
    } catch (err) {
        showToast('一键统一失败: ' + err.message, 'danger');
    }
};

// ===== Skills: consolidate + dispatch =====
function renderConsolidateTargets() {
    const container = document.getElementById('consolidate-targets-container');
    if (!container) return;
    const customNames = typeof customClientNames === 'function' ? customClientNames() : [];
    const prevChecked: Record<string, boolean> = {};
    for (const c of customNames) {
        const el = document.getElementById(`consolidate-custom-${c}`) as HTMLInputElement | null;
        if (el) prevChecked[c] = el.checked;
    }
    const claudeEl = document.getElementById('consolidate-claude') as HTMLInputElement | null;
    const agEl = document.getElementById('consolidate-antigravity') as HTMLInputElement | null;
    const cpEl = document.getElementById('consolidate-3p') as HTMLInputElement | null;
    const isClaude = claudeEl ? claudeEl.checked : true;
    const isAg = agEl ? agEl.checked : true;
    const is3p = cpEl ? cpEl.checked : false;

    let html = `
        <label><input type="checkbox" id="consolidate-claude" ${isClaude ? 'checked' : ''} /> Claude Code</label>
        <label><input type="checkbox" id="consolidate-antigravity" ${isAg ? 'checked' : ''} /> Antigravity</label>
        <label><input type="checkbox" id="consolidate-3p" ${is3p ? 'checked' : ''} /> Claude Desktop 3P</label>
    `;
    for (const c of customNames) {
        const isChecked = prevChecked[c] !== undefined ? prevChecked[c] : true;
        html += `<label><input type="checkbox" id="consolidate-custom-${escapeHtml(c)}" ${isChecked ? 'checked' : ''} /> ${escapeHtml(clientDisplayName(c))}</label>`;
    }
    container.innerHTML = html;
}

window.runConsolidate = async function() {
    const targets: Record<string, boolean> = {
        claude: Boolean((document.getElementById('consolidate-claude') as HTMLInputElement)?.checked),
        antigravity: Boolean((document.getElementById('consolidate-antigravity') as HTMLInputElement)?.checked),
        claudeDesktop3p: Boolean((document.getElementById('consolidate-3p') as HTMLInputElement)?.checked),
    };
    const customNames = typeof customClientNames === 'function' ? customClientNames() : [];
    for (const c of customNames) {
        const el = document.getElementById(`consolidate-custom-${c}`) as HTMLInputElement | null;
        if (el) {
            targets[c] = el.checked;
        }
    }
    const selectedTargets = Object.entries(targets).filter(([, v]) => v);
    if (selectedTargets.length === 0) {
        showToast('请至少选择一个客户端目录', 'error');
        return;
    }
    const clientNames = selectedTargets.map(([k]) => clientDisplayName(k) || k).join(', ');
    const ok = await showSkillConfirmModal(
        '收拢与分发',
        '将执行以下操作：\n\n1. 收拢：把散落在各客户端目录的真实副本统一到中央目录\n2. 分发：为选中的客户端（' + escapeHtml(clientNames) + '）创建软链\n3. 清理：为未选中的客户端移除软链（保留真实目录）\n\n确认执行？'
    );
    if (!ok) return;
    try {
        const res = await fetch('/v1/skills/consolidate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ targets }),
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '失败');
        await refreshSkillsLibrary(true);
        const parts: string[] = [];
        if (data.unified) parts.push('收拢 ' + data.unified);
        if (data.linked) parts.push('分发 ' + data.linked);
        if (data.unlinked) parts.push('清理 ' + data.unlinked);
        const errs = (data.unifyErrors || []).length + (data.dispatchErrors || []).length;
        showToast(parts.join(' / ') + (errs ? ' / 失败 ' + errs : ''), errs ? 'error' : 'success');
    } catch (err: any) {
        showToast('收拢与分发失败: ' + err.message, 'error');
    }
};

// ===== Skills: batch mode =====
window.toggleConsolidatePanel = function() {
    const panel = document.getElementById('consolidate-panel');
    const btn = document.getElementById('consolidate-toggle-btn');
    if (!panel || !btn) return;
    const isOpen = panel.style.display !== 'none';
    panel.style.display = isOpen ? 'none' : '';
    btn.classList.toggle('is-active', !isOpen);
    if (!isOpen) {
        renderConsolidateTargets();
    }
};

window.toggleBatchMode = function() {
    skillsLibraryState.batchMode = !skillsLibraryState.batchMode;
    if (!skillsLibraryState.batchMode) {
        skillsLibraryState.batchSelected.clear();
    }
    const bar = document.getElementById('skills-batch-bar');
    if (bar) bar.style.display = skillsLibraryState.batchMode ? '' : 'none';
    const btn = document.getElementById('batch-toggle-btn');
    if (btn) btn.classList.toggle('is-active', skillsLibraryState.batchMode);
    renderSkillsList();
    updateBatchCount();
};

window.toggleBatchSelect = function(name: string, checked: boolean) {
    if (checked) {
        skillsLibraryState.batchSelected.add(name);
    } else {
        skillsLibraryState.batchSelected.delete(name);
    }
    updateBatchCount();
    renderSkillsList();
};

window.selectAllSkills = function() {
    const skills = skillsLibraryState.skills || [];
    for (const s of skills) {
        skillsLibraryState.batchSelected.add(s.name);
    }
    renderSkillsList();
    updateBatchCount();
};

window.clearBatchSelection = function() {
    skillsLibraryState.batchSelected.clear();
    renderSkillsList();
    updateBatchCount();
};

function updateBatchCount() {
    const el = document.getElementById('batch-count');
    if (el) el.textContent = '已选 ' + skillsLibraryState.batchSelected.size + ' 个';
}

window.batchDeleteSelected = async function() {
    const names = [...skillsLibraryState.batchSelected];
    if (!names.length) { showToast('请先选择技能', 'error'); return; }
    const ok = await showSkillConfirmModal(
        '批量删除',
        '确认删除以下 ' + names.length + ' 个技能？\n\n将从中央目录删除，清理所有客户端软链，托管技能还会从 catalog 移除。\n\n' + names.map(n => '<code>' + escapeHtml(n) + '</code>').join(' ')
    );
    if (!ok) return;
    try {
        const res = await fetch('/v1/skills/batch-delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ skills: names }),
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '失败');
        skillsLibraryState.batchSelected.clear();
        await refreshSkillsLibrary(true);
        const failed = (data.results || []).filter((r: any) => r.error).length;
        const done = (data.results || []).filter((r: any) => r.deleted).length;
        showToast('删除完成：' + done + ' 个' + (failed ? ' / 失败 ' + failed : ''), failed ? 'error' : 'success');
    } catch (err: any) {
        showToast('批量删除失败: ' + err.message, 'error');
    }
};

window.batchUnlinkSelected = async function() {
    const names = [...skillsLibraryState.batchSelected];
    if (!names.length) { showToast('请先选择技能', 'error'); return; }
    const ok = await showSkillConfirmModal(
        '批量取消链接',
        '确认取消以下 ' + names.length + ' 个技能在所有客户端的链接？\n\n中央目录内容保留，仅移除客户端目录的软链/副本。\n\n' + names.map(n => '<code>' + escapeHtml(n) + '</code>').join(' ')
    );
    if (!ok) return;
    try {
        const res = await fetch('/v1/skills/batch-unlink', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ skills: names }),
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '失败');
        await refreshSkillsLibrary(true);
        const failed = (data.results || []).filter((r: any) => r.error).length;
        const done = (data.results || []).filter((r: any) => r.unlinked && r.unlinked.length).length;
        showToast('取消链接完成：' + done + ' 个' + (failed ? ' / 失败 ' + failed : ''), failed ? 'error' : 'success');
    } catch (err: any) {
        showToast('批量取消链接失败: ' + err.message, 'error');
    }
};

// ===== Skills: install history (gateway-driven installs) =====
let xtermTerm = null;
let xtermFit = null;
let currentInstallWs = null;

async function refreshInstallHistory() {
    try {
        const res = await fetch('/v1/skills/install-history');
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '失败');
        const fp = document.getElementById('install-history-filepath');
        if (fp) fp.textContent = data.filePath || '';
        renderInstallHistoryList(data.records || []);
    } catch (err) {
        showToast('加载安装记录失败: ' + err.message, 'danger');
    }
}

function fmtInstallDate(iso) {
    if (!iso) return '';
    try { return new Date(iso).toLocaleString('zh-CN', { hour12: false }); } catch (e) { return iso; }
}

function renderInstallHistoryList(records) {
    const host = document.getElementById('install-history-list');
    if (!host) return;
    if (!records.length) { host.innerHTML = '<div class="skill-detail-empty">暂无安装记录</div>'; return; }
    host.innerHTML = records.map(function(r) {
        const statusLabel = r.status === 'success' ? '成功' : (r.status === 'failed' ? '失败' : '运行中');
        const meta = fmtInstallDate(r.startedAt) + (r.finishedAt ? (' -> ' + fmtInstallDate(r.finishedAt)) : '') + (r.exitCode !== null ? (' · 退出 ' + r.exitCode) : '');
        return '<div class="install-record">' +
            '<div class="install-record-head">' +
            '<div style="min-width:0;flex:1;">' +
            '<div class="install-record-skill">' + escapeHtml(r.skillName || '(未关联 skill)') + ' <span class="skill-pill status-' + r.status + '">' + statusLabel + '</span></div>' +
            '<div class="install-record-cmd">$ ' + escapeHtml(r.command) + '</div>' +
            '<div class="install-record-meta">' + escapeHtml(meta) + '</div>' +
            '</div>' +
            '<div class="install-record-actions">' +
            '<button class="btn" style="padding:4px 10px;font-size:12px;" onclick="reinstallRecord(\'' + r.id + '\')">重新安装</button>' +
            '<button class="btn" style="padding:4px 10px;font-size:12px;" onclick="deleteInstallRecord(\'' + r.id + '\')">删除</button>' +
            '</div>' +
            '</div></div>';
    }).join('');
}

function openInstallTerminal() {
    const wrap = document.getElementById('install-terminal-wrap');
    wrap.classList.add('open');
    if (!xtermTerm) {
        xtermTerm = new Terminal({ cols: 100, rows: 24, fontFamily: 'Consolas, monospace', fontSize: 13, theme: { background: '#0c0c0c' } });
        xtermFit = new FitAddon.FitAddon();
        xtermTerm.loadAddon(xtermFit);
        xtermTerm.open(document.getElementById('xterm-container'));
        // Wheel boundary passthrough: let xterm scroll its own buffer, but when the
        // viewport is at the top/bottom of the scrollback, release the wheel to the
        // page so the browser scrolls instead of fighting the terminal.
        const xtermHost = document.getElementById('xterm-container');
        xtermHost.addEventListener('wheel', function(e) {
            const buf = xtermTerm.buffer.active;
            const atTop = buf.viewportY <= 0;
            const atBottom = buf.viewportY >= buf.baseY;
            if ((e.deltaY < 0 && atTop) || (e.deltaY > 0 && atBottom)) e.stopImmediatePropagation();
        }, { capture: true, passive: true });
        xtermTerm.onData(function(d) {
            if (currentInstallWs && currentInstallWs.readyState === 1) currentInstallWs.send(d);
        });
        xtermTerm.onResize(function(size) {
            if (currentInstallWs && currentInstallWs.readyState === 1) {
                currentInstallWs.send(JSON.stringify({ type: 'resize', cols: size.cols, rows: size.rows }));
            }
        });
    }
    xtermTerm.reset();
    try { xtermFit.fit(); } catch (e) {}
    xtermTerm.focus();
}

function closeInstallTerminal() {
    const wrap = document.getElementById('install-terminal-wrap');
    wrap.classList.remove('open');
    if (currentInstallWs) { try { currentInstallWs.close(); } catch (e) {} currentInstallWs = null; }
}
window.closeInstallTerminal = closeInstallTerminal;

async function startInstallWithCommand(command, skillName) {
    const cmd = String(command || '').trim();
    if (!cmd) { showToast('请填写安装命令', 'danger'); return false; }
    let record;
    try {
        const res = await fetch('/v1/skills/install', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ command: cmd, skillName: skillName || '' })
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '失败');
        record = data.record;
    } catch (err) { showToast('启动安装失败: ' + err.message, 'danger'); return false; }

    openInstallTerminal();
    const title = document.getElementById('install-terminal-title');
    if (title) title.textContent = '安装终端 · ' + record.id;
    xtermTerm.writeln('$ ' + cmd);

    const wsUrl = 'ws://' + location.host + '/v1/skills/pty?recordId=' + record.id
        + '&cols=' + xtermTerm.cols + '&rows=' + xtermTerm.rows;
    const ws = new WebSocket(wsUrl);
    currentInstallWs = ws;
    const hint = document.getElementById('install-terminal-hint');
    if (hint) hint.textContent = '运行中 · 如出现 Ok to proceed? (y) 请输入 y 并回车';
    ws.onopen = function() {
        xtermTerm.focus();
        try { xtermFit.fit(); } catch (e) {}
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'resize', cols: xtermTerm.cols, rows: xtermTerm.rows }));
    };
    ws.onmessage = function(e) {
        let parsed = null;
        if (typeof e.data === 'string') { try { parsed = JSON.parse(e.data); } catch (err) {} }
        if (parsed && parsed.type === 'exit') {
            if (hint) hint.textContent = '';
            xtermTerm.writeln('\r\n[进程退出 code=' + parsed.exitCode + ']' + (parsed.skillName ? (' 关联 skill: ' + parsed.skillName) : ''));
            refreshInstallHistory();
        } else {
            xtermTerm.write(typeof e.data === 'string' ? e.data : '');
        }
    };
    ws.onclose = function() { if (hint) hint.textContent = ''; refreshInstallHistory(); };
    ws.onerror = function() { xtermTerm.writeln('\r\n[连接错误]'); };
    return true;
}

window.startInstallFromForm = async function() {
    const cmd = document.getElementById('install-cmd').value;
    const skillName = document.getElementById('install-skill-name').value;
    const ok = await startInstallWithCommand(cmd, skillName);
    if (ok) { document.getElementById('install-cmd').value = ''; document.getElementById('install-skill-name').value = ''; }
};

window.reinstallRecord = async function(id) {
    const res = await fetch('/v1/skills/install-history');
    const data = await res.json();
    const rec = (data.records || []).find(function(r) { return r.id === id; });
    if (!rec) { showToast('记录不存在', 'danger'); return; }
    const ok = await showSkillConfirmModal('重新安装', '用当时的命令重新执行？<br><code>' + escapeHtml(rec.command) + '</code>' + (rec.skillName ? ('<br>skill: ' + escapeHtml(rec.skillName)) : ''));
    if (!ok) return;
    await startInstallWithCommand(rec.command, rec.skillName || '');
};

window.deleteInstallRecord = async function(id) {
    const ok = await showSkillConfirmModal('删除记录', '确认删除这条安装记录？');
    if (!ok) return;
    try {
        const res = await fetch('/v1/skills/install-history?id=' + encodeURIComponent(id), { method: 'DELETE' });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '失败');
        renderInstallHistoryList(data.records || []);
        showToast('已删除', 'success');
    } catch (err) { showToast('删除失败: ' + err.message, 'danger'); }
};
// ===== Preset CLI: discovery + install history (mirrors skills) =====
let cliLibraryState = { loaded: false, loading: false, query: "", view: "recommended", items: [], inRepoClis: [], stats: { total: 0, installed: 0, recommended: 0, other: 0, shown: 0, view: "recommended" } };
let cliSearchTimer = null;
let cliIgnoredState = [];
let cliFavoriteState = [];
let cliShimState = { loaded: false, loading: false, binDir: "", pathConfigured: false, shell: "", shims: [] };

async function loadCliShims() {
    try {
        const res = await fetch('/v1/cli/shims');
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '失败');
        cliShimState = {
            loaded: true,
            loading: false,
            binDir: data.binDir || '',
            pathConfigured: Boolean(data.pathConfigured),
            shell: data.shell || '',
            shims: data.shims || [],
        };
    } catch (err) {
        cliShimState.loading = false;
        showToast('加载全局 CLI 垫片状态失败: ' + err.message, 'danger');
    }
}

function isCliShimInstalled(name) {
    return cliShimState.shims.some((shim) => shim.name === name && shim.present !== false);
}

function renderCliShimPathStatus() {
    const el = document.getElementById('cli-shim-path-status');
    if (!el) return;
    const shellName = cliShimState.shell === 'git-bash' ? 'Git Bash' : cliShimState.shell || 'shell';
    if (!cliShimState.loaded) {
        el.textContent = '全局路径检查中…';
        return;
    }
    const label = cliShimState.pathConfigured ? shellName + ' 已配置' : shellName + ' 未配置';
    el.textContent = label + ' · ' + (cliShimState.binDir || '~/.shrimp/bin');
    el.style.color = cliShimState.pathConfigured ? '#059669' : '#d97706';
    el.style.background = cliShimState.pathConfigured ? 'rgba(16,185,129,0.12)' : 'rgba(245,158,11,0.14)';
}

async function installCliShim(name) {
    try {
        const res = await fetch('/v1/cli/shims', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name })
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || '安装失败');
        cliShimState.binDir = data.status?.binDir || cliShimState.binDir;
        cliShimState.pathConfigured = Boolean(data.status?.pathConfigured);
        cliShimState.shell = data.status?.shell || cliShimState.shell;
        cliShimState.shims = data.status?.shims || [];
        renderCliLibrary();
        const shellName = cliShimState.shell === 'git-bash' ? 'Git Bash' : cliShimState.shell || 'shell';
        showToast(name + ' 已全局安装；请重启 ' + shellName + ' 或 source rc 文件后使用', 'success');
    } catch (err) {
        showToast('安装全局 CLI 失败: ' + err.message, 'danger');
    }
}

async function uninstallCliShim(name) {
    if (!confirm('卸载全局命令 ' + name + '？')) return;
    try {
        const res = await fetch('/v1/cli/shims/' + encodeURIComponent(name), { method: 'DELETE' });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || '卸载失败');
        cliShimState.shims = data.status?.shims || [];
        renderCliLibrary();
        showToast(name + ' 已卸载', 'success');
    } catch (err) {
        showToast('卸载全局 CLI 失败: ' + err.message, 'danger');
    }
}

async function configureCliShimPath() {
    try {
        const res = await fetch('/v1/cli/shims/path', { method: 'POST' });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data.error || '配置失败');
        await loadCliShims();
        renderCliLibrary();
        showToast('已配置 PATH；重启终端后生效', 'success');
    } catch (err) {
        showToast('配置 PATH 失败: ' + err.message, 'danger');
    }
}

async function loadCliIgnored() {
    try {
        const res = await fetch('/v1/cli/ignore');
        const data = await res.json();
        if (data.success) cliIgnoredState = data.ignored || [];
    } catch {}
}

async function loadCliFavorites() {
    try {
        const res = await fetch('/v1/cli/favorite');
        const data = await res.json();
        if (data.success) cliFavoriteState = data.favorites || [];
    } catch {}
}

async function toggleCliIgnore(name) {
    const isIgnored = cliIgnoredState.includes(name);
    try {
        const method = isIgnored ? 'DELETE' : 'POST';
        const url = isIgnored ? '/v1/cli/ignore?name=' + encodeURIComponent(name) : '/v1/cli/ignore';
        const body = isIgnored ? null : JSON.stringify({ name: name });
        const res = await fetch(url, { method: method, headers: isIgnored ? {} : { 'Content-Type': 'application/json' }, body: body });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '失败');
        cliIgnoredState = data.ignored || [];
        cliLibraryState.loaded = false;
        refreshCliLibrary(false);
        showToast(isIgnored ? '已取消忽略 ' + name : '已忽略 ' + name + '，后续不再扫描', 'success');
    } catch (err) {
        showToast('操作失败: ' + err.message, 'danger');
    }
}

async function toggleCliFavorite(name) {
    const isFavorite = cliFavoriteState.includes(name);
    try {
        const method = isFavorite ? 'DELETE' : 'POST';
        const url = isFavorite ? '/v1/cli/favorite?name=' + encodeURIComponent(name) : '/v1/cli/favorite';
        const body = isFavorite ? null : JSON.stringify({ name: name });
        const res = await fetch(url, { method: method, headers: isFavorite ? {} : { 'Content-Type': 'application/json' }, body: body });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '失败');
        cliFavoriteState = data.favorites || [];
        cliLibraryState.loaded = false;
        refreshCliLibrary(false);
        showToast(isFavorite ? '已取消常用 ' + name : '已将 ' + name + ' 设为常用', 'success');
    } catch (err) {
        showToast('操作失败: ' + err.message, 'danger');
    }
}

async function refreshCliLibrary(force) {
    if (cliLibraryState.loading) return;
    if (cliLibraryState.loaded && !force) { renderCliLibrary(); return; }
    cliLibraryState.loading = true;
    try {
        if (force) await loadCliIgnored();
        // Favorites affect recommended view; keep them fresh on every reload.
        await loadCliFavorites();
        const probeParam = force ? '&probe=1' : '';
        const viewParam = '&view=' + encodeURIComponent(cliLibraryState.view || 'recommended');
        const res = await fetch('/v1/cli/discover?q=' + encodeURIComponent(cliLibraryState.query || '') + probeParam + viewParam);
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '失败');
        cliLibraryState.items = data.items || [];
        cliLibraryState.inRepoClis = data.inRepoClis || [];
        cliLibraryState.stats = data.stats || { total: 0, installed: 0, recommended: 0, other: 0, shown: cliLibraryState.items.length, view: cliLibraryState.view };
        await loadCliShims();
        if (cliLibraryState.stats.view) cliLibraryState.view = cliLibraryState.stats.view;
        cliLibraryState.loaded = true;
        renderCliLibrary();
    } catch (err) {
        showToast('加载 CLI 列表失败: ' + err.message, 'danger');
    } finally {
        cliLibraryState.loading = false;
    }
}

function setCliView(view) {
    const next = view === 'all' ? 'all' : 'recommended';
    if (cliLibraryState.view === next && cliLibraryState.loaded) {
        renderCliLibrary();
        return;
    }
    cliLibraryState.view = next;
    cliLibraryState.loaded = false;
    refreshCliLibrary(false);
}

function onCliSearchInput(value) {
    cliLibraryState.query = value || '';
    clearTimeout(cliSearchTimer);
    cliSearchTimer = setTimeout(() => { cliLibraryState.loaded = false; refreshCliLibrary(false); }, 250);
}

function renderCliLibrary() {
    const inRepoSection = document.getElementById('cli-inrepo-section');
    const inRepoList = document.getElementById('cli-inrepo-list');
    const inRepoCounter = document.getElementById('cli-inrepo-counter');
    const systemLabel = document.getElementById('cli-system-section-label');
    const host = document.getElementById('cli-list');
    if (!host) return;

    const chip = document.getElementById('cli-stats-chip');
    renderCliShimPathStatus();
    const stats = cliLibraryState.stats || {};
    const recommended = stats.recommended != null ? stats.recommended : 0;
    const total = stats.total != null ? stats.total : 0;
    const shown = stats.shown != null ? stats.shown : (cliLibraryState.items || []).length;
    if (chip) {
        if ((cliLibraryState.view || 'recommended') === 'all') {
            chip.textContent = '显示 ' + shown + ' / 全部 ' + total + '（推荐 ' + recommended + '）';
        } else {
            chip.textContent = '推荐 ' + recommended + ' / 全部 ' + total;
        }
    }
    document.querySelectorAll('#cli-view-toggle .cli-view-btn').forEach(function(btn) {
        const active = btn.getAttribute('data-view') === (cliLibraryState.view || 'recommended');
        btn.classList.toggle('is-active', active);
    });

    // 1. 渲染本地自研 CLI
    const inRepoClis = cliLibraryState.inRepoClis || [];
    if (inRepoSection && inRepoList) {
        if (inRepoClis.length > 0) {
            inRepoSection.style.display = 'block';
            if (systemLabel) systemLabel.style.display = 'flex';
            if (inRepoCounter) inRepoCounter.textContent = String(inRepoClis.length);

            inRepoList.innerHTML = inRepoClis.map(function(item) {
                const langIcon = item.lang === 'java' ? '☕' : item.lang === 'python' ? '🐍' : item.lang === 'node' ? '🟢' : item.lang === 'go' ? '⚡' : item.lang === 'powershell' ? '🟦' : item.lang === 'shell' ? '🐚' : '🛠️';
                const langLabel = item.langLabel || (item.lang === 'java' ? 'Java JBang' : item.lang === 'python' ? 'Python (uv)' : item.lang === 'node' ? 'Node.js' : item.lang === 'go' ? 'Go' : '自研');
                const fullCmd = item.fullCommand || (item.command + ' ' + item.path);
                const shimInstalled = isCliShimInstalled(item.name);
                const shimButton = shimInstalled
                    ? '<button class="btn" style="padding:4px 10px;font-size:12px;white-space:nowrap;flex-shrink:0;" onclick="uninstallCliShim(\'' + escapeHtml(item.name) + '\')">卸载全局</button>'
                    : '<button class="btn btn-primary" style="padding:4px 10px;font-size:12px;white-space:nowrap;flex-shrink:0;" onclick="installCliShim(\'' + escapeHtml(item.name) + '\')">安装全局</button>';

                return '<div class="mcp-card" style="cursor:default;padding:12px 14px;background:var(--surface);display:flex;flex-direction:column;gap:8px;">' +
                    '<div class="mcp-card-head">' +
                    '<div class="mcp-card-title">' + langIcon + ' ' + escapeHtml(item.name) + '</div>' +
                    '<span class="mcp-badge mcp-badge-inrepo">' + escapeHtml(langLabel) + '</span>' +
                    '</div>' +
                    '<div class="mcp-card-desc" style="font-size:12px;color:var(--text-secondary);line-height:1.4;">' + escapeHtml(item.description || item.title) + '</div>' +
                    '<div class="install-record-cmd" style="margin:2px 0;font-size:11px;background:var(--input-bg);padding:6px 8px;border-radius:4px;border:1px solid var(--border-color);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="' + escapeHtml(fullCmd) + ' --help">' +
                    '$ ' + escapeHtml(fullCmd) + ' --help' +
                    '</div>' +
                    '<div class="mcp-card-meta" style="margin-top:auto;padding-top:6px;border-top:1px dashed var(--border-color);display:flex;justify-content:space-between;align-items:center;font-size:11px;gap:8px;">' +
                    '<span class="mcp-card-status" style="white-space:nowrap;flex-shrink:0;"><span class="dot-on"></span> ' + (shimInstalled ? '已全局可用' : '源码已就绪') + '</span>' +
                    shimButton +
                    '</div>' +
                    '</div>';
            }).join('');
        } else {
            inRepoSection.style.display = 'none';
            if (systemLabel) systemLabel.style.display = 'none';
        }
    }

    // 2. 渲染系统全局 CLI
    const items = cliLibraryState.items || [];
    if (!items.length) {
        const emptyHint = (cliLibraryState.view || 'recommended') === 'recommended'
            ? '当前没有匹配的推荐 CLI。可切换到「全部」查看扫描结果，或调整搜索词。'
            : '没有匹配的 CLI。';
        host.innerHTML = '<div class="skill-detail-empty">' + emptyHint + '</div>';
        return;
    }

    host.innerHTML = items.map(function(item) {
        const version = item.version ? escapeHtml(item.version) : '<span style=\"color:var(--text-secondary);\">-</span>';
        const pathLine = item.path ? escapeHtml(item.path) : '<span style=\"color:var(--text-secondary);\">未在 PATH 中找到</span>';
        const ignored = cliIgnoredState.indexOf(item.name) >= 0;
        const favorite = item.favorite || cliFavoriteState.indexOf(item.name) >= 0;
        const tier = item.tier === 'recommended' ? '推荐' : '其他';
        const tierStyle = item.tier === 'recommended'
            ? 'background:rgba(16,185,129,0.12);color:#059669;'
            : 'background:var(--input-bg);color:var(--text-secondary);';
        const favoritePill = favorite
            ? ' <span class=\"skill-pill\" style=\"background:rgba(245,158,11,0.14);color:#d97706;\">常用</span>'
            : '';
        const showFavoriteBtn = favorite || (cliLibraryState.view || 'recommended') === 'all';
        const favoriteBtn = !showFavoriteBtn ? '' : (
            '<button class=\"btn\" style=\"padding:4px 10px;font-size:12px;' + (favorite ? 'color:#d97706;' : '') + '" title="' + (favorite ? '取消常用，恢复自动推荐规则' : '设为常用，固定进入推荐列表') + '" onclick="toggleCliFavorite(' + String.fromCharCode(39) + escapeHtml(item.name) + String.fromCharCode(39) + ')">' + (favorite ? '取消常用' : '设为常用') + '</button>'
        );
        return '<div class=\"install-record\">' +
            '<div class=\"install-record-head\">' +
            '<div style=\"min-width:0;flex:1;\">' +
            '<div class=\"install-record-skill\">' + escapeHtml(item.name) +
            ' <span class=\"skill-pill\" style=\"' + tierStyle + '\">' + tier + '</span>' +
            favoritePill +
            (item.source ? ' <span class=\"skill-pill\" style=\"background:var(--input-bg);color:var(--text-secondary);\">' + escapeHtml(item.source) + '</span>' : '') + '</div>' +
            '<div class=\"install-record-cmd\">$ ' + escapeHtml(item.command) + ' --version</div>' +
            '<div class=\"install-record-meta\">版本: ' + version + '</div>' +
            '<div class=\"install-record-meta\">' + pathLine + '</div>' +
            '</div>' +
            '<div class=\"install-record-actions\">' +
            favoriteBtn +
            '<button class=\"btn\" style=\"padding:4px 10px;font-size:12px;' + (ignored ? 'color:var(--text-secondary);' : '') + '" title="' + (ignored ? '取消忽略，恢复扫描' : '忽略此 CLI，以后不再扫描') + '" onclick="toggleCliIgnore(' + String.fromCharCode(39) + escapeHtml(item.name) + String.fromCharCode(39) + ')">' + (ignored ? '已忽略' : '忽略') + '</button>' +
            '</div>' +
            '</div></div>';
    }).join('');
}

// ===== CLI Scan Sources management =====
let cliSourcesState = { loaded: false, loading: false, sources: [] };

async function refreshCliSources() {
    cliSourcesState.loading = true;
    try {
        const res = await fetch('/v1/cli/sources');
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '失败');
        cliSourcesState.sources = data.sources || [];
        cliSourcesState.loaded = true;
        renderCliSources();
    } catch (err) {
        showToast('加载扫描来源失败: ' + err.message, 'danger');
    } finally {
        cliSourcesState.loading = false;
    }
}

function renderCliSources() {
    const host = document.getElementById('cli-sources-list');
    if (!host) return;
    const sources = cliSourcesState.sources || [];
    if (!sources.length) {
        host.innerHTML = '<div class="skill-detail-empty">暂无来源，点击「新增来源」添加。</div>';
        return;
    }
    host.innerHTML = sources.map(function(src, i) {
        const enabled = src.enabled !== false;
        const dirs = (src.dirs || []).join('; ');
        return '<div class="install-record" data-source-index="' + i + '">' +
            '<div class="install-record-head">' +
            '<div style="min-width:0;flex:1;display:flex;flex-direction:column;gap:6px;">' +
            '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
            '<input class="cli-source-name" value="' + escapeHtml(src.name || '') + '" placeholder="名称" style="width:120px;font-weight:600;" />' +
            '<input class="cli-source-label" value="' + escapeHtml(src.label || '') + '" placeholder="标签" style="width:160px;" />' +
            '<label class="node-card-switch" title="+'+(enabled ? '已启用' : '已禁用')+'">' +
            '<input type="checkbox" class="cli-source-enabled"' + (enabled ? ' checked' : '') + ' />' +
            '<span class="node-card-switch-track" aria-hidden="true"></span>' +
            '</label>' +
            '<button class="btn" style="padding:2px 8px;font-size:12px;" onclick="moveCliSource(' + i + ', -1)">↑</button>' +
            '<button class="btn" style="padding:2px 8px;font-size:12px;" onclick="moveCliSource(' + i + ', 1)">↓</button>' +
            '<button class="btn" style="padding:2px 8px;font-size:12px;color:#e53e3e;" onclick="removeCliSource(' + i + ')">删除</button>' +
            '</div>' +
            '<input class="cli-source-dirs" value="' + escapeHtml(dirs) + '" placeholder="目录，多个用分号分隔" style="width:100%;font-size:12px;" />' +
            '</div>' +
            '</div></div>';
    }).join('');
}

function addCliSourceRow() {
    const name = (document.getElementById('cli-source-new-name').value || '').trim();
    const label = (document.getElementById('cli-source-new-label').value || '').trim();
    const dirsRaw = (document.getElementById('cli-source-new-dirs').value || '').trim();
    if (!name) { showToast('请填写来源名称', 'danger'); return; }
    const dirs = dirsRaw ? dirsRaw.split(';').map(function(d) { return d.trim(); }).filter(Boolean) : [];
    cliSourcesState.sources.push({ name: name, label: label || name, enabled: true, dirs: dirs });
    document.getElementById('cli-source-new-name').value = '';
    document.getElementById('cli-source-new-label').value = '';
    document.getElementById('cli-source-new-dirs').value = '';
    renderCliSources();
}

function moveCliSource(index, delta) {
    const arr = cliSourcesState.sources;
    const ni = index + delta;
    if (ni < 0 || ni >= arr.length) return;
    const tmp = arr[index]; arr[index] = arr[ni]; arr[ni] = tmp;
    renderCliSources();
}

function removeCliSource(index) {
    cliSourcesState.sources.splice(index, 1);
    renderCliSources();
}

function collectCliSourcesFromDom() {
    const rows = document.querySelectorAll('#cli-sources-list .install-record');
    return Array.from(rows).map(function(row, i) {
        const old = cliSourcesState.sources[i] || {};
        return {
            id: old.id || undefined,
            name: (row.querySelector('.cli-source-name').value || '').trim(),
            label: (row.querySelector('.cli-source-label').value || '').trim(),
            enabled: row.querySelector('.cli-source-enabled').checked,
            dirs: (row.querySelector('.cli-source-dirs').value || '').split(';').map(function(d) { return d.trim(); }).filter(Boolean),
        };
    });
}

async function saveCliSources() {
    const sources = collectCliSourcesFromDom();
    try {
        const res = await fetch('/v1/cli/sources', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ sources: sources }),
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '保存失败');
        cliSourcesState.sources = data.sources || [];
        renderCliSources();
        showToast('扫描来源已保存', 'success');
        if (cliLibraryState.loaded) refreshCliLibrary(true);
    } catch (err) {
        showToast('保存失败: ' + err.message, 'danger');
    }
}

async function resetCliSources() {
    const ok = await showSkillConfirmModal('恢复默认', '确定恢复为系统默认来源？当前自定义来源将丢失。');
    if (!ok) return;
    try {
        const res = await fetch('/v1/cli/sources/reset', { method: 'POST' });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '失败');
        cliSourcesState.sources = data.sources || [];
        renderCliSources();
        showToast('已恢复默认来源', 'success');
        if (cliLibraryState.loaded) refreshCliLibrary(true);
    } catch (err) {
        showToast('恢复失败: ' + err.message, 'danger');
    }
}

function installCliByName(name, command) {
    // Prefill the install form in the install-history tab and switch to it.
    switchTab('cli-install-history');
    const cmdInput = document.getElementById('cli-install-cmd');
    const nameInput = document.getElementById('cli-install-name');
    if (cmdInput) cmdInput.value = 'npm install -g ' + command;
    if (nameInput) nameInput.value = name;
    if (cmdInput) cmdInput.focus();
}
function prefillCliInstallCommand(command, cliName) {
    // Shared bridge so special managed-runtime cards can reuse the generic
    // install terminal and history without knowing its DOM implementation.
    switchTab('cli-install-history');
    const cmdInput = document.getElementById('cli-install-cmd');
    const nameInput = document.getElementById('cli-install-name');
    if (cmdInput) cmdInput.value = command;
    if (nameInput) nameInput.value = cliName || '';
    if (cmdInput) cmdInput.focus();
}
window.prefillCliInstallCommand = prefillCliInstallCommand;

// CLI install terminal + history (parallel to the skills install flow)
let cliXterm = null;
let cliXtermFit = null;
let currentCliInstallWs = null;

async function refreshCliInstallHistory() {
    try {
        const res = await fetch('/v1/cli/install-history');
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '失败');
        const fp = document.getElementById('cli-install-history-filepath');
        if (fp) fp.textContent = data.filePath || '';
        renderCliInstallHistoryList(data.records || []);
    } catch (err) {
        showToast('加载安装记录失败: ' + err.message, 'danger');
    }
}

function renderCliInstallHistoryList(records) {
    const host = document.getElementById('cli-install-history-list');
    if (!host) return;
    if (!records.length) { host.innerHTML = '<div class="skill-detail-empty">暂无安装记录</div>'; return; }
    host.innerHTML = records.map(function(r) {
        const statusLabel = r.status === 'success' ? '成功' : (r.status === 'failed' ? '失败' : '运行中');
        const meta = fmtInstallDate(r.startedAt) + (r.finishedAt ? (' -> ' + fmtInstallDate(r.finishedAt)) : '') + (r.exitCode !== null ? (' · 退出 ' + r.exitCode) : '');
        return '<div class="install-record">' +
            '<div class="install-record-head">' +
            '<div style="min-width:0;flex:1;">' +
            '<div class="install-record-skill">' + escapeHtml(r.cliName || '(未关联 CLI)') + ' <span class="skill-pill status-' + r.status + '">' + statusLabel + '</span></div>' +
            '<div class="install-record-cmd">$ ' + escapeHtml(r.command) + '</div>' +
            '<div class="install-record-meta">' + escapeHtml(meta) + '</div>' +
            '</div>' +
            '<div class="install-record-actions">' +
            '<button class="btn" style="padding:4px 10px;font-size:12px;" onclick="reinstallCliRecord(\'' + r.id + '\')">重新安装</button>' +
            '<button class="btn" style="padding:4px 10px;font-size:12px;" onclick="deleteCliInstallRecord(\'' + r.id + '\')">删除</button>' +
            '</div>' +
            '</div></div>';
    }).join('');
}

function openCliInstallTerminal() {
    const wrap = document.getElementById('cli-install-terminal-wrap');
    wrap.classList.add('open');
    if (!cliXterm) {
        cliXterm = new Terminal({ cols: 100, rows: 24, fontFamily: 'Consolas, monospace', fontSize: 13, theme: { background: '#0c0c0c' } });
        cliXtermFit = new FitAddon.FitAddon();
        cliXterm.loadAddon(cliXtermFit);
        cliXterm.open(document.getElementById('cli-xterm-container'));
        const xtermHost = document.getElementById('cli-xterm-container');
        xtermHost.addEventListener('wheel', function(e) {
            const buf = cliXterm.buffer.active;
            const atTop = buf.viewportY <= 0;
            const atBottom = buf.viewportY >= buf.baseY;
            if ((e.deltaY < 0 && atTop) || (e.deltaY > 0 && atBottom)) e.stopImmediatePropagation();
        }, { capture: true, passive: true });
        cliXterm.onData(function(d) {
            if (currentCliInstallWs && currentCliInstallWs.readyState === 1) currentCliInstallWs.send(d);
        });
        cliXterm.onResize(function(size) {
            if (currentCliInstallWs && currentCliInstallWs.readyState === 1) {
                currentCliInstallWs.send(JSON.stringify({ type: 'resize', cols: size.cols, rows: size.rows }));
            }
        });
    }
    cliXterm.reset();
    try { cliXtermFit.fit(); } catch (e) {}
    cliXterm.focus();
}

function closeCliInstallTerminal() {
    const wrap = document.getElementById('cli-install-terminal-wrap');
    wrap.classList.remove('open');
    if (currentCliInstallWs) { try { currentCliInstallWs.close(); } catch (e) {} currentCliInstallWs = null; }
}
window.closeCliInstallTerminal = closeCliInstallTerminal;

async function startCliInstallWithCommand(command, cliName) {
    const cmd = String(command || '').trim();
    if (!cmd) { showToast('请填写安装命令', 'danger'); return false; }
    let record;
    try {
        const res = await fetch('/v1/cli/install', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ command: cmd, cliName: cliName || '' })
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '失败');
        record = data.record;
    } catch (err) { showToast('启动安装失败: ' + err.message, 'danger'); return false; }

    openCliInstallTerminal();
    const title = document.getElementById('cli-install-terminal-title');
    if (title) title.textContent = '安装终端 · ' + record.id;
    cliXterm.writeln('$ ' + cmd);

    const wsUrl = 'ws://' + location.host + '/v1/cli/pty?recordId=' + record.id
        + '&cols=' + cliXterm.cols + '&rows=' + cliXterm.rows;
    const ws = new WebSocket(wsUrl);
    currentCliInstallWs = ws;
    const hint = document.getElementById('cli-install-terminal-hint');
    if (hint) hint.textContent = '运行中 · 如出现 Ok to proceed? (y) 请输入 y 并回车';
    ws.onopen = function() {
        cliXterm.focus();
        try { cliXtermFit.fit(); } catch (e) {}
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'resize', cols: cliXterm.cols, rows: cliXterm.rows }));
    };
    ws.onmessage = function(e) {
        let parsed = null;
        if (typeof e.data === 'string') { try { parsed = JSON.parse(e.data); } catch (err) {} }
        if (parsed && parsed.type === 'exit') {
            if (hint) hint.textContent = '';
            cliXterm.writeln('\r\n[进程退出 code=' + parsed.exitCode + ']' + (parsed.cliName ? (' 关联 CLI: ' + parsed.cliName) : ''));
            refreshCliInstallHistory();
            if (cliLibraryState.loaded) refreshCliLibrary(true);
        } else {
            cliXterm.write(typeof e.data === 'string' ? e.data : '');
        }
    };
    ws.onclose = function() { if (hint) hint.textContent = ''; refreshCliInstallHistory(); };
    ws.onerror = function() { cliXterm.writeln('\r\n[连接错误]'); };
    return true;
}

window.startCliInstallFromForm = async function() {
    const cmd = document.getElementById('cli-install-cmd').value;
    const cliName = document.getElementById('cli-install-name').value;
    const ok = await startCliInstallWithCommand(cmd, cliName);
    if (ok) { document.getElementById('cli-install-cmd').value = ''; document.getElementById('cli-install-name').value = ''; }
};
window.installCliShim = installCliShim;
window.uninstallCliShim = uninstallCliShim;
window.configureCliShimPath = configureCliShimPath;

window.reinstallCliRecord = async function(id) {
    const res = await fetch('/v1/cli/install-history');
    const data = await res.json();
    const rec = (data.records || []).find(function(r) { return r.id === id; });
    if (!rec) { showToast('记录不存在', 'danger'); return; }
    const ok = await showSkillConfirmModal('重新安装', '用当时的命令重新执行？<br><code>' + escapeHtml(rec.command) + '</code>' + (rec.cliName ? ('<br>CLI: ' + escapeHtml(rec.cliName)) : ''));
    if (!ok) return;
    await startCliInstallWithCommand(rec.command, rec.cliName || '');
};

window.deleteCliInstallRecord = async function(id) {
    const ok = await showSkillConfirmModal('删除记录', '确认删除这条安装记录？');
    if (!ok) return;
    try {
        const res = await fetch('/v1/cli/install-history?id=' + encodeURIComponent(id), { method: 'DELETE' });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '失败');
        renderCliInstallHistoryList(data.records || []);
        showToast('已删除', 'success');
    } catch (err) { showToast('删除失败: ' + err.message, 'danger'); }
};

let skillsLibraryState = {
    loaded: false,
    loading: false,
    query: "",
    category: "all",
    scope: "all",
    selectedSkill: "leo-grok-imagine-video",
    batchMode: false,
    batchSelected: new Set<string>(),
    stats: { total: 0, installed: 0, managed: 0, local: 0, missing: 0, filtered: 0 },
    categories: [],
    skills: [],
    allSkills: [],
    tools: {},
    root: "",
    managedRoot: "",
    pathEditClient: "",
    pathDraft: "",
};
let skillsSearchTimer = null;

function getSkillByName(name) {
    return (skillsLibraryState.allSkills || skillsLibraryState.skills || [])
        .find((item) => item.name === name) || null;
}

function updateSkillsScopeChips() {
    const s = skillsLibraryState.stats || {};
    const labels = {
        all: `全部 ${s.total || 0}`,
        installed: `已安装 ${s.installed || s.mounted || 0}`,
        managed: `网关托管 ${s.managed || 0}`,
        local: `本地发现 ${s.local || 0}`,
        missing: `未安装托管 ${s.missing || 0}`,
        'unified-missing': `未统一到中央 ${s.unifiedMissing || 0}`,
    };
    document.querySelectorAll('.skills-filter-chip[data-scope]').forEach((el) => {
        const scope = el.getAttribute('data-scope');
        el.classList.toggle('active', scope === skillsLibraryState.scope);
        if (labels[scope]) el.textContent = labels[scope];
    });
    const unifyBtn = document.getElementById('unify-all-btn');
    if (unifyBtn) {
        const n = s.unifiedMissing || 0;
        const show = n > 0 && skillsLibraryState.scope === 'unified-missing';
        unifyBtn.style.display = show ? '' : 'none';
        if (show) unifyBtn.textContent = '一键统一 (' + n + ')';
    }
}

function renderSkillsCategories() {
    const host = document.getElementById('skills-category-filters');
    if (!host) return;
    const cats = skillsLibraryState.categories || [];
    const chips = [
        { id: 'all', label: '全部分类', count: skillsLibraryState.stats?.total || 0 },
        ...cats,
    ];
    host.innerHTML = chips.map((cat) => `
        <button class="skills-filter-chip ${skillsLibraryState.category === cat.id ? 'active' : ''}"
                onclick="setSkillsCategory('${cat.id}')">
            ${escapeHtml(cat.label || cat.id)}${typeof cat.count === 'number' ? ` (${cat.count})` : ''}
        </button>
    `).join('');
}

function renderSkillsList() {
    const host = document.getElementById('skills-list');
    if (!host) return;
    const skills = skillsLibraryState.skills || [];
    if (!skills.length) {
        host.innerHTML = `<div class="skills-empty">没有匹配的技能。试试清空搜索，或切换到“全部 / 已安装 / 本地发现”。</div>`;
        return;
    }
    host.innerHTML = skills.map((skill) => {
        const active = skill.name === skillsLibraryState.selectedSkill;
        const batchClass = skillsLibraryState.batchMode ? ' batch-mode' : '';
        const checked = skillsLibraryState.batchSelected.has(skill.name);
        const checkbox = skillsLibraryState.batchMode
            ? `<input type="checkbox" class="skill-card-checkbox" ${checked ? 'checked' : ''} onclick="event.stopPropagation()" onchange="toggleBatchSelect('${escapeHtml(skill.name)}', this.checked)" />`
            : '';
        const clickHandler = skillsLibraryState.batchMode
            ? `onclick="toggleBatchSelect('${escapeHtml(skill.name)}', !skillsLibraryState.batchSelected.has('${escapeHtml(skill.name)}'))"`
            : `onclick="selectSkill('${escapeHtml(skill.name)}')"`;
        return `
            <article class="skill-card ${active ? 'active' : ''}${batchClass}" ${clickHandler}>
                <div class="skill-card-top">
                    <div class="skill-card-title">
                        ${checkbox}
                        <div class="skill-card-icon">${escapeHtml(skill.icon || '🧩')}</div>
                        <div class="skill-card-title-row">
                            <span class="skill-card-name">${escapeHtml(skill.title || skill.name)}</span>
                            <span class="skill-card-id">${escapeHtml(skill.name)}</span>
                        </div>
                    </div>
                </div>
                <div class="skill-card-summary">${escapeHtml(skill.summary || skill.description || '')}</div>
                <div class="skill-card-meta">
                    <span class="skill-pill">${escapeHtml(skill.categoryLabel || skill.category || '其他')}</span>
                    ${skill.managed ? '<span class="skill-pill managed">网关托管</span>' : '<span class="skill-pill">本地发现</span>'}
                    <span class="skill-pill ${skill.installed ? 'installed' : 'missing'}">${skill.installed ? '已安装' : '未安装'}</span>
                </div>
            </article>
        `;
    }).join('');
}

function renderSkillDetail() {
    const host = document.getElementById('skills-detail');
    if (!host) return;
    const skill = getSkillByName(skillsLibraryState.selectedSkill);
    if (!skill) {
        host.innerHTML = `<div class="skill-detail-empty">从左侧选择一个技能，查看安装状态与说明。</div>`;
        return;
    }

    const tools = skill.tools || skillsLibraryState.tools || {};
    const presentIn = skill.presentIn || {};
    const rootByClient = { antigravity: 'antigravity', claude: 'claude', claudeDesktop3p: 'claudeDesktop3p', codex: 'central' };

    const customNames = typeof customClientNames === 'function' ? customClientNames() : [];
    const allCustomKeys = Array.from(new Set([
        ...customNames,
        ...Object.keys(presentIn).filter(k => !rootByClient[k] && k !== 'central')
    ]));

    const clientEntries: Array<{
        id: string;
        label: string;
        short: string;
        color: string;
        path: string;
        present: boolean;
        isCentral: boolean;
        isCopy: boolean;
    }> = Object.entries(tools).map(([tool, meta]: [string, any]) => {
        const rootId = rootByClient[tool] || tool;
        const present = tool === 'codex' ? Boolean(skill.installed) : Boolean(presentIn[rootId]);
        const displayName = clientDisplayName(tool);
        return {
            id: tool,
            label: displayName,
            short: (displayName || tool).slice(0, 1).toUpperCase(),
            color: meta.color || 'var(--text-primary)',
            path: meta.path || '',
            present,
            isCentral: tool === 'codex',
            isCopy: meta.mode === 'copy',
        };
    });

    for (const c of allCustomKeys) {
        if (!tools[c]) {
            const present = Boolean(presentIn[c]);
            const displayName = clientDisplayName(c);
            const stripped = c.replace(/[-_]/g, '');
            clientEntries.push({
                id: c,
                label: displayName,
                short: (displayName || c).slice(0, 1).toUpperCase(),
                color: 'var(--text-primary)',
                path: `~/.${stripped}/skills/${skill.name}`,
                present,
                isCentral: false,
                isCopy: false,
            });
        }
    }

    const clientRows = clientEntries.map((item) => {
        const action = item.present ? 'unlink' : 'link';
        const actionLabel = item.present ? (item.isCopy ? '移除' : '取消链接') : (item.isCopy ? '复制' : '链接');
        const modeKind = item.isCopy ? 'copy' : 'link';
        const linkBtn = item.isCentral ? '' : `<button class="btn" style="padding:4px 10px;font-size:12px;flex:0 0 auto;" onclick="linkSkillClient('${escapeHtml(skill.name)}','${escapeHtml(item.id)}','${action}','${modeKind}')">${actionLabel}</button>`;
        const isPathEdit = skillsLibraryState.pathEditClient === item.id;
        const isCustomClient = !['codex', 'claude', 'claudeDesktop3p', 'antigravity'].includes(item.id);
        const customPathBtn = isCustomClient
            ? `<button class="btn btn-xs" style="padding:1px 6px;font-size:11px;color:var(--text-muted);border:1px dashed var(--border-color);border-radius:4px;white-space:nowrap;flex:0 0 auto;" onclick="window.editSkillClientPath('${escapeHtml(item.id)}', '${escapeHtml(item.path)}')" title="自定义此客户端的 Skill 根目录">自定义路径</button>`
            : '';
        const pathContent = isPathEdit
            ? `
            <div class="skill-path-inline-edit" style="display:flex;gap:4px;margin-top:5px;align-items:center;">
                <input id="skill-path-input-${escapeHtml(item.id)}" class="input input-xs" style="font-family:monospace;font-size:11px;padding:3px 8px;flex:1;min-width:0;background:var(--card-bg);border:1px solid var(--primary-color);" value="${escapeHtml(skillsLibraryState.pathDraft || '')}" placeholder="留空使用默认目录" onkeydown="if(event.key==='Enter')window.saveSkillClientPath('${escapeHtml(item.id)}')" />
                <button class="btn btn-primary btn-xs" style="padding:2px 8px;font-size:11px;white-space:nowrap;flex:0 0 auto;" onclick="window.saveSkillClientPath('${escapeHtml(item.id)}')">保存</button>
                <button class="btn btn-xs" style="padding:2px 8px;font-size:11px;white-space:nowrap;flex:0 0 auto;" onclick="window.cancelSkillClientPath()">取消</button>
            </div>
            `
            : `
            <code class="path-pill skill-path-wrap" style="display:block;width:100%;margin-top:4px;box-sizing:border-box;">${escapeHtml(item.path)}</code>
            `;
        const badgeLabel = item.present ? '已安装' : '未安装';
        return `
        <div class="skill-mount-row" data-client="${escapeHtml(item.id)}">
            <div class="skill-mount-main">
                <div style="width:28px;height:28px;border-radius:8px;background:var(--input-bg);border:1px solid var(--border-color);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:12px;flex:0 0 auto;color:${escapeHtml(item.color)};">
                    ${escapeHtml(item.short)}
                </div>
                <div class="skill-mount-copy">
                    <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
                        <div style="font-size:13px;font-weight:600;color:var(--text-primary);">${escapeHtml(item.label)}</div>
                        ${customPathBtn}
                    </div>
                    ${pathContent}
                </div>
            </div>
            ${linkBtn}
            <span class="skill-pill skill-status-pill ${item.present ? 'installed' : 'missing'}">${badgeLabel}</span>
        </div>
        `;
    }).join('');

    const actions = [];
    if (skill.managed && !skill.installed) {
        actions.push(`<button class="btn btn-primary" onclick="installManagedSkill('${escapeHtml(skill.name)}')">安装到中央目录</button>`);
    }
    if (skill.canPromote || (skill.installed && !skill.managed)) {
        actions.push(`<button class="btn" onclick="promoteLocalSkillToManaged('${escapeHtml(skill.name)}')">转为网关托管</button>`);
    }
    if (!skill.centralReal && skill.installed) {
        actions.push(`<button class="btn btn-primary" onclick="unifySkillToCentral('${escapeHtml(skill.name)}')">统一到中央目录</button>`);
    }

    host.innerHTML = `
        <div class="skill-detail-header">
            <div class="skill-card-icon" style="width:42px;height:42px;font-size:20px;flex:0 0 auto;">${escapeHtml(skill.icon || '🧩')}</div>
            <div class="skill-detail-header-main">
                <h3>${escapeHtml(skill.title || skill.name)}</h3>
                <div class="skill-card-id">${escapeHtml(skill.name)}</div>
            </div>
            ${actions.length ? `<div class="skill-detail-header-actions">${actions.join('')}</div>` : ''}
        </div>
        <div class="skill-detail-summary">${escapeHtml(skill.summary || skill.description || '')}</div>
        <div class="skill-card-meta" style="margin-bottom:14px;">
            <span class="skill-pill">${escapeHtml(skill.categoryLabel || '其他')}</span>
            ${skill.managed ? '<span class="skill-pill managed">网关托管</span>' : '<span class="skill-pill">本地发现</span>'}
            <span class="skill-pill ${skill.installed ? 'installed' : 'missing'}">${skill.installed ? '已安装' : '未安装'}</span>
            ${skill.hasScripts ? '<span class="skill-pill">含 scripts</span>' : ''}
        </div>
        <div class="usage-guide" style="margin-bottom:12px;">
            <p>该 skill 的实际读取目录（按 central &gt; antigravity &gt; claude 优先）：</p>
            <p><code class="path-pill skill-path-wrap">${escapeHtml(skill.path || skill.skillDir || '')}</code></p>
            ${skill.managed ? `<p style="margin-top:8px;">项目托管源目录：</p><p><code class="path-pill skill-path-wrap">${escapeHtml(skill.projectSourceDir || (skillsLibraryState.managedRoot ? `${skillsLibraryState.managedRoot}/${skill.name}` : `lib/skills/${skill.name}`))}</code></p>` : ''}
        </div>
        <div style="font-size:12px;font-weight:600;color:var(--text-secondary);margin-bottom:8px;">客户端读取路径（参考）</div>
        <div class="skill-mount-list">${clientRows || '<div class="skill-detail-empty">暂无路径信息</div>'}</div>
    `;
}

function renderSkillsLibrary() {
    updateSkillsScopeChips();
    renderSkillsCategories();
    renderConsolidateTargets();
    renderSkillsList();
    renderSkillDetail();
}

async function refreshSkillsLibrary(force = false) {
    if (skillsLibraryState.loading) return;
    if (skillsLibraryState.loaded && !force) {
        renderSkillsLibrary();
        return;
    }
    skillsLibraryState.loading = true;
    try {
        const params = new URLSearchParams({
            q: skillsLibraryState.query || '',
            category: skillsLibraryState.category || 'all',
            scope: skillsLibraryState.scope || 'all',
        });
        const res = await fetch(`/v1/skills/library?${params.toString()}`);
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '加载失败');

        skillsLibraryState.loaded = true;
        skillsLibraryState.stats = data.stats || {};
        skillsLibraryState.categories = data.categories || [];
        skillsLibraryState.skills = data.skills || [];
        skillsLibraryState.allSkills = data.allSkills || data.skills || [];
        skillsLibraryState.tools = data.tools || {};
        skillsLibraryState.root = data.root || '';
        skillsLibraryState.managedRoot = data.managedRoot || '';

        if (!getSkillByName(skillsLibraryState.selectedSkill)) {
            skillsLibraryState.selectedSkill = skillsLibraryState.skills[0]?.name || skillsLibraryState.allSkills[0]?.name || '';
        }
        renderSkillsLibrary();
    } catch (err) {
        console.warn('加载技能库失败', err);
        showToast('加载技能库失败: ' + err.message, 'danger');
    } finally {
        skillsLibraryState.loading = false;
    }
}

window.onSkillsSearchInput = function(value) {
    skillsLibraryState.query = value || '';
    if (skillsSearchTimer) clearTimeout(skillsSearchTimer);
    skillsSearchTimer = setTimeout(() => {
        refreshSkillsLibrary(true);
    }, 200);
}

window.setSkillsScope = function(scope) {
    skillsLibraryState.scope = scope || 'all';
    refreshSkillsLibrary(true);
};

window.setSkillsCategory = function(category) {
    skillsLibraryState.category = category || 'all';
    refreshSkillsLibrary(true);
};

window.selectSkill = function(name) {
    skillsLibraryState.selectedSkill = name;
    renderSkillsList();
    renderSkillDetail();
};

window.installManagedSkill = async function(skillName) {
    try {
        const res = await fetch('/v1/skills/mount', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                skill: skillName,
                targets: { antigravity: false, claude: false, codex: true },
            }),
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '安装失败');
        await refreshSkillsLibrary(true);
        showToast(`已安装 ${skillName}`, 'success');
        return true;
    } catch (err) {
        showToast(`安装失败: ${err.message}`, 'danger');
        await refreshSkillsLibrary(true);
        return false;
    }
};

let skillConfirmResolver = null;
function showSkillConfirmModal(title, bodyHtml) {
    return new Promise((resolve) => {
        document.getElementById('skill-confirm-title').textContent = title;
        document.getElementById('skill-confirm-body').innerHTML = bodyHtml;
        const overlay = document.getElementById('skill-confirm-modal');
        overlay.classList.add('open');
        skillConfirmResolver = resolve;
    });
}
window.closeSkillConfirmModal = function(ok) {
    const overlay = document.getElementById('skill-confirm-modal');
    overlay.classList.remove('open');
    const resolver = skillConfirmResolver;
    skillConfirmResolver = null;
    if (resolver) resolver(ok);
};

let skillPromoteResolver = null;
let skillPromoteOriginalName = '';

window.promoteLocalSkillToManaged = async function(skillName) {
    const name = String(skillName || '').trim();
    if (!name) return false;
    skillPromoteOriginalName = name;
    document.getElementById('skill-promote-name').value = name;
    document.getElementById('skill-promote-title').value = '';
    document.getElementById('skill-promote-summary').value = '';
    document.getElementById('skill-promote-category').value = '';
    updateLeoBtnState();
    const overlay = document.getElementById('skill-promote-modal');
    overlay.classList.add('open');
    setTimeout(() => document.getElementById('skill-promote-name').focus(), 100);
    return new Promise((resolve) => { skillPromoteResolver = resolve; });
};

function updateLeoBtnState() {
    const input = document.getElementById('skill-promote-name');
    const btn = document.getElementById('skill-promote-leo-btn');
    const val = String(input.value || '').trim();
    if (val.startsWith('leo-')) {
        btn.textContent = 'leo- ✓';
        btn.classList.add('btn-primary');
    } else {
        btn.textContent = '+ leo-';
        btn.classList.remove('btn-primary');
    }
}

window.toggleLeoPrefix = function() {
    const input = document.getElementById('skill-promote-name');
    let val = String(input.value || '').trim();
    if (val.startsWith('leo-')) {
        val = val.slice(4);
    } else {
        val = 'leo-' + val;
    }
    input.value = val;
    updateLeoBtnState();
};

window.closeSkillPromoteModal = function() {
    const overlay = document.getElementById('skill-promote-modal');
    overlay.classList.remove('open');
    const resolver = skillPromoteResolver;
    skillPromoteResolver = null;
    if (resolver) resolver(false);
};

window.submitSkillPromote = async function() {
    const managedName = String(document.getElementById('skill-promote-name').value || '').trim();
    if (!managedName) { showToast('请填写托管名称', 'danger'); return; }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,120}$/.test(managedName)) {
        showToast('名称仅限字母、数字、连字符、点、下划线', 'danger');
        return;
    }
    const title = document.getElementById('skill-promote-title').value.trim();
    const summary = document.getElementById('skill-promote-summary').value.trim();
    const category = document.getElementById('skill-promote-category').value;
    const isRename = managedName !== skillPromoteOriginalName;

    const overlay = document.getElementById('skill-promote-modal');
    overlay.classList.remove('open');

    try {
        const res = await fetch('/v1/skills/promote', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                skill: skillPromoteOriginalName,
                managedName,
                title: title || undefined,
                summary: summary || undefined,
                category: category || undefined,
            }),
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '转换失败');
        skillsLibraryState.selectedSkill = managedName;
        await refreshSkillsLibrary(true);
        showToast(isRename
            ? `已将 ${skillPromoteOriginalName} 转为网关托管（${managedName}）`
            : `已将 ${managedName} 转为网关托管`, 'success');
        const resolver = skillPromoteResolver;
        skillPromoteResolver = null;
        if (resolver) resolver(true);
    } catch (err) {
        showToast(`转换失败: ${err.message}`, 'danger');
        await refreshSkillsLibrary(true);
        const resolver = skillPromoteResolver;
        skillPromoteResolver = null;
        if (resolver) resolver(false);
    }
};

window.linkSkillClient = async function(skillName, client, action, modeKind) {
    try {
        const res = await fetch('/v1/skills/link', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ skill: skillName, client, action }),
        });
        const data = await res.json();
        if (!data.success) throw new Error(data.error || '操作失败');
        await refreshSkillsLibrary(true);
        const displayName = clientDisplayName(client) || client;
        const isCopy = modeKind === 'copy';
        const msg = action === 'unlink'
            ? (isCopy ? `已从 ${displayName} 移除 ${skillName}` : `已从 ${displayName} 取消链接 ${skillName}`)
            : (isCopy ? `已复制 ${skillName} 到 ${displayName}` : `已链接 ${skillName} 到 ${displayName}`);
        showToast(msg, 'success');
        return true;
    } catch (err) {
        showToast(`操作失败: ${err.message}`, 'danger');
        await refreshSkillsLibrary(true);
        return false;
    }
};

window.toggleSkillClient = async function(skillName, client, enable) {
    const action = enable ? 'link' : 'unlink';
    return window.linkSkillClient(skillName, client, action);
};

(window as any).editSkillClientPath = function(client: string, currentPath?: string) {
    skillsLibraryState.pathEditClient = client;
    const current = String(currentPath || '').trim();
    const defaultVal = `~/.${client.replace(/[-_]/g, '')}/skills`;
    const selected = skillsLibraryState.selectedSkill;
    const strippedPath = current && selected && current.endsWith(`/${selected}`)
        ? current.slice(0, -(selected.length + 1))
        : (current || defaultVal);
    skillsLibraryState.pathDraft = strippedPath;
    renderSkillDetail();
    setTimeout(() => {
        const el = document.getElementById(`skill-path-input-${client}`) as HTMLInputElement | null;
        if (el) el.focus();
    }, 50);
};

(window as any).cancelSkillClientPath = function() {
    skillsLibraryState.pathEditClient = '';
    skillsLibraryState.pathDraft = '';
    renderSkillDetail();
};

(window as any).saveSkillClientPath = async function(client: string) {
    const el = document.getElementById(`skill-path-input-${client}`) as HTMLInputElement | null;
    const pathVal = el ? el.value.trim() : '';
    try {
        const res = await fetch('/v1/skills/client-path', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ client, path: pathVal }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || !data.success) {
            showToast(data.error || '保存 Skill 路径失败', 'error');
            return;
        }
        showToast(`已更新「${clientDisplayName(client)}」的 Skill 目录`, 'success');
        skillsLibraryState.pathEditClient = '';
        skillsLibraryState.pathDraft = '';
        await refreshSkillsLibrary(true);
    } catch (e) {
        showToast('保存 Skill 路径失败：网络错误', 'error');
    }
};

(window as any).renderSkillDetailModal = renderSkillDetail;
(window as any).renderSkillModal = renderSkillDetail;
(window as any).toggleSkillClient = window.toggleSkillClient;


async function loadSyncStatus() {
    try {
        const res = await fetch('/v1/sync/status');
        if (res.ok) {
            const data = await res.json();
            if (data.success) {
                const enableToggle = document.getElementById('sync-enable-toggle');
                const agTarget = document.getElementById('sync-target-antigravity');
                const claudeTarget = document.getElementById('sync-target-claude');
                const codexTarget = document.getElementById('sync-target-codex');
                const startDateInput = document.getElementById('sync-start-date');
                const endDateInput = document.getElementById('sync-end-date');
                const badge = document.getElementById('daemon-status-badge');
                const modelSelect = document.getElementById('sync-summary-model');

                if (enableToggle) enableToggle.checked = Boolean(data.enabled);
                if (data.targets) {
                    lastLoadedSyncTargets = {
                        antigravity: Boolean(data.targets.antigravity),
                        claude: Boolean(data.targets.claude),
                        codex: Boolean(data.targets.codex)
                    };
                }
                if (agTarget) agTarget.checked = Boolean(data.targets?.antigravity ?? data.symlinks?.antigravity);
                if (claudeTarget) claudeTarget.checked = Boolean(data.targets?.claude ?? data.symlinks?.claude);
                if (codexTarget) codexTarget.checked = Boolean(data.targets?.codex ?? data.symlinks?.codex);

                const grokAgTarget = document.getElementById('grok-target-antigravity');
                const grokClaudeTarget = document.getElementById('grok-target-claude');
                const grokCodexTarget = document.getElementById('grok-target-codex');

                if (grokAgTarget) grokAgTarget.checked = Boolean(data.grokImagineTargets?.antigravity ?? data.grokImagineSymlinks?.antigravity);
                if (grokClaudeTarget) grokClaudeTarget.checked = Boolean(data.grokImagineTargets?.claude ?? data.grokImagineSymlinks?.claude);
                if (grokCodexTarget) grokCodexTarget.checked = Boolean(data.grokImagineTargets?.codex ?? data.grokImagineSymlinks?.codex);

                if (startDateInput && data.dateRange?.startDate) startDateInput.value = data.dateRange.startDate;
                if (endDateInput && data.dateRange?.endDate) endDateInput.value = data.dateRange.endDate;

                setSummaryMode(data.summaryMode || 'rule');

                // Populate model dropdown with optgroups
                if (modelSelect) {
                    modelSelect.innerHTML = '';
                    const grouped = data.groupedModels || {};
                    let hasAnyModel = false;

                    for (const [key, group] of Object.entries(grouped)) {
                        if (group.models && group.models.length > 0) {
                            hasAnyModel = true;
                            const optGroup = document.createElement('optgroup');
                            optGroup.label = group.label;
                            group.models.forEach(m => {
                                const opt = document.createElement('option');
                                opt.value = m;
                                opt.textContent = m;
                                if (m === data.summaryModel) opt.selected = true;
                                optGroup.appendChild(opt);
                            });
                            modelSelect.appendChild(optGroup);
                        }
                    }

                    if (!hasAnyModel) {
                        const models = data.availableModels || [];
                        if (models.length === 0) {
                            const opt = document.createElement('option');
                            opt.value = 'claude-haiku-4-5';
                            opt.textContent = 'claude-haiku-4-5';
                            modelSelect.appendChild(opt);
                        } else {
                            models.forEach(m => {
                                const opt = document.createElement('option');
                                opt.value = m;
                                opt.textContent = m;
                                if (m === data.summaryModel) opt.selected = true;
                                modelSelect.appendChild(opt);
                            });
                        }
                    }
                }

                if (badge) {
                    if (data.daemonStatus?.isRunning || data.enabled) {
                        badge.textContent = '🟢 运行中';
                        badge.style.color = 'var(--success)';
                    } else {
                        badge.textContent = '⚪ 已关闭';
                        badge.style.color = 'var(--text-secondary)';
                    }
                }
            }
        }
    } catch (e) {
        console.warn('加载会话同步状态失败。');
    }
}

async function saveSyncConfig(source = 'sync') {
    const enabled = document.getElementById('sync-enable-toggle').checked;
    const targets = {
        antigravity: document.getElementById('sync-target-antigravity') ? document.getElementById('sync-target-antigravity').checked : Boolean(lastLoadedSyncTargets?.antigravity ?? true),
        claude: document.getElementById('sync-target-claude') ? document.getElementById('sync-target-claude').checked : Boolean(lastLoadedSyncTargets?.claude ?? true),
        codex: document.getElementById('sync-target-codex') ? document.getElementById('sync-target-codex').checked : Boolean(lastLoadedSyncTargets?.codex ?? true)
    };
    const grokImagineTargets = {
        antigravity: Boolean(document.getElementById('grok-target-antigravity')?.checked),
        claude: Boolean(document.getElementById('grok-target-claude')?.checked),
        codex: Boolean(document.getElementById('grok-target-codex')?.checked)
    };
    const startDate = document.getElementById('sync-start-date').value || null;
    const endDate = document.getElementById('sync-end-date').value || null;
    const dateRange = (startDate || endDate) ? { startDate, endDate } : null;
    const summaryModeInput = document.getElementById('sync-summary-mode-val');
    const summaryMode = summaryModeInput ? summaryModeInput.value : 'rule';
    const summaryModel = document.getElementById('sync-summary-model').value || '';

    try {
        const res = await fetch('/v1/sync/configure', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled, targets, grokImagineTargets, dateRange, summaryMode, summaryModel })
        });
        const data = await res.json();
        if (data.success) {
            const badge = document.getElementById('daemon-status-badge');
            if (badge) {
                if (enabled) {
                    badge.textContent = '🟢 运行中';
                    badge.style.color = 'var(--success)';
                } else {
                    badge.textContent = '⚪ 已关闭';
                    badge.style.color = 'var(--text-secondary)';
                }
            }
            if (source === 'skills') {
                showToast('🎨 预置技能 (Agent Skills) 挂载设置已成功保存并同步！', 'success');
            } else {
                showToast('🔄 会话同步设置、时间范围与摘要模式已成功保存并应用！', 'success');
            }
            // Keep skills library mount state aligned with session-sync settings.
            skillsLibraryState.loaded = false;
            if (activeClient === 'skills') {
                refreshSkillsLibrary(true);
            }
        } else {
            showToast('保存设置失败: ' + (data.error || '未知错误'), 'danger');
        }
    } catch (e) {
        showToast('网络请求失败: ' + e.message, 'danger');
    }
}

function formatModelMapping(mapping) {
    if (!mapping) return "";
    return Object.entries(mapping).map(([k, v]) => `${k}=${v}`).join(', ');
}

/* escapeHtml moved to dom.ts */

function typeLabel(type) {
    return ENDPOINT_TYPES.find(t => t.value === type)?.label || type || '未设置类型';
}

function shortUrl(url) {
    if (!url) return '未设置接口地址';
    try {
        const u = new URL(url);
        return u.host + (u.pathname === '/' ? '' : u.pathname.replace(/\/$/, ''));
    } catch {
        return url;
    }
}

function endpointSelection(client, index) {
    const endpoint = config.clients?.[client]?.endpoints?.[index];
    return { id: endpoint?.id || '', index };
}

function hasEndpointDraft(client, index) {
    return isEndpointDraft(
        persistedConfig,
        config,
        client,
        endpointSelection(client, index),
    );
}

function persistedEndpointIndex(client, endpointId) {
    if (!endpointId) return -1;
    return (persistedConfig.clients?.[client]?.endpoints || [])
        .findIndex(endpoint => endpoint.id === endpointId);
}

function updateSelectedDraftIndicators() {
    if (!selectedEndpoint) return;
    const hasDraft = hasEndpointDraft(
        selectedEndpoint.client,
        selectedEndpoint.index,
    );
    const badge = document.getElementById('selected-endpoint-draft-badge');
    const discard = document.getElementById('discard-endpoint-draft');
    if (badge) badge.hidden = !hasDraft;
    if (discard) discard.hidden = !hasDraft;
}

function createEndpointSummaryHTML(client, index, ep) {
    const isVisionFallback = ep.purpose === 'vision_fallback';
    const isWebSearch = ep.purpose === 'web_search';
    const isEmbedding = ep.purpose === 'embedding';
    const isMedia = isMediaEndpoint(ep);
    const mediaPurpose = mediaPurposeDefinition(ep.purpose);
    const mediaProvider = mediaProviderDefinition(ep.provider);
    const isMediaSubscription = isMedia && mediaProvider.subscription;
    const isCapabilityNode = isVisionFallback || isWebSearch || isEmbedding || isMedia;
    const isDisabled = ep.enabled === false;
    const name = escapeHtml(ep.name || `节点 ${index + 1}`);
    const type = escapeHtml(isEmbedding ? 'OpenAI Embeddings 协议' : (isMedia ? `${mediaPurpose?.groupTitle || '媒体'} · ${mediaProvider.label}` : typeLabel(ep.type)));
    const url = escapeHtml(isMedia ? shortUrl(mediaProviderBaseUrl(ep)) : (ep.type === 'quick' ? 'AWS Quick 本地代理 · 自动鉴权' : (ep.type === 'antigravity' ? 'Google v1internal gRPC · OAuth' : (ep.type === 'codex-subscription' ? 'ChatGPT Codex · 本地订阅' : (ep.type === 'workbuddy' ? `WorkBuddy 账号池 (${(ep.accounts?.length) || 1} 账号)` : (ep.type === 'ofm' ? 'OFM 本地多渠道网关 · 自动鉴权' : shortUrl(ep.base_url)))))));
    const models = Array.isArray(ep.models) ? ep.models : [];
    const mappingCount = Object.keys(ep.model_mapping || {}).length;
    const previewModels = models.slice(0, 3).map(m =>
        `<span class="tag">${escapeHtml(m)}</span>`
    ).join('');
    const moreModels = models.length > 3
        ? `<span class="badge">+${models.length - 3}</span>`
        : '';
    const defaultTitle = ep.is_default ? '当前默认节点' : '设为默认节点';
    const defaultClass = ep.is_default ? 'node-card-action is-default' : 'node-card-action';
    const hasDraft = hasEndpointDraft(client, index);

    return `
        <div class="node-card ${isDisabled ? 'is-disabled' : ''} ${hasDraft ? 'has-draft' : ''}" id="ep-${client}-${index}" role="button" tabindex="0"
             onclick="openEndpoint('${client}', ${index})"
             onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openEndpoint('${client}', ${index});}">
            <div class="node-card-top">
                <div class="node-card-title-row">
                    <div class="node-card-title">${name}</div>
                    ${hasDraft ? '<span class="draft-badge">未保存</span>' : ''}
                </div>
                <div class="node-card-actions" onclick="event.stopPropagation()">
                    ${isCapabilityNode ? `<label class="node-card-switch" title="${(!isDisabled) ? '禁用此节点' : '启用此节点'}">
                        <input type="checkbox" ${!isDisabled ? 'checked' : ''}
                            onchange="toggleEndpointEnabled(event, '${client}', ${index}, this)">
                        <span class="node-card-switch-track" aria-hidden="true"></span>
                    </label>` : `<label class="node-card-switch" title="${ep.expose_models ? '从模型列表隐藏此节点' : '在模型列表展示此节点'}">
                        <input type="checkbox" ${ep.expose_models ? 'checked' : ''}
                            onchange="toggleEndpointExposure(event, '${client}', ${index}, this)">
                        <span class="node-card-switch-track" aria-hidden="true"></span>
                    </label>`}
                    ${isCapabilityNode ? (isWebSearch ? `<button type="button" class="${defaultClass}" title="${ep.is_default ? '当前默认联网搜索节点' : '设为默认联网搜索节点'}"
                        onclick="event.stopPropagation(); setAsDefaultWebSearch('${client}', ${index})">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="${ep.is_default ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>
                        </svg>
                    </button>` : (isEmbedding ? `<button type="button" class="${defaultClass}" title="${ep.is_default ? '当前默认向量模型节点' : '设为默认向量模型节点'}"
                        onclick="event.stopPropagation(); setAsDefaultEmbedding('${client}', ${index})">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="${ep.is_default ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>
                        </svg>
                    </button>` : '')) : `<button type="button" class="${defaultClass}" title="${defaultTitle}"
                        onclick="event.stopPropagation(); setAsDefault('${client}', ${index})">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="${ep.is_default ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon>
                        </svg>
                    </button>`}
                    <button type="button" class="node-card-action danger" title="删除节点"
                        onclick="event.stopPropagation(); removeEndpoint('${client}', ${index})">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                            <polyline points="3 6 5 6 21 6"></polyline>
                            <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
                        </svg>
                    </button>
                </div>
            </div>
            <div class="node-card-meta">
                <div class="node-card-row">
                    <span class="badge">${type}</span>
                    ${isVisionFallback ? '<span class="badge badge-default">视觉兜底</span>' : ''}
                    ${isWebSearch ? '<span class="badge badge-default">联网搜索</span>' : ''}
                    ${isEmbedding ? '<span class="badge badge-default">向量模型</span>' : ''}
                    ${isMedia ? `<span class="badge badge-default">${escapeHtml(mediaPurpose?.groupTitle || '媒体')}</span>` : ''}
                    ${ep.is_default ? '<span class="badge badge-default">默认</span>' : ''}
                    ${isDisabled ? '<span class="badge" style="background: var(--input-bg); color: var(--text-secondary);">已禁用</span>' : ''}
                    ${(isWebSearch || (isMedia ? !isMediaSubscription : (ep.type !== 'antigravity' && ep.type !== 'codex-subscription' && ep.type !== 'ofm')))
                        ? (() => {
                            if (!ep.has_api_key) {
                                return '<span class="badge badge-key-missing" title="未配置密钥"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.778-7.778zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"></path></svg>未配置</span>';
                            }
                            const keyLabels = ep.api_keys?.length
                                ? ep.api_keys.map(item => String(item?.label || '').trim()).filter(Boolean)
                                : (ep.api_key_label ? [String(ep.api_key_label).trim()] : []);
                            const keyTitle = keyLabels.length
                                ? `已配置密钥：${keyLabels.join('、')}`
                                : '已配置密钥';
                            const keyText = !ep.api_keys?.length && keyLabels.length === 1
                                ? `已配置 · ${keyLabels[0]}`
                                : (ep.api_keys?.length > 1
                                    ? `已配置 (${ep.api_keys.length} 密钥)`
                                    : '已配置');
                            return `<span class="badge badge-key-configured" title="${escapeHtml(keyTitle)}"><svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.778-7.778zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"></path></svg><span class="badge-key-text">${escapeHtml(keyText)}</span></span>`;
                        })()
                        : ''}
                </div>
                <div class="node-card-row">
                    <span class="mono" title="${escapeHtml(isWebSearch ? (ep.provider || 'tavily') : (isMedia ? mediaProviderBaseUrl(ep) : (ep.base_url || '')))}">${isWebSearch ? escapeHtml(ep.provider || 'tavily') : url}</span>
                </div>
                <div class="node-card-models">
                    ${isWebSearch
                        ? `<span class="badge">${escapeHtml(ep.options?.search_depth || 'basic')}</span><span class="badge">top ${escapeHtml(String(ep.options?.max_results ?? 5))}</span>`
                        : (isEmbedding
                            ? `<span class="badge">${escapeHtml(ep.embedding_model || '向量模型')}</span>${ep.dimensions ? `<span class="badge">${ep.dimensions}维</span>` : ''}`
                            : (previewModels || '<span class="badge">暂无上游模型</span>'))}
                    ${(isWebSearch || isEmbedding) ? '' : moreModels}
                </div>
            </div>
            <div class="node-card-footer">
                <span>${isCapabilityNode
                    ? `${escapeHtml(isWebSearch ? (ep.provider || 'tavily') : (isEmbedding ? (ep.embedding_model || '向量模型') : (isMedia ? mediaProvider.label : (ep.vision_model || '视觉兜底'))))}${isDisabled ? ' · 已禁用' : ' · 已启用'}`
                    : `${models.length} 模型 · ${mappingCount} 映射`}</span>
                <span class="node-card-cta">打开配置 →</span>
            </div>
        </div>
    `;
}

function createEndpointDetailHTML(client, index, ep) {
    const isVisionFallback = ep.purpose === 'vision_fallback';
    const isWebSearch = ep.purpose === 'web_search';
    const isEmbedding = ep.purpose === 'embedding';
    const isMedia = isMediaEndpoint(ep);
    const mediaPurpose = mediaPurposeDefinition(ep.purpose);
    const mediaProvider = mediaProviderDefinition(ep.provider);
    const isMediaSubscription = isMedia && mediaProvider.subscription;
    const isCapabilityNode = isVisionFallback || isWebSearch || isEmbedding || isMedia;
    const availableTypes = isEmbedding
        ? [{ value: 'openai-chat', label: 'OpenAI Embeddings 协议' }]
        : (client === 'code' || client === 'desktop')
        ? ENDPOINT_TYPES.filter(t => ['anthropic', 'openai-chat', 'workbuddy', 'ofm', 'quick', 'grok', 'codex-subscription'].includes(t.value))
        : ENDPOINT_TYPES.filter(t => [...CODEX_ENDPOINT_TYPE_VALUES, 'codex-subscription'].includes(t.value));

    const typeOptions = availableTypes.map(t =>
        `<option value="${t.value}" ${ep.type === t.value ? 'selected' : ''}>${t.label}</option>`
    ).join('');
    const webSearchProviders = [
        { value: 'tavily', label: 'Tavily' },
    ];
    const webSearchProviderOptions = webSearchProviders.map(p =>
        `<option value="${p.value}" ${(ep.provider || 'tavily') === p.value ? 'selected' : ''}>${p.label}</option>`
    ).join('');
    const mediaProviderOptions = MEDIA_PROVIDERS.map(provider =>
        `<option value="${provider.value}" ${mediaProvider.value === provider.value ? 'selected' : ''}>${provider.label}</option>`
    ).join('');

    const title = escapeHtml(ep.name || `节点 ${index + 1}`);
    const copyProtocolHint = getCopyProtocolHint(ep.id);
    const hasDraft = hasEndpointDraft(client, index);

    return `
        <div class="detail-view">
            <div class="detail-toolbar">
                <div class="detail-toolbar-left">
                    <button class="btn btn-sm" onclick="closeEndpointDetail()" title="返回节点列表，保留未保存修改">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>
                        返回
                    </button>
                    <div>
                        <div class="detail-title">${title}</div>
                        <div class="detail-subtitle">
                            节点 ${index + 1} · 完整配置
                            <span id="selected-endpoint-draft-badge" class="draft-badge" ${hasDraft ? '' : 'hidden'}>未保存</span>
                        </div>
                    </div>
                </div>
                <div class="detail-actions">
                    <button
                        id="discard-endpoint-draft"
                        class="btn btn-sm"
                        ${hasDraft ? '' : 'hidden'}
                        onclick="discardEndpointDraft('${client}', ${index})">
                        放弃修改
                    </button>
                    <button
                        class="btn btn-sm btn-primary"
                        id="save-node-${client}-${index}"
                        onclick="saveNode('${client}', ${index})">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path><polyline points="17 21 17 13 7 13 7 21"></polyline><polyline points="7 3 7 8 15 8"></polyline></svg>
                        保存节点
                    </button>
                    ${isCapabilityNode ? (isWebSearch ? `<label class="btn btn-sm detail-default-action ${ep.is_default ? 'is-active' : ''}">
                        <input class="detail-default-input" type="radio" name="default-search-${client}" ${ep.is_default ? 'checked' : ''} onchange="setAsDefaultWebSearch('${client}', ${index})">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="${ep.is_default ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
                        ${ep.is_default ? '默认搜索' : '设为默认搜索'}
                    </label>` : (isEmbedding ? `<label class="btn btn-sm detail-default-action ${ep.is_default ? 'is-active' : ''}">
                        <input class="detail-default-input" type="radio" name="default-embedding-${client}" ${ep.is_default ? 'checked' : ''} onchange="setAsDefaultEmbedding('${client}', ${index})">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="${ep.is_default ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
                        ${ep.is_default ? '默认向量节点' : '设为默认向量节点'}
                    </label>` : '')) : `<label class="btn btn-sm detail-default-action ${ep.is_default ? 'is-active' : ''}">
                        <input class="detail-default-input" type="radio" name="default-${client}" ${ep.is_default ? 'checked' : ''} onchange="setAsDefault('${client}', ${index})">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="${ep.is_default ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg>
                        ${ep.is_default ? '默认节点' : '设为默认'}
                    </label>`}
                    <button class="btn btn-sm btn-danger" onclick="removeEndpoint('${client}', ${index})">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>删除</button>
                </div>
            </div>
            ${copyProtocolHint ? `
            <div class="protocol-hint" role="status">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="16" x2="12" y2="12"></line><line x1="12" y1="8" x2="12.01" y2="8"></line></svg>
                <span>${escapeHtml(copyProtocolHint)}</span>
            </div>
            ` : ''}
            <div class="card" id="ep-${client}-${index}">
                <div class="form-grid">
                    <div class="form-group full">
                        <label>节点 ID（密钥索引，只读）</label>
                        <input class="mono endpoint-id" type="text" value="${escapeHtml(ep.id || '')}" readonly>
                    </div>
                    <div class="form-group">
                        <label>名称</label>
                        <input type="text" id="input-name-${client}-${index}" value="${escapeHtml(ep.name || '')}" placeholder="例如：OpenRouter" onchange="updateEndpoint('${client}', ${index}, 'name', this.value)">
                    </div>
                    ${isWebSearch ? `
                    <div class="form-group">
                        <label>搜索提供商</label>
                        <select onchange="updateEndpoint('${client}', ${index}, 'provider', this.value)">
                            ${webSearchProviderOptions}
                        </select>
                    </div>
                    <div class="form-group">
                        <label>启用状态</label>
                        <select onchange="updateEndpoint('${client}', ${index}, 'enabled', this.value === 'true')">
                            <option value="true" ${ep.enabled !== false ? 'selected' : ''}>已启用</option>
                            <option value="false" ${ep.enabled === false ? 'selected' : ''}>已关闭</option>
                        </select>
                    </div>
                    ` : isMedia ? `
                    <div class="form-group">
                        <label>媒体类型</label>
                        <input type="text" value="${escapeHtml(mediaPurpose?.groupTitle || '媒体')}" readonly>
                    </div>
                    <div class="form-group">
                        <label>提供商</label>
                        <select onchange="updateMediaProvider('${client}', ${index}, this.value)">
                            ${mediaProviderOptions}
                        </select>
                    </div>
                    <div class="form-group">
                        <label>启用状态</label>
                        <select onchange="updateEndpoint('${client}', ${index}, 'enabled', this.value === 'true')">
                            <option value="true" ${ep.enabled !== false ? 'selected' : ''}>已启用</option>
                            <option value="false" ${ep.enabled === false ? 'selected' : ''}>已关闭</option>
                        </select>
                    </div>
                    <div class="form-group full">
                        <label>接口地址 (Base URL)</label>
                        <input class="mono" type="text" value="${escapeHtml(mediaProviderBaseUrl(ep))}" ${isMediaSubscription ? 'readonly' : ''} onchange="updateEndpoint('${client}', ${index}, 'base_url', this.value)">
                    </div>
                    ` : `
                    <div class="form-group">
                        <label>类型</label>
                        <select ${isEmbedding ? 'disabled' : ''} onchange="updateEndpoint('${client}', ${index}, 'type', this.value)">
                            ${typeOptions}
                        </select>
                    </div>
                    ${(ep.type === 'antigravity' || ep.type === 'codex-subscription') ? `
                    <div class="form-group full">
                        <label>上游协议</label>
                        <div class="usage-guide" style="margin:0;">
                            <p style="margin:0;">${ep.type === 'codex-subscription' ? 'Codex 订阅走 chatgpt.com backend-api/codex/responses，读取本机 ~/.codex/auth.json，不需要 Base URL 或 API Key。请到迷你工具「接入 Codex 订阅」确认登录态。' : 'Antigravity 走 Google Cloud Code v1internal gRPC，使用本地 OAuth 订阅鉴权，不需要 Base URL 或 API Key。请到迷你工具「接入 Antigravity 订阅」完成登录。'}</p>
                        </div>
                    </div>
                    ` : (ep.type === 'workbuddy') ? (() => {
                        return `
                        <div class="form-group full">
                            <!-- Legacy UV / Command Conflict Banner -->
                            <div id="wb-legacy-uv-banner-${client}-${index}" style="display:none; margin-bottom:12px; padding:12px 14px; border-radius:8px; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
                                <div id="wb-legacy-uv-content-${client}-${index}" style="font-size:12px; flex:1; min-width:260px;"></div>
                                <div id="wb-legacy-uv-actions-${client}-${index}" style="display:flex; gap:8px; align-items:center;"></div>
                            </div>

                            <!-- Overview & Control Hero Bar -->
                            <div class="card wb-config-card" style="margin-bottom:14px;">
                                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
                                    <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                                        <div style="width:36px; height:36px; border-radius:8px; background:linear-gradient(135deg, #2563eb, #7c3aed); display:flex; align-items:center; justify-content:center; color:white; flex-shrink:0; box-shadow:0 2px 6px rgba(37,99,235,0.2);">
                                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2a2 2 0 0 1 2 2v2a2 2 0 0 1-2 2 2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z"></path><rect x="4" y="8" width="16" height="12" rx="2"></rect><circle cx="9" cy="14" r="1"></circle><circle cx="15" cy="14" r="1"></circle></svg>
                                        </div>
                                        <div>
                                            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                                                <label style="margin:0; font-weight:700; font-size:14px; color:var(--text-primary);">WorkBuddy 智能体池驱动</label>
                                                <span id="wb-sys-info-${client}-${index}" class="wb-config-path">系统检测中...</span>
                                                <span id="wb-service-status-${client}-${index}" class="badge" style="font-size:11.5px;">检测中...</span>
                                            </div>
                                            <div id="wb-driver-path-${client}-${index}" style="font-size:11.5px; color:var(--text-muted); margin-top:2px;">
                                                驱动核心: 检测中...
                                            </div>
                                        </div>
                                    </div>
                                    <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
                                        <button type="button" id="wb-btn-scan-${client}-${index}" class="btn btn-sm btn-outline" title="扫描排查本机是否存在冲突的旧版 workbuddy2api 指令、uv/pipx 工具或残留环境" onclick="scanWorkbuddyLegacyCommands('${client}', ${index}, this)">
                                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right:4px;"><circle cx="11" cy="11" r="8"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
                                            检测旧指令
                                        </button>
                                        <button type="button" id="wb-btn-service-${client}-${index}" class="btn btn-sm btn-outline" title="检测并拉起/重启本地核心驱动" onclick="restartWorkbuddyAccountService('${client}', ${index})">
                                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right:4px;"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                                            启动服务
                                        </button>
                                        <button type="button" class="btn btn-sm btn-outline" title="刷新状态" onclick="pollWorkbuddyStatus('${client}', ${index})">
                                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>
                                        </button>
                                    </div>
                                </div>
                            </div>

                            <!-- Automation & Policy Card with Smooth Toggle Switch -->
                            <div class="card wb-config-card" style="margin-bottom:16px;">
                                <div class="wb-config-header">
                                    <div class="wb-config-title">
                                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
                                        <span>自动化运维 & 提示词策略</span>
                                    </div>
                                    <span class="wb-config-path">~/.workbuddy2api/config.json</span>
                                </div>
                                <div class="wb-settings-grid">
                                    <div class="wb-select-field">
                                        <label class="wb-select-label" for="wb-cfg-prompt-mode-${client}-${index}">提示词策略 (Prompt Mode)</label>
                                        <select id="wb-cfg-prompt-mode-${client}-${index}" class="wb-select-input" onchange="updateWorkbuddyConfigField('${client}', ${index}, 'prompt_mode', this.value)">
                                            <option value="passthrough" selected>透传模式 (passthrough - 推荐，零干预原始提示词)</option>
                                            <option value="append">增强模式 (append - 追加 CodeBuddy 角色指令)</option>
                                            <option value="custom">替换模式 (custom - 覆盖为系统预设提示词)</option>
                                        </select>
                                        <div class="wb-select-hint">透传模式下原样转发客户端输入，保障与 Claude / OpenAI 行为一致。</div>
                                    </div>
                                    <div class="wb-switches-group">
                                        <div class="wb-switch-row">
                                            <label class="wb-switch-text" for="wb-cfg-checkin-${client}-${index}">
                                                <span class="wb-switch-title">自动每日签到</span>
                                                <span class="wb-switch-desc">默认开启 · 定时 09:00 / 21:00 自动打卡领取积分</span>
                                            </label>
                                            <label class="wb-switch">
                                                <input type="checkbox" id="wb-cfg-checkin-${client}-${index}" checked onchange="updateWorkbuddyConfigField('${client}', ${index}, 'checkin_enabled', this.checked)">
                                                <span class="wb-slider"></span>
                                            </label>
                                        </div>
                                        <div class="wb-switch-row">
                                            <label class="wb-switch-text" for="wb-cfg-keepalive-${client}-${index}">
                                                <span class="wb-switch-title">活跃度保活</span>
                                                <span class="wb-switch-desc">默认开启 · 定时向服务发心跳，防止 Token 凭据过期</span>
                                            </label>
                                            <label class="wb-switch">
                                                <input type="checkbox" id="wb-cfg-keepalive-${client}-${index}" checked onchange="updateWorkbuddyConfigField('${client}', ${index}, 'keepalive_enabled', this.checked)">
                                                <span class="wb-slider"></span>
                                            </label>
                                        </div>
                                    </div>
                                </div>
                            </div>

                            <!-- Account Pool Header -->
                            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px; flex-wrap:wrap; gap:10px;">
                                <div>
                                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                                        <label style="margin:0; font-weight:700; font-size:14px; color:var(--text-primary);">已接入账号池</label>
                                        <span class="badge" id="wb-stat-summary-${client}-${index}" style="font-size:11.5px;">检测中...</span>
                                        <span class="badge badge-success" style="font-size:11px;" title="基于 conversation_id 自动粘滞同一账号，避免多轮问答上下文错乱">原生会话保持</span>
                                    </div>
                                    <div class="subtext" style="color:var(--text-muted); font-size:12px; margin-top:3px;">
                                        所有账号共享节点模型列表；请求自动轮询调度，遇 403/429 自动在池内故障转移。
                                    </div>
                                </div>
                                <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
                                    <div style="display:inline-flex; border-radius:6px; overflow:hidden; border:1px solid rgba(99,102,241,0.3);">
                                        <button type="button" class="btn btn-sm btn-primary" style="border-radius:0; border:none;" title="唤起腾讯 CodeBuddy 国际版 (workbuddy.ai) 网页授权" onclick="triggerWorkbuddyAccountLogin('${client}', ${index}, 'global')">
                                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin-right:4px;"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
                                            + 一键登录(国际版)
                                        </button>
                                        <button type="button" class="btn btn-sm" style="border-radius:0; border:none; border-left:1px solid rgba(255,255,255,0.25); background:#3730a3; color:white; padding:0 8px; font-size:12px;" title="复制国际版授权链接（适合在无痕模式或其它浏览器中登录第二个账号）" onclick="triggerWorkbuddyAccountLogin('${client}', ${index}, 'global', true)">
                                            复制链接
                                        </button>
                                    </div>
                                    <div style="display:inline-flex; border-radius:6px; overflow:hidden; border:1px solid var(--border-color);">
                                        <button type="button" class="btn btn-sm btn-outline" style="border-radius:0; border:none;" title="唤起腾讯 CodeBuddy 国内版 (copilot.tencent.com) 网页授权" onclick="triggerWorkbuddyAccountLogin('${client}', ${index}, 'cn')">
                                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="margin-right:4px;"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
                                            + 一键登录(国内版)
                                        </button>
                                        <button type="button" class="btn btn-sm btn-outline" style="border-radius:0; border:none; border-left:1px solid var(--border-color); padding:0 8px; font-size:12px;" title="复制国内版授权链接（适合在无痕模式或其它浏览器中登录第二个账号）" onclick="triggerWorkbuddyAccountLogin('${client}', ${index}, 'cn', true)">
                                            复制链接
                                        </button>
                                    </div>
                                </div>
                            </div>

                            <!-- Accounts Container -->
                            <div class="wb-accounts-container" id="wb-account-list-${client}-${index}" style="display:flex; flex-direction:column; gap:8px;">
                                <div style="padding:16px; text-align:center; color:var(--text-muted); font-size:13px; background:var(--bg-secondary); border-radius:8px; border:1px dashed var(--border-color);">
                                    正在检测账号池状态...
                                </div>
                            </div>
                        </div>
                        `;
                    })() : (ep.type === 'ofm') ? (() => {
                        return `
                        <div class="form-group full">
                            <!-- Overview & Control Hero Bar -->
                            <div class="card wb-config-card" style="margin-bottom:14px;">
                                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
                                    <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                                        <div style="width:36px; height:36px; border-radius:8px; background:linear-gradient(135deg, #0ea5e9, #10b981); display:flex; align-items:center; justify-content:center; color:white; flex-shrink:0; box-shadow:0 2px 6px rgba(14,165,233,0.22);">
                                            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2L2 7l10 5 10-5-10-5z"></path><path d="M2 17l10 5 10-5"></path><path d="M2 12l10 5 10-5"></path></svg>
                                        </div>
                                        <div>
                                            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                                                <span style="font-weight:700; font-size:14px; color:var(--text-primary);">OFM 多渠道免费池驱动</span>
                                                <span id="ofm-version-badge-${client}-${index}" class="wb-config-path">版本检测中...</span>
                                                <span id="ofm-service-status-${client}-${index}" class="badge" style="font-size:11.5px;">检测中...</span>
                                            </div>
                                            <div id="ofm-driver-path-${client}-${index}" style="font-size:11.5px; color:var(--text-muted); margin-top:2px;">
                                                数据目录: ~/.shrimp/providers/ofm
                                            </div>
                                        </div>
                                    </div>
                                    <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
                                        <button type="button" id="ofm-btn-check-update-${client}-${index}" class="btn btn-sm btn-outline" title="通过本机代理检查 GitHub 上的最新 OFM 核心" onclick="checkOfmCoreUpdate('${client}', ${index})">
                                            检查更新
                                        </button>
                                        <button type="button" id="ofm-btn-apply-update-${client}-${index}" class="btn btn-sm btn-primary" title="通过本机代理从 GitHub 下载更新 bin/ofm 核心运行时" onclick="applyOfmCoreUpdate('${client}', ${index})">
                                            更新 OFM 核心
                                        </button>
                                        <button type="button" id="ofm-btn-service-${client}-${index}" class="btn btn-sm btn-outline" title="检测并拉起/重启本地 OFM 服务" onclick="restartOfmService('${client}', ${index})">
                                            启动服务
                                        </button>
                                        <button type="button" class="btn btn-sm btn-outline" title="刷新状态" onclick="pollOfmStatus('${client}', ${index})">
                                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>
                                        </button>
                                    </div>
                                </div>
                                <div id="ofm-update-status-${client}-${index}" style="display:none; margin-top:10px; padding:8px 10px; border-radius:6px; font-size:12px; background:var(--bg-secondary); border:1px solid var(--border-color);"></div>
                            </div>

                            <!-- Auto Check-in & Credits Card (using wb-switch toggle) -->
                            <div class="card wb-config-card" style="margin-bottom:16px;">
                                <div class="wb-config-header">
                                    <div class="wb-config-title">
                                        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
                                        <span>自动签到 & 积分策略</span>
                                    </div>
                                    <div style="display:flex; align-items:center; gap:8px;">
                                        <span class="wb-config-path">~/.shrimp/providers/ofm</span>
                                        <button type="button" id="ofm-btn-claim-${client}-${index}" class="btn btn-sm btn-outline" onclick="claimOfmCredits('${client}', ${index})">
                                            一键领取今日积分
                                        </button>
                                    </div>
                                </div>
                                <div class="wb-switch-row">
                                    <label class="wb-switch-text" for="ofm-cfg-checkin-${client}-${index}" style="text-transform:none; letter-spacing:normal;">
                                        <span class="wb-switch-title">自动每日签到</span>
                                        <span class="wb-switch-desc">默认开启 · 自动为 Qoder、TRAE、Raccoon、Loomy 等已登录账号定时签到领积分</span>
                                    </label>
                                    <label class="wb-switch" style="text-transform:none;">
                                        <input type="checkbox" id="ofm-cfg-checkin-${client}-${index}" checked onchange="toggleOfmAutoCheckin('${client}', ${index}, this.checked)">
                                        <span class="wb-slider"></span>
                                    </label>
                                </div>
                            </div>

                            <!-- Account Pool Header -->
                            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:12px; flex-wrap:wrap; gap:10px;">
                                <div>
                                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                                        <span style="font-weight:700; font-size:14px; color:var(--text-primary);">已登录渠道账号池</span>
                                        <span class="badge" id="ofm-stat-summary-${client}-${index}" style="font-size:11.5px;">检测中...</span>
                                    </div>
                                    <div class="subtext" style="color:var(--text-muted); font-size:12px; margin-top:3px;">
                                        推荐登录 ZCode (GLM-5.3)、Qoder 中国版 (GLM-5.3 / DeepSeek-V4-Pro)、TRAE (DeepSeek-V4-Pro)；登录后点击上方「获取模型」即可拉取。
                                    </div>
                                </div>
                                <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
                                    <select id="ofm-login-provider-${client}-${index}" class="wb-select-input" style="width:auto; min-width:220px; height:32px; padding:0 10px;">
                                        <option value="zcode">ZCode 智谱 (GLM-5.3 / Flash)</option>
                                        <option value="qodercn">Qoder 中国版 (GLM-5.3 / DeepSeek-V4-Pro)</option>
                                        <option value="qoder">Qoder 国际版 (GLM-5.3 / DeepSeek-V4-Pro)</option>
                                        <option value="trae">TRAE 字节 (DeepSeek-V4-Pro / GLM-5.2)</option>
                                        <option value="lobsterai">LobsterAI 有道 (deepseek-v4-pro / glm-5.2)</option>
                                        <option value="raccoon">Raccoon 商汤 (GLM-5-3 / Kimi-K3)</option>
                                        <option value="loomy">Loomy 讯飞 (GLM-5.3-Flash / DeepSeek)</option>
                                        <option value="minimax">MiniMax Code (MiniMax-M3)</option>
                                        <option value="cline">Cline (mimo-v2.6-flash)</option>
                                        <option value="gemini">Gemini Code Assist</option>
                                    </select>
                                    <div style="display:inline-flex; border-radius:6px; overflow:hidden; border:1px solid rgba(14,165,233,0.35);">
                                        <button type="button" class="btn btn-sm btn-primary" style="border-radius:0; border:none;" onclick="triggerOfmAccountLogin('${client}', ${index}, false)">
                                            + 网页 / 扫码登录
                                        </button>
                                        <button type="button" class="btn btn-sm" style="border-radius:0; border:none; border-left:1px solid rgba(255,255,255,0.25); background:#0369a1; color:white; padding:0 10px; font-size:12px;" onclick="triggerOfmAccountLogin('${client}', ${index}, true)">
                                            复制链接
                                        </button>
                                    </div>
                                </div>
                            </div>

                            <div class="wb-accounts-container" id="ofm-account-list-${client}-${index}" style="display:flex; flex-direction:column; gap:8px;">
                                <div style="padding:16px; text-align:center; color:var(--text-muted); font-size:13px; background:var(--bg-secondary); border-radius:8px; border:1px dashed var(--border-color);">
                                    正在检测 OFM 账号池状态...
                                </div>
                            </div>
                        </div>
                        `;
                    })() : `
                    <div class="form-group full">
                        <label>接口地址 (Base URL)</label>
                        <input class="mono" type="text" value="${escapeHtml(ep.base_url || '')}" placeholder="https://api.openai.com/v1" onchange="updateEndpoint('${client}', ${index}, 'base_url', this.value)">
                    </div>
                    <div class="form-group full">
                        <label>鉴权方式</label>
                        <select onchange="updateEndpoint('${client}', ${index}, 'auth', this.value)">
                            <option value="bearer" ${(ep.auth || 'bearer') === 'bearer' ? 'selected' : ''}>Bearer Token</option>
                            <option value="x-api-key" ${ep.auth === 'x-api-key' ? 'selected' : ''}>x-api-key</option>
                            <option value="none" ${ep.auth === 'none' ? 'selected' : ''}>不发送密钥</option>
                        </select>
                    </div>
                    `}
                    `}
                    ${(isWebSearch || (isMedia ? !isMediaSubscription : (ep.type !== 'antigravity' && ep.type !== 'codex-subscription' && ep.type !== 'workbuddy' && ep.type !== 'ofm' && ep.type !== 'quick')))
                        ? renderEndpointKeyEditor(client, index, ep)
                        : ''}

                    ${(client === 'codex' || client === 'deeptutor') && !isCapabilityNode ? `
                    <div class="form-group full">
                        <label>Codex 能力</label>
                        <div class="capability-options">
                            <label class="capability-option">
                                <input
                                    class="capability-checkbox"
                                    id="capabilities-input-image-${client}-${index}"
                                    type="checkbox"
                                    ${ep.capabilities?.input_modalities?.includes('image') ? 'checked' : ''}
                                    onchange="updateCodexCapability('${client}', ${index}, 'image', this.checked)">
                                <span>图片输入</span>
                            </label>
                            <label class="capability-option">
                                <input
                                    class="capability-checkbox"
                                    id="capabilities-reasoning-${client}-${index}"
                                    type="checkbox"
                                    ${ep.capabilities?.reasoning ? 'checked' : ''}
                                    onchange="updateCodexCapability('${client}', ${index}, 'reasoning', this.checked)">
                                <span>Reasoning 摘要</span>
                            </label>
                            <label class="capability-option">
                                <input
                                    class="capability-checkbox"
                                    id="capabilities-tools-${client}-${index}"
                                    type="checkbox"
                                    ${ep.capabilities?.tools !== false ? 'checked' : ''}
                                    onchange="updateCodexCapability('${client}', ${index}, 'tools', this.checked)">
                                <span>工具调用</span>
                            </label>
                        </div>
                    </div>
                    ` : ''}
                    ${isVisionFallback ? `
                    <div class="form-group">
                        <label>视觉兜底</label>
                        <select onchange="updateEndpoint('${client}', ${index}, 'vision_fallback_enabled', this.value === 'true')">
                            <option value="true" ${ep.vision_fallback_enabled !== false ? 'selected' : ''}>已启用</option>
                            <option value="false" ${ep.vision_fallback_enabled === false ? 'selected' : ''}>已关闭</option>
                        </select>
                    </div>
                    <div class="form-group">
                        <label>视觉兜底模型</label>
                        <select onchange="updateEndpoint('${client}', ${index}, 'vision_model', this.value)">
                            <option value="">请选择模型</option>
                            ${(ep.models || []).map(model => `<option value="${escapeHtml(model)}" ${ep.vision_model === model ? 'selected' : ''}>${escapeHtml(model)}</option>`).join('')}
                        </select>
                    </div>
                    ` : ''}
                    ${isWebSearch ? `
                    <div class="form-group">
                        <label>search_depth</label>
                        <select onchange="updateWebSearchOption('${client}', ${index}, 'search_depth', this.value)">
                            ${['basic','advanced','fast','ultra-fast'].map(v => `<option value="${v}" ${(ep.options?.search_depth || 'basic') === v ? 'selected' : ''}>${v}</option>`).join('')}
                        </select>
                    </div>
                    <div class="form-group">
                        <label>max_results</label>
                        <input type="number" min="1" max="20" value="${escapeHtml(String(ep.options?.max_results ?? 5))}" onchange="updateWebSearchOption('${client}', ${index}, 'max_results', Number(this.value) || 5)">
                    </div>
                    <div class="form-group">
                        <label>topic</label>
                        <select onchange="updateWebSearchOption('${client}', ${index}, 'topic', this.value)">
                            ${['general','news','finance'].map(v => `<option value="${v}" ${(ep.options?.topic || 'general') === v ? 'selected' : ''}>${v}</option>`).join('')}
                        </select>
                    </div>
                    <div class="form-group">
                        <label>country（中文可填 china）</label>
                        <input type="text" value="${escapeHtml(ep.options?.country || 'china')}" placeholder="china" onchange="updateWebSearchOption('${client}', ${index}, 'country', this.value)">
                    </div>
                    <div class="form-group full">
                        <label>说明</label>
                        <div class="usage-guide" style="margin:0;">
                            <p style="margin:0;">联网搜索节点不会出现在模型列表里。第三方模型在需要时会调用网关注入的 <code>web_search</code> 工具，由这里配置的 Tavily 执行。</p>
                        </div>
                    </div>
                    ` : ''}
                    ${isEmbedding ? `
                    <div class="form-group">
                        <label>默认向量模型</label>
                        <select onchange="updateEndpoint('${client}', ${index}, 'embedding_model', this.value)">
                            <option value="">请选择模型</option>
                            ${(ep.models || []).map(model => `<option value="${escapeHtml(model)}" ${ep.embedding_model === model ? 'selected' : ''}>${escapeHtml(model)}</option>`).join('')}
                        </select>
                    </div>
                    <div class="form-group">
                        <label>输出维度（可选，留空使用模型默认值）</label>
                        <input type="number" min="1" placeholder="例如: 1536" value="${ep.dimensions != null ? escapeHtml(String(ep.dimensions)) : ''}" onchange="updateEndpoint('${client}', ${index}, 'dimensions', this.value ? Number(this.value) : null)">
                    </div>
                    <div class="form-group full">
                        <label>说明</label>
                        <div class="usage-guide" style="margin:0;">
                            <p style="margin:0;">向量模型节点专为 <code>/v1/embeddings</code> 接口及 Gateway 内部组件（如会话同步、Skill 关联）提供文本向量化服务，不作为普通聊天模型展示在下拉列表中。</p>
                        </div>
                    </div>
                    ` : ''}
                    ${isWebSearch ? '' : `<div class="form-group full">
                        ${(ep.models && ep.models.length > 0) ? `
                        <div class="tags-list">
                            ${ep.models.map((m, i) => `
                                <span class="tag model-capability-tag">
                                    ${escapeHtml(m)}
                                    ${!isVisionFallback ? `
                                    <span class="model-capability-actions">
                                        ${(() => {
    const _img = ep.model_capabilities?.[m]?.image;
    const _visionState = _img === true ? 'supported' : _img === false ? 'unsupported' : 'auto';
    const _visionLabel = _visionState === 'supported' ? '支持视觉' : _visionState === 'unsupported' ? '不支持视觉' : '视觉自动';
    const _visionOpts = [
{ value: 'auto', label: '视觉自动', desc: '默认按支持视觉处理' },
{ value: 'supported', label: '支持视觉', desc: '明确标记为支持' },
{ value: 'unsupported', label: '不支持视觉', desc: '明确标记为不支持' },
    ];
    const _optsHtml = _visionOpts.map(o => {
const _active = o.value === _visionState;
return `<button type="button" class="ctx-window-option${_active ? ' is-active' : ''}"
    onclick="updateModelImageCapability('${client}', ${index}, ${i}, '${o.value}')">
    <span>${o.label}</span>
    <span class="ctx-window-check">${_active ? '\u2713' : ''}</span>
</button>`;
    }).join('');
    return `<div class="ctx-window-dropdown vision-dropdown" id="ctx-vision-${client}-${index}-${i}">
<button type="button" class="ctx-window-trigger ${_visionState === 'supported' ? 'is-supported' : _visionState === 'unsupported' ? 'is-unsupported' : ''}"
    onclick="toggleCtxVisionMenu('${client}', ${index}, ${i}, event)"
    title="视觉能力（再次点击可恢复默认）">
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="opacity:0.7"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"></path><circle cx="12" cy="12" r="3"></circle></svg>
    <span>${_visionLabel}</span>
    <svg class="ctx-window-chevron" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
</button>
<div class="ctx-window-popover" role="menu">${_optsHtml}</div>
    </div>`;
})()}
                                    </span>
${(() => {
    const _cw = ep.model_capabilities?.[m]?.context_window;
    const _ctxOpts = [{"value":1000000,"label":"1M"},{"value":500000,"label":"500K"},{"value":256000,"label":"256K"},{"value":128000,"label":"128K"},{"value":64000,"label":"64K"}];
    const _current = _ctxOpts.find(o => o.value === _cw) || _ctxOpts[0];
    const _optsHtml = _ctxOpts.map(o => {
const _active = o.value === _current.value;
return `<button type="button" class="ctx-window-option${_active ? ' is-active' : ''}"
    onclick="updateModelContextWindow('${client}', ${index}, ${i}, '${o.value}')">
    <span>${o.label}</span>
    <span class="ctx-window-check">${_active ? '\u2713' : ''}</span>
</button>`;
    }).join('');
    return `<div class="ctx-window-dropdown" id="ctx-win-${client}-${index}-${i}">
<button type="button" class="ctx-window-trigger"
    onclick="toggleCtxWindowMenu('${client}', ${index}, ${i}, event)"
    title="上下文窗口大小（1M 为默认，不写入配置）">
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="opacity:0.7"><rect x="3" y="3" width="18" height="18" rx="2"></rect><line x1="9" y1="9" x2="15" y2="9"></line><line x1="9" y1="13" x2="15" y2="13"></line><line x1="9" y1="17" x2="13" y2="17"></line></svg>
    <span>${_current.label}</span>
    <svg class="ctx-window-chevron" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
</button>
<div class="ctx-window-popover" role="menu">${_optsHtml}</div>
    </div>`;
})()}
${(() => {
    const _mt = ep.model_capabilities?.[m]?.max_tokens;
    const _mtOpts = [{"value":8192,"label":"8K"},{"value":16384,"label":"16K"},{"value":32768,"label":"32K"},{"value":4096,"label":"4K"},{"value":2048,"label":"2K"}];
    const _current = _mtOpts.find(o => o.value === _mt) || _mtOpts[0];
    const _optsHtml = _mtOpts.map(o => {
const _active = o.value === _current.value;
return `<button type="button" class="ctx-window-option${_active ? ' is-active' : ''}"
    onclick="updateModelMaxTokens('${client}', ${index}, ${i}, '${o.value}')">
    <span>${o.label}</span>
    <span class="ctx-window-check">${_active ? '✓' : ''}</span>
</button>`;
    }).join('');
    return `<div class="ctx-window-dropdown ctx-maxtoken-dropdown" id="ctx-maxtoken-${client}-${index}-${i}">
<button type="button" class="ctx-window-trigger"
    onclick="toggleCtxMaxTokensMenu('${client}', ${index}, ${i}, event)"
    title="最大输出 Token（8K 为默认，不写入配置）">
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="opacity:0.7"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"></polyline></svg>
    <span>${_current.label}</span>
    <svg class="ctx-window-chevron" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"></polyline></svg>
</button>
<div class="ctx-window-popover" role="menu">${_optsHtml}</div>
    </div>`;
})()}
                                    ` : ''}
                                    <button type="button" onclick="removeTag('${client}', ${index}, 'models', ${i})" title="移除模型">×</button>
                                </span>
                            `).join('')}
                        </div>
                        ` : ''}
                        <div class="model-field-head">
                            <label style="margin:0">上游模型列表 (输入模型名称后按回车添加)</label>
                            ${!isCapabilityNode ? `<button type="button" class="btn btn-xs" onclick="refreshEndpointModels('${client}', '${ep.id || ''}')">刷新模型</button>` : ''}
                        </div>
                        <div class="model-suggest-wrap" id="model-suggest-upstream-${client}-${ep.id || index}">
                        <input type="text" id="input-models-${client}-${index}" class="mono" placeholder="添加新模型并按回车 (例如: glm-5.2)..." list="media-model-suggestions-${client}-${index}" onkeydown="handleTagInput(event, '${client}', ${index}, 'models')" onfocus="${!isCapabilityNode ? `openModelSuggest('${client}', '${ep.id || ''}', 'upstream')` : ''}" oninput="${!isCapabilityNode ? `renderDiscoverySuggestions('${client}', '${ep.id || ''}')` : ''}">${isMedia ? `<datalist id="media-model-suggestions-${client}-${index}">${mediaPresetModels(mediaProvider.value, ep.purpose).map(function(m) { return '<option value="' + escapeHtml(m) + '">'; }).join('')}</datalist>` : ''}
                        ${!isCapabilityNode ? `<div class="model-suggest-popover" id="model-discovery-list-${client}-${ep.id || ''}"></div>` : ''}
                        </div>
                        ${!isCapabilityNode ? `<div class="model-suggest-meta" id="model-discovery-meta-${client}-${ep.id || ''}"></div>` : ''}
                    </div>
                    <div class="form-group full">
                        <label>${client === 'desktop' ? '模型映射关系 (输入 展示名 -> 上游模型，按回车添加；Claude 官方 ID 自动分配)' : '模型映射关系 (输入 原模型 -> 映射模型，按回车添加)'}</label>
                        ${Object.keys(ep.model_mapping || {}).length > 0 ? `
                        <div class="tags-list">
                            ${Object.entries(ep.model_mapping).map(([k, v]) => {
                                if (client === 'desktop') {
                                    const label = ep.model_labels?.[k] || '';
                                    const hasCustomLabel = label && label !== v;
                                    const titleAttr = hasCustomLabel ? `${k} / ${label} -> ${v}` : `${k} -> ${v}`;
                                    return `
                                <span class="tag mapping-tag" title="${escapeHtml(titleAttr)}"><span class="mapping-id-badge" title="Claude 官方 ID（自动分配，路由用）">${escapeHtml(k)}</span>${hasCustomLabel ? ` <span class="mapping-label">${escapeHtml(label)}</span>` : ''} <span class="mapping-arrow">-></span> ${escapeHtml(v)} <button type="button" onclick='removeMapping(${JSON.stringify(client)}, ${index}, ${JSON.stringify(k)})' title="移除映射">×</button></span>
                                `;
                                }
                                return `
                                <span class="tag" title="${escapeHtml(`${k} -> ${v}`)}">${escapeHtml(k)} <span style="color: var(--text-secondary); margin: 0 4px;">-></span> ${escapeHtml(v)} <button type="button" onclick='removeMapping(${JSON.stringify(client)}, ${index}, ${JSON.stringify(k)})' title="移除映射">×</button></span>
                                `;
                            }).join('')}
                        </div>
                        ` : ''}
                        <div class="add-mapping-row">
                            <div class="model-suggest-wrap" id="model-suggest-map-source-${client}-${ep.id || index}" style="flex:1">
                              <input type="text" id="input-mapping-req-${client}-${index}" class="mono" placeholder="${client === 'desktop' ? '展示名 (如 glm-5.2-loe)' : '原模型 (如 claude-opus)'}" onkeydown="handleMappingInput(event, '${client}', ${index}, true)" onfocus="${client === 'desktop' ? '' : `openModelSuggest('${client}', '${ep.id || ''}', 'map-source')`}" oninput="${client === 'desktop' ? '' : `renderMappingSourceSuggestions('${client}', '${ep.id || ''}')`}">
                              ${client === 'desktop' ? '' : `<div class="model-suggest-popover" id="map-source-list-${client}-${ep.id || ''}"></div>`}
                            </div>
                            <span class="mapping-arrow">-></span>
                            <div class="model-suggest-wrap" id="model-suggest-map-target-${client}-${ep.id || index}" style="flex:1">
                              <input type="text" id="input-mapping-up-${client}-${index}" class="mono" placeholder="映射模型 (如 glm-5.2) + 回车" onkeydown="handleMappingInput(event, '${client}', ${index}, false)" onfocus="openModelSuggest('${client}', '${ep.id || ''}', 'map-target')" oninput="renderMappingTargetSuggestions('${client}', '${ep.id || ''}')">
                              <div class="model-suggest-popover" id="map-target-list-${client}-${ep.id || ''}"></div>
                            </div>
                        </div>
                    </div>
                    `}
                </div>
            </div>
        </div>
    `;
}

function setSectionChrome(client, detailMode) {
    const section = document.getElementById(`section-${client}`);
    if (!section) return;
    const guide = section.querySelector('.usage-guide');
    const addMenu = section.querySelector('.section-header .add-node-dropdown');
    const copyTrigger = section.querySelector('.section-header .copy-node-trigger');
    if (guide) guide.style.display = detailMode ? 'none' : '';
    if (addMenu) addMenu.style.display = detailMode ? 'none' : '';
    if (copyTrigger) copyTrigger.style.display = detailMode ? 'none' : '';
}

function createEndpointGroupsHTML(client, endpoints) {
    const groups = [
        {
            title: '聊天模型',
            matches: endpoint => !isCapabilityEndpointPurpose(endpoint.purpose),
        },
        {
            title: '视觉兜底',
            matches: endpoint => endpoint.purpose === 'vision_fallback',
        },
        {
            title: '联网搜索',
            matches: endpoint => endpoint.purpose === 'web_search',
        },
        {
            title: '向量模型',
            matches: endpoint => endpoint.purpose === 'embedding',
        },
        ...MEDIA_ENDPOINT_PURPOSES.map(item => ({
            title: item.groupTitle,
            matches: endpoint => endpoint.purpose === item.purpose,
        })),
    ];

    return groups.map(group => {
        const items = endpoints
            .map((endpoint, index) => ({ endpoint, index }))
            .filter(({ endpoint }) => group.matches(endpoint));
        if (!items.length) return '';

        return `
            <section class="node-group">
                <div class="node-group-header">
                    <span class="node-group-title">${group.title}</span>
                    <span class="node-group-count">${items.length} 个节点</span>
                </div>
                <div class="endpoints-grid">
                    ${items.map(({ endpoint, index }) =>
                        createEndpointSummaryHTML(client, index, endpoint)
                    ).join('')}
                </div>
            </section>
        `;
    }).join('');
}

function render() {
    const host = config.server?.host || "127.0.0.1";
    const port = config.server?.port || 8787;
    document.querySelectorAll('.cfg-host').forEach(el => el.textContent = host === '0.0.0.0' ? '127.0.0.1' : host);
    document.querySelectorAll('.cfg-port').forEach(el => el.textContent = port);
    document.querySelectorAll('.cfg-catalog-path').forEach(el => {
        el.textContent = codexModelCatalogPath || '~/.codex/gateway-model-catalog.json';
    });
    renderClaudeCodeModelSlots();
    renderClaudeCodeSyncToggle();
    renderCodexCatalogSyncToggle();

    // Keep selection valid after delete/reorder
    if (selectedEndpoint) {
        const eps = config.clients[selectedEndpoint.client]?.endpoints || [];
        if (selectedEndpoint.index < 0 || selectedEndpoint.index >= eps.length) {
            selectedEndpoint = null;
        }
    }

    ['code', 'desktop', 'codex', 'deeptutor'].forEach(client => {
        const container = document.getElementById(`${client}-endpoints`);
        if (!container) return;
        const eps = config.clients?.[client]?.endpoints || [];
        const inDetail = selectedEndpoint && selectedEndpoint.client === client;

        setSectionChrome(client, !!inDetail);

        if (inDetail) {
            const ep = eps[selectedEndpoint.index];
            container.classList.remove('endpoints-grid');
            container.classList.remove('node-groups');
            container.innerHTML = createEndpointDetailHTML(client, selectedEndpoint.index, ep);
            return;
        }

        container.classList.remove('endpoints-grid');
        container.classList.add('node-groups');
        if (eps.length === 0) {
            container.innerHTML = `
                <div class="empty-state">
                    <p>${client} 尚未配置任何节点。</p>
                    <button class="btn" onclick="addEndpoint('${client}')">创建第一个节点</button>
                </div>
            `;
        } else {
            container.innerHTML = createEndpointGroupsHTML(client, eps);
        }
    });

    if (activeClient === 'proxy') renderProxyEndpointsList();
    // Custom agent-node groups render into the shared custom-clients section.
    renderCustomClientNav();
    if (activeClient === 'custom-clients' || isCustomClient(activeClient) || (selectedEndpoint && isCustomClient(selectedEndpoint.client))) {
        renderCustomClientSections();
    }
    void refreshSelectedCredentialPreviews();
    if (selectedEndpoint) {
        const selEp = config.clients?.[selectedEndpoint.client]?.endpoints?.[selectedEndpoint.index];
        if (selEp?.type === 'workbuddy') {
            void (window as any).pollWorkbuddyStatus?.(selectedEndpoint.client, selectedEndpoint.index);
        } else if (selEp?.type === 'ofm') {
            void (window as any).pollOfmStatus?.(selectedEndpoint.client, selectedEndpoint.index);
        }
    }
}

async function refreshSelectedCredentialPreviews() {
    if (!selectedEndpoint) return;
    const endpoint = config.clients?.[selectedEndpoint.client]?.endpoints?.[selectedEndpoint.index];
    if (!endpoint || (!endpoint.has_api_key && !endpoint.api_keys?.length)) return;
    const selectionId = endpoint.id;
    const changed = await loadCredentialPreviews(endpoint);
    const current = selectedEndpoint
        ? config.clients?.[selectedEndpoint.client]?.endpoints?.[selectedEndpoint.index]
        : null;
    if (changed && current?.id === selectionId) render();
}

window.openCopyNodeModalForClient = function(targetClient) {
    if (!config.clients?.[targetClient]) return;
    openCopyNodeModal(targetClient, config, async (draft) => {
        config.clients[targetClient].endpoints ||= [];
        config.clients[targetClient].endpoints.unshift(draft);
        selectedEndpoint = { client: targetClient, index: 0 };
        render();
        setTimeout(() => {
            document.getElementById(`input-name-${targetClient}-0`)?.focus();
        }, 0);
    });
};

function getClaudeCodeDefaultEndpoint(sourceConfig = config) {
    const endpoints = (sourceConfig.clients?.code?.endpoints || [])
        .filter(endpoint => !isCapabilityEndpointPurpose(endpoint.purpose));
    return endpoints.find(endpoint => endpoint.is_default === true)
        || (endpoints.length === 1 ? endpoints[0] : null);
}

function getEndpointPublicModels(endpoint) {
    if (!endpoint) return [];
    return [...new Set([
        ...(endpoint.models || []),
        ...Object.keys(endpoint.model_mapping || {})
    ].filter(Boolean))];
}

function renderClaudeCodeModelSlots() {
    const endpoint = getClaudeCodeDefaultEndpoint();
    const models = getEndpointPublicModels(endpoint);
    const slots = config.clients?.code?.model_slots || {};
    const help = document.getElementById('claude-code-model-slots-help');
    const syncEnabled = Boolean(config.clients?.code?.sync_settings);
    if (help) {
        help.textContent = endpoint
            ? (syncEnabled
                ? `当前默认节点：${endpoint.name || endpoint.id}。保存配置后会同步到 ~/.claude/settings.json。`
                : `当前默认节点：${endpoint.name || endpoint.id}。同步开关已关闭，保存配置后仅更新网关。`)
            : '请先设置一个默认节点，再选择四个快捷模型。';
    }
    for (const slot of ['opus', 'sonnet', 'haiku', 'fable']) {
        const select = document.getElementById(`claude-code-slot-${slot}`);
        if (!select) continue;
        select.disabled = !endpoint;
        select.innerHTML = [
            '<option value="">不设置</option>',
            ...models.map(model =>
                `<option value="${escapeHtml(model)}" ${slots[slot] === model ? 'selected' : ''}>${escapeHtml(model)}</option>`
            )
        ].join('');
    }
}

function renderClaudeCodeSyncToggle() {
    const toggle = document.getElementById('claude-code-sync-toggle') as HTMLInputElement | null;
    const desc = document.getElementById('claude-code-sync-desc');
    const isSync = Boolean(config.clients?.code?.sync_settings);
    if (toggle) {
        toggle.checked = isSync;
    }
    if (desc) {
        desc.textContent = isSync
            ? '已开启：保存节点或快捷模型时，网关会自动将最新代理与模型配置同步至 ~/.claude/settings.json。完全重启 Claude Code 后生效。'
            : '已关闭（默认）：保存节点或快捷模型时，仅更新网关配置，不会修改本地 ~/.claude/settings.json。';
    }
}

function renderCodexCatalogSyncToggle() {
    const toggle = document.getElementById('codex-catalog-sync-toggle') as HTMLInputElement | null;
    const desc = document.getElementById('codex-catalog-sync-desc');
    const enabled = config.clients?.codex?.sync_catalog === true;
    if (toggle) toggle.checked = enabled;
    if (desc) {
        desc.textContent = enabled
            ? '已开启：保存节点或本页配置时会刷新 ~/.codex/gateway-model-catalog.json。不会自动修改 ~/.codex/config.toml。'
            : '已关闭（默认）：保存节点只更新网关配置，不会改写 ~/.codex/config.toml，也不会刷新模型目录。';
    }
}

(window as any).toggleCodexCatalogSync = function(checked: boolean) {
    if (!config.clients) (config as any).clients = {};
    if (!config.clients.codex) (config.clients as any).codex = { endpoints: [] };
    config.clients.codex.sync_catalog = Boolean(checked);
    renderCodexCatalogSyncToggle();
};

(window as any).toggleClaudeCodeSync = function(checked: boolean) {
    if (!config.clients) (config as any).clients = {};
    if (!config.clients.code) (config.clients as any).code = { endpoints: [] };
    config.clients.code.sync_settings = Boolean(checked);
    const desc = document.getElementById('claude-code-sync-desc');
    if (desc) {
        desc.textContent = checked
            ? '已开启：保存节点或快捷模型时，网关会自动将最新代理与模型配置同步至 ~/.claude/settings.json。完全重启 Claude Code 后生效。'
            : '已关闭（默认）：保存节点或快捷模型时，仅更新网关配置，不会修改本地 ~/.claude/settings.json。';
    }
    renderClaudeCodeModelSlots();
};

window.updateClaudeCodeModelSlot = function(slot, model) {
    config.clients.code.model_slots ||= {};
    if (model) {
        config.clients.code.model_slots[slot] = model;
    } else {
        delete config.clients.code.model_slots[slot];
    }
};

function pruneClaudeCodeModelSlots(sourceConfig = config) {
    const endpoint = getClaudeCodeDefaultEndpoint(sourceConfig);
    const available = new Set(getEndpointPublicModels(endpoint));
    const slots = sourceConfig.clients?.code?.model_slots || {};
    for (const slot of ['opus', 'sonnet', 'haiku', 'fable']) {
        if (slots[slot] && !available.has(slots[slot])) delete slots[slot];
    }
}

window.openEndpoint = function(client, index) {
    selectedEndpoint = { client, index };
    render();
    document.querySelector('.content-area')?.scrollTo?.({ top: 0 });
};

window.closeEndpointDetail = function() {
    selectedEndpoint = null;
    render();
};

window.discardEndpointDraft = function(client, index) {
    const selection = endpointSelection(client, index);
    const discardedId = selection.id;
    if (!hasEndpointDraft(client, index)) return;
    if (!confirm('放弃这个节点的未保存修改吗？')) return;
    config = discardEndpointDraftState(
        persistedConfig,
        config,
        client,
        selection,
    );
    clearCredentialPreviews(discardedId);
    selectedEndpoint = null;
    render();
    showToast('已放弃未保存修改', 'success');
};

window.switchTab = function(tabId) {
    // Update URL hash so refresh keeps the current tab. Keep in-tab subviews
    // such as #command-apps/hindsight when the same top-level tab is re-entered.
    const currentHash = String(window.location.hash || '').replace(/^#/, '');
    const currentTab = currentHash.split('/')[0].split('?')[0];
    if (tabId && tabId !== 'code') {
        if (!(tabId === currentTab && (currentHash.includes('/') || currentHash.includes('?')))) {
            history.replaceState(null, '', '#' + tabId);
        }
    } else {
        history.replaceState(null, '', window.location.pathname);
    }
    // Reset sub-view state when switching top-level tabs
    toolsView = 'cards';
    extensionView = 'cards';
    // If clicking the skills parent item while already on the skills tab,
    // toggle the nav group open/closed instead of re-switching.
    if (tabId === 'skills') {
        const skillsSection = document.getElementById('section-skills');
        const navItem = document.querySelector('.nav-item[href="#skills"]');
        if (skillsSection && skillsSection.style.display !== 'none' && navItem && navItem.classList.contains('active')) {
            const g = document.getElementById('nav-skills-group');
            if (g) g.classList.toggle('open');
            return;
        }
    }
    if (tabId === 'custom-clients') {
        const names = customClientNames();
        if (names.length) {
            switchTab(names[0]);
            return;
        }
    }
    // Custom agent-node names share one section; route them there but remember
    // which custom client is focused so render() can show its detail view.
    const previousTab = activeClient;
    const sectionId = isCustomClient(tabId) ? 'custom-clients' : tabId;
    activeClient = tabId;
    if (previousTab !== tabId) {
        runTabLeave(previousTab);
    }
    // Leaving a tab exits detail view (custom clients keep detail only when re-selected)
    if (selectedEndpoint && selectedEndpoint.client !== tabId) {
        selectedEndpoint = null;
    }

    // Update nav items
    document.querySelectorAll('.nav-item').forEach(el => {
        el.classList.remove('active');
    });
    const navItem = document.querySelector(`.nav-item[href="#${tabId}"]`);
    if (navItem) {
        navItem.classList.add('active');
    }

    // Update sections
    document.querySelectorAll('.tab-section').forEach(el => {
        el.style.display = 'none';
        el.classList.remove('active');
    });
    const activeSection = document.getElementById(`section-${sectionId}`);
    if (activeSection) {
        activeSection.style.display = 'block';
        activeSection.classList.add('active');
    }

    render();

    if (['dream-skin', 'nat-traversal', 'remote-session', 'im-session-delivery', 'command-apps', 'session-kanban', 'mcp-management', 'trend-intel', 'knowledge-base', 'scheduler'].includes(tabId)) {
        try {
            runTabEnter(tabId);
        } catch (error) {
            console.error(`[switchTab] ${tabId} onEnter failed`, error);
        }
    }
    if (tabId === 'analytics') {
        loadAnalyticsData();
    }
    if (tabId === 'proxy') {
        loadProxyConfig();
    }
    if (tabId === 'skills') {
        refreshSkillsLibrary(false);
    }
    if (tabId === 'install-history') {
        refreshInstallHistory();
    }
    if (tabId === 'skills' || tabId === 'install-history') {
        const g = document.getElementById('nav-skills-group');
        if (g) g.classList.add('open');
    }
    if (tabId === 'tools') {
        toolsView = 'cards';
        renderToolsCards();
    }
    if (tabId === 'extensions') {
        renderBrowserExtensionsDetail();
    }
    if (tabId === 'cli') {
        refreshCliLibrary(false);
    }
    if (tabId === 'cli-install-history') {
        refreshCliInstallHistory();
    }
    if (tabId === 'cli-sources') {
        refreshCliSources();
    }
    if (tabId === 'cli' || tabId === 'cli-install-history' || tabId === 'cli-sources') {
        const g = document.getElementById('nav-cli-group');
        if (g) g.classList.add('open');
    }

    // Scroll to top
    document.querySelector('.content-area')?.scrollTo?.({ top: 0 });
}

const toolGroupConfigs = [
    { title: '媒体生成', tools: ['image-gen', 'video-gen', 'tts-gen'] },
    { title: '向量化', tools: ['embedding'] },
    { title: '知识库', tools: ['video-kb'] },
    { title: '订阅接入', tools: ['antigravity-subscribe', 'codex-subscribe', 'grok-subscribe'] },
    { title: '模型配置', tools: ['claude-model-catalog', 'deepseek-auto-continue'] },
    { title: '联网搜索', tools: ['web-search'] },
    { title: '国学', tools: ['iching'] },
    { title: '其他', tools: ['classification-metrics'] },
];

function toolDefs() {
    return {
        'image-gen': { name: '图片生成', desc: '使用已配置的图片生成节点，编写提示词、选择画面比例，并查看本地生成历史。', icon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"></rect><circle cx="8.5" cy="8.5" r="1.5"></circle><path d="m21 15-5-5L5 21"></path></svg>' },
        'video-gen': { name: '视频生成', desc: '使用已配置的视频生成节点，编写分镜提示词，提交异步任务并轮询结果，查看本地生成历史。', icon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="14" height="16" rx="2"></rect><path d="m22 8-6 4 6 4V8z"></path></svg>' },
        'tts-gen': { name: 'TTS 语音合成', desc: '使用已配置的 TTS 节点，选择音色、调节语速，将文本转为语音并查看本地生成历史。', icon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H2v6h4l5 4z"></path><path d="M15.5 8.5a5 5 0 0 1 0 7"></path><path d="M19 5a10 10 0 0 1 0 14"></path></svg>' },
        'embedding': { name: '文本向量化', desc: '选择已配置的向量模型,对文本生成向量或计算两段文本的余弦相似度。', icon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path></svg>' },
        'video-kb': { name: '视频知识库', desc: '输入视频 URL，自动下载、转录、向量化，存入 LanceDB 后可语义检索。', icon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="14" height="16" rx="2"></rect><path d="m22 8-6 4 6 4V8z"></path></svg>' },
        'antigravity-subscribe': { name: '接入 Antigravity 订阅', desc: '从本机提取 OAuth 凭据，登录 Google 订阅账号，让网关使用 Antigravity 的 Gemini 模型。', icon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path><path d="M9 12l2 2 4-4"></path></svg>' },
        'codex-subscribe': { name: '接入 Codex 订阅', desc: '读取本机 Codex/ChatGPT 登录态，把官方模型做成可给 Claude Desktop / DeepTutor 使用的节点。', icon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><path d="M8 12h8"></path><path d="M12 8v8"></path></svg>' },
        'grok-subscribe': { name: '接入 Grok 订阅', desc: '读取本机 Grok CLI 登录态，检测官方模型和订阅剩余用量。', icon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v20"></path><path d="M2 12h20"></path><path d="m4.9 4.9 14.2 14.2"></path><path d="M19.1 4.9 4.9 19.1"></path></svg>' },
        'claude-model-catalog': { name: 'Claude 模型列表', desc: '维护 Claude Desktop 映射原模型候选项：内置官方名 + 用户自定义。', icon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8V4H8"></path><rect x="4" y="8" width="16" height="12" rx="2"></rect><path d="M2 14h2"></path><path d="M20 14h2"></path><path d="M15 13v2"></path><path d="M9 13v2"></path></svg>' },
        'deepseek-auto-continue': { name: 'DeepSeek 自动续写', desc: '调节 DeepSeek agent 中途停住时的安全自动续写：开关、次数、仅 tool 场景、是否保留阶段总结，并支持样本文本试判。', icon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7"></path><polyline points="21 3 21 9 15 9"></polyline><path d="M9 12h6"></path><path d="M12 9v6"></path></svg>' },
        'web-search': { name: '联网搜索', desc: '使用已配置的 web_search 节点，输入查询词、选择结果数量与时间范围，实时检索网页并查看本地搜索历史。', icon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><path d="M2 12h20"></path><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"></path></svg>' },
        'iching': { name: '易经六十四卦', desc: '转动双圆环浏览六十四卦，查看完整卦辞、大象传、爻辞与小象传。', icon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="2" x2="12" y2="22"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>' },
        'classification-metrics': { name: '分类评估实验室', desc: '讲清 TP/FP/FN/TN，以及准确率、精准率、召回率，并用你的数据现场计算。', icon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect></svg>' },
    };
}

function toolCardHTML(id, def) {
    return `<div class="tools-card" id="${id}" onclick="openTool('${id}')">
        <div class="tools-card-icon">${def.icon}</div>
        <div class="tools-card-name">${escapeHtml(def.name)}</div>
        <div class="tools-card-desc">${escapeHtml(def.desc)}</div>
    </div>`;
}

function renderToolGroups(groups, defs) {
    return groups.map(group => {
        const cardsHtml = group.tools
            .filter(id => defs[id])
            .map(id => toolCardHTML(id, defs[id]))
            .join("");
        return `<div class="tools-group">
            <div class="tools-group-title">${escapeHtml(group.title)}</div>
            <div class="tools-cards">${cardsHtml}</div>
        </div>`;
    }).join("");
}

window.renderToolsCards = function() {
    const cards = document.getElementById('tools-cards');
    const detail = document.getElementById('tools-detail');
    if (!cards || !detail) return;
    detail.innerHTML = '';
    cards.style.display = '';
    cards.innerHTML = renderToolGroups(toolGroupConfigs, toolDefs());
};
window.openTool = function(toolId) {
    toolsView = toolId;
    history.replaceState(null, '', '#tools/' + toolId);
    if (toolId === 'image-gen') renderImageGenDetail();
    else if (toolId === 'video-gen') renderVideoGenDetail();
    else if (toolId === 'tts-gen') renderTtsGenDetail();
    else if (toolId === 'web-search') renderWebSearchDetail();
    else if (toolId === 'claude-model-catalog') renderClaudeModelCatalogDetail();
    else if (toolId === 'deepseek-auto-continue') renderDeepSeekAutoContinueDetail();
    else if (toolId === 'iching') renderIchingDetail();
    else if (toolId === 'classification-metrics') renderClassificationMetricsDetail();
    else if (toolId === 'antigravity-subscribe') renderAntigravitySubscribeDetail();
    else if (toolId === 'codex-subscribe') renderCodexSubscribeDetail();
    else if (toolId === 'grok-subscribe') renderGrokSubscribeDetail();
    else if (toolId === 'video-kb') renderVideoKbDetail();
    else renderToolsDetail();
};

window.backToToolsCards = function() {
    if (typeof cancelAntigravityLoginWait === 'function' && antigravityAuthState?.busyAction === 'login-wait') {
        // Stop UI polling when leaving the tool; backend session can still finish.
        if (antigravityAuthState.loginPollTimer) {
            clearTimeout(antigravityAuthState.loginPollTimer);
            antigravityAuthState.loginPollTimer = null;
        }
        antigravityAuthState.busyAction = '';
    }
    toolsView = 'cards';
    history.replaceState(null, '', '#tools');
    const cards = document.getElementById('tools-cards');
    const detail = document.getElementById('tools-detail');
    if (cards) cards.style.display = '';
    if (detail) detail.innerHTML = '';
    renderToolsCards();
};

// --- Browser Extensions module (cards + detail, mirrors tools pattern) ---

const extensionDefs: Record<string, { name: string; desc: string; icon: string }> = {
    "leo-cookie": {
        name: "Leo cookie.txt Locally",
        desc: "从浏览器导出 Cookie 到网关，生成 Netscape cookies.txt 文件。支持 Chrome/Edge/Brave，无需关闭浏览器。",
        icon: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-9-9c0 1.5.5 3 1.5 4l-1.5 1.5a3 3 0 0 0 4 4L17 15c1 .5 2.5 1 4 1z"></path><circle cx="8.5" cy="8.5" r="0.5" fill="currentColor"></circle><circle cx="13" cy="6.5" r="0.5" fill="currentColor"></circle><circle cx="16.5" cy="10.5" r="0.5" fill="currentColor"></circle><circle cx="7.5" cy="13" r="0.5" fill="currentColor"></circle></svg>',
    },
};

let extensionView: "cards" | string = "cards";

function renderExtensionCards(): void {
    const cards = document.getElementById("extension-cards");
    const detail = document.getElementById("extension-detail");
    if (!cards || !detail) return;
    detail.innerHTML = "";
    cards.style.display = "";
    const defs = Object.entries(extensionDefs).map(([id, def]) => `
        <div class="tools-card" onclick="window.openExtension('${id}')">
            <div class="tools-card-icon">${def.icon}</div>
            <div class="tools-card-name">${escapeHtml(def.name)}</div>
            <div class="tools-card-desc">${escapeHtml(def.desc)}</div>
        </div>
    `).join("");
    cards.innerHTML = `<div class="tools-group"><div class="tools-group-title">已支持插件</div><div class="tools-cards">${defs}</div></div>`;
}

window.openExtension = function(id: string): void {
    extensionView = id;
    if (id === "leo-cookie") renderLeoCookieDetail();
    history.replaceState(null, '', '#extensions/' + id);
};

window.backToExtensionCards = function(): void {
    extensionView = "cards";
    history.replaceState(null, '', '#extensions');
    const cards = document.getElementById("extension-cards");
    const detail = document.getElementById("extension-detail");
    if (cards) cards.style.display = "";
    if (detail) detail.innerHTML = "";
    renderExtensionCards();
};

async function renderBrowserExtensionsDetail(): Promise<void> {
    // Check if hash has a sub-view (e.g. #extensions/leo-cookie)
    const hash = window.location.hash.replace('#', '');
    const parts = hash.split('/');
    if (parts.length >= 2 && parts[0] === 'extensions') {
        const subView = parts[1];
        extensionView = subView;
        if (subView === 'leo-cookie') {
            renderLeoCookieDetail();
            return;
        }
    }
    extensionView = "cards";
    renderExtensionCards();
}

async function renderLeoCookieDetail(): Promise<void> {
    const cards = document.getElementById("extension-cards");
    const detail = document.getElementById("extension-detail");
    if (cards) cards.style.display = "none";
    if (!detail) return;
    detail.innerHTML = `
        <button class="btn btn-secondary" onclick="window.backToExtensionCards()" style="margin-bottom:16px">← 返回</button>
        <div class="section-header">
            <div>
                <h2>Leo cookie.txt Locally</h2>
                <p>从浏览器导出 Cookie 到网关。安装扩展后自动注册，状态显示在下方。</p>
            </div>
            <div class="section-header-actions">
                <button class="btn btn-primary" onclick="window.downloadExtension()">下载扩展包</button>
                <button class="btn btn-secondary" onclick="window.refreshExtensions()">刷新</button>
            </div>
        </div>
        <div class="extension-install-hint" style="margin-bottom:20px;padding:16px;background:var(--bg-secondary);border-radius:8px;font-size:13px;color:var(--text-secondary)">
            <strong>安装步骤：</strong>
            <ol style="margin:8px 0 0;padding-left:20px;line-height:2">
              <li>点击「下载扩展包」获取 ZIP 文件并解压</li>
              <li>打开 chrome://extensions</li>
              <li>开启右上角「开发者模式」</li>
              <li>点击「加载已解压的扩展程序」，选择解压后的文件夹</li>
            </ol>
        </div>
        <div id="extension-list-container"></div>
    `;
    await window.refreshExtensions();
}

(window as any).downloadExtension = function(): void {
    window.open("/v1/extensions/download", "_blank");
};

(window as any).refreshExtensions = async function(): Promise<void> {
    const container = document.getElementById("extension-list-container");
    if (!container) return;
    try {
        const resp = await fetch("/v1/extensions/list");
        const data = await resp.json();
        const extensions = data.extensions || [];
        if (extensions.length === 0) {
            container.innerHTML = '<div style="padding:32px;text-align:center;color:var(--text-secondary)">尚未检测到已安装的浏览器插件。请先下载并安装扩展。</div>';
            return;
        }
        container.innerHTML = extensions.map((ext: any) => `
            <div class="extension-card" style="display:flex;align-items:center;justify-content:space-between;padding:16px;margin-bottom:8px;background:var(--bg-secondary);border-radius:8px;border:1px solid var(--border-color)">
                <div style="flex:1">
                    <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px">
                        <span class="ext-status-dot ${ext.online ? "online" : "offline"}" style="width:8px;height:8px;border-radius:50%;background:${ext.online ? "#4ade80" : "#6b7280"}"></span>
                        <strong>${escapeHtml(ext.name)}</strong>
                        <span style="font-size:12px;color:var(--text-secondary)">v${escapeHtml(ext.version)}</span>
                    </div>
                    <div style="font-size:12px;color:var(--text-tertiary);font-family:monospace">${escapeHtml(ext.id)}</div>
                    <div style="margin-top:4px">
                        ${(ext.capabilities || []).map((cap: string) => `<span class="ext-cap-badge" style="display:inline-block;padding:2px 8px;font-size:11px;border-radius:4px;background:var(--bg-tertiary);color:var(--text-secondary);margin-right:4px">${escapeHtml(cap)}</span>`).join("")}
                    </div>
                </div>
                <button class="btn btn-secondary" style="font-size:12px" onclick="window.removeExtension('${escapeHtml(ext.id)}')">删除</button>
            </div>
        `).join("");
    } catch (e) {
        container.innerHTML = '<div style="padding:32px;text-align:center;color:var(--text-danger)">加载失败</div>';
    }
};

(window as any).removeExtension = async function(id: string): Promise<void> {
    if (!confirm("确定删除此扩展记录？")) return;
    try {
        await fetch("/v1/extensions/" + encodeURIComponent(id), { method: "DELETE" });
        await (window as any).refreshExtensions();
    } catch {}
};
function subauthBadgeClass(state) {
    if (state === 'logged_in' || state === 'ready') return 'is-ok';
    if (
        state === 'expiring_soon' ||
        state === 'ready_to_login' ||
        state === 'token_expired' ||
        state === 'loading' ||
        state === 'unknown'
    ) return 'is-warn';
    return 'is-bad';
}

function formatExpiresIn(seconds) {
    if (seconds == null || !Number.isFinite(Number(seconds))) return '未知';
    const s = Math.floor(Number(seconds));
    if (s <= 0) return '已过期';
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (h > 0) return h + ' 小时 ' + m + ' 分';
    if (m > 0) return m + ' 分';
    return s + ' 秒';
}

function formatUsageTime(value) {
    if (!value) return '未知';
    const date = typeof value === 'string' ? new Date(value) : new Date(Number(value) < 10_000_000_000 ? Number(value) * 1000 : Number(value));
    return Number.isNaN(date.getTime()) ? '未知' : date.toLocaleString();
}

function formatSubscriptionUsage(usage: any) {
    if (!usage) return '尚未获取';
    if (usage.available === false) {
        return usage?.error?.message || '不可用';
    }
    if (Array.isArray(usage.limits) && usage.limits.length) {
        const visibleLimits = usage.limits.filter((l: any) => !l.group || l.group === 'gemini');
        const targetLimits = visibleLimits.length ? visibleLimits : usage.limits;
        const sorted = [...targetLimits].sort((a: any, b: any) => {
            const order = (l: any) => (l.id === '5h' ? 0 : l.id === 'weekly' ? 1 : 2);
            return order(a) - order(b);
        });
        return sorted.map((limit: any) => {
            const percent = Number(limit.remaining_percent);
            const value = Number.isFinite(percent) ? percent.toFixed(1).replace(/\.0$/, '') + '%' : '未知';
            const rawLabel = limit.label || limit.id || '额度';
            const label = rawLabel === '5h' ? '5 小时额度' : rawLabel === 'weekly' ? '周额度' : rawLabel;
            const reset = limit.reset_after
                ? ('，将在 ' + limit.reset_after + ' 后刷新')
                : (limit.reset_hint ? ('，' + limit.reset_hint) : '');
            return label + ' ' + value + reset;
        }).join('；');
    }
    if (usage.remaining_credits !== null && usage.remaining_credits !== undefined && Number.isFinite(Number(usage.remaining_credits))) {
        return '剩余 ' + usage.remaining_credits + ' credits';
    }
    if (Number.isFinite(Number(usage.remaining_percent))) {
        const percent = Number(usage.remaining_percent);
        const reset = usage.reset_hint
            ? '，' + usage.reset_hint
            : (usage.reset_at ? '，' + formatUsageTime(usage.reset_at) + ' 重置' : '');
        return percent.toFixed(1).replace(/\.0$/, '') + '%' + reset;
    }
    return '已获取，但上游未提供剩余量';
}

function formatAntigravityUsageLimits(usage: any) {
    if (!Array.isArray(usage?.limits) || !usage.limits.length) return escapeHtml(formatSubscriptionUsage(usage));
    const visibleLimits = usage.limits.filter((limit: any) => !limit.group || limit.group === 'gemini');
    const targetLimits = visibleLimits.length ? visibleLimits : usage.limits;
    const sorted = [...targetLimits].sort((a: any, b: any) => {
        const order = (l: any) => (l.id === '5h' ? 0 : l.id === 'weekly' ? 1 : 2);
        return order(a) - order(b);
    });
    return sorted.map((limit: any) => {
        const percent = Number(limit.remaining_percent);
        const value = Number.isFinite(percent) ? percent.toFixed(1).replace(/\.0$/, '') + '%' : '未知';
        const rawLabel = limit.label || limit.id || '额度';
        const label = rawLabel === '5h' ? '5 小时额度' : rawLabel === 'weekly' ? '周额度' : rawLabel;
        const reset = limit.reset_after
            ? ('，将在 ' + limit.reset_after + ' 后刷新')
            : (limit.reset_hint ? ('，' + limit.reset_hint) : '');
        return '<div class="subauth-limit-line" style="line-height:1.45;">' + escapeHtml(label + ' ' + value + reset) + '</div>';
    }).join('');
}

function subscriptionUsageHtml(usage: any, loading: boolean) {
    if (loading) return '<span class="subauth-muted">获取订阅剩余用量中...</span>';
    if (!usage) return '尚未获取';
    if (usage.available === false) {
        return '<span class="subauth-error">' + escapeHtml(usage?.error?.message || '不可用') + '</span>';
    }
    const updated = usage?.updated_at ? '<div class="subauth-muted" style="margin-top:4px;font-size:12px;">最近更新 ' + escapeHtml(new Date(usage.updated_at).toLocaleTimeString()) + '</div>' : '';
    if (Array.isArray(usage.limits) && usage.limits.length) {
        return formatAntigravityUsageLimits(usage) + updated;
    }
    return escapeHtml(formatSubscriptionUsage(usage)) + updated;
}

function subscriptionUsageText(usage, loading) {
    if (loading) return '获取订阅剩余用量中...';
    const value = formatSubscriptionUsage(usage);
    const updated = usage?.updated_at ? '（最近更新 ' + new Date(usage.updated_at).toLocaleTimeString() + '）' : '';
    return value + updated;
}

async function loadAntigravityAuthStatus() {
    antigravityAuthState.loading = true;
    antigravityAuthState.error = '';
    renderAntigravitySubscribeDetail(false);
    try {
        const res = await fetch('/v1/subscription-auth/antigravity/status');
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error?.message || '加载状态失败');
        antigravityAuthState.status = json;
        if (!antigravityAuthState.clientId && json?.client?.client_id) {
            antigravityAuthState.clientId = json.client.client_id;
        }
    } catch (err) {
        antigravityAuthState.error = err.message || String(err);
    } finally {
        antigravityAuthState.loading = false;
        renderAntigravitySubscribeDetail(false);
    }
}


async function loadCodexAuthStatus() {
    codexAuthState.loading = true;
    codexAuthState.error = '';
    renderCodexSubscribeDetail(false);
    try {
        const res = await fetch('/v1/subscription-auth/codex/status');
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error?.message || '加载状态失败');
        codexAuthState.status = json;
    } catch (err) {
        codexAuthState.error = err.message || String(err);
    } finally {
        codexAuthState.loading = false;
        renderCodexSubscribeDetail(false);
    }
}

window.loadSubscriptionUsage = async function(provider) {
    if (provider === 'grok') grokAuthState.usageLoading = true;
    else subscriptionUsageState.loading[provider] = true;
    try {
        const res = await fetch('/v1/subscription-auth/' + encodeURIComponent(provider) + '/usage', { method: 'POST' });
        const json = await res.json();
        if (!res.ok || json.success === false) throw new Error(json?.error?.message || json?.error?.message || '获取用量失败');
        const usage = json.available === undefined ? json.result : json;
        if (provider === 'grok') grokAuthState.usage = usage;
        else subscriptionUsageState[provider] = usage;
    } catch (err) {
        const failed = { available: false, error: { message: err.message || String(err) } };
        if (provider === 'grok') grokAuthState.usage = failed;
        else subscriptionUsageState[provider] = failed;
    } finally {
        if (provider === 'grok') grokAuthState.usageLoading = false;
        else subscriptionUsageState.loading[provider] = false;
        if (provider === 'grok') renderGrokSubscribeDetail(false);
        else if (provider === 'codex') renderCodexSubscribeDetail(false);
        else if (provider === 'antigravity') renderAntigravitySubscribeDetail(false);
    }
}

function autoLoadUsage(provider, enabled, renderer) {
    if (!enabled) return;
    const grokNeedsLoad = provider === 'grok' && !grokAuthState.usage && !grokAuthState.usageLoading;
    const providerNeedsLoad = provider !== 'grok'
        && !subscriptionUsageState.autoLoaded[provider]
        && !subscriptionUsageState.loading[provider];
    if (!grokNeedsLoad && !providerNeedsLoad) return;
    if (provider !== 'grok') subscriptionUsageState.autoLoaded[provider] = true;
    loadSubscriptionUsage(provider);
}

window.renderCodexSubscribeDetail = function(autoLoad = true) {
    const cards = document.getElementById('tools-cards');
    const detail = document.getElementById('tools-detail');
    if (!cards || !detail) return;
    cards.style.display = 'none';
    toolsView = 'codex-subscribe';

    if (autoLoad && !codexAuthState.status && !codexAuthState.loading && !codexAuthState.error) {
        loadCodexAuthStatus();
    }
    autoLoadUsage('codex', autoLoad);

    const s = codexAuthState.status;
    const busy = Boolean(codexAuthState.busyAction);
    const state = s?.state || (codexAuthState.loading ? 'loading' : 'unknown');
    const stateLabel = s?.state_label || (codexAuthState.loading ? '加载中' : '未知');
    const badgeClass = subauthBadgeClass(state);
    const usage = subscriptionUsageState.codex;
    const usageLoading = subscriptionUsageState.loading.codex;
    const nextSteps = (s?.next_steps || []).map((step) => '<li>' + escapeHtml(step) + '</li>').join('')
        || '<li>打开工具后会自动检查本机 Codex 登录态。</li>';
    const nodeHint = s?.nodes?.configured
        ? ('已检测到 ' + s.nodes.count + ' 个 Codex 订阅节点。')
        : '尚未配置 type=codex-subscription 的节点。确认登录后，请到 Claude Desktop / DeepTutor / Codex 节点页手动添加。';
    const tokenHint = s?.token?.access_token_configured
        ? (s.token.access_token_masked || '已配置')
        : '未配置';
    const refreshHint = s?.token?.refresh_token_configured
        ? (s.token.refresh_token_masked || '已配置')
        : '未配置';

    detail.innerHTML = [
        '<button class="tools-detail-back" onclick="backToToolsCards()">返回工具列表</button>',
        '<div class="subauth-layout">',
        '  <div class="subauth-panel">',
        '    <h3>接入 Codex 订阅</h3>',
        '    <div class="subauth-status-grid">',
        '      <div class="subauth-stat"><div class="subauth-stat-label">当前状态</div><div class="subauth-stat-value"><span class="subauth-badge ' + badgeClass + '">' + escapeHtml(stateLabel) + '</span></div></div>',
        '      <div class="subauth-stat"><div class="subauth-stat-label">账号</div><div class="subauth-stat-value">' + escapeHtml(s?.token?.account_id || '未登录') + '</div></div>',
        '      <div class="subauth-stat"><div class="subauth-stat-label">Token 剩余</div><div class="subauth-stat-value">' + escapeHtml(formatExpiresIn(s?.token?.expires_in_seconds)) + '</div></div>',
        '      <div class="subauth-stat"><div class="subauth-stat-label">登录模式</div><div class="subauth-stat-value">' + escapeHtml(s?.token?.auth_mode || '未知') + '</div></div>',
        '      <div class="subauth-stat"><div class="subauth-stat-label">订阅剩余用量</div><div class="subauth-stat-value">' + subscriptionUsageHtml(usage, usageLoading) + '</div></div>',
        '    </div>',
        codexAuthState.error ? ('    <div class="subauth-error">' + escapeHtml(codexAuthState.error) + '</div>') : '',
        codexAuthState.message ? ('    <div class="subauth-success">' + escapeHtml(codexAuthState.message) + '</div>') : '',
        '    <div class="subauth-help">',
        '      <div>Auth 文件：<span class="subauth-path">' + escapeHtml(s?.auth_path || '~/.codex/auth.json') + '</span></div>',
        '      <div style="margin-top:6px;">access_token：' + escapeHtml(tokenHint) + '</div>',
        '      <div style="margin-top:6px;">refresh_token：' + escapeHtml(refreshHint) + '</div>',
        '      <div style="margin-top:6px;">expires_at：' + escapeHtml(s?.token?.expires_at || '未知') + '</div>',
        '      <div style="margin-top:6px;">节点配置：' + escapeHtml(nodeHint) + '</div>',
        '    </div>',
        '    <div class="subauth-actions">',
        '      <button class="btn" onclick="loadCodexAuthStatus()" ' + (busy ? 'disabled' : '') + '>刷新状态</button>',
        '      <button class="btn btn-primary" onclick="discoverCodexAuth()" ' + (busy ? 'disabled' : '') + '>' + (codexAuthState.busyAction === 'discover' ? '检测中...' : '检测本机登录态') + '</button>',
        '      <button class="btn" onclick="refreshCodexAuthToken()" ' + (busy ? 'disabled' : '') + '>' + (codexAuthState.busyAction === 'refresh' ? '刷新中...' : '尝试刷新 Token') + '</button>',
        '      <button class="btn" onclick="loadSubscriptionUsage(\'codex\')" ' + (busy ? 'disabled' : '') + '>' + (usageLoading ? '获取中...' : '刷新剩余用量') + '</button>',
        '    </div>',
        '  </div>',
        '  <div class="subauth-panel">',
        '    <h3>接下来做什么</h3>',
        '    <ol class="subauth-steps">' + nextSteps + '</ol>',
        '    <div class="subauth-help">',
        '      <div><strong>真实上游协议</strong></div>',
        '      <div class="subauth-muted" style="margin-top:6px;">' + escapeHtml((s?.notes && s.notes[0]) || 'Codex 订阅节点真实上游是 chatgpt.com backend-api/codex/responses，读取本机 ~/.codex/auth.json，不需要 API Key。') + '</div>',
        '      <div style="margin-top:12px;"><strong>怎么给其他客户端用</strong></div>',
        '      <div class="subauth-muted" style="margin-top:6px;">到 Claude Desktop / DeepTutor / Codex 节点页新增节点，类型选「Codex 订阅（ChatGPT）」，填入当前账号可用的官方模型 ID（如 gpt-5.4）。</div>',
        '      <div style="margin-top:12px;"><strong>等价 CLI</strong></div>',
        '      <div class="subauth-muted" style="margin-top:6px;">',
        '        <div><code>' + escapeHtml(s?.commands?.discover || 'shrimp upstream codex-oauth discover') + '</code></div>',
        '        <div><code>' + escapeHtml(s?.commands?.status || 'shrimp upstream codex-oauth status') + '</code></div>',
        '        <div><code>shrimp upstream codex-oauth refresh</code></div>',
        '      </div>',
        '    </div>',
        '  </div>',
        '</div>'
    ].join('');
};

window.discoverCodexAuth = async function() {
    codexAuthState.busyAction = 'discover';
    codexAuthState.error = '';
    codexAuthState.message = '';
    renderCodexSubscribeDetail(false);
    try {
        const res = await fetch('/v1/subscription-auth/codex/discover', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        });
        const json = await res.json();
        if (!res.ok || json.success === false) {
            throw new Error(json?.error?.message || json?.message || '检测失败');
        }
        codexAuthState.status = json.status || codexAuthState.status;
        codexAuthState.message = json.message || '已检测本机 Codex 登录态';
    } catch (err) {
        codexAuthState.error = err.message || String(err);
    } finally {
        codexAuthState.busyAction = '';
        renderCodexSubscribeDetail(false);
    }
};

window.refreshCodexAuthToken = async function() {
    codexAuthState.busyAction = 'refresh';
    codexAuthState.error = '';
    codexAuthState.message = '';
    renderCodexSubscribeDetail(false);
    try {
        const res = await fetch('/v1/subscription-auth/codex/refresh', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        });
        const json = await res.json();
        if (!res.ok || json.success === false) {
            throw new Error(json?.error?.message || json?.message || '刷新失败');
        }
        codexAuthState.status = json.status || codexAuthState.status;
        codexAuthState.message = json.message || 'Token 状态已更新';
    } catch (err) {
        codexAuthState.error = err.message || String(err);
    } finally {
        codexAuthState.busyAction = '';
        renderCodexSubscribeDetail(false);
    }
};

window.loadGrokAuthStatus = async function() {
    grokAuthState.loading = true;
    grokAuthState.error = '';
    renderGrokSubscribeDetail(false);
    try {
        const res = await fetch('/v1/subscription-auth/grok/status');
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error?.message || '加载状态失败');
        grokAuthState.status = json;
    } catch (err) {
        grokAuthState.error = err.message || String(err);
    } finally {
        grokAuthState.loading = false;
        renderGrokSubscribeDetail(false);
    }
}

window.refreshGrokAuth = async function() {
    grokAuthState.busyAction = 'refresh';
    grokAuthState.error = '';
    grokAuthState.message = '';
    renderGrokSubscribeDetail(false);
    try {
        const res = await fetch('/v1/subscription-auth/grok/refresh', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({}),
        });
        const json = await res.json();
        if (!res.ok || !json.success) throw new Error(json?.error?.message || '刷新 Token 失败');
        grokAuthState.message = 'Token 刷新成功！';
        await loadGrokAuthStatus();
    } catch (err) {
        grokAuthState.error = err.message || String(err);
    } finally {
        grokAuthState.busyAction = '';
        renderGrokSubscribeDetail(false);
    }
};

window.renderGrokSubscribeDetail = function(autoLoad = true) {
    const cards = document.getElementById('tools-cards');
    const detail = document.getElementById('tools-detail');
    if (!cards || !detail) return;
    cards.style.display = 'none';
    toolsView = 'grok-subscribe';
    if (autoLoad && !grokAuthState.status && !grokAuthState.loading && !grokAuthState.error) {
        loadGrokAuthStatus();
    }
    autoLoadUsage('grok', autoLoad);
    const s = grokAuthState.status;
    const busy = Boolean(grokAuthState.busyAction || grokAuthState.loading || grokAuthState.usageLoading);
    const state = s?.state || (grokAuthState.loading ? 'loading' : 'unknown');
    const stateLabel = s?.state_label || (grokAuthState.loading ? '加载中' : '未知');
    const nextSteps = (s?.next_steps || [
        '请先在本机运行 grok login 完成订阅登录。',
        '登录后在 Claude Desktop / DeepTutor / Codex 节点页添加 Grok 订阅节点。',
    ]).map((step) => '<li>' + escapeHtml(step) + '</li>').join('');
    const nodeHint = s?.nodes?.configured
        ? ('已检测到 ' + s.nodes.count + ' 个 Grok 订阅节点。')
        : '尚未配置 type=grok 的节点。';
    detail.innerHTML = [
        '<button class="tools-detail-back" onclick="backToToolsCards()">返回工具列表</button>',
        '<div class="subauth-layout">',
        '  <div class="subauth-panel">',
        '    <h3>接入 Grok 订阅</h3>',
        '    <div class="subauth-status-grid">',
        '      <div class="subauth-stat"><div class="subauth-stat-label">当前状态</div><div class="subauth-stat-value"><span class="subauth-badge ' + subauthBadgeClass(state) + '">' + escapeHtml(stateLabel) + '</span></div></div>',
        '      <div class="subauth-stat"><div class="subauth-stat-label">账号</div><div class="subauth-stat-value">' + escapeHtml(s?.token?.account_id || '未登录') + '</div></div>',
        '      <div class="subauth-stat"><div class="subauth-stat-label">Token 剩余</div><div class="subauth-stat-value">' + escapeHtml(formatExpiresIn(s?.token?.expires_in_seconds)) + '</div></div>',
        '      <div class="subauth-stat"><div class="subauth-stat-label">订阅剩余用量</div><div class="subauth-stat-value">' + subscriptionUsageHtml(grokAuthState.usage, grokAuthState.usageLoading) + '</div></div>',
        '    </div>',
        grokAuthState.error ? ('<div class="subauth-error">' + escapeHtml(grokAuthState.error) + '</div>') : '',
        grokAuthState.message ? ('<div class="subauth-success">' + escapeHtml(grokAuthState.message) + '</div>') : '',
        '    <div class="subauth-help">',
        '      <div>Auth 文件：<span class="subauth-path">' + escapeHtml(s?.auth_path || '~/.grok/auth.json') + '</span></div>',
        '      <div style="margin-top:6px;">节点配置：' + escapeHtml(nodeHint) + '</div>',
        '    </div>',
        '    <div class="subauth-actions">',
        '      <button class="btn" onclick="loadGrokAuthStatus()" ' + (busy ? 'disabled' : '') + '>刷新状态</button>',
        '      <button class="btn btn-primary" onclick="refreshGrokAuth()" ' + (busy ? 'disabled' : '') + '>' + (grokAuthState.busyAction === 'refresh' ? '刷新中...' : '刷新 Token') + '</button>',
        '      <button class="btn" onclick="loadSubscriptionUsage(\'grok\')" ' + (busy ? 'disabled' : '') + '>' + (grokAuthState.usageLoading ? '获取中...' : '刷新剩余用量') + '</button>',
        '    </div>',
        '  </div>',
        '  <div class="subauth-panel">',
        '    <h3>接下来做什么</h3>',
        '    <ol class="subauth-steps">' + nextSteps + '</ol>',
        '    <div class="subauth-help">',
        '      <div><strong>真实上游协议</strong></div>',
        '      <div class="subauth-muted" style="margin-top:6px;">Grok 订阅节点走 cli-chat-proxy.grok.com/v1，读取本机 ~/.grok/auth.json，不需要 API Key。支持基于 refresh_token 自动刷新。</div>',
        '    </div>',
        '  </div>',
        '</div>',
    ].join('');
};


window.renderAntigravitySubscribeDetail = function(autoLoad = true) {
    const cards = document.getElementById('tools-cards');
    const detail = document.getElementById('tools-detail');
    if (!cards || !detail) return;
    cards.style.display = 'none';
    toolsView = 'antigravity-subscribe';

    if (autoLoad && !antigravityAuthState.status && !antigravityAuthState.loading && !antigravityAuthState.error) {
        loadAntigravityAuthStatus();
    }
    autoLoadUsage('antigravity', autoLoad);

    const s = antigravityAuthState.status;
    const busy = Boolean(antigravityAuthState.busyAction);
    const state = s?.state || (antigravityAuthState.loading ? 'loading' : 'unknown');
    const stateLabel = s?.state_label || (antigravityAuthState.loading ? '加载中' : '未知');
    const badgeClass = subauthBadgeClass(state);
    const nextSteps = (s?.next_steps || []).map(step => '<li>' + escapeHtml(step) + '</li>').join('')
        || '<li>打开工具后会自动检查本机凭据与登录状态。</li>';
    const nodeHint = s?.nodes?.configured
        ? ('已检测到 ' + s.nodes.count + ' 个 Antigravity 节点：' + s.nodes.endpoints.map(ep => (ep.client + '/' + (ep.endpoint_name || ep.endpoint_id || 'node'))).join('、'))
        : '尚未配置 type=antigravity 的节点。登录成功后，请到 Codex / DeepTutor 节点页手动添加。';
    const installHint = s?.install?.detected
        ? ('已检测到：' + (s.install.install_root || ''))
        : '未检测到本机 Antigravity 安装，可手动填写 client_id / client_secret。';
    const usage = subscriptionUsageState.antigravity;
    const usageLoading = subscriptionUsageState.loading.antigravity;

    detail.innerHTML = [
        '<button class="tools-detail-back" onclick="backToToolsCards()">返回工具列表</button>',
        '<div class="subauth-layout">',
        '  <div class="subauth-panel">',
        '    <h3>接入 Antigravity 订阅</h3>',
        '    <div class="subauth-status-grid">',
        '      <div class="subauth-stat"><div class="subauth-stat-label">当前状态</div><div class="subauth-stat-value"><span class="subauth-badge ' + badgeClass + '">' + escapeHtml(stateLabel) + '</span></div></div>',
        '      <div class="subauth-stat"><div class="subauth-stat-label">账号</div><div class="subauth-stat-value">' + escapeHtml(s?.token?.account_id || '未登录') + '</div></div>',
        '      <div class="subauth-stat"><div class="subauth-stat-label">Token 剩余</div><div class="subauth-stat-value">' + escapeHtml(formatExpiresIn(s?.token?.expires_in_seconds)) + '</div></div>',
        '      <div class="subauth-stat"><div class="subauth-stat-label">Client 凭据</div><div class="subauth-stat-value">' + (s?.client?.configured ? escapeHtml(s.client.client_id_masked || '已配置') : '未配置') + '</div></div>',
        '      <div class="subauth-stat"><div class="subauth-stat-label">订阅剩余用量</div><div class="subauth-stat-value">' + subscriptionUsageHtml(usage, usageLoading) + '</div></div>',
        '    </div>',
        '    <div class="subauth-actions">',
        '      <button class="btn" onclick="loadAntigravityAuthStatus()" ' + (busy ? 'disabled' : '') + '>刷新状态</button>',
        '      <button class="btn btn-primary" onclick="discoverAntigravityClient()" ' + (busy ? 'disabled' : '') + '>' + (antigravityAuthState.busyAction === 'discover' ? '提取中...' : '从本机提取') + '</button>',
        '      <button class="btn btn-primary" onclick="loginAntigravitySubscription()" ' + (busy ? 'disabled' : '') + '>' + (antigravityAuthState.busyAction === 'login-start' ? '启动中...' : (antigravityAuthState.busyAction === 'login-wait' ? '等待授权中' : '一键登录')) + '</button>',
        (antigravityAuthState.busyAction === 'login-wait' ? '<button class="btn" onclick="cancelAntigravityLoginWait()">取消等待</button>' : ''),
        '      <button class="btn" onclick="toggleAntigravityManualForm()" ' + (busy ? 'disabled' : '') + '>手动填写</button>',
        '      <button class="btn" onclick="loadSubscriptionUsage(\'antigravity\')" ' + (busy ? 'disabled' : '') + '>' + (usageLoading ? '获取中...' : '刷新剩余用量') + '</button>',
        '    </div>',
        antigravityAuthState.showManual ? (
          '<div class="subauth-form-row">' +
          '<input id="ag-client-id" class="subauth-input" placeholder="client_id（*.apps.googleuser.test）" value="' + escapeHtml(antigravityAuthState.clientId || '') + '" oninput="antigravityAuthState.clientId=this.value">' +
          '<input id="ag-client-secret" class="subauth-input" placeholder="client_secret（FAKESEC-...）" value="' + escapeHtml(antigravityAuthState.clientSecret || '') + '" oninput="antigravityAuthState.clientSecret=this.value">' +
          '<div class="subauth-actions" style="margin-top:0;"><button class="btn btn-primary" onclick="saveAntigravityClientCredentials()" ' + (busy ? 'disabled' : '') + '>' + (antigravityAuthState.busyAction === 'save-client' ? '保存中...' : '保存 client 凭据') + '</button></div>' +
          '</div>'
        ) : '',
        antigravityAuthState.error ? ('<div class="subauth-error">' + escapeHtml(antigravityAuthState.error) + '</div>') : '',
        antigravityAuthState.message ? ('<div class="subauth-success">' + escapeHtml(antigravityAuthState.message) + '</div>') : '',
        '    <div class="subauth-help">',
        '      <div>Secrets 文件：<span class="subauth-path">' + escapeHtml(s?.secrets_path || 'antigravity.secrets.json') + '</span></div>',
        '      <div style="margin-top:6px;">本机安装：' + escapeHtml(installHint) + '</div>',
        '      <div style="margin-top:6px;">节点配置：' + escapeHtml(nodeHint) + '</div>',
        (antigravityAuthState.authUrl ? ('      <div style="margin-top:10px;"><strong>完整授权链接</strong><div class="subauth-path" style="margin-top:4px;user-select:all;">' + escapeHtml(antigravityAuthState.authUrl) + '</div><div class="subauth-muted" style="margin-top:4px;">必须整段复制。若默认账号不对，打开后点“使用其他账号”。</div><button class="btn" style="margin-top:8px;" onclick="navigator.clipboard.writeText(antigravityAuthState.authUrl||&quot;&quot;)">复制完整链接</button><button class="btn" style="margin-top:8px;margin-left:8px;" onclick="if(antigravityAuthState.authUrl){window.open(antigravityAuthState.authUrl,&quot;_blank&quot;,&quot;noopener,noreferrer&quot;)}">重新打开链接</button></div>') : ''),
        '    </div>',
        '  </div>',
        '  <div class="subauth-panel">',
        '    <h3>接下来做什么</h3>',
        '    <ol class="subauth-steps">' + nextSteps + '</ol>',
        '    <div class="subauth-help">',
        '      <div><strong>真实上游协议</strong></div>',
        '      <div class="subauth-muted" style="margin-top:6px;">' + escapeHtml(s?.protocol_note || 'Antigravity 节点真实上游是 Google v1internal gRPC，不是 Anthropic Messages。') + '</div>',
        '      <div style="margin-top:12px;"><strong>等价 CLI</strong></div>',
        '      <div class="subauth-muted" style="margin-top:6px;">',
        '        <div><code>' + escapeHtml(s?.cli?.discover || 'shrimp upstream google-oauth discover') + '</code></div>',
        '        <div><code>' + escapeHtml(s?.cli?.login || 'shrimp upstream google-oauth login') + '</code></div>',
        '        <div><code>' + escapeHtml(s?.cli?.status || 'shrimp upstream google-oauth status') + '</code></div>',
        '      </div>',
        '    </div>',
        '  </div>',
        '</div>'
    ].join('');
};

window.toggleAntigravityManualForm = function() {
    antigravityAuthState.showManual = !antigravityAuthState.showManual;
    antigravityAuthState.error = '';
    antigravityAuthState.message = '';
    renderAntigravitySubscribeDetail(false);
};

window.discoverAntigravityClient = async function() {
    antigravityAuthState.busyAction = 'discover';
    antigravityAuthState.error = '';
    antigravityAuthState.message = '';
    renderAntigravitySubscribeDetail(false);
    try {
        const res = await fetch('/v1/subscription-auth/antigravity/discover', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ save: true }),
        });
        const json = await res.json();
        if (!res.ok || json.success === false) {
            throw new Error(json?.error?.message || json?.message || '提取失败');
        }
        antigravityAuthState.status = json.status || antigravityAuthState.status;
        antigravityAuthState.message = json.message || '已提取并保存 client 凭据';
        if (json.client_id) antigravityAuthState.clientId = json.client_id;
    } catch (err) {
        antigravityAuthState.error = err.message || String(err);
        antigravityAuthState.showManual = true;
    } finally {
        antigravityAuthState.busyAction = '';
        renderAntigravitySubscribeDetail(false);
    }
};

window.saveAntigravityClientCredentials = async function() {
    antigravityAuthState.busyAction = 'save-client';
    antigravityAuthState.error = '';
    antigravityAuthState.message = '';
    renderAntigravitySubscribeDetail(false);
    try {
        const res = await fetch('/v1/subscription-auth/antigravity/save-client', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                client_id: antigravityAuthState.clientId,
                client_secret: antigravityAuthState.clientSecret,
            }),
        });
        const json = await res.json();
        if (!res.ok || json.success === false) {
            throw new Error(json?.error?.message || '保存失败');
        }
        antigravityAuthState.status = json.state || json;
        antigravityAuthState.message = 'client 凭据已保存';
        antigravityAuthState.clientSecret = '';
        antigravityAuthState.showManual = false;
    } catch (err) {
        antigravityAuthState.error = err.message || String(err);
    } finally {
        antigravityAuthState.busyAction = '';
        renderAntigravitySubscribeDetail(false);
    }
};

window.loginAntigravitySubscription = async function() {
    // Cancel any previous poll loop first.
    if (antigravityAuthState.loginPollTimer) {
        clearTimeout(antigravityAuthState.loginPollTimer);
        antigravityAuthState.loginPollTimer = null;
    }

    antigravityAuthState.busyAction = 'login-start';
    antigravityAuthState.error = '';
    antigravityAuthState.message = '正在启动登录...';
    antigravityAuthState.authUrl = '';
    antigravityAuthState.sessionId = '';
    antigravityAuthState.loginStartedAt = Date.now();
    renderAntigravitySubscribeDetail(false);

    try {
        const res = await fetch('/v1/subscription-auth/antigravity/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ force: true }),
        });
        const json = await res.json();
        if (!res.ok || json.success === false) {
            throw new Error(json?.error?.message || '启动登录失败');
        }

        const authUrl = json.auth_url || '';
        antigravityAuthState.authUrl = authUrl;
        antigravityAuthState.sessionId = json.session_id || '';
        antigravityAuthState.message = json.message || '请在浏览器完成授权';
        antigravityAuthState.busyAction = 'login-wait';

        // Open from the browser page itself so Windows never truncates the URL.
        if (authUrl) {
            try { window.open(authUrl, '_blank', 'noopener,noreferrer'); } catch {}
        }
        renderAntigravitySubscribeDetail(false);

        if (!json.session_id) {
            throw new Error('登录会话未返回 session_id');
        }

        const sessionId = json.session_id;
        const deadline = Date.now() + 5 * 60 * 1000;

        const pollOnce = async () => {
            if (antigravityAuthState.sessionId !== sessionId) return; // cancelled/replaced
            if (Date.now() > deadline) {
                antigravityAuthState.busyAction = '';
                antigravityAuthState.error = '登录超时：请确认浏览器完成授权后重试';
                antigravityAuthState.loginPollTimer = null;
                renderAntigravitySubscribeDetail(false);
                return;
            }
            try {
                const pollRes = await fetch('/v1/subscription-auth/antigravity/login-session', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ session_id: sessionId }),
                });
                const poll = await pollRes.json();
                if (antigravityAuthState.sessionId !== sessionId) return;
                if (!pollRes.ok && poll?.error?.type === 'login_session_not_found') {
                    throw new Error(poll.error.message || '登录会话已失效');
                }
                if (poll.phase === 'done') {
                    antigravityAuthState.status = poll.status || antigravityAuthState.status;
                    antigravityAuthState.message = '登录成功：' + (poll.account_id || antigravityAuthState.status?.token?.account_id || '');
                    antigravityAuthState.error = '';
                    antigravityAuthState.busyAction = '';
                    antigravityAuthState.loginPollTimer = null;
                    renderAntigravitySubscribeDetail(false);
                    return;
                }
                if (poll.phase === 'error') {
                    throw new Error(poll.error?.message || '登录失败');
                }
                antigravityAuthState.message = '等待 Google 授权中... 可点“取消等待”继续使用其他功能。若账号不对，复制完整链接并选择正确账号。';
                antigravityAuthState.busyAction = 'login-wait';
                renderAntigravitySubscribeDetail(false);
                antigravityAuthState.loginPollTimer = setTimeout(pollOnce, 1500);
            } catch (err) {
                if (antigravityAuthState.sessionId !== sessionId) return;
                antigravityAuthState.error = err.message || String(err);
                antigravityAuthState.busyAction = '';
                antigravityAuthState.loginPollTimer = null;
                renderAntigravitySubscribeDetail(false);
            }
        };
        antigravityAuthState.loginPollTimer = setTimeout(pollOnce, 1200);
    } catch (err) {
        antigravityAuthState.error = err.message || String(err);
        antigravityAuthState.busyAction = '';
        antigravityAuthState.loginPollTimer = null;
        renderAntigravitySubscribeDetail(false);
    }
};

window.cancelAntigravityLoginWait = function() {
    if (antigravityAuthState.loginPollTimer) {
        clearTimeout(antigravityAuthState.loginPollTimer);
        antigravityAuthState.loginPollTimer = null;
    }
    antigravityAuthState.sessionId = '';
    antigravityAuthState.busyAction = '';
    antigravityAuthState.message = '已取消等待。若浏览器稍后完成授权，可点“刷新状态”查看结果。';
    renderAntigravitySubscribeDetail(false);
};;


function metricsToCount(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return null;
    return Math.floor(n);
}

function metricsRatio(numerator, denominator) {
    if (denominator === 0) return { value: null, unavailable: true };
    return { value: numerator / denominator, unavailable: false };
}

function guidedFromCounts(counts) {
    const tp = metricsToCount(counts.tp) ?? 0;
    const fp = metricsToCount(counts.fp) ?? 0;
    const fn = metricsToCount(counts.fn) ?? 0;
    const tn = metricsToCount(counts.tn) ?? 0;
    const selected = tp + fp;
    const total = tp + fp + fn + tn;
    return {
        total,
        selected,
        selectedWrong: fp,
        missedActual: fn,
    };
}

function syncGuidedFromCounts() {
    metricsState.guided = guidedFromCounts({
        tp: metricsState.tp,
        fp: metricsState.fp,
        fn: metricsState.fn,
        tn: metricsState.tn,
    });
}

function applyGuidedToCounts() {
    const total = metricsToCount(metricsState.guided.total);
    const selected = metricsToCount(metricsState.guided.selected);
    const selectedWrong = metricsToCount(metricsState.guided.selectedWrong);
    const missedActual = metricsToCount(metricsState.guided.missedActual);
    if ([total, selected, selectedWrong, missedActual].some((v) => v == null)) {
        return { error: '业务填写项都必须是大于等于 0 的整数。' };
    }
    if (selected > total) {
        return { error: '“判成目标”的数量不能超过总样本数。' };
    }
    if (selectedWrong > selected) {
        return { error: '“判成目标里的错误数”不能超过“判成目标”的数量。' };
    }
    const notSelected = total - selected;
    if (missedActual > notSelected) {
        return { error: '“漏掉的真实目标”不能超过“没判成目标”的数量。' };
    }
    const tp = selected - selectedWrong;
    const fp = selectedWrong;
    const fn = missedActual;
    const tn = notSelected - missedActual;
    metricsState.tp = tp;
    metricsState.fp = fp;
    metricsState.fn = fn;
    metricsState.tn = tn;
    return {
        guided: {
            total,
            selected,
            notSelected,
            selectedCorrect: tp,
            selectedWrong,
            missedActual,
        },
        counts: { tp, fp, fn, tn },
    };
}

function computeMetricsFromState() {
    let guidedMeta = null;
    if (metricsState.inputMode === 'guided') {
        const guidedResult = applyGuidedToCounts();
        if (guidedResult.error) return guidedResult;
        guidedMeta = guidedResult.guided;
    }
    const tp = metricsToCount(metricsState.tp);
    const fp = metricsToCount(metricsState.fp);
    const fn = metricsToCount(metricsState.fn);
    const tn = metricsToCount(metricsState.tn);
    if ([tp, fp, fn, tn].some((v) => v == null)) {
        return { error: 'TP / FP / FN / TN 都必须是大于等于 0 的整数。' };
    }
    const total = tp + fp + fn + tn;
    const actualPos = tp + fn;
    const actualNeg = fp + tn;
    const predictedPos = tp + fp;
    const accuracy = metricsRatio(tp + tn, total);
    const precision = metricsRatio(tp, predictedPos);
    const recall = metricsRatio(tp, actualPos);
    const f1 = (precision.value == null || recall.value == null)
        ? { value: null, unavailable: true }
        : metricsRatio(2 * precision.value * recall.value, precision.value + recall.value);
    if (!guidedMeta) {
        guidedMeta = {
            total,
            selected: predictedPos,
            notSelected: total - predictedPos,
            selectedCorrect: tp,
            selectedWrong: fp,
            missedActual: fn,
        };
    }
    return {
        counts: { tp, fp, fn, tn },
        guided: guidedMeta,
        totals: {
            total,
            actualPos,
            actualNeg,
            predictedPos,
        },
        metrics: { accuracy, precision, recall, f1 },
    };
}

function formatMetricPercent(metric) {
    if (!metric || metric.value == null) return 'N/A';
    return (metric.value * 100).toFixed(1) + '%';
}

function buildMetricsStory(result) {
    if (result.error) return [result.error];
    const { counts, totals, metrics } = result;
    const lines = [];
    lines.push('一共 ' + totals.total + ' 条样本：实际正例 ' + totals.actualPos + '，实际负例 ' + totals.actualNeg + '。');
    lines.push('模型报出 ' + totals.predictedPos + ' 个正例：其中 TP ' + counts.tp + ' 个真对，FP ' + counts.fp + ' 个误报。');
    lines.push('真实正例里抓回 ' + counts.tp + ' 个，漏掉 ' + counts.fn + ' 个（FN）。');
    if (metrics.precision.value == null) lines.push('精准率无法计算：模型没有预测出任何正例。');
    else lines.push('精准率 ' + formatMetricPercent(metrics.precision) + '：你报出来的正例里，大约 ' + formatMetricPercent(metrics.precision) + ' 是真的。');
    if (metrics.recall.value == null) lines.push('召回率无法计算：数据里没有真实正例。');
    else lines.push('召回率 ' + formatMetricPercent(metrics.recall) + '：真实正例里，大约 ' + formatMetricPercent(metrics.recall) + ' 被找回来了。');
    if (metrics.accuracy.value != null) {
        lines.push('准确率 ' + formatMetricPercent(metrics.accuracy) + '：所有判断里，对了 ' + formatMetricPercent(metrics.accuracy) + '。');
    }
    if (
        totals.total > 0
        && totals.actualPos > 0
        && totals.actualPos / totals.total <= 0.1
        && metrics.accuracy.value != null
        && metrics.accuracy.value >= 0.9
        && (metrics.recall.value == null || metrics.recall.value < 0.5)
    ) {
        lines.push('注意：正例很少时，准确率容易虚高。即使漏掉大量正例，准确率也可能看起来不错。');
    } else if (metrics.precision.value != null && metrics.recall.value != null) {
        if (metrics.precision.value - metrics.recall.value >= 0.15) {
            lines.push('当前更偏“报得准，但抓得不全”：误报少，漏报更多。');
        } else if (metrics.recall.value - metrics.precision.value >= 0.15) {
            lines.push('当前更偏“抓得全，但水分更大”：漏报少，误报更多。');
        } else {
            lines.push('当前精准率和召回率比较接近，没有明显偏向某一侧。');
        }
    }
    return lines;
}

function metricsMetricCardHtml(label, metric, hint, tone = '') {
    const toneClass = tone ? (' ' + tone) : '';
    return '<div class="metrics-metric-card' + toneClass + '">'
        + '<div class="label">' + label + '</div>'
        + '<div class="value">' + escapeHtml(formatMetricPercent(metric)) + '</div>'
        + '<div class="hint">' + hint + '</div>'
        + '</div>';
}

function buildMetricsBridgeHtml(result) {
    if (result.error) {
        return '<div class="metrics-status-slot" id="metrics-status-slot"><div class="metrics-hint-error">' + escapeHtml(result.error) + '</div></div>';
    }
    return '<div class="metrics-status-slot" id="metrics-status-slot">'
        + '<div class="metrics-bridge" id="metrics-bridge">'
        + '<h4>系统已翻译成专家口径</h4>'
        + '<div class="metrics-bridge-grid">'
        + '<div class="metrics-bridge-item tp"><strong id="metrics-bridge-tp">TP 真正例 = ' + escapeHtml(String(result.counts?.tp ?? 0)) + '</strong><span>判成目标，而且判对了</span></div>'
        + '<div class="metrics-bridge-item fp"><strong id="metrics-bridge-fp">FP 假正例 = ' + escapeHtml(String(result.counts?.fp ?? 0)) + '</strong><span>判成目标，但其实错了（误报）</span></div>'
        + '<div class="metrics-bridge-item fn"><strong id="metrics-bridge-fn">FN 假负例 = ' + escapeHtml(String(result.counts?.fn ?? 0)) + '</strong><span>没判成目标，但其实是目标（漏报）</span></div>'
        + '<div class="metrics-bridge-item tn"><strong id="metrics-bridge-tn">TN 真负例 = ' + escapeHtml(String(result.counts?.tn ?? 0)) + '</strong><span>没判成目标，而且本来也不是</span></div>'
        + '</div>'
        + '<p class="metrics-bridge-note" id="metrics-bridge-note">没判成目标 = ' + escapeHtml(String(result.guided?.notSelected ?? 0)) + '；判对的目标 = ' + escapeHtml(String(result.guided?.selectedCorrect ?? 0)) + '。切换到“直接填 TP/FP/FN/TN”时会沿用这组数。</p>'
        + '</div></div>';
}

function buildMetricsInputBodyHtml(result) {
    if (metricsState.inputMode === 'guided') {
        return '<p>先按业务场景填写，系统会自动翻译成 TP / FP / FN / TN，帮你慢慢对齐专家口径。</p>'
            + '<div class="metrics-grid-inputs">'
            + '<div class="metrics-input-card guided-total"><label>一共有多少样本</label><input type="number" min="0" step="1" data-metrics-field="total" value="' + escapeHtml(String(metricsState.guided.total)) + '" oninput="onMetricsGuidedInput(\'total\', this.value)" /></div>'
            + '<div class="metrics-input-card guided-selected"><label>其中有多少被判成目标</label><input type="number" min="0" step="1" data-metrics-field="selected" value="' + escapeHtml(String(metricsState.guided.selected)) + '" oninput="onMetricsGuidedInput(\'selected\', this.value)" /></div>'
            + '<div class="metrics-input-card guided-wrong"><label>判成目标里，有多少其实是错的</label><input type="number" min="0" step="1" data-metrics-field="selectedWrong" value="' + escapeHtml(String(metricsState.guided.selectedWrong)) + '" oninput="onMetricsGuidedInput(\'selectedWrong\', this.value)" /></div>'
            + '<div class="metrics-input-card guided-missed"><label>没判成目标里，有多少其实本该是目标</label><input type="number" min="0" step="1" data-metrics-field="missedActual" value="' + escapeHtml(String(metricsState.guided.missedActual)) + '" oninput="onMetricsGuidedInput(\'missedActual\', this.value)" /></div>'
            + '</div>'
            + buildMetricsBridgeHtml(result);
    }
    return '<p>直接填写 TP / FP / FN / TN。也可先点上方示例，再改成你的数。</p>'
        + '<div class="metrics-grid-inputs">'
        + '<div class="metrics-input-card tp"><label>TP 真正例</label><input type="number" min="0" step="1" data-metrics-field="tp" value="' + escapeHtml(String(metricsState.tp)) + '" oninput="onMetricsCountInput(\'tp\', this.value)" /></div>'
        + '<div class="metrics-input-card fp"><label>FP 假正例（误报）</label><input type="number" min="0" step="1" data-metrics-field="fp" value="' + escapeHtml(String(metricsState.fp)) + '" oninput="onMetricsCountInput(\'fp\', this.value)" /></div>'
        + '<div class="metrics-input-card fn"><label>FN 假负例（漏报）</label><input type="number" min="0" step="1" data-metrics-field="fn" value="' + escapeHtml(String(metricsState.fn)) + '" oninput="onMetricsCountInput(\'fn\', this.value)" /></div>'
        + '<div class="metrics-input-card tn"><label>TN 真负例</label><input type="number" min="0" step="1" data-metrics-field="tn" value="' + escapeHtml(String(metricsState.tn)) + '" oninput="onMetricsCountInput(\'tn\', this.value)" /></div>'
        + '</div>';
}

function buildMetricsResultBodyHtml(result) {
    if (result.error) {
        return '<div class="embed-error">' + escapeHtml(result.error) + '</div>';
    }
    const story = buildMetricsStory(result);
    return '<div class="metrics-metric-grid">'
        + metricsMetricCardHtml('准确率 Accuracy', result.metrics.accuracy, '全部判断里对了多少', 'accuracy')
        + metricsMetricCardHtml('精准率 Precision', result.metrics.precision, '报出的正例里有多少真对', 'precision')
        + metricsMetricCardHtml('召回率 Recall', result.metrics.recall, '真实正例里抓回了多少', 'recall')
        + metricsMetricCardHtml('F1', result.metrics.f1, '精准率与召回率的调和平均', 'f1')
        + '</div>'
        + '<div style="margin-top:14px;">'
        + '<p style="margin-bottom:6px;"><strong style="color:var(--text-primary);">人话报告</strong></p>'
        + '<ul class="metrics-list">'
        + story.map((line) => '<li>' + escapeHtml(line) + '</li>').join('')
        + '</ul>'
        + '</div>';
}

function updateMetricsLiveView(options = {}) {
    const rebuildInput = options.rebuildInput === true;
    const result = computeMetricsFromState();
    const countOrState = (key) => String(result.counts ? result.counts[key] : metricsState[key]);
    ['tp', 'fp', 'fn', 'tn'].forEach((key) => {
        const el = document.getElementById('metrics-count-' + key);
        if (el) el.textContent = countOrState(key);
    });

    document.querySelectorAll('.metrics-pill[data-scenario-id]').forEach((btn) => {
        const id = btn.getAttribute('data-scenario-id');
        btn.classList.toggle('active', metricsState.scenario === id);
    });
    const summary = document.getElementById('metrics-scenario-summary');
    const lesson = document.getElementById('metrics-scenario-lesson');
    const scenario = metricsScenarios[metricsState.scenario] || metricsScenarios.spam;
    if (summary) summary.textContent = scenario.summary;
    if (lesson) lesson.innerHTML = '<strong style="color:var(--text-primary);">点题：</strong>' + escapeHtml(scenario.lesson);

    document.querySelectorAll('.metrics-mode-btn[data-metrics-mode]').forEach((btn) => {
        const mode = btn.getAttribute('data-metrics-mode');
        btn.classList.toggle('active', mode === metricsState.inputMode);
    });

    const inputBody = document.getElementById('metrics-input-body');
    if (inputBody && rebuildInput) {
        inputBody.innerHTML = buildMetricsInputBodyHtml(result);
    } else if (inputBody && metricsState.inputMode === 'guided') {
        const statusHtml = buildMetricsBridgeHtml(result);
        const statusSlot = document.getElementById('metrics-status-slot');
        if (statusSlot) statusSlot.outerHTML = statusHtml;
        else inputBody.insertAdjacentHTML('beforeend', statusHtml);
        const statusNodes = inputBody.querySelectorAll('#metrics-status-slot');
        statusNodes.forEach((node, idx) => { if (idx > 0) node.remove(); });
    }

    const resultBody = document.getElementById('metrics-result-body');
    if (resultBody) resultBody.innerHTML = buildMetricsResultBodyHtml(result);
    return result;
}

window.applyMetricsScenario = function(id) {
    const scenario = metricsScenarios[id] || metricsScenarios.spam;
    metricsState.scenario = scenario.id;
    metricsState.tp = scenario.counts.tp;
    metricsState.fp = scenario.counts.fp;
    metricsState.fn = scenario.counts.fn;
    metricsState.tn = scenario.counts.tn;
    syncGuidedFromCounts();
    if (document.getElementById('metrics-input-body')) {
        updateMetricsLiveView({ rebuildInput: true });
    } else {
        renderClassificationMetricsDetail();
    }
};

window.setMetricsInputMode = function(mode) {
    metricsState.inputMode = mode === 'expert' ? 'expert' : 'guided';
    if (metricsState.inputMode === 'guided') {
        syncGuidedFromCounts();
    } else {
        applyGuidedToCounts();
    }
    if (document.getElementById('metrics-input-body')) {
        updateMetricsLiveView({ rebuildInput: true });
    } else {
        renderClassificationMetricsDetail();
    }
};

window.onMetricsCountInput = function(field, value) {
    metricsState[field] = value;
    metricsState.scenario = 'custom';
    if (metricsState.inputMode === 'expert') {
        syncGuidedFromCounts();
    }
    updateMetricsLiveView();
};

window.onMetricsGuidedInput = function(field, value) {
    metricsState.guided[field] = value;
    metricsState.scenario = 'custom';
    updateMetricsLiveView();
};

window.resetMetricsExample = function() {
    applyMetricsScenario(metricsState.scenario === 'custom' ? 'spam' : metricsState.scenario);
};

window.renderClassificationMetricsDetail = function() {
    const cards = document.getElementById('tools-cards');
    const detail = document.getElementById('tools-detail');
    if (!cards || !detail) return;
    cards.style.display = 'none';
    const result = computeMetricsFromState();
    const scenario = metricsScenarios[metricsState.scenario] || metricsScenarios.spam;
    const countOrState = (key) => escapeHtml(String(result.counts ? result.counts[key] : metricsState[key]));
    detail.innerHTML = `
        <button class="tools-detail-back" onclick="backToToolsCards()">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>
            返回工具列表
        </button>

        <div class="metrics-section-head">
            <h2>教学区</h2>
            <p>先建立概念，再看例子。</p>
        </div>
        <div class="metrics-teach">
            <div class="metrics-stack">
                <div class="metrics-panel">
                    <h3>先认清四格</h3>
                    <p>所有分类指标，都先从混淆矩阵这四格开始。先有“实际”，再有“预测”。下方数字会跟随当前示例/输入变化，方便对照。</p>
                    <div class="metrics-matrix">
                        <div></div>
                        <div class="metrics-matrix-label">实际正例</div>
                        <div class="metrics-matrix-label">实际负例</div>
                        <div class="metrics-matrix-label">预测正例</div>
                        <div class="metrics-cell tp"><strong>TP 真正例</strong><span>预测是，实际也是</span><div class="metrics-count" id="metrics-count-tp">${countOrState('tp')}</div></div>
                        <div class="metrics-cell fp"><strong>FP 假正例</strong><span>预测是，实际不是（误报）</span><div class="metrics-count" id="metrics-count-fp">${countOrState('fp')}</div></div>
                        <div class="metrics-matrix-label">预测负例</div>
                        <div class="metrics-cell fn"><strong>FN 假负例</strong><span>预测不是，实际是（漏报）</span><div class="metrics-count" id="metrics-count-fn">${countOrState('fn')}</div></div>
                        <div class="metrics-cell tn"><strong>TN 真负例</strong><span>预测不是，实际也不是</span><div class="metrics-count" id="metrics-count-tn">${countOrState('tn')}</div></div>
                    </div>
                </div>

                <div class="metrics-panel">
                    <h3>用例子看懂</h3>
                    <p>点场景会加载一组教学数据，并同步到下方计算区。</p>
                    <div class="metrics-pills">
                        ${Object.values(metricsScenarios).map((item) => (
                            '<button class="metrics-pill ' + (metricsState.scenario === item.id ? 'active' : '') + '" data-scenario-id="' + item.id + '" onclick="applyMetricsScenario(\'' + item.id + '\')">' + escapeHtml(item.title) + '</button>'
                        )).join('')}
                    </div>
                    <p id="metrics-scenario-summary" style="margin-top:12px;">${escapeHtml(scenario.summary)}</p>
                    <p id="metrics-scenario-lesson" style="margin-top:8px;"><strong style="color:var(--text-primary);">点题：</strong>${escapeHtml(scenario.lesson)}</p>
                </div>
            </div>

            <div class="metrics-stack">
                <div class="metrics-panel">
                    <h3>三个主指标分别回答什么</h3>
                    <ul class="metrics-list">
                        <li><strong style="color:var(--text-primary);">Accuracy 准确率</strong>：我整体靠不靠谱？</li>
                        <li><strong style="color:var(--text-primary);">Precision 精准率</strong>：我报出来的结果水分大不大？</li>
                        <li><strong style="color:var(--text-primary);">Recall 召回率</strong>：我漏了多少该抓的？</li>
                    </ul>
                    <div style="margin-top:12px;">
                        <p>Accuracy = (TP + TN) / (TP + TN + FP + FN)</p>
                        <p>Precision = TP / (TP + FP)</p>
                        <p>Recall = TP / (TP + FN)</p>
                    </div>
                </div>

                <div class="metrics-panel">
                    <h3>易混概念</h3>
                    <div class="metrics-compare">
                        <div class="metrics-compare-item">
                            <strong>Accuracy vs Precision</strong>
                            <span>准确率看“整体对不对”；精准率只看“你报出来的正例里有多少是真的”。中文都常被叫准确率，但不是一回事。</span>
                        </div>
                        <div class="metrics-compare-item">
                            <strong>Precision vs Recall</strong>
                            <span>精准率怕误报，召回率怕漏报。一个问“报得准不准”，一个问“抓得全不全”。</span>
                        </div>
                        <div class="metrics-compare-item">
                            <strong>FP vs FN</strong>
                            <span>FP 是误报：不该抓却抓了。FN 是漏报：该抓却没抓。哪个更贵，取决于业务。</span>
                        </div>
                        <div class="metrics-compare-item">
                            <strong>Accuracy 为什么会骗人</strong>
                            <span>正例很少时，模型即使几乎全预测成负例，准确率也可能很高，但召回率可以是 0。</span>
                        </div>
                    </div>
                </div>
            </div>
        </div>

        <div class="metrics-calc-shell">
            <div class="metrics-section-head">
                <h2>计算区</h2>
                <p>改数字后立即重算，结果紧跟在右侧。</p>
            </div>
            <div class="metrics-calc-grid">
                <div class="metrics-panel">
                    <h3>动手计算</h3>
                    <div class="metrics-mode-switch">
                        <button class="metrics-mode-btn ${metricsState.inputMode === 'guided' ? 'active' : ''}" data-metrics-mode="guided" onclick="setMetricsInputMode('guided')">业务引导填写</button>
                        <button class="metrics-mode-btn ${metricsState.inputMode === 'expert' ? 'active' : ''}" data-metrics-mode="expert" onclick="setMetricsInputMode('expert')">直接填 TP/FP/FN/TN</button>
                    </div>
                    <div id="metrics-input-body">
                    ${buildMetricsInputBodyHtml(result)}
                    </div>
                    <div class="metrics-actions">
                        <button class="btn" onclick="resetMetricsExample()">恢复当前示例</button>
                        <button class="btn" onclick="applyMetricsScenario('imbalance')">加载不平衡陷阱</button>
                    </div>
                </div>

                <div class="metrics-panel">
                    <h3>结果与人话解释</h3>
                    <div id="metrics-result-body" class="metrics-result-body">
                    ${buildMetricsResultBodyHtml(result)}
                    </div>
                </div>
            </div>
        </div>
    `;
};

// Shared by image/video/TTS mini-tools. Capability type is selected by endpoint purpose, never protocol type.
function getMediaEndpoints(client, purpose) {
    return (config.clients[client]?.endpoints || []).filter(
        ep => ep.purpose === purpose && ep.enabled !== false
    );
}

function mediaHistoryPreviewUrl(historyId) {
    return historyId ? '/v1/media/files/' + encodeURIComponent(historyId) : '';
}

function parseImagePaths(value) {
    return String(value || '').split(/[\n,]/).map(item => item.trim()).filter(Boolean);
}

function getEmbeddingEndpoints(client) {
    const eps = (config.clients[client]?.endpoints || []).filter(
        ep => ep.purpose === 'embedding' && ep.enabled !== false
    );
    return eps;
}

// Expose for external modules (video-kb etc.)
window.__gatewayConfig = () => config;
window.__getEmbeddingEndpoints = getEmbeddingEndpoints;
window.__clientDisplayName = clientDisplayName;


function renderMediaHistoryHtml(entries, mediaType) {
    if (!entries.length) return '<div class="media-gen-tip">暂无本地生成历史。</div>';
    return '<div class="media-gen-history">' + entries.map(entry => {
        const path = String(entry.file_path || '');
        const previewUrl = mediaHistoryPreviewUrl(entry.id);
        const prompt = entry.prompt || '未记录提示词';
        const timestamp = entry.timestamp ? new Date(entry.timestamp).toLocaleString('zh-CN', { hour12: false }) : '';
        const preview = path
            ? '<img class="media-gen-history-thumb" src="' + escapeHtml(previewUrl) + '" alt="历史生成图片" onerror="this.style.visibility=\'hidden\'">'
            : '<div class="media-gen-history-thumb"></div>';
        return '<div class="media-gen-history-item">' + preview +
            '<div><div class="media-gen-history-prompt">' + escapeHtml(prompt) + '</div>' +
            '<div class="media-gen-history-meta">' + escapeHtml(timestamp + (entry.model ? ' · ' + entry.model : '') + (path ? ' · ' + path : '')) + '</div></div>' +
            '<button class="btn" style="padding:4px 8px;font-size:11px;" onclick="deleteMediaHistoryEntry(' + escapeHtml(JSON.stringify(mediaType)) + ', ' + escapeHtml(JSON.stringify(entry.id)) + ')">删除</button>' +
            '</div>';
    }).join('') + '</div>';
}

async function loadMediaHistory(mediaType) {
    const registry = MEDIA_HISTORY_TOOL_REGISTRY.get(mediaType);
    if (!registry) return;
    const { state } = registry;
    state.historyLoading = true;
    if (toolsView === registry.toolId) registry.render();
    try {
        const res = await fetch(MEDIA_HISTORY_PATHS[mediaType] || ('/v1/media/history?media_type=' + encodeURIComponent(mediaType)), {
            headers: { 'X-Gateway-Client': state.client }
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error?.message || '加载历史失败 (' + res.status + ')');
        state.history = Array.isArray(json.entries) ? json.entries : [];
        state.historyLoaded = true;
    } catch (err) {
        state.history = [];
        state.historyLoaded = true;
        state.error = state.error || (err.message || String(err));
    } finally {
        state.historyLoading = false;
        if (toolsView === registry.toolId) registry.render();
    }
}


window.renderClaudeModelCatalogDetail = function() {
    const cards = document.getElementById('tools-cards');
    const detail = document.getElementById('tools-detail');
    if (!cards || !detail) return;
    cards.style.display = 'none';
    toolsView = 'claude-model-catalog';
    const cat = getClaudeModelCatalogConfig();
    const builtin = BUILTIN_CLAUDE_OFFICIAL_MODELS.map((id) => `<span class="tag">${escapeHtml(id)}</span>`).join('');
    const user = (cat.user_models || []).map((id, i) => `<span class="tag">${escapeHtml(id)} <button type="button" onclick="removeClaudeUserModel(${i})" title="删除">×</button></span>`).join('');
    detail.innerHTML = `
        <button class="tools-detail-back" onclick="backToToolsCards()">返回工具列表</button>
        <div class="media-gen-panel">
            <h3>Claude 模型列表</h3>
            <p class="media-gen-tip">用于 Claude Desktop 节点「模型映射」左侧原模型候选项。内置列表始终保留；你可追加自定义模型名。</p>
            <div class="form-group full"><label>内置官方候选项</label><div class="tags-list">${builtin || '<span class="media-gen-tip">无</span>'}</div></div>
            <div class="form-group full"><label>用户自定义</label>
                <div class="tags-list">${user || '<span class="media-gen-tip">暂无自定义模型</span>'}</div>
                <div class="add-mapping-row" style="margin-top:10px">
                    <input type="text" id="claude-user-model-input" class="mono" placeholder="追加模型名，例如 claude-sonnet-4-6" onkeydown="if(event.key==='Enter'){event.preventDefault(); addClaudeUserModel();}">
                    <button type="button" class="btn btn-primary" onclick="addClaudeUserModel()">添加</button>
                </div>
            </div>
            <div class="form-group full"><label>当前合并结果预览</label>
                <div class="tags-list">${mergeClaudeOfficialModelsLocal().map((id) => `<span class="tag">${escapeHtml(id)}</span>`).join('')}</div>
            </div>
            <button class="btn btn-primary" onclick="saveClaudeModelCatalog()">保存到配置</button>
        </div>`;
};

window.addClaudeUserModel = function() {
    const input = document.getElementById('claude-user-model-input');
    const value = String(input?.value || '').trim();
    if (!value) return;
    const cat = getClaudeModelCatalogConfig();
    if (!cat.user_models.includes(value)) cat.user_models.push(value);
    if (input) input.value = '';
    renderClaudeModelCatalogDetail();
};

window.removeClaudeUserModel = function(index) {
    const cat = getClaudeModelCatalogConfig();
    cat.user_models.splice(index, 1);
    renderClaudeModelCatalogDetail();
};

window.saveClaudeModelCatalog = async function() {
    getClaudeModelCatalogConfig();
    const ok = await saveConfig({ client: activeClient, scope: 'global' });
    if (ok) showToast('Claude 模型列表已保存', 'success');
};

function renderWebSearchHistoryHtml(entries) {
    if (!entries.length) return '<div class="media-gen-tip">暂无本地搜索历史。</div>';
    return '<div class="media-gen-history">' + entries.map(entry => {
        const query = entry.prompt || '未记录查询词';
        const timestamp = entry.timestamp ? new Date(entry.timestamp).toLocaleString('zh-CN', { hour12: false }) : '';
        const provider = entry.provider || '';
        return '<div class="media-gen-history-item" style="align-items:flex-start;">' +
            '<div style="flex:1;min-width:0;">' +
            '<div class="media-gen-history-prompt">' + escapeHtml(query) + '</div>' +
            '<div class="media-gen-history-meta">' + escapeHtml(timestamp + (provider ? ' · ' + provider : '')) + '</div>' +
            '</div>' +
            '<div style="display:flex;gap:6px;">' +
            (entry.file_path ? '<button class="btn" style="padding:4px 8px;font-size:11px;" onclick="viewWebSearchHistory(' + escapeHtml(JSON.stringify(entry.id)) + ')">查看</button>' : '') +
            '<button class="btn" style="padding:4px 8px;font-size:11px;" onclick="deleteMediaHistoryEntry(' + escapeHtml(JSON.stringify('web_search')) + ', ' + escapeHtml(JSON.stringify(entry.id)) + ')">删除</button>' +
            '</div></div>';
    }).join('') + '</div>';
}

window.viewWebSearchHistory = async function(historyId) {
    const url = mediaHistoryPreviewUrl(historyId);
    if (!url) { showToast('该历史记录无关联文件', 'danger'); return; }
    let data = null;
    try {
        const res = await fetch(url);
        data = await res.json();
    } catch (err) {
        showToast('加载搜索结果失败: ' + (err.message || err), 'danger');
        return;
    }
    const query = escapeHtml(data.query || '未记录查询词');
    const provider = escapeHtml(data.provider || '');
    const answer = data.answer ? '<div class="ws-answer"><strong>摘要：</strong>' + escapeHtml(data.answer) + '</div>' : '';
    const results = Array.isArray(data.results) ? data.results : [];
    const listHtml = results.length ? results.map((item, i) => {
        const title = escapeHtml(item.title || '(无标题)');
        const link = item.url ? escapeHtml(item.url) : '';
        const snippet = item.snippet ? '<div class="ws-snippet">' + escapeHtml(item.snippet) + '</div>' : '';
        return '<div class="ws-item"><div class="ws-title">' + (link ? '<a href="' + link + '" target="_blank" rel="noopener noreferrer">' + (i+1) + '. ' + title + '</a>' : (i+1) + '. ' + title) + '</div>' + (link ? '<div class="ws-url">' + link + '</div>' : '') + snippet + '</div>';
    }).join('') : '<div class="ws-empty">未找到相关结果。</div>';
    const html = '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>Shrimp</title><style>'
        + 'body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;max-width:900px;margin:24px auto;padding:0 20px;color:#222;background:#fafafa}'
        + 'h1{font-size:18px;margin:0 0 4px}'
        + '.ws-meta{color:#888;font-size:12px;margin-bottom:16px}'
        + '.ws-answer{background:#fff;border:1px solid #e0e0e0;border-radius:8px;padding:12px 16px;margin-bottom:16px;font-size:14px;line-height:1.6}'
        + '.ws-item{background:#fff;border:1px solid #e0e0e0;border-radius:8px;padding:10px 14px;margin-bottom:10px}'
        + '.ws-title{font-size:14px;font-weight:600}'
        + '.ws-title a{color:#1a73e8;text-decoration:none}'
        + '.ws-title a:hover{text-decoration:underline}'
        + '.ws-url{font-size:11px;color:#888;word-break:break-all;margin-top:2px}'
        + '.ws-snippet{font-size:13px;color:#555;margin-top:6px;line-height:1.5}'
        + '.ws-empty{color:#888;padding:20px;text-align:center}'
        + '</style></head><body>'
        + '<h1>Shrimp · 联网搜索结果</h1>'
        + '<div class="ws-meta">查询词：' + query + (provider ? ' · 服务商：' + provider : '') + '</div>'
        + answer
        + '<div class="ws-list">' + listHtml + '</div>'
        + '</body></html>';
    const w = window.open('', 'Shrimp');
    if (!w) { showToast('弹窗被浏览器拦截，请允许后重试', 'danger'); return; }
    w.document.open();
    w.document.write(html);
    w.document.close();
};

window.renderWebSearchDetail = function() {
    const cards = document.getElementById('tools-cards');
    const detail = document.getElementById('tools-detail');
    if (!cards || !detail) return;
    cards.style.display = 'none';
    toolsView = 'web-search';

    const endpoints = getMediaEndpoints(webSearchState.client, 'web_search');
    const selectedEndpoint = endpoints.find(ep => ep.id === webSearchState.endpointId) || endpoints[0] || null;
    if (selectedEndpoint && webSearchState.endpointId !== selectedEndpoint.id) {
        webSearchState.endpointId = selectedEndpoint.id;
    }
    const clients = Object.keys(config.clients || {});
    const clientSelect = renderUiSelectHtml({
        id: 'web-search-client',
        value: webSearchState.client,
        options: clients.map(client => ({ value: client, label: clientDisplayName(client) })),
        placeholder: '选择 Client',
        onChange: (value) => onWebSearchClientChange(value),
    });
    const endpointSelect = renderUiSelectHtml({
        id: 'web-search-endpoint',
        value: webSearchState.endpointId || '',
        options: endpoints.length
            ? endpoints.map(ep => ({ value: ep.id, label: ep.name || ep.id, description: ep.provider || '' }))
            : [{ value: '', label: '无可用节点' }],
        disabled: !endpoints.length,
        placeholder: '无可用节点',
        onChange: (value) => onWebSearchEndpointChange(value),
    });
    const maxSelect = renderUiSelectHtml({
        id: 'web-search-max',
        value: String(webSearchState.maxResults),
        options: ['3','5','8','10'].map(n => ({ value: n, label: n + ' 条' })),
        onChange: (value) => { webSearchState.maxResults = Number(value); },
    });
    const timeSelect = renderUiSelectHtml({
        id: 'web-search-time',
        value: webSearchState.timeRange,
        options: [
            { value: '', label: '不限时间' },
            { value: 'day', label: '最近一天' },
            { value: 'week', label: '最近一周' },
            { value: 'month', label: '最近一月' },
            { value: 'year', label: '最近一年' },
        ],
        onChange: (value) => { webSearchState.timeRange = value; },
    });
    const noNodeHint = endpoints.length === 0 ? '<div class="media-gen-error">该 client 没有已启用的联网搜索节点。请到代理节点添加 purpose=web_search 的节点。</div>' : '';
    const resultHtml = renderWebSearchResult();
    const historyHtml = webSearchState.historyLoading ? '<div class="media-gen-tip">正在加载历史...</div>' : renderWebSearchHistoryHtml(webSearchState.history);

    detail.innerHTML = `
        <button class="tools-detail-back" onclick="backToToolsCards()">返回工具列表</button>
        <div class="media-gen-layout">
            <div class="media-gen-panel">
                <h3>联网搜索</h3>
                ${noNodeHint}
                <div class="media-gen-form-group"><label>Client</label>
                    ${clientSelect}</div>
                <div class="media-gen-form-group"><label>搜索节点</label>
                    ${endpointSelect}</div>
                <div class="media-gen-form-group"><label>结果数量</label>
                    ${maxSelect}</div>
                <div class="media-gen-form-group"><label>时间范围</label>
                    ${timeSelect}</div>
                <div class="media-gen-form-group"><label>查询词</label>
                    <textarea id="web-search-query" class="media-gen-form-control media-gen-textarea" placeholder="输入要搜索的关键词或问题" oninput="webSearchState.query=this.value">${escapeHtml(webSearchState.query)}</textarea></div>
                <div class="media-gen-tags">
                    ${['最新资讯','技术文档','行业趋势','价格查询','科普解释'].map(tag => '<button type="button" class="media-gen-tag" onclick="applyWebSearchSuggestion(\'' + tag + '\')">' + tag + '</button>').join('')}
                </div>
                <div class="media-gen-tip"><strong>提示：</strong>查询词尽量具体，可加上时间或地域限定。结果来自已配置的 web_search 节点（如 Tavily），搜索结果会保存为本地 JSON 文件供后续查看。</div>
                <button class="btn btn-primary" onclick="runWebSearch()" ${webSearchState.loading || !endpoints.length ? 'disabled' : ''}>${webSearchState.loading ? '搜索中...' : '执行搜索'}</button>
            </div>
            <div class="media-gen-panel"><h3>结果</h3>${resultHtml}<h3 style="margin-top:18px;">本地历史</h3>${historyHtml}</div>
        </div>`;
    if (!webSearchState.historyLoading && !webSearchState.historyLoaded) loadMediaHistory('web_search');
};

window.onWebSearchClientChange = function(client) {
    webSearchState.client = client;
    webSearchState.endpointId = '';
    webSearchState.result = null;
    webSearchState.error = '';
    webSearchState.history = [];
    webSearchState.historyLoaded = false;
    renderWebSearchDetail();
};

window.onWebSearchEndpointChange = function(endpointId) {
    webSearchState.endpointId = endpointId;
    webSearchState.result = null;
    webSearchState.error = '';
    renderWebSearchDetail();
};

window.applyWebSearchSuggestion = function(tag) {
    const suggestions = {
        '最新资讯': '2026 最新科技资讯',
        '技术文档': 'React 19 新特性 官方文档',
        '行业趋势': 'AI 编程工具 行业趋势 2026',
        '价格查询': 'RTX 5090 显卡 价格',
        '科普解释': '量子计算 原理 科普',
    };
    webSearchState.query = suggestions[tag] || webSearchState.query;
    renderWebSearchDetail();
};

function renderWebSearchResult() {
    if (webSearchState.loading) return '<div class="media-gen-tip">正在请求搜索服务，请保持此页面打开。</div>';
    if (webSearchState.error) return '<div class="media-gen-error">' + escapeHtml(webSearchState.error) + '</div>';
    if (!webSearchState.result) return '<div class="media-gen-tip">搜索完成后会显示结果摘要与链接列表。</div>';
    const r = webSearchState.result;
    const parts = [];
    if (r.answer) parts.push('<div class="media-gen-tip" style="margin:0 0 10px;"><strong>摘要：</strong>' + escapeHtml(r.answer) + '</div>');
    const results = Array.isArray(r.results) ? r.results : [];
    if (!results.length) { parts.push('<div class="media-gen-tip">未找到相关结果。</div>'); }
    else {
        parts.push('<div class="web-search-results">' + results.map((item, i) => {
            const title = item.title || '(无标题)';
            const url = item.url || '';
            const snippet = item.snippet || '';
            return '<div class="web-search-result-item">' +
                '<div class="web-search-result-title"><a href="' + escapeHtml(url) + '" target="_blank" rel="noopener noreferrer">' + (i+1) + '. ' + escapeHtml(title) + '</a></div>' +
                (url ? '<div class="web-search-result-url">' + escapeHtml(url) + '</div>' : '') +
                (snippet ? '<div class="web-search-result-snippet">' + escapeHtml(snippet) + '</div>' : '') +
                '</div>';
        }).join('') + '</div>');
    }
    const historyId = r.history_id || r.historyId || '';
    if (historyId) parts.push('<div class="media-gen-actions"><span class="media-gen-tip" style="margin:0;">历史 ID: ' + escapeHtml(historyId) + '</span></div>');
    return parts.join('');
}

window.runWebSearch = async function() {
    const queryEl = document.getElementById('web-search-query');
    const query = String(queryEl?.value || '').trim();
    webSearchState.query = query;
    if (!query) { webSearchState.error = '请输入查询词'; renderWebSearchDetail(); return; }
    if (!webSearchState.endpointId) { webSearchState.error = '请选择搜索节点'; renderWebSearchDetail(); return; }
    webSearchState.loading = true;
    webSearchState.error = '';
    webSearchState.result = null;
    renderWebSearchDetail();
    try {
        const res = await fetch('/v1/web-search', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Gateway-Client': webSearchState.client },
            body: JSON.stringify({ endpoint_id: webSearchState.endpointId, query, max_results: webSearchState.maxResults, time_range: webSearchState.timeRange || undefined })
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error?.message || '搜索失败 (' + res.status + ')');
        webSearchState.result = json;
        await loadMediaHistory('web_search');
    } catch (err) {
        webSearchState.error = err.message || String(err);
    } finally {
        webSearchState.loading = false;
        if (toolsView === 'web-search') renderWebSearchDetail();
    }
};


window.renderImageGenDetail = function() {
    const cards = document.getElementById('tools-cards');
    const detail = document.getElementById('tools-detail');
    if (!cards || !detail) return;
    cards.style.display = 'none';
    toolsView = 'image-gen';

    const endpoints = getMediaEndpoints(imageGenState.client, 'image_generation');
    const selectedEndpoint = endpoints.find(ep => ep.id === imageGenState.endpointId) || endpoints[0] || null;
    if (selectedEndpoint && imageGenState.endpointId !== selectedEndpoint.id) {
        imageGenState.endpointId = selectedEndpoint.id;
        imageGenState.model = selectedEndpoint.models?.[0] || '';
    }
    const models = selectedEndpoint?.models || [];
    if (models.length && !models.includes(imageGenState.model)) imageGenState.model = models[0];
    const clients = Object.keys(config.clients || {});
    const clientSelect = renderUiSelectHtml({
        id: 'image-gen-client',
        value: imageGenState.client,
        options: clients.map(client => ({ value: client, label: clientDisplayName(client) })),
        placeholder: '选择 Client',
        onChange: (value) => onImageGenClientChange(value),
    });
    const endpointSelect = renderUiSelectHtml({
        id: 'image-gen-endpoint',
        value: imageGenState.endpointId || '',
        options: endpoints.length
            ? endpoints.map(ep => ({ value: ep.id, label: ep.name || ep.id, description: ep.provider || '' }))
            : [{ value: '', label: '无可用节点' }],
        disabled: !endpoints.length,
        placeholder: '无可用节点',
        onChange: (value) => onImageGenEndpointChange(value),
    });
    const modelSelect = renderUiSelectHtml({
        id: 'image-gen-model',
        value: imageGenState.model || '',
        options: models.length
            ? models.map(model => ({ value: model, label: model }))
            : [{ value: '', label: '使用节点默认模型' }],
        disabled: !models.length,
        placeholder: '使用节点默认模型',
        onChange: (value) => { imageGenState.model = value; },
    });
    const aspectSelect = renderUiSelectHtml({
        id: 'image-gen-aspect',
        value: imageGenState.aspectRatio,
        options: ['1:1','16:9','9:16','3:2','2:3','auto'].map(ratio => ({ value: ratio, label: ratio })),
        onChange: (value) => { imageGenState.aspectRatio = value; },
    });
    const noNodeHint = endpoints.length === 0 ? '<div class="media-gen-error">该 client 没有已启用的图片生成节点。请到代理节点添加 purpose=image_generation 的节点。</div>' : '';
    const resultHtml = renderImageGenResult();
    const historyHtml = imageGenState.historyLoading ? '<div class="media-gen-tip">正在加载历史...</div>' : renderMediaHistoryHtml(imageGenState.history, 'image');

    detail.innerHTML = `
        <button class="tools-detail-back" onclick="backToToolsCards()">返回工具列表</button>
        <div class="media-gen-layout">
            <div class="media-gen-panel">
                <h3>图片生成</h3>
                ${noNodeHint}
                <div class="media-gen-form-group"><label>Client</label>
                    ${clientSelect}</div>
                <div class="media-gen-form-group"><label>图片生成节点</label>
                    ${endpointSelect}</div>
                <div class="media-gen-form-group"><label>模型</label>
                    ${modelSelect}</div>
                <div class="media-gen-form-group"><label>提示词</label>
                    <textarea id="image-gen-prompt" class="media-gen-form-control media-gen-textarea" placeholder="描述主体、风格、构图和你不希望出现的元素" oninput="imageGenState.prompt=this.value">${escapeHtml(imageGenState.prompt)}</textarea></div>
                <div class="media-gen-tags">
                    ${['产品海报','人物肖像','概念场景','品牌插画','图标贴纸','建筑空间','美食摄影','信息图'].map(tag => '<button type="button" class="media-gen-tag" onclick="applyImagePromptSuggestion(\'' + tag + '\')">' + tag + '</button>').join('')}
                </div>
                <div class="media-gen-tip"><strong>提示模板：</strong>主体/风格/构图/光影/约束。例：主体：玻璃杯中的柠檬气泡水；风格：高级商业摄影；构图：居中近景；光影：柔和侧逆光；约束：无文字、无水印。</div>
                <div class="media-gen-form-group"><label>画面比例</label>
                    ${aspectSelect}</div>
                <div class="media-gen-form-group"><label>参考图片路径（逗号或换行分隔）</label>
                    <textarea id="image-gen-paths" class="media-gen-form-control" rows="3" placeholder="C:\\images\\reference.png" oninput="imageGenState.imagePaths=this.value">${escapeHtml(imageGenState.imagePaths)}</textarea></div>
                <div class="media-gen-notice">参考图路径会按 <code>image_paths</code> 提交给本地网关读取。浏览器不会直接读取任意本地路径；请确认路径对运行网关的本机账户可访问。</div>
                ${imageGenState.referenceNotice ? '<div class="media-gen-notice">' + escapeHtml(imageGenState.referenceNotice) + '</div>' : ''}
                <button class="btn btn-primary" onclick="runImageGeneration()" ${imageGenState.loading || !endpoints.length ? 'disabled' : ''}>${imageGenState.loading ? '生成中...' : '生成图片'}</button>
            </div>
            <div class="media-gen-panel"><h3>结果</h3>${resultHtml}<h3 style="margin-top:18px;">本地历史</h3>${historyHtml}</div>
        </div>`;
    if (!imageGenState.historyLoading && !imageGenState.historyLoaded) loadMediaHistory('image');
};

window.onImageGenClientChange = function(client) {
    imageGenState.client = client;
    imageGenState.endpointId = '';
    imageGenState.model = '';
    imageGenState.result = null;
    imageGenState.error = '';
    imageGenState.history = [];
    imageGenState.historyLoaded = false;
    renderImageGenDetail();
};

window.onImageGenEndpointChange = function(endpointId) {
    imageGenState.endpointId = endpointId;
    const endpoint = getMediaEndpoints(imageGenState.client, 'image_generation').find(ep => ep.id === endpointId);
    imageGenState.model = endpoint?.models?.[0] || '';
    imageGenState.result = null;
    imageGenState.error = '';
    renderImageGenDetail();
};

window.applyImagePromptSuggestion = function(tag) {
    const suggestions = {
        '产品海报': '主体：一款极简科技产品；风格：高级广告海报；构图：留白充足的中心构图；光影：轮廓光；约束：无文字、无水印。',
        '人物肖像': '主体：自然神态的人物半身肖像；风格：编辑风时尚摄影；构图：眼平视角；光影：柔和窗光；约束：真实皮肤质感、无文字。',
        '概念场景': '主体：未来感概念场景；风格：电影级概念艺术；构图：广角远景；光影：戏剧化体积光；约束：画面叙事清晰。',
        '品牌插画': '主体：品牌故事中的核心角色；风格：统一扁平插画；构图：清晰视觉层级；光影：简洁色块；约束：预留文案空间、无文字。',
        '图标贴纸': '主体：可爱图标贴纸组；风格：干净矢量插画；构图：单个主体居中；光影：轻微投影；约束：白色背景、无文字。',
        '建筑空间': '主体：现代建筑室内空间；风格：建筑摄影；构图：对称广角；光影：清晨自然光；约束：材质真实、无人。',
        '美食摄影': '主体：精致餐盘与食物细节；风格：杂志美食摄影；构图：45 度近景；光影：温暖侧光；约束：无文字、食材新鲜。',
        '信息图': '主体：易懂的视觉化信息图；风格：现代编辑设计；构图：模块化网格；光影：平面色彩；约束：不生成可读文字，以图形符号表达。'
    };
    imageGenState.prompt = suggestions[tag] || imageGenState.prompt;
    renderImageGenDetail();
};

function renderImageGenResult() {
    if (imageGenState.loading) return '<div class="media-gen-tip">正在请求生成服务，请保持此页面打开。</div>';
    if (imageGenState.error) return '<div class="media-gen-error">' + escapeHtml(imageGenState.error) + '</div>';
    if (!imageGenState.result) return '<div class="media-gen-tip">生成完成后会显示本地文件预览和可复制路径。</div>';
    const path = imageGenState.result.file_path || imageGenState.result.filePath || '';
    const historyId = imageGenState.result.history_id || imageGenState.result.historyId || '';
    const url = mediaHistoryPreviewUrl(historyId);
    return (path ? '<img class="media-gen-preview" src="' + escapeHtml(url) + '" alt="生成的图片" onerror="this.insertAdjacentHTML(\'afterend\', \'<div class=&quot;media-gen-notice&quot;>本地文件无法由当前浏览器预览，但文件已保存，可复制路径后打开。</div>\')">' : '') +
        '<div class="media-gen-path">' + escapeHtml(path || '服务未返回 file_path') + '</div>' +
        '<div class="media-gen-actions">' + (path ? '<button class="btn" onclick="copyMediaPath(' + escapeHtml(JSON.stringify(path)) + ')">复制路径</button>' : '') +
        (historyId ? '<span class="media-gen-tip" style="margin:0;">历史 ID: ' + escapeHtml(historyId) + '</span>' : '') + '</div>';
}

window.runImageGeneration = async function() {
    const promptEl = document.getElementById('image-gen-prompt');
    imageGenState.prompt = String(promptEl?.value || '');
    const pathsEl = document.getElementById('image-gen-paths');
    imageGenState.imagePaths = String(pathsEl?.value || '');
    const prompt = imageGenState.prompt.trim();
    if (!prompt) { imageGenState.error = '请输入提示词'; renderImageGenDetail(); return; }
    if (!imageGenState.endpointId) { imageGenState.error = '请选择图片生成节点'; renderImageGenDetail(); return; }
    const imagePaths = parseImagePaths(imageGenState.imagePaths);
    imageGenState.loading = true;
    imageGenState.error = '';
    imageGenState.result = null;
    imageGenState.referenceNotice = imagePaths.length ? '已提交 ' + imagePaths.length + ' 个参考图路径给本地网关读取。' : '';
    renderImageGenDetail();
    try {
        const res = await fetch('/v1/media/image', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Gateway-Client': imageGenState.client },
            body: JSON.stringify({ endpoint_id: imageGenState.endpointId, model: imageGenState.model || undefined, prompt, aspectRatio: imageGenState.aspectRatio, image_paths: imagePaths })
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error?.message || '生成失败 (' + res.status + ')');
        if (!json.file_path && !json.filePath) throw new Error('服务返回成功但缺少 file_path');
        imageGenState.result = json;
        await loadMediaHistory('image');
    } catch (err) {
        imageGenState.error = err.message || String(err);
    } finally {
        imageGenState.loading = false;
        if (toolsView === 'image-gen') renderImageGenDetail();
    }
};

window.copyMediaPath = function(filePath) {
    navigator.clipboard.writeText(filePath).then(() => showToast('已复制文件路径', 'success'), () => showToast('复制失败', 'danger'));
};

window.deleteMediaHistoryEntry = async function(mediaType, historyId) {
    const registry = MEDIA_HISTORY_TOOL_REGISTRY.get(mediaType);
    if (!registry) return;
    try {
        const res = await fetch('/v1/media/history/' + encodeURIComponent(historyId), {
            method: 'DELETE', headers: { 'X-Gateway-Client': registry.state.client }
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error?.message || '删除失败 (' + res.status + ')');
        registry.state.history = registry.state.history.filter(entry => entry.id !== historyId);
        if (toolsView === registry.toolId) registry.render();
    } catch (err) { showToast('删除历史失败: ' + (err.message || err), 'danger'); }
};


window.renderVideoGenDetail = function() {
    const cards = document.getElementById('tools-cards');
    const detail = document.getElementById('tools-detail');
    if (!cards || !detail) return;
    cards.style.display = 'none';
    toolsView = 'video-gen';

    const endpoints = getMediaEndpoints(videoGenState.client, 'video_generation');
    const selectedEndpoint = endpoints.find(ep => ep.id === videoGenState.endpointId) || endpoints[0] || null;
    if (selectedEndpoint && videoGenState.endpointId !== selectedEndpoint.id) {
        videoGenState.endpointId = selectedEndpoint.id;
        videoGenState.model = selectedEndpoint.models?.[0] || '';
    }
    const models = selectedEndpoint?.models || [];
    if (models.length && !models.includes(videoGenState.model)) videoGenState.model = models[0];
    const clients = Object.keys(config.clients || {});
    const clientSelect = renderUiSelectHtml({
        id: 'video-gen-client',
        value: videoGenState.client,
        options: clients.map(client => ({ value: client, label: clientDisplayName(client) })),
        placeholder: '选择 Client',
        onChange: (value) => onVideoGenClientChange(value),
    });
    const endpointSelect = renderUiSelectHtml({
        id: 'video-gen-endpoint',
        value: videoGenState.endpointId || '',
        options: endpoints.length
            ? endpoints.map(ep => ({ value: ep.id, label: ep.name || ep.id, description: ep.provider || '' }))
            : [{ value: '', label: '无可用节点' }],
        disabled: !endpoints.length,
        placeholder: '无可用节点',
        onChange: (value) => onVideoGenEndpointChange(value),
    });
    const modelSelect = renderUiSelectHtml({
        id: 'video-gen-model',
        value: videoGenState.model || '',
        options: models.length
            ? models.map(model => ({ value: model, label: model }))
            : [{ value: '', label: '使用节点默认模型' }],
        disabled: !models.length,
        placeholder: '使用节点默认模型',
        onChange: (value) => { videoGenState.model = value; },
    });
    const aspectSelect = renderUiSelectHtml({
        id: 'video-gen-aspect',
        value: videoGenState.aspectRatio,
        options: ['16:9','9:16','1:1','4:3','3:4'].map(ratio => ({ value: ratio, label: ratio })),
        onChange: (value) => { videoGenState.aspectRatio = value; },
    });
    const noNodeHint = endpoints.length === 0 ? '<div class="media-gen-error">该 client 没有已启用的视频生成节点。请到代理节点添加 purpose=video_generation 的节点。</div>' : '';
    const resultHtml = renderVideoGenResult();
    const historyHtml = videoGenState.historyLoading ? '<div class="media-gen-tip">正在加载历史...</div>' : renderMediaHistoryHtml(videoGenState.history, 'video');

    detail.innerHTML = `
        <button class="tools-detail-back" onclick="backToToolsCards()">返回工具列表</button>
        <div class="media-gen-layout">
            <div class="media-gen-panel">
                <h3>视频生成</h3>
                ${noNodeHint}
                <div class="media-gen-form-group"><label>Client</label>
                    ${clientSelect}</div>
                <div class="media-gen-form-group"><label>视频生成节点</label>
                    ${endpointSelect}</div>
                <div class="media-gen-form-group"><label>模型</label>
                    ${modelSelect}</div>
                <div class="media-gen-form-group"><label>提示词</label>
                    <textarea id="video-gen-prompt" class="media-gen-form-control media-gen-textarea" placeholder="描述视频内容、镜头运动和风格" oninput="videoGenState.prompt=this.value">${escapeHtml(videoGenState.prompt)}</textarea></div>
                <div class="media-gen-tags">
                    ${['产品展示','自然风光','城市航拍','人物动态','抽象动画','故事片段'].map(tag => '<button type="button" class="media-gen-tag" onclick="applyVideoPromptSuggestion(\'' + tag + '\')">' + tag + '</button>').join('')}
                </div>
                <div class="media-gen-tip"><strong>分镜模板：</strong>镜头1/镜头2/镜头3，每个镜头含景别/动作/运镜，加上光影色调与画质约束。例：镜头1：近景，咖啡杯被端起，缓慢推近；镜头2：中景，窗边晨光，固定机位；镜头3：特写，蒸汽升起，微距。色调：温暖晨光。约束：无字幕、无水印。</div>
                <div class="media-gen-form-group"><label>画面比例</label>
                    ${aspectSelect}</div>
                <div class="media-gen-form-group"><label>时长（秒）</label>
                    <input type="number" id="video-gen-duration" class="media-gen-form-control" min="3" max="15" value="${videoGenState.duration}" onchange="videoGenState.duration=Number(this.value)"></div>
                <div class="media-gen-form-group"><label>参考图片路径（逗号或换行分隔，可选）</label>
                    <textarea id="video-gen-paths" class="media-gen-form-control" rows="3" placeholder="C:\\images\\first_frame.png" oninput="videoGenState.imagePaths=this.value">${escapeHtml(videoGenState.imagePaths)}</textarea></div>
                <div class="media-gen-notice">参考图路径会按 <code>image_paths</code> 提交给本地网关读取。浏览器不会直接读取任意本地路径；请确认路径对运行网关的本机账户可访问。</div>
                ${videoGenState.referenceNotice ? '<div class="media-gen-notice">' + escapeHtml(videoGenState.referenceNotice) + '</div>' : ''}
                <button class="btn btn-primary" onclick="runVideoGeneration()" ${videoGenState.loading || !endpoints.length ? 'disabled' : ''}>${videoGenState.loading ? '提交中...' : '生成视频'}</button>
            </div>
            <div class="media-gen-panel"><h3>结果</h3>${resultHtml}<h3 style="margin-top:18px;">本地历史</h3>${historyHtml}</div>
        </div>`;
    if (!videoGenState.historyLoading && !videoGenState.historyLoaded) loadMediaHistory('video');
};

window.onVideoGenClientChange = function(client) {
    videoGenState.client = client;
    videoGenState.endpointId = '';
    videoGenState.model = '';
    videoGenState.result = null;
    videoGenState.error = '';
    videoGenState.taskId = null;
    videoGenState.pollStatus = '';
    videoGenState.pollProgress = null;
    videoGenState.history = [];
    videoGenState.historyLoaded = false;
    renderVideoGenDetail();
};

window.onVideoGenEndpointChange = function(endpointId) {
    videoGenState.endpointId = endpointId;
    const endpoint = getMediaEndpoints(videoGenState.client, 'video_generation').find(ep => ep.id === endpointId);
    videoGenState.model = endpoint?.models?.[0] || '';
    videoGenState.result = null;
    videoGenState.error = '';
    renderVideoGenDetail();
};

window.applyVideoPromptSuggestion = function(tag) {
    const suggestions = {
        '产品展示': '镜头1：中景，产品放置于简洁台面，缓慢环绕运镜；镜头2：近景，材质与细节特写，推近；镜头3：全景，产品与场景关系，拉远。色调：明亮自然光。约束：无字幕、无水印。',
        '自然风光': '镜头1：广角，山峦全景，无人机前推；镜头2：中景，溪流特写，固定机位；镜头3：延时，云层流动，固定机位。色调：清晨冷色调转暖色。约束：无字幕、无水印。',
        '城市航拍': '镜头1：高空俯拍，城市夜景，无人机前推；镜头2：中低空，街道车流，侧向移动；镜头3：特写，霓虹灯牌，缓慢推近。色调：赛博朋克霓虹。约束：无字幕、无水印。',
        '人物动态': '镜头1：中景，人物行走，跟拍运镜；镜头2：近景，表情变化，固定机位；镜头3：全景，人物与环境互动，缓慢拉远。色调：电影感暖色调。约束：无字幕、无水印。',
        '抽象动画': '镜头1：粒子聚合，推近运镜；镜头2：色彩流动，固定机位；镜头3：几何变换，旋转运镜。色调：高饱和度。约束：无字幕、无水印。',
        '故事片段': '镜头1：近景，角色开门，推近；镜头2：中景，室内场景，固定机位；镜头3：特写，关键道具，微距。色调：悬疑低对比度。约束：无字幕、无水印。'
    };
    videoGenState.prompt = suggestions[tag] || videoGenState.prompt;
    renderVideoGenDetail();
};

function renderVideoGenResult() {
    if (videoGenState.loading) return '<div class="media-gen-tip">正在提交视频生成任务...</div>';
    if (videoGenState.error) return '<div class="media-gen-error">' + escapeHtml(videoGenState.error) + '</div>';
    if (videoGenState.taskId && videoGenState.pollStatus !== 'succeeded') {
        const progress = videoGenState.pollProgress != null ? videoGenState.pollProgress + '%' : '';
        const bar = videoGenState.pollProgress != null
            ? '<div class="media-gen-progress-bar"><div class="media-gen-progress-fill" style="width:' + videoGenState.pollProgress + '%"></div></div>'
            : '<div class="media-gen-tip">任务处理中...</div>';
        return '<div class="media-gen-tip">任务 ID: ' + escapeHtml(videoGenState.taskId) + (videoGenState.pollStatus ? ' · ' + escapeHtml(videoGenState.pollStatus) : '') + (progress ? ' · ' + progress : '') + '</div>' + bar;
    }
    if (!videoGenState.result) return '<div class="media-gen-tip">提交任务后，结果会在此显示视频播放器和可复制路径。</div>';
    const path = videoGenState.result.file_path || videoGenState.result.filePath || '';
    const historyId = videoGenState.result.history_id || videoGenState.result.historyId || '';
    const url = mediaHistoryPreviewUrl(historyId);
    return (path ? '<video class="media-gen-preview" controls src="' + escapeHtml(url) + '" onerror="this.insertAdjacentHTML(\'afterend\', \'<div class=&quot;media-gen-notice&quot;>本地文件无法由当前浏览器预览，但文件已保存，可复制路径后打开。</div>\')"></video>' : '') +
        '<div class="media-gen-path">' + escapeHtml(path || '服务未返回 file_path') + '</div>' +
        '<div class="media-gen-actions">' + (path ? '<button class="btn" onclick="copyMediaPath(' + escapeHtml(JSON.stringify(path)) + ')">复制路径</button>' : '') +
        (historyId ? '<span class="media-gen-tip" style="margin:0;">历史 ID: ' + escapeHtml(historyId) + '</span>' : '') + '</div>';
}

window.runVideoGeneration = async function() {
    const promptEl = document.getElementById('video-gen-prompt');
    videoGenState.prompt = String(promptEl?.value || '');
    const pathsEl = document.getElementById('video-gen-paths');
    videoGenState.imagePaths = String(pathsEl?.value || '');
    const durEl = document.getElementById('video-gen-duration');
    if (durEl) videoGenState.duration = Number(durEl.value) || videoGenState.duration;
    const prompt = videoGenState.prompt.trim();
    if (!prompt) { videoGenState.error = '请输入提示词'; renderVideoGenDetail(); return; }
    if (!videoGenState.endpointId) { videoGenState.error = '请选择视频生成节点'; renderVideoGenDetail(); return; }
    const imagePaths = parseImagePaths(videoGenState.imagePaths);
    videoGenState.loading = true;
    videoGenState.error = '';
    videoGenState.result = null;
    videoGenState.taskId = null;
    videoGenState.pollStatus = '';
    videoGenState.pollProgress = null;
    videoGenState.referenceNotice = imagePaths.length ? '已提交 ' + imagePaths.length + ' 个参考图路径给本地网关读取。' : '';
    renderVideoGenDetail();
    try {
        const res = await fetch('/v1/media/video', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Gateway-Client': videoGenState.client },
            body: JSON.stringify({ endpoint_id: videoGenState.endpointId, model: videoGenState.model || undefined, prompt, aspectRatio: videoGenState.aspectRatio, duration: videoGenState.duration, image_paths: imagePaths })
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error?.message || '提交失败 (' + res.status + ')');
        const taskId = json.task_id || json.taskId;
        if (!taskId) throw new Error('服务返回成功但缺少 task_id');
        videoGenState.taskId = taskId;
        videoGenState.pollStatus = json.status || 'processing';
        videoGenState.loading = false;
        renderVideoGenDetail();
        pollVideoTask(taskId);
    } catch (err) {
        videoGenState.error = err.message || String(err);
    } finally {
        videoGenState.loading = false;
        if (toolsView === 'video-gen') renderVideoGenDetail();
    }
};

async function pollVideoTask(taskId) {
    if (toolsView !== 'video-gen') return;
    if (videoGenState.taskId !== taskId) return;
    try {
        const res = await fetch('/v1/media/tasks/' + encodeURIComponent(taskId), {
            headers: { 'X-Gateway-Client': videoGenState.client }
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error?.message || '轮询失败 (' + res.status + ')');
        videoGenState.pollStatus = json.status || 'processing';
        videoGenState.pollProgress = json.progress ?? null;
        if (json.status === 'succeeded') {
            if (json.file_path || json.filePath) {
                videoGenState.result = json;
            }
            await loadMediaHistory('video');
            renderVideoGenDetail();
            return;
        }
        if (json.status === 'failed') {
            videoGenState.error = json.error || '视频生成失败';
            renderVideoGenDetail();
            return;
        }
        renderVideoGenDetail();
    } catch (err) {
        videoGenState.error = err.message || String(err);
        renderVideoGenDetail();
        return;
    }
    if (toolsView === 'video-gen' && videoGenState.taskId === taskId) {
        setTimeout(() => pollVideoTask(taskId), 4000);
    }
}

registerMediaHistoryTool('image', 'image-gen', imageGenState, () => renderImageGenDetail());

window.renderTtsGenDetail = function() {
    const cards = document.getElementById('tools-cards');
    const detail = document.getElementById('tools-detail');
    if (!cards || !detail) return;
    cards.style.display = 'none';
    toolsView = 'tts-gen';

    const endpoints = getMediaEndpoints(ttsGenState.client, 'audio_tts');
    const selectedEndpoint = endpoints.find(ep => ep.id === ttsGenState.endpointId) || endpoints[0] || null;
    if (selectedEndpoint && ttsGenState.endpointId !== selectedEndpoint.id) {
        ttsGenState.endpointId = selectedEndpoint.id;
        ttsGenState.model = selectedEndpoint.models?.[0] || '';
    }
    const models = selectedEndpoint?.models || [];
    if (models.length && !models.includes(ttsGenState.model)) ttsGenState.model = models[0];
    const clients = Object.keys(config.clients || {});
    const clientSelect = renderUiSelectHtml({
        id: 'tts-gen-client',
        value: ttsGenState.client,
        options: clients.map(client => ({ value: client, label: clientDisplayName(client) })),
        placeholder: '选择 Client',
        onChange: (value) => onTtsGenClientChange(value),
    });
    const endpointSelect = renderUiSelectHtml({
        id: 'tts-gen-endpoint',
        value: ttsGenState.endpointId || '',
        options: endpoints.length
            ? endpoints.map(ep => ({ value: ep.id, label: ep.name || ep.id, description: ep.provider || '' }))
            : [{ value: '', label: '无可用节点' }],
        disabled: !endpoints.length,
        placeholder: '无可用节点',
        onChange: (value) => onTtsGenEndpointChange(value),
    });
    const modelSelect = renderUiSelectHtml({
        id: 'tts-gen-model',
        value: ttsGenState.model || '',
        options: models.length
            ? models.map(model => ({ value: model, label: model }))
            : [{ value: '', label: '使用节点默认模型' }],
        disabled: !models.length,
        placeholder: '使用节点默认模型',
        onChange: (value) => { ttsGenState.model = value; },
    });
    const noNodeHint = endpoints.length === 0 ? '<div class="media-gen-error">该 client 没有已启用的 TTS 节点。请到代理节点添加 purpose=audio_tts 的节点。</div>' : '';
    const resultHtml = renderTtsGenResult();
    const historyHtml = ttsGenState.historyLoading ? '<div class="media-gen-tip">正在加载历史...</div>' : renderMediaHistoryHtml(ttsGenState.history, 'tts');

    const selectedTtsEndpoint = endpoints.find(ep => ep.id === ttsGenState.endpointId) || endpoints[0] || null;
    const ttsProvider = selectedTtsEndpoint?.provider || '';
    const voices = mediaPresetVoices(ttsProvider).map(v => ({ value: v.value, label: v.label }));
    if (voices.length && !voices.some(v => v.value === ttsGenState.voice)) ttsGenState.voice = voices[0].value;
    const voiceSelect = voices.length
        ? renderUiSelectHtml({
            id: 'tts-gen-voice',
            value: ttsGenState.voice,
            options: voices,
            onChange: (value) => { ttsGenState.voice = value; },
        })
        : '<input type="text" id="tts-gen-voice" class="media-gen-form-control" placeholder="输入音色 ID，如 zh_female_qingxin" value="' + escapeHtml(ttsGenState.voice) + '" oninput="ttsGenState.voice=this.value">';
    const encodings = ['mp3', 'wav', 'ogg_opus', 'pcm'];
    const encodingSelect = renderUiSelectHtml({
        id: 'tts-gen-encoding',
        value: ttsGenState.encoding,
        options: encodings.map(enc => ({ value: enc, label: enc })),
        onChange: (value) => { ttsGenState.encoding = value; },
    });

    detail.innerHTML = `
        <button class="tools-detail-back" onclick="backToToolsCards()">返回工具列表</button>
        <div class="media-gen-layout">
            <div class="media-gen-panel">
                <h3>TTS 语音合成</h3>
                ${noNodeHint}
                <div class="media-gen-form-group"><label>Client</label>
                    ${clientSelect}</div>
                <div class="media-gen-form-group"><label>TTS 节点</label>
                    ${endpointSelect}</div>
                <div class="media-gen-form-group"><label>模型</label>
                    ${modelSelect}</div>
                <div class="media-gen-form-group"><label>待合成文本</label>
                    <textarea id="tts-gen-text" class="media-gen-form-control media-gen-textarea" rows="5" placeholder="输入要转为语音的文本" oninput="ttsGenState.text=this.value">${escapeHtml(ttsGenState.text)}</textarea></div>
                <div class="media-gen-form-group"><label>音色</label>
                    ${voiceSelect}</div>
                <div class="media-gen-form-group"><label>音频格式</label>
                    ${encodingSelect}</div>
                <div class="media-gen-form-group"><label>语速倍率（0.5 - 2.0）</label>
                    <input type="range" class="media-gen-form-control" min="0.5" max="2.0" step="0.1" value="${ttsGenState.speedRatio}" onchange="ttsGenState.speedRatio=Number(this.value); document.getElementById('tts-speed-value').textContent=this.value+'x'" style="width:100%;">
                    <span class="media-gen-tip" id="tts-speed-value">${ttsGenState.speedRatio}x</span></div>
                <div class="media-gen-tip"><strong>音色说明：</strong>${voices.length ? '音色列表按当前节点提供商（' + escapeHtml(ttsProvider) + '）动态展示。' : '当前提供商（' + escapeHtml(ttsProvider || '未知') + '）未预设音色列表，请在上方输入音色 ID。'}</div>
                <button class="btn btn-primary" onclick="runTtsGeneration()" ${ttsGenState.loading || !endpoints.length ? 'disabled' : ''}>${ttsGenState.loading ? '合成中...' : '合成语音'}</button>
            </div>
            <div class="media-gen-panel"><h3>结果</h3>${resultHtml}<h3 style="margin-top:18px;">本地历史</h3>${historyHtml}</div>
        </div>`;
    if (!ttsGenState.historyLoading && !ttsGenState.historyLoaded) loadMediaHistory('tts');
};

window.onTtsGenClientChange = function(client) {
    ttsGenState.client = client;
    ttsGenState.endpointId = '';
    ttsGenState.model = '';
    ttsGenState.result = null;
    ttsGenState.error = '';
    ttsGenState.history = [];
    ttsGenState.historyLoaded = false;
    renderTtsGenDetail();
};

window.onTtsGenEndpointChange = function(endpointId) {
    ttsGenState.endpointId = endpointId;
    const endpoint = getMediaEndpoints(ttsGenState.client, 'audio_tts').find(ep => ep.id === endpointId);
    ttsGenState.model = endpoint?.models?.[0] || '';
    ttsGenState.result = null;
    ttsGenState.error = '';
    renderTtsGenDetail();
};

function renderTtsGenResult() {
    if (ttsGenState.loading) return '<div class="media-gen-tip">正在请求语音合成服务...</div>';
    if (ttsGenState.error) return '<div class="media-gen-error">' + escapeHtml(ttsGenState.error) + '</div>';
    if (!ttsGenState.result) return '<div class="media-gen-tip">合成完成后会显示音频播放器和可复制路径。</div>';
    const path = ttsGenState.result.file_path || ttsGenState.result.filePath || '';
    const historyId = ttsGenState.result.history_id || ttsGenState.result.historyId || '';
    const url = mediaHistoryPreviewUrl(historyId);
    return (path ? '<audio class="media-gen-preview" controls src="' + escapeHtml(url) + '"></audio>' : '') +
        '<div class="media-gen-path">' + escapeHtml(path || '服务未返回 file_path') + '</div>' +
        '<div class="media-gen-actions">' + (path ? '<button class="btn" onclick="copyMediaPath(' + escapeHtml(JSON.stringify(path)) + ')">复制路径</button>' : '') +
        (historyId ? '<span class="media-gen-tip" style="margin:0;">历史 ID: ' + escapeHtml(historyId) + '</span>' : '') + '</div>';
}

window.runTtsGeneration = async function() {
    const textEl = document.getElementById('tts-gen-text');
    ttsGenState.text = String(textEl?.value || '');
    const text = ttsGenState.text.trim();
    if (!text) { ttsGenState.error = '请输入待合成文本'; renderTtsGenDetail(); return; }
    if (!ttsGenState.endpointId) { ttsGenState.error = '请选择 TTS 节点'; renderTtsGenDetail(); return; }
    ttsGenState.loading = true;
    ttsGenState.error = '';
    ttsGenState.result = null;
    renderTtsGenDetail();
    try {
        const res = await fetch('/v1/media/tts', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Gateway-Client': ttsGenState.client },
            body: JSON.stringify({ endpoint_id: ttsGenState.endpointId, model: ttsGenState.model || undefined, text, voice: ttsGenState.voice, encoding: ttsGenState.encoding, speedRatio: ttsGenState.speedRatio })
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json?.error?.message || '合成失败 (' + res.status + ')');
        if (!json.file_path && !json.filePath) throw new Error('服务返回成功但缺少 file_path');
        ttsGenState.result = json;
        await loadMediaHistory('tts');
    } catch (err) {
        ttsGenState.error = err.message || String(err);
    } finally {
        ttsGenState.loading = false;
        if (toolsView === 'tts-gen') renderTtsGenDetail();
    }
};

registerMediaHistoryTool('video', 'video-gen', videoGenState, () => renderVideoGenDetail());
registerMediaHistoryTool('tts', 'tts-gen', ttsGenState, () => renderTtsGenDetail());
registerMediaHistoryTool('web_search', 'web-search', webSearchState, () => renderWebSearchDetail());

window.renderToolsDetail = function() {
    if (toolsView === 'classification-metrics') {
        renderClassificationMetricsDetail();
        return;
    }
    if (toolsView === 'antigravity-subscribe') {
        renderAntigravitySubscribeDetail();
        return;
    if (toolsView === 'codex-subscribe') {
        renderCodexSubscribeDetail();
        return;
    }
    }
    const cards = document.getElementById('tools-cards');
    const detail = document.getElementById('tools-detail');
    if (!cards || !detail) return;
    cards.style.display = 'none';

    const eps = getEmbeddingEndpoints(embedState.client);
    const nodeOptions = eps.map(ep => {
        const dim = ep.dimensions != null ? ep.dimensions + '维' : '默认';
        const model = ep.embedding_model || (ep.models[0] || '未设置');
        const sel = ep.id === embedState.endpointId ? 'selected' : '';
        return '<option value="' + escapeHtml(ep.id) + '" ' + sel + '>' + escapeHtml(ep.name) + ' · ' + escapeHtml(model) + ' · ' + dim + '</option>';
    }).join('');

    const selectedNode = eps.find(ep => ep.id === embedState.endpointId) || eps[0] || null;
    if (selectedNode && !embedState.endpointId) embedState.endpointId = selectedNode.id;
    const models = selectedNode?.models || [];
    const modelOptions = models.map(m => '<option value="' + escapeHtml(m) + '" ' + (m === embedState.model ? 'selected' : '') + '>' + escapeHtml(m) + '</option>').join('');
    const nodeDims = selectedNode?.dimensions != null ? String(selectedNode.dimensions) : '默认';

    const noNodeHint = eps.length === 0
        ? '<div class="embed-error" style="margin-bottom:12px;">该 client 未配置向量节点,请到代理节点 tab 添加 purpose=embedding 的节点。</div>'
        : '';

    detail.innerHTML = `
        <button class="tools-detail-back" onclick="backToToolsCards()">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"></polyline></svg>
            返回工具列表
        </button>
        <div class="embed-layout">
            <div class="embed-panel">
                <h3>输入</h3>
                ${noNodeHint}
                <div class="embed-form-group">
                    <label>Client</label>
                    <select id="embed-client-select" class="embed-form-select" onchange="onEmbedClientChange(this.value)">
                        <option value="codex" ${embedState.client==='codex'?'selected':''}>codex</option>
                        <option value="code" ${embedState.client==='code'?'selected':''}>code</option>
                        <option value="desktop" ${embedState.client==='desktop'?'selected':''}>desktop</option>
                    </select>
                </div>
                <div class="embed-form-group">
                    <label>向量节点</label>
                    <select id="embed-node-select" class="embed-form-select" onchange="onEmbedNodeChange(this.value)" ${eps.length===0?'disabled':''}>
                        ${nodeOptions || '<option value="">无可用节点</option>'}
                    </select>
                </div>
                <div class="embed-form-group">
                    <label>模型</label>
                    <select id="embed-model-select" class="embed-form-select" onchange="embedState.model=this.value; renderToolsDetail();" ${models.length===0?'disabled':''}>
                        ${modelOptions || '<option value="' + escapeHtml(selectedNode?.embedding_model||'') + '">' + escapeHtml(selectedNode?.embedding_model||'无') + '</option>'}
                    </select>
                </div>
                <div class="embed-form-group">
                    <label>维度</label>
                    <div class="embed-dims-row">
                        <span>节点维度: <strong class="embed-dims-value">${escapeHtml(nodeDims)}</strong></span>
                        <button type="button" class="embed-dims-pill ${embedState.customDims?'active':''}" onclick="onEmbedCustomDimsToggle(!embedState.customDims)" title="覆盖节点默认维度">自定义</button>
                        ${embedState.customDims ? '<input type="number" class="embed-dims-input" id="embed-dims-input" min="1" placeholder="如 1024" value="' + escapeHtml(String(embedState.dimensions)) + '" onchange="embedState.dimensions=this.value; renderToolsDetail();" />' : ''}
                    </div>
                </div>
                <div class="embed-mode-switch">
                    <button class="embed-mode-btn ${embedState.mode==='single'?'active':''}" id="embed-mode-single" onclick="setEmbedMode('single')">单段文本</button>
                    <button class="embed-mode-btn ${embedState.mode==='similarity'?'active':''}" id="embed-mode-similarity" onclick="setEmbedMode('similarity')">两段文本(相似度)</button>
                </div>
                <div class="embed-form-group">
                    <label>文本 A</label>
                    <textarea id="embed-text-a" class="embed-textarea" placeholder="输入要向量化的文本" oninput="embedState.textA=this.value">${escapeHtml(embedState.textA)}</textarea>
                </div>
                ${embedState.mode === 'similarity' ? `
                <div class="embed-form-group">
                    <label>文本 B</label>
                    <textarea id="embed-text-b" class="embed-textarea" placeholder="输入第二段文本" oninput="embedState.textB=this.value">${escapeHtml(embedState.textB)}</textarea>
                </div>` : ''}
                <button class="btn btn-primary" id="embed-run-btn" onclick="runEmbedding()" ${embedState.loading?'disabled':''}>
                    ${embedState.loading ? '计算中...' : '向量化'}
                </button>
            </div>
            <div class="embed-panel" id="embed-result-panel">
                ${renderEmbedResult()}
            </div>
        </div>
    `;
};

window.onEmbedClientChange = function(client) {
    embedState.client = client;
    embedState.endpointId = '';
    embedState.model = '';
    embedState.result = null;
    embedState.error = '';
    renderToolsDetail();
};

window.onEmbedNodeChange = function(endpointId) {
    embedState.endpointId = endpointId;
    const ep = getEmbeddingEndpoints(embedState.client).find(e => e.id === endpointId);
    embedState.model = ep?.models?.[0] || ep?.embedding_model || '';
    embedState.result = null;
    embedState.error = '';
    renderToolsDetail();
};

window.onEmbedCustomDimsToggle = function(checked) {
    embedState.customDims = checked;
    if (!checked) embedState.dimensions = '';
    embedState.result = null;
    renderToolsDetail();
};

window.setEmbedMode = function(mode) {
    embedState.mode = mode;
    embedState.result = null;
    embedState.error = '';
    renderToolsDetail();
};

function cosineSimilarity(a, b) {
    let dot = 0, normA = 0, normB = 0;
    for (let i = 0; i < a.length; i++) {
        dot += a[i] * b[i];
        normA += a[i] * a[i];
        normB += b[i] * b[i];
    }
    const denom = Math.sqrt(normA) * Math.sqrt(normB);
    if (denom === 0) return null; // 零向量无法计算
    return dot / denom;
}

async function callEmbedding(text) {
    const params = new URLSearchParams();
    if (embedState.endpointId) params.set('endpoint_id', embedState.endpointId);
    const body = { input: text };
    if (embedState.model) body.model = embedState.model;
    if (embedState.customDims && embedState.dimensions) {
        body.dimensions = Number(embedState.dimensions);
    }
    const res = await fetch('/v1/embeddings?' + params.toString(), {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'X-Gateway-Client': embedState.client,
        },
        body: JSON.stringify(body),
    });
    const json = await res.json();
    if (!res.ok) {
        throw new Error(json?.error?.message || '请求失败 (' + res.status + ')');
    }
    const vec = json?.data?.[0]?.embedding;
    if (!Array.isArray(vec)) throw new Error('返回数据格式异常,未找到向量');
    return {
        vector: vec,
        model: json.model || embedState.model,
        dimensions: vec.length,
        tokens: json?.usage?.prompt_tokens ?? null,
    };
}

window.runEmbedding = async function() {
    const ta = document.getElementById('embed-text-a'); if (!(embedState.textA || (ta ? ta.value : '')).trim()) {
        embedState.error = '请输入文本 A';
        renderToolsDetail();
        return;
    }
    if (embedState.mode === 'similarity' && !(embedState.textB || (() => { const tb = document.getElementById('embed-text-b'); return tb ? tb.value : ''; })()).trim()) {
        embedState.error = '请输入文本 B';
        renderToolsDetail();
        return;
    }
    embedState.loading = true;
    embedState.error = '';
    embedState.result = null;
    renderToolsDetail();
    try {
        const t0 = performance.now();
    const ta2 = document.getElementById('embed-text-a'); const textA = embedState.textA || (ta2 ? ta2.value : '');
    const a = await callEmbedding(textA);
        const t1 = performance.now();
        if (embedState.mode === 'single') {
            embedState.result = { mode: 'single', a, elapsedMs: t1 - t0 };
        } else {
        const tb2 = document.getElementById('embed-text-b'); const textB = embedState.textB || (tb2 ? tb2.value : '');
        const b = await callEmbedding(textB);
            const t2 = performance.now();
            const sim = cosineSimilarity(a.vector, b.vector);
            embedState.result = { mode: 'similarity', a, b, similarity: sim, elapsedMsA: t1 - t0, elapsedMsB: t2 - t1 };
        }
    } catch (err) {
        embedState.error = err.message || String(err);
    } finally {
        embedState.loading = false;
        renderToolsDetail();
    }
};

function renderEmbedResult() {
    if (embedState.loading) return '<div class="embed-result-empty">计算中...</div>';
    if (embedState.error) return '<div class="embed-error">' + escapeHtml(embedState.error) + '</div>';
    if (!embedState.result) return '<div class="embed-result-empty">输入文本后点击「向量化」查看结果。</div>';

    const r = embedState.result;
    const vectorHtml = (label, info) => {
        const fullVec = '[' + info.vector.map(v => v.toFixed(6)).join(', ') + ']';
        const elapsed = r.mode === 'single' ? r.elapsedMs : (label === 'A' ? r.elapsedMsA : r.elapsedMsB);
        return `
            <div style="margin-top:8px;">
                <div class="embed-vector-head">
                    <span class="embed-vector-label">${label} 向量 (${info.dimensions} 维)</span>
                    <div class="embed-vector-actions">
                        <button class="embed-vector-btn" onclick="toggleEmbedVector('${label}')">收起</button>
                        <button class="embed-vector-btn" onclick="copyEmbedVector('${label}')">
                            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>
                            复制
                        </button>
                    </div>
                </div>
                <div class="embed-vector" id="embed-vec-${label}">${escapeHtml(fullVec)}</div>
                <div class="embed-meta" style="margin-top:4px;">
                    <span>模型: ${escapeHtml(info.model)}</span>
                    <span>维度: ${info.dimensions}</span>
                    ${info.tokens != null ? '<span>tokens: ' + info.tokens + '</span>' : ''}
                    <span>耗时: ${elapsed.toFixed(0)}ms</span>
                </div>
            </div>`;
    };

    if (r.mode === 'single') {
        return `
            <h3>结果</h3>
            ${vectorHtml('A', r.a)}
        `;
    }
    const score = r.similarity === null ? '无法计算(向量模长为 0)' : r.similarity.toFixed(4);
    return `
        <h3>相似度</h3>
        <div class="embed-similarity-score">${escapeHtml(String(score))}</div>
        <div class="embed-formula">余弦相似度 = (A·B) / (‖A‖ × ‖B‖)</div>
        <div class="embed-formula-note">对两段文本分别向量化后计算两个向量的余弦值,范围 -1 到 1,越接近 1 越相似。</div>
        ${vectorHtml('A', r.a)}
        ${vectorHtml('B', r.b)}
    `;
}

window.toggleEmbedVector = function(label) {
    const el = document.getElementById('embed-vec-' + label);
    if (!el) return;
    const hidden = el.style.display === 'none';
    el.style.display = hidden ? 'block' : 'none';
    const btn = el.previousElementSibling?.querySelector('button');
    if (btn) btn.textContent = hidden ? '收起' : '展开';
};

window.copyEmbedVector = function(label) {
    const el = document.getElementById('embed-vec-' + label);
    if (!el) return;
    const text = el.textContent;
    navigator.clipboard.writeText(text).then(
        () => showToast('已复制 ' + label + ' 向量(' + text.length + ' 字符)', 'success'),
        () => showToast('复制失败', 'danger')
    );
};

window.addEventListener('load', () => {
    const hash = window.location.hash.replace('#', '');
    const parts = hash.split('/');
    const tabId = parts[0];
    const knownTabs = ['code','desktop','codex','deeptutor','analytics','proxy','sync','skills','install-history','tools','extensions','cli','cli-install-history','cli-sources','dream-skin','nat-traversal','remote-session','im-session-delivery','command-apps','session-kanban','mcp-management','trend-intel','knowledge-base','scheduler'];
    if (knownTabs.includes(tabId) || isCustomClient(tabId)) {
        switchTab(tabId);
        // Restore sub-view for tools/extensions
        if (parts.length >= 2) {
            if (tabId === 'tools') {
                setTimeout(() => window.openTool(parts[1]), 100);
            } else if (tabId === 'extensions') {
                setTimeout(() => window.openExtension(parts[1]), 100);
            } else if (tabId === 'command-apps') {
                setTimeout(() => (window as any).__commandAppsOpenSubView?.(parts[1]), 100);
            }
        }
    }
});

window.addEndpoint = function(client) {
    config.clients[client].endpoints = config.clients[client].endpoints || [];
    const protocol = config.clients[client]?.protocol;
    const type = client === 'codex' ? 'openai-responses' : (protocol === 'openai' ? 'openai-chat' : 'anthropic');
    config.clients[client].endpoints.unshift({
        id: `ep_${crypto.randomUUID()}`,
        name: "新服务商",
        type,
        base_url: "",
        auth: 'bearer',
        api_key: "",
        models: [],
        model_mapping: {}
    });
    selectedEndpoint = { client, index: 0 };
    render();
    setTimeout(() => {
        const nameInput = document.getElementById(`input-name-${client}-0`);
        if (nameInput) {
            nameInput.focus();
            nameInput.select();
        }
    }, 0);
}

window.addVisionFallbackEndpoint = function(client) {
    config.clients[client].endpoints = config.clients[client].endpoints || [];
    const existingIndex = config.clients[client].endpoints.findIndex(
        endpoint => endpoint.purpose === 'vision_fallback'
    );
    if (existingIndex >= 0) {
        selectedEndpoint = { client, index: existingIndex };
        render();
        return;
    }
    const type = client === 'codex' ? 'openai-responses' : 'anthropic';
    config.clients[client].endpoints.unshift({
        id: `ep_${crypto.randomUUID()}`,
        name: "视觉兜底节点",
        purpose: 'vision_fallback',
        vision_fallback_enabled: true,
        vision_model: "",
        type,
        base_url: "",
        auth: 'bearer',
        api_key: "",
        models: [],
        model_mapping: {}
    });
    selectedEndpoint = { client, index: 0 };
    render();
}

window.addNodeByPurpose = function(client, purpose) {
    if (!purpose) return;
    closeAddNodeMenus();
    if (purpose === 'vision_fallback') {
        addVisionFallbackEndpoint(client);
    } else if (purpose === 'web_search') {
        addWebSearchEndpoint(client);
    } else if (purpose === 'embedding') {
        addEmbeddingEndpoint(client);
    } else if (mediaPurposeDefinition(purpose)) {
        addMediaEndpoint(client, purpose);
    } else {
        addEndpoint(client);
    }
}

window.closeAddNodeMenus = function(exceptClient = '') {
    document.querySelectorAll('.add-node-dropdown').forEach(dropdown => {
        if (exceptClient && dropdown.id === `add-node-dropdown-${exceptClient}`) return;
        dropdown.classList.remove('is-open');
        dropdown.querySelector('.add-node-trigger')?.setAttribute('aria-expanded', 'false');
    });
}

window.toggleAddNodeMenu = function(client, event) {
    event?.stopPropagation();
    const dropdown = document.getElementById(`add-node-dropdown-${client}`);
    if (!dropdown) return;
    const shouldOpen = !dropdown.classList.contains('is-open');
    closeAddNodeMenus(client);
    closeUiSelects();
    dropdown.classList.toggle('is-open', shouldOpen);
    dropdown.querySelector('.add-node-trigger')
        ?.setAttribute('aria-expanded', shouldOpen ? 'true' : 'false');
    if (shouldOpen) {
        dropdown.querySelector('.add-node-option')?.focus();
    }
}

window.addEmbeddingEndpoint = function(client) {
    config.clients[client].endpoints = config.clients[client].endpoints || [];
    const hasDefaultEmbedding = config.clients[client].endpoints.some(
        endpoint => endpoint.purpose === 'embedding' && endpoint.is_default === true
    );
    config.clients[client].endpoints.unshift({
        id: `ep_${crypto.randomUUID()}`,
        name: "向量模型节点",
        purpose: 'embedding',
        type: 'openai-chat',
        base_url: "",
        api_key: "",
        enabled: true,
        is_default: !hasDefaultEmbedding,
        models: [],
        model_mapping: {},
        embedding_model: ""
    });
    selectedEndpoint = { client, index: 0 };
    render();
}

window.addMediaEndpoint = function(client, purpose) {
    const mediaPurpose = mediaPurposeDefinition(purpose);
    if (!mediaPurpose) return;
    const defaultProvider = 'grok-subscription';
    config.clients[client].endpoints = config.clients[client].endpoints || [];
    config.clients[client].endpoints.unshift({
        id: `ep_${crypto.randomUUID()}`,
        name: mediaPurpose.title,
        purpose,
        provider: defaultProvider,
        base_url: mediaProviderDefinition(defaultProvider).baseUrl,
        api_key: '',
        enabled: true,
        is_default: false,
        models: mediaPresetModels(defaultProvider, purpose),
        model_mapping: {}
    });
    selectedEndpoint = { client, index: 0 };
    render();
}

window.updateMediaProvider = function(client, index, provider) {
    const endpoint = config.clients[client]?.endpoints?.[index];
    const nextProvider = mediaProviderDefinition(provider);
    if (!endpoint || !isMediaEndpoint(endpoint)) return;
    endpoint.provider = nextProvider.value;
    endpoint.base_url = nextProvider.baseUrl;
    endpoint.models = mediaPresetModels(nextProvider.value, endpoint.purpose);
    render();
}

window.updateMediaModels = function(client, index, text) {
    const endpoint = config.clients[client]?.endpoints?.[index];
    if (!endpoint) return;
    endpoint.models = text.split('\n').map(function(s) { return s.trim(); }).filter(Boolean);
};

window.setMediaModel = function(client, index, newModel) {
    const endpoint = config.clients[client]?.endpoints?.[index];
    if (!endpoint) return;
    if (!endpoint.models) endpoint.models = [];
    if (!endpoint.models.includes(newModel)) endpoint.models.push(newModel);
    render();
};

window.setAsDefaultEmbedding = async function(client, index) {
    const endpoint = config.clients[client].endpoints[index];
    if (endpoint?.purpose !== 'embedding') return;
    const previous = config.clients[client].endpoints.map(ep => ({
        purpose: ep.purpose,
        is_default: ep.is_default === true,
    }));
    config.clients[client].endpoints.forEach((ep, i) => {
        if (ep.purpose === 'embedding') ep.is_default = (i === index);
    });
    render();
    if (persistedEndpointIndex(client, endpoint.id) < 0) return;
    const saved = await saveConfig({ client, scope: 'default-embedding' });
    if (!saved) {
        config.clients[client].endpoints.forEach((ep, i) => {
            if (previous[i]?.purpose === 'embedding') ep.is_default = previous[i].is_default;
        });
        render();
    }
}

window.addWebSearchEndpoint = function(client) {
    config.clients[client].endpoints = config.clients[client].endpoints || [];
    const hasDefaultSearch = config.clients[client].endpoints.some(
        endpoint => endpoint.purpose === 'web_search' && endpoint.is_default === true
    );
    config.clients[client].endpoints.unshift({
        id: `ep_${crypto.randomUUID()}`,
        name: "联网搜索节点",
        purpose: 'web_search',
        provider: 'tavily',
        enabled: true,
        is_default: !hasDefaultSearch,
        auth: 'bearer',
        api_key: "",
        options: {
            search_depth: 'basic',
            max_results: 5,
            topic: 'general',
            include_answer: false,
            include_raw_content: false,
            country: 'china'
        },
        models: [],
        model_mapping: {}
    });
    selectedEndpoint = { client, index: 0 };
    render();
}

window.updateWebSearchOption = function(client, index, key, value) {
    const endpoint = config.clients[client].endpoints[index];
    endpoint.options = endpoint.options && typeof endpoint.options === 'object'
        ? endpoint.options
        : {};
    if (value === '' || value == null) delete endpoint.options[key];
    else endpoint.options[key] = value;
}

window.setAsDefaultWebSearch = async function(client, index) {
    const endpoint = config.clients[client].endpoints[index];
    if (endpoint?.purpose !== 'web_search') return;
    const previous = config.clients[client].endpoints.map(ep => ({
        purpose: ep.purpose,
        is_default: ep.is_default === true,
    }));
    config.clients[client].endpoints.forEach((ep, i) => {
        if (ep.purpose === 'web_search') ep.is_default = (i === index);
    });
    render();
    if (persistedEndpointIndex(client, endpoint.id) < 0) return;
    const saved = await saveConfig({ client, scope: 'default-web-search' });
    if (!saved) {
        config.clients[client].endpoints.forEach((ep, i) => {
            if (previous[i]?.purpose === 'web_search') ep.is_default = previous[i].is_default;
        });
        render();
    }
}

window.removeEndpoint = async function(client, index) {
    if (!confirm('确定删除这个节点吗？')) return;
    const [removedEndpoint] = config.clients[client].endpoints.splice(index, 1);
    const previousSelection = selectedEndpoint;
    if (selectedEndpoint && selectedEndpoint.client === client) {
        selectedEndpoint = null;
    }
    render();
    if (!removedEndpoint || !persistedConfig.clients?.[client]?.endpoints?.some(
        endpoint => endpoint.id === removedEndpoint.id
    )) {
        showToast('未保存节点已删除', 'success');
        return;
    }
    const saved = await saveConfig({
        client,
        scope: 'delete',
        deletedEndpointId: removedEndpoint.id || '',
        deletedEndpointIndex: index,
    });
    if (!saved) {
        config.clients[client].endpoints.splice(index, 0, removedEndpoint);
        selectedEndpoint = previousSelection;
        render();
    }
}

window.setAsDefault = async function(client, index) {
    const endpoint = config.clients[client].endpoints[index];
    const purpose = endpoint?.purpose;
    if (['vision_fallback', 'web_search', 'embedding'].includes(purpose)) return;
    const previousDefaults = config.clients[client].endpoints.map(ep => ep.is_default === true);
    const previousSlots = client === 'code'
        ? structuredClone(config.clients.code.model_slots || {})
        : null;
    config.clients[client].endpoints.forEach((ep, i) => {
        ep.is_default = (i === index);
    });
    if (client === 'code') pruneClaudeCodeModelSlots();
    render();
    if (persistedEndpointIndex(client, endpoint?.id) < 0) return;
    const saved = await saveConfig({ client, scope: 'default' });
    if (!saved) {
        config.clients[client].endpoints.forEach((ep, i) => {
            ep.is_default = previousDefaults[i];
        });
        if (client === 'code') config.clients.code.model_slots = previousSlots;
        render();
    }
}

window.updateEndpoint = function(client, index, field, value) {
    const endpoint = config.clients[client].endpoints[index];
    endpoint[field] = value;
    if (field === 'type') {
        if (value === 'workbuddy') {
            if (!endpoint.base_url || endpoint.base_url.includes('api.openai.com')) {
                endpoint.base_url = 'http://127.0.0.1:7863/v1';
            }
            endpoint.auth = 'none';
            if (!endpoint.name) {
                endpoint.name = 'WorkBuddy 代理';
            }
            endpoint.capabilities = {
                ...(endpoint.capabilities || {}),
                reasoning: true,
                tools: true
            };
        } else if (value === 'ofm') {
            if (!endpoint.base_url || endpoint.base_url.includes('api.openai.com')) {
                endpoint.base_url = 'http://127.0.0.1:18900';
            }
            endpoint.auth = 'bearer';
            if (!endpoint.name) {
                endpoint.name = 'OFM 免费模型池';
            }
            endpoint.capabilities = {
                ...(endpoint.capabilities || {}),
                reasoning: true,
                tools: true
            };
        } else if (value === 'quick') {
            if (!endpoint.base_url || endpoint.base_url.includes('api.openai.com')) {
                endpoint.base_url = 'http://127.0.0.1:8377/v1';
            }
            endpoint.auth = 'none';
            if (!endpoint.name) {
                endpoint.name = 'AWS Quick 代理';
            }
            endpoint.capabilities = {
                ...(endpoint.capabilities || {}),
                reasoning: true,
                tools: true
            };
        }
        render();
        return;
    }
    if (field === 'name' && selectedEndpoint && selectedEndpoint.client === client && selectedEndpoint.index === index) {
        const title = document.querySelector('.detail-title');
        if (title) title.textContent = value || `节点 ${index + 1}`;
    }
    if (field === 'api_key_label') {
        if (value) endpoint.api_key_label = value;
        else delete endpoint.api_key_label;
        const row = document.querySelector(`#ep-${client}-${index} .single-key-row`) || document.querySelector('.single-key-row');
        const preview = row?.querySelector('.single-key-preview');
        if (preview) {
            preview.setAttribute('title', String(value || endpoint.id || ''));
        }
        updateSelectedDraftIndicators();
        return;
    }
    if (field === 'api_key') {
        const row = document.querySelector(`#ep-${client}-${index} .single-key-row`) || document.querySelector('.single-key-row');
        const preview = row?.querySelector('.single-key-preview');
        const statusSpan = document.querySelector(`#ep-${client}-${index} .key-status`) || document.querySelector('.key-status');
        const hasVal = Boolean(String(value || '').trim());
        const isConfigured = hasVal || Boolean(endpoint.has_api_key);
        if (preview) {
            preview.textContent = hasVal ? '待保存' : (endpoint.has_api_key ? '已配置' : '****');
            preview.classList.toggle('is-configured', isConfigured);
        }
        if (statusSpan) {
            statusSpan.textContent = isConfigured ? '已配置' : '未配置';
            statusSpan.className = `key-status ${isConfigured ? 'key-status-set' : 'key-status-unset'}`;
        }
    }
    updateSelectedDraftIndicators();
}

window.pollWorkbuddyStatus = async function(client: string, index: number) {
    const ep = config.clients?.[client]?.endpoints?.[index];
    if (!ep || ep.type !== 'workbuddy') return;

    const sysInfoEl = document.getElementById(`wb-sys-info-${client}-${index}`);
    const serviceStatusEl = document.getElementById(`wb-service-status-${client}-${index}`);
    const driverPathEl = document.getElementById(`wb-driver-path-${client}-${index}`);
    const btnServiceEl = document.getElementById(`wb-btn-service-${client}-${index}`);
    const legacyUvBannerEl = document.getElementById(`wb-legacy-uv-banner-${client}-${index}`);
    const statSummaryEl = document.getElementById(`wb-stat-summary-${client}-${index}`);
    const accountListEl = document.getElementById(`wb-account-list-${client}-${index}`);
    const promptModeEl = document.getElementById(`wb-cfg-prompt-mode-${client}-${index}`) as HTMLSelectElement | null;
    const checkinEl = document.getElementById(`wb-cfg-checkin-${client}-${index}`) as HTMLInputElement | null;
    const keepaliveEl = document.getElementById(`wb-cfg-keepalive-${client}-${index}`) as HTMLInputElement | null;

    try {
        const res = await fetch('/v1/workbuddy/status?port=7863');
        const data = await res.json();
        if (!res.ok || !data.success) {
            if (serviceStatusEl) {
                serviceStatusEl.className = 'badge badge-danger';
                serviceStatusEl.textContent = '异常: ' + (data?.error || '无法连接');
            }
            return;
        }

        // 1. System & Binary Info
        if (sysInfoEl) {
            const osName = data.platform === 'win32' ? 'Windows' : data.platform === 'darwin' ? 'macOS' : (data.platform || '系统');
            const archName = data.arch === 'arm64' ? 'Apple Silicon / ARM64' : (data.arch || 'x64');
            sysInfoEl.textContent = `${osName} (${archName})`;
        }

        if (driverPathEl) {
            const binSourceLabel = data.binSource === 'bundled' ? '网关内置独立单文件' : data.binSource === 'user' ? '用户级目录' : (data.binSource || '系统');
            driverPathEl.textContent = `核心驱动: ${data.binPath || '未检测到'} · ${binSourceLabel}`;
        }

        // 2. Legacy UV detection banner
        if (legacyUvBannerEl) {
            renderWorkbuddyLegacyBanner(legacyUvBannerEl, client, index, data, false);
        }

        // 3. Service Status & Control Button
        if (serviceStatusEl) {
            if (!data.installed) {
                serviceStatusEl.className = 'badge badge-warning';
                serviceStatusEl.textContent = '未安装驱动';
                if (btnServiceEl) btnServiceEl.textContent = '安装驱动';
            } else if (!data.running) {
                serviceStatusEl.className = 'badge';
                serviceStatusEl.style.background = 'var(--bg-tertiary)';
                serviceStatusEl.style.color = 'var(--text-muted)';
                serviceStatusEl.textContent = '未运行（请求时自启）';
                if (btnServiceEl) btnServiceEl.textContent = '启动服务';
            } else {
                serviceStatusEl.className = 'badge badge-success';
                serviceStatusEl.textContent = `运行中 (PID: ${data.pid || '就绪'})`;
                if (btnServiceEl) btnServiceEl.textContent = '重启服务';
            }
        }

        // 4. Config sync
        if (data.config) {
            if (promptModeEl && !promptModeEl.matches(':focus')) {
                promptModeEl.value = data.config.prompt?.mode || 'passthrough';
            }
            if (checkinEl && !checkinEl.matches(':focus')) {
                checkinEl.checked = data.config.schedule?.checkin_enabled ?? true;
            }
            if (keepaliveEl && !keepaliveEl.matches(':focus')) {
                keepaliveEl.checked = data.config.schedule?.keepalive_enabled ?? true;
            }
        }

        // 5. Account pool list
        const poolAccounts = Array.isArray(data.pool?.accounts) ? data.pool.accounts : [];
        const localAccounts = Array.isArray(data.accounts) ? data.accounts : [];
        const displayAccounts: any[] = [];
        const seenUids = new Set<string>();

        for (const la of localAccounts) {
            const uid = String(la.uid || la.username || '');
            if (!uid) continue;
            seenUids.add(uid);
            const pa = poolAccounts.find((p: any) => String(p.username || p.uid || '') === uid);
            displayAccounts.push({
                uid,
                name: la.nickname || la.username || la.user || `用户 ${uid}`,
                edition: la.realm || la.edition || (pa?.edition) || 'global',
                cooling: Boolean(pa?.cooling),
                cooldown_remaining: pa?.cooldown_remaining || '',
                failures: pa?.failures || 0,
                authenticated: la.authenticated !== false,
                expiresAt: la.expiresAt,
                file: la.file || `workbuddy-${uid}.json`,
            });
        }

        for (const pa of poolAccounts) {
            const uid = String(pa.username || pa.uid || '');
            if (!uid || seenUids.has(uid)) continue;
            seenUids.add(uid);
            displayAccounts.push({
                uid,
                name: pa.username || `用户 ${uid}`,
                edition: pa.edition || 'global',
                cooling: Boolean(pa.cooling),
                cooldown_remaining: pa.cooldown_remaining || '',
                failures: pa.failures || 0,
                authenticated: true,
                file: `workbuddy-${uid}.json`,
            });
        }

        const healthyCount = displayAccounts.filter(a => a.authenticated && !a.cooling).length;
        const coolingCount = displayAccounts.filter(a => a.cooling).length;

        if (statSummaryEl) {
            statSummaryEl.textContent = `${displayAccounts.length} 个账号 (${healthyCount} 可用${coolingCount > 0 ? `, ${coolingCount} 冷却` : ''})`;
            statSummaryEl.className = healthyCount > 0 ? 'badge badge-success' : 'badge';
        }

        if (accountListEl) {
            if (displayAccounts.length === 0) {
                accountListEl.innerHTML = `
                    <div style="padding:32px 20px; text-align:center; background:var(--bg-secondary); border-radius:10px; border:1px dashed var(--border-color);">
                        <div style="width:44px; height:44px; margin:0 auto 12px auto; border-radius:50%; background:var(--bg-tertiary); display:flex; align-items:center; justify-content:center; color:var(--text-muted);">
                            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="8.5" cy="7" r="4"></circle><line x1="20" y1="8" x2="20" y2="14"></line><line x1="23" y1="11" x2="17" y2="11"></line></svg>
                        </div>
                        <div style="font-weight:600; font-size:14px; color:var(--text-primary); margin-bottom:4px;">当前智能体池暂未接入账号</div>
                        <div style="font-size:12px; color:var(--text-muted); max-width:440px; margin:0 auto 16px auto; line-height:1.5;">
                            点击右上角「一键登录」唤起 CodeBuddy 国际版或国内版网页授权，授权成功后账号凭据自动落盘，支持多账号智能负载均衡。
                        </div>
                        <div style="display:flex; justify-content:center; gap:8px; flex-wrap:wrap;">
                            <button type="button" class="btn btn-sm btn-primary" onclick="triggerWorkbuddyAccountLogin('${client}', ${index}, 'global')">一键登录 (国际版)</button>
                            <button type="button" class="btn btn-sm btn-outline" title="复制国际版授权链接（适合在无痕模式或其它浏览器中登录第二个账号）" onclick="triggerWorkbuddyAccountLogin('${client}', ${index}, 'global', true)">📋 复制国际版链接 (无痕)</button>
                            <button type="button" class="btn btn-sm btn-outline" onclick="triggerWorkbuddyAccountLogin('${client}', ${index}, 'cn')">一键登录 (国内版)</button>
                            <button type="button" class="btn btn-sm btn-outline" title="复制国内版授权链接（适合在无痕模式或其它浏览器中登录第二个账号）" onclick="triggerWorkbuddyAccountLogin('${client}', ${index}, 'cn', true)">📋 复制国内版链接 (无痕)</button>
                        </div>
                    </div>
                `;
            } else {
                accountListEl.innerHTML = displayAccounts.map((acc: any) => {
                    const accName = escapeHtml(acc.name);
                    const uidStr = escapeHtml(acc.uid);
                    const isGlobal = acc.edition === 'global' || acc.edition === 'intl';
                    const editionBadge = isGlobal
                        ? '<span class="badge" style="font-size:11px; padding:2px 8px; background:rgba(99,102,241,0.12); color:#6366f1; border:1px solid rgba(99,102,241,0.25); border-radius:999px;">国际版 · workbuddy.ai</span>'
                        : '<span class="badge" style="font-size:11px; padding:2px 8px; background:rgba(14,165,233,0.12); color:#0284c7; border:1px solid rgba(14,165,233,0.25); border-radius:999px;">国内版 · CodeBuddy</span>';
                    
                    let statusBadge = '';
                    if (acc.disabled) {
                        const reasonTip = acc.disabled_reason || acc.reason || '已禁用 (需重新登录/被上游风控)';
                        statusBadge = `<span class="badge badge-danger" style="font-size:11px; padding:2px 8px; border-radius:999px;" title="${escapeHtml(reasonTip)}">🚫 已禁用 (${escapeHtml(reasonTip.slice(0, 18))}${reasonTip.length > 18 ? '...' : ''})</span>`;
                    } else if (acc.cooling) {
                        statusBadge = `<span class="badge" style="font-size:11px; padding:2px 8px; background:rgba(245,158,11,0.12); color:#d97706; border:1px solid rgba(245,158,11,0.25); border-radius:999px;">⏱ 冷却中 (${escapeHtml(acc.cooldown_remaining || '熔断保护')})</span>`;
                    } else if (acc.authenticated) {
                        statusBadge = '<span class="badge badge-success" style="font-size:11px; padding:2px 8px; border-radius:999px;">● 健康可用</span>';
                    } else {
                        statusBadge = '<span class="badge badge-danger" style="font-size:11px; padding:2px 8px; border-radius:999px;">● 凭据已失效</span>';
                    }

                    const expiryText = acc.expiresAt
                        ? `凭据有效期至: ${new Date(acc.expiresAt).toLocaleDateString()}`
                        : '';

                    return `
                    <div class="card wb-account-card">
                        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:10px;">
                            <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                                <div class="wb-account-avatar ${isGlobal ? '' : 'cn'}">
                                    ${isGlobal ? 'WB' : 'CB'}
                                </div>
                                <div>
                                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                                        <span style="font-weight:600; font-size:13.5px; color:var(--text-primary);">${accName}</span>
                                        <span class="wb-config-path">UID: ${uidStr}</span>
                                        ${editionBadge}
                                        ${statusBadge}
                                    </div>
                                </div>
                            </div>
                            <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                                <button type="button" class="btn btn-sm btn-outline" id="wb-test-btn-${uidStr}" title="测试账号连通性 (发送 hello 请求)" onclick="testWorkbuddyAccount('${client}', ${index}, '${uidStr}', this)">
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right:3px;"><polygon points="5 3 19 12 5 21 5 3"></polygon></svg>
                                    测试账号
                                </button>
                                ${acc.disabled ? `
                                <button type="button" class="btn btn-sm btn-outline" style="color:#d97706; border-color:#f59e0b;" title="清除上游风控/禁用标记并重新纳入可用池" onclick="reviveWorkbuddyAccount('${client}', ${index}, '${uidStr}', this)">
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right:2px;"><path d="M23 4v6h-6"></path><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path></svg>
                                    解除禁用
                                </button>
                                ` : ''}
                                <button type="button" class="btn btn-sm btn-outline" title="重新授权此账号" onclick="triggerWorkbuddyAccountLogin('${client}', ${index}, '${isGlobal ? 'global' : 'cn'}')">
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right:3px;"><path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67"/></svg>
                                    重新授权
                                </button>
                                <button type="button" class="btn btn-sm btn-danger" title="从本地账号池删除此账号" onclick="deleteWorkbuddyAccount('${client}', ${index}, '${uidStr}', '${accName}')">
                                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="margin-right:2px;"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                                    删除
                                </button>
                            </div>
                        </div>
                        ${acc.disabled && (acc.disabled_reason || acc.reason) ? `
                        <div style="margin-bottom:8px; padding:6px 12px; background:rgba(239,68,68,0.08); border:1px solid rgba(239,68,68,0.2); border-left:3px solid #ef4444; border-radius:6px; font-size:11.5px; color:var(--text-primary);">
                            <strong style="color:#dc2626;">禁用原因：</strong> ${escapeHtml(acc.disabled_reason || acc.reason)}
                        </div>
                        ` : ''}
                        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; font-size:11.5px; color:var(--text-muted); background:var(--bg-tertiary); padding:6px 12px; border-radius:6px; border:1px solid var(--border-color);">
                            <div style="display:flex; gap:16px; flex-wrap:wrap; align-items:center;">
                                <span>失败次数: <strong style="color:var(--text-primary);">${acc.failures || 0}</strong></span>
                                ${expiryText ? `<span>${expiryText}</span>` : ''}
                            </div>
                            <div class="mono" style="opacity:0.85;">
                                ~/.workbuddy2api/auths/${escapeHtml(acc.file)}
                            </div>
                        </div>
                        <div id="wb-test-result-${uidStr}"></div>
                    </div>
                    `;
                }).join('');
            }
        }
    } catch (err: any) {
        if (serviceStatusEl) {
            serviceStatusEl.className = 'badge badge-danger';
            serviceStatusEl.textContent = '无法连接服务';
        }
    }
};

function renderWorkbuddyLegacyBanner(
    bannerEl: HTMLElement,
    client: string,
    index: number,
    data: any,
    isManualScan: boolean = false
) {
    const textEl = document.getElementById(`wb-legacy-uv-content-${client}-${index}`);
    const actionsEl = document.getElementById(`wb-legacy-uv-actions-${client}-${index}`);
    const legacy = data.legacy_commands || (data.legacy_uv?.detected ? {
        detected: true,
        findings: [{
            type: 'uv',
            label: `uv tool workbuddy2api${data.legacy_uv.version ? ` (v${data.legacy_uv.version})` : ''}`,
            detail: '本机通过 uv tool 安装了旧版 workbuddy2api，可能会占用 7863 端口并干扰原生智能体池。',
            canAutoClean: true,
        }],
    } : { detected: false });

    if (legacy.detected) {
        bannerEl.style.display = 'flex';
        bannerEl.style.background = 'rgba(239, 68, 68, 0.08)';
        bannerEl.style.border = '1px solid rgba(239, 68, 68, 0.3)';

        const findingsHtml = Array.isArray(legacy.findings) && legacy.findings.length > 0
            ? `<div style="margin-top:6px; display:flex; flex-direction:column; gap:4px;">` +
              legacy.findings.map((f: any) => `
                <div style="display:flex; align-items:flex-start; gap:6px; font-size:12px; color:var(--text-primary);">
                    <span style="color:#ef4444; font-weight:bold;">•</span>
                    <div><strong>${escapeHtml(f.label)}</strong>: <span style="color:var(--text-muted);">${escapeHtml(f.detail || '')}</span></div>
                </div>
              `).join('') +
              `</div>`
            : ``;

        if (textEl) {
            textEl.innerHTML = `
                <div style="font-size:12.5px; color:#ef4444; font-weight:700;">
                    ⚠️ 检测到旧版 Python 驱动 / 残留指令冲突：
                </div>
                ${findingsHtml}
                <div style="font-size:11.5px; color:var(--text-muted); margin-top:4px;">
                    旧版指令可能会抢占 7863 端口或干扰网关内置单文件驱动。建议点击右侧按钮一键清理。
                </div>
            `;
        }
        if (actionsEl) {
            actionsEl.innerHTML = `
                <button type="button" class="btn btn-sm btn-danger" onclick="cleanupLegacyUv('${client}', ${index})">一键清理冲突</button>
                <button type="button" class="btn btn-sm btn-outline" style="font-size:11.5px; padding:3px 8px; border:none;" onclick="document.getElementById('wb-legacy-uv-banner-${client}-${index}')!.style.display='none'">忽略</button>
            `;
        }
    } else {
        if (isManualScan) {
            bannerEl.style.display = 'flex';
            bannerEl.style.background = 'rgba(34, 197, 94, 0.08)';
            bannerEl.style.border = '1px solid rgba(34, 197, 94, 0.25)';
            if (textEl) {
                textEl.innerHTML = `
                    <div style="font-size:12.5px; color:#16a34a; font-weight:700;">
                        ✅ 系统环境排查正常
                    </div>
                    <div style="font-size:12px; color:var(--text-muted); margin-top:2px;">
                        未检测到通过 uv tool 或 pipx 安装的旧版 workbuddy2api，系统 PATH 中无残留冲突指令，系统环境纯净。
                    </div>
                `;
            }
            if (actionsEl) {
                actionsEl.innerHTML = `
                    <button type="button" class="btn btn-sm btn-outline" style="font-size:11.5px; padding:2px 10px;" onclick="document.getElementById('wb-legacy-uv-banner-${client}-${index}')!.style.display='none'">关闭</button>
                `;
            }
        } else {
            bannerEl.style.display = 'none';
        }
    }
}

(window as any).scanWorkbuddyLegacyCommands = async function(client: string, index: number, btnEl?: HTMLElement) {
    const bannerEl = document.getElementById(`wb-legacy-uv-banner-${client}-${index}`);
    const origHtml = btnEl ? btnEl.innerHTML : '';
    if (btnEl) {
        btnEl.setAttribute('disabled', 'true');
        btnEl.innerHTML = `<span class="spinner" style="width:11px; height:11px; display:inline-block; vertical-align:middle; margin-right:4px;"></span> 排查中...`;
    }

    try {
        const res = await fetch('/v1/workbuddy/check-legacy', { method: 'POST' });
        const data = await res.json();
        if (btnEl) {
            btnEl.removeAttribute('disabled');
            btnEl.innerHTML = origHtml;
        }

        if (bannerEl) {
            renderWorkbuddyLegacyBanner(bannerEl, client, index, data, true);
        }

        if (data.detected) {
            showToast(`⚠️ 检测到 ${data.findings?.length || 1} 项旧版残留指令或环境冲突，已在上方展开排查详情！`, 'warning');
        } else {
            showToast('✅ 系统环境纯净：未检测到任何冲突的旧版 workbuddy2api 指令或残留环境。', 'success');
        }
    } catch (err: any) {
        if (btnEl) {
            btnEl.removeAttribute('disabled');
            btnEl.innerHTML = origHtml;
        }
        showToast('排查失败: ' + (err?.message || String(err)), 'error');
    }
};

(window as any).cleanupLegacyUv = async function(client: string, index: number) {
    showToast('正在清理冲突的旧版驱动与残留环境，请稍候...', 'info');
    try {
        const res = await fetch('/v1/workbuddy/cleanup-legacy', { method: 'POST' });
        const data = await res.json();
        if (data.success && data.ok) {
            showToast('旧版驱动与残留环境已成功清理！', 'success');
        } else {
            showToast('清理结果: ' + (data.error || '部分项目未清理成功'), 'warning');
        }
        await (window as any).pollWorkbuddyStatus(client, index);
    } catch (err: any) {
        showToast('清理旧版驱动异常: ' + (err?.message || String(err)), 'error');
        await (window as any).pollWorkbuddyStatus(client, index);
    }
};

(window as any).updateWorkbuddyConfigField = async function(client: string, index: number, field: string, value: any) {
    try {
        const res = await fetch('/v1/workbuddy/config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ [field]: value }),
        });
        const data = await res.json();
        if (data.success) {
            showToast('WorkBuddy 配置已保存', 'success');
        } else {
            showToast('配置保存失败: ' + (data.error || '未知错误'), 'error');
        }
        await window.pollWorkbuddyStatus(client, index);
    } catch (err: any) {
        showToast('保存配置异常: ' + (err?.message || String(err)), 'error');
    }
};

(window as any).deleteWorkbuddyAccount = async function(client: string, index: number, uid: string, name: string) {
    if (!confirm(`确定要从账号池中删除账号「${name}」吗？\n删除后该账号凭据将被清除。`)) {
        return;
    }
    showToast(`正在删除账号「${name}」...`, 'info');
    try {
        const res = await fetch('/v1/workbuddy/account/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ uid }),
        });
        const data = await res.json();
        if (data.success && data.ok) {
            showToast(`账号「${name}」已成功移除`, 'success');
        } else {
            showToast('删除账号失败: ' + (data.error || '未知错误'), 'error');
        }
        await window.pollWorkbuddyStatus(client, index);
    } catch (err: any) {
        showToast('删除账号异常: ' + (err?.message || String(err)), 'error');
        await window.pollWorkbuddyStatus(client, index);
    }
};

(window as any).triggerWorkbuddyAccountLogin = async function(client: string, index: number, edition: string = 'global', copyOnly: boolean = false) {
    const isGlobal = edition === 'global';
    const label = isGlobal ? '国际版 (workbuddy.ai)' : '国内版 (copilot.tencent.com)';
    showToast(`正在${copyOnly ? '生成' : '唤起'}「${label}」授权${copyOnly ? '链接' : ''}...`, 'info');

    try {
        // Record current local accounts count and existing UIDs
        let initialCount = 0;
        const initialUids = new Set<string>();
        try {
            const preRes = await fetch('/v1/workbuddy/status?port=7863');
            const preData = await preRes.json();
            initialCount = preData.local_accounts_count || 0;
            if (Array.isArray(preData.accounts)) {
                for (const a of preData.accounts) {
                    if (a.uid) initialUids.add(a.uid);
                }
            }
        } catch {}

        const res = await fetch('/v1/workbuddy/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ edition, port: 7863, open_browser: !copyOnly }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
            const errDetail = typeof data?.error === 'object'
                ? (data.error?.message || JSON.stringify(data.error))
                : (data?.error || '未知错误');
            showToast('唤起登录失败: ' + errDetail, 'error');
            await window.pollWorkbuddyStatus(client, index);
            return;
        }

        const loginState = data.state;
        const authUrl = data.auth_url;

        if (copyOnly) {
            try {
                await navigator.clipboard.writeText(authUrl);
                showToast(`已复制「${label}」授权链接到剪贴板！请直接在无痕窗口或其它浏览器中粘贴打开并完成登录`, 'success', 8000);
            } catch {
                prompt('请复制以下授权链接并在无痕窗口或其它浏览器中打开：', authUrl);
            }
        } else {
            try {
                await navigator.clipboard.writeText(authUrl);
            } catch {}
            showToast(`已拉起「${label}」授权页面（链接已同步复制，如需新账号可在无痕窗口粘贴）`, 'success', 6000);
        }

        let checks = 0;
        let finished = false;

        const checkAuthSuccess = async () => {
            if (finished) return true;
            try {
                // 1. Check poller state if state token is available
                if (loginState) {
                    try {
                        const pollerRes = await fetch(`/v1/workbuddy/login/status?state=${encodeURIComponent(loginState)}`);
                        if (pollerRes.ok) {
                            const pollerData = await pollerRes.json();
                            if (pollerData?.poller?.status === 'success') {
                                finished = true;
                                showToast(`「${label}」账号授权成功，已同步至账号池！`, 'success');
                                await window.pollWorkbuddyStatus(client, index);
                                return true;
                            }
                        }
                    } catch {}
                }

                // 2. Check local accounts count or newly added accounts
                const statusRes = await fetch('/v1/workbuddy/status?port=7863');
                const statusData = await statusRes.json();
                let hasNewAccount = false;
                if (Array.isArray(statusData.accounts)) {
                    for (const a of statusData.accounts) {
                        if (a.uid && !initialUids.has(a.uid)) {
                            hasNewAccount = true;
                            break;
                        }
                    }
                }

                if (hasNewAccount || statusData.local_accounts_count > initialCount) {
                    finished = true;
                    showToast(`「${label}」账号授权成功，已同步至账号池！`, 'success');
                    await window.pollWorkbuddyStatus(client, index);
                    return true;
                }
            } catch {}
            return false;
        };

        // Window focus listener: immediately check and update UI when user switches back from browser
        const onFocus = async () => {
            if (finished) {
                window.removeEventListener('focus', onFocus);
                return;
            }
            const done = await checkAuthSuccess();
            if (done) {
                clearInterval(timer);
                window.removeEventListener('focus', onFocus);
            }
        };
        window.addEventListener('focus', onFocus);

        const timer = setInterval(async () => {
            checks++;
            const done = await checkAuthSuccess();
            if (done || checks >= 90) {
                clearInterval(timer);
                window.removeEventListener('focus', onFocus);
                if (!done && checks >= 90) {
                    await window.pollWorkbuddyStatus(client, index);
                }
            }
        }, 2000);
    } catch (err: any) {
        showToast('唤起登录异常: ' + (err?.message || String(err)), 'error');
        await window.pollWorkbuddyStatus(client, index);
    }
};

(window as any).testWorkbuddyAccount = async function(client: string, index: number, uid: string, btnEl?: HTMLElement) {
    const originalHtml = btnEl ? btnEl.innerHTML : '';
    if (btnEl) {
        btnEl.setAttribute('disabled', 'true');
        btnEl.innerHTML = `<span style="display:inline-block; width:12px; height:12px; border:2px solid currentColor; border-right-color:transparent; border-radius:50%; animation:wb-spin 0.6s linear infinite; vertical-align:middle; margin-right:4px;"></span>测试中...`;
    }

    const resultBox = document.getElementById(`wb-test-result-${uid}`);
    if (resultBox) {
        resultBox.innerHTML = `<div style="margin-top:8px; padding:6px 12px; background:var(--bg-tertiary); border:1px solid var(--border-color); border-radius:6px; font-size:12px; color:var(--text-muted);"><span style="display:inline-block; width:10px; height:10px; border:2px solid currentColor; border-right-color:transparent; border-radius:50%; animation:wb-spin 0.6s linear infinite; vertical-align:middle; margin-right:6px;"></span>正在向上游发送测试请求 (Prompt: "hello")...</div>`;
    }
    showToast('正在发送测试请求...', 'info');

    try {
        const res = await fetch('/v1/workbuddy/account/test', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ uid, prompt: 'hello' }),
        });
        const data = await res.json();
        const latency = data.latencyMs ? `${data.latencyMs}ms` : '';
        const creditsText = data.credits !== undefined ? ` · 剩余积分: ${data.credits}` : '';

        if (data.ok) {
            showToast(`账号测试成功 (${latency})${creditsText}`, 'success');
            if (resultBox) {
                resultBox.innerHTML = `
                    <div style="margin-top:8px; padding:8px 12px; background:rgba(34,197,94,0.1); border:1px solid rgba(34,197,94,0.25); border-radius:6px; font-size:12px; color:#16a34a;">
                        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; font-weight:600; margin-bottom:4px;">
                            <span>✓ 账号测试通过 (耗时 ${latency})${creditsText}</span>
                            <span class="badge badge-success" style="font-size:10px; padding:1px 6px;">HTTP 200</span>
                        </div>
                        <div style="color:var(--text-primary); font-size:11.5px; word-break:break-all;">
                            <strong>上游响应:</strong> ${escapeHtml(data.reply || 'OK')}
                        </div>
                    </div>
                `;
            }
        } else {
            const errMsg = data.message || data.error || '请求异常';
            const isRiskBlocked = Boolean(
                data.isRiskBlocked ||
                data.code === 11140 ||
                errMsg.includes('11140') ||
                errMsg.includes('request illegal') ||
                errMsg.includes('安全审核')
            );
            showToast(`账号测试未通过: ${errMsg}`, 'error');
            if (resultBox) {
                if (isRiskBlocked) {
                    resultBox.innerHTML = `
                        <div style="margin-top:8px; padding:10px 12px; background:rgba(245,158,11,0.08); border:1px solid rgba(245,158,11,0.3); border-left:4px solid #f59e0b; border-radius:6px; font-size:12px; color:var(--text-primary);">
                            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; font-weight:600; margin-bottom:6px;">
                                <span style="color:#d97706; display:flex; align-items:center; gap:4px;">
                                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>
                                    上游账号级风控拦截 (错误码: 11140 · request illegal)
                                </span>
                                ${creditsText ? `<span class="badge" style="background:#fef3c7; color:#b45309; border:1px solid #fde68a; font-size:10.5px; padding:1px 6px;">${creditsText.replace(/^ · /, '')}</span>` : ''}
                            </div>
                            <div style="font-size:12px; line-height:1.6; color:var(--text-secondary); margin-bottom:8px;">
                                <strong>原因诊断：</strong>此报错并非测试内容违规（测试文本仅为 "hello"）。这是腾讯 WorkBuddy 国际版 (workbuddy.ai) 对新注册海外账号施加的<strong>推理门禁/环境风控</strong>。虽然该账号仍保有积分与有效凭据，但上游接口拦截了调用权限。
                            </div>
                            <div style="background:var(--bg-secondary); padding:8px 12px; border-radius:5px; font-size:11.5px; line-height:1.6; border:1px solid var(--border-color); margin-bottom:8px;">
                                <strong style="color:var(--text-primary);">推荐解决步骤：</strong>
                                <ol style="margin:4px 0 0 18px; padding:0;">
                                    <li><strong>优先切换为国内版 (强烈推荐)</strong>：切换为【国内版】微信或 QQ 扫码授权，国内版 (copilot.tencent.com) 接口稳定可靠无海外门禁风控，且支持每日自动签到领额度。</li>
                                    <li><strong>刷新授权会话</strong>：点击该账号旁的【重新授权】重新走一遍浏览器登录，获取全新会话凭据后再试。</li>
                                    <li><strong>网页端激活</strong>：在浏览器登录 <a href="https://www.workbuddy.ai" target="_blank" style="color:var(--color-primary); text-decoration:underline;">workbuddy.ai</a>，在官方网页尝试发送一次对话以激活海外账号权限。</li>
                                </ol>
                            </div>
                            <div style="display:flex; justify-content:flex-end; gap:8px;">
                                <button type="button" class="btn btn-sm btn-outline" style="font-size:11px;" onclick="reviveWorkbuddyAccount('${client}', ${index}, '${uid}', this)">
                                    ↺ 解除账号池禁用标记
                                </button>
                            </div>
                        </div>
                    `;
                } else {
                    resultBox.innerHTML = `
                        <div style="margin-top:8px; padding:8px 12px; background:rgba(239,68,68,0.1); border:1px solid rgba(239,68,68,0.25); border-radius:6px; font-size:12px; color:#dc2626;">
                            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; font-weight:600; margin-bottom:4px;">
                                <span>✗ 测试失败 ${latency ? `(耗时 ${latency})` : ''}${creditsText}</span>
                                ${data.status ? `<span class="badge badge-danger" style="font-size:10px; padding:1px 6px;">HTTP ${data.status}</span>` : ''}
                            </div>
                            <div style="color:var(--text-primary); font-size:11.5px; word-break:break-all;">
                                <strong>上游提示:</strong> ${escapeHtml(errMsg)}
                            </div>
                        </div>
                    `;
                }
            }
        }
    } catch (err: any) {
        const msg = err?.message || String(err);
        showToast('测试请求异常: ' + msg, 'error');
        if (resultBox) {
            resultBox.innerHTML = `
                <div style="margin-top:8px; padding:6px 12px; background:rgba(239,68,68,0.1); border:1px solid rgba(239,68,68,0.25); border-radius:6px; font-size:12px; color:#dc2626;">
                    ✗ 测试请求发送失败: ${escapeHtml(msg)}
                </div>
            `;
        }
    } finally {
        if (btnEl) {
            btnEl.removeAttribute('disabled');
            btnEl.innerHTML = originalHtml;
        }
    }
};

(window as any).reviveWorkbuddyAccount = async function(client: string, index: number, uid: string, btnEl?: HTMLElement) {
    const originalHtml = btnEl ? btnEl.innerHTML : '';
    if (btnEl) {
        btnEl.setAttribute('disabled', 'true');
        btnEl.innerHTML = `<span style="display:inline-block; width:10px; height:10px; border:2px solid currentColor; border-right-color:transparent; border-radius:50%; animation:wb-spin 0.6s linear infinite; vertical-align:middle; margin-right:4px;"></span>处理中...`;
    }
    showToast('正在解除账号禁用状态...', 'info');

    try {
        const res = await fetch('/v1/workbuddy/account/revive', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ uid }),
        });
        const data = await res.json();
        if (data.success && data.ok) {
            showToast('✓ 账号已解除禁用并重新纳入可用池', 'success');
            await (window as any).pollWorkbuddyStatus(client, index);
        } else {
            showToast('解除禁用失败: ' + (data.error || '未知错误'), 'error');
        }
    } catch (err: any) {
        showToast('请求异常: ' + (err?.message || String(err)), 'error');
    } finally {
        if (btnEl) {
            btnEl.removeAttribute('disabled');
            btnEl.innerHTML = originalHtml;
        }
    }
};

(window as any).restartWorkbuddyAccountService = async function(client: string, index: number) {
    const btnEl = document.getElementById(`wb-btn-service-${client}-${index}`);
    const isRestart = btnEl?.textContent?.includes('重启');
    showToast(`正在${isRestart ? '重启' : '拉起'} WorkBuddy 核心驱动服务...`, 'info');

    try {
        if (isRestart) {
            await fetch('/v1/workbuddy/stop', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ port: 7863 }),
            });
        }
        const res = await fetch('/v1/workbuddy/ensure', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ port: 7863 }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
            const errDetail = typeof data?.error === 'object'
                ? (data.error?.message || JSON.stringify(data.error))
                : (data?.error || '未知错误');
            showToast('驱动服务操作失败: ' + errDetail, 'error');
        } else {
            const pidInfo = data.pid ? ` (PID: ${data.pid})` : '';
            showToast(`WorkBuddy 服务${isRestart ? '重启成功' : '就绪'}${pidInfo}`, 'success');
        }
        await window.pollWorkbuddyStatus(client, index);
    } catch (err: any) {
        showToast('服务操作异常: ' + (err?.message || String(err)), 'error');
        await window.pollWorkbuddyStatus(client, index);
    }
};

window.triggerWorkbuddyLogin = function(client: string, index: number, edition: string = 'global') {
    return (window as any).triggerWorkbuddyAccountLogin(client, index, edition);
};

window.restartWorkbuddyService = function(client: string, index: number) {
    return (window as any).restartWorkbuddyAccountService(client, index);
};

window.installWorkbuddy = function(client: string, index: number) {
    return (window as any).restartWorkbuddyAccountService(client, index);
};

(window as any).addWorkbuddyAccount = function(client: string, index: number) {
    return (window as any).triggerWorkbuddyAccountLogin(client, index, 'global');
};

(window as any).removeWorkbuddyAccount = function(client: string, index: number) {
    return (window as any).pollWorkbuddyStatus(client, index);
};

(window as any).updateWorkbuddyAccount = function(client: string, index: number) {
    return (window as any).pollWorkbuddyStatus(client, index);
};

let ofmLoginPollTimers: Record<string, any> = {};

window.pollOfmStatus = async function(client: string, index: number) {
    const ep = config.clients?.[client]?.endpoints?.[index];
    if (!ep || ep.type !== 'ofm') return;

    const versionBadgeEl = document.getElementById(`ofm-version-badge-${client}-${index}`);
    const serviceStatusEl = document.getElementById(`ofm-service-status-${client}-${index}`);
    const driverPathEl = document.getElementById(`ofm-driver-path-${client}-${index}`);
    const btnServiceEl = document.getElementById(`ofm-btn-service-${client}-${index}`);
    const statSummaryEl = document.getElementById(`ofm-stat-summary-${client}-${index}`);
    const accountListEl = document.getElementById(`ofm-account-list-${client}-${index}`);
    const checkinEl = document.getElementById(`ofm-cfg-checkin-${client}-${index}`) as HTMLInputElement | null;

    try {
        const portMatch = String(ep.base_url || '').match(/:(\d+)(?:\/|$)/);
        const port = portMatch ? Number(portMatch[1]) : 18900;
        const res = await fetch(`/v1/ofm/status?port=${port}`);
        const data = await res.json();
        if (!res.ok || !data.success) {
            if (serviceStatusEl) {
                serviceStatusEl.className = 'badge badge-danger';
                serviceStatusEl.textContent = '异常: ' + (data?.error?.message || '无法连接');
            }
            return;
        }

        if (versionBadgeEl) {
            const ver = data.version ? `v${data.version}` : '未同步';
            const sha = data.commitSha ? ` (${String(data.commitSha).slice(0, 7)})` : '';
            versionBadgeEl.textContent = ver + sha;
        }

        if (driverPathEl) {
            const proxyInfo = data.localProxy?.url ? `本机代理: ${data.localProxy.url}` : '本机代理: 直连';
            driverPathEl.textContent = `数据目录: ${data.dataDir || '~/.shrimp/providers/ofm'} · ${proxyInfo}`;
        }

        if (serviceStatusEl) {
            if (!data.installed) {
                serviceStatusEl.className = 'badge badge-warning';
                serviceStatusEl.textContent = '核心未下载（点更新拉取）';
            } else if (data.running) {
                serviceStatusEl.className = 'badge badge-success';
                serviceStatusEl.textContent = `运行中 :${data.port}${data.pid ? ` (PID ${data.pid})` : ''}`;
            } else {
                serviceStatusEl.className = 'badge badge-warning';
                serviceStatusEl.textContent = '未运行';
            }
        }

        if (btnServiceEl) {
            btnServiceEl.textContent = data.running ? '重启服务' : '启动服务';
        }

        if (checkinEl) {
            checkinEl.checked = data.autoCheckin !== false;
        }

        const accounts = Array.isArray(data.accounts) ? data.accounts : [];
        if (statSummaryEl) {
            if (!data.running) {
                statSummaryEl.className = 'badge';
                statSummaryEl.textContent = '服务未启动';
            } else {
                statSummaryEl.className = accounts.length > 0 ? 'badge badge-success' : 'badge badge-warning';
                statSummaryEl.textContent = `${accounts.length} 个已登录账号`;
            }
        }

        if (accountListEl) {
            if (!data.running) {
                accountListEl.innerHTML = `
                    <div style="padding:16px; text-align:center; color:var(--text-muted); font-size:13px; background:var(--bg-secondary); border-radius:8px; border:1px dashed var(--border-color);">
                        OFM 服务尚未启动，请点击上方「启动服务」或直接点击「+ 网页 / 扫码登录」自动拉起。
                    </div>
                `;
            } else if (accounts.length === 0) {
                accountListEl.innerHTML = `
                    <div style="padding:16px; text-align:center; color:var(--text-muted); font-size:13px; background:var(--bg-secondary); border-radius:8px; border:1px dashed var(--border-color);">
                        暂无已登录渠道账号。请在右上方选择 ZCode / Qoder / TRAE 等渠道并点击「+ 网页 / 扫码登录」。
                    </div>
                `;
            } else {
                accountListEl.innerHTML = accounts.map((acc: any) => {
                    const nick = escapeHtml(acc.nickname || acc.id || '账号');
                    const provName = escapeHtml(acc.providerName || acc.provider || '');
                    const accId = escapeHtml(acc.id || '');
                    const enabled = acc.enabled !== false;
                    return `
                        <div class="wb-account-card" style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px;">
                            <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                                <span class="badge" style="font-size:11px; background:rgba(14,165,233,0.12); color:#0284c7;">${provName}</span>
                                <span style="font-weight:600; font-size:13px; color:var(--text-primary);">${nick}</span>
                                <span class="mono" style="font-size:11px; color:var(--text-muted);">${accId}</span>
                                <span class="badge ${enabled ? 'badge-success' : 'badge-warning'}" style="font-size:11px;">${enabled ? '已启用' : '已停用'}</span>
                            </div>
                            <div style="display:flex; gap:6px; align-items:center;">
                                <button type="button" class="btn btn-sm btn-outline" onclick="testOfmAccount('${client}', ${index}, '${accId}')">测活</button>
                                <button type="button" class="btn btn-sm btn-danger" onclick="deleteOfmAccount('${client}', ${index}, '${accId}')">删除</button>
                            </div>
                        </div>
                    `;
                }).join('');
            }
        }
    } catch (err: any) {
        if (serviceStatusEl) {
            serviceStatusEl.className = 'badge badge-danger';
            serviceStatusEl.textContent = '检测失败';
        }
    }
};

window.restartOfmService = async function(client: string, index: number) {
    const ep = config.clients?.[client]?.endpoints?.[index];
    const portMatch = String(ep?.base_url || '').match(/:(\d+)(?:\/|$)/);
    const port = portMatch ? Number(portMatch[1]) : 18900;
    const btnEl = document.getElementById(`ofm-btn-service-${client}-${index}`);
    const isRestart = btnEl?.textContent?.includes('重启');
    showToast(`正在${isRestart ? '重启' : '启动'} OFM 服务...`, 'info');
    try {
        if (isRestart) {
            await fetch('/v1/ofm/stop', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ port }),
            });
        }
        const res = await fetch('/v1/ofm/ensure', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ port }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
            showToast('OFM 启动失败: ' + (data?.error?.message || '未知错误'), 'error');
        } else {
            showToast(`OFM 服务已就绪 (:${port})`, 'success');
        }
    } catch (err: any) {
        showToast('OFM 操作异常: ' + (err?.message || String(err)), 'error');
    } finally {
        await window.pollOfmStatus(client, index);
    }
};

window.checkOfmCoreUpdate = async function(client: string, index: number) {
    const statusBox = document.getElementById(`ofm-update-status-${client}-${index}`);
    const btn = document.getElementById(`ofm-btn-check-update-${client}-${index}`) as HTMLButtonElement | null;
    if (btn) btn.disabled = true;
    if (statusBox) {
        statusBox.style.display = 'block';
        statusBox.textContent = '正在通过本机代理检查 GitHub 最新版本...';
    }
    try {
        const res = await fetch('/v1/ofm/update/check');
        const data = await res.json();
        if (!res.ok || !data.success) {
            throw new Error(data?.error?.message || '检查失败');
        }
        const localSha = data.local?.commitSha ? String(data.local.commitSha).slice(0, 7) : '未知';
        const remoteSha = data.remote?.commitSha ? String(data.remote.commitSha).slice(0, 7) : 'main';
        const proxyText = data.proxy?.url ? `代理: ${data.proxy.url}` : '直连';
        if (statusBox) {
            statusBox.innerHTML = data.hasUpdate
                ? `发现新版本：本地 <code>v${escapeHtml(data.local?.version || 'none')} (${localSha})</code> → GitHub <code>v${escapeHtml(data.remote?.version)} (${remoteSha})</code>${data.remote?.commitMessage ? ` · ${escapeHtml(data.remote.commitMessage)}` : ''} <span style="color:var(--text-muted);">(${escapeHtml(proxyText)})</span>`
                : `当前已是最新核心：<code>v${escapeHtml(data.local?.version)} (${localSha})</code> <span style="color:var(--text-muted);">(${escapeHtml(proxyText)})</span>`;
        }
        showToast(data.hasUpdate ? '发现 OFM 核心新版本，可点击「更新 OFM 核心」' : 'OFM 核心已是最新版本', 'info');
    } catch (err: any) {
        if (statusBox) statusBox.textContent = '检查更新失败: ' + (err?.message || String(err));
        showToast('检查更新失败: ' + (err?.message || String(err)), 'error');
    } finally {
        if (btn) btn.disabled = false;
    }
};

window.applyOfmCoreUpdate = async function(client: string, index: number) {
    const ep = config.clients?.[client]?.endpoints?.[index];
    const portMatch = String(ep?.base_url || '').match(/:(\d+)(?:\/|$)/);
    const port = portMatch ? Number(portMatch[1]) : 18900;
    const statusBox = document.getElementById(`ofm-update-status-${client}-${index}`);
    const btn = document.getElementById(`ofm-btn-apply-update-${client}-${index}`) as HTMLButtonElement | null;
    if (btn) {
        btn.disabled = true;
        btn.textContent = '更新中...';
    }
    if (statusBox) {
        statusBox.style.display = 'block';
        statusBox.textContent = '正在通过本机代理从 GitHub 拉取并原子替换 bin/ofm 核心文件...';
    }
    try {
        const res = await fetch('/v1/ofm/update/apply', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ port }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
            throw new Error(data?.error?.message || '更新失败');
        }
        const sha = data.sync?.commitSha ? String(data.sync.commitSha).slice(0, 7) : 'main';
        const restartTip = data.restarted ? '，已自动重启生效' : '';
        if (statusBox) {
            statusBox.innerHTML = `✅ 更新成功：<code>v${escapeHtml(data.sync?.version)} (${sha})</code>，共 ${data.sync?.filesCount || 0} 个文件${restartTip}`;
        }
        showToast(`OFM 核心已更新至 v${data.sync?.version}${restartTip}`, 'success');
        await window.pollOfmStatus(client, index);
    } catch (err: any) {
        if (statusBox) statusBox.textContent = '更新失败: ' + (err?.message || String(err));
        showToast('更新失败: ' + (err?.message || String(err)), 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.textContent = '更新 OFM 核心';
        }
    }
};

window.triggerOfmAccountLogin = async function(client: string, index: number, copyOnly: boolean = false) {
    const ep = config.clients?.[client]?.endpoints?.[index];
    const portMatch = String(ep?.base_url || '').match(/:(\d+)(?:\/|$)/);
    const port = portMatch ? Number(portMatch[1]) : 18900;
    const selectEl = document.getElementById(`ofm-login-provider-${client}-${index}`) as HTMLSelectElement | null;
    const provider = selectEl?.value || 'zcode';
    showToast(`正在为 ${provider} 生成登录链接...`, 'info');
    try {
        const res = await fetch('/v1/ofm/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ provider, port, openBrowser: !copyOnly }),
        });
        const data = await res.json();
        if (!res.ok || !data.success || !data.accountId) {
            throw new Error(data?.error?.message || '获取登录链接失败');
        }
        if (copyOnly && data.loginUrl) {
            try {
                await navigator.clipboard.writeText(data.loginUrl);
                showToast('登录链接已复制到剪贴板，请在浏览器打开完成扫码/授权', 'success');
            } catch {
                showToast(`请打开登录链接: ${data.loginUrl}`, 'info');
            }
        } else {
            showToast('已打开登录页面，请在浏览器中完成扫码/授权...', 'info');
        }

        const key = `${client}-${index}`;
        if (ofmLoginPollTimers[key]) clearInterval(ofmLoginPollTimers[key]);
        let attempts = 0;
        ofmLoginPollTimers[key] = setInterval(async () => {
            attempts += 1;
            if (attempts > 90) {
                clearInterval(ofmLoginPollTimers[key]);
                delete ofmLoginPollTimers[key];
                return;
            }
            try {
                const pollRes = await fetch(`/v1/ofm/login/status?accountId=${encodeURIComponent(data.accountId)}&port=${port}`);
                const pollData = await pollRes.json();
                if (pollData.done) {
                    clearInterval(ofmLoginPollTimers[key]);
                    delete ofmLoginPollTimers[key];
                    if (pollData.success) {
                        showToast(`✓ ${provider} 账号登录成功！`, 'success');
                    } else {
                        showToast(`${provider} 登录失败: ${pollData.error || '未知原因'}`, 'error');
                    }
                    await window.pollOfmStatus(client, index);
                }
            } catch {}
        }, 2000);
    } catch (err: any) {
        showToast('登录发起失败: ' + (err?.message || String(err)), 'error');
    }
};

window.deleteOfmAccount = async function(client: string, index: number, accountId: string) {
    if (!confirm('确认从 OFM 账号池删除该账号吗？')) return;
    const ep = config.clients?.[client]?.endpoints?.[index];
    const portMatch = String(ep?.base_url || '').match(/:(\d+)(?:\/|$)/);
    const port = portMatch ? Number(portMatch[1]) : 18900;
    try {
        const res = await fetch('/v1/ofm/account/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ accountId, port }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data?.error?.message || '删除失败');
        showToast('账号已删除', 'success');
        await window.pollOfmStatus(client, index);
    } catch (err: any) {
        showToast('删除失败: ' + (err?.message || String(err)), 'error');
    }
};

window.testOfmAccount = async function(client: string, index: number, accountId: string) {
    const ep = config.clients?.[client]?.endpoints?.[index];
    const portMatch = String(ep?.base_url || '').match(/:(\d+)(?:\/|$)/);
    const port = portMatch ? Number(portMatch[1]) : 18900;
    showToast('正在测活账号...', 'info');
    try {
        const res = await fetch('/v1/ofm/account/test', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ accountId, port }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data?.error?.message || '测活失败');
        const ok = data.result?.ok !== false;
        showToast(ok ? '✓ 账号状态正常可用' : `账号测试异常: ${data.result?.error || data.result?.message || '不可用'}`, ok ? 'success' : 'error');
        await window.pollOfmStatus(client, index);
    } catch (err: any) {
        showToast('测活失败: ' + (err?.message || String(err)), 'error');
    }
};

window.claimOfmCredits = async function(client: string, index: number) {
    const ep = config.clients?.[client]?.endpoints?.[index];
    const portMatch = String(ep?.base_url || '').match(/:(\d+)(?:\/|$)/);
    const port = portMatch ? Number(portMatch[1]) : 18900;
    const btn = document.getElementById(`ofm-btn-claim-${client}-${index}`) as HTMLButtonElement | null;
    if (btn) btn.disabled = true;
    showToast('正在一键领取各渠道今日积分...', 'info');
    try {
        const res = await fetch('/v1/ofm/credits/claim', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ port }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data?.error?.message || '领取失败');
        showToast('✓ 今日积分领取任务已执行完成', 'success');
    } catch (err: any) {
        showToast('领取失败: ' + (err?.message || String(err)), 'error');
    } finally {
        if (btn) btn.disabled = false;
    }
};

window.toggleOfmAutoCheckin = async function(client: string, index: number, enabled: boolean) {
    const ep = config.clients?.[client]?.endpoints?.[index];
    const portMatch = String(ep?.base_url || '').match(/:(\d+)(?:\/|$)/);
    const port = portMatch ? Number(portMatch[1]) : 18900;
    try {
        const res = await fetch('/v1/ofm/auto-checkin', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled, port }),
        });
        const data = await res.json();
        if (!res.ok || !data.success) throw new Error(data?.error?.message || '设置失败');
        showToast(enabled ? '已开启自动每日签到' : '已关闭自动每日签到', 'success');
    } catch (err: any) {
        showToast('设置失败: ' + (err?.message || String(err)), 'error');
    }
};

window.addApiKey = function(client, index) {
    const endpoint = config.clients?.[client]?.endpoints?.[index];
    if (!endpoint) return;
    if (!endpoint.api_keys?.length) {
        const input = document.getElementById(`api-key-${client}-${index}`);
        const value = String(input?.value || '');
        if (value) endpoint.api_key = value;
        const labelInput = document.getElementById(`api-key-label-${client}-${index}`);
        const labelValue = String(labelInput?.value || '').trim();
        if (labelValue) endpoint.api_key_label = labelValue;
    }
    addCredential(endpoint);
    clearCredentialPreviews(endpoint.id);
    render();
}

window.removeApiKey = function(client, index, credentialId) {
    const endpoint = config.clients?.[client]?.endpoints?.[index];
    if (!endpoint) return;
    if (!removeCredential(endpoint, credentialId)) return;
    clearCredentialPreviews(endpoint.id);
    render();
}

window.updateApiKey = function(client, index, credentialId, value) {
    const endpoint = config.clients?.[client]?.endpoints?.[index];
    if (!endpoint) return;
    setCredentialValue(endpoint, credentialId, value);
    const input = document.getElementById(`api-key-${client}-${index}-${credentialId}`);
    const row = input?.closest('.multi-key-row');
    const preview = row?.querySelector('.multi-key-preview');
    const hasVal = Boolean(String(value || '').trim());
    if (preview) {
        preview.textContent = hasVal ? '待保存' : '****';
        preview.classList.toggle('is-configured', hasVal);
    }
    updateSelectedDraftIndicators();
}

window.updateApiKeyLabel = function(client, index, credentialId, value) {
    const endpoint = config.clients?.[client]?.endpoints?.[index];
    if (!endpoint) return;
    setCredentialLabel(endpoint, credentialId, value);
    const labelInput = document.getElementById(`api-key-label-${client}-${index}-${credentialId}`);
    const row = labelInput?.closest('.multi-key-row');
    const preview = row?.querySelector('.multi-key-preview');
    if (preview) {
        preview.setAttribute('title', String(value || credentialId));
    }
    updateSelectedDraftIndicators();
}

window.setEndpointKeyStrategy = function(client, index, strategy) {
    const endpoint = config.clients?.[client]?.endpoints?.[index];
    if (!endpoint) return;
    setKeyStrategy(endpoint, strategy);
    render();
}

window.toggleMultiKeyVisibility = async function(client, index, credentialId, inputId) {
    const endpoint = config.clients?.[client]?.endpoints?.[index];
    const input = document.getElementById(inputId);
    if (!endpoint || !input) return;
    const btn = input.nextElementSibling;
    if (input.type === 'password') {
        if (!input.value && endpoint.id) {
            btn.disabled = true;
            try {
                const params = new URLSearchParams({
                    id: endpoint.id,
                    credential_id: credentialId,
                });
                const response = await fetch(`/v1/config/secret?${params}`, {
                    headers: { 'X-Gateway-Secret-Intent': 'reveal' },
                    cache: 'no-store',
                });
                const payload = await response.json().catch(() => ({}));
                if (!response.ok) {
                    throw new Error(payload.error?.message || '读取密钥失败');
                }
                input.value = payload.api_key || '';
            } catch (error) {
                showToast(error.message || '读取密钥失败', 'error');
                return;
            } finally {
                btn.disabled = false;
            }
        }
        input.type = 'text';
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        btn.title = '隐藏密钥';
    } else {
        input.type = 'password';
        btn.title = input.value ? '显示密钥' : '查看已保存密钥';
    }
}

window.updateCodexCapability = function(client, index, capability, enabled) {
    const endpoint = config.clients[client].endpoints[index];
    endpoint.capabilities ||= {
        input_modalities: ['text'],
        reasoning: false,
        tools: true,
    };
    if (capability === 'image') {
        endpoint.capabilities.input_modalities = enabled
            ? ['text', 'image']
            : ['text'];
    } else {
        endpoint.capabilities[capability] = enabled;
    }
}

window.updateModelImageCapability = function(client, index, modelIndex, state) {
    const endpoint = config.clients[client].endpoints[index];
    const model = endpoint.models?.[modelIndex];
    if (!model) return;

    // state: 'auto' | 'supported' | 'unsupported'
    const desired = state === 'supported' ? true : state === 'unsupported' ? false : undefined;

    if (desired === undefined) {
        // auto = remove the field
        if (endpoint.model_capabilities?.[model]?.image != null) {
            delete endpoint.model_capabilities[model].image;
            if (Object.keys(endpoint.model_capabilities[model]).length === 0) {
                delete endpoint.model_capabilities[model];
            }
            if (endpoint.model_capabilities && Object.keys(endpoint.model_capabilities).length === 0) {
                delete endpoint.model_capabilities;
            }
        }
    } else {
        endpoint.model_capabilities ||= {};
        endpoint.model_capabilities[model] ||= {};
        endpoint.model_capabilities[model].image = desired;
    }
    render();
}

window.toggleCtxVisionMenu = function(client, index, modelIndex, event) {
    event?.stopPropagation();
    const dropdown = document.getElementById(`ctx-vision-${client}-${index}-${modelIndex}`);
    if (!dropdown) return;
    const shouldOpen = !dropdown.classList.contains('is-open');
    closeAllCtxVisionMenus();
    closeAllCtxWindowMenus();
    closeAllCtxMaxTokensMenus();
    dropdown.classList.toggle('is-open', shouldOpen);
}

window.closeAllCtxVisionMenus = function() {
    document.querySelectorAll('.vision-dropdown.is-open').forEach(d => d.classList.remove('is-open'));
}

window.updateModelContextWindow = function(client, index, modelIndex, value) {
    const endpoint = config.clients[client].endpoints[index];
    const model = endpoint.models?.[modelIndex];
    if (!model) return;

    const cw = Number(value);
    if (cw === 1000000) {
        // 1M is the default - remove the field so config stays clean
        if (endpoint.model_capabilities?.[model]?.context_window != null) {
            delete endpoint.model_capabilities[model].context_window;
            if (Object.keys(endpoint.model_capabilities[model]).length === 0) {
                delete endpoint.model_capabilities[model];
            }
            if (endpoint.model_capabilities && Object.keys(endpoint.model_capabilities).length === 0) {
                delete endpoint.model_capabilities;
            }
        }
    } else {
        endpoint.model_capabilities ||= {};
        endpoint.model_capabilities[model] ||= {};
        endpoint.model_capabilities[model].context_window = cw;
    }
    render();
}

window.updateModelMaxTokens = function(client, index, modelIndex, value) {
    const endpoint = config.clients?.[client]?.endpoints?.[index];
    if (!endpoint) return;
    const model = endpoint.models?.[modelIndex];
    if (!model) return;

    const mt = Number(value);
    if (mt === 8192) {
        // 8192 (8K) is default - remove field to keep config clean
        if (endpoint.model_capabilities?.[model]?.max_tokens != null) {
            delete endpoint.model_capabilities[model].max_tokens;
            if (Object.keys(endpoint.model_capabilities[model]).length === 0) {
                delete endpoint.model_capabilities[model];
            }
            if (endpoint.model_capabilities && Object.keys(endpoint.model_capabilities).length === 0) {
                delete endpoint.model_capabilities;
            }
        }
    } else {
        endpoint.model_capabilities ||= {};
        endpoint.model_capabilities[model] ||= {};
        endpoint.model_capabilities[model].max_tokens = mt;
    }
    render();
}

window.toggleCtxMaxTokensMenu = function(client, index, modelIndex, event) {
    event?.stopPropagation();
    const dropdown = document.getElementById(`ctx-maxtoken-${client}-${index}-${modelIndex}`);
    if (!dropdown) return;
    const shouldOpen = !dropdown.classList.contains('is-open');
    closeAllCtxWindowMenus();
    closeAllCtxVisionMenus();
    closeAllCtxMaxTokensMenus();
    dropdown.classList.toggle('is-open', shouldOpen);
}

window.toggleCtxWindowMenu = function(client, index, modelIndex, event) {
    event?.stopPropagation();
    const dropdown = document.getElementById(`ctx-win-${client}-${index}-${modelIndex}`);
    if (!dropdown) return;
    const shouldOpen = !dropdown.classList.contains('is-open');
    closeAllCtxWindowMenus();
    closeAllCtxVisionMenus();
    closeAllCtxMaxTokensMenus();
    dropdown.classList.toggle('is-open', shouldOpen);
}

window.closeAllCtxWindowMenus = function() {
    document.querySelectorAll('.ctx-window-dropdown.is-open').forEach(d => d.classList.remove('is-open'));
}

window.closeAllCtxMaxTokensMenus = function() {
    document.querySelectorAll('.ctx-maxtoken-dropdown.is-open').forEach(d => d.classList.remove('is-open'));
}

window.handleTagInput = function(e, client, index, field) {
    if (e.key === 'Enter') {
        e.preventDefault();
        const val = e.target.value.trim();
        if (val) {
            config.clients[client].endpoints[index][field] = config.clients[client].endpoints[index][field] || [];
            if (!config.clients[client].endpoints[index][field].includes(val)) {
                config.clients[client].endpoints[index][field].push(val);
            }
            e.target.value = '';
            render();
            setTimeout(() => {
                const input = document.getElementById(`input-${field}-${client}-${index}`);
                if (input) input.focus();
            }, 0);
        }
    }
};

window.removeTag = function(client, index, field, tagIndex) {
    const endpoint = config.clients[client].endpoints[index];
    if (endpoint[field]) {
        const removedModel = field === 'models' ? endpoint[field][tagIndex] : null;
        endpoint[field].splice(tagIndex, 1);
        if (removedModel && endpoint.model_capabilities?.[removedModel]) {
            delete endpoint.model_capabilities[removedModel];
            if (Object.keys(endpoint.model_capabilities).length === 0) {
                delete endpoint.model_capabilities;
            }
        }
        render();
    }
};

window.handleMappingInput = function(e, client, index, isReq) {
    if (e.key === 'Enter') {
        e.preventDefault();
        const reqInput = document.getElementById(`input-mapping-req-${client}-${index}`);
        const upInput = document.getElementById(`input-mapping-up-${client}-${index}`);
        if (!reqInput || !upInput) return;

        const leftVal = reqInput.value.trim();
        const v = upInput.value.trim();

        // For desktop the left field is the display name (label); the claude
        // public id is allocated automatically. For other clients the left
        // field remains the raw mapping key (e.g. a claude-xxx name).
        if (isReq && leftVal && !v) {
            upInput.focus();
            return;
        }

        if (leftVal && v) {
            const ep = config.clients[client].endpoints[index];
            ep.model_mapping = ep.model_mapping || {};
            if (client === 'desktop') {
                const claudeId = allocateDesktopClaudeId();
                ep.model_mapping[claudeId] = v;
                ep.model_labels = ep.model_labels || {};
                ep.model_labels[claudeId] = leftVal;
            } else {
                ep.model_mapping[leftVal] = v;
            }
            render();
            setTimeout(() => {
                const input = document.getElementById(`input-mapping-req-${client}-${index}`);
                if (input) input.focus();
            }, 0);
        }
    }
};

window.togglePasswordVisibility = async function(client, index, inputId) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const btn = input.nextElementSibling;
    if (input.type === 'password') {
        const endpoint = config.clients?.[client]?.endpoints?.[index];
        if (!input.value && endpoint?.has_api_key) {
            btn.disabled = true;
            try {
                const params = new URLSearchParams({ id: endpoint.id || '' });
                const response = await fetch(`/v1/config/secret?${params}`, {
                    headers: { 'X-Gateway-Secret-Intent': 'reveal' },
                    cache: 'no-store',
                });
                const payload = await response.json().catch(() => ({}));
                if (!response.ok) {
                    throw new Error(payload.error?.message || '读取密钥失败');
                }
                input.value = payload.api_key || '';
                if (!input.value) throw new Error('未找到已保存密钥');
            } catch (error) {
                showToast(error.message || '读取密钥失败', 'error');
                return;
            } finally {
                btn.disabled = false;
            }
        }
        input.type = 'text';
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        btn.title = '隐藏密钥';
        btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path>
            <line x1="1" y1="1" x2="23" y2="23"></line>
        </svg>`;
    } else {
        input.type = 'password';
        btn.title = input.value ? '显示密钥' : '查看已保存密钥';
        btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"></path>
            <circle cx="12" cy="12" r="3"></circle>
        </svg>`;
    }
};

window.removeMapping = function(client, index, key) {
    const ep = config.clients[client].endpoints[index];
    if (ep.model_mapping) {
        delete ep.model_mapping[key];
    }
    // Desktop keeps a parallel model_labels map keyed by the same claude id;
    // remove the matching display-name entry so no stale label remains.
    if (client === 'desktop' && ep.model_labels) {
        delete ep.model_labels[key];
    }
    render();
};

window.saveNode = async function(client, index) {
    const endpoint = config.clients?.[client]?.endpoints?.[index];
    const btn = document.getElementById(`save-node-${client}-${index}`);
    if (!endpoint || !btn) return;

    const card = document.getElementById(`ep-${client}-${index}`);
    if (card) {
        const nameInput = card.querySelector(`#input-name-${client}-${index}`) as HTMLInputElement | null;
        if (nameInput) endpoint.name = nameInput.value;

        const singleKeyInput = card.querySelector(`#api-key-${client}-${index}`) as HTMLInputElement | null;
        if (singleKeyInput && singleKeyInput.value) {
            endpoint.api_key = singleKeyInput.value;
        }
        const singleKeyLabelInput = card.querySelector(`#api-key-label-${client}-${index}`) as HTMLInputElement | null;
        if (singleKeyLabelInput) {
            const trimmedLabel = singleKeyLabelInput.value.trim();
            if (trimmedLabel) endpoint.api_key_label = trimmedLabel;
            else delete endpoint.api_key_label;
        }

        const urlInput = card.querySelector('input.mono[placeholder*="openai.com"]') as HTMLInputElement | null;
        if (urlInput && urlInput.value) {
            endpoint.base_url = urlInput.value;
        }
    }

    if (endpoint.purpose === 'embedding') {
        if (!String(endpoint.base_url || '').trim()) {
            showToast('请先填写向量模型节点的 Base URL', 'error');
            return;
        }
        if (!endpoint.embedding_model && (!endpoint.models || endpoint.models.length === 0)) {
            showToast('请先为向量模型节点添加或选择一个模型', 'error');
            return;
        }
    }
    if (endpoint.purpose === 'web_search') {
        if (!endpoint.provider) {
            showToast('请先选择搜索提供商', 'error');
            return;
        }
        if (!endpoint.api_key && !endpoint.has_api_key) {
            if (!confirm('该搜索节点未配置 API Key，搜索功能将无法使用。确定要保存吗？')) {
                return;
            }
        }
    }
    await saveConfig({
        button: btn,
        client,
        scope: 'node',
        endpoint: endpointSelection(client, index),
    });
}

window.saveCurrentConfig = async function() {
    const btn = document.getElementById('save-btn');
    if (!btn) return;
    if (activeClient === 'sync') {
        await saveSyncConfig('sync');
    } else if (activeClient === 'skills') {
        await refreshSkillsLibrary(true);
        showToast('技能挂载已是即时生效，当前库已刷新', 'success');
    } else {
        await saveConfig({ button: btn, client: activeClient, scope: 'global' });
    }
}

window.toggleEndpointExposure = async function(event, client, index, input) {
    event.stopPropagation();
    const endpoint = config.clients?.[client]?.endpoints?.[index];
    if (!endpoint || !input) return;
    const previous = endpoint.expose_models === true;
    endpoint.expose_models = input.checked;
    if (persistedEndpointIndex(client, endpoint.id) < 0) {
        render();
        return;
    }
    const saved = await saveConfig({
        button: input,
        client,
        scope: 'exposure',
        endpoint: endpointSelection(client, index),
    });
    if (!saved) {
        endpoint.expose_models = previous;
        render();
    }
}

window.toggleEndpointEnabled = async function(event, client, index, input) {
    event.stopPropagation();
    const endpoint = config.clients?.[client]?.endpoints?.[index];
    if (!endpoint || !input) return;
    const previous = endpoint.enabled !== false;
    endpoint.enabled = input.checked;
    render();
    if (persistedEndpointIndex(client, endpoint.id) < 0) return;
    const saved = await saveConfig({
        button: input,
        client,
        scope: 'enabled',
        endpoint: endpointSelection(client, index),
    });
    if (!saved) {
        endpoint.enabled = previous;
        render();
    }
}

window.saveConfig = async function(options = {}) {
    const btn = options.button || null;
    const originalContent = btn?.innerHTML || '';
    const showButtonProgress = btn?.tagName === 'BUTTON';

    if (showButtonProgress) {
        btn.innerHTML = `<svg class="spinner" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" style="animation: spin 1s linear infinite;"><line x1="12" y1="2" x2="12" y2="6"></line><line x1="12" y1="18" x2="12" y2="22"></line><line x1="4.93" y1="4.93" x2="7.76" y2="7.76"></line><line x1="16.24" y1="16.24" x2="19.07" y2="19.07"></line><line x1="2" y1="12" x2="6" y2="12"></line><line x1="18" y1="12" x2="22" y2="12"></line><line x1="4.93" y1="19.07" x2="7.76" y2="16.24"></line><line x1="16.24" y1="7.76" x2="19.07" y2="4.93"></line></svg> 保存中...`;
    }
    if (btn) btn.disabled = true;

    try {
        const workingBeforeSave = structuredClone(config);
        const saveConfigPayload = buildScopedSaveConfig(
            persistedConfig,
            workingBeforeSave,
            options,
        );
        for (const clientItem of Object.values(saveConfigPayload.clients || {})) {
            for (const endpoint of (clientItem as any).endpoints || []) {
                normalizeEndpointKeyLabels(endpoint);
            }
        }
        pruneClaudeCodeModelSlots(saveConfigPayload);
        const res = await fetch('/v1/config/save', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Gateway-Config-Client': options.client || (options.scope === 'template' ? 'code' : activeClient)
            },
            body: JSON.stringify(saveConfigPayload)
        });

        if (res.ok) {
            const payload = await res.json().catch(() => ({}));
            const savedEndpointId = options.scope === 'node'
                ? options.endpoint?.id || ''
                : '';
            for (const client of Object.values(saveConfigPayload.clients || {})) {
                for (const endpoint of client.endpoints || []) {
                    if (endpoint.api_key) endpoint.has_api_key = true;
                    if (endpoint.api_key_values) endpoint.has_api_key = true;
                    delete endpoint.api_key;
                    delete endpoint.api_key_env;
                    delete endpoint.api_key_values;
                }
            }
            persistedConfig = structuredClone(saveConfigPayload);
            config = reconcileWorkingConfigAfterSave(
                persistedConfig,
                workingBeforeSave,
                options,
            );
            clearCredentialPreviews();
            if (options.scope === 'node' && options.client) {
                const savedEndpoint = config.clients?.[options.client]?.endpoints
                    ?.find(ep => ep.id === (options.endpoint?.id || ''));
                if (savedEndpoint) clearLegacyCredentialMark(savedEndpoint);
            }
            if (payload.codex_model_catalog?.path_posix) {
                codexModelCatalogPath = payload.codex_model_catalog.path_posix;
            } else if (payload.codex_model_catalog?.path) {
                codexModelCatalogPath = String(payload.codex_model_catalog.path).replaceAll('\\', '/');
            }
            if (savedEndpointId && selectedEndpoint) {
                const index = (config.clients?.[selectedEndpoint.client]?.endpoints || [])
                    .findIndex(endpoint => endpoint.id === savedEndpointId);
                selectedEndpoint = index >= 0
                    ? { client: selectedEndpoint.client, index }
                    : null;
            }
            render();
            if (options.scope === 'exposure') {
                showToast(
                    options.client === 'desktop' && payload.claude3pSync?.updated
                        ? '模型展示设置已保存，Claude 3P 模型列表已同步'
                        : '模型展示设置已保存',
                    'success'
                );
            } else if (options.scope === 'node' && options.client === 'desktop') {
                if (payload.claude3pSync?.updated) {
                    showToast('节点已保存，Claude 3P 模型列表已同步', 'success');
                } else if (payload.claude3pSync?.reason === 'already-in-sync') {
                    showToast('节点已保存，Claude 3P 模型列表无变化', 'success');
                } else {
                    const reason = payload.claude3pSync?.error || payload.claude3pSync?.reason || '未知原因';
                    showToast(`节点已保存，但 Claude 3P 同步未完成：${reason}`, 'error');
                }
            } else if (options.scope === 'node' && options.client === 'codex') {
                showToast(
                    payload.codex_model_catalog?.write_enabled
                        ? '节点已保存，Codex 模型目录已刷新'
                        : '节点已保存',
                    'success'
                );
            } else if (options.scope === 'node' && options.client === 'code') {
                if (payload.claudeCodeSync?.updated) {
                    showToast('节点已保存，Claude Code 模型配置已同步', 'success');
                } else if (payload.claudeCodeSync?.reason === 'already-in-sync') {
                    showToast('节点已保存，Claude Code 模型配置无变化', 'success');
                } else if (payload.claudeCodeSync?.reason === 'disabled-by-client-config') {
                    showToast('节点已保存（未同步至 settings.json）', 'success');
                } else {
                    const reason = payload.claudeCodeSync?.error || payload.claudeCodeSync?.reason || '未知原因';
                    showToast(`节点已保存，但 Claude Code 同步未完成：${reason}`, 'error');
                }
            } else if (options.scope === 'node') {
                showToast('节点已保存', 'success');
            } else if (options.scope === 'default') {
                showToast(
                    options.client === 'code' && payload.claudeCodeSync?.updated
                        ? '默认节点已设置，Claude Code 模型配置已同步'
                        : '默认节点已设置',
                    'success'
                );
            } else if (options.scope === 'default-web-search') {
                showToast('默认搜索节点已设置', 'success');
            } else if (options.scope === 'delete' && options.client === 'desktop' && payload.claude3pSync?.updated) {
                showToast('节点已删除，Claude 3P 模型列表已同步', 'success');
            } else if (options.scope === 'delete' && options.client === 'codex' && payload.codex_model_catalog?.write_enabled) {
                showToast('节点已删除，Codex 模型目录已刷新', 'success');
            } else if (options.scope === 'delete') {
                showToast('节点已删除', 'success');
            } else if (options.scope === 'template') {
                showToast('默认模板已恢复', 'success');
            } else if (options.scope === 'global' && options.client === 'code') {
                if (payload.claudeCodeSync?.updated) {
                    showToast('配置已保存，Claude Code 模型配置已同步', 'success');
                } else if (payload.claudeCodeSync?.reason === 'already-in-sync') {
                    showToast('配置已保存，Claude Code 模型配置无变化', 'success');
                } else if (payload.claudeCodeSync?.reason === 'disabled-by-client-config') {
                    showToast('配置已保存（未同步至 settings.json）', 'success');
                } else {
                    showToast('配置已保存', 'success');
                }
            } else if (options.scope === 'global' && options.client === 'desktop') {
                if (payload.claude3pSync?.updated) {
                    showToast('配置已保存，Claude 3P 模型列表已同步', 'success');
                } else if (payload.claude3pSync?.reason === 'already-in-sync') {
                    showToast('配置已保存，Claude 3P 模型列表无变化', 'success');
                } else {
                    showToast('配置已保存', 'success');
                }
            } else if (options.scope === 'global' && options.client === 'codex') {
                showToast(
                    payload.codex_model_catalog?.write_enabled
                        ? '配置已保存，Codex 模型目录已刷新'
                        : '配置已保存',
                    'success'
                );
            } else {
                showToast('配置已保存', 'success');
            }
            return true;
        } else {
            const payload = await res.json().catch(() => null);
            const issues = payload?.error?.issues || [];
            const conflicts = issues.filter(issue => issue.code === 'duplicate_public_model');
            const invalidClaudeNames = issues.filter(issue => issue.code === 'invalid_claude_model_name');
            const otherIssues = issues.filter(issue => issue.code !== 'duplicate_public_model' && issue.code !== 'invalid_claude_model_name');

            if (issues.length) {
                const messages: string[] = [];
                if (conflicts.length) {
                    messages.push(...conflicts.map(issue => {
                        const suggestions = (issue.occurrences || [])
                            .map(item => `${item.endpoint_name}: ${item.suggestion}`)
                            .join('；');
                        return `模型 ${issue.model_id} 重复，候选名称：${suggestions}`;
                    }));
                }
                if (invalidClaudeNames.length) {
                    messages.push(...invalidClaudeNames.map(issue =>
                        `Claude Desktop 映射名称 ${issue.model_id} 不符合规范，建议改为：${issue.suggestion}`
                    ));
                }
                if (otherIssues.length) {
                    messages.push(...otherIssues.map(issue => issue.message || '配置校验失败'));
                }
                showToast(messages.join('\n'), 'error');
            } else {
                showToast(payload?.error?.message || '保存配置失败', 'error');
            }
            return false;
        }
    } catch (e) {
        showToast('保存时网络出错', 'error');
        return false;
    } finally {
        if (showButtonProgress) btn.innerHTML = originalContent;
        if (btn) btn.disabled = false;
    }
}

window.migrateCodexHistory = async function() {
    const btn = document.getElementById('codex-history-unify-btn');
    if (!btn) return;
    const original = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = '预览中...';

    try {
        const previewRes = await fetch('/v1/codex/history/unify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ dry_run: true, target_provider: 'custom' }),
        });
        const preview = await previewRes.json().catch(() => ({}));
        if (!previewRes.ok || preview.success === false) {
            const msg = preview?.error?.message || '预览失败';
            if (preview?.error?.type === 'codex_running') {
                showToast('请先完全退出 Codex Desktop，再迁移历史', 'error');
            } else {
                showToast(msg, 'error');
            }
            return;
        }

        const count = Number(preview.affectedThreads || 0);
        const counts = preview.providerCounts || {};
        const detail = Object.entries(counts)
            .map(([k, v]) => `${k}: ${v}`)
            .join(', ') || '无';

        if (count === 0) {
            showToast('没有需要迁移的历史会话', 'success');
            return;
        }

        const ok = confirm(
            `将把 ${count} 条历史会话迁移到 model_provider="custom"。\n\n` +
            `来源分布：${detail}\n\n` +
            `只会改会话标签，不改登录态/插件/配置。\n` +
            `会自动备份到 ~/.codex/history-unify-backups/。\n\n` +
            `请先完全退出 Codex Desktop，然后点确定继续。`
        );
        if (!ok) {
            showToast('已取消迁移', 'success');
            return;
        }

        btn.innerHTML = '迁移中...';
        const applyRes = await fetch('/v1/codex/history/unify', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                dry_run: false,
                apply: true,
                target_provider: 'custom',
            }),
        });
        const applied = await applyRes.json().catch(() => ({}));
        if (!applyRes.ok || applied.success === false) {
            if (applied?.error?.type === 'codex_running') {
                showToast('Codex 仍在运行，请完全退出后再试', 'error');
            } else {
                showToast(applied?.error?.message || '迁移失败', 'error');
            }
            return;
        }

        const backup = applied.backupRoot
            ? String(applied.backupRoot).replaceAll('\\', '/')
            : '';
        showToast(
            `已迁移 ${applied.affectedThreads || count} 条会话` +
            (backup ? `，备份：${backup}` : '') +
            '。请重新打开 Codex Desktop。',
            'success',
        );
    } catch (e) {
        showToast('迁移请求失败：' + (e?.message || e), 'error');
    } finally {
        btn.disabled = false;
        btn.innerHTML = original;
    }
}

// Copy the text content of a code-snippet or url-snippet block to the clipboard and briefly
// flash a check mark so the user sees it succeeded.
window.copyCodeSnippet = async function(btn) {
    const snippet = btn.closest('.code-snippet, .url-snippet');
    let text = btn.getAttribute('data-copy-text');
    if (!text) {
        const urlEl = snippet?.querySelector('.snippet-url, pre.url, code.url');
        if (urlEl) {
            text = urlEl.textContent ? urlEl.textContent.trim() : '';
        } else {
            const pre = snippet?.querySelector('pre');
            text = pre ? pre.textContent : '';
        }
    }
    try {
        await navigator.clipboard.writeText(text);
    } catch {
        // Fallback for non-secure contexts (headless / file origins).
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
    }
    const original = btn.innerHTML;
    btn.classList.add('copied');
    btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>';
    setTimeout(() => { btn.classList.remove('copied'); btn.innerHTML = original; }, 1500);
};

/* showToast moved to ui.ts */

// Add spinner keyframes
const style = document.createElement('style');
style.textContent = `@keyframes spin { 100% { transform: rotate(360deg); } }`;
document.head.appendChild(style);

// Theme management
window.toggleTheme = function() {
    const root = document.documentElement;
    const currentTheme = root.getAttribute('data-theme') || 'dark';
    const newTheme = currentTheme === 'dark' ? 'light' : 'dark';

    root.setAttribute('data-theme', newTheme);
    localStorage.setItem('app-theme', newTheme);
    updateThemeIcon(newTheme);
};

function updateThemeIcon(theme) {
    const darkIcon = document.getElementById('theme-icon-dark');
    const lightIcon = document.getElementById('theme-icon-light');
    if (!darkIcon || !lightIcon) return;

    if (theme === 'dark') {
        darkIcon.style.display = 'block';
        lightIcon.style.display = 'none';
    } else {
        darkIcon.style.display = 'none';
        lightIcon.style.display = 'block';
    }
}

document.addEventListener('DOMContentLoaded', () => {
    renderAddNodeMenus();
    // Wire the create-agent-node modal interactions once.
    document.querySelectorAll('input[name="client-create-mode"]').forEach(radio => {
        radio.addEventListener('change', (e) => { onClientCreateModeChange(e); syncClientCreateProtocol(); });
    });
    const clientCreateSource = document.getElementById('client-create-source');
    if (clientCreateSource) {
        clientCreateSource.addEventListener('change', syncClientCreateProtocol);
    }
    const createDisplayNameInput = document.getElementById('client-create-display-name');
    if (createDisplayNameInput) {
        createDisplayNameInput.addEventListener('input', (e) => {
            onClientCreateDisplayNameInput((e.target as HTMLInputElement).value);
        });
        createDisplayNameInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); submitCreateClient(); }
        });
    }
    const createSlugInput = document.getElementById('client-create-slug');
    if (createSlugInput) {
        createSlugInput.addEventListener('input', (e) => {
            onClientCreateSlugInput((e.target as HTMLInputElement).value);
        });
        createSlugInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); submitCreateClient(); }
        });
    }
    const promptInput = document.getElementById('app-prompt-input');
    if (promptInput) {
        promptInput.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
                e.preventDefault();
                (window as any).submitAppPromptModal();
            } else if (e.key === 'Escape') {
                e.preventDefault();
                (window as any).closeAppPromptModal(null);
            }
        });
    }
    init();
    const currentTheme = document.documentElement.getAttribute('data-theme') || 'dark';
    updateThemeIcon(currentTheme);
});

document.addEventListener('click', (e) => {
    if (!e.target.closest('.add-node-dropdown')) closeAddNodeMenus();
    if (!e.target.closest('.ui-select-dropdown')) closeUiSelects();
    if (!e.target.closest('.model-suggest-wrap')) document.querySelectorAll('.model-suggest-wrap.is-open').forEach((el) => el.classList.remove('is-open'));
    if (!e.target.closest('.ctx-window-dropdown') && !e.target.closest('.vision-dropdown')) {
        closeAllCtxWindowMenus();
        closeAllCtxVisionMenus();
        closeAllCtxMaxTokensMenus();
    }
    // Close the create-agent-node modal when clicking outside its dialog.
    if (clientCreateOpen && !e.target.closest('#client-create-modal .skill-modal') && !e.target.closest('.nav-create-client')) {
        closeClientCreateModal();
    }
});

document.addEventListener('change', () => {
    updateSelectedDraftIndicators();
});

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && promptModalResolver) {
        (window as any).closeAppPromptModal(null);
        return;
    }
    if (e.key === 'Escape' && clientCreateOpen) {
        closeClientCreateModal();
        return;
    }
    if (e.key === 'Escape' && document.querySelector('.add-node-dropdown.is-open')) {
        closeAddNodeMenus();
        return;
    }
    if (e.key === 'Escape' && document.querySelector('.ui-select-dropdown.is-open')) {
        closeUiSelects();
        return;
    }
    if (e.key === 'Escape' && (document.querySelector('.ctx-window-dropdown.is-open') || document.querySelector('.vision-dropdown.is-open'))) {
        closeAllCtxWindowMenus();
        closeAllCtxVisionMenus();
        closeAllCtxMaxTokensMenus();
        return;
    }
    if (e.key === 'Escape' && selectedEndpoint) {
        // Don't hijack Esc while typing in inputs unless it's a pure cancel
        const tag = (e.target && e.target.tagName) || '';
        if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
        closeEndpointDetail();
    }
});
