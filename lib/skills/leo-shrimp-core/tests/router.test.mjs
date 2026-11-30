import assert from "node:assert/strict";
import test from "node:test";
import { resolveRoute } from "../scripts/lib/gateway/router.mjs";
import { compileConfig, exposedModels } from "../scripts/lib/config/compile.mjs";

const compiled = compileConfig({
  clients: {
    code: {
      endpoints: [
        { id: "ep_map", name: "mapped", type: "anthropic", base_url: "https://a", models: ["literal"], model_mapping: { "public-name": "upstream-name" } },
        { id: "ep_def", name: "default", type: "anthropic", base_url: "https://b", is_default: true },
        { id: "ep_off", name: "disabled", type: "anthropic", base_url: "https://c", models: ["ghost"], enabled: false },
      ],
    },
  },
});

test("exact mapping wins over model list", () => {
  const route = resolveRoute(compiled, { client: "code", model: "public-name" });
  assert.equal(route.kind, "mapping");
  assert.equal(route.upstreamModel, "upstream-name");
});

test("listed model resolves to its endpoint", () => {
  const route = resolveRoute(compiled, { client: "code", model: "literal" });
  assert.equal(route.endpoint.id, "ep_map");
  assert.equal(route.upstreamModel, "literal");
});

test("unknown model falls back to the default endpoint", () => {
  const route = resolveRoute(compiled, { client: "code", model: "never-seen" });
  assert.equal(route.kind, "default");
  assert.equal(route.endpoint.id, "ep_def");
  assert.equal(route.upstreamModel, "never-seen");
});

test("disabled endpoints never route", () => {
  const route = resolveRoute(compiled, { client: "code", model: "ghost" });
  assert.notEqual(route.endpoint.id, "ep_off");
});

test("precise gateway id picks the exact endpoint", () => {
  const route = resolveRoute(compiled, { client: "code", model: "anthropic.gateway.ep_map.literal" });
  assert.equal(route.kind, "precise");
  assert.equal(route.endpoint.id, "ep_map");
});

test("unknown client throws a 400", () => {
  assert.throws(() => resolveRoute(compiled, { client: "nope", model: "x" }), (error) => error.statusCode === 400);
});

test("exposed models merge mapping keys and model list", () => {
  assert.deepEqual(exposedModels(compiled, "code").sort(), ["literal", "public-name"]);
});

test("every route carries the client so downstream layers need no re-threading", () => {
  for (const model of ["public-name", "literal", "unknown-model"]) {
    assert.equal(resolveRoute(compiled, { client: "code", model }).client, "code", `model ${model}`);
  }
});

test("a precise gateway id reports its owning client", () => {
  const route = resolveRoute(compiled, { client: "code", model: "anthropic.gateway.ep_map.some-model" });
  assert.equal(route.kind, "precise");
  assert.equal(route.client, "code");
  assert.equal(route.upstreamModel, "some-model");
});
