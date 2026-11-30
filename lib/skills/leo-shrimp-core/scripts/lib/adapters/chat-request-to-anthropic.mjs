/**
 * OpenAI Chat Completions -> Anthropic Messages request.
 *
 * Anthropic Messages is the gateway's pivot format: every inbound protocol is
 * normalized to it, and only then converted to the endpoint's wire protocol.
 * Converse of `anthropic-request.mjs`.
 *
 * Chat messages already arrive in the order Anthropic wants (assistant
 * tool_calls followed by their role:"tool" answers), so conversion is a shape
 * change plus merging adjacent same-role turns — Anthropic rejects a user turn
 * that repeats the previous role only when the previous one is also a user turn
 * with text, and merging keeps that impossible.
 */
const DEFAULT_MAX_TOKENS = 8192;

export function chatRequestToAnthropic(body, upstreamModel) {
  const system = [];
  const messages = [];

  for (const message of body?.messages || []) {
    if (!message || typeof message !== "object") continue;
    const role = String(message.role || "user");

    if (role === "system" || role === "developer") {
      const text = contentToText(message.content);
      if (text) system.push(text);
      continue;
    }
    if (role === "tool") {
      pushBlocks(messages, "user", [{
        type: "tool_result",
        tool_use_id: message.tool_call_id || message.call_id || "tool",
        content: contentToText(message.content),
      }]);
      continue;
    }
    if (role === "assistant") {
      pushBlocks(messages, "assistant", assistantBlocks(message));
      continue;
    }
    pushBlocks(messages, "user", userBlocks(message.content));
  }

  const upstream = {
    model: upstreamModel,
    max_tokens: positiveNumber(body?.max_tokens) ?? positiveNumber(body?.max_completion_tokens) ?? DEFAULT_MAX_TOKENS,
    messages,
  };
  if (system.length) upstream.system = system.join("\n\n");
  if (body?.stream) upstream.stream = true;
  if (body?.temperature != null) upstream.temperature = body.temperature;
  if (body?.top_p != null) upstream.top_p = body.top_p;
  if (body?.stop != null) upstream.stop_sequences = Array.isArray(body.stop) ? body.stop : [body.stop];

  const tools = (body?.tools || []).map(toAnthropicTool).filter(Boolean);
  if (tools.length) upstream.tools = tools;
  const toolChoice = toAnthropicToolChoice(body?.tool_choice);
  if (toolChoice) upstream.tool_choice = toolChoice;
  return upstream;
}

function assistantBlocks(message) {
  const blocks = [];
  const reasoning = message.reasoning_content || message.reasoning;
  if (reasoning) blocks.push({ type: "thinking", thinking: String(reasoning), signature: "" });
  const text = contentToText(message.content);
  if (text) blocks.push({ type: "text", text });
  for (const call of message.tool_calls || []) {
    blocks.push({
      type: "tool_use",
      id: call?.id || `toolu_${Math.random().toString(36).slice(2, 10)}`,
      name: call?.function?.name || call?.name || "tool",
      input: parseArguments(call?.function?.arguments ?? call?.arguments),
    });
  }
  return blocks;
}

function userBlocks(content) {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) return [];

  const blocks = [];
  for (const part of content) {
    if (typeof part === "string") {
      if (part) blocks.push({ type: "text", text: part });
      continue;
    }
    if (!part || typeof part !== "object") continue;
    if ((part.type === "text" || part.type === "input_text") && part.text != null) {
      blocks.push({ type: "text", text: String(part.text) });
      continue;
    }
    if (part.type === "image_url" || part.type === "input_image") {
      const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url || part.url;
      const source = urlToSource(url);
      if (source) blocks.push({ type: "image", source });
    }
  }
  return blocks;
}

/** Data URLs become base64 sources; plain URLs stay as URL sources. */
function urlToSource(url) {
  if (!url) return null;
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(String(url));
  if (match) return { type: "base64", media_type: match[1], data: match[2] };
  return { type: "url", url: String(url) };
}

function toAnthropicTool(tool) {
  const fn = tool?.function || tool;
  if (!fn?.name) return null;
  return {
    name: fn.name,
    ...(fn.description ? { description: fn.description } : {}),
    input_schema: fn.parameters || { type: "object", properties: {} },
  };
}

function toAnthropicToolChoice(choice) {
  if (choice == null) return null;
  if (typeof choice === "string") {
    if (choice === "required") return { type: "any" };
    if (choice === "none") return { type: "none" };
    return { type: "auto" };
  }
  const name = choice.function?.name || choice.name;
  return name ? { type: "tool", name } : { type: "auto" };
}

/** Merge into the previous turn when the role repeats (Anthropic alternation). */
function pushBlocks(messages, role, blocks) {
  if (!blocks.length) return;
  const last = messages.at(-1);
  if (last?.role === role) last.content.push(...blocks);
  else messages.push({ role, content: blocks });
}

function contentToText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (typeof part === "string" ? part : part?.text ?? ""))
    .filter(Boolean)
    .join("\n");
}

function parseArguments(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw;
  const text = String(raw ?? "").trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : { value: parsed };
  } catch {
    return { raw: text };
  }
}

function positiveNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}
