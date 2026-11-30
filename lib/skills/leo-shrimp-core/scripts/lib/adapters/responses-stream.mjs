import { iterateSse } from "../gateway/sse.mjs";
import { normalizeArgumentsJson } from "./tool-arguments.mjs";

/**
 * OpenAI Responses SSE -> Anthropic Messages events.
 *
 * Upstreams differ: OpenAI proper streams `response.output_item.added` then
 * `.delta` events, while several third-party "Responses" APIs emit only
 * `response.completed` with the finished object. Both are handled here, and
 * both converge on the same buffered-then-flush strategy as the chat adapter:
 * text and thinking stream live, tool calls are collected and emitted as
 * complete, valid JSON blocks once the stream ends.
 *
 * Anthropic's client aborts the whole turn on an unparseable `input_json_delta`,
 * so partial argument fragments are never forwarded.
 */
export async function* responsesStreamToAnthropicEvents(readable, { requestedModel = "", signal } = {}) {
  const state = {
    requestedModel,
    nextIndex: 0,
    textBlock: null,
    thinkingBlock: null,
    tools: new Map(),
    nextToolKey: 0,
    sawContent: false,
    sawTool: false,
    responseId: null,
    model: null,
    usage: { input_tokens: 0, output_tokens: 0 },
    finalResponse: null,
    started: false,
  };

  for await (const chunk of iterateSse(readable)) {
    if (signal?.aborted) break;
    if (chunk.done) break;
    const event = chunk.json;
    if (!event || typeof event !== "object") continue;
    applyResponsesEvent(state, chunk.event || event.type, event);
    yield* takeEvents(state);
  }

  finalize(state);
  yield* takeEvents(state);
}

function applyResponsesEvent(state, type, event) {
  if (type === "response.created" || type === "response.in_progress") {
    state.responseId = event.response?.id || state.responseId;
    state.model = event.response?.model || state.model;
    return;
  }

  if (type === "response.output_item.added") {
    const item = event.item || {};
    if (item.type === "function_call" || item.type === "custom_tool_call") {
      const key = toolKey(state, event.output_index, item);
      const tool = ensureTool(state, key, item);
      if (item.arguments) tool.arguments += String(item.arguments);
      if (item.input && typeof item.input === "string") tool.arguments += item.input;
      return;
    }
    if (item.type === "message" && Array.isArray(item.content)) {
      const text = item.content.map((part) => part?.text || "").join("");
      if (text) appendText(state, text);
      return;
    }
    if (item.type === "reasoning") {
      const text = reasoningTextOf(item);
      if (text) appendThinking(state, text);
      return;
    }
    return;
  }

  if (type === "response.output_text.delta" || type === "response.text.delta") {
    if (event.delta) appendText(state, String(event.delta));
    return;
  }

  if (type === "response.output_text.done" || type === "response.text.done") {
    // Some providers send only the final text. The block is opened by deltas,
    // so a null text block means nothing was streamed yet.
    if (event.text && state.textBlock == null) appendText(state, String(event.text));
    return;
  }

  if (
    type === "response.reasoning.delta"
    || type === "response.reasoning_text.delta"
    || type === "response.reasoning_summary_text.delta"
  ) {
    if (event.delta) appendThinking(state, String(event.delta));
    return;
  }

  if (type === "response.function_call_arguments.delta" || type === "response.custom_tool_call_input.delta") {
    const key = toolKey(state, event.output_index, event);
    const tool = ensureTool(state, key, event);
    if (event.delta) tool.arguments += String(event.delta);
    return;
  }

  if (type === "response.function_call_arguments.done" || type === "response.custom_tool_call_input.done") {
    const key = toolKey(state, event.output_index, event);
    const tool = ensureTool(state, key, event);
    // `done` carries the authoritative full value; deltas may have been partial.
    const full = event.arguments ?? event.input;
    if (typeof full === "string" && full) tool.arguments = full;
    tool.done = true;
    return;
  }

  if (type === "response.output_item.done") {
    const item = event.item || {};
    if (item.type === "function_call" || item.type === "custom_tool_call") {
      const key = toolKey(state, event.output_index, item);
      const tool = ensureTool(state, key, item);
      const full = item.arguments ?? item.input;
      if (typeof full === "string" && full) tool.arguments = full;
      tool.done = true;
    }
    return;
  }

  if (type === "response.completed" || type === "response.incomplete") {
    state.finalResponse = event.response || null;
    state.responseId = event.response?.id || state.responseId;
    state.model = event.response?.model || state.model;
    if (event.response?.usage) state.usage = usageOf(event.response.usage);
    return;
  }

  if (type === "response.failed") {
    const message = event.response?.error?.message || "Upstream response failed.";
    state.failure = { message, code: event.response?.error?.code || "upstream_error" };
  }
}

/**
 * Providers that skip incremental events deliver the whole object at the end.
 * Tools already streamed are keyed by `output_index`, while the final object
 * carries no `output_index` — matching on `call_id` keeps one call from being
 * emitted twice when both paths describe it.
 */
