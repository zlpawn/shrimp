export function parseNvidiaSmiCsv(output = "") {
  const lines = String(output)
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const gpus = [];
  for (const line of lines) {
    const parts = line.split(",").map((p) => p.trim());
    if (parts.length < 3) continue;
    const totalMiB = Number.parseFloat(parts[2]);
    const usedMiB = Number.parseFloat(parts[1]);
    const utilPct = parts[3] !== undefined ? Number.parseFloat(parts[3]) : null;
    if (!Number.isFinite(totalMiB)) continue;
    gpus.push({
      name: parts[0],
      usedMiB: Number.isFinite(usedMiB) ? usedMiB : null,
      totalMiB,
      utilPct: Number.isFinite(utilPct) ? utilPct : null,
    });
  }
  return gpus;
}

export function recommendForVram(vramMiB, { platform = process.platform, arch = process.arch, systemRamGB = null } = {}) {
  if (platform === "darwin" && arch === "arm64") {
    const unified = Number(systemRamGB) || 0;
    return {
      tier: unified >= 32 ? "apple-32gb+" : unified >= 16 ? "apple-16gb" : "apple-8gb",
      suitable: true,
      summary: unified >= 16
        ? "Apple Silicon 统一内存可直接用于 Ollama、vllm-metal (MLX) 或 SGLang (MLX)"
        : "Apple Silicon 8 GB 内存建议优先 Ollama (Q4 3B–4B) 或轻量 MLX 模型",
      recommendedModels: unified >= 32
        ? ["qwen3.5:9b", "Qwen/Qwen2.5-7B-Instruct"]
        : ["qwen3.5:4b", "Qwen/Qwen2.5-3B-Instruct"],
      recommendedFlags: "",
    };
  }

  const mib = Number(vramMiB);
  if (!Number.isFinite(mib) || mib <= 0) {
    return {
      tier: "cpu-only",
      suitable: false,
      summary: "未检测到 NVIDIA GPU；vLLM/SGLang 需要 GPU，建议改用 Ollama (CPU/GGUF) 或云端算力 (leo-gpu-cloud-router)",
      recommendedModels: ["qwen2.5:1.5b", "qwen3.5:2b"],
      recommendedFlags: "",
    };
  }
  if (mib < 4000) {
    return {
      tier: "<4GB",
      suitable: false,
      summary: "显存不足 4 GB，不建议运行 vLLM/SGLang；建议 Ollama (GGUF 借用系统内存)",
      recommendedModels: ["qwen2.5:3b", "qwen3.5:4b"],
      recommendedFlags: "",
    };
  }
  if (mib <= 7500) {
    return {
      tier: "6GB",
      suitable: true,
      summary: "vLLM/SGLang 适合 0.5B–1.5B FP16 或 3B AWQ/GPTQ；跑 7B–9B 日常聊天建议切 Ollama (GGUF)",
      recommendedModels: [
        "Qwen/Qwen2.5-1.5B-Instruct",
        "Qwen/Qwen2.5-3B-Instruct-AWQ",
      ],
      recommendedFlags: "--max-model-len 2048 --gpu-memory-utilization 0.85 --enforce-eager",
    };
  }
  if (mib <= 15000) {
    return {
      tier: "8-12GB",
      suitable: true,
      summary: "适合 7B AWQ/GPTQ 4-bit 或 4B FP16 推理服务",
      recommendedModels: ["Qwen/Qwen2.5-7B-Instruct-AWQ", "Qwen/Qwen2.5-3B-Instruct"],
      recommendedFlags: "--max-model-len 4096 --gpu-memory-utilization 0.85",
    };
  }
  return {
    tier: "24GB+",
    suitable: true,
    summary: "适合 7B–14B FP16 或 32B AWQ 生产级服务",
    recommendedModels: ["Qwen/Qwen2.5-7B-Instruct", "Qwen/Qwen2.5-14B-Instruct-AWQ"],
    recommendedFlags: "--gpu-memory-utilization 0.90",
  };
}

