/**
 * OpenAI Chat Completions -> Anthropic Messages response, non-streaming.
 * Text and tool calls are mapped to content blocks; a tool call always forces
 * stop_reason "tool_use" so the client actually executes it.
 */
import { normalizeToolArguments } from "./tool-arguments.mjs";

export function chatResponseToAnthropic(completion, requestedModel) {
  const choice = completion?.choices?.[0] || {};
  const message = choice.message || {};
  const content = [];

  const reasoning = message.reasoning_content || message.reasoning || null;
  if (reasoning) content.push({ type: "thinking", thinking: String(reasoning) });

  const text = extractText(message.content);
  if (text) content.push({ type: "text", text });

  const toolCalls = message.tool_calls || [];
  for (const call of toolCalls) {
    content.push({
      type: "tool_use",
      id: call.id || `toolu_${Math.random().toString(36).slice(2, 10)}`,
      name: call.function?.name || "tool",
      input: normalizeToolArguments(call.function?.arguments),
    });
  }
  if (!content.length) content.push({ type: "text", text: "" });

  return {
    id: `msg_${completion?.id || Date.now()}`,
    type: "message",
    role: "assistant",
    model: requestedModel,
    content,
    stop_reason: mapFinishReason(choice.finish_reason, toolCalls.length > 0),
    stop_sequence: null,
    usage: mapUsage(completion?.usage),
  };
}

export function extractText(contentPart) {
  if (typeof contentPart === "string") return contentPart;
  if (Array.isArray(contentPart)) {
    return contentPart.map((part) => (typeof part === "string" ? part : part?.text || "")).join("");
  }
  return "";
}

/** `hasToolCalls` is explicit because some upstreams report finish_reason "stop". */
export function mapFinishReason(reason, hasToolCalls = false) {
  if (hasToolCalls) return "tool_use";
  if (reason === "length") return "max_tokens";
  if (reason === "content_filter") return "refusal";
  return "end_turn";
}

export function mapUsage(usage) {
  return {
    input_tokens: usage?.prompt_tokens || 0,
    output_tokens: usage?.completion_tokens || 0,
    ...(usage?.prompt_tokens_details?.cached_tokens != null
      ? { cache_read_input_tokens: usage.prompt_tokens_details.cached_tokens }
      : {}),
  };
}
