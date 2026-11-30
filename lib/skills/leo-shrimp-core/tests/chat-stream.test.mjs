import assert from "node:assert/strict";
import test from "node:test";
import { chatStreamToAnthropicEvents, streamChatAsAnthropic } from "../scripts/lib/adapters/chat-stream.mjs";
import { anthropicEventsToChatChunks } from "../scripts/lib/adapters/anthropic-to-chat-stream.mjs";
import { anthropicEventsToResponsesEvents } from "../scripts/lib/adapters/anthropic-to-responses-stream.mjs";

/** Collect SSE frames written to a fake response. */
function fakeRes() {
  const frames = [];
  return {
    writableEnded: false,
    frames,
    write(chunk) {
      for (const raw of String(chunk).split("\n\n")) {
        if (!raw.trim()) continue;
        const event = /^event: (.+)$/m.exec(raw)?.[1] || null;
        const data = /^data: (.+)$/m.exec(raw)?.[1];
        frames.push({ event, data: data ? safeJson(data) : null });
      }
    },
    end() { this.writableEnded = true; },
  };
}

function safeJson(text) {
  try { return JSON.parse(text); } catch { return text; }
}

function sseResponse(chunks) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
}

const chunk = (delta, finish = null, usage) => ({
  id: "c1", object: "chat.completion.chunk",
  choices: [{ index: 0, delta, finish_reason: finish }],
  ...(usage ? { usage } : {}),
});

test("text deltas share a single content block, with event names set", async () => {
  const res = fakeRes();
  await streamChatAsAnthropic({
    readable: sseResponse([chunk({ content: "he" }), chunk({ content: "llo" }), chunk({}, "stop", { prompt_tokens: 4, completion_tokens: 2 })]),
    res,
    requestedModel: "m",
  });

  const types = res.frames.map((frame) => frame.data.type);
  assert.deepEqual(types, [
    "message_start",
    "content_block_start",
    "content_block_delta",
    "content_block_delta",
    "content_block_stop",
    "message_delta",
    "message_stop",
  ]);
  assert.ok(res.frames.every((frame) => frame.event === frame.data.type));
  assert.deepEqual(
    res.frames.filter((f) => f.data.type === "content_block_delta").map((f) => f.data.delta.text),
    ["he", "llo"],
  );
  assert.equal(res.frames.at(-2).data.usage.output_tokens, 2);
});

test("tool call arguments stream as input_json_delta", async () => {
  const res = fakeRes();
  await streamChatAsAnthropic({
    readable: sseResponse([
      chunk({ tool_calls: [{ index: 0, id: "t1", function: { name: "search", arguments: "{\"q\":" } }] }),
      chunk({ tool_calls: [{ index: 0, function: { arguments: "\"x\"}" } }] }),
      chunk({}, "tool_calls"),
    ]),
    res,
    requestedModel: "m",
  });

  const start = res.frames.find((f) => f.data.type === "content_block_start");
  assert.deepEqual(start.data.content_block, { type: "tool_use", id: "t1", name: "search", input: {} });
  const deltas = res.frames.filter((f) => f.data.delta?.type === "input_json_delta");
  assert.equal(deltas.map((f) => f.data.delta.partial_json).join(""), "{\"q\":\"x\"}");
  assert.equal(res.frames.at(-2).data.delta.stop_reason, "tool_use");
});

test("an empty upstream still yields a well-formed message", async () => {
  const res = fakeRes();
  await streamChatAsAnthropic({ readable: sseResponse([]), res, requestedModel: "m" });
  const types = res.frames.map((frame) => frame.data.type);
  assert.equal(types[0], "message_start");
  assert.equal(types.at(-1), "message_stop");
});

test("fragmented tool arguments stay valid JSON even when the upstream sends garbage", async () => {
  const res = fakeRes();
  await streamChatAsAnthropic({
    readable: sseResponse([
      chunk({ tool_calls: [{ index: 0, id: "t1", function: { name: "edit", arguments: '{"path":"/tmp/a' } }] }),
      chunk({ tool_calls: [{ index: 0, function: { arguments: '",' } }] }),
      chunk({}, "tool_calls"),
    ]),
    res,
    requestedModel: "m",
  });
  const partial = res.frames
    .filter((f) => f.data.delta?.type === "input_json_delta")
    .map((f) => f.data.delta.partial_json)
    .join("");
  assert.doesNotThrow(() => JSON.parse(partial));
  assert.equal(JSON.parse(partial).raw, '{"path":"/tmp/a",');
});

test("tool calls without an index stay separate instead of merging", async () => {
  const res = fakeRes();
  await streamChatAsAnthropic({
    readable: sseResponse([
      chunk({ tool_calls: [{ id: "t1", function: { name: "a", arguments: "{}" } }] }),
      chunk({ tool_calls: [{ id: "t2", function: { name: "b", arguments: "{}" } }] }),
      chunk({}, "tool_calls"),
    ]),
    res,
    requestedModel: "m",
  });
  const starts = res.frames.filter((f) => f.data.type === "content_block_start");
  assert.deepEqual(starts.map((f) => f.data.content_block.name), ["a", "b"]);
});

