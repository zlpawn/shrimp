/**
 * OpenAI Responses object -> OpenAI Chat Completions object (non-streaming).
 * Converse of the Responses<->chat request converters: used when a chat client
 * is served by a Responses endpoint.
 */
import { normalizeToolArguments } from "./tool-arguments.mjs";
import { responseOutputText, responseReasoningText } from "./responses-shapes.mjs";

export function responsesToChatCompletion(response, requestedModel) {
  const toolCalls = [];
  for (const item of response?.output || []) {
    if (item?.type !== "function_call" && item?.type !== "custom_tool_call") continue;
    toolCalls.push({
      id: item.call_id || item.id || `call_${Date.now()}`,
      type: "function",
      function: {
        name: item.name || "tool",
        arguments: JSON.stringify(normalizeToolArguments(item.arguments ?? item.input)),
      },
    });
  }

  const message = { role: "assistant" };
  const text = response?.output_text || responseOutputText(response?.output);
  message.content = text || (toolCalls.length ? null : "");
  const reasoning = responseReasoningText(response?.output);
  if (reasoning) message.reasoning_content = reasoning;
  if (toolCalls.length) message.tool_calls = toolCalls;

  const usage = response?.usage || {};
  const input = usage.input_tokens || 0;
  const output = usage.output_tokens || 0;

  return {
    id: response?.id || `chatcmpl_${Date.now()}`,
    object: "chat.completion",
    created: response?.created_at || Math.floor(Date.now() / 1000),
    model: requestedModel || response?.model || "custom-model",
    choices: [{
      index: 0,
      message,
      finish_reason: toolCalls.length
        ? "tool_calls"
        : response?.status === "incomplete"
          ? "length"
          : "stop",
    }],
    usage: { prompt_tokens: input, completion_tokens: output, total_tokens: usage.total_tokens || input + output },
  };
}

/**
 * Anthropic Messages object -> OpenAI Chat Completions object (non-streaming).
 * Needed by the pivot design: /v1/chat/completions from an Anthropic endpoint.
 */
export function anthropicMessageToChatCompletion(message, requestedModel) {
  const content = Array.isArray(message?.content) ? message.content : [];

  let text = "";
  let reasoning = "";
  const toolCalls = [];
  for (const block of content) {
    if (block?.type === "text") text += block.text || "";
    else if (block?.type === "thinking") reasoning += block.thinking || "";
    else if (block?.type === "tool_use") {
      toolCalls.push({
        id: block.id,
        type: "function",
        function: { name: block.name, arguments: JSON.stringify(block.input ?? {}) },
      });
    }
  }

  const assistant = { role: "assistant" };
  assistant.content = text || (toolCalls.length ? null : "");
  if (reasoning) assistant.reasoning_content = reasoning;
  if (toolCalls.length) assistant.tool_calls = toolCalls;

  const usage = message?.usage || {};
  const input = usage.input_tokens || 0;
  const output = usage.output_tokens || 0;

  return {
    id: message?.id || `chatcmpl_${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: requestedModel || message?.model || "custom-model",
    choices: [{
      index: 0,
      message: assistant,
      finish_reason: toolCalls.length
        ? "tool_calls"
        : message?.stop_reason === "max_tokens"
          ? "length"
          : "stop",
    }],
    usage: { prompt_tokens: input, completion_tokens: output, total_tokens: input + output },
  };
}

/** Convert a Chat Completions object to a Responses object. */
export function chatCompletionToResponses(completion, requestedModel) {
  const message = completion?.choices?.[0]?.message || {};
  const output = [];

  if (message.reasoning_content) {
    output.push({ id: `rs_${Date.now()}`, type: "reasoning", summary: [{ type: "summary_text", text: String(message.reasoning_content) }] });
  }
  const text = typeof message.content === "string" ? message.content : "";
  // A tool-only turn has no text. Emitting an empty message item anyway makes a
  // Responses client render a blank assistant bubble next to the call.
  if (text || !message.tool_calls?.length) {
    output.push({
      id: completion?.id || `msg_${Date.now()}`,
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text, annotations: [] }],
    });
  }
  for (const call of message.tool_calls || []) {
    output.push({
      id: `fc_${call.id || Date.now()}`,
      type: "function_call",
      call_id: call.id,
      name: call.function?.name || "tool",
      arguments: typeof call.function?.arguments === "string"
        ? call.function.arguments
        : JSON.stringify(call.function?.arguments ?? {}),
    });
  }

  const usage = completion?.usage || {};
  return {
    id: completion?.id || `resp_${Date.now()}`,
    object: "response",
    created_at: completion?.created || Math.floor(Date.now() / 1000),
    model: requestedModel || completion?.model || "custom-model",
    status: completion?.choices?.[0]?.finish_reason === "length" ? "incomplete" : "completed",
    output,
    output_text: text,
    usage: {
      input_tokens: usage.prompt_tokens || 0,
      output_tokens: usage.completion_tokens || 0,
      total_tokens: usage.total_tokens || (usage.prompt_tokens || 0) + (usage.completion_tokens || 0),
    },
  };
}
