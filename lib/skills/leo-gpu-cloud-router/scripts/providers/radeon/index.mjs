/**
 * AMD Radeon Cloud provider。
 *
 * 只做编排：把 rcc 官方 CLI（执行层）与控制台会话（任意权重）组合成
 * core/provider.mjs 定义的统一接口。平台事实在 capabilities.mjs 里。
 */

import { CapabilityError } from "../../core/provider.mjs";
import * as cfg from "../../core/config.mjs";
import * as lifecycle from "../../core/lifecycle.mjs";
import { providerPath, writePrivateJson } from "../../core/paths.mjs";
import * as endpoint from "../../core/endpoint.mjs";
import * as rcc from "./rcc.mjs";
import * as consoleApi from "./console.mjs";
import { ensureSshKey, hasSshKey, localFingerprint, readPublicKey, sshKeyPaths } from "./ssh_keys.mjs";
import { capabilities, limits, sites, docs, images, imagesWithSshd, failureModes } from "./capabilities.mjs";

const endpointsFile = () => providerPath("radeon", "endpoints.json");
const cookiesFile = () => providerPath("radeon", "cookies.json");

/** 控制台会话缺失时如何提示 */
function sessionHint() {
  return `缺少控制台会话（${cookiesFile()}）。任意权重部署需要它：运行 \`cookies --refresh\` 从本机 Chrome 导出。` +
    `其余能力（启停 / SSH / 审核目录模型）不需要它。`;
}

function siteBase(site) {
  return sites[site] || sites.cn;
}

