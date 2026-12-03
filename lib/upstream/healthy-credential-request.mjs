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
  clock = {
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (id) => clearTimeout(id),
  },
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
          try {
            store.recordFailure({
              endpointId,
              credentialId: credential.credentialId,
              apiKey: credential.apiKey,
              reason: outcome.reason,
              retryAfterMs: outcome.retryAfterMs,
              now: clock.now(),
            });
          } catch {
            // SQLite errors must not replace the upstream failure.
          }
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
  try {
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
  } catch {
    // Store writes must not replace the upstream response or error.
  }
}