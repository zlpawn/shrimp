import { anthropicRequestToChat } from "../adapters/anthropic-request.mjs";
import { chatRequestToAnthropic } from "../adapters/chat-request-to-anthropic.mjs";
import { chatResponseToAnthropic } from "../adapters/chat-response.mjs";
import { chatStreamToAnthropicEvents } from "../adapters/chat-stream.mjs";
import { anthropicStreamToEvents } from "../adapters/anthropic-events.mjs";
import { anthropicEventsToChatChunks } from "../adapters/anthropic-to-chat-stream.mjs";
import { anthropicRequestToResponses, sanitizeResponsesInput } from "../adapters/responses-request.mjs";
import { responsesToAnthropicMessage } from "../adapters/responses-response.mjs";
import { responsesStreamToAnthropicEvents } from "../adapters/responses-stream.mjs";
import { anthropicEventsToResponsesEvents } from "../adapters/anthropic-to-responses-stream.mjs";
import { responsesRequestToAnthropic } from "../adapters/responses-request-to-anthropic.mjs";
import {
  anthropicMessageToChatCompletion,
  chatCompletionToResponses,
  responsesToChatCompletion,
} from "../adapters/chat-response-from-anthropic.mjs";
import { writeSse, sendJson, sendSseHeaders, endSse, relayStream } from "./http.mjs";
import { wireProtocolOf } from "./protocols.mjs";

/**
 * Serve one request through the protocol matrix.
 *
 * `clientProtocol` is what the caller speaks; `wireProtocolOf(route.endpoint)`
 * is what the endpoint speaks. The body the fallbacks and the search loop work
 * on is always in the *client's* dialect: a request whose endpoint speaks the
 * same protocol is forwarded untouched apart from the resolved model name, so
 * provider-specific fields (hosted tools, Responses `instructions`, chat system
 * prompts) survive. Cross-protocol requests go through Anthropic Messages as
 * the pivot, which is why only 2N converters are needed instead of N².
 */
export async function serve({ res, body, route, clientProtocol, upstream, search, vision, logger, signal, requestKey }) {
  const upstreamProtocol = wireProtocolOf(route.endpoint);
  const wantsStream = Boolean(body?.stream);
  const sameProtocol = clientProtocol === upstreamProtocol;

  // Normalize once to the client's own dialect plus the resolved model: the
  // client sends a public alias (`deepseek-v4.1-flash-od`) and the provider only
  // knows the real one, so even a pass-through request is rewritten here.
  let request = withResolvedModel(body, route);

  // Vision fallback needs one shape to look at. Cross-protocol requests already
  // go through the pivot; same-protocol ones are inspected in their own dialect.
  let visionApplied = false;
  if (vision) {
    const visioned = await vision.prepare({ body: request, route, signal });
    visionApplied = visioned !== request;
    request = visioned;
  }

  const prepared = search
    ? await search.prepare({ body: request, route, protocol: clientProtocol, signal })
    : { body: request, injected: false };
  request = prepared.body;
  const passThrough = sameProtocol && !prepared.injected;

  const call = (streamed) => callUpstream({
    upstream,
    route,
    protocol: upstreamProtocol,
    body: toUpstreamRequest(request, clientProtocol, upstreamProtocol, route),
    stream: streamed,
    signal,
    requestKey,
  });

  logger?.info("gateway_request", {
    client: route.client,
    client_protocol: clientProtocol,
    upstream_protocol: upstreamProtocol,
    endpoint: route.endpoint.id,
    requested_model: body?.model || null,
    resolved_model: route.upstreamModel,
    stream: wantsStream,
    pass_through: passThrough,
    search_injected: Boolean(prepared.injected),
    vision_fallback: visionApplied,
  });

  // Search runs the tool loop itself, which needs non-streamed turns to inspect
  // the model's calls. The finished answer is replayed as a stream if asked.
  if (prepared.injected) {
    return serveWithSearch({ res, prepared, route, clientProtocol, upstreamProtocol, wantsStream, logger, upstream, body, signal, requestKey });
  }

  const response = await call(wantsStream);
  if (!response.ok) return relayError(res, response);

  if (!wantsStream) {
    const payload = await response.json();
    // Some Responses providers (notably 智谱) answer auth/quota failures with
    // HTTP 200 and an error envelope in the body. Forwarding that as an empty
    // success would make the client believe the model refused to speak.
    const embedded = embeddedError(payload, upstreamProtocol);
    if (embedded) return sendJson(res, embedded.status, embedded.body);
    sendJson(res, 200, convertResponse(payload, upstreamProtocol, clientProtocol, body?.model));
    return;
  }

  // A "stream" answered with JSON means the provider rejected the request
  // before starting a stream; relay it as the error it is.
  if (!isEventStream(response)) {
    const payload = await response.json().catch(() => null);
    const embedded = payload && embeddedError(payload, upstreamProtocol);
    if (embedded) return sendJson(res, embedded.status, embedded.body);
    return sendJson(res, 502, {
      error: { type: "upstream_error", message: "Upstream did not return an event stream." },
    });
  }

  sendSseHeaders(res);
  // Untouched same-protocol stream: forward the provider's frames verbatim.
  if (passThrough) {
    await relayStream(res, response.body, signal);
    return;
  }
  const events = upstreamEvents(response.body, upstreamProtocol, body?.model, signal);
  await renderStream({ res, events, clientProtocol, body, model: body?.model });
}

