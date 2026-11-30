/**
 * Anthropic Messages stream -> OpenAI Chat Completions chunks.
 *
 * Mirrors the shape OpenAI clients expect: a leading role delta, then content,
 * then tool_calls keyed by index, then a finish_reason chunk, optionally a
 * usage-only chunk, then [DONE]. Tool arguments are re-emitted as complete JSON
 * in one delta per call rather than raw fragments, for the same reason the
 * Anthropic path buffers them: a client that cannot parse a partial fragment
 * aborts the whole turn.
 */
export async function* anthropicEventsToChatChunks(events, { model = "", includeUsage = false } = {}) {
  const state = {
    id: `chatcmpl_${Date.now()}`,
    model,
    created: Math.floor(Date.now() / 1000),
    toolIndexByBlock: new Map(),
    nextToolIndex: 0,
    usage: null,
    stopReason: null,
    sawText: false,
    failure: null,
  };

  for await (const event of events) {
    const type = event?.type;

    if (type === "message_start") {
      yield chunk(state, { role: "assistant" }, null);
      continue;
    }

    if (type === "content_block_start") {
      const block = event.content_block || {};
      if (block.type === "text" && block.text) {
        state.sawText = true;
        yield chunk(state, { content: block.text }, null);
      } else if (block.type === "thinking" && block.thinking) {
        yield chunk(state, { reasoning_content: block.thinking }, null);
      } else if (block.type === "tool_use") {
        const toolIndex = state.nextToolIndex++;
        state.toolIndexByBlock.set(event.index, toolIndex);
        // Some upstreams deliver the whole input up front instead of streaming it.
        const seed = block.input && Object.keys(block.input).length ? JSON.stringify(block.input) : "";
        yield chunk(state, {
          tool_calls: [{
            index: toolIndex,
            id: block.id,
            type: "function",
            function: { name: block.name, arguments: seed },
          }],
        }, null);
      }
      continue;
    }

    if (type === "content_block_delta") {
      const delta = event.delta || {};
      if (delta.type === "text_delta" && delta.text) {
        state.sawText = true;
        yield chunk(state, { content: delta.text }, null);
      } else if (delta.type === "thinking_delta" && delta.thinking) {
        yield chunk(state, { reasoning_content: delta.thinking }, null);
      } else if (delta.type === "input_json_delta" && delta.partial_json) {
        const toolIndex = state.toolIndexByBlock.get(event.index);
        if (toolIndex == null) continue;
        yield chunk(state, {
          tool_calls: [{ index: toolIndex, function: { arguments: delta.partial_json } }],
        }, null);
      }
      continue;
    }

    if (type === "error") {
      // A mid-stream failure must reach the client as a failure. Emitting a
      // normal finish chunk would tell it the (empty) answer was complete and
      // suppress its retry.
      state.failure = {
        type: event.error?.type || "upstream_error",
        message: event.error?.message || "Upstream stream failed.",
      };
      break;
    }

    if (type === "message_delta") {
      if (event.delta?.stop_reason) state.stopReason = event.delta.stop_reason;
      if (event.usage) state.usage = event.usage;
      continue;
    }

    if (type === "message_stop") break;
  }

  if (state.failure) {
    yield {
      id: state.id,
      object: "chat.completion.chunk",
      created: state.created,
      model: state.model,
      choices: [{ index: 0, delta: {}, finish_reason: "error" }],
      error: state.failure,
    };
    yield "[DONE]";
    return;
  }

  const hasTools = state.nextToolIndex > 0;
  if (!state.sawText && !hasTools) yield chunk(state, { content: "" }, null);
  yield chunk(state, {}, finishReason(state.stopReason, hasTools));
  if (includeUsage && state.usage) yield usageChunk(state);
  yield "[DONE]";
}

function chunk(state, delta, finish) {
  return {
    id: state.id,
    object: "chat.completion.chunk",
    created: state.created,
    model: state.model,
    choices: [{ index: 0, delta, finish_reason: finish }],
  };
}

function usageChunk(state) {
  const input = state.usage.input_tokens || 0;
  const output = state.usage.output_tokens || 0;
  return {
    id: state.id,
    object: "chat.completion.chunk",
    created: state.created,
    model: state.model,
    choices: [],
    usage: {
      prompt_tokens: input,
      completion_tokens: output,
      total_tokens:
        state.usage.total_tokens || input + output,
    },
  };
}

/** Anthropic stop_reason -> OpenAI finish_reason; tools always win. */
export function finishReason(stopReason, hasToolCalls) {
  if (hasToolCalls) return "tool_calls";
  if (stopReason === "max_tokens") return "length";
  if (stopReason === "refusal") return "content_filter";
  return "stop";
}
