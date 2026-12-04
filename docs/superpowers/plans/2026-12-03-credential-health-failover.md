# 多 key 健康标记 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 一把 key 被确认失败后，把恢复时间写入 `gateway.db`，之后的请求优先用其他 key；没有其他 key 时仍用恢复时间最近的那把发送真实请求。

**Architecture:** 冷却时长和失败分类是纯函数。SQLite 只保存标记。选 key 按「可用组 + 冷却组」排成一条序列，第一把由策略决定，失败后沿这条序列继续。`server.js` 里所有带 `api_keys` 的请求都走这个编排；没有 `api_keys` 的旧节点保持原样。

**Tech Stack:** Node.js 内置 `node:test`、`node:sqlite`、`node:crypto`。不新增依赖。

## Global Constraints

- 标记写在配置文件所在目录的 `gateway.db`，表名 `credential_health`。
- `reason` 只取 `auth`、`quota`、`rate_limit`、`transient`。
- 401/403：15 分钟起，相同原因翻倍，上限 6 小时。
- 额度用尽：6 小时，不翻倍。判定沿用 `isDeterministicQuotaError`，只读 `response.clone()`。
- 其他 429：有可用 `Retry-After` 时用该值，没有这个头时 60 秒，上限 1 小时，不翻倍。值为 0、负数、过去的日期或无法解析时不写标记，但同一次请求仍换 key。
- 5xx 和网络错误：30 秒起，翻倍，上限 5 分钟。
- 原因变化时 `failure_count` 重置为 1。过期行在读取时删除，下一次失败从 1 开始。
- 2xx 删除该行。400 和其他未列出的 4xx 不写标记，也不换 key。
- `perAttemptMs` 超时产生的 `AbortError` 换 key，不写标记。调用方取消停止整次请求，不写标记。
- 不修改 `MULTI_KEY_RETRY_LIMITS`（最多 3 次、单次 15 秒、总共 30 秒）。
- 不增加后台探活。不改面板。不改 `lib/skills/leo-shrimp-core`。
- 库和日志都不存密钥明文，只存 SHA-256。
- 轮询位置只在进程内存里，按 `endpointId` 保存，不进数据库。
- 每个任务只提交该任务列出的文件。工作区里已有的桌面、配置和其他未提交改动不要加进这些提交。

---

### Task 1: 失败分类与冷却时长

**Files:**
- Create: `lib/config/credential-cooldown.mjs`
- Test: `tests/unit/credential-cooldown.test.mjs`

**Interfaces:**
- Consumes: `isDeterministicQuotaError` from `lib/upstream-retry.mjs`
- Produces:
  - `cooldownMs(reason: string, failureCount: number, retryAfterMs?: number | null): number`
  - `parseRetryAfter(header: string | null, nowMs: number): { present: boolean, usable: boolean, delayMs: number | null }`
  - `classifyCredentialOutcome({ response, error, parentAborted, nowMs }): Promise<{ kind: "clear" | "mark" | "switch" | "return" | "stop", reason?: string, retryAfterMs?: number }>`

- [ ] **Step 1: Write the failing test**

把下面的文件写成 `tests/unit/credential-cooldown.test.mjs`。

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/unit/credential-cooldown.test.mjs`

Expected: FAIL，找不到 `lib/config/credential-cooldown.mjs`。

- [ ] **Step 3: Write minimal implementation**

把下面的文件写成 `lib/config/credential-cooldown.mjs`。

```js
import { isDeterministicQuotaError } from "../upstream-retry.mjs";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

const RULES = Object.freeze({
  auth: { firstMs: 15 * MINUTE, capMs: 6 * HOUR, grow: true },
  quota: { firstMs: 6 * HOUR, capMs: 6 * HOUR, grow: false },
  rate_limit: { firstMs: MINUTE, capMs: HOUR, grow: false },
  transient: { firstMs: 30 * 1000, capMs: 5 * MINUTE, grow: true },
});

