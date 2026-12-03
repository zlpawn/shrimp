import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  createCredentialHealthStore,
  hashApiKey,
} from "../../lib/config/credential-health-store.mjs";

const HOUR = 60 * 60 * 1000;

function credentials() {
  return [
    { credentialId: "a", apiKey: "secret-a" },
    { credentialId: "b", apiKey: "secret-b" },
    { credentialId: "c", apiKey: "secret-c" },
  ];
}

async function createFixture() {
  const dir = await mkdtemp(path.join(tmpdir(), "credential-health-"));
  let now = Date.parse("2026-12-03T00:00:00Z");
  const store = createCredentialHealthStore({
    dbPath: path.join(dir, "gateway.db"),
    clock: { now: () => now },
  });
  return {
    dir,
    store,
    setNow(value) { now = value; },
    now() { return now; },
  };
}

test("recordFailure persists auth state and hides the raw key", async () => {
  const fixture = await createFixture();
  try {
    fixture.store.recordFailure({
      endpointId: "ep",
      credentialId: "a",
      apiKey: "secret-a",
      reason: "auth",
    });
    const row = fixture.store.readRow("ep", "a");
    assert.equal(row.reason, "auth");
    assert.equal(row.failure_count, 1);
    assert.equal(row.key_hash, hashApiKey("secret-a"));
    assert.equal(row.unavailable_until, fixture.now() + 15 * 60 * 1000);
    const raw = await readFile(path.join(fixture.dir, "gateway.db"));
    assert.equal(raw.includes(Buffer.from("secret-a")), false);
  } finally {
    await rm(fixture.dir, { recursive: true, force: true });
  }
});

test("same reason grows, a new reason starts at one, and success deletes the row", async () => {
  const fixture = await createFixture();
  try {
    fixture.store.recordFailure({
      endpointId: "ep", credentialId: "a", apiKey: "secret-a", reason: "transient",
    });
    fixture.store.recordFailure({
      endpointId: "ep", credentialId: "a", apiKey: "secret-a", reason: "transient",
    });
    assert.equal(fixture.store.readRow("ep", "a").failure_count, 2);
    assert.equal(
      fixture.store.readRow("ep", "a").unavailable_until,
      fixture.now() + 60 * 1000,
    );
    fixture.store.recordFailure({
      endpointId: "ep", credentialId: "a", apiKey: "secret-a", reason: "auth",
    });
    assert.equal(fixture.store.readRow("ep", "a").failure_count, 1);
    assert.equal(fixture.store.readRow("ep", "a").reason, "auth");
    fixture.store.recordSuccess({ endpointId: "ep", credentialId: "a" });
    assert.equal(fixture.store.readRow("ep", "a"), undefined);
  } finally {
    await rm(fixture.dir, { recursive: true, force: true });
  }
});

test("prepare drops expired, changed, and removed credentials", async () => {
  const fixture = await createFixture();
  try {
    fixture.store.recordFailure({
      endpointId: "ep", credentialId: "a", apiKey: "secret-a", reason: "quota",
    });
    fixture.store.recordFailure({
      endpointId: "ep", credentialId: "b", apiKey: "secret-b", reason: "auth",
    });
    fixture.store.recordFailure({
      endpointId: "ep", credentialId: "gone", apiKey: "secret-gone", reason: "auth",
    });
    fixture.setNow(fixture.now() + 7 * HOUR);
    const prepared = fixture.store.prepare("ep", [
      { credentialId: "a", apiKey: "secret-a" },
      { credentialId: "b", apiKey: "replaced-b" },
    ]);
    assert.deepEqual(prepared.available.map((item) => item.credentialId), ["a", "b"]);
    assert.deepEqual(prepared.cooling, []);
    assert.equal(fixture.store.readRow("ep", "a"), undefined);
    assert.equal(fixture.store.readRow("ep", "gone"), undefined);
    fixture.store.recordFailure({
      endpointId: "ep", credentialId: "b", apiKey: "replaced-b", reason: "auth",
    });
    assert.equal(fixture.store.readRow("ep", "b").failure_count, 1);
  } finally {
    await rm(fixture.dir, { recursive: true, force: true });
  }
});

test("prepare orders cooling keys by recovery time and keeps config order for ties", async () => {
  const fixture = await createFixture();
  try {
    fixture.store.recordFailure({
      endpointId: "ep", credentialId: "a", apiKey: "secret-a", reason: "quota",
    });
    fixture.store.recordFailure({
      endpointId: "ep", credentialId: "c", apiKey: "secret-c", reason: "transient",
    });
    const prepared = fixture.store.prepare("ep", credentials());
    assert.deepEqual(prepared.available.map((item) => item.credentialId), ["b"]);
    assert.deepEqual(prepared.cooling.map((item) => item.credentialId), ["c", "a"]);
    assert.deepEqual(prepared.candidates.map((item) => item.credentialId), ["b", "c", "a"]);
  } finally {
    await rm(fixture.dir, { recursive: true, force: true });
  }
});

test("reopening the database still sees an unexpired mark", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "credential-health-reopen-"));
  const dbPath = path.join(dir, "gateway.db");
  try {
    const now = Date.parse("2026-12-03T00:00:00Z");
    createCredentialHealthStore({ dbPath, clock: { now: () => now } }).recordFailure({
      endpointId: "ep", credentialId: "a", apiKey: "secret-a", reason: "auth",
    });
    const reopened = createCredentialHealthStore({ dbPath, clock: { now: () => now } });
    assert.equal(reopened.readRow("ep", "a").reason, "auth");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});