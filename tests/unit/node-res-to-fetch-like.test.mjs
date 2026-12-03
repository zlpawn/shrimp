import assert from "node:assert/strict";
import { Readable } from "node:stream";
import test from "node:test";

import { classifyCredentialOutcome } from "../../lib/config/credential-cooldown.mjs";
import { nodeResToFetchLike } from "../../lib/http/node-res-to-fetch-like.mjs";

function fakeIncomingMessage({ statusCode, headers, body }) {
  const stream = Readable.from([Buffer.from(body)]);
  stream.statusCode = statusCode;
  stream.headers = headers;
  return stream;
}

test("clone buffers a proxied 429 body for quota classification", async () => {
  const res = fakeIncomingMessage({
    statusCode: 429,
    headers: { "content-type": "text/plain" },
    body: "weekly usage quota",
  });
  const fetchLike = nodeResToFetchLike(res);
  const cloned = fetchLike.clone();

  assert.equal(await cloned.text(), "weekly usage quota");
  assert.equal(await fetchLike.text(), "weekly usage quota");

  assert.deepEqual(
    await classifyCredentialOutcome({ response: fetchLike, nowMs: Date.now() }),
    { kind: "mark", reason: "quota" },
  );
});

test("body stays a live web stream until text or clone consumes it", () => {
  const res = fakeIncomingMessage({
    statusCode: 200,
    headers: {},
    body: "ok",
  });
  const fetchLike = nodeResToFetchLike(res);
  const first = fetchLike.body;
  const second = fetchLike.body;
  assert.equal(first, second);
  assert.throws(() => fetchLike.clone(), /already streamed/);
});