import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

const SERVER = path.resolve(import.meta.dirname, "../scripts/server/main.mjs");

/**
 * Boot a mock upstream that speaks all three dialects, plus a real gateway
 * process. The gateway's job is the cross-product, so each test asserts the
 * translation, not just that a byte stream survived.
 */
async function withGateway(t) {
  const upstream = http.createServer(upstreamHandler);
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const upstreamPort = upstream.address().port;
  t.after(() => upstream.close());

  const dir = await mkdtemp(path.join(tmpdir(), "leo-shrimp-e2e-"));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const base = `http://127.0.0.1:${upstreamPort}`;
  const config = {
    server: { host: "127.0.0.1", port: 0 },
    clients: {
      code: { endpoints: [
        { id: "ep_anthropic", name: "a", type: "anthropic", base_url: base, models: ["ant"], is_default: true,
          model_mapping: { ant: "ant-upstream" }, auth: "bearer" },
      ] },
      deeptutor: { protocol: "openai", endpoints: [
        { id: "ep_chat", name: "c", type: "openai-chat", base_url: base, models: ["chat"], is_default: true },
      ] },
      codex: { endpoints: [
        { id: "ep_responses", name: "r", type: "openai-responses", base_url: base, models: ["resp"], is_default: true },
        { id: "ep_embed", name: "e", purpose: "embedding", type: "openai-chat", base_url: base, models: ["emb"] },
      ] },
      empty: { endpoints: [] },
    },
  };
  await writeFile(path.join(dir, "gateway.config.json"), JSON.stringify(config));

  const port = await freePort();
  const child = spawn(process.execPath, [SERVER], {
    env: { ...process.env, SHRIMP_DATA_DIR: dir, SHRIMP_PORT: String(port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  t.after(() => { if (child.exitCode == null) child.kill(); });
  await waitForHealth(port, child, () => stderr);

  return { port };
}

function upstreamHandler(req, res) {
  let raw = "";
  req.setEncoding("utf8");
  req.on("data", (chunk) => { raw += chunk; });
  req.on("end", () => {
    const body = JSON.parse(raw || "{}");
    const route = `${req.url}:${body.stream ? "stream" : "once"}`;

    // Embeddings have their own path; a chat endpoint must never receive them.
    if (req.url === "/v1/embeddings") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", model: body.model, data: [{ object: "embedding", index: 0, embedding: [0.1, 0.2] }], usage: { prompt_tokens: 2, total_tokens: 2 } }));
      return;
    }

    if (req.url === "/v1/messages") {
      if (!body.stream) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          id: "msg_ant", type: "message", role: "assistant", model: body.model,
          echo_model: body.model,
          content: [{ type: "text", text: "anthropic-ok" },
            { type: "tool_use", id: "call_ant", name: "lookup", input: { q: "x" } }],
          stop_reason: "tool_use", usage: { input_tokens: 3, output_tokens: 2 },
        }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const frame of anthropicStreamFrames()) res.write(frame);
      res.end();
      return;
    }

    if (req.url === "/v1/chat/completions") {
      if (!body.stream) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          id: "c1", object: "chat.completion", model: body.model,
          choices: [{ index: 0, message: { role: "assistant", content: "chat-ok" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 4, completion_tokens: 1 },
        }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const delta of [{ content: "chat-" }, { content: "stream" }]) {
        res.write(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`);
      }
      res.write(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 4, completion_tokens: 2 } })}\n\n`);
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    if (req.url === "/v1/responses") {
      if (!body.stream) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          id: "resp_1", object: "response", status: "completed",
          output: [
            { type: "message", role: "assistant", content: [{ type: "output_text", text: "responses-ok" }] },
            { type: "function_call", call_id: "call_r", name: "lookup", arguments: '{"q":"y"}' },
          ],
          usage: { input_tokens: 6, output_tokens: 3 },
        }));
        return;
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      for (const frame of responsesStreamFrames()) res.write(frame);
      res.end();
      return;
    }

    res.writeHead(404).end(JSON.stringify({ error: route }));
  });
}

function anthropicStreamFrames() {
  return [
    { type: "message_start", message: { id: "msg_ant", type: "message", role: "assistant", model: "m", content: [], usage: { input_tokens: 3, output_tokens: 0 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "streamed" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "call_ant", name: "lookup", input: {} } },
    { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"q":"x"}' } },
    { type: "content_block_stop", index: 1 },
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { input_tokens: 3, output_tokens: 2 } },
    { type: "message_stop" },
  ].map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
}

