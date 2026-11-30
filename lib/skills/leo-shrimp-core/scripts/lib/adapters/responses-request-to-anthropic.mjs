/**
 * OpenAI Responses request -> Anthropic Messages request.
 *
 * Responses bodies arrive when a Codex-style client posts `/v1/responses` to an
 * endpoint that only speaks Anthropic or chat. `instructions` becomes `system`,
 * the `input` array splits into messages and top-level function_call results.
 */
const DEFAULT_MAX_TOKENS = 8192;

export function responsesRequestToAnthropic(body, upstreamModel) {
  const messages = [];
  const system = [];
  if (body?.instructions) system.push(String(body.instructions));

  const input = typeof body?.input === "string" ? [{ role: "user", content: body.input }] : body?.input || [];
  for (const item of input) {
    if (!item || typeof item !== "object") continue;

    if (item.type === "function_call") {
      pushBlocks(messages, "assistant", [{
        type: "tool_use",
        id: item.call_id || item.id || `toolu_${Math.random().toString(36).slice(2, 10)}`,
        name: item.name || "tool",
        input: parseArguments(item.arguments),
      }]);
      continue;
    }
    if (item.type === "function_call_output" || item.type === "custom_tool_call_output") {
      pushBlocks(messages, "user", [{
        type: "tool_result",
        tool_use_id: item.call_id || "tool",
        content: outputText(item.output),
      }]);
      continue;
    }
    if (item.type === "reasoning") continue;
    if (item.role === "system" || item.role === "developer") {
      const text = partsToText(item.content);
      if (text) system.push(text);
      continue;
    }
    // A `message` item and a bare `{role, content}` are the same thing here.
    const role = item.role === "assistant" ? "assistant" : "user";
    pushBlocks(messages, role, messageBlocks(item.content, role));
  }

  const upstream = {
    model: upstreamModel,
    max_tokens: positiveNumber(body?.max_output_tokens) ?? positiveNumber(body?.max_tokens) ?? DEFAULT_MAX_TOKENS,
    messages,
  };
  if (system.length) upstream.system = system.join("\n\n");
  if (body?.stream) upstream.stream = true;
  if (body?.temperature != null) upstream.temperature = body.temperature;
  if (body?.top_p != null) upstream.top_p = body.top_p;

  const tools = (body?.tools || []).map(toAnthropicTool).filter(Boolean);
  if (tools.length) upstream.tools = tools;
  const toolChoice = toAnthropicToolChoice(body?.tool_choice);
  if (toolChoice) upstream.tool_choice = toolChoice;
  return upstream;
}

function messageBlocks(content, role) {
  if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
  if (!Array.isArray(content)) return [];
  const blocks = [];
  for (const part of content) {
    if (typeof part === "string") {
      if (part) blocks.push({ type: "text", text: part });
      continue;
    }
    if (!part || typeof part !== "object") continue;
    if ((part.type === "input_text" || part.type === "output_text" || part.type === "text") && part.text != null) {
      blocks.push({ type: "text", text: String(part.text) });
      continue;
    }
    if (part.type === "input_image") {
      const url = typeof part.image_url === "string" ? part.image_url : part.image_url?.url || part.url;
      const source = urlToSource(url);
      if (source) blocks.push({ type: "image", source });
    }
  }
  return blocks;
}

function urlToSource(url) {
  if (!url) return null;
  const match = /^data:([^;,]+);base64,(.*)$/s.exec(String(url));
  if (match) return { type: "base64", media_type: match[1], data: match[2] };
  return { type: "url", url: String(url) };
}

function toAnthropicTool(tool) {
  if (!tool?.name) return null;
  return {
    name: tool.name,
    ...(tool.description ? { description: tool.description } : {}),
    input_schema: tool.parameters || { type: "object", properties: {} },
  };
}

function toAnthropicToolChoice(choice) {
  if (choice == null) return null;
  if (choice === "auto") return { type: "auto" };
  if (choice === "required") return { type: "any" };
  if (choice === "none") return { type: "none" };
  const name = choice.name || choice.function?.name;
  return name ? { type: "tool", name } : { type: "auto" };
}

function pushBlocks(messages, role, blocks) {
  if (!blocks.length) return;
  const last = messages.at(-1);
  if (last?.role === role) last.content.push(...blocks);
  else messages.push({ role, content: blocks });
}

function partsToText(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => (typeof part === "string" ? part : part?.text ?? "")).filter(Boolean).join("\n");
}

function outputText(output) {
  if (typeof output === "string") return output;
  return partsToText(output);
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
