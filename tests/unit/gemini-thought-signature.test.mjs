import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  GEMINI_SKIP_THOUGHT_SIGNATURE,
  _clearThoughtSignatureCache,
  attachOpenAIChatThoughtSignature,
  cacheThoughtSignature,
  extractOpenAIChatThoughtSignature,
  getThoughtSignature,
  isGeminiOpenAIChatTarget,
  saveThoughtSignaturesToDisk,
} from "../../lib/gemini/thought-signature-cache.mjs";
import { responsesRequestToChat } from "../../lib/codex/chat-request-adapter.mjs";
import { chatCompletionToResponse } from "../../lib/codex/chat-response-adapter.mjs";

test("extracts and caches Gemini OpenAI-compat thought_signature", () => {
  _clearThoughtSignatureCache();
  const sig = extractOpenAIChatThoughtSignature({
    id: "call_1",
    extra_content: { google: { thought_signature: "CiQBj4..." } },
  });
  assert.equal(sig, "CiQBj4...");

  cacheThoughtSignature("call_1", sig);
  assert.equal(getThoughtSignature("call_1"), "CiQBj4...");

  cacheThoughtSignature("call_skip", GEMINI_SKIP_THOUGHT_SIGNATURE);
  assert.equal(getThoughtSignature("call_skip"), null);
});

test("detects Gemini OpenAI-chat targets by base_url or model name", () => {
  assert.equal(
    isGeminiOpenAIChatTarget({ base_url: "https://generativelanguage.googleapis.com/v1beta/openai/" }, "custom-alias"),
    true,
  );
  assert.equal(
    isGeminiOpenAIChatTarget({ base_url: "https://openrouter.ai/api/v1" }, "google/gemini-2.5-pro"),
    true,
  );
  assert.equal(
    isGeminiOpenAIChatTarget({ base_url: "https://api.deepseek.com/v1" }, "deepseek-chat"),
    false,
  );
});

test("attaches cached signature or Gemini-only skip fallback on first tool call", () => {
  _clearThoughtSignatureCache();
  cacheThoughtSignature("call_cached", "real_sig_123");

  const cachedCall = attachOpenAIChatThoughtSignature(
    { id: "call_cached", type: "function", function: { name: "WebSearch", arguments: "{}" } },
    { provider: { base_url: "https://generativelanguage.googleapis.com/v1beta/openai/" }, model: "gemini-4-neon", isFirstInTurn: true },
  );
  assert.equal(cachedCall.extra_content.google.thought_signature, "real_sig_123");

  const uncachedFirstGemini = attachOpenAIChatThoughtSignature(
    { id: "call_from_deepseek", type: "function", function: { name: "WebSearch", arguments: "{}" } },
    { provider: { base_url: "https://generativelanguage.googleapis.com/v1beta/openai/" }, model: "gemini-4-neon", isFirstInTurn: true },
  );
  assert.equal(uncachedFirstGemini.extra_content.google.thought_signature, GEMINI_SKIP_THOUGHT_SIGNATURE);

  const uncachedSecondParallel = attachOpenAIChatThoughtSignature(
    { id: "call_parallel_2", type: "function", function: { name: "Read", arguments: "{}" } },
    { provider: { base_url: "https://generativelanguage.googleapis.com/v1beta/openai/" }, model: "gemini-4-neon", isFirstInTurn: false },
  );
  assert.equal(uncachedSecondParallel.extra_content, undefined);

  const nonGemini = attachOpenAIChatThoughtSignature(
    { id: "call_other", type: "function", function: { name: "WebSearch", arguments: "{}" } },
    { provider: { base_url: "https://api.deepseek.com/v1" }, model: "deepseek-chat", isFirstInTurn: true },
  );
  assert.equal(nonGemini.extra_content, undefined);
});

test("persists cached signatures alongside GATEWAY_CONFIG_FILE and round-trips through Responses adapter", () => {
  const prevConfig = process.env.GATEWAY_CONFIG_FILE;
  const tempDir = mkdtempSync(path.join(tmpdir(), "gemini-sig-test-"));
  try {
    process.env.GATEWAY_CONFIG_FILE = path.join(tempDir, "gateway.config.json");
    _clearThoughtSignatureCache();

    chatCompletionToResponse({
      completion: {
        id: "chatcmpl_1",
        choices: [{
          message: {
            role: "assistant",
            tool_calls: [{
              id: "call_resp_1",
              type: "function",
              function: { name: "WebSearch", arguments: "{\"query\":\"test\"}" },
              extra_content: { google: { thought_signature: "sig_from_chat_completion" } },
            }],
          },
        }],
      },
      model: "gemini-4-neon",
    });

    saveThoughtSignaturesToDisk();
    const { body } = responsesRequestToChat({
      model: "gemini-4-neon",
      input: [
        { role: "user", content: [{ type: "input_text", text: "hi" }] },
        { type: "function_call", call_id: "call_resp_1", name: "WebSearch", arguments: "{\"query\":\"test\"}" },
        { type: "function_call_output", call_id: "call_resp_1", output: "ok" },
      ],
    }, "gemini-4-neon", {
      provider: { base_url: "https://generativelanguage.googleapis.com/v1beta/openai/" },
    });

    assert.equal(
      body.messages[1].tool_calls[0].extra_content.google.thought_signature,
      "sig_from_chat_completion",
    );
  } finally {
    if (prevConfig === undefined) delete process.env.GATEWAY_CONFIG_FILE;
    else process.env.GATEWAY_CONFIG_FILE = prevConfig;
    rmSync(tempDir, { recursive: true, force: true });
  }
});
