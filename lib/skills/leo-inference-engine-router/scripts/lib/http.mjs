import http from "node:http";
import https from "node:https";

// Direct node:http / node:https request so HTTP_PROXY/HTTPS_PROXY never hijack localhost calls.
export function httpRequest(targetUrl, { method = "GET", headers = {}, body = null, timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const transport = parsed.protocol === "https:" ? https : http;
    const req = transport.request(
      parsed,
      { method, headers, timeout: timeoutMs },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    req.on("timeout", () => {
      req.destroy(new Error(`Request timeout after ${timeoutMs}ms: ${targetUrl}`));
    });
    req.on("error", reject);
    if (body !== null && body !== undefined) {
      req.write(typeof body === "string" ? body : JSON.stringify(body));
    }
    req.end();
  });
}

export async function probeOpenAiEndpoint(baseUrl, { healthPath = "/health", requestFn = httpRequest } = {}) {
  let healthy = false;
  let models = [];
  try {
    const h = await requestFn(`${baseUrl}${healthPath}`, { timeoutMs: 2500 });
    healthy = h.statusCode >= 200 && h.statusCode < 300;
  } catch {}
  if (healthy) {
    try {
      const m = await requestFn(`${baseUrl}/v1/models`, { timeoutMs: 3000 });
      if (m.statusCode === 200) {
        const parsed = JSON.parse(m.body);
        models = Array.isArray(parsed.data) ? parsed.data : [];
      }
    } catch {}
  }
  return { healthy, models };
}

export async function runSmokeTest(baseUrl, { model, prompt, maxTokens, healthPath = "/health" } = {}, requestFn = httpRequest) {
  const endpoint = await probeOpenAiEndpoint(baseUrl, { healthPath, requestFn });
  if (!endpoint.healthy) {
    return { ok: false, error: `Engine is not reachable at ${baseUrl}${healthPath}` };
  }
  const modelId = model || endpoint.models[0]?.id;
  if (!modelId) {
    return { ok: false, error: `No served/installed model returned by ${baseUrl}/v1/models` };
  }
  const t0 = Date.now();
  const payload = JSON.stringify({
    model: modelId,
    messages: [{ role: "user", content: prompt || "用两句话介绍一下你自己" }],
    max_tokens: Number(maxTokens) || 128,
  });
  const res = await requestFn(`${baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Content-Length": String(Buffer.byteLength(payload)),
    },
    body: payload,
    timeoutMs: 120000,
  });
  const elapsedSec = Math.max((Date.now() - t0) / 1000, 0.001);
  if (res.statusCode !== 200) {
    return { ok: false, error: `HTTP ${res.statusCode}: ${res.body.slice(0, 300)}` };
  }
  const json = JSON.parse(res.body);
  const content = json.choices?.[0]?.message?.content || "";
  const completionTokens = json.usage?.completion_tokens ?? null;
  const tokensPerSec = completionTokens ? Number((completionTokens / elapsedSec).toFixed(1)) : null;
  return {
    ok: true,
    model: modelId,
    content,
    completionTokens,
    elapsedSec: Number(elapsedSec.toFixed(2)),
    tokensPerSec,
  };
}
