/**
 * AMD Radeon Cloud 的能力声明 —— 平台事实集中在这里，不散落在实现里。
 *
 * router 用这份声明做选型、降级判断与成本估算；实现层（rcc.mjs / console.mjs）
 * 只负责执行。新增平台时照抄这个文件的结构即可。
 */

export const capabilities = {
  /** 计费粒度：按开始的小时向上取整 */
  billing: "hourly",
  /** 1 GPU = 1 积分/小时（官方积分文档） */
  creditsPerGpuHour: 1,
  /** 每账号同时只能有一个实例 */
  singleInstancePerAccount: true,
  /** 持久化 /workspace（临时工作区随实例删除） */
  persistentWorkspace: true,
  persistentWorkspaceSizes: ["25GB", "100GB"],
  /** 只能部署平台审核目录里的模型（rcc serve run） */
  deployReviewedModels: true,
  /** 任意 HF/ModelScope 权重要走控制台会话 */
  deployArbitraryWeights: true,
  /** SSH 可用，但只能密钥登录、不支持端口转发 */
  sshExec: true,
  sshPortForwarding: false,
  fileCopy: true,
  /** 只有任意权重部署与账号查询需要浏览器会话 */
  requiresBrowserSession: true,
  /** 浏览器会话缺失时可降级：启停/SSH/审核目录仍可用 */
  degradesWithoutBrowserSession: true,
  /** vLLM 必须绑 0.0.0.0:8000 才能被平台路由 */
  requiredServicePort: 8000,
  requiredServiceHost: "0.0.0.0",
  /** 空闲不会自动停机，过期靠平台超时回收或积分耗尽 */
  idleTimeout: false,
};

/** 平台限制，供 router 在路由前做可行性判断 */
export const limits = {
  /** 启动前必须销毁已有实例 */
  maxConcurrentInstances: 1,
  /** 销毁后只有持久化 /workspace 保留 */
  dataSurvivesDestroy: "persistent-workspace-only",
  /** 平台不提供密码换会话的接口 */
  passwordLoginForConsole: false,
  /** 中国站与全球站积分不互通 */
  creditsTransferableAcrossSites: false,
};

/** 稳定镜像（会原地更新，版本以实例内实测为准） */
export const images = [
  { id: "Base", summary: "ROCm 7.2.1 · Py3.12 · PyTorch 2.9.1 · vLLM 0.16.1", useFor: "通用开发" },
  { id: "PyTorch · Stable", summary: "ROCm 7.14.1 · PyTorch 2.12.0", useFor: "训练/微调/跑模型" },
  { id: "PyTorch · Latest", summary: "ROCm 10.1.0 · PyTorch 2.14.0", useFor: "要更新的特性" },
  { id: "vLLM · Stable", summary: "ROCm 7.2.3 · vLLM 0.33.0", useFor: "自己 vllm serve" },
  { id: "vLLM · Latest", summary: "ROCm 10.0.0 · vLLM 0.33.0", useFor: "试用新版 ROCm" },
  { id: "SGLang", summary: "ROCm 7.2.4 · SGLang 0.5.19", useFor: "用 SGLang 部署" },
  { id: "Unsloth · Fine-tuning", summary: "Unsloth 2026.7.2", useFor: "微调" },
  { id: "llama.cpp", summary: "llama.cpp b9766 + Unsloth", useFor: "GGUF 推理" },
  { id: "ComfyUI", summary: "ComfyUI 0.45.0", useFor: "图像/视频工作流" },
];

/** 自带 sshd 的镜像，SSH 配置失败时可建议切换 */
export const imagesWithSshd = [
  "Base",
  "PyTorch · Stable",
  "PyTorch · Latest",
  "vLLM · Stable",
  "vLLM · Latest",
  "SGLang",
  "ComfyUI",
];

/** 已知失败模式 → 处置建议，router 排错时直接引用 */
export const failureModes = [
  {
    match: "Each user can only have one active instance",
    cause: "账号已有实例",
    fix: "先 down --confirm 再启动",
  },
  {
    match: "No matching Node has enough free CPU, memory, and GPUs",
    cause: "资源池已满",
    fix: "换资源池 / 换更小规格 / 稍后重试",
  },
  {
    match: "Insufficient credits",
    cause: "积分不足",
    fix: "中国站：开发者积分 → 兑取算力 → 优惠码 → 控制台兑换",
  },
  { match: "not logged in", cause: "rcc 未登录", fix: "运行 login（设备码）" },
  { match: "HTTP 403", cause: "端点 Key 不对或实例未在服务", fix: "重新 credentials" },
  { match: "HTTP 502", cause: "vLLM 尚未接受连接", fix: "等待或用 logs 查看" },
];

export const sites = {
  cn: "https://developer.amd.com.cn",
  global: "https://radeon-global.anruicloud.com",
};

export const docs = {
  home: "https://amd-aim.github.io/radeon-cloud-docs/zh-cn/",
  cli: "https://amd-aim.github.io/radeon-cloud-docs/zh-cn/cli/overview/",
  install: "https://amd-aim.github.io/radeon-cloud-docs/zh-cn/cli/install/",
  api: "https://amd-aim.github.io/radeon-cloud-docs/zh-cn/api/overview/",
  credits: "https://amd-aim.github.io/radeon-cloud-docs/zh-cn/guides/credits/",
};
