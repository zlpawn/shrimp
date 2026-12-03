import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyCredentialOutcome,
  cooldownMs,
  parseRetryAfter,
} from "../../lib/config/credential-cooldown.mjs";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

test("auth and transient cooldowns double until their caps", () => {
  assert.equal(cooldownMs("auth", 1), 15 * MINUTE);
  assert.equal(cooldownMs("auth", 2), 30 * MINUTE);
  assert.equal(cooldownMs("auth", 20), 6 * HOUR);
  assert.equal(cooldownMs("transient", 1), 30 * 1000);
  assert.equal(cooldownMs("transient", 2), 60 * 1000);
  assert.equal(cooldownMs("transient", 20), 5 * MINUTE);
});

test("quota stays at six hours and rate limits honor a positive Retry-After", () => {
  assert.equal(cooldownMs("quota", 1), 6 * HOUR);
  assert.equal(cooldownMs("quota", 4), 6 * HOUR);
  assert.equal(cooldownMs("rate_limit", 3), MINUTE);
  assert.equal(cooldownMs("rate_limit", 1, 10 * MINUTE), 10 * MINUTE);
  assert.equal(cooldownMs("rate_limit", 1, 3 * HOUR), HOUR);
});

test("parseRetryAfter rejects missing, non-positive, past, and garbage values", () => {
  const now = Date.parse("2026-12-03T00:00:00Z");
  assert.deepEqual(parseRetryAfter(null, now), {
    present: false, usable: false, delayMs: null,
  });
  assert.equal(parseRetryAfter("0", now).usable, false);
  assert.equal(parseRetryAfter("-5", now).usable, false);
  assert.equal(parseRetryAfter("Wed, 21 Oct 2015 07:28:00 GMT", now).usable, false);
  assert.equal(parseRetryAfter("later", now).usable, false);
  assert.equal(parseRetryAfter("15", now).delayMs, 15_000);
  assert.equal(
    parseRetryAfter("Thu, 03 Dec 2026 00:01:00 GMT", now).delayMs,
    MINUTE,
  );
});

test("classify marks auth, quota, rate limit, and 5xx, and clears success", async () => {
  const now = Date.parse("2026-12-03T00:00:00Z");
  assert.deepEqual(
    await classifyCredentialOutcome({
      response: new Response("", { status: 401 }), nowMs: now,
    }),
    { kind: "mark", reason: "auth" },
  );
  assert.equal((await classifyCredentialOutcome({
    response: new Response("", { status: 403 }), nowMs: now,
  })).reason, "auth");
  assert.equal((await classifyCredentialOutcome({
    response: new Response("weekly usage quota", { status: 429 }), nowMs: now,
  })).reason, "quota");
  assert.deepEqual(await classifyCredentialOutcome({
    response: new Response("busy", {
      status: 429,
      headers: { "retry-after": "30" },
    }),
    nowMs: now,
  }), { kind: "mark", reason: "rate_limit", retryAfterMs: 30_000 });
  assert.equal((await classifyCredentialOutcome({
    response: new Response("", { status: 429 }), nowMs: now,
  })).reason, "rate_limit");
  assert.equal((await classifyCredentialOutcome({
    response: new Response("", { status: 503 }), nowMs: now,
  })).reason, "transient");
  assert.equal((await classifyCredentialOutcome({
    response: new Response("ok", { status: 200 }), nowMs: now,
  })).kind, "clear");
});

test("bad Retry-After switches without a mark; timeout and cancel do not mark", async () => {
  const now = Date.parse("2026-12-03T00:00:00Z");
  assert.deepEqual(await classifyCredentialOutcome({
    response: new Response("", { status: 429, headers: { "retry-after": "0" } }),
    nowMs: now,
  }), { kind: "switch" });
  assert.equal((await classifyCredentialOutcome({
    response: new Response("", { status: 400 }), nowMs: now,
  })).kind, "return");
  assert.deepEqual(await classifyCredentialOutcome({
    error: Object.assign(new Error("Credential request timed out"), { name: "AbortError" }),
    parentAborted: false,
    nowMs: now,
  }), { kind: "switch" });
  assert.equal((await classifyCredentialOutcome({
    error: Object.assign(new Error("aborted"), { name: "AbortError" }),
    parentAborted: true,
    nowMs: now,
  })).kind, "stop");
  assert.equal((await classifyCredentialOutcome({
    error: new Error("socket closed"),
    parentAborted: false,
    nowMs: now,
  })).reason, "transient");
});