import assert from "node:assert/strict";
import test from "node:test";
import { responsesStreamToAnthropicEvents } from "../scripts/lib/adapters/responses-stream.mjs";

function sseResponse(events) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`));
      }
      controller.close();
    },
  });
}

async function collect(generator) {
  const out = [];
  for await (const event of generator) out.push(event);
  return out;
}

async function anthropicOf(events, requestedModel = "m") {
  return collect(responsesStreamToAnthropicEvents(sseResponse(events), { requestedModel }));
}

test("incremental responses events stream text live", async () => {
  const events = await anthropicOf([
    { type: "response.created", response: { id: "resp_1", model: "up" } },
    { type: "response.output_item.added", output_index: 0, item: { type: "message", role: "assistant", content: [] } },
    { type: "response.output_text.delta", output_index: 0, delta: "he" },
    { type: "response.output_text.delta", output_index: 0, delta: "llo" },
    { type: "response.completed", response: { id: "resp_1", status: "completed", output: [], usage: { input_tokens: 2, output_tokens: 3 } } },
  ]);

  const text = events
    .filter((event) => event.type === "content_block_delta" && event.delta.type === "text_delta")
    .map((event) => event.delta.text);
  assert.deepEqual(text, ["he", "llo"]);
  assert.equal(events.at(-2).type, "message_delta");
  assert.equal(events.at(-1).type, "message_stop");
});

test("streamed tool calls arrive as one complete, valid JSON block", async () => {
  const events = await anthropicOf([
    { type: "response.created", response: { id: "resp_1" } },
    { type: "response.output_item.added", output_index: 0, item: { type: "function_call", call_id: "c1", name: "search" } },
    { type: "response.function_call_arguments.delta", output_index: 0, delta: '{"q":' },
    { type: "response.function_call_arguments.delta", output_index: 0, delta: '"x"}' },
    { type: "response.completed", response: { status: "completed", output: [] } },
  ]);

  const start = events.find((event) => event.type === "content_block_start" && event.content_block.type === "tool_use");
  assert.equal(start.content_block.id, "c1");
  assert.equal(start.content_block.name, "search");
  const args = events
    .filter((event) => event.delta?.type === "input_json_delta")
    .map((event) => event.delta.partial_json)
    .join("");
  assert.deepEqual(JSON.parse(args), { q: "x" });
  assert.equal(events.at(-2).delta.stop_reason, "tool_use");
});

test("a provider that only sends response.completed still produces content", async () => {
  const events = await anthropicOf([
    {
      type: "response.completed",
      response: {
        id: "resp_2",
        status: "completed",
        output: [
          { type: "message", content: [{ type: "output_text", text: "final answer" }] },
          { type: "function_call", call_id: "c9", name: "f", arguments: '{"a":1}' },
        ],
        usage: { input_tokens: 4, output_tokens: 5 },
      },
    },
  ]);

  const text = events.filter((event) => event.delta?.type === "text_delta").map((event) => event.delta.text).join("");
  assert.equal(text, "final answer");
  const args = events.filter((event) => event.delta?.type === "input_json_delta").map((event) => event.delta.partial_json).join("");
  assert.deepEqual(JSON.parse(args), { a: 1 });
  assert.equal(events.at(-2).usage.output_tokens, 5);
});

test("garbage tool arguments never break the block", async () => {
  const events = await anthropicOf([
    { type: "response.output_item.added", output_index: 0, item: { type: "function_call", call_id: "c1", name: "f" } },
    { type: "response.function_call_arguments.delta", output_index: 0, delta: '{"trunc' },
    { type: "response.completed", response: { status: "completed", output: [] } },
  ]);
  const args = events.filter((event) => event.delta?.type === "input_json_delta").map((event) => event.delta.partial_json).join("");
  assert.doesNotThrow(() => JSON.parse(args));
  assert.equal(JSON.parse(args).raw, '{"trunc');
});

test("response.failed becomes an anthropic error event", async () => {
  const events = await anthropicOf([
    { type: "response.created", response: { id: "r" } },
    { type: "response.failed", response: { status: "failed", error: { code: "rate_limit", message: "slow down" } } },
  ]);
  const error = events.find((event) => event.type === "error");
  assert.equal(error.error.type, "rate_limit");
  assert.equal(error.error.message, "slow down");
});

test("an incomplete response maps to max_tokens", async () => {
  const events = await anthropicOf([
    { type: "response.output_text.delta", delta: "cut" },
    { type: "response.completed", response: { status: "incomplete", output: [] } },
  ]);
  assert.equal(events.at(-2).delta.stop_reason, "max_tokens");
});
