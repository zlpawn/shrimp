import assert from "node:assert/strict";
import test from "node:test";
import { anthropicRequestToChat } from "../scripts/lib/adapters/anthropic-request.mjs";
import { chatResponseToAnthropic } from "../scripts/lib/adapters/chat-response.mjs";

test("system blocks flatten into one system message", () => {
  const out = anthropicRequestToChat({
    system: [{ type: "text", text: "a" }, { type: "text", text: "b" }],
    messages: [{ role: "user", content: "hi" }],
    max_tokens: 16,
  }, "upstream-model");
  assert.deepEqual(out.messages[0], { role: "system", content: "a\n\nb" });
  assert.equal(out.model, "upstream-model");
  assert.equal(out.max_tokens, 16);
});

test("tool_use and tool_result blocks become tool_calls and tool messages", () => {
  const out = anthropicRequestToChat({
    messages: [
      { role: "user", content: "weather?" },
      { role: "assistant", content: [{ type: "text", text: "checking" }, { type: "tool_use", id: "t1", name: "get", input: { q: "x" } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "text", text: "sunny" }] }] },
    ],
  }, "m");
  const assistant = out.messages.find((message) => message.role === "assistant");
  assert.equal(assistant.tool_calls[0].id, "t1");
  assert.equal(assistant.tool_calls[0].function.arguments, JSON.stringify({ q: "x" }));
  assert.deepEqual(out.messages.at(-1), { role: "tool", tool_call_id: "t1", content: "sunny" });
});

test("images become data URLs in chat content parts", () => {
  const out = anthropicRequestToChat({
    messages: [{ role: "user", content: [
      { type: "text", text: "look" },
      { type: "image", source: { type: "base64", media_type: "image/png", data: "AAA" } },
    ] }],
  }, "m");
  const parts = out.messages.at(-1).content;
  assert.deepEqual(parts[1], { type: "image_url", image_url: { url: "data:image/png;base64,AAA" } });
});

test("trailing assistant turns are dropped", () => {
  const out = anthropicRequestToChat({
    messages: [
      { role: "user", content: "a" },
      { role: "assistant", content: "b" },
    ],
  }, "m");
  assert.equal(out.messages.at(-1).role, "user");
});

test("chat completion maps text, tool calls and usage", () => {
  const message = chatResponseToAnthropic({
    id: "c1",
    choices: [{ finish_reason: "tool_calls", message: { content: "hey", tool_calls: [{ id: "t1", function: { name: "f", arguments: "{\"k\":1}" } }] } }],
    usage: { prompt_tokens: 5, completion_tokens: 2 },
  }, "public-model");
  assert.equal(message.model, "public-model");
  assert.equal(message.content[0].text, "hey");
  assert.deepEqual(message.content[1], { type: "tool_use", id: "t1", name: "f", input: { k: 1 } });
  assert.equal(message.stop_reason, "tool_use");
  assert.deepEqual(message.usage, { input_tokens: 5, output_tokens: 2 });
});

test("tool_results precede user text so they follow the assistant tool_calls", () => {
  const out = anthropicRequestToChat({
    messages: [
      { role: "user", content: "run it" },
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "run", input: {} }] },
      { role: "user", content: [
        { type: "text", text: "and also explain" },
        { type: "tool_result", tool_use_id: "t1", content: "done" },
      ] },
    ],
  }, "m");
  const trailing = out.messages.slice(-2);
  assert.deepEqual(trailing[0], { role: "tool", tool_call_id: "t1", content: "done" });
  assert.deepEqual(trailing[1], { role: "user", content: "and also explain" });
});

test("non-stream tool input is a parseable object even for broken arguments", () => {
  const message = chatResponseToAnthropic({
    id: "c1",
    choices: [{ finish_reason: "stop", message: { content: null, tool_calls: [{ id: "t1", function: { name: "f", arguments: "" } }] } }],
    usage: { prompt_tokens: 1, completion_tokens: 1 },
  }, "m");
  assert.deepEqual(message.content[0], { type: "tool_use", id: "t1", name: "f", input: {} });
  assert.equal(message.stop_reason, "tool_use");
});

test("thinking content precedes text and keeps stop_reason mapping", () => {
  const message = chatResponseToAnthropic({
    choices: [{ finish_reason: "length", message: { content: "hi", reasoning_content: "why" } }],
  }, "m");
  assert.deepEqual(message.content.map((block) => block.type), ["thinking", "text"]);
  assert.equal(message.stop_reason, "max_tokens");
});
