import assert from "node:assert/strict";
import test from "node:test";
import { getPath, setPath, deletePath, parseValue } from "../scripts/lib/config/store.mjs";
import { buildEndpoint } from "../scripts/lib/config/mutations.mjs";

test("dotted paths read, write and delete", () => {
  const config = { server: { port: 1 } };
  setPath(config, "server.proxy.enabled", true);
  assert.equal(getPath(config, "server.proxy.enabled"), true);
  assert.equal(getPath(config, "server.missing.deep"), undefined);
  assert.equal(deletePath(config, "server.proxy.enabled"), true);
  assert.deepEqual(config.server.proxy, {});
});

test("setPath creates intermediate objects", () => {
  const config = {};
  setPath(config, "clients.code.model_slots.opus", "m");
  assert.equal(config.clients.code.model_slots.opus, "m");
});

test("CLI values parse JSON literals but keep plain strings", () => {
  assert.equal(parseValue("8787"), 8787);
  assert.equal(parseValue("true"), true);
  assert.equal(parseValue("null"), null);
  assert.deepEqual(parseValue('{"a":1}'), { a: 1 });
  assert.equal(parseValue("https://x"), "https://x");
  assert.equal(parseValue("01abc"), "01abc");
});

test("buildEndpoint keeps chat endpoints compact", () => {
  const endpoint = buildEndpoint({ name: "a", type: "anthropic", base_url: "https://x", models: ["m"] }, { id: "ep_1" });
  assert.deepEqual(endpoint, { id: "ep_1", name: "a", enabled: true, is_default: false, type: "anthropic", base_url: "https://x", models: ["m"] });
  assert.equal("purpose" in endpoint, false);
});

test("buildEndpoint records capability purposes explicitly", () => {
  const endpoint = buildEndpoint({ name: "s", purpose: "web_search", provider: "tavily" }, { id: "ep_2" });
  assert.equal(endpoint.purpose, "web_search");
  assert.equal(endpoint.provider, "tavily");
});