/**
 * The loop speaks the client's dialect, so `call` converts the request out and
 * the answer back in: a chat client with an Anthropic endpoint still gets
 * `choices[0].message.tool_calls` from the loop.
 */
async function serveWithSearch({ res, prepared, route, clientProtocol, upstreamProtocol, wantsStream, logger, upstream, body, signal, requestKey }) {
  const searchCall = async (dialectBody) => {
    const response = await callUpstream({
      upstream,
      route,
      protocol: upstreamProtocol,
      body: toUpstreamRequest(dialectBody, clientProtocol, upstreamProtocol, route),
      stream: false,
      signal,
      requestKey,
    });
    if (!response.ok) return { ok: false, response };

    const payload = await response.json();
    const embedded = embeddedError(payload, upstreamProtocol);
    if (embedded) return { ok: false, response: asResponse(embedded.status, embedded.body) };
    return { ok: true, message: convertResponse(payload, upstreamProtocol, clientProtocol, body?.model) };
  };

  const outcome = await prepared.run({ call: searchCall, logger, signal });
  if (!outcome.ok) return relayError(res, outcome.response);

  const message = outcome.message;
  if (!wantsStream) {
    sendJson(res, 200, message);
    return;
  }
  sendSseHeaders(res);
  const events = messageEvents(message, clientProtocol, body?.model);
  await renderStream({ res, events, clientProtocol, body, model: body?.model });
}

/* ------------------------------------------------------------------ inbound */

function withResolvedModel(body, route) {
  return { ...body, model: route.upstreamModel };
}

/** Client dialect -> endpoint dialect. Same dialect passes through untouched. */
function toUpstreamRequest(body, clientProtocol, upstreamProtocol, route) {
  if (clientProtocol === upstreamProtocol) return body;

  if (clientProtocol === "anthropic") {
    return upstreamProtocol === "chat"
      ? anthropicRequestToChat(body, route.upstreamModel)
      : responsesFromAnthropicRequest(anthropicRequestToResponses(body, route.upstreamModel), route);
  }
  if (clientProtocol === "chat") {
    const pivot = chatRequestToAnthropic(body, route.upstreamModel);
    return upstreamProtocol === "anthropic"
      ? pivot
      : responsesFromAnthropicRequest(anthropicRequestToResponses(pivot, route.upstreamModel), route);
  }
  // Responses client.
  const pivot = responsesRequestToAnthropic(body, route.upstreamModel);
  return upstreamProtocol === "anthropic" ? pivot : anthropicRequestToChat(pivot, route.upstreamModel);
}

function responsesFromAnthropicRequest(converted, route) {
  return route.endpoint?.capabilities?.sanitize_dangling_tool_calls
    ? sanitizeResponsesInput(converted)
    : converted;
}

async function callUpstream({ upstream, route, protocol, body, stream, signal, requestKey }) {
  const payload = { ...body, stream };
  const call = { endpoint: route.endpoint, body: payload, signal, requestKey };
  if (protocol === "anthropic") return upstream.anthropic(call);
  if (protocol === "chat") return upstream.chat(call);
  return upstream.responses(call);
}

/* ----------------------------------------------------------------- response */

