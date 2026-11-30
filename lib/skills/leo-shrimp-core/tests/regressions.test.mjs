import assert from "node:assert/strict";
import test from "node:test";
import { extractGlobalFlags, parseFlags } from "../scripts/lib/cli/args.mjs";
import { createUpstream, listCredentials, resolveUpstreamUrl } from "../scripts/lib/gateway/upstream.mjs";
import { resolveRoute } from "../scripts/lib/gateway/router.mjs";
import { createSearch } from "../scripts/lib/gateway/search/index.mjs";
import { appendSearchTurn, injectSearchTool, toolCallsIn } from "../scripts/lib/adapters/search-turns.mjs";
import { responsesStreamToAnthropicEvents } from "../scripts/lib/adapters/responses-stream.mjs";
import { anthropicEventsToChatChunks } from "../scripts/lib/adapters/anthropic-to-chat-stream.mjs";
import { anthropicEventsToResponsesEvents } from "../scripts/lib/adapters/anthropic-to-responses-stream.mjs";

/**
 * Regressions for defects found by review. Each test names the concrete wrong
 * behaviour it prevents, because every one of them was silent in production.
 */

/* --------------------------------------------------------------- CLI flags */

test("--dry-run=true is a real preview, not a live write", () => {
  const { globals, tokens } = extractGlobalFlags(["endpoint", "remove", "--yes", "--dry-run=true"]);
  assert.equal(globals.dryRun, true);
  assert.deepEqual(tokens, ["endpoint", "remove"]);
});

test("--dry-run=false turns the preview off", () => {
  assert.equal(extractGlobalFlags(["--dry-run=false"]).globals.dryRun, false);
});

test("a non-boolean value for a global boolean is rejected, not ignored", () => {
  assert.throws(() => extractGlobalFlags(["--dry-run=maybe"]), /takes a boolean/);
});

test("--enabled false consumes the value instead of applying the opposite", () => {
  const { flags, positionals } = parseFlags(
    ["--id", "ep_1", "--enabled", "false"],
    { value: ["id"], boolean: ["enabled"] },
  );
  assert.equal(flags.enabled, false);
  assert.deepEqual(positionals, []);
});

test("--default false does not steal the default flag", () => {
  const { flags } = parseFlags(["--default", "false"], { boolean: ["default"] });
  assert.equal(flags.default, false);
});

test("a bare boolean flag still works", () => {
  const { flags } = parseFlags(["--enabled"], { boolean: ["enabled"] });
  assert.equal(flags.enabled, true);
});

/* ------------------------------------------------------------- credentials */

test("credentials resolve from api_keys with scoped secrets", () => {
  const endpoint = { id: "ep_1", api_keys: [{ id: "a" }, { id: "b" }] };
  const secrets = { api_keys: { "ep_1::a": "ka", "ep_1::b": "kb" } };
  assert.deepEqual(listCredentials(endpoint, secrets, {}), [
    { credentialId: "a", apiKey: "ka" },
    { credentialId: "b", apiKey: "kb" },
  ]);
});

test("the first credential also falls back to the endpoint-level secret", () => {
  const endpoint = { id: "ep_1", api_keys: [{ id: "a" }, { id: "b" }] };
  const secrets = { api_keys: { ep_1: "legacy" } };
  assert.deepEqual(listCredentials(endpoint, secrets, {}), [{ credentialId: "a", apiKey: "legacy" }]);
});

test("an env: reference in the secret is resolved", () => {
  const endpoint = { id: "ep_1", api_keys: [{ id: "a" }] };
  const secrets = { api_keys: { "ep_1::a": "env:MY_KEY" } };
  assert.equal(listCredentials(endpoint, secrets, { MY_KEY: "resolved" })[0].apiKey, "resolved");
});

