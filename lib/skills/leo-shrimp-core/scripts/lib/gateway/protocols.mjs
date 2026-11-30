/**
 * Protocol matrix. Every route is (client protocol -> upstream protocol), and
 * Anthropic Messages is the pivot: inbound is normalized to it, then converted
 * to whatever the endpoint speaks. One table, so adding a fourth protocol means
 * adding rows here rather than hunting for conditionals in route handlers.
 */
export const PROTOCOLS = Object.freeze(["anthropic", "chat", "responses"]);

export function wireProtocolOf(endpoint) {
  const type = String(endpoint?.type || "anthropic");
  if (type === "openai-chat" || type === "workbuddy") return "chat";
  if (type === "openai-responses" || type === "codex-subscription") return "responses";
  return "anthropic";
}

/** Client protocol implied by the endpoint a client's traffic actually hits. */
export function clientProtocolOf(clientConfig) {
  const explicit = String(clientConfig?.protocol || "").toLowerCase();
  if (explicit === "openai") return "chat";
  if (explicit === "openai-responses" || explicit === "responses") return "responses";
  if (protocolAlias(explicit)) return protocolAlias(explicit);
  return "anthropic";
}

function protocolAlias(value) {
  if (value === "openai-chat" || value === "chat-completions") return "chat";
  if (value === "messages" || value === "anthropic-messages") return "anthropic";
  return null;
}
