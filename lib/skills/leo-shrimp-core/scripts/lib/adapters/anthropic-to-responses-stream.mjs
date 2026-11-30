/**
 * Anthropic Messages stream -> OpenAI Responses events.
 *
 * Serves Codex and other Responses clients that the gateway answers from an
 * Anthropic or chat upstream. The event names follow the official Responses
 * streaming contract so the Codex client's own state machine keeps working:
 *   response.created -> output_item.added -> *delta* -> output_item.done
 *   -> response.completed
 *
 * Tool argument fragments are collected and emitted once, complete, at
 * output_item.done — the same reason as everywhere else: a client that parses a
 * partial fragment fails the turn.
 */
export async function* anthropicEventsToResponsesEvents(events, { model = "", responseId = `resp_${Date.now()}` } = {}) {
  const state = {
    model,
    responseId,
    nextOutputIndex: 0,
    textItem: null,
    reasoningItem: null,
    toolByBlock: new Map(),
    stopReason: null,
    usage: null,
    createdSent: false,
    sawOutput: false,
    failure: null,
  };

  for await (const event of events) {
    const type = event?.type;

    if (type === "message_start") {
      yield* created(state);
      continue;
    }

    if (type === "content_block_start") {
      const block = event.content_block || {};
      if (block.type === "text") {
        if (block.text) yield* textDelta(state, String(block.text));
      } else if (block.type === "thinking") {
        if (block.thinking) yield* reasoningDelta(state, String(block.thinking));
      } else if (block.type === "tool_use") {
        const item = openTool(state, event.index, block);
        yield outputItemAdded(state, item);
      }
      continue;
    }

    if (type === "content_block_delta") {
      const delta = event.delta || {};
      if (delta.type === "text_delta" && delta.text) {
        yield* textDelta(state, String(delta.text));
      } else if (delta.type === "thinking_delta" && delta.thinking) {
        yield* reasoningDelta(state, String(delta.thinking));
      } else if (delta.type === "input_json_delta" && delta.partial_json) {
        const item = state.toolByBlock.get(event.index);
        if (item) item.arguments += String(delta.partial_json);
      }
      continue;
    }

    if (type === "content_block_stop") {
      const item = state.toolByBlock.get(event.index);
      if (item) yield* toolDone(state, item);
      continue;
    }

    if (type === "error") {
      // Anthropic ends a failed stream with an `error` event. Reporting
      // response.completed afterwards would hand the client a successful,
      // empty answer; response.failed makes it retry instead.
      state.failure = {
        code: event.error?.type || "upstream_error",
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

  yield* closeItems(state);
  if (state.failure) {
    yield {
      type: "response.failed",
      response: {
        id: state.responseId,
        object: "response",
        model: state.model,
        status: "failed",
        // The Responses contract names this field `code`; `type` mirrors it so
        // clients that read either spelling see the provider's error family.
        error: { code: state.failure.code, type: state.failure.code, message: state.failure.message },
      },
    };
    return;
  }
  yield {
    type: "response.completed",
    response: {
      id: state.responseId,
      object: "response",
      model: state.model,
      status: state.stopReason === "max_tokens" ? "incomplete" : "completed",
      output: outputItems(state),
      usage: {
        input_tokens: state.usage?.input_tokens || 0,
        output_tokens: state.usage?.output_tokens || 0,
        total_tokens: (state.usage?.input_tokens || 0) + (state.usage?.output_tokens || 0),
      },
    },
  };
}

function* created(state) {
  if (state.createdSent) return;
  state.createdSent = true;
  yield {
    type: "response.created",
    response: { id: state.responseId, object: "response", model: state.model, status: "in_progress", output: [] },
  };
}

function* textDelta(state, text) {
  yield* created(state);
  if (!state.textItem) {
    state.textItem = { outputIndex: state.nextOutputIndex++, text: "" };
    yield {
      type: "response.output_item.added",
      output_index: state.textItem.outputIndex,
      item: { id: `msg_${state.responseId}`, type: "message", role: "assistant", content: [] },
    };
  }
  state.sawOutput = true;
  state.textItem.text += text;
  yield {
    type: "response.output_text.delta",
    output_index: state.textItem.outputIndex,
    content_index: 0,
    item_id: `msg_${state.responseId}`,
    delta: text,
  };
}

function* reasoningDelta(state, text) {
  yield* created(state);
  if (!state.reasoningItem) {
    state.reasoningItem = { outputIndex: state.nextOutputIndex++, text: "" };
    yield {
      type: "response.output_item.added",
      output_index: state.reasoningItem.outputIndex,
      item: { id: `rs_${state.responseId}`, type: "reasoning", summary: [] },
    };
  }
  state.sawOutput = true;
  state.reasoningItem.text += text;
  yield {
    type: "response.reasoning_summary_text.delta",
    output_index: state.reasoningItem.outputIndex,
    summary_index: 0,
    item_id: `rs_${state.responseId}`,
    delta: text,
  };
}

function openTool(state, blockIndex, block) {
  const seed = block.input && Object.keys(block.input).length ? JSON.stringify(block.input) : "";
  const item = {
    outputIndex: state.nextOutputIndex++,
    id: `fc_${block.id || state.responseId}_${blockIndex}`,
    callId: block.id,
    name: block.name,
    arguments: seed,
    blockIndex,
  };
  state.toolByBlock.set(blockIndex, item);
  state.sawOutput = true;
  return item;
}

function outputItemAdded(state, item) {
  return {
    type: "response.output_item.added",
    output_index: item.outputIndex,
    item: {
      id: item.id,
      type: "function_call",
      call_id: item.callId,
      name: item.name,
      arguments: "",
    },
  };
}

function toolDone(state, item) {
  const events = [];
  events.push({
    type: "response.function_call_arguments.done",
    output_index: item.outputIndex,
    item_id: item.id,
    arguments: item.arguments || "{}",
  });
  events.push({
    type: "response.output_item.done",
    output_index: item.outputIndex,
    item: {
      id: item.id,
      type: "function_call",
      call_id: item.callId,
      name: item.name,
      arguments: item.arguments || "{}",
      status: "completed",
    },
  });
  item.done = true;
  return events;
}

function* closeItems(state) {
  for (const item of [state.reasoningItem, state.textItem]) {
    if (!item || item.done) continue;
    item.done = true;
    if (item === state.textItem) {
      yield {
        type: "response.output_text.done",
        output_index: item.outputIndex,
        content_index: 0,
        item_id: `msg_${state.responseId}`,
        text: item.text,
      };
      yield {
        type: "response.output_item.done",
        output_index: item.outputIndex,
        item: {
          id: `msg_${state.responseId}`,
          type: "message",
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: item.text, annotations: [] }],
        },
      };
    } else {
      yield {
        type: "response.reasoning_summary_text.done",
        output_index: item.outputIndex,
        summary_index: 0,
        item_id: `rs_${state.responseId}`,
        text: item.text,
      };
      yield {
        type: "response.output_item.done",
        output_index: item.outputIndex,
        item: {
          id: `rs_${state.responseId}`,
          type: "reasoning",
          status: "completed",
          summary: [{ type: "summary_text", text: item.text }],
        },
      };
    }
  }
  // Tools that were opened but never closed (stream truncated) still need an
  // item.done or a Responses client sees a dangling call.
  for (const item of state.toolByBlock.values()) {
    if (item.done) continue;
    for (const event of toolDone(state, item)) yield event;
  }
}

function outputItems(state) {
  const items = [];
  if (state.reasoningItem) {
    items.push({
      id: `rs_${state.responseId}`,
      type: "reasoning",
      summary: [{ type: "summary_text", text: state.reasoningItem.text }],
    });
  }
  if (state.textItem) {
    items.push({
      id: `msg_${state.responseId}`,
      type: "message",
      role: "assistant",
      content: [{ type: "output_text", text: state.textItem.text, annotations: [] }],
    });
  }
  for (const item of [...state.toolByBlock.values()].sort((a, b) => a.outputIndex - b.outputIndex)) {
    items.push({
      id: item.id,
      type: "function_call",
      call_id: item.callId,
      name: item.name,
      arguments: item.arguments || "{}",
    });
  }
  return items;
}
