/**
 * Anthropic Messages request -> OpenAI Responses request.
 *
 * Two ways in, one way out:
 *   fromMessages  a client posted /v1/messages but the endpoint speaks Responses
 *   fromChat      a client posted /v1/chat/completions, already normalized to
 *                 Anthropic shape by `chat-request-to-anthropic.mjs`
 *
 * Responses splits what Anthropic keeps in `content`: text and images stay in
 * message items, while tool calls and their outputs become top-level
 * function_call / function_call_output items with call ids that must pair up.
 */
import { textTypeFor } from "./responses-shapes.mjs";

export function anthropicRequestToResponses(body, upstreamModel) {
  const input = [];
  const instructions = [];

  if (body?.system) {
    const text = systemText(body.system);
    if (text) instructions.push(text);
  }

  for (const message of body?.messages || []) {
    if (!message || typeof message !== "object") continue;
    const role = message.role === "assistant" ? "assistant" : "user";
    const blocks = Array.isArray(message.content) ? message.content : [{ type: "text", text: String(message.content ?? "") }];

    const parts = [];
    for (const block of blocks) {
      if (!block || typeof block !== "object") continue;

      if (block.type === "text" && block.text) {
        parts.push({ type: textTypeFor(role), text: String(block.text) });
        continue;
      }
      if (block.type === "image") {
        const url = imageBlockToUrl(block);
        if (url) parts.push({ type: "input_image", image_url: url });
        continue;
      }
      if (block.type === "tool_use") {
        input.push({
          type: "function_call",
          call_id: block.id,
          name: block.name,
          arguments: JSON.stringify(block.input ?? {}),
        });
        continue;
      }
      if (block.type === "tool_result") {
        input.push({
          type: "function_call_output",
          call_id: block.tool_use_id,
          output: toolResultText(block),
        });
        continue;
      }
      // thinking blocks are our own invention; never forward them upstream.
    }

    if (parts.length) input.push({ role, content: parts });
  }

  const upstream = {
    model: upstreamModel,
    input: input.length ? input : [{ role: "user", content: [{ type: textTypeFor("user"), text: "" }] }],
    stream: Boolean(body?.stream),
  };
  if (instructions.length) upstream.instructions = instructions.join("\n\n");
  if (body?.max_tokens != null) upstream.max_output_tokens = body.max_tokens;
  if (body?.temperature != null) upstream.temperature = body.temperature;
  if (body?.top_p != null) upstream.top_p = body.top_p;

  const tools = (body?.tools || []).map(toResponsesTool).filter(Boolean);
  if (tools.length) upstream.tools = tools;
  const toolChoice = toResponsesToolChoice(body?.tool_choice);
  if (toolChoice != null) upstream.tool_choice = toolChoice;
  return upstream;
}

/**
 * Reasoning models behind third-party Responses APIs reject an `instructions`
 * field, and several reject unknown item types. `sanitize` is the escape hatch
 * an endpoint opts into via `capabilities.sanitize_dangling_tool_calls`.
 */
export function sanitizeResponsesInput(body) {
  const input = [];
  for (const item of body?.input || []) {
    if (!item || typeof item !== "object") continue;
    if (item.type === "reasoning") continue;
    if (item.type === "function_call_output" && !hasCallBefore(input, item.call_id)) continue;
    input.push(item);
  }
  return { ...body, input };
}

/** A function_call_output with no matching function_call aborts strict upstreams. */
function hasCallBefore(items, callId) {
  return items.some((item) => item.type === "function_call" && item.call_id === callId);
}

function systemText(system) {
  if (typeof system === "string") return system;
  if (!Array.isArray(system)) return "";
  return system
    .map((part) => (typeof part === "string" ? part : part?.text || ""))
    .filter(Boolean)
    .join("\n\n");
}

function imageBlockToUrl(block) {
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

function toResponsesTool(tool) {
  const fn = tool?.function || tool;
  if (!fn?.name) return null;
  return {
    type: "function",
    name: fn.name,
    description: fn.description || "",
    parameters: fn.parameters || tool.input_schema || { type: "object", properties: {} },
  };
}

function toResponsesToolChoice(choice) {
  if (choice == null) return null;
  if (typeof choice === "string") return choice === "required" ? "required" : choice === "none" ? "none" : "auto";
  if (choice.type === "any") return "required";
  if (choice.type === "tool" && choice.name) return { type: "function", name: choice.name };
  const name = choice.function?.name || choice.name;
  return name ? { type: "function", name } : "auto";
}
