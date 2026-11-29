#!/usr/bin/env node
/**
 * leo-gpu-cloud-router —— 多云 GPU 算力路由中枢。独立运行，不依赖网关。
 *
 * 两层设计：
 *   core/       平台无关：租约、成本、自动销毁、OpenAI 调用、参数解析、状态目录
 *   providers/  平台适配：每个平台一个目录，实现 core/provider.mjs 的契约
 *
 * 单 provider 时 router 透传；多 provider 时按能力选型（见 references/routing-matrix.md）。
 */

import { Command } from "./core/args.mjs";
import * as cfg from "./core/config.mjs";
import { CapabilityError, validateProvider } from "./core/provider.mjs";
import { stateDir, providerDir } from "./core/paths.mjs";
import * as registry from "./providers/registry.mjs";
import { findLantern } from "./providers/radeon/bridge.mjs";

const EXIT = { ok: 0, fail: 1, usage: 2, needsSetup: 3 };

function printJson(value) {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}

function emit(value, { json = false } = {}) {
  if (json) return printJson(value);
  for (const [key, val] of Object.entries(value)) {
    if (val === null || val === undefined) {
      process.stdout.write(`${key}: -\n`);
    } else if (typeof val === "object") {
      process.stdout.write(`${key}:\n`);
      for (const line of JSON.stringify(val, null, 2).split("\n")) process.stdout.write(`  ${line}\n`);
    } else {
      process.stdout.write(`${key}: ${val}\n`);
    }
  }
}

function fail(error, ctx) {
  const message = error?.message || String(error);
  const payload = { ok: false, error: message };
  if (error instanceof CapabilityError) {
    payload.capability = error.capability;
    payload.provider = error.provider;
  }
  if (ctx?.json) printJson(payload);
  else process.stderr.write(`错误：${message}\n`);
  return EXIT.fail;
}

// ---------------------------- provider 选择 ---------------------------- //

/**
 * 决定这次命令用哪个 provider。
 * 优先级：--provider > 全局默认 > 唯一已注册的那个。
 */
function selectProvider(ctx) {
  const requested = ctx.flags.provider;
  if (requested) return registry.get(requested);
  const all = registry.list();
  const configured = cfg.getDefaultProviderId(null);
  if (configured && registry.has(configured)) return registry.get(configured);
  if (all.length === 1) return all[0];
  if (all.length === 0) throw new Error("没有注册任何 provider");
  throw new Error(`有多个 provider，请用 --provider 指定：${registry.ids().join(", ")}`);
}

// ---------------------------- 通用命令 ---------------------------- //

async function cmdProviders(ctx) {
  const rows = registry.list().map((p) => {
    const problems = validateProvider(p);
    const defaults = cfg.getProviderDefaults(p.id);
    return {
      id: p.id,
      label: p.label,
      ok: problems.length === 0,
      problems: problems.length ? problems : undefined,
      docs: p.docs,
      billing: p.capabilities.billing,
      defaultParameters: defaults,
      stateDir: providerDir(p.id),
    };
  });
  const configured = cfg.getDefaultProviderId(rows[0]?.id || null);
  emit({ ok: true, default: configured, providers: rows }, { json: ctx.json });
  return EXIT.ok;
}

async function cmdUse(ctx) {
  const id = ctx.positional[0] || ctx.flags.provider;
  if (!id) return fail(new Error(`用法：use <provider>，可选 ${registry.ids().join(" / ")}`), ctx);
  if (!registry.has(id)) return fail(new Error(`未知 provider ${id}，可选 ${registry.ids().join(" / ")}`), ctx);
  cfg.setDefaultProviderId(id);
  emit({ ok: true, default: id }, { json: ctx.json });
  return EXIT.ok;
}

/**
 * 选型：按用户诉求从已注册 provider 里挑一个，并说明为什么。
 *
 * 目前只有一个 provider，输出会如实说明"当前只有 radeon 满足"，
 * 不会假装做了比较。多 provider 时这里就是决策树的落点。
 */
