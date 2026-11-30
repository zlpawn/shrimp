import { readJson, sendJson, sendError, requestApiKey, createRequestSignal } from "./lib/gateway/http.mjs";
import { serve } from "./lib/gateway/serve.mjs";
import { exposedModels } from "./lib/config/compile.mjs";
import { resolveRoute } from "./lib/gateway/router.mjs";
import { clientProtocolOf } from "./lib/gateway/protocols.mjs";

/**
 * Top-level request routing. Paths follow the original gateway so existing
 * client configs keep working:
 *   /health, /v1/models, /v1/messages, /v1/chat/completions, /v1/responses,
 *   /v1/messages/count_tokens, /v1/embeddings, /v1/config/save, and the
 *   /<client>/v1/... prefix.
 *
 * Each protocol entry point only declares which dialect the caller speaks; the
 * conversion work lives in serve.mjs.
 */
const ENDPOINTS = [
  { path: "/v1/messages", protocol: "anthropic", defaultClient: "code" },
  { path: "/v1/chat/completions", protocol: "chat", defaultClient: "codex" },
  { path: "/v1/responses", protocol: "responses", defaultClient: "codex" },
];

/**
 * OpenAI SDKs append their own `/v1` only when the base URL has none, so a
 * client configured with `http://host/<client>` posts `/<client>/chat/completions`.
 * Accept that spelling for the paths the original gateway accepted too.
 */
const OPENAI_V1_PATHS = new Set([
  "/models", "/messages", "/chat/completions", "/responses", "/embeddings",
  "/messages/count_tokens",
]);

/**
 * Root (client-less) routes have no client in the path, so pick one: the
 * endpoint's own default, else the first configured client that could serve
 * the request at all. Without this fallback a config that does not happen to be
 * named `codex` answers 404 on its own root OpenAI path.
 */
function defaultClientFor(state, preferred) {
  const clients = state.compiled.clients || {};
  if (clients[preferred]) return preferred;
  return Object.keys(clients)[0] || preferred;
}

export async function routeRequest({ req, res, state, logger, env, reload }) {
  if (req.method === "OPTIONS") {
    sendJson(res, 204, {});
    return;
  }

  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  // Created before any body is read: a request that arrives and disconnects is
  // only observable until its body has been consumed.
  const signal = createRequestSignal(req, res);
  const apiKey = env.SHRIMP_API_KEY || env.GATEWAY_API_KEY || "";

  // /health is deliberately unauthenticated: the CLI's own start/status probes
  // cannot know the key, and a liveness check leaks nothing.
  if (url.pathname === "/health" && req.method === "GET") {
    sendJson(res, 200, healthPayload(state, "", env));
    return;
  }

  if (apiKey && !isAuthorized(req, apiKey)) {
    sendJson(res, 401, { error: { type: "unauthorized", message: "Invalid gateway API key" } });
    return;
  }

  const { client, path, capability } = parseClientPath(url.pathname, state.compiled);

  if (path === "/health" && req.method === "GET") {
    sendJson(res, 200, healthPayload(state, client, env));
    return;
  }

  if (path === "/v1/models" && req.method === "GET") {
    const target = client || defaultClientFor(state, "code");
    const data = exposedModels(state.compiled, target).map((id) => ({ id, object: "model", owned_by: "shrimp" }));
    sendJson(res, 200, { object: "list", data });
    return;
  }

  if (path === "/v1/messages/count_tokens" && req.method === "POST") {
    // A true count would need the endpoint provider's tokenizer, which the
    // gateway does not have. A ~4-chars-per-token estimate is wrong by a
    // constant factor but keeps clients' compaction thresholds meaningful,
    // whereas a hard 0 would disable auto-compaction entirely.
    const body = await readJson(req);
    sendJson(res, 200, { input_tokens: estimateTokens(JSON.stringify(body)) });
    return;
  }

  if (path === "/v1/config/save" && req.method === "POST") {
    const compiled = reload();
    sendJson(res, 200, { success: true, clients: Object.keys(compiled.clients || {}), reloads: state.reloads });
    return;
  }

  if (path === "/v1/embeddings" && req.method === "POST") {
    await handleEmbeddings({ req, res, state, logger, client: client || defaultClientFor(state, "codex"), signal });
    return;
  }

  const endpoint = ENDPOINTS.find((entry) => entry.path === path && req.method === "POST");
  if (endpoint) {
    await handlePost({
      req, res, state, logger, signal,
      client: client || defaultClientFor(state, endpoint.defaultClient),
      protocol: endpoint.protocol,
    });
    return;
  }

  // The embedding base URL (`/<client>/emb`) is used verbatim by some clients.
  if (capability === "embedding" && req.method === "POST" && path === "/") {
    await handleEmbeddings({ req, res, state, logger, client, signal });
    return;
  }

  sendJson(res, 404, { error: { type: "not_found", message: `${req.method} ${url.pathname} is not implemented` } });
}

async function handlePost({ req, res, state, logger, client, protocol, signal }) {
  const body = await readJson(req);
  const route = resolveRoute(state.compiled, { client, model: body?.model });

  await serve({
    res,
    body,
    route,
    clientProtocol: protocol,
    upstream: state.upstream,
    search: state.search,
    vision: state.vision,
    logger,
    signal,
    // A client that sends its own key already carries it here; the endpoint's
    // stored credential still wins, so this is only a fallback.
    requestKey: requestApiKey(req),
  });
}