test("endpoint api_key and api_key_env are honoured when no credentials exist", () => {
  assert.equal(createUpstream({ env: { K: "from-env" } }).keyFor({ id: "x", api_key: "env:K" }), "from-env");
  assert.equal(createUpstream({ env: { K: "from-env" } }).keyFor({ id: "x", api_key_env: "K" }), "from-env");
});

test("a keyless endpoint still gets exactly one request", async () => {
  const calls = [];
  const upstream = createUpstream({ env: {} });
  const response = await upstream.embeddings({
    endpoint: { id: "local", type: "openai-chat", base_url: "http://127.0.0.1:1" },
    body: { model: "m", input: "x" },
    fetchImpl: async (_url, init) => {
      calls.push(init.headers.authorization || init.headers["x-api-key"] || null);
      return new Response("{}", { status: 200 });
    },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, [null], "no credential means one unauthenticated attempt, not zero");
});

test("the client's own key is forwarded when the endpoint has none", async () => {
  const seen = [];
  const upstream = createUpstream({ env: {} });
  await upstream.chat({
    endpoint: { id: "x", type: "openai-chat", base_url: "https://x" },
    body: {},
    requestKey: "sk-from-client",
    fetchImpl: async (_url, init) => {
      seen.push(init.headers.authorization);
      return new Response("{}", { status: 200 });
    },
  });
  assert.deepEqual(seen, ["Bearer sk-from-client"]);
});

test("the gateway sentinel key is never forwarded upstream", async () => {
  const seen = [];
  const upstream = createUpstream({ env: {} });
  await upstream.anthropic({
    endpoint: { id: "x", type: "openai-chat", base_url: "https://x" },
    body: {},
    requestKey: "all",
    fetchImpl: async (_url, init) => {
      seen.push(init.headers.authorization || init.headers["x-api-key"] || null);
      return new Response("{}", { status: 200 });
    },
  });
  assert.deepEqual(seen, [null]);
});

test("an auth:none endpoint gets the legacy placeholder header", async () => {
  const seen = [];
  const upstream = createUpstream({ env: {} });
  await upstream.chat({
    endpoint: { id: "wb", type: "workbuddy", base_url: "https://x", auth: "none" },
    body: {},
    fetchImpl: async (_url, init) => {
      seen.push(init.headers.authorization);
      return new Response("{}", { status: 200 });
    },
  });
  assert.deepEqual(seen, ["Bearer quick"]);
});

test("failover tries every credential before surfacing a failure", async () => {
  const calls = [];
  const upstream = createUpstream({
    secrets: { api_keys: { "ep_1::a": "bad", "ep_1::b": "good" } },
    env: {},
  });
  // Inject a fetch that fails the first key and accepts the second.
  const fetchImpl = async (_url, init) => {
    const auth = init.headers.authorization || init.headers["x-api-key"];
    calls.push(auth);
    return auth === "Bearer good"
      ? new Response("{}", { status: 200 })
      : new Response("{}", { status: 401 });
  };
  const response = await upstream.anthropic({
    endpoint: { id: "ep_1", type: "openai-chat", base_url: "https://x", api_keys: [{ id: "a" }, { id: "b" }], key_strategy: "failover" },
    body: {},
    fetchImpl,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(calls, ["Bearer bad", "Bearer good"]);
});

test("round-robin uses one credential per call and rotates", async () => {
  const seen = [];
  const upstream = createUpstream({ secrets: { api_keys: { "ep_1::a": "ka", "ep_1::b": "kb" } }, env: {} });
  const fetchImpl = async (_url, init) => {
    seen.push(init.headers.authorization);
    return new Response("{}", { status: 200 });
  };
  const endpoint = { id: "ep_1", type: "openai-chat", base_url: "https://x", api_keys: [{ id: "a" }, { id: "b" }], key_strategy: "round-robin" };
  await upstream.chat({ endpoint, body: {}, fetchImpl });
  await upstream.chat({ endpoint, body: {}, fetchImpl });
  assert.deepEqual(seen, ["Bearer ka", "Bearer kb"]);
});

/* -------------------------------------------------------------- embeddings */

test("embeddings get their own upstream path", () => {
  assert.equal(resolveUpstreamUrl("https://x", "embeddings"), "https://x/v1/embeddings");
  assert.equal(resolveUpstreamUrl("https://x/v1", "embeddings"), "https://x/v1/embeddings");
  assert.equal(resolveUpstreamUrl("https://x/v1/embeddings", "embeddings"), "https://x/v1/embeddings");
});

/* ------------------------------------------------------------------ router */

test("every route kind carries requestedModel and client", () => {
  const compiled = {
    clients: {
      code: {
        name: "code",
        chat: [{ id: "ep_1", model_mapping: { alias: "up" }, models: ["plain"] }],
      },
    },
  };
  const byMapping = resolveRoute(compiled, { client: "code", model: "alias" });
  assert.equal(byMapping.requestedModel, "alias");
  assert.equal(byMapping.upstreamModel, "up");
  assert.equal(byMapping.client, "code");

  const byList = resolveRoute(compiled, { client: "code", model: "plain" });
  assert.equal(byList.requestedModel, "plain");
  assert.equal(byList.upstreamModel, "plain");
});

test("a listed model that is also mapped sends the mapped name upstream", () => {
  const compiled = {
    clients: {
      code: {
        name: "code",
        chat: [{ id: "ep_1", models: ["GLM-5.3-runcrate"], model_mapping: { "GLM-5.3-runcrate": "zai-org/GLM-5.3" } }],
      },
    },
  };
  const route = resolveRoute(compiled, { client: "code", model: "GLM-5.3-runcrate" });
  assert.equal(route.requestedModel, "GLM-5.3-runcrate");
  assert.equal(route.upstreamModel, "zai-org/GLM-5.3", "the provider only knows the mapped name");
});

test("the default fallback keeps the caller's spelling as requestedModel", () => {
  const compiled = {
    clients: { code: { name: "code", chat: [{ id: "ep_1", models: ["other"] }] } },
  };
  const route = resolveRoute(compiled, { client: "code", model: "unknown-model" });
  assert.equal(route.kind, "default");
  assert.equal(route.requestedModel, "unknown-model");
  assert.equal(route.upstreamModel, "unknown-model");
});

/* ------------------------------------------------------------------ search */

const route = { client: "code", endpoint: { id: "ep_chat" }, upstreamModel: "m", requestedModel: "m" };
const tavily = { id: "ep_search", purpose: "web_search", provider: "tavily", enabled: true, options: {} };

function compiledWithSearch() {
  return { clients: { code: { webSearch: [tavily] } } };
}

test("search picks up a key stored in the endpoint's secret slot", async () => {
  const search = createSearch({ compiled: compiledWithSearch(), secrets: { api_keys: { ep_search: "tv" } }, env: {} });
  const prepared = await search.prepare({ body: { model: "m", messages: [] }, route });
  assert.equal(prepared.injected, true);
});

test("the search tool is spelled in the client's dialect", () => {
  const tool = { name: "web_search", description: "d", parameters: { type: "object", properties: {} } };
  assert.deepEqual(injectSearchTool({}, "anthropic", tool).tools[0], { name: "web_search", description: "d", input_schema: tool.parameters });
  assert.equal(injectSearchTool({}, "chat", tool).tools[0].type, "function");
  assert.equal(injectSearchTool({}, "chat", tool).tools[0].function.name, "web_search");
  assert.equal(injectSearchTool({}, "responses", tool).tools[0].name, "web_search");
  assert.equal(injectSearchTool({}, "responses", tool).tools[0].input_schema, undefined);
});

test("tool calls are read from all three dialects", () => {
  const anthropic = { content: [{ type: "tool_use", id: "t", name: "web_search", input: { query: "q" } }] };
  assert.deepEqual(toolCallsIn(anthropic, "anthropic"), [{ id: "t", name: "web_search", input: { query: "q" } }]);

  const chat = { choices: [{ message: { tool_calls: [{ id: "t", function: { name: "web_search", arguments: '{"query":"q"}' } }] } }] };
  assert.deepEqual(toolCallsIn(chat, "chat"), [{ id: "t", name: "web_search", input: { query: "q" } }]);

  const responses = { output: [{ type: "function_call", call_id: "t", name: "web_search", arguments: '{"query":"q"}' }] };
  assert.deepEqual(toolCallsIn(responses, "responses"), [{ id: "t", name: "web_search", input: { query: "q" } }]);
});

test("a chat search turn keeps assistant tool_calls and answers with role:tool", () => {
  const raw = { choices: [{ message: { content: null, tool_calls: [{ id: "t1", function: { name: "web_search", arguments: "{}" } }] } }] };
  const next = appendSearchTurn({ messages: [], tool_choice: "required" }, "chat", raw, [{ call: { id: "t1" }, output: "R" }]);
  assert.deepEqual(next.messages.map((m) => m.role), ["assistant", "tool"]);
  assert.equal(next.messages[1].content, "R");
  assert.equal(next.tool_choice, "auto", "a forced choice would re-call the tool");
});

test("a responses search turn appends function_call and its output", () => {
  const raw = { output: [{ type: "function_call", call_id: "t1", name: "web_search", arguments: '{"query":"q"}' }] };
  const next = appendSearchTurn({ input: [], tool_choice: "required" }, "responses", raw, [{ call: { id: "t1" }, output: "R" }]);
  assert.deepEqual(next.input.map((i) => i.type), ["function_call", "function_call_output"]);
  assert.equal(next.input[1].output, "R");
});

test("an anthropic search turn stays in anthropic shape", () => {
  const raw = { content: [{ type: "tool_use", id: "t1", name: "web_search", input: { query: "q" } }] };
  const next = appendSearchTurn({ messages: [], tool_choice: { type: "any" } }, "anthropic", raw, [{ call: { id: "t1" }, output: "R" }]);
  assert.equal(next.messages[1].content[0].type, "tool_result");
  assert.deepEqual(next.tool_choice, { type: "auto" });
});

test("the loop sees a chat-shaped answer through a chat client", async () => {
  const search = createSearch({ compiled: compiledWithSearch(), env: { TAVILY_API_KEY: "k" }, fetchImpl: fakeTavily });
  const prepared = await search.prepare({ body: { model: "m", messages: [] }, route, protocol: "chat" });

  const answers = [
    { choices: [{ message: { content: null, tool_calls: [{ id: "t1", function: { name: "web_search", arguments: '{"query":"q"}' } }] } }] },
    { choices: [{ message: { content: "final" }, finish_reason: "stop" }] },
  ];
  const seen = [];
  const outcome = await prepared.run({
    call: async (body) => { seen.push(body); return { ok: true, message: answers.shift() }; },
    logger: { info() {} },
  });

  assert.equal(outcome.ok, true);
  assert.equal(outcome.message.choices[0].message.content, "final");
  assert.equal(seen.length, 2);
  assert.equal(seen[1].messages.at(-1).role, "tool", "the follow-up must use chat roles");
});

const fakeTavily = async () => ({
  ok: true, status: 200,
  json: async () => ({ answer: "a", results: [{ title: "t", content: "c", url: "u" }] }),
});

/* ------------------------------------------------------------------ streams */

test("a tool-only responses stream emits each call exactly once", async () => {
  const frames = [
    { type: "response.created", response: { id: "r1" } },
    { type: "response.output_item.added", output_index: 0, item: { type: "function_call", call_id: "call_1", name: "f" } },
    { type: "response.function_call_arguments.delta", output_index: 0, delta: '{"q":1}' },
    { type: "response.output_item.done", output_index: 0, item: { type: "function_call", call_id: "call_1", name: "f", arguments: '{"q":1}' } },
    { type: "response.completed", response: { id: "r1", status: "completed", output: [
      { type: "function_call", call_id: "call_1", name: "f", arguments: '{"q":1}' },
    ] } },
  ];
  const sse = frames.map((f) => `event: ${f.type}\ndata: ${JSON.stringify(f)}\n\n`).join("");
  const readable = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode(sse)); controller.close(); },
  });

  const events = [];
  for await (const event of responsesStreamToAnthropicEvents(readable, { requestedModel: "m" })) events.push(event);

  const toolStarts = events.filter((e) => e.type === "content_block_start" && e.content_block.type === "tool_use");
  assert.equal(toolStarts.length, 1, "the same call must not be emitted twice");
  const textBlocks = events.filter((e) => e.type === "content_block_start" && e.content_block.type === "text");
  assert.equal(textBlocks.length, 0, "a tool-only turn must not gain an empty text block");
});