async function cmdRoute(ctx) {
  const wants = {
    arbitraryWeights: Boolean(ctx.flags["arbitrary-weights"]),
    ssh: Boolean(ctx.flags.ssh),
    cheapest: Boolean(ctx.flags.cheapest),
    persistent: Boolean(ctx.flags.persistent),
  };
  const candidates = registry.filterByCapability((caps) => {
    if (wants.arbitraryWeights && !caps.deployArbitraryWeights) return false;
    if (wants.ssh && !caps.sshExec) return false;
    if (wants.persistent && !caps.persistentWorkspace) return false;
    return true;
  });
  if (!candidates.length) {
    return fail(new Error("没有 provider 满足这些要求，详见 references/routing-matrix.md"), ctx);
  }
  const ranked = candidates
    .map((p) => ({
      id: p.id,
      label: p.label,
      billing: p.capabilities.billing,
      rate: p.capabilities.creditsPerGpuHour,
      partial: wants.arbitraryWeights && p.capabilities.requiresBrowserSession && p.capabilities.degradesWithoutBrowserSession,
    }))
    .sort((a, b) => (a.rate ?? Infinity) - (b.rate ?? Infinity));

  emit({
    ok: true,
    chosen: ranked[0].id,
    reason:
      candidates.length === 1
        ? `当前只有 ${ranked[0].label} 满足要求`
        : `按 ${wants.cheapest ? "价格" : "能力匹配"} 排序，${ranked[0].label} 最合适`,
    candidates: ranked,
    note:
      ranked[0].partial
        ? "注意：任意权重部署需要浏览器会话；会话缺失时其余能力仍可用。"
        : undefined,
  }, { json: ctx.json });
  return EXIT.ok;
}

// ---------------------------- 生命周期命令 ---------------------------- //

async function cmdInit(ctx) {
  const provider = selectProvider(ctx);
  const detected = await provider.detect();
  const next = [];
  if (detected.runner === "missing") next.push(`安装 CLI：leo-gpu-cloud install-cli --provider ${provider.id}`);
  else if (detected.runner === "uv") next.push("可选：install-cli 让 rcc 全局可用，之后更快");
  const loginItem = (detected.items || []).find((i) => i.name.includes("登录"));
  if (loginItem && !loginItem.ok) next.push("登录：leo-gpu-cloud login");
  const sessionItem = (detected.items || []).find((i) => i.name === "控制台会话");
  if (sessionItem && sessionItem.degraded) next.push("可选：cookies --refresh（只为任意权重部署）");
  next.push("查看可用资源：leo-gpu-cloud catalog");
  emit({
    ok: detected.ok,
    provider: provider.id,
    stateDir: stateDir(),
    detection: detected,
    next,
  }, { json: ctx.json });
  return detected.ok ? EXIT.ok : EXIT.needsSetup;
}

async function cmdDoctor(ctx) {
  const provider = selectProvider(ctx);
  const detected = await provider.detect();
  emit({ ok: detected.ok, provider: provider.id, stateDir: stateDir(), credits: detected.credits, items: detected.items }, { json: ctx.json });
  return detected.ok ? EXIT.ok : EXIT.fail;
}

async function cmdInstallCli(ctx) {
  const provider = selectProvider(ctx);
  const method = ctx.flags.method || "uv";
  if (ctx.flags.uninstall) {
    const removed = await provider.uninstallCli({ method });
    if (!removed.ok) return fail(new Error(`卸载失败：${(removed.stderr || removed.stdout || "").slice(-400)}`), ctx);
    emit({ ok: true, provider: provider.id, uninstalled: removed.method, command: removed.command.join(" ") }, { json: ctx.json });
    return EXIT.ok;
  }
  const result = await provider.installCli({ method });
  if (!result.ok) {
    emit({ ok: false, method: result.method, command: (result.command || []).join(" "), stdout: (result.stdout || "").slice(-800), stderr: (result.stderr || "").slice(-800) }, { json: ctx.json });
    return EXIT.fail;
  }
  emit({
    ok: true,
    provider: provider.id,
    method: result.method,
    command: (result.command || []).join(" "),
    installed: result.installed,
    binary: result.binary,
    note: result.installed ? "已装好，之后不再走临时环境" : "安装完成但 PATH 里还没找到，请重开终端",
  }, { json: ctx.json });
  return EXIT.ok;
}

