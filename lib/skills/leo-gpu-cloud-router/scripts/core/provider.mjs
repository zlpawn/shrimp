/**
 * Provider 契约 —— 所有 GPU 云平台适配器必须实现的接口。
 *
 * 设计目标：把"平台无关的编排"（租约、成本、自动销毁、OpenAI 调用）与
 * "平台特有的执行"（CLI / REST / 会话）彻底分开。router 只认这张表。
 *
 * 每个 provider 是一个对象：
 *
 * {
 *   id: "radeon",                       // 唯一标识，也是状态目录名
 *   label: "AMD Radeon Cloud",          // 展示名
 *   docs: "https://...",                // 官方文档
 *
 *   // —— 描述能力，供 router 做选型与降级判断（不要在里面写实现）——
 *   capabilities: {
 *     billing: "hourly" | "per-second" | "monthly",
 *     creditsPerGpuHour: number | null,
 *     singleInstancePerAccount: boolean,
 *     persistentWorkspace: boolean,
 *     deployReviewedModels: boolean,    // 平台审核目录
 *     deployArbitraryWeights: boolean,  // 任意 HF/ModelScope 权重
 *     sshExec: boolean,
 *     fileCopy: boolean,
 *     requiresBrowserSession: boolean,  // 是否有能力必须浏览器会话
 *   },
 *
 *   // —— 环境自检 ——
 *   detect():            Promise<{ ok, items[], runner, ... }>
 *   installCli(opts):    Promise<{ ok, method, command, installed }>
 *   uninstallCli(opts):  Promise<{ ok, method }>
 *
 *   // —— 账号 ——
 *   login(opts):         Promise<{ verificationUrl? }>
 *   status():            Promise<{ account?, instance?, errors? }>
 *   catalog(opts):       Promise<object>
 *
 *   // —— 实例生命周期 ——
 *   up(opts):            Promise<{ instance }>
 *   down():              Promise<{ destroyed }>
 *   finish(opts):        Promise<{ decision, reason, cost }>   // 由 provider 委托 core/lifecycle
 *   ssh():               Promise<{ command }>
 *   exec(command):       Promise<{ stdout, stderr, code }>
 *   cp(src, dst, opts):  Promise<object>
 *
 *   // —— 部署与调用 ——
 *   serveList():         Promise<{ models }>
 *   serve(model, opts):  Promise<object>
 *   deploy(hfModel, opts): Promise<object>
 *   wait(opts):          Promise<{ ready }>
 *   credentials(opts):   Promise<{ file }>
 *   probe():             Promise<object>
 *
 *   // —— 调用（多数平台共用 OpenAI 兼容协议，可复用 core/endpoint）——
 *   chat(opts):          Promise<{ text }>
 *   models():            Promise<object>
 * }
 *
 * 未实现的方法应显式抛出 CapabilityError，而不是静默返回空值 —— 让 router
 * 能给出"该平台不支���此能力"的准确提示。
 */

export class CapabilityError extends Error {
  constructor(message, { provider = null, capability = null } = {}) {
    super(message);
    this.name = "CapabilityError";
    this.provider = provider;
    this.capability = capability;
  }
}

/** 必写字段，缺一个就是坏 provider */
export const REQUIRED_FIELDS = ["id", "label", "capabilities"];

/** 能力表里必须给出的键，避免各 provider 各写一套 */
export const CAPABILITY_KEYS = [
  "billing",
  "creditsPerGpuHour",
  "singleInstancePerAccount",
  "persistentWorkspace",
  "deployReviewedModels",
  "deployArbitraryWeights",
  "sshExec",
  "fileCopy",
  "requiresBrowserSession",
];

/**
 * 校验一个 provider 是否符合契约。返回问题列表（空数组表示合格）。
 * router 启动时对每个已注册 provider 跑一次，坏掉的就地报告而不拖垮整体。
 */
export function validateProvider(provider) {
  const problems = [];
  for (const field of REQUIRED_FIELDS) {
    if (!provider || provider[field] === undefined) problems.push(`缺少 ${field}`);
  }
  if (!provider) return problems;
  const caps = provider.capabilities || {};
  for (const key of CAPABILITY_KEYS) {
    if (caps[key] === undefined) problems.push(`capabilities 缺少 ${key}`);
  }
  const methodNames = [
    "detect", "status", "catalog",
    "up", "down", "finish",
    "ssh", "exec", "cp",
    "serveList", "serve", "deploy", "wait", "credentials", "probe",
    "chat", "models",
  ];
  for (const name of methodNames) {
    if (typeof provider[name] !== "function") problems.push(`未实现方法 ${name}()`);
  }
  return problems;
}
