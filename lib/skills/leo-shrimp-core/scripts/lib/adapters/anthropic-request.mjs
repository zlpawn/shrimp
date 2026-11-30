/**
 * Anthropic Messages -> OpenAI Chat Completions request.
 * System blocks become a single system message; tool_use/tool_result blocks
 * become assistant tool_calls and role:"tool" messages respectively.
 */
export function anthropicRequestToChat(body, upstreamModel) {
  const messages = [];

  const systemText = flattenSystem(body.system);
  if (systemText) messages.push({ role: "system", content: systemText });

  for (const message of body.messages || []) {
    messages.push(...convertMessage(message));
  }
  trimTrailingAssistant(messages);
  if (!messages.length || messages.at(-1)?.role === "system") messages.push({ role: "user", content: "" });

  const upstream = { model: upstreamModel, messages, stream: Boolean(body.stream) };
  copyNumber(body, upstream, "max_tokens", "max_tokens");
  copyNumber(body, upstream, "temperature", "temperature");
  copyNumber(body, upstream, "top_p", "top_p");
  if (body.stop_sequences) upstream.stop = body.stop_sequences;
  if (body.tools?.length) upstream.tools = body.tools.map(toChatTool).filter(Boolean);
  if (body.tool_choice) upstream.tool_choice = toChatToolChoice(body.tool_choice);
  return upstream;
}

function flattenSystem(system) {
  if (!system) return "";
  if (typeof system === "string") return system;
  return system
    .map((part) => (typeof part === "string" ? part : part?.text || ""))
    .filter(Boolean)
    .join("\n\n");
}

function convertMessage(message) {
  if (!message || typeof message !== "object") return [];
  const role = message.role === "assistant" ? "assistant" : "user";
  const content = message.content;

  if (!Array.isArray(content)) {
    return [{ role, content: typeof content === "string" ? content : "" }];
  }

  const textParts = [];
  const images = [];
  const toolCalls = [];
  const toolResults = [];

  for (const block of content) {
    switch (block?.type) {
      case "text":
        if (block.text) textParts.push(block.text);
        break;
      case "image": {
        const url = imageBlockToDataUrl(block);
        if (url) images.push({ type: "image_url", image_url: { url } });
        break;
      }
      case "tool_use":
        toolCalls.push({
          id: block.id,
          type: "function",
          function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) },
        });
        break;
      case "tool_result":
        toolResults.push({ role: "tool", tool_call_id: block.tool_use_id, content: toolResultText(block) });
        break;
      default:
        break;
    }
  }

  if (role === "assistant") {
    const out = { role, content: textParts.join("\n\n") || null };
    if (toolCalls.length) out.tool_calls = toolCalls;
    return [out];
  }

  // OpenAI requires role:"tool" messages to directly follow the assistant
  // message whose tool_calls they answer. A user turn that carries both text
  // and tool_results (Claude Code does this) must therefore emit the tool
  // results first and any remaining user text afterwards.
  const out = [...toolResults];
  const userParts = [...textParts.map((text) => ({ type: "text", text })), ...images];
  if (userParts.length) {
    out.push({ role: "user", content: userParts.length === 1 && userParts[0].type === "text" ? userParts[0].text : userParts });
  }
  return out;
}

function imageBlockToDataUrl(block) {
  const source = block.source || {};
  if (source.type === "base64" && source.data) {
    return `data:${source.media_type || "image/png"};base64,${source.data}`;
  }
  if (source.type === "url" && source.url) return source.url;
  return "";
}

function toolResultText(block) {
  const content = block.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part?.type === "text" ? part.text : part?.type === "image" ? "[image omitted]" : ""))
    .filter(Boolean)
    .join("\n");
}

function toChatTool(tool) {
  if (!tool?.name) return null;
  return {
    type: "function",
    function: {
      name: tool.name,
      ...(tool.description ? { description: tool.description } : {}),
      parameters: tool.input_schema || { type: "object", properties: {} },
    },
  };
}

function toChatToolChoice(choice) {
  if (choice?.type === "auto") return "auto";
  if (choice?.type === "any") return "required";
  if (choice?.type === "none") return "none";
  if (choice?.type === "tool" && choice.name) return { type: "function", function: { name: choice.name } };
  return "auto";
}

function trimTrailingAssistant(messages) {
  while (messages.length && messages.at(-1)?.role === "assistant") messages.pop();
}

function copyNumber(source, target, from, to) {
  if (source[from] != null) target[to] = source[from];
}