export function checkModelFit(modelId = "", { totalVramMiB = 0, systemRamGB = 0, engine = "vllm" } = {}) {
  const mib = Number(totalVramMiB);
  const ram = Number(systemRamGB);
  const name = String(modelId || "");
  // Match both HF/ModelScope "...-35B-..." and Ollama "...:7b" tags.
  const paramMatch = name.match(/(?:^|[-_/:])(\d+(?:\.\d+)?)\s*b(?=$|[-_/.:])/i);
  if (!paramMatch || (!Number.isFinite(mib) && !Number.isFinite(ram))) {
    return { fit: "unknown", totalParamsB: paramMatch ? Number(paramMatch[1]) : null, estimatedMinGiB: null, reason: null };
  }
  const totalParamsB = Number(paramMatch[1]);
  const isMoe = /[-_]a\d+(?:\.\d+)?b(?=$|[-_/.:])/i.test(name);
  const isOllama = engine === "ollama";
  const is4Bit = isOllama || /(awq|gptq|int4|bnb-4bit|q4|4bit)/i.test(name);
  const is8Bit = !is4Bit && /(fp8|int8|q8|8bit)/i.test(name);
  const bytesPerParamGiB = is4Bit ? 0.65 : is8Bit ? 1.15 : 2.0;
  const estimatedMinGiB = Number((totalParamsB * bytesPerParamGiB + 1.2).toFixed(1));
  const vramGiB = Number((mib / 1024).toFixed(1));
  const moeNote = isMoe ? "（MoE 架构虽只激活部分参数，但全量权重仍需驻留显存/内存）" : "";

  if (isOllama) {
    const combinedBudgetGiB = Number((vramGiB + Math.max(ram - 4, 0) * 0.75).toFixed(1));
    if (estimatedMinGiB > combinedBudgetGiB) {
      return {
        fit: "unlikely",
        totalParamsB,
        estimatedMinGiB,
        vramGiB,
        systemRamGB: ram,
        reason: `${name} 在 Ollama (Q4) 下约需 ${estimatedMinGiB} GiB，超出当前显存+可用内存预算 (~${combinedBudgetGiB} GiB)${moeNote}`,
      };
    }
    if (estimatedMinGiB > vramGiB * 0.95) {
      return {
        fit: "offload",
        totalParamsB,
        estimatedMinGiB,
        vramGiB,
        systemRamGB: ram,
        reason: `${name} 约需 ${estimatedMinGiB} GiB，将通过 Ollama 部分卸载到系统内存运行（速度会慢于纯显存）`,
      };
    }
    return { fit: "good", totalParamsB, estimatedMinGiB, vramGiB, reason: null };
  }

  if (mib <= 0) {
    return {
      fit: "unlikely",
      totalParamsB,
      estimatedMinGiB,
      vramGiB: 0,
      reason: `${engine} 需要可用的 GPU 显存，当前未检测到独立 NVIDIA GPU`,
    };
  }
  if (estimatedMinGiB > vramGiB * 0.98) {
    return {
      fit: "unlikely",
      totalParamsB,
      estimatedMinGiB,
      vramGiB,
      reason: `${name} 约需至少 ${estimatedMinGiB} GiB 显存，超出当前 ${vramGiB} GiB${moeNote}`,
    };
  }
  if (estimatedMinGiB > vramGiB * 0.78) {
    return {
      fit: "tight",
      totalParamsB,
      estimatedMinGiB,
      vramGiB,
      reason: `${name} 约需 ${estimatedMinGiB} GiB，接近 ${vramGiB} GiB 上限，建议调小上下文并关闭 CUDA Graph${moeNote}`,
    };
  }
  return { fit: "good", totalParamsB, estimatedMinGiB, vramGiB, reason: null };
}

export function routeEngine({ platform = process.platform, arch = process.arch, vramMiB = 0, intent = "general" } = {}) {
  const goal = String(intent || "general").toLowerCase();
  const hasNvidia = Number(vramMiB) > 0;
  const isMacArm = platform === "darwin" && arch === "arm64";

  if (!hasNvidia && !isMacArm) {
    return {
      recommended: "ollama",
      alternatives: [],
      reason: "无 NVIDIA GPU 时仅 Ollama 支持纯 CPU/跨设备推理；若需高并发大参数请使用云端 GPU (leo-gpu-cloud-router)。",
    };
  }
  if (/(chat|gguf|desktop|easy|7b|8b|9b|offload|mac)/.test(goal) || (hasNvidia && Number(vramMiB) <= 7500 && /(chat|desktop|7b|8b|9b)/.test(goal))) {
    return {
      recommended: "ollama",
      alternatives: isMacArm ? ["vllm", "sglang"] : ["vllm", "sglang"],
      reason: "Ollama 原生跨平台、支持 GGUF 量化和内存卸载，适合桌面日常对话以及在 6 GB 显存下跑 7B–9B 模型。",
    };
  }
  if (/(agent|prefix|json|structured|multi-turn|radix|sglang)/.test(goal)) {
    return {
      recommended: "sglang",
      alternatives: ["vllm", "ollama"],
      reason: "SGLang 的 RadixAttention 前缀复用和结构化输出适合多轮 Agent、Tool Calling 与固定系统提示词复用。",
    };
  }
  if (/(vllm|throughput|batch|serving|benchmark|api|concurrency)/.test(goal)) {
    return {
      recommended: "vllm",
      alternatives: ["sglang", "ollama"],
      reason: "vLLM 生态与量化算子成熟（PagedAttention + Continuous Batching），适合标准 OpenAI 服务与高吞吐评测。",
    };
  }
  if (isMacArm) {
    return {
      recommended: "ollama",
      alternatives: ["vllm", "sglang"],
      reason: "macOS Apple Silicon 上 Ollama 安装体验最顺滑；需要 vLLM/SGLang 调度特性时可选 vllm-metal 或 SGLang MLX。",
    };
  }
  return {
    recommended: "ollama",
    alternatives: ["vllm", "sglang"],
    reason: Number(vramMiB) <= 7500
      ? "当前 6 GB 显存若偏日常使用推荐 Ollama（能跑更强的 4B–9B GGUF）；若要体验专业服务端/高并发选 vLLM 或 SGLang。"
      : "日常通用推荐 Ollama；追求生产级吞吐/前缀复用选 vLLM 或 SGLang。",
  };
}
