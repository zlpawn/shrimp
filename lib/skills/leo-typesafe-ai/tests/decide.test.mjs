import test from "node:test";
import assert from "node:assert/strict";

import {
  buildAuthHeaders,
  buildPayload,
  decodeKeychainSecret,
  normalizeGeminiInput,
  parseArgs,
  requestDecision,
  resolveProviderConfig,
  resolveProxyUrl,
  validateRequest,
} from "../scripts/decide.mjs";

const REQUEST = {
  state: "Help! My payouts have been failing for 3 days.",
  questions: {
    urgent: {
      type: "noul",
      instructions: "Is this urgent?",
    },
    department: {
      type: "choice",
      instructions: "Which team?",
      criteria: { billing: "Payments", technical: "Bugs" },
    },
    frustration: {
      type: "score",
      instructions: "How frustrated?",
      criteria: ["Calm", "Angry"],
    },
  },
};

test("defaults to OpenRouter with one generic key", () => {
  const args = parseArgs([]);
  const config = resolveProviderConfig(args, { LEO_TYPESAFE_API_KEY: "secret" });
  assert.equal(config.provider, "openrouter");
  assert.equal(config.endpoint, "https://openrouter.ai/api/v1/systemone");
  assert.equal(config.apiKey, "secret");
  assert.equal(config.apiKeyEnv, "LEO_TYPESAFE_API_KEY");
});

test("uses provider-specific keys only as compatibility fallbacks", () => {
  const openrouter = resolveProviderConfig({ provider: "openrouter" }, { OPENROUTER_API_KEY: "or" });
  const typesafe = resolveProviderConfig({ provider: "typesafe" }, { TYPESAFE_API_KEY: "ts" });
  assert.equal(openrouter.apiKey, "or");
  assert.equal(typesafe.apiKey, "ts");
});

test("custom provider needs a URL and defaults to generic key", () => {
  assert.throws(() => resolveProviderConfig({ provider: "custom" }, {}), /requires --url/);
  const config = resolveProviderConfig(
    { provider: "custom", url: "https://example.com/v1/systemone" },
    { LEO_TYPESAFE_API_KEY: "custom" },
  );
  assert.equal(config.apiKey, "custom");
  assert.equal(config.model, "jev-latest");
});

test("validates questions and adds the default model", () => {
  assert.equal(validateRequest(REQUEST), REQUEST);
  const payload = buildPayload(REQUEST, { model: "jev-latest" });
  assert.equal(payload.model, "jev-latest");
  assert.throws(
    () => validateRequest({ state: "x", questions: { bad: { type: "choice", instructions: "x", criteria: { one: null } } } }),
    /at least two criteria/,
  );
});

test("retries a transient response once and returns JSON", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) {
      return new Response(JSON.stringify({ error: { message: "busy" } }), { status: 529 });
    }
    return new Response(JSON.stringify({ model: "jev", answers: {}, usage: {} }), { status: 200 });
  };
  const result = await requestDecision({
    config: {
      endpoint: "https://example.com/v1/systemone",
      apiKey: "secret",
      acceptedKeyEnvs: ["LEO_TYPESAFE_API_KEY"],
    },
    payload: REQUEST,
    retries: 1,
    fetchImpl,
    wait: async () => {},
  });
  assert.equal(calls, 2);
  assert.equal(result.model, "jev");
});

test("never accepts a secret as a CLI argument", () => {
  assert.throws(() => parseArgs(["--api-key", "secret"]), /Unknown argument/);
});

test("resolves gemini provider with google alias, env fallback, and keychain fallback", () => {
  const fromEnv = resolveProviderConfig(
    { provider: "google" },
    { GEMINI_API_KEY: "gem-key" },
    { readKeychain: () => "ignored" },
  );
  assert.equal(fromEnv.provider, "gemini");
  assert.equal(fromEnv.endpoint, "https://generativelanguage.googleapis.com/v1beta/decisions");
  assert.equal(fromEnv.model, "gemini-decision-1");
  assert.equal(fromEnv.authScheme, "x-goog-api-key");
  assert.equal(fromEnv.inputField, "input");
  assert.equal(fromEnv.apiKey, "gem-key");
  assert.equal(fromEnv.keySource, "env");

  const fromKeychain = resolveProviderConfig(
    { provider: "gemini" },
    {},
    { readKeychain: ({ service, account }) => `${service}:${account}:kc-key` },
  );
  assert.equal(fromKeychain.apiKey, "gemini-api:api-key:kc-key");
  assert.equal(fromKeychain.keySource, "keychain:gemini-api");

  const explicitEnvMissing = resolveProviderConfig(
    { provider: "gemini", apiKeyEnv: "CUSTOM_KEY" },
    {},
    { readKeychain: () => "should-not-use" },
  );
  assert.equal(explicitEnvMissing.apiKey, "");
  assert.equal(explicitEnvMissing.keySource, "unset");
});

test("decodes go-keyring-base64 secrets and plain secrets", () => {
  const encoded = `go-keyring-base64:${Buffer.from("AQ_secret_123").toString("base64")}`;
  assert.equal(decodeKeychainSecret(encoded), "AQ_secret_123");
  assert.equal(decodeKeychainSecret("plain-key\n"), "plain-key");
});

test("maps state to Gemini input and normalizes plain objects while preserving content blocks", () => {
  const geminiConfig = resolveProviderConfig({ provider: "gemini" }, { GEMINI_API_KEY: "k" });
  const payload = buildPayload(
    {
      state: { customer: "Alice", message: "Double charged" },
      questions: REQUEST.questions,
    },
    geminiConfig,
  );
  assert.equal("state" in payload, false);
  assert.equal(payload.model, "gemini-decision-1");
  assert.equal(typeof payload.input, "string");
  assert.match(payload.input, /"customer": "Alice"/);

  const blocks = [{ type: "text", text: "Hello" }];
  assert.deepEqual(normalizeGeminiInput(blocks), blocks);
});

test("sends x-goog-api-key header for gemini provider and resolves proxy URLs", async () => {
  let capturedHeaders = null;
  const fetchImpl = async (_url, init) => {
    capturedHeaders = init.headers;
    return new Response(JSON.stringify({ answers: {}, usage: { total_output_tokens: 0 } }), { status: 200 });
  };
  const config = resolveProviderConfig({ provider: "gemini" }, { GEMINI_API_KEY: "gem-secret" });
  assert.deepEqual(buildAuthHeaders(config), { "x-goog-api-key": "gem-secret" });

  await requestDecision({
    config,
    payload: buildPayload(REQUEST, config),
    fetchImpl,
  });
  assert.equal(capturedHeaders["x-goog-api-key"], "gem-secret");
  assert.equal(capturedHeaders.Authorization, undefined);

  assert.equal(
    resolveProxyUrl("https://generativelanguage.googleapis.com/v1beta/decisions", {
      https_proxy: "http://127.0.0.1:7897",
    }),
    "http://127.0.0.1:7897",
  );
  assert.equal(
    resolveProxyUrl("https://generativelanguage.googleapis.com/v1beta/decisions", {
      https_proxy: "http://127.0.0.1:7897",
      no_proxy: "googleapis.com",
    }),
    "",
  );
});