test("a tool call forces stop_reason tool_use even when upstream says stop", async () => {
  const res = fakeRes();
  await streamChatAsAnthropic({
    readable: sseResponse([
      chunk({ tool_calls: [{ index: 0, id: "t1", function: { name: "search", arguments: '{"q":"x"}' } }] }),
      chunk({}, "stop"),
    ]),
    res,
    requestedModel: "m",
  });
  assert.equal(res.frames.at(-2).data.delta.stop_reason, "tool_use");
});

test("thinking deltas open their own block and close before text", async () => {
  const res = fakeRes();
  await streamChatAsAnthropic({
    readable: sseResponse([chunk({ reasoning_content: "hmm" }), chunk({ content: "answer" }), chunk({}, "stop")]),
    res,
    requestedModel: "m",
  });
  const types = res.frames.map((f) => f.data.type);
  const firstStop = types.indexOf("content_block_stop");
  const textStart = res.frames.findIndex((f) => f.data.type === "content_block_start" && f.data.content_block.type === "text");
  assert.ok(firstStop > 0 && textStart > firstStop, "thinking block must close before text opens");
  assert.equal(res.frames.find((f) => f.data.content_block?.type === "thinking").data.content_block.signature, "");
});

/* ------------------------------------------------ chat -> anthropic -> chat */

test("anthropic events render back into chat chunks with tool indexes", async () => {
  const events = chatStreamToAnthropicEvents(sseResponse([
    chunk({ content: "ok" }),
    chunk({ tool_calls: [{ index: 0, id: "t1", function: { name: "f", arguments: '{"a":1}' } }] }),
    chunk({}, "tool_calls", { prompt_tokens: 3, completion_tokens: 4 }),
  ]), { requestedModel: "m" });

  const chunks = [];
  for await (const c of anthropicEventsToChatChunks(events, { model: "m" })) chunks.push(c);
  const content = chunks.filter((c) => c?.choices?.[0]?.delta?.content).map((c) => c.choices[0].delta.content);
  assert.deepEqual(content, ["ok"]);
  const call = chunks.find((c) => c?.choices?.[0]?.delta?.tool_calls);
  assert.equal(call.choices[0].delta.tool_calls[0].id, "t1");
  assert.equal(chunks.at(-1), "[DONE]");
  const finish = chunks.at(-2);
  assert.equal(finish.choices[0].finish_reason, "tool_calls");
});

/* ------------------------------------------- anthropic -> responses events */

async function* anthropicEvents(list) {
  for (const event of list) yield event;
}

const ANTHROPIC_TEXT_AND_TOOL = [
  { type: "message_start", message: { id: "m1", model: "m", usage: { input_tokens: 5, output_tokens: 0 } } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } },
  { type: "content_block_stop", index: 0 },
  { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "t1", name: "search", input: {} } },
  { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"q":"x"}' } },
  { type: "content_block_stop", index: 1 },
  { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { input_tokens: 5, output_tokens: 3 } },
  { type: "message_stop" },
];

test("anthropic events become Responses events in the official order", async () => {
  const events = [];
  for await (const e of anthropicEventsToResponsesEvents(anthropicEvents(ANTHROPIC_TEXT_AND_TOOL), { model: "m" })) events.push(e);
  const names = events.map((event) => event.type);
  assert.equal(names[0], "response.created");
  assert.equal(names.at(-1), "response.completed");
  assert.ok(names.indexOf("response.output_item.added") < names.indexOf("response.output_text.delta"));
  assert.ok(names.includes("response.function_call_arguments.done"));
});

test("responses tool arguments are emitted once and complete", async () => {
  const events = [];
  for await (const e of anthropicEventsToResponsesEvents(anthropicEvents(ANTHROPIC_TEXT_AND_TOOL), { model: "m" })) events.push(e);
  const done = events.find((event) => event.type === "response.function_call_arguments.done");
  assert.equal(done.arguments, '{"q":"x"}');
  const completed = events.at(-1);
  const tool = completed.response.output.find((item) => item.type === "function_call");
  assert.equal(tool.arguments, '{"q":"x"}');
  assert.equal(tool.call_id, "t1");
});

test("responses.completed carries usage and the final output list", async () => {
  const events = [];
  for await (const e of anthropicEventsToResponsesEvents(anthropicEvents(ANTHROPIC_TEXT_AND_TOOL), { model: "m" })) events.push(e);
  const completed = events.at(-1).response;
  assert.equal(completed.status, "completed");
  assert.equal(completed.usage.input_tokens, 5);
  assert.equal(completed.usage.output_tokens, 3);
  assert.deepEqual(completed.output.map((item) => item.type), ["message", "function_call"]);
});
