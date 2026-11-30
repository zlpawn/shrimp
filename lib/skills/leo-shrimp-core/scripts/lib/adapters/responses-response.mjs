/**
 * OpenAI Responses response -> Anthropic Messages response (non-streaming).
 *
 * The Responses `output` array interleaves reasoning, message, and function_call
 * items in generation order. Anthropic wants them as content blocks on one
 * message, so the order is preserved and every function_call becomes a tool_use.
 */
import { responseOutputText, responseReasoningText, responseToolCalls } from "./responses-shapes.mjs";
import { normalizeToolArguments } from "./tool-arguments.mjs";

export function responsesToAnthropicMessage(response, requestedModel) {
  const content = [];

  // Keep original output order where possible instead of grouping by kind.
  for (const item of response?.output || []) {
    if (!item || typeof item !== "object") continue;
    if (item.type === "reasoning") {
      const text = responseReasoningText([item]);
      if (text) content.push({ type: "thinking", thinking: text });
      continue;
    }
    if (item.type === "message") {
      const text = Array.isArray(item.content)
        ? item.content
          .filter((part) => part?.type === "output_text" || part?.type === "text")
          .map((part) => part.text || "")
          .join("")
        : String(item.text || "");
      if (text) content.push({ type: "text", text });
      continue;
    }
    if (item.type === "function_call" || item.type === "custom_tool_call") {
      content.push({
        type: "tool_use",
        id: item.call_id || item.id || `toolu_${Math.random().toString(36).slice(2, 10)}`,
        name: item.name || "tool",
        input: normalizeToolArguments(item.arguments ?? item.input),
      });
    }
  }

  if (!content.length) {
    const fallback = response?.output_text || responseOutputText(response?.output);
    content.push({ type: "text", text: fallback || "" });
  }

  const toolCalls = responseToolCalls(response?.output);
  return {
    id: response?.id || `msg_${Date.now()}`,
    type: "message",
    role: "assistant",
    model: requestedModel || response?.model || "custom-model",
    content,
    stop_reason: stopReasonOf(response, toolCalls.length > 0),
    stop_sequence: null,
    usage: usageOf(response),
  };
}

function stopReasonOf(response, hasToolCalls) {
  if (hasToolCalls) return "tool_use";
  if (response?.status === "incomplete") return "max_tokens";
  return "end_turn";
}

function usageOf(response) {
  const usage = response?.usage || {};
  const input = usage.input_tokens || 0;
  const output = usage.output_tokens || 0;
  return {
    input_tokens: input,
    output_tokens: output,
    ...(usage.input_tokens_details?.cached_tokens != null
      ? { cache_read_input_tokens: usage.input_tokens_details.cached_tokens }
      : {}),
  };
}
