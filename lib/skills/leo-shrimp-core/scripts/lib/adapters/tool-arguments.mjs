/**
 * OpenAI tool-call arguments are a JSON *string*, but real upstreams are messy:
 * GLM sends "", a bare scalar, or JSON truncated mid-stream. Anthropic clients
 * abort the turn when the concatenated `input_json_delta` payload does not parse,
 * so every tool_use block must carry a parseable object.
 *
 * Two entry points:
 *   normalizeToolArguments(raw)   -> object, for non-streaming tool_use.input
 *   normalizeArgumentsJson(raw)   -> JSON string, for input_json_delta
 */
export function normalizeToolArguments(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return {};

  const parsed = parseJson(text);
  if (parsed.ok) {
    if (isPlainObject(parsed.value)) return parsed.value;
    return { value: parsed.value };
  }
  return { raw: text };
}

export function normalizeArgumentsJson(raw) {
  return JSON.stringify(normalizeToolArguments(raw));
}

function isPlainObject(value) {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function parseJson(text) {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}