export const provider = {
  id: "radeon",
  label: "AMD Radeon Cloud",
  docs: docs.home,
  capabilities,
  limits,
  images,
  imagesWithSshd,
  failureModes,

  // ---------------------------- 自检与安装 ---------------------------- //

  async detect() {
    const items = [];
    const runner = rcc.resolveRunner();
    items.push({
      name: "执行层",
      ok: runner.mode !== "missing",
      detail:
        runner.mode === "installed"
          ? `已安装 ${runner.command}`
          : runner.mode === "uv"
            ? "uv 临时环境（免安装）"
            : "缺少 rcc 与 uv，可运行 install-cli",
    });

    if (runner.mode !== "missing") {
      try {
        const version = await rcc.runRcc(["--version"], { timeoutMs: 180_000 });
        items.push({ name: "rcc 版本", ok: version.code === 0, detail: (version.stdout.trim().split("\n").pop() || "").trim() });
      } catch (err) {
        items.push({ name: "rcc 版本", ok: false, detail: err.message });
      }
      try {
        const auth = rcc.payload(await rcc.authStatus());
        items.push({
          name: "rcc 登录",
          ok: Boolean(auth.authenticated),
          detail: auth.authenticated ? `已登录 ${(auth.user && auth.user.email) || ""}`.trim() : "未登录，运行 login",
        });
      } catch (err) {
        items.push({ name: "rcc 登录", ok: false, detail: err.message });
      }
    }

    let credits = null;
    try {
      const me = consoleApi.redact(await consoleApi.me({ site: "cn" }));
      credits = me.credits;
      items.push({ name: "控制台会话", ok: true, detail: `账号 ${me.name || me.email}，积分 ${me.credits}` });
      if (!me.credits) {
        items.push({ name: "积分余额", ok: false, detail: "积分为 0；实例起不来。中国站需先兑换优惠码。" });
      }
    } catch (err) {
      // 控制台会话可降级：只有任意权重部署依赖它
      items.push({
        name: "控制台会话",
        ok: true,
        degraded: true,
        detail: `不可用（${err.message.slice(0, 80)}）；任意权重部署不可用，其余能力正常`,
      });
    }

    return {
      ok: items.filter((i) => !i.degraded && !i.name.startsWith("积分余额")).every((i) => i.ok),
      runner: runner.mode,
      credits,
      items,
    };
  },

  async installCli({ method = "uv" } = {}) {
    return rcc.installCli({ method });
  },

  async uninstallCli({ method = "uv" } = {}) {
    return rcc.uninstallCli({ method });
  },

  // ---------------------------- 账号 ---------------------------- //

  async login({ start = false, noBrowser = false, site = "china", account = null } = {}) {
    if (start) {
      const started = await rcc.authLoginStart({ site, account });
      if (!started.ok) throw new Error(started.error);
      return { verificationUrl: started.verificationUrl };
    }
    const result = await rcc.authLogin({ noBrowser, account, site });
    if (result.code !== 0) throw new Error(`登录失败：${rcc.errorMessage(result)}`);
    return { login: rcc.payload(result) };
  },

  async status() {
    const out = {};
    const stat = await rcc.status();
    if (stat.code === 0) out.account = rcc.payload(stat);
    else out.accountError = rcc.errorMessage(stat);
    const current = await rcc.ps();
    if (current.code === 0) out.instance = rcc.payload(current);
    else out.instanceError = rcc.errorMessage(current);
    return out;
  },

  async catalog({ kind = null, search = null } = {}) {
    const result = await rcc.catalog({ kind, search });
    if (result.code !== 0) throw new Error(`catalog 查询失败：${rcc.errorMessage(result)}`);
    return { catalog: rcc.payload(result) };
  },

  async capabilitiesReport() {
    const result = await rcc.capabilities();
    if (result.code !== 0) throw new Error(`读取服务端能力失败：${rcc.errorMessage(result)}`);
    return { capabilities: rcc.payload(result) };
  },

  // ---------------------------- 生命周期 ---------------------------- //

  async up({ env = null, podType = null, resourceTemplate = null, usePvc = false, noSsh = false, noWait = false, idempotencyKey = null } = {}) {
    const defaults = cfg.getProviderDefaults("radeon");
    const image = env || defaults.env;
    if (!image) {
      throw new Error("缺少 --env。先跑 `catalog --kind environment` 看可用镜像，例如 Base / 'PyTorch · Stable' / 'vLLM · Stable'。");
    }
    const result = await rcc.instanceCreate({
      env: image,
      podType: podType || defaults.podType,
      resourceTemplate: resourceTemplate || defaults.resourceTemplate,
      usePvc: usePvc ? true : null,
      noSsh,
      noWait,
      idempotencyKey,
    });
    if (result.code !== 0) {
      lifecycle.journal("radeon", { action: "up", ok: false, image, code: result.code });
      throw new Error(`启动实例失败：${rcc.errorMessage(result)}`);
    }
    const data = rcc.payload(result);
    lifecycle.writeLease("radeon", {
      kind: "instance",
      env: image,
      podType,
      resourceTemplate,
      gpus: data.gpu_count || 1,
      startedAt: new Date().toISOString(),
      instanceId: data.instance_id || data.instanceId || null,
    });
    lifecycle.journal("radeon", { action: "up", ok: true, image, instanceId: data.instance_id || null });
    return { instance: data };
  },

  async down() {
    const result = await rcc.instanceDelete();
    if (result.code !== 0) {
      lifecycle.journal("radeon", { action: "down", ok: false, code: result.code });
      throw new Error(`销毁失败：${rcc.errorMessage(result)}`);
    }
    lifecycle.clearLease("radeon");
    lifecycle.journal("radeon", { action: "down", ok: true, via: "manual" });
    return { destroyed: rcc.payload(result) };
  },

  /**
   * 任务收尾。**默认只询问，不销毁** —— 第一小时是预付的，销毁并不省钱，
   * 误销毁却会丢任务和数据。只有显式 autoConfirm（--yes）才真的执行。
   */
  async finish({ success = true, keep = false, maxHours, autoConfirm = false } = {}) {
    const decision = lifecycle.decideAutoDown("radeon", {
      success,
      keep,
      maxHours,
      autoConfirm,
      options: { billing: capabilities.billing, ratePerGpuHour: capabilities.creditsPerGpuHour },
    });
    if (decision.action !== "destroy") return decision;

    const result = await rcc.instanceDelete();
    if (result.code !== 0) {
      lifecycle.journal("radeon", { action: "auto-down", ok: false, code: result.code });
      return { ...decision, action: "destroy-failed", error: rcc.errorMessage(result) };
    }
    lifecycle.clearLease("radeon");
    lifecycle.journal("radeon", { action: "auto-down", ok: true, credits: decision.cost.credits });
    return { ...decision, destroyed: rcc.payload(result) };
  },

  async ssh() {
    const result = await rcc.instanceSshPrint();
    if (result.code !== 0) throw new Error(`取 SSH 命令失败：${rcc.errorMessage(result)}`);
    return { command: rcc.payload(result) || result.stdout.trim() };
  },

  /**
   * 登记 SSH 公钥。Notebook 实例只能密钥登录，且公钥必须在启动前添加。
   * 不传 identityFile 时用本 skill 专属密钥（见 sshKeyPaths），没有则生成一把。
   */
  async addSshKey({ identityFile = null } = {}) {
    const keyFile = identityFile || ensureSshKey().privateKey;
    const result = await rcc.instanceAddKey({ identityFile: keyFile });
    if (result.code !== 0) throw new Error(`添加 SSH 公钥失败：${rcc.errorMessage(result)}`);
    return { result: rcc.payload(result), identityFile: keyFile };
  },

  /** 本地专属密钥状态（不返回私钥内容） */
  async sshKeyInfo() {
    const paths = sshKeyPaths();
    const exists = hasSshKey();
    return {
      exists,
      privateKey: paths.privateKey,
      knownHosts: paths.knownHosts,
      fingerprint: exists ? await localFingerprint() : null,
      publicKey: exists ? readPublicKey() : null,
    };
  },

  /** 生成专属密钥（已存在则复用，除非 force） */
  async createSshKey({ force = false } = {}) {
    const result = await ensureSshKey({ force });
    return { ...result, fingerprint: await localFingerprint() };
  },

  /**
   * 列出账号已登记的公钥。
   *
   * 优先用 rcc 的 credits status（只给指纹，不需要浏览器会话）；
   * 控制台会话可用时再补上 id —— 删除需要 id。
   */
  async listSshKeys() {
    let fingerprints = [];
    try {
      const result = await rcc.credits();
      const account = rcc.payload(result).account || {};
      fingerprints = account.ssh_key_fingerprints || [];
    } catch {
      /* rcc 失败就只看控制台 */
    }
    let withIds = [];
    try {
      withIds = await consoleApi.listSshKeys({ site: "cn" });
    } catch {
      /* 会话失效时只给指纹 */
    }
    if (!withIds.length) {
      return { keys: fingerprints.map((f) => ({ fingerprint: f, id: null })), source: "rcc" };
    }
    return { keys: withIds, source: "console" };
  },

  /** 删除已登记的公钥（rcc 无此命令，走控制台接口） */
  async removeSshKey({ id = null, fingerprint = null, all = false } = {}) {
    const keys = await consoleApi.listSshKeys({ site: "cn" });
    let targets;
    if (all) {
      targets = keys;
    } else if (id) {
      targets = keys.filter((k) => k.id === id);
    } else if (fingerprint) {
      targets = keys.filter((k) => String(k.fingerprint || "").includes(fingerprint.replace(/^SHA256:/, "")));
    } else {
      throw new Error("需要 --id / --fingerprint / --all 之一来指定要删除的密钥");
    }
    if (!targets.length) throw new Error("没有匹配的公钥");
    const removed = [];
    for (const key of targets) {
      await consoleApi.deleteSshKey(key.id, { site: "cn" });
      removed.push({ id: key.id, fingerprint: key.fingerprint });
    }
    return { removed };
  },

  async exec(command, { timeoutMs = 300_000 } = {}) {
    if (!command) throw new Error("exec 需要命令，例如 exec \"rocm-smi\"");
    // 用 execCapture 而不是 runRcc：rcc 在 --json 下对 exec 只给 SSH 命令预览，不真跑
    const result = await rcc.execCapture(command, { timeoutMs });
    return { stdout: result.stdout, stderr: result.stderr, code: result.code };
  },

  async cp(src, dst, { recursive = false } = {}) {
    if (!src || !dst) throw new Error("cp 需要源与目标，远端路径写 instance:/workspace/x");
    // 用 copyFileReal：rcc 在 --json 下对 cp 只打印 scp 命令，并不真的传
    const result = await rcc.copyFileReal(src, dst, { recursive });
    if (result.code !== 0) throw new Error(`拷贝失败：${result.stderr.slice(-400) || `退出码 ${result.code}`}`);
    return { copied: { ok: true, stdout: result.stdout.trim(), stderr: result.stderr.trim() } };
  },

  // ---------------------------- 部署 ---------------------------- //

  async serveList() {
    const result = await rcc.serveList();
    if (result.code !== 0) throw new Error(`读取审核目录失败：${rcc.errorMessage(result)}`);
    return { models: rcc.payload(result) };
  },

  async serve(model, { podType = null, resourceTemplate = null } = {}) {
    if (!model) throw new Error("serve 需要模型 id，先 serve-list 看审核目录");
    const result = await rcc.serveRun(model, { podType, resourceTemplate });
    if (result.code !== 0) throw new Error(`部署 ${model} 失败：${rcc.errorMessage(result)}`);
    lifecycle.writeLease("radeon", { kind: "serve", model, startedAt: new Date().toISOString() });
    lifecycle.journal("radeon", { action: "serve", ok: true, model });
    return { serving: rcc.payload(result) };
  },

  /** 任意权重：控制台会话通道。会先确认会话可用，不可用给准确提示 */
  async deploy(hfModel, { servedName = null, modelSource = "huggingface", podType = null, resourceTemplate = null, startCommand = null } = {}) {
    if (!hfModel) throw new Error("deploy 需要 HF/ModelScope 仓库，例如 Qwen/Qwen3-8B");
    if (!consoleApi.hasConsoleSession()) {
      throw new CapabilityError(sessionHint(), { provider: "radeon", capability: "deployArbitraryWeights" });
    }
    const served = servedName || hfModel.split("/").pop();
    const command =
      startCommand ||
      `vllm serve ${hfModel} --host ${capabilities.requiredServiceHost} --port ${capabilities.requiredServicePort} ` +
        `--served-model-name ${served} --dtype bfloat16 --gpu-memory-utilization 0.85 --max-model-len 8192`;
    if (!new RegExp(`--host\\s+${capabilities.requiredServiceHost}`).test(command) ||
        !new RegExp(`--port\\s+${capabilities.requiredServicePort}`).test(command)) {
      throw new Error(
        `启动命令必须包含 --host ${capabilities.requiredServiceHost} --port ${capabilities.requiredServicePort}，否则平台路由不通。`,
      );
    }
    const launched = await consoleApi.deployCustomModel({
      apiModel: served,
      startCommand: command,
      modelSource,
      podType,
      resourceTemplate,
      site: "cn",
    });
    lifecycle.writeLease("radeon", { kind: "custom", model: hfModel, served, startedAt: new Date().toISOString() });
    lifecycle.journal("radeon", { action: "deploy", ok: true, model: hfModel, served });
    return { launched };
  },

  async wait({ timeoutMs = 900_000, intervalMs = 5000, onTick = null } = {}) {
    const ready = await consoleApi.waitReady({ site: "cn", timeoutMs, intervalMs, onTick });
    let savedTo = null;
    if (ready.api_base_url && ready.api_model) {
      savedTo = writePrivateJson(endpointsFile(), {
        api_base_url: ready.api_base_url,
        api_model: ready.api_model,
        api_key: ready.api_key || "",
        instance_id: ready.instance_id || null,
        provider: "radeon",
        savedAt: new Date().toISOString(),
      });
    }
    return { ready: consoleApi.redact(ready), endpointsSaved: savedTo };
  },

  async credentials({ outputFile = null } = {}) {
    const target = outputFile || endpointsFile();
    const result = await rcc.serveCredentials({ outputFile: target });
    if (result.code !== 0) throw new Error(`拉取端点凭证失败：${rcc.errorMessage(result)}`);
    return { credentialsFile: target, detail: rcc.payload(result) };
  },

  async probe({ baseUrl = null, apiKey = null, model = null } = {}) {
    const ep = endpoint.resolveEndpoint({ baseUrl, apiKey, model, file: endpointsFile() });
    return endpoint.probe(ep.baseUrl, ep.apiKey, ep.model);
  },

  // ---------------------------- 调用 ---------------------------- //

  /**
   * 调用已部署的端点。stream 为真时逐块回调 onChunk，同时累积完整文本返回。
   * 流式与整体两种模式返回结构一致，调用方不用分支处理。
   */
  async chat({
    messages,
    temperature = null,
    maxTokens = null,
    baseUrl = null,
    apiKey = null,
    model = null,
    stream = false,
    onChunk = null,
  }) {
    const ep = endpoint.resolveEndpoint({ baseUrl, apiKey, model, file: endpointsFile() });
    if (stream) {
      const pieces = [];
      for await (const piece of endpoint.chatStream(ep.baseUrl, ep.apiKey, ep.model, messages, { maxTokens })) {
        pieces.push(piece);
        if (onChunk) onChunk(piece);
      }
      return { text: pieces.join(""), endpoint: ep.baseUrl };
    }
    const response = await endpoint.chat(ep.baseUrl, ep.apiKey, ep.model, messages, { temperature, maxTokens });
    const text = (response.choices || []).map((c) => c?.message?.content || "").join("");
    return { text, usage: response.usage || {}, endpoint: ep.baseUrl };
  },

  /**
   * 查看当前实例的日志。两种部署类型的日志来源不同：
   *   - 模型服务（vllm）：控制台 GET /api/inference/current/logs
   *   - Notebook：rcc instance logs
   * 部署失败原因（如显存不足）只在日志里，不在启动请求的返回值里。
   */
  async logs({ maxChars = 20_000 } = {}) {
    const current = await consoleApi.inferenceCurrent({ site: "cn" }).catch(() => null);
    const status = String(current?.status || "");
    if (current && status && status !== "not_found") {
      const text = await consoleApi.inferenceLogs({ site: "cn", maxChars });
      return { kind: "serve", instanceId: current.instance_id || null, logs: text };
    }
    const result = await rcc.instanceLogs();
    if (result.code !== 0) throw new Error(`读取日志失败：${rcc.errorMessage(result)}`);
    const text = result.stdout || JSON.stringify(rcc.payload(result));
    return { kind: "instance", logs: text.slice(0, maxChars) };
  },

  async models({ baseUrl = null, apiKey = null, model = null } = {}) {
    const ep = endpoint.resolveEndpoint({ baseUrl, apiKey, model, file: endpointsFile() });
    return { models: await endpoint.listModels(ep.baseUrl, ep.apiKey) };
  },

  // ---------------------------- 控制台会话辅助 ---------------------------- //

  sessionStatus() {
    return { session: consoleApi.hasConsoleSession(), file: cookiesFile() };
  },

  cookiesFile,
  endpointsFile,
  siteBase,
};

export default provider;