async function cmdLogin(ctx) {
  const provider = selectProvider(ctx);
  const result = await provider.login({
    start: Boolean(ctx.flags.start),
    noBrowser: Boolean(ctx.flags["no-browser"]),
    site: ctx.flags.site === "global" ? "global" : "china",
    account: ctx.flags.account,
  });
  if (result.verificationUrl) {
    emit({ ok: true, verificationUrl: result.verificationUrl, next: "在浏览器打开并批准，然后运行 login 完成" }, { json: ctx.json });
    return EXIT.ok;
  }
  emit({ ok: true, login: result.login }, { json: ctx.json });
  return EXIT.ok;
}

async function cmdStatus(ctx) {
  const provider = selectProvider(ctx);
  emit({ ok: true, provider: provider.id, ...(await provider.status()) }, { json: ctx.json });
  return EXIT.ok;
}

async function cmdCatalog(ctx) {
  const provider = selectProvider(ctx);
  emit({ ok: true, provider: provider.id, ...(await provider.catalog({ kind: ctx.flags.kind, search: ctx.flags.search })) }, { json: ctx.json });
  return EXIT.ok;
}

async function cmdCapabilities(ctx) {
  const provider = selectProvider(ctx);
  const local = { provider: provider.id, label: provider.label, capabilities: provider.capabilities, limits: provider.limits, images: provider.images };
  if (!ctx.flags.server) {
    emit({ ok: true, ...local }, { json: ctx.json });
    return EXIT.ok;
  }
  const report = provider.capabilitiesReport ? await provider.capabilitiesReport() : { capabilities: null };
  emit({ ok: true, ...local, server: report.capabilities }, { json: ctx.json });
  return EXIT.ok;
}

/**
 * lantern-path —— 记录/查看 leo-lantern CLI 的位置。
 *
 * 控制台写操作依赖它。找不到时不在代码里猜，而是让用户给出路径并存进
 * config.json，之后所有命令复用。
 */
async function cmdLanternPath(ctx) {
  const target = ctx.flags.set;
  if (!target) {
    const found = findLantern();
    emit({
      ok: Boolean(found),
      configured: cfg.loadConfig().lanternPath || null,
      detected: found,
      hint: found
        ? null
        : "请先定位 leo-lantern 的 scripts/cli/index.mjs（在 agent 的 skills 目录下搜索），" +
          "再运行 lantern-path --set <路径> 记录到 config.json",
    }, { json: ctx.json });
    return found ? EXIT.ok : EXIT.fail;
  }
  const fs = await import("node:fs");
  const path = await import("node:path");
  const resolved = path.resolve(target.replace(/^~(?=$|\/)/, process.env.HOME || ""));
  if (!fs.existsSync(resolved)) {
    return fail(new Error(`路径不存在：${resolved}`), ctx);
  }
  cfg.updateConfig({ lanternPath: resolved });
  emit({ ok: true, savedTo: cfg.configFile(), lanternPath: resolved }, { json: ctx.json });
  return EXIT.ok;
}

