import http from "node:http";
import { Readable } from "node:stream";
import { resolveSecret } from "../config/workspace.mjs";
import { openSocket, resolveProxyUrl, wrapTls } from "./proxy.mjs";

/**
 * Upstream HTTP calls. Base URLs in the wild come in three shapes, all of which
 * must work unchanged:
 *   https://host                      -> append /v1/messages | /v1/chat/completions
 *   https://host/v1 (or /v3, /v4)     -> append /messages | /chat/completions
 *   https://host/v1/messages          -> use as-is
 *
 * Credentials are resolved here, not by the caller: an endpoint may carry a
 * single stored key, an `api_key` / `api_key_env` reference, or a list of
 * `api_keys` with a `key_strategy`. Callers therefore never see a key.
 */
const PATHS = Object.freeze({
  anthropic: ["/v1/messages", "/messages"],
  chat: ["/v1/chat/completions", "/chat/completions"],
  responses: ["/v1/responses", "/responses"],
  embeddings: ["/v1/embeddings", "/embeddings"],
});

/** Statuses that mean "this credential is bad or exhausted", not "the request is bad". */
const RETRYABLE_STATUS = new Set([401, 403, 429]);

/**
 * Clients configured for the gateway send this placeholder in place of a real
 * key (`ANTHROPIC_AUTH_TOKEN: "all"`), meaning "use the gateway's stored key".
 * Forwarding it would authenticate as garbage.
 */
const KEY_SENTINEL = "all";

/** Endpoints that need no credential at all still want a non-empty header. */
const KEYLESS_TYPES = new Set(["workbuddy", "quick"]);

export function createUpstream({ server = {}, secrets = { api_keys: {} }, env = process.env } = {}) {
  // Round-robin cursors live for the process lifetime, keyed by endpoint id.
  const counters = new Map();

  async function call(protocol, { endpoint, body, signal, requestKey = "", fetchImpl = fetch }) {
    const url = resolveUpstreamUrl(endpoint.base_url, protocol);
    const keys = credentialSequence(endpoint, secrets, env, counters, requestKey);

    let response;
    for (const [index, apiKey] of keys.entries()) {
      response = await dispatch({ endpoint, protocol, url, body, apiKey, signal, fetchImpl, server });
      const last = index === keys.length - 1;
      if (response.ok || last || !RETRYABLE_STATUS.has(response.status)) return response;
      // Free the failed attempt's connection before trying the next credential.
      await response.body?.cancel?.().catch?.(() => {});
    }
    return response;
  }

  return {
    anthropic: (options) => call("anthropic", options),
    chat: (options) => call("chat", options),
    responses: (options) => call("responses", options),
    embeddings: (options) => call("embeddings", options),

    proxyUrlFor(endpoint) {
      return resolveProxyUrl(endpoint, server);
    },

    /** One resolved key, for callers that only need to report or show state. */
    keyFor(endpoint) {
      return credentialSequence(endpoint, secrets, env, counters)[0] || "";
    },
  };
}

/** Strip a client-supplied placeholder so it is never sent as a real key. */
export function sanitizeRequestKey(value) {
  const text = String(value || "").trim();
  return text.toLowerCase() === KEY_SENTINEL ? "" : text;
}

/**
 * Auth headers for one endpoint. `auth` is declared per endpoint because
 * Anthropic-speaking proxies differ: official Anthropic uses `x-api-key`, while
 * many compatible providers only accept `Authorization: Bearer`. Sending both
 * on a bearer endpoint makes some reject the request, so the field decides.
 *
 *   "bearer" (or absent on a non-anthropic type) -> Authorization: Bearer
 *   "x-api-key" / "api-key"                       -> x-api-key
 */
export function authHeaders(endpoint, apiKey) {
  if (!apiKey) return {};
  const mode = String(endpoint?.auth || "").toLowerCase();
  if (mode === "bearer") return { authorization: `Bearer ${apiKey}` };
  if (mode === "x-api-key" || mode === "api-key") return { "x-api-key": apiKey };
  // Undeclared: follow the endpoint's own dialect.
  return String(endpoint?.type || "") === "anthropic"
    ? { "x-api-key": apiKey }
    : { authorization: `Bearer ${apiKey}` };
}

/** Normalize any configured base URL to the concrete request URL. */
export function resolveUpstreamUrl(baseUrl, protocol) {
  const base = String(baseUrl || "").trim().replace(/\/+$/, "");
  const [fullSuffix, shortSuffix] = PATHS[protocol] || PATHS.chat;

  if (base.endsWith(fullSuffix) || base.endsWith(shortSuffix)) return base;
  if (/\/(v\d+|paas\/v\d+)$/i.test(base)) return `${base}${shortSuffix}`;
  return `${base}${fullSuffix}`;
}

/* ------------------------------------------------------------- credentials */

/**
 * Ordered keys to try for one call. Compatibility rules, in order:
 *   endpoint.api_keys[]  -> secrets["<id>::<credentialId>"], first also secrets[<id>]
 *   secrets[<endpoint.id>]
 *   endpoint.api_key      (plain value or `env:NAME`)
 *   endpoint.api_key_env
 *   the client's own credential, if it sent a real one and the endpoint has none
 *
 * `key_strategy` picks one key for "round-robin" / "random"; the default
 * "failover" returns the whole list so the caller retries on auth failures.
 */
