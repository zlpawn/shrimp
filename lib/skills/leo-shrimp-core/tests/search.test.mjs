import assert from "node:assert/strict";
import test from "node:test";
import { createSearch } from "../scripts/lib/gateway/search/index.mjs";

/**
 * The search loop is exercised through its public `prepare()`/`run()` contract:
 * the loop must own a web_search turn, execute it, and hand back the model's
 * final answer — but must never hijack a turn that also calls client tools.
 */
const compiled = (endpoints) => ({ clients: { code: { webSearch: endpoints } } });

const route = { client: "code", endpoint: { id: "ep_chat" }, upstreamModel: "m" };

/** A fake Tavily response so tests never touch the network. */
const fakeFetch = async () => ({
  ok: true,
  status: 200,
  json: async () => ({ answer: "42", results: [{ title: "t", content: "c", url: "u" }] }),
});

function tavilyEndpoint(extra = {}) {
  return { id: "ep_search", purpose: "web_search", provider: "tavily", enabled: true, api_key: "k", options: { max_results: 2 }, ...extra };
}

/** A fake `call` that returns queued Anthropic messages and records the bodies it saw. */
function scriptedCall(responses) {
  const seen = [];
  return {
    seen,
    async call(body) {
      seen.push(structuredClone(body));
      return { ok: true, message: responses.shift() };
    },
  };
}

const toolUseMessage = (query = "x") => ({
  id: "m1", role: "assistant", stop_reason: "tool_use",
  content: [{ type: "tool_use", id: "call_1", name: "web_search", input: { query } }],
  usage: { input_tokens: 1, output_tokens: 1 },
});

test("a pure web_search turn is executed and the final answer returned", async () => {
  const search = createSearch({ compiled: compiled([tavilyEndpoint()]), env: { TAVILY_API_KEY: "k" }, fetchImpl: fakeFetch });
  const prepared = await search.prepare({ body: { model: "m", messages: [{ role: "user", content: "hi" }] }, route });

  assert.equal(prepared.injected, true);
  assert.ok(prepared.body.tools.some((tool) => tool.name === "web_search"));

  const script = scriptedCall([toolUseMessage("weather"), { id: "m2", content: [{ type: "text", text: "done" }], stop_reason: "end_turn" }]);
  const outcome = await prepared.run({ route, call: script.call, logger: { info() {} } });

  assert.equal(outcome.ok, true);
  assert.equal(outcome.message.content[0].text, "done");
  assert.equal(outcome.loops, 1);
  assert.equal(script.seen.length, 2, "loop must re-ask the model with the search result");
  const followUp = script.seen[1];
  assert.equal(followUp.messages.at(-2).role, "assistant");
  assert.equal(followUp.messages.at(-1).content[0].type, "tool_result");
});

test("a turn with no search call is returned untouched", async () => {
  const search = createSearch({ compiled: compiled([tavilyEndpoint()]), env: { TAVILY_API_KEY: "k" }, fetchImpl: fakeFetch });
  const prepared = await search.prepare({ body: { model: "m", messages: [] }, route });

  const answer = { id: "m2", content: [{ type: "text", text: "plain" }], stop_reason: "end_turn" };
  const script = scriptedCall([answer]);
  const outcome = await prepared.run({ route, call: script.call, logger: { info() {} } });

  assert.equal(outcome.loops, 0);
  assert.equal(outcome.stop, "completed");
  assert.equal(outcome.message, answer);
  assert.equal(script.seen.length, 1);
});

test("a mixed tool turn stays with the client instead of being hijacked", async () => {
  const search = createSearch({ compiled: compiled([tavilyEndpoint()]), env: { TAVILY_API_KEY: "k" }, fetchImpl: fakeFetch });
  const prepared = await search.prepare({ body: { model: "m", messages: [] }, route });

  const mixed = {
    id: "m1", role: "assistant", stop_reason: "tool_use",
    content: [
      { type: "tool_use", id: "s1", name: "web_search", input: { query: "x" } },
      { type: "tool_use", id: "c1", name: "client_tool", input: {} },
    ],
  };
  const script = scriptedCall([mixed]);
  const outcome = await prepared.run({ route, call: script.call, logger: { info() {} } });

  assert.equal(outcome.stop, "mixed_tool_calls");
  assert.equal(outcome.message, mixed);
  assert.equal(script.seen.length, 1, "the client must receive the turn, not a second round");
});

test("no search endpoint configured means no injection", async () => {
  const search = createSearch({ compiled: compiled([]), env: {} });
  const body = { model: "m", messages: [] };
  const prepared = await search.prepare({ body, route });
  assert.equal(prepared.injected, false);
  assert.equal(prepared.body, body);
});

test("an endpoint without an api key is skipped", async () => {
  const search = createSearch({ compiled: compiled([tavilyEndpoint({ api_key: undefined })]), env: {} });
  const prepared = await search.prepare({ body: { model: "m", messages: [] }, route });
  assert.equal(prepared.injected, false);
});

test("env: references resolve before the bare TAVILY_API_KEY fallback", async () => {
  const search = createSearch({
    compiled: compiled([tavilyEndpoint({ api_key: "env:MY_TAVILY" })]),
    env: { MY_TAVILY: "custom" },
  });
  const prepared = await search.prepare({ body: { model: "m", messages: [] }, route });
  assert.equal(prepared.injected, true);
});

test("the loop stops after max rounds and asks once more", async () => {
  const search = createSearch({ compiled: compiled([tavilyEndpoint()]), env: { TAVILY_API_KEY: "k" }, fetchImpl: fakeFetch });
  const prepared = await search.prepare({ body: { model: "m", messages: [] }, route });

  // Always answer with a search call: the loop must not spin forever.
  const script = scriptedCall([
    toolUseMessage(), toolUseMessage(), toolUseMessage(), toolUseMessage(),
  ]);
  const outcome = await prepared.run({ route, call: script.call, logger: { info() {} } });

  assert.equal(outcome.loops, 3);
  assert.equal(outcome.stop, "max_loops");
  assert.equal(script.seen.length, 4, "three tool rounds plus one final answer attempt");
});

test("an upstream failure during the loop is surfaced, not swallowed", async () => {
  const search = createSearch({ compiled: compiled([tavilyEndpoint()]), env: { TAVILY_API_KEY: "k" }, fetchImpl: fakeFetch });
  const prepared = await search.prepare({ body: { model: "m", messages: [] }, route });

  const outcome = await prepared.run({
    route,
    call: async () => ({ ok: false, response: { status: 500 } }),
    logger: { info() {} },
  });
  assert.equal(outcome.ok, false);
  assert.equal(outcome.response.status, 500);
});
