/**
 * 调用已部署的模型服务端点。
 *
 * 端点就是 vLLM 直出的 OpenAI 兼容接口，所以只用 Node 内置 fetch，
 * 不引入 openai SDK —— 少一个依赖，也少一层可能过期的封装。
 *
 * 凭证优先级：
 *   1. 命令行显式 --base-url / --api-key / --model
 *   2. endpoints.json（credentials 或 wait 落盘）
 */

import { readJson } from "./paths.mjs";

export class EndpointError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = "EndpointError";
    Object.assign(this, options);
  }
}

export function resolveEndpoint({ baseUrl = null, apiKey = null, model = null, file = null } = {}) {
  const saved = file ? readJson(file, {}) : {};
  const resolved = {
    baseUrl: String(baseUrl || saved.api_base_url || saved.base_url || "").replace(/\/+$/, ""),
    apiKey: apiKey || saved.api_key || "",
    // rcc 的 credentials 文件用 model；控制台 wait 落盘用 api_model。两种都要认。
    model: model || saved.api_model || saved.model || "",
    instanceId: saved.instance_id || null,
  };
  const missing = ["baseUrl", "apiKey", "model"].filter((k) => !resolved[k]);
  if (missing.length) {
    throw new EndpointError(
      `缺少端点${missing.join(" / ")}。先运行 \`credentials\` 拉取，或显式传 --base-url --api-key --model。`,
    );
  }
  return resolved;
}

/** 端点可能带或不带 /v1，vLLM 的接口都在 /v1 下 */
function joinPath(baseUrl, apiPath) {
  const base = baseUrl.replace(/\/+$/, "");
  if (/\/v1$/.test(base)) return `${base}${apiPath}`;
  return `${base}/v1${apiPath}`;
}

export async function requestJson(baseUrl, apiKey, apiPath, { body = null, method = null, timeoutMs = 300_000 } = {}) {
  const url = joinPath(baseUrl, apiPath);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: method || (body ? "POST" : "GET"),
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${apiKey}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    if (res.status === 403) {
      throw new EndpointError(
        `端点 403：API Key 不对，或实例当前没有在提供模型服务。详情：${text.slice(0, 500)}`,
      );
    }
    if (res.status === 502) {
      throw new EndpointError("端点 502：vLLM 还没开始接受连接，稍等再试或用 logs 查看。");
    }
    if (!res.ok) {
      throw new EndpointError(`${url} 返回 HTTP ${res.status}：${text.slice(0, 500)}`);
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new EndpointError(`${url} 返回的不是 JSON：${text.slice(0, 300)}`);
    }
  } catch (err) {
    if (err instanceof EndpointError) throw err;
    if (err?.name === "AbortError") throw new EndpointError(`${url} 超时（${Math.round(timeoutMs / 1000)}s）`);
    throw new EndpointError(`${url} 网络失败：${err.message}`);
  } finally {
    clearTimeout(timer);
  }
}

export const listModels = (baseUrl, apiKey) => requestJson(baseUrl, apiKey, "/models");

export function chat(baseUrl, apiKey, model, messages, { temperature = null, maxTokens = null, extra = null } = {}) {
  const body = { model, messages };
  if (temperature !== null) body.temperature = temperature;
  if (maxTokens !== null) body.max_tokens = maxTokens;
  if (extra) Object.assign(body, extra);
  return requestJson(baseUrl, apiKey, "/chat/completions", { body });
}

/** 流式对话，逐块 yield 文本增量（vLLM 的 SSE 格式） */
export async function* chatStream(baseUrl, apiKey, model, messages, { maxTokens = null } = {}) {
  const url = joinPath(baseUrl, "/chat/completions");
  const body = { model, messages, stream: true };
  if (maxTokens !== null) body.max_tokens = maxTokens;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      Accept: "text/event-stream",
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new EndpointError(`流式请求失败 HTTP ${res.status}: ${(await res.text()).slice(0, 400)}`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const raw of lines) {
      const line = raw.trim();
      if (!line.startsWith("data:")) continue;
      const chunk = line.slice(5).trim();
      if (chunk === "[DONE]") return;
      if (!chunk) continue;
      let parsed;
      try {
        parsed = JSON.parse(chunk);
      } catch {
        continue;
      }
      for (const choice of parsed.choices || []) {
        const piece = choice?.delta?.content;
        if (piece) yield piece;
      }
    }
  }
}

export const completions = (baseUrl, apiKey, model, prompt, { maxTokens = 256 } = {}) =>
  requestJson(baseUrl, apiKey, "/completions", { body: { model, prompt, max_tokens: maxTokens } });

export const embeddings = (baseUrl, apiKey, model, input) =>
  requestJson(baseUrl, apiKey, "/embeddings", { body: { model, input } });

/** 最小可用性探针：先列模型，再发一次两个 token 的补全 */
export async function probe(baseUrl, apiKey, model = null) {
  const result = {};
  const models = await listModels(baseUrl, apiKey);
  const ids = (models.data || []).map((m) => m.id);
  result.models = ids;
  result.modelsOk = ids.length > 0;
  const target = model || ids[0] || null;
  if (!target) {
    result.completionOk = false;
    return result;
  }
  try {
    await chat(baseUrl, apiKey, target, [{ role: "user", content: "Reply OK" }], { maxTokens: 2 });
    result.completionOk = true;
  } catch (err) {
    result.completionOk = false;
    result.completionError = err.message;
  }
  result.model = target;
  return result;
}
