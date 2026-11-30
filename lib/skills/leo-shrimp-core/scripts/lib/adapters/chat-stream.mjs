import { iterateSse } from "../gateway/sse.mjs";
import { writeSse, endSse } from "../gateway/http.mjs";
import { extractText, mapUsage } from "./chat-response.mjs";
import { normalizeArgumentsJson } from "./tool-arguments.mjs";

/**
 * OpenAI chat SSE -> Anthropic Messages events.
 *
 * Exposed as an async generator so downstream converters (-> chat, -> Responses)
 * can chain it without re-parsing SSE: every protocol pair is then just a
 * transform over the same normalized event list.
 *
 * Anthropic allows only one open content block at a time, and its client aborts
 * a turn whose `input_json_delta` fragments do not concatenate to valid JSON.
 * Tool calls are therefore buffered and flushed as one complete, normalized
 * block per call, in call order: text/thinking first, then tool_use.
 */
export async function* chatStreamToAnthropicEvents(readable, { requestedModel = "", signal } = {}) {
  const state = createStreamState(requestedModel);

  for await (const chunk of iterateSse(readable)) {
    if (signal?.aborted) break;
    if (chunk.done) break;

    // Usage rides on the chunk in OpenAI streams, not inside the choice.
    if (chunk.json?.usage) state.usage = mapUsage(chunk.json.usage);

    const choice = chunk.json?.choices?.[0];
    if (choice) applyChoice(state, choice);
    yield* drain(state);
  }

  finalize(state);
  yield* drain(state);
}

function drain(state) {
  const batch = state.out;
  state.out = [];
  return batch;
}

/** Write the Anthropic event stream to a response (the SSE transport layer). */
export async function streamChatAsAnthropic({ readable, res, requestedModel, signal }) {
  for await (const event of chatStreamToAnthropicEvents(readable, { requestedModel, signal })) {
    writeSse(res, event);
  }
  endSse(res);
}

function createStreamState(requestedModel) {
  return {
    out: [],
    requestedModel,
    nextIndex: 0,
    textBlock: null,
    thinkingBlock: null,
    tools: new Map(),
    nextToolKey: 0,
    finishReason: null,
    usage: { input_tokens: 0, output_tokens: 0 },
    started: false,
    sawContent: false,
  };
}

function applyChoice(state, choice) {
  const delta = choice.delta || {};

  const reasoning = delta.reasoning_content || delta.reasoning || null;
  if (reasoning) appendThinking(state, String(reasoning));

  const text = extractText(delta.content) || (typeof delta.text === "string" ? delta.text : "");
  if (text) appendText(state, text);

  for (const call of delta.tool_calls || []) bufferToolCall(state, call);
  if (choice.finish_reason) state.finishReason = choice.finish_reason;
}

function emit(state, event) {
  state.out.push(event);
}

function ensureStarted(state) {
  if (state.started) return;
  state.started = true;
  emit(state, {
    type: "message_start",
    message: {
      id: `msg_${Date.now()}`,
      type: "message",
      role: "assistant",
      model: state.requestedModel,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    },
  });
}

/** Close whatever block is open; Anthropic requires sequential blocks. */
function closeBlock(state) {
  if (state.textBlock != null) {
    emit(state, { type: "content_block_stop", index: state.textBlock });
    state.textBlock = null;
  }
  if (state.thinkingBlock != null) {
    emit(state, { type: "content_block_stop", index: state.thinkingBlock });
    state.thinkingBlock = null;
  }
}

function appendThinking(state, thinking) {
  ensureStarted(state);
  if (state.thinkingBlock == null) {
    closeBlock(state);
    state.thinkingBlock = state.nextIndex++;
    emit(state, {
      type: "content_block_start",
      index: state.thinkingBlock,
      content_block: { type: "thinking", thinking: "", signature: "" },
    });
  }
  state.sawContent = true;
  emit(state, {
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
    emit(state, {
      type: "content_block_start",
      index: state.textBlock,
      content_block: { type: "text", text: "" },
    });
  }
  state.sawContent = true;
  emit(state, {
    type: "content_block_delta",
    index: state.textBlock,
    delta: { type: "text_delta", text },
  });
}

function bufferToolCall(state, call) {
  const key = Number.isInteger(call?.index) ? call.index : state.nextToolKey;
  if (!state.tools.has(key)) {
    state.tools.set(key, { seq: state.nextToolKey++, id: "", name: "", arguments: "" });
  }
  const tool = state.tools.get(key);
  if (call.id) tool.id = String(call.id);
  if (call.function?.name) tool.name += String(call.function.name);
  if (call.function?.arguments) tool.arguments += String(call.function.arguments);
  state.sawContent = true;
}

function finalize(state) {
  ensureStarted(state);
  closeBlock(state);

  const tools = [...state.tools.values()].sort((left, right) => left.seq - right.seq);
  for (const tool of tools) {
    const index = state.nextIndex++;
    emit(state, {
      type: "content_block_start",
      index,
      content_block: {
        type: "tool_use",
        id: tool.id || `toolu_${Math.random().toString(36).slice(2, 10)}`,
        name: tool.name || "tool",
        input: {},
      },
    });
    emit(state, {
      type: "content_block_delta",
      index,
      delta: { type: "input_json_delta", partial_json: normalizeArgumentsJson(tool.arguments) },
    });
    emit(state, { type: "content_block_stop", index });
  }

  if (!state.sawContent) appendText(state, "");
  closeBlock(state);

  emit(state, {
    type: "message_delta",
    delta: {
      stop_reason: stopReason(state.finishReason, tools.length > 0),
      stop_sequence: null,
    },
    usage: state.usage,
  });
  emit(state, { type: "message_stop" });
}

/** A tool call always wins over the upstream's finish_reason. */
export function stopReason(finishReason, hasToolCalls) {
  if (hasToolCalls) return "tool_use";
  if (finishReason === "length") return "max_tokens";
  if (finishReason === "content_filter") return "refusal";
  return "end_turn";
}
