import assert from "node:assert/strict";
import test from "node:test";
import { validateConfig } from "../scripts/lib/config/schema.mjs";

const base = () => ({
  server: { port: 8787 },
  clients: {
    code: { endpoints: [{ id: "ep_1", name: "a", type: "anthropic", base_url: "https://x" }] },
  },
});

test("valid chat endpoint passes", () => {
  assert.deepEqual(validateConfig(base()), []);
});

test("duplicate endpoint ids are rejected with both locations", () => {
  const config = base();
  config.clients.desktop = { endpoints: [{ id: "ep_1", name: "b", type: "anthropic", base_url: "https://y" }] };
  const issues = validateConfig(config);
  const duplicate = issues.find((issue) => issue.code === "duplicate_endpoint_id");
  assert.ok(duplicate);
  assert.match(duplicate.message, /also at clients\.code/);
});

test("web_search requires a supported provider", () => {
  const config = base();
  config.clients.code.endpoints.push({ id: "ep_2", name: "s", purpose: "web_search" });
  const missing = validateConfig(config).find((issue) => issue.code === "missing_provider");
  assert.ok(missing);

  config.clients.code.endpoints[1].provider = "bing";
  const unsupported = validateConfig(config).find((issue) => issue.code === "unsupported_provider");
  assert.ok(unsupported);
});

test("vision_fallback model must come from the endpoint model list", () => {
  const config = base();
  config.clients.code.endpoints.push({
    id: "ep_v", name: "v", purpose: "vision_fallback", type: "anthropic",
    base_url: "https://x", models: ["m1"], vision_model: "m2",
  });
  assert.ok(validateConfig(config).some((issue) => issue.code === "invalid_vision_model"));
});

test("media provider must support the requested purpose", () => {
  const config = base();
  config.clients.code.endpoints.push({
    id: "ep_m", name: "m", purpose: "audio_tts", provider: "grok-subscription",
  });
  assert.ok(validateConfig(config).some((issue) => issue.code === "provider_purpose_mismatch"));
});

test("embedding endpoints must speak OpenAI-compatible protocol", () => {
  const config = base();
  config.clients.code.endpoints.push({
    id: "ep_e", name: "e", purpose: "embedding", type: "anthropic", base_url: "https://x",
  });
  assert.ok(validateConfig(config).some((issue) => issue.code === "invalid_embedding_type"));
});