function ingestFinalResponse(state, response) {
  const known = new Map([...state.tools.values()].filter((tool) => tool.id).map((tool) => [tool.id, tool]));

  for (const item of response?.output || []) {
    if (!item || typeof item !== "object") continue;
    if (item.type === "message") {
      const text = Array.isArray(item.content)
        ? item.content.filter((part) => part?.type === "output_text" || part?.type === "text").map((part) => part.text || "").join("")
        : String(item.text || "");
      if (text) appendText(state, text);
      continue;
    }
    if (item.type === "reasoning") {
      const text = reasoningTextOf(item);
      if (text) appendThinking(state, text);
      continue;
    }
    if (item.type === "function_call" || item.type === "custom_tool_call") {
      const existing = item.call_id ? known.get(String(item.call_id)) : null;
      const tool = existing || ensureTool(state, toolKey(state, item.output_index, item), item);
      const full = item.arguments ?? item.input;
      if (typeof full === "string" && full) tool.arguments = full;
      tool.done = true;
    }
  }
}

function reasoningTextOf(item) {
  if (Array.isArray(item.summary) && item.summary.length) {
    return item.summary.map((part) => part?.text || "").join("");
  }
  if (Array.isArray(item.content) && item.content.length) {
    return item.content.map((part) => part?.text || part?.reasoning_text || "").join("");
  }
  return typeof item.text === "string" ? item.text : "";
}

function ensureTool(state, key, item) {
  if (!state.tools.has(key)) {
    state.tools.set(key, {
      seq: state.nextToolKey++,
      id: item?.call_id || item?.id || "",
      name: item?.name || "",
      arguments: "",
      done: false,
    });
    state.sawTool = true;
  }
  const tool = state.tools.get(key);
  if (item?.call_id) tool.id = String(item.call_id);
  else if (item?.id && !tool.id) tool.id = String(item.id);
  if (item?.name) tool.name = String(item.name);
  return tool;
}

/** Stable per-call key: output_index when present, else the call id. */
function toolKey(state, outputIndex, item) {
  if (Number.isInteger(outputIndex)) return `i:${outputIndex}`;
  const id = item?.call_id || item?.id;
  if (id) return `id:${id}`;
  return `n:${state.nextToolKey}`;
}

function ensureStarted(state) {
  if (state.started) return;
  state.started = true;
  state.out ??= [];
  state.out.push({
    type: "message_start",
    message: {
      id: state.responseId || `msg_${Date.now()}`,
      type: "message",
      role: "assistant",
      model: state.requestedModel || state.model || "custom-model",
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  });
}

function push(state, event) {
  state.out ??= [];
  state.out.push(event);
}

function takeEvents(state) {
  const batch = state.out || [];
  state.out = [];
  return batch;
}

function closeBlock(state) {
  if (state.textBlock != null) {
    push(state, { type: "content_block_stop", index: state.textBlock });
    state.textBlock = null;
  }
  if (state.thinkingBlock != null) {
    push(state, { type: "content_block_stop", index: state.thinkingBlock });
    state.thinkingBlock = null;
  }
}

function appendThinking(state, thinking) {
  ensureStarted(state);
  if (state.thinkingBlock == null) {
    closeBlock(state);
    state.thinkingBlock = state.nextIndex++;
    push(state, {
      type: "content_block_start",
      index: state.thinkingBlock,
      content_block: { type: "thinking", thinking: "", signature: "" },
    });
  }
  state.sawContent = true;
  push(state, {
    type: "content_block_delta",
    index: state.thinkingBlock,
    delta: { type: "thinking_delta", thinking },
  });
}

function appendText(state, text) {
  ensureStarted(state);
  if (state.textBlock == null) {
    closeBlock(state);
    state.textBlock = state.nextIndex++;
    push(state, {
      type: "content_block_start",
      index: state.textBlock,
      content_block: { type: "text", text: "" },
    });
  }
  state.sawContent = true;
  push(state, {
    type: "content_block_delta",
    index: state.textBlock,
    delta: { type: "text_delta", text },
  });
}

function finalize(state) {
  if (state.failure) {
    ensureStarted(state);
    push(state, {
      type: "error",
      error: { type: state.failure.code, message: state.failure.message },
    });
    return;
  }

  // A provider that only sent response.completed has told us nothing yet. A
  // turn that already streamed tool calls is complete on its own.
  if (!state.sawContent && !state.sawTool && state.finalResponse) ingestFinalResponse(state, state.finalResponse);

  ensureStarted(state);
  closeBlock(state);

  const tools = [...state.tools.values()].sort((left, right) => left.seq - right.seq);
  for (const tool of tools) {
    const index = state.nextIndex++;
    push(state, {
      type: "content_block_start",
      index,
      content_block: {
        type: "tool_use",
        id: tool.id || `toolu_${Math.random().toString(36).slice(2, 10)}`,
        name: tool.name || "tool",
        input: {},
      },
    });
    push(state, {
      type: "content_block_delta",
      index,
      delta: { type: "input_json_delta", partial_json: normalizeArgumentsJson(tool.arguments) },
    });
    push(state, { type: "content_block_stop", index });
  }

  if (!state.sawContent && !state.sawTool) appendText(state, "");
  closeBlock(state);

  push(state, {
    type: "message_delta",
    delta: {
      stop_reason: stopReasonOf(state, tools.length > 0),
      stop_sequence: null,
    },
    usage: state.usage,
  });
  push(state, { type: "message_stop" });
}

function stopReasonOf(state, hasToolCalls) {
  if (hasToolCalls) return "tool_use";
  if (state.finalResponse?.status === "incomplete") return "max_tokens";
  return "end_turn";
}

function usageOf(usage) {
  return {
    input_tokens: usage?.input_tokens || 0,
    output_tokens: usage?.output_tokens || 0,
    ...(usage?.input_tokens_details?.cached_tokens != null
      ? { cache_read_input_tokens: usage.input_tokens_details.cached_tokens }
      : {}),
  };
}
