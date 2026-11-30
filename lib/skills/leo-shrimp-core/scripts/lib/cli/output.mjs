const SECRET_KEY_RE = /^(api[_-]?key|authorization|access_token|refresh_token|client_secret|password|secret|token)$/i;

export function redact(value, seen = new WeakSet()) {
  if (value == null || typeof value !== "object") return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redact(item, seen));
  const out = {};
  for (const [key, val] of Object.entries(value)) {
    if (SECRET_KEY_RE.test(key) && val != null && val !== "") {
      out[key] = typeof val === "string" && val.startsWith("env:") ? val : "***";
      continue;
    }
    out[key] = redact(val, seen);
  }
  return out;
}

export function successEnvelope({ command, data = {}, next = [], meta = {} } = {}) {
  return { ok: true, command: command || "", data, meta: { dry_run: false, ...meta }, next };
}

export function errorEnvelope({ command, error, meta = {} } = {}) {
  return {
    ok: false,
    command: command || "",
    error: {
      type: error?.type || "internal",
      code: error?.code || "internal_error",
      message: error?.message || "Unknown error",
      ...(error?.hint ? { hint: error.hint } : {}),
      ...(error?.fields?.length ? { fields: error.fields } : {}),
      ...(error?.details ? { details: error.details } : {}),
    },
    meta: { dry_run: false, ...meta },
  };
}

/** Pretty rendering for humans; JSON stays the default for agents. */
export function render(envelope, format = "json") {
  const safe = redact(envelope);
  if (format === "pretty") {
    const text = renderPretty(safe);
    if (text != null) return text;
  }
  return JSON.stringify(safe, null, 2);
}

function renderPretty(envelope) {
  if (!envelope.ok) {
    return [
      `ERROR ${envelope.command}`.trim(),
      `${envelope.error.type}/${envelope.error.code}: ${envelope.error.message}`,
      envelope.error.hint ? `hint: ${envelope.error.hint}` : "",
      envelope.error.fields?.length ? `fields: ${envelope.error.fields.join(", ")}` : "",
    ].filter(Boolean).join("\n");
  }
  if (envelope.command === "help") return renderHelp(envelope.data);
  const body = Object.keys(envelope.data || {}).length
    ? JSON.stringify(envelope.data, null, 2)
    : "";
  return [`ok ${envelope.command}`, body].filter(Boolean).join("\n");
}

function renderHelp({ usage, tips = [], groups = [] }) {
  const lines = ["leo-shrimp — standalone AI gateway CLI", "", `Usage: ${usage}`, ""];
  for (const tip of tips) lines.push(`- ${tip}`);
  lines.push("");
  for (const group of groups) {
    lines.push(String(group.name).toUpperCase());
    for (const command of group.commands) {
      const alias = command.aliases?.length ? `  (alias: ${command.aliases.join(", ")})` : "";
      lines.push(`  ${command.name.padEnd(28)} ${command.description}${alias}`);
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}
