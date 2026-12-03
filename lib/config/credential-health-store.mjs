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
  db.exec("PRAGMA busy_timeout = 5000;");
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