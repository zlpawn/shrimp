import assert from "node:assert/strict";
import test from "node:test";

import {
  attemptSequence,
  selectFirstCredential,
} from "../../lib/config/credential-order.mjs";

const config = [
  { credentialId: "a", apiKey: "secret-a" },
  { credentialId: "b", apiKey: "secret-b" },
  { credentialId: "c", apiKey: "secret-c" },
  { credentialId: "d", apiKey: "secret-d" },
];
const byId = (id) => config.find((item) => item.credentialId === id);

test("failover starts at the candidate head and then walks the remaining sequence", () => {
  const candidates = [byId("b"), byId("c"), byId("a"), byId("d")];
  const first = selectFirstCredential({
    strategy: "failover",
    configOrder: config,
    available: [byId("b")],
    candidates,
    cursor: "c",
  });
  assert.equal(first.credential.credentialId, "b");
  assert.equal(first.remember, false);
  assert.deepEqual(
    attemptSequence(candidates, first.credential, 3).map((item) => item.credentialId),
    ["b", "c", "a"],
  );
});

test("same-request order returns to earlier available keys", () => {
  const candidates = [byId("a"), byId("b"), byId("c"), byId("d")];
  assert.deepEqual(
    attemptSequence(candidates, byId("c"), 3).map((item) => item.credentialId),
    ["c", "a", "b"],
  );
  assert.deepEqual(
    attemptSequence(candidates, byId("b"), 3).map((item) => item.credentialId),
    ["b", "a", "c"],
  );
  assert.deepEqual(
    attemptSequence([byId("c"), byId("d")], byId("c"), 3).map((item) => item.credentialId),
    ["c", "d"],
  );
});

test("round-robin walks config order and skips cooling keys", () => {
  assert.equal(selectFirstCredential({
    strategy: "round-robin",
    configOrder: config.slice(0, 3),
    available: [byId("a"), byId("b"), byId("c")],
    candidates: config.slice(0, 3),
    cursor: null,
  }).credential.credentialId, "a");

  const next = selectFirstCredential({
    strategy: "round-robin",
    configOrder: config.slice(0, 3),
    available: [byId("a"), byId("c")],
    candidates: [byId("a"), byId("c"), byId("b")],
    cursor: "b",
  });
  assert.equal(next.credential.credentialId, "c");
  assert.equal(next.remember, true);

  assert.equal(selectFirstCredential({
    strategy: "round-robin",
    configOrder: config.slice(0, 3),
    available: [byId("a")],
    candidates: [byId("a")],
    cursor: "missing",
  }).credential.credentialId, "a");
});

test("an empty available group uses the soonest cooling key without moving the cursor", () => {
  const picked = selectFirstCredential({
    strategy: "round-robin",
    configOrder: config.slice(0, 3),
    available: [],
    candidates: [byId("c"), byId("a")],
    cursor: "b",
  });
  assert.equal(picked.credential.credentialId, "c");
  assert.equal(picked.remember, false);
  assert.equal(selectFirstCredential({
    strategy: "random",
    configOrder: config.slice(0, 3),
    available: [],
    candidates: [byId("c"), byId("a")],
    cursor: "b",
    random: () => 0,
  }).remember, false);
});

test("random stays inside the available group", () => {
  const picked = selectFirstCredential({
    strategy: "random",
    configOrder: config,
    available: [byId("a"), byId("c")],
    candidates: [byId("a"), byId("c"), byId("b")],
    cursor: null,
    random: () => 0.9,
  });
  assert.equal(picked.credential.credentialId, "c");
  assert.equal(picked.remember, false);
});