export function cooldownMs(reason, failureCount, retryAfterMs = null) {
  const rule = RULES[reason];
  if (!rule) throw new TypeError(`Unknown credential failure reason: ${reason}`);
  const count = Math.max(1, Number(failureCount) || 1);
  let delay = rule.grow ? rule.firstMs * (2 ** (count - 1)) : rule.firstMs;
  if (reason === "rate_limit" && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
    delay = retryAfterMs;
  }
  return Math.min(rule.capMs, delay);
}

export function parseRetryAfter(header, nowMs) {
  if (header == null || String(header).trim() === "") {
    return { present: false, usable: false, delayMs: null };
  }
  const text = String(header).trim();
  const seconds = /^\d+$/.test(text) ? Number(text) * 1000 : Number.NaN;
  const delayMs = Number.isFinite(seconds) ? seconds : Date.parse(text) - nowMs;
  if (!Number.isFinite(delayMs)) {
    return { present: true, usable: false, delayMs: null };
  }
  return { present: true, usable: delayMs > 0, delayMs };
}

export async function classifyCredentialOutcome({
  response = null,
  error = null,
  parentAborted = false,
  nowMs,
} = {}) {
  if (parentAborted) return { kind: "stop" };
  if (error) {
    if (error.name === "AbortError") return { kind: "switch" };
    return { kind: "mark", reason: "transient" };
  }

  const status = Number(response?.status || 0);
  if (status >= 200 && status < 300) return { kind: "clear" };
  if (status === 401 || status === 403) return { kind: "mark", reason: "auth" };
  if (status === 429) {
    let quota = false;
    try {
      quota = isDeterministicQuotaError(await response.clone().text());
    } catch {
      quota = false;
    }
    if (quota) return { kind: "mark", reason: "quota" };
    const parsed = parseRetryAfter(response.headers?.get?.("retry-after"), nowMs);
    if (!parsed.present) return { kind: "mark", reason: "rate_limit" };
    if (!parsed.usable) return { kind: "switch" };
    return { kind: "mark", reason: "rate_limit", retryAfterMs: parsed.delayMs };
  }
  if (status >= 500 && status <= 599) return { kind: "mark", reason: "transient" };
  return { kind: "return" };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/unit/credential-cooldown.test.mjs`

Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add lib/config/credential-cooldown.mjs tests/unit/credential-cooldown.test.mjs
git commit -m "$(cat <<'EOF'
feat: classify multi-key failures into cooldown durations

EOF
)"
```

---

### Task 2: gateway.db 里的健康记录

**Files:**
- Create: `lib/config/credential-health-store.mjs`
- Test: `tests/unit/credential-health-store.test.mjs`

**Interfaces:**
- Consumes: `cooldownMs` from Task 1
- Produces:
  - `hashApiKey(apiKey: string): string`
  - `createCredentialHealthStore({ dbPath: string, clock?: { now(): number } })`
  - `store.prepare(endpointId: string, credentials: { credentialId: string, apiKey: string }[]): { available, cooling, candidates }`
  - `store.recordFailure({ endpointId, credentialId, apiKey, reason, retryAfterMs?, now? }): void`
  - `store.recordSuccess({ endpointId, credentialId }): void`
  - `store.readRow(endpointId, credentialId): object | undefined`

`prepare` 删除过期行、密钥哈希不匹配的行，以及 `credentials` 里已经不存在的 `credential_id`。可用组保持传入顺序。冷却组按 `unavailable_until` 升序，时间相同保持传入顺序。`candidates` 是可用组接冷却组。

- [ ] **Step 1: Write the failing test**

把下面的文件写成 `tests/unit/credential-health-store.test.mjs`。

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/unit/credential-health-store.test.mjs`

Expected: FAIL，找不到 `lib/config/credential-health-store.mjs`。

- [ ] **Step 3: Write minimal implementation**

把下面的文件写成 `lib/config/credential-health-store.mjs`。

```js
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { cooldownMs } from "./credential-cooldown.mjs";

export function hashApiKey(apiKey) {
  return crypto.createHash("sha256").update(String(apiKey)).digest("hex");
}

export function createCredentialHealthStore({
  dbPath,
  clock = { now: () => Date.now() },
} = {}) {
  const resolved = path.resolve(dbPath);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  const db = new DatabaseSync(resolved);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS credential_health (
      endpoint_id TEXT NOT NULL,
      credential_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      unavailable_until INTEGER NOT NULL,
      failure_count INTEGER NOT NULL,
      key_hash TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (endpoint_id, credential_id)
    );
  `);

  const selectAll = db.prepare(`
    SELECT credential_id, reason, unavailable_until, failure_count, key_hash
    FROM credential_health WHERE endpoint_id = ?
  `);
  const selectOne = db.prepare(`
    SELECT endpoint_id, credential_id, reason, unavailable_until, failure_count, key_hash, updated_at
    FROM credential_health WHERE endpoint_id = ? AND credential_id = ?
  `);
  const remove = db.prepare(`
    DELETE FROM credential_health WHERE endpoint_id = ? AND credential_id = ?
  `);
  const upsert = db.prepare(`
    INSERT INTO credential_health (
      endpoint_id, credential_id, reason, unavailable_until, failure_count, key_hash, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(endpoint_id, credential_id) DO UPDATE SET
      reason = excluded.reason,
      unavailable_until = excluded.unavailable_until,
      failure_count = excluded.failure_count,
      key_hash = excluded.key_hash,
      updated_at = excluded.updated_at
  `);

  return {
    prepare(endpointId, credentials) {
      const now = clock.now();
      const known = new Map(credentials.map((item, index) => [item.credentialId, index]));
      for (const row of selectAll.all(endpointId)) {
        const index = known.get(row.credential_id);
        const current = index == null ? null : credentials[index];
        const expired = row.unavailable_until <= now;
        const changed = current && row.key_hash !== hashApiKey(current.apiKey);
        if (index == null || expired || changed) remove.run(endpointId, row.credential_id);
      }
      const active = new Map(
        selectAll.all(endpointId).map((row) => [row.credential_id, row]),
      );
      const available = [];
      const cooling = [];
      credentials.forEach((credential, index) => {
        const row = active.get(credential.credentialId);
        if (!row) available.push(credential);
        else cooling.push({ credential, until: row.unavailable_until, index });
      });
      cooling.sort((left, right) => left.until - right.until || left.index - right.index);
      const coolingCredentials = cooling.map((item) => item.credential);
      return {
        available,
        cooling: coolingCredentials,
        candidates: [...available, ...coolingCredentials],
      };
    },
    recordFailure({
      endpointId,
      credentialId,
      apiKey,
      reason,
      retryAfterMs = null,
      now = clock.now(),
    }) {
      const existing = selectOne.get(endpointId, credentialId);
      const sameOpenReason = existing
        && existing.reason === reason
        && existing.unavailable_until > now
        && existing.key_hash === hashApiKey(apiKey);
      const failureCount = sameOpenReason ? existing.failure_count + 1 : 1;
      upsert.run(
        endpointId,
        credentialId,
        reason,
        now + cooldownMs(reason, failureCount, retryAfterMs),
        failureCount,
        hashApiKey(apiKey),
        now,
      );
    },
    recordSuccess({ endpointId, credentialId }) {
      remove.run(endpointId, credentialId);
    },
    readRow(endpointId, credentialId) {
      return selectOne.get(endpointId, credentialId);
    },
  };
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/unit/credential-health-store.test.mjs tests/unit/credential-cooldown.test.mjs`

Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add lib/config/credential-health-store.mjs tests/unit/credential-health-store.test.mjs
git commit -m "$(cat <<'EOF'
feat: persist credential health marks in gateway.db

EOF
)"
```

---

### Task 3: 第一把 key 和同一次请求的后续顺序

**Files:**
- Create: `lib/config/credential-order.mjs`
- Test: `tests/unit/credential-order.test.mjs`

**Interfaces:**
- Consumes: 无
- Produces:
  - `selectFirstCredential({ strategy, configOrder, available, candidates, cursor, random }): { credential, remember }`
  - `attemptSequence(candidates, first, maxAttempts): credentials[]`

`remember === true` 只出现在轮询且可用组非空时。调用方每个用户请求只根据这个返回值更新一次游标。

- [ ] **Step 1: Write the failing test**

把下面的文件写成 `tests/unit/credential-order.test.mjs`。

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/unit/credential-order.test.mjs`

Expected: FAIL，找不到 `lib/config/credential-order.mjs`。

- [ ] **Step 3: Write minimal implementation**

把下面的文件写成 `lib/config/credential-order.mjs`。

```js
export function selectFirstCredential({
  strategy,
  configOrder,
  available,
  candidates,
  cursor = null,
  random = Math.random,
}) {
  if (!candidates.length) return { credential: null, remember: false };
  if (!available.length) return { credential: candidates[0], remember: false };
  if (strategy === "random") {
    const index = Math.min(
      available.length - 1,
      Math.floor(random() * available.length),
    );
    return { credential: available[index], remember: false };
  }
  if (strategy === "round-robin") {
    const start = configOrder.findIndex((item) => item.credentialId === cursor);
    if (start === -1) return { credential: available[0], remember: true };
    const availableIds = new Set(available.map((item) => item.credentialId));
    for (let step = 1; step <= configOrder.length; step += 1) {
      const credential = configOrder[(start + step) % configOrder.length];
      if (availableIds.has(credential.credentialId)) {
        return { credential, remember: true };
      }
    }
    return { credential: available[0], remember: true };
  }
  return { credential: candidates[0], remember: false };
}

export function attemptSequence(candidates, first, maxAttempts) {
  const rest = candidates.filter((item) => item.credentialId !== first.credentialId);
  return [first, ...rest].slice(0, Math.max(0, maxAttempts));
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/unit/credential-order.test.mjs`

Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add lib/config/credential-order.mjs tests/unit/credential-order.test.mjs
git commit -m "$(cat <<'EOF'
feat: order multi-key attempts around health marks

EOF
)"
```

---

### Task 4: 把分类、记录和顺序接进同一次请求

**Files:**
- Create: `lib/upstream/healthy-credential-request.mjs`
- Modify: `lib/upstream-retry.mjs` 的 `shouldFailoverCredential`
- Test: `tests/unit/healthy-credential-request.test.mjs`
- Test: `tests/unit/upstream-retry.test.mjs`

**Interfaces:**
- Consumes: Task 1 的 `classifyCredentialOutcome`，Task 2 的 store，Task 3 的 `selectFirstCredential` 和 `attemptSequence`，现有 `runCredentialFailover`
- Produces: `runHealthyCredentialRequest({ endpointId, strategy, credentials, store, cursors, request, parentSignal, limits, clock, random, onAttempt })`

`cursors` 是 `Map<endpointId, credentialId>`。`request(apiKey, signal)` 返回 Response 或抛错。`onAttempt({ credential, attempt, strategy })` 只收到 credential id，编排器不把 `apiKey` 放进这个对象。

401 和 403 必须让 `shouldFailoverCredential` 返回 true。不要改 `MULTI_KEY_RETRY_LIMITS`。

- [ ] **Step 1: Write the failing test**

在 `tests/unit/upstream-retry.test.mjs` 的 `"credential failover retries 429 and every 5xx"` 测试末尾追加：

```js
  assert.equal(await shouldFailoverCredential(new Response("", { status: 401 })), true);
  assert.equal(await shouldFailoverCredential(new Response("", { status: 403 })), true);
```

把下面的文件写成 `tests/unit/healthy-credential-request.test.mjs`。

```js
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
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/unit/healthy-credential-request.test.mjs tests/unit/upstream-retry.test.mjs`

Expected: 新文件 FAIL，因为模块不存在。`upstream-retry` 里新增的 401/403 断言 FAIL。

- [ ] **Step 3: Write minimal implementation**

把 `lib/upstream-retry.mjs` 的 `shouldFailoverCredential` 改成：

```js
export async function shouldFailoverCredential(response) {
  const status = Number(response?.status || 0);
  return status === 401 || status === 403 || status === 429
    || (status >= 500 && status <= 599);
}
```

把下面的文件写成 `lib/upstream/healthy-credential-request.mjs`。

```js
import { classifyCredentialOutcome } from "../config/credential-cooldown.mjs";
import {
  attemptSequence,
  selectFirstCredential,
} from "../config/credential-order.mjs";
import {
  MULTI_KEY_RETRY_LIMITS,
  runCredentialFailover,
} from "../upstream-retry.mjs";

export async function runHealthyCredentialRequest({
  endpointId,
  strategy = "failover",
  credentials,
  store,
  cursors,
  request,
  parentSignal,
  limits = MULTI_KEY_RETRY_LIMITS,
  clock = { now: () => Date.now() },
  random = Math.random,
  onAttempt,
}) {
  const prepared = store.prepare(endpointId, credentials);
  const picked = selectFirstCredential({
    strategy,
    configOrder: credentials,
    available: prepared.available,
    candidates: prepared.candidates,
    cursor: cursors.get(endpointId) || null,
    random,
  });
  if (!picked.credential) throw new Error("No credentials available");
  if (picked.remember) cursors.set(endpointId, picked.credential.credentialId);

  const sequence = attemptSequence(
    prepared.candidates,
    picked.credential,
    Number(limits.maxAttempts || MULTI_KEY_RETRY_LIMITS.maxAttempts),
  );

  return runCredentialFailover({
    credentials: sequence,
    parentSignal,
    limits,
    clock,
    request: async ({ credential, attempt, signal }) => {
      onAttempt?.({
        credential: { credentialId: credential.credentialId },
        attempt,
        strategy,
      });
      try {
        const response = await request(credential.apiKey, signal);
        await applyOutcome({
          store, endpointId, credential, response, parentAborted: false, clock,
        });
        return response;
      } catch (error) {
        const outcome = await classifyCredentialOutcome({
          error,
          parentAborted: Boolean(parentSignal?.aborted),
          nowMs: clock.now(),
        });
        if (outcome.kind === "mark") {
          store.recordFailure({
            endpointId,
            credentialId: credential.credentialId,
            apiKey: credential.apiKey,
            reason: outcome.reason,
            retryAfterMs: outcome.retryAfterMs,
            now: clock.now(),
          });
        }
        throw error;
      }
    },
  });
}

async function applyOutcome({
  store, endpointId, credential, response, parentAborted, clock,
}) {
  const outcome = await classifyCredentialOutcome({
    response,
    parentAborted,
    nowMs: clock.now(),
  });
  if (outcome.kind === "clear") {
    store.recordSuccess({ endpointId, credentialId: credential.credentialId });
  } else if (outcome.kind === "mark") {
    store.recordFailure({
      endpointId,
      credentialId: credential.credentialId,
      apiKey: credential.apiKey,
      reason: outcome.reason,
      retryAfterMs: outcome.retryAfterMs,
      now: clock.now(),
    });
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/unit/healthy-credential-request.test.mjs tests/unit/upstream-retry.test.mjs tests/unit/credential-order.test.mjs tests/unit/credential-health-store.test.mjs`

Expected: PASS。超时测试必须在 1 秒内结束。

- [ ] **Step 5: Commit**

```bash
git add lib/upstream/healthy-credential-request.mjs lib/upstream-retry.mjs tests/unit/healthy-credential-request.test.mjs tests/unit/upstream-retry.test.mjs
git commit -m "$(cat <<'EOF'
feat: skip unhealthy credentials on the next multi-key request

EOF
)"
```

---

### Task 5: 接到带 api_keys 的上游请求

**Files:**
- Modify: `server.js` 的 import 和 `runConfiguredCredentialRequest`
- Test: `tests/integration/multi-key-routing.test.mjs`

**Interfaces:**
- Consumes: `runHealthyCredentialRequest`，`createCredentialHealthStore`
- Produces: 进程内 `credentialAttemptCursors: Map`，以及按 `GATEWAY_CONFIG_FILE` 所在目录打开一次的 store

没有 `api_keys` 的旧路径不要改。`fetchConfiguredAnthropic` 和 `fetchConfiguredOpenAI` 里 `if (provider.api_keys?.length)` 的分支保持为进入 `runConfiguredCredentialRequest`。

- [ ] **Step 1: Write the failing test**

在 `tests/integration/multi-key-routing.test.mjs` 末尾追加：

```js
test("a key that returned 401 is skipped on the next request", async (t) => {
  let rejectA = true;
  const fixture = await startRoutingFixture(t, {
    endpoint: {
      id: "ep_auth_health",
      type: "openai-chat",
      model: "auth-health-model",
      api_keys: [{ id: "cred_a" }, { id: "cred_b" }],
      key_strategy: "failover",
    },
    secrets: {
      "ep_auth_health::cred_a": "auth-health-key-a",
      "ep_auth_health::cred_b": "auth-health-key-b",
    },
    respond: async ({ response, apiKey, body }) => {
      response.setHeader("content-type", "application/json");
      if (apiKey === "auth-health-key-a" && rejectA) {
        response.statusCode = 401;
        response.end(JSON.stringify({ error: { message: "invalid key" } }));
        return;
      }
      response.end(JSON.stringify(openAIChatSuccess(body.model)));
    },
  });

  await fixture.send();
  assert.deepEqual(
    fixture.requests.map((request) => request.apiKey),
    ["auth-health-key-a", "auth-health-key-b"],
  );
  rejectA = false;
  fixture.requests.length = 0;
  await fixture.send();
  assert.deepEqual(
    fixture.requests.map((request) => request.apiKey),
    ["auth-health-key-b"],
  );
  const logs = await readFile(fixture.logPath, "utf8");
  assert.doesNotMatch(logs, /auth-health-key-a|auth-health-key-b/);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/integration/multi-key-routing.test.mjs`

Expected: 新测试 FAIL。第二次请求仍会先打到 `auth-health-key-a`。已有的 503/429、最多 3 把、轮询、随机和旧式单 key 测试保持 PASS。

- [ ] **Step 3: Write minimal implementation**

在 `server.js` 顶部附近增加：

```js
import { createCredentialHealthStore } from "./lib/config/credential-health-store.mjs";
import { runHealthyCredentialRequest } from "./lib/upstream/healthy-credential-request.mjs";
```

从 `gateway-config-store.mjs` 的 import 中删除 `getEndpointApiKeyByStrategy`。它在这个文件里不再使用。

在 `runConfiguredCredentialRequest` 前面增加：

```js
const credentialAttemptCursors = new Map();
let credentialHealthStore;

function getCredentialHealthStore() {
  if (!credentialHealthStore) {
    credentialHealthStore = createCredentialHealthStore({
      dbPath: path.join(path.dirname(GATEWAY_CONFIG_FILE), "gateway.db"),
    });
  }
  return credentialHealthStore;
}
```

把 `runConfiguredCredentialRequest` 的函数体换成：

```js
async function runConfiguredCredentialRequest({
  provider,
  signal,
  request,
}) {
  const strategy = provider.key_strategy || "failover";
  const credentials = listEndpointCredentials(
    provider,
    GATEWAY_SECRETS,
    process.env,
  );
  if (!credentials.length) {
    throw httpError(401, `API key is not set for provider ${provider.id}.`);
  }

  try {
    return await runHealthyCredentialRequest({
      endpointId: provider.id,
      strategy,
      credentials,
      store: getCredentialHealthStore(),
      cursors: credentialAttemptCursors,
      parentSignal: signal,
      request: (apiKey, attemptSignal) => request(apiKey, attemptSignal),
      onAttempt({ credential, attempt }) {
        logInfo("upstream_credential_attempt", {
          provider: provider.id,
          strategy,
          credential_id: credential.credentialId,
          attempt: attempt + 1,
        });
      },
    });
  } catch (error) {
    if (error?.statusCode) throw error;
    const message =
      error?.name === "AbortError"
        ? `Timed out calling provider ${provider.id}`
        : `Failed to call provider ${provider.id}: ${error.message || error}`;
    throw httpError(502, message);
  }
}
```

不要改 `MULTI_KEY_RETRY_LIMITS`。不要改没有 `api_keys` 时的 `UPSTREAM_RETRY_COUNT` 重试循环。

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/integration/multi-key-routing.test.mjs tests/unit/healthy-credential-request.test.mjs tests/unit/key-strategy.test.mjs`

Expected: PASS。旧式单 key 测试仍然对同一把 key 重试。轮询的两次成功请求仍然依次使用两把 key。

- [ ] **Step 5: Commit**

```bash
git add server.js tests/integration/multi-key-routing.test.mjs
git commit -m "$(cat <<'EOF'
feat: use persisted credential health for multi-key failover

EOF
)"
```
