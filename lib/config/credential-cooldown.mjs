import { isDeterministicQuotaError } from "../upstream-retry.mjs";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const RULES = Object.freeze({
  auth: { firstMs: 15 * MINUTE, capMs: 6 * HOUR, grow: true },
  quota: { firstMs: 6 * HOUR, capMs: 6 * HOUR, grow: false },
  rate_limit: { firstMs: MINUTE, capMs: HOUR, grow: false },
  transient: { firstMs: 30 * 1000, capMs: 5 * MINUTE, grow: true },
});

export function cooldownMs(reason, failureCount, retryAfterMs = null) {
  const rule = RULES[reason];
  if (!rule) throw new TypeError(`Unknown credential failure reason: ${reason}`);
  const count = Math.max(1, Number(failureCount) || 1);
  let delay = rule.grow ? rule.firstMs * (2 ** (count - 1)) : rule.firstMs;
  if (reason === "rate_limit" && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    delay = retryAfterMs;
  }
  return Math.min(rule.capMs, delay);
}

export function parseRetryAfter(header, nowMs) {
  if (header == null || String(header).trim() === "") {
    return { present: false, usable: false, delayMs: null };
  }
  const text = String(header).trim();
  const seconds = /^\d+$/.test(text) ? Number(text) * 1000 : Number.NaN;
  const delayMs = Number.isFinite(seconds) ? seconds : Date.parse(text) - nowMs;
  if (!Number.isFinite(delayMs)) {
    return { present: true, usable: false, delayMs: null };
  }
  return { present: true, usable: delayMs > 0, delayMs };
}

export async function classifyCredentialOutcome({
  response = null,
  error = null,
  parentAborted = false,
  nowMs,
} = {}) {
  if (parentAborted) return { kind: "stop" };
  if (error) {
    if (error.name === "AbortError") return { kind: "switch" };
    return { kind: "mark", reason: "transient" };
  }

  const status = Number(response?.status || 0);
  if (status >= 200 && status < 300) return { kind: "clear" };
  if (status === 401 || status === 403) return { kind: "mark", reason: "auth" };
  if (status === 429) {
    let quota = false;
    try {
      quota = isDeterministicQuotaError(await response.clone().text());
    } catch {
      quota = false;
    }
    if (quota) return { kind: "mark", reason: "quota" };
    const parsed = parseRetryAfter(response.headers?.get?.("retry-after"), nowMs);
    if (!parsed.present) return { kind: "mark", reason: "rate_limit" };
    if (!parsed.usable) return { kind: "switch" };
    return { kind: "mark", reason: "rate_limit", retryAfterMs: parsed.delayMs };
  }
  if (status >= 500 && status <= 599) return { kind: "mark", reason: "transient" };
  return { kind: "return" };
}