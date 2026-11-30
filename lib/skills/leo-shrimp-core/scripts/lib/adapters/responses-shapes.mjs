/**
 * OpenAI Responses wire shapes shared by every converter.
 *
 * One place for the item vocabulary so request, response, and stream modules
 * cannot disagree about what a `function_call_output` looks like.
 */

/** Responses text parts are `input_text` when sent, `output_text` when received. */
export function textTypeFor(role) {
  return role === "assistant" ? "output_text" : "input_text";
}

export function responseOutputText(output) {
  if (!Array.isArray(output)) return "";
  return output
    .filter((item) => item?.type === "message")
    .flatMap((item) => (Array.isArray(item.content) ? item.content : []))
    .filter((part) => part?.type === "output_text" || part?.type === "text")
    .map((part) => part.text || "")
    .join("");
}

export function responseToolCalls(output) {
  if (!Array.isArray(output)) return [];
  return output
    .filter((item) => item?.type === "function_call" || item?.type === "custom_tool_call")
    .map((item) => ({
      id: item.call_id || item.id || `call_${Date.now()}`,
      name: item.name || "tool",
      arguments: typeof item.arguments === "string"
        ? item.arguments
        : typeof item.input === "string"
          ? item.input
          : JSON.stringify(item.arguments ?? item.input ?? {}),
    }));
}

export function responseReasoningText(output) {
  if (!Array.isArray(output)) return "";
  let text = "";
  for (const item of output) {
    if (item?.type !== "reasoning") continue;
    if (Array.isArray(item.summary)) {
      for (const part of item.summary) text += part?.text || "";
    } else if (Array.isArray(item.content)) {
      for (const part of item.content) text += part?.text || part?.reasoning_text || "";
    } else if (typeof item.text === "string") {
      text += item.text;
    }
  }
  return text;
}
