import assert from "node:assert/strict";
import test from "node:test";
import { resolveUpstreamUrl } from "../scripts/lib/gateway/upstream.mjs";

test("bare host gets the versioned path", () => {
  assert.equal(resolveUpstreamUrl("https://api.example.com", "anthropic"), "https://api.example.com/v1/messages");
  assert.equal(resolveUpstreamUrl("https://api.example.com/", "chat"), "https://api.example.com/v1/chat/completions");
});

test("versioned bases only get the trailing segment", () => {
  assert.equal(resolveUpstreamUrl("https://ark.example.com/api/v3", "anthropic"), "https://ark.example.com/api/v3/messages");
  assert.equal(resolveUpstreamUrl("https://api.example.com/v4", "chat"), "https://api.example.com/v4/chat/completions");
});

test("full paths are used verbatim", () => {
  assert.equal(resolveUpstreamUrl("https://x/v1/messages", "anthropic"), "https://x/v1/messages");
  assert.equal(resolveUpstreamUrl("https://x/v1/chat/completions", "chat"), "https://x/v1/chat/completions");
  assert.equal(resolveUpstreamUrl("https://x/messages", "anthropic"), "https://x/messages");
});

/* ------------------------------------------------------------ auth headers */

test("bearer endpoints use Authorization, not x-api-key", async () => {
  const { authHeaders } = await import("../scripts/lib/gateway/upstream.mjs");
  assert.deepEqual(authHeaders({ type: "anthropic", auth: "bearer" }, "k"), { authorization: "Bearer k" });
  assert.deepEqual(authHeaders({ type: "anthropic", auth: "x-api-key" }, "k"), { "x-api-key": "k" });
});

test("undeclared auth follows the endpoint dialect", async () => {
  const { authHeaders } = await import("../scripts/lib/gateway/upstream.mjs");
  assert.deepEqual(authHeaders({ type: "anthropic" }, "k"), { "x-api-key": "k" });
  assert.deepEqual(authHeaders({ type: "openai-chat" }, "k"), { authorization: "Bearer k" });
});

test("no key means no auth header", async () => {
  const { authHeaders } = await import("../scripts/lib/gateway/upstream.mjs");
  assert.deepEqual(authHeaders({ type: "anthropic", auth: "bearer" }, ""), {});
});