/**
 * Embeddings resolve against their own endpoint pool, never the chat pool: the
 * request names a model and the gateway picks the embedding endpoint that owns
 * it, falling back to the request's client and then to any client that has one.
 */
async function handleEmbeddings({ req, res, state, logger, client, signal }) {
  const body = await readJson(req);
  const requestedModel = String(body?.model || "");
  const endpoint = resolveEmbeddingEndpoint(state.compiled, { client, model: requestedModel });

  if (!endpoint) {
    sendJson(res, 404, {
      error: {
        type: "invalid_request_error",
        message: `No embedding endpoint can serve model '${requestedModel}' for client '${client}'.`,
      },
    });
    return;
  }

  const upstreamModel = endpoint.model_mapping?.[requestedModel] || endpoint.embedding_model || requestedModel;
  const response = await state.upstream.embeddings({
    endpoint,
    body: withDimensions({ ...body, model: upstreamModel }, endpoint),
    signal,
  });

  logger.info("embeddings_request", { client, model: requestedModel, endpoint: endpoint.id, status: response.status });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    sendJson(res, response.status || 502, safeJson(text, response.status));
    return;
  }
  sendJson(res, 200, await response.json());
}

/** `dimensions` is a request field, but an endpoint may pin it for its models. */
function withDimensions(body, endpoint) {
  if (body.dimensions != null || endpoint.dimensions == null) return body;
  return { ...body, dimensions: Number(endpoint.dimensions) };
}

/** Prefer an endpoint that lists the model; otherwise take the client's first. */
export function resolveEmbeddingEndpoint(compiled, { client, model }) {
  const candidates = [];
  const own = compiled.clients?.[client]?.embedding || [];
  candidates.push(...own);
  for (const [name, clientConfig] of Object.entries(compiled.clients || {})) {
    if (name !== client) candidates.push(...(clientConfig.embedding || []));
  }
  if (!candidates.length) return null;

  const owning = candidates.find((endpoint) =>
    (endpoint.models || []).includes(model)
    || Object.keys(endpoint.model_mapping || {}).includes(model)
    || endpoint.embedding_model === model);
  if (owning) return owning;
  return own.find((endpoint) => endpoint.is_default === true) || own[0] || candidates[0];
}

function safeJson(text, status) {
  try {
    return JSON.parse(text);
  } catch {
    return { error: { type: "upstream_error", message: text || `Upstream ${status}` } };
  }
}

function healthPayload(state, client, env) {
  const models = [...new Set(Object.values(state.compiled.clients).flatMap((c) => exposedModels(state.compiled, c.name)))];
  const protocol = client ? clientProtocolOf(state.compiled.clients?.[client]) : "anthropic";
  return {
    ok: true,
    service: "shrimp",
    process_id: process.pid,
    instance_id: env.SHRIMP_INSTANCE_ID || null,
    client: client || "unknown",
    protocol: protocol === "anthropic" ? "anthropic-messages" : "openai-compatible",
    protocols: ["anthropic", "chat", "responses"],
    models,
  };
}

/**
 * Client prefix -> `{ client, path, capability }`. Compatibility with client
 * configs written for the original gateway:
 *   /<client>/v1/...                 the canonical form
 *   /<client>/chat/completions       OpenAI SDK base URL without /v1
 *   /<client>/emb[/...]              the embedding base URL
 * An unknown first segment is left alone so root routes still resolve.
 */
function parseClientPath(pathname, compiled) {
  const parts = pathname.split("/").filter(Boolean);
  if (!parts.length) return { client: "", path: "/", capability: "" };

  const known = Object.keys(compiled.clients || {});
  const alias = aliasOf(parts[0].toLowerCase());
  if (!known.includes(alias)) return { client: "", path: pathname, capability: "" };

  let index = 1;
  let capability = "";
  // Chat-only clients have no sub-capability segment to avoid breaking a model
  // literally named "emb".
  if (!CHAT_ONLY_CLIENTS.has(alias) && CAPABILITY_SEGMENTS[parts[1]?.toLowerCase()]) {
    capability = CAPABILITY_SEGMENTS[parts[1].toLowerCase()];
    index = 2;
  }

  const rest = parts.slice(index).join("/");
  let path = rest ? `/${rest}` : "/";
  if (path === "/" && capability === "embedding") return { client: alias, path: "/v1/embeddings", capability };
  if (capability === "embedding" && path === "/embeddings") path = "/v1/embeddings";
  if (OPENAI_V1_PATHS.has(path) && !path.startsWith("/v1/")) path = `/v1${path}`;
  return { client: alias, path, capability };
}

const CHAT_ONLY_CLIENTS = new Set(["code", "desktop", "codex"]);

const CAPABILITY_SEGMENTS = Object.freeze({
  emb: "embedding", embedding: "embedding", embeddings: "embedding",
});

function aliasOf(raw) {
  const map = {
    "claude-code": "code", claude_code: "code", claude: "code",
    "claude-desktop": "desktop", claude_desktop: "desktop",
    "codex-desktop": "codex", codex_desktop: "codex",
    "deep-tutor": "deeptutor", deep_tutor: "deeptutor", "deeptutor-desktop": "deeptutor",
  };
  return map[raw] || raw;
}

function isAuthorized(req, expected) {
  return requestApiKey(req) === expected;
}

function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text).length / 4));
}

export { sendError };
