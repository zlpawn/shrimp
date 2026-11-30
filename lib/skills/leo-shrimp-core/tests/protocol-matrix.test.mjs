import assert from "node:assert/strict";
import test from "node:test";
import { chatRequestToAnthropic } from "../scripts/lib/adapters/chat-request-to-anthropic.mjs";
import { anthropicRequestToResponses, sanitizeResponsesInput } from "../scripts/lib/adapters/responses-request.mjs";
import { responsesRequestToAnthropic } from "../scripts/lib/adapters/responses-request-to-anthropic.mjs";
import { responsesToAnthropicMessage } from "../scripts/lib/adapters/responses-response.mjs";
import { responsesToChatCompletion, chatCompletionToResponses } from "../scripts/lib/adapters/chat-response-from-anthropic.mjs";

/* ------------------------------------------------------- chat -> anthropic */

test("chat tool_calls become tool_use and tool messages become tool_result", () => {
  const out = chatRequestToAnthropic({
    messages: [
      { role: "system", content: "be brief" },
      { role: "user", content: "weather?" },
      { role: "assistant", content: null, tool_calls: [{ id: "t1", function: { name: "get", arguments: '{"q":"x"}' } }] },
      { role: "tool", tool_call_id: "t1", content: "sunny" },
    ],
  }, "m");

  assert.equal(out.system, "be brief");
  assert.deepEqual(out.messages[0], { role: "user", content: [{ type: "text", text: "weather?" }] });
  assert.deepEqual(out.messages[1].content[0], { type: "tool_use", id: "t1", name: "get", input: { q: "x" } });
  assert.deepEqual(out.messages[2].content[0], { type: "tool_result", tool_use_id: "t1", content: "sunny" });
});

test("chat defaults max_tokens because Anthropic requires it", () => {
  assert.equal(chatRequestToAnthropic({ messages: [] }, "m").max_tokens, 8192);
  assert.equal(chatRequestToAnthropic({ messages: [], max_completion_tokens: 64 }, "m").max_tokens, 64);
});

test("chat image parts become anthropic image sources", () => {
  const out = chatRequestToAnthropic({
    messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "data:image/png;base64,AAA" } }] }],
  }, "m");
  assert.deepEqual(out.messages[0].content[0].source, { type: "base64", media_type: "image/png", data: "AAA" });
});

test("chat tools are converted to input_schema tools", () => {
  const out = chatRequestToAnthropic({
    messages: [],
    tools: [{ type: "function", function: { name: "f", description: "d", parameters: { type: "object", properties: {} } } }],
    tool_choice: "required",
  }, "m");
  assert.equal(out.tools[0].name, "f");
  assert.deepEqual(out.tool_choice, { type: "any" });
});

/* -------------------------------------------------- anthropic -> responses */

test("anthropic tool blocks split into top-level responses items", () => {
  const out = anthropicRequestToResponses({
    system: "sys",
    messages: [
      { role: "user", content: [{ type: "text", text: "go" }] },
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "run", input: { a: 1 } }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }] },
    ],
  }, "m");

  assert.equal(out.instructions, "sys");
  const types = out.input.map((item) => item.type || item.role);
  assert.deepEqual(types, ["user", "function_call", "function_call_output"]);
  assert.equal(out.input[1].call_id, "t1");
  assert.equal(out.input[1].arguments, '{"a":1}');
});

test("anthropic thinking blocks are never forwarded upstream", () => {
  const out = anthropicRequestToResponses({
    messages: [{ role: "assistant", content: [{ type: "thinking", thinking: "hmm" }, { type: "text", text: "hi" }] }],
  }, "m");
  const parts = out.input[0].content;
  assert.deepEqual(parts, [{ type: "output_text", text: "hi" }]);
});

test("sanitize drops reasoning and orphaned tool outputs", () => {
  const out = sanitizeResponsesInput({
    input: [
      { type: "reasoning", summary: [] },
      { type: "function_call_output", call_id: "ghost", output: "x" },
      { type: "function_call", call_id: "t1", name: "f", arguments: "{}" },
      { type: "function_call_output", call_id: "t1", output: "y" },
    ],
  });
  assert.deepEqual(out.input.map((item) => item.type), ["function_call", "function_call_output"]);
});