async function collect(generator) {
  const out = [];
  for await (const item of generator) out.push(item);
  return out;
}

async function* errorThenEnd() {
  yield { type: "message_start", message: { id: "m" } };
  yield { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } };
  yield { type: "error", error: { type: "overloaded_error", message: "boom" } };
}

test("an anthropic error event fails a chat stream instead of finishing it", async () => {
  const chunks = await collect(anthropicEventsToChatChunks(errorThenEnd(), { model: "m" }));
  const last = chunks.at(-2);
  assert.equal(last.choices[0].finish_reason, "error");
  assert.equal(last.error.type, "overloaded_error");
  assert.ok(!chunks.some((c) => c?.choices?.[0]?.finish_reason === "stop"));
});

test("an anthropic error event fails a responses stream instead of completing it", async () => {
  const events = await collect(anthropicEventsToResponsesEvents(errorThenEnd(), { model: "m" }));
  assert.equal(events.at(-1).type, "response.failed");
  assert.ok(!events.some((e) => e.type === "response.completed"));
  assert.equal(events.at(-1).response.error.type, "overloaded_error");
});

/* ---------------------------------------------------------- proxy streaming */

test("a streaming response survives the proxy tunnel to its final chunk", async () => {
  const net = await import("node:net");
  const httpMod = await import("node:http");
  const { once } = await import("node:events");

  // Upstream that holds the stream open across two writes, like a real provider.
  const upstream = httpMod.createServer((req, res) => {
    req.resume();
    req.on("end", async () => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write("event: message_start\ndata: {\"type\":\"message_start\"}\n\n");
      await new Promise((resolve) => setTimeout(resolve, 120));
      res.write("event: content_block_delta\ndata: {\"type\":\"content_block_delta\"}\n\n");
      await new Promise((resolve) => setTimeout(resolve, 120));
      res.end("event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n");
    });
  });
  upstream.listen(0, "127.0.0.1");
  await once(upstream, "listening");
  const upstreamPort = upstream.address().port;

  // Minimal HTTP CONNECT proxy.
  const proxy = httpMod.createServer((req, res) => res.writeHead(405).end());
  proxy.on("connect", (req, socket, head) => {
    const [host, port] = req.url.split(":");
    const target = net.connect(Number(port), host, () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      target.write(head);
      target.pipe(socket);
      socket.pipe(target);
    });
    target.on("error", () => socket.destroy());
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");

  try {
    const { createUpstream } = await import("../scripts/lib/gateway/upstream.mjs");
    const upstreamClient = createUpstream({
      server: { proxy: { enabled: true, protocol: "http", host: "127.0.0.1", port: proxy.address().port } },
      env: {},
    });
    const response = await upstreamClient.anthropic({
      endpoint: { id: "ep_x", type: "anthropic", base_url: `http://127.0.0.1:${upstreamPort}` },
      body: { stream: true },
    });

    let text = "";
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    assert.match(text, /message_start/, "the first frame must arrive");
    assert.match(text, /message_stop/, "the tunnel must not truncate the stream");
  } finally {
    upstream.close();
    proxy.close();
  }
});
