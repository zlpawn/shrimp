/**
 * Dialect-aware pieces of the web_search loop.
 *
 * `gateway/search/index.mjs` owns the *policy* (when to take over a turn, how
 * many rounds) and must not know how a tool call is spelled. Everything here is
 * the only dialect-aware part, and it always works in the **client's** dialect:
 * that is the body the loop receives and the object it hands back, so a
 * same-protocol request never round-trips through the pivot.
 */

export function searchToolFor(protocol, tool) {
  if (protocol === "chat") {
    return {
      type: "function",
      function: { name: tool.name, description: tool.description, parameters: tool.parameters },
    };
  }
  if (protocol === "responses") {
    return { type: "function", name: tool.name, description: tool.description, parameters: tool.parameters };
  }
  return { name: tool.name, description: tool.description, input_schema: tool.parameters };
}

/** Append the search tool, leaving any client-declared tools intact. */
export function injectSearchTool(body, protocol, tool) {
  return { ...body, tools: [...(body.tools || []), searchToolFor(protocol, tool)] };
}

/**
 * Every tool call in a response, normalized to `{ id, name, input }`.
 * `input` is parsed when the dialect carries arguments as a string.
 */
export function toolCallsIn(raw, protocol) {
  if (protocol === "chat") {
    const calls = raw?.choices?.[0]?.message?.tool_calls || [];
    return calls.map((call) => ({
      id: call?.id,
      name: call?.function?.name,
      input: parseArguments(call?.function?.arguments),
    }));
  }
  if (protocol === "responses") {
    return (raw?.output || [])
      .filter((item) => item?.type === "function_call" || item?.type === "custom_tool_call")
      .map((item) => ({
        id: item.call_id || item.id,
        name: item.name,
        input: parseArguments(item.arguments ?? item.input),
      }));
  }
  return (raw?.content || [])
    .filter((block) => block?.type === "tool_use")
    .map((block) => ({ id: block.id, name: block.name, input: block.input || {} }));
}

/**
 * Append one tool exchange to the conversation. `raw` is the provider response
 * in the client's dialect, `results` is `[{ call, output }]`.
 *
 * `tool_choice` is relaxed to auto: the search turn is over, and a forced choice
 * would make the follow-up call the tool again instead of answering.
 */
export function appendSearchTurn(body, protocol, raw, results) {
  if (protocol === "chat") return appendChat(body, raw, results);
  if (protocol === "responses") return appendResponses(body, raw, results);
  return appendAnthropic(body, raw, results);
}

function appendAnthropic(body, raw, results) {
  return {
    ...body,
    messages: [
      ...(body.messages || []),
      { role: "assistant", content: raw?.content || [] },
      { role: "user", content: results.map(anthropicResult) },
    ],
    tool_choice: relax(body.tool_choice?.type) ?? { type: "auto" },
  };
}

function appendChat(body, raw, results) {
  const message = raw?.choices?.[0]?.message || {};
  return {
    ...body,
    messages: [
      ...(body.messages || []),
      {
        role: "assistant",
        content: message.content ?? null,
        ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}),
      },
      ...results.map(({ call, output }) => ({ role: "tool", tool_call_id: call.id, content: output })),
    ],
    tool_choice: relax(body.tool_choice) ?? "auto",
  };
}

function appendResponses(body, raw, results) {
  // Only function calls are echoed back: reasoning items belong to the provider
  // that produced them and several upstreams reject them as input.
  const calls = (raw?.output || [])
    .filter((item) => item?.type === "function_call" || item?.type === "custom_tool_call")
    .map((item) => ({
      type: "function_call",
      call_id: item.call_id || item.id,
      name: item.name,
      arguments: typeof item.arguments === "string"
        ? item.arguments
        : typeof item.input === "string"
          ? item.input
          : JSON.stringify(item.arguments ?? item.input ?? {}),
    }));
  return {
    ...body,
    input: [
      ...(body.input || []),
      ...calls,
      ...results.map(({ call, output }) => ({ type: "function_call_output", call_id: call.id, output })),
    ],
    tool_choice: relax(body.tool_choice) ?? "auto",
  };
}

function anthropicResult({ call, output }) {
  return { type: "tool_result", tool_use_id: call.id, content: output };
}

/** "any"/"required"/{type:"tool"} -> auto; anything else is already automatic. */
function relax(choice) {
  if (choice == null) return null;
  if (choice === "required") return "auto";
  if (typeof choice === "string") return choice === "auto" ? choice : null;
  if (choice.type === "any" || choice.type === "tool") return "auto";
  return null;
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