async function cmdCookies(ctx) {
  const provider = selectProvider(ctx);
  if (typeof provider.cookiesFile !== "function") {
    return fail(new Error(`provider ${provider.id} 不使用浏览器会话`), ctx);
  }
  if (!ctx.flags.refresh) {
    emit({ ok: true, provider: provider.id, ...provider.sessionStatus() }, { json: ctx.json });
    return EXIT.ok;
  }
  const { spawn } = await import("node:child_process");
  const fs = await import("node:fs");
  const lantern = findLantern();
  if (!lantern) {
    return fail(
      new Error(
        `没找到 leo-lantern CLI。控制台会话必须从已登录的 Chrome 导出：\n` +
          `  1) 安装 leo-lantern，然后运行 lantern-path --set <它的 scripts/cli/index.mjs>\n` +
          `  2) 或手动导出 cookie 到 ${provider.cookiesFile()}，格式 {"cookie_header": "name=value; ..."}`,
      ),
      ctx,
    );
  }
  const url = `${provider.siteBase(ctx.site)}/radeon/`;
  const target = provider.cookiesFile();
  fs.mkdirSync(target.replace(/\/[^/]+$/, ""), { recursive: true });
  const code = await new Promise((resolve) => {
    const child = spawn("node", [lantern, "cookies", "--url", url, "--format=json", "--out", target], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stdout.on("data", () => {});
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("close", (c) => {
      if (c !== 0) process.stderr.write(stderr.slice(-600) + "\n");
      resolve(c);
    });
  });
  if (code !== 0) return EXIT.fail;
  const fresh = provider.sessionStatus();
  emit({ ok: fresh.session, provider: provider.id, savedTo: target, session: fresh.session }, { json: ctx.json });
  return fresh.session ? EXIT.ok : EXIT.fail;
}

async function cmdUp(ctx) {
  const provider = selectProvider(ctx);
  const result = await provider.up({
    env: ctx.flags.env,
    podType: ctx.flags["pod-type"],
    resourceTemplate: ctx.flags["resource-template"],
    usePvc: Boolean(ctx.flags["use-pvc"]),
    noSsh: Boolean(ctx.flags["no-ssh"]),
    noWait: Boolean(ctx.flags["no-wait"]),
    idempotencyKey: ctx.flags["idempotency-key"],
  });
  emit({ ok: true, provider: provider.id, ...result, note: "按小时计费：任务结束跑 finish 自动销毁。" }, { json: ctx.json });
  return EXIT.ok;
}

async function cmdDown(ctx) {
  const provider = selectProvider(ctx);
  if (!ctx.flags.confirm) {
    const lease = (await provider.finish({ success: false })).lease || null;
    emit({
      ok: false,
      provider: provider.id,
      lease,
      hint: "销毁会立即停���计费，但临时工作区数据会删除（只有持久化 /workspace 保留）。确认请加 --confirm。",
    }, { json: ctx.json });
    return EXIT.usage;
  }
  emit({ ok: true, provider: provider.id, ...(await provider.down()) }, { json: ctx.json });
  return EXIT.ok;
}

/**
 * finish —— 任务收尾。**默认只报告并询问，不销毁。**
 *
 * 原因：实例第一小时是开机即预付，销毁与否都已扣费；而误销毁会丢任务和数据。
 * 只有 `--yes` 才真正执行销毁。
 */
async function cmdFinish(ctx) {
  const provider = selectProvider(ctx);
  const decision = await provider.finish({
    success: !ctx.flags.failed,
    keep: Boolean(ctx.flags.keep),
    maxHours: ctx.flags["max-hours"],
    autoConfirm: Boolean(ctx.flags.yes),
  });
  const elapsed = decision.cost ? `${decision.cost.hours}h · ~${decision.cost.credits}` : null;

  if (decision.action === "confirm" && !ctx.json) {
    // 人类模式：把选择摆出来，不擅自执行
    process.stdout.write(`${decision.reason}\n\n`);
    process.stdout.write(`${decision.question}\n\n`);
    for (const option of decision.options || []) {
      process.stdout.write(`  ${option.label.padEnd(8)} ${option.command.padEnd(24)} ${option.effect}\n`);
    }
    return EXIT.ok;
  }

  const ok = decision.action !== "destroy-failed";
  emit(
    {
      ok,
      provider: provider.id,
      decision: decision.action,
      reason: decision.reason,
      elapsed,
      ...(decision.remainingMinutes !== undefined ? { remainingMinutes: decision.remainingMinutes } : {}),
      ...(decision.question ? { question: decision.question } : {}),
      ...(decision.options ? { options: decision.options } : {}),
      ...(decision.destroyed ? { destroyed: decision.destroyed } : {}),
      ...(decision.error ? { error: decision.error } : {}),
      ...(decision.action === "destroy" || decision.action === "destroy-failed" ? {} : { next: decision.command || null }),
    },
    { json: ctx.json },
  );
  return ok ? EXIT.ok : EXIT.fail;
}

async function cmdSshKey(ctx) {
  const provider = selectProvider(ctx);
  const action = ctx.positional[0] || "info";

  if (action === "info") {
    const info = await provider.sshKeyInfo();
    const remote = await provider.listSshKeys();
    emit({ ok: true, provider: provider.id, local: info, remote: remote.keys }, { json: ctx.json });
    return EXIT.ok;
  }
  if (action === "create") {
    const result = await provider.createSshKey({ force: Boolean(ctx.flags.force) });
    emit({ ok: true, provider: provider.id, created: result.created, privateKey: result.privateKey,
           fingerprint: result.fingerprint, publicKey: result.publicKeyContent }, { json: ctx.json });
    return EXIT.ok;
  }
  if (action === "upload") {
    const info = await provider.createSshKey({ force: false }).catch(() => provider.sshKeyInfo());
    const result = await provider.addSshKey({ identityFile: info.privateKey || info.privateKey });
    emit({ ok: true, provider: provider.id, uploaded: result }, { json: ctx.json });
    return EXIT.ok;
  }
  if (action === "remove") {
    if (!ctx.flags.all && !ctx.flags.id && !ctx.flags.fingerprint) {
      return fail(new Error("用法：ssh-key remove --all | --id <id> | --fingerprint <SHA256:...>"), ctx);
    }
    const result = await provider.removeSshKey({ all: Boolean(ctx.flags.all), id: ctx.flags.id, fingerprint: ctx.flags.fingerprint });
    emit({ ok: true, provider: provider.id, ...result }, { json: ctx.json });
    return EXIT.ok;
  }
  return fail(new Error(`未知子命令 ${action}；可用 info / create / upload / remove`), ctx);
}

async function cmdAddKey(ctx) {
  const provider = selectProvider(ctx);
  if (typeof provider.addSshKey !== "function") {
    return fail(new Error(`provider ${provider.id} 不需要 SSH 公钥`), ctx);
  }
  const result = await provider.addSshKey({ identityFile: ctx.flags["identity-file"] });
  emit({ ok: true, provider: provider.id, ...result }, { json: ctx.json });
  return EXIT.ok;
}

async function cmdSsh(ctx) {
  const provider = selectProvider(ctx);
  emit({ ok: true, provider: provider.id, ssh: (await provider.ssh()).command }, { json: ctx.json });
  return EXIT.ok;
}

async function cmdExec(ctx) {
  const provider = selectProvider(ctx);
  const command = ctx.positional.join(" ");
  const result = await provider.exec(command, { timeoutMs: (ctx.flags.timeout || 300) * 1000 });
  // 人类模式直接打远端输出；JSON 模式才把内容放进结构体，避免重复
  if (ctx.json) {
    emit({ ok: result.code === 0, provider: provider.id, stdout: result.stdout.slice(0, ctx.maxChars), stderr: result.stderr.slice(0, ctx.maxChars) }, { json: true });
  } else {
    if (result.stdout) process.stdout.write(result.stdout.endsWith("\n") ? result.stdout : result.stdout + "\n");
    if (result.code !== 0 && result.stderr) process.stderr.write(result.stderr);
  }
  return result.code === 0 ? EXIT.ok : EXIT.fail;
}

async function cmdCp(ctx) {
  const provider = selectProvider(ctx);
  const [src, dst] = ctx.positional;
  emit({ ok: true, provider: provider.id, ...(await provider.cp(src, dst, { recursive: Boolean(ctx.flags.recursive) })) }, { json: ctx.json });
  return EXIT.ok;
}

async function cmdServeList(ctx) {
  const provider = selectProvider(ctx);
  emit({ ok: true, provider: provider.id, ...(await provider.serveList()) }, { json: ctx.json });
  return EXIT.ok;
}

async function cmdServe(ctx) {
  const provider = selectProvider(ctx);
  const model = ctx.positional[0];
  emit({ ok: true, provider: provider.id, ...(await provider.serve(model, { podType: ctx.flags["pod-type"], resourceTemplate: ctx.flags["resource-template"] })) }, { json: ctx.json });
  return EXIT.ok;
}

async function cmdDeploy(ctx) {
  const provider = selectProvider(ctx);
  const hfModel = ctx.flags["model-name"] || ctx.positional[0];
  if (!hfModel) return fail(new Error("用法：deploy Qwen/Qwen3-8B [--source modelscope] [--name Qwen3-8B]"), ctx);
  const servedName = ctx.flags.name || hfModel.split("/").pop();
  const modelSource = ctx.flags.source || "huggingface";
  if (ctx.flags["dry-run"]) {
    const command =
      ctx.flags["start-command"] ||
      `vllm serve ${hfModel} --host 0.0.0.0 --port 8000 --served-model-name ${servedName} --dtype bfloat16 --gpu-memory-utilization 0.85 --max-model-len 8192`;
    emit({
      ok: true,
      provider: provider.id,
      dryRun: true,
      requiresBrowserSession: Boolean(provider.capabilities.requiresBrowserSession),
      session: typeof provider.sessionStatus === "function" ? provider.sessionStatus() : null,
      request: {
        api_model: servedName,
        model_source: modelSource,
        start_command: command,
        pod_type: ctx.flags["pod-type"] || "(自动选第一个可用资源池)",
        resource_template: ctx.flags["resource-template"] || "(自动选第一个可用规格)",
      },
    }, { json: ctx.json });
    return EXIT.ok;
  }
  emit({
    ok: true,
    provider: provider.id,
    ...(await provider.deploy(hfModel, {
      servedName,
      modelSource,
      podType: ctx.flags["pod-type"],
      resourceTemplate: ctx.flags["resource-template"],
      startCommand: ctx.flags["start-command"],
    })),
    note: "首次启动要下载权重，可能几分钟。用 wait 跟踪。",
  }, { json: ctx.json });
  return EXIT.ok;
}

async function cmdWait(ctx) {
  const provider = selectProvider(ctx);
  const result = await provider.wait({
    timeoutMs: (ctx.flags.timeout || 900) * 1000,
    intervalMs: (ctx.flags.interval || 5) * 1000,
    onTick: ctx.json ? null : (s) => process.stderr.write(`\r${s.status || "…"} ${s.message || ""}          `),
  });
  if (!ctx.json) process.stderr.write("\n");
  emit({ ok: true, provider: provider.id, ...result }, { json: ctx.json });
  return EXIT.ok;
}

async function cmdCredentials(ctx) {
  const provider = selectProvider(ctx);
  emit({ ok: true, provider: provider.id, ...(await provider.credentials({ outputFile: ctx.flags.out })) }, { json: ctx.json });
  return EXIT.ok;
}

async function cmdProbe(ctx) {
  const provider = selectProvider(ctx);
  const result = await provider.probe({ baseUrl: ctx.flags["base-url"], apiKey: ctx.flags["api-key"], model: ctx.flags.model });
  emit({ ok: Boolean(result.completionOk), provider: provider.id, probe: result }, { json: ctx.json });
  return result.completionOk ? EXIT.ok : EXIT.fail;
}

async function cmdChat(ctx) {
  const provider = selectProvider(ctx);
  const text = ctx.positional.join(" ");
  if (!text) return fail(new Error("用法：chat \"你好\" [--stream] [--system S] [--model M]"), ctx);
  const messages = [];
  if (ctx.flags.system) messages.push({ role: "system", content: ctx.flags.system });
  messages.push({ role: "user", content: text });
  const stream = Boolean(ctx.flags.stream);
  const result = await provider.chat({
    messages,
    temperature: ctx.flags.temperature ?? null,
    maxTokens: ctx.flags["max-tokens"] ?? null,
    baseUrl: ctx.flags["base-url"],
    apiKey: ctx.flags["api-key"],
    model: ctx.flags.model,
    stream,
    // 流式时边收边打，JSON 模式不打印以免破坏输出
    onChunk: stream && !ctx.json ? (piece) => process.stdout.write(piece) : null,
  });
  if (stream && !ctx.json) process.stdout.write("\n");
  emit({ ok: true, provider: provider.id, text: result.text, usage: result.usage || {}, endpoint: result.endpoint }, { json: ctx.json });
  return EXIT.ok;
}

async function cmdLogs(ctx) {
  const provider = selectProvider(ctx);
  if (typeof provider.logs !== "function") {
    return fail(new Error(`provider ${provider.id} 未实现 logs()`), ctx);
  }
  const result = await provider.logs({ maxChars: ctx.maxChars });
  if (!ctx.json && result.logs) process.stdout.write(result.logs + "\n");
  emit({ ok: true, provider: provider.id, kind: result.kind, instanceId: result.instanceId, logs: result.logs }, { json: ctx.json });
  return EXIT.ok;
}

async function cmdModels(ctx) {
  const provider = selectProvider(ctx);
  emit({ ok: true, provider: provider.id, ...(await provider.models({ baseUrl: ctx.flags["base-url"], apiKey: ctx.flags["api-key"], model: ctx.flags.model })) }, { json: ctx.json });
  return EXIT.ok;
}

async function cmdConfig(ctx) {
  const provider = selectProvider(ctx);
  if (!ctx.flags.set) {
    emit({
      ok: true,
      configFile: cfg.configFile(),
      defaultProvider: cfg.getDefaultProviderId(provider.id),
      providerDefaults: cfg.getProviderDefaults(provider.id),
    }, { json: ctx.json });
    return EXIT.ok;
  }
  const patch = {};
  if (ctx.flags.env) patch.env = ctx.flags.env;
  if (ctx.flags["pod-type"]) patch.podType = ctx.flags["pod-type"];
  if (ctx.flags["resource-template"]) patch.resourceTemplate = ctx.flags["resource-template"];
  cfg.setProviderDefaults(provider.id, patch);
  emit({ ok: true, provider: provider.id, providerDefaults: cfg.getProviderDefaults(provider.id) }, { json: ctx.json });
  return EXIT.ok;
}

// ---------------------------- 主入口 ---------------------------- //

const ROUTES = {
  providers: cmdProviders,
  use: cmdUse,
  route: cmdRoute,
  init: cmdInit,
  doctor: cmdDoctor,
  "install-cli": cmdInstallCli,
  login: cmdLogin,
  status: cmdStatus,
  catalog: cmdCatalog,
  capabilities: cmdCapabilities,
  cookies: cmdCookies,
  "lantern-path": cmdLanternPath,
  up: cmdUp,
  down: cmdDown,
  finish: cmdFinish,
  "add-key": cmdAddKey,
  "ssh-key": cmdSshKey,
  ssh: cmdSsh,
  exec: cmdExec,
  cp: cmdCp,
  "serve-list": cmdServeList,
  serve: cmdServe,
  deploy: cmdDeploy,
  wait: cmdWait,
  credentials: cmdCredentials,
  logs: cmdLogs,
  probe: cmdProbe,
  chat: cmdChat,
  models: cmdModels,
  config: cmdConfig,
};

const HELP = {
  providers: "列出已注册的 GPU 云 provider 及其能力",
  use: "切换默认 provider：use radeon",
  route: "按诉求选型：route --arbitrary-weights --cheapest",
  init: "环境就绪度 + 下一步（先跑这个）",
  doctor: "完整体检：执行层 / 登录 / 会话 / 积分",
  "install-cli": "安装官方 CLI（需用户同意；默认 uv tool install；--uninstall 卸载）",
  login: "登录（--start 只取授权链接）",
  status: "账号、余额与当前实例",
  catalog: "可用镜像 / 资源池 / 规格",
  capabilities: "本平台能力与限制（--server 附带服务端能力）",
  cookies: "浏览器会话状态（--refresh 从 Chrome 导出）",
  "lantern-path": "记录 leo-lantern CLI 位置（控制台写操作需要）",
  up: "启动实例（--env / --pod-type / --resource-template）",
  down: "销毁实例停止计费（必须 --confirm）",
  finish: "任务收尾：报告状态并询问是否销毁（--yes 才真销毁；--keep 明确保留）",
  "add-key": "登记 SSH 公钥（Notebook 必需，且必须在启动前）",
  "ssh-key": "专属密钥管理：info / create / upload / remove --all",
  ssh: "打印 SSH 连接命令",
  exec: "在实例上执行命令：exec \"rocm-smi\"",
  cp: "本地与实例间拷贝：cp ./x instance:/workspace/",
  "serve-list": "审核目录里可一键部署的模型",
  serve: "部署审核目录模型：serve <model>",
  deploy: "部署任意 HF/ModelScope 权重：deploy Qwen/Qwen3-8B",
  wait: "轮询到就绪并落盘端点凭证",
  credentials: "拉取端点凭证（0600 落盘，不打印密钥）",
  logs: "查看当前实例日志（部署失败原因在这里）",
  probe: "探活端点",
  chat: "调用模型：chat \"你好\"",
  models: "列出端点上的模型",
  config: "查看 / 写入 provider 默认参数",
};

function helpText() {
  const width = Math.max(...Object.keys(HELP).map((k) => k.length));
  const lines = [
    "leo-gpu-cloud —— 多云 GPU 算力路由中枢（独立运行，不依赖网关）",
    "",
    "用法： leo-gpu-cloud <命令> [选项] [位置参数]",
    "",
    "命令：",
    ...Object.entries(HELP).map(([k, v]) => `  ${k.padEnd(width)}  ${v}`),
    "",
    `已注册 provider： ${registry.ids().join(", ")}`,
    "",
    "全局选项： --provider <id>  --json  --site cn|global  --max-chars N  --timeout 秒",
    "",
    "示例：",
    "  leo-gpu-cloud init",
    "  leo-gpu-cloud route --arbitrary-weights",
    "  leo-gpu-cloud up --env 'vLLM · Stable' --use-pvc",
    "  leo-gpu-cloud deploy Qwen/Qwen3-8B --source modelscope --dry-run",
    "  leo-gpu-cloud wait && leo-gpu-cloud chat \"用一句话介绍 ROCm\"",
    "  leo-gpu-cloud finish",
  ];
  return lines.join("\n");
}

async function main(argv) {
  const ctx = new Command(argv);
  ctx.stateDir = stateDir();
  const name = ctx.commandName;
  if (!name || name === "help" || ctx.flags.help) {
    process.stdout.write(helpText() + "\n");
    return EXIT.ok;
  }
  const handler = ROUTES[name];
  if (!handler) {
    process.stderr.write(`未知命令：${name}\n\n${helpText()}\n`);
    return EXIT.usage;
  }
  try {
    return await handler(ctx);
  } catch (err) {
    return fail(err, ctx);
  }
}

main(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((err) => {
    process.stderr.write(`未处理的错误：${err?.stack || err}\n`);
    process.exit(EXIT.fail);
  });