/* -------------------------------------------------- responses -> anthropic */

test("responses function_call_output becomes tool_result", () => {
  const out = responsesRequestToAnthropic({
    instructions: "be terse",
    input: [
      { role: "user", content: [{ type: "input_text", text: "run it" }] },
      { type: "function_call", call_id: "c1", name: "run", arguments: '{"x":2}' },
      { type: "function_call_output", call_id: "c1", output: "done" },
    ],
  }, "m");

  assert.equal(out.system, "be terse");
  assert.deepEqual(out.messages[0].content, [{ type: "text", text: "run it" }]);
  assert.equal(out.messages[1].content[0].type, "tool_use");
  assert.deepEqual(out.messages[1].content[0].input, { x: 2 });
  assert.deepEqual(out.messages[2].content[0], { type: "tool_result", tool_use_id: "c1", content: "done" });
});

/* ---------------------------------------------- responses object -> others */

test("a responses object maps into an anthropic message with tool_use", () => {
  const message = responsesToAnthropicMessage({
    id: "resp_1",
    status: "completed",
    output: [
      { type: "reasoning", summary: [{ type: "summary_text", text: "thinking" }] },
      { type: "message", content: [{ type: "output_text", text: "answer" }] },
      { type: "function_call", call_id: "c1", name: "f", arguments: '{"k":1}' },
    ],
    usage: { input_tokens: 7, output_tokens: 2 },
  }, "public");

  assert.deepEqual(message.content.map((block) => block.type), ["thinking", "text", "tool_use"]);
  assert.deepEqual(message.content[2].input, { k: 1 });
  assert.equal(message.stop_reason, "tool_use");
  assert.equal(message.usage.input_tokens, 7);
});

test("a broken tool argument still yields an object-shaped input", () => {
  const message = responsesToAnthropicMessage({
    output: [{ type: "function_call", call_id: "c1", name: "f", arguments: '{"cut' }],
  }, "m");
  assert.deepEqual(message.content[0].input, { raw: '{"cut' });
});

test("a responses object maps into a chat completion", () => {
  const completion = responsesToChatCompletion({
    output: [
      { type: "message", content: [{ type: "output_text", text: "hi" }] },
      { type: "function_call", call_id: "c1", name: "f", arguments: '{"k":1}' },
    ],
    usage: { input_tokens: 1, output_tokens: 2 },
  }, "m");
  assert.equal(completion.choices[0].message.content, "hi");
  assert.equal(completion.choices[0].message.tool_calls[0].id, "c1");
  assert.equal(completion.choices[0].finish_reason, "tool_calls");
});

test("a chat completion maps into a responses object", () => {
  const response = chatCompletionToResponses({
    id: "c1",
    choices: [{ message: { role: "assistant", content: "hi", tool_calls: [{ id: "t1", function: { name: "f", arguments: "{}" } }] }, finish_reason: "tool_calls" }],
    usage: { prompt_tokens: 2, completion_tokens: 3 },
  }, "m");
  assert.equal(response.object, "response");
  assert.deepEqual(response.output.map((item) => item.type), ["message", "function_call"]);
  assert.equal(response.usage.total_tokens, 5);
});

/* ------------------------------------------------------- embedded failures */

test("a 200 response carrying a provider error is not treated as success", async () => {
  const { embeddedError } = await import("../scripts/lib/gateway/serve.mjs");
  const found = embeddedError({ code: 401, msg: "令牌已过期或验证不正确", success: false }, "responses");
  assert.equal(found.status, 401);
  assert.match(found.body.error.message, /令牌/);
});

test("a real responses payload is never mistaken for an error", async () => {
  const { embeddedError } = await import("../scripts/lib/gateway/serve.mjs");
  assert.equal(embeddedError({ id: "r", output: [], status: "completed" }, "responses"), null);
  assert.equal(embeddedError({ id: "c", choices: [] }, "chat"), null);
});

test("a transport-level numeric code below 400 is not an error", async () => {
  const { embeddedError } = await import("../scripts/lib/gateway/serve.mjs");
  assert.equal(embeddedError({ code: 1001, msg: "x", success: false }, "responses")?.status, 502);
  assert.equal(embeddedError({ code: 0, choices: [] }, "chat"), null);
});