function convertResponse(payload, upstreamProtocol, clientProtocol, requestedModel) {
  if (upstreamProtocol === clientProtocol) {
    // Same dialect, but the provider echoes the upstream model name. Clients
    // match the answer to the model they asked for, so restore it.
    return requestedModel && payload && typeof payload === "object"
      ? { ...payload, model: requestedModel }
      : payload;
  }
  if (clientProtocol === "chat") {
    return upstreamProtocol === "anthropic"
      ? anthropicMessageToChatCompletion(payload, requestedModel)
      : responsesToChatCompletion(payload, requestedModel);
  }
  if (clientProtocol === "anthropic") {
    return upstreamProtocol === "chat"
      ? chatResponseToAnthropic(payload, requestedModel)
      : responsesToAnthropicMessage(payload, requestedModel);
  }
  // Responses client: go through the chat shape, which both sources already have.
  const chat = upstreamProtocol === "anthropic"
    ? anthropicMessageToChatCompletion(payload, requestedModel)
    : upstreamProtocol === "chat"
      ? payload
      : responsesToChatCompletion(payload, requestedModel);
  return chatCompletionToResponses(chat, requestedModel);
}

/* ------------------------------------------------------------------- stream */

async function* upstreamEvents(readable, upstreamProtocol, requestedModel, signal) {
  if (upstreamProtocol === "anthropic") {
    yield* anthropicStreamToEvents(readable, { signal });
    return;
  }
  if (upstreamProtocol === "chat") {
    yield* chatStreamToAnthropicEvents(readable, { requestedModel, signal });
    return;
  }
  yield* responsesStreamToAnthropicEvents(readable, { requestedModel, signal });
}

async function renderStream({ res, events, clientProtocol, body, model }) {
  if (clientProtocol === "anthropic") {
    for await (const event of events) writeSse(res, event);
    endSse(res);
    return;
  }
  if (clientProtocol === "chat") {
    const includeUsage = Boolean(body?.stream_options?.include_usage);
    for await (const chunk of anthropicEventsToChatChunks(events, { model, includeUsage })) writeSse(res, chunk);
    endSse(res);
    return;
  }
  for await (const event of anthropicEventsToResponsesEvents(events, { model })) writeSse(res, event);
  endSse(res);
}

/** Event stream for a finished message, in the client's dialect. */
async function* messageEvents(message, clientProtocol, requestedModel) {
  if (clientProtocol === "anthropic") {
    yield* replayAnthropicMessage(message);
    return;
  }
  if (clientProtocol === "chat") {
    const chat = anthropicMessageToChatCompletion(message, requestedModel);
    yield* replayChatCompletion(chat);
    return;
  }
  yield* replayResponsesObject(chatCompletionToResponses(anthropicMessageToChatCompletion(message, requestedModel), requestedModel));
}

/** Turn a finished Anthropic message into the event stream a client expects. */
async function* replayAnthropicMessage(message) {
  yield {
    type: "message_start",
    message: {
      id: message.id,
      type: "message",
      role: "assistant",
      model: message.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: message.usage?.input_tokens || 0, output_tokens: 0 },
    },
  };
  for (const [index, block] of (message.content || []).entries()) {
    yield { type: "content_block_start", index, content_block: blockStart(block) };
    const delta = blockDelta(block);
    if (delta) yield { type: "content_block_delta", index, delta };
    yield { type: "content_block_stop", index };
  }
  yield {
    type: "message_delta",
    delta: { stop_reason: message.stop_reason || "end_turn", stop_sequence: null },
    usage: message.usage || { input_tokens: 0, output_tokens: 0 },
  };
  yield { type: "message_stop" };
}

function blockStart(block) {
  if (block.type === "text") return { type: "text", text: "" };
  if (block.type === "thinking") return { type: "thinking", thinking: "", signature: "" };
  return { ...block, input: {} };
}

function blockDelta(block) {
  if (block.type === "text" && block.text) return { type: "text_delta", text: block.text };
  if (block.type === "thinking" && block.thinking) return { type: "thinking_delta", thinking: block.thinking };
  if (block.type === "tool_use") return { type: "input_json_delta", partial_json: JSON.stringify(block.input ?? {}) };
  return null;
}