function responsesStreamFrames() {
  return [
    { type: "response.created", response: { id: "resp_s", status: "in_progress" } },
    { type: "response.output_text.delta", output_index: 0, delta: "resp-" },
    { type: "response.output_text.delta", output_index: 0, delta: "stream" },
    { type: "response.output_item.added", output_index: 1, item: { type: "function_call", call_id: "call_r", name: "lookup" } },
    { type: "response.function_call_arguments.delta", output_index: 1, delta: '{"q":"y"}' },
    { type: "response.completed", response: { id: "resp_s", status: "completed", output: [], usage: { input_tokens: 6, output_tokens: 3 } } },
  ].map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
}

async function freePort() {
  const reservation = http.createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));
  return port;
}

async function waitForHealth(port, child, stderr) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    if (child.exitCode != null) throw new Error(`gateway exited (${child.exitCode}): ${stderr()}`);
    try {
      if ((await fetch(`http://127.0.0.1:${port}/health`)).ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error(`timed out waiting for /health: ${stderr()}`);
}

const post = (port, url, body) => fetch(`http://127.0.0.1:${port}${url}`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/* ------------------------------------------- anthropic client, each upstream */

test("anthropic client to anthropic upstream is untouched but sends the mapped model", async (t) => {
  const { port } = await withGateway(t);
  const res = await post(port, "/code/v1/messages", { model: "ant", max_tokens: 8, messages: [{ role: "user", content: "hi" }] });
  const message = await res.json();
  assert.equal(message.content[0].text, "anthropic-ok");
  assert.equal(message.content[1].type, "tool_use");
  assert.equal(message.echo_model, "ant-upstream", "the public alias must be rewritten before the upstream call");
});

test("anthropic client to anthropic upstream streams unchanged", async (t) => {
  const { port } = await withGateway(t);
  const res = await post(port, "/code/v1/messages", { model: "ant", max_tokens: 8, stream: true, messages: [] });
  const text = await res.text();
  assert.match(text, /event: message_start/);
  assert.match(text, /streamed/);
});

test("anthropic client to chat upstream is translated", async (t) => {
  const { port } = await withGateway(t);
  const res = await post(port, "/deeptutor/v1/messages", { model: "chat", max_tokens: 8, messages: [{ role: "user", content: "hi" }] });
  const message = await res.json();
  assert.equal(message.type, "message");
  assert.equal(message.content[0].text, "chat-ok");
  assert.deepEqual(message.usage, { input_tokens: 4, output_tokens: 1 });
});

test("anthropic client to chat upstream streams as anthropic events", async (t) => {
  const { port } = await withGateway(t);
  const res = await post(port, "/deeptutor/v1/messages", { model: "chat", max_tokens: 8, stream: true, messages: [] });
  const text = await res.text();
  const events = [...text.matchAll(/^event: (\S+)$/gm)].map((m) => m[1]);
  assert.deepEqual(events, [
    "message_start", "content_block_start", "content_block_delta", "content_block_delta",
    "content_block_stop", "message_delta", "message_stop",
  ]);
});

test("anthropic client to responses upstream is translated with tool_use", async (t) => {
  const { port } = await withGateway(t);
  const res = await post(port, "/codex/v1/messages", { model: "resp", max_tokens: 8, messages: [{ role: "user", content: "hi" }] });
  const message = await res.json();
  assert.equal(message.content[0].text, "responses-ok");
  assert.deepEqual(message.content[1], { type: "tool_use", id: "call_r", name: "lookup", input: { q: "y" } });
  assert.equal(message.stop_reason, "tool_use");
});

test("anthropic client to responses upstream streams as anthropic events", async (t) => {
  const { port } = await withGateway(t);
  const res = await post(port, "/codex/v1/messages", { model: "resp", max_tokens: 8, stream: true, messages: [] });
  const text = await res.text();
  const deltas = [...text.matchAll(/"type":"text_delta","text":"([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(deltas, ["resp-", "stream"]);
  assert.match(text, /"type":"tool_use"/);
});

/* ----------------------------------------------- chat client, each upstream */

test("chat client to chat upstream is untouched", async (t) => {
  const { port } = await withGateway(t);
  const res = await post(port, "/deeptutor/v1/chat/completions", { model: "chat", messages: [{ role: "user", content: "hi" }] });
  const completion = await res.json();
  assert.equal(completion.object, "chat.completion");
  assert.equal(completion.choices[0].message.content, "chat-ok");
});

test("chat client to anthropic upstream is translated", async (t) => {
  const { port } = await withGateway(t);
  const res = await post(port, "/code/v1/chat/completions", { model: "ant", messages: [{ role: "user", content: "hi" }] });
  const completion = await res.json();
  assert.equal(completion.choices[0].message.content, "anthropic-ok");
  assert.equal(completion.choices[0].message.tool_calls[0].id, "call_ant");
  assert.equal(completion.choices[0].finish_reason, "tool_calls");
});

test("chat client to anthropic upstream streams chat chunks", async (t) => {
  const { port } = await withGateway(t);
  const res = await post(port, "/code/v1/chat/completions", { model: "ant", stream: true, messages: [] });
  const text = await res.text();
  assert.match(text, /chat\.completion\.chunk/);
  assert.match(text, /streamed/);
  assert.match(text, /\[DONE\]/);
});

test("chat client to responses upstream is translated", async (t) => {
  const { port } = await withGateway(t);
  const res = await post(port, "/codex/v1/chat/completions", { model: "resp", messages: [{ role: "user", content: "hi" }] });
  const completion = await res.json();
  assert.equal(completion.choices[0].message.content, "responses-ok");
  assert.equal(completion.choices[0].message.tool_calls[0].function.arguments, '{"q":"y"}');
});

/* ------------------------------------------ responses client, each upstream */

test("responses client to responses upstream is untouched", async (t) => {
  const { port } = await withGateway(t);
  const res = await post(port, "/codex/v1/responses", { model: "resp", input: [{ role: "user", content: "hi" }] });
  const response = await res.json();
  assert.equal(response.object, "response");
  assert.equal(response.output[0].content[0].text, "responses-ok");
});

test("responses client to anthropic upstream gets responses events", async (t) => {
  const { port } = await withGateway(t);
  // `ant` belongs to the `code` client, so address it through that prefix;
  // on `/codex/` the model would fall back to the client's default endpoint.
  const res = await post(port, "/code/v1/responses", { model: "ant", stream: true, input: [{ role: "user", content: "hi" }] });
  const text = await res.text();
  assert.match(text, /event: response\.created/);
  assert.match(text, /response\.function_call_arguments\.done/);
  assert.match(text, /event: response\.completed/);
});

test("responses client to anthropic upstream gets a responses object when not streaming", async (t) => {
  const { port } = await withGateway(t);
  // `ant` belongs to the `code` client, so address it through that prefix.
  const res = await post(port, "/code/v1/responses", { model: "ant", input: [{ role: "user", content: "hi" }] });
  const response = await res.json();
  assert.equal(response.object, "response");
  assert.equal(response.output[0].content[0].text, "anthropic-ok");
  assert.equal(response.output[1].type, "function_call");
});

/* --------------------------------------------------------------- other bits */

test("embeddings route to the embedding endpoint, not the chat pool", async (t) => {
  const { port } = await withGateway(t);
  const res = await post(port, "/codex/v1/embeddings", { model: "emb", input: "hello" });
  const payload = await res.json();
  assert.equal(payload.model, "emb");
  assert.deepEqual(payload.data[0].embedding, [0.1, 0.2]);
});

test("a configured client with no chat endpoint reports a routing error", async (t) => {
  const { port } = await withGateway(t);
  const res = await post(port, "/empty/v1/messages", { model: "x", messages: [] });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.type, "no_route");
});

test("an unknown path is a 404", async (t) => {
  const { port } = await withGateway(t);
  const res = await post(port, "/nobody/v1/messages", { model: "x", messages: [] });
  assert.equal(res.status, 404);
});

test("config/save reloads from disk", async (t) => {
  const { port } = await withGateway(t);
  const res = await post(port, "/v1/config/save", {});
  const body = await res.json();
  assert.equal(body.success, true);
  assert.deepEqual(body.clients.sort(), ["code", "codex", "deeptutor", "empty"]);
});

test("health reports all three protocols", async (t) => {
  const { port } = await withGateway(t);
  const res = await fetch(`http://127.0.0.1:${port}/health`);
  const body = await res.json();
  assert.deepEqual(body.protocols, ["anthropic", "chat", "responses"]);
});