export function listCredentials(endpoint, secrets, env = process.env) {
  const values = secrets?.api_keys || {};
  const metadata = Array.isArray(endpoint?.api_keys) ? endpoint.api_keys : [];
  return metadata.flatMap((credential, index) => {
    const scoped = values[`${endpoint.id}::${credential?.id}`];
    const stored = scoped || (index === 0 ? values[endpoint.id] : "");
    const apiKey = resolveSecret(stored, env);
    return apiKey ? [{ credentialId: credential?.id ?? null, apiKey }] : [];
  });
}

function singleKey(endpoint, secrets, env) {
  return resolveSecret(secrets?.api_keys?.[endpoint?.id], env)
    || resolveSecret(endpoint?.api_key, env)
    || String(env?.[endpoint?.api_key_env] || "");
}

function credentialSequence(endpoint, secrets, env, counters, requestKey = "") {
  const configured = credentialSequenceFor(endpoint, secrets, env, counters);
  if (configured.length && configured[0]) return configured;

  const passed = sanitizeRequestKey(requestKey);
  if (passed) return [passed];
  // Endpoints that authenticate by other means (a local sidecar, an OAuth
  // broker) still require a non-empty header from the original gateway.
  if (KEYLESS_TYPES.has(String(endpoint?.type || "")) || endpoint?.auth === "none") return ["quick"];
  // A keyless endpoint (a local model server, an intranet relay) must still get
  // exactly one attempt; returning [] would skip the request entirely.
  return [""];
}

function credentialSequenceFor(endpoint, secrets, env, counters) {
  const credentials = listCredentials(endpoint, secrets, env);
  if (!credentials.length) {
    const fallback = singleKey(endpoint, secrets, env);
    return fallback ? [fallback] : [];
  }

  const strategy = String(endpoint?.key_strategy || "").toLowerCase();
  if (strategy === "round-robin") {
    const next = counters.get(endpoint.id) || 0;
    counters.set(endpoint.id, (next + 1) % credentials.length);
    return [credentials[next % credentials.length].apiKey];
  }
  if (strategy === "random") {
    return [credentials[Math.floor(Math.random() * credentials.length)].apiKey];
  }
  return credentials.map((credential) => credential.apiKey);
}

/* --------------------------------------------------------------- transport */

async function dispatch({ endpoint, protocol, url, body, apiKey, signal, fetchImpl, server }) {
  const headers = {
    "content-type": "application/json",
    ...(protocol === "anthropic" ? { "anthropic-version": "2023-06-01" } : {}),
    ...authHeaders(endpoint, apiKey),
    accept: body.stream ? "text/event-stream" : "application/json",
  };
  const init = { method: "POST", headers, body: JSON.stringify(body), signal };
  const proxyUrl = resolveProxyUrl(endpoint, server);
  return proxyUrl ? tunneledFetch(url, init, proxyUrl) : fetchImpl(url, init);
}

/**
 * A fetch-shaped request over the CONNECT / SOCKS5 tunnel in proxy.mjs. The
 * socket is already connected (and TLS-wrapped for https), so a plain
 * `http.request` writes HTTP/1.1 into it; the result is lifted back into a
 * `Response` so every caller keeps using one interface.
 *
 * The socket must be handed over through an Agent: `createConnection` as a
 * request option is ignored when `agent` is specified, and the default
 * `http.Agent` would open a fresh plaintext socket to the https origin.
 *
 * The socket is torn down when the body is consumed or cancelled, never on
 * return: destroying it early truncates a streaming response after its headers.
 */
async function tunneledFetch(url, init, proxyUrl) {
  const target = new URL(url);
  const secure = target.protocol === "https:";
  const port = Number(target.port) || (secure ? 443 : 80);
  const raw = await openSocket({ host: target.hostname, port, proxyUrl });
  const socket = secure ? await wrapTls(raw, { host: target.hostname, servername: target.hostname }) : raw;

  const agent = new http.Agent({ keepAlive: false });
  agent.createConnection = (_options, callback) => callback(null, socket);
  const dispose = () => {
    socket.destroy();
    agent.destroy();
  };

  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: target.hostname,
      port,
      method: init.method || "GET",
      path: `${target.pathname}${target.search}`,
      headers: init.headers,
      agent,
    }, (incoming) => {
      const body = Readable.toWeb(incoming);
      // Cancel propagates from the consumer (readable.cancel) back to the socket.
      body.cancel = () => {
        incoming.destroy();
        dispose();
      };
      incoming.once("end", dispose);
      incoming.once("error", dispose);
      resolve(new Response(body, {
        status: incoming.statusCode,
        statusText: incoming.statusMessage,
        headers: responseHeaders(incoming.headers),
      }));
    });

    request.once("error", (error) => {
      dispose();
      reject(error);
    });
    if (init.signal) {
      if (init.signal.aborted) {
        request.destroy(new Error("Request aborted"));
        return;
      }
      init.signal.addEventListener("abort", () => request.destroy(new Error("Request aborted")), { once: true });
    }
    request.end(init.body);
  });
}

function responseHeaders(raw = {}) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    headers.set(name, Array.isArray(value) ? value.join(", ") : String(value));
  }
  return headers;
}
