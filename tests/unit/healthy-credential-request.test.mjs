import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createCredentialHealthStore } from "../../lib/config/credential-health-store.mjs";
import { runHealthyCredentialRequest } from "../../lib/upstream/healthy-credential-request.mjs";

const credentials = [
  { credentialId: "a", apiKey: "secret-a" },
  { credentialId: "b", apiKey: "secret-b" },
  { credentialId: "c", apiKey: "secret-c" },
];

async function createStore() {
  const dir = await mkdtemp(path.join(tmpdir(), "healthy-credential-"));
  return {
    dir,
    store: createCredentialHealthStore({ dbPath: path.join(dir, "gateway.db") }),
  };
}

test("a 401 is remembered and the next request skips that key", async () => {
  const fixture = await createStore();
  const cursors = new Map();
  const seen = [];
  try {
    const request = async (apiKey) => {
      seen.push(apiKey);
      return new Response(apiKey === "secret-a" ? "no" : "ok", {
        status: apiKey === "secret-a" ? 401 : 200,
      });
    };
    const first = await runHealthyCredentialRequest({
      endpointId: "ep",
      strategy: "failover",
      credentials,
      store: fixture.store,
      cursors,
      request,
    });
    assert.equal(first.status, 200);
    assert.deepEqual(seen, ["secret-a", "secret-b"]);
    seen.length = 0;
    const second = await runHealthyCredentialRequest({
      endpointId: "ep",
      strategy: "failover",
      credentials,
      store: fixture.store,
      cursors,
      request,
    });
    assert.equal(second.status, 200);
    assert.deepEqual(seen, ["secret-b"]);
    assert.equal(fixture.store.readRow("ep", "b"), undefined);
  } finally {
    await rm(fixture.dir, { recursive: true, force: true });
  }
});

test("round-robin records only the first key and then tries earlier available keys", async () => {
  const fixture = await createStore();
  const cursors = new Map([["ep", "b"]]);
  const seen = [];
  try {
    const response = await runHealthyCredentialRequest({
      endpointId: "ep",
      strategy: "round-robin",
      credentials,
      store: fixture.store,
      cursors,
      request: async (apiKey) => {
        seen.push(apiKey);
        if (apiKey === "secret-b") return new Response("ok", { status: 200 });
        return new Response("no", { status: 401 });
      },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(seen, ["secret-c", "secret-a", "secret-b"]);
    assert.equal(cursors.get("ep"), "c");
  } finally {
    await rm(fixture.dir, { recursive: true, force: true });
  }
});

test("all cooled keys are still attempted, and success clears the mark", async () => {
  const fixture = await createStore();
  try {
    fixture.store.recordFailure({
      endpointId: "ep", credentialId: "a", apiKey: "secret-a", reason: "auth",
    });
    const seen = [];
    const response = await runHealthyCredentialRequest({
      endpointId: "ep",
      strategy: "failover",
      credentials: [credentials[0]],
      store: fixture.store,
      cursors: new Map(),
      request: async (apiKey) => {
        seen.push(apiKey);
        return new Response("ok", { status: 200 });
      },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(seen, ["secret-a"]);
    assert.equal(fixture.store.readRow("ep", "a"), undefined);
  } finally {
    await rm(fixture.dir, { recursive: true, force: true });
  }
});

test("timeouts leave no mark and network errors mark transient", async () => {
  const fixture = await createStore();
  try {
    await assert.rejects(() => runHealthyCredentialRequest({
      endpointId: "ep",
      strategy: "failover",
      credentials,
      store: fixture.store,
      cursors: new Map(),
      limits: { perAttemptMs: 20, maxAttempts: 3, totalMs: 50 },
      request: (apiKey, signal) => new Promise((resolve, reject) => {
        const abort = () => reject(Object.assign(
          new Error("Credential request timed out"),
          { name: "AbortError" },
        ));
        if (signal?.aborted) abort();
        else signal?.addEventListener("abort", () => abort(), { once: true });
      }),
    }));
    assert.equal(fixture.store.readRow("ep", "a"), undefined);

    await runHealthyCredentialRequest({
      endpointId: "ep",
      strategy: "failover",
      credentials,
      store: fixture.store,
      cursors: new Map(),
      request: async (apiKey) => {
        if (apiKey === "secret-a") throw new Error("socket closed");
        return new Response("ok", { status: 200 });
      },
    });
    assert.equal(fixture.store.readRow("ep", "a").reason, "transient");
  } finally {
    await rm(fixture.dir, { recursive: true, force: true });
  }
});

test("caller abort stops the request and writes no mark", async () => {
  const fixture = await createStore();
  const parent = new AbortController();
  parent.abort();
  try {
    await assert.rejects(() => runHealthyCredentialRequest({
      endpointId: "ep",
      strategy: "failover",
      credentials,
      store: fixture.store,
      cursors: new Map(),
      parentSignal: parent.signal,
      request: async () => new Response("ok", { status: 200 }),
    }));
    assert.equal(fixture.store.readRow("ep", "a"), undefined);
  } finally {
    await rm(fixture.dir, { recursive: true, force: true });
  }
});

test("upstream success is returned even when the health store write fails", async () => {
  const fixture = await createStore();
  try {
    const response = await runHealthyCredentialRequest({
      endpointId: "ep",
      strategy: "failover",
      credentials: [credentials[0]],
      store: {
        ...fixture.store,
        prepare: (...args) => fixture.store.prepare(...args),
        recordSuccess() {
          throw new Error("sqlite locked");
        },
      },
      cursors: new Map(),
      request: async () => new Response("ok", { status: 200 }),
    });
    assert.equal(response.status, 200);
  } finally {
    await rm(fixture.dir, { recursive: true, force: true });
  }
});

test("attempt logs do not contain raw keys", async () => {
  const fixture = await createStore();
  const logs = [];
  try {
    await runHealthyCredentialRequest({
      endpointId: "ep",
      strategy: "random",
      credentials,
      store: fixture.store,
      cursors: new Map(),
      random: () => 0,
      onAttempt(info) { logs.push(JSON.stringify(info)); },
      request: async () => new Response("ok", { status: 200 }),
    });
    assert.equal(logs.some((line) => line.includes("secret-")), false);
    assert.match(logs[0], /"credentialId":"a"/);
  } finally {
    await rm(fixture.dir, { recursive: true, force: true });
  }
});