async function* replayChatCompletion(completion) {
  const { id, created, model, choices, usage } = completion;
  const message = choices?.[0]?.message || {};
  const base = { id, object: "chat.completion.chunk", created, model };

  yield { ...base, choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }] };
  if (message.reasoning_content) {
    yield { ...base, choices: [{ index: 0, delta: { reasoning_content: message.reasoning_content }, finish_reason: null }] };
  }
  if (message.content) {
    yield { ...base, choices: [{ index: 0, delta: { content: message.content }, finish_reason: null }] };
  }
  for (const [index, call] of (message.tool_calls || []).entries()) {
    yield { ...base, choices: [{ index: 0, delta: { tool_calls: [{ index, ...call }] }, finish_reason: null }] };
  }
  yield { ...base, choices: [{ index: 0, delta: {}, finish_reason: choices?.[0]?.finish_reason || "stop" }] };
  if (usage) yield { ...base, choices: [], usage };
  yield "[DONE]";
}

async function* replayResponsesObject(response) {
  const itemId = (index) => `${response.id}_item_${index}`;
  yield {
    type: "response.created",
    response: { id: response.id, object: "response", model: response.model, status: "in_progress", output: [] },
  };
  for (const [index, item] of (response.output || []).entries()) {
    if (item.type === "message") {
      const text = item.content?.[0]?.text || "";
      yield { type: "response.output_item.added", output_index: index, item: { id: itemId(index), type: "message", role: "assistant", content: [] } };
      if (text) yield { type: "response.output_text.delta", output_index: index, content_index: 0, item_id: itemId(index), delta: text };
      yield { type: "response.output_text.done", output_index: index, content_index: 0, item_id: itemId(index), text };
      yield { type: "response.output_item.done", output_index: index, item: { ...item, id: itemId(index) } };
      continue;
    }
    if (item.type === "reasoning") {
      const text = item.summary?.[0]?.text || "";
      yield { type: "response.output_item.added", output_index: index, item: { id: itemId(index), type: "reasoning", summary: [] } };
      yield { type: "response.reasoning_summary_text.done", output_index: index, summary_index: 0, item_id: itemId(index), text };
      yield { type: "response.output_item.done", output_index: index, item: { ...item, id: itemId(index) } };
      continue;
    }
    if (item.type === "function_call") {
      const itemIdValue = item.id || itemId(index);
      yield { type: "response.output_item.added", output_index: index, item: { id: itemIdValue, type: "function_call", call_id: item.call_id, name: item.name, arguments: "" } };
      yield { type: "response.function_call_arguments.done", output_index: index, item_id: itemIdValue, arguments: item.arguments || "{}" };
      yield { type: "response.output_item.done", output_index: index, item: { ...item, id: itemIdValue, status: "completed" } };
    }
  }
  yield { type: "response.completed", response };
}

/* ------------------------------------------------------------------ errors */

/** A stream is only a stream if the provider said so; unknown counts as JSON. */
function isEventStream(response) {
  const get = response.headers?.get;
  if (typeof get !== "function") return true;
  return String(get.call(response.headers, "content-type") || "").includes("text/event-stream");
}

/**
 * Detect an error envelope delivered inside a 200 response. A real success
 * always carries `output` (Responses) or `choices` (chat); a body with neither
 * and a `success:false` / numeric `code` is a provider-side failure.
 */
export function embeddedError(payload, upstreamProtocol) {
  if (!payload || typeof payload !== "object") return null;
  const failed = payload.success === false
    || (typeof payload.code === "number" && payload.code >= 400)
    || (typeof payload.code === "string" && /error|invalid|unauthor/i.test(payload.code));
  if (!failed) return null;
  if (upstreamProtocol === "responses" && Array.isArray(payload.output)) return null;
  if (upstreamProtocol === "chat" && Array.isArray(payload.choices)) return null;

  const status = typeof payload.code === "number" && payload.code >= 400 && payload.code < 600 ? payload.code : 502;
  return {
    status,
    body: {
      error: {
        type: "upstream_error",
        message: payload.msg || payload.message || payload.error?.message || "Upstream rejected the request.",
        upstream_code: payload.code ?? null,
      },
    },
  };
}

/** Present an already-decided error as a Response so one relay path serves all. */
function asResponse(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Forward an upstream error verbatim-ish; never leak the API key. */
export async function relayError(res, response) {
  const text = await response.text().catch(() => "");
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = { error: { type: "upstream_error", message: text || `Upstream ${response.status}` } };
  }
  sendJson(res, response.status || 502, payload);
}
